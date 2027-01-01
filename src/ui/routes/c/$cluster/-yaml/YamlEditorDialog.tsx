import { displayWithheld } from "@/lib/withheld";
/**
 * The editor, and the one interception the app was still missing.
 *
 * Applying an edited manifest is the most powerful write here — it replaces
 * the whole object, not one field — and it was the last control that stayed
 * silent when a delivery controller was going to undo it. That silence stopped
 * being neutral the moment Scale, Restart and Delete started speaking: a
 * reader who has been told twice that the app warns about this reasonably
 * reads the third dialog's quiet as "and this one is safe".
 *
 * Three rules, taken from the controls that already do it:
 *
 * - **It does not block, it tells.** Applying over a delivered object during
 *   an incident is legitimate; doing it believing it will stick is not.
 * - **The ordinary case is untouched.** An object nothing delivers gets the
 *   confirmation it has always had, with the same word on the button.
 * - **No new dialog.** The warning lands inside the confirmation that was
 *   already there, in the same component every other warning is drawn with.
 */

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useDeferredValue,
} from "react";
import { skipToken, useQuery } from "@tanstack/react-query";
import { commands } from "@/lib/commands";
import type { Applied, ApplyOutcome, DryRunDocument } from "@/generated/types";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { ScrollArea } from "@/components/ui/scroll-area";
import { TextSkeleton } from "@/components/ui/skeleton";
import { useToast } from "@/components/ui/use-toast";
import { useCopyToClipboard } from "@/hooks/useCopyToClipboard";
import { Spinner } from "@/components/ui/spinner";
import { ActionWarnings } from "../-object/action-warnings";
import { DeliveryMarks } from "../-delivery/delivery";
import { useConnections } from "@/hooks/useConnections";
import { checkedIntercept, useDelivery } from "../-delivery/useDelivery";
import { applyWarnings } from "@/lib/governance";
import {
  changesReplicaCount,
  deliveryOfManifest,
  liveReplicaMove,
  withheldKeysIn,
} from "./manifest-reads";
import { useClusterStore } from "@/stores/clusterStore";
import {
  editorSession,
  hasUnsavedYaml,
  rejectYamlBinding,
  useYamlEditorStore,
  yamlEditorReady,
  type ResultShown,
} from "@/stores/yamlEditorStore";
import { useAsk } from "../-object/useAsk";
import { followApply, rolloutOf, targetOf } from "./apply-receipt";
import { AlertTriangle, Play, FileCheck } from "lucide-react";
import {
  ERROR_CODES,
  errorCode,
  errorToShow,
  isUnanswered,
  structuredErrorCode,
} from "@/lib/error-utils";
import { toastWriteError, toastWriteResult } from "@/lib/toast-error";
import { appliedAddress, applyError } from "@/lib/apply-error";
import {
  commandOrigin,
  fromCommand,
  onOrigin,
  type OwnerCheck,
} from "@/lib/command-origin";
import { recordWriteFailure } from "@/stores/writeLogStore";
import { queryKeys } from "@/lib/query-keys";
import { withoutCredentials } from "@/lib/redact";
import { shownError, shownPath, useShownPath } from "@/lib/hide-paths";
import { credentialsExpired, confirmExpiry } from "@/lib/credentials";
import { currentConnection } from "@/lib/refusals";

import { YamlEditor } from "./YamlEditor";
import { YamlEditorToolbar } from "./YamlEditorToolbar";
import { noteDenied, useEditDenied } from "@/lib/access";
import { ReasonTip } from "@/components/object/detail-blocks";
import { cn } from "@/lib/utils";
import { YamlDiffViewer } from "./YamlDiffViewer";
import { YamlResultDisplay } from "./YamlResultDisplay";
import { WithheldCopies } from "./WithheldCopies";
import { useCriticalGate } from "@/hooks/useCriticalGate";
import { useT, type T } from "@/i18n/useT";

const APPLY_LINE: Record<
  ApplyOutcome["says"],
  | "applyDocApplied"
  | "applyDocRefused"
  | "applyDocUnverified"
  | "applyDocUnanswered"
  | "applyDocNotSent"
> = {
  applied: "applyDocApplied",
  refused: "applyDocRefused",
  unverified: "applyDocUnverified",
  unanswered: "applyDocUnanswered",
  notSent: "applyDocNotSent",
};

/**
 * An apply's answer as the result block draws it: a line per document, the
 * ones that went in apart from the rest. An apply stops at the first document
 * that did not go in, so that document's answer is the verdict.
 */
function applyShown(applied: Applied, t: T, show = shownPath): ResultShown {
  const lines = (stored: boolean) =>
    applied.documents
      .filter((doc) => (doc.outcome.says === "applied") === stored)
      .map((doc) =>
        t("action", APPLY_LINE[doc.outcome.says], {
          id: appliedAddress(doc.subject) ?? show(doc.id),
          said:
            "said" in doc.outcome
              ? shownError(doc.outcome, doc.outcome.said, false).description
              : "",
        })
      )
      .join("\n");
  const some = (says: ApplyOutcome["says"]) =>
    applied.documents.some((doc) => doc.outcome.says === says);
  return {
    receipt: applied,
    verdict: some("unanswered")
      ? "unanswered"
      : applied.documents.every((doc) => doc.outcome.says === "applied")
        ? "ok"
        : "failed",
    stdout: lines(true),
    stderr: lines(false),
  };
}

function ApplyDetails({
  receipt,
  skipped = false,
}: {
  receipt: Applied;
  skipped?: boolean;
}) {
  const t = useT();
  const show = useShownPath();
  const shown = applyShown(receipt, t, show);
  const workloads = receipt.documents.filter(rolloutOf);
  const skippedNames = workloads
    .filter((doc) => doc.revision)
    .map((doc) => appliedAddress(doc.subject) ?? show(doc.id));
  return [
    receipt.history === "failed" ? t("action", "historyNotSaved") : "",
    receipt.history === "temporary" ? t("action", "historySavedTemporary") : "",
    shown.stdout,
    shown.stderr,
    ...workloads
      .filter((doc) => !doc.revision)
      .map((doc) =>
        t("action", "rolloutNotTracked", {
          id: appliedAddress(doc.subject) ?? show(doc.id),
        })
      ),
    skipped && skippedNames.length
      ? t("tell", "watchNotStarted", { name: skippedNames.join(", ") })
      : "",
  ]
    .filter(Boolean)
    .join("\n");
}

// A pending query outlives a shell remount, even for the same open draft.
let nextDryRun = 0;

type Preview = {
  request: number;
  approval: symbol;
  draft: string;
  namespace: string | null;
};

function matchesPreview(
  preview: Preview | null,
  editor: ReturnType<typeof useYamlEditorStore.getState>,
  currentNamespace: string
): preview is Preview {
  return (
    preview?.approval === editor.approval &&
    preview.draft === editor.editedContent &&
    preview.namespace ===
      (editor.resourceKey?.namespace || currentNamespace || null)
  );
}

export function YamlEditorDialog() {
  const asking = useAsk();
  const t = useT();
  const { toast } = useToast();
  const copy = useCopyToClipboard();
  const showPath = useShownPath();
  const currentNamespace = useClusterStore((state) => state.currentNamespace);

  const editor = useYamlEditorStore();
  const {
    open,
    title,
    resourceKey,
    openedOn,
    openedConnection,
    editorId,
    bindingCheck,
    restoring,
    originalContent,
    editedContent,
    isLoading,
    isValidating,
    isApplying,
    showDiff,
    readOnly,
    validationResult,
    applyResult,
    closeEditor,
    setEditedContent,
    setShowDiff,
    setValidationResult,
    setApplyResult,
    setIsValidating,
    setIsApplying,
    refreshHistory,
    restoreFromHistory,
    getResourceHistory,
    resetToOriginal,
    formatYaml,
  } = editor;
  const result = useMemo(
    () =>
      applyResult?.receipt
        ? applyShown(applyResult.receipt, t, showPath)
        : applyResult,
    [applyResult, t, showPath]
  );

  const [preview, setPreview] = useState<Preview | null>(null);
  const session = editorSession();
  const showApplyConfirm =
    open && matchesPreview(preview, editor, currentNamespace);
  const [discarding, setDiscarding] = useState<number | null>(null);
  const setShowApplyConfirm = useCallback((show: boolean) => {
    if (!show) return setPreview(null);
    const { approval, editedContent, resourceKey } =
      useYamlEditorStore.getState();
    setPreview({
      request: ++nextDryRun,
      approval,
      draft: editedContent,
      namespace:
        resourceKey?.namespace ||
        useClusterStore.getState().currentNamespace ||
        null,
    });
  }, []);
  // Applying an edited manifest replaces the whole object — the most powerful
  // write here — so on a critical cluster it takes the same typed-name gate,
  // and the field is bound to the notice so neither can appear without the other.
  const gate = useCriticalGate(showApplyConfirm);
  // The manifest belongs to the cluster it was read from, and every command
  // below goes to the window's: with the window moved on, nothing is sent.
  const cluster = useClusterStore((state) => state.currentContext);
  const attempt = useClusterStore((state) => state.connectionAttemptId);
  const connected = useClusterStore((state) => state.isConnected);
  const checking = useClusterStore(
    (state) => openedOn !== null && state.checkingEntries.includes(openedOn)
  );
  const elsewhere =
    open && openedOn !== cluster
      ? t("action", "yamlFromAnotherCluster", { cluster: openedOn ?? "" })
      : open && (!connected || openedConnection !== attempt)
        ? t("action", "yamlConnectionChanged")
        : undefined;
  const failed = bindingCheck?.status === "failed";
  const blocked =
    elsewhere ??
    (editor.localDraft === "proxy"
      ? t("action", "yamlProxyDraft", { proxy: t("settings", "pathProxy") })
      : editor.localDraft
        ? t("action", "yamlUnverifiedDraft", {
            error: showPath(editor.localDraft.reason),
          })
        : failed
          ? t("action", "yamlVerificationFailed", {
              error: showPath(bindingCheck.reason),
            })
          : checking || bindingCheck
            ? t("action", "yamlCheckingConnection")
            : undefined);
  const editDenied = useEditDenied(readOnly || blocked ? null : resourceKey);
  if (preview !== null && (!showApplyConfirm || elsewhere || failed))
    setShowApplyConfirm(false);
  // A private key reads here as a placeholder, and a ConfigMap would store
  // the placeholder as the key: said while editing, not after confirming.
  const withheld = useMemo(
    () => withheldKeysIn(editedContent),
    [editedContent]
  );
  const carriesWithheld =
    !readOnly && withheld.length > 0
      ? t("action", "yamlCarriesWithheld", {
          keys: displayWithheld(withheld.join(", "), t),
        })
      : undefined;
  const applyDenied = blocked ?? carriesWithheld ?? editDenied;

  const history = getResourceHistory();
  const hasChanges = originalContent !== editedContent;
  const requestClose = () => {
    if (session !== editorSession()) return;
    const current = useYamlEditorStore.getState();
    if (!current.readOnly && hasUnsavedYaml(current)) setDiscarding(session);
    else closeEditor();
  };

  // Asked of the document the server gave, not of the buffer: who owns this
  // object is not something the reader can change by deleting a label from
  // the text. Nothing is fetched at all until a manifest is loaded, and
  // nothing on a cluster with no delivery controller ever.
  const delivery = useMemo(
    () => deliveryOfManifest(originalContent),
    [originalContent]
  );
  const deliveryRead = useDelivery(blocked ? null : delivery);
  const intercept = checkedIntercept(deliveryRead, "Apply", t);

  // What the server would store against what it holds now. Asked only once
  // the confirmation is open, of the buffer as it is at that moment; the
  // editor's own diff stands in while the answer is on its way, and says so.
  // Failed keys are logged. The request number identifies this preview without its content.
  // Asked of an untouched buffer too: it is as old as the moment it was
  // read, and applying it undoes whatever moved on the cluster since.
  const dryRun = useQuery({
    queryKey: queryKeys.dryRun(preview?.request ?? 0),
    queryFn:
      editorId && preview
        ? async () => {
            try {
              return await commands.dryRunManifest(
                preview.draft,
                preview.namespace,
                editorId
              );
            } catch (error) {
              if (errorCode(error) === ERROR_CODES.NOT_CONNECTED)
                rejectYamlBinding(session, editorId);
              throw error;
            }
          }
        : skipToken,
    enabled: showApplyConfirm && !blocked,
    retry: false,
    staleTime: Infinity,
    gcTime: 0,
  });

  // The autoscaler owns `spec.replicas` and nothing else, so it is asked
  // about only when that field is what moved — see `applyWarnings`. A typed
  // count is known while the editor is open, so the sentence is already
  // there when the reader gets to the confirmation; the query key is the
  // detail page's, so a page that has read its connections pays nothing.
  // Two whole-document parses per keystroke on a long manifest, and the
  // answer is only needed by the time the confirmation opens: deferred, so
  // typing is never behind them, and memoised on what was actually parsed.
  const settledContent = useDeferredValue(editedContent);
  const typedReplicas = useMemo(
    () =>
      !readOnly &&
      originalContent !== settledContent &&
      changesReplicaCount(originalContent, settledContent),
    [readOnly, originalContent, settledContent]
  );
  // A count that moved on the cluster after the manifest was read is in no
  // buffer: only the dry run's current object shows it.
  const documents = dryRun.data?.documents;
  const incomplete = documents?.some(
    (doc) => doc.outcome.says === "unanswered"
  );
  const singleLive =
    documents?.length === 1 ? (documents[0]?.live ?? null) : null;
  const unanswered = dryRun.isError;
  const liveMove = useMemo(
    () =>
      showApplyConfirm && (documents || unanswered)
        ? liveReplicaMove(originalContent, editedContent, documents ?? null)
        : null,
    [showApplyConfirm, documents, unanswered, originalContent, editedContent]
  );
  const replicasMoved =
    typedReplicas || (liveMove === "unknown" ? null : liveMove !== null);
  const governance = useConnections(
    resourceKey?.kind ?? "",
    resourceKey?.name,
    resourceKey?.namespace ?? null,
    open && !blocked && replicasMoved !== false
  );

  const warnings = applyWarnings(governance, intercept, replicasMoved, t);

  const refused =
    dryRun.data?.documents.find((doc) => doc.outcome.says === "refused") ??
    null;
  const previewError = structuredErrorCode(dryRun.error);
  const invalid =
    previewError === ERROR_CODES.VALIDATION ||
    previewError === ERROR_CODES.WITHHELD_VALUE;
  const unverified = previewError === ERROR_CODES.AUTH;
  const previewBlocked = invalid || unverified;
  // The warnings above are built from the dry run's answer, and the
  // autoscaler's from a read that answer can start: confirmed before both,
  // the apply is of a confirmation that had not yet said what it confirms.
  const stillAsking =
    dryRun.isPending || (replicasMoved !== false && governance.isPending);

  const handleCopy = useCallback(
    () => void copy(editedContent, t("action", "yamlCopiedToClipboard")),
    [copy, editedContent, t]
  );

  const targetNamespace = resourceKey?.namespace || currentNamespace || null;
  const validationNotice = useRef<(() => void) | null>(null);
  useEffect(
    () => () => {
      validationNotice.current?.();
      validationNotice.current = null;
    },
    [session, targetNamespace, editedContent]
  );

  const handleValidate = useCallback(async () => {
    const current = () => {
      const editor = useYamlEditorStore.getState();
      const owner = useClusterStore.getState();
      return (
        session === editorSession() &&
        editor.open &&
        owner.isConnected &&
        editor.openedOn === owner.currentContext &&
        editor.openedConnection === currentConnection() &&
        (editor.resourceKey?.namespace || owner.currentNamespace || null) ===
          targetNamespace &&
        editor.editedContent === editedContent
      );
    };
    if (!yamlEditorReady(session) || !current()) return;
    setIsValidating(true);
    setValidationResult(null);

    try {
      const result = await commands.validateManifest(
        editedContent,
        targetNamespace
      );
      if (!current()) return;
      setValidationResult(result);

      if (result.success) {
        validationNotice.current = toast({
          title: t("action", "validationPassed"),
          description: t("action", "manifestIsValid"),
        }).dismiss;
      }
    } catch (error) {
      if (!current()) return;
      setValidationResult({
        success: false,
        stdout: "",
        stderr: errorToShow(error),
        exit_code: 1,
      });
    } finally {
      if (session === editorSession()) setIsValidating(false);
    }
  }, [
    session,
    editedContent,
    targetNamespace,
    setIsValidating,
    setValidationResult,
    toast,
    t,
  ]);

  const handleApply = useCallback(async () => {
    if (
      !editorId ||
      previewBlocked ||
      restoring ||
      !yamlEditorReady(session) ||
      !matchesPreview(
        preview,
        useYamlEditorStore.getState(),
        useClusterStore.getState().currentNamespace
      )
    )
      return;
    // The answer can outlast the editor: closed, or opened on another object
    // since, it is told in the toast and filed under the object it was
    // applied to, and the editor on screen is left alone.
    const mine = () => session === editorSession();
    setShowApplyConfirm(false);
    setIsApplying(true);
    setApplyResult(null);
    const connection = currentConnection();
    const sent = commandOrigin();
    const source = followApply(sent, editorId, session);

    try {
      const applied = await onOrigin(sent, () =>
        commands.applyManifest(preview.draft, preview.namespace, {
          via: "editor",
          id: editorId,
        })
      );
      const receipt: Applied = {
        ...applied,
        documents: applied.documents.map((doc) =>
          "said" in doc.outcome
            ? {
                ...doc,
                outcome: {
                  ...doc.outcome,
                  said: withoutCredentials(doc.outcome.said),
                },
              }
            : doc
        ),
      };
      const shown = applyShown(receipt, t);
      const stopped = applied.documents
        .map((doc) => doc.outcome)
        .find(
          (outcome) =>
            outcome.says === "refused" || outcome.says === "unverified"
        );
      const tracked = applied.documents.filter(
        (doc) => rolloutOf(doc) && doc.revision
      );
      const denied = applied.documents.flatMap((doc) => {
        const { outcome } = doc;
        if (
          outcome.says !== "refused" ||
          outcome.code !== ERROR_CODES.PERMISSION
        )
          return [];
        const target = targetOf(doc);
        return target ? [{ target, error: applyError(outcome, sent) }] : [];
      });
      const origin = source.answered(
        stopped?.code === ERROR_CODES.NOT_CONNECTED,
        tracked.length > 0
      );
      if (stopped?.code === ERROR_CODES.NOT_CONNECTED)
        rejectYamlBinding(session, editorId);
      if (mine()) setApplyResult(shown, preview.draft);

      if (applied.history === "saved" || applied.history === "temporary") {
        const active = useYamlEditorStore.getState();
        if (active.openedOn === openedOn && active.editorId)
          void refreshHistory(active.editorId);
      }

      const title = t(
        "action",
        shown.verdict === "ok"
          ? "applySucceeded"
          : shown.verdict === "unanswered"
            ? "applyUnanswered"
            : applied.documents.some((doc) => doc.outcome.says === "applied")
              ? "applyPartial"
              : "applyFailed"
      );
      const variant = shown.verdict === "failed" ? "destructive" : "default";
      const notice = toastWriteResult(title, origin, {
        description: <ApplyDetails receipt={receipt} />,
        variant,
      });

      for (const { id, outcome, subject } of applied.documents) {
        if (outcome.says === "refused" || outcome.says === "unanswered")
          recordWriteFailure(
            appliedAddress(subject)
              ? t("action", "apply")
              : `${t("action", "apply")} · ${id}`,
            applyError(outcome, sent),
            subject
          );
      }

      if (
        origin &&
        sent.context === commandOrigin().context &&
        stopped?.code === ERROR_CODES.CREDENTIALS_EXPIRED
      )
        credentialsExpired(stopped.said, connection, sent);

      const follow = (owner: OwnerCheck) => {
        if (owner !== "current" || !source.active()) {
          if (tracked.length && notice) {
            const description = <ApplyDetails receipt={receipt} skipped />;
            if (notice.update({ id: notice.id, description }) === false)
              toastWriteResult(title, owner === "previous" ? null : origin, {
                description,
                variant,
              });
          }
          return;
        }
        for (const { target, error } of denied)
          noteDenied("patch", target, error);
        for (const doc of tracked) {
          const { revision } = doc;
          const workload = rolloutOf(doc);
          if (!workload || !revision) continue;
          const { uid, generation, requestedAt } = revision;
          asking.ask(
            workload,
            {
              action: "apply",
              replicas: null,
              generationBefore: null,
              applied: { uid, generation },
              askedAt: requestedAt,
            },
            source.active,
            source.verify
          );
        }
      };
      if (tracked.length || denied.length) {
        if (sent.confirmation) void source.firstCheck().then(follow);
        else if (origin) follow("current");
      }
    } catch (error) {
      source.answered(errorCode(error) === ERROR_CODES.NOT_CONNECTED);
      if (error instanceof Error) fromCommand(error, sent);
      // The command itself failed: nothing was sent, or the session is over.
      if (errorCode(error) === ERROR_CODES.NOT_CONNECTED)
        rejectYamlBinding(session, editorId);
      const errorMessage = errorToShow(error);
      if (mine())
        setApplyResult(
          {
            verdict: isUnanswered(error) ? "unanswered" : "failed",
            stdout: "",
            stderr: errorMessage,
          },
          preview.draft
        );
      toastWriteError(t("action", "applyFailed"), error);
    } finally {
      confirmExpiry(sent);
      if (mine()) setIsApplying(false);
    }
  }, [
    session,
    preview,
    previewBlocked,
    editorId,
    restoring,
    asking,
    openedOn,
    setShowApplyConfirm,
    setIsApplying,
    setApplyResult,
    refreshHistory,
    t,
  ]);

  const handleFormat = useCallback(() => {
    void formatYaml().then((formatted) => {
      if (!formatted) return;
      toast({
        title: t("action", "formatted"),
        description: t("action", "yamlFormatted"),
      });
    });
  }, [formatYaml, toast, t]);

  const handleRestoreHistory = useCallback(
    async (timestamp: number, temporary: boolean) => {
      if (
        session !== editorSession() ||
        !(await restoreFromHistory(timestamp, temporary))
      )
        return;
      toast({
        title: t("action", "restored"),
        description: t("action", "contentRestoredFromHistory"),
      });
    },
    [session, restoreFromHistory, toast, t]
  );

  return (
    <>
      <Dialog open={open} onOpenChange={(next) => !next && requestClose()}>
        <DialogContent className="max-w-5xl h-[85vh] flex flex-col">
          <DialogHeader>
            <DialogTitle className="flex flex-wrap items-center gap-2 pr-6 wrap-anywhere">
              {title}
              {hasUnsavedYaml(editor) && !readOnly && (
                <Badge variant="outline" className="ml-2">
                  <AlertTriangle className="mr-1 h-3 w-3" />
                  {t("action", "unsavedChanges")}
                </Badge>
              )}
            </DialogTitle>
            <DialogDescription className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span
                role={blocked ? "status" : undefined}
                className={cn(
                  "wrap-anywhere",
                  (failed || elsewhere || editor.localDraft) && "text-warn"
                )}
              >
                {blocked ??
                  (readOnly
                    ? t("action", "viewYamlManifest")
                    : t("action", "editYamlManifestHint"))}
              </span>
              {failed && !elsewhere && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void editor.verifyBinding()}
                >
                  {t("action", "retry")}
                </Button>
              )}
              {/* The same quiet mark the page header carries, because the
                  editor is a modal that covers that header: "where does this
                  come from" is asked while editing, and answering it here is
                  what lets the confirmation say only what happens next. */}
              <DeliveryMarks deliveries={deliveryRead.deliveries} />
            </DialogDescription>
          </DialogHeader>

          {/* Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b py-2">
            <YamlEditorToolbar
              showFormat={!readOnly}
              showCopy={!elsewhere}
              showReset={!readOnly}
              showDiff={true}
              showHistory={!readOnly && !editor.localDraft}
              disabled={isLoading}
              hasChanges={hasChanges}
              isDiffMode={showDiff}
              history={history}
              onFormat={handleFormat}
              onCopy={handleCopy}
              onReset={resetToOriginal}
              onToggleDiff={() => setShowDiff(!showDiff)}
              onRestoreHistory={handleRestoreHistory}
            />

            {!readOnly && (
              <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={handleValidate}
                  disabled={
                    !!blocked ||
                    isLoading ||
                    restoring ||
                    isValidating ||
                    isApplying
                  }
                >
                  {isValidating ? (
                    <Spinner size="sm" className="mr-2" />
                  ) : (
                    <FileCheck className="mr-2 h-4 w-4" />
                  )}
                  {t("action", "validate")}
                </Button>

                <ReasonTip reason={applyDenied}>
                  <Button
                    variant="default"
                    size="sm"
                    onClick={() => {
                      if (applyDenied || !yamlEditorReady(session)) return;
                      setShowApplyConfirm(true);
                    }}
                    disabled={
                      !applyDenied &&
                      (isLoading || restoring || isValidating || isApplying)
                    }
                    aria-disabled={applyDenied ? true : undefined}
                    className={cn(applyDenied && "cursor-default opacity-40")}
                  >
                    {isApplying ? (
                      <Spinner size="sm" className="mr-2" />
                    ) : (
                      <Play className="mr-2 h-4 w-4" />
                    )}
                    {t("action", "apply")}
                  </Button>
                </ReasonTip>
              </div>
            )}
          </div>

          {!blocked && editor.historyTemporary && (
            <p role="status" className="text-xs text-warn">
              {t("action", "historyThisConnection")}
            </p>
          )}
          {restoring && (
            <p role="status" className="text-xs text-fg-mut">
              {t("action", "historyRestoring")}
            </p>
          )}
          {editor.historyError !== null && (
            <p role="status" className="text-xs text-warn wrap-anywhere">
              {t("action", "historyReadFailed", {
                error: showPath(editor.historyError),
              })}
            </p>
          )}
          {carriesWithheld && (
            <p role="status" className="py-2 text-xs text-warn">
              {carriesWithheld}
            </p>
          )}
          <WithheldCopies yaml={editedContent} className="pt-2" />

          {/* Main Content */}
          <div className="flex-1 min-h-0 overflow-hidden">
            {isLoading ? (
              <div className="h-full rounded-md border p-4">
                <TextSkeleton lines={18} />
              </div>
            ) : showDiff ? (
              <YamlDiffViewer
                original={originalContent}
                modified={editedContent}
                height="100%"
              />
            ) : (
              <div className="h-full rounded-md border overflow-hidden">
                <YamlEditor
                  value={editedContent}
                  onChange={readOnly ? undefined : setEditedContent}
                  readOnly={readOnly}
                  height="100%"
                  className="h-full"
                />
              </div>
            )}
          </div>

          {/* Results */}
          {(validationResult || applyResult) && (
            <div className="mt-2">
              <YamlResultDisplay
                result={
                  result ?? {
                    verdict: validationResult!.success ? "ok" : "failed",
                    stdout: validationResult!.stdout,
                    stderr: validationResult!.stderr,
                  }
                }
              />
            </div>
          )}

          <DialogFooter>
            {elsewhere && !isLoading && (
              <Button variant="outline" onClick={handleCopy}>
                {t("action", "copyToClipboard")}
              </Button>
            )}
            <Button variant="outline" onClick={requestClose}>
              {t("action", "close")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={open && discarding === session}
        onOpenChange={(next) => !next && setDiscarding(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("action", "discardYamlChanges")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("action", "discardYamlBody")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("action", "cancel")}</AlertDialogCancel>
            <AlertDialogAction
              className={buttonVariants({ variant: "destructive" })}
              onClick={() => {
                if (discarding === editorSession()) closeEditor();
              }}
            >
              {t("action", "discardChanges")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Apply Confirmation Dialog */}
      <Dialog open={showApplyConfirm} onOpenChange={setShowApplyConfirm}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {intercept?.title ?? t("action", "applyChangesQuestion")}
            </DialogTitle>
            {gate.notice}
            <DialogDescription>
              {blocked ?? t("action", "applyManifestConfirm")}
            </DialogDescription>
          </DialogHeader>

          {/* The consequence, in full, and never the provenance again. The
              mark beside the editor's title already said who applies this,
              and this dialog is a modal over that modal — so at the instant
              of the decision the mark is behind a scrim and unreadable, and
              the only thing safe to leave out is the second naming of the
              owner, which the lead sentence carries anyway. */}
          <ActionWarnings warnings={warnings} headingFor="warnUndoApply" />
          {liveMove !== null && liveMove !== "unknown" && liveMove.drifted && (
            <p
              className="min-w-0 wrap-break-word text-xs text-warn"
              data-testid="replicas-moved"
            >
              {t("action", "replicasMovedUnderEditor", {
                now: liveMove.from,
                set: liveMove.to,
              })}
            </p>
          )}

          {dryRun.data ? (
            <div className="min-w-0 py-4" data-testid="dry-run">
              <p className="mb-2 text-xs text-fg-mut">
                {t("action", "dryRunFromServer")}
              </p>
              <div className="flex flex-col gap-3">
                {dryRun.data.documents.map((doc, index) => (
                  <DryRunSection
                    key={`${preview?.request}-${index}`}
                    doc={doc}
                  />
                ))}
                {incomplete && (
                  <div className="min-w-0">
                    <p className="text-xs text-fg-mut">
                      {t(
                        "action",
                        singleLive !== null
                          ? "dryRunAgainstLive"
                          : hasChanges
                            ? "dryRunLocalEdits"
                            : "dryRunNoEdits"
                      )}
                    </p>
                    {(singleLive !== null || hasChanges) && (
                      <ScrollArea className="mt-2 h-[200px] w-full overflow-hidden rounded-md border">
                        <YamlDiffViewer
                          original={singleLive ?? originalContent}
                          modified={editedContent}
                          height="200px"
                        />
                      </ScrollArea>
                    )}
                  </div>
                )}
              </div>
            </div>
          ) : (
            // The diff is arbitrarily wide and this dialog is a grid, whose
            // items default to `min-width: auto` — without this the longest
            // line of the manifest sets the column width and everything above
            // it, warning included, is dragged off the right of the screen.
            <div className="min-w-0 py-4">
              {hasChanges && (
                <>
                  <p className="mb-2 text-xs text-fg-mut">
                    {t("action", "dryRunLocalEdits")}
                  </p>
                  <ScrollArea className="mb-2 h-[200px] w-full overflow-hidden rounded-md border">
                    <YamlDiffViewer
                      original={originalContent}
                      modified={editedContent}
                      height="200px"
                    />
                  </ScrollArea>
                </>
              )}
              <p
                className={`text-caption wrap-anywhere ${invalid ? "text-err" : dryRun.isError ? "text-warn" : "text-fg-fnt"}`}
                role="status"
                data-testid="dry-run-standing"
              >
                {dryRun.isError
                  ? t(
                      "action",
                      invalid
                        ? "dryRunInvalid"
                        : unverified
                          ? "dryRunAccount"
                          : hasChanges
                            ? "dryRunFailed"
                            : "dryRunFailedNoDiff",
                      {
                        error: shownError(dryRun.error, undefined, false)
                          .description,
                      }
                    )
                  : t("action", "dryRunAsking")}
              </p>
              {unverified && (
                <Button
                  className="mt-2"
                  size="sm"
                  variant="outline"
                  disabled={!!blocked || dryRun.isFetching}
                  onClick={() => void dryRun.refetch()}
                >
                  {t("action", "askAgain")}
                </Button>
              )}
            </div>
          )}

          {gate.input}

          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setShowApplyConfirm(false)}
            >
              {t("action", "cancel")}
            </Button>
            <Button
              onClick={handleApply}
              disabled={
                !!blocked ||
                gate.blocked ||
                previewBlocked ||
                refused !== null ||
                stillAsking
              }
            >
              <Play className="mr-2 h-4 w-4" />
              {/* The intercept decides its own word where it has one — a
                  disowned label confirms with a plain "Apply", because there
                  is no consequence to override. Otherwise the rule is the
                  Scale dialog's: a warning changes the word, not the outcome. */}
              {intercept?.confirmLabel ??
                (warnings.length > 0
                  ? t("action", "applyAnyway")
                  : t("action", "apply"))}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {asking.dialog}
    </>
  );
}

/**
 * One document of the dry run: what the server said it would do, and the
 * object it would store against the one it holds.
 *
 * "Would be created" and "could not read what is there" both arrive with no
 * current object, and each gets its own sentence; a refusal shows the
 * server's own words and nothing to diff, because there is nothing to diff.
 */
function DryRunSection({ doc }: { doc: DryRunDocument }) {
  const t = useT();
  const outcome = doc.outcome;
  const show = useShownPath(
    "code" in outcome && outcome.code === ERROR_CODES.PERMISSION
  );
  const tone =
    outcome.says === "refused"
      ? "text-err"
      : outcome.says === "liveUnread" || outcome.says === "unanswered"
        ? "text-warn"
        : outcome.says === "unchanged"
          ? "text-fg-fnt"
          : "text-fg";
  return (
    <section className="min-w-0" data-testid="dry-run-document">
      <p className={`text-xs ${tone}`}>
        <span className="font-mono">{doc.id}</span>{" "}
        {outcome.says === "created"
          ? t("action", "dryRunCreated")
          : outcome.says === "configured"
            ? t("action", "dryRunConfigured")
            : outcome.says === "unchanged"
              ? t("action", "dryRunUnchanged")
              : outcome.says === "liveUnread"
                ? t("action", "dryRunLiveUnread")
                : outcome.says === "unanswered"
                  ? t("action", "dryRunUnanswered")
                  : t("action", "dryRunRefused")}
      </p>
      {outcome.says === "refused" ||
      outcome.says === "liveUnread" ||
      outcome.says === "unanswered" ? (
        <p className="mt-1 select-text wrap-break-word font-mono text-caption text-fg-fnt">
          {show(withoutCredentials(outcome.said))}
        </p>
      ) : null}
      {/* No diff where there is nothing honest to diff against. `live` is
          null both for an object that is not there and for one the read
          failed on, and against "" the whole document draws green — "this
          would all be created" — about an object that may well exist and
          be about to be overwritten. The sentence above says which case it
          is; a diff cannot. */}
      {outcome.says === "configured" &&
      doc.would !== null &&
      doc.would === doc.live ? (
        <p role="status" className="mt-1 text-xs text-warn">
          {t("action", "dryRunChangeHidden")}
        </p>
      ) : doc.would !== null &&
        outcome.says !== "unchanged" &&
        outcome.says !== "liveUnread" ? (
        <ScrollArea className="mt-2 h-[200px] w-full overflow-hidden rounded-md border">
          <YamlDiffViewer
            original={doc.live ?? ""}
            modified={doc.would}
            height="200px"
          />
        </ScrollArea>
      ) : null}
    </section>
  );
}
