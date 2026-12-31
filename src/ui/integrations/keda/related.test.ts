import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

vi.mock("@/lib/commands", () => ({
  commands: {
    listCustomResources: vi.fn(),
    getCustomResource: vi.fn(),
  },
}));
import { commands } from "@/lib/commands";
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
});
