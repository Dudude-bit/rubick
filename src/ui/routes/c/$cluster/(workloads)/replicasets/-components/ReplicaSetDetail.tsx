import { useMemo } from "react";
import { changesTab } from "../../../-changes/changes-tab";
import { keepPreviousData } from "@tanstack/react-query";
import { useAttention } from "@/hooks/useAttention";
import { problemOfItems } from "../../../-object/problem";
import { useLiveQuery } from "@/hooks/useLiveQuery";
import { AlignLeft, BadgeCheck, Info, Layers2 } from "lucide-react";

import { LogViewer } from "../../../-logs/LogViewer";
import { lanePodOf } from "../../../-logs/lanes";
import { Section, SectionHeader } from "@/components/ui/section";
import { StatusBadge } from "@/components/ui/status-badge";
import { yamlTab } from "../../../-object/yaml-tab";
import { eventsTab } from "../../../-object/events-tab";
import { useObjectEvents } from "@/hooks/useObjectEvents";
import { PodListCard } from "../../../-object/PodListCard";
import { ResourceDetailLayout } from "../../../-object/ResourceDetailLayout";
import {
  conditionsMark,
  kindGlyph,
  podsMark,
  viewGlyph,
} from "@/components/object/detail-tab";
import { ContainerRows } from "../../../-object/container-rows";
import { Composition, ConditionRows } from "@/components/object/detail-blocks";
import {
  CountBlock,
  FactBlock,
  WorkloadOverview,
} from "../../-components/workload-overview";
import { replicaSplit, useStartsClock } from "../../-components/replica-gap";
import { useWorkloadPods } from "../../-components/workload-pods";
import { AlertsAbout } from "../../../-object/AlertsAbout";
import { WorkloadPodsCause } from "../../../-object/CauseLine";
import { serviceAccountRow } from "../../-components/identity-rows";
import { ResourceRef } from "@/components/object/ResourceRef";
import { KeyValueSection, type KeyValue } from "../../../-object/detail-kv";
import { recordToKeyValues } from "@/components/object/key-values";
import { useResourceDetail } from "@/hooks";
import { RevisionOwnerNotice } from "../../../-object/RevisionOwnerNotice";
import { useReplicaSetShare } from "./useReplicaSetShare";
import { commands } from "@/lib/commands";
import {
  readDeploymentReplicaSets,
  revisionOwnerIssue,
} from "@/lib/deployment-revisions";
import { queryKeys } from "@/lib/query-keys";
import { useOwnedPodsWatch } from "@/hooks/usePodWatch";
import { deliveryOfKind } from "@/lib/delivery";
import { objectLink } from "@/lib/links";
import { STALE_TIMES } from "@/lib/refresh";
import { ResourceType, toPlural } from "@/lib/resource-registry";
import type { ReplicaSetInfo } from "@/generated/types";
import { useT } from "@/i18n/useT";
import { verifiedOwnerReferences } from "./replica-set-scaling";

/**
 * One revision of a Deployment.
 *
 * There is no list page and no nav entry, on purpose: nobody opens a list of
 * ReplicaSets looking for one. You arrive from the event that scaled it, a
 * pod's owner chain, or a Deployment's revisions — and the question you
 * arrive with is always the same two, which is what this page is: *which
 * revision is this, and what is it doing.*
 */
export function ReplicaSetDetail() {
  const t = useT();
  const {
    name,
    namespace,
    resource: replicaSet,
    isLoading,
    error,
    yaml,
    copyYaml,
    activeTab,
    setActiveTab,
    goBack,
    freshness,
  } = useResourceDetail<ReplicaSetInfo>({
    resourceKind: ResourceType.ReplicaSet,
    fetchResource: (name, ns) => commands.getReplicaset(name, ns),
    defaultTab: "overview",
  });

  const podsKey = queryKeys.ownedPods(ResourceType.ReplicaSet, namespace, name);
  const podsQuery = useLiveQuery({
    queryKey: podsKey,
    queryFn: () => commands.getReplicasetPods(name!, namespace || null),
    enabled: !!namespace && !!name,
    placeholderData: keepPreviousData,
    staleTime: STALE_TIMES.resourceList,
    refresh: "resourceList",
  });
  const {
    pods,
    error: podsError,
    isPending: podsPending,
    refetch: refetchPods,
    split: splitPods,
  } = useWorkloadPods(
    ResourceType.ReplicaSet,
    namespace,
    name,
    podsQuery,
    podsKey,
    replicaSet?.replicas.ready
  );
  useOwnedPodsWatch(
    ResourceType.ReplicaSet,
    namespace,
    name,
    [podsKey],
    !!replicaSet
  );

  const owner = replicaSet?.ownerReferences.find(
    (ref) => ref.controller && ref.kind === ResourceType.Deployment
  );
  // Its pods' rows are filed under the Deployment, so the revision that runs
  // them carries them itself, as its Deployment's chip does.
  const attention = useAttention({ enabled: !!replicaSet });
  const trouble = useMemo(() => {
    if (!attention || !replicaSet) return null;
    const names = new Set(pods.map((pod) => pod.name));
    return problemOfItems(
      attention.items.filter(
        (item) =>
          item.kind === ResourceType.Pod &&
          item.namespace === replicaSet.namespace &&
          names.has(item.name)
      )
    );
  }, [attention, replicaSet, pods]);

  // Only to say how many other revisions the Deployment is holding on to.
  // Without it a page that is empty because it was superseded looks exactly
  // like a page that is empty because nothing ever ran.
  const siblings = useLiveQuery({
    queryKey: queryKeys.deploymentReplicaSets(
      namespace,
      owner?.name,
      owner?.uid
    ),
    queryFn: () =>
      readDeploymentReplicaSets(owner!.name, namespace!, owner?.uid),
    enabled: !!owner && !!namespace,
    staleTime: STALE_TIMES.resourceList,
    refresh: "resourceList",
  });

  const replicas = replicaSet?.replicas;
  const desired = replicas?.desired ?? 0;
  const current = replicas?.current ?? 0;
  const ready = replicas?.ready ?? 0;
  const missing = Math.max(0, desired - current);
  const startsNow = useStartsClock(splitPods);
  const split = replicaSplit(current, ready, splitPods, startsNow, t);

  const revision = replicaSet?.revision ?? null;
  const ownerIssue = revisionOwnerIssue(owner, siblings, t);
  const currentRevision =
    !owner || ownerIssue ? null : (replicaSet?.currentRevision ?? null);
  // No owner, or an owner that writes no revision: there is no newer
  // revision for this one to be behind, so "current" is a question with no
  // answer rather than a no.
  const standing =
    currentRevision === null || revision === null
      ? "unversioned"
      : revision === currentRevision
        ? "current"
        : "superseded";

  const retired = ownerIssue
    ? null
    : (siblings.data?.filter(
        (rs) => rs.replicas.desired === 0 && rs.uid !== replicaSet?.uid
      ).length ?? null);
  const scalingOwnerReferences = verifiedOwnerReferences(
    replicaSet?.ownerReferences,
    owner,
    ownerIssue,
    siblings.data
  );

  const events = useObjectEvents(ResourceType.ReplicaSet, name, namespace, {
    refresh: "slow",
  });

  const share = useReplicaSetShare(
    replicaSet,
    standing,
    owner,
    retired,
    pods,
    podsError,
    ownerIssue?.label
  );

  // Why there is nothing running here. Said twice because both places are on
  // screen at once — the short form beside the missing pods, the full one
  // under the bar — so neither is a verbatim echo of the other.
  const superseded = standing === "superseded";
  const whyEmpty = superseded
    ? t("empty", "supersededByRevision", { revision: currentRevision ?? "" })
    : standing === "current"
      ? t("empty", "deploymentScaledToZeroNote")
      : t("empty", "revisionHasNoPods");
  const noPods = superseded
    ? t("empty", "noPodsSuperseded", { revision: currentRevision ?? "" })
    : standing === "current"
      ? t("empty", "noPodsScaledToZero")
      : whyEmpty;

  const emptyPods = desired === 0 && current === 0;

  const facts: KeyValue[] = [
    {
      label: t("columns", "ownedBy"),
      value: ownerIssue ? (
        owner?.name
      ) : owner ? (
        <ResourceRef
          kind={ResourceType.Deployment}
          name={owner.name}
          namespace={replicaSet?.namespace}
          showKind={false}
        />
      ) : (
        t("empty", "noDeploymentRollingOut")
      ),
    },
    {
      label: t("columns", "revision"),
      value:
        revision === null ? (
          t("empty", "noneLower")
        ) : (
          <>
            {revision}
            {retired !== null && retired > 0 && (
              <span className="text-fg-fnt">
                {" "}
                · {t("count", "otherRevisionsAtZero", { n: retired })}
              </span>
            )}
          </>
        ),
      mono: revision !== null,
    },
    serviceAccountRow(replicaSet?.serviceAccountName, replicaSet?.namespace, t),
  ];

  const tabs = [
    {
      id: "overview",
      label: t("nav", "overview"),
      glyph: viewGlyph(Info),
      content: (
        <>
          {ownerIssue && <RevisionOwnerNotice issue={ownerIssue} />}
          <WorkloadOverview
            scalingSubject={{
              kind: "ReplicaSet",
              namespace: namespace ?? "",
              name: name ?? "",
              ownerReferences: scalingOwnerReferences,
            }}
            alerts={
              <AlertsAbout
                kind={ResourceType.ReplicaSet}
                name={name ?? ""}
                namespace={namespace ?? null}
              />
            }
            count={
              <CountBlock
                title={t("columns", "replicas")}
                subject={t("columns", "whatThisRevisionRuns")}
              >
                <Composition
                  total={desired}
                  label={t("count", "replicasWanted", { n: desired })}
                  segments={[
                    {
                      label: t("count", "readySegment", { n: split.ready }),
                      count: split.ready,
                      tone: "ok",
                    },
                    ...split.gap,
                    {
                      label: t("count", "notCreatedSegment", { n: missing }),
                      count: missing,
                      tone: "err",
                    },
                  ]}
                  emptyMessage={t("empty", "scaledToZero")}
                  // A bar of nothing is the picture of a fault. The end of a
                  // rollout looks identical, and only the sentence tells them
                  // apart — so the empty case never renders without one.
                  note={emptyPods ? whyEmpty : undefined}
                />
              </CountBlock>
            }
            declared={
              <FactBlock title={t("columns", "revision")} items={facts} />
            }
          />

          <KeyValueSection
            title={t("columns", "labels")}
            count={Object.keys(replicaSet?.labels ?? {}).length}
            items={recordToKeyValues(replicaSet?.labels ?? {})}
            emptyMessage={t("empty", "noLabels")}
          />
          <KeyValueSection
            title={t("columns", "annotations")}
            count={Object.keys(replicaSet?.annotations ?? {}).length}
            items={recordToKeyValues(replicaSet?.annotations ?? {})}
            emptyMessage={t("empty", "noAnnotations")}
          />
        </>
      ),
    },
    {
      id: "container-template",
      label: t("nav", "template"),
      glyph: viewGlyph(Layers2),
      content: <ContainerRows template={replicaSet} namespace={namespace} />,
    },
    {
      id: toPlural(ResourceType.Pod),
      label: t("columns", "pods"),
      glyph: kindGlyph(ResourceType.Pod),
      mark: podsMark(pods, t, { error: podsError, pending: podsPending }),
      content: (
        <PodListCard
          pods={pods}
          pending={podsPending}
          error={podsError}
          onRetry={() => void refetchPods()}
          // "No pods" on a superseded revision reads as a fault. It is the
          // ordinary end of a rollout, and the page has to say so.
          emptyMessage={emptyPods ? noPods : t("empty", "revisionHasNoPods")}
        />
      ),
    },
    {
      id: "logs",
      label: t("action", "logs"),
      glyph: viewGlyph(AlignLeft),
      kind: "surface" as const,
      content: (
        <div className="flex h-full flex-col">
          <div className="min-h-0 flex-1">
            <LogViewer
              key={`${namespace}/${name}`}
              namespace={namespace || ""}
              pods={pods.map(lanePodOf)}
              podsError={podsError}
              laneRule="pod"
              workload={name ? { owner: name, ownerKind: "ReplicaSet" } : null}
              idle={replicaSet && emptyPods ? whyEmpty : null}
            />
          </div>
        </div>
      ),
    },
    {
      id: "conditions",
      label: t("nav", "conditions"),
      glyph: viewGlyph(BadgeCheck),
      mark: conditionsMark(replicaSet?.conditions, t),
      content: (
        <Section>
          <SectionHeader
            title={t("columns", "conditions")}
            count={replicaSet?.conditions.length}
          />
          <ConditionRows
            conditions={replicaSet?.conditions ?? []}
            emptyMessage={t("empty", "noConditionsReplicaSet")}
            subject={{ kind: ResourceType.ReplicaSet, name, namespace }}
          />
        </Section>
      ),
    },
    eventsTab(events, t, { kind: ResourceType.ReplicaSet, name: name ?? "" }),
    changesTab(
      replicaSet
        ? {
            kind: "ReplicaSet",
            name: replicaSet.name,
            namespace: replicaSet.namespace,
            createdAt: replicaSet.createdAt,
          }
        : null,
      t
    ),
    yamlTab({
      yaml,
      onCopy: copyYaml,
      title: t("action", "kindYaml", { kind: "ReplicaSet" }),
      resourceKind: ResourceType.ReplicaSet,
      resourceName: replicaSet?.name || name || "",
      namespace: replicaSet?.namespace || namespace,
    }),
  ];

  return (
    <ResourceDetailLayout
      freshness={freshness}
      resource={replicaSet}
      delivery={deliveryOfKind(ResourceType.ReplicaSet, replicaSet)}
      trouble={trouble}
      share={share}
      isLoading={isLoading}
      error={error}
      resourceKind={ResourceType.ReplicaSet}
      // The parent of a revision is the Deployment it is a revision of.
      // There is no list of ReplicaSets to offer instead, so without an
      // owner the segment says the kind and goes nowhere.
      listLink={
        owner && !ownerIssue
          ? objectLink({
              kind: ResourceType.Deployment,
              name: owner.name,
              namespace: replicaSet?.namespace,
            })
          : null
      }
      listLabel={owner?.name}
      // And no list of them to narrow either: the namespace segment hands the
      // tab that scope and leaves the reader on the revision they opened.
      namespaceLink={null}
      title={replicaSet?.name || name || ""}
      namespace={replicaSet?.namespace || namespace}
      createdAt={replicaSet?.createdAt}
      statusBadge={
        replicaSet &&
        (standing === "unversioned" ? (
          <StatusBadge status={ready < desired ? "Degraded" : "Ready"}>
            {t("count", "slashReady", { n: ready, total: desired })}
          </StatusBadge>
        ) : (
          <StatusBadge
            status={standing === "current" ? "Current" : "Superseded"}
          >
            {standing === "current"
              ? t("empty", "currentRevisionLower")
              : t("empty", "supersededLower")}
          </StatusBadge>
        ))
      }
      badges={
        replicaSet &&
        standing !== "unversioned" && (
          <span className="text-caption text-fg-fnt">
            {emptyPods
              ? t("empty", "scaledToZero")
              : t("count", "slashReady", { n: ready, total: desired })}
          </span>
        )
      }
      summary={
        replicaSet && (
          <WorkloadPodsCause
            pods={splitPods}
            settled={ready >= desired && current >= desired}
            namespace={replicaSet.namespace}
            refused={replicaSet.podsRefused}
          />
        )
      }
      onBack={goBack}
      tabs={tabs}
      activeTab={activeTab}
      onTabChange={setActiveTab}
    />
  );
}
