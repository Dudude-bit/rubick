import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vite-plus/test";

import type { CustomResourceInfo } from "@/generated/types";
import { renderWithRouter, testQueryClient } from "@/test/render";
import { useClusterStore } from "@/stores/clusterStore";
import { namesRebound } from "@/lib/kept-by-name";
import { credentialsRenewed } from "@/lib/credentials";
import { queryKeys } from "@/lib/query-keys";
import { CLUSTERS_CRD, CLUSTERS_KEY } from "./data";
import { FENCED } from "./model";
import CloudNativePgPage from "./page";

const toast = vi.fn();
vi.mock("@/components/ui/use-toast", () => ({
  toast: (...args: unknown[]) => toast(...args),
  useToast: () => ({ toast }),
}));
const list = vi.fn();
const patch = vi.fn();
const backup = vi.fn();
vi.mock("@/lib/commands", () => ({
  commands: {
    listCustomResources: () => list(),
    applyManifest: (...args: unknown[]) => backup(...args),
    patchCustomResource: (...args: unknown[]) => patch(...args),
    forgetDiscovery: async () => undefined,
  },
}));
vi.mock("./data", async (original) => ({
  ...(await original<typeof import("./data")>()),
  useOperator: () => ({}),
  useCompanions: () => ({}),
}));
vi.mock("@/components/share/ShareAction", async (original) =>
  (await import("@/test/shared-scope")).withSharedScope(original as never)
);

const cluster = (
  uid = "uid-1",
  resourceVersion = "v1",
  fenced = ["a"]
): CustomResourceInfo => ({
  name: "orders",
  namespace: "shop",
  uid,
  resourceVersion,
  apiVersion: "postgresql.cnpg.io/v1",
  kind: "Cluster",
  spec: { instances: 3 },
  status: {
    phase: "Cluster in healthy state",
    instanceNames: ["a", "b", "c"],
    readyInstances: 3,
    instancesStatus: { healthy: ["a", "b", "c"] },
  },
  labels: {},
  annotations: { [FENCED]: JSON.stringify(fenced) },
  createdAt: null,
  generation: 1,
  ownerReferences: [],
});

const queryKey = queryKeys.integrationData("test", ...CLUSTERS_KEY);
const fence = () => screen.getByRole("button", { name: "Fence c" });
const confirm = () =>
  within(screen.getByRole("alertdialog")).getByRole("button", {
    name: "Fence",
  });

/** A fresh Deployment with this name would be treated as the operator's array for thirty seconds. */
it("reads its own cloudnativepg list when the context is named deployment", async () => {
  const client = testQueryClient();
  const detail = queryKeys.detail("Deployment", "cloudnativepg", "clusters");
  const workload = { name: "clusters", namespace: "cloudnativepg" };
  client.setQueryData(detail, workload);
  useClusterStore.setState({ currentContext: "deployment" });
  await renderWithRouter(<CloudNativePgPage />, {
    at: "/c/deployment/integrations/cloudnativepg",
    route: "/c/$cluster/integrations/$vendor",
    client,
  });
  expect(await screen.findByRole("button", { name: "Fence c" })).toBeVisible();
  expect(list).toHaveBeenCalledOnce();
  expect(client.getQueryData(detail)).toBe(workload);
});

/** A successful fence may finish after another tab starts reading its own Deployments. */
it.each(["away", "replaced"])(
  "refreshes only the submitted cloudnativepg context after a late fence, %s",
  async (where) => {
    let finish!: () => void;
    patch.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finish = resolve;
      })
    );
    useClusterStore.setState({ currentContext: "deployments" });
    const client = await open();
    fireEvent.click(confirm());
    await waitFor(() => expect(patch).toHaveBeenCalledOnce());
    act(() => useClusterStore.setState({ currentContext: "dev" }));
    const own = queryKeys.integrationData("deployments", ...CLUSTERS_KEY);
    const other = queryKeys.integrationData("dev", ...CLUSTERS_KEY);
    const deployments = queryKeys.resources("Deployment", "cloudnativepg");
    client.setQueryData(deployments, []);
    await waitFor(() => expect(client.getQueryData(other)).toBeDefined());
    if (where === "replaced")
      act(() => namesRebound({ names: ["deployments"], checking: false }));
    await act(async () => finish());
    await waitFor(() => expect(toast).toHaveBeenCalledOnce());
    expect
      .soft(toast.mock.calls[0][0].title)
      .toContain(where === "away" ? "deployments · " : "Previous cluster · ");
    expect
      .soft(client.getQueryState(own)?.isInvalidated)
      .toBe(where === "away");
    expect.soft(client.getQueryState(deployments)?.isInvalidated).toBe(false);
    expect(list).toHaveBeenCalledTimes(2);
  }
);

async function open() {
  const { client } = await renderWithRouter(<CloudNativePgPage />, {
    at: "/c/test/integrations/cloudnativepg",
    route: "/c/$cluster/integrations/$vendor",
  });
  fireEvent.click(await screen.findByRole("button", { name: "Fence c" }));
  expect(confirm()).toBeEnabled();
  return client;
}

beforeEach(() => {
  useClusterStore.setState({
    currentContext: "test",
    isConnected: true,
    sessionId: "original",
    checkingEntries: [],
  });
  backup.mockReset();
  toast.mockClear();
  list.mockReset().mockResolvedValue([cluster()]);
  patch.mockReset().mockResolvedValue(undefined);
});

/** A completed Backup belongs to its sending context, even when both Clusters have the same object name. */
it.each(["away", "replaced"] as const)(
  "identifies a late Backup result and refreshes only the original session, %s",
  async (where) => {
    let finish!: () => void;
    list.mockResolvedValue([
      {
        ...cluster(),
        spec: { instances: 3, backup: { barmanObjectStore: {} } },
      },
    ]);
    backup.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = () =>
          resolve({ documents: [{ outcome: { says: "applied" } }] });
      })
    );
    const { client } = await renderWithRouter(<CloudNativePgPage />, {
      at: "/c/test/integrations/cloudnativepg",
      route: "/c/$cluster/integrations/$vendor",
    });
    fireEvent.click(await screen.findByRole("button", { name: "Backup now" }));
    fireEvent.click(
      within(screen.getByRole("alertdialog")).getByRole("button", {
        name: "Backup now",
      })
    );
    await waitFor(() => expect(backup).toHaveBeenCalledOnce());
    act(() => {
      if (where === "replaced")
        namesRebound({ names: ["test"], checking: false });
      useClusterStore.setState({
        currentContext: where === "away" ? "dev" : "test",
        sessionId: "next",
      });
    });
    const own = queryKeys.integrationData(
      "test",
      CLUSTERS_KEY[0],
      "companions"
    );
    const other = queryKeys.integrationData(
      "dev",
      CLUSTERS_KEY[0],
      "companions"
    );
    client.setQueryData(own, []);
    client.setQueryData(other, []);
    await act(async () => finish());
    await waitFor(() => expect(toast).toHaveBeenCalledOnce());
    const title = toast.mock.calls[0][0].title;
    expect
      .soft(title)
      .toContain(where === "away" ? "test · " : "Previous cluster · ");
    expect(title).toContain("orders");
    expect
      .soft(client.getQueryState(own)?.isInvalidated)
      .toBe(where === "away");
    expect(client.getQueryState(other)?.isInvalidated).toBe(false);
  }
);

/** A refused refresh must not let a fence undo another operator's change. */
it("keeps the last list for reading, discards confirmation and retries before writing the fresh set", async () => {
  const client = await open();
  const held = confirm();
  list.mockRejectedValue(new Error("cluster list refused"));
  await act(() => client.refetchQueries({ queryKey }));
  expect(await screen.findByText(/cluster list refused/)).toBeVisible();
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(fence()).toBeDisabled();
  expect(screen.getByRole("button", { name: "Restart" })).toBeDisabled();
  fireEvent.click(held);
  expect(patch).not.toHaveBeenCalled();
  list.mockResolvedValue([cluster("uid-1", "v2", ["a", "b"])]);
  fireEvent.click(screen.getByRole("button", { name: "Try the read again" }));
  await waitFor(() => expect(fence()).toBeEnabled());
  expect(screen.queryByRole("alertdialog")).toBeNull();
  fireEvent.click(fence());
  fireEvent.click(confirm());
  await waitFor(() =>
    expect(patch).toHaveBeenCalledWith(CLUSTERS_CRD, "orders", "shop", {
      metadata: {
        uid: "uid-1",
        resourceVersion: "v2",
        annotations: { [FENCED]: '["a","b","c"]' },
      },
    })
  );
});

/** The cache can have a replacement before React removes an old confirmation. */
it("cannot confirm a fence on a same-name replacement, even before the next render", async () => {
  const client = await open();
  const held = confirm();
  act(() => {
    client.setQueryData(queryKey, [cluster("uid-2", "v2")]);
    fireEvent.click(held);
  });
  expect(patch).not.toHaveBeenCalled();
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(fence()).toBeEnabled();
});

/** A reload may reveal that a requested Fence is now an Unfence. */
it("discards an action that became invalid during confirmation", async () => {
  const client = await open();
  act(() =>
    client.setQueryData(queryKey, [cluster("uid-1", "v2", ["a", "c"])])
  );
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(screen.getByRole("button", { name: "Unfence c" })).toBeEnabled();
  expect(patch).not.toHaveBeenCalled();
});

/** A server-side precondition may reject a write after a newer revision arrived. */
it("keeps the server's reason and asks the reader to check fresh data before retrying", async () => {
  patch.mockRejectedValue(
    Object.assign(new Error("object changed"), { code: "KUBE_API_ERROR" })
  );
  await open();
  fireEvent.click(confirm());
  await waitFor(() => expect(toast).toHaveBeenCalled());
  const shown = toast.mock.calls[0][0];
  expect(shown.description).toContain("object changed");
  expect([shown.title, shown.description].join(" ")).toMatch(/refresh/i);
});

/** A credential renewal can replace the client while its session ID and cached object stay the same. */
it("keeps a pending fence with the credentials that showed it", async () => {
  await open();
  const held = confirm();
  act(() => {
    credentialsRenewed();
    fireEvent.click(held);
  });
  expect(patch).not.toHaveBeenCalled();
});

/** The next cluster can serve a copy with the same UID under a different context. */
it("does not submit a confirmation from the previous context", async () => {
  await open();
  const held = confirm();
  act(() => {
    useClusterStore.setState({ currentContext: "another" });
    fireEvent.click(held);
  });
  expect(patch).not.toHaveBeenCalled();
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
});

/** A Backup is created by name. A confirmation from the old session must never reach its namesake. */
it.each(["same", "changed", "checking", "missing"] as const)(
  "binds a Backup to the session that showed the confirmation, %s",
  async (state) => {
    list.mockResolvedValue([
      {
        ...cluster(),
        spec: { instances: 3, backup: { barmanObjectStore: {} } },
      },
    ]);
    backup.mockResolvedValue({ documents: [{ outcome: { says: "applied" } }] });
    await renderWithRouter(<CloudNativePgPage />, {
      at: "/c/test/integrations/cloudnativepg",
      route: "/c/$cluster/integrations/$vendor",
    });
    fireEvent.click(await screen.findByRole("button", { name: "Backup now" }));
    const held = within(screen.getByRole("alertdialog")).getByRole("button", {
      name: "Backup now",
    });
    await act(async () => {
      if (state === "changed")
        useClusterStore.setState({ sessionId: "replacement" });
      if (state === "missing") useClusterStore.setState({ sessionId: null });
      if (state === "checking")
        useClusterStore.setState({ checkingEntries: ["test"] });
      fireEvent.click(held);
    });
    if (state === "same")
      expect(backup).toHaveBeenCalledExactlyOnceWith(
        expect.stringContaining("kind: Backup"),
        "shop",
        { via: "session", context: "test", id: "original" }
      );
    else {
      expect(backup).not.toHaveBeenCalled();
      expect(screen.queryByRole("alertdialog")).toBeNull();
    }
  }
);

/** The first failed attempt is in the cache before React can close a Backup dialog. */
it("blocks Backup from the first timeout, including the instant before a retry renders", async () => {
  const client = testQueryClient();
  client.setQueryDefaults(queryKey, { retry: 2, retryDelay: 0 });
  const resource = {
    ...cluster(),
    spec: { instances: 3, backup: { barmanObjectStore: {} } },
  };
  list.mockResolvedValue([resource]);
  backup.mockRejectedValue(new Error("unexpected write"));
  await renderWithRouter(<CloudNativePgPage />, {
    client,
    at: "/c/test/integrations/cloudnativepg",
    route: "/c/$cluster/integrations/$vendor",
  });
  const button = await screen.findByRole("button", { name: "Backup now" });
  expect(button).toBeEnabled();
  fireEvent.click(button);
  const held = within(screen.getByRole("alertdialog")).getByRole("button", {
    name: "Backup now",
  });
  let pressed = false;
  const stop = client.getQueryCache().subscribe((event) => {
    if (
      event.type === "updated" &&
      event.action.type === "failed" &&
      !pressed
    ) {
      pressed = true;
      fireEvent.click(held);
    }
  });
  let answer!: () => void;
  list
    .mockRejectedValueOnce(new Error("connection timed out"))
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answer = () => resolve([resource]);
        })
    );
  const refresh = client.refetchQueries({ queryKey });
  try {
    await waitFor(() => expect(answer).toBeDefined());
    expect(pressed).toBe(true);
    expect(backup).not.toHaveBeenCalled();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(button).toBeDisabled();
    expect(await screen.findByText(/connection timed out/)).toBeVisible();
  } finally {
    stop();
    await act(async () => {
      answer();
      await refresh;
    });
  }
  await waitFor(() => expect(button).toBeEnabled());
  expect(screen.queryByRole("alertdialog")).toBeNull();
});
