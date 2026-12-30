import { useQuery } from "@tanstack/react-query";

import { useCapabilityProviders, type SecretProducer } from "@/integrations";
import { queryKeys } from "@/lib/query-keys";
import { useClusterStore } from "@/stores/clusterStore";

export interface SecretProducersState {
  available: boolean;
  producers: SecretProducer[];
  error: Error | null;
  pending: boolean;
  unread: boolean;
}

export function useSecretProducers(
  namespace: string | undefined,
  secretName: string | undefined
): SecretProducersState {
  const context = useClusterStore((state) => state.currentContext);
  const capability = useCapabilityProviders("secret.producer");
  const suppliers = capability.providers.map(
    ({ capability: supplier }) => supplier
  );
  const unread =
    capability.unknown || (!!capability.scan.error && !capability.scan.data);
  const query = useQuery({
    queryKey: queryKeys.integrationData(
      context,
      "secret-producers",
      namespace ?? "",
      secretName ?? ""
    ),
    queryFn: async () => {
      const answers = await Promise.all(
        suppliers.map((supplier) =>
          supplier({ namespace: namespace!, secretName: secretName! })
        )
      );
      return answers.flat();
    },
    enabled: suppliers.length > 0 && !!namespace && !!secretName,
    retry: false,
    staleTime: 30_000,
  });

  return {
    available: suppliers.length > 0 || unread,
    producers: query.data ?? [],
    error: (query.error as Error) ?? null,
    pending: query.isPending && suppliers.length > 0,
    unread,
  };
}
