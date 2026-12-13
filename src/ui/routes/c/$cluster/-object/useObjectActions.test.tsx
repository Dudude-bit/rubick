import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";

const scaleDeployment = vi.hoisted(() => vi.fn(async () => undefined));
const restartDeployment = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("@/lib/commands", async (original) => {
  const real = await original<typeof import("@/lib/commands")>();
  return {
    commands: {
      ...real.commands,
      detectInClusterExtensions: async () => [],
      scaleDeployment,
      restartDeployment,
    },
  };
});

import { useClusterStore } from "@/stores/clusterStore";
import { useTellMeWhenStore } from "@/stores/tellMeWhenStore";
import { useWriteLog } from "@/stores/writeLogStore";
import { renderWithRouter } from "@/test/render";
import { PeekActions } from "../-peek/PeekActions";

const CART = {
  uid: "cart-uid",
  name: "cart",
  namespace: "shop",
  generation: 1,
  replicas: { desired: 2, ready: 2, available: 2, updated: 2 },
};

const peek = () =>
  renderWithRouter(
    <PeekActions
      target={{ kind: "Deployment", name: "cart", namespace: "shop" }}
      detail={CART}
      onClose={vi.fn()}
    />
  );

const open = () =>
  useTellMeWhenStore
    .getState()
    .watches.filter((watch) => watch.status.state === "watching");

beforeEach(() => {
  useTellMeWhenStore.setState({ watches: [] });
  useClusterStore.setState({
    currentContext: "acme-staging",
    isConnected: true,
  });
});

describe("a confirmation when the object in the peek changes", () => {
  /** The peek can keep its last read after the object disappears, or fetch the replacement's detail. */
  it.each(["gone", "replaced"])(
    "dismisses Restart when the previous object is %s",
    async (state) => {
      restartDeployment.mockClear();
      const view = (uid: string, gone = false) => (
        <PeekActions
          target={{
            kind: "Deployment",
            name: CART.name,
            namespace: CART.namespace,
          }}
          detail={{ ...CART, uid }}
          gone={gone}
          onClose={vi.fn()}
        />
      );
      const { rerender } = await renderWithRouter(view("old"));
      fireEvent.click(screen.getByRole("button", { name: "Restart" }));
      const confirm = await within(
        await screen.findByRole("dialog")
      ).findByRole("button", { name: "Restart" });
      await rerender(state === "gone" ? view("old", true) : view("new"));
      fireEvent.click(confirm);
      await act(async () => {});
      expect(restartDeployment).not.toHaveBeenCalled();
      expect(screen.queryByRole("dialog")).toBeNull();
    }
  );
});

/** A dropped reply may follow a successful restart. Its history entry must leave that open. */
it("names the operation and object without claiming an unanswered restart failed", async () => {
  restartDeployment.mockRejectedValueOnce({
    code: "NO_ANSWER",
    message: "timeout",
  });
  useWriteLog.setState({ records: [] });
  await peek();
  fireEvent.click(screen.getByRole("button", { name: "Restart" }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.click(
    await within(dialog).findByRole("button", { name: "Restart" })
  );
  await waitFor(() =>
    expect(useWriteLog.getState().records[0]).toMatchObject({
      outcome: "unanswered",
      title: "Restart · Deployment · shop/cart",
    })
  );
});

describe("what a Deployment's actions leave watching", () => {
  /**
   * Dana scaled cart 2 to 3 from its peek and was told "cart rolled out, 3
   * of 3 ready, revision 1", and the peek offered Stop watching: a scale had
   * armed a rollout watch. Fails if a scale arms one.
   */
  it("arms nothing on a plain scale", async () => {
    await peek();
    fireEvent.click(screen.getByRole("button", { name: "Scale" }));
    const dialog = await screen.findByRole("dialog");
    const field = await within(dialog).findByLabelText(/replicas/i);
    fireEvent.change(field, { target: { value: "3" } });
    fireEvent.submit(field.closest("form")!);

    await waitFor(() =>
      expect(scaleDeployment).toHaveBeenCalledWith(
        "cart",
        3,
        "shop",
        "cart-uid"
      )
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(open()).toEqual([]);
    expect(screen.queryByText("Stop watching")).toBeNull();
  });

  /** And a restart, which is a rollout, still does: the check above is not blind. */
  it("still follows a restart", async () => {
    await peek();
    fireEvent.click(screen.getByRole("button", { name: "Restart" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(
      await within(dialog).findByRole("button", { name: "Restart" })
    );

    await waitFor(() =>
      expect(restartDeployment).toHaveBeenCalledWith("cart", "shop", "cart-uid")
    );
    await waitFor(() => expect(open()).toHaveLength(1));
    expect(open()[0].after?.action).toBe("restart");
  });
});

describe("the restart dialog of a workload whose pods are failing", () => {
  const restartOf = async (ready: number) => {
    await renderWithRouter(
      <PeekActions
        target={{ kind: "Deployment", name: "checkout", namespace: "shop" }}
        detail={{
          ...CART,
          name: "checkout",
          replicas: { desired: 2, ready, available: ready, updated: 2 },
        }}
        onClose={vi.fn()}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "Restart" }));
    return screen.findByRole("dialog");
  };

  /**
   * Dana's checkout had 0 of 2 pods ready and the dialog only said how the
   * restart would roll, as if restarting were the cure. Fails if a restart
   * of failing pods is asked without saying they are failing and where to
   * see why.
   */
  it("says how many pods are ready and points at why before restarting", async () => {
    const dialog = await restartOf(0);
    expect(
      within(dialog).getByText(/Not every pod is ready: 0 of 2/)
    ).toBeInTheDocument();
    expect(
      within(dialog).getByRole("link", { name: "See why on the Pods tab." })
    ).toHaveAttribute(
      "href",
      expect.stringMatching(/\/deployments\/shop\/checkout\?tab=pods$/)
    );
  });

  /** Fails if the warning is drawn over a workload whose pods are all ready. */
  it("says nothing of the kind when every pod is ready", async () => {
    const dialog = await restartOf(2);
    expect(within(dialog).queryByText(/Not every pod is ready/)).toBeNull();
  });
});

describe("a dialog opened on one cluster after the window moves to another", () => {
  beforeEach(() => {
    restartDeployment.mockClear();
    scaleDeployment.mockClear();
  });

  /**
   * Every command these dialogs send goes to the window's cluster, and the
   * peek, the row menu and the palette's host all outlive a tab switch: a
   * Restart confirmed on staging after Ctrl+Tab restarted prod's cart. Fails
   * if a confirmation survives the move, or comes back on the way home.
   */
  it("closes a confirmation for good and restarts nothing", async () => {
    await peek();
    fireEvent.click(screen.getByRole("button", { name: "Restart" }));
    await screen.findByRole("dialog");

    act(() => useClusterStore.setState({ currentContext: "acme-prod" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    act(() => useClusterStore.setState({ currentContext: "acme-staging" }));

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(restartDeployment).not.toHaveBeenCalled();
  });

  /** The same for the Scale, port-forward and debug dialogs, which are held apart from confirmations. */
  it("closes the Scale dialog and scales nothing", async () => {
    await peek();
    fireEvent.click(screen.getByRole("button", { name: "Scale" }));
    await screen.findByRole("dialog");

    act(() => useClusterStore.setState({ currentContext: "acme-prod" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(scaleDeployment).not.toHaveBeenCalled();
  });
});
