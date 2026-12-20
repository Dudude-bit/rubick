import { create } from "zustand";

import type { YamlSubject } from "@/generated/types";
import { appliedAddress } from "@/lib/apply-error";
import { isRefusal, isUnanswered } from "@/lib/error-utils";
import { shownError, shownPath } from "@/lib/hide-paths";
import { withoutCredentials } from "@/lib/redact";
import {
  checkOrigin,
  failureSource,
  knownOrigin,
  type Origin,
  type OwnerCheck,
} from "@/lib/command-origin";
import { keptByName } from "@/lib/kept-by-name";
import { useActivityPanelStore } from "@/stores/activityPanelStore";
import { useClusterStore, waitForKubeconfig } from "@/stores/clusterStore";

export type WriteOutcome = "refused" | "failed" | "unanswered";

export interface WriteRecord {
  id: number;
  at: number;
  context: string | null;
  title: string;
  document?: string;
  said: string;
  outcome: WriteOutcome;
}

const KEPT = 50;
const recorded = new WeakSet<object>();
let next = 0;

interface WriteLogState {
  records: WriteRecord[];
  pending: WriteRecord[];
  retries: ReadonlyMap<WriteRecord, () => void>;
  previous: WriteRecord[];
  clear: (context: string | null) => void;
  clearPrevious: () => void;
}

const newest = (a: WriteRecord, b: WriteRecord) => b.id - a.id;
const recent = (rows: WriteRecord[]) => rows.sort(newest).slice(0, KEPT);
const checks = new WeakMap<WriteRecord, AbortController>();

export const useWriteLog = create<WriteLogState>((set) => ({
  records: [],
  pending: [],
  retries: new Map(),
  previous: [],
  clear: (context) =>
    set(({ records, pending }) => ({
      records: records.filter((row) => row.context !== context),
      pending: pending.filter((row) => row.context !== context),
    })),
  clearPrevious: () => set({ previous: [] }),
}));

useWriteLog.subscribe((now, before) => {
  for (const row of before.pending)
    if (!now.pending.includes(row)) checks.get(row)?.abort();
  if (now.pending !== before.pending && now.retries.size) {
    const retries = new Map(now.retries);
    for (const row of retries.keys())
      if (!now.pending.includes(row)) retries.delete(row);
    if (retries.size !== now.retries.size) useWriteLog.setState({ retries });
  }
  const panel = useActivityPanelStore.getState();
  if (!panel.unseen.size) return;
  const kept = new Set(
    [...now.records, ...now.pending].map((row) => row.context)
  );
  const unseen = new Map(panel.unseen);
  for (const [context, tab] of unseen)
    if (tab === "writes" && !kept.has(context)) unseen.delete(context);
  if (unseen.size !== panel.unseen.size)
    useActivityPanelStore.setState({ unseen });
});

keptByName(
  (released) => {
    useWriteLog.setState(({ records, pending, previous }) => ({
      records: records.filter((row) => !released(row.context)),
      pending: pending.filter((row) => !released(row.context)),
      previous: recent([
        ...previous,
        ...records.filter((row) => released(row.context)),
        ...pending.filter((row) => released(row.context)),
      ]),
    }));
  },
  { unheld: true }
);

export function writesFor(
  context: string | null,
  records: WriteRecord[],
  pending: WriteRecord[]
) {
  return [...records, ...pending]
    .filter((row) => row.context === context)
    .sort(newest);
}

/** A provisional outcome must remain readable without displacing another connection's confirmed entries. */
export function recordWriteFailure(
  title: string,
  error: unknown,
  subject?: YamlSubject
) {
  if (typeof error === "object" && error !== null) {
    if (recorded.has(error)) return;
    recorded.add(error);
  }
  const origin = failureSource(error);
  const { context } = origin;
  const document = subject && appliedAddress(subject);
  const row: WriteRecord = {
    id: next++,
    at: Date.now(),
    context,
    ...(document ? { document } : {}),
    title: shownPath(withoutCredentials(title)).replace(/\s*[?\uFF1F]\s*$/, ""),
    said: shownError(error).description,
    outcome: isUnanswered(error)
      ? "unanswered"
      : isRefusal(error)
        ? "refused"
        : "failed",
  };
  if (!knownOrigin(origin)) {
    useWriteLog.setState(({ previous }) => ({
      previous: recent([row, ...previous]),
    }));
    return;
  }
  const controller = new AbortController();
  const settle = (owner: OwnerCheck) => {
    if (controller.signal.aborted) return;
    if (owner === "unknown" && knownOrigin(origin) && origin.confirmation) {
      const verify = origin.confirmation;
      const retry = () => {
        const { retries } = useWriteLog.getState();
        if (controller.signal.aborted || retries.get(row) !== retry) return;
        const rest = new Map(retries);
        rest.delete(row);
        useWriteLog.setState({ retries: rest });
        void verify(controller.signal).then(settle);
      };
      useWriteLog.setState(({ retries }) => ({
        retries: new Map(retries).set(row, retry),
      }));
      return;
    }
    const current = owner === "current" && knownOrigin(origin);
    useWriteLog.setState(({ pending, records, previous }) => ({
      pending: pending.filter((item) => item !== row),
      ...(current
        ? { records: recent([row, ...records]) }
        : { previous: recent([row, ...previous]) }),
    }));
  };
  const check = writeConfirmation(origin, controller.signal, settle);
  if (check) {
    checks.set(row, controller);
    useWriteLog.setState(({ pending }) => ({
      pending: recent([row, ...pending]),
    }));
    void check.then(settle);
  } else {
    useWriteLog.setState(({ records }) => ({
      records: recent([row, ...records]),
    }));
  }
  if (context === useClusterStore.getState().currentContext)
    useActivityPanelStore.getState().markUnseen("writes", context);
}

export function writeConfirmation(
  origin: Origin,
  signal: AbortSignal,
  onConfirmed?: (owner: OwnerCheck) => void
): Promise<OwnerCheck> | undefined {
  if (origin.confirmation) return origin.confirmation(signal, onConfirmed);
  if (
    !origin.context ||
    !useClusterStore.getState().checkingEntries.includes(origin.context)
  )
    return;
  return checkOrigin(origin, signal, async (lifetime) => {
    await waitForKubeconfig(origin.context, lifetime);
    return "current";
  });
}
