import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useState,
} from "react";
import {
  hashKey,
  keepPreviousData,
  skipToken,
  useQueryClient,
  type QueryKey,
} from "@tanstack/react-query";
import { useLiveQueries, useLiveQuery } from "@/hooks/useLiveQuery";
import { useWatchedList } from "@/hooks/useWatchedList";
import type { Keep, Kept } from "@/hooks/useResourceWatch";

import { ConnectClusterEmptyState } from "@/components/ui/connect-cluster-empty-state";
import { Section, SectionBody, SectionHeader } from "@/components/ui/section";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Search, SlidersHorizontal } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useTriggerTooltip } from "@/components/ui/use-trigger-tooltip";

import { Skeleton } from "@/components/ui/skeleton";
import { DataFreshness } from "@/components/ui/realtime";
import { HeaderFolded } from "@/components/ui/header-folded";
import { EVENT_ROW } from "@/components/object/detail-blocks";
import { EventsTable } from "./EventsTable";
import { StoryCard } from "./StoryCard";
import { registryKindNamed, useNameHolders } from "./name-holders";
import { useHeldOrder } from "../../-list/held-rows";
import { RefusalWayOut, UnreadList } from "../../-list/UnreadList";
import { useListRefusal } from "../../-list/useListRefusal";
import { StaleRows } from "@/components/ui/stale-rows";
import { Unknown } from "@/components/ui/unknown";
import { useOverviewUnreadOf } from "../../-list/overview-unread";
import { KindAbout } from "@/components/object/KindAbout";
import { HeldLines } from "../../-list/HeldLines";
import { ShareScreenAction } from "@/components/share/ShareAction";
import { useShareSection } from "@/components/share/screen-share";
import { eventsFiltersSection } from "./events-share";
import { eventsSection } from "@/lib/report-parts";
import { commands } from "@/lib/commands";
import { queryKeys } from "@/lib/query-keys";
import { errorToShow, isRefusal, normalizeTauriError } from "@/lib/error-utils";
import { useRefusedAt } from "@/lib/refusals";
import { spanWords } from "@/i18n/say";
import { filterEvents } from "@/lib/event-filter";
import { byNewest, newerEvent } from "@/lib/event-order";
import { scopeCacheKey } from "@/lib/namespace-scope";
import {
  readFromOf,
  sortStories,
  storiesOf,
  subjectCrd,
  withGone,
  STORY_WINDOWS,
  WINDOW_MS,
  type Story,
  type StoryOrder,
  type StoryWindow,
} from "@/lib/event-stories";
import { useNow } from "@/hooks/useNow";
import { useCrdIndex } from "@/hooks/useCrdIndex";
import {
  nameKey,
  pastObjects,
  pastOf,
  type Holder,
  type Past,
} from "@/lib/event-incarnation";
import { useAppSearch, useSetSearch } from "@/hooks/useSearchParam";
import { STALE_TIMES } from "@/lib/refresh";
import { listQueryFor, ResourceType, toPlural } from "@/lib/resource-registry";
import { cn, formatTimeUnit } from "@/lib/utils";
import { useNamespaceScope } from "@/hooks/useNamespaceScope";
import { useClusterStore } from "@/stores/clusterStore";
import { useLocale } from "@/stores/localeStore";
import {
  useDisplaySettingsStore,
  type EventsView,
} from "@/stores/displaySettingsStore";
import type { EventFilters, EventInfo, LatestEvents } from "@/generated/types";
import { eventsUidIn } from "@/hooks/useReadUid";
import { useT } from "@/i18n/useT";
import type { en } from "@/i18n/catalogue";
import { formatCount } from "@/lib/count";
import { SegmentedControl } from "@/components/ui/states";

const TYPE_FILTERS: Array<{
  value: string;
  label: keyof typeof en.action;
}> = [
  { value: "all", label: "all" },
  { value: "Warning", label: "eventsWarnings" },
  { value: "Normal", label: "eventsNormal" },
];

const VIEWS = ["stories", "list"] as const;

const LIMITS = ["200", "500", "1000", "2000", "all"] as const;

/**
 * What the feed's watch keeps under a limit: the latest of each type, as
 * many as the largest limit asks for, so any limit and either type is
 * answered from it. A scope's events are the cluster's largest collection.
 */
const EVENTS_KEPT: Keep<EventInfo> = {
  rows: Math.max(...LIMITS.flatMap((limit) => Number(limit) || [])),
  of: (event) => event.type,
};
const NONE_CUT: readonly string[] = [];

type EventType = "Warning" | "Normal";

/**
 * What an empty feed says when its type filter is on: Lena's warnings in
 * net read "No events in net yet" beside 80 normal ones.
 */
const TYPE_EMPTIED = {
  Warning: {
    hiding: "noWarningsInScopeHiding",
    filtered: "noWarningsInScopeFiltered",
    window: "noWarningsInWindowFiltered",
  },
  Normal: {
    hiding: "noNormalInScopeHiding",
    filtered: "noNormalInScopeFiltered",
    window: "noNormalInWindowFiltered",
  },
} as const satisfies Record<
  EventType,
  Record<"hiding" | "filtered" | "window", keyof typeof en.empty>
>;

const ORDERS: Array<{ value: StoryOrder; label: keyof typeof en.action }> = [
  { value: "warningsFirst", label: "warningsFirst" },
  { value: "newest", label: "newestFirst" },
];

function isWindow(value: string | undefined): value is StoryWindow {
  return (STORY_WINDOWS as readonly string[]).includes(value ?? "");
}

async function read(filters: EventFilters) {
  try {
    return await commands.listLatestEvents(filters);
  } catch (err) {
    throw new Error(normalizeTauriError(err), { cause: err });
  }
}

const EVENTS = listQueryFor(ResourceType.Event);
const NO_DETAIL = () => [];
const NO_EVENTS: EventInfo[] = [];
const STORIES_FOLLOW_MS = 1000;

/** Draws the page again when the entry under `queryKey` changes, at most once per `everyMs`. */
function useWakeOnChange(queryKey: QueryKey, everyMs: number | null) {
  const client = useQueryClient();
  const [, wake] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (everyMs === null) return;
    const hash = hashKey(queryKey);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let last = 0;
    const off = client.getQueryCache().subscribe((event) => {
      if (event.type !== "updated" || event.query.queryHash !== hash) return;
      if (timer !== undefined) return;
      timer = setTimeout(
        () => {
          timer = undefined;
          last = Date.now();
          wake();
        },
        Math.max(0, last + everyMs - Date.now())
      );
    });
    return () => {
      off();
      clearTimeout(timer);
    };
  }, [client, queryKey, everyMs]);
}

/**
 * The last failure, kept while a retry is out. A poll that never answered
 * has no data, so React Query clears its error for each retry, and the page
 * read as fine for the length of every attempt.
 */
function useFailureUntilAnswered(error: Error | null, retrying: boolean) {
  const [last, setLast] = useState<Error | null>(error);
  if (error !== null && error !== last) setLast(error);
  if (error === null && !retrying && last !== null) setLast(null);
  return error ?? (retrying ? last : null);
}

function filtersFor(
  namespace: string,
  eventType: string,
  limit: number | null
): EventFilters {
  return {
    namespace,
    event_type: eventType === "all" ? null : eventType,
    limit,
    involved_object_name: null,
    involved_object_kind: null,
    field_selector: null,
  };
}

const keyOfStory = (story: Story) => story.key;

const TOGGLE =
  "h-6 whitespace-nowrap rounded px-1.5 text-caption transition-colors hover:bg-hover";

/** The heading's own word and the gaps either side of the count. */
const TITLE_PX = 64;

/**
 * Whether the toolbar, laid out in one row, leaves the heading too little
 * room to say its count whole, so the feed's settings fold into one menu.
 * Measured unfolded for each `layout` rather than against a fixed width:
 * beside a peek at 1440 the English page was wider than the old 640 and its
 * toolbar still stacked three rows, and at 1440 alone "4 stories in the 1h
 * window" was cut to "4 stories…".
 */
function useFolded(
  page: HTMLElement | null,
  bar: HTMLElement | null,
  layout: string,
  count: HTMLElement | null
) {
  const [width, setWidth] = useState(0);
  const [need, setNeed] = useState<{ layout: string; px: number } | null>(null);
  useLayoutEffect(() => {
    if (!page) return;
    const read = () => setWidth(page.clientWidth);
    read();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(read);
    observer.observe(page);
    return () => observer.disconnect();
  }, [page]);
  const [countPx, setCountPx] = useState(0);
  useLayoutEffect(() => {
    if (!count) return;
    const read = () => {
      if (count.hasAttribute("data-wrapped")) return;
      setCountPx(count.scrollWidth + TITLE_PX);
    };
    read();
    const observer = new MutationObserver(read);
    observer.observe(count, {
      subtree: true,
      childList: true,
      characterData: true,
    });
    return () => observer.disconnect();
  }, [count]);
  const [cut, setCut] = useState<{
    layout: string;
    width: number;
    countPx: number;
  } | null>(null);
  const cutHere =
    cut !== null &&
    cut.layout === layout &&
    width <= cut.width &&
    countPx >= cut.countPx;
  const folded =
    width > 0 &&
    ((need?.layout === layout && need.px + countPx > width) || cutHere);
  useLayoutEffect(() => {
    if (!count || !page || folded) return;
    const read = () => {
      if (count.scrollWidth <= count.clientWidth + 1) return;
      setCut({ layout, width: page.clientWidth, countPx });
    };
    read();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(read);
    observer.observe(count);
    return () => observer.disconnect();
  }, [count, page, folded, layout, countPx]);
  useLayoutEffect(() => {
    if (!bar || folded) return;
    const read = () => {
      const px = bar.scrollWidth;
      setNeed((last) =>
        last?.layout === layout && last.px === px ? last : { layout, px }
      );
    };
    read();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(read);
    observer.observe(bar);
    return () => observer.disconnect();
  }, [bar, folded, layout]);
  return folded;
}

const samePast = (
  a: ReadonlyMap<string, Past>,
  b: ReadonlyMap<string, Past>
): boolean =>
  a === b ||
  (a.size === b.size && [...a].every(([uid, past]) => b.get(uid) === past));

const limitWords = (limit: string, t: ReturnType<typeof useT>) =>
  limit === "all"
    ? t("action", "noLimit")
    : t("action", "latestN", { n: formatCount(Number(limit)) });

export function Events() {
  const t = useT();
  const { isConnected, currentNamespace } = useClusterStore();
  const scope = useNamespaceScope();
  const [eventType, setEventType] = useState<string>("all");
  const [eventLimit, setEventLimit] = useState<string>("500");
  const { view: viewParam, range, q: query = "" } = useAppSearch();
  const setSearch = useSetSearch();
  const remembered = useDisplaySettingsStore((state) => state.eventsView);
  const setRemembered = useDisplaySettingsStore((state) => state.setEventsView);
  const view: EventsView =
    viewParam === "list" || viewParam === "stories" ? viewParam : remembered;
  const window: StoryWindow = isWindow(range) ? range : "1h";
  const [order, setOrder] = useState<StoryOrder>("warningsFirst");
  // In the address, like every other list's search: a term carried here from
  // another kind arrives as `?q=`, and a page that kept it in local state
  // showed every event while the address claimed it was filtered.
  const setQuery = (value: string) => setSearch({ q: value || undefined });
  const setWindow = (next: StoryWindow) =>
    setSearch({ range: next === "1h" ? undefined : next });
  const [page, setPage] = useState<HTMLDivElement | null>(null);
  const [bar, setBar] = useState<HTMLDivElement | null>(null);
  const locale = useLocale();
  const now = useNow();

  const limit = eventLimit === "all" ? null : Number(eventLimit);
  const several = scope.several;

  // The scope's latest events of each type, kept by a watch: the first read
  // arrives in the watch's own batches, each under the IPC target, and after
  // that only what changed crosses. The type and the limit cut it here, so
  // changing either asks the cluster nothing. Only "no limit" keeps them all.
  const cacheKey = useMemo(() => scopeCacheKey(scope.scope), [scope.scope]);
  const whole = limit === null;
  const watchKey = useMemo(
    () => queryKeys.eventsWatch(cacheKey, whole),
    [cacheKey, whole]
  );
  const subscribe = useCallback(
    () => commands.subscribeEventWatch(scope.wire),
    [scope.wire]
  );
  const watch = useWatchedList<EventInfo>({
    enabled: isConnected,
    subscribe,
    queryKey: watchKey,
    detail: NO_DETAIL,
    order: newerEvent,
    keep: whole ? undefined : EVENTS_KEPT,
    // The overview counts events too, and re-reading it on every one of them
    // would cost more than the feed saves.
    recount: false,
  });
  // Stories fold the whole feed, so they follow the watch once a second, as
  // they followed the poll; the list follows every batch.
  const client = useQueryClient();
  const sampled =
    view === "stories" && client.getQueryData(watchKey) !== undefined;
  const streamed = useLiveQuery<Kept<EventInfo>>({
    queryKey: watchKey,
    queryFn: skipToken,
    enabled: false,
    refresh: false,
    notifyOnChangeProps: sampled ? [] : undefined,
  });
  useWakeOnChange(watchKey, sampled ? STORIES_FOLLOW_MS : null);
  const kept = streamed.data?.rows;
  const cut = streamed.data?.cut ?? NONE_CUT;
  // The watch lists every event of the scope before it has a row to show:
  // forty requests for 20 000 events. Until it has, the feed is polled as it
  // was before the watch, four pages at most.
  const watching = watch.live && kept !== undefined;
  // Except with no limit, where the poll is the whole scope in one answer.
  const awaited = watch.live && kept === undefined && whole;
  const polling = !watching && !awaited;

  // Where no watch feeds it, the feed is polled as it always was.
  const single = useLiveQuery({
    queryKey: [...queryKeys.events(currentNamespace), eventType, eventLimit],
    queryFn: () => read(filtersFor(currentNamespace, eventType, limit)),
    enabled: isConnected && !several && polling,
    refresh: "fast",
    placeholderData: keepPreviousData,
    staleTime: STALE_TIMES.fast,
    refetchOnWindowFocus: false,
  });

  // One request per selected namespace, rather than one cluster-wide request
  // narrowed afterwards.
  //
  // The limit is a sentence about what is on screen — "latest 500" — so it
  // has to be counted against the scope the reader chose, and only the API
  // server can count it per namespace. Spent cluster-wide it goes to whoever
  // is loudest: a busy kube-system fills all 500 rows and the page prints "No
  // events in 2 namespaces yet" while prod is emitting. Each namespace is
  // asked for the whole limit rather than a share of it, because a share
  // would starve the noisy namespace and go unused in the quiet one; the
  // join is cut back to the limit below. It costs one request per selected
  // namespace, which is what `SCOPE_LIMIT` bounds.
  const parts = useLiveQueries<LatestEvents>({
    refresh: "fast",
    // `placeholderData: keepPreviousData` is not missing from these: it does
    // nothing in a fan-out. `useQueries` matches observers by query hash, so
    // changing the filter re-keys every part onto a brand-new `QueryObserver`,
    // and the previous data it would keep lives on the observer that was just
    // replaced. The feed draws its skeleton until every namespace has answered
    // the question actually being asked, which is one fast read away.
    queries: (several && polling ? scope.scope : []).map((namespace) => ({
      queryKey: [...queryKeys.events(namespace), eventType, eventLimit],
      queryFn: () => read(filtersFor(namespace, eventType, limit)),
      enabled: isConnected,
      staleTime: STALE_TIMES.fast,
      // The group re-reads every part on the way back on its own
      // (`useLiveQueries`), which is the promise this cannot be switched off
      // without. React Query's focus refetch on top of that is a second wave
      // of one request per namespace for an answer already on its way.
      refetchOnWindowFocus: false,
    })),
  });

  // Its own one-row read while the watch is live: the overview's answer is
  // kept thirty seconds and polled at its own rate, so a feed every list of
  // which failed read "live" for up to a minute.
  const probe = useLiveQueries<LatestEvents>({
    refresh: "fast",
    queries: (watching ? (several ? scope.scope : [currentNamespace]) : []).map(
      (namespace) => ({
        queryKey: [...queryKeys.events(namespace), "probe"],
        queryFn: () => read(filtersFor(namespace, "all", 1)),
        enabled: isConnected,
        staleTime: STALE_TIMES.fast,
        refetchOnWindowFocus: false,
      })
    ),
  });

  const answers = parts.data;
  const polled = useMemo(
    () =>
      !polling
        ? undefined
        : several
          ? answers.some((part) => part !== undefined)
            ? // Newest first, the order each part arrived in and the one the
              // cut below depends on.
              answers.flatMap((part) => part?.events ?? []).sort(byNewest)
            : undefined
          : single.data?.events,
    [polling, several, answers, single.data]
  );
  // A walk that stopped before the collection's end read the newest of an
  // arbitrary part of it: the feed's "latest" is then not known to be.
  const readShort = several
    ? answers.some((part) => part?.short)
    : (single.data?.short ?? false);
  // A watch that failed leaves its rows on screen until a poll answers after
  // them: the poll that drew the page ahead of the watch is older than they are.
  const polledAt = several
    ? parts.freshness.dataUpdatedAt
    : single.dataUpdatedAt;
  const fromWatch =
    watching ||
    (kept !== undefined &&
      (polled === undefined || polledAt < streamed.dataUpdatedAt));
  // The read can fail, and until now nothing here asked. An empty feed then
  // drew the quiet-scope sentence, which for the stories tab went as far as
  // "the read succeeded and returned no events", a claim about a request that
  // came back 403. In a fan-out one refused namespace is enough: the rest may
  // have answered, but what is on screen is no longer the scope's whole story.
  const failed = useFailureUntilAnswered(
    watching ? null : several ? parts.error : single.error,
    !watching && (several ? parts.isLoading : single.isLoading)
  );
  // Refused now, the feed is refused, whatever an earlier read showed.
  const refused = failed !== null && isRefusal(failed);
  const refusedAt = useRefusedAt(refused ? failed : null);
  const freshList = useOverviewUnreadOf(ResourceType.Event);
  const warmRead = watching && !watch.resyncing && !refused && failed === null;
  const probed = warmRead ? probe.error : null;
  const probeRefusedAt = useRefusedAt(probed);
  const warm = probed ?? (warmRead ? freshList.unread : null);
  // `others` is what the type filter left out, where the read held it: a
  // polled read asked the cluster for the one type alone.
  const { pool, windowFull, others } = useMemo(() => {
    if (refused) return { pool: NO_EVENTS, windowFull: false, others: null };
    if (!fromWatch) {
      const rows = polled ?? [];
      return {
        pool: rows,
        windowFull: limit !== null && rows.length >= limit,
        others: null,
      };
    }
    const all = kept ?? [];
    const typed =
      eventType === "all" ? all : all.filter((e) => e.type === eventType);
    // Counted only where the watch kept every row the filter leaves out.
    const others = cut.some((type) => type !== eventType)
      ? null
      : all.length - typed.length;
    // Older rows of what is on screen were not kept: these are its latest.
    const short =
      eventType === "all" ? cut.length > 0 : cut.includes(eventType);
    return limit !== null && typed.length > limit
      ? { pool: typed.slice(0, limit), windowFull: true, others }
      : { pool: typed, windowFull: short, others };
  }, [refused, fromWatch, polled, kept, cut, eventType, limit]);
  // No event of any type is the quiet scope, filter or not.
  const typeEmptied =
    eventType === "all" || others === 0
      ? null
      : TYPE_EMPTIED[eventType as EventType];

  // Narrowed before the cut, not after it. The limit buys a pool of the
  // latest N; searching what is left after the cut would search the newest
  // rows only and report "none" about a cluster that has plenty, just older
  // than the window. Filtering first spends the pool on the rows asked for.
  const matching = useMemo(() => filterEvents(pool, query), [pool, query]);

  // The type selector narrows the read itself and the search narrows what is
  // left, so a fold over either cannot tell "nothing went wrong" from "the
  // warnings were filtered out before I saw them".
  const narrowed = eventType !== "all" || query.trim() !== "";
  // The oldest moment the read actually covers. A pool cut at the limit holds
  // only the latest N, so anything older than its last row was never read —
  // and an empty slice of the strip there means nobody looked.
  const readFrom = useMemo(() => {
    if (!windowFull) return null;
    return !fromWatch && several && limit !== null
      ? readFromOf(
          answers.map((part) => part?.events ?? NO_EVENTS),
          limit
        )
      : readFromOf([pool]);
  }, [windowFull, pool, fromWatch, several, limit, answers]);
  // Over the whole pool, before the search narrows it: whether an object was
  // replaced is told by its other events, which a search may not match.
  const opened = useCallback<Holder>(
    (named) => {
      const kind = registryKindNamed(named);
      return kind
        ? eventsUidIn(
            kind,
            client.getQueryData(
              queryKeys.detail(kind, named.namespace, named.name)
            )
          )
        : undefined;
    },
    [client]
  );
  const inferred = useMemo(() => pastObjects(pool, opened), [pool, opened]);
  const inferredOptions = useMemo(
    () => ({
      now,
      windowMs: WINDOW_MS[window],
      narrowed,
      readFrom,
      past: inferred,
    }),
    [now, window, narrowed, readFrom, inferred]
  );
  const folded = useMemo(
    () => (view === "stories" ? storiesOf(matching, inferredOptions) : []),
    [view, matching, inferredOptions]
  );
  const holders = useNameHolders(folded, pool);
  const { crdFor: crdOf } = useCrdIndex();
  const past = useMemo(
    () =>
      holders.size === 0
        ? inferred
        : pastObjects(pool, (named) => {
            const held = holders.get(nameKey(named));
            return held === undefined ? opened(named) : held;
          }),
    [holders, inferred, pool, opened]
  );
  const storyOptions = useMemo(
    () =>
      samePast(past, inferred) ? inferredOptions : { ...inferredOptions, past },
    [past, inferred, inferredOptions]
  );
  const gone = useMemo(
    () =>
      new Set(
        [...holders].flatMap(([key, held]) => (held === null ? [key] : []))
      ),
    [holders]
  );
  const stories = useMemo(
    () =>
      sortStories(
        withGone(
          storyOptions === inferredOptions
            ? folded
            : view === "stories"
              ? storiesOf(matching, storyOptions)
              : [],
          gone
        ),
        order
      ),
    [storyOptions, inferredOptions, folded, view, matching, gone, order]
  );
  const pastOfRow = useCallback(
    (event: EventInfo) => pastOf(event, past, gone),
    [past, gone]
  );
  // The whole screen, header included: Dana read the rows with the pointer on
  // the view switch, and they moved before it reached the one she aimed at.
  const [pointed, setPointed] = useState(false);
  const shownStories = useHeldOrder(
    stories,
    pointed,
    [cacheKey, eventType, eventLimit, query, window, order].join("\n"),
    keyOfStory
  );

  const isLoading =
    awaited || (!fromWatch && (several ? parts.isLoading : single.isLoading));
  const freshness = fromWatch
    ? streamed.freshness
    : several
      ? parts.freshness
      : single.freshness;
  // A read that failed over rows it had: they stay, said to be old. A
  // namespace of the fan-out that never answered is unread, not old.
  const stale =
    failed !== null &&
    pool.length > 0 &&
    (fromWatch || (several ? parts.freshness.stale : single.freshness.stale));

  // Two ceilings, and a filter makes them diverge. `windowFull` is about
  // the pool the limit bought — cut by the apiserver per namespace and by
  // the join above — and it is the only one that says whether anything was
  // left unread. `capped` is about the list on screen. Unfiltered they are
  // the same number; filtered, `matching` can be three rows out of a pool
  // that stopped at five hundred, and reporting *that* as uncapped tells
  // the reader the search was exhaustive when it was not.
  const capped = limit !== null && matching.length >= limit;
  const events = capped ? matching.slice(0, limit) : matching;
  const filtering = query.trim() !== "";
  // In stories view the cards cover the window; counting the whole pool
  // beside them puts two numbers about two different spans on one line, and
  // the reader has no way to tell which is which.
  const counted =
    view === "stories" ? stories.flatMap((story) => story.events) : events;
  const warningCount = counted.filter((e) => e.type === "Warning").length;
  const normalCount = counted.length - warningCount;
  const showSkeleton = isLoading && events.length === 0;
  const nothingRead = failed !== null && pool.length === 0;
  const [count, setCount] = useState<HTMLElement | null>(null);
  const narrow = useFolded(
    page,
    bar,
    `${view} ${locale} ${nothingRead}`,
    count
  );
  const listed = view === "list" && !showSkeleton && !(failed && !stale);

  const short = !fromWatch && readShort && !nothingRead;
  useShareSection("events", () => [
    eventsSection(
      counted,
      failed
        ? t("hints", "notReadEvents", { reason: errorToShow(failed) })
        : short
          ? t("empty", "eventsFeedReadShort")
          : null,
      true
    ),
    eventsFiltersSection(
      view,
      window,
      eventType,
      query,
      eventLimit,
      scope.scope,
      t
    ),
  ]);

  if (!isConnected) {
    return (
      <ConnectClusterEmptyState resourceLabel={toPlural(ResourceType.Event)} />
    );
  }

  return (
    <div
      ref={setPage}
      data-events-page
      className={cn("flex flex-col gap-2", listed && "h-full min-h-0")}
      onPointerEnter={() => setPointed(true)}
      onPointerLeave={() => setPointed(false)}
    >
      <SectionHeader
        title="Events"
        description={
          <HeldLines>
            <KindAbout kind={ResourceType.Event} />
          </HeldLines>
        }
        countYields
        count={
          nothingRead ? undefined : showSkeleton ? (
            <span
              ref={setCount}
              data-events-count
              aria-hidden
              className="inline-block h-2.5 w-40 rounded bg-hover motion-safe:animate-pulse"
            />
          ) : (
            <HeaderCount
              measure={setCount}
              wrap={narrow}
              parts={summarise(
                t,
                warningCount,
                normalCount,
                // Beside a peek the list says the cut in its own notice, and
                // in the header too it pushed the toolbar down a row.
                windowFull && (stale || short || !(narrow && view === "list"))
                  ? eventLimit
                  : null,
                view === "stories" ? { n: stories.length, window } : null,
                eventType === "all"
                  ? null
                  : { type: eventType as EventType, hidden: others }
              )}
            />
          )
        }
        actions={
          <div
            ref={setBar}
            data-events-bar
            className={cn(
              "flex items-center justify-end gap-1",
              narrow ? "flex-wrap" : "flex-nowrap"
            )}
          >
            {!nothingRead && (
              <>
                <SegmentedControl
                  label={t("columns", "view")}
                  value={view}
                  onChange={(candidate) => {
                    setRemembered(candidate);
                    setSearch({ view: candidate });
                  }}
                  segments={VIEWS.map((candidate) => ({
                    value: candidate,
                    label: t(
                      "action",
                      candidate === "stories" ? "eventsStories" : "eventsAll"
                    ),
                  }))}
                />
                {view === "stories" && !narrow && (
                  <>
                    <SegmentedControl
                      label={t("action", "storyWindow")}
                      value={window}
                      onChange={setWindow}
                      mono
                      segments={STORY_WINDOWS.map((candidate) => ({
                        value: candidate,
                        label: windowWords(candidate),
                      }))}
                    />
                    <SegmentedControl
                      label={t("action", "storyOrder")}
                      value={order}
                      onChange={setOrder}
                      segments={ORDERS.map((candidate) => ({
                        value: candidate.value,
                        label: t("action", candidate.label),
                      }))}
                    />
                  </>
                )}
                {/* Same shape as the lists' search box: a text entry, not a
                  panel, so it only draws a background once it is in use. */}
                <div className="flex h-6 items-center gap-1.5 rounded px-1.5 text-fg-fnt transition-colors hover:bg-hover focus-within:bg-hover">
                  <Search className="h-3 w-3 shrink-0" aria-hidden="true" />
                  <input
                    autoComplete="off"
                    autoCorrect="off"
                    autoCapitalize="off"
                    spellCheck={false}
                    type="text"
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    aria-label={t("action", "filterEventsPlaceholder")}
                    placeholder={t("action", "filterEventsPlaceholder")}
                    className={cn(
                      "bg-transparent text-caption text-fg outline-hidden placeholder:text-fg-fnt",
                      narrow ? "w-24" : "w-36"
                    )}
                  />
                </div>
                {narrow ? (
                  <FeedOptions
                    view={view}
                    eventType={eventType}
                    onEventType={setEventType}
                    eventLimit={eventLimit}
                    onEventLimit={setEventLimit}
                    window={window}
                    onWindow={setWindow}
                    order={order}
                    onOrder={setOrder}
                  />
                ) : (
                  <>
                    <SegmentedControl
                      label={t("action", "eventType")}
                      value={eventType}
                      onChange={setEventType}
                      segments={TYPE_FILTERS.map((filter) => ({
                        value: filter.value,
                        label: t("action", filter.label),
                      }))}
                    />
                    <Select value={eventLimit} onValueChange={setEventLimit}>
                      <SelectTrigger
                        aria-label={t("action", "eventsFetched")}
                        className="h-6 w-auto shrink-0 gap-1 whitespace-nowrap border-0 bg-transparent px-1.5 text-caption text-fg-mut hover:bg-hover focus:ring-0 focus:ring-offset-0"
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {LIMITS.map((limit) => (
                          <SelectItem key={limit} value={limit}>
                            {limitWords(limit, t)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </>
                )}
              </>
            )}
            <HeaderFolded.Provider value={narrow}>
              <DataFreshness
                pending={showSkeleton}
                dataUpdatedAt={
                  warm
                    ? probed
                      ? probe.freshness.dataUpdatedAt
                      : freshList.since
                    : freshness.dataUpdatedAt
                }
                live={watching && !watch.resyncing && !warm}
                slowed={!fromWatch && freshness.slowed}
                slowRead={!fromWatch && freshness.slowRead}
                stale={stale || !!warm || (nothingRead && !isRefusal(failed))}
                refusedAt={
                  refused
                    ? refusedAt
                    : warm && isRefusal(warm)
                      ? probed
                        ? probeRefusedAt
                        : freshList.since || undefined
                      : undefined
                }
              />
            </HeaderFolded.Provider>
            <ShareScreenAction
              screen={{ title: "Events", scope: scope.scope }}
            />
          </div>
        }
      />
      <Section className={cn(listed && "min-h-0")}>
        <SectionBody className={cn(listed && "flex min-h-0 flex-col")}>
          {stale && (
            <StaleRows
              label="events"
              shared={false}
              since={freshness.dataUpdatedAt}
              error={failed}
              onRetry={() =>
                several ? parts.refetch() : void single.refetch()
              }
            />
          )}
          {warm && (
            <Unknown
              compact
              className="mb-2"
              question={t("empty", "watchLiveListFailing", {
                label: "events",
              })}
              error={
                warm instanceof Error
                  ? warm
                  : Object.assign(new Error(warm.message), { code: warm.code })
              }
              onRetry={probed ? probe.refetch : freshList.retry}
            />
          )}
          {short && !stale && !showSkeleton && (
            <p
              className="px-1.5 py-1 text-xs text-warn"
              data-testid="events-feed-short"
            >
              {t("empty", "eventsFeedReadShort")}
            </p>
          )}
          {showSkeleton ? (
            <EventsSkeleton />
          ) : failed && !stale ? (
            // Before either tab's empty state. Both of them are sentences
            // about what the cluster holds, and neither is answerable from a
            // read that did not come back — the API server's own words are.
            <UnreadFeed
              failed={failed}
              everyNamespace={scope.isAll}
              scopeWords={scope.inWords}
              onRetry={() =>
                several ? parts.refetch() : void single.refetch()
              }
            />
          ) : view === "stories" ? (
            stories.length === 0 ? (
              <p className="px-1.5 py-1 text-xs text-fg-fnt">
                {filtering
                  ? t("empty", "noStoriesMatch", {
                      scope: scope.inWords,
                      query: query.trim(),
                    })
                  : windowFull
                    ? // The pool stopped at the limit, so "nothing happened"
                      // is about the latest N events and not about the
                      // window — the story being looked for may be one page
                      // older. The list tab has said this since it shipped.
                      t("empty", "noStoriesInWindowCapped", {
                        scope: scope.inWords,
                        range: spanWords(WINDOW_MS[window], t),
                        n: eventLimit,
                      })
                    : t("empty", typeEmptied?.window ?? "noStoriesInWindow", {
                        scope: scope.inWords,
                        range: spanWords(WINDOW_MS[window], t),
                      })}
              </p>
            ) : (
              <div className="flex flex-col">
                {shownStories.map((story) => (
                  <StoryCard
                    key={story.key}
                    story={story}
                    crd={subjectCrd(story.subject, crdOf)}
                    options={storyOptions}
                    showNamespace={!currentNamespace}
                  />
                ))}
                <p className="px-1 text-caption text-fg-fnt">
                  {t("readings", "storiesExplained")}
                </p>
              </div>
            )
          ) : (
            <EventsTable
              events={events}
              crdOf={crdOf}
              past={pastOfRow}
              showNamespace={!currentNamespace}
              question={[cacheKey, eventType, eventLimit, query].join("\n")}
              held={pointed}
              cutAt={
                windowFull && limit !== null && !stale && !warm && !short
                  ? limit
                  : undefined
              }
              // A feed filtered down to nothing has not told the reader
              // their scope is quiet — it has told them their query missed.
              // Three states, not two: the scope is quiet, the query
              // missed everything that was read, or the query missed
              // everything that was read *and* the reading stopped at the
              // limit. The last one must not be worded as the second — the
              // events being looked for may be one page older.
              emptyMessage={
                filtering
                  ? windowFull
                    ? t("empty", "noEventsMatchInWindow", {
                        n: eventLimit,
                        scope: scope.inWords,
                        query: query.trim(),
                      })
                    : t("empty", "noEventsMatch", {
                        scope: scope.inWords,
                        query: query.trim(),
                      })
                  : !typeEmptied
                    ? t("empty", "noEventsInScope", { scope: scope.inWords })
                    : others === null
                      ? t("empty", typeEmptied.filtered, {
                          scope: scope.inWords,
                        })
                      : t("empty", typeEmptied.hiding, {
                          scope: scope.inWords,
                          n: others,
                        })
              }
            />
          )}
        </SectionBody>
      </Section>
    </div>
  );
}

/** A feed nobody could read, said the way the lists say it. */
function UnreadFeed({
  failed,
  everyNamespace,
  scopeWords,
  onRetry,
}: {
  failed: Error;
  everyNamespace: boolean;
  scopeWords: string;
  onRetry: () => void;
}) {
  const t = useT();
  const refusal = useListRefusal(failed, everyNamespace, EVENTS);
  return (
    <UnreadList
      error={failed}
      words={
        isRefusal(failed)
          ? refusal.words
          : t("empty", "eventsRefused", { scope: scopeWords })
      }
      onRetry={onRetry}
    >
      <RefusalWayOut refusal={refusal} />
    </UnreadList>
  );
}

type CountPart =
  | { words: string; type?: never }
  | { words: string; type: EventType; n: number };

/**
 * The header's count, worst first. Counts Event objects, as kubectl and the
 * sidebar do. Under a type filter it says how many of that type are shown,
 * none included, and what the filter leaves out: Lena's warnings in net read
 * "none" beside a sidebar counting 96 events.
 */
function summarise(
  t: ReturnType<typeof useT>,
  warnings: number,
  normal: number,
  cappedAt: string | null,
  stories: { n: number; window: StoryWindow } | null,
  filter: { type: EventType; hidden: number | null } | null = null
): CountPart[] {
  const parts: CountPart[] = [];
  if (stories !== null)
    parts.push({
      words: t("count", "storiesInWindow", {
        n: stories.n,
        span: windowWords(stories.window),
      }),
    });
  if (warnings > 0 || filter?.type === "Warning")
    parts.push({
      words: t("count", "warningEvents", { n: warnings }),
      type: "Warning",
      n: warnings,
    });
  if (normal > 0 || filter?.type === "Normal")
    parts.push({
      words: t("count", "normalEvents", { n: normal }),
      type: "Normal",
      n: normal,
    });
  if (stories !== null && warnings + normal > 0)
    parts.push({ words: t("count", "inThoseStories") });
  if (parts.length === 0) parts.push({ words: t("empty", "noneInline") });
  if (filter && filter.hidden !== 0)
    parts.push({
      words:
        filter.hidden === null || stories !== null
          ? t("count", "typeFilterLeavesRest")
          : t("count", "hiddenByTypeFilter", { n: filter.hidden }),
    });
  if (cappedAt)
    parts.push({
      words: t("count", "latestKept", { n: formatCount(Number(cappedAt)) }),
    });
  return parts;
}

/**
 * One line, the type counts drawn with the table's own markers so the line
 * fits beside the toolbar at 1024 in Russian. The sentence is its title and
 * what a screen reader hears.
 */
function HeaderCount({
  parts,
  measure,
  wrap,
}: {
  parts: CountPart[];
  measure: (element: HTMLElement | null) => void;
  wrap: boolean;
}) {
  const words = parts.map((part) => part.words).join(" · ");
  return (
    <span
      ref={measure}
      data-events-count
      data-wrapped={wrap || undefined}
      className={wrap ? "block" : "block truncate"}
      title={words}
    >
      <span className="sr-only">{words}</span>
      <span aria-hidden="true" data-testid="events-count-drawn">
        {parts.map((part, index) => (
          <Fragment key={part.words}>
            {index > 0 && " · "}
            {part.type ? (
              <span
                className={
                  part.type === "Warning" && part.n ? "text-warn" : undefined
                }
              >
                <span className="text-micro">
                  {part.type === "Warning" ? "▲" : "●"}
                </span>{" "}
                {formatCount(part.n)}
              </span>
            ) : (
              <span
                className={
                  wrap ? "inline-block max-w-full" : "whitespace-nowrap"
                }
              >
                {part.words}
              </span>
            )}
          </Fragment>
        ))}
      </span>
    </span>
  );
}

const windowWords = (window: StoryWindow) =>
  formatTimeUnit(
    Number.parseInt(window, 10),
    window.endsWith("m") ? "minute" : "hour"
  );

/**
 * The feed's type and limit, and a story's window and order, in one menu
 * where the page is too narrow for them in a row. Its trigger counts what
 * differs from the defaults and its tooltip names it, so a narrowed feed
 * never looks like the whole.
 */
function FeedOptions({
  view,
  eventType,
  onEventType,
  eventLimit,
  onEventLimit,
  window,
  onWindow,
  order,
  onOrder,
}: {
  view: EventsView;
  eventType: string;
  onEventType: (next: string) => void;
  eventLimit: string;
  onEventLimit: (next: string) => void;
  window: StoryWindow;
  onWindow: (next: StoryWindow) => void;
  order: StoryOrder;
  onOrder: (next: StoryOrder) => void;
}) {
  const t = useT();
  const type = TYPE_FILTERS.find((filter) => filter.value === eventType);
  const sorted = ORDERS.find((candidate) => candidate.value === order);
  const changed = [
    type && type.value !== "all" ? t("action", type.label) : null,
    eventLimit !== "500" ? limitWords(eventLimit, t) : null,
    view === "stories" && window !== "1h" ? windowWords(window) : null,
    view === "stories" && sorted && sorted.value !== "warningsFirst"
      ? t("action", sorted.label)
      : null,
  ].filter((said): said is string => said !== null);
  const label = t("action", "feedOptions");
  const said = changed.length > 0 ? `${label}: ${changed.join(", ")}` : label;
  const [menu, setMenu] = useState(false);
  const tip = useTriggerTooltip(menu);
  return (
    <DropdownMenu onOpenChange={setMenu}>
      <Tooltip {...tip.tooltip}>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label={said}
              className={cn(
                TOGGLE,
                "inline-flex items-center gap-1",
                changed.length > 0 ? "bg-sel text-fg" : "text-fg-mut"
              )}
            >
              <SlidersHorizontal
                className="h-3 w-3 shrink-0"
                aria-hidden="true"
              />
              {/* How many, not which: the words took a row of their own
                  beside a peek. The tooltip and the menu name them. */}
              {changed.length > 0 && (
                <span className="tabular-nums">{changed.length}</span>
              )}
            </button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="bottom">{said}</TooltipContent>
      </Tooltip>
      <DropdownMenuContent
        align="end"
        className="min-w-[200px]"
        onCloseAutoFocus={tip.onCloseAutoFocus}
      >
        <DropdownMenuLabel>{t("action", "eventType")}</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={eventType} onValueChange={onEventType}>
          {TYPE_FILTERS.map((filter) => (
            <DropdownMenuRadioItem key={filter.value} value={filter.value}>
              {t("action", filter.label)}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuLabel>{t("action", "eventsFetched")}</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={eventLimit} onValueChange={onEventLimit}>
          {LIMITS.map((limit) => (
            <DropdownMenuRadioItem key={limit} value={limit}>
              {limitWords(limit, t)}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        {view === "stories" && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuLabel>{t("action", "storyWindow")}</DropdownMenuLabel>
            <DropdownMenuRadioGroup
              value={window}
              onValueChange={(next) => isWindow(next) && onWindow(next)}
            >
              {STORY_WINDOWS.map((candidate) => (
                <DropdownMenuRadioItem key={candidate} value={candidate}>
                  {windowWords(candidate)}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
            <DropdownMenuSeparator />
            <DropdownMenuLabel>{t("action", "storyOrder")}</DropdownMenuLabel>
            <DropdownMenuRadioGroup
              value={order}
              onValueChange={(next) => {
                const picked = ORDERS.find((each) => each.value === next);
                if (picked) onOrder(picked.value);
              }}
            >
              {ORDERS.map((candidate) => (
                <DropdownMenuRadioItem
                  key={candidate.value}
                  value={candidate.value}
                >
                  {t("action", candidate.label)}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function EventsSkeleton() {
  return (
    <div aria-hidden="true">
      {Array.from({ length: 8 }).map((_, index) => (
        <div key={index} className={EVENT_ROW}>
          <span />
          <Skeleton className="h-3 w-24" />
          <Skeleton className="h-3 w-full" />
          <Skeleton className="h-3 w-11 justify-self-end" />
        </div>
      ))}
    </div>
  );
}
