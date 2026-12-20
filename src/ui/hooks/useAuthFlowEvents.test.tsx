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

const showToast = vi.hoisted(() => vi.fn(() => ({ id: "t" })));
vi.mock("@/components/ui/use-toast", () => ({
  useToast: () => ({ toast: showToast, dismiss: () => {} }),
}));

import { ErrorProvider } from "@/contexts/error-context";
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
  beforeEach(() => {
    for (const key of Object.keys(handlers)) delete handlers[key];
    subscribed.length = 0;
    openBrowser.mockClear();
    showToast.mockClear();
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const request = {
    session_id: "auth-1",
    context: "prod",
    url: "https://login.example.org/",
  };
  const supersede = () =>
    emit("auth-flow-cancelled", { ...request, why: { says: "superseded" } });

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
