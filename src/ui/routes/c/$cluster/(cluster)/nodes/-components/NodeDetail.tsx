import { changesTab } from "../../../-changes/changes-tab";
import { useCallback, useMemo, useState } from "react";
import { MetricsAbsenceContext, absenceOf } from "@/lib/metrics-absence";
import { nodeReadyWord, silentNodes } from "@/lib/node-reporting";
import { useNavigate } from "@tanstack/react-router";
import {
  AlertTriangle,
  BadgeCheck,
  Bug,
  Info,
  Shield,
  ShieldOff,
  Tag,
} from "lucide-react";

import { Section, SectionHeader } from "@/components/ui/section";
import { StatusBadge } from "@/components/ui/status-badge";
import { CopyableAddress } from "@/components/ui/copyable-value";
import { MetricsStatusBanner } from "../../../-metrics";
import { DebugNodeDialog } from "../../../-debug";
import { yamlTab } from "../../../-object/yaml-tab";
import { eventsTab } from "../../../-object/events-tab";
import { useObjectEvents } from "@/hooks/useObjectEvents";
import { connectionsTab } from "../../../-object/connections-tab";
import { ResourceDetailLayout } from "../../../-object/ResourceDetailLayout";
import { conditionsMark, viewGlyph } from "@/components/object/detail-tab";
import {
  ConditionRows,
  ReasonedAction,
  UsageRow,
} from "@/components/object/detail-blocks";
import { UsageBlock } from "../../../-usage/usage-block";
import { NodeResources } from "./NodeResources";
import { PodListCard } from "../../../-object/PodListCard";
import { countMark, kindGlyph, podsMark } from "@/components/object/detail-tab";
import { useLiveQuery } from "@/hooks/useLiveQuery";
import { useNodeActions } from "./useNodeActions";
import { useNodeDebugDenied, useNodeDebugNamespace } from "@/lib/access";
import { errorToShow } from "@/lib/error-utils";
import { formatWhen } from "@/lib/utils";
import { STALE_TIMES } from "@/lib/refresh";
import { KeyValueSection, type KeyValue } from "../../../-object/detail-kv";
import { recordToKeyValues } from "@/components/object/key-values";
import { SpotMark } from "../../../-object/spot-mark";
import { nodePlacement, statesPlacement } from "@/lib/node-pool";
import type {
  ShareContribution,
  ShareFrame,
} from "@/components/share/contribution";
import type { PlacedSection } from "@/lib/report-parts";
import {
  nodeAddressesFacts,
  nodeStatsOf,
  nodeStatusOf,
  podsOnNodeSection,
  taintsSection,
} from "@/lib/share/node-share";
import { useResourceDetail } from "@/hooks";
import {
  useConnectionsKey,
  useObjectConnections,
} from "@/hooks/useConnections";
import { useOwnedPodsWatch } from "@/hooks/usePodWatch";
import { queryKeys } from "@/lib/query-keys";
import { useMetrics } from "@/hooks/useMetrics";
import { commands } from "@/lib/commands";
import { parseCPU, parseMemory } from "@/lib/k8s-quantity";
import { mergeNodesWithMetrics } from "@/lib/metrics";
import { ResourceType } from "@/lib/resource-registry";
import { objectLink } from "@/lib/links";
import type {
  NodeInfo,
  DebugResult,
  PodInfo,
  TaintInfo,
} from "@/generated/types";
import { hasTerminated } from "@/lib/pod-status";
import { useT } from "@/i18n/useT";
import { None } from "@/components/ui/none";

/** A taint is the usual answer to "why is nothing scheduling here". */
function taintKeyValues(taints: TaintInfo[]): KeyValue[] {
  return taints.map((taint) => ({
    label: taint.key,
    value: `${taint.value ? `${taint.value} · ` : ""}${taint.effect}`,
    mono: true,
    tone: taint.effect === "PreferNoSchedule" ? undefined : ("warn" as const),
  }));
}

const holdsPlace = (pod: PodInfo) => !hasTerminated(pod);

/** The pods holding a place here, then apart the finished ones a Job left. */
function NodePods({
  pods,
  error,
  onRetry,
}: {
  pods: PodInfo[] | undefined;
  error: Error | null;
  onRetry: () => void;
}) {
  const t = useT();
  const finished = (pods ?? []).filter(hasTerminated);
  return (
    <>
      <PodListCard
        pods={(pods ?? []).filter(holdsPlace)}
        error={error}
        onRetry={onRetry}
        emptyMessage={t("empty", "noPodsOnNode")}
      />
      {finished.length > 0 && (
        <Section className="mt-4">
          <SectionHeader
            title={t("cluster", "finishedOnNode")}
            count={finished.length}
            description={t("cluster", "finishedOnNodeNote")}
          />
          <PodListCard pods={finished} />
        </Section>
      )}
    </>
  );
}

export function NodeDetail() {
  const t = useT();
  const navigate = useNavigate();
  const [debugUid, setDebugUid] = useState<string | null>(null);

  const {
    name,
    resource: node,
    isLoading,
    error,
    yaml: nodeYaml,
    copyYaml,
    activeTab,
    setActiveTab,
    goBack,
    freshness,
  } = useResourceDetail<NodeInfo>({
    resourceKind: ResourceType.Node,
    isClusterScoped: true,
    fetchResource: (name) => commands.getNode(name),
    defaultTab: "overview",
  });

  if (debugUid !== null && debugUid !== node?.uid) setDebugUid(null);

  // A Node is cluster-scoped, so its neighbourhood is read with no namespace
  // at all — the same query the drain dialog opens, and the same answer.
  const connections = useObjectConnections(ResourceType.Node, name, null);
  const connectionsKey = useConnectionsKey(ResourceType.Node, name, null);

  const { nodeMetrics, nodeStatus, nodeSampledAt, nodeMetricsQuery } =
    useMetrics({
      includePods: false,
      enabled: !!node,
    });
  const nodeWithMetrics = useMemo(() => {
    if (!node) return null;
    return mergeNodesWithMetrics([node], nodeMetrics)[0] ?? null;
  }, [node, nodeMetrics]);

  // The scheduler's promise on this machine, summed in Rust over the pods
  // here; unknown the moment one namespace refuses to list them.
  const budget = useLiveQuery({
    queryKey: queryKeys.nodeBudget(name),
    queryFn: () => commands.nodeResourceBudget(name ?? ""),
    enabled: !!node && !!name,
    staleTime: STALE_TIMES.resourceDetail,
    refresh: "resourceDetail",
  });
  // The pods holding a place here, as `kubectl describe node` counts them:
  // not the Succeeded and Failed ones a finished Job leaves behind. `null`
  // where a namespace refused its pods.
  const podCount = budget.data ? budget.data.pods : undefined;

  // The real pod rows, filtered by `spec.nodeName` on the server. Asked for
  // only while the tab is open: a node can carry a hundred of them.
  const podsKey = queryKeys.nodePods(name);
  const podsOnThisNode = useLiveQuery({
    queryKey: podsKey,
    queryFn: () =>
      commands.listPods({
        namespace: null,
        labelSelector: null,
        fieldSelector: null,
        limit: null,
        statusFilter: null,
        selector: null,
        nodeName: name ?? null,
      }),
    enabled: !!node && !!name && activeTab === "pods",
    staleTime: STALE_TIMES.resourceList,
    refresh: "resourceList",
  });
  // The pods here, live, for the two tabs that draw each one's state. The
  // neighbourhood is a read across the cluster, so it is asked again only
  // while its tab is the one open.
  const followed =
    activeTab === "pods"
      ? [podsKey]
      : activeTab === "connections"
        ? [connectionsKey]
        : [];
  useOwnedPodsWatch(
    ResourceType.Node,
    null,
    name,
    followed,
    !!node && followed.length > 0
  );

  const actions = useNodeActions(name || null);
  const debugDenied = useNodeDebugDenied(useNodeDebugNamespace());

  const events = useObjectEvents(ResourceType.Node, name, null, {
    refresh: "slow",
  });

  const share = useCallback(
    (frame: ShareFrame): ShareContribution => {
      if (!node) return {};
      const sections: PlacedSection[] = [
        podsOnNodeSection(
          podsOnThisNode.data,
          podsOnThisNode.error ? errorToShow(podsOnThisNode.error) : null,
          silentNodes([node]).get(node.name) ?? null,
          frame.capturedAt,
          t,
          activeTab === "pods" ? null : podsOnThisNode.dataUpdatedAt
        ),
      ];
      const taints = taintsSection(node.taints, t);
      if (taints) sections.push(taints);
      const addresses = nodeAddressesFacts(node, t);
      if (addresses) sections.push(addresses);
      return {
        status: nodeStatusOf(node),
        stats: nodeStatsOf(
          node,
          nodeWithMetrics
            ? {
                cpuMillicores: nodeWithMetrics.cpuMillicores ?? null,
                memoryBytes: nodeWithMetrics.memoryBytes ?? null,
              }
            : null,
          podCount ?? undefined,
          t
        ),
        sections,
      };
    },
    [
      node,
      podsOnThisNode.data,
      podsOnThisNode.error,
      podsOnThisNode.dataUpdatedAt,
      activeTab,
      nodeWithMetrics,
      podCount,
      t,
    ]
  );

  const handleDebugStart = (result: DebugResult) => {
    navigate(
      objectLink({
        kind: ResourceType.Pod,
        name: result.podName,
        namespace: result.namespace,
      })!
    );
  };

  const address = (type: string) =>
    node?.status.addresses.find((a) => a.type === type)?.address;

  const podCapacity = Number(node?.allocatable.pods ?? node?.capacity.pods);

  const facts: KeyValue[] = [
    {
      label: t("columns", "internalIp"),
      value: (
        <CopyableAddress
          value={address("InternalIP")}
          label={t("columns", "internalIp")}
        />
      ),
    },
    {
      label: t("columns", "externalIp"),
      value: (
        <CopyableAddress
          value={address("ExternalIP")}
          label={t("columns", "externalIp")}
        />
      ),
    },
    {
      label: t("columns", "hostname"),
      value: address("Hostname") ?? <None />,
      mono: true,
    },
    { label: "Kubernetes", value: node?.version, mono: true },
    {
      label: t("columns", "containerRuntime"),
      value: node?.containerRuntime,
      mono: true,
    },
    { label: t("columns", "os"), value: node?.os },
    { label: t("columns", "architecture"), value: node?.arch },
    {
      label: t("columns", "created"),
      value: node?.createdAt ? formatWhen(node.createdAt) : undefined,
    },
  ];

  // What a managed cluster already states about the machine under this node.
  // Every row is dropped rather than stubbed when the cluster is silent, so a
  // k3d node keeps the page it had before any of this existed.
  const placement = node ? nodePlacement(node) : null;
  const machine: KeyValue[] = placement
    ? [
        ...(placement.pool
          ? [{ label: t("columns", "pool"), value: placement.pool, mono: true }]
          : []),
        ...(placement.machine
          ? [
              {
                label: t("columns", "instanceType"),
                value: placement.machine,
                mono: true,
              },
            ]
          : []),
        ...(placement.zone
          ? [{ label: t("columns", "zone"), value: placement.zone, mono: true }]
          : []),
        ...(placement.region
          ? [
              {
                label: t("settings", "region"),
                value: placement.region,
                mono: true,
              },
            ]
          : []),
        ...(placement.spot
          ? [
              {
                label: t("columns", "spotNode"),
                value: t("cluster", "spotNodeWarning"),
              },
            ]
          : []),
        // Named from the providerID's scheme and from nothing else. A pool
        // label can be typed by anyone; this is the cloud signing its work.
        ...(placement.cloud
          ? [{ label: t("columns", "cloud"), value: placement.cloud }]
          : []),
        ...(placement.providerId
          ? [
              {
                label: t("columns", "providerId"),
                value: placement.providerId,
                mono: true,
              },
            ]
          : []),
      ]
    : [];

  const tabs = [
    {
      id: "overview",
      label: t("nav", "overview"),
      glyph: viewGlyph(Info),
      content: (
        <MetricsAbsenceContext.Provider value={absenceOf(nodeStatus)}>
          {nodeStatus?.status !== "available" && (
            <MetricsStatusBanner status={nodeStatus} />
          )}

          <UsageBlock
            title={t("columns", "headroom")}
            kind={ResourceType.Node}
            uid={node?.uid}
            cpu={nodeWithMetrics?.cpuMillicores}
            memory={nodeWithMetrics?.memoryBytes}
            cpuLimit={node?.capacity.cpu ? parseCPU(node.capacity.cpu) : null}
            memoryLimit={
              node?.capacity.memory ? parseMemory(node.capacity.memory) : null
            }
            limitNoun="capacityWord"
            sampledAt={nodeSampledAt}
            status={nodeStatus}
            reading={{
              pending: nodeMetricsQuery.isPending,
              error: nodeMetricsQuery.data ? null : nodeMetricsQuery.error,
              retry: nodeMetricsQuery.refetch,
            }}
            history={node?.name ? { kind: "node", node: node.name } : undefined}
          >
            {/* A tally of scheduled pods, not a reading from metrics-server:
             *  it comes from the pod list, it moves in steps of one, and a line
             *  through it would imply a resolution it does not have. */}
            <UsageRow
              label="Pods"
              used={podCount}
              total={Number.isFinite(podCapacity) ? podCapacity : null}
              type="count"
            />
          </UsageBlock>

          <NodeResources
            budget={budget.data}
            error={budget.error ? errorToShow(budget.error) : null}
            onRetry={() => void budget.refetch()}
            usage={
              nodeWithMetrics
                ? {
                    cpuMillicores: nodeWithMetrics.cpuMillicores ?? null,
                    memoryBytes: nodeWithMetrics.memoryBytes ?? null,
                  }
                : null
            }
          />

          <div className="grid gap-x-8 gap-y-[22px] md:grid-cols-2">
            <KeyValueSection title={t("columns", "host")} items={facts} />
            {placement && statesPlacement(placement) && (
              <KeyValueSection
                title={t("columns", "placement")}
                count={t("empty", "placementNote")}
                items={machine}
              />
            )}
          </div>
          {node && node.taints.length > 0 && (
            <KeyValueSection
              title={t("columns", "taints")}
              count={node.taints.length}
              items={taintKeyValues(node.taints)}
            />
          )}
        </MetricsAbsenceContext.Provider>
      ),
    },
    {
      id: "pods",
      label: t("columns", "pods"),
      glyph: kindGlyph(ResourceType.Pod),
      // The pod list is fetched only while this tab is open, so before then
      // its `data` is undefined — `?? []` would badge a confident "0" on a
      // node full of pods. Fall back to the budget's count, the same pods,
      // and show nothing rather than a false zero when neither has looked.
      mark: podsOnThisNode.data
        ? podsMark(podsOnThisNode.data.filter(holdsPlace), t)
        : podCount != null
          ? countMark(podCount)
          : undefined,
      content: (
        <NodePods
          pods={podsOnThisNode.data}
          error={podsOnThisNode.error}
          onRetry={() => void podsOnThisNode.refetch()}
        />
      ),
    },
    {
      id: "conditions",
      label: t("columns", "conditions"),
      glyph: viewGlyph(BadgeCheck),
      mark: conditionsMark(node?.status.conditions, t),
      content: (
        <Section>
          <SectionHeader
            title={t("columns", "conditions")}
            count={node?.status.conditions.length}
          />
          <ConditionRows
            conditions={node?.status.conditions ?? []}
            subject={{ kind: ResourceType.Node, name }}
          />
        </Section>
      ),
    },
    {
      id: "labels",
      label: t("columns", "labels"),
      glyph: viewGlyph(Tag),
      content: (
        <KeyValueSection
          title={t("columns", "labels")}
          count={Object.keys(node?.labels ?? {}).length}
          items={recordToKeyValues(node?.labels ?? {})}
          // A whole tab, not a row beside Annotations — and every node kubelet
          // registers carries `kubernetes.io/*`, so an empty one is the read
          // failing rather than a node with nothing to say about itself.
          emptyMessage={t("empty", "noLabelsOnNode")}
        />
      ),
    },
    connectionsTab(connections, t),
    eventsTab(events, t, { kind: ResourceType.Node, name: name ?? "" }),
    changesTab(
      node
        ? {
            kind: "Node",
            name: node.name,
            namespace: null,
            createdAt: node.createdAt,
          }
        : null,
      t
    ),
    yamlTab({
      title: t("action", "kindYaml", { kind: "Node" }),
      yaml: nodeYaml,
      resourceKind: ResourceType.Node,
      resourceName: name || "",
      namespace: undefined,
      onCopy: copyYaml,
    }),
  ];

  return (
    <>
      <ResourceDetailLayout
        freshness={freshness}
        resource={node}
        share={share}
        isLoading={isLoading}
        error={error}
        resourceKind={ResourceType.Node}
        title={node?.name || ""}
        createdAt={node?.createdAt}
        statusBadge={node && <StatusBadge status={nodeReadyWord(node)} />}
        badges={[
          ...(node?.roles.map((role) => (
            <span key={role} className="text-caption text-fg-fnt">
              {role}
            </span>
          )) ?? []),
          ...(placement?.spot ? [<SpotMark key="spot" says="spot" />] : []),
        ]}
        onBack={goBack}
        tabs={tabs}
        activeTab={activeTab}
        onTabChange={setActiveTab}
        actions={
          <>
            {node?.unschedulable ? (
              <ReasonedAction
                label={t("action", "uncordon")}
                icon={Shield}
                onClick={() => node && actions.uncordon(node.name)}
                disabled={!node}
                busy={actions.pending(name ?? "")}
                reason={actions.denied(name ?? "")}
              />
            ) : (
              <ReasonedAction
                label={t("action", "cordon")}
                icon={ShieldOff}
                onClick={() => node && actions.cordon(node.name)}
                disabled={!node}
                busy={actions.pending(name ?? "")}
                reason={actions.denied(name ?? "")}
              />
            )}
            <ReasonedAction
              label={
                actions.draining(name ?? "")
                  ? t("action", "drainRunning")
                  : t("action", "drain")
              }
              icon={AlertTriangle}
              onClick={() => node && actions.drain(node.name)}
              disabled={!node}
              reason={actions.denied(name ?? "")}
            />
            <ReasonedAction
              label={t("action", "debugNode")}
              icon={Bug}
              onClick={() => node && setDebugUid(node.uid)}
              disabled={!node}
              reason={debugDenied}
            />
          </>
        }
      />
      {actions.dialogs}

      {/* Outside the frame: Debug is on the strip's row and so on every tab,
          and a dialog inside the open tab's panel would go with the tab. */}
      {node && (
        <DebugNodeDialog
          key={node.uid}
          open={debugUid !== null}
          onOpenChange={(open) => setDebugUid(open ? node.uid : null)}
          expectedUid={node.uid}
          nodeName={node.name}
          onDebugStart={handleDebugStart}
        />
      )}
    </>
  );
}
