/**
 * Everything the app can *do* to one object, and every dialog that does it.
 *
 * `peek-actions.ts` already answers which actions a kind has and why one of
 * them cannot run — a question about Kubernetes, testable without a DOM. This
 * is the layer under it: the mutations, the four dialogs, the two
 * confirmations, and the invalidation that keeps the list behind them honest.
 *
 * It is a hook rather than a component because it now has two callers with
 * nothing else in common. The peek panel draws these as a row of buttons in
 * its header; a table row draws them as a menu. Both owe the same
 * confirmations, the same delivery warning and the same "why this is greyed
 * out" sentence, and a second copy of any of those is how one surface starts
 * telling the reader an edit is safe while the other says it will be reverted.
 *
 * **Mount it once per surface, never per row.** It holds two queries and four
 * mutations; a table that instantiated it per row would open five hundred
 * subscriptions to draw one page. `planPeekActions` is pure and cheap and is
 * what a row should call to decide whether it has a menu at all.
 */

import { useCallback, useState, type ReactNode } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useMutation, useQueryClient } from "@tanstack/react-query";

import { DebugNodeDialog, DebugPodDialog } from "../-debug";
import {
  PortForwardDialog,
  type ForwardTarget,
} from "@/components/port-forward/PortForwardDialog";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DeletionDialog } from "./DeleteAction";
import { useClusterInfo } from "@/hooks";
import { useConnections } from "@/hooks/useConnections";
import { currentConnection } from "@/lib/refusals";
import { requiredUid, uidIn } from "@/hooks/useReadUid";
import { useCritical } from "@/hooks/useCritical";
import { useDeliveryIntercept } from "../-delivery/useDelivery";
import { lifetimeContainers } from "@/lib/container-sequence";
import { podForwardPorts } from "@/lib/port-forward";
import { deliveryOfKind } from "@/lib/delivery";
import { scaleWarnings } from "@/lib/governance";
import { readinessOf, restartedWords } from "@/lib/restart-plan";
import { objectLink } from "@/lib/links";
import { useClusterStore } from "@/stores/clusterStore";
import { useShellAskStore } from "@/stores/shellAskStore";
import type { ResourceKind } from "@/lib/resource-registry";
import type {
  DebugResult,
  DeploymentInfo,
  PodInfo,
  RolloutPlan,
  ServiceInfo,
  StatefulSetDetailInfo,
} from "@/generated/types";

import { DeliveryRetry } from "./action-warnings";
import type { ScaleRequest } from "./ScaleControl";
import { ScaleDialog } from "./ScaleDialog";
import { useOpening } from "./use-opening";
import { RestartDialog } from "./RestartDialog";
import {
  deleteCommandFor,
  peekMutationKeys,
  planPeekActions,
  qualified,
  reachableContainer,
  restartCommandFor,
  restartNeedsAsking,
  restartRollsOut,
  scaleCommandFor,
  warned,
  type PeekActionId,
  type PeekActionPlan,
} from "../-peek/peek-actions";
import { useAsk } from "./useAsk";
import { useServiceForwardBackend } from "./useServiceForwardBackend";
import {
  guardedOf,
  noteDenied,
  useDenied,
  useNodeDebugDenied,
  useNodeDebugNamespace,
  usePodDenied,
} from "@/lib/access";
import { askableKind } from "@/lib/tell-me-when";
import { useT } from "@/i18n/useT";
import { toastWriteError } from "@/lib/toast-error";
import { toast } from "@/components/ui/use-toast";

/** Whatever the surface fetched, seen only as the count the dialog seeds from. */
type ScalableInfo = DeploymentInfo | StatefulSetDetailInfo;

export interface ObjectActions {
  plan: PeekActionPlan;
  busy: Partial<Record<PeekActionId, boolean>>;
  run: (id: PeekActionId) => void;
  /** Opens the delete confirmation; holds still, unlike `run`. */
  askDelete: () => void;
  /** Mount once, wherever the caller renders. Nothing draws without it. */
  dialogs: ReactNode;
}

export interface ObjectActionsOptions {
  /**
   * The registry's kind, resolved with its group; `null` for anything else,
   * which is offered nothing. A bare name would take Knative's `Service` for
   * a core one and run that kind's delete on it.
   */
  kind: ResourceKind | null;
  name: string;
  namespace: string | null;
  /** The object itself, where the surface has it. Undefined narrows nothing. */
  detail: unknown;
  expectedUid?: string;
  detailRead?: Parameters<typeof useDeliveryIntercept>[1];
  /** Called once a delete lands: the peek closes on it, a table row does not. */
  onGone?: () => void;
}

export function useObjectActions({
  kind: registryKind,
  name,
  namespace,
  detail,
  expectedUid,
  detailRead,
  onGone,
}: ObjectActionsOptions): ObjectActions {
  const t = useT();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { data: clusterInfo } = useClusterInfo();
  const critical = useCritical();
  const criticalActive = critical.critical && !!critical.context;

  // Every table below misses on "", so an unknown kind plans and runs nothing.
  const kind: string = registryKind ?? "";
  const pod = kind === "Pod" ? (detail as PodInfo | undefined) : undefined;
  const service =
    kind === "Service" ? (detail as ServiceInfo | undefined) : undefined;

  // Every surface carrying these controls owes the same warning. A dialog that
  // said an edit would be reverted in one place and not the other would teach
  // the reader that silence means "safe" — which is the belief this whole
  // feature exists to prevent.
  const intercept = useDeliveryIntercept(
    deliveryOfKind(
      kind,
      detail as
        | {
            name: string;
            namespace?: string | null;
            labels?: Record<string, string>;
            annotations?: Record<string, string>;
          }
        | undefined
    ),
    detailRead
  );

  const [dialog, setDialog] = useState<
    "debug" | "portForward" | "scale" | null
  >(null);
  const [confirming, setConfirming] = useState<
    "delete" | "restart" | "rolling" | "managedRestart" | null
  >(null);
  // Every command here goes to the window's cluster, so a dialog opened on
  // one cluster is closed, not carried, when the window moves to another.
  const cluster = useClusterStore((state) => state.currentContext);
  const subject = JSON.stringify([
    cluster,
    currentConnection(),
    kind,
    namespace,
    name,
  ]);
  const readUid = uidIn(detail);
  const uid = expectedUid ?? readUid;
  const replaced = !!expectedUid && !!readUid && expectedUid !== readUid;
  const [openedOn, setOpenedOn] = useState<{
    subject: string;
    uid?: string;
  } | null>(null);
  if (!dialog && !confirming) {
    if (openedOn) setOpenedOn(null);
  } else if (
    !name ||
    replaced ||
    (openedOn && (openedOn.subject !== subject || openedOn.uid !== uid))
  ) {
    setDialog(null);
    setConfirming(null);
  } else if (!openedOn) {
    setOpenedOn({ subject, uid });
  }

  // Asked for only once the dialog is open — a neighbourhood read on every row
  // somebody arrows past would be six lists per keystroke, and the query key
  // is the page's, so an already-open Deployment answers from cache.
  const governance = useConnections(kind, name, namespace, dialog === "scale");

  const backend = useServiceForwardBackend(service, namespace, name);

  const invalidate = () => {
    for (const queryKey of peekMutationKeys(kind)) {
      queryClient.invalidateQueries({ queryKey });
    }
  };

  const guarded = name ? guardedOf(kind, namespace, name) : null;
  const denied = useDenied(guarded);
  const podDenied = usePodDenied(
    kind === "Pod" || kind === "Service" ? namespace : null,
    kind === "Pod" ? name : (backend.backend?.podName ?? null)
  );
  const debugNamespace = useNodeDebugNamespace();
  const nodeDebugDenied = useNodeDebugDenied(
    kind === "Node" ? debugNamespace : null
  );
  const verbOf = {
    delete: "delete",
    scale: "patch",
    restart: kind === "Pod" ? "delete" : "patch",
  } as const;

  const failed = (verb: "restart" | "delete" | "scale") => (error: unknown) => {
    noteDenied(verbOf[verb], guarded, error);
    toastWriteError(
      t("action", "couldNotDo", {
        action: t("action", verb).toLowerCase(),
        name,
      }),
      error,
      [t("action", verb), kind, namespace ? `${namespace}/${name}` : name]
        .filter(Boolean)
        .join(" · ")
    );
  };

  const asking = useAsk();
  const askTarget = (() => {
    const askable = askableKind(kind);
    return askable ? { kind: askable, namespace, name } : null;
  })();

  /**
   * The object's generation as the panel last read it, or `null` where the
   * detail has not loaded — which is the honest answer, and the one
   * `acknowledged` already handles.
   */
  const generationOf = (object: unknown): number | null => {
    if (!object || typeof object !== "object") return null;
    const value = (object as { generation?: number | null }).generation;
    return typeof value === "number" ? value : null;
  };

  const restart = useMutation({
    mutationFn: async (selected: string | undefined) => {
      // The same table the offer came from, so the button and the command
      // cannot name different kinds.
      const roll = restartCommandFor(kind);
      if (!roll) return;
      await roll(name, namespace, requiredUid(selected, t));
    },
    onSuccess: () => {
      invalidate();
      setConfirming(null);
      toast(
        restartedWords(
          (detail as { rolloutPlan?: RolloutPlan } | undefined)?.rolloutPlan,
          kind,
          name,
          t
        )
      );
      // Every rolled workload is followed to its answer, not just the one
      // kind that could be rolled when this was written — the detail pages
      // follow all three, and a peek that did not would answer differently
      // for the same click. A restarted pod is the exception because it is
      // a deletion: the pod that replaces it is a different object.
      if (askTarget && kind !== "Pod") {
        asking.ask(askTarget, {
          action: "restart",
          replicas: null,
          // The generation the panel already had. Without it `acknowledged`
          // has only "did I see it unsettled" to go on, and a rollout that
          // is already finished by the first watch event — a small one, or
          // one with nothing to roll — is never recognised as this click's,
          // so the watch times out on a restart that worked.
          generationBefore: generationOf(detail),
        });
      }
    },
    onError: failed("restart"),
  });

  const remove = useMutation({
    mutationFn: (selected: string | undefined) => {
      const command = deleteCommandFor(kind);
      if (!command) throw new Error(`No delete command for ${kind}`);
      return command(name, namespace, requiredUid(selected, t));
    },
    onSuccess: () => {
      invalidate();
      setConfirming(null);
      toast({
        title: t("action", "kindDeletionRequested", { kind }),
        description: name,
      });
      onGone?.();
    },
    onError: failed("delete"),
  });

  const scaleCommand = scaleCommandFor(kind);

  const scale = useMutation({
    mutationFn: ({ replicas, expectedUid }: ScaleRequest) => {
      if (!scaleCommand) throw new Error(`No scale command for ${kind}`);
      return scaleCommand(
        name,
        replicas,
        namespace,
        requiredUid(expectedUid, t)
      );
    },
    onSuccess: (_, { replicas }) => {
      invalidate();
      setDialog(null);
      toast({
        title: t("action", "kindScaled", { kind }),
        description: t("action", "kindScaledDetail", {
          kind,
          name,
          n: replicas,
        }),
      });
    },
    onError: failed("scale"),
  });

  const plan = planPeekActions(kind, detail, t, {
    watching: askTarget ? asking.watching(askTarget) : false,
    backend: backend.backend,
    backendPending: backend.backendPending,
    backendError: backend.backendError,
    denied: {
      delete: denied[verbOf.delete],
      scale: denied[verbOf.scale],
      restart: denied[verbOf.restart],
      debug:
        kind === "Pod"
          ? podDenied.debug
          : kind === "Node"
            ? nodeDebugDenied
            : undefined,
      shell: podDenied.shell,
      portForward: podDenied.portForward,
    },
  });

  const scaleOpening = useOpening(dialog === "scale");
  const busy: Partial<Record<PeekActionId, boolean>> = {
    scale: scaleOpening.opening,
    restart: restart.isPending,
    delete: remove.isPending,
    portForward: !!service && backend.fetching,
  };

  const openShell = () => {
    const container =
      reachableContainer(pod) ?? (pod ? lifetimeContainers(pod)[0] : undefined);
    if (!pod || !container || !namespace) return;
    useShellAskStore.getState().askFor({
      namespace,
      pod: name,
      uid: pod.uid,
      container: container.name,
    });
    navigate({
      ...objectLink({ kind: "Pod", name, namespace })!,
      search: { shell: container.name },
    });
  };

  const handleDebugStart = (result: DebugResult) => {
    setDialog(null);
    if (!result.isNewPod && pod)
      useShellAskStore.getState().askFor({
        namespace: result.namespace,
        pod: result.podName,
        uid: pod.uid,
        container: result.containerName,
      });
    navigate({
      ...objectLink({
        kind: "Pod",
        name: result.podName,
        namespace: result.namespace,
      })!,
      ...(result.isNewPod ? {} : { search: { shell: result.containerName } }),
    });
  };

  const askDelete = useCallback(() => setConfirming("delete"), []);

  const run = (id: PeekActionId) => {
    if (!name || replaced) return;
    switch (id) {
      case "shell":
        return openShell();
      case "debug":
        return setDialog("debug");
      case "portForward":
        return setDialog("portForward");
      case "scale":
        return scaleOpening.begin(() => setDialog("scale"));
      case "restart":
        // A pod's restart is its deletion, owned or not.
        if (kind === "Pod") return setConfirming("restart");
        if (restartRollsOut(kind)) return setConfirming("rolling");
        // A managed restart is reversible, but it still asks when a delivery
        // controller would undo it or the cluster is marked critical — the
        // same rule the page applies, so the two surfaces cannot disagree
        // about the same click.
        return restartNeedsAsking(intercept("Restart") !== null, criticalActive)
          ? setConfirming("managedRestart")
          : restart.mutate(uid);
      case "delete":
        return askDelete();
      case "tell":
        if (!askTarget) return;
        return asking.watching(askTarget)
          ? asking.stop(askTarget)
          : asking.ask(askTarget);
    }
  };

  const forward: ForwardTarget | null =
    service && namespace
      ? {
          kind: "Service",
          name: service.name,
          namespace,
          ports: service.ports.map((port) => ({
            port: port.port,
            name: port.name,
            protocol: port.protocol,
          })),
        }
      : pod
        ? {
            kind: "Pod",
            name: pod.name,
            namespace: pod.namespace,
            ports: podForwardPorts(pod),
          }
        : null;

  const dialogs = (
    <>
      {asking.dialog}
      {pod && (
        <DebugPodDialog
          key={pod.uid}
          expectedUid={pod.uid}
          open={dialog === "debug"}
          onOpenChange={(open) => setDialog(open ? "debug" : null)}
          podName={pod.name}
          namespace={pod.namespace}
          containers={lifetimeContainers(pod).map(
            (container) => container.name
          )}
          kubernetesVersion={clusterInfo?.git_version}
          onDebugStart={handleDebugStart}
        />
      )}

      {kind === "Node" && (
        <DebugNodeDialog
          key={uid}
          expectedUid={uid}
          open={dialog === "debug"}
          onOpenChange={(open) => setDialog(open ? "debug" : null)}
          nodeName={name}
          onDebugStart={handleDebugStart}
        />
      )}

      {forward && (
        <PortForwardDialog
          open={dialog === "portForward"}
          onOpenChange={(open) => setDialog(open ? "portForward" : null)}
          target={forward}
        />
      )}

      {scaleCommand && (
        <ScaleDialog
          open={dialog === "scale"}
          onOpenChange={(open) => {
            if (open) scale.reset();
            setDialog(open ? "scale" : null);
          }}
          kind={kind}
          name={name}
          namespace={namespace}
          current={(detail as ScalableInfo | undefined)?.replicas.desired}
          busy={scale.isPending}
          error={scale.isError ? scale.error : null}
          warnings={scaleWarnings(governance, intercept("Scale"), t)}
          reading={governance.isPending && governance.fetchStatus !== "idle"}
          onSubmit={(replicas) =>
            scale.mutate({ replicas, expectedUid: openedOn?.uid })
          }
        />
      )}

      <DeletionDialog
        open={confirming === "delete"}
        onOpenChange={(open) => setConfirming(open ? "delete" : null)}
        kind={kind}
        name={name}
        namespace={namespace}
        detail={detail}
        expectedUid={openedOn?.uid}
        intercept={intercept("Delete")}
        busy={remove.isPending}
        onConfirm={() => remove.mutateAsync(openedOn?.uid)}
      />

      {kind === "Pod" && (
        <DeletionDialog
          restart
          open={confirming === "restart"}
          onOpenChange={(open) => setConfirming(open ? "restart" : null)}
          kind={kind}
          name={name}
          namespace={namespace}
          detail={detail}
          expectedUid={openedOn?.uid}
          intercept={intercept("Restart")}
          busy={restart.isPending}
          onConfirm={() => restart.mutateAsync(openedOn?.uid)}
        />
      )}

      {restartRollsOut(kind) && (
        <RestartDialog
          open={confirming === "rolling"}
          onOpenChange={(open) => {
            if (open) restart.reset();
            setConfirming(open ? "rolling" : null);
          }}
          kind={kind}
          name={name}
          namespace={namespace}
          plan={
            (detail as { rolloutPlan?: RolloutPlan } | undefined)?.rolloutPlan
          }
          readiness={readinessOf(detail)}
          intercept={intercept("Restart")}
          busy={restart.isPending}
          error={restart.isError ? restart.error : null}
          onConfirm={() => restart.mutate(openedOn?.uid)}
        />
      )}

      {/* A reversible restart has no object-name gate of its own, so this only
          ever opens on a critical cluster, where the ConfirmDialog grows the
          typed-name gate itself. Warned like the others where a controller
          would also undo it. */}
      <ConfirmDialog
        open={confirming === "managedRestart"}
        onOpenChange={(open) => setConfirming(open ? "managedRestart" : null)}
        title={t("action", "restartSubjectTitle", {
          subject: `${kind} ${qualified(name, namespace)}`,
        })}
        description={warned("", intercept("Restart")).trim() || undefined}
        confirmLabel={t("action", "restart")}
        confirmVariant="destructive"
        confirmDisabled={restart.isPending}
        onConfirm={() => restart.mutate(openedOn?.uid)}
      >
        <DeliveryRetry check={intercept("Restart")?.check} />
      </ConfirmDialog>
    </>
  );

  return { plan, busy, run, askDelete, dialogs };
}
