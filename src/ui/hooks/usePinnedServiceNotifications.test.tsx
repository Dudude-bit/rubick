import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const live = vi.hoisted(() => ({
  result: { data: [] as Array<unknown> },
}));
const notifyMock = vi.hoisted(() =>
  vi.fn(async (_notice: unknown) => "delivered" as const)
);

vi.mock("@/hooks/useLiveQuery", () => ({
  useLiveQueries: () => live.result,
}));
vi.mock("@/hooks/useGatewayApi", () => ({
  useGatewayApi: () => ({ data: null }),
}));
vi.mock("@/lib/notify", () => ({ notify: notifyMock }));

import type { ResourceConnections } from "@/generated/types";
import { useClusterStore } from "@/stores/clusterStore";
import { usePinnedServicesStore } from "@/stores/pinnedServicesStore";
import { usePinnedServiceNotificationsStore } from "@/stores/pinnedServiceNotificationsStore";
import { usePinnedServiceNotifications } from "./usePinnedServiceNotifications";

const pin = {
  context: "prod",
  kind: "Deployment",
  namespace: "shop",
  name: "payments",
  pinnedAt: 1,
};

function connections(readyReplicas: number): ResourceConnections {
  return {
    subject: {
      kind: "Deployment",
      name: "payments",
      namespace: "shop",
      existence: "present",
      facts: {
        kind: "workload",
        replicas: 2,
        readyReplicas,
        rollout: null,
        revision: null,
        current: null,
      },
    },
    edges: [],
    published: [],
    stops: [],
    notLookedAt: [],
  } as unknown as ResourceConnections;
}

beforeEach(() => {
  live.result = { data: [{ data: connections(2), error: null }] };
  notifyMock.mockClear();
  useClusterStore.setState({ currentContext: "prod", isConnected: true });
  usePinnedServicesStore.setState({ pins: [pin] });
  usePinnedServiceNotificationsStore.setState({
    all: true,
    overrides: {},
    states: {},
  });
});

describe("pinned service notification monitor", () => {
  it("notifies once when the live read changes from healthy to broken", () => {
    const hook = renderHook(() => usePinnedServiceNotifications());

    live.result = { data: [{ data: connections(0), error: null }] };
    act(() => hook.rerender());
    act(() => hook.rerender());

    expect(notifyMock).toHaveBeenCalledOnce();
    expect(notifyMock.mock.calls[0]?.[0]).toMatchObject({
      title: expect.stringContaining("payments"),
    });
  });

  it("does not notify when the refresh could not be read", () => {
    const hook = renderHook(() => usePinnedServiceNotifications());

    live.result = { data: [{ data: undefined, error: new Error("403") }] };
    act(() => hook.rerender());

    expect(notifyMock).not.toHaveBeenCalled();
  });
});
