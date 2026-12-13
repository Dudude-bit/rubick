/**
 * The body of the peek panel, loaded apart from the shell that mounts it:
 * logs, traffic, debug and port-forward are most of what the window would
 * otherwise load before it can draw its first frame.
 */

import {
  useMemo,
  useState,
  useRef,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { useNavigate } from "@tanstack/react-router";
import { useLiveQuery } from "@/hooks/useLiveQuery";
import { uidIn, useReadEventsUidAt } from "@/hooks/useReadUid";
import {
  eventsKindOf,
  latestOf,
  useObjectEvents,
} from "@/hooks/useObjectEvents";

import { SheetContent, SheetTitle } from "@/components/ui/sheet";
import { PeekSkeleton } from "./peek-skeleton";
import { PhaseBadge, StatusBadge } from "@/components/ui/status-badge";
import { statusMeaning } from "@/lib/status-meaning";
import { useSilentNodes } from "@/hooks/useSilentNodes";
import { silenceNote, silenceOf } from "@/lib/node-reporting";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useRealtimeAge } from "@/hooks/useRealtimeAge";
import { CopyableValue } from "@/components/ui/copyable-value";
import { EndedAgo } from "../-object/EndedAgo";
import { AlertsAbout } from "../-object/AlertsAbout";
import { ownView, peekLanding } from "../-object/attachment";
import { pageTab, usePeek, type PeekTarget } from "@/hooks/usePeek";
import { commands } from "@/lib/commands";
import { queryKeys } from "@/lib/query-keys";
import { cn } from "@/lib/utils";
import { builtInKindOf, objectLink, resourceSegment } from "@/lib/links";
import { servedOf, useServed } from "../-object/served";
import { STALE_TIMES } from "@/lib/refresh";
import { policiesOnService, policyVerdict } from "@/lib/gateway-policies";
import { useCrdIndex } from "@/hooks/useCrdIndex";
import { useGatewayApi } from "@/hooks/useGatewayApi";
import { ObjectEventsBody } from "../-object/ObjectEventsBody";
import { KeyValueList } from "../-object/detail-kv";
import { WordTable } from "../-object/WordTable";
import { AccessPanel } from "../-object/AccessPanel";
import { accessSegment } from "@/lib/access-kinds";
import { ResourceRef } from "@/components/object/ResourceRef";
import { PeekActions } from "./PeekActions";
import { CopyName } from "../-object/CopyName";
import { DeliveryMarks, HelmMark } from "../-delivery/delivery";
import { useDelivery } from "../-delivery/useDelivery";
import { deliveryOf, deliveryOfKind } from "@/lib/delivery";
import { ResourceType } from "@/lib/resource-registry";
import { useObjectConnections } from "@/hooks/useConnections";
import { governanceFindings } from "@/lib/governance-findings";
import { statusRole, type StatusRole } from "@/lib/status-role";
import { FindingsBlock, WithProblem } from "../-object/ProblemTone";
import { itemFinding } from "../-object/item-finding";
import {
  GOVERNED,
  listedKindOf,
  problemOf,
  useListedItems,
  useListedProblem,
} from "../-object/problem";
import { peekQueryKey, resolveSource, type PeekSummary } from "./peek-sources";
import { peekTabsFor, resolvePeekTab, type PeekTabId } from "./peek-tabs";
import { PeekTabBody } from "./PeekTabs";
import { PeekHeading } from "./peek-heading";
import { PeekTraffic } from "./peek-traffic";
import { PeekAudit } from "../-audit/PeekAudit";
import { WorkloadFlows, type Frame } from "../-traffic/workload-traffic";
import { useObjectAudit } from "../-audit/useAudit";
import { TabGlyph, TabMark } from "@/components/object/tab-marks";
import { usePeekHost } from "./peek-dock";
import { usePodWatch } from "@/hooks/usePodWatch";
import { useCauseWarnings } from "../-object/useCauseEvidence";
import { kubeletWarned } from "@/lib/pod-cause";
import { settingUp } from "@/lib/share/pod-status";
import type { PodInfo } from "@/generated/types";
import { useSurfaceVisible } from "@/lib/surface-visibility";
import { usePeekWidth } from "./peek-width";
import { useT, type T } from "@/i18n/useT";
import { parts } from "@/i18n/parts";
import { ERROR_CODES, errorCode, isRefusal } from "@/lib/error-utils";
import { askedAgainFirst, useRefusedAt } from "@/lib/refusals";
import { useHeldRow, useHoldingList } from "@/hooks/useHeldRow";
import { usePartsReadAgainOnAnswer } from "@/hooks/useResourceDetail";
import { useListLive } from "@/hooks/useWatchedList";
import { Ghost } from "lucide-react";
import { GoneNotice } from "../-object/gone";
import { ObjectUnreadContext } from "../-object/object-unread";
import { ServiceHealthView } from "../-object/health-views";
import { StaleRows } from "@/components/ui/stale-rows";
import { Unknown } from "@/components/ui/unknown";
import { Reading } from "@/components/ui/states";
import { NamespaceContents } from "../-object/NamespaceContents";
import { DataFreshness } from "@/components/ui/realtime";
import {
  ownersOf,
  useLastOwners,
  useRememberOwners,
  type KnownOwners,
} from "@/hooks/useLastOwners";
import { useStaleNotFound } from "@/hooks/useStaleNotFound";
import { useListFailure } from "./peek-list-failure";

export function PeekContent({
  target,
  requestedTab,
  onTabChange,
}: {
  target: PeekTarget;
  requestedTab: PeekTabId;
  onTabChange: (tab: PeekTabId) => void;
}) {
  const t = useT();
  const navigate = useNavigate();
  const { close } = usePeek();
  const contentRef = useRef<HTMLDivElement>(null);
  const namespace = target.namespace ?? null;
  const { width, min, max, preview, commit } = usePeekWidth();
  const host = usePeekHost();

  const source = useMemo(() => resolveSource(target), [target]);
  // The registry's kind only where the target is that very kind: Knative's
  // Service is read as a custom resource, and nothing of the core Service
  // of its name is this panel's to draw.
  const builtIn = builtInKindOf(target);

  // Opening an object asks the cluster once more, as a list visit does: a
  // refusal kept from minutes before is not this look's answer.
  const visit = useMemo(
    () => askedAgainFirst(),
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- one visit per object
    [source, target.name, namespace]
  );
  const read = useLiveQuery({
    queryKey: peekQueryKey(target),
    queryFn: () => visit(() => source.fetch(target.name, namespace)),
    staleTime: STALE_TIMES.resourceDetail,
    refresh: "resourceDetail",
    refetchOnWindowFocus: false,
    retry: false,
    // No watch follows a peeked object by name, so only this read can say
    // that one made again under its name is back.
    rereadsGone: true,
  });

  const { dataUpdatedAt } = read;
  const reappearing = useStaleNotFound(
    builtIn ?? target.crd ?? target.kind,
    namespace,
    target.name,
    read
  );
  const data = reappearing ? undefined : read.data;
  const error = reappearing ? null : read.error;
  const isLoading = read.isLoading || reappearing;
  const gone = error !== null && errorCode(error) === ERROR_CODES.NOT_FOUND;
  const refusedAt = useRefusedAt(error);
  usePartsReadAgainOnAnswer(
    read.error !== null,
    read.data !== undefined,
    namespace,
    target.name
  );
  const visible = useSurfaceVisible();
  usePodWatch(
    namespace,
    target.name,
    !gone && visible && builtIn === ResourceType.Pod
  );
  // The Overview fetch is also what a tab is marked from, so the strip is
  // built after it rather than beside it. A gone object has nothing left to
  // read but the Overview that says so.
  const tabs = useMemo(() => {
    const all = peekTabsFor(target.kind, t, data, target.crd);
    return gone ? all.filter((tab) => tab.id === "overview") : all;
  }, [target.kind, data, target.crd, t, gone]);
  const activeTab = resolvePeekTab(requestedTab, tabs);

  const served = useServed(
    useMemo(() => servedOf(resourceSegment(target) ?? ""), [target])
  );
  const hasStatus =
    served.state === "served" ? served.entry.hasStatus : undefined;
  const warned =
    kubeletWarned(
      useCauseWarnings(
        namespace ?? "",
        data !== undefined && builtIn === ResourceType.Pod
          ? settingUp(data as PodInfo)
          : null
      )
    ) !== null;
  // The list's row stands in while the peek's own read has not answered,
  // on its way or failed: the row beside it already says what it is.
  const held = useHeldRow(builtIn, namespace, target.name, data === undefined);
  const shownAt = data === undefined && held ? held.at : dataUpdatedAt;
  // A live watch on a list holding this object reads it again at every
  // change it sees, as `rowDetail` asks of every list of these kinds.
  const holding = useHoldingList(
    builtIn,
    namespace,
    target.name,
    data !== undefined || held !== null
  );
  const listFailure = useListFailure(
    holding,
    builtIn,
    namespace,
    dataUpdatedAt
  );
  const listDown = listFailure !== null && !listFailure.answeredSince;
  const followed = useListLive(holding) && listFailure === null;
  const summary = useMemo(() => {
    const shown = data ?? held?.row;
    return shown === undefined
      ? null
      : source.summarise(shown, target, t, { hasStatus, warned });
  }, [data, held, source, target, t, hasStatus, warned]);
  // The cache is dropped on every tab switch, so a peek mounted after the pod
  // died may never hold a read of it; the owners outlive that.
  useRememberOwners(target, data);
  const lastOwners = useLastOwners(target);
  const owned = ownersOf(data);

  const age = useRealtimeAge(summary?.createdAt ?? null);
  // The badge says what the kubelet last wrote. When that kubelet stopped
  // answering, the word is a memory rather than a reading — the pods list and
  // the pod page have always dropped the colour for it, and this panel drew
  // the same pod confident green beside them.
  const silence = silenceOf(
    summary?.statusFrom,
    useSilentNodes(Boolean(summary?.statusFrom))
  );
  // "Where do I change this" is the same question in a preview as on the page,
  // and the answer is the same size — one small element beside the status.
  const labelled = data as
    | {
        name: string;
        namespace?: string | null;
        labels?: Record<string, string>;
        annotations?: Record<string, string>;
      }
    | undefined;
  // A custom resource is asked about by its CRD's group, as its page asks;
  // a served kind no CRD defines opens on a page that asks nothing.
  const { isCrd } = useCrdIndex();
  const { deliveries } = useDelivery(
    builtIn
      ? deliveryOfKind(builtIn, labelled)
      : target.crd && isCrd(target.crd)
        ? deliveryOf(servedOf(target.crd).group, target.kind, labelled)
        : null
  );
  // The tab the reader is on comes along: leaving Logs for the page and
  // landing on Overview is a second click nobody asked for.
  //
  // Through `pageTab`, because the two sides do not spell every tab the
  // same. The peek calls a workload's pods `children` — one arm serving
  // Pods and a CronJob's Jobs — and no detail page has a tab by that name,
  // so the reader landed on Overview anyway and the address kept a
  // `?tab=children` the tab then recorded as its route.
  const view = ownView(target);
  const landing = peekLanding(target);
  const objectKey = `${target.kind}/${namespace ?? ""}/${target.name}`;
  const [choseTabFor, setChoseTabFor] = useState<string | null>(null);
  const hasProblem =
    useListedProblem(listedKindOf(target), namespace, target.name, true) !==
    null;
  // A tab remembered from the last object of this kind would hide the cause.
  const carriedTab =
    hasProblem && choseTabFor !== objectKey
      ? null
      : pageTab(activeTab, target.kind);
  const fullPage = objectLink(
    {
      kind: target.kind,
      name: target.name,
      namespace,
      crd: target.crd,
    },
    target.via ? landing : { tab: carriedTab ?? undefined, view }
  );
  const routable = fullPage !== null;
  const openFullPage = () => {
    if (fullPage) navigate(fullPage);
  };

  // Enter is the panel's shortcut, not the focused control's — once the
  // reader has tabbed onto a button, that button owns the key.
  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Enter" || !routable) return;
    if (event.target !== contentRef.current) return;
    event.preventDefault();
    openFullPage();
  };

  return (
    <SheetContent
      ref={contentRef}
      side="right"
      showOverlay={false}
      container={host.container}
      data-peek=""
      onKeyDown={handleKeyDown}
      onEscapeKeyDown={(event) => event.preventDefault()}
      // Without a scrim Radix would still close on any outside pointerdown,
      // including the one that picks the next row. Closing here and letting
      // that row's own click reopen the panel is a flicker for no gain; the
      // close affordances are the button, Escape and browser back.
      onPointerDownOutside={(event) => event.preventDefault()}
      onInteractOutside={(event) => event.preventDefault()}
      // Focus the panel itself rather than its close button, so Enter opens
      // the page and Escape closes without the reader aiming first.
      onOpenAutoFocus={(event) => {
        event.preventDefault();
        contentRef.current?.focus({ preventScroll: true });
      }}
      aria-describedby={undefined}
      style={{ width, minWidth: width }}
      className={cn(
        "flex max-w-none flex-col gap-0 p-0 transition-transform sm:max-w-none",
        host.position
      )}
    >
      <PeekResizeHandle
        width={width}
        min={min}
        max={max}
        onPreview={preview}
        onCommit={commit}
      />

      <header className="flex-none px-3.5 pb-2 pt-3 pr-9">
        {/* The mark sits beside the title, not inside it. Radix points the
            dialog's `aria-labelledby` at `SheetTitle`, so a button in there
            makes the panel announce itself as "<name> Copy name: <name>" —
            a cost the list row and the detail heading do not pay, because
            nothing reads those as a label. */}
        <div className="group/name flex min-w-0 items-center gap-1">
          <SheetTitle className="flex min-w-0 items-center">
            <ResourceRef
              kind={target.kind}
              name={target.name}
              namespace={namespace}
              crd={target.crd}
              showKind={false}
              size="title"
              className="font-semibold"
              linkOptions={landing}
            />
          </SheetTitle>
          <CopyName name={target.name} />
          {/* On the line that never wraps: below, a row it took and gave back
              moved the actions out from under a press. */}
          {gone ? null : data === undefined && held && error === null ? (
            <ReadingOverRow at={held.at} current={followed} />
          ) : (
            <DataFreshness
              className="ml-auto"
              dataUpdatedAt={shownAt}
              live={followed}
              slowed={read.freshness.slowed}
              stale={error !== null || read.freshness.stale || listDown}
              refusedAt={
                isRefusal(error)
                  ? refusedAt
                  : listDown && isRefusal(listFailure.error)
                    ? listFailure.at
                    : undefined
              }
              slowRead={read.freshness.slowRead}
              reserve={false}
            />
          )}
        </div>
        <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-caption text-fg-mut">
          {/* Three cases, not two. `undefined` is a kind with no phase to
              report and draws nothing; `null` is a kind that has one and
              whose cluster wrote none, which the list and the detail page
              both say out loud — this is the third path that draws the same
              object, and it used to be silent where they spoke. */}
          {gone ? (
            <span className="inline-flex items-center gap-1 text-fg-mut">
              <Ghost className="h-3 w-3" aria-hidden="true" />
              {t("empty", "goneMark")}
            </span>
          ) : summary?.badge ? (
            summary.badge
          ) : summary?.verdictOfService ? (
            <ServiceHealthView
              name={summary.verdictOfService}
              namespace={namespace}
              compact
            />
          ) : summary?.status ? (
            <GovernedStatus
              on={!gone}
              target={target}
              namespace={namespace}
              role={summary.statusRole ?? statusRole(summary.status)}
            >
              <StatusBadge
                status={summary.status}
                roleOverride={silence ? "neutral" : summary.statusRole}
                glyph={silence ? undefined : summary.statusGlyph}
                title={
                  silence
                    ? silenceNote(silence, t)
                    : (summary.statusTitle ??
                      statusMeaning(builtIn ?? "", summary.status, t))
                }
              >
                {summary.statusLabel}
              </StatusBadge>
            </GovernedStatus>
          ) : summary?.status === null ? (
            <PhaseBadge phase={null} />
          ) : (
            <GovernedStatus
              on={!gone}
              target={target}
              namespace={namespace}
              role="neutral"
            >
              {null}
            </GovernedStatus>
          )}
          {!gone && summary?.endedAt && <EndedAgo at={summary.endedAt} />}
          <span>{target.kind}</span>
          {namespace && (
            <>
              <span className="text-fg-fnt">·</span>
              <span>{namespace}</span>
            </>
          )}
          {!gone && summary?.createdAt && (
            <>
              <span className="text-fg-fnt">·</span>
              <span>{t("empty", "ageOld", { age })}</span>
            </>
          )}
          <DeliveryMarks deliveries={deliveries} />
          <HelmMark object={data} />
        </div>
        <PeekActions
          target={target}
          detail={data}
          expectedUid={uidIn(data ?? held?.row)}
          detailRead={read}
          gone={gone}
          onOpenFullPage={routable ? openFullPage : undefined}
          onClose={close}
        />
      </header>

      <Tabs
        // The object's identity keys the body, not the panel: a new target
        // resets scroll and any per-object state (a log stream, a probe)
        // without the sheet replaying its open animation.
        key={`${target.kind}/${namespace ?? ""}/${target.name}`}
        value={activeTab}
        onValueChange={(value) => {
          setChoseTabFor(objectKey);
          onTabChange(value as PeekTabId);
        }}
        className="flex min-h-0 flex-1 flex-col"
      >
        {/* Pills, still: this strip sits inside a panel over a page that has
            its own tab strip, and two underlines a hand apart would read as
            one control. The glyph rule composes with either shape. */}
        <TabsList className="flex h-8 w-full flex-none items-center justify-start gap-0.5 border-b border-hair px-2">
          {tabs.map((tab) => (
            <TabsTrigger
              key={tab.id}
              value={tab.id}
              className="group min-w-0"
              title={tab.mark ? `${tab.label}: ${tab.mark.of}` : undefined}
            >
              <TabGlyph glyph={tab.glyph} isActive={tab.id === activeTab} />
              <span className="truncate">{tab.label}</span>
              {tab.mark && (
                <TabMark mark={tab.mark} isActive={tab.id === activeTab} />
              )}
            </TabsTrigger>
          ))}
        </TabsList>

        {tabs.map((tab) => (
          <TabsContent
            key={tab.id}
            value={tab.id}
            className="mt-0 min-h-0 flex-1 overflow-hidden"
          >
            {tab.id === "overview" ? (
              <PeekOverview
                target={target}
                summary={summary}
                error={error}
                gone={gone ? (data === undefined ? lastOwners : owned) : false}
                owners={owned}
                readAt={shownAt}
                onRetry={() => read.refetch()}
              />
            ) : (
              <PeekTabBody
                tab={tab.id}
                target={target}
                detail={data}
                isDetailLoading={isLoading}
                detailError={error}
                onRetryDetail={() => read.refetch()}
              />
            )}
          </TabsContent>
        ))}
      </Tabs>
    </SheetContent>
  );
}

/** The title line's chip while the list's row stands in: reading, and how old the row is where no watch keeps it current. */
function ReadingOverRow({ at, current }: { at: number; current: boolean }) {
  const t = useT();
  const age = useRealtimeAge(new Date(at).toISOString());
  const reading = t("cluster", "freshReading");
  return (
    <div
      className="ml-auto shrink-0"
      title={t("cluster", "freshReadingRowNote")}
    >
      <Reading className="whitespace-nowrap">
        {current
          ? reading
          : `${reading} · ${t("cluster", "freshAnswerAge", { age })}`}
      </Reading>
    </div>
  );
}

/**
 * The drag handle on the panel's left edge.
 *
 * Focusable and arrow-driven as well as draggable: a 6px strip that only
 * answers to a pointer is not a control anyone without a mouse can reach.
 */
function PeekResizeHandle({
  width,
  min,
  max,
  onPreview,
  onCommit,
}: {
  width: number;
  min: number;
  max: number;
  onPreview: (width: number) => void;
  onCommit: (width: number) => void;
}) {
  const t = useT();
  const drag = useRef<{ pointerX: number; width: number } | null>(null);

  const widthAt = (event: ReactPointerEvent<HTMLDivElement>) =>
    // The panel is anchored right, so dragging left widens it.
    drag.current
      ? drag.current.width + (drag.current.pointerX - event.clientX)
      : width;

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 64 : 16;
    if (event.key === "ArrowLeft") onCommit(width + step);
    else if (event.key === "ArrowRight") onCommit(width - step);
    // The edge, not the width: Home puts it as far left as it goes.
    else if (event.key === "Home") onCommit(max);
    else if (event.key === "End") onCommit(min);
    else return;
    event.preventDefault();
    event.stopPropagation();
  };

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={t("action", "panelWidth")}
      aria-valuenow={width}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={0}
      data-testid="peek-resize-handle"
      onPointerDown={(event) => {
        drag.current = { pointerX: event.clientX, width };
        event.currentTarget.setPointerCapture(event.pointerId);
        // Keeps the drag from selecting the text behind it; focus has to be
        // asked for explicitly once the default is gone.
        event.preventDefault();
        event.currentTarget.focus({ preventScroll: true });
      }}
      onPointerMove={(event) => {
        if (drag.current) onPreview(widthAt(event));
      }}
      onPointerUp={(event) => {
        if (!drag.current) return;
        const next = widthAt(event);
        drag.current = null;
        event.currentTarget.releasePointerCapture(event.pointerId);
        onCommit(next);
      }}
      onKeyDown={handleKeyDown}
      className="absolute inset-y-0 left-0 z-10 w-1.5 cursor-col-resize hover:bg-sel focus-visible:bg-info focus-visible:outline-hidden"
    />
  );
}

function PeekOverview({
  target,
  summary,
  error,
  gone,
  owners,
  readAt,
  onRetry,
}: {
  target: PeekTarget;
  summary: PeekSummary | null;
  error: Error | null;
  /** The owners its last read named, `undefined` when it was never read; `false` while it exists. */
  gone: KnownOwners | false;
  /** What its read says owns it, as `ownersOf` has it. */
  owners: KnownOwners;
  /** When the object on screen was read. */
  readAt: number;
  onRetry: () => unknown;
}) {
  const t = useT();
  const builtIn = builtInKindOf(target);
  const unreadObject =
    error && summary && gone === false
      ? { kind: target.kind, name: target.name, failure: error }
      : null;
  return (
    <ObjectUnreadContext.Provider value={unreadObject}>
      <div className="h-full overflow-y-auto overflow-x-hidden scrollbar-lane [scrollbar-gutter:stable] pb-5 pl-3.5 pr-1.5">
        {error && gone !== false ? (
          <GoneNotice
            className="mt-4"
            kind={target.kind}
            namespace={target.namespace ?? null}
            owners={gone}
            error={error}
          />
        ) : error && !summary ? (
          <Unknown
            className="mt-4"
            question={t("empty", "kindCouldNotRead", { kind: target.kind })}
            error={error}
            onRetry={onRetry}
          />
        ) : !summary ? (
          <PeekSkeleton />
        ) : (
          <>
            {error && (
              <StaleRows
                object
                className="mt-4 mb-2"
                label={`${target.kind} ${target.name}`}
                since={readAt}
                error={error}
                onRetry={onRetry}
              />
            )}
            {summary.lead || <ShellFindings target={target} />}
            {summary.groups.map((group) => (
              <div key={group.title}>
                <PeekHeading title={group.title} count={group.count} />
                {group.table ? (
                  <WordTable
                    table={group.table}
                    emptyMessage={group.emptyMessage ?? t("empty", "noneLower")}
                  />
                ) : (
                  <KeyValueList
                    items={group.items}
                    emptyMessage={group.emptyMessage ?? t("empty", "noneLower")}
                  />
                )}
              </div>
            ))}
          </>
        )}
        {/*
         * The same objects as the detail pages, and the same question: the
         * page showed what was firing about a workload while the peek at the
         * same workload showed nothing. The block draws itself only where an
         * evaluator can name the kind.
         */}
        {builtIn && (
          <AlertsAbout
            className="mt-3"
            kind={builtIn}
            name={target.name}
            namespace={target.namespace ?? null}
          />
        )}
        {gone === false && <LiveReads target={target} owners={owners} />}
        <PeekEvents target={target} />
      </div>
    </ObjectUnreadContext.Provider>
  );
}

/**
 * What the shell counts against an object whose peek leads with no finding of
 * its own, worded as its page words it, so the header's "1 problem" is
 * followed by the problem.
 */
function ShellFindings({ target }: { target: PeekTarget }) {
  const t = useT();
  const kind = listedKindOf(target);
  const items = useListedItems(
    kind,
    target.namespace ?? null,
    target.name,
    true
  );
  const findings = (items ?? [])
    .filter((item) => item.kind === kind && item.name === target.name)
    .map((item) => itemFinding(item, t));
  if (findings.length === 0) return null;
  return (
    <div className="mt-3">
      <FindingsBlock findings={findings} />
    </div>
  );
}

/** What is read about the object as it is now, which a gone one has no answer to. */
function LiveReads({
  target,
  owners,
}: {
  target: PeekTarget;
  owners: KnownOwners;
}) {
  const { close } = usePeek();
  const kind = builtInKindOf(target);
  return (
    <>
      {kind && TRAFFIC_KINDS.has(kind) && (
        <PeekTraffic target={target} kind={kind} />
      )}
      {kind && FLOW_KINDS.has(kind) && (
        <WorkloadFlows
          kind={kind}
          namespace={target.namespace}
          name={target.name}
          owners={owners ?? undefined}
          frame={PEEK_FRAME}
        />
      )}
      {kind && AUDITED_KINDS.has(kind) && target.namespace && (
        <PeekAuditOf
          kind={kind}
          namespace={target.namespace}
          name={target.name}
        />
      )}
      {kind === "Service" && target.namespace && (
        <BackendPolicies
          service={{ name: target.name, namespace: target.namespace }}
        />
      )}
      {kind === "Namespace" && (
        <NamespaceContents
          namespace={target.name}
          heading={(title) => <PeekHeading title={title} />}
          onOpen={close}
        />
      )}
      {target.crd !== undefined &&
        target.crd === accessSegment(target.kind) && (
          <AccessPanel
            kind={target.kind}
            name={target.name}
            namespace={target.namespace ?? null}
            heading={(title, count) => (
              <PeekHeading title={title} count={count} />
            )}
          />
        )}
    </>
  );
}

/**
 * The GEP-713 reverse lookup, at the Service: which BackendTLSPolicies
 * name this backend, what they demand, and whether any controller accepted
 * them. Rendered only where the cluster serves the kind.
 */
function BackendPolicies({
  service,
}: {
  service: { name: string; namespace: string };
}) {
  const detection = useGatewayApi().data;
  const served =
    detection?.kinds.some((kind) => kind.kind === "BackendTLSPolicy") ?? false;
  const { crdFor } = useCrdIndex();
  const t = useT();
  const policiesQuery = useLiveQuery({
    queryKey: queryKeys.backendTlsPolicies(service.namespace),
    queryFn: () => commands.listBackendTlsPolicies(service.namespace),
    staleTime: STALE_TIMES.resourceDetail,
    refresh: false,
    enabled: served,
    retry: false,
  });
  if (policiesQuery.error) {
    return (
      <div>
        <PeekHeading title={t("nav", "policies")} />
        <Unknown
          question={t("empty", "couldNotReadInScope", {
            label: "BackendTLSPolicies",
          })}
          error={policiesQuery.error}
          onRetry={() => policiesQuery.refetch()}
        />
      </div>
    );
  }
  const attached = policiesOnService(policiesQuery.data ?? [], service);
  if (attached.length === 0) return null;
  const crd =
    crdFor("gateway.networking.k8s.io", "BackendTLSPolicy") ?? undefined;

  return (
    <div>
      <PeekHeading title={t("nav", "policies")} count={attached.length} />
      <div className="flex flex-col gap-1">
        {attached.map((policy) => {
          const verdict = policyVerdict(policy, t);
          return (
            <p
              key={policy.name}
              className="flex flex-wrap items-baseline gap-x-1.5 text-caption text-fg-fnt"
            >
              <ResourceRef
                kind="BackendTLSPolicy"
                name={policy.name}
                namespace={policy.namespace}
                crd={crd}
                showKind={false}
              />
              <span>
                (
                {parts(t("empty", "gwSpeaksTlsSni", {}), {
                  sni: (
                    <CopyableValue
                      value={policy.hostname}
                      label={`SNI ${policy.hostname}`}
                      quietMark
                    />
                  ),
                })}
                )
              </span>
              <span
                className={
                  verdict.tone === "ok"
                    ? "text-ok"
                    : verdict.tone === "err"
                      ? "text-err"
                      : "text-warn"
                }
              >
                · {verdict.word}
              </span>
            </p>
          );
        })}
      </div>
    </div>
  );
}

/** The kinds Audit judges on their own page and peek. */
const AUDITED_KINDS = new Set<string>([
  "Pod",
  "Deployment",
  "StatefulSet",
  "DaemonSet",
  "Job",
  "CronJob",
]);

/** The kinds whose page has who calls them and whom they call. */
const FLOW_KINDS = new Set<string>([
  "Deployment",
  "StatefulSet",
  "DaemonSet",
  "Job",
  "CronJob",
]);

const PEEK_FRAME: Frame = (title, caption, body) => (
  <>
    <PeekHeading title={title} count={caption} />
    {body}
  </>
);

/** The peek's Audit group, reading the answer the object's tab reads. */
function PeekAuditOf({
  kind,
  namespace,
  name,
}: {
  kind: string;
  namespace: string;
  name: string;
}) {
  const query = useObjectAudit({ kind, namespace, name });
  return <PeekAudit query={query} />;
}

/** The kinds a request travels through, each owed its up and its down. */
const TRAFFIC_KINDS = new Set<string>([
  "Service",
  "Endpoints",
  "Pod",
  "Deployment",
  "StatefulSet",
  "DaemonSet",
  "ReplicaSet",
  "Job",
  "CronJob",
]);

const PEEK_EVENTS = 20;

function PeekEvents({ target }: { target: PeekTarget }) {
  const t = useT();
  // The peek's own read, which for a kind read from its manifest is not the
  // detail entry `useObjectEvents` would otherwise look in.
  const of = eventsKindOf(target);
  const uid = useReadEventsUidAt(
    typeof of === "string" ? of : "",
    peekQueryKey(target)
  );
  const query = useObjectEvents(of, target.name, target.namespace, {
    refresh: "overview",
    uid,
  });
  const latest = query.data ? latestOf(query.data, PEEK_EVENTS) : null;
  const { everyObject } = query;

  return (
    <>
      <PeekHeading
        title={t(
          "nav",
          everyObject ? "recentEventsInNamespace" : "recentEvents"
        )}
        count={
          latest?.of
            ? t("count", "shownOfTotal", {
                n: latest.rows.length,
                total: latest.of,
              })
            : latest?.rows.length || undefined
        }
      />
      <ObjectEventsBody
        query={query}
        everyObject={everyObject}
        shown={latest?.rows}
        compact
      />
    </>
  );
}

/**
 * The status chip carrying what the shell carries on the object (its pods'
 * rows, what opens it from elsewhere), or, before the shell has answered,
 * the worst finding of what governs it read here.
 */
function GovernedStatus({
  on,
  target,
  namespace,
  role,
  children,
}: {
  on: boolean;
  target: PeekTarget;
  namespace: string | null | undefined;
  role: StatusRole;
  children: ReactNode;
}) {
  const t = useT();
  if (!on) return <>{children}</>;
  return (
    <GovernedProblem target={target} namespace={namespace} role={role} t={t}>
      {children}
    </GovernedProblem>
  );
}

function GovernedProblem({
  target,
  namespace,
  role,
  t,
  children,
}: {
  target: PeekTarget;
  namespace: string | null | undefined;
  role: StatusRole;
  t: T;
  children: ReactNode;
}) {
  const kind = builtInKindOf(target);
  // The connections read has no business in a pod's peek.
  const governs = !!kind && GOVERNED.has(kind);
  const governing = useObjectConnections(
    target.kind,
    target.name,
    namespace ?? null,
    governs
  );
  const found = governs
    ? problemOf(governanceFindings(governing.data, t))
    : null;
  // The row's own count first, so the two never disagree on it.
  const listed = useListedProblem(
    listedKindOf(target),
    namespace ?? null,
    target.name,
    true
  );
  return (
    <WithProblem problem={listed ?? found} role={role}>
      {children}
    </WithProblem>
  );
}
