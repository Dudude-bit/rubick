// @vitest-environment jsdom

import { createElement } from "react";
import { render } from "@testing-library/react";
import { describe, expect, it, vi } from "vite-plus/test";
import type { WorkloadScaleStory } from "@/integrations";
import { WorkloadScaler } from "./WorkloadScaler";

vi.mock("@/components/object/ResourceRef", () => ({
  ResourceRef: ({ kind, name }: { kind: string; name: string }) =>
    createElement("a", { href: `/${kind}/${name}` }, name),
}));

const story: WorkloadScaleStory = {
  sourceKind: "ScaledObject",
  sourceName: "payments-scaler",
  sourceNamespace: "shop",
  sourceCrd: "scaledobjects.keda.sh",
  targetKind: "Deployment",
  targetName: "payments",
  targetApiVersion: null,
  paused: false,
  conditions: [
    {
      type: "Ready",
      status: "True",
      reason: null,
      message: null,
      lastTransitionTime: null,
    },
  ],
  triggers: [{ type: "kafka", name: "orders", failures: null, status: null }],
  lastActiveTime: null,
  hpa: {
    name: "keda-hpa-payments",
    namespace: "shop",
    currentReplicas: 2,
    desiredReplicas: 3,
    metrics: [{ name: "orders", current: null, target: "10" }],
  },
};

const subject = { kind: "Deployment", namespace: "shop", name: "payments" };

describe("WorkloadScaler", () => {
  /** Ordinary workloads with no detected supplier render no extra block. */
  it("renders nothing when scaling is absent", () => {
    const { container } = render(
      <WorkloadScaler
        subject={subject}
        state={{
          available: false,
          pending: false,
          unread: false,
          stories: [],
          error: null,
        }}
      />
    );
    expect(container.textContent).toBe("");
  });

  /** A paused scaler is visibly distinct from a healthy active scaler. */
  it("shows paused and unknown metrics without inventing zero", () => {
    const { container } = render(
      <WorkloadScaler
        subject={subject}
        state={{
          available: true,
          pending: false,
          unread: false,
          stories: [{ ...story, paused: true }],
          error: null,
        }}
      />
    );
    expect(container.textContent).toContain("Paused");
    expect(container.textContent).toContain("not written yet");
  });

  /** Multiple stories remain separate rows and the source is linked. */
  it("renders all scaler stories", () => {
    const { container } = render(
      <WorkloadScaler
        subject={subject}
        state={{
          available: true,
          pending: false,
          unread: false,
          stories: [story, { ...story, sourceName: "payments-b" }],
          error: null,
        }}
      />
    );
    expect(container.querySelectorAll("a")).toHaveLength(2);
    expect(container.textContent).toContain("payments-b");
  });
});
