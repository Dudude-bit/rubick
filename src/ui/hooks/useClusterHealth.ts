import { useMemo } from "react";

import type { ClusterHealthSummary } from "@/generated/types";
import { useLiveQueries } from "@/hooks/useLiveQuery";
import { commands } from "@/lib/commands";
import { queryKeys } from "@/lib/query-keys";

export function useClusterHealth(contexts: readonly string[]): {
  data: ClusterHealthSummary[];
  isPending: boolean;
  isFetching: boolean;
  error: Error | null;
  refetch: () => void;
} {
  const names = useMemo(() => [...contexts], [contexts]);
  const query = useLiveQueries<ClusterHealthSummary[]>({
    queries: [
      {
        queryKey: queryKeys.clusterHealth(names),
        queryFn: () => commands.getClusterHealth(names),
        enabled: names.length > 0,
        staleTime: 5_000,
        retry: false,
      },
    ],
    refresh: "shell",
  });
  const data = query.data[0] ?? [];
  return {
    data,
    isPending: query.isLoading && data.length === 0,
    isFetching: query.isLoading || query.freshness.slowRead,
    error: query.error,
    refetch: query.refetch,
  };
}
