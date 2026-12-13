/**
 * A GatewayClass, read as a claim: which controller answered for the name,
 * in the three honest states — claimed, refused, and the one that ruins
 * clusters quietly, a class nothing ever answered for. Below the claim,
 * the blast radius: every Gateway that names this class, because that is
 * what the reader deletes with it.
 */

import { changesTab } from "../../../../-changes/changes-tab";
import { Info, Tag } from "lucide-react";
import { DeleteAction } from "../../../../-object/DeleteAction";
import { Reading } from "@/components/ui/states";
import { Unknown } from "@/components/ui/unknown";

import { yamlTab } from "../../../../-object/yaml-tab";
import { ResourceDetailLayout } from "../../../../-object/ResourceDetailLayout";
import { viewGlyph } from "@/components/object/detail-tab";
import { KeyValueSection, type KeyValue } from "../../../../-object/detail-kv";
import { recordToKeyValues } from "@/components/object/key-values";
import { ResourceRef } from "@/components/object/ResourceRef";
import { Section, SectionHeader } from "@/components/ui/section";
import { CopyableAddresses } from "@/components/ui/copyable-value";
import { useResourceDetail } from "@/hooks";
import { useT } from "@/i18n/useT";
import { useDeliveryIntercept } from "../../../../-delivery/useDelivery";
import { useGatewayClassShare } from "./useGatewayClassShare";
import { useLiveQuery } from "@/hooks/useLiveQuery";
import { commands } from "@/lib/commands";
import { queryKeys } from "@/lib/query-keys";
import { deliveryOfKind } from "@/lib/delivery";
import { ResourceType } from "@/lib/resource-registry";
import type { GatewayClassInfo } from "@/generated/types";
import { ROUTING_STALE } from "@/integrations";
import { None } from "@/components/ui/none";
import { eventsTab } from "../../../../-object/events-tab";
import { useObjectEvents } from "@/hooks/useObjectEvents";

function GatewayRows({ className }: { className: string }) {
  const t = useT();
  const {
    data: gateways,
    error,
    isLoading,
    refetch,
  } = useLiveQuery({
    queryKey: queryKeys.gateways(),
    queryFn: () => commands.listGateways(null),
    staleTime: ROUTING_STALE,
    refresh: "overview",
  });

  const users = (gateways ?? []).filter(
    (gateway) => gateway.className === className
  );

  return (
    <Section>
      {/* No count while the gateways read is refused or still loading — a `0`
          beside the body's "could not read" would contradict it. */}
      <SectionHeader
        title={t("nav", "gatewaysUsingIt")}
        count={gateways ? users.length : undefined}
      />
      {error && gateways === undefined ? (
        <Unknown
          question={t("empty", "couldNotReadGateways")}
          error={error}
          onRetry={() => refetch()}
        />
      ) : isLoading && gateways === undefined ? (
        <Reading>{t("empty", "readingGateways")}</Reading>
      ) : users.length === 0 ? (
        <p className="text-xs text-fg-fnt">{t("empty", "gwClassUnused")}</p>
      ) : (
        <div className="space-y-1">
          {users.map((gateway) => (
            <div
              key={`${gateway.namespace}/${gateway.name}`}
              className="flex items-baseline gap-2 text-xs"
            >
              <ResourceRef
                kind={ResourceType.Gateway}
                name={gateway.name}
                namespace={gateway.namespace}
                showNamespace
              />
              <CopyableAddresses
                values={gateway.addresses}
                label={t("columns", "gatewayAddress")}
                empty={t("empty", "noAddressShort")}
                className="text-fg-fnt"
              />
            </div>
          ))}
        </div>
      )}
    </Section>
  );
}

export function GatewayClassDetail() {
  const t = useT();
  const {
    name,
    resource: cls,
    isLoading,
    error,
    yaml,
    copyYaml,
    activeTab,
    setActiveTab,
    goBack,
    deleteMutation,
    freshness,
    refetch,
  } = useResourceDetail<GatewayClassInfo>({
    resourceKind: ResourceType.GatewayClass,
    isClusterScoped: true,
    fetchResource: (name) => commands.getGatewayClass(name),
    deleteResource: (name, _ns, uid) => commands.deleteGatewayClass(name, uid),
    defaultTab: "overview",
  });

  const events = useObjectEvents(ResourceType.GatewayClass, name, null, {
    refresh: "slow",
  });

  const claim: KeyValue =
    cls?.accepted === true
      ? {
          label: t("columns", "claim"),
          value: t("empty", "claimedBy", { name: cls.controllerName }),
        }
      : cls?.accepted === false
        ? {
            label: t("columns", "claim"),
            value: t("empty", "refusedBy", { name: cls.controllerName }),
            tone: "err",
          }
        : {
            label: t("columns", "claim"),
            value: t("empty", "gwClassNoAnswer"),
            tone: "warn",
          };

  const facts: KeyValue[] = [
    {
      label: t("columns", "controller"),
      value: cls?.controllerName ?? <None />,
      mono: true,
    },
    claim,
    ...(cls?.description
      ? [{ label: t("columns", "description"), value: cls.description }]
      : []),
  ];

  const deliveryQuery = deliveryOfKind(ResourceType.GatewayClass, cls);
  const intercept = useDeliveryIntercept(deliveryQuery);
  const share = useGatewayClassShare(cls);

  const conditions: KeyValue[] = (cls?.conditions ?? []).map((condition) => ({
    label: condition.type,
    value: [
      condition.reason
        ? `${condition.status} (${condition.reason})`
        : condition.status,
      condition.message,
    ]
      .filter(Boolean)
      .join(": "),
    tone: condition.status === "False" ? ("err" as const) : undefined,
  }));

  const tabs = [
    {
      id: "overview",
      label: t("nav", "overview"),
      glyph: viewGlyph(Info),
      content: (
        <>
          <KeyValueSection
            title="GatewayClass"
            items={facts}
            className="max-w-lg"
          />
          {conditions.length > 0 && (
            <KeyValueSection
              title={t("columns", "conditions")}
              items={conditions}
              className="max-w-lg"
            />
          )}
          {name && <GatewayRows className={name} />}
        </>
      ),
    },
    {
      id: "metadata",
      label: t("nav", "metadata"),
      glyph: viewGlyph(Tag),
      content: (
        <>
          <KeyValueSection
            title={t("columns", "labels")}
            count={Object.keys(cls?.labels ?? {}).length}
            items={recordToKeyValues(cls?.labels ?? {})}
            emptyMessage={t("empty", "noLabels")}
          />
          <KeyValueSection
            title={t("columns", "annotations")}
            count={Object.keys(cls?.annotations ?? {}).length}
            items={recordToKeyValues(cls?.annotations ?? {})}
            emptyMessage={t("empty", "noAnnotations")}
          />
        </>
      ),
    },
    eventsTab(events, t, { kind: ResourceType.GatewayClass, name: name ?? "" }),
    changesTab(
      cls
        ? {
            kind: "GatewayClass",
            group: "gateway.networking.k8s.io",
            name: cls.name,
            namespace: null,
            createdAt: cls.createdAt,
          }
        : null,
      t
    ),
    yamlTab({
      title: "GatewayClass YAML",
      yaml,
      resourceKind: ResourceType.GatewayClass,
      resourceName: name || "",
      namespace: undefined,
      onCopy: copyYaml,
    }),
  ];

  return (
    <ResourceDetailLayout
      freshness={freshness}
      resource={cls}
      delivery={deliveryQuery}
      share={share}
      isLoading={isLoading}
      error={error}
      onRetry={refetch}
      resourceKind={ResourceType.GatewayClass}
      title={cls?.name || name || ""}
      createdAt={cls?.createdAt}
      badges={
        cls && (
          <span className="font-mono text-caption text-fg-mut">
            {cls.controllerName}
          </span>
        )
      }
      onBack={goBack}
      activeTab={activeTab}
      onTabChange={setActiveTab}
      tabs={tabs}
      actions={
        <DeleteAction
          kind={ResourceType.GatewayClass}
          name={cls?.name || name || ""}
          detail={cls}
          intercept={intercept("Delete")}
          mutation={deleteMutation}
        />
      }
    />
  );
}
