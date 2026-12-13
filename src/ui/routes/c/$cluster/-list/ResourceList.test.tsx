/**
 * What the list says when the read did not work.
 *
 * "The scope holds none of these" and "the app could not find out" are
 * different sentences with different fixes, and the table's empty state is
 * only ever entitled to the first one.
 */

import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { type ComponentProps, type ReactElement } from "react";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient } from "@tanstack/react-query";
import type { ColumnDef } from "@/components/ui/table-features";

const openExternal = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("@/lib/open-external", () => ({ openExternal }));

const store = vi.hoisted(() => ({
  state: {
    currentNamespace: "default",
    namespaceScope: [] as string[],
    isConnected: true,
    currentContext: null as string | null,
    contexts: [] as Array<{ name: string; namespace: string | null }>,
  },
}));

vi.mock("@/components/share/ShareAction", async (original) =>
  (await import("@/test/shared-scope")).withSharedScope(original as never)
);

vi.mock("@/stores/clusterStore", () => ({
  useClusterStore: vi.fn(<T,>(selector?: (s: typeof store.state) => T) =>
    typeof selector === "function" ? selector(store.state) : store.state
  ),
}));

import {
  ScreenShareProvider,
  useScreenCaveats,
  useScreenSections,
} from "@/components/share/screen-share";
import type { PlacedSection } from "@/lib/report-parts";
import { commands, wrapCommand } from "@/lib/commands";
import { currentConnection, forgetRefusals, noteRefusal } from "@/lib/refusals";
import { named } from "@/lib/named";
import { ListEmpty } from "./list-unread";
import { ResourceList } from "./ResourceList";
import type { Scoped, UnreadNamespace } from "@/generated/types";
import {
  NOTICE_READ_MS,
  SCOPE_PICKER_OPEN,
  SLOW_READ_MS,
} from "@/lib/read-deadline";
import { renderWithRouter } from "@/test/render";
import { queryKeys } from "@/lib/query-keys";
import { useNamespaceRecencyStore } from "@/stores/namespaceRecencyStore";

interface Item {
  name: string;
  namespace: string;
}

const columns: ColumnDef<Item>[] = [{ accessorKey: "name", header: "Name" }];

const namespace = (name: string) => ({
  name,
  uid: name,
  status: "Active",
  labels: {},
  createdAt: null,
});

const draw = (ui: ReactElement, client?: QueryClient) =>
  renderWithRouter(ui, { client, at: "/c/prod/pods", route: "/c/$cluster/$" });

const drawRerenderable = draw;

const list = (props: {
  data?: Item[];
  error?: Error | null;
  isLoading?: boolean;
  unread?: UnreadNamespace[];
  queryKey?: string[];
  queryFn?: () => Promise<Scoped<Item>>;
  dataUpdatedAt?: number;
  live?: boolean;
  onRetry?: () => void;
}) =>
  draw(
    <ResourceList<Item>
      title="Pods"
      kind="Pod"
      columns={columns}
      emptyStateLabel="Pods"
      {...props}
    />
  );

describe("a list a search narrows", () => {
  /**
   * The footer said "1 of 3" while the title still said "Pods 3". Fails if
   * the title stops saying how many of the total the search leaves.
   */
  it("says how many of the total are left in its title", async () => {
    await list({
      data: [
        { name: "web-1", namespace: "shop" },
        { name: "web-2", namespace: "shop" },
        { name: "db-1", namespace: "shop" },
      ],
    });
    expect(screen.getByText("3")).toBeInTheDocument();

    await userEvent.type(screen.getByLabelText("Search..."), "db");
    expect(await screen.findByText("1 of 3")).toBeInTheDocument();

    await userEvent.clear(screen.getByLabelText("Search..."));
    await waitFor(() => expect(screen.queryByText("1 of 3")).toBeNull());
    expect(screen.getByText("3")).toBeInTheDocument();
  });
});

describe("a list's header content", () => {
  function Probe() {
    return (
      <>
        <ListEmpty.Consumer>
          {(empty) => <span data-testid="probe">{String(empty)}</span>}
        </ListEmpty.Consumer>
      </>
    );
  }

  /**
   * The CPU and memory notice sat over "No resources of this type" with
   * nothing to measure. Fails if the list stops telling its header content
   * that it was read and has no rows, or says so while it has rows.
   */
  it("tells what it holds that it was read and is empty, and not while it has rows", async () => {
    const { unmount } = await draw(
      <ResourceList<Item>
        title="Pods"
        kind="Pod"
        columns={columns}
        emptyStateLabel="Pods"
        data={[]}
        headerContent={<Probe />}
      />
    );
    expect(screen.getByTestId("probe")).toHaveTextContent("true");
    unmount();
    await draw(
      <ResourceList<Item>
        title="Pods"
        kind="Pod"
        columns={columns}
        emptyStateLabel="Pods"
        data={[{ name: "web-1", namespace: "shop" }]}
        headerContent={<Probe />}
      />
    );
    expect(screen.getByTestId("probe")).toHaveTextContent("false");
  });
});

describe("a list whose rows come from outside", () => {
  /**
   * The regression this exists for. A page that fetches its own rows — one
   * with `usePodsWithMetrics` behind it, or a workload list — hands
   * `ResourceList` an array either way, so a scope the token cannot read and a
   * scope with nothing in it arrived here identical. Every such page told the
   * reader their cluster had no pods.
   */
  it("says the read failed rather than that the scope is empty", async () => {
    await list({ data: [], error: new Error("connection reset by peer") });

    expect(screen.getByText(/Could not read Pods in this scope/)).toBeVisible();
    expect(screen.getByText(/connection reset/)).toBeVisible();
  });

  /**
   * A refusal is not a failure. "Could not read" describes something broken
   * and invites a retry that will be refused in exactly the same way, which
   * is how an ordinary RBAC boundary came to read as a fault in the app.
   */
  it("says a refusal is a refusal", async () => {
    store.state.namespaceScope = ["shop"];
    await list({ data: [], error: new Error("pods is forbidden: RBAC") });
    store.state.namespaceScope = [];

    expect(
      screen.getByText(/do not have permission to list these/)
    ).toBeVisible();
    expect(screen.queryByText(/Could not read/)).not.toBeInTheDocument();
    // The cluster's own words stay: they name the resource and the user,
    // which is what somebody takes to whoever grants the rights.
    expect(screen.getByText(/forbidden/)).toBeVisible();
  });

  /**
   * A namespace-only Role is refused every cluster-wide list, and the only
   * way past it is a namespace it may read. Fails if the refusal in "All
   * namespaces" stops pointing at the picker that takes a typed name.
   */
  it("points a refusal across the whole cluster at the namespace picker", async () => {
    const opened = vi.fn();
    window.addEventListener(SCOPE_PICKER_OPEN, opened);
    await list({ data: [], error: new Error("pods is forbidden: RBAC") });

    await userEvent.click(
      screen.getByRole("button", { name: "Choose a namespace" })
    );
    window.removeEventListener(SCOPE_PICKER_OPEN, opened);
    expect(opened).toHaveBeenCalledOnce();
  });

  /**
   * Under All namespaces a namespace-only reader is refused every list, and
   * the page said "You do not have permission to list these" above pods
   * they list every day in their own namespace.
   */
  it("says a list refused across the cluster is not refused everywhere, and where it can be listed", async () => {
    store.state.currentContext = "prod";
    store.state.contexts = [{ name: "prod", namespace: "team-checkout" }];
    const asked = vi
      .spyOn(commands, "checkListAccess")
      .mockImplementation(async (queries, namespaces) =>
        queries.map((query) => ({
          resource: query.resource,
          allowed: namespaces[0] === "team-checkout",
        }))
      );
    const listed = vi
      .spyOn(commands, "listNamespaces")
      .mockResolvedValue([namespace("team-checkout")]);
    await list({ data: [], error: new Error("pods is forbidden: RBAC") });

    expect(
      screen.getByText(/across the whole cluster was refused/)
    ).toBeVisible();
    expect(screen.queryByText(/do not have permission/)).toBeNull();
    expect(
      await screen.findByText("You can list them in team-checkout.")
    ).toBeVisible();
    expect(screen.queryByText(/may still answer/)).toBeNull();
    expect(asked).toHaveBeenCalledWith(
      [{ group: "", resource: "pods", namespaced: true }],
      ["team-checkout"]
    );
    asked.mockRestore();
    listed.mockRestore();
    store.state.currentContext = null;
    store.state.contexts = [];
  });

  /**
   * Marco under All namespaces: DaemonSets are refused across the cluster
   * and in team-checkout, the one namespace he has, yet the page said a
   * namespace may still answer and offered the picker. Fails if the hedge or
   * the button survives every namespace the app can name refusing too.
   */
  it("names the namespace that refused too, and offers no picker, when every one asked refused", async () => {
    store.state.currentContext = "prod";
    store.state.contexts = [{ name: "prod", namespace: "team-checkout" }];
    const asked = vi
      .spyOn(commands, "checkListAccess")
      .mockImplementation(async (queries) =>
        queries.map((query) => ({ resource: query.resource, allowed: false }))
      );
    await list({ data: [], error: new Error("daemonsets.apps is forbidden") });

    expect(
      await screen.findByText(
        "Listing these was refused across the whole cluster and in team-checkout too."
      )
    ).toBeVisible();
    expect(screen.queryByText(/may still answer/)).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Choose a namespace" })
    ).toBeNull();
    asked.mockRestore();
    store.state.currentContext = null;
    store.state.contexts = [];
  });

  /**
   * The authorizer could not be asked about team-checkout, which is not a
   * refusal there. Fails if an unanswered review drops the hedge.
   */
  it("keeps the hedge when a namespace it could name went unanswered", async () => {
    store.state.currentContext = "prod";
    store.state.contexts = [{ name: "prod", namespace: "team-checkout" }];
    const asked = vi
      .spyOn(commands, "checkListAccess")
      .mockImplementation(async (queries) =>
        queries.map((query) => ({ resource: query.resource, allowed: null }))
      );
    await list({ data: [], error: new Error("daemonsets.apps is forbidden") });

    await waitFor(() => expect(asked).toHaveBeenCalled());
    expect(screen.getByText(/may still answer/)).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Choose a namespace" })
    ).toBeVisible();
    asked.mockRestore();
    store.state.currentContext = null;
    store.state.contexts = [];
  });

  /**
   * Nodes are one list whatever namespace is chosen, so the page sent a
   * reader refused them to a picker that could not change the answer. Fails
   * if a cluster-scoped kind is offered the namespace picker.
   */
  it("offers no namespace to a cluster-scoped kind refused across the cluster", async () => {
    await draw(
      <ResourceList<Item>
        title="Nodes"
        kind="Node"
        columns={columns}
        emptyStateLabel="nodes"
        data={[]}
        error={new Error("nodes is forbidden: RBAC")}
      />
    );

    expect(
      screen.getByText(/do not have permission to list these/)
    ).toBeVisible();
    expect(screen.queryByText(/may still answer/)).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Choose a namespace" })
    ).toBeNull();
  });

  /** No error, no rows: the scope really is empty, and says so. */
  it("draws the empty state when nothing failed", async () => {
    await list({ data: [] });

    expect(screen.queryByText(/Could not read/)).not.toBeInTheDocument();
    expect(screen.getByText(/No resources of this type/)).toBeVisible();
  });

  /**
   * During the 502 outage the Pods list kept its 73 rows under "polling" with
   * nothing saying they were old, while Deployments showed only the error.
   * Every list keeps the rows a failed re-read leaves, says they are from the
   * last read that answered and when, and its header stops claiming live.
   * Fails if the rows go, or stay unmarked, or the header still says live.
   */
  it("keeps the rows a failed re-read leaves, marked as from the last read that answered", async () => {
    const answered = new Date(2026, 9, 7, 9, 55, 10).getTime();
    await list({
      data: [{ name: "api-7bcd", namespace: "default" }],
      error: new Error("502 Bad Gateway"),
      dataUpdatedAt: answered,
      live: true,
    });

    expect(screen.getByText("api-7bcd")).toBeVisible();
    expect(
      screen.getByText(/Could not read pods\. The rows below are from 09:55:10/)
    ).toBeVisible();
    expect(screen.getByText(/502 Bad Gateway/)).toBeVisible();
    expect(screen.getByText("read failing")).toBeVisible();
    expect(screen.queryByText("live")).not.toBeInTheDocument();
    expect(screen.queryByText(/in this scope/)).not.toBeInTheDocument();
  });
});

describe("a live list while the overview cannot list its kind", () => {
  const overviewWith = (unread: unknown[]) => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    client.setQueryData(queryKeys.clusterOverview(null, []), {
      unread,
      warningsShort: [],
    });
    return client;
  };
  const watched = (client: QueryClient) =>
    draw(
      <ResourceList<Item>
        title="Deployments"
        kind="Deployment"
        columns={columns}
        emptyStateLabel="Deployments"
        data={[{ name: "argocd-repo-server", namespace: "argocd" }]}
        dataUpdatedAt={Date.now()}
        live
      />,
      client
    );

  /**
   * Under a Deployments 500 the list wore "live" while the status bar and the
   * peek said they could not read. Fails if the notice goes, if it drops the
   * cluster's reason, or if the chip still says live.
   */
  it("says the rows come from the watch and names why a fresh list fails", async () => {
    await watched(
      overviewWith([
        {
          kind: "Deployment",
          namespace: null,
          code: "NO_ANSWER",
          message: "500 Internal Server Error",
        },
      ])
    );
    expect(screen.getByText("argocd-repo-server")).toBeVisible();
    expect(
      screen.getByText(/rows come from the open watch, which is still live/)
    ).toBeVisible();
    expect(screen.getByText(/500 Internal Server Error/)).toBeVisible();
    expect(screen.getByRole("button", { name: /retry|again/i })).toBeVisible();
    expect(screen.queryByText("live")).not.toBeInTheDocument();
  });

  /** A failing read of another kind says nothing about this list; the notice must not appear for it, nor for an overview with nothing unread. */
  it("says nothing when the overview read this kind, or only failed on another", async () => {
    await watched(
      overviewWith([
        { kind: "Pod", namespace: null, code: "NO_ANSWER", message: "boom" },
      ])
    );
    expect(screen.queryByText(/open watch/)).toBeNull();
    expect(screen.getByText("live")).toBeVisible();
  });
});

describe("a list whose re-read is refused", () => {
  /**
   * Nodes under a 403 dropped every row its watch still streamed, while Pods
   * kept theirs under the refusal. Fails if the rows go, the header keeps
   * "live" or "read failing", or the notice stops saying the watch holds them.
   */
  it("keeps the rows its watch holds under the refusal, and says refused", async () => {
    const onRetry = vi.fn();
    store.state.namespaceScope = ["shop"];
    await list({
      data: [{ name: "api-7bcd", namespace: "shop" }],
      error: new Error("pods is forbidden: RBAC"),
      dataUpdatedAt: Date.now(),
      live: true,
      onRetry,
    });
    store.state.namespaceScope = [];

    expect(screen.getByText("api-7bcd")).toBeVisible();
    expect(
      screen.getByText(/rows come from the open watch, which is still live/)
    ).toBeVisible();
    expect(screen.getByText("refused")).toBeVisible();
    expect(screen.queryByText("read failing")).not.toBeInTheDocument();
    expect(screen.queryByText("live")).not.toBeInTheDocument();
    await userEvent.click(
      screen.getByRole("button", { name: "Try the read again" })
    );
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  /** Marco's revoked grant with no watch: fails if the rows go, or are not said to be from the last read that answered. */
  it("keeps the rows of the last read that answered, said to be from then", async () => {
    await list({
      data: [{ name: "api-7bcd", namespace: "shop" }],
      error: new Error("pods is forbidden: RBAC"),
      dataUpdatedAt: new Date(2026, 0, 1, 20, 57, 44).getTime(),
    });

    expect(screen.getByText("api-7bcd")).toBeVisible();
    expect(screen.getByText(/The rows below are from 20:57:44/)).toBeVisible();
    expect(screen.getByText("refused")).toBeVisible();
  });

  /**
   * Shot 45: right after Try the read again, the lock page's header said
   * "polled less often · 2m ago", the age of the answer before the revoke.
   * Fails if the header does not say refused, as old as the refusal the
   * cluster just gave, or claims polling.
   */
  it("says refused in the header, as old as the cluster's refusal", async () => {
    const refusal = new Error("namespaces is forbidden: RBAC");
    noteRefusal("listNamespaces []", refusal, currentConnection());
    try {
      await list({
        data: [{ name: "team-blind", namespace: "" }],
        error: refusal,
        dataUpdatedAt: Date.now() - 120_000,
      });

      expect(screen.getByText("refused")).toBeVisible();
      expect(screen.getByText(/^\d+s ago$/)).toBeVisible();
      expect(screen.queryByText("2m ago")).not.toBeInTheDocument();
      expect(screen.queryByText("polled less often")).not.toBeInTheDocument();
      expect(screen.queryByText("polling")).not.toBeInTheDocument();
    } finally {
      forgetRefusals();
    }
  });
});

describe("a list refused on an earlier visit", () => {
  /**
   * Marco came back to Namespaces and its header said "refused · 13m ago":
   * the visit was answered by the refusal kept from the last one. Fails if a
   * visit does not ask the cluster once more, or asks it more than once.
   */
  it("asks the cluster once more on a visit, and dates the refusal by it", async () => {
    let asked = 0;
    const listNamespaces = wrapCommand(async () => {
      asked += 1;
      throw {
        code: "PERMISSION_DENIED",
        message: "namespaces is forbidden: RBAC",
      };
    }, "listNamespaces");
    const clock = vi
      .spyOn(Date, "now")
      .mockReturnValue(Date.now() - 13 * 60_000);
    await listNamespaces().catch(() => {});
    clock.mockRestore();
    try {
      await list({
        queryKey: ["namespaces-visit"],
        queryFn: () => listNamespaces() as Promise<Scoped<Item>>,
      });

      expect(await screen.findByText("refused")).toBeVisible();
      expect(screen.getByText(/^\d+s ago$/)).toBeVisible();
      expect(screen.queryByText("13m ago")).not.toBeInTheDocument();
      expect(asked).toBe(2);
    } finally {
      forgetRefusals();
    }
  });
});

describe("a list whose first read failed", () => {
  /**
   * Dana's Events page after the 502 had a bare red sentence: no "read
   * failing" in the header and nothing to press. Fails if a list that never
   * answered says less than one whose re-read failed.
   */
  it("says the read is failing and offers it again", async () => {
    const onRetry = vi.fn();
    await list({ data: [], error: new Error("502 Bad Gateway"), onRetry });

    expect(screen.getByText("read failing")).toBeVisible();
    await userEvent.click(
      screen.getByRole("button", { name: "Try the read again" })
    );
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  /** Rights change; fails if a refusal is offered no read again, or is called failing. */
  it("offers a refusal the read again without calling it failing", async () => {
    const onRetry = vi.fn();
    await list({
      data: [],
      error: new Error("pods is forbidden: RBAC"),
      onRetry,
    });

    expect(screen.getByText(/forbidden/)).toBeVisible();
    expect(screen.queryByText("read failing")).not.toBeInTheDocument();
    await userEvent.click(
      screen.getByRole("button", { name: "Try the read again" })
    );
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});

describe("the count beside the title", () => {
  const counted = () =>
    within(
      screen.getByRole("heading", { name: "Pods" }).parentElement!
    ).queryByTestId("section-count")?.textContent ?? null;

  /**
   * Under All namespaces a namespace-only reader saw "Pods 0" above the
   * sentence saying the list was refused. Fails if a refused read is counted.
   */
  it("draws no number beside a list it was refused", async () => {
    await list({ data: [], error: new Error("pods is forbidden: RBAC") });

    expect(screen.getByText(/forbidden/)).toBeVisible();
    expect(counted()).toBeNull();
  });

  /** Fails if a read that broke is counted as an empty one. */
  it("draws no number beside a list that could not be read", async () => {
    await list({ data: [], error: new Error("connection reset by peer") });

    expect(counted()).toBeNull();
  });

  /** Fails if the first read, still running, is counted as nothing found, or leaves no room for the count so the title jumps when it lands. */
  it("holds the count's place, without a number, while the first read is still running", async () => {
    await list({ data: [], isLoading: true });

    expect(counted()).toBe("");
    expect(
      screen.getByTestId("section-count").querySelector("[aria-hidden]")
    ).not.toBeNull();
  });

  /** Fails if the rule above swallowed a real zero too. */
  it("counts a list that answered with nothing as 0", async () => {
    await list({ data: [] });

    expect(counted()).toBe("0");
  });
});

describe("a scope some of whose namespaces did not answer", () => {
  const refused: UnreadNamespace = {
    namespace: "staging",
    code: "PERMISSION_DENIED",
    message: 'pods is forbidden: User "narrow" cannot list pods in staging',
  };

  afterEach(() => {
    store.state.namespaceScope = [];
  });

  /**
   * The defect the scoped read exists for: one namespace refused, the other
   * answered, and the page drew the answer as the whole selection. The
   * refused one is named with the cluster's words, and the header carries no
   * count, because the rows are not the scope's total.
   */
  it("names the namespace it could not read beside the rows of the rest", async () => {
    store.state.namespaceScope = ["prod", "staging"];
    await list({
      data: [{ name: "api", namespace: "prod" }],
      unread: [refused],
    });

    expect(screen.getByText("api")).toBeVisible();
    expect(
      screen.getByText("Could not read pods in staging.")
    ).toBeInTheDocument();
    expect(
      screen.getByText(/The cluster refused: pods is forbidden/)
    ).toBeVisible();
    expect(screen.queryByText("1")).toBeNull();
  });

  /**
   * "None in the current scope" over a scope with an unread namespace is the
   * third state collapsed into the second. The empty table speaks only for
   * the namespaces that answered.
   */
  it("says none only of the namespaces that answered", async () => {
    store.state.namespaceScope = ["prod", "staging"];
    await list({
      queryKey: ["pods", "prod,staging"],
      queryFn: async () => ({ rows: [], unread: [refused] }),
    });

    expect(await screen.findByText("No pods in prod.")).toBeVisible();
    expect(screen.queryByText(/No resources of this type/)).toBeNull();
    expect(screen.getByText("Could not read pods in staging.")).toBeVisible();
  });

  /**
   * The header dropped its count beside an unread namespace, and the footer
   * went on printing "1 pod" under it, the same number stated as the total.
   */
  it("does not call the rows a total in the footer either", async () => {
    store.state.namespaceScope = ["prod", "staging"];
    await list({
      data: [{ name: "api", namespace: "prod" }],
      unread: [refused],
    });

    expect(
      screen.getByText("1 Pod, from the namespaces that answered")
    ).toBeInTheDocument();
    expect(screen.queryByText("1 Pod")).toBeNull();
  });

  /**
   * While a new scope is read, the last scope's answer stands in. Its unread
   * namespaces are not this scope's, and a box naming one of them sat under
   * a selection that did not contain it.
   */
  it("does not carry the last scope's unread namespaces into the next", async () => {
    store.state.namespaceScope = ["prod", "staging"];
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const page = (queryKey: string[], answer: () => Promise<Scoped<Item>>) => (
      <ResourceList<Item>
        title="Pods"
        kind="Pod"
        columns={columns}
        emptyStateLabel="Pods"
        queryKey={queryKey}
        queryFn={answer}
      />
    );
    const { rerender } = await drawRerenderable(
      page(["pods", "prod,staging"], async () => ({
        rows: [{ name: "api", namespace: "prod" }],
        unread: [refused],
      })),
      client
    );
    expect(
      await screen.findByText("Could not read pods in staging.")
    ).toBeVisible();

    store.state.namespaceScope = ["dev"];
    rerender(page(["pods", "dev"], () => new Promise(() => {})));
    expect(screen.queryByText("Could not read pods in staging.")).toBeNull();
  });

  /**
   * Sam's Services, kube-system to default: for a frame the page drew
   * kube-dns under default with "1 Service, from the namespaces that
   * answered". The last scope's rows may stand in only where the new scope
   * reaches them; with none, the page is still reading, not empty.
   */
  it("draws no row of the last scope that the new scope does not reach while it reads", async () => {
    store.state.namespaceScope = ["kube-system"];
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const page = (queryKey: string[], answer: () => Promise<Scoped<Item>>) => (
      <ResourceList<Item>
        title="Services"
        kind="Service"
        columns={columns}
        emptyStateLabel="Services"
        queryKey={queryKey}
        queryFn={answer}
      />
    );
    const { rerender } = await drawRerenderable(
      page(["services", "kube-system"], async () => ({
        rows: [{ name: "kube-dns", namespace: "kube-system" }],
        unread: [],
      })),
      client
    );
    expect(await screen.findByText("kube-dns")).toBeVisible();

    store.state.namespaceScope = ["default"];
    rerender(page(["services", "default"], () => new Promise(() => {})));
    expect(screen.queryByText("kube-dns")).toBeNull();
    expect(screen.queryByText(/from the namespaces that answered/)).toBeNull();
    expect(screen.queryByText(/No resources of this type/)).toBeNull();
  });

  /**
   * A re-read under a live watch that timed out in one namespace. The watch
   * still streams that namespace, and its rows are current in the cache;
   * the answer took them away and called the namespace unread, and the
   * watch went on sending changes to rows the page no longer had.
   */
  it("keeps a watched namespace's rows when a re-read misses it", async () => {
    store.state.namespaceScope = ["prod", "staging"];
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: 0 } },
    });
    const key = ["pods", "prod,staging"];
    client.setQueryData<Scoped<Item>>(key, {
      rows: [
        { name: "api", namespace: "prod" },
        { name: "worker", namespace: "staging" },
      ],
      unread: [],
    });
    const answer = vi.fn(async () => ({
      rows: [
        { name: "api", namespace: "prod" },
        { name: "api-2", namespace: "prod" },
      ],
      unread: [{ ...refused, code: "READ_DEADLINE" }],
    }));
    await draw(
      <ResourceList<Item>
        title="Pods"
        kind="Pod"
        columns={columns}
        emptyStateLabel="Pods"
        queryKey={key}
        queryFn={answer}
        live
      />,
      client
    );
    expect(await screen.findByText("worker")).toBeVisible();
    // What a delete from the page does next.
    await act(() => client.invalidateQueries({ queryKey: key }));
    expect(await screen.findByText("api-2")).toBeVisible();
    expect(screen.getByText("worker")).toBeVisible();
    expect(screen.queryByText("Could not read pods in staging.")).toBeNull();
  });
});

describe("a read on a large cluster", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  /**
   * A deadline is not a fault. "Could not read" invites the retry that just
   * ran out of time; what shortens the next read is a narrower question,
   * so that is what comes first, and the number in the sentence is the one
   * the backend applied.
   */
  it("ends in words that offer the narrower question before a retry", async () => {
    const opened = vi.fn();
    window.addEventListener(SCOPE_PICKER_OPEN, opened);
    await list({
      data: [],
      error: new Error(
        "Tauri command 'list_pods' failed: READ_DEADLINE: the cluster did not answer within 60 s"
      ),
    });

    expect(
      screen.getByText(/Reading pods in .* did not finish within 60 s/)
    ).toBeVisible();
    expect(screen.queryByText(/Could not read/)).not.toBeInTheDocument();

    await userEvent.click(
      screen.getByRole("button", { name: /Pick one namespace/ })
    );
    expect(opened).toHaveBeenCalledTimes(1);
    window.removeEventListener(SCOPE_PICKER_OPEN, opened);
  });

  /**
   * The eternal skeleton. Nothing here had a deadline on either side, so a
   * slow list was a shape that never stopped; past the threshold it has to
   * say what it is waiting for and what would make the wait shorter.
   */
  it("says what it is still reading once the wait is long enough to notice", async () => {
    vi.useFakeTimers();
    let resolve: (answer: Scoped<Item>) => void = () => {};
    const pending = new Promise<Scoped<Item>>((done) => {
      resolve = done;
    });
    await draw(
      <ResourceList<Item>
        title="Pods"
        kind="Pod"
        columns={columns}
        emptyStateLabel="Pods"
        queryKey={["pods", "slow"]}
        queryFn={() => pending}
      />
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.queryByTestId("slow-read")).not.toBeInTheDocument();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(SLOW_READ_MS + 1000);
    });
    expect(screen.getByTestId("slow-read")).toHaveTextContent(
      /Still reading pods/
    );

    resolve({ rows: [{ name: "web", namespace: "default" }], unread: [] });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.queryByTestId("slow-read")).not.toBeInTheDocument();
  });

  /**
   * A slow first load said nothing until eight seconds. Fails if a skeleton
   * past three seconds does not say it is still reading, or says it at once.
   */
  it("says in a quiet line that it is still reading after three seconds, not before", async () => {
    vi.useFakeTimers();
    await draw(
      <ResourceList<Item>
        title="Persistent Volumes"
        kind="PersistentVolume"
        columns={columns}
        emptyStateLabel="Persistent Volumes"
        queryKey={["pvs", "slow"]}
        queryFn={() => new Promise<Scoped<Item>>(() => {})}
      />
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(screen.getByTestId("reading-list")).toBeEmptyDOMElement();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(NOTICE_READ_MS);
    });
    expect(screen.getByTestId("reading-list")).toHaveTextContent(
      /Still reading persistent volumes/
    );
    expect(screen.queryByTestId("slow-read")).not.toBeInTheDocument();
  });

  /**
   * "Still reading persistent volumes in any namespace" named a scope a
   * cluster-scoped kind does not have. Fails if the line says "in" anything
   * for a kind without a namespace, or drops it for a namespaced one.
   */
  it("names no scope while reading a cluster-scoped kind, and names it for a namespaced one", async () => {
    vi.useFakeTimers();
    const reading = (kind: string, label: string) => (
      <ResourceList<Item>
        title={label}
        kind={kind as never}
        columns={columns}
        emptyStateLabel={label}
        queryKey={["scope-words", kind]}
        queryFn={() => new Promise<Scoped<Item>>(() => {})}
      />
    );
    const { unmount } = await draw(
      reading("PersistentVolume", "Persistent Volumes")
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(NOTICE_READ_MS);
    });
    expect(screen.getByTestId("reading-list")).toHaveTextContent(
      /^Still reading persistent volumes$/
    );
    unmount();
    await draw(reading("Pod", "Pods"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(NOTICE_READ_MS);
    });
    expect(screen.getByTestId("reading-list")).toHaveTextContent(
      /Still reading pods in /
    );
  });

  /**
   * Three things the deadline screen used to get wrong at once: a count of
   * zero in the header, directly above the sentence saying the read did not
   * finish; the `READ_DEADLINE:` wire marker printed at the reader in
   * English under a sentence that already said it in their language; and a
   * Retry wired to the disabled placeholder query, which writes `[]` under
   * a key the page never reads.
   */
  it("says nothing it could not know when the read ran out of time", async () => {
    const retried = vi.fn();
    await draw(
      <ResourceList<Item>
        title="Pods"
        kind="Pod"
        columns={columns}
        emptyStateLabel="Pods"
        data={[]}
        error={
          new Error("READ_DEADLINE: the cluster did not answer within 60 s")
        }
        onRetry={retried}
      />
    );

    expect(screen.getByText(/did not finish within/)).toBeInTheDocument();
    expect(document.body.textContent).not.toContain("READ_DEADLINE:");
    expect(screen.queryByText("0")).toBeNull();

    await userEvent.click(
      screen.getByRole("button", { name: "Try the read again" })
    );
    expect(retried).toHaveBeenCalledTimes(1);
  });

  /**
   * The pages this was built for do not own the read. Pods, every workload
   * list and CRDs hand their rows in as `data`, which disables the internal
   * query — so a wait read off that query is a wait nobody is having, and
   * the block never appears on precisely the lists big enough to need it.
   * The caller says when it started waiting, the way it already says
   * `slowed`.
   */
  it("says what it is still reading when the rows come from the caller", async () => {
    vi.useFakeTimers();
    const startedAt = Date.now();
    await draw(
      <ResourceList<Item>
        title="Pods"
        kind="Pod"
        columns={columns}
        emptyStateLabel="Pods"
        data={undefined}
        isLoading
        waitingSince={startedAt}
      />
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.queryByTestId("slow-read")).not.toBeInTheDocument();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(SLOW_READ_MS + 1000);
    });
    expect(screen.getByTestId("slow-read")).toHaveTextContent(
      /Still reading pods/
    );
  });

  /**
   * A caller with rows of its own that has no clock for the wait handed in
   * `null`, and the three-second line never came. Fails if the list does not
   * time its own skeleton when the caller's clock is null.
   */
  it("says it is still reading after three seconds when the caller has no clock", async () => {
    vi.useFakeTimers();
    await draw(
      <ResourceList<Item>
        title="Persistent Volumes"
        kind="PersistentVolume"
        columns={columns}
        emptyStateLabel="Persistent Volumes"
        data={undefined}
        isLoading
        waitingSince={null}
      />
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(NOTICE_READ_MS + 1000);
    });
    expect(screen.getByTestId("reading-list")).toHaveTextContent(
      /Still reading persistent volumes/
    );
  });

  /**
   * The reading line was still missing at 3 s, because it waited
   * for the next tick of a one-second clock. Fails if the line is later than
   * the deadline by more than a timer's slack, or if a list of unknown length
   * draws more than three skeleton rows.
   */
  it("says it is still reading the moment three seconds are up, over three skeleton rows", async () => {
    vi.useFakeTimers();
    await draw(
      <ResourceList<Item>
        title="Persistent Volumes"
        kind="PersistentVolume"
        columns={columns}
        emptyStateLabel="Persistent Volumes"
        queryKey={["pvs", "exact"]}
        queryFn={() => new Promise<Scoped<Item>>(() => {})}
      />
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(NOTICE_READ_MS - 50);
    });
    expect(screen.getByTestId("reading-list")).toBeEmptyDOMElement();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(screen.getByTestId("reading-list")).toHaveTextContent(
      /Still reading persistent volumes/
    );
    expect(screen.getAllByTestId("skeleton-row")).toHaveLength(3);
  });

  /**
   * The reading line sat in the flow above the skeleton and the real table
   * landed 24 px higher. Fails if the line takes any height in the flow.
   */
  it("keeps the reading line out of the flow so the table does not jump on arrival", async () => {
    vi.useFakeTimers();
    await draw(
      <ResourceList<Item>
        title="Persistent Volumes"
        kind="PersistentVolume"
        columns={columns}
        emptyStateLabel="Persistent Volumes"
        queryKey={["pvs", "flow"]}
        queryFn={() => new Promise<Scoped<Item>>(() => {})}
      />
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(NOTICE_READ_MS + 1000);
    });
    const line = screen.getByTestId("reading-list");
    expect(line).toHaveClass("h-0", "relative");
    expect(line.firstElementChild).toHaveClass("absolute");
  });
});

describe("what a list hands to Share", () => {
  /** The list as Share collects it, with the read in whatever state the props say. */
  async function collected(props: {
    data?: Item[];
    error?: Error | null;
    unread?: UnreadNamespace[];
  }): Promise<PlacedSection[]> {
    let collect: (() => PlacedSection[]) | null = null;
    function Probe() {
      collect = useScreenSections();
      return null;
    }
    await draw(
      <ScreenShareProvider>
        <ResourceList<Item>
          title="Pods"
          kind="Pod"
          columns={columns}
          emptyStateLabel="Pods"
          {...props}
        />
        <Probe />
      </ScreenShareProvider>
    );
    return collect!();
  }

  /**
   * Refused outright, the list has no table and registered nothing; the
   * file had no sections and still said everything was read.
   */
  it("says the list could not be read when the read failed", async () => {
    const [section] = await collected({
      data: [],
      error: new Error("pods is forbidden: RBAC"),
    });
    expect(section.unread).toMatch(/forbidden/);
  });

  /**
   * Two of three namespaces answered: the page names the third and drops
   * the total, and the file wrote the rows it had as the whole list.
   */
  it("draws the rows it has and names the namespace that did not answer", async () => {
    const [section] = await collected({
      data: [{ name: "web-1", namespace: "shop" }],
      unread: [{ namespace: "team-c", code: "Forbidden", message: "denied" }],
    });
    expect(section.partial).toMatch(/team-c/);
    expect(section.count).toBeNull();
  });

  it("gives the whole count when every namespace answered", async () => {
    const [section] = await collected({
      data: [{ name: "web-1", namespace: "shop" }],
    });
    expect(section.partial ?? null).toBeNull();
    expect(section.count).toBe(1);
  });

  /**
   * A tab on two namespaces named neither in the file's header, and their
   * pods read as the pods of the cluster; Nodes, which no namespace
   * narrows, must still name none. Fails if a list stops telling Share
   * every namespace it read, or names one over a cluster-scoped kind.
   */
  it("tells Share the namespaces it read, and none for a kind no namespace narrows", async () => {
    store.state.namespaceScope = ["shop", "web"];
    try {
      const pods = await draw(
        <ResourceList<Item>
          title="Pods"
          kind="Pod"
          columns={columns}
          emptyStateLabel="Pods"
          data={[]}
        />
      );
      expect(screen.getByTestId("shared-scope")).toHaveTextContent(
        '["shop","web"]'
      );
      pods.unmount();
      await draw(
        <ResourceList<Item>
          title="Nodes"
          kind="Node"
          columns={columns}
          emptyStateLabel="Nodes"
          data={[]}
        />
      );
      expect(screen.getByTestId("shared-scope")).toHaveTextContent("null");
    } finally {
      store.state.namespaceScope = [];
    }
  });

  /**
   * The API server stopped answering at 14:05; the list kept its rows and
   * said so, and the file made at 14:25 listed them under "Captured 14:25"
   * with everything read. Fails if a list holding rows from a failed
   * re-read tells Share nothing of it.
   */
  it("says the rows are from the last read that answered when a re-read failed", async () => {
    let said: (() => string[]) | null = null;
    function Probe() {
      said = useScreenCaveats();
      return null;
    }
    await draw(
      <ScreenShareProvider>
        <ResourceList<Item>
          title="Pods"
          kind="Pod"
          columns={columns}
          emptyStateLabel="Pods"
          data={[{ name: "web-1", namespace: "shop" }]}
          error={new Error("502 Bad Gateway")}
          dataUpdatedAt={Date.UTC(2026, 10, 12, 14, 5)}
        />
        <Probe />
      </ScreenShareProvider>
    );
    expect(said!()).toEqual([
      expect.stringMatching(
        /^Could not read pods when this was made.*2026-11-12 14:05 UTC.*502 Bad Gateway/
      ),
    ]);
  });
});

describe("what a list is of", () => {
  /**
   * Lena had nowhere to learn what a Pod was. Every typed list now says, and
   * links the page Kubernetes keeps about it; fails if the sentence or the
   * link goes, or the link stops leaving the app through the host.
   */
  it("says what the kind is and links its Kubernetes page", async () => {
    const user = userEvent.setup();
    await list({ data: [] });
    expect(
      screen.getByText(/A Pod is one running copy of an app/)
    ).toBeVisible();
    const more = screen.getByRole("link", { name: /Learn more/ });
    expect(more).toHaveAttribute(
      "href",
      "https://kubernetes.io/docs/concepts/workloads/pods/"
    );
    await user.click(more);
    expect(openExternal).toHaveBeenCalledWith(
      "https://kubernetes.io/docs/concepts/workloads/pods/",
      "kubernetes.io",
      expect.any(Function)
    );
  });

  /** A list of something the registry cannot name keeps the caller's own line. */
  it("keeps a caller's description over the kind's", async () => {
    await draw(
      <ResourceList<Item>
        title="Applications"
        kind={null}
        description="applications.argoproj.io"
        columns={columns}
        emptyStateLabel="Applications"
        data={[]}
      />
    );
    expect(screen.getByText("applications.argoproj.io")).toBeVisible();
    expect(screen.queryByRole("link", { name: /Learn more/ })).toBeNull();
  });
});

describe("a list a link to another kind's list landed on", () => {
  /**
   * ReplicaSet in API resources opened the Deployments list with no word of
   * why. Fails if the list stops saying ReplicaSets have none of their own
   * and where each one is, or says it on a list it did not send the reader to.
   */
  it("says why and where on the Deployments list only", async () => {
    const deployments = (
      <ResourceList<Item>
        title="Deployments"
        kind="Deployment"
        columns={columns}
        emptyStateLabel="Deployments"
        data={[]}
      />
    );
    await renderWithRouter(deployments, {
      at: "/c/prod/deployments?listOf=replicasets",
      route: "/c/$cluster/$",
    });
    expect(
      screen.getByText(/ReplicaSets have no list of their own/)
    ).toHaveTextContent(
      "Each ReplicaSet is on the Revisions tab of the Deployment that owns it."
    );

    await renderWithRouter(deployments, {
      at: "/c/prod/deployments",
      route: "/c/$cluster/$",
    });
    await renderWithRouter(
      <ResourceList<Item>
        title="Pods"
        kind="Pod"
        columns={columns}
        emptyStateLabel="Pods"
        data={[]}
      />,
      { at: "/c/prod/pods?listOf=replicasets", route: "/c/$cluster/$" }
    );
    expect(
      screen.getAllByText(/ReplicaSets have no list of their own/)
    ).toHaveLength(1);
  });
});

describe("a list a link narrowed to the rows it named", () => {
  /**
   * Dana's "3 Pods" from Needs attention opened every pod in the namespace.
   * Fails if `?names=` stops narrowing the rows, the banner stops saying how
   * many and how many are not here, or Show all stops being offered.
   */
  it("shows only the named rows, says one is gone, and offers all of them back", async () => {
    await renderWithRouter(
      <ResourceList<Item>
        title="Pods"
        kind="Pod"
        columns={columns}
        emptyStateLabel="Pods"
        data={[
          { name: "api-1", namespace: "shop" },
          { name: "api-2", namespace: "shop" },
          { name: "web-1", namespace: "shop" },
        ]}
      />,
      {
        at: "/c/prod/pods?names=shop%2Fapi-1,shop%2Fapi-2,shop%2Fgone-1",
        route: "/c/$cluster/$",
      }
    );
    expect(screen.getByText("api-1")).toBeInTheDocument();
    expect(screen.getByText("api-2")).toBeInTheDocument();
    expect(screen.queryByText("web-1")).toBeNull();
    expect(
      screen.getByText(
        "Showing only the 3 rows the Overview listed as needing attention."
      )
    ).toBeInTheDocument();
    expect(
      screen.getByText("1 of them is not in this list now.")
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Show all" })).toBeVisible();
  });

  const NAMED = "/c/prod/pods?names=shop%2Fapi-1,shop%2Fapi-2,shop%2Fgone-1";
  const pods = (props: Partial<ComponentProps<typeof ResourceList<Item>>>) =>
    renderWithRouter(
      <ResourceList<Item>
        title="Pods"
        kind="Pod"
        columns={columns}
        emptyStateLabel="Pods"
        {...props}
      />,
      { at: NAMED, route: "/c/$cluster/$" }
    );
  const GONE = /not in this list now/;

  /**
   * "Not in this list now" reads as fixed or deleted, and a list nobody was
   * allowed to read holds no evidence of either. Fails if a refused read
   * counts every named row as gone.
   */
  it("does not call the named rows gone from a list that was refused", async () => {
    await pods({ data: [], error: new Error("pods is forbidden: RBAC") });
    expect(
      screen.getByText("3 of them are not among the rows that could be read.")
    ).toBeInTheDocument();
    expect(screen.queryByText(GONE)).toBeNull();
  });

  /** A named row may be in the namespace that was not read, or past the cap. Fails if either is counted as gone. */
  it.each([
    [
      "one namespace unread",
      { unread: [{ namespace: "pay", code: "READ_DEADLINE", message: "" }] },
    ],
    ["cut at the server's cap", { more: true }],
  ])("does not call a named row gone from a list with %s", async (_, part) => {
    await pods({
      data: [
        { name: "api-1", namespace: "shop" },
        { name: "api-2", namespace: "shop" },
      ],
      ...part,
    });
    expect(
      screen.getByText("1 of them is not among the rows that could be read.")
    ).toBeInTheDocument();
    expect(screen.queryByText(GONE)).toBeNull();
  });

  /**
   * The banner says the rows are only the ones a link named; the shared
   * file listed three of forty pods as "Pods 3". Fails if the list stops
   * telling Share how its rows were narrowed.
   */
  it("says in what it hands Share that the rows are only the named ones", async () => {
    let collect: (() => PlacedSection[]) | null = null;
    function Probe() {
      collect = useScreenSections();
      return null;
    }
    await renderWithRouter(
      <ScreenShareProvider>
        <ResourceList<Item>
          title="Pods"
          kind="Pod"
          columns={columns}
          emptyStateLabel="Pods"
          narrowed="Pods matching app=web in shop"
          data={[
            { name: "api-1", namespace: "shop" },
            { name: "web-1", namespace: "shop" },
          ]}
        />
        <Probe />
      </ScreenShareProvider>,
      { at: "/c/prod/pods?names=shop%2Fapi-1", route: "/c/$cluster/$" }
    );
    expect(collect!()[0].caption).toBe(
      "Pods matching app=web in shop Showing only the 1 row the Overview listed as needing attention."
    );
  });
});

describe("a refusal remembered from an earlier visit", () => {
  const refusal = () =>
    Object.assign(new Error("pods is forbidden: RBAC"), {
      code: "PERMISSION_DENIED",
    });
  /**
   * A query client holding the list as a return to the page finds it: rows
   * read twenty minutes ago, then refused seven minutes ago. A query with no
   * rows drops its error when asked again, and has nothing to say this about.
   */
  const refusedEarlier = (queryKey: string[]) => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    client
      .getQueryCache()
      .build(client, { queryKey })
      .setState({
        status: "error",
        data: { rows: [{ name: "api-1", namespace: "shop" }], unread: [] },
        dataUpdatedAt: Date.now() - 20 * 60_000,
        error: refusal(),
        errorUpdatedAt: Date.now() - 7 * 60_000,
        fetchStatus: "idle",
      });
    return client;
  };
  const visit = (queryKey: string[], client: QueryClient) =>
    draw(
      <ResourceList<Item>
        title="Pods"
        kind="Pod"
        columns={columns}
        emptyStateLabel="Pods"
        queryKey={queryKey}
        queryFn={() => new Promise<Scoped<Item>>(() => {})}
      />,
      client
    );

  /**
   * Back on Pods six minutes after a 403 cleared, the page drew the old
   * refusal with a "refused" pill and no age while it asked again. Fails if
   * a refusal being asked again is not dated, or not said to be asked again.
   */
  it("dates the refusal and says it is asked again until the answer lands", async () => {
    const queryKey = ["pods-remembered"];
    await visit(queryKey, refusedEarlier(queryKey));

    expect(
      await screen.findByText("Refused 7m ago; asking the cluster again.")
    ).toBeVisible();
    expect(screen.getByText("refused")).toBeVisible();
    expect(screen.getByText("7m ago")).toBeVisible();
  });

  /**
   * The sidebar said "Pods 99" from a read after the refusal, while the page
   * beside it said the list was refused. Fails if a refusal older than the
   * sidebar's answer is drawn while the list is asked again.
   */
  it("draws no refusal the sidebar has read past while it asks again", async () => {
    store.state.currentContext = "prod";
    const queryKey = ["pods-outlived"];
    const client = refusedEarlier(queryKey);
    client.setQueryData(
      queryKeys.clusterOverview("prod", []),
      { counts: { pods: 99 } },
      { updatedAt: Date.now() - 60_000 }
    );
    try {
      await visit(queryKey, client);
      expect(screen.queryByText(/refused/i)).toBeNull();
      expect(screen.queryByTestId("unread-list")).toBeNull();
      expect(screen.queryByText("api-1")).toBeNull();
    } finally {
      store.state.currentContext = null;
    }
  });
});

describe("the namespaces a refused list offers instead", () => {
  const refusedAcross = async (listed: () => Promise<unknown>) => {
    store.state.currentContext = "prod";
    store.state.contexts = [{ name: "prod", namespace: "team-checkout" }];
    useNamespaceRecencyStore.setState({ recent: named({ prod: ["all"] }) });
    const asked = vi
      .spyOn(commands, "checkListAccess")
      .mockImplementation(async (queries) =>
        queries.map((query) => ({ resource: query.resource, allowed: true }))
      );
    const names = vi
      .spyOn(commands, "listNamespaces")
      .mockImplementation(listed as never);
    await list({ data: [], error: new Error("pods is forbidden: RBAC") });
    return () => {
      asked.mockRestore();
      names.mockRestore();
      useNamespaceRecencyStore.setState({ recent: named() });
      store.state.currentContext = null;
      store.state.contexts = [];
    };
  };

  /**
   * "You can list them in all, argocd" offered a namespace typed earlier that
   * the cluster does not have. Fails if a recent name the namespace list
   * lacks is offered as a way out.
   */
  it("offers only namespaces the cluster's list has", async () => {
    const done = await refusedAcross(async () => [namespace("team-checkout")]);
    try {
      expect(
        await screen.findByText("You can list them in team-checkout.")
      ).toBeVisible();
      expect(screen.queryByText(/\ball\b/)).toBeNull();
    } finally {
      done();
    }
  });

  /** Fails if names the namespace list could not check are offered as if they were checked. */
  it("says the names went unchecked when the namespace list could not be read", async () => {
    const done = await refusedAcross(async () => {
      throw new Error("etcdserver: request timed out");
    });
    try {
      expect(
        await screen.findByText(
          "You can list them in team-checkout, all, if those exist: the list of namespaces could not be read to check."
        )
      ).toBeVisible();
    } finally {
      done();
    }
  });
});
