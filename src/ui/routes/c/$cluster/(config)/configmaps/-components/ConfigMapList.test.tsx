import { describe, it, expect, vi, beforeEach } from "vite-plus/test";
import { screen, waitFor, within } from "@testing-library/react";
import type { ConfigMapInfo } from "@/generated/types";

// ----- Mocks -----

// Zustand selector-aware mock — components use both
// `useClusterStore()` (whole state) and `useClusterStore((s) => s.x)` (selector).
// Apply the selector function ourselves so both forms work.
const store = vi.hoisted(() => ({
  state: {
    currentNamespace: "default",
    namespaceScope: ["default"],
    isConnected: true,
    contexts: [],
  },
}));

vi.mock("@/stores/clusterStore", () => ({
  useClusterStore: vi.fn(<T,>(selector?: (s: typeof store.state) => T) =>
    typeof selector === "function" ? selector(store.state) : store.state
  ),
}));

vi.mock("@/lib/commands", () => ({
  commands: {
    listConfigmapsIn: vi.fn(async () => ({
      rows: [] as ConfigMapInfo[],
      unread: [],
    })),
    deleteConfigmap: vi.fn(async () => undefined),
    subscribeConfigmapWatch: vi.fn(async () => "rw-1"),
    resourceWatchSubscribed: vi.fn(async () => undefined),
    unsubscribeResourceWatch: vi.fn(async () => undefined),
  },
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => {}),
}));

import { commands } from "@/lib/commands";
import { renderWithRouter } from "@/test/render";
import { ConfigMapList } from "./ConfigMapList";

// ----- Fixtures -----

function buildConfigMap(overrides: Partial<ConfigMapInfo> = {}): ConfigMapInfo {
  return {
    name: "my-config",
    namespace: "default",
    uid: "uid-1",
    dataKeys: ["KEY_A", "KEY_B"],
    labels: {},
    annotations: {},
    createdAt: "2026-04-25T00:00:00Z",
    ...overrides,
  };
}

function renderList() {
  return renderWithRouter(<ConfigMapList />, {
    at: "/c/prod/configmaps",
    route: "/c/$cluster/configmaps",
  });
}

// ----- Tests -----

describe("ConfigMapList", () => {
  beforeEach(() => {
    store.state.namespaceScope = ["default"];
    vi.mocked(commands.listConfigmapsIn).mockResolvedValue({
      rows: [],
      unread: [],
    });
  });

  it("renders the title", async () => {
    await renderList();
    expect(await screen.findByText("ConfigMaps")).toBeInTheDocument();
  });

  it("asks for the window's selection from the cluster store", async () => {
    await renderList();
    await waitFor(() => {
      expect(commands.listConfigmapsIn).toHaveBeenCalled();
    });
    expect(vi.mocked(commands.listConfigmapsIn).mock.calls[0]?.[0]).toEqual([
      "default",
    ]);
  });

  /**
   * Several namespaces used to be polled, never watched: a watch was one
   * namespace or the whole cluster, and the whole cluster is refused to a
   * namespace-scoped token. One stream over the selection replaces the poll.
   */
  it("watches the whole selection when several namespaces are selected", async () => {
    store.state.namespaceScope = ["default", "staging"];
    await renderList();
    await waitFor(() => {
      expect(commands.subscribeConfigmapWatch).toHaveBeenCalledWith([
        "default",
        "staging",
      ]);
    });
    expect(commands.listConfigmapsIn).toHaveBeenCalledWith([
      "default",
      "staging",
    ]);
  });

  /** The list must leave the skeleton and render both names from the first read. */
  it("renders rows for each returned configmap (name visible)", async () => {
    vi.mocked(commands.listConfigmapsIn).mockResolvedValue({
      rows: [
        buildConfigMap({ name: "alpha" }),
        buildConfigMap({ name: "beta", uid: "uid-2" }),
      ],
      unread: [],
    });
    await renderList();
    expect(await screen.findByText("alpha")).toBeInTheDocument();
    expect(screen.getByText("beta")).toBeInTheDocument();
  });

  /** A row shows its first three keys and the count of those left over. */
  it("names the visible keys and counts the remaining ones in their row", async () => {
    vi.mocked(commands.listConfigmapsIn).mockResolvedValue({
      rows: [
        buildConfigMap({
          name: "alpha",
          dataKeys: ["one", "two", "three", "four", "five"],
        }),
      ],
      unread: [],
    });
    await renderList();
    const row = within(await screen.findByRole("row", { name: /alpha/ }));
    for (const key of ["one", "two", "three"]) {
      expect(row.getByText(key)).toBeVisible();
    }
    expect(row.getByText("+2 more")).toBeVisible();
  });

  it("shows an empty state when the API returns no configmaps", async () => {
    vi.mocked(commands.listConfigmapsIn).mockResolvedValue({
      rows: [],
      unread: [],
    });
    await renderList();
    // Wait for the load to complete, then confirm the table renders no rows.
    await waitFor(() => {
      expect(commands.listConfigmapsIn).toHaveBeenCalled();
    });
    expect(screen.queryByText(/^my-config$/)).not.toBeInTheDocument();
  });
});
