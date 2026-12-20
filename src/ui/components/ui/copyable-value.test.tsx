import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CopyButton, CopyableValue } from "./copyable-value";
import { TooltipProvider } from "./tooltip";

/**
 * `userEvent.setup()` installs its own clipboard stub, so ours has to go in
 * afterwards or it is silently replaced and every assertion watches a mock
 * nothing calls.
 */
function stubClipboard(writeText = vi.fn(async () => {})) {
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });
  return writeText;
}

describe("CopyableValue", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  /**
   * A 13-character ClusterIP overflowed its cell and the cell's ellipsis drew
   * after the hidden copy mark as a stray "..". Capped at the cell's width,
   * the box under `-mx-1` then cut the trace's URL short of its last three
   * letters. Fails if the margin box may grow past the cell, or stops fitting it.
   */
  it("ends its margin box at the cell's edge", () => {
    render(
      <>
        <CopyableValue value="10.111.217.67" />
        <CopyableValue value="10.111.217.68" quietMark />
      </>
    );
    const [marked, quiet] = screen.getAllByRole("button");
    expect(marked).toHaveClass("-mx-1", "max-w-[calc(100%+0.5rem)]", "min-w-0");
    expect(quiet).toHaveClass("max-w-full", "min-w-0");
    expect(quiet).not.toHaveClass("-mx-1");
  });

  /**
   * "10.111.219.1..." read as a different address than 10.111.219.134. Fails
   * if an IPv4 may end in an ellipsis again, or if a hostname, which no
   * column can promise to fit, stops ending in one.
   */
  it("never cuts an IPv4 address and still cuts a hostname", () => {
    render(
      <>
        <CopyableValue value="10.111.219.134" />
        <CopyableValue value="a1b2c3d4.elb.eu-west-1.amazonaws.com" />
      </>
    );
    expect(screen.getByText("10.111.219.134")).not.toHaveClass("truncate");
    expect(screen.getByText("10.111.219.134")).toHaveClass("whitespace-nowrap");
    expect(
      screen.getByText("a1b2c3d4.elb.eu-west-1.amazonaws.com")
    ).toHaveClass("truncate");
  });

  it("copies the value on a click", async () => {
    const user = userEvent.setup();
    const writeText = stubClipboard();
    render(<CopyableValue value="10.42.0.6" />);
    await user.click(screen.getByRole("button"));
    expect(writeText).toHaveBeenCalledWith("10.42.0.6");
  });

  /**
   * A confirmation gone before it can be read says nothing, and one that
   * never leaves stands in for the mark the next copy needs. Fails if it
   * expires inside a second or is still there two and a half seconds on.
   *
   * `fireEvent` and no `findBy`: userEvent and `waitFor` both settle on a
   * zero-delay timer, which a fake clock never fires on its own.
   */
  it("confirms in place long enough to read, then goes back to resting", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    stubClipboard();
    const { container } = render(<CopyableValue value="10.42.0.6" />);
    await act(async () => {
      fireEvent.click(container.firstElementChild as HTMLElement);
    });
    expect(screen.getByTestId("copyable-confirmed")).toBeInTheDocument();

    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(screen.getByTestId("copyable-confirmed")).toBeInTheDocument();

    await act(() => vi.advanceTimersByTimeAsync(1_500));
    expect(screen.getByTestId("copyable-mark")).toBeInTheDocument();
  });

  // A row that navigates must not navigate because someone copied an address.
  it("does not let the click reach the row underneath", async () => {
    const rowClick = vi.fn();
    const user = userEvent.setup();
    stubClipboard();
    render(
      <div onClick={rowClick}>
        <CopyableValue value="10.42.0.6" />
      </div>
    );
    await user.click(screen.getByRole("button"));
    expect(rowClick).not.toHaveBeenCalled();
  });

  // Claiming a success that did not happen is worse than staying quiet.
  it("does not claim to have copied when the clipboard refuses", async () => {
    const user = userEvent.setup();
    stubClipboard(vi.fn(async () => Promise.reject(new Error("denied"))));
    render(<CopyableValue value="10.42.0.6" />);
    await user.click(screen.getByRole("button"));
    expect(screen.queryByTestId("copyable-confirmed")).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent("Could not copy");
    expect(screen.getByRole("button")).toHaveAttribute(
      "title",
      "Could not copy"
    );
  });

  it("is reachable and named without a mouse", async () => {
    const user = userEvent.setup();
    const writeText = stubClipboard();
    render(<CopyableValue value="10.42.0.6" label="Pod IP 10.42.0.6" />);
    await user.tab();
    expect(screen.getByRole("button")).toHaveFocus();
    expect(screen.getByRole("button")).toHaveAccessibleName(
      "Copy Pod IP 10.42.0.6"
    );
    await user.keyboard("{Enter}");
    expect(writeText).toHaveBeenCalledWith("10.42.0.6");
  });

  it("shows the value itself, not a placeholder", () => {
    render(<CopyableValue value="10.43.107.238" />);
    expect(screen.getByText("10.43.107.238")).toBeInTheDocument();
  });
});

describe("CopyButton", () => {
  /** A checkmark from a previous write cannot stand for a second pending or refused one. */
  it.each(["mark", "value"])(
    "clears confirmation before retrying a %s and announces failure",
    async (kind) => {
      const user = userEvent.setup();
      const write = stubClipboard();
      render(
        <TooltipProvider>
          {kind === "mark" ? (
            <CopyButton value="api" label="Copy api" />
          ) : (
            <CopyableValue value="api" quietMark />
          )}
        </TooltipProvider>
      );
      const button = screen.getByRole("button");
      await user.click(button);
      expect(screen.getByRole("status")).toHaveTextContent("Copied");
      let refuse!: (error: Error) => void;
      write.mockReturnValueOnce(
        new Promise<void>((_resolve, reject) => {
          refuse = reject;
        })
      );
      fireEvent.click(button);
      expect(screen.getByRole("status")).not.toHaveTextContent("Copied");
      await act(async () => refuse(new Error("refused")));
      expect(screen.getByRole("status")).toHaveTextContent("Could not copy");
      expect(button.querySelector("svg")).toHaveClass("text-err");
    }
  );
  /** The mark beside a name that is itself a link: it copies, and neither the row nor a double click sees it. */
  it("copies the name and keeps the row and a double click out of it", async () => {
    const rowClick = vi.fn();
    const rowDouble = vi.fn();
    const user = userEvent.setup();
    const writeText = vi.fn(async () => {});
    stubClipboard(writeText);
    render(
      <TooltipProvider>
        <div onClick={rowClick} onDoubleClick={rowDouble}>
          <CopyButton value="web-7f4" label="Copy name: web-7f4" />
        </div>
      </TooltipProvider>
    );
    await user.dblClick(
      screen.getByRole("button", { name: "Copy name: web-7f4" })
    );
    expect(writeText).toHaveBeenCalledWith("web-7f4");
    expect(rowClick).not.toHaveBeenCalled();
    expect(rowDouble).not.toHaveBeenCalled();
  });

  /**
   * Dana right-clicked a Deployment row and a black "Copy name: checkout"
   * stayed drawn over the menu's Open: a native `title`, which the webview
   * draws and no menu can close. Fails if the mark goes back to a native
   * title, or if its tooltip outlives a press on the row.
   */
  it("says what it copies in the app's tooltip, which a press closes", async () => {
    render(
      <TooltipProvider>
        <CopyButton value="checkout" label="Copy name: checkout" />
      </TooltipProvider>
    );
    const button = screen.getByRole("button", { name: "Copy name: checkout" });
    expect(button).not.toHaveAttribute("title");
    act(() => button.focus());
    expect(await screen.findByRole("tooltip")).toHaveTextContent(
      "Copy name: checkout"
    );
    fireEvent.pointerDown(button, { button: 2 });
    await waitFor(() => expect(screen.queryByRole("tooltip")).toBeNull());
  });
});
