import { readFileSync } from "node:fs";
import { act, renderHook, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { Toaster } from "@/components/ui/toaster";
import {
  MAX_WATCHES_PER_CLUSTER,
  OUTCOME_DEADLINE_MS,
  type After,
  type Watch,
} from "@/lib/tell-me-when";
import { useClusterStore } from "@/stores/clusterStore";
import { useTellMeWhenStore } from "@/stores/tellMeWhenStore";
import { renderWithProviders } from "@/test/render";
import { CODE_FILES } from "@/test/source-files";
import { useAsk } from "./useAsk";

describe("asking to be told when", () => {
  /**
   * `ask` is two things: usually it starts a watch, but past the per-cluster
   * cap it stores a pending replacement and waits for `dialog` to ask which
   * watch to give up. A caller that never mounts `dialog` therefore works
   * until the twelfth watch and then silently stops starting them — no
   * error, no dialog, and the rollout the reader asked about is not
   * followed. The DaemonSet page shipped exactly that.
   *
   * `useAsk` itself is excluded: it is where `dialog` is built.
   */
  it("is mounted by every file that asks", () => {
    const unmounted = CODE_FILES.filter((path) => !path.endsWith("useAsk.tsx"))
      .filter((path) => {
        const text = readFileSync(path, "utf8");
        return /\buseAsk\(\)/.test(text) && !/\.dialog\}/.test(text);
      })
      .map((path) => path.replace(/^src\//, ""));
    expect(unmounted).toEqual([]);
  });

  /** A guard that reads nothing passes forever. */
  it("reads the files it is meant to be checking", () => {
    const callers = CODE_FILES.filter((path) =>
      /\buseAsk\(\)/.test(readFileSync(path, "utf8"))
    );
    expect(callers.length).toBeGreaterThan(3);
  });
});

describe("a reminder asked from a retained tab", () => {
  /** While another tab is in front, an already confirmed change of owner still rules out the previous id. */
  it("rejects a late id for a retained name whose session already changed", async () => {
    const { named } = await import("@/lib/named");
    const before = useClusterStore.getState();
    useClusterStore.setState({
      currentContext: "prod",
      sessionId: "s1",
      isConnected: true,
    });
    useTellMeWhenStore.setState({ watches: [] });
    const hook = renderHook(useAsk);
    try {
      const { ask } = hook.result.current;
      act(() =>
        useClusterStore.setState({
          currentContext: "dev",
          sessionId: "s2",
          live: ["dev", "prod"],
          lastSessions: named([
            ["prod", "s3"],
            ["dev", "s2"],
          ]),
        })
      );
      act(() =>
        ask(
          { kind: "Node", name: "target", namespace: null, sessionId: "d1" },
          undefined,
          () => true
        )
      );
      expect(useTellMeWhenStore.getState().watches).toEqual([]);
    } finally {
      hook.unmount();
      useClusterStore.setState(before);
    }
  });

  /** Only a live drain has an operation id that can be followed away from the original client. */
  it.each([
    "finished",
    "missing id",
    "unguarded",
    "same name",
    "workload",
    "verified",
  ])("refuses a stale reminder for %s", (reason) => {
    useClusterStore.setState({
      currentContext: "prod",
      sessionId: "s1",
      isConnected: true,
    });
    useTellMeWhenStore.setState({ watches: [] });
    const { result } = renderHook(useAsk);
    const { ask } = result.current;
    act(() =>
      useClusterStore.setState({
        currentContext: reason === "same name" ? "prod" : "dev",
        sessionId: "s2",
      })
    );
    const verify = vi.fn(async () => true);
    act(() =>
      ask(
        {
          kind: reason === "workload" ? "Deployment" : "Node",
          name: "target",
          namespace: null,
          sessionId: reason === "missing id" ? undefined : "d1",
        },
        undefined,
        reason === "unguarded" ? undefined : () => reason !== "finished",
        reason === "verified" ? verify : undefined
      )
    );
    expect(useTellMeWhenStore.getState().watches).toEqual([]);
    expect(verify).not.toHaveBeenCalled();
  });
});

describe("watching accepted Apply documents", () => {
  const held = (id: string): Watch => ({
    id,
    context: "prod",
    namespace: "shop",
    name: id,
    kind: "Pod",
    ask: "podReady",
    status: { state: "watching" },
    baseline: null,
    startedAt: Date.now(),
  });
  const all = () => useTellMeWhenStore.getState().watches;
  const after = (generation = 7, askedAt = 1000, uid = "original"): After => ({
    action: "apply",
    replicas: null,
    generationBefore: null,
    askedAt,
    applied: { uid, generation },
  });
  type Request = {
    name: string;
    receipt?: After;
    verify?: () => Promise<boolean>;
    stillOpen?: () => boolean;
  };
  function Page({ requests }: { requests: Request[] }) {
    const asking = useAsk();
    return (
      <>
        <button
          type="button"
          onClick={() => {
            for (const request of requests)
              asking.ask(
                { kind: "Deployment", namespace: "shop", name: request.name },
                request.receipt ?? after(),
                request.stillOpen,
                request.verify
              );
          }}
        >
          Apply documents
        </button>
        {asking.dialog}
        <Toaster />
      </>
    );
  }
  async function apply(requests: Request[], full = true) {
    const initial = full
      ? Array.from({ length: MAX_WATCHES_PER_CLUSTER }, (_, i) =>
          held("pod-" + i)
        )
      : [];
    useTellMeWhenStore.setState({ watches: initial });
    const page = renderWithProviders(<Page requests={requests} />);
    await userEvent.click(
      screen.getByRole("button", { name: "Apply documents" })
    );
    return { initial, page };
  }
  const swap = () =>
    screen.getByRole("button", { name: "Stop that one, watch this" });
  const choose = async () => {
    await userEvent.click(screen.getAllByRole("radio")[0]!);
    await userEvent.click(swap());
  };
  function deferred() {
    let done!: (ok: boolean) => void;
    const answer = new Promise<boolean>((resolve) => {
      done = resolve;
    });
    return { done, verify: vi.fn(() => answer) };
  }

  beforeEach(() => {
    useClusterStore.setState({
      currentContext: "prod",
      isConnected: true,
      sessionId: "s1",
    });
    useTellMeWhenStore.setState({ watches: [] });
  });

  /** A delayed first subscription needs the PATCH timestamp and a fresh window in which to hear the answer. */
  it("keeps the time of the PATCH without rechecking an immediate request", async () => {
    const verify = vi.fn(async () => true);
    const before = Date.now();
    await apply([{ name: "cart", verify }], false);
    expect(verify).not.toHaveBeenCalled();
    expect(all()[0]?.after).toEqual(after());
    expect(all()[0]?.deadline).toBeGreaterThanOrEqual(
      before + OUTCOME_DEADLINE_MS
    );
  });

  /** Multiple replies in one React turn must not leave the oldest generation or resurrect a superseded UID. */
  it("tracks the newest accepted revision for repeated targets in one batch", async () => {
    await apply(
      [
        { name: "cart", receipt: after(6) },
        { name: "cart", receipt: after(8) },
        { name: "cart", receipt: after(7) },
        { name: "api", receipt: after(4, 2000, "new") },
        { name: "api", receipt: after(8, 1000, "old") },
      ],
      false
    );
    expect(all().map((w) => [w.name, w.after?.applied])).toEqual([
      ["cart", { uid: "original", generation: 8 }],
      ["api", { uid: "new", generation: 4 }],
    ]);
  });

  /** Independent accepted documents need separate choices, including after Keep all and a late confirmation. */
  it("offers each full-list request in order with a fresh choice and deadline", async () => {
    const verified = vi.fn(async () => true);
    const { initial } = await apply([
      { name: "cart", verify: verified },
      { name: "api", verify: verified },
      { name: "worker", verify: verified },
    ]);
    expect(screen.getByText(/Deployment · shop\/cart/)).toBeVisible();
    await choose();
    expect(await screen.findByText(/Deployment · shop\/api/)).toBeVisible();
    expect(swap()).toBeDisabled();
    expect(all().at(-1)?.name).toBe("cart");
    await userEvent.click(screen.getByRole("button", { name: "Keep all" }));
    expect(await screen.findByText(/Deployment · shop\/worker/)).toBeVisible();
    expect(swap()).toBeDisabled();
    const later = Date.now() + 2 * OUTCOME_DEADLINE_MS;
    const clock = vi.spyOn(Date, "now").mockReturnValue(later);
    try {
      await choose();
    } finally {
      clock.mockRestore();
    }
    expect(verified).toHaveBeenCalledTimes(2);
    expect(all().slice(0, -2)).toEqual(initial.slice(2));
    expect(all().at(-1)).toMatchObject({
      name: "worker",
      after: after(),
      startedAt: later,
      deadline: later + OUTCOME_DEADLINE_MS,
    });
  });

  /** Newer accepted output can arrive before any choice has been made for the same object. */
  it("queues a repeated full-list target only once at its newest generation", async () => {
    await apply([
      { name: "cart", receipt: after(7) },
      { name: "cart", receipt: after(9) },
      { name: "cart", receipt: after(8) },
    ]);
    await choose();
    expect(all().at(-1)?.after).toEqual(after(9));
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  /** A different owner or a failed check must not consume the selected reminder. */
  it.each(["false", "error"])(
    "leaves all watches intact when verification returns %s",
    async (result) => {
      const verify = vi.fn(async () => {
        if (result === "error") throw new Error("offline");
        return false;
      });
      const { initial } = await apply([{ name: "cart", verify }]);
      await choose();
      expect(verify).toHaveBeenCalledOnce();
      expect(all()).toEqual(initial);
      expect(
        await screen.findByText(
          /No watch was started for Deployment · shop\/cart/
        )
      ).toBeVisible();
    }
  );

  /** There is only one toast slot, so a client change must say which queued requests it invalidated together. */
  it("names all queued targets in one notice when their connection changes", async () => {
    const verify = vi.fn(async () => true);
    const { initial } = await apply([
      { name: "checkout", verify },
      { name: "orders", verify },
    ]);
    act(() => useClusterStore.setState({ sessionId: "replacement" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(
      screen.getByText(
        /No watch was started for Deployment · shop\/checkout, Deployment · shop\/orders/
      )
    ).toBeVisible();
    expect(all()).toEqual(initial);
    expect(verify).not.toHaveBeenCalled();
  });

  /** A stale click can land before React redraws the dialog for an operation that is no longer open. */
  it("does not start verification after the pending request has closed", async () => {
    let live = true;
    const verify = vi.fn(async () => true);
    const { initial } = await apply([
      { name: "cart", verify, stillOpen: () => live },
    ]);
    await userEvent.click(screen.getAllByRole("radio")[0]!);
    const confirm = swap();
    live = false;
    await userEvent.click(confirm);
    expect(verify).not.toHaveBeenCalled();
    expect(all()).toEqual(initial);
  });

  /** A positive reply is stale if its client, synchronous guard or owning screen disappeared meanwhile. */
  it.each(["session", "context", "disconnected", "guard", "unmount"])(
    "rejects a stale confirmation after a change of %s",
    async (change) => {
      const { done, verify } = deferred();
      let live = true;
      const { initial, page } = await apply([
        { name: "cart", verify, stillOpen: () => live },
      ]);
      await choose();
      expect(verify).toHaveBeenCalledOnce();
      expect(all()).toEqual(initial);
      if (change === "unmount") page.unmount();
      else
        act(() => {
          if (change === "session")
            useClusterStore.setState({ sessionId: "s2" });
          if (change === "context")
            useClusterStore.setState({ currentContext: "dev" });
          if (change === "disconnected")
            useClusterStore.setState({ isConnected: false });
          if (change === "guard") live = false;
        });
      await act(async () => done(true));
      expect(all()).toEqual(initial);
    }
  );

  /** An answered or replaced choice is no permission to drop its successor or silently skip this request. */
  it("asks again if the selected reminder is replaced during verification", async () => {
    const { done, verify } = deferred();
    const { initial } = await apply([{ name: "cart", verify }]);
    await choose();
    expect(screen.getAllByRole("radio")[1]).toBeDisabled();
    const other = held("other");
    act(() => useTellMeWhenStore.getState().replace("pod-0", other));
    await act(async () => done(true));
    expect(all()).toEqual([...initial.slice(1), other]);
    expect(swap()).toBeDisabled();
    await choose();
    await waitFor(() => expect(all().at(-1)?.name).toBe("cart"));
    expect(verify).toHaveBeenCalledTimes(2);
    expect(all()).toContainEqual(other);
  });

  /** Finishing an unrelated watch frees capacity without consenting to drop anything else. */
  it("uses a slot that opened during verification and keeps the selected reminder", async () => {
    const { done, verify } = deferred();
    const { initial } = await apply([{ name: "cart", verify }]);
    await choose();
    act(() => useTellMeWhenStore.getState().remove("pod-1"));
    await act(async () => done(true));
    expect(all().slice(0, -1)).toEqual(initial.filter((w) => w.id !== "pod-1"));
    expect(all().at(-1)?.name).toBe("cart");
  });
});
