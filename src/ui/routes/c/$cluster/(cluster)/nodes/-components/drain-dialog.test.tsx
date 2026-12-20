import type { ReactElement } from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import type { ObjectFacts, ResourceConnections } from "@/generated/types";
import { renderWithRouter } from "@/test/render";
import { cannotAllowOf } from "@/lib/governance";
import { DrainDialog } from "./drain-dialog";
import type { DrainReport, DrainState, RefusedPod } from "@/stores/drainStore";
import { useClusterIdentityStore } from "@/stores/clusterIdentityStore";
import { useClusterStore } from "@/stores/clusterStore";

const neighbourhood = vi.hoisted(() => ({
  answer: undefined as ResourceConnections | undefined,
  error: null as Error | null,
  pending: false,
  fetchStatus: "idle" as "idle" | "fetching" | "paused",
}));
vi.mock("@/hooks/useConnections", () => ({
  useConnections: () => ({
    data: neighbourhood.answer,
    error: neighbourhood.error,
    isPending: neighbourhood.pending,
    fetchStatus: neighbourhood.fetchStatus,
  }),
}));

const onNode = (
  counts: Pick<
    Extract<ObjectFacts, { kind: "budget" }>,
    "disruptionsAllowed" | "currentHealthy" | "desiredHealthy" | "expectedPods"
  >,
  written = true
): ResourceConnections => {
  const node = {
    kind: "Node",
    name: "node-7",
    namespace: null,
    existence: "present" as const,
    facts: null,
  };
  return {
    subject: node,
    edges: [
      {
        from: {
          kind: "PodDisruptionBudget",
          name: "pdb-stateful",
          namespace: "prod",
          existence: "present",
          facts: {
            kind: "budget",
            minAvailable: "1",
            maxUnavailable: null,
            conditions: [],
            cannotAllow: written
              ? cannotAllowOf(counts.desiredHealthy, counts.expectedPods)
              : null,
            ...counts,
          },
        },
        to: { ...node, kind: "Pod", name: "stateful-0", namespace: "prod" },
        relation: { verb: "governs", selector: null },
      },
    ],
    stops: [],
    published: [],
    notLookedAt: [],
  };
};

const wrap = (ui: ReactElement) =>
  renderWithRouter(ui, {
    at: "/c/prod/nodes/node-7",
    route: "/c/$cluster/nodes/$name",
  });

const refused = (over: Partial<RefusedPod> = {}): RefusedPod => ({
  namespace: "prod",
  name: "api-7f9",
  refusal: "notNow",
  message: null,
  ...over,
});

const report = (over: Partial<DrainReport> = {}): DrainReport => ({
  cordonUnanswered: false,
  evicted: 12,
  alreadyGone: 0,
  leaving: 0,
  daemonsetPodsLeft: 0,
  staticPodsLeft: 0,
  refused: [refused()],
  ...over,
});

const dialog = (
  state: DrainState,
  over: Partial<Parameters<typeof DrainDialog>[0]> = {}
) => (
  <DrainDialog
    node="node-7"
    state={state}
    onOpenChange={() => {}}
    onConfirm={() => {}}
    onCancelDrain={() => {}}
    {...over}
  />
);

describe("confirming a drain", () => {
  /** TanStack can keep a disabled or paused query pending without a request in flight. */
  it.each(["idle", "paused", "fetching"] as const)(
    "only says it is reading for an active fetch when the query is %s",
    async (status) => {
      neighbourhood.pending = true;
      neighbourhood.fetchStatus = status;
      try {
        await wrap(
          dialog(
            { phase: "idle" },
            { blocked: status === "idle" ? "Checking connection" : undefined }
          )
        );
        const reading = screen.queryByText(
          /reading what would refuse to move/i
        );
        if (status === "fetching") expect(reading).toBeVisible();
        else expect(reading).toBeNull();
        if (status === "idle") {
          expect(screen.getByText("Checking connection")).toBeVisible();
          expect(screen.getByRole("button", { name: "Drain" })).toBeDisabled();
        }
      } finally {
        neighbourhood.pending = false;
        neighbourhood.fetchStatus = "idle";
      }
    }
  );

  /**
   * The whole of the security report, as a test of the click. The old list
   * called `drainNode(node, true, true)` — both opt-ins hard on, no way to
   * turn them off — so every drain was authorised to end pods nothing would
   * bring back.
   */
  it("asks for nothing destructive unless it is ticked", async () => {
    const onConfirm = vi.fn();
    await wrap(dialog({ phase: "idle" }, { onConfirm }));

    await userEvent.click(screen.getByRole("button", { name: /drain/i }));

    expect(onConfirm).toHaveBeenCalledWith("node-7", {
      evictUnmanagedPods: false,
      evictPodsWithEmptydir: false,
      tellMeWhen: false,
    });
  });

  it("carries a ticked opt-in through to the caller", async () => {
    const onConfirm = vi.fn();
    await wrap(dialog({ phase: "idle" }, { onConfirm }));

    await userEvent.click(
      screen.getByRole("checkbox", { name: /nothing would replace/i })
    );
    await userEvent.click(screen.getByRole("button", { name: /drain/i }));

    expect(onConfirm).toHaveBeenCalledWith("node-7", {
      evictUnmanagedPods: true,
      evictPodsWithEmptydir: false,
      tellMeWhen: false,
    });
  });

  /**
   * Each node is its own decision. An opt-in answered for one node that
   * carried over to the next would be the dialog answering a question this
   * reader was never asked — and the question ends pods.
   */
  it("starts the next node from a clean pair of opt-ins", async () => {
    const onConfirm = vi.fn();
    const view = await wrap(dialog({ phase: "idle" }, { onConfirm }));

    await userEvent.click(
      screen.getByRole("checkbox", { name: /nothing would replace/i })
    );

    await view.rerender(
      <DrainDialog
        node="node-8"
        state={{ phase: "idle" }}
        onOpenChange={() => {}}
        onConfirm={onConfirm}
        onCancelDrain={() => {}}
      />
    );

    await userEvent.click(screen.getByRole("button", { name: /drain/i }));

    expect(onConfirm).toHaveBeenCalledWith("node-8", {
      evictUnmanagedPods: false,
      evictPodsWithEmptydir: false,
      tellMeWhen: false,
    });
  });

  /**
   * A budget that requires every pod it covers refuses this drain for good,
   * and "keeps asking" alone reads as a wait that ends.
   */
  it("says which budget this drain cannot get past", async () => {
    neighbourhood.answer = onNode({
      disruptionsAllowed: 0,
      currentHealthy: 1,
      desiredHealthy: 1,
      expectedPods: 1,
    });
    await wrap(dialog({ phase: "idle" }));
    neighbourhood.answer = undefined;

    expect(screen.getByText(/prod\/pdb-stateful/)).toBeInTheDocument();
    expect(
      screen.getByText(/requires as many healthy pods as it covers/)
    ).toBeInTheDocument();
  });

  /**
   * A budget no controller had written a status on was listed as one this
   * drain cannot get past, "0 healthy of 0". Fails if it is drawn as a
   * blocker, or its status is not said to be unknown.
   */
  it("says a budget with no status is not known, rather than that it blocks", async () => {
    neighbourhood.answer = onNode(
      {
        disruptionsAllowed: 0,
        currentHealthy: 0,
        desiredHealthy: 1,
        expectedPods: 0,
      },
      false
    );
    await wrap(dialog({ phase: "idle" }));
    neighbourhood.answer = undefined;

    expect(
      screen.getByText(
        /No controller has written a status on these budgets yet.*prod\/pdb-stateful/
      )
    ).toBeInTheDocument();
    expect(screen.queryByText(/allows? nothing to be evicted/)).toBeNull();
    expect(screen.queryByText(/healthy/)).toBeNull();
  });

  /**
   * A refused PodDisruptionBudget list came back as a node no budget covers:
   * no line, and a plain Drain. Fails if budgets that went unread are drawn
   * as budgets that were read and block nothing.
   */
  it("says the budgets were not read when their list was refused", async () => {
    neighbourhood.answer = {
      ...onNode({
        disruptionsAllowed: 1,
        currentHealthy: 2,
        desiredHealthy: 1,
        expectedPods: 2,
      }),
      edges: [],
      notLookedAt: [
        {
          kind: "PodDisruptionBudget",
          why: {
            says: "unanswered",
            version: "policy/v1",
            said: "poddisruptionbudgets.policy is forbidden",
          },
        },
      ],
    };
    await wrap(dialog({ phase: "idle" }));
    neighbourhood.answer = undefined;

    expect(
      screen.getByText(
        /budgets on this node could not be read.*poddisruptionbudgets\.policy is forbidden/
      )
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Drain anyway" })
    ).toBeInTheDocument();
  });

  /** The same, when the node's whole neighbourhood read failed. Fails if a failed read is drawn as nothing in the way. */
  it("says the budgets were not read when the read failed", async () => {
    neighbourhood.error = new Error("connection reset by peer");
    await wrap(dialog({ phase: "idle" }));
    neighbourhood.error = null;

    expect(
      screen.getByText(
        /budgets on this node could not be read.*connection reset by peer/
      )
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Drain anyway" })
    ).toBeInTheDocument();
  });

  it("does not say it of a budget spent while a pod restarts", async () => {
    neighbourhood.answer = onNode({
      disruptionsAllowed: 0,
      currentHealthy: 2,
      desiredHealthy: 2,
      expectedPods: 3,
    });
    await wrap(dialog({ phase: "idle" }));
    neighbourhood.answer = undefined;

    expect(screen.getByText(/prod\/pdb-stateful/)).toBeInTheDocument();
    expect(
      screen.queryByText(/requires as many healthy pods as it covers/)
    ).toBeNull();
  });

  /** It says what will happen, and the promise is now one the backend keeps. */
  it("says it will keep asking, which is what the backend does", async () => {
    await wrap(dialog({ phase: "idle" }));

    expect(
      screen.getByText(/keeps asking about the rest/i)
    ).toBeInTheDocument();
  });
});

describe("watching a drain run", () => {
  const running = (
    over: Partial<DrainReport> = {},
    attempt = 3,
    missed = false
  ): DrainState => ({
    phase: "running",
    node: "node-7",
    attempt,
    report: report(over),
    missed,
  });

  /** A lag can drop the drain's ending; the dialog kept saying it was running, with nothing to say the report was stale. Fails if `missed` is not drawn. */
  it("says reports were lost, and that the drain may already be over", async () => {
    await wrap(dialog(running({}, 3, true)));

    expect(screen.getByText(/may already have finished/i)).toBeInTheDocument();
  });

  /** The other half: a drain that missed nothing must not claim it did. */
  it("says nothing about lost reports when none were lost", async () => {
    await wrap(dialog(running()));

    expect(screen.queryByText(/may already have finished/i)).toBeNull();
  });

  /** Losing the first report leaves no count or last report the reader could inspect. */
  it("does not offer a last progress report before the first one arrived", async () => {
    await wrap(dialog(running({ evicted: 0, refused: [] }, 0, true)));
    expect(screen.getByText(/no progress report arrived/i)).toBeVisible();
    expect(
      screen.queryByText(
        /reading what would refuse|pods moved off|the last one that arrived/i
      )
    ).toBeNull();
    expect(screen.getByRole("button", { name: "Stop draining" })).toBeVisible();
  });

  /**
   * The reason this is a dialog and not a spinner: "still waiting" and
   * "stuck" look identical without a count of tries.
   */
  it("says which try it is on, so waiting is legible", async () => {
    await wrap(dialog(running()));

    expect(screen.getByText(/try 3/i)).toBeInTheDocument();
    expect(screen.getByText(/waiting on one pod/i)).toBeInTheDocument();
  });

  it("offers a way to stop, and stopping calls back", async () => {
    const onCancelDrain = vi.fn();
    await wrap(dialog(running(), { onCancelDrain }));

    await userEvent.click(
      screen.getByRole("button", { name: /stop draining/i })
    );

    expect(onCancelDrain).toHaveBeenCalledOnce();
  });

  /** Leaving is allowed; it just does not stop the cluster doing the work. */
  it("says that closing the window does not stop it", async () => {
    await wrap(dialog(running()));

    expect(screen.getByText(/does not stop the drain/i)).toBeInTheDocument();
  });

  /**
   * The panel said leaving was fine while the dialog refused to close — the
   * same shape of lie the whole change exists to remove.
   */
  it("lets you leave, having said that leaving is fine", async () => {
    const onOpenChange = vi.fn();
    await wrap(dialog(running(), { onOpenChange }));

    await userEvent.keyboard("{Escape}");

    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  /** An eviction is a graceful delete: accepted is not gone. */
  it("counts what has been accepted but has not left yet", async () => {
    await wrap(dialog(running({ leaving: 4 })));

    expect(screen.getByText(/4 are on their way out/i)).toBeInTheDocument();
    expect(screen.getByText(/8 pods moved off/i)).toBeInTheDocument();
    expect(screen.queryByText(/12 pods moved off/i)).toBeNull();
  });

  /** One eviction got no answer while another pod is still waiting on a budget. */
  it("does not claim zero departures while a retry and an unanswered eviction coexist", async () => {
    await wrap(
      dialog(
        running({
          evicted: 0,
          refused: [
            refused({
              name: "unconfirmed",
              refusal: "unanswered",
              message: "gateway returned 503",
            }),
            refused({ name: "waiting", refusal: "notNow" }),
          ],
        })
      )
    );
    expect(screen.getByText(/waiting on one pod/i)).toBeVisible();
    expect(
      screen.getByText(/no answer for one eviction request/i)
    ).toBeVisible();
    expect(screen.getByText("prod/unconfirmed")).toBeVisible();
    expect(screen.getByText("prod/waiting")).toBeVisible();
    expect(screen.queryByText(/0 pods moved off/i)).toBeNull();
  });

  /**
   * `startNodeDrain` is a round trip and the dialog is up for all of it. A
   * Stop button that does nothing is worse than no button.
   */
  it("can be stopped before the drain has a handle", async () => {
    const onCancelDrain = vi.fn();
    await wrap(
      dialog({ phase: "starting", node: "node-7" }, { onCancelDrain })
    );

    await userEvent.click(
      screen.getByRole("button", { name: /stop draining/i })
    );

    expect(onCancelDrain).toHaveBeenCalledOnce();
  });

  /** The first attempt is not worth announcing as a retry. */
  it("does not call the first look a retry", async () => {
    await wrap(dialog(running({}, 1)));

    expect(screen.queryByText(/try 1/i)).not.toBeInTheDocument();
  });
});

describe("reading how a drain ended", () => {
  const ended = (
    outcome: "drained" | "stopped" | "cancelled",
    over: Partial<DrainReport> = {},
    stoppedByUser = false
  ): DrainState => ({
    phase: "done",
    stoppedByUser,
    node: "node-7",
    outcome,
    report: report(over),
    message: null,
  });

  /** A confirmed success and an unread ending must not look alike in either report. */
  it("uses the success tone only for a confirmed drained node", async () => {
    await wrap(dialog(ended("drained", { refused: [] })));
    expect(screen.getByText("The node is drained.")).toHaveClass("text-ok");
  });

  /** A stop before the first write has no uncertain cordon to warn about. */
  it.each([true, false])(
    "warns about a cancelled cordon only if its answer is missing, unanswered %s",
    async (cordonUnanswered) => {
      await wrap(
        dialog(
          ended("cancelled", { evicted: 0, refused: [], cordonUnanswered })
        )
      );
      const warning = screen.queryByText(
        /check the node before draining again/i
      );
      if (cordonUnanswered) {
        expect(warning).toBeVisible();
        expect(screen.queryByText(/0 pods moved off/i)).toBeNull();
      } else expect(warning).toBeNull();
      expect(screen.getByText("The drain was cancelled.")).toHaveClass(
        "text-fg-mid"
      );
    }
  );

  it("names every pod that stayed and why", async () => {
    await wrap(
      dialog(
        ended("stopped", {
          refused: [
            refused(),
            refused({
              name: "batch-1",
              namespace: "ops",
              refusal: "nothingWouldReplaceIt",
            }),
          ],
        })
      )
    );

    expect(screen.getByText("prod/api-7f9")).toBeInTheDocument();
    expect(screen.getByText(/refused for now/i)).toBeInTheDocument();
    expect(screen.getByText("ops/batch-1")).toBeInTheDocument();
    expect(screen.getByText(/nothing would replace it/i)).toBeInTheDocument();
  });

  /**
   * A 429 is not knowably the budget — Kubernetes answers the same code when
   * it is pacing itself, and nothing in the response tells the two apart. So
   * the line hedges, on purpose.
   */
  it("does not claim the budget was the reason", async () => {
    await wrap(dialog(ended("cancelled")));

    expect(
      screen.getByText(/usually a disruption budget/i)
    ).toBeInTheDocument();
  });

  /** The two lists mean different things and get different advice. */
  it("tells apart what is waiting from what will never move", async () => {
    await wrap(
      dialog(
        ended("stopped", {
          refused: [refused({ refusal: "holdsLocalData" })],
        })
      )
    );

    expect(
      screen.getByText(/needs an answer only you can give/i)
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/usually a disruption budget/i)
    ).not.toBeInTheDocument();
  });

  /** When the app has no name for a failure, the server's own words run. */
  it("quotes the server for a failure it cannot name", async () => {
    await wrap(
      dialog(
        ended("stopped", {
          refused: [
            refused({
              refusal: "other",
              message: 'pods "api-7f9" is forbidden',
            }),
          ],
        })
      )
    );

    expect(screen.getByText(/is forbidden/)).toBeInTheDocument();
  });

  /** The counts have to add up to what was on the node. */
  it("accounts for the pods it neither moved nor was refused", async () => {
    await wrap(
      dialog(ended("stopped", { alreadyGone: 2, daemonsetPodsLeft: 3 }))
    );

    expect(screen.getByText(/3 DaemonSet pods stay/i)).toBeInTheDocument();
    expect(
      screen.getByText(/2 pods had already gone on their own/i)
    ).toBeInTheDocument();
  });

  it("says who stopped it when it was the operator", async () => {
    await wrap(dialog(ended("cancelled", {}, true)));

    expect(screen.getByText(/you stopped the drain/i)).toBeInTheDocument();
  });

  /** A cancelled eviction could be in flight, and accepted evictions need not have left the node. */
  it("keeps accepted departures distinct from confirmed moves in the final report", async () => {
    await wrap(
      dialog(ended("cancelled", { evicted: 5, leaving: 3, alreadyGone: 2 }))
    );
    expect.soft(screen.queryByText(/2 pods moved off/i)).not.toBeNull();
    expect.soft(screen.queryByText(/3 are on their way out/i)).not.toBeNull();
    expect.soft(screen.queryByText(/2 pods had already gone/i)).not.toBeNull();
    expect
      .soft(screen.queryByText(/eviction was refused or skipped for one pod/i))
      .not.toBeNull();
    expect
      .soft(screen.queryByText(/check the node before draining again/i))
      .not.toBeNull();
    expect(
      screen.queryByText(/5 pods moved off|one pod stayed on the node/i)
    ).toBeNull();
  });

  /**
   * Two different failures wear the same word. This one broke while running,
   * so it still knows what it had already moved; the `failed` phase below is
   * the command being refused before any drain existed, and knows nothing.
   */
  it("keeps the count when a running drain breaks", async () => {
    await wrap(
      dialog({
        phase: "done",
        node: "node-7",
        outcome: "failed",
        report: report({ evicted: 9, refused: [] }),
        message: "the connection was reset",
      })
    );

    expect(screen.getByText(/the drain broke/i)).toBeInTheDocument();
    expect(screen.getByText(/9 pods moved off/i)).toBeInTheDocument();
    expect(screen.getByText(/connection was reset/i)).toBeInTheDocument();
  });

  /** A drain that never started is its own state, not an empty report. */
  it("shows what broke when the drain could not start", async () => {
    await wrap(
      dialog({
        phase: "failed",
        node: "node-7",
        message: "the connection was reset",
        refused: false,
      })
    );

    expect(screen.getByText(/the drain broke/i)).toBeInTheDocument();
    expect(screen.getByText(/connection was reset/)).toBeInTheDocument();
    // Nothing is running, so there is nothing to stop.
    expect(
      screen.queryByRole("button", { name: /stop draining/i })
    ).not.toBeInTheDocument();
  });
});

describe("a drain the cluster refused", () => {
  /** One known refusal and two requests without an answer must not become three refusals. */
  it.each(["unanswered", "cancelled"] as const)(
    "separates missing eviction replies from refusals when the drain was %s",
    async (outcome) => {
      await wrap(
        dialog({
          phase: "done",
          outcome,
          node: "node-7",
          message: null,
          report: report({
            evicted: 4,
            leaving: 1,
            refused: [
              refused({ name: "blocked", refusal: "holdsLocalData" }),
              refused({
                name: "ambiguous",
                refusal: "unanswered",
                message: "gateway returned 503",
              }),
              refused({ name: "lost", refusal: "unanswered" }),
            ],
          }),
        })
      );
      expect.soft(screen.queryByText(/3 pods moved off/i)).toBeVisible();
      expect.soft(screen.queryByText(/one is on its way out/i)).toBeVisible();
      expect
        .soft(
          screen.queryByText(/eviction was refused or skipped for one pod/i)
        )
        .toBeVisible();
      expect
        .soft(screen.queryByText(/no answer for 2 eviction requests/i))
        .toBeVisible();
      expect.soft(screen.queryByText("prod/ambiguous")).toBeVisible();
      expect.soft(screen.queryByText(/gateway returned 503/)).toBeVisible();
      expect.soft(screen.queryByText("prod/lost")).toBeVisible();
      expect
        .soft(screen.queryByText(/no reply to the eviction request/i))
        .toBeVisible();
      expect
        .soft(screen.queryByText(/check the node before draining again/i))
        .toBeVisible();
      expect
        .soft(
          screen.queryByText(
            /nothing here changes by waiting|refused or skipped for 3 pods|the drain broke/i
          )
        )
        .toBeNull();
      expect(
        screen.getByText(
          outcome === "cancelled"
            ? "The drain was cancelled."
            : "The outcome of the drain is unknown."
        )
      ).toHaveClass("text-fg-mid");
    }
  );

  /** An unanswered cordon can have taken effect before any pods were considered. */
  it("reports an unanswered node write without declaring a rejection or zero moves", async () => {
    await wrap(
      dialog({
        phase: "done",
        node: "node-7",
        outcome: "unanswered",
        report: report({ evicted: 0, refused: [] }),
        message: "cordon timed out",
      })
    );
    expect(
      screen.getByText("The outcome of the drain is unknown.")
    ).toHaveClass("text-fg-mid");
    expect(screen.getByText(/cordon timed out/)).toBeVisible();
    expect(
      screen.getByText(/check the node before draining again/i)
    ).toBeVisible();
    expect(
      screen.queryByText(
        /pods moved off|refused or skipped|the drain broke|the cluster refused/i
      )
    ).toBeNull();
  });

  /**
   * A cordon the cluster refused read "The drain broke. 0 pods moved off."
   * beside Scale, Restart and Delete saying the cluster refused. Fails if a
   * refusal, before or during the drain, is told as a drain that broke.
   */
  it("says the cluster refused it, before the drain started and after", async () => {
    const { unmount } = await wrap(
      dialog({
        phase: "failed",
        node: "node-7",
        message: 'nodes "node-7" is forbidden',
        refused: true,
      })
    );
    expect(screen.getByText("The cluster refused the drain.")).toHaveClass(
      "text-warn"
    );
    expect(screen.queryByText(/the drain broke/i)).not.toBeInTheDocument();
    unmount();

    await wrap(
      dialog({
        phase: "done",
        node: "node-7",
        outcome: "refused",
        report: report({ evicted: 0, refused: [] }),
        message: 'nodes "node-7" is forbidden',
      })
    );
    expect(screen.getByText("The cluster refused the drain.")).toHaveClass(
      "text-warn"
    );
    expect(screen.queryByText(/the drain broke/i)).not.toBeInTheDocument();
  });

  /** Fails if the dialog opened from the node's own page sends the reader to open that node. */
  it("does not offer to open the node from the node's own page", async () => {
    const { unmount } = await wrap(dialog({ phase: "idle" }));
    expect(screen.getByText("Open the node first")).toBeInTheDocument();
    unmount();
    await wrap(dialog({ phase: "idle" }, { onItsPage: true }));
    expect(screen.queryByText("Open the node first")).not.toBeInTheDocument();
  });
});

const PROD = "prod-eu-1";

describe("draining a node on critical infrastructure", () => {
  beforeEach(() => {
    useClusterIdentityStore.setState({ marks: {} });
    useClusterStore.setState({ currentContext: PROD, isConnected: true });
    useClusterIdentityStore.getState().setCritical(PROD, true);
  });

  afterEach(() => {
    useClusterIdentityStore.setState({ marks: {} });
    useClusterStore.setState({ currentContext: null, isConnected: false });
  });

  /**
   * A drain ends pods the cluster will not bring back, so on the marked
   * cluster it takes the same typed-name gate the confirmations do; without
   * it the drain was a single click on the one screen that reads like a
   * report rather than a decision.
   */
  it("holds the drain until the cluster's name is typed", async () => {
    const onConfirm = vi.fn();
    await wrap(dialog({ phase: "idle" }, { onConfirm }));

    const drain = screen.getByRole("button", { name: /drain/i });
    expect(screen.getByRole("alert")).toHaveTextContent(PROD);
    expect(drain).toBeDisabled();

    await userEvent.type(screen.getByPlaceholderText(PROD), PROD);
    expect(drain).toBeEnabled();

    await userEvent.click(drain);
    expect(onConfirm).toHaveBeenCalledWith("node-7", {
      evictUnmanagedPods: false,
      evictPodsWithEmptydir: false,
      tellMeWhen: false,
    });
  });
});

describe("a drain whose ending never arrived", () => {
  /** A local stop happened before any request could have reached Kubernetes. */
  it("says that a local stop never started the drain and makes no eviction claims", async () => {
    await wrap(
      dialog({
        phase: "done",
        node: "node-7",
        outcome: "cancelled",
        neverStarted: true,
        stoppedByUser: true,
        report: null,
        message: null,
      })
    );
    expect(screen.getByText(/cancelled before it started/i)).toBeVisible();
    expect(
      screen.queryByText(
        /the outcome is unknown|eviction request|pods moved off/i
      )
    ).toBeNull();
  });

  /** Without even a progress report a timeout cannot support a count of zero. */
  it("names the missing report instead of claiming no pods moved", async () => {
    await wrap(
      dialog({
        phase: "done",
        node: "node-7",
        outcome: null,
        report: null,
        message: null,
      })
    );
    expect(screen.getByText(/no drain report arrived/i)).toBeVisible();
    expect(screen.getByText(/no drain report arrived/i)).toHaveClass(
      "text-fg-mid"
    );
    expect(
      screen.queryByText(/pods moved off|you stopped the drain/i)
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Stop draining" })).toBeNull();
  });

  /**
   * The backend no longer runs it and the window was never told how it
   * ended. Fails if the dialog names an outcome nobody reported, or still
   * offers to stop it.
   */
  it("says it is over and that the ending was lost, with the last report", async () => {
    await wrap(
      dialog({
        phase: "done",
        node: "node-7",
        outcome: null,
        report: report(),
        message: null,
      })
    );

    expect(
      screen.getByText(/the report of how it ended was lost/)
    ).toBeInTheDocument();
    expect(screen.getByText(/the report of how it ended was lost/)).toHaveClass(
      "text-fg-mid"
    );
    expect(screen.getByText(/api-7f9/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Stop draining" })).toBeNull();
    expect(screen.queryByText(/The drain stopped|You stopped/)).toBeNull();
  });
});
