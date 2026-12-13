import { useState } from "react";
import type { UseMutationResult } from "@tanstack/react-query";
import { RefreshCw, TriangleAlert } from "lucide-react";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { useHoldWriteToasts } from "@/lib/write-hold";
import { FailureSlot } from "./FailureSlot";
import { Button } from "@/components/ui/button";
import { RouteLink } from "@/components/ui/route-link";
import { ReasonedAction } from "@/components/object/detail-blocks";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useCriticalGate } from "@/hooks/useCriticalGate";
import { parts } from "@/i18n/parts";
import { useT } from "@/i18n/useT";
import type { DeliveryIntercept } from "@/lib/delivery";
import { objectLink } from "@/lib/links";
import { restartWords, type Readiness } from "@/lib/restart-plan";
import { TONE_TEXT } from "@/lib/tone";
import { cn } from "@/lib/utils";
import type { RolloutPlan } from "@/generated/types";
import { DeliveryInterceptBody } from "../-delivery/delivery-intercept";
import { qualified } from "../-peek/peek-actions";
import { guardedOf, noteDenied, useDenied } from "@/lib/access";

export interface RestartDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  kind: string;
  name: string;
  namespace: string | null;
  /** Undefined until the workload is read; the dialog then says the general case. */
  plan: RolloutPlan | undefined;
  intercept: DeliveryIntercept | null;
  /** The pods ready now, as the workload was last read; absent where it was not. */
  readiness?: Readiness | null;
  busy: boolean;
  /** What the last write answered, drawn under the description. */
  error?: unknown;
  onConfirm: () => void;
}

/**
 * A rolling restart, asked once with what it will do in numbers. No typed
 * name: that is Delete's, and a restart is undone by the next one. Cancel
 * holds focus, so a stray Enter restarts nothing.
 */
export function RestartDialog({
  open,
  onOpenChange,
  kind,
  name,
  namespace,
  plan,
  intercept,
  readiness,
  busy,
  error,
  onConfirm,
}: RestartDialogProps) {
  const t = useT();
  useHoldWriteToasts(busy);
  const gate = useCriticalGate(open);
  const words = restartWords(plan, name, t);
  const subject = `${kind} ${qualified(name, namespace)}`;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <form
          className="contents"
          onSubmit={(event) => {
            event.preventDefault();
            if (busy || gate.blocked) return;
            onConfirm();
          }}
        >
          <DialogHeader>
            <DialogTitle>
              {t("action", "restartSubjectTitle", { subject })}
            </DialogTitle>
            {gate.notice}
            <DialogDescription
              className={cn(
                "flex items-baseline gap-1.5 text-xs",
                TONE_TEXT[words.tone]
              )}
            >
              <RefreshCw
                className="h-3 w-3 flex-none self-center"
                aria-hidden="true"
              />
              <span data-testid="restart-plan">{words.text}</span>
            </DialogDescription>
          </DialogHeader>
          {readiness &&
            readiness.desired > 0 &&
            readiness.ready < readiness.desired && (
              <Alert variant="warn">
                <TriangleAlert aria-hidden="true" />
                <AlertDescription>
                  {parts(
                    t("action", "restartWhileUnready", {
                      ready: readiness.ready,
                      desired: readiness.desired,
                    }),
                    {
                      pods: (
                        <span onClick={() => onOpenChange(false)}>
                          <RouteLink
                            {...objectLink(
                              { kind, name, namespace },
                              { tab: "pods" }
                            )!}
                            className="text-info hover:underline"
                          >
                            {t("action", "restartSeeWhy")}
                          </RouteLink>
                        </span>
                      ),
                    }
                  )}
                </AlertDescription>
              </Alert>
            )}
          <FailureSlot error={error} busy={busy} />
          {intercept && <DeliveryInterceptBody intercept={intercept} />}
          {gate.input}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={busy}
              data-autofocus
            >
              {t("action", "cancel")}
            </Button>
            <Button type="submit" pending={busy} disabled={gate.blocked}>
              {intercept?.confirmLabel ?? t("action", "restart")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/**
 * A detail page's Restart: the button and the dialog it opens. Nothing
 * restarts on the click itself.
 */
export function RestartAction({
  mutation,
  expectedUid,
  ...dialog
}: Omit<
  RestartDialogProps,
  "open" | "onOpenChange" | "busy" | "error" | "onConfirm"
> & {
  expectedUid: string | undefined;
  mutation: UseMutationResult<void, Error, string | undefined>;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const guarded = guardedOf(dialog.kind, dialog.namespace, dialog.name);
  const denied = useDenied(guarded).patch;
  return (
    <>
      <ReasonedAction
        label={t("action", "restart")}
        icon={RefreshCw}
        onClick={() => {
          mutation.reset();
          setOpen(true);
        }}
        busy={mutation.isPending}
        reason={denied}
      />
      <RestartDialog
        {...dialog}
        open={open}
        onOpenChange={setOpen}
        busy={mutation.isPending}
        error={mutation.isError ? mutation.error : null}
        onConfirm={() =>
          mutation.mutate(expectedUid, {
            onSuccess: () => setOpen(false),
            onError: (error) => noteDenied("patch", guarded, error),
          })
        }
      />
    </>
  );
}
