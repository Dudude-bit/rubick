import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

vi.mock("@/lib/commands", () => ({
  commands: {
    listCustomResources: vi.fn(),
    getCustomResource: vi.fn(),
    getJob: vi.fn(),
    getReplicaset: vi.fn(),
  },
}));
import { commands } from "@/lib/commands";
import { RelatedShort } from "../registry";
import { relatedTo } from "./related";

beforeEach(() => vi.clearAllMocks());

describe("KEDA relations", () => {
  /** Reverse lookup includes every scaler and the HPA edge. */
  it("links a workload to all matching scalers", async () => {
    vi.mocked(commands.listCustomResources).mockResolvedValue([
      {
        name: "payments-a",
        namespace: "shop",
        kind: "ScaledObject",
        spec: { scaleTargetRef: { name: "payments", kind: "Deployment" } },
        status: { hpaName: "keda-hpa-payments" },
      },
      {
        name: "payments-b",
        namespace: "shop",
        kind: "ScaledJob",
        spec: { jobTargetRef: { name: "payments", kind: "Job" } },
        status: {},
      },
    ] as never);
    const related = await relatedTo({
      group: "apps",
      kind: "Deployment",
      namespace: "shop",
      name: "payments",
    });
    expect(related?.map((row) => row.name)).toEqual(["payments-a"]);
    expect(related?.[0]).toMatchObject({
      kind: "ScaledObject",
      group: "keda.sh",
    });
    expect(commands.listCustomResources).toHaveBeenCalledTimes(1);
    expect(commands.listCustomResources).toHaveBeenCalledWith(
      "scaledobjects.keda.sh",
      "shop",
      null,
      null
    );
  });

  /** KEDA does not own unrelated objects and must return null for them. */
  it("returns null for objects outside KEDA ownership", async () => {
    await expect(
      relatedTo({
        group: "",
        kind: "Service",
        namespace: "shop",
        name: "payments",
      })
    ).resolves.toBeNull();
  });

  /** Authentication edges retain only the safe reference name and scope. */
  it("links a scaler to its namespaced TriggerAuthentication", async () => {
    vi.mocked(commands.getCustomResource).mockResolvedValue({
      name: "payments-a",
      namespace: "shop",
      kind: "ScaledObject",
      spec: {
        scaleTargetRef: { name: "payments", kind: "Deployment" },
        triggers: [
          {
            type: "kafka",
            authenticationRef: {
              name: "payments-auth",
              kind: "TriggerAuthentication",
            },
          },
        ],
      },
      status: {},
      annotations: {},
    } as never);
    const related = await relatedTo({
      group: "keda.sh",
      kind: "ScaledObject",
      namespace: "shop",
      name: "payments-a",
    });
    expect(related).toContainEqual(
      expect.objectContaining({
        kind: "TriggerAuthentication",
        name: "payments-auth",
        namespace: "shop",
      })
    );
  });

  /** An HPA refusal keeps the scaler's already known edges and names the refusal. */
  it("keeps scaler edges when its HPA cannot be read", async () => {
    const forbidden = Object.assign(new Error("hpa forbidden"), {
      code: "PERMISSION_DENIED",
    });
    vi.mocked(commands.getCustomResource)
      .mockResolvedValueOnce({
        name: "payments-a",
        namespace: "shop",
        kind: "ScaledObject",
        spec: { scaleTargetRef: { name: "payments", kind: "Deployment" } },
        status: { hpaName: "keda-hpa-payments" },
        annotations: {},
      } as never)
      .mockRejectedValueOnce(forbidden);
    const thrown = await relatedTo({
      group: "keda.sh",
      kind: "ScaledObject",
      namespace: "shop",
      name: "payments-a",
    }).catch((error: unknown) => error);

    expect(thrown).toBeInstanceOf(RelatedShort);
    expect((thrown as RelatedShort).cause).toBe(forbidden);
    expect((thrown as RelatedShort).related).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "Deployment", name: "payments" }),
        expect.objectContaining({
          kind: "HorizontalPodAutoscaler",
          name: "keda-hpa-payments",
        }),
      ])
    );
  });

  /** A missing HPA is an ordinary absent edge, unlike a refused HPA read. */
  it("keeps ordinary scaler relations when its HPA is not found", async () => {
    vi.mocked(commands.getCustomResource)
      .mockResolvedValueOnce({
        name: "payments-a",
        namespace: "shop",
        kind: "ScaledObject",
        spec: { scaleTargetRef: { name: "payments", kind: "Deployment" } },
        status: { hpaName: "keda-hpa-payments" },
        annotations: {},
      } as never)
      .mockRejectedValueOnce(
        Object.assign(new Error("hpa missing"), { code: "NOT_FOUND" })
      );
    await expect(
      relatedTo({
        group: "keda.sh",
        kind: "ScaledObject",
        namespace: "shop",
        name: "payments-a",
      })
    ).resolves.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "Deployment", name: "payments" }),
        expect.objectContaining({
          kind: "HorizontalPodAutoscaler",
          name: "keda-hpa-payments",
        }),
      ])
    );
  });

  /** A generated Job name still links back to its controller ScaledJob. */
  it("links a Job to its owning ScaledJob", async () => {
    vi.mocked(commands.listCustomResources).mockImplementation(async (crd) =>
      crd === "scaledjobs.keda.sh"
        ? ([
            {
              name: "worker-scaler",
              namespace: "shop",
              kind: "ScaledJob",
              uid: "scaledjob-uid",
              spec: { jobTargetRef: { template: { spec: {} } } },
              status: {},
            },
          ] as never)
        : ([] as never)
    );
    vi.mocked(commands.getJob).mockResolvedValue({
      ownerReferences: [
        {
          api_version: "keda.sh/v1alpha1",
          kind: "ScaledJob",
          name: "worker-scaler",
          uid: "scaledjob-uid",
          controller: true,
        },
      ],
    } as never);
    const related = await relatedTo({
      group: "batch",
      kind: "Job",
      namespace: "shop",
      name: "worker-abc",
    });
    expect(related).toContainEqual(
      expect.objectContaining({ kind: "ScaledJob", name: "worker-scaler" })
    );
  });

  /** A ReplicaSet inherits the scaler that targets its controlling Deployment. */
  it("links a ReplicaSet to the scaler of its Deployment owner", async () => {
    vi.mocked(commands.listCustomResources).mockImplementation(async (crd) =>
      crd === "scaledobjects.keda.sh"
        ? ([
            {
              name: "payments-scaler",
              namespace: "shop",
              kind: "ScaledObject",
              spec: {
                scaleTargetRef: { name: "payments", kind: "Deployment" },
              },
              status: {},
            },
            {
              name: "replicaset-scaler",
              namespace: "shop",
              kind: "ScaledObject",
              spec: {
                scaleTargetRef: {
                  name: "payments-abc123",
                  kind: "ReplicaSet",
                },
              },
              status: {},
            },
          ] as never)
        : ([] as never)
    );
    vi.mocked(commands.getReplicaset).mockResolvedValue({
      ownerReferences: [
        {
          api_version: "apps/v1",
          kind: "Deployment",
          name: "payments",
          uid: "deployment-uid",
          controller: true,
        },
      ],
    } as never);
    const related = await relatedTo({
      group: "apps",
      kind: "ReplicaSet",
      namespace: "shop",
      name: "payments-abc123",
    });
    expect(related?.map((row) => row.name)).toEqual(
      expect.arrayContaining(["payments-scaler", "replicaset-scaler"])
    );
  });
});
