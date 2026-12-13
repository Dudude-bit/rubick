import { useState, useEffect, useCallback, useRef } from "react";
import { Terminal, TerminalMetadata } from "@/components/terminal/Terminal";
import { Button } from "@/components/ui/button";
import { Play, RefreshCw } from "lucide-react";
import { StreamFailure } from "@/components/terminal/StreamFailure";
import { Unknown } from "@/components/ui/unknown";
import { commands } from "@/lib/commands";
import { podContainers } from "@/lib/container-sequence";
import {
  normalizeTauriError,
  ERROR_CODES,
  errorCode,
  isRefusal,
} from "@/lib/error-utils";
import { describeTermination } from "@/lib/pod-status";
import { listenForStreamFailure } from "@/lib/stream-failure";
import { listenAll, listenEvent } from "@/lib/events";
import { toastWriteError } from "@/lib/toast-error";
import { useT } from "@/i18n/useT";
import { useClusterStore } from "@/stores/clusterStore";
import { useScopeTabStore } from "@/stores/scopeTabStore";
import {
  closeShell,
  endShell,
  keptOn,
  scrollbackOf,
  useKeptShellStore,
} from "@/stores/keptShellStore";

export interface PodTerminalProps {
  podName: string;
  namespace: string;
  /** The pod the reader asked about: one re-created under the name is another. */
  uid: string;
  containerName: string;
  /**
   * Spends the reader's ask for this shell, once. The only thing that lets
   * the pane open one by itself; a pane mounted again finds it spent.
   */
  claim: () => boolean;
  onClose?: () => void;
}

/**
 * Pod-specific terminal wrapper: attaches to the shell this tab already keeps
 * here, or opens the one the reader asked for, and ends it when the reader or
 * the pod does. Going away does not end it; its tab does (`useKeptShells`).
 */
export function PodTerminal({
  podName,
  namespace,
  uid,
  containerName,
  claim,
  onClose,
}: PodTerminalProps) {
  const t = useT();
  const [kept] = useState(() => {
    const shell = keptOn(useKeptShellStore.getState().shells, {
      tab: useScopeTabStore.getState().activeId,
      context: useClusterStore.getState().currentContext,
      namespace,
      pod: podName,
    });
    return shell?.uid === uid && shell.container === containerName
      ? shell.id
      : null;
  });
  const [sessionId, setSessionId] = useState<string | null>(kept);
  const [error, setError] = useState<string | null>(null);
  // The cluster's no, which no reconnect answers: only a change of access does.
  const [refused, setRefused] = useState<unknown>(null);
  const [unavailableReason, setUnavailableReason] = useState<string | null>(
    null
  );
  const [isConnecting, setIsConnecting] = useState(false);
  const [ended, setEnded] = useState(false);
  const [listenersReady, setListenersReady] = useState(false);
  const [listenAttempt, setListenAttempt] = useState(0);
  const opening = useRef(false);
  const closing = useRef(false);
  const connectAttemptRef = useRef(0);
  const sessionIdRef = useRef<string | null>(kept);
  // The shell opens at the pane's size, so it never has to be told one later.
  const sizeRef = useRef<{ cols: number; rows: number } | null>(null);
  const [measured, setMeasured] = useState(false);
  const onSize = useCallback((cols: number, rows: number) => {
    sizeRef.current = { cols, rows };
    setMeasured(true);
  }, []);

  const metadata: TerminalMetadata = {
    title: podName,
    subtitle: containerName,
  };

  // Connect to pod
  const connect = useCallback(async () => {
    if (opening.current || closing.current) return;
    if (!listenersReady) {
      setError(null);
      setListenAttempt((previous) => previous + 1);
      return;
    }
    opening.current = true;
    sessionIdRef.current = null;
    setSessionId(null);
    const tab = useScopeTabStore.getState().activeId;
    const { currentContext, connectionAttemptId } = useClusterStore.getState();
    const attemptId = connectAttemptRef.current + 1;
    connectAttemptRef.current = attemptId;

    setIsConnecting(true);
    setError(null);
    setRefused(null);
    setUnavailableReason(null);

    try {
      const sid = await commands.openPodShell(
        namespace,
        podName,
        containerName,
        null,
        sizeRef.current?.cols ?? null,
        sizeRef.current?.rows ?? null
      );

      if (
        connectAttemptRef.current !== attemptId ||
        useScopeTabStore.getState().activeId !== tab ||
        useClusterStore.getState().currentContext !== currentContext ||
        useClusterStore.getState().connectionAttemptId !== connectionAttemptId
      ) {
        await endShell(sid);
        return;
      }

      useKeptShellStore.getState().keep({
        id: sid,
        tab,
        context: currentContext ?? "",
        namespace,
        pod: podName,
        uid,
        container: containerName,
      });
      sessionIdRef.current = sid;
      setSessionId(sid);
      setEnded(false);
    } catch (err) {
      if (connectAttemptRef.current === attemptId) {
        if (isRefusal(err)) setRefused(err);
        else setError(normalizeTauriError(err));
      }
    } finally {
      opening.current = false;
      if (connectAttemptRef.current === attemptId) setIsConnecting(false);
    }
  }, [namespace, podName, uid, containerName, listenersReady]);

  const disconnect = useCallback(() => {
    const sid = sessionIdRef.current;
    if (!sid) return;
    sessionIdRef.current = null;
    void endShell(sid);
    setSessionId(null);
  }, []);

  const sessionEnded = useCallback((id: string) => {
    if (sessionIdRef.current !== id) return;
    sessionIdRef.current = null;
    useKeptShellStore.getState().forget(id);
    // Keep xterm mounted with its transcript until a new shell is requested.
    setEnded(true);
  }, []);

  // The child releases the terminal gate. Do not give it an id until the
  // parent can also hear a failure of the exec upgrade.
  useEffect(() => {
    let disposed = false;
    const ready = listenAll([
      listenEvent("terminal-closed", ({ payload }) => {
        if (!disposed) sessionEnded(payload.session_id);
      }),
      listenForStreamFailure(
        () => (disposed ? null : sessionIdRef.current),
        (failure) => {
          sessionIdRef.current = null;
          setSessionId(null);
          setIsConnecting(false);
          if (failure.kind === "refused") {
            setRefused({
              code: ERROR_CODES.PERMISSION,
              message: failure.message,
            });
          } else if (failure.kind === "gone") {
            setUnavailableReason(failure.message);
          } else {
            setError(failure.message);
          }
        }
      ),
    ]);
    let stop: (() => void) | undefined;
    void ready.then(
      (off) => {
        if (disposed) off();
        else {
          stop = off;
          setListenersReady(true);
        }
      },
      (error) => {
        if (!disposed) setError(normalizeTauriError(error));
      }
    );
    return () => {
      disposed = true;
      stop?.();
    };
  }, [listenAttempt, sessionEnded]);

  // Opens once the pane has its size, unless there is a kept one to attach
  // to, and only on an ask nobody has spent: a pane that comes back after its
  // shell died has neither, and says the shell ended. A shell still being
  // opened when the pane goes is closed by `connect` when its id arrives; an
  // open one stays with its tab.
  useEffect(() => {
    if (!measured || !listenersReady || kept) return;
    if (claim()) connect();
    else onClose?.();
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [measured, listenersReady]);
  useEffect(
    () => () => {
      connectAttemptRef.current += 1;
    },
    []
  );
  const replay = useCallback(() => scrollbackOf(sessionIdRef.current), []);

  // Poll for pod status while connected
  useEffect(() => {
    if (!sessionId || !listenersReady || ended) return;

    let cancelled = false;

    const checkPodState = async () => {
      if (cancelled) return;

      try {
        const pod = await commands.getPod(podName, namespace);
        if (cancelled || sessionIdRef.current !== sessionId) return;

        // Both lists: a shell attached to a sidecar is attached to an
        // entry of `.initContainers`, and looking for it in `.containers`
        // found nothing and left the pane open over a dead process.
        const container = podContainers(pod).find(
          (item) => item.name === containerName
        );

        if (container?.state.type === "terminated") {
          setUnavailableReason(
            t("empty", "containerTerminated", {
              detail: describeTermination(container.state.termination),
            })
          );
          disconnect();
          return;
        }

        // The word kubectl prints, not the raw phase, and through the
        // catalogue rather than a template literal. This panel and the peek
        // action beside it describe the same pod one click apart, and they
        // said different words about it — «Pod Failed» here against the
        // peek's «Error» — with this one staying English in every language.
        // `PodShell` next door already reads `status.display`.
        const phase = pod.status.phase.toLowerCase();
        if (phase === "failed" || phase === "succeeded") {
          // The sentence `PodShell` next door already uses for the same
          // situation. Reading the same status word and then saying it in a
          // second sentence would leave this pair — the peek, the shell and
          // the terminal, all one click apart — describing one pod three
          // ways, which is what this change was meant to stop.
          setUnavailableReason(
            t("empty", "podIsStatusNoneRunning", {
              status: pod.status.display || pod.status.phase,
            })
          );
          disconnect();
        }
      } catch (err) {
        if (cancelled || sessionIdRef.current !== sessionId) return;
        if (errorCode(err) === ERROR_CODES.NOT_FOUND) {
          setUnavailableReason(t("empty", "podNotFound"));
          disconnect();
        }
      }
    };

    const intervalId = window.setInterval(checkPodState, 8000);
    checkPodState();

    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
    };
  }, [
    sessionId,
    listenersReady,
    ended,
    podName,
    namespace,
    containerName,
    disconnect,
    t,
  ]);

  const handleClose = useCallback(async () => {
    if (closing.current) return;
    const id = sessionIdRef.current;
    if (!id) {
      connectAttemptRef.current++;
      setIsConnecting(false);
      onClose?.();
      return;
    }
    const attempt = connectAttemptRef.current;
    closing.current = true;
    try {
      await closeShell(id);
      if (attempt !== connectAttemptRef.current) return;
      sessionIdRef.current = null;
      setSessionId(null);
      onClose?.();
    } catch (error) {
      toastWriteError(t("activity", "endShellFailed"), error);
    } finally {
      closing.current = false;
    }
  }, [onClose, t]);

  // The session is down and something knows why.
  const failureReason =
    !isConnecting &&
    (!sessionId || !listenersReady) &&
    (error || unavailableReason);
  // Only `error` is worth a button. `unavailableReason` means the
  // container itself is gone — reconnecting attaches to nothing, and
  // offering it reads as "we do not know what happened".
  const canReconnect = !!error;

  const denial =
    refused && !isConnecting && !sessionId ? (
      <div className="max-h-[40vh] overflow-auto bg-canvas p-3">
        <Unknown
          question={t("empty", "shellRefused", {
            target: `${podName}/${containerName}`,
          })}
          error={refused}
          onRetry={connect}
        />
      </div>
    ) : null;

  return (
    <div className="flex h-full flex-col overflow-hidden bg-canvas">
      {denial ??
        (failureReason ? (
          <StreamFailure
            tone={canReconnect ? "err" : "warn"}
            headline={
              canReconnect
                ? t("empty", "noShellOn", {
                    target: `${podName}/${containerName}`,
                  })
                : t("empty", "noLongerAvailable", {
                    target: `${podName}/${containerName}`,
                  })
            }
            detail={failureReason}
            action={
              canReconnect ? (
                <Button
                  variant="outline"
                  size="sm"
                  className="shrink-0"
                  onClick={connect}
                >
                  <RefreshCw className="mr-2 h-3.5 w-3.5" />
                  {t("action", "reconnect")}
                </Button>
              ) : (
                <span className="shrink-0 whitespace-nowrap pt-0.5 text-caption text-fg-fnt">
                  {t("empty", "nothingLeftToAttachTo")}
                </span>
              )
            }
          />
        ) : (
          ended &&
          sessionId && (
            <StreamFailure
              tone="warn"
              headline={t("empty", "shellExited", {
                target: `${podName}/${containerName}`,
              })}
              action={
                <Button
                  variant="outline"
                  size="sm"
                  className="shrink-0"
                  onClick={connect}
                >
                  <Play className="mr-2 h-3 w-3" aria-hidden="true" />
                  {t("action", "startNewShell")}
                </Button>
              }
            />
          )
        ))}
      {(!denial || ended) && (
        <div className="min-h-0 flex-1">
          <Terminal
            sessionId={listenersReady ? sessionId : null}
            onSessionEnd={sessionEnded}
            metadata={metadata}
            onClose={handleClose}
            onSize={onSize}
            replay={replay}
            ownsSession={false}
            closeLabel={t("activity", "endShell", { pod: podName })}
            connecting={isConnecting || (!listenersReady && !error)}
          />
        </div>
      )}
    </div>
  );
}
