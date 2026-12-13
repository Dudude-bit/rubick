/**
 * A namespace, read for what other objects ask of it: its labels — exactly
 * what a Gateway listener's allowedRoutes selector and every
 * namespaceSelector match against — and whether it is Active or stuck
 * Terminating. Deliberately no Delete here: a namespace takes everything
 * in it along, and this page exists to be glanced at from a peek.
 */

import { changesTab } from "../../../-changes/changes-tab";
import { useCallback } from "react";
import { Info } from "lucide-react";

import type { ShareContribution } from "@/components/share/contribution";
import {
  namespaceLabelsSection,
  namespaceStatusOf,
} from "@/lib/share/namespace-share";
import { yamlTab } from "../../../-object/yaml-tab";
import { eventsTab } from "../../../-object/events-tab";
import { useObjectEvents } from "@/hooks/useObjectEvents";
import { ResourceDetailLayout } from "../../../-object/ResourceDetailLayout";
import { viewGlyph } from "@/components/object/detail-tab";
import { KeyValueSection, type KeyValue } from "../../../-object/detail-kv";
import { recordToKeyValues } from "@/components/object/key-values";
import { useResourceDetail } from "@/hooks";
import { useT } from "@/i18n/useT";
import { commands } from "@/lib/commands";
import { ResourceType } from "@/lib/resource-registry";
import type { NamespaceInfo } from "@/generated/types";
import { None } from "@/components/ui/none";
import { Section, SectionHeader } from "@/components/ui/section";
import { NamespaceContents } from "../../../-object/NamespaceContents";
import { NamespaceCostLine } from "../../../-cost/cost-line";

export function NamespaceDetail() {
  const t = useT();
  const {
    name,
    resource: ns,
    isLoading,
    error,
    yaml,
    copyYaml,
    activeTab,
    setActiveTab,
    goBack,
    freshness,
    refetch,
  } = useResourceDetail<NamespaceInfo>({
    resourceKind: ResourceType.Namespace,
    isClusterScoped: true,
    fetchResource: (name) => commands.getNamespace(name),
    defaultTab: "overview",
  });

  const facts: KeyValue[] = [
    {
      label: t("columns", "status"),
      value: ns?.status ?? <None />,
      // Terminating is the state people come to diagnose — a namespace
      // wedged on a finalizer looks exactly like this, for days.
      tone: ns && ns.status !== "Active" ? ("warn" as const) : undefined,
    },
  ];

  const events = useObjectEvents(ResourceType.Namespace, name, null, {
    refresh: "slow",
  });

  const share = useCallback((): ShareContribution => {
    if (!ns) return {};
    return {
      status: namespaceStatusOf(ns),
      sections: [namespaceLabelsSection(ns.labels ?? {}, t)],
    };
  }, [ns, t]);

  const tabs = [
    {
      id: "overview",
      label: t("nav", "overview"),
      glyph: viewGlyph(Info),
      content: (
        <>
          <KeyValueSection
            title={t("columns", "namespace")}
            items={facts}
            className="max-w-lg"
          />
          {name && <NamespaceCostLine namespace={name} />}
          {name && (
            <Section className="max-w-lg">
              <NamespaceContents
                namespace={name}
                heading={(title) => <SectionHeader title={title} />}
              />
            </Section>
          )}
          <KeyValueSection
            title={t("columns", "labels")}
            count={Object.keys(ns?.labels ?? {}).length}
            items={recordToKeyValues(ns?.labels ?? {})}
            emptyMessage={t("empty", "nsNoLabelsSelector")}
          />
        </>
      ),
    },
    eventsTab(events, t, { kind: ResourceType.Namespace, name: name ?? "" }),
    changesTab(
      ns
        ? {
            kind: "Namespace",
            name: ns.name,
            namespace: null,
            createdAt: ns.createdAt,
          }
        : null,
      t
    ),
    yamlTab({
      title: t("action", "kindYaml", { kind: ResourceType.Namespace }),
      yaml,
      resourceKind: ResourceType.Namespace,
      resourceName: name || "",
      namespace: undefined,
      onCopy: copyYaml,
    }),
  ];

  return (
    <ResourceDetailLayout
      freshness={freshness}
      resource={ns}
      share={share}
      isLoading={isLoading}
      error={error}
      onRetry={refetch}
      resourceKind={ResourceType.Namespace}
      title={ns?.name || name || ""}
      createdAt={ns?.createdAt}
      badges={
        ns &&
        ns.status !== "Active" && (
          <span className="text-caption font-medium text-warn">
            {ns.status}
          </span>
        )
      }
      onBack={goBack}
      activeTab={activeTab}
      onTabChange={setActiveTab}
      tabs={tabs}
    />
  );
}
