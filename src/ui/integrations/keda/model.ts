import type {
  CustomResourceInfo,
  CustomResourceDetailInfo,
} from "@/generated/types";

import { getValueByPath } from "../kit";
import type {
  ScalerHpaSummary,
  ScalerCondition,
  ScalerAuthenticationRef,
  ScalerMetricSummary,
  ScalerTriggerSummary,
} from "../registry";

export type Resource = CustomResourceInfo | CustomResourceDetailInfo;

export interface KedaScalerRow {
  kind: string;
  name: string;
  namespace: string;
  targetName: string | null;
  targetKind: string;
  targetApiVersion: string | null;
  minReplicaCount: number | null;
  maxReplicaCount: number | null;
  pollingInterval: number | null;
  cooldownPeriod: number | null;
  paused: boolean | null;
  conditions: ScalerCondition[];
  triggers: ScalerTriggerSummary[];
  authenticationRefs: ScalerAuthenticationRef[];
  lastActiveTime: string | null;
  hpaName: string | null;
}

function at(resource: Resource, path: string): unknown {
  return getValueByPath(resource, path);
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function number(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function conditionRows(resource: Resource): ScalerCondition[] {
  const raw = at(resource, "status.conditions");
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((entry) => {
    if (!entry || typeof entry !== "object") return [];
    const value = entry as Record<string, unknown>;
    const type = text(value.type);
    const status = text(value.status);
    if (!type || !status) return [];
    return [
      {
        type,
        status,
        reason: text(value.reason),
        message: text(value.message),
        lastTransitionTime: text(value.lastTransitionTime),
      },
    ];
  });
}

export function pausedOf(resource: Resource): boolean | null {
  const value = resource.annotations?.["autoscaling.keda.sh/paused"];
  if (value === "true") return true;
  if (value === "false") return false;
  return null;
}

export function triggerSummaries(resource: Resource): ScalerTriggerSummary[] {
  const raw = at(resource, "spec.triggers");
  const health = at(resource, "status.health");
  const healthMap =
    health && typeof health === "object" && !Array.isArray(health)
      ? (health as Record<string, unknown>)
      : {};
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((entry) => {
    if (!entry || typeof entry !== "object") return [];
    const value = entry as Record<string, unknown>;
    const type = text(value.type);
    if (!type) return [];
    const name = text(value.name);
    const healthEntry = name ? healthMap[name] : null;
    const healthValue =
      healthEntry && typeof healthEntry === "object"
        ? (healthEntry as Record<string, unknown>)
        : {};
    return [
      {
        type,
        name,
        failures: number(healthValue.numberOfFailures),
        status: text(healthValue.status),
      },
    ];
  });
}

export function authenticationRefs(
  resource: Resource
): ScalerAuthenticationRef[] {
  const raw = at(resource, "spec.triggers");
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((entry) => {
    if (!entry || typeof entry !== "object") return [];
    const ref = (entry as Record<string, unknown>).authenticationRef;
    if (!ref || typeof ref !== "object" || Array.isArray(ref)) return [];
    const value = ref as Record<string, unknown>;
    const name = text(value.name);
    if (!name) return [];
    return [
      {
        name,
        kind:
          value.kind === "ClusterTriggerAuthentication"
            ? "ClusterTriggerAuthentication"
            : "TriggerAuthentication",
      },
    ];
  });
}

function targetRef(resource: Resource, path: string, defaultKind: string) {
  return {
    targetName: text(at(resource, `${path}.name`)),
    targetKind: text(at(resource, `${path}.kind`)) ?? defaultKind,
    targetApiVersion: text(at(resource, `${path}.apiVersion`)),
  };
}

export function scaledObjectRow(resource: Resource): KedaScalerRow {
  const target = targetRef(resource, "spec.scaleTargetRef", "Deployment");
  return {
    kind: resource.kind,
    name: resource.name,
    namespace: resource.namespace ?? "",
    ...target,
    minReplicaCount: number(at(resource, "spec.minReplicaCount")),
    maxReplicaCount: number(at(resource, "spec.maxReplicaCount")),
    pollingInterval: number(at(resource, "spec.pollingInterval")),
    cooldownPeriod: number(at(resource, "spec.cooldownPeriod")),
    paused: pausedOf(resource),
    conditions: conditionRows(resource),
    triggers: triggerSummaries(resource),
    authenticationRefs: authenticationRefs(resource),
    lastActiveTime: text(at(resource, "status.lastActiveTime")),
    hpaName: text(at(resource, "status.hpaName")),
  };
}

export function scaledJobRow(resource: Resource): KedaScalerRow {
  const target = targetRef(resource, "spec.jobTargetRef", "Job");
  return {
    kind: resource.kind,
    name: resource.name,
    namespace: resource.namespace ?? "",
    ...target,
    minReplicaCount: number(at(resource, "spec.minReplicaCount")),
    maxReplicaCount: number(at(resource, "spec.maxReplicaCount")),
    pollingInterval: number(at(resource, "spec.pollingInterval")),
    cooldownPeriod: null,
    paused: pausedOf(resource),
    conditions: conditionRows(resource),
    triggers: triggerSummaries(resource),
    authenticationRefs: authenticationRefs(resource),
    lastActiveTime: text(at(resource, "status.lastActiveTime")),
    hpaName: null,
  };
}

function metricValue(value: unknown): string | null {
  return typeof value === "string" || typeof value === "number"
    ? String(value)
    : null;
}

function metricList(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value)
    ? value.filter(
        (entry): entry is Record<string, unknown> =>
          !!entry && typeof entry === "object" && !Array.isArray(entry)
      )
    : [];
}

export function hpaSummaryOf(
  resource: {
    name: string;
    namespace: string | null;
    spec?: unknown;
    status?: unknown;
  } | null
): ScalerHpaSummary | null {
  if (!resource) return null;
  const spec =
    resource.spec && typeof resource.spec === "object"
      ? (resource.spec as Record<string, unknown>)
      : {};
  const status =
    resource.status && typeof resource.status === "object"
      ? (resource.status as Record<string, unknown>)
      : {};
  const specMetrics = metricList(spec.metrics);
  const currentMetrics = metricList(status.currentMetrics);
  const metrics: ScalerMetricSummary[] = specMetrics.flatMap((metric) => {
    const external = metric.external;
    if (!external || typeof external !== "object") return [];
    const ext = external as Record<string, unknown>;
    const metricName =
      ext.metric && typeof ext.metric === "object"
        ? text((ext.metric as Record<string, unknown>).name)
        : null;
    if (!metricName) return [];
    const target =
      ext.target && typeof ext.target === "object"
        ? metricValue((ext.target as Record<string, unknown>).value)
        : null;
    const current = currentMetrics.find((entry) => {
      const currentExternal = entry.external;
      if (!currentExternal || typeof currentExternal !== "object") return false;
      const currentMetric = (currentExternal as Record<string, unknown>).metric;
      return (
        !!currentMetric &&
        typeof currentMetric === "object" &&
        (currentMetric as Record<string, unknown>).name === metricName
      );
    });
    const currentExternal = current?.external;
    const currentValue =
      currentExternal && typeof currentExternal === "object"
        ? (currentExternal as Record<string, unknown>).current
        : null;
    return [
      {
        name: metricName,
        current:
          currentValue && typeof currentValue === "object"
            ? metricValue((currentValue as Record<string, unknown>).value)
            : null,
        target,
      },
    ];
  });
  return {
    name: resource.name,
    namespace: resource.namespace ?? "",
    currentReplicas: number(status.currentReplicas),
    desiredReplicas: number(status.desiredReplicas),
    metrics,
  };
}
