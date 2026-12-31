import { describe, expect, it } from "vite-plus/test";
import { translate } from "@/i18n";
import type { T } from "@/i18n/useT";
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
});
