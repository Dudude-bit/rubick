import { afterEach, describe, it, expect, vi } from "vite-plus/test";
import { screen } from "@testing-library/react";

import { WorkloadOverview, CountBlock } from "./workload-overview";
import { useGovernanceFindings } from "./use-governance-findings";
import { FindingsBlock } from "../../-object/ProblemTone";
import { Composition } from "@/components/object/detail-blocks";
import type { ConnectionsQuery } from "@/hooks/useConnections";
import type { ObjectFacts, ResourceConnections } from "@/generated/types";
import { useLocaleStore } from "@/stores/localeStore";
import { renderWithRouter } from "@/test/render";
import { cannotAllowOf } from "@/lib/governance";

vi.mock("@/hooks/useWorkloadScaler", () => ({
  useWorkloadScaler: vi.fn(() => ({
    available: true,
    pending: false,
    unread: false,
    stories: [],
    error: null,
  })),
}));
vi.mock("@/components/object/WorkloadScaler", () => ({
  WorkloadScaler: () => <div data-testid="workload-scaler" />,
}));

const subject = {
  kind: "StatefulSet",
  name: "stateful-demo",
  namespace: "k8s-gui-test",
  existence: "present" as const,
  facts: null,
};

function conns(...governing: ObjectFacts[]): ResourceConnections {
  return {
    subject,
    edges: governing.map((facts, at) => ({
      from: {
        kind:
          facts.kind === "autoscaler"
            ? "HorizontalPodAutoscaler"
            : "PodDisruptionBudget",
        name: facts.kind === "autoscaler" ? `hpa-${at}` : `pdb-${at}`,
        namespace: "k8s-gui-test",
        existence: "present" as const,
        facts,
      },
      to: subject,
      relation: { verb: "governs" as const, selector: null },
    })),
    stops: [],
    published: [],
    notLookedAt: [],
  };
}

const autoscaler = (
  over: Partial<Extract<ObjectFacts, { kind: "autoscaler" }>> = {}
) =>
  ({
    kind: "autoscaler",
    uid: "hpa-uid",
    minReplicas: 1,
    maxReplicas: 3,
    currentReplicas: 3,
    desiredReplicas: 3,
    metrics: [
      { name: "cpu", source: "resource", target: "80%", current: "4%" },
    ],
    conditions: [],
    lastScaleTime: null,
    ...over,
  }) as ObjectFacts;

const budget = (
  over: Partial<Extract<ObjectFacts, { kind: "budget" }>> = {}
) => {
  const counts = { desiredHealthy: 2, expectedPods: 3, ...over };
  return {
    kind: "budget",
    minAvailable: "2",
    maxUnavailable: null,
    disruptionsAllowed: 0,
    currentHealthy: 2,
    conditions: [],
    cannotAllow: cannotAllowOf(counts.desiredHealthy, counts.expectedPods),
    ...counts,
  } as ObjectFacts;
};

/** Only `data` is read, and a real query here would need a whole client. */
const query = (data: ResourceConnections | undefined) =>
  ({ data }) as ConnectionsQuery;

// The page frame draws the findings above the block; drawn together here as the page does.
function Overview({ governance }: { governance?: ConnectionsQuery }) {
  const findings = useGovernanceFindings(governance);
  return (
    <>
      <FindingsBlock findings={findings} />
      <CountBlock title="Replicas" subject="what runs" governance={governance}>
        <Composition
          total={3}
          label="replicas wanted"
          segments={[{ label: "ready", count: 3, tone: "ok" }]}
        />
      </CountBlock>
    </>
  );
}

function renderBlock(governance?: ConnectionsQuery) {
  return renderWithRouter(<Overview governance={governance} />, {
    at: "/c/prod/statefulsets/k8s-gui-test/stateful-demo",
    route: "/c/$cluster/$",
  });
}

describe("CountBlock", () => {
  it("renders no Set by row for a workload nothing scales", async () => {
    await renderBlock(query(conns()));

    expect(screen.queryByText("Set by")).toBeNull();
    expect(screen.queryByText("Now")).toBeNull();
    expect(screen.queryByText("A drain waits")).toBeNull();
    // The common case is still a bar and its legend, not an empty block.
    expect(screen.getByText("replicas wanted")).toBeInTheDocument();
  });

  it("renders no rows at all before the neighbourhood has answered", async () => {
    await renderBlock(query(undefined));

    expect(screen.queryByText("Set by")).toBeNull();
    expect(screen.getByText("replicas wanted")).toBeInTheDocument();
  });

  it("lets the bar own the count — the autoscaler never restates it", async () => {
    await renderBlock(query(conns(autoscaler())));

    expect(screen.getByText("Set by")).toBeInTheDocument();
    // `3 running · 3 wanted` is the same number the bar above it is drawing.
    expect(screen.queryByText(/running/)).toBeNull();
    expect(screen.queryByText(/wanted/)).not.toBe(null);
    expect(screen.queryByText(/3 wanted/)).toBeNull();
    // Exactly one element states the count itself.
    expect(screen.getAllByText("3")).toHaveLength(1);
  });

  it("keeps the autoscaler's range and its reading", async () => {
    await renderBlock(query(conns(autoscaler({ lastScaleTime: null }))));

    expect(screen.getByText(/1 to 3 replicas/)).toBeInTheDocument();
    expect(screen.getByText("cpu")).toBeInTheDocument();
    expect(screen.getByText(/against 80%/)).toBeInTheDocument();
  });

  /**
   * "cpu no reading" in amber on a Deployment scaled to zero,
   * which has no pod to read. Fails if that expected absence is drawn as a
   * warning, or a missing reading with pods running is no longer one.
   */
  it("draws a missing reading neutral where nothing runs, and amber where pods run", async () => {
    const unread = [
      { name: "cpu", source: "resource", target: "80%", current: null },
    ];
    const { unmount } = await renderBlock(
      query(conns(autoscaler({ currentReplicas: 0, metrics: unread })))
    );
    expect(screen.getByTestId("hpa-no-reading")).toHaveClass("text-fg-fnt");
    expect(screen.getByTestId("hpa-no-reading")).not.toHaveClass("text-warn");
    unmount();

    await renderBlock(query(conns(autoscaler({ metrics: unread }))));
    expect(screen.getByTestId("hpa-no-reading")).toHaveClass("text-warn");
  });

  /** Issue #178: the block described the autoscaler and gave no way to change it. */
  it("offers the editor beside the autoscaler it names", async () => {
    await renderBlock(query(conns(autoscaler({ lastScaleTime: null }))));
    expect(
      screen.getByRole("button", { name: /Edit YAML/ })
    ).toBeInTheDocument();
  });

  it("reduces a budget that is doing its job to one clause", async () => {
    await renderBlock(query(conns(budget())));

    expect(screen.getByText("A drain waits")).toBeInTheDocument();
    expect(
      screen.getByText(/keeps at least 2 available; no disruption allowed/)
    ).toBeInTheDocument();
    // The three-line paragraph explaining a healthy state is what went.
    expect(screen.queryByText(/which is the budget doing its job/)).toBeNull();
  });

  it("warns about a budget that requires every pod it covers", async () => {
    await renderBlock(
      query(
        conns(
          budget({
            minAvailable: "1",
            currentHealthy: 1,
            desiredHealthy: 1,
            expectedPods: 1,
          })
        )
      )
    );

    expect(
      screen.getByText(/cannot allow any disruption: it requires 1 healthy/)
    ).toBeInTheDocument();
  });

  it("keeps the sentence for a budget below its own floor", async () => {
    await renderBlock(
      query(conns(budget({ currentHealthy: 1, desiredHealthy: 2 })))
    );

    expect(
      screen.getByText(/is below its own floor: 1 healthy, 2 required/)
    ).toBeInTheDocument();
  });
});

describe("WorkloadOverview scaling seam", () => {
  /** The shared overview owns the provider block while ordinary content keeps its order. */
  it("renders the scaling seam for a workload subject", async () => {
    await renderWithRouter(
      <WorkloadOverview
        scalingSubject={{
          kind: "Deployment",
          namespace: "shop",
          name: "payments",
        }}
        count={<div>count</div>}
      />,
      { at: "/c/prod/deployments/shop/payments", route: "/c/$cluster/$" }
    );
    expect(screen.getByTestId("workload-scaler")).toBeInTheDocument();
    expect(screen.getByText("count")).toBeInTheDocument();
  });
});

describe("CountBlock in Russian", () => {
  afterEach(() => useLocaleStore.setState({ choice: null }));

  /**
   * The caption joined its two clauses with ", and ", the autoscaler row was
   * labelled "Now" over "no reading against 80%", and a budget "keeps" its
   * floor: English words inside a Russian sentence.
   */
  it("says who sets the count and what a drain waits on in the reader's words", async () => {
    useLocaleStore.setState({ choice: "ru" });
    await renderBlock(
      query(
        conns(
          autoscaler({
            metrics: [
              { name: "cpu", source: "resource", target: "80%", current: null },
            ],
          }),
          budget()
        )
      )
    );
    const text = document.body.textContent ?? "";
    expect(text).toContain("кто его задаёт и ");
    expect(text).toContain("Сейчас");
    expect(text).toContain("нет показаний");
    expect(text).toContain("при цели 80%");
    expect(text).toContain("держит ");
    for (const english of [", and ", "Now", "no reading", "against", "keeps"])
      expect(text).not.toContain(english);
  });
});
