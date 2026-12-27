import { createContext, useCallback, useContext, useMemo } from "react";

import { DataTable } from "@/components/ui/data-table";
import type { ColumnDef } from "@/components/ui/table-features";
import { None } from "@/components/ui/none";
import { RealtimeAge } from "@/components/ui/realtime";
import { ResourceMessage } from "@/components/object/ResourceMessage";
import { ResourceRef } from "@/components/object/ResourceRef";
import { ReasonText } from "@/components/object/ReasonText";
import type { EventInfo } from "@/generated/types";
import { columnHeader } from "@/i18n/column-header";
import { eventReasonMark } from "@/lib/event-reason";
import { withoutCredentials } from "@/lib/hints";
import { cn, formatDate } from "@/lib/utils";
import { widestText } from "@/lib/text-width";
import { fontScale } from "@/lib/theme";
import { crdFor, hrefOf, objectLink } from "@/lib/links";
import type { PeekTarget } from "@/hooks/usePeek";
import type { CrdLookup } from "@/hooks/useCrdIndex";
import { eventLanding } from "../../-object/attachment";
import { PastObjectRef } from "../../-object/PastObjectRef";
import {
  involvedNamespace,
  namedOf,
  refOfNamed,
  type Past,
} from "@/lib/event-incarnation";
import { tallyOf } from "@/lib/event-stories";
import { sayWords } from "@/i18n/say";
import { useT } from "@/i18n/useT";
import { useRowMenu } from "../../-list/useRowMenu";
import { useHeldRows } from "../../-list/held-rows";
import { HeldUpdates } from "../../-list/HeldUpdates";
import { AGE_CELL_PX, AGE_LABEL, ageOrder } from "../../-list/columns";
import { AgeHeader } from "@/components/ui/sortable-header";

const subjectOf = (event: EventInfo) => ({
  kind: event.involvedObject.kind,
  name: event.involvedObject.name,
  namespace: involvedNamespace(event),
});

function ReasonCell({ row }: { row: { original: EventInfo } }) {
  const event = row.original;
  const isWarning = event.type === "Warning";
  const { family, Icon } = eventReasonMark(event.reason ?? null);
  return (
    <span
      className={cn(
        "inline-flex min-w-0 max-w-full items-baseline gap-1.5 font-mono font-medium",
        isWarning ? "text-warn" : "text-fg-mut"
      )}
      title={event.reason ?? undefined}
    >
      <span
        className={cn(
          "w-2.5 flex-none text-center text-micro",
          isWarning ? "text-warn" : "text-fg-fnt"
        )}
        aria-hidden="true"
      >
        {isWarning ? "▲" : "●"}
      </span>
      <span className="sr-only">
        {event.type}
        {family ? `, ${family}` : ""}:{" "}
      </span>
      <Icon
        className="mt-[3px] h-2.5 w-2.5 flex-none self-start"
        aria-hidden="true"
      />
      {event.reason ? <ReasonText reason={event.reason} /> : <None />}
    </span>
  );
}

const landingOf = (event: EventInfo) => eventLanding(namedOf(event), event);

type PastOf = (event: EventInfo) => Past | undefined;

const NO_PAST: PastOf = () => undefined;
const PastRows = createContext<PastOf>(NO_PAST);
const Crds = createContext<CrdLookup>(() => null);

/** A link to where the Event belongs; the row's whitespace is the peek. The glyph alone says the kind, on every row. */
function ObjectCell({ row }: { row: { original: EventInfo } }) {
  const pastOf = useContext(PastRows);
  const subject = refOfNamed(namedOf(row.original), useContext(Crds));
  const landing = landingOf(row.original);
  const past = pastOf(row.original);
  if (past)
    return (
      <PastObjectRef
        kind={subject.kind}
        name={subject.name}
        crd={subject.crd}
        namespace={subject.namespace}
        showKind={false}
        past={past}
        fit
      />
    );
  return (
    <ResourceRef
      kind={subject.kind}
      name={subject.name}
      namespace={subject.namespace}
      crd={subject.crd}
      showKind={false}
      linkOptions={landing}
      opens={landing ? "page" : "peek"}
    />
  );
}

function NamespaceCell({ row }: { row: { original: EventInfo } }) {
  return (
    <span className="font-mono text-fg-mut">{row.original.namespace}</span>
  );
}

function MessageCell({ row }: { row: { original: EventInfo } }) {
  const event = row.original;
  return (
    <span
      className="text-fg-fnt"
      title={event.message ? withoutCredentials(event.message) : undefined}
    >
      {event.message ? (
        <ResourceMessage
          message={event.message}
          subject={subjectOf(event)}
          oneLine
        />
      ) : (
        <None />
      )}
    </span>
  );
}

/** Beside a count the cluster did not report, a count of one is still an answer. */
export function CountCell({ row }: { row: { original: EventInfo } }) {
  const t = useT();
  const { count } = row.original;
  const tally = tallyOf(row.original);
  return (
    <span
      className="font-mono text-caption text-fg-fnt"
      title={tally ? sayWords(tally, t) : undefined}
    >
      {count === null ? <None /> : `×${Math.max(1, count)}`}
    </span>
  );
}

function AgeCell({ row }: { row: { original: EventInfo } }) {
  const at = row.original.lastTimestamp;
  return (
    <span className="text-fg-fnt" title={formatDate(at) ?? undefined}>
      {at ? <RealtimeAge timestamp={at} /> : <None />}
    </span>
  );
}

/** The severity mark and the family glyph, the gaps after each, and a cell's padding. */
const reasonCellPx = (reasons: readonly string[]) =>
  widestText(reasons, "mono", 7.2) + (10 + 6 + 10 + 6 + 20) * fontScale();

/** What a cluster writes all day, held on one line wherever the table has room for it. */
const COMMON_REASONS = [
  "SuccessfulCreate",
  "SuccessfulDelete",
  "FailedScheduling",
  "ScalingReplicaSet",
] as const;

/** Past this many glyphs a reason is a sentence, and wraps between its words rather than widening the column. */
const ONE_LINE_REASON = 32;

/** The reasons the table holds, each whole on one line, beside the common ones. */
const reasonsOf = (rows: readonly EventInfo[]) => [
  ...COMMON_REASONS,
  ...new Set(
    rows.flatMap((event) =>
      event.reason && event.reason.length <= ONE_LINE_REASON
        ? [event.reason]
        : []
    )
  ),
];

/** The longest word in a reason Kubernetes writes: a narrower column wraps between words and never inside one. */
const LONGEST_REASON_WORD = ["Unschedulable"] as const;

/** A cell's padding and a message's opening words: more than "Conta…", and little enough that a common reason keeps its one line. */
const messageCellPx = () =>
  widestText(["Back-off restart"], "sans", 6.5) + 20 * fontScale();

/** The kind glyph and its gap, a cell's padding, and 15 glyphs: `checkout-…xl4m8`, a name's first part and its generated end. */
const OBJECT_CELL_PX = Math.ceil(10 + 4 + 20 + 15 * 7.2);
const objectCellPx = () => Math.ceil(OBJECT_CELL_PX * fontScale());

const REASON: ColumnDef<EventInfo> = {
  id: "reason",
  size: 210,
  accessorFn: (event) => event.reason ?? "",
  enableSorting: false,
  meta: {
    floor: () => reasonCellPx(LONGEST_REASON_WORD),
    ideal: (_t, rows: readonly EventInfo[]) => reasonCellPx(reasonsOf(rows)),
  },
  header: columnHeader("columns", "reason"),
  cell: ReasonCell,
};
const OBJECT: ColumnDef<EventInfo> = {
  id: "object",
  size: 240,
  meta: { floor: objectCellPx },
  accessorFn: (event) =>
    `${event.involvedObject.kind}/${event.involvedObject.name}`,
  enableSorting: false,
  header: columnHeader("columns", "object"),
  cell: ObjectCell,
};
const NAMESPACE: ColumnDef<EventInfo> = {
  id: "namespace",
  size: 140,
  accessorKey: "namespace",
  enableSorting: false,
  header: columnHeader("columns", "namespace"),
  cell: NamespaceCell,
};
const MESSAGE: ColumnDef<EventInfo> = {
  id: "message",
  size: 560,
  meta: { floor: messageCellPx },
  accessorFn: (event) => event.message ?? "",
  enableSorting: false,
  header: columnHeader("columns", "message"),
  cell: MessageCell,
};
const COUNT: ColumnDef<EventInfo> = {
  id: "count",
  size: 70,
  accessorFn: (event) => event.count ?? 0,
  enableSorting: false,
  enableGlobalFilter: false,
  header: columnHeader("columns", "eventCount"),
  cell: CountCell,
};
const AGE: ColumnDef<EventInfo> = {
  id: "age",
  size: 80,
  accessorFn: (event) => ageOrder(event.lastTimestamp),
  sortUndefined: "last",
  sortDescFirst: false,
  enableGlobalFilter: false,
  meta: { floor: () => Math.ceil(AGE_CELL_PX * fontScale()), label: AGE_LABEL },
  header: AgeHeader,
  cell: AgeCell,
};

const EVERY_NAMESPACE = [REASON, OBJECT, NAMESPACE, MESSAGE, COUNT, AGE];
const ONE_NAMESPACE = [REASON, OBJECT, MESSAGE, COUNT, AGE];

/** The columns as the layout reads them, for a test that lays the table out at a window's width. */
// oxlint-disable-next-line react-refresh/only-export-components
export const EVENT_COLUMNS = {
  everyNamespace: EVERY_NAMESPACE,
  oneNamespace: ONE_NAMESPACE,
  objectPx: OBJECT_CELL_PX,
  messagePx: messageCellPx,
};

const uidOf = (event: EventInfo) => event.uid;

/** The object's Events tab where its page has one, the Event's own page otherwise. */
function hrefOfEvent(event: EventInfo, pastOf: PastOf): string {
  const landing = pastOf(event) ? undefined : landingOf(event);
  const link = landing
    ? objectLink(subjectOf(event), landing)
    : objectLink({
        kind: "Event",
        name: event.name,
        namespace: event.namespace,
      });
  return link ? hrefOf(link) : "";
}

/** The object's peek, as its link in the row opens it; none for a namesake no CRD here defines. */
function peekOfEvent(
  event: EventInfo,
  pastOf: PastOf,
  crdOf: CrdLookup
): PeekTarget | null {
  const ref = refOfNamed(namedOf(event), crdOf);
  if (pastOf(event) || ref.crd === null) return null;
  return { ...subjectOf(event), crd: crdFor(ref), via: landingOf(event)?.via };
}

const Waiting = createContext<{ n: number; show: () => void }>({
  n: 0,
  show: () => {},
});

/** Reads the count through context, so a batch held back redraws this button and not the table. */
function ShowWaiting() {
  const { n, show } = useContext(Waiting);
  return <HeldUpdates n={n} onShow={show} />;
}

const SHOW_WAITING = <ShowWaiting />;
const NO_QUICK_ACTIONS: never[] = [];

/**
 * The All events view: a table that draws only the rows on screen, and holds
 * still while `held` so a click lands on the row it aimed at.
 */
export function EventsTable({
  events,
  crdOf,
  past = NO_PAST,
  showNamespace,
  emptyMessage,
  question,
  held,
  cutAt,
}: {
  events: EventInfo[];
  /** The cluster's CRDs: a row about a custom kind opens that kind, never a built-in of its name. */
  crdOf: CrdLookup;
  /** Where a row's object does not hold its name now: such a row links to no object. */
  past?: PastOf;
  showNamespace: boolean;
  emptyMessage: string;
  /** The read stopped at this many events, so older ones are not listed. */
  cutAt?: number;
  /** What the rows answer; a new one is drawn at once, held or not. */
  question: string;
  held: boolean;
}) {
  const { shown, waiting, show } = useHeldRows(
    events,
    held && events.length > 0,
    question,
    uidOf
  );
  const rowHref = useCallback(
    (event: EventInfo) => hrefOfEvent(event, past),
    [past]
  );
  const rowPeek = useCallback(
    (event: EventInfo) => peekOfEvent(event, past, crdOf),
    [past, crdOf]
  );
  const rowMenu = useRowMenu<EventInfo>({
    kind: "Event",
    getRowHref: rowHref,
    getRowPeek: rowPeek,
  });
  const waitingValue = useMemo(() => ({ n: waiting, show }), [waiting, show]);
  const table = useMemo(
    () => (
      <DataTable
        columns={showNamespace ? EVERY_NAMESPACE : ONE_NAMESPACE}
        data={shown}
        fill
        getRowId={uidOf}
        getRowHref={rowHref}
        getRowPeek={rowPeek}
        onRowMenu={rowMenu.open}
        pageKeys
        rowLabel="events"
        widthsKey="events-feed"
        emptyMessage={emptyMessage}
        cutAt={cutAt}
        toolbar={SHOW_WAITING}
      />
    ),
    [showNamespace, shown, emptyMessage, cutAt, rowMenu.open, rowHref, rowPeek]
  );
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <Crds.Provider value={crdOf}>
        <PastRows.Provider value={past}>
          <Waiting.Provider value={waitingValue}>{table}</Waiting.Provider>
        </PastRows.Provider>
      </Crds.Provider>
      {rowMenu.element(NO_QUICK_ACTIONS)}
    </div>
  );
}
