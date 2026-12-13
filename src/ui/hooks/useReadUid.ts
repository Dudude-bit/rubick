import { useCallback, useSyncExternalStore } from "react";
import {
  hashKey,
  notifyManager,
  useQueryClient,
  type QueryKey,
  type QueryState,
} from "@tanstack/react-query";

import type { T } from "@/i18n/useT";
import { queryKeys } from "@/lib/query-keys";

/** One field of the object's read on its page or peek, from the entry they share, without asking for it. */
function useReadOf<T extends string | number | null | undefined>(
  kind: string,
  namespace: string | null | undefined,
  name: string | null | undefined,
  pick: (state: QueryState | undefined) => T
): T {
  return useReadAt(queryKeys.detail(kind, namespace, name ?? undefined), pick);
}

/** One field of whatever the cache holds under `key`, without becoming one of its readers: a reader with no fetcher overwrites the fetcher a re-read would use. */
export function useReadAt<T extends string | number | null | undefined>(
  key: QueryKey,
  pick: (state: QueryState | undefined) => T
): T {
  const client = useQueryClient();
  const hash = hashKey(key);
  // Batched with the query observers' own notifications: a render forced in
  // the middle of the cache's dispatch left the page's read a poll behind.
  const subscribe = useCallback(
    (notify: () => void) => {
      const later = notifyManager.batchCalls(notify);
      return client.getQueryCache().subscribe((event) => {
        if (event.query.queryHash === hash) later();
      });
    },
    [client, hash]
  );
  return useSyncExternalStore(subscribe, () =>
    pick(client.getQueryCache().get(hash)?.state)
  );
}

/** The uid a read carries, typed (`uid`) or as the manifest has it (`metadata.uid`). */
export function uidIn(read: unknown): string | undefined {
  if (!read || typeof read !== "object") return undefined;
  const own = "uid" in read ? read.uid : undefined;
  const meta =
    "metadata" in read && read.metadata && typeof read.metadata === "object"
      ? (read.metadata as { uid?: unknown }).uid
      : undefined;
  const uid = own ?? meta;
  return typeof uid === "string" && uid !== "" ? uid : undefined;
}

/** A cached detail can still describe a previous occupant of the selected row. */
export function differentObject(
  target: { name: string; namespace?: string | null; uid?: string },
  read: unknown
): boolean {
  if (!read || typeof read !== "object") return false;
  const uid = uidIn(read);
  return (
    (!!target.uid && !!uid && uid !== target.uid) ||
    ("name" in read && read.name !== target.name) ||
    ("namespace" in read &&
      (read.namespace || null) !== (target.namespace || null))
  );
}

/** Fail before IPC when a read could not identify the object the reader chose. */
export function requiredUid(uid: string | undefined, t: T): string {
  if (!uid?.trim()) throw new Error(t("action", "writeNeedsUid"));
  return uid;
}

const MIRROR = "kubernetes.io/config.mirror";

/**
 * The uid the events about the object in `read` carry: its own, except a
 * static pod's, which its kubelet records under the hash in its mirror
 * annotation. `src/contracts/events-uid-conformance.json` holds the answers.
 */
export function eventsUidIn(kind: string, read: unknown): string | undefined {
  if (kind !== "Pod" || !read || typeof read !== "object") return uidIn(read);
  const meta = "metadata" in read ? read.metadata : undefined;
  const annotations =
    "annotations" in read
      ? read.annotations
      : meta && typeof meta === "object" && "annotations" in meta
        ? meta.annotations
        : undefined;
  const hash = (annotations as Record<string, unknown> | null | undefined)?.[
    MIRROR
  ];
  return typeof hash === "string" && hash !== "" ? hash : uidIn(read);
}

/** The uid of the object its page or peek has read: undefined until one of them has. */
export function useReadUid(
  kind: string,
  namespace: string | null | undefined,
  name: string | null | undefined,
  enabled = true
): string | undefined {
  return useReadOf(kind, namespace, name, (state) =>
    enabled ? uidIn(state?.data) : undefined
  );
}

/** The uid of whatever object the read under `key` holds. */
export const useReadUidAt = (key: QueryKey): string | undefined =>
  useReadAt(key, (state) => uidIn(state?.data));

/** The uid the events of the object its page or peek has read carry. */
export function useReadEventsUid(
  kind: string,
  namespace: string | null | undefined,
  name: string | null | undefined,
  enabled = true
): string | undefined {
  return useReadOf(kind, namespace, name, (state) =>
    enabled ? eventsUidIn(kind, state?.data) : undefined
  );
}

/** The uid the events of the `kind` object read under `key` carry. */
export const useReadEventsUidAt = (
  kind: string,
  key: QueryKey
): string | undefined =>
  useReadAt(key, (state) => eventsUidIn(kind, state?.data));

/**
 * The label selector its page or peek has read, written as the API server's
 * query text: undefined until one of them has, `null` for none.
 */
export function useReadSelector(
  kind: string,
  namespace: string | null | undefined,
  name: string | null | undefined
): string | null | undefined {
  return useReadOf(kind, namespace, name, (state) => {
    const read = state?.data;
    if (!read || typeof read !== "object" || !("selector" in read))
      return undefined;
    const selector = read.selector;
    if (!selector || typeof selector !== "object") return undefined;
    const text = Object.entries(selector as Record<string, string>)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, value]) => `${key}=${value}`)
      .join(",");
    return text || null;
  });
}

/** When its page or peek last read the object there, or its watch last delivered it; 0 where neither holds it. */
export function useReadThereAt(
  kind: string,
  namespace: string | null | undefined,
  name: string | null | undefined
): number {
  const read = useReadOf(kind, namespace, name, thereAt);
  const watched = useReadAt(
    queryKeys.objectWatch(kind, namespace, name ?? undefined),
    listedAt
  );
  return Math.max(read, watched);
}

const thereAt = (state: QueryState | undefined) =>
  state?.status === "success" && state.data != null ? state.dataUpdatedAt : 0;

// The watch answers with rows: none under the name is "not there", not an
// answer that it was, which kept a deleted pod's page asking for it forever.
const listedAt = (state: QueryState | undefined) => {
  const rows = (state?.data as { rows?: readonly unknown[] } | undefined)?.rows;
  return state?.status === "success" && rows !== undefined && rows.length > 0
    ? state.dataUpdatedAt
    : 0;
};
