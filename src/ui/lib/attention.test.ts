import { describe, expect, it } from "vite-plus/test";

import { translate } from "@/i18n";
import type { T } from "@/i18n/useT";
import type {
  AutoscalerInfo,
  ClusterOverview,
  ClusterProblem,
  IngressHealthInput,
  PersistentVolumeClaimInfo,
  PodCause,
  ServiceHealthGroup,
  ServiceHealthInputs,
} from "@/generated/types";
import {
  itemIsStale,
  attentionLines,
  attentionOf,
  checkKey,
  checkRefused,
  checkSaid,
  eventsChecks,
  foldedWords,
  namespaceAttention,
  problemsKept,
  ranked,
  reasonWord,
  regainedUnder,
  servicesKept,
  LONG_STANDING_HOURS,
  type AttentionInputs,
  type AttentionItem,
  type GatewayApiInputs,
} from "./attention";
import type { RouteRow } from "./route-rows";
import {
  ingressHealthOf,
  ingressHealthWords,
  type NamespaceBacking,
} from "./ingress-health";
import { serviceHealthOf, serviceHealthWords } from "./service-health";
import { namesRebound } from "./kept-by-name";
import rankCorpus from "../../contracts/attention-rank-conformance.json";

const t: T = (section, key, values) => translate("en", section, key, values);

const NOW = Date.parse("2026-10-05T12:00:00Z");

function overview(over: Partial<ClusterOverview> = {}): ClusterOverview {
  return {
    problems: [],
    problemsTruncated: 0,
    warningsShort: [],
    unconfirmed: [],
    unread: [],
    ...over,
  } as ClusterOverview;
}

function services(
  ...groups: Array<
    [names: string[], ready: number, notReady?: number, type?: string]
  >
): AttentionInputs["services"] {
  return {
    answered: [
      {
        namespace: "net",
        networks: [],
        unread: [],
        groups: groups.map(
          ([
            names,
            ready,
            notReady = 0,
            type = "ClusterIP",
          ]): ServiceHealthGroup => ({
            names,
            type,
            selectorless: false,
            targets: [],
            ready,
            draining: 0,
            notReady,
            unrouted: 0,
          })
        ),
      },
    ],
    unread: [],
  };
}

function ingress(name: string, backend: string): IngressHealthInput {
  return {
    name,
    namespace: "net",
    className: "nginx",
    rules: [
      {
        host: `${name}.example.test`,
        paths: [
          {
            path: "/",
            pathType: "Prefix",
            backendService: backend,
            backendPort: "80",
            resourceBackend: null,
          },
        ],
      },
    ],
    defaultBackend: null,
    loadBalancerIps: [],
    tlsConfigs: [],
  };
}

function autoscaler(
  name: string,
  condition: { type: string; status: string; reason: string }
): AutoscalerInfo {
  return {
    autoscaler: {
      kind: "HorizontalPodAutoscaler",
      name,
      namespace: "shop",
      existence: "present",
      facts: {
        kind: "autoscaler",
        uid: "hpa-uid",
        minReplicas: 1,
        maxReplicas: 5,
        currentReplicas: 2,
        desiredReplicas: 0,
        metrics: [],
        conditions: [
          {
            ...condition,
            message: "unable to get metrics for resource cpu",
            lastTransitionTime: "2026-10-05T11:00:00Z",
          },
        ],
        lastScaleTime: null,
      },
    },
    target: {
      kind: "Deployment",
      name,
      namespace: "shop",
      existence: "notChecked",
      facts: null,
    },
  };
}

function claim(
  name: string,
  status: string,
  ageMs: number
): PersistentVolumeClaimInfo {
  return {
    uid: "",
    name,
    namespace: "shop",
    status,
    volume: null,
    capacity: null,
    accessModes: ["ReadWriteOnce"],
    storageClass: null,
    labels: {},
    annotations: {},
    createdAt: new Date(NOW - ageMs).toISOString(),
  };
}

const NONE = { data: { rows: [], unread: [] }, error: null };

/** A cluster that serves no Gateway API: nothing to list, nothing unread. */
function gatewayApi(over: Partial<GatewayApiInputs> = {}): GatewayApiInputs {
  return {
    installed: { data: false, error: null },
    served: new Set(["Gateway", "GatewayClass", "HTTPRoute", "TCPRoute"]),
    routeKinds: ["HTTPRoute", "TCPRoute"],
    topology: { known: true, refused: false, error: null },
    routes: {
      data: { unread: [], refused: [] },
      error: null,
      refused: false,
    },
    backingError: null,
    board: {
      verdictsKnown: true,
      notServing: [],
      unknown: [],
      serving: [],
      mesh: [],
      pulse: [],
    },
    pulse: [],
    ...over,
  };
}

function routeRow(over: Partial<RouteRow> = {}): RouteRow {
  return {
    kind: "HTTPRoute",
    name: "cart-bad",
    namespace: "shop",
    serves: "cart.example.test",
    servesCopy: null,
    more: 0,
    stop: null,
    tail: null,
    stale: null,
    via: "bad-gw",
    viaRef: null,
    viaGhost: null,
    contested: null,
    createdAt: null,
    serving: true,
    servingKnown: true,
    ...over,
  };
}

function attention(inputs: Partial<AttentionInputs> = {}) {
  return attentionOf(
    {
      overview: overview(),
      scope: null,
      services: { answered: [], unread: [] },
      ingresses: NONE,
      ingressHealth: () => {
        throw new Error("no Ingress here");
      },
      autoscalers: NONE,
      claims: NONE,
      gatewayApi: gatewayApi(),
      now: NOW,
      ...inputs,
    },
    t
  );
}

describe("what Needs attention lists beyond pods", () => {
  /**
   * Sam's `net`: `web` selects nothing that is ready, and the panel said
   * nothing broken. Fails if the Services stop being read through
   * `serviceHealthOf`, or a Service with some addresses serving is listed.
   */
  it("lists a Service with nothing serving and leaves one partly serving to its workload", () => {
    const listed = attention({
      services: services(
        [["web", "web-canary"], 0],
        [["api"], 2],
        [["half"], 1, 1],
        [["dns"], 0, 0, "ExternalName"]
      ),
    });

    expect(
      listed.items.map((item) => [item.kind, item.name, item.tone])
    ).toEqual([
      ["Service", "web", "err"],
      ["Service", "web-canary", "err"],
    ]);
    expect(listed.items[0].reason).toBe("no endpoints");
    expect(listed.items[1].namespace).toBe("net");
  });

  /**
   * Sam's `web`: the Service page knows why nothing is published, a
   * `targetPort` no container declares. The row says what the shared
   * reader says, from the stop the compact read carries. Fails if the row
   * composes its own words or drops the stop.
   */
  it("gives a Service the reason its own reader gives, cause included", () => {
    const web: ServiceHealthGroup = {
      names: ["web"],
      type: "ClusterIP",
      selectorless: false,
      targets: [],
      ready: 0,
      draining: 0,
      notReady: 0,
      unrouted: 2,
      stop: {
        reason: "publishesNothing",
        service: {
          kind: "Service",
          name: "web",
          namespace: "net",
          existence: "present",
          facts: null,
        },
        selector: "app=web",
        pods: 2,
        readyPods: 2,
        unnamedPorts: ["web"],
      },
    };
    const listed = attention({
      services: {
        answered: [
          { namespace: "net", networks: [], unread: [], groups: [web] },
        ],
        unread: [],
      },
    });

    const said = serviceHealthWords(serviceHealthOf(web, web, null), t).reason;
    expect(said).toBeTruthy();
    expect(listed.items[0].detail).toEqual({ says: "ours", text: `${said}.` });
  });

  /**
   * log-demo's two ready pods behind deny-all-ingress: every client gets
   * nothing, and nothing in Needs attention said so. Fails if a shut
   * Service is left out for its whole-looking counts.
   */
  it("lists a Service whose ready pods a policy shuts, with the policy as the reason", () => {
    const shut: ServiceHealthGroup = {
      names: ["log-demo"],
      type: "ClusterIP",
      selectorless: false,
      targets: [],
      ready: 2,
      draining: 0,
      notReady: 0,
      unrouted: 0,
      stop: {
        reason: "policyRefuses",
        service: {
          kind: "Service",
          name: "log-demo",
          namespace: "net",
          existence: "present",
          facts: null,
        },
        policies: ["deny-all-ingress"],
        ports: [8080],
        noRules: true,
        client: null,
      },
    };
    const listed = attention({
      services: {
        answered: [
          { namespace: "net", networks: [], unread: [], groups: [shut] },
        ],
        unread: [],
      },
    });

    expect(listed.items.map((item) => [item.name, item.tone])).toEqual([
      ["log-demo", "err"],
    ]);
    expect(listed.items[0].reason).toBe("shut by NetworkPolicy");
    expect(listed.items[0].detail).toEqual({
      says: "ours",
      text: "NetworkPolicy deny-all-ingress admits no connection to these pods.",
    });
  });

  /**
   * Lena's hello-web at zero: Needs attention, the sidebar badge and the
   * status bar each counted its Service as one problem while the Deployment
   * read Idle. Fails if an idle Service, or an Ingress whose only backend is
   * idle, is counted, or if an empty selector stops being one.
   */
  it("counts no problem for a Service, or an Ingress, in front of a workload scaled to zero", () => {
    const at = (name: string) => ({
      kind: "Service",
      name,
      namespace: "net",
      existence: "present" as const,
      facts: null,
    });
    const group = (name: string, stop: ServiceHealthGroup["stop"]) => ({
      names: [name],
      type: "ClusterIP",
      selectorless: false,
      targets: [],
      ready: 0,
      draining: 0,
      notReady: 0,
      unrouted: 0,
      stop,
    });
    const idle = group("hello-web", {
      reason: "scaledToZero",
      service: at("hello-web"),
      selector: "app=hello-web",
      workloads: [{ ...at("hello-web"), kind: "Deployment" }],
    });
    const empty = group("web", {
      reason: "selectsNothing",
      service: at("web"),
      selector: "app=web",
      near: null,
      makersRead: true,
    });
    const healthOf = (row: IngressHealthInput) =>
      ingressHealthOf({
        ingress: row,
        binding: {
          known: true,
          value: {
            requested: "nginx",
            resolved: "nginx",
            controller: null,
            viaDefault: false,
            available: [],
          },
        },
        backing: { known: true, value: new Map([["hello-web", idle]]) },
        certificates: new Map(),
      });
    const listed = attention({
      services: {
        answered: [
          { namespace: "net", networks: [], unread: [], groups: [idle, empty] },
        ],
        unread: [],
      },
      ingresses: {
        data: { rows: [ingress("hello", "hello-web")], unread: [] },
        error: null,
      },
      ingressHealth: healthOf,
    });

    expect(listed.items.map((item) => item.name)).toEqual(["web"]);
    expect(listed.total).toBe(1);
    expect(
      ingressHealthWords(healthOf(ingress("hello", "hello-web")), t)
    ).toMatchObject({ label: "backend idle", role: "neutral" });
  });

  /**
   * Marco's ledger: the status bar, the sidebar badge and Needs attention
   * would count a Service whose workload waits on pods nobody could read,
   * and one whose workload is still starting them, while the Deployment
   * behind each counts as nothing. Fails if either Service, or an Ingress
   * whose only backend is one of them, is counted, or if a Service that is
   * simply down stops being one.
   */
  it("counts no problem for a Service, or an Ingress, whose workloads wait on their pods", () => {
    const group = (
      name: string,
      why: "comingUp" | "podsUnread" | "crashLooping"
    ): ServiceHealthGroup => ({
      names: [name],
      type: "ClusterIP",
      selectorless: false,
      targets: [],
      ready: 0,
      draining: 0,
      notReady: 1,
      unrouted: 0,
      stop: {
        reason: "noneReady",
        service: {
          kind: "Service",
          name,
          namespace: "net",
          existence: "present",
          facts: null,
        },
        selector: `app=${name}`,
        pods: 1,
        why,
        cause: null,
      },
    });
    const groups = [
      group("ledger", "podsUnread"),
      group("big-pull", "comingUp"),
      group("crash", "crashLooping"),
    ];
    const healthOf = (row: IngressHealthInput) =>
      ingressHealthOf({
        ingress: row,
        binding: {
          known: true,
          value: {
            requested: "nginx",
            resolved: "nginx",
            controller: null,
            viaDefault: false,
            available: [],
          },
        },
        backing: {
          known: true,
          value: new Map(groups.map((g) => [g.names[0], g] as const)),
        },
        certificates: new Map(),
      });
    const listed = attention({
      services: {
        answered: [{ namespace: "net", networks: [], unread: [], groups }],
        unread: [],
      },
      ingresses: {
        data: {
          rows: [ingress("books", "ledger"), ingress("pull", "big-pull")],
          unread: [],
        },
        error: null,
      },
      ingressHealth: healthOf,
    });

    expect(listed.items.map((item) => [item.kind, item.name])).toEqual([
      ["Service", "crash"],
    ]);
    expect(
      ingressHealthWords(healthOf(ingress("books", "ledger")), t)
    ).toMatchObject({ label: "backend not checked", role: "neutral" });
    expect(
      ingressHealthWords(healthOf(ingress("pull", "big-pull")), t)
    ).toMatchObject({ label: "backend coming up", role: "pending" });
  });

  /**
   * Sam's big-pull: its pod pulling an image had no address yet, and Needs
   * attention listed red "no endpoints" over its own "still starting". Fails
   * if a Service with nothing listed whose workload is coming up, or whose
   * pods were not read, is counted, or one behind no workload stops being.
   */
  it("counts no problem for a Service with no address yet whose workload waits on its pods", () => {
    const ref = (name: string) => ({
      kind: "Service",
      name,
      namespace: "shop",
      existence: "present" as const,
      facts: null,
    });
    const nothingYet = (name: string, podsUnread: boolean) => ({
      reason: "publishesNothingYet" as const,
      service: ref(name),
      selector: `app=${name}`,
      podsUnread,
    });
    const empty = (
      name: string,
      stop: ServiceHealthGroup["stop"]
    ): ServiceHealthGroup => ({
      names: [name],
      type: "ClusterIP",
      selectorless: false,
      targets: [],
      ready: 0,
      draining: 0,
      notReady: 0,
      unrouted: 0,
      stop,
    });
    const groups = [
      empty("big-pull", {
        reason: "noneReady",
        service: ref("big-pull"),
        selector: "app=big-pull",
        pods: 1,
        why: "comingUp",
        cause: null,
      }),
      empty("ledger", nothingYet("ledger", true)),
      empty("orphan", nothingYet("orphan", false)),
    ];
    const listed = attention({
      services: {
        answered: [{ namespace: "shop", networks: [], unread: [], groups }],
        unread: [],
      },
    });
    expect(listed.items.map((item) => [item.name, item.reason])).toEqual([
      ["orphan", "no endpoints"],
    ]);
  });

  const LOST_PODS = [
    {
      kind: "Pod",
      namespace: null,
      code: "PERMISSION_DENIED",
      message: "pods is forbidden",
    },
  ];
  const nothingPublished = (podsUnread: boolean): ServiceHealthInputs => ({
    namespace: "shop",
    networks: [],
    unread: [],
    groups: [
      {
        names: ["ledger"],
        type: "ClusterIP",
        selectorless: false,
        targets: [],
        ready: 0,
        draining: 0,
        notReady: 0,
        unrouted: 0,
        stop: {
          reason: "publishesNothingYet" as const,
          service: {
            kind: "Service",
            name: "ledger",
            namespace: "shop",
            existence: "present" as const,
            facts: null,
          },
          selector: "app=ledger",
          podsUnread,
        },
      },
    ],
  });

  /**
   * With Pods refused, three healthy Services turned red with "Nothing is
   * published behind". Fails if a verdict the backend marks as waiting on the
   * lost pod read is raised, or if the Services check then says it read.
   */
  it("withholds a no-pods verdict the backend marks as waiting on a lost read and says the check did not finish", () => {
    const listed = attention({
      overview: overview({ unread: LOST_PODS }),
      services: { answered: [nothingPublished(true)], unread: [] },
    });
    expect(listed.items.filter((item) => item.kind === "Service")).toEqual([]);
    const pods = listed.checks.find((each) => each.kind === "Pod");
    expect(pods?.state).toBe("unread");
    expect(pods?.unread).toEqual(LOST_PODS);
    expect(listed.complete).toBe(false);
  });

  const refusedInShop = {
    kind: "Pod",
    namespace: "shop",
    code: "PERMISSION_DENIED",
    message:
      'pods is forbidden: User "jane" cannot list resource "pods" in API group "" in the namespace "shop"',
  };

  /** A service's last confirmed fault survives a change confined to another cluster. */
  it("keeps only the unaffected cluster's last Service verdicts across a rebind", () => {
    const prod = "tenant\nprod\nshop";
    const dev = "dev\nshop";
    for (const key of [prod, dev])
      servicesKept(key, [nothingPublished(false)], 1000, []);
    namesRebound({ names: ["dev"], checking: false });
    expect
      .soft(servicesKept(prod, [], 2000, "reading"))
      .toMatchObject([{ at: 1000, namespace: "shop" }]);
    expect(servicesKept(dev, [], 2000, "reading")).toEqual([]);
    namesRebound({ names: ["tenant\nprod"], checking: false });
    expect(servicesKept(prod, [], 3000, "reading")).toEqual([]);
  });

  /**
   * With pods refused the Overview said "Services could not be read in api
   * and gmp-system", with a triangle: the Services were read, the pods
   * behind them were not. Fails if the read that failed is not named by its
   * kind and code where the Services' answer names it, or if the Services
   * are then called unread.
   */
  it("names the read behind a Service's verdict that failed, not the Services", () => {
    const listed = attention({
      services: {
        answered: [{ ...nothingPublished(true), unread: [refusedInShop] }],
        unread: [],
      },
    });
    const pods = listed.checks.find((each) => each.kind === "Pod");
    expect(pods?.state).toBe("unread");
    expect(checkRefused(pods!)).toBe(true);
    expect(checkSaid(pods!, t)).toBe("list is forbidden in shop");
    expect(listed.checks.find((each) => each.kind === "Service")?.state).toBe(
      "read"
    );
    expect(listed.complete).toBe(false);
  });

  /**
   * The frontend used to hide every pod-dependent Service row once any pod
   * read was lost, which hid four real faults. Fails if a Service the
   * backend still calls a fault, since reading the pods could only make it
   * red, disappears beside a lost pod read.
   */
  it("keeps a Service fault that no pod read could excuse", () => {
    const listed = attention({
      overview: overview({ unread: LOST_PODS }),
      services: { answered: [nothingPublished(false)], unread: [] },
    });
    expect(
      listed.items
        .filter((item) => item.kind === "Service")
        .map((item) => item.name)
    ).toEqual(["ledger"]);
  });

  /** Fails if a Service waiting on unread pods, with no failed read named anywhere, is counted as checked. */
  it("counts a Service waiting on unread pods as not checked even when nothing names the read that failed", () => {
    const listed = attention({
      overview: overview({ unread: [] }),
      services: { answered: [nothingPublished(true)], unread: [] },
    });
    const check = listed.checks.find((each) => each.kind === "Service");
    expect(check?.state).toBe("unread");
    expect(check?.unread[0]?.namespace).toBe("shop");
  });

  /**
   * Under a pods refusal the four Services with no endpoints vanished from
   * Needs attention. Fails if the last answer about a Service whose verdict
   * cannot be told now is dropped, is not marked stale, or outlives a read
   * that tells it again.
   */
  it("keeps a Service's last verdict, stale, while its pods go unread, and lets it go once they answer", () => {
    const key = "keeps-a-services-last-verdict";
    const told = nothingPublished(false);
    const untold = { ...nothingPublished(true), unread: [refusedInShop] };
    const serving = {
      ...told,
      groups: [{ ...told.groups[0], ready: 1, stop: undefined }],
    };
    let at = 0;
    const listedWith = (answered: ServiceHealthInputs[]) =>
      attention({
        services: {
          answered,
          unread: [],
          kept: servicesKept(key, answered, (at += 1000), []),
        },
      });

    expect(
      listedWith([told]).items.find((item) => item.name === "ledger")?.stale
    ).toBeUndefined();
    const kept = listedWith([untold]);
    const ledger = kept.items.find((item) => item.name === "ledger");
    expect(ledger?.stale).toBe(true);
    expect(itemIsStale(kept, ledger!)).toBe(true);
    expect(kept.complete).toBe(false);
    expect(listedWith([serving]).items).toEqual([]);
    expect(listedWith([untold]).items).toEqual([]);
  });

  /**
   * "none ready · not rechecked" stood with no time under a pod row that
   * had one. Fails if a kept Service row loses when the answer that last
   * told it came, or whether the reads since were refused.
   */
  it("dates a kept Service row by the answer that last told it", () => {
    const key = "dates-a-kept-service";
    const told = nothingPublished(false);
    const untold = { ...nothingPublished(true), unread: [refusedInShop] };
    servicesKept(key, [told], 1000, []);
    const kept = attention({
      services: {
        answered: [untold],
        unread: [],
        kept: servicesKept(key, [untold], 2000, []),
      },
    });
    expect(
      kept.items.find((item) => item.name === "ledger")?.lastKnown
    ).toEqual({ at: 1000, refused: true });
  });

  /** A failed namespace disappears from rows. A successful empty reply may reuse exactly the same rows array. */
  it("keeps a missing namespace at the last successful time until its Service list really answers", () => {
    const key = "lost-service-namespace";
    const told = [nothingPublished(false)];
    const rows = [{ ...nothingPublished(false), namespace: "tools" }];
    const lost = [
      { namespace: "shop", code: "PERMISSION_DENIED", message: "forbidden" },
    ];
    servicesKept(key, told, 1000, []);
    const first = servicesKept(key, rows, 2000, lost);
    expect(first).toMatchObject([
      {
        namespace: "shop",
        at: 1000,
        refused: true,
        groups: [{ names: ["ledger"] }],
      },
    ]);
    expect(servicesKept(key, rows, 3000, lost)).toBe(first);
    const failed = [{ ...lost[0], code: "NO_ANSWER" }];
    expect(servicesKept(key, rows, 4000, failed)).toMatchObject([
      { namespace: "shop", at: 1000, refused: false },
    ]);
    expect(servicesKept(key, rows, 5000, [])).toEqual([]);
    expect(servicesKept(key, rows, 6000, lost)).toEqual([]);
  });

  /** Whole-query failures leave rows in the query cache. Only the omitted scope needs a second copy. */
  it("neither duplicates cached Services nor loses an older fault when the rest of the scope fails", () => {
    const key = "whole-service-failure";
    const shop = nothingPublished(false);
    const tools = { ...shop, namespace: "tools" };
    const rows = [tools];
    const full = [{ namespace: null, code: "NO_ANSWER", message: "offline" }];
    servicesKept(key, [shop, tools], 1000, []);
    servicesKept(key, rows, 2000, [
      { namespace: "shop", code: "PERMISSION_DENIED", message: "forbidden" },
    ]);
    const kept = servicesKept(key, rows, 2000, full);
    const listed = attention({
      services: { answered: rows, unread: full, at: 2000, kept },
    });
    expect(
      listed.items
        .map((item) => [
          item.namespace,
          item.lastKnown?.at,
          item.lastKnown?.refused,
        ])
        .sort()
    ).toEqual([
      ["shop", 1000, false],
      ["tools", 2000, false],
    ]);
    expect(
      servicesKept(key, [], 0, "reading")
        .map((item) => [item.namespace, item.at])
        .sort()
    ).toEqual([
      ["shop", 1000],
      ["tools", 2000],
    ]);
    expect(servicesKept(key, [], 3000, [])).toEqual([]);
  });

  /** A repeated successful answer keeps its array identity, but is evidence from a later time. */
  it("dates a retained Service from the last identical answer", () => {
    const key = "same-service-answer";
    const told = [nothingPublished(false)];
    servicesKept(key, told, 1000, []);
    servicesKept(key, told, 2000, []);
    const lost = [{ ...nothingPublished(true), unread: [refusedInShop] }];
    const kept = servicesKept(key, lost, 3000, []);
    expect(kept.map((entry) => entry.at)).toEqual([2000]);
    expect(servicesKept(key, lost, 4000, [])).toBe(kept);
  });

  /** Losing one Service's pods cannot undo a sibling's recovery, or change when the sibling was last checked. */
  it("remembers the most recent verdict of each Service independently", () => {
    const key = "independent-services";
    const group = (names: string[], state: "down" | "up" | "unknown") => ({
      ...nothingPublished(state === "unknown").groups[0],
      names,
      ...(state === "up" && { ready: 1, stop: undefined }),
    });
    const read = (at: number, ...groups: ServiceHealthGroup[]) => {
      const answered = [
        { namespace: "shop", groups, networks: [], unread: [refusedInShop] },
      ];
      const kept = servicesKept(key, answered, at, []);
      return attention({ services: { answered, kept, unread: [] } })
        .items.map((item) => [item.name, item.lastKnown?.at])
        .sort();
    };
    read(1000, group(["a", "b", "c", "gone"], "down"));
    read(
      2000,
      group(["a"], "unknown"),
      group(["b"], "up"),
      group(["c"], "down")
    );
    expect(read(3000, group(["a", "b", "c", "gone"], "unknown"))).toEqual([
      ["a", 1000],
      ["c", 2000],
    ]);
    expect(read(4000, group(["a", "b", "c"], "up"))).toEqual([]);
    expect(read(5000, group(["a", "b", "c"], "unknown"))).toEqual([]);
  });

  /**
   * A crash-looping pod's row said "not rechecked" with no time when a
   * Service's answer named its pods refused. Fails if a row marked by a lost
   * reach of its kind is not stale, or not dated by the answer it came from.
   */
  it("dates a row its kind's lost reach marks by the answer it came from", () => {
    const crashing: ClusterProblem = {
      severity: "critical",
      kind: "Pod",
      name: "api-1",
      namespace: "shop",
      reason: "CrashLoopBackOff",
      detail: null,
      since: null,
      restarts: 3,
      foldedPods: null,
      replaced: false,
    };
    const listed = attention({
      overview: overview({ problems: [crashing] }),
      overviewAt: 5000,
      services: {
        answered: [{ ...nothingPublished(true), unread: [refusedInShop] }],
        unread: [],
        at: 6000,
      },
    });
    expect(listed.items.find((item) => item.kind === "Pod")).toMatchObject({
      tone: "err",
      stale: true,
      lastKnown: { at: 5000, refused: true },
    });
  });

  /**
   * For fifteen seconds after a pods 403 lifted, Not checked said "Pods list
   * is forbidden" and pod rows "not rechecked" under a Pods tile that had
   * answered. Fails if a Services answer older than the overview that read
   * the pods again still draws them unread, or if a newer one that still
   * names them refused stops doing so.
   */
  it("asks the Services again rather than draw pods unread that the overview read again since", () => {
    const key = "pods-read-again";
    problemsKept(key, overview({ unread: LOST_PODS }), 1000);
    problemsKept(key, overview(), 3000);
    const heldBack = { ...nothingPublished(true), unread: [refusedInShop] };
    const at = (servicesAt: number) =>
      attention({
        overview: overview(),
        overviewAt: 3000,
        regained: regainedUnder(key),
        services: { answered: [heldBack], unread: [], at: servicesAt },
      });

    const asking = at(2000);
    expect(asking.checks.find((each) => each.kind === "Pod")?.state).toBe(
      "read"
    );
    expect(asking.checks.find((each) => each.kind === "Service")?.state).toBe(
      "reading"
    );
    expect(asking.complete).toBe(false);

    const still = at(4000);
    expect(still.checks.find((each) => each.kind === "Pod")?.state).toBe(
      "unread"
    );
  });

  /** An Ingress whose class nothing serves, read by the Ingresses list's own reader. */
  it("lists an Ingress no controller serves", () => {
    const backing: NamespaceBacking = new Map([
      ["api", services([["api"], 2]).answered[0].groups[0]],
    ]);
    const listed = attention({
      ingresses: {
        data: { rows: [ingress("storefront", "api")], unread: [] },
        error: null,
      },
      ingressHealth: (row) =>
        ingressHealthOf({
          ingress: row,
          binding: {
            known: true,
            value: {
              requested: "nginx",
              resolved: null,
              controller: null,
              viaDefault: false,
              available: [],
            },
          },
          backing: { known: true, value: backing },
          certificates: new Map(),
        }),
    });

    expect(listed.items).toHaveLength(1);
    expect(listed.items[0]).toMatchObject({
      kind: "Ingress",
      name: "storefront",
      tone: "err",
      reason: "no controller",
    });
    expect(listed.complete).toBe(true);
  });

  /**
   * Dana's `cart`: an HPA that cannot read its metrics scales nothing and
   * looks healthy everywhere but its workload's page. Listed by the
   * condition the cluster wrote, opening the workload it scales; one
   * standing by at zero is a setting, not a fault.
   */
  it("lists an autoscaler its own conditions say is not scaling, opening what it scales", () => {
    const listed = attention({
      autoscalers: {
        data: {
          rows: [
            autoscaler("cart", {
              type: "ScalingActive",
              status: "False",
              reason: "FailedGetResourceMetric",
            }),
            autoscaler("idle", {
              type: "ScalingActive",
              status: "False",
              reason: "ScalingDisabled",
            }),
          ],
          unread: [],
        },
        error: null,
      },
    });

    expect(listed.items).toHaveLength(1);
    expect(listed.items[0]).toMatchObject({
      kind: "HorizontalPodAutoscaler",
      name: "cart",
      tone: "warn",
      reason: "FailedGetResourceMetric",
      detail: { says: "said", text: "unable to get metrics for resource cpu" },
      opens: { kind: "Deployment", name: "cart", namespace: "shop" },
    });
  });

  /** A claim provisioning for a few seconds is not news; one stuck past the grace is. */
  it("lists a claim Pending past the grace and not one just made", () => {
    const listed = attention({
      claims: {
        data: {
          rows: [
            claim("data-orders-db-0", "Pending", 10 * 60_000),
            claim("fresh", "Pending", 5_000),
            claim("bound", "Bound", 10 * 60_000),
          ],
          unread: [],
        },
        error: null,
      },
    });

    expect(listed.items.map((item) => item.name)).toEqual(["data-orders-db-0"]);
    expect(listed.items[0]).toMatchObject({ tone: "warn", reason: "Pending" });
  });

  /**
   * A claim whose class binds on first consumer is Pending by design, and
   * was listed as a problem. Fails if it is listed, if a claim naming a
   * class that does not exist is not said to, or if unread classes read as
   * either.
   */
  it("passes over a claim that waits for its pod and names a missing class", () => {
    const cls = (name: string, mode: string, isDefault = false) => ({
      name,
      uid: name,
      provisioner: "rancher.io/local-path",
      reclaimPolicy: "Delete",
      volumeBindingMode: mode,
      allowVolumeExpansion: false,
      isDefault,
      parameters: {},
      labels: {},
      annotations: {},
      createdAt: null,
    });
    const rows = [
      { ...claim("waits", "Pending", 10 * 60_000), storageClass: "local-path" },
      { ...claim("orphan", "Pending", 10 * 60_000), storageClass: "fast-ssd" },
    ];
    const claims = { data: { rows, unread: [] }, error: null };
    const read = attention({
      claims,
      claimReads: {
        classes: [cls("local-path", "WaitForFirstConsumer", true)],
        volumes: [],
      },
    });
    expect(read.items.map((item) => item.name)).toEqual(["orphan"]);
    expect(read.items[0]).toMatchObject({
      tone: "err",
      detail: {
        says: "ours",
        text: "StorageClass fast-ssd does not exist, so nothing will provision a volume for it.",
      },
    });
    const unread = attention({ claims });
    expect(unread.items.map((item) => item.name)).toEqual(["waits", "orphan"]);
    expect(unread.items[0].detail).toMatchObject({
      text: expect.stringContaining("could not be read"),
    });
  });

  /** Inside one tier the worst row leads whichever reader found it, and the backend's cut still counts. */
  it("ranks errors before warnings and counts what the backend cut", () => {
    const warning: ClusterProblem = {
      severity: "warning",
      kind: "Pod",
      name: "flappy",
      namespace: "shop",
      reason: "Restarting",
      detail: null,
      since: null,
      restarts: 7,
      foldedPods: null,
      replaced: false,
    };
    const listed = attention({
      overview: overview({ problems: [warning], problemsTruncated: 3 }),
      services: services([["web"], 0]),
    });

    expect(listed.items.map((item) => item.name)).toEqual(["web", "flappy"]);
    expect(listed.total).toBe(5);
    expect(listed.worst).toBe("err");
  });

  /**
   * What began today now ranks above a failure that has stood for days, so
   * the first row is no longer the worst. Fails if the panel's dot, the
   * sidebar's tone or a namespace's verdict is read off the first row again
   * and turns a cluster with a red row amber.
   */
  it("calls a list with a days-old error in it red, though a newer warning leads", () => {
    const row = (
      severity: ClusterProblem["severity"],
      name: string,
      since: string
    ): ClusterProblem => ({
      severity,
      kind: "Pod",
      name,
      namespace: "shop",
      reason: severity === "critical" ? "Failed" : "Unhealthy",
      detail: null,
      since,
      restarts: null,
      foldedPods: null,
      replaced: false,
    });
    const listed = attention({
      overview: overview({
        problems: [
          row("critical", "old", "2026-09-01T00:00:00Z"),
          row("warning", "new", "2026-10-05T11:59:00Z"),
        ],
      }),
    });

    expect(listed.items.map((item) => item.name)).toEqual(["new", "old"]);
    expect(listed.worst).toBe("err");
    expect(namespaceAttention(listed, "shop").worst).toBe("err");
  });

  /**
   * The ranking both halves apply, held to one corpus: this side re-ranks
   * the backend's rows with its own beside them. Fails if this side's order
   * or its long-standing line drifts from the file the Rust side reads.
   */
  it("ranks as the shared corpus says", () => {
    expect(LONG_STANDING_HOURS).toBe(rankCorpus.longStandingHours);
    const now = Date.parse(rankCorpus.now);
    for (const { name, rows, order } of rankCorpus.cases) {
      const items = rows.map((row): AttentionItem => ({
        key: row.id,
        tone: row.severity === "warning" ? "warn" : "err",
        kind: row.kind,
        name: row.id,
        namespace: null,
        reason: row.reason,
        detail: null,
        since: row.since,
        restarts: null,
        foldedPods: null,
        replaced: row.replaced ?? false,
        opens: { kind: row.kind, name: row.id, namespace: null },
      }));
      expect(
        ranked(items, now).map((item) => item.name),
        name
      ).toEqual(order);
    }
  });

  /**
   * A spot node went NotReady and its pods were
   * terminated for its shutdown, while Needs attention led with a Service's
   * "no endpoints" and a Job failure 38 days old, and the node sat at row 17.
   * Fails if the node does not lead, if a pod it took down is not drawn
   * under it (its own workload's row included), or if the days-old failure
   * is not last.
   */
  it("leads with a node that went down and draws the pods it took down under it", () => {
    const at = (minutesAgo: number) =>
      new Date(NOW - minutesAgo * 60_000).toISOString();
    const row = (over: Partial<ClusterProblem>): ClusterProblem => ({
      severity: "critical",
      kind: "Pod",
      name: "",
      namespace: "shop",
      reason: "Terminated",
      detail: null,
      since: at(1),
      restarts: null,
      foldedPods: null,
      replaced: false,
      ...over,
    });
    const api = { kind: "Deployment", name: "api" };
    const lines = attentionLines(
      attention({
        overview: overview({
          problems: [
            row({
              kind: "Job",
              name: "parser-29857320",
              reason: "BackoffLimitExceeded",
              since: at(38 * 24 * 60),
            }),
            row({ name: "api-1", workload: api, node: "spot-1" }),
            row({ kind: "Deployment", name: "api", reason: "Unavailable" }),
            row({ name: "api-2", workload: api, node: "spot-1", since: at(2) }),
            row({
              kind: "Node",
              name: "spot-1",
              namespace: null,
              reason: "NotReady",
              since: at(5),
            }),
            row({
              name: "nats-box-1",
              namespace: "nats",
              node: "spot-1",
              replaced: true,
            }),
            row({ name: "web-1", node: "spot-2", reason: "CrashLoopBackOff" }),
          ],
        }),
        services: services([["web"], 0]),
      }).items
    );

    expect(
      lines.map((line) =>
        line.at === "item" ? [line.item.name, line.under] : line.at
      )
    ).toEqual([
      ["spot-1", null],
      ["api-1", "node"],
      ["api-2", "node"],
      ["nats-box-1", "node"],
      ["api", null],
      ["web-1", null],
      ["web", null],
      ["parser-29857320", null],
    ]);
  });

  /**
   * Live, 25 pods its ReplicaSet had replaced three days earlier sat above the
   * pods crash-looping now, oldest first. Fails if a replaced row ranks above
   * what is down now in its tone, or is worded as a failed Job's runs.
   */
  it("ranks pods already replaced after what is down now, and words them so", () => {
    const row = (
      name: string,
      since: string,
      replaced: boolean
    ): ClusterProblem => ({
      severity: "critical",
      kind: replaced ? "Deployment" : "Pod",
      name,
      namespace: "shop",
      reason: replaced ? "Evicted" : "CrashLoopBackOff",
      detail: null,
      since,
      restarts: null,
      foldedPods: replaced ? 25 : null,
      replaced,
    });
    const listed = attention({
      overview: overview({
        problems: [
          row("recommendations", "2026-10-02T10:00:00Z", true),
          row("checkout-1", "2026-10-05T11:00:00Z", false),
        ],
      }),
    });

    expect(listed.items.map((item) => item.name)).toEqual([
      "checkout-1",
      "recommendations",
    ]);
    expect(foldedWords(listed.items[1], t)).toBe(
      "25 pods already replaced, the newest"
    );
  });

  /**
   * Live, missing-image's Deployment said "2 of 2 pods: image does not exist"
   * and each of its pods said it again on a row of its own, nowhere near it.
   * Fails if a workload's pods leave its row, if the group is not drawn where
   * the first of it ranked, if a pod whose workload has no row is pulled out
   * of rank, or if a pod with a cause of its own is marked as telling the
   * workload's.
   */
  it("draws a workload's pods under its row, marking the ones its row already tells", () => {
    const pulled: PodCause = {
      says: "blocked",
      container: "app",
      reason: "ImagePullBackOff",
      said: null,
      image: "registry.example.test/app:9.9",
      pull: null,
      secrets: [],
    };
    const exits: PodCause = {
      says: "exits",
      container: "app",
      restarts: 4,
      run: null,
      until: null,
      later: null,
    };
    const row = (
      kind: string,
      name: string,
      since: string,
      over: Partial<ClusterProblem> = {}
    ): ClusterProblem => ({
      severity: "critical",
      kind,
      name,
      namespace: "shop",
      reason: kind === "Pod" ? "ImagePullBackOff" : "ProgressDeadlineExceeded",
      detail: null,
      since,
      restarts: null,
      foldedPods: null,
      replaced: false,
      ...over,
    });
    const app = { kind: "Deployment", name: "app" };
    const lines = attentionLines(
      attention({
        overview: overview({
          problems: [
            row("Deployment", "app", "2026-10-05T11:00:00Z", {
              detail: {
                says: "podsCause",
                cause: pulled,
                pods: 1,
                of: 2,
                said: null,
              },
            }),
            row("Pod", "app-1", "2026-10-05T09:00:00Z", {
              workload: app,
              detail: { says: "cause", cause: pulled, by: null },
            }),
            row("Pod", "lonely", "2026-10-05T10:00:00Z", {
              workload: { kind: "Deployment", name: "quiet" },
            }),
            row("Pod", "app-2", "2026-10-05T11:30:00Z", {
              workload: app,
              detail: { says: "cause", cause: exits, by: null },
            }),
          ],
        }),
      }).items
    );

    expect(
      lines.map((line) =>
        line.at === "item"
          ? [
              line.item.name,
              line.under,
              line.under === "workload" && line.sameCause,
            ]
          : line.at
      )
    ).toEqual([
      ["app", null, false],
      ["app-2", "workload", false],
      ["app-1", "workload", true],
      ["lonely", null, false],
    ]);
  });

  /**
   * Marco's ledger: Unavailable by its controller, its pods refused. Fails if
   * the verdict nobody could confirm is counted, ranked or charged to its
   * namespace, or is dropped instead of carried to Not checked.
   */
  it("carries a verdict its pods could not confirm apart from the count", () => {
    const ledger: ClusterProblem = {
      severity: "critical",
      kind: "Deployment",
      name: "ledger",
      namespace: "team-blind",
      reason: "Unavailable",
      detail: null,
      since: "2026-10-05T02:00:00Z",
      restarts: null,
      foldedPods: null,
      replaced: false,
    };
    const listed = attention({
      overview: overview({ unconfirmed: [ledger] }),
    });

    expect(listed.items).toEqual([]);
    expect(listed.total).toBe(0);
    expect(listed.worst).toBeNull();
    expect(listed.byNamespace.get("team-blind") ?? 0).toBe(0);
    expect(listed.unconfirmed).toMatchObject([
      { kind: "Deployment", name: "ledger", reason: "Unavailable" },
    ]);
  });
});

describe("what Needs attention could not look at", () => {
  /**
   * The thesis, for the list: a kind refused or still reading is named, and
   * the answer is not complete. Fails if any of these branches reads as read,
   * which is what puts "nothing needs attention" on a screen that never looked.
   */
  it("names each kind refused, failed or still reading, and is then not complete", () => {
    const listed = attention({
      overview: overview({
        unread: [
          {
            kind: "StatefulSet",
            namespace: "staging",
            code: "PERMISSION_DENIED",
            message: "statefulsets.apps is forbidden",
          },
        ],
      }),
      services: { answered: [], unread: "reading" },
      autoscalers: { data: undefined, error: new Error("connection refused") },
      claims: {
        data: {
          rows: [],
          unread: [
            {
              namespace: "prod",
              code: "PERMISSION_DENIED",
              message: "forbidden",
            },
          ],
        },
        error: null,
      },
    });

    const state = Object.fromEntries(
      listed.checks.map((check) => [check.kind, check.state])
    );
    expect(state).toEqual({
      Pod: "read",
      Deployment: "read",
      StatefulSet: "unread",
      DaemonSet: "read",
      Job: "read",
      Node: "read",
      Service: "reading",
      Ingress: "read",
      HorizontalPodAutoscaler: "unread",
      PersistentVolumeClaim: "unread",
    });
    expect(listed.complete).toBe(false);
    const hpa = listed.checks.find(
      (check) => check.kind === "HorizontalPodAutoscaler"
    );
    expect(hpa?.unread[0].message).toContain("connection refused");
  });

  /** A list not answered yet is still reading, never an empty one. */
  it("reads a list with no answer and no error as still reading", () => {
    const listed = attention({ ingresses: { data: undefined, error: null } });
    expect(listed.checks.find((check) => check.kind === "Ingress")?.state).toBe(
      "reading"
    );
    expect(listed.complete).toBe(false);
  });

  /**
   * A list whose latest look failed is not checked, though the answer before
   * the failure is still held. Fails if the old answer is taken for a
   * current one, which kept a lost cluster's count "all checked".
   */
  it("reads a list whose latest look failed as not checked", () => {
    const listed = attention({
      claims: {
        data: { rows: [], unread: [] },
        error: new Error("connection refused"),
      },
    });
    const claims = listed.checks.find(
      (check) => check.kind === "PersistentVolumeClaim"
    );
    expect(claims?.state).toBe("unread");
    expect(claims?.unread[0].message).toContain("connection refused");
    expect(listed.complete).toBe(false);
  });

  /**
   * Marco, scoped to team-blind alone: an Ingress list the cluster refused in
   * that namespace said "list is forbidden across the cluster". Fails if a
   * whole refusal of a one-namespace read is placed across the cluster, or a
   * cluster-wide read's refusal stops saying so, or a few namespaces are
   * counted where they could be named.
   */
  it("places a whole refusal in the namespaces the list was asked in", () => {
    const refusal = Object.assign(new Error("ingresses is forbidden"), {
      code: "PERMISSION_DENIED",
    });
    const said = (scope: readonly string[] | null) =>
      checkSaid(
        attention({
          scope,
          ingresses: { data: undefined, error: refusal },
        }).checks.find((check) => check.kind === "Ingress")!,
        t
      );
    expect(said(["team-blind"])).toContain("in team-blind");
    expect(said(["team-blind", "team-checkout"])).toContain(
      "in team-blind and team-checkout"
    );
    expect(said(["a", "b", "c", "d"])).toContain("in 4 namespaces");
    expect(said(null)).toContain("across the cluster");
  });

  /**
   * The shell reads these once a minute. An answer older than that is not
   * a reading of now, and the count must not say every kind was checked.
   * Fails if the overdue branch of either the lists or the Services is
   * dropped.
   */
  it("reads an answer older than its rate as still reading", () => {
    const listed = attention({
      autoscalers: { ...NONE, overdue: true },
      services: { answered: [], unread: [], overdue: true },
    });
    const state = Object.fromEntries(
      listed.checks.map((check) => [check.kind, check.state])
    );
    expect(state.HorizontalPodAutoscaler).toBe("reading");
    expect(state.Service).toBe("reading");
    expect(listed.complete).toBe(false);
  });

  /**
   * With the NetworkPolicies refused, a Service one of them shuts is never
   * raised, and the count read as complete. Fails if the Service check
   * counts as read in a namespace whose serving Services were not checked
   * for a shut door, or stops counting as read where the door was.
   */
  it("is not complete where a serving Service's NetworkPolicies went unread", () => {
    const read = services([["web"], 2]);
    const group = read.answered[0].groups[0];
    const unchecked = attention({
      services: {
        unread: [],
        answered: [
          {
            ...read.answered[0],
            groups: [
              {
                ...group,
                door: {
                  state: "unread",
                  reason: "timed out",
                  code: "TIMEOUT_ERROR",
                },
              },
            ],
          },
        ],
      },
    });
    expect(unchecked.items).toEqual([]);
    expect(unchecked.complete).toBe(false);
    expect(unchecked.checks.find((check) => check.kind === "Service")).toEqual({
      kind: "Service",
      state: "unread",
      unread: [
        { namespace: "net", code: "TIMEOUT_ERROR", message: "timed out" },
      ],
    });
    expect(attention({ services: read }).complete).toBe(true);
  });

  /**
   * Under a Role with no `networkpolicies` and no `ingressclasses` the
   * Services and Ingresses rows of Not checked drew a triangle and "could
   * not be read" beside kinds under a lock. Fails if a refused input of a
   * Service's or an Ingress's verdict is filed as a failed read, if a failed
   * one is filed as refused, or if the row says its own list was forbidden.
   */
  it("files a verdict whose input was refused as refused, naming what was", () => {
    const read = services([["web"], 2]);
    const group = read.answered[0].groups[0];
    const refusal = (resource: string) =>
      `${resource} is forbidden: User "dev" cannot list resource "${resource}" in API group "networking.k8s.io"`;
    const checksWith = (code: string) => {
      const backing: NamespaceBacking = new Map([["web", group]]);
      return attention({
        services: {
          unread: [],
          answered: [
            {
              ...read.answered[0],
              groups: [
                {
                  ...group,
                  door: {
                    state: "unread",
                    reason: refusal("networkpolicies"),
                    code,
                  },
                },
              ],
            },
          ],
        },
        ingresses: {
          data: { rows: [ingress("shop", "web")], unread: [] },
          error: null,
        },
        ingressHealth: (row) =>
          ingressHealthOf({
            ingress: row,
            binding: {
              known: false,
              why: refusal("ingressclasses"),
              code,
            },
            backing: { known: true, value: backing },
            certificates: new Map(),
          }),
      }).checks.filter(
        (check) => check.kind === "Service" || check.kind === "Ingress"
      );
    };
    const refused = checksWith("PERMISSION_DENIED");
    expect(refused.map(checkRefused)).toEqual([true, true]);
    expect(refused.map((check) => checkSaid(check, t))).toEqual([
      "list networkpolicies is forbidden in net",
      "list ingressclasses is forbidden in net",
    ]);
    const failed = checksWith("KUBE_API_ERROR");
    expect(failed.map(checkRefused)).toEqual([false, false]);
    expect(failed.map((check) => checkSaid(check, t))).toEqual([
      "could not be read in net",
      "could not be read in net",
    ]);
  });

  /**
   * NetworkPolicies that alone admit nobody, beside another engine's
   * policies that may, are no item: the count then read as complete and
   * said nothing of a door nobody settled. Fails if such a Service is
   * raised as shut, or leaves the Service check read.
   */
  it("is not complete where another engine's policies may admit what the NetworkPolicies shut", () => {
    const read = services([["web"], 2]);
    const group = read.answered[0].groups[0];
    const door = {
      state: "overlaid" as const,
      alone: { isolating: ["deny-all"], unsettled: [], ports: [] },
      kinds: ["CiliumNetworkPolicy"],
      shut: true,
    };
    const overlaid = attention({
      services: {
        unread: [],
        answered: [{ ...read.answered[0], groups: [{ ...group, door }] }],
      },
    });
    expect(overlaid.items).toEqual([]);
    expect(overlaid.complete).toBe(false);
    const check = overlaid.checks.find((check) => check.kind === "Service");
    expect(check).toMatchObject({
      state: "unread",
      unread: [{ namespace: "net", code: "" }],
    });
    expect(check?.unread[0].message).toContain("CiliumNetworkPolicy");
  });

  /**
   * Lena's Job, its pods refused by a quota, is told from one still waiting
   * only by a Warning event. With the events read short of their end the
   * overview counted it Pending and Needs attention said all was checked.
   * Fails if events left unread leave the answer complete, for the scope or
   * for a namespace of it, are worded as a failed read, or are named where
   * they were read whole.
   */
  it("is not complete where the warning events were not read to their end", () => {
    const listed = attention({
      overview: overview({
        warningsShort: [{ why: "capped", namespace: null }],
      }),
    });
    expect(listed.complete).toBe(false);
    expect(namespaceAttention(listed, "prod").complete).toBe(false);
    const events = listed.checks.find((check) => check.kind === "Event");
    expect(events && checkSaid(events, t)).toBe("not read in full");

    expect(attention().checks.map((check) => check.kind)).not.toContain(
      "Event"
    );
  });

  /**
   * The wire said only that the events were not all read, so a token denied
   * the list, a read that failed and a list cut at its cap were one sentence,
   * and every namespace of the scope was doubted for one. Fails if a refusal
   * is not said as one where it was, if a cut list is folded into it, or if a
   * namespace whose events were read whole is called incomplete.
   */
  it("says why the warning events were not read, and only where", () => {
    const listed = attention({
      overview: overview({
        warningsShort: [
          {
            why: "failed",
            namespace: "staging",
            code: "PERMISSION_DENIED",
            message:
              'events is forbidden: User "lena" cannot list resource "events" in API group "" in the namespace "staging"',
          },
          { why: "capped", namespace: "prod" },
        ],
      }),
    });
    const events = listed.checks.filter((check) => check.kind === "Event");
    expect(events.map((check) => checkSaid(check, t))).toEqual([
      "list is forbidden in staging",
      "not read in full in prod",
    ]);
    expect(events.map(checkRefused)).toEqual([true, false]);
    expect(new Set(events.map(checkKey)).size).toBe(2);
    expect(listed.complete).toBe(false);
    expect(namespaceAttention(listed, "staging").complete).toBe(false);
    expect(namespaceAttention(listed, "prod").complete).toBe(false);
    expect(namespaceAttention(listed, "dev").complete).toBe(true);

    const failed = eventsChecks([
      {
        why: "failed",
        namespace: "prod",
        code: "KUBE_API_ERROR",
        message: "etcdserver: request timed out",
      },
    ]);
    expect(failed.map((check) => checkSaid(check, t))).toEqual([
      "could not be read in prod",
    ]);
  });

  /** Every kind read and nothing flagged is the one complete, empty answer. */
  it("is complete only when every kind answered", () => {
    const listed = attention();
    expect(listed.items).toEqual([]);
    expect(listed.complete).toBe(true);
    expect(listed.worst).toBeNull();
  });
});

describe("what Needs attention lists of Gateway API", () => {
  const refused = gatewayApi({
    installed: { data: true, error: null },
    pulse: [
      {
        gateway: "bad-gw",
        namespace: "traefik",
        say: "is not programmed by its controller: ListenersNotValid",
        reason: "ListenersNotValid",
        why: "ListenersNotValid: All Listeners must be valid. Listener odd: PortUnavailable.",
      },
    ],
    board: {
      verdictsKnown: true,
      notServing: [
        routeRow({
          serving: false,
          stop: {
            at: "gateway",
            short: "ListenersNotValid",
            say: "Gateway bad-gw is not programmed",
          },
        }),
      ],
      unknown: [],
      serving: [routeRow({ name: "cart-good" })],
      mesh: [],
      pulse: [],
    },
  });

  /**
   * bad-gw's controller refused it and the rail went red, while the Overview
   * and the status bar said "0 problems in traefik". Fails if a refused
   * Gateway or a route it stops is left out of the count, or counted in a
   * namespace other than its own.
   */
  it("lists a Gateway its controller refused and the route it stops, each in its own namespace", () => {
    const found = attention({ gatewayApi: refused });

    expect(
      found.items.map((item) => [item.kind, item.name, item.reason])
    ).toEqual([
      ["Gateway", "bad-gw", "ListenersNotValid"],
      ["HTTPRoute", "cart-bad", "stops at gateway"],
    ]);
    expect(found.items[0]).toMatchObject({
      tone: "err",
      detail: {
        says: "ours",
        text: expect.stringMatching(/^ListenersNotValid: All Listeners/),
      },
    });
    expect(found.items[1].detail).toEqual({
      says: "ours",
      text: "Gateway bad-gw is not programmed.",
    });
    expect(found.byNamespace.get("traefik")).toBe(1);
    expect(found.byNamespace.get("shop")).toBe(1);
    expect(found.total).toBe(2);
    expect(found.complete).toBe(true);
  });

  /**
   * A token refused the Gateways read "0 problems" over routes nobody could
   * judge. Fails if a Gateway API read that did not answer leaves the count
   * whole, or a verdict still being read is called unread.
   */
  it("calls the count a floor where Gateway API could not be read", () => {
    const check = (input: GatewayApiInputs, kind: string) =>
      attention({ gatewayApi: input }).checks.find((c) => c.kind === kind);
    const installed = { data: true, error: null };

    expect(
      check(
        gatewayApi({
          installed,
          topology: { known: false, refused: true, error: null },
        }),
        "Gateway"
      )
    ).toMatchObject({
      state: "unread",
      unread: [{ namespace: null, code: "PERMISSION_DENIED" }],
    });
    expect(
      check(
        gatewayApi({
          installed,
          routes: {
            data: {
              unread: [],
              refused: [
                {
                  kind: "TCPRoute",
                  code: "PERMISSION_DENIED",
                  message: "tcproutes is forbidden",
                },
              ],
            },
            error: null,
            refused: false,
          },
        }),
        "TCPRoute"
      )
    ).toMatchObject({
      state: "unread",
      unread: [{ message: "tcproutes is forbidden" }],
    });
    const untold = {
      ...refused.board,
      notServing: [],
      unknown: [routeRow({ servingKnown: false })],
    };
    expect(
      check(gatewayApi({ installed, board: untold }), "HTTPRoute")
    ).toMatchObject({ state: "unread", unread: [{ namespace: "shop" }] });
    expect(
      check(
        gatewayApi({ installed, board: { ...untold, verdictsKnown: false } }),
        "HTTPRoute"
      )
    ).toMatchObject({ state: "reading", unread: [] });
    expect(
      attention({
        gatewayApi: gatewayApi({ installed: { data: undefined, error: null } }),
      }).complete
    ).toBe(false);
    expect(
      attention({ gatewayApi: gatewayApi() }).checks.map((c) => c.kind)
    ).not.toContain("Gateway");
  });

  const routesCheck = (over: Partial<GatewayApiInputs>) =>
    attention({
      gatewayApi: gatewayApi({
        installed: { data: true, error: null },
        ...over,
      }),
    }).checks.find((check) => check.kind === "HTTPRoute");

  /**
   * A route's verdict rests on its Gateways. Once those are refused, or fail
   * to read, no verdict is coming: the route is unread, in its namespace.
   * Fails if such a route is said to be still reading, which never ends.
   */
  it("calls a route unread, not still reading, once its Gateways could not be read", () => {
    const board = {
      ...refused.board,
      verdictsKnown: false,
      notServing: [],
      unknown: [routeRow({ servingKnown: false })],
    };
    for (const topology of [
      { known: false, refused: true, error: null },
      { known: false, refused: false, error: new Error("timed out") },
    ])
      expect(routesCheck({ topology, board })).toMatchObject({
        state: "unread",
        unread: [{ namespace: "shop" }],
      });
  });

  /**
   * "Read" over a route list nobody has answered is "nothing wrong" before
   * anyone looked. Fails if a route kind whose list has not answered yet, or
   * is older than its rate allows, is called read.
   */
  it("is still reading a route kind whose list has not answered, or is overdue", () => {
    const answered = { data: { unread: [], refused: [] }, error: null };
    expect(
      routesCheck({ routes: { data: undefined, error: null, refused: false } })
    ).toMatchObject({ state: "reading" });
    expect(
      routesCheck({ routes: { ...answered, refused: false, overdue: true } })
    ).toMatchObject({ state: "reading" });
    expect(
      routesCheck({ routes: { ...answered, refused: false } })
    ).toMatchObject({ state: "read" });
  });
});

describe("the word a row's reason is printed in", () => {
  const ru: T = (section, key, values) => translate("ru", section, key, values);

  /**
   * A Stalled Deployment's row read "Stalled" in a Russian panel, and an
   * Unavailable one "Unavailable". Every rollout verdict is the app's and
   * the reader's language; a pod's reason is the kubelet's and is matched
   * against kubectl, so it stays as written.
   */
  it("words a workload's verdict and leaves the cluster's own reasons alone", () => {
    expect(reasonWord({ kind: "Deployment", reason: "Stalled" }, ru)).toBe(
      "Застрял"
    );
    expect(reasonWord({ kind: "DaemonSet", reason: "Degraded" }, ru)).toBe(
      "Деградировал"
    );
    expect(reasonWord({ kind: "Deployment", reason: "Unavailable" }, ru)).toBe(
      "Недоступен"
    );
    expect(
      reasonWord({ kind: "Deployment", reason: "ProgressDeadlineExceeded" }, ru)
    ).toBe("ProgressDeadlineExceeded");
    expect(reasonWord({ kind: "Job", reason: "Retrying" }, ru)).toBe(
      "Повторяет попытку"
    );
    expect(reasonWord({ kind: "Pod", reason: "Degraded" }, ru)).toBe(
      "Degraded"
    );
    expect(reasonWord({ kind: "Pod", reason: "CrashLoopBackOff" }, ru)).toBe(
      "CrashLoopBackOff"
    );
  });

  /**
   * Sam's and Marco's rows said `CrashLoopBackOff` for pods kubectl showed
   * Running, a word the kubelet never wrote for them. Fails if the loop this
   * app reads off a pod's exits is printed in the kubelet's word, or left
   * untranslated.
   */
  it("words a crash loop the app read off the exits as its own", () => {
    expect(reasonWord({ kind: "Pod", reason: "CrashLooping" }, ru)).toBe(
      "В цикле падений"
    );
  });

  /**
   * Sam's Needs attention read "Restarting" in English beside Russian rows:
   * the Overview's word for exits after short runs is the app's, not the
   * kubelet's. Fails if it goes back to the raw code.
   */
  it("words restarts the app read off short runs as its own", () => {
    expect(reasonWord({ kind: "Pod", reason: "Restarting" }, ru)).toBe(
      "Перезапускается"
    );
  });
});

describe("which rows rest on a read that failed", () => {
  const failed = (kind: string, namespace: string | null) => ({
    kind,
    state: "unread" as const,
    unread: [{ namespace, code: "KUBE_API", message: "timed out" }],
  });
  const row = { kind: "Deployment", namespace: "shop" };

  /**
   * A row of a kind whose read failed is last known. Fails if a failed kind's
   * rows are treated as current.
   */
  it("calls a row stale when its kind was unread across the cluster", () => {
    expect(itemIsStale({ checks: [failed("Deployment", null)] }, row)).toBe(
      true
    );
  });

  /**
   * An unread namespace stales only its own rows. Fails if one namespace's
   * refusal spreads to the others.
   */
  it("calls a row stale only in the namespaces that were unread", () => {
    const checks = [failed("Deployment", "billing")];
    expect(itemIsStale({ checks }, row)).toBe(false);
    expect(itemIsStale({ checks }, { ...row, namespace: "billing" })).toBe(
      true
    );
  });

  /**
   * A read that was only cut short has not lost the rows it found. Fails if a
   * partial check stales them, or a kind that was read does.
   */
  it("leaves a partial read, and a kind that was read, as current", () => {
    expect(
      itemIsStale(
        { checks: [{ ...failed("Deployment", null), partial: true }] },
        row
      )
    ).toBe(false);
    expect(
      itemIsStale(
        { checks: [{ kind: "Deployment", state: "read", unread: [] }] },
        row
      )
    ).toBe(false);
  });
});

describe("a problem whose read went unread since it was told", () => {
  const probing: ClusterProblem = {
    severity: "warning",
    kind: "Pod",
    name: "node-5skbg",
    namespace: "chat",
    reason: "Unhealthy",
    detail: null,
    since: null,
    restarts: 1,
    foldedPods: null,
    replaced: false,
  };
  const told = overview({ problems: [probing] });
  const refused = overview({
    unread: [
      {
        kind: "Pod",
        namespace: null,
        code: "PERMISSION_DENIED",
        message: "pods is forbidden",
      },
    ],
  });
  const failedIn = (namespace: string) =>
    overview({
      unread: [{ kind: "Pod", namespace, code: "KUBE_API_ERROR", message: "" }],
    });

  /** The current overview cannot reconstruct a held problem when listing its kind is refused. */
  it("keeps the checked client's last problem and forgets a released name after a missed change", () => {
    const prod = "tenant\nprod\n*";
    const old = "released\n*";
    for (const key of [prod, old]) problemsKept(key, told, 1000);
    namesRebound({
      names: ["tenant\nprod", "dev"],
      checking: true,
      missed: true,
    });
    namesRebound({ names: ["dev"], checking: false });
    expect
      .soft(problemsKept(prod, refused, 2000))
      .toMatchObject([
        { name: "node-5skbg", lastKnown: { at: 1000, refused: true } },
      ]);
    expect(problemsKept(old, refused, 2000)).toEqual([]);
    namesRebound({ names: ["tenant\nprod"], checking: false });
    expect(problemsKept(prod, refused, 3000)).toEqual([]);
  });

  /**
   * With pods refused the pod's row turned green "Running" and its peek lost
   * the problem: the read was refused, the pod had not recovered. Fails if
   * the last told problem is dropped, is not marked stale, or loses when it
   * was told and that the read was refused.
   */
  it("keeps a pod's last told problem, stale, while its pods are refused", () => {
    const key = "keeps-while-refused";
    expect(problemsKept(key, told, 1000)).toEqual([]);
    const kept = problemsKept(key, refused, 2000);
    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatchObject({
      kind: "Pod",
      name: "node-5skbg",
      stale: true,
      lastKnown: { at: 1000, refused: true },
    });

    const listed = attention({ overview: refused, kept });
    expect(listed.items.map((item) => item.name)).toEqual(["node-5skbg"]);
    expect(listed.total).toBe(1);
    expect(listed.complete).toBe(false);
    expect(itemIsStale(listed, listed.items[0])).toBe(true);
    expect(listed.byNamespace.get("chat")).toBe(1);
  });

  /** Fails if a kept problem outlives the read that answers for its kind again. */
  it("lets it go once the pods are read again", () => {
    const key = "lets-go-once-read";
    problemsKept(key, told, 1000);
    expect(problemsKept(key, refused, 2000)).toHaveLength(1);
    expect(problemsKept(key, overview(), 3000)).toEqual([]);
    expect(problemsKept(key, refused, 4000)).toEqual([]);
  });

  /** Fails if a failure in another namespace keeps this one's problem, or a failure says it was refused. */
  it("keeps it only where its kind went unread, and says the read failed", () => {
    const key = "keeps-where-unread";
    problemsKept(key, told, 1000);
    expect(problemsKept(key, failedIn("web"), 2000)).toEqual([]);
    problemsKept(key, told, 3000);
    expect(problemsKept(key, failedIn("chat"), 4000)[0]?.lastKnown).toEqual({
      at: 3000,
      refused: false,
    });
  });

  /** Fails if a later answer telling the same problem again does not move when it was last known. */
  it("dates it by the last answer that told it", () => {
    const key = "dates-by-last-answer";
    problemsKept(key, told, 1000);
    problemsKept(key, told, 5000);
    expect(problemsKept(key, refused, 6000)[0]?.lastKnown?.at).toBe(5000);
  });

  /**
   * Under a Deployments 500 the Overview quoted the Deployment's status as
   * current while its tile said "not read". Fails if a problem the answer
   * still tells beside its unread kind is not kept, dated by the last answer
   * that read it, or is counted twice.
   */
  it("keeps a problem still told beside its unread kind, dated by the last read of it", () => {
    const key = "still-told-while-unread";
    problemsKept(key, told, 1000);
    const stillTold = overview({
      problems: [probing],
      unread: [
        { kind: "Pod", namespace: "chat", code: "KUBE_API_ERROR", message: "" },
      ],
    });
    const kept = problemsKept(key, stillTold, 2000);
    expect(kept).toHaveLength(1);
    expect(kept[0]?.lastKnown).toEqual({ at: 1000, refused: false });
    expect(problemsKept(key, { ...stillTold }, 3000)[0]?.lastKnown?.at).toBe(
      1000
    );

    const listed = attention({ overview: stillTold, kept });
    expect(listed.items).toHaveLength(1);
    expect(listed.items[0]?.stale).toBe(true);
    expect(listed.total).toBe(1);
    expect(listed.byNamespace.get("chat")).toBe(1);
  });

  /** Fails if a refusal invents a problem nobody ever saw. */
  it("keeps nothing where nothing was told", () => {
    expect(problemsKept("nothing-told", refused, 1000)).toEqual([]);
  });

  /** Another cluster behind the name: fails if its window inherits the old cluster's pod. */
  it("forgets what it kept when the kubeconfig puts another cluster behind the name", () => {
    const key = "forgets-on-rebind";
    problemsKept(key, told, 1000);
    namesRebound();
    expect(problemsKept(key, refused, 2000)).toEqual([]);
  });
});
