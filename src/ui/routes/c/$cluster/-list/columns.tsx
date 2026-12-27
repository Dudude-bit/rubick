/**
 * Column factory for resource tables
 *
 * Provides reusable column definitions to reduce duplication across resource lists.
 */

import type { ColumnDef, RowData } from "@/components/ui/table-features";
import { AgeHeader } from "@/components/ui/sortable-header";
import { T } from "@/i18n/T";
import type { MetricsAbsence } from "@/lib/metrics-absence";
import { columnHeader } from "@/i18n/column-header";
import type { T as Translate } from "@/i18n/useT";
import { CELL_PADS_PX } from "@/components/ui/column-shares";
import { widestText, type TextFace } from "@/lib/text-width";
import { RealtimeAge } from "@/components/ui/realtime";
import {
  MetricValue,
  NothingRunning,
  UnitValue,
} from "@/components/ui/metric-value";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { parseCPU, parseMemory } from "@/lib/k8s-quantity";
import { formatUsage, notMeasured } from "@/lib/metric-format";
import { cn } from "@/lib/utils";
import { entryOf } from "@/lib/named";
import type { ResourceKind } from "@/lib/resource-registry";
import { ResourceRef } from "@/components/object/ResourceRef";
import { CopyName } from "../-object/CopyName";
import { None } from "@/components/ui/none";
import { declaredQuantity } from "@/lib/metric-format";
import { fontScale } from "@/lib/theme";

interface WithCreatedAt {
  createdAt?: string | null;
}

/** `idle`: nothing of it runs, so there is nothing to measure, said in the nothing-running word rather than as a zero or an unread mark. */
interface WithCpuUsage {
  cpuMillicores?: number | null;
  idle?: boolean;
}

interface WithMemoryUsage {
  memoryBytes?: number | null;
  idle?: boolean;
}

interface WithCpuLimits {
  cpuLimits?: string | null;
  cpuRequests?: string | null;
}

interface WithMemoryLimits {
  memoryLimits?: string | null;
  memoryRequests?: string | null;
}

/** The kind's icon and the copy mark with a 4px gap each, and a cell's 20px of padding. */
const NAME_CHROME_PX = 2 * (14 + 4) + 20;

/**
 * `named-port-demo-dcbc89bf5-4lh84` (31 glyphs at 7.2px) and the name cell's
 * chrome. The narrowest a Name column is drawn while its names are unknown:
 * it is the cell a reader aims at, so every other column gives up its room
 * before this one does.
 */
export const NAME_CELL_PX = Math.ceil(31 * 7.2 + NAME_CHROME_PX);

/** The node's 10px icon, its 4px gap and the link's 4px of padding, and a cell's padding. */
const NODE_CHROME_PX = 18 + 20;

const scaled = (pixels: number) => pixels * fontScale();
const scaledPads = () => scaled(CELL_PADS_PX);

/** `controlplane` (12 glyphs at 7.2px) and the node cell's chrome; a longer name ends in an ellipsis, whole on hover. */
export const NODE_CELL_PX = Math.ceil(12 * 7.2 + NODE_CHROME_PX);

/** The most of a node's name a column holds whole: `gke-prod-pool-1-a3f9-x2kd` and `k3d-rubick-live-agent-0`, not an EKS hostname. */
const NODE_GLYPHS = 28;

/** The most glyphs any of `rows` says in `text`, up to `cap`. */
function longestText<Row>(
  rows: readonly Row[],
  text: (row: Row) => string | null | undefined,
  cap: number
): number {
  let longest = 0;
  for (const row of rows) {
    const said = text(row)?.length ?? 0;
    if (said > longest) longest = Math.min(said, cap);
    if (longest === cap) break;
  }
  return longest;
}

/**
 * A Name column as narrow as the longest name it holds, up to 31 glyphs:
 * room a short list's names never use goes to the columns beside it.
 */
export const nameCellPx = (_t: unknown, rows: readonly { name: string }[]) =>
  rows.length === 0
    ? Math.ceil(scaled(NAME_CELL_PX))
    : Math.ceil(
        longestText(rows, (row) => row.name, 31) * scaled(7.2) +
          scaled(NAME_CHROME_PX)
      );

/** The most a name column gives up beside a peek: 20 glyphs, the rest middle-truncated and whole on hover. */
export const nameFloorPx = (t: unknown, rows: readonly { name: string }[]) =>
  Math.min(
    Math.ceil(20 * scaled(7.2) + scaled(NAME_CHROME_PX)),
    nameCellPx(t, rows)
  );

/** A column of references as wide as the longest name in it, up to `glyphs`, with the kind's glyph a node's has. */
export const refCellPx = <Row,>(
  rows: readonly Row[],
  name: (row: Row) => string | null | undefined,
  glyphs: number
) =>
  Math.ceil(
    longestText(rows, name, glyphs) * scaled(7.2) + scaled(NODE_CHROME_PX)
  );

/** A Node column as wide as the longest node name in it, up to {@link NODE_GLYPHS}. */
export const nodeCellPx = <Row,>(
  rows: readonly Row[],
  node: (row: Row) => string | null | undefined
) =>
  rows.length === 0
    ? Math.ceil(scaled(NODE_CELL_PX))
    : refCellPx(rows, node, NODE_GLYPHS);

/** `ingress-nginx` and `cert-manager` whole: 14 glyphs at 7.2px and a cell's padding. */
export const NAMESPACE_CELL_PX = Math.ceil(14 * 7.2 + 20);

/** A status badge: its word in 11px mono at 6.6px a glyph, the 10px mark with its 4px gap, and a cell's padding. */
export const statusCellPx = (glyphs: number) =>
  Math.ceil(glyphs * scaled(6.6) + scaled(14 + 20));

/** The same badge around the widest of `words`, as they are drawn. */
export const badgeCellPx = (words: readonly string[]) =>
  widestText(words, "badge", 6.6) + scaled(14 + 20);

/** The most of a cause a status column widens for while the table has room; the rest is on hover. */
const CAUSE_PX = 360;

/** What the widest cause said after a badge adds to its column: the 6px gap and its words, up to `CAUSE_PX`. */
export const causeTextPx = (said: readonly string[]) =>
  said.length === 0
    ? 0
    : scaled(6) + Math.min(widestText(said, "sans", 6.2), scaled(CAUSE_PX));

/** `1.81Gi` (6 glyphs at 7.2px) and a cell's padding; the bar beside a limit is the part that goes first. */
export const METRIC_CELL_PX = Math.ceil(6 * 7.2 + 20);

/** The could-not-look glyph a metric cell draws in place of a figure. */
const UNREAD_GLYPH_PX = 14;

/** As wide as what its rows say: a figure where one has one, the nothing-running word where nothing runs, and the unread glyph the rest draw. */
export const metricCellFloor =
  <Row,>(valueOf: (row: Row) => number | null | undefined) =>
  (t: Translate, rows: readonly Row[], absence?: MetricsAbsence | null) => {
    const idle = (row: Row) => (row as { idle?: boolean }).idle === true;
    const figure = rows.some((row) => typeof valueOf(row) === "number");
    const none = rows.some(idle);
    const glyph = rows.some(
      (row) => !idle(row) && typeof valueOf(row) !== "number"
    );
    return Math.max(
      // Reserve a figure while the first sample is in flight.
      figure || (!absence && (glyph || !rows.length))
        ? Math.ceil(scaled(METRIC_CELL_PX))
        : 0,
      none
        ? widestText([t("empty", "nothingRunningShort")], "sans", 7) +
            scaledPads()
        : 0,
      glyph ? scaled(UNREAD_GLYPH_PX) + scaledPads() : 0
    );
  };

/** What a shared report says in a metric cell, as the cell draws it. */
const metricShare = (
  value: number | null | undefined,
  idle: boolean | undefined,
  type: "cpu" | "memory",
  t: Translate
) =>
  idle
    ? { text: t("empty", "nothingRunning"), quiet: true }
    : typeof value === "number"
      ? formatUsage(value, type)
      : notMeasured(t);

const GLYPH_PX: Record<"sans" | "mono", number> = { sans: 7, mono: 7.2 };

/**
 * As wide as the widest of what its rows say, up to `glyphs` of it, the rest
 * on hover. A row's words are kept while the row is the same object, so a
 * table whose rows keep their identity words only the rows that moved.
 */
export const wordsFloor = <Row,>(
  words: (row: Row, t: Translate) => string,
  face: Extract<TextFace, "sans" | "mono"> = "sans",
  glyphs = Infinity
) => {
  let said = new WeakMap<object, string>();
  let saidIn: Translate | null = null;
  const wordsOf = (row: Row, t: Translate) => {
    if (typeof row !== "object" || row === null) return words(row, t);
    let text = said.get(row);
    if (text === undefined) {
      text = words(row, t);
      said.set(row, text);
    }
    return text;
  };
  return (t: Translate, rows: readonly Row[]) => {
    if (t !== saidIn) {
      said = new WeakMap();
      saidIn = t;
    }
    return (
      Math.min(
        widestText(
          rows.map((row) => wordsOf(row, t)),
          face,
          GLYPH_PX[face]
        ),
        glyphs * scaled(GLYPH_PX[face])
      ) + scaledPads()
    );
  };
};

/** "59 мин" and "999 д." are the widest ages, 41px of 12px Inter, and a cell's 20px of padding. */
export const AGE_CELL_PX = 62;

/**
 * The name cell.
 *
 * `showKind` is off because the column header already says the kind: repeating
 * it in every row is the noise the coloured reference exists to remove.
 */
export function createNameColumn<
  Row extends { name: string; namespace?: string | null },
>(kind: ResourceKind): ColumnDef<Row> {
  return {
    size: 320,
    accessorKey: "name",
    meta: { floor: nameFloorPx, ideal: nameCellPx },
    header: columnHeader("columns", "name"),
    cell: ({ row }) => (
      <span className="group/name inline-flex min-w-0 max-w-full items-center gap-1">
        <ResourceRef
          kind={kind}
          name={row.original.name}
          namespace={row.original.namespace}
          showKind={false}
        />
        <CopyName name={row.original.name} />
      </span>
    ),
  };
}

/** Where a column every list adds yields: after the ones the list itself hides. */
export const YIELDS_AFTER_THE_LIST = 100;

/** The column, hidden in that order by a port too narrow for every column's floor. */
export const yielding = <Row extends RowData>(
  column: ColumnDef<Row>,
  yields: number
): ColumnDef<Row> => ({ ...column, meta: { ...column.meta, yields } });

/**
 * Creates a namespace column
 */
export function createNamespaceColumn<
  Row extends { namespace: string },
>(): ColumnDef<Row> {
  return {
    size: 190,
    accessorKey: "namespace",
    header: columnHeader("columns", "namespace"),
    // Last of all: beside a peek, which names the row's namespace, it is
    // that or a sideways scroll.
    meta: {
      floor: () => Math.ceil(scaled(NAMESPACE_CELL_PX)),
      yields: YIELDS_AFTER_THE_LIST + 1,
    },
    cell: ({ row }) => (
      <span className="font-mono text-fg-mut">{row.original.namespace}</span>
    ),
  };
}

/** The distance from now, so the youngest object sorts first and one with no stamp sorts nowhere. */
export function ageOrder(createdAt: string | null | undefined) {
  const at = createdAt ? Date.parse(createdAt) : NaN;
  return Number.isNaN(at) ? undefined : -at;
}

export const AGE_LABEL = { section: "columns", key: "age" } as const;

/**
 * Creates an age column from created_at timestamp
 * Uses RealtimeAge for auto-updating display
 */
export function createAgeColumn<Row extends WithCreatedAt>(): ColumnDef<Row> {
  return {
    size: 80,
    id: "age",
    accessorFn: (row) => ageOrder(row.createdAt),
    sortUndefined: "last",
    sortDescFirst: false,
    enableGlobalFilter: false,
    meta: { floor: () => Math.ceil(scaled(AGE_CELL_PX)), label: AGE_LABEL },
    header: AgeHeader,
    cell: ({ row }) => (
      <span className="text-fg-fnt">
        <RealtimeAge timestamp={row.original.createdAt} />
      </span>
    ),
  };
}

/**
 * Creates a CPU usage column: the number with a dimmed unit, plus an
 * inline bar when the container declares a limit.
 */
export function createCpuColumn<
  Row extends WithCpuUsage & Partial<WithCpuLimits>,
>(): ColumnDef<Row> {
  return {
    size: 90,
    id: "cpu",
    header: columnHeader("columns", "cpu"),
    meta: {
      sort: (row: Row) => row.cpuMillicores,
      floor: metricCellFloor((row: Row) => row.cpuMillicores),
      share: (row: Row, t) =>
        metricShare(row.cpuMillicores, row.idle, "cpu", t),
    },
    cell: ({ row }) => {
      if (row.original.idle) return <NothingRunning />;
      const used = row.original.cpuMillicores ?? null;
      const request = row.original.cpuRequests
        ? parseCPU(row.original.cpuRequests)
        : null;
      const limit = row.original.cpuLimits
        ? parseCPU(row.original.cpuLimits)
        : null;
      return (
        <MetricValue used={used} request={request} limit={limit} type="cpu" />
      );
    },
  };
}

/**
 * Creates a Memory usage column: the number with a dimmed unit, plus an
 * inline bar when the container declares a limit.
 */
export function createMemoryColumn<
  Row extends WithMemoryUsage & Partial<WithMemoryLimits>,
>(): ColumnDef<Row> {
  return {
    size: 100,
    id: "memory",
    header: columnHeader("columns", "memory"),
    meta: {
      sort: (row: Row) => row.memoryBytes,
      floor: metricCellFloor((row: Row) => row.memoryBytes),
      share: (row: Row, t) =>
        metricShare(row.memoryBytes, row.idle, "memory", t),
    },
    cell: ({ row }) => {
      if (row.original.idle) return <NothingRunning />;
      const used = row.original.memoryBytes ?? null;
      const request = row.original.memoryRequests
        ? parseMemory(row.original.memoryRequests)
        : null;
      const limit = row.original.memoryLimits
        ? parseMemory(row.original.memoryLimits)
        : null;
      return (
        <MetricValue
          used={used}
          request={request}
          limit={limit}
          type="memory"
        />
      );
    },
  };
}

/** Kubernetes prints the short form; the long one is what people mean. */
const ACCESS_MODE_NAME: Record<string, string> = {
  RWO: "ReadWriteOnce",
  ROX: "ReadOnlyMany",
  RWX: "ReadWriteMany",
  RWOP: "ReadWriteOncePod",
};

/**
 * Access modes, as text.
 *
 * A mode is a fixed property of the volume, not a state it is in, so it gets
 * no pill — the abbreviations are already the shortest form there is.
 */
export function createAccessModesColumn<
  Row extends { accessModes: string[] },
>(): ColumnDef<Row> {
  return {
    size: 130,
    accessorKey: "accessModes",
    header: columnHeader("columns", "accessModes"),
    meta: { sort: (row: Row) => row.accessModes.join(" ") },
    cell: ({ row }) => {
      const modes = row.original.accessModes;
      if (modes.length === 0) return <None />;
      return (
        <Tooltip>
          <TooltipTrigger className="font-mono text-fg-mid">
            {modes.join(" ")}
          </TooltipTrigger>
          <TooltipContent>
            {modes.map((mode) => (
              <div key={mode} className="text-xs">
                {entryOf(ACCESS_MODE_NAME, mode) ?? mode}
              </div>
            ))}
          </TooltipContent>
        </Tooltip>
      );
    },
  };
}

/** Declared storage size, with the unit dimmed like every other quantity. */
export function createCapacityColumn<
  Row extends { capacity?: string | null },
>(): ColumnDef<Row> {
  return {
    size: 100,
    accessorKey: "capacity",
    header: columnHeader("columns", "capacity"),
    meta: {
      sort: (row: Row) =>
        row.capacity ? parseMemory(row.capacity) : undefined,
      share: (row: Row) =>
        row.capacity ? declaredQuantity("storage", row.capacity) : null,
    },
    cell: ({ row }) =>
      row.original.capacity ? (
        <UnitValue value={declaredQuantity("storage", row.original.capacity)} />
      ) : (
        <None />
      ),
  };
}

/**
 * Creates a replicas column (ready/desired)
 */
export function createReplicasColumn<
  Row extends { replicas: { ready: number; desired: number } },
>(): ColumnDef<Row> {
  return {
    size: 100,
    id: "replicas",
    header: columnHeader("columns", "replicas"),
    meta: {
      sort: (row: Row) => row.replicas.desired * 2 ** 20 + row.replicas.ready,
      share: (row: Row) => ({
        text: `${row.replicas.ready}/${row.replicas.desired}`,
        mono: true,
        role: row.replicas.ready === row.replicas.desired ? undefined : "warn",
      }),
    },
    cell: ({ row }) => {
      const { ready, desired } = row.original.replicas;
      const isHealthy = ready === desired;
      return (
        <span
          className={cn("font-mono", isHealthy ? "text-fg-mid" : "text-warn")}
        >
          {ready}/{desired}
        </span>
      );
    },
  };
}

/** Data keys for ConfigMaps/Secrets. Identifiers, so mono and unboxed. */
export function createDataKeysColumn<
  Row extends { dataKeys?: string[] },
>(options?: { maxDisplay?: number }): ColumnDef<Row> {
  const maxDisplay = options?.maxDisplay ?? 3;
  return {
    size: 160,
    id: "dataKeys",
    header: columnHeader("columns", "keys"),
    meta: {
      sort: (row: Row) => row.dataKeys?.length,
      share: (row: Row, t) => ({
        text: (row.dataKeys ?? []).join(", ") || t("empty", "noneLower"),
        mono: true,
      }),
    },
    cell: ({ row }) => {
      const keys = row.original.dataKeys ?? [];
      if (keys.length === 0) return <None />;
      return (
        <span className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-caption">
          {keys.slice(0, maxDisplay).map((key) => (
            <span key={key} className="font-mono text-fg-mut">
              {key}
            </span>
          ))}
          {keys.length > maxDisplay && (
            <span className="text-fg-fnt">
              <T
                section="count"
                k="plusMore"
                values={{ n: keys.length - maxDisplay }}
              />
            </span>
          )}
        </span>
      );
    },
  };
}
