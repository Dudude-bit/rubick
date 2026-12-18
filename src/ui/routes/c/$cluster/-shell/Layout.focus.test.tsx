import { act, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import type { ColumnDef } from "@/components/ui/table-features";
import { renderWithRouter } from "@/test/render";
import { pageLink } from "@/lib/links";
import { Plug } from "lucide-react";
import { useScopeTabStore } from "@/stores/scopeTabStore";
import { useClusterForwardStore } from "@/stores/clusterForwardStore";

vi.mock("@/lib/commands", () => ({
  commands: new Proxy(
    {},
    {
      get: (_, name) =>
        name === "then"
          ? undefined
          : async () =>
              name === "getThemeConfig"
                ? { theme: "dark" }
                : name === "listPortForwards"
                  ? []
                  : null,
    }
  ),
}));

vi.mock("@/hooks/useClusterOverview", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/useClusterOverview")>()),
  useClusterOverview: () => ({ data: undefined }),
  useScopedOverview: () => ({
    data: undefined,
    isPlaceholderData: false,
    freshness: { everyMs: 10_000, slowRead: false },
  }),
}));

interface Row {
  name: string;
}

const columns: ColumnDef<Row>[] = [
  { id: "name", header: "Name", accessorKey: "name" },
];

vi.mock("./PageArea", async () => {
  const { DataTable } = await import("@/components/ui/data-table");
  return {
    PageArea: () => (
      <DataTable
        columns={columns}
        data={[{ name: "web-1" }, { name: "web-2" }]}
        getRowId={(row) => row.name}
        enableKeyboardNav
      />
    ),
  };
});

const { Layout } = await import("./Layout");
const { useClusterStore } = await import("@/stores/clusterStore");
const { Toaster } = await import("@/components/ui/toaster");
const { SettingsOverlay } =
  await import("@/components/settings/SettingsOverlay");
const { startFocusWrap } = await import("@/lib/focus-modality");

/** The shell as the window mounts it: the route's Layout and what the root puts beside it. */
const Shell = () => (
  <>
    <Layout />
    <SettingsOverlay />
    <Toaster />
  </>
);

beforeAll(() => {
  Element.prototype.scrollIntoView ??= () => {};
  Element.prototype.hasPointerCapture ??= () => false;
});

beforeEach(() => {
  useClusterStore.setState({ isConnected: true, currentContext: "prod" });
});

const word = (cls: string) => new RegExp(`(^|\\s)(${cls})(\\s|$)`);
const UNSEEN = word("sr-only|opacity-0|invisible|hidden");
const NO_OUTLINE = word("(focus-visible:|focus:)?outline-(hidden|none)");
const RING = word(
  "(focus-visible:|focus:|data-\\[ring=true\\]:)?ring(-[0-9])?"
);

/** Why a focused stop draws nothing, or null when it shows the focus. */
function blindness(el: HTMLElement): string | null {
  const cls = el.getAttribute("class") ?? "";
  if (/(^|\s)focus:not-sr-only(\s|$)/.test(cls) && RING.test(cls)) return null;
  if (UNSEEN.test(cls) || el.closest("[aria-hidden='true']")) return "unseen";
  if (!NO_OUTLINE.test(cls) || RING.test(cls)) return null;
  const field = el.matches("input, textarea");
  if (field && /focus-within:/.test(el.parentElement?.className ?? ""))
    return null;
  return "outline hidden and no ring";
}

const label = (el: Element) =>
  `${el.tagName.toLowerCase()} "${(el.getAttribute("aria-label") ?? el.textContent ?? "").trim().slice(0, 40)}"`;

describe("the shell's Tab order", () => {
  /** A keyboard shortcut can change tabs while the navigation sheet is open. */
  it("reveals the newly opened tab at high zoom", async () => {
    vi.stubGlobal("innerWidth", 375);
    try {
      const { getByRole, queryByRole } = await renderWithRouter(<Shell />, {
        at: "/c/prod",
        route: "/c/$cluster/$",
      });
      await userEvent
        .setup()
        .click(getByRole("button", { name: "Navigation" }));
      expect(getByRole("navigation")).toBeVisible();
      await act(async () =>
        useScopeTabStore.getState().openTab({ context: "prod" })
      );
      expect(queryByRole("navigation")).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  /** A tunnel may fail only after following the integration link has closed the rail. */
  it("keeps a tunnel failure and retry available after the navigation sheet closes", async () => {
    vi.stubGlobal("innerWidth", 375);
    const integrations = await import("@/integrations");
    const forwards = await import("@/hooks/useClusterForwards");
    const pages = vi
      .spyOn(integrations, "useIntegrationPages")
      .mockReturnValue({
        reading: false,
        pending: false,
        pages: [
          {
            id: "sample",
            name: "Sample",
            icon: Plug,
            link: pageLink("integrations"),
            count: null,
            scoped: false,
            counted: false,
            tone: null,
            own: true,
            operator: false,
            asleep: true,
            forbidden: false,
          },
        ],
      });
    let fail!: (error: Error) => void;
    const wake = vi.spyOn(forwards, "wake").mockImplementation(
      () =>
        new Promise((_, reject) => {
          fail = reject;
        })
    );
    useClusterForwardStore.getState().remember("prod", "sample", {
      namespace: "shop",
      service: "metrics",
      localPort: 8080,
      remotePort: 80,
      autoStart: false,
    });
    try {
      const { getByRole, queryByRole, findByText } = await renderWithRouter(
        <Shell />,
        {
          at: "/c/prod",
          route: "/c/$cluster/$",
        }
      );
      const user = userEvent.setup();
      await user.click(getByRole("button", { name: "Navigation" }));
      await user.click(getByRole("link", { name: /Sample/ }));
      expect(queryByRole("navigation")).toBeNull();
      expect(wake).toHaveBeenCalledOnce();
      await act(async () => fail(new Error("Service disappeared")));
      expect(await findByText("Service disappeared")).toBeVisible();
      await user.click(getByRole("button", { name: "Retry" }));
      expect(wake).toHaveBeenCalledTimes(2);
    } finally {
      useClusterForwardStore.getState().forget("prod", "sample");
      wake.mockRestore();
      pages.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  /** The rail left one letter per line for sign-in at high zoom. */
  it("keeps navigation within reach without covering the narrow page", async () => {
    vi.stubGlobal("innerWidth", 375);
    try {
      const { getByRole, queryByRole, router } = await renderWithRouter(
        <Shell />,
        {
          at: "/c/prod",
          route: "/c/$cluster/$",
        }
      );
      const user = userEvent.setup();
      expect(queryByRole("navigation")).toBeNull();
      const menu = getByRole("button", { name: "Navigation" });
      await user.click(menu);
      expect(getByRole("navigation")).toBeVisible();
      await user.keyboard("{Escape}");
      expect(menu).toHaveFocus();
      await user.click(menu);
      await user.click(getByRole("link", { name: "Pods" }));
      expect(router.state.location.pathname).toBe("/c/prod/pods");
      expect(queryByRole("navigation")).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  /**
   * Dana tabbed off a table onto stops that drew nothing and could not tell
   * where the focus was. Fails if any stop from the rail to the status bar
   * hides its outline without drawing a ring of its own.
   */
  it(
    "lands only on controls that show they hold the focus",
    { timeout: 60_000 },
    async () => {
      await renderWithRouter(<Shell />, {
        at: "/c/prod",
        route: "/c/$cluster/$",
      });
      await act(async () => {});
      const user = userEvent.setup();
      const stops: string[] = [];
      const blind: string[] = [];
      const seen = new Set<Element>();
      for (;;) {
        await user.tab();
        const el = document.activeElement as HTMLElement | null;
        if (!el || el === document.body || seen.has(el)) break;
        seen.add(el);
        stops.push(label(el));
        const why = blindness(el);
        if (why) blind.push(`${label(el)}: ${why}`);
      }

      expect(stops[0]).toBe('a "Skip to content"');
      expect(stops).toContain('button "Rename or recolour prod"');
      expect(stops.some((stop) => stop.startsWith('tr "web-1'))).toBe(true);
      expect(stops).toContain('button "Theme: Dark"');
      expect(blind).toEqual([]);
      expect(stops[1]).toBe('button "Rename or recolour prod"');
      expect(stops.at(-1)).toBe('button "Theme: Dark"');
    }
  );

  /**
   * Dana's Shift+Tab off the window's first stop drew no ring anywhere for one
   * press: it left the document and WebKitGTK gave the focus to nothing. The
   * first stop is the skip link. Fails if Shift+Tab there does not land on the
   * status bar's last control, or Tab there on the first.
   */
  it("wraps between the cluster name and the status bar inside the window", async () => {
    const stop = startFocusWrap();
    try {
      await renderWithRouter(<Shell />, {
        at: "/c/prod",
        route: "/c/$cluster/$",
      });
      await act(async () => {});
      const cluster = document.querySelector<HTMLElement>(
        "a[href='#main-content']"
      )!;
      // A bare keydown, which jsdom gives no default action: what moves the
      // focus is the wrap, as it has to be in a webview that drops it.
      cluster.focus();
      fireEvent.keyDown(cluster, { key: "Tab", shiftKey: true });
      expect(label(document.activeElement!)).toBe('button "Theme: Dark"');
      fireEvent.keyDown(document.activeElement!, { key: "Tab" });
      expect(document.activeElement).toBe(cluster);
    } finally {
      stop();
    }
  });

  /**
   * Dana clicked Pods, then Overview, in the sidebar and Shift+Tab never left
   * the row: WebKitGTK steps back from the pressed label and finds the row
   * itself. Fails if Shift+Tab after a pointer click on a row does not land
   * on the stop before it.
   */
  it("steps back from a sidebar row the pointer clicked", async () => {
    const stop = startFocusWrap();
    try {
      await renderWithRouter(<Shell />, {
        at: "/c/prod",
        route: "/c/$cluster/$",
      });
      await act(async () => {});
      const user = userEvent.setup();
      const row = (name: string) =>
        [...document.querySelectorAll<HTMLElement>("nav a[href]")].find(
          (a) => a.textContent?.trim() === name
        )!;
      const webkitShiftTab = {
        key: "Unidentified",
        code: "Tab",
        keyCode: 9,
        shiftKey: true,
      };

      await user.click(row("Pods").querySelector("span")!);
      expect(document.activeElement).toBe(row("Pods"));
      fireEvent.keyDown(document.activeElement!, webkitShiftTab);
      expect(label(document.activeElement!)).toBe(
        'button "Rename or recolour prod"'
      );

      await user.click(row("Overview").querySelector("span")!);
      fireEvent.keyDown(document.activeElement!, webkitShiftTab);
      expect(label(document.activeElement!)).toBe(
        'button "Rename or recolour prod"'
      );
    } finally {
      stop();
    }
  });
});

describe("the page scroller", () => {
  /**
   * Lena scrolled a Deployment at 1024 and read the page through a strip
   * above the stuck tab bar: a sticky bar sticks below its scroller's
   * padding. Fails if the scroller gets top padding again.
   */
  it("keeps its top gap inside the page, where a stuck tab bar covers it", async () => {
    await renderWithRouter(<Shell />, {
      at: "/c/prod",
      route: "/c/$cluster/$",
    });
    await act(async () => {});
    const main = document.querySelector("main")!;
    expect(main.className).not.toMatch(word("p-[0-9]+|pt-[0-9]+|py-[0-9]+"));
    expect(main.firstElementChild?.className).toMatch(word("pt-4"));
  });
});
