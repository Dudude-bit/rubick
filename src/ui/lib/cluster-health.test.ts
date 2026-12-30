import { describe, expect, it } from "vite-plus/test";

import type { ClusterHealthSummary } from "@/generated/types";
import { clusterHealthView } from "./cluster-health";

const summary = (
  status: ClusterHealthSummary["status"],
  overrides: Partial<ClusterHealthSummary> = {}
): ClusterHealthSummary => ({
  context: "prod",
  status,
  attention: [],
  unconfirmed: [],
  reason: null,
  lastRead: null,
  complete: status === "healthy",
  ...overrides,
});

describe("cluster health presentation", () => {
  it("keeps a complete healthy answer green", () => {
    expect(clusterHealthView(summary("healthy"))).toEqual({
      tone: "ok",
      reason: null,
    });
  });

  it("keeps attention visible even when another read was partial", () => {
    expect(
      clusterHealthView(
        summary("attention", {
          reason: "pods could not be read",
          complete: false,
        })
      )
    ).toEqual({ tone: "attention", reason: "pods could not be read" });
  });

  it("does not turn unread or failed contexts into healthy rows", () => {
    expect(
      clusterHealthView(summary("unread", { reason: "forbidden" }))
    ).toEqual({ tone: "unknown", reason: "forbidden" });
    expect(
      clusterHealthView(summary("failed", { reason: "timed out" }))
    ).toEqual({ tone: "failed", reason: "timed out" });
  });

  it("keeps an old answer's presentation while a refresh has no new status", () => {
    expect(
      clusterHealthView(
        summary("healthy", { lastRead: "2026-12-30T00:00:00Z", complete: true })
      )
    ).toEqual({ tone: "ok", reason: null });
  });
});
