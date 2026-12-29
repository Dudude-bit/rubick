import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const live = vi.hoisted(() => ({
  result: { data: [] as Array<unknown> },
  options: undefined as
    | { queries: Array<{ queryKey: unknown[] }>; background?: boolean }
    | undefined,
}));
const notifyMock = vi.hoisted(() =>
  vi.fn(async (_notice: unknown) => "delivered" as const)
);

vi.mock("@/hooks/useLiveQuery", () => ({
  useLiveQueries: (options: typeof live.options) => {
    live.options = options;
    return live.result;
  },
}));
vi.mock("@/hooks/useGatewayApi", () => ({
  useGatewayApi: () => ({ data: null }),
}));
vi.mock("@/lib/notify", () => ({ notify: notifyMock }));

import type { ResourceConnections } from "@/generated/types";
import { named } from "@/lib/named";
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

function rolloutConnections(
  rollout: ResourceConnections["subject"] extends { facts: infer F }
    ? F extends { rollout: infer R }
      ? R
      : never
    : never
): ResourceConnections {
  return {
    ...connections(0),
    subject: {
      ...connections(0).subject,
      facts: {
        ...connections(0).subject.facts!,
        rollout,
      },
    },
  } as ResourceConnections;
}

beforeEach(() => {
  live.result = { data: [{ data: connections(2), error: null }] };
  live.options = undefined;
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

  it("keeps rollout transitions and unread pods out of notifications", () => {
    const hook = renderHook(() => usePinnedServiceNotifications());

    live.result = {
      data: [
        {
          data: rolloutConnections({
            state: "rollingOut",
            updated: 1,
            desired: 2,
          }),
          error: null,
        },
      ],
    };
    act(() => hook.rerender());
    expect(notifyMock).not.toHaveBeenCalled();

    live.result = {
      data: [
        {
          data: rolloutConnections({
            state: "podsUnread",
            controller: { state: "short", available: 1, desired: 2 },
          }),
          error: null,
        },
      ],
    };
    act(() => hook.rerender());
    expect(notifyMock).not.toHaveBeenCalled();

    live.result = {
      data: [
        {
          data: rolloutConnections({
            state: "unavailable",
            reason: "ProgressDeadlineExceeded",
            message: "https://user:secret@example.com failed",
            available: 0,
            desired: 2,
          }),
          error: null,
        },
      ],
    };
    act(() => hook.rerender());
    expect(notifyMock).toHaveBeenCalledOnce();
    expect(notifyMock.mock.calls[0]?.[0]).not.toMatchObject({
      body: expect.stringContaining("secret"),
    });
  });

  it("keeps a previous context baseline when the current context has no pins", () => {
    usePinnedServiceNotificationsStore.setState({
      states: named({ "prod/Deployment/shop/payments": "healthy" }),
    });
    useClusterStore.setState({ currentContext: "dev" });
    usePinnedServicesStore.setState({ pins: [] });

    renderHook(() => usePinnedServiceNotifications());

    expect(usePinnedServiceNotificationsStore.getState().states).toEqual({
      "prod/Deployment/shop/payments": "healthy",
    });
  });

  it("uses a monitor cache key and keeps polling in the background", () => {
    renderHook(() => usePinnedServiceNotifications());

    expect(live.options?.background).toBe(true);
    expect(live.options?.queries[0]?.queryKey[0]).toBe(
      "pinned-service-connections"
    );
    expect(live.options?.queries[0]?.queryKey[1]).toBe("prod");
  });

  it("does not offer monitoring to CronJobs", () => {
    usePinnedServicesStore.setState({ pins: [{ ...pin, kind: "CronJob" }] });

    renderHook(() => usePinnedServiceNotifications());

    expect(live.options?.queries).toHaveLength(0);
  });
});
