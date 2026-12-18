/**
 * Workload list page factory.
 *
 * A workload list (Deployment, StatefulSet, DaemonSet, Job, CronJob) adds one
 * layer over `createResourceListPage`: it fetches its own resource list AND
 * `usePodsWithMetrics`, then aggregates pod-level CPU / memory up to the
 * workload row via a per-resource `matchPods`. This collapses that
 * boilerplate.
 *
 * PodList is NOT built on this — pods are themselves the metrics-bearing
 * rows, so they use `usePodsWithMetrics` directly without aggregation.
 */

import { useCallback, useMemo } from "react";
import { MetricsAbsenceContext, absenceOf } from "@/lib/metrics-absence";
import { useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { Trash2, Eye } from "lucide-react";
import type { ColumnDef } from "@/components/ui/table-features";

import { ResourceList } from "../../-list/ResourceList";
import { deliveryScopeOf } from "@/lib/delivery";
import { useNamespaceScope } from "@/hooks/useNamespaceScope";
import { keepWatched, scopeCacheKey } from "@/lib/namespace-scope";
import type { Scoped } from "@/generated/types";
import { useResourceList } from "@/hooks/useResource";
import { usePodsWithMetrics } from "@/hooks/usePodsWithMetrics";
import { useScopeRefusals, type ScopeRefusals } from "@/hooks/useRefusals";
import { shareStructure } from "@/lib/watched-rows";
import { attachAggregatedPodMetrics, type PodOwner } from "@/lib/metrics";
import { queryKeys } from "@/lib/query-keys";
import { hrefOf, objectLink } from "@/lib/links";
import { getResourceRowId } from "@/lib/table-utils";
import {
  ResourceType,
  toPlural,
  type ResourceKind,
} from "@/lib/resource-registry";
import type { QuickAction } from "@/components/ui/quick-actions";
import { useWatchedList } from "@/hooks/useWatchedList";
import { useLastPassed } from "@/hooks/useNow";
import { useAttention } from "@/hooks/useAttention";
import { useT } from "@/i18n/useT";
import type { Rollout } from "@/generated/types";
import { rowsWithStarts, startsOf } from "@/lib/workload-status";
import {
  PODS_UNREAD,
  rowCause,
  rowPods,
  rowRefusal,
  type CauseOwner,
  type RowPods,
  type WorkloadRow,
} from "./row-cause";
import { problemOfRow, rowProblems } from "../../-object/row-items";

type Workload = { name: string; namespace: string; uid?: string };

export interface WorkloadListPageConfig<T extends Workload> {
  /** Kubernetes resource type — used for query keys + detail URLs. */
  resourceType: ResourceKind;
  /** Page title (also default empty-state label). */
  title: string;
  /** Read the workload list (without metrics) across the selection. */
  fetchList: (params: { scope: string[] | null }) => Promise<Scoped<T>>;
  /**
   * Which workload of this kind a pod belongs to, used to aggregate pod
   * CPU/memory up to the workload row. One of the `match*Pods` in
   * `@/lib/metrics`.
   */
  matchPods: PodOwner;
  /** Delete this workload. */
  deleter: (item: T) => Promise<unknown>;
  /** Build columns. T includes the attached `cpuMillicores`, `memoryBytes` and `podsCause`. */
  columns: () => ColumnDef<WorkloadRow<T>>[];
  /** Whose pods tell a row's cause, where it is not the row's own: a CronJob's run. */
  causeOwner?: (row: T) => CauseOwner | null;
  /** The row with the API server's refusal of its pods read into its own word: a Job's. */
  refused?: (row: T, refused: string | null) => T;
  /** Override the empty-state label (defaults to plural of `resourceType`). */
  emptyStateLabel?: string;
  /**
   * Optional watch subscription factory. When supplied, the page
   * disables polling on the workload list query and updates its
   * cache via real-time `resource-event` Tauri events instead.
   * Pod metrics on the side keep their own usePodsWithMetrics path.
   */
  watch?: (params: { scope: string[] | null }) => Promise<string>;
  /**
   * A Deployment's, a StatefulSet's and a DaemonSet's verdict is finished by
   * their pods, as on their pages: the counts alone call a scale whose pod is
   * starting short.
   */
  rolloutFromPods?: T extends { rollout: Rollout } ? true : never;
}

export function createWorkloadListPage<T extends Workload>(
  config: WorkloadListPageConfig<T>
) {
  const linkOf = (row: Workload) =>
    objectLink({
      kind: config.resourceType,
      name: row.name,
      namespace: row.namespace,
    })!;
  const detail = queryKeys.rowDetail(config.resourceType);
  const ownerOf =
    config.causeOwner ??
    ((row: Workload) => ({
      kind: config.resourceType,
      name: row.name,
      uid: row.uid,
    }));

  const ListPage = function WorkloadListPage() {
    const t = useT();
    const scope = useNamespaceScope();
    const navigate = useNavigate();
    const queryClient = useQueryClient();

    // Read for the aggregated CPU and memory columns only. The workloads are
    // this page's subject and do not wait on them — see `usePodsWithMetrics`.
    const {
      data: measuredPods,
      pods,
      read: podsRead,
      error: podsError,
      unread: podsUnread,
      metricsLoading,
      podStatus,
      podUnread,
      refetchPodMetrics,
    } = usePodsWithMetrics();

    const cacheKey = scopeCacheKey(scope.scope);
    const watchFactory = config.watch;

    const queryKey = useMemo(
      () => queryKeys.resources(config.resourceType, cacheKey),
      [cacheKey]
    );
    const subscribe = useCallback(
      () => watchFactory!({ scope: scope.wire }),
      [watchFactory, scope.wire]
    );

    const { live, refresh, resyncing } = useWatchedList<T>({
      enabled: !!watchFactory,
      subscribe,
      queryKey,
      detail,
    });

    // Under a live watch, a namespace this read missed keeps the rows the
    // watch holds current, as `ResourceList` does for the lists it reads.
    const listQuery = useResourceList(
      queryKey,
      async () => {
        const answer = await config.fetchList({ scope: scope.wire });
        return live
          ? keepWatched(answer, queryClient.getQueryData<Scoped<T>>(queryKey))
          : answer;
      },
      { refresh }
    );

    const starts = useMemo(
      () =>
        config.rolloutFromPods && podsRead ? startsOf(pods, podsUnread) : null,
      [pods, podsRead, podsUnread]
    );
    const ranOut = useLastPassed(starts?.deadlines ?? []);
    const rows = useMemo(() => {
      const read = listQuery.data?.rows ?? [];
      return config.rolloutFromPods
        ? (rowsWithStarts(
            config.resourceType,
            read as Array<T & { rollout: Rollout }>,
            starts,
            ranOut
          ) as T[])
        : read;
    }, [listQuery.data, starts, ranOut]);

    const items = useAttention()?.items;
    const podsFailed = !podsRead && !!podsError;
    const causePods = useMemo(
      () =>
        podsRead ? rowPods(pods, podsUnread) : podsFailed ? PODS_UNREAD : null,
      [pods, podsRead, podsUnread, podsFailed]
    );
    const causeAt = useLastPassed(causePods?.deadlines ?? []);
    const problems = useMemo(() => rowProblems(items ?? []), [items]);
    const refusalsIn = useScopeRefusals(
      scope.wire,
      config.resourceType !== ResourceType.Deployment
    );
    // Delivery, table cells and the answer held under a pointer all read these final rows.
    const decorate = useMemo(() => {
      type Described = T & Pick<WorkloadRow<Workload>, "podsCause" | "problem">;
      const known = new WeakMap<T, Described>();
      return (
        input: T[],
        causes: RowPods | null,
        now: number,
        refusals: ScopeRefusals,
        byRow: ReturnType<typeof rowProblems>
      ) => {
        return input.map((row) => {
          const owner = ownerOf(row);
          const refused = rowRefusal(
            row,
            owner,
            causes,
            refusals(row.namespace)
          );
          const podsCause = rowCause(
            row.namespace,
            owner,
            causes,
            now,
            refused
          );
          const problem = problemOfRow(
            byRow,
            config.resourceType,
            row.namespace,
            row.name
          );
          let result = known.get(row);
          if (
            !result ||
            shareStructure(result.podsCause, podsCause) !== result.podsCause ||
            shareStructure(result.problem, problem) !== result.problem
          ) {
            result = {
              ...row,
              ...(config.refused?.(row, refused) ?? {}),
              podsCause,
              problem,
            };
            known.set(row, result);
          }
          return result;
        });
      };
    }, []);
    const described = useMemo(
      () => decorate(rows, causePods, causeAt, refusalsIn, problems),
      [decorate, rows, causePods, causeAt, refusalsIn, problems]
    );
    const dataWithMetrics = useMemo(
      () =>
        attachAggregatedPodMetrics(
          described,
          measuredPods,
          config.matchPods,
          causePods?.unread ?? null
        ),
      [described, measuredPods, causePods]
    );

    const columns = useMemo(() => config.columns(), []);

    const quickActions = useMemo(
      () =>
        (
          setDeleteTarget: (item: WorkloadRow<T>) => void
        ): QuickAction<WorkloadRow<T>>[] => [
          {
            icon: Eye,
            label: t("action", "viewDetails"),
            onClick: (item) => navigate(linkOf(item)),
          },
          {
            icon: Trash2,
            label: t("action", "delete"),
            onClick: (item) => setDeleteTarget(item),
            variant: "destructive",
          },
        ],
      [navigate, t]
    );

    const list = (
      <ResourceList<WorkloadRow<T>>
        title={config.title}
        kind={config.resourceType}
        data={dataWithMetrics}
        unread={listQuery.data?.unread}
        placeholder={listQuery.isPlaceholderData}
        onRetry={() => void listQuery.refetch()}
        isLoading={listQuery.isLoading}
        error={listQuery.error}
        dataUpdatedAt={listQuery.dataUpdatedAt}
        live={live}
        resyncing={resyncing}
        slowed={listQuery.freshness.slowed}
        waitingSince={listQuery.freshness.waitingSince}
        getRowId={getResourceRowId}
        delivery={deliveryScopeOf(config.resourceType)}
        columns={columns}
        quickActions={quickActions}
        emptyStateLabel={
          config.emptyStateLabel ?? toPlural(config.resourceType)
        }
        metricsLoading={metricsLoading}
        metricsNotice={{
          status: podStatus,
          unread: podUnread,
          onRetry: () => void refetchPodMetrics(),
        }}
        getRowHref={(row) => hrefOf(linkOf(row))}
        deleteConfig={{
          mutationFn: async (item) => {
            await config.deleter(item);
          },
          invalidateQueryKeys: [queryKey],
          resourceType: config.resourceType,
        }}
      />
    );
    return (
      <MetricsAbsenceContext.Provider value={absenceOf(podStatus)}>
        {list}
      </MetricsAbsenceContext.Provider>
    );
  };
  ListPage.displayName = `${config.resourceType}List`;
  return ListPage;
}
