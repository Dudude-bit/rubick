import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type { Diagnostics } from "@/generated/types";
import { useToast } from "@/components/ui/use-toast";
import { useCopyToClipboard } from "@/hooks/useCopyToClipboard";
import { shownPath, useShownPath } from "@/lib/hide-paths";
import { loadPathIdentity, usePrivacyStore } from "@/stores/privacyStore";

const collectDiagnostics = vi.fn();
const pathIdentity = vi.fn();
/** A failed read, outside the spy: a spy reset earlier in the file reports the rejection it returns as the test's own failure. */
let refusedWith: unknown = null;
vi.mock("@/lib/commands", () => ({
  commands: {
    pathIdentity: () => pathIdentity(),
    collectDiagnostics: (redact: boolean) =>
      refusedWith ? Promise.reject(refusedWith) : collectDiagnostics(redact),
  },
}));

const writeText = vi.fn();
vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({
  writeText: (text: string) => writeText(text),
}));

const { DiagnosticsSettings } = await import("./DiagnosticsSettings");

beforeEach(() => usePrivacyStore.setState({ hidePaths: true }));

const empty: Diagnostics = {
  shell: { outcome: "imported", shell: "/bin/zsh", adopted: 3, removed: 0 },
  searchPathIsReal: true,
  searchPath: [{ path: "/opt/homebrew/bin", exists: true }],
  tools: [
    {
      name: "kubectl",
      path: "/usr/local/bin/kubectl",
      version: "v1.31.0",
    },
  ],
  plugins: [],
  contexts: [],
  kubeconfig: null,
  app: {
    version: "4.0.1",
    os: "macos aarch64",
    configPath: null,
    logDestination: "/Users/someone/Library/Logs/com.k8s-gui.app/rubick.log",
  },
  findings: [],
  connections: [],
};

function renderPane() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <DiagnosticsSettings />
    </QueryClientProvider>
  );
}

function refusePrivacyWrites(blockRemoval = false) {
  const storage = window.localStorage;
  const owner: Storage = Object.hasOwn(storage, "setItem")
    ? storage
    : Object.getPrototypeOf(storage);
  const save = storage.setItem.bind(storage);
  const remove = storage.removeItem.bind(storage);
  const attempted = vi.fn();
  const writes = vi.spyOn(owner, "setItem").mockImplementation((key, value) => {
    if (key !== "privacy") return save(key, value);
    attempted();
    throw new DOMException("full", "QuotaExceededError");
  });
  const deletes = vi.spyOn(owner, "removeItem").mockImplementation((key) => {
    if (key !== "privacy" || !blockRemoval) return remove(key);
    throw new DOMException("blocked", "SecurityError");
  });
  return {
    attempted,
    restore() {
      writes.mockRestore();
      deletes.mockRestore();
    },
  };
}

describe("DiagnosticsSettings", () => {
  beforeEach(() => {
    collectDiagnostics.mockReset().mockResolvedValue(empty);
    writeText.mockReset();
  });

  /** A failed IPC call must never expose the very home the reader asked to hide. */
  it("withholds local paths until a failed identity check succeeds on retry", async () => {
    const before = usePrivacyStore.getState();
    const path = "/home/marco/prod";
    function Path() {
      const shown = useShownPath()(path);
      return <span aria-label={shown}>{shown}</span>;
    }
    pathIdentity
      .mockRejectedValueOnce(new Error("not available"))
      .mockResolvedValueOnce({
        roots: [{ root: "/home/marco", standIn: "~" }],
        user: "marco",
      });
    try {
      await loadPathIdentity();
      const page = renderPane();
      const row = render(<Path />);
      expect(document.body).not.toHaveTextContent(path);
      expect(screen.queryByLabelText(path)).not.toBeInTheDocument();
      expect(shownPath(path)).not.toContain("marco");
      fireEvent.click(
        screen.getByRole("button", { name: /retry path protection/i })
      );
      await screen.findByLabelText("~/prod");
      expect(shownPath(path)).toBe("~/prod");
      expect(pathIdentity).toHaveBeenCalledTimes(2);
      row.unmount();
      page.unmount();
    } finally {
      usePrivacyStore.setState(before);
    }
  });

  /** Two outstanding retries could restore an earlier failure after a successful read. */
  it("keeps a single path check in flight across settings visits and allows another after refusal", async () => {
    const previous = usePrivacyStore.getState();
    usePrivacyStore.setState({ identity: "unavailable" });
    let decline!: (reason: Error) => void;
    const slow = new Promise<never>((_, reject) => {
      decline = reject;
    });
    pathIdentity
      .mockReset()
      .mockReturnValueOnce(slow)
      .mockResolvedValueOnce({
        roots: [{ root: "/home/marco", standIn: "~" }],
        user: "marco",
      });
    const retry = () =>
      screen.getByRole("button", { name: /retry path protection/i });
    try {
      const first = renderPane();
      fireEvent.click(retry());
      first.unmount();
      renderPane();
      expect(retry()).toBeDisabled();
      expect(retry()).toHaveAttribute("aria-busy", "true");
      fireEvent.click(retry());
      expect(pathIdentity).toHaveBeenCalledTimes(1);
      await act(async () => decline(new Error("still unavailable")));
      await waitFor(() => expect(retry()).toBeEnabled());
      expect(shownPath("/home/marco/prod")).not.toContain("marco");
      await act(async () => {
        fireEvent.click(retry());
      });
      expect(pathIdentity).toHaveBeenCalledTimes(2);
      expect(shownPath("/home/marco/prod")).toBe("~/prod");
    } finally {
      decline(new Error("settled"));
      await slow.catch(() => {});
      usePrivacyStore.setState(previous);
    }
  });

  /** Writing an unchanged preference on startup used to throw before the host was even asked. */
  it("keeps paths hidden and allows retry when privacy storage refuses writes", async () => {
    const previous = usePrivacyStore.getState();
    usePrivacyStore.setState({
      identity: null,
      checkingIdentity: false,
      hidePaths: true,
    });
    const path = "/home/marco/prod";
    function LocalFile() {
      const label = useShownPath()(path);
      return <span aria-label={label}>{label}</span>;
    }
    let reject!: (error: Error) => void;
    const request = new Promise<never>((_, no) => {
      reject = no;
    });
    pathIdentity
      .mockReset()
      .mockReturnValueOnce(request)
      .mockResolvedValueOnce({
        roots: [{ root: "/home/marco", standIn: "~" }],
        user: "marco",
      });
    const { attempted, restore } = refusePrivacyWrites();
    const starting = Promise.allSettled([loadPathIdentity()]);
    try {
      expect(pathIdentity).toHaveBeenCalledTimes(1);
      expect(usePrivacyStore.getState().checkingIdentity).toBe(true);
      expect(shownPath(path)).not.toContain("marco");
      reject(new Error("host unavailable"));
      expect((await starting)[0].status).toBe("fulfilled");
      expect(usePrivacyStore.getState().checkingIdentity).toBe(false);
      renderPane();
      render(<LocalFile />);
      expect(screen.queryByLabelText(path)).toBeNull();
      expect(document.body).not.toHaveTextContent(path);
      expect(
        screen.getByLabelText("Path hidden. Try again in Diagnostics.")
      ).toBeVisible();
      const retry = screen.getByRole("button", {
        name: /retry path protection/i,
      });
      expect(retry).toBeEnabled();
      fireEvent.click(retry);
      expect(await screen.findByLabelText("~/prod")).toHaveTextContent(
        "~/prod"
      );
      expect(shownPath(path)).toBe("~/prod");
      expect(pathIdentity).toHaveBeenCalledTimes(2);
      expect(attempted).not.toHaveBeenCalled();
      expect(usePrivacyStore.getState().checkingIdentity).toBe(false);
    } finally {
      restore();
      reject(new Error("settled"));
      await request.catch(() => {});
      await starting;
      act(() => usePrivacyStore.setState(previous));
      pathIdentity.mockReset();
    }
  });

  /** After protection is re-enabled a full disk must not leave the old opt-out for the next launch. */
  it("drops a stale unredacted preference if it cannot be overwritten", () => {
    const previous = usePrivacyStore.getState();
    const storage = window.localStorage;
    const old = storage.getItem("privacy");
    const set = previous.setHidePaths;
    set(false);
    expect(JSON.parse(storage.getItem("privacy")!)).toEqual({
      version: 1,
      state: { hidePaths: false },
    });
    const { attempted, restore } = refusePrivacyWrites();
    try {
      set(true);
      expect(attempted).toHaveBeenCalledTimes(1);
      expect(usePrivacyStore.getState().hidePaths).toBe(true);
      expect(storage.getItem("privacy")).toBeNull();
    } finally {
      restore();
      usePrivacyStore.setState(previous);
      if (old === null) storage.removeItem("privacy");
      else storage.setItem("privacy", old);
    }
  });

  /** A refused overwrite and a refused fallback leave the previous preference for the next launch. */
  it.each([true, false])(
    "says hidePaths=%s is temporary when saving fails and lets the reader retry",
    (hidePaths) => {
      const previous = usePrivacyStore.getState();
      const storage = window.localStorage;
      const old = storage.getItem("privacy");
      previous.setHidePaths(!hidePaths);
      const { restore } = refusePrivacyWrites(true);
      const page = renderPane();
      try {
        act(() => previous.setHidePaths(hidePaths));
        expect(
          screen.getByRole("checkbox", { name: /redact/i })
        ).toHaveAttribute("aria-checked", String(hidePaths));
        expect(
          screen.getByText(/could not save it for the next launch/i)
        ).toBeVisible();
        restore();
        fireEvent.click(screen.getByRole("button", { name: "Retry" }));
        expect(
          screen.queryByText(/could not save it for the next launch/i)
        ).toBeNull();
        expect(JSON.parse(storage.getItem("privacy")!)).toEqual({
          version: 1,
          state: { hidePaths },
        });
      } finally {
        page.unmount();
        restore();
        usePrivacyStore.setState(previous);
        if (old === null) storage.removeItem("privacy");
        else storage.setItem("privacy", old);
      }
    }
  );

  it("reads redacted, because the button beside it copies what it read", async () => {
    renderPane();
    await waitFor(() => expect(collectDiagnostics).toHaveBeenCalled());
    expect(collectDiagnostics).toHaveBeenCalledWith(true);
  });

  it("re-reads unredacted only when the reader turns redaction off", async () => {
    const user = userEvent.setup();
    renderPane();
    await waitFor(() => expect(collectDiagnostics).toHaveBeenCalled());

    await user.click(screen.getByRole("checkbox", { name: /redact/i }));
    await waitFor(() => expect(collectDiagnostics).toHaveBeenCalledWith(false));
  });

  /**
   * The box hid paths in this report only, so the Helm page beside it still
   * printed Lena's home. Fails if the box stops being the one every other
   * screen reads.
   */
  it("is the box every screen that prints a path follows", async () => {
    const user = userEvent.setup();
    renderPane();
    expect(
      screen.getByText(/Applies to every path from this computer/)
    ).toBeInTheDocument();
    await user.click(screen.getByRole("checkbox", { name: /redact/i }));
    expect(usePrivacyStore.getState().hidePaths).toBe(false);
  });

  /**
   * Sam's recordings, taken from this page, counted collectDiagnostics at a
   * quarter second every eight among the app's own numbers. Fails if the
   * page reads the machine again on a timer, or not when asked.
   */
  it("reads the machine on open and when asked, never on a timer", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      renderPane();
      await waitFor(() => expect(collectDiagnostics).toHaveBeenCalledTimes(1));
      await vi.advanceTimersByTimeAsync(60_000);
      expect(collectDiagnostics).toHaveBeenCalledTimes(1);

      fireEvent.click(
        await screen.findByRole("button", { name: /read again/i })
      );
      await waitFor(() => expect(collectDiagnostics).toHaveBeenCalledTimes(2));
      expect(screen.getByText(/^Read at /)).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  /** A read asked for again that failed left the last read on screen as if it were the new one. Fails if the failure is not said beside it. */
  it("says a read asked for again failed, and which read is on screen", async () => {
    renderPane();
    await screen.findByText(/^Read at /);
    refusedWith = { code: "INTERNAL", message: "spawn failed" };
    try {
      fireEvent.click(screen.getByRole("button", { name: /read again/i }));
      expect(
        await screen.findByText(
          /^Could not read again\. This is the read from /
        )
      ).toHaveClass("text-err");
    } finally {
      refusedWith = null;
    }
  });

  it("copies a report that names the version", async () => {
    const user = userEvent.setup();
    renderPane();
    await waitFor(() => expect(collectDiagnostics).toHaveBeenCalled());

    await user.click(
      await screen.findByRole("button", { name: /copy diagnostics/i })
    );
    await waitFor(() => expect(writeText).toHaveBeenCalled());
    expect(writeText.mock.calls[0][0]).toContain("4.0.1");
  });

  /** A delayed command must not replace the report that a reader is about to share. */
  it("keeps a report chosen later and confirms it only after the desktop write", async () => {
    const { result } = renderHook(() => ({
      copy: useCopyToClipboard(),
      toast: useToast().toasts[0],
    }));
    let answer!: (text: string) => void;
    const earlier = result.current.copy(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        })
    );
    let written!: () => void;
    writeText.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        written = resolve;
      })
    );
    renderPane();
    await waitFor(() => expect(copy()).toBeEnabled());
    const previous = result.current.toast?.id;
    fireEvent.click(copy());
    expect(writeText.mock.calls[0][0]).toContain("4.0.1");
    expect(result.current.toast?.id).toBe(previous);
    await act(async () => written());
    expect(result.current.toast?.title).toBe("Diagnostics copied");
    await act(async () => {
      answer("older");
      await earlier;
    });
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(result.current.toast?.title).toBe("Diagnostics copied");
  });

  /** An unsuccessful export used to reject outside the UI. */
  it("reports a refused diagnostics copy", async () => {
    const { result } = renderHook(() => useToast());
    writeText.mockRejectedValueOnce(new Error("diagnostics write refused"));
    renderPane();
    await waitFor(() => expect(copy()).toBeEnabled());
    fireEvent.click(copy());
    await waitFor(() =>
      expect(result.current.toasts[0]).toMatchObject({
        title: "Could not copy",
        description: "diagnostics write refused",
      })
    );
  });
});

/** Marco's machine, read plain and read with names and paths hidden. */
function marcos(redact: boolean): Diagnostics {
  const home = redact ? "~" : "/home/marco";
  return {
    ...empty,
    searchPath: [{ path: `${home}/.local/bin`, exists: true }],
    app: {
      ...empty.app,
      configPath: `${home}/.config/k8s-gui/config.toml`,
      logDestination: `${home}/.local/share/com.k8s-gui.app/logs/rubick.log`,
    },
  };
}

const copy = () => screen.getByRole("button", { name: /copy diagnostics/i });
const box = () => screen.getByRole("checkbox", { name: /redact/i });
const searchPath = () =>
  screen.getByText(/^Search path/).closest("details") as HTMLDetailsElement;

describe("DiagnosticsSettings' redact names and paths box", () => {
  beforeEach(() => writeText.mockReset());

  /**
   * Lena opened the sections, unticked the box to compare and every section
   * snapped shut. Fails if a toggle loses the sections the reader opened.
   */
  it("keeps the open sections open across a toggle", async () => {
    collectDiagnostics
      .mockReset()
      .mockImplementation(async (redact: boolean) => marcos(redact));
    renderPane();
    await screen.findByText("~/.local/bin");
    searchPath().open = true;

    fireEvent.click(box());
    await screen.findByText("/home/marco/.local/bin");
    expect(searchPath().open).toBe(true);
  });

  /**
   * A report read in plain text must leave the page and the copy button
   * as soon as the reader asks to redact it.
   */
  it("copies nothing while the read on screen is not the one the box asks for", async () => {
    let answer: (d: Diagnostics) => void = () => {};
    collectDiagnostics
      .mockReset()
      .mockImplementation(async (redact: boolean) =>
        redact && collectDiagnostics.mock.calls.length > 1
          ? new Promise<Diagnostics>((resolve) => (answer = resolve))
          : marcos(redact)
      );
    render(
      <QueryClientProvider
        client={
          new QueryClient({
            defaultOptions: { queries: { retry: false, gcTime: 0 } },
          })
        }
      >
        <DiagnosticsSettings />
      </QueryClientProvider>
    );
    await screen.findByText("~/.local/bin");
    fireEvent.click(box());
    await screen.findByText("/home/marco/.local/bin");

    fireEvent.click(box());
    await waitFor(() => expect(collectDiagnostics).toHaveBeenCalledTimes(3));
    expect(document.body).not.toHaveTextContent("/home/marco");
    fireEvent.click(copy());
    expect(writeText).not.toHaveBeenCalled();

    answer(marcos(true));
    await waitFor(() => expect(copy()).toBeEnabled());
    fireEvent.click(copy());
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    expect(writeText.mock.calls[0][0]).not.toContain("marco");
  });
});

describe("DiagnosticsSettings before the machine is read", () => {
  beforeEach(() => collectDiagnostics.mockReset());

  /**
   * Marco aimed at Start and hit nothing: the environment blocks landed and
   * pushed it 300 px down; then Dana's Start still rose 10 px, the reading
   * rows and line being a pixel and a few taller than the read ones. Fails
   * if the page while reading is not drawn by the read page's own rows and
   * in the all-clear sentence's room, or says all clear before it read.
   */
  it("takes the room the read page takes while it reads, to the pixel", async () => {
    let answer: (value: Diagnostics) => void = () => {};
    collectDiagnostics.mockReturnValue(
      new Promise<Diagnostics>((resolve) => (answer = resolve))
    );
    const { container } = renderPane();
    const reading = screen.getByTestId("diagnostics-reading");
    const rows = [...reading.querySelectorAll("details")].map(
      (row) => row.className
    );
    const room = screen.getByText(/No problems found/);
    expect(room).toHaveAttribute("aria-hidden", "true");
    expect(room).toHaveClass("invisible", "text-xs");
    expect(room.parentElement).toHaveClass("grid", "max-w-[72ch]");
    answer(empty);
    await waitFor(() =>
      expect(screen.queryByTestId("diagnostics-reading")).toBeNull()
    );
    const read = [...container.querySelectorAll("details")].map(
      (row) => row.className
    );
    expect(rows).toEqual(read);
    const allClear = screen.getByText(/No problems found/);
    expect(allClear).toHaveClass("max-w-[72ch]", "text-xs");
    expect(allClear).not.toHaveAttribute("aria-hidden");
  });

  /** A machine not yet read is not one with no problems; fails if the page says all clear before, or instead of, an answer. */
  it("says all clear only once read, and says a failed read failed", async () => {
    refusedWith = { code: "INTERNAL", message: "spawn failed" };
    renderPane();
    expect(
      await screen.findByText(
        "Could not read what this app can see of the machine."
      )
    ).toBeInTheDocument();
    expect(screen.getByText(/spawn failed/)).toBeInTheDocument();
    expect(screen.queryByText(/No problems found/)).toBeNull();
    refusedWith = null;
  });
});
