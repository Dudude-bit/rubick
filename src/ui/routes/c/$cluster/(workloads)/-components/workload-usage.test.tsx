import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

vi.mock("@/lib/commands", () => ({
  commands: {
    getPodsMetrics: vi.fn(),
    forgetDiscovery: () => Promise.resolve(),
  },
}));

vi.mock("@/integrations", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/integrations")>()),
  useCapabilityState: vi.fn(() => ({ state: "absent" })),
}));

import { commands } from "@/lib/commands";
import { useCapabilityState } from "@/integrations";
import { useUsageHistoryStore } from "@/stores/usageHistoryStore";
import { WorkloadUsage } from "./workload-usage";
import type { PodInfo } from "@/generated/types";

// Keep the lazy chart import outside the first render's waitFor deadline.
beforeAll(async () => {
  await import("../../-usage/usage-band");
});

function pod(name: string, phase: string): PodInfo {
  return {
    name,
    namespace: "k8s-gui-test",
    uid: `uid-${name}`,
    status: {
      phase,
      display: phase,
      exitUnreported: false,
      ready: phase === "Running",
      conditions: [],
      message: null,
      reason: null,
    },
    nodeName: "k3d-agent-0",
    podIp: "10.42.0.9",
    hostIp: "172.18.0.3",
    containers: [],
    initContainers: [],
    labels: {},
    annotations: {},
    createdAt: null,
    restartCount: 0,
    lastRestartAt: null,
    cpuRequests: null,
    cpuLimits: null,
    memoryRequests: null,
    memoryLimits: null,
    ownerReferences: [],
    volumes: [],
    serviceAccountName: null,
    start: { state: "settled" },
    workload: null,
  };
}

function view(
  props: Partial<Parameters<typeof WorkloadUsage>[0]> = {},
  client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
) {
  return render(
    <QueryClientProvider client={client}>
      <WorkloadUsage
        kind="CronJob"
        uid="workload-uid"
        namespace="k8s-gui-test"
        template={{
          replica: {
            cpuRequests: null,
            cpuLimits: 100,
            memoryRequests: null,
            memoryLimits: 64 * 1024 * 1024,
            known: true,
          },
        }}
        pods={[]}
        idle="This CronJob is suspended, so no run will start."
        {...props}
      />
    </QueryClientProvider>
  );
}

describe("WorkloadUsage with nothing running", () => {
  beforeEach(() => {
    useUsageHistoryStore.getState().clear();
    vi.mocked(commands.getPodsMetrics).mockReset();
  });

  it("says a suspended CronJob is idle instead of charting it at zero", () => {
    const { container: dom } = view();
    expect(screen.getByText(/This CronJob is suspended/i)).toBeInTheDocument();
    expect(dom.querySelector("svg")).toBeNull();
  });

  it("counts a Job's exited pods as gone rather than as readings", () => {
    const { container: dom } = view({
      kind: "Job",
      pods: [pod("job-demo-abc", "Succeeded"), pod("job-demo-def", "Failed")],
      idle: "This Job has finished.",
    });
    expect(screen.getByText(/This Job has finished/i)).toBeInTheDocument();
    expect(dom.querySelector("svg")).toBeNull();
  });

  /**
   * root-db's pods were never created, and its Usage said "metrics-server
   * keeps nothing about a pod that has exited". Fails if a workload with no
   * pod at all is told about exited ones, or one whose pods exited is not.
   */
  it("speaks of exited pods only where a pod exited", () => {
    const { unmount } = view({ kind: "StatefulSet", idle: "None running." });
    expect(screen.queryByText(/a pod that has exited/)).toBeNull();
    expect(
      screen.getByText(/no line rather than a line at zero/)
    ).toBeInTheDocument();
    unmount();
    view({ kind: "Job", pods: [pod("job-demo-abc", "Succeeded")] });
    expect(screen.getByText(/a pod that has exited/)).toBeInTheDocument();
  });

  it("asks metrics-server nothing about a workload with no live pod", () => {
    view({ pods: [pod("cron-demo-1-x", "Succeeded")] });
    expect(commands.getPodsMetrics).not.toHaveBeenCalled();
  });
});

describe("WorkloadUsage whose pods all run no container", () => {
  beforeEach(() => {
    useUsageHistoryStore.getState().clear();
    vi.mocked(commands.getPodsMetrics).mockReset();
    vi.mocked(commands.getPodsMetrics).mockResolvedValue({
      status: "ok",
      data: { items: [], sampledAt: null },
    } as never);
  });

  /**
   * A Deployment whose only pod crash-loops counted that pod as running, summed
   * nothing and said "not reporting", where the pod's own page says nothing
   * runs. Fails if the page says "not reporting" for it, or loses the words the
   * Pod page and the list use.
   */
  it("says nothing is running, in the words the pod uses, and not that it is not reporting", () => {
    const looping = {
      ...pod("api-1", "Running"),
      containers: [
        {
          state: { type: "waiting", reason: "CrashLoopBackOff", message: null },
        },
      ],
    } as unknown as PodInfo;
    view({
      kind: "Deployment",
      pods: [looping],
      idle: "None of this Deployment's pods is running.",
    });
    expect(screen.getByTestId("section-count")).toHaveTextContent(
      "nothing running"
    );
    expect(screen.queryByText(/not reporting/i)).toBeNull();
    expect(screen.getByText(/has a container running now/)).toBeVisible();
    expect(screen.queryByText(/None of this Deployment/)).toBeNull();
  });
});

describe("WorkloadUsage whose pods were not read", () => {
  beforeEach(() => {
    useUsageHistoryStore.getState().clear();
    vi.mocked(commands.getPodsMetrics).mockReset();
  });

  /**
   * Marco's ledger: its pods were refused and the Usage block said "nothing
   * running. None of this Deployment's pods is running", a claim about pods
   * nobody had read. Fails if a refused read is said as none running, or
   * loses the mark that says the pods were not read.
   */
  it("says the pods were not read instead of that none runs", () => {
    view({
      kind: "Deployment",
      podsError: new Error("pods is forbidden"),
      idle: "None of this Deployment's pods is running.",
    });
    expect(screen.queryByText(/nothing running/i)).toBeNull();
    expect(screen.queryByText(/None of this Deployment/)).toBeNull();
    const count = screen.getByTestId("section-count");
    expect(count).toHaveTextContent("pods not read");
    // A refusal wears the lock every could-not-look wears.
    expect(count.querySelector("svg")).toHaveClass("lucide-lock");
    expect(
      screen.getByText(
        /summed from this Deployment's pods, and they could not be read/
      )
    ).toBeInTheDocument();
    expect(commands.getPodsMetrics).not.toHaveBeenCalled();
  });

  /** The first second of every visit said nothing was running. Fails if a read still on its way is said as none running. */
  it("says it is still reading while the pods have not answered", () => {
    view({ podsPending: true });
    expect(screen.queryByText(/nothing running/i)).toBeNull();
    expect(screen.getByTestId("section-count")).toHaveTextContent(
      "still reading"
    );
  });

  /**
   * A Deployment scaled to zero showed "still reading" for
   * about 10 s before "nothing running", with 0/0 already on screen. Fails
   * if a workload that asks for no pods waits on its pod read to say so, or
   * if one that asks for some stops waiting.
   */
  it("says nothing runs at once for a workload that asks for no pods", () => {
    const replica = {
      cpuRequests: null,
      cpuLimits: null,
      memoryRequests: null,
      memoryLimits: null,
      known: true,
    };
    const scaled = (desired: number) =>
      view({
        kind: "Deployment",
        podsPending: true,
        template: {
          replica,
          rollout: desired === 0 ? { state: "idle" } : { state: "ready" },
        },
        idle: "This Deployment is scaled to zero.",
      });
    const { unmount } = scaled(0);
    expect(screen.getByTestId("section-count")).toHaveTextContent(
      "nothing running"
    );
    expect(screen.getByText(/scaled to zero/)).toBeVisible();
    unmount();

    scaled(2);
    expect(screen.getByTestId("section-count")).toHaveTextContent(
      "still reading"
    );
  });

  /** A zero target alone cannot prove that the previous replicas are gone, or the controller has seen it. */
  it.each([
    { state: "scalingDown", current: 1, desired: 0 },
    { state: "unobserved", available: 0, desired: 0 },
  ] as const)("waits for pods when a zero target is still %j", (rollout) => {
    const template = { replicas: { desired: 0 }, rollout };
    view({ kind: "Deployment", podsPending: true, template });
    expect(screen.queryByText(/nothing running/i)).toBeNull();
    expect(screen.getByTestId("section-count")).toHaveTextContent(
      "still reading"
    );
  });

  /** An old completed pod cannot prove a controller still has no running pods after a new read failed. */
  it("does not infer idle from a failed re-read holding only an old completed pod", () => {
    view({
      kind: "Deployment",
      pods: [pod("old-api", "Succeeded")],
      podsError: new Error("pods is forbidden"),
      idle: "None of this Deployment's pods is running.",
    });
    expect(screen.queryByText(/nothing running/i)).toBeNull();
    expect(screen.getByTestId("section-count")).toHaveTextContent(
      "pods not read"
    );
  });

  /** Fails if a refused pod read is a dead end with no way to ask again. */
  it("offers to read the pods again", async () => {
    const onRetryPods = vi.fn();
    view({
      kind: "Deployment",
      podsError: new Error("pods is forbidden"),
      onRetryPods,
    });
    await userEvent.click(screen.getByRole("button", { name: /again/i }));
    await waitFor(() => expect(onRetryPods).toHaveBeenCalled());
  });

  /** Fails if the wait for the pods is drawn as a bare header that grows two rows when they arrive. */
  it("holds the shape of the rows while the pods have not answered", () => {
    view({ podsPending: true });
    expect(screen.getByRole("status")).toHaveAttribute("aria-busy", "true");
  });

  /**
   * The chart arrives with a note under it where no history supplier
   * answers, and the block grew about 38 px when it landed. Fails if the
   * wait does not hold a line for it.
   */
  it("holds the line the chart's note will take while the pods have not answered", () => {
    const { container } = view({ podsPending: true });
    expect(container.querySelector("[data-held-note]")).not.toBeNull();
  });

  /** Fails if a failed re-read hides pods the last read found. */
  it("keeps the pods a read found before the next one failed", () => {
    view({
      kind: "Job",
      template: { completionTime: "2026-11-12T10:00:00Z" },
      pods: [pod("job-demo-abc", "Succeeded")],
      podsError: new Error("timeout"),
      idle: "This Job has finished.",
    });
    expect(screen.getByText(/This Job has finished/i)).toBeInTheDocument();
  });
});

describe("WorkloadUsage whose pods run but whose metrics read failed", () => {
  beforeEach(() => {
    useUsageHistoryStore.getState().clear();
    vi.mocked(commands.getPodsMetrics).mockReset();
  });

  /**
   * Running pods and a metrics read that threw drew "not reporting" on both
   * rows. Fails if the failure is said as the pods reporting nothing.
   */
  it("says the metrics could not be read instead of not reporting", async () => {
    vi.mocked(commands.getPodsMetrics).mockRejectedValue(new Error("boom"));
    view({ pods: [pod("api-1", "Running")] });
    expect(
      await screen.findByText(/Could not read CPU and memory/)
    ).toBeInTheDocument();
    expect(screen.queryByText("not reporting")).toBeNull();
  });
});

describe("WorkloadUsage with nothing running and a supplier that kept it", () => {
  /** Two readings a minute apart, which is a line rather than a dot. */
  const window = {
    samples: [
      { t: 1_700_000_000_000, cpuMillicores: 40, memoryBytes: 30e6 },
      { t: 1_700_000_060_000, cpuMillicores: 90, memoryBytes: 52e6 },
    ],
    resolution: {
      key: "promBucketsMaxOver" as const,
      values: { step: "1m", inner: "15s" },
    },
  };

  beforeEach(() => {
    useUsageHistoryStore.getState().clear();
    vi.mocked(commands.getPodsMetrics).mockReset();
    vi.mocked(useCapabilityState).mockImplementation((key) =>
      key === "usage.history"
        ? {
            state: "ready",
            vendor: "Prometheus",
            endpoint: "prometheus.monitoring:9090",
            source: "first",
            page: null,
            use: vi.fn().mockResolvedValue(window),
          }
        : ({ state: "absent" } as never)
    );
  });

  /** Two accounts at the same displayed address can have different six-hour histories. */
  it("rereads the same workload range after the history source changes", async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: Infinity } },
    });
    const read = vi.fn().mockResolvedValue(window);
    let source = "first";
    vi.mocked(useCapabilityState).mockImplementation((key) =>
      key === "usage.history"
        ? {
            state: "ready",
            vendor: "Metrics",
            endpoint: "metrics.example",
            source,
            page: null,
            use: read,
          }
        : ({ state: "absent" } as never)
    );
    const job = {
      kind: "Job" as const,
      name: "completed",
      pods: [pod("test-run", "Succeeded")],
    };
    const first = view(job, client);
    await waitFor(() =>
      expect(screen.getByText(/from metrics.example/i)).toBeVisible()
    );
    first.unmount();
    source = "second";
    read.mockImplementation(() => new Promise(() => {}));
    view(job, client);
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    expect(screen.queryByText(/from metrics.example/i)).toBeNull();
  });

  /**
   * The case metrics-server is wrong about and Prometheus is best at. Would
   * break if a finished Job went back to being told "there is no line" while
   * a connected supplier held the hour it spent running — the one question
   * the reader came to this page with.
   */
  it("charts what a finished Job used, from the supplier that kept it", async () => {
    const { container: dom } = view({
      kind: "Job",
      name: "job-demo",
      pods: [pod("job-demo-abc", "Succeeded")],
      idle: "This Job has finished.",
    });

    await waitFor(() =>
      expect(dom.querySelector("svg:not(.animate-spin)")).not.toBeNull()
    );
    expect(screen.getByText(/from prometheus.monitoring:9090/i)).toBeVisible();
    expect(screen.getByText(/This Job has finished/i)).toBeVisible();
  });

  /**
   * Would break if the caption went on counting a window nobody is watching.
   * There is no live line here, so a label promising one — or "0s so far" —
   * is the block describing work it is not doing.
   */
  it("claims no live window when there is nothing to watch", async () => {
    const { container: dom } = view({
      kind: "Job",
      name: "job-demo",
      pods: [pod("job-demo-abc", "Succeeded")],
      idle: "This Job has finished.",
    });

    await waitFor(() =>
      expect(dom.querySelector("svg:not(.animate-spin)")).not.toBeNull()
    );
    expect(screen.queryByText(/watching from now/i)).toBeNull();
    expect(screen.queryByText(/watched since \d{1,2}:\d{2}/i)).toBeNull();
    expect(screen.queryByText(/so far/i)).toBeNull();
  });

  /**
   * Would break if the last reading before it stopped were printed the way a
   * current one is: `52 MB` beside a limit reads as what the workload is
   * taking right now, and this one has taken nothing for hours.
   */
  it("reports the peak rather than a last reading that reads as now", async () => {
    const { container: dom } = view({
      kind: "Job",
      name: "job-demo",
      pods: [pod("job-demo-abc", "Succeeded")],
      idle: "This Job has finished.",
    });

    await waitFor(() =>
      expect(dom.querySelector("svg:not(.animate-spin)")).not.toBeNull()
    );
    expect(screen.getAllByText(/^peak$/)).toHaveLength(2);
  });

  /**
   * Caught on screen on a CronJob that has never fired. Would break if the
   * page promised a past that was never recorded: a supplier answering with
   * an empty window is not the same as one that kept the run, and "this is
   * what Prometheus kept" printed over two empty rows sends the reader to
   * debug a Prometheus that is working perfectly.
   */
  it("does not promise a past the supplier answered nothing for", async () => {
    vi.mocked(useCapabilityState).mockImplementation((key) =>
      key === "usage.history"
        ? {
            state: "ready",
            vendor: "Prometheus",
            endpoint: "prometheus.monitoring:9090",
            source: "first",
            page: null,
            use: vi.fn().mockResolvedValue({
              samples: [],
              resolution: {
                key: "promBucketsMaxOver",
                values: { step: "3m", inner: "30s" },
              },
            }),
          }
        : ({ state: "absent" } as never)
    );

    view({
      kind: "CronJob",
      name: "meshed-cron-demo",
      pods: [],
      idle: "This CronJob is suspended, so no run will start.",
    });

    expect(
      await screen.findByText(/has nothing for it in this window either/i)
    ).toBeVisible();
    expect(screen.queryByText(/this is what Prometheus kept/i)).toBeNull();
    // The ceiling sentence belongs to a series that can be read against it.
    expect(screen.queryByText(/No limits declared/i)).toBeNull();
  });

  /**
   * A template whose quantities would not parse arrives with `known: false`
   * and no sums, and the block said "No limits declared" about limits it
   * could not read. Fails if the known bit is dropped on the way in.
   */
  it("says limits it could not read are not known rather than not declared", async () => {
    const replica = {
      cpuRequests: null,
      cpuLimits: null,
      memoryRequests: null,
      memoryLimits: null,
    };
    const job = {
      kind: "Job",
      name: "job-demo",
      pods: [pod("job-demo-abc", "Succeeded")],
      idle: "This Job has finished.",
    };
    const { unmount } = view({
      ...job,
      template: { replica: { ...replica, known: false } },
    });
    expect(await screen.findByText(/limits could not be read/i)).toBeVisible();
    expect(screen.queryByText(/No limits declared/i)).toBeNull();
    unmount();

    view({ ...job, template: { replica: { ...replica, known: true } } });
    expect(await screen.findByText(/No limits declared/i)).toBeVisible();
  });

  /**
   * The other half of the deal, and the one a regression would be silent
   * about. Without a supplier this page owes exactly what it owed before:
   * the sentence, and no chart of a workload nothing measured.
   */
  it("is unchanged where no supplier is connected", () => {
    vi.mocked(useCapabilityState).mockReturnValue({ state: "absent" } as never);
    const { container: dom } = view({
      kind: "Job",
      name: "job-demo",
      pods: [pod("job-demo-abc", "Succeeded")],
      idle: "This Job has finished.",
    });

    expect(dom.querySelector("svg")).toBeNull();
    expect(screen.getByText(/metrics-server keeps nothing/i)).toBeVisible();
  });
});

describe("WorkloadUsage with a pod running", () => {
  beforeEach(() => {
    useUsageHistoryStore.getState().clear();
    vi.mocked(commands.getPodsMetrics).mockResolvedValue({
      data: [
        {
          name: "stateful-demo-0",
          namespace: "k8s-gui-test",
          cpuMillicores: 12,
          memoryBytes: 20 * 1024 * 1024,
        },
      ],
      status: { status: "available", message: null },
      unread: [],
    });
  });

  it("charts the pods it summed, and says how many they were", async () => {
    const { container: dom } = view({
      kind: "StatefulSet",
      pods: [pod("stateful-demo-0", "Running")],
      idle: "This StatefulSet is scaled to zero.",
    });
    await waitFor(() =>
      expect(dom.querySelector("svg:not(.animate-spin)")).not.toBeNull()
    );
    expect(screen.getByText(/summed over 1 pod/i)).toBeInTheDocument();
    expect(screen.queryByText(/scaled to zero/i)).not.toBeInTheDocument();
  });
});
