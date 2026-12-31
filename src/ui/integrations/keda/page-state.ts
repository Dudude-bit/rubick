import type { T } from "@/i18n/useT";
import type { ScalerHpaSummary } from "../registry";

export function hpaReading(
  query: { data?: ScalerHpaSummary | null; error?: unknown },
  t: T
) {
  if (query.error) return ` · ${t("nav", "notLookedAt")}`;
  if (!query.data) return "";
  return query.data.metrics
    .map(
      (metric) =>
        ` · ${metric.name}: ${metric.current ?? t("share", "notWrittenYet")}/${metric.target ?? t("share", "notWrittenYet")}`
    )
    .join("");
}
