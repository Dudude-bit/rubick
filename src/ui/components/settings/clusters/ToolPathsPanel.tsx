import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { pickPath } from "@/lib/host";
import { FolderOpen, RefreshCw } from "lucide-react";

import { Button } from "@/components/ui/button";
import { PathInput } from "@/components/ui/path-input";
import { StatusBadge } from "@/components/ui/status-badge";
import { Unknown } from "@/components/ui/unknown";
import type { CliAvailability, CliPathsConfig } from "@/generated/types";
import { commands } from "@/lib/commands";
import { useShownPath } from "@/lib/hide-paths";
import { useDependenciesStore } from "@/stores/dependenciesStore";
import { SettingRow } from "../settings-row";
import { useT, type T } from "@/i18n/useT";
import { toastWriteError } from "@/lib/toast-error";

// Every save replaces both paths. Read the pair only after the previous edit has landed.
let writingPaths = Promise.resolve();

/** What the row's hint says depends entirely on whether we found the tool. */
function availabilityHint(
  tool: CliAvailability | null,
  show: (path: string) => string,
  isChecking: boolean,
  label: string,
  t: T
) {
  if (isChecking || tool === null) return t("settings", "lookingForBinary");
  if (tool.available) {
    return (
      <>
        {tool.version}
        {tool.path && (
          <>
            {" · "}
            <span className="font-mono">{show(tool.path)}</span>
          </>
        )}
      </>
    );
  }
  const searched = tool.searchedPaths?.length ?? 0;
  return searched > 0
    ? t("settings", "notOnPathSearched", { n: searched })
    : t("settings", "notOnPath", { label });
}

/**
 * Overriding where a binary lives, which almost nobody does.
 *
 * These were three full-width fields taking a third of the Clusters pane
 * to say "leave me empty". The fact worth reading — which version, from
 * where — is on the pane itself now; this is the rare correction, and a
 * rare correction is a link.
 *
 * A path here applies when you leave the field, and the re-check is the
 * feedback: the badge either turns green with a version or does not.
 */
export function ToolPathsPanel() {
  const t = useT();
  const queryClient = useQueryClient();
  const {
    helm,
    kubectl,
    checkHelmAvailability,
    checkKubectlAvailability,
    recheckAfterPathChange,
    isChecking,
    unread,
  } = useDependenciesStore();
  // An untouched field shows what is saved. It only takes over once it
  // has been edited, so a re-check that changes the stored path is
  // reflected instead of being pinned to whatever was on screen.
  const [typed, setTyped] = useState<Record<string, string | undefined>>({});
  const show = useShownPath();

  const cliPathsQuery = useQuery({
    queryKey: ["cli-paths"],
    queryFn: commands.getCliPaths,
  });
  const cliPaths = cliPathsQuery.data;
  const pathsKnown = cliPathsQuery.isSuccess;

  const helmPath = typed.helm ?? cliPaths?.helmPath ?? "";
  const kubectlPath = typed.kubectl ?? cliPaths?.kubectlPath ?? "";
  const setHelmPath = (value: string) =>
    setTyped((prev) => ({ ...prev, helm: value }));
  const setKubectlPath = (value: string) =>
    setTyped((prev) => ({ ...prev, kubectl: value }));

  const browseFor = async (title: string, setter: (value: string) => void) => {
    const selected = await pickPath({
      multiple: false,
      directory: false,
      title,
    }).catch(() => null);
    if (typeof selected === "string") setter(selected);
  };

  const tools = [
    {
      id: "kubectl",
      label: "kubectl",
      state: kubectl,
      recheck: checkKubectlAvailability,
      path: kubectlPath,
      setPath: setKubectlPath,
      note: t("settings", "kubectlPathNote"),
    },
    {
      id: "helm",
      label: "Helm",
      state: helm,
      recheck: checkHelmAvailability,
      path: helmPath,
      setPath: setHelmPath,
      note: t("settings", "helmPathNote"),
    },
  ] as const;

  /** Leaving a field is the commit; the re-check that follows is the answer. */
  const applyOn = (id: "kubectl" | "helm") => (value: string) => {
    const field = id === "helm" ? "helmPath" : "kubectlPath";
    if (
      !pathsKnown ||
      (typed[id] === undefined && value === (cliPaths?.[field] ?? ""))
    )
      return;
    writingPaths = writingPaths
      .then(async () => {
        const current =
          queryClient.getQueryData<CliPathsConfig>(["cli-paths"]) ??
          (await commands.getCliPaths());
        const path = value.trim() || undefined;
        const next = { ...current, [field]: path };
        if (current[field] !== path) await commands.saveCliPaths(next);
        queryClient.setQueryData(["cli-paths"], next);
        setTyped((prev) =>
          prev[id] === value ? { ...prev, [id]: undefined } : prev
        );
        void recheckAfterPathChange();
      })
      .catch((error: unknown) =>
        toastWriteError(t("settings", "toolPathsSaveFailed"), error)
      );
  };

  return (
    <div className="mt-3 border-t border-hair pt-2">
      <p className="pb-1 text-caption text-fg-mut">
        {t("settings", "toolPathsIntro")}
      </p>
      {cliPathsQuery.isError && (
        <Unknown
          className="my-1.5"
          question={t("settings", "toolPathsUnread")}
          error={cliPathsQuery.error}
          onRetry={() => cliPathsQuery.refetch()}
        />
      )}
      {tools.map((tool) => {
        const failed = unread[tool.id];
        const pending = failed === null && (isChecking || tool.state === null);
        return (
          <SettingRow
            key={tool.id}
            label={tool.label}
            htmlFor={`${tool.id}-path`}
            hint={
              failed ??
              availabilityHint(tool.state, show, isChecking, tool.label, t)
            }
            control={
              <>
                <StatusBadge
                  status={
                    failed !== null
                      ? t("settings", "notRead")
                      : pending
                        ? t("settings", "checking")
                        : tool.state?.available
                          ? t("settings", "available")
                          : t("settings", "notFound")
                  }
                  roleOverride={
                    pending ? "pending" : tool.state?.available ? "ok" : "warn"
                  }
                >
                  {failed !== null
                    ? t("settings", "notRead")
                    : pending
                      ? t("settings", "checking")
                      : tool.state?.available
                        ? t("settings", "available")
                        : t("settings", "notFound")}
                </StatusBadge>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={t("settings", "recheckTool", {
                    tool: tool.label,
                  })}
                  onClick={() => tool.recheck()}
                  pending={isChecking}
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                </Button>
              </>
            }
          >
            <div className="flex gap-1.5">
              <PathInput
                id={`${tool.id}-path`}
                placeholder={t("settings", "toolPathPlaceholder", {
                  tool: tool.id,
                })}
                value={tool.path}
                disabled={!pathsKnown}
                onChange={(event) => tool.setPath(event.target.value)}
                onBlur={(event) => applyOn(tool.id)(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") event.currentTarget.blur();
                }}
                className="font-mono"
              />
              <Button
                variant="outline"
                size="icon"
                aria-label={t("settings", "browseForBinary", {
                  tool: tool.label,
                })}
                disabled={!pathsKnown}
                onClick={() =>
                  browseFor(
                    t("settings", "selectBinaryTitle", { tool: tool.label }),
                    (value) => {
                      tool.setPath(value);
                      applyOn(tool.id)(value);
                    }
                  )
                }
              >
                <FolderOpen className="h-3.5 w-3.5" />
              </Button>
            </div>
            <p className="mt-1 text-caption text-fg-mut">{tool.note}</p>
          </SettingRow>
        );
      })}
    </div>
  );
}
