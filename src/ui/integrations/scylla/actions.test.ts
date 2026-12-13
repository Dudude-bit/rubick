import { describe, expect, it, vi } from "vite-plus/test";

import type { CustomResourceInfo } from "@/generated/types";
import { actionsFor, opsFor, patchFor, perform } from "./actions";
import { readScyllaCluster } from "./model";

const patch = vi.fn();
vi.mock("@/lib/commands", () => ({
  commands: {
    patchCustomResource: (...args: unknown[]) => patch(...args),
    patchCustomResourceJson: (...args: unknown[]) => patch(...args),
  },
}));

const resource: CustomResourceInfo = {
  name: "events",
  namespace: "events",
  uid: "uid",
  apiVersion: "scylla.scylladb.com/v1",
  kind: "ScyllaCluster",
  spec: {
    version: "2025.2.1",
    datacenter: {
      name: "eu",
      racks: [
        { name: "eu-1a", members: 3 },
        { name: "eu-1b", members: 3 },
      ],
    },
  },
  status: { members: 6, readyMembers: 6 },
  labels: {},
  annotations: {},
  createdAt: null,
  ownerReferences: [],
  generation: null,
};

describe("Scylla actions", () => {
  const cluster = readScyllaCluster(resource, 3);

  /**
   * A merge patch cannot edit one element of a list — it replaces the list.
   * Re-sending `spec.datacenter.racks` rebuilt from what this page models
   * therefore deleted every field the model does not carry, from every rack.
   * Reproduced against a real apiserver: scaling one rack from 3 to 5 left
   * `[{name, members}]`, and a live rack also carries `storage` — the volume
   * claim for the data — plus `resources`, `placement` and both configs.
   *
   * So scaling is a JSON Patch that names one number, and a `test` op that
   * names the rack that index is expected to hold: if the list moved since
   * the page read it, the apiserver rejects the whole patch instead of
   * resizing somebody else's rack.
   */
  it("scales one rack by naming one number, guarded by the rack at that index", () => {
    const scale = actionsFor(cluster, true).find(
      (a) =>
        a.id === "scale" &&
        a.input?.kind === "members" &&
        a.input.rack === "eu-1b"
    );
    expect(scale).toBeDefined();
    expect(opsFor(scale!, cluster, "5")).toEqual([
      { op: "test", path: "/metadata/uid", value: "uid" },
      { op: "test", path: "/spec/datacenter/racks/1/name", value: "eu-1b" },
      { op: "test", path: "/spec/datacenter/racks/1/members", value: 3 },
      { op: "replace", path: "/spec/datacenter/racks/1/members", value: 5 },
    ]);
    expect(() => opsFor(scale!, cluster, "many")).toThrow(/whole number/);
    // Nothing about scaling may go out as a merge patch any more.
    expect(() => patchFor(scale!, "5")).toThrow(/JSON Patch/);
  });

  it("restarts through the field the operator watches, stamped so it changes every time", () => {
    const restart = actionsFor(cluster, true).find((a) => a.id === "restart")!;
    const at = new Date("2026-09-07T21:14:00Z");
    expect(patchFor(restart, "", at)).toEqual({
      spec: { forceRedeploymentReason: "rubick 2026-09-07T21:14:00.000Z" },
    });
  });

  it("refuses a version that is not one, and holds every knob during an upgrade", () => {
    const upgrade = actionsFor(cluster, true).find((a) => a.id === "upgrade")!;
    expect(() => patchFor(upgrade, "latest")).toThrow(/looks like/);
    // The prefix was unanchored, so anything after a plausible start passed
    // and went into `spec.version` for the operator to try to pull.
    expect(() => patchFor(upgrade, "2025.2.1-nightly")).toThrow(/looks like/);
    expect(() => patchFor(upgrade, "2025.2.1 && echo")).toThrow(/looks like/);
    expect(patchFor(upgrade, "2025.3.0")).toEqual({
      spec: { version: "2025.3.0" },
    });

    const mid = readScyllaCluster(
      {
        ...resource,
        status: {
          upgrade: {
            state: "RunningUpgrade",
            fromVersion: "2025.2.1",
            toVersion: "2025.3.0",
          },
        },
      },
      3
    );
    expect(
      actionsFor(mid, true).every((a) => a.reason === "notDuringUpgrade")
    ).toBe(true);
    expect(
      actionsFor(cluster, false).every((a) => a.reason === "refusedPatchScylla")
    ).toBe(true);
    expect(actionsFor(cluster, null).every((a) => a.reason === null)).toBe(
      true
    );
  });
});

/** Losing the original UID must not convert a checked write to a name-only one. */
it.each(["scale", "restart", "upgrade"] as const)(
  "prevents %s on a replacement",
  async (id) => {
    patch.mockClear();
    const cluster = readScyllaCluster(resource);
    const action = actionsFor(cluster, true).find((a) => a.id === id)!;
    const value = id === "scale" ? "7" : "2025.3.1";
    await expect(
      perform(action, { ...cluster, uid: " " }, value)
    ).rejects.toThrow();
    expect(patch).not.toHaveBeenCalled();
    await perform(action, cluster, value);
    expect(patch).toHaveBeenCalledWith(
      "scyllaclusters.scylla.scylladb.com",
      "events",
      "events",
      id === "scale"
        ? expect.arrayContaining([
            { op: "test", path: "/metadata/uid", value: "uid" },
          ])
        : expect.objectContaining({ metadata: { uid: "uid" } })
    );
  }
);

/** A missing count cannot supply the old-value precondition, while a real zero can. */
it("only scales racks whose existing size was read", () => {
  const cluster = readScyllaCluster({
    ...resource,
    spec: {
      datacenter: {
        racks: [{ name: "unknown" }, { name: "empty", members: 0 }],
      },
    },
  });
  const [unknown, empty] = actionsFor(cluster, true).filter(
    (a) => a.id === "scale"
  );
  expect(unknown.reason).toBe("rackSizeUnknown");
  expect(() => opsFor(unknown, cluster, "2")).toThrow();
  expect(empty.reason).toBeNull();
  expect(opsFor(empty, cluster, "2")).toContainEqual({
    op: "test",
    path: "/spec/datacenter/racks/1/members",
    value: 0,
  });
});
