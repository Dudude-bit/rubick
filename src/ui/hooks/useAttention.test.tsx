import { act, type ReactNode } from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import type {
  ClusterOverview,
  GatewayApiDetection,
  GatewayInfo,
} from "@/generated/types";

import { listAccessOf } from "@/test/list-access";
import { queryKeys } from "@/lib/query-keys";

const commands = vi.hoisted(() => ({
  getClusterOverview: vi.fn(),
  listServiceHealthInputs: vi.fn(),
  listIngressHealthInputs: vi.fn(),
  listAutoscalersIn: vi.fn(),
  listPersistentVolumeClaimsIn: vi.fn(),
  resolveIngressClass: vi.fn(),
  getTlsCertificates: vi.fn(),
  detectGatewayApi: vi.fn(),
  checkListAccess: vi.fn(),
  listGateways: vi.fn(),
  listGatewayClasses: vi.fn(),
  listListenerSets: vi.fn(),
  listGatewayRoutesIn: vi.fn(),
  listGatewaysIn: vi.fn(),
  listServiceBacking: vi.fn(),
  detectInClusterExtensions: vi.fn(),
}));

vi.mock("@/lib/commands", () => ({ commands }));

const controllers = vi.hoisted(() => ({ tls: [] as unknown[] }));
vi.mock("@/integrations", async (original) => {
  const real = await original<typeof import("@/integrations")>();
  return {
    ...real,
    useCapabilities: (key: string) =>
      key === "ingress.tls"
        ? controllers.tls
        : real.useCapabilities(key as never),
  };
});

const { useAttention } = await import("./useAttention");
const { usePlainHosts } = await import("./useIngressHealth");
const { useClusterStore } = await import("@/stores/clusterStore");
const { useWindowActivity } = await import("@/lib/window-activity");
const { REFRESH_INTERVALS, STALE_TIMES } = await import("@/lib/refresh");

const OVERVIEW = {
  problems: [],
  problemsTruncated: 0,
  warningsShort: [],
  unconfirmed: [],
  unread: [],
} as unknown as ClusterOverview;

const EMPTY = { rows: [], unread: [] };

const NO_GATEWAY_API: GatewayApiDetection = {
  installed: false,
  bundleVersion: null,
  channel: null,
  mixedBundle: null,
  kinds: [],
};

function wrapper(
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
) {
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
}

beforeEach(() => {
  for (const command of Object.values(commands)) command.mockReset();
  commands.getClusterOverview.mockResolvedValue(OVERVIEW);
  commands.listServiceHealthInputs.mockResolvedValue(EMPTY);
  commands.listIngressHealthInputs.mockResolvedValue(EMPTY);
  commands.listAutoscalersIn.mockResolvedValue(EMPTY);
  commands.listPersistentVolumeClaimsIn.mockResolvedValue(EMPTY);
  commands.detectGatewayApi.mockResolvedValue(NO_GATEWAY_API);
  commands.detectInClusterExtensions.mockResolvedValue([]);
  commands.listListenerSets.mockResolvedValue([]);
  commands.checkListAccess.mockResolvedValue([]);
  useClusterStore.setState({
    isConnected: true,
    currentContext: "prod",
    namespaceScope: ["shop"],
  });
});

describe("the reads behind Needs attention", () => {
  /**
   * Marco's token may list pods and not autoscalers. The refusal has to
   * reach the list as a kind not checked, with the cluster's code, rather
   * than as a scope with no autoscaler in trouble. Fails if a failed read is
   * handed on as an empty one.
   */
  it("carries a refused list as a kind not checked", async () => {
    commands.listAutoscalersIn.mockRejectedValue({
      code: "PERMISSION_DENIED",
      message: "horizontalpodautoscalers.autoscaling is forbidden",
    });

    const { result } = renderHook(() => useAttention(), { wrapper: wrapper() });

    await waitFor(() =>
      expect(
        result.current?.checks.find(
          (check) => check.kind === "HorizontalPodAutoscaler"
        )?.state
      ).toBe("unread")
    );
    const hpa = result.current!.checks.find(
      (check) => check.kind === "HorizontalPodAutoscaler"
    )!;
    expect(hpa.unread[0].code).toBe("PERMISSION_DENIED");
    expect(result.current!.complete).toBe(false);
    expect(commands.listAutoscalersIn).toHaveBeenCalledWith(["shop"]);
  });

  /** Every list answered is the one complete answer, and only once they all have. */
  it("is complete once every list has answered, and not before", async () => {
    let answer: (value: typeof EMPTY) => void = () => {};
    commands.listPersistentVolumeClaimsIn.mockReturnValue(
      new Promise((resolve) => (answer = resolve))
    );

    const { result } = renderHook(() => useAttention(), { wrapper: wrapper() });

    await waitFor(() => expect(result.current).not.toBeNull());
    await waitFor(() =>
      expect(
        result.current!.checks.filter((check) => check.state !== "read")
      ).toEqual([
        { kind: "PersistentVolumeClaim", state: "reading", unread: [] },
      ])
    );
    expect(result.current!.complete).toBe(false);

    answer(EMPTY);
    await waitFor(() => expect(result.current!.complete).toBe(true));
  });

  /**
   * marco, refused the Gateways list, got "Something went wrong": a lock is
   * a new object on every render, the count depended on it, and the shell
   * writes a changed count to a store, which renders again. Fails if a
   * refused Gateway API read gives the count a new identity per render.
   */
  it("keeps one answer across renders where Gateway API is refused", async () => {
    commands.detectGatewayApi.mockResolvedValue({
      ...NO_GATEWAY_API,
      installed: true,
      kinds: [
        {
          kind: "Gateway",
          plural: "gateways",
          versions: ["v1"],
          readVersion: "v1",
        },
        {
          kind: "HTTPRoute",
          plural: "httproutes",
          versions: ["v1"],
          readVersion: "v1",
        },
      ],
    });
    commands.checkListAccess.mockImplementation(
      listAccessOf({ gateways: false, httproutes: false })
    );

    const { result, rerender } = renderHook(() => useAttention(), {
      wrapper: wrapper(),
    });

    await waitFor(() =>
      expect(result.current?.checks).toContainEqual(
        expect.objectContaining({ kind: "Gateway", state: "unread" })
      )
    );
    const first = result.current;
    rerender();
    expect(result.current).toBe(first);
  });

  /**
   * The rail went red over bad-gw while the count every screen keeps said
   * nothing of it. Fails if the Gateways the rail reads stop reaching the
   * count, or discovery that has not answered lets the count call itself
   * whole.
   */
  it("counts a Gateway its controller refused, once Gateway API has answered", async () => {
    const said = (type: string, status: string, reason: string) => ({
      type,
      status,
      reason,
      message: null,
      lastTransitionTime: null,
    });
    const badGw = {
      uid: "",
      name: "bad-gw",
      namespace: "shop",
      apiVersion: "gateway.networking.k8s.io/v1",
      className: "traefik",
      listenerSets: [],
      listenerSetsKnown: true,
      listeners: [],
      addresses: [],
      conditions: [said("Accepted", "False", "ListenersNotValid")],
      generation: 1,
      labels: {},
      annotations: {},
      createdAt: null,
    } as unknown as GatewayInfo;
    let discovered: (value: GatewayApiDetection) => void = () => {};
    commands.detectGatewayApi.mockReturnValue(
      new Promise((resolve) => (discovered = resolve))
    );
    commands.listGateways.mockResolvedValue([badGw]);
    commands.listGatewaysIn.mockResolvedValue({ rows: [badGw], unread: [] });
    commands.listGatewayClasses.mockResolvedValue([
      {
        name: "traefik",
        controllerName: "traefik.io/gateway-controller",
        accepted: true,
        conditions: [],
      },
    ]);

    const { result } = renderHook(() => useAttention(), { wrapper: wrapper() });

    await waitFor(() =>
      expect(result.current?.checks).toContainEqual({
        kind: "Gateway",
        state: "reading",
        unread: [],
      })
    );
    expect(result.current!.complete).toBe(false);

    discovered({
      ...NO_GATEWAY_API,
      installed: true,
      kinds: [
        {
          kind: "Gateway",
          plural: "gateways",
          versions: ["v1"],
          readVersion: "v1",
        },
        {
          kind: "GatewayClass",
          plural: "gatewayclasses",
          versions: ["v1"],
          readVersion: "v1",
        },
      ],
    });
    await waitFor(() =>
      expect(
        result.current!.items.map((item) => [item.kind, item.name, item.reason])
      ).toEqual([["Gateway", "bad-gw", "ListenersNotValid"]])
    );
    expect(result.current!.byNamespace.get("shop")).toBe(1);
  });
});

/** A partial scope result omits the failed namespace entirely, unlike a failed poll which keeps cached rows. */
it("keeps the last Service problem in shop while only tools answers, then drops it on a successful empty read", async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const scope = ["shop", "tools"];
  const row = (namespace: string, ready: number) => ({
    namespace,
    networks: [],
    unread: [],
    groups: [
      {
        names: ["ledger"],
        type: "ClusterIP",
        selectorless: false,
        ready,
        draining: 0,
        notReady: 0,
        unrouted: 0,
        targets: [],
      },
    ],
  });
  const tools = row("tools", 1);
  commands.listServiceHealthInputs.mockResolvedValue({
    rows: [row("shop", 0), tools],
    unread: [],
  });
  const { result } = renderHook(() => useAttention({ scope }), {
    wrapper: wrapper(client),
  });
  const key = queryKeys.serviceHealthInputs(scope);
  const service = () =>
    result.current?.checks.find((check) => check.kind === "Service");
  await waitFor(() => expect(result.current?.items).toHaveLength(1));
  const at = client.getQueryState(key)!.dataUpdatedAt;
  expect(at).toBeGreaterThan(0);
  expect(result.current!.items[0]).toMatchObject({
    name: "ledger",
    namespace: "shop",
    kind: "Service",
  });
  const partial = async (code: string) => {
    commands.listServiceHealthInputs.mockResolvedValue({
      rows: [tools],
      unread: [{ namespace: "shop", code, message: "list unavailable" }],
    });
    await act(() => client.refetchQueries({ queryKey: key }));
    await waitFor(() => expect(service()?.unread[0]?.code).toBe(code));
  };
  await partial("PERMISSION_DENIED");
  expect(result.current!.complete).toBe(false);
  expect(result.current!.items).toMatchObject([
    {
      name: "ledger",
      namespace: "shop",
      stale: true,
      lastKnown: { at, refused: true },
    },
  ]);
  expect(result.current!.byNamespace.get("shop")).toBe(1);
  expect(result.current!.byNamespace.get("tools") ?? 0).toBe(0);
  await partial("NO_ANSWER");
  expect(result.current!.items).toMatchObject([
    {
      name: "ledger",
      namespace: "shop",
      stale: true,
      lastKnown: { at, refused: false },
    },
  ]);
  commands.listServiceHealthInputs.mockResolvedValue({
    rows: [tools],
    unread: [],
  });
  await act(() => client.refetchQueries({ queryKey: key }));
  await waitFor(() => expect(service()?.state).toBe("read"));
  expect(result.current!.items).toEqual([]);
  expect(result.current!.total).toBe(0);
  expect(commands.listServiceHealthInputs).toHaveBeenCalledWith(scope);
});

describe("a pod's problem when the next read of pods is refused", () => {
  /**
   * Pods refused, and the row, the peek and the page chip all
   * fell back to green "Running" because the count dropped the pod's
   * problem with the read. Fails if the count stops handing on the last
   * told problem, marked stale, while the Pod check is unread.
   */
  it("keeps the pod's last problem, stale, until pods are read again", async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    commands.getClusterOverview.mockResolvedValue({
      ...OVERVIEW,
      problems: [
        {
          severity: "warning",
          kind: "Pod",
          name: "node-5skbg",
          namespace: "shop",
          reason: "Unhealthy",
          detail: null,
          since: null,
          restarts: 1,
          foldedPods: null,
          replaced: false,
        },
      ],
    });
    const { result } = renderHook(() => useAttention(), {
      wrapper: wrapper(client),
    });
    await waitFor(() => expect(result.current?.items).toHaveLength(1));
    expect(result.current!.items[0].stale).toBeUndefined();

    commands.getClusterOverview.mockResolvedValue({
      ...OVERVIEW,
      unread: [
        {
          kind: "Pod",
          namespace: null,
          code: "PERMISSION_DENIED",
          message: "pods is forbidden",
        },
      ],
    });
    await act(() => client.refetchQueries({ queryKey: ["cluster-overview"] }));
    await waitFor(() => expect(result.current?.items[0]?.stale).toBe(true));
    expect(result.current!.items[0].lastKnown?.refused).toBe(true);
    expect(result.current!.complete).toBe(false);

    commands.getClusterOverview.mockResolvedValue(OVERVIEW);
    await act(() => client.refetchQueries({ queryKey: ["cluster-overview"] }));
    await waitFor(() => expect(result.current?.items).toEqual([]));
  });
});

describe("what the count asks about each Ingress", () => {
  afterEach(() => {
    controllers.tls = [];
  });

  const supplier = (replacesSpec: boolean) => {
    const ask = vi.fn(async (wanted: unknown[]) => wanted.map(() => []));
    return replacesSpec ? Object.assign(ask, { replacesSpec: true }) : ask;
  };

  /** Addressed Ingresses of one class in one namespace, each naming a host and a Secret that is not there. */
  const settled = async (count: number, client?: QueryClient) => {
    commands.listIngressHealthInputs.mockResolvedValue({
      rows: Array.from({ length: count }, (_, at) => ({
        name: `shop-${at}`,
        namespace: "shop",
        className: "nginx",
        rules: [{ host: `shop-${at}.example.com`, paths: [] }],
        defaultBackend: null,
        loadBalancerIps: ["34.1.2.3"],
        tlsConfigs: [
          {
            hosts: [`shop-${at}.example.com`],
            secretName: `tls-${at}`,
            isCatchAll: false,
          },
        ],
      })),
      unread: [],
    });
    commands.resolveIngressClass.mockResolvedValue({
      requested: "nginx",
      resolved: "nginx",
      controller: "k8s.io/ingress-nginx",
      viaDefault: false,
      available: [],
    });
    commands.getTlsCertificates.mockImplementation(
      async (_namespace: string, names: string[]) =>
        names.map((secretName) => ({
          secretName,
          certificate: null,
          problem: { says: "noSecret" },
        }))
    );
    for (const command of Object.values(commands)) command.mockClear();
    const { result, unmount } = renderHook(() => useAttention(), {
      wrapper: wrapper(client),
    });
    await waitFor(() =>
      expect(
        result.current?.checks.find((check) => check.kind === "Ingress")?.state
      ).toMatch(/^(read|unread)$/)
    );
    const attention = result.current!;
    unmount();
    return {
      attention,
      requests: Object.values(commands).reduce(
        (sum, command) => sum + command.mock.calls.length,
        0
      ),
    };
  };

  /**
   * The count on every screen asked every `ingress.tls` supplier about every
   * Ingress in the cluster: a GET each on AWS and Azure, the whole Ingress
   * list on Traefik. Fails if the shell reaches a supplier at all, or if
   * what it asks of the cluster grows with the number of Ingresses.
   */
  it("asks no controller, and no more of the cluster for sixty Ingresses than for three", async () => {
    const traefik = supplier(true);
    const cloud = supplier(false);
    controllers.tls = [traefik, cloud];

    const few = await settled(3);
    const many = await settled(60);

    expect(traefik).not.toHaveBeenCalled();
    expect(cloud).not.toHaveBeenCalled();
    expect(many.requests).toBe(few.requests);
  });

  /**
   * Unasked, the shell cannot call a missing Secret a fault where a
   * controller may never present it. Fails if it counts the Ingress as
   * broken anyway, or drops it without saying it was not checked.
   */
  it("says a missing TLS Secret was not checked where a controller here could serve the host plain", async () => {
    controllers.tls = [supplier(true)];

    const { attention } = await settled(2);

    expect(attention.items.filter((item) => item.kind === "Ingress")).toEqual(
      []
    );
    const check = attention.checks.find((entry) => entry.kind === "Ingress")!;
    expect(check.state).toBe("unread");
    expect(check.unread.map((entry) => entry.message)).toEqual([
      "No Secret named tls-0 for its TLS, and its controller was not asked whether it serves these hosts over TLS at all",
      "No Secret named tls-1 for its TLS, and its controller was not asked whether it serves these hosts over TLS at all",
    ]);
    expect(attention.complete).toBe(false);
  });

  /**
   * With the Ingress list open, its controller had answered and the list was
   * definite while the count beside it said "not checked". Fails if the
   * count stops reading the answer the list put in the cache, or asks.
   */
  it("reads what the Ingress list was told, without asking", async () => {
    const traefik = Object.assign(
      vi.fn(async (wanted: Array<{ hosts: string[] }>) =>
        wanted.map(({ hosts }) =>
          hosts.map((host) => ({
            host,
            terminated: false,
            by: { key: "traefikTlsNotServed" },
            replacesSpec: true,
          }))
        )
      ),
      { replacesSpec: true }
    );
    controllers.tls = [traefik];
    const rows = [0, 1].map((at) => ({
      namespace: "shop",
      name: `shop-${at}`,
      rules: [{ host: `shop-${at}.example.com`, paths: [] }],
    }));
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const list = renderHook(() => usePlainHosts(rows as never, true), {
      wrapper: wrapper(client),
    });
    await waitFor(() =>
      expect(list.result.current(rows[0], "shop-0.example.com")).toBe(true)
    );

    const { attention } = await settled(2, client);

    expect(traefik).toHaveBeenCalledTimes(1);
    const check = attention.checks.find((entry) => entry.kind === "Ingress")!;
    expect(check).toMatchObject({ state: "read", unread: [] });
    expect(attention.items.filter((item) => item.kind === "Ingress")).toEqual(
      []
    );
  });

  /**
   * The count read the Ingress's row, which had no annotations, against an
   * IngressClass list that has no `gce`: every GKE Ingress was an error on
   * every screen. Fails if the row's annotated class and its address do not
   * reach the verdict; the same Ingress named by the spec is the control.
   */
  it("does not count an addressed Ingress classed by its annotation as served by nobody", async () => {
    const counted = async (classAnnotated: boolean) => {
      commands.listIngressHealthInputs.mockResolvedValue({
        rows: [
          {
            name: "shop",
            namespace: "shop",
            className: "gce",
            ...(classAnnotated && { classAnnotated }),
            rules: [],
            defaultBackend: null,
            loadBalancerIps: ["34.1.2.3"],
            tlsConfigs: [],
          },
        ],
        unread: [],
      });
      commands.resolveIngressClass.mockResolvedValue({
        requested: "gce",
        resolved: null,
        controller: null,
        viaDefault: false,
        available: [],
      });
      const { result, unmount } = renderHook(() => useAttention(), {
        wrapper: wrapper(),
      });
      await waitFor(() =>
        expect(
          result.current?.checks.find((check) => check.kind === "Ingress")
            ?.state
        ).toBe("read")
      );
      const reasons = result
        .current!.items.filter((item) => item.kind === "Ingress")
        .map((item) => item.reason);
      unmount();
      return reasons;
    };

    expect(await counted(true)).toEqual([]);
    expect(await counted(false)).toEqual(["no controller"]);
  });

  /**
   * An Ingress that names no class, with no default IngressClass and no
   * address, was an error on every screen of a cluster whose Traefik serves
   * it. Fails if the count says "no controller" where one that takes such an
   * Ingress was found, or stops saying it where the scan found none.
   */
  it("does not count a classless Ingress as served by nobody where a controller here takes one", async () => {
    const counted = async (traefik: boolean) => {
      commands.detectInClusterExtensions.mockResolvedValue([
        { id: "traefik", installed: traefik, version: null },
        { id: "gke-ingress", installed: false, version: null },
      ]);
      commands.listIngressHealthInputs.mockResolvedValue({
        rows: [
          {
            name: "shop",
            namespace: "shop",
            className: null,
            rules: [],
            defaultBackend: null,
            loadBalancerIps: [],
            tlsConfigs: [],
          },
        ],
        unread: [],
      });
      commands.resolveIngressClass.mockResolvedValue({
        requested: null,
        resolved: null,
        controller: null,
        viaDefault: false,
        available: [],
      });
      const { result, unmount } = renderHook(() => useAttention(), {
        wrapper: wrapper(),
      });
      const check = () =>
        result.current?.checks.find((entry) => entry.kind === "Ingress");
      await waitFor(() =>
        expect(check()?.state).toBe(traefik ? "unread" : "read")
      );
      const said = [
        result
          .current!.items.filter((item) => item.kind === "Ingress")
          .map((item) => item.reason),
        check()!.unread.map((entry) => entry.message),
      ];
      unmount();
      return said;
    };

    expect(await counted(true)).toEqual([
      [],
      [expect.stringContaining("Installed here: Traefik.")],
    ]);
    expect(await counted(false)).toEqual([["no controller"], []]);
  });

  /** A cloud's supplier only adds to spec.tls, so its silence takes no fault away. */
  it("still counts a missing TLS Secret where no controller here replaces spec.tls", async () => {
    controllers.tls = [supplier(false)];

    const { attention } = await settled(2);

    expect(
      attention.items
        .filter((item) => item.kind === "Ingress")
        .map((item) => [item.name, item.tone, item.reason])
    ).toEqual([
      ["shop-0", "err", "missing TLS Secret"],
      ["shop-1", "err", "missing TLS Secret"],
    ]);
  });
});

describe("how often the lists behind the count are asked", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useWindowActivity.setState({
      visible: true,
      focused: true,
      interactionAt: 0,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const asked = () =>
    [
      commands.listServiceHealthInputs,
      commands.listIngressHealthInputs,
      commands.listAutoscalersIn,
      commands.listPersistentVolumeClaimsIn,
    ].map((command) => command.mock.calls.length);

  async function advance(ms: number) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  }

  /**
   * The sidebar badge and the status bar on a page about something else.
   * Fails if the shell asks the four lists faster than once a minute, which
   * is what put every Service in the cluster on the wire every ten seconds
   * from the Nodes page, or keeps asking from a hidden window.
   */
  it("asks once a minute from the shell, and not while the window is hidden", async () => {
    renderHook(() => useAttention(), { wrapper: wrapper() });
    await advance(0);
    expect(asked()).toEqual([1, 1, 1, 1]);

    await advance(REFRESH_INTERVALS.shell - 1_000);
    expect(asked()).toEqual([1, 1, 1, 1]);
    await advance(1_001);
    expect(asked()).toEqual([2, 2, 2, 2]);

    act(() => {
      useWindowActivity.setState({ visible: false, focused: false });
    });
    await advance(REFRESH_INTERVALS.shell * 5);
    expect(asked()).toEqual([2, 2, 2, 2]);
  });

  /**
   * Sam's Overview: one list of Services sat a whole minute on the cluster
   * while the rest answered, and the count went on saying every Service was
   * checked. Fails if a re-read waiting past the slow-read grace leaves the
   * kind read, or if it stays "still reading" once the answer lands.
   */
  it("names a list still reading once its re-read waits past the slow-read grace", async () => {
    const { SLOW_READ_MS } = await import("@/lib/read-deadline");
    const { result } = renderHook(() => useAttention({ refresh: "slow" }), {
      wrapper: wrapper(),
    });
    await advance(0);
    expect(result.current?.complete).toBe(true);
    let answer: (value: typeof EMPTY) => void = () => {};
    commands.listServiceHealthInputs.mockReturnValue(
      new Promise((resolve) => (answer = resolve))
    );
    const service = () =>
      result.current?.checks.find((check) => check.kind === "Service")?.state;

    await advance(REFRESH_INTERVALS.slow + SLOW_READ_MS - 1_000);
    expect(service()).toBe("read");
    await advance(2_000);
    expect(service()).toBe("reading");
    expect(result.current?.complete).toBe(false);

    await act(async () => answer(EMPTY));
    await advance(0);
    expect(service()).toBe("read");
  });

  /** Fails if the Overview, the page about these lists, reads them at the shell's minute. */
  it("asks at the Overview's own rate while the Overview reads it", async () => {
    renderHook(() => useAttention({ refresh: "slow" }), {
      wrapper: wrapper(),
    });
    await advance(0);
    expect(asked()).toEqual([1, 1, 1, 1]);

    await advance(REFRESH_INTERVALS.slow + 1);
    expect(asked()).toEqual([2, 2, 2, 2]);
  });

  /**
   * Opening the Overview draws the count the shell already holds, at once.
   * Fails if the two ask under different keys: the Overview would open on
   * "still reading" and send every list a second time.
   */
  it("opens the Overview on the shell's answer without asking again", async () => {
    const shared = wrapper(
      new QueryClient({
        defaultOptions: {
          queries: { retry: false, staleTime: STALE_TIMES.slow },
        },
      })
    );
    renderHook(() => useAttention(), { wrapper: shared });
    await advance(0);
    const fromShell = asked();

    const { result } = renderHook(() => useAttention({ refresh: "slow" }), {
      wrapper: shared,
    });

    expect(result.current?.complete).toBe(true);
    await advance(0);
    expect(asked()).toEqual(fromShell);
  });
});
