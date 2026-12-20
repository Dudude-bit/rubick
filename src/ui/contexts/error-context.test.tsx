import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { act, render } from "@testing-library/react";

const { toast } = vi.hoisted(() => ({ toast: vi.fn() }));
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast }) }));
vi.mock("@/lib/logger", () => ({ logError: vi.fn() }));

import { useClusterStore } from "@/stores/clusterStore";
import { commands } from "@/lib/commands";
import { ErrorProvider } from "./error-context";
import { named } from "@/lib/named";
import { useLocaleStore } from "@/stores/localeStore";

beforeEach(() => {
  toast.mockClear().mockImplementation(() => ({
    id: "notice",
    dismiss: vi.fn(),
    update: vi.fn(),
  }));
  useClusterStore.setState({
    error: null,
    errorContext: null,
    loginError: null,
    failures: named({}),
  });
});

describe("the toast for a failure nobody caught", () => {
  /**
   * The toast took the logged form, so a command rejected with nothing
   * awaiting it read "Tauri command 'listPods' failed:" before the server's
   * words. Fails if the description is built from `reportError`'s message.
   */
  it("gives the server's words without the command in front", () => {
    render(
      <ErrorProvider>
        <span />
      </ErrorProvider>
    );
    const event = new Event("unhandledrejection") as PromiseRejectionEvent;
    Object.assign(event, {
      reason: new Error(
        'Tauri command \'listPods\' failed: pods is forbidden: User "kirya" cannot list resource "pods"'
      ),
    });
    act(() => {
      window.dispatchEvent(event);
    });

    expect(toast).toHaveBeenCalledTimes(1);
    expect(toast.mock.calls[0][0].description).toBe(
      'pods is forbidden: User "kirya" cannot list resource "pods"'
    );
  });
});

describe("the toast for a cluster that could not be reached", () => {
  /** A ten-minute notice stays in place and changes language with the recovery screen. */
  it("translates an open login notice without opening another one", async () => {
    const locale = useLocaleStore.getState();
    const previous = useClusterStore.getState();
    const { unmount } = render(
      <ErrorProvider>
        <span />
      </ErrorProvider>
    );
    try {
      act(() =>
        useClusterStore.setState({
          errorContext: "prod",
          error: "timeout",
          failures: named({
            prod: { kind: "signInTimeout", error: "timeout" },
          }),
        })
      );
      const notice = toast.mock.results[0]!.value;
      await act(() => locale.setChoice("ru"));
      expect(toast).toHaveBeenCalledOnce();
      expect(notice.update).toHaveBeenLastCalledWith(
        expect.objectContaining({
          id: "notice",
          title: "Не удалось подключиться к prod",
          description: "Время на вход истекло. Попробуйте ещё раз.",
        })
      );
      expect(notice.update.mock.lastCall[0]).not.toHaveProperty("open");
    } finally {
      unmount();
      useLocaleStore.setState(locale);
      useClusterStore.setState(previous);
    }
  });

  /** Text and time cannot distinguish a rapid retry from a duplicate notification. */
  it("retires the previous toast and reports the same failure on the next attempt", () => {
    const previous = useClusterStore.getState();
    const { unmount } = render(
      <ErrorProvider>
        <span />
      </ErrorProvider>
    );
    try {
      const fail = (id: number) =>
        act(() =>
          useClusterStore.setState({
            connectionAttemptId: id,
            errorContext: "prod",
            error: "plugin failed",
            failures: named({
              prod: { kind: "signIn", error: "plugin failed" },
            }),
          })
        );
      fail(20);
      const first = toast.mock.results[0]!.value.dismiss;
      fail(21);
      expect(toast).toHaveBeenCalledTimes(2);
      expect(first).toHaveBeenCalledOnce();
      const second = toast.mock.results[1]!.value.dismiss;
      expect(second).not.toHaveBeenCalled();
      act(() =>
        useClusterStore.setState({
          errorContext: null,
          error: null,
          isConnected: true,
        })
      );
      expect(second).toHaveBeenCalledOnce();
    } finally {
      unmount();
      useClusterStore.setState(previous);
    }
  });

  /** Translating the page cannot bring back an error the reader dismissed. */
  it("does not announce a closed connection error a second time on a language switch", async () => {
    const locale = useLocaleStore.getState();
    const { unmount } = render(
      <ErrorProvider>
        <span />
      </ErrorProvider>
    );
    try {
      act(() =>
        useClusterStore.setState({ errorContext: "prod", error: "timeout" })
      );
      toast.mock.results[0]!.value.dismiss();
      await act(() => locale.setChoice("ru"));
      expect(toast).toHaveBeenCalledOnce();
    } finally {
      unmount();
      useLocaleStore.setState(locale);
    }
  });

  /** Cancelling a prompt is a decision, not a failed credential plugin. */
  it("reports cancellation once without a ten-minute error", () => {
    const previous = useClusterStore.getState();
    const { unmount } = render(
      <ErrorProvider>
        <span />
      </ErrorProvider>
    );
    try {
      act(() =>
        useClusterStore.setState({
          errorContext: "prod",
          loginError: "loginCancelled",
        })
      );
      expect(toast).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          title: "Sign-in cancelled",
          description: "prod",
          variant: "default",
        })
      );
    } finally {
      unmount();
      useClusterStore.setState(previous);
    }
  });

  /** Sign-in can fail before the plugin runs, so blaming that plugin sends the reader the wrong way. */
  it("reports the cloud CLI failure even when the context also has an exec plugin", async () => {
    const previous = useClusterStore.getState();
    const login = vi
      .spyOn(commands, "cloudLogin")
      .mockResolvedValue({ status: "unavailable" });
    const release = vi.spyOn(commands, "releaseClusters").mockResolvedValue([]);
    useClusterStore.setState({
      contexts: [
        { name: "dev", exec_command: "gke-gcloud-auth-plugin" },
      ] as never,
      currentContext: "dev",
    });
    const { unmount } = render(
      <ErrorProvider>
        <span />
      </ErrorProvider>
    );
    try {
      await act(() =>
        useClusterStore.getState().connect("dev", {
          login: {
            binding: "original",
            provider: "google",
            identity: null,
            configuration: null,
            project: null,
          },
        })
      );
      expect(toast.mock.calls[0][0].description).toBe(
        "The cloud CLI could not start. Check its installation and path."
      );
    } finally {
      unmount();
      login.mockRestore();
      release.mockRestore();
      useClusterStore.setState(previous);
    }
  });

  /**
   * Dana's toast read "Network error / Connection error: Failed to get
   * server version: ServiceError: client error (Connect): deadline has
   * elapsed", the text the page folds under Details. Fails if any of the
   * server's words reach the toast.
   */
  it("names the cluster and leaves the raw error to the page's Details", () => {
    render(
      <ErrorProvider>
        <span />
      </ErrorProvider>
    );
    act(() => {
      useClusterStore.setState({
        error:
          "Connection error: Failed to get server version: ServiceError: client error (Connect): deadline has elapsed",
        errorContext: "acme-prod-eu",
      });
    });

    expect(toast).toHaveBeenCalledTimes(1);
    const shown = toast.mock.calls[0][0];
    expect(shown.title).toBe("Could not connect to acme-prod-eu");
    expect(JSON.stringify(shown)).not.toMatch(
      /ServiceError|deadline|Network error/
    );
  });

  /**
   * Live round 24: the toast was the one trace a failed connect left, and it
   * said only that it failed. Fails if it stops saying why, in the plain
   * words the failed page leads with.
   */
  it("says why in plain words", () => {
    useClusterStore.setState({
      contexts: [
        {
          name: "acme-prod-eu",
          server: "https://10.255.255.1:6443",
          exec_command: null,
        },
      ] as never,
    });
    render(
      <ErrorProvider>
        <span />
      </ErrorProvider>
    );
    act(() => {
      useClusterStore.setState({
        error: "Connection error: deadline has elapsed",
        errorContext: "acme-prod-eu",
        failures: named({
          "acme-prod-eu": {
            kind: "timeout",
            error: "Connection error: deadline has elapsed",
          },
        }),
      });
    });

    expect(toast.mock.calls[0][0].description).toBe(
      "10.255.255.1:6443 did not answer in time. It may be off, or reachable only through a VPN."
    );
  });
});
