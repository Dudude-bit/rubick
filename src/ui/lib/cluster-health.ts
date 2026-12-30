import type { ClusterHealthSummary } from "@/generated/types";
import type { T } from "@/i18n/useT";

export type ClusterHealthTone = "ok" | "attention" | "unknown" | "failed";

export function clusterHealthView(summary: ClusterHealthSummary): {
  tone: ClusterHealthTone;
  reason: string | null;
} {
  switch (summary.status) {
    case "healthy":
      return { tone: "ok", reason: null };
    case "attention":
      return { tone: "attention", reason: summary.reason };
    case "unread":
      return { tone: "unknown", reason: summary.reason };
    case "failed":
      return { tone: "failed", reason: summary.reason };
  }
}

export function clusterHealthWords(
  summary: ClusterHealthSummary,
  t: T
): { status: string; reason: string | null } {
  const reason = clusterHealthView(summary).reason;
  const status = t(
    "cluster",
    summary.status === "healthy"
      ? "healthHealthy"
      : summary.status === "attention"
        ? "healthAttention"
        : summary.status === "unread"
          ? "healthUnread"
          : "healthFailed"
  );
  return { status, reason };
}
