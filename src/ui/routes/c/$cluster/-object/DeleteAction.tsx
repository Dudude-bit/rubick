import type { UseMutationResult } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import { useState } from "react";

import {
  describeDeletion,
  describePodRestart,
  podRestartAction,
  warned,
} from "../-peek/peek-actions";
import { DeliveryRetry } from "./action-warnings";
import { CascadePreview } from "./CascadePreview";
import type { ServedResource } from "./served";
import { ReasonedAction } from "@/components/object/detail-blocks";
import {
  DangerousConfirmDialog,
  type DeletionStatus,
} from "@/components/ui/dangerous-confirm-dialog";
import { commands } from "@/lib/commands";
import { ERROR_CODES, structuredErrorCode } from "@/lib/error-utils";
import { getApiVersion } from "@/lib/resource-registry";
import { useClusterStore } from "@/stores/clusterStore";
import type { DeliveryIntercept } from "@/lib/delivery";
import type { PodInfo } from "@/generated/types";
import { uidIn } from "@/hooks/useReadUid";
import { useT } from "@/i18n/useT";
import { guardedOf, noteDenied, useDenied, type Guarded } from "@/lib/access";

/**
 * The one confirmation for taking an object away: the name typed, what a
 * delivery controller will do about it, what replaces it and what goes with
 * it. A pod's restart is a deletion, so it asks here too.
 */
export function DeletionDialog({
  open,
  onOpenChange,
  kind,
  name,
  namespace,
  detail,
  intercept,
  served,
  expectedUid,
  restart = false,
  busy = false,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  kind: string;
  name: string;
  namespace?: string | null;
  detail?: unknown;
  expectedUid?: string;
  intercept: DeliveryIntercept | null;
  served?: ServedResource | null;
  restart?: boolean;
  busy?: boolean;
  /** Returns the write's promise, which holds the dialog open until it answers. */
  onConfirm: () => unknown;
}) {
  const t = useT();
  const context = useClusterStore((s) => s.currentContext);
  const uid = expectedUid ?? uidIn(detail);
  const version =
    detail &&
    typeof detail === "object" &&
    "apiVersion" in detail &&
    typeof detail.apiVersion === "string"
      ? detail.apiVersion
      : null;
  const checkDeletion = async (): Promise<DeletionStatus> => {
    if (
      !uid ||
      !context ||
      useClusterStore.getState().currentContext !== context ||
      (served && !version)
    )
      return "unknown";
    try {
      const current = await commands.getObjectMetadata(
        kind,
        version ?? getApiVersion(kind),
        name,
        namespace ?? null
      );
      if (useClusterStore.getState().currentContext !== context || !current.uid)
        return "unknown";
      if (current.uid !== uid) return "replaced";
      return current.deleting ? "deleting" : "present";
    } catch (error) {
      // Only a structured missing-object response is proof. A failed
      // discovery or a refusal must never make Delete available again.
      return useClusterStore.getState().currentContext === context &&
        structuredErrorCode(error) === ERROR_CODES.NOT_FOUND
        ? "gone"
        : "unknown";
    }
  };
  const copy = restart
    ? describePodRestart(name, namespace ?? null, detail, t)
    : describeDeletion(kind, name, namespace ?? null, detail, t);

  return (
    <DangerousConfirmDialog
      key={context}
      checkDeletion={checkDeletion}
      open={open}
      onOpenChange={onOpenChange}
      title={copy.title}
      description={warned(copy.description, intercept)}
      details={
        open ? (
          <>
            <DeliveryRetry check={intercept?.check} />
            <CascadePreview
              kind={kind}
              name={name}
              namespace={namespace}
              served={served}
            />
          </>
        ) : null
      }
      confirmationText={name}
      confirmationPlaceholder={t("action", "typeNamePlaceholder")}
      confirmLabel={t("action", restart ? "restart" : "delete")}
      isLoading={busy}
      onConfirm={onConfirm}
    />
  );
}

/**
 * A detail page's Delete, or a pod page's Restart: the same confirmation the
 * peek asks for. Nothing is deleted on the click itself.
 */
export function DeleteAction({
  kind,
  name,
  namespace,
  detail,
  intercept,
  mutation,
  served,
  disabled,
  restart = false,
}: {
  kind: string;
  name: string;
  namespace?: string | null;
  detail?: unknown;
  intercept: DeliveryIntercept | null;
  mutation: UseMutationResult<void, Error, string | undefined> | null;
  served?: ServedResource | null;
  disabled?: boolean;
  restart?: boolean;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const guarded: Guarded | null = served
    ? {
        group: served.group,
        resource: served.plural,
        namespace: namespace ?? null,
        name,
      }
    : guardedOf(kind, namespace ?? null, name);
  const denied = useDenied(guarded).delete;
  if (!mutation) return null;
  const action = restart
    ? podRestartAction(detail as PodInfo | undefined, t)
    : { label: t("action", "delete"), icon: Trash2 };

  return (
    <>
      <ReasonedAction
        label={action.label}
        icon={action.icon}
        onClick={() => setOpen(true)}
        disabled={disabled}
        busy={mutation.isPending}
        reason={denied}
      />
      <DeletionDialog
        open={open}
        onOpenChange={setOpen}
        kind={kind}
        name={name}
        namespace={namespace}
        detail={detail}
        intercept={intercept}
        served={served}
        restart={restart}
        busy={mutation.isPending}
        onConfirm={() =>
          mutation.mutateAsync(uidIn(detail)).catch((error: unknown) => {
            noteDenied("delete", guarded, error);
            throw error;
          })
        }
      />
    </>
  );
}
