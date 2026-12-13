import { describe, expect, it, vi } from "vite-plus/test";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { QueryClient } from "@tanstack/react-query";
import { renderWithRouter } from "@/test/render";
import type { NodeInfo } from "@/generated/types";
import { queryKeys } from "@/lib/query-keys";
import { ResourceType } from "@/lib/resource-registry";

const store = vi.hoisted(() => ({
  state: { isConnected: true, namespaceScope: [] as string[], contexts: [] },
}));
vi.mock("@/stores/clusterStore", () => ({
  useClusterStore: vi.fn(<T,>(selector?: (s: typeof store.state) => T) =>
    typeof selector === "function" ? selector(store.state) : store.state
  ),
}));

const node = { name: "node-a" } as NodeInfo;
vi.mock("@/lib/commands", () => ({
  commands: {
    listNodes: vi.fn(async () => [node]),
    subscribeNodeWatch: vi.fn(async () => "rw-1"),
    resourceWatchSubscribed: vi.fn(async () => undefined),
    unsubscribeResourceWatch: vi.fn(async () => undefined),
  },
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => {}),
}));
vi.mock("@/hooks/useMetrics", () => ({
  useMetrics: () => ({ nodeMetrics: [], nodeStatus: null }),
}));
const nodeActions = vi.hoisted(() => ({
  value: {
    dialogs: null,
    draining: () => false,
    pending: () => false,
  } as Record<string, unknown>,
}));
vi.mock("./useNodeActions", () => ({
  useNodeActions: () => nodeActions.value,
}));

const drawn = vi.hoisted(() => ({ nodes: [] as unknown[] }));
vi.mock("./NodeUtilisation", () => ({
  NodeUtilisation: ({ nodes }: { nodes: unknown[] }) => {
    drawn.nodes = nodes;
    return null;
  },
}));

import { NodeList } from "./NodeList";

function open(client: QueryClient, search = "") {
  return renderWithRouter(<NodeList />, {
    client,
    at: `/c/prod/nodes${search}`,
    route: "/c/$cluster/nodes",
  });
}

describe("NodeList", () => {
  /**
   * The Utilisation view reads the key the table and the node watch write,
   * and they write `{rows, unread}`. Reading that entry as an array threw
   * `nodes.map is not a function` on the first switch to the view.
   */
  it("draws the utilisation view from the rows the table's entry holds", async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: Infinity } },
    });
    client.setQueryData(queryKeys.resources(ResourceType.Node, null), {
      rows: [node],
      unread: [],
    });
    await open(client, "?view=utilisation");
    await waitFor(() => expect(drawn.nodes).toEqual([node]));
  });

  /**
   * The other direction: a list the Utilisation view fetched itself lands in
   * the table's entry, and an array there reads as "no Nodes" to the table.
   */
  it("writes the table's shape when the utilisation view reads the list itself", async () => {
    drawn.nodes = [];
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    await open(client, "?view=utilisation");
    await waitFor(() => expect(drawn.nodes).toEqual([node]));
    expect(
      client.getQueryData(queryKeys.resources(ResourceType.Node, null))
    ).toEqual({ rows: [node], unread: [] });
  });

  /**
   * Switching views moved the title and the toggle: the Utilisation view drew
   * its own heading with the toggle beside it, the table put the toggle on a
   * row of its own. Fails if either view stops using the shared header row.
   */
  it("keeps the title and the view toggle in the same header row in both views", async () => {
    for (const search of ["", "?view=utilisation"]) {
      const client = new QueryClient({
        defaultOptions: { queries: { retry: false, staleTime: Infinity } },
      });
      client.setQueryData(queryKeys.resources(ResourceType.Node, null), {
        rows: [],
        unread: [],
      });
      const view = await open(client, search);
      const heading = await screen.findByRole("heading", { name: "Nodes" });
      const row = heading.parentElement!;
      expect(
        within(row).getByRole("group", { name: "View" })
      ).toBeInTheDocument();
      expect(screen.getAllByRole("group", { name: "View" })).toHaveLength(1);
      view.unmount();
    }
  });

  /** The Utilisation tab dropped the page's description that the table view carries. Fails if either view lacks it. */
  it("carries the kind's description under the title in both views", async () => {
    for (const search of ["", "?view=utilisation"]) {
      const client = new QueryClient({
        defaultOptions: { queries: { retry: false, staleTime: Infinity } },
      });
      client.setQueryData(queryKeys.resources(ResourceType.Node, null), {
        rows: [],
        unread: [],
      });
      const view = await open(client, search);
      expect(await screen.findByText(/^A Node is /)).toBeInTheDocument();
      view.unmount();
    }
  });

  /**
   * The view lives in the address so a deep link can open it and a reload
   * keeps it. A toggle that only set state would leave the address saying
   * "table" over a screen showing utilisation.
   */
  it("writes the view it switches to into the address", async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: Infinity } },
    });
    client.setQueryData(queryKeys.resources(ResourceType.Node, null), {
      rows: [],
      unread: [],
    });
    const { router } = await open(client);

    fireEvent.click(await screen.findByRole("button", { name: "Utilisation" }));
    await waitFor(() =>
      expect(router.state.location.search).toEqual({ view: "utilisation" })
    );

    fireEvent.click(screen.getByRole("button", { name: "Table" }));
    await waitFor(() => expect(router.state.location.search).toEqual({}));
  });
});

function oneNode() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  const quantities = {
    cpu: "2",
    memory: "4Gi",
    pods: "110",
    ephemeralStorage: null,
  };
  client.setQueryData(queryKeys.resources(ResourceType.Node, null), {
    rows: [
      {
        name: "node01",
        uid: "n1",
        status: { ready: true, conditions: [], addresses: [] },
        roles: [],
        version: "v1.33.0",
        os: "linux",
        arch: "amd64",
        containerRuntime: "containerd://2.0.0",
        labels: {},
        taints: [],
        unschedulable: false,
        capacity: quantities,
        allocatable: quantities,
        providerId: null,
        createdAt: "2026-10-01T00:00:00Z",
      },
    ],
    unread: [],
  });
  return client;
}

describe("NodeList for a node this window is draining", () => {
  /**
   * A drain goes on after its dialog is closed, and the row offered "Drain"
   * as if nothing were running. Fails if the row does not say a drain is
   * running, or does not open it.
   */
  it("says a drain is running on the row, and opens it", async () => {
    const drain = vi.fn();
    nodeActions.value = {
      dialogs: null,
      drain,
      draining: (name: string) => name === "node01",
      pending: () => false,
      denied: () => undefined,
    };
    await open(oneNode());

    fireEvent.click(
      await screen.findByRole("button", { name: "Drain running" })
    );
    expect(drain).toHaveBeenCalledWith("node01");
    expect(screen.queryByRole("button", { name: "Drain" })).toBeNull();
    nodeActions.value = {
      dialogs: null,
      draining: () => false,
      pending: () => false,
    };
  });
});

describe("NodeList for a reader who may not patch nodes", () => {
  /**
   * The row's Cordon, Uncordon and Drain were live for a reader the cluster
   * refuses a patch on nodes. Fails if any of them runs.
   */
  it("greys the row's Cordon, Uncordon and Drain with the reason", async () => {
    const cordon = vi.fn();
    const uncordon = vi.fn();
    const drain = vi.fn();
    nodeActions.value = {
      dialogs: null,
      cordon,
      uncordon,
      drain,
      draining: () => false,
      pending: () => false,
      denied: (name: string) =>
        name === "node01"
          ? "Your access does not allow this: the cluster answers no to KUBECONFIG=FILES kubectl --context CONTEXT auth can-i patch nodes/node01."
          : undefined,
    };
    await open(oneNode());
    for (const name of ["Cordon", "Drain"]) {
      const button = await screen.findByRole("button", { name });
      expect(button).toHaveAttribute("aria-disabled", "true");
      fireEvent.click(button);
    }
    expect(cordon).not.toHaveBeenCalled();
    expect(uncordon).not.toHaveBeenCalled();
    expect(drain).not.toHaveBeenCalled();
    nodeActions.value = {
      dialogs: null,
      draining: () => false,
      pending: () => false,
    };
  });
});

describe("NodeList row buttons by the node's state", () => {
  /** Both Cordon and Uncordon on every row left the reader guessing which one applies; only the one that does may show. */
  it("offers Cordon on a schedulable node and no Uncordon", async () => {
    nodeActions.value = {
      dialogs: null,
      draining: () => false,
      pending: () => false,
      denied: () => undefined,
    };
    await open(oneNode());
    await screen.findByRole("button", { name: "Cordon" });
    expect(screen.queryByRole("button", { name: "Uncordon" })).toBeNull();
    nodeActions.value = {
      dialogs: null,
      draining: () => false,
      pending: () => false,
    };
  });

  /** A cordon that is still unanswered must show on the row and take no second press, or two mutations and two toasts follow. */
  it("turns the row's button into a spinner while its cordon is unanswered", async () => {
    nodeActions.value = {
      dialogs: null,
      draining: () => false,
      pending: (name: string) => name === "node01",
      denied: () => undefined,
    };
    await open(oneNode());
    const button = await screen.findByRole("button", { name: "Cordon" });
    expect(button).toBeDisabled();
    expect(button.querySelector("svg.animate-spin")).not.toBeNull();
    nodeActions.value = {
      dialogs: null,
      draining: () => false,
      pending: () => false,
    };
  });
});
