import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { act, renderHook, screen, waitFor } from "@testing-library/react";
import {
  QueryObserver,
  type QueryClient,
  type QueryKey,
} from "@tanstack/react-query";
import userEvent from "@testing-library/user-event";

const listeners: Record<
  string,
  Array<(event: { payload: unknown }) => void> | undefined
> = {};
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(
    async (event: string, handler: (e: { payload: unknown }) => void) => {
      (listeners[event] ??= []).push(handler);
      return () => {};
    }
  ),
}));

const commands = vi.hoisted(() => ({
  focusCluster: vi.fn(),
  checkAccess: vi.fn(),
  saveClusterPreferences: vi.fn(),
  releaseClusters: vi.fn(),
  cordonNode: vi.fn(),
  uncordonNode: vi.fn(),
  startNodeDrain: vi.fn(),
  cancelNodeDrain: vi.fn(),
  nodeDrainActive: vi.fn(),
  nodeDrainSubscribed: vi.fn(),
}));
vi.mock("@/lib/commands", () => ({ commands }));
vi.mock("@/hooks/useConnections", () => ({
  useConnections: () => ({ data: undefined, error: null, isPending: true }),
}));

import { refreshNodes, useDrainEndings } from "@/hooks/useDrainEndings";
import { PreviousDrains } from "@/components/DrainLive";
import { Toaster } from "@/components/ui/toaster";
import { useToast } from "@/components/ui/use-toast";
import { namesRebound } from "@/lib/kept-by-name";
import { commandOrigin, fromCommand } from "@/lib/command-origin";
import { useWriteLog } from "@/stores/writeLogStore";
import { queryKeys } from "@/lib/query-keys";
import { ResourceType } from "@/lib/resource-registry";
import { useWindowActivity } from "@/lib/window-activity";
import { useClusterStore } from "@/stores/clusterStore";
import { useClusterIdentityStore } from "@/stores/clusterIdentityStore";
import { MAX_WATCHES_PER_CLUSTER } from "@/lib/tell-me-when";
import { useTellMeWhenStore } from "@/stores/tellMeWhenStore";
import {
  forgetDrain,
  type RefusedPod,
  useDrainStore,
} from "@/stores/drainStore";
import { renderWithRouter } from "@/test/render";
import { useNodeActions } from "./useNodeActions";

/** A Nodes page as far as its drains go: a Drain per node, the mark, the dialog. */
function Nodes() {
  const actions = useNodeActions(null);
  return (
    <>
      <button type="button" onClick={() => actions.uncordon("node-b")}>
        uncordon node-b
      </button>
      <output aria-label="pending">
        {["node-a", "node-b"].filter(actions.pending).join(" ")}
      </output>
      <button type="button" onClick={() => actions.cordon("node-a")}>
        cordon node-a
      </button>
      <button type="button" onClick={() => actions.uncordon("node-a")}>
        uncordon node-a
      </button>
      {["node-a", "node-b"].map((node) => (
        <button key={node} type="button" onClick={() => actions.drain(node)}>
          {actions.draining(node) ? `${node} is draining` : `drain ${node}`}
        </button>
      ))}
      {actions.dialogs}
    </>
  );
}

/** What the window mounts whatever page is open. */
function Window({ page }: { page: boolean }) {
  useDrainEndings();
  return (
    <>
      {page ? <Nodes /> : <p>another page</p>}
      <PreviousDrains />
      <Toaster />
    </>
  );
}

const open = (page = true) =>
  renderWithRouter(<Window page={page} />, {
    at: "/c/prod/nodes",
    route: "/c/$cluster/nodes",
  });

const active = new Map<string, string>();
const finish = (
  drainId: string,
  node: string,
  outcome: string,
  refused: RefusedPod[] = []
) =>
  act(() => {
    active.delete(drainId);
    for (const handler of listeners["drain-finished"] ?? []) {
      handler({
        payload: {
          drain_id: drainId,
          node,
          outcome,
          report: {
            evicted: 2,
            cordonUnanswered: false,
            alreadyGone: 0,
            leaving: 0,
            daemonsetPodsLeft: 0,
            staticPodsLeft: 0,
            refused,
          },
          message: null,
        },
      });
    }
  });

async function drain(node: string) {
  await userEvent.click(screen.getByRole("button", { name: `drain ${node}` }));
  await userEvent.click(await screen.findByRole("button", { name: "Drain" }));
  await screen.findByRole("button", { name: "Stop draining" });
  await userEvent.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
}

beforeEach(async () => {
  for (const [id, node] of active) await finish(id, node, "cancelled");
  for (const key of Object.keys(useDrainStore.getState().drains))
    forgetDrain(key);
  const toasts = renderHook(useToast);
  act(() => toasts.result.current.dismiss());
  toasts.unmount();
  vi.resetAllMocks();
  useClusterIdentityStore.getState().setCritical("prod", null);
  commands.cordonNode.mockResolvedValue(undefined);
  commands.checkAccess.mockResolvedValue([{ allowed: null }]);
  commands.uncordonNode.mockResolvedValue(undefined);
  useTellMeWhenStore.setState({ watches: [] });
  let started = 0;
  commands.startNodeDrain.mockImplementation(
    async (_context: string, node: string) => {
      const drainId = `d${++started}`;
      active.set(drainId, node);
      return { drainId };
    }
  );
  commands.cancelNodeDrain.mockResolvedValue(undefined);
  commands.nodeDrainActive.mockResolvedValue(true);
  commands.nodeDrainSubscribed.mockResolvedValue(undefined);
  useClusterStore.setState({
    currentContext: "prod",
    isConnected: true,
    sessionId: "s1",
    checkingEntries: [],
  });
});

describe("node scheduling on the original connection", () => {
  /** One observer can move from A to B while the request for A is still in flight. */
  it.each(["node-a", "node-b"])(
    "keeps both rows busy until their own replies, starting with %s",
    async (first) => {
      let a!: () => void;
      let b!: () => void;
      commands.cordonNode.mockReturnValueOnce(
        new Promise<void>((done) => {
          a = done;
        })
      );
      commands.uncordonNode.mockReturnValueOnce(
        new Promise<void>((done) => {
          b = done;
        })
      );
      await open();
      const pending = screen.getByLabelText("pending");
      await userEvent.click(
        screen.getByRole("button", { name: "cordon node-a" })
      );
      await waitFor(() => expect(pending.textContent).toBe("node-a"));
      await userEvent.click(
        screen.getByRole("button", { name: "uncordon node-b" })
      );
      try {
        await waitFor(() => expect(pending.textContent).toBe("node-a node-b"));
        await act(async () => (first === "node-a" ? a() : b()));
        await waitFor(() =>
          expect(pending.textContent).toBe(
            first === "node-a" ? "node-b" : "node-a"
          )
        );
        act(() => useClusterStore.setState({ sessionId: "replacement" }));
        expect(pending.textContent).toBe("");
      } finally {
        await act(async () => {
          a();
          b();
        });
      }
      await waitFor(() => expect(pending.textContent).toBe(""));
    }
  );
  for (const [action, label, send] of [
    ["cordon", "Cordon", commands.cordonNode],
    ["uncordon", "Uncordon", commands.uncordonNode],
  ] as const) {
    /** A dropped reply needs the node and operation even after the connection was replaced. */
    it(`keeps an unanswered ${action} with the original node in Writes`, async () => {
      useWriteLog.setState({ records: [], previous: [], pending: [] });
      let finish!: () => void;
      send.mockImplementationOnce(() => {
        const sent = commandOrigin();
        return new Promise<void>((_, reject) => {
          finish = () =>
            reject(
              fromCommand(
                Object.assign(new Error("lost reply"), { code: "NO_ANSWER" }),
                sent
              )
            );
        });
      });
      const { client } = await open();
      const invalidate = vi.spyOn(client, "invalidateQueries");
      await userEvent.click(
        screen.getByRole("button", { name: action + " node-a" })
      );
      await waitFor(() => expect(send).toHaveBeenCalledOnce());
      await act(async () => {
        namesRebound({ names: ["prod"], checking: false });
        useClusterStore.setState({ sessionId: "new" });
        finish();
      });
      await waitFor(() =>
        expect(useWriteLog.getState().previous).toHaveLength(1)
      );
      expect.soft(useWriteLog.getState().previous).toMatchObject([
        {
          title: label,
          context: "prod",
          document: "node node-a",
          outcome: "unanswered",
        },
      ]);
      const notice = await screen.findByText(
        /Previous cluster · The cluster did not answer/
      );
      expect.soft(notice).toHaveTextContent(label);
      expect.soft(notice).toHaveTextContent("Node node-a");
      expect
        .soft(screen.getByText(/lost reply/))
        .toHaveTextContent(/original connection/);
      expect.soft(useWriteLog.getState().records).toHaveLength(0);
      expect(send).toHaveBeenCalledOnce();
      expect(invalidate).not.toHaveBeenCalledWith({
        queryKey: queryKeys.resources(ResourceType.Node, null),
      });
    });

    /** A refusal keeps its detail, without repeating the node in both action and address. */
    it(`names the refused ${action} once in Writes`, async () => {
      useWriteLog.setState({ records: [], previous: [], pending: [] });
      send.mockRejectedValueOnce(
        Object.assign(new Error("not allowed"), { code: "PERMISSION_DENIED" })
      );
      await open();
      await userEvent.click(
        screen.getByRole("button", { name: action + " node-a" })
      );
      expect(
        await screen.findByText("Could not " + action + " node-a")
      ).toBeVisible();
      expect(commands.checkAccess).toHaveBeenCalledOnce();
      expect(useWriteLog.getState().records).toMatchObject([
        {
          title: "Could not " + action + " node-a",
          context: "prod",
          outcome: "refused",
        },
      ]);
      expect(useWriteLog.getState().records[0].document).toBeUndefined();
    });

    /** The write can be accepted while a file check holds the reads needed to show the change. */
    it.each(["s1", "s2"])(
      "refreshes an accepted " +
        action +
        " only on the same connection after a file check, session %s",
      async (sessionId) => {
        let accepted!: () => void;
        send.mockReturnValueOnce(
          new Promise<void>((done) => {
            accepted = done;
          })
        );
        const { client } = await open();
        const invalidate = vi.spyOn(client, "invalidateQueries");
        await userEvent.click(
          screen.getByRole("button", { name: action + " node-a" })
        );
        await waitFor(() => expect(send).toHaveBeenCalledOnce());
        await act(async () => {
          useClusterStore.setState({ checkingEntries: ["prod"] });
          accepted();
        });
        expect(invalidate).not.toHaveBeenCalled();
        const title = action === "cordon" ? "Node cordoned" : "Node uncordoned";
        expect
          .soft(screen.queryByText("Cluster unconfirmed · " + title))
          .not.toBeNull();
        await act(async () => {
          if (sessionId === "s2")
            namesRebound({ names: ["prod"], checking: false });
          useClusterStore.setState({ sessionId, checkingEntries: [] });
        });
        expect
          .soft(
            screen.queryByText(
              sessionId === "s2" ? "Previous cluster · " + title : title
            )
          )
          .not.toBeNull();
        for (const queryKey of [
          queryKeys.resources(ResourceType.Node, null),
          queryKeys.details(ResourceType.Node),
        ]) {
          if (sessionId === "s1")
            expect(invalidate).toHaveBeenCalledWith({ queryKey });
          else expect(invalidate).not.toHaveBeenCalledWith({ queryKey });
        }
      }
    );

    /** A fast click can get ahead of React disabling a row, or of focus changing to another session. */
    it(`blocks a stale one-click ${action} and sends a fresh one only with its session`, async () => {
      await open();
      const button = screen.getByRole("button", { name: `${action} node-a` });
      await act(async () => {
        useClusterStore.setState({ checkingEntries: ["prod"] });
        button.click();
      });
      expect.soft(send).not.toHaveBeenCalled();
      await act(async () => {
        useClusterStore.setState({ checkingEntries: [], sessionId: "s2" });
        button.click();
      });
      expect.soft(send).not.toHaveBeenCalled();
      act(() => useClusterStore.setState({ isConnected: false }));
      await userEvent.click(button);
      act(() =>
        useClusterStore.setState({ isConnected: true, sessionId: null })
      );
      await userEvent.click(button);
      expect.soft(send).not.toHaveBeenCalled();
      act(() => useClusterStore.setState({ sessionId: "s3" }));
      await userEvent.click(button);
      expect(send).toHaveBeenCalledExactlyOnceWith("prod", "node-a", "s3");
    });

    /** Typing a critical name once must not approve a change on the next namesake. */
    it(`keeps typed ${action} confirmation on the cluster that asked for it`, async () => {
      useClusterIdentityStore.getState().setCritical("prod", true);
      await open();
      const button = screen.getByRole("button", { name: `${action} node-a` });
      await userEvent.click(button);
      await userEvent.type(await screen.findByRole("textbox"), "prod");
      const confirm = screen.getByRole("button", { name: label });
      expect(confirm).toBeEnabled();
      act(() => useClusterStore.setState({ checkingEntries: ["prod"] }));
      expect.soft(confirm).toBeDisabled();
      act(() => useClusterStore.setState({ checkingEntries: [] }));
      await act(async () => {
        useClusterStore.setState({ sessionId: "s2" });
        confirm.click();
      });
      expect.soft(send).not.toHaveBeenCalled();
      await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
      await userEvent.click(button);
      expect(await screen.findByRole("textbox")).toHaveValue("");
      await userEvent.type(screen.getByRole("textbox"), "prod");
      await userEvent.click(screen.getByRole("button", { name: label }));
      expect(send).toHaveBeenCalledExactlyOnceWith("prod", "node-a", "s2");
    });
  }
});

describe("node views during a kubeconfig recheck", () => {
  const list = queryKeys.resources(ResourceType.Node, null);
  const detail = queryKeys.detail(ResourceType.Node, null, "node-a");
  function observe(client: QueryClient, queryKey: QueryKey, enabled = true) {
    client.setQueryData(queryKey, "before");
    const read = vi.fn(async () => "after");
    const off = new QueryObserver(client, {
      queryKey,
      queryFn: read,
      enabled,
      staleTime: Infinity,
    }).subscribe(() => {});
    return { read, off };
  }

  /** A confirmed change must reach the open list and detail even if the file stays unreadable. */
  it.each(["drain", "cordon", "uncordon"])(
    "updates only the visible node reads after %s while writes remain blocked",
    async (action) => {
      const { client } = await open();
      let accepted!: () => void;
      if (action === "drain") await drain("node-a");
      else {
        const send =
          action === "cordon" ? commands.cordonNode : commands.uncordonNode;
        send.mockReturnValueOnce(
          new Promise<void>((done) => {
            accepted = done;
          })
        );
        await userEvent.click(
          screen.getByRole("button", { name: action + " node-a" })
        );
        await waitFor(() => expect(send).toHaveBeenCalledOnce());
      }
      const table = observe(client, list);
      const page = observe(client, detail);
      const hidden = observe(
        client,
        queryKeys.detail(ResourceType.Node, null, "hidden"),
        false
      );
      const closed = observe(
        client,
        queryKeys.detail(ResourceType.Node, null, "closed")
      );
      closed.off();
      const pods = observe(client, queryKeys.resources(ResourceType.Pod, null));
      try {
        act(() => useClusterStore.setState({ checkingEntries: ["prod"] }));
        if (action === "drain") await finish("d1", "node-a", "drained");
        else await act(async () => accepted());
        expect.soft(client.getQueryData(list)).toBe("after");
        expect.soft(client.getQueryData(detail)).toBe("after");
        expect(table.read).toHaveBeenCalledOnce();
        expect(page.read).toHaveBeenCalledOnce();
        expect(hidden.read).not.toHaveBeenCalled();
        expect(closed.read).not.toHaveBeenCalled();
        expect(pods.read).not.toHaveBeenCalled();
        await userEvent.click(
          screen.getByRole("button", { name: "uncordon node-b" })
        );
        expect(commands.uncordonNode).not.toHaveBeenCalledWith(
          "prod",
          "node-b",
          "s1"
        );
      } finally {
        for (const observer of [table, page, hidden, pods]) observer.off();
        await act(async () =>
          useClusterStore.setState({ checkingEntries: [] })
        );
      }
    }
  );

  /** Node keys are shared across connections, so an old result must not wake the successor's reads. */
  it.each([
    ["another session", { sessionId: "s2" }],
    ["another context", { currentContext: "dev" }],
    ["disconnect", { isConnected: false }],
  ] as const)(
    "leaves open node views untouched after %s",
    async (_, changed) => {
      const { client } = await open();
      const page = observe(client, detail);
      try {
        act(() =>
          useClusterStore.setState({ ...changed, checkingEntries: ["prod"] })
        );
        refreshNodes(client, "prod", "s1");
        expect(page.read).not.toHaveBeenCalled();
        await act(async () =>
          useClusterStore.setState({ checkingEntries: [] })
        );
        expect(page.read).not.toHaveBeenCalled();
        expect(client.getQueryState(detail)?.isInvalidated).toBe(false);
      } finally {
        page.off();
        await act(async () =>
          useClusterStore.setState({ checkingEntries: [] })
        );
      }
    }
  );

  /** Minimising the window leaves observers active but the next visible screen owns the re-read. */
  it("only marks a hidden window stale once the file check resolves", async () => {
    const { client } = await open();
    const table = observe(client, list);
    const visible = useWindowActivity.getState().visible;
    try {
      act(() => {
        useWindowActivity.setState({ visible: false });
        useClusterStore.setState({ checkingEntries: ["prod"] });
      });
      refreshNodes(client, "prod", "s1");
      expect(table.read).not.toHaveBeenCalled();
      expect(client.getQueryState(list)?.isInvalidated).toBe(false);
      await act(async () => useClusterStore.setState({ checkingEntries: [] }));
      expect(client.getQueryState(list)?.isInvalidated).toBe(true);
      expect(table.read).not.toHaveBeenCalled();
    } finally {
      table.off();
      await act(async () => {
        useWindowActivity.setState({ visible });
        useClusterStore.setState({ checkingEntries: [] });
      });
    }
  });
});

describe("drain reminders at capacity", () => {
  /** The start reply can reach the window after the page closed and another retained cluster took focus. */
  it.each(["space", "full", "reconnected", "returning", "return at capacity"])(
    "keeps a late drain reminder bound to its own cluster and id, original cluster %s",
    async (source) => {
      const returning =
        source === "returning" || source === "return at capacity";
      const full = source === "full" || source === "return at capacity";
      const held = Array.from({ length: MAX_WATCHES_PER_CLUSTER }, (_, i) => ({
        id: "other-" + i,
        context: full ? "prod" : "dev",
        kind: "Node" as const,
        namespace: null,
        name: "other-" + i,
        ask: "drain" as const,
        sessionId: "other-drain-" + i,
        status: { state: "watching" as const },
        baseline: null,
        startedAt: Date.now(),
      }));
      useTellMeWhenStore.setState({ watches: held });
      const before = useClusterStore.getState();
      const { named } = await import("@/lib/named");
      useClusterStore.setState({
        live: ["prod", "dev"],
        lastSessions: returning
          ? named([
              ["prod", "s1"],
              ["dev", "s2"],
            ])
          : before.lastSessions,
      });
      let focus!: () => void;
      let returningToProd: Promise<void> | undefined;
      let reply!: (result: { drainId: string }) => void;
      commands.startNodeDrain.mockReturnValueOnce(
        new Promise((resolve) => {
          reply = resolve;
        })
      );
      const { useTellMeWhen } = await import("@/hooks/useTellMeWhen");
      const notices = await import("@/lib/notify");
      const notify = vi.spyOn(notices, "notify").mockResolvedValue("delivered");
      function Watching({ nodes }: { nodes: boolean }) {
        useTellMeWhen();
        return <Window page={nodes} />;
      }
      const page = await renderWithRouter(<Watching nodes />, {
        at: "/c/prod/nodes",
        route: "/c/$cluster/nodes",
      });
      try {
        await userEvent.click(
          screen.getByRole("button", { name: "drain node-a" })
        );
        await userEvent.click(
          await screen.findByText("Tell me when the drain finishes")
        );
        await userEvent.click(screen.getByRole("button", { name: "Drain" }));
        await waitFor(() =>
          expect(commands.startNodeDrain).toHaveBeenCalledOnce()
        );
        await userEvent.keyboard("{Escape}");
        await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
        act(() =>
          useClusterStore.setState({
            currentContext: source === "reconnected" ? "prod" : "dev",
            sessionId: "s2",
          })
        );
        if (source === "space") await page.rerender(<Watching nodes={false} />);
        if (returning) {
          commands.saveClusterPreferences.mockResolvedValue(undefined);
          commands.releaseClusters.mockResolvedValue(["prod", "dev"]);
          commands.focusCluster.mockReturnValueOnce(
            new Promise((resolve) => {
              focus = () => resolve({ context: "prod", session_id: "s1" });
            })
          );
          act(() => {
            returningToProd = useClusterStore.getState().connect("prod");
          });
          expect(commands.focusCluster).toHaveBeenCalledExactlyOnceWith("prod");
          expect(useClusterStore.getState()).toMatchObject({
            currentContext: "prod",
            pendingContext: "prod",
            sessionId: null,
            isConnected: false,
          });
        }
        active.set("late-prod", "node-a");
        await act(async () => reply({ drainId: "late-prod" }));
        expect(screen.queryByRole("alertdialog")).toBeNull();
        const { watches } = useTellMeWhenStore.getState();
        if (source === "reconnected") {
          expect(commands.cancelNodeDrain).toHaveBeenCalledWith("late-prod");
          expect(commands.nodeDrainSubscribed).not.toHaveBeenCalled();
          expect(watches).toEqual(held);
        } else {
          expect(commands.nodeDrainSubscribed).toHaveBeenCalledExactlyOnceWith(
            "late-prod"
          );
          if (full) {
            expect(watches).toEqual(held);
            expect
              .soft(
                screen.queryByText(
                  "prod · Already watching 12 things on this cluster"
                )
              )
              .toBeInTheDocument();
          } else {
            expect.soft(watches).toEqual([
              ...held,
              expect.objectContaining({
                context: "prod",
                kind: "Node",
                name: "node-a",
                sessionId: "late-prod",
              }),
            ]);
          }
        }
        if (returningToProd) {
          await act(async () => {
            focus();
            await returningToProd;
          });
          expect(useClusterStore.getState()).toMatchObject({
            currentContext: "prod",
            isConnected: true,
            sessionId: "s1",
          });
          expect(screen.queryByRole("alertdialog")).toBeNull();
        }
        vi.useFakeTimers();
        await finish("late-prod", "node-a", "drained");
        await act(async () => {
          await vi.advanceTimersByTimeAsync(1500);
        });
        if (source === "space" || source === "returning")
          expect(notify).toHaveBeenCalledExactlyOnceWith({
            title: "prod · node-a is drained",
            body: "",
          });
        else expect(notify).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
        page.unmount();
        notify.mockRestore();
        if (returningToProd) {
          focus();
          await returningToProd;
        }
        useClusterStore.setState(before);
      }
    }
  );

  async function choose() {
    const watches = Array.from({ length: MAX_WATCHES_PER_CLUSTER }, (_, i) => ({
      context: "prod",
      id: `w${i}`,
      kind: "Pod" as const,
      namespace: "shop",
      name: `api-${i}`,
      ask: "podReady" as const,
      startedAt: Date.now(),
      status: { state: "watching" as const },
      baseline: null,
    }));
    useTellMeWhenStore.setState({ watches });
    await open();
    await userEvent.click(screen.getByRole("button", { name: "drain node-a" }));
    await userEvent.click(
      await screen.findByText("Tell me when the drain finishes")
    );
    await userEvent.click(screen.getByRole("button", { name: "Drain" }));
    await userEvent.click((await screen.findAllByRole("radio"))[0]!);
    const swap = screen.getByRole("button", {
      name: "Stop that one, watch this",
    });
    return { watches, swap };
  }

  /** A drain can finish while the choice is on screen. Its one ending will not be replayed. */
  it("keeps all previous reminders when the drain ends before a swap", async () => {
    const { watches, swap } = await choose();
    await finish("d1", "node-a", "drained");
    if (swap.isConnected) await userEvent.click(swap);
    expect(useTellMeWhenStore.getState().watches).toEqual(watches);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(await screen.findByText("Node drained")).toBeVisible();
  });

  /** Only the selected reminder can be replaced, and only if all the slots are still occupied. */
  it.each([true, false])(
    "watches an active drain, spare slot %s",
    async (spare) => {
      const { watches, swap } = await choose();
      if (spare) act(() => useTellMeWhenStore.getState().remove("w1"));
      await userEvent.click(swap);
      const { watches: current } = useTellMeWhenStore.getState();
      expect(current.slice(0, -1)).toEqual(
        watches.filter((w) => w.id !== (spare ? "w1" : "w0"))
      );
      expect(current.at(-1)).toMatchObject({
        context: "prod",
        kind: "Node",
        name: "node-a",
        sessionId: "d1",
      });
      await finish("d1", "node-a", "drained");
    }
  );
});

describe("a drain left running behind its dialog", () => {
  /** The backend can finish while dropping the session, before the window receives the changed names. */
  it.each(["cancelled", "drained"])(
    "keeps the previous report when %s arrives before the recheck answer",
    async (outcome) => {
      await open();
      await drain("node-a");
      act(() => {
        useClusterStore.setState({ checkingEntries: ["prod"] });
        namesRebound({ names: ["prod"], checking: true });
      });
      await finish("d1", "node-a", outcome);
      try {
        expect.soft(screen.queryByText("Node drained")).toBeNull();
        expect.soft(screen.queryByText("The drain of node-a ended")).toBeNull();
      } finally {
        await act(async () => {
          namesRebound({ names: ["prod"], checking: false });
          useClusterStore.setState({ checkingEntries: [], sessionId: "s2" });
        });
      }
      expect(commands.cancelNodeDrain).not.toHaveBeenCalled();
      const previous = await screen.findByRole("button", {
        name: /previous connection.*prod.*node-a/i,
      });
      previous.focus();
      await userEvent.keyboard("{Enter}");
      expect(await screen.findByText(/2 pods moved/i)).toBeVisible();
      expect(screen.queryByText(/you stopped the drain/i)).toBeNull();
      await userEvent.keyboard("{Escape}");
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    }
  );

  /** Asking for a stop is not confirmation until the matching drain-finished event. */
  it("distinguishes an operator's stop request from the cancelled ending", async () => {
    await open();
    await userEvent.click(screen.getByRole("button", { name: "drain node-a" }));
    await userEvent.click(await screen.findByRole("button", { name: "Drain" }));
    await userEvent.click(
      await screen.findByRole("button", { name: "Stop draining" })
    );
    expect(await screen.findByText(/stop requested/i)).toBeVisible();
    expect(screen.queryByText(/you stopped the drain/i)).toBeNull();
    await finish("d1", "node-a", "cancelled");
    expect(await screen.findByText(/you stopped the drain/i)).toBeVisible();
  });

  /** An early click can beat React's disabled button and a replacement can inherit its confirmation. */
  it("blocks confirmation while checking and never sends it to the next session", async () => {
    await open();
    await userEvent.click(screen.getByRole("button", { name: "drain node-a" }));
    const confirm = await screen.findByRole("button", { name: "Drain" });
    act(() => {
      useClusterStore.setState({ checkingEntries: ["prod"] });
      confirm.click();
    });
    expect.soft(confirm).toBeDisabled();
    await act(async () => {
      namesRebound({ names: ["prod"], checking: false });
      useClusterStore.setState({ checkingEntries: [], sessionId: "s2" });
      confirm.click();
    });
    expect(commands.startNodeDrain).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Drain" })).toBeNull();
  });

  /** The window must not guess which client to drain without its session id. */
  it("keeps a missing session from starting a drain", async () => {
    useClusterStore.setState({ sessionId: null });
    await open();
    await userEvent.click(screen.getByRole("button", { name: "drain node-a" }));
    const confirm = await screen.findByRole("button", { name: "Drain" });
    expect(confirm).toBeDisabled();
    expect(commands.startNodeDrain).not.toHaveBeenCalled();
  });

  /** The first Stop did not reach the backend. The old operation must still be stoppable from another page. */
  it("retains a failed stop and the final report off the node page without marking the new namesake", async () => {
    const page = await open();
    await drain("node-a");
    commands.cancelNodeDrain.mockRejectedValueOnce(
      new Error("bridge unavailable")
    );
    await act(async () => {
      namesRebound({ names: ["prod"], checking: false });
      useClusterStore.setState({ sessionId: "s2" });
    });
    expect(commands.cancelNodeDrain).toHaveBeenCalledExactlyOnceWith("d1");
    expect(screen.getByRole("button", { name: "drain node-a" })).toBeEnabled();
    await page.rerender(<Window page={false} />);
    const previous = await screen.findByRole("button", {
      name: /previous connection.*prod.*node-a/i,
    });
    await userEvent.click(previous);
    expect(await screen.findByText(/could not confirm.*stop/i)).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(previous).toHaveFocus());
    await userEvent.keyboard("{Enter}");
    await userEvent.click(
      screen.getByRole("button", { name: "Stop draining" })
    );
    expect(commands.cancelNodeDrain.mock.calls).toEqual([["d1"], ["d1"]]);
    await finish("d1", "node-a", "cancelled");
    expect(await screen.findByText(/2 pods moved/i)).toBeVisible();
    expect(screen.getByText("The drain was cancelled.")).toBeVisible();
    await userEvent.click(screen.getAllByRole("button", { name: "Close" })[0]);
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: /previous connection/i })
      ).toBeNull()
    );
  });

  /** A finished request for a replaced session must not close a namesake drain or steal its notification. */
  it("keeps the previous drain in view and routes each Stop and watch to its own id", async () => {
    await open();
    await userEvent.click(screen.getByRole("button", { name: "drain node-a" }));
    const choices = await screen.findAllByRole("checkbox");
    await userEvent.click(choices[2]);
    await userEvent.click(screen.getByRole("button", { name: "Drain" }));
    await screen.findByRole("button", { name: "Stop draining" });
    expect
      .soft(useTellMeWhenStore.getState().watches.at(-1)?.sessionId)
      .toBe("d1");
    commands.cancelNodeDrain.mockRejectedValueOnce(new Error("no reply"));
    await act(async () => {
      namesRebound({ names: ["prod"], checking: false });
      useClusterStore.setState({ sessionId: "s2" });
    });
    expect(await screen.findByText(/previous connection.*prod/i)).toBeVisible();
    await userEvent.click(
      screen.getByRole("button", { name: "Stop draining" })
    );
    expect(commands.cancelNodeDrain.mock.calls).toEqual([["d1"], ["d1"]]);
    await userEvent.keyboard("{Escape}");
    await userEvent.click(screen.getByRole("button", { name: "drain node-a" }));
    await userEvent.click(await screen.findByRole("button", { name: "Drain" }));
    await screen.findByRole("button", { name: "Stop draining" });
    await finish("d1", "node-a", "drained");
    await userEvent.click(
      screen.getByRole("button", { name: "Stop draining" })
    );
    expect(commands.cancelNodeDrain).toHaveBeenLastCalledWith("d2");
    await finish("d2", "node-a", "cancelled");
  });

  /**
   * Opening Drain on a second node reset the one drain the window held: the
   * first went on evicting with no mark and no Stop, and its row offered a
   * first-time confirmation that started a second drain beside it. Fails if
   * node-a's drain cannot be opened and stopped after node-b's dialog.
   */
  it("is still there, with its Stop, after another node's Drain was opened", async () => {
    await open();
    await drain("node-a");

    await userEvent.click(screen.getByRole("button", { name: "drain node-b" }));
    expect(
      await screen.findByRole("button", { name: "Drain" })
    ).toBeInTheDocument();
    await userEvent.keyboard("{Escape}");

    await userEvent.click(
      screen.getByRole("button", { name: "node-a is draining" })
    );
    await userEvent.click(
      await screen.findByRole("button", { name: "Stop draining" })
    );

    expect(commands.cancelNodeDrain).toHaveBeenCalledWith("d1");
    expect(commands.startNodeDrain).toHaveBeenCalledTimes(1);
  });

  /**
   * Leaving the Nodes page unmounted the only holder of the drain, and the
   * page that came back started idle. Fails if a page mounted later does not
   * find the drain an earlier one started.
   */
  it("is found again by the page after the reader left it and came back", async () => {
    const first = await open();
    await drain("node-a");
    first.unmount();

    await open();
    await userEvent.click(
      screen.getByRole("button", { name: "node-a is draining" })
    );

    expect(
      await screen.findByRole("button", { name: "Stop draining" })
    ).toBeInTheDocument();
    expect(commands.startNodeDrain).toHaveBeenCalledTimes(1);
  });

  /**
   * The ending was said by the page that started the drain and by nothing
   * else. Fails if a drain that ends while the reader is elsewhere ends
   * without a word, or if its report is gone when the node is opened again.
   */
  it("says it ended while the reader is on another page, and keeps what stayed to read", async () => {
    const first = await open();
    await drain("node-a");
    await first.rerender(<Window page={false} />);

    await finish("d1", "node-a", "stopped");
    expect(
      await screen.findByText("The drain of node-a ended")
    ).toBeInTheDocument();

    await first.rerender(<Window page />);
    await userEvent.click(screen.getByRole("button", { name: "drain node-a" }));
    expect(await screen.findByText("The drain stopped.")).toBeInTheDocument();
  });

  /** A node that emptied has nothing left to read. Fails if its dialog stays open on a drain that is over, or falls back to asking whether to drain. */
  it("closes the dialog of a node that emptied and says so", async () => {
    await open();
    await userEvent.click(screen.getByRole("button", { name: "drain node-a" }));
    await userEvent.click(await screen.findByRole("button", { name: "Drain" }));
    await screen.findByRole("button", { name: "Stop draining" });

    await finish("d1", "node-a", "drained");

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(await screen.findByText("Node drained")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "drain node-a" })
    ).toBeInTheDocument();
  });
});

describe("drain notices across pages and clusters", () => {
  /** A response lost after leaving the page must not invite another write on the wrong cluster. */
  it("names the original node and advises verification when its drain has no answer", async () => {
    const view = await open();
    await drain("node-a");
    await view.rerender(<Window page={false} />);
    act(() =>
      useClusterStore.setState({ currentContext: "staging", sessionId: "s2" })
    );
    await finish("d1", "node-a", "unanswered");
    expect(
      await screen.findByText(
        "prod · node-a drain outcome unknown. Check the node before draining again."
      )
    ).toBeVisible();
    expect(
      screen.queryByText(/node drained|open the node again|the drain broke/i)
    ).toBeNull();
  });

  /** The same node name on the active cluster must not inherit another cluster's result or directions. */
  it.each(["stopped", "drained"])(
    "names the original cluster when a drain ends as %s after a switch",
    async (outcome) => {
      const view = await open();
      await drain("node-a");
      await view.rerender(<Window page={false} />);
      act(() =>
        useClusterStore.setState({ currentContext: "staging", sessionId: "s2" })
      );
      await finish("d1", "node-a", outcome);
      const expected =
        outcome === "drained"
          ? "Node node-a has been drained on prod."
          : "Open node-a on prod to read the drain report.";
      expect(await screen.findByText(expected)).toBeVisible();
      expect(screen.queryByText(/open the node again/i)).toBeNull();
    }
  );

  /** A refusal before a handle arrives otherwise disappears with the dialog. */
  it.each(["closed", "open", "previous"])(
    "reports a refused start once with the dialog %s",
    async (dialog) => {
      let refuse!: (error: Error) => void;
      commands.startNodeDrain.mockReturnValueOnce(
        new Promise((_, reject) => {
          refuse = reject;
        })
      );
      await open();
      const node = dialog === "closed" ? "node-b" : "node-a";
      await userEvent.click(
        screen.getByRole("button", { name: `drain ${node}` })
      );
      await userEvent.click(
        await screen.findByRole("button", { name: "Drain" })
      );
      await waitFor(() =>
        expect(commands.startNodeDrain).toHaveBeenCalledOnce()
      );
      if (dialog !== "open") {
        await userEvent.keyboard("{Escape}");
        await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
        if (dialog === "previous") {
          act(() => namesRebound({ names: ["prod"], checking: false }));
          await userEvent.click(
            await screen.findByRole("button", {
              name: /previous connection.*prod/i,
            })
          );
        } else {
          act(() =>
            useClusterStore.setState({
              currentContext: "staging",
              sessionId: "s2",
            })
          );
        }
      }
      const reason = `nodes is forbidden by the ${dialog} policy`;
      await act(async () => refuse(new Error(reason)));
      const title = `The cluster refused the drain of ${node} on prod.`;
      if (dialog === "closed")
        expect(await screen.findByText(title)).toBeVisible();
      else {
        expect(
          await screen.findByText("The cluster refused the drain.")
        ).toBeVisible();
        expect(screen.queryByText(title)).toBeNull();
      }
      expect(screen.getAllByText(reason)).toHaveLength(1);
      expect(commands.nodeDrainSubscribed).not.toHaveBeenCalled();
    }
  );
});

describe("drain reports independent of session verification", () => {
  async function closeUnknown() {
    const { ENDING_GRACE_MS } = await import("@/stores/drainStore");
    const { client } = await open();
    await userEvent.click(screen.getByRole("button", { name: "drain node-a" }));
    await userEvent.click(await screen.findByRole("button", { name: "Drain" }));
    const stop = await screen.findByRole("button", { name: "Stop draining" });
    vi.useFakeTimers();
    try {
      await act(async () => {
        stop.click();
        await vi.advanceTimersByTimeAsync(0);
        await vi.advanceTimersByTimeAsync(ENDING_GRACE_MS);
      });
      expect(commands.cancelNodeDrain).toHaveBeenCalledExactlyOnceWith("d1");
      expect(screen.getByText(/no drain report arrived/i)).toBeVisible();
    } finally {
      vi.useRealTimers();
    }
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(Object.keys(useDrainStore.getState().drains)).toEqual([]);
    expect(useTellMeWhenStore.getState().watches).toEqual([]);
    return client;
  }

  /** Closing the unknown report must neither silence the answer nor close a newer dialog for this node. */
  it.each([false, true])(
    "announces a closed drain without a reminder, replacement %s",
    async (replace) => {
      const client = await closeUnknown();
      const list = queryKeys.resources(ResourceType.Node, null);
      client.setQueryData(list, ["before"]);
      if (replace) {
        await userEvent.click(
          screen.getByRole("button", { name: "drain node-a" })
        );
        await userEvent.click(
          await screen.findByRole("button", { name: "Drain" })
        );
        await screen.findByRole("button", { name: "Stop draining" });
      }
      await finish("d1", "node-a", "drained");
      expect(
        screen.getByText("Earlier drain · prod · node-a is drained")
      ).toBeVisible();
      expect(client.getQueryState(list)?.isInvalidated).toBe(true);
      if (replace) {
        await userEvent.click(
          screen.getByRole("button", { name: "Stop draining" })
        );
        expect(commands.cancelNodeDrain.mock.calls).toEqual([["d1"], ["d2"]]);
      } else {
        expect(Object.keys(useDrainStore.getState().drains)).toEqual([]);
      }
    }
  );

  /** The old session's uncertain eviction belongs in the notice, never in the new session's cache. */
  it("reports an unanswered eviction for a closed drain after reconnecting", async () => {
    const client = await closeUnknown();
    act(() => useClusterStore.setState({ sessionId: "s2" }));
    const detail = queryKeys.details(ResourceType.Node);
    client.setQueryData(detail, { name: "replacement" });
    await finish("d1", "node-a", "cancelled", [
      {
        namespace: "demo",
        name: "pod-a",
        refusal: "unanswered",
        message: "Eviction response lost",
      },
    ]);
    expect(
      screen.getByText(
        "Earlier drain · prod · node-a drain cancelled. Check the node before draining again."
      )
    ).toBeVisible();
    expect(screen.getByText("Eviction response lost")).toBeVisible();
    expect(client.getQueryState(detail)?.isInvalidated).toBe(false);
  });

  /** Reading and closing the report cannot cancel an outstanding refresh of the original session. */
  it.each(["s1", "s2"])(
    "refreshes both node views after closing a report only for its original session, now %s",
    async (sessionId) => {
      const { client } = await open();
      const list = queryKeys.resources(ResourceType.Node, null);
      const detail = queryKeys.details(ResourceType.Node);
      client.setQueryData(list, ["before"]);
      client.setQueryData(detail, { name: "node-a" });
      await userEvent.click(
        screen.getByRole("button", { name: "drain node-a" })
      );
      await userEvent.click(
        await screen.findByRole("button", { name: "Drain" })
      );
      await screen.findByRole("button", { name: "Stop draining" });
      act(() => useClusterStore.setState({ checkingEntries: ["prod"] }));
      await finish("d1", "node-a", "stopped");
      expect(await screen.findByText("The drain stopped.")).toBeVisible();
      await userEvent.keyboard("{Escape}");
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(client.getQueryState(list)?.isInvalidated).toBe(false);
      expect(client.getQueryState(detail)?.isInvalidated).toBe(false);
      await act(async () =>
        useClusterStore.setState({ checkingEntries: [], sessionId })
      );
      expect
        .soft(client.getQueryState(list)?.isInvalidated)
        .toBe(sessionId === "s1");
      expect(client.getQueryState(detail)?.isInvalidated).toBe(
        sessionId === "s1"
      );
    }
  );

  /** A long recheck need not delay the notice for a known result or discard the old session's report. */
  it("names the drained node immediately and keeps its report while the session is being checked", async () => {
    await open();
    await drain("node-a");
    act(() => useClusterStore.setState({ checkingEntries: ["prod"] }));
    try {
      await finish("d1", "node-a", "drained");
      expect(screen.getByText("prod · node-a is drained")).toBeVisible();
      await userEvent.click(
        screen.getByRole("button", { name: "drain node-a" })
      );
      expect(await screen.findByText("The node is drained.")).toHaveClass(
        "text-ok"
      );
    } finally {
      await act(async () => useClusterStore.setState({ checkingEntries: [] }));
    }
  });

  /** If the real success arrives after the grace period, a user outside the dialog still needs to know. */
  it("announces a delayed success after the unknown ending and clears the old dialog", async () => {
    const { ENDING_GRACE_MS, stopDrainByKey, drainKey } =
      await import("@/stores/drainStore");
    await open();
    await drain("node-a");
    const key = drainKey("prod", "node-a");
    vi.useFakeTimers();
    try {
      await act(async () => {
        await stopDrainByKey(key);
        await vi.advanceTimersByTimeAsync(ENDING_GRACE_MS);
      });
      expect(screen.getByText(/no drain report arrived/i)).toBeVisible();
      await finish("d1", "node-a", "drained");
      expect(screen.getByText("Node drained")).toBeVisible();
      expect(Object.keys(useDrainStore.getState().drains)).not.toContain(key);
    } finally {
      vi.useRealTimers();
    }
  });
});
