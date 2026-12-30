import { describe, expect, it } from "vite-plus/test";

import type { CustomResourceInfo } from "@/generated/types";

import { externalSecretRow, producerFrom, storeRow } from "./model";

let uid = 0;

function resource(over: Partial<CustomResourceInfo> = {}): CustomResourceInfo {
  return {
    name: "payments-sync",
    namespace: "shop",
    uid: `uid-${++uid}`,
    apiVersion: "external-secrets.io/v1beta1",
    kind: "ExternalSecret",
    spec: {},
    status: null,
    labels: {},
    annotations: {},
    createdAt: null,
    ownerReferences: [],
    generation: null,
    ...over,
  };
}

describe("External Secrets metadata model", () => {
  /** The target defaults to the ExternalSecret name, as the operator does. */
  it("uses the explicit target name and defaults it when omitted", () => {
    expect(
      externalSecretRow(
        resource({
          spec: {
            target: { name: "payments" },
            secretStoreRef: { name: "vault", kind: "SecretStore" },
          },
        })
      ).targetName
    ).toBe("payments");
    expect(
      externalSecretRow(
        resource({
          spec: { secretStoreRef: { name: "vault", kind: "SecretStore" } },
        })
      ).targetName
    ).toBe("payments-sync");
  });

  /** The Ready condition is the operator's health answer, ahead of Synced. */
  it("keeps the Ready condition and its controller words", () => {
    const row = externalSecretRow(
      resource({
        status: {
          conditions: [
            { type: "Synced", status: "True", reason: "Fetched" },
            {
              type: "Ready",
              status: "False",
              reason: "SecretSyncedError",
              message: "could not read remote key",
              lastTransitionTime: "2026-12-30T12:00:00Z",
            },
          ],
          refreshTime: "2026-12-30T12:01:00Z",
        },
      })
    );

    expect(row.ready).toEqual({
      status: "False",
      reason: "SecretSyncedError",
      message: "could not read remote key",
      lastTransitionTime: "2026-12-30T12:00:00Z",
    });
    expect(row.refreshTime).toBe("2026-12-30T12:01:00Z");
  });

  /** ClusterSecretStore has no namespace and must never receive one by link code. */
  it("leaves a ClusterSecretStore cluster-scoped", () => {
    const store = storeRow(
      resource({
        kind: "ClusterSecretStore",
        namespace: null,
        spec: { provider: { vault: { server: "https://vault" } } },
        status: { conditions: [{ type: "Ready", status: "True" }] },
      }),
      "ClusterSecretStore"
    );

    expect(store.namespace).toBeNull();
    expect(store.kind).toBe("ClusterSecretStore");
    expect(store.provider).toBe("vault");
  });

  /** A producer record carries the target policy, including None, for diagnosis. */
  it("retains creationPolicy None without copying the target template", () => {
    const producer = producerFrom(
      resource({
        spec: {
          target: {
            name: "payments",
            creationPolicy: "None",
            template: { data: { token: "never-crosses-the-boundary" } },
          },
          secretStoreRef: { name: "vault", kind: "SecretStore" },
        },
      }),
      {
        name: "vault",
        kind: "SecretStore",
        namespace: "shop",
        provider: "vault",
        ready: null,
      }
    );

    expect(producer.creationPolicy).toBe("None");
    expect(JSON.stringify(producer)).not.toContain(
      "never-crosses-the-boundary"
    );
    expect(JSON.stringify(producer)).not.toContain("template");
  });

  /** Mapping several rows must preserve both producers instead of selecting one. */
  it("keeps two producers as two independent metadata records", () => {
    const store = {
      name: "vault",
      kind: "SecretStore" as const,
      namespace: "shop",
      provider: "vault",
      ready: null,
    };
    const first = producerFrom(
      resource({ name: "one", spec: { target: { name: "payments" } } }),
      store
    );
    const second = producerFrom(
      resource({ name: "two", spec: { target: { name: "payments" } } }),
      store
    );

    expect([first, second].map((producer) => producer.name)).toEqual([
      "one",
      "two",
    ]);
  });
});
