import { useEffect } from "react";

import { useClusterStore } from "@/stores/clusterStore";
import { listenEvent } from "@/lib/events";
import { useTerminalSessionStore } from "@/stores/terminalSessionStore";

/**
 * Keeps the store on the backend's list: every change arrives as the whole
 * list, and the first read covers whatever opened before the window did.
 */
export function useTerminalSessionSync(): void {
  const client = useClusterStore((state) => state.connectionAttemptId);
  useEffect(() => {
    const { replace, refresh } = useTerminalSessionStore.getState();
    const controller = new AbortController();
    const { signal } = controller;
    let heard = false;
    const off = listenEvent("terminal-sessions", ({ payload }) => {
      if (signal.aborted) return;
      heard = true;
      replace(payload.sessions);
    });
    const lagged = listenEvent("event-bridge-lagged", () => {
      if (!signal.aborted) void refresh(signal);
    });
    void off
      .catch(() => undefined)
      .then(() => {
        if (!heard && !signal.aborted) void refresh(signal);
      });
    return () => {
      controller.abort();
      for (const each of [off, lagged])
        void each.then(
          (unlisten) => unlisten(),
          () => undefined
        );
    };
  }, [client]);
}
