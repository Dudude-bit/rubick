import { commands } from "@/lib/commands";
import type { DebugOperation, DebugStatus } from "@/generated/types";
import { errorCode, errorToShow } from "@/lib/error-utils";
import { useClusterStore } from "@/stores/clusterStore";
import { act, renderHook } from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

const shown = vi.hoisted(() => vi.fn());
vi.mock("@/components/ui/use-toast", () => ({
  toast: shown,
  useToast: () => ({ toast: shown }),
}));
vi.mock("@/lib/commands", () => ({
  commands: {
    debugPodEphemeral: vi.fn().mockResolvedValue({
      id: "op-1",
      context: "development",
      podUid: "source-uid",
      podName: "web",
      namespace: "shop",
      containerName: "debugger-1",
      operationType: "ephemeral",
      createdAt: 0,
      timeoutSeconds: 120,
    }),
    debugNode: vi.fn(),
    debugPodCopy: vi.fn().mockResolvedValue({
      id: "op-copy",
      context: "development",
      podUid: "copy-uid",
      podName: "web-debug-1",
      namespace: "shop",
      containerName: "debugger-1",
      operationType: "copyPod",
      createdAt: 0,
      timeoutSeconds: 120,
    }),
    releaseDebugOperation: vi.fn().mockResolvedValue(null),
    extendDebugTimeout: vi.fn().mockResolvedValue(null),
    cancelDebugOperation: vi.fn().mockResolvedValue(null),
    getDebugStatus: vi
      .fn()
      .mockResolvedValue({ type: "pending", reason: "ContainerCreating" }),
  },
}));

import { useWindowActivity } from "@/lib/window-activity";
import { translate } from "@/i18n";
import type { T } from "@/i18n/useT";
import { debugFailureWords, useDebugOperation } from "./useDebugOperation";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.parse("2026-09-23T12:00:00Z"));
  useWindowActivity.setState({ visible: true });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("the Pod a debug operation is about", () => {
  /** Creating the copy and patching a running Pod must both check the original Pod's UID. */
  it.each(["startEphemeral", "startCopyPod"] as const)(
    "protects %s with the source UID",
    async (method) => {
      const { commands } = await import("@/lib/commands");
      const { result } = renderHook(() =>
        useDebugOperation({
          onReady: vi.fn(),
          onError: vi.fn(),
          onTimeout: vi.fn(),
        })
      );
      await act(async () => {
        await result.current[method]("web", "shop", {} as never, "source-uid");
      });
      const start =
        method === "startCopyPod"
          ? commands.debugPodCopy
          : commands.debugPodEphemeral;
      expect(start).toHaveBeenCalledWith("web", "shop", {}, "source-uid");
    }
  );
});

describe("how long a debug container has been awaited", () => {
  /**
   * The count was one tick of a one-second interval. A hidden window
   * throttles timers, so after ten real seconds the dialog could say "1s"
   * against a two-minute timeout.
   */
  it("reads the clock rather than counting ticks", async () => {
    const { result } = renderHook(() =>
      useDebugOperation({
        onReady: vi.fn(),
        onError: vi.fn(),
        onTimeout: vi.fn(),
      })
    );
    await act(async () => {
      await result.current.startEphemeral(
        "web",
        "shop",
        {
          image: "busybox",
          targetContainer: null,
          command: null,
          shareProcesses: false,
          traceProcesses: false,
          timeoutSeconds: null,
        } as never,
        "source-uid"
      );
    });
    expect(result.current.elapsedSeconds).toBe(0);

    vi.setSystemTime(Date.now() + 10_000);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });

    expect(result.current.elapsedSeconds).toBe(11);
  });

  /**
   * The clock reads whole seconds and the start was kept to the millisecond,
   * so a wait begun half a second past one read 0 a full second in, and
   * stayed a second behind. Fails if the start is not read the same way.
   */
  it("counts a second once one has passed, however far into a second it began", async () => {
    vi.setSystemTime(Date.parse("2026-09-23T12:00:00.500Z"));
    const { result } = renderHook(() =>
      useDebugOperation({
        onReady: vi.fn(),
        onError: vi.fn(),
        onTimeout: vi.fn(),
      })
    );
    await act(async () => {
      await result.current.startEphemeral(
        "web",
        "shop",
        {} as never,
        "source-uid"
      );
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });

    expect(result.current.elapsedSeconds).toBe(1);
  });
});

describe("a debug container the cluster refused", () => {
  /** `String(err)` handed the dialog "Error: Tauri command 'debugPodEphemeral' failed: …", and the toast showed all of it. Fails if the error is stringified by hand again. */
  it("gives the dialog the server's words without the command in front", async () => {
    const { commands } = await import("@/lib/commands");
    vi.mocked(commands.debugPodEphemeral).mockRejectedValueOnce(
      new Error(
        "Tauri command 'debugPodEphemeral' failed: pods \"web\" is forbidden"
      )
    );
    const onError = vi.fn();
    const { result } = renderHook(() =>
      useDebugOperation({ onReady: vi.fn(), onError, onTimeout: vi.fn() })
    );
    await act(async () => {
      await result.current.startEphemeral(
        "web",
        "shop",
        {} as never,
        "source-uid"
      );
    });

    expect(errorToShow(onError.mock.calls[0][0])).toBe(
      'pods "web" is forbidden'
    );
  });
});

describe("a debug pod nobody is waiting for any more", () => {
  const waiting = () =>
    renderHook(() =>
      useDebugOperation({
        onReady: vi.fn(),
        onError: vi.fn(),
        onTimeout: vi.fn(),
      })
    );

  /**
   * Leaving the page mid-wait cleared the timer and nothing else: the copy
   * ran the workload a second time for its hour with no one told its name.
   * Fails if unmounting while waiting does not cancel the operation.
   */
  it("is cancelled when the dialog goes away while still waiting", async () => {
    const { commands } = await import("@/lib/commands");
    vi.mocked(commands.cancelDebugOperation).mockClear();
    const { result, unmount } = waiting();
    await act(async () => {
      await result.current.startCopyPod(
        "web",
        "shop",
        {} as never,
        "source-uid"
      );
    });
    expect(commands.cancelDebugOperation).not.toHaveBeenCalled();

    unmount();

    expect(commands.cancelDebugOperation).toHaveBeenCalledWith(
      "op-copy",
      "copy-uid"
    );
  });

  /** A session that became ready is the reader's to keep: leaving its page must not delete the pod under their shell. */
  it("is left alone once the debugger is ready", async () => {
    const { commands } = await import("@/lib/commands");
    vi.mocked(commands.cancelDebugOperation).mockClear();
    vi.mocked(commands.getDebugStatus).mockResolvedValueOnce({
      type: "ready",
      result: {
        podName: "web-debug-1",
        containerName: "debugger-1",
        namespace: "shop",
        isNewPod: true,
        seesRootOf: null,
      },
    });
    const { result, unmount } = waiting();
    await act(async () => {
      await result.current.startCopyPod(
        "web",
        "shop",
        {} as never,
        "source-uid"
      );
    });

    unmount();

    expect(commands.cancelDebugOperation).not.toHaveBeenCalled();
  });

  /** The create was still in flight when the dialog went: the operation it returns has nobody to poll it, so it is cancelled on arrival. */
  it("is cancelled on arrival when its create outlived the dialog", async () => {
    const { commands } = await import("@/lib/commands");
    vi.mocked(commands.cancelDebugOperation).mockClear();
    let arrive: (op: never) => void = () => {};
    vi.mocked(commands.debugPodCopy).mockReturnValueOnce(
      new Promise((resolve) => (arrive = resolve))
    );
    const { result, unmount } = waiting();
    let started: Promise<void> = Promise.resolve();
    act(() => {
      started = result.current.startCopyPod(
        "web",
        "shop",
        {} as never,
        "source-uid"
      );
    });
    unmount();
    arrive({
      id: "op-late",
      podUid: "late-uid",
      context: "development",
    } as never);
    await started;

    expect(commands.cancelDebugOperation).toHaveBeenCalledWith(
      "op-late",
      "late-uid"
    );
    expect(commands.getDebugStatus).not.toHaveBeenCalledWith("op-late");
  });
});

describe("what a failed debug session says of the pod it made", () => {
  const en: T = (section, key, values) => translate("en", section, key, values);

  /** "Container terminated: Completed" and a copy left running was all the reader got; the pod's fate is the other half of the answer. */
  it("reports confirmed removal or asks the reader to check the Pod", () => {
    expect(
      debugFailureWords(
        "Container terminated: Completed",
        { name: "web-debug-1", deleted: true },
        en
      )
    ).toBe("Container terminated: Completed. Its pod web-debug-1 was deleted.");
    expect(
      debugFailureWords("x", { name: "web-debug-1", deleted: false }, en)
    ).toBe(
      "x. Could not confirm deletion of Pod web-debug-1. Check its status on the Pod page."
    );
    expect(debugFailureWords("x", null, en)).toBe("x");
  });

  /** The failed status carries the pod; dropped on the way to the dialog, the toast is the old one. */
  it("hands the dialog the pod with the error", async () => {
    const { commands } = await import("@/lib/commands");
    const pod = { name: "web-debug-1", deleted: true };
    vi.mocked(commands.getDebugStatus).mockResolvedValueOnce({
      type: "failed",
      error: "Container terminated: Completed",
      pod,
    });
    const onError = vi.fn();
    const { result } = renderHook(() =>
      useDebugOperation({ onReady: vi.fn(), onError, onTimeout: vi.fn() })
    );
    await act(async () => {
      await result.current.startCopyPod(
        "web",
        "shop",
        {} as never,
        "source-uid"
      );
    });

    expect(onError).toHaveBeenCalledWith(
      "Container terminated: Completed",
      pod,
      expect.objectContaining({ id: "op-copy", context: "development" })
    );
  });
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((accept, decline) => {
    resolve = accept;
    reject = decline;
  });
  return { promise, resolve, reject };
}

describe("the decision about a debug Pod belongs to its own attempt", () => {
  const copy = (id: string): DebugOperation => ({
    id,
    context: "development",
    podUid: `uid-${id}`,
    podName: `web-${id}`,
    namespace: "shop",
    containerName: "debugger",
    operationType: "copyPod",
    createdAt: 0,
    timeoutSeconds: 120,
  });
  const ready = {
    type: "ready",
    result: {
      podName: "web-a",
      namespace: "shop",
      containerName: "debugger",
      isNewPod: true,
      seesRootOf: null,
    },
  } as const;
  function session() {
    const events = { onReady: vi.fn(), onError: vi.fn(), onTimeout: vi.fn() };
    const { result, unmount } = renderHook(() => useDebugOperation(events));
    const start = () =>
      result.current.startCopyPod("web", "shop", {} as never, "source-uid");
    return { result, unmount, start, ...events };
  }
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(commands.getDebugStatus).mockResolvedValue({
      type: "pending",
      reason: "starting",
    });
    vi.mocked(commands.debugPodCopy).mockResolvedValue(copy("a"));
  });

  /** The selected Node is not the temporary Pod whose UID comes back after creation. */
  it("keeps the selected node UID through the debug request", async () => {
    const { result } = session();
    vi.mocked(commands.debugNode).mockResolvedValueOnce({
      ...copy("node-debug"),
      operationType: "nodeDebug",
    });
    await act(() =>
      result.current.startNodeDebug("node01", "shop", {} as never, "node-uid")
    );
    expect(commands.debugNode).toHaveBeenCalledExactlyOnceWith(
      "node01",
      "shop",
      {},
      "node-uid"
    );
    expect(result.current.operation?.podUid).toBe("uid-node-debug");
  });

  /** Cleanup after a late POST runs on the creating session even if a different tab is active. */
  it.each(["development", "production"])(
    "attributes a cleanup 401 while %s is active",
    async (current) => {
      const { wrapCommand } =
        await vi.importActual<typeof import("@/lib/commands")>(
          "@/lib/commands"
        );
      const { credentialsRestored, readExpiredCredentials } =
        await import("@/lib/credentials");
      const prior = useClusterStore.getState().currentContext;
      const rejected = vi.fn(async (): Promise<void> => {
        throw {
          code: "CREDENTIALS_EXPIRED",
          message: "CREDENTIALS_EXPIRED: development expired",
        };
      });
      vi.mocked(commands.cancelDebugOperation).mockImplementationOnce(
        wrapCommand(rejected, "cancelDebugOperation")
      );
      const create = deferred<DebugOperation>();
      vi.mocked(commands.debugPodCopy).mockReturnValueOnce(create.promise);
      credentialsRestored();
      try {
        useClusterStore.setState({ currentContext: "development" });
        const { start, result } = session();
        let pending!: Promise<void>;
        act(() => {
          pending = start();
        });
        await act(async () => {
          await result.current.cancel();
        });
        useClusterStore.setState({ currentContext: current });
        create.resolve(copy("late"));
        await act(async () => {
          await pending;
        });
        expect(rejected).toHaveBeenCalledExactlyOnceWith("late", "uid-late");
        expect(readExpiredCredentials()?.reason ?? null).toBe(
          current === "development" ? "development expired" : null
        );
        expect(shown).toHaveBeenCalledWith(
          expect.objectContaining({
            description: expect.stringContaining("development"),
          })
        );
      } finally {
        credentialsRestored();
        useClusterStore.setState({ currentContext: prior });
      }
    }
  );

  /** The next Cancel used the old state until a second POST returned. */
  it("leaves A, cancels B before it arrives, and can only delete B", async () => {
    const { result, start, unmount } = session();
    vi.mocked(commands.getDebugStatus).mockResolvedValueOnce({
      type: "timeout",
    });
    await act(start);
    expect(result.current.state).toBe("timeout");
    await act(async () => {
      await result.current.leave();
    });
    expect(commands.releaseDebugOperation).toHaveBeenCalledWith("a", "uid-a");
    expect(result.current.operation).toBeNull();
    const later = deferred<DebugOperation>();
    vi.mocked(commands.debugPodCopy).mockReturnValueOnce(later.promise);
    let pending!: Promise<void>;
    act(() => {
      pending = start();
    });
    await act(async () => {
      await result.current.cancel();
    });
    expect(commands.cancelDebugOperation).not.toHaveBeenCalled();
    later.resolve(copy("b"));
    await act(async () => {
      await pending;
    });
    expect(commands.cancelDebugOperation).toHaveBeenCalledExactlyOnceWith(
      "b",
      "uid-b"
    );
    unmount();
    expect(commands.cancelDebugOperation).toHaveBeenCalledTimes(1);
  });

  /** Cancelling a create is permanent even if another attempt begins immediately. */
  it("cancels a late POST by its own identity while the current attempt keeps waiting", async () => {
    const { result, start } = session();
    const first = deferred<DebugOperation>();
    vi.mocked(commands.debugPodCopy)
      .mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce(copy("b"));
    let pending!: Promise<void>;
    act(() => {
      pending = start();
    });
    await act(async () => {
      await result.current.cancel();
    });
    await act(start);
    first.resolve(copy("a"));
    await act(async () => {
      await pending;
    });
    expect(result.current.operation?.id).toBe("b");
    expect(commands.cancelDebugOperation).toHaveBeenCalledExactlyOnceWith(
      "a",
      "uid-a"
    );
    expect(commands.getDebugStatus).not.toHaveBeenCalledWith("a");
  });

  /** Timers must not make two terminal decisions about one pod. */
  it("allows only one poll at a time and ignores its obsolete ready reply", async () => {
    const { result, start, onReady } = session();
    const first = deferred<DebugStatus>();
    vi.mocked(commands.getDebugStatus).mockReturnValueOnce(first.promise);
    await act(start);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(8100);
    });
    expect(commands.getDebugStatus).toHaveBeenCalledTimes(1);
    await act(async () => {
      await result.current.cancel();
    });
    vi.mocked(commands.debugPodCopy).mockResolvedValueOnce(copy("b"));
    await act(start);
    await act(async () => {
      first.resolve(ready);
    });
    expect(onReady).not.toHaveBeenCalled();
    expect(result.current.operation?.id).toBe("b");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2100);
    });
    expect(commands.getDebugStatus).toHaveBeenLastCalledWith("b");
  });

  /** An error from a stale attempt must not replace the new dialog. */
  it("ignores a late refused POST after cancellation", async () => {
    const { start, result, onError } = session();
    const first = deferred<DebugOperation>();
    vi.mocked(commands.debugPodCopy)
      .mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce(copy("b"));
    let pending!: Promise<void>;
    act(() => {
      pending = start();
    });
    await act(async () => {
      await result.current.cancel();
    });
    await act(start);
    first.reject(new Error("refused"));
    await act(async () => {
      await pending;
    });
    expect(onError).not.toHaveBeenCalled();
    expect(result.current.state).toBe("polling");
  });

  /** A rejected status read cannot look like an unending wait, and retry must not recreate the pod. */
  it("offers a retry after a denied status read", async () => {
    const { start, result, onTimeout, onReady } = session();
    vi.mocked(commands.getDebugStatus)
      .mockRejectedValueOnce(new Error("cannot read this pod"))
      .mockResolvedValueOnce(ready);
    await act(start);
    expect(result.current.state).toBe("unread");
    expect(result.current.statusReason).toEqual("cannot read this pod");
    expect(onTimeout).toHaveBeenCalledWith(copy("a"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(commands.getDebugStatus).toHaveBeenCalledTimes(1);
    await act(async () => {
      await result.current.continueWaiting();
    });
    expect(commands.extendDebugTimeout).not.toHaveBeenCalled();
    expect(commands.debugPodCopy).toHaveBeenCalledTimes(1);
    expect(onReady).toHaveBeenCalledOnce();
    expect(commands.releaseDebugOperation).toHaveBeenCalledWith("a", "uid-a");
  });

  /** Manual Retry has to leave the 403 cache and ask about the same operation. */
  it("rereads a refused status immediately after access is granted", async () => {
    const { wrapCommand } =
      await vi.importActual<typeof import("@/lib/commands")>("@/lib/commands");
    const status = vi
      .fn(async () => ready)
      .mockRejectedValueOnce({
        code: "PERMISSION_DENIED",
        message: "cannot get pods",
      });
    const wrapped = wrapCommand(status, "getDebugStatus");
    vi.mocked(commands.getDebugStatus)
      .mockImplementationOnce(wrapped)
      .mockImplementationOnce(wrapped);
    vi.mocked(commands.debugPodCopy).mockResolvedValueOnce(
      copy("retry-access")
    );
    const previous = useClusterStore.getState().currentContext;
    useClusterStore.setState({ currentContext: "development" });
    try {
      const { start, result, onReady } = session();
      await act(start);
      expect(result.current.state).toBe("unread");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(6000);
      });
      expect(status).toHaveBeenCalledOnce();
      await act(() => result.current.continueWaiting());
      expect(status).toHaveBeenCalledTimes(2);
      expect(onReady).toHaveBeenCalledOnce();
      expect(commands.debugPodCopy).toHaveBeenCalledOnce();
      expect(commands.extendDebugTimeout).not.toHaveBeenCalled();
    } finally {
      useClusterStore.setState({ currentContext: previous });
    }
  });

  /** A 5xx on creation can mean the server started the pod anyway. */
  it("keeps the unknown outcome of creation intact", async () => {
    const { start, onError } = session();
    const error = new Error("connection closed", {
      cause: { code: "NO_ANSWER", said: "connection closed" },
    });
    vi.mocked(commands.debugPodCopy).mockRejectedValueOnce(error);
    await act(start);
    expect(errorCode(onError.mock.calls[0][0])).toBe("NO_ANSWER");
    expect(errorToShow(onError.mock.calls[0][0])).toContain(
      "connection closed"
    );
  });

  /** A lost creation reply gives no generated name. Say where to check before retrying. */
  it.each(["startCopyPod", "startEphemeral", "startNodeDebug"] as const)(
    "names the original cluster and where to check after %s loses its response",
    async (method) => {
      const previous = useClusterStore.getState().currentContext;
      const { result, onError } = session();
      const request = deferred<DebugOperation>();
      const make =
        method === "startCopyPod"
          ? commands.debugPodCopy
          : method === "startEphemeral"
            ? commands.debugPodEphemeral
            : commands.debugNode;
      vi.mocked(make).mockReturnValueOnce(request.promise);
      try {
        useClusterStore.setState({ currentContext: "development" });
        let started!: Promise<void>;
        act(() => {
          started = result.current[method](
            "web",
            "shop",
            {} as never,
            "source-uid"
          );
        });
        useClusterStore.setState({ currentContext: "production" });
        request.reject(
          new Error("response lost", {
            cause: { code: "READ_DEADLINE", said: "response lost" },
          })
        );
        await act(async () => {
          await started;
        });
        const error = onError.mock.calls[0][0];
        expect(errorCode(error)).toBe("READ_DEADLINE");
        const said = errorToShow(error);
        expect(said).toContain("development");
        expect(said).not.toContain("production");
        expect(said).toContain("shop");
        expect(said).toContain("web");
        expect(said).toContain(
          method === "startEphemeral" ? "ephemeral containers" : "Pods"
        );
        expect(said).toContain("response lost");
      } finally {
        useClusterStore.setState({ currentContext: previous });
      }
    }
  );

  /** A cancellation failure can surface after unmount, when only the toast can name the copy. */
  it.each(["PERMISSION_DENIED", "NO_ANSWER", "NOT_CONNECTED"])(
    "names the original cluster and pod when cleanup returns %s",
    async (code) => {
      const { start, unmount } = session();
      vi.mocked(commands.cancelDebugOperation).mockRejectedValueOnce(
        new Error("denied", { cause: { code, said: "cleanup unavailable" } })
      );
      await act(start);
      unmount();
      await act(async () => {});
      const word = shown.mock.calls.at(-1)?.[0];
      expect(word).toBeDefined();
      expect(`${word.title} ${word.description}`).toContain("development");
      expect(`${word.title} ${word.description}`).toContain("shop/web-a");
      expect(word.description).toContain("cleanup unavailable");
      if (code === "NO_ANSWER") expect(word.variant).not.toBe("destructive");
    }
  );

  /** Leave must disarm cleanup synchronously, before the IPC acknowledgment. */
  it("cannot remove a kept pod on unmount while its release is pending", async () => {
    const { result, start, unmount } = session();
    vi.mocked(commands.getDebugStatus).mockResolvedValueOnce({
      type: "timeout",
    });
    const released = deferred<void>();
    vi.mocked(commands.releaseDebugOperation).mockReturnValueOnce(
      released.promise
    );
    await act(start);
    let leaving!: Promise<void>;
    act(() => {
      leaving = result.current.leave(copy("a"));
    });
    unmount();
    released.resolve();
    await leaving;
    expect(commands.releaseDebugOperation).toHaveBeenCalledExactlyOnceWith(
      "a",
      "uid-a"
    );
    expect(commands.cancelDebugOperation).not.toHaveBeenCalled();
  });

  /** The close following Delete must not issue a second write even when the first was denied. */
  it("sends timeout Delete once and ignores controls retained from a previous operation", async () => {
    const { result, start, unmount } = session();
    vi.mocked(commands.getDebugStatus).mockResolvedValueOnce({
      type: "timeout",
    });
    await act(start);
    await act(async () => {
      await result.current.cancel(copy("previous"));
    });
    expect(commands.cancelDebugOperation).not.toHaveBeenCalled();
    expect(result.current.state).toBe("timeout");
    await act(async () => {
      await result.current.cancel(copy("a"));
    });
    unmount();
    expect(commands.cancelDebugOperation).toHaveBeenCalledExactlyOnceWith(
      "a",
      "uid-a"
    );
  });

  /** A failed extension is recoverable and does not justify cloning the workload again. */
  it("retries a failed extension on the same operation and returns to polling", async () => {
    const { start, result, onReady } = session();
    vi.mocked(commands.getDebugStatus)
      .mockResolvedValueOnce({ type: "timeout" })
      .mockResolvedValueOnce(ready);
    vi.mocked(commands.extendDebugTimeout).mockRejectedValueOnce(
      new Error("cannot extend the wait")
    );
    await act(start);
    await act(async () => {
      await result.current.continueWaiting();
    });
    expect(result.current.state).toBe("unread");
    expect(result.current.statusReason).toBe("cannot extend the wait");
    expect(commands.getDebugStatus).toHaveBeenCalledTimes(1);
    await act(async () => {
      await result.current.continueWaiting();
    });
    expect(commands.extendDebugTimeout).toHaveBeenCalledTimes(2);
    expect(commands.extendDebugTimeout).toHaveBeenLastCalledWith("a", null);
    expect(commands.debugPodCopy).toHaveBeenCalledOnce();
    expect(onReady).toHaveBeenCalledOnce();
    expect(commands.releaseDebugOperation).toHaveBeenCalledWith("a", "uid-a");
  });

  /** A dismissed ephemeral debugger has no copy to clean up. */
  it("stops watching an ephemeral debugger without a destructive call", async () => {
    const { result, unmount } = session();
    await act(async () => {
      await result.current.startEphemeral(
        "web",
        "shop",
        {} as never,
        "source-uid"
      );
    });
    unmount();
    expect(commands.releaseDebugOperation).toHaveBeenCalledExactlyOnceWith(
      "op-1",
      "source-uid"
    );
    expect(commands.cancelDebugOperation).not.toHaveBeenCalled();
  });

  /** An extension response may reach a different attempt, just as a GET can. */
  it("does not resume an old timer when a delayed extension resolves", async () => {
    const { start, result } = session();
    vi.mocked(commands.getDebugStatus).mockResolvedValueOnce({
      type: "timeout",
    });
    await act(start);
    const extension = deferred<void>();
    vi.mocked(commands.extendDebugTimeout).mockReturnValueOnce(
      extension.promise
    );
    let pending!: Promise<void>;
    act(() => {
      pending = result.current.continueWaiting();
    });
    await act(async () => {
      await result.current.cancel();
    });
    vi.mocked(commands.debugPodCopy).mockResolvedValueOnce(copy("b"));
    await act(start);
    extension.resolve();
    await act(async () => {
      await pending;
    });
    expect(commands.getDebugStatus).toHaveBeenLastCalledWith("b");
  });
});
