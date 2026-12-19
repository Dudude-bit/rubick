import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { useToast } from "@/components/ui/use-toast";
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
