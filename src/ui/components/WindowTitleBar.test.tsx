import { readFileSync } from "node:fs";
import { act, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vite-plus/test";

import { setHostOs } from "@/lib/platform";
import { useWindowActivity } from "@/lib/window-activity";
import { WindowTitleBar } from "./WindowTitleBar";

afterEach(() => {
  setHostOs("linux");
  useWindowActivity.setState({ focused: true });
});

it.each(["linux", "windows"])("leaves the system title alone on %s", (os) => {
  setHostOs(os);
  const { container } = render(<WindowTitleBar />);
  expect(container).toBeEmptyDOMElement();
});

it("keeps the Mac buttons native and the whole title draggable", () => {
  setHostOs("macos");
  const config = JSON.parse(readFileSync("src/tauri/tauri.conf.json", "utf8"));
  const { container } = render(<WindowTitleBar />);
  expect(config.app.windows[0]).toMatchObject({
    decorations: true,
    titleBarStyle: "Overlay",
    hiddenTitle: true,
  });
  const bar = container.querySelector('[data-tauri-drag-region="deep"]');
  expect(bar).toContainElement(screen.getByText(config.productName));
  expect(container.querySelector("button")).toBeNull();
  expect(bar?.querySelector("img")).toHaveAttribute("draggable", "false");
  const capability = JSON.parse(
    readFileSync("src/tauri/capabilities/macos-titlebar.json", "utf8")
  );
  expect(capability).toMatchObject({
    platforms: ["macOS"],
    windows: ["main"],
    permissions: ["core:window:allow-start-dragging"],
  });
});

it("keeps the title in place when the window loses focus", () => {
  setHostOs("macos");
  render(<WindowTitleBar />);
  const title = screen.getByText("Rubick");
  expect(title).toHaveAttribute("data-focused", "true");
  act(() => useWindowActivity.setState({ focused: false }));
  expect(title).toHaveAttribute("data-focused", "false");
  act(() => useWindowActivity.setState({ focused: true }));
  expect(title).toHaveAttribute("data-focused", "true");
});
