import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type { DebugOperation, AccessQuery } from "@/generated/types";

const checkAccess = vi.hoisted(() => vi.fn());
const startNodeDebug = vi.hoisted(() => vi.fn());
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
vi.mock("@/hooks", () => ({
  useDebugOperation: (options: {
    onTimeout: (op: DebugOperation) => void;
    onError: (error: unknown) => void;
  }) => ({
    ...((timeout.notify = options.onTimeout), {}),
    ...((timeout.error = options.onError), {}),
    state: timeout.unread ? "unread" : "idle",
    statusReason: timeout.unread ? "cannot read this Pod" : null,
    operation: null,
    startNodeDebug,
    cancel,
    leave,
    continueWaiting: keepWaiting,
  }),
}));

const { DebugNodeDialog } = await import("./DebugNodeDialog");
const { renderWithProviders } = await import("@/test/render");
const { marcoReview } = await import("@/test/marco");
const { useClusterStore } = await import("@/stores/clusterStore");

beforeEach(() => {
  vi.clearAllMocks();
  timeout.unread = false;
  checkAccess.mockReset();
  startNodeDebug.mockReset();
  useClusterStore.setState((s) => ({
    currentContext: "acme-staging",
    contexts: [],
    namespaceScope: ["team-checkout"],
    isConnected: true,
    connectionAttemptId: s.connectionAttemptId + 1,
  }));
});

function open() {
  return renderWithProviders(
    <DebugNodeDialog
      open
      onOpenChange={() => {}}
      nodeName="node01"
      expectedUid="node-uid"
      onDebugStart={() => {}}
    />
  );
}

const start = () => screen.getByRole("button", { name: "Start Debug" });
const namespaceField = () =>
  screen.getByRole("textbox", { name: "Debug Pod Namespace" });

const timedOut = (): DebugOperation => ({
  id: "op",
  context: "development",
  podName: "debug-me",
  podUid: "debug-uid",
  namespace: "tools",
  containerName: "debug",
  operationType: "nodeDebug",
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

describe("DebugNodeDialog where the cluster refuses this user", () => {
  /**
   * Marco opened Debug node from a Node peek and got a live red Start Debug,
   * though can-i create pods says no in every namespace he has. Fails if
   * Start reads as runnable, says nothing, or reaches the cluster.
   */
  it("greys Start Debug with the can-i question and starts nothing", async () => {
    checkAccess.mockImplementation(marcoReview);
    open();

    await waitFor(() =>
      expect(start()).toHaveAttribute("aria-disabled", "true")
    );
    expect(
      screen.getByText(/can-i create pods -n team-checkout\./)
    ).toBeInTheDocument();
    fireEvent.click(start());
    expect(startNodeDebug).not.toHaveBeenCalled();
  });

  /**
   * The pod lands in the namespace typed into the field, so that is the one
   * to ask about. Fails if the answer for the first namespace sticks after
   * the reader names one the cluster allows.
   */
  it("asks again for the namespace typed and starts there once allowed", async () => {
    checkAccess.mockImplementation(async (queries: AccessQuery[]) =>
      queries.map((query) => ({
        ...query,
        allowed: query.namespace === "sandbox",
      }))
    );
    open();
    await waitFor(() =>
      expect(start()).toHaveAttribute("aria-disabled", "true")
    );

    fireEvent.change(namespaceField(), { target: { value: "sandbox" } });
    await waitFor(() => expect(start()).not.toHaveAttribute("aria-disabled"), {
      timeout: 2000,
    });
    fireEvent.click(start());
    await waitFor(() =>
      expect(startNodeDebug).toHaveBeenCalledWith(
        "node01",
        "sandbox",
        expect.objectContaining({ image: "busybox:latest" }),
        "node-uid"
      )
    );
  });

  /**
   * A pod that can be created but never entered is a privileged pod left
   * running on the node for an hour. Fails if a refused exec leaves Start live.
   */
  it("greys Start Debug when the pod could be created but not entered", async () => {
    checkAccess.mockImplementation(async (queries: AccessQuery[]) =>
      queries.map((query) => ({ ...query, allowed: !query.subresource }))
    );
    open();

    await waitFor(() =>
      expect(start()).toHaveAttribute("aria-disabled", "true")
    );
    expect(
      screen.getByText(
        /can-i create pods --subresource=exec -n team-checkout\./
      )
    ).toBeInTheDocument();
  });
});

describe("DebugNodeDialog's namespace", () => {
  /** Fails if the field ignores the namespace in view and says default. */
  it("opens on the namespace in view", () => {
    checkAccess.mockImplementation(marcoReview);
    open();
    expect(namespaceField()).toHaveValue("team-checkout");
  });

  /** Fails if a window on every namespace ignores the kubeconfig's namespace. */
  it("opens on the kubeconfig context's namespace, else on default", () => {
    checkAccess.mockImplementation(marcoReview);
    useClusterStore.setState({
      namespaceScope: [],
      contexts: [
        {
          name: "acme-staging",
          namespace: "team-checkout",
        } as never,
      ],
    });
    const { unmount } = open();
    expect(namespaceField()).toHaveValue("team-checkout");
    unmount();

    useClusterStore.setState({ contexts: [] });
    open();
    expect(namespaceField()).toHaveValue("default");
  });

  /** The image picker said "debugBusybox", the catalogue key, not its name. */
  it("names the image in words rather than by its catalogue key", () => {
    checkAccess.mockImplementation(marcoReview);
    open();
    expect(
      screen.getByRole("combobox", { name: "Debug Image" })
    ).toHaveTextContent("BusyBox (minimal)");
  });
});
