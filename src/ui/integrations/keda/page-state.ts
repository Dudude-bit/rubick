import type { T } from "@/i18n/useT";
import { ERROR_CODES, errorCode } from "@/lib/error-utils";
import type { ScalerHpaSummary } from "../registry";

export function targetLabel(
  targetKind: string,
  targetName: string | null,
  notWrittenYet: string
) {
  if (targetKind === "Job" && targetName === null) return targetKind;
  return `${targetKind}/${targetName ?? notWrittenYet}`;
}

export function hpaReading(
  query: { data?: ScalerHpaSummary | null; error?: unknown },
  t: T,
  kind: string = "ScaledJob",
  hpaName: string | null = null,
  includeHpaName = true
) {
  if (kind !== "ScaledObject" && kind !== "ScaledJob" && hpaName === null) {
    hpaName = kind;
    kind = "ScaledJob";
  }
  const expected = kind === "ScaledObject";
  const prefix =
    includeHpaName || hpaName === null
      ? hpaName
        ? ` · HPA ${hpaName}`
        : expected
          ? ` · HPA ${t("share", "notWrittenYet")}`
          : ""
      : "";
  if (query.error)
    return `${prefix} · ${
      errorCode(query.error) === ERROR_CODES.NOT_FOUND
        ? t("share", "notWrittenYet")
        : t("nav", "notLookedAt")
    }`;
  if (!query.data) return prefix;
  return `${prefix}${query.data.metrics
    .map(
      (metric) =>
        ` · ${metric.name}${metric.container ? `/${metric.container}` : ""}: ${metric.current ?? t("share", "notWrittenYet")}/${metric.target ?? t("share", "notWrittenYet")}`
    )
    .join("")}`;
}
