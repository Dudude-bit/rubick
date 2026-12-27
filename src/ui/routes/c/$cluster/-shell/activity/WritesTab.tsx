import { useState } from "react";
import { ChevronRight, CircleX, Hourglass, History, Lock } from "lucide-react";

import { useNow } from "@/hooks/useNow";
import { useShownPath } from "@/lib/hide-paths";
import { withoutCredentials } from "@/lib/redact";
import { useT } from "@/i18n/useT";
import { cn, formatSince } from "@/lib/utils";
import { useClusterStore } from "@/stores/clusterStore";
import {
  useWriteLog,
  writesFor,
  type WriteOutcome,
  type WriteRecord,
} from "@/stores/writeLogStore";
import { ACTIVITY_ROW, ActivityAction, ActivityEmpty } from "./primitives";

const OUTCOME = {
  refused: { icon: Lock, tone: "text-err" },
  failed: { icon: CircleX, tone: "text-err" },
  unanswered: { icon: Hourglass, tone: "text-warn" },
} as const satisfies Record<WriteOutcome, unknown>;

/** The writes of this cluster that did not go through, in the words their dialog used. */
export function WritesTab() {
  const t = useT();
  const context = useClusterStore((s) => s.currentContext);
  const records = useWriteLog((s) => s.records);
  const pending = useWriteLog((s) => s.pending);
  const previous = useWriteLog((s) => s.previous);
  const clearPrevious = useWriteLog((s) => s.clearPrevious);
  const [expanded, setExpanded] = useState(false);
  const clear = useWriteLog((s) => s.clear);
  const now = useNow();
  const rows = writesFor(context, records, pending);

  if (rows.length === 0 && previous.length === 0) {
    return (
      <ActivityEmpty
        icon={History}
        title={t("activity", "writesEmpty")}
        hint={t("activity", "writesEmptyHint")}
      />
    );
  }

  return (
    <div>
      {rows.length > 0 && (
        <div className="flex justify-end border-b border-hair px-2 py-1">
          <ActivityAction onClick={() => clear(context)}>
            {t("activity", "clearWrites")}
          </ActivityAction>
        </div>
      )}
      {rows.map((record) => (
        <Row
          key={record.id}
          record={record}
          now={now}
          ownership={pending.includes(record) ? "unconfirmed" : "current"}
        />
      ))}
      {previous.length > 0 && (
        <section>
          <div className="flex flex-wrap items-center justify-between gap-1 border-b border-hair px-2 py-1">
            <ActivityAction
              aria-expanded={expanded}
              onClick={() => setExpanded(!expanded)}
            >
              <ChevronRight
                className={cn(
                  "size-3 motion-safe:transition-transform",
                  expanded && "rotate-90"
                )}
                aria-hidden
              />
              {t("activity", "previousConnections")}
              <span className="font-mono tabular-nums">{previous.length}</span>
            </ActivityAction>
            {expanded && (
              <ActivityAction
                onClick={() => {
                  clearPrevious();
                  setExpanded(false);
                }}
              >
                {t("activity", "clearPreviousWrites")}
              </ActivityAction>
            )}
          </div>
          {expanded &&
            previous.map((record) => (
              <Row
                key={record.id}
                record={record}
                now={now}
                ownership="previous"
              />
            ))}
        </section>
      )}
    </div>
  );
}

function Row({
  record,
  now,
  ownership,
}: {
  record: WriteRecord;
  now: number;
  ownership: "current" | "previous" | "unconfirmed";
}) {
  const t = useT();
  const show = useShownPath();
  const retry = useWriteLog((s) => s.retries.get(record));
  const said = useShownPath(record.outcome === "refused")(record.said);
  const { icon: Icon, tone } = OUTCOME[record.outcome];
  const words =
    record.outcome === "unanswered"
      ? t(
          "action",
          record.document ? "checkOriginalWrite" : "writeUnansweredDetail",
          { said }
        )
      : `${t("action", record.outcome === "refused" ? "writeRefusedLead" : "writeFailedLead")} ${said}`;
  return (
    <div
      className={cn(ACTIVITY_ROW, "items-start")}
      data-outcome={record.outcome}
    >
      <Icon
        aria-hidden="true"
        className={cn("mt-0.5 h-3.5 w-3.5 flex-none", tone)}
      />
      <span className="min-w-0 flex-1">
        {ownership !== "current" && (
          <span className="block break-words text-caption text-warn">
            {ownership === "unconfirmed"
              ? t("activity", "clusterUnconfirmed")
              : t("action", "previousClusterWrite", {
                  title: show(
                    withoutCredentials(record.context ?? record.title)
                  ),
                })}
          </span>
        )}
        <span className="block break-words">
          {show(record.title)}
          {record.document && ` · ${record.document}`}
        </span>
        <span className="block select-text break-words font-mono text-caption text-fg-mut">
          {words}
        </span>
        <span className="block text-caption text-fg-fnt">
          {t("action", "agoSuffix", { age: formatSince(record.at, now) })}
        </span>
        {ownership === "unconfirmed" && retry && (
          <ActivityAction className="mt-1 text-info" onClick={retry}>
            {t("activity", "checkWriteConnection")}
          </ActivityAction>
        )}
      </span>
    </div>
  );
}
