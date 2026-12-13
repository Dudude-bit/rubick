import { useCallback, useEffect, useRef, useState } from "react";

import { commands } from "@/lib/commands";
import { listenAll, listenEvent } from "@/lib/events";
import { errorToShow, isRefusal } from "@/lib/error-utils";
import type { FileEntry, ListedWith } from "@/lib/container-files";
import type { ListingFailure, Via } from "@/generated/types";

/** `unheard` is the window's own: events were dropped while this was read, its end perhaps among them. */
export type FailureReason = ListingFailure | "unheard";

/**
 * Where a listing stands. Four states, and "reading" with no rows is not
 * "empty": the difference is the whole point of streaming the rows in.
 */
export type ListingState =
  | { phase: "idle" }
  | { phase: "reading"; entries: FileEntry[]; startedAt: number }
  | {
      phase: "done";
      entries: FileEntry[];
      /** Which rung answered, or null when Stop came before it had said. */
      with: ListedWith | null;
      /** How long it took, or null when nobody recorded the start. */
      elapsedMs: number | null;
      at: number;
      /** The person pressed Stop; what arrived is not the whole directory. */
      stopped: boolean;
      /** The listing was cut short by the row cap, so this is not all of it. */
      partial: boolean;
      /**
       * Lines the parser could not read, so the count is not the whole —
       * or null when the backend has not answered yet. Zero is a claim.
       */
      unreadable: number | null;
      /**
       * Rows the backend sent that never arrived — a batch the event bridge
       * dropped — or null before `files-done` has said how many it sent.
       */
      lost: number | null;
    }
  | {
      phase: "failed";
      entries: FileEntry[];
      reason: FailureReason;
      message: string;
      exitCode: number | null;
      stderr: string;
      tried: string[];
    };

export interface ContainerFilesTarget {
  pod: string;
  namespace: string;
  container: string;
  path: string;
  via: Via | null;
  /**
   * The container's life, as `uid:restartCount`: a listing taken from one
   * life is not the state of the next, and the tab says so rather than
   * rereading on its own.
   */
  life: string;
}

const EMPTY: FileEntry[] = [];

function interrupted(
  entries: FileEntry[],
  reason: FailureReason,
  message = ""
): ListingState {
  return {
    phase: "failed",
    entries,
    reason,
    message,
    exitCode: null,
    stderr: "",
    tried: [],
  };
}

/**
 * One directory listing, streamed. Subscribes, listens, releases the gate,
 * and stops the stream when the target changes or the tab goes away.
 *
 * `held` is the life the target names being over: what was listed of it
 * stays, and nothing is read in the container that took its place.
 */
export function useContainerFiles(
  target: ContainerFilesTarget | null,
  held: boolean
): {
  state: ListingState;
  stop: () => void;
  reload: () => void;
} {
  const [generation, setGeneration] = useState(0);
  // The state is kept with the key it belongs to, so a new target reads as
  // "reading" from its first render without the effect writing state.
  const [snapshot, setSnapshot] = useState<{
    key: string | null;
    state: ListingState;
  }>({ key: null, state: { phase: "idle" } });
  const streamRef = useRef<string | null>(null);
  const stopWanted = useRef(false);

  const key = target
    ? [
        target.namespace,
        target.pod,
        target.container,
        target.path,
        target.via?.container ?? "",
        target.via?.root ?? "",
        target.life,
        String(generation),
      ].join(" ")
    : null;

  const state: ListingState =
    key === null
      ? { phase: "idle" }
      : snapshot.key === key
        ? snapshot.state
        : held
          ? { phase: "idle" }
          : { phase: "reading", entries: EMPTY, startedAt: 0 };

  useEffect(() => {
    if (!target || key === null || held) return;
    stopWanted.current = false;
    let active = true;
    let ended = false;
    let off: (() => void) | undefined;
    let streamId: string | null = null;
    const only =
      (update: (was: ListingState) => ListingState) =>
      (was: { key: string | null; state: ListingState }) =>
        was.key === key
          ? { key, state: update(was.state) }
          : {
              key,
              state: update({ phase: "reading", entries: EMPTY, startedAt: 0 }),
            };

    const tearDown = (stop: boolean) => {
      ended = true;
      off?.();
      off = undefined;
      if (streamId && streamRef.current === streamId) {
        streamRef.current = null;
        if (stop) void commands.stopFilesListing(streamId).catch(() => {});
      }
      streamId = null;
    };

    const missedEnd = () => {
      if (ended) return;
      tearDown(true);
      setSnapshot(
        only((was) =>
          was.phase === "reading" ? interrupted(was.entries, "unheard") : was
        )
      );
    };

    (async () => {
      try {
        const id = await commands.listContainerFiles(
          target.pod,
          target.namespace,
          target.container,
          target.path,
          target.via
        );
        if (!active || stopWanted.current) {
          void commands.stopFilesListing(id).catch(() => {});
          return;
        }
        streamId = id;
        streamRef.current = id;
        setSnapshot({
          key,
          state: { phase: "reading", entries: EMPTY, startedAt: Date.now() },
        });
        off = await listenAll([
          listenEvent("files-batch", ({ payload }) => {
            if (ended || payload.stream_id !== id) return;
            // Stop can be followed by the last buffered batch before Done.
            setSnapshot(
              only((was) =>
                was.phase === "reading" || (was.phase === "done" && was.stopped)
                  ? { ...was, entries: [...was.entries, ...payload.entries] }
                  : was
              )
            );
          }),
          listenEvent("files-done", ({ payload }) => {
            if (ended || payload.stream_id !== id) return;
            tearDown(false);
            setSnapshot(
              only((was) => {
                if (was.phase !== "reading" && was.phase !== "done") return was;
                const stopped = was.phase === "done" && was.stopped;
                if (!stopped && payload.partial && payload.entries === 0)
                  return interrupted(was.entries, "failed");
                return {
                  phase: "done",
                  entries: was.entries,
                  with: payload.with,
                  elapsedMs: payload.elapsed_ms,
                  at: Date.now(),
                  stopped,
                  partial: stopped || payload.partial,
                  unreadable: payload.unreadable,
                  lost: Math.max(0, payload.entries - was.entries.length),
                };
              })
            );
          }),
          listenEvent("files-failed", ({ payload }) => {
            if (ended || payload.stream_id !== id) return;
            tearDown(false);
            setSnapshot(
              only((was) =>
                was.phase !== "reading"
                  ? was
                  : {
                      phase: "failed",
                      entries: was.entries,
                      reason: payload.reason,
                      message: payload.message,
                      exitCode: payload.exit_code,
                      stderr: payload.stderr,
                      tried: payload.tried,
                    }
              )
            );
          }),
          listenEvent("event-bridge-lagged", missedEnd),
        ]);
        if (!active || ended || stopWanted.current) {
          tearDown(true);
          return;
        }
        if (!(await commands.filesSubscribed(id))) missedEnd();
      } catch (error) {
        if (!active || ended) return;
        tearDown(true);
        if (stopWanted.current) return;
        setSnapshot(
          only((was) =>
            interrupted(
              was.phase === "idle" ? EMPTY : was.entries,
              isRefusal(error) ? "refused" : "failed",
              errorToShow(error)
            )
          )
        );
      }
    })();

    return () => {
      active = false;
      tearDown(true);
      // A read taken down unfinished is not a listing to come back to.
      setSnapshot((was) =>
        was.key === key && was.state.phase === "reading"
          ? { key: null, state: { phase: "idle" } }
          : was
      );
    };
    // `target` is read through `key`: a new object with the same facts is
    // the same listing, and re-subscribing on it would restart the read.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [key, held]);

  const stop = useCallback(() => {
    if (key === null) return;
    stopWanted.current = true;
    const id = streamRef.current;
    if (id) {
      streamRef.current = null;
      void commands.stopFilesListing(id).catch(() => {});
    }
    const at = Date.now();
    setSnapshot((was) => {
      const reading = was.key === key ? was.state : null;
      if (reading && reading.phase !== "reading") return was;
      return {
        key,
        state: {
          phase: "done",
          entries: reading?.entries ?? EMPTY,
          with: null,
          elapsedMs: reading?.startedAt ? at - reading.startedAt : null,
          at,
          stopped: true,
          partial: true,
          unreadable: null,
          lost: null,
        },
      };
    });
  }, [key]);

  const reload = useCallback(() => setGeneration((g) => g + 1), []);

  return { state, stop, reload };
}
