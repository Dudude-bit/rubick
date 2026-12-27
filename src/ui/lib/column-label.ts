import type { AppColumnMeta } from "@/components/ui/table-features";
import type { HeaderSaying } from "@/i18n/column-header";
import type { T } from "@/i18n/useT";
import type { MetricsAbsence } from "@/lib/metrics-absence";
import { textWidth } from "@/lib/text-width";
import { fontScale } from "@/lib/theme";

interface LabelledColumn {
  header?: unknown;
  meta?: unknown;
}

/** A column's header in the reader's language, or `null` where it has no words. */
export function columnLabel(column: LabelledColumn, t: T): string | null {
  const header = column.header as
    | { saying?: HeaderSaying }
    | string
    | undefined;
  if (typeof header === "string") return header;
  const saying =
    header?.saying ?? (column.meta as AppColumnMeta | undefined)?.label;
  if (!saying) return null;
  return (t as unknown as (section: string, key: string) => string)(
    saying.section,
    saying.key
  );
}

/** Where text is not laid out: 7px a glyph of 11px medium Inter, and a short word runs wider ("Memory", "Домены"). */
const GLYPH_PX = 7;
const SHORT_WORD_SLACK_PX = 5;
/** A sort control's 12px mark, its 4px gap and the button's own 8px of padding. */
const SORT_MARK_PX = 24;
/** The header cell's own padding. */
const PADDING_PX = 20;

/**
 * The narrowest a column can be drawn with its header whole, from the width
 * its words are drawn at in the reader's language.
 */
export function headerFloor(column: LabelledColumn, t: T): number {
  const label = columnLabel(column, t);
  if (!label) return 0;
  const sortable = (column.meta as AppColumnMeta | undefined)?.label;
  const scale = fontScale();
  const drawn =
    textWidth(label, "header") ??
    label.length * GLYPH_PX * scale + SHORT_WORD_SLACK_PX * scale;
  return Math.ceil(
    drawn + (sortable ? SORT_MARK_PX * scale : 0) + PADDING_PX * scale
  );
}

const pixels = (
  declared: AppColumnMeta["floor"],
  t: T,
  rows: readonly unknown[],
  absence: MetricsAbsence | null = null
) =>
  typeof declared === "function"
    ? declared(t, rows as readonly never[], absence)
    : (declared ?? 0);

/** The narrowest a column is drawn: what its cells declare for `rows`, and its header's words. */
export function columnFloor(
  column: LabelledColumn,
  t: T,
  rows: readonly unknown[] = [],
  absence: MetricsAbsence | null = null
): number {
  const meta = column.meta as AppColumnMeta | undefined;
  return Math.max(
    pixels(meta?.floor, t, rows, absence),
    headerFloor(column, t)
  );
}

/** Before the first answer, let the placeholder yield to headers that would otherwise disappear. */
export function columnBounds(
  column: LabelledColumn,
  t: T,
  rows: readonly unknown[],
  absence: MetricsAbsence | null,
  loading: boolean
) {
  const estimate = loading
    ? (column.meta as AppColumnMeta | undefined)?.loadingFloor
    : undefined;
  const floor = columnFloor(column, t, rows, absence);
  return estimate === undefined
    ? { floor, ideal: columnIdeal(column, t, rows) }
    : { floor: Math.max(headerFloor(column, t), estimate), ideal: floor };
}

/** The width a column keeps while the table has room for every column's. */
export function columnIdeal(
  column: LabelledColumn,
  t: T,
  rows: readonly unknown[] = []
): number {
  return pixels((column.meta as AppColumnMeta | undefined)?.ideal, t, rows);
}
