/**
 * Quantity rendering for table cells.
 *
 * A Kubernetes table is a wall of numbers that all look alike. Two devices
 * pull the important part forward: the unit suffix drops to 85% and to the
 * faintest foreground so the digits hold the eye, and a 56x5 bar sits after
 * the number when a limit is known, so "is this close to the edge" is
 * answered without reading a percentage.
 */
import { useContext } from "react";
import { TriangleAlert } from "lucide-react";

import { cn } from "@/lib/utils";
import {
  formatUsage,
  splitUnit,
  usageRole,
  type UsageRole,
} from "@/lib/metric-format";
import { useT } from "@/i18n/useT";
import {
  ABSENCE_SHORT,
  MetricsLoadingContext,
  useMetricsAbsence,
} from "@/lib/metrics-absence";

const BAR_ROLE: Record<UsageRole, string> = {
  ok: "bg-ok",
  warn: "bg-warn",
  err: "bg-err",
};

export interface UnitValueProps {
  /** An already-formatted quantity, e.g. "999m" or "1.81Gi". */
  value: string;
  className?: string;
}

/** A quantity with its unit suffix dimmed and shrunk. */
export function UnitValue({ value, className }: UnitValueProps) {
  const { value: head, unit } = splitUnit(value);
  return (
    <span className={cn("font-mono tabular-nums", className)}>
      {head}
      {unit && <span className="text-[0.85em] text-fg-fnt">{unit}</span>}
    </span>
  );
}

interface UsageBarProps {
  /** used / limit. Values above 1 are clamped for width, not for colour. */
  ratio: number;
  className?: string;
}

/** The inline fraction-of-limit bar that follows a metric. */
function UsageBar({ ratio, className }: UsageBarProps) {
  const width = Math.min(100, Math.max(0, ratio * 100));
  return (
    <span
      aria-hidden="true"
      className={cn(
        "ml-2 inline-block h-[5px] w-14 overflow-hidden rounded-[3px] bg-sel align-middle",
        className
      )}
    >
      <span
        className={cn("block h-full rounded-[3px]", BAR_ROLE[usageRole(ratio)])}
        style={{ width: `${width}%` }}
      />
    </span>
  );
}

/**
 * A shared failure is explained at the column header. Keep the warning
 * glyph for an individual sample that needs attention.
 */
export function UnreadMetric({
  className,
  reason: given,
}: {
  className?: string;
  reason?: string;
}) {
  const t = useT();
  const absence = useMetricsAbsence();
  const loading = useContext(MetricsLoadingContext);
  if (loading && !given && !absence) {
    return (
      <span
        role="img"
        aria-label={t("action", "readingEllipsis")}
        className={cn(
          "inline-block h-2.5 w-8 max-w-full rounded bg-hover align-middle motion-safe:animate-pulse",
          className
        )}
      />
    );
  }
  const reason =
    given ??
    t(
      "cluster",
      absence === null ? "metricNoSampleYet" : ABSENCE_SHORT[absence]
    );
  return (
    <span
      role="img"
      aria-label={reason}
      title={reason}
      className={cn(
        "inline-flex items-center align-middle text-fg-fnt",
        className
      )}
    >
      {absence && !given ? (
        <span aria-hidden className="font-mono text-caption">
          ···
        </span>
      ) : (
        <TriangleAlert className="h-3.5 w-3.5" aria-hidden="true" />
      )}
    </span>
  );
}

/** What a metric cell says of an object nothing of which runs: the whole words where the cell has room, their first word where it has not. */
export function NothingRunning({ className }: { className?: string }) {
  const t = useT();
  return (
    <span
      className={cn("@container block min-w-0 text-fg-fnt", className)}
      title={t("empty", "nothingRunning")}
    >
      <span className="@max-[105px]:hidden">
        {t("empty", "nothingRunning")}
      </span>
      <span className="hidden @max-[105px]:inline">
        {t("empty", "nothingRunningShort")}
      </span>
    </span>
  );
}

export interface MetricValueProps {
  /** Millicores for `cpu`, bytes for `memory`. */
  used: number | null | undefined;
  /** The limit, in the same unit as `used`. Drives the bar. */
  limit?: number | null | undefined;
  /** Shown in the title when there is no limit; never drives the bar. */
  request?: number | null | undefined;
  type: "cpu" | "memory";
  /** What `limit` is: a node's figure is its capacity, never a limit. */
  of?: "limit" | "capacity";
  className?: string;
}

/**
 * A metric cell: the number with a dimmed unit, plus a bar when a limit
 * exists. Without a limit there is no denominator worth drawing — a bar
 * against the request would imply a ceiling the pod does not have.
 */
export function MetricValue({
  used,
  limit,
  request,
  type,
  of = "limit",
  className,
}: MetricValueProps) {
  const t = useT();
  const usedNum = typeof used === "number" ? used : null;
  if (usedNum === null) return <UnreadMetric />;

  const limitNum = typeof limit === "number" && limit > 0 ? limit : null;
  const requestNum =
    typeof request === "number" && request > 0 ? request : null;
  const ratio = limitNum !== null ? usedNum / limitNum : null;

  const display = formatUsage(usedNum, type);
  const title =
    ratio !== null
      ? t("empty", of === "capacity" ? "metricOfCapacity" : "metricOfLimit", {
          used: display,
          limit: formatUsage(limitNum!, type),
          percent: Math.round(ratio * 100),
        })
      : requestNum !== null
        ? t("empty", "metricRequestedNoLimit", {
            used: display,
            requested: formatUsage(requestNum, type),
          })
        : t("empty", of === "capacity" ? "metricNoCapacity" : "metricNoLimit", {
            used: display,
          });

  return (
    <span
      className={cn("inline-flex items-center whitespace-nowrap", className)}
      title={title}
    >
      <UnitValue value={display} />
      {ratio !== null && <UsageBar ratio={ratio} />}
    </span>
  );
}
