import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { queryKeys } from "@/lib/query-keys";
import { useWriteLog } from "@/stores/writeLogStore";
import { useDependenciesStore } from "@/stores/dependenciesStore";
import { invoke } from "@tauri-apps/api/core";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type { HelmReleaseDetail } from "@/generated/types";
import { useWindowActivity } from "@/lib/window-activity";
import { WITHHELD_MARKER } from "@/lib/withheld";
import { useClusterStore } from "@/stores/clusterStore";
import { renderWithRouter } from "@/test/render";
import { HelmDetail } from "./HelmDetail";

const web: HelmReleaseDetail = {
  name: "web",
  namespace: "team-a",
  revision: 3,
  status: "deployed",
  chart: "nginx",
  chartVersion: "1.0.0",
  appVersion: "1.0.0",
  firstDeployed: "2026-09-01T10:00:00Z",
  lastDeployed: "2026-09-05T10:00:00Z",
  description: null,
  values: {},
  manifest: "",
  notes: null,
  withheld: { values: [], manifest: [], notes: false },
};

/** How the cluster answers for the release and its history, per test. */
const history = vi.hoisted(() => ({
  answer: (): Promise<unknown> => Promise.resolve([]),
}));
const detail = vi.hoisted(() => ({ answer: null as unknown }));

vi.mock("../../../-yaml", () => ({
  YamlEditor: ({ value }: { value: string }) => (
    <pre data-testid="yaml-editor">{value}</pre>
  ),
  YamlEditorAction: () => null,
}));

beforeEach(() => {
  useClusterStore.setState({ isConnected: true, currentContext: "prod" });
  useDependenciesStore.setState({ helm: null });
  detail.answer = web;
  history.answer = () => Promise.resolve([]);
  vi.mocked(invoke).mockImplementation(async (command: string) => {
    if (command === "get_helm_release_detail") return detail.answer;
    if (command === "get_helm_history") return history.answer();
    if (
      command === "detect_in_cluster_extensions" ||
      command.startsWith("list_")
    )
      return [];
    return null;
  });
});

const open = (tab = "history") =>
  renderWithRouter(<HelmDetail />, {
    at: `/c/prod/helm/native/team-a/web?tab=${tab}`,
    route: "/c/$cluster/helm/$source/$namespace/$name",
  });

describe("changes to a Helm release", () => {
  /** A protected description may contain a failed provider connection rather than a key. */
  it.each(["overview", "history"])(
    "translates a hidden release description on %s",
    async (tab) => {
      detail.answer = { ...web, description: WITHHELD_MARKER };
      history.answer = () =>
        Promise.resolve([
          { ...web, updated: web.lastDeployed, description: WITHHELD_MARKER },
        ]);
      const { container } = await open(tab);
      expect(await screen.findByText("text hidden")).toBeInTheDocument();
      expect(container.textContent).not.toContain(WITHHELD_MARKER);
    }
  );

  beforeEach(() => {
    useDependenciesStore.setState({
      helm: {
        available: true,
        version: "3",
        path: "/usr/bin/helm",
        error: null,
        searchedPaths: [],
      },
    });
  });

  /** A rejected promise was caught too early, so the confirmation disappeared without its answer. */
  it("keeps the uninstall answer in the dialog and protects against an Enter retry", async () => {
    useWriteLog.setState({ records: [] });
    const { router } = await open("overview");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Uninstall" }));
    const dialog = within(await screen.findByRole("alertdialog"));
    const invokeCommand = vi.mocked(invoke);
    invokeCommand.mockClear();
    const current = invokeCommand.getMockImplementation()!;
    invokeCommand.mockImplementation(async (command, ...args) => {
      if (command === "helm_uninstall")
        throw { code: "NO_ANSWER", message: "reply lost" };
      return current(command, ...args);
    });
    await user.type(dialog.getByRole("textbox"), "web{Enter}");
    expect(await dialog.findByText(/reply lost/)).toBeVisible();
    expect(useWriteLog.getState().records.map((row) => row.outcome)).toEqual([
      "unanswered",
    ]);
    await user.keyboard("{Enter}");
    expect(
      invokeCommand.mock.calls.filter(([name]) => name === "helm_uninstall")
    ).toHaveLength(1);
    expect(router.state.location.pathname).toBe(
      "/c/prod/helm/native/team-a/web"
    );
  });

  /** A second installation can reuse even the old revision number. Its deployment time differs. */
  it("withdraws a typed uninstall if the release is installed again under its name", async () => {
    const { client } = await open("overview");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Uninstall" }));
    const dialog = within(await screen.findByRole("alertdialog"));
    await user.type(dialog.getByRole("textbox"), "web");
    detail.answer = {
      ...web,
      firstDeployed: "2026-11-21T10:00:00Z",
      lastDeployed: "2026-11-21T10:00:00Z",
    };
    await act(() =>
      client.refetchQueries({
        queryKey: queryKeys.helm.release(web.namespace, web.name),
        exact: true,
      })
    );
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(screen.getByRole("button", { name: "Uninstall" })).toBeEnabled();
  });

  /** The same name can refer to a fresh installation after a read has failed. */
  it("withdraws a rollback and keeps cached release details read-only", async () => {
    const { client } = await open("overview");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Roll back" }));
    await screen.findByRole("alertdialog");
    vi.mocked(invoke).mockImplementation(async (command: string) => {
      if (command === "get_helm_release_detail")
        throw { code: "NO_ANSWER", message: "release unread" };
      if (command === "get_helm_history" || command.startsWith("list_"))
        return [];
      return undefined;
    });
    await act(() =>
      client.refetchQueries({
        queryKey: queryKeys.helm.release(web.namespace, web.name),
        exact: true,
      })
    );
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("web");
    expect(screen.getByRole("button", { name: "Roll back" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Uninstall" })).toBeDisabled();
  });
});

describe("a release its page found gone", () => {
  /**
   * The page read its release once and never again: uninstalled and
   * installed again under its name, it stayed "no longer exists" until the
   * page was opened anew. Fails if a release the page found gone is not
   * asked for again when the reader comes back.
   */
  it("is found once it is installed again under its name", async () => {
    vi.mocked(invoke).mockImplementation(async (command: string) => {
      if (command === "get_helm_release_detail") {
        if (detail.answer) return detail.answer;
        throw { code: "NOT_FOUND", message: "release: not found" };
      }
      if (command === "get_helm_history") return [];
      if (command.startsWith("list_")) return [];
      return undefined;
    });
    detail.answer = null;
    await open("overview");
    await screen.findByRole("button", { name: "Go back" });
    expect(
      screen.getByText("This Helm release does not exist.")
    ).toBeInTheDocument();

    detail.answer = web;
    act(() => useWindowActivity.setState({ focused: false }));
    act(() => useWindowActivity.setState({ focused: true }));

    await waitFor(() =>
      expect(screen.queryByText("This Helm release does not exist.")).toBeNull()
    );
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("web");
  });
});

/** The release as the backend hands it over with a private key withheld. */
const keyed: HelmReleaseDetail = {
  ...web,
  values: { password: "hunter2", privateKey: WITHHELD_MARKER },
  manifest: [
    "---",
    "# Source: keys/templates/secret.yaml",
    "apiVersion: v1",
    "kind: Secret",
    "metadata: {name: web-key}",
    "stringData:",
    `  tls.key: '${WITHHELD_MARKER}'`,
    "---",
    "# Source: keys/templates/broken.yaml",
    `'${WITHHELD_MARKER}'`,
    "",
  ].join("\n"),
  notes: WITHHELD_MARKER,
  withheld: {
    values: ["privateKey"],
    manifest: [
      {
        position: 1,
        source: "keys/templates/secret.yaml",
        kind: "Secret",
        name: "web-key",
        what: { says: "keys", keys: ["tls.key"] },
      },
      {
        position: 2,
        source: "keys/templates/broken.yaml",
        kind: null,
        name: null,
        what: { says: "unread" },
      },
    ],
    notes: true,
  },
};

describe("a Helm release with a private key in it", () => {
  beforeEach(() => {
    detail.answer = keyed;
  });

  /**
   * The Values tab drew the key in full, and with it withheld would draw the
   * app's placeholder as a value of the release. Fails if the tab does not
   * say the app put it there and where, or says so of a release with none.
   */
  it("says on the Values tab where the app withheld a key", async () => {
    const { unmount } = await open("values");

    expect(await screen.findByRole("note")).toHaveTextContent(
      /^Withheld: privateKey\. The release is untouched/
    );
    expect(screen.getByTestId("yaml-editor")).toHaveTextContent("hunter2");
    unmount();

    detail.answer = web;
    await open("values");
    await screen.findByTestId("yaml-editor");
    expect(screen.queryByRole("note")).toBeNull();
  });

  /**
   * Fails if the Manifest tab draws the placeholder with no word that it is
   * the app's, or does not name the document it stands in.
   */
  it("says on the Manifest tab which document held it, and which was withheld whole", async () => {
    await open("manifest");

    const [keys, whole] = await screen.findAllByRole("note");
    expect(keys).toHaveTextContent(
      /^Withheld in Secret web-key \(keys\/templates\/secret\.yaml\): tls\.key\./
    );
    expect(whole).toHaveTextContent(
      /^Withheld whole: document 2 \(keys\/templates\/broken\.yaml\)\./
    );
  });

  /**
   * Notes that print a key arrive as the placeholder. Drawn, it read as the
   * chart's own note. Fails if the placeholder is drawn, or the tab does not
   * say the notes were withheld.
   */
  it("says the notes were withheld instead of drawing the placeholder", async () => {
    await open("notes");

    expect(await screen.findByRole("note")).toHaveTextContent(
      /^Rubick hid these notes to protect private keys or provider settings\./
    );
    expect(screen.queryByText(WITHHELD_MARKER)).toBeNull();
  });

  /**
   * A document withheld whole is an object the Resources tab cannot list.
   * Fails if the tab counts what it lists as the whole release, or does not
   * say which document is missing.
   */
  it("says on the Resources tab which document it could not list, and counts a floor", async () => {
    await open("resources");

    expect(await screen.findByRole("note")).toHaveTextContent(
      /^Not listed: document 2 \(keys\/templates\/broken\.yaml\)\./
    );
    expect(screen.getByRole("tab", { name: /Resources/ })).toHaveTextContent(
      "1+"
    );
  });
});

describe("a Helm release's History tab", () => {
  /**
   * A history read that failed read "History 0" over "No history: Helm
   * keeps none for this release". Fails if the tab or its body states none
   * for a history nobody could read.
   */
  it("says the history could not be read, on the tab and in it", async () => {
    history.answer = () =>
      Promise.reject({ code: "PERMISSION_DENIED", message: "forbidden" });
    await open();

    expect(
      await screen.findByText("Could not read this release's history.")
    ).toBeInTheDocument();
    expect(screen.queryByText(/No history/)).toBeNull();
    expect(
      screen.getByRole("tab", { name: /History/ }).textContent
    ).not.toMatch(/\d/);
  });

  /** Fails if a history still on its way is counted as none. */
  it("wears no number while the history is still being read", async () => {
    history.answer = () => new Promise(() => {});
    await open();

    expect(
      await screen.findByRole("tab", { name: /History/ })
    ).not.toHaveTextContent(/\d/);
  });
});
