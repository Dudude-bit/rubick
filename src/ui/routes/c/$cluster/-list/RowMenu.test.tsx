import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import {
  act,
  fireEvent,
  renderHook,
  screen,
  within,
} from "@testing-library/react";
import { useToast } from "@/components/ui/use-toast";
import { queryKeys } from "@/lib/query-keys";
import userEvent from "@testing-library/user-event";
import { Eye, Trash2 } from "lucide-react";
import type { ColumnDef } from "@/components/ui/table-features";
import type {
  CliKubeconfig,
  ObjectRef,
  ResourceConnections,
} from "@/generated/types";

const getStatefulset = vi.hoisted(() => vi.fn());
const getDeployment = vi.hoisted(() => vi.fn());
const getResourceConnections = vi.hoisted(() => vi.fn());
const restartDeployment = vi.hoisted(() => vi.fn());
const hostCopy = vi.hoisted(() => vi.fn(async (_text: string) => {}));
vi.mock("@/lib/host", async (original) => ({
  ...(await original<typeof import("@/lib/host")>()),
  copyText: hostCopy,
}));
const cliKubeconfig = vi.hoisted(() =>
  vi.fn(async (context: string): Promise<CliKubeconfig> => ({
    files: `/home/me/.kube/${context}.yaml`,
    awsProfile: null,
    googleAccount: null,
    azureTenant: null,
  }))
);
vi.mock("@/lib/commands", async (original) => {
  const real = await original<typeof import("@/lib/commands")>();
  return {
    commands: {
      ...real.commands,
      getStatefulset,
      getDeployment,
      getResourceConnections,
      restartDeployment,
      cliKubeconfig,
    },
  };
});

import { ResourceList } from "./ResourceList";
import { translate } from "@/i18n";
import type { T } from "@/i18n/useT";
import { hrefOf, objectLink } from "@/lib/links";
import { setHostOs } from "@/lib/platform";
import { RESOURCE_REGISTRY } from "@/lib/resource-registry";
import { planPeekActions } from "../-peek/peek-actions";
import { useClusterStore } from "@/stores/clusterStore";
import { useClusterIdentityStore } from "@/stores/clusterIdentityStore";
import { renderWithRouter } from "@/test/render";

interface Deployment {
  name: string;
  namespace: string;
  replicas: { desired: number; ready: number; available: number };
}

const WEB: Deployment = {
  name: "web",
  namespace: "shop",
  replicas: { desired: 2, ready: 2, available: 2 },
};

const columns: ColumnDef<Deployment>[] = [
  {
    accessorKey: "name",
    header: "Name",
    cell: ({ row }) => <span data-testid="cell">{row.original.name}</span>,
  },
];

const ref = (kind: string, facts: ObjectRef["facts"]): ObjectRef => ({
  kind,
  name: "web",
  namespace: "shop",
  existence: "present",
  facts,
});

const governedByAutoscaler: ResourceConnections = {
  subject: ref("Deployment", null),
  edges: [
    {
      from: ref("HorizontalPodAutoscaler", {
        kind: "autoscaler",
        uid: "hpa-uid",
        minReplicas: 2,
        maxReplicas: 5,
        currentReplicas: 2,
        desiredReplicas: 2,
        metrics: [],
        conditions: [],
        lastScaleTime: null,
      }),
      to: ref("Deployment", null),
      relation: { verb: "governs", selector: null },
    },
  ],
  stops: [],
  published: [],
  notLookedAt: [],
};

const listDelete = vi.fn();

const draw = () =>
  renderWithRouter(
    <ResourceList<Deployment>
      title="Deployments"
      kind="Deployment"
      emptyStateLabel="deployments"
      data={[WEB]}
      columns={columns}
      getRowHref={(row) => hrefOf(objectLink({ kind: "Deployment", ...row })!)}
      quickActions={[
        { icon: Eye, label: "View details", onClick: vi.fn() },
        {
          icon: Trash2,
          label: "Delete",
          onClick: listDelete,
          variant: "destructive",
        },
      ]}
    />,
    { at: "/c/prod/deployments", route: "/c/$cluster/$" }
  );

const openMenu = () =>
  fireEvent.contextMenu(screen.getByTestId("cell"), {
    clientX: 30,
    clientY: 40,
  });

const items = () =>
  screen.getAllByRole("menuitem").map((item) => item.textContent);

beforeEach(() => {
  useClusterStore.setState({ isConnected: true, namespaceScope: [] });
});

afterEach(() => {
  hostCopy.mockReset();
  cliKubeconfig.mockReset();
  listDelete.mockReset();
  getDeployment.mockReset();
  getStatefulset.mockReset();
  getResourceConnections.mockReset();
  restartDeployment.mockReset();
});

describe("a list row's right-click menu", () => {
  /** Lens offers these on a row; the webview offered Back and Reload. */
  it("opens the row, copies what a terminal needs, and offers the row's actions", async () => {
    getDeployment.mockRejectedValue(new Error("boom"));
    await draw();
    openMenu();
    expect(screen.getByRole("menu")).toBeInTheDocument();
    await screen.findByRole("menuitem", { name: /Read again/ });
    expect(items()).toEqual([
      "Open",
      "Open in side panelEnter",
      "Open in a new tab",
      "Copy name",
      "Copy name with namespace",
      "Copy kubectl get command",
      "Copy link",
      "Could not read this object, so some actions are missing. Read again",
      "Scale",
      "Restart",
      "Tell me when the rollout finishes",
      "Delete",
    ]);
  });

  /** Actions planned before the object's read lands know less than the peek's; a menu that says nothing passes them off as the whole set. */
  it("says the actions are still being read while the object's read is on its way", async () => {
    getDeployment.mockReturnValue(new Promise(() => {}));
    await draw();
    openMenu();
    expect(
      await screen.findByRole("menuitem", {
        name: "Reading what this object allows…",
      })
    ).toHaveAttribute("aria-disabled", "true");
    expect(
      screen.queryByRole("menuitem", { name: /Read again/ })
    ).not.toBeInTheDocument();
  });

  /** A failed read of the object is not "no more actions": the menu offers to read again, and the offer asks the cluster again. */
  it("offers to read the object again when the read failed", async () => {
    const user = userEvent.setup();
    getDeployment.mockRejectedValue(new Error("boom"));
    await draw();
    openMenu();
    const again = await screen.findByRole("menuitem", { name: /Read again/ });
    const before = getDeployment.mock.calls.length;
    await user.click(again);
    await vi.waitFor(() =>
      expect(getDeployment.mock.calls.length).toBeGreaterThan(before)
    );
  });

  /**
   * Destructive last, in the danger tone, behind a separator; and only once,
   * though the list has its own Delete button under the same name.
   */
  it("puts Delete last, red, and alone", async () => {
    await draw();
    openMenu();
    const menu = screen.getByRole("menu");
    const deletes = within(menu).getAllByRole("menuitem", { name: /Delete/ });
    expect(deletes).toHaveLength(1);
    expect(deletes[0]).toHaveClass("text-err");
    const last = within(menu).getAllByRole("menuitem").at(-1);
    expect(last).toBe(deletes[0]);
    expect(
      deletes[0].parentElement?.previousElementSibling?.getAttribute("role")
    ).toBe("separator");
  });

  /** Delete asks with the same typed-name dialog the peek and the page use. */
  it("asks before deleting, by the object's name", async () => {
    const user = userEvent.setup();
    await draw();
    openMenu();
    await user.click(screen.getByRole("menuitem", { name: "Delete" }));
    expect(await screen.findByRole("alertdialog")).toBeInTheDocument();
    expect(listDelete).not.toHaveBeenCalled();
  });

  /** Scale opens the dialog the peek opens, seeded with the object's count. */
  it("opens the scale dialog the peek uses", async () => {
    getDeployment.mockResolvedValue({ ...WEB, generation: 1 });
    const user = userEvent.setup();
    await draw();
    openMenu();
    await user.click(screen.getByRole("menuitem", { name: "Scale" }));
    expect(await screen.findByRole("spinbutton")).toHaveValue(2);
  });

  /**
   * The row is not the object, so until the Deployment is read its count is
   * not known; seeding 0 made Scale then Enter a scale to zero.
   */
  it("starts the scale field empty, and holds Scale, while the count is unread", async () => {
    getDeployment.mockReturnValue(new Promise(() => {}));
    getResourceConnections.mockResolvedValue({
      ...governedByAutoscaler,
      edges: [],
    });
    const user = userEvent.setup();
    await draw();
    openMenu();
    await user.click(screen.getByRole("menuitem", { name: "Scale" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("spinbutton")).toHaveValue(null);
    expect(
      within(dialog).getByText(/current count is not read yet/)
    ).toBeInTheDocument();
    expect(
      within(dialog).getByRole("button", { name: "Scale" })
    ).toBeDisabled();
  });

  /**
   * The menu's trapped focus took the field's focus back while the dialog
   * mounted, and the dialog then focused its first field: minReplicas once
   * the autoscaler was cached, so "3, Enter" asked to change the bounds.
   */
  it("puts the cursor in the replica count on every opening, the autoscaler cached or not", async () => {
    getDeployment.mockResolvedValue({ ...WEB, generation: 1 });
    getResourceConnections.mockResolvedValue(governedByAutoscaler);
    const user = userEvent.setup();
    await draw();
    for (const opening of [1, 2, 3]) {
      openMenu();
      await user.click(screen.getByRole("menuitem", { name: "Scale" }));
      const dialog = await screen.findByRole("dialog");
      await within(dialog).findByLabelText("minReplicas");
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(
        within(dialog).getByLabelText("Number of replicas"),
        `opening ${opening}`
      ).toHaveFocus();
      await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
      await vi.waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    }
  });

  /**
   * The neighbourhood read kept the last row's answer while the next row's
   * was in flight, so search's Scale dialog drew cart's autoscaler, and its
   * removal left the focus on the dialog itself.
   */
  it("never shows the previous row's autoscaler in the next row's Scale dialog", async () => {
    const search = { ...WEB, name: "search" };
    let answerSearch: (answer: ResourceConnections) => void = () => {};
    getDeployment.mockImplementation(async (name: string) => ({
      ...(name === "web" ? WEB : search),
      generation: 1,
    }));
    getResourceConnections.mockImplementation((_kind: string, name: string) =>
      name === "web"
        ? Promise.resolve(governedByAutoscaler)
        : new Promise((resolve) => (answerSearch = resolve))
    );
    const user = userEvent.setup();
    await renderWithRouter(
      <ResourceList<Deployment>
        title="Deployments"
        kind="Deployment"
        emptyStateLabel="deployments"
        data={[WEB, search]}
        columns={columns}
        getRowHref={(row) =>
          hrefOf(objectLink({ kind: "Deployment", ...row })!)
        }
      />,
      { at: "/c/prod/deployments", route: "/c/$cluster/$" }
    );
    const scaleFrom = async (index: number) => {
      fireEvent.contextMenu(screen.getAllByTestId("cell")[index], {
        clientX: 30,
        clientY: 40,
      });
      await user.click(screen.getByRole("menuitem", { name: "Scale" }));
      return screen.findByRole("dialog");
    };
    const first = await scaleFrom(0);
    await within(first).findByLabelText("minReplicas");
    await user.click(within(first).getByRole("button", { name: "Cancel" }));
    await vi.waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    const second = await scaleFrom(1);
    expect(second).toHaveTextContent("Scale Deployment shop/search");
    expect(within(second).queryByLabelText("minReplicas")).toBeNull();
    answerSearch({ ...governedByAutoscaler, edges: [] });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(within(second).getByLabelText("Number of replicas")).toHaveFocus();
  });

  /**
   * Dana chose Delete from a row's menu and typed the name: the letters went
   * nowhere and the ring sat on Cancel, because the menu's focus trap took
   * the field's focus back while the dialog mounted. Fails unless every
   * opening puts the cursor in the type-the-name field.
   */
  it("puts the cursor in Delete's type-the-name field on every opening", async () => {
    getDeployment.mockResolvedValue({ ...WEB, generation: 1 });
    const user = userEvent.setup();
    await draw();
    for (const opening of [1, 2]) {
      openMenu();
      await user.click(screen.getByRole("menuitem", { name: /^Delete/ }));
      const dialog = await screen.findByRole("alertdialog");
      await new Promise((resolve) => setTimeout(resolve, 20));
      const field = within(dialog).getByRole("textbox");
      expect(field, `opening ${opening}`).toHaveFocus();
      await user.keyboard("w");
      expect(field).toHaveValue("w");
      await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
      await vi.waitFor(() =>
        expect(screen.queryByRole("alertdialog")).toBeNull()
      );
    }
  });

  /**
   * Dana chose Restart from a row's menu and the ring sat on Restart, so a
   * stray Enter would have rolled a Deployment that was 0 of 2 ready. Fails
   * if any opening focuses anything but Cancel, or if Enter restarts.
   */
  it("opens Restart with the cursor on Cancel, so Enter restarts nothing", async () => {
    getDeployment.mockResolvedValue({ ...WEB, generation: 1 });
    const user = userEvent.setup();
    await draw();
    for (const opening of [1, 2]) {
      openMenu();
      await user.click(screen.getByRole("menuitem", { name: /^Restart/ }));
      const dialog = await screen.findByRole("dialog");
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(
        within(dialog).getByRole("button", { name: "Cancel" }),
        `opening ${opening}`
      ).toHaveFocus();
      await user.keyboard("{Enter}");
      await vi.waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    }
    expect(restartDeployment).not.toHaveBeenCalled();
  });

  /**
   * On a cluster marked critical a rolling Restart asks for the cluster's
   * name. Fails if the cursor is not in that field, the one the reader must
   * fill, when the dialog opens from the menu.
   */
  it("puts the cursor in the cluster-name field of Restart on a critical cluster", async () => {
    useClusterIdentityStore.getState().setCritical("prod", true);
    useClusterStore.setState({ currentContext: "prod" });
    getDeployment.mockResolvedValue({ ...WEB, generation: 1 });
    const user = userEvent.setup();
    await draw();
    openMenu();
    await user.click(screen.getByRole("menuitem", { name: /^Restart/ }));
    const dialog = await screen.findByRole("dialog");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(within(dialog).getByPlaceholderText("prod")).toHaveFocus();
    useClusterIdentityStore.setState({ marks: {} });
  });

  /**
   * Run in a terminal whose file calls another cluster by the same name,
   * a bare `kubectl get` reads that one's object, or answers not found.
   * Fails if the line leaves out the cluster on screen or its files.
   */
  it("copies the kubectl command that reads this object", async () => {
    const user = userEvent.setup();
    const { result } = renderHook(() => useToast());
    useClusterStore.setState({ currentContext: "default" });
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    await draw();
    openMenu();
    const copy = screen.getByRole("menuitem", {
      name: "Copy kubectl get command",
    });
    await vi.waitFor(() =>
      expect(copy).not.toHaveAttribute("aria-disabled", "true")
    );
    await user.click(copy);
    expect(writeText).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(hostCopy).toHaveBeenCalledTimes(1));
    expect(hostCopy).toHaveBeenCalledWith(
      "KUBECONFIG=/home/me/.kube/default.yaml kubectl --context default get deployment web -n shop"
    );
    expect(result.current.toasts[0].description).toBe("Copied to clipboard");
  });

  /** The window no longer has WebKit's user activation after checking the target. */
  it("reports a refused desktop write without retrying through the browser", async () => {
    const user = userEvent.setup();
    const { result } = renderHook(() => useToast());
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    useClusterStore.setState({ currentContext: "default" });
    hostCopy.mockRejectedValueOnce(new Error("desktop clipboard unavailable"));
    await draw();
    openMenu();
    const item = screen.getByRole("menuitem", { name: /Copy kubectl get/ });
    await vi.waitFor(() =>
      expect(item).not.toHaveAttribute("aria-disabled", "true")
    );
    await user.click(item);
    await vi.waitFor(() =>
      expect(result.current.toasts[0]).toMatchObject({
        title: "Could not copy",
        description: "desktop clipboard unavailable",
      })
    );
    expect(hostCopy).toHaveBeenCalledTimes(1);
    expect(writeText).not.toHaveBeenCalled();
  });

  /** The original menu unmounts while its command is waiting for the host. */
  it("keeps the name copied from the next menu when the command answers late", async () => {
    const user = userEvent.setup();
    const { result } = renderHook(() => useToast());
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    useClusterStore.setState({ currentContext: "default" });
    await draw();
    openMenu();
    const item = screen.getByRole("menuitem", { name: /Copy kubectl get/ });
    await vi.waitFor(() =>
      expect(item).not.toHaveAttribute("aria-disabled", "true")
    );
    let answer!: (value: CliKubeconfig) => void;
    cliKubeconfig.mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve;
      })
    );
    await user.click(item);
    expect(cliKubeconfig).toHaveBeenCalledTimes(2);
    openMenu();
    await user.click(screen.getByRole("menuitem", { name: "Copy name" }));
    expect(writeText).toHaveBeenCalledWith("web");
    const nameToast = result.current.toasts[0].id;
    await act(async () =>
      answer({
        files: "/home/me/.kube/default.yaml",
        awsProfile: null,
        googleAccount: null,
        azureTenant: null,
      })
    );
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(hostCopy).not.toHaveBeenCalled();
    expect(result.current.toasts[0].id).toBe(nameToast);
  });

  /** A verified path for a previous connection must not reach the clipboard after the menu closes. */
  it.each([
    "context",
    "connection",
    "kubeconfig",
    "sign-in state",
    "connection status",
  ])(
    "drops the command if the %s changes while Copy is checking it",
    async (change) => {
      const user = userEvent.setup();
      const { result } = renderHook(() => useToast());
      const previous = result.current.toasts[0]?.id;
      const writeText = vi.fn(async () => {});
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: { writeText },
      });
      const start = useClusterStore.getState().connectionAttemptId;
      useClusterStore.setState({ currentContext: "default" });
      const { client, unmount } = await draw();
      try {
        openMenu();
        const copy = screen.getByRole("menuitem", {
          name: "Copy kubectl get command",
        });
        await vi.waitFor(() =>
          expect(copy).not.toHaveAttribute("aria-disabled", "true")
        );
        let answer!: (value: CliKubeconfig) => void;
        const checked = new Promise<CliKubeconfig>((resolve) => {
          answer = resolve;
        });
        cliKubeconfig.mockReturnValueOnce(checked);
        await user.click(copy);
        expect(writeText).not.toHaveBeenCalled();
        expect(cliKubeconfig).toHaveBeenCalledTimes(2);
        await act(async () => {
          if (change === "context")
            useClusterStore.setState({ currentContext: "other" });
          else if (change === "connection")
            useClusterStore.setState({ connectionAttemptId: start + 1 });
          else if (change === "sign-in state")
            useClusterStore.setState({ isAuthenticating: true });
          else if (change === "connection status")
            useClusterStore.setState({ isConnected: false });
          else
            await client.resetQueries({
              queryKey: queryKeys.kubeconfigSource(),
            });
          answer({
            files: "/home/me/.kube/default.yaml",
            awsProfile: null,
            googleAccount: null,
            azureTenant: null,
          });
        });
        await vi.waitFor(() =>
          expect(result.current.toasts[0]?.id).not.toBe(previous)
        );
        expect(result.current.toasts[0].title).toBe("Could not copy");
        expect(writeText).not.toHaveBeenCalled();
        expect(hostCopy).not.toHaveBeenCalled();
      } finally {
        unmount();
        useClusterStore.setState({
          connectionAttemptId: start,
          isConnected: true,
          isAuthenticating: false,
        });
      }
    }
  );

  /** Before the files and profile arrive, the line would run with an unverified target. */
  it("only copies a kubectl command once the profile and files are known", async () => {
    const user = userEvent.setup();
    useClusterStore.setState({ currentContext: "default" });
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    const target = {
      files: "/work/config",
      awsProfile: "shop",
      googleAccount: null,
      azureTenant: null,
    };
    let loaded!: (value: typeof target) => void;
    cliKubeconfig.mockImplementationOnce(
      () =>
        new Promise<typeof target>((resolve) => {
          loaded = resolve;
        })
    );
    await draw();
    openMenu();
    const action = () =>
      screen.getByRole("menuitem", { name: "Copy kubectl get command" });
    expect(action()).toHaveAttribute("aria-disabled", "true");
    await user.click(action());
    expect(writeText).not.toHaveBeenCalled();
    cliKubeconfig.mockResolvedValueOnce(target);
    loaded(target);
    await vi.waitFor(() =>
      expect(action()).not.toHaveAttribute("aria-disabled", "true")
    );
    await user.click(action());
    await vi.waitFor(() => expect(hostCopy).toHaveBeenCalledTimes(1));
    expect(hostCopy).toHaveBeenCalledWith(
      "KUBECONFIG=/work/config AWS_PROFILE=shop AWS_DEFAULT_PROFILE=shop kubectl --context default get deployment web -n shop"
    );
  });

  /** After Copy fails the query still holds its old data, so reopening need not fetch again. */
  it("can ask again from the menu when the file could not be verified", async () => {
    const user = userEvent.setup();
    useClusterStore.setState({ currentContext: "default" });
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    await draw();
    openMenu();
    const item = () =>
      screen.getByRole("menuitem", { name: /Copy kubectl get/ });
    await vi.waitFor(() =>
      expect(item()).not.toHaveAttribute("aria-disabled", "true")
    );
    const reason = `file moved /work dir/\n${"a".repeat(200)}`;
    cliKubeconfig.mockRejectedValue(new Error(reason));
    await user.click(item());
    expect(writeText).not.toHaveBeenCalled();
    openMenu();
    expect(
      await screen.findByRole("menuitem", {
        name: /Copy kubectl get.*file moved/,
      })
    ).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByText(/file moved/).textContent).toBe(reason);
    expect(screen.getByText(/file moved/)).toHaveClass(
      "wrap-anywhere",
      "whitespace-pre-wrap"
    );
    cliKubeconfig.mockReset();
    await user.click(screen.getByRole("menuitem", { name: "Ask again" }));
    await vi.waitFor(() =>
      expect(cliKubeconfig).toHaveBeenCalledWith("default")
    );
    await vi.waitFor(() =>
      expect(item()).not.toHaveAttribute("aria-disabled", "true")
    );
    await user.click(item());
    await vi.waitFor(() => expect(hostCopy).toHaveBeenCalledTimes(1));
    expect(writeText).not.toHaveBeenCalled();
  });

  /** Reopening the menu after signing in again must not reuse the previous profile. */
  it("copies the profile of the new connection when its context has the same name", async () => {
    const user = userEvent.setup();
    const start = useClusterStore.getState().connectionAttemptId;
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    const previous = {
      files: "/config",
      awsProfile: "shop",
      googleAccount: null,
      azureTenant: null,
    };
    cliKubeconfig
      .mockResolvedValueOnce(previous)
      .mockResolvedValueOnce({ ...previous, awsProfile: "ops" })
      .mockResolvedValueOnce({ ...previous, awsProfile: "ops" });
    useClusterStore.setState({ currentContext: "default" });
    const { unmount } = await draw();
    try {
      openMenu();
      const item = () =>
        screen.getByRole("menuitem", { name: "Copy kubectl get command" });
      await vi.waitFor(() =>
        expect(item()).not.toHaveAttribute("aria-disabled", "true")
      );
      act(() => useClusterStore.setState({ connectionAttemptId: start + 1 }));
      expect(screen.queryByRole("menu")).toBeNull();
      openMenu();
      await vi.waitFor(() =>
        expect(item()).not.toHaveAttribute("aria-disabled", "true")
      );
      await user.click(item());
      await vi.waitFor(() => expect(hostCopy).toHaveBeenCalledTimes(1));
      expect(writeText).not.toHaveBeenCalled();
      expect(hostCopy).toHaveBeenCalledWith(
        "KUBECONFIG=/config AWS_PROFILE=ops AWS_DEFAULT_PROFILE=ops kubectl --context default get deployment web -n shop"
      );
    } finally {
      unmount();
      useClusterStore.setState({ connectionAttemptId: start });
      cliKubeconfig.mockReset();
    }
  });

  /** The PowerShell placeholder CONTEXT may name an unrelated cluster. */
  it("does not copy a command with an unrepresentable PowerShell context", async () => {
    setHostOs("windows");
    try {
      useClusterStore.setState({ currentContext: 'ops"blue"' });
      await draw();
      openMenu();
      await vi.waitFor(() =>
        expect(cliKubeconfig).toHaveBeenCalledWith('ops"blue"')
      );
      await vi.waitFor(() =>
        expect(
          screen.getByRole("menuitem", {
            name: /Copy kubectl get command.*PowerShell/,
          })
        ).toHaveAttribute("aria-disabled", "true")
      );
    } finally {
      setHostOs("linux");
    }
  });

  /** Open in side panel is the click's peek; Open is the page. */
  it("opens the peek and the page from their items", async () => {
    const user = userEvent.setup();
    const { router } = await draw();
    openMenu();
    await user.click(
      screen.getByRole("menuitem", { name: /Open in side panel/ })
    );
    await vi.waitFor(() =>
      expect(router.state.location.search).toMatchObject({
        peek: "deployments/shop/web",
      })
    );
    openMenu();
    await user.click(screen.getByRole("menuitem", { name: /^Open$/ }));
    await vi.waitFor(() =>
      expect(router.state.location.pathname).toBe(
        "/c/prod/deployments/shop/web"
      )
    );
  });
});

describe("a StatefulSet row's delete", () => {
  /**
   * The row is the list's summary, with no claim templates, and the dialog
   * opened from it said they were not read yet while the page's dialog named
   * them: one delete, two readings.
   */
  it("names the claims that stay, as the page's dialog does", async () => {
    getStatefulset.mockResolvedValue({
      name: "orders-db",
      namespace: "shop",
      claimTemplates: ["data"],
      claimsWhenDeleted: "Retain",
      replicas: { desired: 1, ready: 1, current: 1, updated: 1, available: 1 },
    });
    const user = userEvent.setup();
    const row = { ...WEB, name: "orders-db" };
    await renderWithRouter(
      <ResourceList<typeof row>
        title="StatefulSets"
        kind="StatefulSet"
        emptyStateLabel="statefulsets"
        data={[row]}
        columns={[
          {
            accessorKey: "name",
            header: "Name",
            cell: ({ row: r }) => (
              <span data-testid="cell">{r.original.name}</span>
            ),
          },
        ]}
        getRowHref={(r) => hrefOf(objectLink({ kind: "StatefulSet", ...r })!)}
      />,
      { at: "/c/prod/statefulsets", route: "/c/$cluster/$" }
    );
    openMenu();
    await user.click(screen.getByRole("menuitem", { name: "Delete" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(
      await within(dialog).findByText(/volumeClaimTemplates \(data\) stay/)
    ).toBeInTheDocument();
    expect(getStatefulset).toHaveBeenCalledWith("orders-db", "shop");
  });
});

const t: T = (section, key, values) => translate("en", section, key, values);

describe("every list kind's row menu", () => {
  /**
   * The menu planned from the list's row as though it were the object, and a
   * row carries only what its list command answered: right-clicking a pod
   * fell over on its containers' ports. A row with nothing but its name must
   * open the same menu the kind's unread object plans.
   */
  it.each(RESOURCE_REGISTRY.map((entry) => [entry.kind, entry] as const))(
    "opens on a bare %s row before the object is read",
    async (_kind, entry) => {
      const row = {
        name: "x",
        namespace: entry.scope === "cluster" ? null : "shop",
      };
      const link = objectLink({ kind: entry.kind, ...row });
      await renderWithRouter(
        <ResourceList<typeof row>
          title={entry.plural}
          kind={entry.kind}
          emptyStateLabel={entry.plural}
          data={[row]}
          columns={[
            {
              accessorKey: "name",
              header: "Name",
              cell: ({ row: r }) => (
                <span data-testid="cell">{r.original.name}</span>
              ),
            },
          ]}
          getRowHref={link ? () => hrefOf(link) : undefined}
        />,
        { at: `/c/prod/${entry.plural}`, route: "/c/$cluster/$" }
      );
      openMenu();
      const menu = await screen.findByRole("menu");
      const plan = planPeekActions(entry.kind, undefined, t);
      for (const action of [...plan.inline, ...plan.menu]) {
        expect(
          within(menu).getByRole("menuitem", { name: action.label })
        ).toBeInTheDocument();
      }
    }
  );
});
