import type { CrdColumn } from "../kit";
import { matchMultiple, orNone, orNotWritten } from "../kit";
import type { CrdView } from "../registry";
import { scaledJobRow, scaledObjectRow, type KedaScalerRow } from "./model";
import { toneOf } from "./model";
import { HpaReference } from "./hpa-reference";
import { objectLink } from "@/lib/links";

const GROUP = "keda.sh";

function rowFor(
  resource: Parameters<typeof scaledObjectRow>[0]
): KedaScalerRow {
  return resource.kind === "ScaledJob"
    ? scaledJobRow(resource)
    : scaledObjectRow(resource);
}

function conditions(row: KedaScalerRow) {
  return row.conditions.filter((entry) =>
    ["Ready", "Active", "Fallback"].includes(entry.type)
  );
}

const scalerColumns: CrdColumn[] = [
  {
    id: "target",
    header: "targetWorkload",
    accessor: (resource) => rowFor(resource).targetName,
    cell: orNone,
  },
  {
    id: "paused",
    header: "paused",
    accessor: (resource) => {
      const row = rowFor(resource);
      if (row.paused === null && !row.pausedDirection) return null;
      return row.paused === null
        ? row.pausedDirection
        : `${row.paused}${row.pausedDirection ? ` (${row.pausedDirection})` : ""}`;
    },
    cell: orNotWritten,
  },
  {
    id: "condition",
    header: "ready",
    accessor: (resource) => {
      const current = conditions(rowFor(resource));
      return {
        row: rowFor(resource),
        text:
          current.length > 0
            ? current
                .map((entry) => `${entry.type}: ${entry.status}`)
                .join(", ")
            : null,
      };
    },
    cell: (value, t) => {
      const state = value as { row: KedaScalerRow; text: string | null } | null;
      if (!state?.text)
        return (
          <span className="text-fg-mut">{t("share", "notWrittenYet")}</span>
        );
      return <span className={toneOf(state.row)}>{state.text}</span>;
    },
  },
  {
    id: "reason",
    header: "controllerReason",
    accessor: (resource) =>
      conditions(rowFor(resource))
        .flatMap((entry) => (entry.reason ? [entry.reason] : []))
        .join(", ") || null,
    cell: orNone,
  },
  {
    id: "triggers",
    header: "triggers",
    accessor: (resource) =>
      rowFor(resource)
        .triggers.map((trigger) =>
          trigger.name ? `${trigger.type}/${trigger.name}` : trigger.type
        )
        .join(", "),
    cell: orNone,
  },
  {
    id: "lastActive",
    header: "lastActive",
    accessor: (resource) => rowFor(resource).lastActiveTime,
    cell: orNotWritten,
  },
  {
    id: "hpa",
    header: "hpa",
    accessor: (resource) => rowFor(resource),
    cell: (value, t) => {
      const row = value as KedaScalerRow;
      if (!row.hpaName)
        return (
          <span className="text-fg-mut">
            {row.kind === "ScaledObject"
              ? t("share", "notWrittenYet")
              : t("empty", "noneLower")}
          </span>
        );
      const link = objectLink({
        kind: "HorizontalPodAutoscaler",
        name: row.hpaName,
        namespace: row.namespace,
      });
      return link ? (
        <HpaReference name={row.hpaName} namespace={row.namespace} />
      ) : (
        <span>{row.hpaName}</span>
      );
    },
  },
];

const match = matchMultiple([
  [GROUP, "ScaledObject"],
  [GROUP, "ScaledJob"],
  [GROUP, "TriggerAuthentication"],
  [GROUP, "ClusterTriggerAuthentication"],
]);

export const crd: CrdView = {
  matches: match,
  columnsFor: (kind) => {
    if (kind === "ScaledObject" || kind === "ScaledJob") return scalerColumns;
    return [];
  },
};
