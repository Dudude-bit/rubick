import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, beforeAll, describe, expect, it } from "vite-plus/test";
import { UsageChart } from "./usage-chart";
import type { UsageSample } from "@/lib/usage-history";
import { useLocaleStore } from "@/stores/localeStore";
import { useThemeStore } from "@/stores/themeStore";

// The band is loaded lazily; loaded once here, each render below resolves it
// inside `act` instead of drawing the fallback.
beforeAll(async () => {
  await import("./usage-band");
});

async function draw(ui: ReactElement) {
  let drawn!: ReturnType<typeof render>;
  await act(async () => {
    drawn = render(ui);
  });
  return drawn;
}

const series = (values: number[], from = 1_700_000_000_000): UsageSample[] =>
  values.map((cpuMillicores, index) => ({
    t: from + index * 2000,
    cpuMillicores,
    memoryBytes: null,
    restarts: null,
  }));

afterEach(() => {
  useThemeStore.setState({ fontSize: 16 });
});

/**
 * Hovers the band and waits for what it says.
 *
 * jsdom lays nothing out, and recharts asks the DOM where the pointer landed
 * relative to the chart, so the wrapper has to be given a box before a hover
 * can resolve to a bucket at all. The move is repeated on every poll because
 * recharts answers a pointer on the next animation frame, which jsdom serves
 * on its own schedule.
 */
async function hover(
  container: HTMLElement,
  clientX: number,
  expected: RegExp
) {
  const wrapper = container.querySelector<HTMLElement>(".recharts-wrapper")!;
  wrapper.getBoundingClientRect = () =>
    ({ left: 0, top: 0, width: 600, height: 56 }) as DOMRect;
  Object.defineProperty(wrapper, "offsetWidth", { value: 600 });
  Object.defineProperty(wrapper, "offsetHeight", { value: 56 });
  await waitFor(() => {
    fireEvent.mouseMove(wrapper, { clientX, clientY: 28 });
    expect(screen.getByRole("status").textContent).toMatch(expected);
  });
  return screen.getByRole("status");
}

/**
 * The shape a bar fill takes: an element sized as a share of a ceiling.
 * The chart's own surface fills its band by construction and is not one.
 */
const shares = (container: HTMLElement) =>
  [...container.querySelectorAll<HTMLElement>("[style*='width']")].filter(
    (element) =>
      !element.closest(".recharts-wrapper") &&
      /width:\s*\d+(\.\d+)?%/.test(element.getAttribute("style")!)
  );

describe("UsageChart with no limit", () => {
  it("says there is no limit instead of drawing a proportion of nothing", async () => {
    await draw(
      <UsageChart
        label="CPU"
        type="cpu"
        samples={series([10, 12, 11, 14])}
        limit={null}
        current={14}
      />
    );
    expect(screen.getByText(/No limit set/i)).toBeInTheDocument();
  });

  it("offers the reader no percentage, because there is nothing to be a percentage of", async () => {
    // The bug this replaces: a caption promising "against this pod's limits"
    // over a full-width empty track, which reads as 0% used.
    const { container } = await draw(
      <UsageChart
        label="CPU"
        type="cpu"
        samples={series([10, 12, 11, 14])}
        limit={null}
        current={14}
      />
    );
    expect(container.textContent).not.toMatch(/\d\s*%/);
    expect(container.textContent).not.toMatch(/\//);
  });

  it("draws neither a track nor a threshold rule with no ceiling to put one at", async () => {
    const { container } = await draw(
      <UsageChart
        label="CPU"
        type="cpu"
        samples={series([10, 12, 11, 14])}
        limit={null}
        current={14}
      />
    );
    expect(shares(container)).toHaveLength(0);
    // The baseline hairline is the only rule a band without a limit gets.
    expect(container.querySelectorAll(".recharts-reference-line")).toHaveLength(
      1
    );
    expect(container.textContent).not.toMatch(/limit \d/);
  });

  it("tells a screen reader the scale is what was used, not a limit", async () => {
    await draw(
      <UsageChart
        label="CPU"
        type="cpu"
        samples={series([10, 12, 11, 90])}
        limit={null}
        current={90}
      />
    );
    expect(screen.getByRole("img").getAttribute("aria-label")).toMatch(
      /no limit set, scaled to/i
    );
  });
});

describe("UsageChart with a limit", () => {
  it("reads how close it is without the reader doing the arithmetic", async () => {
    const { container } = await draw(
      <UsageChart
        label="CPU"
        type="cpu"
        samples={series([40, 45, 48])}
        limit={200}
        current={48}
      />
    );
    expect(container.textContent).toMatch(/48m\/200m · 24\s*%/);
    expect(screen.queryByText(/No limit set/i)).not.toBeInTheDocument();
  });

  it("draws the ceiling as a dashed rule carrying its own value", async () => {
    const { container } = await draw(
      <UsageChart
        label="CPU"
        type="cpu"
        samples={series([40, 45, 48])}
        limit={200}
        current={48}
      />
    );
    const dashed = [
      ...container.querySelectorAll(".recharts-reference-line line"),
    ].filter((line) => line.getAttribute("stroke-dasharray") !== null);
    expect(dashed).toHaveLength(1);
    expect(container.querySelector("svg")!.textContent).toContain("limit 200m");
  });

  it("names the limit in the description a screen reader gets", async () => {
    await draw(
      <UsageChart
        label="Memory"
        type="memory"
        samples={[
          {
            t: 1,
            cpuMillicores: null,
            memoryBytes: 96 * 1024 * 1024,
            restarts: null,
          },
          {
            t: 2000,
            cpuMillicores: null,
            memoryBytes: 100 * 1024 * 1024,
            restarts: null,
          },
        ]}
        limit={128 * 1024 * 1024}
        current={100 * 1024 * 1024}
      />
    );
    expect(screen.getByRole("img").getAttribute("aria-label")).toMatch(
      /limit 128Mi/
    );
  });
});

describe("UsageChart before there is a line", () => {
  it("says the window starts now rather than showing an empty box", async () => {
    await draw(
      <UsageChart
        label="CPU"
        type="cpu"
        samples={series([31])}
        limit={200}
        current={31}
      />
    );
    expect(
      screen.getByText(/metrics-server keeps no history/i)
    ).toBeInTheDocument();
  });

  it("draws the one reading as a point, not as a line joining nothing", async () => {
    const { container } = await draw(
      <UsageChart
        label="CPU"
        type="cpu"
        samples={series([31])}
        limit={200}
        current={31}
      />
    );
    expect(container.querySelectorAll(".recharts-dot").length).toBeGreaterThan(
      0
    );
  });

  it("still shows the reading it does have", async () => {
    await draw(
      <UsageChart
        label="CPU"
        type="cpu"
        samples={series([31])}
        limit={null}
        current={31}
      />
    );
    expect(screen.getByText("31")).toBeInTheDocument();
  });

  it("says nothing is reporting rather than reporting zero", async () => {
    // metrics-server is up — the block would not be drawing bands at all
    // otherwise — so the honest sentence is that it has no reading for
    // this object, not that the cluster lacks the server.
    const { container } = await draw(
      <UsageChart
        label="CPU"
        type="cpu"
        samples={[]}
        limit={200}
        current={null}
      />
    );
    expect(screen.getByText("not reporting")).toBeInTheDocument();
    expect(screen.queryByText("0")).not.toBeInTheDocument();
    // And no empty band where a chart would go.
    expect(container.querySelector("svg")).toBeNull();
  });

  /**
   * A pod that had finished said "not reporting", a fault's
   * wording. Fails if an idle object keeps that word, or a running one with
   * no reading loses it.
   */
  it("says nothing is running, not that it is not reporting, where nothing runs", async () => {
    await draw(
      <UsageChart
        label="CPU"
        type="cpu"
        samples={[]}
        limit={null}
        current={null}
        idle
      />
    );
    expect(screen.getByText("nothing running")).toBeInTheDocument();
    expect(screen.queryByText("not reporting")).toBeNull();
  });
});

describe("UsageChart gaps", () => {
  it("keeps the gap caption tied to the root text scale", async () => {
    useThemeStore.setState({ fontSize: 22 });
    const { container } = await draw(
      <UsageChart
        label="CPU"
        type="cpu"
        samples={[
          { t: 1000, cpuMillicores: 40, memoryBytes: null, restarts: null },
          { t: 3000, cpuMillicores: 44, memoryBytes: null, restarts: null },
          { t: 5000, cpuMillicores: null, memoryBytes: null, restarts: null },
          { t: 7000, cpuMillicores: 46, memoryBytes: null, restarts: null },
        ]}
        limit={200}
        current={46}
      />
    );

    const caption = [...container.querySelectorAll("text")].find((node) =>
      node.textContent?.includes("not sampled")
    );
    expect(caption).toHaveAttribute("font-size", "13.75");
  });

  it("breaks the line rather than bridging a bucket nothing was sampled in", async () => {
    const { container } = await draw(
      <UsageChart
        label="CPU"
        type="cpu"
        samples={[
          { t: 1000, cpuMillicores: 40, memoryBytes: null, restarts: null },
          { t: 3000, cpuMillicores: 44, memoryBytes: null, restarts: null },
          { t: 5000, cpuMillicores: null, memoryBytes: null, restarts: null },
          { t: 7000, cpuMillicores: 46, memoryBytes: null, restarts: null },
          { t: 9000, cpuMillicores: 48, memoryBytes: null, restarts: null },
        ]}
        limit={200}
        current={48}
      />
    );
    const line = container.querySelector(".recharts-area-curve")!;
    // Two runs, not one: a straight segment across missing data would be a
    // claim that nothing happened there, and nobody knows that.
    expect(line.getAttribute("d")!.match(/M/g)).toHaveLength(2);
  });
});

describe("UsageChart hover", () => {
  it("gives the value and the wall-clock time of the point under the pointer", async () => {
    const { container } = await draw(
      <UsageChart
        label="CPU"
        type="cpu"
        samples={series([40, 45, 48, 52])}
        limit={200}
        current={52}
      />
    );
    const tip = await hover(container, 560, /\d{1,2}:\d{2}:\d{2}/);
    expect(tip.textContent).toMatch(/\d+m/);
    // The noun follows the object: a node has capacity, not limits.
    expect(tip.textContent).toMatch(/% of limit/);
    expect(tip.textContent).toMatch(/ago/);
  });

  it("can be scrubbed from the keyboard, so the numbers are not hover-only", async () => {
    const { container } = await draw(
      <UsageChart
        label="CPU"
        type="cpu"
        samples={series([40, 45, 48, 52])}
        limit={200}
        current={52}
      />
    );
    const plot = container.querySelector<SVGSVGElement>(".recharts-surface")!;
    fireEvent.focus(plot);
    fireEvent.keyDown(plot, { key: "ArrowLeft" });
    await waitFor(() => expect(screen.getByRole("status")).toBeInTheDocument());
  });
});

describe("UsageChart restart marks", () => {
  const restarted: UsageSample[] = [
    { t: 1000, cpuMillicores: 40, memoryBytes: null, restarts: 0 },
    { t: 3000, cpuMillicores: 60, memoryBytes: null, restarts: 0 },
    { t: 5000, cpuMillicores: 4, memoryBytes: null, restarts: 1 },
    { t: 7000, cpuMillicores: 30, memoryBytes: null, restarts: 1 },
  ];

  it("describes a restart, since a drop to nothing and a climb back is the shape that matters", async () => {
    await draw(
      <UsageChart
        label="Memory"
        type="cpu"
        samples={restarted}
        limit={200}
        current={30}
      />
    );
    expect(screen.getByRole("img").getAttribute("aria-label")).toMatch(
      /1 restart/
    );
  });

  it("marks it on the band as a vertical rule of its own", async () => {
    const { container } = await draw(
      <UsageChart
        label="CPU"
        type="cpu"
        samples={restarted}
        limit={200}
        current={30}
      />
    );
    const vertical = [
      ...container.querySelectorAll(".recharts-reference-line line"),
    ].filter((line) => line.getAttribute("x1") === line.getAttribute("x2"));
    expect(vertical).toHaveLength(1);
  });
});

describe("UsageChart on an object with a capacity rather than limits", () => {
  it("calls the ceiling what the caller calls it", async () => {
    const { container } = await draw(
      <UsageChart
        label="CPU"
        type="cpu"
        samples={series([40, 45, 48, 52])}
        limit={200}
        limitNoun="capacityWord"
        current={52}
      />
    );
    await hover(container, 560, /% of capacity/);
  });
});

describe("UsageChart in the reader's language", () => {
  afterEach(() => useLocaleStore.setState({ choice: null }));

  /**
   * A range with nothing running read "peak 2.2/8.0 · 28%" beside the
   * Russian "среднее" under it: the word before the value was a literal.
   */
  it("calls the value of a finished range its peak in Russian", async () => {
    useLocaleStore.setState({ choice: "ru" });
    const { container } = await draw(
      <UsageChart
        label="CPU"
        type="cpu"
        samples={series([40, 56, 48])}
        limit={200}
        current={null}
        live={false}
        ranged
      />
    );
    expect(container.textContent).toMatch(/пик 56m\/200m · 28\s*%/);
    expect(container.textContent).not.toMatch(/peak/);
  });

  /**
   * The ceiling's rule was labelled with a default English "limit", on a
   * node as well, where the ceiling is capacity: "limit 8.0 сейчас".
   */
  it("names the ceiling's rule by what the caller calls it, in Russian", async () => {
    useLocaleStore.setState({ choice: "ru" });
    const { container } = await draw(
      <UsageChart
        label="CPU"
        type="cpu"
        samples={series([40, 45, 48])}
        limit={200}
        limitNoun="capacityWord"
        current={48}
        declared={null}
      />
    );
    const svg = container.querySelector("svg")!.textContent;
    expect(svg).toContain("ёмкость 200m сейчас");
    expect(svg).not.toMatch(/limit/);
  });

  /** Would break if an object with no reading said so in English again. */
  it("says nothing is reporting in Russian", async () => {
    useLocaleStore.setState({ choice: "ru" });
    await draw(
      <UsageChart
        label="CPU"
        type="cpu"
        samples={[]}
        limit={200}
        current={null}
      />
    );
    expect(screen.getByText("нет показаний")).toBeInTheDocument();
  });
});

describe("UsageChart motion", () => {
  it("never animates: the poll is every few seconds and a band that redraws itself is noise", async () => {
    const { container } = await draw(
      <UsageChart
        label="CPU"
        type="cpu"
        samples={series([40, 45, 48, 52])}
        limit={200}
        current={52}
      />
    );
    // recharts animates by mounting its own <animate>/CSS transitions; with
    // animation off the mark is drawn once, at its final geometry.
    expect(container.querySelectorAll("animate")).toHaveLength(0);
    const area = container.querySelector<SVGPathElement>(
      ".recharts-area-area"
    )!;
    expect(area.style.transition).toBe("");
  });
});

describe("UsageChart where a sample was missed", () => {
  const holed = (): UsageSample[] =>
    [0, 1000, 2000, 3000, 100_000].map((offset, index) => ({
      t: 1_700_000_000_000 + offset,
      cpuMillicores: index === 4 ? 60 : 40,
      memoryBytes: null,
      restarts: null,
    }));

  /**
   * A hole mid-line and lone end dots were drawn with nothing saying a sample
   * was missed. Fails if buckets nothing was sampled in are not marked as a
   * gap, or if hovering one does not say which span has no sample.
   */
  it("marks the hole and says which span has no sample", async () => {
    const { container } = await draw(
      <UsageChart
        label="CPU"
        type="cpu"
        samples={holed()}
        limit={200}
        current={60}
      />
    );
    expect(
      container.querySelectorAll(".recharts-reference-area").length
    ).toBeGreaterThan(0);
    const tip = await hover(container, 300, /No sample between/);
    expect(tip.textContent).toMatch(/No sample between \S+ and \S+/);
  });
});

describe("UsageChart before it has a line", () => {
  /** At 32 s the band was two dots in an unlabelled shaded box. Fails if the shaded span has no caption. */
  it("captions the shaded span", async () => {
    const { container } = await draw(
      <UsageChart
        label="CPU"
        type="cpu"
        samples={[
          {
            t: 1_000_000,
            cpuMillicores: 40,
            memoryBytes: null,
            restarts: null,
          },
          {
            t: 1_090_000,
            cpuMillicores: null,
            memoryBytes: null,
            restarts: null,
          },
          {
            t: 1_120_000,
            cpuMillicores: 46,
            memoryBytes: null,
            restarts: null,
          },
        ]}
        limit={200}
        current={46}
      />
    );
    expect(container.querySelector(".recharts-reference-area")).not.toBeNull();
    expect(container.textContent).toContain("not sampled");
  });

  /** A lone reading says when watching began, not just that it began. Fails if the clock leaves the sentence. */
  it("says when watching began beside a lone reading", async () => {
    const { container } = await draw(
      <UsageChart
        label="CPU"
        type="cpu"
        samples={[
          {
            t: 1_000_000,
            cpuMillicores: 40,
            memoryBytes: null,
            restarts: null,
          },
        ]}
        limit={200}
        current={40}
      />
    );
    expect(container.textContent).toMatch(/Watching since \d{1,2}:\d{2}/);
  });
});
