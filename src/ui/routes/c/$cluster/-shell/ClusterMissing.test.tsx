import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const getKubeconfigSource = vi.fn(async () => ({
  candidates: [
    { path: "/home/dev/.kube/config", exists: true, origin: "unset" },
  ],
  counts: null,
  error: "line 6: mapping values are not allowed",
}));
vi.mock("@/lib/commands", () => ({
  commands: {
    getKubeconfigPaths: vi.fn(async () => []),
    getKubeconfigSource: () => getKubeconfigSource(),
    listContexts: vi.fn(async () => []),
  },
}));

import { renderWithRouter } from "@/test/render";
import { commands } from "@/lib/commands";
import { KubeconfigUnread } from "./ClusterMissing";

beforeEach(() => getKubeconfigSource.mockClear());

describe("the page for a kubeconfig that could not be read", () => {
  /** A long filename must wrap before it pushes the pane outside the tab. */
  it("wraps an uninterrupted path and preserves the whitespace in the read error", async () => {
    const path = "/work/" + "x".repeat(200) + "/a  b\nconfig";
    await renderWithRouter(
      <KubeconfigUnread cluster="acme-prod" error={path} />
    );
    const body = screen.getByText(/\/work\/xxx/);
    expect(body.textContent).toContain(path);
    expect(body).toHaveClass("wrap-anywhere", "whitespace-pre-wrap");
  });

  /** Reload can recover access to the saved pins without enabling a blind replacement. */
  it("can pick a replacement only after Reload has read the saved paths", async () => {
    vi.mocked(commands.getKubeconfigPaths).mockRejectedValueOnce(
      new Error("pins unavailable")
    );
    await renderWithRouter(
      <KubeconfigUnread cluster="acme-prod" error="line 6: bad" />
    );
    const choose = screen.getByRole("button", {
      name: "Choose a different file…",
    });
    expect.soft(choose).toBeDisabled();
    const reload = screen.getByRole("button", { name: "Reload" });
    expect(reload).toBeEnabled();
    await userEvent.click(reload);
    await waitFor(() => expect(choose).toBeEnabled());
  });

  /**
   * The page named the error and offered nothing, so the reader had to find
   * Settings to fix a path. Fails if Reload or Choose a different file is
   * missing, or if Reload does not ask for the file again.
   */
  it("offers to reload the file and to choose another, and reload reads it again", async () => {
    await renderWithRouter(
      <KubeconfigUnread cluster="acme-prod" error="line 6: bad" />
    );
    expect(
      screen.getByRole("button", { name: "Choose a different file…" })
    ).toBeInTheDocument();

    const before = getKubeconfigSource.mock.calls.length;
    await userEvent.click(screen.getByRole("button", { name: "Reload" }));
    await vi.waitFor(() =>
      expect(getKubeconfigSource.mock.calls.length).toBeGreaterThan(before)
    );
  });
});
