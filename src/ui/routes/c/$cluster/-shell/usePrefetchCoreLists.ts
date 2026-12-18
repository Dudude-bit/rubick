/**
 * Warm the lists every session opens, the moment there is a cluster.
 *
 * Loading is lazy per page, and the first thing anybody does after
 * connecting is open one of the same three screens — which then spends its
 * first second asking a question the app could already have answered. This
 * prefetches into the exact keys those pages read, so they open from cache
 * and revalidate behind the rows; the watches keep the answer warm from
 * there. Once per cluster and namespace scope, not per visit.
 */

import { useEffect, useRef } from "react";
import {
  dehydrate,
  hydrate,
  useQueryClient,
  type DehydratedState,
  type QueryKey,
} from "@tanstack/react-query";

import { readOverview } from "@/hooks/useClusterOverview";
import { commands } from "@/lib/commands";
import { keptByName } from "@/lib/kept-by-name";
import { listPodRows } from "@/lib/pod-rows";
import { scopeCacheKey, wireScope } from "@/lib/namespace-scope";
import { EVERY_NAMESPACE, queryKeys } from "@/lib/query-keys";
import { REFRESH_INTERVALS, STALE_TIMES } from "@/lib/refresh";
import { RESOURCE_REGISTRY, ResourceType } from "@/lib/resource-registry";
import { useClusterStore } from "@/stores/clusterStore";

/**
 * The kubeconfig files changed since the cache was last emptied, so the name
 * it was filled under may be another cluster's. Outside the hook: the layout
 * that mounts it is gone at the front door, where the files change too.
 */
let rebound = false;
keptByName(() => {
  rebound = true;
});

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

export function usePrefetchCoreLists(): void {
  const isConnected = useClusterStore((state) => state.isConnected);
  // The selection, not `currentNamespace`: several namespaces have no wire
  // value, and warming the whole cluster's lists for them read keys no page
  // was on — lists a namespace-scoped token is refused besides.
  const namespaceScope = useClusterStore((state) => state.namespaceScope);
  const context = useClusterStore((state) => state.currentContext);
  const queryClient = useQueryClient();
  const warmed = useRef<string | null>(null);
  const dropped = useRef<string | null>(null);

  // A resource key does not carry the context: `["pods","default"]` is the
  // same entry in every cluster. So the cluster left behind is dropped in the
  // same beat the store lands on another, before the first frame under the
  // new name can draw it. Invalidating instead left it on screen until the
  // refetch answered, and forever where the new cluster refuses the read.
  // A landing under the name it left is another cluster too, once the
  // kubeconfig files changed in between.
  useEffect(() => {
    const held = new Map<string, DehydratedState>();
    const forget = keptByName(() => held.clear());
    const unsubscribe = useClusterStore.subscribe((state, prev) => {
      for (const context of held.keys()) {
        if (!state.live.includes(context)) held.delete(context);
      }
      const leaving = prev.currentContext;
      const cutoff = Date.now() - REFRESH_INTERVALS.steady;
      if (
        !rebound &&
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
        prev.lastConnected !== null &&
        state.lastConnected !== prev.lastConnected;
      const landed = state.isConnected && !prev.isConnected;
      // Signing in again can change accounts without changing context.
      const signedIn = landed && prev.isAuthenticating;
      if (!elsewhere && !signedIn && !(landed && rebound)) return;
      const target = state.lastConnected;
      const restore =
        target && prev.live.includes(target) && !rebound && !signedIn
          ? held.get(target)
          : undefined;
      rebound = false;
      queryClient.removeQueries();
      if (target) held.delete(target);
      if (restore) {
        // Preserve the original timestamps so a stale list still refreshes in the background.
        restore.queries = restore.queries.filter(
          ({ state }) => state.dataUpdatedAt > cutoff
        );
        hydrate(queryClient, restore);
      }
      dropped.current = target;
    });
    return () => {
      unsubscribe();
      forget();
    };
  }, [queryClient]);

  useEffect(() => {
    if (!isConnected || context === null) {
      // Between sessions the ref forgets: the next landing must flush and
      // warm again even for the same cluster and scope, because everything
      // asked while disconnected — a probe, a list, a count — was answered
      // by nothing, and "once per scope" kept those answers on screen over
      // the reconnected session.
      warmed.current = null;
      return;
    }
    const key = scopeCacheKey(namespaceScope);
    const scope = `${context}/${key ?? EVERY_NAMESPACE}`;
    if (warmed.current === scope) return;
    const landing = warmed.current === null;
    warmed.current = scope;

    const switched = dropped.current === context;
    if (switched) {
      dropped.current = null;
    } else if (landing) {
      // Everything asked before this connection stood was answered by
      // nothing — a restored route fires its list the moment it mounts,
      // caches the error, and sat on "No cluster connected" over a
      // connected cluster. A connection landing is the one moment every
      // cached answer is stale.
      void queryClient.invalidateQueries(undefined, { cancelRefetch: false });
    }

    const wire = wireScope(namespaceScope);

    // The rail marks pre-switch counts as held until this session confirms
    // them. Share that read with Overview without resetting the lists.
    void queryClient.prefetchQuery({
      queryKey: queryKeys.clusterOverview(context, namespaceScope),
      queryFn: () => readOverview(namespaceScope),
      staleTime: switched ? 0 : STALE_TIMES.overview,
    });

    void queryClient.prefetchQuery({
      queryKey: queryKeys.podRows(key),
      queryFn: ({ signal }) => listPodRows(wire, signal),
      staleTime: STALE_TIMES.resourceList,
    });
    void queryClient.prefetchQuery({
      queryKey: queryKeys.resources(ResourceType.Deployment, key),
      queryFn: () => commands.listDeploymentsIn(wire),
      staleTime: STALE_TIMES.resourceList,
    });
    void queryClient.prefetchQuery({
      queryKey: queryKeys.resources(ResourceType.Service, key),
      queryFn: () => commands.listServicesIn(wire),
      staleTime: STALE_TIMES.resourceList,
    });
  }, [isConnected, context, namespaceScope, queryClient]);
}
