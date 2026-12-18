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
  binding: "original",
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

  /** A CLI failure and a restored network do not prove a new sign-in. */
  it.each([true, false])(
    "keeps checking after an inconclusive answer without resuming the old session (browser %s)",
    async (browser) => {
      probe.mockResolvedValueOnce("unknown").mockResolvedValue("ready");
      const { result } = renderHook(() =>
        useCloudLoginCheck("prod", target, browser)
      );
      if (browser) await advance(0);
      else await act(async () => result.current.watch());
      expect(result.current.status).toBe("unknown");
      await advance(5000);
      expect(probe).toHaveBeenCalledTimes(2);
      expect(probe).toHaveBeenLastCalledWith("prod", target, false);
      expect(result.current.status).toBe("existing");
      expect(useClusterStore.getState().connect).not.toHaveBeenCalled();
    }
  );

  /** A lost check breaks the evidence that the CLI has just switched accounts. */
  it("requires another confirmation after a gap in the browser checks", async () => {
    probe
      .mockResolvedValueOnce("waiting")
      .mockResolvedValueOnce("unknown")
      .mockResolvedValue("ready");
    const { result } = renderHook(() =>
      useCloudLoginCheck("prod", target, true)
    );
    await advance(10000);
    expect(result.current.status).toBe("existing");
    expect(probe).toHaveBeenLastCalledWith("prod", target, false);
  });

  /** A dropped IPC answer cannot establish that the cloud tool is missing. */
  it("retries a failed check without declaring the CLI unavailable", async () => {
    probe
      .mockRejectedValueOnce(new Error("No answer"))
      .mockResolvedValue("ready");
    const { result } = renderHook(() =>
      useCloudLoginCheck("prod", target, true)
    );
    await advance(0);
    expect(result.current.status).toBe("unknown");
    await advance(5000);
    expect(result.current.status).toBe("existing");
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
