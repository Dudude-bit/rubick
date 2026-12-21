import { useEffect, useState, type ReactNode } from "react";
import {
  useMutation,
  useMutationState,
  useQueryClient,
} from "@tanstack/react-query";

import { DrainDialog } from "./drain-dialog";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useToast } from "@/components/ui/use-toast";
import { useAsk } from "../../../-object/useAsk";
import { useCritical } from "@/hooks/useCritical";
import {
  canStartDrain,
  canWatchDrain,
  drainKey,
  drainOf,
  forgetDrain,
  onDrainFinished,
  startDrain,
  stopDrainByKey,
  useDrainStore,
} from "@/stores/drainStore";
import { useClusterStore } from "@/stores/clusterStore";
import { refreshNodes } from "@/hooks/useDrainEndings";
import { entryOf } from "@/lib/named";
import { commands } from "@/lib/commands";
import { queryKeys } from "@/lib/query-keys";
import { listQueryFor, ResourceType } from "@/lib/resource-registry";
import { useT } from "@/i18n/useT";
import { toastWriteError, toastWriteResult } from "@/lib/toast-error";
import { commandOrigin, knownOrigin, type Origin } from "@/lib/command-origin";
import { guardedOf, noteDenied, useDenied, useRowDenial } from "@/lib/access";

interface Change {
  action: "cordon" | "uncordon";
  context: string;
  sessionId: string;
  node: string;
  origin: Origin;
}

export interface NodeActions {
  cordon: (node: string) => unknown;
  uncordon: (node: string) => unknown;
  /** Opens the drain dialog; the drain itself starts from there. */
  drain: (node: string) => void;
  /** Whether a cordon or an uncordon this window sent is still unanswered for `node`. */
  pending: (node: string) => boolean;
  /** Whether a drain this window started is still running on `node`. */
  draining: (node: string) => boolean;
  /** Why the cluster will not let this user cordon, uncordon or drain `node`. */
  denied: (node: string) => string | undefined;
  /** Mount once beside the surface; the dialog outlives any row. */
  dialogs: ReactNode;
}

/**
 * Cordon, uncordon and drain, for the list and the page alike.
 *
 * One hook rather than two copies: the list had these first, and a page
 * that grew its own would be the second reader of a drain's state, with a
 * report that could disagree with the row's.
 */
export function useNodeActions(asked: string | null): NodeActions {
  const t = useT();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const asking = useAsk();
  // The page asks about its node; a list learns of a row from its menu or a try.
  useDenied(asked ? guardedOf(ResourceType.Node, null, asked) : null);
  const rowDenied = useRowDenial(listQueryFor(ResourceType.Node), "patch");

  const current = (change: Change) =>
    canStartDrain(change.context, change.sessionId);
  const blocked = () => toast({ title: t("action", "nodeChangeNotSent") });
  const changing = useMutationState({
    filters: { mutationKey: queryKeys.nodeScheduling(), status: "pending" },
    select: (mutation) => mutation.state.variables as Change,
  });
  const scheduling = useMutation({
    mutationKey: queryKeys.nodeScheduling(),
    mutationFn: async (change: Change) => {
      if (!current(change)) return false;
      const { action, context, sessionId, node } = change;
      if (action === "cordon")
        await commands.cordonNode(context, node, sessionId);
      else await commands.uncordonNode(context, node, sessionId);
      return true;
    },
    onSuccess: (sent, change) => {
      if (!sent) {
        blocked();
        return;
      }
      refreshNodes(queryClient, change.context, change.sessionId);
      const cordon = change.action === "cordon";
      toastWriteResult(
        t("action", cordon ? "nodeCordoned" : "nodeUncordoned"),
        knownOrigin(change.origin),
        {
          description: t(
            "action",
            cordon ? "nodeCordonedDetail" : "nodeUncordonedDetail",
            { name: change.node }
          ),
        }
      );
    },
    onError: (error, change) => {
      const { action, node } = change;
      const subject = { group: "", kind: "Node", name: node, namespace: null };
      if (action === "cordon")
        toastWriteError(
          t("action", "cordonFailed", { node }),
          error,
          t("action", action),
          subject
        );
      else
        toastWriteError(
          t("action", "uncordonFailed", { node }),
          error,
          t("action", action),
          subject
        );
      if (current(change))
        noteDenied("patch", guardedOf(ResourceType.Node, null, node), error);
    },
  });

  const [open, setOpen] = useState<{
    context: string;
    node: string;
    sessionId: string | null;
    key: string;
  } | null>(null);
  // Cordon and uncordon fire straight from a list row. On a critical cluster
  // they are still a change to that cluster, so they route through the
  // typed-name gate the ConfirmDialog carries; elsewhere they stay one-click.
  const critical = useCritical();
  const criticalActive = critical.critical && !!critical.context;
  const [pendingSchedulable, setPendingSchedulable] = useState<Change | null>(
    null
  );

  // A drain is not a mutation: it outlives its own command call, this
  // dialog and this page. The store holds every one the window started; this
  // hook only owns which node's dialog is open.
  const context = useClusterStore((s) => s.currentContext) ?? "";
  const sessionId = useClusterStore((s) => s.sessionId);
  const connected = useClusterStore((s) => s.isConnected);
  const checking = useClusterStore((s) => s.checkingEntries.includes(context));
  if (
    pendingSchedulable &&
    (!connected ||
      pendingSchedulable.context !== context ||
      pendingSchedulable.sessionId !== sessionId)
  )
    setPendingSchedulable(null);
  const schedule = (action: Change["action"], node: string) => {
    if (!sessionId || !canStartDrain(context, sessionId)) {
      blocked();
      return;
    }
    const change = {
      action,
      context,
      node,
      sessionId,
      origin: commandOrigin(),
    };
    if (criticalActive) setPendingSchedulable(change);
    else scheduling.mutate(change);
  };
  const drains = useDrainStore((s) => s.drains);
  const shown = open?.key ?? null;
  const previous = useDrainStore((s) =>
    shown ? entryOf(s.detached, shown) : undefined
  );
  const state = (shown && entryOf(drains, shown)) || { phase: "idle" as const };
  const moved =
    open && (open.context !== context || open.sessionId !== sessionId);
  if (moved && state.phase === "idle") setOpen(null);
  useEffect(() => {
    useDrainStore.setState({ shown });
    // A node that emptied has nothing left to read, so its dialog gets out
    // of the way of the toast that says so.
    const off = onDrainFinished((result) => {
      if (
        result.phase === "done" &&
        result.outcome === "drained" &&
        result.key !== null &&
        result.key === shown &&
        canStartDrain(result.context, result.sessionId) &&
        entryOf(useDrainStore.getState().detached, result.key) === undefined
      )
        setOpen(null);
    });
    return () => {
      off();
      useDrainStore.setState({ shown: null });
    };
  }, [shown]);

  const dialogs = (
    <>
      {asking.dialog}
      <ConfirmDialog
        key={pendingSchedulable?.sessionId}
        open={pendingSchedulable !== null}
        confirmDisabled={checking}
        description={
          checking ? t("action", "checkingNodeConnection") : undefined
        }
        onOpenChange={(next) => {
          if (!next)
            setPendingSchedulable((was) =>
              was === pendingSchedulable ? null : was
            );
        }}
        title={
          pendingSchedulable
            ? t(
                "action",
                pendingSchedulable.action === "cordon"
                  ? "cordonNamed"
                  : "uncordonNamed",
                { name: pendingSchedulable.node }
              )
            : ""
        }
        confirmLabel={t(
          "action",
          pendingSchedulable?.action === "uncordon" ? "uncordon" : "cordon"
        )}
        confirmVariant="destructive"
        onConfirm={() => {
          if (!pendingSchedulable || !current(pendingSchedulable)) return;
          return scheduling.mutateAsync(pendingSchedulable);
        }}
      />
      <DrainDialog
        node={open?.node ?? null}
        onItsPage={open !== null && open.node === asked}
        previous={
          previous !== undefined && open
            ? t("action", "previousDrain", {
                context: previous,
                name: open.node,
              })
            : undefined
        }
        blocked={
          !sessionId || !connected
            ? t("action", "drainNoSession")
            : checking
              ? t("action", "drainChecking")
              : undefined
        }
        state={state}
        onOpenChange={(next) => {
          if (next) return;
          setOpen(null);
          // A running drain keeps running when its window is closed; the
          // panel says so. Only a finished one is cleared, so that reopening
          // the row does not reread an old report.
          if (shown) forgetDrain(shown);
        }}
        onConfirm={(node, { tellMeWhen, ...choices }) => {
          if (!open || !canStartDrain(open.context, open.sessionId)) return;
          void startDrain(
            open.context,
            node,
            {
              ignoreDaemonsets: true,
              ...choices,
            },
            open.sessionId,
            tellMeWhen
              ? (drainId) =>
                  asking.ask(
                    {
                      kind: "Node",
                      namespace: null,
                      name: node,
                      sessionId: drainId,
                    },
                    undefined,
                    () => canWatchDrain(open.key, drainId)
                  )
              : undefined
          );
        }}
        onCancelDrain={() => {
          if (shown) void stopDrainByKey(shown);
        }}
      />
    </>
  );

  return {
    cordon: (node) => schedule("cordon", node),
    uncordon: (node) => schedule("uncordon", node),
    pending: (node) =>
      changing.some(
        (change) => change.node === node && change.sessionId === sessionId
      ),
    // Each node has its own drain, so reopening one shows what is running
    // on it and never another node's report.
    drain: (node) =>
      setOpen({
        context,
        node,
        sessionId,
        key: drainKey(context, node, sessionId),
      }),
    draining: (node) => {
      const { phase } = drainOf(drains, context, node);
      return phase === "starting" || phase === "running";
    },
    denied: (node) => rowDenied({ name: node }),
    dialogs,
  };
}
