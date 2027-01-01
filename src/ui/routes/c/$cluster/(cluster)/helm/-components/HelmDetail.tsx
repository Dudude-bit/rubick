import { displayWithheld } from "@/lib/withheld";
import { useCallback, useMemo, useState } from "react";
import { useNavigate, useParams } from "@tanstack/react-router";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useLiveQuery } from "@/hooks/useLiveQuery";
import { useRereadWith } from "@/hooks/useRereadWith";
import {
  Boxes,
  ExternalLink,
  History,
  Info,
  RefreshCw,
  RotateCcw,
  ScrollText,
  SlidersHorizontal,
  StickyNote,
  Trash2,
} from "lucide-react";
import { dump } from "js-yaml";

import type { ShareContribution } from "@/components/share/contribution";
import {
  helmFactsSection,
  helmHistorySection,
  helmResourcesSection,
  helmStatusOf,
} from "@/lib/share/helm-share";
import { fluxHelmReleaseLink } from "@/integrations";
import { pageLink } from "@/lib/links";
import { useAppSearch, useSetSearch } from "@/hooks/useSearchParam";
import { ConnectClusterEmptyState } from "@/components/ui/connect-cluster-empty-state";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DangerousConfirmDialog } from "@/components/ui/dangerous-confirm-dialog";
import type { HelmReleaseDetail, HelmRevision } from "@/generated/types";
import { Unknown } from "@/components/ui/unknown";
import { Section, SectionHeader } from "@/components/ui/section";
import { StatusBadge } from "@/components/ui/status-badge";
import {
  Table,
  TableActionCell,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useToast } from "@/components/ui/use-toast";
import { ResourceDetailLayout } from "../../../-object/ResourceDetailLayout";
import {
  countMark,
  readCountMark,
  viewGlyph,
  type DetailTab,
} from "@/components/object/detail-tab";
import { YamlTabContent } from "../../../-object/YamlTabContent";
import { DetailAction } from "@/components/object/detail-blocks";
import { ResourceRef } from "@/components/object/ResourceRef";
import { KeyValueSection, type KeyValue } from "../../../-object/detail-kv";
import { useCopyToClipboard } from "@/hooks";
import { commands } from "@/lib/commands";
import { queryKeys } from "@/lib/query-keys";
import { statusRole } from "@/lib/status-role";
import { cn, formatDate } from "@/lib/utils";
import { useClusterStore } from "@/stores/clusterStore";
import { useDependenciesStore } from "@/stores/dependenciesStore";
import { installedObjects } from "@/lib/helm-manifest";
import { T } from "@/i18n/T";
import { useT } from "@/i18n/useT";
import { toastWriteError } from "@/lib/toast-error";
import { Reading } from "@/components/ui/states";
import { None } from "@/components/ui/none";
import { NotRead } from "./NotRead";
import {
  manifestWithheldWords,
  resourcesNotListedWords,
  valuesWithheldWords,
} from "./withheld-words";

const INSTALLED_ROW =
  "grid grid-cols-[minmax(0,120px)_minmax(0,1fr)_minmax(0,150px)] items-baseline gap-2.5 border-b border-hair py-1 last:border-b-0 text-xs";

/**
 * Helm stores values as JSON; the tab shows them as YAML, because that is
 * the form you paste back into `helm upgrade -f`.
 *
 * This used to be `JSON.stringify` with the quotes taken out by two regexes,
 * which produced neither YAML nor JSON: braces and trailing commas survived,
 * and any empty or quote-bearing string lost one quote and kept the other —
 * `systemDefaultRegistry: "`. A serialiser is not optional here. `lineWidth`
 * is off because a wrapped value in a values file is a value nobody can copy
 * a line of.
 */
function valuesAsYaml(values: unknown, empty: string): string {
  if (typeof values === "string") return values;
  if (
    values == null ||
    (typeof values === "object" && Object.keys(values).length === 0)
  ) {
    return empty;
  }
  try {
    return dump(values, { indent: 2, lineWidth: -1, noRefs: true });
  } catch {
    return String(values);
  }
}

const HELM_RELEASE_KIND = "Helm release";
const NO_HISTORY: HelmRevision[] = [];
const NOTHING_SAID: string[] = [];

export function HelmDetail() {
  const t = useT();
  const { source, namespace, name } = useParams({ strict: false });
  const navigate = useNavigate();
  const { toast } = useToast();
  const copyToClipboard = useCopyToClipboard();
  const queryClient = useQueryClient();
  const { isConnected } = useClusterStore();
  const { helm } = useDependenciesStore();

  const [confirmation, setConfirmation] = useState<{
    release: HelmReleaseDetail;
    rollbackTo: number | null;
  } | null>(null);
  const rollbackTarget = confirmation?.rollbackTo ?? null;
  const search = useAppSearch();
  const setSearch = useSetSearch();
  const [activeTab, setActiveTab] = useState(() => search.tab ?? "overview");
  const changeTab = (tab: string) => {
    setActiveTab(tab);
    setSearch({ tab: tab === "overview" ? undefined : tab }, { replace: true });
  };

  const isNative = source === "native";
  const helmCliAvailable = helm?.available ?? false;
  const helmCliMissing = helm !== null && !helm.available;
  const goBack = () => navigate(pageLink("helm"));

  // Nothing watches a release by name, and this page has no timer: one
  // installed again under its name is only found by asking for it again.
  const {
    data: release,
    isLoading,
    isFetching,
    refetch,
    error,
    freshness,
  } = useLiveQuery({
    queryKey: queryKeys.helm.release(namespace, name),
    queryFn: async () => {
      if (!namespace || !name) throw new Error("Missing parameters");
      return await commands.getHelmReleaseDetail(name, namespace, null);
    },
    enabled: isConnected && !!namespace && !!name && isNative,
    refresh: false,
    rereadsGone: true,
  });
  useRereadWith(
    queryKeys.helm.release(namespace, name),
    queryKeys.helm.history(namespace, name)
  );

  const {
    data: historyRead,
    error: historyError,
    isLoading: historyLoading,
    refetch: refetchHistory,
  } = useQuery({
    queryKey: queryKeys.helm.history(namespace, name),
    queryFn: async () => {
      if (!namespace || !name) return [];
      return await commands.getHelmHistory(name, namespace);
    },
    enabled: isConnected && !!namespace && !!name && isNative,
  });
  const history = historyRead ?? NO_HISTORY;

  const rollbackMutation = useMutation({
    mutationFn: async (revision: number) => {
      if (!namespace || !name) throw new Error("Missing parameters");
      return await commands.helmRollback(name, namespace, revision);
    },
    onSuccess: () => {
      toast({
        title: t("action", "rollbackInitiated"),
        description: t("action", "rollbackInitiatedDetail"),
      });
      queryClient.invalidateQueries({
        queryKey: queryKeys.helm.everyRelease(),
      });
      setConfirmation(null);
    },
    onError: (error) => {
      toastWriteError(t("action", "rollbackFailed"), error);
    },
  });

  const uninstallMutation = useMutation({
    mutationFn: async () => {
      if (!namespace || !name) throw new Error("Missing parameters");
      return await commands.helmUninstall(name, namespace);
    },
    onSuccess: () => {
      toast({
        title: t("action", "releaseUninstalled"),
        description: t("action", "releaseUninstalledDetail"),
      });
      goBack();
    },
    onError: (error) => {
      toastWriteError(t("action", "uninstallFailed"), error);
    },
  });

  const readOnly = !release || freshness.stale;
  const confirm = (rollbackTo: number | null) => {
    if (release && !readOnly) setConfirmation({ release, rollbackTo });
  };
  if (
    confirmation &&
    !uninstallMutation.isPending &&
    !rollbackMutation.isPending &&
    (readOnly ||
      confirmation.release.name !== release.name ||
      confirmation.release.namespace !== release.namespace ||
      confirmation.release.revision !== release.revision ||
      confirmation.release.firstDeployed !== release.firstDeployed ||
      confirmation.release.lastDeployed !== release.lastDeployed)
  )
    setConfirmation(null);

  const values = useMemo(
    () => valuesAsYaml(release?.values, t("empty", "noValuesSet")),
    [release?.values, t]
  );
  const manifest = release?.manifest || t("empty", "noStoredManifest");
  const installed = useMemo(
    () => installedObjects(release?.manifest ?? "", release?.namespace ?? ""),
    [release?.manifest, release?.namespace]
  );

  const withheld = release?.withheld;
  const notListed = useMemo(
    () => (withheld ? resourcesNotListedWords(withheld, t) : NOTHING_SAID),
    [withheld, t]
  );

  const share = useCallback((): ShareContribution => {
    if (!release) return {};
    const sections = [helmFactsSection(release, t)];
    const historySection = helmHistorySection(history, t);
    if (historySection) sections.push(historySection);
    const resourcesSection = helmResourcesSection(installed, notListed, t);
    if (resourcesSection) sections.push(resourcesSection);
    return { status: helmStatusOf(release), sections };
  }, [release, history, installed, notListed, t]);

  if (!isConnected) {
    return (
      <ConnectClusterEmptyState resourceLabel={t("empty", "helmReleases")} />
    );
  }

  // Flux owns its releases through a CRD; this page only speaks to Helm's
  // own storage, so it hands the object over rather than half-rendering it.
  if (!isNative) {
    return (
      <Section className="max-w-lg">
        <SectionHeader
          title={t("action", "managedByFlux")}
          count={`${namespace}/${name}`}
        />
        <p className="text-xs text-fg-mut">
          {t("empty", "fluxManagedRelease")}
        </p>
        <div className="flex items-center gap-1 pt-1">
          <DetailAction
            label={t("action", "backToReleases")}
            onClick={goBack}
          />
          <DetailAction
            label={t("action", "openHelmRelease")}
            icon={ExternalLink}
            onClick={() =>
              navigate(fluxHelmReleaseLink(namespace ?? "", name ?? ""))
            }
          />
        </div>
      </Section>
    );
  }

  const failed = !!release && statusRole(release.status) === "err";
  const failedRevisions = history.filter(
    (rev) => statusRole(rev.status) === "err"
  ).length;

  const facts: KeyValue[] = [
    {
      label: t("columns", "chart"),
      value: release ? `${release.chart}:${release.chartVersion}` : <None />,
      mono: true,
    },
    {
      label: t("columns", "appVersion"),
      value: release?.appVersion || <None />,
      mono: true,
    },
    {
      label: t("columns", "revision"),
      value: release?.revision ?? <None />,
      mono: true,
    },
    {
      label: t("columns", "lastDeployed"),
      value: formatDate(release?.lastDeployed) ?? <None />,
    },
    {
      label: t("columns", "firstDeployed"),
      value: formatDate(release?.firstDeployed) ?? <None />,
    },
    ...(release?.description
      ? [
          {
            label: t("columns", "description"),
            value: displayWithheld(release.description, t),
            tone: failed ? ("err" as const) : undefined,
          },
        ]
      : []),
  ];

  const tabs: DetailTab[] = [
    {
      id: "overview",
      label: t("nav", "overview"),
      glyph: viewGlyph(Info),
      content: (
        <>
          <KeyValueSection
            title={t("action", "releaseHeading")}
            items={facts}
            className="max-w-lg"
          />
          {helmCliMissing && (
            <p className="text-caption text-warn">
              {t("empty", "helmCliMissing")}
            </p>
          )}
        </>
      ),
    },
    {
      id: "history",
      label: t("action", "history"),
      glyph: viewGlyph(History),
      mark: historyError
        ? readCountMark(null, t("empty", "helmHistoryUnread"), historyError)
        : readCountMark(historyRead ? historyRead.length : null, null),
      content: (
        <Section>
          <SectionHeader
            title={t("action", "revisionsHeading")}
            count={
              failedRevisions > 0
                ? t("count", "withFailed", {
                    total: history.length,
                    n: failedRevisions,
                  })
                : history.length || undefined
            }
          />
          {historyError ? (
            <Unknown
              question={t("empty", "helmHistoryUnread")}
              error={historyError}
              onRetry={() => void refetchHistory()}
            />
          ) : historyLoading ? (
            <Reading>{t("empty", "readingHistory")}</Reading>
          ) : history.length === 0 ? (
            <p className="text-xs text-fg-fnt">
              <T section="empty" k="noHelmHistory" />
            </p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("columns", "rev")}</TableHead>
                  <TableHead>{t("columns", "status")}</TableHead>
                  <TableHead>{t("columns", "chart")}</TableHead>
                  <TableHead>{t("columns", "app")}</TableHead>
                  <TableHead>{t("columns", "updated")}</TableHead>
                  <TableHead>{t("columns", "description")}</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {history.map((rev) => {
                  const current = rev.revision === release?.revision;
                  return (
                    <TableRow
                      key={rev.revision}
                      className={cn(current && "bg-sel")}
                      data-quiet={current || undefined}
                    >
                      <TableCell className="font-mono text-fg">
                        {rev.revision}
                        {current && (
                          <span className="ml-1.5 text-caption text-fg-fnt">
                            {t("empty", "revisionCurrentWord")}
                          </span>
                        )}
                      </TableCell>
                      <TableCell>
                        {rev.unreadable ? (
                          <NotRead why={rev.unreadable} />
                        ) : (
                          <StatusBadge status={rev.status} />
                        )}
                      </TableCell>
                      <TableCell className="font-mono text-fg-mut">
                        {rev.chart}
                      </TableCell>
                      <TableCell className="font-mono text-fg-fnt">
                        {rev.appVersion || <None />}
                      </TableCell>
                      <TableCell className="text-fg-fnt">
                        {formatDate(rev.updated) ?? <None />}
                      </TableCell>
                      <TableCell className="max-w-[240px] truncate text-fg-fnt">
                        {rev.description ? (
                          displayWithheld(rev.description, t)
                        ) : (
                          <None />
                        )}
                      </TableCell>
                      <TableActionCell>
                        {!current && helmCliAvailable && !readOnly && (
                          <DetailAction
                            label={t("action", "rollBack")}
                            icon={RotateCcw}
                            onClick={() => confirm(rev.revision)}
                          />
                        )}
                      </TableActionCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </Section>
      ),
    },
    {
      id: "resources",
      label: t("action", "paletteResources"),
      glyph: viewGlyph(Boxes),
      mark:
        notListed.length > 0
          ? readCountMark(installed.length, notListed.join(" "))
          : countMark(installed.length),
      content: (
        <Section>
          <SectionHeader
            title={t("action", "installedByRelease")}
            count={
              notListed.length > 0 ? undefined : installed.length || undefined
            }
          />
          {notListed.map((line, at) => (
            <p key={`${at}:${line}`} role="note" className="text-xs text-warn">
              {line}
            </p>
          ))}
          {installed.length === 0 && notListed.length === 0 && (
            <p className="text-xs text-fg-fnt">
              {t("empty", "manifestDeclaresNoObjects")}
            </p>
          )}
          {installed.length > 0 && (
            <div>
              {installed.map((object) => (
                <div
                  key={`${object.kind}/${object.namespace}/${object.name}`}
                  className={INSTALLED_ROW}
                >
                  <span className="truncate text-fg-mut">{object.kind}</span>
                  <span className="min-w-0 truncate">
                    {/* The kind is its own column; repeating it in the
                        reference would print it twice on every row. */}
                    <ResourceRef
                      kind={object.kind}
                      name={object.name}
                      namespace={object.namespace}
                      showKind={false}
                    />
                  </span>
                  {/* Only where the chart put the object somewhere else. The
                      header already says which namespace the release is in,
                      and printing it on every row also claimed a namespace
                      for the cluster-scoped kinds, which have none. */}
                  <span className="truncate text-caption text-fg-fnt">
                    {object.namespace === release?.namespace
                      ? ""
                      : object.namespace}
                  </span>
                </div>
              ))}
            </div>
          )}
        </Section>
      ),
    },
    {
      id: "values",
      label: t("action", "valuesTab"),
      glyph: viewGlyph(SlidersHorizontal),
      kind: "surface",
      content: (
        <YamlTabContent
          title={t("action", "valuesOf", { name: release?.name ?? name ?? "" })}
          yaml={values}
          note={t("action", "valuesNote")}
          withheld={withheld ? valuesWithheldWords(withheld, t) : NOTHING_SAID}
          onCopy={() =>
            copyToClipboard(values, t("action", "releaseValuesCopied"))
          }
        />
      ),
    },
    {
      id: "manifest",
      label: t("action", "manifestTab"),
      glyph: viewGlyph(ScrollText),
      kind: "surface",
      content: (
        <YamlTabContent
          title={t("action", "manifestOf", {
            name: release?.name ?? name ?? "",
          })}
          yaml={manifest}
          note={t("action", "manifestNote")}
          withheld={
            withheld ? manifestWithheldWords(withheld, t) : NOTHING_SAID
          }
          onCopy={() =>
            copyToClipboard(manifest, t("action", "renderedManifestCopied"))
          }
        />
      ),
    },
    ...(release?.notes
      ? [
          {
            id: "notes",
            label: t("action", "notesHeading"),
            glyph: viewGlyph(StickyNote),
            // Not a surface: NOTES.txt is usually four lines, and a pane
            // stretched to the window would be one sentence over a page of
            // canvas.
            content: (
              <Section>
                <SectionHeader title={t("action", "notesHeading")} />
                {release.withheld.notes ? (
                  <p role="note" className="text-xs text-fg-mut">
                    {t("action", "helmNotesWithheld")}
                  </p>
                ) : (
                  <pre className="max-h-[560px] overflow-auto whitespace-pre-wrap border-t border-hair pt-2 font-mono text-xs text-fg-mid">
                    {release.notes}
                  </pre>
                )}
              </Section>
            ),
          },
        ]
      : []),
  ];

  return (
    <>
      <ResourceDetailLayout
        resource={release}
        share={share}
        isLoading={isLoading}
        error={release ? null : error}
        freshness={freshness}
        resourceKind={HELM_RELEASE_KIND}
        listLink={pageLink("helm")}
        listLabel="Helm"
        // The Helm list filters by a namespace of its own that this scope does
        // not drive, so sending the reader there would narrow the tab and show
        // them every namespace anyway. The scope alone is the honest half.
        namespaceLink={null}
        title={release?.name || name || ""}
        namespace={release?.namespace || namespace}
        createdAt={release?.firstDeployed}
        statusBadge={release && <StatusBadge status={release.status} />}
        badges={
          release && (
            <>
              <span className="font-mono text-caption text-fg-mut">
                {release.chart}:{release.chartVersion}
              </span>
              <span className="text-caption text-fg-fnt">
                {t("columns", "revisionInline", { n: release.revision })}
              </span>
            </>
          )
        }
        onBack={goBack}
        actions={
          <>
            <DetailAction
              label={t("action", "refresh")}
              icon={RefreshCw}
              onClick={() => refetch()}
              busy={isFetching}
            />
            {helmCliAvailable && release && (
              <>
                <DetailAction
                  label={t("action", "rollBack")}
                  icon={RotateCcw}
                  onClick={() => confirm(release.revision - 1)}
                  disabled={readOnly || release.revision <= 1}
                />
                <DetailAction
                  label={t("action", "uninstall")}
                  icon={Trash2}
                  onClick={() => confirm(null)}
                  disabled={readOnly}
                />
              </>
            )}
          </>
        }
        tabs={tabs}
        activeTab={activeTab}
        onTabChange={changeTab}
      />

      <ConfirmDialog
        open={rollbackTarget !== null}
        onOpenChange={(open) => {
          if (!open) setConfirmation(null);
        }}
        title={t("action", "rollBackReleaseQuestion")}
        description={t("action", "rollBackReleaseDetail", {
          name: release?.name ?? "",
          revision: rollbackTarget ?? 0,
        })}
        confirmLabel={t("action", "rollBack")}
        confirmVariant="default"
        onConfirm={() =>
          rollbackTarget !== null &&
          rollbackMutation.mutateAsync(rollbackTarget)
        }
      />

      <DangerousConfirmDialog
        open={confirmation?.rollbackTo === null}
        onOpenChange={(open) => !open && setConfirmation(null)}
        title={t("action", "uninstallRelease")}
        description={t("action", "uninstallReleaseDetail", {
          name: release?.name ?? "",
          namespace: release?.namespace ?? "",
        })}
        confirmationText={release?.name ?? ""}
        confirmLabel={t("action", "uninstall")}
        isLoading={uninstallMutation.isPending}
        onConfirm={() => uninstallMutation.mutateAsync()}
      />
    </>
  );
}

export default HelmDetail;
