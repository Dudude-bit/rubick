import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const ran = vi.hoisted(() => ({ selects: 0, joins: 0 }));

vi.mock("./cilium/data", async (original) => {
  const real = await original<typeof import("./cilium/data")>();
  return {
    ...real,
    countUnrestricted: (
      picture: Parameters<typeof real.countUnrestricted>[0]
    ) => {
      ran.selects += 1;
      return real.countUnrestricted(picture);
    },
  };
});

vi.mock("./cilium/coverage", async (original) => {
  const real = await original<typeof import("./cilium/coverage")>();
  return {
    ...real,
    coverageOf: (...args: Parameters<typeof real.coverageOf>) => {
      ran.joins += 1;
      return real.coverageOf(...args);
    },
  };
});

vi.mock("@/lib/commands", () => ({
  commands: {
    detectInClusterExtensions: vi.fn(async () => [
      { id: "cilium", installed: true, version: "1.20.1" },
    ]),
    getPrometheusConnection: vi.fn(async () => null),
    getLokiConnection: vi.fn(async () => null),
    checkListAccess: vi.fn(async () => []),
    listNetworkPoliciesIn: vi.fn(async () => ({ rows: [], unread: [] })),
    listCustomResources: vi.fn(async (crd: string) =>
      crd.startsWith("ciliumendpoints.")
        ? [
            {
              name: "api",
              namespace: "shop",
              kind: "CiliumEndpoint",
              spec: null,
              status: { identity: { id: 1, labels: ["k8s:app=api"] } },
            },
          ]
        : []
    ),
  },
}));

import { commands } from "@/lib/commands";
import { queryKeys } from "@/lib/query-keys";
import { usePicture } from "./cilium/data";
import { credentialsRenewed } from "@/lib/credentials";
import { useClusterStore } from "@/stores/clusterStore";
import { useIntegrationPages, useIntegrations } from "./index";
import { useOperatorWrites } from "./operator-writes";
import { CLUSTERS_CRD, CLUSTERS_KEY, useClusters } from "./scylla/data";

describe("the number beside a vendor's row", () => {
  let client: QueryClient;
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );

  beforeEach(() => {
    ran.selects = 0;
    ran.joins = 0;
    client = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: Infinity } },
    });
    useClusterStore.setState({ currentContext: "prod-eu", isConnected: true });
  });

  /** The count and the page share a request, even with a fresh Deployment named cilium/picture. */
  it("shares the actual picture with the page without reading the matching Deployment", async () => {
    useClusterStore.setState({ currentContext: "deployment" });
    const detail = queryKeys.detail("Deployment", "cilium", "picture");
    const workload = { name: "picture", namespace: "cilium" };
    client.setQueryData(detail, workload);
    const policies = vi.mocked(commands.listNetworkPoliciesIn);
    policies.mockClear();
    await settled();
    const page = renderHook(usePicture, { wrapper });
    expect(page.result.current.data?.endpoints).toHaveLength(1);
    expect(client.getQueryData(detail)).toBe(workload);
    expect(policies).toHaveBeenCalledOnce();
  });

  async function settled() {
    const hook = renderHook(() => useIntegrationPages(), { wrapper });
    await waitFor(() =>
      expect(
        hook.result.current.pages.find((page) => page.id === "cilium")?.count
      ).toBe(1)
    );
    return hook;
  }

  /** The catalogue may keep its own answer for a minute, even after the operator has just accepted a change. */
  it("refreshes the saved catalogue facts for the operator that completed a change", async () => {
    vi.mocked(commands.detectInClusterExtensions).mockResolvedValueOnce([
      { id: "scylla", installed: true, version: null },
      { id: "cloudnativepg", installed: true, version: null },
    ]);
    const catalogue = () =>
      renderHook(
        () =>
          useIntegrations()
            .statuses.filter(({ installed }) => installed)
            .map(({ facts }) => facts.state),
        { wrapper }
      );
    const first = catalogue();
    await waitFor(() =>
      expect(first.result.current).toEqual(["ready", "ready"])
    );
    first.unmount();
    const page = renderHook(
      () => useOperatorWrites(useClusters(), CLUSTERS_KEY),
      { wrapper }
    );
    await waitFor(() => expect(page.result.current.known).toBe(true));
    const finish = page.result.current.succeeded;
    page.unmount();
    await act(() => finish("Upgrade"));
    const list = vi.mocked(commands.listCustomResources);
    list.mockClear();
    const next = catalogue();
    await waitFor(() =>
      expect(next.result.current).toEqual(["ready", "ready"])
    );
    expect(list.mock.calls.map(([crd]) => crd)).toEqual([CLUSTERS_CRD]);
  });

  /** A closed catalogue has no active observer to refetch a request that predates the write. */
  it("discards a late catalogue read that started before the operator write", async () => {
    vi.mocked(commands.detectInClusterExtensions).mockResolvedValueOnce([
      { id: "scylla", installed: true, version: null },
    ]);
    const list = vi.mocked(commands.listCustomResources);
    let resolve!: () => void;
    list.mockImplementationOnce(
      () =>
        new Promise((yes) => {
          resolve = () => yes([]);
        })
    );
    const first = renderHook(() => useIntegrations(), { wrapper });
    await waitFor(() => expect(resolve).toBeDefined());
    first.unmount();
    const page = renderHook(
      () => useOperatorWrites(useClusters(), CLUSTERS_KEY),
      { wrapper }
    );
    await waitFor(() => expect(page.result.current.known).toBe(true));
    await act(() => page.result.current.succeeded("Upgrade"));
    await act(async () => resolve());
    list.mockClear();
    const next = renderHook(() => useIntegrations(), { wrapper });
    await waitFor(() =>
      expect(
        next.result.current.statuses.find(
          ({ vendor }) => vendor.id === "scylla"
        )?.facts.state
      ).toBe("ready")
    );
    expect(list.mock.calls.map(([crd]) => crd)).toEqual([CLUSTERS_CRD]);
  });

  /** React Query retains the last successful list when the operator's next read is refused. */
  it("withdraws a stale count and tone after a refused refresh until a real answer arrives", async () => {
    vi.mocked(commands.detectInClusterExtensions).mockResolvedValueOnce([
      { id: "scylla", installed: true, version: null },
    ]);
    const queryKey = queryKeys.integrationData("prod-eu", ...CLUSTERS_KEY);
    client.setQueryDefaults(queryKey, { retry: 1, retryDelay: 0 });
    const { result } = renderHook(
      () => useIntegrationPages().pages.find(({ id }) => id === "scylla"),
      { wrapper }
    );
    await waitFor(() =>
      expect(result.current).toMatchObject({ count: 0, tone: null })
    );
    const denied = Object.assign(new Error("Cluster read refused"), {
      code: "PERMISSION_DENIED",
    });
    let refuse!: () => void;
    vi.mocked(commands.listCustomResources)
      .mockRejectedValueOnce(denied)
      .mockImplementationOnce(
        () =>
          new Promise((_, reject) => {
            refuse = () => reject(denied);
          })
      );
    const refreshing = client.refetchQueries({ queryKey });
    await waitFor(() => expect(refuse).toBeDefined());
    try {
      await waitFor(() =>
        expect(result.current).toMatchObject({ count: null, tone: "unchecked" })
      );
    } finally {
      refuse();
      await refreshing;
    }
    await waitFor(() =>
      expect(result.current).toMatchObject({ count: null, tone: "unchecked" })
    );
    await act(() => client.refetchQueries({ queryKey }));
    await waitFor(() =>
      expect(result.current).toMatchObject({ count: 0, tone: null })
    );
  });

  /**
   * The `select` was an arrow made per render, and React Query runs a new
   * function again: every sidebar render re-read every vendor's payload,
   * which for Cilium is the endpoint × policy join, over 100 ms at 5000 pods.
   * Fails if the select stops being the same function between renders.
   */
  it("is not worked out again when the sidebar only renders again", async () => {
    const { rerender } = await settled();
    const before = { ...ran };
    for (let at = 0; at < 5; at += 1) rerender();
    expect(ran).toEqual(before);
  });

  /**
   * The count and its dot each ran the whole join for themselves. Fails if
   * one picture is joined more than once.
   */
  it("joins Cilium's endpoints and policies once for the number and its dot", async () => {
    await settled();
    expect(ran.joins).toBe(1);
  });

  /**
   * A vendor page the reader may not list is marked in the sidebar. Every
   * credential renewal asks the gate again, and with nothing held meanwhile
   * the mark went out until the review answered. Fails if a refused vendor
   * row loses its mark while the same gate is out again.
   */
  it("keeps a refused vendor row marked while its gate is asked again after a renewal", async () => {
    const gate = vi.mocked(commands.checkListAccess);
    gate.mockImplementation(async (queries) =>
      queries.map((query) => ({ resource: query.resource, allowed: false }))
    );
    const { result } = renderHook(() => useIntegrationPages(), { wrapper });
    const cilium = () =>
      result.current.pages.find((page) => page.id === "cilium");
    await waitFor(() => expect(cilium()?.forbidden).toBe(true));

    const asked = gate.mock.calls.length;
    gate.mockImplementation(() => new Promise(() => {}));
    act(() => credentialsRenewed());
    await waitFor(() => expect(gate.mock.calls.length).toBeGreaterThan(asked));
    expect(cilium()?.forbidden).toBe(true);
    gate.mockImplementation(async () => []);
  });
});
