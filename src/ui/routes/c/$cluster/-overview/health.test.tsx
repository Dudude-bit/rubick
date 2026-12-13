import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { renderWithRouter, testQueryClient } from "@/test/render";
import { queryKeys } from "@/lib/query-keys";
import { useClusterStore } from "@/stores/clusterStore";
import { unreadLines, utcMoment } from "@/lib/report-parts";
import {
  AttentionPanel,
  OverviewSkeleton,
  SchedulerPanel,
  WarningsPanel,
  WorkloadsPanel,
} from "./health";
import {
  attentionShare,
  uncheckedShare,
  deploymentSegments,
  jobSegments,
  nodesShare,
  podSegments,
  warningsShare,
  workloadsShare,
} from "./health-share";
import {
  attentionOf,
  type Attention,
  type AttentionInputs,
} from "@/lib/attention";
import { translate } from "@/i18n";
import { momentWords } from "@/i18n/say";
import {
  ownCountedWord,
  ownStatusWord,
  rolloutCountedWord,
} from "@/lib/status-words";
import { JOB } from "@/lib/status-meaning";
import type { T } from "@/i18n/useT";
import type {
  Census,
  ClusterOverview,
  ClusterProblem,
  EventsShort,
  IngressHealthInput,
  NodeSummary,
  PodCause,
  PodComposition,
  SchedulerPressure,
  ServiceHealthGroup,
  WarningGroup,
} from "@/generated/types";
import { useLocaleStore } from "@/stores/localeStore";
import { ingressHealthOf } from "@/lib/ingress-health";
import { useAttentionExpanded } from "./attention-expanded";

const t: T = (section, key, values) => translate("en", section, key, values);

const wrap = (ui: ReactElement) =>
  renderWithRouter(ui, { at: "/c/prod", route: "/c/$cluster" });

beforeEach(() => useAttentionExpanded.setState({ expanded: false }));

/** One sentence the scheduler writes, read by both panels. */
const MESSAGE = "Scaled up replica set meshed-demo-65d47b457f to 1";

/** The API server's own refusal of the events list in one namespace. */
const REFUSED_IN_STAGING: EventsShort = {
  why: "failed",
  namespace: "staging",
  code: "PERMISSION_DENIED",
  message:
    'events is forbidden: User "lena" cannot list resource "events" in API group "" in the namespace "staging"',
};

const warning: WarningGroup = {
  reason: "ScalingReplicaSet",
  count: 3,
  older: null,
  lastSeen: new Date().toISOString(),
  sample: MESSAGE,
  objectKind: "Deployment",
  objectName: "meshed-demo",
  namespace: "k8s-gui-test",
  incarnation: "current",
  uid: null,
};

/** The panel's list, from the reader every surface uses, with every kind read. */
function attentionFrom(
  problems: ClusterProblem[],
  inputs: Partial<AttentionInputs> = {}
): Attention {
  return attentionOf(
    {
      overview: {
        problems,
        problemsTruncated: 0,
        warningsShort: [],
        unconfirmed: [],
        unread: [],
      } as unknown as ClusterOverview,
      scope: null,
      services: { answered: [], unread: [] },
      ingresses: { data: { rows: [], unread: [] }, error: null },
      ingressHealth: () => {
        throw new Error("no Ingress here");
      },
      autoscalers: { data: { rows: [], unread: [] }, error: null },
      claims: { data: { rows: [], unread: [] }, error: null },
      gatewayApi: {
        installed: { data: false, error: null },
        served: new Set(),
        routeKinds: [],
        topology: { known: true, refused: false, error: null },
        routes: { data: undefined, error: null, refused: false },
        backingError: null,
        board: {
          verdictsKnown: true,
          notServing: [],
          unknown: [],
          serving: [],
          mesh: [],
          pulse: [],
        },
        pulse: [],
      },
      now: Date.now(),
      ...inputs,
    },
    t
  );
}

const RUNNING: Census<PodComposition> = {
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
};

const problem: ClusterProblem = {
  severity: "warning",
  kind: "Deployment",
  name: "meshed-demo",
  namespace: "k8s-gui-test",
  reason: "ScalingReplicaSet",
  detail: { says: "said", text: MESSAGE },
  since: new Date().toISOString(),
  restarts: null,
  foldedPods: null,
  replaced: false,
};

describe("the overview's two event panels", () => {
  it("linkify the same sentence the same way", async () => {
    /** `Needs attention` has linkified this message since the segmenter
     *  shipped and `Warning events`, directly under it, rendered it dead —
     *  the same name, in the same words, live in one panel and text in the
     *  other. The group carried a `"Kind/name"` string and no namespace, so
     *  the segmenter had nothing to resolve the name against. */
    await wrap(
      <>
        <AttentionPanel
          attention={attentionFrom([problem])}
          pods={RUNNING}
          podsUnread={[]}
          nodes={[]}
          nodesKnown={true}
        />
        <WarningsPanel warnings={[warning]} short={[]} />
      </>
    );

    expect(
      screen.getAllByRole("link", {
        name: "ReplicaSet meshed-demo-65d47b457f",
      })
    ).toHaveLength(2);
  });

  it("offers the object a warning group is about", async () => {
    /** The row already printed `Deployment/meshed-demo`; it was the one
     *  naming of an object on this screen that went nowhere. */
    await wrap(<WarningsPanel warnings={[warning]} short={[]} />);

    expect(
      screen.getByRole("link", { name: "Deployment meshed-demo" })
    ).toHaveAttribute("href", "/c/prod/deployments/k8s-gui-test/meshed-demo");
  });

  /**
   * A warning about a Knative Service linked to the core Service of its
   * name. Fails if the row opens anything but the namesake's own CRD, or if
   * a warning that names no group loses its link.
   */
  it("offers a custom kind named like a built-in at its own address", async () => {
    useClusterStore.setState({ isConnected: true });
    const client = testQueryClient();
    client.setQueryData(queryKeys.crds(), [
      {
        group: "serving.knative.dev",
        crds: [
          {
            name: "services.serving.knative.dev",
            group: "serving.knative.dev",
            kind: "Service",
          },
        ],
      },
    ]);
    const knative = {
      ...warning,
      reason: "RevisionFailed",
      objectKind: "Service",
      objectApiVersion: "serving.knative.dev/v1",
      objectName: "web",
    };
    await renderWithRouter(
      <WarningsPanel
        warnings={[
          knative,
          { ...knative, reason: "Unhealthy", objectApiVersion: undefined },
        ]}
        short={[]}
      />,
      { at: "/c/prod", route: "/c/$cluster", client }
    );
    expect(
      screen
        .getAllByRole("link", { name: "Service web" })
        .map((link) => link.getAttribute("href"))
    ).toEqual([
      "/c/prod/services.serving.knative.dev/k8s-gui-test/web",
      "/c/prod/services/k8s-gui-test/web",
    ]);
  });

  /** The shared file drew a warning about a Knative Service under the core Service's glyph; fails if the group the warning names is ignored. */
  it("shares a warning about a custom kind named like a built-in with a mark of its own", () => {
    const iconOf = (objectApiVersion?: string) => {
      const section = warningsShare(
        [{ ...warning, objectKind: "Service", objectApiVersion }],
        [],
        t
      );
      return section.body.type === "events"
        ? section.body.rows[0].ref?.icon
        : undefined;
    };
    expect(iconOf("v1")).toBe(iconOf());
    expect(iconOf("serving.knative.dev/v1")).not.toBe(iconOf("v1"));
  });

  /**
   * wd-demo, made again under its name, wore its predecessor's FailedMount
   * here, linked to the new pod. Fails if a warning about an object that no
   * longer holds its name links it, or stops saying which it was.
   */
  it("names without a link an object a warning is about that no longer holds its name", async () => {
    await wrap(
      <WarningsPanel
        warnings={[
          {
            ...warning,
            reason: "FailedMount",
            incarnation: "earlier",
            uid: "d10287fd",
          },
          {
            ...warning,
            reason: "BackOff",
            objectName: "gone-1",
            incarnation: "gone",
            uid: "4afe41e6",
          },
          {
            ...warning,
            reason: "Unhealthy",
            objectName: "unread",
            incarnation: "unchecked",
          },
        ]}
        short={[]}
      />
    );
    expect(
      screen.queryByRole("link", { name: "Deployment meshed-demo" })
    ).toBeNull();
    expect(
      screen.queryByRole("link", { name: "Deployment gone-1" })
    ).toBeNull();
    expect(screen.getByText("earlier object")).toBeInTheDocument();
    expect(screen.getByText("deleted")).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Deployment unread" })
    ).toBeInTheDocument();
  });

  /**
   * Lena's FailedGetResourceMetric read ×45 under the HPA there now, 4 of
   * them the deleted one's. The backend now sends the earlier object's
   * repeats as a row of their own; fails if the panel folds the two rows of
   * one reason into one, or draws the earlier one's as the current object's.
   */
  it("draws an earlier object's repeats of a reason on a marked row of their own", async () => {
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    const hpa = {
      ...warning,
      reason: "FailedGetResourceMetric",
      objectKind: "HorizontalPodAutoscaler",
      objectName: "hello-web",
    };
    await wrap(
      <WarningsPanel
        warnings={[
          { ...hpa, count: 41, incarnation: "current" },
          { ...hpa, count: 4, incarnation: "earlier", uid: "c20ecc6d" },
        ]}
        short={[]}
      />
    );
    expect(screen.getAllByText("FailedGetResourceMetric")).toHaveLength(2);
    expect(screen.getByText("×41")).toBeInTheDocument();
    expect(screen.getByText("×4")).toBeInTheDocument();
    expect(
      screen.getAllByRole("link", {
        name: "HorizontalPodAutoscaler hello-web",
      })
    ).toHaveLength(1);
    expect(screen.getByText("earlier object")).toBeInTheDocument();
    expect(
      said.mock.calls.some((call) => String(call[0]).includes("same key"))
    ).toBe(false);
    said.mockRestore();
  });

  /**
   * Lena deleted both hello-web HPAs and the Overview drew one row, ×54,
   * where Events kept two stories. The backend now sends a row per past
   * object; fails if the panel keys two of them as one and draws only one.
   */
  it("draws two deleted objects of one name as two rows", async () => {
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    const gone = {
      ...warning,
      reason: "FailedGetResourceMetric",
      objectKind: "HorizontalPodAutoscaler",
      objectName: "hello-web",
      incarnation: "gone" as const,
    };
    await wrap(
      <WarningsPanel
        warnings={[
          { ...gone, count: 41, uid: "8b3e3d88" },
          { ...gone, count: 13, uid: "c20ecc6d" },
        ]}
        short={[]}
      />
    );
    expect(screen.getAllByText("FailedGetResourceMetric")).toHaveLength(2);
    expect(screen.getByText("×41")).toBeInTheDocument();
    expect(screen.getByText("×13")).toBeInTheDocument();
    expect(
      said.mock.calls.some((call) => String(call[0]).includes("same key"))
    ).toBe(false);
    said.mockRestore();
  });

  /**
   * Marco's BackOff read ×767 under "last hour" where 696 were one event first
   * seen two and a half hours earlier. Fails if the older event's lifetime
   * count is drawn as the hour's, or its tally stops naming when it began.
   */
  it("draws repeats of an event older than the hour apart from the hour's count", async () => {
    const since = new Date(Date.now() - 150 * 60_000);
    await wrap(
      <WarningsPanel
        warnings={[
          {
            ...warning,
            reason: "BackOff",
            count: 71,
            older: { count: 696, since: since.toISOString() },
          },
        ]}
        short={[]}
      />
    );
    expect(screen.getByText("×71")).toBeInTheDocument();
    expect(screen.queryByText(/767/)).toBeNull();
    const older = screen.getByTestId("warning-older");
    expect(older).toHaveTextContent(
      `+696 since ${momentWords(since.getTime())}`
    );
    expect(older.getAttribute("title")).toMatch(
      /^696 repeats of events first seen at /
    );
  });

  /**
   * A refused events list drew no panel at all, and a scope where one
   * namespace refused showed the others' warnings as the whole; then both,
   * and a list cut at its page cap, read "not read in full". Fails if the
   * panel is not drawn for either, if a refusal is not said as one and where,
   * or if a cut list is worded as a read that failed.
   */
  it("says which events list was refused and which was cut short, beside the warnings read", async () => {
    const { container } = await wrap(
      <WarningsPanel warnings={[]} short={[REFUSED_IN_STAGING]} />
    );
    expect(container).toHaveTextContent(
      "Warning events: list is forbidden in staging. Warnings may be missing here."
    );
    cleanup();

    await wrap(
      <WarningsPanel
        warnings={[warning]}
        short={[REFUSED_IN_STAGING, { why: "capped", namespace: "prod" }]}
      />
    );
    const refused = screen.getByText(/list is forbidden in staging/);
    expect(refused.querySelector("svg")).toHaveClass("lucide-lock");
    const cut = screen.getByText(
      "Warning events: not read in full in prod. Warnings may be missing here."
    );
    expect(cut.querySelector("svg")).not.toHaveClass("lucide-lock");
    expect(screen.queryByText(/could not be read/)).toBeNull();
    expect(screen.getByText("ScalingReplicaSet")).toBeInTheDocument();
  });

  /**
   * Marco's ledger BackOff row ended "...499fh_team-blind(9323a59c-531b-4f0d..."
   * at 1400. Fails if a warning's sentence is cut to one line again instead of
   * wrapping, or stops carrying its whole text on hover.
   */
  it("wraps a warning's sentence rather than cutting it", async () => {
    const sample =
      "Back-off restarting failed container app in pod ledger-76bccd5b44-499fh_team-blind(9323a59c-531b-4f0d-9c3e-7f5b1c2d8e90)";
    await wrap(
      <WarningsPanel warnings={[{ ...warning, sample }]} short={[]} />
    );
    const said = screen.getByTestId("warning-said");
    expect(said).not.toHaveClass("truncate");
    expect(said).toHaveClass("wrap-break-word");
    expect(said).toHaveAttribute("title", sample);
    expect(said.parentElement).toHaveClass("items-baseline");
  });

  it("draws nothing for warnings read and none found", async () => {
    const { container } = await wrap(
      <WarningsPanel warnings={[]} short={[]} />
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("still renders a group whose event named no object", async () => {
    /** An event whose involved object the API server did not record is a
     *  real warning that still has to be read. */
    await wrap(
      <WarningsPanel
        warnings={[
          { ...warning, objectKind: null, objectName: null, namespace: null },
        ]}
        short={[]}
      />
    );

    expect(screen.getByText("ScalingReplicaSet")).toBeInTheDocument();
  });
});

describe("the pods the list does not name", () => {
  const panel = (podsUnlisted: { reason: string; count: number }[]) =>
    wrap(
      <AttentionPanel
        attention={attentionFrom([])}
        pods={RUNNING}
        podsUnlisted={podsUnlisted}
        podsUnread={[]}
        nodes={[]}
        nodesKnown={true}
      />
    );

  /**
   * Dana's chip said "38 Pods" under an overall line counting 2 NotReady, 2
   * Terminating and 34 Failed, and nothing said which of those the list
   * named. Fails if the census's pods with no row of their own go unsaid
   * beside it, or the failed Job pods and the replaced ones are not pointed
   * at the rows that count them.
   */
  it("says which of the overall line's pods the list does not name, and where they are counted", async () => {
    await panel([
      { reason: "NotReady", count: 2 },
      { reason: "Terminating", count: 2 },
      { reason: "Failed", count: 4 },
      { reason: "Replaced", count: 25 },
    ]);

    const line = screen.getByTestId("attention-unlisted");
    expect(line).toHaveTextContent(
      "Not listed on their own: 2 NotReady · 2 Terminating · 4 Failed, in their Jobs' rows · 25 Failed and replaced, in their workloads' rows"
    );
    expect(line).toHaveAttribute(
      "title",
      expect.stringContaining("names a pod when the pod itself is at fault")
    );
  });

  /** Fails if a census every pod of which has its row, or serves, gains a line about pods left out. */
  it("says nothing when every pod short of serving has its own row", async () => {
    await panel([]);
    expect(screen.queryByTestId("attention-unlisted")).toBeNull();
  });
});

describe("a Service row whose pods share a cause", () => {
  const group: ServiceHealthGroup = {
    names: ["no-config"],
    type: "ClusterIP",
    selectorless: false,
    targets: [],
    ready: 0,
    draining: 0,
    notReady: 2,
    unrouted: 0,
    stop: {
      reason: "noneReady",
      service: {
        kind: "Service",
        name: "no-config",
        namespace: "create-demo",
        existence: "present",
        facts: null,
      },
      selector: "app=no-config",
      pods: 2,
      why: "starting",
      cause: {
        pods: 2,
        of: 2,
        cause: {
          says: "creating",
          uid: "u1",
          since: null,
          sandbox: false,
          kubelet: {
            says: "read",
            warnings: [
              {
                reason: "FailedMount",
                said: 'secret "web-creds" not found',
                count: 3,
                at: null,
                fault: {
                  says: "missing",
                  volume: "creds",
                  kind: "Secret",
                  name: "web-creds",
                },
              },
            ],
          },
        },
      },
    },
  };

  /**
   * no-config's row on the Overview carried its pods' cause as one grey
   * sentence while every pod and workload row beside it led with the same
   * cause in red. Fails if the Service row stops drawing the cause as a
   * cause, or Share stops saying it.
   */
  it("draws the cause in red like the rows of its pods, and Share says it", async () => {
    const attention = attentionFrom([], {
      services: {
        answered: [
          {
            namespace: "create-demo",
            networks: [],
            unread: [],
            groups: [group],
          },
        ],
        unread: [],
      },
    });
    await wrap(
      <AttentionPanel
        attention={attention}
        pods={RUNNING}
        podsUnread={[]}
        nodes={[]}
        nodesKnown={true}
      />
    );
    const cause = screen.getByText(/Secret web-creds does not exist/);
    expect(cause.className).toContain("text-err");
    const share = attentionShare(attention, t);
    const items = share.body.type === "findings" ? share.body.items : [];
    expect(JSON.stringify(items)).toContain("Secret web-creds does not exist");
  });
});

describe("a problem kept over a read that no longer answers", () => {
  const AT_LAST = new Date(2026, 0, 1, 21, 4, 5).getTime();
  /** Fails if Share hands on a last-known problem as a current one, without its time, or in another tone than the screen keeps for it. */
  it("is shared as last known, since when, in its own severity", () => {
    const read = attentionFrom([problem]);
    const kept = {
      ...read,
      items: read.items.map((item) => ({
        ...item,
        tone: "err" as const,
        stale: true,
        lastKnown: { at: AT_LAST, refused: true },
      })),
    };
    const share = attentionShare(kept, t);
    const items = share.body.type === "findings" ? share.body.items : [];
    expect(items[0]?.title).toMatch(
      new RegExp(`· not rechecked · last known at ${utcMoment(AT_LAST)}$`)
    );
    expect(items[0]?.role).toBe("err");
  });
});

describe("the detail line on a problem row", () => {
  /** The row carries two unlike things. `said` is the cluster's own
   *  message and has to survive a language switch untouched; the rest are
   *  sentences this app composes and have to follow the reader. They were
   *  one `string` field until 2026-08-30, which is how "Marked
   *  unschedulable — no new pods will land here" came to sit on the first
   *  screen of a Russian interface. */
  it("follows the reader for our words and leaves the cluster's alone", async () => {
    const panel = (problem: ClusterProblem) => (
      <AttentionPanel
        attention={attentionFrom([problem])}
        pods={RUNNING}
        podsUnread={[]}
        nodes={[]}
        nodesKnown={true}
      />
    );
    const cordoned: ClusterProblem = {
      severity: "warning",
      kind: "Node",
      name: "worker-1",
      namespace: null,
      reason: "Cordoned",
      detail: { says: "unschedulable" },
      since: null,
      restarts: null,
      foldedPods: null,
      replaced: false,
    };

    useLocaleStore.setState({ choice: "en" });
    const english = await wrap(panel(cordoned));
    expect(english.getByText(/no new pods will land here/)).toBeInTheDocument();
    english.unmount();

    useLocaleStore.setState({ choice: "ru" });
    const russian = await wrap(panel(cordoned));
    expect(russian.getByText(/новые поды сюда не попадут/)).toBeInTheDocument();
    expect(russian.queryByText(/no new pods/)).toBeNull();
    russian.unmount();

    // And the cluster's own sentence is still linkified, not looked up.
    useLocaleStore.setState({ choice: "ru" });
    const quoted = await wrap(panel(problem));
    expect(
      quoted.getByRole("link", { name: "ReplicaSet meshed-demo-65d47b457f" })
    ).toBeInTheDocument();
    quoted.unmount();
    useLocaleStore.setState({ choice: null });
  });

  /**
   * Live, orphan-claim's red row said why in grey, beside pod rows whose
   * causes read in red. Fails if a cause this app worked out stops taking
   * the row's colour.
   */
  it("draws a cause this app worked out in the row's colour", async () => {
    const attention = attentionFrom([], {
      claims: {
        data: {
          rows: [
            {
              uid: "u1",
              name: "orphan-claim",
              namespace: "cause-demo",
              status: "Pending",
              volume: null,
              capacity: null,
              accessModes: ["ReadWriteOnce"],
              storageClass: "fast-ssd-missing",
              labels: {},
              annotations: {},
              createdAt: "2026-10-13T12:00:00Z",
            },
          ],
          unread: [],
        },
        error: null,
      },
      claimReads: { classes: [], volumes: [] },
    });
    const panel = await wrap(
      <AttentionPanel
        attention={attention}
        pods={RUNNING}
        podsUnread={[]}
        nodes={[]}
        nodesKnown={true}
      />
    );
    const cause = panel.getByTestId("attention-ours");
    expect(cause.textContent).toMatch(
      /^StorageClass fast-ssd-missing does not exist/
    );
    expect(cause.className).toContain("text-err");
  });
});

describe("a workload's pods under its row", () => {
  /**
   * Live, missing-image's row said "2 of 2 pods: image does not exist" and
   * both its pods said it again on rows of their own, the namespace on each.
   * Fails if a pod drawn under its workload repeats the cause the row above
   * tells or its namespace, or if a pod with a cause of its own loses it.
   */
  it("says a pod's cause only where it is not the one its workload's row tells", async () => {
    const pulled: PodCause = {
      says: "blocked",
      container: "app",
      reason: "ImagePullBackOff",
      said: null,
      image: "registry.example.test/app:9.9",
      pull: null,
      secrets: [],
    };
    const row = (over: Partial<ClusterProblem>): ClusterProblem => ({
      severity: "critical",
      kind: "Pod",
      name: "missing-image",
      namespace: "cause-demo",
      reason: "ImagePullBackOff",
      detail: null,
      since: null,
      restarts: null,
      foldedPods: null,
      replaced: false,
      ...over,
    });
    const workload = { kind: "Deployment", name: "missing-image" };
    await wrap(
      <AttentionPanel
        attention={attentionFrom([
          row({
            kind: "Deployment",
            reason: "ProgressDeadlineExceeded",
            detail: {
              says: "podsCause",
              cause: pulled,
              pods: 1,
              of: 2,
              said: null,
            },
          }),
          row({
            name: "missing-image-1",
            workload,
            detail: { says: "cause", cause: pulled, by: null },
          }),
          row({
            name: "missing-image-2",
            reason: "CrashLoopBackOff",
            workload,
            detail: {
              says: "cause",
              cause: {
                says: "exits",
                container: "sidecar",
                restarts: 4,
                run: null,
                until: null,
                later: null,
              },
              by: null,
            },
          }),
        ])}
        pods={RUNNING}
        podsUnread={[]}
        nodes={[]}
        nodesKnown={true}
      />
    );

    const said = screen
      .getAllByTestId("attention-said")
      .map((line) => line.textContent ?? "");
    expect(said).toEqual([
      "Deployment missing-image · cause-demo: 1 of 2 pods: app cannot start (ImagePullBackOff).",
      "Pod missing-image-1: same cause",
      expect.stringMatching(/^Pod missing-image-2: sidecar restarted/),
    ]);
    expect(said[2]).not.toMatch(/cause-demo|same cause/);
  });
});

describe("what a row's fold already counted", () => {
  /**
   * Live, a failed Job's row read "2 failed pods: 2 of 2 pods: report exited",
   * and a lone pod its ReplicaSet had replaced read like one down now. Fails
   * if a row repeats a count its fold already said, drops one the fold does
   * not cover, or a lone replaced pod stops saying it was replaced, on the
   * panel or in Share.
   */
  it("counts the pods once and says a lone replaced pod was replaced", async () => {
    const exited: PodCause = {
      says: "exits",
      container: "report",
      restarts: 0,
      run: null,
      until: null,
      later: null,
    };
    const job = (name: string, of: number): ClusterProblem => ({
      severity: "critical",
      kind: "Job",
      name,
      namespace: "shop",
      reason: "BackoffLimitExceeded",
      detail: { says: "podsCause", cause: exited, pods: 2, of, said: null },
      since: null,
      restarts: null,
      foldedPods: 2,
      replaced: false,
    });
    const read = attentionFrom([
      job("reports-1", 2),
      job("reports-2", 3),
      {
        severity: "critical",
        kind: "Pod",
        name: "payments-rf746",
        namespace: "shop",
        reason: "Evicted",
        detail: { says: "said", text: "The node was low on resource: memory." },
        since: null,
        restarts: null,
        foldedPods: null,
        replaced: true,
      },
    ]);
    await wrap(
      <AttentionPanel
        attention={read}
        pods={RUNNING}
        podsUnread={[]}
        nodes={[]}
        nodesKnown={true}
      />
    );

    const said = screen
      .getAllByTestId("attention-said")
      .map((line) => line.textContent ?? "");
    expect(said[0]).toMatch(/^Job reports-1 · shop · 2 failed pods: report /);
    expect(said[1]).toMatch(
      /^Job reports-2 · shop · 2 failed pods: 2 of 3 pods: report /
    );
    expect(said[2]).toBe(
      "Pod payments-rf746 · shop · already replaced: The node was low on resource: memory."
    );
    const shared = attentionShare(read, t);
    const details =
      shared.body.type === "findings"
        ? shared.body.items.map((item) => item.detail)
        : [];
    expect(details[0]).toMatch(/^2 failed pods · report /);
    expect(details[1]).toMatch(/^2 failed pods · 2 of 3 pods: report /);
    expect(details[2]).toMatch(/^already replaced · The node was low/);
  });
});

describe("the reason on a problem row", () => {
  const stalled: ClusterProblem = {
    severity: "critical",
    kind: "Deployment",
    name: "cart",
    namespace: "shop",
    reason: "Stalled",
    detail: null,
    since: null,
    restarts: null,
    foldedPods: null,
    replaced: false,
  };

  /**
   * A Stalled Deployment's row read "Stalled" among Russian rows while its
   * list badge said "Застрял". Fails if the row goes back to the code, or
   * words a reason the cluster wrote.
   */
  it("words the app's own verdict in the reader's language", async () => {
    useLocaleStore.setState({ choice: "ru" });
    try {
      const { unmount } = await wrap(
        <AttentionPanel
          attention={attentionFrom([
            stalled,
            { ...stalled, kind: "Pod", name: "cart-0", reason: "OOMKilled" },
          ])}
          pods={RUNNING}
          podsUnread={[]}
          nodes={[]}
          nodesKnown={true}
        />
      );
      expect(screen.getByText("Застрял")).toBeInTheDocument();
      expect(screen.queryByText("Stalled")).toBeNull();
      expect(screen.getByText("OOMKilled")).toBeInTheDocument();
      unmount();
    } finally {
      useLocaleStore.setState({ choice: null });
    }
  });
});

describe("the Needs attention heading", () => {
  /**
   * Marco's team-checkout: the heading said "3" while the sidebar badge
   * said "3+" and the status bar "3 problems, not all checked" over the
   * same count. Fails if a count some kind went unread for heads the panel
   * without its "+" and the words the other surfaces use.
   */
  it("marks a count some kind went unread for as the floor it is", async () => {
    const attention = attentionFrom([problem, { ...problem, name: "cart" }], {
      services: {
        answered: [],
        unread: [
          { namespace: "team-checkout", code: "", message: "forbidden" },
        ],
      },
    });
    expect(attention.complete).toBe(false);
    const { unmount } = await wrap(
      <AttentionPanel
        attention={attention}
        pods={RUNNING}
        podsUnread={[]}
        nodes={[]}
        nodesKnown={true}
      />
    );
    expect(
      screen.getByText("2 · worst first · not all checked")
    ).toBeInTheDocument();
    unmount();
  });
});

describe("the Needs attention rows while the list changes", () => {
  const panel = (attention: Attention) => (
    <AttentionPanel
      attention={attention}
      pods={RUNNING}
      podsUnread={[]}
      nodes={[]}
      nodesKnown={true}
    />
  );
  const names = () =>
    screen
      .getAllByTestId("attention-said")
      .map((said) =>
        ["cart", "web", "api"].find((name) => said.textContent?.includes(name))
      );

  /**
   * During an incident the rows reordered every few seconds under a resting
   * pointer, and the page scrolled after the row it was on. Fails if a new
   * order is drawn while the pointer is on the list, if the list does not
   * say it is holding a change, or if it holds one after the pointer leaves.
   */
  it("keeps its order while the pointer is on it, says a change is waiting, and takes it when it leaves", async () => {
    const first = attentionFrom([
      { ...problem, name: "cart" },
      {
        ...problem,
        name: "web",
        since: new Date(Date.now() - 60_000).toISOString(),
      },
    ]);
    const next = attentionFrom([
      {
        ...problem,
        name: "cart",
        since: new Date(Date.now() - 120_000).toISOString(),
      },
      { ...problem, name: "web" },
      { ...problem, name: "api" },
    ]);
    const { rerender } = await wrap(panel(first));
    expect(names()).toEqual(["cart", "web"]);

    fireEvent.pointerMove(screen.getByTestId("attention-rows"));
    await rerender(
      panel(
        attentionFrom([
          { ...problem, name: "cart" },
          {
            ...problem,
            name: "web",
            since: new Date(Date.now() - 60_000).toISOString(),
          },
        ])
      )
    );
    expect(screen.getByTestId("attention-waiting")).toHaveTextContent("");

    await rerender(panel(next));
    expect(names()).toEqual(["cart", "web"]);
    expect(screen.getByTestId("attention-waiting")).toHaveTextContent(
      /shown when the pointer leaves the list/
    );

    fireEvent.pointerMove(document.body);
    await act(async () => {});
    expect(names()).toEqual(["web", "api", "cart"]);
    expect(screen.getByTestId("attention-waiting")).toHaveTextContent("");
  });

  /** Rows with the same key and severity still change, and so can a check that stays unread. */
  it("announces changed evidence, pending verdicts and failures under a resting pointer", async () => {
    const unread = {
      namespace: "shop",
      code: "NO_ANSWER",
      message: "timed out",
    };
    const base = attentionFrom([problem]);
    const first: Attention = {
      ...base,
      complete: false,
      checks: [{ kind: "Pod", state: "unread", unread: [unread] }],
    };
    const { rerender } = await wrap(panel(first));
    fireEvent.pointerMove(screen.getByTestId("attention-rows"));
    const waiting = () => screen.getByTestId("attention-waiting").textContent;
    const item = first.items[0];
    const check = first.checks[0];
    const changes: Partial<Attention>[] = [
      {
        items: [{ ...item, detail: { says: "said", text: "a later message" } }],
      },
      { items: [{ ...item, since: null }] },
      {
        items: [
          { ...item, since: new Date(Date.now() - 3_600_000).toISOString() },
        ],
      },
      { items: [{ ...item, restarts: 3 }] },
      {
        items: [
          { ...item, stale: true, lastKnown: { at: 2000, refused: false } },
        ],
      },
      { unconfirmed: [item] },
      { checks: [{ ...check, unread: [{ ...unread, namespace: "lab" }] }] },
      {
        checks: [
          { ...check, unread: [{ ...unread, code: "PERMISSION_DENIED" }] },
        ],
      },
      {
        checks: [
          { ...check, unread: [{ ...unread, message: "connection lost" }] },
        ],
      },
    ];
    for (const change of changes) {
      await rerender(panel({ ...first, ...change }));
      expect(waiting()).toMatch(/shown when the pointer leaves/);
      await rerender(
        panel({
          ...first,
          items: [{ ...item }],
          checks: [{ ...check, unread: [{ ...unread }] }],
        })
      );
      expect(waiting()).toBe("");
    }
    fireEvent.pointerMove(document.body);
  });

  /**
   * A column sized by the grid from its cells widened when a row came, and
   * WebKit kept every other row's height from before: a wrapped sentence
   * printed over the next row's name. Fails if a column goes back to being
   * sized by the grid, or if a measured one is narrower than its widest cell.
   */
  it("sizes its columns from the widest cell, never from the grid", async () => {
    const restarting: ClusterProblem = {
      ...problem,
      kind: "Pod",
      name: "api-1",
      reason: "Init:CreateContainerConfigError",
      restarts: 3,
    };
    const widths: Record<string, number> = { "2": 0, "4": 0, "5": 0, "6": 0 };
    const original = HTMLElement.prototype.getBoundingClientRect;
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      const col = this.dataset.col;
      if (!col) return original.call(this);
      const width =
        col === "2"
          ? (this.textContent?.length ?? 0) * 7
          : col === "5"
            ? 64
            : 30;
      widths[col] = Math.max(widths[col], width);
      return { ...original.call(this), width };
    };
    try {
      await wrap(panel(attentionFrom([problem, restarting])));
    } finally {
      HTMLElement.prototype.getBoundingClientRect = original;
    }
    const rows = screen.getByTestId("attention-rows");
    expect(rows.className).not.toMatch(
      /grid-cols-\[[^\]]*(auto|fit-content|min-content|max-content)/
    );
    for (const col of ["2", "4", "5", "6"])
      expect(rows.style.getPropertyValue(`--col-${col}`)).toBe(
        `${widths[col]}px`
      );
    expect(widths["2"]).toBeGreaterThan(0);
  });
});

describe("the Needs attention rows by keyboard", () => {
  /**
   * The footer promises "move". Fails if Down from the page does not land
   * on the first row, or Down and Up on a row do not reach its neighbours.
   */
  it("moves a focus between the rows with the arrow keys", async () => {
    const attention = attentionFrom([problem, { ...problem, name: "cart" }]);
    await wrap(
      <AttentionPanel
        attention={attention}
        pods={RUNNING}
        podsUnread={[]}
        nodes={[]}
        nodesKnown={true}
      />
    );
    const rows = [...document.querySelectorAll("div[role=link]")];
    expect(rows.length).toBeGreaterThan(1);
    const user = userEvent.setup();
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(rows[0]);
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(rows[1]);
    await user.keyboard("{ArrowUp}");
    expect(document.activeElement).toBe(rows[0]);
  });

  /**
   * A click on the canvas leaves focus on the main scroller, not the body.
   * Fails if Down from there scrolls the page instead of entering row one.
   */
  it("enters the first row from the main scroller too", async () => {
    const main = document.createElement("main");
    main.id = "main-content";
    main.tabIndex = -1;
    document.body.append(main);
    await wrap(
      <AttentionPanel
        attention={attentionFrom([problem, { ...problem, name: "cart" }])}
        pods={RUNNING}
        podsUnread={[]}
        nodes={[]}
        nodesKnown={true}
      />
    );
    main.focus();
    expect(document.activeElement).toBe(main);
    const user = userEvent.setup();
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(
      document.querySelector("div[role=link]")
    );
    main.remove();
  });

  /** Fails if Down typed into a field steals the focus to a row. */
  it("leaves Down alone while a control holds the focus", async () => {
    await wrap(
      <AttentionPanel
        attention={attentionFrom([problem])}
        pods={RUNNING}
        podsUnread={[]}
        nodes={[]}
        nodesKnown={true}
      />
    );
    const input = document.createElement("input");
    document.body.append(input);
    input.focus();
    const user = userEvent.setup();
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(input);
    input.remove();
  });
});

describe("the healthy line when the node read was refused", () => {
  const pods = RUNNING;

  /**
   * A namespace-scoped token cannot read the cluster's nodes, so "N of M
   * nodes ready" would be "0 of 0" — a healthy-looking lie. With the nodes
   * unknown the clause is left off entirely; deleting the `nodesKnown` guard
   * puts "0 of 0 nodes ready" back on a screen that just said "no access".
   */
  it("drops the nodes-ready clause when the nodes are unknown", async () => {
    const { queryByText, unmount } = await wrap(
      <AttentionPanel
        attention={attentionFrom([])}
        pods={pods}
        podsUnread={[]}
        nodes={[]}
        nodesKnown={false}
      />
    );
    expect(queryByText(/nodes ready/)).toBeNull();
    unmount();

    const known = await wrap(
      <AttentionPanel
        attention={attentionFrom([])}
        pods={pods}
        podsUnread={[]}
        nodes={[]}
        nodesKnown={true}
      />
    );
    expect(known.getByText(/nodes ready/)).toBeInTheDocument();
    known.unmount();
  });
});

describe("a scope one namespace of which refused its pods", () => {
  const refusedIn = (kind: string, plural: string) => ({
    kind,
    namespace: "team-blind",
    code: "PERMISSION_DENIED",
    message: `${plural} is forbidden: User "system:serviceaccount:team-checkout:marco" cannot list resource "${plural}" in API group "" in the namespace "team-blind"`,
  });
  const refusedPods = refusedIn("Pod", "pods");
  const overview = {
    counts: { pods: null, deployments: 1, nodes: null, jobs: null },
    pods: null,
    jobs: null,
    deployments: {
      read: [
        { reason: "Unavailable", count: 1, podsUnread: true, troubled: 0 },
      ],
      complete: true,
    },
    nodes: [],
    problems: [],
    problemsTruncated: 0,
    warningsShort: [],
    unconfirmed: [],
    unread: [refusedPods],
  } as unknown as ClusterOverview;

  /** Marco's team-checkout read in full beside team-blind, which refused its pods and Jobs. */
  const beside = {
    counts: { pods: null, deployments: 3, nodes: null, jobs: null },
    pods: {
      read: {
        running: 2,
        pending: 1,
        succeeded: 1,
        failed: 0,
        unknown: 0,
        crashLooping: 0,
        notReady: 0,
        ready: 2,
        terminating: 0,
        stuck: [{ reason: "CreateContainerConfigError", count: 1 }],
        starting: 0,
        troubled: 0,
      },
      complete: false,
    },
    jobs: { read: [{ reason: "Complete", count: 1 }], complete: false },
    deployments: {
      read: [
        { reason: "Ready", count: 1, podsUnread: false, troubled: 0 },
        { reason: "Unavailable", count: 2, podsUnread: false, troubled: 0 },
      ],
      complete: true,
    },
    nodes: [],
    problems: [],
    problemsTruncated: 0,
    warningsShort: [],
    unconfirmed: [],
    unread: [refusedPods, refusedIn("Job", "jobs")],
  } as unknown as ClusterOverview;

  /**
   * Marco's ledger: its pods refused, and the Deployments bar drew it red
   * "1 Unavailable" beside a list, a page and a peek drawing it grey with
   * the not-read mark. Fails if the census paints the controller's word in
   * its own colour, drops the mark, or Share's row loses either.
   */
  it("draws a verdict its pods left unconfirmed grey with the not-read mark", async () => {
    await wrap(<WorkloadsPanel overview={overview} scope="team-blind" />);
    const segment = screen.getByText("1 Unavailable").parentElement!;
    expect(segment).toHaveTextContent("1 Unavailable pods not read");
    expect(segment).toHaveClass("text-fg-fnt");
    expect(segment).not.toHaveClass("text-err");
    // The pods were refused, so the mark is the lock every refusal wears.
    expect(segment.querySelector("svg")).toHaveClass("lucide-lock");

    const rows = workloadsShare(overview, t).body;
    const deployments =
      rows.type === "facts"
        ? rows.rows.find((row) => row.label === "Deployments")
        : undefined;
    expect(deployments?.values).toEqual([
      {
        text: "1 Unavailable · pods not read",
        role: "neutral",
        unread: true,
      },
    ]);
  });

  /**
   * Marco's two namespaces: the overview was one refusal for both. Read,
   * the pods tile is the one that cannot state a total, and says where.
   * Fails if it prints a count, or the refusal loses its namespace.
   */
  it("leaves the pods tile without a total and names where it was refused", async () => {
    await wrap(
      <WorkloadsPanel overview={overview} scope="team-blind, team-checkout" />
    );

    expect(screen.getByText("Pods").parentElement).toHaveTextContent(
      "not read"
    );
    const where = screen.getByText("team-blind");
    expect(where).toHaveClass("inline-block");
    expect(where.parentElement).toHaveTextContent(/^in team-blind$/);
    expect(screen.getByText("Deployment").parentElement).toHaveTextContent("1");
  });

  /**
   * Marco with team-checkout and team-blind: the Pods and Jobs tiles said
   * "not read" and dropped team-checkout's 4 pods and its Job, which were
   * read. Fails if a tile draws what one namespace answered as nothing, or
   * as the scope's whole total with no word that team-blind was not read.
   */
  it("draws what the namespaces that answered hold and says where the rest was not read", async () => {
    await wrap(
      <WorkloadsPanel overview={beside} scope="team-checkout, team-blind" />
    );

    const pods = screen.getByText("Pods").closest("div")!.parentElement!;
    expect(pods).toHaveTextContent("4");
    expect(pods).toHaveTextContent("2 Running");
    expect(pods).toHaveTextContent("not read in team-blind");
    expect(pods).not.toHaveTextContent("not readable with this access");
    const jobs = screen.getByText("Job").closest("div")!.parentElement!;
    expect(jobs).toHaveTextContent("1 Complete");
    expect(jobs).toHaveTextContent("not read in team-blind");
    const deployments = screen
      .getByText("Deployments")
      .closest("div")!.parentElement!;
    expect(deployments).toHaveTextContent("3");
    expect(deployments).not.toHaveTextContent("team-blind");
    expect(screen.getAllByText("in team-blind")).toHaveLength(2);
  });

  /**
   * Marco in Russian at 1024: three tiles broke their not-read lines
   * mid-phrase, "не прочитано в пространстве / имён team-blind" and
   * "1 Unavailable · поды не / прочитаны". Fails if a tile can break inside
   * the where, or inside the count or its qualifier, rather than between
   * them.
   */
  it("wraps a tile's not-read words only between whole phrases", async () => {
    await wrap(
      <WorkloadsPanel overview={beside} scope="team-checkout, team-blind" />
    );
    for (const where of screen.getAllByText("in team-blind"))
      expect(where).toHaveClass("inline-block", "max-w-full");

    cleanup();
    await wrap(<WorkloadsPanel overview={overview} scope="team-blind" />);
    const count = screen.getByText("1 Unavailable");
    const qualifier = screen.getByText("pods not read");
    expect(count).toHaveClass("whitespace-nowrap");
    expect(qualifier).toHaveClass("whitespace-nowrap");
    expect(count.contains(qualifier)).toBe(false);
  });

  /**
   * A tile with nothing in the namespaces that answered said "none in
   * scope" while another namespace of the scope was never read. Fails if a
   * partial zero claims the scope.
   */
  it("says none where it could be read for a partial zero", async () => {
    await wrap(
      <WorkloadsPanel
        overview={
          {
            ...beside,
            jobs: { read: [], complete: false },
          } as ClusterOverview
        }
        scope="team-checkout, team-blind"
      />
    );

    const jobs = screen.getByText("Jobs").closest("div")!.parentElement!;
    expect(jobs).toHaveTextContent("none where it could be read");
    expect(jobs).not.toHaveTextContent("none in scope");
  });

  /**
   * Marco: the overall row was a red dot and the word "overall" with nothing
   * beside it once team-blind refused its pods. Fails if the line states
   * "0 of 0 pods ready" for pods nobody read, or says nothing at all.
   */
  it("says the pods went uncounted where nothing was counted", async () => {
    await wrap(
      <AttentionPanel
        attention={attentionFrom([], { overview } as Partial<AttentionInputs>)}
        pods={null}
        podsUnread={[refusedPods]}
        nodes={[]}
        nodesKnown={false}
      />
    );
    const overall = screen.getByTestId("attention-overall");
    expect(overall).not.toHaveTextContent(/pods ready/);
    expect(overall).toHaveTextContent("pods not counted in team-blind");
    const unchecked = screen.getByTestId("attention-unchecked");
    expect(unchecked).toHaveTextContent("Pods");
    expect(unchecked).toHaveTextContent("list is forbidden in team-blind");
  });

  /**
   * Marco's team-blind Share: the dialog said "Needs attention 0" and "Not
   * read 0" while the file listed ledger and every refused kind under Needs
   * attention, with no Not checked, a plain circle for ledger's not-read
   * eye, and "Everything this report names was read" at its end. Fails if
   * the file's Needs attention, Not checked and Not read stop being the
   * screen's, or stop agreeing with the counts the dialog reads off them.
   */
  it("hands Share its Needs attention, its Not checked and what it could not read as the screen draws them", () => {
    const said = {
      ...overview,
      unread: [refusedPods, refusedIn("Job", "jobs")],
      unconfirmed: [
        {
          severity: "critical",
          kind: "Deployment",
          name: "ledger",
          namespace: "team-blind",
          reason: "Unavailable",
          detail: null,
          since: null,
          restarts: null,
          foldedPods: null,
          replaced: false,
        },
      ],
    } as unknown as ClusterOverview;
    const attention = attentionFrom([], {
      overview: said,
    } as Partial<AttentionInputs>);

    const problems = attentionShare(attention, t);
    expect(problems.count).toBe(0);
    expect(problems.body).toEqual({
      type: "text",
      text: "no problems found · not all checked",
    });

    const unchecked = uncheckedShare(attention, t)!;
    expect(unchecked.title).toBe("Not checked");
    const items =
      unchecked.body.type === "findings" ? unchecked.body.items : [];
    expect(unchecked.count).toBe(items.length);
    expect(items[0]).toMatchObject({
      title: "its controller says Unavailable; its pods were not read",
      ref: { kind: "Deployment", stem: "ledger" },
      mark: "notRead",
    });
    const refused = items.slice(1);
    expect(refused.map((item) => item.title)).toEqual(
      expect.arrayContaining([
        "Pods: list is forbidden in team-blind",
        "Jobs: list is forbidden in team-blind",
      ])
    );
    expect(refused.every((item) => item.mark === "refused")).toBe(true);
    expect(unreadLines([problems, unchecked])).toEqual(
      refused.map((item) => item.title)
    );
  });

  /**
   * Marco's team-blind Overview said "nothing found in what could be
   * checked" while ledger's controller had said Unavailable for hours, its
   * pods refused. Fails if that verdict vanishes from Needs attention, is
   * counted as a problem nobody could confirm, or draws its kind's mark
   * twice ("≋≋ api").
   */
  it("names a workload its controller calls Unavailable under Not checked, uncounted", async () => {
    const said = {
      ...overview,
      unconfirmed: [
        {
          severity: "critical",
          kind: "Deployment",
          name: "ledger",
          namespace: "team-blind",
          reason: "Unavailable",
          detail: {
            says: "said",
            text: "Deployment does not have minimum availability.",
          },
          since: new Date(Date.now() - 3 * 3_600_000).toISOString(),
          restarts: null,
          foldedPods: null,
          replaced: false,
        },
      ],
    } as unknown as ClusterOverview;
    await wrap(
      <AttentionPanel
        attention={attentionFrom([], {
          overview: said,
        } as Partial<AttentionInputs>)}
        pods={null}
        podsUnread={[refusedPods]}
        nodes={[]}
        nodesKnown={false}
      />
    );
    expect(
      screen.getByText("no problems found · not all checked")
    ).toBeInTheDocument();
    const row = screen.getByTestId("attention-unconfirmed");
    expect(row).toHaveTextContent("ledger");
    expect(row).toHaveTextContent(
      "its controller has said Unavailable for 3h; its pods were not read"
    );
    expect(screen.getByTestId("attention-unchecked")).toContainElement(row);
    expect(row.querySelectorAll("svg:not(.lucide-eye-off)")).toHaveLength(1);
  });

  /**
   * Marco's "Unavailable for 22s" stood still between polls, ten seconds at a
   * time, while the condition aged. Fails if the age is read once per payload
   * instead of from the clock.
   */
  it("ticks a verdict's age with the clock between payloads", async () => {
    vi.useFakeTimers();
    try {
      const said = {
        ...overview,
        unconfirmed: [
          {
            severity: "critical",
            kind: "Deployment",
            name: "ledger",
            namespace: "team-blind",
            reason: "Unavailable",
            detail: null,
            since: new Date(Date.now() - 20_000).toISOString(),
            restarts: null,
            foldedPods: null,
            replaced: false,
          },
        ],
      } as unknown as ClusterOverview;
      await wrap(
        <AttentionPanel
          attention={attentionFrom([], {
            overview: said,
          } as Partial<AttentionInputs>)}
          pods={null}
          podsUnread={[refusedPods]}
          nodes={[]}
          nodesKnown={false}
        />
      );
      const row = screen.getByTestId("attention-unconfirmed");
      expect(row).toHaveTextContent("Unavailable for 20s");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_000);
      });
      expect(row).toHaveTextContent("Unavailable for 25s");
    } finally {
      vi.useRealTimers();
    }
  });

  /**
   * Marco in Russian at 1080: the overall row ended "в пространстве имён
   * team-" and "blind" began the next line. Fails if a namespace in the
   * overall row or in Not checked can break inside.
   */
  it("never breaks a namespace inside the overall row or Not checked", async () => {
    await wrap(
      <AttentionPanel
        attention={attentionFrom([], { overview } as Partial<AttentionInputs>)}
        pods={null}
        podsUnread={[refusedPods]}
        nodes={[]}
        nodesKnown={false}
      />
    );
    for (const id of ["attention-overall", "attention-unchecked"])
      expect(
        within(screen.getByTestId(id)).getByText("team-blind")
      ).toHaveClass("inline-block");
  });

  /**
   * Marco's Not checked block read "нет права на list", half Russian and
   * half API. Fails if the Russian line loses the verb as the API spells it,
   * or the verb stops reading as a term.
   */
  it("names the refused verb as the API spells it, inside a Russian sentence", async () => {
    useLocaleStore.setState({ choice: "ru" });
    try {
      await wrap(
        <AttentionPanel
          attention={attentionFrom([], {
            overview,
          } as Partial<AttentionInputs>)}
          pods={null}
          podsUnread={[refusedPods]}
          nodes={[]}
          nodesKnown={false}
        />
      );
      const unchecked = screen.getByTestId("attention-unchecked");
      expect(unchecked).toHaveTextContent(
        "запрос list запрещён в пространстве имён team-blind"
      );
      expect(within(unchecked).getAllByText("list")[0]).toHaveClass(
        "font-mono"
      );
    } finally {
      useLocaleStore.setState({ choice: null });
    }
  });

  /**
   * Sam's Overview said "8 of 15 pods ready" above a Workloads card saying
   * "6 Running · 3 Crash-looping", both read at one moment: two of the
   * crash-loopers were up between crashes. Fails if the row leaves the
   * reader to guess why the two numbers differ, or says so when they agree.
   */
  it("says how many of the ready pods are only up between crashes", async () => {
    const shop = (ready: number): Census<PodComposition> => ({
      read: {
        running: 9,
        pending: 2,
        succeeded: 0,
        failed: 4,
        unknown: 0,
        crashLooping: 3,
        notReady: 0,
        ready,
        terminating: 0,
        stuck: [{ reason: "ImagePullBackOff", count: 1 }],
        starting: 0,
        troubled: 0,
      },
      complete: true,
    });
    const row = async (ready: number) => {
      cleanup();
      await wrap(
        <AttentionPanel
          attention={attentionFrom([])}
          pods={shop(ready)}
          podsUnread={[]}
          nodes={[]}
          nodesKnown={false}
        />
      );
      return screen.getByTestId("attention-overall");
    };

    expect(await row(8)).toHaveTextContent(
      "8 of 15 pods ready, 2 of them only between crashes (3 Crash-looping,"
    );
    expect(await row(6)).not.toHaveTextContent(/between crashes/);
  });

  /**
   * Fails if the overall row states the pods team-checkout answered as the
   * scope's, or drops them because team-blind refused.
   */
  it("states the pods it counted and where it could not count", async () => {
    await wrap(
      <AttentionPanel
        attention={attentionFrom([], {
          overview: beside,
        } as Partial<AttentionInputs>)}
        pods={beside.pods}
        podsUnread={[refusedPods]}
        nodes={[]}
        nodesKnown={false}
      />
    );
    const overall = screen.getByTestId("attention-overall");
    expect(overall).toHaveTextContent(
      "2 of 4 pods ready (1 CreateContainerConfigError, 1 Completed)"
    );
    expect(overall).toHaveTextContent("pods not counted in team-blind");
  });

  /**
   * Marco in Russian at 1024: the overall row ended "(1
   * CreateContainerConfigErr..." with team-blind's not-counted words cut off,
   * and Lena read "4 F…" for 4 Failed. Fails if anything on the row can cut,
   * or a count stops being held together with its words and its punctuation.
   */
  it("keeps every count on the overall row whole and breaks the line between them", async () => {
    await wrap(
      <AttentionPanel
        attention={attentionFrom([], {
          overview: beside,
        } as Partial<AttentionInputs>)}
        pods={beside.pods}
        podsUnread={[refusedPods]}
        nodes={[]}
        nodesKnown={false}
      />
    );
    const overall = screen.getByTestId("attention-overall");
    expect(overall.querySelector(".truncate")).toBeNull();
    expect(screen.getByText("(1 CreateContainerConfigError,")).toHaveClass(
      "whitespace-nowrap"
    );
    expect(screen.getByText("1 Completed)")).toHaveClass("whitespace-nowrap");
    const qualifier = within(overall).getByText("team-blind").parentElement!;
    expect(qualifier).toHaveTextContent(/^pods not counted in team-blind$/);
    expect(qualifier.closest(".truncate, .whitespace-nowrap")).toBeNull();
  });

  /** Share said "could not be read" for a refusal, and nowhere said where. */
  it("hands Share the refusal and where, and no pods row with a total", () => {
    const attention = attentionFrom([], {
      overview,
    } as Partial<AttentionInputs>);
    const unchecked = uncheckedShare(attention, t);
    const findings =
      unchecked?.body.type === "findings" ? unchecked.body.items : [];
    expect(findings.map((finding) => finding.title)).toContain(
      "Pods: list is forbidden in team-blind"
    );

    const workloads = workloadsShare(overview, t);
    const rows = workloads.body.type === "facts" ? workloads.body.rows : [];
    expect(rows.find((row) => row.label === "Pods")?.values).toEqual([
      { text: t("share", "scrNotReadable") },
      { text: "in team-blind", quiet: true },
    ]);
  });

  /** Fails if Share drops what was read, or files it as the scope's whole. */
  it("hands Share what was read and where the rest was not", () => {
    const workloads = workloadsShare(beside, t);
    const rows = workloads.body.type === "facts" ? workloads.body.rows : [];
    expect(rows.find((row) => row.label === "Jobs")?.values).toEqual([
      { text: "1 Complete", role: "ok" },
      { text: "not read in team-blind", quiet: true },
    ]);
  });
});

describe("the Deployments tile", () => {
  /**
   * Dana: the tile said "4 Unavailable" beside a list that called one of
   * them Stalled; then everything not flagged, Progressing, Idle and Paused
   * too, sat under "Available". Fails if two words the list prints share a
   * segment, or a segment leaves the list's colour.
   */
  it("counts every Deployment under the word the list prints", () => {
    const segments = deploymentSegments(
      [
        { reason: "Idle", count: 2, podsUnread: false, troubled: 0 },
        { reason: "Stalled", count: 1, podsUnread: false, troubled: 0 },
        { reason: "Ready", count: 4, podsUnread: false, troubled: 0 },
        { reason: "Progressing", count: 1, podsUnread: false, troubled: 0 },
        { reason: "Paused", count: 1, podsUnread: false, troubled: 0 },
        { reason: "Unavailable", count: 2, podsUnread: false, troubled: 0 },
        { reason: "Degraded", count: 1, podsUnread: false, troubled: 0 },
      ],
      t
    );

    expect(segments).toEqual([
      { label: "Ready", count: 4, tone: "ok" },
      { label: "Progressing", count: 1, tone: "pending" },
      { label: "Paused", count: 1, tone: "warn" },
      { label: "Idle", count: 2, tone: "neutral" },
      { label: "Degraded", count: 1, tone: "warn" },
      { label: "Unavailable", count: 2, tone: "err" },
      { label: "Stalled", count: 1, tone: "err" },
    ]);
  });

  /**
   * The Jobs tile said Active where the Jobs list says Running, and folded
   * Retrying, Suspended and Pending into it. Fails if a list word is lost.
   */
  it("counts Jobs under the words the Jobs list prints", () => {
    expect(
      jobSegments(
        [
          { reason: "Complete", count: 3, eventsUnread: false },
          { reason: "Retrying", count: 1, eventsUnread: false },
          { reason: "Running", count: 2, eventsUnread: false },
        ],
        t
      ).map(({ label, count }) => `${count} ${label}`)
    ).toEqual(["2 Running", "1 Retrying", "3 Complete"]);
  });

  /**
   * A Job waiting for pods is told from one the cluster refuses them only by
   * a Warning event: with those unread the tile counted it Pending like any
   * other. Fails if such a Job is counted with the ones whose events were
   * read, or drawn without the not-read mark.
   */
  it("counts a Pending Job whose events were not read apart, marked not read", () => {
    expect(
      jobSegments(
        [
          { reason: "Pending", count: 2, eventsUnread: false },
          { reason: "Pending", count: 1, eventsUnread: true },
        ],
        t
      )
    ).toEqual([
      { label: "Pending", count: 2, tone: "pending" },
      {
        label: "Pending",
        qualifier: "events not read",
        count: 1,
        tone: "neutral",
        unread: true,
      },
    ]);
  });
});

describe("the census legend in Russian", () => {
  const flagged = (reason: string): ClusterProblem => ({
    ...problem,
    kind: "Deployment",
    reason,
    severity: "critical",
  });
  const overview = {
    counts: { deployments: 8, nodes: 1, jobs: 0 },
    pods: RUNNING,
    jobs: null,
    deployments: {
      read: [
        { reason: "Ready", count: 2, podsUnread: false, troubled: 0 },
        { reason: "Idle", count: 2, podsUnread: false, troubled: 0 },
        { reason: "Stalled", count: 1, podsUnread: false, troubled: 0 },
        { reason: "Degraded", count: 2, podsUnread: false, troubled: 0 },
        { reason: "Unavailable", count: 1, podsUnread: false, troubled: 0 },
      ],
      complete: true,
    },
    nodes: [],
    problems: [
      flagged("Stalled"),
      flagged("Degraded"),
      flagged("Degraded"),
      flagged("Unavailable"),
    ],
    problemsTruncated: 0,
    warningsShort: [],
    unconfirmed: [],
    unread: [],
  } as unknown as ClusterOverview;
  const ru: T = (section, key, values) => translate("ru", section, key, values);

  /**
   * Lena switched to Russian and the Overview census still read "1 Stalled"
   * and "2 Degraded"; then Marco's read "1 Ready  1 застрял  1 Unavailable".
   * Every rollout word is the app's verdict, none a value a Deployment's
   * status holds. Fails if any goes back to the English code.
   */
  it("words every rollout verdict in the reader's language", async () => {
    useLocaleStore.setState({ choice: "ru" });
    try {
      await wrap(<WorkloadsPanel overview={overview} scope="prod" />);
      const legend = screen.getByText("2 деградировали").parentElement;
      expect(
        Array.from(legend?.children ?? []).map((item) => item.textContent)
      ).toEqual([
        "2 готовы",
        "2 простаивают",
        "2 деградировали",
        "1 недоступен",
        "1 застрял",
      ]);
      expect(
        screen.queryByText(/Ready|Stalled|Degraded|Unavailable/)
      ).toBeNull();
    } finally {
      useLocaleStore.setState({ choice: null });
    }
  });

  /** Share draws the same segments, so it must not keep the English the screen lost. */
  it("hands Share the same words the legend draws", () => {
    const section = workloadsShare(overview, ru);
    const rows = section.body.type === "facts" ? section.body.rows : [];
    const deployments = rows.find((row) => row.label === "Deployments");
    expect(deployments?.values.map((value) => value.text)).toEqual([
      "2 готовы",
      "2 простаивают",
      "2 деградировали",
      "1 недоступен",
      "1 застрял",
    ]);
  });

  /**
   * A Job word worded by `ownStatusWord` for the badge but without a counted
   * form would print its English code in the legend beside Russian ones.
   * Fails the day that happens.
   */
  it("has a counted word for every Job word the app words", () => {
    const unworded = Object.keys(JOB).filter(
      (code) =>
        ownStatusWord(code, ru) !== undefined &&
        ownCountedWord(code, 2, ru) === undefined
    );
    expect(unworded).toEqual([]);
  });

  /** Russian counts take three forms; one form for all would print "5 застрял". */
  it.each([
    [1, "застрял"],
    [2, "застряли"],
    [5, "застряли"],
    [21, "застрял"],
  ])("agrees with %i in number", (n, word) => {
    expect(rolloutCountedWord("Stalled", n, ru)).toBe(word);
  });
});

describe("what the panels offer Share", () => {
  /** Deleting the severity mapping breaks this: a critical problem would
   *  read the same colour as a warning one in a shared report. */
  it("carries each problem as a finding with a ref and the truncated tail", () => {
    const attention = attentionFrom([
      problem,
      { ...problem, severity: "critical", reason: "CrashLoop" },
    ]);
    const section = attentionShare({ ...attention, total: 4 }, t);
    expect(section.count).toBe(4);
    expect(section.body.type).toBe("findings");
    const items = section.body.type === "findings" ? section.body.items : [];
    expect(items[0]).toMatchObject({ title: "CrashLoop", role: "err" });
    expect(items[1]).toMatchObject({
      title: "ScalingReplicaSet",
      role: "warn",
      ref: { kind: "Deployment", stem: "meshed-demo" },
    });
    expect(items[2]?.title).toContain("2");
  });

  /**
   * A report that dropped what was not checked would read as a clean bill,
   * and one calling a refusal a failure would disagree with the panel.
   */
  it("names a kind the list could not read as a finding of its own", () => {
    const section = uncheckedShare(
      attentionFrom([], {
        autoscalers: { data: undefined, error: new Error("forbidden") },
      }),
      t
    );
    const items = section?.body.type === "findings" ? section.body.items : [];
    expect(items).toEqual([
      expect.objectContaining({
        title: "HorizontalPodAutoscalers: refused across the cluster",
        detail: "forbidden",
        role: "neutral",
        mark: "refused",
      }),
    ]);
  });

  /** A refused node count must not be read as zero Nodes; deleting the null
   *  guard turns "could not read" into a plain "None". */
  it("says a refused count could not be read instead of drawing it as none", () => {
    const overview = {
      counts: { deployments: 1, nodes: null, jobs: 0 },
      pods: RUNNING,
      jobs: null,
      nodes: [],
      problems: [],
      unread: [],
    } as unknown as ClusterOverview;
    const section = workloadsShare(overview, t);
    expect(section.body.type).toBe("facts");
    const rows = section.body.type === "facts" ? section.body.rows : [];
    const nodesRow = rows.find((row) => row.label === "Nodes");
    expect(nodesRow?.values[0]).toMatchObject({ text: "Could not be read" });
  });

  it("draws one table row per node, coloured by readiness", () => {
    const nodes: NodeSummary[] = [
      {
        name: "node-a",
        ready: true,
        schedulable: true,
        roles: ["control-plane"],
        podCount: 4,
        podCapacity: 110,
        cpu: { requested: 0, allocatable: 0, usage: null },
        memory: { requested: 0, allocatable: 0, usage: null },
      },
      {
        name: "node-b",
        ready: false,
        schedulable: true,
        roles: [],
        podCount: 0,
        podCapacity: null,
        cpu: { requested: 0, allocatable: 0, usage: null },
        memory: { requested: 0, allocatable: 0, usage: null },
      },
    ];
    const section = nodesShare(nodes, "1.31.0", t);
    expect(section.body.type).toBe("table");
    const rows = section.body.type === "table" ? section.body.rows : [];
    expect(rows[0].cells[1]).toMatchObject({ text: "Ready", role: "ok" });
    expect(rows[1].cells[1]).toMatchObject({ text: "NotReady", role: "err" });
  });

  /** A node is still listed when the cluster did not let us count its pods, with or without a capacity. */
  it("shares unread pod counts as unread on each node", () => {
    const pressure = { requested: 0, allocatable: 0, usage: null };
    const nodes = [110, null].map((podCapacity, i) => ({
      name: "node-" + i,
      ready: true,
      schedulable: true,
      roles: [],
      podCount: null,
      podCapacity,
      cpu: pressure,
      memory: pressure,
    }));
    const section = nodesShare(nodes, undefined, t);
    const rows = section.body.type === "table" ? section.body.rows : [];
    expect(rows.map((row) => row.cells[3].text)).toEqual([
      "pods not read",
      "pods not read",
    ]);
  });

  /** The events body carries the object a warning is about; deleting the ref
   *  breaks the one link this row has back into the cluster. */
  it("carries the warned object as the event row's ref", () => {
    const section = warningsShare([warning], [], t);
    expect(section.body.type).toBe("events");
    const rows = section.body.type === "events" ? section.body.rows : [];
    expect(rows[0]).toMatchObject({
      reason: "ScalingReplicaSet",
      ref: { kind: "Deployment", stem: "meshed-demo" },
    });
  });

  /**
   * Every other time in the file is UTC and says so; "+12 since 14:05" was
   * the sender's local clock with no zone, three hours after the UTC stamp
   * of the last occurrence it is meant to precede. Fails if the file prints
   * the start of the older repeats in anything but UTC with the zone named.
   */
  it("says since when the older repeats ran in UTC, zone named", () => {
    const section = warningsShare(
      [
        {
          ...warning,
          older: { count: 12, since: "2026-11-12T11:05:00Z" },
        },
      ],
      [],
      t
    );
    const rows = section.body.type === "events" ? section.body.rows : [];
    expect(rows[0].older).toBe("+12 since 2026-11-12 11:05 UTC");
  });

  /** Fails if the shared file says nothing of an events list not read, or says a refused one and a failed one alike. */
  it("marks the section unread with why the events list was not read", () => {
    expect(warningsShare([], [], t).unread).toBeNull();
    expect(warningsShare([], [REFUSED_IN_STAGING], t).unread).toBe(
      "Warning events: list is forbidden in staging. Warnings may be missing here."
    );
    const failed: EventsShort = {
      why: "failed",
      namespace: "prod",
      code: "KUBE_API_ERROR",
      message: "etcdserver: request timed out",
    };
    expect(warningsShare([], [failed], t).unread).toBe(
      "Warning events: could not be read in prod. Warnings may be missing here."
    );
  });

  /**
   * One namespace refused its events, or the page cap was hit: the screen
   * draws the notice and then every warning it did read, and the file kept
   * the notice and dropped the warnings. Fails if a short read with rows
   * stops carrying them, or carries them without saying it was short.
   */
  it("keeps the warnings it did read under the notice when the read was short", () => {
    const section = warningsShare([warning], [REFUSED_IN_STAGING], t);
    expect(section.unread).toBeNull();
    expect(section.partial).toBe(
      "Warning events: list is forbidden in staging. Warnings may be missing here."
    );
    expect(section.body).toMatchObject({
      type: "events",
      rows: [{ reason: "ScalingReplicaSet" }],
    });
    expect(unreadLines([section])).toHaveLength(1);
  });
});

describe("what Needs attention says it checked", () => {
  const panel = (attention: Attention, pods: PodComposition = RUNNING.read) =>
    wrap(
      <AttentionPanel
        attention={attention}
        pods={{ read: pods, complete: true }}
        podsUnread={[]}
        nodes={[]}
        nodesKnown={true}
      />
    );

  /**
   * Sam's `net`: the Services could not be looked at and the panel said
   * "nothing broken". A refused kind is named with the cluster's reason, and
   * the empty list is "no problems found · not all checked", never
   * "nothing needs attention". Fails if the refused branch is folded into read.
   */
  it("never says nothing needs attention beside a kind it was refused", async () => {
    const refused = attentionFrom([], {
      services: {
        answered: [],
        unread: [
          {
            namespace: "net",
            code: "PERMISSION_DENIED",
            message:
              'services is forbidden: User "sam" cannot list resource "services" in API group "" in the namespace "net"',
          },
        ],
      },
    });
    expect(refused.complete).toBe(false);

    const { container } = await panel(refused);

    expect(container).not.toHaveTextContent("nothing needs attention");
    expect(container).toHaveTextContent("no problems found · not all checked");
    const unchecked = screen.getByTestId("attention-unchecked");
    expect(unchecked).toHaveTextContent("Services");
    expect(unchecked).toHaveTextContent("list is forbidden in net");
    expect(unchecked.querySelector("[title]")?.getAttribute("title")).toBe(
      'services is forbidden: User "sam" cannot list resource "services" in API group "" in the namespace "net"'
    );
    expect(screen.getByTestId("attention-summary")).not.toHaveTextContent(
      "Healthy"
    );
  });

  /**
   * Marco's Overview: `refused in team-checkout: Kubernetes API error:
   * ApiError: daemonsets.apps is forbidden: User "system:serviceaccount:…`,
   * cut mid-word. A refusal reads as the verb and the scope refused; the
   * server's sentence is on hover. Fails if the sentence is printed in the
   * row again, or a cluster-wide refusal loses its scope.
   */
  it("says what was refused and where, with the server's sentence on hover", async () => {
    const said = (resource: string, where: string) =>
      `${resource} is forbidden: User "system:serviceaccount:team-checkout:marco" cannot list resource "${resource.split(".")[0]}" in API group "${resource.split(".").slice(1).join(".")}" ${where}`;
    const daemonsets = said(
      "daemonsets.apps",
      'in the namespace "team-checkout"'
    );
    const nodes = said("nodes", "at the cluster scope");
    await panel(
      attentionFrom([], {
        overview: {
          problems: [],
          problemsTruncated: 0,
          warningsShort: [],
          unconfirmed: [],
          unread: [
            {
              kind: "DaemonSet",
              namespace: "team-checkout",
              code: "PERMISSION_DENIED",
              message: daemonsets,
            },
            {
              kind: "Node",
              namespace: null,
              code: "PERMISSION_DENIED",
              message: nodes,
            },
          ],
        } as unknown as ClusterOverview,
      })
    );

    const unchecked = screen.getByTestId("attention-unchecked");
    expect(unchecked).toHaveTextContent("list is forbidden in team-checkout");
    expect(unchecked).toHaveTextContent("list is forbidden across the cluster");
    expect(unchecked).not.toHaveTextContent(
      /forbidden:|cannot list|ApiError|Kubernetes API error/
    );
    const hovers = [...unchecked.querySelectorAll("[title]")].map((at) =>
      at.getAttribute("title")
    );
    expect(hovers).toEqual(expect.arrayContaining([daemonsets, nodes]));
  });

  /** Still reading is its own state: not refused, and not a clean answer either. */
  it("says a kind is still being read rather than calling the scope clean", async () => {
    const { container } = await panel(
      attentionFrom([], {
        claims: { data: undefined, error: null },
      })
    );

    expect(container).not.toHaveTextContent("nothing needs attention");
    const unchecked = screen.getByTestId("attention-unchecked");
    expect(unchecked).toHaveTextContent("PVCs");
    expect(unchecked).toHaveTextContent("still reading");
    expect(screen.getByTestId("attention-summary")).toHaveTextContent(
      "not all checked"
    );
  });

  /**
   * Lena's Job, its pods refused by a quota, is told from one still waiting
   * only by a Warning event. Fails if events read short of their end leave
   * the panel saying everything was checked, or are worded as a failed read.
   */
  it("names the warning events as not read in full, and is then not all checked", async () => {
    const { container } = await panel(
      attentionFrom([], {
        overview: {
          problems: [],
          problemsTruncated: 0,
          warningsShort: [{ why: "capped", namespace: null }],
          unconfirmed: [],
          unread: [],
        } as unknown as ClusterOverview,
      })
    );

    expect(container).not.toHaveTextContent("nothing needs attention");
    const unchecked = screen.getByTestId("attention-unchecked");
    expect(unchecked).toHaveTextContent("Events");
    expect(unchecked).toHaveTextContent("not read in full");
    expect(unchecked).not.toHaveTextContent("could not be read");
    expect(screen.getByTestId("attention-summary")).toHaveTextContent(
      "not all checked"
    );
  });

  /**
   * A token denied the events list in one namespace read "not read in full"
   * with no lock, the words of a list cut at its page cap. Fails if the
   * refusal is not said as one with its namespace and its lock, or if a list
   * cut short in another namespace is folded into that row.
   */
  it("says a refused events list as refused, apart from one cut short", async () => {
    await panel(
      attentionFrom([], {
        overview: {
          problems: [],
          problemsTruncated: 0,
          warningsShort: [
            REFUSED_IN_STAGING,
            { why: "capped", namespace: "prod" },
          ],
          unconfirmed: [],
          unread: [],
        } as unknown as ClusterOverview,
      })
    );

    const rows = within(screen.getByTestId("attention-unchecked")).getAllByRole(
      "listitem"
    );
    expect(rows.map((row) => row.textContent)).toEqual([
      "Eventslist is forbidden in staging",
      "Eventsnot read in full in prod",
    ]);
    expect(rows[0].querySelector("svg")).toHaveClass("lucide-lock");
    expect(rows[1].querySelector("svg")).not.toHaveClass("lucide-lock");
  });

  /** The one state that earns the words, and the only one with a green dot. */
  it("says nothing needs attention only when every kind was read clean", async () => {
    const { container } = await panel(attentionFrom([]));

    expect(container).toHaveTextContent("nothing needs attention");
    expect(screen.queryByTestId("attention-unchecked")).toBeNull();
    const summary = screen.getByTestId("attention-summary");
    expect(summary).toHaveTextContent("Healthy");
    expect(summary.querySelector(".bg-ok")).not.toBeNull();
  });

  /**
   * Dana: a green "Healthy, 5 of 13 pods running" under six red rows. The
   * line counts pods without a verdict word, says what the rest are doing,
   * and its dot is the worst row's. Fails if "Healthy" or green comes back.
   */
  it("counts pods neutrally and wears the worst row's tone while problems stand", async () => {
    await panel(attentionFrom([{ ...problem, severity: "critical" }]), {
      running: 6,
      pending: 3,
      succeeded: 2,
      failed: 2,
      unknown: 0,
      crashLooping: 1,
      notReady: 0,
      ready: 5,
      terminating: 0,
      stuck: [],
      starting: 0,
      troubled: 0,
    });

    const summary = screen.getByTestId("attention-summary");
    expect(summary).not.toHaveTextContent("Healthy");
    expect(summary).toHaveTextContent("5 of 13 pods ready");
    expect(summary).toHaveTextContent(
      "(1 Crash-looping, 3 Pending, 2 Failed, 2 Completed)"
    );
    expect(summary.querySelector(".bg-err")).not.toBeNull();
    expect(summary.querySelector(".bg-ok")).toBeNull();
  });

  /**
   * Dana's shop: "6 of 14 pods running" while kubectl had 5 ready, the
   * sixth a search pod `Running` and `0/1`, its readiness probe failing.
   * Fails if a pod up and not ready is counted with the ones serving.
   */
  it("counts a pod up and not ready apart from the ones serving", async () => {
    await panel(attentionFrom([{ ...problem, severity: "critical" }]), {
      running: 9,
      pending: 1,
      succeeded: 0,
      failed: 4,
      unknown: 0,
      crashLooping: 3,
      notReady: 1,
      ready: 5,
      terminating: 0,
      stuck: [],
      starting: 0,
      troubled: 0,
    });

    const summary = screen.getByTestId("attention-summary");
    expect(summary).toHaveTextContent("5 of 14 pods ready");
    expect(summary).toHaveTextContent(
      "(1 NotReady, 3 Crash-looping, 1 Pending, 4 Failed)"
    );
  });

  /**
   * Sam's old big-pull pod kept Ready while it terminated, and the bar drew
   * it in the green Running segment. Fails if a pod being deleted is drawn
   * as one serving, or goes unsaid beside them.
   */
  it("says a pod being deleted is terminating, apart from the ones serving", async () => {
    await panel(attentionFrom([{ ...problem, severity: "critical" }]), {
      running: 2,
      pending: 0,
      succeeded: 0,
      failed: 0,
      unknown: 0,
      crashLooping: 0,
      notReady: 0,
      ready: 1,
      terminating: 1,
      stuck: [],
      starting: 0,
      troubled: 0,
    });

    const summary = screen.getByTestId("attention-summary");
    expect(summary).toHaveTextContent("1 of 2 pods ready");
    expect(summary).toHaveTextContent("(1 Terminating)");
  });

  /**
   * Sam's Overview read "3 of 15 pods ready" while kubectl had 6 ready.
   * Fails if the line counts ready anything but the pods whose Ready
   * condition is true, as kubectl does.
   */
  it("counts ready the pods kubectl counts ready", async () => {
    await panel(attentionFrom([{ ...problem, severity: "critical" }]), {
      running: 3,
      pending: 0,
      succeeded: 0,
      failed: 0,
      unknown: 0,
      crashLooping: 1,
      notReady: 0,
      ready: 3,
      terminating: 0,
      stuck: [],
      starting: 0,
      troubled: 0,
    });

    expect(screen.getByTestId("attention-summary")).toHaveTextContent(
      "3 of 3 pods ready"
    );
  });

  /**
   * Sam's big-pull, placed and pulling its image: the Pods tile and the
   * overall line said "Pending" in amber while its page and its Deployment
   * said coming up in blue, and the Deployments tile drew Progressing grey.
   * Fails if a pod still inside its wait is counted with the ones past it,
   * or either tile draws coming up in another colour than the badges do.
   * Sam then read "Starting" here for the pod its page and the Pods list
   * call Pending; fails if the tile or the line drops the phase they print.
   */
  it("counts a pod still inside its wait as Pending and starting, apart from the rest", async () => {
    const pods: PodComposition = {
      running: 2,
      pending: 3,
      succeeded: 0,
      failed: 0,
      unknown: 0,
      crashLooping: 0,
      notReady: 0,
      ready: 2,
      terminating: 0,
      stuck: [],
      starting: 2,
      troubled: 0,
    };
    await panel(attentionFrom([{ ...problem, severity: "critical" }]), pods);

    expect(screen.getByTestId("attention-summary")).toHaveTextContent(
      "(2 Pending · starting, 1 Pending)"
    );
    expect(
      podSegments(pods, t)
        .filter((segment) => segment.count > 0)
        .map(({ label, qualifier, count, tone }) => [
          label,
          qualifier,
          count,
          tone,
        ])
    ).toEqual([
      ["Running", undefined, 2, "ok"],
      ["Pending", "starting", 2, "pending"],
      ["Pending", undefined, 1, "warn"],
    ]);
    expect(
      deploymentSegments(
        [{ reason: "Progressing", count: 1, podsUnread: false, troubled: 0 }],
        t
      )[0].tone
    ).toBe("pending");
  });

  /**
   * Sam's team-checkout: "1 Pending" on the Overview for the pod its Pods
   * list and its Needs attention row call `CreateContainerConfigError`.
   * Fails if the line or the Pods tile files it under the phase.
   */
  it("names a pod held in an error by that error, not by its phase", async () => {
    const pods: PodComposition = {
      running: 2,
      pending: 1,
      succeeded: 1,
      failed: 0,
      unknown: 0,
      crashLooping: 0,
      notReady: 0,
      ready: 2,
      terminating: 0,
      stuck: [{ reason: "CreateContainerConfigError", count: 1 }],
      starting: 0,
      troubled: 0,
    };
    await panel(attentionFrom([{ ...problem, severity: "critical" }]), pods);

    const summary = screen.getByTestId("attention-summary");
    expect(summary).toHaveTextContent("2 of 4 pods ready");
    expect(summary).toHaveTextContent(
      "(1 CreateContainerConfigError, 1 Completed)"
    );
    expect(summary).not.toHaveTextContent("Pending");
    expect(
      podSegments(pods, t)
        .filter((segment) => segment.count > 0)
        .map(({ label, count, tone }) => [label, count, tone])
    ).toEqual([
      ["Running", 2, "ok"],
      ["CreateContainerConfigError", 1, "err"],
      ["Completed", 1, "neutral"],
    ]);
  });

  /**
   * Marco: under the Not checked heading sat a red dot with no word beside
   * it and his pod count, read as one more kind that was not checked. The
   * kinds not read now lead the panel, so a reader meets them before any
   * verdict. Fails if the heading drops under the summary or the rows, or
   * the summary loses its label.
   */
  it("leads with the kinds not checked, and keeps the summary outside them, with a label", async () => {
    await panel(
      attentionFrom([{ ...problem, severity: "critical" }], {
        services: {
          answered: [],
          unread: [
            {
              namespace: "team-checkout",
              code: "PERMISSION_DENIED",
              message: "services is forbidden",
            },
          ],
        },
      })
    );

    const summary = screen.getByTestId("attention-summary");
    const unchecked = screen.getByTestId("attention-unchecked");
    expect(unchecked).not.toContainElement(summary);
    expect(
      summary.compareDocumentPosition(unchecked) &
        Node.DOCUMENT_POSITION_PRECEDING
    ).toBeTruthy();
    const firstRow = screen
      .getByText("ScalingReplicaSet")
      .closest('[role="link"]')!;
    expect(
      firstRow.compareDocumentPosition(unchecked) &
        Node.DOCUMENT_POSITION_PRECEDING
    ).toBeTruthy();
    expect(summary).toHaveTextContent(/^overall/);
    expect(summary.querySelector(".bg-err")).not.toBeNull();
  });

  /**
   * Dana: a CrashLoopBackOff and an autoscaler blind to its metrics wore the
   * same red cross. Each row takes its reader's tone, and the icon changes
   * with it. Fails if the rows are drawn in one tone again.
   */
  it("draws each row in its own reader's tone and icon", async () => {
    await panel(
      attentionFrom(
        [
          {
            ...problem,
            kind: "Pod",
            name: "checkout-1",
            reason: "CrashLoopBackOff",
            severity: "critical",
          },
        ],
        {
          autoscalers: {
            data: {
              rows: [
                {
                  autoscaler: {
                    kind: "HorizontalPodAutoscaler",
                    name: "cart",
                    namespace: "shop",
                    existence: "present",
                    facts: {
                      kind: "autoscaler",
                      uid: "hpa-uid",
                      minReplicas: 1,
                      maxReplicas: 5,
                      currentReplicas: 2,
                      desiredReplicas: 0,
                      metrics: [],
                      conditions: [
                        {
                          type: "ScalingActive",
                          status: "False",
                          reason: "FailedGetResourceMetric",
                          message: "failed to get cpu utilization",
                          lastTransitionTime: null,
                        },
                      ],
                      lastScaleTime: null,
                    },
                  },
                  target: {
                    kind: "Deployment",
                    name: "cart",
                    namespace: "shop",
                    existence: "notChecked",
                    facts: null,
                  },
                },
              ],
              unread: [],
            },
            error: null,
          },
        }
      )
    );

    const pod = screen.getByText("CrashLoopBackOff").closest('[role="link"]')!;
    const hpa = screen
      .getByText("FailedGetResourceMetric")
      .closest('[role="link"]')!;
    expect(pod.querySelector("svg.lucide-x.text-err")).not.toBeNull();
    expect(
      hpa.querySelector("svg.lucide-triangle-alert.text-warn")
    ).not.toBeNull();
    expect(hpa.querySelector(".text-err")).toBeNull();
  });

  /**
   * Dana read "CreateContainerCon…" in the reason column of Needs attention,
   * the one word she matches against kubectl. jsdom lays nothing out, so this
   * asserts the cell's cap, which the column is measured from: fails if it
   * stops giving the longest waiting reason, Init:CreateContainerConfigError,
   * its whole width.
   */
  it("gives a reason the room of the longest waiting status", async () => {
    await panel(
      attentionFrom([
        { ...problem, kind: "Pod", reason: "CreateContainerConfigError" },
      ])
    );
    const cell = screen
      .getByText("CreateContainerConfigError")
      .closest("[data-col]")!;
    const reasonPx = Number(/max-w-\[(\d+)px\]/.exec(cell.className)?.[1]);
    expect(reasonPx).toBeGreaterThanOrEqual(
      "Init:CreateContainerConfigError".length * 7.2 + 14
    );
  });

  /**
   * "FailedGetResourceM..." in a 150px column, with no way to read the
   * rest. Fails if the cut reason stops carrying its whole word on hover.
   */
  it("keeps a reason its column cuts readable on hover", async () => {
    await panel(
      attentionFrom([
        {
          ...problem,
          kind: "Pod",
          reason: "CreateContainerConfigError",
          severity: "critical",
        },
      ])
    );

    expect(screen.getByText("CreateContainerConfigError")).toHaveAttribute(
      "title",
      "CreateContainerConfigError"
    );
  });

  /**
   * At 1024 Marco's checkout-worker row read "team-…": the reason, which is
   * the point of the row, was cut to nothing. Fails if the row's sentence is
   * truncated to one line again, or the name in it is left unbounded.
   */
  it("wraps a row's reason under its object rather than cutting it", async () => {
    await panel(
      attentionFrom([
        {
          ...problem,
          detail: {
            says: "said",
            text: "couldn't find key DB_PASSWORD in Secret team-checkout/checkout-db",
          },
        },
      ])
    );
    const said = screen.getByTestId("attention-said");
    expect(said).toHaveTextContent("couldn't find key DB_PASSWORD");
    expect(said).not.toHaveClass("truncate");
    expect(said).toHaveClass("wrap-break-word");
    expect(said.closest('[role="link"]')).toHaveClass("items-baseline");
    expect(within(said).getAllByRole("link")[0]).toHaveClass("max-w-full");
  });

  /**
   * "HorizontalPodAutos…" in the Not checked block at 1400 and in Russian.
   * Fails if a kind's name there can be cut, or its column stops being as
   * wide as the longest name in it.
   */
  it("never cuts a kind's name in the kinds not checked", async () => {
    await panel(
      attentionFrom([], {
        autoscalers: {
          data: {
            rows: [],
            unread: [
              {
                namespace: "team-blind",
                code: "PERMISSION_DENIED",
                message:
                  'horizontalpodautoscalers.autoscaling is forbidden: User "marco" cannot list resource "horizontalpodautoscalers" in API group "autoscaling" in the namespace "team-blind"',
              },
            ],
          },
          error: null,
        },
      })
    );
    const unchecked = screen.getByTestId("attention-unchecked");
    const kind = within(unchecked).getByText("HorizontalPodAutoscalers");
    expect(kind).toHaveClass("whitespace-nowrap");
    expect(kind.closest(".truncate")).toBeNull();
    expect(unchecked.querySelector("ul")?.className).toContain("max-content");
    expect(kind.closest("li")).toHaveClass("grid-cols-subgrid");
  });

  /**
   * The Russian route rows read "останавливается на сетевой поли…": the
   * reason column fits a cluster's code and cut the app's own longer words.
   * Fails if a reason is cut to one line again, or its mark leaves the first.
   */
  it("wraps a reason in the app's own words rather than cutting it", async () => {
    const reason = "останавливается на сетевой политике";
    await panel(attentionFrom([{ ...problem, reason }]));
    const word = screen.getByTitle(reason);
    expect(word).toHaveClass("line-clamp-2");
    expect(word).not.toHaveClass("truncate");
    expect(word.previousElementSibling).toHaveClass("self-start");
  });

  /**
   * Lena read "...поэтому н…" and "...никто не подхваты…" with nothing to
   * hover. Fails if a cut detail sentence stops carrying its whole text.
   */
  it("keeps a detail sentence its row cuts readable on hover", async () => {
    const sentence =
      "IngressClass traefik is served by nothing in this cluster, so nothing picks this Ingress up";
    await panel(
      attentionFrom([{ ...problem, detail: { says: "said", text: sentence } }])
    );
    expect(screen.getByTitle(sentence)).toBeInTheDocument();
  });

  /**
   * Dana: one failed CronJob run was three rows. The backend folds the
   * Job's failed pods into its row; the row and Share both say how many.
   * Fails if the count is dropped on either reader.
   */
  it("says how many failed pods a failed Job's row stands for", async () => {
    const attention = attentionFrom([
      {
        ...problem,
        kind: "Job",
        name: "reports-29853686",
        reason: "BackoffLimitExceeded",
        severity: "critical",
        foldedPods: 2,
        replaced: false,
      },
    ]);
    await panel(attention);

    expect(
      screen.getByText("BackoffLimitExceeded").closest('[role="link"]')
    ).toHaveTextContent("2 failed pods");
    const share = attentionShare(attention, t);
    expect(
      share.body.type === "findings" && share.body.items[0].detail
    ).toContain("2 failed pods");
  });

  /**
   * Sam's `web`: the age column said "Unknown" on every Service and Ingress
   * row, and its label was capitalised unlike every verdict beside it. Lena
   * then read the dots that replaced it as columns squeezed to nothing, and
   * "no date" after them as a date missing. A standing condition says
   * "ongoing". Fails if "Unknown", a dot or "no date" comes back, or the
   * cell goes blank again.
   */
  it("says an undated row is ongoing, in the verdicts' own case", async () => {
    await panel(
      attentionFrom([], {
        services: {
          answered: [
            {
              namespace: "net",
              networks: [],
              unread: [],
              groups: [
                {
                  names: ["web"],
                  type: "ClusterIP",
                  selectorless: false,
                  targets: [],
                  ready: 0,
                  draining: 0,
                  notReady: 0,
                  unrouted: 0,
                },
              ],
            },
          ],
          unread: [],
        },
      })
    );

    const row = screen.getByText("no endpoints").closest('[role="link"]')!;
    expect(row).not.toHaveTextContent("Unknown");
    expect(row.lastElementChild).toHaveTextContent(/^ongoing$/);
    expect(row.lastElementChild?.previousElementSibling).toHaveTextContent(
      /^$/
    );
  });

  /**
   * Lena at 1024 in k8s-gui-test: two columns of bare dots beside sentences
   * clamped at four lines. Fails if the count, age and trend columns stop
   * sizing to what their rows hold, a row stops sharing them, or the trend
   * stops being the first to give way on a narrow panel.
   */
  it("gives the width of columns its rows leave empty to the sentence", async () => {
    await panel(
      attentionFrom([
        { ...problem, since: null },
        { ...problem, kind: "Pod", name: "api-1", restarts: 4 },
      ])
    );
    const row = screen
      .getAllByText("ScalingReplicaSet")[0]
      .closest('[role="link"]') as HTMLElement;
    expect(row).toHaveClass("grid-cols-subgrid");
    const rows = row.parentElement!;
    expect(rows).toHaveClass("@container");
    expect(rows.className).toContain(
      "minmax(12rem,1fr)_var(--col-4,0px)_var(--col-5,0px)_var(--col-6,0px)]"
    );
    const drawn = screen
      .getAllByTestId("attention-trend")
      .map((cell) => cell.querySelector("svg"))
      .filter((svg) => svg !== null);
    expect(drawn).toHaveLength(1);
    expect(drawn[0]).toHaveClass("@max-[56rem]:hidden");
  });

  /**
   * A flat line under every row that has not restarted carried no
   * information and sat beside the one line that did. Fails if a row that
   * has not climbed draws a line again.
   */
  it("draws a trend line only for a pod that is still climbing", async () => {
    await panel(attentionFrom([{ ...problem }]));
    expect(
      screen.getByTestId("attention-trend").querySelector("svg")
    ).toBeNull();
  });

  /**
   * Fifty rows push the rest of the page off screen; the tail is a count and
   * a way into each list. Dana's "3 Pods" opened every pod. Fails if the
   * count's link stops narrowing the list to exactly the rows it counts.
   */
  it("caps the rows and links what it left out to those rows of each kind's list", async () => {
    const pods = Array.from({ length: 14 }, (_, at) => ({
      ...problem,
      kind: "Pod",
      name: `api-${at}`,
      severity: "critical" as const,
    }));
    await panel(attentionFrom(pods));

    const shown = screen
      .getAllByRole("link", { name: /^Pod api-/ })
      .map((link) => link.getAttribute("aria-label")!.slice("Pod ".length));
    expect(shown).toHaveLength(12);
    expect(screen.getByText("and 2 more")).toBeInTheDocument();
    const href = screen
      .getByRole("link", { name: "2 Pods" })
      .getAttribute("href")!;
    const url = new URL(href, "http://app");
    expect(url.pathname).toBe("/c/prod/pods");
    expect(url.searchParams.get("names")!.split(",").sort()).toEqual(
      pods
        .map((pod) => pod.name)
        .filter((name) => !shown.includes(name))
        .map((name) => `${problem.namespace}/${name}`)
        .sort()
    );
  });

  /**
   * Dana: "and 3 more" was plain text, and Stalled payments sat behind it.
   * The count is a button that opens the held rows in place; what the
   * backend cut keeps its count. Fails if the count stops being reachable
   * by keyboard or opens nothing.
   */
  it("opens the rows past the cap in place from the keyboard", async () => {
    const pods = Array.from({ length: 14 }, (_, at) => ({
      ...problem,
      kind: "Pod",
      name: `api-${at}`,
      severity: "critical" as const,
    }));
    const attention = attentionFrom(pods);
    await panel({ ...attention, total: attention.total + 3 });

    const more = screen.getByRole("button", { name: "and 5 more" });
    more.focus();
    await userEvent.keyboard("{Enter}");

    expect(screen.getAllByRole("link", { name: /^Pod api-/ })).toHaveLength(14);
    expect(screen.queryByRole("button", { name: /more/ })).toBeNull();
    expect(screen.getByText("and 3 more")).toBeInTheDocument();
  });

  /**
   * Sam opened the rows past the cap, left the Overview and came back to
   * "and 49 more" every time. Fails if the panel forgets it was opened, or
   * offers no way to close it again.
   */
  it("stays open when the reader comes back, until they show fewer", async () => {
    const pods = Array.from({ length: 14 }, (_, at) => ({
      ...problem,
      kind: "Pod",
      name: `api-${at}`,
      severity: "critical" as const,
    }));
    const attention = attentionFrom(pods);
    await panel(attention);
    await userEvent.click(screen.getByRole("button", { name: "and 2 more" }));
    cleanup();

    await panel(attention);
    expect(screen.getAllByRole("link", { name: /^Pod api-/ })).toHaveLength(14);
    await userEvent.click(screen.getByRole("button", { name: "Show fewer" }));
    expect(screen.getAllByRole("link", { name: /^Pod api-/ })).toHaveLength(12);
    expect(
      screen.getByRole("button", { name: "and 2 more" })
    ).toBeInTheDocument();
  });
});

describe("Ingresses asking for an IngressClass the cluster does not have", () => {
  const unserved = (name: string, className: string, tls = false) =>
    ({
      name,
      namespace: "k8s-gui-test",
      className,
      rules: [],
      defaultBackend: null,
      loadBalancerIps: [],
      tlsConfigs: tls
        ? [{ hosts: [], secretName: `${name}-tls`, isCatchAll: false }]
        : [],
    }) as IngressHealthInput;

  const attention = () =>
    attentionFrom([], {
      ingresses: {
        data: {
          rows: [
            unserved("checkout", "traefik", true),
            unserved("dupe-nginx-new", "nginx"),
            unserved("expiring-demo", "traefik"),
            unserved("ghost-demo", "nginx"),
            unserved("ghost-nginx", "nginx"),
            unserved("lonely", "haproxy"),
          ],
          unread: [],
        },
        error: null,
      },
      ingressHealth: (row) =>
        ingressHealthOf({
          ingress: row,
          binding: {
            known: true,
            value: {
              requested: row.className,
              resolved: null,
              controller: null,
              viaDefault: false,
              available: [],
            },
          },
          backing: { known: true, value: new Map() },
          certificates: new Map([
            ["checkout-tls", { problem: { says: "noSecret" } } as never],
          ]),
        }),
    });

  /**
   * Sam's Overview printed "No IngressClass named nginx in this cluster, so
   * nothing picks this Ingress up" on about 20 rows. Fails if a grouped row
   * says the sentence again, if the class marker goes, or if grouping changes
   * the count the sidebar and status bar read.
   */
  it("says the missing class once per class and marks each Ingress under it with the class", async () => {
    const read = attention();
    expect(read.total).toBe(6);
    await wrap(
      <AttentionPanel
        attention={read}
        pods={RUNNING}
        podsUnread={[]}
        nodes={[]}
        nodesKnown={true}
      />
    );

    const lines = screen.getAllByTestId("attention-unserved");
    expect(lines.map((line) => line.textContent)).toEqual([
      "no controller2 Ingresses here ask for an IngressClass this cluster does not have: traefik",
      "no controller3 Ingresses here ask for an IngressClass this cluster does not have: nginx",
    ]);
    expect(
      screen.getAllByRole("img", {
        name: "No IngressClass named nginx in this cluster",
      })
    ).toHaveLength(3);
    expect(
      screen.getAllByRole("img", {
        name: "No IngressClass named traefik in this cluster",
      })
    ).toHaveLength(2);
    expect(screen.queryAllByText(/nothing picks this Ingress up/)).toHaveLength(
      1
    );
    expect(screen.getByText(/checkout-tls/)).toBeInTheDocument();
  });

  /** A Share report of the same list must group it the same way. */
  it("offers Share one finding per missing class, with the class on each Ingress", () => {
    const section = attentionShare(attention(), t);
    const items = section.body.type === "findings" ? section.body.items : [];
    const titles = items.map((item) => item.title);
    expect(titles[0]).toBe(
      "2 Ingresses here ask for an IngressClass this cluster does not have: traefik"
    );
    expect(titles[1]).toBe("no controller · traefik");
    expect(items[1]?.detail).toMatch(/checkout-tls/);
    expect(items[1]?.detail).not.toMatch(/IngressClass/);
    expect(titles).toContain("no controller");
  });
});

describe("the overall line as a job's pod starts and settles", () => {
  /**
   * Dana watched the overall line wrap onto a second line when "1 Pending ·
   * starting" joined it and unwrap when the pod settled: 15 flaps in 40 s,
   * and the page jumped 15 px each time. Fails if the line gives back room
   * it took at this width, holds less than two lines, or keeps a width's
   * room after the width changed.
   */
  it("keeps the most room it took at this width, two lines at least", async () => {
    let drawn = 16;
    let width = 900;
    const resized: ResizeObserverCallback[] = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: ResizeObserverCallback) {
          resized.push(callback);
        }
        observe() {}
        unobserve() {}
        disconnect() {}
      }
    );
    const computed = window.getComputedStyle.bind(window);
    vi.spyOn(window, "getComputedStyle").mockImplementation((element) => {
      const style = computed(element);
      return new Proxy(style, {
        get: (target, key) => {
          if (key === "lineHeight") return "16px";
          const value = Reflect.get(target, key, target);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
    });
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(
      function (this: HTMLElement) {
        return this.parentElement?.dataset.testid === "attention-overall"
          ? drawn
          : 0;
      }
    );
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(
      () => width
    );
    try {
      await wrap(
        <AttentionPanel
          attention={attentionFrom([])}
          pods={RUNNING}
          podsUnread={[]}
          nodes={[]}
          nodesKnown={false}
        />
      );
      const overall = screen.getByTestId("attention-overall");
      const resize = () =>
        act(() => resized.forEach((call) => call([], {} as ResizeObserver)));
      expect(overall.style.minHeight).toBe("32px");

      drawn = 48;
      resize();
      expect(overall.style.minHeight).toBe("48px");

      drawn = 16;
      resize();
      expect(overall.style.minHeight).toBe("48px");

      width = 700;
      resize();
      expect(overall.style.minHeight).toBe("32px");
    } finally {
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    }
  });
});

describe("a workload whose pods the API server refuses", () => {
  /**
   * Live, root-web read "Stalled: ReplicaSet has timed out progressing" and
   * root-job was missing, while the API server refused their pods under
   * PodSecurity. Fails if the row or its Share line stops leading with the
   * refusal, or names the pod that never existed instead of the reason.
   */
  it("says the API server refuses its pods, on the panel and in Share", async () => {
    const said =
      'pods "root-web-d786dc494-2vntp" is forbidden: violates PodSecurity "restricted:latest"';
    const read = attentionFrom([
      {
        severity: "critical",
        kind: "Deployment",
        name: "root-web",
        namespace: "refused-demo",
        reason: "Stalled",
        detail: { says: "podsRefused", said },
        since: null,
        restarts: null,
        foldedPods: null,
        replaced: false,
      },
    ]);
    await wrap(
      <AttentionPanel
        attention={read}
        pods={RUNNING}
        podsUnread={[]}
        nodes={[]}
        nodesKnown={true}
      />
    );
    const line = screen.getByTestId("refused-line");
    expect(line.textContent).toBe(
      'The API server refuses to create its pods: violates PodSecurity "restricted:latest".'
    );
    expect(line.getAttribute("title")).toBe(said);
    const shared = attentionShare(read, t);
    const details =
      shared.body.type === "findings"
        ? shared.body.items.map((item) => item.detail)
        : [];
    expect(details[0]).toBe(
      'The API server refuses to create its pods: violates PodSecurity "restricted:latest"'
    );
  });
});

describe("Services one NetworkPolicy shuts", () => {
  const shut = (
    name: string,
    namespace: string,
    policies = ["deny-all-ingress"]
  ): ServiceHealthGroup => ({
    names: [name],
    type: "ClusterIP",
    selectorless: false,
    targets: [],
    ready: 2,
    draining: 0,
    notReady: 0,
    unrouted: 0,
    stop: {
      reason: "policyRefuses",
      service: {
        kind: "Service",
        name,
        namespace,
        existence: "present",
        facts: null,
      },
      policies,
      ports: [8080],
      noRules: true,
      client: null,
    },
  });
  const attention = () =>
    attentionFrom([], {
      services: {
        answered: [
          {
            namespace: "k8s-gui-test",
            networks: [],
            unread: [],
            groups: [
              shut("draining-demo", "k8s-gui-test"),
              shut("headless-demo", "k8s-gui-test"),
              shut("log-demo", "k8s-gui-test"),
              shut("api", "k8s-gui-test", ["api-only"]),
            ],
          },
          {
            namespace: "net",
            networks: [],
            unread: [],
            groups: [shut("web", "net")],
          },
        ],
        unread: [],
      },
    });

  /**
   * The Overview printed "NetworkPolicy deny-all-ingress admits no connection
   * to these pods" on a row of its own for each of seven Services in
   * k8s-gui-test. Fails if a Service under the line says the sentence again
   * or loses the policy, if another policy or namespace joins the group, if
   * grouping changes the count, if the line stops opening the policy behind
   * it, or if Share groups it otherwise.
   */
  it("says one policy's verdict once over the Services it shuts, and Share does too", async () => {
    const read = attention();
    expect(read.total).toBe(5);
    const { router } = await wrap(
      <AttentionPanel
        attention={read}
        pods={RUNNING}
        podsUnread={[]}
        nodes={[]}
        nodesKnown={true}
      />
    );

    expect(
      screen.getAllByTestId("attention-shut").map((line) => line.textContent)
    ).toEqual([
      "shut by NetworkPolicy3 Services in k8s-gui-test: NetworkPolicy deny-all-ingress admits no connection to these pods.",
    ]);
    expect(
      screen
        .getAllByTitle("shut by NetworkPolicy")
        .map((reason) => reason.textContent)
    ).toEqual([
      "deny-all-ingress",
      "deny-all-ingress",
      "deny-all-ingress",
      "shut by NetworkPolicy",
      "shut by NetworkPolicy",
    ]);
    const said = screen
      .getAllByTestId("attention-said")
      .map((row) => row.textContent?.trim());
    expect(said.slice(0, 3)).toEqual([
      "Service draining-demo",
      "Service headless-demo",
      "Service log-demo",
    ]);
    expect(said[3]).toContain("NetworkPolicy api-only admits no connection");
    expect(said[4]).toContain(
      "web · net: NetworkPolicy deny-all-ingress admits no connection"
    );

    await userEvent.click(screen.getByTestId("attention-shut"));
    expect(router.state.location.pathname).toBe(
      "/c/prod/networkpolicies/k8s-gui-test/deny-all-ingress"
    );

    const share = attentionShare(read, t);
    const items = share.body.type === "findings" ? share.body.items : [];
    expect(items[0].ref).toMatchObject({
      kind: "NetworkPolicy",
      namespace: "k8s-gui-test",
    });
    expect(`${items[0].ref?.stem ?? ""}${items[0].ref?.tail ?? ""}`).toBe(
      "deny-all-ingress"
    );
    expect(items.map((item) => [item.title, item.detail])).toEqual([
      [
        "shut by NetworkPolicy",
        "3 Services in k8s-gui-test: NetworkPolicy deny-all-ingress admits no connection to these pods.",
      ],
      ["shut by NetworkPolicy · deny-all-ingress", null],
      ["shut by NetworkPolicy · deny-all-ingress", null],
      ["shut by NetworkPolicy · deny-all-ingress", null],
      [
        "shut by NetworkPolicy",
        "NetworkPolicy api-only admits no connection to these pods.",
      ],
      [
        "shut by NetworkPolicy",
        "NetworkPolicy deny-all-ingress admits no connection to these pods.",
      ],
    ]);
  });
});

describe("the overview's first load", () => {
  /**
   * The first load drew a header and two stat bars while the loaded page is
   * four panels, so everything jumped when data landed. Fails if the
   * placeholder stops holding a heading for each panel, in the loaded order.
   */
  it("holds a place for each panel the loaded page has, in order", async () => {
    await renderWithRouter(<OverviewSkeleton />);
    const headings = screen
      .getAllByRole("heading")
      .map((heading) => heading.textContent);
    expect(headings).toEqual([
      "Needs attention",
      "Workloads",
      "Scheduler headroom",
      "Nodes",
    ]);
    expect(screen.getByRole("status")).toHaveAttribute("aria-busy", "true");
  });
});

describe("a read that failed or was refused", () => {
  const deploymentsFailed = {
    namespace: null,
    code: "KUBE_API",
    message: "etcdserver: request timed out",
  };
  const stalled = () =>
    attentionFrom([problem], {
      overview: {
        problems: [problem],
        problemsTruncated: 0,
        warningsShort: [],
        unconfirmed: [],
        unread: [{ kind: "Deployment", ...deploymentsFailed }],
      } as unknown as ClusterOverview,
    });
  const panelOf = (attention: Attention, refreshFailing = false) =>
    wrap(
      <AttentionPanel
        attention={attention}
        pods={RUNNING}
        podsUnread={[]}
        nodes={[]}
        nodesKnown={true}
        refreshFailing={refreshFailing}
      />
    );

  /**
   * Last-known findings stay, and say they are old: a Deployments read that
   * timed out must not leave the Deployment row drawn as current. Fails if
   * the row is dropped, or is drawn as current beside the unread kind.
   */
  it("keeps the findings of an unread kind and marks them last known", async () => {
    await panelOf(stalled());
    const row = screen.getByText("ScalingReplicaSet").closest('[role="link"]')!;
    expect(row).toHaveAttribute("data-stale");
    expect(row).not.toHaveClass("opacity-60");
    expect(within(row as HTMLElement).getByText(/not rechecked/)).toBeVisible();
  });

  /**
   * Under a Deployments 500 the Deployment's row quoted its controller with
   * no mark while the tile above said "not read"; then the mark repainted
   * the red "Unavailable" amber, as if a failed read made it milder. Fails
   * if a kept row does not say in amber that it was not rechecked and when
   * it was last known, or loses its severity's mark and colour.
   */
  it("says a kept row was not rechecked, since when, in amber, and keeps its severity", async () => {
    const at = new Date(2026, 0, 1, 20, 57, 44).getTime();
    const kept = {
      ...attentionFrom([problem]).items[0]!,
      tone: "err" as const,
      stale: true,
      lastKnown: { at, refused: false },
    };
    await panelOf(
      attentionFrom([], {
        kept: [kept],
        overview: {
          problems: [],
          problemsTruncated: 0,
          warningsShort: [],
          unconfirmed: [],
          unread: [{ kind: "Deployment", ...deploymentsFailed }],
        } as unknown as ClusterOverview,
      })
    );
    const row = screen.getByText("ScalingReplicaSet").closest('[role="link"]')!;
    expect(
      within(row as HTMLElement).getByTestId("attention-not-rechecked")
    ).toHaveTextContent("not rechecked · last known at 20:57:44");
    expect(
      within(row as HTMLElement).getByTestId("attention-not-rechecked")
    ).toHaveClass("text-warn");
    expect(
      within(row as HTMLElement)
        .getByText("ScalingReplicaSet")
        .closest('[data-col="2"]')
    ).toHaveClass("text-err");
    expect(row.querySelector("svg.lucide-x.text-err")).not.toBeNull();
  });

  /**
   * "none ready · not rechecked" stood with no time under a row that said
   * "last known at 22:13:52". Fails if a row kept by a failing overview read
   * does not say when the overview last answered.
   */
  it("dates a row kept by a failing overview read by its last answer", async () => {
    const at = new Date(2026, 0, 1, 22, 13, 52).getTime();
    await wrap(
      <AttentionPanel
        attention={attentionFrom([problem])}
        pods={RUNNING}
        podsUnread={[]}
        nodes={[]}
        nodesKnown={true}
        refreshFailing={true}
        answeredAt={at}
      />
    );
    expect(screen.getByTestId("attention-not-rechecked")).toHaveTextContent(
      "not rechecked · last known at 22:13:52"
    );
  });

  /** Fails if a row with no time it is known at says only "not rechecked", with nothing on why. */
  it("says why a row not rechecked has no time", async () => {
    const unseen = { ...attentionFrom([problem]).items[0]!, stale: true };
    await panelOf(
      attentionFrom([], {
        kept: [unseen],
        overview: {
          problems: [],
          problemsTruncated: 0,
          warningsShort: [],
          unconfirmed: [],
          unread: [{ kind: "Deployment", ...deploymentsFailed }],
        } as unknown as ClusterOverview,
      })
    );
    expect(screen.getByTestId("attention-not-rechecked")).toHaveTextContent(
      "not rechecked · no answer seen this session"
    );
  });

  /**
   * A row of a kind that was read is current even when another kind was not.
   * Fails if staleness spreads to every row.
   */
  it("leaves the rows of a kind that was read as current", async () => {
    await panelOf(
      attentionFrom([{ ...problem, kind: "Job", name: "migrate" }], {
        overview: {
          problems: [{ ...problem, kind: "Job", name: "migrate" }],
          problemsTruncated: 0,
          warningsShort: [],
          unconfirmed: [],
          unread: [{ kind: "Deployment", ...deploymentsFailed }],
        } as unknown as ClusterOverview,
      })
    );
    const row = screen.getByText("ScalingReplicaSet").closest('[role="link"]')!;
    expect(row).not.toHaveAttribute("data-stale");
  });

  /**
   * The row for the unread kind says what was not read and the cluster's own
   * words, and it comes before the findings. Fails if it sits under them.
   */
  it("names the unread kind above the rows with the cluster's words", async () => {
    await panelOf(stalled());
    const unchecked = screen.getByTestId("attention-unchecked");
    expect(unchecked).toHaveTextContent("Deployments");
    expect(unchecked).toHaveTextContent("etcdserver: request timed out");
    const row = screen.getByText("ScalingReplicaSet").closest('[role="link"]')!;
    expect(
      row.compareDocumentPosition(unchecked) & Node.DOCUMENT_POSITION_PRECEDING
    ).toBeTruthy();
  });

  /**
   * "Healthy" over a failing refresh is the page claiming it checked what it
   * could not. Fails if the summary says Healthy while the overview's own
   * read is failing, or stops saying it once the read answers.
   */
  it("is not healthy while the overview's own read is failing", async () => {
    await panelOf(attentionFrom([]), true);
    expect(screen.getByTestId("attention-summary")).toHaveTextContent(
      /^not all checked/
    );
    expect(screen.getByTestId("attention-summary")).not.toHaveTextContent(
      "Healthy"
    );
    cleanup();
    await panelOf(attentionFrom([]), false);
    expect(screen.getByTestId("attention-summary")).toHaveTextContent(
      /^Healthy/
    );
  });

  /**
   * A kind some namespaces refused has a count that is part of the truth, not
   * the whole of it. Fails if the Pods tile is drawn as current beside the
   * refusal, or a tile that read everything is greyed.
   */
  it("draws the tile of an unread kind grey and leaves the others", async () => {
    await wrap(
      <WorkloadsPanel
        overview={
          {
            counts: { pods: null, deployments: 1, nodes: null, jobs: null },
            pods: null,
            jobs: null,
            deployments: {
              read: [
                { reason: "Ready", count: 1, podsUnread: false, troubled: 0 },
              ],
              complete: true,
            },
            nodes: [],
            problems: [],
            problemsTruncated: 0,
            warningsShort: [],
            unconfirmed: [],
            unread: [{ kind: "Pod", ...deploymentsFailed }],
          } as unknown as ClusterOverview
        }
        scope="all"
      />
    );
    const pods = screen.getByText("Pods").closest("[data-unread]");
    expect(pods).not.toBeNull();
    expect(pods?.className).toContain("grayscale");
    const deployments = screen.getByText("Deployment").closest("div")!
      .parentElement!.parentElement!;
    expect(deployments).not.toHaveAttribute("data-unread");
    expect(deployments.className).not.toContain("grayscale");
  });
});

describe("the scheduler headroom", () => {
  const scheduler = {
    cpu: { requested: 1, allocatable: 4, usage: null },
    memory: { requested: 1, allocatable: 4, usage: null },
  } as unknown as SchedulerPressure;

  /**
   * Inside a namespace scope the bars still count the whole cluster, and the
   * header said nothing of it. Fails if an active scope stops saying
   * cluster-wide, or a whole-cluster view starts to.
   */
  it("says it is cluster-wide only where a scope is active", async () => {
    await wrap(
      <SchedulerPanel scheduler={scheduler} metricsAvailable={true} scoped />
    );
    expect(screen.getByText(/cluster-wide/)).toBeInTheDocument();
    cleanup();
    await wrap(
      <SchedulerPanel scheduler={scheduler} metricsAvailable={true} />
    );
    expect(screen.queryByText(/cluster-wide/)).toBeNull();
  });
});

describe("a Needs attention row", () => {
  const crashing: ClusterProblem = {
    ...problem,
    kind: "Pod",
    name: "api-7d9f",
    severity: "critical",
    reason: "CrashLoopBackOff",
  };
  const shown = (attention: Attention) =>
    wrap(
      <AttentionPanel
        attention={attention}
        pods={RUNNING}
        podsUnread={[]}
        nodes={[]}
        nodesKnown={true}
      />
    );

  /**
   * Rows lit on hover and the status bar said "↵ open", and a click, a
   * double-click and Enter all did nothing. Fails if a click on a row, away
   * from the name inside it, or Enter on the focused row stops opening the
   * object's page.
   */
  it("opens its object's page on a click and on Enter", async () => {
    const at = "/c/prod/pods/k8s-gui-test/api-7d9f";
    const clicked = await shown(attentionFrom([crashing]));
    const row = () =>
      screen.getByTestId("attention-said").closest("[role=link]")!;
    await userEvent.click(screen.getByText("CrashLoopBackOff"));
    expect(clicked.router.state.location.pathname).toBe(at);
    cleanup();

    const typed = await shown(attentionFrom([crashing]));
    (row() as HTMLElement).focus();
    await userEvent.keyboard("{Enter}");
    expect(typed.router.state.location.pathname).toBe(at);
  });
});

describe("the name inside a Needs attention row", () => {
  const crashing: ClusterProblem = {
    ...problem,
    kind: "Pod",
    name: "api-7d9f",
    severity: "critical",
    reason: "CrashLoopBackOff",
  };

  /**
   * Clicking the object's name did nothing while the row's empty part opened
   * the page. Fails if a full pointer sequence on the name stops opening the
   * same page the row opens.
   */
  it("opens the row's page on a full pointer sequence", async () => {
    const shown = await wrap(
      <AttentionPanel
        attention={attentionFrom([crashing])}
        pods={RUNNING}
        podsUnread={[]}
        nodes={[]}
        nodesKnown={true}
      />
    );
    const name = screen.getByRole("link", { name: "Pod api-7d9f" });
    await userEvent.pointer([
      { target: name, keys: "[MouseLeft>]" },
      { keys: "[/MouseLeft]" },
    ]);
    expect(shown.router.state.location.pathname).toBe(
      "/c/prod/pods/k8s-gui-test/api-7d9f"
    );
  });
});

describe("a Needs attention row with no date", () => {
  /**
   * Four Service rows said "no date" in the age column, as if a date were
   * missing. Fails if a standing condition reads as a missing date rather
   * than as ongoing, or if a dated row loses its age.
   */
  it("says ongoing where a standing condition has no moment it began", async () => {
    await wrap(
      <AttentionPanel
        attention={attentionFrom([
          { ...problem, since: null },
          { ...problem, name: "dated", reason: "Stalled" },
        ])}
        pods={RUNNING}
        podsUnread={[]}
        nodes={[]}
        nodesKnown={true}
      />
    );
    expect(screen.getAllByTestId("attention-ongoing")).toHaveLength(1);
    expect(screen.getByTestId("attention-ongoing")).toHaveTextContent(
      "ongoing"
    );
    expect(screen.queryByText("no date")).toBeNull();
  });
});
