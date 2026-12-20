import { useEffect } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";

import { useToast } from "@/components/ui/use-toast";
import { entryOf } from "@/lib/named";
import { useT } from "@/i18n/useT";
import { queryKeys } from "@/lib/query-keys";
import { ResourceType } from "@/lib/resource-registry";
import { drainVerdict } from "@/lib/tell-me-when";
import { useWindowActivity } from "@/lib/window-activity";
import { SAYS_KEY } from "@/hooks/useTellMeWhen";
import { useClusterStore, waitForKubeconfig } from "@/stores/clusterStore";
import {
  canStartDrain,
  forgetDrain,
  isCurrentDrainSession,
  onDrainFinished,
  useDrainStore,
} from "@/stores/drainStore";

export function refreshNodes(
  client: QueryClient,
  context: string,
  sessionId: string
): void {
  const views = [
    queryKeys.resources(ResourceType.Node, null),
    queryKeys.details(ResourceType.Node),
  ];
  const refresh = () => {
    if (!canStartDrain(context, sessionId)) return;
    const visible = useWindowActivity.getState().visible;
    for (const queryKey of views)
      void client.invalidateQueries(
        visible ? { queryKey } : { queryKey, refetchType: "none" }
      );
  };
  if (!useClusterStore.getState().checkingEntries.includes(context))
    return refresh();
  // Open views can still read the bound client while the file remains unreadable.
  if (
    isCurrentDrainSession(context, sessionId) &&
    useWindowActivity.getState().visible
  )
    for (const queryKey of views)
      void client.refetchQueries({ queryKey, type: "active" });
  void waitForKubeconfig(context).then(refresh);
}

/**
 * Says how every drain ended, wherever the reader is by then.
 *
 * Mounted with the window and not with the Nodes pages: a drain waits on
 * budgets for as long as it takes, and its ending said only to the page
 * that started it is said to nobody once that page is left.
 */
export function useDrainEndings() {
  const t = useT();
  const { toast } = useToast();
  const queryClient = useQueryClient();

  useEffect(
    () =>
      onDrainFinished((result) => {
        const { detached, shown, readingPrevious } = useDrainStore.getState();
        const where = { name: result.node, context: result.context };
        if (result.phase === "failed") {
          if (shown !== result.key && readingPrevious !== result.key)
            toast({
              title: t(
                "action",
                result.refused ? "drainStartRefused" : "drainStartFailed",
                where
              ),
              description: result.message,
              variant: result.refused ? "default" : "destructive",
            });
          return;
        }
        if (result.key !== null && entryOf(detached, result.key) !== undefined)
          return;
        if (!result.neverStarted)
          refreshNodes(queryClient, result.context, result.sessionId);
        const active = useClusterStore.getState();
        const verdict =
          result.outcome &&
          result.report &&
          drainVerdict(result.outcome, result.report, result.message);
        if (
          result.key === null ||
          (verdict &&
            (!active.isConnected ||
              active.checkingEntries.includes(result.context) ||
              verdict.says === "drainUnanswered" ||
              verdict.says === "drainCancelledUnanswered"))
        ) {
          if (verdict && (result.key === null || shown !== result.key))
            toast({
              title: t(
                "action",
                result.key === null ? "previousDrainResult" : "inCluster",
                {
                  context: result.context,
                  text: t("tell", SAYS_KEY[verdict.says], {
                    name: result.node,
                  }),
                }
              ),
              description: verdict.detail ?? undefined,
            });
          return;
        }
        if (result.outcome === "drained") {
          forgetDrain(result.key);
          toast({
            title: t("action", "nodeDrained"),
            description: t("action", "nodeDrainedDetail", where),
          });
          return;
        }
        if (shown !== result.key) {
          toast({
            title: t("action", "drainEnded", { name: result.node }),
            description:
              result.neverStarted || result.outcome === null
                ? t("action", "inCluster", {
                    context: result.context,
                    text: t(
                      "empty",
                      result.neverStarted
                        ? "drainNotStarted"
                        : result.report
                          ? "drainEndingMissed"
                          : "drainReportMissing"
                    ),
                  })
                : t("action", "reopenTheNodeToRead", where),
          });
        }
      }),
    [t, toast, queryClient]
  );
}
