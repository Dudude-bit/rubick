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
import { Trash2 } from "lucide-react";

import type { ColumnDef } from "@/components/ui/table-features";
import { useClusterIdentityStore } from "@/stores/clusterIdentityStore";
import { useClusterStore } from "@/stores/clusterStore";
import { renderWithRouter } from "@/test/render";
import { ResourceList } from "./ResourceList";

const api = vi.hoisted(() => ({
  getDeployment: vi.fn(),
  getPod: vi.fn(),
  getResourceConnections: vi.fn(),
  deletePod: vi.fn(),
  restartPod: vi.fn(),
  restartDeployment: vi.fn(),
  deleteDeployment: vi.fn(),
  scaleDeployment: vi.fn(),
}));
vi.mock("@/lib/commands", async (original) => ({
  commands: {
    ...(await original<typeof import("@/lib/commands")>()).commands,
    ...api,
    detectGatewayApi: async () => ({ installed: false, kinds: [] }),
    getAppInfo: async () => ({}),
    getClusterInfo: async () => ({}),
    cliKubeconfig: async () => ({ files: "config.yaml" }),
    objectLineage: async () => ({
      uid: null,
      ancestors: [],
      others: [],
      stop: null,
    }),
    forgetDiscovery: async () => undefined,
  },
}));
const provider = vi.hoisted(() => vi.fn());
const other = vi.hoisted(() => vi.fn());
vi.mock("@/integrations", async (original) => ({
  ...(await original<typeof import("@/integrations")>()),
  useCapabilityProviders: (key: string) => ({
    scan: { error: null, isPending: false },
    unknown: false,
    providers:
      key === "delivery.source"
        ? [
            { id: "control", capability: provider },
            { id: "other", capability: other },
          ]
        : [],
  }),
}));
vi.mock("@/components/share/ShareAction", async (original) =>
  (await import("@/test/shared-scope")).withSharedScope(original as never)
);

const original = { name: "web", namespace: "shop", uid: "old" };
const current = { ...original, uid: "new" };
const detail = {
  ...original,
  replicas: { desired: 2, ready: 2, available: 2 },
  labels: { owner: "shop" },
  ownerReferences: [
    { controller: true, kind: "Parent", name: "root", apiVersion: "apps/v1" },
  ],
};
const revert = {
  state: "delivered",
  source: {
    vendor: "Controller",
    vendorId: "control",
    owner: { name: "root", to: null },
    drift: "reverted",
  },
};
type Item = typeof original;
const columns: ColumnDef<Item>[] = [{ accessorKey: "name", header: "Name" }];
const fallback = vi.fn(async () => {});
const list = (kind: "Pod" | "Deployment" | null, rows: Item[]) => (
  <ResourceList<Item>
    kind={kind}
    title="Objects"
    emptyStateLabel="Objects"
    data={rows}
    columns={columns}
    quickActions={(askDelete) => [
      {
        label: "Delete",
        icon: Trash2,
        variant: "destructive",
        onClick: askDelete,
      },
    ]}
    deleteConfig={{
      mutationFn: fallback,
      invalidateQueryKeys: [],
      resourceType: "Object",
    }}
  />
);
const route = { at: "/c/prod/deployments", route: "/c/$cluster/$" };
const openMenu = () =>
  fireEvent.contextMenu(screen.getByText("web"), { clientX: 30, clientY: 40 });
const ask = async (action: string) => {
  openMenu();
  fireEvent.click(await screen.findByRole("menuitem", { name: action }));
  return screen.findByRole(action === "Delete" ? "alertdialog" : "dialog");
};

beforeEach(() => {
  useClusterStore.setState({
    isConnected: true,
    currentContext: "prod",
    namespaceScope: [],
  });
  for (const command of Object.values(api)) command.mockReset();
  fallback.mockClear();
  api.getDeployment.mockResolvedValue(detail);
  api.getPod.mockReturnValue(new Promise(() => {}));
  api.getResourceConnections.mockResolvedValue({
    edges: [],
    notLookedAt: [],
    stops: [],
    published: [],
  });
  provider.mockReset().mockResolvedValue([null]);
  other.mockReset().mockResolvedValue([null]);
});
afterEach(() => useClusterIdentityStore.setState({ marks: {} }));

describe("the object a row's confirmation was opened for", () => {
  /** A delayed detail must not turn a confirmed row delete or restart into a write by name alone. */
  it.each(["Delete", "Restart"])(
    "sends the selected Pod UID on %s while its detail is still in flight",
    async (action) => {
      await renderWithRouter(list("Pod", [original]), route);
      openMenu();
      fireEvent.click(await screen.findByRole("menuitem", { name: action }));
      const dialog = await screen.findByRole("alertdialog");
      fireEvent.change(within(dialog).getByRole("textbox"), {
        target: { value: "web" },
      });
      fireEvent.click(within(dialog).getByRole("button", { name: action }));
      await waitFor(() =>
        action === "Delete"
          ? expect(api.deletePod).toHaveBeenCalledWith(
              "web",
              "shop",
              false,
              "old"
            )
          : expect(api.restartPod).toHaveBeenCalledWith("web", "shop", "old")
      );
    }
  );

  /** A row without a verifiable UID cannot authorise a write against whatever has that name now. */
  it("refuses to delete by name alone when neither read supplies a UID", async () => {
    await renderWithRouter(list("Pod", [{ ...original, uid: "" }]), route);
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.change(within(dialog).getByRole("textbox"), {
      target: { value: "web" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
    await act(async () => {});
    expect(api.deletePod).not.toHaveBeenCalled();
    expect(await within(dialog).findByText(/UID/)).toBeVisible();
  });

  /** A second Pod with the same name is not the one for which the name was typed. */
  it.each(["Delete", "Restart"])(
    "drops an open Pod %s when the watch replaces its UID",
    async (action) => {
      const { rerender } = await renderWithRouter(
        list("Pod", [original]),
        route
      );
      openMenu();
      fireEvent.click(await screen.findByRole("menuitem", { name: action }));
      const dialog = await screen.findByRole("alertdialog");
      fireEvent.change(within(dialog).getByRole("textbox"), {
        target: { value: "web" },
      });
      const confirm = within(dialog).getByRole("button", { name: action });
      expect(confirm).toBeEnabled();
      await rerender(list("Pod", [current]));
      fireEvent.click(confirm);
      await act(async () => {});
      expect(api.deletePod).not.toHaveBeenCalled();
      expect(api.restartPod).not.toHaveBeenCalled();
      expect(screen.queryByRole("alertdialog")).toBeNull();
    }
  );

  /** The fallback confirmation outlives its row even on kinds with no built-in menu actions. */
  it("cancels the fallback delete after the critical cluster name is already typed", async () => {
    useClusterIdentityStore.getState().setCritical("prod", true);
    const { rerender } = await renderWithRouter(list(null, [original]), route);
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.change(within(dialog).getByPlaceholderText("prod"), {
      target: { value: "prod" },
    });
    const confirm = within(dialog).getByRole("button", { name: "Delete" });
    expect(confirm).toBeEnabled();
    await rerender(list(null, [current]));
    fireEvent.click(confirm);
    await act(async () => {});
    expect(fallback).not.toHaveBeenCalled();
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  /** Typing the right cluster cannot authorise rolling a new Deployment of the same name. */
  it("keeps a live Deployment confirmation only while its UID still matches", async () => {
    useClusterIdentityStore.getState().setCritical("prod", true);
    const { rerender } = await renderWithRouter(
      list("Deployment", [original]),
      route
    );
    const dialog = await ask("Restart");
    fireEvent.change(within(dialog).getByPlaceholderText("prod"), {
      target: { value: "prod" },
    });
    await rerender(list("Deployment", [{ ...original }]));
    const confirm = within(dialog).getByRole("button", { name: "Restart" });
    expect(confirm).toBeEnabled();
    await rerender(list("Deployment", [current]));
    fireEvent.click(confirm);
    await act(async () => {});
    expect(api.restartDeployment).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  /** A successful read of a replacement may follow an equally fresh cached read of its predecessor. */
  it("rechecks an old cached object and opens a fresh, empty Delete for its replacement", async () => {
    const { rerender } = await renderWithRouter(
      list("Deployment", [original]),
      route
    );
    const previous = await ask("Delete");
    await waitFor(() => expect(provider).toHaveBeenCalledTimes(1));
    fireEvent.change(within(previous).getByRole("textbox"), {
      target: { value: "web" },
    });
    api.getDeployment.mockResolvedValue({ ...detail, ...current });
    await rerender(list("Deployment", [current]));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    const next = await screen.findByRole("alertdialog");
    expect(api.getDeployment).toHaveBeenCalledTimes(2);
    expect(within(next).getByRole("textbox")).toHaveValue("");
    expect(within(next).getByRole("button", { name: "Delete" })).toBeDisabled();
  });

  /** A fresh 404 invalidates the watch's old row, even before any replacement arrives. */
  it("closes an open Delete when the object read says it is gone", async () => {
    let reject!: (reason: unknown) => void;
    api.getDeployment.mockReturnValue(
      new Promise((_, fail) => {
        reject = fail;
      })
    );
    await renderWithRouter(list("Deployment", [original]), route);
    await ask("Delete");
    await act(async () =>
      reject(Object.assign(new Error("gone"), { code: "NOT_FOUND" }))
    );
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(api.deleteDeployment).not.toHaveBeenCalled();
  });

  /** A late response can describe a different address even when its UID was copied from a stale cache entry. */
  it.each([{ name: "other" }, { namespace: "elsewhere" }])(
    "rejects an unrelated detail with the same UID at %j",
    async (changed) => {
      let finish!: (result: unknown) => void;
      api.getDeployment.mockReturnValue(
        new Promise((resolve) => {
          finish = resolve;
        })
      );
      await renderWithRouter(list("Deployment", [original]), route);
      await ask("Delete");
      await act(async () => finish({ ...detail, ...changed }));
      await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
      expect(api.deleteDeployment).not.toHaveBeenCalled();
    }
  );

  /** A detail response may learn of the replacement before the watch. */
  it("rejects a new UID returned while the old row's Delete is open", async () => {
    let finish!: (result: unknown) => void;
    api.getDeployment.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      })
    );
    await renderWithRouter(list("Deployment", [original]), route);
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await screen.findByRole("alertdialog");
    await act(async () => finish({ ...detail, ...current }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(api.deleteDeployment).not.toHaveBeenCalled();
  });
});

describe("delivery checks inside row actions", () => {
  /** The controller's failed re-read must not let a reverting write look permanent. */
  it.each(["Delete", "Scale", "Restart"])(
    "reports an unknown owner in %s and lets the reader retry",
    async (action) => {
      provider
        .mockResolvedValueOnce([revert])
        .mockRejectedValueOnce(new Error("inventory offline"))
        .mockResolvedValue([revert]);
      const { client } = await renderWithRouter(
        list("Deployment", [original]),
        route
      );
      const dialog = await ask(action);
      expect(
        await within(dialog).findByText(/Controller will undo this/)
      ).toBeVisible();
      expect(provider.mock.calls[0][0][0]).toMatchObject({
        kind: "Parent",
        name: "root",
      });
      await act(async () => {
        await client.invalidateQueries({ queryKey: ["delivery"] });
      });
      expect(
        await within(dialog).findByText(/inventory offline/)
      ).toBeVisible();
      expect(
        within(dialog).queryByText(/Controller will undo this/)
      ).toBeNull();
      fireEvent.click(
        within(dialog).getByRole("button", { name: "Try the read again" })
      );
      await act(async () => {});
      expect(api.restartDeployment).not.toHaveBeenCalled();
      expect(
        await within(dialog).findByText(/Controller will undo this/)
      ).toBeVisible();
      expect(provider).toHaveBeenCalledTimes(3);
      expect(api.scaleDeployment).not.toHaveBeenCalled();
      expect(api.deleteDeployment).not.toHaveBeenCalled();
    }
  );

  /** The controller that answered is still known when its neighbour is unread. */
  it("keeps a confirmed revert and only retries the missing controller", async () => {
    provider.mockResolvedValue([revert]);
    other.mockRejectedValueOnce(new Error("second owner offline"));
    await renderWithRouter(list("Deployment", [original]), route);
    const dialog = await ask("Scale");
    expect(
      await within(dialog).findByText(/Controller will undo this/)
    ).toBeVisible();
    expect(
      await within(dialog).findByText(/second owner offline/)
    ).toBeVisible();
    expect(
      within(dialog).getByText(/Could not check the other delivery controllers/)
    ).toBeVisible();
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Try the read again" })
    );
    await waitFor(() =>
      expect(within(dialog).queryByText(/second owner offline/)).toBeNull()
    );
    expect(within(dialog).getByText(/Controller will undo this/)).toBeVisible();
    expect(provider).toHaveBeenCalledTimes(1);
    expect(other).toHaveBeenCalledTimes(2);
    expect(api.scaleDeployment).not.toHaveBeenCalled();
  });

  /** A refused object read supplies no labels on which to base a delivery verdict. */
  it("retries the object itself if its delivery metadata could not be read", async () => {
    api.getDeployment.mockRejectedValueOnce(new Error("object not readable"));
    provider.mockResolvedValue([revert]);
    await renderWithRouter(list("Deployment", [original]), route);
    const dialog = await ask("Restart");
    expect(
      await within(dialog).findByText(/object not readable/)
    ).toBeVisible();
    expect(provider).not.toHaveBeenCalled();
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Try the read again" })
    );
    expect(
      await within(dialog).findByText(/Controller will undo this/)
    ).toBeVisible();
    expect(api.getDeployment).toHaveBeenCalledTimes(2);
    expect(api.restartDeployment).not.toHaveBeenCalled();
  });

  /** A first read still in flight has never established that the edit will stick. */
  it("says delivery is being checked before the first owner reply", async () => {
    provider.mockReturnValue(new Promise(() => {}));
    await renderWithRouter(list("Deployment", [original]), route);
    const dialog = await ask("Restart");
    expect(
      await within(dialog).findByText(/Checking whether a delivery controller/)
    ).toBeVisible();
    expect(api.restartDeployment).not.toHaveBeenCalled();
  });
});
