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
    saveLokiConnection: vi.fn(async () => undefined),
    forgetLokiConnection: vi.fn(async () => undefined),
    probeLoki: vi.fn(),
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

  /** An old coverage verdict can otherwise sit beside a newly saved address, including after a late reply. */
  it.each([
    ["prometheus", "save"],
    ["prometheus", "forget"],
    ["loki", "save"],
    ["loki", "forget"],
  ] as const)(
    "retires only the old %s answers on %s",
    async (vendor, change) => {
      const stored =
        vendor === "prometheus"
          ? commands.getPrometheusConnection
          : commands.getLokiConnection;
      const address = {
        url: "https://before.invalid",
        authType: "none",
        hasToken: false,
        insecureTls: false,
      };
      vi.mocked(stored).mockResolvedValueOnce(address);
      const editor = renderHook(() => useConnectionEditor(vendor), { wrapper });
      await waitFor(() =>
        expect(editor.result.current.saved?.url).toBe(address.url)
      );
      const key = queryKeys.integrationData("prod-eu", vendor, "coverage");
      const otherCluster = queryKeys.integrationData(
        "staging",
        vendor,
        "coverage"
      );
      const otherVendor = queryKeys.integrationData(
        "prod-eu",
        vendor === "loki" ? "prometheus" : "loki",
        "coverage"
      );
      for (const q of [key, otherCluster, otherVendor])
        client.setQueryData(q, "old reply");
      let finish!: (reply: string) => void;
      const old = client
        .fetchQuery({
          queryKey: key,
          queryFn: () =>
            new Promise<string>((resolve) => {
              finish = resolve;
            }),
          staleTime: 0,
        })
        .catch(() => undefined);
      const draft = {
        ...address,
        url: "https://after.invalid",
        authType: "none" as const,
        token: "",
      };
      vi.mocked(stored).mockResolvedValueOnce(change === "save" ? draft : null);
      await act(() =>
        change === "save"
          ? editor.result.current.save(draft)
          : editor.result.current.forget()
      );
      expect.soft(client.getQueryData(key)).toBeUndefined();
      finish("late reply");
      await old;
      expect(client.getQueryData(key)).toBeUndefined();
      expect(client.getQueryData(otherCluster)).toBe("old reply");
      expect(client.getQueryData(otherVendor)).toBe("old reply");
    }
  );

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

describe("probes belong to one saved connection", () => {
  const original = {
    url: "https://metrics.example.com",
    authType: "none" as const,
    insecureTls: false,
    hasToken: false,
  };
  const healthy = {
    ok: true,
    noAddress: false,
    version: "A",
    at: 1,
    latencyMs: 4,
  };
  const failed = {
    ok: false,
    noAddress: false,
    reason: "new endpoint refused",
    at: 2,
    latencyMs: 0,
  };
  const read = vi.mocked(commands.getPrometheusConnection);
  const probe = vi.mocked(commands.probePrometheus);

  let client: QueryClient;
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  beforeEach(() => {
    client = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: Infinity } },
    });
    useClusterStore.setState({ currentContext: "test", isConnected: true });
    read.mockReset().mockResolvedValue(original);
    probe.mockReset().mockResolvedValue(healthy);
    vi.mocked(commands.getLokiConnection).mockReset().mockResolvedValue(null);
  });
  afterEach(() =>
    useClusterStore.setState({ currentContext: null, isConnected: false })
  );

  function open() {
    const { result } = renderHook(
      () => {
        const catalog = useIntegrations({ facts: false });
        const row = catalog.statuses.find(
          (entry) => entry.vendor.id === "prometheus"
        )!;
        const power = useCapabilityState("usage.history");
        const editor = useConnectionEditor("prometheus");
        return { row, power, editor };
      },
      { wrapper }
    );
    return { result, client };
  }

  /** The public address can stay identical while the newly saved account sees different measurements. */
  it("changes the data source on a token-only save without disclosing connection details", async () => {
    const bearer = { ...original, authType: "bearer" as const, hasToken: true };
    read.mockResolvedValue(bearer);
    const { result } = open();
    const source = () => {
      const power = result.current.power;
      return power.state === "ready" ? power.source : null;
    };
    await waitFor(() => expect(result.current.power.state).toBe("ready"));
    const first = source();
    await act(() =>
      result.current.editor.save({ ...bearer, token: "replacement-fixture" })
    );
    await waitFor(() => expect(result.current.power.state).toBe("ready"));
    const next = source();
    expect(next).not.toEqual(first);
    expect(JSON.stringify([first, next])).not.toContain(bearer.url);
    expect(JSON.stringify([first, next])).not.toContain("replacement-fixture");
  });

  /** An outstanding automatic probe of Loki A may finish after B is already in use. */
  it("ignores a late automatic probe of the old Loki server", async () => {
    read.mockResolvedValue(null);
    const lokiRead = vi.mocked(commands.getLokiConnection);
    const lokiProbe = vi.mocked(commands.probeLoki);
    lokiRead.mockResolvedValue(original);
    let finish!: () => void;
    lokiProbe
      .mockReset()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = () => resolve({ ...healthy, labels: [] });
          })
      )
      .mockResolvedValue({ ...failed, labels: [] });
    const { result } = renderHook(
      () => {
        const power = useCapabilityState("logs.history");
        const editor = useConnectionEditor("loki");
        return { power, editor };
      },
      { wrapper }
    );
    await waitFor(() => expect(finish).toBeDefined());
    lokiRead.mockResolvedValue({
      ...original,
      url: "https://loki.example.com",
    });
    await act(async () => {
      await result.current.editor.reread();
    });
    await waitFor(() => expect(result.current.power.state).toBe("unreachable"));
    await act(async () => finish());
    const another = renderHook(() => useCapabilityState("logs.history"), {
      wrapper,
    });
    expect(another.result.current.state).toBe("unreachable");
    expect(result.current.power.state).toBe("unreachable");
    expect(lokiProbe).toHaveBeenCalledTimes(2);
  });

  /** The previous version and the old capability were reused for the new settings for five minutes. */
  it.each([
    ["address", { ...original, url: "https://replacement.example.com" }],
    ["TLS", { ...original, insecureTls: true }],
    ["auth", { ...original, authType: "bearer" as const, hasToken: true }],
  ] as const)(
    "asks again for a changed %s after settings recovery",
    async (_, fresh) => {
      const { result, client } = open();
      await waitFor(() =>
        expect(result.current.row.connection?.state).toBe("connected")
      );
      expect(result.current.row.version).toBe("A");
      read.mockRejectedValueOnce(new Error("settings unavailable"));
      await act(async () => {
        await result.current.editor.reread();
      });
      await waitFor(() =>
        expect(result.current.row.connection?.state).toBe("unread")
      );
      const unread = result.current.row.connection;
      if (unread?.state !== "unread") throw new Error("unread");
      read.mockResolvedValue(fresh);
      let answer!: () => void;
      probe.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            answer = () => resolve(failed);
          })
      );
      await act(async () => {
        await unread.retry();
      });
      await waitFor(() => expect(probe).toHaveBeenCalledTimes(2));
      expect(result.current.row.connection?.state).toBe("reading");
      expect(result.current.row.version).toBeNull();
      expect(result.current.power.state).toBe("reading");
      expect(
        JSON.stringify(
          client
            .getQueryCache()
            .getAll()
            .map((q) => q.queryKey)
        )
      ).not.toContain("example.com");
      await act(async () => answer());
      await waitFor(() =>
        expect(result.current.row.connection?.state).toBe("unreachable")
      );
      expect(result.current.power).toMatchObject({
        state: "unreachable",
        reason: failed.reason,
      });
      expect(probe).toHaveBeenCalledTimes(2);
    }
  );

  /** Retrying a read without changing the configuration must not restart a fresh probe for each reader. */
  it("reuses the fresh probe when the same settings are recovered", async () => {
    const { result } = open();
    await waitFor(() => expect(result.current.power.state).toBe("ready"));
    read.mockRejectedValueOnce(new Error("settings unavailable"));
    await act(async () => {
      await result.current.editor.reread();
    });
    await waitFor(() =>
      expect(result.current.row.connection?.state).toBe("unread")
    );
    read.mockResolvedValue({ ...original });
    await act(async () => {
      await result.current.editor.reread();
    });
    await waitFor(() =>
      expect(result.current.row.connection?.state).toBe("connected")
    );
    expect(result.current.power.state).toBe("ready");
    expect(probe).toHaveBeenCalledTimes(1);
  });

  /** A slow manual Test for A must not overwrite the automatic answer for B. */
  it("keeps late Test results on the address that was tested", async () => {
    const { result } = open();
    await waitFor(() => expect(result.current.power.state).toBe("ready"));
    let finish!: () => void;
    probe.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => resolve(healthy);
        })
    );
    const previous = result.current.editor.test({ ...original, token: "" });
    probe.mockResolvedValueOnce(failed);
    read.mockResolvedValue({
      ...original,
      url: "https://replacement.example.com",
    });
    await act(async () => {
      await result.current.editor.reread();
    });
    await waitFor(() =>
      expect(result.current.row.connection?.state).toBe("unreachable")
    );
    await act(async () => {
      finish();
      await previous;
    });
    const another = renderHook(() => useCapabilityState("usage.history"), {
      wrapper,
    });
    expect(another.result.current.state).toBe("unreachable");
    expect(result.current.power.state).toBe("unreachable");
    expect(result.current.row.connection?.state).toBe("unreachable");
  });

  /** Saving a new endpoint must not probe it once for the old key and again for the new key. */
  it("checks a saved replacement exactly once and retains the next Test for the same settings", async () => {
    const { result } = open();
    await waitFor(() => expect(result.current.power.state).toBe("ready"));
    const next = { ...original, url: "https://replacement.example.com" };
    read.mockResolvedValue(next);
    probe.mockResolvedValueOnce(failed);
    await act(async () => {
      await result.current.editor.save({ ...next, token: "" });
    });
    await waitFor(() => expect(result.current.power.state).toBe("unreachable"));
    expect(probe).toHaveBeenCalledTimes(2);
    await act(async () => {
      await result.current.editor.test({ ...next, token: "" });
    });
    await waitFor(() => expect(result.current.power.state).toBe("ready"));
    expect(probe).toHaveBeenCalledTimes(3);
  });

  /** A new draft token does not describe the address on disk until Save succeeds. */
  it("does not publish a draft token's Test and rechecks a saved token change", async () => {
    const bearer = { ...original, authType: "bearer" as const, hasToken: true };
    read.mockResolvedValue(bearer);
    const { result } = open();
    await waitFor(() => expect(result.current.power.state).toBe("ready"));
    probe.mockResolvedValue(failed);
    const draft = { ...bearer, token: "test-only" };
    await act(async () => {
      await result.current.editor.test(draft);
    });
    const another = renderHook(() => useCapabilityState("usage.history"), {
      wrapper,
    });
    expect(another.result.current.state).toBe("ready");
    expect(result.current.power.state).toBe("ready");
    await act(async () => {
      await result.current.editor.save(draft);
    });
    await waitFor(() => expect(result.current.power.state).toBe("unreachable"));
    expect(probe).toHaveBeenCalledTimes(3);
  });

  const draft = { ...original, token: "" };

  /** An older test only belongs in its own closed dialog, whichever promise resolves first. */
  it.each([true, false])(
    "allows only the latest manual test to publish (older finishes first: %s)",
    async (olderFirst) => {
      const { result } = open();
      await waitFor(() => expect(result.current.power.state).toBe("ready"));
      let finishFirst!: () => void;
      let finishSecond!: () => void;
      probe
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              finishFirst = () => resolve(olderFirst ? failed : healthy);
            })
        )
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              finishSecond = () => resolve(olderFirst ? healthy : failed);
            })
        );
      const first = result.current.editor.test(draft);
      const reopened = renderHook(() => useConnectionEditor("prometheus"), {
        wrapper,
      });
      const second = reopened.result.current.test(draft);
      const finish = async (older: boolean) =>
        act(async () => {
          if (older) {
            finishFirst();
            await first;
          } else {
            finishSecond();
            await second;
          }
        });
      const latest = () =>
        renderHook(() => useCapabilityState("usage.history"), { wrapper })
          .result.current.state;
      await finish(olderFirst);
      expect(latest()).toBe(olderFirst ? "ready" : "unreachable");
      await finish(!olderFirst);
      expect(latest()).toBe(olderFirst ? "ready" : "unreachable");
    }
  );

  /** Manual results are obsolete after a successful save or when a newer background probe started. */
  it.each(["save", "refetch"])(
    "discards the manual answer that predates a %s",
    async (next) => {
      const { result } = open();
      await waitFor(() => expect(result.current.power.state).toBe("ready"));
      let finish!: () => void;
      probe.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = () => resolve(failed);
          })
      );
      const pending = result.current.editor.test(draft);
      await act(async () => {
        if (next === "save") await result.current.editor.save(draft);
        else
          await client.refetchQueries({
            queryKey: queryKeys.integrationProbe("prometheus", "test"),
          });
        finish();
        await pending;
      });
      const again = renderHook(() => useCapabilityState("usage.history"), {
        wrapper,
      });
      expect(again.result.current.state).toBe("ready");
    }
  );

  /** A background probe can still be in flight when Test answers. */
  it("keeps a late automatic answer from undoing a newer manual check", async () => {
    const { result } = open();
    await waitFor(() => expect(result.current.power.state).toBe("ready"));
    let finish!: () => void;
    probe
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = () => resolve(healthy);
          })
      )
      .mockResolvedValueOnce(failed);
    const automatic = client.refetchQueries({
      queryKey: queryKeys.integrationProbe("prometheus", "test"),
    });
    await waitFor(() => expect(finish).toBeDefined());
    await act(async () => {
      await result.current.editor.test(draft);
    });
    await waitFor(() => expect(result.current.power.state).toBe("unreachable"));
    await act(async () => {
      finish();
      await automatic;
    });
    const next = renderHook(() => useCapabilityState("usage.history"), {
      wrapper,
    });
    expect(next.result.current.state).toBe("unreachable");
  });

  /** Invalidating a still-empty query may otherwise join a request using the previous token. */
  it("starts a fresh probe on token replacement even before the first probe answers", async () => {
    const bearer = { ...original, authType: "bearer" as const, hasToken: true };
    read.mockResolvedValue(bearer);
    let finish!: () => void;
    probe
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = () => resolve(healthy);
          })
      )
      .mockResolvedValueOnce(failed);
    const { result } = open();
    await waitFor(() => expect(finish).toBeDefined());
    await waitFor(() => expect(result.current.editor.canWrite).toBe(true));
    const saving = result.current.editor.save({
      ...bearer,
      token: "new-test-value",
    });
    try {
      await waitFor(() => expect(probe).toHaveBeenCalledTimes(2));
      await waitFor(() =>
        expect(result.current.power.state).toBe("unreachable")
      );
    } finally {
      await act(async () => {
        finish();
        await saving;
      });
    }
    expect(result.current.power.state).toBe("unreachable");
  });
});
