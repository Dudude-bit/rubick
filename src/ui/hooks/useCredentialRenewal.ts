/**
 * Whether anything is keeping this context's credentials alive, and the
 * moment they are replaced.
 *
 * `useRenewals` is the counter every long-running read watches so it can
 * start again on the new client. `useRenewal` is what a surface shows.
 */

import { useEffect, useSyncExternalStore } from "react";

import { commands } from "@/lib/commands";
import { forgetCommandOrigins } from "@/lib/command-origin";
import { listenEvent } from "@/lib/events";
import {
  credentialsRenewed,
  credentialsRestored,
  readRenewals,
  subscribeToRenewals,
} from "@/lib/credentials";
import { useClusterStore } from "@/stores/clusterStore";
import { useLiveQuery } from "@/hooks/useLiveQuery";
import type { Renewal } from "@/generated/types";

/** Installed once, by the shell. Everything else only reads the count. */
export function useWatchForRenewals(): void {
  useEffect(() => {
    const pending = listenEvent("credentials-renewed", (event) => {
      // A renewal for a cluster this window is not showing replaced a
      // client nothing here holds; restarting its streams buys nothing.
      if (event.payload.context !== useClusterStore.getState().currentContext) {
        forgetCommandOrigins((context) => context === event.payload.context);
        return;
      }
      credentialsRenewed();
      // Proof of a live session — `renew_once` asks the cluster before
      // sending this — and the refusal screen is a takeover only a connect
      // used to lift, though a renewal can land right after a `401`.
      credentialsRestored();
    });
    return () => {
      void pending.then((off) => off());
    };
  }, []);
}

export function useRenewals(): number {
  return useSyncExternalStore(subscribeToRenewals, readRenewals);
}

export function useRenewal(): Renewal {
  const { isConnected, currentContext } = useClusterStore();
  // Re-asked after every renewal: that is when the answer moves.
  const renewals = useRenewals();

  const { data } = useLiveQuery({
    queryKey: ["credential-renewal", currentContext, renewals],
    queryFn: async () => {
      if (!currentContext) return "unknown";
      return await commands.credentialRenewal(currentContext);
    },
    enabled: isConnected && !!currentContext,
    // A renewal that needed a person moves this with no event to hang it on.
    refresh: "steady",
  });

  return data ?? "unknown";
}
