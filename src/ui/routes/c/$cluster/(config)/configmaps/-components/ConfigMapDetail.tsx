import { changesTab } from "../../../-changes/changes-tab";
import { useCallback } from "react";
import { DeleteAction } from "../../../-object/DeleteAction";
import { guardedOf, noteDenied, useDenied } from "@/lib/access";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Table2, Tag } from "lucide-react";

import type { ShareContribution } from "@/components/share/contribution";
import { configMapKeysSection } from "@/lib/share/config-map-share";
import { yamlTab } from "../../../-object/yaml-tab";
import { connectionsTab } from "../../../-object/connections-tab";
import { ResourceDetailLayout } from "../../../-object/ResourceDetailLayout";
import { countMark, viewGlyph } from "@/components/object/detail-tab";
import { DataSection } from "../../../-object/data-rows";
import { useToast } from "@/components/ui/use-toast";
import { KeyValueSection } from "../../../-object/detail-kv";
import { recordToKeyValues } from "@/components/object/key-values";
import { useResourceDetail } from "@/hooks";
import { useObjectConnections } from "@/hooks/useConnections";
import { commands } from "@/lib/commands";
import { toastWriteError } from "@/lib/toast-error";
import { queryKeys } from "@/lib/query-keys";
import { deliveryOfKind } from "@/lib/delivery";
import { useDeliveryIntercept } from "../../../-delivery/useDelivery";
import { ResourceType } from "@/lib/resource-registry";
import type { ConfigMapInfo } from "@/generated/types";
import { useT } from "@/i18n/useT";
import { eventsTab } from "../../../-object/events-tab";
import { useObjectEvents } from "@/hooks/useObjectEvents";

export function ConfigMapDetail() {
  const t = useT();
  const {
    name,
    namespace,
    resource: configMap,
    isLoading,
    error,
    yaml: configMapYaml,
    copyYaml,
    activeTab,
    setActiveTab,
    goBack,
    deleteMutation,
    freshness,
    refetch,
  } = useResourceDetail<ConfigMapInfo>({
    resourceKind: ResourceType.ConfigMap,
    fetchResource: (name, ns) => commands.getConfigmap(name, ns),
    deleteResource: (name, ns, uid) => commands.deleteConfigmap(name, ns, uid),
    defaultTab: "data",
  });

  const events = useObjectEvents(ResourceType.ConfigMap, name, namespace, {
    refresh: "slow",
  });

  const connections = useObjectConnections(
    ResourceType.ConfigMap,
    name,
    namespace
  );

  const {
    data: configMapData,
    error: configMapDataError,
    isLoading: isDataLoading,
    refetch: refetchData,
  } = useQuery({
    queryKey: queryKeys.configMapData(namespace, name),
    queryFn: () => commands.getConfigmapData(name!, namespace!),
    enabled: !!name && !!namespace,
  });

  // One key at a time rather than the whole object as YAML. The YAML editor
  // is still there and is still the way to add or remove a key; this is for
  // changing a value, which is what a reader was doing when the indentation
  // got in the way (#107).
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const guarded = name
    ? guardedOf(ResourceType.ConfigMap, namespace || null, name)
    : null;
  const editDenied = useDenied(guarded).patch;
  const writeKey = async (key: string, value: string) => {
    try {
      await commands.setConfigmapKey(name!, key, value, namespace!);
    } catch (error) {
      noteDenied("patch", guarded, error);
      toastWriteError(t("action", "keyUpdateFailed", { key }), error);
      return false;
    }
    await queryClient.invalidateQueries({
      queryKey: queryKeys.configMapData(namespace, name),
    });
    toast({ title: t("action", "keyUpdated", { key }) });
    return true;
  };

  const deliveryQuery = deliveryOfKind(ResourceType.ConfigMap, configMap);
  const intercept = useDeliveryIntercept(deliveryQuery);

  const share = useCallback((): ShareContribution => {
    if (!configMap) return {};
    return {
      sections: [
        configMapKeysSection(
          configMap.dataKeys,
          { data: configMapData, error: configMapDataError },
          t
        ),
      ],
    };
  }, [configMap, configMapData, configMapDataError, t]);

  const dataKeys = configMap?.dataKeys ?? [];
  const labels = configMap?.labels ?? {};
  const annotations = configMap?.annotations ?? {};

  const tabs = [
    {
      id: "data",
      label: t("columns", "data"),
      glyph: viewGlyph(Table2),
      mark: countMark(dataKeys.length),
      // The keys are the object; the metadata is context, so it moves to a
      // tab of its own rather than sharing the fold with them.
      content: (
        <DataSection
          data={configMapData?.values ?? {}}
          withheld={configMapData?.withheld}
          binary={configMapData?.binary}
          keys={dataKeys}
          onEditKey={writeKey}
          editDenied={editDenied}
          isLoading={isDataLoading}
          error={configMapDataError}
          onRetry={refetchData}
          kind="ConfigMap"
          emptyMessage={t("empty", "kindHoldsNoKeys", { kind: "ConfigMap" })}
        />
      ),
    },
    connectionsTab(connections, t, deliveryQuery),
    {
      id: "metadata",
      label: t("nav", "metadata"),
      glyph: viewGlyph(Tag),
      content: (
        <>
          <KeyValueSection
            title={t("columns", "labels")}
            count={Object.keys(labels).length}
            items={recordToKeyValues(labels)}
            emptyMessage={t("empty", "noLabels")}
          />
          <KeyValueSection
            title={t("columns", "annotations")}
            count={Object.keys(annotations).length}
            items={recordToKeyValues(annotations)}
            emptyMessage={t("empty", "noAnnotations")}
          />
        </>
      ),
    },
    eventsTab(events, t, { kind: ResourceType.ConfigMap, name: name ?? "" }),
    changesTab(
      configMap
        ? {
            kind: "ConfigMap",
            name: configMap.name,
            namespace: configMap.namespace,
            createdAt: configMap.createdAt,
          }
        : null,
      t
    ),
    yamlTab({
      title: t("action", "kindYaml", { kind: "ConfigMap" }),
      yaml: configMapYaml,
      resourceKind: ResourceType.ConfigMap,
      resourceName: name || "",
      namespace,
      onCopy: copyYaml,
    }),
  ];

  return (
    <ResourceDetailLayout
      freshness={freshness}
      resource={configMap}
      share={share}
      delivery={deliveryQuery}
      isLoading={isLoading}
      error={error}
      onRetry={refetch}
      resourceKind={ResourceType.ConfigMap}
      title={configMap?.name || name || ""}
      namespace={configMap?.namespace || namespace}
      createdAt={configMap?.createdAt}
      badges={
        <span className="text-caption text-fg-fnt">
          {t("count", "keys", { n: dataKeys.length })}
        </span>
      }
      onBack={goBack}
      actions={
        <DeleteAction
          kind={ResourceType.ConfigMap}
          name={configMap?.name || name || ""}
          namespace={configMap?.namespace || namespace}
          detail={configMap}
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
