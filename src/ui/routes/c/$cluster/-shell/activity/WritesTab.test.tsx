import { act, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { renderWithProviders } from "@/test/render";
import { toastWriteError } from "@/lib/toast-error";
import { toast } from "@/components/ui/use-toast";
import { credentialsRenewed } from "@/lib/credentials";
import { useClusterStore } from "@/stores/clusterStore";
import { usePrivacyStore } from "@/stores/privacyStore";
import userEvent from "@testing-library/user-event";
import { namesRebound } from "@/lib/kept-by-name";
import { commandOrigin, fromCommand } from "@/lib/command-origin";
import {
  recordWriteFailure,
  useWriteLog,
  writeConfirmation,
} from "@/stores/writeLogStore";
import { WritesTab } from "./WritesTab";

vi.mock("@/components/ui/use-toast", () => ({ toast: vi.fn() }));

const failure = (code: string, message: string) =>
  Object.assign(new Error(message), { code });

afterEach(() =>
  useWriteLog.setState({ records: [], pending: [], previous: [] })
);

describe("the Writes tab", () => {
  /** A context can be a signed URL. Its original spelling is still needed for a later reconnect. */
  it("masks a signed context in late notices and previous Writes without changing the owner", async () => {
    const context = "https://demo.invalid/shop?signature=example";
    const safe = "https://demo.invalid/shop?signature=…";
    const before = usePrivacyStore.getState();
    usePrivacyStore.setState({ hidePaths: false });
    try {
      useClusterStore.setState({
        currentContext: context,
        checkingEntries: [],
      });
      const error = fromCommand(
        failure("NO_ANSWER", "lost reply"),
        commandOrigin()
      );
      useClusterStore.setState({ currentContext: "next" });
      toastWriteError("Cordon", error);
      expect
        .soft(vi.mocked(toast).mock.lastCall?.[0].title)
        .toBe(safe + " · The cluster did not answer");
      namesRebound({ names: [context], checking: false });
      expect(useWriteLog.getState().previous[0].context).toBe(context);
      await renderWithProviders(<WritesTab />);
      await userEvent.click(
        screen.getByRole("button", { name: /Previous connections/ })
      );
      const label = screen.getByText(/Previous cluster · /);
      expect.soft(label).toHaveTextContent(safe);
      expect(label).not.toHaveTextContent("signature=example");
    } finally {
      usePrivacyStore.setState(before);
    }
  });

  /** After reconnecting, the namesake node on screen cannot confirm the original write. */
  it("keeps the original connection check with an unanswered node after the toast closes", async () => {
    useClusterStore.setState({ currentContext: "dev" });
    const error = fromCommand(
      failure("NO_ANSWER", "lost reply"),
      commandOrigin()
    );
    namesRebound({ names: ["dev"], checking: false });
    recordWriteFailure("Cordon", error, {
      kind: "Node",
      name: "node-1",
      namespace: null,
      group: "",
    });
    await renderWithProviders(<WritesTab />);
    await userEvent.click(
      screen.getByRole("button", { name: /Previous connections/ })
    );
    expect(screen.getByText("Cordon · node node-1")).toBeVisible();
    expect(screen.getByText(/lost reply/)).toHaveTextContent(
      /original connection/
    );
  });

  /** A client can be retired while the file check that held an ordinary write is still waiting. */
  it.each(["open", "cleared", "dismissed"])(
    "settles an ordinary pending write on renewal before the file answers, %s",
    async (state) => {
      useClusterStore.setState({
        currentContext: "dev",
        checkingEntries: ["dev"],
      });
      const update = vi.fn();
      vi.mocked(toast).mockReturnValueOnce({
        id: "ordinary",
        update,
        dismiss: vi.fn(),
      });
      try {
        const origin = commandOrigin();
        const answer = vi.fn();
        void writeConfirmation(origin, new AbortController().signal)?.then(
          answer
        );
        toastWriteError(
          "Scale",
          fromCommand(failure("PERMISSION_DENIED", "scale refused"), origin)
        );
        expect(useWriteLog.getState().pending).toHaveLength(1);
        const notice = vi.mocked(toast).mock.calls.at(-1)![0];
        expect(notice.title).toBe("Cluster unconfirmed · Scale");
        await act(async () =>
          namesRebound({ names: ["other"], checking: false })
        );
        expect(useWriteLog.getState().pending).toHaveLength(1);
        if (state === "cleared") useWriteLog.getState().clear("dev");
        if (state === "dismissed") notice.onDismiss?.();
        await act(async () => credentialsRenewed());
        expect(answer).toHaveBeenCalledExactlyOnceWith("previous");
        expect(useWriteLog.getState().pending).toHaveLength(0);
        expect(useWriteLog.getState().previous).toHaveLength(
          state === "cleared" ? 0 : 1
        );
        if (state === "dismissed") expect(update).not.toHaveBeenCalled();
        else
          expect(update).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({ title: "Previous cluster · Scale" })
          );
        await act(async () =>
          useClusterStore.setState({ checkingEntries: [] })
        );
        expect(useWriteLog.getState().records).toHaveLength(0);
        expect(useWriteLog.getState().previous).toHaveLength(
          state === "cleared" ? 0 : 1
        );
        expect(update).toHaveBeenCalledTimes(state === "dismissed" ? 0 : 1);
      } finally {
        await act(async () =>
          useClusterStore.setState({ checkingEntries: [] })
        );
      }
    }
  );

  /** The log is often the last place the reader can still inspect an RBAC denial. */
  it("preserves the denied subresource in current and previous writes", async () => {
    const before = usePrivacyStore.getState();
    useClusterStore.setState({ currentContext: "gke", checkingEntries: [] });
    usePrivacyStore.setState({ hidePaths: false, identity: "unavailable" });
    try {
      const action =
        'cannot get resource "pods/log" in API group "" in the namespace "shop"';
      recordWriteFailure(
        "Edit",
        Object.assign(
          new Error('at /home/log/config User "reader" ' + action),
          { code: "PERMISSION_DENIED" }
        )
      );
      await renderWithProviders(<WritesTab />);
      act(() => usePrivacyStore.setState({ hidePaths: true }));
      expect(document.body).toHaveTextContent(action);
      expect(document.body).not.toHaveTextContent("/home/log");
      act(() => namesRebound({ names: ["gke"], checking: false }));
      await userEvent.click(
        screen.getByRole("button", { name: /Previous connections/ })
      );
      expect(document.body).toHaveTextContent(action);
      expect(document.body).not.toHaveTextContent("/home/log");
    } finally {
      act(() => usePrivacyStore.setState(before));
    }
  });

  /** A confirmed failure remains readable under the previous connection after a namesake takes over. */
  it("moves confirmed writes to the previous connection and keeps its clear separate", async () => {
    useClusterStore.setState({ currentContext: "gke", checkingEntries: [] });
    recordWriteFailure("Scale before reconnect", new Error("old failure"));
    namesRebound({ names: ["gke"], checking: false });
    recordWriteFailure("Scale after reconnect", new Error("fresh failure"));
    await renderWithProviders(<WritesTab />);
    expect(screen.queryByText("Scale before reconnect")).toBeNull();
    expect(screen.getByText("Scale after reconnect")).toBeVisible();
    await userEvent.click(
      screen.getByRole("button", { name: /Previous connections/ })
    );
    expect(screen.getByText("Scale before reconnect")).toBeVisible();
    await userEvent.click(
      screen.getByRole("button", { name: "Clear previous writes" })
    );
    expect(screen.queryByText("Scale before reconnect")).toBeNull();
    expect(screen.getByText("Scale after reconnect")).toBeVisible();
  });

  /** An unanswered request is exactly the one a reader must still see after the toast disappears. */
  it.each(["current", "previous", "clear"] as const)(
    "shows an unanswered write while rechecking and keeps its provenance after %s",
    async (resolution) => {
      useClusterStore.setState({
        currentContext: "gke",
        checkingEntries: ["gke"],
      });
      const failure = Object.assign(new Error("no reply"), {
        code: "NO_ANSWER",
      });
      recordWriteFailure("Scale shop/api", failure);
      await renderWithProviders(<WritesTab />);
      try {
        expect(screen.getByText("Scale shop/api")).toBeVisible();
        expect(screen.getByText("Cluster unconfirmed")).toBeVisible();
        expect(screen.getByText(/no reply/)).toBeVisible();
        expect(screen.queryByText("No write has failed")).toBeNull();
        if (resolution === "clear")
          await userEvent.click(screen.getByRole("button", { name: "Clear" }));
        if (resolution === "previous")
          act(() => namesRebound({ names: ["gke"], checking: false }));
      } finally {
        await act(async () =>
          useClusterStore.setState({ checkingEntries: [] })
        );
      }
      expect(screen.queryByText("Cluster unconfirmed")).toBeNull();
      if (resolution === "current") {
        expect(screen.getByText("Scale shop/api")).toBeVisible();
        expect(
          screen.queryByRole("button", { name: /Previous connections/ })
        ).toBeNull();
      } else {
        expect(screen.queryByText("Scale shop/api")).toBeNull();
        if (resolution === "previous") {
          await userEvent.click(
            screen.getByRole("button", { name: /Previous connections/ })
          );
          expect(screen.getByText("Scale shop/api")).toBeVisible();
          expect(screen.getByText(/Previous cluster · gke/)).toBeVisible();
          expect(screen.getByText(/no reply/)).toBeVisible();
          await userEvent.click(
            screen.getByRole("button", { name: "Clear previous writes" })
          );
          expect(screen.queryByText("Scale shop/api")).toBeNull();
        } else
          expect(
            screen.queryByRole("button", { name: /Previous connections/ })
          ).toBeNull();
      }
    }
  );

  /** A late answer may follow the removal of its session from the active name table. */
  it("keeps a late failure under the previous connection without blaming its namesake", async () => {
    useClusterStore.setState({ currentContext: "gke" });
    const error = fromCommand(new Error("earlier reply"), commandOrigin());
    namesRebound({ names: ["gke"], checking: false });
    recordWriteFailure("Edit before reconnect", error);
    recordWriteFailure("Edit after reconnect", new Error("latest reply"));
    await renderWithProviders(<WritesTab />);
    expect(screen.getByText("Edit after reconnect")).toBeVisible();
    expect(screen.queryByText("Edit before reconnect")).toBeNull();
    await userEvent.click(
      screen.getByRole("button", { name: /Previous connections/ })
    );
    expect(screen.getByText("Edit before reconnect")).toBeVisible();
    expect(screen.getByText(/Previous cluster · gke/)).toBeVisible();
    await userEvent.click(
      screen.getByRole("button", { name: "Clear previous writes" })
    );
    expect(screen.getByText("Edit after reconnect")).toBeVisible();
    expect(screen.queryByText("Edit before reconnect")).toBeNull();
  });

  /** A presentation screen must stop showing paths as soon as redaction is enabled. */
  it("redraws both the action and the server reply when paths are hidden", async () => {
    const before = usePrivacyStore.getState();
    try {
      useClusterStore.setState({ currentContext: "gke" });
      usePrivacyStore.setState({
        hidePaths: false,
        identity: {
          user: "demo",
          roots: [{ root: "/Users/demo", standIn: "~" }],
        },
      });
      toastWriteError(
        "Apply /Users/demo/app.yml",
        failure("KUBE_API_ERROR", "at /Users/demo/cluster")
      );
      const { container } = await renderWithProviders(<WritesTab />);
      expect(container).toHaveTextContent("/Users/demo/app.yml");
      act(() => usePrivacyStore.setState({ hidePaths: true }));
      expect(container).toHaveTextContent("~/app.yml");
      expect(container).toHaveTextContent("~/cluster");
      expect(container).not.toHaveTextContent("/Users/demo");
    } finally {
      act(() => usePrivacyStore.setState(before));
    }
  });

  /**
   * A refused restart left a toast and nothing else, so a reader who looked
   * away found no trace of it. Fails if a failed write is not kept with the
   * dialog's own lead words and the lock a refusal wears.
   */
  it("keeps a refused write with its lead words and a lock", async () => {
    useClusterStore.setState({ currentContext: "gke" });
    toastWriteError(
      "Could not restart api",
      failure("PERMISSION_DENIED", "deployments.apps is forbidden")
    );
    const { container } = await renderWithProviders(<WritesTab />);

    expect(screen.getByText("Could not restart api")).toBeInTheDocument();
    expect(
      screen.getByText(/The cluster refused it: deployments.apps is forbidden/)
    ).toBeInTheDocument();
    expect(container.querySelector(".lucide-lock")).not.toBeNull();
  });

  /**
   * "Failed" is a verdict on a write nobody saw end. Fails if an unanswered
   * write is kept under the failure words, or without its hourglass.
   */
  it("keeps an unanswered write as unanswered, not failed", async () => {
    useClusterStore.setState({ currentContext: "gke" });
    toastWriteError(
      "Could not scale api",
      failure("READ_DEADLINE", "no answer in 30 s")
    );
    const { container } = await renderWithProviders(<WritesTab />);

    expect(screen.queryByText(/Could not scale/)).toBeNull();
    expect(screen.getByText("The cluster did not answer")).toBeVisible();
    expect(screen.queryByText(/It did not go through/)).toBeNull();
    expect(container.querySelector("[data-outcome=unanswered]")).not.toBeNull();
    expect(container.querySelector(".lucide-hourglass")).not.toBeNull();
  });

  /** A neutral action title tells the reader what to check without claiming failure. */
  it("names the action that might have landed", async () => {
    useClusterStore.setState({ currentContext: "dev" });
    toastWriteError(
      "Could not scale api",
      failure("NO_ANSWER", "timeout"),
      "Scale · Deployment · shop/api"
    );
    await renderWithProviders(<WritesTab />);
    expect(screen.getByText("Scale · Deployment · shop/api")).toBeVisible();
    expect(screen.queryByText(/Could not scale/)).toBeNull();
  });

  /** Fails if the same error reaching the toast and the dialog is listed twice. */
  it("lists one error once however many surfaces report it", async () => {
    useClusterStore.setState({ currentContext: "gke" });
    const error = failure("KUBE_API_ERROR", "conflict");
    toastWriteError("Could not delete api", error);
    toastWriteError("Delete api?", error);
    await renderWithProviders(<WritesTab />);

    expect(useWriteLog.getState().records).toHaveLength(1);
  });

  /** Fails if another cluster's failed write is listed under this one's name. */
  it("lists only the failures of the cluster on screen", async () => {
    useClusterStore.setState({ currentContext: "gke" });
    toastWriteError("Could not delete api", failure("KUBE_API_ERROR", "x"));
    useClusterStore.setState({ currentContext: "k3d" });
    await renderWithProviders(<WritesTab />);

    expect(screen.getByText("No write has failed")).toBeInTheDocument();
    act(() => useClusterStore.setState({ currentContext: "gke" }));
    expect(await screen.findByText("Could not delete api")).toBeInTheDocument();
  });
});
