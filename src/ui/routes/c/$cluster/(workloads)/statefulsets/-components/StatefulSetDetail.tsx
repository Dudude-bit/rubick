import { requiredUid } from "@/hooks/useReadUid";
import { useCallback, useMemo } from "react";
import { DeleteAction } from "../../../-object/DeleteAction";
import { keepPreviousData } from "@tanstack/react-query";
import { useLiveQuery } from "@/hooks/useLiveQuery";
import { useRefusal } from "@/hooks/useRefusals";
import { AlignLeft, BadgeCheck, Info, Layers2 } from "lucide-react";

import { LogViewer } from "../../../-logs/LogViewer";
import { useAsk } from "../../../-object/useAsk";
import { lanePodOf } from "../../../-logs/lanes";
import { Section, SectionHeader } from "@/components/ui/section";
import { RolloutBadge, RolloutSummary } from "../../../-object/RolloutSummary";
import { WorkloadPodsCause } from "../../../-object/CauseLine";
import { yamlTab } from "../../../-object/yaml-tab";
import { eventsTab } from "../../../-object/events-tab";
import { useObjectEvents } from "@/hooks/useObjectEvents";
import { RelatedResources } from "../../-components/RelatedResources";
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
  kindGlyph,
  podsMark,
  viewGlyph,
} from "@/components/object/detail-tab";
import { ContainerRows } from "../../../-object/container-rows";
import { changesTab } from "../../../-changes/changes-tab";
import { deliveryOfKind } from "@/lib/delivery";
import { RestartAction } from "../../../-object/RestartDialog";
import { readinessOf, restartedWords } from "@/lib/restart-plan";
import { guardedOf, useDenied } from "@/lib/access";
import { useDeliveryIntercept } from "../../../-delivery/useDelivery";
import { Composition, ConditionRows } from "@/components/object/detail-blocks";
import { ScaleControl, type ScaleRequest } from "../../../-object/ScaleControl";
import { scaleWarnings } from "@/lib/governance";
import { serviceAccountRow } from "../../-components/identity-rows";
import { WorkloadUsage } from "../../-components/workload-usage";
import { WorkloadFlows } from "../../../-traffic/workload-traffic";
import { ResourceRef } from "@/components/object/ResourceRef";
import { KeyValueSection, type KeyValue } from "../../../-object/detail-kv";
import { recordToKeyValues } from "@/components/object/key-values";
import { useResourceDetail, useResourceMutation } from "@/hooks";
import { useStatefulSetShare } from "./useStatefulSetShare";
import { setReplicaSegments } from "./set-replicas";
import { useStartsClock } from "../../-components/replica-gap";
import { useWorkloadPods } from "../../-components/workload-pods";
import { useChainAnswer } from "@/hooks/useChainAnswer";
import {
  CountBlock,
  FactBlock,
  WorkloadOverview,
} from "../../-components/workload-overview";
import { AlertsAbout } from "../../../-object/AlertsAbout";
import { PinAction } from "../../-components/PinAction";
import { commands } from "@/lib/commands";
import { queryKeys } from "@/lib/query-keys";
import { useOwnedPodsWatch } from "@/hooks/usePodWatch";
import { normalizeTauriError } from "@/lib/error-utils";
import { STALE_TIMES } from "@/lib/refresh";
import { ResourceType, toPlural } from "@/lib/resource-registry";
import type { PodInfo, StatefulSetDetailInfo } from "@/generated/types";
import { controlledBy } from "@/lib/controlled-by";
import {
  readyBesideBadge,
  rolloutSettled,
  startOf,
  watchedWorkload,
  workloadRole,
} from "@/lib/workload-status";
import { useT } from "@/i18n/useT";
import { auditTab } from "../../../-audit/audit-tab";
import { useObjectAudit } from "../../../-audit/useAudit";

export function StatefulSetDetail() {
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
  } = useResourceDetail<StatefulSetDetailInfo>({
    resourceKind: ResourceType.StatefulSet,
    fetchResource: (name, ns) => commands.getStatefulset(name, ns),
    deleteResource: (name, ns, uid) =>
      commands.deleteStatefulset(name, ns, uid),
    defaultTab: "overview",
  });
  const scaleDenied = useDenied(
    name ? guardedOf(ResourceType.StatefulSet, namespace || null, name) : null
  ).patch;

  const chain = useChainAnswer(ResourceType.StatefulSet, name, namespace);
  const connections = chain.read;
  const findings = useGovernanceFindings(connections);
  const podsTrouble = usePodsTrouble(ResourceType.StatefulSet, namespace, name);

  const podsKey = queryKeys.ownedPods(
    ResourceType.StatefulSet,
    namespace,
    name
  );
  // The failure travels rather than becoming an empty list; see the same
  // change on the DaemonSet page.
  const podsQuery = useLiveQuery({
    queryKey: podsKey,
    queryFn: async () => {
      if (!name || !namespace) return [];
      try {
        const all = await commands.listPods({
          namespace,
          labelSelector: null,
          fieldSelector: null,
          limit: null,
          statusFilter: null,
          selector: null,
          nodeName: null,
        });
        // The API does not expose a StatefulSet's match labels, but it does
        // guarantee the pod names: `<set>-0`, `<set>-1`, and so on. The old
        // `app=<name>` guess found nothing whenever the chart labelled
        // its pods differently.
        return all.filter(
          (pod) =>
            pod.name.startsWith(`${name}-`) &&
            /^\d+$/.test(pod.name.slice(name.length + 1))
        );
      } catch (err) {
        throw new Error(normalizeTauriError(err), { cause: err });
      }
    },
    enabled: !!namespace && !!name,
    placeholderData: keepPreviousData,
    staleTime: STALE_TIMES.resourceList,
    refresh: "resourceList",
    select: useCallback(
      (pods: PodInfo[]) => controlledBy(pods, read?.uid),
      [read?.uid]
    ),
  });
  const delivered = watched as StatefulSetDetailInfo | undefined;
  const {
    pods,
    error: podsError,
    isPending: podsPending,
    refetch: refetchPods,
    split: splitPods,
  } = useWorkloadPods(
    ResourceType.StatefulSet,
    namespace,
    name,
    podsQuery,
    podsKey,
    (delivered && delivered.uid === read?.uid ? delivered : read)?.replicas
      .ready
  );
  const startsNow = useStartsClock(splitPods);
  const refused = useRefusal(namespace, read?.uid, splitPods);
  const statefulSet = useMemo(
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
    ResourceType.StatefulSet,
    namespace,
    name,
    [podsKey, chain.key],
    !!statefulSet
  );

  const deliveryQuery = deliveryOfKind(ResourceType.StatefulSet, statefulSet);
  const intercept = useDeliveryIntercept(deliveryQuery);

  const asking = useAsk();

  const restarted = restartedWords(
    statefulSet?.rolloutPlan,
    ResourceType.StatefulSet,
    name ?? "",
    t
  );
  const restartMutation = useResourceMutation(
    async (uid: string | undefined) => {
      if (!name) return;
      await commands.restartStatefulset(
        name,
        namespace || null,
        requiredUid(uid, t)
      );
    },
    {
      toast: {
        successTitle: restarted.title,
        successDescription: restarted.description,
        errorPrefix: t("action", "restartKindFailed", {
          kind: ResourceType.StatefulSet,
        }),
      },
      invalidateQueryKeys:
        namespace && name
          ? [queryKeys.detail(ResourceType.StatefulSet, namespace, name)]
          : [],
      onSuccess: () => {
        if (!name) return;
        asking.ask(
          { kind: "StatefulSet", namespace: namespace || null, name },
          {
            action: "restart",
            replicas: null,
            generationBefore: statefulSet?.generation ?? null,
          }
        );
      },
    }
  );

  const scaleMutation = useResourceMutation(
    async ({ replicas, expectedUid }: ScaleRequest) => {
      if (!name) return;
      await commands.scaleStatefulset(
        name,
        replicas,
        namespace || null,
        requiredUid(expectedUid, t)
      );
    },
    {
      toast: {
        successTitle: t("action", "kindScaled", {
          kind: ResourceType.StatefulSet,
        }),
        successDescription: (_data, { replicas }) =>
          t("action", "kindScaledTo", {
            kind: ResourceType.StatefulSet,
            name: name ?? "",
            n: replicas,
          }),
        errorPrefix: t("action", "failedToScaleKind", {
          kind: ResourceType.StatefulSet,
        }),
      },
      invalidateQueryKeys:
        namespace && name
          ? [queryKeys.detail(ResourceType.StatefulSet, namespace, name)]
          : [],
    }
  );

  const replicas = statefulSet?.replicas;
  const desired = replicas?.desired ?? 0;
  const current = replicas?.current ?? 0;
  const ready = replicas?.ready ?? 0;

  const events = useObjectEvents(ResourceType.StatefulSet, name, namespace, {
    refresh: "slow",
  });

  const audit = useObjectAudit(
    name && namespace ? { kind: "StatefulSet", namespace, name } : null,
    statefulSet ? statefulSet.uid : null,
    !!statefulSet
  );
  const share = useStatefulSetShare(statefulSet, pods, podsError, audit);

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
                kind: "StatefulSet",
                namespace: namespace ?? "",
                name: name ?? "",
              }}
              alerts={
                <AlertsAbout
                  kind={ResourceType.StatefulSet}
                  name={name ?? ""}
                  namespace={namespace ?? null}
                />
              }
              count={
                <CountBlock
                  title={t("columns", "replicas")}
                  governance={connections}
                >
                  {/* Ordinals matter here: a StatefulSet brings replicas up one
                      at a time, so the gap between desired and current is a
                      queue, not a failure. The bar shows both without three
                      separate rows, and the note under it is what explains the
                      gap — which is why the pod management policy is said there
                      rather than as a row in a fact table three blocks away. */}
                  <Composition
                    total={desired}
                    label={t("count", "replicasWanted", { n: desired })}
                    segments={setReplicaSegments(
                      { desired, current, ready },
                      splitPods,
                      startsNow,
                      statefulSet?.rollout,
                      t
                    )}
                    note={
                      statefulSet?.podManagementPolicy === "Parallel"
                        ? t("empty", "startedInParallel")
                        : t("empty", "startedInOrder")
                    }
                  />
                </CountBlock>
              }
              usage={
                <WorkloadUsage
                  kind={ResourceType.StatefulSet}
                  uid={statefulSet?.uid}
                  name={statefulSet?.name || name}
                  namespace={statefulSet?.namespace || namespace}
                  template={statefulSet}
                  pods={pods}
                  podsError={podsError}
                  podsPending={podsPending}
                  onRetryPods={() => void refetchPods()}
                  idle={
                    desired === 0
                      ? t("empty", "kindScaledToZero", {
                          kind: ResourceType.StatefulSet,
                        })
                      : t("empty", "kindNoPodsRunning", {
                          kind: ResourceType.StatefulSet,
                        })
                  }
                  connections={connections.data}
                />
              }
              traffic={<TrafficChain query={connections} />}
              flows={
                <WorkloadFlows
                  kind={ResourceType.StatefulSet}
                  namespace={namespace}
                  name={name}
                />
              }
              declared={
                <FactBlock
                  title={t("columns", "howDeclared")}
                  items={declaration(statefulSet, t)}
                />
              }
            >
              {statefulSet && (
                <RelatedResources
                  ownerReferences={statefulSet.ownerReferences}
                  namespace={statefulSet.namespace}
                  connections={connections.data}
                />
              )}
            </WorkloadOverview>

            <KeyValueSection
              title={t("columns", "labels")}
              count={Object.keys(statefulSet?.labels ?? {}).length}
              items={recordToKeyValues(statefulSet?.labels ?? {})}
              emptyMessage={t("empty", "noLabels")}
            />
            <KeyValueSection
              title={t("columns", "annotations")}
              count={Object.keys(statefulSet?.annotations ?? {}).length}
              items={recordToKeyValues(statefulSet?.annotations ?? {})}
              emptyMessage={t("empty", "noAnnotations")}
            />
          </>
        ),
      },
      connectionsTab(connections, t, deliveryQuery),
      {
        id: "container-template",
        label: t("columns", "template"),
        glyph: viewGlyph(Layers2),
        content: <ContainerRows template={statefulSet} namespace={namespace} />,
      },
      changesTab(
        statefulSet
          ? {
              kind: "StatefulSet",
              uid: statefulSet.uid,
              name: statefulSet.name,
              namespace: statefulSet.namespace,
              labels: statefulSet.labels,
              annotations: statefulSet.annotations,
              createdAt: statefulSet.createdAt,
            }
          : null,
        t
      ),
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
                laneRule="ordinal"
                workload={
                  name ? { owner: name, ownerKind: "StatefulSet" } : null
                }
                idle={
                  statefulSet && desired === 0
                    ? t("empty", "kindScaledToZero", {
                        kind: ResourceType.StatefulSet,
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
        label: t("columns", "conditions"),
        glyph: viewGlyph(BadgeCheck),
        mark: conditionsMark(statefulSet?.conditions, t),
        content: (
          <Section>
            <SectionHeader
              title={t("columns", "conditions")}
              count={statefulSet?.conditions.length}
            />
            <ConditionRows
              conditions={statefulSet?.conditions ?? []}
              subject={{ kind: ResourceType.StatefulSet, name, namespace }}
            />
          </Section>
        ),
      },
      auditTab(audit, t),
      eventsTab(events, t, {
        kind: ResourceType.StatefulSet,
        name: name ?? "",
      }),
      yamlTab({
        yaml,
        onCopy: copyYaml,
        title: t("action", "kindYaml", { kind: "StatefulSet" }),
        resourceKind: ResourceType.StatefulSet,
        resourceName: statefulSet?.name || name || "",
        namespace: statefulSet?.namespace || namespace,
      }),
    ],
    [
      audit,
      events,
      t,
      statefulSet,
      pods,
      splitPods,
      podsError,
      podsPending,
      refetchPods,
      yaml,
      copyYaml,
      namespace,
      name,
      connections,
      deliveryQuery,
      desired,
      current,
      ready,
      startsNow,
    ]
  );

  return (
    <>
      <ChainWatches services={chain.services} reads={[chain.key]} />
      <ResourceDetailLayout
        freshness={freshness}
        resource={statefulSet}
        delivery={deliveryQuery}
        share={share}
        isLoading={isLoading}
        error={error}
        resourceKind={ResourceType.StatefulSet}
        title={statefulSet?.name || name || ""}
        namespace={statefulSet?.namespace || namespace}
        createdAt={statefulSet?.createdAt}
        findings={findings}
        trouble={withPodsTrouble(findings, podsTrouble)}
        statusRole={statefulSet && workloadRole(statefulSet.rollout)}
        unread={unreadOf([
          [t("columns", "events"), events.error],
          [t("columns", "pods"), podsError],
        ])}
        statusBadge={
          statefulSet && <RolloutBadge rollout={statefulSet.rollout} />
        }
        badges={
          statefulSet && (
            <span className="text-caption text-fg-mut">
              {readyBesideBadge(ready, desired, statefulSet.rollout, t)}
            </span>
          )
        }
        headerNote={
          statefulSet && (
            <RolloutSummary
              rollout={statefulSet.rollout}
              subject={{ kind: ResourceType.StatefulSet, name, namespace }}
              place="header"
            />
          )
        }
        summary={
          statefulSet && (
            <>
              <WorkloadPodsCause
                pods={splitPods}
                settled={rolloutSettled(statefulSet.rollout)}
                namespace={namespace ?? ""}
                refused={refused}
                className="mb-1"
              />
              <PodsTroubleLines pods={podsTrouble} />
              <RolloutSummary
                rollout={statefulSet.rollout}
                subject={{ kind: ResourceType.StatefulSet, name, namespace }}
                place="line"
              />
            </>
          )
        }
        onBack={goBack}
        actions={
          <>
            <PinAction kind="StatefulSet" namespace={namespace} name={name} />
            {/* Plain, not intercepted: the Scale dialog carries the delivery
                warning itself, stacked with the autoscaler's. A second dialog
                in front of it would ask the same question twice. */}
            <ScaleControl
              expectedUid={statefulSet?.uid}
              kind={ResourceType.StatefulSet}
              name={name ?? ""}
              namespace={namespace || null}
              current={replicas?.desired}
              ready={!!statefulSet}
              reason={scaleDenied}
              warnings={scaleWarnings(connections, intercept("Scale"), t)}
              reading={connections.isPending}
              mutation={scaleMutation}
            />
            <RestartAction
              expectedUid={statefulSet?.uid}
              kind={ResourceType.StatefulSet}
              name={name ?? ""}
              namespace={namespace || null}
              plan={statefulSet?.rolloutPlan}
              readiness={readinessOf(statefulSet)}
              intercept={intercept("Restart")}
              mutation={restartMutation}
            />
            <DeleteAction
              kind={ResourceType.StatefulSet}
              name={statefulSet?.name || name || ""}
              namespace={statefulSet?.namespace || namespace}
              detail={statefulSet}
              intercept={intercept("Delete")}
              mutation={deleteMutation}
            />
          </>
        }
        tabs={tabs}
        activeTab={activeTab}
        onTabChange={setActiveTab}
      />

      {asking.dialog}
    </>
  );
}

/**
 * How it is declared: the facts a reader needs once, and never while the
 * object is fine.
 */
function declaration(
  statefulSet: StatefulSetDetailInfo | undefined,
  t: ReturnType<typeof useT>
): KeyValue[] {
  return [
    {
      label: t("columns", "governingService"),
      value: statefulSet?.serviceName ? (
        <ResourceRef
          kind={ResourceType.Service}
          name={statefulSet.serviceName}
          namespace={statefulSet.namespace}
          showKind={false}
        />
      ) : (
        // Without a headless service the stable network identity a
        // StatefulSet exists for does not resolve.
        t("empty", "noGoverningService")
      ),
      tone: statefulSet?.serviceName ? undefined : "warn",
    },
    {
      label: t("columns", "updateStrategy"),
      value: statefulSet?.updateStrategy || "RollingUpdate",
    },
    serviceAccountRow(
      statefulSet?.serviceAccountName,
      statefulSet?.namespace,
      t
    ),
  ];
}
