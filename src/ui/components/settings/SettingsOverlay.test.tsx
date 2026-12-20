import { describe, it, expect, vi, beforeEach } from "vite-plus/test";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useLocation } from "@tanstack/react-router";

import { SETTINGS_SECTIONS } from "./settings-sections";

// Each section is stubbed down to a single recognisable line: what is
// under test is the shell, which section opens and what a search does to
// the rows, not what any one of them renders.
vi.mock("@/components/settings/ClustersSettings", () => ({
  ClustersSettings: () => <div>clusters pane</div>,
}));
// About is left real: its rows are what the cross-section count test
// needs something to count.
vi.mock("@/lib/commands", () => ({
  commands: {
    getAppInfo: vi.fn(async () => ({
      version: "2.1.0",
      tauriVersion: "2.0.0",
    })),
    getCurrentContext: vi.fn(async () => "k3d-k8s-gui-dev"),
    listShareTargets: vi.fn(async () => []),
  },
}));

import { renderWithRouter } from "@/test/render";
import { SettingsOverlay } from "./SettingsOverlay";
import { useClusterStore } from "@/stores/clusterStore";
import { useSettingsStore } from "@/stores/settingsStore";

/** The page underneath, which must not move while Settings is open. */
function Underneath() {
  const { pathname } = useLocation();
  return <div data-testid="underneath">{pathname}</div>;
}

/**
 * No settings route anywhere: the layer has to open over whatever route
 * the window is on, which is the reason it stopped being a page.
 */
function renderOver(path = "/c/prod/pods") {
  return renderWithRouter(
    <>
      <Underneath />
      <SettingsOverlay />
    </>,
    { at: path }
  );
}

function open(section: string) {
  useSettingsStore.setState({ open: true, section });
}

/** What the pane of each section says once it is open. */
const PANE_MARK: Record<string, RegExp> = {
  appearance: /Resource colouring/,
  clusters: /clusters pane/,
  diagnostics: /Redact names and paths/,
  sharing: /Reports are saved as files/,
  handoff: /Search engine/,
  about: /Automatic updates/,
};

const searchbox = () =>
  screen.getByRole("searchbox", { name: "Search settings" });

describe("SettingsOverlay", () => {
  beforeEach(() => {
    useClusterStore.setState({ currentContext: "k3d-k8s-gui-dev" });
    useSettingsStore.setState({ open: false, section: "appearance" });
  });

  describe("a section is a place you can open", () => {
    /** A narrow nav has two columns. Down from Diagnostics must not select its neighbour on the right. */
    it("moves focus along the displayed rows and columns, including after resizing", async () => {
      open("diagnostics");
      await renderOver();
      const nav = await screen.findByRole("navigation", {
        name: "Settings sections",
      });
      const rows = within(nav).getAllByRole("button");
      const section = (name: string) =>
        within(nav).getByRole("button", { name });
      let columns = 2;
      for (const [index, item] of rows.entries()) {
        vi.spyOn(item, "getBoundingClientRect").mockImplementation(
          () =>
            new DOMRect(
              14 + (index % columns) * 157,
              90 + Math.floor(index / columns) * 28,
              157,
              28
            )
        );
      }
      const diagnostics = section("Diagnostics");
      await waitFor(() => expect(diagnostics).toHaveFocus());
      const move = (key: string, name: string) => {
        fireEvent.keyDown(document.activeElement!, { key });
        expect(section(name)).toHaveFocus();
        expect(diagnostics).toHaveAttribute("aria-current", "true");
      };
      move("ArrowDown", "Search and hand-off");
      move("ArrowDown", "Search and hand-off");
      move("ArrowRight", "About");
      move("ArrowUp", "Sharing");
      move("ArrowRight", "Sharing");
      move("ArrowLeft", "Diagnostics");
      move("ArrowLeft", "Diagnostics");
      move("ArrowUp", "Appearance");
      move("ArrowRight", "Clusters");
      move("ArrowUp", "Clusters");
      move("End", "About");
      move("Home", "Appearance");
      columns = 1;
      move("ArrowDown", "Clusters");
      move("ArrowRight", "Diagnostics");
      move("ArrowUp", "Clusters");
      move("ArrowLeft", "Appearance");
      move("ArrowUp", "Appearance");
      move("End", "About");
      move("ArrowDown", "About");
      move("Home", "Appearance");
      await userEvent.keyboard("{Enter}");
      expect(section("Appearance")).toHaveAttribute("aria-current", "true");
      expect(diagnostics).not.toHaveAttribute("aria-current");
    });

    it.each(SETTINGS_SECTIONS.map((section) => section.id))(
      "opens straight into %s",
      async (id) => {
        open(id);
        await renderOver();
        expect(await screen.findByText(PANE_MARK[id])).toBeVisible();
      }
    );

    it("names the open section in the pane heading", async () => {
      open("handoff");
      await renderOver();
      expect(
        await screen.findByRole("heading", {
          name: "Search and hand-off",
          level: 1,
        })
      ).toBeInTheDocument();
    });

    it("marks the open section in the nav as the current one", async () => {
      open("about");
      await renderOver();
      expect(
        await screen.findByRole("button", { name: /About/ })
      ).toHaveAttribute("aria-current", "true");
    });

    /**
     * Dana opened Diagnostics and the nav kept Appearance marked for half a
     * second: the mark faded, a fade's first frame is the old row's, and
     * Diagnostics mounting held that frame. Fails if a nav row may fade its
     * mark rather than move it in the frame the section opens.
     */
    it("moves the mark in the frame the section opens, without a fade", async () => {
      open("diagnostics");
      await renderOver();
      const nav = await screen.findByRole("navigation", {
        name: "Settings sections",
      });
      for (const row of within(nav).getAllByRole("button"))
        expect(row).toHaveClass("transition-none");
    });
  });

  describe("a layer, not a page", () => {
    /**
     * Would break if Settings went back to being a route: opening it took
     * the reader off the list they were on and retitled the tab, and every
     * gate in front of the router outlet stood in front of Settings too.
     */
    it("leaves the route underneath where it was", async () => {
      open("appearance");
      await renderOver("/c/prod/pods");
      expect(await screen.findByText(/Resource colouring/)).toBeVisible();

      await userEvent.click(screen.getByRole("button", { name: /About/ }));
      expect(await screen.findByText(/Automatic updates/)).toBeVisible();

      expect(screen.getByTestId("underneath")).toHaveTextContent(
        "/c/prod/pods"
      );
      expect(useSettingsStore.getState().section).toBe("about");
    });

    /**
     * Would break if Escape in the search box closed the layer again.
     *
     * The input has its own `stopPropagation` handler, written when Settings
     * was a page. Radix listens on the document in the capture phase, so that
     * handler never runs first: filtering the sections and pressing Escape to
     * get the full list back closed the whole of Settings instead. The test
     * above cannot see it — it fires Escape at `document.activeElement`, which
     * `onOpenAutoFocus` has parked on a nav button, never in the field.
     */
    it("clears the filter on Escape rather than closing, when typing in it", async () => {
      open("appearance");
      await renderOver();
      expect(await screen.findByRole("dialog")).toBeInTheDocument();

      const box = screen.getByRole("searchbox");
      fireEvent.change(box, { target: { value: "colour" } });
      expect((box as HTMLInputElement).value).toBe("colour");

      fireEvent.keyDown(box, { key: "Escape" });

      expect(screen.queryByRole("dialog")).toBeInTheDocument();
      expect(useSettingsStore.getState().open).toBe(true);
      await waitFor(() => expect((box as HTMLInputElement).value).toBe(""));
    });

    /** And with nothing typed, Escape still closes — the ordinary way out. */
    it("still closes on Escape from the search box when it is empty", async () => {
      open("appearance");
      await renderOver();
      expect(await screen.findByRole("dialog")).toBeInTheDocument();

      fireEvent.keyDown(screen.getByRole("searchbox"), { key: "Escape" });

      await waitFor(() =>
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
      );
    });

    it("closes on Escape", async () => {
      open("appearance");
      await renderOver();
      expect(await screen.findByRole("dialog")).toBeInTheDocument();

      fireEvent.keyDown(document.activeElement ?? document.body, {
        key: "Escape",
      });

      await waitFor(() =>
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
      );
      expect(useSettingsStore.getState().open).toBe(false);
    });

    it("toggles with the preferences shortcut from any screen", async () => {
      await renderOver();
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

      fireEvent.keyDown(window, { key: ",", ctrlKey: true });
      expect(await screen.findByRole("dialog")).toBeInTheDocument();

      fireEvent.keyDown(window, { key: ",", metaKey: true });
      await waitFor(() =>
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
      );
    });

    it("lands focus on the open section rather than the search box", async () => {
      open("about");
      await renderOver();
      const about = await screen.findByRole("button", { name: /About/ });
      await waitFor(() => expect(about).toHaveFocus());
    });
  });

  describe("search filters rows, not sections", () => {
    it("hides the rows that do not match and keeps the ones that do", async () => {
      const user = userEvent.setup();
      open("appearance");
      await renderOver();
      await user.type(searchbox(), "colouring");

      await waitFor(() => expect(screen.getByText("Theme")).not.toBeVisible());
      expect(screen.getByText("Resource colouring")).toBeVisible();
    });

    it("says how many settings matched in the section you are in", async () => {
      const user = userEvent.setup();
      open("appearance");
      await renderOver();
      await user.type(searchbox(), "colouring");

      expect(await screen.findByText(/1 setting matches/)).toBeInTheDocument();
    });

    // The other spelling is the whole reason a row carries keywords: the
    // app says "colouring" everywhere and half its readers type "color".
    it("finds a row by a word it does not print", async () => {
      const user = userEvent.setup();
      open("appearance");
      await renderOver();
      await user.type(searchbox(), "color");

      await waitFor(() =>
        expect(screen.getByText("Resource colouring")).toBeVisible()
      );
      expect(screen.getByText("Theme")).not.toBeVisible();
    });

    it("counts the sections the reader is not standing in", async () => {
      const user = userEvent.setup();
      open("appearance");
      await renderOver();
      await user.type(searchbox(), "tauri");

      // About is not the open section, so the only way its one match can
      // be counted is that a query mounts every section.
      await waitFor(() =>
        expect(
          screen.getByRole("button", { name: "About, 1 matching" })
        ).toBeInTheDocument()
      );
      // ...and the section holding nothing says so rather than going blank.
      expect(
        screen.getByRole("button", { name: "Clusters, 0 matching" })
      ).toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: /Show results in About/ })
      ).toBeVisible();
      await user.keyboard("{Enter}");
      expect(screen.getByRole("heading", { name: "About" })).toBeVisible();
      expect(searchbox()).toHaveValue("tauri");
    });

    it("admits when a query matches nothing in the open section", async () => {
      const user = userEvent.setup();
      open("appearance");
      await renderOver();
      await user.type(searchbox(), "zzzznotasetting");

      expect(
        await screen.findByText(/nothing here matches/)
      ).toBeInTheDocument();
    });
  });
});

describe("what a filter belongs to", () => {
  /**
   * Would break if the query outlived the screen again.
   *
   * The search provider has to sit above the dialog root so the Escape handler
   * on the content can read the query — which also means it never unmounts
   * while the app is running. Closing with a filter typed and reopening then
   * landed on a section filtered by something typed minutes ago, most rows
   * hidden and the captions gone, with the stale text in the box the only clue.
   *
   * The close and the reopen happen on ONE mount, deliberately: unmounting the
   * tree resets the provider whatever the code does, and a test that did that
   * passed against this fix deleted.
   */
  it("is forgotten when the layer closes", async () => {
    open("appearance");
    await renderOver();
    expect(await screen.findByRole("dialog")).toBeInTheDocument();

    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "123" },
    });
    expect((screen.getByRole("searchbox") as HTMLInputElement).value).toBe(
      "123"
    );

    act(() => useSettingsStore.setState({ open: false }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    );

    act(() => useSettingsStore.setState({ open: true, section: "appearance" }));
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect((screen.getByRole("searchbox") as HTMLInputElement).value).toBe("");
  });
});
