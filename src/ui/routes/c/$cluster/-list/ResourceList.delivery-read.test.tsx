import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type { ColumnDef } from "@/components/ui/table-features";
import { columnHeader } from "@/i18n/column-header";
import { useClusterStore } from "@/stores/clusterStore";
import { renderWithRouter } from "@/test/render";
import { ResourceList } from "./ResourceList";

const providers = vi.hoisted(() => [vi.fn(), vi.fn()]);
vi.mock("@/integrations", async (original) => ({
  ...(await original<typeof import("@/integrations")>()),
  useCapabilities: (key: string) =>
    key === "delivery.source" ? providers : [],
}));
vi.mock("@/components/share/ShareAction", async (original) =>
  (await import("@/test/shared-scope")).withSharedScope(original as never)
);

const claim = {
  state: "claimed",
  vendor: "owner",
  vendorId: "owner",
  claim: "checkout",
  ownerKind: "Owner",
  owner: null,
};
const rows = [
  { name: "web", namespace: "shop" },
  { name: "api", namespace: "shop" },
];
const columns: ColumnDef<(typeof rows)[number]>[] = [
  { accessorKey: "name", header: columnHeader("columns", "name") },
];
const page = () => (
  <ResourceList
    title="Deployments"
    kind="Deployment"
    delivery={{ group: "apps", kind: "Deployment" }}
    data={rows}
    columns={columns}
    emptyStateLabel="Deployments"
  />
);
const draw = () =>
  renderWithRouter(page(), {
    at: "/c/prod/deployments",
    route: "/c/$cluster/$",
  });
const row = (name: string) => within(screen.getByText(name).closest("tr")!);

beforeEach(() => {
  useClusterStore.setState({
    isConnected: true,
    currentContext: "prod",
    namespaceScope: [],
  });
  for (const provider of providers)
    provider.mockReset().mockResolvedValue([null, null]);
});

describe("delivery answers arriving after the rows", () => {
  /** A pending provider has not said no. Finishing with no claims used to replace the whole table, losing the search. */
  it("keeps focus and the typed search as a pending column disappears", async () => {
    let finish!: (values: null[]) => void;
    providers[0].mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    );
    await draw();
    expect(row("web").queryByText("not delivered")).toBeNull();
    expect(row("web").getByText("reading…")).toBeVisible();
    const search = screen.getByLabelText("Search...");
    search.focus();
    fireEvent.change(search, { target: { value: "web" } });
    await act(async () => finish([null, null]));
    await waitFor(() => expect(screen.queryByText("Delivery")).toBeNull());
    expect(screen.getByLabelText("Search...")).toBe(search);
    expect(search).toHaveValue("web");
    expect(search).toHaveFocus();
    expect(screen.queryByText("api")).toBeNull();
  });

  /** Adding a filter above live rows under the pointer moved the next click to another row. */
  it("waits for the pointer to leave before inserting a delivery filter", async () => {
    let finish!: (values: unknown[]) => void;
    providers[0].mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    );
    await draw();
    fireEvent.pointerMove(screen.getByText("web"));
    await act(async () => finish([claim, null]));
    await waitFor(() => expect(screen.getByTestId("list-held")).toBeVisible());
    expect(screen.queryByRole("button", { name: "Not delivered" })).toBeNull();
    fireEvent.pointerMove(document.body);
    expect(screen.getByRole("button", { name: "Not delivered" })).toBeVisible();
    expect(row("api").getByText("not delivered")).toBeVisible();
  });

  /** Asking about one controller for two children must still return the provider's answer at each child's position. */
  it("attaches a shared owner's answer to the child whose label earned it", async () => {
    providers[0].mockResolvedValue([claim, null]);
    const children = rows.map((row) => ({
      ...row,
      ownerReferences: [
        {
          controller: true,
          apiVersion: "apps/v1",
          kind: "Deployment",
          name: "parent",
        },
      ],
    }));
    await renderWithRouter(
      <ResourceList
        title="Services"
        kind="Service"
        emptyStateLabel="Services"
        delivery={{ group: "", kind: "Service" }}
        data={children}
        columns={columns}
      />,
      { at: "/c/prod/services", route: "/c/$cluster/$" }
    );
    expect(await row("web").findByText("labelled, not listed")).toBeVisible();
    expect(row("api").getByText("not delivered")).toBeVisible();
    expect(
      providers[0].mock.calls[0][0].map((query: { name: string }) => query.name)
    ).toEqual(["parent", "parent"]);
  });

  /** A filter chosen on a successful read cannot turn the next refusal into an empty or a "not delivered" list. */
  it("suspends a chosen filter on a failed re-read until delivery is known again", async () => {
    providers[0]
      .mockResolvedValueOnce([claim, null])
      .mockRejectedValueOnce(new Error("owner read failed"))
      .mockResolvedValue([claim, null]);
    const { client } = await draw();
    fireEvent.click(
      await screen.findByRole("button", { name: "Not delivered" })
    );
    expect(screen.queryByText("web")).toBeNull();
    await act(async () => {
      await client.invalidateQueries({ queryKey: ["delivery"] });
    });
    expect(await screen.findByText(/owner read failed/)).toBeVisible();
    expect(row("web").getByText("not checked")).toBeVisible();
    expect(row("api").getByText("not checked")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Try the read again" }));
    await waitFor(() => expect(screen.queryByText("web")).toBeNull());
    expect(row("api").getByText("not delivered")).toBeVisible();
  });

  /** One delivery controller's answer cannot make another controller's refusal mean "not delivered". */
  it("keeps known claims, leaves other rows unchecked, and retries the provider that failed", async () => {
    providers[0].mockResolvedValue([claim, null]);
    providers[1].mockRejectedValueOnce(new Error("owner list forbidden"));
    await draw();
    expect(await screen.findByText(/owner list forbidden/)).toBeVisible();
    expect(row("web").getByText("labelled, not listed")).toBeVisible();
    expect(row("api").getByText("not checked")).toBeVisible();
    expect(screen.queryByText("not delivered")).toBeNull();
    expect(screen.queryByRole("button", { name: "Not delivered" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try the read again" }));
    expect(await row("api").findByText("not delivered")).toBeVisible();
    expect(screen.queryByText(/owner list forbidden/)).toBeNull();
    expect(providers[0]).toHaveBeenCalledTimes(1);
    expect(providers[1]).toHaveBeenCalledTimes(2);
  });
});
