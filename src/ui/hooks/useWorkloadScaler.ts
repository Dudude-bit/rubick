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
  const connectionAttemptId = useClusterStore(
    (state) => state.connectionAttemptId
  );
  const capability = useCapabilityProviders("workload.scaler");
  const suppliers = capability.providers.map(
    ({ capability: supplier }) => supplier
  );
  const unread = capability.unknown || !!capability.scan.error;
  const detectionPending = capability.scan.isPending === true;
  const controller = ownerReferences?.find((owner) => owner.controller);
  const hasProviders = suppliers.length > 0;
  const query = useLiveQuery({
    queryKey: queryKeys.integrationData(
      context,
      "workload-scaler",
      connectionAttemptId,
      kind ?? "",
      namespace ?? "",
      name ?? "",
      controller?.api_version ?? "",
      controller?.name ?? "",
      controller?.uid ?? ""
    ),
    queryFn: async ({ signal }) => {
      const answers = await Promise.all(
        suppliers.map((supplier) =>
          supplier(
            {
              kind: kind!,
              namespace: namespace!,
              name: name!,
              group,
              ownerReferences,
            },
            { signal }
          )
        )
      );
      return answers.flat();
    },
    enabled: hasProviders && !!kind && !!namespace && !!name,
    retry: false,
    staleTime: 30_000,
    refresh: "resourceList",
  });
  return {
    available: hasProviders || unread || detectionPending,
    pending: detectionPending || (query.isPending && hasProviders),
    unread,
    stories: hasProviders ? (query.data ?? []) : [],
    error: hasProviders
      ? ((query.error as Error) ?? null)
      : ((capability.scan.error as Error) ?? null),
  };
}
