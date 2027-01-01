import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

vi.mock("@/lib/commands", () => ({
  commands: {
    listCustomResources: vi.fn(),
    getCustomResource: vi.fn(),
  },
}));

import { commands } from "@/lib/commands";
import {
  CLUSTER_TRIGGER_AUTHENTICATIONS_CRD,
  TRIGGER_AUTHENTICATIONS_CRD,
  SCALED_JOBS_CRD,
  SCALED_OBJECTS_CRD,
  fetchPicture,
  scalersFor,
} from "./data";

function resource(over: Record<string, unknown> = {}) {
  return {
    name: "payments-scaler",
    namespace: "shop",
    uid: "uid-1",
    apiVersion: "keda.sh/v1alpha1",
    kind: "ScaledObject",
    spec: {
      scaleTargetRef: { name: "payments", kind: "Deployment" },
      triggers: [
        { type: "kafka", name: "orders", metadata: { password: "secret" } },
      ],
    },
    status: {
      conditions: [{ type: "Ready", status: "True" }],
      hpaName: "keda-hpa-payments",
    },
    labels: {},
    annotations: {},
    createdAt: null,
    ownerReferences: [],
    generation: null,
    ...over,
  };
}

beforeEach(() => vi.clearAllMocks());

describe("KEDA bounded reads", () => {
  /** One refused CRD remains unread while the other answers stay visible. */
  it("keeps per-kind unread state and reads cluster auth without a namespace", async () => {
    vi.mocked(commands.listCustomResources).mockImplementation(async (crd) => {
      if (crd === SCALED_JOBS_CRD)
        throw Object.assign(new Error("forbidden"), {
          code: "PERMISSION_DENIED",
        });
      return crd === SCALED_OBJECTS_CRD
        ? ([resource()] as never)
        : ([] as never);
    });
    const picture = await fetchPicture();
    expect(picture.scaledObjects).toHaveLength(1);
    expect(picture.scaledJobs).toEqual([]);
    expect(picture.unread.map((entry) => entry.crd)).toContain(SCALED_JOBS_CRD);
    expect(commands.listCustomResources).toHaveBeenCalledWith(
      CLUSTER_TRIGGER_AUTHENTICATIONS_CRD,
      null,
      null,
      null
    );
  });

  /** A namespace scope fans namespaced KEDA reads out while cluster auth stays global. */
  it("reads scoped KEDA kinds per namespace", async () => {
    vi.mocked(commands.listCustomResources).mockResolvedValue([] as never);
    await fetchPicture(["shop", "tools"]);
    const calls = vi.mocked(commands.listCustomResources).mock.calls;
    expect(calls).toContainEqual([SCALED_OBJECTS_CRD, "shop", null, null]);
    expect(calls).toContainEqual([SCALED_OBJECTS_CRD, "tools", null, null]);
    expect(calls).toContainEqual([
      TRIGGER_AUTHENTICATIONS_CRD,
      "shop",
      null,
      null,
    ]);
    expect(calls).toContainEqual([
      CLUSTER_TRIGGER_AUTHENTICATIONS_CRD,
      null,
      null,
      null,
    ]);
  });

  /** A workload can have multiple independent scalers and the HPA read is bounded by status.hpaName. */
  it("returns all matching scalers and only asks for the named HPA", async () => {
    vi.mocked(commands.listCustomResources).mockImplementation(async (crd) => {
      if (crd === SCALED_OBJECTS_CRD)
        return [
          resource(),
          resource({
            name: "other-scaler",
            spec: { scaleTargetRef: { name: "payments" } },
          }),
        ] as never;
      return [] as never;
    });
    vi.mocked(commands.getCustomResource).mockResolvedValue({
      name: "keda-hpa-payments",
      namespace: "shop",
      spec: { metrics: [] },
      status: { currentReplicas: 2 },
    } as never);
    const stories = await scalersFor({
      kind: "Deployment",
      namespace: "shop",
      name: "payments",
    });
    expect(stories).toHaveLength(2);
    expect(commands.getCustomResource).toHaveBeenCalledWith(
      "horizontalpodautoscalers.autoscaling",
      "keda-hpa-payments",
      "shop"
    );
    expect(JSON.stringify(stories)).not.toContain("secret");
  });

  /** A KEDA version without ScaledJob is absence, while ScaledObject remains usable. */
  it("keeps ScaledObject stories when the optional ScaledJob CRD is not served", async () => {
    vi.mocked(commands.listCustomResources).mockImplementation(async (crd) => {
      if (crd === SCALED_OBJECTS_CRD) return [resource()] as never;
      if (crd === SCALED_JOBS_CRD)
        throw Object.assign(new Error("missing"), { code: "NOT_FOUND" });
      return [] as never;
    });
    await expect(
      scalersFor({ kind: "Deployment", namespace: "shop", name: "payments" })
    ).resolves.toHaveLength(1);
  });

  /** A refused workload scaler list remains an error instead of becoming an empty answer. */
  it("keeps a refused ScaledObject list as an error", async () => {
    vi.mocked(commands.listCustomResources).mockRejectedValue(
      Object.assign(new Error("forbidden"), { code: "PERMISSION_DENIED" })
    );
    await expect(
      scalersFor({ kind: "Deployment", namespace: "shop", name: "payments" })
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    expect(commands.listCustomResources).toHaveBeenCalledTimes(1);
    expect(commands.listCustomResources).toHaveBeenCalledWith(
      SCALED_OBJECTS_CRD,
      "shop",
      null,
      null
    );
  });

  /** A query cancelled during a cluster switch cannot publish a stale scaler answer. */
  it("stops a scaler read when its query signal is aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      scalersFor(
        { kind: "Deployment", namespace: "shop", name: "payments" },
        { signal: controller.signal }
      )
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(commands.listCustomResources).not.toHaveBeenCalled();
  });

  /** Job reads treat a missing optional CRD as absence but preserve refusals. */
  it("keeps Job scaler absence distinct from a refused list", async () => {
    vi.mocked(commands.listCustomResources).mockRejectedValue(
      Object.assign(new Error("missing"), { code: "NOT_FOUND" })
    );
    await expect(
      scalersFor({ kind: "Job", namespace: "shop", name: "payments" })
    ).resolves.toEqual([]);

    vi.mocked(commands.listCustomResources).mockRejectedValue(
      Object.assign(new Error("forbidden"), { code: "PERMISSION_DENIED" })
    );
    await expect(
      scalersFor({ kind: "Job", namespace: "shop", name: "payments" })
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
  });

  /** A known HPA name survives a refused HPA read as an explicit unknown. */
  it("keeps the scaler and HPA name when the HPA read is refused", async () => {
    vi.mocked(commands.listCustomResources).mockImplementation(async (crd) => {
      if (crd === SCALED_OBJECTS_CRD) return [resource()] as never;
      return [] as never;
    });
    vi.mocked(commands.getCustomResource).mockRejectedValue(
      Object.assign(new Error("forbidden"), { code: "PERMISSION_DENIED" })
    );
    const stories = await scalersFor({
      kind: "Deployment",
      namespace: "shop",
      name: "payments",
    });
    expect(stories[0]).toMatchObject({
      hpaName: "keda-hpa-payments",
      hpaUnread: true,
      hpa: null,
    });
  });

  /** A Job created by KEDA is matched through its controller owner. */
  it("finds the ScaledJob that owns a Job", async () => {
    vi.mocked(commands.listCustomResources).mockImplementation(async (crd) =>
      crd === SCALED_JOBS_CRD
        ? ([
            resource({
              kind: "ScaledJob",
              name: "worker-scaler",
              spec: { jobTargetRef: { template: { spec: {} } } },
              status: {},
            }),
          ] as never)
        : ([] as never)
    );
    const stories = await scalersFor({
      kind: "Job",
      namespace: "shop",
      name: "worker-abc",
      ownerReferences: [
        {
          api_version: "keda.sh/v1alpha1",
          kind: "ScaledJob",
          name: "worker-scaler",
          uid: "uid-1",
          controller: true,
        },
      ],
    });
    expect(stories).toHaveLength(1);
    expect(stories[0].sourceName).toBe("worker-scaler");
  });
});
