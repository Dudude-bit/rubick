/**
 * Query keys for React Query, in one place so they cannot drift.
 * Namespace-less keys carry {@link EVERY_NAMESPACE} rather than null.
 *
 * A fact read in more than one place gets a builder here, and every reader,
 * prefetcher and invalidator of it uses that builder. A key typed by hand in
 * two files is two cache entries the day one of them changes: the fact is
 * fetched twice, and an invalidation reaches only the copy it was written
 * next to.
 */

import { hashKey } from "@tanstack/react-query";
import type { TimelineSubject } from "@/generated/types";

import { segmentOf } from "./access-kinds";
import { scopeCacheKey } from "./namespace-scope";
import { ResourceKind, ResourceType, toPlural } from "./resource-registry";

/**
 * "Every namespace", written so that no namespace can be mistaken for it.
 *
 * `all` is a name a namespace can actually have — the API server takes
 * `kubectl create namespace all` without complaint — so keying rows under it
 * made "that namespace" and "the whole cluster" one question, and whichever
 * was asked first answered the other. `*` is not a name it can have: names
 * are RFC-1123 labels, so the server rejects it outright, which is exactly
 * what a sentinel needs to be.
 */
export const EVERY_NAMESPACE = "*";

/**
 * The one spelling of "every namespace" a key is allowed to carry.
 *
 * The app says it two ways: `clusterStore.currentNamespace` is `""` when
 * nothing is selected, and callers that pass it to a Tauri command turn it
 * into `null` first, because the backend wants an absent namespace rather
 * than a blank one. Both have to land here — miss one and the same list lives
 * under two keys at once, with the connect-time prefetch warming the one no
 * reader reads.
 *
 * `||` rather than `??` because empty is not a namespace either. A name is
 * one to sixty-three characters, so `""` can only have meant "all", and a
 * key builder that treats it as a name is inventing a namespace nobody can
 * create.
 */
function scope(namespace?: string | null): string {
  return namespace || EVERY_NAMESPACE;
}

/**
 * The namespace of one object, or `null` for a cluster-scoped one. A detail
 * page reads it from the route, where it is `undefined`; a peek reads it off
 * the target, where it is `null`. React Query hashes both alike but matches
 * an invalidation filter by value, so one of them has to be picked here.
 */
function home(namespace?: string | null): string | null {
  return namespace || null;
}

/** The part of a list question that says which kind it is about. */
export type ListQuestion = { group: string; resource: string };

/** One kind as the API server tells it from its namesakes, as kubectl names it. */
export const askedKind = (asked: ListQuestion): string =>
  segmentOf({ group: asked.group, plural: asked.resource });

function supplied(
  name: string,
  source: string | null,
  ...parts: readonly unknown[]
) {
  return [name, { suppliedBy: source }, ...parts] as const;
}

export const queryKeys = {
  dryRun: (request: number) => ["dry-run", request] as const,
  delivery: (
    provider: string,
    connection: number,
    count: number,
    digest: string
  ) => ["delivery", provider, connection, count, digest] as const,

  // Resource lists
  resources: (type: ResourceKind, namespace?: string | null): string[] => [
    toPlural(type),
    scope(namespace),
  ],
  /** Every list of one kind, whatever its scope: what a mutation marks stale. */
  lists: (type: ResourceKind): string[] => [toPlural(type)],

  /**
   * One object, as its detail page reads it: the kind singular and
   * lowercased, apart from the plural-first lists. The peek panel, the
   * events timeline and every other reader of the same `get_*` answer share
   * this entry, so an action that invalidates the object reaches all of them.
   */
  detail: (
    kind: string,
    namespace: string | null | undefined,
    name: string | undefined
  ): (string | null | undefined)[] => [
    kind.toLowerCase(),
    home(namespace),
    name,
  ],
  /** Every object of one kind: the prefix a mutation of that kind marks stale. */
  details: (kind: string): string[] => [kind.toLowerCase()],
  /** A listed row's own detail and manifest entries, for the watch feeding the list. */
  rowDetail:
    (kind: string) =>
    (row: {
      name: string;
      namespace?: string | null;
    }): (string | null | undefined)[][] => [
      queryKeys.detail(kind, row.namespace, row.name),
      queryKeys.manifest(kind, row.namespace, row.name),
    ],

  /** One object's manifest as YAML, from `get_manifest`. */
  manifest: (
    kind: string,
    namespace: string | null | undefined,
    name: string | undefined
  ): (string | null | undefined)[] => [
    "manifest",
    kind.toLowerCase(),
    home(namespace),
    name,
  ],
  everyManifest: (): string[] => ["manifest"],

  /**
   * The pods a controller owns, found the way its detail page finds them.
   * `selector` is the DaemonSet's, the only kind that is looked up by one
   * the object itself carries.
   */
  ownedPods: (
    kind: string,
    namespace: string | null | undefined,
    name: string | undefined,
    selector?: string | null
  ): (string | null | undefined)[] => [
    "owned-pods",
    kind,
    home(namespace),
    name,
    selector || null,
  ],
  everyOwnedPods: (): string[] => ["owned-pods"],

  // Metrics
  metrics: {
    all: (): string[] => ["metrics"],
    pods: (namespace?: string | null): string[] => [
      "metrics",
      "pods",
      scope(namespace),
    ],
    nodes: (): string[] => ["metrics", "nodes"],
  },

  // Events
  events: (namespace?: string | null): string[] => ["events", scope(namespace)],
  /**
   * The feed the Events page's watch keeps: the latest of each type, or,
   * `whole`, every event of the scope. Two entries, since the first cannot
   * answer for the second.
   */
  eventsWatch: (namespace: string | null, whole: boolean): string[] => [
    "events",
    scope(namespace),
    "watch",
    ...(whole ? ["all"] : []),
  ],

  /**
   * The pod list as the table draws it: `PodRow`s from `listPodRows`, not
   * `PodInfo`s. Its own key because the two shapes must never share a cache
   * entry, and because `["pods", ns, name]` was once a detail key.
   */
  podRows: (namespace?: string | null): string[] => [
    "pod-rows",
    scope(namespace),
  ],
  /** The pod table in every scope it has been read in. */
  everyPodRows: (): string[] => ["pod-rows"],
  /** What one pod's own watch holds: only the stream's bookkeeping, nobody reads it. */
  podWatch: (
    namespace: string | null | undefined,
    name: string | undefined
  ): (string | null | undefined)[] => ["pod-watch", home(namespace), name],
  /** What the watch on a page's name holds: the object, or nothing while it is gone. */
  objectWatch: (
    kind: string,
    namespace: string | null | undefined,
    name: string | undefined
  ): (string | null | undefined)[] => [
    "object-watch",
    kind,
    home(namespace),
    name,
  ],
  /** What the watch on the pods one page lists holds: only its bookkeeping. */
  ownedPodWatch: (
    kind: string,
    namespace: string | null | undefined,
    name: string | undefined,
    uid?: string
  ): (string | null | undefined)[] => [
    "owned-pod-watch",
    kind,
    home(namespace),
    name,
    uid ?? null,
  ],
  /**
   * What the watches under a Service's verdict hold: the pods its selector
   * picks, keyed by that selector and the Service's uid so an edit to it or
   * a Service made again under its name subscribes again, the slices it
   * publishes, or when one of them last changed.
   */
  serviceWatch: (
    part: "pods" | "slices" | "changed",
    namespace: string | null | undefined,
    name: string | undefined,
    selector?: string | null,
    uid?: string
  ): (string | null | undefined)[] => [
    "service-watch",
    part,
    home(namespace),
    name,
    selector ?? null,
    uid ?? null,
  ],
  /** The pods on one node, found by `spec.nodeName` on the server. */
  nodePods: (name: string | undefined): (string | undefined)[] => [
    "node",
    "pods",
    name,
  ],
  /** The scheduler's promise on one node, summed over the pods placed there. */
  nodeBudget: (name: string | undefined): (string | undefined)[] => [
    "node",
    "budget",
    name,
  ],
  nodeScheduling: (): string[] => ["node", "scheduling"],
  /**
   * One object's neighbourhood. `routeReads` is the Gateway API read
   * versions the backend drew route hops with, `null` where none is served.
   */
  connections: (
    kind: string,
    namespace: string | null | undefined,
    name: string | undefined,
    routeReads: string[] | null
  ): unknown[] => ["connections", kind, namespace ?? null, name, routeReads],
  /** The background pinned-service monitor keeps a wrapper around the neighbourhood read. */
  pinnedServiceConnections: (
    context: string,
    kind: string,
    namespace: string | null | undefined,
    name: string | undefined,
    routeReads: string[] | null
  ): unknown[] => [
    "pinned-service-connections",
    context,
    kind,
    namespace ?? null,
    name,
    routeReads,
  ],

  /**
   * `list_namespaces` as a plain read. Not the Namespaces page's list, which
   * a watch writes into (`resources(Namespace)`): what a reader sees there is
   * whatever the last watch tick built.
   */
  namespaces: (): string[] => ["namespaces"],
  /** Which of these names a fresh list of namespaces lacks: asked again whenever the scope names one the cached list does not have. */
  namespacesAbsent: (names: readonly string[]): string[] => [
    "namespaces",
    "absent",
    scopeCacheKey(names) ?? EVERY_NAMESPACE,
  ],

  /**
   * The nodes nothing is heard from. Its own key, not the node list's: this
   * one is derived, polled at a different rate, and shared by every surface
   * that draws pods.
   */
  silentNodes: (): string[] => ["nodes", "silent"],

  /**
   * The cluster overview for one scope: the namespaces it adds up, or none
   * for the whole cluster. Held sessions check the context in position two
   * before restoring a cached overview.
   */
  clusterOverview: (
    context: string | null,
    namespaces: readonly string[] = []
  ): (string | null)[] => [
    "cluster-overview",
    context,
    scopeCacheKey(namespaces) ?? EVERY_NAMESPACE,
  ],
  everyOverview: (): string[] => ["cluster-overview"],
  /** One page of the Audit page's answer for a scope. */
  audit: (
    context: string | null,
    namespaces: readonly string[],
    query: object
  ): (string | null | object)[] => [
    "audit",
    context,
    scopeCacheKey(namespaces) ?? EVERY_NAMESPACE,
    query,
  ],
  /** One workload's or pod's findings, at the version of it the page holds. */
  auditOf: (
    context: string | null,
    kind: string,
    namespace: string | null | undefined,
    name: string,
    version: string | null
  ): (string | null)[] => [
    "audit",
    context,
    "object",
    kind,
    home(namespace),
    name,
    version,
  ],
  /** Everything Audit answered for a context, read again when its watches move. */
  everyAudit: (context: string | null): (string | null)[] => ["audit", context],
  /** The Deployments an overview whose pods went unread follows by watch, where its pods went unread. */
  overviewDeployments: (
    context: string | null,
    namespaces: readonly string[] | null
  ): (string | null)[] => [
    "overview-deployments",
    context,
    scopeCacheKey(namespaces ?? []) ?? EVERY_NAMESPACE,
  ],

  timelines: (context?: string | null) =>
    context === undefined ? ["timeline"] : ["timeline", context],
  /**
   * One timeline surface: the cluster's, or one object's, in a window and a
   * filter. The context is the second element, as the overview's is.
   */
  timeline: (
    context: string | null,
    subject: TimelineSubject | null,
    namespaces: readonly string[],
    windowMs: number,
    show: string
  ): (string | number | null)[] => [
    "timeline",
    context,
    subject?.group ?? null,
    subject
      ? `${subject.kind}/${home(subject.namespace) ?? ""}/${subject.name}`
      : null,
    scopeCacheKey(namespaces) ?? EVERY_NAMESPACE,
    windowMs,
    show,
  ],
  /** A clear or cluster change revokes every timeline window under this name. */
  timelineEpoch: (context?: string | null) =>
    context === undefined ? ["timeline-epoch"] : ["timeline-epoch", context],
  /** What is kept on disk, for Settings. */
  timelineKept: (): string[] => ["timeline-kept"],
  /** A timeline surface saying it is on screen. */
  timelineHold: (context: string | null): (string | null)[] => [
    "timeline-hold",
    context,
  ],

  appInfo: (): string[] => ["app-info"],

  // Contexts and what is bound to them
  contexts: (): string[] => ["contexts"],
  clusterHealth: (
    contexts: readonly string[],
    kubeconfigRevision = 0
  ): string[] => ["cluster-health", String(kubeconfigRevision), ...contexts],
  // The kubeconfig files read, pinned or found, and where they came from.
  kubeconfigPaths: (): string[] => ["kubeconfig-paths"],
  kubeconfigSource: (): string[] => ["kubeconfig-source"],
  cloudLoginTarget: (...context: [] | [string | null]) =>
    ["kubeconfig-source", "cloud-login", ...context] as const,
  // Under the source, so a change on disk reads it again.
  cliKubeconfig: (context: string | null, connection: number) =>
    ["kubeconfig-source", "cli", context, connection] as const,
  contextBindings: (): string[] => ["context-bindings"],
  contextBinding: (context: string | null): (string | null)[] => [
    "context-bindings",
    context,
  ],
  gcpProfiles: (): string[] => ["gcp-profiles"],
  azureProfiles: (): string[] => ["azure-profiles"],
  shareTargets: (): string[] => ["share-targets"],

  // A context called "deployment" must never turn a page count into a detail read.
  integrationData: (context: string | null, ...parts: readonly unknown[]) =>
    [{ integrationContext: context }, ...parts] as const,

  supplied,

  /**
   * What is saved for a connected integration, and whether it answers.
   * Keyed by the vendor's id so nothing here names a vendor.
   */
  integrationConnection: (
    vendorId: string,
    context: string | null
  ): (string | null)[] => ["integration-connection", vendorId, context],
  integrationProbe: (
    vendorId: string,
    context: string | null
  ): (string | null)[] => ["integration-probe", vendorId, context],

  // Helm: everything about a release sits under one prefix, so a rollback or
  // an upgrade reaches the list, the release and its history at once.
  helm: {
    charts: (keyword: string): string[] => ["helm", "charts", keyword],
    everyRelease: (): string[] => ["helm", "releases"],
    releases: (namespace?: string | null): string[] => [
      "helm",
      "releases",
      scope(namespace),
    ],
    release: (
      namespace: string | undefined,
      name: string | undefined
    ): (string | undefined)[] => ["helm", "releases", namespace, name],
    history: (
      namespace: string | undefined,
      name: string | undefined
    ): (string | undefined)[] => [
      "helm",
      "releases",
      namespace,
      name,
      "history",
    ],
  },

  // CRDs, keyed like any other cluster-scoped kind so that a mutation's
  // `lists`/`details` prefixes reach them.
  crds: (): string[] =>
    queryKeys.resources(ResourceType.CustomResourceDefinition, null),
  crd: (name: string | undefined): (string | null | undefined)[] =>
    queryKeys.detail(ResourceType.CustomResourceDefinition, null, name),
  /**
   * The rows of one CRD. Keyed by the CRD's own name, which is what the
   * reader picked and what the watch subscribes to — group, version and
   * plural are all derivable from it and only make a longer key that says
   * the same thing.
   */
  customResourceList: (
    crdName: string,
    namespace?: string | null
  ): string[] => ["custom-resources", crdName, scope(namespace)],
  customResourceLists: (crdName: string): string[] => [
    "custom-resources",
    crdName,
  ],
  customResource: (
    crdName: string,
    namespace: string | null | undefined,
    name: string | undefined
  ): (string | null | undefined)[] => [
    "custom-resource",
    crdName,
    home(namespace),
    name,
  ],
  /**
   * What the authorizer said about listing `asked`. Each kind is spelled
   * `plural.group`: namesakes share a plural (core and Knative `services`),
   * and keyed by it one's answer was served for the other.
   */
  listAccess: (
    question: "may" | "where" | "vendors",
    context: string | null,
    namespaces: readonly string[],
    asked: readonly ListQuestion[],
    rights: number
  ): unknown[] => [
    "list-access",
    question,
    context,
    [...namespaces],
    asked.map(askedKind).sort(),
    rights,
  ],
  accessReview: (
    context: string | null,
    connection: number,
    rights: number,
    asked: readonly string[]
  ): (string | null)[] => [
    "access-review",
    context,
    String(connection),
    String(rights),
    ...asked,
  ],
  lineage: (
    group: string,
    plural: string,
    namespace: string | null | undefined,
    name: string
  ): (string | null)[] => ["lineage", group, plural, home(namespace), name],
  dependents: (
    uid: string,
    namespace: string | null,
    page: number
  ): string[] => ["dependents", uid, scope(namespace), String(page)],
  cascade: (uid: string, namespace: string | null): string[] => [
    "cascade",
    uid,
    scope(namespace),
  ],
  /** Every kind the cluster serves. One answer for the whole app. */
  apiCatalog: (): string[] => ["api-catalog"],
  /** Whether the node still has the log of one container's run, keyed by the exit that ended it. */
  runLog: (
    namespace: string,
    pod: string,
    container: string,
    previous: boolean,
    endedAt: string | null
  ): (string | boolean | null)[] => [
    "run-log",
    home(namespace),
    pod,
    container,
    previous,
    endedAt,
  ],
  /** The last lines of the run a pod's cause names, read once per exit. */
  runTail: (
    namespace: string,
    pod: string,
    container: string,
    previous: boolean,
    endedAt: string | null
  ): (string | boolean | null)[] => [
    "run-tail",
    home(namespace),
    pod,
    container,
    previous,
    endedAt,
  ],
  /** The kubelet's warnings about one pod a cause names. */
  setupWarnings: (namespace: string, uid: string): (string | null)[] => [
    "setup-warnings",
    home(namespace),
    uid,
  ],
  /** The first `pages` pages of a kind's printed list, in one scope. */
  printedList: (
    group: string,
    plural: string,
    namespace: string | null,
    pages: number
  ): (string | number)[] => [
    "printed-list",
    group,
    plural,
    scope(namespace),
    pages,
  ],
  /** Which of the named objects no longer exist, each named by an event story's `subjectKey`. */
  held: (subjects: readonly string[]): string[] => ["held", ...subjects],
  servedObject: (
    group: string,
    plural: string,
    namespace: string | null | undefined,
    name: string
  ): (string | null)[] => [
    "served-object",
    group,
    plural,
    home(namespace),
    name,
  ],
  servedObjectYaml: (
    group: string,
    plural: string,
    namespace: string | null | undefined,
    name: string
  ): (string | null)[] => [
    "served-object-yaml",
    group,
    plural,
    home(namespace),
    name,
  ],
  customResourceYaml: (
    crdName: string,
    namespace: string | null | undefined,
    name: string | undefined
  ): (string | null | undefined)[] => [
    "custom-resource-yaml",
    crdName,
    home(namespace),
    name,
  ],

  /** Where a container's processes start; the same for every life of it. */
  containerWorkingDir: (
    namespace: string,
    podUid: string,
    container: string
  ): string[] => ["container-working-dir", namespace, podUid, container],

  // What a ConfigMap or Secret holds, namespace before name like every key
  // here. The two readers once disagreed on the order, so an edit on the
  // ConfigMap's page never reached the pod's environment tab.
  configMapData: (
    namespace: string | null | undefined,
    name: string | undefined
  ): (string | null | undefined)[] => ["configmap-data", home(namespace), name],
  secretData: (
    namespace: string | null | undefined,
    name: string | undefined
  ): (string | null | undefined)[] => ["secret-data", home(namespace), name],

  deploymentReplicaSets: (
    namespace: string | null | undefined,
    name: string | undefined,
    uid?: string
  ): (string | null | undefined)[] => [
    "deployment-replicasets",
    home(namespace),
    name,
    ...(uid ? [uid] : []),
  ],

  // Routing. The cluster-wide Gateways every verdict is drawn from: the list
  // command's answer, never the Gateway page's watched entry — a watch row
  // carries no listener sets — but under its prefix, so a Gateway's
  // mutations still reach it.
  gateways: (): string[] => [
    ...queryKeys.resources(ResourceType.Gateway, null),
    "listed",
  ],
  gatewayClasses: (): string[] =>
    queryKeys.resources(ResourceType.GatewayClass, null),
  /** Every ListenerSet, under the Gateways' prefix so their mutations reach it. */
  listenerSets: (): string[] => [
    ...queryKeys.resources(ResourceType.Gateway, null),
    "listener-sets",
  ],
  /** RoleBindings across a scope of namespaces, `null` for the whole cluster. */
  roleBindings: (namespaces: readonly string[] | null): string[] => [
    "role-bindings",
    (namespaces && scopeCacheKey(namespaces)) || EVERY_NAMESPACE,
  ],
  clusterRoleBindings: (): string[] => ["cluster-role-bindings"],
  /** Which ClusterRole gathers which, one answer for every role's page. */
  clusterRoleAggregation: (): string[] => ["cluster-role-aggregation"],
  /** What the signed-in user may do in one namespace. */
  ownRules: (namespace: string): string[] => ["own-rules", namespace],
  /** One role's rules, or why they are not known. */
  roleReading: (
    kind: string,
    namespace: string | null,
    name: string
  ): (string | null)[] => ["role-reading", kind, home(namespace), name],
  backendTlsPolicies: (namespace: string): string[] => [
    "backend-tls-policies",
    namespace,
  ],
  /** What the Services of a scope publish, one `listServiceBacking` each. */
  /** A scope's autoscalers with the facts their findings read, `list_autoscalers_in`. */
  autoscalers: (namespace?: string | null): string[] => [
    "autoscalers",
    scope(namespace),
  ],
  /** The pod a forward to one Service would land on, read off its endpoints by its page and its peek alike. */
  serviceForwardBackend: (
    namespace: string | null | undefined,
    name: string | undefined
  ): (string | null | undefined)[] => [
    "service-forward-backend",
    home(namespace),
    name,
  ],
  /** What the scope holds that a price can be put on: `cost_basis`. */
  costBasis: (
    namespaces: readonly string[] | null,
    heldOnNodes: boolean
  ): string[] => [
    "cost-basis",
    (namespaces && scopeCacheKey(namespaces)) || EVERY_NAMESPACE,
    heldOnNodes ? "held" : "not-held",
  ],
  /** A supplier's prices over the same scope, on the basis's own rows. */
  costReading: (
    namespaces: readonly string[] | null,
    nodes: boolean,
    supplier: string,
    rows: string
  ) =>
    supplied(
      "cost-reading",
      supplier,
      (namespaces && scopeCacheKey(namespaces)) || EVERY_NAMESPACE,
      nodes ? "nodes" : "no-nodes",
      rows
    ),
  costTrend: (
    namespaces: readonly string[] | null,
    range: string,
    prices: string,
    supplier: string
  ) =>
    supplied(
      "cost-trend",
      supplier,
      (namespaces && scopeCacheKey(namespaces)) || EVERY_NAMESPACE,
      range,
      prices
    ),
  workloadUsage: (
    namespaces: readonly string[] | null,
    supplier: string,
    rows: string
  ) =>
    supplied(
      "workload-usage",
      supplier,
      (namespaces && scopeCacheKey(namespaces)) || EVERY_NAMESPACE,
      rows
    ),
  /** Which flow sources a supplier holds series for, asked once per connection. */
  trafficSources: (source: string) => supplied("traffic-sources", source),
  /** Flows over a scope and a window, or only a subject's, from one supplier's address: `prometheus_flows`. */
  traffic: (
    source: string,
    namespaces: readonly string[] | null,
    window: string,
    subject: string | null,
    sources: string
  ) =>
    supplied(
      "traffic",
      source,
      (namespaces && scopeCacheKey(namespaces)) || EVERY_NAMESPACE,
      window,
      subject ?? "",
      sources
    ),
  serviceBacking: (namespaces: readonly string[] | null): string[] => [
    "service-backing",
    (namespaces && scopeCacheKey(namespaces)) || EVERY_NAMESPACE,
  ],
  /** A scope's Ingresses as their verdict reads them, under the kind's lists so a delete reaches it. */
  ingressHealthInputs: (namespace?: string | null): string[] => [
    toPlural(ResourceType.Ingress),
    "health-inputs",
    scope(namespace),
  ],
  /** A scope's Services as their verdict reads them, `listServiceHealthInputs`. */
  serviceHealthInputs: (namespaces: readonly string[] | null): string[] => [
    "service-health-inputs",
    (namespaces && scopeCacheKey(namespaces)) || EVERY_NAMESPACE,
  ],
  ingressClass: (className: string | null | undefined): (string | null)[] => [
    "ingress-class",
    className ?? null,
  ],
  /** The running pods one IngressClass controller connects to its backends from. */
  ingressClients: (controller: string): string[] => [
    "ingress-clients",
    controller,
  ],
  /** The NetworkPolicies over the namespaces that controller's pods run in. */
  ingressClientPolicies: (
    controller: string,
    namespaces: readonly string[]
  ): string[] => ["ingress-client-policies", controller, namespaces.join(",")],
  /** The other engines' policy kinds in force in each of `namespaces`. */
  otherPolicyKinds: (namespaces: readonly string[]): string[] => [
    "other-policy-kinds",
    [...namespaces].sort().join(","),
  ],
  /** Sorted and deduplicated here, so every reader asks the same question. */
  tlsCertificates: (
    namespace: string | undefined,
    secretNames: readonly string[]
  ): (string | undefined)[] => [
    "tls-certificates",
    namespace,
    [...new Set(secretNames)].sort().join(","),
  ],
};

/**
 * The last answer to a {@link queryKeys.listAccess} question, shown while
 * the same question is asked again under rights that may have changed. A
 * credential renewal asks every one again, and with nothing held the locks
 * went out and came back with each renewal. An answer to another question,
 * another cluster's or scope's or kinds', is nobody's to hold.
 */
export function heldWhileAskedAgain(key: readonly unknown[]) {
  const question = hashKey(key.slice(0, -1));
  return <T>(
    last: T | undefined,
    asked?: { queryKey: readonly unknown[] }
  ): T | undefined =>
    asked && hashKey(asked.queryKey.slice(0, -1)) === question
      ? last
      : undefined;
}
