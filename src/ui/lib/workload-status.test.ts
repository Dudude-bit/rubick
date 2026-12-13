import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vite-plus/test";

import type { PodStart, Rollout } from "@/generated/types";
import { translate } from "@/i18n";
import type { T } from "@/i18n/useT";
import { statusRole } from "./status-role";
import {
  type PodCounts,
  NEEDS_ATTENTION,
  ROLLOUT_CODES,
  attentionOf,
  lastRunOut,
  readyBesideBadge,
  rolloutLine,
  rolloutStatusOf,
  rolloutVerdict,
  podCounts,
  podsAhead,
  rowsWithStarts,
  startsOf,
  watchedWorkload,
  withStarts,
  workloadRole,
  workloadStatus,
  workloadWord as rolloutWord,
} from "./workload-status";

const t = ((section: string, key: string) => `${section}.${key}`) as T;

const EVERY: Rollout[] = [
  { state: "idle" },
  { state: "stalled", message: "timed out", serving: 2 },
  {
    state: "unavailable",
    reason: "MinimumReplicasUnavailable",
    message: null,
    available: 0,
    desired: 2,
  },
  { state: "paused" },
  { state: "unobserved", available: 1, desired: 2 },
  { state: "rollingOut", updated: 1, desired: 3 },
  { state: "comingUp", available: 1, desired: 2 },
  { state: "short", available: 2, desired: 3 },
  { state: "ready" },
  { state: "scalingDown", current: 2, desired: 1 },
];

describe("the word a workload's rollout comes to", () => {
  const shared = JSON.parse(
    readFileSync(
      resolve(process.cwd(), "src/contracts/rollout-codes.json"),
      "utf8"
    )
  ) as { codes: Record<string, string>; needsAttention: string[] };

  /** The overview prints the backend's word for the same Deployment the list draws with this one. */
  it("prints the word the shared file states for every state", () => {
    expect(ROLLOUT_CODES).toEqual(shared.codes);
    expect([...NEEDS_ATTENTION].sort()).toEqual(
      [...shared.needsAttention].sort()
    );
  });

  /**
   * The `search` and `payments` cases: a rollout past its deadline, and one
   * with no pod available, both read as calm blue Progressing or green Ready
   * when the word came from replica counts.
   */
  it("colours a stalled rollout and an unavailable one as faults", () => {
    expect(statusRole(workloadStatus(EVERY[1]))).toBe("err");
    expect(statusRole(workloadStatus(EVERY[2]))).toBe("err");
  });

  /** A word statusRole does not know turns the badge grey with nothing failing. */
  it("only ever says something statusRole has a colour for", () => {
    const roles = EVERY.map((rollout) => statusRole(workloadStatus(rollout)));
    expect(roles).toEqual([
      "neutral",
      "err",
      "err",
      "warn",
      "pending",
      "pending",
      "pending",
      "warn",
      "ok",
      "pending",
    ]);
  });

  /**
   * Lena's scale from 1 to 2 drew a red "Unavailable" while a pod served.
   * Fails if pods coming up wear a fault's colour or go without a sentence.
   */
  it("draws pods coming up as progress, with a sentence, never as a fault", () => {
    const comingUp: Rollout = { state: "comingUp", available: 1, desired: 2 };
    expect(workloadStatus(comingUp)).toBe("Progressing");
    expect(statusRole(workloadStatus(comingUp))).toBe("pending");
    expect(NEEDS_ATTENTION.has("comingUp")).toBe(false);
    expect(rolloutLine(comingUp, t)).toEqual({
      tone: "info",
      text: "readings.rolloutComingUp",
      said: null,
    });
  });

  /** orders-db scaled 2 to 1 read green Ready at 2/1. Fails if a set with
   *  pods still to remove reads settled, or wears a fault's colour. */
  it("draws a scale-down still under way as progress with its counts", () => {
    const down: Rollout = { state: "scalingDown", current: 2, desired: 1 };
    expect(workloadStatus(down)).toBe("Progressing");
    expect(NEEDS_ATTENTION.has("scalingDown")).toBe(false);
    const en: T = (section, key, values) =>
      translate("en", section, key, values);
    expect(rolloutLine(down, en)).toEqual({
      tone: "info",
      text: "Scaling down to 1 pod (currently 2)",
      said: null,
    });
  });

  /** One remaining pod was printed as “1 pods” when the target dropped to zero. */
  it("labels the last pod going away as progress toward zero", () => {
    const down: Rollout = { state: "scalingDown", current: 1, desired: 0 };
    const en: T = (section, key, values) =>
      translate("en", section, key, values);
    expect(workloadStatus(down)).toBe("Progressing");
    expect(rolloutLine(down, en)?.text).toBe(
      "Scaling down to 0 pods (currently 1)"
    );
  });

  /** Ready and Idle are the whole story; every other state owes a sentence. */
  it("has a sentence for every state but the settled two", () => {
    for (const rollout of EVERY) {
      const settled = rollout.state === "ready" || rollout.state === "idle";
      expect(rolloutLine(rollout, t) === null).toBe(settled);
    }
    expect(rolloutLine(EVERY[1], t)?.said).toBe("timed out");
  });

  /** The shared report says the badge's word beside the count, and only when it is not ready. */
  it("puts the word beside the count only when the rollout is not settled", () => {
    expect(rolloutStatusOf(2, 2, { state: "ready" }, t)).toEqual({
      text: "count.slashReady",
      role: "ok",
      unread: false,
    });
    expect(rolloutStatusOf(2, 2, EVERY[1], t)).toEqual({
      text: "statusWords.stalled · count.slashReady",
      role: "err",
      unread: false,
    });
  });

  /**
   * Lena's Deployment header read "Готов 1/1 готовы", the badge's word and
   * then the count's. Fails if the count beside a Ready badge says ready
   * again, or one beside any other verdict stops saying what it counts.
   */
  /**
   * The page header said Progressing while the Overview and kubectl still
   * said Ready, and on Sam's drains "coming up" 290 to 440 ms before any
   * replacement pod existed. Fails if the pods' answer is not said where
   * they are ahead of the controller, is said where they agree, or names a
   * pod coming up that no pod read is.
   */
  it("says what the pods that exist say beside a verdict they are ahead of, and only then", () => {
    const ready: Rollout = { state: "ready" };
    const ru: T = (section, key, values) =>
      translate("ru", section, key, values);
    const pods = (counts: Partial<PodCounts>): PodCounts => ({
      ready: 0,
      failing: 0,
      starting: 0,
      terminating: 0,
      ...counts,
    });
    expect(podsAhead(ready, pods({ starting: 1 }), 1, ru)).toEqual({
      text: "по подам: поднимаются, готово 0 из 1",
      role: "pending",
    });
    expect(podsAhead(ready, pods({ ready: 2, failing: 1 }), 3, ru)).toEqual({
      text: "по подам: сбоит 1, готово 2 из 3",
      role: "warn",
    });
    expect(podsAhead(ready, pods({ terminating: 1 }), 1, ru)).toEqual({
      text: "по подам: 1 завершается, готово 0 из 1",
      role: "warn",
    });
    expect(podsAhead(ready, pods({ terminating: 2 }), 2, t)?.text).toBe(
      "count.podsSayTerminating"
    );
    expect(podsAhead(ready, pods({ ready: 1 }), 2, ru)).toEqual({
      text: "по подам: готово 1 из 2",
      role: "warn",
    });
    expect(podsAhead(ready, pods({ ready: 1 }), 1, ru)).toBeNull();
    expect(podsAhead(ready, null, 1, ru)).toBeNull();
    expect(
      podsAhead(
        { state: "comingUp", available: 0, desired: 1 },
        pods({ starting: 1 }),
        1,
        ru
      )
    ).toBeNull();
  });

  /** Fails if a pod on its way out is counted ready or coming up, or a crash loop between its crashes is counted ready. */
  it("counts a page's pods as their rows paint them", () => {
    const status = { display: "Running", ready: true, exitUnreported: false };
    const now = Date.parse("2026-10-12T17:00:00Z");
    expect(
      podCounts(
        [
          { start: { state: "settled" }, status },
          {
            start: { state: "settled" },
            status: { ...status, display: "Terminating" },
          },
          {
            start: { state: "starting", until: "2026-10-12T17:01:00Z" },
            status: { ...status, ready: false, display: "ContainerCreating" },
          },
          {
            start: { state: "settled" },
            status: { ...status, loopingUntil: "2026-10-12T17:05:00Z" },
          },
        ],
        now
      )
    ).toEqual({ ready: 1, failing: 1, starting: 1, terminating: 1 });
  });

  it("says ready once beside a Ready badge", () => {
    const ru: T = (section, key, values) =>
      translate("ru", section, key, values);
    expect(readyBesideBadge(1, 1, { state: "ready" }, ru)).toBe("1/1");
    expect(readyBesideBadge(0, 2, EVERY[1], ru)).toBe("0/2 готовы");
    expect(readyBesideBadge(0, 2, EVERY[1], t)).toBe("count.slashReady");
  });

  /**
   * Lena's shared Deployment report said "Stalled" in English among Russian
   * words. Fails if the report goes back to the code, or if the colour moves
   * with the word: the role is still read from the English code.
   */
  it("words the report's verdict in the reader's language and keeps its colour", () => {
    const ru: T = (section, key, values) =>
      translate("ru", section, key, values);
    expect(rolloutStatusOf(0, 2, EVERY[1], ru)).toEqual({
      text: "Застрял · 0/2 готовы",
      role: "err",
      unread: false,
    });
    expect(rolloutWord({ state: "short", available: 2, desired: 3 }, ru)).toBe(
      "Деградировал"
    );
    expect(rolloutWord(EVERY[0], ru)).toBe("Простаивает");
    expect(rolloutWord(EVERY[2], ru)).toBe("Недоступен");
  });
});

const setCorpus = JSON.parse(
  readFileSync(
    resolve(process.cwd(), "src/contracts/set-rollout-conformance.json"),
    "utf8"
  )
) as {
  now: string;
  cases: {
    name: string;
    rollout: Rollout;
    pods: PodStart[] | null;
    is: Rollout;
  }[];
};

describe("a set's verdict with its pods asked", () => {
  /**
   * The list reads a set's pods here and its page, peek and Needs attention
   * read them in Rust. Fails if this side answers any case of the shared
   * corpus differently, which would put two words on one scale.
   */
  it("answers every case in the shared corpus as the backend does", () => {
    const now = Date.parse(setCorpus.now);
    for (const { name, rollout, pods, is } of setCorpus.cases)
      expect(withStarts(rollout, pods, now), name).toEqual(is);
  });

  /**
   * The list wakes on the latest start to run out instead of on every tick.
   * Fails if that instant answers any case differently from the clock itself.
   */
  it("answers the same at the latest start to run out as at the clock it stands for", () => {
    const now = Date.parse(setCorpus.now);
    for (const { name, rollout, pods } of setCorpus.cases) {
      const deadlines = (pods ?? []).flatMap((pod) =>
        pod.state === "starting" || pod.state === "up"
          ? [Date.parse(pod.until)]
          : []
      );
      expect(
        withStarts(rollout, pods, lastRunOut(deadlines, now)),
        name
      ).toEqual(withStarts(rollout, pods, now));
    }
  });
});

describe("the object a page's watch delivered", () => {
  const read = { uid: "a", rollout: { state: "ready" } as Rollout, ready: 1 };
  const short: Rollout = { state: "short", available: 0, desired: 1 };
  const starting: PodStart = {
    state: "starting",
    until: "2026-10-12T17:00:00Z",
  };
  const now = Date.parse("2026-10-12T16:59:00Z");

  /**
   * Sam's Deployment header trailed kubectl by up to 0.6 s, waiting on a
   * read after its watch had the object. Fails if the watch's object is not
   * what the page draws, or another object of its name is.
   */
  it("is what the page draws, where it is the object the page read", () => {
    const delivered = {
      uid: "a",
      rollout: { state: "ready" } as Rollout,
      ready: 0,
    };
    expect(watchedWorkload(read, delivered, [], now)).toBe(delivered);
    expect(watchedWorkload(read, { ...delivered, uid: "b" }, [], now)).toBe(
      read
    );
    expect(watchedWorkload(read, undefined, [], now)).toBe(read);
  });

  /**
   * The watch carries the controller's verdict alone; a read asks the pods.
   * Fails if a gap the page's pods explain is not asked of them, or one
   * whose pods are not in hand claims they were not read instead of keeping
   * the read's answer.
   */
  it("asks the page's pods what a read would, and keeps the read's answer without them", () => {
    const delivered = { ...read, ready: 0, rollout: short };
    expect(watchedWorkload(read, delivered, [starting], now)?.rollout).toEqual({
      state: "comingUp",
      available: 0,
      desired: 1,
    });
    expect(watchedWorkload(read, delivered, [], now)?.rollout).toBe(short);
    expect(watchedWorkload(read, delivered, null, now)?.rollout).toBe(
      read.rollout
    );
    const ready = { ...read, rollout: { state: "ready" } as Rollout };
    expect(
      watchedWorkload({ ...read, rollout: short }, ready, null, now)?.rollout
    ).toBe(ready.rollout);
  });
});

describe("a list's clock", () => {
  /**
   * A row whose pod has just come up reads coming up until that window runs
   * out. Fails if that instant is not one the list wakes at, leaving the row
   * blue past it until something else redraws the list.
   */
  it("wakes when a pod that has just come up runs out of its window", () => {
    const starts = startsOf([
      {
        namespace: "shop",
        start: { state: "up", until: "2026-10-08T10:09:59Z" },
        workload: { kind: "Deployment", name: "big-pull" },
      },
    ]);
    expect(starts.deadlines).toEqual([Date.parse("2026-10-08T10:09:59Z")]);
  });
});

describe("a verdict whose pods were not read", () => {
  const counted: Rollout = {
    state: "unavailable",
    reason: "MinimumReplicasUnavailable",
    message: "Deployment does not have minimum availability.",
    available: 0,
    desired: 1,
  };
  const unread = withStarts(counted, null, 0);

  /**
   * A refused or unloaded pod list left the controller's Unavailable red
   * while the page said coming up. Fails if a verdict nobody checked against
   * its pods wears a fault's colour, loses the controller's word, or is
   * counted among what needs attention.
   */
  it("keeps the controller's word in a neutral colour, and is no fault", () => {
    expect(unread).toEqual({ state: "podsUnread", controller: counted });
    expect(workloadStatus(unread)).toBe("Unavailable");
    expect(workloadRole(unread)).toBe("neutral");
    expect(workloadRole(counted)).toBe("err");
    expect(NEEDS_ATTENTION.has(unread.state)).toBe(false);
  });

  /** Fails if the sentence stops saying the pods were not read, or drops the controller's own message. */
  it("says the pods were not read, with the controller's message after it", () => {
    const en: T = (section, key, values) =>
      translate("en", section, key, values);
    expect(rolloutLine(unread, en)).toEqual({
      tone: "unknown",
      text: "Unavailable by the controller's counts alone: its pods could not be read, so whether they are still starting is not known",
      said: "Deployment does not have minimum availability.",
    });
  });

  /** A shared report and a list's share read the colour too. Fails if either paints the unchecked verdict red or drops the mark. */
  it("is shared neutral, marked as unchecked", () => {
    expect(rolloutVerdict(unread, t)).toEqual({
      text: "statusWords.unavailable · readings.rolloutPodsUnreadShort",
      role: "neutral",
      unread: true,
    });
    expect(rolloutStatusOf(0, 1, unread, t)).toEqual({
      text: "statusWords.unavailable · readings.rolloutPodsUnreadShort · count.slashReady",
      role: "neutral",
      unread: true,
    });
  });

  /**
   * The list asks each row's pods unless they were not read at all, or not
   * in that row's namespace. Fails if an unread namespace's row is judged on
   * the absence of its pods, or a read one is not judged at all.
   */
  it("leaves a row in an unread namespace the controller's alone and asks the rest", () => {
    const short: Rollout = { state: "short", available: 1, desired: 2 };
    const rows = [
      { name: "web", namespace: "shop", rollout: short },
      { name: "web", namespace: "ops", rollout: short },
    ];
    const starts = startsOf(
      [
        {
          namespace: "shop",
          start: { state: "starting", until: "2026-10-08T10:05:00Z" },
          workload: { kind: "StatefulSet", name: "web" },
        },
      ],
      [{ namespace: "ops" }]
    );
    const now = Date.parse("2026-10-08T10:00:00Z");
    expect(
      rowsWithStarts("StatefulSet", rows, starts, now).map((r) => r.rollout)
    ).toEqual([
      { state: "comingUp", available: 1, desired: 2 },
      { state: "podsUnread", controller: short },
    ]);
    expect(
      rowsWithStarts("StatefulSet", rows, null, now).map((r) => r.rollout)
    ).toEqual([
      { state: "podsUnread", controller: short },
      { state: "podsUnread", controller: short },
    ]);
  });

  /** The namespace peek counts what needs attention. Fails if an unchecked verdict is counted as a fault, or not counted at all. */
  it("is counted apart from what needs attention", () => {
    expect(attentionOf([counted, unread, { state: "ready" }])).toEqual({
      attention: 1,
      unconfirmed: 1,
    });
  });
});
