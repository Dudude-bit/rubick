import { useEffect } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";

import { commands } from "@/lib/commands";
import { nameIsAnotherCluster, namesRebound } from "@/lib/kept-by-name";
import { entryOf } from "@/lib/named";
import { resetTimelines } from "@/hooks/useTimeline";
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
    const initial = useClusterStore.getState();
    let revision = initial.kubeconfigRevision;
    const checking = new Set(initial.checkingEntries);
    let retry: ReturnType<typeof setTimeout> | null = null;
    let lagged: ReturnType<typeof setTimeout> | null = null;
    const publish = (changed = false, missed = false) => {
      const names = [...checking];
      useClusterStore.setState({
        checkingEntries: names,
        kubeconfigRevision: revision,
      });
      if (changed) namesRebound({ names, checking: true, missed });
    };
    const includeHeld = () => {
      const { currentContext, pendingContext, live } =
        useClusterStore.getState();
      for (const name of [currentContext, pendingContext, ...live]) {
        if (name !== null) checking.add(name);
      }
    };
    const apply = async (turn: number) => {
      // The window may already have connected to the entry that triggered the event.
      while (active && turn === notice) {
        const before = useClusterStore.getState().connectionAttemptId;
        const changed = [...checking];
        let answer;
        try {
          answer = await commands.kubeconfigReconnects(changed);
        } catch {
          if (!active || turn !== notice) return;
          logError("Could not verify the current kubeconfig sessions", {
            context: "kubeconfig",
          });
          retry = setTimeout(() => void apply(turn), 2000);
          return;
        }
        if (!active || turn !== notice) return;
        const now = useClusterStore.getState();
        if (answer.revision > revision) {
          revision = answer.revision;
          includeHeld();
          publish(true, true);
          resetKubeconfigQueries(client);
        }
        if (now.connectionAttemptId !== before) {
          includeHeld();
          publish();
          continue;
        }
        if (checking.size > changed.length) continue;
        checking.clear();
        const done = now.entriesChanged(answer.stale);
        if (active && turn === notice) publish();
        return done;
      }
    };
    const check = (changed: string[], catchUp = false, observed = false) => {
      if (!active) return;
      resetKubeconfigQueries(client);
      if (!catchUp && !changed.length) {
        void useClusterStore.getState().entriesChanged([]);
        return;
      }
      if (retry !== null) clearTimeout(retry);
      for (const name of changed) checking.add(name);
      if (catchUp) includeHeld();
      publish(observed, catchUp);
      void apply(++notice);
    };
    const pending = listenEvent("kubeconfig-changed", ({ payload }) => {
      if (!active) return;
      if (payload.revision <= revision) {
        if (!payload.changed.length) check([]);
        return;
      }
      const missed = !payload.changed.length || payload.revision > revision + 1;
      revision = payload.revision;
      check(payload.changed, missed, true);
    });
    const replaced = listenEvent("cluster-replaced", ({ payload }) => {
      if (!active) return;
      const { context, session_id } = payload;
      if (
        entryOf(useClusterStore.getState().lastSessions, context) !== session_id
      )
        return;
      check([context], false, true);
      void resetTimelines(client, context);
      nameIsAnotherCluster(context);
    });
    const lag = listenBridgeLag((_missed, wait) => {
      if (!active || lagged !== null) return;
      ++notice;
      includeHeld();
      publish();
      lagged = setTimeout(() => {
        lagged = null;
        check([], true);
      }, wait);
    });
    if (checking.size) check([], true);
    return () => {
      active = false;
      if (retry !== null) clearTimeout(retry);
      if (lagged !== null) clearTimeout(lagged);
      void lag.then((off) => off());
      void pending.then((off) => off());
      void replaced.then((off) => off());
    };
  }, [client]);
}
