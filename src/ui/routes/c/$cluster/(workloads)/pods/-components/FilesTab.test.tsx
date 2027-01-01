import type { ReactElement } from "react";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { TooltipProvider } from "@/components/ui/tooltip";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import type { PodInfo } from "@/generated/types";
import type { FileEntry } from "@/lib/container-files";
import type { ListingState } from "./useContainerFiles";
import { useLocaleStore } from "@/stores/localeStore";

const listing = vi.fn<() => ListingState>();
const stop = vi.fn();
const reload = vi.fn();
const listed = vi.fn();

vi.mock("./useContainerFiles", () => ({
  useContainerFiles: (target: unknown, held: boolean) => {
    listed(target, held);
    return { state: listing(), stop, reload };
  },
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({ save: vi.fn() }));

// jsdom measures every box as zero, and a virtualiser with no height draws
// no rows; the rows are what these tests read.
vi.mock("@tanstack/react-virtual", () => ({
  useVirtualizer: ({ count }: { count: number }) => ({
    getTotalSize: () => count * 26,
    getVirtualItems: () =>
      Array.from({ length: count }, (_, index) => ({
        index,
        key: index,
        start: index * 26,
        size: 26,
      })),
    scrollToIndex: () => {},
    measureElement: () => {},
  }),
}));

const readContainerFile = vi.fn();
const containerWorkingDir = vi.fn();
const downloadContainerFile = vi.fn();
vi.mock("@/lib/commands", () => ({
  commands: {
    forgetDiscovery: () => Promise.resolve(),
    readContainerFile: (...args: unknown[]) => readContainerFile(...args),
    containerWorkingDir: (...args: unknown[]) => containerWorkingDir(...args),
    downloadContainerFile: (...args: unknown[]) =>
      downloadContainerFile(...args),
  },
}));

const { FilesTab } = await import("./FilesTab");

function pod(over: Partial<PodInfo> = {}): PodInfo {
  return {
    name: "crash-demo",
    namespace: "k8s-gui-test",
    uid: "uid-1",
    status: {
      phase: "Running",
      display: "Running",
      ready: true,
      conditions: [],
      message: null,
      reason: null,
    },
    nodeName: null,
    podIp: null,
    hostIp: null,
    containers: [
      {
        name: "app",
        image: "gcr.io/distroless/static",
        ready: true,
        started: true,
        phase: "app",
        state: { type: "running" },
        lastTerminated: null,
        restartCount: 3,
        ports: [],
        env: [],
        envFrom: [],
      },
    ],
    initContainers: [],
    labels: {},
    annotations: {},
    createdAt: null,
    restartCount: 3,
    lastRestartAt: null,
    cpuRequests: null,
    cpuLimits: null,
    memoryRequests: null,
    memoryLimits: null,
    ownerReferences: [],
    volumes: [
      {
        name: "config",
        source: "ConfigMap",
        refs: [{ kind: "ConfigMap", name: "demo-config" }],
        mounts: [
          { container: "app", path: "/etc/app", readOnly: true, subPath: null },
        ],
        projections: [],
      },
    ],
    serviceAccountName: null,
    ...over,
  } as PodInfo;
}

/** Drawn once the tab has asked the container where it works. */
async function wrap(node: ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = render(
    <QueryClientProvider client={client}>{node}</QueryClientProvider>
  );
  await waitFor(() =>
    expect(screen.queryByText(/where it works/)).not.toBeInTheDocument()
  );
  return {
    ...view,
    rerender: (next: ReactElement) =>
      view.rerender(
        <QueryClientProvider client={client}>{next}</QueryClientProvider>
      ),
  };
}

const done = (
  entries: FileEntry[],
  over: Partial<Extract<ListingState, { phase: "done" }>> = {}
): ListingState => ({
  phase: "done",
  entries,
  with: "gnuFind",
  elapsedMs: 300,
  at: Date.now(),
  stopped: false,
  partial: false,
  unreadable: 0,
  lost: 0,
  ...over,
});

const file = (name: string, over: Partial<FileEntry> = {}): FileEntry => ({
  name,
  kind: "file",
  mode: "644",
  size: 1229,
  modified: null,
  owner: "root",
  group: "root",
  target: null,
  ...over,
});

beforeEach(() => {
  listing.mockReset();
  stop.mockReset();
  reload.mockReset();
  listed.mockReset();
  readContainerFile.mockReset();
  containerWorkingDir.mockReset();
  containerWorkingDir.mockResolvedValue(null);
});

describe("FilesTab", () => {
  /** The listing starts where the pod's mounts are, and a row under a mount says so. */
  it("lists from the first mount and tags rows with the mount they come from", async () => {
    listing.mockReturnValue(
      done([
        {
          name: "app.conf",
          kind: "file",
          mode: "644",
          size: 1229,
          modified: null,
          owner: "root",
          group: "root",
          target: null,
        },
        {
          name: "conf.d",
          kind: "dir",
          mode: "755",
          size: 4096,
          modified: null,
          owner: "root",
          group: "root",
          target: null,
        },
      ])
    );
    await wrap(
      <FilesTab
        pod={pod()}
        through={null}
        onDebug={() => {}}
        onStopVia={() => {}}
      />
    );
    expect(
      screen.getByRole("grid", { name: "Files in /etc/app" })
    ).toBeInTheDocument();
    expect(screen.getByText("app.conf")).toBeInTheDocument();
    expect(screen.getAllByText("from demo-config").length).toBeGreaterThan(0);
    expect(
      screen.getByText(/read via find \(GNU\) · 2 entries/)
    ).toBeInTheDocument();
  });

  /**
   * Lena's pod, Files at /var/run/secrets/kubernetes.io/serviceaccount: every
   * row said "from kube-root-ca.crt", the token and the namespace included,
   * though the volume projects a token, that ConfigMap's ca.crt only, and the
   * namespace from the downward API. Fails if a file is tagged with a source
   * the spec says did not write it, or `..data`, which holds them all, is
   * tagged with one.
   */
  /**
   * Marco's breadcrumb read "/ / var / run": the root crumb is a slash and a
   * separator followed it. Fails if a separator comes back after the root.
   */
  it("draws the path from the root with one slash between names", async () => {
    listing.mockReturnValue(done([file("..data", { kind: "dir" })]));
    await wrap(
      <FilesTab
        pod={pod()}
        through={null}
        onDebug={() => {}}
        onStopVia={() => {}}
      />
    );
    expect(
      screen
        .getAllByTestId("files-crumb")
        .map((crumb) => crumb.textContent)
        .join("")
    ).toBe("/etc/app");
  });

  it("tags each file in the service account volume with the source that wrote it", async () => {
    const at = "/var/run/secrets/kubernetes.io/serviceaccount";
    containerWorkingDir.mockResolvedValue(at);
    listing.mockReturnValue(
      done([
        file("..2026_10_06_21_20_13.2911439", { kind: "dir", size: 100 }),
        file("..data", {
          kind: "symlink",
          target: "..2026_10_06_21_20_13.2911439",
        }),
        file("ca.crt", { kind: "symlink", target: "..data/ca.crt" }),
        file("namespace", { kind: "symlink", target: "..data/namespace" }),
        file("token", { kind: "symlink", target: "..data/token" }),
      ])
    );
    await wrap(
      <FilesTab
        pod={pod({
          volumes: [
            {
              name: "kube-api-access-6xk2p",
              source: "projected",
              refs: [{ kind: "ConfigMap", name: "kube-root-ca.crt" }],
              mounts: [
                { container: "app", path: at, readOnly: true, subPath: null },
              ],
              projections: [
                {
                  source: "serviceAccountToken",
                  object: null,
                  paths: ["token"],
                },
                {
                  source: "configMap",
                  object: { kind: "ConfigMap", name: "kube-root-ca.crt" },
                  paths: ["ca.crt"],
                },
                { source: "downwardAPI", object: null, paths: ["namespace"] },
              ],
            },
          ],
        })}
        through={null}
        onDebug={() => {}}
        onStopVia={() => {}}
      />
    );
    const tagOf = (name: string) =>
      within(
        screen
          .getAllByRole("row")
          .find((row) => row.textContent?.startsWith(name))!
      ).getByText(/^from /).textContent;

    expect(tagOf("token")).toBe("from serviceAccountToken");
    expect(tagOf("ca.crt")).toBe("from kube-root-ca.crt");
    expect(tagOf("namespace")).toBe("from downwardAPI");
    expect(tagOf("..data")).toBe("from kube-api-access-6xk2p");
  });

  /**
   * The owner's pods all opened on the service account token directory, the
   * first mount, while the app lives in its working directory. Fails if the
   * tab opens anywhere else, or the mounts stop being one click away.
   */
  it("opens where the container works, with its mounts one click away", async () => {
    containerWorkingDir.mockResolvedValue("/srv/app");
    listing.mockReturnValue(done([file("server.js")]));
    await wrap(
      <FilesTab
        pod={pod({
          volumes: [
            {
              name: "kube-api-access-6xk2p",
              source: "projected",
              refs: [],
              mounts: [
                {
                  container: "app",
                  path: "/var/run/secrets/kubernetes.io/serviceaccount",
                  readOnly: true,
                  subPath: null,
                },
              ],
              projections: [],
            },
            ...pod().volumes,
          ],
        })}
        through={null}
        onDebug={() => {}}
        onStopVia={() => {}}
      />
    );
    expect(containerWorkingDir).toHaveBeenCalledWith(
      "crash-demo",
      "k8s-gui-test",
      "app"
    );
    expect(
      screen.getByRole("grid", { name: "Files in /srv/app" })
    ).toBeInTheDocument();
    expect(listed).toHaveBeenLastCalledWith(
      expect.objectContaining({ path: "/srv/app" }),
      false
    );
    expect(
      screen.queryByRole("button", {
        name: "/var/run/secrets/kubernetes.io/serviceaccount",
      })
    ).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "/etc/app" }));
    expect(
      screen.getByRole("grid", { name: "Files in /etc/app" })
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "/srv/app" }));
    expect(
      screen.getByRole("grid", { name: "Files in /srv/app" })
    ).toBeInTheDocument();
  });

  /** Fails if a path is drawn, or a listing started, before the container has said where it works. */
  it("says it is asking where the container works until it answers", async () => {
    containerWorkingDir.mockReturnValue(new Promise(() => {}));
    listing.mockReturnValue({ phase: "idle" });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <FilesTab
          pod={pod()}
          through={null}
          onDebug={() => {}}
          onStopVia={() => {}}
        />
      </QueryClientProvider>
    );
    expect(
      await screen.findByText("Asking app where it works…")
    ).toBeInTheDocument();
    expect(screen.queryAllByTestId("files-crumb")).toHaveLength(0);
    expect(screen.queryByRole("grid")).toBeNull();
    expect(listed).toHaveBeenCalled();
    expect(listed.mock.calls.every(([target]) => target === null)).toBe(true);
  });

  /**
   * Lena's Files tab read "5 записей · 0.2 с": a decimal point in Russian.
   * Fails if the seconds skip the reader's decimal mark.
   */
  it("writes the seconds a listing took in the reader's decimal mark", async () => {
    useLocaleStore.setState({ choice: "ru" });
    try {
      listing.mockReturnValue(done([file("app.conf")], { elapsedMs: 240 }));
      await wrap(
        <FilesTab
          pod={pod()}
          through={null}
          onDebug={() => {}}
          onStopVia={() => {}}
        />
      );
      expect(screen.getByText(/· 1 запись · 0,2 с/)).toBeInTheDocument();
    } finally {
      useLocaleStore.setState({ choice: null });
    }
  });

  /**
   * An exec the cluster refused read "The listing did not finish: ?" over the
   * raw websocket string. Fails if a refusal is drawn as a listing failure
   * with a placeholder, or loses the sentence about the identity.
   */
  it("says this identity may not exec, with no placeholder, when the upgrade was a 403", async () => {
    listing.mockReturnValue({
      phase: "failed",
      entries: [],
      reason: "refused",
      message: "WebSocket upgrade failed: HTTP error: 403 Forbidden",
      exitCode: null,
      stderr: "",
      tried: [],
    });
    await wrap(
      <FilesTab
        pod={pod()}
        through={null}
        onDebug={() => {}}
        onStopVia={() => {}}
      />
    );
    expect(
      screen.getByText(/This identity may not exec into app/)
    ).toBeInTheDocument();
    expect(screen.queryByText(/did not finish: \?/)).toBeNull();
  });

  /** A tool that is not there is never an empty folder. */
  it("says the image has nothing to list with, and offers the two ways out", async () => {
    const onDebug = vi.fn();
    listing.mockReturnValue({
      phase: "failed",
      entries: [],
      reason: "noTools",
      message:
        "find, sh were each executed directly in the container and none exists",
      exitCode: 127,
      stderr: "",
      tried: ["find", "sh"],
    });
    await wrap(
      <FilesTab
        pod={pod()}
        through={null}
        onDebug={onDebug}
        onStopVia={() => {}}
      />
    );
    expect(
      screen.getByText("The image has nothing to list files with")
    ).toBeInTheDocument();
    expect(screen.getByText(/find, sh were each executed/)).toBeInTheDocument();
    expect(screen.queryByText(/is empty/)).toBeNull();

    await userEvent.click(
      screen.getByRole("button", { name: "Open through a debug container" })
    );
    expect(onDebug).toHaveBeenCalledTimes(1);

    await userEvent.click(
      screen.getByRole("button", { name: "Read the pod's mounts instead" })
    );
    const mounts = screen.getByRole("list");
    expect(within(mounts).getByText("/etc/app")).toBeInTheDocument();
    expect(
      within(mounts).getByText(/ConfigMap demo-config/)
    ).toBeInTheDocument();
  });

  /**
   * The way in for an image with no tools is an ephemeral container. Fails
   * if it stays live for a reader the cluster will not let add one.
   */
  it("greys the debug way in where the review refuses it", async () => {
    const onDebug = vi.fn();
    listing.mockReturnValue({
      phase: "failed",
      entries: [],
      reason: "noTools",
      message: "none exists",
      exitCode: 127,
      stderr: "",
      tried: ["find", "sh"],
    });
    await wrap(
      <TooltipProvider>
        <FilesTab
          pod={pod()}
          through={null}
          onDebug={onDebug}
          onStopVia={() => {}}
          debugDenied="Your access does not allow this: the cluster answers no to KUBECONFIG=FILES kubectl --context CONTEXT auth can-i patch pods --subresource=ephemeralcontainers -n shop."
        />
      </TooltipProvider>
    );
    const viaDebug = screen.getByRole("button", {
      name: "Open through a debug container",
    });
    expect(viaDebug).toHaveAttribute("aria-disabled", "true");
    await userEvent.click(viaDebug);
    expect(onDebug).not.toHaveBeenCalled();
  });

  /**
   * Lena typed "app" in /data/cache: only ".." was left, and the line still
   * said "6 entries". Fails if a filter that hides every name says nothing,
   * offers no way back, or the count stops saying how many are shown.
   */
  it("says a filter hides every name, counts what it shows, and clears", async () => {
    listing.mockReturnValue(
      done([file("blob-1.bin"), file("blob-2.bin"), file("app.yaml")])
    );
    await wrap(
      <FilesTab
        pod={pod()}
        through={null}
        onDebug={() => {}}
        onStopVia={() => {}}
      />
    );
    const box = screen.getByRole("textbox", { name: "filter 3 names…" });

    await userEvent.type(box, "app");
    expect(screen.getByTestId("files-shown")).toHaveTextContent("1 of 3 shown");
    expect(screen.queryByText(/No name here contains/)).toBeNull();

    await userEvent.clear(box);
    await userEvent.type(box, "zzz");
    expect(screen.getByTestId("files-shown")).toHaveTextContent("0 of 3 shown");
    expect(
      screen.getByText("No name here contains “zzz”.")
    ).toBeInTheDocument();

    await userEvent.click(
      screen.getByRole("button", { name: "Clear the filter" })
    );
    expect(box).toHaveValue("");
    expect(box).toHaveFocus();
    expect(screen.queryByTestId("files-shown")).toBeNull();
    expect(screen.getByText("blob-1.bin")).toBeInTheDocument();
  });

  /** A read still arriving has not shown every name yet; fails if a miss so far is called a miss. */
  it("calls a miss during a read a miss so far", async () => {
    listing.mockReturnValue({
      phase: "reading",
      entries: [file("blob-1.bin")],
      startedAt: 0,
    });
    await wrap(
      <FilesTab
        pod={pod()}
        through={null}
        onDebug={() => {}}
        onStopVia={() => {}}
      />
    );
    await userEvent.type(
      screen.getByRole("textbox", { name: "filter names…" }),
      "app"
    );
    expect(
      screen.getByText("No name read so far contains “app”.")
    ).toBeInTheDocument();
    expect(screen.queryByText(/No name here contains/)).toBeNull();
  });

  it("says an empty directory is empty only once the tool has said so", async () => {
    listing.mockReturnValue(done([]));
    await wrap(
      <FilesTab
        pod={pod()}
        through={null}
        onDebug={() => {}}
        onStopVia={() => {}}
      />
    );
    expect(
      screen.getByText(
        "/etc/app is empty: the tool ran and found nothing in it."
      )
    ).toBeInTheDocument();
  });

  it("does not exec into a container that is not running", async () => {
    listing.mockReturnValue({ phase: "idle" });
    const stopped = pod();
    stopped.containers[0].state = {
      type: "waiting",
      reason: "CrashLoopBackOff",
      message: null,
    };
    await wrap(
      <FilesTab
        pod={stopped}
        through={null}
        onDebug={() => {}}
        onStopVia={() => {}}
      />
    );
    expect(screen.getByText(/Container app is waiting/)).toBeInTheDocument();
  });

  /**
   * Marco's stopped worker showed "filter 0 names" and a full path though
   * nothing was or would be read. Fails if either is drawn before there is
   * a listing, or the filter before there are names to filter.
   */
  it("draws no path before a listing and no filter before there are names", async () => {
    listing.mockReturnValue({ phase: "idle" });
    const stopped = pod();
    stopped.containers[0].state = {
      type: "waiting",
      reason: "CrashLoopBackOff",
      message: null,
    };
    const view = await wrap(
      <FilesTab
        pod={stopped}
        through={null}
        onDebug={() => {}}
        onStopVia={() => {}}
      />
    );
    expect(screen.queryAllByTestId("files-crumb")).toHaveLength(0);
    expect(screen.queryByRole("textbox")).toBeNull();
    view.unmount();

    listing.mockReturnValue({ phase: "reading", entries: [], startedAt: 0 });
    const reading = await wrap(
      <FilesTab
        pod={pod()}
        through={null}
        onDebug={() => {}}
        onStopVia={() => {}}
      />
    );
    expect(screen.queryAllByTestId("files-crumb")).toHaveLength(0);
    expect(screen.queryByRole("textbox")).toBeNull();
    reading.unmount();

    listing.mockReturnValue(done([file("app.conf")]));
    await wrap(
      <FilesTab
        pod={pod()}
        through={null}
        onDebug={() => {}}
        onStopVia={() => {}}
      />
    );
    expect(
      screen.getByRole("textbox", { name: "filter 1 name…" })
    ).toBeInTheDocument();
  });

  /**
   * Marco saw the path bar and the Name, Mode, Size header half a second
   * before the first read answered. Fails if anything but one loading shape
   * is drawn before the answer, or if a later directory loses the bar.
   */
  it("draws one loading shape until the first read answers, then keeps the bar", async () => {
    listing.mockReturnValue({ phase: "reading", entries: [], startedAt: 0 });
    const shown = pod();
    const tab = () => (
      <FilesTab
        pod={shown}
        through={null}
        onDebug={() => {}}
        onStopVia={() => {}}
      />
    );
    const view = await wrap(tab());
    expect(screen.getByTestId("files-loading")).toBeInTheDocument();
    expect(screen.queryAllByTestId("files-crumb")).toHaveLength(0);
    expect(screen.queryByText("Mode")).toBeNull();
    expect(screen.getByText(/reading · 0 entries so far/)).toBeInTheDocument();

    listing.mockReturnValue(done([file("app.conf")]));
    view.rerender(tab());
    expect(screen.queryByTestId("files-loading")).toBeNull();
    expect(screen.getByText("Mode")).toBeInTheDocument();

    listing.mockReturnValue({ phase: "reading", entries: [], startedAt: 0 });
    view.rerender(tab());
    expect(screen.queryByTestId("files-loading")).toBeNull();
    expect(screen.getAllByTestId("files-crumb").length).toBeGreaterThan(0);
  });

  /**
   * Marco entered /etc and the filter box vanished while it read, then came
   * back: the bar jumped under him. Fails if a later read hides the filter.
   */
  it("keeps the filter in the bar while a later directory reads", async () => {
    listing.mockReturnValue(
      done([file("etc", { kind: "dir" }), file("app.conf")])
    );
    const shown = pod();
    const tab = () => (
      <FilesTab
        pod={shown}
        through={null}
        onDebug={() => {}}
        onStopVia={() => {}}
      />
    );
    const view = await wrap(tab());
    expect(
      screen.getByRole("textbox", { name: "filter 2 names…" })
    ).toBeInTheDocument();

    listing.mockReturnValue({ phase: "reading", entries: [], startedAt: 0 });
    view.rerender(tab());
    expect(
      screen.getByRole("textbox", { name: "filter names…" })
    ).toBeInTheDocument();
  });

  /**
   * The same tab told Marco a debug container could read the stopped
   * container's files while Debug was greyed for his account. Fails if the
   * way in is suggested to an account the cluster refuses it, or withheld
   * from one it allows.
   */
  it("offers a debug container for a stopped container only where it may be added", async () => {
    listing.mockReturnValue({ phase: "idle" });
    const stopped = pod();
    stopped.containers[0].state = {
      type: "waiting",
      reason: "CrashLoopBackOff",
      message: null,
    };
    const onDebug = vi.fn();
    const refused = await wrap(
      <FilesTab
        pod={stopped}
        through={null}
        onDebug={onDebug}
        onStopVia={() => {}}
        debugDenied="Your access does not allow this: the cluster answers no to KUBECONFIG=FILES kubectl --context CONTEXT auth can-i patch pods --subresource=ephemeralcontainers -n shop."
      />
    );
    expect(
      screen.queryByRole("button", { name: "Open through a debug container" })
    ).toBeNull();
    expect(document.body.textContent).not.toContain("debug container");
    await userEvent.click(
      screen.getByRole("button", { name: "Read the pod's mounts instead" })
    );
    expect(screen.getByRole("list")).toHaveTextContent("/etc/app");
    refused.unmount();

    await wrap(
      <FilesTab
        pod={stopped}
        through={null}
        onDebug={onDebug}
        onStopVia={() => {}}
      />
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Open through a debug container" })
    );
    expect(onDebug).toHaveBeenCalledWith("app");
  });

  /** A listing through a debug container is a different reading and the tab says so. */
  it("names the debug container it reads through", async () => {
    listing.mockReturnValue(done([]));
    await wrap(
      <FilesTab
        pod={pod()}
        through={{
          via: { container: "debugger-x7k2", root: "/proc/1/root" },
          of: "app",
        }}
        onDebug={() => {}}
        onStopVia={() => {}}
      />
    );
    expect(screen.getByRole("status")).toHaveTextContent(
      /through debug container debugger-x7k2/
    );
  });

  /** A binary file gets a sentence with the number that decided it, not a wall of glyphs. */
  /**
   * The rows come from the debug container's `/proc/1/root`, which is the
   * container it was pointed at. Fails if the tab opens on whichever runs
   * first and puts that name, and its mounts, on another container's files.
   */
  it("opens on the container the debug container shows, not the first running", async () => {
    listing.mockReturnValue(done([file("envoy.yaml")]));
    const two = pod();
    two.containers.push({ ...two.containers[0], name: "proxy" });
    await wrap(
      <FilesTab
        pod={two}
        through={{
          via: { container: "debugger-x7k2", root: "/proc/1/root" },
          of: "proxy",
        }}
        onDebug={() => {}}
        onStopVia={() => {}}
      />
    );
    expect(
      screen.getByText(/through debug container debugger-x7k2/)
    ).toHaveTextContent("of container proxy.");
    expect(listed.mock.calls.at(-1)![0]).toMatchObject({ container: "proxy" });
  });

  /**
   * A listing whose end the window may not have heard is not a directory and
   * not a tool that failed. Fails if it is drawn as either, or has no way on.
   */
  it("says a listing's end may have been missed, and reads again when asked", async () => {
    listing.mockReturnValue({
      phase: "failed",
      entries: [file("app.conf")],
      reason: "unheard",
      message: "",
      exitCode: null,
      stderr: "",
      tried: [],
    });
    await wrap(
      <FilesTab
        pod={pod()}
        through={null}
        onDebug={() => {}}
        onStopVia={() => {}}
      />
    );
    expect(
      screen.getByText(/may have missed how it ended, so it was stopped/)
    ).toBeInTheDocument();
    expect(screen.queryByText(/did not finish/)).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(reload).toHaveBeenCalledOnce();
  });

  it("refuses to preview a binary and says why", async () => {
    listing.mockReturnValue(
      done([
        {
          name: "core.1842",
          kind: "file",
          mode: "600",
          size: 96 * 1024 * 1024,
          modified: null,
          owner: "app",
          group: "app",
          target: null,
        },
      ])
    );
    readContainerFile.mockResolvedValue({
      state: "preview",
      preview: {
        bytesRead: 1024 * 1024,
        truncated: true,
        binary: true,
        nonTextShare: 0.31,
        lossy: false,
        text: null,
      },
    });
    await wrap(
      <FilesTab
        pod={pod()}
        through={null}
        onDebug={() => {}}
        onStopVia={() => {}}
      />
    );
    await userEvent.click(screen.getByText("core.1842"));
    expect(
      await screen.findByText(/No preview for a binary file/)
    ).toBeInTheDocument();
    expect(screen.getByText(/31% non-text bytes/)).toBeInTheDocument();
  });

  /**
   * Issue #178: a file over the old 100 MiB cap was refused outright. It is
   * asked about now, and the file dialog opens only after the answer. Would
   * break if the confirmation went away, or if the cap fell back under it.
   */
  it("asks before a download that will take minutes, and not before a small one", async () => {
    listing.mockReturnValue(
      done([
        {
          name: "core.1842",
          kind: "file",
          mode: "600",
          size: 300 * 1024 * 1024,
          modified: null,
          owner: "app",
          group: "app",
          target: null,
        },
      ])
    );
    readContainerFile.mockResolvedValue({
      state: "preview",
      preview: {
        bytesRead: 1024,
        truncated: true,
        binary: true,
        nonTextShare: 0.5,
        lossy: false,
        text: null,
      },
    });
    const { save } = await import("@tauri-apps/plugin-dialog");
    await wrap(
      <FilesTab
        pod={pod()}
        through={null}
        onDebug={() => {}}
        onStopVia={() => {}}
      />
    );
    await userEvent.click(screen.getByText("core.1842"));
    await userEvent.click(
      await screen.findByRole("button", { name: "Download" })
    );
    expect(
      await screen.findByText(/Download core.1842 \(300.0Mi\)\?/)
    ).toBeInTheDocument();
    expect(save).not.toHaveBeenCalled();
    await userEvent.click(
      screen.getAllByRole("button", { name: "Download" }).at(-1)!
    );
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  });

  const small = () =>
    done([
      {
        name: "app.log",
        kind: "file",
        mode: "644",
        size: 2048,
        modified: null,
        owner: "app",
        group: "app",
        target: null,
      },
    ]);
  const textPreview = {
    state: "preview",
    preview: {
      bytesRead: 8,
      truncated: false,
      binary: false,
      nonTextShare: 0,
      lossy: false,
      text: "hello",
    },
  };

  /** The label, limit and click must belong to the same row while a preview waits. */
  it("does not leave the previous file's Download live during the debounce", async () => {
    listing.mockReturnValue(done([file("a.conf"), file("b.conf")]));
    readContainerFile.mockResolvedValue(textPreview);
    await wrap(
      <FilesTab
        pod={pod()}
        through={null}
        onDebug={() => {}}
        onStopVia={() => {}}
      />
    );
    await userEvent.click(screen.getByText("a.conf"));
    const first = await screen.findByRole("button", { name: "Download" });
    fireEvent.click(screen.getByText("b.conf"));
    expect(first.isConnected && !first.hasAttribute("disabled")).toBe(false);
    await waitFor(() =>
      expect(readContainerFile.mock.calls.at(-1)?.[3]).toBe("/etc/app/b.conf")
    );
    expect(
      await screen.findByRole("button", { name: "Download" })
    ).toBeEnabled();
  });

  /** A folder can be highlighted by the arrows, but cannot be saved as a file. */
  it("does not open the save picker for a selected directory", async () => {
    listing.mockReturnValue(done([file("folder", { kind: "dir" })]));
    const { save } = await import("@tauri-apps/plugin-dialog");
    vi.mocked(save).mockClear();
    await wrap(
      <FilesTab
        pod={pod()}
        through={null}
        onDebug={() => {}}
        onStopVia={() => {}}
      />
    );
    const list = screen.getByRole("grid");
    fireEvent.keyDown(list, { key: "ArrowDown" });
    fireEvent.keyDown(list, { key: "s", metaKey: true });
    expect(save).not.toHaveBeenCalled();
  });

  /** A double shortcut while the system dialog is still choosing a name must start just one save. */
  it("locks Download before the native picker and releases it after cancel", async () => {
    listing.mockReturnValue(small());
    readContainerFile.mockResolvedValue(textPreview);
    const { save } = await import("@tauri-apps/plugin-dialog");
    let finish!: (path: null) => void;
    const chosen = new Promise<null>((resolve) => {
      finish = resolve;
    });
    vi.mocked(save).mockReset().mockReturnValue(chosen);
    await wrap(
      <FilesTab
        pod={pod()}
        through={null}
        onDebug={() => {}}
        onStopVia={() => {}}
      />
    );
    await userEvent.click(screen.getByText("app.log"));
    const button = await screen.findByRole("button", { name: "Download" });
    fireEvent.click(button);
    fireEvent.keyDown(screen.getByRole("grid"), { key: "s", ctrlKey: true });
    await act(async () => finish(null));
    expect(save).toHaveBeenCalledTimes(1);
    expect(button).toBeEnabled();
  });

  /** A system picker can outlive the selected row, run or connection. */
  it.each(["selection", "restart", "connection"] as const)(
    "drops the chosen destination after a change of %s during Save",
    async (change) => {
      listing.mockReturnValue(done([file("a.log"), file("b.log")]));
      readContainerFile.mockResolvedValue(textPreview);
      downloadContainerFile
        .mockReset()
        .mockResolvedValue({ state: "written", bytes: 1 });
      const { save } = await import("@tauri-apps/plugin-dialog");
      const connection = vi
        .spyOn(await import("@/lib/refusals"), "currentConnection")
        .mockReturnValue(1);
      let finish!: (path: string) => void;
      vi.mocked(save)
        .mockReset()
        .mockReturnValueOnce(
          new Promise((resolve) => {
            finish = resolve;
          })
        );
      try {
        const view = await wrap(tab(pod()));
        await userEvent.click(screen.getByText("a.log"));
        fireEvent.click(
          await screen.findByRole("button", { name: "Download" })
        );
        expect(save).toHaveBeenCalledOnce();
        if (change === "selection") fireEvent.click(screen.getByText("b.log"));
        if (change === "restart") view.rerender(tab(restarted(4)));
        if (change === "connection") connection.mockReturnValue(2);
        await act(async () => finish("/tmp/a.log"));
        expect(downloadContainerFile).not.toHaveBeenCalled();
      } finally {
        connection.mockRestore();
      }
    }
  );

  /** A rejected system dialog used to leave an unhandled promise and no explanation. */
  it("reports a picker error and permits another download", async () => {
    listing.mockReturnValue(small());
    readContainerFile.mockResolvedValue(textPreview);
    const { save } = await import("@tauri-apps/plugin-dialog");
    vi.mocked(save)
      .mockReset()
      .mockRejectedValueOnce(new Error("picker unavailable"))
      .mockResolvedValue(null);
    const failure = vi.spyOn(await import("@/lib/toast-error"), "toastError");
    try {
      await wrap(
        <FilesTab
          pod={pod()}
          through={null}
          onDebug={() => {}}
          onStopVia={() => {}}
        />
      );
      await userEvent.click(screen.getByText("app.log"));
      const button = await screen.findByRole("button", { name: "Download" });
      await userEvent.click(button);
      await waitFor(() =>
        expect(failure).toHaveBeenCalledWith(
          "Could not download app.log",
          expect.objectContaining({ message: "picker unavailable" })
        )
      );
      await userEvent.click(button);
      expect(save).toHaveBeenCalledTimes(2);
    } finally {
      failure.mockRestore();
    }
  });

  /** A path is arbitrary text, including the words of other kinds of failures. */
  it("does not call a failed listing a refusal because of a filename", async () => {
    listing.mockReturnValue({
      phase: "failed",
      entries: [],
      reason: "failed",
      message: "500 at /tmp/forbidden-403",
      exitCode: null,
      stderr: "",
      tried: [],
    });
    await wrap(
      <FilesTab
        pod={pod()}
        through={null}
        onDebug={() => {}}
        onStopVia={() => {}}
      />
    );
    expect(screen.getByText("The listing did not finish")).toBeVisible();
    expect(screen.queryByText(/This identity may not exec/)).toBeNull();
  });

  /**
   * A multi-MB download showed nothing until its toast, and a second click
   * started a concurrent write to the same destination. Fails if Download
   * stays live while one is running, or if it never comes back after.
   */
  it("holds Download while a download is running and releases it after", async () => {
    listing.mockReturnValue(small());
    readContainerFile.mockResolvedValue(textPreview);
    const { save } = await import("@tauri-apps/plugin-dialog");
    vi.mocked(save).mockResolvedValue("/tmp/app.log");
    let finish: (value: unknown) => void = () => {};
    downloadContainerFile.mockImplementationOnce(
      () => new Promise((resolve) => (finish = resolve))
    );
    await wrap(
      <FilesTab
        pod={pod()}
        through={null}
        onDebug={() => {}}
        onStopVia={() => {}}
      />
    );
    await userEvent.click(screen.getByText("app.log"));
    const button = await screen.findByRole("button", { name: "Download" });
    await userEvent.click(button);
    await waitFor(() => expect(button).toBeDisabled());
    expect(button).toHaveAttribute("aria-busy", "true");
    await userEvent.click(button);
    expect(downloadContainerFile).toHaveBeenCalledTimes(1);
    await act(async () => finish({ state: "written", bytes: 5 }));
    await waitFor(() => expect(button).toBeEnabled());
  });

  /** Saving A blocks a second save but must not mark B as the active download. */
  it("shows the download in progress only on the file being saved", async () => {
    listing.mockReturnValue(done([file("a.log"), file("b.log")]));
    readContainerFile.mockResolvedValue(textPreview);
    const { save } = await import("@tauri-apps/plugin-dialog");
    vi.mocked(save).mockReset().mockResolvedValue("/tmp/a.log");
    let finish!: (value: unknown) => void;
    downloadContainerFile.mockReset().mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      })
    );
    await wrap(tab(pod()));
    const button = () => screen.findByRole("button", { name: "Download" });
    await userEvent.click(screen.getByText("a.log"));
    await userEvent.click(await button());
    await waitFor(() => expect(downloadContainerFile).toHaveBeenCalledOnce());
    expect(await button()).toHaveAttribute("aria-busy", "true");
    await userEvent.click(screen.getByText("b.log"));
    const other = await button();
    expect(other).toBeDisabled();
    expect(other).not.toHaveAttribute("aria-busy");
    expect(other).toHaveAttribute(
      "title",
      "Wait for the current download to finish."
    );
    fireEvent.keyDown(screen.getByRole("grid"), { key: "s", ctrlKey: true });
    expect(save).toHaveBeenCalledOnce();
    await act(async () => finish({ state: "written", bytes: 5 }));
    expect(other).toBeEnabled();
  });

  /**
   * A refused preview was a bare red word with no way to ask again. Fails if
   * the preview's failure loses the sentence about what could not be read, or
   * the retry.
   */
  it("says the preview could not be read and offers to read it again", async () => {
    listing.mockReturnValue(small());
    readContainerFile.mockRejectedValue(new Error("pods/exec is forbidden"));
    await wrap(
      <FilesTab
        pod={pod()}
        through={null}
        onDebug={() => {}}
        onStopVia={() => {}}
      />
    );
    await userEvent.click(screen.getByText("app.log"));
    expect(
      await screen.findByText(/Could not read app.log, so there is no preview/)
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /again/i })).toBeInTheDocument();
  });

  /**
   * "Reading, and nothing has arrived yet" and "the tool finished and found
   * nothing" are two different answers. Only the second one is emptiness, and
   * a listing that streams its rows in spends every read in the first.
   */
  it("does not call a directory empty while the rows are still arriving", async () => {
    listing.mockReturnValue({
      phase: "reading",
      entries: [],
      startedAt: Date.now(),
    });
    await wrap(
      <FilesTab
        pod={pod()}
        through={null}
        onDebug={() => {}}
        onStopVia={() => {}}
      />
    );
    expect(screen.queryByText(/is empty/)).toBeNull();
    expect(screen.getByText(/reading · 0 entries so far/)).toBeInTheDocument();
  });

  /**
   * Every line the tool printed was refused by the parser. The directory is
   * not empty — nobody has any idea what is in it, and saying "empty" here
   * is the same lie as answering a 403 with an empty list.
   */
  it("says what is in a directory is unknown when no line could be read", async () => {
    listing.mockReturnValue(done([], { unreadable: 4 }));
    await wrap(
      <FilesTab
        pod={pod()}
        through={null}
        onDebug={() => {}}
        onStopVia={() => {}}
      />
    );
    expect(screen.queryByText(/is empty/)).toBeNull();
    expect(
      screen.getByText(/none of them could be read, so what is in here/)
    ).toBeInTheDocument();
  });

  /** A batch the event bridge dropped left a short listing drawn as the whole directory, or an empty one called empty. */
  it("says rows were lost on the way instead of calling the listing whole", async () => {
    listing.mockReturnValue(done([file("a.log")], { lost: 500 }));
    const view = await wrap(
      <FilesTab
        pod={pod()}
        through={null}
        onDebug={() => {}}
        onStopVia={() => {}}
      />
    );
    expect(
      screen.getByText(/500 rows were lost on the way/)
    ).toBeInTheDocument();

    listing.mockReturnValue(done([], { lost: 300 }));
    view.rerender(
      <FilesTab
        pod={pod()}
        through={null}
        onDebug={() => {}}
        onStopVia={() => {}}
      />
    );
    expect(screen.queryByText(/is empty/)).toBeNull();
    expect(
      screen.getByText(/300 rows and none of them arrived/)
    ).toBeInTheDocument();
  });

  /**
   * The bytes were repaired to be printable. Saying "text" and showing the
   * repair is telling the reader they are looking at the file when they are
   * looking at something we made.
   */
  it("says a preview was repaired rather than presenting it as the file", async () => {
    listing.mockReturnValue(done([file("greeting.bin", { size: 12 })]));
    readContainerFile.mockResolvedValue({
      state: "preview",
      preview: {
        bytesRead: 12,
        truncated: false,
        binary: false,
        nonTextShare: 0.0,
        lossy: true,
        text: "hello\uFFFDworld",
      },
    });
    await wrap(
      <FilesTab
        pod={pod()}
        through={null}
        onDebug={() => {}}
        onStopVia={() => {}}
      />
    );
    await userEvent.click(screen.getByText("greeting.bin"));
    expect(
      await screen.findByText(/not valid UTF-8. What is below is a repair/)
    ).toBeInTheDocument();
  });

  /**
   * A key file opened here was on screen in full. The backend hands over no
   * text for one; fails if the viewer then draws nothing, calls it text, or
   * takes Download away: the file goes to disk, not to the screen.
   */
  it("says a key file is not shown, and still offers to download it", async () => {
    listing.mockReturnValue(done([file("tls.key", { size: 1704 })]));
    readContainerFile.mockResolvedValue({ state: "withheld" });
    await wrap(
      <FilesTab
        pod={pod()}
        through={null}
        onDebug={() => {}}
        onStopVia={() => {}}
      />
    );
    await userEvent.click(screen.getByText("tls.key"));
    expect(
      await screen.findByText(
        /Rubick hid the preview to protect private keys or provider settings/
      )
    ).toBeInTheDocument();
    expect(screen.queryByText(/· text/)).toBeNull();
    expect(screen.getByRole("button", { name: "Download" })).toBeEnabled();
  });

  /**
   * The line count sits beside the file's whole size, and the preview stopped
   * at the cap — so a bare "8 lines" claims a count of a file nobody read to
   * the end of.
   */
  it("counts the lines it read as a floor when the preview was cut short", async () => {
    listing.mockReturnValue(done([file("app.log", { size: 4_000_000 })]));
    readContainerFile.mockResolvedValue({
      state: "preview",
      preview: {
        bytesRead: 512 * 1024,
        truncated: true,
        binary: false,
        nonTextShare: 0.0,
        lossy: false,
        text: "one\ntwo\nthree",
      },
    });
    await wrap(
      <FilesTab
        pod={pod()}
        through={null}
        onDebug={() => {}}
        onStopVia={() => {}}
      />
    );
    await userEvent.click(screen.getByText("app.log"));
    expect(await screen.findByText(/3 lines read of more/)).toBeInTheDocument();
    expect(screen.queryByText(/· 3 lines$/)).toBeNull();
  });

  /**
   * The busybox rung's `exit 2` is our own guard firing on a directory the
   * container may not open. Drawn as "the listing did not finish: 2" over
   * the apiserver's doubled boilerplate, it told the reader nothing; and the
   * one thing that would work — a debug container — was not offered.
   */
  it("names a directory it could not open and offers the way in", async () => {
    const onDebug = vi.fn();
    listing.mockReturnValue({
      phase: "failed",
      entries: [],
      reason: "unopenable",
      message: "",
      exitCode: null,
      stderr: "",
      tried: [],
    });
    await wrap(
      <FilesTab
        pod={pod()}
        through={null}
        onDebug={onDebug}
        onStopVia={() => {}}
      />
    );
    expect(
      screen.getByText(/\/etc\/app could not be opened/)
    ).toBeInTheDocument();
    expect(screen.queryByText(/did not finish/)).toBeNull();
    await userEvent.click(
      screen.getByRole("button", { name: "Open through a debug container" })
    );
    expect(onDebug).toHaveBeenCalledTimes(1);
  });

  /**
   * The preview execs into the container. Holding ArrowDown down a directory
   * opened one exec session per keypress, all but the last for a row nobody
   * ever looked at.
   */
  it("does not exec for a row the arrow keys only passed through", async () => {
    listing.mockReturnValue(
      done([file("a.conf"), file("b.conf"), file("c.conf")])
    );
    readContainerFile.mockResolvedValue({
      state: "preview",
      preview: {
        bytesRead: 4,
        truncated: false,
        binary: false,
        nonTextShare: 0,
        lossy: false,
        text: "hi",
      },
    });
    await wrap(
      <FilesTab
        pod={pod()}
        through={null}
        onDebug={() => {}}
        onStopVia={() => {}}
      />
    );
    const grid = screen.getByRole("grid");
    grid.focus();
    await userEvent.keyboard("{ArrowDown}{ArrowDown}{ArrowDown}");
    expect(readContainerFile).not.toHaveBeenCalled();
    await waitFor(() => expect(readContainerFile).toHaveBeenCalledTimes(1));
    expect(readContainerFile.mock.calls[0][3]).toBe("/etc/app/c.conf");
  });

  /**
   * `life` is `uid:container:restarts`, so switching the strip changes it
   * too — and comparing it to the current one announced "app has restarted
   * since this listing" about a container that had not restarted at all.
   */
  it("does not call a container switch a restart", async () => {
    listing.mockReturnValue(done([file("app.conf")]));
    const two = pod();
    two.containers.push({
      ...two.containers[0],
      name: "sidecar",
      phase: "sidecar",
      restartCount: 0,
    });
    await wrap(
      <FilesTab
        pod={two}
        through={null}
        onDebug={() => {}}
        onStopVia={() => {}}
      />
    );
    await userEvent.click(screen.getByRole("tab", { name: "sidecar" }));
    expect(screen.queryByText(/has restarted/)).toBeNull();
  });

  const restarted = (restartCount: number) => {
    const next = pod();
    next.containers[0].restartCount = restartCount;
    return next;
  };
  const lastListed = () => listed.mock.calls.at(-1)!;
  const tab = (of: PodInfo) => (
    <FilesTab pod={of} through={null} onDebug={() => {}} onStopVia={() => {}} />
  );

  /**
   * Dana's Files tab on a crash-looping pod ran its listing again each time
   * the container came back, under a banner saying the rows were the old
   * container's. Fails if a restart is not handed to the listing as held, or
   * if the working directory is asked of the new container.
   */
  it("holds the listing, and asks the new container nothing, once the container restarts", async () => {
    listing.mockReturnValue(done([file("app.conf")]));
    const view = await wrap(tab(pod()));
    expect(lastListed()[1]).toBe(false);
    expect(containerWorkingDir).toHaveBeenCalledOnce();

    view.rerender(tab(restarted(4)));

    expect(lastListed()).toMatchObject([{ life: "uid-1:app:3" }, true]);
    expect(screen.getByText(/has restarted since/)).toBeInTheDocument();
    expect(containerWorkingDir).toHaveBeenCalledOnce();
  });

  /**
   * The tab was opened on a container between runs, and the run that started
   * next is not the one the reader was looking at. Fails if it is listed, or
   * asked where it works, before the reader says so, or if the banner
   * speaks of a listing that was never taken.
   */
  it("asks a container that started after the tab was opened nothing until the reader does", async () => {
    listing.mockReturnValue({ phase: "idle" });
    const waiting = pod();
    waiting.containers[0].state = {
      type: "waiting",
      reason: "CrashLoopBackOff",
      message: null,
    };
    const view = await wrap(tab(waiting));
    view.rerender(tab(restarted(4)));
    await waitFor(() => expect(lastListed()[1]).toBe(true));
    expect(containerWorkingDir).not.toHaveBeenCalled();
    // Nothing was listed in the run it was opened on: there is no "this listing".
    expect(
      screen.getByText(/has restarted \(restart 4\) before anything in it/)
    ).toBeInTheDocument();
    expect(screen.queryByText(/since this listing/)).toBeNull();

    await userEvent.click(
      screen.getByRole("button", { name: "Read the new container" })
    );

    await waitFor(() => expect(containerWorkingDir).toHaveBeenCalledOnce());
    await waitFor(() =>
      expect(lastListed()).toMatchObject([{ life: "uid-1:app:4" }, false])
    );
  });

  /** Fails if the offer to read the new container is hidden when no rows of the old one are left. */
  it("offers the new container when nothing of the old one is left to show", async () => {
    listing.mockReturnValue(done([file("app.conf")]));
    const view = await wrap(tab(pod()));
    listing.mockReturnValue({ phase: "idle" });
    view.rerender(tab(restarted(4)));

    await userEvent.click(
      screen.getByRole("button", { name: "Read the new container" })
    );

    expect(lastListed()).toMatchObject([{ life: "uid-1:app:4" }, false]);
    expect(screen.queryByText(/has restarted/)).toBeNull();
  });

  /**
   * A click into a folder is the reader asking, and what answers is the
   * container that is there now. Fails if it reads the new container while
   * the banner still calls the rows the old one's.
   */
  it("reads the container that is there now when the reader opens a folder", async () => {
    listing.mockReturnValue(done([file("conf.d", { kind: "dir" })]));
    const view = await wrap(tab(pod()));
    view.rerender(tab(restarted(4)));

    await userEvent.dblClick(screen.getByText("conf.d"));

    expect(lastListed()).toMatchObject([
      { life: "uid-1:app:4", path: "/etc/app/conf.d" },
      false,
    ]);
    expect(screen.queryByText(/has restarted/)).toBeNull();
  });

  /**
   * The strip's other container restarted and was listed again with no word:
   * the life on record was still the first container's. Fails if a container
   * picked on the strip is not held to the life it was picked in.
   */
  it("holds a container picked on the strip to the life it was picked in", async () => {
    listing.mockReturnValue(done([file("app.conf")]));
    const two = pod();
    two.containers.push({
      ...two.containers[0],
      name: "sidecar",
      phase: "sidecar",
      restartCount: 0,
    });
    const view = await wrap(tab(two));
    await userEvent.click(screen.getByRole("tab", { name: "sidecar" }));
    expect(lastListed()).toMatchObject([{ life: "uid-1:sidecar:0" }, false]);

    const again = structuredClone(two);
    again.containers[1].restartCount = 1;
    view.rerender(tab(again));

    expect(lastListed()).toMatchObject([{ life: "uid-1:sidecar:0" }, true]);
  });
});
