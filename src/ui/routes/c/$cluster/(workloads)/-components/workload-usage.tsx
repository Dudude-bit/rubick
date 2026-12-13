/**
 * The Usage block on a controller's page.
 *
 * A Deployment, StatefulSet, DaemonSet, Job or CronJob consumes nothing
 * itself — its pods do. So every one of them asks the same two questions:
 * which pods are mine, and are any of them running. This holds the answer to
 * the second one, in one place, so that "nothing is running" cannot be drawn
 * as a chart on one kind and said in words on another.
 *
 * The block itself is {@link UsageBlock}, unchanged and unforked: a Pod, a
 * Node and a Deployment must not disagree about what a chart of CPU looks
 * like. What is here is only the summing and the honesty about zero.
 */
import type { NoLimitNote } from "../../-usage/usage-chart";
import { useMemo } from "react";

import { Lock, TriangleAlert } from "lucide-react";
import { isRefusal } from "@/lib/error-utils";

import { Section, SectionHeader } from "@/components/ui/section";
import { Unknown } from "@/components/ui/unknown";
import { useObjectUnread } from "../../-object/object-unread";
import { WaitsOnObject } from "../../-object/WaitsOnObject";
import { UsageNote, UsageRowsSkeleton } from "../../-usage/usage-chart";
import { UsageBlock } from "../../-usage/usage-block";
import { WorkloadCostLine } from "../../-cost/cost-line";
import { useCapabilityState } from "@/integrations";
import { useMetrics } from "@/hooks/useMetrics";
import { aggregatePodMetrics, mergePodsWithMetrics } from "@/lib/metrics";
import { hasTerminated } from "@/lib/pod-status";
import type { UsageScope } from "@/integrations";
import { useT } from "@/i18n/useT";
import type { PodInfo, ResourceConnections } from "@/generated/types";
import type { WorkloadTemplate } from "./workload-ceiling";

/** The API group of each kind this block is drawn for. */
const WORKLOAD_GROUP: Record<string, string> = {
  Deployment: "apps",
  StatefulSet: "apps",
  DaemonSet: "apps",
  Job: "batch",
  CronJob: "batch",
};

/**
 * A pod that has terminated is not using anything, and metrics-server has
 * dropped it — a Job's four `Completed` pods are four rows in its Pods tab
 * and zero contributors here.
 */
function runningPods(pods: readonly PodInfo[]): PodInfo[] {
  return pods.filter((pod) => !hasTerminated(pod));
}

/** The pods a workload asks for, where its kind counts them: a Deployment's or StatefulSet's replicas, a DaemonSet's nodes. */
type AsksFor = { replicas?: { desired: number } | null; desired?: number };

const asksForNone = (workload: AsksFor | null | undefined) =>
  (workload?.replicas?.desired ?? workload?.desired) === 0;

export interface WorkloadUsageProps {
  kind: string;
  uid: string | null | undefined;
  /**
   * The controller's own name — what a history supplier is asked about.
   *
   * The controller and not its pods, deliberately: the pods it had an hour
   * ago are gone from every list the API server will answer, and their
   * ReplicaSet hash changed at the last rollout. Naming the controller is
   * what lets a range span the generations it has had.
   */
  name?: string | null;
  namespace: string | null | undefined;
  /** The workload as read: its pod template, where its limits are declared, and how many pods it asks for. */
  template: (WorkloadTemplate & AsksFor) | null | undefined;
  /** Every pod the page found, exited ones included. */
  pods: readonly PodInfo[];
  /** The pod read failed; with no pods left from an earlier read, whether any runs is not known. */
  podsError?: unknown;
  /** The pod read has not answered yet. */
  podsPending?: boolean;
  onRetryPods?: () => unknown;
  /**
   * Why there is nothing to measure, in this kind's own words — a Job that
   * finished and a CronJob between runs are both at zero for reasons a reader
   * would act on differently.
   */
  idle: string;
  connections?: ResourceConnections | null;
  noLimitNote?: NoLimitNote;
  /** The workload its pods' cost is billed to, where that is another. */
  billedTo?: { group: string; kind: string; name: string } | null;
}

export function WorkloadUsage({
  kind,
  uid,
  name,
  namespace,
  template,
  pods,
  podsError,
  podsPending = false,
  onRetryPods,
  idle,
  connections,
  noLimitNote,
  billedTo = null,
}: WorkloadUsageProps) {
  const t = useT();
  const unread = Boolean(podsError) && pods.length === 0;
  // A template whose quantities would not parse has no sums to give, and
  // its missing limits are not "none declared".
  const replica = template?.replica?.known ? template.replica : null;
  // The key travels; the chart is what turns it into words.
  const limitNote: NoLimitNote = replica
    ? (noLimitNote ?? "noLimitsDeclared")
    : "limitsNotKnown";
  const running = useMemo(() => runningPods(pods), [pods]);

  const { podMetrics, podStatus, podSampledAt, podMetricsQuery } = useMetrics({
    namespace: namespace || null,
    includeNodes: false,
    enabled: running.length > 0,
  });
  const past = useCapabilityState("usage.history");

  const withMetrics = useMemo(
    () => mergePodsWithMetrics(running, podMetrics),
    [running, podMetrics]
  );
  const summed = useMemo(() => aggregatePodMetrics(withMetrics), [withMetrics]);

  // Per replica in the template, so the ceiling is scaled to the same pods
  // the reading is summed over — a workload halfway through a rollout is
  // measured against what is actually there rather than against what was
  // asked for.
  const ceiling = {
    cpu: replica?.cpuLimits ?? null,
    memory: replica?.memoryLimits ?? null,
  };
  const requests = {
    cpu: replica?.cpuRequests ?? null,
    memory: replica?.memoryRequests ?? null,
  };

  const scope: UsageScope | undefined =
    name && namespace
      ? { kind: "workload", namespace, owner: name, ownerKind: kind }
      : undefined;

  // Asked for none, nothing runs, and that is known before its pods are read.
  const waiting = podsPending && !(asksForNone(template) && pods.length === 0);
  if (unread || waiting) {
    return (
      <PodsUnknownUsage
        kind={kind}
        error={unread ? podsError : null}
        onRetry={onRetryPods}
      />
    );
  }

  // The one case metrics-server and a Prometheus disagree about. Both are
  // right that nothing is running; only one of them still holds what ran.
  const noneRuns =
    withMetrics.length > 0 && withMetrics.every((pod) => pod.idle);
  if (running.length === 0 || noneRuns) {
    const note = noneRuns
      ? t("empty", "usageWorkloadNotRunningNote")
      : `${idle} ${t("empty", pods.length > 0 ? "usageIdleNote" : "usageNoPodsNote")}`;
    if (past.state !== "ready" || scope === undefined) {
      return <IdleUsage note={note} />;
    }
    return (
      <UsageBlock
        kind={kind}
        uid={uid}
        scope={t("empty", "nothingRunning")}
        cpu={null}
        memory={null}
        // The template's ceiling for one replica, unmultiplied: there are no
        // pods to scale it by, and scaling by zero would erase a limit the
        // template does declare and print "no limits declared" under it.
        cpuLimit={ceiling.cpu}
        memoryLimit={ceiling.memory}
        noLimitNote={limitNote}
        sampledAt={null}
        status={null}
        connections={connections}
        history={scope}
        live={false}
        idleNote={noneRuns ? note : idle}
      />
    );
  }

  return (
    <UsageBlock
      kind={kind}
      uid={uid}
      scope={t("count", "summedOverPods", { n: running.length })}
      cpu={summed.cpuMillicores}
      memory={summed.memoryBytes}
      cpuLimit={ceiling.cpu === null ? null : ceiling.cpu * running.length}
      memoryLimit={
        ceiling.memory === null ? null : ceiling.memory * running.length
      }
      cpuRequest={requests.cpu === null ? null : requests.cpu * running.length}
      memoryRequest={
        requests.memory === null ? null : requests.memory * running.length
      }
      noLimitNote={limitNote}
      restarts={withMetrics.reduce((total, pod) => total + pod.restartCount, 0)}
      sampledAt={podSampledAt}
      status={podStatus}
      reading={{
        pending: podMetricsQuery.isPending,
        error: podMetricsQuery.data ? null : podMetricsQuery.error,
        retry: podMetricsQuery.refetch,
      }}
      connections={connections}
      history={scope}
    >
      {name && namespace && (
        <WorkloadCostLine
          group={WORKLOAD_GROUP[kind] ?? ""}
          kind={kind}
          name={name}
          namespace={namespace}
          billedTo={billedTo}
        />
      )}
    </UsageBlock>
  );
}

/**
 * Nothing running, said rather than drawn.
 *
 * An empty chart is a claim that something was measured and came back at
 * zero. A finished Job and a suspended CronJob were not measured at all, and
 * the difference is the whole point: a line along the floor invites someone
 * to ask why the workload is idle, when the answer is that it is not there.
 */
function IdleUsage({ note }: { note: string }) {
  const t = useT();
  return (
    <Section>
      <SectionHeader
        title={t("columns", "usage")}
        count={t("empty", "nothingRunning")}
      />
      <p className="px-1.5 pt-1 text-caption leading-snug text-fg-fnt">
        {note}
      </p>
    </Section>
  );
}

/** The pods were not read, or not yet: whether any run is not known, so nothing is said to. */
function PodsUnknownUsage({
  kind,
  error,
  onRetry,
}: {
  kind: string;
  error: unknown;
  onRetry?: () => unknown;
}) {
  const t = useT();
  const history = useCapabilityState("usage.history");
  const unreadObject = useObjectUnread();
  if (error && unreadObject)
    return (
      <Section>
        <SectionHeader title={t("columns", "usage")} />
        <WaitsOnObject className="mx-1.5 my-1" unread={unreadObject} />
      </Section>
    );
  return (
    <Section>
      <SectionHeader
        title={t("columns", "usage")}
        count={
          error ? (
            <span className="inline-flex items-center gap-1">
              {isRefusal(error) ? (
                <Lock className="h-3 w-3 text-warn" aria-hidden="true" />
              ) : (
                <TriangleAlert
                  className="h-3 w-3 text-warn"
                  aria-hidden="true"
                />
              )}
              {t("empty", "podsNotRead")}
            </span>
          ) : (
            t("readings", "healthStillReading")
          )
        }
      />
      {error ? (
        <Unknown
          className="mx-1.5 my-1"
          question={t("empty", "usagePodsNotRead", { kind })}
          error={error}
          onRetry={onRetry}
        />
      ) : (
        <>
          <UsageRowsSkeleton />
          {history.state !== "ready" && (
            // The chart lands with a line under it where no history supplier
            // answers; held here, the block does not grow when it arrives.
            <div data-held-note aria-hidden="true" className="invisible">
              <UsageNote>.</UsageNote>
            </div>
          )}
        </>
      )}
    </Section>
  );
}
