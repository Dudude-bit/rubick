import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

vi.mock("@/lib/commands", () => ({
  commands: {
    getCustomResource: vi.fn(),
    listCustomResources: vi.fn(),
  },
}));

import { commands } from "@/lib/commands";
import { RelatedShort } from "../registry";
import {
  CLUSTER_SECRET_STORES_CRD,
  EXTERNAL_SECRETS_CRD,
  SECRET_STORES_CRD,
} from "./data";
import { relatedTo } from "./related";

beforeEach(() => vi.clearAllMocks());

describe("External Secrets relations", () => {
  /** An ExternalSecret names both the target Secret and its store. */
  it("returns target and store edges for an ExternalSecret", async () => {
    vi.mocked(commands.getCustomResource).mockResolvedValue({
      name: "payments-sync",
      namespace: "shop",
      spec: {
        target: { name: "payments" },
        secretStoreRef: { name: "vault", kind: "SecretStore" },
      },
      status: { conditions: [{ type: "Ready", status: "False" }] },
    } as never);
    vi.mocked(commands.getCustomResource).mockResolvedValueOnce({
      name: "payments-sync",
      namespace: "shop",
      spec: {
        target: { name: "payments" },
        secretStoreRef: { name: "vault", kind: "SecretStore" },
      },
    } as never);

    const related = await relatedTo({
      group: "external-secrets.io",
      kind: "ExternalSecret",
      namespace: "shop",
      name: "payments-sync",
    });

    expect(related?.map((row) => `${row.kind} ${row.name}`)).toEqual([
      "Secret payments",
      "SecretStore vault",
    ]);
    expect(commands.getCustomResource).toHaveBeenCalledWith(
      EXTERNAL_SECRETS_CRD,
      "payments-sync",
      "shop"
    );
  });

  /** A Secret is a real claimed kind: [] means the installed operator found no producer. */
  it("returns all producers for a Secret and keeps an empty answer distinct", async () => {
    vi.mocked(commands.listCustomResources).mockResolvedValue([
      {
        name: "one",
        namespace: "shop",
        spec: { target: { name: "payments" } },
      },
      {
        name: "two",
        namespace: "shop",
        spec: { target: { name: "payments" } },
      },
    ] as never);

    const related = await relatedTo({
      group: "",
      kind: "Secret",
      namespace: "shop",
      name: "payments",
    });
    expect(related?.map((row) => row.name)).toEqual(["one", "two"]);
    expect(commands.listCustomResources).toHaveBeenCalledWith(
      EXTERNAL_SECRETS_CRD,
      "shop",
      null,
      null
    );

    vi.mocked(commands.listCustomResources).mockResolvedValueOnce([] as never);
    await expect(
      relatedTo({
        group: "",
        kind: "Secret",
        namespace: "shop",
        name: "other",
      })
    ).resolves.toEqual([]);
  });

  /** A refused reverse lookup must not claim the Secret has no producer. */
  it("keeps a refused reverse lookup unread", async () => {
    const refused = new Error("forbidden");
    vi.mocked(commands.listCustomResources).mockRejectedValue(refused);

    await expect(
      relatedTo({
        group: "",
        kind: "Secret",
        namespace: "shop",
        name: "payments",
      })
    ).rejects.toBe(refused);
  });

  /** A cluster-scoped store relation never carries the ExternalSecret namespace. */
  it("links a ClusterSecretStore without a namespace", async () => {
    vi.mocked(commands.listCustomResources).mockResolvedValue([
      {
        name: "one",
        namespace: "shop",
        spec: {
          target: { name: "payments" },
          secretStoreRef: { name: "global-vault", kind: "ClusterSecretStore" },
        },
      },
    ] as never);

    const related = await relatedTo({
      group: "external-secrets.io",
      kind: "ClusterSecretStore",
      namespace: null,
      name: "global-vault",
    });
    expect(related?.[0]).toMatchObject({
      kind: "ExternalSecret",
      name: "one",
      namespace: "shop",
    });
    expect(commands.listCustomResources).toHaveBeenCalledWith(
      EXTERNAL_SECRETS_CRD,
      null,
      null,
      null
    );
    expect(SECRET_STORES_CRD).toBe("secretstores.external-secrets.io");
    expect(CLUSTER_SECRET_STORES_CRD).toBe(
      "clustersecretstores.external-secrets.io"
    );
  });

  /** A later failed read hands over already known rows through RelatedShort. */
  it("keeps earlier edges when a store read fails", async () => {
    vi.mocked(commands.getCustomResource)
      .mockResolvedValueOnce({
        name: "payments-sync",
        namespace: "shop",
        spec: {
          target: { name: "payments" },
          secretStoreRef: { name: "vault", kind: "SecretStore" },
        },
      } as never)
      .mockRejectedValueOnce(new Error("store read failed"));

    const thrown = await relatedTo({
      group: "external-secrets.io",
      kind: "ExternalSecret",
      namespace: "shop",
      name: "payments-sync",
    }).catch((error: unknown) => error);

    expect(thrown).toBeInstanceOf(RelatedShort);
    expect((thrown as RelatedShort).related.map((row) => row.name)).toEqual([
      "payments",
    ]);
  });
});
