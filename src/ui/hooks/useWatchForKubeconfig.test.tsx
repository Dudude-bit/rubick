import { describe, expect, it, vi } from "vite-plus/test";
import { act, renderHook, waitFor } from "@testing-library/react";
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query";
import type { ReactNode } from "react";

import { queryKeys } from "@/lib/query-keys";

type Heard = (event: { payload: { changed: string[] } }) => void;
const heard = new Set<Heard>();

vi.mock("@/lib/events", () => ({
  listenEvent: (_channel: string, handler: Heard) => {
    heard.add(handler);
    return Promise.resolve(() => heard.delete(handler));
  },
}));

vi.mock("@/stores/clusterStore", () => ({
  useClusterStore: {
    getState: () => ({ entriesChanged: () => Promise.resolve() }),
  },
}));

const { useWatchForKubeconfig } = await import("./useWatchForKubeconfig");

describe("the kubeconfig watcher in the window", () => {
  /** Settings must let go of a previously cached source even while it is closed. */
  it("discards the files shown before a context entry changed", async () => {
    const client = new QueryClient();
    client.setQueryData(queryKeys.kubeconfigSource(), { path: "/old" });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    renderHook(() => useWatchForKubeconfig(), { wrapper });
    await vi.waitFor(() => expect(heard.size).toBe(1));
    for (const handler of heard) handler({ payload: { changed: ["prod"] } });
    expect(client.getQueryData(queryKeys.kubeconfigSource())).toBeUndefined();
  });

  /** A file move during the first read must not leave the old path cached indefinitely. */
  it.each([
    { target: "context list", key: queryKeys.contexts() },
    { target: "Settings", key: queryKeys.kubeconfigSource() },
    { target: "the edited path", key: queryKeys.kubeconfigPath() },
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
        for (const handler of heard) handler({ payload: { changed: [] } });
        answer("/old");
        await pending;
      });
      await waitFor(() => expect(result.current.data).toBe("/new"));
    }
  );
});
