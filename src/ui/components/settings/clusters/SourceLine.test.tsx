import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { commands } from "@/lib/commands";
import { usePrivacyStore } from "@/stores/privacyStore";

const setKubeconfigPath = vi.fn(async (_path: string) => undefined);
vi.mock("@/lib/commands", () => ({
  commands: {
    getKubeconfigPaths: vi.fn(async () => ["/home/lena/work/kubeconfig"]),
    getKubeconfigSource: vi.fn(async () => ({
      candidates: [
        {
          path: "/home/lena/work/kubeconfig",
          exists: true,
          error: null,
          origin: "override",
          contexts: [],
        },
      ],
      kubeconfig_env: null,
      counts: { contexts: 2, clusters: 2, users: 2 },
      error: null,
    })),
    setKubeconfigPath: (path: string) => setKubeconfigPath(path),
  },
}));

const { SourceLine } = await import("./SourceLine");

beforeEach(() => {
  setKubeconfigPath.mockClear();
  usePrivacyStore.setState({
    hidePaths: true,
    identity: { roots: [{ root: "/home/lena", standIn: "~" }], user: "lena" },
  });
});

function mount() {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <SourceLine />
    </QueryClientProvider>
  );
}

describe("the kubeconfig line while names and paths are hidden", () => {
  /** Two identically hidden files must not be a guessing game when removing one. */
  it("only lets the reader unpin individual files when the paths are distinguishable", async () => {
    const identity = usePrivacyStore.getState().identity;
    usePrivacyStore.setState({ identity: "unavailable" });
    const pins = ["/home/lena/work", "/home/lena/shared"];
    vi.mocked(commands.getKubeconfigPaths).mockResolvedValueOnce(pins);
    vi.mocked(commands.getKubeconfigSource).mockResolvedValueOnce({
      candidates: pins.map((path) => ({
        path,
        origin: "override",
        contexts: [],
        exists: true,
        error: null,
      })),
      kubeconfig_env: null,
      counts: { contexts: 0, clusters: 0, users: 0 },
      error: null,
    });
    const page = mount();
    try {
      await screen.findByText(/file 1 .*path hidden/i);
      expect(screen.getByText(/file 2 .*path hidden/i)).toBeVisible();
      expect(
        screen.queryByRole("button", { name: "Choose files to keep" })
      ).toBeNull();
      expect(
        screen.queryByRole("button", { name: /stop reading this file/i })
      ).toBeNull();
      expect(document.body.innerHTML).not.toContain("/home/lena");
      act(() => usePrivacyStore.setState({ identity }));
      await userEvent.click(
        screen.getByRole("button", { name: "Choose files to keep" })
      );
      expect(screen.getByRole("checkbox", { name: "~/work" })).toBeChecked();
      expect(screen.getByRole("checkbox", { name: "~/shared" })).toBeChecked();
      act(() => usePrivacyStore.setState({ identity: "unavailable" }));
      expect(screen.queryByRole("dialog")).toBeNull();
    } finally {
      page.unmount();
      usePrivacyStore.setState({ identity });
    }
  });

  /** Accessible names in the multi-file picker must mask home paths too. */
  it("masks both the paths and the errors while choosing files to keep", async () => {
    const pins = ["/home/lena/work", "/home/lena/shared"];
    vi.mocked(commands.getKubeconfigPaths).mockResolvedValueOnce(pins);
    vi.mocked(commands.getKubeconfigSource).mockResolvedValueOnce({
      candidates: pins.map((path) => ({
        path,
        origin: "override",
        contexts: [],
        exists: null,
        error: `no access to ${path}`,
      })),
      kubeconfig_env: null,
      counts: null,
      error: "cannot read the saved paths",
    });
    mount();
    await userEvent.click(
      await screen.findByRole("button", { name: "Choose files to keep" })
    );
    expect(screen.getByRole("checkbox", { name: "~/work" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "~/shared" })).toBeChecked();
    expect(screen.getByRole("dialog")).toHaveTextContent("no access to ~/work");
    expect(document.body.innerHTML).not.toContain("/home/lena");
  });

  /** Both the candidate and the lookup error can contain the user's home path. */
  it("keeps an uncheckable path distinct from a missing one while hiding the home folder", async () => {
    const path = "/home/lena/work/kubeconfig";
    vi.mocked(commands.getKubeconfigSource).mockResolvedValueOnce({
      candidates: [
        {
          path,
          exists: null,
          error: `no access to ${path}`,
          origin: "override",
          contexts: [],
        },
      ],
      kubeconfig_env: null,
      counts: null,
      error: "cannot read the saved paths",
    });
    mount();
    await screen.findByText(/cannot read the saved paths/);
    expect(screen.queryByText("this file is not there")).toBeNull();
    expect(screen.getByText(/no access to ~\/work\/kubeconfig/)).toBeVisible();
    expect(document.body.innerHTML).not.toContain("/home/lena");
  });

  /**
   * "Use another file" opens a field pre-filled with the pinned path so it
   * can be corrected. The real path is allowed there because the field has
   * the cursor; fails if it is on screen before that, or stays after the
   * cursor leaves, with the stored path unchanged.
   */
  it("shows the redacted path, the real one only in the focused field, and the redacted one again after", async () => {
    const user = userEvent.setup();
    mount();
    expect(await screen.findByText("~/work/kubeconfig")).toBeInTheDocument();
    expect(document.body.textContent).not.toContain("lena");

    await user.click(screen.getByRole("button", { name: "Use another file" }));
    const field = screen.getByRole("textbox", { name: "Kubeconfig file" });
    expect(field).toHaveFocus();
    expect(field).toHaveValue("/home/lena/work/kubeconfig");

    await user.tab();
    expect(
      screen.getByRole("button", { name: "Browse for a kubeconfig file" })
    ).toHaveFocus();
    expect(field).toHaveValue("~/work/kubeconfig");
    expect(document.body.innerHTML).not.toContain("/home/lena");
    await user.tab({ shift: true });
    expect(field).toHaveFocus();
    expect(field).toHaveValue("/home/lena/work/kubeconfig");
    await user.tab();
    await user.tab();
    expect(
      screen.queryByRole("textbox", { name: "Kubeconfig file" })
    ).toBeNull();
    expect(await screen.findByText("~/work/kubeconfig")).toBeInTheDocument();
    expect(document.body.textContent).not.toContain("lena");
    expect(setKubeconfigPath).not.toHaveBeenCalled();
  });
});
