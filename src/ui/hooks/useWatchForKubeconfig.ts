import { useEffect } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";

import { commands } from "@/lib/commands";
import { namesRebound } from "@/lib/kept-by-name";
import { logError } from "@/lib/logger";
import { listenEvent } from "@/lib/events";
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
    const apply = async (changed: string[], turn: number) => {
      // The window may already have connected to the entry that triggered the event.
      while (active) {
        const before = useClusterStore.getState().connectionAttemptId;
        const stale = await commands.kubeconfigReconnects(changed).catch(() => {
          logError("Could not verify the current kubeconfig sessions", {
            context: "kubeconfig",
          });
          return changed;
        });
        if (!active || turn !== notice) return;
        const now = useClusterStore.getState();
        if (now.connectionAttemptId !== before) continue;
        checking.clear();
        return now.entriesChanged(stale);
      }
    };
    const pending = listenEvent("kubeconfig-changed", (event) => {
      if (!active) return;
      const { changed } = event.payload;
      if (changed.length) namesRebound();
      resetKubeconfigQueries(client);
      if (!changed.length) {
        void useClusterStore.getState().entriesChanged([]);
        return;
      }
      for (const name of changed) checking.add(name);
      void apply([...checking], ++notice);
    });
    return () => {
      active = false;
      void pending.then((off) => off());
    };
  }, [client]);
}
