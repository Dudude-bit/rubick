import { describe, expect, it } from "vite-plus/test";
import { translate } from "@/i18n";
import type { T } from "@/i18n/useT";
import { WITHHELD_MARKER } from "@/lib/withheld";
import { reportOf } from "./report";

const t: T = (section, key, values) => translate("en", section, key, values);

describe("KEDA object report", () => {
  /** Reports contain target and condition facts while redacting trigger data. */
  it("reports safe scaling facts only", () => {
    const sections = reportOf(
      {
        group: "keda.sh",
        kind: "ScaledObject",
        namespace: "shop",
        name: "payments-scaler",
        spec: {
          scaleTargetRef: { name: "payments" },
          triggers: [{ type: "kafka", metadata: { password: "secret" } }],
        },
        status: {
          conditions: [
            { type: "Ready", status: "False", reason: "AuthFailed" },
          ],
        },
      },
      t
    );
    const text = JSON.stringify(sections);
    expect(text).toContain("payments");
    expect(text).toContain("AuthFailed");
    expect(text).not.toContain("secret");
  });

  /** Diagnostic priority is stable when Kubernetes returns conditions in another order. */
  it("prioritizes fallback and ready failures over active condition order", () => {
    const sections = reportOf(
      {
        group: "keda.sh",
        kind: "ScaledObject",
        namespace: "shop",
        name: "payments-scaler",
        spec: { scaleTargetRef: { name: "payments" } },
        status: {
          conditions: [
            { type: "Active", status: "False" },
            { type: "Ready", status: "False", reason: "AuthFailed" },
            { type: "Fallback", status: "True", reason: "Fallback" },
          ],
        },
      },
      t
    );
    expect(JSON.stringify(sections)).toContain("Fallback: True");
  });

  /** Ready failure wins over an ordinary inactive condition without fallback. */
  it("reports Ready failure and its reason before Active false", () => {
    const sections = reportOf(
      {
        group: "keda.sh",
        kind: "ScaledObject",
        namespace: "shop",
        name: "payments-scaler",
        spec: { scaleTargetRef: { name: "payments" } },
        status: {
          conditions: [
            { type: "Active", status: "False" },
            { type: "Ready", status: "False", reason: "AuthFailed" },
          ],
        },
      },
      t
    );
    const text = JSON.stringify(sections);
    expect(text).toContain("Ready: False");
    expect(text).toContain('"role":"err"');
    expect(text).toContain("AuthFailed");
  });

  /** An absent pause annotation remains an explicit unknown fact in the object report. */
  it("shows an unknown pause value", () => {
    const sections = reportOf(
      {
        group: "keda.sh",
        kind: "ScaledObject",
        namespace: "shop",
        name: "payments-scaler",
        spec: { scaleTargetRef: { name: "payments" } },
        status: { conditions: [{ type: "Ready", status: "True" }] },
      },
      t
    );
    const text = JSON.stringify(sections);
    expect(text).toContain(
      '"label":"Paused","values":[{"text":"not written yet","unread":true,"role":"warn"}]'
    );
  });

  /** A paused scaler stays cautionary even when its conditions are healthy. */
  it("marks paused scalers as a warning", () => {
    const sections = reportOf(
      {
        group: "keda.sh",
        kind: "ScaledObject",
        namespace: "shop",
        name: "payments-scaler",
        annotations: { "autoscaling.keda.sh/paused-scale-in": "true" },
        spec: { scaleTargetRef: { name: "payments" } },
        status: {
          conditions: [
            { type: "Ready", status: "True" },
            { type: "Active", status: "True" },
          ],
        },
      },
      t
    );
    expect(JSON.stringify(sections)).toContain('"role":"warn"');
  });

  /** Missing KEDA conditions mean the controller was not read, not that it is healthy. */
  it("marks a missing condition as unread warning", () => {
    const sections = reportOf(
      {
        group: "keda.sh",
        kind: "ScaledObject",
        namespace: "shop",
        name: "payments-scaler",
        spec: { scaleTargetRef: { name: "payments" } },
        status: {},
      },
      t
    );
    const text = JSON.stringify(sections);
    expect(text).toContain('"role":"warn"');
    expect(text).toContain('"unread":true');
  });

  /** An unknown Fallback must remain visible beside otherwise healthy conditions. */
  it("keeps unknown Fallback visible instead of reporting Ready as healthy", () => {
    const sections = reportOf(
      {
        group: "keda.sh",
        kind: "ScaledObject",
        namespace: "shop",
        name: "payments-scaler",
        spec: { scaleTargetRef: { name: "payments" } },
        status: {
          conditions: [
            { type: "Ready", status: "True" },
            { type: "Active", status: "True" },
            { type: "Fallback", status: "Unknown" },
          ],
        },
      },
      t
    );
    const text = JSON.stringify(sections);
    expect(text).toContain("Fallback: Unknown");
    expect(text).toContain('"unread":true');
    expect(text).not.toContain('"role":"ok"');
  });

  /** An unknown Ready must win over Active=False so the report keeps the unread state. */
  it("keeps unknown Ready visible instead of reporting Active failure", () => {
    const sections = reportOf(
      {
        group: "keda.sh",
        kind: "ScaledObject",
        namespace: "shop",
        name: "payments-scaler",
        spec: { scaleTargetRef: { name: "payments" } },
        status: {
          conditions: [
            { type: "Active", status: "False" },
            { type: "Ready", status: "Unknown" },
          ],
        },
      },
      t
    );
    const text = JSON.stringify(sections);
    expect(text).toContain("Ready: Unknown");
    expect(text).toContain('"unread":true');
  });

  /** The backend marker is translated before a condition message reaches the reader. */
  it("translates a withheld condition message", () => {
    const sections = reportOf(
      {
        group: "keda.sh",
        kind: "ScaledObject",
        namespace: "shop",
        name: "payments-scaler",
        spec: { scaleTargetRef: { name: "payments" } },
        status: {
          conditions: [
            {
              type: "Ready",
              status: "False",
              message: WITHHELD_MARKER,
            },
          ],
        },
      },
      t
    );
    const text = JSON.stringify(sections);
    expect(text).toContain("text hidden");
    expect(text).not.toContain(WITHHELD_MARKER);
  });
});
