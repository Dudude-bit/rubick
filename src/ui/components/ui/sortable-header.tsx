/**
 * A column header that sorts, with the arrow that says which way.
 *
 * Written once rather than per list, because a header renderer is a component
 * *type* to `flexRender`: an arrow function built inside a list's own header
 * would be a new type on every render, and the header under the pointer would
 * be replaced mid-click. Used inside a column literal that is itself built
 * once, which is the rule the rest of the columns already follow.
 *
 * Sorting is opt-in per column, and deliberately so. Most columns here have
 * no accessor — they render a derived cell from the whole row — so TanStack
 * has no value to compare and a header that offered to sort would do nothing
 * when pressed. A column becomes sortable by saying what to sort *by*.
 */

import { ArrowDown, ArrowUp, ChevronsUpDown, Info } from "lucide-react";
import { ABSENCE_SHORT, useMetricsAbsence } from "@/lib/metrics-absence";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";

import type { en } from "@/i18n/catalogue";
import { cn } from "@/lib/utils";
import { useT } from "@/i18n/useT";

/** What TanStack hands a header renderer, narrowed to what this needs. */
interface SortableColumn {
  getIsSorted: () => false | "asc" | "desc";
  toggleSorting: (desc?: boolean) => void;
}

export function SortableHeader({
  column,
  k,
}: {
  column: SortableColumn;
  k: keyof (typeof en)["columns"];
}) {
  const t = useT();
  const label = t("columns", k);
  const absence = useMetricsAbsence();
  const missing =
    (k === "cpu" || k === "memory") && absence
      ? t("cluster", ABSENCE_SHORT[absence])
      : null;
  const sorted = column.getIsSorted();
  const Mark =
    sorted === "asc" ? ArrowUp : sorted === "desc" ? ArrowDown : ChevronsUpDown;

  const button = (
    <button
      type="button"
      onClick={() => column.toggleSorting()}
      // The hit area is the whole cell, not the words: a 40px target is the
      // difference between sorting a column and selecting its label.
      className={cn(
        "-mx-1 inline-flex min-h-[28px] max-w-full items-center gap-1 rounded px-1",
        "transition-colors hover:bg-hover",
        "focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-info",
        sorted ? "text-fg" : "text-fg-mut"
      )}
      // A narrow column cuts "Готовность" to "Готов…"; hovering has it whole.
      title={missing ? undefined : label}
      aria-label={`${label}: ${t("action", "sortByColumn")}`}
    >
      <span className="min-w-0 truncate">{label}</span>
      {missing && !sorted ? (
        <Info aria-hidden className="size-3 flex-none text-fg-mut" />
      ) : (
        <Mark
          className={cn(
            "h-3 w-3 flex-none",
            sorted ? "opacity-100" : "opacity-40"
          )}
          aria-hidden="true"
        />
      )}
    </button>
  );
  return missing ? (
    <Tooltip>
      <TooltipTrigger asChild>{button}</TooltipTrigger>
      <TooltipContent>
        {label} · {missing}
      </TooltipContent>
    </Tooltip>
  ) : (
    button
  );
}

export const AgeHeader = ({ column }: { column: SortableColumn }) => (
  <SortableHeader column={column} k="age" />
);
