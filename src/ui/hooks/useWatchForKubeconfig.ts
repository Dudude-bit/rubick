import { useEffect } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";

import { listenEvent } from "@/lib/events";
import { queryKeys } from "@/lib/query-keys";
import { useClusterStore } from "@/stores/clusterStore";

/** A pending first read can otherwise restore an earlier file selection. */
export function resetKubeconfigQueries(client: QueryClient) {
  for (const queryKey of [
    queryKeys.kubeconfigPath(),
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
    const pending = listenEvent("kubeconfig-changed", (event) => {
      resetKubeconfigQueries(client);
      void useClusterStore.getState().entriesChanged(event.payload.changed);
    });
    return () => {
      void pending.then((off) => off());
    };
  }, [client]);
}
