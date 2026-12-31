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

function condition(row: KedaScalerRow) {
  return (
    row.conditions.find((entry) => entry.type === "Ready") ??
    row.conditions.find((entry) => entry.type === "Active") ??
    row.conditions.find((entry) => entry.type === "Fallback") ??
    null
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
      const current = condition(rowFor(resource));
      return current ? `${current.type}: ${current.status}` : null;
    },
    cell: orNotWritten,
  },
  {
    id: "reason",
    header: "controllerReason",
    accessor: (resource) => condition(rowFor(resource))?.reason ?? null,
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
