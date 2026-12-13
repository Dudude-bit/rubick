import { useEffect } from "react";

import { useClusterStore } from "@/stores/clusterStore";
import { listenAll, listenEvent } from "@/lib/events";
import { errorToShow } from "@/lib/error-utils";
import { useTerminalSessionStore } from "@/stores/terminalSessionStore";

/**
 * Keeps the store on the backend's list: every change arrives as the whole
 * list, and the first read covers whatever opened before the window did.
 */
export function useTerminalSessionSync(): void {
  const client = useClusterStore((state) => state.connectionAttemptId);
  const attempt = useTerminalSessionStore((state) => state.subscriptionAttempt);
  useEffect(() => {
    const { replace, refresh } = useTerminalSessionStore.getState();
    const controller = new AbortController();
    const { signal } = controller;
    let heard = false;
    const off = listenAll([
      listenEvent("terminal-sessions", ({ payload }) => {
        if (signal.aborted) return;
        heard = true;
        replace(payload.sessions);
      }),
      listenEvent("event-bridge-lagged", () => {
        if (!signal.aborted) void refresh(signal);
      }),
    ]);
    void off.then(
      async () => {
        if (signal.aborted) return;
        if (!heard) await refresh(signal);
        if (!signal.aborted)
          useTerminalSessionStore.setState({ subscriptionFailed: null });
      },
      (error: unknown) => {
        if (signal.aborted) return;
        useTerminalSessionStore.setState({
          subscriptionFailed: errorToShow(error),
        });
        void refresh(signal);
      }
    );
    return () => {
      controller.abort();
      void off.then(
        (unlisten) => unlisten(),
        () => undefined
      );
    };
  }, [client, attempt]);
}
