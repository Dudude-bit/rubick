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
  uid: string;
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

export interface ScalerToneInput {
  paused: boolean | null;
  conditions: ScalerCondition[];
  hpaUnread?: boolean;
  hpa?: ScalerHpaSummary | null;
}

export type ScalerTone = "text-ok" | "text-warn" | "text-err" | "text-fg-mut";

/** One verdict shared by the workload block, the KEDA page and reports. */
export function toneOf(story: ScalerToneInput): ScalerTone {
  if (
    story.conditions.some(
      (condition) =>
        (condition.type === "Ready" && condition.status === "False") ||
        (condition.type === "Active" && condition.status === "Unknown") ||
        (condition.type === "Fallback" && condition.status === "True")
    )
  )
    return "text-err";
  if (story.paused === true || story.hpaUnread === true) return "text-warn";
  if (
    story.conditions.length === 0 ||
    story.conditions.some((condition) => condition.status === "Unknown") ||
    story.conditions.some(
      (condition) => condition.type === "Active" && condition.status !== "True"
    ) ||
    !story.conditions.some(
      (condition) => condition.type === "Active" && condition.status === "True"
    ) ||
    story.hpa?.metrics.some((metric) => metric.current === null) === true
  )
    return "text-fg-mut";
  return "text-ok";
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
  const pausedReplicas =
    resource.annotations?.["autoscaling.keda.sh/paused-replicas"];
  if (typeof pausedReplicas === "string" && pausedReplicas.length > 0)
    return true;
  const value = resource.annotations?.["autoscaling.keda.sh/paused"];
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase();
  if (normalized === "true") return true;
  if (normalized === "false") return false;
  return true;
}

export function triggerSummaries(resource: Resource): ScalerTriggerSummary[] {
  const raw = at(resource, "spec.triggers");
  const health = at(resource, "status.health");
  const healthMap =
    health && typeof health === "object" && !Array.isArray(health)
      ? (health as Record<string, unknown>)
      : {};
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((entry, index) => {
    if (!entry || typeof entry !== "object") return [];
    const value = entry as Record<string, unknown>;
    const type = text(value.type);
    if (!type) return [];
    const name = text(value.name);
    const indexedMetric = Object.keys(healthMap).find((key) =>
      key.startsWith(`s${index}-`)
    );
    const healthEntry = healthMap[indexedMetric ?? name ?? ""];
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
    uid: resource.uid,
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
  const target = {
    targetName: null,
    targetKind: "Job",
    targetApiVersion: "batch/v1",
  };
  return {
    uid: resource.uid,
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
    const source = metric.external
      ? "external"
      : metric.resource
        ? "resource"
        : metric.containerResource
          ? "containerResource"
          : null;
    const descriptor = source
      ? (metric[source] as Record<string, unknown>)
      : null;
    if (!descriptor) return [];
    const metricName =
      descriptor.metric && typeof descriptor.metric === "object"
        ? text((descriptor.metric as Record<string, unknown>).name)
        : descriptor.name && typeof descriptor.name === "string"
          ? descriptor.name
          : null;
    if (!metricName) return [];
    const target =
      descriptor.target && typeof descriptor.target === "object"
        ? metricValueForTarget(descriptor.target as Record<string, unknown>)
        : null;
    const targetType =
      descriptor.target && typeof descriptor.target === "object"
        ? text((descriptor.target as Record<string, unknown>).type)
        : null;
    const current = currentMetrics.find((entry) => {
      const currentSource = entry[source!];
      const currentDescriptor =
        currentSource && typeof currentSource === "object"
          ? (currentSource as Record<string, unknown>)
          : null;
      if (!currentDescriptor) return false;
      const currentMetric = currentDescriptor.metric;
      const currentName =
        currentMetric && typeof currentMetric === "object"
          ? (currentMetric as Record<string, unknown>).name
          : currentDescriptor.name;
      return (
        currentName === metricName &&
        (source !== "containerResource" ||
          currentDescriptor.container === descriptor.container)
      );
    });
    const currentSource = current?.[source!];
    const currentDescriptor =
      currentSource && typeof currentSource === "object"
        ? (currentSource as Record<string, unknown>)
        : null;
    const currentValue =
      currentDescriptor && typeof currentDescriptor.current === "object"
        ? metricValueForTarget(
            currentDescriptor.current as Record<string, unknown>,
            targetType
          )
        : null;
    return [
      {
        name: metricName,
        current: currentValue,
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

function metricValueForTarget(
  value: Record<string, unknown>,
  type: string | null = text(value.type)
): string | null {
  if (type === "AverageValue") return metricValue(value.averageValue);
  if (type === "Utilization") return metricValue(value.averageUtilization);
  return (
    metricValue(value.value) ??
    metricValue(value.averageValue) ??
    metricValue(value.averageUtilization)
  );
}
