import { requiredUid } from "@/hooks/useReadUid";
import { displayWithheld, WITHHELD_MARKER } from "@/lib/withheld";
import { changesTab } from "../../-changes/changes-tab";
import { useCallback, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useLiveQuery } from "@/hooks/useLiveQuery";
import { Activity, Info, Link2, ListTree, Tag } from "lucide-react";

import type { ShareContribution } from "@/components/share/contribution";
import {
  customResourceFactsSection,
  ownersSection,
  statusSummarySection,
} from "@/lib/share/custom-resource-share";
import { Unknown } from "@/components/ui/unknown";
import { Section, SectionHeader } from "@/components/ui/section";
import { StatusBadge } from "@/components/ui/status-badge";
import { useToast } from "@/components/ui/use-toast";
import { yamlTab } from "../yaml-tab";
import { eventsTab } from "../events-tab";
import { eventsKindOf, useObjectEvents } from "@/hooks/useObjectEvents";
import { DeleteAction } from "../DeleteAction";
import { ResourceDetailLayout } from "../ResourceDetailLayout";
import { isResourceNotFoundError } from "@/hooks/useResourceDetail";
import { stateOf } from "../facets";
import { listedKindOf } from "../problem";
import { PodsTroubleLines } from "../PodsTrouble";
import { usePodsTrouble, withPodsTrouble } from "../pods-trouble";
import { servedOf } from "../served";
import { noteDenied } from "@/lib/access";
import { viewGlyph, type DetailTab } from "@/components/object/detail-tab";
import { ResourceRef } from "@/components/object/ResourceRef";
import { OwnerRef } from "../../-peek/OwnerRef";
import { RelatedPanel } from "../RelatedPanel";
import { relatedMark, useRelatedObjects } from "../useRelatedObjects";
import { BreakableKey, KeyValueSection, type KeyValue } from "../detail-kv";
import { recordToKeyValues } from "@/components/object/key-values";
import { useCopyToClipboard } from "@/hooks/useCopyToClipboard";
import { commands } from "@/lib/commands";
import { queryKeys } from "@/lib/query-keys";
import { deliveryOf } from "@/lib/delivery";
import { useDeliveryIntercept } from "../../-delivery/useDelivery";
import { STALE_TIMES } from "@/lib/refresh";
import { ResourceType } from "@/lib/resource-registry";
import { objectLink } from "@/lib/links";
import { useAppSearch, useSetSearch } from "@/hooks/useSearchParam";
import { useClusterStore } from "@/stores/clusterStore";
import { backInTab } from "@/stores/scopeTabStore";
import { useT } from "@/i18n/useT";
import { toastWriteError } from "@/lib/toast-error";
import { None } from "@/components/ui/none";
import { useRereadWith } from "@/hooks/useRereadWith";

/**
 * A custom resource is whatever its author decided it is, so nothing on this
 * page may assume a shape. Every value is rendered from its JSON type alone:
 * leaves become one wrapping row, containers announce their size and nest
 * one hairline deeper. Indentation stops growing after six levels — a deeply
 * nested operator spec would otherwise push its own values off the right
 * edge, and a horizontal scrollbar hides exactly the end of the string the
 * reader came for.
 */
const MAX_INDENT_LEVEL = 6;

function isContainer(value: unknown): boolean {
  return (
    (Array.isArray(value) && value.length > 0) ||
    (typeof value === "object" &&
      value !== null &&
      !Array.isArray(value) &&
      Object.keys(value as object).length > 0)
  );
}

function JsonLeaf({ value }: { value: unknown }) {
  const t = useT();
  if (value === WITHHELD_MARKER)
    return <span className="text-fg-fnt">{t("share", "textHidden")}</span>;
  if (value === null || value === undefined) {
    return <span className="text-fg-fnt">null</span>;
  }
  if (Array.isArray(value)) {
    return <span className="text-fg-fnt">{t("action", "emptyList")}</span>;
  }
  if (typeof value === "object") {
    return <span className="text-fg-fnt">{t("action", "emptyObject")}</span>;
  }
  return (
    <span className="wrap-break-word font-mono text-fg">{String(value)}</span>
  );
}

function JsonEntries({ data, depth }: { data: unknown; depth: number }) {
  const entries: [string, unknown][] = Array.isArray(data)
    ? data.map((item, index) => [`${index}`, item])
    : Object.entries(data as Record<string, unknown>);

  return (
    <div className={depth > 0 ? "border-l border-hair pl-2.5" : undefined}>
      {entries.map(([key, value]) => (
        <JsonRow key={key} label={key} value={value} depth={depth} />
      ))}
    </div>
  );
}

function JsonRow({
  label: rawLabel,
  value,
  depth,
}: {
  label: string;
  value: unknown;
  depth: number;
}) {
  const t = useT();
  const label = displayWithheld(rawLabel, t);
  if (!isContainer(value)) {
    return (
      <div className="grid grid-cols-[minmax(0,160px)_minmax(0,1fr)] items-baseline gap-3 border-b border-hair py-1 last:border-b-0">
        <span
          className="min-w-0 overflow-hidden text-ellipsis text-caption text-fg-fnt"
          title={label}
        >
          <BreakableKey text={label} />
        </span>
        <span className="min-w-0 text-xs">
          <JsonLeaf value={value} />
        </span>
      </div>
    );
  }

  const size = Array.isArray(value)
    ? t("count", "items", { n: value.length })
    : t("count", "fields", { n: Object.keys(value as object).length });

  return (
    <div className="border-b border-hair py-1 last:border-b-0">
      <div className="flex items-baseline gap-2">
        <span
          className="min-w-0 overflow-hidden text-ellipsis text-caption font-medium text-fg-mid"
          title={label}
        >
          <BreakableKey text={label} />
        </span>
        <span className="text-caption text-fg-fnt">{size}</span>
      </div>
      <div className="mt-0.5">
        <JsonEntries
          data={value}
          depth={Math.min(depth + 1, MAX_INDENT_LEVEL)}
        />
      </div>
    </div>
  );
}

/** The root of a spec or status block. */
function JsonTree({ data }: { data: unknown }) {
  if (!isContainer(data)) {
    return (
      <p className="py-1 text-xs">
        <JsonLeaf value={data} />
      </p>
    );
  }
  return <JsonEntries data={data} depth={0} />;
}

export function CustomResourceDetail({
  crdName,
  namespace,
  name,
}: {
  crdName: string;
  namespace?: string;
  name: string;
}) {
  const t = useT();
  const { isConnected } = useClusterStore();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const copyToClipboard = useCopyToClipboard();
  // A link may name the tab it was copied from, and the peek's "open full
  // page" carries the one the reader was on. Every other detail page reads
  // it through `useResourceDetail`; this one held its own state and landed
  // on Overview whatever the address said.
  const search = useAppSearch();
  const setSearch = useSetSearch();
  const [activeTab, setActiveTab] = useState(() => search.tab ?? "overview");
  const changeTab = (tab: string) => {
    setActiveTab(tab);
    setSearch({ tab: tab === "overview" ? undefined : tab }, { replace: true });
  };

  const goBack = backInTab;

  const {
    data: crdInfo,
    error: crdError,
    refetch: refetchCrd,
  } = useQuery({
    queryKey: queryKeys.crd(crdName),
    queryFn: () => commands.getCrd(crdName),
    enabled: isConnected && !!crdName,
  });

  const {
    data: resource,
    isLoading,
    error: readError,
    refetch,
    freshness,
  } = useLiveQuery({
    queryKey: queryKeys.customResource(crdName, namespace, name),
    queryFn: () => commands.getCustomResource(crdName, name, namespace || null),
    enabled: isConnected && !!crdName && !!name,
    staleTime: STALE_TIMES.resourceDetail,
    refresh: "resourceDetail",
    // No watch follows a custom resource by name.
    rereadsGone: true,
  });

  useRereadWith(
    queryKeys.customResource(crdName, namespace, name),
    queryKeys.customResourceYaml(crdName, namespace, name)
  );
  const {
    data: yaml,
    error: yamlError,
    refetch: refetchYaml,
  } = useQuery({
    queryKey: queryKeys.customResourceYaml(crdName, namespace, name),
    queryFn: () =>
      commands.getCustomResourceYaml(crdName, name, namespace || null),
    enabled: isConnected && !!crdName && !!name,
    staleTime: STALE_TIMES.resourceDetail,
  });

  const error =
    resource && !isResourceNotFoundError(readError) ? null : readError;

  const eventsOf = eventsKindOf({
    kind: crdInfo?.kind ?? "",
    name: name ?? "",
    crd: crdName,
  });
  const events = useObjectEvents(eventsOf, name, namespace, {
    enabled: !!crdInfo?.kind,
    refresh: "slow",
    uid: resource?.uid || null,
  });

  const served = servedOf(crdName);
  const guarded = {
    group: served.group,
    resource: served.plural,
    namespace: namespace || null,
    name,
  };
  const deleteMutation = useMutation({
    mutationFn: (uid: string | undefined) =>
      commands.deleteCustomResource(
        crdName,
        name,
        namespace || null,
        requiredUid(uid, t)
      ),
    onSuccess: () => {
      toast({
        title: t("action", "kindDeletionRequested", {
          kind: crdInfo?.kind || t("action", "resourceNoun"),
        }),
        description: name ?? "",
      });
      queryClient.invalidateQueries({
        queryKey: queryKeys.customResourceLists(crdName),
      });
      goBack();
    },
    onError: (error: Error) => {
      noteDenied("delete", guarded, error);
      toastWriteError(
        t("action", "deleteKindFailed", {
          kind: crdInfo?.kind || t("action", "resourceNoun"),
        }),
        error,
        [
          t("action", "delete"),
          crdName,
          namespace ? `${namespace}/${name}` : name,
        ].join(" · ")
      );
    },
  });

  const status = stateOf(resource?.status) ?? null;
  const podsOwner = crdInfo
    ? listedKindOf({ kind: crdInfo.kind, crd: crdName })
    : null;
  const podsTrouble = usePodsTrouble(
    podsOwner ?? "",
    namespace,
    podsOwner ? name : undefined
  );
  const owners = resource?.ownerReferences ?? [];
  const finalizers = resource?.finalizers ?? [];

  const facts: KeyValue[] = [
    {
      label: t("columns", "apiVersion"),
      value: resource?.apiVersion ?? <None />,
      mono: true,
    },
    {
      label: t("columns", "kind"),
      value: resource?.kind ?? <None />,
      mono: true,
    },
    {
      label: t("columns", "uid"),
      value: resource?.uid ?? <None />,
      mono: true,
    },
    ...(resource?.resourceVersion
      ? [
          {
            label: t("columns", "resourceVersion"),
            value: resource.resourceVersion,
            mono: true,
          },
        ]
      : []),
    {
      // The CRD is what says this object's shape, and it has a page of its
      // own. The label already says what it is, so the reference does not.
      label: t("columns", "definition"),
      value: (
        <ResourceRef
          kind={ResourceType.CustomResourceDefinition}
          name={crdName}
          showKind={false}
        />
      ),
    },
  ];

  const ownerItems: KeyValue[] = owners.map((owner) => ({
    label: owner.controller
      ? `${owner.kind} · ${t("empty", "controllerLower")}`
      : owner.kind,
    // An owner is often another custom resource, and may share a built-in
    // kind's name: it opens by its group, or not at all.
    value: <OwnerRef owner={owner} namespace={resource?.namespace ?? null} />,
  }));

  const deliveryQuery = crdInfo
    ? deliveryOf(crdInfo.group, crdInfo.kind, resource)
    : null;

  // The group is the CRD's, never the object's `apiVersion`: a CRD may serve
  // several versions and the group is the half that identifies the API.
  const related = useRelatedObjects(
    crdInfo && name
      ? {
          group: crdInfo.group,
          kind: crdInfo.kind,
          namespace: namespace ?? null,
          name,
        }
      : null,
    resource
  );

  const tabs: DetailTab[] = [
    {
      id: "overview",
      label: t("nav", "overview"),
      glyph: viewGlyph(Info),
      content: (
        <>
          <PodsTroubleLines pods={podsTrouble} className="mb-4" />
          <KeyValueSection
            title={t("columns", "object")}
            items={facts}
            className="max-w-lg"
          />
        </>
      ),
    },
    {
      id: "spec",
      label: t("columns", "spec"),
      glyph: viewGlyph(ListTree),
      content: (
        <Section>
          <SectionHeader title={t("columns", "spec")} />
          {/* The guard is on the object, not on `spec` — this is "the read
              has not landed", which on a CRD the reader has never seen
              before is indistinguishable from "this kind has no spec". */}
          {resource ? (
            <JsonTree data={resource.spec} />
          ) : (
            <p className="text-xs text-fg-fnt">
              {t("empty", "customResourceNotRead")}
            </p>
          )}
        </Section>
      ),
    },
    ...(resource?.status != null
      ? [
          {
            id: "status",
            label: t("columns", "status"),
            glyph: viewGlyph(Activity),
            content: (
              <Section>
                <SectionHeader
                  title={t("columns", "status")}
                  count={status ?? undefined}
                />
                <JsonTree data={resource.status} />
              </Section>
            ),
          },
        ]
      : []),
    {
      id: "metadata",
      label: t("nav", "metadata"),
      glyph: viewGlyph(Tag),
      content: (
        <>
          <KeyValueSection
            title={t("columns", "ownedBy")}
            count={owners.length || undefined}
            items={ownerItems}
            emptyMessage={t("empty", "noOwner")}
          />
          <KeyValueSection
            title={t("columns", "finalizers")}
            count={finalizers.length || undefined}
            items={finalizers.map((finalizer) => ({
              label: finalizer,
              value: t("action", "blocksDeletion"),
              mono: false,
            }))}
            emptyMessage={t("empty", "noFinalizers")}
          />
          <KeyValueSection
            title={t("columns", "labels")}
            count={Object.keys(resource?.labels ?? {}).length}
            items={recordToKeyValues(resource?.labels ?? {})}
            emptyMessage={t("empty", "noLabels")}
          />
          <KeyValueSection
            title={t("columns", "annotations")}
            count={Object.keys(resource?.annotations ?? {}).length}
            items={recordToKeyValues(resource?.annotations ?? {})}
            emptyMessage={t("empty", "noAnnotations")}
          />
        </>
      ),
    },
    {
      id: "connections",
      label: t("columns", "connections"),
      // A view rather than a kind, the same as every other Connections tab:
      // it opens onto whatever kinds this object happens to name.
      glyph: viewGlyph(Link2),
      mark: relatedMark(related, crdInfo?.kind ?? "these", t),
      content: <RelatedPanel query={related} kind={crdInfo?.kind ?? "these"} />,
    },
    crdError && !crdInfo
      ? {
          ...eventsTab(events, t, { kind: "", name }),
          mark: {
            shows: "unchecked" as const,
            says: t("empty", "eventsNeedDefinition"),
          },
          content: (
            <Section>
              <SectionHeader title={t("columns", "events")} />
              <Unknown
                question={t("empty", "eventsNeedDefinition")}
                error={crdError}
                onRetry={() => refetchCrd()}
              />
            </Section>
          ),
        }
      : eventsTab(events, t, { kind: crdInfo?.kind ?? "", name }),
    changesTab(
      resource && crdInfo
        ? {
            kind: crdInfo.kind,
            group: crdInfo.group,
            uid: resource.uid,
            name: name,
            namespace: namespace || null,
            createdAt: resource.createdAt ?? null,
          }
        : null,
      t
    ),
    yamlTab({
      title: t("action", "kindYaml", { kind: resource?.kind || "Resource" }),
      yaml,
      error: yamlError,
      onRetry: () => refetchYaml(),
      onCopy: () => yaml && copyToClipboard(yaml),
    }),
  ];

  // The group comes off the CRD rather than a lookup table, which is the whole
  // reason a custom resource can be asked at all: an `Application` is itself
  // delivered on an app-of-apps cluster, and nothing here has heard of one.
  const intercept = useDeliveryIntercept(deliveryQuery);

  const share = useCallback((): ShareContribution => {
    if (!resource) return {};
    const sections = [customResourceFactsSection(resource, t)];
    const ownedBy = ownersSection(
      resource.ownerReferences,
      resource.namespace ?? null,
      t
    );
    if (ownedBy) sections.push(ownedBy);
    const summary = statusSummarySection(resource.status, t);
    if (summary) sections.push(summary);
    return { sections };
  }, [resource, t]);

  return (
    <ResourceDetailLayout
      served={served}
      resource={resource}
      share={share}
      isLoading={isLoading}
      error={error}
      onRetry={refetch}
      freshness={freshness}
      delivery={deliveryQuery}
      resourceKind={crdInfo?.kind || "Resource"}
      listLink={objectLink({
        kind: ResourceType.CustomResourceDefinition,
        name: crdName,
      })}
      listLabel={crdInfo?.kind || crdName}
      title={resource?.name || name || ""}
      namespace={resource?.namespace ?? undefined}
      createdAt={resource?.createdAt}
      statusBadge={status && <StatusBadge status={status} />}
      trouble={withPodsTrouble([], podsTrouble)}
      badges={
        resource && (
          <span className="font-mono text-caption text-fg-fnt">
            {resource.apiVersion}
          </span>
        )
      }
      onBack={goBack}
      actions={
        <DeleteAction
          kind={
            crdInfo
              ? `${crdInfo.kind}.${crdInfo.group}`
              : t("action", "resourceNoun")
          }
          name={name}
          namespace={namespace}
          detail={resource}
          intercept={intercept("Delete")}
          mutation={deleteMutation}
          served={served}
        />
      }
      tabs={tabs}
      activeTab={activeTab}
      onTabChange={changeTab}
    />
  );
}
