import type { ReactNode } from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

vi.mock("@/lib/commands", () => ({
  commands: {
    detectInClusterExtensions: vi.fn(async () => []),
    getPrometheusConnection: vi.fn(async () => ({
      url: "http://localhost:20001",
      authType: "none",
      hasToken: false,
      insecureTls: false,
    })),
    probePrometheus: vi.fn(async () => ({
      ok: true,
      at: 1,
      latencyMs: 5,
      version: "2.53.0",
      reason: null,
    })),
    getLokiConnection: vi.fn(async () => null),
    savePrometheusConnection: vi.fn(async () => undefined),
    forgetPrometheusConnection: vi.fn(async () => undefined),
  },
}));

import { commands } from "@/lib/commands";
import { queryKeys } from "@/lib/query-keys";
import { useClusterStore } from "@/stores/clusterStore";
import {
  useCapabilityState,
  useConnectionEditor,
  useIntegrationPages,
  useIntegrations,
} from "./index";
import loki from "./loki";
import prometheus from "./prometheus";
import { useSavedConnection } from "./prometheus/saved-connection";

/**
 * A probe is a question to the cluster's tunnel, and it must only be asked
 * while there is a cluster to carry it. It used to fire in the window
 * between a session ending and the next one landing — the failure came
 * back as an answer, not an error, and "did not answer — No cluster is
 * connected" sat on the row long after the reconnect stood.
 */
describe("the configured vendors' probe", () => {
  let client: QueryClient;

  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );

  beforeEach(() => {
    vi.mocked(commands.probePrometheus).mockClear();
    client = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: Infinity } },
    });
    useClusterStore.setState({
      currentContext: "prod-eu",
      isConnected: true,
    });
  });

  afterEach(() => {
    useClusterStore.setState({ isConnected: false, currentContext: null });
  });

  /** A callback retained while the dialog was open cannot overwrite settings once a refresh failed. */
  it("checks the saved address at write time, including for held callbacks", async () => {
    const editor = renderHook(() => useConnectionEditor("prometheus"), {
      wrapper,
    });
    await waitFor(() => expect(editor.result.current.saved).not.toBeNull());
    const previous = editor.result.current;
    vi.mocked(commands.savePrometheusConnection).mockClear();
    vi.mocked(commands.forgetPrometheusConnection).mockClear();
    vi.mocked(commands.getPrometheusConnection).mockRejectedValueOnce(
      new Error("config refused")
    );
    await act(() =>
      client.refetchQueries({
        queryKey: queryKeys.integrationConnection("prometheus", "prod-eu"),
      })
    );
    await waitFor(() =>
      expect(editor.result.current.readError?.message).toBe("config refused")
    );
    const draft = {
      url: "https://edited.example.com",
      authType: "none" as const,
      token: "",
      insecureTls: false,
    };
    await act(async () => {
      await expect(previous.save(draft)).rejects.toThrow();
      await expect(previous.forget()).rejects.toThrow();
    });
    expect(commands.savePrometheusConnection).not.toHaveBeenCalled();
    expect(commands.forgetPrometheusConnection).not.toHaveBeenCalled();
    vi.mocked(commands.getPrometheusConnection).mockResolvedValueOnce(null);
    await act(async () => {
      await editor.result.current.reread();
    });
    await waitFor(() => expect(editor.result.current.saved).toBeNull());
    await act(async () => {
      await expect(previous.save(draft)).rejects.toThrow();
    });
    expect(commands.savePrometheusConnection).not.toHaveBeenCalled();
  });

  /** Save may be clicked before React has rendered a pending refresh from another reader. */
  it("blocks old Save and Disconnect callbacks as soon as a reread starts", async () => {
    const editor = renderHook(() => useConnectionEditor("prometheus"), {
      wrapper,
    });
    await waitFor(() => expect(editor.result.current.saved).not.toBeNull());
    const previous = editor.result.current;
    vi.mocked(commands.savePrometheusConnection).mockClear();
    vi.mocked(commands.forgetPrometheusConnection).mockClear();
    let answer!: () => void;
    vi.mocked(commands.getPrometheusConnection).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answer = () => resolve(null);
        })
    );
    let refresh: unknown;
    act(() => {
      refresh = previous.reread();
    });
    await waitFor(() => expect(editor.result.current.canWrite).toBe(false));
    await act(async () => {
      await expect(
        previous.save({
          url: "https://other.example.com",
          authType: "none",
          token: "",
          insecureTls: false,
        })
      ).rejects.toThrow();
      await expect(previous.forget()).rejects.toThrow();
      answer();
      await refresh;
    });
    expect(commands.savePrometheusConnection).not.toHaveBeenCalled();
    expect(commands.forgetPrometheusConnection).not.toHaveBeenCalled();
    await waitFor(() => expect(editor.result.current.canWrite).toBe(true));
  });

  /** A broken settings read must not masquerade as a missing supplier or a probe of the last address. */
  it("retries the saved address before probing after a failed read", async () => {
    vi.mocked(commands.getPrometheusConnection).mockRejectedValueOnce(
      new Error("cannot read address")
    );
    const supplier = renderHook(() => useCapabilityState("usage.history"), {
      wrapper,
    });
    await waitFor(() =>
      expect(supplier.result.current).toMatchObject({
        state: "unreachable",
        reason: "cannot read address",
      })
    );
    expect(commands.probePrometheus).not.toHaveBeenCalled();
    const unread = supplier.result.current;
    if (unread.state !== "unreachable") throw new Error("unreachable");
    act(() => unread.askAgain());
    await waitFor(() => expect(supplier.result.current.state).toBe("ready"));
    expect(commands.probePrometheus).toHaveBeenCalledTimes(1);
  });

  /**
   * "no cluster" must mean no integrations: the detection scan's answer
   * belongs to the cluster that gave it, and a window the reader has
   * disconnected kept drawing the old cluster's vendors and counts in the
   * rail as though they were still standing behind it.
   */
  it("forgets the old cluster's rail the moment there is no cluster", async () => {
    vi.mocked(commands.detectInClusterExtensions).mockResolvedValue([
      { id: "traefik", installed: true, version: "3.1" },
    ]);
    const { result } = renderHook(() => useIntegrationPages(), { wrapper });
    await waitFor(() =>
      expect(result.current.pages.map((page) => page.id)).toContain("traefik")
    );

    act(() =>
      useClusterStore.setState({ currentContext: null, isConnected: false })
    );
    expect(result.current.pages).toEqual([]);
    // And not a shimmer either: a window with no cluster is not "still
    // detecting", it has nothing to detect.
    expect(result.current.pending).toBe(false);
  });

  it("asks only while connected, and asks again once the next session lands", async () => {
    renderHook(() => useIntegrations({ facts: false }), { wrapper });
    await waitFor(() =>
      expect(commands.probePrometheus).toHaveBeenCalledTimes(1)
    );

    // The session ends; a flush arrives (the connection-landing invalidation
    // is global). The probe must not be asked of a disconnected app — that
    // answer would be a failure that outlives the outage.
    act(() => useClusterStore.setState({ isConnected: false }));
    await act(() => client.invalidateQueries());
    expect(commands.probePrometheus).toHaveBeenCalledTimes(1);

    // The next landing re-enables it, and stale means it is asked again.
    act(() => useClusterStore.setState({ isConnected: true }));
    await waitFor(() =>
      expect(commands.probePrometheus).toHaveBeenCalledTimes(2)
    );
  });
});

/**
 * The Prometheus pages read the saved address for their links under a key
 * of their own, so saving a new one in Settings left every "open in
 * Prometheus" pointing at the old address until it went stale. Fails if the
 * pages and the Connect dialog key the saved connection apart again.
 */
describe("the saved Prometheus address", () => {
  afterEach(() => {
    useClusterStore.setState({ isConnected: false, currentContext: null });
  });

  it("moves every link into the Prometheus UI the moment it is saved", async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: Infinity } },
    });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    useClusterStore.setState({ currentContext: "prod-eu", isConnected: true });
    const links = renderHook(() => useSavedConnection(60_000), { wrapper });
    const editor = renderHook(() => useConnectionEditor("prometheus"), {
      wrapper,
    });
    await waitFor(() =>
      expect(links.result.current.data?.url).toBe("http://localhost:20001")
    );

    vi.mocked(commands.getPrometheusConnection).mockResolvedValue({
      url: "https://prometheus.example.com",
      authType: "none",
      hasToken: false,
      insecureTls: false,
    });
    await act(() =>
      editor.result.current.save({
        url: "https://prometheus.example.com",
        authType: "none",
        token: "",
        insecureTls: false,
      })
    );

    await waitFor(() =>
      expect(links.result.current.data?.url).toBe(
        "https://prometheus.example.com"
      )
    );
  });
});

describe("saving a connection while the window moves", () => {
  afterEach(() => {
    useClusterStore.setState({ isConnected: false, currentContext: null });
  });

  /**
   * A save waits behind any config write still on disk, and the backend
   * used to read the window's cluster when the save finally ran: a tab
   * switch in between filed staging's address under prod with prod's token.
   * Fails if the save names any cluster but the one Save was pressed on.
   */
  it("files the address under the cluster Save was pressed on", async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: Infinity } },
    });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    useClusterStore.setState({ currentContext: "staging", isConnected: true });
    const editor = renderHook(() => useConnectionEditor("prometheus"), {
      wrapper,
    });
    await waitFor(() => expect(editor.result.current.saved).not.toBeNull());
    vi.mocked(commands.savePrometheusConnection).mockClear();

    await act(async () => {
      const saved = editor.result.current.save({
        url: "http://localhost:20000",
        authType: "none",
        token: "",
        insecureTls: false,
      });
      useClusterStore.setState({ currentContext: "prod" });
      await saved;
    });

    expect(commands.savePrometheusConnection).toHaveBeenCalledWith(
      "staging",
      "http://localhost:20000",
      "none",
      "",
      false
    );
  });
});

/**
 * `https://user:pass@host` is the only way to send basic credentials, and
 * the saved address was drawn whole: "from admin:S3cret@prom…" in the Usage
 * caption of every object page, on Nodes utilisation, in the log history
 * bar and as the first fact of the Integrations row. Fails if any reader
 * draws the saved address without cutting what stands before the host.
 */
describe("a basic-auth address where it is drawn", () => {
  const saved = {
    url: "https://admin:S3cret@prom.example.com",
    authType: "none" as const,
    hasToken: false,
    insecureTls: false,
  };

  afterEach(() => {
    useClusterStore.setState({ isConnected: false, currentContext: null });
  });

  /**
   * A configured supplier whose probe has not come back is not "absent":
   * every reader that answers absent with "connect one" offered the reader
   * what they had already done, for as long as the probe took.
   */
  it("is reading, not absent, while a configured supplier's probe is out", async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: Infinity } },
    });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    vi.mocked(commands.getPrometheusConnection).mockResolvedValue(saved);
    vi.mocked(commands.probePrometheus).mockClear();
    vi.mocked(commands.probePrometheus).mockReturnValueOnce(
      new Promise(() => {})
    );
    useClusterStore.setState({ currentContext: "prod-eu", isConnected: true });
    const power = renderHook(() => useCapabilityState("usage.history"), {
      wrapper,
    });
    await waitFor(() => expect(commands.probePrometheus).toHaveBeenCalled());
    expect(power.result.current.state).toBe("reading");
  });

  /**
   * A probe that failed is cached and never retried on its own, so a
   * supplier that came back stayed "did not answer" on every page until
   * somebody opened its integration. Asking again from the sentence runs
   * the integration's own probe, and the state follows its answer.
   */
  it("asks an unreachable supplier again, and follows its new answer", async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: Infinity } },
    });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    vi.mocked(commands.getPrometheusConnection).mockResolvedValue(saved);
    vi.mocked(commands.probePrometheus).mockResolvedValueOnce({
      ok: false,
      at: 1,
      latencyMs: 0,
      reason: "connection refused",
      noAddress: false,
    });
    useClusterStore.setState({ currentContext: "prod-eu", isConnected: true });
    const power = renderHook(() => useCapabilityState("usage.history"), {
      wrapper,
    });
    await waitFor(() => expect(power.result.current.state).toBe("unreachable"));
    const unreachable = power.result.current;
    if (unreachable.state !== "unreachable") throw new Error("unreachable");
    expect(unreachable.settings).toMatchObject({
      to: "/c/$cluster/integrations/$vendor",
      search: { tab: "connection" },
    });
    act(() => unreachable.askAgain());
    await waitFor(() => expect(power.result.current.state).toBe("ready"));
  });

  /**
   * Two clusters whose Prometheus did not answer in the same words: the
   * state kept the first one's object, and "ask again" on the second asked
   * the first. Each cluster's state asks its own. Fails if a state that
   * reads the same is kept across a switch of cluster.
   */
  it("asks the cluster on screen again, though another said the same", async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: Infinity } },
    });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    vi.mocked(commands.getPrometheusConnection).mockResolvedValue(saved);
    const refused = {
      ok: false,
      at: 1,
      latencyMs: 0,
      reason: "connection refused",
      noAddress: false,
    };
    vi.mocked(commands.probePrometheus)
      .mockResolvedValueOnce(refused)
      .mockResolvedValueOnce(refused)
      .mockResolvedValueOnce(refused);
    useClusterStore.setState({ currentContext: "prod-eu", isConnected: true });
    const power = renderHook(() => useCapabilityState("usage.history"), {
      wrapper,
    });
    await waitFor(() => expect(power.result.current.state).toBe("unreachable"));
    const first = power.result.current;
    act(() => useClusterStore.setState({ currentContext: "prod-us" }));
    await waitFor(() => expect(power.result.current).not.toBe(first));
    await waitFor(() => expect(power.result.current.state).toBe("unreachable"));
    // Back to the first cluster, whose answer is already held: its state
    // reads exactly as the second's did a moment ago.
    act(() => useClusterStore.setState({ currentContext: "prod-eu" }));
    await waitFor(() => expect(power.result.current.state).toBe("unreachable"));
    vi.mocked(commands.probePrometheus).mockClear();
    const back = power.result.current;
    if (back.state !== "unreachable") throw new Error("unreachable");
    act(() => back.askAgain());
    await waitFor(() => expect(commands.probePrometheus).toHaveBeenCalled());
  });

  /**
   * The state was built afresh on every render, so every reader memoizing
   * on it rebuilt on every render: the Cost page re-derived its picture,
   * three tables and their widths each time, and the stall counter climbed.
   * Held by what it says, it keeps its identity while nothing changed.
   */
  it("keeps its identity across renders while nothing about it changed", async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: Infinity } },
    });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    vi.mocked(commands.getPrometheusConnection).mockResolvedValue(saved);
    useClusterStore.setState({ currentContext: "prod-eu", isConnected: true });
    const power = renderHook(() => useCapabilityState("cost.now"), {
      wrapper,
    });
    await waitFor(() => expect(power.result.current.state).toBe("ready"));
    const first = power.result.current;
    power.rerender();
    power.rerender();
    expect(power.result.current).toBe(first);
  });

  it("names the host alone as where a chart's numbers come from", async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: Infinity } },
    });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    vi.mocked(commands.getPrometheusConnection).mockResolvedValue(saved);
    useClusterStore.setState({ currentContext: "prod-eu", isConnected: true });
    const power = renderHook(() => useCapabilityState("usage.history"), {
      wrapper,
    });
    await waitFor(() => expect(power.result.current.state).toBe("ready"));
    expect(power.result.current).toMatchObject({
      endpoint: "prom.example.com",
    });
  });

  it.each([
    ["Prometheus", prometheus],
    ["Loki", loki],
  ])("names the host alone on the %s row, answered or not", (_, vendor) => {
    const answered = { ok: true, at: 1, latencyMs: 5, version: null } as const;
    const silent = {
      ok: false,
      at: 1,
      reason: { key: "connDidNotSayWhy" },
    } as const;
    for (const probe of [answered, silent]) {
      const facts = vendor.connect!.facts(saved, probe);
      expect(facts[0]).toEqual({ text: "prom.example.com" });
      expect(JSON.stringify(facts)).not.toContain("S3cret");
    }
  });
});
