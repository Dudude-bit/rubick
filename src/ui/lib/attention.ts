/**
 * What needs attention in a scope, as one list for every surface that counts
 * it: the Overview's panel, the sidebar badge, the status bar and Share.
 *
 * Nothing here judges an object. Each kind is handed to the reader its own
 * page uses (the backend's problems for pods, workloads, Jobs and nodes;
 * `serviceHealthOf`, `ingressHealthOf` and `autoscalerVerdict` for the
 * rest), and this only collects what they flag, worst first, beside every
 * kind it could not look at.
 */

import type {
  AutoscalerInfo,
  ClusterOverview,
  OverviewUnread,
  ClusterProblem,
  EventsShort,
  IngressHealthInput,
  PersistentVolumeClaimInfo,
  PodWorkload,
  ProblemDetail,
  Scoped,
  ServiceHealthInputs,
} from "@/generated/types";
import type { T } from "@/i18n/useT";
import {
  claimCause,
  claimCauseText,
  causeRole,
  type ClaimReads,
} from "@/lib/claim-cause";
import { ERROR_CODES, errorCode, errorToShow } from "@/lib/error-utils";
import { autoscalerVerdict, type Autoscaler } from "@/lib/governance";
import { namespacesWhere } from "@/lib/namespace-scope";
import { sameCause } from "@/lib/pod-cause";
import { policyNamesOf } from "@/lib/policy-door";
import { parseRefusal } from "@/lib/refusal";
import { keptByName } from "@/lib/kept-by-name";
import { formatWhen } from "@/lib/utils";
import { kindFacts } from "@/lib/resource-registry";
import { isRolloutCode, ownStatusWord, rolloutWord } from "@/lib/status-words";
import {
  ingressHealthWords,
  unreadCode,
  type IngressHealth,
} from "@/lib/ingress-health";
import {
  STEP_WORD,
  type GatewayPulse,
  type RouteKindRefused,
  type RouteRow,
  type RoutesBoard,
} from "@/lib/route-rows";
import {
  serviceHealthOf,
  serviceHealthWords,
  type ServiceHealth,
  type StopCause,
  shutUnchecked,
  shutUncheckedText,
} from "@/lib/service-health";

export type AttentionTone = "err" | "warn";

export type AttentionDetail =
  | ProblemDetail
  | { says: "ours"; text: string }
  | ({ says: "stopCause" } & StopCause);

export interface AttentionItem {
  key: string;
  tone: AttentionTone;
  kind: string;
  name: string;
  namespace: string | null;
  /** The cluster's word for it, or the verdict its reader prints. */
  reason: string;
  detail: AttentionDetail | null;
  since: string | null;
  restarts: number | null;
  /** The failed pods a failed Job's row stands for instead of listing them, or the replaced pods of one workload. */
  foldedPods: number | null;
  /** Pods their controller already replaced: a record, ranked after what is down now. */
  replaced: boolean;
  /** The workload a pod's row belongs to, whose row the list draws it under. */
  workload?: PodWorkload;
  /** The node a pod's row ran on: where that node's row says it went down, the pod is drawn under it. */
  node?: string;
  /** Where the row opens: the object itself, or what an autoscaler scales. */
  opens: { kind: string; name: string; namespace: string | null };
  /** The IngressClass it asks for that nothing serves, and what else is wrong with it. */
  unservedClass?: { name: string; rest: string | null };
  /** The NetworkPolicies that shut a Service, keyed by the sentence other Services here may share. */
  shutBy?: { key: string; policies: string[] };
  /** The last answer about it, kept while the reads that would tell it again fail. */
  stale?: boolean;
  /** Where `stale`: when the answer it is kept from came, and whether the reads since were refused rather than failed. */
  lastKnown?: { at: number; refused: boolean };
  /** The autoscaler it was judged from, so a reader words it as the workload's page does. */
  autoscaler?: Autoscaler;
}

/** What Gateway API has to say about a scope, as the rail's marks read it. */
export interface GatewayApiInputs {
  /** Whether the cluster serves Gateway API at all: unknown until discovery answers. */
  installed: Answer<boolean>;
  served: ReadonlySet<string>;
  routeKinds: readonly string[];
  /** The Gateways and classes every verdict rests on, read across the cluster. */
  topology: { known: boolean; refused: boolean; error: unknown };
  routes: Answer<{
    unread: readonly Unread[];
    refused: readonly RouteKindRefused[];
  }> & { refused: boolean };
  backingError: unknown;
  board: RoutesBoard;
  /** Each Gateway in scope that leaves everything through it dead. */
  pulse: readonly GatewayPulse[];
}

/** A reach, or one object's input, that could not be read. */
export interface Unread {
  namespace: string | null;
  code: string;
  message: string;
}

export interface AttentionCheck {
  kind: string;
  state: "read" | "reading" | "unread";
  unread: Unread[];
  /** Read, but not to its end: what it found stands, and more may be missing. */
  partial?: boolean;
}

/** A read of `scope` that failed whole, as each namespace it asked lost it, or as the cluster's when it asked the cluster. */
export const failedWhole = (
  scope: readonly string[] | null,
  error: unknown
): Unread[] =>
  (scope ?? [null]).map((namespace) => ({
    namespace,
    code: errorCode(error),
    message: errorToShow(error),
  }));

/** Where reads went unread, in words: one namespace, several, or the whole cluster. */
export const unreadWhere = (unread: readonly Unread[], t: T): string =>
  namespacesWhere(
    unread.flatMap((entry) => (entry.namespace ? [entry.namespace] : [])),
    t
  );

/** An unread check every reach of which refused it, rather than failed. */
export const checkRefused = (check: AttentionCheck): boolean =>
  check.state === "unread" &&
  check.unread.length > 0 &&
  check.unread.every((entry) => entry.code === ERROR_CODES.PERMISSION);

/**
 * What a refused check was refused, out of the server's own sentences: the
 * API verb, and the resource where it is not the check's own kind. A Service
 * row whose NetworkPolicies were refused does not say its list was.
 */
export const refusedVerb = (check: AttentionCheck): string | undefined => {
  if (!checkRefused(check)) return undefined;
  const refusals = check.unread.flatMap(
    (entry) => parseRefusal(entry.message) ?? []
  );
  if (refusals.length === 0) return undefined;
  const own = kindFacts(check.kind)?.plural;
  const resources = [...new Set(refusals.map((refusal) => refusal.resource))];
  return resources.every((resource) => resource === own)
    ? refusals[0].verb
    : `${refusals[0].verb} ${resources.join(", ")}`;
};

/** What a check not read says of itself, as Not checked words it: still reading, refused and where, or failed. */
export function checkSaid(check: AttentionCheck, t: T): string {
  const refused = checkRefused(check);
  const verb = refusedVerb(check);
  const word =
    check.state === "reading"
      ? t("cluster", "attentionStillReading")
      : check.partial
        ? t("cluster", "attentionPartial")
        : refused
          ? verb
            ? t("cluster", "attentionForbidden", { verb })
            : t("cluster", "attentionRefused")
          : t("cluster", "attentionFailed");
  return refused || check.unread.some((entry) => entry.namespace)
    ? `${word} ${unreadWhere(check.unread, t)}`
    : word;
}

export interface Attention {
  /** As `ranked` orders them: a node that went down, then what began today, then the undated, then the long-standing, worst first in each. */
  items: AttentionItem[];
  /** Every problem, counting the rows the backend's ranked list cut. */
  total: number;
  checks: AttentionCheck[];
  /** Every kind in `checks` was read: only then is an empty list "nothing". */
  complete: boolean;
  worst: AttentionTone | null;
  /** Each namespace's problems, counting the rows the backend's cut dropped. */
  byNamespace: ReadonlyMap<string, number>;
  /** What a workload's controller says where its pods went unread: named as not checked, never counted. */
  unconfirmed: AttentionItem[];
}

/** The unread reach of `item`'s kind that covers where it lives, if a check lost one. */
function lostReach(
  checks: readonly AttentionCheck[],
  item: Pick<AttentionItem, "kind" | "namespace">
): Unread | undefined {
  for (const check of checks) {
    if (check.state !== "unread" || check.partial || check.kind !== item.kind)
      continue;
    const entry = check.unread.find(
      (each) => each.namespace === null || each.namespace === item.namespace
    );
    if (entry) return entry;
  }
  return undefined;
}

/** Whether a row rests on a kind or a namespace whose read failed or was refused: last known, not current. */
export const itemIsStale = (
  attention: Pick<Attention, "checks">,
  item: Pick<AttentionItem, "kind" | "namespace" | "stale">
): boolean =>
  item.stale === true || lostReach(attention.checks, item) !== undefined;

/**
 * `item` as last known where a check of its kind lost the reach it lives in,
 * dated by the answer it came from: one sentence for every reader, the
 * Overview's row, the list's chip, the peek and Share. A pod row stood
 * "not rechecked" with no time under one that had one.
 */
function lastKnownOf(
  item: AttentionItem,
  checks: readonly AttentionCheck[],
  at: number | undefined
): AttentionItem {
  if (item.stale) return item;
  const lost = lostReach(checks, item);
  if (!lost) return item;
  return {
    ...item,
    stale: true,
    ...(at !== undefined && {
      lastKnown: { at, refused: lost.code === ERROR_CODES.PERMISSION },
    }),
  };
}

/** What a last-known row adds after its words, in every reader: not rechecked, and the time it is known at, or why there is none. */
export const notRecheckedWords = (
  t: T,
  at: number | undefined,
  time: (ms: number) => string = (ms) => formatWhen(ms, "clock")
): string =>
  at
    ? t("cluster", "problemNotRecheckedAt", { time: time(at) })
    : t("cluster", "problemNotRecheckedUnseen");

/** One namespace's share of an attention read across several. */
export interface NamespaceAttention {
  total: number;
  complete: boolean;
  worst: AttentionTone | null;
}

/** A query's answer as these readers take it. */
export interface Answer<V> {
  data: V | undefined;
  /** The latest look failed, whatever the answer before it said. */
  error: unknown;
  /** Older than the rate it is read at allows: a re-read is due or under way. */
  overdue?: boolean;
  /** When `data` answered. */
  at?: number;
}

/** The kinds the backend's answer covers, in the order they are named. */
const BACKEND_KINDS = [
  "Pod",
  "Deployment",
  "StatefulSet",
  "DaemonSet",
  "Job",
  "Node",
] as const;

/**
 * The Warning events read short of their end, a check for each way they
 * were: refused or failed, and cut at the page cap, each with where. Only a
 * Warning event tells a Job whose pods the cluster refuses from one still
 * waiting for them, and a pod the kubelet cannot set up from one starting.
 */
export function eventsChecks(short: readonly EventsShort[]): AttentionCheck[] {
  const failed = short.filter((entry) => entry.why === "failed");
  const capped = short.filter((entry) => entry.why === "capped");
  return [
    ...(failed.length > 0
      ? [{ kind: "Event", state: "unread" as const, unread: failed }]
      : []),
    ...(capped.length > 0
      ? [
          {
            kind: "Event",
            state: "unread" as const,
            unread: capped.map(({ namespace }) => ({
              namespace,
              code: "",
              message: "",
            })),
            partial: true,
          },
        ]
      : []),
  ];
}

/** What tells two checks of one kind apart in a list of them. */
export const checkKey = (check: AttentionCheck): string =>
  check.partial ? `${check.kind}/partial` : check.kind;

/** One cached answer per reader: the shell and the page ask with the same inputs. */
function remember<A extends unknown[], R>(
  compute: (...args: A) => R
): (...args: A) => R {
  let last: { args: A; result: R } | null = null;
  return (...args: A) => {
    if (last && args.every((arg, at) => Object.is(arg, last!.args[at])))
      return last.result;
    const result = compute(...args);
    last = { args, result };
    return result;
  };
}

const ROLLOUT_KINDS = new Set(["Deployment", "StatefulSet", "DaemonSet"]);

/** The row's reason in the reader's language where the app reached it; every other reason is the cluster's and stays as written. */
export function reasonWord(
  item: Pick<AttentionItem, "kind" | "reason">,
  t: T
): string {
  if (ROLLOUT_KINDS.has(item.kind) && isRolloutCode(item.reason))
    return rolloutWord(item.reason, t);
  return item.kind === "Job" || item.kind === "Pod"
    ? (ownStatusWord(item.reason, t) ?? item.reason)
    : item.reason;
}

const keyOf = (item: Omit<AttentionItem, "key">) =>
  `${item.kind}/${item.namespace ?? "-"}/${item.name}/${item.reason}`;

// Our words in a row are a sentence beside the cluster's, wherever they were composed.
const ours = (text: string): AttentionDetail => ({
  says: "ours",
  text: /[.!?]$/.test(text) ? text : `${text}.`,
});

const withKey = (item: Omit<AttentionItem, "key">): AttentionItem => ({
  ...item,
  key: keyOf(item),
});

const itemOf = (problem: ClusterProblem): AttentionItem =>
  withKey({
    tone: problem.severity === "critical" ? "err" : "warn",
    kind: problem.kind,
    name: problem.name,
    namespace: problem.namespace,
    reason: problem.reason,
    detail: problem.detail,
    since: problem.since,
    restarts: problem.restarts,
    foldedPods: problem.foldedPods,
    replaced: problem.replaced,
    workload: problem.workload,
    node: problem.node,
    opens: {
      kind: problem.kind,
      name: problem.name,
      namespace: problem.namespace,
    },
  });

const problemItems = remember((problems: ClusterProblem[]) =>
  problems.map(itemOf)
);

const unconfirmedItems = remember((problems: ClusterProblem[]) =>
  problems.map(itemOf)
);

function toneOf(role: string): AttentionTone | null {
  return role === "err" || role === "warn" ? role : null;
}

const SERVES_NOBODY: ReadonlySet<ServiceHealth["state"]> = new Set([
  "noEndpoints",
  "noneReady",
  "shut",
]);

/** A read that failed, by the kind it lists. */
type KindUnread = Unread & { kind: string };

const heldBack = (inputs: ServiceHealthInputs) =>
  inputs.groups.filter(
    (group) => serviceHealthOf(group, group, null).state === "podsUnread"
  );

/**
 * The reads that failed where a Service's verdict waits on pods or workloads
 * nobody could read, by the kind each lists: the Services were read, their
 * pods were not. The backend marks exactly those stops, so the verdict is
 * left out of the items and the check of the kind that failed says so.
 *
 * A kind the overview read again after the Services answered is not what
 * they wait on any more: they are `asking` again, and the kind is not drawn
 * unread beside the tile that read it. For fifteen seconds after a pods 403
 * lifted, Not checked said "Pods list is forbidden" under a Pods tile that
 * had answered.
 */
function notCheckedIn(
  answered: ServiceHealthInputs[],
  lost: readonly OverviewUnread[],
  t: T,
  since: { at: number | undefined; regained: Regained }
): { failed: KindUnread[]; asking: boolean } {
  let asking = false;
  const failed = answered.flatMap((inputs): KindUnread[] => {
    const { namespace } = inputs;
    const [group] = heldBack(inputs);
    if (!group) return [];
    const readAgain = (kind: string) =>
      since.at !== undefined &&
      Math.max(
        since.regained.get(reachKey(kind, namespace)) ?? -Infinity,
        since.regained.get(reachKey(kind, null)) ?? -Infinity
      ) > since.at;
    const own = inputs.unread.filter((entry) => !readAgain(entry.kind));
    if (inputs.unread.length > 0 && own.length === 0) {
      asking = true;
      return [];
    }
    const failed =
      own.length > 0
        ? own
        : lost.filter(
            (entry) => entry.namespace === null || entry.namespace === namespace
          );
    if (failed.length > 0)
      return failed.map(({ kind, code, message }) => ({
        kind,
        namespace,
        code,
        message,
      }));
    const health = serviceHealthOf(group, group, null);
    return [
      {
        kind: "Service",
        namespace,
        code: "",
        message: serviceHealthWords(health, t).reason ?? "",
      },
    ];
  });
  return { failed, asking };
}

/** `checks` with each failed read in the check of its kind, where that check does not already cover its namespace. */
function withFailed(
  checks: AttentionCheck[],
  failed: readonly KindUnread[]
): AttentionCheck[] {
  const out = checks.map((check) => ({ ...check, unread: [...check.unread] }));
  for (const { kind, ...entry } of failed) {
    const check = out.find((each) => each.kind === kind && !each.partial);
    if (!check) {
      out.push({ kind, state: "unread", unread: [entry] });
      continue;
    }
    const covered = check.unread.some(
      (had) => had.namespace === null || had.namespace === entry.namespace
    );
    if (covered) continue;
    check.state = "unread";
    check.unread.push(entry);
  }
  return out;
}

/** Services kept from the last read that told their verdicts: when it answered, and whether the reads since were refused. */
export type KeptServices = ServiceHealthInputs & {
  at: number;
  refused?: boolean;
};

interface ServiceAnswer {
  answered: readonly ServiceHealthInputs[];
  unread: readonly Unread[] | "reading";
  at: number;
  kept: KeptServices[];
}

const checkedBy = new Map<string, ServiceAnswer>();

/** Only the names now left unanswered keep an earlier fault, even where one group split in two. */
function keptServices(
  last: ServiceAnswer,
  answered: readonly ServiceHealthInputs[],
  unread: ServiceAnswer["unread"]
): KeptServices[] {
  const missing = new Map<
    string,
    { names: Set<string> | null; refused: boolean }
  >();
  const lost = (namespace: string | null, refused: boolean) => {
    const all = { names: null, refused };
    if (namespace !== null) missing.set(namespace, all);
    else {
      for (const row of last.answered) missing.set(row.namespace, all);
      for (const row of last.kept) missing.set(row.namespace, all);
    }
  };
  if (unread === "reading") lost(null, false);
  else
    for (const entry of unread)
      lost(entry.namespace, entry.code === ERROR_CODES.PERMISSION);

  // A failed poll keeps cached rows. A partial answer omits the failed namespace.
  for (const inputs of answered) {
    const unknown = heldBack(inputs);
    if (unknown.length === 0) {
      missing.delete(inputs.namespace);
      continue;
    }
    missing.set(inputs.namespace, {
      names: new Set(unknown.flatMap((group) => group.names)),
      refused:
        missing.get(inputs.namespace)?.refused ??
        (inputs.unread.length > 0 &&
          inputs.unread.every(
            (entry) => entry.code === ERROR_CODES.PERMISSION
          )),
    });
  }
  if (missing.size === 0) return [];
  const kept: KeptServices[] = [];
  const keep = (inputs: ServiceHealthInputs, at: number) => {
    const scope = missing.get(inputs.namespace);
    if (!scope) return;
    const { names: unknown, refused } = scope;
    const groups = inputs.groups.flatMap((group) => {
      if (!SERVES_NOBODY.has(serviceHealthOf(group, group, null).state))
        return [];
      const names = unknown
        ? group.names.filter((name) => unknown.has(name))
        : group.names;
      return names.length > 0 ? [{ ...group, names }] : [];
    });
    if (groups.length > 0) kept.push({ ...inputs, groups, at, refused });
  };
  for (const inputs of last.answered) keep(inputs, last.at);
  for (const inputs of last.kept) keep(inputs, inputs.at);
  return kept;
}

export function servicesKept(
  key: string,
  answered: readonly ServiceHealthInputs[],
  at: number,
  unread: ServiceAnswer["unread"]
): KeptServices[] {
  const was = checkedBy.get(key);
  if (
    was?.answered === answered &&
    (was.unread === unread || (was.unread.length === 0 && unread.length === 0))
  ) {
    was.at = at;
    return was.kept;
  }
  const kept = was ? keptServices(was, answered, unread) : [];
  checkedBy.set(key, { answered, at, kept, unread });
  return kept;
}

const toldBy = new Map<
  string,
  {
    overview: ClusterOverview;
    answeredAt: number;
    told: ReadonlyMap<string, { item: AttentionItem; at: number }>;
    kept: AttentionItem[];
    regained: Regained;
  }
>();
keptByName(
  (released) => {
    for (const cache of [checkedBy, toldBy]) {
      for (const key of cache.keys()) {
        // Only the context, never a namespace in the final scope, can contain a newline.
        const scope = key.lastIndexOf("\n");
        if (released(scope < 0 ? key : key.slice(0, scope))) cache.delete(key);
      }
    }
  },
  { unheld: true }
);

/** Where a kind the overview had lost was read again, and when: by {@link reachKey}. */
export type Regained = ReadonlyMap<string, number>;

const NONE_REGAINED: Regained = new Map();

/** A kind in one namespace, or across the cluster where `namespace` is null. */
const reachKey = (kind: string, namespace: string | null): string =>
  `${kind}\n${namespace ?? ""}`;

/** `was` moved on from `before` to `now`: a reach lost before and read now is regained at `at`; one lost now is not. */
function regainedAfter(
  was: Regained,
  before: readonly OverviewUnread[],
  now: readonly OverviewUnread[],
  at: number
): Regained {
  const lost = new Set(
    now.map((entry) => reachKey(entry.kind, entry.namespace))
  );
  const next = new Map([...was].filter(([reach]) => !lost.has(reach)));
  for (const entry of before) {
    const reach = reachKey(entry.kind, entry.namespace);
    if (!lost.has(reach)) next.set(reach, at);
  }
  return next;
}

/** The reaches under `key` the overview read again after losing them, as {@link problemsKept} last moved them on. */
export const regainedUnder = (key: string): Regained =>
  toldBy.get(key)?.regained ?? NONE_REGAINED;

/**
 * The backend's problems under `key` (a cluster and a scope) whose kind went
 * unread where they live, as the last answer that read it there told them,
 * until a read of it there answers again. A pod whose list was refused has
 * not recovered; it has gone unseen. One the answer still tells beside its
 * unread kind is kept too, dated by the last answer that read it: the
 * Overview quoted a Deployment's status as current under a Deployments 500.
 * Moved on once per answer, as {@link servicesKept} is.
 */
export function problemsKept(
  key: string,
  overview: ClusterOverview,
  answeredAt: number
): AttentionItem[] {
  const was = toldBy.get(key);
  if (was?.overview === overview && was.answeredAt === answeredAt)
    return was.kept;
  const current = problemItems(overview.problems);
  const lostFor = (item: AttentionItem) =>
    overview.unread.find(
      (entry) =>
        entry.kind === item.kind &&
        (entry.namespace === null || entry.namespace === item.namespace)
    );
  const tell = (
    told: Map<string, { item: AttentionItem; at: number }>,
    item: AttentionItem
  ) => {
    const before = was?.told.get(item.key);
    if (!lostFor(item)) told.set(item.key, { item, at: answeredAt });
    else if (before) told.set(item.key, { item, at: before.at });
  };
  // An answer identical to the last comes back as the same object: it told
  // the same problems again, later.
  if (was?.overview === overview) {
    const told = new Map(was.told);
    for (const item of current) tell(told, item);
    toldBy.set(key, { ...was, answeredAt, told });
    return was.kept;
  }
  const told = new Map<string, { item: AttentionItem; at: number }>();
  const kept: AttentionItem[] = [];
  const answered = new Set(current.map((item) => item.key));
  for (const [itemKey, last] of was?.told ?? []) {
    if (answered.has(itemKey)) continue;
    if (!lostFor(last.item)) continue;
    told.set(itemKey, last);
  }
  for (const item of current) tell(told, item);
  const regained = regainedAfter(
    was?.regained ?? NONE_REGAINED,
    was?.overview.unread ?? [],
    overview.unread,
    answeredAt
  );
  for (const { item, at } of told.values()) {
    const lost = lostFor(item);
    if (!lost) continue;
    kept.push({
      ...item,
      stale: true,
      lastKnown: { at, refused: lost.code === ERROR_CODES.PERMISSION },
    });
  }
  toldBy.set(key, { overview, answeredAt, told, kept, regained });
  return kept;
}

/** The backend kinds whose pods decide a Service's stop, as unread over `overview`. */
const lostBackend = remember((overview: ClusterOverview) =>
  overview.unread.filter((entry) => entry.kind !== "Node")
);

const serviceItemsOf = (
  answered: ServiceHealthInputs[],
  t: T
): AttentionItem[] =>
  answered.flatMap(({ namespace, groups }) =>
    groups.flatMap((group) => {
      const health = serviceHealthOf(group, group, null);
      // Some addresses not ready is the workload's verdict to give; a
      // Service with none serving is a fact no other reader reports.
      if (!SERVES_NOBODY.has(health.state)) return [];
      const words = serviceHealthWords(health, t);
      const tone = toneOf(words.role);
      if (!tone) return [];
      const detail: AttentionDetail | null = words.cause
        ? { says: "stopCause", ...words.cause }
        : words.reason
          ? ours(words.reason)
          : null;
      const shutBy =
        health.state === "shut"
          ? {
              key: `${namespace}\n${words.reason}`,
              policies: policyNamesOf(health.stop),
            }
          : undefined;
      return group.names.map((name) => {
        const subject = { kind: "Service", name, namespace };
        return withKey({
          ...subject,
          tone,
          reason: words.label,
          detail,
          since: null,
          restarts: null,
          foldedPods: null,
          replaced: false,
          opens: subject,
          ...(shutBy && { shutBy }),
        });
      });
    })
  );

const serviceItems = remember(serviceItemsOf);

const keptItems = remember((kept: KeptServices[], t: T) =>
  kept.flatMap((inputs) =>
    serviceItemsOf([inputs], t).map((item) => ({
      ...item,
      stale: true,
      lastKnown: { at: inputs.at, refused: inputs.refused ?? false },
    }))
  )
);

/**
 * The namespaces where a Service serves and its NetworkPolicies went unread:
 * one of them may be shut, which is an item this check then never raised.
 */
function shutUncheckedIn(answered: ServiceHealthInputs[], t: T): Unread[] {
  return answered.flatMap(({ namespace, groups }) => {
    const why = groups.map(shutUnchecked).find((reason) => reason !== null);
    if (!why) return [];
    return why.why === "unread"
      ? [{ namespace, code: why.code, message: why.said }]
      : [{ namespace, code: "", message: shutUncheckedText(why, t) }];
  });
}

interface Judged {
  items: AttentionItem[];
  /** Ingresses whose inputs were not read, with why where it is known. */
  unknown: Unread[];
  reading: boolean;
}

function unservedClassOf(
  health: IngressHealth,
  t: T
): AttentionItem["unservedClass"] {
  const missing = health.problems.find(
    (problem) => problem.kind === "noController"
  );
  if (missing?.kind !== "noController" || !missing.className) return undefined;
  const rest = health.problems.filter((problem) => problem !== missing);
  return {
    name: missing.className,
    rest:
      rest.length > 0
        ? ingressHealthWords({ ...health, problems: rest }, t).reason
        : null,
  };
}

const ingressItems = remember(
  (
    rows: IngressHealthInput[],
    healthOf: (ingress: IngressHealthInput) => IngressHealth,
    t: T
  ): Judged => {
    const judged: Judged = { items: [], unknown: [], reading: false };
    for (const ingress of rows) {
      const health = healthOf(ingress);
      const words = ingressHealthWords(health, t);
      if (words.code === "reading") {
        judged.reading = true;
        continue;
      }
      if (words.code === "unknown") {
        judged.unknown.push({
          namespace: ingress.namespace,
          code: unreadCode(health),
          message: words.reason ?? "",
        });
        continue;
      }
      const tone = toneOf(words.role);
      if (!tone) continue;
      const subject = {
        kind: "Ingress",
        name: ingress.name,
        namespace: ingress.namespace,
      };
      judged.items.push(
        withKey({
          ...subject,
          tone,
          reason: words.label,
          detail: words.reason ? ours(words.reason) : null,
          since: null,
          restarts: null,
          foldedPods: null,
          replaced: false,
          opens: subject,
          unservedClass: unservedClassOf(health, t),
        })
      );
    }
    return judged;
  }
);

const autoscalerItems = remember((rows: AutoscalerInfo[]): AttentionItem[] =>
  rows.flatMap(({ autoscaler, target }) => {
    if (autoscaler.facts?.kind !== "autoscaler") return [];
    const verdict = autoscalerVerdict(autoscaler.facts);
    const tone = verdict && toneOf(verdict.tone);
    if (!verdict || !tone) return [];
    const decided = verdict.condition;
    return [
      withKey({
        tone,
        kind: autoscaler.kind,
        name: autoscaler.name,
        namespace: autoscaler.namespace,
        reason:
          decided?.reason ||
          (decided ? `${decided.type}=${decided.status}` : verdict.says),
        detail: decided?.message
          ? { says: "said", text: decided.message }
          : null,
        since: decided?.lastTransitionTime ?? null,
        restarts: null,
        foldedPods: null,
        replaced: false,
        opens: {
          kind: target.kind,
          name: target.name,
          namespace: target.namespace,
        },
        autoscaler: { object: autoscaler, facts: autoscaler.facts, target },
      }),
    ];
  })
);

const NO_SERVICES: KeptServices[] = [];

const UNREAD_CLAIM_READS: ClaimReads = { classes: "unread", volumes: "unread" };

const claimItems = remember(
  (
    rows: PersistentVolumeClaimInfo[],
    reads: ClaimReads,
    now: number,
    t: T
  ): AttentionItem[] =>
    rows.flatMap((claim) => {
      const cause = claimCause(claim, reads);
      if (!cause) return [];
      const role = causeRole(claim, cause, now);
      // Pending by design until a pod mounts it, or still inside the seconds provisioning takes.
      if (role === "pending") return [];
      const subject = {
        kind: "PersistentVolumeClaim",
        name: claim.name,
        namespace: claim.namespace,
      };
      return [
        withKey({
          ...subject,
          tone: role,
          reason: "Pending",
          detail: ours(claimCauseText(cause, t)),
          since: claim.createdAt,
          restarts: null,
          foldedPods: null,
          replaced: false,
          opens: subject,
        }),
      ];
    })
);

const gatewayItems = remember((pulse: readonly GatewayPulse[]) =>
  pulse.map((at) => {
    const subject = {
      kind: "Gateway",
      name: at.gateway,
      namespace: at.namespace,
    };
    return withKey({
      ...subject,
      tone: "err",
      reason: at.reason,
      detail: at.why ? ours(at.why) : null,
      since: null,
      restarts: null,
      foldedPods: null,
      replaced: false,
      opens: subject,
    });
  })
);

const routeItems = remember(
  (rows: readonly RouteRow[], t: T): AttentionItem[] =>
    rows.flatMap((row) => {
      if (!row.stop) return [];
      const subject = {
        kind: row.kind,
        name: row.name,
        namespace: row.namespace,
      };
      return [
        withKey({
          ...subject,
          tone: "err",
          reason: t("cluster", "attentionStopsAt", {
            at: t("columns", STEP_WORD[row.stop.at]),
          }),
          detail: ours(row.stop.say),
          since: null,
          restarts: null,
          foldedPods: null,
          replaced: false,
          opens: subject,
        }),
      ];
    })
);

const refusedIn = (scope: readonly string[] | null): Unread[] =>
  (scope ?? [null]).map((namespace) => ({
    namespace,
    code: ERROR_CODES.PERMISSION,
    message: "",
  }));

/**
 * One check for the Gateways and one per served route kind. A route whose
 * verdict could not be told is a reach not read, as an Ingress's is: the
 * count beside it is a floor, never "nothing wrong".
 */
function gatewayApiChecks(
  input: GatewayApiInputs,
  scope: readonly string[] | null
): AttentionCheck[] {
  const { installed, topology, routes, board } = input;
  if (installed.error)
    return [
      {
        kind: "Gateway",
        state: "unread",
        unread: failedWhole(null, installed.error),
      },
    ];
  if (installed.data === undefined)
    return [{ kind: "Gateway", state: "reading", unread: [] }];
  if (!installed.data) return [];
  const topologyFailed = topology.refused || !!topology.error;
  const gateways: AttentionCheck[] = input.served.has("Gateway")
    ? [
        topology.refused
          ? { kind: "Gateway", state: "unread", unread: refusedIn(null) }
          : topology.error
            ? {
                kind: "Gateway",
                state: "unread",
                unread: failedWhole(null, topology.error),
              }
            : {
                kind: "Gateway",
                state: topology.known ? "read" : "reading",
                unread: [],
              },
      ]
    : [];
  const settled = board.verdictsKnown || topologyFailed || !!input.backingError;
  const why = input.backingError
    ? {
        code: errorCode(input.backingError),
        message: errorToShow(input.backingError),
      }
    : { code: "", message: "" };
  return [
    ...gateways,
    ...input.routeKinds.map((kind): AttentionCheck => {
      const refused = routes.data?.refused.find((entry) => entry.kind === kind);
      const untold = settled
        ? board.unknown.flatMap((row) =>
            row.kind === kind ? [{ namespace: row.namespace, ...why }] : []
          )
        : [];
      const unread: Unread[] = routes.refused
        ? refusedIn(scope)
        : routes.error
          ? failedWhole(scope, routes.error)
          : refused
            ? (scope ?? [null]).map((namespace) => ({
                namespace,
                code: refused.code,
                message: refused.message,
              }))
            : [...(routes.data?.unread ?? []), ...untold];
      if (unread.length > 0) return { kind, state: "unread", unread };
      const reading =
        routes.data === undefined ||
        routes.overdue ||
        (!settled &&
          [...board.notServing, ...board.unknown, ...board.serving].some(
            (row) => row.kind === kind
          ));
      return { kind, state: reading ? "reading" : "read", unread: [] };
    }),
  ];
}

/** A list read across the scope: still reading, failed whole, or the reaches it lost. */
function checkOf<V>(
  kind: string,
  read: Answer<Scoped<V>>,
  scope: readonly string[] | null,
  extra: Unread[] = [],
  reading = false
): AttentionCheck {
  if (read.error)
    return { kind, state: "unread", unread: failedWhole(scope, read.error) };
  if (read.data === undefined) return { kind, state: "reading", unread: [] };
  const unread = [...read.data.unread, ...extra];
  if (unread.length > 0) return { kind, state: "unread", unread };
  return {
    kind,
    state: reading || read.overdue ? "reading" : "read",
    unread: [],
  };
}

export interface AttentionInputs {
  overview: ClusterOverview;
  /** When `overview` answered. */
  overviewAt?: number;
  /** The reaches `overview` read again after losing them ({@link regainedUnder}). */
  regained?: Regained;
  /** The namespaces every list below was asked in; `null` is the cluster. */
  scope: readonly string[] | null;
  services: {
    answered: ServiceHealthInputs[];
    unread: Unread[] | "reading";
    overdue?: boolean;
    /** When `answered` answered. */
    at?: number;
    /** The last answer for Services whose verdicts `answered` cannot tell now. */
    kept?: KeptServices[];
  };
  /** The backend's last told problems whose kind `overview` could not read again where they live ({@link problemsKept}). */
  kept?: AttentionItem[];
  ingresses: Answer<Scoped<IngressHealthInput>>;
  ingressHealth: (ingress: IngressHealthInput) => IngressHealth;
  autoscalers: Answer<Scoped<AutoscalerInfo>>;
  claims: Answer<Scoped<PersistentVolumeClaimInfo>>;
  gatewayApi: GatewayApiInputs;
  /** What explains a Pending claim, read only while one is: a class's binding mode decides whether that is news. */
  claimReads?: ClaimReads;
  now: number;
}

const SEVERITY: Record<AttentionTone, number> = { err: 0, warn: 1 };

/** As `src/contracts/attention-rank-conformance.json` states it for both halves. */
export const LONG_STANDING_HOURS = 24;

// Not the first row's: what is happening now ranks above an older, worse one.
const worstOf = (items: readonly AttentionItem[]): AttentionTone | null =>
  items.some((item) => item.tone === "err")
    ? "err"
    : items.length > 0
      ? "warn"
      : null;

const wentDown = (item: Pick<AttentionItem, "kind" | "reason">) =>
  item.kind === "Node" && item.reason === "NotReady";

function rankKey(item: AttentionItem, now: number): number[] {
  const at = item.since === null ? NaN : Date.parse(item.since);
  const undated = Number.isNaN(at);
  return [
    wentDown(item) ? 0 : 1,
    undated ? 1 : now - at < LONG_STANDING_HOURS * 3_600_000 ? 0 : 2,
    SEVERITY[item.tone],
    Number(item.replaced),
    undated ? 0 : -at,
  ];
}

/**
 * The backend's `rank_key`, applied again with this side's rows beside its
 * own: a node that went down first; then what began within a day; then what
 * has no date; then what has stood longer, worst first inside each. Pods
 * already replaced come after what is down, the newest first. Services
 * without endpoints for months, undated, sat among today's problems.
 */
export function ranked(items: AttentionItem[], now: number): AttentionItem[] {
  const keys = new Map(items.map((item) => [item, rankKey(item, now)]));
  return [...items].sort((a, b) => {
    const ka = keys.get(a)!;
    const kb = keys.get(b)!;
    for (let i = 0; i < ka.length; i++)
      if (ka[i] !== kb[i]) return ka[i] - kb[i];
    return 0;
  });
}

export type AttentionLine =
  | {
      at: "item";
      item: AttentionItem;
      under: null | "class" | "policy" | "node";
    }
  | {
      at: "item";
      item: AttentionItem;
      under: "workload";
      /** The pod's cause is the one its workload's row already tells. */
      sameCause: boolean;
    }
  | { at: "unserved"; className: string; members: number }
  | { at: "shut"; head: AttentionItem; members: number };

const workloadKey = (kind: string, name: string, namespace: string | null) =>
  `${kind}/${namespace ?? "-"}/${name}`;

/** Whether a workload's own row already tells the cause one of its pods' rows gives. */
export function causeTold(head: AttentionItem, row: AttentionItem): boolean {
  const told = head.detail?.says === "podsCause" ? head.detail.cause : null;
  const own = row.detail?.says === "cause" ? row.detail.cause : null;
  return told !== null && own !== null && sameCause(told, own);
}

/**
 * The list as it is drawn, each group where the first of it ranked:
 * Ingresses asking for the same missing IngressClass under one line that says
 * so, Services one NetworkPolicy shuts the same way under one line that says
 * that, a workload's pods under the workload's own row, and the pods on a
 * node that went down under the node's, whatever their workload.
 */
export function attentionLines(items: AttentionItem[]): AttentionLine[] {
  const byClass = new Map<string, AttentionItem[]>();
  const byShut = new Map<string, AttentionItem[]>();
  const heads = new Map<string, AttentionItem>();
  for (const item of items) {
    const name = item.unservedClass?.name;
    if (name) byClass.set(name, [...(byClass.get(name) ?? []), item]);
    const shut = item.shutBy?.key;
    if (shut) byShut.set(shut, [...(byShut.get(shut) ?? []), item]);
    const key = workloadKey(item.kind, item.name, item.namespace);
    if (!item.workload && !heads.has(key)) heads.set(key, item);
  }
  const down = new Map(
    items.filter(wentDown).map((item) => [item.name, item] as const)
  );
  const rowsOf = new Map<AttentionItem, AttentionItem[]>();
  const headOf = new Map<AttentionItem, AttentionItem>();
  for (const item of items) {
    const head =
      (item.kind === "Pod" && item.node && down.get(item.node)) ||
      (item.workload &&
        heads.get(
          workloadKey(item.workload.kind, item.workload.name, item.namespace)
        ));
    if (!head) continue;
    headOf.set(item, head);
    rowsOf.set(head, [...(rowsOf.get(head) ?? []), item]);
  }
  const lines: AttentionLine[] = [];
  const placed = new Set<string | AttentionItem>();
  for (const item of items) {
    const head = headOf.get(item) ?? (rowsOf.has(item) ? item : undefined);
    if (head) {
      if (placed.has(head)) continue;
      placed.add(head);
      lines.push({ at: "item", item: head, under: null });
      for (const row of rowsOf.get(head) ?? [])
        lines.push(
          wentDown(head)
            ? { at: "item", item: row, under: "node" }
            : {
                at: "item",
                item: row,
                under: "workload",
                sameCause: causeTold(head, row),
              }
        );
      continue;
    }
    const shut = item.shutBy?.key;
    const behind = shut ? (byShut.get(shut) ?? []) : [];
    if (shut && behind.length > 1) {
      if (placed.has(shut)) continue;
      placed.add(shut);
      lines.push({ at: "shut", head: item, members: behind.length });
      for (const member of behind)
        lines.push({ at: "item", item: member, under: "policy" });
      continue;
    }
    const name = item.unservedClass?.name;
    const members = name ? (byClass.get(name) ?? []) : [];
    if (!name || members.length < 2) {
      lines.push({ at: "item", item, under: null });
      continue;
    }
    if (placed.has(name)) continue;
    placed.add(name);
    lines.push({ at: "unserved", className: name, members: members.length });
    for (const member of members)
      lines.push({ at: "item", item: member, under: "class" });
  }
  return lines;
}

/** The one NetworkPolicy a group of shut Services opens on, where one alone shuts them. */
export const shuttingPolicy = (
  head: AttentionItem
): { kind: string; name: string; namespace: string | null } | null =>
  head.shutBy?.policies.length === 1
    ? {
        kind: "NetworkPolicy",
        name: head.shutBy.policies[0],
        namespace: head.namespace,
      }
    : null;

/** "2 failed pods" where a row stands for runs it folded, or the replaced pods it stands for, or "already replaced" on one alone. */
export const foldedWords = (item: AttentionItem, t: T): string | null =>
  item.foldedPods
    ? t("count", item.replaced ? "replacedPodsFolded" : "failedPodsFolded", {
        n: item.foldedPods,
      })
    : item.replaced
      ? t("cluster", "attentionReplacedPod")
      : null;

function countByNamespace(
  overview: ClusterOverview,
  backend: AttentionItem[],
  ours: AttentionItem[]
): Map<string, number> {
  const loads = overview.namespaces ?? [];
  const counts = new Map(
    loads.map((load) => [load.name, load.problemCount] as const)
  );
  for (const item of loads.length > 0 ? ours : [...backend, ...ours]) {
    if (item.namespace === null) continue;
    counts.set(item.namespace, (counts.get(item.namespace) ?? 0) + 1);
  }
  return counts;
}

/** The count alone; a surface whose count some kind went unread for says so beside it, never as a "+". */
export const attentionFigure = ({ total }: Pick<Attention, "total">): string =>
  String(total);

/** The same count in words, alike on every surface that has room for them. */
export function attentionWords(
  { total, complete }: Pick<Attention, "total" | "complete">,
  t: T
): string {
  if (complete) return t("cluster", "problemCount", { n: total });
  return total > 0
    ? t("cluster", "problemCountPartial", { n: total })
    : t("cluster", "problemsNoneNotAllChecked");
}

export const ATTENTION_TEXT = {
  err: "text-err",
  warn: "text-warn",
} as const satisfies Record<AttentionTone, string>;

/**
 * The share of `attention` the Overview scoped to `namespace` would count:
 * complete only where no kind went unread across it or in it.
 */
export function namespaceAttention(
  attention: Attention,
  namespace: string
): NamespaceAttention {
  return {
    total: attention.byNamespace.get(namespace) ?? 0,
    complete: attention.checks.every(
      (check) =>
        check.state === "read" ||
        (check.state === "unread" &&
          check.unread.length > 0 &&
          check.unread.every(
            (entry) => entry.namespace !== null && entry.namespace !== namespace
          ))
    ),
    worst: worstOf(
      attention.items.filter((item) => item.namespace === namespace)
    ),
  };
}

export function attentionOf(input: AttentionInputs, t: T): Attention {
  const { overview, services } = input;
  const ingress = ingressItems(
    input.ingresses.data?.rows ?? [],
    input.ingressHealth,
    t
  );
  const told = problemItems(overview.problems);
  // A kept problem stands in for the answer's own telling of it.
  const keptKeys = new Set((input.kept ?? []).map((item) => item.key));
  const backend = told.filter((item) => !keptKeys.has(item.key));
  const toldKeys = new Set(told.map((item) => item.key));
  const ours = [
    ...(input.kept ?? []),
    ...serviceItems(services.answered, t),
    ...keptItems(services.kept ?? NO_SERVICES, t),
    ...ingress.items,
    ...autoscalerItems(input.autoscalers.data?.rows ?? []),
    ...claimItems(
      input.claims.data?.rows ?? [],
      input.claimReads ?? UNREAD_CLAIM_READS,
      input.now,
      t
    ),
    ...gatewayItems(input.gatewayApi.pulse),
    ...routeItems(input.gatewayApi.board.notServing, t),
  ];

  const servicesUnread =
    services.unread === "reading"
      ? []
      : [...services.unread, ...shutUncheckedIn(services.answered, t)];
  const { failed, asking } =
    services.unread === "reading"
      ? { failed: [], asking: false }
      : notCheckedIn(services.answered, lostBackend(overview), t, {
          at: services.at,
          regained: input.regained ?? NONE_REGAINED,
        });
  const checks = withFailed(
    [
      ...BACKEND_KINDS.map((kind): AttentionCheck => {
        const unread = overview.unread.filter((entry) => entry.kind === kind);
        return { kind, state: unread.length > 0 ? "unread" : "read", unread };
      }),
      ...eventsChecks(overview.warningsShort),
      services.unread === "reading"
        ? { kind: "Service", state: "reading", unread: [] }
        : {
            kind: "Service",
            state:
              servicesUnread.length > 0
                ? "unread"
                : services.overdue || asking
                  ? "reading"
                  : "read",
            unread: servicesUnread,
          },
      checkOf(
        "Ingress",
        input.ingresses,
        input.scope,
        ingress.unknown,
        ingress.reading
      ),
      checkOf("HorizontalPodAutoscaler", input.autoscalers, input.scope),
      checkOf("PersistentVolumeClaim", input.claims, input.scope),
      ...gatewayApiChecks(input.gatewayApi, input.scope),
    ],
    failed
  );
  const answeredAt: Partial<Record<string, number>> = {
    ...Object.fromEntries(
      BACKEND_KINDS.map((kind) => [kind, input.overviewAt])
    ),
    ...Object.fromEntries(
      ["Gateway", ...input.gatewayApi.routeKinds].map((kind) => [
        kind,
        input.gatewayApi.routes.at,
      ])
    ),
    Service: services.at,
    Ingress: input.ingresses.at,
    HorizontalPodAutoscaler: input.autoscalers.at,
    PersistentVolumeClaim: input.claims.at,
  };
  const items = ranked([...backend, ...ours], input.now).map((item) =>
    lastKnownOf(item, checks, answeredAt[item.kind])
  );

  return {
    items,
    total: items.length + overview.problemsTruncated,
    checks,
    complete: checks.every((check) => check.state === "read"),
    worst: worstOf(items),
    byNamespace: countByNamespace(
      overview,
      told,
      ours.filter((item) => !toldKeys.has(item.key))
    ),
    unconfirmed: unconfirmedItems(overview.unconfirmed),
  };
}
