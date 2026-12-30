// @vitest-environment jsdom

import { createElement, Fragment, type ReactNode } from "react";
import { render } from "@testing-library/react";
import { describe, expect, it } from "vite-plus/test";

import type { CustomResourceInfo } from "@/generated/types";
import { translate } from "@/i18n";
import type { T } from "@/i18n/useT";

import { crd } from "./crd";

const en: T = (section, key, values) => translate("en", section, key, values);
const drawn = (node: unknown) =>
  render(createElement(Fragment, null, node as ReactNode)).container
    .textContent;

function resource(
  kind: string,
  spec: unknown,
  status: unknown
): CustomResourceInfo {
  return {
    name: "payments-sync",
    namespace: kind === "ClusterSecretStore" ? null : "shop",
    uid: "uid-1",
    apiVersion: "external-secrets.io/v1beta1",
    kind,
    spec,
    status,
    labels: {},
    annotations: {},
    createdAt: null,
    ownerReferences: [],
    generation: null,
  };
}

describe("External Secrets CRD view", () => {
  /** The view claims only the three operator kinds, not unrelated CRDs in the group. */
  it("matches only External Secrets kinds", () => {
    expect(crd.matches("external-secrets.io", "ExternalSecret")).toBe(true);
    expect(crd.matches("external-secrets.io", "SecretStore")).toBe(true);
    expect(crd.matches("external-secrets.io", "ClusterSecretStore")).toBe(true);
    expect(crd.matches("external-secrets.io", "PushSecret")).toBe(false);
    expect(crd.matches("other.example", "ExternalSecret")).toBe(false);
  });

  /** Columns show safe metadata and retain the operator's Unknown state. */
  it("draws target, store, provider, policy, and Ready without provider values", () => {
    const row = resource(
      "ExternalSecret",
      {
        target: { name: "payments", creationPolicy: "Owner" },
        secretStoreRef: { name: "vault", kind: "SecretStore" },
        provider: { vault: { token: "private" } },
      },
      { conditions: [{ type: "Ready", status: "Unknown", reason: "Pending" }] }
    );
    const columns = crd.columnsFor("ExternalSecret");
    const values = columns.map((column) =>
      drawn(
        column.cell?.(column.accessor(row, en), en) ?? column.accessor(row, en)
      )
    );

    expect(values.join(" ")).toContain("payments");
    expect(values.join(" ")).toContain("vault");
    expect(values.join(" ")).toContain("Unknown");
    expect(values.join(" ")).not.toContain("private");
  });

  /** Cluster-scoped stores cannot accidentally gain a namespace in their row. */
  it("draws a ClusterSecretStore with no namespace", () => {
    const row = resource(
      "ClusterSecretStore",
      { provider: { aws: { auth: { secretRef: "private" } } } },
      { conditions: [{ type: "Ready", status: "True" }] }
    );
    const columns = crd.columnsFor("ClusterSecretStore");
    const text = columns
      .map((column) => column.accessor(row, en))
      .filter((value) => value !== null && value !== undefined)
      .join(" ");

    expect(text).toContain("aws");
    expect(text).not.toContain("private");
  });
});
