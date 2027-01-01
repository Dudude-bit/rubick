// @vitest-environment jsdom

import { createElement } from "react";
import { render } from "@testing-library/react";
import { describe, expect, it, vi } from "vite-plus/test";
import { toneOf, type WorkloadScaleStory } from "@/integrations";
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
  hpaApplicable: true,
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
  authenticationRefs: [],
  lastActiveTime: null,
  hpaName: "keda-hpa-payments",
  hpaUnread: false,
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

  /** Active failures and stale provider reads keep their severity and reason visible. */
  it("marks an Active failure and a stale provider answer", () => {
    const { container } = render(
      <WorkloadScaler
        subject={subject}
        state={{
          available: true,
          pending: false,
          unread: true,
          stories: [
            {
              ...story,
              conditions: [
                {
                  type: "Ready",
                  status: "False",
                  reason: null,
                  message: null,
                  lastTransitionTime: null,
                },
              ],
              hpa: null,
            },
          ],
          error: new Error("forbidden"),
        }}
      />
    );
    expect(container.querySelector(".text-err")).toBeTruthy();
    expect(container.textContent).toContain("The scaler could not be read");
    expect(container.textContent).toContain("not written yet");
  });

  /** A healthy story from one provider stays cautionary while another provider read is refused. */
  it("does not paint a partial provider answer as healthy", () => {
    const healthy = {
      ...story,
      conditions: [
        ...story.conditions,
        {
          type: "Active",
          status: "True",
          reason: null,
          message: null,
          lastTransitionTime: null,
        },
      ],
      hpa: {
        ...story.hpa!,
        metrics: [{ name: "orders", current: "7", target: "10" }],
      },
    };
    const { container } = render(
      <WorkloadScaler
        subject={subject}
        state={{
          available: true,
          pending: false,
          unread: false,
          stories: [healthy],
          error: new Error("second provider refused"),
        }}
      />
    );
    expect(container.querySelector(".text-warn")).toBeTruthy();
    expect(container.querySelector(".text-ok")).toBeNull();
  });

  /** Unread without a query error remains unknown instead of becoming no scalers. */
  it("keeps an unread empty answer visible", () => {
    const { container } = render(
      <WorkloadScaler
        subject={subject}
        state={{
          available: true,
          pending: false,
          unread: true,
          stories: [],
          error: null,
        }}
      />
    );
    expect(container.querySelector(".text-warn")).toBeTruthy();
    expect(container.textContent).not.toContain("no scalers");
  });

  /** A missing current metric is neutral even when Ready is true. */
  it("does not paint an unknown metric as healthy", () => {
    const { container } = render(
      <WorkloadScaler
        subject={subject}
        state={{
          available: true,
          pending: false,
          unread: false,
          stories: [story],
          error: null,
        }}
      />
    );
    expect(container.querySelector(".text-fg-mut")).toBeTruthy();
    expect(container.querySelector(".text-ok")).toBeNull();
  });

  it("keeps metric uncertainty distinct from a known active metric", () => {
    const unknown = {
      ...story,
      conditions: [
        ...story.conditions,
        {
          type: "Active",
          status: "True",
          reason: null,
          message: null,
          lastTransitionTime: null,
        },
      ],
    };
    const known = {
      ...unknown,
      hpa: {
        ...story.hpa!,
        metrics: [{ name: "orders", current: "4", target: "10" }],
      },
    };
    expect(toneOf(unknown)).toBe("text-fg-mut");
    expect(toneOf(known)).toBe("text-ok");
  });

  /** A directional pause remains visible even when the paused boolean is unknown. */
  it("warns on a directional pause with an unknown paused value", () => {
    expect(toneOf({ ...story, paused: null, pausedDirection: "in" })).toBe(
      "text-warn"
    );
  });

  /** A stale detection state warns through the row tone as well as its banner. */
  it("warns when scaler detection is unread", () => {
    const { container } = render(
      <WorkloadScaler
        subject={subject}
        state={{
          available: true,
          pending: false,
          unread: true,
          stories: [
            {
              ...story,
              conditions: [
                ...story.conditions,
                {
                  type: "Active",
                  status: "True",
                  reason: null,
                  message: null,
                  lastTransitionTime: null,
                },
              ],
              hpa: {
                ...story.hpa!,
                metrics: [{ name: "orders", current: "4", target: "10" }],
              },
            },
          ],
          error: null,
        }}
      />
    );
    expect(container.querySelector(".text-warn")).toBeTruthy();
    expect(container.querySelector(".text-ok")).toBeNull();
  });

  /** An unread pause value remains explicit instead of disappearing from the workload row. */
  it("shows an unknown pause value", () => {
    const { container } = render(
      <WorkloadScaler
        subject={subject}
        state={{
          available: true,
          pending: false,
          unread: false,
          stories: [
            {
              ...story,
              paused: null,
              pausedDirection: null,
              lastActiveTime: "2026-12-31T23:00:00Z",
              triggers: [],
              hpa: {
                ...story.hpa!,
                metrics: [{ name: "orders", current: "4", target: "10" }],
              },
            },
          ],
          error: null,
        }}
      />
    );
    expect(container.textContent).toContain("not written yet");
  });

  /** ScaledJob does not claim an HPA row when the provider says HPA is inapplicable. */
  it("does not invent an HPA for a scaler without HPA applicability", () => {
    const { container } = render(
      <WorkloadScaler
        subject={subject}
        state={{
          available: true,
          pending: false,
          unread: false,
          stories: [
            {
              ...story,
              sourceKind: "ScaledJob",
              sourceCrd: "scaledjobs.keda.sh",
              hpaApplicable: false,
              hpaName: "unexpected-hpa",
              hpa: null,
            },
          ],
          error: null,
        }}
      />
    );
    expect(container.textContent).not.toContain("HPA");
  });
});
