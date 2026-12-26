import { beforeEach, describe, expect, it } from "vite-plus/test";

import { wrapCommand } from "@/lib/commands";
import { namesRebound } from "@/lib/kept-by-name";
import { useClusterStore } from "./clusterStore";
import { useActivityPanelStore } from "./activityPanelStore";
import { recordWriteFailure, useWriteLog } from "./writeLogStore";

beforeEach(() => {
  useClusterStore.setState({ currentContext: "dev" });
  useWriteLog.setState({ records: [] });
  useActivityPanelStore.setState({
    open: false,
    tab: "ports",
    unseen: new Map(),
  });
});

describe("a failed write in the Activity log", () => {
  /** The log outlives a toast and must not keep credentials stripped from it. */
  it("keeps a rejected URL without its signature", () => {
    recordWriteFailure(
      "Apply",
      new Error("https://example.org/app?sig=fixture-only")
    );
    expect(useWriteLog.getState().records[0].said).toBe(
      "https://example.org/app?sig=…"
    );
  });

  /** A pending write belongs to the cluster it was sent to, even after switching tabs. */
  it("keeps a late rejection with the original cluster", async () => {
    const send = wrapCommand(async () => {
      throw new Error("refused by dev");
    }, "deletePod");
    const result = send().catch((cause) => new Error("wrapped", { cause }));
    useClusterStore.setState({ currentContext: "prod" });
    recordWriteFailure("Delete pod x?", await result);
    expect(useWriteLog.getState().records.map((row) => row.context)).toEqual([
      "dev",
    ]);
    expect(useActivityPanelStore.getState().unseen.size).toBe(0);
  });

  /** After a kubeconfig switch neither a kept entry nor an in-flight write describes the new default. */
  it("forgets previous writes and their late answers on a name change", async () => {
    recordWriteFailure("Scale?", new Error("refused"));
    const send = wrapCommand(async () => {
      throw new Error("late refusal");
    }, "deletePod");
    const result = send().catch((error: unknown) => error);
    namesRebound();
    expect(useWriteLog.getState().records).toHaveLength(0);
    recordWriteFailure("Delete pod x?", await result);
    expect(useWriteLog.getState().records).toHaveLength(0);
    expect(useActivityPanelStore.getState().unseen.size).toBe(0);
  });

  /**
   * The entry kept the dialog's "?" ("Restart pod x?") although nothing is
   * being asked any more. Fails if the question mark stays in the title.
   */
  it("is recorded as the action, not the question", () => {
    recordWriteFailure("Restart pod x?", new Error("boom"));
    expect(useWriteLog.getState().records[0].title).toBe("Restart pod x");
  });

  /**
   * The panel opened on Ports right after a failed write. Fails if the write
   * does not mark Writes as the tab with something new, or if opening it there
   * does not clear the mark.
   */
  it("marks Writes unseen until the panel opens on it", () => {
    recordWriteFailure("Delete pod x?", new Error("boom"));
    expect(useActivityPanelStore.getState().unseen.get("dev")).toBe("writes");
    useActivityPanelStore.getState().openOn("writes");
    expect(useActivityPanelStore.getState().unseen.size).toBe(0);
  });

  /** Fails if a write failing under an open Writes tab leaves it flagged as unseen. */
  it("is not unseen where the reader is already looking", () => {
    useActivityPanelStore.getState().openOn("writes");
    recordWriteFailure("Delete pod x?", new Error("boom"));
    expect(useActivityPanelStore.getState().unseen.size).toBe(0);
  });
});
