import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import type { DeploymentInfo } from "@/generated/types";
import { queryKeys } from "@/lib/query-keys";
import { workloadStatus } from "@/lib/workload-status";
import { LOST_SIGHT_MS, SAYS_TONE, type Watch } from "@/lib/tell-me-when";
import { testQueryClient } from "@/test/render";
import { useClusterStore } from "@/stores/clusterStore";
import { useTellMeWhenStore } from "@/stores/tellMeWhenStore";
import { credentialsRenewed } from "@/lib/credentials";
import { LAG_WAIT_MS } from "@/lib/events";

const listeners: Record<
  string,
  Array<(event: { payload: unknown }) => void> | undefined
> = {};

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(
    async (event: string, handler: (e: { payload: unknown }) => void) => {
      (listeners[event] ??= []).push(handler);
      return () => {
        listeners[event] = listeners[event]?.filter((h) => h !== handler);
      };
    }
  ),
}));

vi.mock("@/lib/commands", () => ({
  commands: {
    startNodeDrain: vi.fn(async () => ({ drainId: "d1" })),
    nodeDrainActive: vi.fn(async () => true),
    nodeDrainSubscribed: vi.fn(async () => undefined),
    cancelNodeDrain: vi.fn(async () => undefined),
    subscribeObjectWatch: vi.fn(async () => "stream-1"),
    subscribeCustomObjectWatch: vi.fn(async () => "stream-2"),
    resourceWatchSubscribed: vi.fn(async () => undefined),
    unsubscribeResourceWatch: vi.fn(async () => undefined),
    listPortForwards: vi.fn(async () => [] as Array<{ id: string }>),
  },
}));

const notifyMock = vi.fn(async (_notice: unknown) => "delivered" as const);
vi.mock("@/lib/notify", () => ({
  notify: (notice: unknown) => notifyMock(notice),
}));

const toastMock = vi.fn();
vi.mock("@/components/ui/use-toast", () => ({
  useToast: () => ({ toast: toastMock }),
}));

import { commands } from "@/lib/commands";
import { useTellMeWhen } from "./useTellMeWhen";

function mount(client: QueryClient = testQueryClient()) {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return renderHook(() => useTellMeWhen(), { wrapper });
}

function emit(event: string, payload: unknown) {
  for (const handler of listeners[event] ?? []) handler({ payload });
}

/** As the backend sends it: the rollout verdict beside the counts it was read from. */
function deployment(updated: number, reason?: string): DeploymentInfo {
  return {
    rollout:
      updated < 3
        ? { state: "rollingOut", updated, desired: 3 }
        : { state: "ready" },
    replicas: { desired: 3, ready: 3, available: 3, updated },
    conditions: reason
      ? [
          {
            type: "Progressing",
            status: "True",
            reason,
            message: null,
            lastTransitionTime: null,
          },
        ]
      : [],
  } as DeploymentInfo;
}

// Started now, not at epoch: a day-old question expires on the first tick.
const rollout = (): Watch => ({
  id: "w-rollout",
  context: "prod",
  kind: "Deployment",
  namespace: "shop",
  name: "payments",
  ask: "rollout",
  startedAt: Date.now(),
  status: { state: "watching" },
  baseline: null,
});

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.clearAllMocks();
  vi.mocked(commands.subscribeObjectWatch).mockReset();
  for (const key of Object.keys(listeners)) delete listeners[key];
  useTellMeWhenStore.setState({ watches: [] });
  useClusterStore.setState({ currentContext: "prod", isConnected: true });
});

afterEach(() => {
  vi.useRealTimers();
});

async function armed(client?: QueryClient) {
  const hook = mount(client);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  await waitFor(() =>
    expect(commands.resourceWatchSubscribed).toHaveBeenCalledWith("stream-1")
  );
  return hook;
}

describe("a rollout being watched", () => {
  /** After a delayed Apply, the first event can already be the answer or belong to a newer workload. */
  it.each([
    ["original", 7, "payments rolled out"],
    [
      "replacement",
      7,
      "payments was replaced before its rollout could be confirmed",
    ],
    [
      "original",
      8,
      "payments changed again before its rollout could be confirmed",
    ],
  ] as const)(
    "notifies once for applied UID %s at generation %d",
    async (uid, generation, title) => {
      const watch: Watch = {
        ...rollout(),
        after: {
          action: "apply",
          replicas: null,
          generationBefore: null,
          askedAt: Date.now() - 70_000,
          applied: { uid: "original", generation: 7 },
        },
      };
      useTellMeWhenStore.setState({ watches: [watch] });
      const hook = await armed();
      try {
        const resource = {
          ...deployment(3),
          uid,
          generation,
          observedGeneration: generation,
        };
        act(() =>
          emit("resource-event", {
            stream_id: "stream-1",
            changes: [
              { op: "applied", resource },
              { op: "applied", resource },
            ],
            error: null,
          })
        );
        expect(notifyMock).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({ title })
        );
        expect(commands.unsubscribeResourceWatch).toHaveBeenCalledWith(
          "stream-1"
        );
      } finally {
        hook.unmount();
      }
    }
  );

  /** Twenty-two watch events are one rollout; a notification per event is the alerting this feature exists to not be. */
  it("gives exactly one notification for a rollout of twenty-two events", async () => {
    useTellMeWhenStore.setState({ watches: [rollout()] });
    const hook = await armed();

    const looks = [
      deployment(1),
      ...Array.from({ length: 20 }, (_, i) => deployment(1 + (i % 3))),
      deployment(3, "NewReplicaSetAvailable"),
    ];
    for (const look of looks) {
      act(() =>
        emit("resource-event", {
          stream_id: "stream-1",
          changes: [{ op: "applied", resource: look }],
          error: null,
        })
      );
    }
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });

    expect(notifyMock).toHaveBeenCalledTimes(1);
    expect(notifyMock).toHaveBeenCalledWith({
      title: "payments rolled out",
      body: "",
    });
    const watch = useTellMeWhenStore.getState().watches[0];
    expect(watch.status.state).toBe("done");
    expect(commands.unsubscribeResourceWatch).toHaveBeenCalledWith("stream-1");
    hook.unmount();
  });

  /**
   * Dana asked about a Deployment that was already rolled out and saw
   * nothing happen: the answer waited out the quiet window another answer
   * had opened. Fails if an answer on the first look waits behind it.
   */
  it("answers a watch on a settled Deployment at once, even just after another answer", async () => {
    useTellMeWhenStore.setState({ watches: [rollout()] });
    const hook = await armed();
    for (const look of [deployment(1), deployment(3, "NewReplicaSetAvailable")])
      act(() =>
        emit("resource-event", {
          stream_id: "stream-1",
          changes: [{ op: "applied", resource: look }],
          error: null,
        })
      );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_000);
    });
    expect(notifyMock).toHaveBeenCalledTimes(1);

    act(() =>
      useTellMeWhenStore.setState((state) => ({
        watches: [
          ...state.watches,
          { ...rollout(), id: "w-cart", name: "cart" },
        ],
      }))
    );
    await waitFor(() =>
      expect(commands.resourceWatchSubscribed).toHaveBeenCalledTimes(2)
    );
    act(() =>
      emit("resource-event", {
        stream_id: "stream-1",
        changes: [
          { op: "applied", resource: deployment(3, "NewReplicaSetAvailable") },
        ],
        error: null,
      })
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(notifyMock).toHaveBeenCalledTimes(2);
    expect(notifyMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        title: "cart was already rolled out: no rollout is under way",
      })
    );
    hook.unmount();
  });

  /** The button went back to "Tell me when" ten seconds before anything said why, while the peek beside it still read Progressing: a stall looked like a dropped watch. Dana then read "rollout failed" in the toast beside "Stalled" in the peek. Fails with the old ten-second window, without the invalidation, or with a second word for the state. */
  it("says a stalled rollout within a second of the watch ending, and has the peek read it again", async () => {
    const client = testQueryClient();
    const key = queryKeys.detail("Deployment", "shop", "payments");
    client.setQueryData(key, deployment(1));
    useTellMeWhenStore.setState({ watches: [rollout()] });
    const hook = await armed(client);

    const message = 'ReplicaSet "payments-7c" has timed out progressing.';
    const stalled = {
      ...deployment(1),
      rollout: { state: "stalled", message, serving: 2 },
    } as DeploymentInfo;
    for (const look of [deployment(1), stalled]) {
      act(() =>
        emit("resource-event", {
          stream_id: "stream-1",
          changes: [{ op: "applied", resource: look }],
          error: null,
        })
      );
    }

    expect(useTellMeWhenStore.getState().watches[0].status.state).toBe("done");
    expect(client.getQueryState(key)?.isInvalidated).toBe(true);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(workloadStatus(stalled.rollout)).toBe("Stalled");
    expect(notifyMock).toHaveBeenCalledWith({
      title: "payments rollout stalled",
      body: `ProgressDeadlineExceeded: ${message}`,
    });
    hook.unmount();
  });

  /** A stream that dropped and never came back would otherwise leave the row reading "watching" for a day. */
  it("reports losing sight after two minutes without the stream, and not before", async () => {
    useTellMeWhenStore.setState({ watches: [rollout()] });
    const hook = await armed();

    act(() =>
      emit("resource-event", {
        stream_id: "stream-1",
        changes: [{ op: "failed", resource: null }],
        error: "watch: connection reset",
      })
    );
    expect(useTellMeWhenStore.getState().watches[0].status.state).toBe("lost");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(LOST_SIGHT_MS - 1_000);
    });
    expect(notifyMock).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000 + 10_000);
    });
    expect(notifyMock).toHaveBeenCalledTimes(1);
    expect(notifyMock).toHaveBeenCalledWith({
      title: "Lost sight of payments",
      body: "",
    });
    hook.unmount();
  });

  it("goes back to watching when the stream recovers inside the two minutes", async () => {
    useTellMeWhenStore.setState({ watches: [rollout()] });
    const hook = await armed();

    act(() =>
      emit("resource-event", {
        stream_id: "stream-1",
        changes: [{ op: "failed", resource: null }],
        error: "watch: connection reset",
      })
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    act(() =>
      emit("resource-event", {
        stream_id: "stream-1",
        changes: [{ op: "applied", resource: deployment(1) }],
        error: null,
      })
    );
    expect(useTellMeWhenStore.getState().watches[0].status.state).toBe(
      "watching"
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(LOST_SIGHT_MS + 10_000);
    });
    expect(notifyMock).not.toHaveBeenCalled();
    hook.unmount();
  });

  /** The cluster can refuse the subscribe outright — a 403, or an API it cannot reach. That stream never opens, and a "could not look" is reported the way a dropped one is, not left reading "watching". Fails if the catch swallows it. */
  it("marks a watch lost when the subscribe is refused and never opens", async () => {
    vi.mocked(commands.subscribeObjectWatch).mockRejectedValueOnce(
      new Error("watch: forbidden")
    );
    useTellMeWhenStore.setState({ watches: [rollout()] });
    const hook = mount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    await waitFor(() =>
      expect(useTellMeWhenStore.getState().watches[0].status.state).toBe("lost")
    );
    hook.unmount();
  });
});

function markerOnly() {
  emit("resource-event", {
    stream_id: "stream-1",
    changes: [{ op: "restarted", resource: null }],
    error: null,
  });
}

function failedOnce() {
  emit("resource-event", {
    stream_id: "stream-1",
    changes: [{ op: "failed", resource: null }],
    error: "list: forbidden",
  });
}

describe("a watch whose list keeps failing", () => {
  /** kube sends `restarted` before every retry of a refused list and `failed` once per streak; taking the marker for an answer put the row back on "watching" and cancelled the lost-sight notice. */
  it("stays lost through the retry markers and reports losing sight", async () => {
    useTellMeWhenStore.setState({ watches: [rollout()] });
    const hook = await armed();

    act(() => failedOnce());
    for (let i = 0; i < 5; i += 1) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(4_000);
      });
      act(() => markerOnly());
    }
    expect(useTellMeWhenStore.getState().watches[0].status.state).toBe("lost");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(LOST_SIGHT_MS);
    });
    expect(notifyMock).toHaveBeenCalledWith({
      title: "Lost sight of payments",
      body: "",
    });
    hook.unmount();
  });

  /** An action's deadline reached while the list is refused is a window nobody watched, not one where nothing happened; the marker made it say "timed out". */
  it("says it lost sight, not that time ran out, when the deadline passes", async () => {
    useTellMeWhenStore.setState({
      watches: [{ ...rollout(), deadline: Date.now() + 60_000 }],
    });
    const hook = await armed();

    act(() => failedOnce());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4_000);
    });
    act(() => markerOnly());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(70_000);
    });
    const status = useTellMeWhenStore.getState().watches[0].status;
    expect(status.state === "done" && status.verdict.says).toBe("lostSight");
    hook.unmount();
  });
});

describe("a credential renewal under an open watch", () => {
  const firstLook = () =>
    act(() =>
      emit("resource-event", {
        stream_id: "stream-1",
        changes: [{ op: "applied", resource: deployment(1) }],
        error: null,
      })
    );

  /**
   * The stream was opened on the client of that moment, and a renewal swaps
   * the context's client: the old token dies, the stream's next re-watch is
   * refused, and a day-long ask ends as "lost sight". Fails if the renewal
   * does not move the stream to the new client, or reports the move as lost.
   */
  it("moves the stream to the renewed client and answers from it", async () => {
    useTellMeWhenStore.setState({ watches: [rollout()] });
    const hook = await armed();
    firstLook();
    vi.mocked(commands.subscribeObjectWatch).mockResolvedValueOnce("stream-3");

    act(() => credentialsRenewed());

    await waitFor(() =>
      expect(commands.resourceWatchSubscribed).toHaveBeenCalledWith("stream-3")
    );
    expect(commands.unsubscribeResourceWatch).toHaveBeenCalledWith("stream-1");
    expect(useTellMeWhenStore.getState().watches[0].status.state).toBe(
      "watching"
    );

    act(() =>
      emit("resource-event", {
        stream_id: "stream-3",
        changes: [
          { op: "restarted", resource: null },
          { op: "applied", resource: deployment(3, "NewReplicaSetAvailable") },
          { op: "synced", resource: null },
        ],
        error: null,
      })
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(notifyMock).toHaveBeenCalledWith({
      title: "payments rolled out",
      body: "",
    });
    hook.unmount();
  });

  /** Fails if a list change after a renewal reopens every stream again. */
  it("moves each stream once per renewal", async () => {
    useTellMeWhenStore.setState({ watches: [rollout()] });
    const hook = await armed();
    firstLook();
    vi.mocked(commands.subscribeObjectWatch).mockResolvedValueOnce("stream-3");
    act(() => credentialsRenewed());
    await waitFor(() =>
      expect(commands.resourceWatchSubscribed).toHaveBeenCalledWith("stream-3")
    );

    act(() =>
      useTellMeWhenStore.setState((s) => ({
        watches: [...s.watches, { ...rollout(), id: "w-other", name: "cart" }],
      }))
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(commands.unsubscribeResourceWatch).not.toHaveBeenCalledWith(
      "stream-3"
    );
    expect(commands.subscribeObjectWatch).toHaveBeenCalledTimes(3);
    hook.unmount();
  });
});

describe("the event bridge falling behind", () => {
  /** The dropped batch can be the one that answered; without a fresh look the row reads "watching" and the answer never comes. Fails if the lag is ignored. */
  it("looks again from a fresh list and answers from it", async () => {
    useTellMeWhenStore.setState({ watches: [rollout()] });
    const hook = await armed();
    act(() =>
      emit("resource-event", {
        stream_id: "stream-1",
        changes: [{ op: "applied", resource: deployment(1) }],
        error: null,
      })
    );
    vi.mocked(commands.subscribeObjectWatch).mockResolvedValueOnce("stream-3");

    act(() => emit("event-bridge-lagged", { missed: 1200 }));
    expect(useTellMeWhenStore.getState().watches[0].status.state).toBe("lost");
    await waitFor(() =>
      expect(commands.resourceWatchSubscribed).toHaveBeenCalledWith("stream-3")
    );
    expect(commands.unsubscribeResourceWatch).toHaveBeenCalledWith("stream-1");

    act(() =>
      emit("resource-event", {
        stream_id: "stream-3",
        changes: [
          { op: "restarted", resource: null },
          {
            op: "applied",
            resource: deployment(3, "NewReplicaSetAvailable"),
          },
          { op: "synced", resource: null },
        ],
        error: null,
      })
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(notifyMock).toHaveBeenCalledWith({
      title: "payments rolled out",
      body: "",
    });
    hook.unmount();
  });

  /**
   * Each notice opened every ask's stream again at once. Fails if an ask
   * whose notice follows another is not lost at once, or is listed again
   * before the wait is up.
   */
  it("waits before listing again when one notice follows another", async () => {
    useTellMeWhenStore.setState({ watches: [rollout()] });
    const hook = await armed();
    const listed = vi.mocked(commands.subscribeObjectWatch);
    listed.mockResolvedValueOnce("stream-3").mockResolvedValueOnce("stream-4");
    act(() => emit("event-bridge-lagged", { missed: 1200 }));
    await waitFor(() =>
      expect(commands.resourceWatchSubscribed).toHaveBeenCalledWith("stream-3")
    );
    const before = listed.mock.calls.length;

    act(() => emit("event-bridge-lagged", { missed: 40 }));
    expect(useTellMeWhenStore.getState().watches[0].status.state).toBe("lost");
    expect(commands.unsubscribeResourceWatch).toHaveBeenCalledWith("stream-3");
    await act(() => vi.advanceTimersByTimeAsync(LAG_WAIT_MS - 1));
    expect(listed).toHaveBeenCalledTimes(before);
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(listed).toHaveBeenCalledTimes(before + 1);
    hook.unmount();
  });

  /** The dropped batch can be the `deleted`, and a list selected by name says so only by coming back empty — in two batches when a burst splits it. Read as "watching", the row waited a day for an object already gone. */
  it("says the object is gone when the fresh list comes back without it", async () => {
    useTellMeWhenStore.setState({ watches: [rollout()] });
    const hook = await armed();
    vi.mocked(commands.subscribeObjectWatch).mockResolvedValueOnce("stream-3");

    act(() => emit("event-bridge-lagged", { missed: 1200 }));
    await waitFor(() =>
      expect(commands.resourceWatchSubscribed).toHaveBeenCalledWith("stream-3")
    );
    act(() =>
      emit("resource-event", {
        stream_id: "stream-3",
        changes: [{ op: "restarted", resource: null }],
        error: null,
      })
    );
    act(() =>
      emit("resource-event", {
        stream_id: "stream-3",
        changes: [{ op: "synced", resource: null }],
        error: null,
      })
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });

    const status = useTellMeWhenStore.getState().watches[0].status;
    expect(status.state === "done" && status.verdict.says).toBe("gone");
    expect(notifyMock).toHaveBeenCalledWith({
      title: "payments is gone",
      body: "",
    });
    hook.unmount();
  });

  /** A watch already lost when the lag lands keeps its clock; dropping the timer with the old stream left it lost and never reported. */
  it("still reports a watch that was already lost when the lag landed", async () => {
    useTellMeWhenStore.setState({ watches: [rollout()] });
    const hook = await armed();
    act(() => failedOnce());
    vi.mocked(commands.subscribeObjectWatch).mockResolvedValueOnce("stream-3");

    act(() => emit("event-bridge-lagged", { missed: 1200 }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(LOST_SIGHT_MS + 10_000);
    });
    expect(notifyMock).toHaveBeenCalledWith({
      title: "Lost sight of payments",
      body: "",
    });
    hook.unmount();
  });
});

const drainWatch = (): Watch => ({
  ...rollout(),
  id: "w-drain",
  sessionId: "d1",
  kind: "Node",
  namespace: null,
  name: "node-7",
  ask: "drain",
});

const forwardWatch = (): Watch => ({
  ...rollout(),
  id: "w-fwd",
  kind: "PortForward",
  ask: "forwardAlive",
  sessionId: "pf-9",
});

async function mounted() {
  const hook = mount();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  return hook;
}

describe("a drain or a forward when the event bridge falls behind", () => {
  /** A successful Stop may keep the only final report out of both the dialog and its reminder. */
  it("ends only the lost drain's reminder without lag and accepts a late correction", async () => {
    const { startDrain, stopDrainByKey, drainKey, ENDING_GRACE_MS } =
      await import("@/stores/drainStore");
    useClusterStore.setState({ sessionId: "s1" });
    useTellMeWhenStore.setState({
      watches: [
        drainWatch(),
        { ...drainWatch(), id: "other", sessionId: "d2" },
      ],
    });
    const hook = await mounted();
    await act(async () => {
      await startDrain(
        "prod",
        "node-7",
        {
          ignoreDaemonsets: true,
          evictUnmanagedPods: false,
          evictPodsWithEmptydir: false,
        },
        "s1"
      );
      await stopDrainByKey(drainKey("prod", "node-7"));
      await vi.advanceTimersByTimeAsync(ENDING_GRACE_MS);
    });
    const states = () =>
      useTellMeWhenStore.getState().watches.map((w) => w.status);
    expect(states()).toMatchObject([
      { state: "done", verdict: { says: "lostSight" } },
      { state: "watching" },
    ]);
    expect(notifyMock).toHaveBeenCalledWith({
      title: "prod · Lost sight of node-7",
      body: "",
    });
    act(() =>
      emit("drain-finished", {
        drain_id: "d1",
        node: "node-7",
        outcome: "cancelled",
        report: { refused: [] },
        message: null,
      })
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(states()).toMatchObject([
      { state: "done", verdict: { says: "drainCancelled" } },
      { state: "watching" },
    ]);
    expect(notifyMock).toHaveBeenCalledTimes(2);
    expect(notifyMock).toHaveBeenLastCalledWith({
      title: "prod · node-7 drain cancelled",
      body: "",
    });
    act(() =>
      emit("drain-finished", {
        drain_id: "d1",
        node: "node-7",
        outcome: "cancelled",
        report: { refused: [] },
        message: null,
      })
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(notifyMock).toHaveBeenCalledTimes(2);
    hook.unmount();
  });

  /** A namesake node on another cluster, or a previous attempt, reports a different drain id. */
  it("does not revive or finish a different drain of the same node", async () => {
    useTellMeWhenStore.setState({ watches: [drainWatch()] });
    const hook = await mounted();
    act(() => emit("event-bridge-lagged", { missed: 1 }));
    act(() =>
      emit("drain-progress", {
        drain_id: "old",
        node: "node-7",
        attempt: 2,
        report: { refused: [] },
      })
    );
    expect
      .soft(useTellMeWhenStore.getState().watches[0].status.state)
      .toBe("lost");
    act(() =>
      emit("drain-finished", {
        drain_id: "old",
        node: "node-7",
        outcome: "drained",
        report: { refused: [] },
        message: null,
      })
    );
    expect
      .soft(useTellMeWhenStore.getState().watches[0].status.state)
      .toBe("lost");
    act(() =>
      emit("drain-finished", {
        drain_id: "d1",
        node: "node-7",
        outcome: "cancelled",
        report: { refused: [] },
        message: null,
      })
    );
    expect(useTellMeWhenStore.getState().watches[0].status).toMatchObject({
      state: "done",
      verdict: { says: "drainCancelled" },
    });
    hook.unmount();
  });
  /** The lag can drop `drain-finished`, and a drain cannot be asked again; left on "watching", the row waited a day for an answer already thrown away. Fails if the lag skips Node watches. */
  it("loses sight of a drain and says so when it is not heard from again", async () => {
    useTellMeWhenStore.setState({ watches: [drainWatch()] });
    const hook = await mounted();

    act(() => emit("event-bridge-lagged", { missed: 1200 }));
    expect(useTellMeWhenStore.getState().watches[0].status.state).toBe("lost");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(LOST_SIGHT_MS + 10_000);
    });
    expect(notifyMock).toHaveBeenCalledWith({
      title: "prod · Lost sight of node-7",
      body: "",
    });
    hook.unmount();
  });

  /** A drain still running reports progress every few seconds; that report is the proof the lag hid nothing, and without it every drain across a lag would claim it was lost. */
  it("goes back to watching a drain when its next progress report arrives", async () => {
    useTellMeWhenStore.setState({ watches: [drainWatch()] });
    const hook = await mounted();

    act(() => emit("event-bridge-lagged", { missed: 1200 }));
    act(() =>
      emit("drain-progress", {
        drain_id: "d1",
        node: "node-7",
        attempt: 3,
        report: { refused: [] },
      })
    );
    expect(useTellMeWhenStore.getState().watches[0].status.state).toBe(
      "watching"
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(LOST_SIGHT_MS + 10_000);
    });
    expect(notifyMock).not.toHaveBeenCalled();
    hook.unmount();
  });

  /** A dropped `stopped` left the row watching a forward that had already died; the backend's list of forwards is the second look. Fails if the lag skips PortForward watches. */
  it("says a forward died when the list after the lag no longer has it", async () => {
    vi.mocked(commands.listPortForwards).mockResolvedValueOnce([]);
    useTellMeWhenStore.setState({ watches: [forwardWatch()] });
    const hook = await mounted();

    act(() => emit("event-bridge-lagged", { missed: 1200 }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    const status = useTellMeWhenStore.getState().watches[0].status;
    expect(status.state === "done" && status.verdict.says).toBe("forwardDied");
    hook.unmount();
  });

  /** The other half: a forward the list still has is alive, and must not be called dead because a lag happened near it. */
  it("keeps watching a forward the list after the lag still has", async () => {
    vi.mocked(commands.listPortForwards).mockResolvedValueOnce([
      { id: "pf-9" },
    ] as never);
    useTellMeWhenStore.setState({ watches: [forwardWatch()] });
    const hook = await mounted();

    act(() => emit("event-bridge-lagged", { missed: 1200 }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(commands.listPortForwards).toHaveBeenCalled();
    expect(useTellMeWhenStore.getState().watches[0].status.state).toBe(
      "watching"
    );
    expect(notifyMock).not.toHaveBeenCalled();
    hook.unmount();
  });
});

describe("questions the cluster does not answer through a watch", () => {
  /** An interrupted cordon has no Pod to carry its missing reply. */
  it.each([true, false])(
    "distinguishes an interrupted cordon from a stop before dispatch, unanswered %s",
    async (cordonUnanswered) => {
      useTellMeWhenStore.setState({ watches: [drainWatch()] });
      const hook = await mounted();
      act(() =>
        emit("drain-finished", {
          drain_id: "d1",
          node: "node-7",
          outcome: "cancelled",
          report: { refused: [], cordonUnanswered },
          message: null,
        })
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      expect(useTellMeWhenStore.getState().watches[0].status).toMatchObject({
        state: "done",
        verdict: {
          says: cordonUnanswered
            ? "drainCancelledUnanswered"
            : "drainCancelled",
        },
      });
      expect(notifyMock).toHaveBeenCalledExactlyOnceWith({
        title: cordonUnanswered
          ? "prod · node-7 drain cancelled. Check the node before draining again."
          : "prod · node-7 drain cancelled",
        body: "",
      });
      hook.unmount();
    }
  );

  /** A dropped write response is no reason to retry an eviction from a desktop notification. */
  it.each([
    ["unanswered", "drainUnanswered", "node-7 drain outcome unknown"],
    ["cancelled", "drainCancelledUnanswered", "node-7 drain cancelled"],
  ] as const)(
    "keeps the %s drain reminder neutral when an eviction has no reply",
    async (outcome, says, title) => {
      useTellMeWhenStore.setState({ watches: [drainWatch()] });
      const hook = await mounted();
      act(() =>
        emit("drain-finished", {
          drain_id: "d1",
          node: "node-7",
          outcome,
          message: null,
          report: {
            refused: [
              {
                namespace: "shop",
                name: "cart",
                refusal: "unanswered",
                message: "gateway returned 503",
              },
            ],
          },
        })
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      expect(useTellMeWhenStore.getState().watches[0].status).toMatchObject({
        state: "done",
        verdict: { says, detail: "gateway returned 503" },
      });
      expect(SAYS_TONE[says]).toBe("bg-fg-fnt");
      expect(notifyMock).toHaveBeenCalledWith({
        title: `prod · ${title}. Check the node before draining again.`,
        body: "gateway returned 503",
      });
      hook.unmount();
    }
  );

  it("answers a drain from the drain's own ending", async () => {
    useTellMeWhenStore.setState({
      watches: [
        {
          ...rollout(),
          id: "w-drain",
          sessionId: "d1",
          kind: "Node",
          namespace: null,
          name: "node-7",
          ask: "drain",
        },
      ],
    });
    const hook = mount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    act(() =>
      emit("drain-finished", {
        drain_id: "d1",
        node: "node-7",
        outcome: "failed",
        report: { refused: [] },
        message: "pod shop/payments-0 would not be evicted",
      })
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(notifyMock).toHaveBeenCalledWith({
      title: "prod · node-7 drain broke",
      body: "pod shop/payments-0 would not be evicted",
    });
    expect(commands.subscribeObjectWatch).not.toHaveBeenCalled();
    hook.unmount();
  });

  /**
   * Stopped and cancelled are not failures — the node would not empty, or the
   * reader stopped it. Folding them into `drainFailed` painted an expected
   * ending red; each keeps its own verdict. Fails if DRAIN_SAYS collapses them.
   */
  it.each([
    ["stopped", "prod · node-7 drain stopped"] as const,
    ["cancelled", "prod · node-7 drain cancelled"] as const,
  ])(
    "says a %s drain in its own words, not as a failure",
    async (outcome, title) => {
      useTellMeWhenStore.setState({
        watches: [
          {
            ...rollout(),
            id: "w-drain",
            sessionId: "d1",
            kind: "Node",
            namespace: null,
            name: "node-7",
            ask: "drain",
          },
        ],
      });
      const hook = mount();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      act(() =>
        emit("drain-finished", {
          drain_id: "d1",
          node: "node-7",
          outcome,
          report: { refused: [] },
          message: null,
        })
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      expect(notifyMock).toHaveBeenCalledWith({ title, body: "" });
      hook.unmount();
    }
  );

  /**
   * The drain runs on the backend regardless of which cluster is on screen,
   * and its finished event carries no context. Filtering the watch by the
   * shown context dropped the answer after a switch. Fails if that filter
   * comes back.
   */
  it("settles a drain watched on another context after the reader switched away", async () => {
    // The reader has already switched to "staging"; the drain runs on the
    // "prod" watch. A filter by the shown context would drop it.
    useClusterStore.setState({ currentContext: "staging" });
    useTellMeWhenStore.setState({
      watches: [
        {
          ...rollout(),
          id: "w-drain",
          sessionId: "d1",
          context: "prod",
          kind: "Node",
          namespace: null,
          name: "node-7",
          ask: "drain",
        },
      ],
    });
    const hook = mount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    act(() =>
      emit("drain-finished", {
        drain_id: "d1",
        node: "node-7",
        outcome: "drained",
        report: { refused: [] },
        message: null,
      })
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(notifyMock).toHaveBeenCalledWith({
      title: "prod · node-7 is drained",
      body: "",
    });
    expect(toastMock).toHaveBeenCalledWith(
      expect.objectContaining({ title: "prod · node-7 is drained" })
    );
    expect(toastMock.mock.calls[0][0].action).toBeUndefined();
    hook.unmount();
  });

  /** The window and the desktop both receive the drain's context, including in a batch. */
  it.each([false, true])(
    "masks a signed context in drain notifications, batched %s",
    async (batch) => {
      const context = "https://demo.invalid/shop?signature=example";
      const expected =
        "https://demo.invalid/shop?signature=… · node-7 is drained";
      useTellMeWhenStore.setState({
        watches: [
          { ...drainWatch(), context },
          ...(batch
            ? [
                {
                  ...drainWatch(),
                  context: "second",
                  id: "another",
                  sessionId: "d2",
                },
              ]
            : []),
        ],
      });
      const hook = await mounted();
      try {
        act(() => {
          for (const id of batch ? ["d1", "d2"] : ["d1"])
            emit("drain-finished", {
              drain_id: id,
              node: "node-7",
              outcome: "drained",
              report: { refused: [] },
              message: null,
            });
        });
        await act(async () => {
          await vi.advanceTimersByTimeAsync(10_000);
        });
        const words = batch
          ? expected + "\nsecond · node-7 is drained"
          : expected;
        expect
          .soft(notifyMock)
          .toHaveBeenCalledWith(
            expect.objectContaining(batch ? { body: words } : { title: words })
          );
        expect
          .soft(toastMock)
          .toHaveBeenCalledWith(
            expect.objectContaining(
              batch ? { description: words } : { title: words }
            )
          );
        expect(
          useTellMeWhenStore
            .getState()
            .watches.find((watch) => watch.id === "w-drain")?.context
        ).toBe(context);
      } finally {
        hook.unmount();
      }
    }
  );

  /** A batch can include two nodes of the same name on different clusters. */
  it("names each drain's own cluster in a mixed notification", async () => {
    useTellMeWhenStore.setState({
      watches: [
        drainWatch(),
        { ...drainWatch(), context: "staging", id: "other", sessionId: "d2" },
      ],
    });
    const hook = await mounted();
    act(() => {
      for (const id of ["d1", "d2"])
        emit("drain-finished", {
          drain_id: id,
          node: "node-7",
          outcome: "drained",
          report: { refused: [] },
          message: null,
        });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(notifyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        body: "prod · node-7 is drained\nstaging · node-7 is drained",
      })
    );
    expect(toastMock.mock.calls[0][0].action).toBeUndefined();
    hook.unmount();
  });

  it("answers a port forward from its status event", async () => {
    useTellMeWhenStore.setState({
      watches: [
        {
          ...rollout(),
          id: "w-fwd",
          kind: "PortForward",
          ask: "forwardAlive",
          sessionId: "pf-9",
        },
      ],
    });
    const hook = mount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    act(() =>
      emit("port-forward-status", {
        id: "pf-9",
        pod: "payments",
        namespace: "shop",
        local_port: 8080,
        remote_port: 80,
        status: "failed",
        note: { says: "podGone", pod: "payments-7f9" },
        attempt: null,
      })
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(notifyMock).toHaveBeenCalledWith({
      title: "Forward to payments died",
      body: "pod payments-7f9 was deleted",
    });
    hook.unmount();
  });
});
