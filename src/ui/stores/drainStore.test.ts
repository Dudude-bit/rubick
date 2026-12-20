import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { entryOf } from "@/lib/named";

const listeners: Record<
  string,
  Array<(event: { payload: unknown }) => void> | undefined
> = {};
let listenReady: Promise<void> = Promise.resolve();

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(
    async (event: string, handler: (e: { payload: unknown }) => void) => {
      await listenReady;
      (listeners[event] ??= []).push(handler);
      return () => {
        listeners[event] = listeners[event]?.filter((h) => h !== handler);
      };
    }
  ),
}));

const REPORT = {
  cordonUnanswered: false,
  evicted: 0,
  alreadyGone: 0,
  leaving: 0,
  daemonsetPodsLeft: 0,
  staticPodsLeft: 0,
  refused: [],
};

function emit(event: string, payload: unknown) {
  for (const handler of listeners[event] ?? []) handler({ payload });
}

const finish = (drainId: string, node: string, outcome: string) =>
  emit("drain-finished", {
    channel: "drain-finished",
    drain_id: drainId,
    node,
    outcome,
    report: REPORT,
    message: null,
  });

/** The backend as it behaves: a stop drops the entry and the gate, and the drain ends at once. */
const backend = vi.hoisted(() => ({
  cancelled: new Set<string>(),
  started: 0,
}));
const commands = vi.hoisted(() => ({
  focusCluster: vi.fn(),
  releaseClusters: vi.fn(),
  startNodeDrain: vi.fn(),
  cancelNodeDrain: vi.fn(),
  nodeDrainActive: vi.fn(),
  nodeDrainSubscribed: vi.fn(),
}));
vi.mock("@/lib/commands", () => ({ commands }));

import type { DrainOptions } from "@/generated/types";

const OPTIONS: DrainOptions = {
  ignoreDaemonsets: true,
  evictUnmanagedPods: false,
  evictPodsWithEmptydir: false,
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  return { promise, resolve, reject };
}

/** The store as a window that has started no drain yet holds it. */
async function fresh() {
  vi.resetModules();
  const store = await import("./drainStore");
  const names = await import("@/lib/kept-by-name");
  const { useClusterStore } = await import("./clusterStore");
  useClusterStore.setState({
    currentContext: "prod",
    isConnected: true,
    sessionId: "s1",
  });
  const of = (node: string, context = "prod") =>
    store.drainOf(store.useDrainStore.getState().drains, context, node);
  return { ...store, ...names, commands, of, useClusterStore };
}

beforeEach(() => {
  vi.resetAllMocks();
  for (const key of Object.keys(listeners)) delete listeners[key];
  listenReady = Promise.resolve();
  backend.cancelled.clear();
  backend.started = 0;
  commands.focusCluster.mockResolvedValue(null);
  commands.startNodeDrain.mockImplementation(async () => ({
    drainId: `d${++backend.started}`,
  }));
  commands.cancelNodeDrain.mockImplementation(async (drainId: string) => {
    backend.cancelled.add(drainId);
    finish(drainId, "node-7", "cancelled");
  });
  commands.nodeDrainActive.mockResolvedValue(true);
  commands.nodeDrainSubscribed.mockImplementation(async (drainId: string) => {
    if (backend.cancelled.has(drainId)) {
      throw new Error(`Drain ${drainId} not found`);
    }
  });
});

describe("a drain started for one cluster", () => {
  /** The backend ran every command on the window's cluster, and the window can be on another by the time the start arrives: the namesake node there was the one drained. Fails if the start does not name the cluster the dialog was opened on. */
  it("names that cluster to the backend", async () => {
    const { commands, startDrain } = await fresh();

    await startDrain("prod", "node-7", OPTIONS, "s1");

    expect(commands.startNodeDrain).toHaveBeenCalledWith(
      "prod",
      "node-7",
      OPTIONS,
      "s1"
    );
  });

  /** Rechecking a file cannot stop an eviction or discard its report. */
  it("keeps a running drain under control during a recheck and an unrelated replacement", async () => {
    const { startDrain, stopDrain, namesRebound, of } = await fresh();
    await startDrain("prod", "node-7", OPTIONS, "s1");
    emit("drain-progress", {
      drain_id: "d1",
      node: "node-7",
      attempt: 9,
      report: { ...REPORT, evicted: 3 },
    });
    namesRebound({ names: ["prod", "dev"], checking: true });
    namesRebound({ names: ["dev"], checking: false });
    expect.soft(commands.cancelNodeDrain).not.toHaveBeenCalled();
    expect
      .soft(of("node-7"))
      .toMatchObject({ phase: "running", report: { evicted: 3 } });
    stopDrain("prod", "node-7");
    expect(commands.cancelNodeDrain).toHaveBeenCalledExactlyOnceWith("d1");
    expect(of("node-7")).toMatchObject({ phase: "done", outcome: "cancelled" });
  });

  /** Changing one name leaves another cluster's namesake node and its Stop alone. */
  it("cancels only the replaced client's drain and still stops all on a full reset", async () => {
    const { startDrain, namesRebound, of, useClusterStore } = await fresh();
    await startDrain("prod", "node-7", OPTIONS, "s1");
    useClusterStore.setState({ currentContext: "dev", sessionId: "s2" });
    await startDrain("dev", "node-7", OPTIONS, "s2");
    namesRebound({ names: ["prod"], checking: false });
    expect.soft(commands.cancelNodeDrain).toHaveBeenCalledExactlyOnceWith("d1");
    expect.soft(of("node-7", "dev").phase).toBe("running");
    namesRebound();
    expect(commands.cancelNodeDrain.mock.calls).toEqual([["d1"], ["d2"]]);
    expect(of("node-7", "dev").phase).toBe("idle");
  });

  /** A failed stop is still outstanding when a full reset asks all operations to stop. */
  it("retries an unconfirmed stop by its old id when the entire file selection is reset", async () => {
    const { startDrain, namesRebound } = await fresh();
    await startDrain("prod", "node-7", OPTIONS, "s1");
    commands.cancelNodeDrain.mockRejectedValueOnce(
      new Error("bridge unavailable")
    );
    namesRebound({ names: ["prod"], checking: false });
    await Promise.resolve();
    namesRebound();
    expect(commands.cancelNodeDrain.mock.calls).toEqual([["d1"], ["d1"]]);
  });

  /** A reconnect can win while the initial event listeners are being installed. */
  it("never sends a pending start to a replacement client", async () => {
    const { startDrain, namesRebound, useClusterStore } = await fresh();
    const ready = deferred<void>();
    listenReady = ready.promise;
    const pending = startDrain("prod", "node-7", OPTIONS, "s1");
    namesRebound({ names: ["prod"], checking: false });
    useClusterStore.setState({ sessionId: "replacement" });
    ready.resolve();
    await pending;
    expect(commands.startNodeDrain).not.toHaveBeenCalled();
  });

  /** The status call failing is not an answer about whether this drain still runs. */
  it("keeps Stop and the last report after losing contact during lag", async () => {
    const { startDrain, stopDrain, of, ENDING_GRACE_MS } = await fresh();
    await startDrain("prod", "node-7", OPTIONS, "s1");
    const report = { ...REPORT, evicted: 3, leaving: 1 };
    emit("drain-progress", {
      drain_id: "d1",
      node: "node-7",
      attempt: 2,
      report,
    });
    commands.nodeDrainActive.mockRejectedValueOnce(
      new Error("bridge endpoint not found", { cause: { code: "NOT_FOUND" } })
    );
    vi.useFakeTimers();
    try {
      emit("event-bridge-lagged", { missed: 1 });
      await vi.advanceTimersByTimeAsync(0);
      expect(commands.nodeDrainActive).toHaveBeenCalledExactlyOnceWith("d1");
      await vi.advanceTimersByTimeAsync(ENDING_GRACE_MS);
      expect(commands.nodeDrainSubscribed).toHaveBeenCalledOnce();
      expect
        .soft(of("node-7"))
        .toMatchObject({ phase: "running", missed: true, report });
      stopDrain("prod", "node-7");
      expect(commands.cancelNodeDrain).toHaveBeenCalledWith("d1");
    } finally {
      vi.useRealTimers();
    }
  });

  /** A direct reconnect may install a new session without changing a kubeconfig file. */
  it("keeps the previous session's report and control after a new login to the same context", async () => {
    const { startDrain, useClusterStore, useDrainStore, drainKey, of } =
      await fresh();
    const previous = drainKey("prod", "node-7");
    commands.cancelNodeDrain.mockRejectedValueOnce(new Error("transport down"));
    await startDrain("prod", "node-7", OPTIONS, "s1");
    useClusterStore.setState({ sessionId: "s2" });
    expect.soft(commands.cancelNodeDrain).toHaveBeenCalledExactlyOnceWith("d1");
    expect(Object.keys(useDrainStore.getState().detached)).toContain(previous);
    expect(of("node-7").phase).toBe("idle");
  });

  /** Once a handle exists, failure to arm an optional notification cannot abandon the backend operation. */
  it("keeps the handle if registering the notification fails", async () => {
    const { startDrain, of } = await fresh();
    await startDrain("prod", "node-7", OPTIONS, "s1", () => {
      throw new Error("storage full");
    });
    expect(commands.cancelNodeDrain).toHaveBeenCalledExactlyOnceWith("d1");
    expect(of("node-7")).toMatchObject({ phase: "done", outcome: "cancelled" });
  });

  /** Rechecking before sending Start must still block all mutation commands. */
  it("waits for the initial recheck before sending Start", async () => {
    const { startDrain, useClusterStore } = await fresh();
    const pending = startDrain("prod", "node-7", OPTIONS, "s1");
    useClusterStore.setState({ checkingEntries: ["prod"] });
    await vi.waitFor(() => expect(listeners["drain-finished"]).toHaveLength(1));
    try {
      expect(commands.startNodeDrain).not.toHaveBeenCalled();
      expect(commands.nodeDrainSubscribed).not.toHaveBeenCalled();
    } finally {
      useClusterStore.setState({ checkingEntries: [] });
      await pending;
    }
    expect(commands.startNodeDrain).toHaveBeenCalledExactlyOnceWith(
      "prod",
      "node-7",
      OPTIONS,
      "s1"
    );
    expect(commands.nodeDrainSubscribed).toHaveBeenCalledExactlyOnceWith("d1");
  });

  /** The backend already bound the operation to its client and expires an unacknowledged id after five seconds. */
  it("acknowledges the returned id during a recheck while leaving Stop live", async () => {
    const { startDrain, stopDrain, useClusterStore, of } = await fresh();
    const reply = deferred<{ drainId: string }>();
    commands.startNodeDrain.mockReturnValueOnce(reply.promise);
    const pending = startDrain("prod", "node-7", OPTIONS, "s1");
    await vi.waitFor(() =>
      expect(commands.startNodeDrain).toHaveBeenCalledOnce()
    );
    useClusterStore.setState({ checkingEntries: ["prod"] });
    reply.resolve({ drainId: "d1" });
    try {
      await vi.waitFor(() => expect(of("node-7").phase).toBe("running"));
      expect
        .soft(commands.nodeDrainSubscribed)
        .toHaveBeenCalledExactlyOnceWith("d1");
      emit("event-bridge-lagged", { missed: 1 });
      expect(commands.nodeDrainActive).toHaveBeenCalledExactlyOnceWith("d1");
      expect
        .soft(commands.nodeDrainSubscribed)
        .toHaveBeenCalledExactlyOnceWith("d1");
      stopDrain("prod", "node-7");
      expect(commands.cancelNodeDrain).toHaveBeenCalledExactlyOnceWith("d1");
    } finally {
      useClusterStore.setState({ checkingEntries: [] });
      await pending;
    }
    expect(commands.nodeDrainSubscribed).toHaveBeenCalledExactlyOnceWith("d1");
    expect(of("node-7")).toMatchObject({ phase: "done", outcome: "cancelled" });
  });

  /** An early lag can make both the status query and the file recheck wait indefinitely. */
  it("keeps a slow status query from spending the subscription deadline", async () => {
    const { startDrain, useClusterStore } = await fresh();
    const start = deferred<{ drainId: string }>();
    const probe = deferred<boolean>();
    const watching = vi.fn();
    commands.startNodeDrain.mockReturnValueOnce(start.promise);
    commands.nodeDrainActive.mockReturnValueOnce(probe.promise);
    const pending = startDrain("prod", "node-7", OPTIONS, "s1", watching);
    await vi.waitFor(() =>
      expect(commands.startNodeDrain).toHaveBeenCalledOnce()
    );
    vi.useFakeTimers();
    try {
      useClusterStore.setState({ checkingEntries: ["prod"] });
      emit("event-bridge-lagged", { missed: 1 });
      start.resolve({ drainId: "late" });
      await vi.advanceTimersByTimeAsync(500);
      expect(commands.nodeDrainActive).toHaveBeenCalledExactlyOnceWith("late");
      expect.soft(watching).toHaveBeenCalledExactlyOnceWith("late");
      expect(commands.nodeDrainSubscribed).toHaveBeenCalledExactlyOnceWith(
        "late"
      );
    } finally {
      probe.resolve(true);
      useClusterStore.setState({ checkingEntries: [] });
      await pending;
      vi.useRealTimers();
    }
  });

  /** A known ending belongs to its session even while the file remains unreadable. */
  it("publishes the known result immediately during recheck even if its report is closed", async () => {
    const {
      startDrain,
      onDrainFinished,
      forgetDrain,
      drainKey,
      useClusterStore,
    } = await fresh();
    const heard = vi.fn();
    onDrainFinished(heard);
    await startDrain("prod", "node-7", OPTIONS, "s1");
    useClusterStore.setState({ checkingEntries: ["prod"] });
    finish("d1", "node-7", "drained");
    expect.soft(heard).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        outcome: "drained",
        context: "prod",
        sessionId: "s1",
        drainId: "d1",
      })
    );
    forgetDrain(drainKey("prod", "node-7"));
    useClusterStore.setState({ checkingEntries: [] });
    await Promise.resolve();
    expect(heard).toHaveBeenCalledOnce();
  });

  /** Leaving the active tab is not proof of release. The other tab's session must continue. */
  it("detaches only the missing sessions after a confirmed release", async () => {
    const { startDrain, drainKey, useDrainStore, useClusterStore } =
      await fresh();
    const old = drainKey("prod", "node-7");
    await startDrain("prod", "node-7", OPTIONS, "s1");
    useClusterStore.setState({ currentContext: "dev", sessionId: "s2" });
    const held = drainKey("dev", "node-7");
    await startDrain("dev", "node-7", OPTIONS, "s2");
    const release = deferred<string[]>();
    commands.releaseClusters.mockReturnValueOnce(release.promise);
    const disconnect = useClusterStore.getState().disconnect();
    await vi.waitFor(() =>
      expect(commands.releaseClusters).toHaveBeenCalledOnce()
    );
    expect(commands.cancelNodeDrain).not.toHaveBeenCalled();
    expect(Object.keys(useDrainStore.getState().detached)).toEqual([]);
    release.resolve(["dev"]);
    await disconnect;
    const { detached, drains } = useDrainStore.getState();
    expect.soft(entryOf(detached, old)).toBe("prod");
    expect
      .soft(entryOf(drains, old))
      .toMatchObject({ phase: "done", outcome: "cancelled" });
    expect.soft(entryOf(detached, held)).toBeUndefined();
    expect.soft(entryOf(drains, held)).toMatchObject({ phase: "running" });
    expect(commands.cancelNodeDrain).toHaveBeenCalledExactlyOnceWith("d1");
  });

  /** A failed release cannot hide the operation, and its later answer can release an already finished report. */
  it("keeps the previous report accessible after disconnecting and retrying an unanswered release", async () => {
    const { startDrain, drainKey, useDrainStore, useClusterStore } =
      await fresh();
    const key = drainKey("prod", "node-7");
    await startDrain("prod", "node-7", OPTIONS, "s1");
    commands.releaseClusters
      .mockRejectedValueOnce(new Error("bridge unavailable"))
      .mockResolvedValueOnce([]);
    await useClusterStore.getState().disconnect();
    expect(entryOf(useDrainStore.getState().detached, key)).toBeUndefined();
    expect(commands.cancelNodeDrain).not.toHaveBeenCalled();
    finish("d1", "node-7", "stopped");
    await useClusterStore.getState().release();
    expect(entryOf(useDrainStore.getState().detached, key)).toBe("prod");
    expect(entryOf(useDrainStore.getState().drains, key)).toMatchObject({
      phase: "done",
      outcome: "stopped",
    });
    expect(commands.cancelNodeDrain).not.toHaveBeenCalled();
  });

  /** A late id belongs to its original request. A lag must never release the old gate after Stop failed. */
  it("retains a late drain for another stop without subscribing after a failed cancellation", async () => {
    const {
      startDrain,
      stopDrainByKey,
      drainKey,
      namesRebound,
      useClusterStore,
      of,
    } = await fresh();
    const previous = drainKey("prod", "node-7");
    const reply = deferred<{ drainId: string }>();
    commands.startNodeDrain.mockReturnValueOnce(reply.promise);
    commands.cancelNodeDrain.mockRejectedValueOnce(
      new Error("bridge unavailable")
    );
    const first = startDrain("prod", "node-7", OPTIONS, "s1");
    await vi.waitFor(() =>
      expect(commands.startNodeDrain).toHaveBeenCalledOnce()
    );
    namesRebound({ names: ["prod"], checking: false });
    useClusterStore.setState({ sessionId: "s2" });
    await startDrain("prod", "node-7", OPTIONS, "s2");
    reply.resolve({ drainId: "previous" });
    await first;
    expect(commands.cancelNodeDrain).toHaveBeenCalledExactlyOnceWith(
      "previous"
    );
    emit("event-bridge-lagged", { missed: 1 });
    expect(commands.nodeDrainSubscribed).not.toHaveBeenCalledWith("previous");
    expect(of("node-7").phase).toBe("running");
    commands.cancelNodeDrain.mockResolvedValueOnce(undefined);
    await stopDrainByKey(previous);
    expect(commands.cancelNodeDrain.mock.calls).toEqual([
      ["previous"],
      ["previous"],
    ]);
    finish("previous", "node-7", "cancelled");
    expect(of("node-7").phase).toBe("running");
  });
});

describe("stopping a drain before anyone listened", () => {
  /** A closed session or an expired gate can finish before its start reply reaches the window. */
  it.each(["stop", "replace"] as const)(
    "keeps an early final report across a pending %s without releasing the gate",
    async (action) => {
      const {
        startDrain,
        stopDrain,
        namesRebound,
        useDrainStore,
        drainKey,
        onDrainFinished,
      } = await fresh();
      const key = drainKey("prod", "node-7");
      const reply = deferred<{ drainId: string }>();
      commands.startNodeDrain.mockReturnValueOnce(reply.promise);
      commands.cancelNodeDrain.mockResolvedValue(undefined);
      const heard = vi.fn();
      onDrainFinished(heard);
      const pending = startDrain("prod", "node-7", OPTIONS, "s1");
      await vi.waitFor(() =>
        expect(commands.startNodeDrain).toHaveBeenCalledOnce()
      );
      if (action === "stop") stopDrain("prod", "node-7");
      else namesRebound({ names: ["prod"], checking: false });
      const report = { ...REPORT, evicted: 3, leaving: 1 };
      emit("drain-finished", {
        drain_id: "early",
        node: "node-7",
        outcome: "cancelled",
        report,
        message: null,
      });
      finish("unrelated", "node-7", "failed");
      reply.resolve({ drainId: "early" });
      await pending;
      expect(heard).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ key, outcome: "cancelled", report })
      );
      expect(entryOf(useDrainStore.getState().drains, key)).toMatchObject({
        phase: "done",
        outcome: "cancelled",
        report,
        stoppedByUser: false,
      });
      expect(commands.nodeDrainSubscribed).not.toHaveBeenCalled();
      expect(commands.cancelNodeDrain).not.toHaveBeenCalled();
    }
  );

  /** A successful cancellation may be a no-op on an id the backend already dropped. */
  it("bounds the wait for an acknowledged stop when no final event arrives, even without lag", async () => {
    const { startDrain, stopDrain, of, ENDING_GRACE_MS } = await fresh();
    const reply = deferred<{ drainId: string }>();
    commands.startNodeDrain.mockReturnValueOnce(reply.promise);
    commands.cancelNodeDrain.mockResolvedValueOnce(undefined);
    const pending = startDrain("prod", "node-7", OPTIONS, "s1");
    await vi.waitFor(() =>
      expect(commands.startNodeDrain).toHaveBeenCalledOnce()
    );
    stopDrain("prod", "node-7");
    vi.useFakeTimers();
    try {
      reply.resolve({ drainId: "expired" });
      await pending;
      expect(commands.cancelNodeDrain).toHaveBeenCalledExactlyOnceWith(
        "expired"
      );
      await vi.advanceTimersByTimeAsync(ENDING_GRACE_MS - 1);
      expect(of("node-7").phase).toBe("running");
      await vi.advanceTimersByTimeAsync(1);
      expect(of("node-7")).toMatchObject({
        phase: "done",
        outcome: null,
        report: null,
      });
      expect(commands.nodeDrainSubscribed).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  /** Stop pressed while the start was in flight: the cancel went out before the listeners, its ending was lost, and the subscribe that followed turned a cancelled drain into a red "Drain d1 not found". */
  it("says the drain was cancelled when Stop came before the handle", async () => {
    const { commands, startDrain, stopDrain, of } = await fresh();
    const handle = deferred<{ drainId: string }>();
    commands.startNodeDrain.mockReturnValueOnce(handle.promise);

    const started = startDrain("prod", "node-7", OPTIONS, "s1");
    await vi.waitFor(() =>
      expect(commands.startNodeDrain).toHaveBeenCalledOnce()
    );
    stopDrain("prod", "node-7");
    handle.resolve({ drainId: "d1" });
    await started;

    expect(of("node-7")).toMatchObject({ phase: "done", outcome: "cancelled" });
  });

  /** The same race one step earlier: the listeners are still going up. Fails if the drain is started, or stopped, before anything can hear it end. */
  it("says the drain was cancelled when Stop came before the listeners", async () => {
    const { commands, startDrain, stopDrain, of } = await fresh();
    const ready = deferred<void>();
    listenReady = ready.promise;

    const started = startDrain("prod", "node-7", OPTIONS, "s1");
    expect(of("node-7").phase).toBe("starting");
    stopDrain("prod", "node-7");
    expect(of("node-7")).toMatchObject({ phase: "done", outcome: "cancelled" });
    expect(commands.startNodeDrain).not.toHaveBeenCalled();
    ready.resolve();
    await started;

    expect(commands.startNodeDrain).not.toHaveBeenCalled();
    expect(of("node-7")).toMatchObject({ phase: "done", outcome: "cancelled" });
  });

  /** A pending recheck has no backend id, and Stop must not create one just to cancel it. */
  it("ends a local start immediately during recheck and lets its report close", async () => {
    const {
      startDrain,
      stopDrain,
      of,
      forgetDrain,
      drainKey,
      useClusterStore,
    } = await fresh();
    const pending = startDrain("prod", "node-7", OPTIONS, "s1");
    useClusterStore.setState({ checkingEntries: ["prod"] });
    await vi.waitFor(() => expect(listeners["drain-finished"]).toHaveLength(1));
    try {
      stopDrain("prod", "node-7");
      expect.soft(of("node-7")).toMatchObject({
        phase: "done",
        outcome: "cancelled",
        neverStarted: true,
        report: null,
      });
      forgetDrain(drainKey("prod", "node-7"));
      expect.soft(of("node-7").phase).toBe("idle");
    } finally {
      useClusterStore.setState({ checkingEntries: [] });
      await pending;
    }
    expect(commands.startNodeDrain).not.toHaveBeenCalled();
    expect(commands.cancelNodeDrain).not.toHaveBeenCalled();
    expect(of("node-7").phase).toBe("idle");
  });

  /** A listener that failed after a local Stop cannot turn a closed report into an error. */
  it("ignores a failed listener from an already closed start and can start again", async () => {
    const { startDrain, stopDrain, of, forgetDrain, drainKey } = await fresh();
    const ready = deferred<void>();
    listenReady = ready.promise;
    const pending = startDrain("prod", "node-7", OPTIONS, "s1");
    stopDrain("prod", "node-7");
    forgetDrain(drainKey("prod", "node-7"));
    ready.reject(new Error("listener failed"));
    await pending;
    expect(of("node-7").phase).toBe("idle");
    listenReady = Promise.resolve();
    await startDrain("prod", "node-7", OPTIONS, "s1");
    expect(commands.startNodeDrain).toHaveBeenCalledOnce();
    expect(of("node-7").phase).toBe("running");
  });

  /** A stop that lands while the gate is being released ends the drain first; the subscribe's "not found" after it must not paint that ending red. */
  it("keeps the cancelled ending when the subscribe loses the race to the stop", async () => {
    const { commands, startDrain, stopDrain, of } = await fresh();
    const gate = deferred<void>();
    commands.nodeDrainSubscribed.mockImplementationOnce(async () => {
      await gate.promise;
      throw new Error("Drain d1 not found");
    });

    const started = startDrain("prod", "node-7", OPTIONS, "s1");
    await vi.waitFor(() =>
      expect(commands.nodeDrainSubscribed).toHaveBeenCalledWith("d1")
    );
    // The stop is answered; its `drain-finished` is still on the way.
    commands.cancelNodeDrain.mockResolvedValueOnce(undefined);
    stopDrain("prod", "node-7");
    gate.resolve();
    await started;
    expect(of("node-7").phase).toBe("running");

    finish("d1", "node-7", "cancelled");
    expect(of("node-7")).toMatchObject({ phase: "done", outcome: "cancelled" });
  });

  /** A start the cluster refused is a failure whether or not Stop was pressed; there is no drain to wait on. */
  it("still reports a refused start after an early Stop", async () => {
    const { commands, startDrain, stopDrain, of } = await fresh();
    const handle = deferred<{ drainId: string }>();
    commands.startNodeDrain.mockReturnValueOnce(handle.promise);

    const started = startDrain("prod", "node-7", OPTIONS, "s1");
    await vi.waitFor(() =>
      expect(commands.startNodeDrain).toHaveBeenCalledOnce()
    );
    stopDrain("prod", "node-7");
    handle.reject(new Error("nodes is forbidden"));
    await started;

    expect(of("node-7")).toMatchObject({ phase: "failed" });
  });
});

describe("a drain when the event bridge falls behind", () => {
  /** The gate may have opened even while its own IPC answer is still in flight. */
  it("recovers a lost ending before the first subscription answers", async () => {
    const { startDrain, of, ENDING_GRACE_MS, useClusterStore } = await fresh();
    const gate = deferred<void>();
    commands.nodeDrainSubscribed.mockReturnValueOnce(gate.promise);
    commands.nodeDrainActive.mockResolvedValueOnce(false);
    const pending = startDrain("prod", "node-7", OPTIONS, "s1");
    await vi.waitFor(() =>
      expect(commands.nodeDrainSubscribed).toHaveBeenCalledOnce()
    );
    vi.useFakeTimers();
    try {
      useClusterStore.setState({ checkingEntries: ["prod"] });
      emit("event-bridge-lagged", { missed: 1 });
      await vi.advanceTimersByTimeAsync(ENDING_GRACE_MS);
      expect
        .soft(commands.nodeDrainActive)
        .toHaveBeenCalledExactlyOnceWith("d1");
      expect(commands.nodeDrainSubscribed).toHaveBeenCalledExactlyOnceWith(
        "d1"
      );
      expect(of("node-7")).toMatchObject({ phase: "done", outcome: null });
    } finally {
      gate.resolve();
      useClusterStore.setState({ checkingEntries: [] });
      await pending;
      vi.useRealTimers();
    }
  });

  /** The bridge may lose an ending while the start id itself is still on its way. */
  it("checks a late id after lag without releasing its gate during recheck", async () => {
    const { startDrain, of, ENDING_GRACE_MS, useClusterStore } = await fresh();
    const start = deferred<{ drainId: string }>();
    commands.startNodeDrain.mockReturnValueOnce(start.promise);
    commands.nodeDrainActive.mockResolvedValueOnce(false);
    const watching = vi.fn();
    const pending = startDrain("prod", "node-7", OPTIONS, "s1", watching);
    await vi.waitFor(() =>
      expect(commands.startNodeDrain).toHaveBeenCalledOnce()
    );
    vi.useFakeTimers();
    try {
      useClusterStore.setState({ checkingEntries: ["prod"] });
      emit("event-bridge-lagged", { missed: 1 });
      start.resolve({ drainId: "gone" });
      await vi.advanceTimersByTimeAsync(0);
      expect
        .soft(commands.nodeDrainActive)
        .toHaveBeenCalledExactlyOnceWith("gone");
      expect(commands.nodeDrainSubscribed).not.toHaveBeenCalled();
      useClusterStore.setState({ checkingEntries: [] });
      await pending;
      await vi.advanceTimersByTimeAsync(ENDING_GRACE_MS);
      expect.soft(of("node-7")).toMatchObject({ phase: "done", outcome: null });
      expect.soft(watching).not.toHaveBeenCalled();
      expect(commands.nodeDrainSubscribed).not.toHaveBeenCalled();
    } finally {
      useClusterStore.setState({ checkingEntries: [] });
      vi.useRealTimers();
    }
  });

  /** Only the first gate command's own NOT_FOUND is evidence without a separate status answer. */
  it("keeps an absent initial drain distinct from an unanswered subscription", async () => {
    const { startDrain, of, ENDING_GRACE_MS } = await fresh();
    commands.nodeDrainSubscribed.mockRejectedValueOnce(
      new Error("gone", { cause: { code: "NOT_FOUND" } })
    );
    vi.useFakeTimers();
    try {
      await startDrain("prod", "node-7", OPTIONS, "s1");
      await vi.advanceTimersByTimeAsync(ENDING_GRACE_MS);
      expect(of("node-7")).toMatchObject({
        phase: "done",
        outcome: null,
        report: null,
      });
      expect(commands.nodeDrainActive).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  /** Error text from the bridge cannot prove that the drain no longer exists. */
  it("keeps Stop when the initial subscription only says not found in transport text", async () => {
    const { startDrain, stopDrain, of, ENDING_GRACE_MS } = await fresh();
    commands.nodeDrainSubscribed.mockRejectedValueOnce(
      new Error("bridge endpoint not found")
    );
    vi.useFakeTimers();
    try {
      await startDrain("prod", "node-7", OPTIONS, "s1");
      await vi.advanceTimersByTimeAsync(ENDING_GRACE_MS);
      expect(of("node-7")).toMatchObject({ phase: "running", missed: true });
      stopDrain("prod", "node-7");
      expect(commands.cancelNodeDrain).toHaveBeenCalledExactlyOnceWith("d1");
    } finally {
      vi.useRealTimers();
    }
  });

  /** The lag can drop `drain-finished`, and nothing sends it twice; without a mark the dialog read "running" over a drain the backend had already ended. Fails if the lag is ignored. */
  it("marks the running drain as having missed reports, until the next one arrives", async () => {
    const { startDrain, of } = await fresh();
    await startDrain("prod", "node-7", OPTIONS, "s1");
    expect(of("node-7")).toMatchObject({ phase: "running", missed: false });

    emit("event-bridge-lagged", { missed: 1200 });
    expect(of("node-7")).toMatchObject({ phase: "running", missed: true });

    emit("drain-progress", {
      drain_id: "d1",
      node: "node-7",
      attempt: 4,
      report: { ...REPORT, evicted: 3 },
    });
    expect(of("node-7")).toMatchObject({
      phase: "running",
      attempt: 4,
      missed: false,
    });
  });
});

describe("a drain whose ending the event bridge dropped", () => {
  const lagThenWait = async (ms: number) => {
    emit("event-bridge-lagged", { missed: 1200 });
    await vi.advanceTimersByTimeAsync(ms);
  };
  const started = async () => {
    const window = await fresh();
    await window.startDrain("prod", "node-7", OPTIONS, "s1");
    vi.useFakeTimers();
    return window;
  };
  const gone = () => commands.nodeDrainActive.mockResolvedValue(false);

  /** The only ending may have been dropped and the first status reads can fail as well. */
  it("retries a failed status read until absence is confirmed and the grace period expires", async () => {
    const { of, ENDING_GRACE_MS } = await started();
    commands.nodeDrainActive
      .mockRejectedValueOnce(new Error("offline"))
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue(false);
    try {
      await lagThenWait(0);
      expect(commands.nodeDrainActive).toHaveBeenCalledExactlyOnceWith("d1");
      expect(of("node-7")).toMatchObject({ phase: "running", missed: true });
      await vi.advanceTimersByTimeAsync(30_000 + ENDING_GRACE_MS);
      expect
        .soft(commands.nodeDrainActive.mock.calls)
        .toEqual([["d1"], ["d1"], ["d1"]]);
      expect(commands.nodeDrainSubscribed).toHaveBeenCalledOnce();
      expect(of("node-7")).toMatchObject({
        phase: "done",
        outcome: null,
        report: null,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  /** Once a fresh report or a new operation takes over, an earlier gap is no reason to keep probing. */
  it.each(["progress", "new drain"])(
    "drops a queued retry after %s",
    async (why) => {
      const { of, forgetDrain, drainKey, startDrain } = await started();
      commands.nodeDrainActive.mockRejectedValueOnce(new Error("offline"));
      try {
        await lagThenWait(0);
        if (why === "progress")
          emit("drain-progress", {
            drain_id: "d1",
            node: "node-7",
            attempt: 2,
            report: REPORT,
          });
        else {
          finish("d1", "node-7", "stopped");
          forgetDrain(drainKey("prod", "node-7"));
          await startDrain("prod", "node-7", OPTIONS, "s1");
        }
        await vi.advanceTimersByTimeAsync(30_000);
        expect(commands.nodeDrainActive).toHaveBeenCalledExactlyOnceWith("d1");
        expect(of("node-7")).toMatchObject({ phase: "running", missed: false });
      } finally {
        vi.useRealTimers();
      }
    }
  );

  /** After the grace period the last progress is still useful, and only the real ending can correct it. */
  it("announces a delayed final report after a stop timed out exactly once per outcome", async () => {
    const { of, onDrainFinished, stopDrain, ENDING_GRACE_MS } = await started();
    const heard = vi.fn();
    onDrainFinished(heard);
    const report = { ...REPORT, evicted: 3, leaving: 1 };
    commands.cancelNodeDrain.mockResolvedValueOnce(undefined);
    try {
      emit("drain-progress", {
        drain_id: "d1",
        node: "node-7",
        attempt: 2,
        report,
      });
      stopDrain("prod", "node-7");
      await vi.advanceTimersByTimeAsync(ENDING_GRACE_MS);
      expect(of("node-7")).toMatchObject({
        phase: "done",
        outcome: null,
        report,
      });
      emit("drain-progress", {
        drain_id: "d1",
        node: "node-7",
        attempt: 1,
        report: REPORT,
      });
      expect(of("node-7")).toMatchObject({
        phase: "done",
        outcome: null,
        report,
      });
      finish("d1", "node-7", "cancelled");
      expect(of("node-7")).toMatchObject({
        phase: "done",
        outcome: "cancelled",
        report: REPORT,
      });
      finish("d1", "node-7", "cancelled");
      expect(heard.mock.calls.map(([result]) => result.outcome)).toEqual([
        null,
        "cancelled",
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  /** After Close, a delayed ending still belongs to the old id even if another drain owns the key. */
  it("reports a closed drain once without writing over its replacement", async () => {
    const {
      of,
      drainKey,
      onDrainFinished,
      stopDrainByKey,
      forgetDrain,
      startDrain,
      canWatchDrain,
      ENDING_GRACE_MS,
    } = await started();
    const heard = vi.fn();
    onDrainFinished(heard);
    const key = drainKey("prod", "node-7");
    commands.cancelNodeDrain.mockResolvedValueOnce(undefined);
    try {
      await stopDrainByKey(key);
      await vi.advanceTimersByTimeAsync(ENDING_GRACE_MS);
      forgetDrain(key);
      expect(of("node-7").phase).toBe("idle");
      await startDrain("prod", "node-7", OPTIONS, "s1");
      finish("foreign", "node-7", "failed");
      finish("d1", "another-node", "drained");
      expect(heard).toHaveBeenCalledOnce();
      finish("d1", "node-7", "drained");
      finish("d1", "node-7", "drained");
      expect(heard.mock.calls.map(([result]) => result)).toEqual([
        expect.objectContaining({ key, drainId: "d1", outcome: null }),
        expect.objectContaining({
          key: null,
          context: "prod",
          sessionId: "s1",
          node: "node-7",
          drainId: "d1",
          outcome: "drained",
          report: REPORT,
        }),
      ]);
      expect(of("node-7").phase).toBe("running");
      expect(canWatchDrain(key, "d2")).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  /** A dropped terminal event must not keep an old session alive for the life of the window. */
  it("expires the closed report after the outcome deadline", async () => {
    const { OUTCOME_DEADLINE_MS } = await import("@/lib/tell-me-when");
    const { of, onDrainFinished, forgetDrain, drainKey, ENDING_GRACE_MS } =
      await started();
    const heard = vi.fn();
    onDrainFinished(heard);
    gone();
    try {
      await lagThenWait(ENDING_GRACE_MS);
      forgetDrain(drainKey("prod", "node-7"));
      await vi.advanceTimersByTimeAsync(OUTCOME_DEADLINE_MS);
      finish("d1", "node-7", "drained");
      expect(heard).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ drainId: "d1", outcome: null })
      );
      expect(of("node-7").phase).toBe("idle");
    } finally {
      vi.useRealTimers();
    }
  });

  /** Closing a timed-out report during recheck must not strand its reminder without an ending. */
  it("tells the reminder its drain ended even when the report closes before recheck", async () => {
    const {
      stopDrainByKey,
      drainKey,
      onDrainFinished,
      forgetDrain,
      useClusterStore,
      ENDING_GRACE_MS,
    } = await started();
    const heard = vi.fn();
    onDrainFinished(heard);
    const key = drainKey("prod", "node-7");
    commands.cancelNodeDrain.mockResolvedValueOnce(undefined);
    useClusterStore.setState({ checkingEntries: ["prod"] });
    try {
      await stopDrainByKey(key);
      await vi.advanceTimersByTimeAsync(ENDING_GRACE_MS);
      forgetDrain(key);
      useClusterStore.setState({ checkingEntries: [] });
      await vi.advanceTimersByTimeAsync(0);
      expect(heard).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ key, drainId: "d1", outcome: null })
      );
    } finally {
      vi.useRealTimers();
    }
  });

  /**
   * The window holds a drain until its ending arrives, and a lag can drop
   * the ending. Fails if a drain the backend no longer runs is held as
   * running for good, with a Stop that stops nothing.
   */
  it("says the drain is over, and that how it ended is not known", async () => {
    const { of, onDrainFinished, forgetDrain, drainKey, ENDING_GRACE_MS } =
      await started();
    const heard = vi.fn();
    onDrainFinished(heard);
    gone();

    await lagThenWait(ENDING_GRACE_MS);

    expect(of("node-7")).toMatchObject({ phase: "done", outcome: null });
    expect(heard).toHaveBeenCalledTimes(1);
    forgetDrain(drainKey("prod", "node-7"));
    expect(of("node-7").phase).toBe("idle");
    vi.useRealTimers();
  });

  /** Fails if a lag alone ends a drain the backend is still running. */
  it("goes on holding a drain the backend still runs", async () => {
    const { of, ENDING_GRACE_MS } = await started();

    await lagThenWait(ENDING_GRACE_MS * 2);

    expect(commands.nodeDrainActive).toHaveBeenCalledExactlyOnceWith("d1");
    expect(commands.nodeDrainSubscribed).toHaveBeenCalledExactlyOnceWith("d1");
    expect(of("node-7")).toMatchObject({ phase: "running", missed: true });
    vi.useRealTimers();
  });

  /** An ending still on its way says how the drain ended. Fails if asking the backend beats it to "not known", or if the ending is then told twice. */
  it("takes the ending that arrives while it waits", async () => {
    const { of, onDrainFinished, ENDING_GRACE_MS } = await started();
    const heard = vi.fn();
    onDrainFinished(heard);
    gone();

    await lagThenWait(ENDING_GRACE_MS / 2);
    finish("d1", "node-7", "stopped");
    await vi.advanceTimersByTimeAsync(ENDING_GRACE_MS);

    expect(of("node-7")).toMatchObject({ phase: "done", outcome: "stopped" });
    expect(heard).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });
});

describe("a drain the window started and then looked away from", () => {
  /**
   * The window held one drain. Opening Drain on a second node forgot the
   * first, which went on evicting with no Stop and nothing showing it. Fails
   * if a second drain takes the first one's place, or if Stop on one node
   * reaches the other's drain.
   */
  it("holds a drain per node, and stops the one it is asked to", async () => {
    const { commands, startDrain, stopDrain, of } = await fresh();
    await startDrain("prod", "node-a", OPTIONS, "s1");
    await startDrain("prod", "node-b", OPTIONS, "s1");

    emit("drain-progress", {
      drain_id: "d1",
      node: "node-a",
      attempt: 7,
      report: REPORT,
    });
    expect(of("node-a")).toMatchObject({ phase: "running", attempt: 7 });
    expect(of("node-b")).toMatchObject({ phase: "running", attempt: 0 });

    stopDrain("prod", "node-a");
    expect(commands.cancelNodeDrain).toHaveBeenCalledTimes(1);
    expect(commands.cancelNodeDrain).toHaveBeenCalledWith("d1");
    expect(of("node-b").phase).toBe("running");
  });

  /** Two clusters each have a `node-1`. Fails if a drain on one is drawn, or stopped, as the other's. */
  it("keeps a node's drain to the cluster it was started on", async () => {
    const { commands, startDrain, stopDrain, of } = await fresh();
    await startDrain("prod", "node-1", OPTIONS, "s1");

    expect(of("node-1", "staging").phase).toBe("idle");
    stopDrain("staging", "node-1");
    expect(commands.cancelNodeDrain).not.toHaveBeenCalled();
    expect(of("node-1", "prod").phase).toBe("running");
  });

  /**
   * Closing a finished report clears it. Fails if the same call can drop a
   * drain that is still running: forgetting it does not stop it.
   */
  it("lets a report go once it has ended, and never a drain that is running", async () => {
    const { startDrain, forgetDrain, drainKey, of } = await fresh();
    await startDrain("prod", "node-7", OPTIONS, "s1");

    forgetDrain(drainKey("prod", "node-7"));
    expect(of("node-7").phase).toBe("running");

    finish("d1", "node-7", "stopped");
    expect(of("node-7")).toMatchObject({ phase: "done", outcome: "stopped" });
    forgetDrain(drainKey("prod", "node-7"));
    expect(of("node-7").phase).toBe("idle");
  });

  /** The ending was told to the page that started the drain, so it was told to nobody once that page was left. Fails if an ending reaches no listener that asked after the start. */
  it("tells whoever is listening that a drain ended, and which", async () => {
    const { startDrain, onDrainFinished, drainKey } = await fresh();
    await startDrain("prod", "node-7", OPTIONS, "s1");
    const heard = vi.fn();
    const off = onDrainFinished(heard);

    finish("d1", "node-7", "stopped");

    expect(heard).toHaveBeenCalledTimes(1);
    expect(heard.mock.calls[0][0]).toMatchObject({
      key: drainKey("prod", "node-7"),
      node: "node-7",
      outcome: "stopped",
    });
    off();
  });

  /**
   * A kubeconfig change can put another cluster behind the context's name,
   * and the backend takes each pass's client by that name. Fails if a drain
   * is left running under a name that is no longer its cluster, or is drawn
   * on the namesake node.
   */
  it("stops its drains when the context names may be other clusters", async () => {
    const { commands, startDrain, namesRebound, of } = await fresh();
    await startDrain("prod", "node-7", OPTIONS, "s1");

    namesRebound();

    expect(commands.cancelNodeDrain).toHaveBeenCalledWith("d1");
    expect(of("node-7").phase).toBe("idle");
  });
});
