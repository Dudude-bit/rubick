import { useEffect, useMemo, useState } from "react";

import { useRenewals } from "@/hooks/useCredentialRenewal";
import { useClusterStore } from "@/stores/clusterStore";
import { commands } from "@/lib/commands";
import { errorToShow } from "@/lib/error-utils";
import { listenAll, listenBridgeLag, listenEvent } from "@/lib/events";
import type {
  SearchContextStatus,
  SearchedKind,
  SearchFailureKind,
  SearchHit,
  SearchTarget,
  UnreadKind,
} from "@/generated/types";

/** Shortest query the backend accepts, in characters; `src/contracts/search-limits.json`. */
export const MIN_SEARCH_LENGTH = 2;

/**
 * Whether the backend will take this query. Characters, as Rust counts
 * them: `"é".length` is 1 and `"😀".length` is 2, and a query the palette
 * sends and the backend refuses comes back as an error for one emoji.
 */
export function isSearchable(query: string): boolean {
  return [...query.trim()].length >= MIN_SEARCH_LENGTH;
}

/** Default keystroke debounce. Matches what the palette used before. */
const DEFAULT_DEBOUNCE_MS = 250;

/** Separator for list-shaped dependencies; illegal in context names. */
const SEP = "\u0000";

export type { SearchHit } from "@/generated/types";

/** One cluster's row: where it is, and why, if it went nowhere. */
export interface ClusterSearchState {
  context: string;
  status: SearchContextStatus;
  reason: SearchFailureKind | null;
  message: string | null;
  matched: number;
  truncated: boolean;
  /** Kinds whose names were compared; empty until the cluster answers. */
  searched: SearchedKind[];
  /** Kinds this cluster would not list, each with why; `matched` counts only the rest. */
  unreadable: UnreadKind[];
  /** Kinds still being read when the cluster last said anything. */
  loading: SearchedKind[];
}

export interface UseResourceSearchOptions {
  query: string;
  /** Contexts to search. Empty = the current context only. */
  contexts?: string[];
  /** Search every context in the kubeconfig. Overrides `contexts`. */
  allContexts?: boolean;
  /** The namespaces every searched cluster is read in, each on its own; `null` is the whole cluster. */
  scope?: readonly string[] | null;
  /** Only these explicitly approved contexts may start a credential plugin. */
  connectContexts?: readonly string[];
  kinds?: string[];
  /** One opening of the palette: what it listed once is filtered after. */
  session?: string;
  /** Read every kind the current cluster serves, not only the app's own. */
  everything?: boolean;
  limitPerContext?: number;
  enabled?: boolean;
  debounceMs?: number;
  /**
   * Bump to run the same request again. A retry after a cluster failed
   * asks an identical question, so nothing else in the key changes and
   * without this the effect would correctly decide there is nothing to do.
   */
  attempt?: number;
}

export interface ResourceSearchResult {
  /** Identifies a request across debounce, streaming and its terminal answer. */
  key: string;
  hits: SearchHit[];
  /** Every requested cluster, in request order. */
  clusters: ClusterSearchState[];
  /** True while at least one cluster is still working. */
  isSearching: boolean;
  /** The search itself could not start (bad query, no cluster, …). */
  error: string | null;
  interruption: "retrying" | "failed" | null;
}

const IDLE: ResourceSearchResult = {
  key: "",
  hits: [],
  clusters: [],
  isSearching: false,
  error: null,
  interruption: null,
};

function fromTarget(target: SearchTarget): ClusterSearchState {
  return {
    context: target.context,
    status: target.status,
    reason: target.reason,
    message: target.message,
    matched: 0,
    truncated: false,
    searched: [],
    unreadable: [],
    loading: [],
  };
}

function isTerminal(status: SearchContextStatus): boolean {
  return status === "done" || status === "failed" || status === "skipped";
}

/** Results and actions expire together, including on silent credential renewal. */
export function useSearchClientKey() {
  const context = useClusterStore((s) => s.currentContext);
  const attempt = useClusterStore((s) => s.connectionAttemptId);
  const renewals = useRenewals();
  return JSON.stringify([context, attempt, renewals]);
}

/**
 * Runs a debounced resource search across one, several, or all
 * clusters and streams the results back as each cluster answers.
 *
 * Two guarantees the consumer can rely on:
 * - A cluster is never silently absent. Every requested context shows
 *   up in `clusters` with a status, so "this cluster failed" and "this
 *   cluster matched nothing" are never the same empty list.
 * - A superseded query is cancelled, not just ignored: the previous
 *   search is cancelled on the backend before the next one starts.
 *
 * Same deferred-start handshake as `useResourceWatch` — the backend
 * fan-out is gated until `listen()` has resolved, so the first cluster
 * to answer cannot emit into the void.
 */
export function useResourceSearch({
  query,
  contexts,
  allContexts = false,
  scope: namespaces = null,
  connectContexts,
  kinds,
  session,
  everything = false,
  limitPerContext,
  enabled = true,
  debounceMs = DEFAULT_DEBOUNCE_MS,
  attempt = 0,
}: UseResourceSearchOptions): ResourceSearchResult {
  // The key the state belongs to, and the set of clusters it is about.
  // Keeping them inside state lets the hook answer for a query it has
  // not run yet without resetting state from inside the effect (and
  // briefly showing the previous query's results under the new one).
  const [state, setState] = useState<ResourceSearchResult & { scope: string }>({
    ...IDLE,
    scope: "",
  });

  // Consumers build these arrays inline, so the effect depends on
  // their contents rather than their identity — and rebuilds the
  // arrays from these keys, so there is nothing to keep in sync.
  const contextsKey = (contexts ?? []).join(SEP);
  const approvals = (connectContexts ?? []).join(SEP);
  const kindsKey = (kinds ?? []).join(SEP);
  const namespacesKey = namespaces ? namespaces.join(SEP) : null;

  const trimmed = query.trim();
  const active = enabled && isSearchable(trimmed);

  /** Which clusters are being asked, regardless of what they are asked. */
  const client = useSearchClientKey();
  const scope = JSON.stringify([contextsKey, allContexts, client]);

  const request = active
    ? JSON.stringify([
        trimmed,
        scope,
        kindsKey,
        namespacesKey,
        approvals,
        attempt,
        session,
        everything,
        limitPerContext,
      ])
    : "";

  const [retry, setRetry] = useState<{
    request: string;
    waitMs: number;
  } | null>(null);
  if (retry && retry.request !== request) setRetry(null);
  const replay = retry?.request === request;
  const waitMs = replay ? retry.waitMs : debounceMs;
  const key = replay ? `${request}:retry` : request;

  useEffect(() => {
    if (!active) return;

    let disposed = false;
    let searchId: string | null = null;
    const unlisteners: Array<() => void> = [];

    const stop = () => {
      disposed = true;
      while (unlisteners.length > 0) unlisteners.pop()?.();
      if (searchId) {
        const id = searchId;
        searchId = null;
        // Fire and forget: the backend also supersedes an older search
        // when a new one starts, so a lost cancel cannot leak a fan-out.
        commands.cancelResourceSearch(id).catch(() => {});
      }
    };

    const timer = window.setTimeout(async () => {
      try {
        const handle = await commands.startResourceSearch({
          query: trimmed,
          contexts: contextsKey ? contextsKey.split(SEP) : [],
          allContexts,
          scope: namespacesKey === null ? undefined : namespacesKey.split(SEP),
          kinds: kindsKey ? kindsKey.split(SEP) : undefined,
          session,
          everything,
          connectContexts: !replay && approvals ? approvals.split(SEP) : [],
          limitPerContext: limitPerContext ?? undefined,
        });
        if (disposed) {
          await commands.cancelResourceSearch(handle.searchId).catch(() => {});
          return;
        }
        searchId = handle.searchId;

        const clusters = handle.targets.map(fromTarget);
        const pending = new Set(
          clusters.filter((c) => !isTerminal(c.status)).map((c) => c.context)
        );
        setState({
          key,
          scope,
          hits: [],
          clusters,
          isSearching: pending.size > 0,
          error: null,
          interruption: null,
        });

        const off = await listenAll([
          listenBridgeLag((_, waitMs) => {
            if (disposed || pending.size === 0) return;
            // Invalidate the stream before a trailing Done can seal a partial answer.
            stop();
            if (replay)
              setState({ ...IDLE, key, scope, interruption: "failed" });
            else setRetry({ request, waitMs });
          }),
          listenEvent("search-hits", (event) => {
            if (event.payload.search_id !== searchId) return;
            setState((prev) => ({
              ...prev,
              hits: event.payload.replace
                ? prev.hits
                    .filter((hit) => hit.context !== event.payload.context)
                    .concat(event.payload.hits)
                : [...prev.hits, ...event.payload.hits],
            }));
          }),
          listenEvent("search-status", (event) => {
            const payload = event.payload;
            if (payload.search_id !== searchId) return;
            if (isTerminal(payload.status)) pending.delete(payload.context);
            setState((prev) => {
              const clusters = prev.clusters.map((cluster) =>
                cluster.context === payload.context
                  ? {
                      context: payload.context,
                      status: payload.status,
                      reason: payload.reason,
                      message: payload.message,
                      matched: payload.matched,
                      truncated: payload.truncated,
                      searched: payload.searched,
                      unreadable: payload.unreadable,
                      loading: payload.loading,
                    }
                  : cluster
              );
              return {
                ...prev,
                clusters,
                isSearching: clusters.some((c) => !isTerminal(c.status)),
              };
            });
          }),
        ]);

        if (disposed) {
          off();
          return;
        }
        unlisteners.push(off);

        // Listeners installed — release the backend's gate.
        await commands.resourceSearchSubscribed(handle.searchId);
      } catch (error) {
        if (disposed) return;
        stop();
        setState({ ...IDLE, key, scope, error: errorToShow(error) });
      }
    }, waitMs);

    return () => {
      window.clearTimeout(timer);
      stop();
    };
  }, [
    active,
    key,
    trimmed,
    contextsKey,
    kindsKey,
    allContexts,
    namespacesKey,
    approvals,
    replay,
    request,
    limitPerContext,
    waitMs,
    attempt,
    session,
    everything,
    scope,
  ]);

  return useMemo(() => {
    if (state.key !== key) {
      // Debouncing, or a stale answer to a query that has moved on. The
      // hits belong to the old query and go; the roster does not, and
      // dropping it would flash "no clusters answered" over a fan-out
      // that is still standing — once per keystroke.
      const carried =
        state.scope === scope
          ? state.clusters.map((cluster) =>
              // A cluster nobody connected is not about to be searched
              // either, so it keeps saying so.
              cluster.status === "skipped"
                ? cluster
                : {
                    ...cluster,
                    status: "searching" as const,
                    matched: 0,
                    truncated: false,
                    searched: [],
                    unreadable: [],
                    loading: [],
                  }
            )
          : [];
      return {
        key,
        hits: [],
        clusters: carried,
        isSearching: active,
        error: null,
        interruption: replay ? ("retrying" as const) : null,
      };
    }
    const { scope: _scope, ...result } = state;
    return result;
  }, [state, key, active, scope, replay]);
}
