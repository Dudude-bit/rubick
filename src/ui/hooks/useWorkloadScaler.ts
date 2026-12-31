import {
  useCapabilityProviders,
  type WorkloadScaleStory,
  type WorkloadScaleSubject,
} from "@/integrations";
import { useLiveQuery } from "@/hooks/useLiveQuery";
import { queryKeys } from "@/lib/query-keys";
import { useClusterStore } from "@/stores/clusterStore";

export interface WorkloadScalerState {
  available: boolean;
  pending: boolean;
  unread: boolean;
  stories: WorkloadScaleStory[];
  error: Error | null;
}

export function useWorkloadScaler(
  kind: string | undefined,
  namespace: string | undefined,
  name: string | undefined,
  group?: string,
  ownerReferences?: WorkloadScaleSubject["ownerReferences"]
): WorkloadScalerState {
  const context = useClusterStore((state) => state.currentContext);
  const capability = useCapabilityProviders("workload.scaler");
  const suppliers = capability.providers.map(
    ({ capability: supplier }) => supplier
  );
  const unread = capability.unknown || !!capability.scan.error;
  const controller = ownerReferences?.find((owner) => owner.controller);
  const query = useLiveQuery({
    queryKey: queryKeys.integrationData(
      context,
      "workload-scaler",
      kind ?? "",
      namespace ?? "",
      name ?? "",
      controller?.api_version ?? "",
      controller?.name ?? "",
      controller?.uid ?? ""
    ),
    queryFn: async () => {
      const answers = await Promise.all(
        suppliers.map((supplier) =>
          supplier({
            kind: kind!,
            namespace: namespace!,
            name: name!,
            group,
            ownerReferences,
          })
        )
      );
      return answers.flat();
    },
    enabled: suppliers.length > 0 && !!kind && !!namespace && !!name,
    retry: false,
    staleTime: 30_000,
    refresh: "resourceList",
  });
  return {
    available:
      suppliers.length > 0 ||
      unread ||
      (query.data?.length ?? 0) > 0 ||
      query.error !== null,
    pending: query.isPending && suppliers.length > 0,
    unread,
    stories: query.data ?? [],
    error: (query.error as Error) ?? (capability.scan.error as Error) ?? null,
  };
}
