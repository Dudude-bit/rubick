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
  pausedDirection: "in" | "out" | null;
}

import { toneOf } from "../registry";
export { toneOf } from "../registry";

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
  if (resource.kind === "ScaledJob") {
    const value = resource.annotations?.["autoscaling.keda.sh/paused"];
    return value === "true"
      ? true
      : value === "false"
        ? false
        : value
          ? true
          : null;
  }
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

export function pausedDirectionOf(resource: Resource): "in" | "out" | null {
  if (resource.kind === "ScaledJob") return null;
  if (resource.annotations?.["autoscaling.keda.sh/paused-scale-in"] === "true")
    return "in";
  if (resource.annotations?.["autoscaling.keda.sh/paused-scale-out"] === "true")
    return "out";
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
  return raw.flatMap((entry, index) => {
    if (!entry || typeof entry !== "object") return [];
    const value = entry as Record<string, unknown>;
    const type = text(value.type);
    if (!type) return [];
    const name = text(value.name);
    const indexedEntries = Object.entries(healthMap)
      .filter(([key]) => key.startsWith(`s${index}-`))
      .map(([, entry]) =>
        entry && typeof entry === "object"
          ? (entry as Record<string, unknown>)
          : {}
      );
    const healthEntries =
      indexedEntries.length > 0
        ? indexedEntries
        : [
            healthMap[name ?? ""] && typeof healthMap[name ?? ""] === "object"
              ? (healthMap[name ?? ""] as Record<string, unknown>)
              : {},
          ];
    const failures = healthEntries.reduce<number | null>((highest, entry) => {
      const current = number(entry.numberOfFailures);
      return current === null
        ? highest
        : highest === null
          ? current
          : Math.max(highest, current);
    }, null);
    const statuses = healthEntries
      .map((entry) => text(entry.status))
      .filter((entry): entry is string => entry !== null);
    const status = statuses.some((entry) => entry === "Failing")
      ? "Failing"
      : statuses.length === healthEntries.length &&
          statuses.every((entry) => entry === "Happy")
        ? "Happy"
        : null;
    return [
      {
        type,
        name,
        failures,
        status,
      },
    ];
  });
}

export function hasFailure(resources: Resource[]): boolean {
  return resources.some((resource) => {
    const row =
      resource.kind === "ScaledJob"
        ? scaledJobRow(resource)
        : scaledObjectRow(resource);
    return toneOf(row) === "text-err";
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
    pausedDirection: pausedDirectionOf(resource),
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
    pausedDirection: pausedDirectionOf(resource),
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

function normalizedMetricSelector(value: unknown): string | null {
  if (!value || typeof value !== "object") return null;
  const normalize = (entry: unknown): unknown => {
    if (Array.isArray(entry)) {
      return entry
        .map(normalize)
        .sort((left, right) =>
          JSON.stringify(left).localeCompare(JSON.stringify(right))
        );
    }
    if (entry && typeof entry === "object") {
      const object = entry as Record<string, unknown>;
      return Object.fromEntries(
        Object.keys(object)
          .sort()
          .map((key) => [key, normalize(object[key])])
      );
    }
    return entry;
  };
  return JSON.stringify(normalize(value));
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
    const metricDescriptor = descriptor.metric;
    const metricName =
      metricDescriptor && typeof metricDescriptor === "object"
        ? text((metricDescriptor as Record<string, unknown>).name)
        : descriptor.name && typeof descriptor.name === "string"
          ? descriptor.name
          : null;
    if (!metricName) return [];
    const metricSelector = normalizedMetricSelector(
      metricDescriptor && typeof metricDescriptor === "object"
        ? (metricDescriptor as Record<string, unknown>).selector
        : null
    );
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
      const currentSelector = normalizedMetricSelector(
        currentMetric && typeof currentMetric === "object"
          ? (currentMetric as Record<string, unknown>).selector
          : null
      );
      return (
        currentName === metricName &&
        currentSelector === metricSelector &&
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
        container:
          source === "containerResource" &&
          typeof descriptor.container === "string"
            ? descriptor.container
            : null,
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
  if (type === "Value") return metricValue(value.value);
  if (type === "AverageValue") return metricValue(value.averageValue);
  if (type === "Utilization") return metricValue(value.averageUtilization);
  return (
    metricValue(value.value) ??
    metricValue(value.averageValue) ??
    metricValue(value.averageUtilization)
  );
}
