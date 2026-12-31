import { requiredUid } from "@/hooks/useReadUid";
import { useMemo, useState } from "react";
import { DeleteAction } from "../../../-object/DeleteAction";
import { DeliveryInterceptBody } from "../../../-delivery/delivery-intercept";
import { WorkloadPodsCause } from "../../../-object/CauseLine";
import { keepPreviousData } from "@tanstack/react-query";
import { useLiveQuery } from "@/hooks/useLiveQuery";
import { AlignLeft, BadgeCheck, Info, Layers2 } from "lucide-react";

import { Unknown } from "@/components/ui/unknown";
import { Section, SectionHeader } from "@/components/ui/section";
import { RolloutBadge, RolloutSummary } from "../../../-object/RolloutSummary";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { LogViewer } from "../../../-logs/LogViewer";
import { useAsk } from "../../../-object/useAsk";
import type { After } from "@/lib/tell-me-when";
import { lanePodOf } from "../../../-logs/lanes";
import { MetricsStatusBanner } from "../../../-metrics";
import { yamlTab } from "../../../-object/yaml-tab";
import { eventsTab } from "../../../-object/events-tab";
import { useObjectEvents } from "@/hooks/useObjectEvents";
import { RelatedResources } from "../../-components/RelatedResources";
import { replicaSplit, useStartsClock } from "../../-components/replica-gap";
import { useWorkloadPods } from "../../-components/workload-pods";
import {
  podCounts,
  podsAhead,
  readyBesideBadge,
  rolloutSettled,
  startOf,
  watchedWorkload,
  workloadRole,
} from "@/lib/workload-status";
import { ROLE_ICON, ROLE_TEXT, type StatusRole } from "@/lib/status-role";
import { TrafficChain } from "../../../-object/TrafficChain";
import { ChainWatches } from "../../../-object/ChainWatches";
import { connectionsTab } from "../../../-object/connections-tab";
import { PodListCard } from "../../../-object/PodListCard";
import { useGovernanceFindings } from "../../-components/use-governance-findings";
import { PodsTroubleLines } from "../../../-object/PodsTrouble";
import { usePodsTrouble, withPodsTrouble } from "../../../-object/pods-trouble";
import { ResourceDetailLayout } from "../../../-object/ResourceDetailLayout";
import { unreadOf } from "../../../-object/problem";
import {
  conditionsMark,
  readCountMark,
  kindGlyph,
  podsMark,
  viewGlyph,
  type DetailTab,
} from "@/components/object/detail-tab";
import { RevisionRows } from "../../../-object/child-rows";
import { changesTab } from "../../../-changes/changes-tab";
import { useRollback } from "../../../-object/useRollback";
import { revisionOfReplicaSet, revisionsOfOwner } from "@/lib/changes";
import { ScaleControl, type ScaleRequest } from "../../../-object/ScaleControl";
import { ContainerRows } from "../../../-object/container-rows";
import { deliveryOfKind } from "@/lib/delivery";
import { scaleWarnings } from "@/lib/governance";
import {
  CountBlock,
  FactBlock,
  WorkloadOverview,
} from "../../-components/workload-overview";
import { AlertsAbout } from "../../../-object/AlertsAbout";
import { RestartAction } from "../../../-object/RestartDialog";
import { readinessOf, restartedWords } from "@/lib/restart-plan";
import { guardedOf, useDenied } from "@/lib/access";
import { cn } from "@/lib/utils";
import { useCriticalGate } from "@/hooks/useCriticalGate";
import { useDeliveryIntercept } from "../../../-delivery/useDelivery";
import {
  Composition,
  ConditionRows,
  ReasonTip,
} from "@/components/object/detail-blocks";
import { WorkloadUsage } from "../../-components/workload-usage";
import { WorkloadFlows } from "../../../-traffic/workload-traffic";
import { serviceAccountRow } from "../../-components/identity-rows";
import { KeyValueSection, type KeyValue } from "../../../-object/detail-kv";
import { recordToKeyValues } from "@/components/object/key-values";
import { PinAction } from "../../-components/PinAction";
import { useResourceMutation, useResourceDetail } from "@/hooks";
import { useDeploymentShare } from "./useDeploymentShare";
import { useChainAnswer } from "@/hooks/useChainAnswer";
import { useHeldRead, useReadBehind } from "@/hooks/useHeldRead";
import { useMetrics } from "@/hooks/useMetrics";
import { useOwnedPodsWatch } from "@/hooks/usePodWatch";
import { commands } from "@/lib/commands";
import { readDeploymentReplicaSets } from "@/lib/deployment-revisions";
import { queryKeys } from "@/lib/query-keys";
import { normalizeTauriError } from "@/lib/error-utils";
import { STALE_TIMES } from "@/lib/refresh";
import { ResourceType, toPlural } from "@/lib/resource-registry";
import type { DeploymentInfo } from "@/generated/types";
import { useT } from "@/i18n/useT";
import { auditTab } from "../../../-audit/audit-tab";
import { useObjectAudit } from "../../../-audit/useAudit";

function PodsAhead({ text, role }: { text: string; role: StatusRole }) {
  const Icon = ROLE_ICON[role];
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 text-caption",
        ROLE_TEXT[role]
      )}
      data-testid="pods-ahead"
    >
      <Icon className="h-3 w-3 flex-none" aria-hidden />
      {text}
    </span>
  );
}

/** States the pods' cause would only restate a healthy verdict beside. */

export function DeploymentDetail() {
  const t = useT();
  const [imageUid, setImageUid] = useState<string | null>(null);
  const imageDialogOpen = imageUid !== null;
  const [newImage, setNewImage] = useState("");
  const [selectedContainer, setSelectedContainer] = useState("");
  // Updating a container image rolls out new code — a change to the cluster,
  // gated on a critical one exactly like Scale, Restart and Delete beside it.
  const imageGate = useCriticalGate(imageDialogOpen);
  const {
    name,
    namespace,
    resource: read,
    watched,
    isLoading,
    error,
    yaml: deploymentYaml,
    copyYaml,
    activeTab,
    setActiveTab,
    goBack,
    deleteMutation,
    freshness,
  } = useResourceDetail<DeploymentInfo>({
    resourceKind: ResourceType.Deployment,
    fetchResource: (name, ns) => commands.getDeployment(name, ns),
    deleteResource: (name, ns, uid) => commands.deleteDeployment(name, ns, uid),
    defaultTab: "overview",
  });
  const patchDenied = useDenied(
    name ? guardedOf(ResourceType.Deployment, namespace || null, name) : null
  ).patch;

  const chain = useChainAnswer(ResourceType.Deployment, name, namespace);
  const connections = chain.read;
  const findings = useGovernanceFindings(connections);
  const podsTrouble = usePodsTrouble(ResourceType.Deployment, namespace, name);

  const podsKey = queryKeys.ownedPods(ResourceType.Deployment, namespace, name);
  const podsQuery = useLiveQuery({
    queryKey: podsKey,
    queryFn: async () => {
      try {
        return await commands.getDeploymentPods(name!, namespace || null);
      } catch (err) {
        throw new Error(normalizeTauriError(err), { cause: err });
      }
    },
    enabled: !!namespace && !!name,
    placeholderData: keepPreviousData,
    staleTime: STALE_TIMES.resourceList,
    refresh: "resourceList",
    refetchOnWindowFocus: false,
  });
  const delivered = watched as DeploymentInfo | undefined;
  const current = delivered && delivered.uid === read?.uid ? delivered : read;
  const {
    pods,
    error: podsError,
    isPending: podsPending,
    refetch: refetchPods,
    split: splitPods,
  } = useWorkloadPods(
    ResourceType.Deployment,
    namespace,
    name,
    podsQuery,
    podsKey,
    current?.replicas.ready
  );
  const startsNow = useStartsClock(splitPods);
  // The watch's own object, so the header moves in the frame the watch
  // delivers it rather than a read later: Sam's header trailed kubectl by
  // 0.2 to 0.6 s at every flip.
  const deployment = useMemo(
    () =>
      watchedWorkload(
        read,
        delivered,
        splitPods && splitPods.map(startOf),
        startsNow
      ),
    [read, delivered, splitPods, startsNow]
  );
  useOwnedPodsWatch(
    ResourceType.Deployment,
    namespace,
    name,
    [podsKey, chain.key],
    !!deployment
  );

  const revisionsKey = queryKeys.deploymentReplicaSets(
    namespace,
    name,
    deployment?.uid
  );
  const revisionsQuery = useLiveQuery({
    queryKey: revisionsKey,
    queryFn: () =>
      readDeploymentReplicaSets(name!, namespace || null, deployment?.uid),
    enabled: !!namespace && !!name && !!deployment,
    staleTime: STALE_TIMES.resourceList,
    refresh: "resourceList",
  });
  const revisionsHeld = useHeldRead(
    ResourceType.Deployment,
    namespace,
    name,
    revisionsQuery,
    revisionsKey
  );
  const revisionsBehind = useReadBehind(
    ResourceType.Deployment,
    namespace,
    name,
    {
      at: revisionsQuery.dataUpdatedAt,
      contradicted:
        revisionsHeld.data?.length === 0 &&
        !!deployment &&
        Math.max(
          deployment.replicas.ready,
          deployment.replicas.updated,
          deployment.replicas.available
        ) > 0,
    },
    revisionsKey
  );
  const verified = useMemo(
    () =>
      revisionsHeld.data &&
      revisionsOfOwner(revisionsHeld.data, deployment?.uid),
    [revisionsHeld.data, deployment?.uid]
  );
  const revisionsRead = revisionsBehind ? undefined : (verified ?? undefined);
  const revisionsError =
    revisionsHeld.error ??
    (verified === null
      ? new Error(
          t("action", deployment?.uid ? "writeReplaced" : "writeNeedsUid")
        )
      : null);
  const revisionsPending = revisionsHeld.isPending || revisionsBehind;
  const refetchRevisions = revisionsHeld.refetch;
  const revisions = revisionsRead ?? [];

  // For the banner only. The Usage block reads the same query through the
  // same key, so this costs one fetch between them.
  const { podStatus } = useMetrics({
    namespace: namespace || null,
    includeNodes: false,
    enabled: !!deployment,
  });

  // Every action here is followed for two minutes and answered: rolled
  // out, failed, or no answer. The generation the page saw before the
  // click is what the answer is measured against.
  const asking = useAsk();
  const generationNow = deployment?.generation ?? null;
  const follow = (after: After) => {
    if (!name) return;
    asking.ask(
      { kind: "Deployment", namespace: namespace || null, name },
      after
    );
  };

  const scaleMutation = useResourceMutation(
    async ({ replicas, expectedUid }: ScaleRequest) => {
      if (!name) return;
      await commands.scaleDeployment(
        name,
        replicas,
        namespace || null,
        requiredUid(expectedUid, t)
      );
    },
    {
      toast: {
        successTitle: t("action", "kindScaled", {
          kind: ResourceType.Deployment,
        }),
        successDescription: (_data, { replicas }) =>
          t("action", "kindScaledDetail", {
            kind: ResourceType.Deployment,
            name: name ?? "",
            n: replicas,
          }),
        errorPrefix: t("action", "scaleKindFailed", {
          kind: ResourceType.Deployment,
        }),
      },
      invalidateQueryKeys:
        namespace && name
          ? [queryKeys.detail(ResourceType.Deployment, namespace, name)]
          : [],
    }
  );

  const restarted = restartedWords(
    deployment?.rolloutPlan,
    ResourceType.Deployment,
    name ?? "",
    t
  );
  const restartMutation = useResourceMutation(
    async (uid: string | undefined) => {
      if (!name || !namespace) return;
      await commands.restartDeployment(name, namespace, requiredUid(uid, t));
    },
    {
      toast: {
        successTitle: restarted.title,
        successDescription: restarted.description,
        errorPrefix: t("action", "restartKindFailed", {
          kind: ResourceType.Deployment,
        }),
      },
      invalidateQueryKeys:
        name && namespace
          ? [queryKeys.detail(ResourceType.Deployment, namespace, name)]
          : [],
      onSuccess: () =>
        follow({
          action: "restart",
          replicas: null,
          generationBefore: generationNow,
        }),
    }
  );

  if (imageUid !== null && imageUid !== deployment?.uid) setImageUid(null);
  const updateImageMutation = useResourceMutation(
    async (uid: string) => {
      if (!name || !namespace) return;
      await commands.updateDeploymentImage(
        name,
        selectedContainer,
        newImage,
        namespace,
        requiredUid(uid, t)
      );
    },
    {
      toast: {
        successTitle: t("action", "imageUpdated"),
        successDescription: t("action", "imageUpdatedDetail", {
          container: selectedContainer,
          image: newImage,
        }),
        errorPrefix: t("action", "updateImageFailed"),
        actionTitle: [
          t("action", "updateContainerImage"),
          `${namespace}/${name}`,
          selectedContainer,
        ].join(" · "),
      },
      invalidateQueryKeys:
        name && namespace
          ? [queryKeys.detail(ResourceType.Deployment, namespace, name)]
          : [],
      onSuccess: () => {
        setImageUid(null);
        follow({
          action: "image",
          replicas: null,
          generationBefore: generationNow,
        });
      },
    }
  );

  const openImageDialog = (containerName: string, currentImage: string) => {
    setSelectedContainer(containerName);
    setNewImage(currentImage);
    setImageUid(deployment?.uid ?? null);
  };

  const deliveryQuery = deliveryOfKind(ResourceType.Deployment, deployment);
  const intercept = useDeliveryIntercept(deliveryQuery);
  const imageWarning = imageDialogOpen
    ? intercept(t("action", "update"))
    : null;

  const rollback = useRollback({
    subject: {
      kind: "Deployment",
      uid: deployment?.uid,
      name: name ?? "",
      namespace: namespace ?? "",
    },
    revisions: revisions.map(revisionOfReplicaSet),
    intercept: intercept(t("action", "rollBack")),
  });

  const events = useObjectEvents(ResourceType.Deployment, name, namespace, {
    uid: deployment?.uid,
    refresh: "slow",
  });

  const audit = useObjectAudit(
    name && namespace ? { kind: "Deployment", namespace, name } : null,
    deployment ? `${deployment.uid}/${deployment.generation ?? ""}` : null,
    !!deployment
  );
  const share = useDeploymentShare(
    deployment,
    revisionsError ? null : revisions,
    pods,
    podsError,
    audit
  );

  const replicas = deployment?.replicas;
  const desired = replicas?.desired ?? 0;
  // A pod the API server refused was never made, which is not "not ready".
  const created =
    deployment?.podsRefused != null && splitPods
      ? Math.min(desired, splitPods.length)
      : desired;
  const split = replicaSplit(
    created,
    replicas?.ready ?? 0,
    splitPods,
    startsNow,
    t,
    !!deployment && workloadRole(deployment.rollout) === "pending"
  );
  const rollout = deployment?.rollout;
  const ahead =
    rollout &&
    podsAhead(
      rollout,
      splitPods && podCounts(splitPods, startsNow),
      desired,
      t
    );

  // Desired, ready, available and up-to-date are one count read four ways, and
  // as four rows the reader had to subtract them to find the gap the bar shows
  // outright. The two the bar does not partition qualify it underneath.
  const facts: KeyValue[] = [
    {
      label: t("columns", "strategy"),
      value: deployment?.strategy || "RollingUpdate",
    },
    serviceAccountRow(deployment?.serviceAccountName, deployment?.namespace, t),
  ];

  const tabs: DetailTab[] = [
    {
      id: "overview",
      label: t("nav", "overview"),
      glyph: viewGlyph(Info),
      content: (
        <>
          {podStatus?.status !== "available" && (
            <MetricsStatusBanner status={podStatus} />
          )}

          <WorkloadOverview
            scalingSubject={{
              kind: "Deployment",
              namespace: namespace ?? "",
              name: name ?? "",
            }}
            alerts={
              <AlertsAbout
                kind={ResourceType.Deployment}
                name={name ?? ""}
                namespace={namespace ?? null}
              />
            }
            count={
              <CountBlock
                title={t("columns", "replicas")}
                governance={connections}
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
                      label: t("count", "notCreatedSegment", {
                        n: desired - created,
                      }),
                      count: desired - created,
                      tone: "err",
                    },
                  ]}
                  emptyMessage={t("empty", "scaledToZero")}
                  note={t("count", "upToDateAvailable", {
                    updated: t("count", "replicasUpToDate", {
                      n: replicas?.updated ?? 0,
                    }),
                    available: t("count", "replicasAvailable", {
                      n: replicas?.available ?? 0,
                    }),
                  })}
                />
              </CountBlock>
            }
            usage={
              <WorkloadUsage
                kind={ResourceType.Deployment}
                uid={deployment?.uid}
                name={deployment?.name || name}
                namespace={deployment?.namespace || namespace}
                template={deployment}
                pods={pods}
                podsError={podsError}
                podsPending={podsPending}
                onRetryPods={() => void refetchPods()}
                idle={
                  desired === 0
                    ? t("empty", "kindScaledToZero", {
                        kind: ResourceType.Deployment,
                      })
                    : t("empty", "kindNoPodsRunning", {
                        kind: ResourceType.Deployment,
                      })
                }
                connections={connections.data}
              />
            }
            traffic={<TrafficChain query={connections} />}
            flows={
              <WorkloadFlows
                kind={ResourceType.Deployment}
                namespace={namespace}
                name={name}
              />
            }
            declared={
              <FactBlock title={t("nav", "howDeclared")} items={facts} />
            }
          >
            {deployment && (
              <RelatedResources
                ownerReferences={deployment.ownerReferences}
                namespace={deployment.namespace}
                connections={connections.data}
              />
            )}
          </WorkloadOverview>

          <KeyValueSection
            title={t("columns", "labels")}
            count={Object.keys(deployment?.labels ?? {}).length}
            items={recordToKeyValues(deployment?.labels ?? {})}
            emptyMessage={t("empty", "noLabels")}
          />
          <KeyValueSection
            title={t("columns", "annotations")}
            count={Object.keys(deployment?.annotations ?? {}).length}
            items={recordToKeyValues(deployment?.annotations ?? {})}
            emptyMessage={t("empty", "noAnnotations")}
          />
        </>
      ),
    },
    connectionsTab(connections, t, deliveryQuery),
    {
      id: "container-template",
      label: t("nav", "template"),
      glyph: viewGlyph(Layers2),
      content: (
        <ContainerRows
          template={deployment}
          namespace={namespace}
          onUpdateImage={openImageDialog}
          imageDenied={patchDenied}
        />
      ),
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
          onRetry={() => void refetchPods()}
        />
      ),
    },
    {
      id: toPlural(ResourceType.ReplicaSet),
      label: t("nav", "revisions"),
      glyph: kindGlyph(ResourceType.ReplicaSet),
      // A count rather than a severity: an old revision at zero is what a
      // rollout leaves behind, not a fault.
      mark: revisionsError
        ? readCountMark(null, t("empty", "revisionsUnread"), revisionsError)
        : readCountMark(revisionsRead ? revisionsRead.length : null, null),
      content: revisionsError ? (
        <Unknown
          question={t("empty", "revisionsUnread")}
          error={revisionsError}
          onRetry={() => void refetchRevisions()}
        />
      ) : (
        <RevisionRows
          revisions={revisions}
          pending={revisionsPending}
          onRollback={(rs) => rollback.offer(revisionOfReplicaSet(rs))}
          rollbackDenied={rollback.denied}
        />
      ),
    },
    changesTab(
      deployment
        ? {
            kind: "Deployment",
            uid: deployment.uid,
            name: deployment.name,
            namespace: deployment.namespace,
            labels: deployment.labels,
            annotations: deployment.annotations,
            createdAt: deployment.createdAt,
          }
        : null,
      t
    ),
    {
      id: "logs",
      label: t("action", "logs"),
      glyph: viewGlyph(AlignLeft),
      kind: "surface",
      content: (
        <div className="flex h-full flex-col">
          <div className="min-h-0 flex-1">
            <LogViewer
              key={`${namespace}/${name}`}
              namespace={namespace || ""}
              pods={pods.map(lanePodOf)}
              podsError={podsError}
              laneRule="pod"
              workload={name ? { owner: name, ownerKind: "Deployment" } : null}
              idle={
                replicas && desired === 0
                  ? t("empty", "kindScaledToZero", {
                      kind: ResourceType.Deployment,
                    })
                  : null
              }
            />
          </div>
        </div>
      ),
    },
    {
      id: "conditions",
      label: t("nav", "conditions"),
      glyph: viewGlyph(BadgeCheck),
      mark: conditionsMark(deployment?.conditions, t),
      content: (
        <Section>
          <SectionHeader
            title={t("nav", "conditions")}
            count={deployment?.conditions.length || undefined}
          />
          <ConditionRows
            conditions={deployment?.conditions ?? []}
            subject={{ kind: ResourceType.Deployment, name, namespace }}
          />
        </Section>
      ),
    },
    auditTab(audit, t),
    eventsTab(events, t, { kind: ResourceType.Deployment, name: name ?? "" }),
    yamlTab({
      title: t("action", "kindYaml", { kind: "Deployment" }),
      yaml: deploymentYaml,
      resourceKind: ResourceType.Deployment,
      resourceName: name || "",
      namespace,
      onCopy: copyYaml,
    }),
  ];

  return (
    <>
      <ChainWatches services={chain.services} reads={[chain.key]} />
      <ResourceDetailLayout
        freshness={freshness}
        resource={deployment}
        delivery={deliveryQuery}
        share={share}
        isLoading={isLoading}
        error={error}
        resourceKind={ResourceType.Deployment}
        title={deployment?.name || ""}
        namespace={deployment?.namespace}
        createdAt={deployment?.createdAt}
        findings={findings}
        trouble={withPodsTrouble(findings, podsTrouble)}
        statusRole={rollout && workloadRole(rollout)}
        unread={unreadOf([
          [t("columns", "events"), events.error],
          [t("columns", "pods"), podsError],
          [t("nav", "revisions"), revisionsError],
        ])}
        statusBadge={rollout && <RolloutBadge rollout={rollout} />}
        badges={
          rollout &&
          replicas && (
            <>
              <span className="text-caption text-fg-mut">
                {readyBesideBadge(replicas.ready, replicas.desired, rollout, t)}
              </span>
              {ahead && <PodsAhead {...ahead} />}
            </>
          )
        }
        onBack={goBack}
        actions={
          <>
            <PinAction kind="Deployment" namespace={namespace} name={name} />
            <ScaleControl
              expectedUid={deployment?.uid}
              kind={ResourceType.Deployment}
              name={name ?? ""}
              namespace={namespace || null}
              current={deployment?.replicas.desired}
              ready={!!deployment}
              reason={patchDenied}
              warnings={scaleWarnings(connections, intercept("Scale"), t)}
              reading={connections.isPending}
              mutation={scaleMutation}
            />
            <RestartAction
              expectedUid={deployment?.uid}
              kind={ResourceType.Deployment}
              name={name ?? ""}
              namespace={namespace || null}
              plan={deployment?.rolloutPlan}
              readiness={readinessOf(deployment)}
              intercept={intercept("Restart")}
              mutation={restartMutation}
            />
            <DeleteAction
              kind={ResourceType.Deployment}
              name={deployment?.name || ""}
              namespace={deployment?.namespace}
              detail={deployment}
              intercept={intercept("Delete")}
              mutation={deleteMutation}
            />
          </>
        }
        headerNote={
          rollout && (
            <RolloutSummary
              rollout={rollout}
              subject={{ kind: ResourceType.Deployment, name, namespace }}
              place="header"
            />
          )
        }
        summary={
          rollout && (
            <>
              <WorkloadPodsCause
                pods={splitPods}
                settled={rolloutSettled(rollout)}
                namespace={namespace ?? ""}
                refused={deployment?.podsRefused ?? null}
                className="mb-1"
              />
              <PodsTroubleLines pods={podsTrouble} />
              <RolloutSummary
                rollout={rollout}
                subject={{ kind: ResourceType.Deployment, name, namespace }}
                place="line"
              />
            </>
          )
        }
        tabs={tabs}
        activeTab={activeTab}
        onTabChange={setActiveTab}
      />

      {/* Both are opened from the strip's row, and so from whichever tab the
          reader is on. Inside the Overview's panel they would be unmounted the
          moment that tab was not the open one. */}

      <Dialog
        open={imageDialogOpen}
        onOpenChange={(open) => {
          if (!open) setImageUid(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("action", "updateContainerImage")}</DialogTitle>
            {imageGate.notice}
          </DialogHeader>
          {imageWarning && <DeliveryInterceptBody intercept={imageWarning} />}
          <div className="space-y-4">
            <div className="space-y-2">
              <Label>{t("columns", "container")}</Label>
              <Input value={selectedContainer} disabled />
            </div>
            <div className="space-y-2">
              <Label htmlFor="image">{t("action", "newImage")}</Label>
              <Input
                id="image"
                value={newImage}
                onChange={(e) => setNewImage(e.target.value)}
                placeholder={t("action", "imagePlaceholder")}
              />
            </div>
            {imageGate.input}
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setImageUid(null)}
              disabled={updateImageMutation.isPending}
            >
              {t("action", "cancel")}
            </Button>
            <ReasonTip reason={patchDenied}>
              <Button
                onClick={() =>
                  !patchDenied &&
                  !imageGate.blocked &&
                  imageUid !== null &&
                  updateImageMutation.mutate(imageUid)
                }
                pending={updateImageMutation.isPending}
                disabled={!patchDenied && (!newImage || imageGate.blocked)}
                aria-disabled={patchDenied ? true : undefined}
                className={cn(patchDenied && "cursor-default opacity-40")}
              >
                {imageWarning?.confirmLabel ?? t("action", "update")}
              </Button>
            </ReasonTip>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {asking.dialog}
      {rollback.dialog}
    </>
  );
}
