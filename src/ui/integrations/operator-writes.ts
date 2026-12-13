import { useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { commandOrigin } from "@/lib/command-origin";
import { errorCode, ERROR_CODES } from "@/lib/error-utils";
import { useClusterStore } from "@/stores/clusterStore";
import { currentLocale } from "@/stores/localeStore";
import { translate } from "@/i18n";
import { requiredUid } from "@/hooks/useReadUid";
import type { T } from "@/i18n/useT";

export function operatorUid(uid: string) {
  return requiredUid(uid, (section, key, values) =>
    translate(currentLocale(), section, key, values)
  );
}

export function operatorFailure(title: string, error: unknown, t: T) {
  return errorCode(error) === ERROR_CODES.KUBE_API
    ? `${title}. ${t("operators", "refreshBeforeRetry")}`
    : title;
}

export type OperatorWrites = ReturnType<typeof useOperatorWrites>;

/** The cache can receive a refusal or a replacement before React replaces the button. */
export function useOperatorWrites<T>(
  read: UseQueryResult<T>,
  suffix: readonly string[]
) {
  const context = useClusterStore((state) => state.currentContext);
  const connected = useClusterStore((state) => state.isConnected);
  const client = useQueryClient();
  const generation = commandOrigin().generation;
  const known =
    connected &&
    context !== null &&
    read.isSuccess &&
    read.failureCount === 0 &&
    !read.isPlaceholderData;
  const data = read.data;
  return {
    known,
    scope: JSON.stringify([context, generation]),
    current: () => {
      const live = useClusterStore.getState();
      const state = client.getQueryState([context, ...suffix]);
      return (
        known &&
        live.isConnected &&
        live.currentContext === context &&
        commandOrigin().generation === generation &&
        state?.status === "success" &&
        state.fetchFailureCount === 0 &&
        state.data === data
      );
    },
  };
}
