import { AlertCircle, CheckCircle2, CircleHelp, RefreshCw } from "lucide-react";

import type { ContextInfo } from "@/generated/types";
import { useClusterHealth } from "@/hooks/useClusterHealth";
import { useNowEvery } from "@/hooks/useNow";
import { clusterHealthView, clusterHealthWords } from "@/lib/cluster-health";
import { errorToShow } from "@/lib/error-utils";
import { useT } from "@/i18n/useT";
import { cn, formatSince } from "@/lib/utils";
import { useClusterStore } from "@/stores/clusterStore";

const TONE = {
  ok: { text: "text-ok", Icon: CheckCircle2 },
  attention: { text: "text-warn", Icon: AlertCircle },
  unknown: { text: "text-fg-fnt", Icon: CircleHelp },
  failed: { text: "text-err", Icon: AlertCircle },
} as const;

export function ClusterHealthPanel({
  contexts,
  onSelect,
}: {
  contexts: ContextInfo[];
  onSelect: (context: string) => void;
}) {
  const t = useT();
  const names = contexts.map((context) => context.name);
  const health = useClusterHealth(names);
  const now = useNowEvery(1_000);
  const live = useClusterStore((state) => state.live);
  const byContext = new Map(
    health.data.map((summary) => [summary.context, summary])
  );

  return (
    <section aria-label={t("cluster", "healthAllClusters")}>
      <h2 className="text-title font-semibold tracking-tight text-fg">
        {t("cluster", "healthAllClusters")}
      </h2>
      <p className="mt-1 text-xs text-fg-mut">
        {t("cluster", "healthAllClustersHint")}
      </p>
      <div className="mt-3 flex flex-col gap-1.5">
        {contexts.map((context) => (
          <ClusterHealthRow
            key={context.name}
            context={context}
            summary={byContext.get(context.name)}
            onSelect={onSelect}
            onRetry={health.refetch}
            now={now}
            connected={live.includes(context.name)}
            error={health.error}
            pending={health.isPending}
            t={t}
          />
        ))}
      </div>
    </section>
  );
}

function ClusterHealthRow({
  context,
  summary,
  onSelect,
  onRetry,
  now,
  connected,
  error,
  pending,
  t,
}: {
  context: ContextInfo;
  summary: ReturnType<typeof useClusterHealth>["data"][number] | undefined;
  onSelect: (context: string) => void;
  onRetry: () => void;
  now: number;
  connected: boolean;
  error: Error | null;
  pending: boolean;
  t: ReturnType<typeof useT>;
}) {
  const failed = error !== null;
  const errorReason = error ? errorToShow(error) : null;
  const tone = failed
    ? { tone: "failed" as const, reason: errorReason }
    : summary
      ? clusterHealthView(summary)
      : { tone: "unknown" as const, reason: null };
  const attentionReason = summary?.attention[0]?.reason;
  const reason = failed
    ? errorReason
    : [attentionReason, summary?.reason].filter(Boolean).join(" · ") || null;
  const words = failed
    ? { status: t("cluster", "healthFailed"), reason }
    : pending && !summary
      ? { status: t("cluster", "healthReading"), reason: null }
      : summary
        ? clusterHealthWords(summary, t)
        : { status: t("cluster", "healthUnread"), reason: null };
  const Icon = TONE[tone.tone].Icon;
  const needsRetry =
    failed || summary?.status === "failed" || summary?.status === "unread";

  return (
    <div className="flex items-center gap-2 rounded border border-hair px-2.5 py-2">
      <button
        type="button"
        data-cluster-health-row
        onClick={() => onSelect(context.name)}
        className="flex min-w-0 flex-1 items-start gap-2 text-left focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-info"
      >
        <Icon
          className={cn("mt-0.5 h-3.5 w-3.5 flex-none", TONE[tone.tone].text)}
          aria-hidden="true"
        />
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium text-fg">
            {context.name}
          </span>
          <span className="block truncate text-caption text-fg-fnt">
            {connected
              ? t("cluster", "healthConnected")
              : t("cluster", "healthNotConnected")}
          </span>
          <span className="mt-0.5 block truncate text-caption text-fg-mut">
            {words.status}
            {reason ? ` · ${reason}` : ""}
          </span>
        </span>
        <span className="flex-none text-caption text-fg-fnt">
          {summary?.lastRead
            ? `${t("cluster", "healthLastRead")} ${formatSince(
                Date.parse(summary.lastRead),
                now
              )}`
            : failed
              ? t("cluster", "healthReadFailed")
              : t("cluster", "healthNeverRead")}
        </span>
      </button>
      {needsRetry && (
        <button
          type="button"
          aria-label={t("cluster", "healthRetry", { context: context.name })}
          title={t("cluster", "healthRetry", { context: context.name })}
          onClick={onRetry}
          className="flex h-7 w-7 flex-none items-center justify-center rounded text-fg-fnt hover:bg-hover hover:text-fg focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-info"
        >
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
