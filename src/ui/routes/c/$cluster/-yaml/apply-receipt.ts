import type { AppliedDocument } from "@/generated/types";
import { commands } from "@/lib/commands";
import { errorCode, ERROR_CODES } from "@/lib/error-utils";
import {
  knownOrigin,
  onOrigin,
  type Origin,
  type OwnerCheck,
} from "@/lib/command-origin";
import { currentConnection } from "@/lib/refusals";
import { useClusterStore, waitForKubeconfig } from "@/stores/clusterStore";
import {
  editorSession,
  rejectYamlBinding,
  useYamlEditorStore,
} from "@/stores/yamlEditorStore";
import { askableKind } from "@/lib/tell-me-when";
import { guardedOf } from "@/lib/access";

export function targetOf({ subject }: AppliedDocument) {
  if (!subject) return null;
  const { group, kind, namespace, name } = subject;
  const target = guardedOf(kind, namespace, name);
  return target?.group === group && target.namespace === namespace
    ? target
    : null;
}

export function rolloutOf(document: AppliedDocument) {
  if (document.outcome.says !== "applied" || !targetOf(document)) return null;
  const { kind, namespace, name } = document.subject;
  const workload = askableKind(kind);
  if (!workload || workload === "Pod" || workload === "Job") return null;
  return { kind: workload, namespace, name };
}

// An Apply may outlive both its dialog and the entire file recheck.
export function followApply(sent: Origin, editorId: string, session: number) {
  const { context } = sent;
  const connection = currentConnection();
  const waiting = () =>
    context !== null &&
    useClusterStore.getState().checkingEntries.includes(context);
  let interrupted = waiting();
  const stop = useClusterStore.subscribe(() => {
    if (waiting()) interrupted = true;
  });
  const original = () =>
    editorSession() === session &&
    useYamlEditorStore.getState().open &&
    useClusterStore.getState().currentContext === context;
  let retired = false;
  const previous = () =>
    retired ||
    !knownOrigin(sent) ||
    (original() && useYamlEditorStore.getState().editorId !== editorId);
  const active = () => {
    const now = useClusterStore.getState();
    return (
      !previous() &&
      now.isConnected &&
      now.currentContext === context &&
      currentConnection() === connection &&
      !waiting() &&
      !(original() && useYamlEditorStore.getState().bindingCheck)
    );
  };

  // A new file check supersedes this IPC reply, even if it eventually says yes.
  const verify = (signal?: AbortSignal): Promise<OwnerCheck | null> =>
    new Promise((resolve) => {
      let superseded = false;
      const cancel = () => {
        superseded = true;
        off();
        signal?.removeEventListener("abort", cancel);
        resolve(null);
      };
      const off = useClusterStore.subscribe(() => {
        if (waiting()) cancel();
      });
      signal?.addEventListener("abort", cancel, { once: true });
      const done = (answer: { ok: true } | { ok: false; error: unknown }) => {
        off();
        signal?.removeEventListener("abort", cancel);
        if (superseded) return;
        if (previous()) return resolve("previous");
        if (answer.ok) return resolve("current");
        const { error } = answer;
        if (errorCode(error) === ERROR_CODES.NOT_CONNECTED) {
          rejectYamlBinding(session, editorId);
          return resolve("previous");
        }
        resolve("unknown");
      };
      void onOrigin(sent, () =>
        commands.verifyYamlEdit(editorId, context)
      ).then(
        () => done({ ok: true }),
        (error: unknown) => done({ ok: false, error })
      );
    });

  // The log and a notice can release their interest in the same IPC at different times.
  const checkClosed = () => {
    const { checkingEntries } = useClusterStore.getState();
    const checkedOn = currentConnection();
    const controller = new AbortController();
    const answer = verify(controller.signal);
    let readers = 0;
    const read = async (signal?: AbortSignal) => {
      readers++;
      const leave = () => {
        if (--readers === 0) controller.abort();
      };
      signal?.addEventListener("abort", leave, { once: true });
      try {
        return await answer;
      } finally {
        signal?.removeEventListener("abort", leave);
        if (!signal?.aborted) leave();
      }
    };
    const valid = () =>
      checkingEntries === useClusterStore.getState().checkingEntries &&
      checkedOn === currentConnection();
    return { read, valid };
  };
  let probe: ReturnType<typeof checkClosed> | undefined;
  const confirm = async (
    signal?: AbortSignal,
    first = false
  ): Promise<OwnerCheck> => {
    while (!signal?.aborted) {
      if (previous()) return "previous";
      if (waiting()) {
        await waitForKubeconfig(context, signal);
        continue;
      }
      if (!original()) {
        if (!probe?.valid()) probe = checkClosed();
        const request = probe;
        const answer = await request.read(signal);
        if (answer === "unknown" && request === probe) probe = undefined;
        if (
          answer !== null &&
          request.valid() &&
          !(original() && useYamlEditorStore.getState().bindingCheck)
        )
          return previous() ? "previous" : answer;
        if (request === probe) probe = undefined;
        continue;
      }
      const check = useYamlEditorStore.getState().bindingCheck;
      if (!check) return "current";
      // Retry can settle the log without silently starting a watch we said was skipped.
      if (first && check.status === "failed") return "unknown";
      await new Promise<void>((ready) => {
        const finish = () => {
          signal?.removeEventListener("abort", finish);
          off();
          ready();
        };
        const off = useYamlEditorStore.subscribe((editor) => {
          if (editor.bindingCheck !== check || !original() || previous())
            finish();
        });
        signal?.addEventListener("abort", finish, { once: true });
      });
      if (check.status === "failed" && !original())
        return previous() ? "previous" : "unknown";
    }
    return "unknown";
  };
  // An unknown answer ends this attempt, but another reader may settle the same receipt.
  const pending = new Set<(answer: OwnerCheck) => void>();
  const check = async (
    signal: AbortSignal | undefined,
    onConfirmed?: (owner: OwnerCheck) => void,
    first = false
  ): Promise<OwnerCheck> => {
    if (signal?.aborted) return "unknown";
    const lifetime = new AbortController();
    const abortCheck = () => lifetime.abort();
    sent.retired.addEventListener("abort", abortCheck, { once: true });
    signal?.addEventListener("abort", abortCheck, { once: true });
    let answer: OwnerCheck;
    try {
      answer = await confirm(lifetime.signal, first);
    } finally {
      sent.retired.removeEventListener("abort", abortCheck);
      signal?.removeEventListener("abort", abortCheck);
    }
    if (signal?.aborted) return "unknown";
    const owner = previous() ? "previous" : answer;
    if (owner !== "unknown") {
      for (const receive of pending) receive(owner);
      pending.clear();
    } else if (signal && onConfirmed) {
      const cancel = () => {
        pending.delete(receive);
        signal.removeEventListener("abort", cancel);
        sent.retired.removeEventListener("abort", retire);
      };
      const receive = (result: OwnerCheck) => {
        cancel();
        onConfirmed(result);
      };
      const retire = () => receive("previous");
      pending.add(receive);
      signal.addEventListener("abort", cancel, { once: true });
      sent.retired.addEventListener("abort", retire, { once: true });
    }
    return owner;
  };
  return {
    active,
    firstCheck: () => check(undefined, undefined, true),
    verify: async () => active() && (await verify()) === "current" && active(),
    answered: (replaced: boolean, tracking = false) => {
      stop();
      if (replaced || previous()) {
        retired = true;
        sent.confirmation = async () => "previous";
        return null;
      }
      if (!interrupted && tracking && original() && active())
        void useYamlEditorStore.getState().verifyBinding(sent);
      if (interrupted || tracking) sent.confirmation = check;
      return sent;
    },
  };
}
