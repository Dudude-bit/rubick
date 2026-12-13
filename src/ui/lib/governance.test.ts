import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { translate } from "@/i18n";
import type { T } from "@/i18n/useT";
import { describe, expect, it } from "vite-plus/test";
import { changesReplicaCount } from "@/routes/c/$cluster/-yaml/manifest-reads";

const t: T = (section, key, values) => translate("en", section, key, values);

import {
  applyWarnings,
  autoscalerFinding,
  autoscalerReplicas,
  autoscalerVerdict,
  autoscalers,
  boundsProblem,
  budgetFinding,
  budgets,
  cannotAllowOf,
  drainBlockers,
  metricReadings,
  scaleWarnings,
  type GovernanceRead,
} from "./governance";
import { connectionGroups } from "./connections";
import { governanceRows } from "@/routes/c/$cluster/(workloads)/-components/governance";
import type { DeliveryIntercept } from "./delivery";
import type {
  ConditionInfo,
  ConnectionEdge,
  ObjectFacts,
  ObjectRef,
  ResourceConnections,
} from "@/generated/types";

const ref = (
  kind: string,
  name: string,
  facts: ObjectFacts | null
): ObjectRef => ({
  kind,
  name,
  namespace: "k8s-gui-test",
  existence: "present",
  facts,
});

const workload = ref("Deployment", "log-demo", {
  kind: "workload",
  replicas: 2,
  readyReplicas: 2,
  rollout: null,
  revision: null,
  current: null,
  podsRefused: null,
});

const condition = (
  type: string,
  status: string,
  reason: string,
  message: string
): ConditionInfo => ({
  type,
  status,
  reason,
  message,
  lastTransitionTime: null,
});

const hpa = (
  name: string,
  over: Partial<Extract<ObjectFacts, { kind: "autoscaler" }>> = {}
): ObjectRef =>
  ref("HorizontalPodAutoscaler", name, {
    kind: "autoscaler",
    uid: `uid-${name}`,
    minReplicas: 1,
    maxReplicas: 2,
    currentReplicas: 2,
    desiredReplicas: 2,
    metrics: [
      { name: "cpu", source: "resource", target: "50%", current: "210%" },
    ],
    conditions: [],
    lastScaleTime: null,
    ...over,
  });

const pdb = (
  name: string,
  over: Partial<Extract<ObjectFacts, { kind: "budget" }>> = {}
): ObjectRef => {
  const counts = { desiredHealthy: 1, expectedPods: 2, ...over };
  return ref("PodDisruptionBudget", name, {
    kind: "budget",
    minAvailable: "1",
    maxUnavailable: null,
    disruptionsAllowed: 1,
    currentHealthy: 2,
    conditions: [],
    cannotAllow: cannotAllowOf(counts.desiredHealthy, counts.expectedPods),
    ...counts,
  });
};

const governs = (
  from: ObjectRef,
  to: ObjectRef = workload
): ConnectionEdge => ({
  from,
  to,
  relation: { verb: "governs", selector: null },
});

const conns = (
  edges: ConnectionEdge[],
  subject: ObjectRef = workload,
  notLookedAt: ResourceConnections["notLookedAt"] = []
): ResourceConnections => ({
  subject,
  edges,
  stops: [],
  published: [],
  notLookedAt,
});

/** A neighbourhood that was read, as a dialog's query holds it. */
const read = (...args: Parameters<typeof conns>): GovernanceRead => ({
  data: conns(...args),
  error: null,
});

const refused = (kind: string): ResourceConnections["notLookedAt"] => [
  {
    kind,
    why: {
      says: "unanswered",
      version: "v1",
      said: `${kind.toLowerCase()}s is forbidden`,
    },
  },
];

describe("a governing kind the app could not read", () => {
  /** The backend records the failure on purpose — its own comment says an
   *  unread autoscaler list "must not come back as 'nothing scales this'" —
   *  and the block drew the absence as an answer: no "Set by" row, no
   *  caption, and a Scale dialog about to ignore an autoscaler nobody could
   *  see. */
  it("says so rather than showing a workload nothing governs", () => {
    const answer = conns([], workload, [
      {
        kind: "HorizontalPodAutoscaler",
        why: { says: "unanswered", version: "autoscaling/v2", said: "403" },
      },
    ]);
    const block = governanceRows(answer, t);

    expect(block.findings).toHaveLength(1);
    expect(block.findings[0].tone).toBe("neutral");
    expect(block.findings[0].title).toContain("HorizontalPodAutoscaler");
    expect(block.findings[0].detail).toContain("autoscaling/v2");
  });

  /** And a neighbourhood that genuinely holds neither says nothing at all —
   *  the absence of a finding is what "we looked, there is none" reads as. */
  it("stays quiet when the lists answered and held nothing", () => {
    expect(governanceRows(conns([]), t).findings).toHaveLength(0);
  });
});

describe("reading the two governing kinds", () => {
  it("pulls an autoscaler and a budget off the same edge list", () => {
    const answer = conns([governs(hpa("hpa-busy")), governs(pdb("pdb-log"))]);
    expect(autoscalers(answer).map((a) => a.object.name)).toEqual(["hpa-busy"]);
    expect(budgets(answer).map((b) => b.object.name)).toEqual(["pdb-log"]);
  });

  /**
   * The gap this feature closed, asserted from the reader's side. A page
   * that draws an autoscaler block and still carries a row saying the app
   * does not read autoscalers is worse than the honest gap it replaced.
   */
  it("does not carry a not-looked-at row for a kind it now reads", () => {
    const groups = connectionGroups(conns([governs(hpa("hpa-busy"))]), t);
    const unasked = groups.find((group) => group.key === "unasked");
    expect(unasked).toBeUndefined();

    const governed = groups.find((group) => group.key === "governs");
    expect(governed?.rows.map((row) => row.label)).toEqual(["Autoscaling"]);
  });

  it("still names a kind whose read the cluster refused", () => {
    const groups = connectionGroups(
      conns([], workload, [
        {
          kind: "HorizontalPodAutoscaler",
          why: { says: "unanswered", version: "autoscaling/v2", said: "404" },
        },
      ]),
      t
    );
    const unasked = groups.find((group) => group.key === "unasked");
    expect(unasked?.rows[0].label).toBe("Autoscaling");
  });
});

describe("what an autoscaler is worth saying", () => {
  it("says nothing about one that is simply working", () => {
    const auto = autoscalers(conns([governs(hpa("hpa-ok"))]))[0];
    expect(autoscalerFinding(auto, t)).toBeNull();
  });

  /**
   * Blind to its metrics, an autoscaler stops scaling while the workload
   * keeps serving: amber, apart from the red of a pod that cannot start.
   * Fails if it goes back to red, where Dana could not tell it from a
   * CrashLoopBackOff in Needs attention.
   */
  it("warns about one that cannot read its metrics", () => {
    const auto = autoscalers(
      conns([
        governs(
          hpa("hpa-blind", {
            conditions: [
              condition(
                "ScalingActive",
                "False",
                "FailedGetResourceMetric",
                "failed to get cpu utilization: missing request for cpu"
              ),
            ],
            metrics: [
              { name: "cpu", source: "resource", target: "80%", current: null },
            ],
          })
        ),
      ])
    )[0];
    const finding = autoscalerFinding(auto, t);
    expect(finding?.tone).toBe("warn");
    expect(finding?.title).toContain("cannot read its metrics");
    expect(metricReadings(auto.facts)[0].current).toBeNull();
    expect(autoscalerReplicas(auto.facts, t)).toBe(
      "2 running · 2 wanted, not computing now: ScalingActive is False"
    );
  });

  /** "external metric" was English composed in code beside a Russian target. */
  it("names a metric's source for the sentence to word", () => {
    const facts = hpa("queue", {
      metrics: [
        { name: "depth", source: "external", target: "30", current: "12" },
      ],
    }).facts as Extract<ObjectFacts, { kind: "autoscaler" }>;
    const [reading] = metricReadings(facts);
    expect(reading.from).toBe("external");
    expect(
      translate("ru", "readings", "govMetricFrom", { source: reading.from! })
    ).toBe("метрика external");
  });

  /**
   * The metric that pushed an autoscaler to its ceiling sat in another column
   * as plain text. Fails if the finding stops carrying the readings above
   * their target, or carries one that is under it or in another unit.
   */
  it("hands the ceiling finding the metric that is over its target", () => {
    const limited = condition(
      "ScalingLimited",
      "True",
      "TooManyReplicas",
      "the desired replica count is more than the maximum replica count"
    );
    const busy = autoscalers(
      conns([
        governs(
          hpa("hpa-busy", {
            conditions: [limited],
            metrics: [
              {
                name: "memory",
                source: "resource",
                target: "80%",
                current: "105%",
              },
              {
                name: "cpu",
                source: "resource",
                target: "80%",
                current: "40%",
              },
              {
                name: "depth",
                source: "external",
                target: "30",
                current: "12",
              },
              { name: "rps", source: "pods", target: "10", current: null },
            ],
          })
        ),
      ])
    )[0];
    expect(
      autoscalerFinding(busy, t)?.evidence?.map(({ label }) => label)
    ).toEqual(["memory"]);
  });

  it("calls a ceiling a ceiling and a floor a floor", () => {
    const ceiling = autoscalers(
      conns([
        governs(
          hpa("hpa-busy", {
            conditions: [
              condition(
                "ScalingLimited",
                "True",
                "TooManyReplicas",
                "the desired replica count is more than the maximum replica count"
              ),
            ],
          })
        ),
      ])
    )[0];
    expect(autoscalerFinding(ceiling, t)?.tone).toBe("warn");
    expect(autoscalerFinding(ceiling, t)?.title).toContain("ceiling");

    const floor = autoscalers(
      conns([
        governs(
          hpa("hpa-idle", {
            conditions: [
              condition(
                "ScalingLimited",
                "True",
                "TooFewReplicas",
                "below min"
              ),
            ],
          })
        ),
      ])
    )[0];
    // The same condition, the same status word, and a different finding —
    // which is why the reason is read rather than the status alone.
    expect(autoscalerFinding(floor, t)?.tone).toBe("neutral");
    expect(autoscalerFinding(floor, t)?.title).toContain("floor");
  });

  const limitedBy = (reason: string, message: string) =>
    autoscalers(
      conns([
        governs(
          hpa("hpa-moving", {
            conditions: [condition("ScalingLimited", "True", reason, message)],
          })
        ),
      ])
    )[0];

  /**
   * The controller writes ScalingLimited=True for the scale rate too, with
   * ScaleDownLimit or ScaleUpLimit. Fails if either is filed as the ceiling:
   * an autoscaler scaling 10 down to 2 one pod a minute read, in amber,
   * "wants more replicas than max".
   */
  it.each([
    [
      "ScaleDownLimit",
      "the desired replica count is decreasing faster than the maximum scale rate",
    ],
    [
      "ScaleUpLimit",
      "the desired replica count is increasing faster than the maximum scale rate",
    ],
  ])("calls %s the scale rate, not the ceiling", (reason, message) => {
    const auto = limitedBy(reason, message);
    expect(autoscalerVerdict(auto.facts)).toMatchObject({
      says: "atRate",
      tone: "neutral",
    });
    expect(autoscalerFinding(auto, t)).toEqual({
      tone: "neutral",
      title: "hpa-moving is scaling this as fast as its scale rate allows",
      detail: `T${message.slice(1)}.`,
    });
  });

  /** Fails if a reason this app does not know is taken for the ceiling again. */
  it("says nothing of a limit whose reason it does not know", () => {
    expect(autoscalerFinding(limitedBy("SomethingNew", "words"), t)).toBeNull();
  });
});

describe("the tone a disruption budget is allowed", () => {
  const finding = (over: Partial<Extract<ObjectFacts, { kind: "budget" }>>) => {
    const budget = budgets(conns([governs(pdb("pdb-under-test", over))]))[0];
    return budgetFinding(budget.object.name, budget.facts, t);
  };

  it("says nothing while there is room", () => {
    expect(finding({})).toBeNull();
  });

  /**
   * Before its controller writes a status, a budget's counts are zeros
   * nobody measured. Fails if they read as a budget exactly met.
   */
  it("says nothing of a budget whose status was never written", () => {
    expect(
      finding({
        cannotAllow: null,
        disruptionsAllowed: 0,
        currentHealthy: 0,
        desiredHealthy: 0,
        expectedPods: 0,
      })
    ).toBeNull();
  });

  /**
   * The case `condition-health.ts` already calls advisory: one of three pods
   * restarting spends a budget of two, and the pod that comes back frees it.
   * Colouring it claims a fault the cluster never reported.
   */
  it("states a budget spent for a moment without spending a colour on it", () => {
    const said = finding({
      disruptionsAllowed: 0,
      currentHealthy: 2,
      desiredHealthy: 2,
      expectedPods: 3,
    });
    expect(said?.tone).toBe("neutral");
    expect(said?.title).toContain("no disruption right now");
  });

  it("colours the budget that is below its own floor", () => {
    const said = finding({
      disruptionsAllowed: 0,
      currentHealthy: 1,
      desiredHealthy: 2,
      expectedPods: 3,
    });
    expect(said?.tone).toBe("warn");
    expect(said?.title).toContain("below its own floor");
  });

  /**
   * `minAvailable: 1` over one replica, `maxUnavailable: 0`, `100%`: the
   * budget is exactly met with every pod healthy, so nothing that recovers
   * frees it, and a drain waits on it for good. Filed as spent, it was said
   * in grey beside a drain that would never finish.
   */
  it("warns about a budget that requires every pod it covers", () => {
    const said = finding({
      disruptionsAllowed: 0,
      currentHealthy: 1,
      desiredHealthy: 1,
      expectedPods: 1,
    });
    expect(said?.tone).toBe("warn");
    expect(said?.title).toBe(
      "pdb-under-test cannot allow any disruption: it requires 1 healthy of 1 selected"
    );
    expect(said?.detail).toContain("does not finish");
  });

  /**
   * Short of its floor as well, but "until the missing replicas come back"
   * is not true of a budget that would still allow nothing once they had.
   */
  it("says a budget that requires every pod cannot allow one, even while it is short", () => {
    expect(
      finding({
        disruptionsAllowed: 0,
        currentHealthy: 0,
        desiredHealthy: 1,
        expectedPods: 1,
      })?.title
    ).toContain("cannot allow any disruption");
  });

  /** No pods selected is nothing to evict, not a budget that refuses. */
  it("does not call a budget that selects nothing one that refuses", () => {
    expect(
      finding({
        disruptionsAllowed: 0,
        currentHealthy: 0,
        desiredHealthy: 0,
        expectedPods: 0,
      })?.tone
    ).toBe("neutral");
  });
});

describe("what a drain is told", () => {
  it("names each blocking budget once, however many pods it covers", () => {
    const spent = pdb("pdb-stateful", {
      disruptionsAllowed: 0,
      currentHealthy: 1,
      desiredHealthy: 1,
      expectedPods: 1,
    });
    const podA = ref("Pod", "stateful-demo-0", null);
    const podB = ref("Pod", "stateful-demo-1", null);
    const { blockers, unread } = drainBlockers(
      read([
        governs(spent, podA),
        governs(spent, podB),
        governs(pdb("pdb-log")),
      ]),
      t
    );
    expect(blockers).toHaveLength(1);
    expect(blockers[0].pods).toBe(2);
    expect(unread).toBeNull();
  });

  /**
   * A budget no controller had written a status on was named a blocker,
   * "0 healthy of 0", in a drain's confirmation. Fails if such a budget is
   * a blocker, or is not named as not known.
   */
  it("names a budget with no status as not known, never as a blocker", () => {
    const unwritten = pdb("pdb-new", {
      disruptionsAllowed: 0,
      currentHealthy: 0,
      expectedPods: 0,
      cannotAllow: null,
    });
    const { blockers, unknown } = drainBlockers(read([governs(unwritten)]), t);
    expect(blockers).toEqual([]);
    expect(unknown.map(({ budget }) => budget.object.name)).toEqual([
      "pdb-new",
    ]);
  });

  /**
   * The budgets list was refused, or the node's whole neighbourhood read
   * failed, and the dialog said nothing would refuse to move. Fails if either
   * comes back as budgets read and none found.
   */
  it("says the budgets are unread, not that none blocks, when they could not be read", () => {
    const node = ref("Node", "node-a", null);
    const kept = drainBlockers(
      read([], node, refused("PodDisruptionBudget")),
      t
    );
    expect(kept.blockers).toEqual([]);
    expect(kept.unread).toContain("poddisruptionbudgets is forbidden");

    const failed = drainBlockers(
      { data: undefined, error: new Error("connection reset") },
      t
    );
    expect(failed.unread).toContain("connection reset");

    expect(
      drainBlockers(read([], node, refused("HorizontalPodAutoscaler")), t)
        .unread
    ).toBeNull();
    expect(
      drainBlockers({ data: undefined, error: null }, t).unread
    ).toBeNull();
  });
});

describe("what the Scale dialog reads", () => {
  const delivery: DeliveryIntercept = {
    title: "Scale: Argo CD will undo this",
    subject: "Argo CD",
    lead: "Argo CD will undo this.",
    description: "shop re-applies this object every three minutes.",
    confirmLabel: "Scale anyway",
    where: {
      path: "kustomize",
      revision: null,
      repoUrl: null,
      to: { to: "/c/$cluster" },
    },
  };

  /**
   * The regression this exists to catch. An autoscaler owns `spec.replicas`
   * and takes it back in about fifteen seconds; a Scale dialog that says
   * nothing about it is the same defect the delivery intercept was built for.
   */
  it("warns about an autoscaler", () => {
    const warnings = scaleWarnings(read([governs(hpa("hpa-busy"))]), null, t);
    expect(warnings).toHaveLength(1);
    expect(warnings[0].lead).toContain("hpa-busy");
    expect(warnings[0].description).toContain("1 and 2");
  });

  /**
   * "api owns this replica count" beside a Deployment named api read as the
   * Deployment owning itself. Fails if the lead stops naming the kind.
   */
  it("names the autoscaler's kind in the sentence that says it owns the count", () => {
    const [busy] = scaleWarnings(read([governs(hpa("api"))]), null, t);
    expect(busy.lead).toBe("The autoscaler api will put this number back.");
    const [stuck] = scaleWarnings(
      read([
        governs(
          hpa("api", {
            conditions: [condition("ScalingActive", "False", "Why", "no")],
          })
        ),
      ]),
      null,
      t
    );
    expect(stuck.lead).toBe(
      "The autoscaler api owns this replica count, and is stuck."
    );
  });

  it("says the number stands while the autoscaler cannot act", () => {
    const warnings = scaleWarnings(
      read([
        governs(
          hpa("hpa-blind", {
            conditions: [
              condition(
                "ScalingActive",
                "False",
                "FailedGetResourceMetric",
                "no metrics"
              ),
            ],
          })
        ),
      ]),
      null,
      t
    );
    expect(warnings[0].description).toContain("will stand");
    expect(warnings[0].description).toContain("FailedGetResourceMetric");
  });

  it("carries both reasons, soonest first, without repeating itself", () => {
    const warnings = scaleWarnings(
      read([governs(hpa("hpa-busy"))]),
      delivery,
      t
    );
    expect(warnings.map((w) => w.subject)).toEqual([
      "The autoscaler hpa-busy",
      "Argo CD",
    ]);
    expect(warnings[0].description).not.toEqual(warnings[1].description);
  });

  it("refuses to state a range when two autoscalers claim one workload", () => {
    const warnings = scaleWarnings(
      read([governs(hpa("hpa-a")), governs(hpa("hpa-b"))]),
      null,
      t
    );
    expect(warnings).toHaveLength(1);
    expect(warnings[0].description).toContain("hpa-a, hpa-b");
    expect(warnings[0].description).toContain("undoes the other");
  });

  it("is silent on a workload nothing governs and nothing delivers", () => {
    expect(scaleWarnings(read([]), null, t)).toEqual([]);
  });

  /**
   * The autoscaler list was refused, or the read failed, and the dialog
   * offered a plain Scale while the ownership chain said the replica setter
   * was unread. Fails if unread autoscalers scale as "no autoscaler".
   */
  it("warns that an autoscaler may exist when autoscalers could not be read", () => {
    const [kept] = scaleWarnings(
      read([], workload, refused("HorizontalPodAutoscaler")),
      null,
      t
    );
    expect(kept.subject).toBe("HorizontalPodAutoscaler: not read");
    expect(kept.description).toContain("horizontalpodautoscalers is forbidden");

    const [failed] = scaleWarnings(
      { data: undefined, error: new Error("connection reset") },
      null,
      t
    );
    expect(failed.description).toContain("connection reset");

    expect(
      scaleWarnings(read([], workload, refused("PodDisruptionBudget")), null, t)
    ).toEqual([]);
    expect(scaleWarnings({ data: undefined, error: null }, null, t)).toEqual(
      []
    );
  });

  /**
   * The owner's ask: the way out is offered where the warning is. One
   * autoscaler, working or stuck, brings its bounds and a link to itself;
   * two have no one set of bounds to offer.
   */
  it("carries the one autoscaler's bounds and a link to it", () => {
    const [warning] = scaleWarnings(read([governs(hpa("hpa-busy"))]), null, t);
    expect(warning.autoscaler).toEqual({
      uid: "uid-hpa-busy",
      name: "hpa-busy",
      namespace: "k8s-gui-test",
      minReplicas: 1,
      maxReplicas: 2,
    });
    const params = warning.to?.params as (prev: object) => object;
    expect(warning.to?.to).toBe("/c/$cluster/$resource/$namespace/$name");
    expect(params({ cluster: "staging" })).toEqual({
      cluster: "staging",
      resource: "horizontalpodautoscalers",
      name: "hpa-busy",
      namespace: "k8s-gui-test",
    });
    const [several] = scaleWarnings(
      read([governs(hpa("hpa-a")), governs(hpa("hpa-b"))]),
      null,
      t
    );
    expect(several.autoscaler).toBeUndefined();
  });
});

describe("the bounds an autoscaler will accept", () => {
  /** The API server refuses these; asking it anyway only to show its refusal wastes the round trip. */
  it("refuses a floor below one and a floor above the ceiling", () => {
    expect(boundsProblem(0, 5)).toBe("hpaMinTooLow");
    expect(boundsProblem(Number.NaN, 5)).toBe("hpaMinTooLow");
    expect(boundsProblem(1.5, 5)).toBe("hpaMinTooLow");
    expect(boundsProblem(6, 5)).toBe("hpaMinAboveMax");
    expect(boundsProblem(3, 3)).toBeNull();
    expect(boundsProblem(2, 5)).toBeNull();
  });
});

describe("what the YAML editor's apply reads", () => {
  const delivery: DeliveryIntercept = {
    title: "Apply: Argo CD will undo this",
    subject: "Argo CD",
    lead: "Argo CD will undo this.",
    description: "shop re-applies this object every three minutes.",
    confirmLabel: "Apply anyway",
    where: {
      path: "kustomize",
      revision: null,
      repoUrl: null,
      to: { to: "/c/$cluster" },
    },
  };

  const doc = (replicas: number | null) =>
    [
      "apiVersion: apps/v1",
      "kind: Deployment",
      "metadata:",
      "  name: api",
      "spec:",
      ...(replicas === null ? [] : [`  replicas: ${replicas}`]),
      "  template:",
      "    spec: {}",
      "",
    ].join("\n");

  /**
   * The judgement this whole gate exists for. An autoscaler owns
   * `spec.replicas` and nothing else, so naming it on a save that changed an
   * image tag would be a warning about something that will not happen — and a
   * dialog that is wrong on most saves is one people learn to dismiss unread.
   */
  it("stays quiet about the autoscaler when the save does not touch replicas", () => {
    const governed = read([governs(hpa("hpa-busy"))]);
    const before = doc(3);
    // A real edit somewhere else in the document. Replacing a string with
    // itself would leave `after === before`, and this test would pass even
    // if the gate named the autoscaler on every save — which is the failure
    // it exists to catch.
    const after = before.replace("    spec: {}", "    spec: { nodeName: n1 }");
    expect(after).not.toBe(before);
    expect(
      applyWarnings(governed, null, changesReplicaCount(before, after), t)
    ).toEqual([]);
  });

  it("names the autoscaler when the replica count is what moved", () => {
    const warnings = applyWarnings(
      read([governs(hpa("hpa-busy"))]),
      null,
      changesReplicaCount(doc(3), doc(5)),
      t
    );
    expect(warnings).toHaveLength(1);
    expect(warnings[0].lead).toContain("hpa-busy");
  });

  /**
   * Whether the apply moves the count is read from the cluster, and that read
   * can fail. Unanswered is not "it does not move": the autoscaler is still
   * named, and the warning says which part nobody could check.
   */
  it("still names the autoscaler when nobody could tell whether the count moves", () => {
    const warnings = applyWarnings(
      read([governs(hpa("hpa-busy"))]),
      null,
      null,
      t
    );
    expect(warnings).toHaveLength(1);
    expect(warnings[0].lead).toContain("hpa-busy");
    expect(warnings[0].description).toMatch(
      /^Whether this apply changes the replica count could not be checked/
    );
  });

  /**
   * A delivery controller re-applies the whole object, so it is true whatever
   * was edited — the gate above must never be allowed to swallow it.
   */
  it("warns about delivery on any save, replicas or not", () => {
    const warnings = applyWarnings(read([]), delivery, false, t);
    expect(warnings.map((w) => w.subject)).toEqual(["Argo CD"]);
  });

  it("stacks the two, soonest first, when the save moves replicas too", () => {
    const warnings = applyWarnings(
      read([governs(hpa("hpa-busy"))]),
      delivery,
      true,
      t
    );
    expect(warnings.map((w) => w.subject)).toEqual([
      "The autoscaler hpa-busy",
      "Argo CD",
    ]);
  });
});

describe("one budget verdict on both sides of the IPC boundary", () => {
  /**
   * The budget's own page reads its raw object here, and the drain dialog,
   * the workload pages and Audit read the backend's. Fails when this one
   * drifts from the corpus the backend's evaluator answers too.
   */
  it("answers every case in the shared corpus as the backend does", () => {
    const corpus = JSON.parse(
      readFileSync(
        resolve(process.cwd(), "src/contracts/budget-verdict-conformance.json"),
        "utf8"
      )
    ) as {
      cases: {
        name: string;
        desiredHealthy: number;
        expectedPods: number;
        cannotAllow: boolean;
      }[];
    };
    expect(corpus.cases.length).toBeGreaterThanOrEqual(6);
    for (const each of corpus.cases) {
      expect(
        cannotAllowOf(each.desiredHealthy, each.expectedPods),
        each.name
      ).toBe(each.cannotAllow);
    }
  });
});
