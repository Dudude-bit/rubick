import { withoutCredentials } from "@/lib/redact";
import {
  Fragment,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { replaceEqualDeep } from "@tanstack/react-query";
import { CircleSlash, EyeOff, Info, Lock, TriangleAlert } from "lucide-react";

import { Section, SectionBody, SectionHeader } from "@/components/ui/section";
import { Reading } from "@/components/ui/states";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Composition } from "@/components/object/detail-blocks";
import { Prose, ResourceMessage } from "@/components/object/ResourceMessage";
import { ResourceRef } from "@/components/object/ResourceRef";
import { PastObjectRef, type Past } from "../-object/PastObjectRef";
import { groupNamed, refOfNamed } from "@/lib/event-incarnation";
import { useCrdIndex } from "@/hooks/useCrdIndex";
import { CauseLine, RefusedLine, StopCauseLine } from "../-object/CauseLine";
import { KindIcon } from "@/components/object/KindIcon";
import { useShareSection } from "@/components/share/screen-share";
import {
  composedDetail,
  detailWords,
  cpuRatio,
  memoryRatio,
  nodesShare,
  olderHint,
  olderWords,
  podSegments,
  podTotal,
  readyBetweenCrashes,
  PRESSURE_WARN,
  attentionShare,
  schedulerShare,
  shareOf,
  splitWords,
  uncheckedShare,
  warningsShare,
  warningsUnread,
  workloadCards,
  workloadsShare,
  type Ratio,
} from "./health-share";
import { eventReasonMark } from "@/lib/event-reason";
import {
  attentionLines,
  checkKey,
  checkRefused,
  foldedWords,
  itemIsStale,
  notRecheckedWords,
  reasonWord,
  shuttingPolicy,
  refusedVerb,
  unreadWhere,
  type Attention,
  type Unread,
  type AttentionLine,
  type AttentionCheck,
  type AttentionItem,
} from "@/lib/attention";
import { ERROR_CODES } from "@/lib/error-utils";
import { namedListLink, objectLink, type AppLink } from "@/lib/links";
import {
  ROLE_DOT,
  ROLE_ICON,
  ROLE_TEXT,
  type StatusRole,
} from "@/lib/status-role";
import { TONE_TEXT } from "@/lib/tone";
import { HOLD_ATTRIBUTE, usePointerOnTable } from "@/lib/pointer-hold";
import { cn, formatAge, formatWhen } from "@/lib/utils";
import { RealtimeAge } from "@/components/ui/realtime";
import { getDisplayPlural, ResourceType } from "@/lib/resource-registry";
import type {
  Census,
  ClusterOverview,
  EventsShort,
  NodeSummary,
  OverviewUnread,
  PodComposition,
  Incarnation,
  ReasonCount,
  ResourcePressure,
  SchedulerPressure,
  WarningGroup,
} from "@/generated/types";
import { useT, type T } from "@/i18n/useT";
import { parts } from "@/i18n/parts";
import { formatCount } from "@/lib/count";
import { allocatedPercent } from "@/lib/node-amount";
import { useAttentionExpanded } from "./attention-expanded";
import { ANCHOR_ROWS } from "./scroll-anchor";
import { TOGGLE } from "./toggle";

/**
 * The unit rides along dimmed and a size smaller, so the number keeps the
 * eye in a column of otherwise identical-looking quantities.
 */
function Unit({ children }: { children: React.ReactNode }) {
  return <span className="text-[0.85em] text-fg-fnt">{children}</span>;
}

// One grid for every row, so a column is as wide as what its rows hold: the
// reason up to Init:CreateContainerConfigError, a count or an age only where
// a row has one, and the sentence the rest. Widths are measured, never
// left to the grid: see `useMeasuredColumns`.
const ROWS =
  "@container grid grid-cols-[12px_var(--col-2,0px)_minmax(12rem,1fr)_var(--col-4,0px)_var(--col-5,0px)_var(--col-6,0px)] gap-x-2.5";
const REASON_CELL = "w-max max-w-[240px]";
const MEASURED = ["2", "4", "5", "6"] as const;

/**
 * Sets each measured column to its widest cell. A column the grid sized from
 * its cells (`auto`, `fit-content`) widened when a row came, and WebKit's
 * subgrid kept the other rows' heights from before: a sentence that wrapped
 * onto a new line printed over the next row, and gaps opened where one
 * unwrapped.
 */
function useMeasuredColumns(ref: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const root = ref.current;
    if (!root) return;
    const cells = [...root.querySelectorAll<HTMLElement>("[data-col]")];
    const measure = () => {
      for (const col of MEASURED) {
        let widest = 0;
        for (const cell of cells)
          if (cell.dataset.col === col)
            widest = Math.max(widest, cell.getBoundingClientRect().width);
        const width = `${Math.ceil(widest)}px`;
        if (root.style.getPropertyValue(`--col-${col}`) !== width)
          root.style.setProperty(`--col-${col}`, width);
      }
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    for (const cell of cells) observer.observe(cell);
    return () => observer.disconnect();
  });
}
// Baselines, not centres: a detail that wraps keeps the marks on its first line.
const ROW =
  "col-span-full grid grid-cols-subgrid items-baseline rounded-[5px] px-1.5 py-[5px] text-xs";
const MARK = "mt-0.5 h-3 w-3 self-start justify-self-center";
const SAID = "line-clamp-4 min-w-0 wrap-break-word text-fg-mid";

/**
 * A 60x14 line for a pod that has already restarted and is still climbing.
 * There is no history behind it: the backend returns a snapshot, so no other
 * shape is justified, and a flat line carries nothing and is not drawn.
 */
function RisingLine({ className }: { className: string }) {
  return (
    <svg
      width="60"
      height="14"
      viewBox="0 0 60 14"
      className={cn("block", className)}
      aria-hidden="true"
    >
      <polyline
        points="0,12 10,12 20,10 30,8 40,5 50,3 60,1"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
      />
    </svg>
  );
}

const VISIBLE = 12;

function AttentionDetailText({ item }: { item: AttentionItem }) {
  const t = useT();
  const { detail } = item;
  if (!detail) return null;
  if (detail.says === "cause")
    return (
      <>
        <CauseLine cause={detail.cause} compact />
        {detail.by && (
          <span className="text-fg-fnt"> {splitWords(detail.by, t)}</span>
        )}
      </>
    );
  if (detail.says === "podsCause") {
    const share = shareOf(detail, item.foldedPods, t);
    return (
      <>
        {share && <span className="text-fg-mut">{share} </span>}
        <CauseLine cause={detail.cause} compact />
        {detail.said && (
          <span className="text-fg-fnt">
            {" · "}
            {t("readings", "controllerSaid", { said: detail.said })}
          </span>
        )}
      </>
    );
  }
  if (detail.says === "stopCause") return <StopCauseLine cause={detail} />;
  if (detail.says === "podsRefused") return <RefusedLine said={detail.said} />;
  if (detail.says === "said")
    return (
      <ResourceMessage
        message={detail.text}
        subject={{
          kind: item.kind,
          name: item.name,
          namespace: item.namespace,
        }}
      />
    );
  // The cause this app worked out, in the row's colour as a pod's is.
  if (detail.says === "ours")
    return (
      <span className={TONE_TEXT[item.tone]} data-testid="attention-ours">
        <Prose text={detail.text} />
      </span>
    );
  return <Prose text={composedDetail(detail, t, item.foldedPods)} />;
}

/** The class an Ingress under the missing-class line lacks, in place of the line's sentence. */
function ClassMarker({ name }: { name: string }) {
  const t = useT();
  return (
    <span
      role="img"
      aria-label={t("empty", "noIngressClassNamed", { name })}
      data-col="2"
      className={cn(
        "inline-flex min-w-0 items-center gap-1 pl-3 font-mono text-err",
        REASON_CELL
      )}
    >
      <CircleSlash className="h-2.5 w-2.5 flex-none" aria-hidden="true" />
      <span className="truncate">{name}</span>
    </span>
  );
}

/** One line for the Services one NetworkPolicy shuts the same way, said once. */
function ShutRow({ head, members }: { head: AttentionItem; members: number }) {
  const t = useT();
  const SeverityIcon = ROLE_ICON[head.tone];
  const { Icon: ReasonIcon } = eventReasonMark(head.reason);
  const tone = ROLE_TEXT[head.tone];
  const policy = shuttingPolicy(head);
  return (
    <OpensRow link={policy && objectLink(policy)} testId="attention-shut">
      <SeverityIcon className={cn(MARK, tone)} aria-hidden="true" />
      <span
        data-col="2"
        className={cn(
          "inline-flex min-w-0 items-baseline gap-1 font-mono font-medium",
          REASON_CELL,
          tone
        )}
      >
        <ReasonIcon
          className="mt-[3px] h-2.5 w-2.5 flex-none self-start"
          aria-hidden="true"
        />
        <span className="line-clamp-2">{reasonWord(head, t)}</span>
      </span>
      <span className={SAID}>
        {parts(
          t("count", "servicesShut", {
            n: members,
            namespace: head.namespace ?? "",
          }),
          { said: <AttentionDetailText item={head} /> }
        )}
      </span>
      <span />
      <span />
      <span />
    </OpensRow>
  );
}

/** One line for every Ingress asking for a class this cluster does not have. */
function UnservedRow({
  className,
  members,
}: {
  className: string;
  members: number;
}) {
  const t = useT();
  const SeverityIcon = ROLE_ICON.err;
  return (
    <div className={ROW} data-testid="attention-unserved">
      <SeverityIcon className={cn(MARK, ROLE_TEXT.err)} aria-hidden="true" />
      <span
        data-col="2"
        className={cn(
          "inline-flex min-w-0 items-baseline gap-1 font-mono font-medium text-err",
          REASON_CELL
        )}
      >
        <CircleSlash
          className="h-2.5 w-2.5 flex-none self-center"
          aria-hidden="true"
        />
        <span className="truncate">{t("readings", "healthNoController")}</span>
      </span>
      <span className={SAID} title={t("empty", "nothingPickedThemUp")}>
        {t("count", "ingressesUnserved", { n: members, classes: className })}
      </span>
      <span />
      <span />
      <span />
    </div>
  );
}

function AttentionRow({
  item,
  under = null,
  sameCause = false,
  stale = false,
  answeredAt,
}: {
  item: AttentionItem;
  /** Last known: the read this row rests on failed, so it may have changed. */
  stale?: boolean;
  /** When the answer this row came from arrived, where the item does not say. */
  answeredAt?: number;
  under?: Extract<AttentionLine, { at: "item" }>["under"];
  /** Under its workload's row, which already tells this cause. */
  sameCause?: boolean;
}) {
  const t = useT();
  // A crash loop not rechecked is still a crash loop: the severity keeps its
  // mark and colour, and only the amber suffix says the read is old.
  const tone = ROLE_TEXT[item.tone];
  const SeverityIcon = ROLE_ICON[item.tone];
  const link = objectLink(item.opens);
  const restarts = item.restarts ?? 0;
  const { Icon: ReasonIcon } = eventReasonMark(item.reason);
  const elsewhere =
    item.opens.kind !== item.kind || item.opens.name !== item.name;
  const marked = under === "class" ? item.unservedClass : undefined;
  const shut = under === "policy" ? item.shutBy : undefined;
  const pod = under === "workload" || shut !== undefined;
  const indented = pod || under === "node";
  const folded = foldedWords(item, t);
  const detail: AttentionItem["detail"] = shut
    ? null
    : !marked
      ? item.detail
      : marked.rest
        ? { says: "ours", text: marked.rest }
        : null;

  const body = (
    <>
      {/* Shape carries the severity alongside the colour: a red/green
       *  deficiency must not flatten the only ranking on this screen. */}
      <SeverityIcon className={cn(MARK, tone)} aria-hidden="true" />
      {marked ? (
        <ClassMarker name={marked.name} />
      ) : (
        <span
          data-col="2"
          className={cn(
            "inline-flex min-w-0 items-baseline gap-1 font-mono font-medium",
            REASON_CELL,
            indented && "pl-3",
            tone
          )}
        >
          <ReasonIcon
            className="mt-[3px] h-2.5 w-2.5 flex-none self-start"
            aria-hidden="true"
          />
          <span className="line-clamp-2" title={reasonWord(item, t)}>
            {shut ? shut.policies.join(", ") : reasonWord(item, t)}
          </span>
        </span>
      )}
      <span className={SAID} data-testid="attention-said">
        <ResourceRef
          kind={item.kind}
          name={item.name}
          namespace={item.namespace}
          showKind={false}
          opens="page"
          className="max-w-full"
        />
        {elsewhere && (
          <>
            <span className="text-fg-fnt">{" → "}</span>
            <ResourceRef
              kind={item.opens.kind}
              name={item.opens.name}
              namespace={item.opens.namespace}
              showKind={false}
              opens="page"
              className="max-w-full"
            />
          </>
        )}
        {item.namespace && !pod && (
          <span className="whitespace-nowrap text-fg-fnt">
            {" "}
            · {item.namespace}
          </span>
        )}
        {folded && <span className="text-fg-mut"> · {folded}</span>}
        {detail && (
          // The row cuts a long sentence; hovering it has the whole one.
          <span
            className="text-fg-fnt"
            title={detailWords(detail, t, item.foldedPods) ?? undefined}
          >
            {": "}
            {sameCause ? (
              t("cluster", "attentionSameCause")
            ) : (
              <AttentionDetailText item={{ ...item, detail }} />
            )}
          </span>
        )}
        {stale && (
          <span
            className="whitespace-nowrap text-warn"
            data-testid="attention-not-rechecked"
          >
            {" · "}
            {notRecheckedWords(t, item.lastKnown?.at ?? answeredAt)}
          </span>
        )}
      </span>
      {/* The first to give way: it draws nothing the row does not already say. */}
      <span
        data-col="4"
        className="w-max self-start"
        data-testid="attention-trend"
      >
        {item.kind === "Pod" && restarts > 0 && (
          <RisingLine className={cn("mt-px @max-[56rem]:hidden", tone)} />
        )}
      </span>
      <span
        data-col="5"
        className="w-max justify-self-end whitespace-nowrap text-right font-mono text-fg-mut"
      >
        {restarts > 0 && (
          <>
            {restarts}
            <Unit> {t("count", "restartNoun", { n: restarts })}</Unit>
          </>
        )}
      </span>
      <span
        data-col="6"
        className="w-max justify-self-end whitespace-nowrap text-right text-caption leading-4 text-fg-fnt"
      >
        {item.since === null ? (
          // A standing condition has no moment it began that anything recorded.
          <span className="text-fg-mut" data-testid="attention-ongoing">
            {t("cluster", "attentionOngoing")}
          </span>
        ) : (
          <RealtimeAge timestamp={item.since} />
        )}
      </span>
    </>
  );

  return (
    <OpensRow link={link} stale={stale}>
      {body}
    </OpensRow>
  );
}

const openRows = (rows: Element | null) =>
  rows?.querySelectorAll<HTMLElement>(":scope > [role=link]") ?? [];

/** A row that opens `link`, where a link inside it still opens its own. */
function OpensRow({
  link,
  testId,
  stale = false,
  children,
}: {
  link: AppLink | null;
  testId?: string;
  stale?: boolean;
  children: ReactNode;
}) {
  const navigate = useNavigate();
  const t = useT();
  const mark = stale
    ? { "data-stale": "", title: t("cluster", "attentionRowStale") }
    : {};
  if (link === null)
    return (
      <div className={ROW} data-testid={testId} {...mark}>
        {children}
      </div>
    );
  return (
    <div
      role="link"
      tabIndex={0}
      data-testid={testId}
      {...mark}
      onClick={(event) => {
        if ((event.target as HTMLElement).closest("a")) return;
        navigate(link);
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter") return navigate(link);
        const step =
          event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
        if (step === 0 || event.altKey || event.metaKey || event.ctrlKey)
          return;
        const rows = [...openRows(event.currentTarget.parentElement)];
        const next = rows[rows.indexOf(event.currentTarget) + step];
        if (!next) return;
        event.preventDefault();
        next.focus();
      }}
      className={cn(
        ROW,
        "cursor-pointer hover:bg-hover focus-visible:bg-hover"
      )}
    >
      {children}
    </div>
  );
}

/**
 * The rows past the cap, by kind, each a way into its list. The count opens
 * the rows this list holds in place; what the backend cut has only a count.
 */
function MoreRows({
  hidden,
  cut,
  onExpand,
  onCollapse,
}: {
  hidden: AttentionItem[];
  cut: number;
  onExpand: () => void;
  /** Present once the rows past the cap are open. */
  onCollapse?: () => void;
}) {
  const t = useT();
  const byKind = new Map<string, AttentionItem[]>();
  for (const item of hidden)
    byKind.set(item.kind, [...(byKind.get(item.kind) ?? []), item]);
  const more = t("cluster", "attentionMore", { n: hidden.length + cut });
  return (
    <p className="col-span-full flex flex-wrap items-baseline gap-x-2 px-1.5 py-[5px] text-caption text-fg-fnt">
      {onCollapse && (
        <button
          type="button"
          aria-expanded={true}
          onClick={onCollapse}
          className={TOGGLE}
        >
          {t("action", "showFewer")}
        </button>
      )}
      {hidden.length + cut === 0 ? null : hidden.length > 0 ? (
        <button
          type="button"
          aria-expanded={false}
          onClick={onExpand}
          className={TOGGLE}
        >
          {more}
        </button>
      ) : (
        <span>{more}</span>
      )}
      {[...byKind].map(([kind, items]) => (
        <Link
          key={kind}
          {...namedListLink(kind, items)}
          className="inline-flex items-center gap-1 text-fg-mut hover:text-fg"
        >
          <KindIcon kind={kind} crd={undefined} className="h-2.5 w-2.5" />
          <span className="font-mono">
            {items.length} {items.length === 1 ? kind : getDisplayPlural(kind)}
          </span>
        </Link>
      ))}
    </p>
  );
}

/** One kind the list could not look at: refused, failed, or not answered yet. */
function CheckRow({ check }: { check: AttentionCheck }) {
  const t = useT();
  const reading = check.state === "reading";
  const refused = checkRefused(check);
  const Icon = reading ? Spinner : refused ? Lock : TriangleAlert;
  const said = check.unread.find((entry) => entry.message)?.message ?? null;
  const named = check.unread.some((entry) => entry.namespace);
  // A refusal reads as what was refused and where; the server's sentence is
  // on hover, where kubectl's words can be checked against it.
  const verb = refusedVerb(check);
  return (
    <li className="col-span-full grid grid-cols-subgrid items-baseline py-[3px] text-xs">
      <Icon
        className={cn(MARK, reading ? "animate-spin text-info" : "text-warn")}
        aria-hidden="true"
      />
      <span className="inline-flex items-baseline gap-1 whitespace-nowrap font-mono text-fg-mid">
        <KindIcon
          kind={check.kind}
          crd={undefined}
          className="h-2.5 w-2.5 flex-none self-center"
        />
        {getDisplayPlural(check.kind)}
      </span>
      <span
        className="min-w-0 wrap-break-word text-fg-mut"
        title={said ?? undefined}
      >
        {reading
          ? t("cluster", "attentionStillReading")
          : check.partial
            ? t("cluster", "attentionPartial")
            : refused
              ? verb
                ? parts(t("cluster", "attentionForbidden"), {
                    verb: <span className="font-mono text-fg-mid">{verb}</span>,
                  })
                : t("cluster", "attentionRefused")
              : t("cluster", "attentionFailed")}
        {(named || refused) && (
          <span className="text-fg-fnt">
            {" "}
            <Prose text={unreadWhere(check.unread, t)} />
          </span>
        )}
        {said && !refused && (
          <span className="font-mono text-caption text-fg-fnt">
            {": "}
            {said}
          </span>
        )}
      </span>
    </li>
  );
}

/**
 * A workload whose controller states a problem its unread pods could have
 * changed: not counted, and not dropped. Marco's team-blind Overview said
 * "nothing found" while ledger had been Unavailable for hours.
 */
function UnconfirmedRow({ item }: { item: AttentionItem }) {
  const t = useT();
  const word = (
    <span className="font-mono font-medium text-fg-mid">
      {reasonWord(item, t)}
    </span>
  );
  return (
    <li
      className="col-span-full grid grid-cols-subgrid items-baseline py-[3px] text-xs"
      data-testid="attention-unconfirmed"
    >
      <EyeOff className={cn(MARK, "text-fg-mut")} aria-hidden="true" />
      {/* The ref draws the kind's mark itself. */}
      <span className="inline-flex min-w-0 items-baseline font-mono text-fg-mid">
        <ResourceRef
          kind={item.kind}
          name={item.name}
          namespace={item.namespace}
          showKind={false}
          className="max-w-full"
        />
      </span>
      <span
        className="min-w-0 wrap-break-word text-fg-mut"
        title={detailWords(item.detail, t) ?? undefined}
      >
        {item.since === null
          ? parts(t("cluster", "attentionUnconfirmedUndated"), { word })
          : parts(t("cluster", "attentionUnconfirmed"), {
              word,
              age: <RealtimeAge timestamp={item.since} />,
            })}
        {item.namespace && (
          <span className="whitespace-nowrap text-fg-fnt">
            {" "}
            · {item.namespace}
          </span>
        )}
      </span>
    </li>
  );
}

/** The word beside the summary dot: no verdict of its own while rows above it carry one. */
const SUMMARY_LABEL: Record<
  StatusRole,
  "healthy" | "attentionPartly" | "attentionOverall"
> = {
  ok: "healthy",
  neutral: "attentionPartly",
  pending: "attentionOverall",
  warn: "attentionOverall",
  err: "attentionOverall",
};

/** The first rows, never ending on a group's line with none of the group under it. */
function capped(lines: AttentionLine[]): AttentionLine[] {
  const head = lines.slice(0, VISIBLE);
  return head.at(-1)?.at === "item" ? head : head.slice(0, -1);
}

/** Not-running pods by phase, in the words the composition bar uses, one count and its words each. */
function notRunning(pods: PodComposition, t: T): string[] {
  return podSegments(pods, t)
    .filter((segment) => segment.label !== "Running" && segment.count > 0)
    .map((segment) =>
      [`${segment.count} ${segment.label}`, segment.qualifier]
        .filter(Boolean)
        .join(" · ")
    );
}

/**
 * The overall line's room: the most it has taken at this width, two lines at
 * least. It wraps and unwraps as a job's pod starts and settles, and the page
 * above or below it jumped 15 px every few seconds.
 */
function useHeldRoom() {
  const box = useRef<HTMLSpanElement>(null);
  const content = useRef<HTMLSpanElement>(null);
  const [room, setRoom] = useState<number | undefined>(undefined);
  useLayoutEffect(() => {
    const outer = box.current;
    const inner = content.current;
    if (!outer || !inner) return;
    let width = -1;
    let most = 0;
    const measure = () => {
      if (outer.clientWidth !== width) {
        width = outer.clientWidth;
        most = 0;
      }
      const line = parseFloat(getComputedStyle(outer).lineHeight);
      most = Math.max(
        most,
        inner.offsetHeight,
        Number.isFinite(line) ? 2 * line : 0
      );
      setRoom(most > 0 ? most : undefined);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(outer);
    observer.observe(inner);
    return () => observer.disconnect();
  }, []);
  return [box, content, room] as const;
}

/** Compare the age and last-known clock the row draws. The full HPA object is only for the peek. */
function sameRows(held: Attention, live: Attention, t: T): boolean {
  const drawn = (item: AttentionItem, other: AttentionItem) => ({
    ...item,
    autoscaler: undefined,
    since:
      item.since && item.since !== other.since
        ? formatAge(item.since, t)
        : item.since,
    lastKnown: item.lastKnown && formatWhen(item.lastKnown.at, "clock"),
  });
  const match = (before: AttentionItem[], after: AttentionItem[]) =>
    before.length === after.length &&
    before.every((item, i) => {
      const next = after[i];
      if (item === next) return true;
      if (item.key !== next.key) return false;
      const left = drawn(item, next);
      return replaceEqualDeep(left, drawn(next, item)) === left;
    });
  return (
    held === live ||
    (held.total === live.total &&
      match(held.items, live.items) &&
      match(held.unconfirmed, live.unconfirmed) &&
      replaceEqualDeep(held.checks, live.checks) === held.checks)
  );
}

/** Focus on nothing in particular: the page itself, or the scroller a click on its canvas lands in. */
function holdsNoControl(active: Element | null) {
  return active === document.body || active?.id === "main-content";
}

export function AttentionPanel({
  attention: live,
  pods,
  podsUnlisted = [],
  podsUnread,
  nodes,
  nodesKnown,
  refreshFailing = false,
  answeredAt,
}: {
  attention: Attention;
  /** The overview's own read is failing: every row is the last one that answered. */
  refreshFailing?: boolean;
  /** When the overview last answered: the time a row kept by `refreshFailing` is last known at. */
  answeredAt?: number;
  /** `null` when no pod list in scope answered: no count to state. */
  pods: Census<PodComposition> | null;
  /** The pods `pods` counts short of serving that no row names. */
  podsUnlisted?: ReasonCount[];
  /** Where the pods went unread, said beside whatever was counted. */
  podsUnread: readonly OverviewUnread[];
  nodes: NodeSummary[];
  /** False when the node list was refused: the "N nodes ready" half of the
   *  summary is unknown, not "0 of 0", so it is left off. */
  nodesKnown: boolean;
}) {
  const t = useT();
  useShareSection("overview-problems", () =>
    attentionShare(live, t, refreshFailing, answeredAt)
  );
  useShareSection("overview-unchecked", () => uncheckedShare(live, t));
  // Rows reordered under a resting pointer every few seconds during an
  // incident; what is drawn waits for the pointer to leave the list.
  const pointed = usePointerOnTable();
  const [held, setHeld] = useState(live);
  if (!pointed && held !== live) setHeld(live);
  const attention = pointed ? held : live;
  const waiting = pointed && !sameRows(held, live, t);
  const { items, total, complete, worst } = attention;
  const expanded = useAttentionExpanded((state) => state.expanded);
  const setExpanded = useAttentionExpanded((state) => state.setExpanded);
  const lines = attentionLines(items);
  const head = capped(lines);
  const shown = expanded ? lines : head;
  const hidden = lines
    .slice(shown.length)
    .flatMap((line) => (line.at === "item" ? [line.item] : []));
  const cut = total - items.length;
  const unchecked = attention.checks.filter((check) => check.state !== "read");
  const readyNodes = nodes.filter((n) => n.ready).length;
  const down = pods ? notRunning(pods.read, t) : [];
  // The Workloads card counts these crash-looping, not Running: said here, so
  // the two numbers for one moment read as one.
  const between = pods ? readyBetweenCrashes(pods.read) : 0;
  const nodesLine =
    nodesKnown &&
    t("count", "nodesReady", {
      n: readyNodes,
      of: t("count", "ofNodes", { n: nodes.length }),
    });
  const whole = complete && !refreshFailing;
  const summaryRole: StatusRole = worst ?? (whole ? "ok" : "neutral");
  const [overallBox, overallContent, overallRoom] = useHeldRoom();
  const rowsRef = useRef<HTMLDivElement>(null);
  useMeasuredColumns(rowsRef);
  useEffect(() => {
    const enter = (event: KeyboardEvent) => {
      if (
        event.key !== "ArrowDown" ||
        event.defaultPrevented ||
        event.altKey ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        !holdsNoControl(document.activeElement)
      )
        return;
      const first = openRows(rowsRef.current)[0];
      const top = first?.getBoundingClientRect().top;
      if (top === undefined || top < 0 || top > window.innerHeight) return;
      event.preventDefault();
      first.focus();
    };
    window.addEventListener("keydown", enter);
    return () => window.removeEventListener("keydown", enter);
  }, []);

  return (
    <Section>
      <SectionHeader
        title={t("action", "needsAttention")}
        count={
          total > 0
            ? t("count", whole ? "worstFirst" : "worstFirstPartial", {
                n: formatCount(total),
              })
            : whole
              ? t("cluster", "attentionNothing")
              : t("cluster", "attentionNoneFound")
        }
        actions={
          <span
            role="status"
            data-testid="attention-waiting"
            className={cn(
              "whitespace-nowrap text-caption text-info",
              !waiting && "invisible"
            )}
          >
            {waiting && t("cluster", "attentionWaiting")}
          </span>
        }
      />
      <div
        ref={rowsRef}
        className={ROWS}
        data-testid="attention-rows"
        {...{ [ANCHOR_ROWS]: "", [HOLD_ATTRIBUTE]: "" }}
      >
        {unchecked.length + attention.unconfirmed.length > 0 && (
          <div
            className="col-span-full mb-1 border-b border-hair pb-1.5"
            data-testid="attention-unchecked"
          >
            <p className="px-1.5 pb-0.5 text-caption text-fg-fnt">
              {t("cluster", "attentionNotChecked")}
            </p>
            <ul className="grid grid-cols-[10px_max-content_minmax(0,1fr)] gap-x-2.5 px-1.5">
              {attention.unconfirmed.map((item) => (
                <UnconfirmedRow key={item.key} item={item} />
              ))}
              {unchecked.map((check) => (
                <CheckRow key={checkKey(check)} check={check} />
              ))}
            </ul>
          </div>
        )}
        {shown.map((line) =>
          line.at === "item" ? (
            <AttentionRow
              key={line.item.key}
              item={line.item}
              under={line.under}
              sameCause={line.under === "workload" && line.sameCause}
              stale={refreshFailing || itemIsStale(attention, line.item)}
              answeredAt={refreshFailing ? answeredAt : undefined}
            />
          ) : line.at === "shut" ? (
            <ShutRow
              key={`shut/${line.head.key}`}
              head={line.head}
              members={line.members}
            />
          ) : (
            <UnservedRow
              key={`unserved/${line.className}`}
              className={line.className}
              members={line.members}
            />
          )
        )}
        {(hidden.length + cut > 0 || head.length < shown.length) && (
          <MoreRows
            hidden={hidden}
            cut={cut}
            onExpand={() => setExpanded(true)}
            onCollapse={
              head.length < shown.length ? () => setExpanded(false) : undefined
            }
          />
        )}
        {/* What is fine gets one muted line after the rows, never a panel of
         *  green checkmarks competing with them. Its dot is the list's
         *  verdict: green only when everything named was read clean. */}
        <div className={cn(ROW, "items-start")} data-testid="attention-summary">
          <span
            className={cn(
              "mt-[4.5px] h-[7px] w-[7px] justify-self-center rounded-full",
              ROLE_DOT[summaryRole]
            )}
            aria-hidden="true"
          />
          <span
            data-col="2"
            className={cn(
              "truncate font-mono font-medium text-fg-mut",
              REASON_CELL
            )}
          >
            {t("cluster", SUMMARY_LABEL[summaryRole])}
          </span>
          {/* Every count stays whole with its words, and the line breaks
              between them; the words that change what the counts mean come
              after and are never cut either. */}
          <span
            ref={overallBox}
            className="col-span-4 min-w-0 text-fg-fnt"
            style={{ minHeight: overallRoom }}
            data-testid="attention-overall"
          >
            <span ref={overallContent} className="block">
              {pods && (
                <span className="whitespace-nowrap">
                  {t("count", "podsReady", {
                    n: formatCount(pods.read.ready),
                    of: t("count", "ofPods", { n: podTotal(pods.read) }),
                  })}
                  {between > 0 && ","}
                </span>
              )}
              {between > 0 && (
                <>
                  {" "}
                  <span className="whitespace-nowrap">
                    {t("count", "readyBetweenCrashes", { n: between })}
                  </span>
                </>
              )}
              {down.length > 0 && (
                <span data-testid="attention-overall-details">
                  {down.map((segment, index) => (
                    <Fragment key={index}>
                      {" "}
                      <span className="whitespace-nowrap">
                        {index === 0 && "("}
                        {segment}
                        {index === down.length - 1 ? ")" : ","}
                      </span>
                    </Fragment>
                  ))}
                </span>
              )}
              {nodesLine && (
                <>
                  {pods && " "}
                  <span className="whitespace-nowrap">
                    {pods && "·\u00a0"}
                    {nodesLine}
                  </span>
                </>
              )}
              {pods && podsUnlisted.length > 0 && (
                <span
                  className="mt-0.5 flex items-center gap-1"
                  data-testid="attention-unlisted"
                  title={t("cluster", "podsUnlistedHint")}
                >
                  <Info className="h-2.5 w-2.5 flex-none" aria-hidden="true" />
                  <span>
                    {t("cluster", "podsUnlisted", {
                      list: podsUnlisted
                        .map(({ reason, count }) =>
                          reason === "Failed"
                            ? t("count", "failedInJobRows", { n: count })
                            : reason === "Replaced"
                              ? t("count", "replacedInRows", { n: count })
                              : `${count} ${reason}`
                        )
                        .join(" · "),
                    })}
                  </span>
                </span>
              )}
              {(!pods || podsUnread.length > 0) && (
                <>
                  {(pods || nodesLine) && " "}
                  <UnreadMark unread={podsUnread}>
                    <Prose
                      text={t("cluster", "podsNotCounted", {
                        where: unreadWhere(podsUnread, t),
                      })}
                    />
                  </UnreadMark>
                </>
              )}
            </span>
          </span>
        </div>
      </div>
    </Section>
  );
}

/** The panel while this scope's own answer is on its way: the last scope's would be the wrong list. */
export function AttentionPending() {
  const t = useT();
  return (
    <Section>
      <SectionHeader title={t("action", "needsAttention")} />
      <Reading className="px-1.5 py-[5px] text-xs text-fg-mut">
        {t("cluster", "attentionStillReading")}
      </Reading>
    </Section>
  );
}

/** The first load, in the panels' own order and heights: Needs attention, Workloads, Scheduler headroom, Nodes. */
export function OverviewSkeleton() {
  const t = useT();
  return (
    <div
      className="flex flex-col gap-[22px]"
      role="status"
      aria-busy="true"
      aria-label={t("action", "readingEllipsis")}
    >
      <Section>
        <SectionHeader title={t("action", "needsAttention")} />
        <div className="flex flex-col gap-2 px-1.5 py-1">
          <Skeleton className="h-3.5 w-3/5" />
          <Skeleton className="h-3.5 w-2/5" />
          <Skeleton className="h-3.5 w-1/2" />
        </div>
      </Section>
      <Section>
        <SectionHeader title={t("nav", "workloads")} />
        <div className="flex flex-col gap-3 px-1.5 py-1">
          <Skeleton className="h-2 w-full" />
          <div className="flex gap-6">
            <Skeleton className="h-3.5 w-24" />
            <Skeleton className="h-3.5 w-24" />
            <Skeleton className="h-3.5 w-24" />
          </div>
        </div>
      </Section>
      <Section>
        <SectionHeader title={t("cluster", "schedulerHeadroom")} />
        <div className="flex flex-col gap-3 px-1.5 py-1">
          <Skeleton className="h-2 w-full" />
          <Skeleton className="h-2 w-full" />
        </div>
      </Section>
      <Section>
        <SectionHeader title="Nodes" />
        <div className="flex flex-col gap-2 px-1.5 py-1">
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-full" />
        </div>
      </Section>
    </div>
  );
}

const isPermission = (entry: Unread) => entry.code === ERROR_CODES.PERMISSION;

/** Words about where a kind went unread, behind the mark of why: refused or failed. */
function UnreadMark({
  unread,
  children,
}: {
  unread: readonly Unread[];
  children: React.ReactNode;
}) {
  const refused = unread.every(isPermission);
  const Icon = refused ? Lock : TriangleAlert;
  return (
    <span title={unread.find((entry) => entry.message)?.message}>
      <Icon
        className={cn(
          "mr-1 inline-block h-2.5 w-2.5 align-[-1px]",
          "text-warn"
        )}
        aria-hidden="true"
      />
      {children}
    </span>
  );
}

/** Composition of what this scope is made of. */
export function WorkloadsPanel({
  overview,
  scope,
}: {
  overview: ClusterOverview;
  scope: string;
}) {
  const t = useT();
  const { problemsTruncated } = overview;
  useShareSection("overview-workloads", () => workloadsShare(overview, t));

  return (
    <Section>
      <SectionHeader
        title={t("nav", "workloads")}
        count={
          problemsTruncated > 0
            ? `${scope} · +${t("count", "unrankedProblems", {
                n: problemsTruncated,
              })}`
            : scope
        }
      />
      <div className="grid grid-cols-4 gap-[22px]">
        {workloadCards(overview, t).map((card) => {
          const partial = card.total !== null && card.unread.length > 0;
          const unread = card.unread.length > 0;
          const note = unread ? (
            <UnreadMark unread={card.unread}>
              {partial ? (
                parts(t("cluster", "notReadWhere"), {
                  where: (
                    <span className="inline-block max-w-full">
                      {unreadWhere(card.unread, t)}
                    </span>
                  ),
                })
              ) : (
                <Prose text={unreadWhere(card.unread, t)} />
              )}
            </UnreadMark>
          ) : undefined;
          return (
            <div
              key={card.kind}
              data-unread={unread ? "" : undefined}
              className={cn(
                unread && "[&>div>div]:opacity-60 [&>div>div]:grayscale"
              )}
            >
              <Composition
                total={card.total}
                label={
                  card.total === 1 ? card.kind : getDisplayPlural(card.kind)
                }
                emptyMessage={t(
                  "empty",
                  partial ? "noneWhereRead" : "noneInScope"
                )}
                segments={card.segments}
                note={note}
                unreadLegend={
                  unread && !card.unread.every(isPermission)
                    ? t("empty", "notReadFault")
                    : undefined
                }
              />
            </div>
          );
        })}
      </div>
    </Section>
  );
}

function PressureRow({
  label,
  pressure,
  ratio: format,
}: {
  label: string;
  pressure: ResourcePressure;
  ratio: (pressure: ResourcePressure) => Ratio;
}) {
  const share =
    pressure.allocatable > 0 ? pressure.requested / pressure.allocatable : 0;
  const usedShare =
    pressure.allocatable > 0 && pressure.usage != null
      ? pressure.usage / pressure.allocatable
      : null;
  const tight = share >= PRESSURE_WARN;
  const { used, total, unit } = format(pressure);

  return (
    <div className="grid grid-cols-[92px_minmax(0,1fr)_150px] items-center gap-3 px-1.5 py-1">
      <span className="text-caption text-fg-mut">{label}</span>
      <span className="relative h-[5px] overflow-hidden rounded-[3px] bg-sel">
        <span
          className={cn(
            "absolute inset-y-0 left-0 rounded-[3px]",
            tight ? "bg-warn" : "bg-info"
          )}
          style={{ width: `${Math.min(100, share * 100)}%` }}
        />
        {/* Live usage is a tick, not a second bar: it is context for the
         *  reserved number, not a competing metric. */}
        {usedShare != null && (
          <span
            className="absolute inset-y-0 w-0.5 bg-fg-mid"
            style={{ left: `${Math.min(100, usedShare * 100)}%` }}
          />
        )}
      </span>
      <span className="text-right font-mono text-caption text-fg-mut">
        {used}
        <Unit>/</Unit>
        {total}
        <Unit>{unit}</Unit> ·{" "}
        {allocatedPercent(pressure.requested, pressure.allocatable) ?? 0}
        <Unit>%</Unit>
      </span>
    </div>
  );
}

export function SchedulerPanel({
  scheduler,
  metricsAvailable,
  scoped = false,
}: {
  scheduler: SchedulerPressure;
  metricsAvailable: boolean;
  /** A namespace scope is active: the headroom is still the whole cluster's. */
  scoped?: boolean;
}) {
  const t = useT();
  useShareSection("overview-scheduler", () => schedulerShare(scheduler, t));
  return (
    <Section>
      {/* Naming the denominator matters: people read a low bar as "room to
       *  spare" and then wonder why the next pod sits Pending. */}
      <SectionHeader
        title={t("cluster", "schedulerHeadroom")}
        count={[
          scoped && t("cluster", "headroomClusterWide"),
          t(
            "cluster",
            metricsAvailable ? "headroomLegend" : "headroomLegendNoMetrics"
          ),
        ]
          .filter(Boolean)
          .join(" · ")}
      />
      <div>
        <PressureRow label="CPU" pressure={scheduler.cpu} ratio={cpuRatio} />
        <PressureRow
          label={t("columns", "memory")}
          pressure={scheduler.memory}
          ratio={memoryRatio}
        />
      </div>
    </Section>
  );
}

function NodeRow({ node }: { node: NodeSummary }) {
  const t = useT();
  const navigate = useNavigate();
  const open = () =>
    navigate(objectLink({ kind: ResourceType.Node, name: node.name })!);
  return (
    <div
      role="link"
      tabIndex={0}
      onClick={(event) => {
        if ((event.target as HTMLElement).closest("a")) return;
        open();
      }}
      onKeyDown={(event) => event.key === "Enter" && open()}
      className="grid cursor-pointer grid-cols-[7px_minmax(0,1fr)_auto] items-center gap-2.5 rounded-[5px] px-1.5 py-[5px] text-xs hover:bg-hover"
    >
      <span
        className={cn(
          "h-[7px] w-[7px] rounded-full",
          node.ready ? "bg-ok" : "bg-err"
        )}
        aria-hidden="true"
      />
      <span className="flex min-w-0 items-baseline gap-2">
        <ResourceRef
          kind={ResourceType.Node}
          name={node.name}
          showKind={false}
          opens="page"
        />
        {node.roles.map((role) => (
          <span key={role} className="text-caption text-fg-fnt">
            {role}
          </span>
        ))}
        {!node.schedulable && (
          <span className="text-caption text-warn">cordoned</span>
        )}
        {!node.ready && <span className="text-caption text-err">NotReady</span>}
      </span>
      <span className="text-right font-mono text-caption text-fg-mut">
        {node.podCount === null ? (
          <span className="font-sans text-fg-fnt">
            {t("empty", "podsNotReadLower")}
          </span>
        ) : (
          <>
            {node.podCount}
            {node.podCapacity != null && (
              <>
                <Unit>/</Unit>
                {node.podCapacity}
              </>
            )}
            <Unit>
              {" "}
              {t("count", "podNoun", {
                n: node.podCapacity ?? node.podCount,
              })}
            </Unit>
          </>
        )}
      </span>
    </div>
  );
}

export function NodesPanel({
  nodes,
  version,
}: {
  nodes: NodeSummary[];
  /** Server version, shown here rather than in a page title of its own. */
  version?: string;
}) {
  const t = useT();
  useShareSection("overview-nodes", () => nodesShare(nodes, version, t));
  // Rendered in full, unlike the problems list: node counts are bounded in
  // practice, and a "+N more" would hide the node someone opened this panel
  // to find.
  return (
    <Section>
      <SectionHeader
        title="Nodes"
        count={
          version ? `${nodes.length} · Kubernetes ${version}` : nodes.length
        }
      />
      <div>
        {nodes.map((node) => (
          <NodeRow key={node.name} node={node} />
        ))}
      </div>
    </Section>
  );
}

export function WarningsPanel({
  warnings,
  short,
}: {
  warnings: WarningGroup[];
  /** Where an events list failed or was cut short, and which: the rows
   *  are then only part. */
  short: readonly EventsShort[];
}) {
  const t = useT();
  useShareSection("overview-warnings", () => warningsShare(warnings, short, t));
  const unread = warningsUnread(short, t);
  if (unread.length === 0 && warnings.length === 0) return null;

  return (
    <Section>
      <SectionHeader
        title={t("cluster", "warningEvents")}
        count={t("cluster", "warningEventsScope")}
      />
      {unread.map(({ check, said }) => (
        <p key={checkKey(check)} className="py-1 text-xs text-fg-mut">
          <UnreadMark unread={check.unread}>{said}</UnreadMark>
        </p>
      ))}
      {warnings.length > 0 && (
        <SectionBody>
          {warnings.map((warning) => (
            <WarningRow
              key={`${warning.reason}/${warning.uid ?? "now"}`}
              warning={warning}
            />
          ))}
        </SectionBody>
      )}
    </Section>
  );
}

/** What a warning's object is drawn as: a link only where it still holds its name or nobody checked. */
const PAST_OF: Record<Incarnation, Past | null> = {
  current: null,
  unchecked: null,
  earlier: "earlier",
  gone: "gone",
};

function WarningRow({ warning }: { warning: WarningGroup }) {
  const t = useT();
  // Every row here is a Warning, so severity owns the colour outright and the
  // family mark contributes only shape.
  const { Icon } = eventReasonMark(warning.reason);
  // `showKind` stays on: nothing beside this name says the kind.
  const { crdFor: crdOf } = useCrdIndex();
  const subject =
    warning.objectKind && warning.objectName
      ? refOfNamed(
          {
            kind: warning.objectKind,
            group: groupNamed(warning.objectKind, warning.objectApiVersion),
            name: warning.objectName,
            namespace: warning.namespace,
          },
          crdOf
        )
      : null;
  const past = PAST_OF[warning.incarnation];

  return (
    <div className="grid grid-cols-[260px_minmax(0,1fr)_46px] items-baseline gap-2.5 px-1.5 py-[5px] text-xs">
      {/* 260px holds FailedComputeMetricsReplicas and its count whole. */}
      <span className="inline-flex min-w-0 items-baseline gap-1 font-mono font-medium text-warn">
        <Icon
          className="h-2.5 w-2.5 flex-none self-center"
          aria-hidden="true"
        />
        <span className="truncate" title={warning.reason}>
          {warning.reason}
        </span>
        {(warning.count > 1 || (warning.count > 0 && warning.older)) && (
          <span className="flex-none">
            <Unit>×{warning.count}</Unit>
          </span>
        )}
        {warning.older && (
          <span
            className="flex-none font-sans font-normal"
            title={olderHint(warning, t)}
            data-testid="warning-older"
          >
            <Unit>{olderWords(warning, t)}</Unit>
          </span>
        )}
      </span>
      <span
        className={SAID}
        title={warning.sample ? withoutCredentials(warning.sample) : undefined}
        data-testid="warning-said"
      >
        {subject && past ? (
          <PastObjectRef
            kind={subject.kind}
            name={subject.name}
            crd={subject.crd}
            namespace={subject.namespace}
            past={past}
          />
        ) : subject ? (
          <ResourceRef
            kind={subject.kind}
            name={subject.name}
            namespace={subject.namespace}
            crd={subject.crd}
            className="max-w-full"
          />
        ) : null}
        {subject && warning.sample && " "}
        {warning.sample && (
          <span className="text-fg-fnt">
            {/* Names in the message are resolved against `subject`; a group
             *  carrying only a `"Kind/name"` string and no namespace leaves
             *  them nothing to resolve against. */}
            <ResourceMessage
              message={warning.sample}
              subject={subject ?? undefined}
            />
          </span>
        )}
      </span>
      <span className="text-right text-caption text-fg-fnt">
        <RealtimeAge timestamp={warning.lastSeen} />
      </span>
    </div>
  );
}
