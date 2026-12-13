import { describe, expect, it } from "vite-plus/test";

import { isPodOfRun, isRunOf } from "./cron-runs";

const pod = (kind: string, name: string, uid = name) => ({
  workload: { kind, name },
  ownerReferences: [
    { api_version: "batch/v1", kind, name, uid, controller: true },
  ],
});

describe("isRunOf", () => {
  /**
   * A Job was a CronJob's run when its name began with the CronJob's: the
   * page of `backup` listed the runs of `backup-nightly`, counted them in
   * its history and said their failure as its own last run. Fails if a name
   * decides, or a run named by hand is lost.
   */
  it("takes the Jobs the CronJob controls and nothing that is only named alike", () => {
    expect(isRunOf("backup", { cronJob: "backup" })).toBe(true);
    expect(isRunOf("backup", { cronJob: "backup-nightly" })).toBe(false);
    expect(isRunOf("backup", { cronJob: null })).toBe(false);
  });
});

describe("isPodOfRun", () => {
  /** A replacement Job can have the same name while the previous Job's pods are still terminating. */
  it("keeps the pods of a replaced Job out of the next run", () => {
    const held = [{ name: "manual", uid: "current" }];
    const ref = (uid: string) => pod("Job", "manual", uid);
    expect(isPodOfRun(held, ref("old"))).toBe(false);
    expect(isPodOfRun(held, ref("current"))).toBe(true);
  });

  /**
   * The CronJob page took every pod whose Job's name began with the
   * CronJob's: `backup` showed the pods, usage and logs of the runs of
   * `backup-nightly`, and before that of Deployment `backup-web`. Fails if
   * a name decides, or a run named by hand is lost.
   */
  it("takes the pods of the CronJob's runs and nothing that is only named alike", () => {
    const runs = ["backup-28901234", "before-migration"].map((name) => ({
      name,
      uid: name,
    }));
    expect(isPodOfRun(runs, pod("Job", "backup-28901234"))).toBe(true);
    expect(isPodOfRun(runs, pod("Job", "before-migration"))).toBe(true);
    expect(isPodOfRun(runs, pod("Job", "backup-nightly-28901234"))).toBe(false);
    expect(isPodOfRun(runs, pod("Deployment", "backup-28901234"))).toBe(false);
    expect(isPodOfRun(runs, { workload: null, ownerReferences: [] })).toBe(
      false
    );
  });
});
