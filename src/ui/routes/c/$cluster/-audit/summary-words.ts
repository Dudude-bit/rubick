import type { AuditPage, NotChecked } from "@/generated/types";
import type { T } from "@/i18n/useT";
import { windowWords } from "@/lib/efficiency";
import { formatWhen } from "@/lib/utils";
import { whyWords } from "./rules";
import { kindWords } from "./subjects";

/** "PodDisruptionBudget in shop: refused: …", or across the cluster. */
export function notCheckedWords(each: NotChecked, t: T): string {
  return each.namespace
    ? t("audit", "notCheckedIn", {
        kind: each.kind,
        namespace: each.namespace,
        why: whyWords(each.why, t),
      })
    : t("audit", "notCheckedAcross", {
        kind: each.kind,
        why: whyWords(each.why, t),
      });
}

export const anyChecked = (page: AuditPage) =>
  page.summary.checked.some((kind) => kind.objects > 0);

export function enforcementGap(page: AuditPage, t: T): string | null {
  const why = page.summary.enforcedUnread;
  return why ? t("audit", "enforcedUnread", { why: whyWords(why, t) }) : null;
}

/** "Deployment 120, StatefulSet 4, ConfigMap 380": what was judged, by kind. */
export function checkedWords(page: AuditPage, t: T): string {
  if (!anyChecked(page))
    return t("audit", page.summary.reading ? "checkingObjects" : "noneChecked");
  return t("audit", "checked", {
    list: page.summary.checked
      .map((kind) =>
        t("audit", "checkedKind", {
          kind: kindWords(kind.kind, t, true),
          n: kind.objects,
        })
      )
      .join(", "),
  });
}

/** Whether anything in the scope went unread, so "nothing found" is not the whole answer. */
export const anythingUnread = (page: AuditPage) =>
  page.summary.notChecked.length > 0 ||
  page.summary.late.length > 0 ||
  page.summary.enforcedUnread !== null ||
  page.summary.reading > 0 ||
  page.summary.unattributed > 0 ||
  page.summary.upgrade.read === null ||
  (page.summary.usage !== null && page.summary.usage.says !== "read") ||
  page.summary.rules.some((rule) => rule.unchecked > 0);

/** Where requests against use stand, or `null` where the page did not weigh them. */
export function usageWords(page: AuditPage, t: T): string | null {
  const usage = page.summary.usage;
  if (usage === null) return null;
  switch (usage.says) {
    case "noSupplier":
      return t("audit", "usageNoSupplier");
    case "reading":
      return t("audit", "usageReading");
    case "failed":
      return t("audit", "usageFailed", { said: usage.said });
    case "read":
      return t("audit", "usageRead", { window: windowWords(usage.window, t) });
  }
}

/** When the upgrade rules last read, against which Kubernetes, or that they still are. */
export function upgradeWords(page: AuditPage, t: T): string {
  const { read, server } = page.summary.upgrade;
  if (read === null) return t("audit", "upgradeReading");
  const time = formatWhen(read, "moment");
  return server === null
    ? t("audit", "upgradeReadUnversioned", { time })
    : t("audit", "upgradeRead", { time, server });
}
