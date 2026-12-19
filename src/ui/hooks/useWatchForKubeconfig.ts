import { useEffect } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";

import { commands } from "@/lib/commands";
import { namesRebound } from "@/lib/kept-by-name";
import { logError } from "@/lib/logger";
import { listenBridgeLag, listenEvent } from "@/lib/events";
import { queryKeys } from "@/lib/query-keys";
import { useClusterStore } from "@/stores/clusterStore";

/** A pending first read can otherwise restore an earlier file selection. */
export function resetKubeconfigQueries(client: QueryClient) {
  for (const queryKey of [
    queryKeys.kubeconfigPaths(),
    queryKeys.kubeconfigSource(),
    queryKeys.contexts(),
  ])
    void client.resetQueries({ queryKey });
}

/**
 * Installed once, by the shell. The backend looks at the kubeconfig while
 * the app runs and says which contexts' entries changed; a connected one
 * was built from the old entry and goes on dialling a cluster that may be
 * gone, so it is connected again from the new one.
 */
export function useWatchForKubeconfig(): void {
  const client = useQueryClient();
  useEffect(() => {
    let active = true;
    let notice = 0;
    const checking = new Set<string>();
    let retry: ReturnType<typeof setTimeout> | null = null;
    let lagged: ReturnType<typeof setTimeout> | null = null;
    const apply = async (changed: string[], turn: number) => {
      // The window may already have connected to the entry that triggered the event.
      while (active && turn === notice) {
        const before = useClusterStore.getState().connectionAttemptId;
        let stale: string[];
        try {
          stale = await commands.kubeconfigReconnects(changed);
        } catch {
          if (!active || turn !== notice) return;
          logError("Could not verify the current kubeconfig sessions", {
            context: "kubeconfig",
          });
          retry = setTimeout(() => void apply(changed, turn), 2000);
          return;
        }
        if (!active || turn !== notice) return;
        const now = useClusterStore.getState();
        if (now.connectionAttemptId !== before) continue;
        checking.clear();
        return now.entriesChanged(stale);
      }
    };
    const check = (changed: string[]) => {
      if (!active) return;
      resetKubeconfigQueries(client);
      if (!changed.length) {
        void useClusterStore.getState().entriesChanged([]);
        return;
      }
      if (retry !== null) clearTimeout(retry);
      for (const name of changed) checking.add(name);
      void apply([...checking], ++notice);
    };
    const pending = listenEvent("kubeconfig-changed", ({ payload }) => {
      if (!active) return;
      if (payload.changed.length) namesRebound();
      check(payload.changed);
    });
    const lag = listenBridgeLag((_missed, wait) => {
      if (!active || lagged !== null) return;
      lagged = setTimeout(() => {
        lagged = null;
        const { currentContext, pendingContext, live } =
          useClusterStore.getState();
        check(
          [currentContext, pendingContext, ...live].filter(
            (n): n is string => n !== null
          )
        );
      }, wait);
    });
    return () => {
      active = false;
      if (retry !== null) clearTimeout(retry);
      if (lagged !== null) clearTimeout(lagged);
      void lag.then((off) => off());
      void pending.then((off) => off());
    };
  }, [client]);
}
