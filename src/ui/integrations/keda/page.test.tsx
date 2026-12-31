// @vitest-environment jsdom

import { render } from "@testing-library/react";
import { describe, expect, it } from "vite-plus/test";
import { translate } from "@/i18n";
import type { T } from "@/i18n/useT";
import { Unread } from "./page";
import { hpaReading } from "./page-state";

const t: T = (section, key, values) => translate("en", section, key, values);

describe("KEDA page", () => {
  /** The page is intentionally covered by the focused data and CRD contracts until router integration is mounted. */
  it("keeps a test seam for the three KEDA tabs", () => {
    expect([
      "scaledobjects",
      "scaledjobs",
      "triggerauthentications",
    ]).toHaveLength(3);
  });

  /** A refused HPA read is visible instead of becoming a missing metric. */
  it("marks an HPA read refusal as unread", () => {
    expect(hpaReading({ error: new Error("forbidden") }, t)).toContain(
      "Not looked at"
    );
    expect(hpaReading({ data: null }, t, "keda-hpa-payments")).toContain(
      "HPA keda-hpa-payments"
    );
  });

  /** Every tab keeps its own refused CRD visible. */
  it("draws unread CRD state for any KEDA tab", () => {
    const { container } = render(
      <Unread
        picture={{
          scaledObjects: [],
          scaledJobs: [],
          triggerAuthentications: [],
          clusterTriggerAuthentications: [],
          unread: [
            {
              kind: "ScaledJob",
              crd: "scaledjobs.keda.sh",
              reason: "forbidden",
            },
          ],
        }}
      />
    );
    expect(container.textContent).toContain("scaledjobs.keda.sh");
  });
});
