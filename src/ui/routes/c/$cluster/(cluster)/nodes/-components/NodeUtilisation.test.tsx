import type { ReactElement } from "react";
import { screen } from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import {
  ScreenShareProvider,
  useScreenSections,
} from "@/components/share/screen-share";
import type { NodeUsageWindow } from "@/integrations";
import { useLocaleStore } from "@/stores/localeStore";
import type { NodeInfo } from "@/generated/types";
import { vendorLink } from "@/lib/links";
import { renderWithRouter } from "@/test/render";
import { named } from "@/lib/named";

const capability = vi.fn();

vi.mock("@/integrations", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/integrations")>();
  return {
    ...actual,
    useCapabilityState: () => capability(),
  };
});

const { NodeUtilisation } = await import("./NodeUtilisation");

function wrap(node: ReactElement) {
  return renderWithRouter(node, {
    at: "/c/prod/nodes",
    route: "/c/$cluster/nodes",
  });
}

function node(name: string, unschedulable = false): NodeInfo {
  return {
    name,
    uid: name,
    status: { ready: true, conditions: [], addresses: [] },
    roles: [],
    version: "v1.32.0",
    os: "linux",
    arch: "arm64",
    containerRuntime: "containerd://1.7",
    labels: {},
    taints: [],
    unschedulable,
    capacity: { cpu: "4", memory: "16Gi", pods: "110", ephemeralStorage: null },
    allocatable: {
      cpu: "4",
      memory: "16Gi",
      pods: "110",
      ephemeralStorage: null,
    },
    providerId: null,
    createdAt: null,
  };
}

const T0 = 1_700_000_000_000;
const GI = 1024 ** 3;

const window: NodeUsageWindow = {
  nodes: named({
    hot: {
      cpuMillicores: [
        { t: T0, v: 1000 },
        { t: T0 + 60_000, v: 3600 },
      ],
      memoryBytes: [{ t: T0, v: 4 * GI }],
    },
    calm: {
      cpuMillicores: [{ t: T0, v: 400 }],
      memoryBytes: [{ t: T0, v: 2 * GI }],
    },
  }),
  newestAt: named({ fresh: T0 - 4 * 60_000 }),
  basis: "node",
  resolution: {
    key: "promBucketsMaxOver",
    values: { step: "30s", inner: "15s" },
  },
};

beforeEach(() => {
  capability.mockReturnValue({
    state: "ready",
    endpoint: "prometheus.monitoring:9090",
    vendor: "Prometheus",
    use: vi.fn(async () => window),
  });
});

describe("NodeUtilisation", () => {
  afterEach(() => useLocaleStore.setState({ choice: null }));

  /** A change of supplier with the same range must not reuse a fresh sample from the previous one. */
  it("withdraws node peaks before showing the second supplier", async () => {
    const first = { ...capability(), source: "first" };
    capability.mockReturnValue(first);
    const graph = () => (
      <NodeUtilisation nodes={[node("hot")]} range="6h" onRange={() => {}} />
    );
    const view = await wrap(graph());
    await screen.findByText("peak 90% · avg 58%");
    const ask = vi.fn(() => new Promise(() => {}));
    capability.mockReturnValue({ ...first, source: "next", use: ask });
    view.rerender(graph());
    expect(screen.queryByText("peak 90% · avg 58%")).toBeNull();
    expect(ask).toHaveBeenCalledOnce();
  });

  /** The busiest node first, its peak and average in words a reader can act on. */
  it("orders by headroom and prints peak and average as shares of allocatable", async () => {
    await wrap(
      <NodeUtilisation
        nodes={[node("calm"), node("hot")]}
        range="6h"
        onRange={() => {}}
      />
    );
    await screen.findByText("peak 90% · avg 58%");
    const rows = screen.getAllByRole("row");
    // Header row first, then the nodes.
    expect(rows[1]).toHaveTextContent("hot");
    expect(rows[1]).toHaveTextContent("peak 90% · avg 58%");
    expect(rows[2]).toHaveTextContent("calm");
    expect(rows[2]).toHaveTextContent("peak 10% · avg 10%");
  });

  /** A node drawn at zero because Prometheus has not heard from it yet is the lie this view exists to avoid. */
  it("says a node without series has none, with how old its newest sample is", async () => {
    await wrap(
      <NodeUtilisation
        nodes={[node("fresh"), node("hot")]}
        range="24h"
        onRange={() => {}}
      />
    );
    await screen.findByText(/no samples in the window/);
    const rows = screen.getAllByRole("row");
    expect(rows[2]).toHaveTextContent("fresh");
    expect(rows[2]).toHaveTextContent(/no samples in the window/);
    expect(rows[2]).toHaveTextContent(/the window asks for 24h/);
    expect(rows[2]).not.toHaveTextContent("peak 0%");
  });

  /**
   * The resolution under the table was an English literal from the range
   * table, so a Russian reader got "30s buckets, max over a 15s resolution"
   * beside the Russian endpoint line.
   */
  it("says the resolution in the reader's language", async () => {
    useLocaleStore.setState({ choice: "ru" });
    await wrap(
      <NodeUtilisation nodes={[node("calm")]} range="1h" onRange={() => {}} />
    );
    expect(
      await screen.findByText(/шаг 30s, максимум при разрешении 15s/)
    ).toBeInTheDocument();
    expect(screen.queryByText(/buckets/)).toBeNull();
  });

  it("marks a cordoned node as a decision rather than a fault", async () => {
    await wrap(
      <NodeUtilisation
        nodes={[node("calm", true)]}
        range="6h"
        onRange={() => {}}
      />
    );
    await screen.findByText(/peak 10%/);
    const rows = screen.getAllByRole("row");
    expect(rows[1]).toHaveTextContent("cordoned");
  });

  /**
   * Nine cells saying "no series" told the reader nothing. When no node has
   * a series on either basis the reason is said once, with what was asked
   * and where to look, and the cells stay quiet. Fails if the block is lost
   * or the cells go back to repeating it.
   */
  it("says once, above the table, that no node has a series on either basis", async () => {
    capability.mockReturnValue({
      state: "ready",
      endpoint: "localhost:20000",
      vendor: "Prometheus",
      page: vendorLink("prometheus", { tab: "monitors" }),
      use: vi.fn(async () => ({
        nodes: named({}),
        newestAt: named({}),
        newestKnown: true,
        basis: "pods",
        resolution: {
          key: "promBucketsMaxOver",
          values: { step: "3m", inner: "30s" },
        },
      })),
    });
    await wrap(
      <NodeUtilisation
        nodes={[node("a"), node("b"), node("c")]}
        range="6h"
        onRange={() => {}}
      />
    );
    const block = await screen.findByText(
      "No node has a CPU or memory series in Prometheus"
    );
    expect(screen.getAllByText(block.textContent ?? "")).toHaveLength(1);
    expect(
      screen.getByText("container_cpu_usage_seconds_total")
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Prometheus › Monitors" })
    ).toHaveAttribute("href", "/c/prod/integrations/prometheus?tab=monitors");
    expect(screen.queryByText("no series")).toBeNull();
    expect(screen.queryByRole("columnheader", { name: "Note" })).toBeNull();
    const rows = screen.getAllByRole("row");
    expect(rows).toHaveLength(4);
    expect(rows[1]).toHaveTextContent("none");
  });

  /**
   * A refused window is "could not look" on every row, never the all-silent
   * block. Fails if the collapse stops checking that the window was read.
   */
  it("says it could not look, not that there are no series, when the read is refused", async () => {
    capability.mockReturnValue({
      state: "ready",
      endpoint: "localhost:20000",
      vendor: "Prometheus",
      page: null,
      use: vi.fn(async () => {
        throw new Error("403 Forbidden");
      }),
    });
    await wrap(
      <NodeUtilisation
        nodes={[node("a"), node("b")]}
        range="6h"
        onRange={() => {}}
      />
    );
    await screen.findByText(/403 Forbidden/);
    expect(screen.getAllByText("could not look")).toHaveLength(4);
    expect(screen.queryByText(/No node has a CPU/)).toBeNull();
    expect(screen.queryByText("no series")).toBeNull();
  });

  /** A failed probe offers a retry, without promising a local chart the Nodes view has never recorded. */
  it("shows the failed probe and a way to ask again in Russian", async () => {
    useLocaleStore.setState({ choice: "ru" });
    const askAgain = vi.fn();
    capability.mockReturnValue({
      state: "unreachable",
      endpoint: "localhost:20000",
      vendor: "Prometheus",
      reason: "no route to host",
      askAgain,
      asking: false,
      settings: vendorLink("prometheus", { tab: "connection" }),
    });
    await wrap(
      <NodeUtilisation nodes={[node("calm")]} range="6h" onRange={() => {}} />
    );
    expect(screen.getByText(/no route to host/)).toHaveTextContent(
      "Не удалось прочитать историю из Prometheus"
    );
    screen.getByRole("button", { name: "Спросить снова" }).click();
    expect(askAgain).toHaveBeenCalledTimes(1);
  });

  /** A sum of pods is lower than the node's real usage, and the view has to say so. */
  it("says the figures are a sum of pods when that is what they are", async () => {
    capability.mockReturnValue({
      state: "ready",
      endpoint: "localhost:20000",
      vendor: "Prometheus",
      page: null,
      use: vi.fn(async () => ({ ...window, basis: "pods" })),
    });
    await wrap(
      <NodeUtilisation nodes={[node("hot")]} range="6h" onRange={() => {}} />
    );
    await screen.findByText("peak 90% · avg 58%");
    expect(screen.getByRole("note")).toHaveTextContent(
      /Summed from each node's pods/
    );
  });

  /** Some nodes answering and some not is per-row, and the block would be a lie about the ones that answered. */
  it("keeps per-row notes when only some nodes are silent", async () => {
    await wrap(
      <NodeUtilisation
        nodes={[node("hot"), node("cold")]}
        range="6h"
        onRange={() => {}}
      />
    );
    await screen.findByText("peak 90% · avg 58%");
    const rows = screen.getAllByRole("row");
    expect(rows[2]).toHaveTextContent("cold");
    expect(rows[2]).toHaveTextContent("no series");
    expect(screen.queryByText(/No node has a CPU/)).toBeNull();
    expect(screen.queryByRole("note")).toBeNull();
  });

  it("offers a Prometheus when there is none rather than an empty table", async () => {
    capability.mockReturnValue({ state: "absent" });
    await wrap(
      <NodeUtilisation nodes={[node("calm")]} range="6h" onRange={() => {}} />
    );
    expect(screen.getByText(/needs a Prometheus/)).toBeInTheDocument();
    expect(screen.queryByRole("table")).toBeNull();
  });

  /** The offer was a bare sentence on an empty canvas. Fails if it leaves the canon's empty state. */
  it("draws the missing Prometheus as the shared empty state", async () => {
    capability.mockReturnValue({ state: "absent" });
    const { container } = await wrap(
      <NodeUtilisation nodes={[node("calm")]} range="6h" onRange={() => {}} />
    );
    expect(container.querySelector("[data-empty-state]")).toHaveTextContent(
      /needs a Prometheus/
    );
  });

  /** A Prometheus the reader configured is still being asked whether it
   *  answers: offering to connect one then offers what was already done. */
  it("does not offer a Prometheus while the configured one is still being asked", async () => {
    capability.mockReturnValue({ state: "reading" });
    await wrap(
      <NodeUtilisation nodes={[node("calm")]} range="6h" onRange={() => {}} />
    );
    expect(screen.queryByText(/needs a Prometheus/)).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent(/Reading/i);
  });
});

describe("what the view offers Share", () => {
  /** Deleting the node's ref from the row breaks this: a shared table of
   *  utilisation would name a node with no way back to it. */
  it("carries a ref, and both lanes, on each table row", async () => {
    let collect: ReturnType<typeof useScreenSections> = null;
    function Probe() {
      collect = useScreenSections();
      return null;
    }
    await wrap(
      <ScreenShareProvider>
        <NodeUtilisation
          nodes={[node("calm"), node("hot")]}
          range="6h"
          onRange={() => {}}
        />
        <Probe />
      </ScreenShareProvider>
    );

    await screen.findByText("peak 90% · avg 58%");
    const section = collect!().find((s) => s.id === "utilisation")!;
    const rows = section.body.type === "table" ? section.body.rows : [];
    const hot = rows.find((row) => row.cells[0].text === "hot")!;
    expect(hot.cells[0]).toMatchObject({
      text: "hot",
      ref: { kind: "Node", stem: "hot" },
    });
    expect(hot.cells[1]).toMatchObject({ text: "peak 90% · avg 58%" });
    // A peak with no window is a number about nothing.
    expect(section.caption).toContain("6h");
  });

  /**
   * On kube-prometheus-stack the root cgroup is dropped and the figures are
   * a sum of pods, lower than the node's use. The view says so; the file
   * has to, or a colleague reads the sum as the node's headroom.
   */
  it("carries the pods-summed basis into the file", async () => {
    capability.mockReturnValue({
      state: "ready",
      endpoint: "localhost:20000",
      vendor: "Prometheus",
      page: null,
      use: vi.fn(async () => ({ ...window, basis: "pods" })),
    });
    let collect: ReturnType<typeof useScreenSections> = null;
    function Probe() {
      collect = useScreenSections();
      return null;
    }
    await wrap(
      <ScreenShareProvider>
        <NodeUtilisation nodes={[node("hot")]} range="6h" onRange={() => {}} />
        <Probe />
      </ScreenShareProvider>
    );
    await screen.findByText("peak 90% · avg 58%");
    expect(collect!().map((s) => s.id)).toContain("utilisation-basis");
  });

  /**
   * The configured Prometheus still being probed: the view says Reading,
   * and the file said this cluster needs a Prometheus connected. Fails if
   * a supplier being asked is exported as none.
   */
  it("exports a supplier still being asked as reading, not as none", async () => {
    capability.mockReturnValue({ state: "reading" });
    let collect: ReturnType<typeof useScreenSections> = null;
    function Probe() {
      collect = useScreenSections();
      return null;
    }
    await wrap(
      <ScreenShareProvider>
        <NodeUtilisation nodes={[node("hot")]} range="6h" onRange={() => {}} />
        <Probe />
      </ScreenShareProvider>
    );
    const section = collect!().find((s) => s.id === "utilisation")!;
    expect(JSON.stringify(section)).not.toContain("needs a Prometheus");
    expect(section.unread).toBe("Still being read when the report was made.");
  });

  /** Node trends have no observed local window to fall back to, either on screen or in Share. */
  it("names a refused history read in both places without inventing a fallback", async () => {
    capability.mockReturnValue({
      state: "ready",
      endpoint: "localhost:20000",
      vendor: "Prometheus",
      page: null,
      use: vi.fn().mockRejectedValue(new Error("403 Forbidden")),
    });
    let collect: ReturnType<typeof useScreenSections> = null;
    function Probe() {
      collect = useScreenSections();
      return null;
    }
    await wrap(
      <ScreenShareProvider>
        <NodeUtilisation nodes={[node("hot")]} range="6h" onRange={() => {}} />
        <Probe />
      </ScreenShareProvider>
    );
    const notice = await screen.findByText(/403 Forbidden/);
    const section = collect!().find((s) => s.id === "utilisation")!;
    expect(section.unread).toMatch(/403 Forbidden/);
    expect(notice).not.toHaveTextContent(/window the app watched/);
    expect(section.unread).not.toMatch(/window the app watched/);
  });

  /** An absent supplier must not conceal the refused node list in Share. */
  it.each(["ready", "absent"])(
    "marks the section unread when the node list did not answer and the supplier is %s",
    async (state) => {
      if (state === "absent") capability.mockReturnValue({ state });
      let collect: ReturnType<typeof useScreenSections> = null;
      function Probe() {
        collect = useScreenSections();
        return null;
      }
      await wrap(
        <ScreenShareProvider>
          <NodeUtilisation
            nodes={[]}
            nodesKnown={false}
            nodesReason="Forbidden"
            range="6h"
            onRange={() => {}}
          />
          <Probe />
        </ScreenShareProvider>
      );

      const section = collect!().find((s) => s.id === "utilisation");
      expect(section?.unread).toContain("Forbidden");
    }
  );
});
