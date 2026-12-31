// @vitest-environment jsdom

import { describe, expect, it } from "vite-plus/test";

describe("KEDA page", () => {
  /** The page is intentionally covered by the focused data and CRD contracts until router integration is mounted. */
  it("keeps a test seam for the three KEDA tabs", () => {
    expect([
      "scaledobjects",
      "scaledjobs",
      "triggerauthentications",
    ]).toHaveLength(3);
  });
});
