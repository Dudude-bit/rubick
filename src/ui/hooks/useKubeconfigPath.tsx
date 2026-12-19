/**
 * The kubeconfig the app is reading, and the two ways to change it.
 *
 * "Why is my cluster not listed" is almost always the wrong file, so this
 * has to be answerable from the screen that has no clusters as well as
 * from Settings. Both surfaces read and write the same thing, so both use
 * this — the alternative is two dialogs, two mutations and two ideas of
 * what "reload" means.
 *
 * @module hooks/useKubeconfigPath
 */

import {
  useIsMutating,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { pickPath } from "@/lib/host";
import { resetKubeconfigQueries } from "./useWatchForKubeconfig";

import { ToastAction } from "@/components/ui/toast";
import { useToast } from "@/components/ui/use-toast";
import { useT } from "@/i18n/useT";
import { commands } from "@/lib/commands";
import type { KubeconfigSource } from "@/generated/types";
import { shownPath } from "@/lib/hide-paths";
import { queryKeys } from "@/lib/query-keys";
import { useClusterStore } from "@/stores/clusterStore";
import { toastError } from "@/lib/toast-error";

type Change =
  | { kind: "add"; paths: string[] }
  | { kind: "restore"; paths: string[]; expected: string[] }
  | { kind: "set"; path: string; expected: string[] }
  | { kind: "list"; paths: string[]; expected: string[] }
  | { kind: "clear"; expected: string[] };

const uncheckedFile = (source: KubeconfigSource) =>
  source.candidates.find((file) => file.exists === null);

function canAddTo(source: KubeconfigSource): boolean {
  if (!source.error) return !uncheckedFile(source);
  // The default lookup with no file yet is a normal first launch.
  return (
    source.candidates.length > 0 &&
    source.candidates.every(
      (file) => file.origin !== "override" && file.exists === false
    )
  );
}

export function useKubeconfigPath() {
  const { toast } = useToast();
  const t = useT();
  const queryClient = useQueryClient();

  // Every pinned file, in the order they merge. One file is the common case
  // and reads the same as it always did; several is what a reader with a
  // work cluster and a home cluster asked for, rather than pasting both into
  // one file.
  const pinned = useQuery({
    queryKey: queryKeys.kubeconfigPaths(),
    queryFn: () => commands.getKubeconfigPaths(),
  });

  const source = useQuery({
    queryKey: queryKeys.kubeconfigSource(),
    queryFn: () => commands.getKubeconfigSource(),
  });
  const unchecked = source.isSuccess ? uncheckedFile(source.data) : undefined;

  /**
   * Both the cached clients and the context list are bound to whichever
   * kubeconfig was active, so nothing survives the file changing.
   */
  const reload = () => {
    resetKubeconfigQueries(queryClient);
    return useClusterStore.getState().loadContexts();
  };

  /**
   * The files the app reads were changed, and the backend let go of every
   * session made from the old ones: the window follows, or it goes on
   * saying connected over reads that all answer "no cluster connected".
   */
  const changed = () => useClusterStore.getState().sessionsDropped(reload);

  const selectionChanged = () => {
    resetKubeconfigQueries(queryClient);
    toast({
      title: t("settings", "kubeconfigPinsChanged"),
      variant: "destructive",
    });
    return null;
  };

  // The picker can outlive a file change. Read the current paths after it
  // closes, inside the same mutation as the write, even across a remount.
  const key = queryKeys.kubeconfigPaths();
  const isPending = useIsMutating({ mutationKey: key }) > 0;
  const expected =
    pinned.isSuccess && !pinned.isFetching && !isPending
      ? pinned.data
      : undefined;
  const write = useMutation({
    mutationKey: key,
    scope: { id: "kubeconfig-paths" },
    mutationFn: async (change: Change) => {
      if (change.kind === "add") {
        const [pins, active] = await Promise.all([
          pinned.refetch(),
          source.refetch(),
        ]);
        if (!pins.isSuccess || !active.isSuccess || !canAddTo(active.data))
          return null;
        if (
          !pins.data.length &&
          active.data.candidates.some((file) => file.origin === "override")
        )
          return selectionChanged();
        const current =
          pins.data.length > 0
            ? pins.data
            : active.data.candidates
                .filter((file) => file.exists === true)
                .map((file) => file.path);
        const merged = [...current];
        for (const path of change.paths) {
          if (!merged.includes(path)) merged.push(path);
        }
        if (merged.length === current.length) return null;
        await commands.setKubeconfigPaths(merged, pins.data);
        return { previous: pins.data, current: merged };
      }
      const previous = await commands.getKubeconfigPaths();
      if (
        change.expected.length !== previous.length ||
        change.expected.some((path, i) => previous[i] !== path)
      )
        return selectionChanged();
      if (change.kind === "set") {
        await commands.setKubeconfigPath(change.path, previous);
        return { previous, current: change.path ? [change.path] : [] };
      }
      const current = change.kind === "clear" ? [] : change.paths;
      if (current.length) await commands.setKubeconfigPaths(current, previous);
      else await commands.clearKubeconfigPath(previous);
      return { previous, current };
    },
    onSuccess: async (saved, change) => {
      if (!saved) return;
      const { previous, current } = saved;
      await changed();
      if (change.kind === "restore") {
        toast({
          title: t("settings", "kubeconfigRestored"),
          description: change.paths.length
            ? shownPath(change.paths.join(", "))
            : t("settings", "backToDefaultLookup"),
        });
        return;
      }
      toast({
        title: t("settings", "kubeconfigUpdated"),
        description:
          current.length === 0
            ? t("settings", "revertedToDefault")
            : previous.length > 0
              ? t("settings", "wasPath", {
                  path: shownPath(previous.join(", ")),
                })
              : t("settings", "wasDefaultLookup"),
        action:
          !current.length && !previous.length ? undefined : (
            <ToastAction
              altText={t("settings", "undoKubeconfigChange")}
              onClick={() =>
                write.mutate({
                  kind: "restore",
                  paths: previous,
                  expected: current,
                })
              }
            >
              {t("action", "undo")}
            </ToastAction>
          ),
      });
    },
    onError: (error, change) => {
      void pinned.refetch();
      void source.refetch();
      toastError(
        change.kind === "clear"
          ? t("settings", "clearKubeconfigFailed")
          : change.kind === "restore"
            ? t("settings", "restorePreviousFailed")
            : t("settings", "setKubeconfigFailed"),
        error
      );
    },
  });

  /** Pick a file and pin the app to it. A cancelled dialog changes nothing. */
  const choose = async () => {
    if (!expected) return null;
    const selected = await pickPath({
      multiple: false,
      directory: false,
      title: t("settings", "selectKubeconfigFile"),
    }).catch(() => null);
    if (typeof selected === "string")
      write.mutate({ kind: "set", path: selected, expected });
    return typeof selected === "string" ? selected : null;
  };

  /**
   * Pick one or more files and add them to what is already pinned.
   *
   * Adding rather than replacing: the reader who has a work file pinned and
   * reaches for this wants their home file too, not instead. A file already
   * in the list is not added twice — the merge would ignore the second copy
   * anyway, and a list with the same path on it twice reads as a mistake.
   */
  const add = async () => {
    const selected = await pickPath({
      multiple: true,
      directory: false,
      title: t("settings", "selectKubeconfigFile"),
    }).catch(() => null);
    const chosen = Array.isArray(selected)
      ? selected
      : typeof selected === "string"
        ? [selected]
        : [];
    if (chosen.length > 0) write.mutate({ kind: "add", paths: chosen });
  };

  const setPaths = (paths: string[]) => {
    if (expected) write.mutate({ kind: "list", paths, expected });
  };

  return {
    /** The pinned path, or null when the default lookup is in use. */
    overridePath: pinned.isSuccess ? (pinned.data[0] ?? null) : null,
    /** Every pinned file, in merge order. Empty means the default lookup. */
    paths: pinned.isSuccess ? pinned.data : [],
    /** Where the app looked, and what it found. */
    source: source.isSuccess ? source.data : undefined,
    /** The read of the source itself failed, which is not the same as no file. */
    sourceError: source.error ?? pinned.error,
    pathError: unchecked
      ? (unchecked.error ?? t("settings", "fileNotChecked"))
      : null,
    canChange: expected !== undefined,
    canAdd:
      expected !== undefined &&
      source.isSuccess &&
      !source.isFetching &&
      canAddTo(source.data),
    isLoading: source.isLoading || pinned.isLoading,
    isPending,
    choose,
    add,
    remove: (path: string, index = expected?.indexOf(path)) => {
      if (index !== undefined && expected?.[index] === path)
        setPaths(expected.filter((_, i) => i !== index));
    },
    setPath: (path: string) => {
      if (expected) write.mutate({ kind: "set", path, expected });
    },
    setPaths,
    clearPath: () => {
      if (expected) write.mutate({ kind: "clear", expected });
    },
    reload,
  };
}
