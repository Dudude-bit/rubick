// @vitest-environment jsdom
import { createElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const tunnels = vi.hoisted(() => ({
  sessions: [] as unknown[],
  read: vi.fn(async () => null),
  save: vi.fn(async () => undefined),
  forward: vi.fn(
    async (
      _context: string,
      _service: unknown,
      _ports: number[],
      keep?: number
    ) => ({
      namespace: "mon",
      sessionId: "this-attempt",
      service: "prom",
      remotePort: 80,
      localPort: keep === 20000 ? 20001 : (keep ?? 20001),
      subpath: "",
      url: "",
    })
  ),
}));

vi.mock("@/lib/commands", () => ({
  commands: {
    listPortForwards: vi.fn(async () => tunnels.sessions),
    listServices: vi.fn(async () => [{ name: "prom", namespace: "mon" }]),
    stopPortForward: vi.fn(async () => undefined),
  },
}));

vi.mock("@/integrations", () => ({
  forward: tunnels.forward,
  normalisedSubpath: (subpath?: string) => subpath ?? "",
  connectOf: () => ({ read: tunnels.read, save: tunnels.save }),
}));

import type { PortForwardSessionInfo } from "@/generated/types";
import {
  forwardOf,
  useClusterForwardStore,
} from "@/stores/clusterForwardStore";
import { useClusterStore } from "@/stores/clusterStore";
import { commands } from "@/lib/commands";
import { orphansIn, useClusterForwards, wake } from "./useClusterForwards";
import { entryOf, named } from "@/lib/named";

const session = (
  id: string,
  localPort: number,
  remotePort: number,
  via: PortForwardSessionInfo["via"],
  context = "prod"
): PortForwardSessionInfo => ({
  id,
  context,
  pod: "prom-0",
  namespace: "mon",
  localPort,
  remotePort,
  autoReconnect: true,
  createdAt: "2026-10-05T00:00:00Z",
  via,
});

const preference = {
  namespace: "mon",
  service: "prom",
  remotePort: 80,
  localPort: 20500,
  autoStart: false,
};

const viaProm = { kind: "service", name: "prom", port: 80 } as const;

beforeEach(() => {
  tunnels.sessions = [];
  tunnels.forward.mockClear();
  tunnels.save.mockClear();
  tunnels.read.mockClear();
  vi.mocked(commands.stopPortForward).mockClear();
  vi.mocked(commands.listServices).mockClear();
  useClusterForwardStore.setState({ forwards: named() });
  useClusterStore.setState({ currentContext: "staging", isConnected: true });
});

describe("retrying a sleeping integration", () => {
  /** Opening the sidebar row also mounts the page. Both ask to wake the same tunnel. */
  it("shares a pending connection between the row and its page but permits a later retry", async () => {
    const open = () => wake("prometheus", "staging", preference);
    await Promise.all([open(), open()]);
    expect(tunnels.forward).toHaveBeenCalledOnce();
    await open();
    expect(tunnels.forward).toHaveBeenCalledTimes(2);
  });

  /** A probe denied by the new account must not tear down the previous route to the Service. */
  it("keeps an existing forward when a Service lookup fails", async () => {
    tunnels.sessions = [session("previous", 20100, 9090, viaProm, "staging")];
    const refused = new Error("Forbidden");
    vi.mocked(commands.listServices).mockRejectedValueOnce(refused);
    await expect(wake("prometheus", "staging", preference)).rejects.toBe(
      refused
    );
    expect(commands.stopPortForward).not.toHaveBeenCalled();
  });

  /** A promise for the previous login is never the result for a new one. */
  it("asks again after the account changes while the page is opening", async () => {
    const first = wake("prometheus", "staging", preference);
    useClusterStore.setState((state) => ({
      connectionAttemptId: state.connectionAttemptId + 1,
    }));
    await Promise.all([first, wake("prometheus", "staging", preference)]);
    expect(tunnels.forward).toHaveBeenCalledOnce();
  });

  /** A refused read gave the same message as a Service that was removed. */
  it("reports the refusal and only reports a missing Service after a successful read", async () => {
    const refused = new Error("Forbidden");
    vi.mocked(commands.listServices).mockRejectedValueOnce(refused);
    await expect(wake("prometheus", "staging", preference)).rejects.toBe(
      refused
    );
    vi.mocked(commands.listServices).mockResolvedValueOnce([]);
    await expect(wake("prometheus", "staging", preference)).rejects.toThrow(
      "mon/prom is not in this cluster"
    );
    expect(tunnels.forward).not.toHaveBeenCalled();
  });

  /** A reader may see the saved namespace without permission to list across the cluster. */
  it("only asks for the Service behind the saved address", async () => {
    await wake("prometheus", "staging", preference);
    expect(commands.listServices).toHaveBeenCalledWith(
      expect.objectContaining({
        namespace: "mon",
        fieldSelector: "metadata.name=prom",
      })
    );
  });

  /** A failed inventory cannot tell whether there is already a live tunnel. */
  it("leaves all tunnels alone when their owner cannot be read", async () => {
    const unavailable = new Error("Could not read the active ports");
    vi.mocked(commands.listPortForwards).mockRejectedValueOnce(unavailable);
    await expect(wake("prometheus", "staging", preference)).rejects.toBe(
      unavailable
    );
    expect(tunnels.forward).not.toHaveBeenCalled();
  });

  /** A pod on the saved port is not the monitoring Service, even on the same cluster. */
  it("reconnects if the saved port now reaches a different target", async () => {
    tunnels.sessions = [
      session("pod", 20000, 9090, { kind: "pod" }, "staging"),
    ];
    const result = await wake("prometheus", "staging", {
      ...preference,
      localPort: 20000,
    });
    expect(result.localPort).toBe(20001);
    expect(tunnels.save).toHaveBeenCalledOnce();
  });

  /** A failed read must not save a new URL with a guess at the authentication settings. */
  it("keeps the previous address when the connection cannot be read", async () => {
    const unavailable = new Error("Config unreadable");
    tunnels.read.mockRejectedValueOnce(unavailable);
    await expect(
      wake("prometheus", "staging", { ...preference, localPort: 20000 })
    ).rejects.toBe(unavailable);
    expect(commands.stopPortForward).toHaveBeenCalledWith("this-attempt");
    expect(tunnels.save).not.toHaveBeenCalled();
    expect(
      entryOf(useClusterForwardStore.getState().forwards, "staging")
    ).toBeUndefined();
  });

  /** A failed save must leave Retry pointing at the URL that is still in use. */
  it("moves the local preference only after the new address was saved", async () => {
    const unavailable = new Error("Could not save");
    tunnels.save.mockRejectedValueOnce(unavailable);
    await expect(
      wake("prometheus", "staging", { ...preference, localPort: 20000 })
    ).rejects.toBe(unavailable);
    expect(commands.stopPortForward).toHaveBeenCalledWith("this-attempt");
    expect(
      entryOf(useClusterForwardStore.getState().forwards, "staging")
    ).toBeUndefined();
  });
});

describe("the tunnels a reconnect leaves behind", () => {
  /**
   * A Service forward reports the pod-side port, its targetPort. Matched on
   * that, a Service on 80 in front of 9090 never found its old tunnel, and a
   * pod forward in the namespace that happened to use 80 was stopped.
   */
  it("are the forwards through the same Service port, never a pod forward on the same number", () => {
    const sessions = [
      session("old", 20400, 9090, viaProm),
      session("kept", 20500, 9090, viaProm),
      session("pod", 20600, 80, { kind: "pod" }),
      session("other", 20700, 9090, {
        kind: "service",
        name: "loki",
        port: 80,
      }),
    ];
    expect(orphansIn(sessions, "prod", preference, 20500)).toEqual(["old"]);
  });

  /**
   * Waking staging's Prometheus stopped prod's, under prod's parked tab,
   * because both clusters run `mon/prom:80`. Fails if another cluster's
   * tunnel is ever taken for this one's leftover.
   */
  it("are this cluster's own, never another's through a namesake Service", () => {
    const sessions = [session("prod's", 20400, 9090, viaProm, "prod")];
    expect(orphansIn(sessions, "staging", preference, null)).toEqual([]);
  });
});

describe("a saved address another cluster's tunnel is answering", () => {
  /**
   * Prod and staging were both saved on localhost:20000. With prod's tunnel
   * up under its parked tab, staging's wake saw "already up" and staging's
   * Alerts drew prod's. Fails if a port held by another cluster's tunnel
   * counts as this cluster's forward being up.
   */
  it("gets a tunnel of its own, and the address follows it", async () => {
    tunnels.sessions = [session("prod's", 20000, 9090, viaProm, "prod")];

    const found = await wake("prometheus", "staging", {
      ...preference,
      localPort: 20000,
    });

    // By name: the window can be on another cluster when the start arrives.
    expect(tunnels.forward.mock.calls[0][0]).toBe("staging");
    expect(found.localPort).toBe(20001);
    expect(tunnels.save).toHaveBeenCalledWith(
      "staging",
      expect.objectContaining({ url: "http://localhost:20001" })
    );
    expect(
      forwardOf(
        useClusterForwardStore.getState().forwards,
        "staging",
        "prometheus"
      )?.localPort
    ).toBe(20001);
  });

  /** Fails if the guard above stops this cluster's own tunnel being reused. */
  it("reuses this cluster's own tunnel on it", async () => {
    tunnels.sessions = [session("own", 20000, 9090, viaProm, "staging")];
    await wake("prometheus", "staging", { ...preference, localPort: 20000 });
    expect(tunnels.forward).not.toHaveBeenCalled();
  });

  /**
   * Nobody visits staging's Prometheus page to wake it, and autoStart is
   * off, so every other page read prod's numbers through prod's tunnel.
   * Fails if landing on a cluster leaves such an address on the other
   * cluster's tunnel.
   */
  it("is woken when the cluster lands, asked to start or not", async () => {
    tunnels.sessions = [session("prod's", 20000, 9090, viaProm, "prod")];
    useClusterForwardStore.setState({
      forwards: named({
        staging: named({ prometheus: { ...preference, localPort: 20000 } }),
      }),
    });
    useClusterStore.setState({ currentContext: "staging", isConnected: true });
    const client = new QueryClient();
    renderHook(() => useClusterForwards(), {
      wrapper: ({ children }: { children: ReactNode }) =>
        createElement(QueryClientProvider, { client }, children),
    });

    await waitFor(() => expect(tunnels.forward).toHaveBeenCalled());
  });
});

describe("a wake the window moved on from", () => {
  const moved = () => useClusterStore.setState({ currentContext: "prod" });

  const saved = () =>
    forwardOf(
      useClusterForwardStore.getState().forwards,
      "staging",
      "prometheus"
    );

  /** The backend already committed the new address for the original cluster when the tab moved. */
  it("keeps the original tab in sync after a successful save finishes in the background", async () => {
    const old = { ...preference, localPort: 20000 };
    useClusterForwardStore.getState().remember("staging", "prometheus", old);
    tunnels.save.mockImplementationOnce(async () => {
      moved();
      return undefined;
    });
    await wake("prometheus", "staging", old);
    expect(saved()?.localPort).toBe(20001);
    expect(commands.stopPortForward).not.toHaveBeenCalled();
    expect(
      entryOf(useClusterForwardStore.getState().forwards, "prod")
    ).toBeUndefined();
  });

  /** The old Service port no longer identifies the tunnel when a chart has changed it. */
  it.each([20500, 20000])(
    "reuses the Service's new port after waking on %i",
    async (port) => {
      const old = { ...preference, localPort: port };
      useClusterForwardStore.getState().remember("staging", "prometheus", old);
      tunnels.forward.mockImplementationOnce(async () => ({
        ...old,
        sessionId: "new",
        remotePort: 9090,
        localPort: port === 20000 ? 20001 : port,
        subpath: "",
        url: "",
      }));
      const found = await wake("prometheus", "staging", old);
      expect(saved()?.remotePort).toBe(9090);
      tunnels.sessions = [
        session(
          "new",
          found.localPort,
          9090,
          { ...viaProm, port: 9090 },
          "staging"
        ),
      ];
      await wake("prometheus", "staging", saved()!);
      expect(tunnels.forward).toHaveBeenCalledOnce();
    }
  );

  /** A delayed save cannot put a deliberately forgotten integration back into the list. */
  it("does not restore a choice forgotten while the save was in flight", async () => {
    const old = { ...preference, localPort: 20000 };
    useClusterForwardStore.getState().remember("staging", "prometheus", old);
    tunnels.save.mockImplementationOnce(async () => {
      useClusterForwardStore.getState().forget("staging", "prometheus");
      return undefined;
    });
    await wake("prometheus", "staging", old);
    expect(saved()).toBeUndefined();
    expect(commands.stopPortForward).toHaveBeenCalledWith("this-attempt");
  });

  /** Moving a port must not lose the option the reader just toggled. */
  it("retains a change to auto-start made during the save", async () => {
    const old = { ...preference, localPort: 20000 };
    useClusterForwardStore.getState().remember("staging", "prometheus", old);
    tunnels.save.mockImplementationOnce(async () => {
      useClusterForwardStore
        .getState()
        .setAutoStart("staging", "prometheus", true);
      return undefined;
    });
    await wake("prometheus", "staging", old);
    expect(saved()).toMatchObject({ localPort: 20001, autoStart: true });
  });

  /** A login can replace the cluster while the name on the window stays the same. */
  it("ignores an old lookup after signing in again under the same name", async () => {
    vi.mocked(commands.listServices).mockImplementationOnce(async () => {
      useClusterStore.setState((state) => ({
        connectionAttemptId: state.connectionAttemptId + 1,
      }));
      return [];
    });
    await wake("prometheus", "staging", preference);
    expect(tunnels.forward).not.toHaveBeenCalled();
  });

  /** The saved details are read asynchronously and can belong to a different window by then. */
  it("discards a late connection read before saving its settings", async () => {
    tunnels.read.mockImplementationOnce(async () => {
      moved();
      return null;
    });
    await wake("prometheus", "staging", { ...preference, localPort: 20000 });
    expect(tunnels.save).not.toHaveBeenCalled();
    expect(
      entryOf(useClusterForwardStore.getState().forwards, "staging")
    ).toBeUndefined();
  });

  /**
   * Every call a wake makes goes to the window's cluster: after Ctrl+Tab the
   * tunnel opened on prod's namesake Service and was saved as staging's
   * Prometheus. Fails if a wake opens a tunnel once the window has left.
   */
  it("opens no tunnel on the cluster the window moved to", async () => {
    vi.mocked(commands.listServices).mockImplementationOnce(async () => {
      moved();
      return [];
    });

    await wake("prometheus", "staging", preference);

    expect(tunnels.forward).not.toHaveBeenCalled();
  });

  /** Fails if a tunnel that came up after the window left is filed as the first cluster's address. */
  it("does not file a tunnel opened after the move as the first cluster's", async () => {
    tunnels.forward.mockImplementationOnce(async () => {
      moved();
      return {
        ...preference,
        sessionId: "late",
        localPort: 20009,
        subpath: "",
        url: "",
      };
    });

    await wake("prometheus", "staging", preference);

    expect(tunnels.save).not.toHaveBeenCalled();
    expect(
      entryOf(useClusterForwardStore.getState().forwards, "staging")
    ).toBeUndefined();
  });
});
