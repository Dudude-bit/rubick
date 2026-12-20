import { describe, expect, it, vi } from "vite-plus/test";
import { fireEvent, render, screen } from "@testing-library/react";

import { en } from "@/i18n/catalogue";
import { TONE_TEXT } from "@/lib/tone";
import { renderWithRouter } from "@/test/render";
import { ControllerLine, Fact, OperatorActionButton } from "./operator-kit";
import { OperatorStrip } from "./cloudnativepg/page";
import { OperatorStrip as ScyllaStrip } from "./scylla/page";

const UNREADABLE = en.operators.deploymentsUnreadable;
const wrap = (ui: React.ReactElement) =>
  renderWithRouter(ui, { at: "/c/prod", route: "/c/$cluster" });

describe("the controller's line on an operator page", () => {
  /** An unbroken selector used to push every controller fact beyond a narrow window. */
  it("lets a long controller selector wrap within its fact", () => {
    const selector = "app.kubernetes.io/name=cloudnative-pg";
    render(<Fact label="Controller">{selector}</Fact>);
    const value = screen.getByText(selector);
    expect(value.parentElement).toHaveClass("min-w-0");
    expect(value).toHaveClass("wrap-anywhere");
  });

  /** A refused Deployment list is "could not look", never "not running". */
  it("says the Deployments could not be read rather than that none exists", async () => {
    await wrap(
      <ControllerLine
        controller={null}
        missing="no controller"
        known={false}
        reason="deployments is forbidden"
      />
    );
    expect(screen.getByText(UNREADABLE)).toHaveAttribute(
      "title",
      "deployments is forbidden"
    );
    expect(screen.queryByText("no controller")).toBeNull();
  });

  /**
   * "Could not look" and "not there" were both painted `text-warn`, so only
   * the words told them apart. Fails if the unread line takes the missing
   * line's colour again.
   */
  it("paints a controller it could not look for apart from one that is missing", async () => {
    await wrap(
      <>
        <ControllerLine
          controller={null}
          missing="no controller"
          known={false}
        />
        <ControllerLine controller={null} missing="no controller" known />
      </>
    );
    const unread = screen.getByText(UNREADABLE);
    const missing = screen.getByText("no controller");
    expect(missing).toHaveClass("text-warn");
    expect(unread).toHaveClass(TONE_TEXT.unknown);
    expect(unread).not.toHaveClass("text-warn");
  });

  it("names a controller short of its replicas in red", async () => {
    await wrap(
      <ControllerLine
        controller={{
          name: "cnpg",
          namespace: "cnpg-system",
          ready: 0,
          desired: 1,
        }}
        missing="no controller"
        known
      />
    );
    expect(screen.getByRole("link", { name: "cnpg 0/1" })).toHaveClass(
      "text-err"
    );
  });

  /**
   * The CloudNativePG strip drew "no Deployment carries the label" when the
   * operator read itself failed and nothing had been looked at.
   */
  it("does not claim an absent operator when the operator read failed", async () => {
    await wrap(<OperatorStrip operator={undefined} pending={false} />);
    expect(screen.getByText(UNREADABLE)).toBeInTheDocument();
    expect(screen.queryByText(en.operators.controllerNotFound)).toBeNull();
  });
});

describe("whether the reader can act, on an operator's tab", () => {
  const controller = {
    controller: null,
    controllerKnown: true,
    controllerReason: null,
    version: null,
    checkedAt: Date.now(),
  };
  const fact = () => screen.getByText(en.operators.canActFact).parentElement!;

  /**
   * A namespace-scoped reader may patch their own Clusters and no others:
   * the tab said "refused", the cluster-wide answer, beside rows that
   * offered the action. Fails if either verb is worded from the
   * cluster-wide answer alone, on either operator's tab.
   */
  it("says a reader allowed on some is allowed on some, not refused", async () => {
    await wrap(
      <OperatorStrip
        pending={false}
        operator={{
          ...controller,
          canPatchClusters: false,
          canCreateBackups: false,
          patchOn: new Map([
            ["shop/main", true],
            ["billing/main", false],
          ]),
          createIn: new Map([
            ["shop", false],
            ["billing", false],
          ]),
        }}
      />
    );
    expect(fact()).toHaveTextContent(
      `patch clusters: ${en.operators.allowedOnSome}`
    );
    expect(fact()).toHaveTextContent(`create backups: ${en.operators.refused}`);
  });

  /** Scylla's tab words the same fact. Fails if it reads the cluster-wide answer alone. */
  it("says the same of a ScyllaCluster reader allowed on some", async () => {
    await wrap(
      <ScyllaStrip
        pending={false}
        operator={{
          operator: null,
          operatorKnown: true,
          operatorReason: null,
          manager: null,
          managerKnown: true,
          managerReason: null,
          version: null,
          canPatchClusters: false,
          patchOn: new Map([
            ["shop/main", true],
            ["billing/main", false],
          ]),
          checkedAt: Date.now(),
        }}
      />
    );
    expect(fact()).toHaveTextContent(
      `patch scyllaclusters: ${en.operators.allowedOnSome}`
    );
  });
});

describe("an operator action that cannot run", () => {
  /** The control stays, disabled, and says why — it does not vanish. */
  it("stays on screen, disabled, with its reason", () => {
    const pick = vi.fn();
    render(
      <OperatorActionButton
        action={{
          explains: "actionFenceExplained",
          reason: "refusedPatch",
          danger: true,
        }}
        label="Fence"
        busy={false}
        onPick={pick}
      />
    );
    const button = screen.getByRole("button", { name: /Fence/ });
    expect(button).toBeDisabled();
    expect(button).toHaveTextContent(en.operators.refusedPatch);
    fireEvent.click(button);
    expect(pick).not.toHaveBeenCalled();
  });

  /**
   * A sentence with a placeholder cannot be said from its key alone. Fails
   * if the tooltip of Backup now prints `{method}` instead of the method.
   */
  it("says on hover the explanation it was handed, placeholders filled", () => {
    render(
      <OperatorActionButton
        action={{
          explains: "actionBackupExplained",
          reason: null,
          danger: false,
        }}
        label="Backup now"
        explained="with method volumeSnapshot"
        busy={false}
        onPick={vi.fn()}
      />
    );
    expect(screen.getByRole("button", { name: "Backup now" })).toHaveAttribute(
      "title",
      "with method volumeSnapshot"
    );
  });
});
