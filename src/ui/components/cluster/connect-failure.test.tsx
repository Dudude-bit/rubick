import { screen, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vite-plus/test";

import { ContextRow } from "@/components/settings/clusters/ContextRow";
import type { ContextInfo } from "@/generated/types";
import { translate, type Locale } from "@/i18n";
import { renderWithProviders } from "@/test/render";
import { useClusterStore } from "@/stores/clusterStore";
import { useLocaleStore } from "@/stores/localeStore";
import { StatusBar } from "@/routes/c/$cluster/-shell/StatusBar";

import { ClusterList } from "./ClusterList";
import { entryOf, named } from "@/lib/named";
import { commands } from "@/lib/commands";

const PROD = "acme-prod-eu";

const context = {
  name: PROD,
  cluster: PROD,
  user: "dana",
  namespace: null,
  is_current: false,
  server: "https://10.255.255.1:6443",
  exec_command: null,
  auth: { kind: "token", source: null },
} as unknown as ContextInfo;

beforeAll(() => {
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.releasePointerCapture ??= () => {};
  Element.prototype.scrollIntoView ??= () => {};
});

afterEach(() => useLocaleStore.setState({ choice: null }));

/** The window after acme-prod-eu's connect timed out, with every surface that names it. */
function afterFailedConnect(locale: Locale) {
  useLocaleStore.setState({ choice: locale });
  const failure = { kind: "timeout" as const, error: "deadline has elapsed" };
  useClusterStore.setState({
    contexts: [context],
    currentContext: PROD,
    isConnected: false,
    isLoading: false,
    isAuthenticating: false,
    pendingContext: null,
    error: "deadline has elapsed",
    errorContext: PROD,
    live: [],
    failures: named({ [PROD]: failure }),
  });
  renderWithProviders(
    <>
      <ClusterList
        contexts={[context]}
        total={1}
        filter=""
        onFilterChange={() => {}}
        query=""
        inputRef={{ current: null }}
        onSelect={() => {}}
      />
      <ContextRow
        context={context}
        binding={undefined}
        binaries={new Map()}
        connected={false}
        failure={failure}
        onBind={() => {}}
      />
      <StatusBar />
    </>
  );
}

describe("a failed connect", () => {
  /** Escape must not leave the status bar red beside a neutral sign-in screen. */
  it.each(["en", "ru"] as const)(
    "keeps the retry neutral after a cancelled login (%s)",
    (locale) => {
      const previous = useClusterStore.getState();
      useLocaleStore.setState({ choice: locale });
      useClusterStore.setState({
        currentContext: PROD,
        errorContext: PROD,
        error: null,
        loginError: "loginCancelled",
        pendingContext: null,
        isLoading: false,
        isAuthenticating: false,
        isConnected: false,
      });
      const { unmount } = renderWithProviders(<StatusBar />);
      try {
        const bar = screen.getByRole("contentinfo");
        const retry = within(bar).getByRole("button", {
          name: translate(locale, "cluster", "connectFailedRetry", {
            failed: translate(locale, "auth", "cancelled"),
          }),
        });
        expect(retry).toBeEnabled();
        expect(retry).not.toHaveClass("text-err");
        expect(bar).not.toHaveTextContent(
          translate(locale, "cluster", "connectFailed")
        );
      } finally {
        unmount();
        useClusterStore.setState(previous);
      }
    }
  );

  /** The context settings must not attribute an unfinished browser login to the plugin. */
  it("shows a cloud sign-in failure on its settings row without duplicating it", async () => {
    const previous = useClusterStore.getState();
    const login = vi
      .spyOn(commands, "cloudLogin")
      .mockResolvedValue({ status: "failed" });
    const release = vi.spyOn(commands, "releaseClusters").mockResolvedValue([]);
    useClusterStore.setState({ currentContext: PROD, pendingContext: null });
    try {
      await useClusterStore.getState().connect(PROD, {
        login: {
          binding: "original",
          provider: "awsSso",
          identity: "ops",
          configuration: null,
          project: null,
        },
      });
      renderWithProviders(
        <ContextRow
          context={{ ...context, exec_command: "aws eks get-token" }}
          binding={undefined}
          binaries={new Map()}
          connected={false}
          failure={entryOf(useClusterStore.getState().failures, PROD)}
          onBind={() => {}}
        />
      );
      expect(screen.getByTestId("context-status")).toHaveAttribute(
        "title",
        translate("en", "cluster", "loginAwsFailed")
      );
    } finally {
      login.mockRestore();
      release.mockRestore();
      useClusterStore.setState(previous);
    }
  });
  /**
   * Live round 26: one failed connect read "failed" in the picker,
   * "connection failed, retry" in the status bar and "connect failed" in
   * Settings. Fails if any of them names the fact in words of its own.
   */
  it.each(["en", "ru"] as const)(
    "reads the same words in the picker, the status bar and Settings (%s)",
    (locale) => {
      afterFailedConnect(locale);
      const words = translate(locale, "cluster", "connectFailed");

      expect(screen.getByRole("option")).toHaveTextContent(words);
      expect(screen.getByTestId("context-status")).toHaveTextContent(words);
      const bar = screen.getByRole("contentinfo");
      expect(
        within(bar).getByRole("button", {
          name: translate(locale, "cluster", "connectFailedRetry", {
            failed: words,
          }),
        })
      ).toBeInTheDocument();
    }
  );
});
