import { describe, expect, it } from "vite-plus/test";

import type { PodComposition, ResourcePressure } from "@/generated/types";
import { parseMemory } from "@/lib/k8s-quantity";
import { translate } from "@/i18n";
import type { T } from "@/i18n/useT";
import {
  composedDetail,
  cpuRatio,
  deploymentSegments,
  memoryRatio,
  podSegments,
  schedulerShare,
} from "./health-share";

const pressure = (requested: number, allocatable: number) =>
  ({ requested, allocatable, usage: null }) as ResourcePressure;

describe("the scheduler headroom figures", () => {
  /**
   * Memory uses the reader's decimal mark and units. CPU always uses
   * millicores so a small reservation never rounds to zero.
   */
  it("says the pair in the reader's language", () => {
    expect(cpuRatio(pressure(820, 2000))).toEqual({
      used: "820",
      total: "2000",
      unit: "m",
    });
    expect(
      memoryRatio(
        pressure(parseMemory("820Mi"), parseMemory("4045636Ki")),
        "ru"
      )
    ).toEqual({ used: "0,8", total: "3,9", unit: " ГиБ" });
  });

  /** Fails if the English pair stops reading as kubectl's units. */
  it("keeps kubectl's units in English", () => {
    expect(cpuRatio(pressure(820, 2000))).toEqual({
      used: "820",
      total: "2000",
      unit: "m",
    });
    expect(
      memoryRatio(
        pressure(parseMemory("820Mi"), parseMemory("4045636Ki")),
        "en"
      )
    ).toEqual({ used: "0.8", total: "3.9", unit: "Gi" });
  });
});

describe("the scheduler headroom share", () => {
  const t: T = (section, key, values) => translate("en", section, key, values);

  /** Overview and its report rounded a real 10m reservation down to zero cores. */
  it("shares small reservations in millicores beside a whole-core capacity", () => {
    const section = schedulerShare(
      { cpu: pressure(10, 4000), memory: pressure(1, 4) },
      t
    );
    expect(JSON.stringify(section.body)).toContain("10/4000m");
  });

  /**
   * The node page cuts a share down as kubectl describe node does; the
   * Overview rounded the same reservation up a point, and then Lena read
   * 15.6% as 15%. Fails if it shows another share than the node page.
   */
  it("is written as the node page writes it, to a tenth", () => {
    const section = schedulerShare(
      { cpu: pressure(9996, 10000), memory: pressure(654, 4194) },
      t
    );
    const texts = JSON.stringify(section.body);
    expect(texts).toContain("· 99.9%");
    expect(texts).toContain("· 15.6%");
  });
});

describe("a restarting pod's row", () => {
  const t: T = (section, key, values) => translate("en", section, key, values);

  /**
   * init-demo's Needs attention row said "17 restarts" over a count five of
   * whose restarts were an init container's that had finished fine. Fails if
   * a count more than one container makes does not name them, or a row with
   * one does.
   */
  it("names the containers behind its count where more than one restarted", () => {
    expect(
      composedDetail(
        {
          says: "restarts",
          n: 17,
          by: [
            { container: "wait-for-db", n: 5 },
            { container: "migrate", n: 12 },
          ],
        },
        t
      )
    ).toBe("17 restarts since creation: wait-for-db 5, migrate 12");
    expect(composedDetail({ says: "restarts", n: 66, by: null }, t)).toBe(
      "66 restarts since creation"
    );
  });
});

describe("a workload's row that leads with its pods' cause", () => {
  const t: T = (section, key, values) => translate("en", section, key, values);

  /**
   * no-config's Deployment row read `secret "web-creds" not found The
   * controller says: ...`, the kubelet's unpunctuated words running into
   * ours. Fails if the controller's words lose their separator.
   */
  it("sets the controller's words apart from the quote before them", () => {
    expect(
      composedDetail(
        {
          says: "podsCause",
          cause: {
            says: "exits",
            container: "web",
            restarts: 6,
            run: {
              code: 1,
              signal: null,
              reason: "Error",
              started: null,
              ended: null,
              previous: true,
              said: "Error: DATABASE_URL is not set",
              log: { says: "notRead" },
              limit: null,
            },
            until: null,
            later: null,
          },
          pods: 2,
          of: 2,
          said: "Deployment does not have minimum availability.",
        },
        t
      )
    ).toContain(
      "Error: DATABASE_URL is not set · The controller says: Deployment does not have minimum availability."
    );
  });
});

describe("the Pods tile", () => {
  const t: T = (section, key, values) => translate("en", section, key, values);
  const nine: PodComposition = {
    running: 9,
    pending: 0,
    succeeded: 0,
    failed: 0,
    unknown: 0,
    crashLooping: 0,
    notReady: 0,
    ready: 9,
    terminating: 0,
    stuck: [],
    starting: 0,
    troubled: 2,
  };

  /**
   * argocd's tile read "9 Running" in one green bar while Needs attention
   * listed two of those pods failing their liveness probe. Fails if a
   * serving pod a row names is drawn healthy, or counted twice.
   */
  it("draws the Running pods a row names apart, in amber, and the rest green", () => {
    const drawn = podSegments(nine, t)
      .filter(({ count }) => count > 0)
      .map(({ label, qualifier, count, tone }) => ({
        label,
        qualifier,
        count,
        tone,
      }));
    expect(drawn).toEqual([
      { label: "Running", qualifier: undefined, count: 7, tone: "ok" },
      { label: "Running", qualifier: "with a problem", count: 2, tone: "warn" },
    ]);
  });
});

describe("the Deployments tile", () => {
  const t: T = (section, key, values) => translate("en", section, key, values);

  /**
   * argocd-repo-server counted green "Ready" on the Overview while both its
   * pods failed their liveness probe. Fails if a Deployment whose pods a row
   * names stays in the green Ready count, or is counted twice.
   */
  it("draws the Ready Deployments whose pods a row names apart, in amber", () => {
    const drawn = deploymentSegments(
      [{ reason: "Ready", count: 5, podsUnread: false, troubled: 1 }],
      t
    )
      .filter(({ count }) => count > 0)
      .map(({ label, qualifier, count, tone }) => ({
        label,
        qualifier,
        count,
        tone,
      }));
    expect(drawn).toEqual([
      { label: "Ready", qualifier: undefined, count: 4, tone: "ok" },
      { label: "Ready", qualifier: "with a problem", count: 1, tone: "warn" },
    ]);
  });

  /**
   * The Deployments tile counted "1 Unavailable with a problem" in amber while
   * Needs attention marked the same Deployment red. Fails if an error word
   * carved out as troubled stops wearing the error colour.
   */
  it("draws an Unavailable Deployment with a problem in red, as its row in Needs attention is", () => {
    const troubled = deploymentSegments(
      [{ reason: "Unavailable", count: 1, podsUnread: false, troubled: 1 }],
      t
    ).find(({ qualifier }) => qualifier === "with a problem");
    expect(troubled?.tone).toBe("err");
  });
});
