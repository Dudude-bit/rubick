import { useAutoscalerPageClears } from "@/hooks/useAutoscalerPageClears";
import { changesTab } from "../-changes/changes-tab";
import { Info, Link2, Network } from "lucide-react";
import { useMemo } from "react";

import { EmptyPage } from "../../../-components/NotFound";
import { AlertBanner } from "../-alerts/AlertBanner";
import { StaleRows } from "@/components/ui/stale-rows";
import { KeyValueSection } from "./detail-kv";
import { objectFacets, objectFinding } from "./facets";
import { OwnsPanel } from "./Owns";
import { useLineage } from "./ownership";
import { useOwnershipKeys } from "./ownership-keys";
import { ResourceDetailHeader } from "./ResourceDetailHeader";
import { yamlTab } from "./yaml-tab";
import { eventsTab } from "./events-tab";
import { eventsKindOf, useObjectEvents } from "@/hooks/useObjectEvents";
import { readTarget, servedOf, useServed, type Served } from "./served";
import { Unserved } from "./Unserved";
import { WordTable } from "./WordTable";
import { AccessPanel } from "./AccessPanel";
import { AutoscalerScales } from "./AutoscalerScales";
import { ShareObjectAction } from "@/components/share/ShareAction";
import { accessSegment, listTitleOf, segmentOf } from "@/lib/access-kinds";
import { Section, SectionHeader } from "@/components/ui/section";
import { DetailTabs } from "@/components/object/DetailTabs";
import { ProblemSummary } from "@/components/object/detail-blocks";
import { itemFinding } from "./item-finding";
import { listedKindOf, useListedItems, useListedProblem } from "./problem";
import { FindingsBlock, WithProblem } from "./ProblemTone";
import { statusRole } from "@/lib/status-role";
import { StatusBadge } from "@/components/ui/status-badge";
import { DetailSkeleton } from "@/components/ui/skeleton";
import { Unknown } from "@/components/ui/unknown";
import { viewGlyph, type DetailTab } from "@/components/object/detail-tab";
import { useCopyToClipboard } from "@/hooks/useCopyToClipboard";
import { useAppSearch, useSetSearch } from "@/hooks/useSearchParam";
import { useLiveQuery } from "@/hooks/useLiveQuery";
import { uidIn } from "@/hooks/useReadUid";
import { useT } from "@/i18n/useT";
import { commands } from "@/lib/commands";
import { errorCode } from "@/lib/error-utils";
import { builtInKindOf, resourceListLink } from "@/lib/links";
import { queryKeys } from "@/lib/query-keys";
import { STALE_TIMES } from "@/lib/refresh";
import { isResourceType, ResourceType, toKind } from "@/lib/resource-registry";
import { useClusterStore } from "@/stores/clusterStore";
import { backInTab } from "@/stores/scopeTabStore";

/**
 * An object of any kind the cluster serves and no screen draws: what it says
 * about itself, as YAML. A missing object, a kind the cluster does not serve
 * and a discovery nobody could read are three pages; the catalogue tells
 * them apart, never the failed read alone.
 */
export function GenericObjectPage({
  resource,
  namespace,
  name,
}: {
  resource: string;
  namespace?: string;
  name: string;
}) {
  const t = useT();
  const copy = useCopyToClipboard();
  const isConnected = useClusterStore((state) => state.isConnected);
  const served = useServed(servedOf(resource));
  const read = readTarget(resource, served);
  const target = read ?? servedOf(resource);
  const yaml = useLiveQuery({
    queryKey: queryKeys.servedObjectYaml(
      target.group,
      target.plural,
      namespace,
      name
    ),
    queryFn: () =>
      commands.getServedObjectYaml(
        target.group,
        target.plural,
        name,
        namespace ?? null
      ),
    enabled: isConnected && read !== null,
    refresh: "resourceDetail",
    staleTime: STALE_TIMES.resourceDetail,
  });
  const object = useLiveQuery({
    queryKey: queryKeys.servedObject(
      target.group,
      target.plural,
      namespace,
      name
    ),
    queryFn: () =>
      commands.getServedObject(
        target.group,
        target.plural,
        name,
        namespace ?? null
      ),
    enabled: isConnected && read !== null,
    refresh: "resourceDetail",
    staleTime: STALE_TIMES.resourceDetail,
  });
  const facets = object.data
    ? objectFacets(
        object.data,
        t,
        served.state === "served" ? served.entry.hasStatus : undefined
      )
    : null;
  const finding = object.data ? objectFinding(object.data, t) : null;
  const verdict = finding && `${finding.title}. ${finding.detail}`;
  const contribute = useMemo(
    () => (verdict ? () => ({ verdict }) : undefined),
    [verdict]
  );
  const registryKind = isResourceType(resource) ? toKind(resource) : null;
  const said = (object.data as { kind?: unknown } | undefined)?.kind;
  // Discovery's word, the registry's, or the object's own. The address's
  // segment is only what the header shows until one of them is known.
  const known =
    served.state === "served"
      ? served.entry.kind
      : (registryKind ?? (typeof said === "string" && said ? said : null));
  const kind = known ?? resource;
  const uid = useLineage(read, name, namespace).data?.uid ?? null;
  useOwnershipKeys(read, name, namespace);
  useAutoscalerPageClears(
    kind === ResourceType.HorizontalPodAutoscaler ? object.data : undefined,
    object.dataUpdatedAt,
    name,
    namespace ?? null
  );
  const crd = segmentOf(target);
  const hasObject = !!object.data;
  const subject = useMemo(
    () =>
      hasObject ? { kind, name, namespace: namespace ?? null, crd } : null,
    [hasObject, kind, name, namespace, crd]
  );
  // The page draws its own header, so what the shell counts against the
  // object is carried here too: an HPA's FailedGetScale was on its row only.
  const listedKind = listedKindOf({ kind, crd });
  const listed = useListedProblem(
    listedKind,
    namespace ?? null,
    name,
    !!object.data
  );
  const shellItems = useListedItems(
    listedKind,
    namespace ?? null,
    name,
    !!object.data && !finding
  );
  const subjectFindings = (shellItems ?? [])
    .filter((item) => item.kind === kind && item.name === name)
    .map((item) => itemFinding(item, t));
  const events = useObjectEvents(
    eventsKindOf({ kind, name, crd }),
    name,
    namespace,
    {
      enabled: read !== null && known !== null,
      refresh: "slow",
      uid,
    }
  );
  const activeTab = useAppSearch().tab ?? "overview";
  const setSearch = useSetSearch();

  const stale = yaml.freshness.stale || object.freshness.stale;

  const manifest = yamlTab({
    yaml: yaml.data,
    error: yaml.data === undefined ? yaml.error : null,
    onRetry: () => yaml.refetch(),
    resourceKind: registryKind ?? undefined,
    resourceName: name,
    namespace,
    onCopy: () => yaml.data && copy(yaml.data),
  });
  const overview: DetailTab = {
    id: "overview",
    label: t("nav", "overview"),
    glyph: viewGlyph(Info),
    content: facets ? (
      <div className="flex flex-col gap-[22px]">
        {facets.groups.map((group) =>
          group.table ? (
            <Section key={group.title}>
              <SectionHeader title={group.title} count={group.count} />
              <WordTable
                table={group.table}
                emptyMessage={group.emptyMessage ?? t("empty", "noneLower")}
              />
            </Section>
          ) : (
            <KeyValueSection
              key={group.title}
              title={group.title}
              count={group.count}
              items={group.items}
              emptyMessage={group.emptyMessage ?? t("empty", "noneLower")}
            />
          )
        )}
        {accessSegment(kind) === crd && (
          <Section>
            <AccessPanel
              kind={kind}
              name={name}
              namespace={namespace ?? null}
              heading={(title, count) => (
                <SectionHeader title={title} count={count} />
              )}
            />
          </Section>
        )}
      </div>
    ) : object.isError ? (
      <Unknown
        question={t("empty", "objectUnread")}
        error={object.error}
        onRetry={() => object.refetch()}
      />
    ) : (
      <DetailSkeleton showHeader={false} tabCount={0} />
    ),
  };
  // An autoscaler's peek names what it scales on Connections; its page says the same.
  const connections: DetailTab[] =
    kind === ResourceType.HorizontalPodAutoscaler &&
    target.group === "autoscaling"
      ? [
          {
            id: "connections",
            label: t("columns", "connections"),
            glyph: viewGlyph(Link2),
            content: (
              <AutoscalerScales
                object={object.data}
                namespace={namespace ?? null}
                isLoading={object.isLoading}
              />
            ),
          },
        ]
      : [];
  const tabs: DetailTab[] = [
    overview,
    ...connections,
    ...(uid
      ? [
          {
            id: "owns",
            label: t("owns", "tab"),
            glyph: viewGlyph(Network),
            content: <OwnsPanel uid={uid} namespace={namespace} />,
          },
        ]
      : []),
    eventsTab(events, t, { kind, name }),
    changesTab(
      object.data
        ? {
            kind: kind,
            group: target.group,
            uid: uidIn(object.data),
            name: name,
            namespace: namespace ?? null,
            createdAt: facets?.createdAt ?? null,
          }
        : null,
      t
    ),
    manifest,
  ];

  return (
    <div className="flex h-full flex-col gap-3">
      <ResourceDetailHeader
        kind={kind}
        name={name}
        namespace={namespace}
        listLink={resourceListLink(resource)}
        listLabel={listTitleOf({
          kind,
          group: target.group,
          plural: target.plural,
        })}
        served={target}
        status={
          facets?.status ? (
            <WithProblem problem={listed} role={statusRole(facets.status)}>
              <StatusBadge status={facets.status}>{facets.status}</StatusBadge>
            </WithProblem>
          ) : listed ? (
            <WithProblem problem={listed} role={null} />
          ) : undefined
        }
        createdAt={facets?.createdAt}
        onBack={backInTab}
        dataUpdatedAt={yaml.dataUpdatedAt}
        slowed={yaml.freshness.slowed}
        stale={stale}
        slowRead={yaml.freshness.slowRead || object.freshness.slowRead}
      />
      <AlertBanner
        kind={builtInKindOf({ kind, crd }) ?? ""}
        name={name}
        namespace={namespace ?? null}
        now={
          facets?.status && (
            <StatusBadge status={facets.status}>{facets.status}</StatusBadge>
          )
        }
        readAt={yaml.dataUpdatedAt}
        reading={object.isLoading}
      />
      {stale && (
        <StaleRows
          object
          label={`${kind} ${name}`}
          since={yaml.dataUpdatedAt}
          error={object.freshness.failure ?? yaml.freshness.failure}
        />
      )}
      {object.isError &&
      yaml.isError &&
      // A failed re-read keeps the object it had, as the lists keep rows.
      ((object.data === undefined && yaml.data === undefined) ||
        errorCode(object.error) === "NOT_FOUND") ? (
        <Unread
          error={object.error}
          served={served}
          resource={resource}
          kind={kind}
          name={name}
          onRetry={() => Promise.all([object.refetch(), yaml.refetch()])}
          t={t}
        />
      ) : (
        <>
          {finding ? (
            <ProblemSummary
              tone={finding.tone}
              headline={finding.title}
              detail={finding.detail}
            />
          ) : (
            <FindingsBlock findings={subjectFindings} />
          )}
          <DetailTabs
            tabs={tabs}
            activeTab={activeTab}
            onTabChange={(tab) =>
              setSearch({ tab: tab === "overview" ? undefined : tab })
            }
            subject={`${resource}/${namespace ?? ""}/${name}`}
            actions={
              <ShareObjectAction
                subject={subject}
                resource={object.data}
                contribute={contribute}
              />
            }
          />
        </>
      )}
    </div>
  );
}

function Unread({
  error,
  served,
  resource,
  kind,
  name,
  onRetry,
  t,
}: {
  error: unknown;
  served: Served;
  resource: string;
  kind: string;
  name: string;
  onRetry: () => unknown;
  t: ReturnType<typeof useT>;
}) {
  if (errorCode(error) !== "NOT_FOUND" || served.state === "reading")
    return (
      <Unknown
        question={t("empty", "objectUnread")}
        error={error}
        onRetry={onRetry}
      />
    );
  if (served.state === "absent" || served.state === "unknown")
    return <Unserved served={served} resource={resource} />;
  return (
    <EmptyPage
      title={t("empty", "objectMissing", { kind, name })}
      body={t("empty", "objectMissingBody")}
    />
  );
}
