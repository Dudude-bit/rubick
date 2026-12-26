import { useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { queryKeys } from "@/lib/query-keys";
import { commandOrigin, knownOrigin } from "@/lib/command-origin";
import { errorCode, ERROR_CODES } from "@/lib/error-utils";
import { useClusterStore, waitForKubeconfig } from "@/stores/clusterStore";
import { toastWriteResult } from "@/lib/toast-error";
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

export type OperatorWrites<T = unknown> = ReturnType<
  typeof useOperatorWrites<T>
>;

/** The cache can receive a refusal or a replacement before React replaces the button. */
export function useOperatorWrites<T>(
  read: UseQueryResult<T>,
  suffix: readonly [string, ...string[]]
) {
  const context = useClusterStore((state) => state.currentContext);
  const connected = useClusterStore((state) => state.isConnected);
  const sessionId = useClusterStore((state) => state.sessionId);
  const checking = useClusterStore(
    (state) => context !== null && state.checkingEntries.includes(context)
  );
  const client = useQueryClient();
  const origin = commandOrigin();
  const { generation } = origin;
  const known =
    connected &&
    context !== null &&
    !checking &&
    read.isSuccess &&
    read.failureCount === 0 &&
    !read.isPlaceholderData;
  const data = read.data;
  return {
    known,
    scope: JSON.stringify([context, generation, sessionId]),
    session:
      context && sessionId
        ? { via: "session" as const, context, id: sessionId }
        : null,
    succeeded: async (title: string) => {
      const owner = knownOrigin(origin);
      toastWriteResult(title, owner, {});
      if (!context || !owner) return;
      await waitForKubeconfig(context);
      if (!knownOrigin(owner)) return;
      const queryKey = queryKeys.integrationData(context, suffix[0]);
      // An inactive catalogue read can still finish and clear its own invalidation.
      await client.cancelQueries({ queryKey });
      if (knownOrigin(owner)) await client.invalidateQueries({ queryKey });
    },
    current: (matches?: (latest: T) => boolean) => {
      const live = useClusterStore.getState();
      const state = client.getQueryState<T>(
        queryKeys.integrationData(context, ...suffix)
      );
      return (
        known &&
        live.isConnected &&
        live.currentContext === context &&
        live.sessionId === sessionId &&
        !live.checkingEntries.includes(context) &&
        commandOrigin().generation === generation &&
        state?.status === "success" &&
        state.fetchFailureCount === 0 &&
        (state.data === data ||
          (state.data !== undefined && matches?.(state.data) === true))
      );
    },
  };
}
