/**
 * The cluster map as the canvas draws it: the backend's nodes and edges in
 * the reader's grouping, with the kinds they hid left out and words on
 * every node.
 */

import type {
  MapKindState,
  NamespaceRead,
  Relation,
  TopologyEdge,
  TopologyNode,
} from "@/generated/types";
import type { T } from "@/i18n/useT";
import type { MapTone } from "@/integrations";
import { describeUsages, onlyOptional } from "@/lib/connections";
import { drawnCrd } from "@/lib/links";
import { entryOf } from "@/lib/named";
import { reachWords } from "@/lib/network-policy";
import { serviceHealthWords } from "@/lib/service-health";
import { cronStatusWord, ownStatusWord } from "@/lib/status-words";
import { formatWhen } from "@/lib/utils";
import { rolloutBadge } from "../-object/rollout-badge";
import type { GraphEdge, GraphGroup, GraphNode } from "../-map/types";
import { loudest, serviceHealthOfNode } from "./tone";

export type Grouping = "namespace" | "app";

/** The kinds the map draws, in the order the rail lists them and the chain reads left to right. */
export const MAP_KINDS = [
  "Gateway",
  "HTTPRoute",
  "GRPCRoute",
  "TLSRoute",
  "TCPRoute",
  "UDPRoute",
  "Ingress",
  "Service",
  "Deployment",
  "StatefulSet",
  "DaemonSet",
  "CronJob",
  "Job",
  "ReplicaSet",
  "HorizontalPodAutoscaler",
  "PodDisruptionBudget",
  "NetworkPolicy",
  "PersistentVolumeClaim",
  "ConfigMap",
  "Secret",
  "ServiceAccount",
] as const;

const railAt = (kind: string) => {
  const at = (MAP_KINDS as readonly string[]).indexOf(kind);
  return at === -1 ? MAP_KINDS.length : at;
};

/** Where a kind sits left to right inside a group: a way in before what it reaches. */
const RANK: Record<string, number> = {
  Gateway: 0,
  HTTPRoute: 1,
  GRPCRoute: 1,
  TLSRoute: 1,
  TCPRoute: 1,
  UDPRoute: 1,
  Ingress: 1,
  NetworkPolicy: 2,
  HorizontalPodAutoscaler: 2,
  PodDisruptionBudget: 2,
  Service: 2,
  ConfigMap: 4,
  Secret: 4,
  ServiceAccount: 4,
  PersistentVolumeClaim: 4,
};
const WORKLOAD_RANK = 3;

/** Hidden until the reader asks for them: every pod runs as one. */
export const HIDDEN_AT_FIRST: ReadonlySet<string> = new Set(["ServiceAccount"]);

/** The name the backend gives the node every ownerless pod of a namespace folds into. */
export const OWNERLESS = "*";

export interface ModelSettings {
  grouping: Grouping;
  hidden: ReadonlySet<string>;
  policies: boolean;
  /** The groups the reader opened or closed by hand. */
  toggled: ReadonlyMap<string, boolean>;
  /** Whether a group nobody toggled starts collapsed. */
  collapsedAtFirst: boolean;
  /** What another page says of a node, added to the line under it. */
  pageSays?: (node: TopologyNode) => string | null;
}

export interface Model {
  groups: GraphGroup[];
  nodes: GraphNode[];
  edges: GraphEdge[];
  /** The node a group id holds, for search to open its group. */
  groupOf: ReadonlyMap<string, string | null>;
  /** The plain words of each group's summary, for the image and Share. */
  summaries: ReadonlyMap<string, string>;
}

const VERB_KEY = {
  owns: "verbOwns",
  selects: "verbSelects",
  uses: "verbUses",
  routes: "verbRoutes",
  ruleRoutes: "verbRoutes",
  attachesTo: "verbAttaches",
  runsOn: "verbRunsOn",
  binds: "verbBinds",
  governs: "verbGoverns",
} as const satisfies Record<Relation["verb"], string>;

function relationWords(relation: Relation, t: T): string {
  const verb = t("topology", VERB_KEY[relation.verb]);
  switch (relation.verb) {
    case "selects":
      return `${verb} ${relation.selector}`;
    case "routes":
      return `${verb} ${relation.host ?? "*"}${relation.path}`;
    case "ruleRoutes":
      return `${verb} ${relation.hostnames[0] ?? "*"}${relation.paths[0] ?? "/"}`;
    case "uses":
      return `${verb} ${describeUsages(relation.usages, t)[0] ?? ""}`.trim();
    case "governs":
      return relation.selector ? `${verb} ${relation.selector}` : verb;
    case "attachesTo":
      return relation.sectionName ? `${verb} ${relation.sectionName}` : verb;
    default:
      return verb;
  }
}

/** What a node says under its name: its page's word, and its pods. */
export function subOf(node: TopologyNode, t: T): string | undefined {
  const words: (string | null | undefined)[] = [];
  const verdict = node.verdict;
  switch (verdict.says) {
    case "rollout":
      words.push(rolloutBadge(verdict.rollout, t).label);
      break;
    case "job":
      words.push(ownStatusWord(verdict.status, t) ?? verdict.status);
      break;
    case "cronJob":
      words.push(cronStatusWord(verdict.suspend, t));
      break;
    case "replicas":
      words.push(
        t("count", "readyOfTotal", {
          ready: verdict.ready,
          total: verdict.desired,
        })
      );
      break;
    case "service": {
      const health = serviceHealthOfNode(node, verdict);
      words.push(
        health.state === "unknown"
          ? t("topology", "notRead")
          : serviceHealthWords(health, t).label
      );
      break;
    }
    case "claim":
      words.push(verdict.phase ?? t("topology", "notRead"));
      break;
    case "policy":
      words.push(reachWords(verdict.selected, t).text);
      break;
    case "owner":
      words.push(t("topology", "notRead"));
      break;
    case "ownerless":
      words.push(
        verdict.statuses
          .map(({ status, total }) => `${status} ${total}`)
          .join(", ")
      );
      break;
    case "exists":
    case "ingress":
    case "route":
    case "gateway":
    case "autoscaler":
    case "budget":
      break;
  }
  if (node.ref.existence === "missing") words.push(t("topology", "missing"));
  if (node.ref.existence === "notChecked" && verdict.says !== "owner")
    words.push(t("topology", "notRead"));
  const readiness = verdict.says === "rollout" || verdict.says === "ownerless";
  if (node.pods && !readiness)
    words.push(t("count", "pods", { n: node.pods.total }));
  if (node.pods && readiness)
    words.push(
      t("count", "readyOfTotal", {
        ready: node.pods.ready,
        total: node.pods.total,
      })
    );
  const said = words.filter(Boolean);
  return said.length > 0 ? said.join(" · ") : undefined;
}

function coverBadge(node: TopologyNode, t: T): GraphNode["badge"] | undefined {
  const cover = node.cover;
  if (!cover) return undefined;
  switch (cover.says) {
    case "covered":
      return {
        text: t("count", "policiesSelecting", { n: cover.policies.length }),
        tone: "ok",
      };
    case "none":
      return { text: t("topology", "noPolicyBadge"), tone: "warn" };
    case "partly":
      return {
        text: t("topology", "policyPartlyBadge", {
          n: cover.uncovered,
          total: cover.total,
        }),
        tone: "warn",
      };
    case "unknown":
    case "unread":
      return { text: t("topology", "policyUnknownBadge"), tone: "unknown" };
    default: {
      // A cover added on the Rust side and not drawn here is a compile error.
      const undrawn: never = cover;
      return undrawn;
    }
  }
}

function groupIdOf(node: TopologyNode, grouping: Grouping): string | null {
  if (node.home === null) return null;
  if (grouping === "namespace") return node.home;
  return node.app !== null ? `app:${node.app}` : `ns:${node.home}`;
}

function groupLabel(id: string, t: T): string {
  if (id.startsWith("app:")) return id.slice(4);
  if (id.startsWith("ns:"))
    return t("topology", "noAppLabel", { namespace: id.slice(3) });
  return id;
}

/** The kinds a namespace could not read, by name, once each. */
function unreadKinds(read: NamespaceRead | undefined): string[] {
  return [...new Set((read?.notLookedAt ?? []).map((entry) => entry.kind))];
}

/** Every kind unread and nothing counted: drawn as refused, never as empty. */
export function refusedWhole(read: NamespaceRead | undefined): boolean {
  return (
    read !== undefined &&
    read.notLookedAt.length > 0 &&
    read.counts.every((count) => count.count === null && count.used === null)
  );
}

/**
 * What was drawn of each object the stream sent, kept by the object's own
 * identity: a batch that replaced one node costs that node's words, and every
 * other node keeps the drawing it had unless its tone moved. Valid for one
 * grouping, one overlay and one language; the caller starts a new one when
 * any of them changes.
 */
export interface ModelMemo {
  nodes: WeakMap<
    TopologyNode,
    { graph: GraphNode; optional: boolean; says: string | null }
  >;
  edges: WeakMap<TopologyEdge, { graph: GraphEdge; ends: string }>;
}

export const newMemo = (): ModelMemo => ({
  nodes: new WeakMap(),
  edges: new WeakMap(),
});

const byName = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function modelOf(
  nodes: ReadonlyMap<string, TopologyNode>,
  edges: ReadonlyMap<string, TopologyEdge>,
  reads: ReadonlyMap<string, NamespaceRead>,
  settings: ModelSettings,
  toneOf: (node: TopologyNode) => MapTone,
  t: T,
  memo: ModelMemo = newMemo()
): Model {
  // A missing object every use of which says `optional: true` is drawn as
  // the Connections tab says it: a warning, since the pods start without it.
  const softly = new Set<string>();
  const firmly = new Set<string>();
  for (const edge of edges.values())
    (softEdge(edge) ? softly : firmly).add(edge.to);
  const drawn: GraphNode[] = [];
  const tones = new Map<string, MapTone>();
  const groupOf = new Map<string, string | null>();
  const members = new Map<string, TopologyNode[]>();
  for (const node of nodes.values()) {
    const kind = node.ref.kind;
    if (settings.hidden.has(kind)) continue;
    if (kind === "NetworkPolicy" && !settings.policies) continue;
    const optional =
      node.ref.existence === "missing" &&
      softly.has(node.id) &&
      !firmly.has(node.id);
    // The tone is asked of every node on every build, so what it reads (an
    // Ingress's health, a stale kind) may change without throwing away every
    // node's drawing; a node whose tone did not change keeps its object.
    const tone = optional ? "warn" : toneOf(node);
    const says = settings.pageSays?.(node) ?? null;
    const kept = memo.nodes.get(node);
    let graph = kept?.graph;
    const same = kept?.optional === optional && kept.says === says;
    if (graph && same && graph.tone !== tone) {
      graph = { ...graph, tone };
      memo.nodes.set(node, { graph, optional, says });
    }
    if (!graph || !same) {
      const sub =
        [subOf(node, t), says].filter(Boolean).join(" · ") || undefined;
      graph = {
        id: node.id,
        group: groupIdOf(node, settings.grouping),
        kind,
        crd: drawnCrd({ kind, group: node.ref.group }),
        label:
          node.ref.name === OWNERLESS && kind === "Pod"
            ? t("topology", "ownerlessPods")
            : node.ref.name,
        sub: optional
          ? [sub, t("readings", "envRefOptional")].filter(Boolean).join(" · ")
          : sub,
        tone,
        badge: settings.policies ? coverBadge(node, t) : undefined,
        rank: entryOf(RANK, kind) ?? WORKLOAD_RANK,
      };
      memo.nodes.set(node, { graph, optional, says });
    }
    tones.set(node.id, graph.tone);
    groupOf.set(node.id, graph.group);
    if (graph.group !== null) {
      const list = members.get(graph.group);
      if (list) list.push(node);
      else members.set(graph.group, [node]);
    }
    drawn.push(graph);
  }
  drawn.sort(
    (a, b) =>
      (a.rank ?? 0) - (b.rank ?? 0) ||
      byName(a.kind, b.kind) ||
      byName(a.label, b.label)
  );

  // A namespace nothing could be read in has no members to make its group,
  // and is drawn refused all the same, by namespace or by app.
  const refusedIds = [...reads.values()]
    .filter(refusedWhole)
    .map((read) =>
      settings.grouping === "namespace"
        ? read.namespace
        : `ns:${read.namespace}`
    );
  const ids = new Set(
    settings.grouping === "namespace"
      ? [...reads.keys(), ...members.keys()]
      : [...members.keys(), ...refusedIds]
  );
  // A group a route elsewhere attaches to is packed before the rest, so a
  // Gateway's card stands before (left of or above) its routes' cards.
  const doors = new Set<string>();
  for (const edge of edges.values()) {
    if (edge.relations[0]?.verb !== "attachesTo") continue;
    const into = groupOf.get(edge.to);
    if (into && groupOf.get(edge.from) !== into) doors.add(into);
  }
  const summaries = new Map<string, string>();
  const groups: GraphGroup[] = [...ids]
    .sort((a, b) => Number(doors.has(b)) - Number(doors.has(a)) || byName(a, b))
    .map((id) => {
      const held = members.get(id) ?? [];
      // The namespaces a group was read from: its own, or every one its
      // members came from. One not read at all is outside the scope.
      const namespaces =
        settings.grouping === "namespace"
          ? [id]
          : id.startsWith("ns:")
            ? [id.slice(3)]
            : [...new Set(held.flatMap((node) => node.home ?? []))];
      const read =
        namespaces.length === 1 ? reads.get(namespaces[0]) : undefined;
      // Before any namespace is read the whole map is opening, not outside.
      const outside =
        reads.size === 0
          ? []
          : namespaces.filter((namespace) => !reads.has(namespace));
      const counts = new Map<string, number>();
      for (const node of held)
        counts.set(node.ref.kind, (counts.get(node.ref.kind) ?? 0) + 1);
      const failing = held.filter(
        (node) => tones.get(node.id) === "err"
      ).length;
      const warning = held.filter(
        (node) => tones.get(node.id) === "warn"
      ).length;
      const unread = [
        ...new Set(
          namespaces.flatMap((namespace) => unreadKinds(reads.get(namespace)))
        ),
      ];
      const refused = refusedWhole(read);
      const lines = refused
        ? [
            t("topology", "refusedWhole", {
              namespace: namespaces[0],
              said:
                read?.notLookedAt[0]?.why.says === "unanswered"
                  ? read.notLookedAt[0].why.said
                  : "",
            }),
          ]
        : [
            // Every kind drawn, the rail's in its order and then the rest:
            // pods with no owner, a custom resource.
            [...counts.keys()]
              .sort((a, b) => railAt(a) - railAt(b) || byName(a, b))
              .map((kind) => `${kind} ${counts.get(kind)}`)
              .join(" · ") || t("topology", "nothingDrawn"),
            [
              failing > 0 && t("count", "failingNodes", { n: failing }),
              warning > 0 && t("count", "warningNodes", { n: warning }),
            ]
              .filter(Boolean)
              .join(" · "),
            unread.length > 0 &&
              t("topology", "kindsNotRead", { kinds: unread.join(", ") }),
            outside.length > 0 &&
              t("topology", "outsideScope", { namespaces: outside.join(", ") }),
          ].filter((line): line is string => Boolean(line));
      summaries.set(id, lines.join(" · "));
      return {
        id,
        label: groupLabel(id, t),
        collapsed: settings.toggled.get(id) ?? settings.collapsedAtFirst,
        tone: refused
          ? "unknown"
          : loudest(
              [
                ...held.map((node) => tones.get(node.id) ?? "mute"),
                ...(unread.length > 0 || outside.length > 0
                  ? ["unknown" as const]
                  : []),
              ],
              "mute"
            ),
        summary: lines.join("\n"),
        refused,
      };
    });

  const graphEdges: GraphEdge[] = [];
  for (const edge of edges.values()) {
    const from = nodes.get(edge.from);
    const to = nodes.get(edge.to);
    if (!from || !to || !groupOf.has(edge.from) || !groupOf.has(edge.to))
      continue;
    const ends = `${from.ref.existence}>${to.ref.existence}`;
    const held = memo.edges.get(edge);
    if (held?.ends === ends) {
      graphEdges.push(held.graph);
      continue;
    }
    const existence = [from.ref.existence, to.ref.existence];
    const graph: GraphEdge = {
      id: edge.id,
      from: edge.from,
      to: edge.to,
      tone:
        from.ref.existence === "missing"
          ? "err"
          : to.ref.existence === "missing"
            ? softEdge(edge)
              ? "warn"
              : "err"
            : existence.includes("notChecked")
              ? "unknown"
              : "ok",
      label: edge.relations.map((relation) => relationWords(relation, t))[0],
      sub:
        edge.relations.length > 1
          ? t("topology", "moreRelations", { n: edge.relations.length - 1 })
          : undefined,
      reversed: edge.relations[0]?.verb === "attachesTo",
    };
    memo.edges.set(edge, { graph, ends });
    graphEdges.push(graph);
  }
  return { groups, nodes: drawn, edges: graphEdges, groupOf, summaries };
}

/** Whether an edge is only uses that say `optional: true`. */
const softEdge = (edge: TopologyEdge): boolean =>
  edge.relations.length > 0 &&
  edge.relations.every(
    (relation) => relation.verb === "uses" && onlyOptional(relation.usages)
  );

/** How a kind was read, across the window's scope, for the rail. */
export function readingOf(
  kind: string,
  kinds: readonly MapKindState[],
  scope: readonly string[] | null
): MapKindState["reading"] | null {
  const reading = kinds.find((state) => state.kind === kind)?.reading;
  return reading ? readingIn(reading, scope) : null;
}

/** A kind's count across the scope: `null` where some namespace did not count it. */
export function countOf(
  kind: string,
  reads: ReadonlyMap<string, NamespaceRead>,
  nodes: ReadonlyMap<string, TopologyNode>
): { count: number | null; used: number | null; drawn: number } {
  let count: number | null = 0;
  let used: number | null = 0;
  for (const read of reads.values()) {
    const entry = read.counts.find((each) => each.kind === kind);
    count = entry?.count == null || count === null ? null : count + entry.count;
    used = entry?.used == null || used === null ? null : used + entry.used;
  }
  let drawn = 0;
  for (const node of nodes.values()) if (node.ref.kind === kind) drawn += 1;
  return {
    count: reads.size === 0 ? null : count,
    used: reads.size === 0 ? null : used,
    drawn,
  };
}

/** How a kind was read, in a few words; `null` for one read live. */
export function readingWords(
  reading: MapKindState["reading"] | null,
  t: T
): string | null {
  if (reading === null) return null;
  switch (reading.says) {
    case "live":
      return null;
    case "syncing":
      return t("topology", "readingSyncing");
    case "queued":
      return t("topology", "readingQueued");
    case "unserved":
      return t("topology", "readingUnserved");
    case "namespacesOnly":
      return t("topology", "readingOnlyIn", {
        namespaces: reading.namespaces.join(", "),
      });
    case "refused":
      return t("topology", "readingRefused");
    case "failed":
      return t("topology", "readingFailed");
    case "stale":
      return t("topology", "readingStale", {
        time: formatWhen(reading.since, "clock"),
      });
    case "notServed":
      return t("topology", "readingNotServed");
  }
}

/** The kinds whose absence takes edges with it, which the map says. */
const EDGE_KINDS: ReadonlySet<string> = new Set([
  "Service",
  "Ingress",
  "HTTPRoute",
  "GRPCRoute",
  "TLSRoute",
  "TCPRoute",
  "UDPRoute",
  "Gateway",
  "HorizontalPodAutoscaler",
  "PodDisruptionBudget",
  "NetworkPolicy",
]);

export interface NotLooked {
  /** How these kinds were read, then the kinds: one line a state. */
  line: string;
  kinds: string[];
  /** What the cluster said of them, each sentence once. */
  said: string[];
  /** The kinds among them whose absence takes edges with it. */
  edges: string[];
}

/**
 * Every kind the map could not read whole, one line a state ("refused: …"),
 * the cluster's sentences each once. A kind read in every namespace the
 * window is on was read for this window; a kind still listing is said
 * apart; a kind the cluster does not serve is not a gap.
 */
export function notLookedAt(
  kinds: readonly MapKindState[],
  t: T,
  scope: readonly string[] | null
): NotLooked[] {
  const lines = new Map<string, NotLooked>();
  for (const state of kinds) {
    const reading = readingIn(state.reading, scope);
    const words = readingWords(reading, t);
    if (
      !words ||
      reading.says === "live" ||
      reading.says === "notServed" ||
      reading.says === "syncing" ||
      reading.says === "queued"
    )
      continue;
    const held = lines.get(words) ?? {
      line: "",
      kinds: [],
      said: [],
      edges: [],
    };
    held.kinds.push(state.kind);
    const said = "said" in reading ? reading.said : "";
    if (said && !held.said.includes(said)) held.said.push(said);
    if (
      EDGE_KINDS.has(state.kind) &&
      (reading.says === "refused" || reading.says === "failed")
    )
      held.edges.push(state.kind);
    lines.set(words, held);
  }
  return [...lines].map(([words, held]) => ({
    ...held,
    line: t("topology", "notLookedLine", {
      state: words.charAt(0).toUpperCase() + words.slice(1),
      kinds: held.kinds.join(", "),
    }),
  }));
}

/**
 * A kind's reading as this window sees it: one read only in some namespaces
 * is read whole for a window on none but those.
 */
export function readingIn(
  reading: MapKindState["reading"],
  scope: readonly string[] | null
): MapKindState["reading"] {
  return reading.says === "namespacesOnly" &&
    scope !== null &&
    scope.length > 0 &&
    scope.every((namespace) => reading.namespaces.includes(namespace))
    ? { says: "live" }
    : reading;
}
