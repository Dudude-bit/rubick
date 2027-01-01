import { describe, expect, it } from "vite-plus/test";

import type { CustomResourceInfo } from "@/generated/types";

import {
  hpaSummaryOf,
  conditionRows,
  pausedOf,
  scaledJobRow,
  scaledObjectRow,
  triggerSummaries,
  toneOf,
} from "./model";

let uid = 0;

function resource(over: Partial<CustomResourceInfo> = {}): CustomResourceInfo {
  return {
    name: "payments-scaler",
    namespace: "shop",
    uid: `uid-${++uid}`,
    apiVersion: "keda.sh/v1alpha1",
    kind: "ScaledObject",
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

describe("KEDA metadata model", () => {
  /** ScaledObject target names are the workload the reader needs to open. */
  it("keeps explicit and missing ScaledObject targets distinct", () => {
    expect(
      scaledObjectRow(
        resource({
          spec: {
            scaleTargetRef: { name: "payments", kind: "Deployment" },
          },
        })
      )
    ).toMatchObject({ targetName: "payments", targetKind: "Deployment" });
    expect(scaledObjectRow(resource()).targetName).toBeNull();
  });

  /** A paused annotation is a distinct state from an unread annotation. */
  it("reads pause annotations as true false or unknown", () => {
    expect(
      pausedOf(
        resource({ annotations: { "autoscaling.keda.sh/paused": "true" } })
      )
    ).toBe(true);
    expect(
      pausedOf(
        resource({ annotations: { "autoscaling.keda.sh/paused": "false" } })
      )
    ).toBe(false);
    expect(pausedOf(resource())).toBeNull();
    expect(
      pausedOf(
        resource({
          annotations: { "autoscaling.keda.sh/paused-replicas": "0" },
        })
      )
    ).toBe(true);
  });

  /** Condition type and status stay together so Ready and Active do not collapse. */
  it("keeps KEDA condition precedence inputs with their types", () => {
    expect(
      conditionRows(
        resource({
          status: {
            conditions: [
              { type: "Ready", status: "False", reason: "AuthFailed" },
              { type: "Active", status: "Unknown", reason: "NoMetrics" },
              { type: "Fallback", status: "True", reason: "Fallback" },
            ],
          },
        })
      )
    ).toMatchObject([
      { type: "Ready", status: "False" },
      { type: "Active", status: "Unknown" },
      { type: "Fallback", status: "True" },
    ]);
  });

  /** Trigger metadata can contain credentials and never crosses the model. */
  it("keeps trigger identity and health without trigger metadata values", () => {
    const row = resource({
      spec: {
        triggers: [
          {
            type: "kafka",
            name: "orders",
            metadata: {
              bootstrapServers: "kafka.shop:9092",
              password: "trigger-secret-value",
            },
          },
        ],
      },
      status: {
        externalMetricNames: ["s0-prometheus"],
        health: {
          "s0-prometheus": { numberOfFailures: 2, status: "Failing" },
        },
      },
    });
    expect(triggerSummaries(row)).toEqual([
      { type: "kafka", name: "orders", failures: 2, status: "Failing" },
    ]);
    expect(JSON.stringify(triggerSummaries(row))).not.toContain(
      "trigger-secret-value"
    );
  });

  /** Multiple metrics for one trigger contribute their worst health and highest failure count. */
  it("combines all indexed trigger health entries", () => {
    const row = resource({
      spec: { triggers: [{ type: "kafka", name: "orders" }] },
      status: {
        health: {
          "s0-orders-a": { numberOfFailures: 1, status: "Happy" },
          "s0-orders-b": { numberOfFailures: 3, status: "Failing" },
        },
      },
    });
    expect(triggerSummaries(row)).toEqual([
      { type: "kafka", name: "orders", failures: 3, status: "Failing" },
    ]);
  });

  /** Current and target values are unknown until the HPA writes them. */
  it("keeps HPA metric values only when the API supplied them", () => {
    expect(
      hpaSummaryOf({
        name: "keda-hpa-payments",
        namespace: "shop",
        spec: {
          minReplicas: 1,
          maxReplicas: 10,
          metrics: [
            {
              type: "External",
              external: {
                metric: { name: "orders" },
                target: { type: "Value", value: "10" },
              },
            },
          ],
        },
        status: {
          currentReplicas: 3,
          desiredReplicas: 5,
          currentMetrics: [
            {
              type: "External",
              external: {
                metric: { name: "orders" },
                current: { value: "7" },
              },
            },
          ],
        },
      })
    ).toMatchObject({
      name: "keda-hpa-payments",
      currentReplicas: 3,
      desiredReplicas: 5,
      metrics: [{ name: "orders", current: "7", target: "10" }],
    });
    expect(hpaSummaryOf(null)).toBeNull();
  });

  /** A stale HPA status must not be shown for a different scaler with the same metric name. */
  it("keeps current HPA metric unknown when selectors belong to another scaler", () => {
    expect(
      hpaSummaryOf({
        name: "keda-hpa-payments",
        namespace: "shop",
        spec: {
          metrics: [
            {
              type: "External",
              external: {
                metric: {
                  name: "orders",
                  selector: {
                    matchLabels: { "scaledobject.keda.sh/name": "new-scaler" },
                  },
                },
                target: { type: "Value", value: "10" },
              },
            },
          ],
        },
        status: {
          currentMetrics: [
            {
              type: "External",
              external: {
                metric: {
                  name: "orders",
                  selector: {
                    matchLabels: { "scaledobject.keda.sh/name": "old-scaler" },
                  },
                },
                current: { value: "7" },
              },
            },
          ],
        },
      })?.metrics[0].current
    ).toBeNull();
  });

  /** HPA AverageValue and Resource metrics use their own value fields. */
  it("keeps average and resource metric readings", () => {
    expect(
      hpaSummaryOf({
        name: "keda-hpa-payments",
        namespace: "shop",
        spec: {
          metrics: [
            {
              type: "External",
              external: {
                metric: { name: "orders" },
                target: { type: "AverageValue", averageValue: "10" },
              },
            },
            {
              type: "Resource",
              resource: {
                name: "cpu",
                target: { type: "Utilization", averageUtilization: 70 },
              },
            },
          ],
        },
        status: {
          currentMetrics: [
            {
              type: "External",
              external: {
                metric: { name: "orders" },
                current: { averageValue: "7" },
              },
            },
            {
              type: "Resource",
              resource: {
                name: "cpu",
                current: { averageUtilization: 40 },
              },
            },
          ],
        },
      })
    ).toMatchObject({
      metrics: [
        { name: "orders", current: "7", target: "10" },
        { name: "cpu", current: "40", target: "70" },
      ],
    });
  });

  /** A Value target has no valid average current reading. */
  it("keeps a Value metric unknown when only average current is present", () => {
    expect(
      hpaSummaryOf({
        name: "hpa",
        namespace: "shop",
        spec: {
          metrics: [
            {
              type: "External",
              external: {
                metric: { name: "orders" },
                target: { type: "Value", value: "10" },
              },
            },
          ],
        },
        status: {
          currentMetrics: [
            {
              type: "External",
              external: {
                metric: { name: "orders" },
                current: { averageValue: "7" },
              },
            },
          ],
        },
      })
    ).toMatchObject({
      metrics: [{ name: "orders", current: null, target: "10" }],
    });
  });

  /** CPU and external triggers keep their own indexed health and container metrics. */
  it("keeps mixed trigger health and container resource metrics", () => {
    const row = resource({
      spec: {
        triggers: [
          { type: "cpu", name: "cpu" },
          { type: "kafka", name: "orders" },
        ],
      },
      status: {
        health: {
          "s1-kafka": { numberOfFailures: 2, status: "Failing" },
        },
      },
    });
    expect(triggerSummaries(row)).toMatchObject([
      { name: "cpu", failures: null, status: null },
      { name: "orders", failures: 2, status: "Failing" },
    ]);
    expect(
      hpaSummaryOf({
        name: "hpa",
        namespace: "shop",
        spec: {
          metrics: [
            {
              type: "ContainerResource",
              containerResource: {
                name: "cpu",
                container: "app",
                target: { type: "Utilization", averageUtilization: 70 },
              },
            },
          ],
        },
        status: {
          currentMetrics: [
            {
              type: "ContainerResource",
              containerResource: {
                name: "cpu",
                container: "app",
                current: { averageUtilization: 40 },
              },
            },
          ],
        },
      })
    ).toMatchObject({
      metrics: [{ name: "cpu", current: "40", target: "70" }],
    });
  });

  /** Existing HPAs distinguish an absent current metric from a real zero. */
  it("keeps missing and zero current HPA values distinct", () => {
    const hpa = {
      name: "keda-hpa-payments",
      namespace: "shop",
      spec: {
        metrics: [
          {
            type: "External",
            external: {
              metric: { name: "orders" },
              target: { type: "Value", value: "10" },
            },
          },
        ],
      },
      status: {},
    };
    expect(hpaSummaryOf(hpa)?.metrics[0].current).toBeNull();
    expect(
      hpaSummaryOf({
        ...hpa,
        status: {
          currentMetrics: [
            {
              type: "External",
              external: {
                metric: { name: "orders" },
                current: { value: "0" },
              },
            },
          ],
        },
      })?.metrics[0].current
    ).toBe("0");
  });

  /** ScaledJob keeps its target shape without pretending it is a Deployment. */
  it("reads a ScaledJob jobTargetRef", () => {
    expect(
      scaledJobRow(
        resource({
          kind: "ScaledJob",
          spec: {
            jobTargetRef: { template: { spec: { restartPolicy: "Never" } } },
          },
        })
      )
    ).toMatchObject({ targetName: null, targetKind: "Job" });
  });

  /** A real Ready failure remains red even when the scaler is also paused. */
  it("prioritizes scaler failure over pause", () => {
    expect(
      toneOf({
        kind: "ScaledObject",
        paused: true,
        pausedDirection: null,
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
      })
    ).toBe("text-err");
  });

  /** A failing trigger is cautionary while the same healthy trigger is successful. */
  it("marks failing trigger health as a warning", () => {
    const healthy = {
      kind: "ScaledJob",
      paused: false,
      pausedDirection: null,
      conditions: [
        {
          type: "Ready",
          status: "True",
          reason: null,
          message: null,
          lastTransitionTime: null,
        },
        {
          type: "Active",
          status: "True",
          reason: null,
          message: null,
          lastTransitionTime: null,
        },
      ],
      triggers: [
        { type: "kafka", name: null, failures: 0, status: "Happy" as const },
      ],
      hpa: null,
    };
    expect(toneOf(healthy)).toBe("text-ok");
    expect(
      toneOf({
        ...healthy,
        triggers: [{ ...healthy.triggers[0], status: "Failing" as const }],
      })
    ).toBe("text-warn");
  });
});
