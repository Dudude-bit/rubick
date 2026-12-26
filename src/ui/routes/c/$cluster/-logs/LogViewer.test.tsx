import { describe, it, expect, vi, beforeEach } from "vite-plus/test";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";

// ----- Mocks -----

const listeners: Record<
  string,
  ((event: { payload: unknown }) => void) | undefined
> = {};

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(
    async (event: string, handler: (e: { payload: unknown }) => void) => {
      listeners[event] = handler;
      return () => {
        delete listeners[event];
      };
    }
  ),
}));

vi.mock("@/lib/commands", () => ({
  commands: {
    // One id per container, so a test can kill one stream and leave the
    // rest attached. The single-container pod most tests use keeps the
    // original id.
    streamPodLogs: vi.fn(async (config: { container: string }) =>
      config.container === "app" ? "stream-id-1" : `stream-${config.container}`
    ),
    stopLogStream: vi.fn(async () => undefined),
    logStreamSubscribed: vi.fn(async () => undefined),
    getPodLogs: vi.fn(async () => []),
    savePodLog: vi.fn(async () => "/Users/me/Downloads/saved.log"),
    // The viewer asks the registry for `logs.history`, which reads what is
    // detected and what is configured. A cluster with neither is the
    // majority case and the one every test here but the history ones runs
    // on: the pane must be exactly what it was before the seam existed.
    detectInClusterExtensions: vi.fn(async () => []),
    getPrometheusConnection: vi.fn(async () => null),
    getLokiConnection: vi.fn(async () => null),
  },
}));

import type { ReactElement } from "react";

import { commands } from "@/lib/commands";
import type {
  ContainerInfo,
  StreamLogConfig,
  TerminationInfo,
} from "@/generated/types";
import type { StreamFailureKind } from "@/lib/stream-failure";
import { SurfaceVisibility } from "@/lib/surface-visibility";
import { useClusterStore } from "@/stores/clusterStore";
import { useDisplaySettingsStore } from "@/stores/displaySettingsStore";
import { renderWithProviders, renderWithRouter } from "@/test/render";
import { LogViewer } from "./LogViewer";

/**
 * The pane inside what the app mounts at its root. The router is for the one
 * link an absent integration offers.
 */
const mount = (ui: ReactElement) =>
  renderWithRouter(ui, { at: "/c/test", route: "/c/$cluster" });

function container(
  name: string,
  overrides: Partial<ContainerInfo> = {}
): ContainerInfo {
  return {
    name,
    image: "busybox:1.36",
    ready: true,
    started: true,
    phase: "app",
    state: { type: "running" },
    lastTerminated: null,
    restartCount: 0,
    ports: [],
    env: [],
    resources: { requests: {}, limits: {} },
    envFrom: [],
    ...overrides,
  };
}

const props = {
  podName: "log-demo-7f9",
  namespace: "default",
  containers: [container("app")],
};

function fireFailure(
  kind: StreamFailureKind,
  message: string,
  streamId = "stream-id-1"
) {
  listeners["stream-failed"]!({
    payload: { stream_id: streamId, kind, message },
  });
}

async function renderStreaming() {
  // The status bar reaches for a Tooltip the moment there is a line to
  // describe the format of, which the app supplies at the root.
  await mount(<LogViewer {...props} />);
  await waitFor(() => {
    expect(listeners["stream-failed"]).toBeDefined();
  });
}

describe("LogViewer when a live stream dies", () => {
  beforeEach(() => {
    for (const k of Object.keys(listeners)) delete listeners[k];
    vi.clearAllMocks();
  });

  /** Pod status and old exits cannot explain a denied read of pods/log. */
  it.each(["running", "waiting"])(
    "keeps an access refusal visible on a %s container",
    async (state) => {
      const info =
        state === "waiting"
          ? container("app", {
              started: false,
              ready: false,
              state: {
                type: "waiting",
                reason: "ContainerCreating",
                message: null,
              },
            })
          : container("app", {
              restartCount: 3,
              lastTerminated: {
                exitCode: 1,
                signal: null,
                startedAt: null,
                finishedAt: null,
                reason: "Error",
                message: null,
              },
            });
      await mount(<LogViewer {...props} containers={[info]} />);
      await screen.findByRole("button", { name: "Live" });
      fireFailure("refused", "RBAC denied pods/log");
      const failure = await screen.findByTestId("log-stream-failure");
      expect(failure).toHaveTextContent("The cluster refused the log");
      expect(failure).toHaveTextContent("RBAC denied pods/log");
      expect(failure).not.toHaveTextContent(
        /Nothing left to reconnect|has not started|It exited/
      );
      expect(screen.queryByTestId("log-stream-termination")).toBeNull();
      expect(screen.queryByRole("button", { name: "Reconnect" })).toBeNull();
    }
  );

  /** A denied sidecar must appear in the totals, including when both lanes are denied. */
  it("counts refused sources and never claims every stream ended", async () => {
    await mount(
      <LogViewer
        {...props}
        containers={[container("app"), container("worker")]}
      />
    );
    await screen.findByRole("button", { name: "Live" });
    fireFailure("refused", "worker denied", "stream-worker");
    await screen.findByRole("button", { name: "Live, 1 of 2" });
    expect(screen.getByText("Streaming 1 of 2")).toBeInTheDocument();
    fireFailure("refused", "app denied");
    const stopped = await screen.findByRole("button", { name: "Stopped" });
    expect(stopped.title).toMatch(/access/i);
    expect(screen.getByRole("button", { name: "Follow" }).title).toMatch(
      /access/i
    );
    await userEvent.click(stopped);
    expect(screen.queryByRole("button", { name: "Paused" })).toBeNull();
    expect(commands.streamPodLogs).toHaveBeenCalledTimes(2);
  });

  /** Reconnect directly from the status button, without first inventing a pause. */
  it("takes one click to restart a stopped stream", async () => {
    await renderStreaming();
    fireFailure("broken", "dropped");
    await userEvent.click(
      await screen.findByRole("button", { name: "Stopped" })
    );
    await screen.findByRole("button", { name: "Live" });
    expect(commands.streamPodLogs).toHaveBeenCalledTimes(2);
  });

  it("shows the failure instead of the empty state", async () => {
    await renderStreaming();

    // Before the failure, the pane is in its "attached, nothing yet"
    // state — the state that used to cover a broken stream too.
    expect(screen.getByText(/No output yet/)).toBeInTheDocument();

    fireFailure(
      "broken",
      "The log stream from default/log-demo-7f9 broke: connection reset."
    );

    await waitFor(() => {
      expect(screen.getByTestId("log-stream-failure")).toBeInTheDocument();
    });
    expect(screen.queryByText(/No output yet/)).not.toBeInTheDocument();
  });

  /**
   * Marco's Logs after Follow again read "Follow ✓" beside "Stopped" under a
   * "not followed" banner. Fails if the chip says following while no line
   * can arrive, or stays off once the stream is live again.
   */
  it("unticks Follow while the stream is stopped, and ticks it again when lines can arrive", async () => {
    await renderStreaming();
    const follow = () => screen.getByRole("button", { name: "Follow" });
    await waitFor(() =>
      expect(follow()).toHaveAttribute("aria-pressed", "true")
    );

    fireFailure(
      "follow-stopped",
      "failed to create fsnotify watcher: too many open files"
    );
    await screen.findByRole("button", { name: /Stopped/ });
    expect(follow()).toHaveAttribute("aria-pressed", "false");

    await userEvent.click(screen.getByRole("button", { name: /Follow again/ }));
    await waitFor(() =>
      expect(follow()).toHaveAttribute("aria-pressed", "true")
    );
  });

  describe("a click on Follow while nothing is followed", () => {
    const follow = () => screen.getByRole("button", { name: "Follow" });
    const followsAgain = async () => {
      expect(follow()).toHaveAttribute("aria-pressed", "false");
      expect(follow().title).toMatch(/Click to read again/);
      const opened = vi.mocked(commands.streamPodLogs).mock.calls.length;
      await userEvent.click(follow());
      await screen.findByRole("button", { name: /^Live$/ });
      await waitFor(() =>
        expect(follow()).toHaveAttribute("aria-pressed", "true")
      );
      expect(
        vi.mocked(commands.streamPodLogs).mock.calls.length
      ).toBeGreaterThan(opened);
    };

    /** Marco after the node stopped following: the chip did nothing and said nothing. Fails if it does not follow again as the banner's button does. */
    it("follows again after the node stopped following", async () => {
      await renderStreaming();
      fireFailure(
        "follow-stopped",
        "failed to create fsnotify watcher: too many open files"
      );
      await screen.findByRole("button", { name: /Stopped/ });
      await followsAgain();
    });

    /** Fails if a reader's own pause is left in place by a click on Follow. */
    it("resumes a stream the reader paused", async () => {
      await renderStreaming();
      await userEvent.click(
        await screen.findByRole("button", { name: /^Live$/ })
      );
      await screen.findByRole("button", { name: /Paused/ });
      await followsAgain();
    });

    /** Fails if a lost connection is not reconnected by the chip as by Reconnect. */
    it("reconnects a stream that broke", async () => {
      await renderStreaming();
      fireFailure("broken", "connection reset by peer");
      await screen.findByRole("button", { name: /Stopped/ });
      await followsAgain();
    });

    /** Fails if the chip offers to follow an earlier run, which is read whole, or re-reads it on a click. */
    it("says an earlier run is read whole and not followed", async () => {
      await mount(
        <LogViewer
          {...props}
          containers={[
            container("app", {
              restartCount: 3,
              lastTerminated: {
                exitCode: 1,
                signal: null,
                reason: "Error",
                message: null,
                startedAt: null,
                finishedAt: "2026-10-12T00:00:00Z",
              },
            }),
          ]}
        />
      );
      await waitFor(() => expect(listeners["stream-failed"]).toBeDefined());
      await userEvent.click(
        await screen.findByRole("button", { name: /Previous run/ })
      );
      await waitFor(() =>
        expect(follow().title).toMatch(/Turn Previous run off/)
      );
      const opened = vi.mocked(commands.streamPodLogs).mock.calls.length;
      await userEvent.click(follow());
      expect(vi.mocked(commands.streamPodLogs).mock.calls.length).toBe(opened);
    });

    /** Fails if the chip offers to follow a stream nothing can bring back, or opens one anyway. */
    it("says why it cannot follow a container that has ended", async () => {
      await renderStreaming();
      fireFailure(
        "gone",
        "default/log-demo-7f9 stopped streaming: container app is no longer running."
      );
      await screen.findByRole("button", { name: /Stopped/ });
      expect(follow().title).toMatch(/Nothing here can be followed again/);
      const opened = vi.mocked(commands.streamPodLogs).mock.calls.length;
      await userEvent.click(follow());
      expect(vi.mocked(commands.streamPodLogs).mock.calls.length).toBe(opened);
      expect(
        screen.getByRole("button", { name: /Stopped/ })
      ).toBeInTheDocument();
    });
  });

  /**
   * Dana's log-demo said "Live" in the toolbar and "Streaming" in the
   * footer while the node had stopped following three of its five
   * containers. Fails if either word claims every stream while one is not
   * followed, or keeps the partial count once all are followed again.
   */
  it("says how many streams are live while the node follows only some", async () => {
    await mount(
      <LogViewer
        {...props}
        containers={[container("app"), container("worker"), container("proxy")]}
      />
    );
    await waitFor(() => expect(listeners["stream-failed"]).toBeDefined());
    await screen.findByRole("button", { name: /^Live$/ });

    fireFailure(
      "follow-stopped",
      "failed to create fsnotify watcher: too many open files",
      "stream-worker"
    );
    expect(
      await screen.findByRole("button", { name: /Live, 2 of 3/ })
    ).toBeInTheDocument();
    expect(screen.getByText("Streaming 2 of 3")).toBeInTheDocument();
    expect(screen.queryByText("Streaming")).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: /Follow again/ }));
    expect(
      await screen.findByRole("button", { name: /^Live$/ })
    ).toBeInTheDocument();
  });

  it("offers a reconnect for a connection that broke", async () => {
    await renderStreaming();

    fireFailure("broken", "connection reset by peer");

    await waitFor(() => {
      expect(screen.getByTestId("log-stream-failure")).toBeInTheDocument();
    });
    expect(
      screen.getByText(/Lost the log stream from log-demo-7f9\/app/)
    ).toBeInTheDocument();
    expect(screen.getByText("connection reset by peer")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Reconnect/ })
    ).toBeInTheDocument();
  });

  it("says a deleted pod is gone and offers no pointless retry", async () => {
    await renderStreaming();

    fireFailure(
      "gone",
      "default/log-demo-7f9 stopped streaming: container app is no longer running."
    );

    await waitFor(() => {
      expect(screen.getByTestId("log-stream-failure")).toBeInTheDocument();
    });
    expect(
      screen.getByText(/Stream ended: log-demo-7f9\/app is gone/)
    ).toBeInTheDocument();
    expect(
      screen.getByText(/container app is no longer running/)
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Reconnect/ }),
      "a deleted pod cannot be reconnected to"
    ).not.toBeInTheDocument();
  });

  it("says how the container died, not only that it is gone", async () => {
    const termination: TerminationInfo = {
      exitCode: 1,
      signal: null,
      reason: "Error",
      message: null,
      startedAt: null,
      finishedAt: new Date(Date.now() - 4 * 60 * 1000).toISOString(),
    };
    await mount(
      <LogViewer
        {...props}
        containers={[
          container("app", {
            ready: false,
            state: {
              type: "waiting",
              reason: "CrashLoopBackOff",
              message: null,
            },
            lastTerminated: termination,
            restartCount: 653,
          }),
        ]}
      />
    );
    await waitFor(() => {
      expect(listeners["stream-failed"]).toBeDefined();
    });

    fireFailure("gone", "container app is no longer running.");

    await waitFor(() => {
      expect(screen.getByTestId("log-stream-termination")).toBeInTheDocument();
    });
    // The exit code, the reason, when, and how often — all of it was in
    // the pod status while the pane said only "no longer running".
    expect(screen.getByTestId("log-stream-termination")).toHaveTextContent(
      "It exited Error · exit 1, 4m ago · 653 restarts so far."
    );
  });

  // "There is no earlier run" and "we could not fetch it" arrive on the
  // same channel and the apiserver phrases the first as a 400 ending in
  // "not found". Read as a failure it would offer Reconnect for a
  // question that has no answer however many times it is asked.
  it("reads a missing previous run as an absence, not as a broken stream", async () => {
    await renderStreaming();

    fireFailure(
      "no-previous-run",
      "There is no previous run of app to show: it has not restarted."
    );

    const notice = await screen.findByTestId("log-stream-failure");
    expect(notice).toHaveTextContent("No previous run of app");
    expect(notice).not.toHaveTextContent("Lost the log stream");
    expect(
      within(notice).queryByRole("button", { name: /reconnect/i })
    ).not.toBeInTheDocument();
    expect(screen.getByTestId("log-legend")).toHaveTextContent(
      "no earlier run"
    );
  });

  /**
   * The node dropped the log: a read that failed, not output and not an
   * absence. Reconnecting reaches the same node, which still does not have
   * it, so no retry is offered — and nothing may claim the container
   * restarted, which is a fact this read never looked at.
   */
  it("says the node no longer has a log, and offers no reconnect for it", async () => {
    await renderStreaming();

    fireFailure(
      "log-not-kept",
      "The node running default/log-demo-7f9 no longer has that log of app — unable to retrieve container logs for containerd://3bb6fd00."
    );

    const notice = await screen.findByTestId("log-stream-failure");
    expect(notice).toHaveTextContent("The node no longer has that log of app");
    expect(notice).toHaveTextContent("the runtime dropped it");
    expect(notice).not.toHaveTextContent("restarted");
    expect(
      within(notice).queryByRole("button", { name: /reconnect/i })
    ).not.toBeInTheDocument();
    expect(screen.getByTestId("log-legend")).toHaveTextContent("log not kept");
  });

  /**
   * Sam's log-demo: five containers running and writing, and the node gave
   * up following two of them. The pane said "ended", "no longer running"
   * and "Nothing left to reconnect to", and sent the reader to a Loki for
   * lines kubectl was still printing. Fails if a stopped follow is drawn as
   * an end, or offers no way to follow again.
   */
  it("says the node stopped following a running container, and offers to follow it again", async () => {
    const names = [
      "json-logger",
      "logfmt-logger",
      "klog-logger",
      "logback-logger",
      "web",
    ];
    await mount(
      <LogViewer
        {...props}
        podName="log-demo-84c4d9749c-c7s72"
        containers={names.map((name) => container(name))}
      />
    );
    await waitFor(() => expect(listeners["stream-failed"]).toBeDefined());
    await waitFor(() =>
      expect(commands.logStreamSubscribed).toHaveBeenCalledTimes(5)
    );
    const opened = vi.mocked(commands.streamPodLogs).mock.calls.length;

    fireFailure(
      "follow-stopped",
      "failed to create fsnotify watcher: too many open files",
      "stream-web"
    );

    const notice = await screen.findByTestId("log-stream-failure");
    expect(notice).toHaveTextContent(
      "The node stopped following log-demo-84c4d9749c-c7s72/web."
    );
    expect(notice).toHaveTextContent("web is still running");
    expect(notice).toHaveTextContent(
      "The node said: failed to create fsnotify watcher: too many open files"
    );
    expect(notice).not.toHaveTextContent("Nothing left to reconnect to");
    expect(notice).not.toHaveTextContent("is gone");
    expect(screen.getByTestId("log-legend")).toHaveTextContent(
      "web0· not followed"
    );
    expect(screen.getByTestId("log-legend")).not.toHaveTextContent("ended");
    expect(
      screen.queryByText(/Reading past a pod's own lifetime/)
    ).not.toBeInTheDocument();

    await userEvent.click(
      within(notice).getByRole("button", { name: /Follow again/ })
    );
    await waitFor(() =>
      expect(
        vi
          .mocked(commands.streamPodLogs)
          .mock.calls.slice(opened)
          .map(([config]) => (config as StreamLogConfig).container)
      ).toContain("web")
    );
  });

  /**
   * Sam's shop/recommendations on its own pod page: the chip said
   * "restarting" while the notice above it said the container is gone, with
   * nothing left to reconnect to and a Loki needed. Fails if the notice says
   * anything the chip does not, or offers no way onto the new run once it runs.
   */
  it("says a crash-looping container is restarting, as its chip does, and offers its new run once it runs", async () => {
    const lastRun: TerminationInfo = {
      exitCode: 137,
      signal: null,
      reason: "OOMKilled",
      message: null,
      startedAt: null,
      finishedAt: new Date(Date.now() - 60 * 1000).toISOString(),
    };
    const pod = (state: ContainerInfo["state"], restartCount: number) => (
      <LogViewer
        {...props}
        podName="recommendations-5c68fb6c5c-q5gs9"
        containers={[
          container("app", {
            ready: false,
            state,
            lastTerminated: lastRun,
            restartCount,
          }),
        ]}
      />
    );
    const { rerender } = await mount(
      pod({ type: "waiting", reason: "CrashLoopBackOff", message: null }, 7)
    );
    await waitFor(() => expect(listeners["stream-failed"]).toBeDefined());

    fireFailure(
      "gone",
      "shop/recommendations-5c68fb6c5c-q5gs9 stopped streaming: container app is no longer running."
    );

    const notice = await screen.findByTestId("log-stream-failure");
    expect(notice).toHaveTextContent(
      "Stream ended: recommendations-5c68fb6c5c-q5gs9/app is restarting, and its new run is not followed."
    );
    expect(notice).toHaveTextContent(
      "The kubelet is holding it at CrashLoopBackOff."
    );
    expect(notice).not.toHaveTextContent("is gone");
    expect(notice).not.toHaveTextContent("Nothing left to reconnect to");
    expect(notice).not.toHaveTextContent("no longer running");
    expect(screen.getByTestId("log-legend")).toHaveTextContent("· restarting");
    expect(
      screen.queryByText(/Reading past a pod's own lifetime/)
    ).not.toBeInTheDocument();
    expect(
      within(notice).queryByRole("button", { name: "Follow the new run" })
    ).not.toBeInTheDocument();

    const opened = vi.mocked(commands.streamPodLogs).mock.calls.length;
    await rerender(pod({ type: "running" }, 8));
    await userEvent.click(
      within(notice).getByRole("button", { name: "Follow the new run" })
    );
    await waitFor(() =>
      expect(vi.mocked(commands.streamPodLogs).mock.calls.length).toBe(
        opened + 1
      )
    );
  });

  it("marks the dead container in the legend, not just above the list", async () => {
    await renderStreaming();

    // A container that stopped and a container that is merely quiet both end
    // at a number; the legend is where the reader looks to tell them apart.
    expect(screen.getByTestId("log-legend")).toHaveTextContent("app");
    expect(screen.getByTestId("log-legend")).not.toHaveTextContent("ended");

    fireFailure("gone", "container app is no longer running.");

    await waitFor(() => {
      expect(screen.getByTestId("log-legend")).toHaveTextContent("ended");
    });
  });

  it("keeps the density strip out of the way until there is a shape", async () => {
    await renderStreaming();

    // Not an empty 34px box that reads as a rendering fault.
    expect(screen.getByText(/Nothing to map yet/)).toBeInTheDocument();
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  });

  it("names every toolbar control", async () => {
    await renderStreaming();

    // The five unlabelled icon buttons this replaced were a quiz, not a
    // toolbar. Nothing here may be reachable by icon alone.
    for (const control of screen.getAllByRole("button")) {
      const name =
        control.textContent?.trim() ||
        control.getAttribute("aria-label") ||
        control.getAttribute("title");
      expect(name, `an unnamed control: ${control.outerHTML}`).toBeTruthy();
    }
  });
});

/** One batch, as the backend emits it. Released after the reorder window. */
function fireBatch(
  lines: Array<{
    at: number;
    level: string | null;
    message: string;
    segments?: unknown;
  }>
) {
  act(() => {
    listeners["log-batch"]!({
      payload: {
        stream_id: "stream-id-1",
        lines: lines.map(({ at, level, message, segments }) => ({
          message,
          timestamp: new Date(at).toISOString(),
          level,
          format: "plain",
          fields: null,
          raw: message,
          segments,
        })),
      },
    });
  });
}

const START = Date.parse("2026-08-06T12:00:00.000Z");

describe("LogViewer after Clear", () => {
  beforeEach(() => {
    for (const k of Object.keys(listeners)) delete listeners[k];
    vi.clearAllMocks();
  });

  /**
   * Fails if the emptied pane goes back to "nothing has been written since
   * these containers started" over lines that were on screen a moment ago.
   */
  it("says the buffer was cleared, not that the containers never wrote", async () => {
    const user = userEvent.setup();
    await renderStreaming();
    fireBatch([{ at: START, level: null, message: "listening on :8080" }]);
    await waitFor(() => expect(screen.queryByText(/No output yet/)).toBeNull());

    await user.click(screen.getByRole("button", { name: "More log actions" }));
    await user.click(
      screen.getByRole("menuitem", { name: "Clear what is buffered" })
    );

    expect(
      await screen.findByText("The buffer was cleared.")
    ).toBeInTheDocument();
    expect(screen.queryByText(/since these containers started/)).toBeNull();
  });
});

describe("a pod's own pane when the pod is made again under its name", () => {
  beforeEach(() => {
    for (const k of Object.keys(listeners)) delete listeners[k];
    vi.clearAllMocks();
  });

  const waiting = container("app", {
    state: { type: "waiting", reason: "ContainerCreating", message: null },
    started: false,
    ready: false,
  });

  /**
   * A StatefulSet restart, or the page's own Restart: the page stays and is
   * handed the new pod. The pane was keyed by the name alone, so it stayed on
   * "is gone, nothing left to reconnect to" beside a Running header. Fails if
   * the pane does not ask for the new pod's log.
   */
  it("reads the new pod's log and takes back that the pod is gone", async () => {
    const { rerender } = await mount(<LogViewer {...props} podUid="first" />);
    await waitFor(() => expect(listeners["stream-failed"]).toBeDefined());
    act(() => fireFailure("gone", "default/log-demo-7f9 stopped streaming."));
    await screen.findByText(/Stream ended: log-demo-7f9\/app is gone/);
    expect(commands.streamPodLogs).toHaveBeenCalledTimes(1);

    await rerender(<LogViewer {...props} podUid="second" />);

    await waitFor(() =>
      expect(commands.streamPodLogs).toHaveBeenCalledTimes(2)
    );
    expect(screen.queryByTestId("log-stream-failure")).toBeNull();
  });

  /**
   * The new pod is usually still creating its container when the page first
   * sees it. Fails if the pane then waits for a click that the workload
   * pane never needed.
   */
  it("asks again by itself once the new pod's container has started", async () => {
    const { rerender } = await mount(
      <LogViewer {...props} podUid="second" containers={[waiting]} />
    );
    await waitFor(() => expect(listeners["stream-failed"]).toBeDefined());
    act(() =>
      fireFailure(
        "broken",
        'container "app" is waiting to start: ContainerCreating'
      )
    );
    await screen.findByTestId("log-stream-failure");

    await rerender(<LogViewer {...props} podUid="second" />);

    await waitFor(() =>
      expect(commands.streamPodLogs).toHaveBeenCalledTimes(2)
    );
    expect(screen.queryByTestId("log-stream-failure")).toBeNull();
  });
});

describe("a pod no node has taken yet", () => {
  beforeEach(() => {
    for (const k of Object.keys(listeners)) delete listeners[k];
    vi.clearAllMocks();
  });

  const unplaced = (name: string) =>
    container(name, {
      state: { type: "unknown" },
      started: false,
      ready: false,
    });

  const closed = (name: string) =>
    `The log stream from default/log-demo-7f9 closed, and the state of ${name} could not be read: the pod's status says nothing of ${name}.`;

  async function renderUnplaced() {
    const view = await mount(
      <LogViewer
        {...props}
        containers={[unplaced("web"), unplaced("worker")]}
      />
    );
    await waitFor(() => expect(listeners["stream-failed"]).toBeDefined());
    act(() => {
      fireFailure("broken", closed("web"), "stream-web");
      fireFailure("broken", closed("worker"), "stream-worker");
    });
    await screen.findByTestId("log-not-started");
    return view;
  }

  it("says once that its containers have not started, and never that their streams were lost", async () => {
    await renderUnplaced();

    expect(screen.getByTestId("log-not-started")).toHaveTextContent(
      "Not started yet: web, worker."
    );
    expect(screen.queryByTestId("log-stream-failure")).toBeNull();
    expect(screen.queryByText(/Lost the log stream/)).toBeNull();
    expect(screen.getByTestId("log-legend")).toHaveTextContent("not started");
    expect(screen.getByTestId("log-legend")).not.toHaveTextContent("lost");
  });

  it("reads every container by itself once the pod's status says it runs", async () => {
    const { rerender } = await renderUnplaced();
    expect(commands.streamPodLogs).toHaveBeenCalledTimes(2);

    await rerender(
      <LogViewer
        {...props}
        containers={[container("web"), container("worker")]}
      />
    );

    await waitFor(() =>
      expect(commands.streamPodLogs).toHaveBeenCalledTimes(4)
    );
    expect(screen.queryByTestId("log-not-started")).toBeNull();
  });

  it("says a pane that could not subscribe lost its streams, with the reason and a reconnect each", async () => {
    const { listen } = await import("@tauri-apps/api/event");
    vi.mocked(listen).mockRejectedValueOnce(
      new Error("the event bridge is closed")
    );
    await mount(
      <LogViewer
        {...props}
        containers={[unplaced("web"), unplaced("worker")]}
      />
    );

    await waitFor(() =>
      expect(screen.getAllByTestId("log-stream-failure")).toHaveLength(2)
    );
    expect(screen.queryByTestId("log-not-started")).toBeNull();
    expect(screen.getAllByText(/the event bridge is closed/)).toHaveLength(2);
    expect(screen.getAllByText(/Lost the log stream/)).toHaveLength(2);
    expect(screen.getAllByRole("button", { name: "Reconnect" })).toHaveLength(
      2
    );
  });
});

describe("a text query", () => {
  beforeEach(() => {
    for (const k of Object.keys(listeners)) delete listeners[k];
    vi.clearAllMocks();
  });

  /**
   * Marco searched checkout-api's log for 503 and got "payments slow" too:
   * its raw line begins `2026-10-07T06:41:09.603166503Z`, and Compact shows
   * nothing that matched. Fails if a text term reads the kubelet's stamp.
   */
  it("finds what the container wrote, not digits of the timestamp before it", async () => {
    await renderStreaming();
    act(() => {
      listeners["log-batch"]!({
        payload: {
          stream_id: "stream-id-1",
          lines: [
            "2026-10-07T06:41:08.112000000Z GET /checkout 503 upstream=payments",
            "2026-10-07T06:41:09.603166503Z payments slow latency_ms=2300",
          ].map((raw) => ({
            message: raw.slice(raw.indexOf(" ") + 1),
            timestamp: raw.slice(0, raw.indexOf(" ")),
            level: null,
            format: "plain",
            fields: null,
            raw,
          })),
        },
      });
    });
    const shown = () =>
      Number(/(\d[\d\s]*) shown/.exec(document.body.textContent ?? "")?.[1]);
    await waitFor(() => expect(shown()).toBe(2));

    await userEvent.type(screen.getByLabelText("Filter the log"), "503{Enter}");

    await waitFor(() => expect(shown()).toBe(1));
  });

  /**
   * The same search in Raw: the line the search kept is drawn with its
   * stamp, and lit "503" inside `...603166503Z` as well as where the
   * container wrote it. Fails if the highlight reads the timestamp.
   */
  it("lights what the container wrote in Raw, not digits of the timestamp", async () => {
    // jsdom lays nothing out, and a virtualiser in a zero-high port draws no rows.
    const spies = (
      [
        ["offsetHeight", 600],
        ["offsetWidth", 900],
        ["clientHeight", 600],
      ] as const
    ).map(([name, px]) =>
      vi.spyOn(HTMLElement.prototype, name, "get").mockReturnValue(px)
    );
    try {
      await renderStreaming();
      act(() => {
        listeners["log-batch"]!({
          payload: {
            stream_id: "stream-id-1",
            lines: [
              "2026-10-07T06:41:09.603166503Z GET /checkout 503 upstream=payments",
            ].map((raw) => ({
              message: raw.slice(raw.indexOf(" ") + 1),
              timestamp: raw.slice(0, raw.indexOf(" ")),
              level: null,
              format: "plain",
              fields: null,
              raw,
            })),
          },
        });
      });
      await userEvent.click(screen.getByRole("button", { name: /^Raw/ }));
      await userEvent.type(screen.getByLabelText("Filter the log"), "503");

      await waitFor(() =>
        expect(document.querySelector("mark")).not.toBeNull()
      );
      expect(
        [...document.querySelectorAll("mark")].map((mark) => mark.textContent)
      ).toEqual(["503"]);
    } finally {
      spies.forEach((spy) => spy.mockRestore());
    }
  });
});

describe("a chip promoted to intake", () => {
  beforeEach(() => {
    for (const k of Object.keys(listeners)) delete listeners[k];
    vi.clearAllMocks();
  });

  async function withChips(...typed: string[]) {
    await renderStreaming();
    fireBatch(
      Array.from({ length: 40 }, (_, i) => ({
        at: START + i * 100,
        level: "warn",
        message: `line ${i}`,
      }))
    );
    const input = screen.getByLabelText("Filter the log");
    const user = userEvent.setup();
    for (const term of typed) {
      await user.type(input, `${term}{Enter}`);
    }
    return user;
  }

  /** What the status bar says the buffer holds. */
  const kept = () =>
    screen.getByText(/^of .* kept$/).parentElement?.textContent ?? "";

  const configs = () =>
    vi
      .mocked(commands.streamPodLogs)
      .mock.calls.map(([config]) => config as StreamLogConfig);

  it("restarts the stream with the term, and keeps every line it holds", async () => {
    const user = await withChips("level>=warn");

    await waitFor(() => expect(kept()).toMatch(/^40/));
    expect(configs()).toHaveLength(1);
    expect(configs()[0].intake).toEqual([]);

    await user.click(
      screen.getByRole("button", {
        name: /Keep only lines matching level≥warn/,
      })
    );

    await waitFor(() => expect(configs()).toHaveLength(2), { timeout: 3000 });
    const restarted = configs()[1];
    expect(restarted.intake).toEqual([
      { kind: "level", op: "≥", value: "warn" },
    ]);
    // Nothing is thrown away by promoting, so nothing is asked for again
    // either: a backfill would hand back the tail the buffer still holds.
    expect(restarted.tailLines).toBe(0);
    expect(kept(), "the buffer is not cleared by promoting").toMatch(/^40/);
  });

  it("makes three flips one restart", async () => {
    const user = await withChips("level>=warn", "boom");

    await user.click(
      screen.getByRole("button", {
        name: /Keep only lines matching level≥warn/,
      })
    );
    await user.click(
      screen.getByRole("button", { name: /Keep only lines matching boom/ })
    );
    await user.click(
      screen.getByRole("button", {
        name: /Stop discarding lines that do not match boom/,
      })
    );

    await waitFor(() => expect(configs()).toHaveLength(2), { timeout: 3000 });
    expect(configs()[1].intake).toEqual([
      { kind: "level", op: "≥", value: "warn" },
    ]);
    // And no fourth: the settle window closed once.
    await new Promise((resolve) => setTimeout(resolve, 800));
    expect(configs()).toHaveLength(2);
  });
});

describe("the density strip", () => {
  beforeEach(() => {
    for (const k of Object.keys(listeners)) delete listeners[k];
    vi.clearAllMocks();
    // The mode is a remembered preference, so one test's choice would
    // otherwise be the next one's starting state.
    useDisplaySettingsStore.setState({ densityStrip: "full" });
  });

  async function renderWithShape() {
    await renderStreaming();
    // Twenty seconds of quiet with one burst of errors in the middle of it.
    fireBatch(
      Array.from({ length: 120 }, (_, i) => ({
        at: START + i * 167,
        level: i >= 60 && i < 70 ? "error" : "info",
        message: `line ${i}`,
      }))
    );
    await waitFor(() =>
      expect(screen.getByRole("listbox")).toBeInTheDocument()
    );
    return screen.getByRole("listbox");
  }

  it("slices the buffer and says how, in words as well as bars", async () => {
    const strip = await renderWithShape();

    // 20 seconds of lines, sliced fine enough to be a map: gapless, so
    // the slice count is the span over the slice and not the batch count.
    expect(within(strip).getAllByRole("option").length).toBeGreaterThan(3);

    // Bar heights are worth nothing to a screen reader, so the same
    // findings are stated outright.
    expect(
      screen.getByText(/Density of the log over time: \d+ slices of/)
    ).toBeInTheDocument();
    expect(screen.getByText(/Errors in \d+ slice/)).toBeInTheDocument();
    expect(
      screen.getByText(/Left and right arrows move between slices/)
    ).toBeInTheDocument();
  });

  /**
   * The strip counts what the tail gained since it last looked, and a lane
   * attached again after a lag reads back lines that stand among older
   * ones. Fails if the errors it read back never reach the strip's count.
   */
  it("counts the lines a lane read back among the ones it already held", async () => {
    const batch = (stream_id: string, level: string, stamps: number[]): void =>
      act(() =>
        listeners["log-batch"]!({
          payload: {
            stream_id,
            lines: stamps.map((at) => ({
              message: `${level} at ${at}`,
              timestamp: new Date(at).toISOString(),
              level,
              format: "plain",
              fields: null,
              raw: `${level} at ${at}`,
            })),
          },
        })
      );
    await mount(
      <LogViewer
        {...props}
        containers={[container("app"), container("sidecar")]}
      />
    );
    await waitFor(() => expect(listeners["stream-failed"]).toBeDefined());
    batch("stream-sidecar", "info", [START]);
    batch(
      "stream-id-1",
      "info",
      Array.from({ length: 120 }, (_, i) => START + 1000 + i * 167)
    );
    await screen.findByRole("listbox");

    act(() => listeners["event-bridge-lagged"]!({ payload: { missed: 5 } }));
    await waitFor(() =>
      expect(commands.logStreamSubscribed).toHaveBeenCalledTimes(4)
    );
    batch(
      "stream-sidecar",
      "error",
      Array.from({ length: 10 }, (_, i) => START + 5000 + i * 100)
    );

    expect(await screen.findByText(/10 errors in \d+ slice/)).toBeVisible();
  });

  it("never leaves an error visible only as a colour", async () => {
    const strip = await renderWithShape();

    // In the header, as a count.
    expect(screen.getByText(/10 errors in \d+ slice/)).toBeInTheDocument();
    // And on the slice itself, as its accessible name.
    expect(
      within(strip)
        .getAllByRole("option")
        .filter((slice) =>
          /errors/.test(slice.getAttribute("aria-label") ?? "")
        ).length
    ).toBeGreaterThan(0);
  });

  /**
   * The strip and the list are not asking the same question: the list is
   * narrowed to the selected range, the strip keeps its full extent so
   * there is somewhere to drag back to. Both halves of that split survived
   * mutation with every logs test green — `visibleLogs = scoped` stopped
   * the range narrowing the list at all, and filtering the strip by its own
   * selection leaves four minutes of map and no way out of it.
   */
  it("narrows the list to the selected range and leaves the map whole", async () => {
    const strip = await renderWithShape();
    const slices = within(strip).getAllByRole("option").length;
    const shown = () =>
      Number(/(\d[\d\s]*) shown/.exec(document.body.textContent ?? "")?.[1]);
    const before = shown();

    // Shift with the arrows builds the same range the pointer drags out.
    strip.focus();
    fireEvent.keyDown(strip, { key: "Home" });
    fireEvent.keyDown(strip, { key: "ArrowRight", shiftKey: true });

    await waitFor(() => {
      expect(shown()).toBeLessThan(before);
    });
    expect(within(strip).getAllByRole("option")).toHaveLength(slices);
  });

  it("keeps the map when it is collapsed to a band", async () => {
    const user = userEvent.setup();
    const strip = await renderWithShape();
    const slices = within(strip).getAllByRole("option").length;

    await user.click(
      screen.getByRole("button", { name: /Collapse the density strip/ })
    );

    // Same listbox, same slices, same spoken summary: the collapse takes
    // away the chart and nothing that navigates.
    expect(screen.getByTestId("log-density-strip")).toHaveAttribute(
      "data-mode",
      "band"
    );
    const banded = screen.getByRole("listbox");
    expect(within(banded).getAllByRole("option")).toHaveLength(slices);
    expect(
      screen.getByText(/Left and right arrows move between slices/)
    ).toBeInTheDocument();
    // What it does give up: the chart's own words.
    expect(screen.queryByText(/click to jump · drag to filter/)).toBeNull();

    await user.click(
      screen.getByRole("button", { name: /Expand the density strip/ })
    );
    expect(screen.getByTestId("log-density-strip")).toHaveAttribute(
      "data-mode",
      "full"
    );
  });

  it("hides the strip only from the menu, which is also the way back", async () => {
    const user = userEvent.setup();
    await renderWithShape();

    await user.click(screen.getByRole("button", { name: "More log actions" }));
    await user.click(screen.getByRole("menuitemradio", { name: "Hidden" }));

    await waitFor(() =>
      expect(screen.queryByTestId("log-density-strip")).toBeNull()
    );
    expect(screen.queryByRole("listbox")).toBeNull();

    await user.click(screen.getByRole("button", { name: "More log actions" }));
    await user.click(screen.getByRole("menuitemradio", { name: "Full" }));

    await waitFor(() =>
      expect(screen.getByTestId("log-density-strip")).toBeInTheDocument()
    );
  });

  it("says so instead of drawing one bar over everything", async () => {
    await renderStreaming();
    fireBatch(
      Array.from({ length: 30 }, (_, i) => ({
        at: START + i,
        level: "info",
        message: `line ${i}`,
      }))
    );

    await waitFor(() =>
      expect(
        screen.getByText(/too short a stretch to slice/)
      ).toBeInTheDocument()
    );
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  });
});

/**
 * The pane used to open on a fifth of a five-container log, because the
 * Deployment page handed it `containers[0]` as a starting filter. Nothing
 * near the reader said so: the legend dimmed four chips and the count sat
 * in the far corner of the footer.
 */
describe("what the pane shows on open", () => {
  beforeEach(() => {
    for (const k of Object.keys(listeners)) delete listeners[k];
    vi.clearAllMocks();
  });

  it("hides no container", async () => {
    await mount(
      <LogViewer
        {...props}
        containers={[
          container("app"),
          container("sidecar"),
          container("proxy"),
        ]}
      />
    );
    await waitFor(() => {
      expect(screen.getByTestId("log-legend")).toBeInTheDocument();
    });
    for (const chip of within(screen.getByTestId("log-legend")).getAllByRole(
      "button"
    )) {
      expect(chip).toHaveAttribute("aria-pressed", "true");
    }
  });

  it("says so beside the log when grouping is what emptied it", async () => {
    await renderStreaming();
    fireBatch(
      Array.from({ length: 60 }, (_, i) => ({
        at: START + i * 100,
        level: "info",
        message: "the same thing, again",
      }))
    );

    await waitFor(() => {
      expect(screen.getByTestId("log-grouped-notice")).toBeInTheDocument();
    });
    expect(screen.getByTestId("log-grouped-notice")).toHaveTextContent(
      "This row stands for 60 lines"
    );

    await userEvent.click(
      screen.getByRole("button", { name: "Show every line" })
    );
    expect(screen.queryByTestId("log-grouped-notice")).not.toBeInTheDocument();
  });
});

describe("the digits that solo a container", () => {
  beforeEach(() => {
    for (const k of Object.keys(listeners)) delete listeners[k];
    vi.clearAllMocks();
  });
  const pressed = () =>
    within(screen.getByTestId("log-legend"))
      .getAllByRole("button")
      .map((chip) => chip.getAttribute("aria-pressed"))
      .filter((state) => state !== null);
  const pane = (onScreen: boolean) => (
    <SurfaceVisibility.Provider value={onScreen}>
      <LogViewer {...props} containers={[container("app"), container("db")]} />
    </SurfaceVisibility.Provider>
  );

  /**
   * A Logs tab once opened stays mounted behind the others, hidden by a
   * class. Its guard looked for a `hidden` attribute that such a panel does
   * not get, so a digit pressed on the Overview soloed a container in a pane
   * nobody was looking at. Fails if a parked pane answers the shortcut, or
   * the one on screen stops answering it.
   */
  it("are answered by the pane on screen and not by one parked behind a tab", async () => {
    const { rerender } = await mount(pane(false));
    await waitFor(() => {
      expect(screen.getByTestId("log-legend")).toBeInTheDocument();
    });
    fireEvent.keyDown(window, { key: "1" });
    expect(pressed()).toEqual(["true", "true"]);

    rerender(pane(true));
    fireEvent.keyDown(window, { key: "1" });
    await waitFor(() => expect(pressed()).toEqual(["true", "false"]));
  });
});

describe("Download on a pane with several containers", () => {
  beforeEach(() => {
    for (const k of Object.keys(listeners)) delete listeners[k];
    vi.clearAllMocks();
    useClusterStore.setState({ currentContext: "prod" });
  });

  /**
   * One read per container, each on the backend's cluster of that moment:
   * a tab change after the first read the rest from the namesake pod on the
   * other cluster and saved them under this pod's name.
   */
  it("asks every container's log of the cluster the pane was on, though the window has moved", async () => {
    const user = userEvent.setup();
    vi.mocked(commands.savePodLog).mockImplementationOnce(async () => {
      useClusterStore.setState({ currentContext: "staging" });
      return "/Users/me/Downloads/first.log";
    });
    await mount(
      <LogViewer {...props} containers={[container("app"), container("db")]} />
    );
    await waitFor(() => {
      expect(screen.getByTestId("log-legend")).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: "More log actions" }));
    await user.click(
      screen.getByRole("menuitem", { name: "Download the full log" })
    );

    await waitFor(() => expect(commands.savePodLog).toHaveBeenCalledTimes(2));
    expect(
      vi
        .mocked(commands.savePodLog)
        .mock.calls.map(([cluster, , , name]) => [cluster, name])
    ).toEqual([
      ["prod", "app"],
      ["prod", "db"],
    ]);
  });
});

/**
 * The pod that is stuck in init is the whole reason this exists. Its app
 * container has never started, so the pane that opens on everything
 * opens on nothing, while the log that says why sits on a container the
 * viewer did not know existed, on a run it could not ask for.
 */
describe("LogViewer on a pod held in init", () => {
  const stuck = [
    container("wait-for-db", {
      phase: "init",
      state: {
        type: "terminated",
        termination: {
          exitCode: 0,
          signal: null,
          reason: "Completed",
          message: null,
          startedAt: null,
          finishedAt: new Date(Date.now() - 20 * 60 * 1000).toISOString(),
        },
      },
    }),
    container("migrate", {
      phase: "init",
      ready: false,
      state: { type: "waiting", reason: "CrashLoopBackOff", message: null },
      restartCount: 9,
      lastTerminated: {
        exitCode: 1,
        signal: null,
        reason: "Error",
        message: null,
        startedAt: null,
        finishedAt: new Date(Date.now() - 40 * 1000).toISOString(),
      },
    }),
    container("app", {
      ready: false,
      state: { type: "waiting", reason: "PodInitializing", message: null },
    }),
  ];

  beforeEach(() => {
    for (const k of Object.keys(listeners)) delete listeners[k];
    vi.clearAllMocks();
  });

  async function renderStuck() {
    await mount(<LogViewer {...props} containers={stuck} />);
    await waitFor(() => {
      expect(screen.getByTestId("log-legend")).toBeInTheDocument();
    });
  }

  it("opens on the failing init container's previous run", async () => {
    await renderStuck();

    const configs = vi
      .mocked(commands.streamPodLogs)
      .mock.calls.map(([config]) => config as StreamLogConfig);
    // Every container still streams — hiding one is a view filter and
    // nothing more — but all of them read the earlier run, because the
    // pane can only be reading one run at a time and say which.
    expect(configs.map((c) => c.container).sort()).toEqual([
      "app",
      "migrate",
      "wait-for-db",
    ]);
    expect(configs.every((c) => c.previous)).toBe(true);

    const chips = within(screen.getByTestId("log-legend")).getAllByRole(
      "button"
    );
    const pressed = chips
      .filter((chip) => chip.getAttribute("aria-pressed") === "true")
      .map((chip) => chip.textContent);
    expect(pressed).toHaveLength(1);
    expect(pressed[0]).toContain("migrate");
  });

  it("says which container and which run, where the reader is looking", async () => {
    await renderStuck();
    const notice = screen.getByTestId("log-focus-notice");
    expect(notice).toHaveTextContent("Opened on migrate alone");
    expect(notice).toHaveTextContent("the pod is stuck in init");
    expect(notice).toHaveTextContent(
      "These are the lines of the run that failed, not of the current one."
    );
    expect(
      screen.getByRole("button", { name: "Show the current run" })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Show every container" })
    ).toBeInTheDocument();
  });

  it("reopens the streams on the current run when asked", async () => {
    await renderStuck();
    vi.mocked(commands.streamPodLogs).mockClear();

    await userEvent.click(
      screen.getByRole("button", { name: "Show the current run" })
    );

    await waitFor(() => {
      expect(commands.streamPodLogs).toHaveBeenCalled();
    });
    const configs = vi
      .mocked(commands.streamPodLogs)
      .mock.calls.map(([config]) => config as StreamLogConfig);
    expect(configs.every((c) => c.previous)).toBe(false);
    expect(screen.queryByTestId("log-focus-notice")).not.toBeInTheDocument();
  });

  it("keeps a container's missing earlier run to one line in the legend", async () => {
    await renderStuck();
    // `app` has never restarted, so asking for its previous run comes
    // back empty. `migrate` is reading perfectly well beside it, so this
    // is a fact about one container and belongs on its chip — banners
    // for it would bury the log they were describing.
    fireFailure("no-previous-run", "There is no previous run of app to show.");

    await waitFor(() => {
      expect(
        within(screen.getByTestId("log-legend")).getByText("· no earlier run")
      ).toBeInTheDocument();
    });
    expect(screen.queryByTestId("log-stream-failure")).not.toBeInTheDocument();
    expect(screen.queryByTestId("log-no-earlier-run")).not.toBeInTheDocument();
  });

  it("banners only the container in view, not the ones behind the legend", async () => {
    await renderStuck();
    for (const [name, id] of [
      ["wait-for-db", "stream-wait-for-db"],
      ["app", "stream-id-1"],
    ] as const) {
      fireFailure(
        "no-previous-run",
        `There is no previous run of ${name} to show.`,
        id
      );
    }

    // Soloed onto the one container that has nothing earlier: one
    // banner, for it. `app` is hidden and failed the same way, and a
    // banner about a container the reader cannot see is noise.
    await userEvent.keyboard("1");
    await waitFor(() => {
      expect(screen.getAllByTestId("log-stream-failure")).toHaveLength(1);
    });
    expect(screen.getByTestId("log-stream-failure")).toHaveTextContent(
      "No previous run of wait-for-db"
    );
    expect(
      screen.getByRole("button", { name: "Show the current run" })
    ).toBeInTheDocument();
  });

  it("does not call a finished step's stream ending a disappearance", async () => {
    await renderStuck();
    await userEvent.click(
      screen.getByRole("button", { name: "Show the current run" })
    );
    await waitFor(() => {
      expect(commands.streamPodLogs).toHaveBeenCalled();
    });

    // `wait-for-db` succeeded. Reading it to the end is the read
    // finishing, and "is gone" over a step that worked is alarm for
    // nothing — the legend says "ended", the notice says the log is whole.
    fireFailure(
      "gone",
      "container wait-for-db is no longer running.",
      "stream-wait-for-db"
    );
    await userEvent.keyboard("1");

    await waitFor(() => {
      expect(screen.getByTestId("log-finished-notice")).toBeInTheDocument();
    });
    expect(screen.queryByTestId("log-stream-failure")).not.toBeInTheDocument();
    expect(screen.getByTestId("log-legend")).toHaveTextContent("ended");
  });

  it("says a container that never started has nothing to say, not that the stream broke", async () => {
    await renderStuck();
    // The apiserver answers a stream for a `PodInitializing` container
    // with 300 characters of `BadRequest (ErrorResponse { ... })`. The
    // pod's own status has the reason in one word.
    fireFailure(
      "broken",
      'ApiError: container "app" in pod "init-demo" is waiting to start: PodInitializing: BadRequest (ErrorResponse { status: "Failure" })'
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Show every container" })
    );

    const notice = await screen.findByTestId("log-stream-failure");
    expect(notice).toHaveTextContent("app has not started");
    expect(notice).toHaveTextContent("PodInitializing");
    expect(notice).not.toHaveTextContent("ErrorResponse");
  });

  it("says it once, with the way out, when nothing in view has an earlier run", async () => {
    await renderStuck();
    await userEvent.click(
      screen.getByRole("button", { name: "Show every container" })
    );

    // Three containers that have never restarted, and the pane is empty
    // because of it. Three banners is not three answers, it is one
    // answer three times over the log it is hiding.
    for (const name of ["wait-for-db", "migrate"]) {
      fireFailure(
        "no-previous-run",
        `There is no previous run of ${name} to show.`,
        `stream-${name}`
      );
    }
    fireFailure("no-previous-run", "There is no previous run of app to show.");

    await waitFor(() => {
      expect(screen.getByTestId("log-no-earlier-run")).toBeInTheDocument();
    });
    expect(screen.getByTestId("log-no-earlier-run")).toHaveTextContent(
      "none of them has restarted"
    );
    expect(screen.queryByTestId("log-stream-failure")).not.toBeInTheDocument();
  });
});

/**
 * Isolating one of five containers cost four clicks, one per container
 * to mute. Solo is the mute/solo pair from every audio tool: the same
 * gesture takes everything else off and puts it back.
 */
describe("soloing a container", () => {
  const many = [
    container("app"),
    container("proxy", { phase: "sidecar" }),
    container("web"),
  ];

  beforeEach(() => {
    for (const k of Object.keys(listeners)) delete listeners[k];
    vi.clearAllMocks();
  });

  async function renderMany() {
    await mount(<LogViewer {...props} containers={many} />);
    await waitFor(() => {
      expect(screen.getByTestId("log-legend")).toBeInTheDocument();
    });
    return within(screen.getByTestId("log-legend"));
  }

  const pressedNames = (legend: ReturnType<typeof within>): (string | null)[] =>
    legend
      .getAllByRole("button")
      .filter(
        (chip: HTMLElement) => chip.getAttribute("aria-pressed") === "true"
      )
      .map((chip: HTMLElement) => chip.textContent);

  it("takes everything else off on a double-click, and back on again", async () => {
    const legend = await renderMany();
    const proxy = legend.getByRole("button", { name: /proxy/ });

    await userEvent.dblClick(proxy);
    expect(pressedNames(legend)).toHaveLength(1);

    await userEvent.dblClick(proxy);
    expect(pressedNames(legend)).toHaveLength(3);
  });

  it("solos by position from the keyboard, and 0 brings them back", async () => {
    const legend = await renderMany();

    await userEvent.keyboard("3");
    const soloed = pressedNames(legend);
    expect(soloed).toHaveLength(1);
    expect(soloed[0]).toContain("web");

    await userEvent.keyboard("0");
    expect(pressedNames(legend)).toHaveLength(3);
  });

  it("leaves a digit typed into the query alone", async () => {
    const legend = await renderMany();
    // The query box is the one place in this pane where a digit is a
    // digit; a shortcut that fires there would make it untypeable.
    await userEvent.click(
      screen.getByRole("combobox", { name: "Filter the log" })
    );
    await userEvent.keyboard("2");

    expect(pressedNames(legend)).toHaveLength(3);
  });
});

/**
 * An init container that finished twenty minutes ago looks exactly like
 * an app container that has gone quiet, down to Follow sitting there
 * doing nothing.
 */
describe("reading a container whose run is over", () => {
  beforeEach(() => {
    for (const k of Object.keys(listeners)) delete listeners[k];
    vi.clearAllMocks();
  });

  it("holds finished init lines out of a running pod and offers them", async () => {
    await mount(
      <LogViewer
        {...props}
        containers={[
          container("prepare", {
            phase: "init",
            state: {
              type: "terminated",
              termination: {
                exitCode: 0,
                signal: null,
                reason: "Completed",
                message: null,
                startedAt: null,
                finishedAt: new Date(Date.now() - 21 * 60 * 1000).toISOString(),
              },
            },
          }),
          container("proxy", { phase: "sidecar" }),
          container("app"),
        ]}
      />
    );
    await waitFor(() => {
      expect(screen.getByTestId("log-focus-notice")).toBeInTheDocument();
    });
    expect(screen.getByTestId("log-focus-notice")).toHaveTextContent(
      "ran before the pod started"
    );

    await userEvent.click(
      screen.getByRole("button", { name: "Interleave them anyway" })
    );
    expect(screen.queryByTestId("log-focus-notice")).not.toBeInTheDocument();

    // Soloed, the pane says the log is finished rather than letting the
    // reader wonder why Follow is doing nothing.
    await userEvent.dblClick(
      within(screen.getByTestId("log-legend")).getByRole("button", {
        name: /prepare/,
      })
    );
    expect(screen.getByTestId("log-finished-notice")).toHaveTextContent(
      "so this log is complete and will not grow"
    );
  });
});

describe("a workload pane", () => {
  beforeEach(() => {
    for (const key of Object.keys(listeners)) delete listeners[key];
    vi.clearAllMocks();
  });

  const pod = (name: string, containers = [container("app")]) => ({
    name,
    namespace: "default",
    containers,
    node: "node-a",
    run: null,
  });
  const line = (message: string) => ({
    message,
    timestamp: null,
    level: null,
    format: null,
    fields: null,
    raw: message,
  });
  const pane = (pods: ReturnType<typeof pod>[], podsError?: unknown) => (
    <LogViewer
      namespace="default"
      pods={pods}
      podsError={podsError}
      laneRule="pod"
      workload={{ owner: "api", ownerKind: "Deployment" }}
    />
  );

  /**
   * The lane is the pod: one chip each, the coverage counted, and a pod
   * the rollout replaced kept as a grey lane with its lines still there.
   */
  it("draws one lane per pod, counts its coverage, and keeps a replaced pod's lines", async () => {
    vi.mocked(commands.streamPodLogs).mockImplementation(
      async (config: { podName: string }) => `stream-${config.podName}`
    );
    const { rerender } = renderWithProviders(
      pane([pod("api-a"), pod("api-b")])
    );
    await waitFor(() =>
      expect(commands.logStreamSubscribed).toHaveBeenCalledTimes(2)
    );
    const legend = screen.getByTestId("log-legend");
    expect(within(legend).getByText("api-a")).toBeInTheDocument();
    expect(within(legend).getByText("api-b")).toBeInTheDocument();
    expect(screen.getByTestId("log-lane-coverage").textContent).toContain(
      "2 of 2 pods streaming"
    );
    expect(screen.getByTestId("log-lane-coverage").textContent).toContain(
      "lane = pod"
    );

    act(() => {
      listeners["log-batch"]!({
        payload: { stream_id: "stream-api-a", lines: [line("hello from a")] },
      });
    });
    // The list is virtualised and jsdom gives it no height, so the line
    // is read off the legend's count rather than off a row.
    const chip = () =>
      within(legend)
        .getAllByRole("button")
        .find((button) => button.textContent?.startsWith("api-a"))!;
    await waitFor(() => expect(chip().textContent).toContain("1"));

    rerender(pane([pod("api-b"), pod("api-c")]));
    await waitFor(() =>
      expect(commands.stopLogStream).toHaveBeenCalledWith("stream-api-a")
    );
    expect(chip().textContent).toContain("1");
    expect(chip().textContent).toContain("gone");
    expect(screen.getByTestId("log-lane-coverage").textContent).toContain(
      "1 gone, lines kept"
    );
    expect(within(legend).getByText("api-c")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Short prefix" }));
    expect(
      within(legend)
        .getAllByRole("button")
        .some((button) => /^a1/.test(button.textContent ?? ""))
    ).toBe(true);
  });

  /**
   * A DaemonSet's lanes are its nodes, and two EKS nodes end in the same
   * octet. Fails if their chips read alike under Short prefix: hiding one
   * then takes away lines with nothing saying which node's.
   */
  it("gives no two lanes the same short label", async () => {
    vi.mocked(commands.streamPodLogs).mockImplementation(
      async (config: { podName: string }) => `stream-${config.podName}`
    );
    const on = (name: string, node: string) => ({ ...pod(name), node });
    renderWithProviders(
      <LogViewer
        namespace="default"
        pods={[
          on("agent-a", "ip-10-0-12-34.eu-west-1.compute.internal"),
          on("agent-b", "ip-10-0-13-34.eu-west-1.compute.internal"),
          on("agent-c", "ip-10-0-12-77.eu-west-1.compute.internal"),
        ]}
        laneRule="node"
        workload={{ owner: "agent", ownerKind: "DaemonSet" }}
      />
    );
    await waitFor(() =>
      expect(commands.logStreamSubscribed).toHaveBeenCalledTimes(3)
    );
    await userEvent.click(screen.getByRole("button", { name: "Short prefix" }));

    const legend = screen.getByTestId("log-legend");
    expect(
      within(legend).getByText("ip-10-0-12-34.eu-west-1.compute.internal")
    ).toBeInTheDocument();
    expect(
      within(legend).getByText("ip-10-0-13-34.eu-west-1.compute.internal")
    ).toBeInTheDocument();
    expect(within(legend).getByText("77")).toBeInTheDocument();
  });

  /**
   * One replica crash-looping beside a healthy one, the shape a bad rollout
   * leaves. Fails if Previous run is read off the first pod's containers alone.
   */
  it("offers the previous run when a container restarted in any pod, not only the first", async () => {
    vi.mocked(commands.streamPodLogs).mockImplementation(
      async (config: { podName: string }) => `stream-${config.podName}`
    );
    const crashing = container("app", {
      ready: false,
      state: { type: "waiting", reason: "CrashLoopBackOff", message: null },
      lastTerminated: {
        exitCode: 1,
        signal: null,
        reason: "Error",
        message: null,
        startedAt: null,
        finishedAt: new Date(Date.now() - 60_000).toISOString(),
      },
      restartCount: 9,
    });
    renderWithProviders(pane([pod("api-a"), pod("api-b", [crashing])]));
    await waitFor(() =>
      expect(commands.streamPodLogs).toHaveBeenCalledTimes(2)
    );

    await userEvent.click(
      await screen.findByRole("button", { name: /Previous run/ })
    );

    await waitFor(() =>
      expect(commands.streamPodLogs).toHaveBeenCalledWith(
        expect.objectContaining({ podName: "api-b", previous: true })
      )
    );
  });

  /**
   * A stream that would not open is a pod nothing was read from, and the
   * sentence says that rather than "refused": nothing inspected the reason,
   * and `broken` is the could-not-look state. Counted over pods, because
   * the clause beside it counts pods and the noun is elided.
   */
  it("counts a pod nothing could be read from, in the unit the sentence uses", async () => {
    vi.mocked(commands.streamPodLogs).mockImplementation(
      async (config: { podName: string }) => {
        if (config.podName === "api-b") throw new Error("i/o timeout");
        return `stream-${config.podName}`;
      }
    );
    renderWithProviders(
      pane([pod("api-a"), pod("api-b", [container("app"), container("side")])])
    );
    await waitFor(() =>
      expect(screen.getByTestId("log-lane-coverage").textContent).toContain(
        "1 pod could not be read"
      )
    );
    expect(screen.getByTestId("log-lane-coverage").textContent).toContain(
      "1 of 2 pods streaming"
    );
    // Two of its streams failed, one pod did.
    expect(screen.getByTestId("log-lane-coverage").textContent).not.toContain(
      "2 pods could not be read"
    );
  });

  it("says there is nothing to read from while the workload has no pods", async () => {
    renderWithProviders(pane([]));
    expect(
      await screen.findByText("No pods to read from yet.")
    ).toBeInTheDocument();
  });

  /**
   * Sam's shop/recommendations scaled to 0: Overview said scaled to zero and
   * Logs said "No pods to read from yet.", as if one were coming. Fails if a
   * workload idle on purpose reads as a wait, or if the reason is dropped.
   */
  it("says why a workload with no pods on purpose has nothing to read, not that pods are coming", async () => {
    renderWithProviders(
      <LogViewer
        namespace="default"
        pods={[]}
        laneRule="pod"
        workload={{ owner: "recommendations", ownerKind: "Deployment" }}
        idle="This Deployment is scaled to zero."
      />
    );
    expect((await screen.findByTestId("log-idle")).textContent).toBe(
      "This Deployment is scaled to zero."
    );
    expect(
      screen.getByText("No pod runs, so there is no log to read.")
    ).toBeInTheDocument();
    expect(screen.queryByText("No pods to read from yet.")).toBeNull();
  });

  /**
   * The same empty array arrives from a workload with no pods and from a
   * read the cluster refused. Said the same way, the pane makes a claim
   * about a cluster it did not look at — and the Pods tab beside it, on the
   * same query, draws the refusal.
   */
  /**
   * A followed stream ends the moment its container does, so every init
   * container reports `gone` a second after the pane opens — and so does
   * every container of a finished Job. Counted as unread, a Deployment
   * with one migration init container read "0 of 1 pods streaming" while
   * its app container was writing into the pane.
   */
  it("does not call a finished init container's end a pod that is not streaming", async () => {
    vi.mocked(commands.streamPodLogs).mockImplementation(
      async (config: { podName: string; container: string | null }) =>
        `stream-${config.podName}-${config.container}`
    );
    renderWithProviders(
      pane([
        pod("api-a", [
          container("migrate", {
            phase: "init",
            state: {
              type: "terminated",
              termination: {
                exitCode: 0,
                signal: null,
                reason: "Completed",
                message: null,
                startedAt: null,
                finishedAt: null,
              },
            },
          }),
          container("app"),
        ]),
      ])
    );
    await waitFor(() =>
      expect(commands.logStreamSubscribed).toHaveBeenCalledTimes(2)
    );

    act(() => {
      listeners["stream-failed"]!({
        payload: {
          stream_id: "stream-api-a-migrate",
          kind: "gone",
          message: "container migrate is no longer running.",
        },
      });
    });

    await waitFor(() =>
      expect(screen.getByTestId("log-lane-coverage").textContent).toContain(
        "1 of 1 pod streaming"
      )
    );
    expect(screen.getByTestId("log-lane-coverage").textContent).not.toContain(
      "refused"
    );
  });

  /**
   * Marco's migrate-db Job: its one pod finished, the stream read it to the
   * end, the toolbar said Stopped and the chip "ended", and the header
   * still said "1 of 1 pod streaming". Fails if a pod whose every stream
   * ended with its container is counted as streaming.
   */
  it("counts a finished Job's pod as read to the end, not as streaming", async () => {
    vi.mocked(commands.streamPodLogs).mockImplementation(
      async (config: { podName: string }) => `stream-${config.podName}`
    );
    const completed = container("migrate", {
      ready: false,
      state: {
        type: "terminated",
        termination: {
          exitCode: 0,
          signal: null,
          reason: "Completed",
          message: null,
          startedAt: null,
          finishedAt: null,
        },
      },
    });
    renderWithProviders(
      <LogViewer
        namespace="team-checkout"
        pods={[{ ...pod("migrate-db-8hblx", [completed]) }]}
        laneRule="pod"
        workload={{ owner: "migrate-db", ownerKind: "Job" }}
      />
    );
    await waitFor(() =>
      expect(commands.logStreamSubscribed).toHaveBeenCalledTimes(1)
    );
    act(() => {
      listeners["log-batch"]!({
        payload: {
          stream_id: "stream-migrate-db-8hblx",
          lines: [
            line("applying migration 0042_add_promo_codes"),
            line("done"),
          ],
        },
      });
      listeners["stream-failed"]!({
        payload: {
          stream_id: "stream-migrate-db-8hblx",
          kind: "gone",
          message:
            "team-checkout/migrate-db-8hblx stopped streaming: container migrate is no longer running.",
        },
      });
    });

    const coverage = screen.getByTestId("log-lane-coverage");
    await waitFor(() =>
      expect(coverage.textContent).toContain("1 finished, read to the end")
    );
    expect(coverage.textContent).toContain("0 of 1 pod streaming");
    expect(coverage.textContent).not.toContain("1 of 1 pod streaming");
    expect(screen.getByRole("button", { name: /Stopped/ })).toBeInTheDocument();
  });

  const crashLooping = (state: ContainerInfo["state"]) =>
    container("app", {
      ready: false,
      state,
      lastTerminated: {
        exitCode: 1,
        signal: null,
        reason: "Error",
        message: null,
        startedAt: null,
        finishedAt: new Date(Date.now() - 20_000).toISOString(),
      },
      restartCount: 9,
    });
  const waitingInBackoff = {
    type: "waiting",
    reason: "CrashLoopBackOff",
    message: null,
  } as const;
  const exited = {
    type: "terminated",
    termination: {
      exitCode: 1,
      signal: null,
      reason: "Error",
      message: null,
      startedAt: null,
      finishedAt: null,
    },
  } as const;
  const recommendations = (state: ContainerInfo["state"]) =>
    pane([pod("recommendations-5c68fb6c5c-5hk8r", [crashLooping(state)])]);
  const chipOf = (name: string) =>
    within(screen.getByTestId("log-legend"))
      .getAllByRole("button")
      .find((button) => button.textContent?.startsWith(name))!;
  const lanesHeader = () => screen.getByTestId("log-lane-coverage").textContent;

  /**
   * Sam's shop/recommendations: one container in a crash loop, kubectl logs
   * reads it fine. The header said "1 pod could not be read" in back-off and
   * "1 finished, read to the end" in the seconds it sat terminated, and the
   * chip said ended. Fails if the pod is called unreadable, or finished, in
   * any state of the loop, or if header and chip say different things.
   */
  it("says a crash-looping pod it read fine is restarting, the same in the header and on its chip, through the loop", async () => {
    vi.mocked(commands.streamPodLogs).mockImplementation(
      async (config: { podName: string }) => `stream-${config.podName}`
    );
    const { rerender } = renderWithProviders(recommendations(waitingInBackoff));
    await waitFor(() =>
      expect(commands.logStreamSubscribed).toHaveBeenCalledTimes(1)
    );
    act(() => {
      listeners["log-batch"]!({
        payload: {
          stream_id: "stream-recommendations-5c68fb6c5c-5hk8r",
          lines: [line("panic: connection refused")],
        },
      });
      fireFailure(
        "gone",
        "default/recommendations-5c68fb6c5c-5hk8r stopped streaming: container app is no longer running.",
        "stream-recommendations-5c68fb6c5c-5hk8r"
      );
    });

    for (const state of [
      waitingInBackoff,
      exited,
      { type: "running" },
    ] as const) {
      rerender(recommendations(state));
      await waitFor(() =>
        expect(lanesHeader()).toContain("1 restarting, new run not followed")
      );
      expect(lanesHeader()).not.toContain("could not be read");
      expect(lanesHeader()).not.toContain("finished");
      expect(lanesHeader()).not.toContain("1 of 1 pod streaming");
      expect(chipOf("recommendations").textContent).toContain("· restarting");
    }
  });

  /**
   * Sam's log-demo under the node's inotify limit: three of a pod's five
   * containers refused to follow. The header counted the pod as streaming and
   * as could-not-be-read, and the chip said "not followed". Fails if one pod
   * is counted in two clauses.
   */
  it("counts a pod whose follow the node stopped once, as not followed, and says the same on its chip", async () => {
    vi.mocked(commands.streamPodLogs).mockImplementation(
      async (config: { podName: string; container: string | null }) =>
        `stream-${config.podName}-${config.container}`
    );
    renderWithProviders(
      pane([
        pod("log-demo-gk2wp", [container("json"), container("web")]),
        pod("log-demo-kkcxv", [container("json"), container("web")]),
      ])
    );
    await waitFor(() =>
      expect(commands.logStreamSubscribed).toHaveBeenCalledTimes(4)
    );

    act(() => {
      fireFailure(
        "follow-stopped",
        "failed to create fsnotify watcher: too many open files",
        "stream-log-demo-kkcxv-json"
      );
    });

    await waitFor(() =>
      expect(lanesHeader()).toContain("1 of 2 pods streaming · 1 not followed")
    );
    expect(lanesHeader()).not.toContain("could not be read");
    expect(chipOf("log-demo-kkcxv").textContent).toContain("· not followed");
    expect(chipOf("log-demo-gk2wp").textContent).not.toContain("not followed");
  });

  /**
   * Sam's Previous run on the crash-looping pod: a one-shot read of a run
   * that is over, and the header said "1 of 1 pod streaming" beside a green
   * Live. Fails if reading an old run is called streaming or live.
   */
  it("calls a previous run read to the end, not streaming and not live", async () => {
    vi.mocked(commands.streamPodLogs).mockImplementation(
      async (config: { podName: string }) => `stream-${config.podName}`
    );
    renderWithProviders(recommendations(waitingInBackoff));
    await userEvent.click(
      await screen.findByRole("button", { name: /Previous run/ })
    );
    await waitFor(() =>
      expect(commands.streamPodLogs).toHaveBeenCalledWith(
        expect.objectContaining({ previous: true })
      )
    );

    await waitFor(() =>
      expect(lanesHeader()).toContain("1 finished, read to the end")
    );
    expect(lanesHeader()).toContain("0 of 1 pod streaming");
    expect(screen.getByRole("button", { name: /Stopped/ })).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Live/ })
    ).not.toBeInTheDocument();
  });

  it("does not call a pod list it could not read an empty one", async () => {
    renderWithProviders(
      pane([], new Error("pods is forbidden: User cannot list pods"))
    );
    expect(
      await screen.findByText(/pods could not be read/)
    ).toBeInTheDocument();
    expect(
      screen.queryByText("No pods to read from yet.")
    ).not.toBeInTheDocument();
  });

  /**
   * A re-read of the pod list that failed left the last answer standing,
   * and the coverage line went on stating its total as the workload's.
   */
  it("gives no pod total once the pod list could not be read again", async () => {
    vi.mocked(commands.streamPodLogs).mockImplementation(
      async (config: { podName: string }) => `stream-${config.podName}`
    );
    const { rerender } = renderWithProviders(pane([pod("api-a")]));
    await waitFor(() =>
      expect(screen.getByTestId("log-lane-coverage").textContent).toContain(
        "1 of 1 pod streaming"
      )
    );

    rerender(pane([pod("api-a")], new Error("pods is forbidden")));

    const coverage = screen.getByTestId("log-lane-coverage").textContent;
    expect(coverage).toContain("pod list not read");
    expect(coverage).not.toMatch(/of \d+ pods? streaming/);
  });
});

/**
 * A previous run is read to its end, and the pane has a verdict on it only
 * once the backend has said the read is over.
 */
describe("LogViewer on a previous run that has not been read yet", () => {
  beforeEach(() => {
    for (const k of Object.keys(listeners)) delete listeners[k];
    vi.clearAllMocks();
  });

  /**
   * Toggling Previous run drew "The previous run wrote nothing." for the
   * round trip and the reorder window, then the lines; on a hung read it
   * stayed. Fails if the pane judges the run before `log-read`, or does not
   * judge it after.
   */
  it("draws lines to come until the read ends, and only then says the run wrote nothing", async () => {
    await mount(
      <LogViewer
        {...props}
        containers={[
          container("app", {
            restartCount: 2,
            lastTerminated: {
              exitCode: 1,
              signal: null,
              reason: "Error",
              message: null,
              startedAt: null,
              finishedAt: "2026-10-12T00:00:00Z",
            },
          }),
        ]}
      />
    );
    await userEvent.click(
      await screen.findByRole("button", { name: /Previous run/ })
    );
    await waitFor(() =>
      expect(
        vi.mocked(commands.streamPodLogs).mock.calls.at(-1)?.[0].previous
      ).toBe(true)
    );
    await waitFor(() => expect(listeners["log-read"]).toBeDefined());
    await act(async () => {});

    expect(screen.getByTestId("log-skeleton")).toBeInTheDocument();
    expect(screen.queryByText("The previous run wrote nothing.")).toBeNull();

    const opened = vi.mocked(commands.streamPodLogs).mock.results.at(-1)!;
    const stream_id = (await opened.value) as string;
    act(() => listeners["log-read"]!({ payload: { stream_id, lines: 0 } }));

    expect(
      screen.getByText("The previous run wrote nothing.")
    ).toBeInTheDocument();
    expect(screen.queryByTestId("log-skeleton")).toBeNull();
  });
});

/**
 * "Reconnecting resumes from now, and what the stream missed is not fetched
 * back" is true of the session-wide retry under intake. A lane attached
 * again reads on from its last line, so there the sentence would be false.
 */
describe("the notice of a stream that broke while intake is set", () => {
  beforeEach(() => {
    for (const k of Object.keys(listeners)) delete listeners[k];
    vi.clearAllMocks();
    vi.mocked(commands.streamPodLogs).mockImplementation(
      async (config: { podName: string }) => `stream-${config.podName}`
    );
  });

  const RESUMES_FROM_NOW = /reconnecting resumes from now/;
  const pod = (name: string) => ({
    name,
    namespace: "default",
    containers: [container("app")],
    node: "node-a",
    run: null,
  });
  /** Promote a chip to intake, then break the first stream opened under it. */
  async function brokenUnderIntake(streams: number) {
    await waitFor(() =>
      expect(commands.logStreamSubscribed).toHaveBeenCalledTimes(streams)
    );
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("Filter the log"), "boom{Enter}");
    await user.click(
      screen.getByRole("button", { name: /Keep only lines matching boom/ })
    );
    await waitFor(
      () =>
        expect(commands.logStreamSubscribed).toHaveBeenCalledTimes(streams * 2),
      { timeout: 3000 }
    );
    const opened = vi.mocked(commands.streamPodLogs).mock.results[streams];
    const stream_id = (await opened.value) as string;
    act(() =>
      listeners["stream-failed"]!({
        payload: { stream_id, kind: "broken", message: "connection reset" },
      })
    );
    return screen.findByTestId("log-stream-failure");
  }

  it("says a single pod's reconnect resumes from now", async () => {
    await mount(<LogViewer {...props} />);
    const notice = await brokenUnderIntake(1);
    expect(notice).toHaveTextContent(RESUMES_FROM_NOW);
  });

  /** Fails if a lane, which reads on from its last line, is said to skip what it missed. */
  it("does not say so of a workload pane's lane", async () => {
    await mount(
      <LogViewer
        namespace="default"
        pods={[pod("api-a"), pod("api-b")]}
        laneRule="pod"
        workload={{ owner: "api", ownerKind: "Deployment" }}
      />
    );
    const notice = await brokenUnderIntake(2);
    expect(notice).not.toHaveTextContent(RESUMES_FROM_NOW);
  });
});

describe("LogViewer before its first attach", () => {
  beforeEach(() => {
    for (const k of Object.keys(listeners)) delete listeners[k];
    vi.clearAllMocks();
  });

  /**
   * The first frames said "Not streaming" and then streamed. Fails if a pane
   * that has not yet tried to attach claims to be stopped, or if the claim
   * does not come back once the reader stops it.
   */
  it("says connecting, not stopped, until a stream has been tried", async () => {
    await mount(<LogViewer {...props} />);
    expect(screen.queryByText(/Not streaming/)).toBeNull();
    expect(screen.getByTestId("log-skeleton")).toHaveTextContent("Connecting");
  });
});
