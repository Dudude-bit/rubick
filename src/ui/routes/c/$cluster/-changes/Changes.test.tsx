import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import { act, screen, waitFor } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

import {
  ScreenShareProvider,
  useScreenSections,
} from "@/components/share/screen-share";
import type {
  TimelinePage,
  TimelineQuery,
  TimelineRow,
} from "@/generated/types";
import type { SpanLike } from "@/lib/changes";
import { forgetChannels } from "@/lib/events";
import { layOutVirtualLists } from "@/test/virtual-layout";
import { useClusterStore } from "@/stores/clusterStore";
import { useLocaleStore } from "@/stores/localeStore";
import { formatWhen } from "@/lib/utils";
import { renderWithRouter } from "@/test/render";
vi.mock("@/lib/changes", async (original) => {
  const real = await original<typeof import("@/lib/changes")>();
  return { ...real, timelineOf: vi.fn(real.timelineOf) };
});
vi.mock("@/components/share/ShareAction", async (original) =>
  (await import("@/test/shared-scope")).withSharedScope(original as never)
);

import { Changes } from "./Changes";

const NOW = Date.now();

/** The kinds the backend's spans say they followed, as the recorder writes them. */
const JOURNAL_KINDS = ["Deployment", "StatefulSet", "DaemonSet"];

/** A change as these cases were written: one field of one workload. */
interface Entry {
  id: string;
  context: string;
  kind: string;
  namespace: string;
  name: string;
  at: number;
  field: "replicas" | "image";
  key: string | null;
  from: string;
  to: string;
}

let held: {
  entries: Entry[];
  spans: SpanLike[];
  meta?: SpanLike[];
  vouched?: TimelinePage["vouched"];
  down?: TimelinePage["down"];
} = {
  entries: [],
  spans: [],
};
let announce: ((event: { payload: unknown }) => void) | null = null;

function rowOf(entry: Entry, seq: number): TimelineRow {
  return {
    id: entry.id,
    seq,
    at: entry.at,
    kind: entry.kind,
    group: "apps",
    namespace: entry.namespace,
    name: entry.name,
    what: {
      says: "changed",
      fields: [
        {
          says: "moved",
          path:
            entry.field === "image"
              ? `spec.template.spec.containers[${entry.key}].image`
              : "spec.replicas",
          from: entry.from,
          to: entry.to,
        },
      ],
      more: 0,
      before: null,
    },
    atRelist: false,
  };
}

/** What the backend recorded, answered as `timeline_read` would and announced as it would be. */
function recorded(next: {
  meta?: SpanLike[];
  entries?: Entry[];
  spans?: Record<string, SpanLike[]>;
}) {
  if (next.entries) held.entries = next.entries;
  if (next.spans) held.spans = next.spans.prod ?? [];
  if (next.meta) held.meta = next.meta;
  act(() =>
    announce?.({
      payload: {
        channel: "timeline-changed",
        context: "prod",
        rows: true,
        spans: true,
      },
    })
  );
}

function answer(query: TimelineQuery): TimelinePage {
  const scope = query.scope ?? [];
  const rows = held.entries
    .map((entry, index) => rowOf(entry, index + 1))
    .filter(
      (row) =>
        (scope.length === 0 || scope.includes(row.namespace ?? "")) &&
        (query.after === null || row.seq > query.after)
    )
    .sort((a, b) => b.at - a.at);
  return {
    rows,
    more: false,
    newest: held.entries.length,
    down: held.down ?? null,
    spans: {
      followed: held.spans.map((span) => ({
        unwatched: [],
        unwatchedIn: [],
        scope: [],
        kinds: JOURNAL_KINDS,
        ...span,
      })),
      meta: (held.meta ?? []).map((span) => ({
        unwatched: [],
        unwatchedIn: [],
        scope: [],
        kinds: [],
        ...span,
      })),
    },
    letGo: { changes: null, warnings: null, normal: null },
    keeping: { says: "kept" },
    unreadable: 0,
    epoch: 0,
    identity: { says: "known" },
    vouched: held.vouched ?? [{ first: 0, last: null }],
    attribution: 0,
  };
}

let unlaid = () => {};
beforeEach(() => {
  held = { entries: [], spans: [] };
  forgetChannels();
  vi.mocked(listen).mockImplementation(async (event, handler) => {
    if (event === "timeline-changed") announce = handler as typeof announce;
    return () => {};
  });
  vi.mocked(invoke).mockImplementation(async (command, args) =>
    command === "timeline_read"
      ? answer((args as { query: TimelineQuery }).query)
      : command === "timeline_follow"
        ? { anotherCluster: false }
        : undefined
  );
  unlaid = layOutVirtualLists();
});
afterEach(() => {
  announce = null;
  unlaid();
});

async function mount() {
  let collect: ReturnType<typeof useScreenSections> = null;
  function Probe() {
    collect = useScreenSections();
    return null;
  }
  await renderWithRouter(
    <ScreenShareProvider>
      <Changes />
      <Probe />
    </ScreenShareProvider>,
    { at: "/c/prod/changes", route: "/c/$cluster/changes" }
  );
  // What was kept is read once the page is up.
  await waitFor(() =>
    expect(screen.queryByText("Reading what was kept…")).toBeNull()
  );
  return () => collect!();
}

describe("a watch that stopped", () => {
  /** Changes said only "Not watching" for minutes after a Deployments 500, with no reason and no way back. Fails if the stop loses its why, its when or its Watch again. */
  it("says why and since when, and watches again on a click", async () => {
    useClusterStore.setState({
      isConnected: true,
      currentContext: "prod",
      namespaceScope: [],
    });
    const at = NOW - 30_000;
    held.down = { at, kind: "Deployment", message: "the server returned 500" };
    recorded({
      spans: { prod: [{ from: NOW - 60_000, seenAt: at, to: at }] },
    });

    const collect = await mount();
    const said = `The watch stopped at ${formatWhen(at, "clock")}: Deployment · the server returned 500`;
    expect(await screen.findByText(said)).toBeInTheDocument();
    const watched = () =>
      collect().find((section) => section.id === "changes-watched");
    expect(JSON.stringify(watched())).toMatch(
      /The watch stopped at \d\d:\d\d UTC: Deployment · the server returned 500/
    );
    act(() => screen.getByRole("button", { name: "Watch again" }).click());
    await waitFor(() =>
      expect(vi.mocked(invoke).mock.calls).toContainEqual([
        "timeline_follow",
        { scope: null, retry: true },
      ])
    );
    expect(screen.getByText(said)).toBeInTheDocument();

    held.down = null;
    recorded({ spans: { prod: [{ from: NOW, seenAt: NOW, to: null }] } });
    await waitFor(() => expect(screen.queryByText(said)).toBeNull());
    expect(screen.queryByRole("button", { name: "Watch again" })).toBeNull();
    expect(JSON.stringify(watched())).not.toContain("the server returned 500");
  });
});

describe("the stretches this app watched", () => {
  /**
   * Lena's page said "watching since 07:24:23" while it had watched
   * lena-sandbox from 07:14, and nothing covered the nine quiet minutes
   * before a scope switch. Fails if a watched stretch with nothing recorded
   * gets no row, on the page or in Share.
   */
  it("says a quiet stretch it watched before the running one was watched", async () => {
    useClusterStore.setState({
      isConnected: true,
      currentContext: "prod",
      namespaceScope: ["lena-sandbox"],
    });
    const scope = ["lena-sandbox"];
    recorded({
      entries: [],
      spans: {
        prod: [
          {
            from: NOW - 30 * 60_000,
            seenAt: NOW - 21 * 60_000,
            to: NOW - 21 * 60_000,
            scope,
          },
          {
            from: NOW - 21 * 60_000,
            seenAt: NOW - 20 * 60_000,
            to: NOW - 20 * 60_000,
            scope: ["default"],
          },
          { from: NOW - 20 * 60_000, seenAt: NOW, to: null, scope },
        ],
      },
    });

    const collect = await mount();
    const quiet = `Watched ${formatWhen(NOW - 30 * 60_000, "moment")} to ${formatWhen(NOW - 21 * 60_000, "moment")}: nothing here changed`;
    expect(screen.getByText(quiet)).toBeInTheDocument();
    const changes = collect().find((section) => section.id === "changes");
    const rows = changes?.body.type === "changes" ? changes.body.changes : [];
    expect(
      rows.some((row) =>
        row.parts.some((part) => part.text.startsWith("Watched "))
      )
    ).toBe(true);
  });

  /**
   * Marco may not watch DaemonSets in team-checkout. While the watch ran the
   * header named the refusal; after a restart the same stretch read "Watched
   * … nothing here changed". Fails if a past stretch stops saying what it
   * was refused inside the page's scope, or says a refusal outside it.
   */
  it("says what a past quiet stretch was refused, where the page shows it", async () => {
    useClusterStore.setState({
      isConnected: true,
      currentContext: "prod",
      namespaceScope: ["team-checkout"],
    });
    const past = (ago: number, refusedIn: string) => ({
      from: NOW - (ago + 9) * 60_000,
      seenAt: NOW - ago * 60_000,
      to: NOW - ago * 60_000,
      scope: ["team-checkout", "team-blind"],
      unwatchedIn: [`DaemonSet/${refusedIn}`],
    });
    recorded({
      entries: [],
      spans: {
        prod: [
          past(40, "team-checkout"),
          past(20, "team-blind"),
          {
            from: NOW - 60_000,
            seenAt: NOW,
            to: null,
            scope: ["team-checkout"],
          },
        ],
      },
    });

    await mount();
    expect(
      screen.getAllByText(/^Watched .+: nothing here changed$/)
    ).toHaveLength(2);
    expect(
      screen.getAllByText(
        "DaemonSet not watched in team-checkout: the cluster refused"
      )
    ).toHaveLength(1);
    expect(screen.queryByText(/not watched in team-blind/)).toBeNull();
  });

  /**
   * After a restart, the hour Marco was refused DaemonSets drew a Deployment's
   * rows and no word of the refusal: only a stretch with no rows said it.
   * Fails if a past stretch that recorded rows stops saying what its watch
   * was refused, on the page or in Share; if such a stretch is called quiet;
   * or if a stretch with rows and nothing refused gets a row of its own.
   */
  it("says what a past stretch with rows was refused, without calling it quiet", async () => {
    useClusterStore.setState({
      isConnected: true,
      currentContext: "prod",
      namespaceScope: [],
    });
    const past = (ago: number, unwatched?: string[]) => ({
      from: NOW - (ago + 9) * 60_000,
      seenAt: NOW - ago * 60_000,
      to: NOW - ago * 60_000,
      unwatched,
    });
    const scaled = (ago: number) => ({
      id: `scaled-${ago}`,
      context: "prod",
      kind: "Deployment",
      namespace: "shop",
      name: "web",
      at: NOW - ago * 60_000,
      field: "replicas" as const,
      key: null,
      from: "2",
      to: "3",
    });
    recorded({
      entries: [scaled(44), scaled(24)],
      spans: {
        prod: [
          past(40, ["DaemonSet"]),
          past(20),
          { from: NOW - 60_000, seenAt: NOW, to: null },
        ],
      },
    });

    const collect = await mount();
    const refused =
      "DaemonSet not watched across the cluster: the cluster refused";
    const stretch = `Watched ${formatWhen(NOW - 49 * 60_000, "moment")} to ${formatWhen(NOW - 40 * 60_000, "moment")}`;
    expect(screen.getAllByText(refused)).toHaveLength(1);
    expect(screen.getByText(refused).parentElement).toHaveTextContent(stretch);
    expect(screen.queryByText(/nothing here changed/)).toBeNull();
    expect(screen.getAllByText(/^Watched /)).toHaveLength(1);

    const changes = collect().find((section) => section.id === "changes");
    const rows = changes?.body.type === "changes" ? changes.body.changes : [];
    expect(
      rows.filter((row) => row.parts.some((part) => part.text === refused))
    ).toHaveLength(1);
    expect(
      rows.some((row) =>
        row.parts.some((part) => part.text.includes("nothing here changed"))
      )
    ).toBe(false);
  });

  /**
   * Marco switched back from team-blind alone at 14:44:00 and read "since
   * 02:42 PM" on the ended stretch for 30 s beside "Watching since 14:44:00":
   * the page's clock is read to the half minute. Fails if the stretch's end
   * waits for that clock rather than for the span that ended it.
   */
  it("ends a stretch the moment the next watch begins, not at the next tick of the page's clock", async () => {
    const at = Date.parse("2026-10-12T11:44:20Z");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(at);
    try {
      const both = ["team-blind", "team-checkout"];
      useClusterStore.setState({
        isConnected: true,
        currentContext: "prod",
        namespaceScope: both,
      });
      recorded({
        entries: [],
        spans: {
          prod: [
            {
              from: at - 10 * 60_000,
              seenAt: at - 2 * 60_000,
              to: at - 2 * 60_000,
              scope: both,
            },
            {
              from: at - 2 * 60_000,
              seenAt: at - 10_000,
              to: at - 10_000,
              scope: ["team-blind"],
            },
            { from: at - 10_000, seenAt: at - 10_000, to: null, scope: both },
          ],
        },
      });

      await mount();
      const ended = `Watching team-blind only, not team-checkout, ${formatWhen(at - 2 * 60_000, "moment")} to ${formatWhen(at - 10_000, "moment")}`;
      expect(screen.getByText(ended)).toBeInTheDocument();
      expect(screen.queryByText(/not team-checkout, since/)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("a stretch that watched part of the scope", () => {
  /**
   * Marco's two-namespace page called team-checkout's first stretch "Not
   * observed" and merged team-blind alone with team-checkout alone under
   * "Watching other namespaces, not this one". Fails if either stretch loses
   * its own label of what it watched.
   */
  it("names what each stretch watched, on its own row", async () => {
    const MIN = 60_000;
    const both = ["team-blind", "team-checkout"];
    const moment = (ago: number) => formatWhen(NOW - ago * MIN, "moment");
    useClusterStore.setState({
      isConnected: true,
      currentContext: "prod",
      namespaceScope: both,
    });
    const stretch = (from: number, to: number | null, scope: string[]) => ({
      from: NOW - from * MIN,
      seenAt: to === null ? NOW : NOW - to * MIN,
      to: to === null ? null : NOW - to * MIN,
      scope,
    });
    recorded({
      entries: [],
      spans: {
        prod: [
          stretch(60, 58, ["team-checkout"]),
          stretch(58, 30, both),
          stretch(30, 20, ["team-blind"]),
          stretch(20, 10, ["team-checkout"]),
          stretch(10, null, both),
        ],
      },
    });

    await mount();
    for (const words of [
      `Watching team-checkout only, not team-blind, ${moment(60)} to ${moment(58)}`,
      `Watching team-blind only, not team-checkout, ${moment(30)} to ${moment(20)}`,
      `Watching team-checkout only, not team-blind, ${moment(20)} to ${moment(10)}`,
    ])
      expect(screen.getByText(words)).toBeInTheDocument();
    expect(
      screen.getByText(new RegExp(`^Not observed .+ to ${moment(60)}$`))
    ).toBeInTheDocument();
    expect(screen.queryByText(/other namespaces/)).toBeNull();
  });
});

describe("rows no read placed", () => {
  /**
   * A reconnect to a cluster whose kube-system was refused, and a restart:
   * the rows it recorded read as the cluster's own history, on the page and
   * in Share. Fails if a row outside every vouched stretch is drawn or
   * shared without saying so, or one inside is said to be unplaced.
   */
  it("says of each row no read placed that it may be another cluster's, on the page and in Share", async () => {
    useClusterStore.setState({
      isConnected: true,
      currentContext: "prod",
      namespaceScope: [],
    });
    const entry = (id: string, at: number, name: string): Entry => ({
      id,
      context: "prod",
      kind: "Deployment",
      namespace: "shop",
      name,
      at,
      field: "replicas",
      key: null,
      from: "1",
      to: "2",
    });
    held.vouched = [{ first: 2, last: null }];
    recorded({
      entries: [
        entry("1", NOW - 120_000, "unplaced"),
        entry("2", NOW - 60_000, "placed"),
      ],
      spans: { prod: [{ from: NOW - 3_600_000, seenAt: NOW, to: null }] },
    });
    const collect = await mount();
    const aside =
      /^Recorded under this name while which cluster this is could not be checked/;
    expect(await screen.findAllByText(aside)).toHaveLength(1);
    const section = collect().find((section) => section.id === "changes");
    const shared =
      section?.body.type === "changes"
        ? section.body.changes.filter((row) =>
            row.parts.some((part) => aside.test(part.text))
          )
        : [];
    expect(shared.map((row) => row.ref?.stem)).toEqual(["unplaced"]);
  });
});

describe("what the Changes page offers Share", () => {
  /** Deleting the object's ref on a journal row leaves a shared report of a
   *  cluster-wide timeline with no way to tell which workload a row is about. */
  it("carries a ref on a journal row and marks the section watched", async () => {
    useClusterStore.setState({
      isConnected: true,
      currentContext: "prod",
      namespaceScope: [],
    });
    recorded({
      entries: [
        {
          id: "1",
          context: "prod",
          kind: "Deployment",
          namespace: "shop",
          name: "payments",
          at: NOW - 60_000,
          field: "image",
          key: "app",
          from: "v1",
          to: "v2",
        },
      ],
      spans: {
        prod: [{ from: NOW - 3_600_000, seenAt: NOW, to: null }],
      },
    });

    const collect = await mount();
    const sections = collect();
    const changes = sections.find((section) => section.id === "changes");
    expect(changes?.body.type).toBe("changes");
    const rows = changes?.body.type === "changes" ? changes.body.changes : [];
    expect(rows[0]).toMatchObject({
      ref: { kind: "Deployment", stem: "payments" },
    });

    const watched = sections.find(
      (section) => section.id === "changes-watched"
    );
    expect(watched?.body).toMatchObject({ type: "text" });
  });

  /** A gap in the window must read as "not observed", never as a quiet
   *  timeline: deleting the gap row lets a real blind spot pass as calm. */
  it("says a gap was not observed rather than dropping it", async () => {
    useClusterStore.setState({
      isConnected: true,
      currentContext: "prod",
      namespaceScope: [],
    });
    recorded({
      entries: [],
      spans: {
        prod: [
          {
            from: NOW - 2_000_000,
            seenAt: NOW - 1_000_000,
            to: NOW - 1_000_000,
          },
        ],
      },
    });

    const collect = await mount();
    await waitFor(() => {
      const watched = collect().find(
        (section) => section.id === "changes-watched"
      );
      expect(watched?.body).toMatchObject({ type: "text", role: "warn" });
    });
  });

  /**
   * A kind the cluster refused is named beside "watching": without it the
   * header claims every workload kind is on the clock.
   */
  it("names the kinds the cluster refused to let it watch", async () => {
    useClusterStore.setState({
      isConnected: true,
      currentContext: "prod",
      namespaceScope: ["team-checkout"],
    });
    recorded({
      entries: [],
      spans: {
        prod: [
          {
            from: NOW - 60_000,
            seenAt: NOW,
            to: null,
            unwatched: ["DaemonSet"],
            scope: ["team-checkout"],
          },
        ],
      },
    });

    const collect = await mount();
    expect(
      screen.getByText(
        "DaemonSet not watched in team-checkout: the cluster refused"
      )
    ).toHaveAttribute("title", "DaemonSet: team-checkout");
    const watched = collect().find(
      (section) => section.id === "changes-watched"
    );
    expect(watched?.body).toMatchObject({
      text: expect.stringContaining("DaemonSet not watched"),
      role: "warn",
    });
  });
});

describe("rows older than the running watch", () => {
  const MIN = 60_000;
  const lenaRow = (id: string, ago: number) => ({
    id,
    context: "prod",
    kind: "Deployment",
    namespace: "lena-sandbox",
    name: "hello-web",
    at: NOW - ago * MIN,
    field: "replicas" as const,
    key: null,
    from: "1",
    to: "2",
  });
  const allNamespaces = {
    from: NOW - 25 * MIN,
    seenAt: NOW - MIN,
    to: NOW - MIN,
  };
  const lenaSandbox = {
    from: NOW - MIN,
    seenAt: NOW,
    to: null,
    scope: ["lena-sandbox"],
  };

  /**
   * Lena's lena-sandbox Changes read "Watching since 06:55:06" over a line
   * saying it watched from 06:37: a scope change had retired one span and
   * opened the next at the same moment. Fails if the page or Share dates the
   * watch from the span instead of from where the unbroken watch began.
   */
  it("dates an unbroken watch from where it began, on the page and in Share", async () => {
    useClusterStore.setState({
      isConnected: true,
      currentContext: "prod",
      namespaceScope: ["lena-sandbox"],
    });
    recorded({
      entries: [lenaRow("a", 16), lenaRow("b", 6), lenaRow("c", 5)],
      spans: { prod: [allNamespaces, lenaSandbox] },
    });

    const collect = await mount();
    const since = `Watching since ${formatWhen(allNamespaces.from, "moment")}`;
    expect(screen.getByText(since)).toBeInTheDocument();
    expect(screen.queryByText(/were recorded by this app/)).toBeNull();
    const utc = new Intl.DateTimeFormat("en", {
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
      timeZone: "UTC",
    }).format(allNamespaces.from);
    const shared = collect().find((section) => section.id === "changes-watched")
      ?.body as { text: string };
    const sharedSince = `Watching since ${utc} UTC`;
    expect(shared.text.slice(0, sharedSince.length)).toBe(sharedSince);
    expect(shared.text.includes("were recorded")).toBe(false);
  });

  /** Fails if rows from a watch the app broke off are left without saying where they came from. */
  it("says the app recorded them while it watched earlier, across a gap", async () => {
    useClusterStore.setState({
      isConnected: true,
      currentContext: "prod",
      namespaceScope: ["lena-sandbox"],
    });
    recorded({
      entries: [lenaRow("a", 50), lenaRow("b", 5)],
      spans: {
        prod: [
          { from: NOW - 60 * MIN, seenAt: NOW - 40 * MIN, to: NOW - 40 * MIN },
          { ...lenaSandbox, from: NOW - 30 * MIN },
        ],
      },
    });

    await mount();
    expect(
      screen.getByText(`Watching since ${formatWhen(NOW - 30 * MIN, "moment")}`)
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        /^Changes before .+ were recorded by this app while it watched from .+ to .+; the events are the cluster's own record$/
      )
    ).toBeInTheDocument();
  });

  /**
   * Dana's header said the rows were recorded "from 02:37 PM to 02:38 PM"
   * above rows from 03:02 PM, recorded while the app watched shop alone and
   * listed below as watched until 03:13 PM. Fails if the header reads a
   * narrower set of stretches than the rows it is about were recorded in.
   */
  it("dates the earlier rows by every stretch that recorded them, on the page and in Share", async () => {
    useClusterStore.setState({
      isConnected: true,
      currentContext: "prod",
      namespaceScope: [],
    });
    const shopRow = { ...lenaRow("shop", 11), namespace: "shop" };
    recorded({
      entries: [lenaRow("a", 35.5), shopRow],
      spans: {
        prod: [
          { from: NOW - 36 * MIN, seenAt: NOW - 35 * MIN, to: NOW - 35 * MIN },
          {
            from: NOW - 18 * MIN,
            seenAt: NOW - MIN,
            to: NOW - MIN,
            scope: ["shop"],
          },
          { from: NOW - MIN, seenAt: NOW, to: null },
        ],
      },
    });

    const collect = await mount();
    const at = (ago: number) => formatWhen(NOW - ago * MIN, "moment");
    expect(
      screen.getByText(
        `Changes before ${at(1)} were recorded by this app while it watched from ${at(36)} to ${at(1)}; the events are the cluster's own record`
      )
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        `Watching shop only, not the other namespaces, ${at(18)} to ${at(1)}`
      )
    ).toBeInTheDocument();
    const shared = collect().find((section) => section.id === "changes-watched")
      ?.body as { text: string };
    const utc = (ago: number) =>
      new Intl.DateTimeFormat("en", {
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
        timeZone: "UTC",
      }).format(NOW - ago * MIN);
    expect(shared.text).toContain(
      `while it watched from ${utc(36)} UTC to ${utc(1)} UTC`
    );
  });

  /** Fails if the line is said where every row is the running watch's own. */
  it("says nothing about an earlier watch when every row is the running watch's own", async () => {
    useClusterStore.setState({
      isConnected: true,
      currentContext: "prod",
      namespaceScope: ["lena-sandbox"],
    });
    recorded({
      entries: [lenaRow("now", 0.5)],
      spans: { prod: [allNamespaces, lenaSandbox] },
    });

    await mount();
    expect(screen.getByText(/^Watching since/)).toBeInTheDocument();
    expect(screen.queryByText(/were recorded by this app/)).toBeNull();
  });
});

describe("a watch that has recorded nothing", () => {
  const MIN = 60_000;
  const watchingSince = NOW - 10 * MIN;
  const yesterday = {
    from: NOW - 30 * 60 * MIN,
    seenAt: NOW - 20 * 60 * MIN,
    to: NOW - 20 * 60 * MIN,
  };
  const running = { from: watchingSince, seenAt: NOW, to: null };
  const quiet = `No change recorded since ${formatWhen(watchingSince, "moment")}: of the Deployments, StatefulSets, and DaemonSets this app watches here, none was created, deleted, scaled or edited.`;

  /**
   * Marco's Changes page showed only the "Not observed" box, never whether
   * the watch since 06:37 had seen nothing or was still loading. Fails if a
   * quiet watch is left unsaid, on the page or in Share.
   */
  it("says no change was recorded since the watch began, beside the gap before it", async () => {
    useClusterStore.setState({
      isConnected: true,
      currentContext: "prod",
      namespaceScope: [],
    });
    recorded({
      entries: [],
      spans: { prod: [yesterday, running] },
    });

    const collect = await mount();
    expect(screen.getByTestId("changes-quiet").textContent).toBe(quiet);
    expect(screen.getByText(/^Not observed /)).toBeInTheDocument();
    const watched = collect().find(
      (section) => section.id === "changes-watched"
    );
    expect(watched?.body).toMatchObject({
      text: expect.stringContaining("No change recorded since"),
    });
  });

  /**
   * After a restart, the rows under a "Not observed" stretch were the
   * cluster's own events from those hours, beside a footer saying nothing is
   * known of a gap. Fails if the footer stops excepting the events the
   * cluster still held.
   */
  it("says a gap's only known rows are the events the cluster still held", async () => {
    useClusterStore.setState({
      isConnected: true,
      currentContext: "prod",
      namespaceScope: [],
    });
    recorded({ entries: [], spans: { prod: [yesterday, running] } });
    await mount();
    expect(
      screen.getByText(
        /no change made then is known, and its only events are those the cluster still held when this app looked again/
      )
    ).toBeInTheDocument();
  });

  /**
   * Dana read "no workload here was created, deleted, scaled or edited" while
   * cron-demo made and deleted a Job every five minutes: the journal follows
   * three kinds and the sentence spoke for all of them. Fails if the quiet
   * line stops naming exactly the kinds the journal follows, in either language.
   */
  it("names the kinds a quiet watch speaks for, and only those", async () => {
    useClusterStore.setState({
      isConnected: true,
      currentContext: "prod",
      namespaceScope: [],
    });
    recorded({ entries: [], spans: { prod: [running] } });

    await mount();
    const said = screen.getByTestId("changes-quiet").textContent ?? "";
    for (const kind of JOURNAL_KINDS) expect(said).toContain(kind);
    expect(said).not.toMatch(/\bJobs?\b|workload/);

    useLocaleStore.setState({ choice: "ru" });
    await waitFor(() =>
      expect(screen.getByTestId("changes-quiet").textContent).toContain(
        "Deployments, StatefulSets и DaemonSets"
      )
    );
    useLocaleStore.setState({ choice: null });
  });

  /**
   * Refused DaemonSets, Marco read "of the Deployments, StatefulSets, and
   * DaemonSets this app watches here, none was created" beside a lock saying
   * DaemonSets were not watched. Fails if the quiet line, on the page or in
   * Share, speaks for a kind its watch was refused everywhere, or drops one
   * refused in some namespaces only, which it does watch in the rest.
   */
  it("does not speak for a kind the running watch was refused", async () => {
    useClusterStore.setState({
      isConnected: true,
      currentContext: "prod",
      namespaceScope: ["shop", "ops"],
    });
    const scope = ["shop", "ops"];
    recorded({
      entries: [],
      spans: {
        prod: [
          {
            ...running,
            scope,
            unwatched: ["DaemonSet"],
            unwatchedIn: ["StatefulSet/ops"],
          },
        ],
      },
    });

    const collect = await mount();
    const said = screen.getByTestId("changes-quiet").textContent ?? "";
    expect(said).toContain(
      "of the Deployments and StatefulSets this app watches here"
    );
    expect(said).not.toContain("DaemonSets");
    const watched = collect().find(
      (section) => section.id === "changes-watched"
    );
    const text = watched?.body.type === "text" ? watched.body.text : "";
    expect(text).toContain(
      "of the Deployments and StatefulSets this app watches here"
    );
  });

  /** Fails if a change the running watch recorded is denied, or one recorded before it counts as its own. */
  it("counts only the running watch's own rows", async () => {
    useClusterStore.setState({
      isConnected: true,
      currentContext: "prod",
      namespaceScope: [],
    });
    const row = (id: string, at: number) => ({
      id,
      context: "prod",
      kind: "Deployment",
      namespace: "team-checkout",
      name: "worker",
      at,
      field: "replicas" as const,
      key: null,
      from: "1",
      to: "0",
    });
    recorded({
      entries: [row("before", NOW - 21 * 60 * MIN)],
      spans: { prod: [yesterday, running] },
    });
    await mount();
    expect(screen.getByTestId("changes-quiet").textContent).toBe(quiet);

    recorded({
      entries: [row("before", NOW - 21 * 60 * MIN), row("now", NOW - MIN)],
    });
    await waitFor(() =>
      expect(screen.queryByTestId("changes-quiet")).toBeNull()
    );
  });
});

describe("what the page computes on a render", () => {
  /**
   * Every render laid the week's rows out again: the read was a new object
   * each time, so the memo over thousands of rows never held. Fails if a
   * render that changes nothing the timeline reads lays it out again.
   */
  it("lays the rows out again only when what it reads changes", async () => {
    useClusterStore.setState({
      isConnected: true,
      currentContext: "prod",
      namespaceScope: [],
    });
    recorded({ entries: [], spans: { prod: [] } });
    await mount();
    const { timelineOf } = await import("@/lib/changes");
    const before = vi.mocked(timelineOf).mock.calls.length;
    act(() => useClusterStore.setState({ error: "unrelated" }));
    act(() => useClusterStore.setState({ error: null }));
    expect(vi.mocked(timelineOf).mock.calls.length).toBe(before);
  });
});

describe("kinds a namespace-bound reader is refused", () => {
  /**
   * As audit-reader on audit-test the footer ended in ninety resource names,
   * a third of the screen, and the header named sixteen kinds. Fails if past
   * a handful they are named rather than counted, or the names cannot be
   * reached, or Share loses them.
   */
  it("counts them on the page, names them on asking, and keeps every name in Share", async () => {
    useClusterStore.setState({
      isConnected: true,
      currentContext: "prod",
      namespaceScope: ["audit-test"],
    });
    const many = (n: number, kind: string) =>
      Array.from({ length: n }, (_, i) => `${kind}${i}.demo.k8s-gui.io`);
    const span = (unwatched: string[]) => ({
      from: NOW - 60_000,
      seenAt: NOW,
      to: null,
      scope: ["audit-test"],
      unwatched,
    });
    recorded({
      entries: [],
      spans: { prod: [span(many(16, "Widget"))] },
      meta: [span(many(90, "gadgets"))],
    });
    const collect = await mount();
    expect(
      screen.getByText(
        "16 kinds not watched in audit-test: the cluster refused"
      )
    ).toBeInTheDocument();
    const footer = screen.getByText(
      /90 kinds not watched in audit-test: the cluster refused/
    );
    expect(footer.textContent).not.toContain("gadgets0.demo");
    const [, shown] = screen.getAllByRole("button", { name: "Show" });
    act(() => shown.click());
    expect(
      screen.getByText(/gadgets89\.demo\.k8s-gui\.io not watched in audit-test/)
    ).toBeInTheDocument();
    const watched = collect().find(
      (section) => section.id === "changes-watched"
    );
    const text = watched?.body.type === "text" ? watched.body.text : "";
    expect(text).toContain("Widget15.demo.k8s-gui.io");
  });
});

describe("a timeline that could not be read", () => {
  /** Losing the first page or its catch-up should leave a way back without changing filters. */
  it.each(["start", "catch-up"])(
    "retries the unanswered journal from its head (%s)",
    async (mode) => {
      useClusterStore.setState({
        isConnected: true,
        currentContext: "prod",
        namespaceScope: ["shop"],
      });
      let active = false;
      const sent: TimelineQuery[] = [];
      vi.mocked(invoke).mockImplementation(async (command, args) => {
        if (command !== "timeline_read") return;
        const { query } = args as { query: TimelineQuery };
        sent.push(query);
        if (!active && (mode === "start" || query.after !== null))
          throw {
            code: "NO_ANSWER",
            says: "incompleteReply",
            message: "Incomplete IPC response",
          };
        return answer(query);
      });
      await mount();
      expect(
        await screen.findByText(/The app received only part of the response/)
      ).toBeVisible();
      const retry = screen.getByRole("button", { name: "Try the read again" });
      const previous = sent.length;
      held.entries = [
        {
          id: "again",
          context: "prod",
          kind: "Deployment",
          namespace: "shop",
          name: "retry-cart",
          at: Date.now() - 4000,
          field: "replicas",
          key: null,
          from: "1",
          to: "2",
        },
      ];
      active = true;
      act(() => retry.click());
      await waitFor(() =>
        expect(document.body).toHaveTextContent("retry-cart")
      );
      expect(sent[previous]).toMatchObject({
        scope: ["shop"],
        context: "prod",
        after: mode === "catch-up" ? 0 : null,
        before: null,
        show: "all",
      });
      await waitFor(() =>
        expect(screen.queryByText(/The app received only part/)).toBeNull()
      );
      expect(
        screen.queryByRole("button", { name: "Try the read again" })
      ).toBeNull();
    }
  );
  /**
   * The page said the read failed, then "Not watching this cluster right
   * now" over an empty clock, and the file sent on said the window held
   * nothing. Fails if a failed read claims either.
   */
  it("says only that it could not be read, on the page and in Share", async () => {
    useClusterStore.setState({
      isConnected: true,
      currentContext: "prod",
      namespaceScope: [],
    });
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === "timeline_read") throw new Error("disk refused");
      return undefined;
    });
    const collect = await mount();
    await waitFor(() =>
      expect(
        screen.getByText(/^The timeline could not be read: /)
      ).toBeInTheDocument()
    );
    expect(
      screen.queryByText("Not watching this cluster right now.")
    ).toBeNull();
    expect(screen.queryByText(/^Not observed /)).toBeNull();
    const texts = JSON.stringify(collect());
    expect(texts).not.toContain("Nothing on this clock in the window.");
    expect(texts).not.toContain("Not watching this cluster right now.");
    expect(texts).toContain("The timeline could not be read: ");
  });
});

describe("warnings only, where the Event watch was refused", () => {
  const MIN = 60_000;
  /**
   * A ClusterRole without events, then a RoleBinding that grants them: under
   * Warnings only the hour without events read "Watching since" its start
   * and "No warning recorded in the window." Fails if a stretch the Event
   * watch was refused is drawn as watched there.
   */
  it("draws the refused stretch as not observed and watches from where events were let in", async () => {
    useClusterStore.setState({
      isConnected: true,
      currentContext: "prod",
      namespaceScope: [],
    });
    const refused = {
      from: NOW - 60 * MIN,
      seenAt: NOW - 30 * MIN,
      to: NOW - 30 * MIN,
      unwatched: ["Event"],
    };
    const granted = { from: NOW - 30 * MIN, seenAt: NOW, to: null };
    recorded({ entries: [], spans: { prod: [refused, granted] } });
    await mount();
    act(() => screen.getByRole("button", { name: "Warnings only" }).click());
    await waitFor(() =>
      expect(
        screen.getByText(
          `Watching since ${formatWhen(granted.from, "moment")}`,
          { exact: false }
        )
      ).toBeInTheDocument()
    );
    const unobserved = screen.getByText(/^Not observed /).textContent ?? "";
    expect(unobserved).toMatch(
      new RegExp(` to ${formatWhen(refused.to, "moment")}$`)
    );
  });

  /**
   * "Watching since 22:47:36" stood beside "Nov 15 at 10:47 PM" for the same
   * moment. Fails if the header and the stretch it follows write one moment
   * in two formats.
   */
  it("writes the moment the watch began as the stretch before it ends", async () => {
    useClusterStore.setState({
      isConnected: true,
      currentContext: "prod",
      namespaceScope: [],
    });
    const began = NOW - 30 * MIN;
    recorded({
      entries: [],
      spans: { prod: [{ from: began, seenAt: NOW, to: null }] },
    });
    await mount();
    const said = formatWhen(began, "moment");
    expect(screen.getByText(`Watching since ${said}`)).toBeInTheDocument();
    expect(screen.getByText(/^Not observed /).textContent).toMatch(
      new RegExp(` to ${said}$`)
    );
  });
});

describe("warnings only, while the Event watch is refused", () => {
  /**
   * The running span was refused the Event watch, and under Warnings only
   * the page said "Watching since" over a list of warnings nobody could
   * read. Fails if the header or Share call that watching, or stop naming
   * the refusal.
   */
  it("says it is not watching and names the refusal, on the page and in Share", async () => {
    useClusterStore.setState({
      isConnected: true,
      currentContext: "prod",
      namespaceScope: [],
    });
    const refused = {
      from: NOW - 30 * 60_000,
      seenAt: NOW,
      to: null,
      unwatched: ["Event"],
    };
    recorded({ entries: [], spans: { prod: [refused] } });
    const collect = await mount();
    act(() => screen.getByRole("button", { name: /Warnings only/ }).click());
    await waitFor(() =>
      expect(
        screen.getByText("Not watching this cluster right now.", {
          exact: false,
        })
      ).toBeInTheDocument()
    );
    expect(screen.queryByText(/^Watching since/)).toBeNull();
    expect(
      screen.getByText(
        /Event not watched across the cluster: the cluster refused/
      )
    ).toBeInTheDocument();
    const watched = collect().find(
      (section) => section.id === "changes-watched"
    );
    const text = watched?.body.type === "text" ? watched.body.text : "";
    expect(text).toContain("Not watching this cluster right now.");
    expect(text).toContain("Event not watched across the cluster");
  });
});

describe("the Changes window toggle", () => {
  /** Russian read "24ч" and "7д" here and "24 ч" on every age beside it. Fails if the toggle stops using the locale's own units. */
  it("names its windows the way every age in the reader's language is written", async () => {
    useClusterStore.setState({ isConnected: true, currentContext: "prod" });
    recorded({ entries: [], spans: {} });
    useLocaleStore.setState({ choice: "ru" });
    await mount();
    expect(screen.getByRole("button", { name: "24 ч" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "7 д." })).toBeInTheDocument();
    useLocaleStore.setState({ choice: null });
  });
});

/**
 * The scope is the window's, in neither the address nor the rows: a file
 * made from a tab on two namespaces named none and read as the cluster.
 * Fails if the screen stops telling Share which namespaces it read.
 */
describe("the scope Changes tells Share", () => {
  it("names every namespace the window is on", async () => {
    useClusterStore.setState({
      isConnected: true,
      currentContext: "prod",
      namespaceScope: ["shop", "web"],
    });
    await mount();
    expect(screen.getByTestId("shared-scope")).toHaveTextContent(
      '["shop","web"]'
    );
  });
});
