import * as React from "react";
import { FileText, FolderOpen, X } from "lucide-react";

import { Input } from "@/components/ui/input";
import { Unknown } from "@/components/ui/unknown";
import type { KubeconfigSource } from "@/generated/types";
import { useKubeconfigPath } from "@/hooks/useKubeconfigPath";
import { useShownPath } from "@/lib/hide-paths";
import { useSettingSearchMatch } from "../settings-search";
import { cn } from "@/lib/utils";
import { useT, type T } from "@/i18n/useT";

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
  const t = useT();
  const kubeconfig = useKubeconfigPath();
  const [editing, setEditing] = React.useState(false);
  const [typed, setTyped] = React.useState("");

  const source = kubeconfig.source;
  const primary = source?.candidates[0];
  const contexts = source?.counts?.contexts;
  const busy = kubeconfig.isPending;
  const pinned = kubeconfig.paths;
  // Every file being read, however it got there. `$KUBECONFIG` can name
  // several and the app merges them exactly the same way — the reader
  // wanting to know which cluster came from which file does not care which
  // of the two knobs put it there. Only a pinned file can be un-pinned
  // here; the app cannot unset somebody's environment variable.
  const files = source?.candidates ?? [];
  const show = useShownPath();

  const provenance = source ? describeProvenance(source, t) : "";
  const visible = useSettingSearchMatch(
    primary?.path ?? "",
    provenance,
    t("settings", "searchKubeconfigWords")
  );

  /**
   * Leaving the field is the commit. The path is validated by the same
   * loader the app reads clusters with, so a typo comes back as a
   * rejection and nothing changes — and a path that took is undoable from
   * the toast `useKubeconfigPath` raises.
   */
  const apply = (path: string) => {
    const trimmed = path.trim();
    setEditing(false);
    setTyped("");
    if (!trimmed || trimmed === (kubeconfig.overridePath ?? "")) return;
    kubeconfig.setPath(trimmed);
  };

  return (
    <div
      className={cn(
        "flex flex-wrap items-baseline gap-x-2 gap-y-1 border-b border-hair pb-3",
        !visible && "hidden"
      )}
      hidden={!visible}
    >
      <FileText className="size-3 self-center text-fg-fnt" aria-hidden />
      {editing ? (
        <span className="flex flex-1 items-center gap-1.5">
          <Input
            autoFocus
            aria-label={t("settings", "kubeconfigFile")}
            placeholder={show(primary?.path ?? "/path/to/kubeconfig")}
            value={typed}
            disabled={busy}
            // Pre-filled with the path in force so it can be corrected,
            // selected so it can be replaced. Typing after an unselected
            // path silently concatenates two absolute paths.
            onFocus={(event) => event.currentTarget.select()}
            onChange={(event) => setTyped(event.target.value)}
            onBlur={(event) => apply(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") event.currentTarget.blur();
              if (event.key === "Escape") {
                event.stopPropagation();
                setTyped("");
                setEditing(false);
              }
            }}
            className="h-6 font-mono text-caption"
          />
          <button
            type="button"
            aria-label={t("settings", "browseKubeconfig")}
            disabled={busy}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              setEditing(false);
              void kubeconfig.choose();
            }}
            className="flex-none rounded p-1 text-fg-fnt transition-colors hover:text-fg focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-info"
          >
            <FolderOpen className="size-3.5" />
          </button>
        </span>
      ) : (
        <>
          <span className="font-mono text-xs text-fg-mid">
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
          {primary && !primary.exists && (
            <span className="text-caption text-err">
              {t("settings", "fileNotThere")}
            </span>
          )}
          <span className="ml-auto flex items-baseline gap-3 text-caption">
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
              type="button"
              disabled={busy}
              onClick={() => {
                setTyped(kubeconfig.overridePath ?? "");
                setEditing(true);
              }}
              className="text-info hover:underline focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-info disabled:pointer-events-none disabled:text-fg-fnt"
            >
              {t("settings", "useAnotherFile")}
            </button>
          </span>
        </>
      )}
      {(source?.error || kubeconfig.sourceError) && (
        <Unknown
          className="w-full"
          question={t("settings", "kubeconfigUnreadable")}
          error={
            kubeconfig.sourceError ?? (source?.error ? show(source.error) : "")
          }
          onRetry={() => kubeconfig.reload()}
        />
      )}
      {files.length > 1 && (
        <ul className="mt-1 w-full space-y-0.5">
          {files.map((file) => {
            const path = file.path;
            const removable = pinned.includes(path);
            return (
              <li
                key={path}
                className="group flex items-baseline gap-2 rounded px-1 py-0.5 hover:bg-hover"
              >
                <span className="font-mono text-caption text-fg-mid">
                  {show(path)}
                </span>
                <span className="text-caption text-fg-fnt">
                  {file && file.contexts.length > 0
                    ? t("count", "contextsFromFile", {
                        n: file.contexts.length,
                      })
                    : t("settings", "everyContextClaimedElsewhere")}
                </span>
                {!file.exists && (
                  <span className="text-caption text-err">
                    {t("settings", "fileNotThere")}
                  </span>
                )}
                {removable && (
                  <button
                    type="button"
                    aria-label={t("settings", "removeKubeconfigFile")}
                    onClick={() => kubeconfig.remove(path)}
                    disabled={busy}
                    className="ml-auto rounded p-0.5 text-fg-fnt opacity-0 transition-opacity hover:text-err focus-visible:opacity-100 focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-info group-hover:opacity-100"
                  >
                    <X className="size-3" />
                  </button>
                )}
              </li>
            );
          })}
          <li className="px-1 pt-0.5 text-caption text-fg-fnt">
            {t("settings", "mergedFirstWins")}
          </li>
        </ul>
      )}
    </div>
  );
}

/**
 * Why this file and not another one — the sentence that names the knob.
 *
 * `$KUBECONFIG` can list several files that kube merges, so a list of one
 * and a list of four have to read differently; the reader who set the
 * variable is the only person who can say which of the four is wrong.
 */
function describeProvenance(source: KubeconfigSource, t: T): string {
  if (source.candidates.length === 0)
    return t("settings", "provenanceNothingFound");
  const origin = source.candidates[0].origin;
  if (origin === "override") return t("settings", "provenancePinned");
  if (origin === "env") {
    const extra = source.candidates.length - 1;
    return extra > 0
      ? t("settings", "provenanceEnvMerged", { n: extra })
      : t("settings", "provenanceEnv");
  }
  return t("settings", "provenanceDefault");
}
