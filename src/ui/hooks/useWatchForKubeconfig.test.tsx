import { describe, expect, it, vi } from "vite-plus/test";
import { act, renderHook, waitFor } from "@testing-library/react";
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query";
import type { ReactNode } from "react";

import { queryKeys } from "@/lib/query-keys";

type Heard = (event: { payload: { changed: string[] } }) => void;
const heard = new Set<Heard>();
const lagged = new Set<(missed: number, waitMs: number) => void>();

vi.mock("@/lib/events", () => ({
  listenBridgeLag: (handler: (missed: number, waitMs: number) => void) => {
    lagged.add(handler);
    return Promise.resolve(() => lagged.delete(handler));
  },
  listenEvent: (_channel: string, handler: Heard) => {
    heard.add(handler);
    return Promise.resolve(() => heard.delete(handler));
  },
}));

const { entriesChanged, reconnects, namesRebound } = vi.hoisted(() => ({
  entriesChanged: vi.fn(async (_names: string[]) => {}),
  reconnects: vi.fn(async (names: string[]) => names),
  namesRebound: vi.fn(),
}));
let attempt = 1;
vi.mock("@/lib/commands", () => ({
  commands: { kubeconfigReconnects: reconnects },
}));
vi.mock("@/lib/kept-by-name", () => ({ namesRebound }));
vi.mock("@/stores/clusterStore", () => ({
  useClusterStore: {
    getState: () => ({
      entriesChanged,
      connectionAttemptId: attempt,
      currentContext: "prod",
      pendingContext: null,
      live: ["prod", "dev"],
    }),
  },
}));

const { useWatchForKubeconfig } = await import("./useWatchForKubeconfig");

describe("the kubeconfig watcher in the window", () => {
  /** The bridge cannot replay a kubeconfig notice lost behind a burst of watch events. */
  it("checks active and held contexts after the bridge loses events", async () => {
    const client = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    reconnects.mockClear().mockResolvedValueOnce(["dev"]);
    entriesChanged.mockClear();
    const page = renderHook(() => useWatchForKubeconfig(), { wrapper });
    try {
      await act(async () => {
        for (const lag of lagged) lag(1, 0);
      });
      await waitFor(() =>
        expect(reconnects).toHaveBeenCalledExactlyOnceWith(["prod", "dev"])
      );
      expect(entriesChanged).toHaveBeenCalledExactlyOnceWith(["dev"]);
    } finally {
      page.unmount();
      reconnects.mockReset();
    }
  });

  /** A delayed notification can describe the very entry an in-flight sign-in already chose. */
  it("retires the old name without tearing down the new login", async () => {
    const client = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    renderHook(() => useWatchForKubeconfig(), { wrapper });
    reconnects
      .mockImplementationOnce(async () => {
        attempt++;
        return ["prod"];
      })
      .mockResolvedValueOnce([]);
    entriesChanged.mockClear();
    namesRebound.mockClear();
    await act(async () => {
      for (const handler of heard) handler({ payload: { changed: ["prod"] } });
    });
    expect(namesRebound).toHaveBeenCalledOnce();
    expect(reconnects).toHaveBeenCalledTimes(2);
    expect(entriesChanged).toHaveBeenCalledExactlyOnceWith([]);
  });

  /** A manifest saved under the previous cluster's name is unsafe as soon as the event arrives. */
  it("releases old editors immediately while the reconnect check is pending", async () => {
    const client = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    renderHook(() => useWatchForKubeconfig(), { wrapper });
    let finish!: (changed: string[]) => void;
    const pending = new Promise<string[]>((resolve) => {
      finish = resolve;
    });
    reconnects.mockReturnValueOnce(pending);
    entriesChanged.mockClear();
    namesRebound.mockClear();
    for (const handler of heard) handler({ payload: { changed: ["prod"] } });
    expect(namesRebound).toHaveBeenCalledOnce();
    expect(entriesChanged).not.toHaveBeenCalled();
    await act(async () => {
      finish(["prod"]);
      await pending;
    });
    expect(entriesChanged).toHaveBeenCalledExactlyOnceWith(["prod"]);
    expect(namesRebound).toHaveBeenCalledOnce();
  });

  /** A newer answer about B returning to A cannot be overtaken by the old A-to-B answer. */
  it("checks overlapping notices together and ignores the earlier late answer", async () => {
    const client = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    renderHook(() => useWatchForKubeconfig(), { wrapper });
    let finish!: (changed: string[]) => void;
    const pending = new Promise<string[]>((resolve) => {
      finish = resolve;
    });
    reconnects
      .mockReset()
      .mockReturnValueOnce(pending)
      .mockResolvedValueOnce(["dev"]);
    entriesChanged.mockClear();
    namesRebound.mockClear();
    for (const handler of heard)
      handler({ payload: { changed: ["prod", "dev"] } });
    await act(async () => {
      for (const handler of heard) handler({ payload: { changed: ["prod"] } });
    });
    await act(async () => {
      finish(["prod", "dev"]);
      await pending;
    });
    expect(namesRebound).toHaveBeenCalledTimes(2);
    expect.soft(reconnects).toHaveBeenLastCalledWith(["prod", "dev"]);
    expect(entriesChanged).toHaveBeenCalledExactlyOnceWith(["dev"]);
  });

  /** Losing the check cannot turn a known change into an unchanged cluster. */
  it("keeps the original notice if the session check fails", async () => {
    const client = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    renderHook(() => useWatchForKubeconfig(), { wrapper });
    reconnects
      .mockReset()
      .mockRejectedValueOnce(new Error("not available"))
      .mockResolvedValueOnce(["old"]);
    entriesChanged.mockClear();
    vi.useFakeTimers();
    try {
      await act(async () => {
        for (const handler of heard) handler({ payload: { changed: ["old"] } });
      });
      expect(reconnects).toHaveBeenCalledExactlyOnceWith(["old"]);
      expect(entriesChanged).not.toHaveBeenCalled();
      await act(async () => vi.advanceTimersByTimeAsync(2000).then(() => {}));
      expect(reconnects).toHaveBeenCalledTimes(2);
      expect(reconnects).toHaveBeenLastCalledWith(["old"]);
      expect(entriesChanged).toHaveBeenCalledExactlyOnceWith(["old"]);
    } finally {
      vi.useRealTimers();
    }
  });

  /** Settings must let go of a previously cached source even while it is closed. */
  it("discards the files shown before a context entry changed", async () => {
    const client = new QueryClient();
    client.setQueryData(queryKeys.kubeconfigSource(), { path: "/old" });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    renderHook(() => useWatchForKubeconfig(), { wrapper });
    await vi.waitFor(() => expect(heard.size).toBe(1));
    for (const handler of heard) handler({ payload: { changed: ["prod"] } });
    expect(client.getQueryData(queryKeys.kubeconfigSource())).toBeUndefined();
  });

  /** A file move during the first read must not leave the old path cached indefinitely. */
  it.each([
    { target: "context list", key: queryKeys.contexts() },
    { target: "Settings", key: queryKeys.kubeconfigSource() },
    { target: "the pinned list", key: queryKeys.kubeconfigPaths() },
    { target: "kubectl", key: queryKeys.cliKubeconfig("prod", 1) },
    { target: "cloud login", key: queryKeys.cloudLoginTarget("prod") },
  ])(
    "discards a late first answer for $target even when no context was renamed",
    async ({ key }) => {
      const client = new QueryClient();
      const wrapper = ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      );
      let answer!: (value: string) => void;
      const pending = new Promise<string>((resolve) => {
        answer = resolve;
      });
      const read = vi.fn(async () => "/new").mockReturnValueOnce(pending);
      const { result } = renderHook(
        () => {
          useWatchForKubeconfig();
          return useQuery({
            queryKey: key,
            queryFn: read,
            staleTime: Infinity,
          });
        },
        { wrapper }
      );
      expect(read).toHaveBeenCalledTimes(1);
      await act(async () => {
        for (const handler of heard) handler({ payload: { changed: [] } });
        answer("/old");
        await pending;
      });
      await waitFor(() => expect(result.current.data).toBe("/new"));
    }
  );
});
