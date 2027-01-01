import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import type {
  ApiCatalog,
  CatalogEntry,
  ResourceTable,
  TableRow,
} from "@/generated/types";
import { SLOW_READ_MS } from "@/lib/read-deadline";
import { useClusterStore } from "@/stores/clusterStore";
import { useLocaleStore } from "@/stores/localeStore";
import { renderWithRouter } from "@/test/render";
import {
  ScreenShareProvider,
  useScreenSections,
} from "@/components/share/screen-share";
import type { PlacedSection } from "@/lib/report-parts";

const answers = vi.hoisted(() => ({
  catalog: (): Promise<ApiCatalog> =>
    Promise.resolve({ entries: [], unread: [] }),
  pages: [] as Array<string | null>,
  table: (cursor: string | null, group?: string): Promise<ResourceTable> => {
    void cursor;
    void group;
    return Promise.reject(new Error("no table"));
  },
}));

const shell = vi.hoisted(() => ({
  attention: null as { items: unknown[] } | null,
}));

vi.mock("@/hooks/useAttention", () => ({
  useAttention: () => shell.attention,
}));

vi.mock("@/lib/commands", () => ({
  commands: {
    forgetDiscovery: () => Promise.resolve(),
    listApiCatalog: () => answers.catalog(),
    listResourceTable: (
      _group: string,
      _plural: string,
      _scope: string[] | null,
      cursor: string | null
    ) => {
      answers.pages.push(cursor);
      return answers.table(cursor, _group);
    },
  },
}));

const { PrintedList } = await import("./PrintedList");

const LEASES: CatalogEntry = {
  group: "coordination.k8s.io",
  version: "v1",
  kind: "Lease",
  plural: "leases",
  namespaced: true,
  verbs: ["get", "list"],
  shortNames: [],
};

const lease = (name: string): TableRow => ({
  name,
  namespace: "kube-node-lease",
  uid: `uid-${name}`,
  createdAt: null,
  cells: [name, `holder-${name}`],
});

const table = (
  rows: TableRow[],
  cursor: string | null = null
): ResourceTable => ({
  columns: [
    {
      name: "Name",
      columnType: "string",
      format: "name",
      description: "",
      priority: 0,
    },
    {
      name: "Holder",
      columnType: "string",
      format: "",
      description: "",
      priority: 0,
    },
  ],
  rows,
  cursor,
  unread: [],
});

beforeEach(() => {
  shell.attention = null;
  answers.pages = [];
  answers.catalog = () => Promise.resolve({ entries: [LEASES], unread: [] });
  useClusterStore.setState({
    currentContext: "test",
    isConnected: true,
    namespaceScope: [],
  });
});

afterEach(() => {
  vi.useRealTimers();
});

const open = () =>
  renderWithRouter(<PrintedList resource="leases.coordination.k8s.io" />);

describe("a printed list moved to another kind", () => {
  /** Only known headings have translations. The server may choose any other name for its column. */
  it("prints a heading named constructor verbatim beside the row it describes", async () => {
    const page = table([lease("leader")]);
    page.columns[1].name = "constructor";
    answers.table = async () => page;
    await open();
    expect(await screen.findByText("holder-leader")).toBeVisible();
    expect(
      screen.getByRole("columnheader", { name: "constructor" })
    ).toBeVisible();
  });

  it("holds the name and namespace columns while the server is choosing its columns", async () => {
    answers.table = () => new Promise(() => {});
    await open();
    await waitFor(() => expect(answers.pages).toHaveLength(1));
    expect(screen.getByRole("columnheader", { name: "Name" })).toBeVisible();
    expect(
      screen.getByRole("columnheader", { name: /Namespace/ })
    ).toBeVisible();
    expect(
      screen.getAllByTestId("skeleton-row")[0].querySelectorAll("td").length
    ).toBeGreaterThanOrEqual(2);
  });

  /**
   * The route keeps the list mounted between two kinds, and the table held
   * the last answer while the next was read: the Leases stood under the
   * Widgets' title, each one a link, a peek and a Delete for a Widget of
   * its name. Fails if a row of the kind before is drawn while the next
   * kind is read.
   */
  it("draws no row of the kind before while the next kind is read", async () => {
    const widgets: CatalogEntry = {
      ...LEASES,
      group: "example.io",
      kind: "Widget",
      plural: "widgets",
    };
    answers.catalog = () =>
      Promise.resolve({ entries: [LEASES, widgets], unread: [] });
    answers.table = (_cursor, group) =>
      group === LEASES.group
        ? Promise.resolve(table([lease("node-1")]))
        : new Promise(() => {});
    const view = await open();
    expect(await screen.findByText("holder-node-1")).toBeInTheDocument();

    await view.rerender(<PrintedList resource="widgets.example.io" />);

    expect(screen.queryByText("holder-node-1")).toBeNull();
    expect(screen.queryByRole("link", { name: /node-1/ })).toBeNull();
  });
});

describe("a kind listed as the API server prints it", () => {
  /** The server's columns are the list; the name column leads to the object. */
  it("draws the printed cells and links each name to its object", async () => {
    answers.table = () => Promise.resolve(table([lease("node-1")]));
    await open();
    expect(await screen.findByText("holder-node-1")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Lease node-1" })).toHaveAttribute(
      "href",
      "/c/test/leases.coordination.k8s.io/kube-node-lease/node-1?view=own"
    );
  });

  /**
   * A printed column is a path into the object, and a source's address is
   * one: the shared file cut the token out of the cell and the list drew
   * it. Fails if the cell or its tooltip carries it.
   */
  it("draws a printed address without the credentials in it", async () => {
    const source = {
      ...lease("infra"),
      cells: [
        "infra",
        "https://ci:hunter2@git.example.com/acme/infra.git?access_token=s3cr3t-value",
      ],
    };
    answers.table = () => Promise.resolve(table([source]));
    await open();
    const cell = await screen.findByText(
      "https://…@git.example.com/acme/infra.git?access_token=…"
    );
    expect(cell).toHaveAttribute(
      "title",
      "https://…@git.example.com/acme/infra.git?access_token=…"
    );
  });

  /**
   * A wedged API group holds the catalogue for ten seconds, and the pane was
   * blank for all of them. Fails if a list whose kind discovery has not
   * named yet draws nothing, or never says what it is waiting for.
   */
  it("reads as a list still being read while discovery has not named its kind", async () => {
    vi.useFakeTimers();
    answers.catalog = () => new Promise(() => {});
    await open();
    expect(
      screen.getByRole("heading", { name: "leases.coordination.k8s.io" })
    ).toBeInTheDocument();
    expect(screen.queryByTestId("slow-read")).not.toBeInTheDocument();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(SLOW_READ_MS + 1000);
    });
    expect(screen.getByTestId("slow-read")).toHaveTextContent(
      "Still reading leases.coordination.k8s.io"
    );
    expect(
      screen.queryByRole("button", { name: "Pick one namespace" })
    ).toBeNull();
    expect(answers.pages).toEqual([]);
  });

  /**
   * Whether a dotted address is a CRD's is read before its list is, and the
   * pane was blank for that read too. Fails if a list still waiting for it
   * draws nothing, or already says what discovery made of the address.
   */
  it("reads as a list still being read while its address may yet be a CRD's", async () => {
    answers.catalog = () => Promise.resolve({ entries: [], unread: [] });
    const view = await renderWithRouter(
      <PrintedList resource="leases.coordination.k8s.io" reading />
    );
    // Long enough for the catalogue to have answered that it serves none.
    await act(() => new Promise((done) => setTimeout(done, 50)));
    expect(
      screen.getByRole("heading", { name: "leases.coordination.k8s.io" })
    ).toBeInTheDocument();
    expect(screen.queryByText(/serves no/)).toBeNull();

    view.unmount();
    await open();
    expect(await screen.findByText(/serves no/)).toBeInTheDocument();
  });

  /** A bare plural is another group's where the core group lacks it, as kubectl reads it. */
  it("lists a bare plural in the group discovery names", async () => {
    answers.catalog = () =>
      Promise.resolve({
        entries: [{ ...LEASES, group: "coordination.k8s.io" }],
        unread: [],
      });
    answers.table = () => Promise.resolve(table([lease("node-1")]));
    await renderWithRouter(<PrintedList resource="leases" />);
    expect(await screen.findByText("holder-node-1")).toBeInTheDocument();
    expect(screen.queryByText(/serves no/)).toBeNull();
  });

  /** Fails if a kind installed while its page says "serves no" stays unlisted with nothing to press. */
  it("lists a kind installed since it was found not served, once the read is asked again", async () => {
    answers.catalog = () => Promise.resolve({ entries: [], unread: [] });
    answers.table = () => Promise.resolve(table([lease("node-1")]));
    await open();
    expect(
      await screen.findByText(
        "This cluster serves no leases.coordination.k8s.io"
      )
    ).toBeInTheDocument();

    answers.catalog = () => Promise.resolve({ entries: [LEASES], unread: [] });
    fireEvent.click(screen.getByRole("button", { name: "Try the read again" }));

    expect(await screen.findByText("holder-node-1")).toBeInTheDocument();
  });

  /**
   * A list that stopped at a page boundary is not the whole kind: it says so
   * and reads on from the cursor it was handed.
   */
  it("says there is more and reads on from where the last page stopped", async () => {
    answers.table = (cursor) =>
      Promise.resolve(
        cursor === null
          ? table([lease("node-1")], "after-1")
          : table([lease("node-2")])
      );
    await open();
    fireEvent.click(await screen.findByRole("button", { name: "Show more" }));
    expect(await screen.findByText("holder-node-2")).toBeInTheDocument();
    expect(answers.pages).toContain("after-1");
    expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
  });

  /**
   * 200 of 412 ServiceAccounts were read: the header said 200 beside a
   * sidebar saying 412, the footer gave 200 as the total, a search for one
   * in a later namespace said nothing matches, and Share wrote 200 rows as
   * the whole list.
   */
  it("gives a list cut at a page no total, and a search or a report of it says so", async () => {
    let collect: (() => PlacedSection[]) | null = null;
    function Probe() {
      collect = useScreenSections();
      return null;
    }
    const draw = () =>
      renderWithRouter(
        <ScreenShareProvider>
          <PrintedList resource="leases.coordination.k8s.io" />
          <Probe />
        </ScreenShareProvider>
      );

    answers.table = () => Promise.resolve(table([lease("node-1")]));
    const whole = await draw();
    expect(await screen.findByText("holder-node-1")).toBeInTheDocument();
    expect(screen.getByTestId("section-count")).toHaveTextContent("1");
    expect(screen.getByText("1 Lease")).toBeInTheDocument();
    expect(collect!()[0]).toMatchObject({ count: 1, partial: null });
    whole.unmount();

    answers.table = () => Promise.resolve(table([lease("node-1")], "after-1"));
    await draw();
    expect(await screen.findByText("holder-node-1")).toBeInTheDocument();
    expect(screen.queryByTestId("section-count")).toBeNull();
    expect(
      screen.getByText("1 Lease, from the part of the list read so far")
    ).toBeInTheDocument();
    expect(collect!()[0]).toMatchObject({
      count: null,
      partial: "Showing the first 1. The cluster has more.",
    });

    fireEvent.change(screen.getByLabelText("Search..."), {
      target: { value: "node-2" },
    });
    expect(
      await screen.findByText(/^Only part of the list has been read/)
    ).toBeInTheDocument();
  });

  /**
   * The Access rows lead here, and a namespace-only reader is refused
   * ServiceAccounts cluster-wide. Fails if the refusal draws as no rows, or
   * as no permission at all when a namespace may still list them.
   */
  it("says a list the reader may not read is refused across the cluster, not empty", async () => {
    answers.catalog = () =>
      Promise.resolve({
        entries: [
          {
            ...LEASES,
            group: "",
            kind: "ServiceAccount",
            plural: "serviceaccounts",
          },
        ],
        unread: [],
      });
    answers.table = () =>
      Promise.reject({
        code: "PERMISSION_DENIED",
        message: "serviceaccounts is forbidden",
      });
    await renderWithRouter(<PrintedList resource="serviceaccounts" />);
    expect(
      await screen.findByText(/across the whole cluster was refused/)
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Choose a namespace" })
    ).toBeInTheDocument();
    expect(
      screen.getByText(/serviceaccounts is forbidden/)
    ).toBeInTheDocument();
    expect(screen.queryByText(/No resources of this type/)).toBeNull();
  });

  /** A kind without the list verb would otherwise read as an empty list. */
  it("says a kind that cannot be listed cannot be, rather than that it has none", async () => {
    answers.catalog = () =>
      Promise.resolve({
        entries: [{ ...LEASES, verbs: ["create"] }],
        unread: [],
      });
    await open();
    expect(
      await screen.findByText("leases.coordination.k8s.io cannot be listed")
    ).toBeInTheDocument();
    expect(answers.pages).toEqual([]);
  });
});

describe("an access kind on the generic list", () => {
  const SERVICE_ACCOUNTS: CatalogEntry = {
    ...LEASES,
    group: "",
    kind: "ServiceAccount",
    plural: "serviceaccounts",
  };
  const ROLE_BINDINGS: CatalogEntry = {
    ...LEASES,
    group: "rbac.authorization.k8s.io",
    kind: "RoleBinding",
    plural: "rolebindings",
  };
  const created = new Date(Date.now() - 2 * 3600_000).toISOString();
  const column = (name: string, description = "") => ({
    name,
    columnType: "string",
    format: name === "Name" ? "name" : "",
    description,
    priority: 0,
  });
  // What kube-apiserver's printers declare: Age is a "string" holding kubectl's duration.
  const AGE = column(
    "Age",
    "CreationTimestamp is a timestamp representing the server time when this object was created."
  );
  const row = (name: string, namespace: string, cells: string[]) => ({
    name,
    namespace,
    uid: `uid-${namespace}-${name}`,
    createdAt: created,
    cells,
  });
  const printed = (
    columns: ResourceTable["columns"],
    rows: TableRow[]
  ): ResourceTable => ({ columns, rows, cursor: null, unread: [] });

  async function inRussian(entry: CatalogEntry, answer: ResourceTable) {
    answers.catalog = () => Promise.resolve({ entries: [entry], unread: [] });
    answers.table = () => Promise.resolve(answer);
    useLocaleStore.setState({ choice: "ru" });
    const resource = [entry.plural, entry.group].filter(Boolean).join(".");
    await renderWithRouter(<PrintedList resource={resource} />);
  }

  afterEach(() => useLocaleStore.setState({ choice: null }));

  /** Only the two Event APIs count repeated occurrences. A CRD chooses its own Count. */
  it.each([
    ["", "Повторы"],
    ["events.k8s.io", "Повторы"],
    ["members.example.org", "Count"],
  ])("labels Count for the resource served by %s", async (group, heading) => {
    const entry = { ...LEASES, group, plural: "events", kind: "Event" };
    await inRussian(
      entry,
      printed(
        [column("Name"), { ...column("Count"), columnType: "integer" }],
        [row("delivery", "shop", ["delivery", "3"])]
      )
    );
    expect(
      await screen.findByRole("columnheader", { name: heading })
    ).toBeVisible();
  });

  /**
   * The page was headed by the raw plural, captioned each namespace "1 объект
   * serviceaccounts" under English headers, printed kubectl's "2h0m" and said
   * nothing of what the kind is. Fails if any of those comes back.
   */
  it("is named, counted and explained by its kind, in the reader's language", async () => {
    await inRussian(
      SERVICE_ACCOUNTS,
      printed(
        [column("Name"), AGE],
        [
          row("default", "lena-sandbox", ["default", "2h0m"]),
          row("builder", "lena-sandbox", ["builder", "2h0m"]),
          row("default", "team-checkout", ["default", "2h0m"]),
          row("builder", "team-checkout", ["builder", "2h0m"]),
        ]
      )
    );
    expect(await screen.findByText("4 объекта ServiceAccount")).toBeVisible();
    expect(screen.getAllByText("· 2 объекта ServiceAccount")).toHaveLength(2);
    expect(
      screen.getByRole("heading", { name: "ServiceAccounts" })
    ).toBeVisible();
    expect(screen.getByText(/учётную запись/)).toBeVisible();
    expect(screen.getByText("Подробнее")).toBeVisible();
    expect(screen.getByText("Имя")).toBeVisible();
    expect(screen.getByText("Возраст")).toBeVisible();
    expect(screen.getAllByText("2 ч")).toHaveLength(4);
    expect(screen.queryByText("2h0m")).toBeNull();
    expect(screen.queryByText(/serviceaccounts/)).toBeNull();
  });

  /**
   * RoleBindings printed "Role" in English above a Russian "Имя" and
   * "Возраст", and an empty cell drew a dash where the reader's word belongs.
   */
  it("names the RoleBinding's Role column and an empty cell in the reader's language", async () => {
    await inRussian(
      ROLE_BINDINGS,
      printed(
        [column("Name"), column("Role"), AGE],
        [
          row("demo", "lena-sandbox", ["demo", "Role/demo-reader", "2h0m"]),
          row("orphan", "lena-sandbox", ["orphan", "", "2h0m"]),
        ]
      )
    );
    expect(await screen.findByText("Role/demo-reader")).toBeVisible();
    expect(screen.getByText("Роль")).toBeVisible();
    expect(screen.getAllByText("2 ч")).toHaveLength(2);
    expect(screen.getByText("нет")).toBeVisible();
  });

  /**
   * Lena read Reference, Targets, MinPods, MaxPods and Replicas in English
   * beside a Russian "Имя" and "Возраст", and the Name cut to "h…" with the
   * peek open. Fails if those headers stay English, or the Name column can
   * be squeezed under the name its rows hold.
   */
  it("names an HPA's columns in the reader's language and keeps its names whole", async () => {
    const HPA: CatalogEntry = {
      ...LEASES,
      group: "autoscaling",
      kind: "HorizontalPodAutoscaler",
      plural: "horizontalpodautoscalers",
    };
    const number = (name: string) => ({
      ...column(name),
      columnType: "integer",
    });
    await inRussian(
      HPA,
      printed(
        [
          column("Name"),
          column("Reference"),
          column("Targets"),
          number("MinPods"),
          number("MaxPods"),
          number("Replicas"),
          AGE,
        ],
        [
          row("hello-web", "lena-sandbox", [
            "hello-web",
            "Deployment/hello-web",
            "cpu: <unknown>/50%",
            "1",
            "2",
            "1",
            "2h0m",
          ]),
        ]
      )
    );
    expect(await screen.findByText("Deployment/hello-web")).toBeVisible();
    for (const header of [
      "Масштабирует",
      "Цели",
      "Мин. подов",
      "Макс. подов",
      "Реплики",
    ])
      expect(screen.getByText(header)).toBeVisible();
    for (const english of ["Reference", "Targets", "MinPods", "Replicas"])
      expect(screen.queryByText(english)).toBeNull();
  });

  /**
   * The HPA's Targets read "cpu: <unknown>/80%, memory: <unknown>/80%", the
   * word kubectl prints for a metric it could not read, as if it were a value.
   * Fails if the word is drawn as text instead of the could-not-look mark, or
   * if the whole printed text stops being the hover.
   */
  it("draws an HPA metric the cluster printed as <unknown> with the could-not-look mark", async () => {
    const HPA: CatalogEntry = {
      ...LEASES,
      group: "autoscaling",
      kind: "HorizontalPodAutoscaler",
      plural: "horizontalpodautoscalers",
    };
    await inRussian(
      HPA,
      printed(
        [column("Name"), column("Targets")],
        [
          row("hello-web", "lena-sandbox", [
            "hello-web",
            "cpu: <unknown>/80%, memory: <unknown>/80%",
          ]),
        ]
      )
    );
    expect(await screen.findByText("hello-web")).toBeVisible();
    expect(screen.getAllByRole("img", { name: /<unknown>/ })).toHaveLength(2);
    expect(
      document.querySelector(
        '[title="cpu: <unknown>/80%, memory: <unknown>/80%"]'
      )
    ).not.toBeNull();
  });

  /**
   * The api HPA was FailedGetScale on the Overview and "1 problem" in the
   * status bar while its own row in the HPA list said nothing. Fails if a
   * printed list's row does not carry the problem the shell counts against
   * its object, or carries another object's.
   */
  it("marks the row of an object the shell counts a problem against", async () => {
    const HPA: CatalogEntry = {
      ...LEASES,
      group: "autoscaling",
      kind: "HorizontalPodAutoscaler",
      plural: "horizontalpodautoscalers",
    };
    const self = {
      kind: "HorizontalPodAutoscaler",
      name: "hello-web",
      namespace: "lena-sandbox",
    };
    shell.attention = {
      items: [
        {
          ...self,
          key: "hpa",
          tone: "warn",
          reason: "FailedGetScale",
          detail: null,
          since: null,
          restarts: null,
          foldedPods: null,
          replaced: false,
          opens: self,
        },
      ],
    };
    await inRussian(
      HPA,
      printed(
        [column("Name"), column("Reference")],
        [
          row("hello-web", "lena-sandbox", [
            "hello-web",
            "Deployment/hello-web",
          ]),
          row("other", "lena-sandbox", ["other", "Deployment/other"]),
        ]
      )
    );
    const marked = await screen.findByTitle("FailedGetScale");
    expect(marked).toHaveAttribute("data-problem", "warn");
    expect(marked).toHaveTextContent("hello-web");
    expect(document.querySelectorAll("[data-problem]")).toHaveLength(1);
  });

  /** Lena's HPA list beside the peek drew its Name as "h…". Fails if a narrow port squeezes the name rather than hiding the later columns, or hides them without saying so. */
  it("keeps the Name whole beside the peek and names the columns it hid", async () => {
    const width = vi
      .spyOn(HTMLElement.prototype, "clientWidth", "get")
      .mockReturnValue(300);
    try {
      await inRussian(
        ROLE_BINDINGS,
        printed(
          [column("Name"), column("Role"), AGE],
          [
            row("hello-web", "lena-sandbox", [
              "hello-web",
              "Role/system::leader-locking-kube-controller-manager",
              "2h0m",
            ]),
          ]
        )
      );
      await screen.findByText("hello-web");
      const name = screen.getByText("Имя");
      const px = (parseFloat(name.closest("th")!.style.width) / 100) * 300;
      expect(px).toBeGreaterThanOrEqual(
        Math.ceil("hello-web".length * 7.2 + 2 * (14 + 4) + 20)
      );
      expect(screen.getByTestId("columns-yielded")).toHaveTextContent("Роль");
    } finally {
      width.mockRestore();
    }
  });

  /**
   * At 1440 px the Role column cut "Role/system::leader-locking-kube-contr…"
   * beside an Age as wide as itself. Fails if the Role gets no more room
   * than an age, or a cut Role cannot be read whole on hover.
   */
  it("gives a RoleBinding's Role the room an age does not need, and its whole text on hover", async () => {
    const role = "Role/system::leader-locking-kube-controller-manager";
    await inRussian(
      ROLE_BINDINGS,
      printed(
        [column("Name"), column("Role"), AGE],
        [row("leader", "kube-system", ["leader", role, "2h0m"])]
      )
    );
    expect(await screen.findByText(role)).toHaveAttribute("title", role);
    const width = (header: string) =>
      parseFloat(screen.getByText(header).closest("th")!.style.width);
    expect(width("Роль")).toBeGreaterThan(2 * width("Возраст"));
  });

  /**
   * The server prints Age as kubectl's duration, a string that sorts "10m"
   * before "2h"; the header sorts by the creation stamp instead. Fails if the
   * Age header is not a sort control or sorts the words.
   */
  it("sorts the Age column by when the object was created, youngest first", async () => {
    const at = (minutes: number) =>
      new Date(Date.now() - minutes * 60_000).toISOString();
    await inRussian(
      ROLE_BINDINGS,
      printed(
        [column("Name"), AGE],
        [
          { ...row("old", "shop", ["old", "2d"]), createdAt: at(2880) },
          { ...row("new", "shop", ["new", "9m"]), createdAt: at(9) },
          { ...row("mid", "shop", ["mid", "10m"]), createdAt: at(600) },
        ]
      )
    );
    await screen.findByText("old");
    const names = () =>
      screen
        .getAllByRole("row")
        .map((tr) => tr.textContent ?? "")
        .filter((text) => /^(old|new|mid)/.test(text))
        .map((text) => text.slice(0, 3));
    expect(names()).toEqual(["old", "new", "mid"]);
    fireEvent.click(screen.getByRole("button", { name: /Возраст/ }));
    expect(names()).toEqual(["new", "mid", "old"]);
  });
});

describe("a registry kind on the generic list", () => {
  const HPA: CatalogEntry = {
    ...LEASES,
    group: "autoscaling",
    kind: "HorizontalPodAutoscaler",
    plural: "horizontalpodautoscalers",
  };

  /**
   * Sam read "horizontalpodautoscalers" under the title, over each namespace
   * and in the footer, beside the kind's own capitals. Fails if the list goes
   * back to the API's lowercase plural or the raw resource as its description.
   */
  it("counts several by the kind's own plural and explains the kind", async () => {
    answers.catalog = () => Promise.resolve({ entries: [HPA], unread: [] });
    answers.table = () =>
      Promise.resolve(table([lease("hpa-a"), lease("hpa-b")]) as ResourceTable);
    await renderWithRouter(
      <PrintedList resource="horizontalpodautoscalers.autoscaling" />
    );
    expect(await screen.findByText("2 HorizontalPodAutoscalers")).toBeVisible();
    expect(screen.queryByText(/horizontalpodautoscalers/)).toBeNull();
    expect(
      screen.getByText(/changes how many replicas a workload runs/)
    ).toBeVisible();
  });

  /** Sam read "HorizontalPodAutoscaler 5" over a list every other page titles in the plural; fails if the title goes back to the bare kind. */
  it("is titled by the kind's own plural, as every list is", async () => {
    answers.catalog = () => Promise.resolve({ entries: [HPA], unread: [] });
    answers.table = () =>
      Promise.resolve(table([lease("hpa-a"), lease("hpa-b")]) as ResourceTable);
    await renderWithRouter(
      <PrintedList resource="horizontalpodautoscalers.autoscaling" />
    );
    const heading = await screen.findByRole("heading", { level: 2 });
    expect(heading.textContent).toBe("HorizontalPodAutoscalers");
  });
});

describe("a ClusterRoleBinding row", () => {
  const BINDINGS: CatalogEntry = {
    ...LEASES,
    group: "rbac.authorization.k8s.io",
    kind: "ClusterRoleBinding",
    plural: "clusterrolebindings",
    namespaced: false,
  };
  const PEEK =
    "clusterrolebindings.rbac.authorization.k8s.io/ClusterRoleBinding/cilium";

  async function listed() {
    answers.catalog = () =>
      Promise.resolve({ entries: [BINDINGS], unread: [] });
    answers.table = () =>
      Promise.resolve({
        columns: table([]).columns,
        rows: [
          {
            name: "cilium",
            namespace: null,
            uid: "uid-cilium",
            createdAt: null,
            cells: ["cilium", "ClusterRole/cilium"],
          },
        ],
        cursor: null,
        unread: [],
      });
    const rendered = await renderWithRouter(
      <PrintedList resource="clusterrolebindings.rbac.authorization.k8s.io" />,
      { at: "/c/test/clusterrolebindings.rbac.authorization.k8s.io" }
    );
    await screen.findByText("ClusterRole/cilium");
    return rendered.router;
  }

  /** Its address names no kind, so a plain click opened the full page where every other list opens the peek. */
  it("opens in the side panel on a plain click, like every list's", async () => {
    const router = await listed();

    fireEvent.click(screen.getByText("ClusterRole/cilium"));

    await vi.waitFor(() =>
      expect(router.state.location.search).toMatchObject({ peek: PEEK })
    );
    expect(router.state.location.pathname).toBe(
      "/c/test/clusterrolebindings.rbac.authorization.k8s.io"
    );
  });

  /** The menu had Open, a new tab and the copies, and no side panel. */
  it("offers the side panel in its menu", async () => {
    const router = await listed();

    fireEvent.contextMenu(screen.getByText("ClusterRole/cilium"), {
      clientX: 30,
      clientY: 40,
    });
    fireEvent.click(
      screen.getByRole("menuitem", { name: /Open in side panel/ })
    );

    await vi.waitFor(() =>
      expect(router.state.location.search).toMatchObject({ peek: PEEK })
    );
  });
});
