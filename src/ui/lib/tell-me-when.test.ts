import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import type {
  CustomResourceInfo,
  DaemonSetInfo,
  DeploymentInfo,
  JobInfo,
  PodInfo,
  Rollout,
  StatefulSetInfo,
} from "@/generated/types";
import {
  Coalescer,
  judge,
  SAYS_TONE,
  type Says,
  type Verdict,
  type Watch,
} from "./tell-me-when";

function watchOn(kind: Watch["kind"], ask: Watch["ask"]): Watch {
  return {
    id: "w1",
    context: "prod",
    kind,
    namespace: "shop",
    name: "payments",
    ask,
    startedAt: 0,
    status: { state: "watching" },
    baseline: null,
  };
}

/** The verdict the badge prints, which is what a watch is judged by. */
const READY: Rollout = { state: "ready" };
const moving = (updated: number, desired = 3): Rollout => ({
  state: "rollingOut",
  updated,
  desired,
});
const stalled = (message: string): Rollout => ({
  state: "stalled",
  message,
  serving: 2,
});

function deployment(
  replicas: Partial<DeploymentInfo["replicas"]>,
  progressing?: { status: string; reason?: string; message?: string },
  rollout: Rollout = READY
): DeploymentInfo {
  return {
    rollout,
    replicas: { desired: 3, ready: 3, available: 3, updated: 3, ...replicas },
    conditions: progressing
      ? [
          {
            type: "Progressing",
            status: progressing.status,
            reason: progressing.reason ?? null,
            message: progressing.message ?? null,
            lastTransitionTime: null,
          },
        ]
      : [],
  } as DeploymentInfo;
}

/** Feeds looks the way the hook does: baseline carried forward, and the first verdict is the last look. */
function walk(watch: Watch, looks: unknown[]): Verdict[] {
  let current = watch;
  for (const look of looks) {
    const { verdict, baseline } = judge(current, "applied", look);
    current = { ...current, baseline };
    if (verdict) return [verdict];
  }
  return [];
}

describe("a rollout", () => {
  /** Twenty-one looks in motion are one rollout. Fails if any look before the settled one answers. */
  it("answers once, after it has seen the rollout move", () => {
    const looks = [
      deployment({ updated: 1, available: 2, ready: 2 }, undefined, moving(1)),
      ...Array.from({ length: 20 }, (_, i) =>
        deployment(
          { updated: 1 + (i % 3), available: 2, ready: 2 },
          undefined,
          moving(1 + (i % 3))
        )
      ),
      deployment({}, { status: "True", reason: "NewReplicaSetAvailable" }),
    ];
    expect(looks).toHaveLength(22);
    expect(walk(watchOn("Deployment", "rollout"), looks)).toEqual([
      { says: "rolledOut", detail: null },
    ]);
  });

  /**
   * Lena clicked "Tell me when the rollout finishes" on hello-web, 1 of 1
   * ready on revision 2, and the row read "watching for 1 min" until she
   * stopped it: a settled first look armed nothing and waited for movement
   * that never came. Fails if a settled first look leaves the watch open.
   */
  it("answers at once on a Deployment already rolled out when asked, with what it saw", () => {
    const helloWeb = {
      ...deployment({ desired: 1, ready: 1, available: 1, updated: 1 }),
      generation: 2,
      observedGeneration: 2,
      annotations: { "deployment.kubernetes.io/revision": "2" },
    } as DeploymentInfo;
    expect(walk(watchOn("Deployment", "rollout"), [helloWeb])).toEqual([
      {
        says: "alreadyRolledOut",
        detail: {
          key: "rolloutSeenRevision",
          values: { ready: 1, desired: 1, revision: "2" },
        },
      },
    ]);
  });

  /**
   * A spec applied a moment before the click carries a generation the
   * controller has not read, while the counts still describe the old one.
   * Fails if that look is taken for "already rolled out".
   */
  it("follows a Deployment whose newest generation the controller has not read yet", () => {
    const at = (generation: number, observed: number, rollout?: Rollout) =>
      ({
        ...deployment(
          rollout ? { updated: 1, available: 2, ready: 2 } : {},
          undefined,
          rollout
        ),
        generation,
        observedGeneration: observed,
      }) as DeploymentInfo;
    expect(
      walk(watchOn("Deployment", "rollout"), [
        at(3, 2),
        at(3, 3, moving(1)),
        at(3, 3),
      ])
    ).toEqual([{ says: "rolledOut", detail: null }]);
  });

  /**
   * The badge reads the rollout verdict and this read the conditions its
   * own way, so a Deployment the badge called Stalled could leave the wait
   * open. Fails if the Stalled verdict stops ending it as failed.
   */
  it("ends the wait as failed on a Stalled verdict, naming ProgressDeadlineExceeded", () => {
    const message = 'ReplicaSet "payments-7d9" has timed out progressing.';
    const looks = [
      deployment({ updated: 1 }, undefined, moving(1)),
      deployment({ updated: 1 }, undefined, stalled(message)),
    ];
    expect(walk(watchOn("Deployment", "rollout"), looks)).toEqual([
      {
        says: "rolloutFailed",
        detail: `ProgressDeadlineExceeded: ${message}`,
      },
    ]);
  });

  /**
   * Every count at desired is not what the badge calls done: with no pod
   * available it says Unavailable, and the wait said "rolled out" beside it.
   */
  it("does not say rolled out while the badge says anything but Ready", () => {
    const unavailable: Rollout = {
      state: "unavailable",
      reason: "MinimumReplicasUnavailable",
      message: null,
      available: 0,
      desired: 3,
    };
    const short: Rollout = { state: "short", available: 2, desired: 3 };
    expect(
      walk(watchOn("Deployment", "rollout"), [
        deployment({ updated: 1 }, undefined, moving(1)),
        deployment({}, undefined, unavailable),
        deployment({}, undefined, short),
      ])
    ).toEqual([]);
    expect(
      walk(watchOn("Deployment", "rollout"), [
        deployment({ updated: 1 }, undefined, moving(1)),
        deployment({}, undefined, READY),
      ])
    ).toEqual([{ says: "rolledOut", detail: null }]);
  });

  /** A paused rollout moves for nobody, so the wait would never end. Fails if Paused is waited on. */
  it("says Paused at once rather than waiting for ever", () => {
    expect(
      walk(watchOn("Deployment", "rollout"), [
        deployment({ updated: 1 }, undefined, { state: "paused" }),
      ])
    ).toEqual([
      {
        says: "rolloutPaused",
        detail: {
          key: "rolloutSeen",
          values: { ready: 3, desired: 3 },
        },
      },
    ]);
  });

  it("says gone when the object is deleted under it", () => {
    expect(
      judge(watchOn("Deployment", "rollout"), "deleted", null).verdict
    ).toEqual({ says: "gone", detail: null });
  });
});

function pod(ready: boolean, restarts: number, display = "Running"): PodInfo {
  return {
    restartCount: restarts,
    status: { ready, display, message: null, reason: null },
  } as PodInfo;
}

describe("a pod", () => {
  it("says ready once a pod that was not comes up", () => {
    expect(
      walk(watchOn("Pod", "podReady"), [
        pod(false, 0),
        pod(false, 0),
        pod(true, 0),
        pod(true, 0),
      ])
    ).toEqual([{ says: "ready", detail: null }]);
  });

  /** A pod that was already Ready has nothing to come up from; the question is whether it stays. */
  it("says nothing about a pod that was ready all along, until it restarts", () => {
    expect(
      walk(watchOn("Pod", "podReady"), [
        pod(true, 2),
        pod(true, 2),
        pod(false, 3, "CrashLoopBackOff"),
      ])
    ).toEqual([{ says: "crashedAgain", detail: "CrashLoopBackOff" }]);
  });

  /** A crash phase is an answer even when the restart count has not moved yet — the phase is the second half of the OR. Fails if the CRASHED.has clause is dropped. */
  it("says crashed on a crash phase alone, before the restart count moves", () => {
    expect(
      walk(watchOn("Pod", "podReady"), [
        pod(true, 2, "Running"),
        pod(true, 2, "OOMKilled"),
      ])
    ).toEqual([{ says: "crashedAgain", detail: "OOMKilled" }]);
  });
});

/** `updated` follows `current` here: these cases are about reaching the count. */
function statefulSet(
  ready: number,
  current: number,
  desired = 3,
  updated = current
): StatefulSetInfo {
  return {
    rollout: ready === desired ? READY : moving(updated, desired),
    replicas: { desired, ready, current, updated },
  } as StatefulSetInfo;
}

function daemonSet(
  ready: number,
  current: number,
  desired = 3,
  updated = current
): DaemonSetInfo {
  return {
    rollout: ready === desired ? READY : moving(updated, desired),
    desired,
    current,
    ready,
    updated,
  } as DaemonSetInfo;
}

describe("a statefulset or daemonset", () => {
  /** rolloutOf settles these two on their own replica fields, separate code from the Deployment arm. Fails if the StatefulSet arm stops settling. */
  it("says rolled out once a statefulset reaches its desired replicas", () => {
    expect(
      walk(watchOn("StatefulSet", "rollout"), [
        statefulSet(1, 1),
        statefulSet(3, 3),
      ])
    ).toEqual([{ says: "rolledOut", detail: null }]);
  });

  /** Fails if the DaemonSet arm stops settling. */
  it("says rolled out once a daemonset reaches its desired count", () => {
    expect(
      walk(watchOn("DaemonSet", "rollout"), [daemonSet(1, 1), daemonSet(3, 3)])
    ).toEqual([{ says: "rolledOut", detail: null }]);
  });
});

describe("a job", () => {
  /**
   * The list once called a Job Failed when any pod failed, so the wait
   * ended as failed on a retry the controller went on to win.
   */
  it("keeps waiting on a Job that is retrying, and names the controller's reason when it fails", () => {
    expect(
      walk(watchOn("Job", "jobOutcome"), [
        { status: "Retrying", failed: 2, failure: null } as JobInfo,
      ])
    ).toEqual([]);
    expect(
      walk(watchOn("Job", "jobOutcome"), [
        {
          status: "Failed",
          failed: 7,
          failure: { reason: "BackoffLimitExceeded", message: null },
        } as JobInfo,
      ])
    ).toEqual([{ says: "failed", detail: "BackoffLimitExceeded" }]);
  });

  it("answers as soon as it is over, even on the first look", () => {
    expect(
      walk(watchOn("Job", "jobOutcome"), [{ status: "Failed" } as JobInfo])
    ).toEqual([{ says: "failed", detail: null }]);
    expect(
      walk(watchOn("Job", "jobOutcome"), [
        { status: "Running" } as JobInfo,
        { status: "Complete" } as JobInfo,
      ])
    ).toEqual([{ says: "succeeded", detail: null }]);
  });
});

function certificate(
  notAfter: string,
  revision: number,
  ready = "True"
): CustomResourceInfo {
  return {
    annotations: { "cert-manager.io/certificate-revision": String(revision) },
    status: { notAfter, conditions: [{ type: "Ready", status: ready }] },
  } as unknown as CustomResourceInfo;
}

describe("a certificate", () => {
  it("says renewed when the expiry moves out and the certificate is Ready", () => {
    expect(
      walk(watchOn("Certificate", "renewed"), [
        certificate("2026-10-01T00:00:00Z", 3),
        certificate("2026-10-01T00:00:00Z", 3),
        certificate("2026-10-01T00:00:00Z", 4, "False"),
        certificate("2026-12-30T00:00:00Z", 4),
      ])
    ).toEqual([{ says: "renewed", detail: "2026-12-30T00:00:00Z" }]);
  });

  /** Issuance failing is its own verdict, distinct from renewed, carrying the controller's words. Fails if that branch is dropped. */
  it("says issuance failed when Issuing goes False with a message and the expiry has not moved", () => {
    const failing = {
      annotations: { "cert-manager.io/certificate-revision": "3" },
      status: {
        notAfter: "2026-10-01T00:00:00Z",
        conditions: [
          { type: "Ready", status: "False" },
          {
            type: "Issuing",
            status: "False",
            message: "order errored: 429 rate limited",
          },
        ],
      },
    } as unknown as CustomResourceInfo;
    expect(
      walk(watchOn("Certificate", "renewed"), [
        certificate("2026-10-01T00:00:00Z", 3),
        failing,
      ])
    ).toEqual([
      { says: "issuanceFailed", detail: "order errored: 429 rate limited" },
    ]);
  });
});

describe("a certificate under cert-manager's server-side apply", () => {
  /**
   * There a healthy certificate keeps Issuing=False with the reason `Issued`
   * and "The certificate has been successfully issued": every watch on one
   * answered "issuance failed" with those words on its second look. Fails if
   * an issued certificate is told as a failed issuance.
   */
  it("does not say issuance failed of a certificate whose Issuing says Issued", () => {
    const issued = {
      annotations: { "cert-manager.io/certificate-revision": "3" },
      status: {
        notAfter: "2026-10-01T00:00:00Z",
        conditions: [
          { type: "Ready", status: "True" },
          {
            type: "Issuing",
            status: "False",
            reason: "Issued",
            message: "The certificate has been successfully issued",
          },
        ],
      },
    } as unknown as CustomResourceInfo;
    expect(
      walk(watchOn("Certificate", "renewed"), [issued, issued, issued])
    ).toEqual([]);
  });
});

describe("coalescing", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  /** Three pods coming up in the same second are one event to the person, not three notifications. */
  it("sends what arrived within the window as one batch", () => {
    const flush = vi.fn();
    const c = new Coalescer<string>(flush, 1_000, 10_000);
    c.push("a");
    vi.advanceTimersByTime(500);
    c.push("b");
    vi.advanceTimersByTime(400);
    c.push("c");
    expect(flush).not.toHaveBeenCalled();
    vi.advanceTimersByTime(100);
    expect(flush).toHaveBeenCalledTimes(1);
    expect(flush).toHaveBeenCalledWith(["a", "b", "c"]);
  });

  /** A stream of answers is a stream of notifications without the quiet after each one. */
  it("holds what arrives in the quiet after a notification for its end", () => {
    const flush = vi.fn();
    const c = new Coalescer<string>(flush, 1_000, 10_000);
    c.push("a");
    vi.advanceTimersByTime(1_000);
    c.push("b");
    vi.advanceTimersByTime(4_000);
    c.push("c");
    vi.advanceTimersByTime(5_999);
    expect(flush).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(flush).toHaveBeenLastCalledWith(["b", "c"]);
    vi.advanceTimersByTime(10_000);
    c.push("d");
    vi.advanceTimersByTime(1_000);
    expect(flush).toHaveBeenLastCalledWith(["d"]);
    expect(flush).toHaveBeenCalledTimes(3);
  });
});

describe("the tone a verdict is shown in", () => {
  const failures: Says[] = [
    "rolloutFailed",
    "crashedAgain",
    "failed",
    "drainFailed",
    "issuanceFailed",
    "forwardDied",
  ];
  const notFailures: Says[] = [
    "rolledOut",
    "alreadyRolledOut",
    "rolloutPaused",
    "ready",
    "succeeded",
    "drained",
    "drainStopped",
    "drainCancelled",
    "renewed",
    "gone",
    "lostSight",
    // An action that ran out of time may well have worked; the app only
    // stopped being able to say.
    "timedOut",
  ];

  /** The third-state rule on the dot: an ending that is not a failure must never wear the failure tone. Fails if a non-failure verdict is mapped to bg-err again (the fallback that painted `gone` red). */
  it.each(notFailures)("does not paint %s with the failure tone", (says) => {
    expect(SAYS_TONE[says]).not.toBe("bg-err");
  });

  it.each(failures)("paints %s with the failure tone", (says) => {
    expect(SAYS_TONE[says]).toBe("bg-err");
  });
});

describe("the generation accepted by Apply", () => {
  const askedAt = 1_700_000_100_000;
  const accepted = (kind: Watch["kind"] = "Deployment"): Watch => ({
    ...watchOn(kind, "rollout"),
    after: {
      action: "apply",
      replicas: null,
      generationBefore: null,
      askedAt,
      applied: { uid: "original", generation: 7 },
    },
  });
  const identity = { uid: "original", generation: 7, observedGeneration: 7 };
  const settled = { ...deployment({}), ...identity };
  const started = { ...settled, rollout: moving(1) };

  /** A delayed subscription can start after every pod has already moved to the applied revision. */
  it.each(["Deployment", "DaemonSet", "StatefulSet"] as const)(
    "recognises a settled %s on its first matching event",
    (kind) => {
      const current =
        kind === "DaemonSet"
          ? { ...identity, ...settled.replicas, rollout: READY }
          : settled;
      expect(walk(accepted(kind), [current])).toEqual([
        {
          says: "rolledOut",
          detail: { key: "rolloutSeen", values: { ready: 3, desired: 3 } },
        },
      ]);
    }
  );

  /** An earlier report, incomplete metadata or an unread status cannot prove that Apply rolled out. */
  it.each([
    ["missing UID", { uid: "" }],
    ["missing generation", { generation: null }],
    ["old generation", { generation: 6, observedGeneration: 6 }],
    ["missing observation", { observedGeneration: null }],
    ["lagging observation", { observedGeneration: 6 }],
    ["different observation", { observedGeneration: 8 }],
    ["unread pods", { rollout: { state: "podsUnread", controller: READY } }],
    ["unreplaced pods", { replicas: { ...settled.replicas, updated: 1 } }],
  ] as const)("withholds a verdict for %s even after progress", (_, change) => {
    const watch = accepted();
    const report = { ...settled, ...change };
    expect(walk(watch, [started, report])).toEqual([]);
    expect(walk(watch, [report, settled])[0]?.says).toBe("rolledOut");
  });

  /** Restored watches from an older release do not establish which object or generation was applied. */
  it("does not infer an applied generation from a later change without a receipt", () => {
    const watch = accepted();
    delete watch.after!.applied;
    expect(walk(watch, [started, settled])).toEqual([]);
  });

  /** A namesake and a later spec are different outcomes. Neither one proves success or failure. */
  it.each([
    ["rolloutReplaced", { uid: "other", generation: 1, observedGeneration: 1 }],
    ["rolloutSuperseded", { generation: 8, observedGeneration: 8 }],
  ] as const)(
    "ends with %s instead of reporting a different rollout",
    (says, change) => {
      for (const rollout of [READY, stalled("not our failure")]) {
        expect(
          walk(accepted(), [started, { ...settled, ...change, rollout }])
        ).toEqual([{ says, detail: null }]);
      }
      expect(SAYS_TONE[says]).toBe("bg-fg-fnt");
    }
  );

  /** A failure after PATCH can already be visible when the editor finally verifies its connection. */
  it("accepts only a failure of the observed generation since the original PATCH", () => {
    const failed = (at: number) => ({
      ...settled,
      rollout: stalled("deadline reached"),
      conditions: [
        { type: "Progressing", lastTransitionTime: new Date(at).toISOString() },
      ],
    });
    expect(walk(accepted(), [failed(askedAt - 1000)])).toEqual([]);
    expect(
      walk(accepted(), [
        { ...failed(askedAt + 1000), observedGeneration: null },
      ])
    ).toEqual([]);
    expect(walk(accepted(), [failed(askedAt + 1000)])).toEqual([
      {
        says: "rolloutFailed",
        detail: "ProgressDeadlineExceeded: deadline reached",
      },
    ]);
  });
});

describe("an action being followed", () => {
  const after = (
    action: "restart" | "scale" | "apply" | "image",
    replicas: number | null = null,
    generationBefore: number | null = 4
  ) => ({
    ...watchOn("Deployment", "rollout"),
    after: { action, replicas, generationBefore },
    deadline: 120_000,
  });
  const look = (
    generation: number,
    observed: number,
    replicas: Partial<DeploymentInfo["replicas"]> = {},
    revision = "8",
    rollout: Rollout = READY
  ): DeploymentInfo => ({
    ...deployment(replicas, undefined, rollout),
    generation,
    observedGeneration: observed,
    annotations: { "deployment.kubernetes.io/revision": revision },
  });

  /**
   * The Deployment looked fine before the click and looks fine for a
   * second after it. Saying "rolled out" on that second is the lie this
   * exists to avoid: nothing is said until the generation moved past the
   * one the page saw before the click.
   */
  it("says nothing on a settled look whose generation is the one before the click", () => {
    expect(walk(after("restart"), [look(4, 4), look(4, 4)])).toEqual([]);
  });

  it("says rolled out only once the new generation is observed and settled", () => {
    expect(
      walk(after("restart"), [
        look(4, 4),
        look(5, 4, { updated: 1, ready: 2 }, "8", {
          state: "unobserved",
          available: 2,
          desired: 5,
        }),
        look(5, 5, { updated: 3, ready: 3 }, "9"),
      ])
    ).toEqual([
      {
        says: "rolledOut",
        detail: {
          key: "rolloutSeenRevision",
          values: { ready: 3, desired: 3, revision: "9" },
        },
      },
    ]);
  });

  it("acknowledges a scale by the count asked for, not by a generation the page did not know", () => {
    expect(
      walk(after("scale", 5, null), [
        look(4, 4, { desired: 3 }),
        look(5, 5, { desired: 5, ready: 3, updated: 5, available: 3 }, "8", {
          state: "short",
          available: 3,
          desired: 5,
        }),
        look(5, 5, { desired: 5, ready: 5, updated: 5, available: 5 }),
      ])
    ).toEqual([
      {
        says: "rolledOut",
        detail: {
          key: "rolloutSeenRevision",
          values: { ready: 5, desired: 5, revision: "8" },
        },
      },
    ]);
  });

  it("carries the controller's words when the rollout it follows gives up", () => {
    expect(
      walk(after("image"), [
        look(4, 4),
        look(
          5,
          5,
          { updated: 1, ready: 2 },
          "8",
          stalled("ReplicaSet has timed out progressing.")
        ),
      ])
    ).toEqual([
      {
        says: "rolloutFailed",
        detail:
          "ProgressDeadlineExceeded: ReplicaSet has timed out progressing.",
      },
    ]);
  });

  /**
   * The apiserver bumps `generation` the moment the action lands, while the
   * status still describes the rollout before it. A Deployment already stuck
   * with `Progressing=False` therefore answered "failed" within a second of
   * the click — with the *previous* revision's message — and the watch then
   * closed, so the fix it was following could never report success. The
   * success arm had refused a stale "yes" all along; this is the same
   * suspicion applied to a "no".
   */
  it("does not read a failure the reader's action cannot have caused", () => {
    const asked = 1_700_000_100_000;
    const stuck = (at: string | null) => ({
      ...look(
        8,
        7,
        { updated: 1, ready: 2 },
        "8",
        stalled("the previous rollout timed out.")
      ),
      conditions: [
        {
          type: "Progressing",
          status: "False",
          reason: "ProgressDeadlineExceeded",
          message: "the previous rollout timed out.",
          lastTransitionTime: at,
        },
      ],
    });
    const watch = {
      ...after("image", null, 7),
      after: {
        action: "image" as const,
        replicas: null,
        generationBefore: 7,
        askedAt: asked,
      },
    };

    // Stamped a minute before the click: somebody else's rollout.
    expect(
      walk(watch, [stuck(new Date(asked - 60_000).toISOString())])
    ).toEqual([]);

    // Stamped after it: this one, and it is the reader's to hear about.
    expect(walk(watch, [stuck(new Date(asked + 1_000).toISOString())])).toEqual(
      [
        {
          says: "rolloutFailed",
          detail: "ProgressDeadlineExceeded: the previous rollout timed out.",
        },
      ]
    );
  });

  /**
   * `generation` moves the instant the apiserver accepts the write, but the
   * replica counts still describe the rollout before it — so the first look
   * after a click is the *old* rollout, complete and settled, wearing the new
   * generation. Answering "rolled out" there reports the state the reader was
   * trying to leave. Fails if the `observedGeneration` half of the success
   * arm is dropped.
   */
  it("says nothing while the controller has not looked at the generation yet", () => {
    expect(
      walk(after("image"), [
        look(4, 4),
        look(5, 4, {}, "8"),
        look(5, 5, {}, "9"),
      ])
    ).toEqual([
      {
        says: "rolledOut",
        detail: {
          key: "rolloutSeenRevision",
          values: { ready: 3, desired: 3, revision: "9" },
        },
      },
    ]);
  });

  /**
   * Same suspicion on the failure arm, where the cluster left no stamp to
   * settle it: an unobserved generation means the `Progressing=False` on
   * screen is about the rollout before the click. Fails if the fallback
   * stops asking whether the controller has caught up.
   */
  it("holds a failure with no stamp until the controller has looked", () => {
    const stuck = (observed: number, message: string) => ({
      ...look(8, observed, { updated: 1, ready: 2 }, "8", stalled(message)),
      conditions: [
        {
          type: "Progressing",
          status: "False",
          reason: "ProgressDeadlineExceeded",
          message,
          lastTransitionTime: null,
        },
      ],
    });
    expect(
      walk(after("image", null, 7), [
        stuck(7, "the rollout before the click timed out."),
        stuck(8, "this rollout timed out."),
      ])
    ).toEqual([
      {
        says: "rolloutFailed",
        detail: "ProgressDeadlineExceeded: this rollout timed out.",
      },
    ]);
  });

  /**
   * `detail` is documented as "the cluster's own words", and for a rollout
   * it was ours: `seenWords` built "3 of 3 ready, revision 8" in English at
   * judge time, and both readers — the Watching tab and the desktop
   * notification — printed it to a Russian reader as it was. A key survives
   * the trip and becomes words where the translator is.
   */
  it("carries its own sentence as a key and the cluster's as a string", () => {
    const [ours] = walk(after("restart"), [look(4, 4), look(5, 5, {}, "9")]);
    expect(typeof ours.detail).toBe("object");

    const [theirs] = walk(after("image"), [
      look(4, 4),
      look(
        5,
        5,
        { updated: 1, ready: 2 },
        "8",
        stalled("ReplicaSet has timed out progressing.")
      ),
    ]);
    expect(theirs.detail).toBe(
      "ProgressDeadlineExceeded: ReplicaSet has timed out progressing."
    );
  });

  /**
   * The two kinds whose only counts are `desired`/`ready`/`current`, all of
   * which are already satisfied the instant the template changes. The
   * controller's first status write after a restart carries
   * `observedGeneration` caught up and every pod still Ready — it has only
   * *requested* the first deletion — so without `updated` the watch answered
   * "rolled out, 3 of 3 ready" while all three pods were the old ones.
   *
   * Under `updateStrategy: OnDelete` it is not a race but a certainty:
   * nothing ever rolls, and every count except `updated` sits at `desired`
   * forever. Verified on kind — `kubectl rollout restart` on an OnDelete
   * StatefulSet bumps the generation, the status catches up, and the pod is
   * not replaced.
   */
  it.each([
    [
      "StatefulSet",
      (updated: number) => ({
        name: "payments",
        namespace: "shop",
        generation: 5,
        observedGeneration: 5,
        rollout: READY,
        replicas: { desired: 3, ready: 3, current: 3, updated },
      }),
    ],
    [
      "DaemonSet",
      (updated: number) => ({
        name: "payments",
        namespace: "shop",
        generation: 5,
        observedGeneration: 5,
        rollout: READY,
        desired: 3,
        ready: 3,
        current: 3,
        updated,
      }),
    ],
  ])(
    "holds a %s restart until the pods are on the new template",
    (kind, look) => {
      const watch = {
        ...watchOn(kind as Watch["kind"], "rollout"),
        after: {
          action: "restart" as const,
          replicas: null,
          generationBefore: 4,
        },
        deadline: 120_000,
      };
      // Every count at `desired` except the one that says which template.
      expect(walk(watch, [look(0)])).toEqual([]);
      expect(walk(watch, [look(2)])).toEqual([]);
      expect(walk(watch, [look(3)])).toEqual([
        {
          says: "rolledOut",
          detail: { key: "rolloutSeen", values: { ready: 3, desired: 3 } },
        },
      ]);
    }
  );

  /**
   * What `generationBefore: null` costs, and why the peek stopped passing it.
   *
   * Without it `acknowledged` has only `unsettledSeen` to go on: the first
   * look sets the baseline's generation to whatever it already is, so
   * "moved past the one before the click" can never become true, and the
   * watch must catch the object mid-rollout to recognise it at all. A
   * rollout already finished by the first watch event — a one-replica set,
   * or a restart with nothing to roll — is then never acknowledged, and a
   * restart that worked times out saying nothing happened.
   */
  it("acknowledges a restart from the generation the page already had", () => {
    const look = (generation: number, updated: number) => ({
      name: "payments",
      namespace: "shop",
      generation,
      observedGeneration: generation,
      rollout: READY,
      replicas: { desired: 1, ready: 1, current: 1, updated },
    });
    const following = (generationBefore: number | null) => ({
      ...watchOn("StatefulSet", "rollout"),
      after: { action: "restart" as const, replicas: null, generationBefore },
      deadline: 120_000,
    });

    // Settled on the very first look, as a one-replica rollout can be.
    expect(walk(following(4), [look(5, 1)])).toEqual([
      {
        says: "rolledOut",
        detail: { key: "rolloutSeen", values: { ready: 1, desired: 1 } },
      },
    ]);
    // The same looks with nothing to compare against: never acknowledged.
    expect(walk(following(null), [look(5, 1)])).toEqual([]);
  });

  /** A restart on a paused Deployment lands and rolls nothing; the wait says so instead of timing out. */
  it("says Paused once the action has landed on a paused rollout", () => {
    expect(
      walk(after("restart"), [
        look(4, 4, {}, "8", { state: "paused" }),
        look(5, 5, {}, "8", { state: "paused" }),
      ])
    ).toEqual([
      {
        says: "rolloutPaused",
        detail: {
          key: "rolloutSeenRevision",
          values: { ready: 3, desired: 3, revision: "8" },
        },
      },
    ]);
  });

  it("remembers the last look in words, for the timeout to say", () => {
    let current = after("restart");
    for (const l of [
      look(4, 4),
      look(5, 4, { updated: 1, ready: 2 }, "8", moving(1)),
    ]) {
      current = { ...current, baseline: judge(current, "applied", l).baseline };
    }
    expect(current.baseline?.seen).toEqual({
      key: "rolloutSeenRevision",
      values: { ready: 2, desired: 3, revision: "8" },
    });
  });
});
