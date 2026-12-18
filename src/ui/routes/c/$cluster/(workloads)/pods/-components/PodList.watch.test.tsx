import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import { invoke } from "@tauri-apps/api/core";
import type { PodRow } from "@/generated/types";
import { forgetChannels } from "@/lib/events";
import { useClusterStore } from "@/stores/clusterStore";
import { renderWithRouter } from "@/test/render";
import { PodList } from "./PodList";

const listeners = vi.hoisted(
  () => new Map<string, (event: { payload: unknown }) => void>()
);
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(
    async (name: string, handler: (event: { payload: unknown }) => void) => {
      listeners.set(name, handler);
      return () => listeners.delete(name);
    }
  ),
}));
vi.mock("@/hooks/useMetrics", () => ({
  useMetrics: () => ({ podMetrics: [], podStatus: null, podUnread: [] }),
}));
vi.mock("@/hooks/useSilentNodes", () => ({ useSilentNodes: () => new Map() }));
vi.mock("@/hooks/useAttention", () => ({ useAttention: () => null }));

const api: PodRow = {
  name: "api-0",
  namespace: "prod",
  uid: "u-1",
  status: {
    phase: "Running",
    display: "Running",
    ready: true,
    exitUnreported: false,
  },
  nodeName: "n1",
  podIp: null,
  containers: [
    {
      name: "app",
      ready: true,
      started: true,
      phase: "app",
      state: { type: "running" },
    },
  ],
  initContainers: [],
  labels: {},
  createdAt: null,
  restartCount: 0,
  lastRestartAt: null,
  cpuRequests: null,
  cpuLimits: null,
  memoryRequests: null,
  memoryLimits: null,
  start: { state: "settled" },
  workload: null,
};

const detail = (row: PodRow) => ({
  ...row,
  containers: row.containers.map((c) => ({
    ...c,
    image: "api:1",
    lastTerminated: null,
    restartCount: 0,
    ports: [],
    env: [],
    envFrom: [],
  })),
  status: { ...row.status, conditions: [] },
  annotations: {},
  ownerReferences: [
    {
      kind: "ReplicaSet",
      name: "api-rs",
      uid: "rs",
      controller: true,
      api_version: "apps/v1",
    },
  ],
});
let served = api;
let pending = false;
function emit(name: string, payload: unknown) {
  const send = listeners.get(name);
  if (!send) throw new Error("not listening to " + name);
  send({ payload });
}
beforeEach(() => {
  listeners.clear();
  forgetChannels();
  useClusterStore.setState({
    isConnected: true,
    currentContext: "prod",
    namespaceScope: ["prod"],
  });
  served = api;
  pending = false;
  vi.mocked(invoke)
    .mockClear()
    .mockImplementation(async (command: string, args) => {
      if (command === "list_pod_rows")
        return pending ? new Promise(() => {}) : "list";
      if (command === "pod_rows_subscribed") {
        emit("pod-rows-batch", { stream_id: "list", rows: [api] });
        emit("pod-rows-done", {
          stream_id: "list",
          rows: 1,
          unread: [],
          complete: true,
        });
      }
      if (command === "subscribe_pod_row_watch") return "watch";
      if (command === "get_pod") return detail(served);
      if (command === "object_lineage")
        return { uid: null, ancestors: [], others: [], stop: null };
      if (command === "get_resource_connections")
        return { edges: [], notLookedAt: [], stops: [], published: [] };
      if (command === "check_access")
        return (args as { queries: object[] }).queries.map((query) => ({
          ...query,
          allowed: true,
        }));
      if (
        command === "detect_in_cluster_extensions" ||
        command.startsWith("list_")
      )
        return [];
      if (command === "detect_gateway_api")
        return { installed: false, kinds: [] };
      if (command === "get_cluster_overview")
        return { counts: { pods: 1 }, unread: [], warningsShort: [] };
      if (command === "cli_kubeconfig") return { files: "config.yaml" };
      return null;
    });
});
afterEach(() => {
  vi.mocked(invoke).mockImplementation(async () => undefined);
});
async function draw() {
  const rendered = await renderWithRouter(<PodList />, { at: "/c/prod/pods" });
  await waitFor(() =>
    expect(invoke).toHaveBeenCalledWith("pod_rows_subscribed", {
      streamId: "list",
    })
  );
  await screen.findByRole("button", { name: "Delete" });
  await waitFor(() =>
    expect(invoke).toHaveBeenCalledWith("resource_watch_subscribed", {
      streamId: "watch",
    })
  );
  return rendered;
}
async function openDelete() {
  fireEvent.click(screen.getByRole("button", { name: "Delete" }));
  const dialog = await screen.findByRole("alertdialog");
  await within(dialog).findByText(/ReplicaSet api-rs will start a replacement/);
  fireEvent.change(within(dialog).getByRole("textbox"), {
    target: { value: api.name },
  });
  return within(dialog).getByRole("button", { name: "Delete" });
}
describe("a Pod from the list stream and watch", () => {
  /** The watch carries a summary, GET carries the full Pod, and neither UID may be replaced by the owner's UID. */
  it("discards the list's open confirmation and sends the replacement's UID only after a new click", async () => {
    await draw();
    const old = await openDelete();
    served = { ...api, uid: "u-2" };
    act(() =>
      emit("resource-event", {
        stream_id: "watch",
        changes: [
          { op: "deleted", resource: api },
          { op: "applied", resource: served },
        ],
        error: null,
      })
    );
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    fireEvent.click(old);
    expect(invoke).not.toHaveBeenCalledWith("delete_pod", expect.anything());
    fireEvent.click(await openDelete());
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("delete_pod", {
        name: api.name,
        namespace: "prod",
        force: false,
        expectedUid: "u-2",
      })
    );
  });

  /** A new namespace question closes the menu. A still-visible UID can be chosen again while the new list loads. */
  it("does not carry a menu between scopes or a placeholder confirmation between clusters", async () => {
    await draw();
    fireEvent.contextMenu(screen.getAllByRole("row")[1], {
      clientX: 30,
      clientY: 40,
    });
    await screen.findByRole("menu");
    pending = true;
    act(() => useClusterStore.setState({ namespaceScope: ["prod", "dev"] }));
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    expect(await screen.findByText(/from the previous scope/)).toBeVisible();
    const confirm = await openDelete();
    act(() => useClusterStore.setState({ currentContext: "other" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    fireEvent.click(confirm);
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(invoke).not.toHaveBeenCalledWith("delete_pod", expect.anything());
  });
});
