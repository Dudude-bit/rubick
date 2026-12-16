/**
 * The feed's one promise: the number the reader picked is a number of events
 * *in the scope they picked*.
 */

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Profiler, useState } from "react";

const listeners = vi.hoisted(
  () => ({}) as Record<string, Array<(event: { payload: unknown }) => void>>
);
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(
    async (event: string, handler: (event: { payload: unknown }) => void) => {
      (listeners[event] ??= []).push(handler);
      return () => {
        listeners[event] = (listeners[event] ?? []).filter(
          (h) => h !== handler
        );
      };
    }
  ),
  emit: vi.fn(async () => {}),
  once: vi.fn(async () => () => {}),
}));

vi.mock("@/hooks/useRealtimeAge", async (original) => {
  const actual = await original<typeof import("@/hooks/useRealtimeAge")>();
  return { ...actual, useRealtimeAge: vi.fn(actual.useRealtimeAge) };
});

vi.mock("@/lib/commands", () => ({
  commands: {
    forgetDiscovery: vi.fn(async () => {}),
    listEvents: vi.fn(async () => []),
    // The page reads through the walk that says where it stopped; the rows
    // are whatever a test hands `listEvents`.
    listLatestEvents: vi.fn(),
    listCrds: vi.fn(async () => []),
    getPod: vi.fn(async () => ({ containers: [] })),
    checkListAccess: vi.fn(async () => []),
    listNamespaces: vi.fn(async () => [{ name: "team-checkout" }]),
    getObjectMetadata: vi.fn(async () => ({
      uid: null,
      labels: {},
      annotations: {},
    })),
    nameHolder: vi.fn(async (): Promise<Holder> => ({ held: "notRead" })),
    subscribeEventWatch: vi.fn(async () => "events-1"),
    resourceWatchSubscribed: vi.fn(async () => undefined),
    unsubscribeResourceWatch: vi.fn(async () => undefined),
  },
}));

import {
  ScreenShareProvider,
  useScreenCaveats,
  useScreenSections,
} from "@/components/share/screen-share";
import { commands } from "@/lib/commands";
import { useRealtimeAge } from "@/hooks/useRealtimeAge";
import { SCOPE_PICKER_OPEN } from "@/lib/read-deadline";
import { startWindowActivity } from "@/lib/window-activity";
import { queryKeys } from "@/lib/query-keys";
import { useClusterStore } from "@/stores/clusterStore";
import { useDisplaySettingsStore } from "@/stores/displaySettingsStore";
import { useLocaleStore } from "@/stores/localeStore";
import type { EventFilters, EventInfo, Holder } from "@/generated/types";
import { renderWithRouter } from "@/test/render";
vi.mock("@/components/share/ShareAction", async (original) =>
  (await import("@/test/shared-scope")).withSharedScope(original as never)
);

import { Events } from "./Events";

const listEvents = vi.mocked(commands.listEvents);
const subscribeEventWatch = vi.mocked(commands.subscribeEventWatch);

/** A cluster that lets this user list events and not watch them. */
const WATCH_REFUSED = Object.assign(
  new Error('events is forbidden: User "alice" cannot watch resource "events"'),
  { code: "PERMISSION_DENIED" }
);

const event = (namespace: string, index: number): EventInfo => ({
  name: `${namespace}-${index}`,
  namespace,
  uid: `${namespace}-${index}`,
  type: "Normal",
  reason: "Started",
  message: "Started container",
  source: null,
  involvedObject: {
    apiVersion: "v1",
    kind: "Pod",
    name: `${namespace}-pod-${index}`,
    namespace,
    uid: null,
  },
  count: 1,
  // Descending inside a namespace, as the backend hands them over, and
  // interleaved across namespaces so the join has to actually sort.
  firstTimestamp: null,
  lastTimestamp: `2026-08-05T10:${String(59 - index).padStart(2, "0")}:00Z`,
});

/**
 * A filter no event can match.
 *
 * Two characters rather than twenty: `userEvent.type` fires a keystroke each,
 * and each keystroke refilters the whole feed — which in the tests below is
 * the five-hundred-event one. The characters are not what is under test; that
 * nothing matches them is.
 */
const NO_MATCH = "zq";

const feed = (namespace: string, count: number) =>
  Array.from({ length: count }, (_, index) => event(namespace, index));

function eventsAt(view: "list" | "stories") {
  return {
    at: `/c/prod/events?view=${view}`,
    route: "/c/$cluster/events",
  };
}

/** What the page's notices tell Share of its read. */
let caveats: (() => string[]) | null = null;
function Caveats() {
  caveats = useScreenCaveats();
  return null;
}

async function mount(view: "list" | "stories" = "list") {
  let bump = () => {};
  // A fresh element every time: React bails out of re-rendering a component
  // whose element it has already seen, so a redraw that reuses one proves
  // nothing about what a render costs.
  function Host() {
    const [, setTick] = useState(0);
    bump = () => setTick((tick) => tick + 1);
    return (
      <ScreenShareProvider>
        <Events />
        <Caveats />
      </ScreenShareProvider>
    );
  }
  const rendered = await renderWithRouter(<Host />, eventsAt(view));
  return {
    ...rendered,
    redraw: () => {
      act(() => bump());
    },
  };
}

const asked = () =>
  listEvents.mock.calls.map(([filters]) => filters as EventFilters);

const walk = { short: false };

beforeEach(() => {
  listEvents.mockReset();
  listEvents.mockResolvedValue([]);
  walk.short = false;
  vi.mocked(commands.listLatestEvents).mockImplementation(async (filters) => ({
    events: await commands.listEvents(filters),
    short: walk.short,
  }));
  // The feed as it was read before the watch, and still is where none runs.
  subscribeEventWatch.mockReset();
  subscribeEventWatch.mockRejectedValue(WATCH_REFUSED);
  vi.mocked(commands.resourceWatchSubscribed).mockClear();
  useDisplaySettingsStore.setState({ eventsView: "stories" });
  useClusterStore.setState((s) => ({
    isConnected: true,
    currentNamespace: "",
    namespaceScope: [],
    connectionAttemptId: s.connectionAttemptId + 1,
  }));
});

type Change = { op: string; resource: EventInfo | null };

function send(changes: Change[], error: string | null = null) {
  act(() => {
    for (const heard of listeners["resource-event"] ?? [])
      heard({ payload: { stream_id: "events-1", changes, error } });
  });
}

/** A watch's first read as the backend sends it: two hundred to a batch. */
function burst(rows: EventInfo[]) {
  const changes: Change[] = [
    { op: "restarted", resource: null },
    ...rows.map((resource) => ({ op: "applied", resource })),
    { op: "synced", resource: null },
  ];
  for (let at = 0; at < changes.length; at += 200)
    send(changes.slice(at, at + 200));
}

const BASE = Date.UTC(2026, 7, 5, 10, 0, 0);
/** `index` seconds before the newest, named so the API's order is not time order. */
const dated = (namespace: string, index: number): EventInfo => ({
  ...event(namespace, index),
  lastTimestamp: new Date(BASE - index * 1000).toISOString(),
});

const rowAt = (index: number) =>
  document.querySelector<HTMLElement>(`tr[data-row-index="${index}"]`);
const drawnRows = () => document.querySelectorAll("tr[data-row-index]").length;

const restoreLayout: Array<() => void> = [];
/** jsdom lays nothing out; a 600px port of 26px rows is enough for the virtualiser to draw a window. */
function layOutRows() {
  const stub = (proto: object, name: string, get: () => unknown) => {
    const original = Object.getOwnPropertyDescriptor(proto, name);
    Object.defineProperty(proto, name, { configurable: true, get });
    restoreLayout.push(() => {
      if (original) Object.defineProperty(proto, name, original);
      else delete (proto as Record<string, unknown>)[name];
    });
  };
  stub(HTMLElement.prototype, "offsetHeight", function (this: HTMLElement) {
    return this.tagName === "TR" ? 26 : 600;
  });
  stub(Element.prototype, "clientHeight", () => 600);
}
afterEach(() => {
  restoreLayout.splice(0).forEach((restore) => restore());
});

describe("a feed a watch keeps", () => {
  const WATCH_KEY = queryKeys.eventsWatch(null, false);
  type Feed = { getQueryData: (key: unknown[]) => unknown };
  const rowsOf = (client: Feed, key: unknown[] = WATCH_KEY) =>
    (client.getQueryData(key) as { rows: EventInfo[] } | undefined)?.rows ?? [];

  beforeEach(() => {
    subscribeEventWatch.mockReset();
    subscribeEventWatch.mockResolvedValue("events-1");
  });

  async function watched(view: "list" | "stories" = "list") {
    const mounted = await mount(view);
    await waitFor(() =>
      expect(commands.resourceWatchSubscribed).toHaveBeenCalledWith("events-1")
    );
    return mounted;
  }

  /**
   * Dana's All events re-read the latest 500 every second, 350 KB each
   * time. Fails if the feed is polled once its watch has its rows (its
   * one-row probe aside), if the newest are not on top of a burst that
   * arrived in the API's order, or if the cut stops saying which 500 these are,
   * or says it in a phrase that can wrap mid-way ("of / the latest 500").
   */
  it("reads the feed from the watch's batches and asks nothing again while it runs", async () => {
    layOutRows();
    await watched();
    expect(subscribeEventWatch).toHaveBeenCalledWith(null);
    const rows = Array.from({ length: 600 }, (_, index) =>
      dated("prod", index)
    ).sort((a, b) => (a.name < b.name ? -1 : 1));
    burst(rows);

    expect(
      await screen.findByText("500 normal events · of the latest 500")
    ).toBeInTheDocument();
    expect(screen.getByText("of the latest 500")).toHaveClass(
      "whitespace-nowrap"
    );
    expect(rowAt(0)?.textContent).toContain("prod-pod-0");
    listEvents.mockClear();
    await new Promise((resolve) => setTimeout(resolve, 1200));
    expect(asked().filter((filters) => filters.limit !== 1)).toEqual([]);
    expect(screen.getByText("live")).toBeInTheDocument();
  }, 30_000);

  /**
   * Under an events list answering 500 the page read "live" for 25 to 60
   * seconds, waiting on the overview's cached probe. Fails if the page's own
   * one-row read is not asked while the watch is live, or if its failure does
   * not take the live mark away with no help from the overview.
   */
  it("says a fresh list fails from its own one-row read, without the overview", async () => {
    await watched();
    burst([dated("prod", 0)]);
    expect(await screen.findByText("live")).toBeInTheDocument();
    await waitFor(() =>
      expect(asked().some((filters) => filters.limit === 1)).toBe(true)
    );

    listEvents.mockRejectedValue(
      Object.assign(new Error("etcdserver: request timed out"), {
        code: "NO_ANSWER",
      })
    );
    expect(
      await screen.findByText(
        /A fresh list of events is failing/,
        {},
        { timeout: 3000 }
      )
    ).toBeInTheDocument();
    expect(
      screen.getByText(/etcdserver: request timed out/)
    ).toBeInTheDocument();
    expect(screen.queryByText("live")).not.toBeInTheDocument();
  });

  /**
   * While every events list failed, "last answer" read 0s ago
   * again at each watch event, as if the failing read had answered. Fails if
   * a watch event resets the age of a read that has not answered since it
   * began to fail.
   */
  it("keeps counting the last answer of the failing read while the watch delivers", async () => {
    await watched();
    burst([dated("prod", 0)]);
    expect(await screen.findByText("live")).toBeInTheDocument();
    await waitFor(() =>
      expect(asked().some((filters) => filters.limit === 1)).toBe(true)
    );
    listEvents.mockRejectedValue(
      Object.assign(new Error("etcdserver: request timed out"), {
        code: "NO_ANSWER",
      })
    );
    await screen.findByText(
      /A fresh list of events is failing/,
      {},
      { timeout: 3000 }
    );
    await new Promise((resolve) => setTimeout(resolve, 1500));
    burst([dated("prod", 1)]);
    expect(
      await screen.findByText(/^last answer [1-9]\d*s ago$/)
    ).toBeInTheDocument();
    expect(screen.queryByText("last answer 0s ago")).toBeNull();
  }, 30_000);

  // As the overview answers it: a failed events list sits with the cut ones
  // in `warningsShort`, never in `unread`.
  const overviewCannotListEvents = (
    client: { setQueryData: (key: unknown[], data: unknown) => void },
    why: "failed" | "capped" = "failed"
  ) =>
    act(() =>
      client.setQueryData(queryKeys.clusterOverview(null, []), {
        warnings: [],
        unread: [],
        warningsShort: [
          why === "failed"
            ? {
                why,
                namespace: null,
                code: "NO_ANSWER",
                message: "500 Internal Server Error",
              }
            : { why, namespace: null },
        ],
      })
    );

  /** Fails if a refused events list the watch outlives is called "read failing" on the pill beside "refused" words. */
  it("says refused on the pill when the overview's events list was refused", async () => {
    const { client } = await watched();
    burst([dated("prod", 0)]);
    expect(await screen.findByText("live")).toBeInTheDocument();
    act(() =>
      client.setQueryData(queryKeys.clusterOverview(null, []), {
        warnings: [],
        unread: [],
        warningsShort: [
          {
            why: "failed",
            namespace: null,
            code: "PERMISSION_DENIED",
            message: "events is forbidden",
          },
        ],
      })
    );
    expect(await screen.findByText("refused")).toBeInTheDocument();
    expect(screen.queryByText("read failing")).toBeNull();
  });

  /** A list cut at the page cap was read, only not to its end: fails if that is drawn as a failing read. */
  it("keeps the live mark when the overview's events were only cut short", async () => {
    const { client } = await watched();
    burst([dated("prod", 0)]);
    expect(await screen.findByText("live")).toBeInTheDocument();
    overviewCannotListEvents(client, "capped");
    expect(screen.queryByText(/A fresh list of events/)).toBeNull();
    expect(screen.getByText("live")).toBeInTheDocument();
  });

  /**
   * Under an events list answering 500 the page wore "live" while the
   * Overview said it could not read them. Fails if the notice goes, drops
   * the cluster's reason, or the chip still says live.
   */
  it("says the rows come from the watch and a fresh list fails when the overview cannot list events", async () => {
    const { client } = await watched();
    burst([dated("prod", 0)]);
    expect(await screen.findByText("live")).toBeInTheDocument();
    expect(
      screen.queryByText(/A fresh list of events/)
    ).not.toBeInTheDocument();

    overviewCannotListEvents(client);
    expect(
      await screen.findByText(/A fresh list of events is failing/)
    ).toBeInTheDocument();
    expect(screen.getByText(/500 Internal Server Error/)).toBeInTheDocument();
    expect(screen.queryByText("live")).not.toBeInTheDocument();
  });

  /**
   * The cap is not a failure: a live feed cut at its limit with a failing
   * overview read shows one notice, and the table's own cap line is left
   * to the header. Fails if the footer cap is drawn beside the notice.
   */
  it("leaves the cut to the header while the notice speaks", async () => {
    layOutRows();
    const { client } = await watched();
    burst(Array.from({ length: 600 }, (_, index) => dated("prod", index)));
    await screen.findByText("500 normal events · of the latest 500");
    overviewCannotListEvents(client);
    await screen.findByText(/A fresh list of events is failing/);
    expect(
      screen.queryByText(/Only the latest 500 were read/)
    ).not.toBeInTheDocument();
  }, 30_000);

  /**
   * On a scope of tens of thousands of events the page drew a skeleton until
   * the watch had listed every one, forty requests for 20 000, where a read
   * of four pages used to paint. Fails if nothing is drawn before the
   * watch's list ends, if that first read is not the limited one, if it is
   * called live, or if it goes on once the watch has its rows.
   */
  it("draws the latest from a limited read while its watch is still listing the scope", async () => {
    listEvents.mockResolvedValue(feed("prod", 3));
    await watched();

    expect(await screen.findByText("3 normal events")).toBeInTheDocument();
    expect(asked().every((filters) => filters.limit === 500)).toBe(true);
    expect(screen.queryByText("live")).toBeNull();

    burst(Array.from({ length: 5 }, (_, index) => dated("prod", index)));
    expect(await screen.findByText("5 normal events")).toBeInTheDocument();
    expect(screen.getByText("live")).toBeInTheDocument();
    listEvents.mockClear();
    await new Promise((resolve) => setTimeout(resolve, 1200));
    expect(asked().filter((filters) => filters.limit !== 1)).toEqual([]);
  });

  /**
   * Dana's idle All events list stalled the window on every batch: all 500
   * rows were in the DOM, and a new one on top moved every one of them.
   * Fails if the feed draws more than a screenful of its rows.
   */
  it("draws only the rows on screen of a feed of five hundred", async () => {
    layOutRows();
    await watched();
    burst(Array.from({ length: 500 }, (_, index) => dated("prod", index)));
    await waitFor(() => expect(rowAt(0)?.textContent).toContain("prod-pod-0"));
    expect(drawnRows()).toBeGreaterThan(0);
    expect(drawnRows()).toBeLessThan(60);
  }, 30_000);

  /**
   * Rows shifted about 25 places between two looks, so a click landed on
   * another event. Fails if a batch moves the rows while the pointer is on
   * the list, or if what arrived meanwhile cannot be reached.
   */
  it("holds its rows while the pointer is on the list and offers what arrived", async () => {
    await watched();
    burst(Array.from({ length: 5 }, (_, index) => dated("prod", index + 1)));
    await waitFor(() => expect(rowAt(0)?.textContent).toContain("prod-pod-1"));

    await userEvent.hover(rowAt(2)!);
    send([{ op: "applied", resource: dated("prod", 0) }]);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(rowAt(0)?.textContent).toContain("prod-pod-1");
    expect(rowAt(2)?.textContent).toContain("prod-pod-3");

    await userEvent.click(
      await screen.findByRole("button", { name: "Show 1 update" })
    );
    expect(rowAt(0)?.textContent).toContain("prod-pod-0");
    expect(
      screen.queryByRole("button", { name: /Show \d+ update/ })
    ).not.toBeInTheDocument();

    send([{ op: "applied", resource: dated("prod", 6) }]);
    await userEvent.unhover(rowAt(2)!);
    await waitFor(() => expect(drawnRows()).toBe(7));
  });

  /**
   * Dana read the rows with the pointer on the view switch, and they moved
   * before it reached the one she aimed at. Fails if the list holds only
   * under the pointer on the rows and not on the rest of the screen.
   */
  it("holds its rows while the pointer is anywhere on the screen, header included", async () => {
    await watched();
    burst(Array.from({ length: 5 }, (_, index) => dated("prod", index + 1)));
    await waitFor(() => expect(rowAt(0)?.textContent).toContain("prod-pod-1"));

    const header = screen.getByRole("button", { name: "All events" });
    await userEvent.hover(header);
    send([{ op: "applied", resource: dated("prod", 0) }]);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(rowAt(0)?.textContent).toContain("prod-pod-1");
    expect(
      screen.getByRole("button", { name: "Show 1 update" })
    ).toBeInTheDocument();

    await userEvent.unhover(header);
    await waitFor(() => expect(rowAt(0)?.textContent).toContain("prod-pod-0"));
  });

  /**
   * Dana found no gesture on an Events row that reached the object's Events
   * tab, and rows that answered neither a click nor a right click. Fails if
   * the row's click, its object link, its double click or its menu forgets
   * the Event.
   */
  it("opens an Event's object on its Events tab from every gesture on the row", async () => {
    const { router } = await watched();
    const about = (kind: string, name: string, index: number): EventInfo => ({
      ...dated("shop", index),
      name: `${name}.17f3`,
      involvedObject: { kind, name, namespace: "shop", uid: null },
    });
    burst([about("Deployment", "cart", 0), about("Service", "web", 1)]);
    await waitFor(() => expect(drawnRows()).toBe(2));
    const search = () => router.state.location.search as Record<string, string>;

    await userEvent.click(within(rowAt(0)!).getByText("Started container"));
    expect(search().peek).toBe("deployments/shop/cart");
    expect(search().peekVia).toBe("events/shop/cart.17f3");

    expect(
      within(rowAt(0)!).getByRole("link", { name: "Deployment cart" })
    ).toHaveAttribute(
      "href",
      "/c/prod/deployments/shop/cart?tab=events&via=events%2Fshop%2Fcart.17f3"
    );
    expect(
      within(rowAt(1)!).getByRole("link", { name: "Service web" })
    ).toHaveAttribute(
      "href",
      "/c/prod/services/shop/web?tab=events&via=events%2Fshop%2Fweb.17f3"
    );

    await userEvent.pointer({ keys: "[MouseRight]", target: rowAt(1)! });
    expect(await screen.findByRole("menu")).toBeInTheDocument();
    await userEvent.keyboard("{Escape}");

    await userEvent.dblClick(within(rowAt(0)!).getByText("Started container"));
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(
        "/c/prod/deployments/shop/cart"
      )
    );
    expect(search().tab).toBe("events");
    expect(search().via).toBe("events/shop/cart.17f3");
  });

  /**
   * Dana right-clicked an Event row and the message's tooltip sat over the
   * menu's title and its Open item. Fails if the row keeps its titles while
   * the menu opened at a pointer that has not moved, or loses them for good.
   */
  it("holds the row's tooltip back while its menu opens under a still pointer", async () => {
    await watched();
    burst([{ ...dated("shop", 0), message: "Synthetic event about cart" }]);
    await waitFor(() => expect(drawnRows()).toBe(1));
    const message = within(rowAt(0)!).getByTitle("Synthetic event about cart");

    fireEvent.contextMenu(message, { clientX: 900, clientY: 194 });
    expect(await screen.findByRole("menu")).toBeInTheDocument();
    expect(message).not.toHaveAttribute("title");

    fireEvent.pointerMove(document, { clientX: 910, clientY: 240 });
    expect(message).toHaveAttribute("title", "Synthetic event about cart");
  });

  /** The row truncates and its tooltip is the whole message: fails if the tooltip carries the token the row does not draw. */
  it("holds a message's tooltip without the credentials in an address", async () => {
    await watched();
    const said =
      "failed to clone 'https://git.example.com/acme/infra.git?access_token=s3cr3t-value': 401";
    burst([{ ...dated("shop", 0), message: said }]);
    await waitFor(() => expect(drawnRows()).toBe(1));
    expect(within(rowAt(0)!).queryByTitle(/s3cr3t-value/)).toBeNull();
    expect(
      within(rowAt(0)!).getByTitle(/infra\.git\?access_token=…': 401/)
    ).toBeInTheDocument();
  });

  /**
   * Dana clicked the link "Deployment/cart" on an Event row and got the peek,
   * though the link is the way to the page. Fails if a plain click on the
   * object link opens anything but the object's Events tab with the Event.
   */
  it("opens the page from a plain click on the row's object link", async () => {
    const { router } = await watched();
    burst([
      {
        ...dated("shop", 0),
        name: "cart.17f3",
        involvedObject: {
          kind: "Deployment",
          name: "cart",
          namespace: "shop",
          uid: null,
        },
      },
    ]);
    await waitFor(() => expect(drawnRows()).toBe(1));
    await userEvent.click(
      within(rowAt(0)!).getByRole("link", { name: "Deployment cart" })
    );
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(
        "/c/prod/deployments/shop/cart"
      )
    );
    expect(router.state.location.search).toEqual({
      tab: "events",
      via: "events/shop/cart.17f3",
    });
  });

  /**
   * Dana's Object column read "Pod/init-demo" on one row and a glyph with
   * "checkout…xl4m8" on the next. Fails if a name short enough to leave room
   * draws the kind as a word where the others draw only the glyph.
   */
  it("draws every object as its kind glyph and its name, short or cut", async () => {
    await watched();
    burst([
      {
        ...dated("shop", 0),
        involvedObject: {
          kind: "Pod",
          name: "init-demo",
          namespace: "shop",
          uid: null,
        },
      },
    ]);
    await waitFor(() => expect(drawnRows()).toBe(1));
    const link = within(rowAt(0)!).getByRole("link", { name: "Pod init-demo" });
    expect(within(link).getByTestId("resource-ref-icon")).toBeInTheDocument();
    expect(within(link).queryByTestId("resource-ref-label")).toBeNull();
  });

  /**
   * Sam's Event about the HPA cart ended on the Deployment cart, with none of
   * the HPA's events. Fails if the row's link lets an attached kind go on to
   * its parent.
   */
  it("opens an Event about an HPA on the HPA's own Events tab", async () => {
    await watched();
    burst([
      {
        ...dated("shop", 0),
        name: "cart.18dc",
        involvedObject: {
          kind: "HorizontalPodAutoscaler",
          name: "cart",
          namespace: "shop",
          uid: null,
        },
      },
    ]);
    await waitFor(() => expect(drawnRows()).toBe(1));
    expect(
      within(rowAt(0)!).getByRole("link", {
        name: "HorizontalPodAutoscaler cart",
      })
    ).toHaveAttribute(
      "href",
      "/c/prod/horizontalpodautoscalers/shop/cart?tab=events&via=events%2Fshop%2Fcart.18dc&view=own"
    );
  });

  describe("two deleted objects of one name", () => {
    const hpa = (
      uid: string,
      index: number,
      minutesAgo: number
    ): EventInfo => ({
      ...event("lena-sandbox", index),
      name: `hello-web.${uid}.${index}`,
      uid: `${uid}-${index}`,
      type: "Warning",
      reason: "FailedGetResourceMetric",
      message: "failed to get cpu utilization",
      involvedObject: {
        apiVersion: "autoscaling/v2",
        kind: "HorizontalPodAutoscaler",
        name: "hello-web",
        namespace: "lena-sandbox",
        uid,
      },
      firstTimestamp: new Date(
        Date.now() - (minutesAgo + 2) * 60_000
      ).toISOString(),
      lastTimestamp: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
    });
    const LENA = [hpa("caeffa0e", 0, 11), hpa("f0644886", 1, 10)];

    beforeEach(() => {
      vi.mocked(commands.getObjectMetadata).mockRejectedValue({
        code: "NOT_FOUND",
        message: 'horizontalpodautoscalers.autoscaling "hello-web" not found',
      });
    });
    afterEach(() => {
      vi.mocked(commands.getObjectMetadata).mockResolvedValue({
        deleting: false,
        uid: null,
        labels: {},
        annotations: {},
      });
    });

    /**
     * Lena deleted both HPAs named hello-web: the first one's story chip said
     * another HPA held the name, while the second's said nothing did. Fails
     * if a story about an object of a name nothing holds calls it an earlier
     * object, or any of them is not called deleted.
     */
    it("calls both stories deleted, neither an earlier object", async () => {
      await watched("stories");
      burst(LENA);
      await waitFor(() =>
        expect(document.querySelectorAll("[data-past='gone']")).toHaveLength(2)
      );
      expect(document.querySelector("[data-past='earlier']")).toBeNull();
    });

    /**
     * In All events Lena's second HPA's rows carried no chip while its story
     * said deleted. Fails if a row about an object of a name nothing holds
     * draws no deleted mark, or draws the earlier-object one.
     */
    it("marks every row of both deleted in the list", async () => {
      layOutRows();
      await watched("list");
      burst(LENA);
      await waitFor(() =>
        expect(document.querySelectorAll("[data-past='gone']")).toHaveLength(2)
      );
      expect(document.querySelector("[data-past='earlier']")).toBeNull();
    });
  });

  /**
   * An OpenKruise Advanced StatefulSet shares its Kind with the built-in
   * one, and read at `apps/v1` it is never found. Fails if its rows are
   * marked deleted while the workload is alive, or if telling the two apart
   * stops a deleted built-in StatefulSet being marked.
   */
  it("marks a deleted StatefulSet and not a custom kind of its name", async () => {
    layOutRows();
    vi.mocked(commands.getObjectMetadata).mockRejectedValue({
      code: "NOT_FOUND",
      message: 'statefulsets.apps "web" not found',
    });
    try {
      const { client } = await watched("list");
      // The built-in namesake's page was open: its read is not this object's.
      client.setQueryData(queryKeys.detail("StatefulSet", "shop", "web"), {
        uid: "the-apps-one",
      });
      const warned = (apiVersion: string, index: number): EventInfo => ({
        ...event("shop", index),
        type: "Warning",
        reason: "FailedCreate",
        involvedObject: {
          apiVersion,
          kind: "StatefulSet",
          name: index === 0 ? "web" : "db",
          namespace: "shop",
          uid: `uid-${index}`,
        },
      });
      burst([warned("apps.kruise.io/v1beta1", 0), warned("apps/v1", 1)]);
      await waitFor(() =>
        expect(rowAt(1)?.querySelector("[data-past='gone']")).not.toBeNull()
      );
      expect(rowAt(0)).toHaveTextContent("web");
      expect(rowAt(0)?.querySelector("[data-past]")).toBeNull();
    } finally {
      vi.mocked(commands.getObjectMetadata).mockResolvedValue({
        deleting: false,
        uid: null,
        labels: {},
        annotations: {},
      });
    }
  });

  /**
   * The Overview called a deleted Knative Service deleted, read through
   * discovery, while its rows and its story here linked to it as an object
   * still there. Fails if a custom kind's rows are not marked where the
   * cluster says nobody holds the name or another object does, or are marked
   * where the object is the one there or the read could not say.
   */
  it("marks a custom kind's rows as the cluster says who holds its name", async () => {
    layOutRows();
    const held: Record<string, Holder> = {
      gone: { held: "nobody" },
      remade: { held: "by", uid: "another" },
      live: { held: "by", uid: "uid-live" },
      blind: { held: "notRead" },
    };
    vi.mocked(commands.nameHolder).mockImplementation(
      async (_group, _kind, name) => held[name]
    );
    try {
      await watched("list");
      const names = Object.keys(held);
      burst(
        names.map((name, index): EventInfo => ({
          ...event("shop", index),
          name: `${name}.17f3`,
          type: "Warning",
          reason: "RevisionFailed",
          involvedObject: {
            apiVersion: "serving.knative.dev/v1",
            kind: "Service",
            name,
            namespace: "shop",
            uid: `uid-${name}`,
          },
        }))
      );
      const markOf = (name: string) =>
        rowAt(names.indexOf(name))
          ?.querySelector("[data-past]")
          ?.getAttribute("data-past") ?? null;
      await waitFor(() => expect(markOf("gone")).toBe("gone"));
      expect(names.map(markOf)).toEqual(["gone", "earlier", null, null]);
      expect(vi.mocked(commands.nameHolder)).toHaveBeenCalledWith(
        "serving.knative.dev",
        "Service",
        "gone",
        "shop"
      );
    } finally {
      vi.mocked(commands.nameHolder).mockResolvedValue({ held: "notRead" });
    }
  });

  /**
   * etcd on a kind control plane, open in its own page: its events carry the
   * hash in its mirror annotation. Fails if the pod the page read is held by
   * its mirror's uid, which marks every row of its own an earlier object's.
   */
  it("reads a static pod's rows as about the pod its page holds", async () => {
    layOutRows();
    const { client } = await watched("list");
    client.setQueryData(queryKeys.detail("Pod", "kube-system", "etcd-cp"), {
      uid: "9f0c2a11",
      annotations: { "kubernetes.io/config.mirror": "5f3c0d7e" },
    });
    const about = (uid: string, index: number): EventInfo => ({
      ...event("kube-system", index),
      involvedObject: {
        apiVersion: "v1",
        kind: "Pod",
        name: "etcd-cp",
        namespace: "kube-system",
        uid,
      },
    });
    burst([about("5f3c0d7e", 0), about("0ld0ld0l", 1)]);
    await waitFor(() =>
      expect(document.querySelectorAll("[data-past='earlier']")).toHaveLength(1)
    );
    expect(rowAt(0)?.querySelector("[data-past]")).toBeNull();
    expect(rowAt(1)?.querySelector("[data-past='earlier']")).not.toBeNull();
  });

  /** Dana's story title opened a peek that knew nothing of the Event. Fails if the card's link drops it. */
  it("links a story's object to its Events tab, noting the latest Event about it", async () => {
    await watched("stories");
    const now = Date.now();
    burst([
      {
        ...event("shop", 0),
        name: "cart.17f3",
        type: "Warning",
        reason: "ProgressDeadlineExceeded",
        involvedObject: {
          kind: "Deployment",
          name: "cart",
          namespace: "shop",
          uid: null,
        },
        lastTimestamp: new Date(now - 60_000).toISOString(),
      },
    ]);
    const card = await screen.findByRole("article", {
      name: "Deployment cart",
    });
    expect(
      within(card).getByRole("link", { name: "Deployment cart" })
    ).toHaveAttribute(
      "href",
      "/c/prod/deployments/shop/cart?tab=events&via=events%2Fshop%2Fcart.17f3"
    );
  });

  /**
   * Dana clicked a story's body, message and timeline and nothing opened,
   * while a list row opens its object's peek. Fails if a click on the card
   * outside its link and buttons opens no peek, or a peek without the Event.
   */
  it("opens a story's object in the peek from a click anywhere on its card", async () => {
    const { router } = await watched("stories");
    burst([
      {
        ...event("shop", 0),
        name: "cart.17f3",
        type: "Warning",
        reason: "ProgressDeadlineExceeded",
        message: "cart has timed out progressing",
        involvedObject: {
          kind: "Deployment",
          name: "cart",
          namespace: "shop",
          uid: null,
        },
        lastTimestamp: new Date(Date.now() - 60_000).toISOString(),
      },
    ]);
    const card = await screen.findByRole("article", {
      name: "Deployment cart",
    });
    await userEvent.click(within(card).getAllByText(/timed out/)[0]);
    const search = router.state.location.search as Record<string, string>;
    expect(search.peek).toBe("deployments/shop/cart");
    expect(search.peekVia).toBe("events/shop/cart.17f3");
    expect(router.state.location.pathname).toBe("/c/prod/events");
  });

  /**
   * Live stories re-sorted every few seconds, so a click landed on another
   * card. Fails if the cards move while the pointer is on them, or stay out
   * of order once it leaves.
   */
  it("holds the stories' order while the pointer is on them", async () => {
    await watched("stories");
    const about = (name: string, ago: number): EventInfo => ({
      ...event("shop", 0),
      name: `${name}.17f3`,
      uid: name,
      involvedObject: {
        kind: "Deployment",
        name,
        namespace: "shop",
        uid: null,
      },
      lastTimestamp: new Date(Date.now() - ago).toISOString(),
    });
    burst([about("alpha", 60_000), about("beta", 120_000)]);
    const order = () =>
      screen
        .getAllByRole("article")
        .map((card) => card.getAttribute("aria-label"));
    await waitFor(() =>
      expect(order()).toEqual(["Deployment alpha", "Deployment beta"])
    );

    await userEvent.hover(screen.getAllByRole("article")[1]);
    send([{ op: "applied", resource: about("beta", 1_000) }]);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(order()).toEqual(["Deployment alpha", "Deployment beta"]);

    await userEvent.unhover(screen.getAllByRole("article")[1]);
    await waitFor(() =>
      expect(order()).toEqual(["Deployment beta", "Deployment alpha"])
    );
  });

  /** The story's title is the same link as the list's; fails if one opens the page and the other a peek. */
  it("opens the page from a plain click on a story's object link", async () => {
    const { router } = await watched("stories");
    burst([
      {
        ...event("shop", 0),
        name: "cart.17f3",
        type: "Warning",
        reason: "ProgressDeadlineExceeded",
        involvedObject: {
          kind: "Deployment",
          name: "cart",
          namespace: "shop",
          uid: null,
        },
        lastTimestamp: new Date(Date.now() - 60_000).toISOString(),
      },
    ]);
    const card = await screen.findByRole("article", {
      name: "Deployment cart",
    });
    await userEvent.click(
      within(card).getByRole("link", { name: "Deployment cart" })
    );
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(
        "/c/prod/deployments/shop/cart"
      )
    );
    expect(router.state.location.search).toMatchObject({
      tab: "events",
      via: "events/shop/cart.17f3",
    });
  });

  describe("about a custom kind named like a built-in", () => {
    const knative = (index: number): EventInfo => ({
      ...dated("shop", index),
      name: "web.17f3",
      type: "Warning",
      reason: "RevisionFailed",
      message: "Revision web-00002 failed to become ready",
      involvedObject: {
        apiVersion: "serving.knative.dev/v1",
        kind: "Service",
        name: "web",
        namespace: "shop",
        uid: null,
      },
    });
    const volcano = (index: number): EventInfo => ({
      ...dated("shop", index),
      name: "train.18aa",
      message: "PodGroup train is pending",
      involvedObject: {
        apiVersion: "batch.volcano.sh/v1alpha1",
        kind: "Job",
        name: "train",
        namespace: "shop",
        uid: null,
      },
    });

    beforeEach(() => {
      vi.mocked(commands.listCrds).mockResolvedValue([
        {
          group: "serving.knative.dev",
          crds: [
            {
              uid: "service-crd",
              name: "services.serving.knative.dev",
              group: "serving.knative.dev",
              kind: "Service",
              plural: "services",
              scope: "Namespaced",
              version: "v1",
              shortNames: [],
              categories: [],
              createdAt: null,
            },
          ],
        },
      ]);
    });
    afterEach(() => {
      vi.mocked(commands.listCrds).mockResolvedValue([]);
    });

    /**
     * A row about a Knative Service linked to, and peeked, the core Service
     * of its name. Fails if its link or its click opens anything but its own
     * CRD's address, or if a namesake no CRD here defines (a Volcano Job on a
     * cluster without Volcano's CRDs read) opens the built-in Job.
     */
    it("opens it at its own address from the row's link and from a click on the row", async () => {
      const { router } = await watched();
      burst([knative(0), volcano(1)]);
      await waitFor(() => expect(drawnRows()).toBe(2));
      const search = () =>
        router.state.location.search as Record<string, string>;

      await waitFor(() =>
        expect(
          within(rowAt(0)!).getByRole("link", { name: "Service web" })
        ).toHaveAttribute(
          "href",
          "/c/prod/services.serving.knative.dev/shop/web"
        )
      );
      expect(within(rowAt(1)!).queryByRole("link")).toBeNull();
      expect(rowAt(1)).toHaveTextContent("train");

      await userEvent.click(within(rowAt(0)!).getByText(/failed to become/));
      expect(search().peek).toBe(
        "services.serving.knative.dev/Service/shop/web"
      );

      // No object to open: the row goes to the Event itself, as a past one's does.
      await userEvent.click(within(rowAt(1)!).getByText(/is pending/));
      await waitFor(() =>
        expect(router.state.location.pathname).toBe(
          "/c/prod/events/shop/train.18aa"
        )
      );
      expect(search().peek).not.toBe("jobs/shop/train");
    });

    /**
     * The story card of a Knative Service opened the core Service. Fails if
     * the card's title or a click on its body opens the built-in of its name.
     */
    it("opens it at its own address from its story card", async () => {
      const { router } = await watched("stories");
      const now = Date.now();
      burst([
        { ...knative(0), lastTimestamp: new Date(now - 60_000).toISOString() },
      ]);
      const card = await screen.findByRole("article", { name: "Service web" });
      await waitFor(() =>
        expect(
          within(card).getByRole("link", { name: "Service web" })
        ).toHaveAttribute(
          "href",
          "/c/prod/services.serving.knative.dev/shop/web"
        )
      );
      await userEvent.click(within(card).getAllByText(/failed to become/)[0]);
      expect(
        (router.state.location.search as Record<string, string>).peek
      ).toBe("services.serving.knative.dev/Service/shop/web");
    });
  });

  /** Dana could not sort the feed by Age as every list sorts. Fails if the header stops sorting. */
  it("sorts the list by Age, oldest first on the second click", async () => {
    await watched();
    burst([dated("prod", 0), dated("prod", 2), dated("prod", 1)]);
    await waitFor(() => expect(rowAt(0)?.textContent).toContain("prod-pod-0"));

    const age = screen.getByRole("button", {
      name: "Age: Sort by this column",
    });
    await userEvent.click(age);
    expect(rowAt(0)?.textContent).toContain("prod-pod-0");
    await userEvent.click(age);
    expect(rowAt(0)?.textContent).toContain("prod-pod-2");
  });

  /**
   * One event changing is one row's work: no row it did not touch is a new
   * object, nothing is sorted again, and the one that happened again stands
   * on top. Fails if a batch rebuilds the feed, or if an event that happened
   * again stays where it was.
   */
  it("puts an event that happened again on top and leaves every other row as it was", async () => {
    const { client } = await watched();
    burst(Array.from({ length: 50 }, (_, index) => dated("prod", index)));
    await waitFor(() =>
      expect(document.body.textContent).toContain("prod-pod-49")
    );
    const before = rowsOf(client);
    const again = {
      ...before[40],
      count: 2,
      lastTimestamp: new Date(BASE + 5000).toISOString(),
    };

    const sort = vi.spyOn(Array.prototype, "sort");
    send([{ op: "applied", resource: again }]);
    expect(sort).not.toHaveBeenCalled();
    sort.mockRestore();

    const after = rowsOf(client);
    expect(after[0]).toBe(again);
    expect(after.filter((row) => !before.includes(row))).toEqual([again]);
    await waitFor(() => {
      const text = document.body.textContent ?? "";
      expect(text.indexOf("prod-pod-40")).toBeLessThan(
        text.indexOf("prod-pod-0")
      );
    });
  });

  /**
   * Stories fold the whole feed: redrawn on every batch, a busy cluster
   * redraws every card twenty times a second where the poll redrew them
   * once. Fails if the stories follow each batch, or stop following. On the
   * test's own clock, so a loaded machine cannot stretch the batches apart.
   */
  it("redraws the stories at most once a second however often the watch changes", async () => {
    vi.mocked(commands.getObjectMetadata).mockClear();
    // Ages held still while the page loads, so only the watch moves a card.
    const start = Date.UTC(2026, 9, 12, 12, 0, 0);
    vi.useFakeTimers({ now: start, toFake: ["Date"] });
    try {
      const redrawn = new Set<number>();
      await renderWithRouter(
        <Profiler id="events" onRender={() => redrawn.add(Date.now())}>
          <Events />
        </Profiler>,
        eventsAt("stories")
      );
      await waitFor(() =>
        expect(commands.resourceWatchSubscribed).toHaveBeenCalled()
      );
      const failing = (index: number): EventInfo => ({
        ...event("prod", index),
        type: "Warning",
        reason: "BackOff",
        message: "Back-off restarting failed container app",
        involvedObject: {
          apiVersion: "v1",
          kind: "Pod",
          name: `worker-${index}`,
          namespace: "prod",
          uid: null,
        },
        lastTimestamp: new Date(start - 60_000 + index * 1000).toISOString(),
      });
      burst([failing(0)]);
      await screen.findByRole("article", { name: /worker-0/ });
      // Who holds the story's name lands once, before the batches start.
      await waitFor(() =>
        expect(commands.getObjectMetadata).toHaveBeenCalled()
      );
      await act(() => new Promise((resolve) => setTimeout(resolve, 20)));

      vi.useRealTimers();
      vi.useFakeTimers({
        now: start,
        toFake: ["Date", "setTimeout", "clearTimeout"],
      });
      redrawn.clear();
      for (let index = 1; index <= 12; index++) {
        send([{ op: "applied", resource: failing(index) }]);
        await act(() => vi.advanceTimersByTimeAsync(50));
      }
      expect(redrawn.size).toBeLessThanOrEqual(1);
      expect(screen.queryByRole("article", { name: /worker-12/ })).toBeNull();

      await act(() => vi.advanceTimersByTimeAsync(1000));
      expect(
        screen.getByRole("article", { name: /worker-12/ })
      ).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  /**
   * Every card drawn again for one new event held the window for a tenth of
   * a second on 99 stories. Fails if a card whose events did not change is
   * drawn again when the stories follow the watch.
   */
  it("draws again only the story a new event joined", async () => {
    // Held still, so no card's age or strip moves on its own during the wait.
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      await renderWithRouter(<Events />, eventsAt("stories"));
      await waitFor(() =>
        expect(commands.resourceWatchSubscribed).toHaveBeenCalled()
      );
      const now = Date.now();
      const about = (pod: string, index: number): EventInfo => ({
        ...event("prod", index),
        uid: `${pod}-${index}`,
        type: "Warning",
        reason: "BackOff",
        involvedObject: {
          kind: "Pod",
          name: pod,
          namespace: "prod",
          uid: null,
        },
        lastTimestamp: new Date(now - 120_000 + index * 1000).toISOString(),
      });
      const pods = ["alpha", "bravo", "charlie", "delta", "echo"];
      burst(pods.map((pod, index) => about(pod, index)));
      await screen.findByRole("article", { name: /echo/ });
      const drawn = vi.mocked(useRealtimeAge);
      drawn.mockClear();

      const joined = about("bravo", 9);
      send([{ op: "applied", resource: joined }]);
      await waitFor(() => expect(drawn).toHaveBeenCalled(), {
        timeout: 2000,
      });
      expect(drawn.mock.calls).toEqual([[joined.lastTimestamp]]);
    } finally {
      vi.useRealTimers();
    }
  });

  const warning = (index: number): EventInfo => ({
    ...dated("kube-system", index),
    type: "Warning",
    reason: "BackOff",
  });

  /**
   * To show its latest 500 the page kept every event of the scope: tens of
   * thousands of rows in the window's heap on a busy cluster, each batch
   * working through all of them. Fails if the feed holds more of a type than
   * its largest limit, if it stops saying its rows are the latest, or if it
   * counts what the type filter hides out of rows it did not keep.
   */
  it("keeps the latest 2 000 of each type of a scope that has more", async () => {
    layOutRows();
    const { client } = await watched();
    burst([
      ...Array.from({ length: 2600 }, (_, index) => dated("prod", index)),
      ...Array.from({ length: 5 }, (_, index) => warning(index)),
    ]);

    expect(
      await screen.findByText(
        "5 warning events · 495 normal events · of the latest 500"
      )
    ).toBeInTheDocument();
    const held = rowsOf(client);
    expect(held.filter((row) => row.type === "Normal")).toHaveLength(2000);
    expect(held.filter((row) => row.type === "Warning")).toHaveLength(5);
    expect(held.at(-1)?.name).toBe("prod-1999");

    await userEvent.click(screen.getByRole("button", { name: "Warnings" }));
    expect(
      await screen.findByText(
        "5 warning events · the type filter leaves the rest out"
      )
    ).toBeInTheDocument();
  }, 30_000);

  /** Fails if choosing Warnings asks the cluster again rather than cutting what the watch holds. */
  it("narrows to warnings without asking the cluster again", async () => {
    await watched();
    burst([
      { ...dated("prod", 0), type: "Warning", reason: "BackOff" },
      dated("prod", 1),
      dated("prod", 2),
    ]);
    await screen.findByText("1 warning event · 2 normal events");

    listEvents.mockClear();
    await userEvent.click(screen.getByRole("button", { name: "Warnings" }));
    expect(
      await screen.findByText(
        "1 warning event · 2 other events hidden by the type filter"
      )
    ).toBeInTheDocument();
    expect(subscribeEventWatch).toHaveBeenCalledTimes(1);
    expect(listEvents).not.toHaveBeenCalled();
  });

  /**
   * Lena's net, Warnings chosen: "No events in net yet" over 80 normal
   * events the filter was hiding. Fails if a feed the type filter emptied
   * says the scope is quiet, or stops saying how many it hides.
   */
  it("says the type filter emptied the list, and how many it hides, not that the scope is quiet", async () => {
    await watched();
    burst([dated("prod", 0), dated("prod", 1), dated("prod", 2)]);
    await screen.findByText("3 normal events");

    await userEvent.click(screen.getByRole("button", { name: "Warnings" }));

    expect(
      await screen.findByText(
        /^No warnings in .*; the type filter hides 3 other events\.$/
      )
    ).toBeInTheDocument();
    expect(screen.queryByText(/No events in .* yet/)).toBeNull();
  });

  /**
   * Lena's net, Warnings chosen: the header said "none" while the sidebar
   * counted 96 events. Fails if the header stops saying how many of the
   * chosen type it shows, or how many the filter hides.
   */
  it("heads a feed the type filter emptied with what it shows and what the filter hides", async () => {
    await watched();
    burst([dated("prod", 0), dated("prod", 1), dated("prod", 2)]);
    await screen.findByText("3 normal events");

    await userEvent.click(screen.getByRole("button", { name: "Warnings" }));

    expect(
      await screen.findByText(
        "0 warning events · 3 other events hidden by the type filter"
      )
    ).toBeInTheDocument();
    expect(screen.queryByText("none")).toBeNull();
  });

  /**
   * Lena's toolbar dropped a row under Warnings: the longer header pushed the
   * controls onto a line of their own. Fails if the header's count claims
   * room of its own instead of truncating beside the controls.
   */
  it("keeps the toolbar on the header's row when the type filter lengthens the count", async () => {
    await watched();
    burst([dated("prod", 0), dated("prod", 1), dated("prod", 2)]);
    await screen.findByText("3 normal events");

    await userEvent.click(screen.getByRole("button", { name: "Warnings" }));

    const summary = await screen.findByTitle(
      "0 warning events · 3 other events hidden by the type filter"
    );
    expect(summary).toHaveClass("truncate");
    expect(screen.getByTestId("section-count")).toHaveClass("flex-[1_1_0]");
  });

  /** Fails if the stories of a feed the type filter emptied say nothing happened in the window. */
  it("says the type filter emptied the stories, not that nothing happened", async () => {
    await watched("stories");
    const recent = (index: number) => ({
      ...dated("prod", index),
      lastTimestamp: new Date(Date.now() - (index + 1) * 1000).toISOString(),
    });
    burst([recent(0), recent(1)]);
    await screen.findByText(/2 normal events/);

    await userEvent.click(screen.getByRole("button", { name: "Warnings" }));

    expect(
      await screen.findByText(
        /^No warnings in .* in the last 1 hour; the type filter leaves every other event out\.$/
      )
    ).toBeInTheDocument();
    expect(screen.queryByText(/Nothing happened in/)).toBeNull();
  });

  /** Fails if a scope with no event of any type is blamed on the filter. */
  it("says a scope with no event at all is quiet, filter or not", async () => {
    await watched();
    burst([]);
    await userEvent.click(screen.getByRole("button", { name: "Warnings" }));

    expect(
      await screen.findByText(/^No events in .* yet\.$/)
    ).toBeInTheDocument();
  });

  /**
   * Several namespaces are one stream, watched a namespace each by the
   * backend. Fails if the scope is narrowed to one or read cluster-wide.
   */
  it("watches the namespaces the reader chose as one stream", async () => {
    useClusterStore.setState({ namespaceScope: ["prod", "staging"] });
    await watched();
    expect(subscribeEventWatch).toHaveBeenCalledWith(["prod", "staging"]);
    // The file names the same namespaces: the header took the single
    // legacy namespace, which several leave empty.
    expect(screen.getByTestId("shared-scope")).toHaveTextContent(
      '["prod","staging"]'
    );
    burst([dated("prod", 1), dated("staging", 0)]);
    await waitFor(() =>
      expect(document.body.textContent).toContain("staging-pod-0")
    );
    expect(document.body.textContent).toContain("prod-pod-1");
    await waitFor(() =>
      expect(
        new Set(
          asked()
            .filter((filters) => filters.limit === 1)
            .map((filters) => filters.namespace)
        )
      ).toEqual(new Set(["prod", "staging"]))
    );
    listEvents.mockClear();
    await new Promise((resolve) => setTimeout(resolve, 1200));
    expect(asked().filter((filters) => filters.limit !== 1)).toEqual([]);
  });

  /**
   * The watch broke and the cluster then stopped answering: the events it
   * had stay, said to be from the last moment the cluster answered. Fails if
   * they are dropped for the error, or drawn under "live".
   */
  it("keeps the watch's events, marked old, when the watch fails and the poll that replaces it fails too", async () => {
    await watched();
    burst([dated("prod", 0), dated("prod", 1)]);
    await waitFor(() =>
      expect(document.body.textContent).toContain("prod-pod-1")
    );
    listEvents.mockRejectedValue(new Error("502 Bad Gateway"));

    send([{ op: "failed", resource: null }], "connection reset by peer");

    // The read that drew the page ahead of the watch is still fresh, so the
    // poll that replaces the watch comes on its own beat.
    expect(
      await screen.findByText(/Could not read events\./, undefined, {
        timeout: 3000,
      })
    ).toBeInTheDocument();
    expect(listEvents).toHaveBeenCalled();
    expect(document.body.textContent).toContain("prod-pod-1");
    expect(screen.getByText("read failing")).toBeInTheDocument();
    expect(screen.queryByText("live")).not.toBeInTheDocument();
    // The file's Events section says the read failed and holds no rows, so
    // the notice has nothing in the file to call old.
    expect(caveats!()).toEqual([]);
  });

  /**
   * On Dana's failing cluster each retry flipped the header to "polling" and
   * hid the banner over the same old rows for as long as the attempt took.
   * Fails if a retry of a poll that never answered clears the failure
   * before a read does.
   */
  it("keeps saying the read is failing while a retry is out, until a read answers", async () => {
    await watched();
    burst([dated("prod", 0), dated("prod", 1)]);
    await waitFor(() =>
      expect(document.body.textContent).toContain("prod-pod-1")
    );
    listEvents.mockRejectedValue(new Error("502 Bad Gateway"));
    send([{ op: "failed", resource: null }], "connection reset by peer");
    await screen.findByText(/Could not read events\./, undefined, {
      timeout: 3000,
    });

    let answer: (rows: EventInfo[]) => void = () => {};
    listEvents.mockImplementation(
      () => new Promise((resolve) => (answer = resolve))
    );
    const before = listEvents.mock.calls.length;
    await userEvent.click(
      screen.getByRole("button", { name: "Try the read again" })
    );
    await waitFor(() =>
      expect(listEvents.mock.calls.length).toBeGreaterThan(before)
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.getByText("read failing")).toBeInTheDocument();
    expect(screen.getByText(/Could not read events\./)).toBeInTheDocument();

    await act(async () => answer([dated("prod", 0)]));
    await waitFor(() =>
      expect(screen.queryByText("read failing")).not.toBeInTheDocument()
    );
  });

  /**
   * Marco's token may list events in team-checkout only. The watch is
   * refused across the cluster, and the page then says what the list said
   * before the watch existed. Fails if a refused watch reads as no events.
   */
  it("says a refused watch's feed was refused, not that the scope is quiet", async () => {
    listEvents.mockRejectedValue(
      Object.assign(
        new Error(
          'events is forbidden: User "marco" cannot list resource "events" at the cluster scope'
        ),
        { code: "PERMISSION_DENIED" }
      )
    );
    await watched("stories");
    send(
      [{ op: "failed", resource: null }],
      'events is forbidden: User "marco" cannot watch resource "events" at the cluster scope'
    );

    expect(
      await screen.findByText(/across the whole cluster was refused/)
    ).toBeInTheDocument();
    expect(screen.queryByText(/Nothing happened in/)).not.toBeInTheDocument();
  });
});

describe("a feed whose first read fails", () => {
  /**
   * Dana opened Events after the cluster began answering 502 and got a bare
   * red sentence, while the Deployments list said "read failing" and offered
   * the read again. Fails if the feed says less than the lists do.
   */
  it("says the read is failing and offers it again", async () => {
    listEvents.mockRejectedValue(new Error("502 Bad Gateway"));
    await mount();
    expect(
      await screen.findByText("Could not read the events in any namespace:")
    ).toBeInTheDocument();
    expect(screen.getByText("read failing")).toBeInTheDocument();

    listEvents.mockResolvedValue(feed("prod", 1));
    await userEvent.click(
      screen.getByRole("button", { name: "Try the read again" })
    );
    await waitFor(() =>
      expect(document.body.textContent).toContain("prod-pod-0")
    );
    expect(screen.queryByText("read failing")).not.toBeInTheDocument();
  });
});

describe("a feed whose re-read fails", () => {
  /**
   * During the 502 outage one list kept its rows under "polling" and another
   * dropped them for the error. The feed follows the lists' rule: the events
   * it had stay, said to be from the last read that answered. Fails if they
   * are dropped for the error, or kept with the header still claiming a poll.
   */
  it("keeps the events it had, marked as from the last read that answered", async () => {
    listEvents.mockResolvedValue(feed("prod", 3));
    const { client } = await mount();
    await waitFor(() =>
      expect(document.body.textContent).toContain("prod-pod-0")
    );

    listEvents.mockRejectedValue(new Error("502 Bad Gateway"));
    await act(() => client.refetchQueries());

    expect(
      await screen.findByText(/Could not read events\./)
    ).toBeInTheDocument();
    expect(document.body.textContent).toContain("prod-pod-0");
    expect(screen.getByText("read failing")).toBeInTheDocument();
    expect(screen.queryByText("polling")).not.toBeInTheDocument();
  });
});

describe("a feed whose re-read is refused", () => {
  /**
   * After a revoke the lists kept the old rows under a warning and "read
   * failing" though the cluster had refused. Refused now is the refused
   * page. Fails if the old events stay, or the header calls it failing.
   */
  it("draws the refusal instead of the events an earlier read showed", async () => {
    listEvents.mockResolvedValue(feed("prod", 3));
    const { client } = await mount();
    await waitFor(() =>
      expect(document.body.textContent).toContain("prod-pod-0")
    );

    listEvents.mockRejectedValue(
      Object.assign(
        new Error(
          'events is forbidden: User "marco" cannot list resource "events" at the cluster scope'
        ),
        { code: "PERMISSION_DENIED" }
      )
    );
    await act(() => client.refetchQueries());

    expect(
      await screen.findByText(/across the whole cluster was refused/)
    ).toBeInTheDocument();
    expect(document.body.textContent).not.toContain("prod-pod-0");
    expect(screen.queryByText(/just now/)).not.toBeInTheDocument();
    expect(screen.queryByText("read failing")).not.toBeInTheDocument();
  });

  /** The lists' header says refused; fails if the feed's says polled or polling over the same refusal. */
  it("says refused in the header, not polled", async () => {
    listEvents.mockResolvedValue(feed("prod", 3));
    const { client } = await mount();
    await waitFor(() =>
      expect(document.body.textContent).toContain("prod-pod-0")
    );

    listEvents.mockRejectedValue(
      Object.assign(new Error('events is forbidden: User "marco"'), {
        code: "PERMISSION_DENIED",
      })
    );
    await act(() => client.refetchQueries());

    expect(await screen.findByText("refused")).toBeInTheDocument();
    expect(screen.queryByText("polled less often")).not.toBeInTheDocument();
    expect(screen.queryByText("polling")).not.toBeInTheDocument();
  });
});

describe("a feed across namespaces whose re-read fails", () => {
  /**
   * The lists keep their rows through a failed re-read and say since when;
   * the feed across two namespaces dropped all of them for one namespace's
   * 502. Fails if the fan-out drops the rows it had, or keeps them under
   * "polling".
   */
  it("keeps the events every namespace gave, marked as from the last read that answered", async () => {
    useClusterStore.setState({ namespaceScope: ["prod", "staging"] });
    listEvents.mockImplementation(async (filters) =>
      feed(filters?.namespace ?? "", 2)
    );
    const { client } = await mount();
    await waitFor(() =>
      expect(document.body.textContent).toContain("staging-pod-1")
    );

    listEvents.mockImplementation(async (filters) => {
      if (filters?.namespace === "staging") throw new Error("502 Bad Gateway");
      return feed("prod", 2);
    });
    await act(() => client.refetchQueries());

    expect(
      await screen.findByText(/Could not read events\./)
    ).toBeInTheDocument();
    expect(document.body.textContent).toContain("staging-pod-1");
    expect(document.body.textContent).toContain("prod-pod-1");
    expect(screen.getByText("read failing")).toBeInTheDocument();
  });

  /**
   * A namespace that never answered has no old rows to keep: what the
   * others gave is not the scope's feed. Fails if a namespace refused from
   * the start is drawn as rows from an earlier read.
   */
  it("says a namespace that never answered was not read, rather than calling the rest old", async () => {
    useClusterStore.setState({ namespaceScope: ["prod", "staging"] });
    listEvents.mockImplementation(async (filters) => {
      if (filters?.namespace === "staging") throw new Error("502 Bad Gateway");
      return feed("prod", 2);
    });
    await mount();

    expect(
      await screen.findByText(/Could not read the events in/)
    ).toBeInTheDocument();
    expect(screen.queryByText(/Could not read events\./)).toBeNull();
  });
});

describe("what the limit is counted against", () => {
  /**
   * Would put the bug back: one cluster-wide read for 500 events, narrowed
   * afterwards, hands the whole budget to whichever namespace is loudest —
   * and the page then says "No events in 2 namespaces yet" while the one the
   * reader is watching is emitting.
   */
  it("asks each selected namespace for the limit the reader chose", async () => {
    useClusterStore.setState({ namespaceScope: ["prod", "staging"] });
    listEvents.mockImplementation(async (filters) =>
      feed(filters?.namespace ?? "", 2)
    );
    await mount();

    await waitFor(() => expect(listEvents).toHaveBeenCalledTimes(2));
    expect(
      asked()
        .map((f) => f.namespace)
        .sort()
    ).toEqual(["prod", "staging"]);
    // The whole limit each, not a share of it: a share starves the busy
    // namespace and goes unspent in the quiet one.
    expect(asked().every((f) => f.limit === 500)).toBe(true);

    // Both namespaces are on screen, which is the whole point of the scope.
    // Read off the whole feed rather than a node: a row's object name is
    // drawn by `ResourceRef` in pieces.
    await waitFor(() =>
      expect(document.body.textContent).toContain("prod-pod-0")
    );
    expect(document.body.textContent).toContain("staging-pod-0");
  });

  /** One namespace or none is one request, exactly as it always was. */
  it("still asks once for a scope the API server can answer directly", async () => {
    useClusterStore.setState({
      namespaceScope: ["prod"],
      currentNamespace: "prod",
    });
    await mount();

    await waitFor(() => expect(listEvents).toHaveBeenCalledTimes(1));
    expect(asked()[0].namespace).toBe("prod");
  });

  /**
   * Lena's "64 warnings" beside the Warnings filter's 122: the first counted
   * the warnings among the latest 500 events of every type, the second
   * every warning, since the filter narrows the read itself. Fails if a
   * count read inside the limit's cut does not say so, or a whole one does,
   * and the same of the warning beside the table (Lena's 141 of 141).
   */
  it("says the warnings it counts are among the latest 500 only where the read was cut", async () => {
    useClusterStore.setState({
      namespaceScope: ["shop"],
      currentNamespace: "shop",
    });
    const mixed = feed("shop", 500).map((row, index) =>
      index % 8 === 0 ? { ...row, type: "Warning" } : row
    );
    listEvents.mockImplementation(async (filters) =>
      filters?.event_type === "Warning"
        ? feed("shop", 122).map((row) => ({ ...row, type: "Warning" }))
        : mixed
    );
    await mount();
    expect(
      await screen.findByText(
        "63 warning events · 437 normal events · of the latest 500"
      )
    ).toBeInTheDocument();
    expect(
      screen.getByText(/^Only the latest 500 were read\./)
    ).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Warnings" }));
    expect(
      await screen.findByText(
        "122 warning events · the type filter leaves the rest out"
      )
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.queryByText(/^Only the latest/)).toBeNull()
    );
    expect(
      screen.getByText(/ rows\. To trim the list, narrow the scope or search$/)
    ).not.toHaveClass("text-warn");
  }, 30_000);

  /**
   * The join can hold more than the reader asked for, and "latest 500" has
   * to keep meaning 500 — with the newest kept and the overflow declared
   * rather than a feed that silently ends.
   */
  it("cuts the join back to the limit and says it did", async () => {
    useClusterStore.setState({ namespaceScope: ["prod", "staging"] });
    listEvents.mockImplementation(async (filters) =>
      feed(filters?.namespace ?? "", 300)
    );
    await mount();

    // 300 + 300 kept as 500: the header counts what is on screen and names
    // the limit that is hiding the rest.
    expect(
      await screen.findByText(/500 normal events · of the latest 500/)
    ).toBeInTheDocument();
    // Five hundred rows in jsdom is the most expensive render in the suite.
    // Alone it takes about a second; sharing eight cores with the rest of
    // the files it has been seen at twelve, which the 5s default turns into
    // a failure that says "timed out" about code that is working. The number
    // is headroom for a loaded machine, not an expectation.
  }, 30_000);
});

describe("narrowing the feed", () => {
  /**
   * The filter runs against the whole pool the limit bought, not against
   * what is left after the cut. Searching the cut would read the newest 500
   * rows and report "none" about a cluster that has the row, just further
   * back than the window.
   */
  it("searches the pool, not the page", async () => {
    useClusterStore.setState({
      namespaceScope: ["prod"],
      currentNamespace: "prod",
    });
    listEvents.mockImplementation(async () => {
      const rows = feed("prod", 40);
      // The one row worth finding is the oldest, past any small cut.
      rows[rows.length - 1] = {
        ...rows[rows.length - 1],
        involvedObject: {
          kind: "Pod",
          name: "needle-pod",
          namespace: "prod",
          uid: null,
        },
      };
      return rows;
    });
    await mount();

    await waitFor(() =>
      expect(document.body.textContent).toContain("prod-pod-0")
    );

    const box = screen.getByPlaceholderText(/filter events/i);
    await userEvent.type(box, "needle");

    await waitFor(() =>
      expect(document.body.textContent).toContain("needle-pod")
    );
    expect(document.body.textContent).not.toContain("prod-pod-0");
  });

  /**
   * Where no watch runs the cluster is asked for warnings alone, so how many
   * others there are is not known. Fails if the empty list then claims the
   * scope is quiet, or counts what was never read.
   */
  it("says a polled feed's type filter left the rest out without counting it", async () => {
    useClusterStore.setState({
      namespaceScope: ["prod"],
      currentNamespace: "prod",
    });
    listEvents.mockImplementation(async (filters: EventFilters | null) =>
      filters?.event_type === "Warning" ? [] : feed("prod", 5)
    );
    await mount();
    await waitFor(() =>
      expect(document.body.textContent).toContain("prod-pod-0")
    );

    await userEvent.click(screen.getByRole("button", { name: "Warnings" }));

    expect(
      await screen.findByText(
        "No warnings in prod; the type filter leaves every other event out."
      )
    ).toBeInTheDocument();
    expect(
      screen.getByText("0 warning events · the type filter leaves the rest out")
    ).toBeInTheDocument();
  });

  /**
   * A feed filtered down to nothing has not told the reader their scope is
   * quiet. It has told them their query missed, and those have different
   * next moves.
   */
  it("says the query missed rather than that the scope is empty", async () => {
    useClusterStore.setState({
      namespaceScope: ["prod"],
      currentNamespace: "prod",
    });
    listEvents.mockImplementation(async () => feed("prod", 5));
    await mount();

    await waitFor(() =>
      expect(document.body.textContent).toContain("prod-pod-0")
    );

    await userEvent.type(
      screen.getByPlaceholderText(/filter events/i),
      NO_MATCH
    );

    await waitFor(() =>
      expect(screen.getByText(/matches/i)).toBeInTheDocument()
    );
    expect(document.body.textContent).not.toMatch(/No events in .* yet/);
  });
});

describe("what the join costs", () => {
  /**
   * `useQueries` hands back a new result array — and a new wrapper per part —
   * on every render, so a join keyed on it is rebuilt on every render. At "No
   * limit" across four busy namespaces that is a several-thousand-element
   * flatMap and sort per render, including the renders the poll's own backoff
   * causes. Keyed on the answers instead, it costs one per answer.
   */
  it("re-sorts only when a namespace has answered again", async () => {
    useClusterStore.setState({ namespaceScope: ["prod", "staging"] });
    listEvents.mockImplementation(async (filters) =>
      feed(filters?.namespace ?? "", 50)
    );
    const { redraw } = await mount();
    await waitFor(() =>
      expect(document.body.textContent).toContain("staging-pod-0")
    );

    const sort = vi.spyOn(Array.prototype, "sort");
    redraw();
    const feeds = sort.mock.contexts.filter(
      (list) => (list as unknown[]).length === 100
    );
    expect(feeds).toEqual([]);
    sort.mockRestore();
  });

  /**
   * The filter and the limit are two different ceilings, and a search that
   * finds nothing must not be worded as an empty scope. Nothing here says
   * the pod has no events — only that none of the ones actually read match,
   * and the reading stopped at the limit somebody chose.
   */
  it("says the search stopped at the limit rather than that the scope is quiet", async () => {
    useClusterStore.setState({
      namespaceScope: ["prod"],
      currentNamespace: "prod",
    });
    // A full window: the apiserver gave back everything the limit allows.
    listEvents.mockImplementation(async () => feed("prod", 500));
    await mount();

    await screen.findByText(/500 normal/);
    await userEvent.type(
      screen.getByPlaceholderText(/Filter events/i),
      NO_MATCH
    );

    const said = await screen.findByText(/latest 500 events/i);
    expect(said).toBeInTheDocument();
    // The honest half: it says what was searched, not what exists.
    expect(said.textContent).toMatch(/not read/i);
    // The five-hundred-row render above, and a filter typed over it. This
    // one used to spend twenty keystrokes on a string nothing asserts, and
    // each keystroke refilters the whole feed: 33s, over the budget the
    // test above set for a render alone. Two characters bring it to 23s,
    // and the rest is headroom for the same loaded machine.
  }, 45_000);
});

describe("stories", () => {
  const warning = (
    namespace: string,
    name: string,
    index: number
  ): EventInfo => ({
    ...event(namespace, index),
    uid: `${namespace}-warn-${index}`,
    type: "Warning",
    reason: "BackOff",
    message: "Back-off restarting failed container app",
    count: 7,
    involvedObject: { kind: "Pod", name, namespace, uid: null },
    lastTimestamp: new Date(Date.now() - 30_000).toISOString(),
  });

  /** The default view is the story, not the row: one sentence per object, worded from the counts. */
  it("opens on stories and words a crash loop from its events", async () => {
    listEvents.mockResolvedValue([warning("prod", "api-7b6d9c5f4-x8k2p", 0)]);
    await mount("stories");

    const card = await screen.findByRole("article", { name: /api/ });
    expect(card.textContent).toContain("Cannot stay up");
    expect(card.textContent).toContain("7 times");
    expect(card.textContent).toContain("still happening");
    // Folded by name and honest about it.
    expect(card.textContent).toContain("Grouped by the generated suffix");
    expect(screen.getByRole("button", { name: "Stories" })).toHaveAttribute(
      "aria-pressed",
      "true"
    );
  });

  /**
   * The timeline reads each pod's remembered exits under the key it said
   * every other reader used — plural-first, while the pod page's is singular
   * — so a pod was fetched twice and a restart on its page never reached the
   * story. Fails if the timeline keys the pod apart from its page again.
   */
  it("reads each pod on the timeline from the entry its own page keeps", async () => {
    const pod = "api-7b6d9c5f4-x8k2p";
    listEvents.mockResolvedValue([warning("prod", pod, 0)]);
    const { client } = await mount("stories");

    const card = await screen.findByRole("article", { name: /api/ });
    await userEvent.click(
      within(card).getByRole("button", { name: "Timeline" })
    );

    await waitFor(() =>
      expect(client.getQueryData(queryKeys.detail("Pod", "prod", pod))).toEqual(
        { containers: [] }
      )
    );
  });

  /**
   * Marco's team-checkout Events: the header said "4 warning · 21 normal",
   * Event objects as kubectl lists them, while the stories said "276
   * events", the times one of them happened. Fails if the header leaves out
   * its unit and span, or a story counts occurrences in the header's unit.
   */
  it("counts Event objects in the header and occurrences on the story, each by name", async () => {
    const pod = "checkout-worker-6d9f7b8c4-q2x7m";
    const failing = {
      ...warning("team-checkout", pod, 0),
      reason: "Failed",
      message: 'Error: secret "checkout-db" not found',
      count: 276,
    };
    const normal = (index: number): EventInfo => ({
      ...event("team-checkout", index),
      reason: "Pulled",
      message: 'Container image "busybox:1.36" already present on machine',
      count: 1,
      involvedObject: {
        kind: "Pod",
        name: pod,
        namespace: "team-checkout",
        uid: null,
      },
      lastTimestamp: new Date(Date.now() - 60_000).toISOString(),
    });
    listEvents.mockResolvedValue([failing, normal(1), normal(2)]);
    await mount("stories");

    const card = await screen.findByRole("article", {
      name: /checkout-worker/,
    });
    expect(card.textContent).toContain("happened 278 times");
    expect(card.textContent).not.toMatch(/278 events/);
    expect(
      screen.getByText(
        "1 story with events in the last 1h · 1 warning event · 2 normal events · in those stories"
      )
    ).toBeInTheDocument();
  });

  /** A quiet window is a real answer only because the read succeeded; the copy says both. */
  it("says the window is quiet rather than drawing nothing", async () => {
    await mount("stories");
    expect(
      await screen.findByText(/Nothing happened in .* in the last 1 hour/)
    ).toBeInTheDocument();
  });

  /**
   * The quiet sentence is byte-identical to what a swallowed refusal used to
   * draw — and the sentence went as far as "the read succeeded", about a
   * request that came back 403. An assertion on the empty feed proves nothing
   * unless the refused feed says something else.
   */
  it("says a refused read was refused, not that the scope is quiet", async () => {
    listEvents.mockRejectedValue(
      new Error(
        'events is forbidden: User "alice" cannot list resource "events"'
      )
    );
    await mount("stories");
    expect(
      await screen.findByText(/across the whole cluster was refused/)
    ).toBeInTheDocument();
    expect(screen.queryByText(/Nothing happened in/)).not.toBeInTheDocument();
    expect(document.body.textContent).toContain("forbidden");
    // "0 stories · none" beside the refusal said the opposite of it.
    const heading = screen.getByRole("heading", { name: "Events" });
    expect(
      within(heading.parentElement!).queryByTestId("section-count")
    ).toBeNull();
    // Not failing, but rights change, so it may be asked again.
    expect(screen.queryByText("read failing")).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Try the read again" })
    ).toBeInTheDocument();
  });

  /**
   * Stories, the windows, the search and the limit sat over the refusal as
   * though there were events to arrange. Fails if they are drawn over a feed
   * nothing was read from.
   */
  it("draws no view or filter controls over a feed it could not read", async () => {
    listEvents.mockRejectedValue(
      new Error(
        'events is forbidden: User "marco" cannot list resource "events"'
      )
    );
    await mount("stories");
    await screen.findByText(/across the whole cluster was refused/);

    expect(screen.queryByRole("button", { name: "Stories" })).toBeNull();
    expect(screen.queryByPlaceholderText(/filter events/i)).toBeNull();
    expect(
      screen.queryByRole("combobox", { name: "Events fetched" })
    ).toBeNull();
  });

  /**
   * Marco under All namespaces: events are refused across the cluster and
   * readable in team-checkout, yet the page said it could not read them in
   * any namespace and offered no way there. Fails if the feed stops naming
   * where they can be listed or drops the picker the lists offer.
   */
  it("names the namespace a refused feed reads in, and offers the picker", async () => {
    useClusterStore.setState({
      currentContext: "prod",
      contexts: [{ name: "prod", namespace: "team-checkout" } as never],
    });
    vi.mocked(commands.checkListAccess).mockImplementation(
      async (queries, namespaces) =>
        queries.map((query) => ({
          resource: query.resource,
          allowed: namespaces[0] === "team-checkout",
        }))
    );
    listEvents.mockRejectedValue(
      new Error(
        'events is forbidden: User "marco" cannot list resource "events" at the cluster scope'
      )
    );
    await mount("stories");

    expect(
      await screen.findByText("You can list them in team-checkout.")
    ).toBeVisible();
    expect(
      screen.getByText(/across the whole cluster was refused/)
    ).toBeVisible();
    expect(screen.queryByText(/may still answer/)).toBeNull();
    expect(screen.queryByText(/Could not read the events/)).toBeNull();
    expect(
      screen.getByRole("button", { name: "Choose a namespace" })
    ).toBeVisible();
    expect(commands.checkListAccess).toHaveBeenCalledWith(
      [{ group: "", resource: "events", namespaced: true }],
      ["team-checkout"]
    );
    useClusterStore.setState({ currentContext: null, contexts: [] });
  });

  /**
   * Lena's header at 1024 ended "3 предупреждения · 30 обы…" and "2 истории ·
   * 1 предупрежден…". Fails if the drawn line spells the type counts out in
   * words again, or the sentence stops being its title.
   */
  it("draws the type counts with the table's markers and keeps the sentence for hover", async () => {
    useLocaleStore.setState({ choice: "ru" });
    try {
      const normals = Array.from({ length: 30 }, (_, i) =>
        event("prod", i + 1)
      );
      listEvents.mockResolvedValue([
        warning("prod", "api-7b6d9c5f4-x8k2p", 0),
        warning("prod", "api-7b6d9c5f4-x8k2p", 100),
        warning("prod", "api-7b6d9c5f4-x8k2p", 101),
        ...normals,
      ]);
      await mount("list");
      const list = await screen.findByTitle(
        "3 предупреждения · 30 обычных событий"
      );
      expect(within(list).getByTestId("events-count-drawn")).toHaveTextContent(
        /^▲ 3 · ● 30$/
      );
      expect(
        within(list).getByText("3 предупреждения · 30 обычных событий")
      ).toHaveClass("sr-only");

      await userEvent.click(screen.getByRole("button", { name: "Истории" }));
      const stories = await screen.findByTitle(
        /^1 история с событиями за последние 1\sч · 3 предупреждения · в этих историях$/
      );
      expect(
        within(stories).getByTestId("events-count-drawn").textContent
      ).toMatch(
        /^1 история с событиями за последние 1\sч · ▲ 3 · в этих историях$/
      );
    } finally {
      useLocaleStore.setState({ choice: null });
    }
  });

  /**
   * A Russian card read "Пробы упали", "Не скачать образ" and the window
   * buttons "15m" and "1h" beside sentences that said «15 минут».
   */
  it("words a story and its window in Russian", async () => {
    useLocaleStore.setState({ choice: "ru" });
    try {
      listEvents.mockResolvedValue([warning("prod", "api-7b6d9c5f4-x8k2p", 0)]);
      await mount("stories");
      const card = await screen.findByRole("article", { name: /api/ });
      expect(card.textContent).toMatch(/Контейнер раз за разом падает/);
      expect(card.textContent).toContain("продолжается");
      const windows = screen.getByRole("group", { name: "Окно" });
      expect(windows).toHaveTextContent(/15\sмин/);
      expect(windows.textContent).not.toMatch(/\d+[mh]\b/);
    } finally {
      useLocaleStore.setState({ choice: null });
    }
  });

  it("keeps the flat list one tab away", async () => {
    listEvents.mockResolvedValue([warning("prod", "api-7b6d9c5f4-x8k2p", 0)]);
    await mount("stories");
    await screen.findByRole("article", { name: /api/ });
    await userEvent.click(screen.getByRole("button", { name: "All events" }));
    expect(screen.queryByRole("article")).not.toBeInTheDocument();
    expect(document.body.textContent).toContain("BackOff");
  });

  /**
   * Dana chose All events, went elsewhere, and found Stories again each time
   * Events was opened from the sidebar. Fails if an address that names no
   * view forgets the one the reader chose last, or overrides one it names.
   */
  it("opens on the view the reader chose last when the address names none", async () => {
    listEvents.mockResolvedValue([warning("prod", "api-7b6d9c5f4-x8k2p", 0)]);
    const selected = () =>
      within(screen.getByRole("group", { name: "View" }))
        .getAllByRole("button")
        .find((tab) => tab.getAttribute("aria-pressed") === "true")
        ?.textContent;
    const first = await renderWithRouter(<Events />, {
      at: "/c/prod/events",
      route: "/c/$cluster/events",
    });
    await screen.findByRole("article", { name: /api/ });
    await userEvent.click(screen.getByRole("button", { name: "All events" }));
    first.unmount();

    const again = await renderWithRouter(<Events />, {
      at: "/c/prod/events",
      route: "/c/$cluster/events",
    });
    await waitFor(() => expect(selected()).toBe("All events"));
    expect(screen.queryByRole("article")).not.toBeInTheDocument();
    again.unmount();

    await renderWithRouter(<Events />, eventsAt("stories"));
    expect(await screen.findByRole("article", { name: /api/ })).toBeVisible();
    expect(selected()).toBe("Stories");
  });
});

describe("the way out of a refused feed", () => {
  /**
   * Marco's first click on Choose a namespace after arriving on Events did
   * nothing, 7 of 7: the click woke the quiet poll, the refused read went
   * back to loading, and the button was gone before the click landed.
   */
  it("opens the namespace picker on the first click after a quiet stay", async () => {
    const stop = startWindowActivity();
    const opened = vi.fn();
    window.addEventListener(SCOPE_PICKER_OPEN, opened);
    useClusterStore.setState({
      currentContext: "prod",
      contexts: [{ name: "prod", namespace: "team-checkout" } as never],
    });
    vi.mocked(commands.checkListAccess).mockImplementation(
      async (queries, namespaces) =>
        queries.map((query) => ({
          resource: query.resource,
          allowed: namespaces[0] === "team-checkout",
        }))
    );
    listEvents.mockRejectedValue(
      Object.assign(new Error("events is forbidden"), {
        code: "PERMISSION_DENIED",
      })
    );
    const user = userEvent.setup();
    try {
      await mount("stories");
      await screen.findByRole("button", { name: "Choose a namespace" });
      await waitFor(() => expect(listEvents).toHaveBeenCalledTimes(3), {
        timeout: 4000,
      });
      const later = Date.now() + 5000;
      vi.spyOn(Date, "now").mockReturnValue(later);
      await user.click(
        screen.getByRole("button", { name: "Choose a namespace" })
      );
      expect(opened).toHaveBeenCalledTimes(1);
    } finally {
      vi.mocked(Date.now).mockRestore();
      window.removeEventListener(SCOPE_PICKER_OPEN, opened);
      stop();
      useClusterStore.setState({ currentContext: null, contexts: [] });
    }
  });
});

describe("what the page offers Share", () => {
  /** Deleting the registration leaves a colleague's report of "what's on
   *  screen" with no events in it at all, in either view. */
  it("collects an events section carrying what is on screen, in both views", async () => {
    listEvents.mockResolvedValue([{ ...event("prod", 0), type: "Warning" }]);
    let collect: ReturnType<typeof useScreenSections> = null;
    function Probe() {
      collect = useScreenSections();
      return null;
    }
    await renderWithRouter(
      <ScreenShareProvider>
        <Events />
        <Probe />
      </ScreenShareProvider>,
      eventsAt("list")
    );

    await waitFor(() => {
      const events = collect?.().find((section) => section.id === "events");
      expect(events?.count).toBe(1);
    });
    const sections = collect!();
    expect(sections.some((section) => section.id === "events-filters")).toBe(
      true
    );
  });
});

describe("a feed read by a walk that stopped before the end", () => {
  /**
   * The API server hands events over in etcd's order, and a limited read
   * walks four pages of them: on a scope holding more, "the latest 500" were
   * the newest of whichever part was read. Fails if the page, or the file
   * shared from it, calls such a read's rows the latest without saying a
   * newer one may be missing, or says so of a walk that reached the end.
   */
  it("says its rows are not known to be the latest, on screen and in the shared file", async () => {
    listEvents.mockResolvedValue(feed("prod", 3));
    let collect: ReturnType<typeof useScreenSections> = null;
    function Probe() {
      collect = useScreenSections();
      return null;
    }
    const draw = () =>
      renderWithRouter(
        <ScreenShareProvider>
          <Events />
          <Probe />
        </ScreenShareProvider>,
        eventsAt("list")
      );
    const whole = await draw();
    await waitFor(() => expect(rowAt(0)?.textContent).toContain("prod-pod-0"));
    expect(screen.queryByTestId("events-feed-short")).toBeNull();
    whole.unmount();

    walk.short = true;
    await draw();
    expect(await screen.findByTestId("events-feed-short")).toHaveTextContent(
      "a newer one may be missing"
    );
    expect(
      collect!().find((section) => section.id === "events")?.unread
    ).toContain("a newer one may be missing");
  });

  /**
   * One request per namespace of the scope, and one of them cut short is
   * enough: the join's newest are then not the scope's. Fails if the page
   * says so only where every walk, or the one walk of a single scope, did.
   */
  it("says so where one namespace of several was cut short", async () => {
    useClusterStore.setState({ namespaceScope: ["prod", "staging"] });
    listEvents.mockImplementation(async (filters) =>
      feed(filters?.namespace ?? "", 2)
    );
    vi.mocked(commands.listLatestEvents).mockImplementation(
      async (filters) => ({
        events: await commands.listEvents(filters),
        short: filters?.namespace === "staging",
      })
    );
    await mount();
    expect(await screen.findByTestId("events-feed-short")).toBeInTheDocument();
  });
});

describe("a feed beside a peek", () => {
  /**
   * jsdom lays nothing out: the page alone is `width` pixels wide, and its
   * toolbar in one row is `bar`, about what English list controls take.
   */
  function pageOf(width: number, bar = 620, count = 0, countRoom = count) {
    const sizes: Array<
      ["clientWidth" | "scrollWidth", Record<string, number>]
    > = [
      [
        "clientWidth",
        { "data-events-page": width, "data-events-count": countRoom },
      ],
      ["scrollWidth", { "data-events-bar": bar, "data-events-count": count }],
    ];
    for (const [property, owners] of sizes) {
      Object.defineProperty(HTMLElement.prototype, property, {
        configurable: true,
        get(this: HTMLElement) {
          const owner = Object.keys(owners).find((name) =>
            this.hasAttribute(name)
          );
          return owner ? owners[owner] : 0;
        },
      });
      restoreLayout.push(
        () => delete (HTMLElement.prototype as Partial<HTMLElement>)[property]
      );
    }
  }

  it("allows room for the count before the feed answers", async () => {
    pageOf(750, 620, 150);
    listEvents.mockReturnValue(new Promise(() => {}));
    await renderWithRouter(<Events />, eventsAt("list"));
    expect(
      await screen.findByRole("button", { name: "Feed settings" })
    ).toBeVisible();
    expect(screen.getByRole("textbox")).toBeVisible();
  });

  /**
   * Lena at 1024 with a peek open: the toolbar stacked six rows deep and left
   * eleven rows of events. Fails if the type and the limit stay laid out in a
   * row on a narrow page, if picking Warnings from the menu that holds them
   * stops narrowing the feed, or if that menu's button stops saying so.
   */
  it("folds the type and the limit into one menu that names what it narrowed", async () => {
    pageOf(300);
    listEvents.mockResolvedValue([
      { ...event("prod", 0), type: "Warning", reason: "BackOff" },
      event("prod", 1),
    ]);
    await renderWithRouter(
      <ScreenShareProvider>
        <Events />
      </ScreenShareProvider>,
      eventsAt("list")
    );
    await screen.findByText("1 warning event · 1 normal event");
    expect(screen.queryByRole("button", { name: "Warnings" })).toBeNull();
    expect(
      screen.queryByRole("combobox", { name: "Events fetched" })
    ).toBeNull();
    expect(screen.getByRole("button", { name: /Share/ })).toHaveTextContent(
      "Share"
    );

    await userEvent.click(
      screen.getByRole("button", { name: "Feed settings" })
    );
    await userEvent.click(
      screen.getByRole("menuitemradio", { name: "Warnings" })
    );
    await waitFor(() => expect(asked().at(-1)?.event_type).toBe("Warning"));
    expect(
      screen.getByRole("button", { name: "Feed settings: Warnings" })
    ).toBeInTheDocument();
  });

  /**
   * "No limit" asks for every event of the scope, which the latest 2 000 of
   * each type cannot answer. Fails if choosing it leaves the feed cut to
   * what the limited watch kept, or reads it from that watch's entry.
   */
  it("keeps every event of the scope once no limit is chosen", async () => {
    pageOf(300);
    listEvents.mockResolvedValue(feed("prod", 3));
    subscribeEventWatch.mockReset();
    subscribeEventWatch.mockResolvedValue("events-1");
    const { client } = await mount("list");
    await screen.findByTitle("3 normal events");
    const held = (whole: boolean) =>
      client.getQueryData<{ rows: EventInfo[] }>(
        queryKeys.eventsWatch(null, whole)
      )?.rows.length;
    const rows = Array.from({ length: 2100 }, (_, index) =>
      dated("prod", index)
    );
    await waitFor(() =>
      expect(commands.resourceWatchSubscribed).toHaveBeenCalledTimes(1)
    );
    burst(rows);
    expect(held(false)).toBe(2000);

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Feed settings" }));
    await user.click(screen.getByRole("menuitemradio", { name: "No limit" }));
    await waitFor(() =>
      expect(commands.resourceWatchSubscribed).toHaveBeenCalledTimes(2)
    );
    // Every event in one answer is what the watch is there to avoid, and
    // until it has them the page draws neither none nor the limited read's.
    expect(asked().some((filters) => filters.limit === null)).toBe(false);
    expect(screen.queryByText(/^No events in /)).toBeNull();
    expect(screen.queryByTitle(/normal events/)).toBeNull();
    burst(rows);
    expect(await screen.findByTitle("2 100 normal events")).toBeInTheDocument();
    expect(held(true)).toBe(2100);
    expect(held(false)).toBe(2000);
  }, 30_000);

  /**
   * A feed showing exactly its limit's rows said nothing was left out, though
   * the watch had kept that many of a scope with more. Fails if rows the
   * watch dropped stop counting as rows the limit left unread.
   */
  it("says its rows are the latest where the watch kept no more than the limit shows", async () => {
    pageOf(300);
    subscribeEventWatch.mockReset();
    subscribeEventWatch.mockResolvedValue("events-1");
    await mount("stories");
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole("button", { name: "Feed settings" })
    );
    await user.click(
      screen.getByRole("menuitemradio", { name: /^Latest 2\s000$/ })
    );
    await waitFor(() =>
      expect(commands.resourceWatchSubscribed).toHaveBeenCalledTimes(1)
    );
    burst(Array.from({ length: 2600 }, (_, index) => dated("prod", index)));

    expect(
      await screen.findByTitle(/ · of the latest 2\s000$/)
    ).toBeInTheDocument();
  }, 30_000);

  /**
   * With Warnings and a limit the button's words took a row of their own and
   * the toolbar grew to three. Fails if the button draws the words rather
   * than how many settings differ, or its tooltip stops naming them.
   */
  it("counts on its button what it narrowed, and names it in the tooltip", async () => {
    pageOf(300);
    await mount("list");
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole("button", { name: "Feed settings" })
    );
    await user.click(screen.getByRole("menuitemradio", { name: "Warnings" }));
    await user.click(
      screen.getByRole("button", { name: "Feed settings: Warnings" })
    );
    await user.click(screen.getByRole("menuitemradio", { name: "Latest 200" }));

    const button = await screen.findByRole("button", {
      name: "Feed settings: Warnings, Latest 200",
    });
    expect(button).toHaveTextContent(/^2$/);
    await new Promise((resolve) => setTimeout(resolve, 20));
    act(() => button.blur());
    act(() => button.focus());
    expect(await screen.findByRole("tooltip")).toHaveTextContent(
      "Feed settings: Warnings, Latest 200"
    );
  });

  /**
   * Lena's "Feed settings" tooltip stayed over the toolbar after every pick,
   * until she clicked somewhere else: the menu hands the focus back to its
   * button, and a tooltip opened by focus stays. Fails if it opens then.
   */
  it("does not pin its tooltip on the focus a pick hands back", async () => {
    pageOf(300);
    await mount("list");
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole("button", { name: "Feed settings" })
    );
    await user.click(screen.getByRole("menuitemradio", { name: "Warnings" }));

    const button = screen.getByRole("button", {
      name: "Feed settings: Warnings",
    });
    await waitFor(() => expect(button).toHaveFocus());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  /**
   * Dana's header read "103 warning events · 897 normal events · of the
   * latest" with "1000" on a line of its own, and the toolbar under it moved
   * down a row whenever the limit's digits changed. Fails if the cut is
   * still stated in the header beside the notice that states it, or if a
   * count with no room is cut instead of wrapped whole.
   */
  it("leaves the cut to the notice and never cuts the count mid-phrase", async () => {
    pageOf(300);
    listEvents.mockResolvedValue(feed("prod", 500));
    await mount("list");
    const count = await screen.findByTitle("500 normal events");
    expect(count).not.toHaveClass("truncate");
    expect(count).not.toHaveTextContent("of the latest");
    expect(
      screen.getByText(/^Only the latest 500 were read\./)
    ).toBeInTheDocument();
  });

  /**
   * Dana's English toolbar beside a peek at 1440 stacked three rows and
   * pushed Share onto one of its own: the page was wider than the fixed fold
   * width, and narrower than its controls in a row. Fails if the fold waits
   * for a width rather than for the controls not fitting.
   */
  it("folds wherever its controls in a row are wider than the page", async () => {
    pageOf(690, 700);
    await mount("list");
    expect(
      await screen.findByRole("button", { name: "Feed settings" })
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Warnings" })).toBeNull();
  });

  /**
   * At 1440 in English the toolbar fit beside the heading and left it 64 px:
   * "4 stories…". Fails if the toolbar stays in a row that leaves the count
   * no room to be said whole.
   */
  it("folds where its controls in a row leave the count no room", async () => {
    pageOf(900, 760, 160);
    await mount("list");
    expect(
      await screen.findByRole("button", { name: "Feed settings" })
    ).toBeInTheDocument();
  });

  /**
   * The Stories header was cut mid-phrase ("of t...") on a page the fit sum
   * called wide enough, because the toolbar's own width shrinks as the count
   * squeezes it. Fails if a count that is drawn cut does not fold the toolbar.
   */
  it("folds when the count is drawn cut although the sum fits", async () => {
    pageOf(1600, 300, 700, 400);
    await mount("list");
    expect(
      await screen.findByRole("button", { name: "Feed settings" })
    ).toBeInTheDocument();
  });

  /**
   * At 1280 the Stories header was still cut "in those stories · of t..."
   * after the toolbar folded, because the folded toolbar alone left the count
   * less room than its words. Fails if a folded toolbar's count keeps
   * truncating instead of wrapping whole.
   */
  it("wraps the count whole once the toolbar has folded and still leaves it no room", async () => {
    pageOf(980, 300, 700, 400);
    await mount("stories");
    await screen.findByRole("button", { name: "Feed settings" });
    const count = document.querySelector("[data-events-count]");
    expect(count).not.toHaveClass("truncate");
    expect(count).toHaveAttribute("data-wrapped");
    // At 1024 in Russian, reserving the longest freshness label left 10px.
    const bar = document.querySelector("[data-events-bar]");
    expect(bar?.querySelector("[data-text]")).toBeNull();
    expect(bar?.querySelector(".inline-grid .sr-only")).toBeInTheDocument();
    expect(count?.querySelector(".whitespace-nowrap")).toBeNull();
  });

  /** Fails if a page with room loses its row of type buttons to the menu. */
  it("keeps the type in a row where the page has room", async () => {
    pageOf(900);
    await mount("list");
    expect(
      await screen.findByRole("button", { name: "Warnings" })
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Feed settings/ })).toBeNull();
  });
});
