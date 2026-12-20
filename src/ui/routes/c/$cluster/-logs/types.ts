import type {
  LogFormat,
  LogLevel,
  LogLine,
  QueryTerm,
} from "@/generated/types";
import { formatDecimal, formatDuration, formatTimeUnit } from "@/lib/utils";
import { formatCount } from "@/lib/count";
import { entryOf } from "@/lib/named";

export type ViewMode = "compact" | "table" | "raw";

/**
 * A line as the viewer holds it, with the three things the backend
 * cannot supply.
 *
 * `id` because `LogLine` has no identity — two events can carry
 * identical timestamp and message bytes, and React needs a stable key
 * so a filter shrinking the visible array does not remount unrelated
 * rows. Assigned at receive time, so it is also the arrival order that
 * breaks ties when several containers report the same instant.
 *
 * `epoch` and `groupKey` are precomputed for cost: the merge sorts on
 * the first and the collapse compares the second, both over the whole
 * retained buffer several times a second, and parsing a timestamp or
 * running six regexes inside those loops is the difference between a
 * viewer and a stall.
 */

import type { T } from "@/i18n/useT";
export type StreamedLogLine = LogLine & {
  id: number;
  /** ms since epoch; carried forward from the last line of the same stream when the line has no timestamp. */
  epoch: number;
  /** See `groupKeyFor` — container, level, field keys and the normalised message. */
  groupKey: string;
};

/**
 * One clause of the query, and the whole of what a chip stands for.
 *
 * Structured rather than a substring, so the reader can see what they
 * asked for and take it back: `level≥warn` reads off the toolbar and
 * removes, where `warn` typed into a search box is indistinguishable
 * from a line that happens to contain the word.
 *
 * Declared in Rust (`src/tauri/src/logs/filter.rs`) and generated here,
 * because the same term is evaluated twice: over this buffer as a query,
 * and before a line is ever kept as intake. One shape, and
 * `src/contracts/log-query-conformance.json` keeps the two evaluators saying
 * the same thing about it.
 */
export type { QueryTerm };

export const HIDDEN_FIELD_KEYS = new Set([
  "message",
  "msg",
  "log",
  "event",
  "level",
  "lvl",
  "severity",
]);

/** The level spelled out. An abbreviation nobody has to decode. */
export const LEVEL_WORDS: Record<LogLevel, string> = {
  fatal: "fatal",
  error: "error",
  warn: "warn",
  info: "info",
  debug: "debug",
  unknown: "unlabelled",
};

/**
 * Severity as an order, so `level≥warn` means something. `unknown` sits
 * at the bottom on purpose: a line the parser could not read a level out
 * of is not evidence of a problem, and a threshold query asking for
 * trouble should not return every unparsed line in the buffer.
 *
 * The same order lives in `LogLevel::RANKED`, because intake evaluates
 * the same threshold in Rust. `levelOrder` in the conformance corpus is
 * what both are checked against — see `conformance.test.ts`.
 */
export const LEVEL_RANK: Record<LogLevel, number> = {
  fatal: 5,
  error: 4,
  warn: 3,
  info: 2,
  debug: 1,
  unknown: 0,
};

/**
 * Log levels collapse onto the same roles the rest of the app uses, so a
 * warning in a log stream is the same yellow as a warning in a table.
 * `debug` spends no hue on "less important than normal", and `fatal`
 * shares `error`'s red rather than a darker one saying the same thing.
 */
type LevelRole = "err" | "warn" | "info" | "mut";

const LEVEL_ROLE: Record<LogLevel, LevelRole> = {
  fatal: "err",
  error: "err",
  warn: "warn",
  info: "info",
  debug: "mut",
  unknown: "mut",
};

const byRole = (classes: Record<LevelRole, string>): Record<LogLevel, string> =>
  Object.fromEntries(
    Object.entries(LEVEL_ROLE).map(([level, role]) => [level, classes[role]])
  ) as Record<LogLevel, string>;

/**
 * The level colours the message itself rather than spending a column on a
 * three-letter word. `info` is deliberately the plain foreground: tinting
 * the majority of a stream gains nothing, and leaving it neutral is what
 * makes the two lines that are not `info` stand out. The word is never lost
 * — it is one click away in the row's detail, and `level≥warn` filters on it.
 */
export const LEVEL_MESSAGE_COLORS = byRole({
  err: "text-err",
  warn: "text-warn",
  info: "text-fg",
  mut: "text-fg-mut",
});

/** The same four roles where the level is written out as a word. */
export const LEVEL_COLORS = byRole({
  err: "text-err",
  warn: "text-warn",
  info: "text-info",
  mut: "text-fg-fnt",
});

/** What each format is, as catalogue keys: this table is read at import. */
export const FORMAT_DESCRIPTIONS = {
  json: "logFormatJson",
  logfmt: "logFormatLogfmt",
  klog: "logFormatKlog",
  logback: "logFormatLogback",
  plain: "logFormatPlain",
} as const satisfies Record<LogFormat, string>;

/** A format's name in the footer: plain text is words, the others are names. */
export function formatName(format: LogFormat, t: T): string {
  return format === "plain" ? t("readings", "logFormatPlainName") : format;
}

/**
 * Lines a second, with a decimal below ten and none above: a quiet pod runs
 * at well under one line a second, and rounding that to "1" or "0" is the
 * difference between a reading and a shrug.
 */
export function formatLineRate(rate: number, locale?: string): string {
  return rate < 10
    ? formatDecimal(rate, 1, locale, true)
    : formatCount(Math.round(rate));
}

/** The rate as shown, with the number it reads as, so "102 строки/с" takes its plural form. */
export function lineRateValues(rate: number, locale?: string) {
  const n = rate < 10 ? Math.round(rate * 10) / 10 : Math.round(rate);
  return { n, rate: formatLineRate(rate, locale) };
}

/**
 * Wall clock, 24-hour, fixed width. `toLocaleTimeString` was the reason the
 * time column read "AM": on an en-US locale it appends a meridiem the column
 * has no room for, and the part that gets clipped is the part that matters.
 */
export function formatTimestamp(timestamp: string | null): string {
  if (!timestamp) return "--:--:--";
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return timestamp;
  return [date.getHours(), date.getMinutes(), date.getSeconds()]
    .map((part) => String(part).padStart(2, "0"))
    .join(":");
}

/** The same clock with milliseconds, for the detail where there is room. */
export function formatTimestampPrecise(timestamp: string | null, t: T): string {
  if (!timestamp) return t("readings", "noTimestamp");
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return timestamp;
  const ms = String(date.getMilliseconds()).padStart(3, "0");
  return `${formatTimestamp(timestamp)}.${ms}`;
}

/**
 * A run's duration, at the precision the number deserves. A burst that
 * landed inside one clock tick reads as a measurement that failed at
 * "0ms", so a caller that can see one says so in its own sentence.
 */
export function formatSpan(ms: number): string {
  if (ms < 1000)
    return formatTimeUnit(Math.max(0, Math.round(ms)), "millisecond");
  if (ms < 60000) return formatTimeUnit(ms / 1000, "second", undefined, 1);
  return formatDuration(ms / 1000);
}

const LEVEL_NAMES = new Set(Object.keys(LEVEL_RANK));

const isLevel = (value: string): value is LogLevel =>
  LEVEL_NAMES.has(value.toLowerCase());

/**
 * Turn what someone typed into a term. `level>=warn` (or `≥`, or `>`) is a
 * threshold, `key=value` and `key!=value` are field tests, and anything
 * else is what it looks like: text to find.
 */
export function parseQueryTerm(input: string): QueryTerm | null {
  const raw = input.trim();
  if (raw === "") return null;

  const match = /^([A-Za-z_][\w.-]*)\s*(>=|≥|>|!=|≠|=)\s*(.+)$/.exec(raw);
  if (!match) return { kind: "text", value: raw };

  const [, key, op, rest] = match;
  const value = rest.trim().replace(/^["']|["']$/g, "");
  if (value === "") return { kind: "text", value: raw };

  if (key.toLowerCase() === "level" && isLevel(value)) {
    const level = value.toLowerCase() as LogLevel;
    return op === "=" || op === "!=" || op === "≠"
      ? { kind: "level", op: "=", value: level }
      : { kind: "level", op: "≥", value: level };
  }
  return {
    kind: "field",
    key,
    op: op === "!=" || op === "≠" ? "≠" : "=",
    value,
  };
}

/**
 * The term a key and a value stand for, wherever the pair was picked up.
 *
 * A row's field key, the container in a row's detail, the level in the
 * Table view and the suggestion popover all come through here, so the
 * chip is the same object whichever produced it — which is what makes
 * them deduplicate, since `termLabel` is the identity.
 *
 * `level` is not a field test: no line carries a `level` key (the parser
 * lifts it out), and only a level term can be widened to `level≥warn`.
 */
export function fieldTerm(key: string, value: string): QueryTerm {
  if (key.toLowerCase() === "level" && isLevel(value)) {
    return { kind: "level", op: "=", value: value.toLowerCase() as LogLevel };
  }
  return { kind: "field", key, op: "=", value };
}

/**
 * A dragged range as a clock reading. Seconds, because that is the
 * finest slice the strip can produce, and a range whose ends read the
 * same would look like a mistake.
 */
export function formatTimeRange(from: number, to: number): string {
  return `${formatTimestamp(new Date(from).toISOString())}…${formatTimestamp(
    new Date(to).toISOString()
  )}`;
}

/**
 * Which terms may be promoted to intake: every kind but `time`.
 *
 * A time range is bounded in the past, so as intake it would reject every
 * line the container writes from now on and the stream would go
 * permanently silent. The cluster-side narrowing a range does deserve
 * (`sinceTime`, pushed down by `LogConfig::to_log_params`) is a refetch
 * of that window, not a filter on a following stream — a different action
 * from this toggle.
 */
export function canBeIntake(term: QueryTerm): boolean {
  return term.kind !== "time";
}

/** What the chip reads. Also its identity — two equal labels are one term. */
export function termLabel(term: QueryTerm): string {
  if (term.kind === "text") return term.value;
  if (term.kind === "level") return `level${term.op}${term.value}`;
  if (term.kind === "time")
    return `time=${formatTimeRange(term.from, term.to)}`;
  return `${term.key}${term.op}${term.value}`;
}

const STAMP_SHAPED = /^\d{4}-\d\d-\d\dT/;

/**
 * How much of the raw line is the timestamp the kubelet put before it and the
 * space after: "503" matched inside `...603166503Z` on a line that says
 * nothing of 503. The search skips it and so does the highlight.
 */
export function stampLength(log: Pick<LogLine, "timestamp" | "raw">): number {
  if (log.timestamp === null) return 0;
  const space = log.raw.indexOf(" ");
  return space > 10 && STAMP_SHAPED.test(log.raw) ? space + 1 : 0;
}

function written(log: Pick<StreamedLogLine, "raw" | "timestamp">): string {
  return log.raw.slice(stampLength(log));
}

function matchesTerm(log: StreamedLogLine, term: QueryTerm): boolean {
  if (term.kind === "text") {
    const needle = term.value.toLowerCase();
    return (
      log.message.toLowerCase().includes(needle) ||
      written(log).toLowerCase().includes(needle)
    );
  }
  if (term.kind === "level") {
    const level = log.level ?? "unknown";
    return term.op === "="
      ? level === term.value
      : LEVEL_RANK[level] >= LEVEL_RANK[term.value];
  }
  // On `epoch` rather than on the timestamp text: a line the container
  // wrote without one still has a place on the strip, carried forward
  // from its stream, and a range that skipped those lines would filter
  // out exactly the untimestamped burst someone dragged over.
  if (term.kind === "time") {
    return log.epoch >= term.from && log.epoch <= term.to;
  }
  // `container` is not a parsed field but it is the one every reader asks
  // about by name, and the legend and the row detail both offer it as one.
  const actual =
    term.key === "container"
      ? log.container
      : term.key === "pod"
        ? log.pod
        : log.fields
          ? entryOf(log.fields, term.key)
          : undefined;
  return term.op === "="
    ? actual === term.value
    : actual !== undefined && actual !== term.value;
}

/**
 * Where a text query found a line outside the message it shows: the fields
 * that hold it, or none when only the raw line does. `null` when the message
 * holds it or the line does not.
 */
export function matchedOutsideMessage(
  log: Pick<StreamedLogLine, "message" | "fields" | "raw" | "timestamp">,
  query: string
): string[] | null {
  const needle = query.toLowerCase();
  if (
    needle === "" ||
    log.message.toLowerCase().includes(needle) ||
    !written(log).toLowerCase().includes(needle)
  ) {
    return null;
  }
  return Object.entries(log.fields ?? {})
    .filter(
      ([key, value]) =>
        key.toLowerCase().includes(needle) ||
        value.toLowerCase().includes(needle)
    )
    .map(([key]) => key);
}

/** Every term has to hold: chips narrow, they do not widen. */
export function matchesQuery(
  log: StreamedLogLine,
  terms: readonly QueryTerm[]
): boolean {
  for (const term of terms) if (!matchesTerm(log, term)) return false;
  return true;
}

/**
 * The one way a log line becomes text. Download and copy have to agree —
 * a reader who copies a selection and a reader who downloads the file are
 * looking for the same bytes.
 */
export function logsToText(logs: LogLine[]): string {
  return logs
    .map((log) => log.raw || `${log.timestamp || ""} ${log.message}`)
    .join("\n");
}

export { LogFormat, LogLevel, LogLine };
