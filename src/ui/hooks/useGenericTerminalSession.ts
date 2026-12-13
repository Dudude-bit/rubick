import { useState, useRef, useCallback, useEffect } from "react";
import { ERROR_CODES, errorCode, errorToShow } from "@/lib/error-utils";
import { commands } from "@/lib/commands";
import { useT } from "@/i18n/useT";
import { listenEvent } from "@/lib/events";

export type SessionStatus =
  | "idle"
  | "connecting"
  | "connected"
  | "closed"
  | "error";

interface UseGenericTerminalSessionProps {
  sessionId: string | null;
  onOutput?: (data: string) => void;
  onClose?: (status?: string | null) => void;
  /**
   * Whatever the session printed before this pane existed. Drained once,
   * after the live listener, so nothing falls into the gap between the two.
   */
  replay?: () => string;
  /** `false` leaves the session running when the pane goes; its owner ends it. */
  ownsSession?: boolean;
}

/**
 * Generic terminal session hook that works with any session ID.
 * Does not know about pods, processes, or any specific session type.
 */
export function useGenericTerminalSession({
  sessionId,
  onOutput,
  onClose,
  replay,
  ownsSession = true,
}: UseGenericTerminalSessionProps) {
  const [status, setStatus] = useState<SessionStatus>("idle");
  const [error, setError] = useState<string | null>(null);
  const unlistenRef = useRef<(() => void)[]>([]);
  const statusRef = useRef<SessionStatus>("idle");
  // A component is mounted while its own effects run. Starting this at `false`
  // meant the effect below — declared first, so it runs first — could not tell
  // that it was, and skipped the `setStatus("connected")` that every keystroke
  // is gated on. It only bit when the session id was already known at mount,
  // which is what happens the first time the lazy xterm chunk loads slower
  // than `openPodShell` answers.
  const isMountedRef = useRef(true);
  const currentSessionIdRef = useRef<string | null>(null);
  // Every resize that reaches busybox 1.36 draws another prompt; only a new
  // size is worth sending.
  const sentSizeRef = useRef<string | null>(null);

  // Use refs for callbacks to avoid re-running effect when they change
  const onOutputRef = useRef(onOutput);
  const onCloseRef = useRef(onClose);
  const replayRef = useRef(replay);
  const ownsRef = useRef(ownsSession);

  // Keep refs up to date
  const t = useT();
  // Held in a ref like its neighbours: the listener effect must not tear down
  // and re-register every time the reader changes language.
  const tRef = useRef(t);

  useEffect(() => {
    tRef.current = t;
    onOutputRef.current = onOutput;
    onCloseRef.current = onClose;
    replayRef.current = replay;
    ownsRef.current = ownsSession;
  }, [onOutput, onClose, replay, ownsSession, t]);

  // `send` and `resize` are called from xterm's own handlers rather than from
  // a render, so they read the status from a ref — which was declared and then
  // never written. Every keystroke typed into a pod shell was compared against
  // a permanent "idle" and dropped.
  useEffect(() => {
    statusRef.current = status;
  }, [status]);

  const cleanupSession = useCallback(async () => {
    unlistenRef.current.forEach((u) => u());
    unlistenRef.current = [];

    const sid = currentSessionIdRef.current;
    if (sid) {
      currentSessionIdRef.current = null;
      try {
        await commands.closeTerminal(sid);
      } catch (err) {
        console.error("Failed to close terminal session:", err);
      }
      if (isMountedRef.current) {
        setStatus("closed");
      }
    } else {
      if (isMountedRef.current) {
        setStatus("idle");
      }
    }
  }, []);

  const send = useCallback(async (data: string) => {
    const sid = currentSessionIdRef.current;
    if (sid && statusRef.current === "connected") {
      try {
        await commands.terminalInput(sid, data);
      } catch (err) {
        console.error("Failed to send terminal input:", err);
      }
    }
  }, []);

  const resize = useCallback(async (cols: number, rows: number) => {
    const sid = currentSessionIdRef.current;
    const size = `${sid} ${cols}x${rows}`;
    if (
      sid &&
      statusRef.current === "connected" &&
      sentSizeRef.current !== size
    ) {
      sentSizeRef.current = size;
      try {
        await commands.terminalResize(sid, cols, rows);
      } catch (err) {
        console.error("Failed to resize terminal:", err);
      }
    }
  }, []);

  // Setup listeners when sessionId changes
  useEffect(() => {
    let cleanupCalled = false;

    // Local cleanup function to avoid dependency issues
    const cleanup = () => {
      if (cleanupCalled) return;
      cleanupCalled = true;

      unlistenRef.current.forEach((u) => u());
      unlistenRef.current = [];

      const sid = currentSessionIdRef.current;
      if (sid) {
        currentSessionIdRef.current = null;
        if (ownsRef.current)
          commands.closeTerminal(sid).catch((err) => {
            console.error("Failed to close terminal session:", err);
          });
        if (isMountedRef.current) {
          setStatus("closed");
        }
      } else {
        if (isMountedRef.current) {
          setStatus("idle");
        }
      }
    };

    if (!sessionId) {
      cleanup();
      return;
    }

    currentSessionIdRef.current = sessionId;
    if (isMountedRef.current) {
      setStatus("connected");
      setError(null);
    }

    const setupListeners = async () => {
      // Check if cleanup was called during async setup
      if (cleanupCalled) return;

      try {
        let probe = 0;
        let unverified = false;
        const unlistenOutput = await listenEvent("terminal-output", (event) => {
          if (cleanupCalled || event.payload.session_id !== sessionId) return;
          if (unverified) {
            probe++;
            unverified = false;
            setError(null);
          }
          onOutputRef.current?.(event.payload.data);
        });
        if (cleanupCalled) {
          unlistenOutput();
          return;
        }
        unlistenRef.current.push(unlistenOutput);

        // Between two synchronous statements, so nothing reaches both. After
        // the next `await`, a round trip's bytes would print twice.
        const earlier = replayRef.current?.();
        if (earlier && onOutputRef.current) {
          onOutputRef.current(earlier);
        }

        const closed = (status: string | null) => {
          if (cleanupCalled || currentSessionIdRef.current !== sessionId)
            return;
          unlistenRef.current.forEach((u) => u());
          unlistenRef.current = [];
          currentSessionIdRef.current = null;
          if (isMountedRef.current) {
            setError(null);
            setStatus("closed");
          }
          if (onCloseRef.current) onCloseRef.current(status);
        };
        const unlistenClosed = await listenEvent("terminal-closed", (event) => {
          if (event.payload.session_id === sessionId)
            closed(event.payload.status);
        });
        if (cleanupCalled) {
          unlistenClosed();
          return;
        }
        unlistenRef.current.push(unlistenClosed);

        // A dropped `terminal-closed` leaves this pane connected to nothing.
        // Saying "still listening" is refused for a session that is gone.
        const unlistenLagged = await listenEvent("event-bridge-lagged", () => {
          const attempt = ++probe;
          unverified = true;
          const current = () =>
            !cleanupCalled &&
            currentSessionIdRef.current === sessionId &&
            attempt === probe;
          void commands.terminalSubscribed(sessionId).then(
            () => {
              if (!current()) return;
              unverified = false;
              setError(null);
            },
            (reason: unknown) => {
              if (!current()) return;
              // mark_subscribed returns a terminal error only for an absent id.
              if (errorCode(reason) === ERROR_CODES.TERMINAL) closed(null);
              else setError(errorToShow(reason));
            }
          );
        });
        if (cleanupCalled) {
          unlistenLagged();
          return;
        }
        unlistenRef.current.push(unlistenLagged);

        // Both listeners are now installed. Tell the backend it's safe
        // to start reading from the adapter — without this signal the
        // I/O loop blocks (or, after the 60s safety timeout, fires into
        // the void). See `terminal::manager::create_session`.
        //
        // A failure HERE is benign: the listeners are installed and
        // will catch whatever events do fire. The most likely cause
        // is a race where the auth flow already finished (success or
        // error) before we got to subscribe, so the backend removed
        // the session and `mark_subscribed` returns "Session not
        // found". Surfacing that as "Failed to setup terminal
        // listeners" is misleading — the listeners are fine. Log and
        // move on.
        try {
          await commands.terminalSubscribed(sessionId);
        } catch (subscribeErr) {
          if (errorCode(subscribeErr) === ERROR_CODES.TERMINAL) {
            closed(null);
            return;
          }
          console.warn(
            "terminalSubscribed rejected (session likely closed already, listeners still installed):",
            subscribeErr
          );
        }
      } catch (err) {
        if (cleanupCalled) return;
        console.error("Failed to setup terminal listeners:", err);
        if (isMountedRef.current) {
          setStatus("error");
          setError(tRef.current("action", "terminalListenersFailed"));
        }
      }
    };

    setupListeners();

    // Cleanup on sessionId change or unmount
    return cleanup;
  }, [sessionId]);

  // Track mount state
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  return {
    status,
    error,
    send,
    resize,
    disconnect: cleanupSession,
  };
}
