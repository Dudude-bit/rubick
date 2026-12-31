import type { T } from "@/i18n/useT";
import type { ScalerHpaSummary } from "../registry";

export function hpaReading(
  query: { data?: ScalerHpaSummary | null; error?: unknown },
  t: T,
  hpaName: string | null = null
) {
  const prefix = hpaName ? ` · HPA ${hpaName}` : "";
  if (query.error) return `${prefix} · ${t("nav", "notLookedAt")}`;
  if (!query.data) return prefix;
  return `${prefix}${query.data.metrics
    .map(
      (metric) =>
        ` · ${metric.name}: ${metric.current ?? t("share", "notWrittenYet")}/${metric.target ?? t("share", "notWrittenYet")}`
    )
    .join("")}`;
}
