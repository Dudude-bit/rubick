import { create } from "zustand";

import { commands } from "@/lib/commands";
import { errorToShow } from "@/lib/error-utils";
import type { TerminalSessionInfo } from "@/generated/types";

/**
 * The shells the backend holds open in containers, as the backend lists them.
 *
 * Only ever replaced whole, from `list_terminal_sessions` and the
 * `terminal-sessions` event: a list kept by the panes adding and removing
 * entries lost a shell the moment its pane went away, while the shell ran on.
 */
interface TerminalSessionState {
  /** `null` until the backend has answered once. */
  sessions: TerminalSessionInfo[] | null;
  /** Why the list could not be read, while nothing newer has arrived. */
  failed: string | null;
  /** A snapshot may succeed even when the stream of later changes is missing. */
  subscriptionFailed: string | null;
  subscriptionAttempt: number;
  retry: () => void;
  replace: (sessions: TerminalSessionInfo[]) => void;
  refresh: (signal?: AbortSignal) => Promise<void>;
}

export const useTerminalSessionStore = create<TerminalSessionState>(
  (set, get) => {
    // A pushed snapshot supersedes every outstanding read, including a manual retry.
    let revision = 0;
    return {
      sessions: null,
      failed: null,
      subscriptionFailed: null,
      subscriptionAttempt: 0,
      retry: () => {
        if (get().subscriptionFailed !== null) {
          set((state) => ({
            subscriptionAttempt: state.subscriptionAttempt + 1,
          }));
        } else void get().refresh();
      },
      replace: (sessions) => {
        revision++;
        set({ sessions, failed: null });
      },
      refresh: async (signal) => {
        const request = ++revision;
        const current = () => !signal?.aborted && request === revision;
        try {
          const sessions = await commands.listTerminalSessions();
          if (current()) set({ sessions, failed: null });
        } catch (error) {
          if (current()) set({ failed: errorToShow(error) });
        }
      },
    };
  }
);

const NONE: TerminalSessionInfo[] = [];

/** The list as far as anything has been heard, for a count or a lookup. */
export const heardSessions = (state: TerminalSessionState) =>
  state.sessions ?? NONE;
