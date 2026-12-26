/**
 * What changed on an object, from five records that never agree on shape:
 * the controller's revisions, the delivery owner's history, plain Helm's
 * history, what this app recorded of the object, and the cluster's events
 * about it. Laid on one clock, with the stretches it was not watching drawn
 * as gaps rather than as calm.
 *
 * Nothing here says why. Two entries close in time are two entries close in
 * time, and the copy that draws them is held to that by a test.
 */

import type {
  ControllerRevisionInfo,
  DeploymentContainerInfo,
  EnvVarInfo,
  EventInfo,
  FieldMove,
  HelmRevision,
  LetGo,
  LetGoes,
  ObservedSpan,
  ReplicaSetInfo,
  SeqStretch,
  Show,
  TimelineRow,
} from "@/generated/types";
import type { DeliveryRevision } from "@/integrations";
import { probeFields } from "./probe-words";
import type { T } from "@/i18n/useT";
import { namespacesWhere } from "./namespace-scope";
import { listWords } from "@/i18n/say";

/**
 * The kinds whose Changes tab reads the controller's own revisions beside
 * what the timeline recorded, as a value as well as a type.
 */
export const REVISED_KINDS = [
  "Deployment",
  "StatefulSet",
  "DaemonSet",
] as const;

/** Whether a kind's Changes tab reads its controller's revisions: where an alert's moment is worth landing on. */
export function isRevisedKind(kind: string): boolean {
  return (REVISED_KINDS as readonly string[]).includes(kind);
}

/**
 * Whether `?tab=changes` means anything on this kind's page: every object
 * page has the tab, and an Event is a row on it rather than a page with one.
 *
 * A link may carry `?tab=changes&since=…`, and a tab id the page does not
 * have leaves the reader on a detail page with no panel open at all — so
 * whoever builds such a link asks here.
 */
export function hasChangesTab(kind: string): boolean {
  return kind !== "Event";
}

export const HELM_RELEASE_NAME = "meta.helm.sh/release-name";
export const HELM_RELEASE_NAMESPACE = "meta.helm.sh/release-namespace";
const CHANGE_CAUSE = "kubernetes.io/change-cause";

/** One revision of a workload's template, whichever kind recorded it. */
export interface Revision {
  id: string;
  /** The controller's counter; `null` on a hand-made ReplicaSet. */
  number: number | null;
  name: string;
  current: boolean;
  at: string | null;
  changeCause: string | null;
  containers: DeploymentContainerInfo[];
  initContainers: DeploymentContainerInfo[];
  templateAnnotations: Record<string, string>;
  /** Whether the template below was read at all. False leaves every field
   * above empty because nothing was read, not because nothing was there. */
  templateKnown: boolean;
  /** The whole template, for the fields the ones above do not carry. */
  template: unknown;
}

/** The same revision number may refer to unrelated templates across a replacement. */
export function revisionsOfOwner<
  R extends ReplicaSetInfo | ControllerRevisionInfo,
>(rows: R[], uid: string | undefined): R[] | null {
  return uid &&
    rows.every((row) =>
      "ownerReferences" in row
        ? row.ownerReferences.some(
            (owner) => owner.controller && owner.uid === uid
          )
        : row.ownerUid === uid
    )
    ? rows
    : null;
}

export function revisionOfReplicaSet(rs: ReplicaSetInfo): Revision {
  const number = rs.revision === null ? null : Number(rs.revision);
  return {
    id: rs.uid,
    number: number !== null && Number.isFinite(number) ? number : null,
    name: rs.name,
    current: rs.revision !== null && rs.revision === rs.currentRevision,
    at: rs.createdAt,
    changeCause: rs.annotations[CHANGE_CAUSE] ?? null,
    containers: rs.containers,
    initContainers: rs.initContainers,
    templateAnnotations: rs.templateAnnotations,
    templateKnown: true,
    template: rs.template,
  };
}

export function revisionOfController(cr: ControllerRevisionInfo): Revision {
  return {
    id: cr.name,
    number: cr.revision,
    name: cr.name,
    current: cr.current,
    at: cr.createdAt,
    changeCause: cr.changeCause,
    containers: cr.containers,
    initContainers: cr.initContainers,
    templateAnnotations: cr.templateAnnotations,
    templateKnown: cr.templateRead,
    template: cr.template,
  };
}

/** Whether a revision can be rolled back to: an older one whose template was read. */
export function canRollBackTo(revision: Revision): boolean {
  return (
    !revision.current && revision.number !== null && revision.templateKnown
  );
}

export interface FieldChange {
  /** The container the field belongs to; `null` for a template-level field. */
  container: string | null;
  field: string;
  from: string | null;
  to: string | null;
}

/**
 * What an env var is set from, in one word.
 *
 * Each source type identifies itself by a different field: a `fieldRef` by
 * `fieldPath`, a `resourceFieldRef` by container and resource, the two map
 * refs by name and key. Reading only name and key spelled every downward-API
 * variable "fieldRef:null" — the same word for `spec.nodeName` and
 * `status.podIP`, so a change between them was no change at all.
 */
function envWord(entry: EnvVarInfo): string {
  if (entry.value !== null && entry.value !== undefined) return entry.value;
  const source = entry.valueFrom;
  if (!source) return "";
  const where =
    source.fieldPath ??
    (source.resource !== null
      ? [source.name, source.resource].filter(Boolean).join("/")
      : [source.name, source.key].filter(Boolean).join("/"));
  return where ? `${source.sourceType}:${where}` : source.sourceType;
}

function envFromWord(
  entry: DeploymentContainerInfo["envFrom"][number]
): string {
  const ref = entry.configMapRef ?? entry.secretRef ?? "";
  return `${entry.prefix ?? ""}${ref}`;
}

function resourceMap(container: DeploymentContainerInfo): Map<string, string> {
  const out = new Map<string, string>();
  for (const [name, value] of Object.entries(container.resources.requests))
    out.set(`resources.requests.${name}`, value);
  for (const [name, value] of Object.entries(container.resources.limits))
    out.set(`resources.limits.${name}`, value);
  return out;
}

function diffMaps(
  container: string | null,
  prefix: string,
  older: Map<string, string>,
  newer: Map<string, string>
): FieldChange[] {
  const out: FieldChange[] = [];
  for (const key of new Set([...older.keys(), ...newer.keys()])) {
    const from = older.get(key) ?? null;
    const to = newer.get(key) ?? null;
    if (from !== to)
      out.push({ container, field: `${prefix}${key}`, from, to });
  }
  return out;
}

/** Only annotations that carry a checksum or a hash: the ones a chart writes to force a rollout. */
export function configHashes(
  annotations: Record<string, string>
): Map<string, string> {
  return new Map(
    Object.entries(annotations).filter(([key]) =>
      /checksum|hash|digest/i.test(key)
    )
  );
}

/**
 * The template fields two revisions are compared on by name. Everything else
 * in the template is compared too, by {@link otherDifferences}, so a change
 * outside this list is "another field differs" and never "nothing changed".
 */
export const COMPARED_FIELDS = [
  "image",
  "env",
  "envFrom",
  "ports",
  "resources",
  "readinessProbe",
  "livenessProbe",
  "startupProbe",
  "annotations",
] as const;

const PROBE_FIELDS = [
  ["readinessProbe", "readiness"],
  ["livenessProbe", "liveness"],
  ["startupProbe", "startup"],
] as const;

function probeMap(container: DeploymentContainerInfo): Map<string, string> {
  return new Map(
    PROBE_FIELDS.flatMap(([field, key]) => [
      ...probeFields(field, container.probes[key]),
    ])
  );
}

/** What differs between two revisions, container by container, in the template's own field names. */
export function diffRevisions(older: Revision, newer: Revision): FieldChange[] {
  const out: FieldChange[] = [];
  const byName = (list: DeploymentContainerInfo[]) =>
    new Map(list.map((c) => [c.name, c]));
  const before = byName([...older.containers, ...older.initContainers]);
  const after = byName([...newer.containers, ...newer.initContainers]);
  for (const name of new Set([...before.keys(), ...after.keys()])) {
    const a = before.get(name);
    const b = after.get(name);
    if (!a || !b) {
      out.push({
        container: name,
        field: "container",
        from: a ? a.image : null,
        to: b ? b.image : null,
      });
      continue;
    }
    if (a.image !== b.image)
      out.push({ container: name, field: "image", from: a.image, to: b.image });
    const ports = (c: DeploymentContainerInfo) => c.ports.join(",");
    if (ports(a) !== ports(b))
      out.push({
        container: name,
        field: "ports",
        from: ports(a) || null,
        to: ports(b) || null,
      });
    const envFrom = (c: DeploymentContainerInfo) =>
      new Map(c.envFrom.map((e, index) => [String(index), envFromWord(e)]));
    out.push(
      ...diffMaps(
        name,
        "env.",
        new Map(a.env.map((e) => [e.name, envWord(e)])),
        new Map(b.env.map((e) => [e.name, envWord(e)]))
      ),
      ...diffMaps(name, "envFrom.", envFrom(a), envFrom(b)),
      ...diffMaps(name, "", resourceMap(a), resourceMap(b)),
      ...diffMaps(name, "", probeMap(a), probeMap(b))
    );
  }
  out.push(
    ...diffMaps(
      null,
      "annotations.",
      configHashes(older.templateAnnotations),
      configHashes(newer.templateAnnotations)
    )
  );
  return out;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const CONTAINER_LISTS = new Set(["containers", "initContainers"]);

/** Every leaf of a template, containers keyed by name so a reorder is no change. */
function leaves(
  value: unknown,
  path: string[],
  out: Map<string, { path: string[]; text: string }>
) {
  const put = (text: string) => out.set(path.join("\u0000"), { path, text });
  if (Array.isArray(value)) {
    const keyed =
      path.length === 2 &&
      path[0] === "spec" &&
      CONTAINER_LISTS.has(path[1]) &&
      value.every((item) => isRecord(item) && typeof item.name === "string");
    if (keyed) {
      for (const item of value as Record<string, unknown>[])
        leaves(item, [...path, String(item.name)], out);
      return;
    }
    if (value.length === 0 || value.every((item) => !isRecord(item)))
      return put(JSON.stringify(value));
    value.forEach((item, index) => leaves(item, [...path, String(index)], out));
    return;
  }
  if (isRecord(value)) {
    const entries = Object.entries(value);
    if (entries.length === 0) return put("{}");
    for (const [key, item] of entries) leaves(item, [...path, key], out);
    return;
  }
  put(typeof value === "string" ? value : JSON.stringify(value));
}

/** `spec.containers[app].readinessProbe.httpGet.path`, as the API spells the place. */
function spell(path: string[]): string {
  return path.reduce((said, segment, index) => {
    const named =
      index === 2 && path[0] === "spec" && CONTAINER_LISTS.has(path[1]);
    if (named || /^\d+$/.test(segment)) return `${said}[${segment}]`;
    return said ? `${said}.${segment}` : segment;
  }, "");
}

/** Whether a field the named comparison already reported covers this leaf. */
function explained(path: string[], named: FieldChange[]): boolean {
  if (path[0] === "metadata" && path[1] === "annotations")
    return named.some(
      (change) =>
        change.container === null &&
        change.field === `annotations.${path.slice(2).join(".")}`
    );
  if (path[0] !== "spec" || !CONTAINER_LISTS.has(path[1])) return false;
  const container = path[2];
  const root = path[3];
  return named.some(
    (change) =>
      change.container === container &&
      (change.field === "container" || change.field.split(".")[0] === root)
  );
}

/**
 * What differs between two whole templates beyond what {@link diffRevisions}
 * names, or `null` where either template was not read. This is what keeps
 * "no difference in what we compared" from ever reading as "no difference".
 */
export function otherDifferences(
  older: Revision,
  newer: Revision,
  named: FieldChange[]
): FieldChange[] | null {
  if (!isRecord(older.template) || !isRecord(newer.template)) return null;
  const before = new Map<string, { path: string[]; text: string }>();
  const after = new Map<string, { path: string[]; text: string }>();
  leaves(older.template, [], before);
  leaves(newer.template, [], after);
  const out: FieldChange[] = [];
  for (const key of new Set([...before.keys(), ...after.keys()])) {
    const from = before.get(key);
    const to = after.get(key);
    if (from?.text === to?.text) continue;
    const path = (from ?? to)!.path;
    if (explained(path, named)) continue;
    out.push({
      container: null,
      field: spell(path),
      from: from?.text ?? null,
      to: to?.text ?? null,
    });
  }
  return out;
}

/** One recorded row of the timeline: a change to an object or one series of the cluster's events. */
export type { TimelineRow };

/** The rows of the timeline that are changes, and the events beside them. */
export type ChangeRow = TimelineRow & {
  what: Exclude<TimelineRow["what"], { says: "event" }>;
};

/** How a surface prints a value; `∅` for an absent one where it does not say. */
export type ValueWords = (value: string | null, field: FieldMove) => string;

const plainValue: ValueWords = (value) => value ?? "∅";

/** A field of a change in words: its path and what moved, a value not kept said as not kept. */
export function fieldWords(
  field: FieldMove,
  t: T,
  values: ValueWords = plainValue
): string {
  if (field.says === "notKept") {
    const key = field.was
      ? field.is
        ? "valueNotKeptChanged"
        : "valueNotKeptRemoved"
      : "valueNotKeptAdded";
    return `${field.path} ${t("changes", key)}`;
  }
  return `${field.path} ${values(field.from, field)} → ${values(field.to, field)}`;
}

/**
 * One change row in words, for every surface that states it in text: the
 * fields it names, the ones past them counted.
 */
export function rowWords(
  row: ChangeRow,
  t: T,
  values: ValueWords = plainValue
): string {
  const what = row.what;
  switch (what.says) {
    case "created":
      return t("changes", "journalCreated", { kind: row.kind });
    case "deleted":
      return t("changes", "journalDeleted", { kind: row.kind });
    case "generation":
      return t("changes", "nameOnlyGeneration", {
        from: what.from ?? "∅",
        to: what.to ?? "∅",
      });
    case "changed": {
      const fields = what.fields.map((field) => fieldWords(field, t, values));
      if (what.more > 0)
        fields.push(t("changes", "moreFields", { n: what.more }));
      return fields.join("; ");
    }
  }
}

/** What one class of row let go, in the words that say why. */
export function letGoWords(
  item: { letGo: LetGo; of: keyof LetGoes },
  t: T,
  clock: (ms: number) => string
): string {
  const at = clock(item.letGo.before);
  if (item.letGo.cleared) return t("changes", "letGoCleared", { at });
  const key = {
    changes: "letGoChanges",
    warnings: "letGoWarnings",
    normal: "letGoNormal",
  } as const;
  return t("changes", key[item.of], { at });
}

/**
 * The spans that watched `kind`: each followed span that names it, where any
 * does, otherwise the ones that read every other kind by name. A followed
 * span from before the kind was served did not watch it, and spoke for it.
 */
export function spansFor<S extends SpanLike & { kinds?: string[] }>(
  spans: { followed: S[]; meta: S[] } | undefined,
  kind: string
): S[] {
  if (!spans) return [];
  const naming = spans.followed.filter((span) => span.kinds?.includes(kind));
  return naming.length > 0 ? naming : spans.meta;
}

/** Whether a row is a change rather than one of the cluster's events. */
export const isChange = (row: TimelineRow): row is ChangeRow =>
  row.what.says !== "event";

/** Whether the connection held now recorded `row`: it is this cluster's, whatever the name was before. */
export function recordedNow(
  row: Pick<TimelineRow, "seq">,
  vouched: readonly SeqStretch[] | undefined
): boolean {
  return (vouched ?? []).some(
    (stretch) => stretch.last === null && row.seq >= stretch.first
  );
}

/**
 * Whether a connection read to be this cluster, or the one held now,
 * recorded `row`. One no read placed may be another cluster's that had the
 * name; with no word of what was vouched for, none is.
 */
export function placedBy(
  row: Pick<TimelineRow, "seq">,
  vouched: readonly SeqStretch[] | undefined
): boolean {
  return (vouched ?? []).some(
    (stretch) =>
      row.seq >= stretch.first &&
      (stretch.last === null || row.seq <= stretch.last)
  );
}

/** A stretch this app was watching a cluster. `to` is null while it still is. */
export type { ObservedSpan };

/** What a span watched and was not let see; every list absent or empty means none. */
export type SpanCover = Partial<
  Pick<ObservedSpan, "unwatched" | "unwatchedIn" | "scope" | "kinds">
>;

/** A span as the functions here read it: what it watched may be left out where it was none. */
export type SpanLike = Pick<ObservedSpan, "from" | "seenAt" | "to"> & SpanCover;

/** Whether the span was refused `kind` in `namespace`, `null` asking about every namespace it watched. */
function refusedIn(
  span: SpanCover,
  kind: string,
  namespace: string | null
): boolean {
  if (span.unwatched?.includes(kind)) return true;
  return (span.unwatchedIn ?? []).some(
    (entry) =>
      entry.startsWith(`${kind}/`) &&
      (namespace === null || entry === `${kind}/${namespace}`)
  );
}

/** What a span was refused within `scope`, `[]` for every namespace; `null` where it watched all of it. */
function refusedWithin(
  span: SpanCover,
  scope: readonly string[]
): SpanCover | null {
  if (!span.unwatched?.length && !span.unwatchedIn?.length) return null;
  const unwatchedIn = (span.unwatchedIn ?? []).filter(
    (entry) =>
      scope.length === 0 || scope.includes(entry.slice(entry.indexOf("/") + 1))
  );
  return span.unwatched?.length || unwatchedIn.length
    ? { unwatched: span.unwatched, unwatchedIn, scope: span.scope }
    : null;
}

/** Each kind a span was refused, with the namespaces it was refused in; `[]` is the whole cluster. */
export function refusedWhere(span: SpanCover): Map<string, string[]> {
  const where = new Map<string, string[]>();
  for (const kind of span.unwatched ?? []) where.set(kind, span.scope ?? []);
  for (const entry of span.unwatchedIn ?? []) {
    const [kind, namespace] = entry.split("/");
    where.set(kind, [...(where.get(kind) ?? []), namespace]);
  }
  return where;
}

/** How many kinds a screen names before it counts them instead. */
export const NAMED_KINDS = 5;

/**
 * The kinds a span was refused, each with where, in words, or `null` when it
 * watched them all; `ended` for a span that is over. Past `limit` kinds in
 * one place they are counted, not named: a namespace-bound reader's footer
 * was ninety names.
 */
export function unwatchedWords(
  span: SpanCover,
  t: T,
  ended = false,
  limit = Number.POSITIVE_INFINITY
): string | null {
  const kindsAt = new Map<string, { kinds: string[]; where: string[] }>();
  for (const [kind, where] of refusedWhere(span)) {
    const key = [...where].sort().join();
    const same = kindsAt.get(key) ?? { kinds: [], where };
    same.kinds.push(kind);
    kindsAt.set(key, same);
  }
  const said = [...kindsAt.values()].map(({ kinds, where }) =>
    t("changes", ended ? "unwatchedRefusedThen" : "unwatchedRefused", {
      kinds:
        kinds.length > limit
          ? t("changes", "kindsCount", { n: kinds.length })
          : kinds.join(", "),
      where: namespacesWhere(where, t),
    })
  );
  return said.length > 0 ? said.join(" · ") : null;
}

/**
 * The spans that watched every one of `kinds` in every one of `namespaces`,
 * `[]` meaning all of them. A span under kube-system watched nothing in shop.
 */
export function spansCovering<S extends SpanLike>(
  spans: readonly S[],
  {
    kinds,
    namespaces,
  }: { kinds: readonly string[]; namespaces: readonly string[] }
): S[] {
  return spans.filter(
    (span) =>
      !kinds.some((kind) =>
        namespaces.length === 0
          ? refusedIn(span, kind, null)
          : namespaces.some((namespace) => refusedIn(span, kind, namespace))
      ) &&
      (!span.scope?.length ||
        (namespaces.length > 0 &&
          namespaces.every((namespace) => span.scope?.includes(namespace))))
  );
}

/**
 * Where both sets of spans watched: a timeline whose rows come from two
 * watches was watched only where both were, so a gap in either is a gap.
 */
export function bothCovering(
  a: readonly SpanLike[],
  b: readonly SpanLike[]
): SpanLike[] {
  const end = (span: SpanLike) => span.to ?? Number.POSITIVE_INFINITY;
  const runs = (spans: readonly SpanLike[]) => {
    const out: SpanLike[] = [];
    for (const span of [...spans].sort((x, y) => x.from - y.from)) {
      const last = out.at(-1);
      if (last && span.from <= end(last)) {
        if (end(span) > end(last)) last.to = span.to;
        last.seenAt = Math.max(last.seenAt, span.seenAt);
      } else out.push({ from: span.from, to: span.to, seenAt: span.seenAt });
    }
    return out;
  };
  const [x, y] = [runs(a), runs(b)];
  const out: SpanLike[] = [];
  for (let i = 0, j = 0; i < x.length && j < y.length;) {
    const from = Math.max(x[i].from, y[j].from);
    const to = Math.min(end(x[i]), end(y[j]));
    if (to > from)
      out.push({
        from,
        to: Number.isFinite(to) ? to : null,
        seenAt: Math.min(x[i].seenAt, y[j].seenAt),
      });
    if (end(x[i]) < end(y[j])) i += 1;
    else j += 1;
  }
  return out;
}

/** The kind the cluster's events are, as the followed spans name it. */
const EVENT_KIND = "Event";

/**
 * The spans that watched what one object's timeline draws under `show`:
 * each kind's changes, on the source that reads it, and the cluster's events,
 * which the followed watches read whatever the object's kind. `watching` is
 * the first kind's, for the words a gap is said in.
 */
export function coverageOf(
  spans: { followed: ObservedSpan[]; meta: ObservedSpan[] } | undefined,
  kinds: readonly string[],
  namespaces: readonly string[],
  show: Show
): { covering: SpanLike[]; watching: SpanLike[] } {
  const parts: { covering: SpanLike[]; watching: SpanLike[] }[] = [];
  const read = (of: SpanLike[], kind: string) =>
    parts.push({
      covering: spansCovering(of, { kinds: [kind], namespaces }),
      watching: spansWatching(of, [kind]),
    });
  if (show !== "warnings")
    for (const kind of new Set(kinds)) read(spansFor(spans, kind), kind);
  if (show !== "changes") read(spans?.followed ?? [], EVENT_KIND);
  if (parts.length === 0) return { covering: [], watching: [] };
  return {
    covering: parts
      .map((part) => part.covering)
      .reduce((all, next) => bothCovering(all, next)),
    watching: parts[0].watching,
  };
}

/** The spans that watched every one of `kinds` somewhere, whatever namespaces they were on. */
export function spansWatching<S extends SpanLike>(
  spans: readonly S[],
  kinds: readonly string[]
): S[] {
  return spans.filter(
    (span) => !kinds.some((kind) => span.unwatched?.includes(kind))
  );
}

const GAP_WORDS = {
  quiet: ["watchedQuietBrief", "watchedQuiet", "watchedQuiet"],
  changed: ["watchedSpanBrief", "watchedSpan", "watchedSpan"],
  part: ["partScopeBrief", "partScope", "partScopeStill"],
  partOfAll: ["partAllBrief", "partAll", "partAllStill"],
  elsewhere: ["outsideScopeBrief", "outsideScope", "outsideScopeStill"],
  unobserved: ["notObservedBrief", "notObserved", "notObservedStill"],
} as const;

/**
 * A gap in words; one under a minute by its length, which minutes would draw
 * as 20:23 to 20:23. One still running has no length yet, only a start: a
 * length read while it grew changed the words of a stretch that had ended.
 * `watched` for a stretch that was: quiet, or one whose rows say what changed.
 */
export function gapWords(
  gap: Gap,
  t: T,
  clock: (ms: number) => string,
  watched: false | "quiet" | "changed" = false
): string {
  const ms = gap.to - gap.from;
  const [brief, long, still] =
    GAP_WORDS[
      watched
        ? watched
        : gap.partial
          ? gap.partial.missed.length > 0
            ? "part"
            : "partOfAll"
          : gap.elsewhere
            ? "elsewhere"
            : "unobserved"
    ];
  const names = gap.partial && {
    watched: listWords(gap.partial.watched, t),
    missed: listWords(gap.partial.missed, t),
  };
  if (gap.running && !watched)
    return t("changes", still, { from: clock(gap.from), ...names });
  return ms < 60_000
    ? t("changes", brief, {
        n: Math.max(1, Math.round(ms / 1000)),
        at: clock(gap.from),
        ...names,
      })
    : t("changes", long, {
        from: clock(gap.from),
        to: clock(gap.to),
        ...names,
      });
}

/**
 * Where the rows older than the running watch came from: this app recorded
 * them while it watched earlier, first start to last end of the spans that
 * hold them, whatever namespaces those spans watched, as the rows themselves
 * were. `null` when every row is the running watch's own.
 */
export function earlierRowsWords(
  spans: readonly SpanLike[],
  items: readonly ChangeItem[],
  since: number,
  t: T,
  clock: (ms: number) => string
): string | null {
  const older = items.flatMap((item) =>
    item.kind === "journal" && item.at < since ? [item.at] : []
  );
  if (older.length === 0) return null;
  const holds = (span: SpanLike, at: number) =>
    at >= span.from && at <= (span.to ?? span.seenAt);
  const held = spans
    .filter((span) => span.from < since && older.some((at) => holds(span, at)))
    .flatMap((span) => [span.from, Math.min(span.to ?? span.seenAt, since)]);
  // A relist writes its rows just before its span opens.
  const loose = older.filter((at) => !spans.some((span) => holds(span, at)));
  const ends = [...held, ...loose];
  return t("changes", "earlierRows", {
    since: clock(since),
    from: clock(Math.min(...ends)),
    to: clock(Math.max(...ends)),
  });
}

/**
 * The stretches `spans` watched within [from, to] that need a row to say
 * so: one that recorded no row, since Lena's page said nothing about the
 * nine quiet minutes it had watched before a scope switch, and one whose
 * watch was refused a kind within `scope`, rows or none: a kind nobody was
 * let watch did not have a quiet hour, and another kind's rows do not speak
 * for it. The one still running has the header's own line.
 */
export function watchedStretches(
  spans: readonly SpanLike[],
  items: readonly ChangeItem[],
  from: number,
  to: number,
  scope: readonly string[] = [],
  /** Change rows before this were let go: a stretch reaching back past it is not known quiet. */
  knownFrom = Number.NEGATIVE_INFINITY
): ChangeItem[] {
  const stretches: (Gap & { refused: SpanCover | null })[] = [];
  const clipped = spans
    .filter((span) => span.from < to && (span.to ?? to) > from)
    .sort((a, b) => a.from - b.from);
  for (const span of clipped) {
    const start = Math.max(span.from, from);
    const end = Math.min(span.to ?? to, to);
    if (end <= start) continue;
    const refused = refusedWithin(span, scope);
    const last = stretches.at(-1);
    if (
      last &&
      start <= last.to &&
      (last.refused === refused ||
        JSON.stringify(last.refused) === JSON.stringify(refused))
    )
      last.to = Math.max(last.to, end);
    else stretches.push({ from: start, to: end, refused });
  }
  const changes: number[] = [];
  for (const item of items) if (item.kind === "journal") changes.push(item.at);
  changes.sort((a, b) => a - b);
  let change = 0;
  const rows: ChangeItem[] = [];
  for (const stretch of stretches) {
    if (stretch.to >= to) continue;
    while (change < changes.length && changes[change] < stretch.from) change++;
    const quiet =
      stretch.from >= knownFrom &&
      (change === changes.length || changes[change] > stretch.to);
    const { refused } = stretch;
    if (quiet || refused)
      rows.push({
        kind: "watched",
        at: stretch.to,
        gap: { from: stretch.from, to: stretch.to },
        quiet,
        ...(refused && { refused }),
      });
  }
  return rows;
}

/**
 * When the running watch began, if it has recorded no change since; `null`
 * otherwise, where changes since were let go or not read yet, or where the
 * rows read were warnings only and no change was read at all.
 */
export function quietSince(
  watching: Pick<ObservedSpan, "from"> | undefined,
  items: readonly ChangeItem[],
  knownFrom: number,
  show: Show
): number | null {
  if (!watching || show === "warnings" || knownFrom > watching.from)
    return null;
  return items.some(
    (item) =>
      item.kind !== "gap" &&
      item.kind !== "watched" &&
      item.kind !== "letGo" &&
      item.kind !== "event" &&
      item.at !== null &&
      item.at >= watching.from
  )
    ? null
    : watching.from;
}

/** The end of a window drawn at `now`, never before a moment the spans hold: a clock read to the half minute lags a span just ended. */
export function windowEnd(spans: readonly SpanLike[], now: number): number {
  let end = now;
  for (const span of spans)
    end = Math.max(end, span.from, span.seenAt, span.to ?? span.from);
  return end;
}

/** Where the watch running at `now` began to see these spans' scope without a break, by the rule `gapsOf` draws gaps with; `null` when nothing watches at `now`. */
export function watchedSince(
  spans: readonly SpanLike[],
  now: number
): number | null {
  let start: number | null = null;
  let end = Number.NEGATIVE_INFINITY;
  for (const span of [...spans].sort((a, b) => a.from - b.from)) {
    if (start === null || span.from > end) start = span.from;
    end = Math.max(end, span.to ?? Math.max(span.seenAt, now));
  }
  return start !== null && end >= now ? start : null;
}

export interface Gap {
  from: number;
  to: number;
  /** The app was watching these kinds the whole time, in other namespaces: the object was outside the scope, not unwatched. */
  elsewhere?: boolean;
  /** Of the scope's namespaces, the ones watched the whole time and the rest; no rest where the scope is every namespace. */
  partial?: { watched: string[]; missed: string[] };
  /** It reaches the end of the window: nothing covers it yet, so it has a start and no length. */
  running?: boolean;
}

/**
 * The parts of [from, to] no span covers. The whole window, when nothing was
 * ever watched.
 *
 * A span with no `to` is the one this process is still heartbeating —
 * rehydration closes every other one at its `seenAt` — so it covers up to the
 * end of the window. Ending it at `seenAt` instead drew a "Not observed" box
 * for the seconds since the last heartbeat, on a cluster being watched
 * perfectly.
 *
 * `watching` is every span that watched the kinds, in any namespace. A gap is
 * cut wherever what they watched changes, and each part says what that was:
 * nothing, part of the scope, or only namespaces outside it.
 */
export function gapsOf(
  spans: readonly SpanLike[],
  from: number,
  to: number,
  watching?: readonly SpanLike[],
  /** The namespaces the page shows, `[]` for all: a gap where some were watched says which. */
  scope: readonly string[] = []
): Gap[] {
  // A run killed before its first heartbeat closes where it began: it saw no moment, and split one gap into two.
  const covered = spans
    .filter((span) => span.to === null || span.to > span.from)
    .map((span) => ({
      from: span.from,
      to: span.to ?? Math.max(span.seenAt, to),
    }))
    .filter((span) => span.to > from && span.from <= to)
    .sort((a, b) => a.from - b.from);
  const gaps: Gap[] = [];
  let cursor = from;
  for (const span of covered) {
    if (span.from > cursor) gaps.push({ from: cursor, to: span.from });
    cursor = Math.max(cursor, span.to);
  }
  if (cursor < to) gaps.push({ from: cursor, to, running: true });
  // When the two lists are identical, no watch can add detail inside a gap.
  if (
    !watching ||
    !gaps.length ||
    (watching.length === spans.length &&
      watching.every((span, i) => span === spans[i]))
  )
    return gaps;
  const edges: { at: number; span: SpanLike; opening: boolean }[] = [];
  for (const span of watching) {
    const end = span.to ?? Math.max(span.seenAt, to);
    if (end <= span.from || end <= from || span.from >= to) continue;
    edges.push(
      { at: span.from, span, opening: true },
      { at: end, span, opening: false }
    );
  }
  edges.sort((a, b) => a.at - b.at);

  // The gaps are in time order. Carry watches across them, including changes while fully covered.
  let edge = 0;
  const active = new Set<SpanLike>();
  const parts: Gap[] = [];
  for (const gap of gaps) {
    let start = gap.from;
    let last: Gap | undefined;
    while (start < gap.to) {
      while (edge < edges.length && edges[edge].at <= start) {
        const { span, opening } = edges[edge++];
        if (opening) active.add(span);
        else active.delete(span);
      }
      const end = Math.min(gap.to, edges[edge]?.at ?? gap.to);
      const part = { from: start, to: end, ...watchedIn([...active], scope) };
      if (last && sameWatch(last, part)) last.to = end;
      else {
        parts.push(part);
        last = part;
      }
      start = end;
    }
    if (gap.running && last) last.running = true;
  }
  return parts;
}

/** What the spans over one part of a gap watched, as the gap's words need it. */
function watchedIn(
  over: readonly SpanLike[],
  scope: readonly string[]
): Pick<Gap, "elsewhere" | "partial"> {
  if (over.length === 0) return {};
  const watched =
    scope.length > 0
      ? scope.filter((name) => over.some((span) => span.scope?.includes(name)))
      : [...new Set(over.flatMap((span) => span.scope ?? []))].sort();
  if (watched.length === 0) return { elsewhere: true };
  const missed = scope.filter((name) => !watched.includes(name));
  // Every namespace of the scope watched and still not covering: refused the kind there.
  if (scope.length > 0 && missed.length === 0) return {};
  return { elsewhere: true, partial: { watched, missed } };
}

const sameWatch = (a: Gap, b: Gap) =>
  Boolean(a.elsewhere) === Boolean(b.elsewhere) &&
  a.partial?.watched.join() === b.partial?.watched.join();

/** What a revision could be said about, against the revision before it. */
export type Comparison =
  /** Nothing older is on the cluster to compare with. */
  | { state: "oldest" }
  /** One of the two templates did not parse: not a revision that ran nothing. */
  | { state: "unread" }
  | {
      state: "compared";
      changes: FieldChange[];
      /** Every other field of the template that differs; `null` where the whole templates were not read. */
      others: FieldChange[] | null;
      /** Revisions between the two the cluster no longer holds. */
      missing: number;
    };

export type ChangeItem =
  | {
      kind: "revision";
      at: number | null;
      revision: Revision;
      against: Comparison;
      /**
       * Its backing object is older than the revision before it, which is
       * what a rollback leaves: the controller re-adopts the existing object
       * and only bumps its revision. `at` is when that object was created,
       * not when it became current, and nothing records the latter.
       */
      readopted: boolean;
    }
  | { kind: "delivery"; at: number | null; revision: DeliveryRevision }
  | { kind: "helm"; at: number | null; revision: HelmRevision }
  /** A change this app recorded; `unplaced` where no read placed it, see {@link placedBy}. */
  | { kind: "journal"; at: number; row: ChangeRow; unplaced: boolean }
  /** A series of the cluster's events, at its last occurrence. */
  | {
      kind: "event";
      at: number;
      row: TimelineRow;
      event: EventInfo;
      unplaced: boolean;
    }
  /** Rows of one class older than this were let go, to a bound or by the reader: what was there is not known. */
  | { kind: "letGo"; at: number; letGo: LetGo; of: keyof LetGoes }
  | { kind: "gap"; at: number; gap: Gap }
  /** A stretch watched: `quiet` with nothing recorded, said so it is not read as unaccounted for; `refused` is what its watch was not let see. */
  | {
      kind: "watched";
      at: number;
      gap: Gap;
      quiet: boolean;
      refused?: SpanCover;
    }
  /** The object's `creationTimestamp`: nothing before it is this object's history. */
  | { kind: "created"; at: number };

function ms(value: string | null): number | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : parsed;
}

export interface TimelineInput {
  revisions: Revision[];
  deliveries: DeliveryRevision[];
  helm: HelmRevision[];
  /** What the timeline recorded, newest first, as it reads it. */
  journal: readonly TimelineRow[];
  /** Which of those rows a read placed; absent, none was. */
  vouched: readonly SeqStretch[] | undefined;
  spans: readonly SpanLike[];
  /** Every span that watched these kinds in any namespace; see {@link gapsOf}. */
  watching?: readonly SpanLike[];
  /** The namespaces the timeline is about, `[]` or absent for all. */
  scope?: readonly string[];
  window: { from: number; to: number };
  /** The object's `creationTimestamp`, where the timeline is one object's. */
  createdAt?: string | null;
  /** Which rows to draw; `all` where absent. */
  show?: Show;
  /** What each class of row let go; a stretch before it is not known. */
  letGo?: LetGoes;
  /** Older rows than this were not read yet: the timeline ends here until they are. */
  readFrom?: number | null;
}

/** The classes of row each filter draws, so a let-go line is said only where its rows would be. */
const CLASSES_SHOWN: Record<Show, readonly (keyof LetGoes)[]> = {
  all: ["changes", "warnings", "normal"],
  changes: ["changes"],
  warnings: ["warnings"],
};

/**
 * Since when every change row is in hand: past a let-go line some were not
 * kept, below the rows read so far some were not read yet, and after a read
 * that failed nothing since is.
 */
export function changesKnownFrom(
  read:
    | {
        letGo: LetGoes | undefined;
        readFrom: number | null;
        error?: Error | null;
      }
    | undefined
): number {
  if (read?.error) return Number.POSITIVE_INFINITY;
  return Math.max(
    read?.letGo?.changes?.before ?? Number.NEGATIVE_INFINITY,
    read?.readFrom ?? Number.NEGATIVE_INFINITY
  );
}

export const newestFirst = (a: ChangeItem, b: ChangeItem) =>
  (b.at ?? -Infinity) - (a.at ?? -Infinity);

/** Two lists already newest first, as one: the recorded rows are never sorted again. */
export function merged(rows: ChangeItem[], rest: ChangeItem[]): ChangeItem[] {
  const out: ChangeItem[] = [];
  let i = 0;
  let j = 0;
  while (i < rows.length || j < rest.length) {
    if (
      j === rest.length ||
      (i < rows.length && newestFirst(rows[i], rest[j]) <= 0)
    )
      out.push(rows[i++]);
    else out.push(rest[j++]);
  }
  return out;
}

export function comparisonOf(
  older: Revision | null,
  newer: Revision
): Comparison {
  if (!older) return { state: "oldest" };
  if (!older.templateKnown || !newer.templateKnown) return { state: "unread" };
  const missing =
    older.number !== null && newer.number !== null
      ? Math.max(0, newer.number - older.number - 1)
      : 0;
  const changes = diffRevisions(older, newer);
  return {
    state: "compared",
    changes,
    others: otherDifferences(older, newer, changes),
    missing,
  };
}

/** Everything on one clock, newest first, with the unwatched stretches in it. */
export function timelineOf(input: TimelineInput): ChangeItem[] {
  const show = input.show ?? "all";
  const changes = show !== "warnings";
  const byNumber = changes
    ? [...input.revisions].sort(
        (a, b) =>
          (a.number ?? -Infinity) - (b.number ?? -Infinity) ||
          (ms(a.at) ?? 0) - (ms(b.at) ?? 0)
      )
    : [];
  const rest: ChangeItem[] = byNumber.map((revision, index) => {
    const older = index === 0 ? null : byNumber[index - 1];
    const at = ms(revision.at);
    const olderAt = older ? ms(older.at) : null;
    return {
      kind: "revision",
      at,
      revision,
      against: comparisonOf(older, revision),
      readopted: at !== null && olderAt !== null && at < olderAt,
    };
  });
  if (changes) {
    for (const revision of input.deliveries)
      rest.push({ kind: "delivery", at: ms(revision.at), revision });
    for (const revision of input.helm)
      rest.push({ kind: "helm", at: ms(revision.updated), revision });
  }
  // An object sixteen minutes old was not unobserved a week ago: it did not
  // exist. Its timeline starts where it does. Rows not read yet are below the
  // end of what is drawn, and so is everything else that old.
  const born = ms(input.createdAt ?? null);
  const from = Math.max(
    input.window.from,
    born ?? Number.NEGATIVE_INFINITY,
    input.readFrom ?? Number.NEGATIVE_INFINITY
  );
  const rows: ChangeItem[] = [];
  for (const row of input.journal) {
    if (row.at < from) continue;
    if (row.what.says === "event") {
      if (show === "changes") continue;
      if (show === "warnings" && row.what.event.type !== "Warning") continue;
      rows.push({
        kind: "event",
        at: row.at,
        row,
        event: row.what.event,
        unplaced: !placedBy(row, input.vouched),
      });
    } else if (changes)
      rows.push({
        kind: "journal",
        at: row.at,
        row: row as ChangeRow,
        unplaced: !placedBy(row, input.vouched),
      });
  }
  if (born !== null && born >= from && changes) {
    const watchedBirth = input.journal.some(
      (row) => row.what.says === "created" && row.at >= born
    );
    if (!watchedBirth) rest.push({ kind: "created", at: born });
  }
  for (const of of CLASSES_SHOWN[show]) {
    const letGo = input.letGo?.[of];
    if (letGo && letGo.before >= from)
      rest.push({ kind: "letGo", at: letGo.before, letGo, of });
  }
  for (const gap of gapsOf(
    input.spans,
    from,
    input.window.to,
    input.watching,
    input.scope
  ))
    rest.push({ kind: "gap", at: gap.to, gap });
  const drawn =
    input.readFrom == null
      ? rest
      : rest.filter((item) => item.at === null || item.at >= from);
  return merged(rows, drawn.sort(newestFirst));
}

/**
 * What the Changes tab holds, each kind of row counted in its own words: the
 * changes this app saw are the number the shared file's "What changed" gives.
 */
export function changesCount(items: readonly ChangeItem[], t: T): string {
  const n = (kind: ChangeItem["kind"]) =>
    items.filter((item) => item.kind === kind).length;
  const parts = [
    [n("journal"), "changesSeen"],
    [n("event"), "eventSeries"],
    [n("revision"), "revisionCount"],
    [n("delivery"), "deliveryCount"],
    [n("helm"), "releases"],
  ] as const;
  return parts
    .filter(([count]) => count > 0)
    .map(([count, key]) => t("count", key, { n: count }))
    .join(" · ");
}

/** Where a workload says plain Helm installed it. */
export function helmReleaseOf(
  annotations: Record<string, string>,
  namespace: string
): { name: string; namespace: string } | null {
  const name = annotations[HELM_RELEASE_NAME];
  if (!name) return null;
  return { name, namespace: annotations[HELM_RELEASE_NAMESPACE] ?? namespace };
}

/**
 * The kinds a filter cannot answer for in the running watch: Event for the
 * warnings, every other refused kind for the changes. `null` where it can.
 */
export function refusedFor(
  show: Show,
  watching: SpanCover | undefined,
  t: T
): string | null {
  if (!watching || show === "all") return null;
  const kinds = [...refusedWhere(watching).keys()].filter((kind) =>
    show === "warnings" ? kind === "Event" : kind !== "Event"
  );
  return kinds.length > 0
    ? t("changes", "showRefused", { kinds: kinds.join(", ") })
    : null;
}

/** What the index's name-only reading covers, said once under the page, and the span whose refusals follow it. */
export function metaWords(
  meta: readonly SpanLike[],
  t: T,
  clock: (ms: number) => string
): { said: string; open: SpanLike | null } {
  const open = meta.find((span) => span.to === null) ?? null;
  return {
    said: open
      ? t("changes", "metaSince", { since: clock(open.from) })
      : t("changes", "metaNotNow"),
    open,
  };
}

/** The revision a change row names as the one before it, where the object named one. */
export function revisionBefore(
  row: ChangeRow,
  revisions: readonly Revision[]
): Revision | null {
  if (row.what.says !== "changed" || row.what.before === null) return null;
  const before = row.what.before;
  return (
    revisions.find((revision) =>
      row.kind === "Deployment"
        ? revision.number !== null && String(revision.number) === before
        : revision.name === before
    ) ?? null
  );
}
