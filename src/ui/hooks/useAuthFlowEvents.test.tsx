import {
  describe,
  it,
  expect,
  vi,
  beforeEach,
  afterEach,
} from "vite-plus/test";
import { act, renderHook, waitFor } from "@testing-library/react";

// ----- Mocks -----

type Handler = (event: { payload: unknown }) => void;
const handlers: Record<string, Handler[]> = {};

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (event: string, handler: Handler) => {
    (handlers[event] ??= []).push(handler);
    return () => {
      handlers[event] = (handlers[event] ?? []).filter((h) => h !== handler);
    };
  }),
}));

vi.mock("@tauri-apps/api/webviewWindow", () => ({
  WebviewWindow: class {
    static async getByLabel() {
      return null;
    }
  },
}));

const openBrowser = vi.hoisted(() => vi.fn(async (_url: string) => {}));
vi.mock("@tauri-apps/plugin-shell", () => ({ open: openBrowser }));

const subscribed: string[] = [];
vi.mock("@/lib/commands", () => ({
  commands: {
    terminalSubscribed: vi.fn(async (id: string) => {
      subscribed.push(id);
    }),
    cancelAuthSession: vi.fn(async () => {}),
  },
}));

const showToast = vi.hoisted(() =>
  vi.fn(() => ({ id: "t", dismiss: vi.fn(), update: vi.fn() }))
);
vi.mock("@/components/ui/use-toast", () => ({
  useToast: () => ({ toast: showToast, dismiss: () => {} }),
}));

import { ErrorProvider } from "@/contexts/error-context";
import { commands } from "@/lib/commands";
import { useLocaleStore } from "@/stores/localeStore";
import { named } from "@/lib/named";
import { useClusterStore } from "@/stores/clusterStore";
import { useAuthFlowEvents } from "./useAuthFlowEvents";

function emit(event: string, payload: unknown) {
  act(() => {
    for (const handler of handlers[event] ?? []) handler({ payload });
  });
}

const created = {
  auth_session_id: "auth-1",
  terminal_session_id: "term-1",
  context: "prod",
  command: "kubectl oidc-login get-token",
};

describe("the sign-in pane nobody should have to see", () => {
  let previous: ReturnType<typeof useClusterStore.getState>;
  beforeEach(() => {
    previous = useClusterStore.getState();
    useClusterStore.setState({
      pendingContext: "prod",
      isAuthenticating: true,
      error: null,
      errorContext: null,
    });
    for (const key of Object.keys(handlers)) delete handlers[key];
    subscribed.length = 0;
    openBrowser.mockClear();
    showToast.mockClear();
    vi.mocked(commands.cancelAuthSession).mockClear();
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });

  afterEach(() => {
    vi.useRealTimers();
    useClusterStore.setState(previous);
  });

  const request = {
    session_id: "auth-1",
    context: "prod",
    url: "https://login.example.org/",
  };
  const supersede = () =>
    emit("auth-flow-cancelled", { ...request, why: { says: "superseded" } });

  /** The command can settle while the OS is opening a browser, before the final event. */
  it.each(["failed", "moved", "retried"] as const)(
    "drops the late prompt after the connection %s",
    async (outcome) => {
      let resolve!: () => void;
      openBrowser.mockImplementationOnce(
        () =>
          new Promise<void>((r) => {
            resolve = r;
          })
      );
      const { result } = renderHook(() => useAuthFlowEvents());
      await waitFor(() =>
        expect(handlers["auth-terminal-session-created"]).toHaveLength(1)
      );
      emit("auth-terminal-session-created", created);
      emit("auth-url-requested", request);
      await act(() => vi.advanceTimersByTimeAsync(200));
      act(() =>
        useClusterStore.setState(
          outcome === "failed"
            ? { pendingContext: null, errorContext: "prod", error: "denied" }
            : {
                pendingContext: outcome === "moved" ? "dev" : "prod",
                connectionAttemptId: previous.connectionAttemptId + 1,
              }
        )
      );
      await act(async () => resolve());
      await act(() => vi.advanceTimersByTimeAsync(2000));
      expect(showToast).not.toHaveBeenCalled();
      expect(result.current.authTerminalSession).toBeNull();
    }
  );

  /** A blocked browser window must not claim that the user cancelled the login. */
  it("ends a blocked sign-in window with an opening failure", async () => {
    const blocked = vi.spyOn(globalThis, "open").mockReturnValueOnce(null);
    openBrowser.mockRejectedValueOnce(new Error("no browser"));
    try {
      renderHook(() => useAuthFlowEvents());
      await waitFor(() =>
        expect(handlers["auth-flow-completed"]).toHaveLength(1)
      );
      emit("auth-url-requested", request);
      await act(() => vi.advanceTimersByTimeAsync(200));
      expect(commands.cancelAuthSession).toHaveBeenCalledExactlyOnceWith(
        "auth-1",
        true
      );
      expect(showToast).not.toHaveBeenCalled();
    } finally {
      blocked.mockRestore();
    }
  });

  /** The browser can take minutes while the reader changes language or switches clusters. */
  it("translates the open browser prompt and releases it on a new attempt", async () => {
    const locale = useLocaleStore.getState();
    const { unmount } = renderHook(() => useAuthFlowEvents());
    try {
      await waitFor(() =>
        expect(handlers["auth-flow-completed"]).toHaveLength(1)
      );
      emit("auth-url-requested", request);
      await act(() => vi.advanceTimersByTimeAsync(200));
      const notice = showToast.mock.results[0]!.value;
      await act(() => locale.setChoice("ru"));
      expect(showToast).toHaveBeenCalledOnce();
      expect(notice.update).toHaveBeenCalledWith(
        expect.objectContaining({
          id: "t",
          description: expect.stringContaining("prod"),
          action: expect.objectContaining({
            props: expect.objectContaining({ altText: "Отменить вход" }),
          }),
        })
      );
      act(() =>
        useClusterStore.setState({
          connectionAttemptId: previous.connectionAttemptId + 1,
        })
      );
      expect(notice.dismiss).toHaveBeenCalledOnce();
    } finally {
      unmount();
      useLocaleStore.setState(locale);
    }
  });

  /** A new login can use the same context before the old terminal's URL arrives. */
  it("drops a previous terminal's URL even after replay when the next login uses the same context", async () => {
    const { result } = renderHook(() => useAuthFlowEvents());
    await waitFor(() =>
      expect(handlers["auth-terminal-session-created"]).toHaveLength(1)
    );
    emit("auth-terminal-session-created", created);
    await act(() => vi.advanceTimersByTimeAsync(1700));
    expect(result.current.authTerminalSession?.terminalSessionId).toBe(
      "term-1"
    );
    result.current.authTerminalSession?.replay();
    act(() =>
      useClusterStore.setState({
        connectionAttemptId: previous.connectionAttemptId + 1,
      })
    );
    emit("auth-url-requested", { ...request, flow: "exec" });
    await act(() => vi.advanceTimersByTimeAsync(200));
    expect(openBrowser).not.toHaveBeenCalled();
    expect(showToast).not.toHaveBeenCalled();
    emit("auth-terminal-session-created", {
      ...created,
      auth_session_id: "auth-2",
      terminal_session_id: "term-2",
    });
    emit("auth-url-requested", {
      ...request,
      flow: "exec",
      session_id: "auth-2",
    });
    await act(() => vi.advanceTimersByTimeAsync(200));
    expect(openBrowser).toHaveBeenCalledExactlyOnceWith(request.url);
  });

  /** A superseded plugin must not open its browser behind the cloud sign-in. */
  it("only opens a sign-in still active after window cleanup", async () => {
    renderHook(() => useAuthFlowEvents());
    await waitFor(() =>
      expect(handlers["auth-flow-cancelled"]).toHaveLength(1)
    );
    emit("auth-url-requested", request);
    supersede();
    await act(() => vi.advanceTimersByTimeAsync(200));
    expect(openBrowser).not.toHaveBeenCalled();
    expect(showToast).not.toHaveBeenCalled();
    emit("auth-url-requested", { ...request, session_id: "auth-2" });
    await act(() => vi.advanceTimersByTimeAsync(200));
    expect(openBrowser).toHaveBeenCalledExactlyOnceWith(request.url);
    expect(showToast).toHaveBeenCalledTimes(1);
  });

  /** The operating system can acknowledge opening the browser after the request ended. */
  it("does not offer to cancel a completed sign-in when the browser answers late", async () => {
    let opened!: () => void;
    openBrowser.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          opened = resolve;
        })
    );
    renderHook(() => useAuthFlowEvents());
    await waitFor(() =>
      expect(handlers["auth-flow-cancelled"]).toHaveLength(1)
    );
    emit("auth-url-requested", request);
    await act(() => vi.advanceTimersByTimeAsync(200));
    expect(openBrowser).toHaveBeenCalledOnce();
    supersede();
    await act(async () => opened());
    expect(showToast).not.toHaveBeenCalled();
  });

  /**
   * Issue #148's second complaint: switching clusters flashed an
   * "Authorization" window for the fraction of a second a cached credential
   * plugin takes. The pane is held back — but the session is subscribed to at
   * once, because the backend holds the plugin's output until somebody says
   * they are listening, and a delay there would delay every sign-in instead.
   */
  it("subscribes at once and shows nobody anything until the plugin is slow", async () => {
    const { result } = renderHook(() => useAuthFlowEvents());
    await waitFor(() => {
      expect(handlers["auth-terminal-session-created"]).toHaveLength(1);
    });

    emit("auth-terminal-session-created", created);
    await waitFor(() => expect(subscribed).toEqual(["term-1"]));
    expect(result.current.authTerminalSession).toBeNull();

    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(result.current.authTerminalSession?.terminalSessionId).toBe(
      "term-1"
    );
  });

  it("never opens for a plugin that answered from its own cache", async () => {
    const { result } = renderHook(() => useAuthFlowEvents());
    await waitFor(() => {
      expect(handlers["auth-terminal-session-created"]).toHaveLength(1);
    });

    emit("auth-terminal-session-created", created);
    emit("auth-flow-completed", {
      session_id: "auth-1",
      context: "prod",
      success: true,
    });

    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(result.current.authTerminalSession).toBeNull();
  });

  /** Closing the plugin window can finish after a retry has already connected. */
  it.each(["success", "failure", "cancel"] as const)(
    "keeps a late plugin %s from replacing the connection result",
    async (result) => {
      const previous = useClusterStore.getState();
      useClusterStore.setState({ pendingContext: "prod" });
      const { unmount } = renderHook(() => useAuthFlowEvents(), {
        wrapper: ErrorProvider,
      });
      try {
        await waitFor(() =>
          expect(handlers["auth-terminal-session-created"]).toHaveLength(1)
        );
        emit(
          result === "cancel" ? "auth-flow-cancelled" : "auth-flow-completed",
          {
            session_id: "auth-1",
            context: "prod",
            success: result === "success",
            why: null,
          }
        );
        act(() =>
          useClusterStore.setState({
            pendingContext: null,
            errorContext: "prod",
            error: "server timeout",
            failures: named({
              prod: { kind: "timeout", error: "server timeout" },
            }),
          })
        );
        if (result !== "success") {
          act(() =>
            useClusterStore.setState({
              currentContext: "other",
              error: null,
              errorContext: null,
              connectionAttemptId: previous.connectionAttemptId + 1,
            })
          );
        }
        await act(() => vi.advanceTimersByTimeAsync(200));
        expect(showToast).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({
            description: expect.stringContaining("VPN"),
          })
        );
      } finally {
        unmount();
        useClusterStore.setState(previous);
      }
    }
  );

  /** The command can finish before or after its progress events. */
  it.each([
    ["before", "signIn"],
    ["after", "signIn"],
    ["before", "signInTimeout"],
    ["after", "signInTimeout"],
  ] as const)(
    "reports one error when the plugin finishes %s the connection reports %s",
    async (order, kind) => {
      const previous = useClusterStore.getState();
      useClusterStore.setState({ pendingContext: "prod" });
      const { unmount } = renderHook(() => useAuthFlowEvents(), {
        wrapper: ErrorProvider,
      });
      const complete = async () => {
        emit("auth-flow-completed", {
          session_id: "auth-1",
          context: "prod",
          success: false,
          why: kind === "signInTimeout" ? { says: "timedOut" } : null,
        });
        await act(() => vi.advanceTimersByTimeAsync(100));
      };
      try {
        await waitFor(() => {
          expect(handlers["auth-flow-completed"]).toHaveLength(1);
        });
        if (order === "before") await complete();
        act(() => {
          useClusterStore.setState({
            pendingContext: null,
            errorContext: "prod",
            error: "Credential plugin failed",
            failures: named({
              prod: { kind, error: "Credential plugin failed" },
            }),
          });
        });
        if (order === "after") await complete();
        expect(showToast).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({
            title: "Could not connect to prod",
            description:
              kind === "signInTimeout"
                ? "Sign-in timed out. Try again."
                : "Signing in failed before the cluster was asked.",
            duration: 10 * 60 * 1000,
          })
        );
      } finally {
        unmount();
        useClusterStore.setState(previous);
      }
    }
  );

  /**
   * A plugin that prompts writes the prompt while the pane is still held
   * back. Losing it would open a terminal showing a bare cursor and no
   * question — worse than the flash the hold-back was added to remove.
   */
  it("keeps what the plugin printed while the pane was held back", async () => {
    const { result } = renderHook(() => useAuthFlowEvents());
    await waitFor(() => {
      expect(handlers["auth-terminal-session-created"]).toHaveLength(1);
    });

    emit("auth-terminal-session-created", created);
    emit("terminal-output", { session_id: "term-1", data: "Enter PIN: " });
    act(() => {
      vi.advanceTimersByTime(2000);
    });

    expect(result.current.authTerminalSession?.replay()).toBe("Enter PIN: ");
  });

  it("does not keep output from some other terminal", async () => {
    const { result } = renderHook(() => useAuthFlowEvents());
    await waitFor(() => {
      expect(handlers["auth-terminal-session-created"]).toHaveLength(1);
    });

    emit("auth-terminal-session-created", created);
    emit("terminal-output", { session_id: "a-pod-shell", data: "$ ls\r\n" });
    act(() => {
      vi.advanceTimersByTime(2000);
    });

    expect(result.current.authTerminalSession?.replay()).toBe("");
  });
});
