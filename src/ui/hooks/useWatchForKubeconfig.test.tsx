import { describe, expect, it, vi } from "vite-plus/test";
import { act, renderHook, waitFor } from "@testing-library/react";
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query";
import type { ReactNode } from "react";

import { queryKeys } from "@/lib/query-keys";
import { named } from "@/lib/named";
import { inFlightOnce } from "@/lib/in-flight";

type Heard = (event: {
  payload: { changed: string[]; revision: number };
}) => void;
const heard = new Set<Heard>();
type Replacement = (event: {
  payload: { context: string; session_id: string };
}) => void;
const replacements = new Set<Replacement>();
const lagged = new Set<(missed: number, waitMs: number) => void>();

vi.mock("@/lib/events", () => ({
  listenBridgeLag: (handler: (missed: number, waitMs: number) => void) => {
    lagged.add(handler);
    return Promise.resolve(() => lagged.delete(handler));
  },
  listenEvent: (channel: string, handler: Heard | Replacement) => {
    if (channel === "cluster-replaced") {
      replacements.add(handler as Replacement);
      return Promise.resolve(() => replacements.delete(handler as Replacement));
    }
    heard.add(handler as Heard);
    return Promise.resolve(() => heard.delete(handler as Heard));
  },
}));

const { entriesChanged, reconnects, namesRebound, nameIsAnotherCluster } =
  vi.hoisted(() => ({
    entriesChanged: vi.fn(async (_names: string[]) => {}),
    reconnects: vi.fn(async (names: string[]) => ({
      stale: names,
      revision: 0,
    })),
    namesRebound: vi.fn(),
    nameIsAnotherCluster: vi.fn(),
  }));
let attempt = 1;
const held = {
  currentContext: "prod" as string | null,
  pendingContext: null as string | null,
  live: ["prod", "dev"],
  lastSessions: named({
    prod: "prod-1",
    dev: "dev-1",
    ["__proto__"]: "other-1",
  }),
};
vi.mock("@/lib/commands", () => ({
  commands: { kubeconfigReconnects: reconnects },
}));
vi.mock("@/lib/kept-by-name", async (original) => {
  const actual = await original<typeof import("@/lib/kept-by-name")>();
  namesRebound.mockImplementation(actual.namesRebound);
  return { ...actual, namesRebound, nameIsAnotherCluster };
});
vi.mock("@/stores/clusterStore", () => ({
  useClusterStore: {
    getState: () => ({
      entriesChanged,
      connectionAttemptId: attempt,
      kubeconfigRevision: 0,
      checkingEntries: [],
      ...held,
    }),
    setState: vi.fn(),
  },
}));

const { useWatchForKubeconfig } = await import("./useWatchForKubeconfig");
const { useWriteLog } = await import("@/stores/writeLogStore");

function watch(client = new QueryClient()) {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  reconnects.mockReset();
  entriesChanged.mockClear();
  namesRebound.mockClear();
  nameIsAnotherCluster.mockClear();
  return renderHook(() => useWatchForKubeconfig(), { wrapper });
}

function oldFailure() {
  useWriteLog.setState({
    records: [
      {
        id: 1,
        at: 1,
        context: "released",
        title: "Apply",
        said: "old cluster",
        outcome: "failed",
      },
    ],
  });
}

describe("the kubeconfig watcher in the window", () => {
  /** A replacement can be detected in the editor even when no file or timeline page is open. */
  it.each([
    ["prod", "prod-1"],
    ["dev", "dev-1"],
    ["__proto__", "other-1"],
  ])(
    "rechecks the replaced session %s and lets its own history go",
    async (context, session_id) => {
      const client = new QueryClient();
      const page = watch(client);
      const key = queryKeys.timeline(context, null, [], 100, "all");
      const untouched = queryKeys.timeline("another", null, [], 100, "all");
      client.setQueryData(key, "old");
      client.setQueryData(untouched, "other");
      try {
        for (const listener of replacements)
          listener({ payload: { context, session_id } });
        await waitFor(() =>
          expect(entriesChanged).toHaveBeenCalledExactlyOnceWith([context])
        );
        expect(reconnects).toHaveBeenCalledExactlyOnceWith([context]);
        expect(nameIsAnotherCluster).toHaveBeenCalledExactlyOnceWith(context);
        expect(client.getQueryData(key)).toBeUndefined();
        expect(client.getQueryData(untouched)).toBe("other");
      } finally {
        page.unmount();
      }
    }
  );

  /** A delayed notification must leave the pins and reads of a later connection alone. */
  it("discards replacements from earlier sessions and releases the listener on unmount", async () => {
    const page = watch();
    const send = (session_id: string) => {
      for (const listener of replacements)
        listener({ payload: { context: "prod", session_id } });
    };
    expect(replacements.size).toBe(1);
    send("prod-0");
    page.unmount();
    await Promise.resolve();
    expect(replacements.size).toBe(0);
    send("prod-1");
    expect(entriesChanged).not.toHaveBeenCalled();
    expect(reconnects).not.toHaveBeenCalled();
    expect(nameIsAnotherCluster).not.toHaveBeenCalled();
  });

  /** After a missed change a released name cannot share a pending response with its new owner. */
  it("retires the released cluster's pending read without duplicating a held client's request", async () => {
    const page = watch();
    const settle: Array<(answer: string) => void> = [];
    const read = inFlightOnce(
      () => new Promise<string>((resolve) => settle.push(resolve))
    );
    reconnects.mockResolvedValueOnce({ stale: [], revision: 1 });
    try {
      held.currentContext = "released";
      const previous = read();
      held.currentContext = "prod";
      const current = read();
      for (const lag of lagged) lag(1, 0);
      await waitFor(() => expect(entriesChanged).toHaveBeenCalledOnce());
      expect.soft(read()).toBe(current);
      held.currentContext = "released";
      expect(read()).not.toBe(previous);
    } finally {
      held.currentContext = "prod";
      settle.forEach((resolve) => resolve("finished"));
      page.unmount();
    }
  });

  /** A missed notice can concern a released name, leaving the held client and its write log intact. */
  it("keeps the checked client's write log while forgetting a released name on a lost change", async () => {
    const page = watch();
    oldFailure();
    const [old] = useWriteLog.getState().records;
    useWriteLog.setState({
      records: [old, { ...old, id: 2, context: "prod" }],
    });
    reconnects.mockResolvedValueOnce({ stale: [], revision: 1 });
    try {
      for (const lag of lagged) lag(1, 0);
      await waitFor(() => expect(entriesChanged).toHaveBeenCalledOnce());
      expect(
        useWriteLog.getState().records.map((record) => record.context)
      ).toEqual(["prod"]);
    } finally {
      page.unmount();
    }
  });

  /** An early reload may repopulate the source cache before the lost revision becomes known. */
  it("discards a source read before the reconnect check discovers a missed revision", async () => {
    const client = new QueryClient();
    const page = watch(client);
    reconnects.mockImplementationOnce(async () => {
      client.setQueryData(queryKeys.kubeconfigSource(), { path: "/previous" });
      return { stale: [], revision: 1 };
    });
    try {
      for (const lag of lagged) lag(1, 0);
      await waitFor(() => expect(entriesChanged).toHaveBeenCalledOnce());
      expect(client.getQueryData(queryKeys.kubeconfigSource())).toBeUndefined();
    } finally {
      page.unmount();
    }
  });

  /** A closed tab can still own a write log under a name lost in a missed notice. */
  it.each([true, false])(
    "forgets a released cluster after a lost change with held sessions = %s",
    async (hasSessions) => {
      const page = watch();
      oldFailure();
      if (!hasSessions) {
        held.currentContext = null;
        held.live = [];
      }
      try {
        reconnects.mockResolvedValueOnce({ stale: [], revision: 1 });
        for (const lag of lagged) lag(1, 0);
        await waitFor(() => expect(entriesChanged).toHaveBeenCalledOnce());
        expect.soft(useWriteLog.getState().records).toHaveLength(0);
        expect
          .soft(reconnects)
          .toHaveBeenCalledExactlyOnceWith(hasSessions ? ["prod", "dev"] : []);
        expect(entriesChanged).toHaveBeenCalledExactlyOnceWith([]);
      } finally {
        held.currentContext = "prod";
        held.live = ["prod", "dev"];
        page.unmount();
      }
    }
  );

  /** Watch traffic alone is no reason to drop records or stop ongoing work. */
  it("keeps the write log on ordinary lag and ignores a delayed revision already recovered", async () => {
    const page = watch();
    try {
      reconnects.mockResolvedValue({ stale: [], revision: 2 });
      for (const lag of lagged) lag(5, 0);
      await waitFor(() => expect(entriesChanged).toHaveBeenCalledOnce());
      oldFailure();
      namesRebound.mockClear();
      await act(async () => {
        for (const handler of heard)
          handler({ payload: { changed: ["released"], revision: 1 } });
      });
      const count = entriesChanged.mock.calls.length;
      for (const lag of lagged) lag(5, 0);
      await waitFor(() =>
        expect(entriesChanged.mock.calls.length).toBeGreaterThan(count)
      );
      expect(useWriteLog.getState().records[0]?.said).toBe("old cluster");
      expect(namesRebound).not.toHaveBeenCalled();
    } finally {
      page.unmount();
    }
  });

  /** An event naming a different cluster can be the first evidence that an earlier notice was lost. */
  it("also checks held clients when a notice skips a revision", async () => {
    const page = watch();
    try {
      reconnects.mockResolvedValueOnce({ stale: ["prod"], revision: 2 });
      await act(async () => {
        for (const handler of heard)
          handler({ payload: { changed: ["dev"], revision: 2 } });
      });
      expect(new Set(reconnects.mock.calls[0]?.[0])).toEqual(
        new Set(["prod", "dev"])
      );
      expect(entriesChanged).toHaveBeenCalledExactlyOnceWith(["prod"]);
    } finally {
      page.unmount();
    }
  });

  /** While a narrow check is retrying, a second change can affect any held connection. */
  it("recovers a newer revision found by retry and checks the other held names", async () => {
    const page = watch();
    reconnects
      .mockRejectedValueOnce(new Error("not available"))
      .mockResolvedValueOnce({ stale: [], revision: 2 })
      .mockResolvedValueOnce({ stale: ["dev"], revision: 2 });
    vi.useFakeTimers();
    try {
      await act(async () => {
        for (const handler of heard)
          handler({ payload: { changed: ["prod"], revision: 1 } });
      });
      oldFailure();
      await act(async () => vi.advanceTimersByTimeAsync(2000).then(() => {}));
      expect(useWriteLog.getState().records).toHaveLength(0);
      expect(reconnects).toHaveBeenLastCalledWith(["prod", "dev"]);
      expect(entriesChanged).toHaveBeenCalledExactlyOnceWith(["dev"]);
    } finally {
      vi.useRealTimers();
      page.unmount();
    }
  });

  /** The bridge cannot replay a kubeconfig notice lost behind a burst of watch events. */
  it("checks active and held contexts after the bridge loses events", async () => {
    const client = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    reconnects
      .mockClear()
      .mockResolvedValueOnce({ stale: ["dev"], revision: 1 });
    entriesChanged.mockClear();
    const page = renderHook(() => useWatchForKubeconfig(), { wrapper });
    try {
      await act(async () => {
        for (const lag of lagged) lag(1, 0);
      });
      await waitFor(() =>
        expect(reconnects).toHaveBeenCalledExactlyOnceWith(["prod", "dev"])
      );
      expect(entriesChanged).toHaveBeenCalledExactlyOnceWith(["dev"]);
    } finally {
      page.unmount();
      reconnects.mockReset();
    }
  });

  /** A delayed notification can describe the very entry an in-flight sign-in already chose. */
  it("retires the old name without tearing down the new login", async () => {
    const client = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    renderHook(() => useWatchForKubeconfig(), { wrapper });
    reconnects
      .mockImplementationOnce(async () => {
        attempt++;
        return { stale: ["prod"], revision: 1 };
      })
      .mockResolvedValueOnce({ stale: [], revision: 1 });
    entriesChanged.mockClear();
    namesRebound.mockClear();
    await act(async () => {
      for (const handler of heard)
        handler({ payload: { changed: ["prod"], revision: 1 } });
    });
    expect(namesRebound).toHaveBeenCalledOnce();
    expect(reconnects).toHaveBeenCalledTimes(2);
    expect(entriesChanged).toHaveBeenCalledExactlyOnceWith([]);
  });

  /** A manifest saved under the previous cluster's name is unsafe as soon as the event arrives. */
  it("retires old approvals immediately while the reconnect check is pending", async () => {
    const client = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    renderHook(() => useWatchForKubeconfig(), { wrapper });
    let finish!: (changed: string[]) => void;
    const pending = new Promise<string[]>((resolve) => {
      finish = resolve;
    });
    reconnects.mockReturnValueOnce(
      pending.then((stale) => ({ stale, revision: 1 }))
    );
    entriesChanged.mockClear();
    namesRebound.mockClear();
    for (const handler of heard)
      handler({ payload: { changed: ["prod"], revision: 1 } });
    expect(namesRebound).toHaveBeenCalledOnce();
    expect(entriesChanged).not.toHaveBeenCalled();
    await act(async () => {
      finish(["prod"]);
      await pending;
    });
    expect(entriesChanged).toHaveBeenCalledExactlyOnceWith(["prod"]);
    expect(namesRebound).toHaveBeenCalledOnce();
  });

  /** A newer answer about B returning to A cannot be overtaken by the old A-to-B answer. */
  it("checks overlapping notices together and ignores the earlier late answer", async () => {
    const client = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    renderHook(() => useWatchForKubeconfig(), { wrapper });
    let finish!: (changed: string[]) => void;
    const pending = new Promise<string[]>((resolve) => {
      finish = resolve;
    });
    reconnects
      .mockReset()
      .mockReturnValueOnce(pending.then((stale) => ({ stale, revision: 1 })))
      .mockResolvedValueOnce({ stale: ["dev"], revision: 2 });
    entriesChanged.mockClear();
    namesRebound.mockClear();
    for (const handler of heard)
      handler({ payload: { changed: ["prod", "dev"], revision: 1 } });
    await act(async () => {
      for (const handler of heard)
        handler({ payload: { changed: ["prod"], revision: 2 } });
    });
    await act(async () => {
      finish(["prod", "dev"]);
      await pending;
    });
    expect(namesRebound).toHaveBeenCalledTimes(2);
    expect.soft(reconnects).toHaveBeenLastCalledWith(["prod", "dev"]);
    expect(entriesChanged).toHaveBeenCalledExactlyOnceWith(["dev"]);
  });

  /** Losing the check cannot turn a known change into an unchanged cluster. */
  it("keeps the original notice if the session check fails", async () => {
    const client = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    renderHook(() => useWatchForKubeconfig(), { wrapper });
    reconnects
      .mockReset()
      .mockRejectedValueOnce(new Error("not available"))
      .mockResolvedValueOnce({ stale: ["old"], revision: 1 });
    entriesChanged.mockClear();
    vi.useFakeTimers();
    try {
      await act(async () => {
        for (const handler of heard)
          handler({ payload: { changed: ["old"], revision: 1 } });
      });
      expect(reconnects).toHaveBeenCalledExactlyOnceWith(["old"]);
      expect(entriesChanged).not.toHaveBeenCalled();
      await act(async () => vi.advanceTimersByTimeAsync(2000).then(() => {}));
      expect(reconnects).toHaveBeenCalledTimes(2);
      expect(reconnects).toHaveBeenLastCalledWith(["old"]);
      expect(entriesChanged).toHaveBeenCalledExactlyOnceWith(["old"]);
    } finally {
      vi.useRealTimers();
    }
  });

  /** Settings must let go of a previously cached source even while it is closed. */
  it("discards the files shown before a context entry changed", async () => {
    const client = new QueryClient();
    client.setQueryData(queryKeys.kubeconfigSource(), { path: "/old" });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    renderHook(() => useWatchForKubeconfig(), { wrapper });
    await vi.waitFor(() => expect(heard.size).toBe(1));
    for (const handler of heard)
      handler({ payload: { changed: ["prod"], revision: 1 } });
    expect(client.getQueryData(queryKeys.kubeconfigSource())).toBeUndefined();
  });

  /** A file move during the first read must not leave the old path cached indefinitely. */
  it.each([
    { target: "context list", key: queryKeys.contexts() },
    { target: "Settings", key: queryKeys.kubeconfigSource() },
    { target: "the pinned list", key: queryKeys.kubeconfigPaths() },
    { target: "kubectl", key: queryKeys.cliKubeconfig("prod", 1) },
    { target: "cloud login", key: queryKeys.cloudLoginTarget("prod") },
  ])(
    "discards a late first answer for $target even when no context was renamed",
    async ({ key }) => {
      const client = new QueryClient();
      const wrapper = ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      );
      let answer!: (value: string) => void;
      const pending = new Promise<string>((resolve) => {
        answer = resolve;
      });
      const read = vi.fn(async () => "/new").mockReturnValueOnce(pending);
      const { result } = renderHook(
        () => {
          useWatchForKubeconfig();
          return useQuery({
            queryKey: key,
            queryFn: read,
            staleTime: Infinity,
          });
        },
        { wrapper }
      );
      expect(read).toHaveBeenCalledTimes(1);
      await act(async () => {
        for (const handler of heard)
          handler({ payload: { changed: [], revision: 0 } });
        answer("/old");
        await pending;
      });
      await waitFor(() => expect(result.current.data).toBe("/new"));
    }
  );
});
