import { useState } from "react";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type {
  DebugOperation,
  AccessQuery,
  DebugResult,
} from "@/generated/types";

const checkAccess = vi.hoisted(() => vi.fn());
const startEphemeral = vi.hoisted(() => vi.fn());
const startCopyPod = vi.hoisted(() => vi.fn());
const shown = vi.hoisted(() => vi.fn());
const deleteDebugPod = vi.hoisted(() => vi.fn(async () => {}));
const timeout = vi.hoisted(() => ({
  notify: (_: DebugOperation) => {},
  error: (_: unknown) => {},
  unread: false,
}));
const cancel = vi.hoisted(() => vi.fn(async (_: DebugOperation) => true));
const leave = vi.hoisted(() => vi.fn());
const keepWaiting = vi.hoisted(() => vi.fn());
vi.mock("@/lib/commands", () => ({
  commands: { checkAccess, deleteDebugPod },
}));
vi.mock("@/components/ui/use-toast", () => ({
  toast: shown,
  useToast: () => ({ toast: shown }),
}));
const operation = vi.hoisted(() => ({
  onReady: (_: DebugResult) => {},
}));
vi.mock("@/hooks", () => ({
  useDebugOperation: (options: {
    onReady: (result: DebugResult) => void;
    onTimeout: (op: DebugOperation) => void;
    onError: (error: unknown) => void;
  }) => ({
    ...((timeout.notify = options.onTimeout), {}),
    ...((operation.onReady = options.onReady), {}),
    ...((timeout.error = options.onError), {}),
    state: timeout.unread ? "unread" : "idle",
    statusReason: timeout.unread ? "cannot read this Pod" : null,
    operation: null,
    startEphemeral,
    startCopyPod,
    cancel,
    leave,
    continueWaiting: keepWaiting,
  }),
}));

const { DebugPodDialog } = await import("./DebugPodDialog");
const { renderWithProviders } = await import("@/test/render");
const { marcoReview, marcoMay } = await import("@/test/marco");
const { useClusterStore } = await import("@/stores/clusterStore");

beforeEach(() => {
  vi.clearAllMocks();
  timeout.unread = false;
  checkAccess.mockReset();
  startEphemeral.mockReset();
  startCopyPod.mockReset();
  useClusterStore.setState((s) => ({
    currentContext: "acme-staging",
    isConnected: true,
    connectionAttemptId: s.connectionAttemptId + 1,
  }));
});

function open(props: Partial<Parameters<typeof DebugPodDialog>[0]> = {}) {
  return renderWithProviders(
    <DebugPodDialog
      expectedUid="source-uid"
      open
      onOpenChange={() => {}}
      podName="left-behind"
      namespace="k8s-gui-test"
      containers={[]}
      kubernetesVersion="v1.31.0"
      onDebugStart={() => {}}
      {...props}
    />
  );
}

const start = () => screen.getByRole("button", { name: "Start Debug" });

/** An ephemeral session adds a container to a workload. It never creates a Pod to delete. */
it("offers no Pod deletion when an ephemeral container times out", async () => {
  checkAccess.mockImplementation(marcoReview);
  open();
  act(() =>
    timeout.notify({
      id: "op",
      context: "development",
      podName: "left-behind",
      podUid: "source-uid",
      namespace: "k8s-gui-test",
      containerName: "debug",
      operationType: "ephemeral",
      createdAt: 1,
      timeoutSeconds: 30,
    })
  );
  expect(
    await screen.findByRole("button", { name: "Keep Waiting" })
  ).toBeEnabled();
  expect(screen.getByRole("button", { name: "Leave" })).toBeEnabled();
  expect(screen.queryByRole("button", { name: "Delete Pod" })).toBeNull();
});

const timedOut = (): DebugOperation => ({
  id: "op",
  context: "development",
  podName: "debug-me",
  podUid: "debug-uid",
  namespace: "tools",
  containerName: "debug",
  operationType: "copyPod",
  createdAt: 1,
  timeoutSeconds: 30,
});

/** A timeout belongs to the debug Pod returned by create, even when another Pod has taken its name. */
it("uses the timed out debug Pod's UID to delete it", async () => {
  checkAccess.mockImplementation(marcoReview);
  open();
  act(() => timeout.notify(timedOut()));
  fireEvent.click(await screen.findByRole("button", { name: "Delete Pod" }));
  await waitFor(() => expect(cancel).toHaveBeenCalledWith(timedOut()));
  await waitFor(() =>
    expect(shown).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Debug Pod deletion request accepted",
        description: "debug-me",
      })
    )
  );
});

/** Leaving a timeout must retire the observation without sending a write. */
it("forgets a timed out operation without deleting the Pod on Leave", async () => {
  checkAccess.mockImplementation(marcoReview);
  open();
  const op = timedOut();
  act(() => timeout.notify(op));
  fireEvent.click(await screen.findByRole("button", { name: "Leave" }));
  expect(leave).toHaveBeenCalledWith(op);
  expect(cancel).not.toHaveBeenCalled();
  expect(deleteDebugPod).not.toHaveBeenCalled();
});

/** The server might already have stored the Pod or added the ephemeral container. */
it("reports an unanswered debug write without claiming failure", async () => {
  checkAccess.mockImplementation(marcoReview);
  open();
  act(() =>
    timeout.error(
      new Error("connection closed", {
        cause: { code: "NO_ANSWER", said: "connection closed" },
      })
    )
  );
  expect(shown).toHaveBeenCalledWith(
    expect.objectContaining({ title: "The cluster did not answer" })
  );
  expect(shown).not.toHaveBeenCalledWith(
    expect.objectContaining({ title: "Debug failed" })
  );
});

/** A denied GET is not a slow start and the retry must not submit a new creation. */
it("names the failed read and offers to check that Pod again", async () => {
  checkAccess.mockImplementation(marcoReview);
  timeout.unread = true;
  open();
  act(() => timeout.notify(timedOut()));
  expect(
    await screen.findByRole("heading", {
      name: "Could not check the debug Pod",
    })
  ).toBeVisible();
  expect(screen.getByText(/development.*tools\/debug-me/)).toBeVisible();
  expect(screen.getByText("cannot read this Pod")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(keepWaiting).toHaveBeenCalledOnce();
  expect(cancel).not.toHaveBeenCalled();
});

describe("DebugPodDialog", () => {
  /**
   * The dialog is mounted with the pod, before the pod's container list has
   * arrived, so a default frozen in `useState` was decided against an empty
   * list: Target Container came up blank and stayed blank however the dialog
   * was opened. It has to be derived, so a list that arrives late is used.
   */
  it("names a target container even when the list arrives after it is mounted", () => {
    const { rerender } = open();
    rerender(
      <DebugPodDialog
        expectedUid="source-uid"
        open
        onOpenChange={() => {}}
        podName="left-behind"
        namespace="k8s-gui-test"
        containers={["pause"]}
        kubernetesVersion="v1.31.0"
        onDebugStart={() => {}}
      />
    );
    expect(
      screen.getByRole("combobox", { name: /target container/i })
    ).toHaveTextContent("pause");
  });

  /** The Files tab opens this for one named container; that one must be chosen. */
  it("prefers the container the caller named over the first one", () => {
    open({ containers: ["app", "sidecar"], preferredTarget: "sidecar" });
    expect(
      screen.getByRole("combobox", { name: /target container/i })
    ).toHaveTextContent("sidecar");
  });

  /**
   * SYS_PTRACE was added to every debug container, and a namespace enforcing
   * Pod Security baseline refused them all. Fails if a start asks for the
   * capability before the reader switched it on, or not after.
   */
  it("asks for process tracing only once the reader switches it on", async () => {
    open({ containers: ["app"] });
    fireEvent.click(start());
    await waitFor(() => expect(startEphemeral).toHaveBeenCalledTimes(1));
    expect(startEphemeral.mock.calls[0][3]).toBe("source-uid");
    expect(startEphemeral.mock.calls[0][2]).toMatchObject({
      traceProcesses: false,
    });

    await userEvent.click(
      screen.getByRole("switch", { name: "Process tracing" })
    );
    fireEvent.click(start());
    await waitFor(() => expect(startEphemeral).toHaveBeenCalledTimes(2));
    expect(startEphemeral.mock.calls[1][2]).toMatchObject({
      traceProcesses: true,
    });
  });

  /** Reading another container's files is what the capability is for, so the Files tab's opening starts with it on, in sight and switchable. */
  it("starts with process tracing on when the caller is after a container's files", async () => {
    open({ containers: ["app"], traceByDefault: true });
    expect(
      screen.getByRole("switch", { name: "Process tracing" })
    ).toBeChecked();
    fireEvent.click(start());
    await waitFor(() => expect(startEphemeral).toHaveBeenCalled());
    expect(startEphemeral.mock.calls[0][2]).toMatchObject({
      traceProcesses: true,
    });
  });

  /** A name the pod does not have is not a container; the real list wins. */
  it("ignores a preferred container the pod does not have", () => {
    open({ containers: ["app"], preferredTarget: "gone" });
    expect(
      screen.getByRole("combobox", { name: /target container/i })
    ).toHaveTextContent("app");
  });
});

/**
 * A target picked in one opening is not a choice made in the next, which may
 * be for another container: the Files tab reads whichever the dialog starts.
 */
describe("a target picked in an earlier opening of the dialog", () => {
  function Reopened() {
    const [open, setOpen] = useState(true);
    return (
      <>
        <button type="button" onClick={() => setOpen(true)}>
          open again
        </button>
        <DebugPodDialog
          expectedUid="source-uid"
          open={open}
          onOpenChange={setOpen}
          podName="left-behind"
          namespace="k8s-gui-test"
          containers={["app", "sidecar"]}
          kubernetesVersion="v1.31.0"
          onDebugStart={() => {}}
        />
      </>
    );
  }
  const target = () => screen.getByRole("combobox", { name: /target/i });
  const leave: Record<string, () => Promise<void>> = {
    Cancel: () =>
      userEvent.click(screen.getByRole("button", { name: "Cancel" })),
    "a debug container it started": async () =>
      act(() =>
        operation.onReady({
          podName: "left-behind",
          containerName: "debugger-1",
          namespace: "k8s-gui-test",
          isNewPod: false,
          seesRootOf: "sidecar",
        })
      ),
  };

  /** Only Esc and a click outside forgot it; these two ways out kept it for the next opening. */
  it.each(Object.keys(leave))("is forgotten after %s", async (way) => {
    // Radix's Select asks jsdom for three things it does not have.
    Element.prototype.hasPointerCapture ??= () => false;
    Element.prototype.releasePointerCapture ??= () => {};
    Element.prototype.scrollIntoView ??= () => {};
    renderWithProviders(<Reopened />);
    await userEvent.click(target());
    await userEvent.click(
      await screen.findByRole("option", { name: "sidecar" })
    );
    expect(target()).toHaveTextContent("sidecar");

    await leave[way]();
    await userEvent.click(screen.getByRole("button", { name: "open again" }));

    expect(target()).toHaveTextContent("app");
  });
});

describe("DebugPodDialog where the cluster refuses this user", () => {
  /**
   * Marco reached the dialog from checkout-api's row and Start Debug was
   * live, though can-i patch pods --subresource=ephemeralcontainers and can-i create pods
   * both say no. Fails if either way reads as open or Start reaches the
   * cluster.
   */
  it("says why each way is shut and starts nothing", async () => {
    checkAccess.mockImplementation(marcoReview);
    open({
      podName: "checkout-api-6767fbfdb7-blpfk",
      namespace: "team-checkout",
      containers: ["api"],
    });

    await waitFor(() =>
      expect(start()).toHaveAttribute("aria-disabled", "true")
    );
    expect(
      screen.getByText(
        /can-i patch pods\/checkout-api-6767fbfdb7-blpfk --subresource=ephemeralcontainers -n team-checkout/
      )
    ).toBeInTheDocument();
    expect(
      screen.getByText(/can-i create pods -n team-checkout/)
    ).toBeInTheDocument();
    fireEvent.click(start());
    expect(startEphemeral).not.toHaveBeenCalled();
    expect(startCopyPod).not.toHaveBeenCalled();
  });

  /**
   * A reader the cluster lets create pods but not add ephemeral containers
   * has one way in. Fails if the dialog opens on the refused way, or greys
   * the one that works.
   */
  it("opens on the way the cluster allows", async () => {
    checkAccess.mockImplementation(async (queries: AccessQuery[]) =>
      queries.map((query) => ({
        ...query,
        allowed:
          (query.verb === "create" && !query.subresource) || marcoMay(query),
      }))
    );
    open({ namespace: "team-checkout", containers: ["api"] });

    await waitFor(() =>
      expect(screen.getByRole("radio", { name: /Copy Pod/ })).toBeChecked()
    );
    expect(screen.getByRole("radio", { name: /Ephemeral/ })).toBeDisabled();
    expect(start()).not.toHaveAttribute("aria-disabled");
    fireEvent.click(start());
    await waitFor(() => expect(startCopyPod).toHaveBeenCalled());
    expect(startCopyPod.mock.calls[0][3]).toBe("source-uid");
  });
});
