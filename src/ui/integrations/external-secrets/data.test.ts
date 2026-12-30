import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

vi.mock("@/lib/commands", () => ({
  commands: {
    listCustomResources: vi.fn(),
    getCustomResource: vi.fn(),
  },
}));

import { commands } from "@/lib/commands";

import {
  CLUSTER_SECRET_STORES_CRD,
  EXTERNAL_SECRETS_CRD,
  SECRET_STORES_CRD,
  fetchPicture,
  producerOf,
} from "./data";

function resource(over: Record<string, unknown> = {}) {
  return {
    name: "payments-sync",
    namespace: "shop",
    uid: "uid-1",
    apiVersion: "external-secrets.io/v1beta1",
    kind: "ExternalSecret",
    spec: {
      target: { name: "payments" },
      secretStoreRef: { name: "vault", kind: "SecretStore" },
    },
    status: { conditions: [{ type: "Ready", status: "True" }] },
    labels: {},
    annotations: {},
    createdAt: null,
    ownerReferences: [],
    generation: null,
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("External Secrets reads", () => {
  /** The producer lookup must ask only the requested namespace and all fields stay bounded. */
  it("matches explicit and default targets in the requested namespace", async () => {
    vi.mocked(commands.listCustomResources).mockResolvedValue([
      resource({
        name: "payments-sync",
        spec: { secretStoreRef: { name: "vault" } },
      }),
      resource({ name: "other", spec: { target: { name: "other-secret" } } }),
    ] as never);
    vi.mocked(commands.getCustomResource).mockResolvedValue({
      name: "vault",
      namespace: "shop",
      spec: { provider: { vault: { server: "https://vault" } } },
      status: { conditions: [{ type: "Ready", status: "True" }] },
    } as never);

    const producers = await producerOf("shop", "payments-sync");

    expect(commands.listCustomResources).toHaveBeenCalledWith(
      EXTERNAL_SECRETS_CRD,
      "shop",
      null,
      null
    );
    expect(producers.map((producer) => producer.name)).toEqual([
      "payments-sync",
    ]);
    expect(producers[0]?.targetName).toBe("payments-sync");
    expect(JSON.stringify(producers)).not.toContain("https://vault");
  });

  /** A 403 is an unread producer list, never an empty producer set. */
  it("propagates a refused producer list", async () => {
    const refused = Object.assign(new Error("forbidden"), {
      code: "PERMISSION_DENIED",
    });
    vi.mocked(commands.listCustomResources).mockRejectedValue(refused);

    await expect(producerOf("shop", "payments")).rejects.toBe(refused);
  });

  /** A missing store is a real missing relation, while a refused store remains unread. */
  it("keeps the producer when its store is not found and propagates a refusal", async () => {
    vi.mocked(commands.listCustomResources).mockResolvedValue([
      resource(),
    ] as never);
    vi.mocked(commands.getCustomResource).mockRejectedValueOnce(
      Object.assign(new Error("not found"), { code: "NOT_FOUND" })
    );
    const missingStore = await producerOf("shop", "payments");
    expect(missingStore[0]?.store).toBeNull();

    const refused = Object.assign(new Error("forbidden"), {
      code: "PERMISSION_DENIED",
    });
    vi.mocked(commands.getCustomResource).mockRejectedValue(refused);
    await expect(producerOf("shop", "payments")).rejects.toBe(refused);
  });
});

describe("External Secrets page picture", () => {
  /** The page keeps each kind's read separate so one refusal does not become an empty list. */
  it("reads the three CRD lists and marks a refused kind unread", async () => {
    vi.mocked(commands.listCustomResources).mockImplementation(async (crd) => {
      if (crd === SECRET_STORES_CRD)
        throw Object.assign(new Error("forbidden"), {
          code: "PERMISSION_DENIED",
        });
      if (crd === EXTERNAL_SECRETS_CRD) return [resource()] as never;
      return [] as never;
    });

    const picture = await fetchPicture();

    expect(picture.externalSecrets).toHaveLength(1);
    expect(picture.secretStores).toEqual([]);
    expect(picture.unread.map((entry) => entry.crd)).toEqual([
      SECRET_STORES_CRD,
    ]);
    expect(picture.clusterSecretStores).toEqual([]);
    expect(CLUSTER_SECRET_STORES_CRD).toBe(
      "clustersecretstores.external-secrets.io"
    );
  });
});
