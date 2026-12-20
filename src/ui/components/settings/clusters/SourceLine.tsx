import * as React from "react";
import { FileText, FolderOpen, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { Unknown } from "@/components/ui/unknown";
import type { KubeconfigCandidate, KubeconfigSource } from "@/generated/types";
import { useKubeconfigPath } from "@/hooks/useKubeconfigPath";
import { useShownPath } from "@/lib/hide-paths";
import { useSettingSearchMatch } from "../settings-search";
import { cn } from "@/lib/utils";
import { useT, type T } from "@/i18n/useT";
import { usePrivacyStore } from "@/stores/privacyStore";
import { useSettingsStore } from "@/stores/settingsStore";

/**
 * The file every other line on this screen is downstream of, and how it
 * was found.
 *
 * "How it was found" is the half that used to be missing. `~/.kube/config`
 * alone does not tell you whether the app read it because `$KUBECONFIG`
 * pointed there, because nothing did, or because somebody pinned it here —
 * and those are three different knobs, only one of which is in this app.
 *
 * There is no Save button. The path applies when you leave the field and
 * it is checked on the way in: an unreadable file is rejected by the same
 * loader the rest of the app uses, so the result is the feedback. The
 * resolved value is the text; the field only appears when you ask for it.
 */
export function SourceLine() {
  const kubeconfig = useKubeconfigPath();
  const open = useSettingsStore((state) => state.open);
  const selection = JSON.stringify([open, kubeconfig.paths]);
  const t = useT();
  const [editing, setEditing] = React.useState<{
    selection: string;
    typed: string | null;
    browsing: boolean;
    needsBrowse: boolean;
  } | null>(null);
  if (editing && editing.selection !== selection) setEditing(null);
  const field = React.useRef<HTMLTextAreaElement>(null);
  const trigger = React.useRef<HTMLButtonElement>(null);
  const returnFocus = React.useRef(false);
  const browsing = editing?.browsing;
  React.useLayoutEffect(() => {
    if (browsing === false) field.current?.select();
    if (returnFocus.current) {
      returnFocus.current = false;
      trigger.current?.focus();
    }
  }, [browsing]);

  const source = kubeconfig.source;
  const contexts = source?.counts?.contexts;
  const busy = !kubeconfig.canChange;
  const pinned = kubeconfig.paths;
  // Every file being read, however it got there. `$KUBECONFIG` can name
  // several and the app merges them exactly the same way — the reader
  // wanting to know which cluster came from which file does not care which
  // of the two knobs put it there. Only a pinned file can be un-pinned
  // here; the app cannot unset somebody's environment variable.
  const files = source?.candidates ?? [];
  const hidden = usePrivacyStore(
    (state) => state.hidePaths && state.identity === "unavailable"
  );
  const canChoose =
    !hidden &&
    !kubeconfig.sourceError &&
    files.length > 1 &&
    pinned.length === files.length &&
    files.every(
      (file, i) => file.origin === "override" && file.path === pinned[i]
    );
  const read = source?.counts
    ? files.filter((file) => file.exists === true)
    : [];
  const primary = read[0] ?? files[0];
  const show = useShownPath();
  const hint = React.useId();
  const value =
    editing?.typed ??
    (editing?.needsBrowse ? "" : (kubeconfig.overridePath ?? ""));

  // The DOM changes CR and CRLF to LF, which can address a different file.
  const checkText = (event: React.SyntheticEvent, text: string) => {
    if (!editing || !text.includes("\r")) return;
    event.preventDefault();
    setEditing({ ...editing, needsBrowse: true });
  };

  const provenance = source ? describeProvenance(source, read.length, t) : "";
  const visible = useSettingSearchMatch(
    files.map((file) => show(file.path)),
    provenance,
    t("settings", "searchKubeconfigWords")
  );

  /**
   * Leaving the field is the commit. The path is validated by the same
   * loader the app reads clusters with, so a typo comes back as a
   * rejection and nothing changes — and a path that took is undoable from
   * the toast `useKubeconfigPath` raises.
   */
  const apply = () => {
    const typed = editing?.typed;
    setEditing(null);
    if (typed && !editing?.needsBrowse && typed !== kubeconfig.overridePath)
      kubeconfig.setPath(typed);
  };

  const fileIssue = (file: KubeconfigCandidate) => {
    if (file.exists === true) return null;
    if (file.exists === false)
      return (
        <span className="text-caption text-err">
          {t("settings", "fileNotThere")}
        </span>
      );
    return (
      <span className="min-w-0 text-caption text-warn">
        {t("settings", "fileNotChecked")}
        {file.error && (
          <span className="block whitespace-pre-wrap text-fg-mut">
            {show(file.error)}
          </span>
        )}
      </span>
    );
  };

  return (
    <div
      className={cn(
        "flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1 border-b border-hair pb-3 wrap-anywhere",
        !visible && "hidden"
      )}
      hidden={!visible}
    >
      <FileText className="size-3 self-center text-fg-fnt" aria-hidden />
      {editing ? (
        <span
          data-settings-editor=""
          className="flex min-w-0 flex-1 items-center gap-1.5"
          onBlur={(event) => {
            if (
              !(event.relatedTarget instanceof Node) ||
              !event.currentTarget.contains(event.relatedTarget)
            )
              apply();
          }}
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            event.stopPropagation();
            returnFocus.current = true;
            setEditing(null);
          }}
        >
          <Textarea
            ref={field}
            autoFocus
            rows={1}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            aria-label={t("settings", "kubeconfigFile")}
            aria-describedby={editing.needsBrowse ? hint : undefined}
            placeholder={
              editing.needsBrowse
                ? t("settings", "kubeconfigFile")
                : show(primary?.path ?? "/path/to/kubeconfig")
            }
            value={editing.browsing ? show(value) : value}
            disabled={busy}
            onPaste={(event) =>
              checkText(event, event.clipboardData.getData("text/plain"))
            }
            onDrop={(event) =>
              checkText(event, event.dataTransfer.getData("text/plain"))
            }
            onFocus={() => {
              if (editing.browsing) setEditing({ ...editing, browsing: false });
            }}
            onChange={(event) =>
              setEditing({
                ...editing,
                typed: event.target.value,
                needsBrowse: false,
              })
            }
            onKeyDown={(event) => {
              if (
                event.key === "Enter" &&
                !event.shiftKey &&
                !event.nativeEvent.isComposing
              ) {
                event.preventDefault();
                event.currentTarget.blur();
              }
            }}
            className="field-sizing-content max-h-24 min-h-6 min-w-0 resize-none py-0.5 font-mono text-caption"
          />
          <button
            type="button"
            aria-label={t("settings", "browseKubeconfig")}
            disabled={busy}
            onFocus={() => setEditing({ ...editing, browsing: true })}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              setEditing(null);
              void kubeconfig.choose();
            }}
            className="flex-none rounded p-1 text-fg-fnt transition-colors hover:text-fg focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-info"
          >
            <FolderOpen className="size-3.5" />
          </button>
        </span>
      ) : (
        <>
          <span className="min-w-0 whitespace-pre-wrap font-mono text-xs text-fg-mid">
            {primary
              ? show(primary.path)
              : source
                ? t("settings", "noKubeconfig")
                : kubeconfig.sourceError
                  ? t("settings", "notRead")
                  : t("settings", "readingFile")}
          </span>
          <span className="text-caption text-fg-fnt">
            {contexts != null && (
              <>· {t("count", "contexts", { n: contexts })} </>
            )}
            {provenance && <>· {provenance}</>}
          </span>
          {primary && files.length === 1 && fileIssue(primary)}
          <span className="ml-auto flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1 text-caption">
            {canChoose && (
              <ChooseFiles
                key={selection}
                files={files}
                issue={fileIssue}
                busy={busy}
                save={kubeconfig.setPaths}
              />
            )}
            {kubeconfig.overridePath && (
              <button
                type="button"
                onClick={() => kubeconfig.clearPath()}
                disabled={busy}
                className="text-fg-mut transition-colors hover:text-fg focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-info"
              >
                {t("settings", "useDefaultLookup")}
              </button>
            )}
            <button
              type="button"
              onClick={() => void kubeconfig.add()}
              disabled={busy || !kubeconfig.canAdd}
              className="text-info hover:underline focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-info disabled:pointer-events-none disabled:text-fg-fnt"
            >
              {t("settings", "addKubeconfigFile")}
            </button>
            <button
              ref={trigger}
              type="button"
              disabled={busy}
              onClick={() =>
                setEditing({
                  selection,
                  typed: null,
                  browsing: false,
                  needsBrowse: kubeconfig.overridePath?.includes("\r") ?? false,
                })
              }
              className="text-info hover:underline focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-info disabled:pointer-events-none disabled:text-fg-fnt"
            >
              {t("settings", "useAnotherFile")}
            </button>
          </span>
        </>
      )}
      {editing?.needsBrowse && (
        <span id={hint} role="status" className="w-full text-caption text-warn">
          {t("settings", "kubeconfigCarriageReturn", {
            browse: t("settings", "browseKubeconfig"),
          })}
        </span>
      )}
      {(source?.error || kubeconfig.sourceError) && (
        <Unknown
          className="w-full min-w-0 whitespace-pre-wrap"
          question={t("settings", "kubeconfigUnreadable")}
          error={kubeconfig.sourceError ?? source?.error}
          onRetry={() => kubeconfig.reload()}
        />
      )}
      {files.length > 1 && (
        <ul className="mt-1 w-full min-w-0 space-y-0.5">
          {files.map((file, index) => {
            const path = file.path;
            const removable =
              !hidden && file.origin === "override" && pinned[index] === path;
            return (
              <li
                key={`${index}:${path}`}
                className="group flex min-w-0 items-baseline gap-2 rounded px-1 py-0.5 hover:bg-hover"
              >
                <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2">
                  <span className="min-w-0 whitespace-pre-wrap font-mono text-caption text-fg-mid">
                    {hidden
                      ? t("settings", "hiddenFileNumber", { n: index + 1 })
                      : show(path)}
                  </span>
                  {fileIssue(file) ?? (
                    <span className="text-caption text-fg-fnt">
                      {source?.counts
                        ? t("count", "contextsFromFile", {
                            n: file.contexts.length,
                          })
                        : t("settings", "notRead")}
                    </span>
                  )}
                </div>
                {removable && (
                  <button
                    type="button"
                    aria-label={t("settings", "removeKubeconfigFile")}
                    onClick={() => kubeconfig.remove(path, index)}
                    disabled={busy}
                    className={cn(
                      "ml-auto shrink-0 rounded p-0.5 text-fg-fnt transition-opacity hover:text-err focus-visible:opacity-100 focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-info group-hover:opacity-100",
                      file.exists === true && "opacity-0"
                    )}
                  >
                    <X className="size-3" />
                  </button>
                )}
              </li>
            );
          })}
          {read.length > 1 && (
            <li className="px-1 pt-0.5 text-caption text-fg-fnt">
              {t("settings", "mergedFirstWins")}
            </li>
          )}
        </ul>
      )}
    </div>
  );
}

function ChooseFiles({
  files,
  issue,
  busy,
  save,
}: {
  files: KubeconfigCandidate[];
  issue: (file: KubeconfigCandidate) => React.ReactNode;
  busy: boolean;
  save: (paths: string[]) => void;
}) {
  const t = useT();
  const show = useShownPath();
  const [checked, setChecked] = React.useState<boolean[] | null>(null);
  const kept = files.filter((_, index) => checked?.[index]);
  return (
    <Dialog
      open={checked !== null}
      onOpenChange={(open) => {
        if (!busy) setChecked(open ? files.map(() => true) : null);
      }}
    >
      <DialogTrigger
        disabled={busy}
        className="text-info hover:underline focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-info"
      >
        {t("settings", "chooseKubeconfigFiles")}
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="pr-5">
            {t("settings", "chooseKubeconfigFiles")}
          </DialogTitle>
          <DialogDescription>
            {t("settings", "chooseKubeconfigFilesHint")}
          </DialogDescription>
        </DialogHeader>
        <div className="min-w-0 max-h-[45vh] overflow-y-auto scrollbar-lane">
          {files.map((file, index) => (
            <label
              key={index}
              className="flex cursor-pointer items-start gap-2 rounded p-1.5 hover:bg-hover"
            >
              <Checkbox
                aria-label={show(file.path)}
                checked={checked?.[index] ?? false}
                disabled={busy}
                className="mt-0.5"
                onCheckedChange={(value) =>
                  setChecked(
                    (previous) =>
                      previous?.map((keep, i) =>
                        i === index ? value === true : keep
                      ) ?? null
                  )
                }
              />
              <span className="min-w-0 wrap-anywhere">
                <span className="block whitespace-pre-wrap font-mono text-xs">
                  {show(file.path)}
                </span>
                {issue(file)}
              </span>
            </label>
          ))}
        </div>
        <DialogFooter>
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => setChecked(null)}
          >
            {t("action", "cancel")}
          </Button>
          <Button
            pending={busy}
            disabled={kept.length === files.length}
            onClick={() => save(kept.map((file) => file.path))}
          >
            {kept.length
              ? t("action", "apply")
              : t("settings", "useDefaultLookup")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Why this file and not another one — the sentence that names the knob.
 *
 * `$KUBECONFIG` can list several files that kube merges, so a list of one
 * and a list of four have to read differently; the reader who set the
 * variable is the only person who can say which of the four is wrong.
 */
function describeProvenance(
  source: KubeconfigSource,
  read: number,
  t: T
): string {
  if (source.candidates.length === 0)
    return t("settings", "provenanceNothingFound");
  const origin = source.candidates[0].origin;
  if (origin === "override") return t("settings", "provenancePinned");
  if (origin === "env") {
    const extra = read - 1;
    return extra > 0
      ? t("settings", "provenanceEnvMerged", { n: extra })
      : t("settings", "provenanceEnv");
  }
  return t("settings", "provenanceDefault");
}
