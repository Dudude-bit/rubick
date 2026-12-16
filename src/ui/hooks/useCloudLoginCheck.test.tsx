import { act, renderHook } from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import { commands } from "@/lib/commands";
import { useClusterStore } from "@/stores/clusterStore";
import { useCloudLoginCheck } from "./useCloudLoginCheck";

vi.mock("@/lib/commands", () => ({
  commands: { checkCloudLogin: vi.fn() },
}));

const probe = vi.mocked(commands.checkCloudLogin);
const target = {
  provider: "google",
  identity: "ops@example.org",
  configuration: "work",
  project: "shop",
} as const;
const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

describe("checking a cloud sign-in", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    probe.mockReset().mockResolvedValue("waiting");
    vi.spyOn(useClusterStore.getState(), "connect").mockResolvedValue();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("resumes the original browser flow only when a new session appears", async () => {
    const { result } = renderHook(() =>
      useCloudLoginCheck("prod", target, true)
    );
    await advance(0);
    expect(probe).toHaveBeenCalledExactlyOnceWith("prod", target, false);
    expect(result.current.status).toBe("waiting");
    probe.mockResolvedValueOnce("ready");
    await advance(5000);
    expect(probe).toHaveBeenLastCalledWith("prod", target, true);
    expect(result.current.status).toBe("ready");
    await advance(10000);
    expect(probe).toHaveBeenCalledTimes(2);
    expect(useClusterStore.getState().connect).not.toHaveBeenCalled();
  });

  it("leaves an existing browser session alone until the user checks it", async () => {
    probe.mockResolvedValue("ready");
    const { result } = renderHook(() =>
      useCloudLoginCheck("prod", target, true)
    );
    await advance(15000);
    expect(probe).toHaveBeenCalledExactlyOnceWith("prod", target, false);
    expect(result.current.status).toBe("existing");
    await act(async () => result.current.checkNow());
    expect(probe).toHaveBeenLastCalledWith("prod", target, true);
    expect(result.current.status).toBe("ready");
  });

  it("does not mistake an active CLI session for completion of a copied login", async () => {
    probe.mockResolvedValue("ready");
    const { result } = renderHook(() =>
      useCloudLoginCheck("prod", target, false)
    );
    await act(async () => result.current.watch());
    await advance(15000);
    expect(useClusterStore.getState().connect).not.toHaveBeenCalled();
    expect(result.current.status).toBe("existing");
    await act(async () => result.current.checkNow());
    expect(useClusterStore.getState().connect).toHaveBeenCalledExactlyOnceWith(
      "prod",
      { login: target, alreadySignedIn: true }
    );
  });

  it("does not resume a stale context or leave a timer after dismissal", async () => {
    const { result, rerender, unmount } = renderHook(
      (context: string) => useCloudLoginCheck(context, target, false),
      { initialProps: "prod" }
    );
    const old = result.current;
    await act(async () => old.checkNow());
    rerender("dev");
    await act(async () => old.watch());
    await advance(5000);
    expect(probe).toHaveBeenCalledOnce();
    expect(result.current.status).toBe("idle");
    await act(async () => result.current.checkNow());
    unmount();
    await advance(15000);
    expect(probe).toHaveBeenCalledTimes(2);
    expect(probe).toHaveBeenLastCalledWith("dev", target, false);
  });

  it("waits for a slow response, retries timeouts and stops at five minutes", async () => {
    probe.mockResolvedValueOnce("timedOut");
    const { result, rerender } = renderHook(() =>
      useCloudLoginCheck("prod", target, false, () => {})
    );
    await act(async () => result.current.checkNow());
    expect(result.current.status).toBe("timedOut");
    rerender();
    await advance(5000);
    expect(result.current.status).toBe("waiting");
    await advance(295000);
    expect(result.current.status).toBe("stopped");
    const count = probe.mock.calls.length;
    await advance(10000);
    expect(probe).toHaveBeenCalledTimes(count);
    await act(async () => result.current.checkNow());
    expect(result.current.status).toBe("waiting");
  });

  it.each(["changed", "unavailable"] as const)(
    "stops polling when the CLI reports %s",
    async (failure) => {
      probe.mockResolvedValueOnce(failure);
      const { result } = renderHook(() =>
        useCloudLoginCheck("prod", target, true)
      );
      await advance(20000);
      expect(result.current.status).toBe(failure);
      expect(probe).toHaveBeenCalledOnce();
    }
  );
});
