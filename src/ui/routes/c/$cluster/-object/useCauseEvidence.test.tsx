import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vite-plus/test";
import type { ReactNode } from "react";
import type { PodCause } from "@/generated/types";
import { commands } from "@/lib/commands";
import { useCauseWarnings } from "./useCauseEvidence";

vi.mock("@/lib/commands", () => ({
  commands: { getPodSetupWarnings: vi.fn() },
}));

/** An empty warning list applies only as long as the most recent check succeeded. */
it.each([
  ["PERMISSION_DENIED", "refused"],
  ["NO_ANSWER", "failed"],
])(
  "does not treat cached silence as an answer after %s",
  async (code, says) => {
    const read = vi.mocked(commands.getPodSetupWarnings);
    read
      .mockReset()
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce({
        code,
        message: "could not read the pod's events",
      })
      .mockResolvedValue([]);
    const cause: PodCause = {
      says: "creating",
      uid: "uid-one",
      sandbox: null,
      since: null,
      kubelet: { says: "notRead" },
    };
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const { result, unmount } = renderHook(
      () => useCauseWarnings("shop", cause),
      {
        wrapper: ({ children }: { children: ReactNode }) => (
          <QueryClientProvider client={client}>{children}</QueryClientProvider>
        ),
      }
    );
    await waitFor(() =>
      expect(result.current).toMatchObject({
        kubelet: { says: "read", warnings: [] },
      })
    );
    await act(async () => client.refetchQueries());
    await waitFor(() =>
      expect(result.current).toMatchObject({ kubelet: { says } })
    );
    await act(async () => client.refetchQueries());
    await waitFor(() =>
      expect(result.current).toMatchObject({
        kubelet: { says: "read", warnings: [] },
      })
    );
    expect(read).toHaveBeenCalledTimes(3);
    unmount();
    client.clear();
  }
);
