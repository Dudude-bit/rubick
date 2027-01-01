import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { useCapabilityProviders } from "@/integrations";
import { useLiveQuery } from "@/hooks/useLiveQuery";
import { useClusterStore } from "@/stores/clusterStore";
import type { WorkloadScaleStory } from "@/integrations";
import { useWorkloadScaler } from "./useWorkloadScaler";

vi.mock("@/integrations", async () => {
  const actual =
    await vi.importActual<typeof import("@/integrations")>("@/integrations");
  return { ...actual, useCapabilityProviders: vi.fn() };
});
vi.mock("@/hooks/useLiveQuery", () => ({ useLiveQuery: vi.fn() }));

const story: WorkloadScaleStory = {
  sourceKind: "ScaledObject",
  sourceName: "payments-scaler",
  sourceNamespace: "shop",
  sourceCrd: "scaledobjects.keda.sh",
  hpaApplicable: true,
  targetKind: "Deployment",
  targetName: "payments",
  targetApiVersion: null,
  paused: false,
  conditions: [
    {
      type: "Ready",
      status: "True",
      reason: null,
      message: null,
      lastTransitionTime: null,
    },
  ],
  triggers: [],
  authenticationRefs: [],
  lastActiveTime: null,
  hpaName: null,
  hpaUnread: false,
  hpa: null,
};

function liveResult(over: Record<string, unknown> = {}) {
  return { data: [], error: null, isPending: false, ...over };
}

beforeEach(() => {
  vi.clearAllMocks();
  useClusterStore.setState({ currentContext: "test" });
  vi.mocked(useCapabilityProviders).mockReturnValue({
    providers: [],
    unknown: false,
    scan: { data: [], error: null },
  } as never);
  vi.mocked(useLiveQuery).mockReturnValue(liveResult() as never);
});

describe("useWorkloadScaler", () => {
  /** A cluster with no detected provider keeps ordinary workload pages unchanged. */
  it("reports an absent capability without a pending read", () => {
    const { result } = renderHook(() =>
      useWorkloadScaler("Deployment", "shop", "payments")
    );
    expect(result.current).toEqual({
      available: false,
      pending: false,
      unread: false,
      stories: [],
      error: null,
    });
  });

  /** Detection in flight is visible as loading, while a completed empty scan remains absent. */
  it("keeps detection pending separate from confirmed absence", () => {
    vi.mocked(useCapabilityProviders).mockReturnValue({
      providers: [],
      unknown: false,
      scan: { data: undefined, error: null, isPending: true },
    } as never);
    const { result } = renderHook(() =>
      useWorkloadScaler("Deployment", "shop", "payments")
    );
    expect(result.current.available).toBe(true);
    expect(result.current.pending).toBe(true);
  });

  /** Detection refusal is distinct from a confirmed empty provider answer. */
  it("keeps detection unread", () => {
    vi.mocked(useCapabilityProviders).mockReturnValue({
      providers: [],
      unknown: true,
      scan: { data: [{ id: "keda", installed: null }], error: null },
    } as never);
    const { result } = renderHook(() =>
      useWorkloadScaler("Deployment", "shop", "payments")
    );
    expect(result.current.available).toBe(true);
    expect(result.current.unread).toBe(true);
  });

  /** A failed installed-state scan remains unread even when detection says no provider is installed. */
  it("keeps an installed false scan error unread", () => {
    vi.mocked(useCapabilityProviders).mockReturnValue({
      providers: [],
      unknown: false,
      scan: {
        data: [{ id: "keda", installed: false }],
        error: new Error("scan unavailable"),
      },
    } as never);
    const { result } = renderHook(() =>
      useWorkloadScaler("Deployment", "shop", "payments")
    );
    expect(result.current.available).toBe(true);
    expect(result.current.unread).toBe(true);
    expect(result.current.error?.message).toBe("scan unavailable");
  });

  /** A provider error remains visible, and two provider stories remain two stories. */
  it("returns stories and preserves a refused read", () => {
    const supplier = vi.fn();
    vi.mocked(useCapabilityProviders).mockReturnValue({
      providers: [{ id: "keda", capability: supplier }],
      unknown: false,
      scan: { data: [{ id: "keda", installed: true }], error: null },
    } as never);
    vi.mocked(useLiveQuery).mockReturnValue(
      liveResult({
        data: [story, { ...story, sourceName: "payments-scaler-b" }],
        error: new Error("forbidden"),
      }) as never
    );
    const { result: hookResult } = renderHook(() =>
      useWorkloadScaler("Deployment", "shop", "payments")
    );
    expect(hookResult.current.stories).toHaveLength(2);
    expect(hookResult.current.error?.message).toBe("forbidden");
    expect(vi.mocked(useLiveQuery).mock.calls[0]?.[0]).toMatchObject({
      refresh: "resourceList",
    });
  });
});
