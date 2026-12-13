import { useMemo, useState } from "react";

import { ChangesTimeline } from "./ChangesTimeline";
import { ReadAgain } from "@/components/ui/read-again";
import { RefusedWords } from "./RefusedWords";
import { ShowFilter } from "./ShowFilter";
import { Reading, SegmentedControl } from "@/components/ui/states";
import { Button } from "@/components/ui/button";
import { ConnectClusterEmptyState } from "@/components/ui/connect-cluster-empty-state";
import { Section, SectionBody, SectionHeader } from "@/components/ui/section";
import { ShareScreenAction } from "@/components/share/ShareAction";
import { useShareSection } from "@/components/share/screen-share";
import {
  changesScreenSection,
  journalKindsWords,
  keepingWords,
  watchedSection,
  watchDownWords,
} from "./changes-share";
import {
  changesKnownFrom,
  earlierRowsWords,
  merged,
  metaWords,
  newestFirst,
  quietSince,
  refusedWhere,
  spansCovering,
  spansWatching,
  timelineOf,
  unwatchedWords,
  watchedSince,
  watchedStretches,
  windowEnd,
  type ObservedSpan,
} from "@/lib/changes";
import { Eye, History, Lock, RefreshCw } from "lucide-react";
import type { Show } from "@/generated/types";
import { formatTimeUnit, formatWhen } from "@/lib/utils";
import { errorToShow } from "@/lib/error-utils";
import { useNow } from "@/hooks/useNow";
import { useNamespaceScope } from "@/hooks/useNamespaceScope";
import {
  useTimeline,
  useTimelineHold,
  useWatchAgain,
} from "@/hooks/useTimeline";
import { useClusterStore } from "@/stores/clusterStore";
import { useT } from "@/i18n/useT";

const WINDOWS = {
  "24h": 24 * 60 * 60_000,
  "7d": 7 * 24 * 60 * 60_000,
} as const;
type Range = keyof typeof WINDOWS;

const NO_SPANS: ObservedSpan[] = [];
const NO_KINDS: string[] = [];
const EVENTS = ["Event"];

const moment = (ms: number) => formatWhen(ms, "moment");

/** What this app saw happen across the cluster, and when it was not looking. */
export function Changes() {
  const t = useT();
  const { isConnected } = useClusterStore();
  const scope = useNamespaceScope();
  const [range, setRange] = useState<Range>("24h");
  const [show, setShow] = useState<Show>("all");
  const now = useNow();
  useTimelineHold(isConnected);
  const again = useWatchAgain();
  const read = useTimeline({
    scope: scope.scope,
    windowMs: WINDOWS[range],
    show,
    enabled: isConnected,
  });

  const ours = read.spans?.followed ?? NO_SPANS;
  const meta = read.spans?.meta ?? NO_SPANS;
  // Under warnings only the rows are the cluster's events: a stretch their
  // watch was refused is not one that had none.
  const events = show === "warnings" ? EVENTS : NO_KINDS;
  const covering = useMemo(
    () => spansCovering(ours, { kinds: events, namespaces: scope.scope }),
    [ours, events, scope.scope]
  );
  const end = windowEnd(ours, now);
  const knownFrom = changesKnownFrom(read);
  const items = useMemo(() => {
    const from = now - WINDOWS[range];
    const timeline = timelineOf({
      revisions: [],
      deliveries: [],
      helm: [],
      journal: read.rows,
      vouched: read.vouched,
      spans: covering,
      watching: spansWatching(ours, events),
      scope: scope.scope,
      window: { from, to: end },
      show,
      letGo: read.letGo,
      readFrom: read.readFrom,
    }).filter((item) => item.at !== null && item.at >= from);
    if (show === "warnings") return timeline;
    const stretches = watchedStretches(
      covering,
      timeline,
      Math.max(from, read.readFrom ?? from),
      end,
      scope.scope,
      knownFrom
    );
    return merged(timeline, stretches.sort(newestFirst));
  }, [
    read.rows,
    read.vouched,
    read.letGo,
    read.readFrom,
    ours,
    covering,
    events,
    now,
    end,
    range,
    scope.scope,
    show,
    knownFrom,
  ]);
  const running = ours.find((span) => span.to === null);
  // Under warnings only, a running span refused the Event watch is not
  // watching what the page shows: it names the refusal and nothing more.
  const open =
    show === "warnings" ? covering.find((span) => span.to === null) : running;
  // From the start of the unbroken watch, not of the span: a scope change
  // retires one span and opens the next at the same moment.
  const watching = open && {
    ...open,
    from: watchedSince(covering, end) ?? open.from,
  };
  const quiet = quietSince(watching, items, knownFrom, show);
  const refused = running && unwatchedWords(running, t);
  const earlier =
    watching && earlierRowsWords(ours, items, watching.from, t, moment);
  const keeping = keepingWords(read, t);
  const named = metaWords(meta, t, moment);
  const windowWords =
    range === "24h" ? formatTimeUnit(24, "hour") : formatTimeUnit(7, "day");

  // A read that failed or has not answered says nothing of watching, and
  // holds no rows to call the window empty by.
  const unread = read.error
    ? t("changes", "readFailed", { reason: errorToShow(read.error) })
    : read.read
      ? null
      : t("share", "stillReading");

  useShareSection("changes", () => [
    changesScreenSection(items, t, windowWords, show, unread),
    watchedSection(watching, ours, items, t, show, read, running),
  ]);

  if (!isConnected) {
    return <ConnectClusterEmptyState resourceLabel={t("nav", "changes")} />;
  }

  return (
    <div className="flex h-full min-h-0 flex-col gap-2">
      <SectionHeader
        title={t("changes", "title")}
        count={
          watching || read.read ? (
            <>
              {watching
                ? t("changes", "watchingNow", {
                    since: moment(watching.from),
                  })
                : t("changes", "notWatchingNow")}
              {!running && read.down && (
                <span className="ml-2 wrap-anywhere text-warn">
                  {watchDownWords(read.down, t, (at) =>
                    formatWhen(at, "clock")
                  )}
                </span>
              )}
              {refused && running && (
                <span
                  className="ml-2 inline-flex items-center gap-1 text-warn"
                  title={[...refusedWhere(running)]
                    .filter(([, where]) => where.length > 0)
                    .map(([kind, where]) => `${kind}: ${where.join(", ")}`)
                    .join("\n")}
                >
                  <Lock className="h-3 w-3" aria-hidden="true" />
                  <RefusedWords span={running} />
                </span>
              )}
            </>
          ) : undefined
        }
        description={
          earlier && (
            <span className="inline-flex items-center gap-1">
              <History className="h-3 w-3 flex-none" aria-hidden="true" />
              {earlier}
            </span>
          )
        }
        actions={
          <>
            {read.read && !running && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => again.mutate()}
                disabled={again.isPending}
              >
                <RefreshCw className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
                {t("changes", "watchAgain")}
              </Button>
            )}
            <ShowFilter show={show} onShow={setShow} watching={running} />
            <SegmentedControl
              label={t("changes", "range")}
              value={range}
              onChange={setRange}
              mono
              segments={(Object.keys(WINDOWS) as Range[]).map((candidate) => ({
                value: candidate,
                label:
                  candidate === "24h"
                    ? formatTimeUnit(24, "hour")
                    : formatTimeUnit(7, "day"),
              }))}
            />
            <ShareScreenAction
              screen={{ title: t("changes", "title"), scope: scope.scope }}
            />
          </>
        }
      />
      <Section className="min-h-0 flex-1">
        <SectionBody className="flex min-h-0 flex-1 flex-col">
          {keeping.map((line) => (
            <p
              key={line}
              className="px-1.5 py-1 text-xs text-warn"
              data-testid="changes-keeping"
            >
              {line}
            </p>
          ))}
          {read.olderError && (
            <ReadAgain
              error={read.olderError}
              onRetry={read.loadOlder}
              className="self-start"
            />
          )}
          {quiet !== null && (
            <p
              className="flex items-center gap-1.5 px-1.5 pb-1 text-xs text-fg-mut"
              data-testid="changes-quiet"
            >
              <Eye
                className="h-3.5 w-3.5 flex-none text-fg-fnt"
                aria-hidden="true"
              />
              {t("changes", "nothingRecordedSince", {
                since: moment(quiet),
                kinds: journalKindsWords(t, watching),
              })}
            </p>
          )}
          {read.isPending ? (
            <Reading className="px-1.5 py-1">
              {t("changes", "readingKept")}
            </Reading>
          ) : (
            read.read &&
            (items.length > 0 || (quiet === null && !read.error)) && (
              <ChangesTimeline
                items={items}
                showObject
                fill
                onEnd={
                  read.readFrom === null || read.olderError
                    ? undefined
                    : read.loadOlder
                }
                empty={
                  show === "warnings"
                    ? t("changes", "noWarningsInWindow")
                    : undefined
                }
              />
            )
          )}
          <p className="px-1.5 pt-2 text-caption text-fg-fnt">
            {t("changes", "clusterExplained")} {named.said}
            {named.open && unwatchedWords(named.open, t) && (
              <>
                {" · "}
                <RefusedWords span={named.open} />
              </>
            )}
          </p>
        </SectionBody>
      </Section>
    </div>
  );
}
