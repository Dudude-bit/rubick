import { QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

vi.mock("@/lib/commands", () => ({
  commands: {
    getKubeconfigPaths: vi.fn(async () => []),
    getKubeconfigSource: vi.fn(async () => ({ candidates: [] })),
    setKubeconfigPath: vi.fn(async () => undefined),
    setKubeconfigPaths: vi.fn(async () => undefined),
    clearKubeconfigPath: vi.fn(async () => undefined),
    listContexts: vi.fn(async () => [{ name: "acme-staging" }]),
    getCurrentContext: vi.fn(async () => "acme-staging"),
    getClusterPreferences: vi.fn(async () => ({
      lastContext: null,
      namespaces: {},
      scopes: {},
    })),
    connectCluster: vi.fn(async (context: string) => ({ context })),
    disconnectCluster: vi.fn(async () => undefined),
    focusCluster: vi.fn(async () => null),
    releaseClusters: vi.fn(async () => []),
    saveClusterPreferences: vi.fn(async () => undefined),
  },
}));

vi.mock("@/lib/host", () => ({ pickPath: vi.fn(async () => null) }));

const toast = vi.hoisted(() => vi.fn());
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast }) }));

import { commands } from "@/lib/commands";
import { keptByName } from "@/lib/kept-by-name";
import { testQueryClient } from "@/test/render";
import { useClusterStore } from "@/stores/clusterStore";
import type { ContextInfo } from "@/generated/types";
import { useKubeconfigPath } from "./useKubeconfigPath";
import { useConnectTo } from "@/routes/c/$cluster/-shell/useConnectTo";

function mount() {
  const client = testQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return renderHook(() => useKubeconfigPath(), { wrapper });
}

const cluster = () => useClusterStore.getState();

describe("changing the kubeconfig files while connected", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(commands.getKubeconfigPaths).mockResolvedValue([]);
    useClusterStore.setState({
      contexts: [{ name: "acme-staging" } as ContextInfo],
      currentContext: "acme-staging",
      isConnected: true,
      pendingContext: null,
      isAuthenticating: false,
      live: ["acme-staging"],
    });
  });

  /** A successful save can be followed by a failed read of the replacement file. */
  it.each(["listContexts", "getCurrentContext"] as const)(
    "withdraws the previous list when %s fails after saving the pins",
    async (call) => {
      useClusterStore.setState({
        contextsKnown: true,
        lastContext: "acme-staging",
      });
      const { result } = mount();
      await waitFor(() => expect(result.current.isLoading).toBe(false));
      vi.mocked(commands[call]).mockRejectedValueOnce(
        new Error("New file unreadable")
      );
      act(() => result.current.setPath("/next"));
      await waitFor(() =>
        expect(cluster().error).toContain("New file unreadable")
      );
      expect(cluster().contextsKnown).toBe(false);
      expect(cluster().contexts).toEqual([]);
      expect(cluster().live).toEqual([]);
      expect(cluster().isConnected).toBe(false);
      expect(commands.connectCluster).not.toHaveBeenCalled();
      await act(async () => {
        await cluster().disconnect();
        await result.current.reload();
      });
      expect(cluster().contextsKnown).toBe(true);
      expect(cluster().lastContext).toBeNull();
    }
  );

  /** A retry on the same address needs a fresh arrival after the old file was discarded. */
  it("reconnects the tab only after the new file can be read again", async () => {
    useClusterStore.setState({ contextsKnown: true });
    const { result } = mount();
    renderHook(() => {
      const known = useClusterStore((s) => s.contextsKnown);
      useConnectTo("acme-staging", known);
    });
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    vi.mocked(commands.listContexts).mockRejectedValueOnce(
      new Error("New file unreadable")
    );
    act(() => result.current.setPath("/next"));
    await waitFor(() =>
      expect(cluster().error).toContain("New file unreadable")
    );
    expect(commands.connectCluster).not.toHaveBeenCalled();
    await act(async () => {
      await result.current.reload();
    });
    await waitFor(() =>
      expect(commands.connectCluster).toHaveBeenCalledExactlyOnceWith(
        "acme-staging"
      )
    );
    expect(cluster().isConnected).toBe(true);
  });

  /** A watcher refresh can supersede the first list after saving a new file. */
  it.each(["earlier", "later"] as const)(
    "reconnects from the current list when the superseded list finishes %s",
    async (when) => {
      let older!: (rows: ContextInfo[]) => void;
      let newer!: (rows: ContextInfo[]) => void;
      const previous = new Promise<ContextInfo[]>((resolve) => {
        older = resolve;
      });
      const current = new Promise<ContextInfo[]>((resolve) => {
        newer = resolve;
      });
      vi.mocked(commands.listContexts)
        .mockReturnValueOnce(previous)
        .mockReturnValueOnce(current);
      const { result } = mount();
      await waitFor(() => expect(result.current.isLoading).toBe(false));
      act(() => result.current.setPath("/next"));
      await waitFor(() => expect(commands.listContexts).toHaveBeenCalledOnce());
      let received!: Promise<void>;
      act(() => {
        received = cluster().entriesChanged([]);
      });
      expect(commands.listContexts).toHaveBeenCalledTimes(2);
      if (when === "earlier") {
        await act(async () => {
          older([]);
          await previous;
        });
        expect.soft(cluster().currentContext).toBe("acme-staging");
        expect.soft(cluster().isLoading).toBe(true);
        expect.soft(commands.focusCluster).not.toHaveBeenCalledWith(null);
        expect.soft(commands.connectCluster).not.toHaveBeenCalled();
      }
      await act(async () => {
        newer([{ name: "acme-staging" } as ContextInfo]);
        await received;
      });
      expect
        .soft(commands.connectCluster)
        .toHaveBeenCalledExactlyOnceWith("acme-staging");
      if (when === "later")
        await act(async () => {
          older([]);
          await previous;
        });
      await waitFor(() => expect(result.current.isPending).toBe(false));
      expect(cluster().isConnected).toBe(true);
      expect(commands.connectCluster).toHaveBeenCalledOnce();
    }
  );

  /** A delayed list must not keep an old manifest alive or erase a newer session. */
  it("releases the old names on save and leaves a new connection during the reload alone", async () => {
    let finish!: (contexts: ContextInfo[]) => void;
    const pending = new Promise<ContextInfo[]>((resolve) => {
      finish = resolve;
    });
    vi.mocked(commands.listContexts).mockReturnValueOnce(pending);
    const forget = vi.fn();
    const off = keptByName(forget);
    try {
      const { result } = mount();
      await waitFor(() => expect(result.current.isLoading).toBe(false));
      act(() => result.current.setPath("/next"));
      await waitFor(() => expect(commands.listContexts).toHaveBeenCalledOnce());
      expect.soft(forget).toHaveBeenCalledOnce();
      expect.soft(cluster().isConnected).toBe(false);
      expect.soft(cluster().live).toEqual([]);
      expect.soft(cluster().pendingContext).toBe("acme-staging");
      await act(async () => {
        await cluster().disconnect();
        await cluster().connect("acme-staging");
      });
      const newAttempt = cluster().connectionAttemptId;
      await act(async () => {
        finish([{ name: "acme-staging" } as ContextInfo]);
        await pending;
      });
      await waitFor(() => expect(result.current.isPending).toBe(false));
      expect(cluster().connectionAttemptId).toBe(newAttempt);
      expect(commands.connectCluster).toHaveBeenCalledOnce();
      expect(cluster().isConnected).toBe(true);
      expect(forget).toHaveBeenCalledOnce();
    } finally {
      off();
    }
  });

  /** An early click used to promote the newer paths returned after the picker to the old selection. */
  it("does not start any replacement before the first list of pins arrives", async () => {
    const { pickPath } = await import("@/lib/host");
    let finish!: () => void;
    vi.mocked(commands.getKubeconfigPaths)
      .mockReturnValueOnce(
        new Promise((resolve) => {
          finish = () => resolve(["/before"]);
        })
      )
      .mockResolvedValue(["/later"]);
    vi.mocked(pickPath).mockResolvedValue("/picked");
    const { result } = mount();
    await act(async () => {
      await result.current.choose();
      result.current.setPath("/typed");
      result.current.setPaths(["/one", "/two"]);
      result.current.clearPath();
    });
    await act(async () => finish());
    await waitFor(() => expect(result.current.isPending).toBe(false));
    expect.soft(pickPath).not.toHaveBeenCalled();
    expect.soft(commands.setKubeconfigPath).not.toHaveBeenCalled();
    expect.soft(commands.setKubeconfigPaths).not.toHaveBeenCalled();
    expect(commands.clearKubeconfigPath).not.toHaveBeenCalled();
  });

  /** The editor must start at the first file in the exact list that the reader can replace. */
  it("uses the first of the saved pins as the current path", async () => {
    vi.mocked(commands.getKubeconfigPaths).mockResolvedValueOnce([
      "/new",
      "/other",
    ]);
    const { result } = mount();
    await waitFor(() =>
      expect(result.current.paths).toEqual(["/new", "/other"])
    );
    expect(result.current.overridePath).toBe("/new");
  });

  /**
   * The backend lets go of every client when the files change. Fails if the
   * window is not connected again to the cluster it shows: it went on
   * saying connected while every read answered "No cluster connected".
   */
  it("connects the cluster on screen again after a file is added", async () => {
    const { result } = mount();
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    act(() => result.current.setPaths(["/home/dana/work", "/home/dana/home"]));

    await waitFor(() =>
      expect(commands.connectCluster).toHaveBeenCalledWith("acme-staging")
    );
    expect(commands.setKubeconfigPaths).toHaveBeenCalledBefore(
      vi.mocked(commands.connectCluster)
    );
    await waitFor(() => expect(cluster().isConnected).toBe(true));
  });

  /**
   * Decided on the list the new files gave, not the one on screen before.
   * Fails if a cluster the new files do not name is connected to, or kept.
   */
  it("leaves a cluster that going back to the default lookup dropped", async () => {
    vi.mocked(commands.listContexts).mockResolvedValueOnce([
      { name: "home-lab" } as ContextInfo,
    ]);
    const { result } = mount();

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    act(() => result.current.clearPath());

    await waitFor(() => expect(cluster().isConnected).toBe(false));
    expect(cluster().currentContext).toBeNull();
    expect(commands.connectCluster).not.toHaveBeenCalled();
  });

  /** A picker returns the original spelling, not a path for the UI to normalise. */
  it("pins the selected name verbatim with surrounding spaces and a line feed", async () => {
    const { pickPath } = await import("@/lib/host");
    const path = " ./work\nfile ";
    vi.mocked(pickPath).mockResolvedValueOnce(path);
    const { result } = mount();
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    await act(async () => {
      await result.current.choose();
    });
    await waitFor(() =>
      expect(commands.setKubeconfigPath).toHaveBeenCalledExactlyOnceWith(
        path,
        []
      )
    );
  });

  /** A delayed first lookup must not replace newly pinned files in Settings. */
  it("uses the pins and primary path from the latest reload", async () => {
    let finish!: () => void;
    const pending = new Promise<string>((resolve) => {
      finish = () => resolve("/old");
    });
    vi.mocked(commands.getKubeconfigPaths)
      .mockReturnValueOnce(pending.then((path) => [path]))
      .mockResolvedValueOnce(["/new"]);
    const { result } = mount();
    await act(() => result.current.reload());
    await act(async () => finish());
    await waitFor(() => expect(result.current.overridePath).toBe("/new"));
    expect(result.current.paths).toEqual(["/new"]);
  });

  /** Reload can race the first read even before a window has shown its first path. */
  it("uses the source read after Reload when the first reply arrives late", async () => {
    const source = (path: string) => ({
      candidates: [
        { path, exists: true, error: null, origin: "pinned", contexts: [] },
      ],
      kubeconfig_env: null,
      counts: null,
      error: null,
    });
    let finish!: () => void;
    vi.mocked(commands.getKubeconfigSource)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = () => resolve(source("/old"));
          })
      )
      .mockResolvedValueOnce(source("/new"));
    const { result } = mount();
    await act(() => result.current.reload());
    await act(async () => finish());
    await waitFor(() =>
      expect(result.current.source?.candidates[0]?.path).toBe("/new")
    );
  });

  /**
   * Reading the same files again drops nothing in the backend. Fails if a
   * reload costs the reader the session they have.
   */
  it("keeps the session when the files are only read again", async () => {
    const { result } = mount();

    await act(() => result.current.reload());

    expect(commands.listContexts).toHaveBeenCalled();
    expect(commands.connectCluster).not.toHaveBeenCalled();
    expect(cluster().isConnected).toBe(true);
  });
});

/**
 * Undo read the single-path field, which holds only the first of several
 * pinned files, and for the last file removed it asked for the default
 * lookup: "Kubeconfig restored" over two of three files gone, or over the
 * removed file still missing. Fails if Undo puts back anything but every
 * file that was pinned before the change.
 */
describe("Undo after a kubeconfig change", () => {
  const pinned = ["/home/dana/work", "/home/dana/home", "/home/dana/lab"];

  /** Presses Undo on the toast the change raised. */
  async function undoAfter(
    files: string[],
    change: (hook: ReturnType<typeof useKubeconfigPath>) => void,
    now: string[] = []
  ) {
    vi.clearAllMocks();
    vi.mocked(commands.getKubeconfigPaths).mockResolvedValue(files);
    const { result } = mount();
    await waitFor(() => expect(result.current.paths).toEqual(files));

    act(() => change(result.current));
    await waitFor(() => expect(toast).toHaveBeenCalled());
    const raised = toast.mock.calls[0][0];
    vi.mocked(commands.getKubeconfigPaths).mockResolvedValue(now);
    vi.mocked(commands.setKubeconfigPaths).mockClear();
    vi.mocked(commands.clearKubeconfigPath).mockClear();
    await act(async () => {
      raised.action.props.onClick();
    });
    await waitFor(() => expect(toast).toHaveBeenCalledTimes(2));
    return raised;
  }

  /** Undo from an older toast must not displace files added by a later edit. */
  it("leaves a later selection alone when an earlier change is undone", async () => {
    await undoAfter(pinned, (hook) => hook.clearPath(), ["/later"]);
    expect(commands.setKubeconfigPaths).not.toHaveBeenCalled();
    expect(commands.clearKubeconfigPath).not.toHaveBeenCalled();
  });

  it("pins every file again after going back to the default lookup", async () => {
    await undoAfter(pinned, (hook) => hook.clearPath());
    expect(commands.setKubeconfigPaths).toHaveBeenCalledWith(pinned, []);
  });

  it("pins every file again after another file replaced them, and says which they were", async () => {
    const now = ["/home/dana/other"];
    const raised = await undoAfter(pinned, (hook) => hook.setPath(now[0]), now);
    expect(raised.description).toContain("/home/dana/lab");
    expect(commands.setKubeconfigPaths).toHaveBeenCalledWith(pinned, now);
  });

  it("pins the last file again after it was removed", async () => {
    await undoAfter(["/home/dana/work"], (hook) =>
      hook.remove("/home/dana/work")
    );
    expect(commands.setKubeconfigPaths).toHaveBeenCalledWith(
      ["/home/dana/work"],
      []
    );
    expect(commands.clearKubeconfigPath).not.toHaveBeenCalled();
  });
});
