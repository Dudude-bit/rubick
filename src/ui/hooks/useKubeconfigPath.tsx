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

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { pickPath } from "@/lib/host";

import { ToastAction } from "@/components/ui/toast";
import { useToast } from "@/components/ui/use-toast";
import { useT } from "@/i18n/useT";
import { commands } from "@/lib/commands";
import { shownPath } from "@/lib/hide-paths";
import { queryKeys } from "@/lib/query-keys";
import { useClusterStore } from "@/stores/clusterStore";
import { toastError } from "@/lib/toast-error";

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

  const failed = (title: string) => (error: unknown) =>
    toastError(title, error);

  /**
   * Put back whatever was in force before. Both surfaces apply a path
   * without asking for confirmation, so both owe the reader a way back
   * that does not require having memorised the old value.
   */
  const restore = async (list: string[]) => {
    try {
      if (list.length > 0) await commands.setKubeconfigPaths(list);
      else await commands.clearKubeconfigPath();
      await changed();
      toast({
        title: t("settings", "kubeconfigRestored"),
        description:
          list.length > 0
            ? shownPath(list.join(", "))
            : t("settings", "backToDefaultLookup"),
      });
    } catch (error) {
      failed(t("settings", "restorePreviousFailed"))(error);
    }
  };

  const undo = (previous: string[]) => (
    <ToastAction
      altText={t("settings", "undoKubeconfigChange")}
      onClick={() => void restore(previous)}
    >
      {t("action", "undo")}
    </ToastAction>
  );

  /**
   * Every file in force before a change, which is what Undo owes back: the
   * single-path field holds only the first of several. Captured before the
   * write, because the query it comes from is invalidated by `reload`
   * before the toast is built.
   */
  const before = async () => ({
    previous:
      queryClient.getQueryData<string[]>(queryKeys.kubeconfigPaths()) ??
      (await commands.getKubeconfigPaths()),
  });
  const was = (previous: string[]) =>
    previous.length > 0
      ? t("settings", "wasPath", { path: shownPath(previous.join(", ")) })
      : t("settings", "wasDefaultLookup");

  const setPath = useMutation({
    mutationFn: (path: string) => commands.setKubeconfigPath(path),
    onMutate: before,
    onSuccess: async (_result, _path, context) => {
      await changed();
      toast({
        title: t("settings", "kubeconfigUpdated"),
        description: was(context.previous),
        action: undo(context.previous),
      });
    },
    onError: failed(t("settings", "setKubeconfigFailed")),
  });

  /**
   * The whole list at once, which is the only statement that says what the
   * app will read: the files merge, and merging depends on the order.
   */
  const setPaths = useMutation({
    mutationFn: (paths: string[]) => commands.setKubeconfigPaths(paths),
    onMutate: before,
    onSuccess: async (_result, _paths, context) => {
      await changed();
      toast({
        title: t("settings", "kubeconfigUpdated"),
        description: was(context.previous),
        action: undo(context.previous),
      });
    },
    onError: failed(t("settings", "setKubeconfigFailed")),
  });

  const clearPath = useMutation({
    mutationFn: () => commands.clearKubeconfigPath(),
    onMutate: before,
    onSuccess: async (_result, _vars, context) => {
      await changed();
      toast({
        title: t("settings", "kubeconfigUpdated"),
        description: t("settings", "revertedToDefault"),
        action:
          context.previous.length > 0 ? undo(context.previous) : undefined,
      });
    },
    onError: failed(t("settings", "clearKubeconfigFailed")),
  });

  /** Pick a file and pin the app to it. A cancelled dialog changes nothing. */
  const choose = async () => {
    const selected = await pickPath({
      multiple: false,
      directory: false,
      title: t("settings", "selectKubeconfigFile"),
    }).catch(() => null);
    if (typeof selected === "string") setPath.mutate(selected);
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
    if (chosen.length === 0) return;
    // The native picker can outlive a file change. Never turn Add into
    // Replace by using an old or unanswered lookup as the starting list.
    const [pins, active] = await Promise.all([
      pinned.refetch(),
      source.refetch(),
    ]);
    if (!pins.isSuccess || !active.isSuccess) return;
    const current =
      pins.data.length > 0
        ? pins.data
        : active.data.candidates
            .filter((candidate) => candidate.exists)
            .map((candidate) => candidate.path);
    const merged = [...current];
    for (const path of chosen) {
      if (!merged.includes(path)) merged.push(path);
    }
    if (merged.length !== current.length) setPaths.mutate(merged);
  };

  /** Stop reading this file. Removing the last one goes back to the lookup. */
  const remove = (path: string) => {
    const rest = (pinned.data ?? []).filter((entry) => entry !== path);
    setPaths.mutate(rest);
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
    isPending: setPath.isPending || clearPath.isPending || setPaths.isPending,
    choose,
    add,
    remove,
    setPath: setPath.mutate,
    setPaths: setPaths.mutate,
    clearPath: clearPath.mutate,
    reload,
  };
}
