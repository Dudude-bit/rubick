import type {
  ContextInfo,
  RecentItem,
  SearchFailureKind,
  SearchHit,
} from "@/generated/types";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("@/lib/commands", () => ({
  commands: {
    connectCluster: vi.fn(async (context: string) => ({ context })),
    focusCluster: vi.fn(async () => null),
    releaseClusters: vi.fn(async () => []),
    listApiCatalog: vi.fn(async () => ({
      entries: [
        {
          group: "",
          version: "v1",
          kind: "Pod",
          plural: "pods",
          namespaced: true,
          verbs: ["list"],
        },
        {
          group: "scheduling.k8s.io",
          version: "v1",
          kind: "PriorityClass",
          plural: "priorityclasses",
          namespaced: false,
          verbs: ["list"],
        },
      ],
      unread: [],
    })),
    getRecentItems: vi.fn(async () => []),
    addRecentItem: vi.fn(async () => undefined),
    saveClusterPreferences: vi.fn(async () => undefined),
  },
}));

const search = vi.hoisted(() => ({
  searching: false,
  truncated: false,
  status: "done",
  options: {} as UseResourceSearchOptions,
  cold: [] as string[],
  failed: [] as string[],
  interruption: null as "retrying" | "failed" | null,
  searched: [] as { kind: string; group: string; plural: string }[],
  loading: [] as { kind: string; group: string; plural: string }[],
  unreadable: [] as {
    kind: string;
    group: string;
    plural: string;
    reason: SearchFailureKind;
    message: string;
    namespaces: string[];
  }[],
  hits: [] as SearchHit[],
}));

vi.mock("./useResourceSearch", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./useResourceSearch")>()),
  useResourceSearch: (options: UseResourceSearchOptions) => {
    search.options = options;
    return {
      key: JSON.stringify(options),
      interruption: search.interruption,
      hits: search.hits,
      clusters: [
        ...new Set([
          "k3d-dev",
          ...search.hits.map((h) => h.context),
          ...search.cold,
          ...search.failed,
        ]),
      ].map((context) => ({
        context,
        status: search.cold.includes(context)
          ? "skipped"
          : search.failed.includes(context)
            ? "failed"
            : search.status,
        reason: search.cold.includes(context) ? "not-connected" : null,
        message:
          search.status === "failed" ? search.unreadable[0]?.message : null,
        matched: search.hits.filter((h) => h.context === context).length,
        truncated: search.truncated,
        searched: search.searched,
        unreadable: search.unreadable,
        loading: search.loading,
      })),
      isSearching: search.searching,
      error: null,
    };
  },
}));

const objectActions = vi.hoisted(() => ({
  run: vi.fn(),
  asked: [] as { kind: string; name: string }[],
}));

vi.mock("../-object/useObjectActions", async () => {
  const { createElement } = await import("react");
  const { RefreshCw, Trash2 } = await import("lucide-react");
  return {
    useObjectActions: (options: { kind: string; name: string }) => {
      objectActions.asked.push(options);
      return {
        plan: {
          inline: [{ id: "restart", label: "Restart", icon: RefreshCw }],
          menu: [{ id: "delete", label: "Delete", icon: Trash2, danger: true }],
        },
        busy: {},
        run: objectActions.run,
        dialogs: createElement(
          "div",
          { "data-testid": "object-dialogs" },
          options.name
        ),
      };
    },
  };
});

const fetchObject = vi.hoisted(() =>
  vi.fn(async () => ({ uid: "selected", ownerReferences: [] }))
);

vi.mock("../-peek/peek-sources", () => ({
  peekQueryKey: (target: { kind: string; name: string }) => [
    "detail",
    target.kind,
    target.name,
  ],
  resolveSource: () => ({ fetch: fetchObject }),
}));

import { catalogQuery } from "../-object/served";
import type { UseResourceSearchOptions } from "./useResourceSearch";
import { CommandPalette } from "./CommandPalette";
import { useScopeTabs } from "./useScopeTabs";
import { commands } from "@/lib/commands";
import { credentialsRenewed } from "@/lib/credentials";
import { hrefOf, objectLink } from "@/lib/links";
import { renderWithRouter } from "@/test/render";
import { useClusterStore } from "@/stores/clusterStore";
import { useScopeTabStore } from "@/stores/scopeTabStore";

const hit = (over: Partial<(typeof search.hits)[number]> = {}) => ({
  context: "k3d-dev",
  kind: "Pod",
  group: "",
  plural: "pods",
  name: "burst-demo",
  uid: "selected",
  namespace: "k8s-gui-test",
  ...over,
});

async function open(query: string) {
  await renderWithRouter(<CommandPalette />, {
    at: "/c/k3d-dev",
    route: "/c/$cluster/$",
  });
  window.dispatchEvent(new Event("command-palette-open"));
  await userEvent.type(await screen.findByRole("combobox"), query);
}

/**
 * The palette used to build a detail URL for every hit it was handed. A kind
 * the router serves no detail route for — a Namespace — then produced a path
 * that matches no branch inside the layout route, and choosing it blanked the
 * whole shell. A namespace is not a page here; it is the scope pages are read
 * under, which is what the row has to offer instead.
 */
describe("the command palette's hits", () => {
  beforeEach(() => {
    search.hits = [];
    search.cold = [];
    search.failed = [];
    search.interruption = null;
    search.unreadable = [];
    search.searched = [{ kind: "Pod", group: "", plural: "pods" }];
    search.loading = [];
    search.searching = false;
    search.truncated = false;
    search.status = "done";
    useClusterStore.setState({
      contexts: [],
      currentContext: "k3d-dev",
      currentNamespace: "",
      namespaceScope: [],
      isConnected: true,
    });
    useScopeTabStore.setState({
      tabs: [
        {
          id: "palette",
          context: "k3d-dev",
          namespace: "",
          href: "/c/k3d-dev",
          missing: false,
        },
      ],
      activeId: "palette",
      pendingHref: null,
    });
  });

  const contexts = (...names: string[]) =>
    names.map((name) => ({ name }) as ContextInfo);

  /** A retry may repeat a request but never grant permission to log in to another cluster. */
  it("remembers only explicit connection choices during one all-clusters search", async () => {
    search.cold = ["stage", "qa"];
    search.failed = ["prod"];
    useClusterStore.setState({
      contexts: contexts("k3d-dev", "stage", "qa", "prod"),
    });
    await open("!*{Enter}marco");
    expect(search.options.connectContexts).toEqual([]);
    await userEvent.click(
      screen.getByRole("option", { name: /stage.*to search it/ })
    );
    expect(search.options.connectContexts).toEqual(["stage"]);
    expect(search.options.contexts).toEqual(["k3d-dev", "stage", "qa", "prod"]);
    await userEvent.click(screen.getByRole("option", { name: /prod.*retry/ }));
    expect(search.options.connectContexts).toEqual(["stage"]);
    await userEvent.click(
      screen.getByRole("option", { name: /qa.*to search it/ })
    );
    expect(search.options.connectContexts).toEqual(["stage", "qa"]);
    await userEvent.keyboard("x");
    expect(search.options.connectContexts).toEqual(["stage", "qa"]);
    await userEvent.keyboard("{Escape}");
    window.dispatchEvent(new Event("command-palette-open"));
    await userEvent.type(await screen.findByRole("combobox"), "!*{Enter}marco");
    expect(search.options.connectContexts).toEqual([]);
  });

  /** More narrows this search, including the decision to connect to that cluster only. */
  it.each(["stage", "k3d-dev"])(
    "keeps the same search when showing more on %s",
    async (context) => {
      search.cold = ["stage", "qa"];
      useClusterStore.setState({
        contexts: contexts("k3d-dev", "stage", "qa"),
      });
      await open("!*{Enter}marco");
      for (const target of ["qa", "stage"]) {
        await userEvent.click(
          screen.getByRole("option", {
            name: new RegExp(target + ".*to search it"),
          })
        );
      }
      const session = search.options.session;
      expect(search.options.connectContexts).toEqual(["qa", "stage"]);
      search.cold = [];
      search.hits = Array.from({ length: 7 }, (_, index) =>
        hit({ context, name: "marco-" + index, uid: "uid-" + index })
      );
      refreshResults();
      await userEvent.click(
        await screen.findByRole("option", { name: /2 more on this cluster/ })
      );
      expect(search.options.contexts).toEqual([context]);
      expect(search.options.connectContexts).toEqual(
        context === "stage" ? ["stage"] : []
      );
      expect(search.options.session).toBe(session);
      expect(search.options.attempt).toBe(2);
      expect(
        await screen.findByRole("option", { name: /marco-6/ })
      ).toBeVisible();
    }
  );

  /** A replacement stream cannot inherit a promise to open a hit from an interrupted stream. */
  it("cancels a kept Enter on interruption and offers a manual retry after a second loss", async () => {
    await queueSearch();
    search.interruption = "retrying";
    refreshResults(false);
    expect(screen.queryByText(/Enter is kept/)).toBeNull();
    expect(screen.getByText(/Reading the results again/)).toBeInTheDocument();
    search.interruption = "failed";
    refreshResults();
    expect(
      screen.getByText(/Search results were interrupted/)
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole("option", { name: /Retry/ }));
    expect(search.options.attempt).toBe(1);
    search.interruption = null;
    search.hits = [hit({ name: "marco" })];
    refreshResults();
    expect(useScopeTabStore.getState().tabs).toHaveLength(1);
  });

  /** A local API link is ready immediately, before a Service with the same name. */
  it.each([true, false])(
    "waits on automatic navigation and restores it without an exact object (exact %s)",
    async (exact) => {
      search.status = "searching";
      search.searching = true;
      await open("api");
      const id = screen
        .getByRole("combobox")
        .getAttribute("aria-activedescendant")!;
      expect(id).toContain("nav:");
      await userEvent.keyboard("{Control>}{Enter}{/Control}");
      expect(useScopeTabStore.getState().tabs).toHaveLength(1);
      search.hits = [
        hit({
          kind: "Service",
          plural: "services",
          name: exact ? "api" : "api-7",
          namespace: "shop",
        }),
      ];
      refreshResults();
      await waitFor(() =>
        expect(useScopeTabStore.getState().tabs).toHaveLength(2)
      );
      expect(useScopeTabStore.getState().tabs[1].href).toMatch(
        exact ? /services.*shop.*api$/ : /audit$/
      );
    }
  );

  /** Arrows have named the destination, so continuing to wait would ignore the reader. */
  it("keeps explicit navigation available while the cluster searches", async () => {
    search.status = "searching";
    search.searching = true;
    await open("api");
    await userEvent.keyboard("{ArrowDown}{Control>}{Enter}{/Control}");
    expect(useScopeTabStore.getState().tabs).toHaveLength(2);
  });

  /** A whole kind is an immediate destination even when the catalogue also offers shortcuts. */
  it("opens a whole kind without waiting for the name search", async () => {
    search.status = "searching";
    search.searching = true;
    await open("pods");
    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    expect(useScopeTabStore.getState().tabs[1].href).toMatch(/pods$/);
  });

  /** Whichever namespace answered first, neither cause may be hidden by the cluster summary. */
  it.each([false, true])(
    "shows both failures when no namespace could be read (reverse %s)",
    async (reverse) => {
      search.status = "failed";
      search.searched = [];
      search.unreadable = [
        {
          kind: "Pod",
          group: "",
          plural: "pods",
          reason: "forbidden",
          message: "403",
          namespaces: ["lab"],
        },
        {
          kind: "Pod",
          group: "",
          plural: "pods",
          reason: "other",
          message: "503",
          namespaces: ["prod"],
        },
      ];
      if (reverse) search.unreadable.reverse();
      await open("marco");
      const retry = screen.getByRole("option", { name: /retry/ });
      expect(retry).toHaveAttribute(
        "title",
        "Refused in lab: Pod\nPod in prod: 503"
      );
      await userEvent.click(retry);
      expect(search.options.attempt).toBe(1);
    }
  );

  /** A pinned summary outside the list cannot cover the last visible option or label another cluster. */
  it("pins coverage for the selected cluster outside the results scroller", async () => {
    useClusterStore.setState({ contexts: contexts("k3d-dev", "prod") });
    search.hits = [
      hit({ name: "marco" }),
      hit({ context: "prod", name: "marco-2" }),
    ];
    await open("!*{Enter}marco");
    const pinned = () => document.querySelector("[data-pinned]");
    expect(pinned()).not.toBeNull();
    expect(screen.getByRole("listbox")).not.toContainElement(
      pinned() as HTMLElement
    );
    expect(pinned()).toHaveTextContent("k3d-dev");
    await userEvent.keyboard("{ArrowDown}");
    expect(pinned()).toHaveTextContent("prod");
    expect(pinned()).not.toHaveTextContent("k3d-dev");
  });

  /** Moving the old summary above a hovered hit made a click open its neighbour. */
  it("keeps every cluster summary out of the hit list as the pointer crosses groups", async () => {
    useClusterStore.setState({ contexts: contexts("k3d-dev", "prod") });
    search.hits = [
      hit({ name: "marco-1" }),
      hit({ context: "prod", name: "marco-2" }),
    ];
    await open("!*{Enter}marco");
    const first = screen.getByRole("option", { name: /marco-1/ });
    const second = screen.getByRole("option", { name: /marco-2/ });
    fireEvent.pointerMove(first, { clientX: 48, clientY: 26 });
    fireEvent.pointerMove(second, { clientX: 49, clientY: 80 });
    expect(second).toHaveAttribute("aria-selected", "true");
    expect(document.querySelector("[data-pinned]")).toHaveTextContent("prod");
    const summaries = screen.getAllByText(/^Names searched in/);
    expect(summaries).toHaveLength(2);
    for (const summary of summaries) {
      expect(screen.getByRole("listbox")).not.toContainElement(summary);
    }
    fireEvent.click(second, { metaKey: true });
    expect(useScopeTabStore.getState().tabs.at(-1)?.href).toBe(
      "/c/prod/pods/k8s-gui-test/marco-2"
    );
  });

  const recent = (name: string): RecentItem => ({
    name,
    kind: "Pod",
    context: "k3d-dev",
    namespace: "shop",
    timestamp: 1,
  });

  /** The slow read from a previous opening must not replace the new history. */
  it("keeps only the current opening's recent objects", async () => {
    let finish!: (items: RecentItem[]) => void;
    vi.mocked(commands.getRecentItems)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          })
      )
      .mockResolvedValueOnce([recent("newer")]);
    await renderWithRouter(<CommandPalette />, {
      at: "/c/k3d-dev",
      route: "/c/$cluster/$",
    });
    window.dispatchEvent(new Event("command-palette-open"));
    await screen.findByRole("combobox");
    await userEvent.keyboard("{Escape}");
    window.dispatchEvent(new Event("command-palette-open"));
    await screen.findByRole("link", { name: "Pod newer" });
    await act(async () => finish([recent("older")]));
    expect(screen.queryByRole("link", { name: "Pod older" })).toBeNull();
    expect(screen.getByRole("link", { name: "Pod newer" })).toBeInTheDocument();
  });

  /** A failed history read is distinct from empty history and cannot leave stale links active. */
  it("hides old recent objects while reloading and reports a history failure", async () => {
    let fail!: (error: Error) => void;
    vi.mocked(commands.getRecentItems)
      .mockResolvedValueOnce([recent("old")])
      .mockImplementationOnce(
        () =>
          new Promise((_, reject) => {
            fail = reject;
          })
      );
    await renderWithRouter(<CommandPalette />, {
      at: "/c/k3d-dev",
      route: "/c/$cluster/$",
    });
    window.dispatchEvent(new Event("command-palette-open"));
    await screen.findByRole("link", { name: "Pod old" });
    await userEvent.keyboard("{Escape}");
    window.dispatchEvent(new Event("command-palette-open"));
    await screen.findByRole("combobox");
    expect(screen.queryByRole("link", { name: "Pod old" })).toBeNull();
    await act(async () => fail(new Error("history unavailable")));
    expect(
      await screen.findByText(/Could not read recent objects/)
    ).toBeInTheDocument();
  });

  /** Both initial and background catalogue failures must be visible and retire old kind links. */
  it.each([false, true])(
    "distinguishes unavailable resource discovery from a successful empty catalogue (cached %s)",
    async (cached) => {
      if (!cached)
        vi.mocked(commands.listApiCatalog).mockRejectedValueOnce(
          new Error("discovery refused")
        );
      const { client } = await renderWithRouter(<CommandPalette />, {
        at: "/c/k3d-dev",
        route: "/c/$cluster/$",
      });
      window.dispatchEvent(new Event("command-palette-open"));
      await userEvent.type(
        await screen.findByRole("combobox"),
        "priorityclass"
      );
      if (cached) {
        await screen.findByText("PriorityClass");
        vi.mocked(commands.listApiCatalog).mockRejectedValueOnce(
          new Error("discovery refused")
        );
        await act(async () => {
          await client.invalidateQueries({ queryKey: catalogQuery().queryKey });
        });
      }
      expect(
        await screen.findByText(
          cached
            ? /Could not refresh resource kinds/
            : /Could not read resource kinds/
        )
      ).toBeInTheDocument();
      expect(screen.queryByText("PriorityClass")).toBeNull();
      vi.mocked(commands.listApiCatalog).mockResolvedValueOnce({
        entries: [],
        unread: [],
      });
      await act(async () => {
        await client.invalidateQueries({ queryKey: catalogQuery().queryKey });
      });
      await waitFor(() =>
        expect(
          screen.queryByText(/Could not (read|refresh) resource kinds/)
        ).toBeNull()
      );
    }
  );

  it("points the window at a namespace instead of opening a page for it", async () => {
    search.hits = [
      hit({
        kind: "Namespace",
        plural: "namespaces",
        name: "kube-system",
        namespace: null,
      }),
    ];
    await open("kube-system");
    await userEvent.click(await screen.findByText("scope to it"));
    expect(useClusterStore.getState().currentNamespace).toBe("kube-system");
    // No second window's worth of tab, and nowhere new: the reader keeps the
    // page they were on, now read under that scope.
    expect(useScopeTabStore.getState().tabs).toHaveLength(1);
  });

  it("opens a namespace in a tab already scoped to it", async () => {
    search.hits = [
      hit({
        kind: "Namespace",
        plural: "namespaces",
        name: "kube-system",
        namespace: null,
      }),
    ];
    await open("kube-system");
    fireEvent.click(await screen.findByText("scope to it"), { ctrlKey: true });
    const { tabs, activeId } = useScopeTabStore.getState();
    expect(tabs).toHaveLength(2);
    expect(tabs[1]).toMatchObject({ namespace: "kube-system" });
    expect(activeId).toBe("palette");
    expect(useClusterStore.getState().currentNamespace).toBe("");
  });

  /**
   * Issue #178: opening a hit in a background tab closed the palette, so a
   * reader wanting three pods open typed the search three times. Would
   * break if the background arm went back to closing.
   */
  it("stays open after opening a hit in a background tab", async () => {
    search.hits = [
      hit({ kind: "Pod", name: "api-web", namespace: "shop" }),
      hit({ kind: "Pod", name: "api-worker", namespace: "shop" }),
    ];
    await open("api");
    fireEvent.click(await screen.findByText(/api-web/), { ctrlKey: true });
    expect(useScopeTabStore.getState().tabs).toHaveLength(2);
    expect(screen.getByRole("combobox")).toBeInTheDocument();
    fireEvent.click(screen.getByText(/api-worker/), { ctrlKey: true });
    expect(useScopeTabStore.getState().tabs).toHaveLength(3);
    expect(useScopeTabStore.getState().activeId).toBe("palette");
  });

  /** The cluster's row said "1 match" in green over a refused Services
   *  list; the unread kinds are part of its answer. */
  it("names the kinds a cluster could not read beside its matches", async () => {
    search.hits = [hit()];
    search.unreadable = [
      {
        kind: "Service",
        group: "",
        plural: "services",
        reason: "forbidden",
        message: "services is forbidden",
        namespaces: [],
      },
    ];
    await open("burst-demo");
    expect(
      await screen.findByText(/1 kind refused wherever asked: Service/)
    ).toBeInTheDocument();
  });

  /** A ServiceAccount named marco was found and then dropped for having no page of its own. */
  it("offers a kind with no page of its own, to open on the generic page", async () => {
    search.hits = [
      hit({
        kind: "ServiceAccount",
        plural: "serviceaccounts",
        name: "marco",
        namespace: "team-checkout",
      }),
    ];
    await open("marco");
    expect(await screen.findByText("marco")).toBeInTheDocument();
    expect(screen.queryByText(/Nothing matches/)).toBeNull();
  });

  /**
   * Marco's Ctrl+K said the refused kinds three times: on the cluster's
   * line, as "13 kinds refused" and again under "no object matches", and
   * the first ran off the dialog mid-word. Fails if they are named twice or
   * the line is not cut with its full list on hover.
   */
  it("names the kinds it could not read once, cut to the row, whole on hover", async () => {
    const refused = [
      "DaemonSet",
      "PodDisruptionBudget",
      "NetworkPolicy",
      "Role",
      "RoleBinding",
      "ClusterRole",
      "ClusterRoleBinding",
    ];
    search.unreadable = refused.map((kind) => ({
      kind,
      group: "",
      plural: `${kind.toLowerCase()}s`,
      reason: "forbidden",
      message: `${kind.toLowerCase()}s is forbidden`,
      namespaces: [],
    }));
    await open("access");
    const line = await screen.findByText(
      /7 kinds refused wherever asked: ClusterRole, ClusterRoleBinding, DaemonSet/
    );
    expect(line).toHaveClass("truncate");
    expect(line).toHaveAttribute(
      "title",
      `The cluster refused your account: ${[...refused].sort().join(", ")}`
    );
    expect(document.body.textContent?.split("PodDisruptionBudget").length).toBe(
      2
    );
    expect(screen.getAllByText(/kinds? refused/)).toEqual([line]);
  });

  /**
   * Marco's hover carried one 403 sentence per kind and ran past the bottom
   * of a 900px screen. Fails if refusals stop sharing one line, a failure
   * that is not a refusal loses its own words, or a timeout is counted as
   * refused beside the lock.
   */
  it("says every refusal on one hover line and keeps other failures' words", async () => {
    search.unreadable = [
      ...["DaemonSet", "Role", "Lease", "Node"].map((kind) => ({
        kind,
        group: "",
        plural: `${kind.toLowerCase()}s`,
        reason: "forbidden" as const,
        message: `${kind.toLowerCase()}s is forbidden: User "marco" cannot list resource`,
        namespaces: [],
      })),
      {
        kind: "Widget",
        group: "demo.example.com",
        plural: "widgets",
        reason: "timeout" as const,
        message: "request timed out",
        namespaces: [],
      },
    ];
    await open("access");
    const line = await screen.findByText(
      /4 kinds refused wherever asked, 1 kind could not be read wherever asked: DaemonSet/
    );
    expect(line.getAttribute("title")?.split("\n")).toEqual([
      "The cluster refused your account: DaemonSet, Lease, Node, Role",
      "Widget: request timed out",
    ]);
  });

  /**
   * Marco's two namespaces: Pod and Job were refused in team-blind only and
   * read in team-checkout, and the hover called them refused outright. Fails
   * if a refusal does not name the namespaces that refused it, or one read
   * across the cluster gains a namespace it was never asked in.
   */
  it("names the namespaces each refusal came from on hover", async () => {
    const refusal = (kind: string, namespaces: string[]) => ({
      kind,
      group: "",
      plural: `${kind.toLowerCase()}s`,
      reason: "forbidden" as const,
      message: `${kind.toLowerCase()}s is forbidden`,
      namespaces,
    });
    search.unreadable = [
      refusal("Pod", ["team-blind"]),
      refusal("Job", ["team-blind"]),
      refusal("Secret", ["team-blind", "team-checkout"]),
      refusal("Node", []),
    ];
    await open("ledger");
    const line = await screen.findByText(
      /3 kinds refused wherever asked, 1 kind refused in some namespaces/
    );
    expect(line.getAttribute("title")?.split("\n")).toEqual([
      "Refused in team-blind: Job, Pod",
      "The cluster refused your account: Node",
      "Refused in team-blind, team-checkout: Secret",
    ]);
  });

  /**
   * The refused kinds and the ones still loading are the two parts of the
   * answer a reader must not mistake for "none": each wears its own tone.
   */
  it("draws refused kinds in the warning tone and loading ones as loading", async () => {
    search.unreadable = [
      {
        kind: "ServiceAccount",
        group: "",
        plural: "serviceaccounts",
        reason: "forbidden",
        message: "serviceaccounts is forbidden",
        namespaces: [],
      },
    ];
    search.loading = [
      { kind: "Widget", group: "demo.example.com", plural: "widgets" },
    ];
    search.status = "searching";
    search.searching = true;
    await open("marco");
    expect(
      (await screen.findByText("1 kind still loading")).closest("span")
    ).toHaveClass("text-info");
    search.loading = [];
    refreshResults();
    const refused = await screen.findByText(
      /1 kind refused wherever asked: ServiceAccount/
    );
    expect(refused.parentElement).toHaveClass("text-warn");
    expect(refused).toHaveAttribute(
      "title",
      "The cluster refused your account: ServiceAccount"
    );
    expect(
      screen.getByText("Names searched in 1 of 2 kinds served")
    ).toBeInTheDocument();
  });

  /**
   * The coverage line was cut mid-glyph at the bottom of the results. Fails
   * if the line that closes the results stops being pinned to the scroller's
   * bottom edge.
   */
  it("pins the coverage line to the bottom of the results", async () => {
    await open("marco");
    const line = await screen.findByText(/^Names searched in/);
    expect(line.closest("[data-pinned]")).toHaveClass("sticky");
  });

  /**
   * Marco's Ctrl+K said "Names searched in 15 kinds", "47 kinds not
   * searched" and "7 kinds cannot be listed", 69 kinds beside API resources'
   * 82, and named the refused ones without a count. Fails unless the
   * searched count names the kinds served and the refused line counts its
   * kinds, so the parts add up to the whole.
   */
  it("says what each kind total counts, so the parts add up to the kinds served", async () => {
    search.searched = [{ kind: "Pod", group: "", plural: "pods" }];
    search.unreadable = [
      {
        kind: "PriorityClass",
        group: "scheduling.k8s.io",
        plural: "priorityclasses",
        reason: "forbidden",
        message: "priorityclasses is forbidden",
        namespaces: [],
      },
    ];
    await open("checkout");
    expect(
      await screen.findByText("Names searched in 1 of 2 kinds served")
    ).toBeInTheDocument();
    expect(
      screen.getByText(/1 kind refused wherever asked: PriorityClass/)
    ).toBeInTheDocument();
  });

  /**
   * Pods read in team-checkout and refused in team-blind were counted both as
   * searched and as could not read, so Marco's parts summed past the kinds
   * served. Fails if a kind read somewhere stops counting as searched once,
   * or the summary stops saying it was refused in some namespaces, or a kind
   * refused everywhere is not counted on the summary.
   */
  it("counts a kind refused in some namespaces once, as searched, and says so", async () => {
    search.searched = [{ kind: "Pod", group: "", plural: "pods" }];
    search.unreadable = [
      {
        kind: "Pod",
        group: "",
        plural: "pods",
        reason: "forbidden",
        message: "pods is forbidden",
        namespaces: ["team-blind"],
      },
      {
        kind: "PriorityClass",
        group: "scheduling.k8s.io",
        plural: "priorityclasses",
        reason: "forbidden",
        message: "priorityclasses is forbidden",
        namespaces: [],
      },
    ];
    await open("checkout");
    expect(
      await screen.findByText("Names searched in 1 of 2 kinds served")
    ).toBeInTheDocument();
    expect(
      screen.getByText("1 of them refused in some namespaces")
    ).toBeInTheDocument();
    expect(screen.getByText("1 kind refused wherever asked")).toHaveClass(
      "text-warn"
    );
  });

  /**
   * Marco's header said "could not read 22 kinds" beside a summary saying
   * "13 refused wherever asked" and "9 of them refused in some namespaces":
   * one fact, two counts. Fails if the header counts a kind read in one
   * namespace as one the cluster refused outright, or uses other words.
   */
  it("counts what it could not read in the summary's own words", async () => {
    search.searched = [{ kind: "Pod", group: "", plural: "pods" }];
    search.unreadable = [
      {
        kind: "Pod",
        group: "",
        plural: "pods",
        reason: "forbidden",
        message: "pods is forbidden",
        namespaces: ["team-blind"],
      },
      {
        kind: "PriorityClass",
        group: "scheduling.k8s.io",
        plural: "priorityclasses",
        reason: "forbidden",
        message: "priorityclasses is forbidden",
        namespaces: [],
      },
    ];
    await open("checkout");
    expect(
      await screen.findByText(
        /1 kind refused wherever asked, 1 kind refused in some namespaces: Pod, PriorityClass/
      )
    ).toBeInTheDocument();
    expect(screen.queryByText(/could not read/)).toBeNull();
  });

  /**
   * The kinds left out are one Enter away: the row asks for every kind the
   * cluster serves, and the request is what changes.
   */
  it("searches every served kind once the reader asks for the rest", async () => {
    await open("marco");
    expect(search.options.everything).toBe(false);
    await userEvent.click(await screen.findByText("Search 1 more kind too"));
    expect(search.options.everything).toBe(true);
    expect(screen.queryByText(/Search 1 more kind/)).toBeNull();
  });

  /**
   * Marco's tab over team-checkout and team-blind searched the whole cluster,
   * where every kind is refused, and said nothing had been searched. Fails if
   * a scope of several namespaces stops reaching the search as those
   * namespaces.
   */
  it("searches each namespace of a scope of several", async () => {
    useClusterStore.setState({
      namespaceScope: ["team-blind", "team-checkout"],
      currentNamespace: "",
    });
    await open("ledger");
    expect(search.options).toMatchObject({
      scope: ["team-blind", "team-checkout"],
    });
  });

  /**
   * Dana's shop tab answered "No object matches wd-demo" for a pod that lives
   * in lena-sandbox, with only a small chip saying where it looked. Fails if
   * the answer stops naming the namespace, or the one Enter that reads every
   * namespace stops changing the request.
   */
  it("names the namespace it searched and searches every namespace on one Enter", async () => {
    useClusterStore.setState({
      namespaceScope: ["shop"],
      currentNamespace: "shop",
    });
    await open("wd-demo");
    expect(search.options).toMatchObject({ scope: ["shop"] });
    expect(
      await screen.findByText(
        "No object in shop matches “wd-demo” in the 1 kind searched. 1 other kind was not searched."
      )
    ).toBeInTheDocument();

    search.hits = [hit({ name: "wd-demo", namespace: "lena-sandbox" })];
    await userEvent.click(screen.getByText("Search all namespaces"));

    expect(search.options).toMatchObject({ scope: null });
    expect(await screen.findByText("lena-sandbox")).toBeInTheDocument();
    expect(screen.getByText("All namespaces")).toBeInTheDocument();
    expect(screen.queryByText("Search all namespaces")).toBeNull();
  });

  function refreshResults(done = true) {
    search.status = done ? "done" : "searching";
    search.searching = !done;
    act(() =>
      useClusterStore.setState({
        contexts: [...useClusterStore.getState().contexts],
      })
    );
  }

  async function queueSearch() {
    search.status = "searching";
    search.searching = true;
    await open("marco");
    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    await screen.findByText(/Enter is kept/);
  }

  /** Reading a pasted alert replaces the search and must not navigate behind it. */
  it("cancels a kept Enter on pasting an alert", async () => {
    await queueSearch();
    const input = screen.getByRole("combobox");
    fireEvent.paste(input, {
      clipboardData: {
        getData: () =>
          "[FIRING:1] KubePodCrashLooping (shop critical)\nLabels:\n - alertname = KubePodCrashLooping\n - namespace = shop\n - pod = web-1",
      },
    });
    expect(input).toHaveAttribute("aria-expanded", "false");
    search.hits = [hit({ name: "marco" })];
    refreshResults();
    expect(useScopeTabStore.getState().tabs).toHaveLength(1);
    expect(input).toHaveAttribute("aria-expanded", "false");
  });

  /** A new search after an empty result needs its own confirmation. */
  it("expires Enter before an explicit search in other namespaces", async () => {
    useClusterStore.setState({
      currentNamespace: "shop",
      namespaceScope: ["shop"],
    });
    search.searched = [];
    await queueSearch();
    refreshResults();
    search.hits = [hit({ name: "marco", namespace: "lab" })];
    await userEvent.click(await screen.findByText("Search all namespaces"));
    await screen.findByText("lab");
    expect(useScopeTabStore.getState().tabs).toHaveLength(1);
  });

  /** The namespace picker can also change outside the palette while the user waits. */
  it("never transfers a pending Enter to a new scope", async () => {
    await queueSearch();
    act(() =>
      useClusterStore.setState({
        currentNamespace: "lab",
        namespaceScope: ["lab"],
      })
    );
    search.hits = [hit({ name: "marco", namespace: "lab" })];
    refreshResults();
    expect(
      screen.getByRole("combobox").getAttribute("aria-activedescendant")
    ).toContain("/lab/marco");
    expect(useScopeTabStore.getState().tabs).toHaveLength(1);
  });

  /** The page action registry can answer after Enter was pressed for an object name. */
  it("never runs a page action that became available after Enter", async () => {
    objectActions.asked = [];
    search.searching = true;
    search.status = "searching";
    objectActions.run.mockClear();
    let finish!: () => void;
    fetchObject.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => resolve({ uid: "selected", ownerReferences: [] });
        })
    );
    await renderWithRouter(<CommandPalette />, {
      at: "/c/k3d-dev/pods/shop/burst-demo",
      route: "/c/$cluster/pods/$namespace/$name",
    });
    window.dispatchEvent(new Event("command-palette-open"));
    await userEvent.type(await screen.findByRole("combobox"), "restart{Enter}");
    await screen.findByText(/Enter is kept/);
    await act(async () => {
      finish();
    });
    await waitFor(() => expect(objectActions.asked.length).toBeGreaterThan(0));
    refreshResults();
    expect(objectActions.run).not.toHaveBeenCalled();
    expect(await screen.findByText("This object")).toBeInTheDocument();
  });

  /** The first streamed Pod may be displaced by an exact name from a slower kind. */
  it("waits for the final ranking before opening a queued hit", async () => {
    await queueSearch();
    search.hits = [hit({ name: "marco-7" })];
    refreshResults(false);
    expect(useScopeTabStore.getState().tabs).toHaveLength(1);
    search.hits = [
      ...search.hits,
      hit({ kind: "Service", plural: "services", name: "marco" }),
    ];
    refreshResults();
    await waitFor(() =>
      expect(useScopeTabStore.getState().tabs).toHaveLength(2)
    );
    expect(useScopeTabStore.getState().tabs[1].href).toMatch(
      /services.*marco$/
    );
  });

  /** Enter during a pending search also has to wait when a prefix is already showing. */
  it("does not open a provisional prefix while names are still arriving", async () => {
    search.searching = true;
    search.status = "searching";
    search.hits = [hit({ name: "marco-7" })];
    await open("marco");
    expect(
      screen.getByRole("combobox").getAttribute("aria-activedescendant")
    ).toContain("/marco-7");
    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    expect(useScopeTabStore.getState().tabs).toHaveLength(1);
    search.hits = [hit({ name: "marco" })];
    refreshResults();
    await waitFor(() =>
      expect(useScopeTabStore.getState().tabs[1]?.href).toMatch(/pods.*marco$/)
    );
  });

  /** The terminal loading set represents a timeout. No future event can fulfil Enter. */
  it("stops promising to open a timed out search and lets the reader retry", async () => {
    await queueSearch();
    search.loading = [
      { kind: "Widget", group: "demo.example", plural: "widgets" },
    ];
    refreshResults();
    expect(screen.queryByText(/Enter is kept/)).toBeNull();
    expect(screen.getByText("1 kind timed out")).toHaveClass("text-warn");
    expect(screen.getByRole("option", { name: /retry/ })).toBeInTheDocument();
    expect(search.options).toMatchObject({ attempt: 0 });
    await userEvent.click(screen.getByRole("option", { name: /retry/ }));
    expect(search.options).toMatchObject({ attempt: 1 });
    search.loading = [];
    search.hits = [hit({ name: "marco" })];
    refreshResults();
    expect(useScopeTabStore.getState().tabs).toHaveLength(1);
  });

  /** A retry is an option, but it must not take Enter away from a known match. */
  it("keeps the exact object selected beside a retryable timeout", async () => {
    search.loading = [
      { kind: "Widget", group: "demo.example", plural: "widgets" },
    ];
    search.hits = [hit({ name: "marco" })];
    await open("marco");
    expect(screen.getByRole("option", { name: /retry/ })).toBeInTheDocument();
    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    expect(useScopeTabStore.getState().tabs[1]?.href).toMatch(/pods.*marco$/);
  });

  /** A real match with no valid address must not get a reassuring success mark. */
  it("warns when a match exists but has no usable address", async () => {
    search.hits = [hit({ name: "marco", namespace: null })];
    await open("marco");
    expect(
      await screen.findByText(/cannot be opened here/)
    ).toBeInTheDocument();
    expect(screen.getByText("1 match")).toHaveClass("text-warn");
  });

  /** A background credential renewal also replaces the client behind a context name. */
  it("dismisses the selected action on credential renewal", async () => {
    search.hits = [hit()];
    await open("burst");
    await userEvent.keyboard("{Tab}");
    await screen.findByText("Delete");
    act(() => credentialsRenewed());
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.queryByText("Delete")).toBeNull();
  });

  /** A user who has started moving through the results is choosing the row themselves. */
  it("withdraws the automatic open once the reader moves the highlight", async () => {
    await queueSearch();
    search.hits = [hit({ name: "marco-a" }), hit({ name: "marco-b" })];
    refreshResults(false);
    await userEvent.keyboard("{ArrowDown}");
    refreshResults();
    expect(useScopeTabStore.getState().tabs).toHaveLength(1);
    expect(
      screen.getByRole("combobox").getAttribute("aria-activedescendant")
    ).toContain("marco-b");
  });

  /** Cancelling a kept Enter used to pull the next hit under the pointer. */
  it("shows the pending Enter outside the list and cancels it on a deliberate hover", async () => {
    await queueSearch();
    search.hits = [hit({ name: "marco-a" }), hit({ name: "marco-b" })];
    refreshResults(false);
    const message = screen.getByText(/Enter is kept/);
    expect(screen.getByRole("listbox")).not.toContainElement(message);
    const [first, second] = screen.getAllByRole("option");
    fireEvent.pointerMove(first, { clientX: 54, clientY: 41 });
    fireEvent.pointerMove(second, { clientX: 54, clientY: 68 });
    expect(message).not.toBeInTheDocument();
    refreshResults();
    expect(useScopeTabStore.getState().tabs).toHaveLength(1);
    expect(second).toHaveAttribute("aria-selected", "true");
  });

  /** A final exact match can arrive between pointing at a prefix and pressing the mouse. */
  it("holds hits in place until the pointer leaves and still opens the pointed prefix", async () => {
    search.searching = true;
    search.status = "searching";
    search.hits = [hit({ name: "marco-a" }), hit({ name: "marco-b" })];
    await open("marco");
    const [first, second] = screen.getAllByRole("option");
    fireEvent.pointerMove(first, { clientX: 54, clientY: 41 });
    fireEvent.pointerMove(second, { clientX: 54, clientY: 68 });
    search.hits = [hit({ name: "marco" }), ...search.hits];
    refreshResults();
    expect(screen.getAllByRole("option")[1]).toBe(second);
    fireEvent.keyDown(screen.getByRole("combobox"), {
      key: "Meta",
      metaKey: true,
    });
    expect(screen.getByText(/shown when the pointer leaves/)).toBeVisible();
    expect(screen.getAllByRole("option")[1]).toBe(second);
    fireEvent.click(second, { metaKey: true });
    expect(useScopeTabStore.getState().tabs.at(-1)?.href).toMatch(/marco-b$/);
    fireEvent.pointerMove(screen.getByRole("combobox"));
    expect(screen.getAllByRole("option")[0].id).toMatch(/\/marco$/);
    expect(screen.queryByText(/shown when the pointer leaves/)).toBeNull();
  });

  /** A name in a held answer may already belong to a different object. */
  it("does not offer a held hit after its UID changes", async () => {
    search.hits = [hit({ name: "marco", uid: "first" })];
    await open("marco");
    const match = () => screen.getByRole("option", { name: /marco/ });
    fireEvent.pointerMove(match(), { clientX: 54, clientY: 41 });
    search.hits = [hit({ name: "marco", uid: "next" })];
    refreshResults();
    fireEvent.keyDown(screen.getByRole("combobox"), {
      key: "Control",
      ctrlKey: true,
    });
    const row = match();
    expect(row).toHaveAttribute("aria-disabled", "true");
    expect(row.querySelector("a")).toBeNull();
    fireEvent.click(row, { metaKey: true });
    expect(useScopeTabStore.getState().tabs).toHaveLength(1);
    fireEvent.pointerMove(screen.getByRole("combobox"));
    expect(match()).not.toHaveAttribute("aria-disabled");
    fireEvent.click(match(), { metaKey: true });
    expect(useScopeTabStore.getState().tabs.at(-1)?.href).toMatch(/\/marco$/);
  });

  /** A capped search can evict the pointed hit while Enter still belongs to that row. */
  it.each([false, true])(
    "does not transfer Enter from a withdrawn hit to its neighbour (still searching %s)",
    async (pending) => {
      search.status = "searching";
      search.searching = true;
      search.hits = [hit({ name: "marco-a" }), hit({ name: "marco-b" })];
      await open("marco");
      const [first, second] = screen.getAllByRole("option");
      fireEvent.pointerMove(first, { clientX: 56, clientY: 30 });
      fireEvent.pointerMove(second, { clientX: 56, clientY: 57 });
      expect(second).toHaveAttribute("aria-selected", "true");
      search.hits = [hit({ name: "marco" }), hit({ name: "marco-a" })];
      refreshResults(!pending);
      expect(screen.getByRole("option", { name: /marco-b/ })).toHaveAttribute(
        "aria-disabled",
        "true"
      );
      await userEvent.keyboard("{Control>}{Enter}{/Control}");
      if (pending) refreshResults();
      expect(useScopeTabStore.getState().tabs).toHaveLength(1);
      expect(screen.queryByText(/Enter is kept/)).toBeNull();
      await userEvent.keyboard("{ArrowDown}{Control>}{Enter}{/Control}");
      expect(useScopeTabStore.getState().tabs[1]?.href).toMatch(/marco-a$/);
    }
  );

  /** The name can stay put when the resource under a keyboard selection changes. */
  it.each(["gone", "replaced"])(
    "requires a new keyboard choice when the selected hit is %s",
    async (change) => {
      search.searching = true;
      search.status = "searching";
      const first = hit({ name: "marco-a", uid: "a" });
      const second = hit({ name: "marco-b", uid: "b" });
      search.hits = [first, second];
      await open("marco");
      await userEvent.keyboard("{ArrowDown}");
      expect(
        screen.getByRole("combobox").getAttribute("aria-activedescendant")
      ).toContain("marco-b");
      search.hits =
        change === "gone" ? [first] : [first, { ...second, uid: "new" }];
      refreshResults();
      await userEvent.keyboard("{Control>}{Enter}{/Control}");
      expect(useScopeTabStore.getState().tabs).toHaveLength(1);
      expect(screen.getByRole("status")).toHaveTextContent(
        /selected result changed/
      );
      await userEvent.keyboard("{ArrowDown}{Control>}{Enter}{/Control}");
      expect(useScopeTabStore.getState().tabs[1]?.href).toMatch(/marco-a$/);
    }
  );

  /** A selection can expire within its own search, never in a different scope. */
  it.each(["cluster", "namespace"])(
    "starts a fresh selection after the %s scope changes without typing",
    async (scope) => {
      useClusterStore.setState({ contexts: contexts("k3d-dev", "prod") });
      search.hits = [
        hit({ name: "marco-a" }),
        hit({
          name: "marco-b",
          context: scope === "cluster" ? "prod" : "k3d-dev",
        }),
      ];
      await open(scope === "cluster" ? "!*{Enter}marco" : "marco");
      const field = screen.getByRole("combobox");
      await userEvent.keyboard("{ArrowDown}");
      expect(field.getAttribute("aria-activedescendant")).toContain("marco-b");
      search.hits = [hit({ name: "marco", namespace: "lab" })];
      if (scope === "cluster") {
        await userEvent.click(screen.getByRole("button", { name: /^Drop / }));
      } else {
        act(() =>
          useClusterStore.setState({
            currentNamespace: "lab",
            namespaceScope: ["lab"],
          })
        );
      }
      expect(field).toHaveAttribute(
        "aria-activedescendant",
        expect.stringContaining("/lab/marco")
      );
      expect(screen.queryByText(/selected result changed/)).toBeNull();
      await userEvent.keyboard("{Control>}{Enter}{/Control}");
      expect(useScopeTabStore.getState().tabs[1]?.href).toMatch(
        /\/lab\/marco$/
      );
    }
  );

  /** A zero at a page cap says nothing about the next page. */
  it("marks a capped search as incomplete even with zero hits", async () => {
    search.truncated = true;
    await open("marco");
    expect(await screen.findByText("incomplete search")).toHaveClass(
      "text-warn"
    );
    expect(screen.queryByText(/0\+ matches|No object matches/)).toBeNull();
  });

  /** A mixed failure must not count the Pod twice or hide one of the reasons. */
  it("names the refused and unavailable namespaces together on a partly read kind", async () => {
    search.unreadable = [
      {
        kind: "Pod",
        group: "",
        plural: "pods",
        reason: "forbidden",
        message: "403",
        namespaces: ["lab"],
      },
      {
        kind: "Pod",
        group: "",
        plural: "pods",
        reason: "other",
        message: "503",
        namespaces: ["prod"],
      },
    ];
    await open("marco");
    const labels = await screen.findAllByTitle(
      /Refused in lab: Pod\s+Pod in prod: 503/
    );
    expect(labels).toHaveLength(2);
    expect(labels[0]).toHaveTextContent(
      "1 kind could not be read in some namespaces: Pod"
    );
    expect(labels[0]).not.toHaveTextContent("1 kind refused");
    expect(labels[1]).toHaveTextContent("1 of them");
  });

  /** The highlighted row, not only the ranking helper, decides where Enter goes. */
  it("opens an exact Service api ahead of the API navigation links", async () => {
    search.hits = [
      hit({
        name: "api",
        kind: "Service",
        plural: "services",
        namespace: "shop",
      }),
    ];
    await open("api");
    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    expect(useScopeTabStore.getState().tabs[1].href).toMatch(
      /services.*shop.*api$/
    );
  });

  /** Confirming an IME candidate is neither a pick nor an instruction for later. */
  it.each([{ isComposing: true }, { keyCode: 229 }])(
    "leaves Enter and arrows to the IME during composition $keyCode",
    async (ime) => {
      search.hits = [hit(), hit({ name: "burst-other" })];
      await open("burst");
      const input = screen.getByRole("combobox");
      const selected = input.getAttribute("aria-activedescendant");
      fireEvent.keyDown(input, { key: "ArrowDown", ...ime });
      expect(input).toHaveAttribute("aria-activedescendant", selected);
      fireEvent.keyDown(input, { key: "Enter", ctrlKey: true, ...ime });
      expect(useScopeTabStore.getState().tabs).toHaveLength(1);
      search.hits = [];
      refreshResults(false);
      fireEvent.keyDown(input, { key: "Enter", ctrlKey: true, ...ime });
      search.hits = [hit()];
      refreshResults();
      expect(useScopeTabStore.getState().tabs).toHaveLength(1);
    }
  );

  /** The browser switch-tab chord is not an invitation to show a hit's actions. */
  it("leaves Ctrl+Tab alone in both the search and its actions", async () => {
    search.hits = [hit()];
    await open("burst");
    const input = screen.getByRole("combobox");
    fireEvent.keyDown(input, { key: "Tab", ctrlKey: true });
    expect(input).toHaveValue("burst");
    expect(screen.queryByText("Delete")).toBeNull();
    fireEvent.keyDown(input, { key: "Tab" });
    await screen.findByText("Delete");
    fireEvent.keyDown(input, { key: "Tab", ctrlKey: true, shiftKey: true });
    expect(screen.getByText("Delete")).toBeInTheDocument();
  });

  /** Leaving a tab must remove its selected object even before the new client answers. */
  it.each(["Tab", "2"])(
    "closes the old search when Ctrl+%s switches clusters",
    async (key) => {
      function PaletteAndTabs() {
        useScopeTabs();
        return <CommandPalette />;
      }
      const dev = useScopeTabStore.getState().tabs[0];
      useScopeTabStore.setState({
        tabs: [
          dev,
          { ...dev, id: "prod", context: "k3d-prod", href: "/c/k3d-prod" },
        ],
      });
      search.hits = [hit()];
      await renderWithRouter(<PaletteAndTabs />, {
        at: "/c/k3d-dev",
        route: "/c/$cluster/$",
      });
      window.dispatchEvent(new Event("command-palette-open"));
      const input = await screen.findByRole("combobox");
      await userEvent.type(input, "burst");
      await screen.findByText("burst-demo");
      await act(async () => {
        fireEvent.keyDown(input, { key, ctrlKey: true });
      });
      expect(useScopeTabStore.getState().activeId).toBe("prod");
      expect(screen.queryByRole("combobox")).toBeNull();
      expect(screen.queryByText("burst-demo")).toBeNull();
      expect(screen.queryByText("Delete")).toBeNull();
      await userEvent.keyboard("{Enter}");
      expect(useScopeTabStore.getState().tabs).toHaveLength(2);
    }
  );

  /**
   * Enter pressed while names were still being read was dropped, and a
   * second Enter opened the match. Fails if the press is not kept and
   * acted on the first result once it arrives, or if the field says
   * nothing about the kept press.
   */
  it("keeps an Enter pressed before any name and opens the first match when it arrives", async () => {
    search.searching = true;
    search.status = "searching";
    await open("marco");
    await screen.findByText(/Still reading names for/);

    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    expect(await screen.findByText(/Enter is kept/)).toBeInTheDocument();
    expect(useScopeTabStore.getState().tabs).toHaveLength(1);

    search.hits = [hit({ name: "marco-1", namespace: "shop" })];
    search.searching = false;
    search.status = "done";
    act(() =>
      useClusterStore.setState({
        contexts: [...useClusterStore.getState().contexts],
      })
    );

    await waitFor(() =>
      expect(useScopeTabStore.getState().tabs).toHaveLength(2)
    );
  });

  /** A kept Enter must not open something the reader has since retyped away from. */
  it("forgets a kept Enter when the query changes", async () => {
    search.searching = true;
    search.status = "searching";
    await open("marco");
    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    await screen.findByText(/Enter is kept/);
    await userEvent.keyboard("x");
    expect(screen.queryByText(/Enter is kept/)).toBeNull();

    search.hits = [hit({ name: "marcox", namespace: "shop" })];
    search.searching = false;
    search.status = "done";
    act(() =>
      useClusterStore.setState({
        contexts: [...useClusterStore.getState().contexts],
      })
    );
    await screen.findByText(/marcox/);
    expect(useScopeTabStore.getState().tabs).toHaveLength(1);
  });

  /**
   * After a miss the highlight sat on "Search the other kinds too" and
   * stayed there for the next query, so Enter did not open the match. Fails
   * if the active row stops resetting to the best match when the text moves.
   */
  it("moves the highlight back to the best match when the query changes", async () => {
    search.hits = [];
    await open("zzzz");
    await screen.findByText("Search 1 more kind too");
    await userEvent.keyboard("{ArrowDown}");
    const field = screen.getByRole("combobox");
    expect(field.getAttribute("aria-activedescendant")).toMatch(/search-more/);

    search.hits = [hit({ name: "zzzzy", namespace: "shop" })];
    await userEvent.keyboard("y");
    await screen.findByText(/zzzzy/);
    expect(field.getAttribute("aria-activedescendant")).toMatch(/hit:/);
  });

  it("still opens the kinds it does have a page for", async () => {
    search.hits = [hit()];
    await open("burst-demo");
    expect(await screen.findByText(/burst-demo/)).toBeInTheDocument();
  });
});

/**
 * Dana's k9s habit had no home: the palette was object search only. A hit's
 * actions and the page's own object's are the object menu's registry, run
 * through the very hook and dialogs the peek uses.
 */
describe("the command palette's object actions", () => {
  beforeEach(() => {
    search.hits = [];
    search.cold = [];
    search.failed = [];
    search.interruption = null;
    search.unreadable = [];
    search.searched = [{ kind: "Pod", group: "", plural: "pods" }];
    search.loading = [];
    objectActions.run.mockClear();
    objectActions.asked = [];
    useClusterStore.setState({
      currentContext: "k3d-dev",
      currentNamespace: "",
      isConnected: true,
    });
  });

  /** Tab opens a hit's actions; Escape gives the search back as it was. */
  it("opens a highlighted hit's actions with Tab and goes back with Escape", async () => {
    search.hits = [hit()];
    await open("burst");
    await screen.findByText("burst-demo");
    await userEvent.keyboard("{Tab}");
    expect(await screen.findByText("Restart")).toBeInTheDocument();
    expect(screen.getByText("Copy name")).toBeInTheDocument();
    expect(objectActions.asked.at(-1)).toMatchObject({
      kind: "Pod",
      name: "burst-demo",
    });

    await userEvent.keyboard("{Escape}");
    expect(screen.getByRole("combobox")).toHaveValue("burst");
    expect(screen.queryByText("Restart")).toBeNull();
    expect(screen.getByText("burst-demo")).toBeInTheDocument();
  });

  /**
   * The footer drew a "⇥" that read as an arrow, and Right did nothing on a
   * Secret row three times out of three. Fails unless the footer names the
   * key in words and Right at the end of the query opens the actions too.
   */
  it("names Tab in the footer and opens actions with Right at the end of the query", async () => {
    search.hits = [hit()];
    await open("burst");
    await screen.findByText("burst-demo");
    expect(screen.getAllByText("Tab").length).toBeGreaterThan(0);
    expect(screen.queryByText("⇥")).toBeNull();

    const field = screen.getByRole("combobox") as HTMLInputElement;
    field.setSelectionRange(2, 2);
    fireEvent.keyDown(field, { key: "ArrowRight" });
    expect(screen.queryByText("Restart")).toBeNull();

    field.setSelectionRange(5, 5);
    fireEvent.keyDown(field, { key: "ArrowRight" });
    expect(await screen.findByText("Restart")).toBeInTheDocument();
  });

  /**
   * Rows that arrive or reflow under a resting pointer took the selection
   * from the keyboard. Fails if a row the pointer did not move over becomes
   * the selected one, or if a real move over a row does not select it.
   */
  it("moves the selection only when the pointer really moves", async () => {
    search.hits = [hit(), hit({ name: "burst-two" })];
    await open("burst");
    const first = (await screen.findByText("burst-demo")).closest(
      "[role=option]"
    ) as HTMLElement;
    const second = screen
      .getByText("burst-two")
      .closest("[role=option]") as HTMLElement;
    await userEvent.keyboard("{ArrowDown}");
    expect(second).toHaveAttribute("aria-selected", "true");

    fireEvent.mouseEnter(first);
    fireEvent.mouseOver(first);
    fireEvent.pointerMove(first, { clientX: 40, clientY: 60 });
    expect(second).toHaveAttribute("aria-selected", "true");

    fireEvent.pointerMove(first, { clientX: 42, clientY: 61 });
    expect(first).toHaveAttribute("aria-selected", "true");
  });

  /**
   * Marco's pointer rested on one row while the keyboard selected another and
   * both were lit, so Enter's target was a guess. The selection is the only
   * highlight; fails if a row paints its own hover tint again.
   */
  it("lights one row, the selected one, and leaves hover to the selection", async () => {
    search.hits = [hit(), hit({ name: "burst-two" })];
    await open("burst");
    await screen.findByText("burst-demo");
    const rows = screen.getAllByRole("option");
    expect(rows.length).toBeGreaterThan(1);
    for (const row of rows) expect(row.className).not.toMatch(/hover:bg-/);
  });

  /**
   * An action runs through the registry and its dialog outlives the
   * palette: closing the palette must not take the confirmation with it.
   */
  it("runs a registry action through the object menu's hook and keeps its dialog", async () => {
    search.hits = [hit()];
    await open("burst");
    await screen.findByText("burst-demo");
    await userEvent.keyboard("{Tab}");
    await screen.findByText("Delete");
    await userEvent.keyboard("del{Enter}");

    expect(objectActions.run).toHaveBeenCalledWith("delete");
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.getByTestId("object-dialogs")).toHaveTextContent(
      "burst-demo"
    );
  });

  /**
   * The host outlives the palette, and every action it runs goes to the
   * window's cluster: a Delete confirmed after Ctrl+Tab to prod deleted
   * prod's namesake. Fails if the host stays mounted once the window has
   * moved off the cluster its target lives in.
   */
  it("drops an action's dialog when the window moves to another cluster", async () => {
    search.hits = [hit()];
    await open("burst");
    await screen.findByText("burst-demo");
    await userEvent.keyboard("{Tab}");
    await screen.findByText("Delete");
    await userEvent.keyboard("del{Enter}");
    expect(screen.getByTestId("object-dialogs")).toBeInTheDocument();

    act(() => useClusterStore.setState({ currentContext: "k3d-prod" }));

    expect(screen.queryByTestId("object-dialogs")).toBeNull();
  });

  /**
   * A recent from staging linked to prod's namesake, so its right-click menu,
   * Open and Copy link all named the wrong object. Fails if a row from
   * another cluster links anywhere but that cluster.
   */
  it("links a recent from another cluster to that cluster", async () => {
    vi.mocked(commands.getRecentItems).mockResolvedValueOnce([
      {
        name: "api",
        namespace: "shop",
        kind: "Deployment",
        context: "k3d-stage",
        timestamp: 1,
      },
    ]);
    await renderWithRouter(<CommandPalette />, {
      at: "/c/k3d-dev",
      route: "/c/$cluster/$",
    });
    window.dispatchEvent(new Event("command-palette-open"));

    expect(
      await screen.findByRole("link", { name: "Deployment api" })
    ).toHaveAttribute("href", expect.stringMatching(/^\/c\/k3d-stage\//));
  });

  /**
   * A hit opens on the page of its own group, and was then remembered by its
   * kind's name alone. Knative makes a core Service beside every one of its
   * own, so "web · Service" came back from Recent as the core one; a
   * Certificate, which no built-in shares a name with, did not come back at
   * all. Fails if what is remembered of a hit opens anywhere but where the
   * hit opened, or if a built-in is remembered as anything but itself.
   */
  it.each([
    {
      of: "a custom namesake of a built-in",
      found: {
        kind: "Service",
        group: "serving.knative.dev",
        plural: "services",
      },
      crd: "services.serving.knative.dev",
    },
    {
      of: "a custom kind no built-in is named like",
      found: {
        kind: "Certificate",
        group: "cert-manager.io",
        plural: "certificates",
      },
      crd: "certificates.cert-manager.io",
    },
    {
      of: "a built-in kind",
      found: { kind: "Deployment", group: "apps", plural: "deployments" },
      crd: undefined,
    },
  ])(
    "remembers $of with where it is served, so Recent reopens the same object",
    async ({ found, crd }) => {
      vi.mocked(commands.addRecentItem).mockClear();
      search.hits = [hit({ ...found, name: "web", namespace: "shop" })];
      await open("web");
      const row = await screen.findByRole("link", {
        name: `${found.kind} web`,
      });
      const opened = row.getAttribute("href");

      await userEvent.keyboard("{Enter}");

      const remembered = vi.mocked(commands.addRecentItem).mock.calls[0][0];
      expect(remembered).toMatchObject({ name: "web", kind: found.kind });
      expect(remembered.crd).toBe(crd);
      const again = objectLink(remembered, { cluster: remembered.context });
      expect(again && hrefOf(again)).toBe(opened);
    }
  );

  /**
   * The row's name is a link of its own, for a middle click and the row's
   * menu, and it was built from the kind's name alone. Fails if a recent of
   * a custom kind is drawn as a link to the built-in of that name.
   */
  it("draws a recent of a custom kind as a link to its own page", async () => {
    vi.mocked(commands.getRecentItems).mockResolvedValueOnce([
      {
        name: "web",
        namespace: "shop",
        kind: "Service",
        crd: "services.serving.knative.dev",
        context: "k3d-dev",
        timestamp: 1,
      },
    ]);
    await renderWithRouter(<CommandPalette />, {
      at: "/c/k3d-dev",
      route: "/c/$cluster/$",
    });
    window.dispatchEvent(new Event("command-palette-open"));

    expect(
      await screen.findByRole("link", { name: "Service web" })
    ).toHaveAttribute(
      "href",
      expect.stringContaining("/services.serving.knative.dev/shop/web")
    );
  });

  /** The same for a search hit, which carries its cluster too. */
  it("links a hit from another cluster to that cluster", async () => {
    search.hits = [hit({ context: "k3d-stage" })];
    await open("burst");

    expect(
      await screen.findByRole("link", { name: "Pod burst-demo" })
    ).toHaveAttribute("href", expect.stringMatching(/^\/c\/k3d-stage\//));
  });

  /** The object's kind icon wrapped onto a line above its name. Fails if the two stop sharing one flex row. */
  it("keeps the page object's icon on the line of its name", async () => {
    await renderWithRouter(<CommandPalette />, {
      at: "/c/k3d-dev/pods/shop/burst-demo",
      route: "/c/$cluster/pods/$namespace/$name",
    });
    window.dispatchEvent(new Event("command-palette-open"));
    await screen.findByText("Actions on");
    const name = screen.getByTestId("resource-ref-name");
    expect(name.parentElement).toHaveClass("flex");
    expect(name.parentElement).toContainElement(
      screen.getByTestId("resource-ref-icon")
    );
  });

  /** On an object's page its own actions are one word away. */
  it("offers the page's own object, and finds its action by name", async () => {
    await renderWithRouter(<CommandPalette />, {
      at: "/c/k3d-dev/pods/shop/burst-demo",
      route: "/c/$cluster/pods/$namespace/$name",
    });
    window.dispatchEvent(new Event("command-palette-open"));
    expect(await screen.findByText("Actions on")).toBeInTheDocument();

    await userEvent.type(screen.getByRole("combobox"), "restart");
    expect(await screen.findByText("This object")).toBeInTheDocument();
    await userEvent.keyboard("{Enter}");
    expect(objectActions.run).toHaveBeenCalledWith("restart");
  });
});
