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
import { useQueryClient } from "@tanstack/react-query";

import { takeCacheReset } from "@/lib/cluster-cache";
import { readOverview } from "@/hooks/useClusterOverview";
import { commands } from "@/lib/commands";
import { listPodRows } from "@/lib/pod-rows";
import { scopeCacheKey, wireScope } from "@/lib/namespace-scope";
import { EVERY_NAMESPACE, queryKeys } from "@/lib/query-keys";
import { STALE_TIMES } from "@/lib/refresh";
import { ResourceType } from "@/lib/resource-registry";
import { useClusterStore } from "@/stores/clusterStore";

export function usePrefetchCoreLists(): void {
  const isConnected = useClusterStore((state) => state.isConnected);
  // The selection, not `currentNamespace`: several namespaces have no wire
  // value, and warming the whole cluster's lists for them read keys no page
  // was on — lists a namespace-scoped token is refused besides.
  const namespaceScope = useClusterStore((state) => state.namespaceScope);
  const context = useClusterStore((state) => state.currentContext);
  const queryClient = useQueryClient();
  const warmed = useRef<string | null>(null);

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

    const switched = takeCacheReset(queryClient, context);
    if (!switched && landing) {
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
