import { cronStatusWord, ownStatusWord } from "@/lib/status-words";
import {
  JobBadge,
  CronBadge,
  LastRunCause,
  LastRunValue,
  PodsCause,
  WorkloadDiagnosis,
  PeekWorkloadScaler,
} from "./peek-workload-diagnosis";
import { rolloutBadge } from "../-object/rollout-badge";

import { CopyableAddress } from "@/components/ui/copyable-value";
import { commands } from "@/lib/commands";
import {
  declaredContainers,
  podReadiness,
  PHASE_LABEL,
  type ContainerLists,
} from "@/lib/container-sequence";
import { declaredQuantity } from "@/lib/metric-format";
import { RestartsWords } from "../-object/ExitAgo";
import { NodeRef } from "../-object/NodeRef";
import { restartsAreNews } from "@/lib/crash-loop";
import {
  insideWait,
  podRole,
  podStatusTitle,
  settingUp,
  troubleCause,
} from "@/lib/share/pod-status";
import { PodCauseLine } from "../-object/CauseLine";
import { ReplacedNote } from "../-object/ReplacedNote";
import { PodListedFindings } from "./peek-listed";
import { formatDate } from "@/lib/utils";
import { jobEndRow } from "../-object/job-end";
import { ImageRef } from "@/components/object/ImageRef";
import type { T as Translate } from "@/i18n/useT";
import type {
  ContainerPhase,
  CronJobDetailInfo,
  Rollout,
} from "@/generated/types";
import type { KeyValueTone } from "@/components/object/key-values";
import { workloadRole } from "@/lib/workload-status";
import {
  controlledBy,
  ref,
  source,
  type PeekGroup,
  type PeekSources,
} from "./peek-sources-kit";
import { None } from "@/components/ui/none";

/**
 * Every image the thing runs, in run order, each row saying which kind of
 * container it belongs to.
 *
 * Given the lists rather than an array: `images(x.containers, t)` is precisely
 * how this group came to leave out a mesh proxy on all five workload kinds.
 * There is no room for the sequence UI in a peek row, so the phase arrives as
 * the word beside the name that the pod's Containers tab prints, without which
 * a reader counting three images cannot tell which one their pod is serving
 * from.
 */
function images(
  lists: ContainerLists<{ name: string; image: string; phase: ContainerPhase }>,
  t: Translate
): PeekGroup[] {
  const containers = declaredContainers(lists);
  if (!containers.length) return [];
  return [
    {
      title: t("columns", "images"),
      count: containers.length > 1 ? containers.length : undefined,
      items: containers.map((container) => ({
        label: (
          <>
            {container.name}
            {PHASE_LABEL[container.phase] && (
              <span className="ml-1.5 text-micro uppercase tracking-[0.04em] text-fg-fnt">
                {PHASE_LABEL[container.phase]}
              </span>
            )}
          </>
        ),
        value: <ImageRef image={container.image} />,
      })),
    },
  ];
}

/** A request or limit as the Containers tab spells it, or nothing when none is set. */
function prettyQuantity(
  value: string | null,
  kind: "cpu" | "memory"
): string | null {
  return value ? declaredQuantity(kind, value) : null;
}

/**
 * A ready count short of wanted, in the verdict's own terms: blue while its
 * pods are coming up, uncoloured where they went unread, amber otherwise.
 */
function shortTone(rollout: Rollout): KeyValueTone | undefined {
  const role = workloadRole(rollout);
  if (role === "pending") return "info";
  return role === "neutral" ? undefined : "warn";
}

/** The header badge the page header draws for the same verdict. */
function rolloutHeader(rollout: Rollout, t: Translate) {
  const badge = rolloutBadge(rollout, t);
  return {
    status: badge.status,
    statusLabel: badge.label,
    statusRole: badge.role,
    statusGlyph: badge.glyph,
    statusTitle: badge.title,
  };
}

export const WORKLOAD_SOURCES: PeekSources = {
  Pod: source(commands.getPod, (pod, _target, t, facts) => {
    const warned = facts?.warned ?? false;
    const readiness = podReadiness(pod);
    const notUp: KeyValueTone = insideWait(pod) && !warned ? "info" : "warn";
    const trouble = troubleCause(pod);
    const cause = trouble ?? settingUp(pod);
    return {
      status: pod.status.display,
      statusFrom: pod.nodeName,
      statusRole: podRole({ ...pod, kubeletWarned: warned }, null),
      statusTitle: podStatusTitle(pod, null, t),
      createdAt: pod.createdAt,
      endedAt: pod.status.failedAt,
      lead: (
        <>
          {cause ? (
            <PodCauseLine
              pod={pod}
              cause={cause}
              warnedOnly={!trouble}
              className="mt-3"
            />
          ) : (
            <PodListedFindings pod={pod} />
          )}
          <ReplacedNote pod={pod} className="mt-3" />
        </>
      ),
      groups: [
        {
          title: t("columns", "placement"),
          items: [
            // First: a verdict on the whole pod outranks what its containers did.
            ...(pod.status.message || pod.status.reason
              ? [
                  {
                    label: t("columns", "reason"),
                    value: [pod.status.reason, pod.status.message]
                      .filter(Boolean)
                      .join(": "),
                    tone: "err" as const,
                  },
                ]
              : []),
            {
              label: t("columns", "node"),
              value: pod.nodeName ? (
                <NodeRef name={pod.nodeName} className="max-w-full" />
              ) : (
                t("empty", "unscheduled")
              ),
              tone: pod.nodeName ? undefined : notUp,
            },
            {
              label: t("columns", "podIp"),
              value: (
                <CopyableAddress
                  value={pod.podIp}
                  label={t("columns", "podIp")}
                />
              ),
            },
            {
              label: t("columns", "restarts"),
              value: <RestartsWords pod={pod} />,
              tone: restartsAreNews(pod) ? "warn" : undefined,
            },
            {
              label: t("columns", "containers"),
              value: t("count", "readyOfTotal", {
                ready: readiness.ready,
                total: readiness.total,
              }),
              tone: readiness.allReady ? undefined : notUp,
            },
            // Only when it disagrees with the badge above. `Phase Running`
            // under a `Running` badge is the same word twice; `Phase
            // Running` under `CrashLoopBackOff` is the fact an SRE came for.
            ...(pod.status.phase !== pod.status.display
              ? [
                  {
                    label: t("columns", "phase"),
                    value: pod.status.phase,
                    mono: true,
                  },
                ]
              : []),
          ],
        },
        ...controlledBy(pod.ownerReferences, pod.namespace, t),
        // Every image, init and sidecar included: "which proxy build was
        // injected into this pod" is a question asked of this row, and the
        // app container's image never answers it.
        ...images(pod, t),
        {
          title: t("columns", "requestsAndLimits"),
          items: [
            {
              label: "CPU",
              value: `${prettyQuantity(pod.cpuRequests, "cpu") ?? t("empty", "noneLower")} → ${prettyQuantity(pod.cpuLimits, "cpu") ?? t("empty", "unlimited")}`,
              mono: true,
            },
            {
              label: t("columns", "memory"),
              value: `${prettyQuantity(pod.memoryRequests, "memory") ?? t("empty", "noneLower")} → ${prettyQuantity(pod.memoryLimits, "memory") ?? t("empty", "unlimited")}`,
              mono: true,
            },
          ],
        },
      ],
    };
  }),

  Deployment: source(commands.getDeployment, (deployment, _target, t) => ({
    ...rolloutHeader(deployment.rollout, t),
    createdAt: deployment.createdAt,
    lead: (
      <WorkloadDiagnosis
        kind="Deployment"
        name={deployment.name}
        namespace={deployment.namespace}
        rollout={deployment.rollout}
        detail={deployment}
      />
    ),
    groups: [
      {
        title: t("columns", "rollout"),
        items: [
          {
            label: t("columns", "replicas"),
            value: t("count", "readyOfTotal", {
              ready: deployment.replicas.ready,
              total: deployment.replicas.desired,
            }),
            tone:
              deployment.replicas.ready < deployment.replicas.desired
                ? shortTone(deployment.rollout)
                : undefined,
          },
          {
            label: t("columns", "upToDateCount"),
            value: deployment.replicas.updated,
            mono: true,
          },
          {
            label: t("columns", "availableCount"),
            value: deployment.replicas.available,
            mono: true,
          },
          {
            label: t("columns", "strategy"),
            value: deployment.strategy || <None />,
          },
        ],
      },
      ...controlledBy(deployment.ownerReferences, deployment.namespace, t),
      ...images(deployment, t),
    ],
  })),

  StatefulSet: source(commands.getStatefulset, (set, _target, t) => ({
    ...rolloutHeader(set.rollout, t),
    createdAt: set.createdAt,
    lead: (
      <WorkloadDiagnosis
        kind="StatefulSet"
        name={set.name}
        namespace={set.namespace}
        rollout={set.rollout}
        detail={set}
      />
    ),
    groups: [
      {
        title: t("columns", "replicas"),
        items: [
          {
            label: t("columns", "ready"),
            value: t("count", "nOfTotal", {
              n: set.replicas.ready,
              total: set.replicas.desired,
            }),
            tone:
              set.replicas.ready < set.replicas.desired
                ? shortTone(set.rollout)
                : undefined,
          },
          {
            label: t("columns", "current"),
            value: set.replicas.current,
            mono: true,
          },
          {
            label: t("settings", "serviceLabel"),
            value: set.serviceName ? (
              ref("Service", set.serviceName, set.namespace)
            ) : (
              <None />
            ),
          },
          {
            label: t("columns", "updateStrategy"),
            value: set.updateStrategy || <None />,
          },
        ],
      },
      ...images(set, t),
    ],
  })),

  DaemonSet: source(commands.getDaemonset, (set, _target, t) => ({
    ...rolloutHeader(set.rollout, t),
    createdAt: set.createdAt,
    lead: (
      <WorkloadDiagnosis
        kind="DaemonSet"
        name={set.name}
        namespace={set.namespace}
        rollout={set.rollout}
        detail={set}
      />
    ),
    groups: [
      {
        title: t("columns", "scheduling"),
        items: [
          {
            label: t("columns", "ready"),
            value: t("readings", "readyOfNodes", {
              ready: set.ready,
              of: t("count", "ofNodes", { n: set.desired }),
            }),
            tone: set.ready < set.desired ? shortTone(set.rollout) : undefined,
          },
          { label: t("columns", "current"), value: set.current, mono: true },
          {
            label: t("columns", "upToDateCount"),
            value: set.upToDate,
            mono: true,
          },
          {
            label: t("columns", "availableCount"),
            value: set.available,
            mono: true,
          },
          {
            label: t("columns", "updateStrategy"),
            value: set.updateStrategy || <None />,
          },
        ],
      },
      ...images(set, t),
    ],
  })),

  Job: source(commands.getJob, (job, _target, t) => ({
    status: job.status,
    statusLabel: ownStatusWord(job.status, t),
    badge: <JobBadge job={job} />,
    createdAt: job.createdAt,
    lead: (
      <>
        <PodsCause
          target={{ kind: "Job", name: job.name, namespace: job.namespace }}
          detail={job}
          settled={job.status === "Complete"}
          className="mt-3"
        />
        <PeekWorkloadScaler
          kind="Job"
          name={job.name}
          namespace={job.namespace}
          ownerReferences={job.ownerReferences}
        />
      </>
    ),
    groups: [
      {
        title: t("columns", "progress"),
        items: [
          {
            label: t("columns", "succeeded"),
            value: t("count", "nOfTotal", {
              n: job.succeeded,
              total: job.completions ?? 1,
            }),
          },
          {
            label: t("settings", "failed"),
            value: job.failed,
            mono: true,
            // Red only once the controller gave up; a pod it is retrying is a warning.
            tone:
              job.status === "Failed"
                ? "err"
                : job.failed > 0
                  ? "warn"
                  : undefined,
          },
          ...(job.failure?.reason
            ? [
                {
                  label: t("columns", "reason"),
                  value: job.failure.reason,
                  mono: true,
                  tone: "err" as const,
                },
              ]
            : []),
          ...(job.failure?.message
            ? [{ label: t("columns", "message"), value: job.failure.message }]
            : []),
          { label: t("columns", "active"), value: job.active, mono: true },
          {
            label: t("columns", "backoffLimit"),
            value: job.backoffLimit ?? <None />,
            mono: true,
          },
          {
            label: t("action", "started"),
            value: formatDate(job.startTime) ?? t("action", "notStarted"),
          },
          ...[jobEndRow(job, t)].filter((row) => row !== null),
        ],
      },
      ...controlledBy(job.ownerReferences, job.namespace, t),
      ...images(job, t),
    ],
  })),

  CronJob: source(commands.getCronjob, (cron, _target, t) => ({
    status: cron.suspend ? "Suspended" : "Active",
    statusLabel: cronStatusWord(cron.suspend, t),
    badge: <CronBadge cron={cron} />,
    createdAt: cron.createdAt,
    lead: (
      <>
        <LastRunCause
          namespace={cron.namespace}
          name={cron.name}
          className="mt-3"
        />
        <PeekWorkloadScaler
          kind="CronJob"
          name={cron.name}
          namespace={cron.namespace}
          ownerReferences={cron.ownerReferences}
        />
      </>
    ),
    groups: [
      {
        title: t("columns", "schedule"),
        items: [
          { label: t("columns", "schedule"), value: cron.schedule, mono: true },
          {
            label: t("columns", "timeZone"),
            value: cron.timezone || t("empty", "clusterLocal"),
          },
          lastRunRow(cron, t),
          {
            label: t("columns", "lastSuccess"),
            value: formatDate(cron.lastSuccessfulTime) ?? t("action", "never"),
          },
          { label: t("columns", "activeJobs"), value: cron.active, mono: true },
          {
            label: t("action", "concurrency"),
            value: cron.concurrencyPolicy || "Allow",
          },
        ],
      },
      ...images(cron, t),
    ],
  })),
};

const lastRunRow = (cron: CronJobDetailInfo, t: Translate) => ({
  label: t("columns", "lastRun"),
  value: <LastRunValue cron={cron} />,
});
