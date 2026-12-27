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
import { queryKeys } from "@/lib/query-keys";
import { CLUSTERS_CRD, CLUSTERS_KEY } from "./data";
import ScyllaPage from "./page";

const toast = vi.fn();
vi.mock("@/components/ui/use-toast", () => ({
  toast: (...args: unknown[]) => toast(...args),
  useToast: () => ({ toast }),
}));
const list = vi.fn();
const patch = vi.fn();
vi.mock("@/lib/commands", () => ({
  commands: {
    listCustomResources: () => list(),
    patchCustomResourceJson: (...args: unknown[]) => patch(...args),
    forgetDiscovery: async () => undefined,
  },
}));
vi.mock("./data", async (original) => ({
  ...(await original<typeof import("./data")>()),
  useOperator: () => ({}),
  useNodeConfigs: () => ({}),
}));
vi.mock("@/components/share/ShareAction", async (original) =>
  (await import("@/test/shared-scope")).withSharedScope(original as never)
);

const cluster = (uid = "uid-1", members = 3): CustomResourceInfo => ({
  name: "events",
  namespace: "shop",
  uid,
  apiVersion: "scylla.scylladb.com/v1",
  kind: "ScyllaCluster",
  spec: {
    version: "2025.2.1",
    datacenter: { name: "eu", racks: [{ name: "eu-1a", members }] },
  },
  status: { members, readyMembers: members },
  labels: {},
  annotations: {},
  createdAt: null,
  generation: 1,
  ownerReferences: [],
});
const queryKey = queryKeys.integrationData("test", ...CLUSTERS_KEY);
const scale = () => screen.getByRole("button", { name: /Scale eu-1a/ });
const confirm = () =>
  within(screen.getByRole("alertdialog")).getByRole("button", {
    name: "Scale",
  });
/** A fresh Deployment with this name would be treated as the operator's array for thirty seconds. */
it("reads its own scylla list when the context is named deployment", async () => {
  const client = testQueryClient();
  const detail = queryKeys.detail("Deployment", "scylla", "clusters");
  const workload = { name: "clusters", namespace: "scylla" };
  client.setQueryData(detail, workload);
  useClusterStore.setState({ currentContext: "deployment" });
  await renderWithRouter(<ScyllaPage />, {
    at: "/c/deployment/integrations/scylla",
    route: "/c/$cluster/integrations/$vendor",
    client,
  });
  expect(
    await screen.findByRole("button", { name: "Expand events" })
  ).toBeVisible();
  expect(list).toHaveBeenCalledOnce();
  expect(client.getQueryData(detail)).toBe(workload);
});

/** A successful resize may finish after another tab starts reading its own Deployments. */
it.each(["away", "replaced"])(
  "refreshes only the submitted scylla context after a late resize, %s",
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
    const deployments = queryKeys.resources("Deployment", "scylla");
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
  const { client } = await renderWithRouter(<ScyllaPage />, {
    at: "/c/test/integrations/scylla",
    route: "/c/$cluster/integrations/$vendor",
  });
  const expand = await screen.findByRole("button", { name: "Expand events" });
  if (expand.getAttribute("aria-expanded") === "false") fireEvent.click(expand);
  fireEvent.click(scale());
  expect(confirm()).toBeEnabled();
  return client;
}

beforeEach(() => {
  useClusterStore.setState({ currentContext: "test", isConnected: true });
  toast.mockClear();
  list.mockReset().mockResolvedValue([cluster()]);
  patch.mockReset().mockResolvedValue(undefined);
});

/** A scale can finish after the user focuses another tab with the same rack name. */
it("identifies a late scale result and leaves the active tab alone", async () => {
  let finish!: () => void;
  patch.mockReturnValueOnce(
    new Promise<void>((yes) => {
      finish = yes;
    })
  );
  const client = await open();
  fireEvent.click(confirm());
  await waitFor(() => expect(patch).toHaveBeenCalledOnce());
  act(() => useClusterStore.setState({ currentContext: "dev" }));
  const own = queryKeys.integrationData("test", CLUSTERS_KEY[0], "nodeconfigs");
  const other = queryKeys.integrationData(
    "dev",
    CLUSTERS_KEY[0],
    "nodeconfigs"
  );
  client.setQueryData(own, []);
  client.setQueryData(other, []);
  await act(async () => finish());
  await waitFor(() => expect(toast).toHaveBeenCalledOnce());
  expect.soft(toast.mock.calls[0][0].title).toContain("test · ");
  expect.soft(client.getQueryState(own)?.isInvalidated).toBe(true);
  expect(client.getQueryState(other)?.isInvalidated).toBe(false);
});

/** A stale rack may belong to a different ScyllaCluster and carry a different member count. */
it("keeps a failed list readable but disables new work and cancels an open resize until a retry", async () => {
  const client = await open();
  const held = confirm();
  list.mockRejectedValue(new Error("cluster list refused"));
  await act(() => client.refetchQueries({ queryKey }));
  expect(await screen.findByText(/cluster list refused/)).toBeVisible();
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(scale()).toBeDisabled();
  expect(
    screen.getByRole("button", { name: "Rolling restart" })
  ).toBeDisabled();
  fireEvent.click(held);
  expect(patch).not.toHaveBeenCalled();
  list.mockResolvedValue([cluster("uid-1", 7)]);
  fireEvent.click(screen.getByRole("button", { name: "Try the read again" }));
  await waitFor(() => expect(scale()).toBeEnabled());
  expect(screen.queryByRole("alertdialog")).toBeNull();
  fireEvent.click(scale());
  fireEvent.change(screen.getByDisplayValue("7"), { target: { value: "8" } });
  fireEvent.click(confirm());
  await waitFor(() =>
    expect(patch).toHaveBeenCalledWith(CLUSTERS_CRD, "events", "shop", [
      { op: "test", path: "/metadata/uid", value: "uid-1" },
      { op: "test", path: "/spec/datacenter/racks/0/name", value: "eu-1a" },
      { op: "test", path: "/spec/datacenter/racks/0/members", value: 7 },
      { op: "replace", path: "/spec/datacenter/racks/0/members", value: 8 },
    ])
  );
});

/** The cache can have a replacement before React removes an old confirmation. */
it("checks a same-name replacement even in the tick before React renders it", async () => {
  const client = await open();
  const held = confirm();
  act(() => {
    client.setQueryData(queryKey, [cluster("uid-2")]);
    fireEvent.click(held);
  });
  expect(patch).not.toHaveBeenCalled();
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
});

/** Another client may scale the same rack while this dialog is still open. */
it("discards the old resize when the saved rack size changes", async () => {
  const client = await open();
  act(() => client.setQueryData(queryKey, [cluster("uid-1", 7)]));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(patch).not.toHaveBeenCalled();
  fireEvent.click(scale());
  expect(screen.getByDisplayValue("7")).toBeVisible();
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

/** A numeric zero would turn an unobserved spec size into a dangerous resize control. */
it("shows an unread rack size instead of zero and leaves its resize disabled", async () => {
  list.mockResolvedValue([
    { ...cluster(), spec: { datacenter: { racks: [{ name: "eu-1a" }] } } },
  ]);
  await renderWithRouter(<ScyllaPage />, {
    at: "/c/test/integrations/scylla",
    route: "/c/$cluster/integrations/$vendor",
  });
  const button = await screen.findByRole("button", { name: /Scale eu-1a/ });
  expect(button).toBeDisabled();
  expect(button).toHaveTextContent(/rack size/i);
  expect(screen.queryByText(/0 declared/)).toBeNull();
});

/** A successful first read must not keep Upgrade active between automatic attempts. */
it("cancels Upgrade and blocks new actions while the next attempt is still pending", async () => {
  const client = testQueryClient();
  client.setQueryDefaults(queryKey, { retry: 2, retryDelay: 0 });
  await renderWithRouter(<ScyllaPage />, {
    client,
    at: "/c/test/integrations/scylla",
    route: "/c/$cluster/integrations/$vendor",
  });
  const upgrade = await screen.findByRole("button", { name: /Upgrade…/ });
  fireEvent.click(upgrade);
  expect(
    within(screen.getByRole("alertdialog")).getByRole("button", {
      name: "Upgrade",
    })
  ).toBeEnabled();
  let answer!: () => void;
  list
    .mockRejectedValueOnce(new Error("connection timed out"))
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answer = () => resolve([cluster()]);
        })
    );
  const refresh = client.refetchQueries({ queryKey });
  try {
    await waitFor(() => expect(answer).toBeDefined());
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(upgrade).toBeDisabled();
    expect(scale()).toBeDisabled();
    expect(await screen.findByText(/connection timed out/)).toBeVisible();
    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: "Try the read again" })
      );
    });
    expect(list).toHaveBeenCalledTimes(3);
    expect(upgrade).toBeDisabled();
  } finally {
    await act(async () => {
      answer();
      await refresh;
    });
  }
  await waitFor(() => expect(upgrade).toBeEnabled());
  expect(screen.queryByRole("alertdialog")).toBeNull();
});
