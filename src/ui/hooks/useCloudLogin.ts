import { useQuery } from "@tanstack/react-query";
import { commands } from "@/lib/commands";
import { queryKeys } from "@/lib/query-keys";

export function useCloudLogin(context: string | null) {
  const { data, isSuccess, isFetching, isError, refetch } = useQuery({
    queryKey: queryKeys.cloudLoginTarget(context),
    queryFn: () => (context ? commands.cloudLoginTarget(context) : null),
    enabled: !!context,
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
  // The previous command can target a different account after a kubeconfig change.
  return {
    data: isSuccess && !isFetching ? data : undefined,
    isLoading: isFetching,
    retry: isError && !isFetching ? refetch : undefined,
  };
}
