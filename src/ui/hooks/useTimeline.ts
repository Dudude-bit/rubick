import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  hashKey,
  skipToken,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
  type QueryKey,
} from "@tanstack/react-query";

import type {
  Identity,
  Keeping,
  LetGoes,
  SeqStretch,
  Show,
  SpanSets,
  TimelineSubject,
  TimelinePage,
  TimelineRow,
} from "@/generated/types";
import { commands } from "@/lib/commands";
import { useLiveQuery } from "@/hooks/useLiveQuery";
import { listenEvent } from "@/lib/events";
import { errorToShow } from "@/lib/error-utils";
import { toastError } from "@/lib/toast-error";
import { useT } from "@/i18n/useT";
import { queryKeys } from "@/lib/query-keys";
import { shareStructure } from "@/lib/watched-rows";
import { nameIsAnotherCluster } from "@/lib/kept-by-name";
import { builtInGroupOf } from "@/lib/links";
import { useNamespaceScope } from "@/hooks/useNamespaceScope";
import { useClusterStore } from "@/stores/clusterStore";

/** The key the 5.0 journal kept itself under in the window's own storage. */
const OLD_JOURNAL = "change-journal";

/** The 5.0 journal is not read any more: its rows go, once, on start. */
export function forgetOldJournal(): void {
  try {
    globalThis.localStorage?.removeItem(OLD_JOURNAL);
  } catch {
    // A refused store holds nothing to forget.
  }
}

export interface TimelineAsk {
  /** One object's timeline, or the cluster's where absent. */
  subject?: TimelineSubject | null;
  /** The namespaces on screen, `[]` for all. */
  scope?: readonly string[];
  windowMs: number;
  show: Show;
  enabled?: boolean;
}

/** What a surface draws from: the rows read so far, newest first, and what is not known about the rest. */
export interface TimelineRead {
  /** Whether anything was read at all: no rows before it is not "none". */
  read: boolean;
  /** A clear or a different cluster starts a new numbering. */
  epoch: number | undefined;
  revoked: boolean;
  /** A half-minute display clock can lag the actual lower bound of a read. */
  windowFrom: number | undefined;
  rows: readonly TimelineRow[];
  spans: SpanSets | undefined;
  down?: TimelinePage["down"];
  letGo: LetGoes | undefined;
  keeping: Keeping | undefined;
  /** Whether this name was checked through the connection held now. */
  identity: Identity | undefined;
  /** The rows a connection read to be this cluster recorded; see `placedBy`. */
  vouched: readonly SeqStretch[] | undefined;
  /** Moves each time `identity` or `vouched` does: the higher is the later word. */
  attribution: number | undefined;
  unreadable: number;
  /** Where the rows read end while older ones remain unread; `null` when all are read. */
  readFrom: number | null;
  loadOlder: () => void;
  retry: () => void;
  olderError: Error | null;
  isPending: boolean;
  error: Error | null;
}

interface TimelineClock {
  epoch?: number;
  generation: symbol;
  reset?: "clear" | "cluster";
}

function clockFor(client: QueryClient, key: QueryKey) {
  return (
    client.getQueryData<TimelineClock>(key) ??
    client.setQueryData<TimelineClock>(key, { generation: Symbol() })!
  );
}

/** A file picker can outlive a tab switch that evicts the timeline's cache. */
export function listenTimelineReset(
  client: QueryClient,
  context: string,
  revoke: (reason: "clear" | "cluster" | "epoch") => void
) {
  const key = queryKeys.timelineEpoch(context);
  const hash = hashKey(key);
  const start = clockFor(client, key);
  let epoch = start.epoch;
  return client.getQueryCache().subscribe(({ query, type }) => {
    if (query.queryHash !== hash) return;
    if (type === "removed") return revoke("epoch");
    if (type !== "updated") return;
    const next = client.getQueryData<TimelineClock>(key);
    if (next?.generation !== start.generation)
      return revoke(next?.reset ?? "epoch");
    if (epoch !== undefined && next.epoch !== epoch) return revoke("epoch");
    epoch = next.epoch;
  });
}

/** Reset cancels the first page. Catch-ups and scrolls run outside that query. */
export function resetTimelines(client: QueryClient, context?: string) {
  for (const [key, state] of client.getQueriesData<TimelineClock>({
    queryKey: queryKeys.timelineEpoch(context),
  })) {
    client.setQueryData<TimelineClock>(key, {
      epoch: state?.epoch,
      generation: Symbol(),
      reset: context === undefined ? "clear" : "cluster",
    });
  }
  return client.resetQueries({ queryKey: queryKeys.timelines(context) });
}

type HeldPage = TimelinePage & {
  windowFrom: number;
  olderFailure?: { tail: number; error: Error };
};

/** A full refetch races scrolls and catch-ups. Guard placement at the common cache write. */
function shareTimeline(previous: unknown, next: unknown): unknown {
  const held = previous as HeldPage | undefined;
  const page = next as HeldPage;
  if (!held || page.epoch > held.epoch) return page;
  if (page.epoch < held.epoch || page.newest < held.newest) return held;
  if (page.attribution >= held.attribution) return shareStructure(held, page);
  const { rows, newest, more, olderFailure, windowFrom } = page;
  return shareStructure(held, {
    ...held,
    rows,
    newest,
    more,
    olderFailure,
    windowFrom,
  });
}

const NO_ROWS: readonly TimelineRow[] = [];

type Placed = Pick<TimelineRow, "at" | "seq">;

const newer = (a: Placed, b: Placed) => b.at - a.at || b.seq - a.seq;

/**
 * Rows recorded since the last read, laid into the ones held: a repeat of a
 * series leaves its old place. Both lists are newest first, so this costs the
 * held list once and sorts only what arrived; untouched rows keep their identity.
 * Below `tail`, the last row held while older ones remain unread, a row
 * arrived is left for the page that reads there: laid in, it would become the
 * tail, and the next page would start below rows nobody read.
 */
export function withNewer(
  held: readonly TimelineRow[],
  arrived: readonly TimelineRow[],
  tail: Placed | null = null
): TimelineRow[] {
  if (arrived.length === 0) return [...held];
  // A series held in a later version than one arriving late keeps it: two
  // readers of one key may have their answers laid in out of order.
  const heldSeq = new Map<string, number>();
  const wanted = new Set(arrived.map((row) => row.id));
  for (const row of held) if (wanted.has(row.id)) heldSeq.set(row.id, row.seq);
  const later = arrived.filter((row) => (heldSeq.get(row.id) ?? -1) < row.seq);
  const ids = new Set(later.map((row) => row.id));
  const fresh = later
    .filter((row) => tail === null || newer(row, tail) <= 0)
    .sort(newer);
  const out: TimelineRow[] = [];
  let i = 0;
  let j = 0;
  while (i < held.length || j < fresh.length) {
    if (i < held.length && ids.has(held[i].id)) {
      i += 1;
      continue;
    }
    if (
      j === fresh.length ||
      (i < held.length && newer(held[i], fresh[j]) <= 0)
    )
      out.push(held[i++]);
    else out.push(fresh[j++]);
  }
  return out;
}

/**
 * The one way a surface reads the timeline: the Changes page, an object's
 * Changes tab, a pinned service's card and Share all ask here. The first
 * page is read once; after it only what was recorded since, when the
 * backend says something was, and older pages when the reader scrolls to them.
 */
export function useTimeline(ask: TimelineAsk): TimelineRead {
  const context = useClusterStore((s) => s.currentContext);
  const client = useQueryClient();
  const scope = ask.scope ?? NO_SCOPE;
  // By its fields: a page that builds the subject inline asks the same question.
  const kind = ask.subject?.kind;
  // A page that names no group is a built-in kind's: a namesake in another
  // group is not this object, and its rows are not its history.
  const group =
    ask.subject?.group ?? (kind === undefined ? null : builtInGroupOf(kind));
  const namespace = ask.subject?.namespace ?? null;
  const name = ask.subject?.name ?? "";
  const subject = useMemo<TimelineSubject | null>(
    () => (kind === undefined ? null : { kind, group, namespace, name }),
    [kind, group, namespace, name]
  );
  const key = useMemo(
    () => queryKeys.timeline(context, subject, scope, ask.windowMs, ask.show),
    [context, subject, scope, ask.windowMs, ask.show]
  );
  const epochKey = useMemo(() => queryKeys.timelineEpoch(context), [context]);
  const clock = useQuery<TimelineClock>({
    queryKey: epochKey,
    queryFn: skipToken,
    gcTime: Number.POSITIVE_INFINITY,
  }).data;
  const epoch = clock?.epoch;
  const generation = clock?.generation;
  const currentClock = useCallback(
    () => client.getQueryData<TimelineClock>(epochKey),
    [client, epochKey]
  );
  const readPage = useCallback(
    async (
      over: Partial<Parameters<typeof commands.timelineRead>[0]>
    ): Promise<HeldPage> => {
      const start = clockFor(client, epochKey);
      const from = Date.now() - ask.windowMs;
      const page = await commands.timelineRead({
        context: context ?? "",
        subject,
        scope: scope.length > 0 ? [...scope] : null,
        from,
        show: ask.show,
        after: null,
        before: null,
        ...over,
      });
      // Keep the proof even if the replacement first page never answers.
      const current = currentClock();
      if (
        current?.generation === start.generation &&
        page.epoch > (current.epoch ?? -1)
      ) {
        client.setQueryData<TimelineClock>(epochKey, {
          ...current,
          epoch: page.epoch,
        });
      }
      return { ...page, windowFrom: from };
    },
    [
      client,
      epochKey,
      currentClock,
      context,
      subject,
      scope,
      ask.windowMs,
      ask.show,
    ]
  );
  const enabled = (ask.enabled ?? true) && context !== null;
  const query = useQuery<HeldPage>({
    queryKey: key,
    queryFn: () => readPage({}),
    structuralSharing: shareTimeline,
    enabled,
    staleTime: Number.POSITIVE_INFINITY,
  });

  const hasData = query.data !== undefined;
  const revokedAt =
    query.data && epoch !== undefined && query.data.epoch < epoch
      ? epoch
      : undefined;
  const data = revokedAt === undefined ? query.data : undefined;
  // A catch-up that failed leaves the rows held as of the last that did:
  // said, so nothing calls the stretch since quiet.
  const [behind, setBehind] = useState<{
    key: typeof key;
    generation: symbol | undefined;
    error: Error;
  } | null>(null);
  const catchUpRef = useRef<(() => Promise<void>) | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let reading = false;
    let again = false;
    // An answer to a question this surface no longer asks says nothing of
    // the one it asks now: neither its failure nor its success is written.
    let active = true;
    const current = () => active && currentClock()?.generation === generation;
    const catchUp = async () => {
      if (!current()) return;
      if (reading) {
        again = true;
        return;
      }
      reading = true;
      try {
        if (revokedAt !== undefined) {
          await client.invalidateQueries(
            { queryKey: key, exact: true },
            { cancelRefetch: false }
          );
          return;
        }
        const held = client.getQueryData<TimelinePage>(key);
        if (!held) {
          await startOver(client, key);
          return;
        }
        const page = await readPage({ after: held.newest });
        if (!current()) return;
        setBehind(null);
        // The rows started over, for another cluster under the name or a
        // clear: what is held is not this timeline's any more.
        if (page.epoch !== held.epoch) {
          await startOver(client, key, page.epoch);
          return;
        }
        if (page.more) {
          if (client.getQueryData<TimelinePage>(key)?.epoch === page.epoch)
            await client.invalidateQueries({ queryKey: key, exact: true });
          return;
        }
        // Rows that left the window go: kept, a page left open for days
        // held every row it was ever told of.
        const from = Date.now() - ask.windowMs;
        // Checked against what is held now, not when it was asked: a reset
        // meanwhile holds another cluster's rows, numbered from the start.
        client.setQueryData<HeldPage>(key, (now) =>
          now && now.epoch === page.epoch
            ? {
                ...page,
                windowFrom: from,
                rows: withNewer(
                  now.rows,
                  page.rows,
                  now.more ? (now.rows.at(-1) ?? null) : null
                ).filter((row) => row.at >= from),
                newest: Math.max(now.newest, page.newest),
                more: now.more,
                olderFailure: now.olderFailure,
              }
            : now
        );
      } catch (error) {
        // The next change asks again; until it answers, what is held is old.
        if (current())
          setBehind({
            key,
            generation,
            error:
              error instanceof Error ? error : new Error(errorToShow(error)),
          });
      } finally {
        reading = false;
        if (again) {
          again = false;
          void catchUp();
        }
      }
    };
    catchUpRef.current = catchUp;
    const off = listenEvent("timeline-changed", ({ payload }) => {
      if (payload.context === context) void catchUp();
    });
    // Rows held from before this surface listened, kept by the cache while
    // it was closed or read before a news it missed, are caught up once
    // the listener is in place.
    void off.then(() => {
      if (hasData) void catchUp();
    });
    return () => {
      active = false;
      catchUpRef.current = null;
      void off.then((unlisten) => unlisten());
    };
  }, [
    enabled,
    client,
    key,
    readPage,
    currentClock,
    generation,
    context,
    hasData,
    ask.windowMs,
    revokedAt,
  ]);

  const loadOlder = useCallback(() => {
    const current = () => currentClock()?.generation === generation;
    if (!current()) return;
    const held = client.getQueryData<TimelinePage>(key);
    const last = held?.rows.at(-1);
    if (!held?.more || !last) return;
    void readPage({ before: { at: last.at, seq: last.seq } })
      .then((page) => {
        if (!current()) return;
        if (page.epoch !== held.epoch) {
          void startOver(client, key, page.epoch);
          return;
        }
        client.setQueryData<HeldPage>(key, (now) => {
          if (
            !now ||
            now.epoch !== page.epoch ||
            now.rows.at(-1)?.seq !== last.seq
          )
            return now;
          // A series a catch-up moved up while this page was read is held
          // already, in its later place.
          const held = new Set(now.rows.map((row) => row.id));
          const older = page.rows.filter((row) => !held.has(row.id));
          return {
            ...(page.attribution > now.attribution ? page : now),
            windowFrom: Math.max(now.windowFrom ?? -Infinity, page.windowFrom),
            // Reading below the tail did not read any new rows at the top.
            newest: now.newest,
            rows: [...now.rows, ...older],
            more: page.more,
            olderFailure: undefined,
          };
        });
      })
      .catch((error) => {
        if (!current()) return;
        client.setQueryData<HeldPage>(key, (now) =>
          now?.more &&
          now.epoch === held.epoch &&
          now.rows.at(-1)?.seq === last.seq
            ? {
                ...now,
                olderFailure: {
                  tail: last.seq,
                  error:
                    error instanceof Error
                      ? error
                      : new Error(errorToShow(error)),
                },
              }
            : now
        );
      });
  }, [client, key, readPage, currentClock, generation]);

  const olderError =
    data?.olderFailure && data.olderFailure.tail === data.rows.at(-1)?.seq
      ? data.olderFailure.error
      : null;
  const headError = query.error ?? (behind?.key === key ? behind.error : null);
  const retry = async () => {
    if (behind?.key === key && !query.error) {
      await catchUpRef.current?.();
      return;
    }
    if (!headError) return loadOlder();
    const result = await query.refetch({ cancelRefetch: false });
    if (result.isSuccess)
      setBehind((latest) => (latest === behind ? null : latest));
  };
  return {
    read: data !== undefined,
    epoch: data?.epoch ?? epoch,
    revoked: revokedAt !== undefined,
    windowFrom: data?.windowFrom,
    rows: data?.rows ?? NO_ROWS,
    spans: data?.spans,
    down: data?.down,
    letGo: data?.letGo,
    keeping: data?.keeping,
    identity: data?.identity,
    vouched: data?.vouched,
    attribution: data?.attribution,
    unreadable: data?.unreadable ?? 0,
    readFrom: data?.more ? (data.rows.at(-1)?.at ?? null) : null,
    loadOlder,
    retry,
    olderError,
    isPending:
      enabled && (query.isPending || (revokedAt !== undefined && !query.error)),
    error:
      query.error ??
      (behind?.key === key && behind.generation === generation
        ? behind.error
        : null) ??
      olderError,
  };
}

const NO_SCOPE: readonly string[] = [];

/**
 * Rows held of a numbering older than `epoch`, the one an answer came
 * from, read again from the top. Ones of it or later are left: a reader
 * already read them since this answer was asked, and resetting them again
 * drops what it read. A cluster's numbering only ever moves up.
 */
function startOver(client: QueryClient, key: QueryKey, epoch?: number) {
  const state = client.getQueryState<TimelinePage>(key);
  const retry = state?.data
    ? epoch !== undefined && state.data.epoch < epoch
    : state?.status === "error" && state.fetchStatus === "idle";
  return retry
    ? client.resetQueries({ queryKey: key, exact: true })
    : Promise.resolve();
}

/**
 * While a timeline is on screen the backend keeps the ownership index
 * reading, and records what it reads by name only; said again at the steady
 * rate, which stops when the surface is out of sight.
 */
export function useTimelineHold(enabled = true): void {
  const context = useClusterStore((s) => s.currentContext);
  const scope = useNamespaceScope();
  useLiveQuery({
    refresh: "steady",
    queryKey: queryKeys.timelineHold(context),
    queryFn: () => commands.timelineHold(scope.wire),
    enabled: enabled && context !== null,
  });
}

// The backend can confirm a name change only once. The request can outlive
// its tab, and the context the backend identified can differ from this render.
async function follow(
  client: QueryClient,
  scope: string[] | null,
  retry: boolean
) {
  const answer = await commands.timelineFollow(scope, retry);
  if (answer.anotherCluster) {
    void resetTimelines(client, answer.anotherCluster);
    nameIsAnotherCluster(answer.anotherCluster);
  }
  return answer;
}

export function useTimelineFollow(): void {
  const client = useQueryClient();
  const context = useClusterStore((s) => s.currentContext);
  const connected = useClusterStore((s) => s.isConnected);
  const connection = useClusterStore((s) => s.connectionAttemptId);
  const key = useNamespaceScope().wire?.join(",") ?? null;
  useEffect(() => {
    if (!connected || !context) return;
    void follow(client, key === null ? null : key.split(","), false).catch(
      () => {}
    );
  }, [client, connected, connection, context, key]);
}

export function useWatchAgain() {
  const client = useQueryClient();
  const scope = useNamespaceScope();
  const t = useT();
  return useMutation({
    mutationFn: () => follow(client, scope.wire, true),
    onError: (error) => toastError(t("changes", "watchAgain"), error),
  });
}
