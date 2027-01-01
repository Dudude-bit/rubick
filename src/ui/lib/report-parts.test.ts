import { describe, expect, it } from "vite-plus/test";
import { WITHHELD_MARKER } from "./withheld";

import type { ResourceConnections, TimelineRow } from "@/generated/types";
import type { T } from "@/i18n/useT";
import { changesCount, timelineOf, type ObservedSpan } from "./changes";
import { VALUE_CLOSE, VALUE_OPEN } from "./report";
import {
  changesSection,
  changesTargets,
  conditionsSection,
  eventsSection,
  narrowedWords,
  placed,
  refOf,
  slugOf,
  unreadLines,
  utcMoment,
  ORDER,
  type PlacedSection,
} from "./report-parts";
import { graphSections } from "./report-graph";
import { connectionCount } from "./connections";

/** Every row placed by a read, for tests that are not about placing. */
const PLACED = [{ first: 0, last: null }];
const KNOWN = { says: "known" } as const;

const t = ((section: string, key: string, values?: Record<string, unknown>) =>
  values
    ? `${section}.${key}(${Object.entries(values)
        .map(([k, v]) => `${k}=${String(v)}`)
        .join(",")})`
    : `${section}.${key}`) as unknown as T;

const subject = {
  kind: "Pod" as const,
  name: "payments-7b6d9c5f4-x8k2p",
  namespace: "shop",
};

/** The pod as its page hands it to the frame: owned by the Deployment's ReplicaSet. */
const owned = {
  ...subject,
  owners: [{ kind: "ReplicaSet", name: "payments-7b6d9c5f4" }],
};

const read = (over: Partial<ResourceConnections> = {}) => ({
  data: {
    subject: { ...subject, existence: "present", facts: null },
    edges: [],
    stops: [],
    published: [],
    notLookedAt: [],
    ...over,
  } as ResourceConnections,
  error: null,
  isPending: false,
});

const values = (text: string) =>
  text.replaceAll(VALUE_OPEN, "[").replaceAll(VALUE_CLOSE, "]");

describe("graphSections", () => {
  /**
   * hello-web's Share dialog said "Connections 6" beside the page's tab
   * "Connections 5": the file counted rows, the tab objects, and the row
   * that says nothing owns the Deployment is not an object. Fails if the two
   * stop counting the same thing.
   */
  it("counts what the Connections tab counts: the objects, not the rows", () => {
    const deployment = {
      kind: "Deployment",
      name: "hello-web",
      namespace: "lena-sandbox",
      existence: "present",
      facts: null,
    } as const;
    const replicaSet = {
      kind: "ReplicaSet",
      name: "hello-web-5d8f7b9c6",
      namespace: "lena-sandbox",
      existence: "present",
      facts: null,
    } as const;
    const data = {
      subject: deployment,
      edges: [
        {
          from: deployment,
          to: replicaSet,
          relation: { verb: "owns", controller: true },
        },
      ],
      stops: [],
      published: [],
      notLookedAt: [],
    } as unknown as ResourceConnections;
    const connections = graphSections(
      { data, error: null, isPending: false },
      t,
      false
    ).sections.find((section) => section.id === "connections")!;
    const body = connections.body as { groups: { rows: unknown[] }[] };
    expect(
      body.groups.reduce((sum, group) => sum + group.rows.length, 0)
    ).toBeGreaterThan(connectionCount(data));
    expect(connections.count).toBe(connectionCount(data));
  });

  /**
   * Marco's ledger: the Share dialog said "Connections 0" over five kinds
   * the app never looked at. Fails if a count beside kinds not looked at is
   * handed over as the whole.
   */
  it("says the count is part where some kinds were not looked at", () => {
    const why = {
      says: "unanswered",
      version: "v1",
      said: "forbidden",
    } as const;
    const connections = graphSections(
      read({
        notLookedAt: [
          { kind: "Pod", why },
          { kind: "Ingress", why },
        ],
      }),
      t,
      false
    ).sections.find((section) => section.id === "connections")!;
    expect(connections.partial).toBe("count.kindsNotLookedAt(n=2)");
    expect(
      graphSections(read(), t, false).sections.find(
        (section) => section.id === "connections"
      )!.partial
    ).toBeNull();
  });

  /**
   * Marco's page now names the HTTPRoute it could read in his namespace
   * only; the file he shares from it must not hand over the same chain as
   * the whole. Fails if the traffic section stops saying so above its paths.
   */
  it("says above the paths which ways in were read in one namespace only", () => {
    const service = {
      kind: "Service",
      name: "checkout-api",
      namespace: "shop",
      existence: "present",
      facts: null,
    } as const;
    const traffic = (notLookedAt: ResourceConnections["notLookedAt"]) =>
      graphSections(
        read({ subject: service, notLookedAt }),
        t,
        true
      ).sections.find((section) => section.id === "traffic")!.partial;
    expect(
      traffic([
        {
          kind: "HTTPRoute",
          why: {
            says: "namespaceOnly",
            version: "gateway.networking.k8s.io/v1",
            namespace: "shop",
            said: "forbidden",
          },
        },
      ])
    ).toBe("empty.chainReadHereOnly(kind=HTTPRoute,namespace=shop) forbidden");
    expect(traffic([])).toBeNull();
  });

  /**
   * An empty chain and a chain nobody could read are opposite answers. The
   * file printed "Nothing here." for both, so a colleague concluded nothing
   * is wired to this pod at the moment the page said it could not read.
   */
  it("says the graph could not be read instead of drawing an empty one", () => {
    const { sections, unread } = graphSections(
      { data: undefined, error: new Error("forbidden"), isPending: false },
      t,
      true
    );
    expect(unread).toBe("empty.couldNotReadWhatConnects");
    expect(sections.every((section) => section.unread === unread)).toBe(true);
  });

  /** A read still running is not a read that failed. */
  it("tells a graph still being read from one that was refused", () => {
    const { unread } = graphSections(
      { data: undefined, error: null, isPending: true },
      t,
      true
    );
    expect(unread).toBe("share.chainStillReading");
  });

  /**
   * Where the path stops is the sharpest thing the graph knows, and the file
   * listed the edges only, so a Service that publishes no endpoint arrived
   * as an ordinary working hop.
   */
  it("carries a stop no path reached, as a broken path ending in red", () => {
    const { sections } = graphSections(
      read({
        stops: [
          {
            reason: "selectsNothing",
            service: {
              kind: "Service",
              name: "shop-db-rw",
              namespace: "shop",
              existence: "present",
              facts: null,
            },
            selector: "app=db",
            near: null,
            makersRead: true,
          },
        ] as never,
      }),
      t,
      true
    );
    const traffic = sections.find((section) => section.id === "traffic")!;
    expect(traffic.body.type).toBe("traffic");
    const path = traffic.body.type === "traffic" ? traffic.body.paths[0] : null;
    expect(path?.broken).toBe(true);
    expect(path?.hops[0].ref).toMatchObject({
      kind: "Service",
      stem: "shop-db-rw",
    });
    expect(path?.hops.at(-1)?.tone).toBe("err");
  });

  /** A Gateway API stop carries a `route`, and the old guess looked for neither of its names. */
  it("names the object a Gateway API stop is about", () => {
    const { sections } = graphSections(
      read({
        stops: [
          {
            reason: "routeNotAccepted",
            route: {
              kind: "HTTPRoute",
              name: "shop",
              namespace: "shop",
              existence: "present",
              facts: null,
            },
            gateway: {
              kind: "Gateway",
              name: "public",
              namespace: "infra",
              existence: "present",
              facts: null,
            },
            conditionReason: "NotAllowedByListeners",
            message: null,
          },
        ] as never,
      }),
      t,
      true
    );
    const traffic = sections.find((section) => section.id === "traffic")!;
    const hop =
      traffic.body.type === "traffic" ? traffic.body.paths[0].hops[0] : null;
    expect(hop?.ref).toMatchObject({ kind: "HTTPRoute", stem: "shop" });
  });
});

describe("what the graph says about objects it could not check", () => {
  const object = (
    kind: string,
    name: string,
    existence: "present" | "missing" | "notChecked" = "present"
  ) => ({ kind, name, namespace: "shop", existence, facts: null }) as never;

  /**
   * An Ingress whose Service could not be looked up: the page draws that hop
   * amber with "not checked", and the file drew an unbroken path through a
   * plain Service, the same as one that exists.
   */
  it("draws a hop it could not check as not checked, not as a working one", () => {
    const ingress = object("Ingress", "shop");
    const { sections } = graphSections(
      {
        data: {
          subject: ingress,
          edges: [
            {
              from: ingress,
              to: object("Service", "shop", "notChecked"),
              relation: {
                verb: "routes",
                host: "shop.example.com",
                path: "/",
                pathType: "Prefix",
                port: "80",
                tls: false,
              },
            },
          ],
          stops: [],
          published: [],
          notLookedAt: [],
        } as ResourceConnections,
        error: null,
        isPending: false,
      },
      t,
      true
    );
    const traffic = sections.find((section) => section.id === "traffic")!;
    const hops =
      traffic.body.type === "traffic" ? traffic.body.paths[0].hops : [];
    const service = hops.find((hop) => hop.ref?.kind === "Service");
    expect(service?.tone).toBe("warn");
    expect(service?.detail).toContain("nav.notChecked");
  });

  /**
   * A pod stuck because its ConfigMap does not exist: the Connections tab
   * tags that row red. Without the tag the file lists it like a present one
   * and sends the colleague away from the cause.
   */
  it("tags a connection that is missing, and one it could not check", () => {
    const deployment = object("Deployment", "web");
    const usage = {
      how: "mount",
      container: "app",
      path: "/etc/app",
      readOnly: true,
      subPath: null,
      volume: "cfg",
      projected: false,
      optional: false,
    };
    const { sections } = graphSections(
      {
        data: {
          subject: deployment,
          edges: [
            {
              from: deployment,
              to: object("ConfigMap", "gone", "missing"),
              relation: { verb: "uses", usages: [usage] },
            },
            {
              from: deployment,
              to: object("Secret", "unread", "notChecked"),
              relation: { verb: "uses", usages: [usage] },
            },
          ],
          stops: [],
          published: [],
          notLookedAt: [],
        } as unknown as ResourceConnections,
        error: null,
        isPending: false,
      },
      t,
      true
    );
    const connections = sections.find((s) => s.id === "connections")!;
    const rows =
      connections.body.type === "connections"
        ? connections.body.groups.flatMap((group) => group.rows)
        : [];
    const byName = (name: string) =>
      rows.find((row) => row.ref && row.ref.stem + row.ref.tail === name);
    expect(byName("gone")).toMatchObject({
      existence: "nav.notInThisNamespace",
      missing: true,
    });
    expect(byName("unread")).toMatchObject({ existence: "nav.notChecked" });
  });

  /** A shared file has no disclosure to open. It must include even the keys folded on screen. */
  it("includes every folded key in the connection detail", () => {
    const deployment = object("Deployment", "web");
    const usages = Array.from({ length: 7 }, (_, n) => ({
      how: "env" as const,
      container: "api",
      name: `VAR_${n}`,
      key: `setting.${n}`,
      keyPresent: true,
      optional: false,
    }));
    const { sections } = graphSections(
      read({
        subject: deployment,
        edges: [
          {
            from: deployment,
            to: object("ConfigMap", "params"),
            relation: { verb: "uses", usages },
          },
        ],
      }),
      t,
      false
    );
    const { body } = sections.find((section) => section.id === "connections")!;
    const row =
      body.type === "connections"
        ? body.groups
            .flatMap((group) => group.rows)
            .find((item) => item.ref?.kind === "ConfigMap")
        : null;
    for (const usage of usages) expect(row?.detail).toContain(usage.key);
  });

  /**
   * The Connections tab says a missing object the pod may start without is
   * optional, in the warning tone. Fails if the file tags it red as broken,
   * or drops the words.
   */
  it("tags a missing connection every use of which is optional as optional", () => {
    const deployment = object("Deployment", "web");
    const { sections } = graphSections(
      {
        data: {
          subject: deployment,
          edges: [
            {
              from: deployment,
              to: object("Secret", "dex-tls", "missing"),
              relation: {
                verb: "uses",
                usages: [{ how: "envFrom", container: "app", optional: true }],
              },
            },
          ],
          stops: [],
          published: [],
          notLookedAt: [],
        } as unknown as ResourceConnections,
        error: null,
        isPending: false,
      },
      t,
      true
    );
    const connections = sections.find((s) => s.id === "connections")!;
    const [row] =
      connections.body.type === "connections"
        ? connections.body.groups.flatMap((group) => group.rows)
        : [];
    expect(row).toMatchObject({
      existence: "nav.notInThisNamespace · readings.envRefOptional",
      missing: true,
      optional: true,
    });
  });

  /**
   * On the page a certificate not read back yet is "reading…" for a moment;
   * in a file that moment is for good, and a hop drawn with no warning read
   * as a certificate that is fine.
   */
  it("draws a certificate it has not read as not checked", () => {
    const deployment = object("Deployment", "web");
    const svc = object("Service", "web");
    const ingress = object("Ingress", "web");
    const data = {
      subject: deployment,
      edges: [
        {
          from: svc,
          to: deployment,
          relation: { verb: "selects", selector: "app=web" },
        },
        {
          from: ingress,
          to: svc,
          relation: {
            verb: "routes",
            host: "web.example.com",
            path: "/",
            pathType: "Prefix",
            port: "80",
            tls: true,
          },
        },
      ],
      stops: [],
      published: [],
      notLookedAt: [],
    } as unknown as ResourceConnections;
    const routing = new Map([
      [
        "Ingress/shop/web",
        {
          tls: [{ secretName: "web-tls", hosts: ["web.example.com"] }],
          addresses: [],
          binding: null,
        },
      ],
    ]) as never;
    const { sections } = graphSections(
      { data, error: null, isPending: false },
      t,
      true,
      { routing }
    );
    const traffic = sections.find((section) => section.id === "traffic")!;
    const hops =
      traffic.body.type === "traffic" ? traffic.body.paths[0].hops : [];
    const certificate = hops.find((hop) => hop.ref?.kind === "Secret");
    expect(certificate?.tone).toBe("warn");
    expect(certificate?.detail).toContain("nav.notChecked");
  });

  /**
   * A Secret has no path traffic takes to it. Its report said no Service
   * selects "these pods", so traffic never reaches "this object (Secret)".
   */
  it("draws no traffic for a kind whose page draws no chain", () => {
    const { sections } = graphSections(read(), t, false);
    expect(sections.map((section) => section.id)).toEqual(["connections"]);
  });
});

describe("utcMoment", () => {
  /**
   * The sentence is in the reader's language and the moment was written in
   * the sender's: "с 28 Sep at 23:57" in a Russian file. Digits carry none.
   */
  it("writes a moment in digits and UTC, with no month name to translate", () => {
    expect(utcMoment(Date.UTC(2026, 8, 28, 23, 57, 12))).toBe(
      "2026-09-28 23:57 UTC"
    );
  });
});

describe("unreadLines", () => {
  const section = (title: string, unread: string | null): PlacedSection => ({
    id: title,
    order: ORDER.own,
    title,
    icon: "",
    unread,
    body: { type: "text", text: "" },
  });

  /**
   * A section that says in place it could not be read has to be in the
   * summary too: the Node report said "Pods tab not opened" under a footer
   * saying everything was read.
   */
  it("says every section that could not be read, once per reason", () => {
    expect(
      unreadLines([
        section("Traffic", "still reading"),
        section("Connections", "still reading"),
        section("Pods on this node", "Pods tab not opened"),
        section("Events", null),
      ])
    ).toEqual([
      "Traffic, Connections: still reading",
      "Pods on this node: Pods tab not opened",
    ]);
  });

  /**
   * Marco's team-blind Overview file listed eight refused kinds and then
   * said "Everything this report names was read", the dialog "Not read 0".
   * Fails if what a section names as not read stays out of the summary.
   */
  it("says what a section names as not read, each on its own line", () => {
    expect(
      unreadLines([
        {
          ...section("Not checked", null),
          notRead: [
            "Pods: list is forbidden in team-blind",
            "Nodes: list is forbidden across the cluster",
          ],
        },
      ])
    ).toEqual([
      "Pods: list is forbidden in team-blind",
      "Nodes: list is forbidden across the cluster",
    ]);
  });
});

describe("changesSection", () => {
  const at = Date.parse("2026-09-21T17:14:55Z");
  const AT = "2026-09-21T18:00:00Z";
  /** Watched the whole window, so no gap rows get in the way of the others. */
  const WATCHED: ObservedSpan[] = [
    {
      from: Date.parse(AT) - 8 * 24 * 60 * 60_000,
      seenAt: Date.parse(AT),
      to: null,
      unwatched: [],
      unwatchedIn: [],
      scope: [],
      kinds: ["Deployment", "DaemonSet"],
    },
  ];
  let seq = 0;
  const row = (over: Partial<TimelineRow> = {}): TimelineRow => ({
    id: String((seq += 1)),
    seq,
    at,
    kind: "Deployment",
    group: "apps",
    namespace: "shop",
    name: "payments",
    what: {
      says: "changed",
      fields: [
        {
          says: "moved",
          path: "spec.template.spec.containers[app].image",
          from: "a",
          to: "b",
        },
      ],
      more: 0,
      before: null,
    },
    atRelist: false,
    ...over,
  });
  // The name-only reading ran beside the followed watches unless a case says otherwise.
  const read = (
    rows: TimelineRow[],
    followed = WATCHED,
    meta = followed.map((span) => ({ ...span, kinds: [] }))
  ) => ({
    rows,
    vouched: PLACED,
    identity: KNOWN,
    spans: { followed, meta },
    letGo: undefined,
  });
  const payments = [
    { kind: "Deployment", name: "payments", namespace: "shop" },
  ];
  const podTargets = changesTargets(
    { kind: "Pod", name: subject.name, namespace: "shop" },
    owned.owners
  );

  /**
   * The timeline was cleared and nothing watched the object since: the file
   * said only that it was not watching, and lost that its history was let
   * go. Fails if the let-go line is dropped where nothing was watched.
   */
  it("keeps the let-go line where nothing was watched", () => {
    const before = Date.parse(AT) - 60 * 60_000;
    const section = changesSection(
      {
        rows: [],
        vouched: PLACED,
        identity: KNOWN,
        spans: { followed: [], meta: [] },
        letGo: {
          changes: { before, cleared: true },
          warnings: null,
          normal: null,
        },
      },
      payments,
      AT,
      t
    );
    const texts =
      section?.body.type === "changes"
        ? section.body.changes.map((change) => change.parts[0].text)
        : [];
    expect(texts).toEqual([
      expect.stringMatching(/^changes\.letGoCleared\(/),
      "share.journalEmpty",
    ]);
  });

  /**
   * The object's own history was read and its owner's not yet: the section
   * dropped the rows it had and said only that it was still reading. Fails
   * if a partial read loses what it read, or a read without the object's
   * own spans draws a gap or an empty journal.
   */
  it("keeps the rows one read gave beside why the other gave none", () => {
    const texts = (section: ReturnType<typeof changesSection>) =>
      section?.body.type === "changes"
        ? section.body.changes.map((change) => change.parts[0].text)
        : [];
    const ownRead = changesSection(
      { ...read([row()]), unread: "share.stillReading" },
      payments,
      AT,
      t
    );
    expect(ownRead?.unread).toBeUndefined();
    expect(ownRead?.partial).toBe("share.stillReading");
    expect(texts(ownRead)).toHaveLength(1);

    const ownerOnly = changesSection(
      {
        rows: [row()],
        vouched: PLACED,
        identity: KNOWN,
        spans: undefined,
        letGo: undefined,
        unread: "changes.readFailed",
      },
      payments,
      AT,
      t
    );
    expect(ownerOnly?.partial).toBe("changes.readFailed");
    expect(texts(ownerOnly)).toHaveLength(1);
    expect(texts(ownerOnly)).not.toContain("share.journalEmpty");

    // Rows none of which are this object's change nothing: with its own
    // spans not read, nothing says its journal is empty.
    const noneOfIt = changesSection(
      {
        rows: [row({ name: "other" })],
        vouched: PLACED,
        identity: KNOWN,
        spans: undefined,
        letGo: undefined,
        unread: "changes.readFailed",
      },
      payments,
      AT,
      t
    );
    expect(texts(noneOfIt)).not.toContain("share.journalEmpty");
  });

  /**
   * A row a refused connection recorded went into the file as the object's
   * history. Fails if a row no read placed is shared without saying so, or
   * one a read placed is said to be unplaced.
   */
  it("says of each row no read placed that it may be another cluster's", () => {
    const placed = row();
    const unplaced = row({ at: at - 60_000 });
    const section = changesSection(
      {
        ...read([placed, unplaced]),
        vouched: [{ first: placed.seq, last: placed.seq }],
      },
      payments,
      AT,
      t
    );
    const rows = section?.body.type === "changes" ? section.body.changes : [];
    const marked = rows.filter((change) =>
      change.parts.some((part) => part.text === "changes.journalUnplaced")
    );
    expect(marked.map((change) => change.at)).toEqual([
      new Date(at - 60_000).toISOString(),
    ]);
  });

  /**
   * The Changes page warned that the rows kept under the name may be another
   * cluster's, and the file drew them with no word of it. Fails if the
   * section does not say what the page says of the name, or says it of a
   * name that was checked.
   */
  it("says of the name what the Changes page says, where it could not be checked", () => {
    const partial = (
      identity: Parameters<typeof changesSection>[0]["identity"]
    ) =>
      changesSection({ ...read([row()]), identity }, payments, AT, t)
        ?.partial ?? "";
    expect(partial({ says: "unknown", message: "forbidden" })).toContain(
      "changes.identityUnknown"
    );
    expect(partial({ says: "unsettled" })).toContain(
      "changes.identityUnsettled"
    );
    expect(partial(KNOWN)).not.toContain("changes.identity");
  });

  /** Nothing recorded and no span over the object is not "nothing changed". */
  it("says it was not watching when nothing was recorded and nothing watched", () => {
    const section = changesSection(read([], []), payments, AT, t);
    expect(section?.body).toMatchObject({
      type: "changes",
      changes: [{ at: null, parts: [{ text: "share.journalEmpty" }] }],
    });
  });

  /** A span the cluster refused DaemonSets in watched no DaemonSet; drawn quiet, it hid that. */
  it("says it was not watching a kind the span was refused", () => {
    const section = changesSection(
      read([], [{ ...WATCHED[0], unwatched: ["DaemonSet"] }]),
      [{ kind: "DaemonSet", name: "agent", namespace: "shop" }],
      AT,
      t
    );
    expect(section?.body).toMatchObject({
      type: "changes",
      changes: [{ at: null, parts: [{ text: "share.journalEmpty" }] }],
    });
  });

  /** Hours scoped to another namespace are not hours this object was watched. */
  it("says it was not watching an object outside the span's namespaces", () => {
    const section = changesSection(
      read([], [{ ...WATCHED[0], scope: ["kube-system"] }]),
      podTargets,
      AT,
      t
    );
    expect(section?.body).toMatchObject({
      changes: [{ at: null, parts: [{ text: "share.journalEmpty" }] }],
    });
  });

  /**
   * The file reads the object's namespace as its scope, as the Changes tab
   * does. Fails if an hour the app spent watching kube-system alone is
   * called watching part of every namespace instead of watching elsewhere.
   */
  it("says the app watched other namespaces while it watched only another one", () => {
    const end = Date.parse(AT);
    const section = changesSection(
      read(
        [],
        [
          { ...WATCHED[0], seenAt: end - 60 * 60_000, to: end - 60 * 60_000 },
          {
            ...WATCHED[0],
            from: end - 60 * 60_000,
            seenAt: end,
            to: null,
            scope: ["kube-system"],
          },
        ]
      ),
      podTargets,
      AT,
      t
    );
    const changes =
      section?.body.type === "changes" ? section.body.changes : [];
    expect(changes[0].parts[0].text).toMatch(/^changes\.outsideScopeStill\(/);
  });

  /**
   * A CronJob's schedule edited at 03:00 while no timeline was open: no row,
   * since only the name-only reading records it, and it was not running. Its
   * Changes tab drew the gap. Fails if Share takes the followed watches,
   * which ran all night, as having watched it.
   */
  it("takes a kind read by name only as watched only where that reading ran", () => {
    const end = Date.parse(AT);
    const night = { from: end - 6 * 60 * 60_000, to: end - 60 * 60_000 };
    const section = changesSection(
      read([], WATCHED, [
        { ...WATCHED[0], kinds: [], seenAt: night.from, to: night.from },
        { ...WATCHED[0], kinds: [], from: night.to },
      ]),
      [{ kind: "CronJob", name: "nightly", namespace: "shop" }],
      AT,
      t
    );
    const changes =
      section?.body.type === "changes" ? section.body.changes : [];
    expect(changes.map((change) => change.parts[0].text)).toContainEqual(
      expect.stringMatching(/^changes\.notObserved\(/)
    );
  });

  /**
   * One rollout's image change printed the full reference twice: the tag
   * that changed was the last twelve characters of a hundred. Fails if the
   * moment splits, or the image is not cut to its tags.
   */
  it("puts one rollout under one time, the image first and only its tags", () => {
    const section = changesSection(
      read([
        row({
          what: {
            says: "changed",
            fields: [
              {
                says: "moved",
                path: "spec.template.spec.containers[app].image",
                from: "registry.example/shop/payments:2.19.0",
                to: "registry.example/shop/payments:2.21.0",
              },
            ],
            more: 0,
            before: "84",
          },
        }),
        row({ what: { says: "generation", from: 84, to: 86 } }),
      ]),
      payments,
      AT,
      t
    );
    const changes =
      section?.body.type === "changes" ? section.body.changes : [];
    expect(changes).toHaveLength(1);
    expect(changes[0].ref).toMatchObject({
      kind: "Deployment",
      stem: "payments",
    });
    expect(changes[0].parts.map((part) => values(part.text))).toEqual([
      "spec.template.spec.containers[app].image [2.19.0] → [2.21.0]",
      "changes.nameOnlyGeneration(from=84,to=86)",
    ]);
  });

  /**
   * Lena's hello-web: the Changes tab said 15 and the Share dialog "What
   * changed 7": the dialog counted rows, each of which holds every change of
   * one moment, while the tab counts changes. Fails if the file's count
   * stops being the number of changes the tab says it saw.
   */
  it("counts the changes the Changes tab saw, not the moments they fell in", () => {
    const rows = [
      row({ at: at + 120_000 }),
      row({ at: at + 60_000 }),
      row({ at: at + 60_000 }),
      row(),
      row(),
    ];
    const section = changesSection(read(rows), payments, AT, t);
    const tab = timelineOf({
      vouched: PLACED,
      revisions: [],
      deliveries: [],
      helm: [],
      journal: rows,
      spans: WATCHED,
      window: {
        from: Date.parse(AT) - 7 * 24 * 60 * 60_000,
        to: Date.parse(AT),
      },
      createdAt: null,
    });
    const drawn = section?.body.type === "changes" ? section.body.changes : [];
    expect(drawn).toHaveLength(3);
    expect(section?.count).toBe(5);
    expect(changesCount(tab, t)).toBe(
      "count.changesSeen(n=" + String(section?.count) + ")"
    );
  });

  /** A ConfigMap is followed now: its own changes are its report's. */
  it("reads the subject's own changes, whatever kind it is", () => {
    const section = changesSection(
      read([row({ kind: "ConfigMap", group: "", name: "settings" })]),
      changesTargets(
        { kind: "ConfigMap", name: "settings", namespace: "shop" },
        []
      ),
      AT,
      t
    );
    expect(section?.count).toBe(1);
  });

  /** One of the cluster's events is the Events section's, not a change. */
  it("leaves the cluster's events to their own section", () => {
    const event = row({ what: { says: "created" } });
    const section = changesSection(
      read([
        event,
        {
          ...row(),
          what: {
            says: "event",
            event: {
              name: "e",
              namespace: "shop",
              uid: "e",
              type: "Warning",
              reason: "BackOff",
              message: null,
              source: null,
              involvedObject: {
                kind: "Deployment",
                name: "payments",
                namespace: "shop",
                uid: null,
              },
              count: 2,
              firstTimestamp: null,
              lastTimestamp: null,
            },
          },
        },
      ]),
      payments,
      AT,
      t
    );
    expect(section?.count).toBe(1);
  });

  /**
   * By name prefix, `web-worker-7d9f8b6c4-x2x9z` belonged to Deployment
   * `web` as much as to `web-worker`, and the file listed `web`'s rollout as
   * this pod's.
   */
  it("reads the owner from ownerReferences, not from a name that starts the same", () => {
    const section = changesSection(
      read([row({ name: "web" }), row({ name: "web-worker" })]),
      changesTargets(
        { kind: "Pod", name: "web-worker-7d9f8b6c4-x2x9z", namespace: "shop" },
        [{ kind: "ReplicaSet", name: "web-worker-7d9f8b6c4" }]
      ),
      AT,
      t
    );
    const refs =
      section?.body.type === "changes"
        ? section.body.changes.flatMap((change) =>
            change.ref ? [change.ref.stem + change.ref.tail] : []
          )
        : [];
    expect(refs).toEqual(["web-worker"]);
  });

  /**
   * The Changes screen draws a stretch nobody watched as a row, so it is not
   * read as a stretch nothing happened; the object's report dropped it.
   */
  it("draws a stretch the app was not watching as a row of its own", () => {
    const section = changesSection(
      read(
        [row()],
        [
          {
            ...WATCHED[0],
            from: Date.parse(AT) - 2 * 60 * 60_000,
            seenAt: Date.parse(AT) - 60 * 60_000,
            to: Date.parse(AT) - 60 * 60_000,
          },
        ]
      ),
      payments,
      AT,
      t
    );
    const texts =
      section?.body.type === "changes"
        ? section.body.changes.flatMap((change) =>
            change.parts.map((part) => part.text)
          )
        : [];
    expect(texts.some((text) => text.startsWith("changes.notObserved("))).toBe(
      true
    );
  });

  /** Changes let go at the bound are said in the file as on the tab: fails if their stretch reads as quiet. */
  it("says where older changes were let go", () => {
    const section = changesSection(
      {
        ...read([row()]),
        letGo: {
          changes: { before: at - 60_000, cleared: false },
          warnings: null,
          normal: null,
        },
      },
      payments,
      AT,
      t
    );
    const texts =
      section?.body.type === "changes"
        ? section.body.changes.flatMap((change) =>
            change.parts.map((part) => part.text)
          )
        : [];
    expect(texts.some((text) => text.startsWith("changes.letGoChanges("))).toBe(
      true
    );
  });
});

describe("the rest of the parts", () => {
  /** The controller's message can be withheld without losing its reason or repetition count. */
  it("keeps a withheld event useful without calling the message a private key", () => {
    const section = eventsSection(
      [
        {
          type: "Warning",
          reason: "KEDAScalerFailed",
          message: WITHHELD_MARKER,
          count: 3,
          involvedObject: { kind: "ScaledObject", name: "orders" },
          namespace: "shop",
        },
      ] as never,
      null
    );
    expect(
      section.body.type === "events" && section.body.rows[0]
    ).toMatchObject({
      reason: "KEDAScalerFailed",
      message: "…",
      count: 3,
    });
  });

  /** Warnings are what the colleague came for; they go first. */
  it("puts warnings before normal events", () => {
    const section = eventsSection(
      [
        {
          type: "Normal",
          reason: "Pulled",
          message: "ok",
          lastTimestamp: "2026-09-21T18:00:00Z",
          involvedObject: { kind: "Pod", name: "p" },
          namespace: "shop",
        },
        {
          type: "Warning",
          reason: "BackOff",
          message: "restarting",
          lastTimestamp: "2026-09-21T17:00:00Z",
          involvedObject: { kind: "Pod", name: "p" },
          namespace: "shop",
        },
      ] as never,
      null
    );
    expect(section.body.type === "events" && section.body.rows[0].reason).toBe(
      "BackOff"
    );
  });

  /**
   * An event about a ClusterIssuer is filed in `default`, where the issuer
   * is not. Fails if the shared row places a cluster-scoped object in the
   * namespace of its event, or drops the namespace of one that has it.
   */
  it("places an event's object where it lives, not where the event is filed", () => {
    const about = (namespace: string | null) =>
      ({
        type: "Warning",
        reason: "ErrInitIssuer",
        message: "",
        lastTimestamp: "2026-09-21T17:00:00Z",
        involvedObject: { kind: "ClusterIssuer", name: "ca", namespace },
        namespace: "default",
      }) as never;
    const section = eventsSection([about(null), about("default")], null, true);
    expect(
      section.body.type === "events" &&
        section.body.rows.map((row) => row.ref?.namespace)
    ).toEqual([null, "default"]);
  });

  /**
   * A shared file of the 1 h stories listed "×696" at 03:46 as if the hour
   * held them. Fails if a repeated event stops carrying when its repeats began.
   */
  it("gives a repeated event the stretch its count spans", () => {
    const section = eventsSection(
      [
        {
          type: "Warning",
          reason: "Failed",
          message: "couldn't find key",
          count: 696,
          firstTimestamp: "2026-10-12T01:16:20Z",
          lastTimestamp: "2026-10-12T03:46:24Z",
          involvedObject: { kind: "Pod", name: "p" },
          namespace: "shop",
        },
        {
          type: "Normal",
          reason: "Pulled",
          message: "ok",
          count: 1,
          firstTimestamp: "2026-10-12T03:00:00Z",
          lastTimestamp: "2026-10-12T03:00:00Z",
          involvedObject: { kind: "Pod", name: "p" },
          namespace: "shop",
        },
      ] as never,
      null
    );
    const rows = section.body.type === "events" ? section.body.rows : [];
    expect(rows.map((row) => [row.first, row.at, row.count])).toEqual([
      ["2026-10-12T01:16:20Z", "2026-10-12T03:46:24Z", 696],
      [null, "2026-10-12T03:00:00Z", 1],
    ]);
  });

  /** The shared conditions table must not call a withheld controller reason a private key. */
  it("translates a hidden condition message in the common report", () => {
    const section = conditionsSection(
      [
        {
          type: "Ready",
          status: "False",
          reason: "AuthenticationFailed",
          message: WITHHELD_MARKER,
          lastTransitionTime: null,
        },
      ],
      t
    );
    expect(section.body).toMatchObject({
      type: "conditions",
      rows: [{ message: t("share", "textHidden") }],
    });
  });

  /** A pressure condition that is False is healthy; reading True as good would paint it red. */
  it("gives each condition the role the Conditions tab gives it", () => {
    const section = conditionsSection(
      [
        {
          type: "MemoryPressure",
          status: "False",
          reason: null,
          message: null,
          lastTransitionTime: null,
        },
      ],
      t
    );
    expect(section.body).toMatchObject({
      type: "conditions",
      rows: [{ role: "ok" }],
    });
  });

  /**
   * A finished pod's PodReadyToStartContainers=False has no reason; the rows
   * beside it say the pod ended. Fails if the shared file reads each
   * condition alone and calls the sandbox of a completed pod on its way.
   */
  it("reads a condition among the ones it stands with", () => {
    const row = (type: string, status: string, reason: string | null) => ({
      type,
      status,
      reason,
      message: null,
      lastTransitionTime: null,
    });
    const section = conditionsSection(
      [
        row("PodReadyToStartContainers", "False", null),
        row("Ready", "False", "PodCompleted"),
      ],
      t
    );
    expect(section.body).toMatchObject({
      type: "conditions",
      rows: [{ role: "neutral" }, { role: "neutral" }],
    });
  });

  it("sorts sections by where they belong, keeping a page's own order among equals", () => {
    const at = (id: string, order: number) => ({
      id,
      order,
      title: id,
      icon: "",
      body: { type: "text" as const, text: id },
    });
    expect(
      placed([
        at("logs", ORDER.logs),
        at("a", ORDER.own),
        at("b", ORDER.own),
        at("events", ORDER.events),
      ]).map((section) => section.id)
    ).toEqual(["a", "b", "events", "logs"]);
  });

  /** Two tables or lists with one title each became `<section id="table">` twice. */
  it("gives every section its own id when two arrive with the same one", () => {
    const at = (id: string) => ({
      id,
      order: ORDER.own,
      title: id,
      icon: "",
      body: { type: "text" as const, text: id },
    });
    expect(
      placed([at("table"), at("table"), at("events")]).map(
        (section) => section.id
      )
    ).toEqual(["table", "table-2", "events"]);
  });

  /** A Russian title kept only `[a-z0-9]` and became an empty id. */
  it("makes an id from a title in any script and never an empty one", () => {
    expect(slugOf("Маршруты")).toBe("маршруты");
    expect(slugOf("Сертификаты и издатели")).toBe("сертификаты-и-издатели");
    expect(slugOf("Routes")).toBe("routes");
    expect(slugOf("…")).toBe("section");
  });

  /**
   * A shared file drew a Knative Service, and an event about one, with the
   * core Service's glyph and hue. Fails if the file's reference ignores
   * where the kind is served, or the group an event names.
   */
  it("draws a custom kind named like a built-in as a kind of its own", () => {
    const core = refOf({ kind: "Service", name: "web", namespace: "shop" });
    const knative = refOf({
      kind: "Service",
      name: "web",
      namespace: "shop",
      crd: "services.serving.knative.dev",
    });
    expect(knative.icon).not.toBe(core.icon);
    expect(knative.kindHue).not.toBe(core.kindHue);

    const about = (apiVersion?: string) => ({
      type: "Warning",
      reason: "Failed",
      message: "",
      lastTimestamp: "2026-09-21T18:00:00Z",
      involvedObject: { apiVersion, kind: "Service", name: "web" },
      namespace: "shop",
    });
    const section = eventsSection(
      [about("serving.knative.dev/v1"), about("v1"), about()] as never,
      null,
      true
    );
    const refs =
      section.body.type === "events"
        ? section.body.rows.map((row) => row.ref?.icon)
        : [];
    expect(refs).toEqual([knative.icon, core.icon, core.icon]);
  });

  /** The tail carries identity only when it is long enough to; a node's `-0` is not. */
  it("splits a generated name the way the app does", () => {
    expect(refOf(subject)).toMatchObject({
      stem: "payments",
      tail: "-7b6d9c5f4-x8k2p",
    });
  });
});

describe("how a ladder was narrowed, for its section's caption", () => {
  /** A group chip and a filter box narrow together; an untouched ladder says nothing. */
  it("names the group and the search, either, or neither", () => {
    expect(narrowedWords(t, "  payments ", "broken")).toBe(
      "share.onlyGroup(group=broken) share.tableSearched(query=payments)"
    );
    expect(narrowedWords(t, "", "broken")).toBe(
      "share.onlyGroup(group=broken)"
    );
    expect(narrowedWords(t, "  ", null)).toBeNull();
  });
});
