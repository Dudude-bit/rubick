/**
 * The three promises the backoff is only allowed to exist because of.
 *
 * A screen nobody is looking at costs nothing; a reader who comes back reads
 * the cluster and not a memory of it; and a query that has gone quiet says so
 * instead of sitting under a word that means "as it happens".
 */

import { act, useEffect } from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

vi.mock("@/lib/commands", () => ({ commands: {} }));

import { TooltipProvider } from "@/components/ui/tooltip";
import { DataFreshness } from "@/components/ui/realtime";
import { DetailTabs } from "@/components/object/DetailTabs";
import { viewGlyph, type DetailTab } from "@/components/object/detail-tab";
import { FileText, LayoutGrid } from "lucide-react";
import { SCOPE_LIMIT } from "@/lib/namespace-scope";
import { SurfaceVisibility } from "@/lib/surface-visibility";
import { BACKOFF, REFRESH_INTERVALS, type RefreshRate } from "@/lib/refresh";
import { useWindowActivity } from "@/lib/window-activity";
import { useClusterStore } from "@/stores/clusterStore";
import { useLiveQueries, useLiveQuery } from "./useLiveQuery";

const RATE = REFRESH_INTERVALS.resourceList;

const client = () =>
  new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });

/** A query whose answer never changes, so its reads can simply be counted. */
function Probe({ answer = "same" }: { answer?: string }) {
  const { data, freshness } = useLiveQuery<string>({
    queryKey: ["probe"],
    queryFn: async () => {
      reads++;
      return answer;
    },
    refresh: "resourceList",
    staleTime: 0,
  });
  return (
    <>
      <span data-testid="data">{data}</span>
      <DataFreshness
        dataUpdatedAt={freshness.dataUpdatedAt}
        slowed={freshness.slowed}
      />
    </>
  );
}

/**
 * The same question asked of several namespaces at once — the shape a scoped
 * overview and a scoped events feed take, and the one whose cost is
 * multiplied by something the reader picked.
 *
 * `onInterval` records every rate the group settles on, including the ones it
 * only holds for a task: a flicker between two intervals is invisible to an
 * assertion made after the dust has settled, and it is the whole bug in the
 * four-part case below.
 */
function Fanout({
  parts = 2,
  moving = false,
  refresh = "resourceList",
  stagger = 0,
  onInterval,
}: {
  parts?: number;
  moving?: boolean;
  refresh?: RefreshRate;
  /**
   * How far apart the parts answer. Zero resolves them in one flush, which is
   * a fan-out no real cluster produces: four IPC responses arrive in four
   * separate tasks, and a rule that counts answers rather than rounds can only
   * be caught in the gaps between them.
   */
  stagger?: number;
  onInterval?: (everyMs: number | false) => void;
}) {
  const names = Array.from({ length: parts }, (_, index) =>
    String.fromCharCode(97 + index)
  );
  const { data, freshness } = useLiveQueries<string>({
    refresh,
    queries: names.map((name, index) => ({
      queryKey: [name],
      queryFn: async () => {
        if (stagger > 0) {
          await new Promise((resolve) => setTimeout(resolve, index * stagger));
        }
        reads++;
        // One part that answers differently every time, for the case where
        // the group must not be allowed to go quiet.
        return moving && name === names[names.length - 1]
          ? String(reads)
          : name;
      },
      staleTime: 0,
    })),
  });
  const { everyMs } = freshness;
  useEffect(() => {
    onInterval?.(everyMs);
  }, [everyMs, onInterval]);
  return (
    <>
      <span data-testid="data">{data.map((part) => part ?? "").join("")}</span>
      <DataFreshness
        dataUpdatedAt={freshness.dataUpdatedAt}
        slowed={freshness.slowed}
      />
    </>
  );
}

let reads = 0;

/** Let a fetch resolve and its render land, without advancing the clock. */
const settle = async () => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
};

const advance = async (ms: number) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};

/** Until a stretch of `ms` passes with no read in it. */
const quietFor = async (ms: number) => {
  for (let before = -1; before !== reads;) {
    before = reads;
    await advance(ms);
  }
};

const wrap = (ui: React.ReactNode) =>
  render(
    <QueryClientProvider client={client()}>
      <TooltipProvider>{ui}</TooltipProvider>
    </QueryClientProvider>
  );

beforeEach(() => {
  reads = 0;
  vi.useFakeTimers();
  useClusterStore.setState({ isConnected: true });
  useWindowActivity.setState({
    visible: true,
    focused: true,
    interactionAt: 0,
  });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("a surface nobody is looking at", () => {
  const tabs = (): DetailTab[] => [
    {
      id: "overview",
      label: "Overview",
      glyph: viewGlyph(LayoutGrid),
      content: <span>overview</span>,
    },
    {
      id: "logs",
      label: "Logs",
      // A surface: Radix force-mounts its panel once it has been opened, so
      // this tab goes on rendering after the reader switches away from it.
      kind: "surface",
      glyph: viewGlyph(FileText),
      content: <Probe />,
    },
  ];

  it("stops re-reading when its tab is switched away from", async () => {
    const { rerender } = wrap(
      <DetailTabs tabs={tabs()} activeTab="logs" onTabChange={() => {}} />
    );
    await settle();
    expect(reads).toBe(1);

    await advance(RATE * 2);
    expect(reads).toBeGreaterThan(1);

    const readsWhileShown = reads;
    rerender(
      <QueryClientProvider client={client()}>
        <TooltipProvider>
          <DetailTabs
            tabs={tabs()}
            activeTab="overview"
            onTabChange={() => {}}
          />
        </TooltipProvider>
      </QueryClientProvider>
    );
    await settle();

    // The panel is still mounted — that is what `forceMount` is for — and its
    // shell or log stream is still attached. It must not still be polling.
    expect(screen.getByTestId("data")).toBeInTheDocument();
    await advance(RATE * 5);
    expect(reads).toBe(readsWhileShown);
  });

  it("stops re-reading while the window is hidden, and reads again on return", async () => {
    wrap(<Probe />);
    await settle();
    const onArrival = reads;

    act(() => {
      useWindowActivity.setState({ visible: false, focused: false });
    });
    await advance(RATE * 5);
    expect(reads).toBe(onArrival);

    act(() => {
      useWindowActivity.setState({ visible: true, focused: true });
    });
    await settle();
    expect(reads).toBe(onArrival + 1);
  });

  it("keeps a background observer re-reading while the window is hidden", async () => {
    const query = vi.fn(async () => "answer");
    const BackgroundProbe = () => {
      useLiveQueries<string>({
        queries: [{ queryKey: ["background"], queryFn: query }],
        refresh: "fast",
        background: true,
      });
      return null;
    };

    wrap(<BackgroundProbe />);
    await settle();
    const onArrival = query.mock.calls.length;
    act(() => {
      useWindowActivity.setState({ visible: false, focused: false });
    });
    await advance(BACKOFF.unfocusedFloor + 1);

    expect(query.mock.calls.length).toBeGreaterThan(onArrival);
  });
});

describe("a surface off screen, whatever else happens", () => {
  /**
   * Dana's closed peek went on reading its pod: the window regaining focus,
   * a click anywhere, the reconnect's invalidation and the cluster switch's
   * eviction each read it, and none of them goes through the interval the
   * last fix stopped. Every one of them is made here, then the panel shown.
   */
  it("reads nothing on focus, touch, reconnect or eviction, and once on return", async () => {
    const shared = client();
    const draw = (shown: boolean) => (
      <QueryClientProvider client={shared}>
        <TooltipProvider>
          <SurfaceVisibility.Provider value={shown}>
            <Probe />
          </SurfaceVisibility.Provider>
        </TooltipProvider>
      </QueryClientProvider>
    );
    const { rerender } = render(draw(true));
    await settle();
    for (let round = 0; round <= BACKOFF.steadyAfter; round++) {
      await advance(RATE * 2);
    }

    rerender(draw(false));
    await settle();
    const hidden = reads;

    act(() => useWindowActivity.setState({ focused: false }));
    act(() => useWindowActivity.setState({ focused: true }));
    await advance(RATE * 3);
    act(() => useWindowActivity.setState({ interactionAt: Date.now() }));
    await settle();
    act(() => void shared.invalidateQueries());
    await settle();
    act(() => shared.removeQueries());
    rerender(draw(false));
    await advance(60_000);
    expect(reads).toBe(hidden);

    rerender(draw(true));
    await settle();
    expect(reads).toBe(hidden + 1);
  });
});

describe("an object its read found gone", () => {
  /** A read that answers NotFound until the object is made again. */
  const cluster = { there: false };
  function Gone({
    rereadsGone,
    refresh = "resourceDetail",
  }: {
    rereadsGone?: boolean;
    refresh?: "resourceDetail" | false;
  }) {
    const { data, error } = useLiveQuery<string>({
      queryKey: ["gone"],
      queryFn: async () => {
        reads++;
        if (cluster.there) return "back";
        throw Object.assign(new Error('configmaps "app" not found'), {
          code: "NOT_FOUND",
        });
      },
      refresh,
      staleTime: 0,
      rereadsGone,
    });
    return <span data-testid="data">{data ?? (error ? "gone" : "")}</span>;
  }
  const DETAIL = REFRESH_INTERVALS.resourceDetail;

  beforeEach(() => {
    cluster.there = false;
  });

  /**
   * A deleted pod's peek asked for it every two seconds for as long as it
   * stayed open. Fails if a NotFound is asked again by the timer, by the
   * window coming back or by a touch, where nobody said to.
   */
  it("is not asked for again unless its reader says to", async () => {
    wrap(<Gone />);
    await settle();
    expect(screen.getByTestId("data")).toHaveTextContent("gone");

    await advance(DETAIL * 5 + BACKOFF.cap * 2);
    act(() => useWindowActivity.setState({ focused: false }));
    act(() => useWindowActivity.setState({ focused: true }));
    await settle();
    expect(reads).toBe(1);
  });

  /**
   * A ConfigMap, a Secret, an Ingress: no watch follows them by name, so a
   * page that stopped at NotFound said "no longer exists" over an object
   * made again a second later for as long as it stayed open. Fails if a
   * reader that says so is not asked again, or is asked at the page's rate.
   */
  it("is asked for again at the slowest rate where nothing else would say it is back", async () => {
    wrap(<Gone rereadsGone />);
    await settle();
    expect(reads).toBe(1);

    await advance(DETAIL * 5);
    expect(reads).toBe(1);

    cluster.there = true;
    await advance(BACKOFF.cap);
    expect(reads).toBe(2);
    expect(screen.getByTestId("data")).toHaveTextContent("back");
  });

  /**
   * A CRD's page and a Helm release's read once and have no timer: made
   * again under its name, the object stayed "no longer exists" until the
   * page was opened anew. Fails if a page that never polls is not asked
   * again for an object it found gone, or goes on asking once it is back.
   */
  it("is asked for again on a page that has no timer of its own", async () => {
    wrap(<Gone rereadsGone refresh={false} />);
    await settle();
    await advance(BACKOFF.cap);
    expect(reads).toBe(2);

    cluster.there = true;
    await advance(BACKOFF.cap);
    expect(reads).toBe(3);
    expect(screen.getByTestId("data")).toHaveTextContent("back");

    await advance(BACKOFF.cap * 3);
    expect(reads).toBe(3);
  });

  /** The reader made it again in a terminal and came back. Fails if the page waits for its timer. */
  it("is asked for again the moment the reader comes back to the window", async () => {
    wrap(<Gone rereadsGone />);
    await settle();

    cluster.there = true;
    act(() => useWindowActivity.setState({ focused: false }));
    act(() => useWindowActivity.setState({ focused: true }));
    await settle();

    expect(reads).toBe(2);
    expect(screen.getByTestId("data")).toHaveTextContent("back");
  });
});

describe("coming back to a tab", () => {
  it("re-reads the cluster the moment the tab is shown again", async () => {
    const panel = (content: React.ReactNode): DetailTab[] => [
      {
        id: "overview",
        label: "Overview",
        glyph: viewGlyph(LayoutGrid),
        content: <span>overview</span>,
      },
      {
        id: "logs",
        label: "Logs",
        kind: "surface",
        glyph: viewGlyph(FileText),
        content,
      },
    ];
    const shared = client();
    const draw = (activeTab: string) => (
      <QueryClientProvider client={shared}>
        <TooltipProvider>
          <DetailTabs
            tabs={panel(<Probe />)}
            activeTab={activeTab}
            onTabChange={() => {}}
          />
        </TooltipProvider>
      </QueryClientProvider>
    );

    const { rerender } = render(draw("logs"));
    await settle();

    rerender(draw("overview"));
    await settle();
    const whileHidden = reads;

    // Away long enough that the number on screen has stopped being the
    // cluster's. Returning must correct it before it can be read as current.
    await advance(60_000);
    expect(reads).toBe(whileHidden);

    rerender(draw("logs"));
    await settle();
    expect(reads).toBe(whileHidden + 1);
  });
});

describe("what a backed-off query says about itself", () => {
  it("stops saying it is polling once it has slowed down", async () => {
    wrap(<Probe />);
    await settle();
    expect(screen.getByText("polling")).toBeInTheDocument();

    // Identical answers, over and over, until the interval has grown past the
    // rate the word "polling" stands for.
    for (let round = 0; round <= BACKOFF.steadyAfter; round++) {
      await advance(RATE * 2);
    }

    expect(screen.getByText("polled less often")).toBeInTheDocument();
    expect(screen.queryByText("polling")).not.toBeInTheDocument();
    // And it may never have been the other word. A poll that has backed off is
    // the exact case a green "live" would be a lie about.
    expect(screen.queryByText("live")).not.toBeInTheDocument();
  });

  it("comes back up to rate the moment the reader touches the window", async () => {
    wrap(<Probe />);
    await settle();
    for (let round = 0; round <= BACKOFF.steadyAfter; round++) {
      await advance(RATE * 2);
    }
    expect(screen.getByText("polled less often")).toBeInTheDocument();

    act(() => {
      useWindowActivity.setState({ interactionAt: Date.now() });
    });
    await settle();
    expect(screen.getByText("polling")).toBeInTheDocument();
  });
});

/** A read the cluster refuses every time. */
function Refused() {
  useLiveQuery<string>({
    queryKey: ["refused"],
    queryFn: async () => {
      reads++;
      throw new Error("pods is forbidden");
    },
    refresh: "resourceList",
    staleTime: 0,
  });
  return null;
}

describe("a read the cluster keeps refusing", () => {
  /**
   * A 403 moved no `dataUpdatedAt`, so nothing counted as "the same answer
   * again" and a page the reader cannot fix polled the API every two seconds
   * for as long as it stayed open.
   */
  it("backs off like an answer that stopped changing", async () => {
    wrap(<Refused />);
    await settle();
    await advance(60_000);

    const atFullRate = 60_000 / RATE;
    expect(reads).toBeGreaterThan(BACKOFF.steadyAfter);
    expect(reads).toBeLessThan(atFullRate / 2);
  });
});

/** Whether the reads below are refused, switched mid-test. */
const outage = { on: false };

function Recovering() {
  useLiveQuery<string>({
    queryKey: ["recovering"],
    queryFn: async () => {
      reads++;
      if (outage.on) throw new Error("pods is forbidden");
      return "same";
    },
    refresh: "resourceList",
    staleTime: 0,
  });
  return null;
}

function RecoveringFanout() {
  useLiveQueries<string>({
    refresh: "resourceList",
    queries: ["a", "b"].map((name) => ({
      queryKey: ["recovering", name],
      queryFn: async () => {
        reads++;
        if (outage.on && name === "b") throw new Error("pods is forbidden");
        return name;
      },
      staleTime: 0,
    })),
  });
  return null;
}

/** Refused for a minute, then answering with exactly what it said before. */
async function outageThenAnswer(): Promise<number> {
  outage.on = true;
  await advance(60_000);
  outage.on = false;
  const refused = reads;
  for (let second = 0; reads === refused && second < 60; second++) {
    await advance(1000);
  }
  return reads;
}

describe("a refused read the reader touches", () => {
  /**
   * Asked again, a read with nothing to show went back to loading, and the
   * refusal's Choose a namespace button was gone before the click that woke
   * it landed. The refusal memory would have answered the same.
   */
  it("is not asked again by a touch or a return to the window", async () => {
    wrap(<Refused />);
    await settle();
    await advance(60_000);
    await quietFor(RATE + 1);
    const quiet = reads;

    act(() => useWindowActivity.setState({ interactionAt: Date.now() }));
    await settle();
    expect(reads).toBe(quiet);

    act(() => useWindowActivity.setState({ visible: false, focused: false }));
    act(() => useWindowActivity.setState({ visible: true, focused: true }));
    await settle();
    expect(reads).toBe(quiet);
  });

  /** In a group only the refused part is left alone; the rest are re-read. */
  it("leaves a group's refused part alone and re-reads the rest", async () => {
    outage.on = true;
    try {
      wrap(<RecoveringFanout />);
      await settle();
      await advance(60_000);
      await quietFor(RATE + 1);
      const quiet = reads;

      act(() => useWindowActivity.setState({ interactionAt: Date.now() }));
      await settle();
      expect(reads).toBe(quiet + 1);

      act(() => useWindowActivity.setState({ visible: false, focused: false }));
      act(() => useWindowActivity.setState({ visible: true, focused: true }));
      await settle();
      expect(reads).toBe(quiet + 2);
    } finally {
      outage.on = false;
    }
  });
});

describe("a read that answers again after a refusal", () => {
  afterEach(() => {
    outage.on = false;
  });

  /**
   * The answer after an outage is the one from before it, so React Query
   * hands back the same object and the recovery counted as one more
   * identical read: the list stayed at the cap it had backed off to while
   * refused, over a read that had just come back.
   */
  it("comes back up to rate even when the answer has not changed", async () => {
    wrap(<Recovering />);
    await settle();
    const answered = await outageThenAnswer();

    await advance(RATE * 3);
    expect(reads - answered).toBeGreaterThanOrEqual(2);
  });

  /** The same for a group, where the refusal was one part's. */
  it("brings a group back up to rate when its refused part answers again", async () => {
    wrap(<RecoveringFanout />);
    await settle();
    const answered = await outageThenAnswer();

    await advance(RATE * 3);
    expect(reads - answered).toBeGreaterThanOrEqual(4);
  });
});

describe("one question asked of several namespaces", () => {
  /**
   * Would put the fan-out's whole cost back. A page reading four namespaces
   * at the fast rate is four requests a second, and the one rule that stops
   * an idle screen paying it is the one a group had no way to apply.
   */
  it("goes quiet when every part has stopped changing", async () => {
    wrap(<Fanout />);
    await settle();
    for (let round = 0; round <= BACKOFF.steadyAfter; round++) {
      await advance(RATE * 2);
    }
    expect(screen.getByText("polled less often")).toBeInTheDocument();

    const settled = reads;
    // A minute of two queries at the base rate is sixty reads. Backed off,
    // it is a handful — the interval is still climbing to the cap.
    await advance(BACKOFF.cap * 2);
    expect(reads - settled).toBeLessThan(10);
  });

  /**
   * Would be the worse failure of the two: a scope where one namespace is
   * quiet and one is on fire is exactly when the reader is watching, and the
   * join is not steady while any part of it is still moving.
   */
  it("stays at full rate while one part is still moving", async () => {
    wrap(<Fanout moving />);
    await settle();
    for (let round = 0; round <= BACKOFF.steadyAfter; round++) {
      await advance(RATE * 2);
    }
    expect(screen.getByText("polling")).toBeInTheDocument();
    expect(screen.queryByText("polled less often")).not.toBeInTheDocument();
  });

  /**
   * Would put back the one shape where counting arrivals rather than rounds
   * shows: at the scope limit, three quiet parts reach `steadyAfter` on their
   * own in the gap between two answers from a fourth that is changing every
   * poll. The rate then flipped between 1s and 2s once a second and the badge
   * over moving data flipped between "polling" and "slowed" with it — both
   * invisible to an assertion made after the round has finished, which is why
   * every interval the group holds is recorded.
   */
  it("never slows a group at the scope limit while one part keeps changing", async () => {
    const held: Array<number | false> = [];
    wrap(
      <Fanout
        parts={SCOPE_LIMIT}
        moving
        refresh="fast"
        stagger={10}
        onInterval={(everyMs) => {
          held.push(everyMs);
        }}
      />
    );
    for (let round = 0; round <= BACKOFF.steadyAfter * 2; round++) {
      await advance(REFRESH_INTERVALS.fast);
    }

    expect([...new Set(held)]).toEqual([REFRESH_INTERVALS.fast]);
    expect(screen.queryByText("polled less often")).not.toBeInTheDocument();
  });

  /**
   * The promise the whole licence to back off rests on, for the one shape
   * that cannot keep it query by query: a fan-out switches React Query's own
   * focus refetch off precisely because it is a fan-out, so nothing but the
   * group is left to re-read it.
   */
  it("re-reads every part on the way back to the window", async () => {
    wrap(<Fanout />);
    await settle();

    act(() => {
      useWindowActivity.setState({ visible: false, focused: false });
    });
    await advance(RATE * 5);
    const whileHidden = reads;

    act(() => {
      useWindowActivity.setState({ visible: true, focused: true });
    });
    await settle();
    expect(reads).toBe(whileHidden + 2);
  });

  /**
   * A group that has gone quiet is a conclusion about a still screen, and a
   * reader clicking about in one is evidence against it. Without this, an
   * events page fanned out over four namespaces stayed at the 30s cap for as
   * long as the reader kept it open.
   */
  it("comes back up to rate the moment the reader touches the window", async () => {
    wrap(<Fanout />);
    await settle();
    for (let round = 0; round <= BACKOFF.steadyAfter; round++) {
      await advance(RATE * 2);
    }
    expect(screen.getByText("polled less often")).toBeInTheDocument();

    act(() => {
      useWindowActivity.setState({ interactionAt: Date.now() });
    });
    await settle();
    expect(screen.getByText("polling")).toBeInTheDocument();
  });
});

describe("a read with nothing yet to show", () => {
  function Waiting({ answer }: { answer: Promise<string> }) {
    const { freshness } = useLiveQuery<string>({
      queryKey: ["waiting"],
      queryFn: () => answer,
      refresh: "resourceList",
    });
    return (
      <span data-testid="since">
        {freshness.waitingSince === null ? "none" : "waiting"}
      </span>
    );
  }

  /**
   * The moment a skeleton became one is what lets a surface say how long it
   * has been, and it has to clear the instant there is something to show:
   * a "still reading" over rows that arrived is the lie in the other
   * direction.
   */
  it("records when the wait began and forgets it once something arrived", async () => {
    let resolve: (value: string) => void = () => {};
    const answer = new Promise<string>((done) => {
      resolve = done;
    });
    wrap(<Waiting answer={answer} />);
    await settle();
    expect(screen.getByTestId("since")).toHaveTextContent("waiting");

    resolve("here");
    await settle();
    expect(screen.getByTestId("since")).toHaveTextContent("none");
  });
});

describe("a re-read that the cluster does not answer", () => {
  let answer: (value: string) => void = () => {};
  function Late() {
    const { data, freshness } = useLiveQuery<string>({
      queryKey: ["late"],
      queryFn: () => {
        reads++;
        if (reads === 1) return Promise.resolve("first");
        return new Promise<string>((resolve) => (answer = resolve));
      },
      refresh: "resourceList",
      staleTime: 0,
    });
    return (
      <>
        <span data-testid="data">{data}</span>
        <DataFreshness
          dataUpdatedAt={freshness.dataUpdatedAt}
          slowRead={freshness.slowRead}
        />
      </>
    );
  }

  /**
   * One list sat out the whole minute while the page went on saying
   * "polling" over the last answer. Fails if the badge does not turn once a
   * re-read waits past the slow-read grace, or keeps saying so after the
   * answer lands.
   */
  it("says it is still reading once a re-read waits past the grace, and not after it answers", async () => {
    const { SLOW_READ_MS } = await import("@/lib/read-deadline");
    wrap(<Late />);
    await settle();
    expect(screen.getByTestId("data")).toHaveTextContent("first");

    await advance(RATE + SLOW_READ_MS - 500);
    expect(screen.getByText("polling")).toBeInTheDocument();
    await advance(1_000);
    expect(screen.getByText("still reading")).toBeInTheDocument();
    expect(screen.getByTestId("data")).toHaveTextContent("first");

    await act(async () => answer("second"));
    await settle();
    expect(screen.getByTestId("data")).toHaveTextContent("second");
    expect(screen.queryByText("still reading")).not.toBeInTheDocument();
  });
});

describe("a cluster that is down while the reader is still at the screen", () => {
  let renders = 0;
  function Down() {
    renders++;
    useLiveQuery<string>({
      queryKey: ["down"],
      queryFn: async () => {
        reads++;
        throw new Error(
          "Kubernetes API error: <html><title>502 Bad Gateway</title></html>"
        );
      },
      refresh: "resourceList",
      staleTime: 0,
    });
    return null;
  }

  function Steady() {
    renders++;
    useLiveQuery<string>({
      queryKey: ["steady"],
      queryFn: async () => {
        reads++;
        return "same";
      },
      refresh: "resourceList",
      staleTime: 0,
    });
    return null;
  }

  beforeEach(() => {
    renders = 0;
  });

  /**
   * Every touch woke a failing read back to the two-second rate and asked
   * again: the API answered 502 for minutes and the Pods list was asked,
   * and drawn, every two seconds while the pointer moved. That was the stall
   * count climbing to 143 with no click.
   */
  it("keeps backing off a failing read while the pointer moves", async () => {
    wrap(<Down />);
    await settle();
    for (let second = 0; second < 60; second++) {
      act(() => useWindowActivity.setState({ interactionAt: Date.now() }));
      await advance(1000);
    }

    expect(reads).toBeGreaterThan(BACKOFF.steadyAfter);
    expect(reads).toBeLessThan(60_000 / RATE / 2);
  });

  /**
   * A poll drew its page when it started, when it answered, and once more to
   * count the answer as unchanged: three renders of a whole list for nothing.
   */
  it("draws its screen once for a poll that answered the same", async () => {
    wrap(<Steady />);
    await settle();
    await advance(5 * 60_000);
    const before = { reads, renders };

    await advance(BACKOFF.cap);

    expect(reads - before.reads).toBe(1);
    expect(renders - before.renders).toBe(1);
  });
});

describe("an answer that says when it stops being true", () => {
  function Turning({ at }: { at: number }) {
    useLiveQuery<{ turnsAt: string | null }>({
      queryKey: ["turning"],
      queryFn: async () => {
        reads++;
        return { turnsAt: reads === 1 ? new Date(at).toISOString() : null };
      },
      refresh: "unserved",
      staleTime: 0,
      changesAt: (answer) => answer.turnsAt,
    });
    return null;
  }

  /**
   * Sam's Overview turned amber six seconds after the pod's own page, on its
   * next poll. Fails if a query whose answer names the moment it turns is
   * not read again at that moment, or is read before it.
   */
  it("is read again the moment it turns, not on its next poll", async () => {
    wrap(<Turning at={Date.now() + 5_000} />);
    await settle();
    expect(reads).toBe(1);

    await advance(4_999);
    expect(reads).toBe(1);
    await advance(1);
    expect(reads).toBe(2);
  });
  /** Fails if a read that answered nothing at all throws from the turn time it never named, taking its page down with it. */
  it("draws on when a read answers with nothing", async () => {
    function Nothing() {
      useLiveQuery<{ turnsAt: string | null } | null>({
        queryKey: ["nothing"],
        queryFn: async () => null,
        refresh: "unserved",
        changesAt: (answer) => answer!.turnsAt,
      });
      return <p>drawn</p>;
    }
    wrap(<Nothing />);
    await settle();
    expect(screen.getByText("drawn")).toBeInTheDocument();
  });
});

describe("a read that failed and is being tried again", () => {
  function Retried({ group = false }: { group?: boolean }) {
    const options = {
      queryKey: ["retried"],
      queryFn: async () => {
        reads++;
        if (reads === 1) return "first";
        throw new Error("etcdserver: request timed out");
      },
      staleTime: 0,
      retry: 3,
      retryDelay: 5_000,
    };
    const one = useLiveQuery<string>({
      ...options,
      enabled: !group,
      refresh: "resourceList",
    });
    const many = useLiveQueries<string>({
      refresh: "resourceList",
      queries: group ? [options] : [],
    });
    const { freshness } = group ? many : one;
    return (
      <>
        <span data-testid="failure">{String(freshness.failure ?? "")}</span>
        <DataFreshness
          dataUpdatedAt={freshness.dataUpdatedAt}
          live
          stale={freshness.stale}
        />
      </>
    );
  }

  /**
   * A peek under a 500 drew a green "live" for six seconds while four reads
   * failed: React Query holds `success` through its retries. Fails if a read
   * that has failed once and is retrying still reads live.
   */
  it("reads as failing from its first failure, not live while it retries", async () => {
    wrap(<Retried />);
    await settle();
    expect(screen.getByText("live")).toBeInTheDocument();
    await advance(RATE + 100);
    expect(screen.getByText("read failing")).toBeInTheDocument();
    expect(screen.getByTestId("failure")).toHaveTextContent("etcdserver");
  });

  /** The same for a question asked of several namespaces. Fails if a retrying part leaves the group live. */
  it("reads as failing in a group whose part is retrying", async () => {
    wrap(<Retried group />);
    await settle();
    expect(screen.getByText("live")).toBeInTheDocument();
    await advance(RATE + 100);
    expect(screen.getByText("read failing")).toBeInTheDocument();
    expect(screen.getByTestId("failure")).toHaveTextContent("etcdserver");
  });
});
