import { type ReactElement } from "react";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { useUsageHistoryStore } from "@/stores/usageHistoryStore";
import { useLocaleStore } from "@/stores/localeStore";
import { useClusterStore } from "@/stores/clusterStore";
import { renderWithRouter } from "@/test/render";
import type {
  ConnectionEdge,
  ObjectRef,
  PrometheusConnection,
  PrometheusProbe,
  PromSeries,
  ResourceConnections,
} from "@/generated/types";

/**
 * The backend, stubbed at the one boundary the vendor folder talks through.
 *
 * Mocking the capability instead would test the block against a fiction: the
 * three states this file pins are produced by the *registry* deciding what a
 * saved address and a probe add up to, and that decision is exactly what
 * must not be able to break silently.
 */
const getPrometheusConnection =
  vi.fn<() => Promise<PrometheusConnection | null>>();
const probePrometheus = vi.fn<() => Promise<PrometheusProbe>>();
const prometheusQueryRange = vi.fn<(query: string) => Promise<PromSeries[]>>();
const prometheusQuery = vi.fn<() => Promise<PromSeries[]>>();

vi.mock("@/lib/commands", () => ({
  commands: {
    detectInClusterExtensions: () => Promise.resolve([]),
    getPrometheusConnection: () => getPrometheusConnection(),
    probePrometheus: () => probePrometheus(),
    prometheusQueryRange: (query: string) => prometheusQueryRange(query),
    prometheusQuery: () => prometheusQuery(),
    forgetDiscovery: () => Promise.resolve(),
  },
}));

const { UsageBlock } = await import("./usage-block");

const wrap = (node: ReactElement) =>
  renderWithRouter(node, {
    at: "/c/prod/pods/k8s-gui-test/busy-demo",
    route: "/c/$cluster/$",
  });

const CONNECTED: PrometheusConnection = {
  url: "http://prometheus.monitoring:9090",
  authType: "none",
  hasToken: false,
  insecureTls: false,
};

const ANSWERED: PrometheusProbe = {
  ok: true,
  at: 1_700_000_000_000,
  latencyMs: 4,
  noAddress: false,
  version: "2.55.1",
};

/** A minute of memory, at the resolution a 15m range would ask for. */
const series = (): PromSeries[] => [
  {
    labels: {},
    points: Array.from({ length: 4 }, (_, i) => ({
      t: 1_700_000_000_000 + i * 15_000,
      v: 40 + i,
    })),
  },
];

beforeEach(() => {
  vi.clearAllMocks();
  useUsageHistoryStore.getState().clear();
  useClusterStore.setState({ currentContext: "k3d-k8s-gui-dev" });
  getPrometheusConnection.mockResolvedValue(null);
  probePrometheus.mockResolvedValue(ANSWERED);
  prometheusQueryRange.mockResolvedValue(series());
  prometheusQuery.mockResolvedValue([]);
});

const subject: ObjectRef = {
  kind: "Pod",
  name: "mounts-demo",
  namespace: "k8s-gui-test",
  existence: "present",
  facts: null,
};

const withClaim = (): ResourceConnections => {
  const edge: ConnectionEdge = {
    from: subject,
    to: {
      kind: "PersistentVolumeClaim",
      name: "pvc-demo",
      namespace: "k8s-gui-test",
      existence: "present",
      facts: {
        kind: "claim",
        phase: "Bound",
        capacity: "1Gi",
        storageClass: "local-path",
      },
    },
    relation: {
      verb: "uses",
      usages: [
        {
          how: "mount",
          container: "app",
          path: "/var/lib/data",
          readOnly: false,
          subPath: null,
          volume: "data",
          projected: false,
          optional: false,
        },
      ],
    },
  };
  return { subject, edges: [edge], stops: [], published: [], notLookedAt: [] };
};

// The detection scan is gated on a standing connection now — these tests
// exercise what detection hands out, so the gate is opened for them.
beforeEach(() => {
  useClusterStore.setState({ isConnected: true, currentContext: "test" });
});

describe("UsageBlock when metrics-server is missing", () => {
  beforeEach(() => useUsageHistoryStore.getState().clear());

  it("degrades to saying so rather than to an empty plot", async () => {
    await wrap(
      <UsageBlock
        kind="Pod"
        uid="uid-1"
        cpu={null}
        memory={null}
        cpuLimit={200}
        memoryLimit={null}
        sampledAt={null}
        status={{ status: "notInstalled", message: null }}
      />
    );
    expect(
      screen.getAllByRole("img", { name: "metrics-server not installed" })
    ).toHaveLength(2);
    expect(document.querySelector("svg:not([aria-hidden])")).toBeNull();
  });

  /**
   * A refused metrics read is not a missing metrics-server: the reader who
   * was told to install it could not, and had nothing to install. Fails if
   * every reason collapses into one sentence again.
   */
  it("names a refusal as a refusal, not as a missing install", async () => {
    await wrap(
      <UsageBlock
        kind="Pod"
        uid="uid-1"
        cpu={null}
        memory={null}
        cpuLimit={200}
        memoryLimit={null}
        sampledAt={null}
        status={{ status: "forbidden", message: null }}
      />
    );
    expect(
      screen.getAllByRole("img", {
        name: "metrics not readable with this access",
      })
    ).toHaveLength(2);
    expect(
      screen.queryByRole("img", { name: /metrics-server not installed/ })
    ).toBeNull();
  });

  it("offers no range picker when there is nothing to range over", async () => {
    await wrap(
      <UsageBlock
        kind="Pod"
        uid="uid-1"
        cpu={null}
        memory={null}
        cpuLimit={200}
        memoryLimit={null}
        sampledAt={null}
        status={{ status: "notInstalled", message: null }}
      />
    );
    expect(
      screen.queryByRole("button", { name: "1h" })
    ).not.toBeInTheDocument();
  });
});

describe("UsageBlock on a pod that has ended", () => {
  /** The pod itself says it finished. Losing metrics-server must not turn this into a missing reading. */
  it("keeps the idle reason and the absence of a live line without metrics-server", async () => {
    await wrap(
      <UsageBlock
        kind="Pod"
        uid="uid-ended-no-metrics"
        cpu={null}
        memory={null}
        cpuLimit={200}
        memoryLimit={null}
        sampledAt={null}
        live={false}
        scope="nothing running"
        idleNote="This pod has finished."
        status={{ status: "notInstalled", message: null }}
      />
    );
    expect(screen.getByText("This pod has finished.")).toBeVisible();
    expect(screen.getByTestId("section-count")).toHaveTextContent(
      "nothing running"
    );
    expect(
      screen.queryByText(/this is the window|no current sample|not reporting/i)
    ).toBeNull();
  });

  /**
   * An ended pod with no Prometheus read "Reading what  kept from while it
   * was running." with the vendor missing, at a different indent from the
   * note under it. Fails if a vendor-less pod names a source it does not have,
   * or the idle note leaves the plot's column.
   */
  it("names no history source it does not have, and aligns the note with the others", async () => {
    await wrap(
      <UsageBlock
        kind="Pod"
        uid="uid-ended"
        cpu={null}
        memory={null}
        cpuLimit={200}
        memoryLimit={null}
        sampledAt={null}
        live={false}
        idleNote="This pod has finished."
        status={{ status: "available", message: null }}
      />
    );
    const note = screen.getByText("This pod has finished.");
    expect(note.textContent).not.toMatch(/kept from|Reading what/);
    expect(note.style.paddingLeft).toBe("104px");
  });
});

describe("UsageBlock range picker", () => {
  beforeEach(() => useUsageHistoryStore.getState().clear());

  it("draws the longer ranges as unavailable rather than pretending they work", async () => {
    await wrap(
      <UsageBlock
        kind="Pod"
        uid="uid-2"
        cpu={48}
        memory={null}
        cpuLimit={200}
        memoryLimit={null}
        sampledAt={1_700_000_000_000}
        status={{ status: "available", message: null }}
      />
    );
    for (const range of ["1h", "6h", "24h"]) {
      expect(screen.getByRole("button", { name: range })).toBeDisabled();
    }
  });

  it("names what the ranges are waiting on", async () => {
    await wrap(
      <UsageBlock
        kind="Pod"
        uid="uid-2b"
        cpu={48}
        memory={null}
        cpuLimit={200}
        memoryLimit={null}
        sampledAt={1_700_000_000_000}
        status={{ status: "available", message: null }}
      />
    );
    expect(
      screen.getByRole("button", { name: "1h" }).getAttribute("title")
    ).toMatch(/Prometheus/);
  });
});

describe("UsageBlock storage summary", () => {
  beforeEach(() => useUsageHistoryStore.getState().clear());

  const renderWithStorage = () =>
    wrap(
      <UsageBlock
        kind="Pod"
        uid="uid-3"
        cpu={48}
        memory={null}
        cpuLimit={200}
        memoryLimit={null}
        sampledAt={1_700_000_000_000}
        status={{ status: "available", message: null }}
        connections={withClaim()}
      />
    );

  it("gives the declared size of what the workload mounts", async () => {
    await renderWithStorage();
    expect(screen.getByText(/pvc-demo/)).toBeInTheDocument();
    expect(screen.getByText("1Gi")).toBeInTheDocument();
  });

  it("says the number is size and not fullness", async () => {
    await renderWithStorage();
    expect(
      screen.getByText(/Declared size, not how full/i)
    ).toBeInTheDocument();
    expect(
      screen.getByText(/a Prometheus can read and this app cannot/i)
    ).toBeInTheDocument();
  });

  it("draws no used-vs-total bar for a volume, because nothing measured one", async () => {
    const { container } = await renderWithStorage();
    const storage = screen.getByText(
      /Declared size, not how full/i
    ).parentElement!;
    expect(storage.querySelectorAll('[style*="width"]')).toHaveLength(0);
    // And no percentage anywhere near the volume line.
    expect(container.textContent).not.toMatch(/1Gi[^.]*\d+\s*%/);
  });
});

describe("UsageBlock window label", () => {
  beforeEach(() => useUsageHistoryStore.getState().clear());

  it("says the history is only what this page has watched", async () => {
    await wrap(
      <UsageBlock
        kind="Pod"
        uid="uid-4"
        cpu={48}
        memory={96}
        cpuLimit={200}
        memoryLimit={128}
        sampledAt={Date.now()}
        status={{ status: "available", message: null }}
      />
    );
    expect(
      screen.getByText(/watched since \d{1,2}:\d{2}/i)
    ).toBeInTheDocument();
  });
});

describe("UsageBlock with no limits at all", () => {
  beforeEach(() => useUsageHistoryStore.getState().clear());

  /** Two polls, so the bands are past "watching from now" and drawing. */
  const renderPolled = async (props: {
    uid: string;
    cpuLimit: number | null;
    memoryLimit: number | null;
    noLimitNote?: "noLimitsDeclared";
  }) => {
    const base = {
      kind: "Pod" as const,
      cpu: 12,
      memory: 4096,
      status: { status: "available" as const, message: null },
    };
    const view = await wrap(
      <UsageBlock {...base} {...props} sampledAt={1_700_000_000_000} />
    );
    view.rerender(
      <UsageBlock {...base} {...props} sampledAt={1_700_000_002_000} />
    );
    return view;
  };

  it("says there is no ceiling once, not once per measure", async () => {
    await renderPolled({ uid: "uid-5", cpuLimit: null, memoryLimit: null });
    expect(screen.getAllByText(/No limit set/i)).toHaveLength(1);
  });

  it("shows neither a denominator nor a percentage for either measure", async () => {
    // The live bug: a caption promising "against this pod's limits" over a
    // full-width empty track, on a pod that declares none.
    const { container } = await renderPolled({
      uid: "uid-6",
      cpuLimit: null,
      memoryLimit: null,
    });
    expect(container.textContent).not.toMatch(/\d\s*%/);
    // Nothing on either row is sized as a fraction of a ceiling. The chart's
    // own surface fills its band by construction and is not one.
    const shares = [
      ...container.querySelectorAll<HTMLElement>('[style*="width"]'),
    ].filter((element) => !element.closest(".recharts-wrapper"));
    expect(shares).toHaveLength(0);
  });

  /**
   * "No limits declared" under CPU while the Memory band below
   * drew "limit 128Mi". Fails if the one measure without a ceiling is not
   * named in its sentence, or the other measure is said to lack one.
   */
  it("still attaches the sentence to the one measure that lacks a ceiling, naming it", async () => {
    const { container } = await renderPolled({
      uid: "uid-7",
      cpuLimit: null,
      memoryLimit: 128 * 1024 * 1024,
    });
    expect(screen.getAllByText(/^No CPU limit set/)).toHaveLength(1);
    expect(screen.queryByText(/^No limit set/)).toBeNull();
    expect(screen.queryByText(/memory limit/i)).toBeNull();
    // The measure that does have one still reads against it.
    expect(container.textContent).toMatch(/\/128Mi/);
  });

  /** The shot's own case, a workload's template: fails if its note says "no limits" where only memory's is missing. */
  it("names the measure a workload's template leaves without a limit", async () => {
    await renderPolled({
      uid: "uid-8",
      cpuLimit: 500,
      memoryLimit: null,
      noLimitNote: "noLimitsDeclared",
    });
    expect(
      screen.getAllByText(/^No memory limit declared on this template/)
    ).toHaveLength(1);
    expect(screen.queryByText(/^No limits declared/)).toBeNull();
  });
});

describe("UsageBlock degraded, on a workload that declares no limits", () => {
  beforeEach(() => useUsageHistoryStore.getState().clear());

  const renderDegraded = () =>
    wrap(
      <UsageBlock
        kind="Pod"
        uid="uid-8"
        cpu={null}
        memory={null}
        cpuLimit={null}
        memoryLimit={null}
        sampledAt={null}
        status={{ status: "error", message: "503" }}
      />
    );

  it("draws no track, because there is neither a reading nor a denominator", async () => {
    // The screenshotted bug, in the one path that still fell back to bars:
    // a full-width empty track under a caption promising a comparison
    // against limits the workload does not declare.
    const { container } = await renderDegraded();
    expect(container.querySelectorAll('[style*="width"]')).toHaveLength(0);
    expect(container.textContent).not.toMatch(/\d\s*%/);
  });

  it("does not claim to be measuring against limits that do not exist", async () => {
    await renderDegraded();
    expect(
      screen.queryByText(/against declared limits/i)
    ).not.toBeInTheDocument();
    expect(screen.getByText(/no limits declared/i)).toBeInTheDocument();
  });
});

describe("UsageBlock on a node with no metrics-server", () => {
  beforeEach(() => useUsageHistoryStore.getState().clear());

  /**
   * Sam's node page read "against declared capacitys", a plural built by
   * adding "s", and "metrics-server not installed/1.0" ran the reason into
   * the capacity.
   */
  it("says what it measures against in a whole phrase, and no ratio of nothing", async () => {
    await wrap(
      <UsageBlock
        kind="Node"
        uid="node-1"
        cpu={null}
        memory={null}
        cpuLimit={1000}
        memoryLimit={2 * 1024 ** 3}
        limitNoun="capacityWord"
        sampledAt={null}
        status={{ status: "notInstalled", message: "404 page not found" }}
      />
    );
    expect(screen.getByText("against declared capacity")).toBeInTheDocument();
    expect(screen.queryByText(/capacitys/)).toBeNull();
    expect(
      screen.getAllByRole("img", { name: "metrics-server not installed" })
    ).toHaveLength(2);
  });
});

describe("UsageBlock in its first seconds", () => {
  beforeEach(() => useUsageHistoryStore.getState().clear());

  it("says the window starts now, once for the pair rather than once per band", async () => {
    await wrap(
      <UsageBlock
        kind="Pod"
        uid="uid-9"
        cpu={48}
        memory={96}
        cpuLimit={200}
        memoryLimit={128}
        sampledAt={1_700_000_000_000}
        status={{ status: "available", message: null }}
      />
    );
    expect(screen.getAllByText(/Watching since \d{1,2}:\d{2}/i)).toHaveLength(
      1
    );
  });
});

/**
 * The three states section 4 of the integrations mock owes, each pinned.
 *
 * The middle one is the trap and the reason this describe block exists: an
 * integration that falls back silently is indistinguishable from one nobody
 * configured, and the reader concludes the app is broken rather than their
 * Prometheus.
 */
describe("UsageBlock and a history supplier", () => {
  const live = {
    kind: "Pod" as const,
    cpu: 48,
    memory: 96,
    cpuLimit: 200,
    memoryLimit: 128,
    sampledAt: 1_700_000_000_000,
    status: { status: "available" as const, message: null },
    history: {
      kind: "pod" as const,
      namespace: "k8s-gui-test",
      pod: "busy-demo-cb8d8b486-4r2jl",
    },
  };

  /**
   * Would break if the offer disappeared, or grew into an advert. One quiet
   * line, once, under a chart that is whole without it.
   */
  it("not configured: the core chart, dimmed ranges, and one quiet offer", async () => {
    await wrap(<UsageBlock {...live} uid="uid-10" />);

    expect(
      await screen.findByText(/Longer than this needs a Prometheus/i)
    ).toBeInTheDocument();
    for (const range of ["15m", "1h", "6h", "24h"]) {
      expect(screen.getByRole("button", { name: range })).toBeDisabled();
    }
    // The core answer is drawn and stays drawn.
    expect(
      screen.getAllByText(/watched since \d|watching from now/i).length
    ).toBeGreaterThan(0);
    expect(screen.getByRole("link", { name: "connect one" })).toHaveAttribute(
      "href",
      "/c/prod/integrations"
    );
  });

  /**
   * With metrics-server not installed the offer read "Longer than this",
   * under two rows saying there is no "this". Fails if it does again, or
   * the offer goes.
   */
  it("not configured and no metrics-server: offers the history without a window to be longer than", async () => {
    await wrap(
      <UsageBlock
        {...live}
        uid="uid-10-absent"
        cpu={null}
        memory={null}
        sampledAt={null}
        status={{ status: "notInstalled", message: null }}
      />
    );

    expect(
      await screen.findByText(
        /Without live readings, a Prometheus can still draw these over time/
      )
    ).toBeInTheDocument();
    expect(screen.queryByText(/Longer than this/)).toBeNull();
    expect(screen.getByRole("link", { name: "connect one" })).toHaveAttribute(
      "href",
      "/c/prod/integrations"
    );
  });

  /**
   * A Prometheus the reader configured is still being probed. The offer to
   * connect one used to show for that whole while, offering what they had
   * already done.
   */
  it("configured and still being asked: no offer to connect one", async () => {
    getPrometheusConnection.mockResolvedValue(CONNECTED);
    probePrometheus.mockReturnValueOnce(new Promise(() => {}));

    await wrap(<UsageBlock {...live} uid="uid-10-probing" />);

    await waitFor(() => expect(probePrometheus).toHaveBeenCalled());
    expect(screen.queryByText(/needs a Prometheus/i)).toBeNull();
    expect(screen.queryByRole("link", { name: "connect one" })).toBeNull();
  });

  /**
   * Would break if the ranges stopped coming alive, or if the chart stopped
   * saying where its numbers came from. A chart whose provenance is unstated
   * is a chart nobody can check.
   */
  it("working: the ranges are live and the label names the endpoint", async () => {
    getPrometheusConnection.mockResolvedValue(CONNECTED);

    await wrap(<UsageBlock {...live} uid="uid-11" />);

    const hour = await screen.findByRole("button", { name: "1h" });
    await waitFor(() => expect(hour).toBeEnabled());
    // The offer is gone, because there is nothing left to offer.
    expect(
      screen.queryByText(/Longer than this needs a Prometheus/i)
    ).toBeNull();

    await userEvent.click(hour);

    expect(
      await screen.findByText(/from prometheus\.monitoring:9090/)
    ).toBeInTheDocument();
    // And the resolution, because a bucket that hides a spike must say how
    // wide it is and whether it holds the peak.
    expect(
      screen.getByText(/30s buckets, max over a 15s resolution/)
    ).toBeInTheDocument();
  });

  /** Clearing a range disabled the next query with the previous range still held, dimming the live chart forever. */
  it("dims the old range only while switching, never after returning to live", async () => {
    getPrometheusConnection.mockResolvedValue(CONNECTED);
    await wrap(<UsageBlock {...live} uid="uid-range-clear" />);
    const hour = await screen.findByRole("button", { name: "1h" });
    await waitFor(() => expect(hour).toBeEnabled());
    await userEvent.click(hour);
    await screen.findByText(/from prometheus\.monitoring:9090/);
    prometheusQueryRange.mockReturnValue(new Promise(() => {}));
    const six = screen.getByRole("button", { name: "6h" });
    await userEvent.click(six);
    expect(screen.getByText("CPU").closest(".opacity-60")).not.toBeNull();
    await userEvent.click(six);
    expect(six).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByText(/from prometheus\.monitoring:9090/)).toBeNull();
    expect(screen.getByText("CPU").closest(".opacity-60")).toBeNull();
  });

  /** With no live sampler, the fallback window the message once promised does not exist. */
  it("names a failed history supplier without claiming local history when metrics are unavailable", async () => {
    getPrometheusConnection.mockResolvedValue(CONNECTED);
    probePrometheus.mockResolvedValue({
      ok: false,
      at: 1_700_000_000_000,
      latencyMs: 12,
      noAddress: false,
      reason: "no route to host",
    });
    await wrap(
      <UsageBlock
        {...live}
        uid="uid-both-unavailable"
        cpu={null}
        memory={null}
        sampledAt={null}
        status={{ status: "forbidden", message: null }}
      />
    );
    const notice = await screen.findByText(/no route to host/);
    expect(notice).toHaveTextContent("Could not read history from Prometheus");
    expect(notice).not.toHaveTextContent(/window the app watched/);
    expect(screen.getByRole("button", { name: "Ask again" })).toBeEnabled();
  });

  /**
   * The resolution came from the range table as an English literal, so the
   * caption read "из prometheus.monitoring:9090 · 30s buckets, max over a
   * 15s resolution" on a Russian page.
   */
  it("working: the resolution is in the reader's language", async () => {
    getPrometheusConnection.mockResolvedValue(CONNECTED);
    useLocaleStore.setState({ choice: "ru" });
    try {
      await wrap(<UsageBlock {...live} uid="uid-11-ru" />);
      const hour = await screen.findByRole("button", { name: "1h" });
      await waitFor(() => expect(hour).toBeEnabled());
      await userEvent.click(hour);

      expect(
        await screen.findByText(/шаг 30s, максимум при разрешении 15s/)
      ).toBeInTheDocument();
      expect(screen.queryByText(/buckets/)).toBeNull();
    } finally {
      useLocaleStore.setState({ choice: null });
    }
  });

  /**
   * **The one that must fail if the fallback stops stating the loss.**
   *
   * Both halves are the assertion: the core chart is still there, *and* the
   * reader is told which of the two possible worlds they are in. Dropping
   * either one is the bug.
   */
  it("unreachable: the watched window comes back and the loss is stated", async () => {
    getPrometheusConnection.mockResolvedValue(CONNECTED);
    probePrometheus.mockResolvedValue({
      ok: false,
      at: 1_700_000_000_000,
      latencyMs: 12,
      noAddress: false,
      reason: "no route to host",
    });

    await wrap(<UsageBlock {...live} uid="uid-12" />);

    const said = await screen.findByText(/did not answer/i);
    expect(said.textContent).toMatch(/Prometheus did not answer/);
    expect(said.textContent).toMatch(/no route to host/);
    expect(said.textContent).toMatch(
      /This is the window the app watched itself; the longer ranges are gone until it is back/
    );

    // An integration may never take something away.
    expect(
      screen.getAllByText(/watched since \d|watching from now/i).length
    ).toBeGreaterThan(0);
    // And it must not read as never-configured.
    expect(
      screen.queryByText(/Longer than this needs a Prometheus/i)
    ).toBeNull();

    // A probe that failed is never retried on its own: the sentence offers
    // to ask again, and asking runs the probe once more.
    probePrometheus.mockResolvedValue(ANSWERED);
    await userEvent.click(screen.getByRole("button", { name: "Ask again" }));
    await waitFor(() =>
      expect(screen.queryByText(/did not answer/i)).toBeNull()
    );
  });

  /**
   * Would break if the page started waiting on somebody else's server before
   * drawing numbers it already had — which would make the page worse with
   * the integration than without one.
   */
  it("never blocks the live window on the range query", async () => {
    getPrometheusConnection.mockResolvedValue(CONNECTED);
    prometheusQueryRange.mockReturnValue(new Promise(() => {}));

    await wrap(<UsageBlock {...live} uid="uid-13" />);

    const hour = await screen.findByRole("button", { name: "1h" });
    await waitFor(() => expect(hour).toBeEnabled());
    await userEvent.click(hour);

    // Still the watched window, drawn, while the range is in flight.
    expect(
      screen.getAllByText(/watched since \d|watching from now/i).length
    ).toBeGreaterThan(0);
  });
});

describe("UsageBlock storage fullness", () => {
  const withFullness = (used: number, capacity: number): PromSeries[][] => [
    [
      {
        labels: { persistentvolumeclaim: "pvc-demo" },
        points: [{ t: 1, v: used }],
      },
    ],
    [
      {
        labels: { persistentvolumeclaim: "pvc-demo" },
        points: [{ t: 1, v: capacity }],
      },
    ],
  ];

  /**
   * Would break if the fallback sentence survived a volume that was actually
   * measured, or if fullness arrived as a bare percentage — the kubelet
   * reports the filesystem behind the volume, which for a quota-less
   * provisioner is the node's disk and not the declared 1Gi.
   */
  it("states used and capacity, and drops the sentence it replaced", async () => {
    getPrometheusConnection.mockResolvedValue(CONNECTED);
    const answers = withFullness(512 * 1024 * 1024, 1024 * 1024 * 1024);
    prometheusQuery
      .mockResolvedValueOnce(answers[0])
      .mockResolvedValueOnce(answers[1]);

    await wrap(
      <UsageBlock
        kind="Pod"
        uid="uid-14"
        cpu={48}
        memory={96}
        cpuLimit={200}
        memoryLimit={128}
        sampledAt={1_700_000_000_000}
        status={{ status: "available", message: null }}
        connections={withClaim()}
      />
    );

    expect(
      await screen.findByText(/512Mi used of 1Gi · 50%/)
    ).toBeInTheDocument();
    expect(screen.queryByText(/Declared size, not how full/i)).toBeNull();
  });

  /**
   * Would break if a volume the kubelet does not report on started drawing
   * an empty bar. "No kubelet scraping" and "an unprovisioned volume" look
   * identical from here, and an empty bar reads as 0% full for both.
   */
  it("keeps the fallback sentence for a volume nothing measured", async () => {
    getPrometheusConnection.mockResolvedValue(CONNECTED);
    prometheusQuery.mockResolvedValue([]);

    await wrap(
      <UsageBlock
        kind="Pod"
        uid="uid-15"
        cpu={48}
        memory={96}
        cpuLimit={200}
        memoryLimit={128}
        sampledAt={1_700_000_000_000}
        status={{ status: "available", message: null }}
        connections={withClaim()}
      />
    );

    expect(
      await screen.findByText(/Declared size, not how full/i)
    ).toBeInTheDocument();
    expect(screen.queryByText(/used of/)).toBeNull();
  });
});

describe("UsageBlock without metrics-server but with a history supplier", () => {
  beforeEach(() => useUsageHistoryStore.getState().clear());

  /**
   * The chart used to need metrics-server to draw at all, so a cluster
   * without it and with a Prometheus full of history showed an empty row.
   * The history is a different source and stands on its own; only the live
   * line depends on the sampler.
   */
  it("draws what Prometheus kept and says there is no current sample", async () => {
    getPrometheusConnection.mockResolvedValue(CONNECTED);
    probePrometheus.mockResolvedValue(ANSWERED);
    prometheusQueryRange.mockImplementation(async (query) =>
      query.includes("kube_pod_container_resource") ? [] : series()
    );
    prometheusQuery.mockResolvedValue([]);

    await wrap(
      <UsageBlock
        kind="Pod"
        uid="uid-nms"
        cpu={null}
        memory={null}
        cpuLimit={200}
        memoryLimit={null}
        sampledAt={null}
        status={{ status: "notInstalled", message: null }}
        history={{
          kind: "pod",
          namespace: "k8s-gui-test",
          pod: "busy-demo-cb8d8b486-4r2jl",
        }}
      />
    );

    expect(
      await screen.findByText(
        /There is no current sample \(metrics-server not installed\)/
      )
    ).toBeInTheDocument();
    await waitFor(() => expect(document.querySelector("svg")).not.toBeNull());
    expect(screen.queryByText("metrics-server not installed")).toBeNull();
    // kube-state-metrics answered nothing, so the declared lines are today's
    // figures and the chart says so rather than drawing history it lacks.
    expect(
      await screen.findByText(/kube-state-metrics is not in this Prometheus/)
    ).toBeInTheDocument();
  });
});

/**
 * kube-prometheus-stack drops the root cgroup series, so a node's chart is
 * the sum of its pods, lower than what the node uses. The Nodes list says so
 * and was tested; the same chart on the node's own page was not.
 */
describe("UsageBlock for a node summed from its pods", () => {
  const node = {
    kind: "Node" as const,
    cpu: 480,
    memory: 960,
    cpuLimit: 4000,
    memoryLimit: 8192,
    sampledAt: 1_700_000_000_000,
    status: { status: "available" as const, message: null },
    history: { kind: "node" as const, node: "worker-1" },
  };

  async function openHour(uid: string) {
    getPrometheusConnection.mockResolvedValue(CONNECTED);
    await wrap(<UsageBlock {...node} uid={uid} />);
    const hour = await screen.findByRole("button", { name: "1h" });
    await waitFor(() => expect(hour).toBeEnabled());
    await userEvent.click(hour);
  }

  it("says the figures are a sum of pods when the root cgroup is not there", async () => {
    prometheusQueryRange.mockImplementation(async (query) =>
      query.includes('id="/"') ? [] : series()
    );
    await openHour("uid-node-pods");
    expect(
      await screen.findByText(/Summed from each node's pods/)
    ).toBeInTheDocument();
  });

  it("says nothing of pods when the node's own series answered", async () => {
    await openHour("uid-node-root");
    await screen.findByText(/from prometheus\.monitoring:9090/);
    expect(screen.queryByText(/Summed from each node's pods/)).toBeNull();
  });
});

describe("UsageBlock while the metrics read has not answered", () => {
  beforeEach(() => useUsageHistoryStore.getState().clear());

  const unanswered = {
    kind: "Deployment",
    uid: "uid-pending",
    cpu: null,
    memory: null,
    cpuLimit: 200,
    memoryLimit: null,
    sampledAt: null,
    status: null,
  } as const;

  /**
   * An object metrics-server had nothing for and an object it was never
   * asked about drew the same "not reporting" rows. Fails if a read still on
   * its way is said as "not reporting".
   */
  it("holds the bands as a skeleton instead of saying not reporting", async () => {
    await wrap(
      <UsageBlock
        {...unanswered}
        reading={{ pending: true, error: null, retry: vi.fn() }}
      />
    );
    expect(screen.queryByText("not reporting")).toBeNull();
    expect(screen.getByRole("status")).toHaveAttribute("aria-busy", "true");
  });

  /**
   * Fails if a refused or failed metrics read is drawn as rows that say the
   * object reports nothing, or offers no way to ask again.
   */
  it("says the read failed and offers to ask again instead of not reporting", async () => {
    const retry = vi.fn();
    await wrap(
      <UsageBlock
        {...unanswered}
        reading={{ pending: false, error: new Error("boom"), retry }}
      />
    );
    expect(screen.queryByText("not reporting")).toBeNull();
    expect(
      screen.getByText(/Could not read CPU and memory from metrics-server/)
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /again/i }));
    await waitFor(() => expect(retry).toHaveBeenCalled());
  });

  /** Fails if the failure branch is keyed on the error alone, so a stale error hides a reading that did arrive. */
  it("draws the bands once a reading has arrived, whatever the last read said", async () => {
    await wrap(
      <UsageBlock
        {...unanswered}
        cpu={48}
        status={{ status: "available", message: null }}
        reading={{ pending: false, error: new Error("boom"), retry: vi.fn() }}
      />
    );
    expect(
      screen.queryByText(/Could not read CPU and memory/)
    ).not.toBeInTheDocument();
  });
});

describe("UsageBlock storage fullness that could not be read", () => {
  beforeEach(() => useUsageHistoryStore.getState().clear());

  const mounted = () =>
    wrap(
      <UsageBlock
        kind="Pod"
        uid="uid-fullness"
        cpu={48}
        memory={96}
        cpuLimit={200}
        memoryLimit={128}
        sampledAt={1_700_000_000_000}
        status={{ status: "available", message: null }}
        connections={withClaim()}
      />
    );

  /**
   * A failed fullness read landed in the same sentence as "no supplier
   * connected". Fails if the failure is said as "declared size, not fullness".
   */
  it("says the read failed instead of that only declared sizes exist", async () => {
    getPrometheusConnection.mockResolvedValue(CONNECTED);
    prometheusQuery.mockRejectedValue(new Error("query timed out"));
    await mounted();
    expect(
      await screen.findByText(/Could not read how full the volumes are/)
    ).toBeInTheDocument();
    expect(screen.queryByText(/Declared size, not how full/i)).toBeNull();
  });
});

describe("UsageBlock range switch", () => {
  beforeEach(() => useUsageHistoryStore.getState().clear());

  /**
   * The picker was a hand-rolled button row that fell back to the live
   * window while the next range loaded. Fails if the chosen range stops
   * being exposed as pressed on the segmented control.
   */
  it("marks the chosen range as pressed", async () => {
    getPrometheusConnection.mockResolvedValue(CONNECTED);
    await wrap(
      <UsageBlock
        kind="Pod"
        uid="uid-range"
        cpu={48}
        memory={96}
        cpuLimit={200}
        memoryLimit={128}
        sampledAt={1_700_000_000_000}
        status={{ status: "available", message: null }}
        history={{ kind: "pod", namespace: "ns", pod: "p" }}
      />
    );
    const hour = await screen.findByRole("button", { name: "1h" });
    await waitFor(() => expect(hour).toBeEnabled());
    await userEvent.click(hour);
    expect(hour).toHaveAttribute("aria-pressed", "true");
  });
});
