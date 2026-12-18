/**
 * The overview needs a cluster-wide read, and an RBAC-scoped user does not
 * have it. That refusal must read as a refusal — no permission, pick your
 * namespaces — and never as the raw "Could not read cluster state" fault with
 * a retry that will be refused the same way. Deleting the `isRefusal` branch
 * puts the reported screenshot (a Tauri error dump on Overview) back.
 */

import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { act, cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";

vi.mock("@/lib/commands", () => ({
  commands: {
    getClusterOverview: vi.fn(),
    getClusterInfo: vi.fn(async () => null),
    checkListAccess: vi.fn(async () => []),
  },
}));

import {
  ScreenShareProvider,
  useScreenCaveats,
  useScreenSections,
} from "@/components/share/screen-share";
import { commands } from "@/lib/commands";
import { SCOPE_PICKER_OPEN } from "@/lib/read-deadline";
import { queryKeys } from "@/lib/query-keys";
import type { ClusterOverview as ClusterOverviewData } from "@/generated/types";
import { useClusterStore } from "@/stores/clusterStore";
import { usePinnedServicesStore } from "@/stores/pinnedServicesStore";
import { renderWithRouter, testQueryClient } from "@/test/render";
vi.mock("@/components/share/ShareAction", async (original) =>
  (await import("@/test/shared-scope")).withSharedScope(original as never)
);

import { ClusterOverview } from "./ClusterOverview";
import * as attentionSource from "@/hooks/useAttention";
import * as share from "@/components/share/ShareAction";

const getClusterOverview = vi.mocked(commands.getClusterOverview);

function mount(
  ui: ReactElement = <ClusterOverview />,
  client = testQueryClient()
) {
  return renderWithRouter(ui, { at: "/c/prod", route: "/c/$cluster", client });
}

beforeEach(() => {
  getClusterOverview.mockReset();
  useClusterStore.setState({
    isConnected: true,
    currentContext: "",
    namespaceScope: [],
  });
});

describe("what the overview does when the read is refused", () => {
  it("shows the screen title while the first overview is still being read", async () => {
    getClusterOverview.mockReturnValue(new Promise(() => {}));
    await mount();
    expect(await screen.findByText("Overview")).toBeVisible();
    expect(screen.getByRole("status", { name: "Reading…" })).toBeVisible();
  });

  /** Fails if a refusal is called a fault, or offered no read again after rights change. */
  it("names the refusal and still offers the read again when the cluster forbids it", async () => {
    getClusterOverview.mockRejectedValue(
      'Tauri command \'getClusterOverview\' failed: pods is forbidden: User "kc" cannot list resource "pods" in API group "" at the cluster scope: Forbidden (code: 403)'
    );

    await mount();

    await waitFor(() =>
      expect(
        screen.getByText(/do not have permission to read the whole cluster/i)
      ).toBeInTheDocument()
    );
    expect(
      screen.getByRole("button", { name: "Try the read again" })
    ).toBeInTheDocument();
    expect(screen.getByText("refused")).toBeVisible();
    expect(screen.queryByText("read failing")).toBeNull();
    // The fault headline is the wrong words for a refusal.
    expect(
      screen.queryByText("Could not read cluster state")
    ).not.toBeInTheDocument();
    // And the framing prefix the reporter saw is off the message.
    expect(screen.queryByText(/Tauri command/)).not.toBeInTheDocument();
  });

  /**
   * The banner used to say "pick the namespaces you can see" over a picker
   * that showed none. Fails if the refusal stops leading to the picker.
   */
  it("opens the namespace picker from the refusal", async () => {
    getClusterOverview.mockRejectedValue(
      "pods is forbidden: Forbidden (code: 403)"
    );
    const opened = vi.fn();
    window.addEventListener(SCOPE_PICKER_OPEN, opened);

    await mount();
    (await screen.findByRole("button", { name: "Choose a namespace" })).click();

    window.removeEventListener(SCOPE_PICKER_OPEN, opened);
    expect(opened).toHaveBeenCalledOnce();
  });

  /**
   * Marco under All namespaces: the list pages named team-checkout as where
   * he could list them, and the Overview only said to type a namespace he
   * has. Fails if the Overview stops naming the namespace it can read.
   */
  it("names the namespace the reader can open, as the list pages do", async () => {
    useClusterStore.setState({
      currentContext: "prod",
      contexts: [{ name: "prod", namespace: "team-checkout" } as never],
    });
    vi.mocked(commands.checkListAccess).mockImplementation(
      async (queries, namespaces) =>
        queries.map((query) => ({
          resource: query.resource,
          allowed: namespaces?.[0] === "team-checkout",
        }))
    );
    getClusterOverview.mockRejectedValue(
      "pods is forbidden: Forbidden (code: 403)"
    );

    await mount();

    expect(
      await screen.findByText(
        "You do not have permission to read the whole cluster. You can read team-checkout: choose it in the namespace picker above."
      )
    ).toBeInTheDocument();
    expect(commands.checkListAccess).toHaveBeenCalledWith(
      [{ group: "", resource: "pods", namespaced: true }],
      ["team-checkout"]
    );
  });

  it("keeps the fault headline and a retry when the read fails for any other reason", async () => {
    getClusterOverview.mockRejectedValue(
      "Tauri command 'getClusterOverview' failed: error trying to connect: connection refused"
    );

    await mount();

    await waitFor(() =>
      expect(
        screen.getByText("Could not read cluster state")
      ).toBeInTheDocument()
    );
    expect(
      screen.getByRole("button", { name: "Try the read again" })
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/do not have permission to read the whole cluster/i)
    ).not.toBeInTheDocument();
    expect(screen.getByText("read failing")).toBeVisible();
    expect(screen.queryByText("refused")).toBeNull();
  });
});

describe("what stands when the cluster-wide read does not", () => {
  /**
   * The pinned list is read per object and owes nothing to the cluster-wide
   * answer. It sat behind the refusal branch, so the reader it exists for —
   * the one whose token reads their own workloads and not the cluster —
   * opened a home page with the refusal on it and nothing else.
   */
  it("keeps the pinned services on screen and the overview refusal in Share", async () => {
    usePinnedServicesStore.setState({
      pins: [
        {
          context: "prod",
          kind: "Deployment",
          namespace: "shop",
          name: "payments",
          pinnedAt: 1,
        },
      ],
    });
    useClusterStore.setState({ isConnected: true, currentContext: "prod" });
    getClusterOverview.mockRejectedValue(
      'pods is forbidden: User "kc" cannot list resource "pods" (code: 403)'
    );

    const { sections, caveats } = await shareRegistry();

    // The refusal first, so this asserts about the refused screen and not
    // about the skeleton that precedes it.
    await waitFor(() =>
      expect(
        screen.getByText(/do not have permission to read the whole cluster/i)
      ).toBeInTheDocument()
    );
    expect(screen.getByText("payments")).toBeVisible();
    expect(sections().some((part) => part.id.startsWith("pin:"))).toBe(true);
    expect(caveats().join(" ")).toMatch(
      /do not have permission to read the whole cluster/i
    );
  });
});

const FULL_OVERVIEW: ClusterOverviewData = {
  servedFrom: "list",
  nextChangeAt: null,
  problems: [],
  problemsTruncated: 0,
  unconfirmed: [],
  scheduler: {
    cpu: { requested: 1000, allocatable: 4000, usage: null },
    memory: { requested: 0, allocatable: 0, usage: null },
  },
  nodes: [
    {
      name: "node-a",
      ready: true,
      schedulable: true,
      roles: [],
      podCount: 1,
      podCapacity: 110,
      cpu: { requested: 0, allocatable: 0, usage: null },
      memory: { requested: 0, allocatable: 0, usage: null },
    },
  ],
  nodesKnown: true,
  nodePodsUnread: null,
  warnings: [],
  warningsShort: [],
  namespaces: [],
  counts: {
    pods: 1,
    deployments: 0,
    statefulSets: 0,
    daemonSets: 0,
    jobs: 0,
    cronJobs: 0,
    nodes: 1,
    namespaces: 1,
    services: 0,
    ingresses: 0,
    configMaps: 0,
    secrets: 0,
    endpoints: 0,
    persistentVolumeClaims: 0,
    serviceAccounts: 0,
    networkPolicies: 0,
    events: 0,
  },
  podsUnlisted: [],
  pods: {
    read: {
      running: 1,
      pending: 0,
      succeeded: 0,
      failed: 0,
      unknown: 0,
      crashLooping: 0,
      notReady: 0,
      ready: 1,
      terminating: 0,
      stuck: [],
      starting: 0,
      troubled: 0,
    },
    complete: true,
  },
  jobs: null,
  deployments: null,
  metricsAvailable: false,
  unread: [],
  countsPartial: [],
  podsWarned: [],
};

describe("the pods Needs attention does not name", () => {
  /** Fails if the page drops the backend's count of pods with no row of their own on its way to the panel. */
  it("says them under the overall line", async () => {
    useClusterStore.setState({
      isConnected: true,
      currentContext: "prod",
      namespaceScope: [],
    });
    getClusterOverview.mockResolvedValue({
      ...FULL_OVERVIEW,
      podsUnlisted: [{ reason: "NotReady", count: 1 }],
    });

    await mount(<ClusterOverview />);

    expect(await screen.findByTestId("attention-unlisted")).toHaveTextContent(
      "Not listed on their own: 1 NotReady"
    );
  });
});

async function shareRegistry(client = testQueryClient()) {
  let sections: ReturnType<typeof useScreenSections> = null;
  let caveats: ReturnType<typeof useScreenCaveats> = null;
  function Probe() {
    sections = useScreenSections();
    caveats = useScreenCaveats();
    return null;
  }
  await mount(
    <ScreenShareProvider>
      <ClusterOverview />
      <Probe />
    </ScreenShareProvider>,
    client
  );
  return { client, sections: () => sections!(), caveats: () => caveats!() };
}

async function sharedOverview(client = testQueryClient()) {
  const registry = await shareRegistry(client);
  await waitFor(() =>
    expect(registry.sections().some((s) => s.id === "overview-problems")).toBe(
      true
    )
  );
  return registry;
}

describe("what the overview offers Share", () => {
  /** A service card can be read before the cluster answers, or even if it never does. */
  it("carries a pending or failed first overview into Share until it answers", async () => {
    let fail!: (reason: Error) => void;
    getClusterOverview.mockReturnValueOnce(
      new Promise((_, reject) => {
        fail = reject;
      })
    );
    const { client, caveats } = await shareRegistry();
    expect(caveats().join(" ")).toContain(
      "Still being read when the report was made."
    );
    fail(new Error("network down"));
    await screen.findByText("Could not read cluster state");
    expect(caveats()).toEqual(["Could not read cluster state"]);
    getClusterOverview.mockResolvedValue(FULL_OVERVIEW);
    await act(() => client.invalidateQueries());
    await waitFor(() => expect(caveats()).toEqual([]));
  });

  /** A report made over a failed refresh used to declare the last good reading complete and healthy. */
  it("marks a failed overview refresh in the shared count, summary and unread list until recovery", async () => {
    useClusterStore.setState({ currentContext: "prod" });
    getClusterOverview.mockResolvedValue(FULL_OVERVIEW);
    const count = vi.spyOn(attentionSource, "useAttention").mockReturnValue({
      items: [],
      unconfirmed: [],
      checks: [],
      complete: true,
      total: 0,
      worst: null,
      byNamespace: new Map(),
    });
    const button = vi.spyOn(share, "ShareScreenAction");
    try {
      const { client, sections, caveats } = await sharedOverview();
      const stat = () => button.mock.calls.at(-1)?.[0].screen.stats?.()[0];
      const summary = () =>
        sections().find((s) => s.id === "overview-problems")?.body;
      expect(stat()?.role).toBe("ok");
      expect(summary()).toMatchObject({ text: "nothing needs attention" });
      getClusterOverview.mockRejectedValue(new Error("overview unavailable"));
      await act(() => client.invalidateQueries());
      await screen.findByText(/overview unavailable/);
      expect(caveats().join(" ")).toMatch(
        /Could not read overview.*UTC.*overview unavailable/
      );
      expect(stat()).toMatchObject({
        role: "neutral",
        value: "no problems found · not all checked",
      });
      expect(summary()).toMatchObject({
        text: "no problems found · not all checked",
      });
      getClusterOverview.mockResolvedValue(FULL_OVERVIEW);
      await act(() => client.invalidateQueries());
      await waitFor(() => expect(stat()?.role).toBe("ok"));
      expect(caveats()).toEqual([]);
    } finally {
      button.mockRestore();
      count.mockRestore();
    }
  });

  /** The first retry carries failureReason before React Query fills error. The file and the screen still owe the actual reason. */
  it("names the failed overview read while its retry is in flight", async () => {
    useClusterStore.setState({ currentContext: "prod" });
    const client = testQueryClient();
    const key = queryKeys.clusterOverview("prod");
    client.setQueryDefaults(key, { retry: 1, retryDelay: 0 });
    let finish: (value: ClusterOverviewData) => void = () => {};
    const waiting = new Promise<ClusterOverviewData>((resolve) => {
      finish = resolve;
    });
    getClusterOverview
      .mockResolvedValueOnce(FULL_OVERVIEW)
      .mockRejectedValueOnce(new Error("waiting for etcd"))
      .mockReturnValue(waiting);
    const { caveats } = await sharedOverview(client);
    try {
      act(() => {
        void client.invalidateQueries({ queryKey: key });
      });
      await screen.findByText("read failing");
      expect(caveats().join(" ")).toContain("waiting for etcd");
      expect(screen.getByText(/waiting for etcd/)).toBeInTheDocument();
    } finally {
      await act(async () => {
        finish(FULL_OVERVIEW);
        await waiting;
      });
    }
  });

  /** A complete read at first, then no answer: every finding in the file needs the same warning as its row. */
  it("labels shared findings as not rechecked after a whole overview failure", async () => {
    useClusterStore.setState({ currentContext: "prod" });
    getClusterOverview.mockResolvedValue({
      ...FULL_OVERVIEW,
      problems: [
        {
          severity: "critical",
          kind: "Pod",
          name: "cart",
          namespace: "shop",
          reason: "CrashLoopBackOff",
          detail: null,
          since: null,
          restarts: 4,
          foldedPods: null,
          replaced: false,
        },
      ],
    });
    const { client, sections } = await sharedOverview();
    getClusterOverview.mockRejectedValue(new Error("overview unavailable"));
    await act(() => client.invalidateQueries());
    expect(
      await screen.findByTestId("attention-not-rechecked")
    ).toHaveTextContent("last known at");
    const body = sections().find((s) => s.id === "overview-problems")?.body;
    expect(body?.type === "findings" && body.items[0]).toMatchObject({
      title: expect.stringMatching(
        /CrashLoopBackOff.*not rechecked.*last known at .* UTC/
      ),
      role: "err",
    });
  });

  /** One section per panel, deleting a hook makes its panel's evidence
   *  vanish from a report that otherwise looked complete. */
  it("collects a section from every panel once the overview has loaded", async () => {
    useClusterStore.setState({
      isConnected: true,
      currentContext: "prod",
      namespaceScope: [],
    });
    getClusterOverview.mockResolvedValue(FULL_OVERVIEW);

    const { sections } = await sharedOverview();
    const ids = sections().map((section) => section.id);
    expect(ids).toEqual(
      expect.arrayContaining([
        "overview-problems",
        "overview-workloads",
        "overview-scheduler",
        "overview-nodes",
        "overview-warnings",
      ])
    );
  });
});

/**
 * The scope is the window's, in neither the address nor the rows: a file
 * made from a tab on two namespaces named none and read as the cluster.
 * Fails if the screen stops telling Share which namespaces it read.
 */
describe("the scope the Overview tells Share", () => {
  it("names the namespace the window is on", async () => {
    useClusterStore.setState({
      isConnected: true,
      currentContext: "prod",
      namespaceScope: ["shop"],
    });
    getClusterOverview.mockResolvedValue(FULL_OVERVIEW);
    await mount();
    expect(await screen.findByTestId("shared-scope")).toHaveTextContent(
      '["shop"]'
    );
  });
});

describe("the Overview's header", () => {
  /**
   * The page had no title, only a freshness mark and Share floating at the
   * right over an empty band. Fails if the heading goes, or Share and the
   * freshness mark leave the header row.
   */
  it("carries a title with Share beside it", async () => {
    useClusterStore.setState({
      isConnected: true,
      currentContext: "prod",
      namespaceScope: [],
    });
    getClusterOverview.mockResolvedValue(FULL_OVERVIEW);
    await mount();
    const heading = await screen.findByRole("heading", { name: "Overview" });
    expect(heading.closest("header, div")?.parentElement).toContainElement(
      await screen.findByTestId("shared-scope")
    );
  });

  /**
   * Inside a namespace scope the headroom bars still count the whole
   * cluster. Fails if the panel stops saying so under a scope.
   */
  it("says the scheduler headroom is cluster-wide inside a namespace scope", async () => {
    useClusterStore.setState({
      isConnected: true,
      currentContext: "prod",
      namespaceScope: ["shop"],
    });
    getClusterOverview.mockResolvedValue(FULL_OVERVIEW);
    await mount();
    expect(await screen.findByText(/cluster-wide/)).toBeInTheDocument();
  });
});

describe("an overview whose refresh fails over data it has", () => {
  /**
   * The rows stay, but a failing read is said at the top and in the header
   * pill, and the summary stops saying Healthy. Fails if the page goes on
   * presenting the last answer as current.
   */
  it("says the read is failing, keeps the page, and is not Healthy", async () => {
    useClusterStore.setState({
      isConnected: true,
      currentContext: "prod",
      namespaceScope: [],
    });
    getClusterOverview.mockResolvedValueOnce(FULL_OVERVIEW);
    const client = testQueryClient();
    await mount(<ClusterOverview />, client);
    await screen.findByText("node-a");

    getClusterOverview.mockRejectedValue("etcdserver: request timed out");
    await act(() => client.invalidateQueries());

    expect(
      await screen.findByText(/etcdserver: request timed out/)
    ).toBeInTheDocument();
    expect(screen.getByText("read failing")).toBeInTheDocument();
    expect(screen.queryByText("Healthy")).toBeNull();
    expect(screen.getByText("node-a")).toBeInTheDocument();
  });
});

describe("the gap where the nodes are not shown", () => {
  /** A node timeout is not an RBAC denial, on either the card or the missing capacity panel. */
  it.each([
    ["NO_ANSWER", "could not be read", "The cluster's nodes could not be read"],
    [
      "PERMISSION_DENIED",
      "not readable with this access",
      "You do not have permission to read the cluster's nodes",
    ],
  ])(
    "explains a Node %s consistently in the card, capacity note and report",
    async (code, legend, why) => {
      useClusterStore.setState({ currentContext: "prod" });
      getClusterOverview.mockResolvedValue({
        ...FULL_OVERVIEW,
        nodes: [],
        nodesKnown: false,
        counts: { ...FULL_OVERVIEW.counts, nodes: null },
        unread: [
          {
            kind: "Node",
            namespace: null,
            code,
            message: "nodes read interrupted",
          },
        ],
      });
      const { caveats, sections } = await sharedOverview();
      const note = screen.getByText((text) => text.startsWith(why));
      expect(caveats()).toContain(note.textContent);
      const tile = screen
        .getAllByText("Nodes")
        .map((label) => label.closest("[data-unread]"))
        .find(Boolean);
      expect(tile).toHaveTextContent(legend);
      expect(
        tile?.querySelector(
          code === "NO_ANSWER" ? ".lucide-triangle-alert" : ".lucide-lock"
        )
      ).not.toBeNull();
      const report = sections().find(
        (s) => s.id === "overview-workloads"
      )?.body;
      expect(
        report?.type === "facts" &&
          report.rows.find((row) => row.label === "Nodes")?.values
      ).toContainEqual({ text: "across the cluster", quiet: true });
    }
  );

  /**
   * With pods refused the page said the nodes were forbidden and hid their
   * readiness, while the Nodes page read all of them. Fails if the nodes and
   * their readiness are hidden when only the pods they hold went unread, if
   * a node's pod count is drawn from no pods, or if the headroom is drawn
   * at all.
   */
  it("keeps the nodes and says only what the pods add up is unknown", async () => {
    useClusterStore.setState({
      isConnected: true,
      currentContext: "prod",
      namespaceScope: [],
    });
    getClusterOverview.mockResolvedValue({
      ...FULL_OVERVIEW,
      nodes: [{ ...FULL_OVERVIEW.nodes[0], podCount: null }],
      nodePodsUnread: {
        kind: "Pod",
        namespace: null,
        code: "PERMISSION_DENIED",
        message: "pods is forbidden",
      },
    });
    const { caveats } = await sharedOverview();
    expect(await screen.findByText("node-a")).toBeInTheDocument();
    expect(caveats().join(" ")).toContain(
      "Pods could not be read across the cluster"
    );
    expect(screen.getByTestId("headroom-unread")).toHaveTextContent(
      "Pods could not be read across the cluster"
    );
    const row = screen.getByText("node-a").closest("[role=link]")!;
    expect(row).toHaveTextContent("pods not read");
    expect(screen.queryByText("CPU")).toBeNull();
    expect(
      screen.queryByText(/permission to read the cluster's nodes/)
    ).toBeNull();
  });
});

describe("the header pill beside what was not checked", () => {
  /**
   * The pill said a green "live" beside "not all checked". Fails if the
   * Overview's pill does not say "partly unread", as a detail page does,
   * while any of its checks went unread.
   */
  it("says partly unread while a check went unread", async () => {
    useClusterStore.setState({
      isConnected: true,
      currentContext: "prod",
      namespaceScope: [],
    });
    getClusterOverview.mockResolvedValue({
      ...FULL_OVERVIEW,
      servedFrom: "watch",
      unread: [
        {
          kind: "Deployment",
          namespace: null,
          code: "NO_ANSWER",
          message: "etcdserver: request timed out",
        },
      ],
    });
    await mount();
    expect(await screen.findByTestId("partly-unread")).toHaveTextContent(
      "partly unread"
    );
  });
});

describe("a Needs attention row on the page", () => {
  /**
   * The rows lit on hover and a click, a double-click and Enter did nothing
   * on the page, while the panel alone opened them. Fails if anything the
   * page puts around the panel keeps a row's click or Enter from opening
   * the object's page.
   */
  it("opens its object's page on a click and on Enter", async () => {
    useClusterStore.setState({
      isConnected: true,
      currentContext: "prod",
      namespaceScope: [],
    });
    getClusterOverview.mockResolvedValue({
      ...FULL_OVERVIEW,
      problems: [
        {
          severity: "critical",
          kind: "Pod",
          name: "api-7d9f",
          namespace: "shop",
          reason: "CrashLoopBackOff",
          detail: null,
          since: null,
          restarts: 4,
          foldedPods: null,
          replaced: false,
        },
      ],
    });
    const at = "/c/prod/pods/shop/api-7d9f";
    const clicked = await mount();
    await userEvent.click(await screen.findByText("CrashLoopBackOff"));
    await waitFor(() =>
      expect(clicked.router.state.location.pathname).toBe(at)
    );
    cleanup();

    const typed = await mount();
    const row = (await screen.findByText("CrashLoopBackOff")).closest(
      "[role=link]"
    ) as HTMLElement;
    row.focus();
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(typed.router.state.location.pathname).toBe(at));
  });
});
