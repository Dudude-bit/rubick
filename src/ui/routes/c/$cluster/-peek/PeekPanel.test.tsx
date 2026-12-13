import { load } from "js-yaml";
import { useState, type ReactNode } from "react";
import {
  beforeAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { listen } from "@tauri-apps/api/event";
import { useLocation } from "@tanstack/react-router";
import { QueryClient } from "@tanstack/react-query";
import type {
  ConfigMapInfo,
  CustomResourceDetailInfo,
  EndpointsInfo,
  EventInfo,
  ObjectRef,
  PodInfo,
  ReplicaSetInfo,
  ResourceConnections,
  ServiceInfo,
} from "@/generated/types";

// CodeMirror is loaded behind React.lazy and has nothing to prove here; the
// panel's job is to hand it a manifest.
vi.mock("../-yaml", () => ({
  YamlEditor: ({ value }: { value: string }) => (
    <pre data-testid="yaml-editor">{value}</pre>
  ),
}));

// The vendors' answers, controllable per test: the default is the shape the
// real hooks answer on a cluster with nothing installed, so every other test
// reads exactly as before.
const servicesRoutesSpy = vi.fn();
vi.mock("@/hooks/useServiceRoutes", () => ({
  useServiceRoutes: () => ({
    available: false,
    routes: [],
    isPending: false,
    error: null,
  }),
  useServicesRoutes: (services: unknown) =>
    servicesRoutesSpy(services) ?? {
      available: false,
      routes: new Map(),
      isPending: false,
      error: null,
    },
  useProxyBehind: () => null,
}));

// What the header asks the delivery vendors, seen on its way to the real hook.
const deliveryAsked = vi.fn();
vi.mock("../-delivery/useDelivery", async (original) => {
  const real = await original<typeof import("../-delivery/useDelivery")>();
  return {
    ...real,
    useDelivery: (query: Parameters<typeof real.useDelivery>[0]) => {
      deliveryAsked(query);
      return real.useDelivery(query);
    },
  };
});

// The shell's problems and the lists' watches, absent unless a test names them.
const shell = vi.hoisted(() => ({
  items: [] as unknown[],
  live: new Set<string>(),
}));
vi.mock("@/hooks/useAttention", () => ({
  useAttention: () => (shell.items.length > 0 ? { items: shell.items } : null),
}));
vi.mock("@/hooks/useWatchedList", async (original) => ({
  ...(await original<typeof import("@/hooks/useWatchedList")>()),
  useListLive: (key: unknown) =>
    key !== null && shell.live.has(JSON.stringify(key)),
}));

vi.mock("../-object/AlertsAbout", () => ({
  AlertsAbout: ({ kind, name }: { kind: string; name: string }) => (
    <p>{`alerts about ${kind} ${name}`}</p>
  ),
}));

vi.mock("../-traffic/workload-traffic", () => ({
  WorkloadFlows: ({
    kind,
    name,
    owners,
    frame,
  }: {
    kind: string;
    name: string;
    owners?: { kind: string; name: string }[];
    frame?: (title: string, caption: string, body: ReactNode) => ReactNode;
  }) =>
    frame?.(
      "Traffic",
      "from the page's block",
      <p>{`flows of ${kind} ${name}${(owners ?? []).map((o) => ` owned by ${o.kind} ${o.name}`).join("")}`}</p>
    ),
}));

vi.mock("@/lib/commands", () => ({
  commands: {
    forgetDiscovery: vi.fn(() => Promise.resolve()),
    getPod: vi.fn(),
    getManifest: vi.fn(),
    getServedObject: vi.fn(),
    listEvents: vi.fn(),
    listLatestEvents: vi.fn(),
    getConfigmap: vi.fn(),
    getConfigmapData: vi.fn(),
    getDeployment: vi.fn(),
    getStatefulset: vi.fn(),
    getDaemonset: vi.fn(),
    getJob: vi.fn(),
    getCronjob: vi.fn(),
    listJobs: vi.fn(),
    getPodSetupWarnings: vi.fn(),
    getDeploymentPods: vi.fn(),
    getReplicaset: vi.fn(),
    getDeploymentReplicasets: vi.fn(),
    streamPodLogs: vi.fn(),
    stopLogStream: vi.fn(),
    logStreamSubscribed: vi.fn(),
    getPodLogs: vi.fn(),
    getClusterInfo: vi.fn(),
    getEndpoints: vi.fn(),
    deletePod: vi.fn(),
    restartPod: vi.fn(),
    restartDeployment: vi.fn(),
    getCustomResource: vi.fn(),
    getCustomResourceYaml: vi.fn(),
    getService: vi.fn(),
    getResourceConnections: vi.fn(),
    getNamespace: vi.fn(),
    getGatewayRoute: vi.fn(),
    listNodes: vi.fn(),
    listPods: vi.fn(),
    listDeployments: vi.fn(),
    listServices: vi.fn(),
    detectGatewayApi: vi.fn(),
    listBackendTlsPolicies: vi.fn(),
    listApiCatalog: vi.fn(() => new Promise(() => {})),
    listCrds: vi.fn(async () => []),
    listRoleBindingsIn: vi.fn(() => new Promise(() => {})),
    listClusterRoleBindings: vi.fn(() => new Promise(() => {})),
    listClusterRoleAggregation: vi.fn(() => new Promise(() => {})),
    subscribeObjectWatch: vi.fn(async () => "pod-stream"),
    subscribeOwnedPodWatch: vi.fn(async () => "owned-pods"),
    resourceWatchSubscribed: vi.fn(async () => undefined),
    unsubscribeResourceWatch: vi.fn(async () => undefined),
  },
}));

const REPLICASET_MANIFEST = `apiVersion: apps/v1
kind: ReplicaSet
metadata:
  name: promo-abc
  labels:
    tier: control
status:
  phase: Active
`;

import { commands } from "@/lib/commands";
import { queryKeys } from "@/lib/query-keys";
import { deliveryOf } from "@/lib/delivery";
import { ROLE_TEXT } from "@/lib/status-role";
import { BACKOFF, REFRESH_INTERVALS } from "@/lib/refresh";
import { useWindowActivity } from "@/lib/window-activity";
import { renderWithRouter } from "@/test/render";
import { usePeek, type PeekTarget } from "@/hooks/usePeek";
import { useClusterStore } from "@/stores/clusterStore";
import { useClusterIdentityStore } from "@/stores/clusterIdentityStore";
import {
  PEEK_WIDTH_DEFAULT,
  useDisplaySettingsStore,
} from "@/stores/displaySettingsStore";
import { PeekPanel } from "./PeekPanel";
import { Toaster } from "@/components/ui/toaster";
import { forgetLastOwners } from "@/hooks/useLastOwners";
import { ResourceRef } from "@/components/object/ResourceRef";
import { preloadPeekContent } from "./peek-loader";
import { pageTab } from "@/hooks/usePeek";
import { PeekHost } from "./peek-dock";
import { useShellAskStore } from "@/stores/shellAskStore";
import * as PopoverPrimitive from "@radix-ui/react-popover";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

function buildPod(overrides: Partial<PodInfo> = {}): PodInfo {
  return {
    name: "crash-demo-56588f6b8c-8bj9v",
    namespace: "k8s-gui-test",
    uid: "pod-uid",
    status: {
      phase: "Running",
      display: "CrashLoopBackOff",
      ready: false,
      conditions: [],
      message: null,
      reason: null,
    },
    nodeName: "k3d-agent-0",
    podIp: "10.42.0.46",
    hostIp: "172.18.0.3",
    containers: [
      {
        name: "app",
        image: "busybox:1.36",
        ready: false,
        state: { running: null, waiting: null, terminated: null },
        lastTerminated: null,
        restartCount: 137,
        ports: [],
        env: [],
        envFrom: [],
      },
    ],
    labels: {},
    annotations: {},
    createdAt: "2026-08-05T00:00:00Z",
    restartCount: 137,
    lastRestartAt: null,
    cpuRequests: null,
    cpuLimits: "100m",
    memoryRequests: null,
    memoryLimits: null,
    ownerReferences: [
      {
        api_version: "apps/v1",
        kind: "ReplicaSet",
        name: "crash-demo-56588f6b8c",
        uid: "rs-uid",
        controller: true,
      },
    ],
    ...overrides,
  } as PodInfo;
}

function buildReplicaSet(
  overrides: Partial<ReplicaSetInfo> = {}
): ReplicaSetInfo {
  return {
    name: "crash-demo-56588f6b8c",
    namespace: "k8s-gui-test",
    uid: "rs-uid",
    replicas: { desired: 1, current: 1, ready: 0, available: 0 },
    revision: null,
    currentRevision: null,
    ownerReferences: [],
    ...overrides,
  } as ReplicaSetInfo;
}

function buildEvent(): EventInfo {
  return {
    name: "crash-demo.1",
    namespace: "k8s-gui-test",
    uid: "event-uid",
    type: "Warning",
    reason: "BackOff",
    message: "Back-off restarting failed container",
    source: "kubelet",
    involvedObject: {
      kind: "Pod",
      name: "crash-demo-56588f6b8c-8bj9v",
      namespace: "k8s-gui-test",
      uid: "pod-uid",
    },
    count: 3832,
    firstTimestamp: "2026-08-05T00:00:00Z",
    lastTimestamp: "2026-08-05T00:10:00Z",
  } as EventInfo;
}

const APPLICATION_MANIFEST = `apiVersion: argoproj.io/v1alpha1
kind: Application
metadata:
  name: shop
`;

function buildApplication(): CustomResourceDetailInfo {
  return {
    name: "shop",
    namespace: "argocd",
    uid: "app-uid",
    apiVersion: "argoproj.io/v1alpha1",
    kind: "Application",
    spec: { project: "default", destination: { namespace: "shop" } },
    status: {
      health: { status: "Degraded" },
      conditions: [{ type: "Ready", status: "False" }],
    },
    labels: { "app.kubernetes.io/part-of": "storefront" },
    annotations: {},
    createdAt: "2026-08-01T09:00:00Z",
    ownerReferences: [],
    generation: null,
    fields: {},
    finalizers: [],
    resourceVersion: "41",
  };
}

function buildConfigMap(): ConfigMapInfo {
  return {
    name: "app-config",
    namespace: "k8s-gui-test",
    uid: "cm-uid",
    dataKeys: ["nginx.conf"],
    labels: {},
    annotations: {},
    createdAt: "2026-08-05T00:00:00Z",
  };
}

function buildServiceInfo(): ServiceInfo {
  return {
    name: "frontend",
    namespace: "storefront",
    uid: "svc-uid",
    type: "ClusterIP",
    sessionAffinity: "None",
    clusterIp: "10.10.19.25",
    externalName: null,
    externalIps: [],
    loadBalancerIps: [],
    ports: [
      {
        name: null,
        port: 3000,
        targetPort: "3000",
        nodePort: null,
        protocol: "TCP",
      },
    ],
    selector: { app: "frontend" },
    labels: {},
    annotations: {},
    createdAt: "2026-08-01T00:00:00Z",
  };
}

function buildEndpointsInfo(): EndpointsInfo {
  return {
    uid: "",
    name: "frontend",
    namespace: "storefront",
    subsets: [],
    createdAt: "2026-08-01T00:00:00Z",
    overCapacity: false,
  };
}

const objRef = (kind: string, name: string, namespace: string): ObjectRef => ({
  kind,
  name,
  namespace,
  existence: "present",
  facts: null,
});

function buildConnections(
  edges: ResourceConnections["edges"] = [],
  subject = objRef("Service", "frontend", "storefront")
): ResourceConnections {
  return {
    subject,
    edges,
    stops: [],
    published: [],
    notLookedAt: [],
  };
}

function Probe() {
  const { pathname, searchStr } = useLocation();
  return <span data-testid="location">{`${pathname}${searchStr}`}</span>;
}

/** Lets a test move the peek to another object the way a row click would. */
function PeekOpener({ target, label }: { target: PeekTarget; label: string }) {
  const { open } = usePeek();
  return (
    <button type="button" onClick={() => open(target)}>
      {label}
    </button>
  );
}

/** The words on the strip, without the glyph or the count beside them. */
const tabNames = () =>
  screen
    .getAllByRole("tab")
    .map((tab) => tab.querySelector("span")?.textContent);

const openTab = (name: string | RegExp) =>
  userEvent.click(screen.getByRole("tab", { name }));

const wrap = (entry: string, ui: ReactNode = <PeekPanel />) => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  wrap.client = client;
  return renderWithRouter(
    <>
      {ui}
      <Probe />
    </>,
    { client, at: entry, route: "/c/$cluster/$" }
  );
};

wrap.client = null as unknown as QueryClient;

const location = () => screen.getByTestId("location").textContent;
const POD_PEEK =
  "/c/prod/events?peek=pods/k8s-gui-test/crash-demo-56588f6b8c-8bj9v";

/** The window has its cluster: an object's events and its neighbourhood are not read before it does. */
const connected = () => useClusterStore.setState({ isConnected: true });

afterEach(() => {
  useClusterStore.setState({ isConnected: false });
});

function mockCluster() {
  vi.mocked(commands.getPod).mockReset().mockResolvedValue(buildPod());
  vi.mocked(commands.getReplicaset)
    .mockReset()
    .mockResolvedValue(buildReplicaSet());
  vi.mocked(commands.getDeploymentReplicasets)
    .mockReset()
    .mockResolvedValue([]);
  vi.mocked(commands.getManifest)
    .mockReset()
    .mockResolvedValue(REPLICASET_MANIFEST);
  vi.mocked(commands.getServedObject)
    .mockReset()
    .mockResolvedValue(load(REPLICASET_MANIFEST));
  vi.mocked(commands.getNamespace)
    .mockReset()
    .mockResolvedValue({
      name: "kube-system",
      uid: "uid-kube-system",
      status: "Active",
      labels: { tier: "control" },
      createdAt: null,
    });
  vi.mocked(commands.listEvents).mockReset().mockResolvedValue([buildEvent()]);
  vi.mocked(commands.listLatestEvents)
    .mockReset()
    .mockResolvedValue({ events: [buildEvent()], short: false });
  vi.mocked(commands.getConfigmap)
    .mockReset()
    .mockResolvedValue(buildConfigMap());
  vi.mocked(commands.getConfigmapData)
    .mockReset()
    .mockResolvedValue({
      values: { "nginx.conf": "worker_processes 1;" },
      withheld: {},
      binary: {},
    });
  vi.mocked(commands.streamPodLogs).mockReset().mockResolvedValue("stream-1");
  vi.mocked(commands.stopLogStream).mockReset().mockResolvedValue(undefined);
  vi.mocked(commands.logStreamSubscribed)
    .mockReset()
    .mockResolvedValue(undefined);
  vi.mocked(commands.deletePod).mockReset().mockResolvedValue(undefined);
  vi.mocked(commands.restartPod).mockReset().mockResolvedValue(undefined);
  vi.mocked(commands.getCustomResource)
    .mockReset()
    .mockResolvedValue(buildApplication());
  vi.mocked(commands.getCustomResourceYaml)
    .mockReset()
    .mockResolvedValue(APPLICATION_MANIFEST);
  vi.mocked(commands.getService)
    .mockReset()
    .mockResolvedValue(buildServiceInfo());
  vi.mocked(commands.getEndpoints)
    .mockReset()
    .mockResolvedValue(buildEndpointsInfo());
  vi.mocked(commands.getResourceConnections)
    .mockReset()
    .mockResolvedValue(buildConnections());
  servicesRoutesSpy.mockReset();
  useDisplaySettingsStore.setState({ peekWidth: PEEK_WIDTH_DEFAULT });
}

// The body is fetched ahead of the first peek in the app; here it is fetched
// once, so every render below opens the panel whole, as a click does.
beforeAll(async () => {
  await preloadPeekContent();
});

describe("PeekPanel", () => {
  beforeEach(mockCluster);

  it("stays out of the way when nothing is peeked", async () => {
    await wrap("/c/prod/events");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(commands.getPod).not.toHaveBeenCalled();
  });

  // The header comes from the URL, so the panel is never an empty box that
  // fills in and shifts under the reader's eye.
  it("names the object before the fetch resolves", async () => {
    vi.mocked(commands.getPod).mockReturnValue(new Promise(() => {}));
    await wrap(POD_PEEK);
    expect(screen.getByRole("dialog")).toHaveTextContent(
      "crash-demo-56588f6b8c-8bj9v"
    );
    expect(screen.getByTestId("peek-skeleton")).toBeInTheDocument();
  });

  /**
   * The panel is named by its title, and the name has to be the object:
   * the kind from `ResourceName`'s hidden span, then the name, and nothing
   * else. A label that leaks in from a control beside it is the identity
   * said twice with a verb in the middle.
   *
   * What this does *not* catch: re-nesting `CopyName` inside `SheetTitle`.
   * Checked by moving it — the computed name is byte-identical either way
   * here, so the arrangement the comment in PeekPanel.tsx defends is not
   * observable in this environment and is not guarded by anything.
   */
  it("announces itself as the object and nothing else", async () => {
    vi.mocked(commands.getPod).mockReturnValue(new Promise(() => {}));
    await wrap(POD_PEEK);
    expect(screen.getByRole("dialog")).toHaveAccessibleName(
      "Pod crash-demo-56588f6b8c-8bj9v"
    );
  });

  /** The badge says what the kubelet last wrote. Once that kubelet stops
   *  answering, the word is a memory: the pods list and the pod page both
   *  drop the colour for it, and this panel drew the same pod confident
   *  green beside them. */
  it("does not paint a pod green when its node stopped reporting", async () => {
    vi.mocked(commands.listNodes).mockResolvedValue([
      {
        name: "k3d-agent-0",
        status: {
          conditions: [
            {
              type: "Ready",
              status: "Unknown",
              reason: "NodeStatusUnknown",
              message: "Kubelet stopped posting node status.",
              lastTransitionTime: "2026-08-31T00:00:00Z",
            },
          ],
        },
      },
    ] as unknown as Awaited<ReturnType<typeof commands.listNodes>>);

    await wrap(POD_PEEK);
    const badge = await screen.findByText("CrashLoopBackOff");

    // The node list arrives after the pod, so the badge starts confident and
    // has to give the colour up once the silence is known.
    await waitFor(() =>
      expect(badge.className).not.toMatch(/text-err|text-ok/)
    );
  });

  /**
   * The peek and the detail page draw the same object, and the page carried
   * what was firing about it while the peek beside it showed nothing — the
   * reader who peeks at a crashing pod is the one who most wants the alert.
   */
  it("carries what is firing about the peeked object", async () => {
    await wrap(POD_PEEK);
    expect(
      await screen.findByText("alerts about Pod crash-demo-56588f6b8c-8bj9v")
    ).toBeVisible();
  });

  /**
   * A workload's page says who calls it and whom it calls; its peek, opened
   * from the map or the flows table, said nothing of its flows. It draws the
   * page's block, with the owners a Job's CronJob is found by.
   */
  it("draws the workload's flows block the page draws, with its owners", async () => {
    connected();
    vi.mocked(commands.getDeployment).mockResolvedValue({
      name: "checkout",
      namespace: "shop",
      uid: "checkout-uid",
      replicas: { desired: 1, ready: 1, updated: 1, available: 1 },
      rollout: { state: "ready" },
      containers: [],
      initContainers: [],
      ownerReferences: [
        {
          kind: "Rollout",
          name: "checkout",
          api_version: "argoproj.io/v1alpha1",
          uid: "r",
          controller: true,
        },
      ],
      createdAt: null,
    } as never);
    vi.mocked(commands.getDeploymentPods).mockResolvedValue({
      uid: "checkout-uid",
      pods: [],
    });
    await wrap("/c/prod/events?peek=deployments/shop/checkout");
    expect(
      await screen.findByText(
        "flows of Deployment checkout owned by Rollout checkout"
      )
    ).toBeVisible();
    expect(
      screen.getByRole("heading", {
        name: /^Traffic\s*from the page's block$/,
      })
    ).toBeVisible();
  });

  /** The third surface that draws a pod's status, after the list and the page. */
  it("explains the pod's status on its badge, as the list and the page do", async () => {
    await wrap(POD_PEEK);
    const badge = await screen.findByText("CrashLoopBackOff");
    expect(badge.closest("[title]")).toHaveAttribute(
      "title",
      expect.stringMatching(/^CrashLoopBackOff: a container keeps exiting/)
    );
  });

  /**
   * Sam's checkout pod read red Running with the between-crashes sentence on
   * the list, the page and the Logs header, and only the phase's meaning in
   * the peek. Fails if the peek explains the word apart from those three.
   */
  it("says a pod is up between crashes on its badge, as the list and the page do", async () => {
    vi.mocked(commands.getPod).mockResolvedValue(
      buildPod({
        status: {
          phase: "Running",
          display: "Running",
          exitUnreported: false,
          ready: false,
          conditions: [],
          message: null,
          reason: null,
          loopingUntil: new Date(Date.now() + 60_000).toISOString(),
        },
      })
    );
    await wrap(POD_PEEK);
    const badge = await within(screen.getByRole("dialog")).findByText(
      "Running",
      { selector: "header span" }
    );
    expect(badge).toHaveClass(ROLE_TEXT.err);
    expect(badge.closest("[title]")?.getAttribute("title")).toMatch(
      /^Running: placed on a node[^\n]*\n(.*\n)?Up between crashes: a container keeps exiting/
    );
  });

  /**
   * payments' evicted pod read red Evicted on the peek, the page and the
   * list with nothing saying its ReplicaSet had already started another,
   * while the Overview called it "already replaced". Fails if the peek does
   * not lead with that, naming the controller, or says it of a pod still run.
   */
  it("says a pod its controller replaced was replaced, and by whom", async () => {
    const evicted = buildPod({
      status: {
        phase: "Failed",
        display: "Evicted",
        exitUnreported: false,
        ready: false,
        conditions: [],
        message: "The node was low on resource: ephemeral-storage.",
        reason: "Evicted",
        gone: "replaced",
      },
      ownerReferences: [
        {
          api_version: "apps/v1",
          kind: "ReplicaSet",
          name: "payments-578dcb4559",
          uid: "rs-uid",
          controller: true,
        },
      ],
    });
    vi.mocked(commands.getPod).mockResolvedValue(evicted);
    await wrap(POD_PEEK);
    const note = await screen.findByTestId("replaced-note");
    expect(note).toHaveTextContent(
      /^Already replaced: ReplicaSet payments-578dcb4559 started another pod in its place/
    );
    expect(
      within(screen.getByRole("dialog"))
        .getByText("Evicted", { selector: "header span" })
        .closest("[title]")
        ?.getAttribute("title")
    ).toMatch(/Already replaced: its controller started another pod/);
  });

  it("shows the summary and this object's events once they arrive", async () => {
    connected();
    await wrap(POD_PEEK);
    expect(await screen.findByText("CrashLoopBackOff")).toBeInTheDocument();
    expect(screen.getByText("10.42.0.46")).toBeInTheDocument();
    expect(screen.getByText("0 of 1 ready")).toBeInTheDocument();
    // The image is split into repository and tag, so it is matched by the
    // copy button that carries the whole reference.
    expect(
      screen.getByRole("button", { name: "Copy image busybox:1.36" })
    ).toBeInTheDocument();
    expect(await screen.findByText("BackOff")).toBeInTheDocument();

    expect(commands.listEvents).toHaveBeenCalledWith(
      expect.objectContaining({
        involved_object_kind: "Pod",
        involved_object_name: "crash-demo-56588f6b8c-8bj9v",
        namespace: "k8s-gui-test",
      })
    );
  });

  /**
   * A static pod's events carry the hash in its mirror annotation. Fails if
   * the peek matches them against the mirror's uid and says there are none.
   */
  it("lists a static pod's events, which carry its mirror hash", async () => {
    connected();
    vi.mocked(commands.getPod).mockResolvedValue(
      buildPod({
        uid: "mirror-uid",
        annotations: { "kubernetes.io/config.mirror": "pod-uid" },
      })
    );
    await wrap(POD_PEEK);
    expect(await screen.findByText("CrashLoopBackOff")).toBeInTheDocument();
    expect(await screen.findByText("BackOff")).toBeInTheDocument();
  });

  /**
   * Sam's node peek said "Recent events 20" where kubectl had 32: the read
   * asked for 20 and the heading called them all. The backend answers at
   * most the limit it is given, as the mock does. Fails if the peek asks
   * for only what it shows again, or prints the shown count as the total.
   */
  it("says how many events the latest twenty are out of", async () => {
    connected();
    const all = Array.from({ length: 32 }, (_, at) => ({
      ...buildEvent(),
      name: `crash-demo.${at}`,
      uid: `event-${at}`,
    }));
    vi.mocked(commands.listEvents).mockImplementation(async (filters) =>
      all.slice(0, filters?.limit ?? all.length)
    );
    await wrap(POD_PEEK);

    expect(await screen.findByText("20 of 32")).toBeInTheDocument();
    expect(screen.getAllByText("BackOff")).toHaveLength(20);
  });

  /**
   * Marco's Service peek said "No events for this object" and nothing about
   * whether events were read. Fails if a refused or failed read reads as
   * none, if the two look alike, or if none forgets to say a read answered.
   */
  it("says the events were refused, failed or read and none, each apart", async () => {
    connected();
    const refusal = Object.assign(
      new Error('events is forbidden: User "marco" cannot list events'),
      { code: "PERMISSION_DENIED" }
    );
    vi.mocked(commands.listEvents).mockRejectedValue(refusal);
    const refused = await wrap(POD_PEEK);
    expect(
      await screen.findByText(
        "You do not have permission to read these events."
      )
    ).toBeVisible();
    expect(screen.getByTestId("events-unread")).toHaveAttribute(
      "data-read",
      "refused"
    );
    expect(screen.queryByText("No events for this object")).toBeNull();
    vi.mocked(commands.listEvents).mockResolvedValue([]);
    await userEvent.click(
      within(screen.getByTestId("events-unread")).getByRole("button", {
        name: "Try the read again",
      })
    );
    expect(
      await screen.findByText("No events for this object")
    ).toBeInTheDocument();
    expect(screen.getByText(/^Read at .*: none yet/)).toBeInTheDocument();
    refused.unmount();

    vi.mocked(commands.listEvents).mockRejectedValue(
      new Error("connection refused")
    );
    await wrap(POD_PEEK);
    expect(await screen.findByText("Could not read events.")).toBeVisible();
    expect(screen.getByTestId("events-unread")).toHaveAttribute(
      "data-read",
      "failed"
    );
    expect(screen.queryByText("No events for this object")).toBeNull();
  });

  /**
   * "268435456" is a manifest's spelling; "256Mi" is an answer. The peek
   * prints whatever unit the author used unless it can say it better.
   */
  it("prints requests and limits in humane units, not raw bytes", async () => {
    vi.mocked(commands.getPod).mockResolvedValue(
      buildPod({
        cpuRequests: "0.5",
        cpuLimits: null,
        memoryRequests: "268435456",
        memoryLimits: "1Gi",
      } as Partial<PodInfo>)
    );
    await wrap(POD_PEEK);
    expect(await screen.findByText("500m → unlimited")).toBeInTheDocument();
    expect(screen.getByText("256Mi → 1Gi")).toBeInTheDocument();
  });

  it("says what failed and keeps offering the full page", async () => {
    vi.mocked(commands.getPod).mockRejectedValue(
      new Error("connection refused")
    );
    await wrap(POD_PEEK);
    expect(await screen.findByText(/connection refused/)).toBeInTheDocument();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Open full page/ })
    ).toBeInTheDocument();
  });

  /**
   * During the 502 outage a pod's page kept the pod and the peek beside it
   * replaced the pod with the error. Fails if a failed re-read drops the
   * object the peek was showing, or keeps it with nothing saying it is old.
   */
  it("keeps the object a failed re-read left, said to be from the last read that answered", async () => {
    await wrap(POD_PEEK);
    expect(await screen.findByText("10.42.0.46")).toBeInTheDocument();

    vi.mocked(commands.getPod).mockRejectedValue(new Error("502 Bad Gateway"));
    await act(() => wrap.client.refetchQueries());

    expect(
      await screen.findByText(
        /Could not read Pod crash-demo-56588f6b8c-8bj9v\./
      )
    ).toBeInTheDocument();
    expect(screen.getByText("10.42.0.46")).toBeInTheDocument();
    expect(screen.getByText(/502 Bad Gateway/)).toBeInTheDocument();
  });

  /**
   * The list showed argocd-repo-server 2/2 Ready, then the peek for that row
   * said only "Could not read". Fails if the row the list holds is not drawn
   * under the stale notice, or if a peek with no such row draws one anyway.
   */
  it("draws the list's row under the stale notice when its own read fails", async () => {
    vi.mocked(commands.getPod).mockRejectedValue(new Error("500 from get"));
    const pod = buildPod();
    const listed = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: Infinity } },
    });
    listed.setQueryData(["pods", "all"], { rows: [pod], unread: [] });
    await renderWithRouter(<PeekPanel />, {
      client: listed,
      at: POD_PEEK,
      route: "/c/$cluster/$",
    });
    expect(await screen.findByText(/500 from get/)).toBeInTheDocument();
    expect(screen.getByText("10.42.0.46")).toBeInTheDocument();
    expect(screen.getByText(/Could not read Pod .*\./)).toBeVisible();
    expect(screen.queryByText("Could not read this Pod")).toBeNull();
  });

  /** Fails if a peek with no listed row invents a summary instead of saying it could not read. */
  it("says only that it could not read when the list holds no row of it", async () => {
    vi.mocked(commands.getPod).mockRejectedValue(new Error("500 from get"));
    await wrap(POD_PEEK);
    expect(await screen.findByText(/500 from get/)).toBeInTheDocument();
    expect(screen.getByText("Could not read this Pod")).toBeVisible();
    expect(screen.queryByText("10.42.0.46")).toBeNull();
  });

  /**
   * The chip took a second row while polling slowed and gave it back on the
   * next press, so Scale moved out from under the pointer between its down
   * and its up and the click landed on the tab strip. Fails if the chip
   * leaves the title's line for the wrapping line above the actions.
   */
  it("keeps its freshness on the title's line, clear of the actions", async () => {
    connected();
    await wrap(POD_PEEK);
    const title = await screen.findByRole("heading", {
      name: /crash-demo-56588f6b8c-8bj9v/,
    });
    const chip = await screen.findByText(/^(polling|live|polled less often)/);
    expect(title.parentElement?.contains(chip)).toBe(true);
    const actions = screen
      .getByRole("button", { name: /Open full page/ })
      .closest("div");
    expect(actions?.parentElement?.contains(title)).toBe(true);
    expect(chip.closest("div")?.contains(actions ?? null)).toBe(false);
  });

  it("leaves for the full page and closes behind itself", async () => {
    await wrap(POD_PEEK);
    await userEvent.click(
      await screen.findByRole("button", { name: /Open full page/ })
    );
    await waitFor(() =>
      expect(location()).toBe(
        "/c/prod/pods/k8s-gui-test/crash-demo-56588f6b8c-8bj9v"
      )
    );
  });

  /** Issue #178: leaving Logs for the page landed on Overview. Would break if the tab stopped travelling. */
  it("takes the open tab along to the full page", async () => {
    await wrap(POD_PEEK);
    await openTab("Logs");
    await userEvent.click(
      await screen.findByRole("button", { name: /Open full page/ })
    );
    await waitFor(() =>
      expect(location()).toBe(
        "/c/prod/pods/k8s-gui-test/crash-demo-56588f6b8c-8bj9v?tab=logs"
      )
    );
  });

  /**
   * Dana opened a Deployment from an Event and the full page landed on
   * Overview with no note. Fails if a peek opened for an Event forgets it
   * on the way to the page.
   */
  it("opens a peek opened from an Event on the object's Events tab, noting the Event", async () => {
    await wrap(`${POD_PEEK}&peekVia=events/k8s-gui-test/crash-demo.17f3`);
    await userEvent.click(
      await screen.findByRole("button", { name: /Open full page/ })
    );
    await waitFor(() =>
      expect(location()).toBe(
        "/c/prod/pods/k8s-gui-test/crash-demo-56588f6b8c-8bj9v?tab=events&via=events%2Fk8s-gui-test%2Fcrash-demo.17f3"
      )
    );
  });

  // Radix owns Escape; a second listener here would close it twice.
  it("closes on Escape by dropping the parameter", async () => {
    await wrap(POD_PEEK);
    await screen.findByText("CrashLoopBackOff");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(location()).toBe("/c/prod/events"));
  });

  /** Fails if a row under the panel reads Escape first, or the peek stays open while the focus is outside it. */
  it("closes on Escape pressed outside it, ahead of the row there, which keeps the focus", async () => {
    await wrap(
      POD_PEEK,
      <>
        <PeekPanel />
        <button
          type="button"
          onKeyDown={(event) => {
            if (event.key === "Escape") event.currentTarget.blur();
          }}
        >
          row
        </button>
      </>
    );
    await screen.findByText("CrashLoopBackOff");
    const row = screen.getByRole("button", { name: "row" });
    row.focus();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(location()).toBe("/c/prod/events"));
    expect(row).toHaveFocus();
  });

  /** Fails if a layer left mounted after it closed takes Escape away from the open peek. */
  it("closes on Escape while a closed layer is still mounted above it", async () => {
    function LateLayer() {
      const [mounted, setMounted] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setMounted(true)}>
            mount
          </button>
          {mounted && (
            <PopoverPrimitive.Root open={false}>
              <PopoverPrimitive.Anchor />
              <PopoverPrimitive.Portal forceMount>
                <PopoverPrimitive.Content forceMount>
                  closed
                </PopoverPrimitive.Content>
              </PopoverPrimitive.Portal>
            </PopoverPrimitive.Root>
          )}
        </>
      );
    }
    await wrap(
      POD_PEEK,
      <>
        <PeekPanel />
        <LateLayer />
      </>
    );
    await screen.findByText("CrashLoopBackOff");
    await userEvent.click(screen.getByRole("button", { name: "mount" }));
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(location()).toBe("/c/prod/events"));
  });

  /** Fails if Escape closes the peek under a menu open in front of it instead of the menu. */
  it("lets a menu open in front of it take Escape first", async () => {
    await wrap(
      POD_PEEK,
      <>
        <PeekPanel />
        <DropdownMenu>
          <DropdownMenuTrigger>more</DropdownMenuTrigger>
          <DropdownMenuContent>
            <DropdownMenuItem>one</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </>
    );
    await screen.findByText("CrashLoopBackOff");
    await userEvent.click(screen.getByRole("button", { name: "more" }));
    await screen.findByRole("menu");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    expect(location()).toContain("peek=");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(location()).toBe("/c/prod/events"));
  });

  /** Fails if Escape typed in a terminal or an open suggestion list closes the peek instead of reaching them. */
  it.each([
    [
      "a terminal",
      <div key="t" className="xterm">
        <textarea aria-label="keys" />
      </div>,
    ],
    [
      "an open suggestion list",
      <input
        key="c"
        aria-label="keys"
        role="combobox"
        aria-expanded="true"
        aria-controls="none"
      />,
    ],
  ])("leaves Escape to %s", async (_, control) => {
    await wrap(
      POD_PEEK,
      <>
        <PeekPanel />
        {control}
      </>
    );
    await screen.findByText("CrashLoopBackOff");
    screen.getByLabelText("keys").focus();
    await userEvent.keyboard("{Escape}");
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(location()).not.toBe("/c/prod/events");
  });

  /** Fails if closing the peek drops the focus on nothing instead of on what opened it. */
  it("gives the focus back to what opened it", async () => {
    await wrap(
      "/c/prod/events",
      <>
        <PeekPanel />
        <PeekOpener
          target={{
            kind: "Pod",
            name: "crash-demo-56588f6b8c-8bj9v",
            namespace: "k8s-gui-test",
          }}
          label="open"
        />
      </>
    );
    const opener = screen.getByRole("button", { name: "open" });
    await userEvent.click(opener);
    await screen.findByText("CrashLoopBackOff");
    expect(screen.getByRole("dialog")).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(location()).toBe("/c/prod/events"));
    expect(opener).toHaveFocus();
  });

  /** Fails if the panel is drawn over the whole window again, covering the tab bar and the status bar. */
  it("opens inside the page's box when the shell gives it one", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    await wrap(
      POD_PEEK,
      <PeekHost.Provider value={host}>
        <PeekPanel />
      </PeekHost.Provider>
    );
    const dialog = await screen.findByRole("dialog");
    expect(host).toContainElement(dialog);
    expect(dialog).toHaveClass("absolute");
    expect(dialog).not.toHaveClass("fixed");
    host.remove();
  });

  /**
   * Dana reopened a peek with Enter just after Escape, and the page and the
   * peek sat 97 px left with the page's edge cut off: the panel's focus
   * scrolled the page's box toward a panel still sliding in. Fails if the
   * panel takes the focus with a scroll.
   */
  it("takes the focus without scrolling the page's box toward itself", async () => {
    const focus = vi.spyOn(HTMLElement.prototype, "focus");
    try {
      await wrap(POD_PEEK);
      const dialog = await screen.findByRole("dialog");
      await waitFor(() => expect(dialog).toHaveFocus());
      const onDialog = focus.mock.calls.filter(
        (_, i) => focus.mock.contexts[i] === dialog
      );
      expect(onDialog).not.toHaveLength(0);
      for (const [options] of onDialog)
        expect(options).toEqual({ preventScroll: true });
    } finally {
      focus.mockRestore();
    }
  });

  /** Fails if anything that does scroll the page's box leaves the page and the peek shifted. */
  it("puts the page's box back if anything scrolls it", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    await wrap(
      POD_PEEK,
      <PeekHost.Provider value={host}>
        <PeekPanel />
      </PeekHost.Provider>
    );
    await screen.findByRole("dialog");
    host.scrollLeft = 97;
    fireEvent.scroll(host);
    expect(host.scrollLeft).toBe(0);
    host.remove();
  });

  it("replaces its contents when a reference inside it is clicked", async () => {
    await wrap(POD_PEEK);
    await userEvent.click(
      await screen.findByRole("link", { name: /k3d-agent/ })
    );
    await waitFor(() =>
      expect(location()).toBe("/c/prod/events?peek=nodes%2Fk3d-agent-0")
    );
  });

  it("falls back to the whole object for a kind with no detail command", async () => {
    await wrap("/c/prod/events?peek=replicasets/k8s-gui-test/promo-abc");
    // The badge and the status row both read the phase out of the manifest.
    expect(await screen.findAllByText("Active")).toHaveLength(2);
    expect(commands.getServedObject).toHaveBeenCalledWith(
      "apps",
      "replicasets",
      "promo-abc",
      "k8s-gui-test"
    );
    // The manifest becomes rows, not a wall of YAML.
    expect(screen.getByText("phase")).toBeInTheDocument();
    expect(screen.getByText("tier")).toBeInTheDocument();
    expect(screen.getByText("control")).toBeInTheDocument();
  });

  it("reads a namespace through its own command, labels first", async () => {
    await wrap("/c/prod/events?peek=namespaces/kube-system");
    expect(await screen.findByText("tier")).toBeInTheDocument();
    expect(commands.getNamespace).toHaveBeenCalledWith("kube-system");
    // The labels are the payload: they are what every namespaceSelector —
    // a Gateway listener's allowedRoutes included — matches against.
    expect(screen.getByText("control")).toBeInTheDocument();
    expect(screen.getAllByText("Active").length).toBeGreaterThan(0);
    expect(commands.getManifest).not.toHaveBeenCalled();
  });

  /**
   * The namespace's page lists the events of every object in it, and its
   * peek read only those about the Namespace object, almost always none.
   * Fails if the two read different events or the peek does not say whose.
   */
  it("lists a namespace's events of every object, as its page does, and names each object", async () => {
    connected();
    await wrap("/c/prod/events?peek=namespaces/kube-system");

    expect(
      await screen.findByText("Recent events in this namespace")
    ).toBeInTheDocument();
    expect(commands.listLatestEvents).toHaveBeenCalledWith(
      expect.objectContaining({
        namespace: "kube-system",
        involved_object_kind: null,
        involved_object_name: null,
      })
    );
    expect(
      screen.getAllByTestId("resource-ref-name").map((name) => name.textContent)
    ).toContain("Pod/crash-demo-56588f6b8c-8bj9v");
  });
});

const CONFIGMAP_PEEK = "/c/prod/events?peek=configmaps/k8s-gui-test/app-config";

/**
 * The panel asks the same questions the detail pages ask, and keeps each
 * answer where the page keeps it: opening the page after the peek costs
 * nothing, and an action on either reaches the other. Each fails if the
 * panel keys that answer apart from the page again.
 */
describe("a pod's peek over a page no list's watch carries it on", () => {
  beforeEach(() => {
    mockCluster();
    useClusterStore.setState({ currentContext: "prod", isConnected: true });
  });
  afterEach(() => {
    vi.mocked(listen).mockImplementation(async () => () => {});
    useClusterStore.setState({ currentContext: null, isConnected: false });
  });

  /**
   * The page's twin: the peek read CrashLoopBackOff on its poll while the
   * pod was up between crashes. Fails if the peek waits for that poll
   * instead of reading the pod when the pod's own watch sees it change, or
   * if a peek of another kind opens a pod watch.
   */
  it("reads the pod again when its watch sees it change, and watches no other kind", async () => {
    let dispatch: ((event: { payload: unknown }) => void) | null = null;
    vi.mocked(listen).mockImplementation(async (event, handler) => {
      if (event === "resource-event") dispatch = handler as typeof dispatch;
      return () => {};
    });
    await wrap(POD_PEEK);
    await screen.findByText("CrashLoopBackOff");
    await waitFor(() =>
      expect(commands.resourceWatchSubscribed).toHaveBeenCalledWith(
        "pod-stream"
      )
    );
    expect(commands.subscribeObjectWatch).toHaveBeenCalledWith(
      "Pod",
      "k8s-gui-test",
      "crash-demo-56588f6b8c-8bj9v"
    );
    const reads = vi.mocked(commands.getPod).mock.calls.length;

    dispatch!({
      payload: {
        stream_id: "pod-stream",
        changes: [{ op: "applied", resource: buildPod() }],
        error: null,
      },
    });
    await waitFor(() =>
      expect(vi.mocked(commands.getPod).mock.calls.length).toBe(reads + 1)
    );

    vi.mocked(commands.subscribeObjectWatch).mockClear();
    cleanup();
    await wrap("/c/prod/events?peek=configmaps/k8s-gui-test/app-config");
    await screen.findByText("nginx.conf");
    expect(commands.subscribeObjectWatch).not.toHaveBeenCalled();
  });
});

describe("a workload's peek Pods tab", () => {
  beforeEach(() => {
    mockCluster();
    useClusterStore.setState({ currentContext: "prod", isConnected: true });
  });
  afterEach(() => {
    vi.mocked(listen).mockImplementation(async () => () => {});
    useClusterStore.setState({ currentContext: null, isConnected: false });
  });

  /**
   * Sam's Deployment Pods tab said CrashLoopBackOff through every window the
   * Pods list said Running: the tab only polled. Fails if the peek's tab does
   * not follow its own pods' watch, or waits for a poll after one changed.
   */
  it("reads the rows again when the watch on the Deployment's pods sees one change", async () => {
    let dispatch: ((event: { payload: unknown }) => void) | null = null;
    vi.mocked(listen).mockImplementation(async (event, handler) => {
      if (event === "resource-event") dispatch = handler as typeof dispatch;
      return () => {};
    });
    vi.mocked(commands.getDeployment).mockResolvedValue({
      name: "checkout",
      namespace: "shop",
      uid: "checkout-uid",
      replicas: { desired: 1, ready: 0, updated: 1, available: 0 },
      rollout: { state: "ready" },
      containers: [],
      initContainers: [],
      ownerReferences: [],
      createdAt: null,
    } as never);
    vi.mocked(commands.getDeploymentPods).mockResolvedValue({
      uid: "checkout-uid",
      pods: [buildPod()],
    });
    await wrap("/c/prod/events?peek=deployments/shop/checkout");
    await openTab("Pods");
    await waitFor(() =>
      expect(commands.resourceWatchSubscribed).toHaveBeenCalledWith(
        "owned-pods"
      )
    );
    expect(commands.subscribeOwnedPodWatch).toHaveBeenCalledWith(
      "Deployment",
      "shop",
      "checkout"
    );
    const reads = vi.mocked(commands.getDeploymentPods).mock.calls.length;

    dispatch!({
      payload: {
        stream_id: "owned-pods",
        changes: [{ op: "applied", resource: buildPod() }],
        error: null,
      },
    });
    await waitFor(() =>
      expect(vi.mocked(commands.getDeploymentPods).mock.calls.length).toBe(
        reads + 1
      )
    );
  });
});

describe("PeekPanel reads what the detail pages read", () => {
  beforeEach(mockCluster);

  const POD = ["k8s-gui-test", "crash-demo-56588f6b8c-8bj9v"] as const;

  it("keeps the object itself in the pod page's entry", async () => {
    await wrap(POD_PEEK);
    await screen.findByText("CrashLoopBackOff");
    expect(wrap.client.getQueryData(queryKeys.detail("Pod", ...POD))).toEqual(
      buildPod()
    );
  });

  it("keeps the manifest in the pod page's entry", async () => {
    vi.mocked(commands.getManifest).mockResolvedValue("kind: Pod\n");
    await wrap(POD_PEEK);
    await screen.findByText("CrashLoopBackOff");
    await openTab("YAML");
    await screen.findByTestId("yaml-editor");
    expect(wrap.client.getQueryData(queryKeys.manifest("Pod", ...POD))).toBe(
      "kind: Pod\n"
    );
  });

  it("keeps a ConfigMap's values where its page and a pod's env read them", async () => {
    await wrap(CONFIGMAP_PEEK);
    await openTab("Data");
    await screen.findByText("worker_processes 1;");
    expect(
      wrap.client.getQueryData(
        queryKeys.configMapData("k8s-gui-test", "app-config")
      )
    ).toMatchObject({ values: { "nginx.conf": "worker_processes 1;" } });
  });

  it("keeps a Deployment's pods in its page's entry", async () => {
    vi.mocked(commands.getDeployment).mockResolvedValue({
      name: "api",
      namespace: "shop",
      uid: "deploy-uid",
      replicas: { desired: 1, ready: 1, current: 1, updated: 1, available: 1 },
      rollout: { state: "ready" },
      strategy: "RollingUpdate",
      containers: [],
      initContainers: [],
      serviceAccountName: null,
      podResources: { requests: {}, limits: {} },
      labels: {},
      annotations: {},
      templateAnnotations: {},
      generation: 1,
      observedGeneration: 1,
      createdAt: null,
      conditions: [],
      ownerReferences: [],
    } as never);
    vi.mocked(commands.getDeploymentPods).mockResolvedValue({
      uid: "deploy-uid",
      pods: [buildPod()],
    });
    await wrap("/c/prod/events?peek=deployments/shop/api");
    await openTab("Pods");
    await waitFor(() =>
      expect(
        wrap.client.getQueryData(
          queryKeys.ownedPods("Deployment", "shop", "api")
        )
      ).toEqual({ uid: "deploy-uid", pods: [buildPod()] })
    );
  });

  /**
   * A Job whose pods all exited 1 said "Failed 2" in its peek and nothing
   * of why. Fails if the cause its own pods share does not lead the peek as
   * it leads the page, or a pod another Job of its name ran is counted.
   */
  it("leads a failed Job's peek with the cause its pods share", async () => {
    vi.mocked(commands.getJob).mockResolvedValue({
      name: "migrate",
      namespace: "shop",
      uid: "job-uid",
      status: "Failed",
      completions: 1,
      parallelism: 1,
      backoffLimit: 1,
      succeeded: 0,
      failed: 2,
      active: 0,
      failure: { reason: "BackoffLimitExceeded", message: null },
      startTime: null,
      completionTime: null,
      conditions: [],
      containers: [],
      initContainers: [],
      ownerReferences: [],
      createdAt: null,
    } as never);
    const ran = (name: string, owner: string): PodInfo =>
      buildPod({
        name,
        uid: name,
        status: {
          phase: "Failed",
          display: "Error",
          exitUnreported: false,
          ready: false,
          conditions: [],
          message: null,
          reason: null,
          cause: {
            says: "exits",
            container: "migrate",
            restarts: 0,
            run: {
              code: 1,
              signal: null,
              reason: "Error",
              started: null,
              ended: null,
              previous: false,
              said: "Error: relation users does not exist",
              log: { says: "notRead" },
              limit: null,
            },
            until: null,
            later: null,
          },
        },
        ownerReferences: [
          {
            api_version: "batch/v1",
            kind: "Job",
            name: "migrate",
            uid: owner,
            controller: true,
          },
        ],
      });
    vi.mocked(commands.listPods).mockResolvedValue([
      ran("migrate-a", "job-uid"),
      ran("migrate-b", "job-uid"),
      ran("migrate-old", "the-job-before"),
    ]);
    await wrap("/c/prod/events?peek=jobs/shop/migrate");
    await waitFor(() =>
      expect(screen.getByTestId("pods-cause")).toHaveTextContent(
        "2 of 2 pods: migrate exited (exit 1, Error). Its exit message: Error: relation users does not exist"
      )
    );
  });

  /**
   * Live, every run of reports failed for six days while its peek and page
   * said only "Last run 1m ago". Fails if a CronJob does not lead with the
   * cause its newest run's pods share, picks the newest by name rather than
   * by when it was created (a run started by hand has no minute in its
   * name), or still tells a cause once a newer run completed.
   */
  it("leads a CronJob's peek with the cause its newest run's pods share", async () => {
    vi.mocked(commands.getCronjob).mockResolvedValue({
      name: "reports",
      namespace: "shop",
      uid: "cron-uid",
      schedule: "*/2 * * * *",
      timezone: null,
      suspend: false,
      concurrencyPolicy: "Allow",
      active: 0,
      lastSchedule: "2026-10-15T04:10:00Z",
      lastSuccessfulTime: "2026-10-09T04:00:00Z",
      containers: [],
      initContainers: [],
      ownerReferences: [],
      createdAt: null,
    } as never);
    const job = (name: string, status: string, createdAt: string) => ({
      name,
      namespace: "shop",
      completions: 1,
      succeeded: status === "Complete" ? 1 : 0,
      failed: status === "Failed" ? 2 : 0,
      active: 0,
      status,
      failure: null,
      createdAt,
      cronJob: "reports",
    });
    const failed = (name: string): PodInfo =>
      buildPod({
        name,
        uid: name,
        status: {
          phase: "Failed",
          display: "Error",
          exitUnreported: false,
          ready: false,
          conditions: [],
          message: null,
          reason: null,
          cause: {
            says: "exits",
            container: "report",
            restarts: 0,
            run: {
              code: 2,
              signal: null,
              reason: "Error",
              started: null,
              ended: null,
              previous: false,
              said: null,
              log: { says: "notRead" },
              limit: null,
            },
            until: null,
            later: null,
          },
        },
        ownerReferences: [],
      });
    vi.mocked(commands.listPods).mockResolvedValue([
      failed("reports-0-adhoc-a"),
      failed("reports-0-adhoc-b"),
    ]);
    vi.mocked(commands.listJobs).mockResolvedValue([
      job("reports-0-adhoc", "Failed", "2026-10-15T04:10:00Z"),
      job("reports-29867334", "Failed", "2026-10-15T04:00:00Z"),
    ] as never);
    const failing = await wrap("/c/prod/events?peek=cronjobs/shop/reports");
    await waitFor(() =>
      expect(screen.getByTestId("pods-cause")).toHaveTextContent(
        "In its last run, Job reports-0-adhoc, 2 of 2 pods: report exited (exit 2, Error)."
      )
    );
    expect(commands.listPods).toHaveBeenCalledWith(
      expect.objectContaining({ labelSelector: "job-name=reports-0-adhoc" })
    );
    expect(screen.getByText(/· did not succeed$/)).toHaveClass("text-err");
    failing.unmount();

    vi.mocked(commands.listPods).mockClear();
    vi.mocked(commands.listJobs).mockResolvedValue([
      job("reports-29867334", "Failed", "2026-10-15T04:00:00Z"),
      job("reports-29867336", "Complete", "2026-10-15T04:02:00Z"),
    ] as never);
    await wrap("/c/prod/events?peek=cronjobs/shop/reports");
    await waitFor(() => expect(commands.listJobs).toHaveBeenCalled());
    await screen.findByText("*/2 * * * *");
    expect(screen.queryByTestId("pods-cause")).toBeNull();
    expect(commands.listPods).not.toHaveBeenCalled();
  });

  /** The diagnosis a workload's page leads with; a source's `lead` the panel drops says nothing. */
  it("draws a workload's diagnosis above its rows", async () => {
    vi.mocked(commands.getDeployment).mockResolvedValue({
      name: "search",
      namespace: "shop",
      replicas: { desired: 2, ready: 2, updated: 1, available: 2 },
      rollout: { state: "stalled", message: null, serving: 2 },
      containers: [],
      initContainers: [],
      ownerReferences: [],
      createdAt: null,
    } as never);
    await wrap("/c/prod/events?peek=deployments/shop/search");
    expect(await screen.findByTestId("rollout-summary")).toHaveTextContent(
      "Rollout stalled"
    );
  });

  /**
   * Marco's ledger: the page header and the row under the peek's own header
   * said the pods were not read, and the peek's header badge drew the
   * generic hollow Unavailable with its fault meaning. Fails if a set
   * kind's peek header loses the EyeOff mark, takes a colour, or explains
   * the word without saying the pods were not read.
   */
  it.each([
    ["Deployment", "deployments", commands.getDeployment],
    ["StatefulSet", "statefulsets", commands.getStatefulset],
    ["DaemonSet", "daemonsets", commands.getDaemonset],
  ])(
    "draws a %s whose pods were not read as its page header does",
    async (_kind, path, getter) => {
      vi.mocked(getter).mockResolvedValue({
        name: "ledger",
        namespace: "team-blind",
        replicas: { desired: 1, ready: 0, updated: 1, available: 0 },
        desired: 1,
        ready: 0,
        current: 1,
        upToDate: 1,
        available: 0,
        rollout: {
          state: "podsUnread",
          controller: {
            state: "unavailable",
            reason: "MinimumReplicasUnavailable",
            message: null,
            available: 0,
            desired: 1,
          },
        },
        containers: [],
        initContainers: [],
        ownerReferences: [],
        createdAt: null,
      } as never);
      await wrap(`/c/prod/events?peek=${path}/team-blind/ledger`);
      const header = await within(screen.getByRole("dialog")).findByText(
        "Unavailable",
        { selector: "header span" }
      );
      expect(header).toHaveClass(ROLE_TEXT.neutral);
      expect(header.querySelector("svg")).toHaveClass("lucide-eye-off");
      expect(header.closest("[title]")?.getAttribute("title")).toMatch(
        /^Unavailable by the controller's counts alone: its pods could not be read/
      );
    }
  );
});

describe("PeekPanel tab strip", () => {
  beforeEach(mockCluster);

  // The same rule the detail pages are drawn by: a strip where some tabs
  // carry a glyph and others do not is worse than a strip with none.
  it("gives every tab one glyph, and exactly one, on both kinds", async () => {
    await wrap(POD_PEEK);
    await screen.findByText("CrashLoopBackOff");
    for (const tab of screen.getAllByRole("tab")) {
      expect(tab.querySelectorAll('svg[aria-hidden="true"]')).toHaveLength(1);
    }

    cleanup();
    await wrap(CONFIGMAP_PEEK);
    await screen.findByRole("tab", { name: /Data/ });
    for (const tab of screen.getAllByRole("tab")) {
      expect(tab.querySelectorAll('svg[aria-hidden="true"]')).toHaveLength(1);
    }
  });

  it("counts what it is already holding, and fetches nothing to do it", async () => {
    await wrap(CONFIGMAP_PEEK);
    const data = await screen.findByRole("tab", { name: /Data/ });
    await waitFor(() => expect(data).toHaveTextContent("Data1"));
    expect(data).toHaveAttribute("title", "Data: 1");
    // The keys came with the summary; the values did not, and are still
    // unread until the tab is opened.
    expect(commands.getConfigmapData).not.toHaveBeenCalled();
  });
});

describe("PeekPanel tabs", () => {
  beforeEach(mockCluster);

  it("offers only the surfaces the kind actually has", async () => {
    await wrap(POD_PEEK);
    await screen.findByText("CrashLoopBackOff");
    expect(tabNames()).toEqual(["Overview", "Logs", "Containers", "YAML"]);

    cleanup();
    await wrap(CONFIGMAP_PEEK);
    await screen.findByRole("tab", { name: "Data" });
    expect(tabNames()).toEqual(["Overview", "Data", "YAML"]);
  });

  // A peek is opened dozens of times an hour. If every open cost a manifest
  // read and a log stream, the panel would be slower than the page it saves.
  it("fetches nothing but the summary until a tab is opened", async () => {
    await wrap(POD_PEEK);
    await screen.findByText("CrashLoopBackOff");
    expect(commands.getManifest).not.toHaveBeenCalled();
    expect(commands.streamPodLogs).not.toHaveBeenCalled();

    await openTab("YAML");
    await waitFor(() => expect(commands.getManifest).toHaveBeenCalled());
    expect(commands.streamPodLogs).not.toHaveBeenCalled();
  });

  it("renders the manifest under the YAML tab", async () => {
    vi.mocked(commands.getManifest).mockResolvedValue("kind: Pod\n");
    await wrap(POD_PEEK);
    await screen.findByText("CrashLoopBackOff");
    await openTab("YAML");
    expect(await screen.findByTestId("yaml-editor")).toHaveTextContent(
      "kind: Pod"
    );
  });

  /**
   * The peek draws the same manifest as the page's YAML tab, and the record
   * kubectl keeps arrives with its private key blanked. Fails if the peek
   * leaves the placeholder there to read as what kubectl recorded.
   */
  it("says which annotation holds a record the app blanked a key in", async () => {
    const marker = "<withheld: the app never shows a private key>";
    const record = JSON.stringify({ data: { "server.key": marker } });
    vi.mocked(commands.getManifest).mockResolvedValue(
      `kind: Pod\nmetadata:\n  annotations:\n    kubectl.kubernetes.io/last-applied-configuration: '${record}'\n`
    );
    await wrap(POD_PEEK);
    await screen.findByText("CrashLoopBackOff");
    await openTab("YAML");
    expect(await screen.findByRole("note")).toHaveTextContent(
      /^Withheld inside kubectl\.kubernetes\.io\/last-applied-configuration: server\.key\./
    );
  });

  it("says what failed on the YAML tab and offers a retry", async () => {
    vi.mocked(commands.getManifest).mockRejectedValue(
      new Error("manifest denied")
    );
    await wrap(POD_PEEK);
    await screen.findByText("CrashLoopBackOff");
    await openTab("YAML");
    expect(await screen.findByText(/manifest denied/)).toBeInTheDocument();

    vi.mocked(commands.getManifest).mockResolvedValue("kind: Pod\n");
    await userEvent.click(
      screen.getByRole("button", { name: "Try the read again" })
    );
    expect(await screen.findByTestId("yaml-editor")).toBeInTheDocument();
  });

  it("streams a running pod's logs", async () => {
    await wrap(POD_PEEK);
    await screen.findByText("CrashLoopBackOff");
    await openTab("Logs");
    await waitFor(() => expect(commands.streamPodLogs).toHaveBeenCalled());
    expect(vi.mocked(commands.streamPodLogs).mock.calls[0][0]).toMatchObject({
      podName: "crash-demo-56588f6b8c-8bj9v",
      namespace: "k8s-gui-test",
      container: "app",
    });
  });

  /**
   * The peek draws the same pane as the pod's page, and stays open while a
   * StatefulSet puts the pod back under its name. Fails if the peek's pane is
   * not told which pod of the name it reads.
   */
  it("asks for the log of a pod re-created under the same name", async () => {
    await wrap(POD_PEEK);
    await screen.findByText("CrashLoopBackOff");
    await openTab("Logs");
    await waitFor(() =>
      expect(commands.streamPodLogs).toHaveBeenCalledTimes(1)
    );

    vi.mocked(commands.getPod).mockResolvedValue(
      buildPod({ uid: "uid-recreated" })
    );
    await act(() => wrap.client.invalidateQueries());

    await waitFor(() =>
      expect(commands.streamPodLogs).toHaveBeenCalledTimes(2)
    );
  });

  // An empty black pane is indistinguishable from a broken one; a pod whose
  // containers never started has to say so instead.
  it("explains the silence rather than opening an empty log pane", async () => {
    vi.mocked(commands.getPod).mockResolvedValue(
      buildPod({
        name: "unschedulable-demo",
        status: {
          phase: "Pending",
          display: "Pending",
          exitUnreported: false,
          ready: false,
          conditions: [],
          message: "0/3 nodes are available: insufficient cpu.",
          reason: "Unschedulable",
        },
        restartCount: 0,
        containers: [
          {
            name: "app",
            image: "busybox:1.36",
            ready: false,
            started: false,
            phase: "app",
            state: {
              type: "waiting",
              reason: "ContainerCreating",
              message: null,
            },
            lastTerminated: null,
            restartCount: 0,
            ports: [],
            env: [],
            resources: { requests: {}, limits: {} },
            envFrom: [],
          },
        ],
      } as Partial<PodInfo>)
    );
    await wrap("/c/prod/events?peek=pods/k8s-gui-test/unschedulable-demo");
    await screen.findByText("Pending");
    await openTab("Logs");

    expect(
      await screen.findByText(/No container has started/)
    ).toBeInTheDocument();
    expect(screen.getByText(/0\/3 nodes are available/)).toBeInTheDocument();
    expect(commands.streamPodLogs).not.toHaveBeenCalled();
  });

  it("reads a ConfigMap's values only once the Data tab is opened", async () => {
    await wrap(CONFIGMAP_PEEK);
    // The tab's name carries its count once the summary lands: "Data1".
    await screen.findByRole("tab", { name: /^Data/ });
    expect(commands.getConfigmapData).not.toHaveBeenCalled();

    await openTab(/^Data/);
    expect(await screen.findByText("nginx.conf")).toBeInTheDocument();
    expect(await screen.findByText("worker_processes 1;")).toBeInTheDocument();
  });

  it("says what failed on the Data tab and offers a retry", async () => {
    vi.mocked(commands.getConfigmapData).mockRejectedValue(
      new Error("configmaps is forbidden")
    );
    await wrap(CONFIGMAP_PEEK);
    await openTab("Data");
    expect(
      await screen.findByText(/configmaps is forbidden/)
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Try the read again" })
    ).toBeInTheDocument();
  });
});

/**
 * The peek used to stop at the registry: `open` was a no-op for a kind it
 * could not spell, and the panel's fetch would have asked the core API for
 * `/api/v1/applications` even if it had opened. Both halves are the CRD.
 */
describe("PeekPanel on a custom resource", () => {
  beforeEach(mockCluster);

  const APP_PEEK =
    "/c/prod/events?peek=applications.argoproj.io/Application/argocd/shop";
  const KNATIVE_PEEK =
    "/c/prod/events?peek=services.serving.knative.dev/Service/storefront/frontend";
  const knativeService = (): CustomResourceDetailInfo => ({
    ...buildApplication(),
    name: "frontend",
    namespace: "storefront",
    apiVersion: "serving.knative.dev/v1",
    kind: "Service",
  });

  it("reads it through its CRD rather than the core API", async () => {
    await wrap(APP_PEEK);
    await waitFor(() =>
      expect(commands.getCustomResource).toHaveBeenCalledWith(
        "applications.argoproj.io",
        "shop",
        "argocd"
      )
    );
    expect(commands.getManifest).not.toHaveBeenCalled();
  });

  it("names the object and its kind in the header", async () => {
    await wrap(APP_PEEK);
    expect(await screen.findByText("shop")).toBeInTheDocument();
    // Twice by design: the reference announces the kind to a screen reader
    // because it draws it as a glyph, and the line under it prints it.
    expect(screen.getAllByText("Application").length).toBeGreaterThan(0);
    expect(
      screen.getByRole("link", { name: "Application shop" })
    ).toHaveAttribute("href", "/c/prod/applications.argoproj.io/argocd/shop");
  });

  /**
   * Nothing here knows what Argo is. `status.health.status` is drawn because
   * every scalar under `status` is, not because this file recognises it.
   */
  it("draws the operator's status without understanding it", async () => {
    await wrap(APP_PEEK);
    expect(await screen.findByText("health.status")).toBeInTheDocument();
    expect(screen.getByText("Degraded")).toBeInTheDocument();
  });

  /** A `Ready` condition is the nearest thing to a universal verdict. */
  it("badges it from a Ready condition where there is no phase", async () => {
    await wrap(APP_PEEK);
    expect(await screen.findByText("NotReady")).toBeInTheDocument();
  });

  it("offers its own page, which for a custom resource is the CRD's", async () => {
    await wrap(APP_PEEK);
    await userEvent.click(
      await screen.findByRole("button", { name: /Open full page/ })
    );
    await waitFor(() =>
      expect(location()).toBe("/c/prod/applications.argoproj.io/argocd/shop")
    );
  });

  /**
   * Knative makes a core Service named like its own. Decided by the kind's
   * name, the panel drew that Service's traffic chain, BackendTLSPolicies
   * and alerts under the custom resource, as if they were its own.
   */
  it("draws nothing of the built-in a custom resource shares its kind name with", async () => {
    connected();
    vi.mocked(commands.getCustomResource).mockResolvedValue(knativeService());
    vi.mocked(commands.detectGatewayApi).mockResolvedValue({
      installed: true,
      kinds: [{ kind: "BackendTLSPolicy" }],
    } as never);

    await wrap(KNATIVE_PEEK);

    expect(await screen.findByText("health.status")).toBeInTheDocument();
    await waitFor(() => expect(commands.listEvents).toHaveBeenCalled());
    expect(commands.getCustomResource).toHaveBeenCalledWith(
      "services.serving.knative.dev",
      "frontend",
      "storefront"
    );
    expect(commands.getService).not.toHaveBeenCalled();
    expect(commands.getResourceConnections).not.toHaveBeenCalled();
    expect(commands.listBackendTlsPolicies).not.toHaveBeenCalled();
    expect(screen.queryByText("Traffic path")).toBeNull();
    expect(screen.queryByText(/alerts about/)).toBeNull();
  });

  /**
   * A vendor's inventory names an object by group and kind. Asked as the
   * core Service, a delivered Knative one read "labelled and disowned"; not
   * asked at all, its peek drew no delivery mark while its page drew one.
   * Fails if the peek asks about any object but the one its page asks about.
   */
  it("asks who delivers a custom resource by its own group, as its page does", async () => {
    useClusterStore.setState({ currentContext: "prod", isConnected: true });
    vi.mocked(commands.listCrds).mockResolvedValue([
      {
        group: "serving.knative.dev",
        crds: [{ name: "services.serving.knative.dev" }],
      },
    ] as never);
    const resource = knativeService();
    vi.mocked(commands.getCustomResource).mockResolvedValue(resource);
    deliveryAsked.mockClear();
    try {
      await wrap(KNATIVE_PEEK);
      expect(await screen.findByText("health.status")).toBeInTheDocument();
      const asked = () =>
        deliveryAsked.mock.calls
          .map(([query]) => query)
          .filter((query) => query !== null);
      await waitFor(() =>
        expect(asked().at(-1)).toEqual(
          deliveryOf("serving.knative.dev", "Service", resource)
        )
      );
      expect(
        asked().filter((query) => query.group !== "serving.knative.dev")
      ).toEqual([]);
    } finally {
      vi.mocked(commands.listCrds).mockResolvedValue([]);
      useClusterStore.setState({ isConnected: false });
    }
  });

  /**
   * A ServiceAccount opens on the generic page, which draws no delivery
   * mark. Fails if the peek of a served kind no CRD defines asks the vendors
   * and so draws a mark its page does not.
   */
  it("asks nobody who delivers a served kind that no CRD defines", async () => {
    useClusterStore.setState({ currentContext: "prod", isConnected: true });
    vi.mocked(commands.getCustomResource).mockResolvedValue({
      ...buildApplication(),
      name: "marco",
      namespace: "checkout",
      apiVersion: "v1",
      kind: "ServiceAccount",
    });
    deliveryAsked.mockClear();
    try {
      await wrap(
        "/c/prod/events?peek=serviceaccounts/ServiceAccount/checkout/marco"
      );
      expect(await screen.findByText("health.status")).toBeInTheDocument();
      await waitFor(() => expect(commands.listCrds).toHaveBeenCalled());
      expect(deliveryAsked).toHaveBeenCalled();
      expect(
        deliveryAsked.mock.calls.filter(([query]) => query !== null)
      ).toEqual([]);
    } finally {
      useClusterStore.setState({ isConnected: false });
    }
  });

  /**
   * The core Service a Knative one makes is watched by its own page. Seen
   * there after this panel's 404, it read as this object coming back, and
   * the panel waited on a read that had already answered.
   */
  it("says a custom resource is gone while the built-in of its name is still there", async () => {
    vi.mocked(commands.getCustomResource).mockRejectedValue(
      Object.assign(new Error('services "frontend" not found'), {
        code: "NOT_FOUND",
      })
    );
    forgetLastOwners();
    await wrap(KNATIVE_PEEK);
    await screen.findByText("This Service does not exist.");
    // The watch's row lands after the 404, and its readers hear of it a tick later.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      wrap.client.setQueryData(
        queryKeys.objectWatch("Service", "storefront", "frontend"),
        { rows: [buildServiceInfo()], unread: [] }
      );
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(screen.getByText("This Service does not exist.")).toBeVisible();
    expect(screen.queryByTestId("peek-skeleton")).toBeNull();
  });

  /**
   * A custom kind may be called Pod or Job. Fails if its peek watches the
   * pod of its name, reads the custom object as a pod's status, or explains
   * its status in the built-in Job's words.
   */
  it("reads a custom kind called Pod or Job as itself", async () => {
    useClusterStore.setState({ currentContext: "prod", isConnected: true });
    vi.mocked(commands.subscribeObjectWatch).mockClear();
    vi.mocked(commands.getPodSetupWarnings).mockClear();
    vi.mocked(commands.getCustomResource).mockResolvedValue({
      ...knativeService(),
      apiVersion: "example.dev/v1",
      kind: "Pod",
      status: null,
    });
    const pod = await wrap(
      "/c/prod/events?peek=pods.example.dev/Pod/storefront/frontend"
    );
    expect(await screen.findByText("project")).toBeInTheDocument();
    expect(commands.subscribeObjectWatch).not.toHaveBeenCalled();
    expect(commands.getPodSetupWarnings).not.toHaveBeenCalled();
    pod.unmount();

    vi.mocked(commands.getCustomResource).mockResolvedValue({
      ...knativeService(),
      apiVersion: "batch.volcano.sh/v1alpha1",
      kind: "Job",
      status: { phase: "Failed" },
    });
    await wrap(
      "/c/prod/events?peek=jobs.batch.volcano.sh/Job/storefront/frontend"
    );
    await screen.findAllByText("Failed");
    expect(document.querySelector('[title*="controller gave up"]')).toBeNull();
    useClusterStore.setState({ currentContext: null, isConnected: false });
  });

  it("reads the manifest through the CRD too", async () => {
    await wrap(APP_PEEK);
    await openTab("YAML");
    await waitFor(() =>
      expect(commands.getCustomResourceYaml).toHaveBeenCalledWith(
        "applications.argoproj.io",
        "shop",
        "argocd"
      )
    );
  });
});

describe("PeekPanel on an object that is gone", () => {
  beforeEach(() => {
    mockCluster();
    forgetLastOwners();
  });

  const notFound = () =>
    Object.assign(
      new Error(
        'Kubernetes API error: ApiError: pods "crash-demo-56588f6b8c-8bj9v" not found: NotFound'
      ),
      { code: "NOT_FOUND" }
    );

  /** Read once, then replaced by a restart: the next read is a 404. */
  async function replacedAfterRead(pod: PodInfo) {
    vi.mocked(commands.getPod).mockResolvedValueOnce(pod);
    await wrap(POD_PEEK);
    await screen.findByText("CrashLoopBackOff");
    vi.mocked(commands.getPod).mockRejectedValue(notFound());
    await act(() => wrap.client.refetchQueries());
    return screen.findByText("This Pod no longer exists.");
  }

  /**
   * The peek of a pod a restart replaced printed the raw ApiError under a
   * green Running badge it no longer had any right to.
   */
  it("says a replaced pod is gone and names the owner that replaces it", async () => {
    await replacedAfterRead(buildPod());
    const panel = screen.getByRole("dialog");
    expect(within(panel).queryByText("CrashLoopBackOff")).toBeNull();
    expect(within(panel).getByText("gone")).toBeInTheDocument();
    expect(
      within(panel).getByText(/replaces what it loses/)
    ).toBeInTheDocument();
    expect(
      within(panel).getByRole("link", { name: /crash-demo-56588f6b8c$/ })
    ).toHaveAttribute(
      "href",
      "/c/prod/replicasets/k8s-gui-test/crash-demo-56588f6b8c"
    );
    expect(
      within(panel)
        .getByText(/ApiError/)
        .closest("details")
    ).not.toHaveAttribute("open");
    expect(within(panel).queryByRole("button", { name: /^Shell/ })).toBeNull();
  });

  /**
   * Dana's peek of a deleted pod still offered Logs and Containers, two
   * readings of a pod that is not there. Fails if a gone object's peek keeps
   * any tab but the Overview that says it is gone.
   */
  it("offers only the Overview once the pod is gone", async () => {
    await replacedAfterRead(buildPod());
    const panel = screen.getByRole("dialog");
    expect(within(panel).getAllByRole("tab")).toHaveLength(1);
    expect(within(panel).queryByRole("tab", { name: /Logs/ })).toBeNull();
    expect(within(panel).queryByRole("tab", { name: /Containers/ })).toBeNull();
  });

  const underDeployment = (desired: number) =>
    buildReplicaSet({
      replicas: { desired, current: desired, ready: desired, available: 0 },
      revision: "1",
      currentRevision: desired > 0 ? "1" : "2",
      ownerReferences: [
        {
          api_version: "apps/v1",
          kind: "Deployment",
          name: "crash-demo",
          uid: "deploy-uid",
          controller: true,
        },
      ],
    });

  /**
   * Dana restarted cart, then peeked an old pod: it named the old
   * ReplicaSet, scaled to 0, as what "replaces what it loses". After a
   * rollout the Deployment replaces it, through its current ReplicaSet.
   */
  it("names the Deployment and its current ReplicaSet for a pod a rollout replaced", async () => {
    vi.mocked(commands.getReplicaset).mockResolvedValue(underDeployment(0));
    vi.mocked(commands.getDeploymentReplicasets).mockResolvedValue([
      underDeployment(0),
      buildReplicaSet({
        ...underDeployment(1),
        uid: "rs-current-uid",
        name: "crash-demo-7f9c",
        revision: "2",
        currentRevision: "2",
      }),
    ]);
    await replacedAfterRead(buildPod());
    const notice = await screen.findByText(/What runs now comes from/);
    expect(commands.getDeploymentReplicasets).toHaveBeenCalledWith(
      "crash-demo",
      "k8s-gui-test",
      "deploy-uid"
    );
    // Each link also carries its kind in a hidden span, hence the repeats.
    expect(notice).toHaveTextContent(
      /^Deployment (Deployment )?crash-demo owned it through ReplicaSet (ReplicaSet )?crash-demo-56588f6b8c, now scaled to 0\. What runs now comes from ReplicaSet (ReplicaSet )?crash-demo-7f9c\.$/
    );
    expect(notice).not.toHaveTextContent(/replaces what it loses/);
    expect(
      within(notice).getByRole("link", { name: /crash-demo-7f9c$/ })
    ).toHaveAttribute(
      "href",
      "/c/prod/replicasets/k8s-gui-test/crash-demo-7f9c"
    );
    expect(
      within(notice).getByRole("link", { name: /crash-demo$/ })
    ).toHaveAttribute("href", "/c/prod/deployments/k8s-gui-test/crash-demo");
  });

  /** A pod deleted inside the live ReplicaSet: that ReplicaSet does replace it. */
  it("names the live ReplicaSet as the replacement, under its Deployment", async () => {
    vi.mocked(commands.getReplicaset).mockResolvedValue(underDeployment(2));
    vi.mocked(commands.getDeployment).mockResolvedValue({
      uid: "deploy-uid",
    } as never);
    await replacedAfterRead(buildPod());
    expect(
      await screen.findByText(/which replaces what it loses/)
    ).toHaveTextContent(
      /^Deployment (Deployment )?crash-demo owned it through ReplicaSet (ReplicaSet )?crash-demo-56588f6b8c, which replaces what it loses/
    );
    expect(commands.getDeployment).toHaveBeenCalledWith(
      "crash-demo",
      "k8s-gui-test"
    );
    expect(commands.getDeploymentReplicasets).not.toHaveBeenCalled();
  });

  /** Not read is not "it replaces it": a refused ReplicaSet claims nothing. */
  it("claims no replacement from a ReplicaSet it could not read", async () => {
    vi.mocked(commands.getReplicaset).mockRejectedValue(
      Object.assign(new Error("forbidden"), { code: "PERMISSION_DENIED" })
    );
    await replacedAfterRead(buildPod());
    expect(await screen.findByText(/owned it\.$/)).toHaveTextContent(
      /^ReplicaSet (ReplicaSet )?crash-demo-56588f6b8c owned it\.$/
    );
    expect(screen.queryByText(/replaces/)).toBeNull();
  });

  /**
   * A ConfigMap's read carries no owner references, and neither does a
   * Service's, a Secret's or an Ingress's. "Not read" was kept as "none", so
   * a ConfigMap an operator was putting back was said, as a fact, to have
   * had no owner and nothing to replace it. Fails if a read that never
   * looked for owners is said to have found none.
   */
  it("says only that a ConfigMap is gone, where its read never named owners", async () => {
    await wrap(CONFIGMAP_PEEK);
    await screen.findByRole("tab", { name: "Data" });
    vi.mocked(commands.getConfigmap).mockRejectedValue(
      Object.assign(new Error('configmaps "app-config" not found'), {
        code: "NOT_FOUND",
      })
    );
    await act(() => wrap.client.refetchQueries());

    expect(
      await screen.findByText("This ConfigMap no longer exists.")
    ).toBeInTheDocument();
    expect(screen.queryByText(/Nothing owned it/)).toBeNull();
  });

  /** A bare pod has no controller to bring it back, and saying so is the answer. */
  it("says nothing replaces a gone pod that nothing owned", async () => {
    await replacedAfterRead(buildPod({ ownerReferences: [] }));
    expect(
      screen.getByText("Nothing owned it, so nothing replaces it.")
    ).toBeInTheDocument();
  });

  /**
   * A tab switch drops the whole cache, so the peek in the tab that comes
   * back may first read the pod after it died, and said only that it no
   * longer exists, with no Deployment or ReplicaSet to follow.
   */
  it("names the owner its last read found, though the cache was dropped since", async () => {
    await wrap(POD_PEEK);
    await screen.findByText("CrashLoopBackOff");
    cleanup();

    vi.mocked(commands.getPod).mockRejectedValue(notFound());
    await wrap(POD_PEEK);

    expect(
      await screen.findByText("This Pod no longer exists.")
    ).toBeInTheDocument();
    expect(await screen.findByText(/owned it/)).toHaveTextContent(
      /^ReplicaSet (ReplicaSet )?crash-demo-56588f6b8c owned it and replaces what it loses/
    );
  });

  /**
   * Never read, its owners are unknown, and an unknown is not "nothing owned
   * it". Nor is it known to have existed: Sam's Service page, opened before
   * the Service was made, said it no longer existed.
   */
  it("names no owner, and claims none, for a pod gone before the first read", async () => {
    vi.mocked(commands.getPod).mockRejectedValue(notFound());
    await wrap(POD_PEEK);
    expect(
      await screen.findByText("This Pod does not exist.")
    ).toBeInTheDocument();
    expect(screen.queryByText(/Nothing owned it/)).toBeNull();
    expect(screen.queryByText(/owned it/)).toBeNull();
  });
});

describe("PeekPanel on a pod deleted underneath it", () => {
  const notFound = () =>
    Object.assign(
      new Error(
        'Kubernetes API error: ApiError: pods "crash-demo-56588f6b8c-8bj9v" not found: NotFound'
      ),
      { code: "NOT_FOUND" }
    );
  const advance = (ms: number) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  const reads = () => vi.mocked(commands.getPod).mock.calls.length;
  /** Every read the panel makes, of the pod and of everything around it. */
  const asked = () =>
    Object.values(commands).reduce(
      (sum, command) =>
        sum + (vi.isMockFunction(command) ? command.mock.calls.length : 0),
      0
    );

  beforeEach(() => {
    mockCluster();
    vi.useFakeTimers();
    useWindowActivity.setState({
      visible: true,
      focused: true,
      interactionAt: 0,
    });
    useClusterStore.setState({ currentContext: "prod", isConnected: true });
  });

  afterEach(() => {
    vi.useRealTimers();
    useClusterStore.setState({ currentContext: null, isConnected: false });
  });

  /**
   * The last check read `refetchInterval` off the observer and passed while
   * the deleted pod was read every two seconds with the peek open, then on
   * every focus, every click, the reconnect and the cluster switch after it
   * closed. This counts the reads, in the order Dana caused them. An open
   * peek still asks at the slowest rate, which is what finds a pod made
   * again under its name.
   */
  it("reads a pod it found gone only at the slowest rate, and nothing of it once closed", async () => {
    await wrap(POD_PEEK);
    await advance(0);
    expect(screen.getByText("CrashLoopBackOff")).toBeInTheDocument();

    vi.mocked(commands.getPod).mockRejectedValue(notFound());
    await advance(REFRESH_INTERVALS.resourceDetail);
    expect(screen.getByText("This Pod no longer exists.")).toBeInTheDocument();
    const found = reads();

    await advance(60_000);
    act(() => useWindowActivity.setState({ interactionAt: Date.now() }));
    await advance(10_000);
    const gone = reads();
    expect(gone - found).toBe(Math.floor(70_000 / BACKOFF.cap));

    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    await advance(1_000);
    expect(location()).toBe("/c/prod/events");
    const closed = asked();

    act(() => useWindowActivity.setState({ focused: false }));
    act(() => useWindowActivity.setState({ focused: true }));
    act(() => useWindowActivity.setState({ interactionAt: Date.now() }));
    await advance(10_000);
    act(() => void wrap.client.invalidateQueries());
    await advance(1_000);
    act(() => {
      useClusterStore.setState({ currentContext: "staging" });
      wrap.client.removeQueries();
    });
    await advance(60_000);
    expect(reads()).toBe(gone);
    expect(asked()).toBe(closed);
  });

  /**
   * A StatefulSet puts its pod back under the name, and the peek that had
   * found it gone never asked again: "no longer exists" beside a running
   * pod until the peek was closed and opened. Fails if an open peek does
   * not find the object made again.
   */
  it("finds a pod made again under its name while it is open", async () => {
    await wrap(POD_PEEK);
    await advance(0);
    vi.mocked(commands.getPod).mockRejectedValue(notFound());
    await advance(REFRESH_INTERVALS.resourceDetail);
    expect(screen.getByText("This Pod no longer exists.")).toBeInTheDocument();

    vi.mocked(commands.getPod).mockResolvedValue(buildPod());
    await advance(BACKOFF.cap + REFRESH_INTERVALS.resourceDetail);

    expect(screen.queryByText("This Pod no longer exists.")).toBeNull();
    expect(screen.getByText("CrashLoopBackOff")).toBeInTheDocument();
  });
});

describe("PeekPanel on a core kind the registry does not hold", () => {
  beforeEach(mockCluster);

  /** The peek reads the kind's status the way its page does: a Lease has none. */
  it("draws no status for a kind discovery says serves none", async () => {
    vi.mocked(commands.listApiCatalog).mockResolvedValue({
      entries: [
        {
          group: "coordination.k8s.io",
          version: "v1",
          kind: "Lease",
          plural: "leases",
          namespaced: true,
          verbs: ["get"],
          shortNames: [],
          hasStatus: false,
        },
      ],
      unread: [],
    });
    vi.mocked(commands.getCustomResource).mockResolvedValue({
      ...buildApplication(),
      name: "node01",
      namespace: "kube-node-lease",
      apiVersion: "coordination.k8s.io/v1",
      kind: "Lease",
      spec: { holderIdentity: "node01" },
      status: null,
    });
    useClusterStore.setState({ isConnected: true });
    await wrap(
      "/c/prod/events?peek=leases.coordination.k8s.io/Lease/kube-node-lease/node01"
    );
    expect(await screen.findByText("holderIdentity")).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.queryByText("Nothing reported yet")).not.toBeInTheDocument()
    );
    useClusterStore.setState({ isConnected: false });
  });

  /**
   * The Pod page's ServiceAccount link wrote `?peek=` and nothing opened: the
   * parser took only a dotted CRD, and `serviceaccounts` has no dot.
   */
  it("opens the ServiceAccount a Pod page names, read by its bare plural", async () => {
    vi.mocked(commands.getCustomResource).mockResolvedValue({
      ...buildApplication(),
      name: "marco",
      namespace: "checkout",
      apiVersion: "v1",
      kind: "ServiceAccount",
      spec: null,
      status: null,
      labels: {},
    });
    await wrap(
      "/c/prod/pods/checkout/api-1",
      <>
        <ResourceRef
          kind="ServiceAccount"
          name="marco"
          namespace="checkout"
          showKind={false}
        />
        <PeekPanel />
      </>
    );
    await userEvent.click(screen.getByRole("link", { name: /marco/ }));
    const panel = await screen.findByRole("dialog");
    expect(
      within(panel).getByRole("link", { name: "ServiceAccount marco" })
    ).toHaveAttribute("href", "/c/prod/serviceaccounts/checkout/marco");
    await waitFor(() =>
      expect(commands.getCustomResource).toHaveBeenCalledWith(
        "serviceaccounts",
        "marco",
        "checkout"
      )
    );
    expect(
      await within(panel).findByRole("heading", { name: /What it may do/ })
    ).toBeInTheDocument();
  });
});

describe("PeekPanel on an object with no status of its own", () => {
  beforeEach(mockCluster);
  afterEach(() => {
    shell.items = [];
  });

  /**
   * The api HPA's row said "1 problem" beside its peek, whose header said
   * nothing: the chip only ever rode on a status badge, and an autoscaler
   * has none. Fails if the peek of an object with no status drops what the
   * shell counts against it.
   */
  it("carries the problem the shell counts against it in its header", async () => {
    vi.mocked(commands.listApiCatalog).mockResolvedValue({
      entries: [
        {
          group: "autoscaling",
          version: "v2",
          kind: "HorizontalPodAutoscaler",
          plural: "horizontalpodautoscalers",
          namespaced: true,
          verbs: ["get", "list"],
          shortNames: ["hpa"],
          hasStatus: true,
        },
      ],
      unread: [],
    });
    const object = {
      ...buildApplication(),
      name: "cart",
      namespace: "shop",
      apiVersion: "autoscaling/v2",
      kind: "HorizontalPodAutoscaler",
      spec: { minReplicas: 2, maxReplicas: 10 },
      status: null,
    };
    vi.mocked(commands.getCustomResource).mockResolvedValue(object);
    vi.mocked(commands.getServedObject).mockResolvedValue(object);
    const self = {
      kind: "HorizontalPodAutoscaler",
      name: "cart",
      namespace: "shop",
    };
    shell.items = [
      {
        ...self,
        key: "hpa/shop/cart",
        tone: "err",
        reason: "FailedGetScale",
        detail: null,
        since: null,
        restarts: null,
        foldedPods: null,
        replaced: false,
        opens: self,
      },
    ];
    useClusterStore.setState({ isConnected: true });
    await wrap("/c/prod/events?peek=horizontalpodautoscalers/shop/cart");
    expect(await screen.findByText("1 problem")).toBeInTheDocument();
    useClusterStore.setState({ isConnected: false });
  });
  /**
   * The api HPA's peek said "1 problem" in its header and led with nothing,
   * where a Deployment's and a Pod's lead with the finding. Fails if a peek
   * of a kind with no finding of its own stops drawing the shell's item for
   * the object, here one that opens itself as the backend's do.
   */
  it("leads with the finding the shell counts against it, under a header that counts one problem", async () => {
    vi.mocked(commands.listApiCatalog).mockResolvedValue({
      entries: [
        {
          group: "autoscaling",
          version: "v2",
          kind: "HorizontalPodAutoscaler",
          plural: "horizontalpodautoscalers",
          namespaced: true,
          verbs: ["get", "list"],
          shortNames: ["hpa"],
          hasStatus: true,
        },
      ],
      unread: [],
    });
    const object = {
      ...buildApplication(),
      name: "cart",
      namespace: "shop",
      apiVersion: "autoscaling/v2",
      kind: "HorizontalPodAutoscaler",
      spec: { minReplicas: 2, maxReplicas: 10 },
      status: null,
    };
    vi.mocked(commands.getCustomResource).mockResolvedValue(object);
    vi.mocked(commands.getServedObject).mockResolvedValue(object);
    const self = {
      kind: "HorizontalPodAutoscaler",
      name: "cart",
      namespace: "shop",
    };
    shell.items = [
      {
        ...self,
        key: "hpa/shop/cart",
        tone: "err",
        reason: "FailedGetScale",
        detail: null,
        since: null,
        restarts: null,
        foldedPods: null,
        replaced: false,
        opens: self,
      },
    ];
    useClusterStore.setState({ isConnected: true });
    await wrap("/c/prod/events?peek=horizontalpodautoscalers/shop/cart");
    expect(await screen.findByText("1 problem")).toBeInTheDocument();
    expect(await screen.findByTestId("findings-block")).toHaveTextContent(
      "FailedGetScale"
    );
    useClusterStore.setState({ isConnected: false });
  });
});

describe("PeekPanel tab persistence", () => {
  beforeEach(mockCluster);

  const OTHER_POD: PeekTarget = {
    kind: "Pod",
    name: "log-demo-1",
    namespace: "k8s-gui-test",
  };
  const CONFIG_MAP: PeekTarget = {
    kind: "ConfigMap",
    name: "app-config",
    namespace: "k8s-gui-test",
  };

  const withOpeners = (
    <>
      <PeekPanel />
      <PeekOpener target={OTHER_POD} label="peek other pod" />
      <PeekOpener target={CONFIG_MAP} label="peek configmap" />
    </>
  );

  it("falls back to Overview when the next target has no such tab", async () => {
    await wrap(POD_PEEK, withOpeners);
    await screen.findByText("CrashLoopBackOff");
    await openTab("Logs");

    await userEvent.click(screen.getByText("peek configmap"));
    await waitFor(() =>
      expect(screen.getByRole("tab", { name: "Overview" })).toHaveAttribute(
        "aria-selected",
        "true"
      )
    );
    expect(screen.queryByRole("tab", { name: "Logs" })).toBeNull();
  });

  it("returns to Logs on the next pod, having only borrowed Overview", async () => {
    await wrap(POD_PEEK, withOpeners);
    await screen.findByText("CrashLoopBackOff");
    await openTab("Logs");

    await userEvent.click(screen.getByText("peek configmap"));
    // Its count rides in the accessible name once the summary lands.
    await screen.findByRole("tab", { name: /^Data/ });
    await userEvent.click(screen.getByText("peek other pod"));

    await waitFor(() =>
      expect(screen.getByRole("tab", { name: "Logs" })).toHaveAttribute(
        "aria-selected",
        "true"
      )
    );
  });

  const failing = {
    key: "pod/k8s-gui-test/log-demo-1",
    tone: "err",
    kind: "Pod",
    name: "log-demo-1",
    namespace: "k8s-gui-test",
    reason: "CrashLoopBackOff",
    detail: null,
    since: null,
    restarts: null,
    foldedPods: null,
    replaced: false,
    opens: { kind: "Pod", name: "log-demo-1", namespace: "k8s-gui-test" },
  };

  /**
   * Enter from a failing pod's peek opened its page on Containers, the tab
   * the last pod was left on, hiding the cause block. Fails if a tab
   * remembered from another object of the kind still travels to the page of
   * one with a problem.
   */
  it("opens a failing pod's page on Overview when the tab was only remembered", async () => {
    shell.items = [failing];
    try {
      await wrap(POD_PEEK, withOpeners);
      await screen.findByText("CrashLoopBackOff");
      await openTab("Logs");
      await userEvent.click(screen.getByText("peek other pod"));
      await waitFor(() =>
        expect(screen.getByRole("tab", { name: "Logs" })).toHaveAttribute(
          "aria-selected",
          "true"
        )
      );
      await userEvent.click(
        screen.getByRole("button", { name: /Open full page/ })
      );
      await waitFor(() =>
        expect(location()).toBe("/c/prod/pods/k8s-gui-test/log-demo-1")
      );
    } finally {
      shell.items = [];
    }
  });

  /** A tab the reader picked on this very object is still wanted on its page, problem or not. */
  it("takes a tab the reader chose on a failing pod to its page", async () => {
    shell.items = [failing];
    try {
      await wrap(POD_PEEK, withOpeners);
      await userEvent.click(screen.getByText("peek other pod"));
      await screen.findByRole("tab", { name: "Logs" });
      await openTab("Logs");
      await userEvent.click(
        screen.getByRole("button", { name: /Open full page/ })
      );
      await waitFor(() =>
        expect(location()).toBe("/c/prod/pods/k8s-gui-test/log-demo-1?tab=logs")
      );
    } finally {
      shell.items = [];
    }
  });
});

const PENDING_POD = buildPod({
  name: "unschedulable-demo",
  status: {
    phase: "Pending",
    display: "Pending",
    exitUnreported: false,
    ready: false,
    conditions: [],
    message: "0/3 nodes are available: insufficient cpu.",
    reason: "Unschedulable",
  },
  restartCount: 0,
  containers: [
    {
      name: "app",
      image: "busybox:1.36",
      ready: false,
      started: false,
      phase: "app",
      state: { type: "waiting", reason: "ContainerCreating", message: null },
      lastTerminated: null,
      restartCount: 0,
      ports: [{ name: null, containerPort: 8080, protocol: "TCP" }],
      env: [],
      resources: { requests: {}, limits: {} },
      envFrom: [],
    },
  ],
} as Partial<PodInfo>);

const RUNNING_POD = buildPod({
  name: "log-demo-1",
  status: {
    phase: "Running",
    display: "Running",
    exitUnreported: false,
    ready: true,
    conditions: [],
    message: null,
    reason: null,
  },
  restartCount: 0,
  containers: [
    {
      name: "app",
      image: "busybox:1.36",
      ready: true,
      started: true,
      phase: "app",
      state: { type: "running" },
      lastTerminated: null,
      restartCount: 0,
      ports: [{ name: null, containerPort: 8080, protocol: "TCP" }],
      env: [],
      resources: { requests: {}, limits: {} },
      envFrom: [],
    },
  ],
} as Partial<PodInfo>);

const RUNNING_PEEK = "/c/prod/events?peek=pods/k8s-gui-test/log-demo-1";
const RUNNING_PEEK_LOCATION =
  "/c/prod/events?peek=pods%2Fk8s-gui-test%2Flog-demo-1";

const openMore = () =>
  userEvent.click(screen.getByRole("button", { name: /More actions/ }));

describe("PeekPanel actions", () => {
  beforeEach(mockCluster);

  it("offers a pod's work up front and its destructive end behind a menu", async () => {
    vi.mocked(commands.getPod).mockResolvedValue(RUNNING_POD);
    await wrap(RUNNING_PEEK);
    await screen.findByText("Running");

    expect(screen.getByRole("button", { name: /^Shell/ })).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Port forward/ })
    ).toBeInTheDocument();
    // Not on the row until the menu is opened.
    expect(screen.queryByRole("button", { name: /^Delete/ })).toBeNull();

    await openMore();
    expect(
      await screen.findByRole("menuitem", { name: /Delete/ })
    ).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: /Restart/ })).toBeVisible();
  });

  // A dead button teaches nothing. The control stays reachable and carries
  // the reason, which is the answer to the question the click was asking.
  it("says why a pending pod cannot be shelled into or forwarded", async () => {
    vi.mocked(commands.getPod).mockResolvedValue(PENDING_POD);
    await wrap("/c/prod/events?peek=pods/k8s-gui-test/unschedulable-demo");
    await screen.findByText("Pending");

    const shell = screen.getByRole("button", { name: /^Shell/ });
    expect(shell).toHaveAttribute("aria-disabled", "true");
    expect(shell).not.toBeDisabled();

    await userEvent.hover(shell);
    // Radix renders the reason twice: once visibly, once for the screen
    // reader it describes the trigger to.
    expect(
      await screen.findAllByText(/No container is running yet/)
    ).not.toHaveLength(0);

    const forward = screen.getByRole("button", { name: /Port forward/ });
    expect(forward).toHaveAttribute("aria-disabled", "true");
    await userEvent.hover(forward);
    expect(
      await screen.findAllByText(/Nothing is listening yet/)
    ).not.toHaveLength(0);
  });

  /** Fails if the page lands on Shell without the ask, which it would offer rather than open. */
  it("takes a shell request to the page where a terminal fits", async () => {
    useShellAskStore.getState().drop();
    vi.mocked(commands.getPod).mockResolvedValue(RUNNING_POD);
    await wrap(RUNNING_PEEK);
    await screen.findByText("Running");

    await userEvent.click(screen.getByRole("button", { name: /^Shell/ }));
    await waitFor(() =>
      expect(location()).toBe("/c/prod/pods/k8s-gui-test/log-demo-1?shell=app")
    );
    expect(useShellAskStore.getState().ask).toMatchObject({
      namespace: "k8s-gui-test",
      pod: "log-demo-1",
      uid: RUNNING_POD.uid,
      container: "app",
    });
  });

  it("names the object and the consequence before deleting it", async () => {
    vi.mocked(commands.getPod).mockResolvedValue(RUNNING_POD);
    await wrap(RUNNING_PEEK);
    await screen.findByText("Running");

    await openMore();
    await userEvent.click(screen.getByRole("menuitem", { name: /Delete/ }));

    expect(
      await screen.findByText("Delete Pod k8s-gui-test/log-demo-1?")
    ).toBeInTheDocument();
    expect(screen.getByText(/will start a replacement/)).toBeInTheDocument();

    // Cancelling leaves both the object and the panel exactly where they were.
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(commands.deletePod).not.toHaveBeenCalled();
    expect(location()).toBe(RUNNING_PEEK_LOCATION);
  });

  // A peek onto an object that no longer exists is a ghost.
  it("closes itself once the object it is showing is gone", async () => {
    vi.mocked(commands.getPod).mockResolvedValue(RUNNING_POD);
    vi.mocked(commands.deletePod).mockResolvedValue(undefined);
    await wrap(RUNNING_PEEK);
    await screen.findByText("Running");

    await openMore();
    await userEvent.click(screen.getByRole("menuitem", { name: /Delete/ }));
    await userEvent.type(
      await screen.findByLabelText(/to confirm/),
      "log-demo-1"
    );
    await userEvent.click(screen.getByRole("button", { name: "Delete" }));

    await waitFor(() => expect(location()).toBe("/c/prod/events"));
    expect(commands.deletePod).toHaveBeenCalledWith(
      "log-demo-1",
      "k8s-gui-test",
      false,
      RUNNING_POD.uid
    );
  });

  /**
   * Dana's Restart deleted the pod on one click while the Deployment's own
   * Restart asked first. A pod's restart is its deletion and asks like one.
   */
  it("asks before restarting an owned pod, with what replaces it", async () => {
    vi.mocked(commands.getPod).mockResolvedValue(RUNNING_POD);
    await wrap(RUNNING_PEEK);
    await screen.findByText("Running");

    await openMore();
    await userEvent.click(screen.getByRole("menuitem", { name: /Restart/ }));

    const confirm = await screen.findByRole("alertdialog");
    expect(
      within(confirm).getByText("Restart Pod k8s-gui-test/log-demo-1?")
    ).toBeInTheDocument();
    expect(
      within(confirm).getByText(
        /ReplicaSet crash-demo-56588f6b8c will start a replacement/
      )
    ).toBeInTheDocument();
    expect(within(confirm).getByTestId("confirm-details")).toBeInTheDocument();
    expect(
      within(confirm).getByRole("button", { name: "Restart" })
    ).toBeDisabled();
    expect(commands.restartPod).not.toHaveBeenCalled();
  });

  it("keeps the panel open across a restart", async () => {
    vi.mocked(commands.getPod).mockResolvedValue(RUNNING_POD);
    vi.mocked(commands.restartPod).mockResolvedValue(undefined);
    await wrap(RUNNING_PEEK);
    await screen.findByText("Running");

    await openMore();
    await userEvent.click(screen.getByRole("menuitem", { name: /Restart/ }));
    await userEvent.type(
      await screen.findByLabelText(/to confirm/),
      "log-demo-1"
    );
    await userEvent.click(screen.getByRole("button", { name: "Restart" }));

    await waitFor(() =>
      expect(commands.restartPod).toHaveBeenCalledWith(
        "log-demo-1",
        "k8s-gui-test",
        RUNNING_POD.uid
      )
    );
    expect(location()).toBe(RUNNING_PEEK_LOCATION);
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  // Restarting a pod nothing owns is a deletion; it has to be confirmed, and
  // it must not read like a Deployment's rolling restart.
  it("gates a bare pod's restart behind the same confirmation a delete gets", async () => {
    vi.mocked(commands.getPod).mockResolvedValue(
      buildPod({ ...RUNNING_POD, ownerReferences: [] } as Partial<PodInfo>)
    );
    await wrap(RUNNING_PEEK);
    await screen.findByText("Running");

    await openMore();
    await userEvent.click(
      await screen.findByRole("menuitem", { name: /Restart \(deletes it\)/ })
    );
    expect(
      await screen.findByText(/nothing will bring it back/)
    ).toBeInTheDocument();
    expect(commands.restartPod).not.toHaveBeenCalled();
  });

  /**
   * Dana restarted `cart` from the peek by accident: one click must restart
   * nothing, and the Restart button held focus, so a stray Enter did. Fails
   * if Cancel is not focused on opening or Enter restarts.
   */
  it("asks before a Deployment's rolling restart, with the cursor on Cancel", async () => {
    vi.mocked(commands.getDeployment).mockResolvedValue({
      uid: "cart-uid",
      name: "cart",
      namespace: "shop",
      replicas: { desired: 3, ready: 3, updated: 3, available: 3 },
      rollout: { state: "ready" },
      rolloutPlan: {
        strategy: "rolling",
        replicas: 3,
        surge: 1,
        unavailable: 1,
      },
      containers: [],
      initContainers: [],
      ownerReferences: [],
      createdAt: null,
    } as never);
    vi.mocked(commands.restartDeployment).mockReset().mockResolvedValue();
    await wrap("/c/prod/events?peek=deployments/shop/cart");
    await userEvent.click(
      await screen.findByRole("button", { name: /Restart/ })
    );
    expect(await screen.findByTestId("restart-plan")).toHaveTextContent(
      "Replaces 3 pods: at most 1 unavailable and 1 extra at a time."
    );
    expect(commands.restartDeployment).not.toHaveBeenCalled();
    const confirm = screen.getByTestId("restart-plan").closest("form")!;
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(
      within(confirm).getByRole("button", { name: "Cancel" })
    ).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await waitFor(() =>
      expect(screen.queryByTestId("restart-plan")).toBeNull()
    );
    expect(commands.restartDeployment).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole("button", { name: /Restart/ }));
    await userEvent.click(
      within(
        (await screen.findByTestId("restart-plan")).closest("form")!
      ).getByRole("button", { name: "Restart" })
    );
    await waitFor(() =>
      expect(commands.restartDeployment).toHaveBeenCalledWith(
        "cart",
        "shop",
        "cart-uid"
      )
    );
  });

  /**
   * Lena restarted hello-web from the peek and nothing said it had landed,
   * while the page's Restart says "Deployment restarted". Fails unless the
   * peek confirms in the page's words.
   */
  it("confirms a restart the way the page does", async () => {
    vi.mocked(commands.getDeployment).mockResolvedValue({
      uid: "hello-uid",
      name: "hello-web",
      namespace: "lena-sandbox",
      generation: 2,
      replicas: { desired: 1, ready: 1, updated: 1, available: 1 },
      rollout: { state: "ready" },
      rolloutPlan: {
        strategy: "rolling",
        replicas: 1,
        surge: 1,
        unavailable: 0,
      },
      containers: [],
      initContainers: [],
      ownerReferences: [],
      createdAt: null,
    } as never);
    vi.mocked(commands.restartDeployment).mockReset().mockResolvedValue();
    await wrap(
      "/c/prod/events?peek=deployments/lena-sandbox/hello-web",
      <>
        <PeekPanel />
        <Toaster />
      </>
    );
    await userEvent.click(
      await screen.findByRole("button", { name: /Restart/ })
    );
    await userEvent.click(
      within(
        (await screen.findByTestId("restart-plan")).closest("form")!
      ).getByRole("button", { name: "Restart" })
    );
    expect(await screen.findByText("Deployment restarted")).toBeInTheDocument();
    expect(
      screen.getByText("Deployment hello-web is being restarted.")
    ).toBeInTheDocument();
  });

  it("gives a ConfigMap the one action it has", async () => {
    await wrap(CONFIGMAP_PEEK);
    await screen.findByRole("tab", { name: "Data" });
    expect(screen.getByRole("button", { name: /Delete/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /More actions/ })).toBeNull();
  });
});

describe("PeekPanel width", () => {
  beforeEach(mockCluster);

  const handle = () => screen.getByTestId("peek-resize-handle");
  const panelWidth = () => screen.getByRole("dialog").style.width;

  it("opens at the stored width", async () => {
    useDisplaySettingsStore.setState({ peekWidth: 620 });
    await wrap(POD_PEEK);
    await screen.findByText("CrashLoopBackOff");
    expect(panelWidth()).toBe("620px");
  });

  it("is resizable from the keyboard, not only by dragging", async () => {
    await wrap(POD_PEEK);
    await screen.findByText("CrashLoopBackOff");
    handle().focus();

    await userEvent.keyboard("{ArrowLeft}");
    expect(useDisplaySettingsStore.getState().peekWidth).toBe(
      PEEK_WIDTH_DEFAULT + 16
    );
    await userEvent.keyboard("{ArrowRight}{ArrowRight}");
    expect(useDisplaySettingsStore.getState().peekWidth).toBe(
      PEEK_WIDTH_DEFAULT - 16
    );
    expect(panelWidth()).toBe(`${PEEK_WIDTH_DEFAULT - 16}px`);
  });

  it("announces its bounds to a screen reader", async () => {
    await wrap(POD_PEEK);
    await screen.findByText("CrashLoopBackOff");
    expect(handle()).toHaveAttribute("aria-orientation", "vertical");
    expect(handle()).toHaveAttribute("aria-valuenow", `${PEEK_WIDTH_DEFAULT}`);
    expect(handle()).toHaveAttribute("aria-valuemin", "360");
  });

  // jsdom reports a 1024px window; the panel has to leave the list behind it
  // something to be.
  it("never grows past what the window can spare", async () => {
    useDisplaySettingsStore.setState({ peekWidth: 1200 });
    await wrap(POD_PEEK);
    await screen.findByText("CrashLoopBackOff");
    expect(panelWidth()).toBe("784px");
  });
});

/**
 * One chain, read top to bottom: the ways in above the object, the object
 * itself in the middle, what answers below it. The two flat headings this
 * replaced said the same order in words and looked like leftover prose.
 */
describe("PeekPanel traffic chain", () => {
  beforeEach(mockCluster);

  const SERVICE_PEEK = "/c/prod/events?peek=services/storefront/frontend";

  /** Passes when `above` sits earlier in the document than `below`. */
  const expectAbove = (above: Element, below: Element) =>
    expect(
      above.compareDocumentPosition(below) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();

  it("hangs a Service between its way in and its addresses", async () => {
    connected();
    vi.mocked(commands.getResourceConnections).mockResolvedValue(
      buildConnections([
        {
          from: objRef("Ingress", "frontend-ing", "storefront"),
          to: objRef("Service", "frontend", "storefront"),
          relation: {
            verb: "routes",
            host: "storefront.example.com",
            path: "/",
            pathType: "Prefix",
            port: "3000",
            tls: true,
          },
        },
      ])
    );
    await wrap(SERVICE_PEEK);

    expect(await screen.findByText("Traffic path")).toBeInTheDocument();
    const ingress = await screen.findByRole("link", {
      name: "Ingress frontend-ing",
    });
    const self = screen.getByText(/this Service/);
    const endpoints = screen.getByRole("link", { name: "Endpoints frontend" });
    expectAbove(ingress, self);
    expectAbove(self, endpoints);
    // One dot in the chain is haloed: the one the reader is standing on.
    expect(screen.getAllByTestId("rail-here")).toHaveLength(1);
    // The rule's host rides on the hop, so it says which door this is.
    expect(screen.getByText("storefront.example.com")).toBeInTheDocument();
    // The words the chain replaced stay gone.
    expect(screen.queryByText("Reached through")).toBeNull();
    expect(screen.queryByText("Behind it")).toBeNull();
  });

  it("walks the whole Gateway API way in: Gateway, route, Service, addresses", async () => {
    connected();
    vi.mocked(commands.getResourceConnections).mockResolvedValue(
      buildConnections([
        {
          from: objRef("HTTPRoute", "frontend-route", "storefront"),
          to: objRef("Service", "frontend", "storefront"),
          relation: {
            verb: "ruleRoutes",
            paths: ["/"],
            hostnames: ["shop.example.com"],
            port: "3000",
            weight: null,
          },
        },
        {
          from: objRef("HTTPRoute", "frontend-route", "storefront"),
          to: {
            ...objRef("Gateway", "edge", "infra"),
            facts: { kind: "gateway", listeners: [], className: "envoy" },
          },
          relation: {
            verb: "attachesTo",
            port: null,
            listenerSet: null,
            sectionName: "http",
          },
        },
      ])
    );
    await wrap(SERVICE_PEEK);

    expect(await screen.findByText("Traffic path")).toBeInTheDocument();
    const gateway = await screen.findByRole("link", { name: "Gateway edge" });
    const route = screen.getByRole("link", {
      name: "HTTPRoute frontend-route",
    });
    const self = screen.getByText(/this Service/);
    // The path runs from its true beginning: Gateway above route above Service.
    expectAbove(gateway, route);
    expectAbove(route, self);
    // The route's hostnames ride on the hop, and the class rides the Gateway.
    expect(screen.getByText("shop.example.com")).toBeInTheDocument();
    expect(screen.getByText(/class envoy/)).toBeInTheDocument();
  });

  it("reads a route peek in the route's own words, not dotted paths", async () => {
    vi.mocked(commands.getGatewayRoute).mockResolvedValue({
      uid: "",
      kind: "HTTPRoute",
      apiVersion: "gateway.networking.k8s.io/v1",
      name: "promo",
      namespace: "storefront",
      hostnames: ["promo.example.com"],
      parentRefs: [
        {
          group: "gateway.networking.k8s.io",
          kind: "Gateway",
          name: "edge",
          namespace: null,
          sectionName: "http",
          port: null,
        },
      ],
      rules: [
        {
          matches: [],
          backendRefs: [
            {
              group: "",
              kind: "Service",
              name: "frontend",
              namespace: null,
              port: 3000,
              weight: null,
            },
          ],
          hasRedirect: false,
          extensionRefs: [],
        },
      ],
      parents: [
        {
          parent: {
            group: "gateway.networking.k8s.io",
            kind: "Gateway",
            name: "edge",
            namespace: null,
            sectionName: null,
            port: null,
          },
          controllerName: "example.net/gw",
          conditions: [
            {
              type: "Accepted",
              status: "True",
              reason: "Accepted",
              message: null,
              lastTransitionTime: null,
            },
          ],
        },
      ],
      generation: 1,
      labels: {},
      annotations: {},
      createdAt: "2026-08-19T20:00:00Z",
    });
    await wrap("/c/prod/events?peek=httproutes/storefront/promo");

    expect(
      await screen.findByRole("link", { name: "Gateway edge" })
    ).toBeInTheDocument();
    expect(commands.getGatewayRoute).toHaveBeenCalledWith(
      "HTTPRoute",
      "promo",
      "storefront"
    );
    expect(screen.getByText("promo.example.com")).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Service frontend" })
    ).toBeInTheDocument();
    // The port is a forward, and the flatten's dotted paths are gone.
    expect(screen.getByRole("button", { name: ":3000" })).toBeInTheDocument();
    expect(screen.queryByText(/backendRefs\.0/)).toBeNull();
    expect(commands.getManifest).not.toHaveBeenCalled();
  });

  it("puts the Service in front above a Pod, and nothing below it", async () => {
    connected();
    vi.mocked(commands.getResourceConnections).mockResolvedValue(
      buildConnections(
        [
          {
            from: objRef("Service", "crash-svc", "k8s-gui-test"),
            to: objRef("Pod", "crash-demo-56588f6b8c-8bj9v", "k8s-gui-test"),
            relation: { verb: "selects", selector: "app=crash" },
          },
        ],
        objRef("Pod", "crash-demo-56588f6b8c-8bj9v", "k8s-gui-test")
      )
    );
    await wrap(POD_PEEK);

    const service = await screen.findByRole("link", {
      name: "Service crash-svc",
    });
    const self = screen.getByText(/this Pod/);
    expectAbove(service, self);
    expect(screen.getByText(/the Service in front/)).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Endpoints/ })).toBeNull();
  });

  /**
   * The level above the Service in front: a Pod behind a Service that an
   * IngressRoute serves used to show the Service as the top of the world,
   * because the vendors were only ever asked about a peeked Service itself.
   */
  it("asks the vendors about the Services in front of a Pod", async () => {
    connected();
    vi.mocked(commands.getResourceConnections).mockResolvedValue(
      buildConnections(
        [
          {
            from: objRef("Service", "crash-svc", "k8s-gui-test"),
            to: objRef("Pod", "crash-demo-56588f6b8c-8bj9v", "k8s-gui-test"),
            relation: { verb: "selects", selector: "app=crash" },
          },
        ],
        objRef("Pod", "crash-demo-56588f6b8c-8bj9v", "k8s-gui-test")
      )
    );
    servicesRoutesSpy.mockImplementation((services: unknown[]) =>
      services.length === 0
        ? undefined
        : {
            available: true,
            isPending: false,
            routes: new Map([
              [
                "k8s-gui-test/crash-svc",
                [
                  {
                    host: "crash.example.com",
                    path: "/",
                    tls: true,
                    source: {
                      kind: "IngressRoute",
                      name: "crash-route",
                      namespace: "k8s-gui-test",
                      crd: "ingressroutes.traefik.io",
                    },
                  },
                ],
              ],
            ]),
          }
    );
    await wrap(POD_PEEK);

    const route = await screen.findByRole("link", {
      name: "IngressRoute crash-route",
    });
    const service = screen.getByRole("link", { name: "Service crash-svc" });
    expectAbove(route, service);
    expectAbove(service, screen.getByText(/this Pod/));
    expect(servicesRoutesSpy).toHaveBeenCalledWith([
      { namespace: "k8s-gui-test", name: "crash-svc" },
    ]);
  });

  /**
   * Two routes to one Service are two doors on one level, not two levels:
   * drawn as a sequence they read as admin.example.com flowing INTO
   * example.com. One dot per level; the arrows run between levels only.
   */
  it("stacks parallel ways in at one level rather than chaining them", async () => {
    connected();
    vi.mocked(commands.getResourceConnections).mockResolvedValue(
      buildConnections(
        [
          {
            from: objRef("Service", "crash-svc", "k8s-gui-test"),
            to: objRef("Pod", "crash-demo-56588f6b8c-8bj9v", "k8s-gui-test"),
            relation: { verb: "selects", selector: "app=crash" },
          },
        ],
        objRef("Pod", "crash-demo-56588f6b8c-8bj9v", "k8s-gui-test")
      )
    );
    servicesRoutesSpy.mockImplementation((services: unknown[]) =>
      services.length === 0
        ? undefined
        : {
            available: true,
            isPending: false,
            routes: new Map([
              [
                "k8s-gui-test/crash-svc",
                [
                  {
                    host: "admin.example.com",
                    path: "/",
                    tls: true,
                    source: {
                      kind: "IngressRoute",
                      name: "crash-admin",
                      namespace: "k8s-gui-test",
                      crd: "ingressroutes.traefik.io",
                    },
                  },
                  {
                    host: "example.com",
                    path: "/",
                    tls: true,
                    source: {
                      kind: "IngressRoute",
                      name: "crash-front",
                      namespace: "k8s-gui-test",
                      crd: "ingressroutes.traefik.io",
                    },
                  },
                ],
              ],
            ]),
          }
    );
    await wrap(POD_PEEK);

    await screen.findByRole("link", { name: "IngressRoute crash-admin" });
    expect(
      screen.getByRole("link", { name: "IngressRoute crash-front" })
    ).toBeInTheDocument();
    // Three levels — the doors, the Service, this Pod — so two arrows,
    // however many doors there are.
  });

  /**
   * Marco's ledger, in a namespace where he cannot read pods: its Endpoints
   * peek said red "Unavailable" and "Pods 0, Nothing is backing this
   * service" beside a Status saying its pods were not read, while the object
   * listed the pod's address as not ready. Fails if the header draws a
   * verdict the Service does not, or the address listed not ready is
   * dropped from the count or drawn amber, a fault nobody could confirm.
   */
  it("draws an Endpoints peek whose pods were not read without a fault, and lists its address not ready", async () => {
    connected();
    const service = objRef("Service", "frontend", "storefront");
    vi.mocked(commands.getEndpoints).mockResolvedValue({
      ...buildEndpointsInfo(),
      subsets: [
        {
          addresses: [],
          notReadyAddresses: [
            {
              ip: "10.42.1.99",
              hostname: null,
              nodeName: "k3d-rubick-live-agent-0",
              targetRef: {
                kind: "Pod",
                name: "frontend-76bccd5b44-499fh",
                namespace: "storefront",
              },
            },
          ],
          ports: [{ name: null, port: 8080, protocol: "TCP" }],
        },
      ],
    });
    vi.mocked(commands.getResourceConnections).mockResolvedValue({
      ...buildConnections(),
      published: [
        {
          service,
          source: "slices",
          slices: 1,
          ready: 0,
          draining: 0,
          notReady: 1,
          unrouted: 0,
          unroutedReady: 0,
          ports: [],
          endpoints: [],
          whole: true,
          unpublished: [],
          stop: {
            reason: "noneReady",
            service,
            selector: "app=frontend",
            pods: 1,
            why: "podsUnread",
            cause: null,
          },
        },
      ],
    });
    await wrap("/c/prod/events?peek=endpoints/storefront/frontend");

    expect(await screen.findAllByText("none ready")).toHaveLength(2);
    expect(screen.queryByText("Unavailable")).toBeNull();
    expect(screen.queryByText("Nothing is backing this service")).toBeNull();
    expect(
      screen.getByRole("link", { name: /frontend-76bccd5b44-499fh/ })
    ).toBeInTheDocument();
    expect(screen.getByText("not ready")).not.toHaveClass("text-warn");
    expect(
      screen.getAllByRole("img", { name: "pods not read" }).length
    ).toBeGreaterThan(0);
  });

  it("names the Service an Endpoints publishes for, above it", async () => {
    await wrap("/c/prod/events?peek=endpoints/storefront/frontend");

    const service = await screen.findByRole("link", {
      name: "Service frontend",
    });
    const self = screen.getByText(/this Endpoints/);
    expectAbove(service, self);
    expect(
      screen.getByText(/the Service these endpoints publish/)
    ).toBeInTheDocument();
  });

  it("stays silent for a pod nothing routes", async () => {
    await wrap(POD_PEEK);
    await screen.findByText("CrashLoopBackOff");
    expect(screen.queryByText("Traffic path")).toBeNull();
  });
});

describe("restarting a managed workload from the peek on critical infrastructure", () => {
  const PROD = "prod-eu-1";

  beforeEach(() => {
    mockCluster();
    useClusterIdentityStore.setState({ marks: {} });
    useClusterStore.setState({ currentContext: PROD, isConnected: true });
    useClusterIdentityStore.getState().setCritical(PROD, true);
  });

  afterEach(() => {
    useClusterIdentityStore.setState({ marks: {} });
    useClusterStore.setState({ currentContext: null, isConnected: false });
  });

  /**
   * A managed restart is reversible and fires on one click everywhere else,
   * which is exactly why it was the last change on the marked cluster that
   * still had no gate. Here it takes the cluster's name like the rest.
   */
  it("holds the restart until the cluster's name is typed", async () => {
    vi.mocked(commands.getPod).mockResolvedValue(RUNNING_POD);
    await wrap(RUNNING_PEEK);
    await screen.findByText("Running");

    await openMore();
    await userEvent.click(screen.getByRole("menuitem", { name: /Restart/ }));

    // Not fired on the click: the peek's one-click restart is what the gate closes.
    expect(commands.restartPod).not.toHaveBeenCalled();

    const confirm = await screen.findByRole("alertdialog");
    expect(within(confirm).getByRole("alert")).toHaveTextContent(PROD);
    const button = within(confirm).getByRole("button", { name: /^Restart$/ });
    expect(button).toBeDisabled();

    await userEvent.type(within(confirm).getByRole("textbox"), PROD);
    expect(button).toBeEnabled();

    await userEvent.click(button);
    await waitFor(() =>
      expect(commands.restartPod).toHaveBeenCalledWith(
        "log-demo-1",
        "k8s-gui-test",
        RUNNING_POD.uid
      )
    );
  });
});

/**
 * The half of "carry the tab along" that the `logs` case cannot see: both
 * sides spell `logs` the same, so a test on a Pod passes whatever the
 * mapping does. The peek has one `children` tab for a workload's pods and a
 * CronJob's jobs, and each page names that tab after the kind it lists — so
 * `?tab=children` matched nothing, the page opened on Overview, and the
 * address kept a parameter the scope tab then recorded as its route.
 */
describe("the peek tab as the detail page spells it", () => {
  it("names a workload's children after the kind that page lists", () => {
    expect(pageTab("children", "Deployment")).toBe("pods");
    expect(pageTab("children", "StatefulSet")).toBe("pods");
    expect(pageTab("children", "CronJob")).toBe("jobs");
  });

  it("passes through the tabs both sides spell alike", () => {
    for (const tab of ["logs", "containers", "connections", "yaml", "data"])
      expect(pageTab(tab, "Pod")).toBe(tab);
  });

  /** Overview is where a page opens anyway; saying so in the URL is noise. */
  it("says nothing for the tab a page opens on", () => {
    expect(pageTab("overview", "Pod")).toBeNull();
  });
});

describe("a peek block whose read was refused", () => {
  const FORBIDDEN = "forbidden: cannot list resource";

  beforeEach(mockCluster);
  afterEach(() => {
    useClusterStore.setState({ currentContext: null, isConnected: false });
  });

  /** A refused neighbourhood read was the same silence as a pod nothing routes. */
  it("says so where nothing routes a pod only because nobody could look", async () => {
    connected();
    vi.mocked(commands.getResourceConnections).mockRejectedValue(
      new Error(FORBIDDEN)
    );
    await wrap(POD_PEEK);

    expect(await screen.findByText("Traffic path")).toBeInTheDocument();
    expect(
      screen.getByText("Could not read what connects to this.")
    ).toBeInTheDocument();
    expect(screen.getByText(new RegExp(FORBIDDEN))).toBeInTheDocument();
  });

  /** "reading…" forever beside a refused list, and "none" beside a read one. */
  it("tells a refused count in a namespace from an empty one", async () => {
    vi.mocked(commands.listPods).mockRejectedValue(new Error(FORBIDDEN));
    vi.mocked(commands.listDeployments).mockResolvedValue([]);
    vi.mocked(commands.listServices).mockResolvedValue([]);
    await wrap("/c/prod/events?peek=namespaces/kube-system");

    expect(await screen.findByText(FORBIDDEN)).toBeInTheDocument();
    expect(screen.getByText("could not read")).toBeInTheDocument();
    expect(screen.getAllByText("none")).toHaveLength(2);
  });

  /** An empty list is "no policy names this Service"; a refused one is not. */
  it("does not drop the policies block when the policies were refused", async () => {
    useClusterStore.setState({ currentContext: "kind", isConnected: true });
    vi.mocked(commands.detectGatewayApi).mockResolvedValue({
      kinds: [{ kind: "BackendTLSPolicy" }],
    } as unknown as Awaited<ReturnType<typeof commands.detectGatewayApi>>);
    vi.mocked(commands.listBackendTlsPolicies).mockRejectedValue(
      new Error(FORBIDDEN)
    );
    await wrap("/c/prod/events?peek=services/storefront/frontend");

    expect(
      await screen.findByText(/Could not read BackendTLSPolicies/)
    ).toBeInTheDocument();
  });

  /**
   * A vendor that did not answer "which of your routes reach this" left the
   * Service drawn as the top of the chain, the same as nothing routing it.
   */
  it("says the integrations could not be asked, rather than that nothing routes it", async () => {
    servicesRoutesSpy.mockReturnValue({
      available: true,
      routes: new Map(),
      isPending: false,
      error: new Error("ingressroutes.traefik.io is forbidden"),
    });
    await wrap("/c/prod/events?peek=services/storefront/frontend");

    expect(
      await screen.findByText(/Could not ask the integrations/)
    ).toBeInTheDocument();
    expect(
      screen.getByText(/ingressroutes.traefik.io is forbidden/)
    ).toBeInTheDocument();
  });
});

/**
 * Open full page on an EndpointSlice, Endpoints or Lease peek landed on the
 * Service or Node it belongs to. The reader asked for the object itself.
 */
describe("PeekPanel on an object that belongs to a parent", () => {
  beforeEach(mockCluster);

  const openFullPage = async () =>
    userEvent.click(
      await screen.findByRole("button", { name: /Open full page/ })
    );

  it("opens an EndpointSlice on its own page, not its Service's", async () => {
    await wrap(
      "/c/prod/events?peek=endpointslices.discovery.k8s.io/EndpointSlice/kube-system/kube-dns-f2mvh"
    );
    await openFullPage();
    await waitFor(() =>
      expect(location()).toBe(
        "/c/prod/endpointslices.discovery.k8s.io/kube-system/kube-dns-f2mvh?view=own"
      )
    );
  });

  it("opens Endpoints on their own page", async () => {
    await wrap("/c/prod/events?peek=endpoints/kube-system/kube-dns");
    await openFullPage();
    await waitFor(() =>
      expect(location()).toBe("/c/prod/endpoints/kube-system/kube-dns?view=own")
    );
  });

  /** Its title is the same object, so a new tab from it is the same page. */
  it("points its title at the object's own page", async () => {
    await wrap("/c/prod/events?peek=endpoints/kube-system/kube-dns");
    expect(
      await screen.findByRole("link", { name: "Endpoints kube-dns" })
    ).toHaveAttribute(
      "href",
      "/c/prod/endpoints/kube-system/kube-dns?view=own"
    );
  });
});

describe("PeekPanel on a pod being set up inside its wait", () => {
  beforeEach(() => {
    mockCluster();
    vi.mocked(commands.listNodes).mockResolvedValue([
      {
        name: "k3d-agent-0",
        status: {
          conditions: [
            {
              type: "Ready",
              status: "True",
              reason: "KubeletReady",
              message: null,
              lastTransitionTime: "2026-08-31T00:00:00Z",
            },
          ],
        },
      },
    ] as unknown as Awaited<ReturnType<typeof commands.listNodes>>);
  });

  const settingUp = buildPod({
    name: "ledger-0",
    status: {
      phase: "Pending",
      display: "ContainerCreating",
      exitUnreported: false,
      ready: false,
      conditions: [],
      message: null,
      reason: null,
      cause: {
        says: "creating",
        uid: "pod-uid",
        since: null,
        sandbox: false,
        kubelet: { says: "notRead" },
      },
    },
    start: {
      state: "starting",
      until: new Date(Date.now() + 300_000).toISOString(),
    },
    restartCount: 0,
    containers: [
      {
        name: "db",
        image: "busybox:1.36",
        ready: false,
        started: false,
        phase: "app",
        state: { type: "waiting", reason: "ContainerCreating", message: null },
        lastTerminated: null,
        restartCount: 0,
        ports: [],
        env: [],
        resources: { requests: {}, limits: {} },
        envFrom: [],
      },
    ],
  } as Partial<PodInfo>);
  const said =
    'MountVolume.SetUp failed for volume "tls" : secret "ledger-tls" not found';

  /**
   * The page led with "Secret ledger-tls does not exist" in red while the
   * badge beside it still said blue, coming. Fails if the peek's badge stays
   * blue once the kubelet's warnings are read, or turns before they say so.
   */
  it("paints its badge amber once its kubelet's warnings say it is not coming", async () => {
    vi.mocked(commands.getPod).mockResolvedValue(settingUp);
    vi.mocked(commands.getPodSetupWarnings).mockResolvedValue([
      {
        reason: "FailedMount",
        said,
        count: 4,
        at: null,
        fault: {
          says: "missing",
          volume: "tls",
          kind: "Secret",
          name: "ledger-tls",
        },
      },
    ]);
    await wrap("/c/prod/events?peek=pods/k8s-gui-test/ledger-0");
    await screen.findByText(/Secret ledger-tls does not exist/);
    expect(screen.getByText("ContainerCreating").className).toContain(
      "text-warn"
    );
  });

  it("keeps it blue while the kubelet has no word against it", async () => {
    vi.mocked(commands.getPod).mockResolvedValue(settingUp);
    vi.mocked(commands.getPodSetupWarnings).mockResolvedValue([]);
    await wrap("/c/prod/events?peek=pods/k8s-gui-test/ledger-0");
    await screen.findByText("ContainerCreating");
    await waitFor(() =>
      expect(commands.getPodSetupWarnings).toHaveBeenCalledWith(
        "k8s-gui-test",
        "pod-uid"
      )
    );
    expect(screen.getByText("ContainerCreating").className).toContain(
      "text-info"
    );
  });
});

describe("a governed workload's peek beside its list", () => {
  beforeEach(mockCluster);
  afterEach(() => {
    shell.items = [];
    shell.live.clear();
  });

  const CART = {
    name: "cart",
    namespace: "shop",
    replicas: { desired: 3, ready: 3, updated: 3, available: 3 },
    rollout: { state: "ready" },
    rolloutPlan: { strategy: "rolling", replicas: 3, surge: 1, unavailable: 1 },
    containers: [],
    initContainers: [],
    ownerReferences: [],
    createdAt: null,
  };
  const hpa = (type: string, status: string, reason: string) => {
    const facts = {
      kind: "autoscaler",
      uid: "hpa-uid",
      minReplicas: 1,
      maxReplicas: 3,
      currentReplicas: 3,
      desiredReplicas: 3,
      metrics: [],
      conditions: [
        { type, status, reason, message: null, lastTransitionTime: null },
      ],
      lastScaleTime: null,
    };
    const ref = (kind: string) => ({
      kind,
      name: "cart",
      namespace: "shop",
      existence: "present",
      facts: kind === "Deployment" ? null : facts,
    });
    return {
      object: ref("HorizontalPodAutoscaler"),
      facts,
      target: ref("Deployment"),
    };
  };
  const CEILING = {
    key: "hpa/shop/cart",
    tone: "warn",
    kind: "HorizontalPodAutoscaler",
    name: "cart",
    namespace: "shop",
    reason: "TooManyReplicas",
    detail: null,
    since: null,
    restarts: null,
    foldedPods: null,
    replaced: false,
    opens: { kind: "Deployment", name: "cart", namespace: "shop" },
    autoscaler: hpa("ScalingLimited", "True", "TooManyReplicas"),
  };
  const UNREACHED = {
    ...CEILING,
    key: "hpa/shop/cart/scale",
    tone: "err",
    reason: "FailedGetScale",
    detail: {
      says: "said",
      text: "the HPA controller was unable to get the target's current scale",
    },
    autoscaler: hpa("AbleToScale", "False", "FailedGetScale"),
  };
  const LIST_KEY = ["deployments", "all"];
  const open = (listedAt: number) => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: Infinity } },
    });
    client.setQueryData(
      LIST_KEY,
      { rows: [CART], unread: [] },
      { updatedAt: listedAt }
    );
    return renderWithRouter(<PeekPanel />, {
      client,
      at: "/c/prod/events?peek=deployments/shop/cart",
      route: "/c/$cluster/$",
    });
  };

  /**
   * Under its own failed read the peek said a green
   * "Ready" beside a row saying "1 problem", and its freshness chip went
   * away. Fails if the held row's chip drops the list's problem, or the chip
   * stops saying the read fails and how old the answer on screen is.
   */
  it("keeps the row's problem and says the read fails, dated by the list's answer", async () => {
    connected();
    vi.mocked(commands.getDeployment).mockRejectedValue(
      new Error("500 from get")
    );
    vi.mocked(commands.getResourceConnections).mockRejectedValue(
      new Error("500 from get")
    );
    shell.items = [CEILING];
    await open(Date.now() - 30_000);

    await waitFor(() =>
      expect(document.querySelector('[data-problem="warn"]')).not.toBeNull()
    );
    const chip = document.querySelector('[data-problem="warn"]');
    // The lone "1" is the mark a narrow cell shows instead, hidden here by CSS.
    expect(chip).toHaveTextContent(/^1 problem1·Ready$/);
    expect(chip).toHaveAttribute("title", "TooManyReplicas");
    expect(screen.getByText("read failing")).toBeVisible();
    expect(screen.getByText(/^last answer (29|30|31)s ago$/)).toBeVisible();
  });

  /**
   * A Deployment read Ready while both its pods failed their
   * liveness probe and its row said so. Fails if the peek's chip does not
   * count its pods' problems as the row does, or its body does not name them.
   */
  it("counts and names its pods' problems as its row does", async () => {
    connected();
    vi.mocked(commands.getDeployment).mockResolvedValue(CART as never);
    vi.mocked(commands.getResourceConnections).mockRejectedValue(
      new Error("500 from get")
    );
    shell.items = [
      {
        ...CEILING,
        key: "pod/shop/cart-1",
        kind: "Pod",
        name: "cart-1",
        reason: "liveness",
        workload: { kind: "Deployment", name: "cart" },
        opens: { kind: "Pod", name: "cart-1", namespace: "shop" },
      },
    ];
    await open(Date.now());
    await waitFor(() =>
      expect(document.querySelector('[data-problem="warn"]')).not.toBeNull()
    );
    expect(await screen.findByTestId("pods-trouble")).toHaveTextContent(
      "cart-1"
    );
  });

  /**
   * Under its own failed read the peek kept "1 problem" and
   * dropped the finding line the healthy peek leads with. Fails if the body
   * says nothing of the row's finding once its own read of what governs it
   * fails.
   */
  it("says the row's finding in the body when its own read of what governs it fails", async () => {
    connected();
    vi.mocked(commands.getDeployment).mockRejectedValue(
      new Error("500 from get")
    );
    vi.mocked(commands.getResourceConnections).mockRejectedValue(
      new Error("500 from get")
    );
    shell.items = [CEILING];
    await open(Date.now() - 30_000);
    expect(
      await within(await screen.findByTestId("workload-diagnosis")).findByText(
        "cart wants more replicas than 3, which is its ceiling"
      )
    ).toBeVisible();
  });

  /**
   * Under a 500 the peek said "1 problem" with no cause for
   * half a minute, then the raw "FailedGetScale" in red, where the healthy
   * peek says "api cannot reach what it scales". Fails if the row's finding
   * waits for the peek's own read of what governs it, or is worded by
   * another composer than the page's.
   */
  it("says the row's finding in the page's words while its own read of what governs it is still on its way", async () => {
    connected();
    vi.mocked(commands.getDeployment).mockResolvedValue(CART as never);
    vi.mocked(commands.getResourceConnections).mockReturnValue(
      new Promise(() => {})
    );
    shell.items = [UNREACHED];
    await open(Date.now());
    const diagnosis = await screen.findByTestId("workload-diagnosis");
    expect(
      await within(diagnosis).findByText("cart cannot reach what it scales")
    ).toHaveClass("text-err");
    expect(within(diagnosis).queryByText("FailedGetScale")).toBeNull();
  });

  /**
   * A peek opened during a failure drew an unlabelled skeleton
   * for 14 s while the list beside it held the row. Fails if the peek waits
   * on its own read to draw what the list holds, or does not say that it is
   * still reading and, without a live watch, how old the row is.
   */
  it("draws the list's row at once while its own read is on its way, and says it is reading", async () => {
    connected();
    vi.mocked(commands.getDeployment).mockReturnValue(new Promise(() => {}));
    vi.mocked(commands.getResourceConnections).mockReturnValue(
      new Promise(() => {})
    );
    shell.items = [UNREACHED];
    await open(Date.now() - 30_000);
    expect(
      await screen.findByText("cart cannot reach what it scales")
    ).toBeVisible();
    expect(screen.queryByTestId("peek-skeleton")).toBeNull();
    expect(document.querySelector('[data-problem="err"]')).not.toBeNull();
    expect(
      screen
        .getByText(/^reading · last answer \d+s ago$/)
        .closest("[role=status]")
    ).not.toBeNull();
    expect(screen.queryByText("live")).toBeNull();
    cleanup();

    shell.live.add(JSON.stringify(LIST_KEY));
    await open(Date.now());
    expect(await screen.findByText(/^reading$/)).toBeVisible();
  });

  /**
   * The list said "live" and the peek of its row "polling",
   * though the list's watch reads the peek again at every change it sees.
   * Fails if the peek ignores that watch, or claims it when none is live.
   */
  it("says live while a live list watch holds the object, polling otherwise", async () => {
    connected();
    vi.mocked(commands.getDeployment).mockResolvedValue(CART as never);
    await open(Date.now());
    expect(await screen.findByText("polling")).toBeVisible();
    cleanup();

    shell.live.add(JSON.stringify(LIST_KEY));
    await open(Date.now());
    expect(await screen.findByText("live")).toBeVisible();
    expect(screen.queryByText("polling")).toBeNull();
  });
});

describe("a pod's peek beside the Pods list", () => {
  beforeEach(mockCluster);
  afterEach(() => {
    shell.items = [];
    shell.live.clear();
  });

  const NAME = "crash-demo-56588f6b8c-8bj9v";
  const RUNNING = buildPod({
    status: {
      ...buildPod().status,
      phase: "Running",
      display: "Running",
      ready: true,
    },
    containers: [
      {
        ...buildPod().containers[0],
        name: "repo-server",
        ready: true,
        restartCount: 1,
      },
    ],
    restartCount: 1,
  });
  const SAID =
    'Liveness probe failed: Get "http://10.10.3.52:8084/healthz": context deadline exceeded (Client.Timeout exceeded while awaiting headers)';
  const PROBE = {
    key: `pod/k8s-gui-test/${NAME}`,
    tone: "warn",
    kind: "Pod",
    name: NAME,
    namespace: "k8s-gui-test",
    reason: "liveness",
    detail: {
      says: "probe",
      failure: {
        container: "repo-server",
        probe: "liveness",
        restarts: 1,
        said: SAID,
        since: null,
      },
    },
    since: null,
    restarts: 1,
    foldedPods: null,
    replaced: false,
    opens: { kind: "Pod", name: NAME, namespace: "k8s-gui-test" },
  };
  const ROWS_KEY = ["pod-rows", "k8s-gui-test"];
  const open = () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: Infinity } },
    });
    client.setQueryData(ROWS_KEY, {
      rows: [{ name: NAME, namespace: "k8s-gui-test" }],
      unread: [],
    });
    return renderWithRouter(<PeekPanel />, {
      client,
      at: POD_PEEK,
      route: "/c/$cluster/$",
    });
  };

  /**
   * The Pods row said "1 problem · Running" and the pod's
   * page led with its failing liveness probe, while the peek said a plain
   * green Running. Fails if the peek's chip does not carry the row's
   * problem, or its Overview does not lead with the page's sentence.
   */
  it("carries the row's problem and leads with the page's cause sentence", async () => {
    connected();
    vi.mocked(commands.getPod).mockResolvedValue(RUNNING);
    shell.items = [PROBE];
    await open();

    await waitFor(() =>
      expect(document.querySelector('[data-problem="warn"]')).not.toBeNull()
    );
    const chip = document.querySelector('[data-problem="warn"]');
    expect(chip).toHaveTextContent(/1 problem/);
    expect(chip).toHaveTextContent(/Running$/);
    expect(
      await screen.findByText("repo-server fails its liveness probe")
    ).toBeVisible();
    expect(screen.getByTestId("listed-findings")).toHaveTextContent(
      "(Client.Timeout exceeded while awaiting headers). Most likely why it restarts:"
    );
  });

  /**
   * The Pods list said "live" and the peek of its row
   * "polled less often", though the Pods list's watch reads the pod again at
   * every change. Fails if the peek looks for the Pods list anywhere but
   * where the Pods page keeps its rows.
   */
  it("says live while the Pods list's watch holds the pod", async () => {
    connected();
    vi.mocked(commands.getPod).mockResolvedValue(RUNNING);
    shell.live.add(JSON.stringify(ROWS_KEY));
    await open();
    expect(await screen.findByText("live")).toBeVisible();
  });

  /**
   * Under a pods 403 the peek said green "live" beside the list's "refused".
   * Fails if a peek whose list is refused, and whose own read has not
   * answered since, says anything but refused, or still claims live once
   * its own read has answered after the refusal.
   */
  it("says refused while the list it was opened from is refused, and never live", async () => {
    connected();
    vi.mocked(commands.getPod).mockResolvedValue(RUNNING);
    shell.live.add(JSON.stringify(ROWS_KEY));
    const { client } = await open();
    expect(await screen.findByText("live")).toBeVisible();

    const rows = client.getQueryCache().find({ queryKey: ROWS_KEY })!;
    const refused = Object.assign(new Error("pods is forbidden: RBAC"), {
      code: "PERMISSION_DENIED",
    });
    act(() =>
      rows.setState({
        status: "error",
        error: refused,
        errorUpdatedAt: Date.now() + 60_000,
      })
    );
    expect(await screen.findByText("refused")).toBeVisible();
    expect(screen.queryByText("live")).toBeNull();

    act(() => rows.setState({ errorUpdatedAt: 1 }));
    await waitFor(() => expect(screen.queryByText("refused")).toBeNull());
    expect(screen.queryByText("live")).toBeNull();
  });
});

describe("the peek of a custom resource that runs pods", () => {
  beforeEach(mockCluster);
  afterEach(() => {
    shell.items = [];
  });

  const ROLLOUT_PEEK =
    "/c/prod/events?peek=rollouts.argoproj.io/Rollout/realtime-gateway/node";
  const rollout = (): CustomResourceDetailInfo => ({
    ...buildApplication(),
    name: "node",
    namespace: "realtime-gateway",
    apiVersion: "argoproj.io/v1alpha1",
    kind: "Rollout",
    spec: { replicas: 3 },
    status: {
      phase: "Healthy",
      conditions: [
        {
          type: "Paused",
          status: "False",
          reason: "RolloutPaused",
          message: "Rollout is paused",
        },
      ],
    },
  });
  const PROBE = {
    key: "Pod/realtime-gateway/node-5c8f7b9d4b-q7w2r/readiness",
    tone: "warn",
    kind: "Pod",
    name: "node-5c8f7b9d4b-q7w2r",
    namespace: "realtime-gateway",
    reason: "readiness",
    detail: null,
    since: null,
    restarts: null,
    foldedPods: null,
    replaced: false,
    workload: { kind: "Rollout", name: "node" },
    opens: {
      kind: "Pod",
      name: "node-5c8f7b9d4b-q7w2r",
      namespace: "realtime-gateway",
    },
  };

  /**
   * Rollout/node peeked "Healthy Rollout" while its pod failed
   * its readiness probe on the Pods row, the pod's page, the Overview and
   * the status bar. Fails if the chip of an owner that is a custom resource
   * does not count its pods' rows, or its body does not name them.
   */
  it("counts and names its pods' problems as a Deployment's peek does", async () => {
    connected();
    vi.mocked(commands.getCustomResource).mockResolvedValue(rollout());
    shell.items = [PROBE];
    await wrap(ROLLOUT_PEEK);

    await waitFor(() =>
      expect(document.querySelector('[data-problem="warn"]')).not.toBeNull()
    );
    expect(document.querySelector('[data-problem="warn"]')).toHaveTextContent(
      /1 problem.*Healthy/
    );
    expect(await screen.findByTestId("pods-trouble")).toHaveTextContent(
      "node-5c8f7b9d4b-q7w2r"
    );
  });

  /**
   * "conditions.Paused False (RolloutPaused): Rollout is
   * paused" in red, the healthy value drawn as an error in words that deny
   * it. Fails if the row is coloured as trouble or speaks the paused words.
   */
  it("draws a resumed rollout's Paused=False as healthy, without the paused words", async () => {
    connected();
    vi.mocked(commands.getCustomResource).mockResolvedValue(rollout());
    await wrap(ROLLOUT_PEEK);

    const row = (await screen.findByText(/^conditions\.Paused$/)).closest(
      "div"
    ) as HTMLElement;
    const value = row.querySelector("dd") as HTMLElement;
    expect(value).toHaveTextContent(/^False$/);
    expect(value.className).toContain("text-ok");
  });
});
