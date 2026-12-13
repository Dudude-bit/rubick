import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";

import type { TerminalSessionInfo } from "@/generated/types";
import { renderWithRouter } from "@/test/render";
import { useClusterStore } from "@/stores/clusterStore";
import { useTerminalSessionStore } from "@/stores/terminalSessionStore";
import { useKeptShellStore } from "@/stores/keptShellStore";
import { useScopeTabStore } from "@/stores/scopeTabStore";
import { useActivityPanelStore } from "@/stores/activityPanelStore";
import { useLocaleStore } from "@/stores/localeStore";
import { ActivityPanel } from "../ActivityPanel";
import { TerminalsTab } from "./TerminalsTab";

const shell = (
  pod: string,
  state: TerminalSessionInfo["state"] = "connected"
): TerminalSessionInfo => ({
  id: `term-${pod}`,
  context: "acme-staging",
  namespace: "shop",
  pod,
  container: "app",
  state,
  openedAt: "2026-10-09T09:00:00Z",
});

afterEach(() => {
  useActivityPanelStore.setState({ open: false, tab: "ports" });
  useTerminalSessionStore.setState({ sessions: null, failed: null });
  useKeptShellStore.setState({ shells: [] });
  useClusterStore.setState({ currentContext: null });
  vi.mocked(invoke).mockImplementation(async () => undefined);
});

describe("Activity's shells", () => {
  /**
   * Dana left the pages of two shells; Activity said none were open while
   * both still ran. Fails if a shell the backend holds without a pane is
   * missing here.
   */
  it("lists every shell the backend holds, with or without a page", async () => {
    useClusterStore.setState({ currentContext: "acme-staging" });
    useTerminalSessionStore.setState({
      sessions: [shell("cart-4f68h"), shell("search-ztqf7", "closing")],
    });
    await renderWithRouter(<TerminalsTab />);

    const rows = screen.getAllByRole("link", { name: /app ·/ });
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringMatching(/cart-4f68h.*shop · app · connected/),
      expect.stringMatching(/search-ztqf7.*shop · app · ending/),
    ]);
  });

  /**
   * Lena's Russian Activity said "connected" beside a shell page saying
   * "Подключено". Fails if the row prints the backend's state word instead
   * of the reader's language.
   */
  it("says a shell's state in the reader's language", async () => {
    useLocaleStore.setState({ choice: "ru" });
    try {
      useClusterStore.setState({ currentContext: "acme-staging" });
      useTerminalSessionStore.setState({
        sessions: [shell("cart-4f68h"), shell("search-ztqf7", "closing")],
      });
      await renderWithRouter(<TerminalsTab />);

      const rows = screen.getAllByRole("link", { name: /app ·/ });
      expect(rows[0]).toHaveTextContent(/shop · app · подключено/);
      expect(rows[1]).toHaveTextContent(/shop · app · завершается/);
      expect(rows[0]).not.toHaveTextContent("connected");
    } finally {
      useLocaleStore.setState({ choice: null });
    }
  });

  /**
   * A tab parked on another cluster keeps its shell, and the status bar
   * counts it. Fails if the list leaves out what the count includes.
   */
  it("lists a shell kept on another cluster, naming the cluster", async () => {
    useClusterStore.setState({ currentContext: "acme-staging" });
    useTerminalSessionStore.setState({
      sessions: [{ ...shell("api-0"), context: "acme-prod" }],
    });
    await renderWithRouter(<TerminalsTab />);

    expect(screen.getByRole("link", { name: /api-0/ })).toHaveTextContent(
      /acme-prod · shop · app · connected/
    );
    expect(screen.queryByText("No shells are open")).toBeNull();
  });

  /** Two tabs on one cluster, the parked one keeping a shell on cart-4f68h. */
  async function keptByOwner(onClose = vi.fn()) {
    useClusterStore.setState({ currentContext: "acme-staging" });
    const parked = (id: string, href: string) => ({
      id,
      context: "acme-staging",
      namespace: "",
      scope: [],
      href,
      missing: false,
    });
    useScopeTabStore.setState({
      tabs: [
        parked("here", "/c/acme-staging/events"),
        parked("owner", "/c/acme-staging/pods/shop/cart-4f68h?tab=logs"),
      ],
      activeId: "here",
      pendingHref: null,
    });
    useKeptShellStore.getState().keep({
      id: "term-cart-4f68h",
      tab: "owner",
      context: "acme-staging",
      namespace: "shop",
      pod: "cart-4f68h",
      uid: "uid-cart",
      container: "app",
    });
    useTerminalSessionStore.setState({ sessions: [shell("cart-4f68h")] });
    return renderWithRouter(<TerminalsTab onClose={onClose} />, {
      at: "/c/acme-staging/events",
    });
  }

  const backOnShellTab = () => {
    const tabs = useScopeTabStore.getState();
    expect(tabs.activeId).toBe("owner");
    expect(tabs.pendingHref).toBe(
      "/c/acme-staging/pods/shop/cart-4f68h?tab=shell"
    );
    expect(tabs.tabs.find((tab) => tab.id === "here")?.href).toBe(
      "/c/acme-staging/events"
    );
  };

  /**
   * The way back to a parked shell is its own tab, on its Shell tab; the tab
   * on screen stays where it is. Fails if the row navigates the tab on
   * screen, which would end any shell that tab keeps.
   */
  it("takes the reader back to the tab that keeps the shell, on its Shell tab", async () => {
    await keptByOwner();

    fireEvent.click(
      screen.getByRole("link", { name: /shop · app · connected/ })
    );

    backOnShellTab();
  });

  /**
   * Dana clicked the pod name in the row: a peek opened over the tab on
   * screen and Activity stayed open. Fails if the name does anything but
   * what the rest of the row does.
   */
  it("goes back to the shell from the pod name too, closing Activity and opening no peek", async () => {
    const closeActivity = vi.fn();
    const { router } = await keptByOwner(closeActivity);

    fireEvent.click(screen.getByTestId("resource-ref-name"));

    backOnShellTab();
    expect(closeActivity).toHaveBeenCalled();
    expect(router.state.location.search).not.toHaveProperty("peek");
  });

  /** A rejected end leaves the shell available in its original tab. */
  it("still returns to the shell after Activity cannot close it", async () => {
    await keptByOwner();
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === "close_terminal") throw new Error("bridge offline");
    });
    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: "End the shell in cart-4f68h" })
      );
    });
    fireEvent.click(screen.getByRole("link", { name: /app ·/ }));
    backOnShellTab();
  });

  /** A reader retry and a bridge refresh obey the same ordering as the initial read. */
  it("keeps the newer sessions event over a slow manual retry", async () => {
    useTerminalSessionStore.setState({ sessions: null, failed: "offline" });
    let finish!: () => void;
    vi.mocked(invoke).mockImplementation(async (command) =>
      command === "list_terminal_sessions"
        ? new Promise((resolve) => {
            finish = () => resolve([]);
          })
        : undefined
    );
    await renderWithRouter(<TerminalsTab />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Try the read again" })
    );
    await waitFor(() => expect(finish).toBeDefined());
    act(() => useTerminalSessionStore.getState().replace([shell("new-shell")]));
    await act(async () => finish());
    expect(screen.getByRole("link", { name: /new-shell/ })).toBeVisible();
    expect(screen.queryByText("No shells are open")).toBeNull();
  });

  /** A stale empty result is not evidence that no shells are currently open. */
  it.each([true, false])(
    "surfaces a refresh failure with a retained list (empty %s)",
    async (empty) => {
      useTerminalSessionStore.setState({
        sessions: empty ? [] : [shell("last-known")],
        failed: "bridge offline",
      });
      await renderWithRouter(<TerminalsTab />);
      expect(
        screen.getByText(/Could not refresh the open shells/)
      ).toBeVisible();
      expect(screen.getByText(/bridge offline/)).toBeVisible();
      expect(
        screen.getByRole("button", { name: "Try the read again" })
      ).toBeVisible();
      expect(screen.queryByText("No shells are open")).toBeNull();
      if (!empty)
        expect(screen.getByRole("link", { name: /last-known/ })).toBeVisible();
    }
  );

  /** A shell with no page left needs ending from here. */
  it("ends a shell from its row", async () => {
    useClusterStore.setState({ currentContext: "acme-staging" });
    useTerminalSessionStore.setState({ sessions: [shell("cart-4f68h")] });
    await renderWithRouter(<TerminalsTab />);

    fireEvent.click(
      screen.getByRole("button", { name: "End the shell in cart-4f68h" })
    );

    expect(invoke).toHaveBeenCalledWith("close_terminal", {
      sessionId: "term-cart-4f68h",
    });
  });

  /** Fails if a list not read yet, or refused, reads as "no terminals". */
  it("tells an unread list from an empty one", async () => {
    useClusterStore.setState({ currentContext: "acme-staging" });
    await renderWithRouter(<TerminalsTab />);
    expect(screen.getByText("Reading the open shells")).toBeInTheDocument();
    expect(screen.queryByText("No shells are open")).toBeNull();

    useTerminalSessionStore.setState({ failed: "the bridge is down" });
    expect(
      await screen.findByText("Could not read the open shells")
    ).toBeInTheDocument();
    expect(screen.getByText(/the bridge is down/)).toBeInTheDocument();
  });

  /**
   * A list that failed once stayed a bare sentence with no way to ask again.
   * Fails if the unread list has no retry, or the retry does not replace it.
   */
  it("reads the list again from the unread state", async () => {
    useClusterStore.setState({ currentContext: "acme-staging" });
    useTerminalSessionStore.setState({ failed: "the bridge is down" });
    vi.mocked(invoke).mockImplementation(async (command) =>
      command === "list_terminal_sessions" ? [shell("cart-4f68h")] : undefined
    );
    await renderWithRouter(<TerminalsTab />);

    fireEvent.click(
      await screen.findByRole("button", { name: "Try the read again" })
    );

    expect(
      await screen.findByRole("link", { name: /app ·/ })
    ).toBeInTheDocument();
    expect(screen.queryByText("Could not read the open shells")).toBeNull();
  });

  /**
   * The status bar read "1 shell" and opened Activity on Port forwards.
   * Fails if the trigger opens anywhere but on what its label names.
   */
  it("opens on Shells when shells are what the status bar names", async () => {
    useTerminalSessionStore.setState({ sessions: [shell("cart-4f68h")] });
    await renderWithRouter(<ActivityPanel />);

    fireEvent.click(screen.getByRole("button", { name: "Activity panel" }));

    expect(await screen.findByRole("tab", { name: /Shells/ })).toHaveAttribute(
      "aria-selected",
      "true"
    );
  });

  /**
   * The status bar counted only "connected", so a shell still hanging up
   * was not counted though it still ran. Fails if any live one is left out.
   */
  it("counts every shell the backend holds in the status bar", async () => {
    useTerminalSessionStore.setState({
      sessions: [
        shell("cart-4f68h", "connecting"),
        shell("search-ztqf7", "closing"),
      ],
    });
    await renderWithRouter(<ActivityPanel />);

    expect(
      screen.getByRole("button", { name: "Activity panel" })
    ).toHaveTextContent("2 shells");
  });
});
