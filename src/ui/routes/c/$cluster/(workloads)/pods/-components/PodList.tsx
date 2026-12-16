import type { ColumnDef } from "@/components/ui/table-features";
import { MetricsAbsenceContext, absenceOf } from "@/lib/metrics-absence";
import { None } from "@/components/ui/none";
import { columnHeader } from "@/i18n/column-header";
import { SortableHeader } from "@/components/ui/sortable-header";
import { useNavigate } from "@tanstack/react-router";
import { Eye, Trash2, SquareTerminal, FileText } from "lucide-react";
import { useMemo } from "react";
import {
  usePodsWithMetrics,
  type PodWithMetrics,
} from "@/hooks/usePodsWithMetrics";
import type { WithNodeSilence } from "@/lib/node-reporting";
import { CopyableAddress, IPV4_CELL_PX } from "@/components/ui/copyable-value";
import {
  createNameColumn,
  createNamespaceColumn,
  createAgeColumn,
  createCpuColumn,
  createMemoryColumn,
  badgeCellPx,
  statusCellPx,
  nodeCellPx,
  yielding,
} from "../../../-list/columns";
import { podReadiness, shellTargets } from "@/lib/container-sequence";
import { restartsAreNews } from "@/lib/crash-loop";
import { commands } from "@/lib/commands";
import { ResourceList } from "../../../-list/ResourceList";
import { ResourceType, toPlural } from "@/lib/resource-registry";
import { queryKeys } from "@/lib/query-keys";
import { hrefOf, objectLink } from "@/lib/links";
import { getResourceRowId } from "@/lib/table-utils";
import { formatAge, formatTimeUnit } from "@/lib/utils";
import { widestText } from "@/lib/text-width";
import { refOf } from "@/lib/report-parts";
import { podStatusValue } from "@/lib/share/pod-status";
import type { QuickAction } from "@/components/ui/quick-actions";
import { useT, type T as Translate } from "@/i18n/useT";
import { T } from "@/i18n/T";
import { narrowPods, podFilterWords } from "@/lib/pod-filter";
import { usePodFilter } from "@/hooks/usePodFilter";
import { PodSelectorBanner } from "./PodSelectorBanner";
import { PodStatusBadge } from "./PodStatusBadge";
import { useShellAskStore } from "@/stores/shellAskStore";
import { NodeRef } from "../../../-object/NodeRef";
import { WithProblem } from "../../../-object/ProblemTone";
import {
  PROBLEM_MARK_COMPACT_PX,
  PROBLEM_MARK_PX,
  PROBLEM_STALE_PX,
  type Problem,
} from "../../../-object/problem";
import { problemOfRow, rowProblems } from "../../../-object/row-items";
import { useAttention } from "@/hooks/useAttention";
import { statusRole } from "@/lib/status-role";

const STATUS_FLOOR_GLYPHS = "CrashLoopBackOff".length;

const cappedBadgePx = (words: readonly string[]) =>
  Math.min(badgeCellPx(words), statusCellPx(STATUS_FLOOR_GLYPHS));

/** A pod row that also knows whether its node is still reporting. */
type PodRow = WithNodeSilence<PodWithMetrics> & { problem?: Problem | null };

/**
 * How long ago the last restart was.
 *
 * A component rather than an expression in the column literal: the age now
 * needs the translator, and a hook is only legal inside one.
 */
/** "653 (2h ago)": kubectl's count with the age of the last one, whole on hover where the column cuts it. */
function RestartsCell({ pod }: { pod: PodRow }) {
  const t = useT();
  const last =
    pod.restartCount > 0 && pod.lastRestartAt
      ? t("action", "agoSuffix", { age: formatAge(pod.lastRestartAt, t) })
      : null;
  return (
    <span
      className={
        restartsAreNews(pod) ? "font-mono text-warn" : "font-mono text-fg-mut"
      }
      title={last ? `${pod.restartCount} (${last})` : undefined}
    >
      {pod.restartCount}
      {last && <span className="text-fg-fnt"> ({last})</span>}
    </span>
  );
}

/** The most restarts a row counts, told with the widest age a restart is told in. */
function restartsCellPx(t: Translate, rows: readonly PodRow[]): number {
  const most = Math.max(...rows.map((pod) => pod.restartCount));
  const said =
    most > 0
      ? `${most} (${t("action", "agoSuffix", { age: formatTimeUnit(59, "minute") })})`
      : "0";
  return widestText([said], "mono", 7.2) + 20;
}

const RESTARTS_AGE_GLYPHS = 6;

/** The count and the start of its age, the rest whole on hover: what a port with no column left to give up still has to hold. */
function restartsFloorPx(t: Translate, rows: readonly PodRow[]): number {
  const most = Math.max(...rows.map((pod) => pod.restartCount));
  return Math.min(
    restartsCellPx(t, rows),
    Math.ceil((String(most).length + RESTARTS_AGE_GLYPHS) * 7.2) + 20
  );
}

function readyText(pod: PodRow): string {
  const { ready, total } = podReadiness(pod);
  return `${ready}/${total}`;
}

function shortfall(pod: PodRow): number {
  const { ready, total } = podReadiness(pod);
  return total - ready;
}

/** The copy label is a word, so the cell needs the hook the array cannot use. */
function PodIpCell({ pod }: { pod: PodRow }) {
  const t = useT();
  return (
    <CopyableAddress
      value={pod.podIp}
      label={t("columns", "podIp")}
      className="text-fg-mut"
    />
  );
}

// Exported for `column-widths.test.ts`, at the cost of this file's fast
// refresh: a save remounts the page instead of hot-swapping it.
// oxlint-disable-next-line react-refresh/only-export-components
export const columns: ColumnDef<PodRow>[] = [
  createNameColumn<PodRow>(ResourceType.Pod),
  createNamespaceColumn<PodRow>(),
  {
    // A longer reason ends in an ellipsis, whole on hover.
    size: 235,
    id: "status",
    // Sorted by the word the reader sees, not by the phase behind it: they
    // asked for this to group the crashing pods together, and `Running` is
    // the phase of a pod that has crashed six hundred times.
    accessorFn: (pod) => pod.status.display,
    enableSorting: true,
    meta: {
      // The widest status its rows say, up to STATUS_FLOOR_GLYPHS (the rest
      // is whole on hover), with a problem's mark at its narrowest: one long
      // status must not take the room Node and IP need for every row. A mark
      // that was not rechecked needs no more: its words give way to the count.
      loadingFloor: statusCellPx(STATUS_FLOOR_GLYPHS),
      floor: (_t, rows: readonly PodRow[]) =>
        rows.length === 0
          ? 224
          : Math.max(
              cappedBadgePx(rows.map((pod) => pod.status.display)),
              ...rows
                .filter((pod) => pod.problem)
                .map(
                  (pod) =>
                    cappedBadgePx([pod.status.display]) +
                    PROBLEM_MARK_COMPACT_PX
                )
            ),
      // The mark's words and "already replaced" beside the badge while the port has room.
      ideal: (t, rows: readonly PodRow[]) => {
        const widest = badgeCellPx(rows.map((pod) => pod.status.display));
        const replaced = rows.filter((pod) => pod.status.gone === "replaced");
        const troubled = rows.filter((pod) => pod.problem);
        return Math.max(
          widest,
          replaced.length === 0
            ? 0
            : badgeCellPx(replaced.map((pod) => pod.status.display)) +
                6 +
                widestText(
                  [t("cluster", "attentionReplacedPod")],
                  "caption",
                  6.2
                ),
          troubled.length === 0
            ? 0
            : badgeCellPx(troubled.map((pod) => pod.status.display)) +
                6 +
                PROBLEM_MARK_PX +
                (troubled.some((pod) => pod.problem?.stale)
                  ? PROBLEM_STALE_PX
                  : 0)
        );
      },
      label: { section: "columns", key: "status" },
      share: (pod: PodRow, t) =>
        podStatusValue(pod, pod.nodeSilence ?? null, t),
    },
    header: ({ column }) => <SortableHeader column={column} k="status" />,
    // The derived status, not the phase: a pod that has crashed 653
    // times is in phase `Running` and nobody means that by "how is
    // it". The phase rides along in the tooltip so it is not lost.
    cell: ({ row }) => (
      <span className="@container flex min-w-0 max-w-full items-baseline gap-1.5">
        <span className="min-w-0">
          <WithProblem
            problem={row.original.problem ?? null}
            role={statusRole(row.original.status.display)}
          >
            <PodStatusBadge
              pod={row.original}
              silence={row.original.nodeSilence ?? null}
            />
          </WithProblem>
        </span>
        {row.original.status.gone === "replaced" && (
          <span className="shrink-[10] truncate text-caption text-fg-mut">
            <T section="cluster" k="attentionReplacedPod" />
          </span>
        )}
      </span>
    ),
  },
  // kubectl's own columns stay; what it prints only with -o wide, and the
  // metrics, give way first on a narrow window.
  yielding(createCpuColumn<PodRow>(), 4),
  yielding(createMemoryColumn<PodRow>(), 3),
  {
    // "Готовность" and its sort mark.
    size: 120,
    id: "ready",
    // The words the cell shows, which is what the search box reads.
    accessorFn: readyText,
    // By what is missing, so the ones short of a replica sort together:
    // 0/3 before 2/3 before 1/1.
    sortFn: (a, b) => shortfall(a.original) - shortfall(b.original),
    sortDescFirst: true,
    enableSorting: true,
    meta: {
      // Last, and only where the alternative is a sideways scroll: Status
      // already says a running pod is not ready by its colour.
      yields: 6,
      label: { section: "columns", key: "ready" },
      share: (pod: PodRow) => ({ text: readyText(pod), mono: true }),
    },
    header: ({ column }) => <SortableHeader column={column} k="ready" />,
    // The number people compare against `kubectl get pod` in the next
    // window, so it is kubectl's number: sidecars in both halves,
    // finished init containers in neither.
    cell: ({ row }) => (
      <span className="font-mono text-fg-mid">{readyText(row.original)}</span>
    ),
  },
  {
    // The count and the age of the last one: "7 (2 мин назад)".
    size: 140,
    id: "restarts",
    accessorFn: (pod) => pod.restartCount,
    enableSorting: true,
    meta: {
      loadingFloor: 0,
      floor: (t, rows: readonly PodRow[]) =>
        rows.length === 0 ? 136 : restartsFloorPx(t, rows),
      ideal: (t, rows: readonly PodRow[]) =>
        rows.length === 0 ? 0 : restartsCellPx(t, rows),
      label: { section: "columns", key: "restarts" },
      share: (pod: PodRow) => ({
        text: String(pod.restartCount),
        mono: true,
        role: restartsAreNews(pod) ? "warn" : undefined,
      }),
    },
    header: ({ column }) => <SortableHeader column={column} k="restarts" />,
    // kubectl prints the count with the age of the last one, and it is
    // the half that carries the news: 653 an hour ago and 653 last
    // week are the same number and not the same pod.
    cell: ({ row }) => <RestartsCell pod={row.original} />,
  },
  {
    // A managed node's name is as long as a pod's: `gke-prod-pool-1-a3f9-x2kd`.
    size: 170,
    id: "node",
    header: columnHeader("columns", "node"),
    meta: {
      yields: 2,
      sort: (pod: PodRow) => pod.nodeName,
      floor: (_t, rows: readonly PodRow[]) =>
        nodeCellPx(rows, (pod) => pod.nodeName),
      share: (pod: PodRow, t) =>
        pod.nodeName
          ? {
              text: pod.nodeName,
              ref: refOf({ kind: "Node", name: pod.nodeName, namespace: null }),
            }
          : { text: t("empty", "noneLower"), quiet: true },
    },
    cell: ({ row }) =>
      row.original.nodeName ? (
        <NodeRef name={row.original.nodeName} />
      ) : (
        <None />
      ),
  },
  {
    size: 130,
    id: "ip",
    header: columnHeader("columns", "ip"),
    meta: {
      yields: 1,
      sort: (pod: PodRow) => pod.podIp,
      floor: IPV4_CELL_PX,
      share: (pod: PodRow, t) =>
        pod.podIp
          ? { text: pod.podIp, mono: true }
          : { text: t("empty", "noneLower"), quiet: true },
    },
    cell: ({ row }) => <PodIpCell pod={row.original} />,
  },
  yielding(createAgeColumn<PodRow>(), 5),
];

export function PodList() {
  const t = useT();
  const navigate = useNavigate();
  const {
    data: podsWithMetrics,
    metricsLoading,
    podStatus,
    podUnread,
    refetchPodMetrics,
    isLoading,
    error,
    unread,
    isPlaceholderData,
    dataUpdatedAt,
    watchLive,
    resyncing,
    waitingSince,
    refetch,
  } = usePodsWithMetrics();
  const filter = usePodFilter();
  const attention = useAttention();
  const problems = useMemo(
    () => rowProblems(attention?.items ?? [], ResourceType.Pod),
    [attention]
  );
  const rows = useMemo(() => {
    const narrowed = narrowPods(podsWithMetrics, filter);
    if (problems.size === 0) return narrowed;
    // Only a pod with a problem is a new object: the rest keep their identity.
    return narrowed.map((pod) => {
      const problem = problemOfRow(
        problems,
        ResourceType.Pod,
        pod.namespace,
        pod.name
      );
      return problem ? { ...pod, problem } : pod;
    });
  }, [podsWithMetrics, filter, problems]);

  const quickActions = useMemo<
    (
      setDeleteTarget: (item: PodWithMetrics) => void
    ) => QuickAction<PodWithMetrics>[]
  >(
    () => (setDeleteTarget) => [
      {
        icon: Eye,
        label: t("action", "viewDetails"),
        onClick: (item) =>
          navigate(objectLink({ kind: ResourceType.Pod, ...item })!),
      },
      {
        icon: FileText,
        label: t("action", "viewLogs"),
        onClick: (item) =>
          navigate(
            objectLink({ kind: ResourceType.Pod, ...item }, { tab: "logs" })!
          ),
      },
      {
        icon: SquareTerminal,
        label: t("action", "shell"),
        onClick: (item) => {
          // No container that can take one: the tab says why, and offers.
          const container = shellTargets(item)[0]?.name;
          if (container)
            useShellAskStore.getState().askFor({
              namespace: item.namespace,
              pod: item.name,
              uid: item.uid,
              container,
            });
          navigate(
            objectLink({ kind: ResourceType.Pod, ...item }, { tab: "shell" })!
          );
        },
      },
      {
        icon: Trash2,
        label: t("action", "delete"),
        onClick: (item) => setDeleteTarget(item),
        variant: "destructive",
      },
    ],
    [t, navigate]
  );

  const list = (
    <ResourceList<PodWithMetrics>
      title="Pods"
      kind={ResourceType.Pod}
      data={rows}
      unread={unread}
      placeholder={isPlaceholderData}
      isLoading={isLoading}
      waitingSince={waitingSince}
      onRetry={() => void refetch()}
      error={error}
      dataUpdatedAt={dataUpdatedAt}
      live={watchLive}
      resyncing={resyncing}
      getRowId={getResourceRowId}
      columns={columns}
      quickActions={quickActions}
      emptyStateLabel={toPlural(ResourceType.Pod)}
      narrowed={filter ? podFilterWords(filter, t) : null}
      // Inside the list rather than above it, as the Nodes page has it: the
      // list owns the window's height now, and a banner outside it is one more
      // box the height has to be threaded through.
      headerContent={filter && <PodSelectorBanner filter={filter} />}
      metricsLoading={metricsLoading}
      metricsNotice={{
        status: podStatus,
        unread: podUnread,
        onRetry: () => void refetchPodMetrics(),
      }}
      getRowHref={(row) =>
        hrefOf(objectLink({ kind: ResourceType.Pod, ...row })!)
      }
      deleteConfig={{
        mutationFn: (item) =>
          commands.deletePod(item.name, item.namespace, false, item.uid),
        invalidateQueryKeys: [queryKeys.everyPodRows()],
        resourceType: ResourceType.Pod,
      }}
    />
  );
  return (
    <MetricsAbsenceContext.Provider value={absenceOf(podStatus)}>
      {list}
    </MetricsAbsenceContext.Provider>
  );
}
