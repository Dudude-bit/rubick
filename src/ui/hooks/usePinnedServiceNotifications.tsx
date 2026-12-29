import { useEffect, useMemo } from "react";

import { useLiveQueries } from "@/hooks/useLiveQuery";
import { useGatewayApi } from "@/hooks/useGatewayApi";
import { commands } from "@/lib/commands";
import { notify } from "@/lib/notify";
import {
  observePinnedServiceStates,
  type PinnedServiceHealth,
} from "@/lib/pinned-service-notifications";
import { queryKeys } from "@/lib/query-keys";
import { shownPath } from "@/lib/hide-paths";
import { withoutCredentials } from "@/lib/redact";
import { CARD_REFRESH, stateOf, type ServiceState } from "@/lib/my-services";
import { useClusterStore } from "@/stores/clusterStore";
import { usePinnedServicesStore } from "@/stores/pinnedServicesStore";
import {
  notificationKeyOf,
  usePinnedServiceNotificationsStore,
} from "@/stores/pinnedServiceNotificationsStore";
import { useT } from "@/i18n/useT";
import type { ResourceConnections } from "@/generated/types";
import { entryOf, entriesOf, named, withEntry, type Named } from "@/lib/named";

interface PinnedRead {
  data: ResourceConnections | undefined;
  error: unknown;
}

function healthOf(state: ServiceState): PinnedServiceHealth | null {
  if (state.state === "ready") return "healthy";
  if (state.state === "gone") return "broken";
  if (state.state === "short") {
    if (!state.rollout) return "broken";
    return state.rollout.state === "stalled" ||
      state.rollout.state === "unavailable" ||
      state.rollout.state === "short"
      ? "broken"
      : null;
  }
  return null;
}

function reasonOf(state: ServiceState, t: ReturnType<typeof useT>): string {
  if (state.state === "gone") return t("services", "breakReasonGone");
  if (state.state === "short") {
    if (state.rollout) {
      if (
        (state.rollout.state === "stalled" ||
          state.rollout.state === "unavailable") &&
        state.rollout.message
      )
        return withoutCredentials(state.rollout.message);
    }
    return t("services", "breakReasonReplicas", {
      ready: state.ready,
      total: state.total,
      n: state.total,
    });
  }
  return t("services", "breakReasonGone");
}

/** Keeps enabled pinned services checked while the app is running. */
export function usePinnedServiceNotifications() {
  const t = useT();
  const context = useClusterStore((state) => state.currentContext);
  const connected = useClusterStore((state) => state.isConnected);
  const pins = usePinnedServicesStore((state) => state.pins);
  const all = usePinnedServiceNotificationsStore((state) => state.all);
  const overrides = usePinnedServiceNotificationsStore(
    (state) => state.overrides
  );
  const storedStates = usePinnedServiceNotificationsStore(
    (state) => state.states
  );
  const setStates = usePinnedServiceNotificationsStore(
    (state) => state.setStates
  );
  const gateway = useGatewayApi().data ?? null;

  const watchedPins = useMemo(
    () =>
      pins.filter(
        (pin) =>
          pin.context === context &&
          pin.kind !== "CronJob" &&
          (entryOf(overrides, notificationKeyOf(pin)) ?? all)
      ),
    [all, context, overrides, pins]
  );

  const reads = useLiveQueries<PinnedRead>({
    queries: watchedPins.map((pin) => ({
      queryKey: queryKeys.pinnedServiceConnections(
        pin.context,
        pin.kind,
        pin.namespace,
        pin.name,
        gateway?.installed
          ? gateway.kinds.map((kind) => kind.readVersion)
          : null
      ),
      queryFn: async (): Promise<PinnedRead> => {
        try {
          return {
            data: await commands.getResourceConnections(
              pin.kind,
              pin.name,
              pin.namespace,
              gateway,
              null
            ),
            error: null,
          };
        } catch (error) {
          return { data: undefined, error };
        }
      },
      enabled: connected && pin.context === context,
      staleTime: 1000,
      retry: false,
    })),
    refresh: CARD_REFRESH,
    background: true,
  });

  useEffect(() => {
    if (watchedPins.length === 0) return;
    if (reads.data.length !== watchedPins.length) return;

    let current: Named<PinnedServiceHealth | null> = named();
    const states = new Map<string, ServiceState>();
    watchedPins.forEach((pin, index) => {
      const read = reads.data[index];
      const state = stateOf(read?.data, read?.error, pin, !read);
      const key = notificationKeyOf(pin);
      current = withEntry(current, key, healthOf(state));
      states.set(key, state);
    });

    let activePrevious = named<PinnedServiceHealth>();
    for (const pin of watchedPins) {
      const key = notificationKeyOf(pin);
      const previous = entryOf(storedStates, key);
      if (previous) activePrevious = withEntry(activePrevious, key, previous);
    }
    const observed = observePinnedServiceStates(activePrevious, current);
    let merged = storedStates;
    for (const [key, health] of entriesOf(observed.states))
      merged = withEntry(merged, key, health);
    setStates(merged);
    for (const key of observed.notify) {
      const pin = watchedPins.find(
        (candidate) => notificationKeyOf(candidate) === key
      );
      const state = states.get(key);
      if (!pin || !state) continue;
      const contextName = shownPath(withoutCredentials(pin.context));
      void notify({
        title: t("services", "breakNotificationTitle", {
          name: pin.name,
          context: contextName,
        }),
        body: t("services", "breakNotificationBody", {
          reason: reasonOf(state, t),
        }),
      });
    }
  }, [reads.data, setStates, storedStates, t, watchedPins]);
}
