// @vitest-environment jsdom

import { createElement, Fragment, type ReactNode } from "react";
import { render } from "@testing-library/react";
import { describe, expect, it } from "vite-plus/test";
import { translate } from "@/i18n";
import type { T } from "@/i18n/useT";
import { crd } from "./crd";

const t: T = (section, key, values) => translate("en", section, key, values);
const drawn = (node: unknown) =>
  render(createElement(Fragment, null, node as ReactNode)).container
    .textContent;

function resource(kind: string) {
  return {
    name: "payments-scaler",
    namespace: kind === "ClusterTriggerAuthentication" ? null : "shop",
    uid: "uid-1",
    apiVersion: "keda.sh/v1alpha1",
    kind,
    spec: {
      scaleTargetRef: { name: "payments", kind: "Deployment" },
      triggers: [
        { type: "kafka", name: "orders", metadata: { password: "secret" } },
      ],
    },
    status: {
      conditions: [{ type: "Ready", status: "False", reason: "AuthFailed" }],
    },
    labels: {},
    annotations: {},
    createdAt: null,
    ownerReferences: [],
    generation: null,
  } as never;
}

describe("KEDA CRD view", () => {
  /** The view only claims KEDA's four supported kinds. */
  it("matches only KEDA kinds", () => {
    expect(crd.matches("keda.sh", "ScaledObject")).toBe(true);
    expect(crd.matches("keda.sh", "ClusterTriggerAuthentication")).toBe(true);
    expect(crd.matches("keda.sh", "ScaledJob")).toBe(true);
    expect(crd.matches("other.example", "ScaledObject")).toBe(false);
    expect(crd.columnsFor("KindNobodyDescribes")).toEqual([]);
  });

  /** Columns expose target and condition state but never provider metadata. */
  it("draws target and controller condition without trigger values", () => {
    const values = crd
      .columnsFor("ScaledObject")
      .map((column) =>
        drawn(
          column.cell?.(column.accessor(resource("ScaledObject"), t), t) ??
            column.accessor(resource("ScaledObject"), t)
        )
      );
    expect(values.join(" ")).toContain("payments");
    expect(values.join(" ")).toContain("AuthFailed");
    expect(values.join(" ")).not.toContain("secret");
  });

  /** Condition and HPA columns keep their own unknown and absent states. */
  it("draws unknown conditions and kind-specific HPA absence", () => {
    const noConditions = {
      ...(resource("ScaledObject") as Record<string, unknown>),
      status: {},
    } as never;
    const columns = crd.columnsFor("ScaledObject");
    const condition = columns.find((column) => column.id === "condition");
    const hpa = columns.find((column) => column.id === "hpa");
    expect(condition).toBeDefined();
    expect(hpa).toBeDefined();
    if (!condition || !hpa) throw new Error("KEDA columns missing");
    expect(
      drawn(
        condition?.cell?.(condition.accessor(noConditions, t), t) ??
          condition?.accessor(noConditions, t)
      )
    ).toContain("not written yet");
    expect(
      drawn(
        hpa?.cell?.(hpa.accessor(noConditions, t), t) ??
          hpa?.accessor(noConditions, t)
      )
    ).toContain("not written yet");

    const scaledJob = {
      ...(resource("ScaledJob") as Record<string, unknown>),
      status: {},
    } as never;
    expect(
      drawn(
        hpa?.cell?.(hpa.accessor(scaledJob, t), t) ??
          hpa?.accessor(scaledJob, t)
      )
    ).toContain("none");
  });
});
