import { translate } from "@/i18n";
import type { T } from "@/i18n/useT";
import { describe, expect, it } from "vite-plus/test";
import { CRASH_LOOP_WINDOW_MS } from "@/lib/crash-loop";
import { useLocaleStore } from "@/stores/localeStore";
import type { RouteTls } from "@/lib/ingress-tls";

/** The English catalogue — what these expectations are written in. */
const t: T = (section, key, values) => translate("en", section, key, values);

import {
  chainBlindSpots,
  chainSilence,
  connectionCount,
  connectionGroups,
  dependentsOf,
  describeExistence,
  describeStop,
  describeUsages,
  onlyOptional,
  referencesUnread,
  rowExistence,
  hopTone,
  stopCause,
  stopUnder,
  trafficChains,
  unreadWhy,
  unservedIngresses,
  type ChainHopCertificate,
  type RoutedIngress,
} from "./connections";
import type { DoorAsk, DoorRead } from "./policy-door";
import { classStep } from "./route-trace";
import { stopMood } from "./stop-mood";
import type {
  ChainStop,
  ConditionInfo,
  GatewayClassInfo,
  PolicyDoor,
  NotServing,
  PublishedEndpoint,
  ServicePublished,
  ConnectionEdge,
  ListenerInfo,
  ObjectFacts,
  ObjectRef,
  PodCause,
  ResourceConnections,
  Rollout,
  TlsCertificate,
  UnexploredKind,
  Usage,
} from "@/generated/types";

const listener = (
  name: string,
  protocol: string,
  port: number,
  hostname: string | null = null
): ListenerInfo => ({
  name,
  port,
  protocol,
  hostname,
  tlsMode: null,
  certificateRefs: [],
  allowedNamespaces: "All",
  attachedRoutes: null,
  conditions: [],
  fromListenerSet: null,
});

const ref = (
  kind: string,
  name: string,
  facts: ObjectFacts | null = null,
  existence: ObjectRef["existence"] = "present"
): ObjectRef => ({
  kind,
  name,
  namespace: "k8s-gui-test",
  existence,
  facts,
});

const pod = (name: string, ready: boolean): ObjectRef =>
  ref("Pod", name, {
    kind: "pod",
    phase: "Running",
    display: ready ? "Running" : "NotReady",
    ready,
    loopingUntil: null,
    exitUnreported: false,
  });

const service = (name: string, selector: string | null): ObjectRef =>
  ref("Service", name, {
    kind: "service",
    type: "ClusterIP",
    clusterIp: "10.43.0.9",
    externalName: null,
    selector,
    ports: [
      {
        name: null,
        port: 80,
        targetPort: "8080",
        nodePort: null,
        protocol: "TCP",
      },
    ],
  });

const connections = (
  subject: ObjectRef,
  edges: ConnectionEdge[],
  stops: ChainStop[] = [],
  notLookedAt: ResourceConnections["notLookedAt"] = [],
  published: ServicePublished[] = []
): ResourceConnections => ({
  subject,
  edges,
  stops,
  published,
  notLookedAt,
});

/** What a Service publishes, as its slices state it. */
const publishes = (
  name: string,
  counts: Partial<
    Pick<ServicePublished, "ready" | "draining" | "notReady" | "unrouted">
  >,
  extra: Partial<ServicePublished> = {}
): ServicePublished => ({
  service: {
    kind: "Service",
    name,
    namespace: "k8s-gui-test",
    existence: "present",
    facts: null,
  },
  source: "slices",
  slices: 1,
  ready: 0,
  draining: 0,
  notReady: 0,
  unrouted: 0,
  unroutedReady: 0,
  ports: [],
  endpoints: [],
  whole: true,
  unpublished: [],
  stop: null,
  ...counts,
  ...extra,
});

const endpointOf = (pod: string, state: Partial<PublishedEndpoint> = {}) => ({
  address: "10.42.1.51",
  target: {
    kind: "Pod",
    name: pod,
    namespace: "k8s-gui-test",
    existence: "present" as const,
    facts: null,
  },
  ready: true,
  serving: true,
  terminating: false,
  nodeName: "server-0",
  zone: null,
  hintZones: [],
  ports: [8080],
  ...state,
});

describe("the traffic chain", () => {
  describe("to a pod in a slice that carries no port", () => {
    const svc = service("mixed-port-demo", "app=mixed-port-demo");
    const bad = pod("mixed-port-bad-58vt7", true);
    const offPort = (subject: ObjectRef, unpublished: boolean) =>
      trafficChains(
        connections(
          subject,
          [
            {
              from: svc,
              to: subject,
              relation: { verb: "selects", selector: "app=mixed-port-demo" },
            },
          ],
          [],
          [],
          [
            publishes(
              "mixed-port-demo",
              { ready: 1, unrouted: 1 },
              {
                endpoints: [endpointOf("mixed-port-ok-d6zqb")],
                whole: false,
                unpublished: unpublished
                  ? [{ pod: bad, unnamedPorts: [], inSlice: true }]
                  : [],
              }
            ),
          ]
        ),
        t
      )[0];

    /**
     * mixed-port-bad's page drew "mixed-port-demo :80 → this Pod" for a
     * pod whose slice carries no port, so nothing is sent to it. Fails if
     * the path reaches a pod the Service publishes nothing for, or stops
     * one it does.
     */
    it("stops at the pod the Service sends nothing", () => {
      const path = offPort(bad, true);
      const stop = path.hops.at(-1);
      expect(stop).toMatchObject({
        at: "stop",
        title: "mixed-port-demo sends this pod no traffic",
        mood: "fault",
      });
      expect(stop?.at === "stop" && stop.note).toContain(
        "in a slice that carries no port"
      );
      expect(path.broken).toBe(true);
      expect(offPort(pod("mixed-port-ok-d6zqb", true), false).broken).toBe(
        false
      );
    });

    /**
     * The Service's own chain named the pod taking traffic and nothing
     * about the one beside it taking none. Fails if the hop stops naming
     * the pod in a portless slice, or keeps calling the Service fine.
     */
    it("names the pod beside the one taking traffic on the Service's own chain", () => {
      const hop = offPort(svc, true).hops.find((h) => h.at === "published");
      expect(hop).toMatchObject({ tone: "warn" });
      expect(hop?.at === "published" && hop.summary).toContain(
        "mixed-port-bad-58vt7 takes no traffic: in a slice that carries no port"
      );
    });
  });

  it("draws a Service in front of a workload as a hop, and the pods behind it", () => {
    /** The whole point of the view: a Deployment cannot say today whether
     *  anything fronts it. If the Service edge stops becoming a hop, the
     *  Overview goes back to showing an unreachable workload as fine. */
    const deployment = ref("Deployment", "log-demo");
    const svc = service("log-demo", "app=log-demo");
    const path = trafficChains(
      connections(
        deployment,
        [
          {
            from: svc,
            to: deployment,
            relation: { verb: "selects", selector: "app=log-demo" },
          },
          ...["log-demo-a", "log-demo-b"].map((name) => ({
            from: deployment,
            to: pod(name, true),
            relation: { verb: "selects" as const, selector: "app=log-demo" },
          })),
        ],
        [],
        [],
        [
          publishes(
            "log-demo",
            { ready: 2 },
            { endpoints: [endpointOf("log-demo-a"), endpointOf("log-demo-b")] }
          ),
        ]
      ),
      t
    )[0];

    expect(path.hops.map((hop) => hop.at)).toEqual([
      "object",
      "object",
      "published",
    ]);
    expect(path.broken).toBe(false);
    const svcHop = path.hops[0];
    if (svcHop.at !== "object") throw new Error("expected the Service hop");
    expect(svcHop.detail).toBe(":80 → 8080");
    expect(svcHop.via).toContain("selects app=log-demo");
    const last = path.hops[2];
    if (last.at !== "published") throw new Error("expected the published hop");
    expect(last.summary).toBe("and 1 more · across the Service: 2 published");
  });

  describe("under a workload, its own pods and the Service's counts", () => {
    const deployment = ref("Deployment", "big-pull");
    const svc = service("big-pull", "app=big-pull");
    const fronts = {
      from: svc,
      to: deployment,
      relation: { verb: "selects" as const, selector: "app=big-pull" },
    };
    const owns = (name: string) => ({
      from: deployment,
      to: pod(name, true),
      relation: { verb: "selects" as const, selector: "app=big-pull" },
    });
    const draining = endpointOf("big-pull-67577558d6-4hdt2", {
      ready: false,
      terminating: true,
    });
    const hopOf = (
      edges: ConnectionEdge[],
      endpoints: PublishedEndpoint[],
      counts: Parameters<typeof publishes>[1],
      notLookedAt: ResourceConnections["notLookedAt"] = []
    ) => {
      const last = trafficChains(
        connections(deployment, [fronts, ...edges], [], notLookedAt, [
          publishes("big-pull", counts, { endpoints }),
        ]),
        t
      )[0].hops.at(-1);
      if (last?.at !== "published")
        throw new Error("expected the published hop");
      return last;
    };

    /**
     * Sam's big-pull, made again while the old pod drained: "this
     * Deployment" named the old Deployment's pod first, its own behind "and
     * 1 more", over counts that were the Service's. Fails if a pod the
     * workload does not own is named as its own, or the counts read as its.
     */
    it("names its own pod first and says the counts are the Service's", () => {
      const hop = hopOf(
        [owns("big-pull-67577558d6-tg86l")],
        [draining, endpointOf("big-pull-67577558d6-tg86l")],
        { ready: 1, draining: 1 }
      );
      expect(hop.first?.name).toBe("big-pull-67577558d6-tg86l");
      expect(hop.summary).toBe("across the Service: 1 published · 1 draining");
    });

    /** Fails if the old pod the Service still sends to is named as the workload's while none of its own is published. */
    it("names no pod of another's while none of its own is published", () => {
      const hop = hopOf([], [draining], { draining: 1 });
      expect(hop.first).toBeNull();
      expect(hop.address).toBeNull();
      expect(hop.summary).toBe(
        "none of its pods published · across the Service: 1 draining, still taking traffic"
      );
    });

    /**
     * Sam's pod delete: "this Deployment" named its old pod, draining, for
     * the whole 28 s while its replacement was published. Fails if the hop
     * names the slice's first address before its own pod taking traffic.
     */
    it("names its own pod taking traffic before its own draining one", () => {
      const hop = hopOf(
        [owns("big-pull-67577558d6-4hdt2"), owns("big-pull-67577558d6-z2wbp")],
        [draining, endpointOf("big-pull-67577558d6-z2wbp")],
        { ready: 1, draining: 1 }
      );
      expect(hop.first?.name).toBe("big-pull-67577558d6-z2wbp");
      expect(hop.summary).toBe(
        "and 1 more · across the Service: 1 published · 1 draining"
      );
    });

    /** Sam's Service page named the draining pod first over its replacement. Fails if a Service's own chain keeps the slice's order. */
    it("names on a Service's own chain an address taking traffic first", () => {
      const last = trafficChains(
        connections(
          svc,
          [],
          [],
          [],
          [
            publishes(
              "big-pull",
              { ready: 1, draining: 1 },
              {
                endpoints: [draining, endpointOf("big-pull-67577558d6-z2wbp")],
              }
            ),
          ]
        ),
        t
      )[0]?.hops.at(-1);
      if (last?.at !== "published")
        throw new Error("expected the published hop");
      expect(last.first?.name).toBe("big-pull-67577558d6-z2wbp");
    });

    /** Fails if pods nobody could read are taken for none of its own. */
    it("names the first address as before where its pods were not read", () => {
      const hop = hopOf([], [draining], { draining: 1 }, [
        {
          kind: "Pod",
          why: { says: "unanswered", version: "v1", said: "forbidden" },
        },
      ]);
      expect(hop.first?.name).toBe("big-pull-67577558d6-4hdt2");
      expect(hop.summary).toBe("1 draining, still taking traffic");
    });
  });

  it("puts an Ingress above the Service that routes to it", () => {
    /** The hop the reader came for. Losing it turns "how does traffic get
     *  here" back into a visit to the Ingress list page. */
    const deployment = ref("Deployment", "log-demo");
    const svc = service("log-demo", "app=log-demo");
    const ingress = ref("Ingress", "log-demo", {
      kind: "ingress",
      className: "nginx",
    });
    const path = trafficChains(
      connections(deployment, [
        {
          from: svc,
          to: deployment,
          relation: { verb: "selects", selector: "app=log-demo" },
        },
        {
          from: svc,
          to: pod("log-demo-a", true),
          relation: { verb: "selects", selector: "app=log-demo" },
        },
        {
          from: ingress,
          to: svc,
          relation: {
            verb: "routes",
            host: "log-demo.local",
            path: "/",
            pathType: "Prefix",
            port: "80",
            tls: false,
          },
        },
      ]),
      t
    )[0];

    const hop = path.hops[0];
    if (hop.at !== "object") throw new Error("expected the Ingress hop");
    expect(hop.object.kind).toBe("Ingress");
    expect(hop.detail).toBe("log-demo.local/");
    expect(hop.via).toBe("over plain HTTP · nginx");
    // The one line on this whole view somebody can act on.
    expect(hop.urls).toEqual(["http://log-demo.local/"]);
  });

  it("puts a Gateway above the route, and the route above the Service", () => {
    const deployment = ref("Deployment", "promo");
    const svc = service("promo", "app=promo");
    const route = ref("HTTPRoute", "promo");
    const gateway = ref("Gateway", "edge", {
      kind: "gateway",
      listeners: [
        listener("http", "HTTP", 80),
        listener("https", "HTTPS", 443),
      ],
      className: "envoy",
    });
    const path = trafficChains(
      connections(deployment, [
        {
          from: svc,
          to: deployment,
          relation: { verb: "selects", selector: "app=promo" },
        },
        {
          from: route,
          to: svc,
          relation: {
            verb: "ruleRoutes",
            paths: ["/"],
            hostnames: ["promo.example.com"],
            port: "8080",
            weight: null,
          },
        },
        {
          from: route,
          to: gateway,
          relation: {
            verb: "attachesTo",
            port: null,
            listenerSet: null,
            sectionName: "https",
          },
        },
      ]),
      t
    )[0];

    const [gatewayHop, routeHopDrawn] = path.hops;
    if (gatewayHop.at !== "object") throw new Error("expected the Gateway hop");
    expect(gatewayHop.object.kind).toBe("Gateway");
    expect(gatewayHop.detail).toBe("section https");
    expect(gatewayHop.via).toBe("envoy");
    // The scheme is the listener's the route names, not every listener's.
    expect(gatewayHop.urls).toEqual(["https://promo.example.com/"]);

    if (routeHopDrawn.at !== "object")
      throw new Error("expected the route hop");
    expect(routeHopDrawn.object.kind).toBe("HTTPRoute");
    expect(routeHopDrawn.detail).toBe("promo.example.com");
    expect(routeHopDrawn.urls).toEqual([]);
    expect(path.broken).toBe(false);
  });

  it("breaks the path on the route where its controller refused it", () => {
    const deployment = ref("Deployment", "promo");
    const svc = service("promo", "app=promo");
    const route = ref("HTTPRoute", "promo");
    const path = trafficChains(
      connections(
        deployment,
        [
          {
            from: svc,
            to: deployment,
            relation: { verb: "selects", selector: "app=promo" },
          },
          {
            from: route,
            to: svc,
            relation: {
              verb: "ruleRoutes",
              paths: ["/"],
              hostnames: ["promo.example.com"],
              port: "8080",
              weight: null,
            },
          },
        ],
        [
          {
            reason: "routeNotAccepted",
            route,
            gateway: ref("Gateway", "edge"),
            conditionReason: "NoMatchingListenerHostname",
            message: "no listener hostname matches",
          },
        ]
      ),
      t
    )[0];

    const stop = path.hops.find((hop) => hop.at === "stop");
    if (!stop || stop.at !== "stop") throw new Error("expected a stop hop");
    expect(stop.title).toBe("edge does not accept this route");
    expect(stop.note).toContain("NoMatchingListenerHostname");
    expect(stop.only).toEqual([]);
    expect(path.broken).toBe(true);
  });

  /**
   * A route its Gateway refused hands out an address that answers nothing,
   * and the pinned card offered no address for it at all. Fails if the
   * Gateway's listener is not followed to an address, or the refusal is not
   * said of the addresses this route hands out.
   */
  it("says a route's refusal of the address its Gateway hands it out on", () => {
    const deployment = ref("Deployment", "promo");
    const svc = service("promo", "app=promo");
    const route = ref("HTTPRoute", "promo");
    const gateway = ref("Gateway", "edge", {
      kind: "gateway",
      listeners: [listener("web", "HTTP", 8000, "*.example.com")],
      className: "envoy",
    });
    const path = trafficChains(
      connections(
        deployment,
        [
          {
            from: svc,
            to: deployment,
            relation: { verb: "selects", selector: "app=promo" },
          },
          {
            from: route,
            to: svc,
            relation: {
              verb: "ruleRoutes",
              paths: ["/promo"],
              hostnames: ["promo.example.com"],
              port: "8080",
              weight: null,
            },
          },
          {
            from: route,
            to: gateway,
            relation: {
              verb: "attachesTo",
              port: null,
              listenerSet: null,
              sectionName: null,
            },
          },
        ],
        [
          {
            reason: "routeNotAccepted",
            route,
            gateway,
            conditionReason: "NotAllowedByListeners",
            message: null,
          },
        ]
      ),
      t
    )[0];

    const url = "http://promo.example.com:8000/promo";
    expect(path.hops[0]).toMatchObject({ at: "object", urls: [url] });
    expect(path.hops.find((hop) => hop.at === "stop")).toMatchObject({
      only: [url],
    });
  });

  /**
   * A Gateway its controller did not program serves nothing, and the chain
   * drew the route through it unbroken. Fails if the stop is not drawn, if
   * it does not name the listener the controller refused, if the route's
   * refusal under it is said again, or if it claims the route's address on a
   * second, programmed Gateway.
   */
  it("stops a route at a Gateway its controller did not program, and only there", () => {
    const deployment = ref("Deployment", "promo");
    const svc = service("promo", "app=promo");
    const route = ref("HTTPRoute", "promo");
    const at = (name: string, port: number, conditions: ConditionInfo[]) =>
      ref("Gateway", name, {
        kind: "gateway",
        listeners: [
          { ...listener("web", "HTTP", port, "*.example.com"), conditions },
        ],
        className: "envoy",
      });
    const edge = at("edge", 8000, [
      {
        type: "Accepted",
        status: "False",
        reason: "PortUnavailable",
        message: "no entrypoint for port 8000",
        lastTransitionTime: null,
      },
    ]);
    const inner = at("inner", 9000, []);
    const attaches = (gateway: ObjectRef): ConnectionEdge => ({
      from: route,
      to: gateway,
      relation: {
        verb: "attachesTo",
        port: null,
        listenerSet: null,
        sectionName: null,
      },
    });
    const path = trafficChains(
      connections(
        deployment,
        [
          {
            from: svc,
            to: deployment,
            relation: { verb: "selects", selector: "app=promo" },
          },
          {
            from: route,
            to: svc,
            relation: {
              verb: "ruleRoutes",
              paths: ["/"],
              hostnames: ["promo.example.com"],
              port: "8080",
              weight: null,
            },
          },
          attaches(edge),
          attaches(inner),
        ],
        [
          {
            reason: "gatewayNotProgrammed",
            route,
            gateway: edge,
            conditionType: "Programmed",
            conditionReason: "AddressNotAssigned",
            message: "no address was assigned",
          },
          {
            reason: "routeNotAccepted",
            route,
            gateway: edge,
            conditionReason: "NotAllowedByListeners",
            message: null,
          },
        ]
      ),
      t
    )[0];

    const stops = path.hops.filter((hop) => hop.at === "stop");
    expect(stops).toHaveLength(1);
    const [stop] = stops;
    if (stop.at !== "stop") throw new Error("expected a stop hop");
    expect(stop.title).toBe("edge is not programmed");
    expect(stop.note).toContain(
      "Programmed: False (AddressNotAssigned): no address was assigned."
    );
    // The listener is the cause, so it comes before what the refusal means.
    expect(stop.note).toMatch(
      /no address was assigned\. Listener web: PortUnavailable: no entrypoint for port 8000\. Nothing behind it serves/
    );
    expect(stop.only).toEqual(["http://promo.example.com:8000/"]);
    expect(path.broken).toBe(true);
  });

  it("draws a missing Gateway as the missing thing, not as a healthy hop", () => {
    const deployment = ref("Deployment", "promo");
    const svc = service("promo", "app=promo");
    const route = ref("HTTPRoute", "promo");
    const ghost = ref("Gateway", "ghost", null, "missing");
    const path = trafficChains(
      connections(
        deployment,
        [
          {
            from: svc,
            to: deployment,
            relation: { verb: "selects", selector: "app=promo" },
          },
          {
            from: route,
            to: svc,
            relation: {
              verb: "ruleRoutes",
              paths: ["/"],
              hostnames: [],
              port: null,
              weight: null,
            },
          },
          {
            from: route,
            to: ghost,
            relation: {
              verb: "attachesTo",
              port: null,
              listenerSet: null,
              sectionName: null,
            },
          },
        ],
        [{ reason: "gatewayMissing", route, gateway: ghost, listenerSet: null }]
      ),
      t
    )[0];

    const gatewayHop = path.hops[0];
    if (gatewayHop.at !== "object") throw new Error("expected the Gateway hop");
    expect(gatewayHop.object.existence).toBe("missing");
    const stop = path.hops.find((hop) => hop.at === "stop");
    if (!stop || stop.at !== "stop") throw new Error("expected a stop hop");
    expect(stop.title).toBe("The parentRef names a Gateway that is not there");
    expect(path.broken).toBe(true);
  });

  it("says a drained weight-0 backend is configuration, not an outage", () => {
    const deployment = ref("Deployment", "promo");
    const svc = service("promo", "app=promo");
    const route = ref("HTTPRoute", "promo");
    const path = trafficChains(
      connections(deployment, [
        {
          from: svc,
          to: deployment,
          relation: { verb: "selects", selector: "app=promo" },
        },
        {
          from: route,
          to: svc,
          relation: {
            verb: "ruleRoutes",
            paths: ["/"],
            hostnames: ["promo.example.com"],
            port: "8080",
            weight: 0,
          },
        },
      ]),
      t
    )[0];

    const routeHopDrawn = path.hops[0];
    if (routeHopDrawn.at !== "object")
      throw new Error("expected the route hop");
    expect(routeHopDrawn.via).toBe("weight 0: deliberately gets no traffic");
    expect(path.broken).toBe(false);
  });

  it("says what serves the host and under which certificate", () => {
    /** A workload page could always name the hostname that reached it and
     *  never what answers on it or whether it is encrypted — the half people
     *  actually ask about. Losing the two hops puts them back on the Ingress
     *  page to find out. */
    const deployment = ref("Deployment", "log-demo");
    const svc = service("log-demo", "app=log-demo");
    const ingress = ref("Ingress", "log-demo", {
      kind: "ingress",
      className: "traefik",
    });
    const path = trafficChains(
      connections(deployment, [
        {
          from: svc,
          to: deployment,
          relation: { verb: "selects", selector: "app=log-demo" },
        },
        {
          from: ingress,
          to: svc,
          relation: {
            verb: "routes",
            host: "log-demo.local",
            path: "/",
            pathType: "Prefix",
            port: "80",
            tls: true,
          },
        },
      ]),
      t,
      {
        routing: new Map([
          [
            "Ingress/k8s-gui-test/log-demo",
            {
              tls: [{ secretName: "log-demo-tls", hosts: ["log-demo.local"] }],
              addresses: ["203.0.113.10"],
              binding: {
                requested: "traefik",
                resolved: "traefik",
                controller: "traefik.io/ingress-controller",
                viaDefault: false,
                available: [],
                claim: "class",
              },
            },
          ],
        ]),
      }
    )[0];

    expect(path.hops.map((hop) => hop.at)).toEqual([
      "certificate",
      "controller",
      "object",
      "object",
      "object",
    ]);
    const certificate = path.hops[0];
    if (certificate.at !== "certificate") throw new Error("expected TLS");
    expect(certificate.secret.name).toBe("log-demo-tls");
    const controller = path.hops[1];
    if (controller.at !== "controller")
      throw new Error("expected a controller");
    expect(controller.binding.controller).toBe("traefik.io/ingress-controller");
    const route = path.hops[2];
    if (route.at !== "object") throw new Error("expected the Ingress hop");
    expect(route.urls).toEqual(["https://log-demo.local/"]);
    // The URL is half an address until the hostname resolves somewhere.
    expect(route.address).toEqual({
      state: "assigned",
      addresses: ["203.0.113.10"],
    });
  });

  it("tells an unread address from one the controller never published", () => {
    /** An Ingress with no address is never reached whatever its rules say,
     *  and it is the most common reason a correct one "does not work". `null`
     *  is a page that has not looked; `[]` is a finding. Collapsing the two
     *  would make the chain either silent about a real outage or noisy on
     *  every page that has not read the Ingress. */
    const deployment = ref("Deployment", "log-demo");
    const svc = service("log-demo", "app=log-demo");
    const ingress = ref("Ingress", "log-demo", {
      kind: "ingress",
      className: null,
    });
    const edges: ConnectionEdge[] = [
      {
        from: svc,
        to: deployment,
        relation: { verb: "selects", selector: "app=log-demo" },
      },
      {
        from: ingress,
        to: svc,
        relation: {
          verb: "routes",
          host: "log-demo.local",
          path: "/",
          pathType: "Prefix",
          port: "80",
          tls: false,
        },
      },
    ];

    const unread = trafficChains(connections(deployment, edges), t)[0];
    const first = unread.hops[0];
    if (first.at !== "object") throw new Error("expected the Ingress hop");
    expect(first.address).toBeNull();

    const served = {
      requested: null,
      resolved: "nginx",
      controller: "k8s.io/ingress-nginx",
      viaDefault: true,
      available: [],
      claim: "class" as const,
    };
    const read = trafficChains(connections(deployment, edges), t, {
      routing: new Map([
        [
          "Ingress/k8s-gui-test/log-demo",
          { tls: [], binding: served, addresses: [] },
        ],
      ]),
    })[0];
    const hop = read.hops[1];
    if (hop.at !== "object") throw new Error("expected the Ingress hop");
    expect(hop.address).toEqual({ state: "pending", addresses: [] });
  });

  it("does not call an Ingress no controller serves one still waiting for its address", () => {
    /** The Service and Pod pages said "No address yet: the controller has
     *  published none" right under "No IngressClass named nginx ... never
     *  will". Fails if an unserved class reads as a pending address. */
    const pod = ref("Pod", "log-demo-84c4d9749c-pws9g");
    const svc = service("log-demo", "app=log-demo");
    const ingress = ref("Ingress", "plain-nginx", {
      kind: "ingress",
      className: "nginx",
    });
    const edges: ConnectionEdge[] = [
      {
        from: svc,
        to: pod,
        relation: { verb: "selects", selector: "app=log-demo" },
      },
      {
        from: ingress,
        to: svc,
        relation: {
          verb: "routes",
          host: "plain.k8s-gui.test",
          path: "/",
          pathType: "Prefix",
          port: "80",
          tls: false,
        },
      },
    ];
    const chain = (binding: RoutedIngress["binding"]) =>
      trafficChains(connections(pod, edges), t, {
        routing: new Map([
          [
            "Ingress/k8s-gui-test/plain-nginx",
            { tls: [], binding, addresses: [] },
          ],
        ]),
      })[0].hops.find((hop) => hop.at === "object");

    const unserved = chain({
      requested: "nginx",
      resolved: null,
      controller: null,
      viaDefault: false,
      available: [],
      claim: "none",
    });
    if (unserved?.at !== "object") throw new Error("expected the Ingress hop");
    expect(unserved.address?.state).toBe("noController");

    const unread = chain(null);
    if (unread?.at !== "object") throw new Error("expected the Ingress hop");
    expect(unread.address?.state).toBe("unknown");
  });

  /**
   * An annotated class no IngressClass has is matched by a controller's own
   * settings. The chain read the missing IngressClass as "nobody": a red
   * controller hop, "nothing serves its class" under the Ingress, and the
   * banner that tells the reader to fix a class that is not broken. Fails
   * if a claim the cluster does not record is drawn as refused or as fine.
   */
  it("draws a claim the cluster does not record as unknown, and one with an address as served", () => {
    const pod = ref("Pod", "log-demo-84c4d9749c-pws9g");
    const svc = service("log-demo", "app=log-demo");
    const edges: ConnectionEdge[] = [
      {
        from: svc,
        to: pod,
        relation: { verb: "selects", selector: "app=log-demo" },
      },
      ...["shop", "admin"].map((name) => ({
        from: ref("Ingress", name, { kind: "ingress", className: "gce" }),
        to: svc,
        relation: {
          verb: "routes" as const,
          host: `${name}.k8s-gui.test`,
          path: "/",
          pathType: "Prefix",
          port: "80",
          tls: false,
        },
      })),
    ];
    const paths = (claim: "address" | "unrecorded" | "none") =>
      trafficChains(connections(pod, edges), t, {
        routing: new Map(
          ["shop", "admin"].map((name) => [
            `Ingress/k8s-gui-test/${name}`,
            {
              tls: [],
              addresses: claim === "address" ? ["34.1.2.3"] : [],
              binding: {
                requested: "gce",
                resolved: null,
                controller: null,
                viaDefault: false,
                available: [],
                claim,
              },
            },
          ])
        ),
      });
    const drawn = (claim: "address" | "unrecorded" | "none") => {
      const hops = paths(claim).flatMap((path) => path.hops);
      const controller = hops.find((hop) => hop.at === "controller")!;
      const ingress = hops.find(
        (hop) => hop.at === "object" && hop.object.kind === "Ingress"
      );
      return [
        hopTone(controller),
        ingress?.at === "object" ? ingress.address?.state : undefined,
        unservedIngresses(paths(claim))?.ingresses ?? 0,
      ];
    };

    expect(drawn("unrecorded")).toEqual(["unknown", "unknown", 0]);
    expect(drawn("address")).toEqual(["on", "assigned", 0]);
    expect(drawn("none")).toEqual(["bad", "noController", 2]);
  });

  it("draws no certificate hop for a host the Secret does not cover", () => {
    /** A wildcard entry covers everything, a named one covers what it names.
     *  Getting this wrong claims a host is served under a certificate that
     *  every browser would refuse. */
    const deployment = ref("Deployment", "log-demo");
    const svc = service("log-demo", "app=log-demo");
    const ingress = ref("Ingress", "log-demo", {
      kind: "ingress",
      className: null,
    });
    const path = trafficChains(
      connections(deployment, [
        {
          from: svc,
          to: deployment,
          relation: { verb: "selects", selector: "app=log-demo" },
        },
        {
          from: ingress,
          to: svc,
          relation: {
            verb: "routes",
            host: "log-demo.local",
            path: "/",
            pathType: "Prefix",
            port: "80",
            tls: false,
          },
        },
      ]),
      t,
      {
        routing: new Map([
          [
            "Ingress/k8s-gui-test/log-demo",
            {
              tls: [{ secretName: "other-tls", hosts: ["shop.example.com"] }],
              addresses: [],
              binding: null,
            },
          ],
        ]),
      }
    )[0];

    expect(path.hops.some((hop) => hop.at === "certificate")).toBe(false);
  });

  /**
   * A wildcard Secret is the ordinary shape, not the edge case — `*.example.com`
   * covering `shop.example.com` is exactly `covers`'s rule from
   * `certificates.ts`. If this regressed to exact string matching, the most
   * common TLS setup in any real cluster would draw no certificate hop at all.
   */
  it("draws a certificate hop for a host a wildcard Secret covers", () => {
    const chainFor = (tlsHosts: string[], routeHost: string) => {
      const deployment = ref("Deployment", "log-demo");
      const svc = service("log-demo", "app=log-demo");
      const ingress = ref("Ingress", "log-demo", {
        kind: "ingress",
        className: null,
      });
      return trafficChains(
        connections(deployment, [
          {
            from: svc,
            to: deployment,
            relation: { verb: "selects", selector: "app=log-demo" },
          },
          {
            from: ingress,
            to: svc,
            relation: {
              verb: "routes",
              host: routeHost,
              path: "/",
              pathType: "Prefix",
              port: "80",
              tls: true,
            },
          },
        ]),
        t,
        {
          routing: new Map([
            [
              "Ingress/k8s-gui-test/log-demo",
              {
                tls: [{ secretName: "wildcard-tls", hosts: tlsHosts }],
                addresses: [],
                binding: null,
              },
            ],
          ]),
        }
      )[0];
    };

    // Exact host: the ordinary case, and the one every prior version already
    // handled.
    expect(
      chainFor(["shop.example.com"], "shop.example.com").hops.some(
        (hop) => hop.at === "certificate"
      )
    ).toBe(true);

    // One label of wildcard: the setup exact matching missed entirely.
    expect(
      chainFor(["*.example.com"], "shop.example.com").hops.some(
        (hop) => hop.at === "certificate"
      )
    ).toBe(true);

    // Two labels under a wildcard is what a browser refuses, so the app must
    // refuse it too rather than draw a certificate hop that lies.
    expect(
      chainFor(["*.example.com"], "a.shop.example.com").hops.some(
        (hop) => hop.at === "certificate"
      )
    ).toBe(false);

    // No hosts on the `spec.tls` entry is the Ingress's own catch-all and
    // must keep matching everything — this is not the wildcard rule and must
    // not start going through it.
    expect(
      chainFor([], "anything.example.com").hops.some(
        (hop) => hop.at === "certificate"
      )
    ).toBe(true);
  });

  it("marks a chain that stops, and says which pods are not ready", () => {
    /** `noneReady` is the case every list page in the app draws as healthy.
     *  If it stops arriving as a hop of its own, the one screen that could
     *  have said so goes quiet too. */
    const svc = service("unready-demo", "app=unready-demo");
    const path = trafficChains(
      connections(
        svc,
        [
          {
            from: svc,
            to: pod("unready-demo-a", false),
            relation: { verb: "selects", selector: "app=unready-demo" },
          },
          {
            from: svc,
            to: pod("unready-demo-b", false),
            relation: { verb: "selects", selector: "app=unready-demo" },
          },
        ],
        [
          {
            reason: "noneReady",
            service: svc,
            selector: "app=unready-demo",
            pods: 2,
            why: "failingReadiness",
            cause: null,
          },
        ]
      ),
      t
    )[0];

    expect(path.broken).toBe(true);
    const stop = path.hops[path.hops.length - 1];
    if (stop.at !== "stop") throw new Error("expected a stop hop");
    expect(stop.title).toBe(
      "2 pods carry app=unready-demo, and none of them is ready"
    );
  });

  /**
   * deny-all-ingress shut log-demo's pods and the chain ended on "2
   * published" in green while Traefik answered 502. Fails if the shut door
   * replaces the published pods, is not the last hop, leaves the path
   * whole, or names no policy to open.
   */
  it("stops after the published pods where a policy admits nobody to them", () => {
    const svc = service("log-demo", "app=log-demo");
    const stop: ChainStop = {
      reason: "policyRefuses",
      service: svc,
      policies: ["deny-all-ingress"],
      ports: [8080],
      noRules: true,
      client: null,
    };
    const path = trafficChains(
      connections(
        svc,
        [],
        [stop],
        [],
        [
          publishes(
            "log-demo",
            { ready: 2 },
            { endpoints: [endpointOf("log-demo-a")], stop }
          ),
        ]
      ),
      t
    )[0];

    expect(path.hops.map((hop) => hop.at)).toEqual([
      "object",
      "published",
      "stop",
    ]);
    expect(path.broken).toBe(true);
    expect(path.hops[2]).toMatchObject({
      title:
        "NetworkPolicy deny-all-ingress admits no connection to these pods",
      mood: "fault",
      objects: [
        {
          kind: "NetworkPolicy",
          name: "deny-all-ingress",
          namespace: "k8s-gui-test",
        },
      ],
    });
    expect(path.hops[2].at === "stop" && path.hops[2].note).toContain(
      "refused or dropped"
    );
  });

  describe("a controller at the door of the pods", () => {
    /**
     * door-port's policy admits namespace traefik on 9090 and the Ingress
     * sends to 8080; the note said "no ingress rule admits" the namespace and
     * told the reader to admit it, which it already was. Fails if a refusal
     * whose port is known stops naming it in the cause and the fix.
     */
    it("names the port a controller is refused on, and the fix on that port", () => {
      const refusal = (ports: number[]) =>
        describeStop(
          {
            reason: "policyRefuses",
            service: ref("Service", "door-port"),
            policies: ["traefik-admin-only"],
            ports,
            noRules: false,
            client: { name: "Traefik", namespaces: ["traefik"] },
          },
          t
        );

      const known = refusal([8080]);
      expect(known.title).toBe(
        "NetworkPolicy traefik-admin-only admits no connection from Traefik on port 8080"
      );
      expect(known.note).toMatch(
        /namespace traefik, which no ingress rule admits on port 8080, .* Admit that namespace on port 8080: /
      );
      expect(refusal([]).note).toMatch(
        /namespace traefik, which no ingress rule admits, so /
      );
    });

    const deployment = ref("Deployment", "shop");
    const svc = service("shop", "app=shop");
    const ingress = ref("Ingress", "shop", {
      kind: "ingress",
      className: null,
    });
    const door: PolicyDoor = {
      state: "guarded",
      isolating: ["allow-nginx"],
      unsettled: [],
      ports: [
        {
          name: null,
          servicePort: 80,
          port: 8080,
          protocol: "TCP",
          rules: [
            {
              policy: "allow-nginx",
              byName: false,
              peers: [
                {
                  pods: { kind: "notSaid" },
                  namespaces: {
                    kind: "written",
                    query: "kubernetes.io/metadata.name=ingress-nginx",
                  },
                  ipBlock: null,
                },
              ],
            },
          ],
        },
      ],
    };
    const traefik = (hostNetwork = false): DoorRead => ({
      name: "Traefik",
      egress: { known: true, value: { rows: [], unread: [] } },
      others: { known: true, value: [] },
      clients: {
        known: true,
        value: [
          {
            name: "traefik-7d9",
            namespace: "traefik",
            labels: {},
            ip: "10.42.1.7",
            hostNetwork,
          },
        ],
      },
      namespaces: {
        known: true,
        value: ["traefik", "ingress-nginx"].map((name) => ({
          name,
          labels: { "kubernetes.io/metadata.name": name },
        })),
      },
    });
    const routesTo = (from: ObjectRef, host: string): ConnectionEdge => ({
      from,
      to: svc,
      relation: {
        verb: "routes",
        host,
        path: "/",
        pathType: "Prefix",
        port: "80",
        tls: false,
      },
    });
    const routed = (resolved: string, controller: string) => ({
      tls: [],
      addresses: [],
      binding: {
        requested: null,
        resolved,
        controller,
        viaDefault: true,
        available: [],
        claim: "class" as const,
      },
    });
    const chainOf = (
      read?: DoorRead,
      stop: ChainStop | null = null,
      also: ConnectionEdge[] = [],
      reads: Record<string, DoorRead> = {},
      guard: PolicyDoor = door
    ) =>
      trafficChains(
        connections(
          deployment,
          [
            {
              from: svc,
              to: deployment,
              relation: { verb: "selects", selector: "app=shop" },
            },
            routesTo(ingress, "shop.local"),
            ...also,
          ],
          stop ? [stop] : [],
          [],
          [
            publishes(
              "shop",
              { ready: 2 },
              {
                endpoints: [endpointOf("shop-a")],
                ports: [
                  { name: "http", port: 8080, protocol: "TCP", exposed: true },
                ],
                door: guard,
                stop,
              }
            ),
          ]
        ),
        t,
        {
          routing: new Map([
            [
              "Ingress/k8s-gui-test/shop",
              routed("traefik", "traefik.io/ingress-controller"),
            ],
            [
              "Ingress/k8s-gui-test/shop-nginx",
              routed("nginx", "k8s.io/ingress-nginx"),
            ],
          ]),
          ...(read && {
            door: (controller: string) =>
              controller === "traefik.io/ingress-controller"
                ? read
                : (reads[controller] ?? null),
          }),
        }
      )[0];

    /**
     * allow-nginx admitted only ingress-nginx while Traefik served the host,
     * and the chain ended on "2 published" in green over a 502. Fails if the
     * refusal is not the last hop, leaves the path whole, or does not name
     * the controller, its namespace and the policy to open.
     */
    it("stops after the published pods where no rule admits the controller", () => {
      const path = chainOf(traefik());
      const last = path.hops.at(-1);
      expect(path.hops.at(-2)?.at).toBe("published");
      expect(path.broken).toBe(true);
      expect(last).toMatchObject({
        at: "stop",
        mood: "fault",
        shut: true,
        title:
          "NetworkPolicy allow-nginx admits no connection from Traefik on port 8080",
        objects: [{ kind: "NetworkPolicy", name: "allow-nginx" }],
      });
      expect(last?.at === "stop" && last.note).toContain("namespace traefik");
    });

    /**
     * shop goes through Traefik, which allow-nginx refuses, and shop-nginx
     * through ingress-nginx, which it admits; the pinned card called both
     * addresses shut. Fails if the refusal is said of every address on the
     * path rather than of the one Traefik serves.
     */
    it("says a controller's refusal only of the addresses that controller serves", () => {
      const nginx: DoorRead = {
        ...traefik(),
        name: "ingress-nginx",
        clients: {
          known: true,
          value: [
            {
              name: "ingress-nginx-controller-5f",
              namespace: "ingress-nginx",
              labels: {},
              ip: "10.42.2.9",
              hostNetwork: false,
            },
          ],
        },
      };
      const stops = chainOf(
        traefik(),
        null,
        [routesTo(ref("Ingress", "shop-nginx"), "nginx.shop.local")],
        { "k8s.io/ingress-nginx": nginx }
      ).hops.filter((hop) => hop.at === "stop");
      expect(stops).toHaveLength(1);
      expect(stops[0]).toMatchObject({
        shut: true,
        title:
          "NetworkPolicy allow-nginx admits no connection from Traefik on port 8080",
        only: ["http://shop.local/"],
      });
    });

    /** A door the app could not settle is said as not checked, never as open or shut. */
    it("says the policies decide where the controller cannot be judged", () => {
      const path = chainOf(traefik(true));
      expect(path.broken).toBe(false);
      expect(path.hops.at(-1)).toMatchObject({
        at: "stop",
        mood: "unchecked",
        title:
          "NetworkPolicy allow-nginx decides who may connect to these pods",
      });
      const note = path.hops.at(-1);
      expect(note?.at === "stop" && note.note).toContain("node's network");
    });

    /**
     * traefik-out let Traefik's pods reach DNS and nothing else, and the
     * chain ended on "2 published" in green over a 504. Fails if the hold is
     * not the last hop, leaves the path whole, or names a policy in the
     * pods' namespace rather than the controller's.
     */
    it("stops after the published pods where the controller's own egress policies let it reach none of them", () => {
      const shutOut: DoorRead = {
        ...traefik(),
        egress: {
          known: true,
          value: {
            rows: [
              {
                name: "traefik-out",
                namespace: "traefik",
                uid: "traefik-out",
                selects: { kind: "everything" },
                selected: 1,
                nearly: null,
                ingress: {
                  governed: false,
                  rules: [],
                  opensToEverything: false,
                  deniesEverything: false,
                },
                egress: {
                  governed: true,
                  rules: [],
                  opensToEverything: false,
                  deniesEverything: true,
                },
                labels: {},
                createdAt: null,
              },
            ],
            unread: [],
          },
        },
      };
      const path = chainOf(shutOut, null, [], {}, { state: "open" });
      const last = path.hops.at(-1);
      expect(path.hops.at(-2)?.at).toBe("published");
      expect(path.broken).toBe(true);
      expect(last).toMatchObject({
        at: "stop",
        mood: "fault",
        shut: true,
        title:
          "NetworkPolicy traefik-out lets no connection from Traefik out to this Service's pods",
        objects: [
          { kind: "NetworkPolicy", name: "traefik-out", namespace: "traefik" },
        ],
        only: ["http://shop.local/"],
      });
      expect(last?.at === "stop" && last.note).toContain(
        "own pods in traefik let them reach none of these pods on port 8080"
      );
      expect(
        chainOf(traefik(), null, [], {}, { state: "open" }).hops.some(
          (hop) => hop.at === "stop"
        )
      ).toBe(false);
    });

    /** A refused policy list is said at the door, never passed as an open one. */
    it("says the policies could not be read where the cluster refused the list", () => {
      const reason = "networkpolicies.networking.k8s.io is forbidden";
      const path = chainOf(
        traefik(),
        null,
        [],
        {},
        { state: "unread", reason, code: "PERMISSION_DENIED" }
      );
      expect(path.broken).toBe(false);
      expect(path.hops.at(-1)).toMatchObject({
        at: "stop",
        mood: "unchecked",
        title: "The NetworkPolicies over these pods could not be read",
        note: `Whether Traefik may connect is not checked: ${reason}.`,
        only: ["http://shop.local/"],
      });
    });

    /**
     * Traefik's Gateway provider served an HTTPRoute that allow-nginx shut it
     * out of, and the chain ended on "2 published" in green: a Gateway API
     * route asked nobody at the door. Fails if the Gateway's class is not
     * followed to its controller, or the refusal is said of the addresses an
     * Ingress hands out.
     */
    it("judges a Gateway API route at the door of the controller its Gateway's class names", () => {
      const route = ref("HTTPRoute", "shop");
      const gateway = ref("Gateway", "edge", {
        kind: "gateway",
        listeners: [listener("web", "HTTP", 8000)],
        className: "traefik",
      });
      const chain = (asking: DoorAsk) =>
        trafficChains(
          connections(
            deployment,
            [
              {
                from: svc,
                to: deployment,
                relation: { verb: "selects", selector: "app=shop" },
              },
              {
                from: route,
                to: svc,
                relation: {
                  verb: "ruleRoutes",
                  paths: ["/"],
                  hostnames: ["shop.example"],
                  port: "80",
                  weight: null,
                },
              },
              {
                from: route,
                to: gateway,
                relation: {
                  verb: "attachesTo",
                  port: null,
                  listenerSet: null,
                  sectionName: null,
                },
              },
            ],
            [],
            [],
            [
              publishes(
                "shop",
                { ready: 2 },
                {
                  endpoints: [endpointOf("shop-a")],
                  ports: [
                    {
                      name: "http",
                      port: 8080,
                      protocol: "TCP",
                      exposed: true,
                    },
                  ],
                  door,
                }
              ),
            ]
          ),
          t,
          { door: asking }
        )[0];
      const ask = (controller: string) =>
        controller === "traefik.io/gateway-controller" ? traefik() : null;
      const path = chain(
        Object.assign((controller: string) => ask(controller), {
          classController: (name: string) =>
            name === "traefik" ? "traefik.io/gateway-controller" : undefined,
        })
      );
      expect(path.broken).toBe(true);
      expect(path.hops.at(-1)).toMatchObject({
        at: "stop",
        shut: true,
        title:
          "NetworkPolicy allow-nginx admits no connection from Traefik on port 8080",
        only: ["http://shop.example:8000/"],
      });
      expect(chain(ask).hops.some((hop) => hop.at === "stop")).toBe(false);
    });

    /** Nobody asked about the controller, or a stop already said, adds nothing. */
    it("judges no door it was not given a controller for, nor behind another stop", () => {
      expect(chainOf().hops.some((hop) => hop.at === "stop")).toBe(false);
      const stop: ChainStop = {
        reason: "noneReady",
        service: svc,
        selector: "app=shop",
        pods: 2,
        why: "failingReadiness",
        cause: null,
      };
      const stops = chainOf(traefik(), stop).hops.filter(
        (hop) => hop.at === "stop"
      );
      expect(stops).toHaveLength(1);
      expect(stops[0]).toMatchObject({ mood: "fault" });
      expect(stops[0].at === "stop" && stops[0].title).not.toContain("Traefik");
    });
  });

  /**
   * A Service none of whose pods is ready lost its cause when their old
   * exits expired, though each fails its probe now. Fails if the stop keeps
   * telling the exit, or tells nothing.
   */
  it("tells what is wrong after an exit that has passed as a stop's cause", () => {
    const later: PodCause = {
      says: "notReady",
      containers: ["web"],
      since: null,
      countsFrom: null,
      probe: null,
    };
    const stop: ChainStop = {
      reason: "noneReady",
      service: service("web", "app=web"),
      selector: "app=web",
      pods: 2,
      why: "failingReadiness",
      cause: {
        cause: {
          says: "exits",
          container: "web",
          restarts: 2,
          run: null,
          until: new Date(Date.now() - 60_000).toISOString(),
          later,
        },
        pods: 2,
        of: 2,
      },
    };
    expect(stopCause(stop)).toEqual({ cause: later, pods: 2, of: 2 });
  });

  it("says the three stops differently", () => {
    /** Three stops, three repairs. Collapsing them into one sentence is the
     *  difference between a tool and a red dot. */
    const svc = service("demo", "app=demo");
    const titles = (
      [
        {
          reason: "backendMissing",
          ingress: ref("Ingress", "ghost-demo"),
          service: svc,
        },
        {
          reason: "selectsNothing",
          service: svc,
          selector: "app=tls-demo",
          near: null,
          makersRead: true,
        },
        {
          reason: "noneReady",
          service: svc,
          selector: "app=x",
          pods: 2,
          why: "failingReadiness",
          cause: null,
        },
      ] satisfies ChainStop[]
    ).map((stop) => describeStop(stop, t).title);

    expect(new Set(titles).size).toBe(3);
    expect(titles[0]).toContain("No Service named demo");
    expect(titles[1]).toBe("No pod carries app=tls-demo");
  });

  /**
   * The Routes page said "nothing claims class live-check" of a route whose
   * chain on the Connections tab showed no break. Fails if the tab's words
   * for a missing, a silent or a refusing class are not the page's own.
   */
  it("says a Gateway's class stop in the Routes page's own words", () => {
    const gateway = {
      uid: "",
      name: "public",
      namespace: "infra",
      apiVersion: "gateway.networking.k8s.io/v1",
      className: "live-check",
      listenerSets: [],
      listenerSetsKnown: true,
      listeners: [],
      addresses: [],
      conditions: [],
      generation: 1,
      labels: {},
      annotations: {},
      createdAt: null,
    };
    const page = (classes: GatewayClassInfo[]) =>
      classStep(gateway, classes, true, t).detail!;
    const ends = {
      route: ref("HTTPRoute", "web"),
      gateway: ref("Gateway", "public"),
      class: "live-check",
    };
    const unclaimed = {
      uid: "",
      name: "live-check",
      controllerName: "example.net/nobody",
      description: null,
      accepted: null,
      conditions: [],
      labels: {},
      annotations: {},
      createdAt: null,
    };
    const refusal = {
      type: "Accepted",
      status: "False",
      reason: "InvalidParameters",
      message: "bad params",
      lastTransitionTime: null,
    };
    const word = (stop: ChainStop) => {
      const { title, note } = describeStop(stop, t);
      return { title, body: note };
    };
    expect(word({ reason: "gatewayClassMissing", ...ends })).toEqual(page([]));
    expect(
      word({
        reason: "gatewayClassUnclaimed",
        ...ends,
        controller: "example.net/nobody",
        refused: false,
        conditionReason: null,
        message: null,
      })
    ).toEqual(page([unclaimed]));
    expect(
      word({
        reason: "gatewayClassUnclaimed",
        ...ends,
        controller: "example.net/nobody",
        refused: true,
        conditionReason: "InvalidParameters",
        message: "bad params",
      })
    ).toEqual(page([{ ...unclaimed, accepted: false, conditions: [refusal] }]));

    // Classes that could not be read: the page's class step is blind, and
    // the tab's stop is not checked, never a stop it can pass.
    const blind: ChainStop = {
      reason: "gatewayClassUnread",
      ...ends,
      said: "gatewayclasses is forbidden",
    };
    expect(describeStop(blind, t)).toEqual({
      title: classStep(gateway, [], false, t).say,
      note: "gatewayclasses is forbidden",
    });
    expect(stopMood(blind)).toBe("unchecked");
  });

  /**
   * Marco's checkout-api: two pods carry app=checkout-api with track=canary,
   * and the page said only that no pod carries the selector. Fails if the
   * pods one label short go unnamed, or the label they lack is not said.
   */
  it("names the pods one label short of a selector that matches none", () => {
    const svc = service("checkout-api", "app=checkout-api,track=stable");
    const pods = ["a", "b", "c", "d"].map((x) =>
      ref("Pod", `checkout-api-${x}`)
    );
    const said = describeStop(
      {
        reason: "selectsNothing",
        service: svc,
        selector: "app=checkout-api,track=stable",
        near: { pods, carries: "app=checkout-api", lacks: "track=stable" },
        makersRead: true,
      },
      t
    );
    expect(said.title).toBe(
      "4 pods carry app=checkout-api but not track=stable"
    );
    expect(
      said.note.startsWith(
        "Closest: checkout-api-a, checkout-api-b, checkout-api-c, and 1 more. "
      )
    ).toBe(true);
    expect(said.note).toContain("add track=stable to their template");
  });

  /**
   * Lena scaled hello-web to zero: the header read Idle and the chain said in
   * red that no pod carries app=hello-web. Fails if an idle workload's empty
   * selector is drawn as a label mismatch, or a running one's stops being.
   */
  it("says a workload scaled to zero has no pods by intent, not that its labels are wrong", () => {
    const front = service("hello-web", "app=hello-web");
    const chainOf = (rollout: Rollout) => {
      const deployment = ref("Deployment", "hello-web", {
        kind: "workload",
        replicas: 0,
        readyReplicas: 0,
        rollout,
        revision: null,
        current: null,
        podsRefused: null,
      });
      const [path] = trafficChains(
        connections(
          deployment,
          [
            {
              from: front,
              to: deployment,
              relation: { verb: "selects", selector: "app=hello-web" },
            },
          ],
          [
            {
              reason: "selectsNothing",
              service: front,
              selector: "app=hello-web",
              near: null,
              makersRead: true,
            },
          ]
        ),
        t
      );
      return { path, stop: path.hops.at(-1)! };
    };

    const idle = chainOf({ state: "idle" });
    expect(idle.stop).toMatchObject({
      at: "stop",
      mood: "idle",
      title: "No pods by intent: hello-web is scaled to zero",
    });
    expect(hopTone(idle.stop)).toBe("on");
    expect(idle.path.broken).toBe(false);

    const short = chainOf({ state: "short", available: 0, desired: 2 });
    expect(short.stop).toMatchObject({
      mood: "fault",
      title: "No pod carries app=hello-web",
    });
    expect(hopTone(short.stop)).toBe("bad");
    expect(short.path.broken).toBe(true);
  });

  /**
   * Marco's ledger page drew "1 pod carries app=ledger, and it is not ready"
   * in red, counted from the slices while the pods were not read, under a
   * Deployment whose own verdict was the controller's alone. Fails if a
   * stop counted from the slices claims the pods were looked at, if one
   * waiting on unread pods or on pods still starting is drawn as a fault or
   * breaks its path, or if a plain fault stops being one.
   */
  it("draws a stop waiting on its pods by what it waits on, and counts the slices' addresses as theirs", () => {
    const front = service("ledger", "app=ledger");
    const subject = ref("Deployment", "ledger", {
      kind: "workload",
      replicas: 1,
      readyReplicas: 0,
      rollout: null,
      revision: null,
      current: null,
      podsRefused: null,
    });
    const chainOf = (why: NotServing) => {
      const [path] = trafficChains(
        connections(
          subject,
          [
            {
              from: front,
              to: subject,
              relation: { verb: "selects", selector: "app=ledger" },
            },
            {
              from: subject,
              to: ref("Pod", "ledger-7d9f-x2k4p"),
              relation: { verb: "selects", selector: "app=ledger" },
            },
          ],
          [
            {
              reason: "noneReady",
              service: front,
              selector: "app=ledger",
              pods: 1,
              why,
              cause: null,
            },
          ]
        ),
        t
      );
      return { path, stop: path.hops.at(-1)! };
    };

    const unread = chainOf("podsUnread");
    expect(unread.stop).toMatchObject({
      mood: "unchecked",
      title: "The endpoints list 1 address for app=ledger, and it is not ready",
    });
    expect(hopTone(unread.stop)).toBe("unknown");
    expect(unread.path.broken).toBe(false);

    const coming = chainOf("comingUp");
    expect(coming.stop).toMatchObject({
      mood: "coming",
      title: "1 pod carries app=ledger, and it is not ready",
    });
    expect(hopTone(coming.stop)).toBe("info");
    expect(coming.path.broken).toBe(false);

    expect(chainOf("inSlices").stop).toMatchObject({
      mood: "fault",
      title: "The endpoints list 1 address for app=ledger, and it is not ready",
    });
    const crashing = chainOf("crashLooping");
    expect(crashing.stop).toMatchObject({
      mood: "fault",
      title: "1 pod carries app=ledger, and it is not ready",
    });
    expect(hopTone(crashing.stop)).toBe("bad");
    expect(crashing.path.broken).toBe(true);
  });

  /**
   * Sam's big-pull, made again while the old Deployment's two pods were
   * still terminating: "3 pods carry app=big-pull ... its pods are on their
   * way" over a Pods tab listing one. Fails if the selector's count is told
   * as the workload's own, or a count of its own is not given.
   */
  it("says how many of the pods a stop counts are the workload's own", () => {
    const front = service("big-pull", "app=big-pull");
    const subject = ref("Deployment", "big-pull", {
      kind: "workload",
      replicas: 1,
      readyReplicas: 0,
      rollout: null,
      revision: null,
      current: null,
      podsRefused: null,
    });
    const stopOf = (own: string[]) =>
      trafficChains(
        connections(
          subject,
          [
            {
              from: front,
              to: subject,
              relation: { verb: "selects", selector: "app=big-pull" },
            },
            ...own.map((name) => ({
              from: subject,
              to: ref("Pod", name),
              relation: { verb: "selects" as const, selector: "app=big-pull" },
            })),
          ],
          [
            {
              reason: "noneReady",
              service: front,
              selector: "app=big-pull",
              pods: 3,
              why: "comingUp",
              cause: null,
            },
          ]
        ),
        t
      )[0].hops.at(-1)!;
    expect(stopOf(["big-pull-67577558d6-cw6cr"])).toMatchObject({
      title:
        "3 pods carry app=big-pull, 1 of them this Deployment's, and none of them is ready",
    });
    expect(stopOf([])).toMatchObject({
      title:
        "3 pods carry app=big-pull, none of them this Deployment's, and none of them is ready",
    });
    expect(stopOf(["a", "b", "c"])).toMatchObject({
      title: "3 pods carry app=big-pull, and none of them is ready",
    });
  });

  /**
   * Marco's ledger with no address listed at all: the slices say nothing is
   * published, the pods were not read, and the chain drew a red fault
   * beside the Deployment's grey unread verdict. Fails if that stop breaks
   * its path, loses its unread mood or note, or one behind no workload stops
   * being a fault.
   */
  it("draws a stop with nothing published and its pods unread as not checked", () => {
    const front = service("ledger", "app=ledger");
    const subject = ref("Deployment", "ledger", {
      kind: "workload",
      replicas: 1,
      readyReplicas: 0,
      rollout: null,
      revision: null,
      current: null,
      podsRefused: null,
    });
    const chainOf = (podsUnread: boolean) => {
      const stop = {
        reason: "publishesNothingYet" as const,
        service: front,
        selector: "app=ledger",
        podsUnread,
      };
      const [path] = trafficChains(
        connections(
          subject,
          [
            {
              from: front,
              to: subject,
              relation: { verb: "selects", selector: "app=ledger" },
            },
          ],
          [stop]
        ),
        t
      );
      return { path, hop: path.hops.at(-1)!, under: stopUnder(stop) };
    };

    const unread = chainOf(true);
    expect(unread.hop).toMatchObject({
      mood: "unchecked",
      title: "Nothing is published behind app=ledger yet",
      note: t("nav", "stopPodsUnreadNote"),
    });
    expect(unread.path.broken).toBe(false);
    expect(unread.under).toBe("podsNotRead");

    const nobody = chainOf(false);
    expect(nobody.hop).toMatchObject({ mood: "fault" });
    expect(nobody.path.broken).toBe(true);
    expect(nobody.under).toBe("stopNothingPublishedYet");
  });

  /**
   * The Service page of hello-web at zero said in red that no pod carries
   * app=hello-web and counted Connections 0, while the Deployment named the
   * Service. Fails if the backend's idle stop is drawn as a fault, or the
   * idle workload drops out of what answers here.
   */
  it("draws a Service in front of a workload scaled to zero calmly and names the workload", () => {
    const front = service("hello-web", "app=hello-web");
    const deployment = ref("Deployment", "hello-web", {
      kind: "workload",
      replicas: 0,
      readyReplicas: 0,
      rollout: { state: "idle" },
      revision: null,
      current: null,
      podsRefused: null,
    });
    const conns = connections(
      front,
      [
        {
          from: front,
          to: deployment,
          relation: { verb: "selects", selector: "app=hello-web" },
        },
      ],
      [
        {
          reason: "scaledToZero",
          service: front,
          selector: "app=hello-web",
          workloads: [deployment],
        },
      ]
    );

    const [path] = trafficChains(conns, t);
    const stop = path.hops.at(-1)!;
    expect(stop).toMatchObject({
      at: "stop",
      mood: "idle",
      title: "No pods by intent: hello-web is scaled to zero",
    });
    expect(hopTone(stop)).toBe("on");
    expect(path.broken).toBe(false);

    const answers = connectionGroups(conns, t).find(
      (group) => group.key === "answers"
    );
    expect(answers?.rows.map((row) => row.object?.name)).toEqual(["hello-web"]);
    expect(connectionCount(conns)).toBe(1);
  });

  it("costs one line when nothing fronts the workload", () => {
    /** A Deployment with no Service must not pay for a diagram to say so.
     *  A chain drawn from a single hop would be a rail and a dot saying
     *  what one sentence says. */
    const deployment = ref("Deployment", "quiet-demo");
    const conns = connections(deployment, [
      {
        from: deployment,
        to: pod("quiet-demo-a", true),
        relation: { verb: "selects", selector: "app=quiet-demo" },
      },
    ]);

    expect(trafficChains(conns, t)).toEqual([]);
    expect(chainSilence(conns, t)).toContain("No Service in this namespace");
  });

  it("says an ExternalName resolves elsewhere rather than drawing an empty chain", () => {
    /** A Service with no selector is not a broken one, and calling it a stop
     *  would be an accusation the cluster never made. */
    const svc = ref("Service", "external-demo", {
      kind: "service",
      type: "ExternalName",
      clusterIp: null,
      externalName: "example.com",
      selector: null,
      ports: [],
    });
    const conns = connections(svc, []);

    expect(trafficChains(conns, t)).toEqual([]);
    expect(chainSilence(conns, t)).toContain("example.com");
  });

  /** Marco's checkout-api pod said no Service selects it while the Service
   *  checkout-api was one label short. Fails if the near Service goes
   *  unnamed on a pod or on a workload, or is named beside an unread list. */
  it("names the Service one label short of a subject no Service selects", () => {
    const near = [
      {
        service: ref("Service", "checkout-api"),
        carries: "app=checkout-api",
        lacks: "track=stable",
      },
    ];
    const p = pod("checkout-api-a", true);
    const onPod = chainSilence(
      { ...connections(p, []), nearlySelectedBy: near },
      t
    );
    expect(onPod).toContain("Closest is checkout-api");
    expect(onPod).toContain("carries app=checkout-api but not track=stable");

    const deployment = ref("Deployment", "checkout-api");
    expect(
      chainSilence(
        { ...connections(deployment, []), nearlySelectedBy: near },
        t
      )
    ).toContain("they carry app=checkout-api but not track=stable");

    const unread = [
      {
        kind: "Service",
        why: { says: "unanswered", version: "v1", said: "forbidden" },
      },
    ] as unknown as ResourceConnections["notLookedAt"];
    expect(
      chainSilence(
        { ...connections(p, [], [], unread), nearlySelectedBy: near },
        t
      )
    ).toBeNull();
  });

  /**
   * Every sentence this returns states a negative, and a negative is only
   * ours to state about a list that answered. The guard was tested for a
   * Pod subject alone, so narrowing it to Pods — leaving a Deployment page
   * to say "No Service in this namespace" about Services nobody read —
   * survived the whole suite.
   */
  it("says nothing about Services on any subject when that list went unread", () => {
    const unread = [
      {
        kind: "Service",
        why: { says: "unanswered", version: "v1", said: "forbidden" },
      },
    ] as unknown as ResourceConnections["notLookedAt"];

    const deployment = ref("Deployment", "quiet-demo");
    const withDeployment = connections(
      deployment,
      [
        {
          from: deployment,
          to: pod("quiet-demo-a", true),
          relation: { verb: "selects", selector: "app=quiet-demo" },
        },
      ],
      [],
      unread
    );
    expect(chainSilence(withDeployment, t)).toBeNull();

    const p = pod("quiet-demo-a", true);
    expect(chainSilence(connections(p, [], [], unread), t)).toBeNull();
  });
});

describe("the groups", () => {
  const mount: Usage = {
    how: "mount",
    container: "app",
    path: "/etc/app",
    readOnly: false,
    subPath: null,
    volume: "config",
    projected: false,
    optional: false,
  };
  const env: Usage = {
    how: "env",
    container: "app",
    name: "APP_MESSAGE",
    key: "app.conf",
    optional: false,
    keyPresent: null,
  };

  /**
   * The pod starts without an object only when every use of it says so: one
   * required mount beside an optional env source still stops it. Fails if a
   * required use, or a use that cannot be optional, is read as optional.
   */
  it("calls a reference optional only when every use of it is", () => {
    expect(onlyOptional([{ ...mount, optional: true }])).toBe(true);
    expect(
      onlyOptional([
        { ...env, optional: true },
        { how: "envFrom", container: "app", optional: true },
      ])
    ).toBe(true);
    expect(onlyOptional([{ ...mount, optional: true }, mount])).toBe(false);
    expect(onlyOptional([{ how: "identity" }])).toBe(false);
    expect(onlyOptional([])).toBe(false);
  });

  it("phrases a usage from what the backend sent, not from the pod spec", () => {
    /** `Usage` carries the path and the key. Rebuilding "mounted at /etc/app"
     *  from a volume list is how the two spellings drift apart. */
    expect(describeUsages([mount, env], t)).toEqual([
      "mounted at /etc/app, and APP_MESSAGE reads app.conf",
    ]);
  });

  /**
   * The environment clause was a template literal with an English verb,
   * so the Connections tab and every shared report read
   * "APP_PASSWORD reads password" between Russian clauses.
   */
  it("says which key a variable reads in the reader's language", () => {
    const ru: T = (section, key, values) =>
      translate("ru", section, key, values);
    expect(describeUsages([mount, env], ru)).toEqual([
      "смонтирован в /etc/app и APP_MESSAGE читает ключ app.conf",
    ]);
  });

  it("breaks a pile of usages into lines and names the containers", () => {
    /** A ConfigMap mounted by two containers at the same path, read as an
     *  environment variable and imported wholesale is five clauses in one
     *  sentence. Lines make it readable — and the two containers mounting
     *  one path share a line rather than printing that path twice. */
    expect(
      describeUsages(
        [
          mount,
          { ...mount, container: "seed" },
          env,
          { how: "envFrom", container: "app", optional: false },
        ],
        t
      )
    ).toEqual([
      "app, seed · mounted at /etc/app",
      "app · APP_MESSAGE reads app.conf",
      "app · every key becomes an environment variable",
    ]);
  });

  it("says one mount once, however many containers make it", () => {
    /** The service-account volume, which every container of every pod in
     *  the cluster mounts read-only at the longest path in Kubernetes. One
     *  line per container printed that path once per container, and the
     *  containers are left off a line no other line contends with. */
    expect(
      describeUsages(
        [
          { ...mount, container: "ingest", projected: true, readOnly: true },
          { ...mount, container: "web", projected: true, readOnly: true },
        ],
        t
      )
    ).toEqual(["projected into /etc/app, read-only"]);
  });

  it("keeps two mounts of one path apart where they differ", () => {
    /** An init container that writes what the app container only reads is
     *  two mounts, not one: grouping keys on what the line says, so the
     *  read-only flag splits them and the containers say which is which. */
    expect(
      describeUsages(
        [
          { ...mount, container: "seed" },
          { ...mount, readOnly: true },
        ],
        t
      )
    ).toEqual([
      "seed · mounted at /etc/app",
      "app · mounted at /etc/app, read-only",
    ]);
  });

  it("asks what this needs to run rather than listing kinds", () => {
    /** Grouping by kind is the pile this replaces: a ConfigMap and a claim
     *  are both "needs to run", under the two different labels a reader
     *  would look for them by. */
    const deployment = ref("Deployment", "mounts-demo");
    const groups = connectionGroups(
      connections(deployment, [
        {
          from: deployment,
          to: ref("ConfigMap", "demo-config", null, "notChecked"),
          relation: { verb: "uses", usages: [mount, env] },
        },
        {
          from: deployment,
          to: ref("PersistentVolumeClaim", "pvc-demo", {
            kind: "claim",
            phase: "Bound",
            capacity: "1Gi",
            storageClass: "local-path",
          }),
          relation: {
            verb: "uses",
            usages: [{ ...mount, path: "/var/lib/data" }],
          },
        },
      ]),
      t
    );

    const needs = groups.find((group) => group.key === "needs");
    expect(needs?.rows.map((row) => row.label)).toEqual([
      "Configuration",
      "Storage",
    ]);
    expect(needs?.rows[1].ways).toEqual(["mounted at /var/lib/data"]);
    expect(needs?.rows[1].detail).toBe("1Gi · local-path · Bound");
  });

  it("names the kinds nobody asked about", () => {
    /** An empty group that is simply not drawn tells the reader "there is no
     *  HPA on this Deployment" — a claim the app cannot make, because it
     *  never asked. */
    const groups = connectionGroups(
      connections(
        ref("Deployment", "log-demo"),
        [],
        [],
        [
          {
            kind: "HorizontalPodAutoscaler",
            why: { says: "unanswered", version: "autoscaling/v2", said: "404" },
          },
        ]
      ),
      t
    );

    const unasked = groups.find((group) => group.key === "unasked");
    expect(unasked?.rows).toHaveLength(1);
    expect(unasked?.rows[0].label).toBe("Autoscaling");
    expect(unasked?.rows[0].unasked).toBe(true);
  });

  const usedByOf = (keyPresent: boolean | null) => {
    const secret = ref("Secret", "checkout-db");
    const worker = ref("Deployment", "checkout-worker");
    const groups = connectionGroups(
      connections(secret, [
        {
          from: worker,
          to: secret,
          relation: {
            verb: "uses",
            usages: [
              { ...env, name: "DB_PASSWORD", key: "DB_PASSWORD", keyPresent },
            ],
          },
        },
      ]),
      t
    );
    return groups.find((group) => group.key === "used-by")?.rows[0];
  };

  /** The Secret's Connections tab listed checkout-worker as an ordinary user
   *  of a key the Secret does not hold. */
  it("marks a user that reads a key the subject does not hold", () => {
    expect(usedByOf(false)?.missingKeys).toEqual([
      { key: "DB_PASSWORD", optional: false, from: "Secret" },
    ]);
  });

  /** A Secret the session could not read says nothing about its keys, so a
   *  user of it must not be drawn broken. */
  it("does not mark a user whose key was never checked", () => {
    expect(usedByOf(null)?.missingKeys).toBeUndefined();
    expect(usedByOf(true)?.missingKeys).toBeUndefined();
  });

  const needsOf = (keyPresent: boolean | null) => {
    const secret = ref("Secret", "checkout-db");
    const worker = ref("Pod", "checkout-worker-7db8bc9ffd-km5ft");
    const groups = connectionGroups(
      connections(worker, [
        {
          from: worker,
          to: secret,
          relation: {
            verb: "uses",
            usages: [
              { ...env, name: "DB_PASSWORD", key: "DB_PASSWORD", keyPresent },
            ],
          },
        },
      ]),
      t
    );
    return groups.find((group) => group.key === "needs")?.rows[0];
  };

  /** The worker pod's and Deployment's Connections drew checkout-db as fine
   *  while the Secret's own tab said the key is not there. */
  it("marks a needed object that lacks the key on the user's side as on the object's", () => {
    expect(needsOf(false)?.missingKeys).toEqual([
      { key: "DB_PASSWORD", optional: false, from: "Secret" },
    ]);
    expect(needsOf(false)?.missingKeys).toEqual(usedByOf(false)?.missingKeys);
    expect(needsOf(null)?.missingKeys).toBeUndefined();
  });

  const absentTls = ref("Secret", "argocd-repo-server-tls", null, "missing");
  const tlsDrawn = (usages: Usage[]) => {
    const server = ref("Deployment", "argocd-repo-server");
    const row = connectionGroups(
      connections(server, [
        { from: server, to: absentTls, relation: { verb: "uses", usages } },
      ]),
      t
    ).find((group) => group.key === "needs")?.rows[0];
    return row && rowExistence(row, t);
  };

  /** argocd-repo-server, 5/5 Ready, drew its absent argocd-repo-server-tls
   *  in red under Needs to run: the volume says `optional: true`. Fails if
   *  an optional mount, unmounted volume or envFrom is drawn broken, or if
   *  one required use beside them is let off. */
  it("explains that a pod can start without a missing object only when every use is optional", () => {
    const optional = { ...mount, optional: true };
    const notPresent = {
      existence: describeExistence(absentTls, t),
      missing: true,
      optionalNote: "optional, so the pod starts without it",
    };
    expect(tlsDrawn([optional])).toEqual(notPresent);
    expect(
      tlsDrawn([
        { how: "unmounted", volume: "tls", projected: false, optional: true },
        { how: "envFrom", container: "app", optional: true },
      ])
    ).toEqual(notPresent);
    const required = {
      existence: describeExistence(absentTls, t),
      missing: true,
      optionalNote: null,
    };
    expect(tlsDrawn([optional, mount])).toEqual(required);
    expect(tlsDrawn([optional, { how: "imagePullSecret" }])).toEqual(required);
  });
});

describe("what a claim is bound to", () => {
  const claim = ref("PersistentVolumeClaim", "asks");
  const bound = (existence: ObjectRef["existence"]) => {
    const volume = {
      ...ref("PersistentVolume", "pv-gone", null, existence),
      namespace: null,
    };
    const group = connectionGroups(
      connections(claim, [
        { from: claim, to: volume, relation: { verb: "binds" } },
      ]),
      t
    ).find((each) => each.key === "binds");
    const [row] = group!.rows;
    return describeExistence(row.object!, t, row.verifiable ?? false);
  };

  /**
   * Live, asks-for-volume's page said pv-that-is-not-there does not exist
   * while Connections drew it as a plain link. Fails if a missing volume is
   * said to be missing "in this namespace", which a volume is never in, or a
   * volume the cluster would not tell about reads as one it has.
   */
  it("says a missing volume does not exist, and an unread one is not checked", () => {
    expect(bound("missing")).toBe("does not exist");
    expect(bound("notChecked")).toBe("not checked");
    expect(bound("present")).toBeNull();
  });
});

describe("a governing edge says which query reached it", () => {
  const budget = (): ObjectRef =>
    ref("PodDisruptionBudget", "expr-demo", {
      kind: "budget",
      minAvailable: "1",
      maxUnavailable: null,
      disruptionsAllowed: 1,
      currentHealthy: 2,
      desiredHealthy: 1,
      expectedPods: 2,
      conditions: [],
      cannotAllow: false,
    });

  it("prints the set-based form rather than the half of it that fits a map", () => {
    /** A budget names no workload. The selector is the only statement of why
     *  it applies here, and a `matchExpressions` one printed as `app=` — or
     *  as nothing — is a partial truth about which pods it will refuse to
     *  let go. */
    const subject = ref("Deployment", "expr-demo");
    const groups = connectionGroups(
      connections(subject, [
        {
          from: budget(),
          to: subject,
          relation: {
            verb: "governs",
            selector: "app in (expr-demo),track notin (canary)",
          },
        },
      ]),
      t
    );

    const row = groups.find((group) => group.key === "governs")?.rows[0];
    expect(row?.label).toBe("Disruption budget");
    expect(row?.ways).toEqual([
      "selects app in (expr-demo),track notin (canary)",
    ]);
  });

  /**
   * Lena's pod Links tab read "cart matched app=cart" beside a Service line
   * saying "выбирает app=cart". Fails if the budget's selector line is
   * written in English on a Russian screen.
   */
  it("says the selector in the reader's language", () => {
    const ru: T = (section, key, values) =>
      translate("ru", section, key, values);
    const pod = ref("Pod", "cart-1");
    const groups = connectionGroups(
      connections(pod, [
        {
          from: budget(),
          to: pod,
          relation: { verb: "governs", selector: "app=cart" },
        },
      ]),
      ru
    );

    expect(
      groups.find((group) => group.key === "governs")?.rows[0].ways
    ).toEqual(["выбирает app=cart"]);
  });

  it("keeps naming the far end where it is not the subject", () => {
    /** On a node, one budget covers one pod, and which pod is the whole
     *  question a drain asks. The selector joins that line, it does not
     *  replace it. */
    const node: ObjectRef = {
      kind: "Node",
      name: "server-0",
      namespace: null,
      existence: "present",
      facts: null,
    };
    const groups = connectionGroups(
      connections(node, [
        {
          from: budget(),
          to: pod("expr-demo-a", true),
          relation: { verb: "governs", selector: "app in (expr-demo)" },
        },
      ]),
      t
    );

    expect(
      groups.find((group) => group.key === "governs")?.rows[0].ways
    ).toEqual(["protects Pod expr-demo-a", "selects app in (expr-demo)"]);
  });
});

describe("a node, which is the same edge read from the other end", () => {
  const node = (podCapacity: number | null = 110): ObjectRef => ({
    kind: "Node",
    name: "server-0",
    namespace: null,
    existence: "present",
    facts: {
      kind: "node",
      schedulable: true,
      podCapacity,
      cpu: "4",
      memory: "8Gi",
    },
  });

  const placed = (name: string, namespace: string): ConnectionEdge => ({
    from: { ...pod(name, true), namespace },
    to: node(),
    relation: { verb: "runsOn" },
  });

  it("lists the pods on it, in every namespace, labelled by the one they are in", () => {
    /** The defect this closes: the command defaulted a missing namespace to
     *  `default`, so a Node answered with one namespace's pods and would
     *  have drawn that as the whole answer. */
    const groups = connectionGroups(
      connections(node(), [
        placed("log-demo-a", "k8s-gui-test"),
        placed("coredns-x", "kube-system"),
        placed("log-demo-b", "k8s-gui-test"),
      ]),
      t
    );

    const here = groups.find((group) => group.key === "placed");
    expect(here?.title).toBe("What runs here");
    // Sorted by namespace, and the label written once per namespace.
    expect(here?.rows.map((row) => [row.label, row.object?.name])).toEqual([
      ["k8s-gui-test", "log-demo-a"],
      ["", "log-demo-b"],
      ["kube-system", "coredns-x"],
    ]);
    expect(here?.caption).toBe(
      "3 pods across 2 namespaces, of the 110 this node will take · 4 CPU · 8Gi"
    );
  });

  /**
   * A Node's and a workload's Connections drew a crash-looping pod caught
   * between crashes as a plain Running, where the Pods list says it is up
   * between crashes. Fails if the row drops what the list says, or says it
   * of a pod whose last exit is past the loop's window.
   */
  it("says a pod is up between crashes where the Pods list does", () => {
    const at = (secondsAgo: number): ConnectionEdge => ({
      from: {
        ...pod("checkout-wz5f8", false),
        facts: {
          kind: "pod",
          phase: "Running",
          display: "Running",
          ready: false,
          loopingUntil: new Date(
            Date.now() + CRASH_LOOP_WINDOW_MS - secondsAgo * 1000
          ).toISOString(),
          exitUnreported: false,
        },
      },
      to: node(),
      relation: { verb: "runsOn" },
    });
    const detail = (edge: ConnectionEdge) =>
      connectionGroups(connections(node(), [edge]), t).find(
        (group) => group.key === "placed"
      )?.rows[0].detail;
    expect(detail(at(5))).toBe("Running · up between crashes");
    expect(detail(at(3600))).toBe("Running");
  });

  /**
   * Sam's checkout pod with fifteen restarts read plain Running while the
   * kubelet reported no last exit. Fails if Connections calls such a pod
   * Running and nothing more, or says it of one never restarted.
   */
  it("says a restarted pod's last exit was not reported where the kubelet gave none", () => {
    const placedPod = (exitUnreported: boolean): ConnectionEdge => ({
      from: {
        ...pod("checkout-fwk7g", true),
        facts: {
          kind: "pod",
          phase: "Running",
          display: "Running",
          ready: true,
          loopingUntil: null,
          exitUnreported,
        },
      },
      to: node(),
      relation: { verb: "runsOn" },
    });
    const detail = (edge: ConnectionEdge) =>
      connectionGroups(connections(node(), [edge]), t).find(
        (group) => group.key === "placed"
      )?.rows[0].detail;
    expect(detail(placedPod(true))).toBe("Running · last exit not reported");
    expect(detail(placedPod(false))).toBe("Running");
  });

  /** The tally was an English template literal under a Russian title. */
  it("counts the pods on it in the reader's language", () => {
    const ru: T = (section, key, values) =>
      translate("ru", section, key, values);
    const groups = connectionGroups(
      connections(node(), [
        placed("log-demo-a", "k8s-gui-test"),
        placed("coredns-x", "kube-system"),
      ]),
      ru
    );
    expect(groups.find((group) => group.key === "placed")?.caption).toContain(
      "2 пода в 2 пространствах имён, из 110 возможных на этом узле"
    );
  });

  it("says cordoned rather than drawing the room as available", () => {
    const cordoned: ObjectRef = {
      ...node(),
      facts: {
        kind: "node",
        schedulable: false,
        podCapacity: 110,
        cpu: "4",
        memory: "8Gi",
      },
    };
    const groups = connectionGroups(
      connections(cordoned, [placed("log-demo-a", "k8s-gui-test")]),
      t
    );
    expect(groups.find((group) => group.key === "placed")?.caption).toContain(
      "cordoned"
    );
  });

  it("still reads a pod's own page outwards", () => {
    /** One verb, two directions, and the pod page must not start listing
     *  itself under "What runs here". */
    const groups = connectionGroups(
      connections(ref("Pod", "log-demo-a"), [
        {
          from: ref("Pod", "log-demo-a"),
          to: node(),
          relation: { verb: "runsOn" },
        },
      ]),
      t
    );
    const placement = groups.find((group) => group.key === "placement");
    expect(placement?.title).toBe("Runs on");
    expect(placement?.rows[0].object?.name).toBe("server-0");
    expect(placement?.rows[0].detail).toBe("4 CPU · 8Gi");
  });
});

describe("what the Service publishes", () => {
  /**
   * The defect this replaced. A pod draining is `serving: true, ready: false`
   * and is exactly the address kube-proxy falls back to when nothing ready is
   * left — so a Service down to one of them is a rolling restart, not an
   * outage. Would break the moment the last hop goes back to counting `Ready`.
   */
  it("reads a draining endpoint as draining rather than as an outage", () => {
    const deployment = ref("Deployment", "draining-demo");
    const svc = service("draining-demo", "app=draining-demo");
    const path = trafficChains(
      connections(
        deployment,
        [
          {
            from: svc,
            to: deployment,
            relation: { verb: "selects", selector: "app=draining-demo" },
          },
        ],
        [],
        [],
        [
          publishes(
            "draining-demo",
            { ready: 0, draining: 1 },
            {
              endpoints: [
                endpointOf("draining-demo-a", {
                  ready: false,
                  serving: true,
                  terminating: true,
                }),
              ],
            }
          ),
        ]
      ),
      t
    )[0];

    expect(path.broken).toBe(false);
    const last = path.hops[path.hops.length - 1];
    if (last.at !== "published") throw new Error("expected the published hop");
    expect(last.tone).toBe("warn");
    expect(last.summary).toContain("1 draining");
    expect(last.summary).toContain("still taking traffic");
    expect(last.summary).not.toContain("not ready");
  });

  /**
   * The case worth building the whole thing for: a healthy selector, healthy
   * pods, a green everything, and no traffic. The reason is derived from two
   * things the app already holds — the `targetPort` the Service asks for and
   * the port names the containers declare — so it is named rather than left
   * as "it does not work".
   */
  it("names the port a Service asks for that no container declares", () => {
    const said = describeStop(
      {
        reason: "publishesNothing",
        service: service("named-port-demo", "app=named-port-demo"),
        selector: "app=named-port-demo",
        pods: 2,
        readyPods: 2,
        unnamedPorts: ["http"],
      },
      t
    );

    expect(said.title).toBe("This Service publishes no endpoint");
    expect(said.note).toContain("2 pods match its selector");
    expect(said.note).toContain("all of them are Ready");
    expect(said.note).toContain("targetPort: http");
    expect(said.note).toContain("Name the port in the container");
  });

  /**
   * topology-demo: Pending, no node, no address, an empty slice. The note
   * told the reader to debug a readiness probe on running pods. Fails if
   * the reason the backend read stops choosing the sentence.
   */
  it("says pods with no node are unscheduled, not failing a probe", () => {
    const stop = (why: NotServing): ChainStop => ({
      reason: "noneReady",
      service: service("topology-demo", "app=topology-demo"),
      selector: "app=topology-demo",
      pods: 2,
      why,
      cause: null,
    });
    const pending = describeStop(stop("unscheduled"), t).note;
    expect(pending).toContain("Pending with no node");
    expect(pending).not.toContain("readiness probe");
    expect(describeStop(stop("failingReadiness"), t).note).toContain(
      "readiness probe"
    );

    const notes = (
      [
        "unscheduled",
        "starting",
        "crashLooping",
        "terminating",
        "failingReadiness",
        "finished",
        "mixed",
        "other",
        "inSlices",
      ] satisfies NotServing[]
    ).map((why) => describeStop(stop(why), t).note);
    expect(new Set(notes).size).toBe(notes.length);
    for (const note of notes) expect(note).not.toContain("list page");
  });
  /**
   * Lena read "трафик отклоняется, пока они работают" (refused while they
   * run) and "Что получила проверка" as machine Russian. Fails if either
   * comes back.
   */
  it("says in Russian that traffic is refused until the pods are ready", () => {
    const ru: T = (section, key, values) =>
      translate("ru", section, key, values);
    const note = describeStop(
      {
        reason: "noneReady",
        service: service("unready-demo", "app=unready-demo"),
        selector: "app=unready-demo",
        pods: 2,
        why: "failingReadiness",
        cause: null,
      },
      ru
    ).note;
    expect(note).toContain("трафик отклоняется, пока они не готовы.");
    expect(note).toContain(
      "Почему проверка не проходит, видно в событиях подов."
    );
  });

  /** Three stops about routes were English literals, so a Russian screen
   *  printed "gwtest-edge does not accept this route" in English. */
  it("words every route stop through the catalogue", () => {
    const keyed: T = (section, key) => `${String(section)}.${String(key)}`;
    const stops: ChainStop[] = [
      {
        reason: "routeNotAccepted",
        route: ref("HTTPRoute", "r"),
        gateway: ref("Gateway", "g"),
        conditionReason: "NotAllowedByListeners",
        message: "no",
      },
      {
        reason: "routeRefsUnresolved",
        route: ref("HTTPRoute", "r"),
        conditionReason: "RefNotPermitted",
        message: null,
      },
      {
        reason: "routeRefsUnresolved",
        route: ref("HTTPRoute", "r"),
        conditionReason: "BackendNotFound",
        message: null,
      },
      {
        reason: "gatewayMissing",
        route: ref("HTTPRoute", "r"),
        gateway: ref("Gateway", "g"),
        listenerSet: null,
      },
    ];
    // A missing parent is worded by the one function the Routes trace
    // words it with, from that catalogue section.
    for (const stop of stops) {
      const said = describeStop(stop, keyed);
      expect(said.title).toMatch(/^(nav\.stop|empty\.gw)/);
      expect(said.note).toMatch(/^(nav\.stop|empty\.gw)/);
    }
    expect(describeStop(stops[1], keyed).title).toBe(
      "nav.stopRefNotPermittedTitle"
    );
    expect(describeStop(stops[2], keyed).title).toBe(
      "nav.stopRefUnresolvedTitle"
    );
  });

  /** And it declines to explain what it cannot see. A pod missing from every
   *  slice for a reason nothing states gets no invented cause. */
  it("says only what it holds when the reason is not derivable", () => {
    const said = describeStop(
      {
        reason: "publishesNothing",
        service: service("mystery", "app=mystery"),
        selector: "app=mystery",
        pods: 1,
        readyPods: 1,
        unnamedPorts: [],
      },
      t
    );

    expect(said.note).toContain("These objects do not say why");
    expect(said.note).not.toContain("targetPort");
  });

  /**
   * The app reads EndpointSlices now, so nothing may name them as unread. A
   * page saying "the app does not look at this" beside a list drawn from it
   * is worse than the gap it replaced.
   */
  it("never names EndpointSlice as a kind it did not look at", () => {
    const groups = connectionGroups(
      connections(
        ref("Service", "log-demo"),
        [],
        [],
        [
          {
            kind: "EndpointSlice",
            why: { says: "volumeMountsNotRead" },
          },
        ]
      ),
      t
    );

    const unasked = groups.find((group) => group.key === "unasked");
    expect(unasked?.rows.map((row) => row.label)).not.toContain("Endpoints");
    expect(unasked?.rows[0].label).toBe("EndpointSlice");
  });
});

/**
 * The route from a pod to the object whose replica count it is one of.
 *
 * A pod is not scalable and gets no Scale control anywhere. What it gets is
 * a chain that says which of its two owners is worth opening, and that is
 * the only place in the app where the answer to "where do I set the count"
 * is a link rather than a control.
 */
describe("where a pod's replica count is really set", () => {
  const owns = (from: ObjectRef, to: ObjectRef): ConnectionEdge => ({
    from,
    to,
    relation: { verb: "owns", controller: true },
  });

  const ownerRows = (subject: ObjectRef, edges: ConnectionEdge[]) =>
    connectionGroups(connections(subject, edges), t).find(
      (group) => group.key === "owners"
    )?.rows ?? [];

  it("marks the top of the chain, not the revision under it", () => {
    const pod = ref("Pod", "crash-demo-c688f57cf-abcde");
    const rs = ref("ReplicaSet", "crash-demo-c688f57cf");
    const deployment = ref("Deployment", "crash-demo");
    const rows = ownerRows(pod, [owns(rs, pod), owns(deployment, rs)]);

    expect(rows[0].object?.name).toBe("crash-demo-c688f57cf");
    expect(rows[0].detail ?? "").not.toContain("replica count");
    expect(rows[1].object?.name).toBe("crash-demo");
    expect(rows[1].detail).toContain("the replica count is set here");
  });

  /**
   * hello-web's pod said "the replica count is set here" under the
   * Autoscaling row naming the HPA that scales it, while the Deployment page
   * said the HPA sets it. Fails if the chain stops asking the autoscalers.
   */
  it("names the autoscaler aimed at the top of the chain as what sets the count", () => {
    const pod = ref("Pod", "hello-web-5966d9b889-7nvr5");
    const rs = ref("ReplicaSet", "hello-web-5966d9b889");
    const deployment = ref("Deployment", "hello-web");
    const hpa = ref("HorizontalPodAutoscaler", "hello-web", {
      kind: "autoscaler",
      uid: "hpa-uid",
      minReplicas: 1,
      maxReplicas: 2,
      currentReplicas: 1,
      desiredReplicas: 1,
      metrics: [],
      conditions: [],
      lastScaleTime: null,
    });
    const rows = ownerRows(pod, [
      owns(rs, pod),
      owns(deployment, rs),
      {
        from: hpa,
        to: deployment,
        relation: { verb: "governs", selector: null },
      },
    ]);

    expect(rows[1].detail).toContain(
      "the replica count is set by HorizontalPodAutoscaler hello-web"
    );
    expect(rows[1].detail).not.toContain("set here");
  });

  /** An unread autoscaler list is not "no autoscaler". Fails if the clause claims the count is set here regardless. */
  it("does not claim the count is set here when autoscalers were not read", () => {
    const pod = ref("Pod", "hello-web-5966d9b889-7nvr5");
    const deployment = ref("Deployment", "hello-web");
    const rows =
      connectionGroups(
        connections(
          pod,
          [owns(deployment, pod)],
          [],
          [
            {
              kind: "HorizontalPodAutoscaler",
              why: {
                says: "unanswered",
                version: "autoscaling/v2",
                said: "forbidden",
              },
            },
          ]
        ),
        t
      ).find((group) => group.key === "owners")?.rows ?? [];

    expect(rows[0].detail).toContain(
      "the replica count is set here unless an autoscaler sets it"
    );
  });

  it("says it of a StatefulSet's pod too — one hop is the whole chain", () => {
    const pod = ref("Pod", "stateful-demo-0");
    const set = ref("StatefulSet", "stateful-demo");
    const rows = ownerRows(pod, [owns(set, pod)]);

    expect(rows[0].detail).toContain("the replica count is set here");
  });

  /**
   * An OpenKruise StatefulSet is not the apps/v1 kind its name says, and its
   * page has no Scale control. Judged by the name, the clause sent the
   * reader to one.
   */
  it("stays quiet where the top of the chain is a namesake from another group", () => {
    const pod = ref("Pod", "kruise-db-0");
    const set = { ...ref("StatefulSet", "kruise-db"), group: "apps.kruise.io" };
    const builtIn = { ...ref("StatefulSet", "db"), group: "apps" };

    expect(ownerRows(pod, [owns(set, pod)])[0].detail ?? "").not.toContain(
      "replica count"
    );
    expect(ownerRows(pod, [owns(builtIn, pod)])[0].detail).toContain(
      "the replica count is set here"
    );
  });

  /**
   * A DaemonSet has no replica count to set, and a Job's parallelism is not
   * one either. Pointing at them would send the reader to a page with no
   * control on it.
   */
  it("stays quiet where the top of the chain cannot be scaled", () => {
    const pod = ref("Pod", "node-agent-xk29f");
    const ds = ref("DaemonSet", "node-agent");
    const rows = ownerRows(pod, [owns(ds, pod)]);

    expect(rows[0].detail ?? "").not.toContain("replica count");
  });

  /**
   * The owner row said "Stalled · 0/2 готовы" in a Russian tab, the app's own
   * verdict in the cluster's language. Fails if the row goes back to the code.
   */
  it("words an owner's rollout verdict in the reader's language", () => {
    const ru: T = (section, key, values) =>
      translate("ru", section, key, values);
    const pod = ref("Pod", "crash-demo-c688f57cf-abcde");
    const deployment = ref("Deployment", "crash-demo", {
      kind: "workload",
      replicas: 2,
      readyReplicas: 0,
      rollout: { state: "stalled", message: null, serving: 0 },
      revision: null,
      current: null,
      podsRefused: null,
    });
    const rows =
      connectionGroups(connections(pod, [owns(deployment, pod)]), ru).find(
        (group) => group.key === "owners"
      )?.rows ?? [];
    expect(rows[0].detail).toContain("Застрял · готово 0 из 2");
    expect(rows[0].detail).not.toContain("Stalled");
  });

  /** A Russian Connections tab labelled its children "Revisions" and "Runs". */
  it("labels a Deployment's revisions in the reader's language", () => {
    const ru: T = (section, key, values) =>
      translate("ru", section, key, values);
    const deployment = ref("Deployment", "crash-demo");
    const rs = ref("ReplicaSet", "crash-demo-c688f57cf");
    const rows =
      connectionGroups(connections(deployment, [owns(deployment, rs)]), ru)
        .find((group) => group.key === "owners")
        ?.rows.filter((row) => row.object?.kind === "ReplicaSet") ?? [];
    expect(rows.map((row) => row.label)).toEqual(["Ревизии"]);
  });

  /**
   * root-web's Connections tab listed its ReplicaSet as "revision 1 (current)
   * · 0 pods" while Pod Security refused every pod of it. Fails if a row
   * whose status reports the refusal does not say it, or one without does.
   */
  it("says on a revision's row that the API server refuses its pods", () => {
    const deployment = ref("Deployment", "root-web");
    const revision = (podsRefused: string | null) => ({
      ...ref("ReplicaSet", "root-web-7d9"),
      facts: {
        kind: "workload" as const,
        replicas: 0,
        readyReplicas: 0,
        rollout: null,
        revision: "1",
        current: true,
        podsRefused,
      },
    });
    const rowOf = (podsRefused: string | null) =>
      connectionGroups(
        connections(deployment, [owns(deployment, revision(podsRefused))]),
        t
      )
        .flatMap((group) => group.rows)
        .find((row) => row.object?.kind === "ReplicaSet");
    expect(
      rowOf(
        'pods "root-web-7d9-x" is forbidden: violates PodSecurity "restricted:latest": runAsNonRoot != true (pod or container "app" must set securityContext.runAsNonRoot=true)'
      )?.refused
    ).toBe("Pod Security restricted refuses its pods: 1 check fails");
    expect(rowOf(null)?.refused).toBeUndefined();
  });
});

describe("a list the cluster refused", () => {
  const pod = (): ResourceConnections => ({
    subject: {
      kind: "Pod",
      name: "shell-demo",
      namespace: "shop",
      existence: "present",
      facts: null,
    },
    edges: [],
    stops: [],
    published: [],
    notLookedAt: [],
  });

  /**
   * "No Service selects this pod" is a statement about the cluster, and it is
   * only ours to make about a list that answered. With Services unread it is
   * the app reporting its own blind spot as a fact, which is the failure this
   * whole module is organised against.
   */
  it("says nothing about Services nobody was allowed to read", () => {
    const conns = pod();
    conns.notLookedAt = [
      {
        kind: "Service",
        why: {
          says: "unanswered",
          version: "v1",
          said: "services is forbidden: User cannot list resource",
        },
      },
    ];
    expect(chainSilence(conns, t)).toBeNull();
  });

  it("still says so when the Services really were read", () => {
    expect(chainSilence(pod(), t)).not.toBeNull();
  });
});

describe("chainBlindSpots", () => {
  const refused =
    'httproutes.gateway.networking.k8s.io is forbidden: User "marco" cannot list resource "httproutes" at the cluster scope';
  const unread = (
    kind: string,
    why: ResourceConnections["notLookedAt"][number]["why"]
  ) => ({ kind, why });

  /**
   * Marco's chain to checkout-api drew the Service alone and said nothing
   * of the HTTPRoute in front of it, which his token could not list across
   * namespaces. Fails if a route kind read in one namespace, or not read at
   * all, stops being named beside the chain with the cluster's own words.
   */
  it("names a route kind read in one namespace and one not read at all", () => {
    const conns = connections(
      service("checkout-api", "app=checkout"),
      [],
      [],
      [
        unread("HTTPRoute", {
          says: "namespaceOnly",
          version: "gateway.networking.k8s.io/v1",
          namespace: "team-checkout",
          said: refused,
        }),
        unread("GRPCRoute", {
          says: "unanswered",
          version: "gateway.networking.k8s.io/v1",
          said: refused,
        }),
        unread("HorizontalPodAutoscaler", {
          says: "unanswered",
          version: "autoscaling/v2",
          said: refused,
        }),
      ]
    );
    expect(chainBlindSpots(conns, t)).toEqual([
      {
        kind: "HTTPRoute",
        words:
          "HTTPRoute was read in team-checkout only, so one in another namespace that routes here is not drawn.",
        said: refused,
      },
      {
        kind: "GRPCRoute",
        words: "GRPCRoute was not read, so one that routes here is not drawn.",
        said: refused,
      },
    ]);
  });

  /** Fails if a kind read whole, which leaves notLookedAt empty, is said to be missing. */
  it("says nothing when every way in was read", () => {
    expect(
      chainBlindSpots(connections(service("checkout-api", "app=x"), []), t)
    ).toEqual([]);
  });

  /** Fails if the "Not looked at" row loses the namespace the routes were read in. */
  it("words a read in one namespace with the namespace it covered", () => {
    expect(
      unreadWhy(
        {
          says: "namespaceOnly",
          version: "gateway.networking.k8s.io/v1",
          namespace: "team-checkout",
          said: refused,
        },
        t
      )
    ).toContain("only team-checkout was read");
  });
});

describe("connections read the same from both ends", () => {
  const deployment = ref("Deployment", "log-demo");
  const replicas = ref("ReplicaSet", "log-demo-84c4d9749c");
  const running = pod("log-demo-84c4d9749c-c7s72", true);
  const front = service("log-demo", "app=log-demo");
  const ingress = ref("Ingress", "log-demo");
  const selects = { verb: "selects", selector: "app=log-demo" } as const;
  const routes = {
    verb: "routes",
    host: "logs.k8s-gui.test",
    path: "/",
    pathType: "Prefix",
    port: "80",
    tls: false,
  } as const;
  const names = (conns: ResourceConnections, group: string) =>
    connectionGroups(conns, t)
      .find((g) => g.key === group)
      ?.rows.map((row) => `${row.object?.kind}/${row.object?.name}`);

  /**
   * Sam's Service log-demo listed Deployment log-demo while the Deployment's
   * Connections had no Service row. Fails if either end stops naming the other.
   */
  it("names the Service on the Deployment that the Service names", () => {
    const fromService = connections(front, [
      { from: front, to: running, relation: selects },
      {
        from: replicas,
        to: running,
        relation: { verb: "owns", controller: true },
      },
      {
        from: deployment,
        to: replicas,
        relation: { verb: "owns", controller: true },
      },
      { from: ingress, to: front, relation: routes },
    ]);
    const fromDeployment = connections(deployment, [
      { from: front, to: deployment, relation: selects },
      { from: ingress, to: front, relation: routes },
      { from: deployment, to: running, relation: selects },
    ]);

    expect(names(fromService, "answers")).toEqual(["Deployment/log-demo"]);
    expect(names(fromDeployment, "reached")).toEqual([
      "Service/log-demo",
      "Ingress/log-demo",
    ]);
  });

  /**
   * Sam's Service log-demo Connections listed only its Deployment while its
   * Delete dialog named the Ingresses routing to it. Fails if the tab drops them.
   */
  it("names on a Service every Ingress and route its Delete dialog leaves behind", () => {
    const canary = ref("Ingress", "promo-nginx-canary");
    const http = ref("HTTPRoute", "log-demo");
    const fromService = connections(front, [
      { from: front, to: running, relation: selects },
      { from: ingress, to: front, relation: routes },
      { from: canary, to: front, relation: routes },
      {
        from: http,
        to: front,
        relation: {
          verb: "ruleRoutes",
          paths: ["/"],
          hostnames: ["logs.k8s-gui.test"],
          port: null,
          weight: null,
        },
      },
    ]);

    const routed = [
      "Ingress/log-demo",
      "Ingress/promo-nginx-canary",
      "HTTPRoute/log-demo",
    ];
    expect(names(fromService, "routed")).toEqual(routed);
    expect(
      dependentsOf(fromService, t).map(
        ({ object }) => `${object.kind}/${object.name}`
      )
    ).toEqual(routed);
  });

  /** A Service with no pods behind it names nothing on a workload it does not select, and the group says it read and found none. */
  it("names no Service where none selects the workload", () => {
    const rows =
      connectionGroups(connections(deployment, []), t).find(
        (g) => g.key === "reached"
      )?.rows ?? [];
    expect(rows.map((row) => row.object)).toEqual([null]);
    expect(rows[0].detail).toBe(
      "none: no Service, Ingress or route in k8s-gui-test sends traffic to these pods"
    );
  });
});

/**
 * Marco's checkout-api listed only "Not looked at: Disruption budget": the
 * groups it read and found empty simply vanished, the way an unread group
 * does. A group read empty says so; one whose read failed stays absent.
 */
describe("a group read and found empty", () => {
  const checkoutApi = service("checkout-api", "app=checkout-api,track=stable");
  const group = (conns: ResourceConnections, key: string) =>
    connectionGroups(conns, t).find((g) => g.key === key);

  /** Fails if an empty answer and an unasked one look the same again. */
  it("says none where it read, and nothing where the read failed", () => {
    expect(group(connections(checkoutApi, []), "answers")?.rows[0].detail).toBe(
      "none: no pod in k8s-gui-test carries this Service's selector"
    );
    expect(group(connections(checkoutApi, []), "routed")?.rows[0].detail).toBe(
      "none: no Ingress or route in k8s-gui-test sends traffic to this address"
    );
    const podsRefused = connections(
      checkoutApi,
      [],
      [],
      [
        {
          kind: "Pod",
          why: { says: "unanswered", version: "v1", said: "forbidden" },
        },
      ]
    );
    expect(group(podsRefused, "answers")).toBeUndefined();
    expect(group(podsRefused, "unasked")?.rows.map((row) => row.key)).toEqual([
      "Pod",
    ]);
  });

  /** A Service with no selector picks no pod by design; saying none carry it would invent a selector. */
  it("says nothing of pods behind a Service with no selector", () => {
    expect(
      group(connections(service("external", null), []), "answers")
    ).toBeUndefined();
  });

  /** The workload's governors: fails if "nothing acts on this" is said over an unread autoscaler list. */
  it("says nothing governs a workload only where the governors were read", () => {
    const web = ref("Deployment", "web");
    expect(group(connections(web, []), "governs")?.rows[0].detail).toBe(
      "none: no autoscaler or disruption budget in k8s-gui-test acts on this"
    );
    expect(
      group(
        connections(
          web,
          [],
          [],
          [
            {
              kind: "HorizontalPodAutoscaler",
              why: {
                says: "unanswered",
                version: "autoscaling/v2",
                said: "forbidden",
              },
            },
          ]
        ),
        "governs"
      )
    ).toBeUndefined();
  });

  /** Dana's Deployment and Service pages named no unread policies while the pod's did. */
  it("words the policies left to each pod's own tab", () => {
    const rows =
      group(
        connections(
          ref("Deployment", "log-demo"),
          [],
          [],
          [{ kind: "NetworkPolicy", why: { says: "policiesOnPodTabs" } }]
        ),
        "unasked"
      )?.rows ?? [];
    expect(rows[0].detail).toBe(
      "Connections does not read the policies that select the pods here; each pod's NetworkPolicies tab does"
    );
  });
});

describe("what a delete leaves pointing at the object", () => {
  const config = ref("ConfigMap", "app-config");
  const web = ref("Deployment", "web");
  const conns = (edges: ConnectionEdge[]): ResourceConnections => ({
    subject: config,
    edges,
    stops: [],
    published: [],
    notLookedAt: [],
  });

  /**
   * A pod or workload reading the ConfigMap stays and fails its next start.
   * Fails if a reader is dropped, or named twice for two ways it reads.
   */
  it("names each reader once, with every way it reads", () => {
    const env: Usage = {
      how: "env",
      container: "app",
      name: "APP_MESSAGE",
      key: "app.conf",
      optional: false,
      keyPresent: true,
    };
    const found = dependentsOf(
      conns([
        { from: web, to: config, relation: { verb: "uses", usages: [env] } },
        {
          from: web,
          to: config,
          relation: {
            verb: "uses",
            usages: [{ how: "envFrom", container: "app", optional: false }],
          },
        },
      ]),
      t
    );
    expect(found.map((dependent) => dependent.object.name)).toEqual(["web"]);
    expect(found[0].ways).toHaveLength(2);
  });

  /**
   * An autoscaler names its target, so it breaks; a budget matched labels
   * and an owner is the cascade's. Fails if either of the last two is named.
   */
  it("names an autoscaler aimed at it, and not a budget or an owner", () => {
    const deployment = ref("Deployment", "web");
    const found = dependentsOf(
      {
        ...conns([
          {
            from: ref("HorizontalPodAutoscaler", "web"),
            to: deployment,
            relation: { verb: "governs", selector: null },
          },
          {
            from: ref("PodDisruptionBudget", "web"),
            to: deployment,
            relation: { verb: "governs", selector: "app=web" },
          },
          {
            from: deployment,
            to: ref("ReplicaSet", "web-1"),
            relation: { verb: "owns", controller: true },
          },
        ]),
        subject: deployment,
      },
      t
    );
    expect(found.map((dependent) => dependent.object.kind)).toEqual([
      "HorizontalPodAutoscaler",
    ]);
  });

  /**
   * Deleting a bound PersistentVolume leaves its claim Lost, and the dialog
   * named nothing: a volume's graph draws the claim from the volume's side.
   * Fails if the claim it is bound to is not named, or its class is, or a
   * claim the cluster no longer has.
   */
  it("names the claim a volume is bound to, and not its class or a claim that is gone", () => {
    const volume = ref("PersistentVolume", "pv-data");
    const bound = (to: ObjectRef): ResourceConnections => ({
      ...conns([
        { from: volume, to, relation: { verb: "binds" } },
        {
          from: volume,
          to: ref("StorageClass", "fast"),
          relation: { verb: "binds" },
        },
      ]),
      subject: volume,
    });
    const named = (to: ObjectRef) =>
      dependentsOf(bound(to), t).map(({ object }) => object.name);
    expect(named(ref("PersistentVolumeClaim", "data-db-0"))).toEqual([
      "data-db-0",
    ]);
    expect(
      named(ref("PersistentVolumeClaim", "data-db-0", null, "notChecked"))
    ).toEqual(["data-db-0"]);
    expect(
      named(ref("PersistentVolumeClaim", "data-db-0", null, "missing"))
    ).toEqual([]);
  });

  /**
   * A policy and a budget match labels and name no object. Fails if the
   * delete dialog warns of references unchecked in a refused list of
   * either, or stops warning of a kind that does name its target.
   */
  it("warns of no unchecked reference in a kind that names no object", () => {
    const refused = (kind: string, version: string): UnexploredKind => ({
      kind,
      why: { says: "unanswered", version, said: "forbidden" },
    });
    expect(
      referencesUnread({
        ...conns([]),
        notLookedAt: [
          refused("NetworkPolicy", "networking.k8s.io/v1"),
          refused("PodDisruptionBudget", "policy/v1"),
          refused("Ingress", "networking.k8s.io/v1"),
          { kind: "NetworkPolicy", why: { says: "policiesOnPodTabs" } },
        ],
      })
    ).toEqual(["Ingress"]);
  });
});

describe("a Links tab in Russian", () => {
  const ru: T = (section, key, values) => translate("ru", section, key, values);

  /**
   * Lena read "1Gi" on a pod's storage row beside "2 ГиБ" on the node page,
   * "ClusterIP · None (headless)" half in English, and "Бюджет простоя" for
   * what the drain dialog calls бюджет прерываний. Fails if any of the three
   * comes back.
   */
  it("spells a size, a headless Service and a disruption budget as the rest of the app does", () => {
    useLocaleStore.setState({ choice: "ru" });
    try {
      const subject = ref("Pod", "stateful-demo-0");
      const headless = service("stateful-demo", "app=stateful-demo");
      const rows = connectionGroups(
        connections(subject, [
          {
            from: subject,
            to: ref("PersistentVolumeClaim", "data-stateful-demo-0", {
              kind: "claim",
              phase: "Bound",
              capacity: "1Gi",
              storageClass: "local-path",
            }),
            relation: {
              verb: "uses",
              usages: [
                {
                  how: "mount",
                  container: "nginx",
                  path: "/usr/share/nginx/html",
                  readOnly: false,
                  subPath: null,
                  volume: "data",
                  projected: false,
                  optional: false,
                },
              ],
            },
          },
          {
            from: {
              ...headless,
              facts: { ...headless.facts, clusterIp: "None" } as ObjectFacts,
            },
            to: subject,
            relation: { verb: "selects", selector: "app=stateful-demo" },
          },
          {
            from: ref("PodDisruptionBudget", "pdb-stateful-demo"),
            to: subject,
            relation: { verb: "governs", selector: "app=stateful-demo" },
          },
        ]),
        ru
      ).flatMap((group) => group.rows);
      const row = (name: string) =>
        rows.find((candidate) => candidate.object?.name === name);

      expect(row("data-stateful-demo-0")?.detail).toBe(
        "1 ГиБ · local-path · Bound"
      );
      expect(row("stateful-demo")?.detail).toBe(
        "ClusterIP · None (без виртуального IP) · выбирает app=stateful-demo"
      );
      expect(row("pdb-stateful-demo")?.label).toBe("Бюджет прерываний");
    } finally {
      useLocaleStore.setState({ choice: null });
    }
  });
});

describe("what a pod's Connections never reads", () => {
  /**
   * Marco's pod named only its disruption budget as not looked at while its
   * NetworkPolicies tab said it could not say. Fails if the policies the
   * graph never reads drop out of Not looked at, or lose the tab that reads
   * them.
   */
  it("names the NetworkPolicies and the tab that reads them", () => {
    const groups = connectionGroups(
      connections(
        pod("checkout-api-649f5449-h6x2v", true),
        [],
        [],
        [{ kind: "NetworkPolicy", why: { says: "policiesOnTheirTab" } }]
      ),
      t
    );
    const unasked = groups.find((group) => group.key === "unasked");
    expect(unasked?.rows).toMatchObject([
      {
        label: "NetworkPolicy",
        detail:
          "Connections does not read the policies that select this pod; its NetworkPolicies tab does",
      },
    ]);
  });
});

describe("the scheme a route hop prints once its controller has spoken", () => {
  const deployment = ref("Deployment", "promo");
  const svc = service("promo", "app=promo");
  const ingress = ref("Ingress", "promo", {
    kind: "ingress",
    className: "traefik",
  });
  const chain = (tlsOf: RouteTls, tls = true) =>
    trafficChains(
      connections(deployment, [
        {
          from: svc,
          to: deployment,
          relation: { verb: "selects", selector: "app=promo" },
        },
        {
          from: ingress,
          to: svc,
          relation: {
            verb: "routes",
            host: "promo.example.com",
            path: "/",
            pathType: "Prefix",
            port: "80",
            tls,
          },
        },
      ]),
      t,
      {
        tlsOf,
        routing: new Map([
          [
            "Ingress/k8s-gui-test/promo",
            {
              tls: [{ secretName: "promo-tls", hosts: ["promo.example.com"] }],
              addresses: [],
              binding: null,
            },
          ],
        ]),
      }
    )[0];
  const routeOf = (path: ReturnType<typeof chain>) => {
    const hop = path.hops.find(
      (entry) => entry.at === "object" && entry.object.kind === "Ingress"
    );
    if (hop?.at !== "object") throw new Error("expected the Ingress hop");
    return hop;
  };

  /**
   * Traefik loads promo-tls and serves the router as plain HTTP. The trace
   * drew the certificate above the route and handed out https:// for it.
   */
  it("prints http and no certificate where the controller serves spec.tls plain", () => {
    const path = chain(() => false);

    // The same chain served over TLS draws the certificate, so its absence
    // below is the verdict and not a fixture that never had one.
    expect(chain(() => true).hops.some((hop) => hop.at === "certificate")).toBe(
      true
    );
    expect(path.hops.some((hop) => hop.at === "certificate")).toBe(false);
    expect(routeOf(path).urls).toEqual(["http://promo.example.com/"]);
    expect(routeOf(path).via).toContain("over plain HTTP");
  });

  /** An ALB certificate lives in an annotation; spec.tls alone said plain HTTP. */
  it("prints https where the controller terminates a host spec.tls never names", () => {
    const path = chain(() => true, false);

    expect(routeOf(path).urls).toEqual(["https://promo.example.com/"]);
  });

  /** A scheme nobody could settle is no address, and not "plain" either. */
  it("prints no address and says TLS was not checked where nobody could tell", () => {
    const path = chain(() => null);

    expect(routeOf(path).urls).toEqual([]);
    expect(routeOf(path).via).toContain("TLS not checked");
  });
});

describe("the certificate hop's tone", () => {
  const hop = (problem: TlsCertificate["problem"]): ChainHopCertificate => ({
    at: "certificate",
    secret: {
      kind: "Secret",
      name: "checkout-tls",
      namespace: "shop",
    } as ChainHopCertificate["secret"],
    hosts: ["checkout.example.com"],
    read: { secretName: "checkout-tls", certificate: null, problem },
  });

  /**
   * The trace drew a host served over HTTPS under a Secret that does not
   * exist in amber, beside an Ingress status that said the same in red.
   */
  it("is a failure where the Secret does not exist", () => {
    expect(hopTone(hop({ says: "noSecret" }))).toBe("bad");
  });

  it("is a warning where the Secret is there and could not be read as one", () => {
    expect(hopTone(hop({ says: "noTlsCrt" }))).toBe("warn");
  });
});
