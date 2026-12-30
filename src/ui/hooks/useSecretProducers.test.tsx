import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type { SecretProducer } from "@/integrations";
import { useCapabilityProviders } from "@/integrations";
import { useClusterStore } from "@/stores/clusterStore";

import { useSecretProducers } from "./useSecretProducers";

vi.mock("@/integrations", async () => {
  const actual =
    await vi.importActual<typeof import("@/integrations")>("@/integrations");
  return {
    ...actual,
    useCapabilityProviders: vi.fn(),
  };
});

const producer = (name: string): SecretProducer => ({
  name,
  namespace: "shop",
  targetName: "payments",
  storeName: "vault",
  storeKind: "SecretStore",
  ready: {
    status: "False",
    reason: "SecretSyncedError",
    message: "remote key missing",
    lastTransitionTime: null,
  },
  refreshTime: null,
  creationPolicy: "Owner",
  store: {
    name: "vault",
    kind: "SecretStore",
    namespace: "shop",
    provider: "vault",
    ready: null,
  },
});

function wrapper({ children }: { children: ReactNode }) {
  return (
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      {children}
    </QueryClientProvider>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  useClusterStore.setState({ currentContext: "test" });
  vi.mocked(useCapabilityProviders).mockReturnValue({
    providers: [],
    unknown: false,
    scan: { data: [], error: null },
  } as never);
});

describe("useSecretProducers", () => {
  /** Without the operator capability the Secret page remains exactly its core answer. */
  it("reports an absent capability without issuing a query", () => {
    const { result } = renderHook(
      () => useSecretProducers("shop", "payments"),
      { wrapper }
    );
    expect(result.current).toEqual({
      available: false,
      producers: [],
      error: null,
      pending: false,
      unread: false,
    });
  });

  /** Several suppliers must remain several records, not a first-wins answer. */
  it("keeps multiple producers and their metadata", async () => {
    const first = vi.fn().mockResolvedValue([producer("one")]);
    const second = vi.fn().mockResolvedValue([producer("two")]);
    vi.mocked(useCapabilityProviders).mockReturnValue({
      providers: [
        { id: "external-secrets", capability: first },
        { id: "external-secrets-copy", capability: second },
      ],
      unknown: false,
      scan: {
        data: [{ id: "external-secrets", installed: true }],
        error: null,
      },
    } as never);
    const { result } = renderHook(
      () => useSecretProducers("shop", "payments"),
      { wrapper }
    );
    await waitFor(() => expect(result.current.producers).toHaveLength(2));
    expect(result.current.available).toBe(true);
    expect(result.current.producers.map((item) => item.name)).toEqual([
      "one",
      "two",
    ]);
    expect(result.current.producers[0]?.ready?.message).toBe(
      "remote key missing"
    );
  });

  /** A refused producer read must remain an error, never an unmanaged Secret. */
  it("preserves a producer read failure", async () => {
    const refused = new Error("forbidden");
    const supplier = vi.fn().mockRejectedValue(refused);
    vi.mocked(useCapabilityProviders).mockReturnValue({
      providers: [{ id: "external-secrets", capability: supplier }],
      unknown: false,
      scan: {
        data: [{ id: "external-secrets", installed: true }],
        error: null,
      },
    } as never);
    const { result } = renderHook(
      () => useSecretProducers("shop", "payments"),
      { wrapper }
    );
    await waitFor(() => expect(result.current.error).toBe(refused));
    expect(result.current.producers).toEqual([]);
  });

  /** A detection refusal must stay visible instead of becoming absent. */
  it("reports an unread capability scan", () => {
    vi.mocked(useCapabilityProviders).mockReturnValue({
      providers: [],
      unknown: true,
      scan: {
        data: [{ id: "external-secrets", installed: null }],
        error: null,
      },
    } as never);
    const { result } = renderHook(
      () => useSecretProducers("shop", "payments"),
      { wrapper }
    );
    expect(result.current).toMatchObject({
      available: true,
      unread: true,
      producers: [],
    });
  });

  /** A first producer read is not an answered empty list. */
  it("keeps the first producer read pending", () => {
    const supplier = vi.fn().mockReturnValue(new Promise(() => {}));
    vi.mocked(useCapabilityProviders).mockReturnValue({
      providers: [{ id: "external-secrets", capability: supplier }],
      unknown: false,
      scan: {
        data: [{ id: "external-secrets", installed: true }],
        error: null,
      },
    } as never);
    const { result } = renderHook(
      () => useSecretProducers("shop", "payments"),
      { wrapper }
    );
    expect(result.current.pending).toBe(true);
    expect(result.current.producers).toEqual([]);
  });
});
