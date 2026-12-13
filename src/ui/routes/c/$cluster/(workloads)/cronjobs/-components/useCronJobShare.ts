import { useCallback } from "react";

import type {
  ShareContribution,
  ShareFrame,
} from "@/components/share/contribution";
import { templateContainersSection } from "../../-components/containers-section";
import { iconSvg } from "@/lib/icon-svg";
import type { ReportStat, ReportValue } from "@/lib/report";
import {
  ORDER,
  kindIcon,
  refOf,
  type PlacedSection,
  utcMoment,
} from "@/lib/report-parts";
import { statusRole } from "@/lib/status-role";
import {
  cronBadge,
  cronOutcome,
  outcomeWords,
  TONE_ROLE,
} from "@/lib/cron-outcome";
import { lastRunRefused } from "../../../-peek/cron-runs";
import { ownStatusWord } from "@/lib/status-words";
import { formatSince } from "@/lib/utils";
import type { CronJobDetailInfo, JobInfo } from "@/generated/types";
import { auditSections, type AuditRead } from "../../../-audit/audit-share";
import { useT, type T } from "@/i18n/useT";

export function cronJobStatusOf(
  cronJob: CronJobDetailInfo,
  t: T,
  refused = false
) {
  const { status, label } = cronBadge(cronJob, refused, t);
  return { text: label, role: statusRole(status) };
}

export function cronJobStatsOf(
  cronJob: CronJobDetailInfo,
  capturedAt: string,
  t: T,
  refused = false
): ReportStat[] {
  const stats: ReportStat[] = [
    {
      label: t("columns", "schedule"),
      value: cronJob.schedule || t("empty", "noneLower"),
    },
    { label: t("columns", "active"), value: String(cronJob.active) },
    lastRunStat(cronJob, capturedAt, t, refused),
  ];
  stats.push(
    cronJob.lastSuccessfulTime
      ? {
          label: t("columns", "lastSuccess"),
          value: Number.isNaN(Date.parse(cronJob.lastSuccessfulTime))
            ? cronJob.lastSuccessfulTime
            : utcMoment(Date.parse(cronJob.lastSuccessfulTime)),
        }
      : {
          label: t("columns", "lastSuccess"),
          value: cronJob.lastSchedule
            ? t("action", "noRunSucceededYet")
            : t("action", "cronJobNeverFired"),
          role: cronJob.lastSchedule ? "warn" : undefined,
        }
  );
  return stats;
}

function lastRunStat(
  cronJob: CronJobDetailInfo,
  capturedAt: string,
  t: T,
  refused: boolean
): ReportStat {
  const { word, tone } = outcomeWords(cronOutcome(cronJob, refused), t);
  return {
    label: t("columns", "lastRun"),
    value: cronJob.lastSchedule
      ? `${formatSince(Date.parse(cronJob.lastSchedule), Date.parse(capturedAt))} · ${word}`
      : word,
    role: tone ? TONE_ROLE[tone] : undefined,
  };
}

/** The runs the Jobs tab already read, newest first, with each one's own outcome. */
export function jobsSection(
  jobs: readonly JobInfo[] | undefined,
  error: unknown,
  capturedAt: string,
  t: T
): PlacedSection {
  const unread = error
    ? t("empty", "couldNotReadCronJobRuns")
    : jobs === undefined
      ? t("share", "stillReading")
      : null;
  const rows = (jobs ?? []).map((job) => {
    const cells: ReportValue[] = [
      {
        text: job.name,
        ref: refOf({ kind: "Job", name: job.name, namespace: job.namespace }),
      },
      {
        text: ownStatusWord(job.status, t) ?? (job.status || "Unknown"),
        role: statusRole(job.status || ""),
      },
      { text: `${job.succeeded}/${job.completions ?? 1}` },
      {
        text: job.createdAt
          ? formatSince(Date.parse(job.createdAt), Date.parse(capturedAt))
          : t("empty", "noneLower"),
      },
    ];
    return { cells };
  });
  return {
    id: "jobs",
    order: ORDER.own,
    title: t("action", "runs"),
    icon: iconSvg(kindIcon("Job")),
    count: unread ? null : rows.length,
    unread,
    body: {
      type: "table",
      columns: [
        t("columns", "name"),
        t("columns", "status"),
        t("columns", "completions"),
        t("columns", "age"),
      ],
      rows,
      more: null,
    },
  };
}

/**
 * What the CronJob page adds to the shared report: when it last ran, its
 * template and the recent runs the Jobs tab already read, each told with
 * its pods' refusal.
 */
export function useCronJobShare(
  cronJob: CronJobDetailInfo | undefined,
  jobs: readonly JobInfo[] | undefined,
  jobsError: unknown,
  /** The Audit tab's answer, which the file carries as the tab shows it. */
  audit?: AuditRead
): (frame: ShareFrame) => ShareContribution {
  const t = useT();
  return useCallback(
    (frame: ShareFrame): ShareContribution => {
      if (!cronJob) return {};
      const { capturedAt } = frame;
      const jobs_ = jobsSection(jobs, jobsError, capturedAt, t);
      const refused = jobs !== undefined && lastRunRefused(jobs);
      return {
        status: cronJobStatusOf(cronJob, t, refused),
        stats: cronJobStatsOf(cronJob, capturedAt, t, refused),
        sections: [
          templateContainersSection(cronJob, t),
          jobs_,
          ...auditSections(audit, t),
        ],
      };
    },
    [cronJob, jobs, jobsError, t, audit]
  );
}
