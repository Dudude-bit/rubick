import { useMemo } from "react";
import {
  isCancelledError,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";

import { commands } from "@/lib/commands";
import type { CliKubeconfig } from "@/generated/types";
import { useCopyToClipboard } from "@/hooks/useCopyToClipboard";
import { useT } from "@/i18n/useT";
import { errorToShow } from "@/lib/error-utils";
import { useShownPath } from "@/lib/hide-paths";
import { queryKeys } from "@/lib/query-keys";
import { kindFacts } from "@/lib/resource-registry";
import { isWindows } from "@/lib/platform";
import { useClusterStore } from "@/stores/clusterStore";

/**
 * Where a line the app hands out acts: the cluster on screen, and the
 * kubeconfig files the app read it from. `null` where that is not known;
 * the line then carries a stand-in the reader has to fill.
 */
export interface CliTarget extends Partial<Omit<CliKubeconfig, "files">> {
  context: string | null;
  files: string | null;
  pathHidden?: boolean;
  /** Why the files could not be named, where the last ask failed. */
  why?: string | null;
  /** Asks for the files again. */
  retry?: () => void;
}

/** A shell word as written, quoted where the shell would read it otherwise. */
export const word = (text: string) =>
  /^[\w.:/@=+-]+$/.test(text) ? text : `'${text.replaceAll("'", `'\\''`)}'`;

/**
 * A PowerShell literal: single-quoted, a quote inside written twice. Every
 * character PowerShell takes for a single quote counts (U+0027 and U+2018
 * to U+201B): an O’Brien left alone ends the literal, and what follows it
 * is read as code.
 */
const psWord = (text: string) =>
  `'${text.replace(/['\u2018\u2019\u201a\u201b]/g, (quote) => quote + quote)}'`;

/** The shell a line is written for: Windows opens PowerShell. */
export type Shell = "posix" | "powershell";
const hostShell = (): Shell => (isWindows() ? "powershell" : "posix");

const losesContext = (context: string) => /"|\s.*\\$/.test(context);

export const cannotCopyContext = (at: CliTarget) =>
  isWindows() && !!at.context && losesContext(at.context);

type Step = readonly [tool: "kubectl" | "helm", args: string];

const run = ([tool, args]: Step, context: string) =>
  tool === "kubectl"
    ? `kubectl --context ${context} ${args}`
    : `helm ${args} --kube-context ${context}`;

/**
 * Every kubectl or helm line the app gives the reader to copy or to run.
 * Without the context the tool acts on its kubeconfig's current one, and
 * without the files on whatever the terminal's file calls by that name:
 * k3s calls every cluster `default`. An answer from there is about another
 * cluster, "not found" or somebody else's object.
 */
export function cliLine(
  tool: "kubectl" | "helm",
  at: CliTarget,
  args: string,
  shell: Shell = hostShell()
): string {
  return cliPipe(at, [[tool, args]], shell);
}

/**
 * Commands piped one into the next, each acting on `at`. A POSIX shell
 * takes `KUBECONFIG=` before each command, for that command alone.
 * PowerShell has no such form: the files are set once around the whole
 * pipe and what was there put back, since a stage setting them for itself
 * races the other stages over the one environment they share.
 */
export function cliPipe(
  at: CliTarget,
  steps: readonly Step[],
  shell: Shell = hostShell()
): string {
  const files = at.files ?? "FILES";
  const context = at.context ?? "CONTEXT";
  const selection: [string, string][] = [];
  if (at.awsProfile) {
    selection.push(
      ["AWS_PROFILE", at.awsProfile],
      ["AWS_DEFAULT_PROFILE", at.awsProfile]
    );
  }
  if (at.googleAccount)
    selection.push(["CLOUDSDK_CORE_ACCOUNT", at.googleAccount]);
  if (at.azureTenant) selection.push(["AZURE_TENANT_ID", at.azureTenant]);
  if (shell === "posix") {
    const env = selection
      .map(([key, value]) => ` ${key}=${word(value)}`)
      .join("");
    return steps
      .map(
        (step) => `KUBECONFIG=${word(files)}${env} ${run(step, word(context))}`
      )
      .join(" | ");
  }
  // Windows PowerShell 5.1 drops a double quote inside an argument it hands
  // a program, and one ending a spaced argument in a backslash is read as a
  // quote: `ops"blue"` reaches kubectl as `opsblue`, another context. Such a
  // name gets the stand-in, which no kubeconfig resolves, never a neighbour.
  const carried = losesContext(context) ? "CONTEXT" : context;
  const pipe = steps.map((step) => run(step, psWord(carried))).join(" | ");
  const save = selection.map(([key]) => `$was_${key} = $env:${key}; `).join("");
  const set = selection
    .map(([key, value]) => `$env:${key} = ${psWord(value)}; `)
    .join("");
  const restore = selection
    .map(([key]) => `$env:${key} = $was_${key}; `)
    .join("");
  if (steps.length === 1)
    return `& { $was = $env:KUBECONFIG; ${save}$env:KUBECONFIG = ${psWord(files)}; try { ${set}${pipe} } finally { ${restore}$env:KUBECONFIG = $was } }`;
  // Windows PowerShell 5.1 carries a pipe between two programs as text: it
  // reads the first's bytes in the console's code page and writes them to
  // the second as ASCII, so a café in an object read back is written to the
  // cluster as caf?. UTF-8 both ways, inside the try so a host that refuses
  // it runs nothing; the console's own is put back.
  return `& { $was = $env:KUBECONFIG; ${save}$console = [Console]::OutputEncoding; try { $env:KUBECONFIG = ${psWord(files)}; ${set}$OutputEncoding = [Console]::OutputEncoding = New-Object Text.UTF8Encoding $false; ${pipe} } finally { ${restore}$env:KUBECONFIG = $was; [Console]::OutputEncoding = $console } }`;
}

function useCliRead() {
  const context = useClusterStore((s) => s.currentContext);
  const connection = useClusterStore((s) => s.connectionAttemptId);
  const ready = useClusterStore((s) => s.isConnected && !s.isAuthenticating);
  const show = useShownPath();
  const files = useQuery({
    queryKey: queryKeys.cliKubeconfig(context, connection),
    queryFn: () => commands.cliKubeconfig(context!),
    enabled: context !== null && ready,
    staleTime: Infinity,
    retry: false,
  });
  // After a failed ask the last answer is held still, and may name files
  // the app no longer reads the context from: no files, and why.
  const read = files.isError || files.isFetching || !ready ? null : files.data;
  const why = files.isError ? show(errorToShow(files.error)) : null;
  const { refetch } = files;
  const cli = useMemo(
    () => ({
      ...read,
      context,
      files: read?.files ?? null,
      why,
      retry: () => void refetch(),
    }),
    [context, read, why, refetch]
  );
  // Hide the path before shell quoting splits names that contain an apostrophe.
  const shown = useMemo(() => {
    const files = cli.files ? show(cli.files) : cli.files;
    return { ...cli, files, pathHidden: files !== cli.files };
  }, [cli, show]);
  return { cli, shown, connection, refetch };
}

/** The target as it may be shown. An executable copy uses {@link useCliCopy}. */
export function useCliTarget(): CliTarget {
  return useCliRead().shown;
}

/** A file can be replaced before its watcher reports the change. Verify on Copy, too. */
export function useCliCopy() {
  const { cli, shown, connection, refetch } = useCliRead();
  const client = useQueryClient();
  const copy = useCopyToClipboard();
  const t = useT();
  const copyCommand = (text: string) =>
    copy(async () => {
      const queryKey = queryKeys.cliKubeconfig(cli.context, connection);
      const matchingRead = () => {
        const state = useClusterStore.getState();
        const query = client.getQueryState<CliKubeconfig>(queryKey);
        return state.isConnected &&
          !state.isAuthenticating &&
          state.currentContext === cli.context &&
          state.connectionAttemptId === connection &&
          query?.status === "success" &&
          query.fetchStatus === "idle" &&
          !query.isInvalidated &&
          !!cli.files &&
          query.data?.files === cli.files &&
          query.data.awsProfile === cli.awsProfile &&
          query.data.googleAccount === cli.googleAccount &&
          query.data.azureTenant === cli.azureTenant
          ? query.dataUpdateCount
          : null;
      };
      const before = matchingRead();
      if (before !== null) {
        try {
          // A reset can replace the in-flight read even when the new paths look identical.
          await refetch({ throwOnError: true });
          if (matchingRead() === before + 1) return text;
        } catch (error) {
          if (!isCancelledError(error)) throw error;
        }
      }
      throw new Error(t("action", "cliTargetChanged"));
    });
  return { cli, shown, copy, copyCommand };
}

/** Groups kubectl resolves by the bare kind; anything else could be two CRDs. */
const BUILT_IN_GROUPS = new Set([
  "",
  "apps",
  "batch",
  "policy",
  "autoscaling",
  "networking.k8s.io",
  "storage.k8s.io",
  "discovery.k8s.io",
  "apiextensions.k8s.io",
]);

/**
 * The command that reads this object from a terminal. A Gateway API kind is
 * spelled with its group, because Istio ships a `gateways` of its own and the
 * bare word answers with whichever kubectl finds first.
 */
export function kubectlGet(
  object: {
    kind: string;
    name: string;
    namespace?: string | null;
  },
  at: CliTarget
): string | null {
  const facts = kindFacts(object.kind);
  if (!facts) return null;
  const resource = BUILT_IN_GROUPS.has(facts.group)
    ? facts.kind.toLowerCase()
    : `${facts.plural}.${facts.group}`;
  const where = object.namespace ? ` -n ${word(object.namespace)}` : "";
  return cliLine("kubectl", at, `get ${resource} ${word(object.name)}${where}`);
}
