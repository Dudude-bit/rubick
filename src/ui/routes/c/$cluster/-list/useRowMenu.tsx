import { useCallback, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";

import type { QuickAction } from "@/components/ui/quick-actions";
import { differentObject, uidIn } from "@/hooks/useReadUid";
import { isResourceNotFoundError } from "@/hooks/useResourceDetail";
import { peekOfRow, type PeekTarget } from "@/hooks/usePeek";
import { useObjectActions } from "../-object/useObjectActions";
import { peekQueryKey, resolveSource } from "../-peek/peek-sources";
import { STALE_TIMES } from "@/lib/refresh";
import type { ResourceKind } from "@/lib/resource-registry";
import { RowMenu, type Listed } from "./RowMenu";

/**
 * The right-click menu of a list row: open it, copy what a terminal needs,
 * and the actions the peek offers, through the same dialogs. One menu and one
 * set of dialogs per list, never per row.
 */
export function useRowMenu<Row extends Listed>({
  kind,
  getRowHref,
  getRowPeek,
  rowIsCurrent,
  question,
}: {
  kind: ResourceKind | null;
  getRowHref?: (row: Row) => string;
  getRowPeek?: (row: Row) => PeekTarget | null;
  rowIsCurrent?: (row: Row) => boolean;
  question?: string;
}) {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const [selected, setSelected] = useState<{
    row: Row;
    question?: string;
  } | null>(null);
  const row =
    selected &&
    selected.question === question &&
    (!rowIsCurrent || rowIsCurrent(selected.row))
      ? selected.row
      : null;
  const uid = uidIn(row);
  const different = (detail: unknown) =>
    !!row &&
    differentObject({ name: row.name, namespace: row.namespace, uid }, detail);
  // The object as the peek and the page read it, never the list's row: a row
  // is a summary of another shape (a pod row's containers carry no ports), and
  // until the read lands the actions know as little as the peek's do.
  const target = useMemo(
    () =>
      kind && row
        ? { kind, name: row.name, namespace: row.namespace ?? null }
        : null,
    [kind, row]
  );
  const detail = useQuery({
    queryKey: target ? peekQueryKey(target) : ["row-menu", "none"],
    queryFn: () =>
      resolveSource(target!).fetch(target!.name, target!.namespace),
    enabled: target !== null,
    staleTime: (query) =>
      different(query.state.data) ? 0 : STALE_TIMES.resourceDetail,
    retry: false,
  });
  const mismatch =
    different(detail.data) || isResourceNotFoundError(detail.error);
  if (selected && (!row || (mismatch && !detail.isFetching))) {
    setSelected(null);
    setAt(null);
  }
  // Kept after the menu closes: the dialog an item opened still needs it.
  const actions = useObjectActions({
    kind,
    name: row?.name ?? "",
    namespace: row?.namespace ?? null,
    expectedUid: uid,
    detail: mismatch ? undefined : detail.data,
    detailRead: detail,
  });
  const open = useCallback(
    (next: Row, point: { x: number; y: number }) => {
      setSelected({ row: next, question });
      setAt(point);
    },
    [question]
  );
  // A row's own Delete asks through the menu's, so the button under the
  // pointer asks exactly what the menu does.
  const { askDelete: confirmDelete } = actions;
  const askDelete = useCallback(
    (next: Row) => {
      setSelected({ row: next, question });
      confirmDelete();
    },
    [confirmDelete, question]
  );

  const element = (quickActions: QuickAction<Row>[]) => (
    <>
      {row && !mismatch && at && (
        <RowMenu
          row={row}
          kind={kind}
          href={getRowHref?.(row)}
          peek={peekOfRow(row, getRowHref, getRowPeek)}
          actions={actions}
          quickActions={quickActions}
          read={{
            pending: detail.isPending && detail.fetchStatus !== "idle",
            error: detail.error,
            onRetry: () => void detail.refetch(),
          }}
          at={at}
          onClose={() => setAt(null)}
        />
      )}
      {!mismatch && actions.dialogs}
    </>
  );
  return { open, askDelete, element };
}
