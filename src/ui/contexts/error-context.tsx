/**
 * Application-wide error listener.
 *
 * Mounts two subscriptions and renders its children unchanged:
 * - global errors (window.error, unhandledrejection)
 * - the cluster store's error field
 *
 * Each one is logged to the backend and surfaced as a deduplicated
 * toast. Nothing reads back from here — code that wants to report an
 * error calls `reportError` from `@/lib/error-utils` directly.
 */

import React, { useCallback, useEffect, useRef } from "react";
import { useToast } from "@/components/ui/use-toast";
import { useClusterStore } from "@/stores/clusterStore";
import {
  AUTH_TOAST_DURATION_MS,
  failureLine,
  isSignInFailure,
} from "@/components/cluster/connect-failure";
import { shownError } from "@/lib/hide-paths";
import { useT } from "@/i18n/useT";
import { reportError, type NormalizedError } from "@/lib/error-utils";
import { entryOf } from "@/lib/named";

const TOAST_DEDUPE_MS = 3000;

interface Props {
  children: React.ReactNode;
}

/**
 * Error Provider component - wrap your app with this
 */
export function ErrorProvider({ children }: Props) {
  const t = useT();
  const { toast } = useToast();
  const recentToasts = useRef<Map<string, number>>(new Map());

  const clusterError = useClusterStore((state) => state.error);
  const loginError = useClusterStore((state) => state.loginError);
  const attempt = useClusterStore((state) => state.connectionAttemptId);
  const clusterErrorContext = useClusterStore((state) => state.errorContext);

  const emitToast = useCallback(
    (title: string, description?: string, refused?: boolean) => {
      const key = `${title}:${description}`;
      const now = Date.now();
      const lastShown = recentToasts.current.get(key);

      if (lastShown && now - lastShown < TOAST_DEDUPE_MS) {
        return;
      }

      recentToasts.current.set(key, now);
      toast({
        title,
        description,
        ...(refused ? { refused } : {}),
        variant: "destructive",
      });

      if (recentToasts.current.size > 50) {
        const cutoff = now - TOAST_DEDUPE_MS * 2;
        for (const [k, v] of recentToasts.current.entries()) {
          if (v < cutoff) {
            recentToasts.current.delete(k);
          }
        }
      }
    },
    [toast]
  );

  // Handle an error - log it and show toast
  const handleError = useCallback(
    (error: unknown, context?: string): NormalizedError => {
      const normalized = reportError(error, context);

      // Determine toast title based on error type
      let title = "Error";
      if (normalized.code !== "UNKNOWN_ERROR") {
        title = normalized.code.replace(/_/g, " ").toLowerCase();
        title = title.charAt(0).toUpperCase() + title.slice(1);
      }

      // The log keeps the command's name; the reader gets the server's words.
      const { description, refused } = shownError(error);
      emitToast(title, description, refused);

      return normalized;
    },
    [emitToast]
  );

  const last = useRef<{
    attempt: number;
    context: string;
    notice: ReturnType<typeof toast>;
  } | null>(null);

  useEffect(() => {
    const current = last.current;
    const context = clusterErrorContext;
    if (!context || (!clusterError && !loginError)) {
      current?.notice.dismiss();
      last.current = null;
      return;
    }
    const { failures, contexts } = useClusterStore.getState();
    const failure = entryOf(failures, context);
    const info = contexts.find((each) => each.name === context);
    const cancelled = loginError === "loginCancelled";
    const text = cancelled
      ? { title: t("auth", "cancelled"), description: context }
      : {
          title: t("cluster", "couldNotConnect", { context }),
          description: failureLine(
            t,
            failure ?? "unknown",
            context,
            info?.server,
            info?.exec_command
          ),
        };
    if (current?.attempt === attempt && current.context === context) {
      current.notice.update({ id: current.notice.id, ...text });
      return;
    }
    current?.notice.dismiss();
    if (!cancelled)
      reportError(
        loginError ? t("cluster", loginError) : clusterError,
        context
      );
    const notice = toast({
      ...text,
      variant: cancelled ? "default" : "destructive",
      duration: isSignInFailure(failure?.kind)
        ? AUTH_TOAST_DURATION_MS
        : undefined,
    });
    last.current = { attempt, context, notice };
  }, [attempt, clusterError, loginError, clusterErrorContext, toast, t]);

  useEffect(
    () => () => {
      last.current?.notice.dismiss();
      last.current = null;
    },
    []
  );

  // Listen for global window errors
  useEffect(() => {
    const onError = (event: ErrorEvent) => {
      handleError(event.error ?? event.message, "window.error");
    };

    const onRejection = (event: PromiseRejectionEvent) => {
      handleError(event.reason, "unhandledrejection");
    };

    window.addEventListener("error", onError);
    window.addEventListener("unhandledrejection", onRejection);

    return () => {
      window.removeEventListener("error", onError);
      window.removeEventListener("unhandledrejection", onRejection);
    };
  }, [handleError]);

  return <>{children}</>;
}
