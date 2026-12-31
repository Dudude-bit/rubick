import { Gauge, KeyRound, ListChecks } from "lucide-react";
import { useQueries, useQuery } from "@tanstack/react-query";
import type { CustomResourceInfo } from "@/generated/types";
import { ResourceRef } from "@/components/object/ResourceRef";
import { DetailTabs } from "@/components/object/DetailTabs";
import {
  countMark,
  severityMark,
  viewGlyph,
  type DetailTab,
} from "@/components/object/detail-tab";
import { Reading } from "@/components/ui/states";
import { Section, SectionHeader } from "@/components/ui/section";
import { useSearchParam } from "@/hooks/useSearchParam";
import { useT } from "@/i18n/useT";
import { queryKeys } from "@/lib/query-keys";
import { commands } from "@/lib/commands";
import { useClusterStore } from "@/stores/clusterStore";
import { VendorReadFailure } from "../page-kit";
import { failedWithNothing } from "../kit";
import {
  CLUSTER_TRIGGER_AUTHENTICATIONS_CRD,
  fetchPicture,
  PICTURE_KEY,
  SCALED_JOBS_CRD,
  SCALED_OBJECTS_CRD,
  TRIGGER_AUTHENTICATIONS_CRD,
  type KedaPicture,
} from "./data";
import { hpaSummaryOf, scaledJobRow, scaledObjectRow } from "./model";

function ObjectsTab({
  rows,
  kind,
  crd,
}: {
  rows: CustomResourceInfo[];
  kind: string;
  crd: string;
}) {
  const t = useT();
  const context = useClusterStore((state) => state.currentContext);
  const hpas = useQueries({
    queries: rows.map((resource) => {
      const row =
        resource.kind === "ScaledJob"
          ? scaledJobRow(resource)
          : scaledObjectRow(resource);
      return {
        queryKey: queryKeys.integrationData(
          context,
          "keda",
          "hpa",
          resource.namespace,
          row.hpaName
        ),
        queryFn: () =>
          commands.getCustomResource(
            "horizontalpodautoscalers.autoscaling",
            row.hpaName!,
            row.namespace
          ),
        enabled: row.hpaName !== null,
        select: hpaSummaryOf,
        staleTime: 60_000,
      };
    }),
  });
  if (rows.length === 0)
    return (
      <Section>
        <p className="text-xs text-fg-mut">
          {t("empty", "noResourcesInScope")}
        </p>
      </Section>
    );
  return (
    <Section>
      <SectionHeader title={kind} count={String(rows.length)} />
      <div className="flex flex-col gap-2">
        {rows.map((resource, index) => {
          const row =
            kind === "ScaledJob"
              ? scaledJobRow(resource)
              : scaledObjectRow(resource);
          const condition =
            row.conditions.find((entry) => entry.type === "Ready") ??
            row.conditions.find((entry) => entry.type === "Active") ??
            row.conditions.find((entry) => entry.type === "Fallback");
          return (
            <div
              key={`${resource.namespace ?? ""}/${resource.name}`}
              className="flex flex-wrap items-baseline gap-x-3 gap-y-1"
            >
              <ResourceRef
                kind={kind}
                name={resource.name}
                namespace={resource.namespace}
                crd={crd}
                showKind={false}
                showNamespace
              />
              <span className="text-caption text-fg-mut">
                {row.targetKind}/{row.targetName ?? t("share", "notWrittenYet")}
                {row.paused === true ? ` · ${t("columns", "paused")}` : ""}
                {condition
                  ? ` · ${condition.type}: ${condition.status}`
                  : ` · ${t("share", "notWrittenYet")}`}
                {condition?.reason ? ` · ${condition.reason}` : ""}
                {row.triggers.length > 0
                  ? ` · ${row.triggers.map((trigger) => (trigger.name ? `${trigger.type}/${trigger.name}` : trigger.type)).join(", ")}`
                  : ""}
                {hpas[index]?.data?.metrics
                  .map(
                    (metric) =>
                      ` · ${metric.name}: ${metric.current ?? t("share", "notWrittenYet")}/${metric.target ?? t("share", "notWrittenYet")}`
                  )
                  .join("") ?? ""}
              </span>
            </div>
          );
        })}
      </div>
    </Section>
  );
}

function AuthTab({
  rows,
  kind,
  crd,
}: {
  rows: CustomResourceInfo[];
  kind: string;
  crd: string;
}) {
  const t = useT();
  return (
    <Section>
      <SectionHeader title={kind} count={String(rows.length)} />
      {rows.length === 0 ? (
        <p className="text-xs text-fg-mut">
          {t("empty", "noResourcesInScope")}
        </p>
      ) : (
        <div className="flex flex-col gap-2">
          {rows.map((resource) => (
            <ResourceRef
              key={`${resource.namespace ?? ""}/${resource.name}`}
              kind={kind}
              name={resource.name}
              namespace={resource.namespace}
              crd={crd}
              showKind={false}
              showNamespace
            />
          ))}
        </div>
      )}
    </Section>
  );
}

function Unread({ picture }: { picture: KedaPicture }) {
  const t = useT();
  if (picture.unread.length === 0) return null;
  return (
    <Section>
      <SectionHeader title={t("nav", "notLookedAt")} />
      <div className="flex flex-col gap-1 text-xs text-warn">
        {picture.unread.map((entry) => (
          <p key={entry.crd}>
            <span className="font-mono">{entry.crd}</span> · {entry.reason}
          </p>
        ))}
      </div>
    </Section>
  );
}

function hasFailure(rows: CustomResourceInfo[]) {
  return rows.some((resource) => {
    const row =
      resource.kind === "ScaledJob"
        ? scaledJobRow(resource)
        : scaledObjectRow(resource);
    return row.conditions.some((condition) => condition.status === "False");
  });
}

export default function KedaPage() {
  const t = useT();
  const context = useClusterStore((state) => state.currentContext);
  const [tab, setTab] = useSearchParam("tab", "scaledobjects");
  const query = useQuery({
    queryKey: queryKeys.integrationData(context, ...PICTURE_KEY),
    queryFn: fetchPicture,
    staleTime: 60_000,
  });
  const picture = query.data;
  if (failedWithNothing(query))
    return (
      <VendorReadFailure
        title={t("empty", "kedaCouldNotReadTitle")}
        body={t("empty", "kedaCouldNotReadBody")}
        error={query.error}
        onRetry={() => void query.refetch()}
      />
    );
  if (query.isPending || !picture)
    return <Reading>{t("empty", "readingKeda")}</Reading>;
  const tabs: DetailTab[] = [
    {
      id: "scaledobjects",
      label: "ScaledObject",
      glyph: viewGlyph(Gauge),
      mark: hasFailure(picture.scaledObjects)
        ? severityMark("err", t("empty", "kedaScalerFailed"))
        : countMark(picture.scaledObjects.length),
      content: (
        <>
          <ObjectsTab
            rows={picture.scaledObjects}
            kind="ScaledObject"
            crd={SCALED_OBJECTS_CRD}
          />
          <Unread picture={picture} />
        </>
      ),
    },
    {
      id: "scaledjobs",
      label: "ScaledJob",
      glyph: viewGlyph(ListChecks),
      mark: hasFailure(picture.scaledJobs)
        ? severityMark("err", t("empty", "kedaScalerFailed"))
        : countMark(picture.scaledJobs.length),
      content: (
        <ObjectsTab
          rows={picture.scaledJobs}
          kind="ScaledJob"
          crd={SCALED_JOBS_CRD}
        />
      ),
    },
    {
      id: "triggerauthentications",
      label: "TriggerAuthentication",
      glyph: viewGlyph(KeyRound),
      mark: countMark(picture.triggerAuthentications.length),
      content: (
        <>
          <AuthTab
            rows={picture.triggerAuthentications}
            kind="TriggerAuthentication"
            crd={TRIGGER_AUTHENTICATIONS_CRD}
          />
          <AuthTab
            rows={picture.clusterTriggerAuthentications}
            kind="ClusterTriggerAuthentication"
            crd={CLUSTER_TRIGGER_AUTHENTICATIONS_CRD}
          />
        </>
      ),
    },
  ];
  const active = tabs.find((entry) => entry.id === tab) ?? tabs[0];
  return (
    <div className="flex flex-col gap-[22px]">
      <SectionHeader
        title={t("nav", "keda")}
        description={t("nav", "kedaPageHint")}
      />
      <DetailTabs tabs={tabs} activeTab={active.id} onTabChange={setTab} />
    </div>
  );
}
