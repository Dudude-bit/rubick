import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { Trash2 } from "lucide-react";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  ScreenShareProvider,
  useScreenCaveats,
} from "@/components/share/screen-share";
import type { ColumnDef } from "@/components/ui/table-features";
import { columnHeader } from "@/i18n/column-header";
import { applyChanges } from "@/hooks/useResourceWatch";
import { queryKeys } from "@/lib/query-keys";
import { getResourceRowId } from "@/lib/table-utils";
import { useClusterStore } from "@/stores/clusterStore";
import { renderWithRouter, testQueryClient } from "@/test/render";
import { ResourceList, type ResourceListProps } from "./ResourceList";

vi.mock("@/components/share/ShareAction", async (original) =>
  (await import("@/test/shared-scope")).withSharedScope(original as never)
);

const first = { name: "api", namespace: "shop", uid: "a", restarts: 5 };
const second = { name: "db", namespace: "shop", uid: "b", restarts: 1 };
const original = [first, second];
type Item = typeof first;
const columns: ColumnDef<Item>[] = [
  { accessorKey: "name", header: columnHeader("columns", "name") },
  { accessorKey: "restarts", header: columnHeader("columns", "restarts") },
  { accessorKey: "namespace", header: "Namespace" },
];
const list = (props: Partial<ResourceListProps<Item>> = {}) => (
  <ResourceList<Item>
    kind="Pod"
    title="Pods"
    emptyStateLabel="Pods"
    columns={columns}
    data={original}
    getRowId={getResourceRowId}
    {...props}
  />
);
const route = { at: "/c/prod/pods", route: "/c/$cluster/$" };
const point = () => fireEvent.pointerMove(screen.getByText("api"));
const leave = () => fireEvent.pointerMove(document.body);
const names = () =>
  screen
    .getAllByRole("row")
    .slice(1)
    .map((row) => row.querySelector("td")?.textContent);

beforeEach(() => {
  useClusterStore.setState({
    currentContext: "prod",
    namespaceScope: [],
    isConnected: true,
  });
});

describe("the answer under the pointer", () => {
  /** Holding a grouped skeleton's hidden namespace made two identically named pods indistinguishable. */
  it("shows each pod's namespace when the pointer rests on a skeleton that guessed grouping", async () => {
    const { rerender } = await renderWithRouter(
      list({ data: [], isLoading: true }),
      route
    );
    fireEvent.pointerMove(screen.getAllByTestId("skeleton-row")[0]);
    await rerender(
      list({ data: [first, { ...second, name: "api", namespace: "ops" }] })
    );
    expect(screen.getAllByText("api")).toHaveLength(2);
    expect(screen.getByText("shop")).toBeVisible();
    expect(screen.getByText("ops")).toBeVisible();
  });

  it("does not add an extra line for a namespace until its grouping is known", async () => {
    await renderWithRouter(list({ data: [], isLoading: true }), route);
    expect(screen.getAllByTestId("skeleton-row")).toHaveLength(3);
    expect(screen.queryByTestId("skeleton-caption")).toBeNull();
  });

  it.each([
    { counts: [8, 0], captions: [] },
    { counts: [1, 1, 6], captions: [] },
    { counts: [3, 5], captions: [0, 4] },
  ])(
    "holds the actual namespace breaks for Pods with counts $counts",
    async ({ counts, captions }) => {
      const client = testQueryClient();
      client.setQueryData(queryKeys.clusterOverview("prod", []), {
        counts: { pods: 8 },
        countsPartial: [],
        unread: [],
        namespaces: counts
          .map((podCount, index) => ({ name: String(index), podCount }))
          .reverse(),
      });
      const { container } = await renderWithRouter(
        list({ data: [], isLoading: true }),
        { ...route, client }
      );
      const lines = [...container.querySelectorAll("tbody tr")];
      expect(
        lines.flatMap((line, i) =>
          line.getAttribute("data-testid") === "skeleton-caption" ? [i] : []
        )
      ).toEqual(captions);
      expect(screen.getAllByTestId("skeleton-row")).toHaveLength(8);
    }
  );

  it("does not infer namespace groups from a total alone", async () => {
    const client = testQueryClient();
    client.setQueryData(queryKeys.clusterOverview("prod", []), {
      counts: { configMaps: 8 },
      countsPartial: [],
      unread: [],
    });
    await renderWithRouter(
      list({ kind: "ConfigMap", data: [], isLoading: true }),
      { ...route, client }
    );
    expect(screen.getAllByTestId("skeleton-row")).toHaveLength(8);
    expect(screen.queryByTestId("skeleton-caption")).toBeNull();
    expect(screen.getByText("Namespace")).toBeVisible();
  });

  it("places a late metrics notice after the table so the rows stay put", async () => {
    const { rerender } = await renderWithRouter(
      list({ metricsNotice: { status: null } }),
      route
    );
    const table = screen.getByRole("table");
    await rerender(
      list({
        metricsNotice: { status: { status: "forbidden", message: null } },
      })
    );
    const notice = await screen.findByText(/Metrics are not readable/);
    expect(screen.getByRole("table")).toBe(table);
    expect(
      table.compareDocumentPosition(notice) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  /** An automatic re-sort can move a different pod under a pending click. Equal answers must stay quiet. */
  it("holds a changed ranking until the pointer leaves and ignores an equal read", async () => {
    const { rerender } = await renderWithRouter(list(), route);
    fireEvent.click(screen.getByRole("button", { name: /Restarts/ }));
    expect(names()).toEqual(["api", "db"]);
    point();
    await rerender(list({ data: original.map((row) => ({ ...row })) }));
    expect(screen.queryByTestId("list-held")).toBeNull();
    await rerender(list({ data: [first, { ...second, restarts: 10 }] }));
    expect(names()).toEqual(["api", "db"]);
    expect(screen.getByTestId("list-held")).toBeVisible();
    leave();
    expect(names()).toEqual(["db", "api"]);
    expect(screen.queryByTestId("list-held")).toBeNull();
  });

  /** Reading an untouched prefix at each tick froze a long table even while the pointer held its previous answer. */
  it("checks just the changed tail under the pointer and notices a return to the held answer", async () => {
    const held = new Map(
      original.map((row, at) => [row.namespace + "\0" + row.name, { row, at }])
    );
    const update = (rows: Item[], ...changes: Item[]) =>
      applyChanges(
        rows,
        changes.map((resource) => ({ op: "applied" as const, resource })),
        held
      );
    const { rerender } = await renderWithRouter(list(), route);
    point();
    const next = update(original, { ...second, restarts: 99 });
    const firstRead = vi.fn(() => first);
    Object.defineProperty(next, 0, { get: firstRead, enumerable: true });
    await rerender(list({ data: next }));
    expect(screen.getByTestId("list-held")).toBeVisible();
    expect(firstRead).not.toHaveBeenCalled();
    const reverted = update(next, { ...second });
    await rerender(list({ data: reverted }));
    expect(screen.queryByTestId("list-held")).toBeNull();
    const batch = update(
      reverted,
      { ...first, restarts: 7 },
      { ...second, restarts: 12 }
    );
    const latest = update(batch, second);
    await rerender(list({ data: latest }));
    expect(screen.getByTestId("list-held")).toBeVisible();
    leave();
    expect(screen.getByText("7")).toBeVisible();
  });

  /** A removed row must neither move the next button into its place nor act on a replacement with the same name. */
  it("does not allow a held delete to act on a replacement", async () => {
    const remove = vi.fn();
    const quickActions = [
      {
        icon: Trash2,
        label: "Delete",
        variant: "destructive" as const,
        onClick: remove,
      },
    ];
    const { rerender } = await renderWithRouter(list({ quickActions }), route);
    const button = within(screen.getByText("api").closest("tr")!).getByRole(
      "button",
      { name: "Delete" }
    );
    fireEvent.pointerDown(button);
    await rerender(
      list({ quickActions, data: [second, { ...first, uid: "new" }] })
    );
    expect(names()).toEqual(["api", "db"]);
    fireEvent.click(button);
    expect(remove).not.toHaveBeenCalled();
    expect(names()).toEqual(["db", "api"]);
  });

  /** A new search is a request for the current rows, even if it is typed under a stationary pointer. */
  it("applies a search or a namespace choice immediately", async () => {
    const { rerender } = await renderWithRouter(list(), route);
    point();
    await rerender(list({ data: [first, { ...second, name: "cache" }] }));
    expect(screen.getByText("db")).toBeVisible();
    fireEvent.change(screen.getByLabelText("Search..."), {
      target: { value: "cache" },
    });
    expect(await screen.findByText("cache")).toBeVisible();
    fireEvent.pointerMove(screen.getByText("cache"));
    await act(async () =>
      useClusterStore.setState({ namespaceScope: ["team"] })
    );
    await rerender(
      list({ data: [{ ...second, namespace: "team", name: "cache-2" }] })
    );
    expect(screen.getByText("cache-2")).toBeVisible();
    expect(screen.queryByText("cache")).toBeNull();
    expect(screen.queryByTestId("list-held")).toBeNull();
  });

  /** The first answer replaces a skeleton at once. Leaving a window must also release a parked pointer. */
  it("draws the first answer immediately and releases the last removed row on blur", async () => {
    const { rerender } = await renderWithRouter(
      list({ data: [], isLoading: true }),
      route
    );
    fireEvent.pointerMove(screen.getAllByTestId("skeleton-row")[0]);
    await rerender(list());
    point();
    await rerender(list({ data: [] }));
    expect(screen.getByText("api")).toBeVisible();
    expect(screen.getByTestId("list-held")).toBeVisible();
    fireEvent.blur(window);
    expect(screen.queryByText("api")).toBeNull();
    expect(screen.queryByTestId("list-held")).toBeNull();
  });

  /** A failure replacing a stale notice must reach Share at once, without both the old and new reasons. */
  it("shares only the latest failure while a previous notice is held", async () => {
    let caveats: (() => string[]) | null = null;
    function Probe() {
      caveats = useScreenCaveats();
      return null;
    }
    const page = (message: string) => (
      <ScreenShareProvider>
        {list({
          live: true,
          error: new Error(message),
          dataUpdatedAt: Date.UTC(2026, 10, 1),
        })}
        <Probe />
      </ScreenShareProvider>
    );
    const { rerender } = await renderWithRouter(page("first timeout"), route);
    expect(caveats!()[0]).toContain("first timeout");
    point();
    await rerender(page("pods is forbidden: changed grant"));
    expect(caveats!()).toEqual([expect.stringContaining("changed grant")]);
  });

  /** Moving directly from one table to another must release only the first and hold only the second. */
  it("holds only the table under the pointer even inside one page", async () => {
    const pair = (a: string, b: string) => (
      <>
        {list({ embedded: true, data: [{ ...first, name: a }] })}
        {list({ embedded: true, data: [{ ...second, name: b }] })}
      </>
    );
    const { rerender } = await renderWithRouter(pair("api", "db"), route);
    point();
    await rerender(pair("api2", "db2"));
    expect(screen.getByText("api")).toBeVisible();
    fireEvent.pointerMove(screen.getByText("db2"));
    await rerender(pair("api3", "db3"));
    expect(screen.getByText("api3")).toBeVisible();
    expect(screen.getByText("db2")).toBeVisible();
    leave();
    expect(screen.getByText("db3")).toBeVisible();
  });

  /** A re-read may keep the previous refusal only while asking the same question. */
  it("keeps an error during a retry but drops it on a new scope and a new cluster", async () => {
    const failed = list({ data: [], error: new Error("failed to read shop") });
    const waiting = list({ data: [], isLoading: true });
    const { rerender } = await renderWithRouter(failed, route);
    await rerender(waiting);
    expect(screen.getByText(/failed to read shop/)).toBeVisible();
    await act(async () =>
      useClusterStore.setState({ namespaceScope: ["team"] })
    );
    expect(screen.getByTestId("reading-list")).toBeInTheDocument();
    expect(screen.queryByText(/failed to read shop/)).toBeNull();
    await rerender(failed);
    await rerender(waiting);
    await act(async () => useClusterStore.setState({ currentContext: "new" }));
    expect(screen.getByTestId("reading-list")).toBeInTheDocument();
  });

  /** A metrics-only refusal inserts a whole notice while the rows themselves stay unchanged. */
  it("signals a held metrics notice only when it changes", async () => {
    const banner = (status: "available" | "forbidden") =>
      list({ metricsNotice: { status: { status, message: null } } });
    const { rerender } = await renderWithRouter(list(), route);
    point();
    await rerender(banner("available"));
    expect(screen.queryByTestId("list-held")).toBeNull();
    await rerender(banner("forbidden"));
    expect(screen.queryByText(/Metrics are not readable/)).toBeNull();
    expect(screen.getByTestId("list-held")).toBeVisible();
    leave();
    expect(await screen.findByText(/Metrics are not readable/)).toBeVisible();
  });

  /** A recovered namespace or changed reason matters even if the top-level metrics status is unchanged. */
  it("signals a change to one of several failed metrics reads under the pointer", async () => {
    const banner = (name: string) =>
      list({
        metricsNotice: {
          status: { status: "notAnswering", message: "Unavailable" },
          unread: [
            {
              namespace: name,
              code: "PERMISSION_DENIED",
              message: "Forbidden",
            },
            { namespace: "staging", code: "NO_ANSWER", message: "Unavailable" },
          ],
        },
      });
    const { rerender } = await renderWithRouter(banner("prod"), route);
    point();
    await rerender(banner("shop"));
    expect(screen.getByTestId("list-held")).toBeVisible();
    expect(
      screen.getByText("Could not read pod metrics in prod.")
    ).toBeVisible();
    leave();
    expect(
      await screen.findByText("Could not read pod metrics in shop.")
    ).toBeVisible();
  });

  /** A failure changing its cause in one namespace is news even if no namespace changed its name. */
  it("signals a changed reason on a kept row or unread namespace", async () => {
    const failure = (message: string) => list({ error: new Error(message) });
    const state = (message: string) =>
      list({ unread: [{ namespace: "team", code: "NO_ANSWER", message }] });
    const { rerender } = await renderWithRouter(
      failure("initial error"),
      route
    );
    point();
    await rerender(failure("new cause"));
    expect(screen.getByTestId("list-held")).toBeVisible();
    leave();
    expect(screen.getByText(/new cause/)).toBeVisible();
    await rerender(state("read unavailable"));
    point();
    await rerender(state("new refusal"));
    expect(screen.getByTestId("list-held")).toBeVisible();
    leave();
    expect(screen.getByText(/new refusal/)).toBeVisible();
  });

  /** Sharing a watch's rows must also share why the cluster cannot list them again, even before a deferred notice lands. */
  it.each(["list", "overview"])(
    "reports a failing fresh read from the %s alongside a live watch",
    async (source) => {
      let caveats: (() => string[]) | null = null;
      function Probe() {
        caveats = useScreenCaveats();
        return null;
      }
      const client = testQueryClient();
      const page = (error: Error | null) => (
        <ScreenShareProvider>
          {list({ live: true, error })}
          <Probe />
        </ScreenShareProvider>
      );
      const { rerender } = await renderWithRouter(page(null), {
        ...route,
        client,
      });
      const message = "pods is forbidden: cannot list pods in shop";
      const code = "PERMISSION_DENIED";
      point();
      if (source === "list")
        await rerender(page(Object.assign(new Error(message), { code })));
      else
        await act(async () => {
          client.setQueryData(queryKeys.clusterOverview("prod", []), {
            counts: { pods: null },
            warningsShort: [],
            unread: [{ kind: "Pod", namespace: null, code, message }],
          });
        });
      await waitFor(() =>
        expect(caveats!()).toEqual([
          expect.stringMatching(
            /fresh list of pods is failing.*cannot list pods in shop/
          ),
        ])
      );
      expect(screen.queryByText(/fresh list of pods is failing/)).toBeNull();
      leave();
      expect(screen.getByText(/fresh list of pods is failing/)).toBeVisible();
    }
  );
});
