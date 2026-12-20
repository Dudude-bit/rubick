/**
 * The node drains this window started, from the click to the last event.
 *
 * A drain is the app's other long operation — the first was cross-cluster
 * search — and it is long for a reason worth stating: the eviction API
 * refuses while a PodDisruptionBudget has nothing spare and agrees the
 * moment a replacement is ready, so a drain that gives up on the first
 * refusal is not draining, it is reporting. The backend keeps asking; this
 * store carries what it says.
 *
 * Kept here and not in the page that started one: the backend goes on asking
 * after the dialog closes, after another node's dialog opens and after the
 * page is left, and a drain the window forgot is one nobody can see or stop.
 *
 * The order is search's: the listeners are up before a drain is started, and
 * only then is the backend told it is subscribed. A cancelled session can
 * still answer before the start returns its id.
 */

import { create } from "zustand";

import { commands } from "@/lib/commands";
import {
  structuredErrorCode,
  ERROR_CODES,
  errorToShow,
  isRefusal,
} from "@/lib/error-utils";
import {
  subscribeToReleases,
  useClusterStore,
  waitForKubeconfig,
} from "@/stores/clusterStore";
import type {
  DrainOptions,
  DrainOutcome,
  DrainReport,
} from "@/generated/types";
import {
  LAG_WAIT_MAX_MS,
  LAG_WAIT_MS,
  listenAll,
  listenEvent,
} from "@/lib/events";
import {
  entriesOf,
  entryOf,
  named,
  withEntry,
  withoutEntry,
  type Named,
} from "@/lib/named";
import { keptByName } from "@/lib/kept-by-name";
import { OUTCOME_DEADLINE_MS } from "@/lib/tell-me-when";

export type {
  DrainOutcome,
  DrainRefusal,
  DrainReport,
  RefusedPod,
} from "@/generated/types";

type Stop = "requested" | "failed";

export type DrainState =
  | { phase: "idle" }
  /** Started, and nothing has come back yet. */
  | { phase: "starting"; node: string; stop?: Stop }
  | {
      phase: "running";
      stop?: Stop;
      node: string;
      attempt: number;
      report: DrainReport;
      /** The event bridge fell behind since this report; the ending may have been dropped. */
      missed: boolean;
    }
  | {
      phase: "done";
      drainId?: string | null;
      stoppedByUser?: boolean;
      neverStarted?: boolean;
      node: string;
      /** `null` for a drain the backend no longer runs whose ending never arrived. */
      outcome: DrainOutcome | null;
      report: DrainReport | null;
      message: string | null;
    }
  /** The command itself was refused — no drain ever started. */
  | { phase: "failed"; node: string; message: string; refused: boolean };

const IDLE: DrainState = { phase: "idle" };

const EMPTY: DrainReport = {
  cordonUnanswered: false,
  evicted: 0,
  alreadyGone: 0,
  leaving: 0,
  daemonsetPodsLeft: 0,
  staticPodsLeft: 0,
  refused: [],
};

/** What a listener is told the moment a drain ends. */
export type DrainFinished = Extract<
  DrainState,
  { phase: "done" | "failed" }
> & {
  /** After Close the same key can already belong to a different drain. */
  key: string | null;
  context: string;
  sessionId: string;
};

type Ending = Pick<
  Extract<DrainState, { phase: "done" }>,
  "node" | "outcome" | "report" | "message"
>;

/** How long an ending still on its way is waited for before it is called lost. */
export const ENDING_GRACE_MS = 2000;

/** A replacement can have the same context and node names. */
export const drainKey = (
  context: string,
  node: string,
  sessionId = useClusterStore.getState().sessionId
) => JSON.stringify([context, node, sessionId]);

interface DrainStore {
  drains: Named<DrainState>;
  detached: Named<string>;
  /** The drain whose dialog is open, so its ending is not also said in a toast. */
  shown: string | null;
  readingPrevious: string | null;
}

export const useDrainStore = create<DrainStore>(() => ({
  drains: named(),
  detached: named(),
  shown: null,
  readingPrevious: null,
}));

interface Handle {
  context: string;
  node: string;
  sessionId: string;
  finished?: boolean;
  stopByUser?: boolean;
  drainId: string | null;
  pending?: Map<string, Ending>;
  missedBeforeId?: boolean;
  ending?: boolean;
  probe: number;
  stopAttempt: number;
  /**
   * Stop was pressed before there was anything to stop.
   *
   * `startNodeDrain` is a round trip, and the dialog is on screen for all of
   * it — with a Stop button that did nothing, which is worse than no button.
   * The wish is remembered and spent the moment the handle arrives.
   */
  stop?: Stop;
}

const handles = new Map<string, Handle>();
const closed = new Map<
  string,
  Pick<Handle, "context" | "sessionId" | "node"> & {
    timer: ReturnType<typeof setTimeout>;
  }
>();
const finishedBy = new Set<(result: DrainFinished) => void>();

const put = (key: string, state: DrainState) =>
  useDrainStore.setState((s) => ({ drains: withEntry(s.drains, key, state) }));

const keyOf = (drainId: string) =>
  [...handles].find(([, handle]) => handle.drainId === drainId)?.[0];

function notify(result: DrainFinished) {
  for (const tell of [...finishedBy]) tell(result);
}

function announce(key: string, handle: Handle) {
  if (handles.get(key) !== handle) return;
  const state = entryOf(useDrainStore.getState().drains, key);
  if (state?.phase !== "done" && state?.phase !== "failed") return;
  notify({
    key,
    context: handle.context,
    sessionId: handle.sessionId,
    ...state,
  });
}

function ended(key: string, result: Ending) {
  const handle = handles.get(key);
  if (!handle || (handle.finished && !handle.drainId)) return;
  const { drainId } = handle;
  const neverStarted = !handle.drainId && !handle.pending;
  handle.finished = true;
  if (result.outcome !== null) handle.drainId = null;
  const stoppedByUser =
    !!handle.stopByUser &&
    !handle.pending &&
    handle.stop !== "failed" &&
    entryOf(useDrainStore.getState().detached, key) === undefined;
  put(key, { phase: "done", ...result, drainId, stoppedByUser, neverStarted });
  announce(key, handle);
}

function waitForEnding(key: string, handle: Handle) {
  if (handles.get(key) !== handle || handle.finished || handle.ending) return;
  handle.ending = true;
  setTimeout(() => {
    const state = entryOf(useDrainStore.getState().drains, key);
    if (handles.get(key) !== handle || state?.phase !== "running") return;
    const report = state.attempt === 0 ? null : state.report;
    ended(key, { node: state.node, outcome: null, report, message: null });
  }, ENDING_GRACE_MS);
}

async function checkActive(
  key: string,
  handle: Handle,
  id: string,
  delay = LAG_WAIT_MS
) {
  const probe = ++handle.probe;
  try {
    if ((await commands.nodeDrainActive(id)) === false)
      waitForEnding(key, handle);
  } catch {
    setTimeout(() => {
      const state = entryOf(useDrainStore.getState().drains, key);
      if (
        handles.get(key) === handle &&
        handle.probe === probe &&
        !handle.ending &&
        state?.phase === "running" &&
        state.missed
      )
        void checkActive(key, handle, id, Math.min(delay * 2, LAG_WAIT_MAX_MS));
    }, delay);
  }
}

async function subscribe(key: string, handle: Handle, id: string) {
  if (
    handles.get(key) !== handle ||
    handle.stop ||
    handle.finished ||
    handle.ending
  )
    return;
  try {
    await commands.nodeDrainSubscribed(id);
  } catch (error) {
    if (handles.get(key) !== handle || handle.stop || handle.finished) return;
    if (structuredErrorCode(error) === ERROR_CODES.NOT_FOUND) {
      waitForEnding(key, handle);
      return;
    }
    const state = entryOf(useDrainStore.getState().drains, key);
    if (state?.phase === "running") put(key, { ...state, missed: true });
  }
}

let listening: Promise<unknown> | null = null;

/** Up from the first drain on and never taken down: a drain outlives the page that started it. */
function listen(): Promise<unknown> {
  if (listening) return listening;
  const offRelease = subscribeToReleases((live) => {
    for (const [key, handle] of handles)
      if (!live.has(handle.context)) detach(key, handle);
  });
  const off = useClusterStore.subscribe(
    ({ currentContext, sessionId, isConnected }, before) => {
      if (!isConnected || !sessionId || sessionId === before.sessionId) return;
      for (const [key, handle] of handles) {
        if (handle.context === currentContext && handle.sessionId !== sessionId)
          detach(key, handle);
      }
    }
  );
  listening = listenAll([
    listenEvent("drain-progress", ({ payload }) => {
      const key = keyOf(payload.drain_id);
      if (key === undefined || handles.get(key)?.finished) return;
      put(key, {
        phase: "running",
        node: payload.node,
        attempt: payload.attempt,
        report: payload.report,
        stop: handles.get(key)?.stop,
        missed: false,
      });
    }),
    listenEvent("drain-finished", ({ payload }) => {
      const { drain_id: drainId, node, outcome, report, message } = payload;
      const key = keyOf(drainId);
      const ending = { node, outcome, report, message };
      if (key !== undefined) return ended(key, ending);
      const previous = closed.get(drainId);
      if (previous) {
        if (previous.node !== node) return;
        closed.delete(drainId);
        clearTimeout(previous.timer);
        notify({
          phase: "done",
          key: null,
          context: previous.context,
          sessionId: previous.sessionId,
          drainId,
          ...ending,
        });
        return;
      }
      for (const handle of handles.values())
        if (handle.node === node) handle.pending?.set(drainId, ending);
    }),
    listenEvent("event-bridge-lagged", () => {
      useDrainStore.setState((s) => ({
        drains: named(
          entriesOf(s.drains).map(([key, state]) => [
            key,
            state.phase === "running" ? { ...state, missed: true } : state,
          ])
        ),
      }));
      // A lag starts a kubeconfig recheck too. Looking up an id must never release the gate.
      for (const [key, handle] of handles) {
        if (handle.pending) handle.missedBeforeId = true;
        else if (handle.drainId && !handle.finished && !handle.ending)
          void checkActive(key, handle, handle.drainId);
      }
    }),
  ]).catch((error: unknown) => {
    off();
    offRelease();
    listening = null;
    throw error;
  });
  return listening;
}

/** The drain of `node` on `context`, or idle when the window holds none. */
export const drainOf = (
  drains: Named<DrainState>,
  context: string,
  node: string | null
): DrainState => {
  if (!node) return IDLE;
  const key = drainKey(context, node);
  if (entryOf(useDrainStore.getState().detached, key) !== undefined)
    return IDLE;
  return entryOf(drains, key) ?? IDLE;
};

export function isCurrentDrainSession(
  context: string,
  sessionId: string | null
) {
  const current = useClusterStore.getState();
  return (
    !!sessionId &&
    current.isConnected &&
    current.currentContext === context &&
    current.sessionId === sessionId
  );
}

export function canStartDrain(context: string, sessionId: string | null) {
  return (
    isCurrentDrainSession(context, sessionId) &&
    !useClusterStore.getState().checkingEntries.includes(context)
  );
}

export function canWatchDrain(key: string, drainId: string): boolean {
  const handle = handles.get(key);
  return (
    handle?.drainId === drainId &&
    !handle.finished &&
    !handle.ending &&
    entryOf(useDrainStore.getState().detached, key) === undefined
  );
}

export async function startDrain(
  context: string,
  node: string,
  options: DrainOptions,
  sessionId: string | null,
  watching?: (drainId: string) => void
): Promise<void> {
  const key = drainKey(context, node, sessionId);
  if (!sessionId || !canStartDrain(context, sessionId) || handles.has(key))
    return;
  const handle: Handle = {
    context,
    node,
    sessionId,
    drainId: null,
    probe: 0,
    stopAttempt: 0,
  };
  handles.set(key, handle);
  put(key, { phase: "starting", node });

  try {
    await listen();
    if (handle.finished) return;
    await waitForKubeconfig(context);
    if (handles.get(key) !== handle || handle.finished) return;
    if (
      !canStartDrain(context, sessionId) ||
      entryOf(useDrainStore.getState().detached, key) !== undefined
    ) {
      ended(key, { node, outcome: "cancelled", report: null, message: null });
      return;
    }
    handle.pending = new Map();
    try {
      const { drainId } = await commands.startNodeDrain(
        context,
        node,
        options,
        sessionId
      );
      handle.drainId = drainId;
      const ending = handle.pending.get(drainId);
      if (ending) {
        ended(key, ending);
        return;
      }
    } finally {
      delete handle.pending;
    }
    const { drainId } = handle;
    put(key, {
      phase: "running",
      node,
      stop: handle.stop,
      attempt: 0,
      report: EMPTY,
      missed: !!handle.missedBeforeId,
    });
    // A stop pressed before the handle is spent now; the `drain-finished`
    // it is answered with is what ends the dialog.
    if (handle.stop) {
      if (handle.missedBeforeId) void checkActive(key, handle, drainId);
      await requestStop(key, false);
      return;
    }
    // The gate already belongs to this session and expires even while the file is being checked.
    if (handle.missedBeforeId)
      await Promise.race([
        checkActive(key, handle, drainId),
        new Promise<void>((resolve) => setTimeout(resolve, 250)),
      ]);
    if (
      handles.get(key) !== handle ||
      handle.stop ||
      handle.finished ||
      handle.ending
    )
      return;
    watching?.(drainId);
    await subscribe(key, handle, drainId);
  } catch (error) {
    if (handles.get(key) !== handle || handle.finished) return;
    if (handle.drainId) {
      await requestStop(key, false);
      return;
    }
    handle.finished = true;
    put(key, {
      phase: "failed",
      node,
      message: errorToShow(error),
      refused: isRefusal(error),
    });
    announce(key, handle);
  }
}

/** Stop asking. What has already been evicted stays evicted. */
export function stopDrain(context: string, node: string): void {
  void stopDrainByKey(drainKey(context, node));
}

export function stopDrainByKey(key: string) {
  return requestStop(key, true);
}

async function requestStop(key: string, byUser: boolean) {
  const handle = handles.get(key);
  if (!handle || handle.finished) return;
  if (!handle.stop) handle.stopByUser = byUser;
  const attempt = ++handle.stopAttempt;
  const mark = (stop: Stop) => {
    const state = entryOf(useDrainStore.getState().drains, key);
    if (
      handles.get(key) !== handle ||
      attempt !== handle.stopAttempt ||
      (state?.phase !== "running" && state?.phase !== "starting")
    )
      return;
    handle.stop = stop;
    put(key, { ...state, stop });
  };
  mark("requested");
  if (!handle.drainId) {
    if (!handle.pending)
      ended(key, {
        node: handle.node,
        outcome: "cancelled",
        report: null,
        message: null,
      });
    return;
  }
  try {
    await commands.cancelNodeDrain(handle.drainId);
    waitForEnding(key, handle);
  } catch {
    if (!handle.ending) mark("failed");
  }
}

/** Lets a report go once it has been read. A drain still running is kept: forgetting it would not stop it. */
export function forgetDrain(key: string): void {
  const handle = handles.get(key);
  if (handle && !handle.finished) return;
  if (handle?.drainId) {
    const { drainId, context, sessionId, node } = handle;
    closed.set(drainId, {
      context,
      sessionId,
      node,
      timer: setTimeout(() => closed.delete(drainId), OUTCOME_DEADLINE_MS),
    });
  }
  handles.delete(key);
  useDrainStore.setState((s) => ({
    drains: withoutEntry(s.drains, key),
    detached: withoutEntry(s.detached, key),
    readingPrevious: s.readingPrevious === key ? null : s.readingPrevious,
  }));
}

/** Hears every drain end, whichever page started it. Returns how to stop hearing. */
export function onDrainFinished(
  tell: (result: DrainFinished) => void
): () => void {
  finishedBy.add(tell);
  return () => void finishedBy.delete(tell);
}

// Keep the report and the old id until the ending, even after the page is gone.
function detach(key: string, handle: Handle, reset = false) {
  if (entryOf(useDrainStore.getState().detached, key) !== undefined) {
    if (!reset || handle.ending) return;
  } else {
    useDrainStore.setState(({ detached }) => ({
      detached: withEntry(detached, key, handle.context),
    }));
  }
  void requestStop(key, false);
}

keptByName((released) => {
  const reset = released(null);
  for (const [key, handle] of handles) {
    if (released(handle.context)) detach(key, handle, reset);
  }
});
