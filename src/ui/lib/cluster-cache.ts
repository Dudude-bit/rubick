import {
  dehydrate,
  hydrate,
  type QueryClient,
  type DehydratedState,
  type QueryKey,
} from "@tanstack/react-query";

import { keptByName } from "@/lib/kept-by-name";
import { queryKeys } from "@/lib/query-keys";
import { REFRESH_INTERVALS } from "@/lib/refresh";
import { RESOURCE_REGISTRY, ResourceType } from "@/lib/resource-registry";
import { useClusterStore } from "@/stores/clusterStore";

// Only list answers may follow a held connection. Detail, permission and
// credential queries must be asked under the newly focused connection.
const listRoots = new Set([
  ...queryKeys.everyPodRows(),
  ...RESOURCE_REGISTRY.filter(
    ({ kind }) => kind !== ResourceType.Secret
  ).flatMap(({ kind }) => queryKeys.lists(kind)),
]);

function reusable([root, second, ...rest]: QueryKey, context: string) {
  if (root === queryKeys.everyOverview()[0]) return second === context;
  if (root === queryKeys.metrics.all()[0]) return true;
  return typeof root === "string" && listRoots.has(root) && rest.length === 0;
}

const cleared = new WeakMap<QueryClient, string>();

export function takeCacheReset(client: QueryClient, context: string) {
  const target = cleared.get(client);
  cleared.delete(client);
  return target === context;
}

// A reconnect can finish at the front door or on a missing route, while the shell is unmounted.
export function followClusterCache(queryClient: QueryClient) {
  let rebound: string | null = null;
  const held = new Map<string, DehydratedState>();
  const forget = keptByName((released) => {
    const cached = useClusterStore.getState().lastConnected;
    if (cached && released(cached)) rebound = cached;
    for (const name of held.keys()) if (released(name)) held.delete(name);
  });
  const unsubscribe = useClusterStore.subscribe((state, prev) => {
    for (const context of held.keys()) {
      if (!state.live.includes(context)) held.delete(context);
    }
    const leaving = prev.currentContext;
    const cutoff = Date.now() - REFRESH_INTERVALS.steady;
    if (
      leaving !== rebound &&
      prev.isConnected &&
      leaving &&
      state.pendingContext &&
      leaving !== state.pendingContext &&
      state.live.includes(leaving) &&
      !queryClient.isMutating()
    ) {
      held.set(
        leaving,
        dehydrate(queryClient, {
          shouldDehydrateMutation: () => false,
          shouldDehydrateQuery: ({ queryKey, state }) =>
            state.status === "success" &&
            !state.isInvalidated &&
            state.dataUpdatedAt > cutoff &&
            reusable(queryKey, leaving),
        })
      );
    }

    const elsewhere =
      prev.lastConnected !== null && state.lastConnected !== prev.lastConnected;
    const landed = state.isConnected && !prev.isConnected;
    // Signing in again can change accounts without changing context.
    const signedIn = landed && prev.isAuthenticating;
    const target = state.lastConnected;
    if (!elsewhere && !signedIn && !(landed && target && target === rebound))
      return;
    const restore =
      target && prev.live.includes(target) && target !== rebound && !signedIn
        ? held.get(target)
        : undefined;
    rebound = null;
    queryClient.removeQueries();
    if (target) held.delete(target);
    if (restore) {
      // Preserve the original timestamps so a stale list still refreshes in the background.
      restore.queries = restore.queries.filter(
        ({ state }) => state.dataUpdatedAt > cutoff
      );
      hydrate(queryClient, restore);
    }
    if (target) cleared.set(queryClient, target);
    else cleared.delete(queryClient);
  });
  return () => {
    unsubscribe();
    forget();
    cleared.delete(queryClient);
  };
}
