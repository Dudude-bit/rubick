import React, { useEffect, useRef, useState } from "react";
import { HostWindow, openOutside } from "@/lib/host";
import { useToast } from "@/components/ui/use-toast";
import { AUTH_TOAST_DURATION_MS } from "@/components/cluster/connect-failure";
import { useT, type T } from "@/i18n/useT";
import { useClusterStore } from "@/stores/clusterStore";
import { ToastAction } from "@/components/ui/toast";
import { commands } from "@/lib/commands";
import { listenEvent } from "@/lib/events";

interface AuthTerminalSession {
  authSessionId: string;
  terminalSessionId: string;
  context: string;
  command: string;
  /** What the plugin printed while the pane was being held back. */
  replay: () => string;
}

const AUTH_WINDOW_PREFIX = "auth-";

/**
 * How long a sign-in is given to finish before anybody is shown it.
 *
 * Most plugins answer from their own cache in a fraction of a second, and the
 * modal that appeared for that fraction was issue #148's second complaint.
 * The wait costs nothing — the terminal is subscribed to the moment it
 * exists, so only the pane is held back — and is generous rather than tight,
 * because a cold plugin on Windows takes most of a second.
 */
const HOLD_BACK_MS = 1500;

/** Stop buffering a held-back session's output past this. */
const REPLAY_MAX = 64 * 1024;

export function useAuthFlowEvents() {
  const { toast } = useToast();
  const t = useT();
  const windowsRef = useRef<Record<string, HostWindow>>({});
  const prompts = useRef(
    new Map<string, { dismiss: () => void; translate: (t: T) => void }>()
  );
  // Use refs for toast functions to avoid re-running effect when they change
  const toastRef = useRef(toast);
  // Same reason, and one more: listing `t` as a dependency would tear down
  // every listener on a language change, dropping any sign-in in flight.
  const tRef = useRef(t);

  // State for auth terminal modal
  const [authTerminalSession, setAuthTerminalSession] =
    useState<AuthTerminalSession | null>(null);

  // Keep refs up to date
  useEffect(() => {
    toastRef.current = toast;
    tRef.current = t;
  }, [toast, t]);

  useEffect(() => {
    for (const prompt of prompts.current.values()) prompt.translate(t);
  }, [t]);

  useEffect(() => {
    let mounted = true;
    const active = new Set<string>();
    const terminals = new Set<string>();
    const unlistenFns: (() => void)[] = [];
    // Sessions created but not yet shown, by auth session id, with whatever
    // they have printed meanwhile. Local because the effect runs once and
    // nothing outside it has business in a session nobody has seen.
    const held: Record<
      string,
      {
        timer: ReturnType<typeof setTimeout>;
        terminalSessionId: string;
        output: string;
      }
    > = {};

    // Stop holding a session back: it was shown, or it never needed to be.
    const releaseHold = (authSessionId: string) => {
      const session = held[authSessionId];
      if (!session) return null;
      clearTimeout(session.timer);
      delete held[authSessionId];
      return session;
    };

    const closeWindow = async (sessionId: string) => {
      const prompt = prompts.current.get(sessionId);
      prompts.current.delete(sessionId);
      prompt?.dismiss();

      try {
        const existing = windowsRef.current[sessionId];
        if (existing) {
          try {
            await existing.destroy();
          } catch {
            try {
              await existing.close();
            } catch {
              // ignore - window may already be closed
            }
          }
          delete windowsRef.current[sessionId];
          return;
        }

        const label = `${AUTH_WINDOW_PREFIX}${sessionId}`;
        try {
          const found = await HostWindow.getByLabel(label);
          if (found) {
            try {
              await found.destroy();
            } catch {
              try {
                await found.close();
              } catch {
                // ignore
              }
            }
          }
        } catch {
          // ignore - window may not exist or already be closed
        }
      } catch {
        // ignore all errors during window cleanup
      }
    };

    const stop = (id: string) => {
      releaseHold(id);
      active.delete(id);
      terminals.delete(id);
      setAuthTerminalSession((current) =>
        current?.authSessionId === id ? null : current
      );
      void closeWindow(id);
    };
    // A command can finish before its events, even when the next attempt has the same name.
    const unsubscribe = useClusterStore.subscribe((now, before) => {
      if (
        now.connectionAttemptId === before.connectionAttemptId &&
        now.pendingContext === before.pendingContext
      )
        return;
      for (const id of active) stop(id);
      terminals.clear();
      for (const id of Object.keys(held)) releaseHold(id);
      setAuthTerminalSession(null);
    });

    const setupListeners = async () => {
      // Listener for auth URL requests
      const unlistenRequested = await listenEvent(
        "auth-url-requested",
        async (event) => {
          if (!mounted) return;

          const payload = event.payload;
          const sessionId = payload.session_id;
          if (!sessionId) {
            console.warn("No session_id in auth-url-requested payload");
            return;
          }

          if (
            active.has(sessionId) ||
            (payload.flow === "exec" && !terminals.has(sessionId)) ||
            useClusterStore.getState().pendingContext !== payload.context
          )
            return;
          active.add(sessionId);
          const current = () => mounted && active.has(sessionId);
          const failedToOpen = () => {
            if (!current()) return;
            commands.cancelAuthSession(sessionId, true).catch(() => {
              if (current())
                toastRef.current({
                  title: tRef.current("auth", "windowFailed"),
                  description: tRef.current("auth", "windowFailedBody"),
                  variant: "destructive",
                });
            });
          };

          await closeWindow(sessionId);
          if (!current()) return;
          await new Promise((resolve) => setTimeout(resolve, 100));
          if (!current()) return;

          try {
            // External URLs should be opened in system browser
            // localhost:8000 is likely an auth callback server, open externally
            // Only truly internal URLs (127.0.0.1 with our callback port) should stay internal
            const isCallbackUrl =
              payload.url.includes("127.0.0.1") &&
              payload.url.includes("/callback");

            if (!isCallbackUrl) {
              try {
                await openOutside(payload.url);
              } catch {
                if (!current()) return;
                if (!globalThis.open(payload.url, "_blank"))
                  return failedToOpen();
              }

              if (!current()) return;
              const text = (t: T) => ({
                title: t("auth", "started"),
                description: [
                  t("auth", "startedIn", {
                    context: payload.context,
                  }),
                  payload.redirect_uri
                    ? t("auth", "waitingOn", {
                        uri: payload.redirect_uri,
                      })
                    : null,
                ]
                  .filter(Boolean)
                  .join(" "),
                action: React.createElement(
                  ToastAction,
                  {
                    altText: t("auth", "cancelAlt"),
                    onClick: () => {
                      commands
                        .cancelAuthSession(sessionId, false)
                        .catch((e) => {
                          console.error("Failed to cancel auth session:", e);
                        });
                    },
                  },
                  t("action", "cancel")
                ),
              });
              const notice = toastRef.current({
                ...text(tRef.current),
                duration: AUTH_TOAST_DURATION_MS,
              });
              prompts.current.set(sessionId, {
                dismiss: notice.dismiss,
                translate: (t) => notice.update({ id: notice.id, ...text(t) }),
              });
            } else {
              // For local callback URLs, use HostWindow
              const label = `${AUTH_WINDOW_PREFIX}${sessionId}`;
              const window = new HostWindow(label, {
                url: payload.url,
                title: tRef.current("auth", "windowTitle", {
                  context: payload.context,
                }),
                width: 960,
                height: 720,
                resizable: true,
                center: true,
                focus: true,
              });

              window.once("tauri://error", failedToOpen).catch(failedToOpen);

              window
                .onCloseRequested(async () => {
                  if (current())
                    await commands.cancelAuthSession(sessionId, false);
                })
                .catch(() => {
                  // ignore
                });

              windowsRef.current[sessionId] = window;
            }
          } catch {
            failedToOpen();
          }
        }
      );
      unlistenFns.push(unlistenRequested);

      // Only the connection attempt knows whether the cluster accepted the result.
      const finish = ({
        payload: { session_id: id },
      }: {
        payload: { session_id: string };
      }) => {
        if (!mounted) return;
        stop(id);
      };
      unlistenFns.push(await listenEvent("auth-flow-completed", finish));
      unlistenFns.push(await listenEvent("auth-flow-cancelled", finish));

      // Everything a held-back session prints, so the pane that eventually
      // opens is not missing the prompt it is being asked to answer.
      const unlistenHeldOutput = await listenEvent(
        "terminal-output",
        (event) => {
          for (const session of Object.values(held)) {
            if (session.terminalSessionId !== event.payload.session_id)
              continue;
            if (session.output.length < REPLAY_MAX) {
              session.output += event.payload.data;
            }
          }
        }
      );
      unlistenFns.push(unlistenHeldOutput);

      // Listener for auth terminal session created
      const unlistenTerminalCreated = await listenEvent(
        "auth-terminal-session-created",
        async (event) => {
          if (!mounted) return;

          const payload = event.payload;
          const authSessionId = payload.auth_session_id;

          // Subscribed at once, shown later: the backend holds the
          // session's output until somebody is listening, so delaying this
          // would delay the plugin itself.
          commands.terminalSubscribed(payload.terminal_session_id).catch(() => {
            // Already gone: the plugin answered before this ran, which
            // is exactly the case the hold-back exists for.
          });

          if (useClusterStore.getState().pendingContext !== payload.context)
            return;
          terminals.add(authSessionId);
          held[authSessionId] = {
            terminalSessionId: payload.terminal_session_id,
            output: "",
            timer: setTimeout(() => {
              const session = held[authSessionId];
              if (!mounted || !session) return;
              // Not released here: the pane still has to mount, load the
              // lazy xterm chunk and install its listener, and what the
              // plugin prints in between is exactly what draining is for.
              setAuthTerminalSession({
                authSessionId,
                terminalSessionId: payload.terminal_session_id,
                context: payload.context,
                command: payload.command,
                replay: () => {
                  releaseHold(authSessionId);
                  const text = session.output;
                  session.output = "";
                  return text;
                },
              });
            }, HOLD_BACK_MS),
          };
        }
      );
      unlistenFns.push(unlistenTerminalCreated);
    };

    setupListeners();

    return () => {
      mounted = false;
      unsubscribe();
      for (const id of active) void closeWindow(id);
      for (const authSessionId of Object.keys(held)) {
        releaseHold(authSessionId);
      }
      for (const unlisten of unlistenFns) {
        unlisten();
      }
    };
  }, []); // Empty dependencies - we use refs for toast/dismiss

  // Return auth terminal session data (not JSX!)
  return {
    authTerminalSession,
    closeAuthTerminal: () => setAuthTerminalSession(null),
  };
}
