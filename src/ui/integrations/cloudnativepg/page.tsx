import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { create } from "zustand";
import { Reading } from "@/components/ui/states";
import { Link } from "@tanstack/react-router";
import { Archive, Box, Database, Network } from "lucide-react";

import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useCriticalGate } from "@/hooks/useCriticalGate";
import { askAccess } from "@/lib/access";
import { commands } from "@/lib/commands";
import { askAgain } from "@/lib/refusals";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { SectionHeader } from "@/components/ui/section";
import { DetailTabs } from "@/components/object/DetailTabs";
import {
  countMark,
  viewGlyph,
  type DetailTab,
} from "@/components/object/detail-tab";
import { crdInstancesLink, objectLink } from "@/lib/links";
import { ERROR_CODES, errorCode, errorToShow } from "@/lib/error-utils";
import { toastedUnanswered, toastWriteResult } from "@/lib/toast-error";
import { shownError, useShownPath } from "@/lib/hide-paths";
import { withoutCredentials } from "@/lib/redact";
import { failureOrigin } from "@/lib/command-origin";
import { queryKeys } from "@/lib/query-keys";
import { recordWriteFailure } from "@/stores/writeLogStore";
import { ResourceType } from "@/lib/resource-registry";
import { TONE_TEXT } from "@/lib/tone";
import { cn, formatAge, formatSince } from "@/lib/utils";
import type { CustomResourceInfo } from "@/generated/types";
import { ShareScreenAction } from "@/components/share/ShareAction";
import { useShareSection } from "@/components/share/screen-share";
import { iconSvg } from "@/lib/icon-svg";
import { ORDER, refOf } from "@/lib/report-parts";
import {
  failedWithNothing,
  getValueByPath,
  troubleMark,
  reachWord,
} from "../kit";
import {
  Cell,
  Finding,
  TroubleRow,
  VendorReadFailure,
  StaleRead,
  ReadingMark,
} from "../page-kit";
import {
  BACKUP_REFUSED,
  NO_FENCE_VERSION,
  actionsFor,
  backupSubject,
  explain,
  labelOf,
  methodName,
  perform,
  type PgAction,
} from "./actions";
import { backupsSection } from "./share";
import {
  BACKUPS_CRD,
  CLUSTERS_CRD,
  CLUSTERS_KEY,
  GROUP,
  POOLERS_CRD,
  allowedOn,
  useClusters,
  useCompanions,
  useOperator,
  type Companions,
  type OperatorInfo,
} from "./data";
import {
  backupsOf,
  byTrouble,
  readCluster,
  readPooler,
  readyWords,
  schedulesOf,
  type PgCluster,
  type PgFinding,
} from "./model";
import { useNow } from "@/hooks/useNow";
import { useSearchParam } from "@/hooks/useSearchParam";
import { useT } from "@/i18n/useT";
import { ControllerLine, Fact, OperatorActionButton } from "../operator-kit";
import {
  operatorFailure,
  useOperatorWrites,
  type OperatorWrites,
} from "../operator-writes";
import { None } from "@/components/ui/none";

/**
 * The words for a failed action. Two of them are this module's own sentinels
 * — thrown where a write would have overwritten something we had not read —
 * and they become catalogue sentences here rather than reaching the toast in
 * English, which no scanner in this project would have seen.
 */
function sentenceFor(error: unknown, t: ReturnType<typeof useT>): string {
  const said = error instanceof Error ? error.message : "";
  if (said === NO_FENCE_VERSION) return t("operators", "fencingVersionUnknown");
  if (said === BACKUP_REFUSED) return t("operators", "backupNotCreated");
  if (said.startsWith("the fenced-instances annotation was not read"))
    return t("operators", "fencingUnknown");
  if (said.startsWith("the whole cluster is fenced"))
    return t("operators", "fencedAllOne");
  return errorToShow(error);
}

export default function CloudNativePgPage() {
  const t = useT();
  const [tab, setTab] = useSearchParam("tab", "clusters");
  const clustersQuery = useClusters();
  const writes = useOperatorWrites(clustersQuery, CLUSTERS_KEY);
  const companions = useCompanions();

  const clusters = useMemo(
    () => byTrouble((clustersQuery.data ?? []).map(readCluster)),
    [clustersQuery.data]
  );
  // The verbs are asked of the Clusters themselves: a reader granted
  // `patch clusters` in one namespace, or on one named Cluster, answers
  // "no" to the wider question, and every button on their own went dead.
  const operator = useOperator(clusters);
  const backups = companions.data?.backups;
  useLayoutEffect(() => {
    const attempts = useBackupAttempts.getState();
    if (!backups?.ok || !attempts.size) return;
    for (const cluster of clusters) {
      const key = backupKey(cluster);
      const entry = attempts.get(key);
      if (
        entry &&
        !entry.observed &&
        containsBackup(backups.items, cluster.namespace, entry.attempt.name)
      )
        rememberBackup(key, entry.attempt, true);
    }
  }, [backups, clusters]);

  if (failedWithNothing(clustersQuery)) {
    return (
      <VendorReadFailure
        title={t("operators", "couldNotReadClusters")}
        error={clustersQuery.error}
        onRetry={() => void clustersQuery.refetch()}
      />
    );
  }

  const tabs: DetailTab[] = [
    {
      id: "clusters",
      label: t("operators", "clustersTab"),
      glyph: viewGlyph(Database),
      mark: troubleMark(
        clusters.map((cluster) => cluster.worst),
        (n) => t("operators", "clustersNeedAttention", { n })
      ),
      content: (
        <ClustersTab
          clusters={clusters}
          loading={clustersQuery.isPending}
          writes={writes}
          companions={companions.data}
          operator={operator.data}
        />
      ),
    },
    {
      id: "backups",
      label: t("operators", "backupsTab"),
      glyph: viewGlyph(Archive),
      mark:
        companions.data?.backups.ok && companions.data.backups.items.length > 0
          ? countMark(companions.data.backups.items.length)
          : undefined,
      content: <BackupsTab companions={companions.data} />,
    },
    {
      id: "poolers",
      label: t("operators", "poolersTab"),
      glyph: viewGlyph(Network),
      mark:
        companions.data?.poolers.ok && companions.data.poolers.items.length > 0
          ? countMark(companions.data.poolers.items.length)
          : undefined,
      content: <PoolersTab companions={companions.data} />,
    },
    {
      id: "operator",
      label: t("operators", "operatorTab"),
      glyph: viewGlyph(Box),
      content: (
        <OperatorTab operator={operator.data} pending={operator.isPending} />
      ),
    },
  ];

  const activeTab = tabs.find((entry) => entry.id === tab) ?? tabs[0];
  return (
    <div className="flex flex-col gap-[22px]">
      <SectionHeader
        title="CloudNativePG"
        count={
          clustersQuery.isPending
            ? undefined
            : t("empty", "acrossEveryNamespace", {
                count: t("readings", "kindCount", {
                  n: clusters.length,
                  kind: "Cluster",
                }),
              })
        }
        description={t("operators", "cnpgPageDescription")}
      />
      <StaleRead read={clustersQuery} label="CloudNativePG" />
      <OperatorStrip operator={operator.data} pending={operator.isPending} />
      <DetailTabs
        tabs={tabs}
        activeTab={tab}
        onTabChange={setTab}
        actions={
          <ShareScreenAction
            screen={{
              scope: null,
              title: `CloudNativePG · ${activeTab?.label ?? ""}`,
              icon:
                activeTab?.id === "clusters"
                  ? Database
                  : activeTab?.id === "backups"
                    ? Archive
                    : activeTab?.id === "poolers"
                      ? Network
                      : Box,
            }}
          />
        }
      />
    </div>
  );
}

/**
 * The operator itself, before its clusters: whether it is running, which
 * version, and whether the reader may act. Each a checked fact, and each
 * with the word "unknown" where the check did not answer.
 */
const sameAction = (a: PgAction | null, b: PgAction) =>
  a !== null &&
  a.id === b.id &&
  a.instance === b.instance &&
  a.label === b.label &&
  a.method?.method === b.method?.method &&
  a.method?.plugin === b.method?.plugin;

export function OperatorStrip({
  operator,
  pending,
}: {
  operator: OperatorInfo | undefined;
  pending: boolean;
}) {
  const t = useT();
  const now = useNow();
  return (
    <div className="grid gap-x-8 gap-y-2 text-xs md:grid-cols-2">
      <Fact label={t("operators", "controllerFact")}>
        {operator ? (
          <ControllerLine
            controller={operator.controller}
            missing={t("operators", "controllerNotFound")}
            known={operator.controllerKnown}
            reason={operator.controllerReason}
          />
        ) : pending ? (
          <ReadingMark words />
        ) : (
          // The read that would say whether a controller runs did not
          // answer; "no Deployment carries the label" would be a claim
          // about a list nobody got.
          <span className={TONE_TEXT.unknown}>
            {t("operators", "deploymentsUnreadable")}
          </span>
        )}
      </Fact>
      <Fact label={t("columns", "version")}>
        {operator?.version ? (
          <span className="font-mono">{operator.version}</span>
        ) : (
          <span className="text-fg-fnt">
            {operator && !operator.controllerKnown
              ? t("operators", "deploymentsUnreadable")
              : t("operators", "versionUnknown")}
          </span>
        )}
        {operator?.version && (
          <span className="ml-2 text-fg-fnt">
            {t("operators", "fromImage")}
          </span>
        )}
      </Fact>
      <Fact label={t("operators", "canActFact")}>
        {operator ? (
          <>
            <span>
              {t("operators", "canPatchClusters")}:{" "}
              {reachWord(
                operator.canPatchClusters,
                operator.patchOn.values(),
                t
              )}
            </span>
            <span className="mx-2 text-fg-fnt">·</span>
            <span>
              {t("operators", "canCreateBackups")}:{" "}
              {reachWord(
                operator.canCreateBackups,
                operator.createIn.values(),
                t
              )}
            </span>
            <span className="ml-2 text-fg-fnt">
              {t("operators", "checkedAgo", {
                ago: formatSince(operator.checkedAt, now),
              })}
            </span>
          </>
        ) : (
          <ReadingMark words />
        )}
      </Fact>
    </div>
  );
}

/** The words behind a finding, from fields the kind actually carries; never invented prose. */
function pgFindingDetail(finding: PgFinding): string | null {
  switch (finding.kind) {
    case "switchover":
    case "failover":
      return finding.reason;
    case "notReady":
    case "archivingFailing":
      return finding.message;
    case "phase":
      return finding.reason ?? finding.phase;
    case "failedInstances":
    case "fenced":
      return finding.names.join(", ");
    default:
      return null;
  }
}

function ClustersTab({
  clusters,
  writes,
  loading,
  companions,
  operator,
}: {
  clusters: PgCluster[];
  writes: OperatorWrites<CustomResourceInfo[]>;
  loading: boolean;
  companions: Companions | undefined;
  operator: OperatorInfo | undefined;
}) {
  const t = useT();
  useShareSection("cloudnativepg-clusters", () => {
    const found = clusters.flatMap((cluster) => {
      if (cluster.worst === null) return [];
      const worst =
        cluster.findings.find((f) => f.severity === cluster.worst) ??
        cluster.findings[0];
      return [
        {
          title: cluster.name,
          detail: worst ? pgFindingDetail(worst) : cluster.phase,
          role: cluster.worst,
          ref: refOf({
            kind: "Cluster",
            name: cluster.name,
            namespace: cluster.namespace,
          }),
        },
      ];
    });
    if (found.length === 0) return null;
    return {
      id: "cloudnativepg-clusters",
      order: ORDER.own,
      title: t("operators", "clustersTab"),
      icon: iconSvg(Database),
      count: found.length,
      body: { type: "findings" as const, items: found },
    };
  });
  if (loading) {
    return <Reading>{t("action", "readingInline")}</Reading>;
  }
  if (clusters.length === 0) {
    return (
      <p className="max-w-[64ch] text-xs text-fg-mut">
        {t("operators", "noClusters")}
      </p>
    );
  }
  return (
    <div>
      {clusters.map((cluster, index) => (
        <ClusterRow
          key={`${writes.scope}:${cluster.uid}`}
          cluster={cluster}
          writes={writes}
          companions={companions}
          operator={operator}
          openByDefault={cluster.worst !== null && index < 3}
          last={index === clusters.length - 1}
        />
      ))}
    </div>
  );
}

const TONE_OF: Record<"err" | "warn" | "none", "err" | "warn" | "ok"> = {
  err: "err",
  warn: "warn",
  none: "ok",
};

// A row can remount while the request is in flight. Writes only keeps the last 50 failures.
type BackupAttempt = {
  name: string;
  context: string;
  started: Date;
  action: PgAction;
  sending: boolean;
  dismiss?: () => void;
};
// Two kubeconfig contexts can reach the same Cluster and start the same backup twice.
const backupKey = (cluster: PgCluster) =>
  JSON.stringify([cluster.namespace, cluster.name, cluster.uid]);
type BackupEntry = { attempt: BackupAttempt; observed: boolean };
const useBackupAttempts = create<ReadonlyMap<string, BackupEntry>>(
  () => new Map()
);

function rememberBackup(
  key: string,
  attempt: BackupAttempt | null,
  observed = false
) {
  const next = new Map(useBackupAttempts.getState());
  const prior = next.get(key);
  if (attempt) {
    const seen = prior?.observed && prior.attempt.name === attempt.name;
    next.set(key, { attempt, observed: observed || !!seen });
  } else next.delete(key);
  useBackupAttempts.setState(next, true);
}

function containsBackup(
  items: CustomResourceInfo[],
  namespace: string,
  name: string
) {
  return items.some(
    (item) => item.namespace === namespace && item.name === name
  );
}

function sameBackupTarget(
  items: CustomResourceInfo[],
  cluster: PgCluster,
  action: PgAction
) {
  const current = items.find(
    (item) =>
      item.namespace === cluster.namespace &&
      item.name === cluster.name &&
      item.uid === cluster.uid
  );
  return (
    !!current &&
    actionsFor(readCluster(current), {
      patchClusters: null,
      createBackups: true,
    }).some((option) => !option.reason && sameAction(action, option))
  );
}

async function checkBackup(
  cluster: PgCluster,
  action: PgAction,
  previous?: BackupAttempt
) {
  const { namespace } = cluster;
  const [backups, clusters, access] = await Promise.allSettled([
    previous
      ? commands.listCustomResources(BACKUPS_CRD, namespace, null, null)
      : null,
    commands.listCustomResources(CLUSTERS_CRD, namespace, null, null),
    askAccess([
      {
        group: GROUP,
        resource: "backups",
        verb: "create",
        namespace,
        name: null,
      },
    ]),
  ]);
  const permission =
    access.status === "fulfilled" ? (access.value[0] ?? null) : null;
  const result = <Code extends string>(code: Code) => ({ code, permission });
  if (backups.status === "rejected") return result("backupListUnread");
  if (
    previous &&
    backups.value &&
    containsBackup(backups.value, namespace, previous.name)
  )
    return result("listed");
  if (clusters.status === "rejected") return result("backupClusterUnread");
  if (!sameBackupTarget(clusters.value, cluster, action))
    return result("backupTargetChanged");
  if (permission === null) return result("backupAccessUnknown");
  return result(permission ? "ready" : "backupCreateDenied");
}

type BackupCheck = Awaited<ReturnType<typeof checkBackup>>;

function BackupDialog({
  cluster,
  action,
  previous,
  observed,
  listed,
  blocked,
  onClose,
  onFinish,
  current,
  onResult,
  onFound,
}: {
  cluster: PgCluster;
  action: PgAction;
  previous?: BackupAttempt;
  observed: boolean;
  listed: boolean;
  blocked:
    | "backupMethodGone"
    | "backupSameMethod"
    | "backupCreateDenied"
    | "backupCheckFailed"
    | null;
  onClose: () => void;
  onFinish: () => void;
  current: (reading?: boolean) => boolean;
  onResult: (result: BackupCheck) => void;
  onFound: () => void;
}) {
  const t = useT();
  const showPath = useShownPath();
  const seen = listed || observed;
  const canSend = !seen && !blocked;
  const gate = useCriticalGate(canSend);
  const [checked, setChecked] = useState(false);
  const [checking, setChecking] = useState(false);
  const [reading, setReading] = useState(false);
  const [lookup, setLookup] = useState<
    "backupNotListed" | "backupListUnread"
  >();
  const [failure, setFailure] =
    useState<Exclude<BackupCheck["code"], "ready" | "listed">>();
  const active = useRef<"read" | "confirm" | null>(null);
  useLayoutEffect(
    () => () => {
      active.current = null;
    },
    []
  );
  useLayoutEffect(() => {
    if ((!canSend || gate.blocked) && active.current === "confirm")
      active.current = null;
  }, [canSend, gate.blocked]);
  if (!canSend && checked) setChecked(false);
  if (!canSend && failure) setFailure(undefined);
  const warning = seen ? null : (blocked ?? failure);
  const lookUp = async () => {
    if (!previous || seen || active.current || !current(true)) return;
    active.current = "read";
    setReading(true);
    setChecked(false);
    setLookup(undefined);
    setFailure(undefined);
    const items = await askAgain(() =>
      commands.listCustomResources(BACKUPS_CRD, cluster.namespace, null, null)
    ).catch(() => null);
    setReading(false);
    if (active.current !== "read") return;
    active.current = null;
    if (!current(true)) return;
    if (items === null) setLookup("backupListUnread");
    else if (containsBackup(items, cluster.namespace, previous.name)) onFound();
    else setLookup("backupNotListed");
  };
  const confirm = async () => {
    if (
      (previous && !checked) ||
      active.current ||
      gate.blocked ||
      !canSend ||
      !current()
    )
      return;
    active.current = "confirm";
    setChecking(true);
    setLookup(undefined);
    setFailure(undefined);
    const result = await askAgain(() => checkBackup(cluster, action, previous));
    setChecking(false);
    setChecked(false);
    if (active.current !== "confirm") return;
    active.current = null;
    if (!current()) return;
    onResult(result);
    if (result.code !== "ready" && result.code !== "listed")
      setFailure(result.code);
  };
  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open) {
          active.current = null;
          onClose();
        }
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {previous
              ? t("operators", "checkPreviousBackup")
              : t("operators", "confirmTitle", {
                  action: t("operators", action.label),
                  target: cluster.name,
                })}
          </AlertDialogTitle>
          {canSend && gate.notice}
          <AlertDialogDescription
            className={cn("wrap-anywhere", previous && "text-warn")}
            aria-live="polite"
          >
            {previous
              ? t(
                  "operators",
                  listed
                    ? "backupListed"
                    : observed
                      ? "backupObserved"
                      : "backupUnconfirmed",
                  {
                    context: showPath(previous.context),
                    name: previous.name,
                    namespace: cluster.namespace,
                  }
                )
              : explain(action, t)}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {warning && (
          <p role="status" className="wrap-anywhere text-xs text-fg-mut">
            {t("operators", warning, {
              method: methodName((previous?.action ?? action).method!),
            })}
          </p>
        )}
        {!seen && lookup && (
          <p role="status" className="text-xs text-fg-mid">
            {t("operators", lookup)}
          </p>
        )}
        {previous && (
          <div className="flex flex-wrap gap-2">
            {!seen && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                pending={reading}
                disabled={checking || blocked === "backupCheckFailed"}
                onClick={() => void lookUp()}
              >
                {t("operators", "backupLookUp")}
              </Button>
            )}
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => {
                active.current = null;
                onFinish();
              }}
            >
              {t(
                "operators",
                warning && warning !== "backupSameMethod"
                  ? "backupFinishCheck"
                  : "backupFound"
              )}
            </Button>
          </div>
        )}
        {previous && canSend && (
          <label className="flex items-center gap-2 text-xs">
            <Checkbox
              disabled={checking || reading}
              checked={checked}
              onCheckedChange={(value) => setChecked(value === true)}
            />
            {t("operators", "backupChecked")}
          </label>
        )}
        {canSend && gate.input}
        <AlertDialogFooter>
          <AlertDialogCancel>{t("action", "cancel")}</AlertDialogCancel>
          <Button
            type="button"
            pending={checking}
            disabled={
              reading || gate.blocked || (!!previous && !checked) || !canSend
            }
            onClick={() => void confirm()}
          >
            {t("operators", "actionBackup")}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function ClusterRow({
  cluster,
  writes,
  companions,
  operator,
  openByDefault,
  last,
}: {
  cluster: PgCluster;
  writes: OperatorWrites<CustomResourceInfo[]>;
  companions: Companions | undefined;
  operator: OperatorInfo | undefined;
  openByDefault: boolean;
  last: boolean;
}) {
  const t = useT();
  const [pending, setPending] = useState<PgAction | null>(null);
  const [busy, setBusy] = useState(false);
  const key = backupKey(cluster);
  const entry = useBackupAttempts((attempts) => attempts.get(key));
  const attempt = entry?.attempt;
  const observed = !!entry?.observed;
  const client = useQueryClient();
  const [opened, setOpened] = useState<BackupAttempt>();
  const previous =
    pending?.id === "backup" && !attempt?.sending && opened === attempt
      ? attempt
      : null;
  const present = (data?: Companions) =>
    !!previous &&
    !!data?.backups.ok &&
    containsBackup(data.backups.items, cluster.namespace, previous.name);
  const listed = present(companions);
  const now = useNow();

  const backups = companions ? backupsOf(cluster, companions.backups) : null;
  const schedules = companions
    ? schedulesOf(cluster, companions.scheduled)
    : null;
  const allowed = allowedOn(operator, cluster);
  const actions = actionsFor(cluster, allowed);
  const available = (action: PgAction) =>
    actions.some((a) => !a.reason && sameAction(action, a));
  const blocked =
    previous && (!writes.known || !writes.session)
      ? "backupCheckFailed"
      : pending?.id === "backup" && allowed.createBackups === false
        ? "backupCreateDenied"
        : !previous
          ? null
          : !available(previous.action)
            ? "backupMethodGone"
            : !sameAction(pending, previous.action)
              ? "backupSameMethod"
              : null;

  if (
    pending &&
    !previous &&
    (!writes.known ||
      (pending.id === "backup" &&
        (!writes.session || attempt?.sending || opened !== attempt)) ||
      (!available(pending) && blocked !== "backupCreateDenied"))
  )
    setPending(null);

  const pick = (next: PgAction) => {
    if (next.id === "backup") {
      attempt?.dismiss?.();
      setOpened(attempt);
    }
    setPending(next);
  };
  const companionsKey = queryKeys.integrationData(
    writes.session?.context ?? null,
    CLUSTERS_KEY[0],
    "companions"
  );
  const found = () => {
    if (
      !previous ||
      useBackupAttempts.getState().get(key)?.attempt !== previous
    )
      return;
    rememberBackup(key, previous, true);
    void client.invalidateQueries({ queryKey: companionsKey, exact: true });
  };
  const stillAvailable = (items: CustomResourceInfo[]) =>
    !!pending && sameBackupTarget(items, cluster, pending);
  const current = (reading = false) => {
    const latest = useBackupAttempts.getState().get(key);
    if (
      latest?.attempt !== opened ||
      !writes.current(
        reading
          ? (items) =>
              items.some(
                (item) =>
                  item.uid === cluster.uid &&
                  item.name === cluster.name &&
                  item.namespace === cluster.namespace
              )
          : stillAvailable
      ) ||
      !writes.session
    ) {
      if (!reading) setPending(null);
      return false;
    }
    if (latest?.observed) return false;
    if (present(client.getQueryData<Companions>(companionsKey))) {
      found();
      return false;
    }
    return true;
  };

  const run = async (action: PgAction, retry?: BackupAttempt) => {
    const backup = action.id === "backup";
    const latest = backup ? useBackupAttempts.getState().get(key) : undefined;
    const prior = latest?.attempt;
    if (
      busy ||
      prior?.sending ||
      (backup && (prior !== opened || prior !== retry)) ||
      (prior &&
        (blocked ||
          listed ||
          latest?.observed ||
          !sameAction(action, prior.action))) ||
      !writes.current(backup ? stillAvailable : undefined) ||
      (backup && !writes.session)
    ) {
      setPending(null);
      return;
    }
    const started = prior?.started ?? new Date();
    const subject = backup
      ? backupSubject(cluster, started.toISOString())
      : undefined;
    const receipt =
      subject && writes.session
        ? {
            name: subject.name,
            context:
              prior?.context ?? withoutCredentials(writes.session.context),
            started,
            action,
          }
        : null;
    if (receipt) rememberBackup(key, { ...receipt, sending: true });
    let accepted = false;
    let unanswered = false;
    let dismiss: (() => void) | undefined;
    setBusy(true);
    try {
      await perform(action, cluster, writes.session, started);
      accepted = true;
      await writes.succeeded(
        t("operators", "actionDone", {
          action: t("operators", action.label),
          cluster: cluster.name,
        })
      );
    } catch (error) {
      const title = t("operators", "actionFailed", {
        action: t("operators", action.label),
        cluster: cluster.name,
      });
      unanswered = toastedUnanswered(
        error,
        `${t("operators", action.label)} · ${cluster.name}`,
        subject,
        (close) => {
          dismiss = close;
        }
      );
      if (!unanswered) {
        recordWriteFailure(title, error);
        toastWriteResult(
          operatorFailure(title, error, t),
          failureOrigin(error),
          {
            ...shownError(
              error,
              backup && errorCode(error) === ERROR_CODES.VALIDATION
                ? t("operators", "backupCheckFailed")
                : sentenceFor(error, t)
            ),
            variant: "destructive",
          }
        );
      }
    } finally {
      if (receipt)
        rememberBackup(
          key,
          accepted
            ? null
            : unanswered
              ? { ...receipt, sending: false, dismiss }
              : prior
                ? { ...prior }
                : null
        );
      setBusy(false);
      setPending(null);
    }
  };

  return (
    <>
      <TroubleRow
        title={cluster.name}
        reference={{
          kind: "Cluster",
          name: cluster.name,
          namespace: cluster.namespace,
          crd: CLUSTERS_CRD,
        }}
        meta={
          <span className="text-fg-fnt">
            {cluster.namespace}
            {cluster.postgresVersion &&
              ` · PostgreSQL ${cluster.postgresVersion}`}
          </span>
        }
        state={{
          text: cluster.phase ?? t("operators", "phaseUnknown"),
          tone: TONE_OF[cluster.worst ?? "none"],
        }}
        openByDefault={openByDefault}
        last={last}
      >
        <div className="flex flex-col gap-3">
          {cluster.findings.length > 0 && (
            <div className="flex flex-col gap-2">
              {cluster.findings.map((finding, i) => (
                <FindingLine
                  key={i}
                  finding={finding}
                  cluster={cluster}
                  now={now}
                />
              ))}
            </div>
          )}
          <div className="grid gap-x-6 gap-y-1.5 text-xs md:grid-cols-2">
            <Fact label={t("operators", "primaryFact")}>
              <span className="font-mono">{cluster.primary ?? <None />}</span>
              {cluster.switchingOver && (
                <span className="ml-2 font-mono text-warn">
                  → {cluster.targetPrimary}
                </span>
              )}
            </Fact>
            <Fact label={t("operators", "readyFact")}>
              {readyWords(cluster, t)}
              {cluster.readyCondition.status === "False" && (
                <span className="ml-2 text-err">
                  {t("operators", "readyConditionFalse")}
                </span>
              )}
            </Fact>
            <Fact label={t("operators", "archivingFact")}>
              {cluster.archiving.status === null ? (
                <span className="text-fg-fnt">
                  {t("operators", "archivingNotDeclared")}
                </span>
              ) : (
                <span
                  className={
                    cluster.archiving.status === "False" ? "text-err" : ""
                  }
                >
                  ContinuousArchiving {cluster.archiving.status}
                  {cluster.archiving.reason && ` · ${cluster.archiving.reason}`}
                  {cluster.archiving.since &&
                    ` · ${formatSince(new Date(cluster.archiving.since).getTime(), now)}`}
                </span>
              )}
            </Fact>
            <Fact label={t("operators", "backupsFact")}>
              <BackupsLine backups={backups} schedules={schedules} now={now} />
            </Fact>
            <Fact label={t("nav", "storage")}>
              {cluster.pvcCount !== null ? `${cluster.pvcCount} × ` : ""}
              {cluster.storage.size ?? <None />}
              {cluster.storage.storageClass &&
                ` ${cluster.storage.storageClass}`}
            </Fact>
            <Fact label={t("operators", "specSeenFact")}>
              <span className="text-fg-fnt">
                {t("operators", "specSeenUnknownCnpg")}
              </span>
            </Fact>
          </div>
          {cluster.instances.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {cluster.instances.map((instance) => (
                <Cell
                  key={instance.name}
                  bad={instance.health === "failed"}
                  warn={instance.fenced !== false}
                  under={[
                    instance.role === "primary"
                      ? "primary"
                      : instance.role === "replica"
                        ? "replica"
                        : null,
                    instance.health === "unknown" ? null : instance.health,
                    instance.fenced === true
                      ? t("operators", "fencedWord")
                      : instance.fenced === null
                        ? t("operators", "fencedUnknownWord")
                        : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                >
                  {instance.name}
                </Cell>
              ))}
            </div>
          )}
          <div className="flex flex-wrap gap-x-3 gap-y-1 text-caption">
            {!cluster.uid?.trim() ? (
              t("action", "writeNeedsUid")
            ) : (
              <>
                {attempt && !attempt.sending && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="text-caption text-warn"
                    disabled={busy}
                    onClick={() => pick(attempt.action)}
                  >
                    {t("operators", "checkPreviousBackup")}
                  </Button>
                )}
                {actions
                  .filter((a) => a.id !== "fence" && a.id !== "unfence")
                  .map((action) => (
                    <OperatorActionButton
                      key={`${action.id}:${action.method ? methodName(action.method) : ""}`}
                      action={action}
                      label={labelOf(
                        action,
                        cluster.backupMethods.length > 1,
                        t
                      )}
                      explained={explain(action, t)}
                      busy={
                        busy ||
                        !writes.known ||
                        (action.id === "backup" &&
                          (!writes.session || !!attempt?.sending))
                      }
                      running={
                        (busy && sameAction(pending, action)) ||
                        (!!attempt?.sending &&
                          sameAction(attempt.action, action))
                      }
                      onPick={pick}
                    />
                  ))}
                {actions
                  .filter((a) => a.id === "fence" || a.id === "unfence")
                  .map((action) => (
                    <OperatorActionButton
                      key={`${action.id}:${action.instance}`}
                      action={action}
                      label={labelOf(action, false, t)}
                      busy={busy || !writes.known}
                      running={busy && sameAction(pending, action)}
                      onPick={setPending}
                    />
                  ))}
              </>
            )}
          </div>
        </div>
      </TroubleRow>
      {pending?.id === "backup" ? (
        <BackupDialog
          observed={observed}
          cluster={cluster}
          action={pending}
          previous={previous ?? undefined}
          listed={listed}
          blocked={blocked}
          onClose={() => setPending(null)}
          onFinish={() => {
            if (
              previous &&
              useBackupAttempts.getState().get(key)?.attempt === previous
            )
              rememberBackup(key, null);
            setPending(null);
          }}
          current={current}
          onFound={found}
          onResult={({ code, permission }) => {
            if (permission !== allowed.createBackups && writes.session)
              void client.invalidateQueries({
                queryKey: queryKeys.integrationData(
                  writes.session.context,
                  CLUSTERS_KEY[0],
                  "operator"
                ),
              });
            if (code === "listed") found();
            if (code === "ready") void run(pending, previous ?? undefined);
          }}
        />
      ) : (
        <ConfirmDialog
          open={pending !== null}
          title={
            pending
              ? t("operators", "confirmTitle", {
                  action: t("operators", pending.label),
                  target: pending.instance ?? cluster.name,
                })
              : ""
          }
          description={pending ? explain(pending, t) : undefined}
          confirmLabel={pending ? t("operators", pending.label) : undefined}
          confirmVariant={pending?.danger ? "destructive" : "default"}
          confirmDisabled={busy}
          onOpenChange={(open) => {
            if (!open) setPending(null);
          }}
          onConfirm={() => pending && void run(pending)}
        />
      )}
    </>
  );
}

function FindingLine({
  finding,
  cluster,
  now,
}: {
  finding: PgFinding;
  cluster: PgCluster;
  now: number;
}) {
  const t = useT();
  switch (finding.kind) {
    case "notReady":
      return (
        <Finding
          tone="err"
          title={t("operators", "findingNotReady")}
          verbatim={finding.message}
        />
      );
    case "archivingFailing":
      return (
        <Finding
          tone="err"
          title={t("operators", "findingArchivingFailing", {
            ago: finding.since
              ? formatSince(new Date(finding.since).getTime(), now)
              : "?",
          })}
          verbatim={finding.message}
        />
      );
    case "failedInstances":
      return (
        <Finding
          tone="err"
          title={t("operators", "findingFailedInstances", {
            names: finding.names.join(", "),
          })}
        />
      );
    case "switchover":
      return (
        <Finding
          tone="warn"
          title={t("operators", "findingSwitchover", {
            from: cluster.primary ?? "?",
            to: cluster.targetPrimary ?? "?",
          })}
          verbatim={finding.reason}
        />
      );
    case "fenced":
      return (
        <Finding
          tone="warn"
          title={t("operators", "findingFenced", {
            names: finding.names.join(", "),
          })}
        >
          {t("operators", "fencedExplained")}
        </Finding>
      );
    case "fencedUnknown":
      return (
        <Finding tone="warn" title={t("operators", "findingFencedUnknown")}>
          {t("operators", "fencingUnknown")}
        </Finding>
      );
    case "hibernated":
      return (
        <Finding tone="warn" title={t("operators", "findingHibernated")}>
          {t("operators", "hibernatedExplained")}
        </Finding>
      );
    case "phase":
      return (
        <Finding tone="warn" title={finding.phase} verbatim={finding.reason} />
      );
    case "failover":
      return (
        <Finding
          tone="err"
          title={t("operators", "findingFailover", {
            from: cluster.primary ?? "?",
          })}
          verbatim={finding.reason}
        >
          {t("operators", "failoverExplained")}
        </Finding>
      );
    case "phaseUnwritten":
      return (
        <Finding tone="warn" title={t("operators", "findingPhaseUnwritten")}>
          {t("operators", "phaseUnwrittenExplained")}
        </Finding>
      );
    default:
      // The switch is the whole map from finding to words. A kind with no
      // arm used to render nothing at all, silently — this makes the
      // compiler refuse a new one until it has been given words.
      return exhausted(finding);
  }
}

/** A `never` the compiler checks; unreachable, so it says nothing on screen. */
function exhausted(_: never): null {
  return null;
}

function BackupsLine({
  backups,
  schedules,
  now,
}: {
  backups: ReturnType<typeof backupsOf> | null;
  schedules: ReturnType<typeof schedulesOf> | null;
  now: number;
}) {
  const t = useT();
  if (backups === null) {
    return <ReadingMark words />;
  }
  if (backups.state === "unknown") {
    return (
      <span className="text-warn" title={backups.reason ?? undefined}>
        {t("operators", "backupsUnknown")}
      </span>
    );
  }
  const schedule = schedules?.[0];
  return (
    <span>
      {backups.state === "none"
        ? t("operators", "backupsNone")
        : backups.lastCompletedAt
          ? t("operators", "backupsLastCompleted", {
              ago: formatSince(
                new Date(backups.lastCompletedAt).getTime(),
                now
              ),
              n: backups.total,
            })
          : t("operators", "backupsNoneCompleted", { n: backups.total })}
      {backups.lastPhase === "failed" && backups.lastError && (
        <span className="ml-2 text-err">{backups.lastError}</span>
      )}
      {schedule && (
        <span className="ml-2 text-fg-fnt">
          · {schedule.name} {schedule.schedule ?? ""}
          {schedule.suspended ? ` (${t("operators", "suspendedWord")})` : ""}
        </span>
      )}
      {schedules === null && (
        <span className="ml-2 text-warn">
          {t("operators", "schedulesUnknown")}
        </span>
      )}
    </span>
  );
}

function BackupsTab({ companions }: { companions: Companions | undefined }) {
  const t = useT();
  useShareSection("cloudnativepg-backups", () => backupsSection(companions, t));
  if (!companions) {
    return <Reading>{t("action", "readingInline")}</Reading>;
  }
  if (!companions.backups.ok) {
    return (
      <Finding
        tone="warn"
        title={t("operators", "backupsUnknown")}
        verbatim={companions.backups.reason}
      />
    );
  }
  const backups = [...companions.backups.items].sort((a, b) =>
    String(b.createdAt ?? "").localeCompare(String(a.createdAt ?? ""))
  );
  return (
    <div className="flex flex-col gap-3">
      {backups.length === 0 ? (
        <p className="text-xs text-fg-mut">
          {t("operators", "noBackupObjects")}
        </p>
      ) : (
        <ul className="divide-y divide-hair text-xs">
          {backups.map((backup) => (
            <BackupLine key={backup.uid} backup={backup} />
          ))}
        </ul>
      )}
      <p className="text-caption text-fg-fnt">
        <Link
          {...crdInstancesLink(BACKUPS_CRD)}
          className="text-info hover:underline"
        >
          {t("operators", "allBackupObjects")}
        </Link>
      </p>
    </div>
  );
}

function BackupLine({ backup }: { backup: CustomResourceInfo }) {
  const t = useT();
  const phase = getValueByPath(backup, "status.phase");
  const error = getValueByPath(backup, "status.error");
  return (
    <li className="flex flex-wrap items-baseline gap-x-3 py-1.5">
      <Link
        {...objectLink({
          kind: "Backup",
          name: backup.name,
          namespace: backup.namespace,
          crd: BACKUPS_CRD,
        })!}
        className="font-mono text-fg hover:underline"
      >
        {backup.name}
      </Link>
      <span className="text-fg-fnt">
        {String(getValueByPath(backup, "spec.cluster.name") ?? "")}
      </span>
      <span className={cn(phase === "failed" && "text-err")}>
        {typeof phase === "string" ? phase : <None />}
      </span>
      <span className="text-fg-fnt">{formatAge(backup.createdAt, t)}</span>
      {typeof error === "string" && error && (
        <span className="font-mono text-caption text-err">{error}</span>
      )}
    </li>
  );
}

function PoolersTab({ companions }: { companions: Companions | undefined }) {
  const t = useT();
  if (!companions) {
    return <Reading>{t("action", "readingInline")}</Reading>;
  }
  if (!companions.poolers.ok) {
    return (
      <Finding
        tone="warn"
        title={t("operators", "poolersUnknown")}
        verbatim={companions.poolers.reason}
      />
    );
  }
  const poolers = companions.poolers.items.map(readPooler);
  if (poolers.length === 0) {
    return <p className="text-xs text-fg-mut">{t("operators", "noPoolers")}</p>;
  }
  return (
    <ul className="divide-y divide-hair text-xs">
      {poolers.map((pooler) => (
        <li
          key={`${pooler.namespace}/${pooler.name}`}
          className="flex flex-wrap items-baseline gap-x-3 py-1.5"
        >
          <Link
            {...objectLink({
              kind: "Pooler",
              name: pooler.name,
              namespace: pooler.namespace,
              crd: POOLERS_CRD,
            })!}
            className="font-mono text-fg hover:underline"
          >
            {pooler.name}
          </Link>
          <span className="text-fg-fnt">
            {pooler.namespace} · {pooler.cluster}
          </span>
          <span>
            {pooler.type ?? <None />}
            {pooler.poolMode && ` · pgbouncer ${pooler.poolMode}`}
            {pooler.instances !== null && ` · ${pooler.instances}`}
          </span>
        </li>
      ))}
    </ul>
  );
}

function OperatorTab({
  operator,
  pending,
}: {
  operator: OperatorInfo | undefined;
  /** The read has not answered yet, which is not the same as answering no. */
  pending: boolean;
}) {
  const t = useT();
  useShareSection("cloudnativepg-operator", () => {
    const found = [
      ...(operator?.controller &&
      operator.controller.ready < operator.controller.desired
        ? [
            {
              title: operator.controller.name,
              detail: t("count", "ofTotalReady", {
                n: operator.controller.ready,
                total: operator.controller.desired,
              }),
              role: "err" as const,
              ref: refOf({
                kind: "Deployment",
                name: operator.controller.name,
                namespace: operator.controller.namespace,
              }),
            },
          ]
        : []),
      ...(operator && !operator.controllerKnown
        ? [
            {
              title: t("operators", "deploymentsUnreadable"),
              detail: operator.controllerReason,
              role: "warn" as const,
            },
          ]
        : operator && !operator.controller
          ? [
              {
                title: t("operators", "controllerNotFound"),
                detail: null,
                role: "warn" as const,
              },
            ]
          : []),
    ];
    if (found.length === 0) return null;
    return {
      id: "cloudnativepg-operator",
      order: ORDER.own,
      title: t("operators", "operatorTab"),
      icon: iconSvg(Box),
      count: found.length,
      body: { type: "findings" as const, items: found },
    };
  });
  return (
    <div className="flex max-w-[64ch] flex-col gap-3 text-xs text-fg-mut">
      <p>{t("operators", "cnpgOperatorExplained")}</p>
      {pending ? (
        <ReadingMark words />
      ) : operator?.controller ? (
        <p>
          <Link
            {...objectLink(
              {
                kind: ResourceType.Deployment,
                name: operator.controller.name,
                namespace: operator.controller.namespace,
              },
              { tab: "logs" }
            )!}
            className="text-info hover:underline"
          >
            {t("operators", "operatorLogs")}
          </Link>
        </p>
      ) : operator && !operator.controllerKnown ? (
        <p
          className={TONE_TEXT.unknown}
          title={operator.controllerReason ?? undefined}
        >
          {t("operators", "deploymentsUnreadable")}
        </p>
      ) : (
        <p className="text-warn">{t("operators", "controllerNotFound")}</p>
      )}
    </div>
  );
}
