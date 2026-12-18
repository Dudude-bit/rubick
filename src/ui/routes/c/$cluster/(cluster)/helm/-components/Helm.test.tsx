import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("@/lib/commands", () => ({
  commands: {
    listHelmReleasesIn: vi.fn(),
    forgetDiscovery: vi.fn(async () => undefined),
    listNamespaces: vi.fn(async () => []),
    listHelmRepos: vi.fn(async () => []),
    getHelmHistory: vi.fn(async () => []),
    helmUpgrade: vi.fn(async () => ""),
    helmInstall: vi.fn(async () => ""),
    helmUninstall: vi.fn(async () => ""),
    helmSearchCharts: vi.fn(async () => []),
    checkHelmAvailability: vi.fn(async () => ({
      available: false,
      version: null,
      path: null,
      error: null,
      searchedPaths: [],
    })),
  },
}));

import { commands } from "@/lib/commands";
import { queryKeys } from "@/lib/query-keys";
import { useWriteLog } from "@/stores/writeLogStore";
import type { HelmRelease } from "@/generated/types";
import { useClusterStore } from "@/stores/clusterStore";
import { useDependenciesStore } from "@/stores/dependenciesStore";
import { renderWithRouter } from "@/test/render";
vi.mock("@/components/share/ShareAction", async (original) =>
  (await import("@/test/shared-scope")).withSharedScope(original as never)
);

import { Helm } from "./Helm";

const release = (name: string): HelmRelease => ({
  name,
  namespace: "team-a",
  revision: 1,
  status: "deployed",
  chart: "nginx-1.0.0",
  appVersion: "1.0.0",
  updated: "2026-09-05T10:00:00Z",
  source: "native",
  suspended: false,
  sourceRef: null,
  unreadable: null,
});

const listReleases = vi.mocked(commands.listHelmReleasesIn);
const history = vi.mocked(commands.getHelmHistory);

beforeEach(() => {
  listReleases.mockReset();
  useDependenciesStore.setState({ helm: null });
  useClusterStore.setState({ isConnected: true, namespaceScope: [] });
});

async function withHelm() {
  useDependenciesStore.setState({
    helm: {
      available: true,
      version: "3",
      path: "/usr/bin/helm",
      error: null,
      searchedPaths: [],
    },
  });
  listReleases.mockResolvedValue({
    rows: [{ ...release("web"), revision: 3 }],
    unread: [],
  });
  const rendered = await renderWithRouter(<Helm />, {
    at: "/c/prod/helm",
    route: "/c/$cluster/helm",
  });
  await screen.findByText("web");
  return rendered;
}

it("keeps the releases toolbar in place without counting releases before the first read", async () => {
  listReleases.mockReturnValue(new Promise(() => {}));
  const { container } = await renderWithRouter(<Helm />, {
    at: "/c/prod/helm",
    route: "/c/$cluster/helm",
  });
  await screen.findByRole("tab", { name: "Releases" });
  expect(screen.queryByText("0 releases")).toBeNull();
  expect(container.querySelector("[data-text]")).not.toBeNull();
  expect(screen.getByRole("textbox")).toBeInTheDocument();
});

describe("Helm releases whose re-read fails", () => {
  /** A background failure must not throw away the values the user was still typing. */
  it("keeps an upgrade draft but blocks its submission after a release read fails", async () => {
    const { client } = await withHelm();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Open actions" }));
    await user.click(await screen.findByRole("menuitem", { name: "Upgrade" }));
    const chart = await screen.findByLabelText("Chart to upgrade to");
    await user.type(chart, "vendor/web");
    const upgrade = screen.getByRole("button", { name: "Upgrade" });
    expect(upgrade).toBeEnabled();
    listReleases.mockRejectedValueOnce(new Error("releases offline"));
    await act(() => client.refetchQueries());
    await waitFor(() => expect(upgrade).toBeDisabled());
    expect(chart).toHaveValue("vendor/web");
    expect(
      screen.getByText(/This release changed or could not be read/)
    ).toBeVisible();
  });

  /** A history opened before the outage still points to the old release. */
  it("does not let a retained history override an unread release", async () => {
    history.mockResolvedValueOnce([
      {
        revision: 1,
        chart: "nginx",
        status: "superseded",
        updated: "2026-09-01T00:00:00Z",
        appVersion: null,
        description: null,
        unreadable: null,
      },
    ]);
    const { client } = await withHelm();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Open actions" }));
    await user.click(
      await screen.findByRole("menuitem", { name: "View History" })
    );
    const dialog = within(await screen.findByRole("dialog"));
    await dialog.findByRole("button", { name: "Roll back" });
    listReleases.mockRejectedValueOnce(new Error("releases offline"));
    await act(() =>
      client.refetchQueries({
        queryKey: queryKeys.helm.releases(),
        exact: true,
      })
    );
    await waitFor(() =>
      expect(dialog.queryByRole("button", { name: "Roll back" })).toBeNull()
    );
    expect(dialog.getByText("nginx")).toBeVisible();
  });

  /** Reusing a release name is common. Uninstalling from cached data can delete the replacement. */
  it("withdraws an open removal and disables changes until releases can be read again", async () => {
    const { client } = await withHelm();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Open actions" }));
    await user.click(
      await screen.findByRole("menuitem", { name: "Uninstall" })
    );
    await screen.findByRole("alertdialog");
    listReleases.mockRejectedValueOnce(new Error("releases offline"));
    await act(() => client.refetchQueries());
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    await user.click(screen.getByRole("button", { name: "Open actions" }));
    for (const name of ["Uninstall", "Roll back", "Upgrade"]) {
      expect(await screen.findByRole("menuitem", { name })).toHaveAttribute(
        "aria-disabled",
        "true"
      );
    }
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    await act(() =>
      client.refetchQueries({
        queryKey: queryKeys.helm.releases(),
        exact: true,
      })
    );
    await waitFor(() =>
      expect(screen.queryByText(/Could not read Helm releases\./)).toBeNull()
    );
    expect(screen.queryByRole("alertdialog")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Open actions" }));
    expect(
      await screen.findByRole("menuitem", { name: "Uninstall" })
    ).not.toHaveAttribute("aria-disabled", "true");
  });

  /**
   * During the 502 outage the lists kept their rows and said since when,
   * while Helm kept its releases with nothing saying the reads had stopped
   * answering: no freshness reached the page at all. Fails if the releases
   * are dropped for the error, or kept with nothing saying they are old.
   */
  it("keeps the releases, says they are from the last read that answered, and its header says the read is failing", async () => {
    listReleases.mockResolvedValueOnce({
      rows: [release("web"), release("api")],
      unread: [],
    });
    const { client } = await renderWithRouter(<Helm />, {
      at: "/c/prod/helm",
      route: "/c/$cluster/helm",
    });
    await screen.findByText("web");
    expect(screen.getByText("polling")).toBeInTheDocument();

    listReleases.mockRejectedValue(new Error("502 Bad Gateway"));
    await act(() => client.refetchQueries());

    expect(
      await screen.findByText(/Could not read Helm releases\./)
    ).toBeInTheDocument();
    expect(screen.getByText("web")).toBeInTheDocument();
    expect(screen.getByText("api")).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByText("read failing")).toBeInTheDocument()
    );
    expect(screen.queryByText("polling")).toBeNull();
  });
});

describe("the history dialog opened from a release's row", () => {
  /**
   * The dialog took the history's rows and never its error, so a refused or
   * timed-out read was an empty history and the dialog said Helm keeps none,
   * while the release's own History tab said the same read had failed.
   */
  it("says the history could not be read when the read fails", async () => {
    listReleases.mockResolvedValue({ rows: [release("web")], unread: [] });
    history.mockRejectedValue(new Error("secrets is forbidden"));
    await renderWithRouter(<Helm />, {
      at: "/c/prod/helm",
      route: "/c/$cluster/helm",
    });
    await screen.findByText("web");

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Open actions" }));
    await user.click(
      await screen.findByRole("menuitem", { name: "View History" })
    );

    expect(
      await screen.findByText("Could not read this release's history.")
    ).toBeInTheDocument();
    expect(screen.getByText(/secrets is forbidden/)).toBeInTheDocument();
    expect(screen.queryByText(/Helm keeps none/)).toBeNull();
  });
});

describe("upgrading a release from its row", () => {
  /**
   * The row's chart column, `nginx-1.0.0`, went to helm as the chart to
   * upgrade to. It names no repository, path or URL, so no upgrade could find
   * its chart. Fails if the dialog sends anything but what the reader typed,
   * or lets Upgrade through before a chart is named.
   */
  it("sends the chart the reader named, and nothing before one is named", async () => {
    useDependenciesStore.setState({
      helm: { available: true, path: "/usr/bin/helm", version: "v3" },
    } as never);
    listReleases.mockResolvedValue({ rows: [release("web")], unread: [] });
    await renderWithRouter(<Helm />, {
      at: "/c/prod/helm",
      route: "/c/$cluster/helm",
    });
    await screen.findByText("web");

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Open actions" }));
    await user.click(await screen.findByRole("menuitem", { name: "Upgrade" }));
    const upgrade = await screen.findByRole("button", { name: "Upgrade" });
    expect(upgrade).toBeDisabled();

    await user.type(
      screen.getByLabelText("Chart to upgrade to"),
      "bitnami/nginx"
    );
    await user.click(upgrade);

    await waitFor(() =>
      expect(commands.helmUpgrade).toHaveBeenCalledWith(
        expect.objectContaining({ releaseName: "web", chart: "bitnami/nginx" })
      )
    );
  });
});

describe("uninstalling a release from its row", () => {
  /** The dialog needs the rejection to show the answer and prevent an accidental Enter retry. */
  it("keeps a refused uninstall on the row and records it once", async () => {
    useWriteLog.setState({ records: [] });
    const uninstall = vi.mocked(commands.helmUninstall);
    uninstall.mockClear().mockRejectedValueOnce(
      Object.assign(new Error("release locked"), {
        code: "PERMISSION_DENIED",
      })
    );
    await withHelm();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Open actions" }));
    await user.click(
      await screen.findByRole("menuitem", { name: "Uninstall" })
    );
    const dialog = within(await screen.findByRole("alertdialog"));
    await user.type(dialog.getByRole("textbox"), "web{Enter}");
    expect(await dialog.findByText("release locked")).toBeVisible();
    expect(useWriteLog.getState().records.map((row) => row.outcome)).toEqual([
      "refused",
    ]);
    await user.keyboard("{Enter}");
    expect(uninstall).toHaveBeenCalledTimes(1);
  });

  /**
   * Adding a repository takes the same two strings, so an Uninstall wired to
   * it compiles: the release stays and a repository named after it appears.
   * Fails if the confirmed Uninstall calls anything but the uninstall, on
   * the row's release in the row's namespace.
   */
  it("uninstalls that release once its name is typed", async () => {
    useDependenciesStore.setState({
      helm: { available: true, path: "/usr/bin/helm", version: "v3" },
    } as never);
    listReleases.mockResolvedValue({ rows: [release("web")], unread: [] });
    await renderWithRouter(<Helm />, {
      at: "/c/prod/helm",
      route: "/c/$cluster/helm",
    });
    await screen.findByText("web");

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Open actions" }));
    await user.click(
      await screen.findByRole("menuitem", { name: "Uninstall" })
    );
    const dialog = await screen.findByRole("alertdialog");
    await user.type(within(dialog).getByRole("textbox"), "web");
    await user.click(within(dialog).getByRole("button", { name: "Uninstall" }));

    await waitFor(() =>
      expect(commands.helmUninstall).toHaveBeenCalledWith("web", "team-a")
    );
  });
});

describe("installing a chart found by search", () => {
  /** Retry underneath the error belongs to the failed query, even after changing the input. */
  it("retries the failed chart search when the field has changed", async () => {
    const search = vi.mocked(commands.helmSearchCharts);
    search
      .mockRejectedValueOnce(new Error("repo offline"))
      .mockResolvedValueOnce([]);
    await withHelm();
    const user = userEvent.setup();
    await user.click(await screen.findByRole("tab", { name: "Charts" }));
    const field = screen.getByPlaceholderText(/^Search charts/);
    await user.type(field, "nginx{Enter}");
    await screen.findByText(/Could not search the repositories/);
    await user.clear(field);
    await user.type(field, "redis");
    await user.click(
      screen.getByRole("button", { name: "Try the read again" })
    );
    expect(await screen.findByText("No chart matches “nginx”.")).toBeVisible();
    expect(search).toHaveBeenLastCalledWith("nginx");
  });

  /** Enter may arrive twice before React draws the busy button. */
  it("shares a pending chart search even when returning to the same term", async () => {
    const search = vi.mocked(commands.helmSearchCharts).mockClear();
    let finish!: () => void;
    const first = new Promise<[]>((resolve) => {
      finish = () => resolve([]);
    });
    search.mockReturnValueOnce(first).mockResolvedValue([]);
    const user = userEvent.setup();
    await withHelm();
    await user.click(await screen.findByRole("tab", { name: "Charts" }));
    const field = screen.getByPlaceholderText(/^Search charts/);
    await user.type(field, "nginx");
    await act(async () => {
      fireEvent.keyDown(field, { key: "Enter" });
      fireEvent.keyDown(field, { key: "Enter" });
    });
    expect(search).toHaveBeenCalledTimes(1);
    const button = screen.getByRole("button", { name: "Search" });
    await waitFor(() => expect(button).toBeDisabled());
    await user.clear(field);
    await user.type(field, "redis");
    expect(button).toBeEnabled();
    await user.click(button);
    await screen.findByText("No chart matches “redis”.");
    await user.clear(field);
    await user.type(field, "nginx{Enter}");
    expect(search.mock.calls).toEqual([["nginx"], ["redis"]]);
    await act(async () => finish());
    await screen.findByText("No chart matches “nginx”.");
    await user.click(button);
    await waitFor(() => expect(search).toHaveBeenCalledTimes(3));
  });

  /** A held Enter must not keep starting Helm after its previous answer. */
  it("ignores key repeat and composition in chart search", async () => {
    const search = vi
      .mocked(commands.helmSearchCharts)
      .mockClear()
      .mockResolvedValue([]);
    const user = userEvent.setup();
    await withHelm();
    await user.click(await screen.findByRole("tab", { name: "Charts" }));
    const field = screen.getByPlaceholderText(/^Search charts/);
    await user.type(field, "nginx{Enter}");
    await screen.findByText("No chart matches “nginx”.");
    await act(async () => {
      fireEvent.keyDown(field, { key: "Enter", repeat: true });
      fireEvent.keyDown(field, { key: "Enter", isComposing: true });
    });
    expect(search).toHaveBeenCalledTimes(1);
  });

  /** A slow first answer must never replace the answer to a newer Enter. */
  it("keeps the latest chart search when answers arrive out of order", async () => {
    let finish!: () => void;
    vi.mocked(commands.helmSearchCharts)
      .mockReturnValueOnce(
        new Promise((resolve) => {
          finish = () => resolve([]);
        })
      )
      .mockResolvedValueOnce([]);
    const user = userEvent.setup();
    await withHelm();
    await user.click(await screen.findByRole("tab", { name: "Charts" }));
    const field = screen.getByPlaceholderText(/^Search charts/);
    await user.type(field, "nginx{Enter}");
    await user.clear(field);
    await user.type(field, "redis{Enter}");
    await screen.findByText("No chart matches “redis”.");
    await act(async () => finish());
    expect(screen.getByText("No chart matches “redis”.")).toBeVisible();
  });

  /**
   * Install and upgrade take the same options, so an Install wired to the
   * upgrade compiles, and `helm upgrade` of a release that does not exist
   * fails where the install would have made it. Fails if Install calls
   * anything but the install, with the chart of the row it was pressed on.
   */
  it("installs the chart of the row, under the name the dialog shows", async () => {
    useDependenciesStore.setState({
      helm: { available: true, path: "/usr/bin/helm", version: "v3" },
    } as never);
    listReleases.mockResolvedValue({ rows: [], unread: [] });
    vi.mocked(commands.helmSearchCharts).mockResolvedValue([
      {
        name: "bitnami/nginx",
        version: "15.0.0",
        appVersion: "1.25",
        description: "A web server",
      },
    ]);
    await renderWithRouter(<Helm />, {
      at: "/c/prod/helm",
      route: "/c/$cluster/helm",
    });

    const user = userEvent.setup();
    await user.click(await screen.findByRole("tab", { name: "Charts" }));
    await user.type(screen.getByPlaceholderText(/^Search charts/), "nginx");
    await user.click(screen.getByRole("button", { name: "Search" }));
    await user.click(await screen.findByRole("button", { name: "Install" }));
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "Install",
      })
    );

    await waitFor(() =>
      expect(commands.helmInstall).toHaveBeenCalledWith(
        expect.objectContaining({
          releaseName: "nginx",
          chart: "bitnami/nginx",
          version: "15.0.0",
        })
      )
    );
  });
});

/**
 * The scope is the window's, in neither the address nor the rows: a file
 * made from a tab on two namespaces named none and read as the cluster.
 * Fails if the screen stops telling Share which namespaces it read.
 */
describe("the scope Helm tells Share", () => {
  it("names every namespace the window is on", async () => {
    useClusterStore.setState({ namespaceScope: ["team-a", "shared"] });
    listReleases.mockResolvedValue({ rows: [release("web")], unread: [] });
    await renderWithRouter(<Helm />, {
      at: "/c/prod/helm",
      route: "/c/$cluster/helm",
    });
    await screen.findByText("web");
    expect(screen.getByTestId("shared-scope")).toHaveTextContent(
      '["team-a","shared"]'
    );
  });
});
