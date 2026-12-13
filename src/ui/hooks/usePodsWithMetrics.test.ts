// @vitest-environment jsdom
import { createElement, type ReactNode } from "react";
import { beforeEach, expect, it, vi } from "vite-plus/test";
import { renderHook as render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { PodMetrics, Scoped, UnreadNamespace } from "@/generated/types";
import type { PodRow } from "@/lib/pod-rows";
import type { NodeSilence } from "@/lib/node-reporting";
import * as metricsModule from "@/lib/metrics";
import { queryKeys } from "@/lib/query-keys";
import { usePodsWithMetrics } from "./usePodsWithMetrics";

interface ClusterState {
  currentContext: string;
  isConnected: boolean;
  currentNamespace: string;
  namespaceScope: string[];
}

const state = vi.hoisted(() => ({
  pods: [] as PodRow[],
  unread: [] as UnreadNamespace[],
  error: null as Error | null,
  resyncing: false,
  placeholder: false,
  answered: true,
  read: undefined as
    | ((ctx: { signal: AbortSignal }) => Promise<unknown>)
    | undefined,
  fresh: { rows: [], unread: [] } as unknown,
  metricsAsked: undefined as unknown,
  metrics: [] as PodMetrics[],
  silent: new Map<string, NodeSilence>(),
  cluster: {
    currentContext: "kind-dev",
    isConnected: true,
    currentNamespace: "default",
    namespaceScope: [],
  } as ClusterState,
}));

// Through the selector, not around it: every reader of this store passes one,
// and a mock that answers with the whole state hands `useNamespaceScope` an
// object where it expects the array it selected.
vi.mock("@/stores/clusterStore", () => ({
  useClusterStore: (selector?: (cluster: ClusterState) => unknown) =>
    selector ? selector(state.cluster) : state.cluster,
}));
vi.mock("@/hooks/useLiveQuery", () => ({
  // Freshness comes with every real answer; a mock without it made the hook
  // read waitingSince off undefined.
  useLiveQuery: (options: {
    queryFn: (ctx: { signal: AbortSignal }) => Promise<unknown>;
  }) => {
    state.read = options.queryFn;
    return {
      data: state.answered
        ? { rows: state.pods, unread: state.unread }
        : undefined,
      isPlaceholderData: state.placeholder,
      isLoading: false,
      error: state.error,
      freshness: { slowed: false, waitingSince: null },
    };
  },
}));
vi.mock("@/lib/pod-rows", async (original) => ({
  ...(await original<typeof import("@/lib/pod-rows")>()),
  listPodRows: async () => state.fresh,
}));

const client = new QueryClient();
const renderHook = <R>(hook: () => R) =>
  render(hook, {
    wrapper: ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client }, children),
  });
vi.mock("@/hooks/useMetrics", () => ({
  useMetrics: (options: unknown) => {
    state.metricsAsked = options;
    return { podMetrics: state.metrics, podStatus: null };
  },
}));
vi.mock("@/hooks/useSilentNodes", () => ({
  useSilentNodes: () => state.silent,
}));
vi.mock("@/hooks/useResourceWatch", () => ({
  useResourceWatch: () => ({ resyncing: state.resyncing }),
}));

beforeEach(() => {
  state.error = null;
  state.resyncing = false;
  state.unread = [];
  state.placeholder = false;
  state.answered = true;
  client.clear();
  state.pods = ["a", "b"].map(
    (name) =>
      ({
        name,
        namespace: "default",
        nodeName: "gone",
        status: { phase: "Running" },
        containers: [],
      }) as unknown as PodRow
  );
  state.metrics = state.pods.map(({ name, namespace }) => ({
    name,
    namespace,
    cpuMillicores: 10,
    memoryBytes: 100,
  }));
  state.silent = new Map([
    ["gone", { node: "gone", since: null, reason: "NodeStatusUnknown" }],
  ]);
});

/** A downstream annotation must not undo identity preservation in the metrics merge. */
it("keeps final pod row references across identical ticks even on a silent node", () => {
  const { result, rerender } = renderHook(() => usePodsWithMetrics());
  const before = result.current.data;
  state.metrics = state.metrics.map((metric) => ({ ...metric }));
  rerender();
  expect(result.current.data[0]).toBe(before[0]);
  expect(result.current.data[1]).toBe(before[1]);
  expect(result.current.data[0].nodeSilence?.reason).toBe("NodeStatusUnknown");
});

/**
 * The two memos are split so a node-silence change re-runs only the
 * annotation, not the pod/metrics merge. The output is byte-identical either
 * way (the merge is idempotent on identity), so only the merge's call count
 * tells the split from the combined memo it replaced.
 */
it("does not re-run the merge when only node silence changes", () => {
  const merge = vi.spyOn(metricsModule, "mergePodsWithMetrics");
  try {
    const { result, rerender } = renderHook(() => usePodsWithMetrics());
    const calls = merge.mock.calls.length;
    // Only the silence changes; pods and metrics keep their references.
    state.silent = new Map([
      ["gone", { node: "gone", since: null, reason: "NodeNotReady" }],
    ]);
    rerender();
    expect(merge.mock.calls.length).toBe(calls);
    expect(result.current.data[0].nodeSilence?.reason).toBe("NodeNotReady");
  } finally {
    merge.mockRestore();
  }
});

/**
 * The Pods list drew ledger-0 blue "starting" beside an Overview that had
 * read the kubelet's FailedMount for it. Fails if the rows stop carrying
 * the overview's warned pods, or mark one it did not name.
 */
it("marks the rows of the pods the overview found the kubelet warning about", () => {
  state.pods = state.pods.map((pod, i) => ({ ...pod, uid: `u${i}` }));
  client.setQueryData(
    queryKeys.clusterOverview("kind-dev", state.cluster.namespaceScope),
    { podsWarned: ["u1"] }
  );
  const { result } = renderHook(() => usePodsWithMetrics());
  expect(result.current.data.map((row) => row.kubeletWarned)).toEqual([
    undefined,
    true,
  ]);
});

/** A CPU sample cannot change the kubelet's warning or require a new diagnosis of every workload. */
it("keeps the warned status input stable when only the CPU sample changes", () => {
  state.pods = state.pods.map((pod, i) => ({ ...pod, uid: "pod-" + i }));
  client.setQueryData(
    queryKeys.clusterOverview("kind-dev", state.cluster.namespaceScope),
    { podsWarned: ["pod-0"] }
  );
  const { result, rerender } = renderHook(() => usePodsWithMetrics());
  const statuses = result.current.pods;
  expect(statuses[0].kubeletWarned).toBe(true);
  state.metrics = [
    { ...state.metrics[0], cpuMillicores: 40 },
    state.metrics[1],
  ];
  rerender();
  expect(result.current.data[0].cpuMillicores).toBe(40);
  expect(result.current.data[0].kubeletWarned).toBe(true);
  expect(result.current.pods).toBe(statuses);
});

/** The hook must expose changed CPU while leaving other annotated rows stable. */
it("replaces only the final row whose CPU changed", () => {
  const { result, rerender } = renderHook(() => usePodsWithMetrics());
  const before = result.current.data;
  state.metrics = [
    { ...state.metrics[0], cpuMillicores: 20 },
    state.metrics[1],
  ];
  rerender();
  expect(result.current.data[0]).not.toBe(before[0]);
  expect(result.current.data[0].cpuMillicores).toBe(20);
  expect(result.current.data[1]).toBe(before[1]);
});

/** Losing metrics must reach the rendered row as unknown, including when it carries a warning. */
it("exposes unknown usage when a pod loses its metrics sample", () => {
  const { result, rerender } = renderHook(() => usePodsWithMetrics());
  const before = result.current.data;
  state.metrics = [state.metrics[1]];
  rerender();
  expect(result.current.data[0]).not.toBe(before[0]);
  expect(result.current.data[0].cpuMillicores).toBeNull();
  expect(result.current.data[0].memoryBytes).toBeNull();
  expect(result.current.data[0].nodeSilence).toEqual(before[0].nodeSilence);
  expect(result.current.data[1]).toBe(before[1]);
});

/**
 * The last scope's answer stands in while a new one is read. Its unread
 * namespaces are not the new scope's, and the page named them under it.
 */
it("does not carry the last scope's unread namespaces into the next", () => {
  state.unread = [
    { namespace: "staging", code: "PERMISSION_DENIED", message: "" },
  ];
  state.placeholder = true;
  const { result } = renderHook(() => usePodsWithMetrics());
  expect(result.current.unread).toEqual([]);
});

/**
 * A workload list asks each row's pods and drew the controller's verdict as
 * confirmed when there were none to ask. Fails if a failed or unanswered
 * read, or the last scope's answer standing in, counts as this scope read.
 */
it("says the pods were read only once this scope answered", () => {
  expect(renderHook(() => usePodsWithMetrics()).result.current.read).toBe(true);
  state.placeholder = true;
  expect(renderHook(() => usePodsWithMetrics()).result.current.read).toBe(
    false
  );
  state.placeholder = false;
  state.answered = false;
  expect(renderHook(() => usePodsWithMetrics()).result.current.read).toBe(
    false
  );
});

/** Cached rows survive a broken re-read or a resync but cannot prove the current absence of pods. */
it("keeps cached rows without certifying them through a failed read or a resync", () => {
  const { result, rerender } = renderHook(() => usePodsWithMetrics());
  state.error = new Error("pods is forbidden");
  rerender();
  expect(result.current.data).toHaveLength(2);
  expect(result.current.read).toBe(false);
  state.error = null;
  state.resyncing = true;
  rerender();
  expect(result.current.data).toHaveLength(2);
  expect(result.current.read).toBe(false);
  state.resyncing = false;
  rerender();
  expect(result.current.read).toBe(true);
});

/**
 * A re-read under a live watch that timed out in one namespace. The watch
 * still streams that namespace's pods; the answer took them away and called
 * the namespace unread.
 */
it("keeps a watched namespace's pods when a re-read misses it", async () => {
  state.cluster.namespaceScope = ["default", "staging"];
  try {
    const { result } = renderHook(() => usePodsWithMetrics());
    const worker = {
      name: "worker",
      namespace: "staging",
      status: { phase: "Running" },
      containers: [],
    } as unknown as PodRow;
    expect(result.current.watchLive).toBe(true);
    state.fresh = {
      rows: [state.pods[0]],
      unread: [{ namespace: "staging", code: "READ_DEADLINE", message: "" }],
    };
    client.setQueryData<Scoped<PodRow>>(queryKeys.podRows("default,staging"), {
      rows: [state.pods[0], worker],
      unread: [],
    });
    const answer = (await state.read?.({
      signal: new AbortController().signal,
    })) as Scoped<PodRow>;
    expect(answer.rows).toContain(worker);
    expect(answer.unread).toEqual([]);
  } finally {
    state.cluster.namespaceScope = [];
  }
});

/**
 * Several namespaces asked for metrics cluster-wide, which a namespace-scoped
 * token is refused, so its pods page lost every sample the same selection
 * one namespace at a time would have shown.
 */
it("asks for metrics in each namespace of the selection, not the cluster", () => {
  state.cluster.namespaceScope = ["team-a", "team-b"];
  try {
    renderHook(() => usePodsWithMetrics());
    expect(state.metricsAsked).toMatchObject({ scope: ["team-a", "team-b"] });
  } finally {
    state.cluster.namespaceScope = [];
  }
});
