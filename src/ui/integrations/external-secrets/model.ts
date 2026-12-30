import type {
  CustomResourceDetailInfo,
  CustomResourceInfo,
} from "@/generated/types";

import { getValueByPath } from "../kit";
import type {
  SecretProducer,
  SecretProducerCondition,
  SecretProducerStore,
  SecretStoreKind,
} from "../registry";

export type { SecretProducer, SecretProducerCondition, SecretProducerStore } from "../registry";

export interface ExternalSecretRow extends Omit<SecretProducer, "store"> {}

type Resource = CustomResourceInfo | CustomResourceDetailInfo;

function at(resource: Resource, path: string): unknown {
  return getValueByPath(resource, path);
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function condition(resource: Resource): SecretProducerCondition | null {
  const conditions = at(resource, "status.conditions");
  if (!Array.isArray(conditions)) return null;
  const ready = conditions.find(
    (entry) =>
      entry &&
      typeof entry === "object" &&
      (entry as Record<string, unknown>).type === "Ready"
  );
  if (!ready || typeof ready !== "object") return null;
  const value = ready as Record<string, unknown>;
  return {
    status: text(value.status) ?? "Unknown",
    reason: text(value.reason),
    message: text(value.message),
    lastTransitionTime: text(value.lastTransitionTime),
  };
}

function kindOf(value: unknown): SecretStoreKind {
  return value === "ClusterSecretStore" ? "ClusterSecretStore" : "SecretStore";
}

function providerOf(resource: Resource): string | null {
  const provider = at(resource, "spec.provider");
  if (!provider || typeof provider !== "object" || Array.isArray(provider)) {
    return null;
  }
  const key = Object.keys(provider as Record<string, unknown>)[0];
  return key ?? null;
}

export function externalSecretRow(resource: Resource): ExternalSecretRow {
  const storeKind = kindOf(at(resource, "spec.secretStoreRef.kind"));
  return {
    name: resource.name,
    namespace: resource.namespace ?? "",
    targetName:
      text(at(resource, "spec.target.name")) ?? resource.name,
    storeName: text(at(resource, "spec.secretStoreRef.name")),
    storeKind,
    ready: condition(resource),
    refreshTime: text(at(resource, "status.refreshTime")),
    creationPolicy: text(at(resource, "spec.target.creationPolicy")),
  };
}

export function storeRow(
  resource: Resource,
  kind: SecretStoreKind
): SecretProducerStore {
  return {
    name: resource.name,
    kind,
    namespace: kind === "ClusterSecretStore" ? null : resource.namespace,
    provider: providerOf(resource),
    ready: condition(resource),
  };
}

export function producerFrom(
  resource: Resource,
  store: SecretProducerStore | null
): SecretProducer {
  return {
    ...externalSecretRow(resource),
    store,
  };
}
