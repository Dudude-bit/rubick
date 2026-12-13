import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { act, screen } from "@testing-library/react";
import {
  ScreenShareProvider,
  useScreenSections,
} from "@/components/share/screen-share";
import { coverage, type Coverage } from "./coverage";
vi.mock("./coverage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./coverage")>()),
  coverage: vi.fn(),
}));

import { renderWithRouter } from "@/test/render";

const summary = vi.fn();
vi.mock("@/hooks/useClusterSummary", () => ({
  useClusterSummary: () => summary(),
}));

const { default: LokiPage } = await import("./page");
const { useClusterStore } = await import("@/stores/clusterStore");

const page = () =>
  renderWithRouter(<LokiPage />, {
    at: "/c/test/integrations/loki",
    route: "/c/$cluster/integrations/$vendor",
  });

beforeEach(() => {
  useClusterStore.setState({
    isConnected: true,
    currentContext: "test",
    namespaceScope: [],
  });
});

describe("the Loki coverage page before it knows which namespaces to ask about", () => {
  const NONE_SENTENCE = /namespaces could not be read/;

  /** The old sample is not evidence about a newly selected namespace, on screen or in Share. */
  it("waits for the new sample before showing or sharing its verdict", async () => {
    const rows = (name: string): Coverage => ({
      windowMs: 60000,
      namespaces: [{ namespace: name, holds: true, problem: null }],
    });
    let finish!: (response: Coverage) => void;
    vi.mocked(coverage)
      .mockResolvedValueOnce(rows("shop"))
      .mockReturnValueOnce(
        new Promise((resolve) => {
          finish = resolve;
        })
      );
    let collect: ReturnType<typeof useScreenSections> = null;
    function Probe() {
      collect = useScreenSections();
      return null;
    }
    const samples = () =>
      collect!().filter((section) => section.id === "loki-coverage");
    summary.mockReturnValue({
      namespaces: [],
      namespaceList: "listed",
      isLoading: false,
    });
    useClusterStore.setState({ namespaceScope: ["shop"] });
    await renderWithRouter(
      <ScreenShareProvider>
        <LokiPage />
        <Probe />
      </ScreenShareProvider>,
      {
        at: "/c/test/integrations/loki",
        route: "/c/$cluster/integrations/$vendor",
      }
    );
    expect(await screen.findByText("holding this cluster")).toBeVisible();
    expect(JSON.stringify(samples())).toContain("shop");
    act(() => useClusterStore.setState({ namespaceScope: ["tools"] }));
    expect(await screen.findByText(/Asking it for a line/)).toBeVisible();
    expect(samples()).toEqual([]);
    expect(screen.queryByText("holding this cluster")).toBeNull();
    expect(screen.queryByText("shop")).toBeNull();
    await act(async () => finish(rows("tools")));
    expect(await screen.findByText("tools")).toBeVisible();
    expect(JSON.stringify(samples())).toContain("tools");
  });

  /**
   * While the namespace list was loading, the page said the cluster has no
   * namespaces to compare. Fails if a list still on its way is drawn as an
   * empty one.
   */
  it("says it is reading the namespaces while the list is still loading", async () => {
    summary.mockReturnValue({
      namespaces: [],
      namespaceList: "pending",
      isLoading: true,
    });
    await page();
    expect(
      await screen.findByText(/Reading the cluster's namespaces/)
    ).toBeVisible();
    expect(screen.queryByText(NONE_SENTENCE)).toBeNull();
  });

  /**
   * A refused or failed namespace list is a read nobody got, not an empty
   * cluster. Fails if the "no namespaces" sentence is drawn for it.
   */
  it("says the list could not be read when it failed, not that there are none", async () => {
    summary.mockReturnValue({
      namespaces: [],
      namespaceList: "failed",
      isLoading: false,
    });
    await page();
    expect(
      await screen.findByText(/Could not read the namespace list/)
    ).toBeVisible();
    expect(screen.queryByText(NONE_SENTENCE)).toBeNull();
  });
});
