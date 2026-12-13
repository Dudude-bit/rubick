import { useMemo } from "react";

import { useClusterOverview } from "@/hooks/useClusterOverview";
import { useIngressHealth } from "@/hooks/useIngressHealth";
import { useLiveQuery, type Freshness } from "@/hooks/useLiveQuery";
import { useNow } from "@/hooks/useNow";
import { useRoutesBoard } from "@/hooks/useRoutesBoard";
import { useGatewayApi } from "@/hooks/useGatewayApi";
import { useServiceHealthInputs } from "@/hooks/useServiceHealthInputs";
import { useClaimReads } from "@/hooks/useStorageClasses";
import { useT } from "@/i18n/useT";
import {
  attentionOf,
  problemsKept,
  regainedUnder,
  servicesKept,
  type Attention,
} from "@/lib/attention";
import { claimNeeds } from "@/lib/claim-cause";
import { commands } from "@/lib/commands";
import { scopeCacheKey, wireScope } from "@/lib/namespace-scope";
import { EVERY_NAMESPACE, queryKeys } from "@/lib/query-keys";
import { overdue, REFRESH_INTERVALS, type RefreshRate } from "@/lib/refresh";
import { ResourceType } from "@/lib/resource-registry";
import { useClusterStore } from "@/stores/clusterStore";

/**
 * Older than the shell's own rate is older than any reader of this asks for,
 * and a re-read that has waited past the slow-read grace is late at any rate.
 */
const late = (
  {
    dataUpdatedAt,
    everyMs,
    slowRead,
  }: Pick<Freshness, "dataUpdatedAt" | "everyMs" | "slowRead">,
  now: number
) =>
  slowRead ||
  overdue(
    dataUpdatedAt,
    everyMs && Math.max(everyMs, REFRESH_INTERVALS.shell),
    now
  );

/**
 * What needs attention in `scope` (the window's own by default): `null`
 * until the overview has answered for this very scope, so no reader counts
 * the last scope's problems under this one's label.
 *
 * Beside the overview, four lists across the scope: the Services and the
 * Ingresses cut to what their verdicts read, the autoscalers and the claims
 * shared with their own pages. They are asked at `refresh`: the shell's
 * rate for the count it keeps on every screen, the Overview's own while the
 * page about them is open. Both ask under the same keys, so the Overview
 * opens on the shell's last answer.
 */
export function useAttention({
  scope,
  refresh = "shell",
  enabled = true,
}: {
  scope?: readonly string[];
  refresh?: RefreshRate;
  enabled?: boolean;
} = {}): Attention | null {
  const t = useT();
  const windowScope = useClusterStore((s) => s.namespaceScope);
  const isConnected = useClusterStore((s) => s.isConnected);
  const context = useClusterStore((s) => s.currentContext);
  const asked = scope ?? windowScope;
  const wire = useMemo(() => wireScope(asked), [asked]);
  const cacheKey = scopeCacheKey(asked);
  const reading = isConnected && enabled;

  const overview = useClusterOverview(asked, enabled);
  const services = useServiceHealthInputs(wire, {
    enabled: reading,
    refresh,
  });
  const ingresses = useLiveQuery({
    queryKey: queryKeys.ingressHealthInputs(cacheKey),
    queryFn: () => commands.listIngressHealthInputs(wire),
    enabled: reading,
    refresh,
  });
  const ingressHealth = useIngressHealth(ingresses.data?.rows, services, {
    enabled: reading,
  });
  const autoscalers = useLiveQuery({
    queryKey: queryKeys.autoscalers(cacheKey),
    queryFn: () => commands.listAutoscalersIn(wire),
    enabled: reading,
    refresh,
  });
  const claims = useLiveQuery({
    queryKey: queryKeys.resources(ResourceType.PersistentVolumeClaim, cacheKey),
    queryFn: () => commands.listPersistentVolumeClaimsIn(wire),
    enabled: reading,
    refresh,
  });

  const needs = claimNeeds(reading ? (claims.data?.rows ?? []) : []);
  const claimReads = useClaimReads(needs);

  const answered =
    enabled && overview.data !== undefined && !overview.isPlaceholderData
      ? overview.data
      : null;
  const keptKey = `${context}\n${cacheKey ?? EVERY_NAMESPACE}`;
  // The same list for every poll that told it again, so the count's readers
  // draw only when a problem goes unseen or is seen again.
  const kept =
    answered && problemsKept(keptKey, answered, overview.dataUpdatedAt);
  const regained = regainedUnder(keptKey);
  const overviewAt = overview.dataUpdatedAt;
  // A clock that moves in steps, so the cached answer holds between them.
  const now = useNow();
  const detection = useGatewayApi();
  const routing = useRoutesBoard(asked, reading);
  const gatewaysError = routing.gatewaysAll.error;
  const gatewayClassesError = routing.classes.error;
  const routesData = routing.routes.data;
  const routesError = routing.routes.error;
  const routesLate = late(routing.routes.freshness, now);
  const routesAt = routing.routes.freshness.dataUpdatedAt;
  // A lock is a new object on every render; the count every screen keeps is
  // written to a store on change, so depending on one looped the shell.
  const gatewaysRefused = routing.gatewaysLock !== undefined;
  const routesRefused = routing.routesLock !== undefined;
  const gatewayApi = useMemo(
    () => ({
      installed: {
        data: detection.data?.installed,
        error: detection.error,
      },
      served: routing.served,
      routeKinds: routing.routeKinds,
      topology: {
        known: routing.topologyKnown,
        refused: gatewaysRefused,
        error: gatewaysError ?? gatewayClassesError,
      },
      routes: {
        data: routesData,
        error: routesError,
        overdue: routesLate,
        refused: routesRefused,
        at: routesAt,
      },
      backingError: routing.backingError,
      board: routing.board,
      pulse: routing.scopedPulse,
    }),
    [
      detection.data,
      detection.error,
      routing.served,
      routing.routeKinds,
      routing.topologyKnown,
      gatewaysRefused,
      routesRefused,
      gatewaysError,
      gatewayClassesError,
      routesData,
      routesError,
      routesLate,
      routesAt,
      routing.backingError,
      routing.board,
      routing.scopedPulse,
    ]
  );
  const ingressData = ingresses.data;
  const ingressAt = ingresses.freshness.dataUpdatedAt;
  const autoscalerAt = autoscalers.freshness.dataUpdatedAt;
  const claimAt = claims.freshness.dataUpdatedAt;
  const servicesAt = services.freshness.dataUpdatedAt;
  const ingressError = ingresses.error;
  const ingressLate = late(ingresses.freshness, now);
  const autoscalerData = autoscalers.data;
  const autoscalerError = autoscalers.error;
  const autoscalerLate = late(autoscalers.freshness, now);
  const claimData = claims.data;
  const claimError = claims.error;
  const claimLate = late(claims.freshness, now);
  const servicesLate = late(services.freshness, now);

  return useMemo(
    () =>
      answered &&
      attentionOf(
        {
          overview: answered,
          overviewAt,
          regained,
          scope: wire,
          kept: kept || undefined,
          services: {
            answered: services.answered,
            unread: services.unread,
            overdue: servicesLate,
            at: servicesAt,
            kept: servicesKept(
              keptKey,
              services.answered,
              servicesAt,
              services.unread
            ),
          },
          ingresses: {
            data: ingressData,
            error: ingressError,
            overdue: ingressLate,
            at: ingressAt,
          },
          ingressHealth,
          autoscalers: {
            data: autoscalerData,
            error: autoscalerError,
            overdue: autoscalerLate,
            at: autoscalerAt,
          },
          claims: {
            data: claimData,
            error: claimError,
            overdue: claimLate,
            at: claimAt,
          },
          claimReads,
          gatewayApi,
          now,
        },
        t
      ),
    [
      answered,
      overviewAt,
      regained,
      kept,
      wire,
      keptKey,
      services,
      servicesLate,
      servicesAt,
      ingressData,
      ingressError,
      ingressLate,
      ingressAt,
      ingressHealth,
      autoscalerData,
      autoscalerError,
      autoscalerLate,
      autoscalerAt,
      claimData,
      claimError,
      claimLate,
      claimAt,
      claimReads,
      gatewayApi,
      now,
      t,
    ]
  );
}
