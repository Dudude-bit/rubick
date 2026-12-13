// @vitest-environment jsdom
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import { act, renderHook, waitFor } from "@testing-library/react";

// ----- Mocks -----

const listenCalls: Array<{ event: string; index: number }> = [];
let callCounter = 0;

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (event: string) => {
    listenCalls.push({ event, index: callCounter++ });
    return () => {};
  }),
}));

const subscribedCalls: Array<{ sessionId: string; index: number }> = [];

vi.mock("@/lib/commands", () => ({
  commands: {
    terminalSubscribed: vi.fn(async (sessionId: string) => {
      subscribedCalls.push({ sessionId, index: callCounter++ });
    }),
    terminalInput: vi.fn(async () => undefined),
    terminalResize: vi.fn(async () => undefined),
    closeTerminal: vi.fn(async () => undefined),
  },
}));

import { listen } from "@tauri-apps/api/event";
import { commands } from "@/lib/commands";
import { useGenericTerminalSession } from "./useGenericTerminalSession";

// ----- Tests -----

describe("useGenericTerminalSession deferred-start handshake", () => {
  beforeEach(() => {
    listenCalls.length = 0;
    subscribedCalls.length = 0;
    callCounter = 0;
    vi.clearAllMocks();
  });

  it("registers terminal-output listener before calling terminalSubscribed", async () => {
    renderHook(() =>
      useGenericTerminalSession({
        sessionId: "session-1",
      })
    );

    await waitFor(() => {
      expect(subscribedCalls).toHaveLength(1);
    });

    const outputCall = listenCalls.find((c) => c.event === "terminal-output");
    expect(
      outputCall,
      "terminal-output listener was never registered"
    ).toBeDefined();
    expect(outputCall!.index).toBeLessThan(subscribedCalls[0].index);
  });

  it("registers terminal-closed listener before calling terminalSubscribed", async () => {
    renderHook(() =>
      useGenericTerminalSession({
        sessionId: "session-2",
      })
    );

    await waitFor(() => {
      expect(subscribedCalls).toHaveLength(1);
    });

    const closedCall = listenCalls.find((c) => c.event === "terminal-closed");
    expect(
      closedCall,
      "terminal-closed listener was never registered"
    ).toBeDefined();
    expect(closedCall!.index).toBeLessThan(subscribedCalls[0].index);
  });

  it("calls terminalSubscribed with the session id passed to the hook", async () => {
    renderHook(() =>
      useGenericTerminalSession({
        sessionId: "session-xyz",
      })
    );

    await waitFor(() => {
      expect(subscribedCalls).toHaveLength(1);
    });

    expect(subscribedCalls[0].sessionId).toBe("session-xyz");
  });

  it("does not call terminalSubscribed when sessionId is null", async () => {
    renderHook(() =>
      useGenericTerminalSession({
        sessionId: null,
      })
    );

    // Give microtasks a chance to flush in case the hook would have called.
    await new Promise((r) => setTimeout(r, 50));

    expect(subscribedCalls).toHaveLength(0);
  });

  it("does not set error status when terminalSubscribed rejects after both listeners installed", async () => {
    // Race in the wild: the auth flow can finish (success OR error)
    // before the frontend reaches `terminalSubscribed`. The backend
    // session is then gone and `mark_subscribed` errors with
    // "Session not found" — but the listeners are still installed
    // and will catch any TerminalOutput / TerminalClosed events that
    // *do* fire. Showing "Failed to setup terminal listeners" in
    // that case is misleading; the listeners are fine.
    const { commands } = await import("@/lib/commands");
    vi.mocked(commands.terminalSubscribed).mockRejectedValueOnce(
      Object.assign(new Error("Session not found"), { code: "TERMINAL_ERROR" })
    );

    const { result } = renderHook(() =>
      useGenericTerminalSession({
        sessionId: "race-loser-session",
      })
    );

    await waitFor(() => {
      expect(vi.mocked(commands.terminalSubscribed)).toHaveBeenCalled();
    });
    // Let the rejection propagate through the catch.
    await new Promise((r) => setTimeout(r, 20));

    expect(result.current.status).not.toBe("error");
    expect(result.current.error).toBeNull();
  });

  /**
   * The one thing a terminal is for. `send` gates on a ref that mirrors the
   * status, and the ref was never written — so a pod shell painted a prompt,
   * accepted a click, and silently swallowed everything typed into it.
   */
  it("sends what is typed once the session is attached", async () => {
    const { commands } = await import("@/lib/commands");
    const { result } = renderHook(() =>
      useGenericTerminalSession({ sessionId: "typing-session" })
    );

    await waitFor(() => {
      expect(result.current.status).toBe("connected");
    });
    await result.current.send("ps\r");

    expect(vi.mocked(commands.terminalInput)).toHaveBeenCalledWith(
      "typing-session",
      "ps\r"
    );
  });

  /**
   * The id can already be known when the terminal first mounts: the xterm
   * chunk is lazy, and `openPodShell` often answers before it arrives.
   */
  it("reaches connected when the session id is there from the first render", async () => {
    const { result } = renderHook(() =>
      useGenericTerminalSession({ sessionId: "eager-session" })
    );
    await waitFor(() => {
      expect(result.current.status).toBe("connected");
    });
  });

  it("DOES set error status when listen() itself rejects (real Tauri IPC failure)", async () => {
    // The flip side: if `listen()` itself fails — that's a genuine
    // IPC problem, not a session-lifecycle race, and the user
    // *should* see an error so they know events won't arrive.
    const { listen } = await import("@tauri-apps/api/event");
    vi.mocked(listen).mockRejectedValueOnce(new Error("IPC unavailable"));

    const { result } = renderHook(() =>
      useGenericTerminalSession({
        sessionId: "ipc-broken-session",
      })
    );

    await waitFor(() => {
      expect(result.current.status).toBe("error");
    });
    expect(result.current.error).toMatch(/listener/i);
  });

  /**
   * The auth modal is held back for a beat so a plugin answering from its own
   * cache is never seen, and whatever the plugin printed in that beat has to
   * land in the pane that finally opens. Draining before the listener is
   * installed loses the bytes in between, so the order is what this asserts.
   */
  /**
   * Busybox 1.36 draws a fresh prompt for every resize that reaches it, and
   * the pane re-fits on every layout pass. Fails if one size is sent twice.
   */
  it("sends a size only when it is new", async () => {
    const { result } = renderHook(() =>
      useGenericTerminalSession({ sessionId: "session-size" })
    );
    await waitFor(() => expect(result.current.status).toBe("connected"));

    await result.current.resize(120, 40);
    await result.current.resize(120, 40);
    await result.current.resize(121, 40);

    expect(vi.mocked(commands.terminalResize).mock.calls).toEqual([
      ["session-size", 120, 40],
      ["session-size", 121, 40],
    ]);
  });

  it("drains what came before the pane only after the live listener exists", async () => {
    const written: string[] = [];
    let drainedAt: number | null = null;

    renderHook(() =>
      useGenericTerminalSession({
        sessionId: "late-pane",
        onOutput: (data) => written.push(data),
        replay: () => {
          drainedAt = callCounter;
          return "Enter PIN: ";
        },
      })
    );

    await waitFor(() => {
      expect(subscribedCalls).toHaveLength(1);
    });

    expect(written).toEqual(["Enter PIN: "]);
    const outputCall = listenCalls.find((c) => c.event === "terminal-output");
    expect(drainedAt).not.toBeNull();
    expect(outputCall!.index).toBeLessThan(drainedAt!);
  });

  /**
   * A pod shell outlives its pane while its tab is parked. Fails if the pane
   * going away ends a session its owner keeps, or stops ending one it owns.
   */
  it.each([
    [true, ["owned"]],
    [false, []],
  ])(
    "ends the session as it goes only when it owns it (%s)",
    async (ownsSession, closed) => {
      const sessionId = ownsSession ? "owned" : "kept";
      const { result, unmount } = renderHook(() =>
        useGenericTerminalSession({ sessionId, ownsSession })
      );
      await waitFor(() => expect(subscribedCalls).toHaveLength(1));
      expect(result.current.status).toBe("connected");

      unmount();

      expect(
        vi.mocked(commands.closeTerminal).mock.calls.map(([id]) => id)
      ).toEqual(closed);
    }
  );
});

/**
 * `terminal-closed` travels a bridge that drops events when it falls behind,
 * and nothing else tells a pane its session is over.
 */
describe("a terminal pane when the event bridge drops events", () => {
  const handlers: Record<string, (event: { payload: unknown }) => void> = {};
  const counting = vi.mocked(listen).getMockImplementation()!;
  const lagged = () =>
    handlers["event-bridge-lagged"]({ payload: { missed: 9 } });

  beforeEach(() => {
    subscribedCalls.length = 0;
    vi.clearAllMocks();
    vi.mocked(listen).mockImplementation(async (event, handler) => {
      handlers[event] = handler as (event: { payload: unknown }) => void;
      return () => {};
    });
  });
  afterEach(() => {
    vi.mocked(listen).mockImplementation(counting);
    vi.mocked(commands.terminalSubscribed).mockImplementation(
      async (sessionId: string) => {
        subscribedCalls.push({ sessionId, index: callCounter++ });
      }
    );
  });

  const pane = async (onClose = vi.fn()) => {
    const rendered = renderHook(() =>
      useGenericTerminalSession({ sessionId: "term-1", onClose })
    );
    await waitFor(() => expect(subscribedCalls).toHaveLength(1));
    await waitFor(() => expect(handlers["event-bridge-lagged"]).toBeDefined());
    return { ...rendered, onClose };
  };

  /** A failed first acknowledgement is no more proof of a live connection than a failed lag probe. */
  it("marks an unanswered first acknowledgement unknown until live output arrives", async () => {
    vi.mocked(commands.terminalSubscribed).mockRejectedValueOnce(
      Object.assign(new Error("no reply"), { code: "NO_ANSWER" })
    );
    const onClose = vi.fn();
    const { result } = renderHook(() =>
      useGenericTerminalSession({ sessionId: "term-1", onClose })
    );
    await waitFor(() => expect(result.current.error).toBe("no reply"));
    expect(result.current.status).toBe("connected");
    act(() =>
      handlers["terminal-output"]({
        payload: { session_id: "another", data: "x" },
      })
    );
    expect(result.current.error).toBe("no reply");
    act(() =>
      handlers["terminal-output"]({
        payload: { session_id: "term-1", data: "live" },
      })
    );
    expect(result.current.error).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
  });

  /** A slow initial error must not undo fresher output from the same session. */
  it("keeps live output over a late first acknowledgement failure", async () => {
    let reject!: (reason: Error) => void;
    vi.mocked(commands.terminalSubscribed).mockReturnValueOnce(
      new Promise((_, fail) => {
        reject = fail;
      })
    );
    const { result } = renderHook(() =>
      useGenericTerminalSession({ sessionId: "term-1" })
    );
    await waitFor(() => expect(reject).toBeDefined());
    act(() =>
      handlers["terminal-output"]({
        payload: { session_id: "term-1", data: "live" },
      })
    );
    await act(async () =>
      reject(Object.assign(new Error("no reply"), { code: "NO_ANSWER" }))
    );
    expect(result.current.error).toBeNull();
    expect(result.current.status).toBe("connected");
  });

  /** The pane read "Connected" over a session that had ended. Fails if a session the backend no longer has stays connected. */
  it("closes over a session the backend no longer has", async () => {
    const { result, onClose } = await pane();
    vi.mocked(commands.terminalSubscribed).mockRejectedValue({
      code: "TERMINAL_ERROR",
      message: "Session term-1 not found",
    });

    lagged();

    await waitFor(() => expect(result.current.status).toBe("closed"));
    expect(onClose).toHaveBeenCalledOnce();
  });

  /** An unanswered status probe cannot prove that a shell has ended. */
  it("keeps an unverified shell attached after a failed lag probe", async () => {
    const { result, onClose } = await pane();
    vi.mocked(commands.terminalSubscribed).mockRejectedValueOnce({
      code: "NO_ANSWER",
      message: "bridge timeout",
    });
    lagged();
    await waitFor(() =>
      expect(result.current.error).toContain("bridge timeout")
    );
    expect(result.current.status).not.toBe("closed");
    expect(onClose).not.toHaveBeenCalled();
    lagged();
    await waitFor(() => expect(result.current.error).toBeNull());
    expect(result.current.status).toBe("connected");
  });

  /** Fails if dropped events alone end a session that is still there. */
  it("stays connected to a session that is still there", async () => {
    const { result, onClose } = await pane();

    lagged();
    await waitFor(() =>
      expect(commands.terminalSubscribed).toHaveBeenCalledTimes(2)
    );

    expect(result.current.status).toBe("connected");
    expect(onClose).not.toHaveBeenCalled();
  });
});
