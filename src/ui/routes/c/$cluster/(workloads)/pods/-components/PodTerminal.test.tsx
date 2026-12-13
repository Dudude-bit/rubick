import { describe, it, expect, vi, beforeEach } from "vite-plus/test";
import { listen } from "@tauri-apps/api/event";
import { act, render, screen, waitFor } from "@testing-library/react";

// ----- Mocks -----

const listeners: Record<
  string,
  ((event: { payload: unknown }) => void) | undefined
> = {};

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(
    async (event: string, handler: (e: { payload: unknown }) => void) => {
      listeners[event] = handler;
      return () => {
        delete listeners[event];
      };
    }
  ),
}));

vi.mock("@/lib/commands", () => ({
  commands: {
    openPodShell: vi.fn(async () => "term-1"),
    closeTerminal: vi.fn(async () => undefined),
    forgetDiscovery: vi.fn(async () => undefined),
    getPod: vi.fn(async () => ({
      containers: [{ name: "app", state: { type: "running" } }],
      status: { phase: "Running" },
    })),
  },
}));

// The real one is an xterm-backed lazy chunk; none of that is under test.
// It measures itself unless a test holds the measurement back.
const pane = vi.hoisted(() => ({
  measure: null as null | (() => void),
  holdSize: false,
  close: undefined as undefined | (() => void),
  ended: undefined as undefined | ((id: string) => void),
}));
vi.mock("@/components/terminal/Terminal", async () => {
  const { useEffect } = await import("react");
  return {
    Terminal: ({
      sessionId,
      onSize,
      replay,
      onClose,
      onSessionEnd,
      closeLabel,
      connecting,
    }: {
      sessionId: string | null;
      onSize?: (cols: number, rows: number) => void;
      replay?: () => string;
      onClose?: () => void;
      onSessionEnd?: (id: string) => void;
      closeLabel?: string;
      connecting?: boolean;
    }) => {
      pane.close = onClose;
      pane.ended = onSessionEnd;
      useEffect(() => {
        pane.measure = () => onSize?.(132, 41);
        if (!pane.holdSize) pane.measure();
      }, [onSize]);
      return (
        <div
          data-testid="terminal-stub"
          data-session-id={sessionId ?? ""}
          data-replay={sessionId ? (replay?.() ?? "") : ""}
          data-close-label={closeLabel ?? ""}
          data-connecting={String(connecting ?? false)}
        />
      );
    },
  };
});

vi.mock("@/lib/toast-error", () => ({ toastWriteError: vi.fn() }));

import { toastWriteError } from "@/lib/toast-error";
import { commands } from "@/lib/commands";
import { heard, useKeptShellStore } from "@/stores/keptShellStore";
import { useScopeTabStore } from "@/stores/scopeTabStore";
import { PodTerminal } from "./PodTerminal";

const closePane = () => pane.close?.();

beforeEach(() => useKeptShellStore.setState({ shells: [] }));

/** The reader asked: the pane may open its one shell. */
const props = {
  podName: "log-demo-7f9",
  namespace: "default",
  uid: "uid-log-demo",
  containerName: "app",
  claim: () => true,
};

function fireFailure(kind: "gone" | "broken" | "refused", message: string) {
  listeners["stream-failed"]!({
    payload: { stream_id: "term-1", kind, message },
  });
}

async function renderConnected() {
  render(<PodTerminal {...props} />);
  await waitFor(() => {
    expect(commands.openPodShell).toHaveBeenCalled();
    expect(listeners["stream-failed"]).toBeDefined();
  });
  await waitFor(() => {
    expect(screen.getByTestId("terminal-stub")).toHaveAttribute(
      "data-session-id",
      "term-1"
    );
  });
}

describe("PodTerminal when the session dies after openPodShell returned", () => {
  beforeEach(() => {
    for (const k of Object.keys(listeners)) delete listeners[k];
    vi.clearAllMocks();
  });

  it("falls into the reconnect banner when the upgrade is rejected", async () => {
    // The k3d reproduction: openPodShell hands back an id, the
    // WebSocket upgrade is answered with a 500 a moment later. Before
    // `stream-failed` existed this left a blank pane and no reason.
    await renderConnected();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    fireFailure(
      "broken",
      "Could not open the shell: failed to upgrade to a WebSocket connection: 500."
    );

    await waitFor(() => {
      expect(screen.getByRole("alert")).toBeInTheDocument();
    });
    expect(
      screen.getByText(/No shell on log-demo-7f9\/app/)
    ).toBeInTheDocument();
    expect(
      screen.getByText(/failed to upgrade to a WebSocket connection: 500/)
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Reconnect/ })
    ).toBeInTheDocument();
    expect(screen.getByTestId("terminal-stub")).toHaveAttribute(
      "data-session-id",
      ""
    );
  });

  it("says the container is gone and offers no reconnect", async () => {
    await renderConnected();

    fireFailure(
      "gone",
      'There is no container left to attach to: pods "log-demo-7f9" not found.'
    );

    await waitFor(() => {
      expect(screen.getByRole("alert")).toBeInTheDocument();
    });
    expect(
      screen.getByText(/log-demo-7f9\/app is no longer available/)
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Reconnect/ }),
      "a container that is gone cannot be reconnected to"
    ).not.toBeInTheDocument();
  });

  /** A refused exec was headlined "No shell" with Reconnect and the error twice. Fails if a refusal reads as a broken connection. */
  it("leads with the refusal, once, and asks again only when told to", async () => {
    await renderConnected();

    act(() =>
      fireFailure(
        "refused",
        "failed to upgrade to a WebSocket connection: failed to switch protocol: 403 Forbidden"
      )
    );

    expect(
      await screen.findByText(
        "This user may not open a shell in log-demo-7f9/app: pods/exec is forbidden."
      )
    ).toBeInTheDocument();
    expect(screen.queryByText(/^No shell/)).not.toBeInTheDocument();
    expect(screen.getAllByText(/refused/i)).toHaveLength(1);
    expect(screen.getAllByText(/403 Forbidden/)).toHaveLength(1);
    expect(screen.queryByText(/No shell on/)).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Reconnect/ })
    ).not.toBeInTheDocument();
    expect(screen.queryByTestId("terminal-stub")).not.toBeInTheDocument();
    expect(commands.openPodShell).toHaveBeenCalledTimes(1);

    act(() =>
      screen.getByRole("button", { name: /Try the read again/ }).click()
    );
    await waitFor(() => expect(commands.openPodShell).toHaveBeenCalledTimes(2));
    expect(await screen.findByTestId("terminal-stub")).toHaveAttribute(
      "data-session-id",
      "term-1"
    );
  });

  it("ignores a failure belonging to another session", async () => {
    await renderConnected();

    listeners["stream-failed"]!({
      payload: {
        stream_id: "some-other-session",
        kind: "broken",
        message: "not ours",
      },
    });

    await waitFor(() => {
      expect(screen.getByTestId("terminal-stub")).toHaveAttribute(
        "data-session-id",
        "term-1"
      );
    });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});

/** What the backend sends when the shell's process exits. */
function closed(sessionId: string) {
  act(() =>
    listeners["terminal-closed"]?.({
      payload: { session_id: sessionId, status: null },
    })
  );
}

describe("a shell the reader exited", () => {
  beforeEach(() => {
    for (const k of Object.keys(listeners)) delete listeners[k];
    vi.clearAllMocks();
  });

  /** Fails if the pane goes on calling an exited shell connected. */
  it("keeps the session id until the backend says it ended", async () => {
    await renderConnected();

    closed("term-2");
    expect(screen.getByTestId("terminal-stub")).toHaveAttribute(
      "data-session-id",
      "term-1"
    );
  });

  /**
   * The pane goes when its tab is parked; the shell is the reader's and stays
   * with the tab. Fails if the pane ends it, or leaves it kept by nobody.
   */
  it("leaves its session with its tab when it goes away", async () => {
    const { unmount } = render(<PodTerminal {...props} />);
    await waitFor(() =>
      expect(screen.getByTestId("terminal-stub")).toHaveAttribute(
        "data-session-id",
        "term-1"
      )
    );

    unmount();

    expect(commands.closeTerminal).not.toHaveBeenCalled();
    expect(useKeptShellStore.getState().shells).toMatchObject([
      {
        id: "term-1",
        tab: useScopeTabStore.getState().activeId,
        pod: "log-demo-7f9",
        container: "app",
      },
    ]);
  });

  /**
   * Coming back to the page attaches to the shell the tab kept, with what it
   * printed while nobody watched. Fails if a second shell is opened, or the
   * pane starts blank.
   */
  it("attaches to the shell its tab kept, with what it printed meanwhile", async () => {
    useKeptShellStore.getState().keep({
      id: "term-kept",
      tab: useScopeTabStore.getState().activeId,
      context: "",
      namespace: "default",
      pod: "log-demo-7f9",
      uid: "uid-log-demo",
      container: "app",
    });
    heard("term-kept", "/srv/app # ls\r\nindex.html\r\n/srv/app # ");

    render(<PodTerminal {...props} />);

    const pane = screen.getByTestId("terminal-stub");
    await waitFor(() =>
      expect(pane).toHaveAttribute("data-session-id", "term-kept")
    );
    expect(pane).toHaveAttribute(
      "data-replay",
      "/srv/app # ls\r\nindex.html\r\n/srv/app # "
    );
    await act(async () => {});
    expect(commands.openPodShell).not.toHaveBeenCalled();
  });

  /** A shell kept for another container is not this pane's. */
  it("opens its own shell when the kept one is in another container", async () => {
    useKeptShellStore.getState().keep({
      id: "term-sidecar",
      tab: useScopeTabStore.getState().activeId,
      context: "",
      namespace: "default",
      pod: "log-demo-7f9",
      uid: "uid-log-demo",
      container: "sidecar",
    });

    await renderConnected();

    expect(commands.openPodShell).toHaveBeenCalledTimes(1);
  });

  /**
   * A StatefulSet pod comes back under its name as another pod. Fails if the
   * pane takes the shell kept in the pod that was deleted for its own.
   */
  it("does not attach to a shell kept in an earlier pod of the same name", async () => {
    useKeptShellStore.getState().keep({
      id: "term-before",
      tab: useScopeTabStore.getState().activeId,
      context: "",
      namespace: "default",
      pod: "log-demo-7f9",
      uid: "uid-deleted",
      container: "app",
    });

    await renderConnected();

    expect(commands.openPodShell).toHaveBeenCalledTimes(1);
  });
});

/**
 * An exec is a change to the cluster, so the pane opens one only on an ask
 * the reader made and nobody has spent: a pane that mounts again after its
 * shell died, or beside a kept shell that has just gone, has none.
 */
describe("a pane with no ask left to spend", () => {
  beforeEach(() => {
    for (const k of Object.keys(listeners)) delete listeners[k];
    vi.clearAllMocks();
  });

  /** Fails if mounting is enough to open an exec, which is how one reopened in a restarted container. */
  it("opens nothing and says the shell ended", async () => {
    const onClose = vi.fn();
    render(<PodTerminal {...props} claim={() => false} onClose={onClose} />);

    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(commands.openPodShell).not.toHaveBeenCalled();
  });

  /** Fails if the pane asks twice for one shell, or opens before it asked. */
  it("spends the ask once, for the one shell it opens", async () => {
    const claim = vi.fn(() => true);
    render(<PodTerminal {...props} claim={claim} />);

    await waitFor(() => expect(commands.openPodShell).toHaveBeenCalledOnce());
    expect(claim).toHaveBeenCalledOnce();
  });

  /** Fails if attaching to a kept shell spends an ask the reader made for another. */
  it("leaves the ask alone when it attaches to a kept shell", async () => {
    useKeptShellStore.getState().keep({
      id: "term-kept",
      tab: useScopeTabStore.getState().activeId,
      context: "",
      namespace: "default",
      pod: "log-demo-7f9",
      uid: "uid-log-demo",
      container: "app",
    });
    const claim = vi.fn(() => true);
    render(<PodTerminal {...props} claim={claim} />);
    await act(async () => {});

    expect(claim).not.toHaveBeenCalled();
    expect(commands.openPodShell).not.toHaveBeenCalled();
  });

  /** Lena met the same shell as "Терминал" and "Оболочка". Fails if its × calls it anything but a shell. */
  it("calls its close button ending the shell", async () => {
    await renderConnected();
    expect(screen.getByTestId("terminal-stub")).toHaveAttribute(
      "data-close-label",
      "End the shell in log-demo-7f9"
    );
  });

  /** Ending it is the reader's own act. Fails if × leaves the shell kept or running. */
  it("ends the shell and lets go of it when the reader closes the pane", async () => {
    await renderConnected();
    expect(useKeptShellStore.getState().shells).toHaveLength(1);

    act(() => {
      closePane();
    });

    expect(commands.closeTerminal).toHaveBeenCalledWith("term-1");
    await waitFor(() =>
      expect(useKeptShellStore.getState().shells).toEqual([])
    );
  });
});

describe("a shell opened at the pane's size", () => {
  beforeEach(() => {
    for (const k of Object.keys(listeners)) delete listeners[k];
    vi.clearAllMocks();
    pane.holdSize = false;
  });

  /**
   * Lena's Shell opened on three prompts: busybox draws one more for each
   * resize, and the pane's size used to follow the shell. Fails if the
   * shell is opened before, or without, the size the pane measured.
   */
  it("waits for the pane to measure itself and opens at that size", async () => {
    pane.holdSize = true;
    render(<PodTerminal {...props} />);
    await waitFor(() => expect(pane.measure).not.toBeNull());
    expect(commands.openPodShell).not.toHaveBeenCalled();

    act(() => pane.measure!());

    await waitFor(() =>
      expect(commands.openPodShell).toHaveBeenCalledWith(
        "default",
        "log-demo-7f9",
        "app",
        null,
        132,
        41
      )
    );
  });

  /**
   * The page was left while the shell was still opening. Fails if the id
   * that answers afterwards is kept by nobody and the shell left running.
   */
  it("closes a session that answers after the pane went away", async () => {
    let answer!: (id: string) => void;
    vi.mocked(commands.openPodShell).mockImplementationOnce(
      () => new Promise((resolve) => (answer = resolve))
    );
    const { unmount } = render(<PodTerminal {...props} />);
    await waitFor(() => expect(commands.openPodShell).toHaveBeenCalled());

    unmount();
    await act(async () => answer("term-late"));

    expect(commands.closeTerminal).toHaveBeenCalledWith("term-late");
  });
});

describe("PodTerminal while the shell opens and after it ends", () => {
  beforeEach(() => {
    for (const k of Object.keys(listeners)) delete listeners[k];
    vi.clearAllMocks();
  });

  /** The old id must not hide either type of failure from a replacement. */
  it.each(["PERMISSION_DENIED", "NO_ANSWER"])(
    "keeps one new shell attempt and shows %s with the transcript",
    async (code) => {
      await renderConnected();
      closed("term-1");
      let fail!: (error: unknown) => void;
      vi.mocked(commands.openPodShell).mockImplementationOnce(
        () =>
          new Promise((_, reject) => {
            fail = reject;
          })
      );
      const start = screen.getByRole("button", { name: "Start a new shell" });
      act(() => {
        start.click();
        start.click();
      });
      expect(commands.openPodShell).toHaveBeenCalledTimes(2);
      expect(screen.getByTestId("terminal-stub")).toHaveAttribute(
        "data-session-id",
        ""
      );
      expect(screen.getByTestId("terminal-stub")).toHaveAttribute(
        "data-connecting",
        "true"
      );
      expect(
        screen.queryByRole("button", { name: "Start a new shell" })
      ).toBeNull();
      await act(async () =>
        fail({ code, message: "replacement refused by cluster" })
      );
      expect(
        await screen.findByText(/replacement refused by cluster/)
      ).toBeVisible();
      expect(screen.getByTestId("terminal-stub")).toBeVisible();
      expect(
        screen.getByRole("button", {
          name:
            code === "PERMISSION_DENIED" ? "Try the read again" : "Reconnect",
        })
      ).toBeVisible();
    }
  );

  /** An old pod read must never disconnect a newer shell, even after a successful GET. */
  it.each(["gone", "terminated"])(
    "ignores an earlier session's delayed %s result",
    async (outcome) => {
      let settle!: () => void;
      vi.mocked(commands.getPod).mockImplementationOnce(
        () =>
          new Promise((resolve, reject) => {
            settle = () =>
              outcome === "gone"
                ? reject({ code: "NOT_FOUND", message: "gone" })
                : resolve({
                    containers: [],
                    status: { phase: "Failed", display: "Error" },
                  } as unknown as Awaited<ReturnType<typeof commands.getPod>>);
          })
      );
      await renderConnected();
      await waitFor(() => expect(commands.getPod).toHaveBeenCalled());
      closed("term-1");
      vi.mocked(commands.openPodShell).mockResolvedValueOnce("term-2");
      act(() =>
        screen.getByRole("button", { name: "Start a new shell" }).click()
      );
      await waitFor(() =>
        expect(screen.getByTestId("terminal-stub")).toHaveAttribute(
          "data-session-id",
          "term-2"
        )
      );
      await act(async () => settle());
      expect(commands.closeTerminal).not.toHaveBeenCalledWith("term-2");
      expect(screen.getByTestId("terminal-stub")).toHaveAttribute(
        "data-session-id",
        "term-2"
      );
      expect(screen.queryByRole("alert")).toBeNull();
    }
  );

  /** A missed close is confirmed by the terminal child for its own session. */
  it("offers a fresh shell after the child confirms a missed close", async () => {
    await renderConnected();
    act(() => pane.ended?.("old"));
    expect(screen.queryByText("Start a new shell")).toBeNull();
    act(() => pane.ended?.("term-1"));
    expect(screen.getByText("Start a new shell")).toBeVisible();
    expect(screen.getByTestId("terminal-stub")).toHaveAttribute(
      "data-session-id",
      "term-1"
    );
  });

  /** A fast exec error must not be emitted before the failure listener is installed. */
  it("waits for the stream failure listener before opening the shell", async () => {
    let ready!: () => void;
    const installed = new Promise<void>((resolve) => {
      ready = resolve;
    });
    const original = vi.mocked(listen).getMockImplementation()!;
    vi.mocked(listen).mockImplementation(async (channel, handler) => {
      if (channel === "stream-failed") await installed;
      return original(channel, handler);
    });
    try {
      render(<PodTerminal {...props} />);
      await act(async () => {});
      expect(commands.openPodShell).not.toHaveBeenCalled();
      await act(async () => ready());
      await waitFor(() =>
        expect(commands.openPodShell).toHaveBeenCalledTimes(1)
      );
    } finally {
      ready();
      vi.mocked(listen).mockImplementation(original);
    }
  });

  /** A manual close rejected before IPC leaves the live session on the same tab. */
  it("keeps the live pane and reports a failed explicit close", async () => {
    const onClose = vi.fn();
    render(<PodTerminal {...props} onClose={onClose} />);
    await waitFor(() =>
      expect(screen.getByTestId("terminal-stub")).toHaveAttribute(
        "data-session-id",
        "term-1"
      )
    );
    const failure = new Error("bridge unavailable");
    vi.mocked(commands.closeTerminal).mockRejectedValueOnce(failure);
    await act(async () => {
      closePane();
    });
    expect(onClose).not.toHaveBeenCalled();
    expect(toastWriteError).toHaveBeenCalledWith(
      "Could not end the shell",
      failure
    );
    expect(useKeptShellStore.getState().shells[0]?.id).toBe("term-1");
    expect(screen.getByTestId("terminal-stub")).toHaveAttribute(
      "data-session-id",
      "term-1"
    );
  });

  /**
   * With no session id the badge said "Idle" over a blank body for the whole
   * handshake. Fails if the pane stops telling the terminal it is connecting.
   */
  it("tells the terminal it is connecting until the shell answers", async () => {
    let answer!: (id: string) => void;
    vi.mocked(commands.openPodShell).mockImplementationOnce(
      () => new Promise<string>((resolve) => (answer = resolve))
    );
    render(<PodTerminal {...props} />);
    await waitFor(() => expect(commands.openPodShell).toHaveBeenCalledOnce());
    expect(screen.getByTestId("terminal-stub")).toHaveAttribute(
      "data-connecting",
      "true"
    );
    await act(async () => answer("term-1"));
    await waitFor(() =>
      expect(screen.getByTestId("terminal-stub")).toHaveAttribute(
        "data-connecting",
        "false"
      )
    );
  });

  /**
   * Typing `exit` left a neutral "Ended" badge and nowhere to go but the
   * small cross. Fails if the pane stops offering a new shell in place.
   */
  it("offers a new shell when the shell exits on its own", async () => {
    await renderConnected();
    await waitFor(() => expect(listeners["terminal-closed"]).toBeDefined());
    act(() =>
      listeners["terminal-closed"]!({ payload: { session_id: "term-1" } })
    );
    expect(
      await screen.findByText(/The shell on log-demo-7f9\/app ended/)
    ).toBeInTheDocument();
    vi.mocked(commands.openPodShell).mockClear();
    screen.getByRole("button", { name: /Start a new shell/ }).click();
    await waitFor(() => expect(commands.openPodShell).toHaveBeenCalledTimes(1));
  });
});
