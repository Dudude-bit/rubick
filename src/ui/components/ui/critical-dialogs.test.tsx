import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DangerousConfirmDialog } from "@/components/ui/dangerous-confirm-dialog";
import { useClusterIdentityStore } from "@/stores/clusterIdentityStore";
import { useClusterStore } from "@/stores/clusterStore";
import { useWriteLog } from "@/stores/writeLogStore";

const PROD = "prod-eu-1";

beforeEach(() => {
  useClusterIdentityStore.setState({ marks: {} });
  useClusterStore.setState({ currentContext: PROD, isConnected: true });
});

const confirmButton = () => screen.getByRole("button", { name: "Delete" });

it("names an ordinary cluster and checks an unanswered delete before another click or Enter", async () => {
  const onConfirm = vi
    .fn()
    .mockRejectedValue({ code: "TIMEOUT_ERROR", message: "timed out" });
  const check = vi
    .fn()
    .mockResolvedValueOnce("unknown")
    .mockResolvedValueOnce("present");
  render(
    <DangerousConfirmDialog
      open
      title="Delete payments?"
      confirmationText="payments"
      confirmLabel="Delete"
      onOpenChange={() => {}}
      onConfirm={onConfirm}
      checkDeletion={check}
    />
  );
  expect(screen.getByText(PROD)).toBeVisible();
  const input = screen.getByRole("textbox");
  fireEvent.change(input, { target: { value: "payments" } });
  fireEvent.click(confirmButton());
  const verify = await screen.findByRole("button", { name: "Check status" });
  fireEvent.click(confirmButton());
  fireEvent.keyDown(input, { key: "Enter" });
  expect(onConfirm).toHaveBeenCalledTimes(1);
  fireEvent.click(verify);
  await waitFor(() => expect(verify).toBeEnabled());
  expect(confirmButton()).toBeDisabled();
  fireEvent.click(verify);
  await waitFor(() => expect(input).toHaveValue(""));
  expect(confirmButton()).toBeDisabled();
  fireEvent.change(input, { target: { value: "payments" } });
  expect(confirmButton()).toBeEnabled();
});

describe("a plain confirmation on critical infrastructure", () => {
  /** Without the gate a deletion on the marked cluster is one click, exactly what the mark exists to stop. */
  it("holds the button until the cluster's name is typed", () => {
    useClusterIdentityStore.getState().setCritical(PROD, true);
    const onConfirm = vi.fn();
    render(
      <ConfirmDialog
        open
        title="Delete payments?"
        confirmLabel="Delete"
        onOpenChange={() => {}}
        onConfirm={onConfirm}
      />
    );

    expect(screen.getByRole("alert")).toHaveTextContent(PROD);
    expect(confirmButton()).toBeDisabled();

    fireEvent.change(screen.getByPlaceholderText(PROD), {
      target: { value: "prod-eu-2" },
    });
    expect(confirmButton()).toBeDisabled();

    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: PROD },
    });
    expect(confirmButton()).toBeEnabled();
    fireEvent.click(confirmButton());
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  /** A guard armed by the name alone would fire on `product-catalog-dev` until someone found the setting. */
  it("asks nothing of a cluster that merely looks like production", () => {
    render(
      <ConfirmDialog
        open
        title="Delete payments?"
        confirmLabel="Delete"
        onOpenChange={() => {}}
        onConfirm={() => {}}
      />
    );
    expect(screen.queryByRole("alert")).toBeNull();
    expect(confirmButton()).toBeEnabled();
  });
});

describe("a typed confirmation on critical infrastructure", () => {
  /** Typing the pod's name proves nothing about which cluster the pod is on. */
  it("asks for the cluster's name instead of the object's", () => {
    useClusterIdentityStore.getState().setCritical(PROD, true);
    const onConfirm = vi.fn();
    render(
      <DangerousConfirmDialog
        open
        title="Delete payments?"
        confirmationText="payments"
        confirmLabel="Delete"
        onOpenChange={() => {}}
        onConfirm={onConfirm}
      />
    );

    expect(screen.getByText(PROD, { selector: "code" })).toBeInTheDocument();
    const input = screen.getByRole("textbox");
    fireEvent.change(input, { target: { value: "payments" } });
    expect(confirmButton()).toBeDisabled();

    fireEvent.change(input, { target: { value: PROD } });
    expect(confirmButton()).toBeEnabled();
  });

  /**
   * A caller that closes the dialog itself after a success flips `open` and
   * fires no onOpenChange, so the typed name stayed in the field: the next
   * uninstall or delete on a critical cluster opened already confirmed.
   */
  it("forgets the typed name when its caller closes it, so the next target is typed again", () => {
    useClusterIdentityStore.getState().setCritical(PROD, true);
    const dialog = (target: string | null) => (
      <DangerousConfirmDialog
        open={target !== null}
        title="Uninstall release"
        confirmationText={target ?? ""}
        confirmLabel="Delete"
        onOpenChange={() => {}}
        onConfirm={() => {}}
      />
    );
    const { rerender } = render(dialog("redis"));
    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: PROD },
    });
    expect(confirmButton()).toBeEnabled();

    rerender(dialog(null));
    rerender(dialog("postgres"));

    expect(screen.getByRole("textbox")).toHaveValue("");
    expect(confirmButton()).toBeDisabled();
  });

  it("asks for the object's name everywhere else", () => {
    render(
      <DangerousConfirmDialog
        open
        title="Delete payments?"
        confirmationText="payments"
        confirmLabel="Delete"
        onOpenChange={() => {}}
        onConfirm={() => {}}
      />
    );
    expect(
      screen.getByText("payments", { selector: "code" })
    ).toBeInTheDocument();
    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: "payments" },
    });
    expect(confirmButton()).toBeEnabled();
  });
});

describe("a typed-name delete the cluster refused", () => {
  /** Fails if a refused delete leaves no trace in Activity once its dialog is closed, as the plain confirmation's does. */
  it("is kept with the writes that did not go through", async () => {
    useWriteLog.setState({ records: [] });
    const refusal = Object.assign(new Error("deployments is forbidden"), {
      code: "PERMISSION_DENIED",
    });
    render(
      <DangerousConfirmDialog
        open
        title="Delete payments?"
        confirmationText="payments"
        confirmLabel="Delete"
        onOpenChange={() => {}}
        onConfirm={() => Promise.reject(refusal)}
      />
    );
    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: "payments" },
    });
    fireEvent.click(confirmButton());
    await waitFor(() =>
      expect(useWriteLog.getState().records).toMatchObject([
        { title: "Delete payments", context: PROD, outcome: "refused" },
      ])
    );
  });
});
