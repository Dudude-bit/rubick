import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { renderWithProviders } from "@/test/render";
import { useActivityPanelStore } from "@/stores/activityPanelStore";
import { useClusterStore } from "@/stores/clusterStore";
import { recordWriteFailure, useWriteLog } from "@/stores/writeLogStore";
import { ActivityPanel } from "./ActivityPanel";

afterEach(() => {
  useWriteLog.setState({ records: [] });
  useActivityPanelStore.setState({
    open: false,
    tab: "ports",
    unseen: new Map(),
  });
});

describe("the Activity trigger", () => {
  /** The second context can fail before the first file recheck completes. Both still have an unread answer. */
  it("opens each connection on its own new write after a delayed recheck", async () => {
    useClusterStore.setState({
      currentContext: "gke",
      checkingEntries: ["gke"],
    });
    recordWriteFailure("Scale shop/api", new Error("first write"));
    useClusterStore.setState({ currentContext: "dev" });
    recordWriteFailure("Edit worker", new Error("second write"));
    await act(async () => useClusterStore.setState({ checkingEntries: [] }));
    await renderWithProviders(<ActivityPanel />);
    const open = async () =>
      userEvent.click(screen.getByRole("button", { name: /activity/i }));
    await open();
    expect(await screen.findByText("Edit worker")).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    act(() => {
      useActivityPanelStore.setState({ tab: "ports" });
      useClusterStore.setState({ currentContext: "gke" });
    });
    await open();
    expect(
      await screen.findByRole("tab", { name: /Writes/, selected: true })
    ).toBeVisible();
    expect(screen.getByText("Scale shop/api")).toBeVisible();
    expect(screen.queryByText("Edit worker")).toBeNull();
  });
  /** A refusal on another cluster is not an invitation to open an empty Writes tab. */
  it("opens the current cluster's panel without another cluster's unseen marker", async () => {
    useClusterStore.setState({ currentContext: "dev" });
    recordWriteFailure("Restart pod x?", new Error("boom"));
    useClusterStore.setState({ currentContext: "prod" });
    await renderWithProviders(<ActivityPanel />);
    await userEvent.click(screen.getByRole("button", { name: /activity/i }));
    expect(
      await screen.findByRole("tab", { name: /Port/, selected: true })
    ).toBeInTheDocument();
  });

  /**
   * The panel opened on Ports right after a failed write, one tab away from
   * the entry the reader came for. Fails if the trigger opens on any tab but
   * the one with the newest unseen entry.
   */
  it("opens on Writes right after a write failed", async () => {
    useClusterStore.setState({ currentContext: "gke" });
    recordWriteFailure("Restart pod x?", new Error("boom"));
    await renderWithProviders(<ActivityPanel />);
    await userEvent.click(screen.getByRole("button", { name: /activity/i }));
    expect(
      await screen.findByRole("tab", { name: /Writes/, selected: true })
    ).toBeInTheDocument();
    expect(screen.getByText("Restart pod x")).toBeInTheDocument();
  });
});
