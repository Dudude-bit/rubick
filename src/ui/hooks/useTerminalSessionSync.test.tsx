import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import {
  act,
  renderHook,
  waitFor,
  fireEvent,
  screen,
} from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

import type { TerminalSessionInfo } from "@/generated/types";
import { useClusterStore } from "@/stores/clusterStore";
import { useTerminalSessionStore } from "@/stores/terminalSessionStore";
import { renderWithRouter } from "@/test/render";
import { TerminalsTab } from "@/routes/c/$cluster/-shell/activity/TerminalsTab";
import { useTerminalSessionSync } from "./useTerminalSessionSync";

const shell = (id: string, pod: string): TerminalSessionInfo => ({
  id,
  context: "acme-staging",
  namespace: "shop",
  pod,
  container: "app",
  state: "connected",
  openedAt: "2026-10-09T09:00:00Z",
});

let send: ((event: { payload: unknown }) => void) | null = null;
let lagged: ((event: { payload: unknown }) => void) | null = null;
let answer: () => Promise<unknown>;

beforeEach(() => {
  send = null;
  lagged = null;
  useTerminalSessionStore.setState({ sessions: null, failed: null });
  vi.mocked(listen).mockImplementation(async (channel, handler) => {
    if (channel === "terminal-sessions")
      send = handler as (event: { payload: unknown }) => void;
    if (channel === "event-bridge-lagged")
      lagged = handler as (event: { payload: unknown }) => void;
    return () => {};
  });
  vi.mocked(invoke).mockImplementation(async (command) =>
    command === "list_terminal_sessions" ? answer() : undefined
  );
});

afterEach(() => {
  vi.mocked(listen).mockImplementation(async () => () => {});
  vi.mocked(invoke).mockImplementation(async () => undefined);
});

function SyncedShells() {
  useTerminalSessionSync();
  return <TerminalsTab />;
}

describe("the list of open shells", () => {
  /** The first snapshot can succeed even when there will be no events to keep it accurate. */
  it.each(["terminal-sessions", "event-bridge-lagged"])(
    "keeps a subscription failure visible and retries %s with the list",
    async (failedChannel) => {
      const register = vi.mocked(listen).getMockImplementation()!;
      let registrations = 0;
      vi.mocked(listen).mockImplementation(async (channel, handler) => {
        if (channel === failedChannel && ++registrations === 1)
          throw new Error("session events offline");
        return register(channel, handler);
      });
      let reads = 0;
      answer = async () => {
        reads++;
        return reads === 1 ? [] : [shell("fresh", "new-pod")];
      };
      const { unmount } = await renderWithRouter(<SyncedShells />);
      await waitFor(() =>
        expect(useTerminalSessionStore.getState().sessions).toEqual([])
      );
      expect(screen.queryByText("No shells are open")).toBeNull();
      expect(await screen.findByText(/session events offline/)).toBeVisible();
      fireEvent.click(
        screen.getByRole("button", { name: "Try the read again" })
      );
      await screen.findByRole("link", { name: /new-pod/ });
      expect(screen.queryByText(/session events offline/)).toBeNull();
      expect(registrations).toBe(2);
      expect(reads).toBe(2);
      act(() => send!({ payload: { sessions: [] } }));
      expect(await screen.findByText("No shells are open")).toBeVisible();
      act(() => lagged!({ payload: { missed: 2 } }));
      await waitFor(() => expect(reads).toBe(3));
      unmount();
      act(() => lagged!({ payload: { missed: 2 } }));
      expect(reads).toBe(3);
    }
  );

  /**
   * Shells opened before the window was, or by a pane long gone, are in the
   * backend and nowhere else. Fails if the store waits for an event.
   */
  it("starts from what the backend holds", async () => {
    answer = async () => [shell("a", "cart-4f68h"), shell("b", "search-ztqf7")];
    renderHook(() => useTerminalSessionSync());

    await waitFor(() =>
      expect(
        useTerminalSessionStore.getState().sessions?.map((s) => s.pod)
      ).toEqual(["cart-4f68h", "search-ztqf7"])
    );
  });

  /** Fails if a change is kept by the panes rather than taken from the backend. */
  it("takes every change as the backend's whole list", async () => {
    answer = async () => [shell("a", "cart-4f68h")];
    renderHook(() => useTerminalSessionSync());
    await waitFor(() => expect(send).not.toBeNull());

    act(() => send!({ payload: { sessions: [] } }));

    expect(useTerminalSessionStore.getState().sessions).toEqual([]);
  });

  /** A read that answers after a newer change must not put the old list back. */
  it("keeps a change heard while the first read was out", async () => {
    let release!: (sessions: TerminalSessionInfo[]) => void;
    answer = () => new Promise((resolve) => (release = resolve));
    renderHook(() => useTerminalSessionSync());
    await waitFor(() => expect(send).not.toBeNull());

    act(() => send!({ payload: { sessions: [] } }));
    await act(async () => release([shell("a", "cart-4f68h")]));

    expect(useTerminalSessionStore.getState().sessions).toEqual([]);
  });

  /** Fails if a refused read is shown as "no terminals". */
  it("says the list could not be read rather than that it is empty", async () => {
    answer = async () => {
      throw { code: "INTERNAL", message: "the bridge is down" };
    };
    renderHook(() => useTerminalSessionSync());

    await waitFor(() =>
      expect(useTerminalSessionStore.getState().failed).toMatch(
        /the bridge is down/
      )
    );
    expect(useTerminalSessionStore.getState().sessions).toBeNull();
  });

  /** A list from the old connection cannot replace a newer snapshot, even for the same context name. */
  it("reads the list after a client switch and ignores the old request", async () => {
    let finish!: () => void;
    answer = () =>
      new Promise((resolve) => {
        finish = () => resolve([]);
      });
    renderHook(() => useTerminalSessionSync());
    await waitFor(() => expect(finish).toBeDefined());
    const latest = [shell("fresh", "pod")];
    answer = async () => latest;
    act(() =>
      useClusterStore.setState((s) => ({
        connectionAttemptId: s.connectionAttemptId + 1,
      }))
    );
    await waitFor(() =>
      expect(useTerminalSessionStore.getState().sessions).toEqual(latest)
    );
    await act(async () => finish());
    expect(useTerminalSessionStore.getState().sessions).toEqual(latest);
  });

  /** A delayed resync cannot overwrite the authoritative push that arrived after it. */
  it.each(["empty", "failed"])(
    "keeps the newer event over a lag reread that returned %s",
    async (outcome) => {
      answer = async () => [];
      renderHook(() => useTerminalSessionSync());
      await waitFor(() =>
        expect(useTerminalSessionStore.getState().sessions).toEqual([])
      );
      let settle!: () => void;
      answer = () =>
        new Promise((resolve, reject) => {
          settle = () =>
            outcome === "empty"
              ? resolve([])
              : reject(new Error("outdated failure"));
        });
      act(() => lagged!({ payload: { missed: 4 } }));
      await waitFor(() => expect(settle).toBeDefined());
      const fresh = [shell("new", "current")];
      act(() => send!({ payload: { sessions: fresh } }));
      await act(async () => settle());
      expect(useTerminalSessionStore.getState().sessions).toEqual(fresh);
      expect(useTerminalSessionStore.getState().failed).toBeNull();
    }
  );

  /** A failed recovery keeps the list, but it can no longer be represented as current. */
  it("marks retained terminal sessions stale after an unsuccessful lag refresh", async () => {
    const retained = [shell("old", "old-pod")];
    answer = async () => retained;
    renderHook(() => useTerminalSessionSync());
    await waitFor(() =>
      expect(useTerminalSessionStore.getState().sessions).toEqual(retained)
    );
    answer = async () => {
      throw new Error("offline");
    };
    act(() => lagged!({ payload: { missed: 2 } }));
    await waitFor(() =>
      expect(useTerminalSessionStore.getState().failed).toMatch(/offline/)
    );
    expect(useTerminalSessionStore.getState().sessions).toEqual(retained);
    act(() => send!({ payload: { sessions: [] } }));
    expect(useTerminalSessionStore.getState().failed).toBeNull();
  });

  /**
   * The list arrives as events, and the one saying a shell ended can be among
   * those a lagging bridge drops. Fails if Activity goes on listing it.
   */
  it("reads the backend's list again when events were dropped", async () => {
    answer = async () => [shell("a", "cart-4f68h")];
    renderHook(() => useTerminalSessionSync());
    await waitFor(() =>
      expect(useTerminalSessionStore.getState().sessions).toHaveLength(1)
    );
    await waitFor(() => expect(lagged).not.toBeNull());

    answer = async () => [];
    act(() => lagged!({ payload: { missed: 1200 } }));

    await waitFor(() =>
      expect(useTerminalSessionStore.getState().sessions).toEqual([])
    );
  });
});
