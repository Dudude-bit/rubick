import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  Bell,
  BellRing,
  MoreHorizontal,
  Network,
  Pencil,
  Play,
  Plus,
  Square,
  Trash2,
  Unlink,
  X,
} from "lucide-react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Spinner } from "@/components/ui/spinner";
import { Reading } from "@/components/ui/states";
import { Unknown } from "@/components/ui/unknown";
import { useToast } from "@/components/ui/use-toast";
import { PortForwardConfigDialog } from "./PortForwardConfigDialog";
import { ResourceRef } from "@/components/object/ResourceRef";
import { ResourceType } from "@/lib/resource-registry";
import { useClusterStore } from "@/stores/clusterStore";
import {
  forwardKey,
  usePortForwardStore,
  type FailedForward,
  type PortForwardConfig,
  type PortForwardSession,
  type PortForwardStatus,
} from "@/stores/portForwardStore";
import { forwardNoteWords, localPortProblem } from "@/lib/port-forward";
import type { ForwardVia } from "@/generated/types";
import { cn } from "@/lib/utils";
import {
  ACTIVITY_ROW,
  ActivityAction,
  ActivityEmpty,
  ActivityGroup,
} from "./primitives";
import { useAsk } from "../../-object/useAsk";
import { useT } from "@/i18n/useT";
import { toastWriteError } from "@/lib/toast-error";
import { entryOf } from "@/lib/named";

/** `undefined` is closed, `null` is the new-config form. */
type Editing = PortForwardConfig | null | undefined;

/**
 * One running forward.
 *
 * `namesCluster` follows the scope-tab rule: the cluster's name is spent
 * only where it discriminates. Inside the current context every row shares
 * it and the panel header has just said it; in the elsewhere group it is the
 * whole point of the row. The pod stops being a link there too — the route
 * would resolve against the cluster the reader is in, which is a different
 * pod with the same name, or none.
 */
function SessionRow({
  session,
  status,
  isBusy,
  onStop,
  namesCluster = false,
  watched,
  onWatch,
}: {
  session: PortForwardSession;
  status: PortForwardStatus | undefined;
  isBusy: boolean;
  onStop: () => void;
  namesCluster?: boolean;
  /** Absent on a row whose cluster this is not: its events never arrive here. */
  watched?: boolean;
  onWatch?: () => void;
}) {
  const t = useT();
  // A connection that gave up; the forward itself is still listening.
  const isTroubled =
    status?.status === "error" || status?.status === "reconnecting";
  const note =
    isTroubled || status?.status === "moved"
      ? forwardNoteWords(status?.note, t)
      : null;

  return (
    <div className={ACTIVITY_ROW}>
      <span
        aria-hidden="true"
        className={cn(
          "h-1.5 w-1.5 flex-none rounded-full",
          isTroubled ? "bg-warn" : "bg-ok"
        )}
      />
      <span className="min-w-0 flex-1">
        <span className="block truncate">
          {/* The panel's whole job is telling you what is running and against
              what; the target was the one thing in it you could not get to. */}
          {namesCluster ? (
            session.pod
          ) : (
            <ResourceRef
              kind={ResourceType.Pod}
              name={session.pod}
              namespace={session.namespace}
              showKind={false}
            />
          )}
        </span>
        <span className="block truncate font-mono text-caption text-fg-fnt">
          {namesCluster && `${session.context} · `}
          {session.namespace} · :{session.localPort} → :{session.remotePort}
          {status?.status === "reconnecting" &&
            ` · ${t("activity", "reconnectingInline")}`}
        </span>
        <Via via={session.via} />
        {note && (
          <span
            className={cn(
              "block truncate text-caption",
              isTroubled ? "text-warn" : "text-fg-mut"
            )}
          >
            {note}
          </span>
        )}
      </span>
      {onWatch && (
        <ActivityAction
          aria-label={
            watched ? t("tell", "stopAsking") : t("tell", "askForward")
          }
          aria-pressed={watched}
          onClick={onWatch}
          className={cn(watched && "text-fg")}
        >
          {watched ? (
            <BellRing className="h-3.5 w-3.5" />
          ) : (
            <Bell className="h-3.5 w-3.5" />
          )}
        </ActivityAction>
      )}
      <ActivityAction
        aria-label={t("activity", "stopForwarding", { pod: session.pod })}
        onClick={onStop}
        disabled={isBusy}
      >
        {isBusy ? <Spinner size="xs" /> : <Square className="h-3.5 w-3.5" />}
      </ActivityAction>
    </div>
  );
}

/** " · via Deployment api", where the forward follows something past its pod. */
/** What the forward was opened through, on a line of its own so a narrow panel cuts the name, not the word. */
function Via({ via }: { via: ForwardVia }) {
  const t = useT();
  if (via.kind === "pod") return null;
  const kind = via.kind === "service" ? "Service" : via.ownerKind;
  const words = t("activity", "viaInline", { kind, name: via.name });
  return (
    <span
      className="block truncate font-mono text-caption text-fg-fnt"
      title={words}
    >
      {words}
    </span>
  );
}

/**
 * A forward that ended on its own: its port is closed, and the row stays,
 * in the error tone with the reason, until it is dismissed. Disappearing
 * would read the same as a forward somebody stopped.
 */
function FailedRow({
  failed,
  onDismiss,
  namesCluster,
}: {
  failed: FailedForward;
  onDismiss: () => void;
  namesCluster: boolean;
}) {
  const t = useT();
  const { session } = failed;
  return (
    <div className={ACTIVITY_ROW}>
      <Unlink
        aria-hidden="true"
        className="h-3 w-3 flex-none self-start text-err"
      />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-fg-mid">{session.pod}</span>
        <span className="block truncate font-mono text-caption text-fg-fnt">
          {namesCluster && `${session.context} · `}
          {session.namespace} · :{session.localPort} → :{session.remotePort}
        </span>
        <Via via={session.via} />
        <span className="block text-caption text-err">
          {forwardNoteWords(failed.note, t) ?? t("cluster", "failedInline")}
        </span>
      </span>
      <ActivityAction
        aria-label={t("activity", "dismissForward", { pod: session.pod })}
        onClick={onDismiss}
      >
        <X className="h-3.5 w-3.5" />
      </ActivityAction>
    </div>
  );
}

/**
 * Everything about a port forward, in the panel that owns running things.
 *
 * Settings used to keep a second copy of this list — the same forward with
 * two homes that could disagree, one of them on a page about preferences.
 * A forward is a process, so the list lives here, and the editing that
 * only the Settings copy could do came with it.
 */
export function PortForwardsTab() {
  const t = useT();
  const { toast } = useToast();
  const currentContext = useClusterStore((state) => state.currentContext);
  const configs = usePortForwardStore((state) => state.configs);
  const sessions = usePortForwardStore((state) => state.sessions);
  const statusBySession = usePortForwardStore((state) => state.statusBySession);
  const failed = usePortForwardStore((state) => state.failed);
  const dismiss = usePortForwardStore((state) => state.dismiss);
  const configsLoaded = usePortForwardStore((state) => state.configsLoaded);
  const refreshConfigs = usePortForwardStore((state) => state.refreshConfigs);
  const startConfig = usePortForwardStore((state) => state.startConfig);
  const stopSession = usePortForwardStore((state) => state.stopSession);
  const removeConfig = usePortForwardStore((state) => state.removeConfig);
  const startAllForContext = usePortForwardStore(
    (state) => state.startAllForContext
  );

  const [busyIds, setBusyIds] = useState<Set<string>>(new Set());
  const asking = useAsk();
  const [editing, setEditing] = useState<Editing>(undefined);
  const [startingAll, setStartingAll] = useState(false);
  const [deleting, setDeleting] = useState<PortForwardConfig | null>(null);

  const [loadFailure, setLoadFailure] = useState<{ error: unknown } | null>(
    null
  );
  const loadConfigs = useCallback(
    () =>
      refreshConfigs().then(
        () => setLoadFailure(null),
        (error: unknown) => setLoadFailure({ error })
      ),
    [refreshConfigs]
  );
  useEffect(() => {
    if (!configsLoaded) void loadConfigs();
  }, [configsLoaded, loadConfigs]);

  const contextConfigs = useMemo(
    () => configs.filter((config) => config.context === currentContext),
    [configs, currentContext]
  );

  const sessionByKey = useMemo(
    () => new Map(sessions.map((session) => [forwardKey(session), session])),
    [sessions]
  );

  // A forward is a process, and one started against another cluster is still
  // running and still holding a local port — deleting it from the list would
  // be the panel lying about what is on the machine. So it is separated
  // rather than dropped, the way the scope tabs name a cluster only where
  // the name is what tells two rows apart.
  const [contextSessions, otherSessions] = useMemo(
    () => [
      sessions.filter((session) => session.context === currentContext),
      sessions.filter((session) => session.context !== currentContext),
    ],
    [sessions, currentContext]
  );

  const idleCount = useMemo(
    () =>
      contextConfigs.filter((config) => !sessionByKey.has(forwardKey(config)))
        .length,
    [contextConfigs, sessionByKey]
  );

  const withBusy = async (id: string, run: () => Promise<unknown>) => {
    setBusyIds((prev) => new Set(prev).add(id));
    try {
      await run();
    } finally {
      setBusyIds((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
    }
  };

  const handleStart = (configId: string) =>
    withBusy(configId, async () => {
      try {
        await startConfig(configId);
      } catch (error) {
        const config = configs.find((item) => item.id === configId);
        const problem = config
          ? localPortProblem(
              error,
              config.localPort,
              new Set(sessions.map((session) => session.localPort)),
              t
            )
          : null;
        if (problem) {
          toast({
            title: t("activity", "startForwardFailed"),
            description: problem.says,
            variant: "destructive",
          });
        } else {
          toastWriteError(t("activity", "startForwardFailed"), error);
        }
      }
    });

  const handleStop = (sessionId: string) =>
    withBusy(sessionId, async () => {
      try {
        await stopSession(sessionId);
      } catch (error) {
        toastWriteError(t("activity", "stopForwardFailed"), error);
      }
    });

  const handleDelete = (config: PortForwardConfig) =>
    withBusy(config.id, () => removeConfig(config.id));

  const handleStartAll = async () => {
    if (!currentContext) return;
    setStartingAll(true);
    try {
      const result = await startAllForContext(currentContext);
      toast({
        title: t("activity", "startedForwards"),
        description: t("activity", "startedForwardsDetail", {
          started: result.started,
          skipped: result.skipped,
          failed: result.failed,
        }),
      });
    } catch (error) {
      toastWriteError(t("activity", "startAllFailed"), error);
    } finally {
      setStartingAll(false);
    }
  };

  if (!currentContext) {
    return (
      <ActivityEmpty
        icon={AlertCircle}
        title={t("activity", "connectToManageForwards")}
      />
    );
  }

  return (
    <div className="pb-3">
      {asking.dialog}
      {contextSessions.length > 0 && (
        <ActivityGroup
          title={t("activity", "running")}
          count={contextSessions.length}
        >
          {contextSessions.map((session) => {
            const target = {
              kind: "PortForward" as const,
              namespace: session.namespace,
              name: session.pod,
              sessionId: session.id,
            };
            const watched = asking.watching(target);
            return (
              <SessionRow
                key={session.id}
                session={session}
                status={entryOf(statusBySession, session.id)}
                isBusy={busyIds.has(session.id)}
                onStop={() => handleStop(session.id)}
                watched={watched}
                onWatch={() =>
                  watched ? asking.stop(target) : asking.ask(target)
                }
              />
            );
          })}
        </ActivityGroup>
      )}

      {failed.length > 0 && (
        <ActivityGroup
          title={t("activity", "failedForwards")}
          count={failed.length}
        >
          {failed.map((item) => (
            <FailedRow
              key={item.session.id}
              failed={item}
              onDismiss={() => dismiss(item.session.id)}
              namesCluster={item.session.context !== currentContext}
            />
          ))}
        </ActivityGroup>
      )}

      {otherSessions.length > 0 && (
        <ActivityGroup
          title={t("activity", "runningElsewhere")}
          count={otherSessions.length}
        >
          {otherSessions.map((session) => (
            <SessionRow
              key={session.id}
              session={session}
              status={entryOf(statusBySession, session.id)}
              isBusy={busyIds.has(session.id)}
              onStop={() => handleStop(session.id)}
              namesCluster
            />
          ))}
        </ActivityGroup>
      )}

      <ActivityGroup
        title={t("activity", "saved")}
        count={configsLoaded ? contextConfigs.length : undefined}
        action={
          configsLoaded && (
            <span className="flex items-center gap-0.5">
              {idleCount > 1 && (
                <ActivityAction onClick={handleStartAll} disabled={startingAll}>
                  <Play className="h-3 w-3" />
                  {startingAll
                    ? t("action", "starting")
                    : t("activity", "startAll")}
                </ActivityAction>
              )}
              <ActivityAction onClick={() => setEditing(null)}>
                <Plus className="h-3 w-3" />
                {t("activity", "new")}
              </ActivityAction>
            </span>
          )
        }
      >
        {!configsLoaded ? (
          loadFailure ? (
            <div className="p-3">
              <Unknown
                question={t("activity", "forwardsUnread")}
                error={loadFailure.error}
                onRetry={loadConfigs}
              />
            </div>
          ) : (
            <Reading className="justify-center py-10">
              {t("action", "reading")}
            </Reading>
          )
        ) : contextConfigs.length === 0 ? (
          // Saved configs are filtered to the current context, so a forward
          // saved against another cluster is not gone — it is just not here,
          // and "none saved" said otherwise. The New button is a foot away
          // in this group's own header, so the hint spends its words on the
          // scope instead of naming it again.
          <ActivityEmpty
            icon={Network}
            title={t("activity", "noForwardsSaved", {
              context: currentContext,
            })}
            hint={
              configs.length > 0
                ? t("activity", "forwardsSavedElsewhere", { n: configs.length })
                : t("activity", "forwardSavedHint")
            }
          />
        ) : (
          contextConfigs.map((config) => {
            const activeSession = sessionByKey.get(forwardKey(config));
            const isBusy = busyIds.has(config.id);

            return (
              <div key={config.id} className={ACTIVITY_ROW}>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-fg-mid">
                    {config.name}
                    {config.autoStart && (
                      <span className="ml-1.5 text-caption text-fg-fnt">
                        {t("activity", "autoStart")}
                      </span>
                    )}
                  </span>
                  <span className="block truncate font-mono text-caption text-fg-fnt">
                    <ResourceRef
                      kind={ResourceType.Pod}
                      name={config.pod}
                      namespace={config.namespace}
                      showKind={false}
                    />{" "}
                    · :{config.localPort} → :{config.remotePort}
                  </span>
                </span>
                <ActivityAction
                  aria-label={
                    activeSession
                      ? t("activity", "stopNamed", { name: config.name })
                      : t("activity", "startNamed", { name: config.name })
                  }
                  onClick={() =>
                    activeSession
                      ? handleStop(activeSession.id)
                      : handleStart(config.id)
                  }
                  disabled={isBusy}
                >
                  {isBusy ? (
                    <Spinner size="xs" />
                  ) : activeSession ? (
                    <Square className="h-3.5 w-3.5" />
                  ) : (
                    <Play className="h-3.5 w-3.5" />
                  )}
                </ActivityAction>
                {/* Editing and deleting are rare next to start and stop, so
                    they sit behind one affordance instead of widening every
                    row by two buttons. */}
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <ActivityAction
                      aria-label={t("activity", "moreActionsFor", {
                        name: config.name,
                      })}
                    >
                      <MoreHorizontal className="h-3.5 w-3.5" />
                    </ActivityAction>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem onSelect={() => setEditing(config)}>
                      <Pencil className="mr-2 h-3.5 w-3.5" />
                      {t("action", "edit")}
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      className="text-err"
                      onSelect={() => setDeleting(config)}
                    >
                      <Trash2 className="mr-2 h-3.5 w-3.5" />
                      {t("action", "delete")}
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            );
          })
        )}
      </ActivityGroup>

      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => !open && setDeleting(null)}
        title={t("activity", "deleteForwardTitle", {
          name: deleting?.name ?? "",
        })}
        description={t("activity", "deleteForwardBody")}
        confirmLabel={t("action", "delete")}
        confirmVariant="destructive"
        onConfirm={() => deleting && handleDelete(deleting)}
      />

      {editing !== undefined && (
        <PortForwardConfigDialog
          context={currentContext}
          config={editing ?? undefined}
          onClose={() => setEditing(undefined)}
        />
      )}
    </div>
  );
}
