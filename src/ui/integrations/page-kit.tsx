/**
 * The chrome three vendor pages draw the same way, and only that.
 *
 * Traefik, Argo CD and Flux answer three unrelated questions in the same
 * three shapes: a row that is one line until it is asked to open, a finding
 * under it in the controller's own words, and a fixed-order chain drawn left
 * to right with the columns labelled. Those are the app's vocabulary for
 * "ordered by trouble", not any one vendor's, and a third copy of the
 * chevron-and-severity-border markup is how the three pages start disagreeing
 * about what red means.
 *
 * Nothing here decides what a row says: the status word, the findings, the
 * ordering and every sentence in them are each vendor's own.
 */

import { Alert } from "@/components/ui/alert";
import { Eyebrow } from "@/components/ui/states";
import {
  Children,
  cloneElement,
  Fragment,
  isValidElement,
  useId,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { AlertTriangle, ChevronRight, Search } from "lucide-react";

import { Input } from "@/components/ui/input";
export { OutLink } from "@/components/ui/out-link";
import { Section } from "@/components/ui/section";
import { failedWithNothing } from "./kit";
import { Spinner } from "@/components/ui/spinner";
import { Unknown } from "@/components/ui/unknown";
import { StaleRows } from "@/components/ui/stale-rows";
import { cn } from "@/lib/utils";
import { withoutCredentials } from "@/lib/hints";
import { CopyableValue } from "@/components/ui/copyable-value";
import { ObjectLink, ResourceRef } from "@/components/object/ResourceRef";
import { useShareSection } from "@/components/share/screen-share";
import { useSearchParam } from "@/hooks/useSearchParam";
import { useT, type T as Translator } from "@/i18n/useT";
import { parts } from "@/i18n/parts";
import { iconSvg } from "@/lib/icon-svg";
import { objectLink } from "@/lib/links";
import type { ReportFinding } from "@/lib/report";
import { ORDER, slugOf, type PlacedSection } from "@/lib/report-parts";
import { TONE_TEXT } from "@/lib/tone";

/**
 * How a list registers what it draws for Share: a title for the section (and
 * its id, when the title alone does not make a stable one) and how one item
 * becomes a line in it. Returning `null` for an item leaves it out: a list
 * ordered by trouble reports the trouble, not every row that has none.
 */
export interface ListShare<T> {
  title: string;
  id?: string;
  toFinding: (item: T) => ReportFinding | ReportFinding[] | null;
}

/**
 * Keyed by the list itself, so two lists with one title both reach the
 * report — or by the id the caller gives, so one list drawn twice (a closed
 * row's brief and its open body) is one section.
 */
function useListShare<T>(
  items: readonly T[],
  share: ListShare<T> | undefined,
  whenClear: "say" | "omit",
  search = "",
  severityOf?: (item: T) => Severity
) {
  const own = useId();
  const t = useT();
  useShareSection(share ? (share.id ?? own) : null, () =>
    share
      ? findingsSection(
          items,
          share,
          share.id ?? slugOf(share.title),
          whenClear,
          search,
          severityOf,
          t
        )
      : null
  );
}

function findingsSection<T>(
  items: readonly T[],
  share: ListShare<T>,
  id: string,
  whenClear: "say" | "omit",
  search: string,
  severityOf: ((item: T) => Severity) | undefined,
  t: Translator
): PlacedSection | null {
  // A row nobody could check and that says nothing of itself is not a row
  // that is fine: the file names how many there are.
  let unchecked = 0;
  const found = items.flatMap((item) => {
    const built = share.toFinding(item);
    if (built === null && severityOf?.(item) === "unknown") unchecked += 1;
    return built === null ? [] : Array.isArray(built) ? built : [built];
  });
  const shell = {
    id,
    order: ORDER.own,
    title: share.title,
    icon: iconSvg(AlertTriangle),
    caption: search ? t("share", "tableSearched", { query: search }) : null,
    partial:
      unchecked > 0
        ? t("count", "notCheckedOfTotal", { n: unchecked, total: items.length })
        : null,
  };
  // A list of rows that read them and found nothing wrong says so: left
  // out, it is the same file as a list that was never read. A row's own
  // findings are that row's, and a row with none adds nothing.
  if (found.length === 0 && whenClear === "omit") return null;
  if (found.length === 0)
    return {
      ...shell,
      count: 0,
      body: {
        type: "text",
        text:
          items.length - unchecked > 0
            ? t("share", "checkedNoneWrong", { n: items.length - unchecked })
            : t("share", "nothingHere"),
      },
    };
  return {
    ...shell,
    count: found.length,
    body: { type: "findings", items: found },
  };
}

/** The narrowing box above a list ordered by trouble. */
export function FilterBox({
  value,
  onChange,
  placeholder,
  label,
  className,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  label: string;
  className?: string;
}) {
  return (
    <div className={cn("relative w-[260px]", className)}>
      <Search
        className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-fg-fnt"
        aria-hidden
      />
      <Input
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        aria-label={label}
        className="h-7 pl-7 text-xs"
      />
    </div>
  );
}

/**
 * A vendor page whose one read failed: what could not be read, in the
 * vendor's words, then the cluster's reason with a retry and — for a
 * refusal — the RBAC rule to ask for.
 */
export function VendorReadFailure({
  title,
  body,
  error,
  onRetry,
}: {
  title: ReactNode;
  body?: ReactNode;
  error: unknown;
  onRetry: () => void;
}) {
  return (
    <Section className="max-w-[64ch] py-8">
      <Unknown
        question={
          body ? (
            <>
              <span className="block font-medium">{title}</span>
              <span className="block text-fg-mut">{body}</span>
            </>
          ) : (
            title
          )
        }
        error={error}
        onRetry={onRetry}
      />
    </Section>
  );
}

/** A read still on its way inside a cell or a line of words: a spinner, and the words when `words`. */
export function ReadingMark({ words = false }: { words?: boolean }) {
  const t = useT();
  const label = t("action", "readingInline");
  return (
    <span
      role="status"
      aria-label={words ? undefined : label}
      className="inline-flex items-center gap-1 text-fg-fnt"
    >
      <Spinner size="xs" aria-hidden="true" />
      {words && label}
    </span>
  );
}

interface ReadOf {
  error: unknown;
  freshness?: { failure: unknown };
  data: unknown;
  dataUpdatedAt: number;
  refetch: (options?: { cancelRefetch: boolean }) => unknown;
}

/**
 * A failed re-read over a page that already has data: the page stays, and
 * this line says it is from the last read that answered.
 */
export function StaleRead({ read, label }: { read: ReadOf; label: string }) {
  const error = read.error ?? read.freshness?.failure;
  if (!error || failedWithNothing({ error, data: read.data })) return null;
  return (
    <StaleRows
      label={label}
      object
      shared={false}
      since={read.dataUpdatedAt}
      error={error}
      onRetry={() => void read.refetch({ cancelRefetch: false })}
      className=""
    />
  );
}

/**
 * A row's findings: all of them in the open row, and in a closed one the
 * first that says more than the row's own state word, with a count of the
 * rest.
 */
export function FindingList<F>({
  findings,
  brief,
  worthRepeating,
  render,
  share,
}: {
  findings: readonly F[];
  brief?: boolean;
  /** Left out, every finding is worth a line on a closed row. */
  worthRepeating?: (finding: F) => boolean;
  render: (finding: F) => ReactNode;
  /** Registers this list's findings with the screen's Share, by title. */
  share?: ListShare<F>;
}) {
  const t = useT();
  useListShare(findings, share, "omit");
  const worth =
    brief && worthRepeating ? findings.filter(worthRepeating) : findings;
  if (worth.length === 0) return null;
  const shown = brief ? worth.slice(0, 1) : findings;
  const hidden = brief ? worth.length - 1 : 0;

  return (
    <div className="flex flex-col gap-2">
      {shown.map((finding, index) => (
        <Fragment key={index}>{render(finding)}</Fragment>
      ))}
      {hidden > 0 && (
        <span className="text-caption text-fg-fnt">
          {t("empty", "andMoreOpenRow", { n: hidden })}
        </span>
      )}
    </div>
  );
}

/**
 * How bad an item in a list ordered by trouble is; nothing is fine, and
 * `unknown` is an item whose verdict could not be reached.
 */
export type Severity = "err" | "warn" | "unknown" | null | undefined;

export interface TroubleListProps<T> {
  items: readonly T[];
  severityOf: (item: T) => Severity;
  /** What the filter is matched against: names, namespaces, hosts. */
  searchable: (item: T) => ReadonlyArray<string | null | undefined>;
  filter: { label: string; placeholder: string };
  /**
   * Which rows open themselves: the broken ones, or every one with a
   * finding — and only while no more than `upTo` would, since a screen where
   * everything is open is a screen where nothing is.
   */
  autoOpen: { when: "err" | "any"; upTo: number };
  /** The line beside the filter; left out, a page has none. */
  summary?: {
    brokenFirst: (n: number, total: number) => string;
    nothingBroken: string;
    allWell: (total: number) => string;
  };
  noMatch: (query: string) => ReactNode;
  /** Beside the summary: what is still being read, what could not be. */
  aside?: ReactNode;
  keyOf: (item: T, index: number) => string;
  renderRow: (
    item: T,
    row: { openByDefault: boolean; last: boolean; shown: number }
  ) => ReactNode;
  /** Registers the whole list's findings with the screen's Share, by title. */
  share?: ListShare<T>;
}

/**
 * A vendor's list ordered by trouble: the filter, what it holds, and the
 * rows.
 *
 * Ten pages wrote this each for themselves, and a fix landed in one of them:
 * a map node handing a page `?q=<host>` narrowed Traefik's list and left
 * ingress-nginx's and Istio's untouched. The filter lives in the address
 * here, so no page can keep it anywhere else.
 */
export function TroubleList<T>({
  items,
  severityOf,
  searchable,
  filter: filterWords,
  autoOpen,
  summary,
  noMatch,
  aside,
  keyOf,
  renderRow,
  share,
}: TroubleListProps<T>) {
  const t = useT();
  const [filter, setFilter] = useSearchParam("q");
  const needle = filter.trim().toLowerCase();

  const shown = useMemo(
    () =>
      needle === ""
        ? items
        : items.filter((item) =>
            searchable(item).some((text) =>
              (text ?? "").toLowerCase().includes(needle)
            )
          ),
    [items, needle, searchable]
  );
  // The rows the reader narrowed to, and the words they narrowed by: a
  // report of "what this page shows" does not carry the rows it hides.
  useListShare(shown, share, "say", filter.trim(), severityOf);

  const broken = items.filter((item) => severityOf(item) === "err").length;
  const worthALook = items.filter((item) => severityOf(item) === "warn").length;
  const unchecked = items.filter(
    (item) => severityOf(item) === "unknown"
  ).length;
  const notChecked =
    unchecked > 0
      ? t("count", "notCheckedOfTotal", { n: unchecked, total: items.length })
      : null;
  const opening = autoOpen.when === "err" ? broken : broken + worthALook;
  const opens = (item: T) => {
    const severity = severityOf(item);
    const eligible =
      severity === "err" || (autoOpen.when === "any" && severity === "warn");
    return eligible && opening <= autoOpen.upTo;
  };

  return (
    <div className="flex flex-col">
      <div className="mb-1 flex items-center gap-3">
        <FilterBox
          value={filter}
          onChange={setFilter}
          placeholder={filterWords.placeholder}
          label={filterWords.label}
        />
        {summary && (
          <span className="text-caption text-fg-fnt">
            {needle !== ""
              ? t("count", "shownOfTotal", {
                  n: shown.length,
                  total: items.length,
                })
              : broken > 0
                ? `${summary.brokenFirst(broken, items.length)}${
                    worthALook > 0
                      ? ` · ${t("count", "worthALook", { n: worthALook })}`
                      : ""
                  }`
                : worthALook > 0
                  ? `${summary.nothingBroken} · ${t("count", "worthALookOfTotal", { n: worthALook, total: items.length })}`
                  : (notChecked ?? summary.allWell(items.length))}
            {needle === "" &&
              notChecked &&
              (broken > 0 || worthALook > 0) &&
              ` · ${notChecked}`}
          </span>
        )}
        {aside}
      </div>
      {shown.length === 0 ? (
        <p className="py-6 text-xs text-fg-fnt">{noMatch(filter.trim())}</p>
      ) : (
        shown.map((item, index) => (
          <Fragment key={keyOf(item, index)}>
            {renderRow(item, {
              openByDefault: opens(item),
              last: index === shown.length - 1,
              shown: shown.length,
            })}
          </Fragment>
        ))
      )}
    </div>
  );
}

/** How a row reads at a glance. Anything not `ok` is a reason to open it. */
export type Tone = "ok" | "warn" | "err";

/** A row's state may also be a verdict that could not be reached. */
export type RowTone = Tone | "unknown";

const toneText = (tone: RowTone) => TONE_TEXT[tone];

/**
 * A row in a list ordered by trouble.
 *
 * The reader's decision wins once they have made one; until then the row
 * follows the data, so a row that opened itself because it was broken does
 * not close itself when a slower query answers.
 *
 * `brief` survives the row being closed: collapsing hides the detail, never
 * the problem.
 */
export function TroubleRow({
  title,
  copy,
  reference,
  meta,
  state,
  openByDefault = false,
  brief,
  children,
  last,
}: {
  title: ReactNode;
  /**
   * The title as a string, when it is worth putting on the clipboard — a
   * hostname, on every page whose rows are hosts.
   *
   * It changes the row's shape rather than decorating it, and has to: the
   * title normally sits *inside* the disclosure button, and a button nested
   * in a button is neither valid nor operable. So the title moves out and
   * becomes its own control, the rest of the row goes on toggling, and a
   * screen reader hears the two as the two things they are.
   */
  copy?: string;
  /**
   * The object the title names, where the row is *about* one — an Argo
   * Application, a Flux Kustomization, a cert-manager Certificate.
   *
   * The other half of the problem `copy` solves: on those pages the row's
   * subject has a page and a peek of its own, and it was the one thing on the
   * screen a reader could not open, because it was drawn inside the
   * disclosure button. `crd` is what makes a custom resource addressable at
   * all — see `ResourceRef`.
   *
   * Never set together with `copy`: a title is either an address to paste or
   * an object to open, and offering both from one word would make neither
   * predictable.
   */
  reference?: {
    kind: string;
    name: string;
    namespace?: string | null;
    crd?: string;
  };
  meta?: ReactNode;
  state: { text: string; tone: RowTone };
  openByDefault?: boolean;
  brief?: ReactNode;
  children: ReactNode;
  last?: boolean;
}) {
  const t = useT();
  const [chosen, setChosen] = useState<boolean | null>(null);
  const open = chosen ?? openByDefault;

  const chevron = (
    <ChevronRight
      aria-hidden
      className={cn(
        "size-3 flex-none translate-y-0.5 text-fg-fnt transition-transform",
        open && "rotate-90"
      )}
    />
  );
  const rest = (
    <>
      <span className="min-w-0 flex-1 truncate text-caption text-fg-fnt">
        {meta}
      </span>
      <span className={cn("flex-none text-caption", toneText(state.tone))}>
        {state.text}
      </span>
    </>
  );

  const lead =
    copy !== undefined ? (
      <CopyableValue
        value={copy}
        label={copy}
        className="truncate font-mono text-xs text-fg"
      >
        {title}
      </CopyableValue>
    ) : reference && objectLink(reference) !== null ? (
      // Asked before the element is built: a row whose object turns out not
      // to be addressable keeps its plain title rather than losing it to a
      // link that renders nothing.
      <ObjectLink
        {...reference}
        className="min-w-0 truncate rounded-[3px] font-mono text-xs text-fg hover:bg-hover"
      >
        {title}
      </ObjectLink>
    ) : null;

  return (
    <div className={cn("py-2", !last && "border-b border-hair")}>
      {lead ? (
        <div className="flex w-full items-baseline gap-2">
          <button
            type="button"
            onClick={() => setChosen(!open)}
            aria-expanded={open}
            aria-label={t("action", "expandRow", {
              name: copy ?? reference?.name ?? "",
            })}
            className="flex-none"
          >
            {chevron}
          </button>
          {lead}
          {/* The rest of the row still toggles, so the whole line stays a
              target and only the name itself does something else. */}
          <button
            type="button"
            onClick={() => setChosen(!open)}
            tabIndex={-1}
            aria-hidden
            className="flex min-w-0 flex-1 items-baseline gap-2 text-left"
          >
            {rest}
          </button>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => setChosen(!open)}
          aria-expanded={open}
          className="flex w-full items-baseline gap-2 text-left"
        >
          {chevron}
          <span className="truncate font-mono text-xs text-fg">{title}</span>
          {rest}
        </button>
      )}

      {open ? (
        <div className="ml-5 mt-2 flex flex-col gap-3">{children}</div>
      ) : (
        brief != null && <div className="ml-5 mt-1.5">{brief}</div>
      )}
    </div>
  );
}

const FINDING_VARIANT = {
  err: "destructive",
  warn: "warn",
  unknown: "warn",
} as const satisfies Record<Exclude<RowTone, "ok">, "destructive" | "warn">;

/**
 * A finding: what is wrong, in one line, with the reason under it.
 *
 * `verbatim` is the controller's own message and is drawn as written — never
 * paraphrased, never truncated to a tidy width. A rewritten error is a second
 * guess at somebody else's failure, and the string is what the reader will
 * paste into a search.
 */
export function Finding({
  tone,
  title,
  verbatim,
  children,
}: {
  tone: Exclude<RowTone, "ok">;
  title: ReactNode;
  verbatim?: string | null;
  children?: ReactNode;
}) {
  return (
    <Alert variant={FINDING_VARIANT[tone]}>
      <AlertTriangle aria-hidden />
      <p className={cn("text-xs", tone === "err" ? "text-err" : "text-fg")}>
        {title}
      </p>
      {verbatim && (
        <p className="mt-0.5 select-text wrap-break-word font-mono text-caption text-fg-mut">
          {withoutCredentials(verbatim)}
        </p>
      )}
      {children != null && (
        <div className="mt-0.5 text-xs text-fg-mut">{children}</div>
      )}
    </Alert>
  );
}

/**
 * The Services and their endpoints could not be read. Without it a refused
 * read stayed on "checking what is behind them" for as long as the page was
 * open, which is a question that will never be answered stated as one being
 * asked.
 */
export function BackingUnread({ error }: { error: string | null }) {
  const t = useT();
  if (!error) return null;
  return (
    <span className="text-caption text-warn" title={error}>
      {t("empty", "behindUnread", { why: error })}
    </span>
  );
}

/**
 * The Secret a router serves its host under, below the chain. Where the API
 * server says there is no such Secret the controller presents its own default
 * certificate instead, and the line says that rather than naming one that is
 * not what a client gets.
 */
export function ServedUnder({
  secret,
  namespace,
  missing,
}: {
  secret: string;
  namespace: string;
  missing: boolean;
}) {
  const t = useT();
  const ref = (
    <ResourceRef
      kind="Secret"
      name={secret}
      namespace={namespace}
      showKind={false}
    />
  );
  return (
    <span className={cn("text-caption", missing ? "text-err" : "text-fg-fnt")}>
      {missing ? (
        parts(t("empty", "servedUnderDefault"), { secret: ref })
      ) : (
        <>
          {t("empty", "servedUnder")} {ref}
        </>
      )}
    </span>
  );
}

/** One box in a chain, with its second line of detail. */
export function Cell({
  children,
  bad,
  warn,
  unknown,
  under,
  title,
}: {
  children: ReactNode;
  bad?: boolean;
  /** A state that is neither healthy nor a failure — a draining endpoint is
   *  the case this exists for, and colouring it red would be the page
   *  calling a rolling restart an outage. */
  warn?: boolean;
  /** Nobody could read what would decide it: dashed, the map's mark for it. */
  unknown?: boolean;
  under?: ReactNode;
  /**
   * The whole of what the cell says, for the ones that truncate.
   *
   * A chain column is a fifth of the width whatever is in it, and a
   * `BackendConfig` summarised as "health check HTTP :8080/healthz · 60s
   * timeout · CDN CACHE_ALL_STATIC · Cloud Armor edge-armor" is four times
   * that. Truncating it is right; truncating it with no way to read the rest
   * makes the reader open the object to see what they were being shown.
   */
  title?: string;
}) {
  return (
    <div
      className={cn(
        "rounded-[4px] border border-hair bg-hover px-2 py-1 font-mono text-caption text-fg-mid",
        unknown && "border-dashed border-fg-fnt/60 text-fg-fnt",
        warn && "border-warn/50 text-warn",
        bad && "border-err/50 text-err"
      )}
    >
      <span className="block truncate" title={title}>
        {children}
      </span>
      {under != null && (
        <span className="mt-0.5 block truncate font-sans text-micro text-fg-fnt">
          {under}
        </span>
      )}
    </div>
  );
}

/**
 * A chain: labelled columns in the order a request crosses them.
 *
 * The join between the columns is what makes the boxes read as one path
 * rather than five unconnected stacks, and it is drawn here so all five
 * chains in the app agree about it rather than each page inventing its own.
 */
export function Chain({ children }: { children: ReactNode }) {
  const columns = Children.toArray(children);
  return (
    <div
      className="grid"
      style={{
        gridTemplateColumns: `repeat(${columns.length}, minmax(0, 1fr))`,
      }}
    >
      {columns.map((column, index) =>
        isValidElement<{ linked?: boolean }>(column)
          ? cloneElement(column, { linked: index > 0 })
          : column
      )}
    </div>
  );
}

/** One labelled column of a chain. */
export function Column({
  label,
  linked,
  children,
}: {
  label: string;
  /** Set by {@link Chain} on every column after the first. */
  linked?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col pr-3">
      <Eyebrow as="span" className="mb-1.5">
        {label}
      </Eyebrow>
      <div className="relative flex flex-col gap-1.5">
        {/* Decorative: the columns are labelled and ordered, so the join says
            nothing a screen reader is not already told. */}
        {linked && (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute -left-3 top-[9px] flex w-3 items-center"
          >
            <span className="h-px flex-1 bg-hair" />
            <ChevronRight className="ml-[-3px] size-2.5 flex-none text-fg-fnt" />
          </span>
        )}
        {children}
      </div>
    </div>
  );
}
