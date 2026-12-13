import { changesTab } from "../../../-changes/changes-tab";
import { useCallback } from "react";
import { DeleteAction } from "../../../-object/DeleteAction";
import { Info } from "lucide-react";

import type { ShareContribution } from "@/components/share/contribution";
import { pvcFactsSection, pvcStatusOf } from "@/lib/share/pvc-share";
import { yamlTab } from "../../../-object/yaml-tab";
import { eventsTab } from "../../../-object/events-tab";
import { useObjectEvents } from "@/hooks/useObjectEvents";
import { ResourceDetailLayout } from "../../../-object/ResourceDetailLayout";
import { viewGlyph } from "@/components/object/detail-tab";
import { KeyValueSection, type KeyValue } from "../../../-object/detail-kv";
import { connectionsTab } from "../../../-object/connections-tab";
import { useResourceDetail } from "@/hooks";
import { useObjectConnections } from "@/hooks/useConnections";
import { commands } from "@/lib/commands";
import { deliveryOfKind } from "@/lib/delivery";
import { useDeliveryIntercept } from "../../../-delivery/useDelivery";
import { ResourceType } from "@/lib/resource-registry";
import type { PersistentVolumeClaimInfo } from "@/generated/types";
import { useT } from "@/i18n/useT";
import { declaredQuantity } from "@/lib/metric-format";
import { useNow } from "@/hooks/useNow";
import { causeRole, claimCauseText } from "@/lib/claim-cause";
import { ROLE_TEXT } from "@/lib/status-role";
import { cn } from "@/lib/utils";
import { useClaimCause } from "@/hooks/useStorageClasses";
import {
  ClaimBadge,
  ClaimClass,
  ClaimSummary,
  ClaimVolume,
} from "../../../-object/ClaimStatus";

export function PersistentVolumeClaimDetail() {
  const t = useT();
  const {
    name,
    namespace,
    resource: pvc,
    isLoading,
    error,
    yaml: pvcYaml,
    copyYaml,
    activeTab,
    setActiveTab,
    goBack,
    deleteMutation,
    freshness,
    refetch,
  } = useResourceDetail<PersistentVolumeClaimInfo>({
    resourceKind: ResourceType.PersistentVolumeClaim,
    fetchResource: (name, ns) => commands.getPersistentVolumeClaim(name, ns),
    deleteResource: (name, ns, uid) =>
      commands.deletePersistentVolumeClaim(name, ns, uid),
    defaultTab: "overview",
  });

  const connections = useObjectConnections(
    ResourceType.PersistentVolumeClaim,
    name,
    namespace
  );

  // A claim with no volume behind it is a pod that will never start, and the
  // provisioner says why in the events rather than on the object.
  const pending = !!pvc && !pvc.volume;
  const cause = useClaimCause(pvc);
  const now = useNow();

  const events = useObjectEvents(
    ResourceType.PersistentVolumeClaim,
    name,
    namespace,
    { refresh: "overview" }
  );

  const facts: KeyValue[] = [
    {
      label: t("columns", "capacity"),
      value: pvc?.capacity
        ? declaredQuantity("storage", pvc.capacity)
        : t("empty", "notProvisionedYet"),
      mono: !!pvc?.capacity,
      tone: pvc?.capacity ? undefined : "warn",
    },
    {
      label: t("columns", "accessModes"),
      value: pvc?.accessModes.length
        ? pvc.accessModes.join(" · ")
        : t("empty", "noneLower"),
      mono: true,
    },
    {
      label: t("columns", "volume"),
      value: pvc && <ClaimVolume claim={pvc} cause={cause} />,
    },
    {
      label: t("columns", "storageClass"),
      value: pvc && <ClaimClass claim={pvc} cause={cause} />,
    },
  ];

  const deliveryQuery = deliveryOfKind(ResourceType.PersistentVolumeClaim, pvc);
  const intercept = useDeliveryIntercept(deliveryQuery);

  const share = useCallback((): ShareContribution => {
    if (!pvc) return {};
    return {
      status: pvcStatusOf(pvc, cause, now),
      verdict: cause && `${claimCauseText(cause, t)}.`,
      sections: [pvcFactsSection(pvc, t, cause, now)],
    };
  }, [pvc, cause, now, t]);

  const tabs = [
    {
      id: "overview",
      label: t("nav", "overview"),
      glyph: viewGlyph(Info),
      content: (
        <KeyValueSection
          title={t("columns", "claim")}
          items={facts}
          className="max-w-lg"
        />
      ),
    },
    connectionsTab(connections, t, deliveryQuery),
    eventsTab(events, t, {
      kind: ResourceType.PersistentVolumeClaim,
      name: name ?? "",
      none: pending
        ? t("empty", "noEventsUnprovisioned")
        : t("empty", "noEventsForClaim"),
    }),
    changesTab(
      pvc
        ? {
            kind: "PersistentVolumeClaim",
            name: pvc.name,
            namespace: pvc.namespace,
            createdAt: pvc.createdAt,
          }
        : null,
      t
    ),
    yamlTab({
      title: t("action", "kindYaml", { kind: "PersistentVolumeClaim" }),
      yaml: pvcYaml,
      resourceKind: ResourceType.PersistentVolumeClaim,
      resourceName: name || "",
      namespace,
      onCopy: copyYaml,
    }),
  ];

  return (
    <ResourceDetailLayout
      freshness={freshness}
      resource={pvc}
      share={share}
      delivery={deliveryQuery}
      isLoading={isLoading}
      error={error}
      onRetry={refetch}
      resourceKind={ResourceType.PersistentVolumeClaim}
      title={pvc?.name || name || ""}
      namespace={pvc?.namespace || namespace}
      statusBadge={pvc && <ClaimBadge claim={pvc} cause={cause} />}
      summary={pvc && cause && <ClaimSummary claim={pvc} cause={cause} />}
      badges={
        pvc && (
          <>
            {pvc.capacity && (
              <span className="font-mono text-caption text-fg-mut">
                {declaredQuantity("storage", pvc.capacity)}
              </span>
            )}
            <span className="text-caption text-fg-fnt">
              {pvc.accessModes.join(" · ") || t("empty", "noAccessModes")}
            </span>
            {pending && (
              <span
                className={cn(
                  "text-caption",
                  ROLE_TEXT[cause ? causeRole(pvc, cause, now) : "warn"]
                )}
              >
                {t("empty", "noVolumeBound")}
              </span>
            )}
          </>
        )
      }
      onBack={goBack}
      activeTab={activeTab}
      onTabChange={setActiveTab}
      tabs={tabs}
      actions={
        <DeleteAction
          kind={ResourceType.PersistentVolumeClaim}
          name={pvc?.name || name || ""}
          namespace={pvc?.namespace || namespace}
          detail={pvc}
          intercept={intercept("Delete")}
          mutation={deleteMutation}
        />
      }
    />
  );
}
