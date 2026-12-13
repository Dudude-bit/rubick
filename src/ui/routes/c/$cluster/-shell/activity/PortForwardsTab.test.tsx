import { describe, it, expect, vi, beforeEach } from "vite-plus/test";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

// ----- Mocks -----

const deletePortForwardConfig = vi.fn(async (_id: string) => undefined);
const updatePortForwardConfig = vi.fn(async (id: string) => ({
  id,
  context: "k3d",
  name: "renamed",
  pod: "api-7f9",
  namespace: "default",
  local_port: 8080,
  remote_port: 80,
  auto_reconnect: true,
  auto_start: false,
  created_at: "now",
}));

vi.mock("@/components/ui/use-toast", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/components/ui/use-toast")>();
  const notify = vi.fn(actual.toast);
  return {
    ...actual,
    toast: notify,
    useToast: () => ({ ...actual.useToast(), toast: notify }),
  };
});
import { toast } from "@/components/ui/use-toast";
import { useWriteLog } from "@/stores/writeLogStore";

vi.mock("@/lib/commands", () => ({
  commands: {
    listPortForwardConfigs: vi.fn(async () => []),
    listPortForwards: vi.fn(async () => []),
    deletePortForwardConfig: (...args: [string]) =>
      deletePortForwardConfig(...args),
    updatePortForwardConfig: (...args: [string]) =>
      updatePortForwardConfig(...args),
    createPortForwardConfig: vi.fn(),
    portForwardPod: vi.fn(),
    stopPortForward: vi.fn(),
    forgetDiscovery: vi.fn(async () => undefined),
  },
}));

import { commands } from "@/lib/commands";
import { renderWithRouter } from "@/test/render";
import { PortForwardsTab } from "./PortForwardsTab";
import { usePortForwardStore } from "@/stores/portForwardStore";
import { useClusterStore } from "@/stores/clusterStore";
import { useLocaleStore } from "@/stores/localeStore";
import { named } from "@/lib/named";

// ----- Fixtures -----

const CONFIG = {
  id: "cfg-1",
  context: "k3d",
  name: "Auth API",
  pod: "api-7f9",
  namespace: "default",
  localPort: 8080,
  remotePort: 80,
  autoReconnect: true,
  autoStart: false,
  createdAt: "now",
};

const SESSION = {
  id: "sess-1",
  context: "k3d",
  pod: "api-7f9",
  namespace: "default",
  localPort: 8080,
  remotePort: 80,
  autoReconnect: true,
  createdAt: "now",
  via: { kind: "pod" as const },
};

function mount() {
  return renderWithRouter(<PortForwardsTab />, {
    at: "/c/k3d",
    route: "/c/$cluster/$",
  });
}

describe("PortForwardsTab", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useClusterStore.setState({ currentContext: "k3d" });
    usePortForwardStore.setState({
      configs: [CONFIG],
      sessions: [SESSION],
      statusBySession: named(),
      failed: [],
      configsLoaded: true,
    });
  });

  it("lists a forward that is running right now", async () => {
    await mount();
    expect(screen.getByText("Running")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Stop forwarding api-7f9/ })
    ).toBeInTheDocument();
  });

  /**
   * Lena hovered the bell and the square on a running forward and nothing
   * said what either did. Fails if an icon-only action in the panel goes back
   * to carrying its words for the screen reader alone.
   */
  it.each(["Tell me if it dies", "Stop forwarding api-7f9"])(
    "says in a tooltip what the icon-only action %s does",
    async (name) => {
      const user = userEvent.setup();
      await mount();
      await user.hover(screen.getByRole("button", { name }));
      expect(await screen.findAllByText(name)).not.toHaveLength(0);
    }
  );

  // Settings used to be the only place a saved forward could be created,
  // renamed, repointed or deleted. Deleting that page without these would
  // have stranded every saved config the app already holds.
  it("opens an editor for a saved forward", async () => {
    const user = userEvent.setup();
    await mount();

    await user.click(
      screen.getByRole("button", { name: /More actions for Auth API/ })
    );
    await user.click(await screen.findByRole("menuitem", { name: /Edit/ }));

    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("Edit port forward");
    expect(screen.getByLabelText("Pod")).toHaveValue("api-7f9");
    expect(screen.getByLabelText("Local port")).toHaveValue(8080);
  });

  /** The editor's Pod and Namespace labels stayed English beside "Локальный порт". */
  it("labels every field of the editor in the reader's language", async () => {
    useLocaleStore.setState({ choice: "ru" });
    try {
      const user = userEvent.setup();
      await mount();
      await user.click(
        screen.getByRole("button", { name: /Другие действия для Auth API/ })
      );
      await user.click(
        await screen.findByRole("menuitem", { name: /Изменить/ })
      );
      await screen.findByRole("dialog");
      expect(screen.getByLabelText("Под")).toHaveValue("api-7f9");
      expect(screen.getByLabelText("Пространство имён")).toBeInTheDocument();
      expect(screen.queryByLabelText("Pod")).toBeNull();
      expect(screen.queryByLabelText("Namespace")).toBeNull();
    } finally {
      useLocaleStore.setState({ choice: null });
    }
  });

  it("saves a repointed forward through the store", async () => {
    const user = userEvent.setup();
    await mount();

    await user.click(
      screen.getByRole("button", { name: /More actions for Auth API/ })
    );
    await user.click(await screen.findByRole("menuitem", { name: /Edit/ }));
    await user.clear(await screen.findByLabelText("Name"));
    await user.type(screen.getByLabelText("Name"), "renamed");
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() =>
      expect(updatePortForwardConfig).toHaveBeenCalledWith(
        "cfg-1",
        expect.objectContaining({ name: "renamed" })
      )
    );
  });

  /** The dialog holds the toast until its promise settles. Swallowing the rejection hid the error. */
  it("keeps a failed removal in its dialog and records it once", async () => {
    useWriteLog.setState({ records: [] });
    deletePortForwardConfig.mockRejectedValueOnce(new Error("settings locked"));
    const user = userEvent.setup();
    await mount();
    await user.click(
      screen.getByRole("button", { name: /More actions for Auth API/ })
    );
    await user.click(await screen.findByRole("menuitem", { name: /Delete/ }));
    const dialog = within(await screen.findByRole("alertdialog"));
    await user.click(dialog.getByRole("button", { name: "Delete" }));
    expect(await dialog.findByText("settings locked")).toBeVisible();
    expect(useWriteLog.getState().records).toHaveLength(1);
    await user.click(dialog.getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(screen.queryByText("Auth API")).toBeNull();
  });

  /** The list of saved configurations can fail while a live process is still holding a local port. */
  it("keeps Stop available if saved forwards cannot be read", async () => {
    usePortForwardStore.setState({ configsLoaded: false, configs: [] });
    vi.mocked(commands.listPortForwardConfigs).mockRejectedValueOnce(
      new Error("settings locked")
    );
    vi.mocked(commands.stopPortForward).mockResolvedValueOnce(undefined);
    await mount();
    await screen.findByText("Could not read the saved port forwards.");
    await userEvent.click(
      screen.getByRole("button", { name: /Stop forwarding api-7f9/ })
    );
    expect(commands.stopPortForward).toHaveBeenCalledWith("sess-1");
    expect(screen.queryByText("Running")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Try the read again" })
    ).toBeVisible();
  });

  it("deletes a saved forward", async () => {
    const user = userEvent.setup();
    await mount();

    await user.click(
      screen.getByRole("button", { name: /More actions for Auth API/ })
    );
    await user.click(await screen.findByRole("menuitem", { name: /Delete/ }));
    expect(deletePortForwardConfig).not.toHaveBeenCalled();
    await user.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: "Delete",
      })
    );

    await waitFor(() =>
      expect(deletePortForwardConfig).toHaveBeenCalledWith("cfg-1")
    );
  });

  /**
   * A rejected config read was only logged, and the bare spinner under it
   * never ended. Fails if the failure is not said with a way to ask again,
   * or if the retry does not bring the list in.
   */
  it("says the saved forwards could not be read and reads them again", async () => {
    usePortForwardStore.setState({
      configs: [],
      sessions: [],
      configsLoaded: false,
    });
    vi.mocked(commands.listPortForwardConfigs).mockRejectedValueOnce(
      new Error("config is locked")
    );
    await mount();

    expect(
      await screen.findByText("Could not read the saved port forwards.")
    ).toBeInTheDocument();

    vi.mocked(commands.listPortForwardConfigs).mockResolvedValueOnce([]);
    await userEvent.click(
      screen.getByRole("button", { name: "Try the read again" })
    );
    await waitFor(() =>
      expect(
        screen.queryByText("Could not read the saved port forwards.")
      ).toBeNull()
    );
  });

  /**
   * An empty port was refused with a toast that could be gone before it was
   * read. Fails if the refusal is not drawn beside the fields.
   */
  it("refuses an invalid port beside the field, not in a toast", async () => {
    const user = userEvent.setup();
    await mount();
    await user.click(screen.getByRole("button", { name: /New/ }));
    await user.click(
      await screen.findByRole("button", { name: "Save port forward" })
    );

    expect(await screen.findByLabelText("Local port")).toBeInvalid();
    expect(toast).not.toHaveBeenCalled();
  });

  it("offers a new forward without sending the reader to another page", async () => {
    const user = userEvent.setup();
    await mount();

    await user.click(screen.getByRole("button", { name: /New/ }));
    expect(await screen.findByRole("dialog")).toHaveTextContent(
      "New port forward"
    );
  });

  /** A saved forward on a low port failed with the OS's English sentence. */
  it("says how to fix a saved forward whose local port needs administrator rights", async () => {
    vi.mocked(commands.portForwardPod).mockRejectedValueOnce({
      code: "LOCAL_PORT_PRIVILEGED",
      message: "Local port 80 needs administrator rights",
    });
    usePortForwardStore.setState({
      configs: [{ ...CONFIG, localPort: 80 }],
      sessions: [],
    });
    const user = userEvent.setup();
    await mount();
    await user.click(screen.getByRole("button", { name: "Start Auth API" }));

    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith(
        expect.objectContaining({
          description:
            "Port 80 needs administrator rights on this machine. Use 8080 or leave it empty to pick a free one.",
        })
      )
    );
  });

  describe("a forward whose pod was replaced", () => {
    /**
     * The saved row found its running forward by the pod's name, so once the
     * backend moved it the same forward was Running above and offered a
     * Start below, which answered "port 8080 is in use". Fails if a saved
     * forward whose tunnel moved is offered to be started again.
     */
    it("leaves its saved row on Stop, not Start", async () => {
      vi.mocked(commands.stopPortForward).mockResolvedValue(undefined);
      await mount();
      act(() => usePortForwardStore.getState().moved("sess-1", "api-55f", 80));

      expect(
        screen.queryByRole("button", { name: "Start Auth API" })
      ).toBeNull();
      await userEvent.click(
        screen.getByRole("button", { name: "Stop Auth API" })
      );
      expect(commands.stopPortForward).toHaveBeenCalledWith("sess-1");
      expect(commands.portForwardPod).not.toHaveBeenCalled();
    });

    /**
     * The reported bug: after a restart the row stayed green against a pod
     * that no longer existed. Fails if a move does not rename the row.
     */
    it("names the pod it moved to, and what it follows", async () => {
      usePortForwardStore.setState({
        sessions: [
          {
            ...SESSION,
            via: { kind: "owner", ownerKind: "Deployment", name: "api" },
          },
        ],
      });
      await mount();

      act(() => {
        usePortForwardStore.getState().moved("sess-1", "api-55f", 80);
        usePortForwardStore.getState().setStatus({
          id: "sess-1",
          pod: "api-55f",
          namespace: "default",
          localPort: 8080,
          remotePort: 80,
          status: "moved",
          note: { says: "moved", from: "api-7f9" },
        });
      });

      const running = screen.getByText("Running").closest("section");
      expect(running).toHaveTextContent("api-55f");
      expect(running).not.toHaveTextContent(/^api-7f9/);
      expect(running).toHaveTextContent("via Deployment api");
      expect(screen.getByText("moved here from api-7f9")).toBeInTheDocument();
    });

    /**
     * Behind the ports on one truncating line, "via Service hello-web" was cut
     * to "via Se…" in the panel's width. Fails if it rejoins that line or
     * loses the hover that carries it whole.
     */
    it("gives what the forward follows a line of its own, whole on hover", async () => {
      usePortForwardStore.setState({
        sessions: [
          {
            ...SESSION,
            via: { kind: "service", name: "hello-web", port: 80 },
          },
        ],
      });
      await mount();
      const via = screen.getByTitle("via Service hello-web");
      expect(via).toHaveTextContent(/^via Service hello-web$/);
    });

    /**
     * With nothing to move to, the forward ends: it leaves Running, and the
     * reason stays on screen in the error tone instead of the row vanishing
     * like one somebody stopped.
     */
    it("leaves Running and says why it ended when there is nothing to move to", async () => {
      await mount();

      act(() => {
        usePortForwardStore
          .getState()
          .fail("sess-1", { says: "podGone", pod: "api-7f9" });
      });

      expect(screen.queryByText("Running")).not.toBeInTheDocument();
      const reason = screen.getByText("pod api-7f9 was deleted");
      expect(reason).toHaveClass("text-err");
      expect(screen.getByText("Ended")).toBeInTheDocument();

      await userEvent
        .setup()
        .click(screen.getByRole("button", { name: "Dismiss api-7f9" }));
      expect(screen.queryByText("pod api-7f9 was deleted")).toBeNull();
    });
  });

  describe("a forward belonging to another cluster", () => {
    const ELSEWHERE = {
      ...SESSION,
      id: "sess-2",
      context: "staging",
      pod: "billing-4c1",
    };

    /**
     * Would break if Running went back to listing every context at once —
     * the reader reads it as "running against the cluster I am looking at",
     * and a forward from another one silently made that false.
     */
    it("is kept out of Running", async () => {
      usePortForwardStore.setState({ sessions: [SESSION, ELSEWHERE] });
      await mount();

      const running = screen.getByText("Running").closest("section");
      expect(running).toHaveTextContent("api-7f9");
      expect(running).not.toHaveTextContent("billing-4c1");
    });

    /**
     * ...and not deleted either. It is a live process holding a local port;
     * a panel that omitted it would be lying about what is on the machine.
     */
    it("is listed under a group that says where it is", async () => {
      usePortForwardStore.setState({ sessions: [SESSION, ELSEWHERE] });
      await mount();

      expect(screen.getByText("Running elsewhere")).toBeInTheDocument();
      expect(screen.getByText("billing-4c1")).toBeInTheDocument();
      // The cluster's name is spent where it discriminates, and only there.
      expect(screen.getByText(/staging ·/)).toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: /Stop forwarding billing-4c1/ })
      ).toBeInTheDocument();
    });

    /**
     * The pod route would resolve against the cluster the reader is in —
     * a different pod with the same name, or none at all.
     */
    it("does not offer its pod as a link into the current cluster", async () => {
      usePortForwardStore.setState({ sessions: [ELSEWHERE] });
      await mount();

      expect(screen.getByText("billing-4c1")).toBeInTheDocument();
      expect(screen.queryByRole("link", { name: /billing-4c1/ })).toBeNull();
    });

    /**
     * A forward that ended on another cluster is listed with this one's.
     * Fails if its row stops naming the cluster: it then reads as this
     * cluster's pod of that name.
     */
    it("names its cluster on the row left when it ends", async () => {
      usePortForwardStore.setState({
        sessions: [],
        failed: [
          { session: ELSEWHERE, note: null },
          { session: { ...SESSION, id: "sess-3" }, note: null },
        ],
      });
      await mount();

      const rows = screen.getAllByText(/default · :8080 → :80/);
      expect(rows.map((row) => row.textContent)).toEqual([
        "staging · default · :8080 → :80",
        "default · :8080 → :80",
      ]);
    });

    it("shows no Running group at all when every forward is elsewhere", async () => {
      usePortForwardStore.setState({ sessions: [ELSEWHERE] });
      await mount();

      expect(screen.queryByText("Running")).not.toBeInTheDocument();
      expect(screen.getByText("Running elsewhere")).toBeInTheDocument();
    });
  });
});
