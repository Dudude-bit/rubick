import { scopeCacheKey } from "@/lib/namespace-scope";
import type { ResourceCounts, Scoped, NamespaceLoad } from "@/generated/types";
import { shouldGroup, type RowGrouping } from "@/components/ui/row-grouping";
import {
  ResourceType,
  listQueryFor,
  type ResourceKind,
} from "@/lib/resource-registry";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { readOverview } from "@/hooks/useClusterOverview";
import { queryKeys } from "@/lib/query-keys";
import { useClusterStore } from "@/stores/clusterStore";

const COUNT_KEY: Partial<Record<ResourceKind, keyof ResourceCounts>> = {
  [ResourceType.Event]: "events",
  [ResourceType.Pod]: "pods",
  [ResourceType.Deployment]: "deployments",
  [ResourceType.StatefulSet]: "statefulSets",
  [ResourceType.DaemonSet]: "daemonSets",
  [ResourceType.Job]: "jobs",
  [ResourceType.CronJob]: "cronJobs",
  [ResourceType.Node]: "nodes",
  [ResourceType.Namespace]: "namespaces",
  [ResourceType.Service]: "services",
  [ResourceType.Endpoints]: "endpoints",
  [ResourceType.Ingress]: "ingresses",
  [ResourceType.NetworkPolicy]: "networkPolicies",
  [ResourceType.PersistentVolumeClaim]: "persistentVolumeClaims",
  [ResourceType.ConfigMap]: "configMaps",
  [ResourceType.Secret]: "secrets",
};

function podCaptions<T>(
  namespaces: NamespaceLoad[] | undefined,
  total: number | null,
  grouping: RowGrouping<T>
) {
  // Keep the grouped column layout on a cold start, without inventing a
  // separate caption line. A cluster with just one group will have none.
  if (!namespaces?.length) return total === null ? [] : undefined;
  const sizes = namespaces
    .filter((ns) => ns.podCount)
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
    .map((ns) => ns.podCount ?? 0);
  if (!shouldGroup(sizes, grouping)) return undefined;
  let row = 0;
  const captions = sizes.map((size) => {
    const start = row;
    row += size;
    return start;
  });
  return row === total ? captions : undefined;
}

/** Only the selected scope can tell us how many rows to hold. */
export function useListEstimate<T>(
  kind: ResourceKind | null | undefined,
  grouping?: RowGrouping<T>
) {
  const queryClient = useQueryClient();
  const context = useClusterStore((s) => s.currentContext);
  const scope = useClusterStore((s) => s.namespaceScope);
  const key = kind ? COUNT_KEY[kind] : undefined;
  const { data } = useQuery({
    queryKey: queryKeys.clusterOverview(context, scope),
    queryFn: () => readOverview(scope),
    enabled: false,
    select: (overview) => ({
      count: key ? overview.counts[key] : null,
      namespaces:
        kind === ResourceType.Pod && grouping ? overview.namespaces : undefined,
    }),
  });
  let count = data?.count ?? null;
  if (count === null && kind) {
    const namespace = listQueryFor(kind).namespaced
      ? scopeCacheKey(scope)
      : null;
    const list =
      kind === ResourceType.Pod
        ? queryKeys.podRows(namespace)
        : queryKeys.resources(kind, namespace);
    const answer = queryClient.getQueryData<Scoped<unknown>>(list);
    count = answer?.rows?.length ?? null;
  }
  const captions =
    kind === ResourceType.Pod && grouping && scope.length !== 1
      ? podCaptions(data?.namespaces, count, grouping)
      : undefined;
  return { count, captions };
}

/**
 * When the sidebar's count of this kind in the window's scope last answered,
 * or `null` where it has not: a read of the same list that came back.
 */
export function useCountedAt(kind: ResourceKind | null | undefined) {
  const context = useClusterStore((s) => s.currentContext);
  const scope = useClusterStore((s) => s.namespaceScope);
  const key = kind ? COUNT_KEY[kind] : undefined;
  const { data: counted, dataUpdatedAt } = useQuery({
    queryKey: queryKeys.clusterOverview(context, scope),
    queryFn: () => readOverview(scope),
    enabled: false,
    select: (overview) => key !== undefined && overview.counts[key] !== null,
  });
  return counted ? dataUpdatedAt : null;
}
