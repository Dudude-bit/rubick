import { useMemo } from "react";

import type { ClusterHealthSummary } from "@/generated/types";
import { useLiveQueries } from "@/hooks/useLiveQuery";
import { commands } from "@/lib/commands";
import { queryKeys } from "@/lib/query-keys";
import { useClusterStore } from "@/stores/clusterStore";

export function useClusterHealth(contexts: readonly string[]): {
  data: ClusterHealthSummary[];
  isPending: boolean;
  isFetching: boolean;
  error: Error | null;
  refetch: () => void;
} {
  const names = useMemo(() => [...contexts], [contexts]);
  const kubeconfigRevision = useClusterStore(
    (state) => state.kubeconfigRevision
  );
  const query = useLiveQueries<ClusterHealthSummary[]>({
    queries: [
      {
        queryKey: queryKeys.clusterHealth(names, kubeconfigRevision),
        queryFn: () => commands.getClusterHealth(names),
        enabled: names.length > 0,
        staleTime: 5_000,
        retry: false,
      },
    ],
    refresh: "shell",
  });
  const raw = query.data[0];
  const current = useMemo(() => raw ?? [], [raw]);
  const data = current;
  return {
    data,
    isPending: query.isLoading && data.length === 0,
    isFetching: query.isLoading || query.freshness.slowRead,
    error: query.error,
    refetch: query.refetch,
  };
}
