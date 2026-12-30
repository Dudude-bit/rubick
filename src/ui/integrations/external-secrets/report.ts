import { RefreshCw } from "lucide-react";

import type { T } from "@/i18n/useT";
import { conditionRole } from "@/lib/condition-health";
import { iconSvg } from "@/lib/icon-svg";
import { refOf } from "@/lib/report-parts";
import type { ReportSection, ReportValue } from "@/lib/report";

import { conditionFromStatus } from "../kit";
import { CLUSTER_SECRET_STORES_CRD, GROUP, SECRET_STORES_CRD } from "./data";
import { externalSecretRow } from "./model";

function at(object: unknown, ...path: string[]): unknown {
  return path.reduce<unknown>(
    (current, key) =>
      current && typeof current === "object"
        ? (current as Record<string, unknown>)[key]
        : undefined,
    object
  );
}

function readyValue(status: unknown, t: T): ReportValue {
  const ready = conditionFromStatus(status, "Ready");
  if (!ready) return { text: t("share", "notWrittenYet"), quiet: true };
  return {
    text: ready.status,
    role: conditionRole(ready, [ready]),
  };
}

function externalSecretReport(
  object: {
    namespace: string | null;
    name: string;
    spec: unknown;
    status: unknown;
  },
  t: T
): ReportSection {
  const row = externalSecretRow({
    name: object.name,
    namespace: object.namespace,
    uid: "",
    apiVersion: `${GROUP}/v1beta1`,
    kind: "ExternalSecret",
    spec: object.spec,
    status: object.status,
    labels: {},
    annotations: {},
    createdAt: null,
    ownerReferences: [],
    generation: null,
  });
  const rows: { label: string; values: ReportValue[] }[] = [
    { label: t("columns", "status"), values: [readyValue(object.status, t)] },
  ];
  if (row.targetName) {
    rows.push({
      label: t("columns", "targetSecret"),
      values: [
        {
          text: row.targetName,
          ref: refOf({
            kind: "Secret",
            name: row.targetName,
            namespace: row.namespace,
          }),
        },
      ],
    });
  }
  if (row.storeName) {
    rows.push({
      label: t("columns", "secretStore"),
      values: [
        {
          text: row.storeName,
          ref: refOf({
            kind: row.storeKind,
            name: row.storeName,
            namespace:
              row.storeKind === "ClusterSecretStore" ? null : row.namespace,
            crd:
              row.storeKind === "ClusterSecretStore"
                ? CLUSTER_SECRET_STORES_CRD
                : SECRET_STORES_CRD,
          }),
        },
      ],
    });
  }
  if (row.creationPolicy)
    rows.push({
      label: t("columns", "creationPolicy"),
      values: [{ text: row.creationPolicy }],
    });
  if (row.refreshTime)
    rows.push({
      label: t("columns", "refreshTime"),
      values: [{ text: row.refreshTime }],
    });
  const ready = conditionFromStatus(object.status, "Ready");
  if (ready?.reason)
    rows.push({
      label: t("columns", "controllerReason"),
      values: [{ text: ready.reason }],
    });
  if (ready?.message)
    rows.push({
      label: t("columns", "controllerMessage"),
      values: [{ text: ready.message }],
    });
  return {
    id: "external-secrets-external-secret",
    title: "ExternalSecret",
    icon: iconSvg(RefreshCw),
    body: { type: "facts", rows },
  };
}

function storeReport(
  object: { kind: string; spec: unknown; status: unknown },
  t: T
): ReportSection {
  const provider = at(object.spec, "provider");
  const providerName =
    provider && typeof provider === "object" && !Array.isArray(provider)
      ? Object.keys(provider as Record<string, unknown>)[0]
      : null;
  const rows: { label: string; values: ReportValue[] }[] = [
    { label: t("columns", "status"), values: [readyValue(object.status, t)] },
  ];
  if (providerName)
    rows.push({
      label: t("columns", "provider"),
      values: [{ text: providerName }],
    });
  const ready = conditionFromStatus(object.status, "Ready");
  if (ready?.reason)
    rows.push({
      label: t("columns", "controllerReason"),
      values: [{ text: ready.reason }],
    });
  if (ready?.message)
    rows.push({
      label: t("columns", "controllerMessage"),
      values: [{ text: ready.message }],
    });
  return {
    id: `external-secrets-${object.kind.toLowerCase()}`,
    title: object.kind,
    icon: iconSvg(RefreshCw),
    body: { type: "facts", rows },
  };
}

export function reportOf(
  object: {
    group: string;
    kind: string;
    namespace: string | null;
    name: string;
    spec: unknown;
    status: unknown;
  },
  t: T
): ReportSection[] | null {
  if (object.group !== GROUP) return null;
  if (object.kind === "ExternalSecret")
    return [externalSecretReport(object, t)];
  if (object.kind === "SecretStore" || object.kind === "ClusterSecretStore") {
    return [storeReport(object, t)];
  }
  return null;
}
