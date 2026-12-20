/**
 * The count beside the heading, against the rows under it.
 *
 * The heading used to read `contexts.length` straight off the store while the
 * list drew its own filtered rows — two readers of one fact, which is the
 * shape this project keeps getting bitten by. Nothing failed when they
 * disagreed: the screen simply said "42 contexts" over three rows.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, screen, waitFor } from "@testing-library/react";
import { RouterProvider } from "@tanstack/react-router";
import userEvent from "@testing-library/user-event";
import {
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import { translate } from "@/i18n";
import type { T } from "@/i18n/useT";
import { useClusterIdentityStore } from "@/stores/clusterIdentityStore";
import { useClusterRecencyStore } from "@/stores/clusterRecencyStore";
import { useClusterStore } from "@/stores/clusterStore";
import { useLocaleStore } from "@/stores/localeStore";
import { usePrivacyStore } from "@/stores/privacyStore";
import type {
  CloudLoginOffer,
  ConnectAttempt,
  ContextInfo,
} from "@/generated/types";
import { renderWithRouter, testRouter } from "@/test/render";

vi.mock("@/lib/commands", () => ({
  commands: {
    forgetDiscovery: vi.fn(async () => undefined),
    listContexts: vi.fn(async () => []),
    getCurrentContext: vi.fn(async () => null),
    getClusterPreferences: vi.fn(async () => ({ lastContext: null })),
    getKubeconfigPaths: vi.fn(async () => []),
    getKubeconfigSource: vi.fn(async () => ({
      candidates: [
        {
          path: "/home/dev/.kube/config",
          exists: true,
          error: null,
          origin: "unset",
        },
      ],
      counts: null,
      error: null,
    })),
    cloudLoginTarget: vi.fn(async () => null),
    cloudLogin: vi.fn(async () => ({ status: "unavailable" })),
    releaseClusters: vi.fn(async () => []),
    checkCloudLogin: vi.fn(async () => "waiting"),
  },
}));

const { ClusterFrontDoor } = await import("./ClusterFrontDoor");
const { commands } = await import("@/lib/commands");

/** The English catalogue — what these expectations are written in. */
const t: T = (section, key, values) => translate("en", section, key, values);

beforeAll(() => {
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.releasePointerCapture ??= () => {};
  Element.prototype.scrollIntoView ??= () => {};
});

const context = (name: string): ContextInfo =>
  ({
    name,
    cluster: name,
    user: `${name}-user`,
    namespace: null,
    is_current: false,
    server: `https://${name}.example:6443`,
    exec_command: null,
    auth: { kind: "token", source: null },
  }) as unknown as ContextInfo;

// Four, so "3 of 4" and "4" are different strings.
const NAMES = [
  "prod-eus2-mki",
  "prod-euw1-mki",
  "prod-usc1-mki",
  "dev-euw1-mki",
];

beforeEach(() => {
  localStorage.clear();
  vi.mocked(commands.cloudLoginTarget).mockReset();
  useClusterStore.setState({
    contexts: NAMES.map(context),
    isLoading: false,
    isAuthenticating: false,
    pendingContext: null,
    pendingLogin: null,
    error: null,
    errorContext: null,
    loginError: null,
    failedAttempt: undefined,
  });
  useClusterRecencyStore.setState({ lastUsed: {} });
  useClusterIdentityStore.setState({ marks: {} });
});

function mount() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return renderWithRouter(<ClusterFrontDoor />, {
    client,
    at: "/",
    route: "/",
  });
}

describe("the front door's count", () => {
  it("names every context in the kubeconfig before anything is typed", async () => {
    await mount();
    expect(
      screen.getByText(new RegExp(t("count", "contexts", { n: 4 })))
    ).toBeInTheDocument();
  });

  /**
   * The guard. Revert the heading to `contexts.length` and it goes on saying
   * "4 contexts" over the three rows the filter left, with every other test
   * in this repo still green.
   */
  it("counts the contexts on screen against the total once the filter narrows the list", async () => {
    const user = userEvent.setup();
    await mount();

    await user.type(
      screen.getByRole("textbox", { name: t("action", "filterClusters") }),
      "prod"
    );

    expect(screen.queryAllByRole("option")).toHaveLength(3);
    expect(
      screen.getByText(
        new RegExp(t("count", "contextsMatching", { shown: 3, n: 4 }))
      )
    ).toBeInTheDocument();
  });

  /**
   * Seen on screen before it was fixed: "0 of 93 contexts in your kubeconfig.
   * Pick one to start." The count is still worth saying, but an instruction to
   * pick one of nothing cannot be followed.
   */
  it("stops telling the reader to pick one when the filter has left nothing to pick", async () => {
    const user = userEvent.setup();
    await mount();
    expect(
      screen.getByText(new RegExp(t("cluster", "pickOneToStart")))
    ).toBeInTheDocument();

    await user.type(
      screen.getByRole("textbox", { name: t("action", "filterClusters") }),
      "zzz"
    );

    expect(screen.queryAllByRole("option")).toHaveLength(0);
    expect(screen.getByText(/0 of 4 contexts/)).toBeInTheDocument();
    expect(
      screen.queryByText(new RegExp(t("cluster", "pickOneToStart")))
    ).not.toBeInTheDocument();
  });

  /**
   * The plural has to agree with the total, not with the number shown, or a
   * single match reads "1 of 4 context".
   */
  it("keeps the noun plural when one row matches out of many", async () => {
    const user = userEvent.setup();
    await mount();

    await user.type(
      screen.getByRole("textbox", { name: t("action", "filterClusters") }),
      "usc1"
    );

    expect(screen.queryAllByRole("option")).toHaveLength(1);
    expect(screen.getByText(/1 of 4 contexts/)).toBeInTheDocument();
  });
});

/**
 * The same two readers, at the one moment they can disagree.
 *
 * `shown` is deferred and the box is not, so between a keystroke and the
 * render that lands there is a commit where the needle is new and the rows
 * are old. Deciding "is a filter on" from the live needle while counting the
 * deferred rows put "400 contexts in your kubeconfig. Pick one to start."
 * above an empty list, with "Nothing matches" printed between them — an
 * instruction to pick one of nothing.
 *
 * Mounted outside `act` on purpose: React Testing Library flushes the
 * transition before every assertion, which is exactly what hides this. The
 * assertion is the invariant rather than a timing — at no commit may the
 * heading claim the whole kubeconfig while the list shows a narrowed one.
 */
describe("the heading and the rows, mid-transition", () => {
  it("never claims the whole kubeconfig above a narrowed list", async () => {
    const { createRoot } = await import("react-dom/client");
    const previous = (globalThis as Record<string, unknown>)
      .IS_REACT_ACT_ENVIRONMENT;
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = false;
    // Enough rows that the deferred render is long enough to observe; this
    // is the big-kubeconfig case the feature exists for.
    useClusterStore.setState({
      contexts: Array.from({ length: 300 }, (_, i) => context(`ctx-${i}`)),
      isLoading: false,
      isAuthenticating: false,
      pendingContext: null,
      error: null,
      errorContext: null,
    });

    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    root.render(
      <QueryClientProvider client={client}>
        <RouterProvider
          router={testRouter(<ClusterFrontDoor />, { at: "/", route: "/" })}
        />
      </QueryClientProvider>
    );
    await new Promise((resolve) => setTimeout(resolve, 60));

    const box = host.querySelector("input") as HTMLInputElement;
    // The subheading is the element right after the heading; "N of M" is the
    // narrowed wording and a bare "M contexts" is the whole-kubeconfig one.
    const subheading = () =>
      host.querySelector("h1")?.nextElementSibling?.textContent ?? "";
    const setValue = (value: string) => {
      const setter = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value"
      )?.set;
      setter?.call(box, value);
      box.dispatchEvent(new Event("input", { bubbles: true }));
    };

    setValue("zzz");
    for (let i = 0; i < 12; i++) {
      await new Promise((resolve) => setTimeout(resolve, 8));
      const narrowed = host.querySelectorAll("[data-cluster-row]").length < 300;
      if (narrowed) expect(subheading()).toContain(" of 300");
    }

    setValue("");
    for (let i = 0; i < 12; i++) {
      await new Promise((resolve) => setTimeout(resolve, 8));
      const narrowed = host.querySelectorAll("[data-cluster-row]").length < 300;
      if (narrowed) expect(subheading()).toContain(" of 300");
    }

    root.unmount();
    host.remove();
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = previous;
  });
});

it("keeps check and cancel available while a browser sign-in is pending", async () => {
  const user = userEvent.setup();
  const login = {
    binding: "original",
    provider: "google",
    identity: "ops@example.org",
    configuration: "work",
    project: "shop",
  } as const;
  useClusterStore.setState({
    isAuthenticating: true,
    pendingContext: "acme-prod-eu",
    pendingLogin: { target: login, alreadySignedIn: false },
  });
  await mount();
  expect(
    await screen.findByText(t("cluster", "loginWaiting", { seconds: 5 }))
  ).toBeVisible();
  expect(screen.getByText("Google Cloud").querySelector("svg")).toHaveAttribute(
    "data-provider",
    "gke"
  );
  expect(commands.checkCloudLogin).toHaveBeenCalledExactlyOnceWith(
    "acme-prod-eu",
    login,
    false
  );
  expect(screen.getByText(t("action", "cancel"))).toBeVisible();
  vi.mocked(commands.checkCloudLogin).mockResolvedValueOnce("ready");
  const check = screen.getByRole("button", {
    name: t("cluster", "loginCheck"),
  });
  await user.click(check);
  expect(commands.checkCloudLogin).toHaveBeenLastCalledWith(
    "acme-prod-eu",
    login,
    true
  );
  expect(await screen.findByText(t("cluster", "loginVerified"))).toBeVisible();
  expect(check).toBeDisabled();
});

it("keeps the verified AWS profile visible while waiting for the API without polling again", async () => {
  vi.mocked(commands.checkCloudLogin).mockClear();
  useClusterStore.setState({
    isAuthenticating: true,
    pendingContext: "acme-prod-eu",
    contexts: [{ ...context("acme-prod-eu"), exec_command: "aws" }],
    pendingLogin: {
      target: {
        binding: "original",
        provider: "awsSso",
        identity: "ops",
        configuration: null,
        project: null,
      },
      alreadySignedIn: true,
    },
  });
  await mount();
  expect(
    await screen.findByText(t("cluster", "waitingForApiServer"))
  ).toBeVisible();
  expect(screen.getByText("ops")).toBeVisible();
  expect(screen.getByText("AWS SSO").querySelector("svg")).toHaveAttribute(
    "data-provider",
    "eks"
  );
  expect(
    screen.queryByRole("button", { name: t("cluster", "loginCheck") })
  ).toBeNull();
  expect(commands.checkCloudLogin).not.toHaveBeenCalled();
});

describe("a cluster that could not be reached", () => {
  /** A CLI that never started did not run the plugin. Every reader uses the current locale. */
  it("translates the same cloud failure on the page and in the cluster picker after a language change", async () => {
    const name = "acme-prod-eu";
    const previous = useClusterStore.getState();
    const locale = useLocaleStore.getState().choice;
    useClusterStore.setState({
      contexts: [{ ...context(name), exec_command: "aws eks get-token" }],
      currentContext: name,
    });
    await useClusterStore.getState().connect(name, {
      login: {
        binding: "original",
        provider: "awsSso",
        identity: "ops",
        configuration: null,
        project: null,
      },
    });
    const { unmount } = await mount();
    try {
      expect(screen.getByText(t("cluster", "loginUnavailable"))).toBeVisible();
      await act(() => useLocaleStore.getState().setChoice("ru"));
      const reason = translate("ru", "cluster", "loginUnavailable");
      expect(screen.getByText(reason)).toBeVisible();
      expect(screen.getByRole("option")).toHaveAttribute("title", reason);
      expect(document.body).not.toHaveTextContent(
        t("cluster", "loginUnavailable")
      );
    } finally {
      unmount();
      useClusterStore.setState(previous);
      useLocaleStore.setState({ choice: locale });
    }
  });

  const report = (failedAttempt: ConnectAttempt) =>
    useClusterStore.setState({ failedAttempt });

  const fail = (message: string, over: Partial<ContextInfo> = {}) =>
    useClusterStore.setState({
      contexts: [{ ...context("acme-prod-eu"), ...over }],
      error: message,
      errorContext: "acme-prod-eu",
    });

  /**
   * Dana read "Connection error: Connection error: ..." and seven lines of
   * kubectl stderr naming a shim in her home directory. Fails if the class of
   * failure stops leading, if a refused connection is headed "did not answer",
   * or if stderr and the home path reach the visible screen instead of the
   * folded details.
   */
  it("leads with the kind of failure and folds the raw error away", async () => {
    report({
      context: "acme-prod-eu",
      at: "2026-10-04T08:28:40Z",
      direct: {
        state: "failed",
        error: "Connection error: refused",
        failure: "refused",
      },
      proxy: {
        state: "failed",
        error: "kubectl proxy exited",
        stdout: "",
        stderr: "E1004 proxy_server.go:147] Error while proxying request",
        kubectl: "/home/dana/.local/share/mise/shims/kubectl",
      },
    });
    fail(
      "Connection error: Failed to get server version: tcp connect error: Connection refused (os error 111)"
    );

    await mount();

    expect(
      await screen.findByText(
        t("cluster", "failRefused", {
          host: "acme-prod-eu.example:6443",
          context: "acme-prod-eu",
        })
      )
    ).toBeVisible();
    expect(
      screen.getByText(
        t("cluster", "couldNotConnect", { context: "acme-prod-eu" })
      )
    ).toBeVisible();
    expect(screen.queryByText(t("cluster", "didNotAnswer"))).toBeNull();
    expect(screen.getByText(t("cluster", "proxyFailedToo"))).toBeVisible();
    const raw = screen.getByText(/Connection refused \(os error 111\)/);
    expect(raw).not.toBeVisible();
    expect(raw.textContent).toContain("/home/dana/");
    expect(screen.getByText(t("action", "details"))).toBeVisible();
  });

  /** Trying to read profiles again must not start a new cluster connection. */
  it("lets a failed connection re-read sign-in settings separately from retrying the connection", async () => {
    const user = userEvent.setup();
    report({
      context: "acme-prod-eu",
      at: "2026-10-04T08:28:40Z",
      direct: { state: "failed", error: "Expired", failure: "credentials" },
      proxy: { state: "notTried" },
    });
    vi.mocked(commands.cloudLoginTarget)
      .mockRejectedValueOnce(new Error("list failed"))
      .mockResolvedValueOnce({
        target: {
          binding: "orders",
          provider: "awsSso",
          identity: "ops",
          configuration: null,
          project: null,
        },
        command: "aws sso login --profile ops",
        chooseAccountCommand: null,
        remembered: false,
        awsProfiles: [],
      });
    fail("Expired", { exec_command: "aws" });
    await mount();
    expect(
      await screen.findByText("Could not read the cloud sign-in settings.")
    ).toBeVisible();
    expect(screen.getByText("Retry")).toBeVisible();
    await user.click(
      screen.getByRole("button", { name: "Read sign-in settings again" })
    );
    expect(
      await screen.findByRole("button", { name: "Sign in with AWS SSO" })
    ).toBeVisible();
    expect(
      screen.queryByText("Could not read the cloud sign-in settings.")
    ).toBeNull();
  });

  it("keeps the cluster filter usable while AWS lists profiles", async () => {
    report({
      context: "acme-prod-eu",
      at: "2026-10-04T08:28:40Z",
      direct: { state: "failed", error: "Expired", failure: "credentials" },
      proxy: { state: "notTried" },
    });
    let provide!: (login: CloudLoginOffer) => void;
    vi.mocked(commands.cloudLoginTarget).mockReturnValueOnce(
      new Promise<CloudLoginOffer>((resolve) => {
        provide = resolve;
      })
    );
    fail("Expired", { exec_command: "aws" });
    await mount();
    const checking = await screen.findByText(t("cluster", "loginChecking"));
    const filter = screen.getByRole("textbox");
    expect(filter).toBeEnabled();
    provide({
      target: {
        binding: "original",
        provider: "awsSso",
        identity: "ops",
        configuration: null,
        project: null,
      },
      command: "aws sso login --profile ops",
      remembered: true,
      awsProfiles: [],
      chooseAccountCommand: null,
    });
    expect(await screen.findByText("Last AWS profile")).toBeVisible();
    expect(checking).not.toBeInTheDocument();
    expect(screen.getByRole("textbox")).toBe(filter);
  });

  /** A local launch error must survive cleanup of the browser session. */
  it("explains a sign-in window that could not open without reporting cancellation", async () => {
    report({
      context: "acme-prod-eu",
      at: "2026-10-04T08:28:40Z",
      direct: {
        state: "failed",
        error: "window unavailable",
        failure: "signInWindowFailed",
      },
      proxy: { state: "notTried" },
    });
    fail("window unavailable", { exec_command: "gke-gcloud-auth-plugin" });
    await mount();
    expect(
      await screen.findByText("Could not open sign-in. Try again.")
    ).toBeVisible();
    expect(screen.queryByText("Sign-in cancelled")).toBeNull();
  });

  /** Closing a login prompt leaves its context available for another try. */
  it("offers a retry after cancellation without a connection failure", async () => {
    useClusterStore.setState({
      errorContext: "acme-prod-eu",
      loginError: "loginCancelled",
    });
    await mount();
    expect(
      await screen.findByRole("heading", { name: "Sign-in cancelled" })
    ).toBeVisible();
    expect(screen.getByRole("button", { name: "Retry" })).toBeEnabled();
    expect(screen.queryByText(/Could not connect to/)).toBeNull();
  });

  /** Neither timeout nor exit is a reason to wait for a second plugin invocation. */
  it.each(["signIn", "signInTimeout"] as const)(
    "offers the GKE account after %s without printing the plugin output",
    async (failure) => {
      const login = {
        binding: "original",
        provider: "google",
        identity: "ops@example.org",
        configuration: "work",
        project: "my-project",
      } as const;
      vi.mocked(commands.cloudLoginTarget).mockResolvedValue({
        target: login,
        chooseAccountCommand: null,
        remembered: false,
        awsProfiles: [],
        command:
          "gcloud auth login --force ops@example.org --configuration=work --project=my-project",
      });
      report({
        context: "acme-prod-eu",
        at: "2026-10-04T08:28:40Z",
        direct: {
          state: "failed",
          error: "long plugin output",
          failure,
        },
        proxy: { state: "notTried" },
      });
      fail("long plugin output", { exec_command: "gke-gcloud-auth-plugin" });
      await mount();
      if (failure === "signInTimeout") {
        expect(
          await screen.findByText("Sign-in timed out. Try again.")
        ).toBeVisible();
        expect(screen.queryByText(/VPN/)).not.toBeInTheDocument();
      }
      expect(
        await screen.findByRole("button", { name: /Sign in with Google/ })
      ).toBeVisible();
      expect(
        screen.getByText("ops@example.org", { selector: "dd" })
      ).toBeVisible();
      expect(screen.getByText(/long plugin output/)).not.toBeVisible();
      vi.mocked(commands.cloudLoginTarget).mockResolvedValue(null);
    }
  );

  /** Fails if a plugin's path in the home directory is printed in the line. */
  it("names a failed credential plugin by its program alone", async () => {
    report({
      context: "acme-prod-eu",
      at: "2026-10-04T08:28:40Z",
      direct: {
        state: "failed",
        error: "Authentication error: exited 1",
        failure: "signIn",
      },
      proxy: { state: "notTried" },
    });
    fail("Authentication error: exited 1", {
      exec_command: "/home/dana/bin/kubelogin get-token --oidc-issuer-url x",
    });

    await mount();

    expect(
      await screen.findByText(
        t("cluster", "failPlugin", { plugin: "kubelogin" })
      )
    ).toBeVisible();
  });
});

describe("a front door whose kubeconfig could not be read", () => {
  /** A space and a line feed can name two different files that otherwise look identical. */
  it.each([
    { hasContexts: true, exists: true },
    { hasContexts: false, exists: true },
    { hasContexts: false, exists: false },
  ])(
    "preserves whitespace in the masked path with contexts = $hasContexts and exists = $exists",
    async ({ hasContexts, exists }) => {
      if (!hasContexts) useClusterStore.setState({ contexts: [] });
      const identity = usePrivacyStore.getState();
      usePrivacyStore.setState({
        hidePaths: true,
        identity: {
          roots: [{ root: "/home/lena", standIn: "~" }],
          user: "lena",
        },
      });
      const path = "/home/lena/a  b\nconfig";
      vi.mocked(commands.getKubeconfigSource).mockResolvedValueOnce({
        candidates: [
          { path, origin: "env", exists, error: null, contexts: [] },
        ],
        kubeconfig_env: path,
        counts: exists ? { contexts: 0, clusters: 0, users: 0 } : null,
        error: exists ? null : "file not found",
      });
      const view = await mount();
      try {
        const file = await screen.findByText("~/a b config");
        expect(file.textContent).toBe("~/a  b\nconfig");
        expect(file).toHaveClass("whitespace-pre-wrap", "wrap-anywhere");
        expect(document.body.innerHTML).not.toContain("/home/lena");
      } finally {
        view.unmount();
        usePrivacyStore.setState(identity);
      }
    }
  );

  /** The saved file list may arrive after the source or even after the contexts. */
  it.each([true, false])(
    "waits for the pins before changing files with contexts = %s",
    async (hasContexts) => {
      if (!hasContexts) useClusterStore.setState({ contexts: [] });
      let finish!: () => void;
      vi.mocked(commands.getKubeconfigPaths).mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = () => resolve(["/before"]);
          })
      );
      await mount();
      const change = await screen.findByRole("button", {
        name: t("action", hasContexts ? "change" : "chooseDifferentFile"),
      });
      expect.soft(change).toBeDisabled();
      await act(async () => finish());
      await waitFor(() => expect(change).toBeEnabled());
      if (hasContexts)
        expect(
          await screen.findByRole("button", {
            name: t("action", "useTheDefault"),
          })
        ).toBeEnabled();
    }
  );

  /** A lookup refusal must leave a route back to a checked selection. */
  it("keeps the file picker disabled until a refused read is retried", async () => {
    useClusterStore.setState({ contexts: [] });
    vi.mocked(commands.getKubeconfigPaths).mockRejectedValueOnce(
      new Error("saved paths unreadable")
    );
    await mount();
    await screen.findByText(/saved paths unreadable/);
    expect
      .soft(screen.getByRole("button", { name: t("action", "chooseFile") }))
      .toBeDisabled();
    await userEvent.click(
      screen.getByRole("button", { name: "Try the read again" })
    );
    expect(
      await screen.findByRole("button", {
        name: t("action", "chooseDifferentFile"),
      })
    ).toBeEnabled();
  });

  /** Nobody knows whether an unresolved file exists, even when the other candidate is missing. */
  it("reports an unchecked path instead of sending the reader to install a cluster", async () => {
    useClusterStore.setState({ contexts: [] });
    vi.mocked(commands.getKubeconfigSource).mockResolvedValueOnce({
      candidates: [
        {
          path: "/absent",
          origin: "env",
          exists: false,
          error: null,
          contexts: [],
        },
        {
          path: "/locked",
          origin: "env",
          exists: null,
          error: "Cannot check /locked",
          contexts: [],
        },
      ],
      kubeconfig_env: "/absent:/locked",
      counts: null,
      error: "Cannot read the selection",
    });
    await renderWithRouter(<ClusterFrontDoor />);
    await screen.findByText(/locked/);
    expect(screen.queryByText(t("empty", "noKubeconfigFound"))).toBeNull();
    expect(screen.getByText(/Cannot check \/locked/)).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Try the read again" })
    ).toBeEnabled();
  });

  /** The failure can be in a later file or a disk read, even when the first file exists. */
  it("does not claim to have read the first file or blame YAML after a failed lookup", async () => {
    useClusterStore.setState({ contexts: [] });
    vi.mocked(commands.getKubeconfigSource).mockResolvedValueOnce({
      candidates: ["/first", "/last"].map((path) => ({
        path,
        exists: true,
        error: null,
        contexts: [],
        origin: "env",
      })),
      kubeconfig_env: "/first:/last",
      counts: null,
      error: "Cannot read /last",
    });
    await renderWithRouter(<ClusterFrontDoor />);
    expect(await screen.findByText("Cannot read /last")).toBeVisible();
    expect(screen.queryByText(t("cluster", "wasRead"))).toBeNull();
    expect(screen.queryByText(/not valid YAML/)).toBeNull();
  });

  /** A nonempty variable made of separators still uses the default lookup. */
  it("does not report a separator-only KUBECONFIG as unset", async () => {
    useClusterStore.setState({ contexts: [] });
    vi.mocked(commands.getKubeconfigSource).mockResolvedValueOnce({
      candidates: [
        {
          path: "/home/dev/.kube/config",
          exists: false,
          error: null,
          contexts: [],
          origin: "default",
        },
      ],
      kubeconfig_env: "::",
      counts: null,
      error: "file not found",
    });
    await renderWithRouter(<ClusterFrontDoor />);
    expect(await screen.findByText(t("empty", "lookedAt"))).toBeVisible();
    expect(screen.queryByText(/\$KUBECONFIG unset/)).toBeNull();
  });

  /** A pending or refused read must not claim that a pinned context came from the default lookup. */
  it("keeps the source unknown while there are still contexts to show", async () => {
    vi.mocked(commands.getKubeconfigPaths).mockResolvedValueOnce([
      "/fixture/pinned",
    ]);
    let refuse!: () => void;
    vi.mocked(commands.getKubeconfigSource).mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          refuse = () => reject(new Error("not readable"));
        })
    );
    await mount();
    expect(await screen.findByText(NAMES[0])).toBeVisible();
    expect(await screen.findByText(t("action", "useTheDefault"))).toBeVisible();
    expect.soft(screen.queryByText(t("cluster", "defaultLookup"))).toBeNull();
    expect.soft(screen.queryByText(t("settings", "readingFile"))).toBeVisible();
    await act(async () => refuse());
    expect(
      await screen.findByText(t("settings", "kubeconfigUnreadable"))
    ).toBeVisible();
    expect(screen.queryByText(t("cluster", "defaultLookup"))).toBeNull();
  });

  /** A path that exists can still have failed to parse. */
  it("names a failed parse beside the contexts from the last successful read", async () => {
    vi.mocked(commands.getKubeconfigSource).mockResolvedValueOnce({
      candidates: [
        {
          path: "/fixture/pinned",
          exists: true,
          error: null,
          contexts: [],
          origin: "override",
        },
      ],
      error: "invalid yaml",
      kubeconfig_env: null,
      counts: null,
    });
    await mount();
    expect(
      await screen.findByText(t("settings", "kubeconfigUnreadable"))
    ).toBeVisible();
    expect(screen.queryByText(t("cluster", "readFrom"))).toBeNull();
    expect(screen.getByText(NAMES[0])).toBeVisible();
  });

  /**
   * A failed source read left `source` undefined, which the screen took for
   * "no kubeconfig found" and sent the reader to install a cluster. Fails if
   * the failure is said as an absent file.
   */
  it("says the kubeconfig could not be read, not that none was found", async () => {
    useClusterStore.setState({ contexts: [] });
    vi.mocked(commands.getKubeconfigSource).mockRejectedValueOnce(
      new Error("permission denied")
    );
    await renderWithRouter(<ClusterFrontDoor />);

    expect(
      await screen.findByText("Could not read the kubeconfig.")
    ).toBeInTheDocument();
    expect(screen.queryByText(t("empty", "notConnectedYet"))).toBeNull();
  });
});
