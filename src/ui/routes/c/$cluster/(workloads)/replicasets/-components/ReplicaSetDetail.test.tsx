import { describe, it, expect, vi } from "vite-plus/test";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import type { ReplicaSetInfo } from "@/generated/types";

vi.mock("@/hooks", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks")>()),
  useResourceDetail: vi.fn(),
}));

vi.mock("@/lib/commands", () => ({
  commands: {
    getReplicaset: vi.fn(),
    forgetDiscovery: async () => undefined,
    getReplicasetPods: vi.fn(async () => []),
    getDeploymentReplicasets: vi.fn(async () => []),
    listPods: vi.fn(async () => []),
    listEvents: vi.fn(async () => []),
    detectInClusterExtensions: vi.fn(async () => []),
    getPrometheusConnection: vi.fn(async () => null),
    getLokiConnection: vi.fn(async () => null),
    getPodSetupWarnings: vi.fn(async () => []),
  },
}));

const shell = vi.hoisted(() => ({ items: [] as unknown[] }));
vi.mock("@/hooks/useAttention", () => ({
  useAttention: () => ({
    items: shell.items,
    total: shell.items.length,
    checks: [],
    complete: true,
    worst: null,
    byNamespace: new Map(),
    unconfirmed: [],
  }),
}));

import { useResourceDetail } from "@/hooks";
import { commands } from "@/lib/commands";
import { renderWithRouter } from "@/test/render";
import { ReplicaSetDetail } from "./ReplicaSetDetail";
import { verifiedOwnerReferences } from "./replica-set-scaling";

const SAID =
  'pods "web-6d67bcbdbc-bl2gn" is forbidden: exceeded quota: two-pods, requested: pods=1, used: pods=2, limited: pods=2';

function buildReplicaSet(
  overrides: Partial<ReplicaSetInfo> = {}
): ReplicaSetInfo {
  return {
    name: "web-6d67bcbdbc",
    namespace: "shop",
    uid: "rs-uid",
    replicas: { desired: 4, current: 2, ready: 2, available: 2 },
    revision: "1",
    currentRevision: "1",
    containers: [],
    initContainers: [],
    serviceAccountName: null,
    labels: {},
    annotations: {},
    templateAnnotations: {},
    template: null,
    conditions: [],
    podsRefused: null,
    ownerReferences: [],
    createdAt: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

function mockDetail(replicaSet: ReplicaSetInfo, activeTab = "overview") {
  vi.mocked(useResourceDetail).mockReturnValue({
    name: replicaSet.name,
    namespace: replicaSet.namespace,
    resource: replicaSet,
    isLoading: false,
    error: null,
    yaml: "kind: ReplicaSet\n",
    copyYaml: vi.fn(),
    activeTab,
    setActiveTab: vi.fn(),
    goBack: vi.fn(),
    refetch: vi.fn(),
  } as unknown as ReturnType<typeof useResourceDetail>);
}

const renderPage = () =>
  renderWithRouter(<ReplicaSetDetail />, {
    at: "/c/prod/replicasets/shop/web-6d67bcbdbc",
    route: "/c/$cluster/replicasets/$namespace/$name",
  });

describe("ReplicaSetDetail", () => {
  /**
   * The refusal happens to the ReplicaSet, and its Deployment's page said it
   * while the ReplicaSet's own page said nothing. Fails if the page does not
   * lead with who refused its pods, or the missing pods are not counted.
   */
  it("leads with the quota that refuses its pods", async () => {
    mockDetail(buildReplicaSet({ podsRefused: SAID }));
    await renderPage();
    expect(await screen.findByTestId("refused-line")).toHaveTextContent(
      "The API server refuses to create its pods. The ResourceQuota ResourceQuota two-pods has no room left in this namespace for another pod:"
    );
    expect(screen.getByText("2 not created")).toBeInTheDocument();
  });

  /** A revision with every replica up has nothing to explain. */
  it("says no cause while every replica it wants is up", async () => {
    mockDetail(
      buildReplicaSet({
        replicas: { desired: 2, current: 2, ready: 2, available: 2 },
        podsRefused: SAID,
      })
    );
    await renderPage();
    await waitFor(() =>
      expect(screen.getByText("2 ready")).toBeInTheDocument()
    );
    expect(screen.queryByTestId("refused-line")).toBeNull();
  });

  /**
   * The reader may get the ReplicaSet and is refused its pods: the Pods tab
   * of a revision running three said "This revision has no pods right now"
   * under a mark saying they could not be read. Fails if a pod list that
   * did not answer reads as a revision with no pods.
   */
  /**
   * RS api-794978b95b drew a green "current revision" over its one failing
   * pod, where its Deployment's header said "1 problem". Fails if a
   * revision does not carry the problems of the pods it runs.
   */
  it("carries the problems of the pods it runs in its header", async () => {
    const pod = {
      name: "web-6d67bcbdbc-x7k2p",
      namespace: "shop",
      uid: "pod-uid",
      status: {
        phase: "Pending",
        display: "Init:CrashLoopBackOff",
        ready: false,
        conditions: [],
        message: null,
        reason: null,
      },
      nodeName: null,
      podIp: null,
      hostIp: null,
      containers: [
        {
          name: "api",
          image: "api:1",
          ready: false,
          state: { running: null, waiting: null, terminated: null },
          lastTerminated: null,
          restartCount: 0,
          ports: [],
          env: [],
          envFrom: [],
        },
      ],
      labels: {},
      annotations: {},
      createdAt: "2026-01-01T00:00:00Z",
      restartCount: 74,
      lastRestartAt: null,
      ownerReferences: [],
      start: { state: "failing" },
    };
    vi.mocked(commands.getReplicasetPods).mockResolvedValue([pod] as never);
    shell.items = [
      {
        key: "pod/shop/web-6d67bcbdbc-x7k2p",
        tone: "err",
        kind: "Pod",
        name: pod.name,
        namespace: "shop",
        reason: "Init:CrashLoopBackOff",
        detail: null,
        since: null,
        restarts: 74,
        foldedPods: null,
        replaced: false,
        opens: { kind: "Pod", name: pod.name, namespace: "shop" },
      },
    ];
    try {
      mockDetail(
        buildReplicaSet({
          replicas: { desired: 1, current: 1, ready: 0, available: 0 },
        })
      );
      await renderPage();
      await waitFor(() =>
        expect(document.querySelector('[data-problem="err"]')).not.toBeNull()
      );
      expect(document.querySelector('[data-problem="err"]')).toHaveTextContent(
        /1 problem/
      );
    } finally {
      shell.items = [];
      vi.mocked(commands.getReplicasetPods).mockResolvedValue([]);
    }
  });

  it("says its pods could not be listed, not that the revision has none", async () => {
    vi.mocked(commands.getReplicasetPods).mockRejectedValue({
      code: "PERMISSION_DENIED",
      message: "pods is forbidden",
    });
    mockDetail(
      buildReplicaSet({
        replicas: { desired: 3, current: 3, ready: 3, available: 3 },
      }),
      "pods"
    );
    await renderPage();
    expect(
      await screen.findByText("You do not have permission to list these")
    ).toBeVisible();
    expect(screen.queryByText(/has no pods/)).toBeNull();
  });
});

const owner = {
  kind: "Deployment",
  name: "web",
  uid: "deploy-old",
  controller: true,
  api_version: "apps/v1",
};

/** A pending or failed owner verification must not make a ReplicaSet inherit a scaler. */
it("keeps owner-based scaling unknown until the owner UID is verified", () => {
  expect(
    verifiedOwnerReferences([owner], owner, null, undefined)
  ).toBeUndefined();
  expect(
    verifiedOwnerReferences([owner], owner, { label: "unread" }, [])
  ).toBeUndefined();
  expect(verifiedOwnerReferences([owner], owner, null, [])).toEqual([owner]);
});

/** A same-name Deployment's retired ReplicaSets are not siblings of this revision. */
it("rejects a foreign sibling list and only credits a matching owner on retry", async () => {
  mockDetail(buildReplicaSet({ ownerReferences: [owner] }));
  const child = buildReplicaSet({
    name: "web-old",
    uid: "retired-rs",
    replicas: { current: 0, ready: 0, available: 0, desired: 0 },
  });
  const list = vi.mocked(commands.getDeploymentReplicasets);
  list.mockResolvedValue([
    { ...child, ownerReferences: [{ ...owner, uid: "other" }] },
  ]);
  await renderPage();
  expect(await screen.findByText(/This object was replaced/)).toBeVisible();
  expect(screen.queryByText(/other revision.*scaled to zero/i)).toBeNull();
  expect(list).toHaveBeenCalledWith("web", "shop", "deploy-old");
  list.mockResolvedValue([{ ...child, ownerReferences: [owner] }]);
  fireEvent.click(screen.getByRole("button", { name: "Try the read again" }));
  expect(
    await screen.findByText(/other revision.*scaled to zero/i)
  ).toBeVisible();
});

/** A failed owner lookup is neither a current-revision verdict nor an empty history. */
it.each([
  ["NOT_FOUND", "gone"],
  ["PERMISSION_DENIED", "not read"],
])(
  "reports %s for a Deployment instead of claiming an empty set of siblings",
  async (code, word) => {
    mockDetail(buildReplicaSet({ ownerReferences: [owner] }));
    vi.mocked(commands.getDeploymentReplicasets).mockRejectedValue(
      Object.assign(new Error("revision request rejected"), { code })
    );
    await renderPage();
    expect(
      await screen.findByText(new RegExp("Deployment web .*" + word))
    ).toBeVisible();
    expect(screen.queryByText("current revision")).toBeNull();
  }
);

/** An unread controller revision does not establish why its ReplicaSet has no Pods. */
it.each(["overview", "pods", "logs"])(
  "keeps an unknown owner revision neutral in %s",
  async (tab) => {
    vi.mocked(commands.getReplicasetPods).mockResolvedValue([]);
    vi.mocked(commands.getDeploymentReplicasets).mockRejectedValue(
      Object.assign(new Error("history refused"), { code: "PERMISSION_DENIED" })
    );
    mockDetail(
      buildReplicaSet({
        ownerReferences: [owner],
        revision: "1",
        currentRevision: "2",
        replicas: { desired: 0, current: 0, ready: 0, available: 0 },
      }),
      tab
    );
    await renderPage();
    expect(
      await screen.findByText("This revision has no pods right now")
    ).toBeVisible();
    expect(screen.queryByText(/Deployment is scaled to zero/)).toBeNull();
  }
);

/** A known rollout still explains why the old revision is at zero. */
it("keeps the explanation for a confirmed superseded revision", async () => {
  vi.mocked(commands.getDeploymentReplicasets).mockResolvedValue([]);
  mockDetail(
    buildReplicaSet({
      ownerReferences: [owner],
      revision: "1",
      currentRevision: "2",
      replicas: { desired: 0, current: 0, ready: 0, available: 0 },
    })
  );
  await renderPage();
  expect(await screen.findByText(/Superseded by revision 2/)).toBeVisible();
});
