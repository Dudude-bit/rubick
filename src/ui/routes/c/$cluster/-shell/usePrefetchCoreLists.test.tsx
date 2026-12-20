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
    cloudLogin: vi.fn(async (context: string) => ({
      status: "complete",
      info: { context, connected_through: "direct" },
    })),
    focusCluster: vi.fn(),
    listNamespaces: vi.fn(async () => []),
    releaseClusters: vi.fn(async (keep: string[]) => keep),
    saveClusterPreferences: vi.fn(async () => undefined),
    listDeploymentsIn: vi.fn(async () => ({ rows: [], unread: [] })),
    listServicesIn: vi.fn(async () => ({ rows: [], unread: [] })),
    // The overview prefetch was added without its mock, so the hook's most
    // expensive warm-up threw into a swallowed promise and every assertion
    // about it would have passed over a hook that fetched nothing.
    getClusterOverview: vi.fn(async () => ({ counts: { pods: 3 } })),
  },
}));
vi.mock("@/lib/pod-rows", () => ({
  listPodRows: vi.fn(async () => ({ rows: [], unread: [] })),
}));

import { commands } from "@/lib/commands";
import type { ClusterInfo } from "@/generated/types";
import { useNamespaceList } from "@/hooks/useClusterSummary";
import { followClusterCache } from "@/lib/cluster-cache";
import { namesRebound } from "@/lib/kept-by-name";
import { queryKeys } from "@/lib/query-keys";
import { ResourceType } from "@/lib/resource-registry";
import { useClusterStore } from "@/stores/clusterStore";
import { useNamespaceRecencyStore } from "@/stores/namespaceRecencyStore";
import { useClusterOverview } from "@/hooks/useClusterOverview";
import { usePrefetchCoreLists } from "./usePrefetchCoreLists";
import { useRefusedScope } from "./useRefusedScope";

/** A list some page reads and the landing does not warm. */
const PARKED = queryKeys.resources(ResourceType.ConfigMap, null);

/**
 * The warm-up is also the flush: a connection landing is the one moment
 * every cached answer is stale, because everything asked before it stood
 * was answered by nothing. That must hold for EVERY landing — the session
 * that expired and reconnected re-lands on the same cluster and scope, and
 * keying the flush "once per scope" left the disconnect window's failures
 * (a probe told "No cluster is connected", a list told "Client not found")
 * on screen over a healthy session.
 */
describe("usePrefetchCoreLists", () => {
  let client: QueryClient;
  let stop: () => void;
  let invalidate: ReturnType<typeof vi.spyOn>;

  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );

  beforeEach(() => {
    client = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    invalidate = vi.spyOn(client, "invalidateQueries");
    useClusterStore.setState({
      currentContext: "prod-eu",
      lastConnected: "prod-eu",
      currentNamespace: "",
      namespaceScope: [],
      isConnected: true,
      live: ["prod-eu"],
      pendingContext: null,
    });
    stop = followClusterCache(client);
  });

  afterEach(() => {
    stop();
    useClusterStore.setState({ isConnected: false, currentContext: null });
  });

  function switchTo(context: string) {
    act(() =>
      useClusterStore.setState({
        pendingContext: context,
        currentContext: context,
        isConnected: false,
      })
    );
    act(() =>
      useClusterStore.setState({
        lastConnected: context,
        pendingContext: null,
        isConnected: true,
        live: ["prod-eu", "staging-eu"],
      })
    );
  }

  it("refreshes the held totals on focus without rereading fresh lists", async () => {
    client.setDefaultOptions({ queries: { gcTime: Infinity } });
    const overview = vi.mocked(commands.getClusterOverview);
    const deployments = vi.mocked(commands.listDeploymentsIn);
    const key = queryKeys.resources(ResourceType.Deployment, null);
    renderHook(() => usePrefetchCoreLists(), { wrapper });
    await waitFor(() => expect(client.getQueryData(key)).toBeDefined());
    switchTo("staging-eu");
    await waitFor(() => expect(client.getQueryData(key)).toBeDefined());
    overview.mockClear();
    deployments.mockClear();
    switchTo("prod-eu");
    expect(client.getQueryData(key)).toBeDefined();
    expect(deployments).not.toHaveBeenCalled();
    expect(overview).toHaveBeenCalledTimes(1);
  });

  it("restores only successful list reads when the backend still holds the session", async () => {
    client.setDefaultOptions({ queries: { gcTime: Infinity } });
    renderHook(() => usePrefetchCoreLists(), { wrapper });
    await waitFor(() =>
      expect(client.getQueryData(queryKeys.podRows(null))).toBeDefined()
    );
    const secret = queryKeys.resources(ResourceType.Secret, null);
    const detail = queryKeys.detail(ResourceType.Pod, "payments", "app");
    const stale = queryKeys.resources(ResourceType.ConfigMap, "other");
    const at = Date.now() - 1500;
    for (const key of [PARKED, stale, secret, detail])
      client.setQueryData(key, ["prod"], { updatedAt: at });
    await client.invalidateQueries({ queryKey: stale });
    switchTo("staging-eu");
    expect(client.getQueryData(PARKED)).toBeUndefined();
    client.setQueryData(PARKED, ["stage"]);
    switchTo("prod-eu");
    expect(client.getQueryData(PARKED)).toEqual(["prod"]);
    expect(client.getQueryState(PARKED)?.dataUpdatedAt).toBe(at);
    for (const key of [secret, stale, detail])
      expect(client.getQueryData(key)).toBeUndefined();
    switchTo("staging-eu");
    expect(client.getQueryData(PARKED)).toEqual(["stage"]);
  });

  /** Replacing staging must not evict the rows of an unrelated production session. */
  it.each(["staging-eu", "prod-eu", "dev"])(
    "keeps only the unrelated held and current lists when %s gets another client",
    async (replaced) => {
      client.setDefaultOptions({ queries: { gcTime: Infinity } });
      renderHook(() => usePrefetchCoreLists(), { wrapper });
      await waitFor(() => expect(invalidate).toHaveBeenCalledTimes(1));
      client.setQueryData(PARKED, ["prod"]);
      switchTo("staging-eu");
      client.setQueryData(PARKED, ["stage"]);
      act(() => namesRebound({ names: [replaced], checking: false }));
      switchTo("prod-eu");
      expect
        .soft(client.getQueryData(PARKED))
        .toEqual(replaced === "prod-eu" ? undefined : ["prod"]);
      switchTo("staging-eu");
      expect(client.getQueryData(PARKED)).toEqual(
        replaced === "staging-eu" ? undefined : ["stage"]
      );
    }
  );

  /** The shell does not receive the notice at the front door. It still owns the same active cache. */
  it.each(["prod-eu", "dev"])(
    "clears the returning list for %s only if that was its owner",
    async (name) => {
      client.setQueryDefaults(PARKED, { gcTime: Infinity });
      client.setQueryData(PARKED, ["prod"]);
      useClusterStore.setState({ isConnected: false });
      namesRebound({ names: [name], checking: false });
      renderHook(() => usePrefetchCoreLists(), { wrapper });
      act(() => useClusterStore.setState({ isConnected: true }));
      expect(client.getQueryData(PARKED)).toEqual(
        name === "prod-eu" ? undefined : ["prod"]
      );
    }
  );

  /** A deep link can unmount the shell while an already connected client is replaced in the background. */
  it.each(["prod-eu", "dev", "all"])(
    "keeps the previous answer out of the first frame if %s changed before the shell remounted",
    async (changed) => {
      client.setQueryDefaults(PARKED, { gcTime: Infinity });
      const shell = renderHook(() => usePrefetchCoreLists(), { wrapper });
      await waitFor(() => expect(invalidate).toHaveBeenCalledTimes(1));
      client.setQueryData(PARKED, [{ name: "payments" }]);
      shell.unmount();
      act(() => {
        if (changed === "all") namesRebound();
        else namesRebound({ names: [changed], checking: false });
        useClusterStore.setState({ isConnected: false });
        useClusterStore.setState({ isConnected: true });
      });
      const expected = changed === "dev" ? [{ name: "payments" }] : undefined;
      expect.soft(client.getQueryData(PARKED)).toEqual(expected);
      const first: unknown[] = [];
      renderHook(
        () => {
          usePrefetchCoreLists();
          first.push(client.getQueryData(PARKED));
        },
        { wrapper }
      );
      expect(first[0]).toEqual(expected);
    }
  );

  it.each(["released", "rebound", "expired"])(
    "does not restore a %s session's list",
    async (why) => {
      client.setDefaultOptions({ queries: { gcTime: Infinity } });
      renderHook(() => usePrefetchCoreLists(), { wrapper });
      await waitFor(() => expect(invalidate).toHaveBeenCalledTimes(1));
      client.setQueryData(PARKED, ["prod"], {
        updatedAt: Date.now() - (why === "expired" ? 60000 : 100),
      });
      switchTo("staging-eu");
      if (why === "rebound") namesRebound();
      if (why === "released")
        act(() => useClusterStore.setState({ live: ["staging-eu"] }));
      switchTo("prod-eu");
      expect(client.getQueryData(PARKED)).toBeUndefined();
    }
  );

  /** Another account in the same context may be unable to read any of the previous account's rows. */
  it("discards the first account's rows and details before showing a new cloud session", async () => {
    client.setDefaultOptions({ queries: { retry: false, gcTime: Infinity } });
    const detail = queryKeys.detail(ResourceType.ConfigMap, "shop", "web");
    const { result } = renderHook(
      () => {
        usePrefetchCoreLists();
        return useClusterOverview([]);
      },
      { wrapper }
    );
    await waitFor(() => expect(result.current.data?.counts.pods).toBe(3));
    vi.mocked(commands.getClusterOverview).mockRejectedValueOnce(
      new Error("pods is forbidden (code: 403)")
    );
    const config = { namespace: "shop", name: "web" };
    client.setQueryData(PARKED, { rows: [config], unread: [] });
    client.setQueryData(detail, config);
    await act(() =>
      useClusterStore.getState().connect("prod-eu", {
        login: {
          binding: "prod-eu",
          provider: "awsSso",
          identity: "reader",
          configuration: null,
          project: null,
        },
      })
    );
    expect(useClusterStore.getState().isConnected).toBe(true);
    expect(client.getQueryData(PARKED)).toBeUndefined();
    expect(client.getQueryData(detail)).toBeUndefined();
    await waitFor(() =>
      expect(result.current.error?.message).toContain("forbidden")
    );
    expect(result.current.data).toBeUndefined();
  });

  /** While focus is in flight, the disabled namespace query still carries the old cluster's refusal. */
  it("waits for the new cluster to refuse namespaces before narrowing its scope", async () => {
    useClusterStore.setState({
      live: ["prod-eu", "stage"],
      namespaceScope: ["shop"],
      currentNamespace: "shop",
    });
    useNamespaceRecencyStore.getState().record("stage", ["ops"]);
    vi.mocked(commands.listNamespaces).mockRejectedValueOnce(
      new Error("namespaces is forbidden (code: 403)")
    );
    const { result } = renderHook(
      () => {
        usePrefetchCoreLists();
        useRefusedScope();
        return useNamespaceList().state;
      },
      { wrapper }
    );
    await waitFor(() => expect(result.current).toBe("refused"));
    let finish!: () => void;
    vi.mocked(commands.focusCluster).mockReturnValueOnce(
      new Promise((resolve) => {
        finish = () => resolve({ context: "stage" } as ClusterInfo);
      })
    );
    let switching!: Promise<void>;
    act(() => {
      switching = useClusterStore.getState().connect("stage");
    });
    const during = useClusterStore.getState().namespaceScope;
    await act(async () => {
      finish();
      await switching;
    });
    await waitFor(() => expect(result.current).toBe("listed"));
    expect(during).toEqual([]);
    expect(useClusterStore.getState().namespaceScope).toEqual([]);
  });

  it("flushes the cache once per landing, not once per scope", async () => {
    renderHook(() => usePrefetchCoreLists(), { wrapper });
    await waitFor(() => expect(invalidate).toHaveBeenCalledTimes(1));

    // The session ends and the same cluster reconnects — same context, same
    // scope, new landing. Everything asked in between was asked of nothing.
    act(() => useClusterStore.setState({ isConnected: false }));
    act(() => useClusterStore.setState({ isConnected: true }));
    await waitFor(() => expect(invalidate).toHaveBeenCalledTimes(2));
  });

  /**
   * A resource key carries no context, so an invalidation leaves the cluster
   * the reader just left on screen until the refetch answers — and where the
   * new cluster refuses the read, it never answers and those rows stay. The
   * pods of one cluster were drawn under another cluster's name, ages
   * ticking, for as long as the window was open.
   */
  it("drops the answers of the cluster left behind, rather than marking them stale", async () => {
    // Nothing observes this entry, and the harness collects those at once —
    // which would empty it whatever the hook did, and the assertion would
    // hold over the bug it is written to catch.
    client.setQueryDefaults(PARKED, { gcTime: Infinity });
    client.setQueryData(PARKED, [{ name: "shop-db-1" }]);
    renderHook(() => usePrefetchCoreLists(), { wrapper });
    await waitFor(() => expect(invalidate).toHaveBeenCalledTimes(1));

    act(() =>
      useClusterStore.setState({
        currentContext: "staging-eu",
        lastConnected: "staging-eu",
      })
    );
    await waitFor(() => expect(client.getQueryData(PARKED)).toBeUndefined());
  });

  /**
   * The drop has to happen in the store's own update, not in an effect after
   * the frame: in between, the page under the new cluster's name drew the
   * last one's rows. Fails if the drop waits for React to render.
   */
  it("drops them before the landing's first frame can draw them", async () => {
    client.setQueryDefaults(PARKED, { gcTime: Infinity });
    client.setQueryData(PARKED, [{ name: "shop-db-1" }]);
    renderHook(() => usePrefetchCoreLists(), { wrapper });
    await waitFor(() => expect(invalidate).toHaveBeenCalledTimes(1));

    useClusterStore.setState({
      currentContext: "staging-eu",
      lastConnected: "staging-eu",
    });

    expect(client.getQueryData(PARKED)).toBeUndefined();
  });

  /**
   * The same cluster reconnecting is the case the flush exists for, and it
   * must stay a flush: dropping every answer there would send every open
   * screen back to its skeleton on a session that merely renewed.
   */
  it("keeps what it has when the landing is the same cluster again", async () => {
    renderHook(() => usePrefetchCoreLists(), { wrapper });
    await waitFor(() => expect(invalidate).toHaveBeenCalledTimes(1));

    client.setQueryDefaults(PARKED, { gcTime: Infinity });
    client.setQueryData(PARKED, [{ name: "shop-db-1" }]);
    act(() => useClusterStore.setState({ isConnected: false }));
    act(() => useClusterStore.setState({ isConnected: true }));
    await waitFor(() => expect(invalidate).toHaveBeenCalledTimes(2));
    expect(client.getQueryData(PARKED)).toEqual([{ name: "shop-db-1" }]);
  });

  /**
   * k3s names every cluster `default`. Once the kubeconfig files change, the
   * name the window lands on again can be another cluster, and its lists
   * mounted onto the last one's rows. Fails if a landing under the same name
   * after the files changed keeps what was cached before, or drops it only
   * after the frame.
   */
  it("drops them when the kubeconfig files changed under the name it lands on again", async () => {
    client.setQueryDefaults(PARKED, { gcTime: Infinity });
    client.setQueryData(PARKED, [{ name: "shop-db-1" }]);
    renderHook(() => usePrefetchCoreLists(), { wrapper });
    await waitFor(() => expect(invalidate).toHaveBeenCalledTimes(1));

    namesRebound();
    act(() => useClusterStore.setState({ isConnected: false }));
    expect(client.getQueryData(PARKED)).toEqual([{ name: "shop-db-1" }]);
    useClusterStore.setState({ isConnected: true });

    expect(client.getQueryData(PARKED)).toBeUndefined();
  });

  /**
   * The files can change at the front door, where the shell and this hook
   * are not mounted. Fails if the change is forgotten by the time the shell
   * mounts and the window lands on the name it was last on.
   */
  it("drops them when the files changed while the shell was away", async () => {
    client.setQueryDefaults(PARKED, { gcTime: Infinity });
    client.setQueryData(PARKED, [{ name: "shop-db-1" }]);
    useClusterStore.setState({ isConnected: false });
    namesRebound();

    renderHook(() => usePrefetchCoreLists(), { wrapper });
    useClusterStore.setState({ isConnected: true });

    expect(client.getQueryData(PARKED)).toBeUndefined();
  });

  it("does not flush again for a mere re-render of the same landing", async () => {
    const { rerender } = renderHook(() => usePrefetchCoreLists(), { wrapper });
    await waitFor(() => expect(invalidate).toHaveBeenCalledTimes(1));
    rerender();
    expect(invalidate).toHaveBeenCalledTimes(1);
  });

  it("warms a new namespace without restarting reads for the session", async () => {
    client.setDefaultOptions({ queries: { retry: false, gcTime: Infinity } });
    renderHook(() => usePrefetchCoreLists(), { wrapper });
    await waitFor(() => expect(invalidate).toHaveBeenCalledTimes(1));
    client.setQueryData(PARKED, { rows: [{ name: "one" }], unread: [] });
    act(() => useClusterStore.setState({ namespaceScope: ["shop"] }));
    await waitFor(() =>
      expect(client.getQueryData(queryKeys.podRows("shop"))).toBeDefined()
    );
    expect(client.getQueryState(PARKED)?.isInvalidated).toBe(false);
    expect(invalidate).toHaveBeenCalledTimes(1);
  });

  it("serves a quick return from cache but still honors an invalidation", async () => {
    const get = vi.mocked(commands.getClusterOverview);
    get.mockClear();
    const key = queryKeys.clusterOverview("prod-eu");
    const old = { counts: { pods: 5 } };
    client.setQueryData(key, old, { updatedAt: Date.now() - 2500 });
    const { result } = renderHook(() => useClusterOverview([]), { wrapper });
    expect(result.current.data).toEqual(old);
    expect(get).not.toHaveBeenCalled();
    await act(async () => client.invalidateQueries({ queryKey: key }));
    await waitFor(() => expect(result.current.data?.counts.pods).toBe(3));
  });

  /**
   * The claim the hook is for: it warms the exact keys those pages read.
   * Nothing asserted it — every prefetch could be deleted with all 3044
   * frontend tests green — so a key that drifts from `useClusterOverview`'s
   * or from `queryKeys` would warm an entry no screen ever reads, and the
   * landing would go back to spending its first second asking.
   */
  it("warms the keys the first screens read, not keys of its own", async () => {
    // Nothing observes a prefetched entry, and the harness collects those at
    // once — which would empty every key whatever the hook did.
    client.setDefaultOptions({ queries: { retry: false, gcTime: Infinity } });
    renderHook(() => usePrefetchCoreLists(), { wrapper });

    await waitFor(() => {
      expect(client.getQueryData(queryKeys.clusterOverview("prod-eu"))).toEqual(
        { counts: { pods: 3 } }
      );
    });
    const nothing = { rows: [], unread: [] };
    await waitFor(() => {
      expect(client.getQueryData(queryKeys.podRows(null))).toEqual(nothing);
    });
    expect(
      client.getQueryData(queryKeys.resources(ResourceType.Deployment, null))
    ).toEqual(nothing);
    expect(
      client.getQueryData(queryKeys.resources(ResourceType.Service, null))
    ).toEqual(nothing);
  });

  /**
   * Several namespaces have no wire value, and the store's `""` for them
   * warmed the whole cluster's lists: keys no page on that selection reads,
   * and lists a namespace-scoped token is refused.
   */
  it("warms the selection's own keys when several namespaces are selected", async () => {
    client.setDefaultOptions({ queries: { retry: false, gcTime: Infinity } });
    useClusterStore.setState({ namespaceScope: ["shop", "staging"] });
    renderHook(() => usePrefetchCoreLists(), { wrapper });

    await waitFor(() => {
      expect(
        client.getQueryData(queryKeys.podRows("shop,staging"))
      ).toBeDefined();
    });
    expect(commands.listDeploymentsIn).toHaveBeenCalledWith([
      "shop",
      "staging",
    ]);
    expect(
      client.getQueryData(queryKeys.resources(ResourceType.Service, null))
    ).toBeUndefined();
  });

  /**
   * The store says "every namespace" as `""` and the page asks with an empty
   * scope; the overview was keyed by hand on both sides. Fails if the prefetch and
   * `useClusterOverview` key one scope apart: the page asks again on mount
   * and the landing's most expensive request was spent for nothing.
   */
  it.each([
    ["every namespace", [], []],
    ["one namespace", ["shop"], ["shop"]],
    ["several namespaces", ["shop", "staging"], ["shop", "staging"]],
  ])(
    "opens the overview on the answer the landing asked for, for %s",
    async (_, storeSays, pageAsks) => {
      const getClusterOverview = vi.mocked(commands.getClusterOverview);
      getClusterOverview.mockClear();
      client.setDefaultOptions({ queries: { retry: false, gcTime: Infinity } });
      useClusterStore.setState({ namespaceScope: storeSays });
      renderHook(() => usePrefetchCoreLists(), { wrapper });
      await waitFor(() =>
        expect(
          client.getQueryData(queryKeys.clusterOverview("prod-eu", pageAsks))
        ).toBeDefined()
      );

      const { result } = renderHook(() => useClusterOverview(pageAsks), {
        wrapper,
      });
      await waitFor(() =>
        expect(result.current.data).toEqual({ counts: { pods: 3 } })
      );
      expect(getClusterOverview).toHaveBeenCalledTimes(1);
    }
  );
});
