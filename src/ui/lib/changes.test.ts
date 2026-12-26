import { describe, expect, it } from "vite-plus/test";

import type {
  DeploymentContainerInfo,
  ProbeInfo,
  TimelineRow,
} from "@/generated/types";
import { en } from "@/i18n/catalogue";
import { ru } from "@/i18n/ru";
import { translate } from "@/i18n";
import type { T } from "@/i18n/useT";
import {
  bothCovering,
  COMPARED_FIELDS,
  coverageOf,
  diffRevisions,
  earlierRowsWords,
  gapsOf,
  gapWords,
  helmReleaseOf,
  quietSince,
  changesKnownFrom,
  rowWords,
  spansFor,
  watchedStretches,
  spansCovering,
  unwatchedWords,
  otherDifferences,
  timelineOf,
  windowEnd,
  type ChangeRow,
  type Revision,
  type SpanLike as ObservedSpan,
} from "./changes";

/** Every row placed by a read, for tests that are not about placing. */
const PLACED = [{ first: 0, last: null }];

const T0 = Date.parse("2026-09-08T00:00:00Z");
const HOUR = 60 * 60_000;

/** A change row as the timeline records it. */
function changeRow(at: number, over: Partial<ChangeRow> = {}): ChangeRow {
  return {
    id: String(at),
    seq: at,
    at,
    kind: "Deployment",
    group: "apps",
    namespace: "shop",
    name: "api",
    what: {
      says: "changed",
      fields: [{ says: "moved", path: "spec.replicas", from: "2", to: "3" }],
      more: 0,
      before: null,
    },
    atRelist: false,
    ...over,
  };
}

function container(
  name: string,
  image: string,
  over: Partial<DeploymentContainerInfo> = {}
): DeploymentContainerInfo {
  return {
    name,
    image,
    phase: "app",
    ports: [],
    resources: { requests: {}, limits: {} },
    probes: { readiness: null, liveness: null, startup: null },
    command: [],
    args: [],
    env: [],
    envFrom: [],
    ...over,
  };
}

function probe(path: string, period = 10): ProbeInfo {
  return {
    handler: {
      type: "httpGet",
      path,
      port: "http",
      scheme: "HTTP",
      host: null,
    },
    initialDelaySeconds: 0,
    periodSeconds: period,
    timeoutSeconds: 1,
    successThreshold: 1,
    failureThreshold: 3,
  };
}

function revision(
  number: number,
  containers: DeploymentContainerInfo[],
  over: Partial<Revision> = {}
): Revision {
  return {
    id: `rs-${number}`,
    number,
    name: `api-${number}`,
    current: false,
    at: new Date(T0 + number * HOUR).toISOString(),
    changeCause: null,
    containers,
    initContainers: [],
    templateAnnotations: {},
    templateKnown: true,
    template: null,
    ...over,
  };
}

describe("diffRevisions", () => {
  it("names the image, env and resource fields that differ, container by container", () => {
    const older = revision(1, [
      container("app", "app:1", {
        env: [{ name: "MODE", value: "a", valueFrom: null }],
        resources: { requests: { cpu: "100m" }, limits: {} },
      }),
      container("sidecar", "proxy:1"),
    ]);
    const newer = revision(2, [
      container("app", "app:2", {
        env: [
          { name: "MODE", value: "b", valueFrom: null },
          {
            name: "TOKEN",
            value: null,
            valueFrom: {
              sourceType: "secretKeyRef",
              name: "creds",
              key: "token",
              fieldPath: null,
              resource: null,
              optional: null,
            },
          },
        ],
        resources: { requests: { cpu: "200m" }, limits: { memory: "1Gi" } },
      }),
    ]);
    expect(diffRevisions(older, newer)).toEqual([
      { container: "app", field: "image", from: "app:1", to: "app:2" },
      { container: "app", field: "env.MODE", from: "a", to: "b" },
      {
        container: "app",
        field: "env.TOKEN",
        from: null,
        to: "secretKeyRef:creds/token",
      },
      {
        container: "app",
        field: "resources.requests.cpu",
        from: "100m",
        to: "200m",
      },
      {
        container: "app",
        field: "resources.limits.memory",
        from: null,
        to: "1Gi",
      },
      { container: "sidecar", field: "container", from: "proxy:1", to: null },
    ]);
  });

  it("carries only the checksum annotations, which are the ones a chart bumps to roll", () => {
    const older = revision(1, [container("app", "app:1")], {
      templateAnnotations: { "checksum/config": "aaa", note: "x" },
    });
    const newer = revision(2, [container("app", "app:1")], {
      templateAnnotations: { "checksum/config": "bbb", note: "y" },
    });
    expect(diffRevisions(older, newer)).toEqual([
      {
        container: null,
        field: "annotations.checksum/config",
        from: "aaa",
        to: "bbb",
      },
    ]);
  });
});

describe("diffRevisions, the fields it reads off a container", () => {
  /**
   * Reading only `name` and `key` spelled every downward-API variable
   * "fieldRef:null" — one word for `spec.nodeName` and `status.podIP` alike,
   * so a change between them was no change, and an added one printed the
   * string "null" as its new value.
   */
  it("tells two downward-API sources apart, and never prints the word null", () => {
    const from = revision(1, [
      container("app", "app:1", {
        env: [
          {
            name: "NODE",
            value: null,
            valueFrom: {
              sourceType: "fieldRef",
              name: null,
              key: null,
              fieldPath: "spec.nodeName",
              resource: null,
              optional: null,
            },
          },
        ],
      }),
    ]);
    const to = revision(2, [
      container("app", "app:1", {
        env: [
          {
            name: "NODE",
            value: null,
            valueFrom: {
              sourceType: "fieldRef",
              name: null,
              key: null,
              fieldPath: "status.podIP",
              resource: null,
              optional: null,
            },
          },
        ],
      }),
    ]);
    expect(diffRevisions(from, to)).toEqual([
      {
        container: "app",
        field: "env.NODE",
        from: "fieldRef:spec.nodeName",
        to: "fieldRef:status.podIP",
      },
    ]);
  });

  it("reads the ports and the envFrom refs a template declares", () => {
    const from = revision(1, [container("app", "app:1", { ports: [8080] })]);
    const to = revision(2, [
      container("app", "app:1", {
        ports: [8080, 9090],
        envFrom: [
          {
            prefix: null,
            configMapRef: "shop-config",
            secretRef: null,
            optional: null,
          },
        ],
      }),
    ]);
    expect(diffRevisions(from, to)).toEqual([
      { container: "app", field: "ports", from: "8080", to: "8080,9090" },
      {
        container: "app",
        field: "envFrom.0",
        from: null,
        to: "shop-config",
      },
    ]);
  });

  /** The checksum annotation is the whole point of a config-only roll. */
  it("reads the checksum annotations a chart rolls on", () => {
    expect(
      diffRevisions(
        revision(1, [container("app", "app:1")], {
          templateAnnotations: { "checksum/config": "a" },
        }),
        revision(2, [container("app", "app:1")], {
          templateAnnotations: { "checksum/config": "b" },
        })
      )
    ).toEqual([
      {
        container: null,
        field: "annotations.checksum/config",
        from: "a",
        to: "b",
      },
    ]);
  });
});

describe("what two revisions are compared on", () => {
  // Every field differs, compared or not: one both sides hold equal could
  // start being read without the test below noticing.
  const everything = (n: number) =>
    revision(
      n,
      [
        container("app", `app:${n}`, {
          phase: n % 2 === 0 ? "sidecar" : "app",
          ports: [8000 + n],
          env: [{ name: "MODE", value: `m${n}`, valueFrom: null }],
          envFrom: [
            {
              prefix: `P${n}_`,
              configMapRef: `cfg-${n}`,
              secretRef: `sec-${n}`,
              optional: n % 2 === 0,
            },
          ],
          resources: {
            requests: { cpu: `${n}00m` },
            limits: { memory: `${n}Gi` },
          },
          command: [`/bin/app-${n}`],
          args: [`--n=${n}`],
          probes: {
            readiness: probe(`/ready-${n}`, n),
            liveness: probe(`/live-${n}`, n),
            startup: probe(`/start-${n}`, n),
          },
        }),
      ],
      {
        current: n % 2 === 0,
        changeCause: `rollout ${n}`,
        templateAnnotations: { "checksum/config": `c${n}` },
      }
    );

  /**
   * The "nothing changed in what is compared" line is only true while the
   * list it spells out is the list the diff reads. A field the diff starts
   * reading without joining `COMPARED_FIELDS` goes unmentioned there, and one
   * the diff stops reading is still promised to the reader.
   */
  it("reports a change under every compared field, and under no other", () => {
    const roots = diffRevisions(everything(1), everything(2)).map(
      (change) => change.field.split(".")[0]
    );
    expect(new Set(roots)).toEqual(new Set(COMPARED_FIELDS));
  });

  /**
   * The sentence is written out by hand in each catalogue. The checksum
   * annotations are described in the reader's language rather than named,
   * so only the container's own field names are held to it.
   */
  it("names each compared container field in the unchanged-template line, in both languages", () => {
    const named = COMPARED_FIELDS.filter((field) => field !== "annotations");
    for (const line of [
      en.changes.comparedUnchangedRestUnread,
      ru.changes.comparedUnchangedRestUnread,
    ]) {
      // By word, not by the catalogue's punctuation, which is a translator's.
      const said = line.match(/[A-Za-z]+/g) ?? [];
      for (const field of named) expect(said).toContain(field);
    }
  });
});

describe("a revision that changed only what the named fields do not cover", () => {
  const template = (path: string, command: string[]) => ({
    metadata: { labels: { app: "search" } },
    spec: {
      containers: [
        {
          name: "app",
          image: "nginx:1.27-alpine",
          command,
          readinessProbe: { httpGet: { path, port: "http" } },
        },
      ],
      volumes: [],
    },
  });
  const search = (n: number, path: string, command: string[]) =>
    revision(
      n,
      [
        container("app", "nginx:1.27-alpine", {
          probes: { readiness: probe(path), liveness: null, startup: null },
        }),
      ],
      {
        template: template(path, command),
      }
    );

  /**
   * Dana's `search`: revision 2 changed only `readinessProbe.httpGet.path`,
   * and the comparison said nothing changed in what it compared.
   */
  it("names a readiness probe's path change", () => {
    expect(
      diffRevisions(search(1, "/", []), search(2, "/healthz", []))
    ).toEqual([
      {
        container: "app",
        field: "readinessProbe.httpGet.path",
        from: "/",
        to: "/healthz",
      },
    ]);
  });

  /** A field the named comparison does not read is still a difference, said as one. */
  it("reports every other differing field rather than calling the templates the same", () => {
    const items = timelineOf({
      vouched: PLACED,
      revisions: [
        search(1, "/", ["nginx"]),
        search(2, "/", ["nginx", "-g", "daemon off;"]),
      ],
      deliveries: [],
      helm: [],
      journal: [],
      spans: [],
      window: { from: T0, to: T0 + 10 * HOUR },
    });
    const newest = items.find(
      (item) => item.kind === "revision" && item.revision.number === 2
    );
    expect(newest?.kind === "revision" && newest.against).toEqual({
      state: "compared",
      missing: 0,
      changes: [],
      others: [
        {
          container: null,
          field: "spec.containers[app].command",
          from: '["nginx"]',
          to: '["nginx","-g","daemon off;"]',
        },
      ],
    });
  });

  /** What the named comparison reported is not said a second time among the others. */
  it("leaves out of the others what the named fields already reported", () => {
    expect(
      otherDifferences(
        search(1, "/", []),
        search(2, "/healthz", []),
        diffRevisions(search(1, "/", []), search(2, "/healthz", []))
      )
    ).toEqual([]);
  });

  /** Without the whole templates, an empty named diff is not a claim that nothing changed. */
  it("says it could not compare the rest when a whole template is missing", () => {
    expect(
      otherDifferences(revision(1, []), search(2, "/", []), [])
    ).toBeNull();
  });
});

describe("a timeline that starts where its object does", () => {
  const NOW = T0 + 7 * 24 * HOUR;
  const week = { from: NOW - 7 * 24 * HOUR, to: NOW };
  const born = new Date(NOW - 16 * 60_000).toISOString();
  const timeline = (createdAt: string | null, journal: TimelineRow[] = []) =>
    timelineOf({
      vouched: PLACED,
      revisions: [],
      deliveries: [],
      helm: [],
      journal,
      spans: [],
      window: week,
      createdAt,
    });

  /**
   * A StatefulSet 16 minutes old showed a dashed "Not observed" gap starting
   * a week earlier: the honest gap marker turned to noise over a stretch
   * when there was nothing to observe.
   */
  it("draws no gap before the object existed, and marks where it began", () => {
    const items = timeline(born);
    expect(items).toEqual([
      {
        kind: "gap",
        at: NOW,
        gap: { from: Date.parse(born), to: NOW, running: true },
      },
      { kind: "created", at: Date.parse(born) },
    ]);
  });

  /** Without a creation time the app cannot say the object is young, so the whole window stays a gap. */
  it("keeps the whole window when the creation time is not known", () => {
    expect(timeline(null)).toEqual([
      {
        kind: "gap",
        at: NOW,
        gap: { from: week.from, to: NOW, running: true },
      },
    ]);
  });

  /** A creation the journal watched happen is already on the timeline in its own words. */
  it("does not mark the creation twice when the journal saw it", () => {
    const seen = changeRow(Date.parse(born) + 1000, {
      kind: "StatefulSet",
      name: "orders-db",
      what: { says: "created" },
    });
    expect(timeline(born, [seen]).some((item) => item.kind === "created")).toBe(
      false
    );
  });

  /** An object older than the window keeps the window's own start. */
  it("leaves the window alone for an object older than it", () => {
    const old = new Date(week.from - HOUR).toISOString();
    expect(timeline(old)).toEqual([
      {
        kind: "gap",
        at: NOW,
        gap: { from: week.from, to: NOW, running: true },
      },
    ]);
  });
});

describe("gapsOf", () => {
  const span = (
    from: number,
    to: number | null,
    seenAt = to ?? from
  ): ObservedSpan => ({
    from,
    seenAt,
    to,
  });

  /** The next gap still knows which overlapping watches opened before it. */
  it("keeps the active scopes across a covered interval and equal endpoints", () => {
    const watch = (from: number, to: number | null, name: string) => ({
      ...span(from, to),
      scope: [name],
    });
    const scope = ["shop", "ops", "west"];
    const watchers = [
      watch(5, null, "ops"),
      watch(1, 5, "ops"),
      watch(2, 2, "west"),
      watch(0, 7, "shop"),
      watch(3, 8, "shop"),
    ];
    expect(gapsOf([span(2, 4)], 0, 9, watchers, scope)).toEqual([
      {
        from: 0,
        to: 1,
        elsewhere: true,
        partial: { watched: ["shop"], missed: ["ops", "west"] },
      },
      {
        from: 1,
        to: 2,
        elsewhere: true,
        partial: { watched: ["shop", "ops"], missed: ["west"] },
      },
      {
        from: 4,
        to: 8,
        elsewhere: true,
        partial: { watched: ["shop", "ops"], missed: ["west"] },
      },
      {
        from: 8,
        to: 9,
        elsewhere: true,
        partial: { watched: ["ops"], missed: ["shop", "west"] },
        running: true,
      },
    ]);
  });

  /** Deleting the gap arithmetic makes an unwatched night read as a calm one. */
  it("returns the stretches no span covers, including before the first and after the last", () => {
    const gaps = gapsOf(
      [span(T0 + 2 * HOUR, T0 + 4 * HOUR), span(T0 + 7 * HOUR, T0 + 8 * HOUR)],
      T0,
      T0 + 10 * HOUR
    );
    expect(gaps).toEqual([
      { from: T0, to: T0 + 2 * HOUR },
      { from: T0 + 4 * HOUR, to: T0 + 7 * HOUR },
      { from: T0 + 8 * HOUR, to: T0 + 10 * HOUR, running: true },
    ]);
  });

  /**
   * A span with no end is the one this process is still heartbeating; the
   * store closes every other one at rehydration. Ending it at `seenAt`
   * instead drew a "Not observed" box for the seconds since the last
   * heartbeat, on a cluster being watched perfectly.
   */
  it("covers to the end of the window while a span is still open", () => {
    expect(gapsOf([span(T0, null, T0 + 3 * HOUR)], T0, T0 + 5 * HOUR)).toEqual(
      []
    );
  });

  /** What a crash leaves once the store has closed it: a real gap after. */
  it("ends a closed span where it was closed", () => {
    const gaps = gapsOf(
      [span(T0, T0 + 3 * HOUR, T0 + 3 * HOUR)],
      T0,
      T0 + 5 * HOUR
    );
    expect(gaps).toEqual([
      { from: T0 + 3 * HOUR, to: T0 + 5 * HOUR, running: true },
    ]);
  });

  /**
   * Two runs killed seconds apart, the second before its first heartbeat,
   * drew "Not observed for 23 seconds" and "for 33 seconds" back to back.
   * Fails if a span that saw no moment splits a gap.
   */
  it("draws one gap across a run that closed where it began", () => {
    const gaps = gapsOf(
      [span(T0, T0 + HOUR), span(T0 + 2 * HOUR, T0 + 2 * HOUR)],
      T0,
      T0 + 3 * HOUR
    );
    expect(gaps).toEqual([
      { from: T0 + HOUR, to: T0 + 3 * HOUR, running: true },
    ]);
  });

  it("is the whole window when nothing was ever watched", () => {
    expect(gapsOf([], T0, T0 + HOUR)).toEqual([
      { from: T0, to: T0 + HOUR, running: true },
    ]);
  });

  /**
   * Every scope switch away and back left "Не наблюдали 17 секунд": true of
   * this object, read as the app being down. Fails if a stretch some other
   * span covered is not told apart from one nobody watched.
   */
  it("marks a stretch the app spent watching other namespaces as the scope being elsewhere", () => {
    const mine = span(T0, T0 + HOUR);
    const other = span(T0 + HOUR, T0 + 2 * HOUR);
    expect(gapsOf([mine], T0, T0 + 2 * HOUR, [mine, other])).toEqual([
      { from: T0 + HOUR, to: T0 + 2 * HOUR, elsewhere: true, running: true },
    ]);
  });

  /** Deleting the check for a dark hole makes a closed laptop read as a scope switch. */
  it("keeps a stretch no span covered as not observed, beside the part another span covered", () => {
    const mine = span(T0, T0 + HOUR);
    const other = span(T0 + HOUR, T0 + 2 * HOUR);
    expect(gapsOf([mine], T0, T0 + 3 * HOUR, [mine])).toEqual([
      { from: T0 + HOUR, to: T0 + 3 * HOUR, running: true },
    ]);
    expect(gapsOf([mine], T0, T0 + 3 * HOUR, [mine, other])).toEqual([
      { from: T0 + HOUR, to: T0 + 2 * HOUR, elsewhere: true },
      { from: T0 + 2 * HOUR, to: T0 + 3 * HOUR, running: true },
    ]);
  });

  /**
   * Marco's first stretch, team-checkout alone, read "Not observed" on the
   * two-namespace page because the night before it was dark too. Fails if a
   * stretch that watched part of the scope is folded into a dark one.
   */
  it("says a stretch that watched part of the scope was partly watched, even right after a dark one", () => {
    const scope = ["blind", "checkout"];
    const checkout = { ...span(T0 + HOUR, T0 + 2 * HOUR), scope: ["checkout"] };
    const both = { ...span(T0 + 2 * HOUR, null, T0 + 3 * HOUR), scope };
    expect(gapsOf([both], T0, T0 + 3 * HOUR, [checkout, both], scope)).toEqual([
      { from: T0, to: T0 + HOUR },
      {
        from: T0 + HOUR,
        to: T0 + 2 * HOUR,
        elsewhere: true,
        partial: { watched: ["checkout"], missed: ["blind"] },
      },
    ]);
  });

  /**
   * Marco's two-namespace page merged team-blind alone and team-checkout
   * alone under "Watching other namespaces, not this one". Fails if two
   * stretches that watched different parts of the scope share one label,
   * or if two that watched the same part are drawn as two.
   */
  it("gives each stretch the part of the scope it watched, and joins stretches that watched the same", () => {
    const scope = ["blind", "checkout"];
    const before = { ...span(T0, T0 + HOUR), scope };
    const blind = { ...span(T0 + HOUR, T0 + 2 * HOUR), scope: ["blind"] };
    const blindAgain = {
      ...span(T0 + 2 * HOUR, T0 + 3 * HOUR),
      scope: ["blind"],
    };
    const checkout = {
      ...span(T0 + 3 * HOUR, T0 + 4 * HOUR),
      scope: ["checkout"],
    };
    const after = { ...span(T0 + 4 * HOUR, null, T0 + 5 * HOUR), scope };
    expect(
      gapsOf(
        [before, after],
        T0,
        T0 + 5 * HOUR,
        [before, blind, blindAgain, checkout, after],
        scope
      )
    ).toEqual([
      {
        from: T0 + HOUR,
        to: T0 + 3 * HOUR,
        elsewhere: true,
        partial: { watched: ["blind"], missed: ["checkout"] },
      },
      {
        from: T0 + 3 * HOUR,
        to: T0 + 4 * HOUR,
        elsewhere: true,
        partial: { watched: ["checkout"], missed: ["blind"] },
      },
    ]);
  });

  /**
   * Dana's All namespaces page read "Watching other namespaces, not this
   * one" for a stretch the app watched shop alone. Fails if a stretch that
   * watched some namespaces of an every-namespace page is not named by them.
   */
  it("names the namespaces a stretch watched on a page of every namespace", () => {
    const all = span(T0, T0 + HOUR);
    const shop = { ...span(T0 + HOUR, null, T0 + 2 * HOUR), scope: ["shop"] };
    const [part] = gapsOf([all], T0, T0 + 2 * HOUR, [all, shop], []);
    expect(part).toEqual({
      from: T0 + HOUR,
      to: T0 + 2 * HOUR,
      elsewhere: true,
      partial: { watched: ["shop"], missed: [] },
      running: true,
    });
    const t: T = (section, key, values) =>
      translate("en", section, key, values);
    const r: T = (section, key, values) =>
      translate("ru", section, key, values);
    const clock = (ms: number) => new Date(ms).toISOString().slice(11, 16);
    expect(gapWords(part, t, clock)).toBe(
      "Watching shop only, not the other namespaces, since 01:00"
    );
    expect(gapWords({ ...part, running: false }, r, clock)).toBe(
      "С 01:00 по 02:00 следили только за shop, а за остальными пространствами имён нет"
    );
  });

  /**
   * A span that watched the namespace but was refused the kind there is in
   * `watching` and not in the covering spans. Fails if that stretch is said
   * to have watched the scope only partly, with nothing named as missed.
   */
  it("calls a stretch not observed where every namespace of the scope was watched without the kind", () => {
    const refused = {
      ...span(T0, T0 + HOUR),
      scope: ["team"],
      unwatchedIn: ["Deployment/team"],
    };
    expect(gapsOf([], T0, T0 + HOUR, [refused], ["team"])).toEqual([
      { from: T0, to: T0 + HOUR, running: true },
    ]);
  });

  /**
   * Marco's two-namespace scope read "Watching other namespaces, not this
   * one" for a stretch team-blind alone was watched. Fails if a stretch
   * where some of the scope was watched throughout is not said to be that,
   * with which part, or if one where none was is.
   */
  it("says which of the scope's namespaces a stretch watched, where it watched some", () => {
    const both = { ...span(T0, T0 + HOUR), scope: ["blind", "checkout"] };
    const blind = { ...span(T0 + HOUR, T0 + 2 * HOUR), scope: ["blind"] };
    const back = {
      ...span(T0 + 2 * HOUR, null, T0 + 3 * HOUR),
      scope: ["blind", "checkout"],
    };
    const kube = { ...span(T0 + HOUR, T0 + 2 * HOUR), scope: ["kube-system"] };
    const scope = ["blind", "checkout"];
    expect(
      gapsOf([both, back], T0, T0 + 3 * HOUR, [both, blind, back], scope)
    ).toEqual([
      {
        from: T0 + HOUR,
        to: T0 + 2 * HOUR,
        elsewhere: true,
        partial: { watched: ["blind"], missed: ["checkout"] },
      },
    ]);
    expect(
      gapsOf([both, back], T0, T0 + 3 * HOUR, [both, kube, back], scope)
    ).toEqual([{ from: T0 + HOUR, to: T0 + 2 * HOUR, elsewhere: true }]);
  });

  /**
   * The same stretch read "45 seconds" and then "50 seconds": it was still
   * running when first drawn. Fails if a stretch that reaches the present
   * is given a length, or one that has ended changes its words when the
   * window moves on.
   */
  it("gives a running stretch a start and no length, and an ended one the same words later", () => {
    const clock = (ms: number) => new Date(ms).toISOString().slice(11, 19);
    const t: T = (section, key, values) =>
      translate("en", section, key, values);
    const mine = span(T0, T0 + 10_000);
    const [running] = gapsOf([mine], T0, T0 + 55_000);
    expect(gapWords(running, t, clock)).toBe("Not observed since 00:00:10");
    const later = { ...span(T0 + 60_000, null, T0 + 90_000) };
    const [ended] = gapsOf([mine, later], T0, T0 + 90_000);
    const [same] = gapsOf([mine, later], T0, T0 + 200_000);
    expect(gapWords(ended, t, clock)).toBe(
      "Not observed for 50 seconds at 00:00:10"
    );
    expect(gapWords(same, t, clock)).toBe(gapWords(ended, t, clock));
  });

  /**
   * Marco's ended stretch read "since 02:42 PM" for 30 s beside a header
   * saying the next watch had begun: the page's clock, read to the half
   * minute, was behind the span the store had just opened. Fails if the
   * window ends before a span the store holds, or if a gap that ends where
   * a span begins is still said to be running.
   */
  it("ends a stretch where the next span begins, however late the page's clock reads", () => {
    const before = span(T0, T0 + 60_000);
    const next = span(T0 + 90_000, null, T0 + 90_000);
    const stale = T0 + 75_000;
    const end = windowEnd([before, next], stale);
    expect(end).toBe(T0 + 90_000);
    expect(gapsOf([before, next], T0, end)).toEqual([
      { from: T0 + 60_000, to: T0 + 90_000 },
    ]);
  });
});

describe("what one object's timeline was watched by", () => {
  const span = (
    from: number,
    to: number | null,
    over: Partial<ObservedSpan> = {}
  ) => ({
    from,
    seenAt: to ?? from,
    to,
    unwatched: [],
    unwatchedIn: [],
    scope: [],
    kinds: ["Deployment"],
    ...over,
  });

  /**
   * A CronJob's own rows come from the name-only reading, its events from
   * the followed watches. Fails if its warnings are drawn watched while the
   * Event watch was refused, or its changes stop reading the name-only spans.
   */
  it("takes each kind's changes from its own source and events from the followed watches", () => {
    const spans = {
      followed: [
        span(T0, T0 + HOUR, { unwatched: ["Event"] }),
        span(T0 + HOUR, null),
      ],
      meta: [span(T0, null, { kinds: [] })],
    };
    const gaps = (show: "all" | "changes" | "warnings") =>
      gapsOf(
        coverageOf(spans, ["CronJob"], [], show).covering,
        T0,
        T0 + 2 * HOUR
      );
    expect(gaps("changes")).toEqual([]);
    expect(gaps("warnings")).toEqual([{ from: T0, to: T0 + HOUR }]);
    expect(gaps("all")).toEqual([{ from: T0, to: T0 + HOUR }]);
  });

  /** Two watches drawn as one: fails if a gap in either is drawn as watched. */
  it("watches only where both sets of spans did", () => {
    expect(
      bothCovering(
        [span(T0, T0 + 3 * HOUR), span(T0 + 4 * HOUR, null)],
        [span(T0 + HOUR, T0 + 5 * HOUR)]
      ).map(({ from, to }) => [from, to])
    ).toEqual([
      [T0 + HOUR, T0 + 3 * HOUR],
      [T0 + 4 * HOUR, T0 + 5 * HOUR],
    ]);
  });
});

describe("timelineOf", () => {
  /** The gap sits on the clock among the entries, dated by its end, so a reader scrolling down meets it where it happened. */
  it("puts a gap between the entries on either side of it", () => {
    const items = timelineOf({
      vouched: PLACED,
      revisions: [
        revision(1, [container("app", "app:1")]),
        revision(2, [container("app", "app:2")]),
      ],
      deliveries: [],
      helm: [],
      journal: [changeRow(T0 + 5 * HOUR)],
      spans: [
        { from: T0, seenAt: T0 + 3 * HOUR, to: T0 + 3 * HOUR },
        { from: T0 + 4 * HOUR, seenAt: T0 + 6 * HOUR, to: null },
      ],
      window: { from: T0, to: T0 + 6 * HOUR },
    });
    expect(items.map((item) => item.kind)).toEqual([
      "journal",
      "gap",
      "revision",
      "revision",
    ]);
    const gap = items[1];
    expect(gap.kind === "gap" && gap.gap).toEqual({
      from: T0 + 3 * HOUR,
      to: T0 + 4 * HOUR,
    });
    const newest = items[2];
    expect(newest.kind === "revision" && newest.against).toEqual({
      state: "compared",
      missing: 0,
      changes: [
        { container: "app", field: "image", from: "app:1", to: "app:2" },
      ],
      others: null,
    });
    const oldest = items[3];
    expect(oldest.kind === "revision" && oldest.against).toEqual({
      state: "oldest",
    });
  });

  /**
   * `revisionHistoryLimit` deletes the ReplicaSets in between. Drawn as one
   * rollout, four rollouts' worth of changes read as a single deploy.
   */
  it("counts the revisions the cluster no longer holds between two it does", () => {
    const items = timelineOf({
      vouched: PLACED,
      revisions: [
        revision(4, [container("app", "app:1")]),
        revision(9, [container("app", "app:4")]),
      ],
      deliveries: [],
      helm: [],
      journal: [],
      spans: [],
      window: { from: T0, to: T0 + 20 * HOUR },
    });
    const newest = items.find(
      (item) => item.kind === "revision" && item.revision.number === 9
    );
    expect(newest?.kind === "revision" && newest.against).toMatchObject({
      state: "compared",
      missing: 4,
    });
  });

  /**
   * `kubectl rollout undo` re-adopts the existing object and only bumps its
   * revision, so the newest revision carries the oldest creation time. Left
   * unsaid, the rollback is drawn as having happened before the change it
   * undid.
   */
  it("marks a revision whose object predates the revision before it", () => {
    const items = timelineOf({
      vouched: PLACED,
      revisions: [
        revision(2, [container("app", "app:2")]),
        {
          ...revision(3, [container("app", "app:1")]),
          at: new Date(T0).toISOString(),
        },
      ],
      deliveries: [],
      helm: [],
      journal: [],
      spans: [],
      window: { from: T0, to: T0 + 20 * HOUR },
    });
    const readopted = items.find(
      (item) => item.kind === "revision" && item.revision.number === 3
    );
    expect(readopted?.kind === "revision" && readopted.readopted).toBe(true);
    const other = items.find(
      (item) => item.kind === "revision" && item.revision.number === 2
    );
    expect(other?.kind === "revision" && other.readopted).toBe(false);
  });

  /**
   * A `ControllerRevision` whose snapshot will not parse arrives with empty
   * containers. Compared like any other it reads as a revision that ran
   * nothing, and every container is reported removed.
   */
  it("says nothing about a revision whose template was not read", () => {
    const items = timelineOf({
      vouched: PLACED,
      revisions: [
        revision(1, [container("app", "app:1")]),
        revision(2, [], { templateKnown: false }),
      ],
      deliveries: [],
      helm: [],
      journal: [],
      spans: [],
      window: { from: T0, to: T0 + 20 * HOUR },
    });
    const newest = items.find(
      (item) => item.kind === "revision" && item.revision.number === 2
    );
    expect(newest?.kind === "revision" && newest.against).toEqual({
      state: "unread",
    });
  });
});

describe("helmReleaseOf", () => {
  it("reads the release Helm stamped, defaulting the namespace to the object's own", () => {
    expect(helmReleaseOf({}, "shop")).toBeNull();
    expect(
      helmReleaseOf({ "meta.helm.sh/release-name": "api" }, "shop")
    ).toEqual({
      name: "api",
      namespace: "shop",
    });
    expect(
      helmReleaseOf(
        {
          "meta.helm.sh/release-name": "api",
          "meta.helm.sh/release-namespace": "platform",
        },
        "shop"
      )
    ).toEqual({ name: "api", namespace: "platform" });
  });
});

describe("the words", () => {
  /**
   * Two entries an hour apart are two entries an hour apart. The page lays
   * them on one clock and stops there; a sentence naming one as the reason
   * for the other would be a claim the events do not make.
   */
  it("never call a change the cause of anything, in either language", () => {
    // Two patterns, because `\b` in JavaScript is an ASCII word boundary: no
    // boundary exists before "п", so a single alternation with `\b` in front
    // of it matched no Russian word at all and the half of this guard that
    // reads the Russian catalogue was never once exercised.
    const claims = [
      /\b(cause[ds]?|because|led to|due to|resulted|triggered)/i,
      /(привел|вызвал|из-за|причин)/i,
    ];
    for (const catalogue of [en.changes, ru.changes]) {
      for (const [key, value] of Object.entries(catalogue)) {
        if (key === "changeCause") continue;
        const said = `${key}: ${JSON.stringify(value)}`;
        for (const claim of claims) expect(said).not.toMatch(claim);
      }
      // The Russian half really does match something when something is there.
      expect(`x: причина`).toMatch(claims[1]);
    }
  });
});

describe("which spans watched an object", () => {
  const span = (scope?: string[], unwatched?: string[]): ObservedSpan => ({
    from: T0,
    seenAt: T0,
    to: T0 + HOUR,
    ...(scope && { scope }),
    ...(unwatched && { unwatched }),
  });

  /**
   * Hours spent scoped to kube-system were drawn as hours watched on a
   * Deployment in lena-sandbox.
   */
  it("counts a span only for the namespaces it watched", () => {
    const kubeSystem = span(["kube-system"]);
    const both = span(["kube-system", "shop"]);
    const everywhere = span();
    expect(
      spansCovering([kubeSystem, both, everywhere], {
        kinds: [],
        namespaces: ["shop"],
      })
    ).toEqual([both, everywhere]);
    expect(
      spansCovering([kubeSystem, both, everywhere], {
        kinds: [],
        namespaces: [],
      })
    ).toEqual([everywhere]);
  });

  /**
   * StatefulSets refused in team-blind and watched in team-checkout: Marco's
   * StatefulSet in team-checkout was drawn as never watched. Fails if a
   * refusal in one namespace takes the span from the others.
   */
  it("counts a span for a kind in the namespaces it was not refused in", () => {
    const partly: ObservedSpan = {
      ...span(["team-checkout", "team-blind"]),
      unwatchedIn: ["StatefulSet/team-blind"],
    };
    const covering = (namespaces: string[]) =>
      spansCovering([partly], { kinds: ["StatefulSet"], namespaces });
    expect(covering(["team-checkout"])).toEqual([partly]);
    expect(covering(["team-blind"])).toEqual([]);
  });

  /**
   * Marco's header said "DaemonSet not watched: the cluster refused" with no
   * namespace though both in scope refused it, and nothing at all with one in
   * scope, while the Overview said "in 2 namespaces". Fails if a refusal stops
   * naming its scope, or words it otherwise than the Overview does.
   */
  it("says where each kind was refused, as the Overview says it", () => {
    const t: T = (section, key, values) =>
      translate("en", section, key, values);
    const r: T = (section, key, values) =>
      translate("ru", section, key, values);
    const both = {
      ...span(["team-checkout", "team-blind"], ["DaemonSet"]),
      unwatchedIn: ["StatefulSet/team-blind"],
    };
    expect(unwatchedWords(both, t)).toBe(
      "DaemonSet not watched in team-checkout and team-blind: the cluster refused · StatefulSet not watched in team-blind: the cluster refused"
    );
    expect(unwatchedWords(span(["team-checkout"], ["DaemonSet"]), t)).toBe(
      "DaemonSet not watched in team-checkout: the cluster refused"
    );
    expect(
      unwatchedWords(span(["team-blind"], ["StatefulSet", "DaemonSet"]), r)
    ).toBe(
      "StatefulSet, DaemonSet не отслеживаются в пространстве имён team-blind: кластер отказал"
    );
    expect(unwatchedWords(span(undefined, ["DaemonSet"]), t)).toBe(
      "DaemonSet not watched across the cluster: the cluster refused"
    );
  });

  it("does not count a span for a kind it was refused", () => {
    expect(
      spansCovering([span(undefined, ["DaemonSet"])], {
        kinds: ["DaemonSet"],
        namespaces: ["shop"],
      })
    ).toEqual([]);
  });
});

describe("a stretch watched with nothing recorded", () => {
  const t: T = (section, key, values) => translate("en", section, key, values);
  const clock = (ms: number) => new Date(ms).toISOString().slice(11, 16);
  const MINUTE = 60_000;
  const recorded = (at: number) => ({
    kind: "journal" as const,
    at,
    unplaced: false,
    row: changeRow(at, { namespace: "lena-sandbox", name: "hello-web" }),
  });

  /**
   * Lena's page said "watching since 07:24:23" and nothing of the nine quiet
   * minutes it had watched lena-sandbox before a scope switch. Fails if a
   * quiet stretch already over gets no row, or the running one gets a second.
   */
  it("gives every quiet stretch already over a row of its own", () => {
    const now = T0 + 30 * MINUTE;
    const spans = [
      { from: T0, seenAt: T0 + 9 * MINUTE, to: T0 + 9 * MINUTE },
      { from: T0 + 10 * MINUTE, seenAt: now, to: null },
    ];
    const rows = watchedStretches(spans, [], T0 - HOUR, now);
    expect(rows).toEqual([
      {
        kind: "watched",
        at: T0 + 9 * MINUTE,
        gap: { from: T0, to: T0 + 9 * MINUTE },
        quiet: true,
      },
    ]);
    const [row] = rows;
    if (row.kind !== "watched") throw new Error("not a watched row");
    expect(gapWords(row.gap, t, clock, "quiet")).toBe(
      "Watched 00:00 to 00:09: nothing here changed"
    );
  });

  /**
   * Marco may not watch DaemonSets: the hour was history after a restart and
   * the page said "Watched 10:00 to 11:00: nothing here changed" beside a
   * DaemonSet page that drew the same hour as not observed. Fails if a quiet
   * stretch stops carrying what its watch was refused, or words it as still
   * going on.
   */
  it("says what a quiet stretch's watch was refused", () => {
    const r: T = (section, key, values) =>
      translate("ru", section, key, values);
    const spans = [
      {
        from: T0,
        seenAt: T0 + 9 * MINUTE,
        to: T0 + 9 * MINUTE,
        unwatched: ["DaemonSet"],
      },
      { from: T0 + 10 * MINUTE, seenAt: T0 + 30 * MINUTE, to: null },
    ];
    const [row] = watchedStretches(spans, [], T0 - HOUR, T0 + 30 * MINUTE);
    if (row.kind !== "watched" || !row.refused)
      throw new Error("a quiet row with nothing refused");
    expect(unwatchedWords(row.refused, t, true)).toBe(
      "DaemonSet not watched across the cluster: the cluster refused"
    );
    expect(unwatchedWords(row.refused, r, true)).toBe(
      "DaemonSet не отслеживались во всём кластере: кластер отказал"
    );
  });

  /**
   * A refusal in a namespace the page does not show says nothing about the
   * rows it does. Fails if such a stretch is marked refused, or one refused
   * inside the page's scope is not.
   */
  it("says a refusal only where the page's scope reaches it", () => {
    const refusedIn = (scope: string[]) => {
      const spans = [
        {
          from: T0,
          seenAt: T0 + 9 * MINUTE,
          to: T0 + 9 * MINUTE,
          scope: ["shop", "ops"],
          unwatchedIn: ["DaemonSet/ops"],
        },
      ];
      const [row] = watchedStretches(spans, [], T0 - HOUR, T0 + HOUR, scope);
      return row.kind === "watched" ? (row.refused ?? null) : undefined;
    };
    expect(refusedIn(["shop"])).toBeNull();
    expect(refusedIn(["shop", "ops"])).toMatchObject({
      unwatchedIn: ["DaemonSet/ops"],
    });
    expect(refusedIn([])).toMatchObject({ unwatchedIn: ["DaemonSet/ops"] });
  });

  /**
   * A scope switch retires one span and opens the next at the same moment.
   * Fails if a stretch that was refused a kind and the one after it, which
   * was not, are told as one, with the refusal said of both or of neither.
   */
  it("keeps a refused stretch apart from the one that follows it", () => {
    const spans = [
      {
        from: T0,
        seenAt: T0 + 5 * MINUTE,
        to: T0 + 5 * MINUTE,
        unwatched: ["DaemonSet"],
      },
      { from: T0 + 5 * MINUTE, seenAt: T0 + 9 * MINUTE, to: T0 + 9 * MINUTE },
    ];
    const rows = watchedStretches(spans, [], T0 - HOUR, T0 + HOUR);
    expect(
      rows.map((row) =>
        row.kind === "watched" ? [row.gap.to, Boolean(row.refused)] : null
      )
    ).toEqual([
      [T0 + 5 * MINUTE, true],
      [T0 + 9 * MINUTE, false],
    ]);
  });

  /**
   * The hour Marco was refused DaemonSets recorded a Deployment's scaling,
   * and with a row to its name the stretch said nothing of the refusal.
   * Fails if a stretch with rows loses the row saying what its watch was
   * refused, if that row calls the stretch quiet, or is worded as one.
   */
  it("gives a stretch that recorded a change a row for what its watch was refused", () => {
    const r: T = (section, key, values) =>
      translate("ru", section, key, values);
    const span = (minutes: number, unwatched?: string[]) => ({
      from: T0,
      seenAt: T0 + minutes * MINUTE,
      to: T0 + minutes * MINUTE,
      unwatched,
    });
    const rows = (spans: ObservedSpan[], at: number) =>
      watchedStretches(spans, [recorded(at)], T0 - HOUR, T0 + HOUR);
    const [row] = rows([span(9, ["DaemonSet"])], T0 + 4 * MINUTE);
    if (row?.kind !== "watched" || !row.refused)
      throw new Error("no row for the refusal");
    expect(row.quiet).toBe(false);
    expect(row.gap).toEqual({ from: T0, to: T0 + 9 * MINUTE });
    expect(gapWords(row.gap, t, clock, "changed")).toBe(
      "Watched 00:00 to 00:09"
    );
    expect(gapWords(row.gap, r, clock, "changed")).toBe(
      "С 00:00 по 00:09 наблюдали"
    );
    const brief = { from: T0, to: T0 + 4_000 };
    expect(gapWords(brief, t, clock, "changed")).toBe(
      "Watched for 4 seconds at 00:00"
    );
    expect(gapWords(brief, r, clock, "changed")).toBe(
      "Наблюдали 4 секунды в 00:00"
    );
    // The same stretch with no row in it is still the quiet one.
    const [quiet] = rows([span(9, ["DaemonSet"])], T0 + 20 * MINUTE);
    expect(quiet).toMatchObject({ kind: "watched", quiet: true });
  });

  /** A stretch that recorded a change already has rows; fails if it is also called quiet. */
  it("calls no stretch quiet that recorded a change", () => {
    const spans = [{ from: T0, seenAt: T0 + 9 * MINUTE, to: T0 + 9 * MINUTE }];
    expect(
      watchedStretches(spans, [recorded(T0 + 4 * MINUTE)], T0 - HOUR, T0 + HOUR)
    ).toEqual([]);
  });
});

describe("a gap in words", () => {
  const t: T = (section, key, values) => translate("en", section, key, values);
  const r: T = (section, key, values) => translate("ru", section, key, values);
  const clock = (ms: number) => new Date(ms).toISOString().slice(11, 16);

  /** A resubscribe of a few seconds read "Не наблюдали с 20:23 по 20:23". */
  it("gives a gap under a minute its length, not two equal minutes", () => {
    const gap = { from: T0, to: T0 + 4_000 };
    expect(gapWords(gap, t, clock)).toBe("Not observed for 4 seconds at 00:00");
    expect(gapWords(gap, r, clock)).toBe("Не наблюдали 4 секунды в 00:00");
  });

  it("gives a longer gap its two ends", () => {
    expect(gapWords({ from: T0, to: T0 + HOUR }, t, clock)).toBe(
      "Not observed 00:00 to 01:00"
    );
  });

  /** A pill click is not the app going dark; fails if the scope's absence is worded as not observing. */
  it("says the namespaces were outside the scope when the app was watching elsewhere", () => {
    const gap = { from: T0, to: T0 + 17_000, elsewhere: true };
    expect(gapWords(gap, t, clock)).toBe(
      "Watching other namespaces, not this one, for 17 seconds at 00:00"
    );
    expect(gapWords(gap, r, clock)).toBe(
      "В течение 17 секунд (00:00) следили за другими пространствами имён, а за этим нет"
    );
    expect(
      gapWords({ from: T0, to: T0 + HOUR, elsewhere: true }, r, clock)
    ).toBe(
      "С 00:00 по 01:00 следили за другими пространствами имён, а за этим нет"
    );
  });

  /**
   * Lena read "Вне наблюдаемых пространств имён 57 секунд в 7 окт., 09:32" and
   * could not tell what the app had done for those 57 seconds. Fails if the
   * row stops saying it was watching elsewhere, or loses the number's form.
   */
  it.each([
    [1, "В течение 1 секунды (00:00) следили"],
    [2, "В течение 2 секунд (00:00) следили"],
    [21, "В течение 21 секунды (00:00) следили"],
    [57, "В течение 57 секунд (00:00) следили"],
  ])(
    "words a %i s stretch spent in another namespace in the form its number takes",
    (seconds, start) => {
      const span = (from: number, to: number | null): ObservedSpan => ({
        from,
        to,
        seenAt: to ?? from,
      });
      const [hole] = gapsOf(
        [span(T0 - HOUR, T0), span(T0 + seconds * 1000, T0 + HOUR)],
        T0 - HOUR,
        T0 + HOUR,
        [span(T0 - HOUR, T0 + HOUR)]
      );
      expect(hole.elsewhere).toBe(true);
      expect(gapWords(hole, r, clock).slice(0, start.length)).toBe(start);
      expect(gapWords(hole, r, clock)).not.toMatch(/Вне наблюдаемых/);
    }
  );
});

describe("where the rows before the running watch came from", () => {
  const t: T = (section, key, values) => translate("en", section, key, values);
  const clock = (ms: number) => new Date(ms).toISOString().slice(11, 19);
  const MINUTE = 60_000;
  const row = (at: number) => ({
    kind: "journal" as const,
    at,
    unplaced: false,
    row: changeRow(at, { name: "web" }),
  });

  /**
   * A relist writes its rows a moment before its span opens, so no span
   * holds them. Fails if such a row is left out of the range the sentence
   * gives while a span that holds another row is in it.
   */
  it("reaches a row no span holds as well as the spans that hold the rest", () => {
    const spans = [
      { from: T0, seenAt: T0 + 10 * MINUTE, to: T0 + 10 * MINUTE },
      { from: T0 + 20 * MINUTE, seenAt: T0 + 30 * MINUTE, to: null },
    ];
    expect(
      earlierRowsWords(
        spans,
        [row(T0 + 5 * MINUTE), row(T0 + 20 * MINUTE - 5)],
        T0 + 20 * MINUTE,
        t,
        clock
      )
    ).toBe(
      "Changes before 00:20:00 were recorded by this app while it watched from 00:00:00 to 00:19:59; the events are the cluster's own record"
    );
  });
});

describe("the cluster's events and the recorded changes on one clock", () => {
  const NOW = T0 + 6 * HOUR;
  const window = { from: T0, to: NOW };
  const event = (at: number, type: "Warning" | "Normal"): TimelineRow => ({
    ...changeRow(at, { id: `e${at}`, kind: "Pod", group: "", name: "api-1" }),
    what: {
      says: "event",
      event: {
        name: `api-1.${at}`,
        namespace: "shop",
        uid: `e${at}`,
        type,
        reason: type === "Warning" ? "BackOff" : "Pulled",
        message: "said by the kubelet",
        source: "kubelet",
        involvedObject: {
          kind: "Pod",
          name: "api-1",
          namespace: "shop",
          uid: "p1",
        },
        count: 3,
        firstTimestamp: new Date(at - HOUR).toISOString(),
        lastTimestamp: new Date(at).toISOString(),
      },
    },
  });
  const rows = [
    changeRow(T0 + 5 * HOUR),
    event(T0 + 4 * HOUR, "Warning"),
    event(T0 + 3 * HOUR, "Normal"),
    changeRow(T0 + 2 * HOUR),
  ];
  const span: ObservedSpan = { from: T0, seenAt: NOW, to: null };
  const items = (over: Partial<Parameters<typeof timelineOf>[0]> = {}) =>
    timelineOf({
      vouched: PLACED,
      revisions: [revision(1, [container("app", "app:1")])],
      deliveries: [],
      helm: [],
      journal: rows,
      spans: [span],
      window,
      ...over,
    });

  /**
   * A change or an event no read placed may be another cluster's. Fails if
   * either is marked otherwise, or a timeline with no word of what was
   * vouched for draws any row as placed.
   */
  it("marks each row no read placed, and every row where nothing says", () => {
    const marked = (vouched: Parameters<typeof timelineOf>[0]["vouched"]) =>
      items({ vouched }).flatMap((item) =>
        item.kind === "journal" || item.kind === "event" ? [item.unplaced] : []
      );
    expect(marked([{ first: T0 + 4 * HOUR, last: null }])).toEqual([
      false,
      false,
      true,
      true,
    ]);
    expect(marked(undefined)).toEqual([true, true, true, true]);
  });

  /** Fails if an event is not laid among the changes by its last time, or a filter keeps what it was asked to leave out. */
  it("lays each event among the changes and draws what each filter asks for", () => {
    expect(items().map((item) => item.kind)).toEqual([
      "journal",
      "event",
      "event",
      "journal",
      "revision",
    ]);
    expect(items({ show: "changes" }).map((item) => item.kind)).toEqual([
      "journal",
      "journal",
      "revision",
    ]);
    const warnings = items({ show: "warnings" });
    expect(warnings.map((item) => item.kind)).toEqual(["event"]);
    expect(warnings[0].kind === "event" && warnings[0].event.type).toBe(
      "Warning"
    );
  });

  /**
   * Rows let go at a bound are not rows that never happened. Fails if the
   * line is not drawn, drawn under a filter whose rows it is not about, or
   * a stretch before it is still called quiet.
   */
  it("says where a class of rows was let go, and calls no stretch before it quiet", () => {
    const letGo = {
      changes: { before: T0 + HOUR, cleared: false },
      warnings: null,
      normal: { before: T0 + 2 * HOUR, cleared: false },
    };
    const lines = (show: "all" | "changes" | "warnings") =>
      items({ letGo, show }).filter((item) => item.kind === "letGo");
    expect(
      lines("all").map((item) => item.kind === "letGo" && item.of)
    ).toEqual(["normal", "changes"]);
    expect(lines("warnings")).toEqual([]);
    const closed: ObservedSpan = {
      from: T0,
      seenAt: T0 + 30 * 60_000,
      to: T0 + 30 * 60_000,
    };
    const quiet = watchedStretches([closed], [], T0, NOW, [], T0 + HOUR);
    expect(quiet).toEqual([]);
    const known = watchedStretches([closed], [], T0, NOW);
    expect(known.map((item) => item.kind === "watched" && item.quiet)).toEqual([
      true,
    ]);
  });

  /** A watch whose changes were let go recorded some. Fails if it says nothing changed since it began. */
  it("does not call a watch quiet when its changes were let go", () => {
    expect(quietSince({ from: T0 }, [], T0 + HOUR, "all")).toBeNull();
    expect(quietSince({ from: T0 }, [], -Infinity, "all")).toBe(T0);
  });

  /** A catch-up failed: nothing since the last read is known. Fails if the watch is still called quiet. */
  it("knows no change row after a read that failed", () => {
    const known = changesKnownFrom({
      letGo: undefined,
      readFrom: null,
      error: new Error("disk refused"),
    });
    expect(quietSince({ from: T0 }, [], known, "all")).toBeNull();
  });

  /** Rows below the first page were not read. Fails if a watch older than them is called quiet. */
  it("knows the change rows only from where they were read", () => {
    const known = (readFrom: number | null) =>
      changesKnownFrom({ letGo: undefined, readFrom });
    expect(quietSince({ from: T0 }, [], known(T0 + HOUR), "all")).toBeNull();
    expect(quietSince({ from: T0 }, [], known(null), "all")).toBe(T0);
  });

  /** Older rows not read yet sit below the end of what is drawn. Fails if a gap or a revision is drawn among rows that were never read. */
  it("ends where the rows read end, while older ones remain", () => {
    const drawn = items({ readFrom: T0 + 3 * HOUR });
    expect(
      drawn.every((item) => item.at === null || item.at >= T0 + 3 * HOUR)
    ).toBe(true);
    expect(drawn.some((item) => item.kind === "revision")).toBe(false);
  });
});

describe("a recorded change in words", () => {
  const en: T = (section, key, values) => translate("en", section, key, values);
  const ru: T = (section, key, values) => translate("ru", section, key, values);

  /** Fails if a value the timeline never kept reads as a value that never changed. */
  it("names a field whose value is not kept, in both languages", () => {
    const row = changeRow(T0, {
      what: {
        says: "changed",
        fields: [
          { says: "notKept", path: "data.password", was: true, is: true },
          { says: "notKept", path: "data.token", was: false, is: true },
        ],
        more: 2,
        before: null,
      },
    });
    expect(rowWords(row, en)).toBe(
      "data.password changed (values are not kept); data.token added (values are not kept); and 2 more fields"
    );
    expect(rowWords(row, ru)).toContain("значения не сохраняются");
  });

  /** A kind seen by name only is said to be: fails if a generation reads as the whole change. */
  it("says a change seen by name only did not show what changed", () => {
    const row = changeRow(T0, {
      kind: "Job",
      what: { says: "generation", from: 3, to: 4 },
    });
    expect(rowWords(row, en)).toBe(
      "changed: generation 3 → 4. Seen by name only; what changed was not seen."
    );
  });
});

describe("which spans speak for a kind", () => {
  const followed = [{ from: T0, seenAt: T0, to: null, kinds: ["Deployment"] }];
  const meta = [{ from: T0 + HOUR, seenAt: T0 + HOUR, to: null }];

  /** Fails if a kind read by name only is drawn against the followed kinds' watch, which never read it. */
  it("gives a followed kind the followed spans and every other kind the name-only ones", () => {
    expect(spansFor({ followed, meta }, "Deployment")).toEqual(followed);
    expect(spansFor({ followed, meta }, "Job")).toBe(meta);
    expect(spansFor(undefined, "Job")).toEqual([]);
  });

  /**
   * Gateway API installed mid-week: the spans before it followed no route.
   * Fails if an earlier span that did not name the kind is drawn as having
   * watched it, which hides the gap before the kind was served.
   */
  it("takes only the followed spans that name the kind", () => {
    const before = {
      from: T0,
      seenAt: T0 + HOUR,
      to: T0 + HOUR,
      kinds: ["Deployment"],
    };
    const after = {
      from: T0 + HOUR,
      seenAt: T0 + HOUR,
      to: null,
      kinds: ["Deployment", "HTTPRoute"],
    };
    const followed: ObservedSpan[] = [before, after];
    expect(spansFor({ followed, meta }, "HTTPRoute")).toEqual([after]);
  });
});
