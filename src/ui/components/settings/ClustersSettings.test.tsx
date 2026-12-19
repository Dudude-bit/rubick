import { describe, it, expect, vi, beforeEach } from "vite-plus/test";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import type { ContextInfo } from "@/generated/types";

const setKubeconfigPath = vi.fn(async (_path: string) => undefined);
const setKubeconfigPaths = vi.fn(
  async (_paths: string[], _expected: string[]) => undefined
);
const getKubeconfigPaths = vi.fn(async (): Promise<string[]> => []);
const listContexts = vi.fn(async (): Promise<ContextInfo[]> => CONTEXTS);

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn(async () => null) }));

vi.mock("@/lib/commands", () => ({
  commands: {
    listContexts: () => listContexts(),
    getCurrentContext: vi.fn(async () => "k3d-dev"),
    getThemeConfig: vi.fn(async () => ({ theme: "dark" })),
    getClusterPreferences: vi.fn(async () => ({ lastContext: null })),
    listContextBindings: vi.fn(async () => [
      { contextName: "gke-shop", gcpProfile: "deploy", azureProfile: null },
    ]),
    locateBinaries: vi.fn(async (names: string[]) =>
      names.map((name) => ({
        name,
        path: name === "kubelogin" ? null : `/usr/local/bin/${name}`,
      }))
    ),
    getKubeconfigSource: vi.fn(async () => ({
      candidates: [
        {
          path: "/home/u/.kube/config",
          exists: true,
          error: null,
          origin: "default",
        },
      ],
      kubeconfig_env: null,
      counts: { contexts: 4, clusters: 4, users: 4 },
      error: null,
    })),
    setKubeconfigPath: (path: string) => setKubeconfigPath(path),
    getKubeconfigPaths: () => getKubeconfigPaths(),
    setKubeconfigPaths: (paths: string[], expected: string[]) =>
      setKubeconfigPaths(paths, expected),
    clearKubeconfigPath: vi.fn(async () => undefined),
    getCliPaths: vi.fn(async () => ({})),
    forgetDiscovery: vi.fn(async () => undefined),
    listGcpProfiles: vi.fn(async () => [{ name: "deploy", profile: {} }]),
    listAzureProfiles: vi.fn(async () => []),
    checkHelmAvailability: vi.fn(async () => ({
      available: false,
      version: null,
      error: null,
      path: null,
      searchedPaths: [],
    })),
    checkKubectlAvailability: vi.fn(async () => ({
      available: true,
      version: "v1.31.0",
      error: null,
      path: "/usr/local/bin/kubectl",
      searchedPaths: [],
    })),
  },
}));

import { commands } from "@/lib/commands";
import { ClustersSettings } from "./ClustersSettings";
import { useClusterStore } from "@/stores/clusterStore";
import { useSettingsStore } from "@/stores/settingsStore";
import { named } from "@/lib/named";
import { queryKeys } from "@/lib/query-keys";

/**
 * One of each shape the screen has to describe: a client certificate, a
 * plugin that is installed, a plugin that is not, and a user entry the
 * app cannot classify.
 */
const CONTEXTS: ContextInfo[] = [
  {
    name: "k3d-dev",
    cluster: "k3d-dev",
    user: "admin@k3d-dev",
    namespace: null,
    is_current: true,
    server: "https://0.0.0.0:6443",
    exec_command: null,
    auth: { kind: "clientCertificate", source: null },
  },
  {
    name: "gke-shop",
    cluster: "gke-shop",
    user: "gke-shop",
    namespace: null,
    is_current: false,
    server: "https://203.0.113.42",
    exec_command: "gke-gcloud-auth-plugin",
    auth: { kind: "exec" },
  },
  {
    name: "aks-staging",
    cluster: "aks-staging",
    user: "aks-staging",
    namespace: null,
    is_current: false,
    server: "https://staging.azmk8s.io",
    exec_command: "kubelogin get-token --server-id abc",
    auth: { kind: "exec" },
  },
  {
    name: "mystery",
    cluster: "mystery",
    user: "mystery",
    namespace: null,
    is_current: false,
    server: "https://mystery.example.com",
    exec_command: null,
    auth: { kind: "unrecognised" },
  },
];

function renderPane() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return {
    client,
    ...render(
      <QueryClientProvider client={client}>
        <ClustersSettings />
      </QueryClientProvider>
    ),
  };
}

describe("Clusters settings", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getKubeconfigPaths.mockResolvedValue([]);
    listContexts.mockResolvedValue(CONTEXTS);
    setKubeconfigPath.mockResolvedValue(undefined);
    useClusterStore.setState({
      currentContext: "k3d-dev",
      isConnected: true,
      live: ["k3d-dev"],
      failures: named({}),
    });
  });

  /** The row promised a default profile before its binding was known and again after an error. */
  it("only calls a plugin unbound after a successful read of its bindings", async () => {
    let reject!: (reason: Error) => void;
    const bindings = vi.mocked(commands.listContextBindings);
    bindings
      .mockReturnValueOnce(
        new Promise((_, fail) => {
          reject = fail;
        })
      )
      .mockResolvedValueOnce([]);
    renderPane();
    await screen.findByText("gke-shop");
    expect.soft(screen.queryByText(/No GCP profile is bound/)).toBeNull();
    await act(async () => reject(new Error("bindings locked")));
    await screen.findByText(/Could not read which profiles the contexts use/);
    expect.soft(screen.queryByText(/No GCP profile is bound/)).toBeNull();
    await userEvent.click(
      screen.getByRole("button", { name: "Try the read again" })
    );
    expect(await screen.findByText(/No GCP profile is bound/)).toBeVisible();
  });

  /** After a failed reread the old profile is no longer confirmed for that context. */
  it("hides an old binding when a reread fails", async () => {
    const { client } = renderPane();
    await screen.findByRole("button", { name: /GCP profile deploy/ });
    vi.mocked(commands.listContextBindings).mockRejectedValueOnce(
      new Error("bindings locked")
    );
    await act(() => client.refetchQueries());
    await screen.findByText(/Could not read which profiles the contexts use/);
    expect(
      screen.queryByRole("button", { name: /GCP profile deploy/ })
    ).toBeNull();
    expect.soft(screen.queryByText(/No GCP profile is bound/)).toBeNull();
  });

  describe("every row says whether it is connected", () => {
    const statusOf = (name: string) =>
      screen
        .getByText(name)
        .closest("div.grid")
        ?.querySelector("[data-testid=context-status]");

    /**
     * Dana's switch to an unreachable acme-prod-eu: the cluster she left is
     * still connected and the one she tried failed. Fails if a row reads
     * "connected" off the current context rather than the backend's
     * sessions, or the failure is read off the screen's passing error.
     */
    it("says connected for every held cluster and connect failed, with why, for the one that failed", async () => {
      useClusterStore.setState({
        currentContext: "gke-shop",
        isConnected: false,
        error: null,
        errorContext: null,
        live: ["k3d-dev"],
        failures: named({
          "gke-shop": { kind: "timeout", error: "deadline has elapsed" },
        }),
      });
      renderPane();
      await screen.findByText("gke-shop");

      expect(statusOf("k3d-dev")?.textContent).toBe("connected");
      expect(statusOf("gke-shop")?.textContent).toBe("connect failed");
      expect(statusOf("gke-shop")?.getAttribute("title")).toContain(
        "203.0.113.42 did not answer in time"
      );
    });

    /**
     * Live round 24: acme-prod-eu jumped above acme-staging when a connect to
     * it began, and back once staging reconnected. Fails if the order keys on
     * the connection in any way.
     */
    it("keeps its rows in the file's order whatever connects", async () => {
      const { container } = renderPane();
      await screen.findByText("gke-shop");
      const order = () =>
        [...container.querySelectorAll("div.grid .font-mono.text-xs")].map(
          (row) => row.textContent
        );
      const before = order();
      expect(before).toEqual(CONTEXTS.map((context) => context.name));

      act(() =>
        useClusterStore.setState({
          currentContext: "aks-staging",
          isConnected: false,
          live: ["k3d-dev"],
        })
      );
      expect(order()).toEqual(before);
    });
  });

  describe("every row says how it authenticates", () => {
    // If this fails the screen has gone back to listing contexts without
    // saying what each one needs to connect — which is the whole reframe.
    // A row that cannot be classified must say so rather than pick one:
    // a confident wrong sentence here is worse than the form it replaced.
    it("names the mechanism, the plugin, and admits when it cannot tell", async () => {
      const { container } = renderPane();
      await screen.findByText(/Client certificate/);
      const said = container.textContent?.replace(/\s+/g, " ") ?? "";

      expect(said).toContain("Client certificate, embedded in the file");
      expect(said).toContain("Runs gke-gcloud-auth-plugin for a token.");
      expect(said).toContain("Runs kubelogin for a token.");
      expect(said).toContain(
        "The file does not say how this context authenticates"
      );
    });

    // The file already knows the binary is absent. Learning it by pressing
    // connect and reading an error is the failure this replaced.
    it("blocks the row whose plugin is not on PATH, and only that row", async () => {
      renderPane();

      expect(await screen.findByText("cannot connect")).toBeVisible();
      expect(
        screen.getByText(/is not on the PATH this app sees/)
      ).toBeInTheDocument();
      // The plugin that is installed is not marked: a mark only where it
      // changes what you do.
      expect(screen.getAllByText("cannot connect")).toHaveLength(1);
    });

    it("shows the bound cloud profile on the row that uses it", async () => {
      renderPane();
      expect(
        await screen.findByRole("button", { name: /GCP profile deploy/ })
      ).toBeVisible();
    });
  });

  describe("a path applies without a Save button", () => {
    /** Tab used to remove Browse and commit a partial name before the picker could be opened. */
    it("reaches Browse with Tab and opens the picker with Enter without saving the draft", async () => {
      const { open } = await import("@tauri-apps/plugin-dialog");
      vi.mocked(open).mockResolvedValue("/chosen" as never);
      const user = userEvent.setup();
      const { client } = renderPane();
      await user.click(
        await screen.findByRole("button", { name: "Use another file" })
      );
      await user.paste("/draft");
      const browse = screen.getByRole("button", {
        name: "Browse for a kubeconfig file",
      });
      await user.tab();
      await waitFor(() => expect(client.isMutating()).toBe(0));
      expect.soft(browse).toHaveFocus();
      expect.soft(setKubeconfigPath).not.toHaveBeenCalled();
      await user.keyboard("{Enter}");
      await waitFor(() =>
        expect(setKubeconfigPath).toHaveBeenCalledExactlyOnceWith("/chosen")
      );
    });

    /** Enter commits the field itself without moving through the picker. */
    it("applies the typed replacement with Enter", async () => {
      const user = userEvent.setup();
      renderPane();
      await user.click(
        await screen.findByRole("button", { name: "Use another file" })
      );
      await user.paste("/by-key");
      await user.keyboard("{Enter}");
      await waitFor(() =>
        expect(setKubeconfigPath).toHaveBeenCalledExactlyOnceWith("/by-key")
      );
    });

    /** Radix catches Escape at the document, before the editor can cancel the draft. */
    it.each(["field", "browse"])(
      "cancels the draft from %s before Escape closes Settings",
      async (focus) => {
        const { SettingsOverlay } = await import("./SettingsOverlay");
        const { renderWithRouter } = await import("@/test/render");
        const user = userEvent.setup();
        useSettingsStore.getState().openSettings("clusters");
        await renderWithRouter(<SettingsOverlay />);
        await user.click(
          await screen.findByRole("button", { name: "Use another file" })
        );
        await user.paste("/discard");
        if (focus === "browse") await user.tab();
        await user.keyboard("{Escape}");
        expect.soft(setKubeconfigPath).not.toHaveBeenCalled();
        expect(useSettingsStore.getState().open).toBe(true);
        expect(
          screen.queryByRole("textbox", { name: "Kubeconfig file" })
        ).toBeNull();
        await waitFor(() =>
          expect(
            screen.getByRole("button", { name: "Use another file" })
          ).toHaveFocus()
        );
        await user.keyboard("{Escape}");
        await waitFor(() =>
          expect(useSettingsStore.getState().open).toBe(false)
        );
      }
    );

    // Every other setting in the app applies the moment it changes. If a
    // Save button comes back, or leaving the field stops committing, this
    // pane is once again the one place that asks twice.
    it("commits the kubeconfig path when the field loses focus", async () => {
      const user = userEvent.setup();
      renderPane();

      await user.click(
        await screen.findByRole("button", { name: "Use another file" })
      );
      const field = screen.getByRole("textbox", { name: "Kubeconfig file" });
      await user.type(field, "/tmp/other-kubeconfig");
      await user.tab();
      await user.tab();

      await waitFor(() =>
        expect(setKubeconfigPath).toHaveBeenCalledWith("/tmp/other-kubeconfig")
      );
      expect(
        screen.queryByRole("button", { name: /^Save/ })
      ).not.toBeInTheDocument();
    });

    /**
     * The rows come from the pane's own read of the contexts, and applying a
     * file is what re-reads it. Fails if the pane keys that read where the
     * kubeconfig change does not reach: the rows stay the old file's.
     */
    it("lists the new file's contexts once it applies", async () => {
      const user = userEvent.setup();
      renderPane();
      await screen.findByText(/Client certificate/);

      listContexts.mockResolvedValue([{ ...CONTEXTS[0], name: "other-file" }]);
      await user.click(
        screen.getByRole("button", { name: "Use another file" })
      );
      await user.type(
        screen.getByRole("textbox", { name: "Kubeconfig file" }),
        "/tmp/other-kubeconfig"
      );
      await user.tab();
      await user.tab();

      expect(await screen.findByText("other-file")).toBeInTheDocument();
    });

    it("offers no Save anywhere on the pane", async () => {
      renderPane();
      await screen.findByText(/Client certificate/);
      expect(screen.queryByRole("button", { name: /save/i })).toBeNull();
    });
  });

  /**
   * A work file and a home file, without pasting them into one — and the
   * half of it a native file dialog keeps out of reach of a live check.
   */
  describe("several kubeconfig files", () => {
    const pins = ["./gone", " shared\nconfig ", "/unresolved", "/kept"];
    const chooseFiles = () =>
      screen.findByRole("button", { name: "Choose files to keep" });
    const pinList = (paths: string[]) => ({
      candidates: paths.map((path) => ({
        path,
        exists:
          path === "./gone" ? false : path === "/unresolved" ? null : true,
        error: path === "/unresolved" ? "cannot check this path" : null,
        origin: "override",
        contexts: [],
      })),
      kubeconfig_env: null,
      counts: null,
      error: "Could not read the pinned files",
    });

    function renderPins() {
      getKubeconfigPaths.mockResolvedValue(pins);
      vi.mocked(commands.getKubeconfigSource).mockResolvedValueOnce(
        pinList(pins)
      );
      return renderPane();
    }

    /** Blurring an old editor after a refresh must not replace the new files. */
    it("discards a typed replacement when a new set of files arrives", async () => {
      const user = userEvent.setup();
      const { client } = renderPins();
      await screen.findByText("/kept");
      await user.click(
        screen.getByRole("button", { name: "Use another file" })
      );
      const field = screen.getByRole("textbox", { name: "Kubeconfig file" });
      await user.paste("/draft");
      expect(field).toHaveValue("/draft");
      await act(async () => {
        client.setQueryData(queryKeys.kubeconfigPaths(), ["/replacement"]);
        client.setQueryData(
          queryKeys.kubeconfigSource(),
          pinList(["/replacement"])
        );
      });
      await waitFor(() => expect(field).not.toBeInTheDocument());
      await user.tab();
      expect(setKubeconfigPath).not.toHaveBeenCalled();
    });

    /** A single removal cannot pass validation while another bad pin remains. */
    it("confirms two removals together and keeps the remaining names in order", async () => {
      const user = userEvent.setup();
      renderPins();
      await user.click(await chooseFiles());
      const dialog = within(screen.getByRole("dialog"));
      expect(dialog.getByRole("button", { name: "Apply" })).toBeDisabled();
      await user.click(dialog.getByRole("checkbox", { name: "./gone" }));
      await user.click(dialog.getByRole("checkbox", { name: "/unresolved" }));
      expect(
        dialog.getByRole("checkbox", { name: "shared\nconfig" })
      ).toBeChecked();
      expect(dialog.getByRole("checkbox", { name: "/kept" })).toBeChecked();
      expect(setKubeconfigPaths).not.toHaveBeenCalled();
      await user.click(dialog.getByRole("button", { name: "Apply" }));
      await waitFor(() =>
        expect(setKubeconfigPaths).toHaveBeenCalledExactlyOnceWith(
          [pins[1], pins[3]],
          pins
        )
      );
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    });

    /** An empty selection means the validated default lookup, never no source. */
    it("confirms a return to the default lookup when every pin is cleared", async () => {
      const user = userEvent.setup();
      renderPins();
      await user.click(await chooseFiles());
      const dialog = within(screen.getByRole("dialog"));
      for (const box of dialog.getAllByRole("checkbox")) await user.click(box);
      expect(commands.clearKubeconfigPath).not.toHaveBeenCalled();
      await user.click(
        dialog.getByRole("button", { name: "Use the default lookup" })
      );
      await waitFor(() =>
        expect(commands.clearKubeconfigPath).toHaveBeenCalledExactlyOnceWith(
          pins
        )
      );
      expect(setKubeconfigPaths).not.toHaveBeenCalled();
    });

    /** A selection belongs to the exact order that was shown, even across a quick Settings reopen. */
    it("forgets the selection on cancel, on closing Settings and on a change of pins", async () => {
      const user = userEvent.setup();
      useSettingsStore.getState().openSettings("clusters");
      const { client } = renderPins();
      for (const reason of ["cancel", "close", "replace"]) {
        await user.click(await chooseFiles());
        const dialog = within(screen.getByRole("dialog"));
        const box = dialog.getByRole("checkbox", { name: "./gone" });
        expect(box).toBeChecked();
        await user.click(box);
        if (reason === "cancel")
          await user.click(dialog.getByRole("button", { name: "Cancel" }));
        if (reason === "close")
          act(() => useSettingsStore.getState().closeSettings());
        if (reason === "replace") {
          const reordered = [...pins].reverse();
          await act(async () => {
            client.setQueryData(queryKeys.kubeconfigPaths(), reordered);
            client.setQueryData(
              queryKeys.kubeconfigSource(),
              pinList(reordered)
            );
          });
        }
        await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      }
      await user.click(await chooseFiles());
      expect(
        within(screen.getByRole("dialog")).getByRole("checkbox", {
          name: "./gone",
        })
      ).toBeChecked();
      expect(setKubeconfigPaths).not.toHaveBeenCalled();
      expect(commands.clearKubeconfigPath).not.toHaveBeenCalled();
    });

    /** A write queued behind another change must never delete the unseen file. */
    it("drops a draft if a new pin appears before confirmation", async () => {
      const user = userEvent.setup();
      const { client } = renderPins();
      await user.click(await chooseFiles());
      const dialog = within(screen.getByRole("dialog"));
      await user.click(dialog.getByRole("checkbox", { name: "./gone" }));
      const current = [...pins, "/new"];
      getKubeconfigPaths.mockResolvedValue(current);
      vi.mocked(commands.getKubeconfigSource).mockResolvedValueOnce(
        pinList(current)
      );
      await user.click(dialog.getByRole("button", { name: "Apply" }));
      await screen.findByText("/new");
      await waitFor(() => expect(client.isMutating()).toBe(0));
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(setKubeconfigPaths).not.toHaveBeenCalled();
      expect(commands.clearKubeconfigPath).not.toHaveBeenCalled();
    });

    /** Lists saved by other clients can contain the same path twice with a different file between them. */
    it("removes exactly the clicked occurrence of a repeated pin", async () => {
      const current = ["/one", "/two", "/one"];
      getKubeconfigPaths.mockResolvedValue(current);
      vi.mocked(commands.getKubeconfigSource).mockResolvedValueOnce({
        ...pinList(current),
        counts: { contexts: 0, clusters: 0, users: 0 },
        error: null,
      });
      renderPane();
      const remove = await screen.findAllByRole("button", {
        name: "Stop reading this file",
      });
      await userEvent.click(remove[2]);
      await waitFor(() =>
        expect(setKubeconfigPaths).toHaveBeenCalledExactlyOnceWith(
          ["/one", "/two"],
          current
        )
      );
    });

    /** A failed lookup used to hide the whole list, including the button that could fix it. */
    it("keeps every pin and removes only the path that could not be checked", async () => {
      const bad = "./work/blocked";
      const other = "/work/blocked";
      const paths = [bad, other, " shared\nconfig "];
      getKubeconfigPaths.mockResolvedValue(paths);
      vi.mocked(commands.getKubeconfigSource).mockResolvedValueOnce({
        candidates: paths.map((path) => ({
          path,
          exists: path === bad ? null : true,
          error: path === bad ? "permission denied" : null,
          origin: "override",
          contexts: [],
        })),
        kubeconfig_env: null,
        counts: null,
        error: "Could not load the selection",
      });
      renderPane();
      const problem = (
        await screen.findByText(bad, { selector: "li span" })
      ).closest("li")!;
      const healthy = screen.getByText(other).closest("li")!;
      expect.soft(problem).toHaveTextContent("permission denied");
      expect.soft(problem).toHaveTextContent("could not check this file");
      expect.soft(healthy).toHaveTextContent("not read");
      expect
        .soft(screen.queryAllByText("this file is not there"))
        .toHaveLength(0);
      expect
        .soft(screen.getByRole("button", { name: "Add a file" }))
        .toBeDisabled();
      await userEvent.click(
        within(problem).getByRole("button", { name: "Stop reading this file" })
      );
      await waitFor(() =>
        expect(setKubeconfigPaths).toHaveBeenCalledExactlyOnceWith(
          [other, paths[2]],
          paths
        )
      );
    });

    /** The reader can lose access to a file or its parent while the picker is open. */
    it.each([
      { exists: null, error: "Cannot check /denied" },
      { exists: true, error: null },
    ])(
      "does not extend an unreadable selection after the picker closes (exists = $exists)",
      async ({ exists, error }) => {
        const { open } = await import("@tauri-apps/plugin-dialog");
        vi.mocked(open).mockImplementationOnce(async () => {
          vi.mocked(commands.getKubeconfigSource).mockResolvedValueOnce({
            candidates: [
              {
                path: "/kept",
                origin: "env",
                exists: true,
                error: null,
                contexts: [],
              },
              { path: "/denied", origin: "env", exists, error, contexts: [] },
            ],
            counts: null,
            kubeconfig_env: "/kept:/denied",
            error: "Cannot read /denied",
          });
          return "/new" as never;
        });
        const { client } = renderPane();
        const add = screen.getByRole("button", { name: "Add a file" });
        await waitFor(() => expect(add).toBeEnabled());
        await userEvent.click(add);
        expect(await screen.findByText(/Cannot read \/denied/)).toBeVisible();
        await waitFor(() => expect(client.isMutating()).toBe(0));
        expect(setKubeconfigPaths).not.toHaveBeenCalled();
        expect(screen.getByText("/denied")).toBeVisible();
        expect(add).toBeDisabled();
      }
    );

    /** The source read can still describe saved pins when a parallel read has already seen their removal. */
    it("does not restore a removed pin as a default file while adding", async () => {
      const { open } = await import("@tauri-apps/plugin-dialog");
      vi.mocked(open).mockImplementationOnce(async () => {
        getKubeconfigPaths.mockResolvedValue([]);
        vi.mocked(commands.getKubeconfigSource).mockResolvedValueOnce({
          candidates: [
            {
              path: "/removed",
              origin: "override",
              exists: true,
              error: null,
              contexts: [],
            },
          ],
          counts: { contexts: 0, clusters: 0, users: 0 },
          kubeconfig_env: null,
          error: null,
        });
        return "/new" as never;
      });
      getKubeconfigPaths.mockResolvedValue(["/removed"]);
      const { client } = renderPane();
      const add = screen.getByRole("button", { name: "Add a file" });
      await waitFor(() => expect(add).toBeEnabled());
      await userEvent.click(add);
      await waitFor(() =>
        expect(getKubeconfigPaths.mock.calls.length).toBeGreaterThan(1)
      );
      await waitFor(() => expect(client.isMutating()).toBe(0));
      expect(setKubeconfigPaths).not.toHaveBeenCalled();
      expect(screen.queryByText("/removed")).toBeNull();
    });

    /** A missing default file is the normal first launch and cannot block pinning a first file. */
    it("can add a first file when the default lookup found none", async () => {
      const { open } = await import("@tauri-apps/plugin-dialog");
      vi.mocked(open).mockResolvedValueOnce("/new" as never);
      const absent = {
        candidates: [
          {
            path: "/gone",
            origin: "default",
            exists: false,
            error: null,
            contexts: [],
          },
        ],
        counts: null,
        kubeconfig_env: null,
        error: "file not found",
      };
      vi.mocked(commands.getKubeconfigSource)
        .mockResolvedValueOnce(absent)
        .mockResolvedValueOnce(absent);
      renderPane();
      const add = screen.getByRole("button", { name: "Add a file" });
      await waitFor(() => expect(add).toBeEnabled());
      await userEvent.click(add);
      await waitFor(() =>
        expect(setKubeconfigPaths).toHaveBeenCalledExactlyOnceWith(["/new"], [])
      );
    });

    /** A single-line field silently rewrites a pasted filename before blur. */
    it("preserves spaces and line feeds when a path is pasted and applied", async () => {
      const user = userEvent.setup();
      renderPane();
      await user.click(
        await screen.findByRole("button", { name: "Use another file" })
      );
      const path = " ./prod\nconfig ";
      await user.paste(path);
      await user.tab();
      await user.tab();
      await waitFor(() =>
        expect(setKubeconfigPath).toHaveBeenCalledExactlyOnceWith(path)
      );
    });

    /** A missing file neither supplied a context nor took part in the merge. */
    it("names the file that supplied the contexts after the first path disappeared", async () => {
      vi.mocked(commands.getKubeconfigSource).mockResolvedValueOnce({
        candidates: [
          {
            path: "/gone",
            exists: false,
            error: null,
            contexts: [],
            origin: "env",
          },
          {
            path: "/work",
            exists: true,
            error: null,
            contexts: ["gke-shop"],
            origin: "env",
          },
        ],
        kubeconfig_env: "/gone:/work",
        counts: { contexts: 1, clusters: 1, users: 1 },
        error: null,
      });
      renderPane();
      await screen.findByText(/named by \$KUBECONFIG/);
      expect(
        screen
          .getAllByText("/work")
          .some(
            (node) =>
              !node.closest("li") &&
              node.nextElementSibling?.textContent?.includes("1 context")
          )
      ).toBe(true);
      expect(screen.queryByText(/merged with|merged in this order/)).toBeNull();
    });

    /** A failed parse has no merged result to describe. */
    it("keeps a failed merge distinct from a successful read of both files", async () => {
      vi.mocked(commands.getKubeconfigSource).mockResolvedValueOnce({
        candidates: ["/a", "/b"].map((path) => ({
          path,
          exists: true,
          error: null,
          contexts: [],
          origin: "env",
        })),
        kubeconfig_env: "/a:/b",
        counts: null,
        error: "Cannot read /b",
      });
      renderPane();
      await screen.findByText(/Cannot read \/b/);
      expect(
        screen.queryAllByText(/merged with|merged in this order/)
      ).toHaveLength(0);
    });

    /** Submitting the name of a different file can switch the cluster under a live context. */
    it("keeps a trailing space in an edited filename", async () => {
      const user = userEvent.setup();
      renderPane();
      await user.click(
        await screen.findByRole("button", { name: "Use another file" })
      );
      await user.type(
        screen.getByRole("textbox", { name: "Kubeconfig file" }),
        "/tmp/prod "
      );
      await user.tab();
      await user.tab();
      await waitFor(() =>
        expect(setKubeconfigPath).toHaveBeenCalledExactlyOnceWith("/tmp/prod ")
      );
    });

    /** A textarea normalises CR and CRLF to LF, which on Unix can name a different file. */
    it.each(["/tmp/prod\rconfig", "/tmp/prod\r\nconfig"])(
      "offers Browse instead of changing the line endings of %j",
      async (path) => {
        const { open } = await import("@tauri-apps/plugin-dialog");
        vi.mocked(open).mockResolvedValue(path + "X");
        getKubeconfigPaths.mockResolvedValue([path]);
        const user = userEvent.setup();
        renderPane();
        await screen.findByRole("button", { name: "Use the default lookup" });
        await user.click(
          screen.getByRole("button", { name: "Use another file" })
        );
        const field = screen.getByRole("textbox", { name: "Kubeconfig file" });
        expect.soft(field).toHaveValue("");
        expect.soft(field).toHaveAccessibleDescription(/carriage return/i);
        await user.tab();
        const browse = screen.getByRole("button", {
          name: "Browse for a kubeconfig file",
        });
        expect(browse).toHaveFocus();
        expect(setKubeconfigPath).not.toHaveBeenCalled();
        await user.keyboard("{Enter}");
        await waitFor(() =>
          expect(setKubeconfigPath).toHaveBeenCalledExactlyOnceWith(path + "X")
        );
      }
    );

    /** A pasted CR must not silently open the similarly named LF file. */
    it("refuses a pasted carriage return before the editor can normalise it", async () => {
      const user = userEvent.setup();
      const { client } = renderPane();
      const replace = screen.getByRole("button", { name: "Use another file" });
      await waitFor(() => expect(replace).toBeEnabled());
      await user.click(replace);
      await user.paste("/tmp/work\r\nprod");
      const field = screen.getByRole("textbox", { name: "Kubeconfig file" });
      expect.soft(field).toHaveValue("");
      expect.soft(field).toHaveAccessibleDescription(/carriage return/i);
      await user.tab();
      await user.tab();
      await waitFor(() => expect(client.isMutating()).toBe(0));
      expect(setKubeconfigPath).not.toHaveBeenCalled();
    });

    /** A rejected drop must not commit an older draft on blur either. */
    it("leaves a partial path unsaved after dropping a name with a carriage return", async () => {
      const user = userEvent.setup();
      const { client } = renderPane();
      const replace = screen.getByRole("button", { name: "Use another file" });
      await waitFor(() => expect(replace).toBeEnabled());
      await user.click(replace);
      await user.paste("/draft");
      const field = screen.getByRole("textbox", { name: "Kubeconfig file" });
      fireEvent.drop(field, { dataTransfer: { getData: () => "/work\rprod" } });
      expect(field).toHaveAccessibleDescription(/carriage return/i);
      await user.keyboard("{Enter}");
      await waitFor(() => expect(client.isMutating()).toBe(0));
      expect(setKubeconfigPath).not.toHaveBeenCalled();
    });

    /** A single-line input strips newlines even without a keystroke. */
    it.each(["/tmp/prod ", "/tmp/prod\nconfig"])(
      "leaves an untouched pin %j alone on blur",
      async (path) => {
        getKubeconfigPaths.mockResolvedValue([path]);
        const user = userEvent.setup();
        const { client } = renderPane();
        await screen.findByRole("button", { name: "Use the default lookup" });
        await user.click(
          screen.getByRole("button", { name: "Use another file" })
        );
        await user.tab();
        await user.tab();
        await waitFor(() => expect(client.isMutating()).toBe(0));
        expect(setKubeconfigPath).not.toHaveBeenCalled();
      }
    );

    /** A file that is missing, empty or unreadable is not evidence that its names were duplicates. */
    it.each([null, "file unreadable"])(
      "describes empty and missing files without guessing about duplicates (%s)",
      async (error) => {
        vi.mocked(commands.getKubeconfigSource).mockResolvedValueOnce({
          candidates: [
            {
              path: "/gone",
              exists: false,
              error: null,
              contexts: [],
              origin: "env",
            },
            {
              path: "/empty",
              exists: true,
              error: null,
              contexts: [],
              origin: "env",
            },
            {
              path: "/live",
              exists: true,
              error: null,
              contexts: error ? [] : ["gke-shop"],
              origin: "env",
            },
          ],
          kubeconfig_env: "/gone:/empty:/live",
          counts: error ? null : { contexts: 1, clusters: 1, users: 1 },
          error,
        });
        renderPane();
        const empty = (
          await screen.findByText("/empty", { selector: "li span" })
        ).closest("li");
        expect(empty).toHaveTextContent(error ? /not read/i : "0 contexts");
        expect(
          screen.queryAllByText(/every context here is also/)
        ).toHaveLength(0);
        if (!error) {
          const [file, row] = screen.getAllByText("/live");
          expect(file.closest("li")).toHaveTextContent("1 context");
          expect(row).toBeVisible();
        }
      }
    );

    /** Adding before the existing sources are known could replace all of them. */
    it("waits for the initial source instead of promising no files", async () => {
      vi.mocked(commands.getKubeconfigSource).mockImplementationOnce(
        () => new Promise(() => {})
      );
      renderPane();
      expect(
        await screen.findByRole("button", { name: "Add a file" })
      ).toBeDisabled();
      expect(screen.queryByText("no kubeconfig")).toBeNull();
      expect(screen.getByText("Reading the file…")).toBeVisible();
    });

    /** Until all saved files arrive there is no selection the reader can replace. */
    it("waits for the saved files before enabling replacement", async () => {
      let finish!: () => void;
      getKubeconfigPaths.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = () => resolve(["/work", "/home"]);
          })
      );
      renderPane();
      const replace = await screen.findByRole("button", {
        name: "Use another file",
      });
      expect.soft(replace).toBeDisabled();
      await act(async () => finish());
      await waitFor(() => expect(replace).toBeEnabled());
      expect(
        await screen.findByRole("button", { name: "Use the default lookup" })
      ).toBeEnabled();
    });

    /** After a refused read an empty list would turn Add into Replace. */
    it("cannot add to unread pins and retries the failed read", async () => {
      getKubeconfigPaths.mockRejectedValueOnce(new Error("pins unavailable"));
      renderPane();
      const reason = await screen.findByText(/pins unavailable/);
      expect(screen.getByRole("button", { name: "Add a file" })).toBeDisabled();
      expect
        .soft(screen.getByRole("button", { name: "Use another file" }))
        .toBeDisabled();
      await userEvent.setup().click(
        screen.getByRole("button", {
          name: /try again|ask again|read again/i,
        })
      );
      await waitFor(() => expect(reason).not.toBeInTheDocument());
      expect(screen.getByRole("button", { name: "Add a file" })).toBeEnabled();
      expect(
        screen.getByRole("button", { name: "Use another file" })
      ).toBeEnabled();
    });

    /** A second write during Add's source read can undo a removal or lose the new path. */
    it("keeps all file edits disabled from picking through the write", async () => {
      const paths = ["/one", "/two"];
      const source = {
        candidates: paths.map((path) => ({
          path,
          exists: true,
          error: null,
          contexts: [],
          origin: "override",
        })),
        kubeconfig_env: null,
        counts: null,
        error: null,
      };
      getKubeconfigPaths.mockResolvedValue(paths);
      vi.mocked(commands.getKubeconfigSource).mockResolvedValueOnce(source);
      const { open } = await import("@tauri-apps/plugin-dialog");
      vi.mocked(open).mockResolvedValueOnce("/three" as never);
      renderPane();
      const add = screen.getByRole("button", { name: "Add a file" });
      await waitFor(() => expect(add).toBeEnabled());
      const remove = screen.getAllByRole("button", {
        name: "Stop reading this file",
      })[1];
      const clear = screen.getByRole("button", {
        name: "Use the default lookup",
      });
      const replace = screen.getByRole("button", { name: "Use another file" });
      let finishRead!: () => void;
      let finishWrite!: () => void;
      vi.mocked(commands.getKubeconfigSource).mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishRead = () => resolve(source);
          })
      );
      setKubeconfigPaths.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishWrite = () => resolve(undefined);
          })
      );
      await userEvent.setup().click(add);
      await waitFor(() => expect(finishRead).toBeDefined());
      try {
        for (const action of [add, remove, clear, replace])
          expect.soft(action).toBeDisabled();
      } finally {
        await act(async () => finishRead());
      }
      await waitFor(() => expect(finishWrite).toBeDefined());
      try {
        expect(setKubeconfigPaths).toHaveBeenCalledExactlyOnceWith(
          [...paths, "/three"],
          paths
        );
        for (const action of [add, remove, clear, replace])
          expect.soft(action).toBeDisabled();
      } finally {
        await act(async () => finishWrite());
      }
      await waitFor(() => expect(add).toBeEnabled());
    });

    /** A watcher reset during Add must not lose the selection or restore the files it superseded. */
    it("adds to the replacement source if the watcher resets a pending lookup", async () => {
      const { open } = await import("@tauri-apps/plugin-dialog");
      vi.mocked(open).mockResolvedValueOnce("/new" as never);
      const { client } = renderPane();
      const add = screen.getByRole("button", { name: "Add a file" });
      await waitFor(() => expect(add).toBeEnabled());
      const source = (path: string) => ({
        candidates: [
          { path, exists: true, error: null, contexts: [], origin: "env" },
        ],
        kubeconfig_env: path,
        counts: null,
        error: null,
      });
      let old!: () => void;
      let refreshed!: () => void;
      vi.mocked(commands.getKubeconfigSource)
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              old = () => resolve(source("/old"));
            })
        )
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              refreshed = () => resolve(source("/replacement"));
            })
        );
      await userEvent.setup().click(add);
      await waitFor(() => expect(old).toBeDefined());
      let reset!: Promise<void>;
      act(() => {
        reset = client.resetQueries({ queryKey: queryKeys.kubeconfigSource() });
      });
      await waitFor(() => expect(refreshed).toBeDefined());
      await act(async () => old());
      expect(setKubeconfigPaths).not.toHaveBeenCalled();
      await act(async () => {
        refreshed();
        await reset;
      });
      await waitFor(() =>
        expect(setKubeconfigPaths).toHaveBeenCalledExactlyOnceWith(
          ["/replacement", "/new"],
          []
        )
      );
    });

    /** The picker can stay open across a file change. Only the new paths may be extended. */
    it("adds to the paths in force when the picker returns", async () => {
      const { open } = await import("@tauri-apps/plugin-dialog");
      let picked!: () => void;
      vi.mocked(open).mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            picked = () => resolve("/home/u/new.yaml" as never);
          })
      );
      const { client } = renderPane();
      const button = screen.getByRole("button", { name: "Add a file" });
      await waitFor(() => expect(button).toBeEnabled());
      await userEvent.setup().click(button);
      getKubeconfigPaths.mockResolvedValue(["/home/u/changed.yaml"]);
      await act(() =>
        client.resetQueries({ queryKey: queryKeys.kubeconfigPaths() })
      );
      await act(async () => picked());
      await waitFor(() =>
        expect(setKubeconfigPaths).toHaveBeenCalledWith(
          ["/home/u/changed.yaml", "/home/u/new.yaml"],
          ["/home/u/changed.yaml"]
        )
      );
    });

    /** A file selection cannot replace unread paths if a refresh fails in the meantime. */
    it("does not save the selected paths alone after a failed re-read", async () => {
      const { open } = await import("@tauri-apps/plugin-dialog");
      vi.mocked(open).mockImplementationOnce(async () => {
        getKubeconfigPaths.mockRejectedValueOnce(
          new Error("cannot check current pins")
        );
        return "/home/u/new.yaml" as never;
      });
      renderPane();
      const button = screen.getByRole("button", { name: "Add a file" });
      await waitFor(() => expect(button).toBeEnabled());
      await userEvent.setup().click(button);
      await screen.findByText(/cannot check current pins/);
      expect(setKubeconfigPaths).not.toHaveBeenCalled();
    });

    it("adds to what is being read rather than replacing it", async () => {
      const { open } = await import("@tauri-apps/plugin-dialog");
      vi.mocked(open).mockResolvedValue("/home/u/work.yaml" as never);

      const user = userEvent.setup();
      renderPane();
      await user.click(
        await screen.findByRole("button", { name: "Add a file" })
      );

      // Nothing is pinned, so the app is reading `$KUBECONFIG` or the default
      // path. Starting from the empty pin list would make Add a file mean
      // replace this file, dropping the clusters visible a second earlier.
      await waitFor(() =>
        expect(setKubeconfigPaths).toHaveBeenCalledWith(
          ["/home/u/.kube/config", "/home/u/work.yaml"],
          []
        )
      );
    });

    it("keeps the order it was given, because the order is the merge", async () => {
      getKubeconfigPaths.mockResolvedValue(["/home/u/work.yaml"]);
      const { open } = await import("@tauri-apps/plugin-dialog");
      vi.mocked(open).mockResolvedValue([
        "/home/u/home.yaml",
        "/home/u/lab.yaml",
      ] as never);

      const user = userEvent.setup();
      renderPane();
      await user.click(
        await screen.findByRole("button", { name: "Add a file" })
      );

      await waitFor(() =>
        expect(setKubeconfigPaths).toHaveBeenCalledWith(
          ["/home/u/work.yaml", "/home/u/home.yaml", "/home/u/lab.yaml"],
          ["/home/u/work.yaml"]
        )
      );
    });

    /** The merge ignores a repeat, and a list with one twice reads as a slip. */
    it("does not pin the same file twice", async () => {
      getKubeconfigPaths.mockResolvedValue(["/home/u/work.yaml"]);
      const { open } = await import("@tauri-apps/plugin-dialog");
      vi.mocked(open).mockResolvedValue("/home/u/work.yaml" as never);

      const user = userEvent.setup();
      renderPane();
      await user.click(
        await screen.findByRole("button", { name: "Add a file" })
      );

      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(setKubeconfigPaths).not.toHaveBeenCalled();
    });

    it("changes nothing when the dialog is cancelled", async () => {
      const { open } = await import("@tauri-apps/plugin-dialog");
      vi.mocked(open).mockResolvedValue(null as never);

      const user = userEvent.setup();
      renderPane();
      await user.click(
        await screen.findByRole("button", { name: "Add a file" })
      );

      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(setKubeconfigPaths).not.toHaveBeenCalled();
    });
  });

  describe("a context list that could not be read", () => {
    /** A repaired file must re-enable Add even when the reader retries at the lower error. */
    it("rechecks both the source and the context list from the context retry", async () => {
      const path = "/work/" + "a".repeat(200) + "/config";
      const error = "Cannot check " + path;
      vi.mocked(commands.getKubeconfigSource).mockResolvedValueOnce({
        candidates: [
          { path, origin: "env", exists: null, contexts: [], error },
        ],
        kubeconfig_env: path,
        counts: null,
        error,
      });
      listContexts.mockRejectedValueOnce(new Error(error));
      renderPane();
      const lower = (
        await screen.findByText(
          "Could not read the contexts from the kubeconfig."
        )
      ).closest<HTMLElement>('[role="status"]')!;
      expect(lower).toHaveTextContent(error);
      expect.soft(lower).toHaveClass("wrap-anywhere");
      const add = screen.getByRole("button", { name: "Add a file" });
      expect(add).toBeDisabled();
      await userEvent.click(
        within(lower).getByRole("button", { name: "Try the read again" })
      );
      expect(await screen.findByText("k3d-dev")).toBeVisible();
      await waitFor(() => expect(add).toBeEnabled());
      expect(screen.queryAllByText(new RegExp(path))).toHaveLength(0);
    });

    /**
     * A failed `listContexts` rendered "This file names no contexts", which
     * sent the reader to fix a file that was fine. Fails if the failure
     * falls through to the empty sentence, or offers no way to ask again.
     */
    it("says it could not read them, with a retry, and never that the file names none", async () => {
      listContexts.mockRejectedValueOnce(new Error("permission denied"));
      const user = userEvent.setup();
      renderPane();

      expect(
        await screen.findByText(
          "Could not read the contexts from the kubeconfig."
        )
      ).toBeInTheDocument();
      expect(screen.queryByText("This file names no contexts")).toBeNull();

      await user.click(
        screen.getByRole("button", { name: "Try the read again" })
      );
      expect(await screen.findByText("k3d-dev")).toBeInTheDocument();
    });
  });
});
