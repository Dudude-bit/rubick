import { changesTab } from "../../../-changes/changes-tab";
import { useCallback, useMemo } from "react";
import { DeleteAction } from "../../../-object/DeleteAction";
import { Reading } from "@/components/ui/states";
import { useLiveQuery } from "@/hooks/useLiveQuery";
import { AlignLeft, BadgeCheck, Info, Layers2 } from "lucide-react";

import { LogViewer } from "../../../-logs/LogViewer";
import { lanePodOf } from "../../../-logs/lanes";
import { Section, SectionHeader } from "@/components/ui/section";
import { StatusBadge } from "@/components/ui/status-badge";
import { useRefusal } from "@/hooks/useRefusals";
import { jobWord } from "@/lib/create-refusal";
import { yamlTab } from "../../../-object/yaml-tab";
import { eventsTab } from "../../../-object/events-tab";
import { useObjectEvents } from "@/hooks/useObjectEvents";
import { RelatedResources } from "../../-components/RelatedResources";
import { PodListCard } from "../../../-object/PodListCard";
import { ResourceDetailLayout } from "../../../-object/ResourceDetailLayout";
import { WorkloadPodsCause } from "../../../-object/CauseLine";
import {
  conditionsMark,
  kindGlyph,
  podsMark,
  viewGlyph,
} from "@/components/object/detail-tab";
import { ContainerRows } from "../../../-object/container-rows";
import {
  CountBlock,
  FactBlock,
  WorkloadOverview,
} from "../../-components/workload-overview";
import { AlertsAbout } from "../../../-object/AlertsAbout";
import { deliveryOfKind } from "@/lib/delivery";
import { useDeliveryIntercept } from "../../../-delivery/useDelivery";
import { Composition, ConditionRows } from "@/components/object/detail-blocks";
import { serviceAccountRow } from "../../-components/identity-rows";
import { WorkloadUsage } from "../../-components/workload-usage";
import { WorkloadFlows } from "../../../-traffic/workload-traffic";
import { KeyValueSection, type KeyValue } from "../../../-object/detail-kv";
import { recordToKeyValues } from "@/components/object/key-values";
import { useResourceDetail } from "@/hooks";
import { useJobShare } from "./useJobShare";
import { commands } from "@/lib/commands";
import { queryKeys } from "@/lib/query-keys";
import { useOwnedPodsWatch } from "@/hooks/usePodWatch";
import { STALE_TIMES } from "@/lib/refresh";
import { ResourceType, toPlural } from "@/lib/resource-registry";
import { formatDate } from "@/lib/utils";
import { jobEndRow, jobRanFor } from "../../../-object/job-end";
import type { JobDetailInfo, PodInfo } from "@/generated/types";
import { controlledBy } from "@/lib/controlled-by";
import { cronJobOf } from "@/lib/cost";
import { useT } from "@/i18n/useT";
import { auditTab } from "../../../-audit/audit-tab";
import { useObjectAudit } from "../../../-audit/useAudit";
import { ownStatusWord } from "@/lib/status-words";

export function JobDetail() {
  const t = useT();
  const {
    name,
    namespace,
    resource: read,
    watched,
    isLoading,
    error,
    yaml,
    copyYaml,
    activeTab,
    setActiveTab,
    goBack,
    deleteMutation,
    freshness,
  } = useResourceDetail<JobDetailInfo>({
    resourceKind: ResourceType.Job,
    fetchResource: (name, ns) => commands.getJob(name, ns),
    deleteResource: (name, ns, uid) => commands.deleteJob(name, ns, uid),
    defaultTab: "overview",
  });
  const delivered = watched as JobDetailInfo | undefined;
  const held = delivered && delivered.uid === read?.uid ? delivered : read;

  const podsKey = queryKeys.ownedPods(ResourceType.Job, namespace, name);
  // The refusal is carried rather than swallowed: an empty list from a 403
  // reads as "this Job ran no pods", which is the one thing the pane may not
  // say on a read that did not happen.
  const {
    data: pods = [],
    error: podsError,
    isPending: podsPending,
    refetch: refetchPods,
  } = useLiveQuery({
    queryKey: podsKey,
    queryFn: async () => {
      if (!name || !namespace) return [];
      return await commands.listPods({
        namespace,
        labelSelector: `job-name=${name}`,
        fieldSelector: null,
        limit: null,
        statusFilter: null,
        selector: null,
        nodeName: null,
      });
    },
    enabled: !!namespace && !!name,
    staleTime: STALE_TIMES.resourceList,
    refresh: "resourceList",
    select: useCallback(
      (pods: PodInfo[]) => controlledBy(pods, held?.uid),
      [held?.uid]
    ),
  });
  useOwnedPodsWatch(ResourceType.Job, namespace, name, [podsKey], !!held);
  const refused = useRefusal(
    namespace,
    held?.uid,
    podsError || podsPending ? null : pods
  );
  const job = useMemo(() => {
    if (!held) return held;
    const status = jobWord(held.status, refused);
    return status === held.status ? held : { ...held, status };
  }, [held, refused]);

  const deliveryQuery = deliveryOfKind(ResourceType.Job, job);
  const intercept = useDeliveryIntercept(deliveryQuery);

  // An unset `completions` means the job is done after one successful pod.
  const completions = job?.completions ?? 1;
  const parallelism = job?.parallelism ?? 1;
  const backoffLimit = job?.backoffLimit ?? 6;
  const succeeded = job?.succeeded ?? 0;
  const failed = job?.failed ?? 0;
  const active = job?.active ?? 0;
  const unmade =
    refused === null
      ? 0
      : Math.max(0, Math.min(parallelism, completions - succeeded) - active);

  const events = useObjectEvents(ResourceType.Job, name, namespace, {
    refresh: "slow",
  });

  const audit = useObjectAudit(
    name && namespace ? { kind: "Job", namespace, name } : null,
    job ? job.uid : null,
    !!job
  );
  const share = useJobShare(
    job,
    podsPending ? undefined : pods,
    podsError,
    audit
  );

  const tabs = useMemo(
    () => [
      {
        id: "overview",
        label: t("nav", "overview"),
        glyph: viewGlyph(Info),
        content: (
          <>
            <WorkloadOverview
              scalingSubject={{
                kind: "Job",
                namespace: namespace ?? "",
                name: name ?? "",
                ownerReferences: held?.ownerReferences,
              }}
              alerts={
                <AlertsAbout
                  kind={ResourceType.Job}
                  name={name ?? ""}
                  namespace={namespace ?? null}
                />
              }
              count={
                <CountBlock
                  title={t("action", "run")}
                  // A Job counts completions rather than replicas, and what
                  // decides the number is the spec rather than an autoscaler:
                  // parallelism and the backoff limit are the same setting read
                  // two more ways, so they qualify the count under the bar
                  // instead of standing as rows beside it.
                  subject={t("action", "runSubject")}
                >
                  <Composition
                    total={completions}
                    label={
                      job?.completions == null
                        ? t("action", "successfulPodNeeded")
                        : t("count", "completionsWanted", { n: completions })
                    }
                    segments={[
                      {
                        label: t("count", "succeededSegment", { n: succeeded }),
                        count: succeeded,
                        tone: "neutral",
                      },
                      {
                        label: t("count", "runningSegment", { n: active }),
                        count: active,
                        tone: "ok",
                      },
                      {
                        label: t("count", "failedSegment", { n: failed }),
                        count: failed,
                        tone: "err",
                      },
                      {
                        label: t("count", "podNotCreatedSegment", {
                          n: unmade,
                        }),
                        count: unmade,
                        tone: "err",
                      },
                    ]}
                    note={
                      <>
                        {t("action", "atATime", { n: parallelism })} ·{" "}
                        {t("action", "upTo")} {backoffLimit}{" "}
                        {t("count", "retryNoun", { n: backoffLimit })}
                        {succeeded < completions &&
                          active === 0 &&
                          failed > 0 && (
                            <> · {t("action", "noPodRunningLastFailed")}</>
                          )}
                      </>
                    }
                  />
                </CountBlock>
              }
              usage={
                <WorkloadUsage
                  kind={ResourceType.Job}
                  billedTo={cronJobOf(job)}
                  uid={job?.uid}
                  name={job?.name || name}
                  namespace={job?.namespace || namespace}
                  template={job}
                  pods={pods}
                  podsError={podsError}
                  podsPending={podsPending}
                  onRetryPods={() => void refetchPods()}
                  idle={
                    job?.completionTime
                      ? t("empty", "jobFinished")
                      : failed > 0
                        ? t("empty", "jobNoPodRunningFailed")
                        : t("empty", "jobNoPodRunning")
                  }
                />
              }
              flows={
                <WorkloadFlows
                  kind={ResourceType.Job}
                  namespace={namespace}
                  name={name}
                  owners={job?.ownerReferences}
                />
              }
              declared={
                <FactBlock
                  title={t("action", "timing")}
                  items={timing(job, t)}
                />
              }
            >
              {job && (
                <RelatedResources
                  ownerReferences={job.ownerReferences}
                  namespace={job.namespace}
                />
              )}
            </WorkloadOverview>

            <KeyValueSection
              title={t("columns", "labels")}
              count={Object.keys(job?.labels ?? {}).length}
              items={recordToKeyValues(job?.labels ?? {})}
              emptyMessage={t("empty", "noLabels")}
            />
            <KeyValueSection
              title={t("columns", "annotations")}
              count={Object.keys(job?.annotations ?? {}).length}
              items={recordToKeyValues(job?.annotations ?? {})}
              emptyMessage={t("empty", "noAnnotations")}
            />
          </>
        ),
      },
      {
        id: "container-template",
        label: t("columns", "template"),
        glyph: viewGlyph(Layers2),
        content: <ContainerRows template={job} namespace={namespace} />,
      },
      {
        id: toPlural(ResourceType.Pod),
        label: t("columns", "pods"),
        glyph: kindGlyph(ResourceType.Pod),
        reading: podsPending,
        mark: podsMark(pods, t, { error: podsError, pending: podsPending }),
        content: (
          <PodListCard
            pods={pods}
            pending={podsPending}
            error={podsError}
            emptyMessage={t("empty", "noPodsForJob")}
          />
        ),
      },
      {
        id: "logs",
        label: t("action", "logs"),
        glyph: viewGlyph(AlignLeft),
        kind: "surface" as const,
        content: podsPending ? (
          <Reading>{t("action", "reading")}</Reading>
        ) : (
          <div className="flex h-full flex-col">
            <div className="min-h-0 flex-1">
              <LogViewer
                key={`${namespace}/${name}`}
                namespace={namespace || ""}
                pods={pods.map(lanePodOf)}
                podsError={podsError}
                laneRule="pod"
                workload={name ? { owner: name, ownerKind: "Job" } : null}
                idle={job?.completionTime ? t("empty", "jobFinished") : null}
              />
            </div>
          </div>
        ),
      },
      {
        id: "conditions",
        label: t("nav", "conditions"),
        glyph: viewGlyph(BadgeCheck),
        mark: conditionsMark(job?.conditions, t),
        content: (
          <Section>
            <SectionHeader
              title={t("nav", "conditions")}
              count={job?.conditions.length}
            />
            <ConditionRows
              conditions={job?.conditions ?? []}
              subject={{ kind: ResourceType.Job, name, namespace }}
            />
          </Section>
        ),
      },
      auditTab(audit, t),
      eventsTab(events, t, { kind: ResourceType.Job, name: name ?? "" }),
      changesTab(
        job
          ? {
              kind: "Job",
              name: job.name,
              namespace: job.namespace,
              createdAt: job.createdAt,
            }
          : null,
        t
      ),
      yamlTab({
        yaml,
        onCopy: copyYaml,
        title: t("action", "kindYaml", { kind: "Job" }),
        resourceKind: ResourceType.Job,
        resourceName: job?.name || name || "",
        namespace: job?.namespace || namespace,
      }),
    ],
    [
      audit,
      events,
      t,
      job,
      held?.ownerReferences,
      pods,
      podsError,
      refetchPods,
      podsPending,
      yaml,
      copyYaml,
      namespace,
      name,
      completions,
      parallelism,
      backoffLimit,
      succeeded,
      failed,
      active,
      unmade,
    ]
  );

  return (
    <ResourceDetailLayout
      freshness={freshness}
      resource={job}
      delivery={deliveryQuery}
      share={share}
      isLoading={isLoading}
      error={error}
      resourceKind={ResourceType.Job}
      title={job?.name || name || ""}
      namespace={job?.namespace || namespace}
      createdAt={job?.createdAt}
      statusBadge={
        job && (
          <StatusBadge status={job.status}>
            {ownStatusWord(job.status, t)}
          </StatusBadge>
        )
      }
      badges={
        job?.failure?.reason ? (
          <span className="font-mono text-caption text-err">
            {job.failure.reason}
          </span>
        ) : (
          failed > 0 && (
            // A failed pod the Job is still retrying is a warning; only the
            // controller's Failed condition is a failure.
            <span className="text-caption text-warn">
              {t("count", "failedPods", { n: failed })}
            </span>
          )
        )
      }
      summary={
        job && (
          <WorkloadPodsCause
            pods={podsError || podsPending ? null : pods}
            settled={job.status === "Complete"}
            namespace={job.namespace}
            refused={refused}
          />
        )
      }
      onBack={goBack}
      actions={
        <DeleteAction
          kind={ResourceType.Job}
          name={job?.name || name || ""}
          namespace={job?.namespace || namespace}
          detail={job}
          intercept={intercept("Delete")}
          mutation={deleteMutation}
        />
      }
      tabs={tabs}
      activeTab={activeTab}
      onTabChange={setActiveTab}
    />
  );
}

/** When it started, when it stopped, and what it runs as. */
function timing(
  job: JobDetailInfo | undefined,
  t: ReturnType<typeof useT>
): KeyValue[] {
  const ran = job ? jobRanFor(job, Date.now()) : null;
  const end = job ? jobEndRow(job, t) : null;

  return [
    {
      label: t("action", "started"),
      value: job?.startTime
        ? formatDate(job.startTime)
        : t("action", "notStarted"),
      tone: job?.startTime ? undefined : "warn",
    },
    ...(end ? [end] : []),
    ...(ran ? [{ label: t("action", "ranFor"), value: ran, mono: true }] : []),
    ...(job?.activeDeadlineSeconds
      ? [
          {
            label: t("action", "deadline"),
            value: t("action", "afterStart", { n: job.activeDeadlineSeconds }),
            mono: true,
          },
        ]
      : []),
    serviceAccountRow(job?.serviceAccountName, job?.namespace, t),
  ];
}
