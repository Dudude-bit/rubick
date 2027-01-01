import { Gauge } from "lucide-react";
import type { T } from "@/i18n/useT";
import { refOf } from "@/lib/report-parts";
import type { ReportSection, ReportValue } from "@/lib/report";
import { iconSvg } from "@/lib/icon-svg";
import { conditionRole } from "@/lib/condition-health";
import { statusRole } from "@/lib/status-role";
import { WITHHELD_MARKER } from "@/lib/withheld";
import { GROUP, SCALED_JOBS_CRD, SCALED_OBJECTS_CRD } from "./data";
import { scaledJobRow, scaledObjectRow } from "./model";

function rowFor(object: Parameters<typeof scaledObjectRow>[0]) {
  return object.kind === "ScaledJob"
    ? scaledJobRow(object)
    : scaledObjectRow(object);
}

function reportFor(
  object: {
    kind: string;
    namespace: string | null;
    name: string;
    spec: unknown;
    status: unknown;
    annotations?: Record<string, string>;
  },
  t: T
): ReportSection {
  const resource = {
    ...object,
    uid: "",
    apiVersion: `${GROUP}/v1alpha1`,
    labels: {},
    annotations: object.annotations ?? {},
    createdAt: null,
    ownerReferences: [],
    generation: null,
  } as Parameters<typeof scaledObjectRow>[0];
  const row = rowFor(resource);
  const conditions = row.conditions;
  const explicitFailure = conditions.some(
    (entry) =>
      (entry.type === "Ready" && entry.status === "False") ||
      (entry.type === "Fallback" && entry.status === "True")
  );
  const unknownCondition =
    conditions.find(
      (entry) => entry.type === "Fallback" && entry.status === "Unknown"
    ) ??
    conditions.find(
      (entry) => entry.type === "Ready" && entry.status === "Unknown"
    ) ??
    conditions.find(
      (entry) => entry.type === "Active" && entry.status === "Unknown"
    );
  const condition =
    conditions.find(
      (entry) => entry.type === "Fallback" && entry.status === "True"
    ) ??
    conditions.find(
      (entry) => entry.type === "Ready" && entry.status === "False"
    ) ??
    unknownCondition ??
    conditions.find(
      (entry) => entry.type === "Active" && entry.status !== "True"
    ) ??
    conditions.find((entry) => entry.type === "Ready") ??
    conditions.find((entry) => entry.type === "Active") ??
    conditions.find((entry) => entry.type === "Fallback");
  const rows: { label: string; values: ReportValue[] }[] = [
    {
      label: t("columns", "status"),
      values: [
        {
          text: condition
            ? `${condition.type}: ${condition.status}`
            : t("share", "notWrittenYet"),
          quiet: !condition,
          unread: !condition || condition.status === "Unknown",
          role: explicitFailure
            ? "err"
            : !condition
              ? "warn"
              : row.paused === true || row.pausedDirection
                ? "warn"
                : conditionRole(condition, conditions),
        },
      ],
    },
  ];
  if (row.targetName) {
    rows.push({
      label: t("columns", "targetWorkload"),
      values: [
        {
          text: row.targetName,
          ref: refOf({
            kind: row.targetKind,
            name: row.targetName,
            namespace: row.namespace,
          }),
        },
      ],
    });
  }
  rows.push({
    label: t("columns", "lastActive"),
    values: [{ text: row.lastActiveTime ?? t("share", "notWrittenYet") }],
  });
  if (row.paused !== false || row.pausedDirection)
    rows.push({
      label: t("columns", "paused"),
      values: [
        {
          text:
            row.paused === null
              ? (row.pausedDirection ?? t("share", "notWrittenYet"))
              : `${row.paused}${row.pausedDirection ? ` (${row.pausedDirection})` : ""}`,
          unread: row.paused === null && !row.pausedDirection,
          role:
            row.paused === null && !row.pausedDirection ? "warn" : undefined,
        },
      ],
    });
  if (row.triggers.length > 0)
    rows.push({
      label: t("columns", "triggers"),
      values: row.triggers.map((trigger) => {
        const name = trigger.name
          ? `${trigger.type}/${trigger.name}`
          : trigger.type;
        const status = trigger.status ?? t("share", "notWrittenYet");
        const failures =
          trigger.failures === null
            ? t("share", "notWrittenYet")
            : t("count", "failures", { n: trigger.failures });
        const unread = trigger.status === null || trigger.failures === null;
        return {
          text: `${name} · ${failures} · ${status}`,
          unread,
          role: unread ? "warn" : statusRole(trigger.status!),
        };
      }),
    });
  if (row.hpaName)
    rows.push({
      label: t("columns", "hpa"),
      values: [
        {
          text: row.hpaName,
          ref: refOf({
            kind: "HorizontalPodAutoscaler",
            name: row.hpaName,
            namespace: row.namespace,
          }),
        },
      ],
    });
  if (condition?.reason)
    rows.push({
      label: t("columns", "controllerReason"),
      values: [{ text: condition.reason }],
    });
  if (condition?.message)
    rows.push({
      label: t("columns", "controllerMessage"),
      values: [
        {
          text:
            condition.message === WITHHELD_MARKER
              ? t("share", "textHidden")
              : condition.message,
        },
      ],
    });
  return {
    id: `keda-${object.kind.toLowerCase()}`,
    title: object.kind,
    icon: iconSvg(Gauge),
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
    annotations?: Record<string, string>;
  },
  t: T
): ReportSection[] | null {
  if (object.group !== GROUP) return null;
  if (object.kind === "ScaledObject" || object.kind === "ScaledJob") {
    return [reportFor(object, t)];
  }
  if (
    object.kind === "TriggerAuthentication" ||
    object.kind === "ClusterTriggerAuthentication"
  ) {
    return [
      {
        id: `keda-${object.kind.toLowerCase()}`,
        title: object.kind,
        icon: iconSvg(Gauge),
        body: { type: "facts", rows: [] },
      },
    ];
  }
  return null;
}

export const crdForKind = (kind: string) =>
  kind === "ScaledJob" ? SCALED_JOBS_CRD : SCALED_OBJECTS_CRD;
