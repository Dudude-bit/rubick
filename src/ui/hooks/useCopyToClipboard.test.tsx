import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { ClusterMenu } from "@/components/cluster/ClusterMenu";
import { CopyButton, CopyableValue } from "@/components/ui/copyable-value";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useToast } from "@/components/ui/use-toast";
import { useT } from "@/i18n/useT";
import { Toaster } from "@/components/ui/toaster";
import { usePrivacyStore } from "@/stores/privacyStore";
import { openExternal } from "@/lib/open-external";
import { useCopyLink } from "@/routes/c/$cluster/-shell/useCopyLink";
import { useCopyToClipboard } from "./useCopyToClipboard";

const host = vi.hoisted(() => ({
  copyText: vi.fn(async (_text: string) => {}),
  openOutside: vi.fn(async (_url: string) => {}),
}));
vi.mock("@/lib/host", async (original) => ({
  ...(await original<typeof import("@/lib/host")>()),
  ...host,
}));
vi.mock("@/hooks/useLocationHref", () => ({
  useLocationHref: () => "/c/prod/pods",
}));

const browser = vi.fn(async (_text: string) => {});
beforeEach(() => {
  host.copyText.mockReset();
  host.openOutside.mockReset();
  browser.mockReset();
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: browser },
  });
});

function later<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const pending = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { pending, resolve, reject };
}

function pendingCommand() {
  const { result } = renderHook(() => ({
    copy: useCopyToClipboard(),
    toast: useToast().toasts[0],
  }));
  const line = later<string>();
  const writing = result.current.copy(() => line.pending);
  return async () => {
    const newest = result.current.toast?.id;
    await act(async () => {
      line.resolve("old command");
      await writing;
    });
    expect(host.copyText).not.toHaveBeenCalledWith("old command");
    expect(result.current.toast?.id).toBe(newest);
  };
}

describe("a command waiting for its target", () => {
  /** Keyboard commands and the browser menu both dispatch clipboard events on the selection. */
  it.each(["copy", "cut"])(
    "leaves a later manual %s alone, even inside an editor",
    async (kind) => {
      const finish = pendingCommand();
      render(
        <textarea
          onCopy={(e) => e.stopPropagation()}
          onCut={(e) => e.stopPropagation()}
        />
      );
      const action = new Event(kind, { bubbles: true, cancelable: true });
      fireEvent(screen.getByRole("textbox"), action);
      expect(action.defaultPrevented).toBe(false);
      await finish();
      expect(browser).not.toHaveBeenCalled();
    }
  );

  /** Either affordance in a data row is a new choice, including the keyboard-only in-line mark. */
  it.each(["value", "name", "cut value"])(
    "keeps a later %s copied from a row",
    async (kind) => {
      const finish = pendingCommand();
      render(
        <TooltipProvider>
          {kind === "name" ? (
            <CopyButton value="api" label="Copy name" />
          ) : (
            <CopyableValue value="api" cut={kind === "cut value"} />
          )}
        </TooltipProvider>
      );
      const button = screen.getByRole("button");
      if (kind === "cut value") fireEvent.keyDown(button, { key: "Enter" });
      else fireEvent.click(button);
      await waitFor(() =>
        expect(screen.getByRole("status")).toHaveTextContent("Copied")
      );
      expect(browser).toHaveBeenCalledWith("api");
      await finish();
    }
  );

  /** Closing the cluster menu must not undo the choice of its real name. */
  it("keeps the context name copied from the cluster menu", async () => {
    const finish = pendingCommand();
    render(
      <ClusterMenu context="prod">
        <button>Alias</button>
      </ClusterMenu>
    );
    fireEvent.contextMenu(screen.getByRole("button"));
    const item = await screen.findByRole("menuitem", {
      name: "Copy context name",
    });
    await act(async () => {
      fireEvent.click(item);
    });
    expect(browser).toHaveBeenCalledWith("prod");
    await finish();
  });

  /** A rejected write leaves the clipboard unchanged, never filled in by the older command. */
  it("tells the reader when the cluster menu cannot write a name", async () => {
    const finish = pendingCommand();
    const { result } = renderHook(() => useToast());
    browser.mockRejectedValueOnce(new Error("name write refused"));
    render(
      <ClusterMenu context="prod">
        <button>Alias</button>
      </ClusterMenu>
    );
    fireEvent.contextMenu(screen.getByRole("button"));
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Copy context name" })
    );
    await waitFor(() =>
      expect(result.current.toasts[0]).toMatchObject({
        title: "Could not copy",
        description: "name write refused",
      })
    );
    await finish();
  });

  /** A deep link requested by keyboard is newer than the pending command. */
  it("keeps the keyboard link and confirms it only after the desktop write", async () => {
    const finish = pendingCommand();
    const write = later<void>();
    host.copyText.mockReturnValueOnce(write.pending);
    const { result } = renderHook(() => {
      useCopyLink();
      return useToast().toasts[0];
    });
    const before = result.current?.id;
    fireEvent.keyDown(window, { key: "c", ctrlKey: true, shiftKey: true });
    expect(host.copyText).toHaveBeenCalledWith(
      expect.stringMatching(/^rubick:\/\/open\/c\/prod\/pods\?/)
    );
    expect(result.current?.id).toBe(before);
    await act(async () => write.resolve());
    expect(result.current?.title).toBe("Copied where you are");
    await finish();
  });

  /** A cluster name can match the OS login. The toast still promises the URL just copied. */
  it.each(["unavailable" as const, { roots: [], user: "prod" }])(
    "shows the exact keyboard link while hiding paths with %j",
    async (identity) => {
      const previous = usePrivacyStore.getState();
      usePrivacyStore.setState({ identity, hidePaths: true });
      const page = render(<Toaster />);
      const keys = renderHook(useCopyLink);
      try {
        await act(async () => {
          fireEvent.keyDown(window, {
            key: "c",
            ctrlKey: true,
            shiftKey: true,
          });
        });
        expect(host.copyText).toHaveBeenCalledOnce();
        const [link] = host.copyText.mock.calls[0];
        expect(link).toMatch(/^rubick:\/\/open\/c\/prod\/pods\?/);
        expect(document.body).toHaveTextContent(link);
      } finally {
        keys.unmount();
        page.unmount();
        usePrivacyStore.setState(previous);
      }
    }
  );

  /** The physical C key can send Cyrillic С without being a different shortcut. */
  it("keeps the link copied on a Cyrillic keyboard over an earlier command", async () => {
    const finish = pendingCommand();
    renderHook(useCopyLink);
    await act(async () => {
      fireEvent.keyDown(window, {
        key: "С",
        code: "KeyC",
        ctrlKey: true,
        shiftKey: true,
      });
    });
    expect(host.copyText).toHaveBeenCalledWith(
      expect.stringMatching(/^rubick:\/\/open\/c\/prod\/pods\?/)
    );
    await finish();
  });

  /** The editor can own the gesture before the global handler sees it. */
  it("leaves a claimed link shortcut with the editor", () => {
    renderHook(useCopyLink);
    const event = new KeyboardEvent("keydown", {
      key: "C",
      code: "KeyC",
      metaKey: true,
      shiftKey: true,
      cancelable: true,
    });
    event.preventDefault();
    fireEvent(window, event);
    expect(host.copyText).not.toHaveBeenCalled();
  });

  /** A desktop failure previously left the shortcut silent and rejected an unhandled promise. */
  it("announces refusal of the keyboard link", async () => {
    host.copyText.mockRejectedValueOnce(new Error("keyboard write refused"));
    const { result } = renderHook(() => {
      useCopyLink();
      return useToast().toasts[0];
    });
    fireEvent.keyDown(window, { key: "c", metaKey: true, shiftKey: true });
    await waitFor(() =>
      expect(result.current).toMatchObject({
        title: "Could not copy",
        description: "keyboard write refused",
      })
    );
  });
});

describe("an external link whose browser might not open", () => {
  const url = "https://example.invalid/docs";

  /** The fallback is an offer to copy the address, never permission to replace a subsequent selection. */
  it.each(["button", "copy", "cut"])(
    "does not overwrite a later %s on a late failure",
    async (kind) => {
      const { result } = renderHook(() => ({
        copy: useCopyToClipboard(),
        t: useT(),
      }));
      const opening = later<void>();
      host.openOutside.mockReturnValueOnce(opening.pending);
      const done = openExternal(url, "Example", result.current.t);
      if (kind === "button") await act(() => result.current.copy("newer"));
      else fireEvent(document, new Event(kind, { bubbles: true }));
      await act(async () => {
        opening.reject(new Error("no browser"));
        await done;
      });
      expect(browser).not.toHaveBeenCalledWith(url);
      expect(host.copyText).not.toHaveBeenCalled();
    }
  );

  /** Opening a link is not itself a clipboard choice. */
  it("leaves an earlier command intact when the browser opens", async () => {
    const { result } = renderHook(() => ({
      copy: useCopyToClipboard(),
      t: useT(),
    }));
    const line = later<string>();
    const writing = result.current.copy(() => line.pending);
    await openExternal(url, "Example", result.current.t);
    await act(async () => {
      line.resolve("command");
      await writing;
    });
    expect(host.copyText).toHaveBeenCalledWith("command");
    expect(browser).not.toHaveBeenCalled();
  });

  /** Launches can fail in either order. The first fallback would otherwise preempt the second. */
  it("only offers the last link when both browser requests fail", async () => {
    const { result } = renderHook(() => useT());
    const first = later<void>();
    const second = later<void>();
    host.openOutside
      .mockReturnValueOnce(first.pending)
      .mockReturnValueOnce(second.pending);
    const older = openExternal(url, "Example", result.current);
    const newer = openExternal(url + "/next", "Example", result.current);
    await act(async () => {
      first.reject(new Error("blocked"));
      await older;
      second.reject(new Error("blocked"));
      await newer;
    });
    expect(browser).not.toHaveBeenCalled();
    expect(host.copyText).toHaveBeenCalledTimes(1);
    expect(host.copyText).toHaveBeenCalledWith(url + "/next");
  });

  /** A host write already in progress cannot be recalled, but its eventual result no longer describes the clipboard. */
  it.each(["success", "failure"])(
    "does not announce a stale fallback %s after a manual copy",
    async (outcome) => {
      const { result } = renderHook(() => ({
        t: useT(),
        toast: useToast().toasts[0],
      }));
      const previous = result.current.toast?.id;
      const write = later<void>();
      host.openOutside.mockRejectedValueOnce(new Error("blocked"));
      host.copyText.mockReturnValueOnce(write.pending);
      const opening = openExternal(url, "Example", result.current.t);
      await waitFor(() => expect(host.copyText).toHaveBeenCalledWith(url));
      fireEvent(document, new Event("copy", { bubbles: true }));
      await act(async () => {
        if (outcome === "success") write.resolve();
        else write.reject(new Error("denied"));
        await opening;
      });
      expect(result.current.toast?.id).toBe(previous);
    }
  );

  /** A failed launch can outlive WebKit's user activation. */
  it("keeps the fallback address over an older command and waits for the desktop write", async () => {
    const finish = pendingCommand();
    const { result } = renderHook(() => ({
      t: useT(),
      toast: useToast().toasts[0],
    }));
    const previous = result.current.toast?.id;
    host.openOutside.mockRejectedValueOnce(new Error("no browser"));
    const write = later<void>();
    host.copyText.mockReturnValueOnce(write.pending);
    const opening = openExternal(url, "Example", result.current.t);
    await waitFor(() => expect(host.copyText).toHaveBeenCalledWith(url));
    expect(result.current.toast?.id).toBe(previous);
    await act(async () => {
      write.resolve();
      await opening;
    });
    expect(result.current.toast?.description).toContain("on your clipboard");
    expect(browser).not.toHaveBeenCalled();
    await finish();
  });

  /** The service action passes its address as the site name as well as the URL. */
  it.each([true, false])(
    "keeps the result of copying a service address visible when path lookup fails (copied %s)",
    async (copied) => {
      const previous = usePrivacyStore.getState();
      usePrivacyStore.setState({ identity: "unavailable", hidePaths: true });
      const page = render(<Toaster />);
      try {
        const { result } = renderHook(useT);
        const service = "http://service.example.invalid:8080";
        host.openOutside.mockRejectedValueOnce(new Error("no browser"));
        if (!copied) host.copyText.mockRejectedValueOnce(new Error("refused"));
        await act(() => openExternal(service, service, result.current));
        expect(document.body).toHaveTextContent(service);
        expect(document.body).toHaveTextContent(
          copied ? /on your clipboard/i : /could not copy/i
        );
        expect(document.body).not.toHaveTextContent(
          copied ? /could not copy/i : /on your clipboard/i
        );
      } finally {
        page.unmount();
        usePrivacyStore.setState(previous);
      }
    }
  );

  /** Hiding local paths cannot erase the only way left to reach the site. */
  it("shows a refused external link even when path protection cannot find the home folder", async () => {
    const previous = usePrivacyStore.getState();
    usePrivacyStore.setState({ identity: "unavailable", hidePaths: true });
    const page = render(<Toaster />);
    try {
      const { result } = renderHook(useT);
      host.openOutside.mockRejectedValueOnce(new Error("no browser"));
      host.copyText.mockRejectedValueOnce(new Error("refused"));
      await act(() => openExternal(url, "Example", result.current));
      expect(document.body).toHaveTextContent(url);
      expect(document.body).toHaveTextContent(/could not copy/i);
    } finally {
      page.unmount();
      usePrivacyStore.setState(previous);
    }
  });

  /** Losing both exits must still leave the address on screen and say the copy failed. */
  it("names the address without claiming a refused fallback was copied", async () => {
    const { result } = renderHook(() => ({
      t: useT(),
      toast: useToast().toasts[0],
    }));
    host.openOutside.mockRejectedValueOnce(new Error("no browser"));
    host.copyText.mockRejectedValueOnce(new Error("refused"));
    await act(() => openExternal(url, "Example", result.current.t));
    expect(result.current.toast?.description).toContain(url);
    expect(result.current.toast?.description).toMatch(/could not copy/i);
    expect(result.current.toast?.description).not.toContain(
      "on your clipboard"
    );
  });
});
