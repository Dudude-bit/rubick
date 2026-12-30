import { Database, KeyRound, RefreshCw } from "lucide-react";
import { useQuery } from "@tanstack/react-query";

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
import { useClusterStore } from "@/stores/clusterStore";
import type { CustomResourceInfo } from "@/generated/types";
import { VendorReadFailure } from "../page-kit";
import { failedWithNothing } from "../kit";

import {
  CLUSTER_SECRET_STORES_CRD,
  EXTERNAL_SECRETS_CRD,
  fetchPicture,
  PICTURE_KEY,
  SECRET_STORES_CRD,
  type ExternalSecretsPicture,
} from "./data";
import { externalSecretRow } from "./model";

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
  if (rows.length === 0) {
    return (
      <Section>
        <p className="text-xs text-fg-mut">
          {t("empty", "noResourcesInScope")}
        </p>
      </Section>
    );
  }
  return (
    <Section>
      <SectionHeader title={kind} count={String(rows.length)} />
      <div className="flex flex-col gap-2">
        {rows.map((resource) => {
          const row =
            kind === "ExternalSecret" ? externalSecretRow(resource) : null;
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
              {row && (
                <span className="text-caption text-fg-mut">
                  {row.targetName} · {row.storeName ?? t("empty", "noneLower")}
                  {row.ready ? ` · ${row.ready.status}` : ""}
                  {row.ready?.reason ? ` · ${row.ready.reason}` : ""}
                  {row.ready?.message ? ` · ${row.ready.message}` : ""}
                </span>
              )}
            </div>
          );
        })}
      </div>
    </Section>
  );
}

function Unread({ picture }: { picture: ExternalSecretsPicture }) {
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

export default function ExternalSecretsPage() {
  const t = useT();
  const context = useClusterStore((state) => state.currentContext);
  const [tab, setTab] = useSearchParam("tab", "externalsecrets");
  const query = useQuery({
    queryKey: queryKeys.integrationData(context, ...PICTURE_KEY),
    queryFn: fetchPicture,
    staleTime: 60_000,
  });
  const picture = query.data;

  if (failedWithNothing(query)) {
    return (
      <VendorReadFailure
        title={t("empty", "externalSecretsCouldNotReadTitle")}
        body={t("empty", "externalSecretsCouldNotReadBody")}
        error={query.error}
        onRetry={() => void query.refetch()}
      />
    );
  }
  if (query.isPending || !picture)
    return <Reading>{t("empty", "readingExternalSecrets")}</Reading>;

  const tabs: DetailTab[] = [
    {
      id: "externalsecrets",
      label: "ExternalSecret",
      glyph: viewGlyph(RefreshCw),
      mark: picture.externalSecrets.some(
        (resource) => externalSecretRow(resource).ready?.status === "False"
      )
        ? severityMark("err", t("empty", "externalSecretNotReady"))
        : countMark(picture.externalSecrets.length),
      content: (
        <>
          <ObjectsTab
            rows={picture.externalSecrets}
            kind="ExternalSecret"
            crd={EXTERNAL_SECRETS_CRD}
          />
          <Unread picture={picture} />
        </>
      ),
    },
    {
      id: "secretstores",
      label: "SecretStore",
      glyph: viewGlyph(Database),
      mark: countMark(picture.secretStores.length),
      content: (
        <ObjectsTab
          rows={picture.secretStores}
          kind="SecretStore"
          crd={SECRET_STORES_CRD}
        />
      ),
    },
    {
      id: "clustersecretstores",
      label: "ClusterSecretStore",
      glyph: viewGlyph(KeyRound),
      mark: countMark(picture.clusterSecretStores.length),
      content: (
        <ObjectsTab
          rows={picture.clusterSecretStores}
          kind="ClusterSecretStore"
          crd={CLUSTER_SECRET_STORES_CRD}
        />
      ),
    },
  ];
  const active = tabs.find((entry) => entry.id === tab) ?? tabs[0];

  return (
    <div className="flex flex-col gap-[22px]">
      <SectionHeader
        title={t("nav", "externalSecrets")}
        description={t("nav", "externalSecretsPageHint")}
      />
      <DetailTabs tabs={tabs} activeTab={active.id} onTabChange={setTab} />
    </div>
  );
}
