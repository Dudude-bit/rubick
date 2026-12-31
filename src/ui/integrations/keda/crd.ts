import type { CrdColumn } from "../kit";
import { matchMultiple, orNone, orNotWritten } from "../kit";
import type { CrdView } from "../registry";
import { scaledJobRow, scaledObjectRow, type KedaScalerRow } from "./model";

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
      const value = rowFor(resource).paused;
      return value === null ? null : String(value);
    },
    cell: orNotWritten,
  },
  {
    id: "condition",
    header: "ready",
    accessor: (resource) => {
      const current = conditions(rowFor(resource));
      return current.length > 0
        ? current.map((entry) => `${entry.type}: ${entry.status}`).join(", ")
        : null;
    },
    cell: orNotWritten,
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
    id: "hpa",
    header: "hpa",
    accessor: (resource) => rowFor(resource).hpaName,
    cell: orNone,
  },
];

const authColumns: CrdColumn[] = [
  {
    id: "name",
    header: "name",
    accessor: (resource) => resource.name,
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
    if (
      kind === "TriggerAuthentication" ||
      kind === "ClusterTriggerAuthentication"
    )
      return authColumns;
    return [];
  },
};
