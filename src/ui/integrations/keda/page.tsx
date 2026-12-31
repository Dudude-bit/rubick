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
import { scopeCacheKey } from "@/lib/namespace-scope";
import { queryKeys } from "@/lib/query-keys";
import { WITHHELD_MARKER } from "@/lib/withheld";
import { commands } from "@/lib/commands";
import { ERROR_CODES, errorCode } from "@/lib/error-utils";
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
import {
  hpaSummaryOf,
  scaledJobRow,
  scaledObjectRow,
  toneOf,
  hasFailure,
} from "./model";
import { hpaReading, targetLabel } from "./page-state";
import { HpaReference } from "./hpa-reference";

function ObjectsTab({
  rows,
  kind,
  crd,
  unread,
}: {
  rows: CustomResourceInfo[];
  kind: string;
  crd: string;
  unread: boolean;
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
  if (rows.length === 0 && unread)
    return (
      <Section>
        <p className="text-xs text-warn">{t("nav", "notLookedAt")}</p>
      </Section>
    );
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
      <SectionHeader
        title={kind}
        count={unread ? undefined : String(rows.length)}
      />
      {unread && (
        <p className="mb-3 text-xs text-warn">{t("nav", "notLookedAt")}</p>
      )}
      <div className="flex flex-col gap-2">
        {rows.map((resource, index) => {
          const row =
            kind === "ScaledJob"
              ? scaledJobRow(resource)
              : scaledObjectRow(resource);
          const conditions = row.conditions.filter((entry) =>
            ["Ready", "Active", "Fallback"].includes(entry.type)
          );
          const conditionText = conditions
            .map(
              (entry) =>
                `${entry.type}: ${entry.status}${entry.reason ? ` · ${entry.reason}` : ""}${entry.message ? ` · ${entry.message === WITHHELD_MARKER ? t("share", "textHidden") : entry.message}` : ""}`
            )
            .join(" · ");
          const hpaQuery = hpas[index];
          const hpaUnread =
            hpaQuery?.isError === true &&
            errorCode(hpaQuery.error) !== ERROR_CODES.NOT_FOUND;
          const hpa = hpaQuery?.isError ? null : (hpaQuery?.data ?? null);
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
              {row.hpaName ? (
                <HpaReference name={row.hpaName} namespace={row.namespace} />
              ) : null}
              <span
                className={`text-caption ${toneOf({
                  ...row,
                  kind: row.kind,
                  hpa,
                  hpaUnread,
                })}`}
              >
                {targetLabel(
                  row.targetKind,
                  row.targetName,
                  t("share", "notWrittenYet")
                )}
                {` · ${t("columns", "lastActive")}: ${row.lastActiveTime ?? t("share", "notWrittenYet")}`}
                {row.paused === true || row.pausedDirection
                  ? ` · ${t("columns", "paused")}${row.pausedDirection ? ` (${row.pausedDirection})` : ""}`
                  : ""}
                {conditionText
                  ? ` · ${conditionText}`
                  : ` · ${t("share", "notWrittenYet")}`}
                {row.triggers.length > 0
                  ? ` · ${row.triggers
                      .map(
                        (trigger) =>
                          `${trigger.name ? `${trigger.type}/${trigger.name}` : trigger.type} · ${trigger.failures === null ? t("share", "notWrittenYet") : t("count", "failures", { n: trigger.failures })} · ${trigger.status ?? t("share", "notWrittenYet")}`
                      )
                      .join(", ")}`
                  : ""}
                {hpaReading(hpas[index] ?? {}, t, row.kind, row.hpaName, false)}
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
  unread,
}: {
  rows: CustomResourceInfo[];
  kind: string;
  crd: string;
  unread: boolean;
}) {
  const t = useT();
  return (
    <Section>
      <SectionHeader
        title={kind}
        count={unread ? undefined : String(rows.length)}
      />
      {rows.length === 0 && unread ? (
        <p className="text-xs text-warn">{t("nav", "notLookedAt")}</p>
      ) : rows.length === 0 ? (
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

export function Unread({ picture }: { picture: KedaPicture }) {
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

function unreadFor(picture: KedaPicture, crd: string) {
  return picture.unread.some((entry) => entry.crd === crd);
}

export default function KedaPage() {
  const t = useT();
  const context = useClusterStore((state) => state.currentContext);
  const namespaceScope = useClusterStore((state) => state.namespaceScope);
  const [tab, setTab] = useSearchParam("tab", "scaledobjects");
  const query = useQuery({
    queryKey: queryKeys.integrationData(
      context,
      ...PICTURE_KEY,
      scopeCacheKey(namespaceScope)
    ),
    queryFn: () => fetchPicture(namespaceScope),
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
        : unreadFor(picture, SCALED_OBJECTS_CRD)
          ? severityMark("warn", t("nav", "notLookedAt"))
          : countMark(picture.scaledObjects.length),
      content: (
        <>
          <ObjectsTab
            rows={picture.scaledObjects}
            kind="ScaledObject"
            crd={SCALED_OBJECTS_CRD}
            unread={unreadFor(picture, SCALED_OBJECTS_CRD)}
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
        : unreadFor(picture, SCALED_JOBS_CRD)
          ? severityMark("warn", t("nav", "notLookedAt"))
          : countMark(picture.scaledJobs.length),
      content: (
        <>
          <ObjectsTab
            rows={picture.scaledJobs}
            kind="ScaledJob"
            crd={SCALED_JOBS_CRD}
            unread={unreadFor(picture, SCALED_JOBS_CRD)}
          />
          <Unread picture={picture} />
        </>
      ),
    },
    {
      id: "triggerauthentications",
      label: "TriggerAuthentication",
      glyph: viewGlyph(KeyRound),
      mark:
        unreadFor(picture, TRIGGER_AUTHENTICATIONS_CRD) ||
        unreadFor(picture, CLUSTER_TRIGGER_AUTHENTICATIONS_CRD)
          ? severityMark("warn", t("nav", "notLookedAt"))
          : countMark(
              picture.triggerAuthentications.length +
                picture.clusterTriggerAuthentications.length
            ),
      content: (
        <>
          <AuthTab
            rows={picture.triggerAuthentications}
            kind="TriggerAuthentication"
            crd={TRIGGER_AUTHENTICATIONS_CRD}
            unread={unreadFor(picture, TRIGGER_AUTHENTICATIONS_CRD)}
          />
          <AuthTab
            rows={picture.clusterTriggerAuthentications}
            kind="ClusterTriggerAuthentication"
            crd={CLUSTER_TRIGGER_AUTHENTICATIONS_CRD}
            unread={unreadFor(picture, CLUSTER_TRIGGER_AUTHENTICATIONS_CRD)}
          />
          <Unread picture={picture} />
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
