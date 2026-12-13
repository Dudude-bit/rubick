import { useState, useRef, useCallback, useEffect } from "react";
import { useNowSeconds } from "@/hooks/useNow";
import { commands } from "@/lib/commands";
import { askAgain } from "@/lib/refusals";
import { errorCode, errorToShow, isUnanswered } from "@/lib/error-utils";
import { commandOrigin, fromCommand, onOrigin } from "@/lib/command-origin";
import { shownPath } from "@/lib/hide-paths";
import { withoutCredentials } from "@/lib/redact";
import {
  toastError,
  toastedUnanswered,
  toastWriteError,
} from "@/lib/toast-error";
import { translate } from "@/i18n";
import { currentLocale } from "@/stores/localeStore";
import { useT, type T } from "@/i18n/useT";
import { requiredUid } from "./useReadUid";
import type {
  DebugConfig,
  DebugOperation,
  DebugResult,
  DebugStatus,
  MadePod,
} from "@/generated/types";

/**
 * Why a debug session failed, and what became of the pod it made: a copy
 * left running is the workload a second time, so it is never left unsaid.
 */
export function debugFailureWords(
  error: string,
  pod: MadePod | null | undefined,
  t: T,
  op?: DebugOperation
): string {
  if (!pod) return error;
  const fate = t("action", pod.deleted ? "debugPodRemoved" : "debugPodLeft", {
    pod: op ? debugLocation(op, t) : pod.name,
  });
  return `${error}. ${fate}`;
}

export type DebugOperationState =
  | "idle"
  | "creating"
  | "polling"
  | "ready"
  | "failed"
  | "unread"
  | "timeout";

interface UseDebugOperationOptions {
  onReady: (result: DebugResult) => void;
  /** `pod` is what the operation made in the cluster, removed or still there. */
  onError: (error: unknown, pod?: MadePod | null, op?: DebugOperation) => void;
  onTimeout: (operation: DebugOperation) => void;
  pollInterval?: number;
}

type Attempt = {
  origin: ReturnType<typeof commandOrigin>;
  operation?: DebugOperation;
  timer?: ReturnType<typeof setTimeout>;
  paused?: "timeout" | "unread";
};

type Target = { name: string; namespace: string; ephemeral?: boolean };

function creationError(
  error: unknown,
  origin: Attempt["origin"],
  target: Target
) {
  if (!isUnanswered(error)) return error;
  const location = [origin.context, target.namespace]
    .filter(Boolean)
    .join(" · ");
  const details = translate(
    currentLocale(),
    "action",
    target.ephemeral ? "debugCheckEphemeral" : "debugCheckPods",
    {
      location: shownPath(withoutCredentials(location)),
      target: target.name,
      reason: errorToShow(error),
    }
  );
  return fromCommand(
    new Error(details, { cause: { code: errorCode(error) } }),
    origin
  );
}

export function debugLocation(op: DebugOperation, t: T) {
  return t("action", "debugLocation", {
    context: shownPath(withoutCredentials(op.context)),
    pod: `${op.namespace}/${op.podName}`,
  });
}

async function release(op: DebugOperation) {
  try {
    await commands.releaseDebugOperation(op.id, op.podUid);
  } catch (error) {
    toastError(
      translate(currentLocale(), "action", "debugReleaseFailed"),
      error
    );
  }
}

async function discard(origin: Attempt["origin"], op: DebugOperation) {
  if (op.operationType === "ephemeral") {
    await release(op);
    return false;
  }
  try {
    await onOrigin(origin, () =>
      commands.cancelDebugOperation(op.id, op.podUid)
    );
    return true;
  } catch (error) {
    const locale = currentLocale();
    const details = translate(locale, "action", "debugCleanupUnconfirmed", {
      context: shownPath(withoutCredentials(op.context)),
      pod: `${op.namespace}/${op.podName}`,
      reason: errorToShow(error),
    });
    const failure = fromCommand(
      new Error(details, { cause: { code: errorCode(error) } }),
      { ...origin, context: op.context }
    );
    toastWriteError(translate(locale, "action", "failedToDeletePod"), failure);
    return false;
  }
}

export function useDebugOperation({
  onReady,
  onError,
  onTimeout,
  pollInterval = 2000,
}: UseDebugOperationOptions) {
  const t = useT();
  const [state, setState] = useState<DebugOperationState>("idle");
  const [operation, setOperation] = useState<DebugOperation | null>(null);
  const [statusReason, setStatusReason] = useState<string | null>(null);
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const now = useNowSeconds(state === "polling");
  const elapsedSeconds =
    startedAt === null
      ? 0
      : Math.max(0, Math.floor(now / 1000) - Math.floor(startedAt / 1000));

  // Identity lasts from before POST until the reader's decision, including timeout.
  const active = useRef<Attempt | null>(null);
  const detach = useCallback((target?: DebugOperation) => {
    const current = active.current;
    if (
      !current ||
      (target &&
        (target.id !== current.operation?.id ||
          target.podUid !== current.operation.podUid))
    )
      return null;
    active.current = null;
    clearTimeout(current.timer);
    return current;
  }, []);

  const clear = useCallback(() => {
    setState("idle");
    setOperation(null);
    setStatusReason(null);
    setStartedAt(null);
  }, []);

  const startPolling = useCallback(
    (attempt: Attempt, op: DebugOperation) => {
      setState("polling");
      setStartedAt(Date.now());
      setStatusReason(null);
      const poll = async () => {
        if (active.current !== attempt) return;
        let status: DebugStatus;
        try {
          status = await onOrigin(attempt.origin, () =>
            commands.getDebugStatus(op.id)
          );
        } catch (error) {
          if (active.current !== attempt) return;
          attempt.paused = "unread";
          setState("unread");
          setStatusReason(errorToShow(error));
          onTimeout(op);
          return;
        }
        if (active.current !== attempt) return;
        switch (status.type) {
          case "pending":
            setStatusReason(status.reason);
            attempt.timer = setTimeout(poll, pollInterval);
            break;
          case "ready":
            detach(op);
            void release(op);
            setState("ready");
            onReady(status.result);
            break;
          case "failed":
            detach(op);
            setState("failed");
            onError(status.error, status.pod, op);
            break;
          case "timeout":
            attempt.paused = "timeout";
            setState("timeout");
            onTimeout(op);
            break;
        }
      };
      void poll();
    },
    [detach, pollInterval, onReady, onError, onTimeout]
  );

  const start = useCallback(
    async (target: Target, create: () => Promise<DebugOperation>) => {
      if (active.current) return;
      const attempt: Attempt = { origin: commandOrigin() };
      active.current = attempt;
      setState("creating");
      setOperation(null);
      setStartedAt(null);
      setStatusReason(null);
      let op: DebugOperation;
      try {
        op = await create();
      } catch (cause) {
        const error = creationError(cause, attempt.origin, target);
        if (active.current !== attempt) {
          toastedUnanswered(
            error,
            translate(currentLocale(), "action", "startDebug")
          );
          return;
        }
        detach();
        setState("failed");
        onError(error);
        return;
      }
      attempt.origin = { ...attempt.origin, context: op.context };
      if (active.current !== attempt) {
        await discard(attempt.origin, op);
        return;
      }
      attempt.operation = op;
      setOperation(op);
      startPolling(attempt, op);
    },
    [detach, startPolling, onError]
  );

  const startEphemeral = useCallback(
    (
      podName: string,
      namespace: string,
      config: DebugConfig,
      expectedUid: string
    ) =>
      start({ name: podName, namespace, ephemeral: true }, () =>
        commands.debugPodEphemeral(
          podName,
          namespace,
          config,
          requiredUid(expectedUid, t)
        )
      ),
    [start, t]
  );

  const startCopyPod = useCallback(
    (
      podName: string,
      namespace: string,
      config: DebugConfig,
      expectedUid: string
    ) =>
      start({ name: podName, namespace }, () =>
        commands.debugPodCopy(
          podName,
          namespace,
          config,
          requiredUid(expectedUid, t)
        )
      ),
    [start, t]
  );

  const startNodeDebug = useCallback(
    (
      nodeName: string,
      namespace: string,
      config: DebugConfig,
      expectedUid: string | undefined
    ) =>
      start({ name: nodeName, namespace }, () =>
        commands.debugNode(
          nodeName,
          namespace,
          config,
          requiredUid(expectedUid, t)
        )
      ),
    [start, t]
  );

  const cancel = useCallback(
    async (target?: DebugOperation) => {
      const attempt = detach(target);
      if (!attempt) return false;
      clear();
      return attempt.operation
        ? discard(attempt.origin, attempt.operation)
        : false;
    },
    [clear, detach]
  );

  const leave = useCallback(
    async (target?: DebugOperation) => {
      const attempt = detach(target);
      if (!attempt) return;
      clear();
      if (attempt.operation) await release(attempt.operation);
    },
    [clear, detach]
  );

  const continueWaiting = useCallback(async () => {
    const attempt = active.current;
    if (!attempt?.operation || !attempt.paused) return;
    const op = attempt.operation;
    const extend = attempt.paused === "timeout";
    attempt.paused = undefined;
    setState("polling");
    if (extend) {
      try {
        await commands.extendDebugTimeout(op.id, null);
      } catch (error) {
        if (active.current !== attempt) return;
        attempt.paused = "timeout";
        setState("unread");
        setStatusReason(errorToShow(error));
        onTimeout(op);
        return;
      }
    }
    if (active.current === attempt) askAgain(() => startPolling(attempt, op));
  }, [startPolling, onTimeout]);

  useEffect(
    () => () => {
      const attempt = detach();
      if (attempt?.operation) void discard(attempt.origin, attempt.operation);
    },
    [detach]
  );

  return {
    state,
    operation,
    statusReason,
    elapsedSeconds,
    startEphemeral,
    startCopyPod,
    startNodeDebug,
    cancel,
    leave,
    continueWaiting,
  };
}
