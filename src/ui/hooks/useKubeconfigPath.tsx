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

import { ToastAction } from "@/components/ui/toast";
import { useToast } from "@/components/ui/use-toast";
import { useT } from "@/i18n/useT";
import { commands } from "@/lib/commands";
import { shownPath } from "@/lib/hide-paths";
import { queryKeys } from "@/lib/query-keys";
import { useClusterStore } from "@/stores/clusterStore";
import { toastError } from "@/lib/toast-error";

type Change =
  | { kind: "set" | "remove"; path: string }
  | { kind: "list" | "add" | "restore"; paths: string[] }
  | { kind: "clear" };

export function useKubeconfigPath() {
  const { toast } = useToast();
  const t = useT();
  const queryClient = useQueryClient();

  const override = useQuery({
    queryKey: queryKeys.kubeconfigPath(),
    queryFn: () => commands.getKubeconfigPath(),
  });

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

  /**
   * Both the cached clients and the context list are bound to whichever
   * kubeconfig was active, so nothing survives the file changing.
   */
  const reload = () => {
    void queryClient.resetQueries({ queryKey: queryKeys.kubeconfigPath() });
    void queryClient.resetQueries({ queryKey: queryKeys.kubeconfigPaths() });
    void queryClient.resetQueries({ queryKey: queryKeys.kubeconfigSource() });
    void queryClient.resetQueries({ queryKey: queryKeys.contexts() });
    return useClusterStore.getState().loadContexts();
  };

  /**
   * The files the app reads were changed, and the backend let go of every
   * session made from the old ones: the window follows, or it goes on
   * saying connected over reads that all answer "no cluster connected".
   */
  const changed = async () => {
    await reload();
    await useClusterStore.getState().sessionsDropped();
  };

  // The picker can outlive a file change. Read the current paths after it
  // closes, inside the same mutation as the write, even across a remount.
  const key = queryKeys.kubeconfigPaths();
  const isPending = useIsMutating({ mutationKey: key }) > 0;
  const write = useMutation({
    mutationKey: key,
    scope: { id: "kubeconfig-paths" },
    mutationFn: async (change: Change) => {
      if (change.kind === "restore") {
        if (change.paths.length)
          await commands.setKubeconfigPaths(change.paths);
        else await commands.clearKubeconfigPath();
        return [];
      }
      if (change.kind === "add") {
        const [pins, active] = await Promise.all([
          pinned.refetch(),
          source.refetch(),
        ]);
        if (!pins.isSuccess || !active.isSuccess) return null;
        const current =
          pins.data.length > 0
            ? pins.data
            : active.data.candidates
                .filter((file) => file.exists)
                .map((file) => file.path);
        const merged = [...current];
        for (const path of change.paths) {
          if (!merged.includes(path)) merged.push(path);
        }
        if (merged.length === current.length) return null;
        await commands.setKubeconfigPaths(merged);
        return pins.data;
      }
      const previous = await commands.getKubeconfigPaths();
      switch (change.kind) {
        case "set":
          await commands.setKubeconfigPath(change.path);
          break;
        case "clear":
          await commands.clearKubeconfigPath();
          break;
        case "list":
          await commands.setKubeconfigPaths(change.paths);
          break;
        case "remove":
          if (!previous.includes(change.path)) return null;
          await commands.setKubeconfigPaths(
            previous.filter((path) => path !== change.path)
          );
          break;
      }
      return previous;
    },
    onSuccess: async (previous, change) => {
      if (!previous) return;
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
          change.kind === "clear"
            ? t("settings", "revertedToDefault")
            : previous.length > 0
              ? t("settings", "wasPath", {
                  path: shownPath(previous.join(", ")),
                })
              : t("settings", "wasDefaultLookup"),
        action:
          change.kind === "clear" && !previous.length ? undefined : (
            <ToastAction
              altText={t("settings", "undoKubeconfigChange")}
              onClick={() => write.mutate({ kind: "restore", paths: previous })}
            >
              {t("action", "undo")}
            </ToastAction>
          ),
      });
    },
    onError: (error, change) =>
      toastError(
        change.kind === "clear"
          ? t("settings", "clearKubeconfigFailed")
          : change.kind === "restore"
            ? t("settings", "restorePreviousFailed")
            : t("settings", "setKubeconfigFailed"),
        error
      ),
  });

  /** Pick a file and pin the app to it. A cancelled dialog changes nothing. */
  const choose = async () => {
    const selected = await pickPath({
      multiple: false,
      directory: false,
      title: t("settings", "selectKubeconfigFile"),
    }).catch(() => null);
    if (typeof selected === "string")
      write.mutate({ kind: "set", path: selected });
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

  return {
    /** The pinned path, or null when the default lookup is in use. */
    overridePath: override.data ?? null,
    /** Every pinned file, in merge order. Empty means the default lookup. */
    paths: pinned.data ?? [],
    /** Where the app looked, and what it found. */
    source: source.isSuccess ? source.data : undefined,
    /** The read of the source itself failed, which is not the same as no file. */
    sourceError: source.error ?? pinned.error ?? override.error,
    canAdd:
      pinned.isSuccess &&
      !pinned.isFetching &&
      source.isSuccess &&
      !source.isFetching,
    isLoading: override.isLoading || source.isLoading || pinned.isLoading,
    isPending,
    choose,
    add,
    remove: (path: string) => write.mutate({ kind: "remove", path }),
    setPath: (path: string) => write.mutate({ kind: "set", path }),
    setPaths: (paths: string[]) => write.mutate({ kind: "list", paths }),
    clearPath: () => write.mutate({ kind: "clear" }),
    reload,
  };
}
