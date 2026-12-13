/**
 * The `Delivery` column, and the filter that is the real reason it exists.
 *
 * A delivered row names its controller in the faintest tone, so the cell is
 * never blank over a peek that names it, and a problem still outshouts it.
 * The filter is where being delivered pays off — *show me what Argo does not
 * own* is how you find the thing somebody applied by hand and never wrote
 * down.
 */

import { Eyebrow, SegmentedControl } from "@/components/ui/states";
import { createContext, useContext, type ReactNode } from "react";

import type { Delivery } from "@/integrations";
import {
  delivered,
  DELIVERY_FILTER_LABEL,
  type DeliveryFilter,
} from "@/lib/delivery";
import { DeliveryCell } from "./delivery";
import { useT } from "@/i18n/useT";

export interface DeliveryReading {
  of: (row: unknown) => Delivery[];
  state: "known" | "pending" | "failed";
}

const DeliveryRows = createContext<DeliveryReading | null>(null);

export function DeliveryRowsProvider({
  reading,
  children,
}: {
  reading: DeliveryReading;
  children: ReactNode;
}) {
  return (
    <DeliveryRows.Provider value={reading}>{children}</DeliveryRows.Provider>
  );
}

/**
 * The cell, which reads the page's one answer rather than asking for its own.
 * The whole page's objects are resolved in a single read and handed to every
 * cell through a context; a cell that asked on its own behalf would turn one
 * call into five hundred.
 */
export function DeliveryColumnCell({ row }: { row: unknown }) {
  const t = useT();
  const reading = useContext(DeliveryRows);
  const deliveries = reading?.of(row) ?? [];
  if (!deliveries.length && reading?.state !== "known") {
    return (
      <span className="text-caption text-fg-mut">
        {reading?.state === "pending"
          ? t("action", "readingInline")
          : t("nav", "notChecked")}
      </span>
    );
  }
  return <DeliveryCell deliveries={deliveries} />;
}

const OPTIONS = (Object.keys(DELIVERY_FILTER_LABEL) as DeliveryFilter[]).map(
  (id) => ({ id, label: DELIVERY_FILTER_LABEL[id] })
);

/**
 * Three answers, and one caveat stated where it would otherwise look like a
 * bug: a controller that publishes no per-object comparison can never put a
 * row behind "Needs attention" for drift, however far its objects have
 * wandered, so on a cluster it runs that filter looks broken rather than
 * empty. The caveat is named from the data rather than from a list of
 * vendors — any delivery controller reporting `sync: null` says so here,
 * including one written after this file.
 */
export function DeliveryFilterControl({
  value,
  onChange,
  deliveries,
}: {
  value: DeliveryFilter;
  onChange: (value: DeliveryFilter) => void;
  deliveries: Delivery[][];
}) {
  const t = useT();
  const blind = [
    ...new Set(
      deliveries
        .flatMap((entry) => delivered(entry))
        .filter((source) => source.sync === null)
        .map((source) => source.vendor)
    ),
  ];

  return (
    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
      <Eyebrow as="span">{t("columns", "delivery")}</Eyebrow>
      <SegmentedControl
        label={t("columns", "delivery")}
        value={value}
        onChange={onChange}
        segments={OPTIONS.map((option) => ({
          value: option.id,
          label: t("action", option.label),
        }))}
      />
      {value === "trouble" && blind.length > 0 && (
        <span className="text-caption text-fg-fnt">
          {t("empty", "blindReconcilers", {
            n: blind.length,
            vendors: blind.join(` ${t("empty", "listAnd")} `),
          })}
        </span>
      )}
    </div>
  );
}
