import { describe, it, expect, vi, beforeEach } from "vite-plus/test";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import userEvent from "@testing-library/user-event";

// ----- Mocks -----

vi.mock("@/lib/commands", () => ({
  commands: {
    cancelAuthSession: vi.fn(async () => undefined),
    cloudLoginTarget: vi.fn(async () => null),
    checkCloudLogin: vi.fn(async () => "waiting"),
  },
}));

// Stub the underlying Terminal child — we don't need a real xterm here.
// We DO want a way to fire its `onClose` callback synthetically, so we
// expose it via a data-testid trigger.
vi.mock("./Terminal", () => ({
  Terminal: ({
    sessionId,
    metadata,
    onClose,
  }: {
    sessionId: string;
    metadata: { title: string; subtitle: string };
    onClose: () => void;
  }) => (
    <div
      data-testid="terminal-stub"
      data-session-id={sessionId}
      data-subtitle={metadata.subtitle}
    >
      <button data-testid="terminal-stub-close" onClick={() => onClose()}>
        stub-close
      </button>
    </div>
  ),
}));

import { commands } from "@/lib/commands";
import { useClusterStore } from "@/stores/clusterStore";
import { AuthTerminal } from "./AuthTerminal";

// ----- Helpers -----

const baseProps = {
  open: true,
  onClose: vi.fn(),
  authSessionId: "auth-1",
  terminalSessionId: "term-1",
  context: "orders-dev",
  command: "kubectl-oidc_login --server https://example",
};

function renderDialog(overrides: Partial<typeof baseProps> = {}) {
  const props = { ...baseProps, ...overrides, onClose: vi.fn() };
  const result = render(
    <QueryClientProvider client={new QueryClient()}>
      <AuthTerminal {...props} />
    </QueryClientProvider>
  );
  return { ...result, props };
}

// ----- Characterization tests -----
//
// These pin what AuthTerminal currently does. They MUST stay green
// across the upcoming terminal-auth subsystem rewrite — they describe
// the dialog's contract with its caller, not the broken backend.

describe("AuthTerminal", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("renders the Authentication Required dialog when open", () => {
    renderDialog();
    expect(
      screen.getByRole("heading", { name: /authentication required/i })
    ).toBeInTheDocument();
  });

  it("shows the cluster context name in the header", () => {
    renderDialog({ context: "production-eks" });
    // Header reads: "Context: production-eks"
    expect(screen.getByText("production-eks")).toBeInTheDocument();
  });

  it("checks a copied command quietly and reconnects once without starting another browser", async () => {
    userEvent.setup();
    const target = {
      provider: "awsSso",
      identity: "platform",
      configuration: null,
      project: null,
    } as const;
    vi.mocked(commands.cloudLoginTarget).mockResolvedValueOnce({
      command: "aws sso login --profile platform",
      chooseAccountCommand: null,
      remembered: true,
      awsProfiles: [],
      target,
    });
    const connect = vi
      .spyOn(useClusterStore.getState(), "connect")
      .mockResolvedValue();
    try {
      const { props } = renderDialog({ command: "aws eks get-token" });
      const check = await screen.findByRole("button", {
        name: "Check sign-in",
      });
      expect(commands.checkCloudLogin).not.toHaveBeenCalled();
      vi.useFakeTimers();
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Copy command" }));
      });
      expect(commands.checkCloudLogin).toHaveBeenCalledExactlyOnceWith(
        baseProps.context,
        target,
        false
      );
      expect(connect).not.toHaveBeenCalled();
      vi.mocked(commands.checkCloudLogin).mockResolvedValueOnce("ready");
      await act(() => vi.advanceTimersByTimeAsync(5000));
      expect(commands.checkCloudLogin).toHaveBeenCalledTimes(2);
      expect(connect).toHaveBeenCalledExactlyOnceWith(baseProps.context, {
        login: target,
        alreadySignedIn: true,
      });
      expect(props.onClose).toHaveBeenCalledOnce();
      expect(check).toBeDisabled();
      await act(() => vi.advanceTimersByTimeAsync(15000));
      expect(connect).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
      connect.mockRestore();
    }
  });

  it("ignores a check for the previous tenant and never overlaps manual checks", async () => {
    const user = userEvent.setup();
    const target = {
      provider: "azure",
      identity: "example.org",
      configuration: null,
      project: null,
    } as const;
    vi.mocked(commands.cloudLoginTarget).mockResolvedValueOnce({
      command: "az login --output none --tenant example.org",
      chooseAccountCommand: "az login --output none",
      remembered: true,
      awsProfiles: [],
      target,
    });
    let finish!: () => void;
    const pending = new Promise<"ready">((resolve) => {
      finish = () => resolve("ready");
    });
    const connect = vi
      .spyOn(useClusterStore.getState(), "connect")
      .mockResolvedValue();
    try {
      renderDialog();
      const check = await screen.findByRole("button", {
        name: "Check sign-in",
      });
      vi.mocked(commands.checkCloudLogin).mockReturnValueOnce(pending);
      fireEvent.click(check);
      fireEvent.click(check);
      expect(check).toBeDisabled();
      expect(commands.checkCloudLogin).toHaveBeenCalledExactlyOnceWith(
        baseProps.context,
        target,
        false
      );
      await user.click(
        screen.getByRole("button", { name: "Use another tenant" })
      );
      await act(async () => {
        finish();
        await pending;
      });
      expect(connect).not.toHaveBeenCalled();
      await user.click(screen.getByRole("button", { name: "Check sign-in" }));
      expect(commands.checkCloudLogin).toHaveBeenLastCalledWith(
        baseProps.context,
        { ...target, identity: null },
        false
      );
      expect(connect).not.toHaveBeenCalled();
    } finally {
      connect.mockRestore();
    }
  });

  /** A context alias may name another cloud. The button must identify the actual credential plugin. */
  it.each([
    ["google", "gke", "Sign in with Google Cloud"],
    ["googleAdc", "gke", "Sign in with Google Cloud ADC"],
    ["awsSso", "eks", "Sign in with AWS SSO"],
    ["azure", "aks", "Sign in with Microsoft Azure"],
  ] as const)(
    "marks the %s sign-in without changing its accessible name",
    async (provider, mark, name) => {
      vi.mocked(commands.cloudLoginTarget).mockResolvedValueOnce({
        target: {
          provider,
          identity: null,
          configuration: null,
          project: null,
        },
        command: "login",
        chooseAccountCommand: null,
        awsProfiles: [],
        remembered: false,
      });
      renderDialog();
      const signIn = await screen.findByRole("button", { name });
      expect(signIn.querySelector("svg[data-provider]")).toHaveAttribute(
        "data-provider",
        mark
      );
      expect(signIn.querySelector("svg[data-provider]")).toHaveAttribute(
        "aria-hidden",
        "true"
      );
    }
  );

  it("can copy the last GKE sign-in or choose another account without losing it", async () => {
    const user = userEvent.setup();
    const chooseAccountCommand =
      "gcloud auth login --force --configuration=work";
    const command =
      "gcloud auth login --force dev@example.org --configuration=work";
    vi.mocked(commands.cloudLoginTarget).mockResolvedValueOnce({
      command,
      chooseAccountCommand,
      remembered: true,
      awsProfiles: [],
      target: {
        provider: "google",
        identity: "dev@example.org",
        configuration: "work",
        project: null,
      },
    });
    renderDialog({ command: "gke-gcloud-auth-plugin" });
    expect(await screen.findByText("Last sign-in")).toBeVisible();
    await user.click(screen.getByText("Terminal command"));
    const copy = screen.getByRole("button", { name: "Copy command" });
    await user.click(copy);
    expect(await navigator.clipboard.readText()).toBe(command);
    await user.click(
      screen.getByRole("button", { name: "Use another account" })
    );
    expect(screen.getByText("Choose in browser")).toBeVisible();
    expect(screen.queryByText("dev@example.org")).toBeNull();
    await user.click(copy);
    expect(await navigator.clipboard.readText()).toBe(chooseAccountCommand);
    await user.click(screen.getByRole("button", { name: "Use last account" }));
    await user.click(copy);
    expect(await navigator.clipboard.readText()).toBe(command);
    expect(commands.cancelAuthSession).not.toHaveBeenCalled();
  });

  it("uses the chosen EKS profile for both the clipboard and reconnect", async () => {
    const user = userEvent.setup();
    const profiles = ["platform", "dev"].map((name) => ({
      name,
      command: `aws sso login --profile ${name}`,
    }));
    const target = {
      provider: "awsSso",
      identity: "platform",
      configuration: null,
      project: null,
    } as const;
    vi.mocked(commands.cloudLoginTarget).mockResolvedValueOnce({
      command: profiles[0].command,
      chooseAccountCommand: null,
      remembered: true,
      awsProfiles: profiles,
      target,
    });
    const connect = vi
      .spyOn(useClusterStore.getState(), "connect")
      .mockResolvedValue();
    try {
      renderDialog({ command: "aws eks get-token" });
      expect(await screen.findByText("Last AWS profile")).toBeVisible();
      const copy = screen.getByRole("button", { name: "Copy command" });
      await user.click(copy);
      expect(await navigator.clipboard.readText()).toBe(profiles[0].command);
      const profile = screen.getByRole("combobox", {
        name: "Last AWS profile",
      });
      profile.focus();
      await user.keyboard("{Enter}{End}{Enter}");
      await user.click(copy);
      expect(await navigator.clipboard.readText()).toBe(profiles[1].command);
      await user.click(
        screen.getByRole("button", { name: "Sign in with AWS SSO" })
      );
      expect(connect).toHaveBeenCalledWith(baseProps.context, {
        login: { ...target, identity: "dev" },
      });
    } finally {
      connect.mockRestore();
    }
  });

  it("can leave out the last AKS tenant and restore it before sign-in", async () => {
    const user = userEvent.setup();
    const tenant = "3a60c671-82aa-460d-827f-4237e15cd448";
    const chooseAccountCommand = "az login --output none";
    const command = `${chooseAccountCommand} --tenant ${tenant}`;
    vi.mocked(commands.cloudLoginTarget).mockResolvedValueOnce({
      command,
      chooseAccountCommand,
      remembered: true,
      awsProfiles: [],
      target: {
        provider: "azure",
        identity: tenant,
        configuration: null,
        project: null,
      },
    });
    renderDialog({ command: "kubelogin get-token -l azurecli" });
    expect(await screen.findByText("Last tenant")).toBeVisible();
    await user.click(
      screen.getByRole("button", { name: "Use another tenant" })
    );
    expect(screen.queryByText(tenant)).toBeNull();
    const copy = screen.getByRole("button", { name: "Copy command" });
    await user.click(copy);
    expect(await navigator.clipboard.readText()).toBe(chooseAccountCommand);
    await user.click(screen.getByRole("button", { name: "Use last tenant" }));
    await user.click(copy);
    expect(await navigator.clipboard.readText()).toBe(command);
  });

  it("offers a configured login before the raw terminal and keeps the interactive fallback", async () => {
    const user = userEvent.setup();
    const command = "az login --output none --tenant example.org";
    vi.mocked(commands.cloudLoginTarget).mockResolvedValueOnce({
      command,
      chooseAccountCommand: null,
      remembered: false,
      awsProfiles: [],
      target: {
        provider: "azure",
        identity: "example.org",
        configuration: null,
        project: null,
      },
    });
    renderDialog({ command: "kubelogin get-token -l azurecli" });
    expect(
      await screen.findByRole("button", {
        name: /Sign in with Microsoft Azure/,
      })
    ).toBeVisible();
    expect(screen.getByText("example.org", { selector: "dd" })).toBeVisible();
    expect(screen.queryByTestId("terminal-stub")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Copy command" }));
    expect(await navigator.clipboard.readText()).toBe(command);
    expect(commands.cancelAuthSession).not.toHaveBeenCalled();
    expect(screen.queryByTestId("terminal-stub")).toBeNull();
    await user.click(
      screen.getByRole("button", { name: /Open plugin terminal/ })
    );
    expect(screen.getByTestId("terminal-stub")).toBeVisible();
  });

  it("shows the command line when provided", async () => {
    const cmd = "kubectl-oidc_login --server https://idp.test";
    renderDialog({ command: cmd });
    expect(await screen.findByText(cmd)).toBeInTheDocument();
  });

  it("hides the command row when command is an empty string", () => {
    renderDialog({ command: "" });
    expect(screen.queryByText(/^Command:/)).not.toBeInTheDocument();
  });

  it("forwards the terminal session id to the Terminal child", async () => {
    renderDialog({ terminalSessionId: "term-xyz" });
    expect(await screen.findByTestId("terminal-stub")).toHaveAttribute(
      "data-session-id",
      "term-xyz"
    );
  });

  it("calls cancelAuthSession then onClose when Esc / overlay closes the dialog", async () => {
    const { props } = renderDialog();
    const user = userEvent.setup();

    // Radix Dialog: ESC triggers onOpenChange(false)
    await user.keyboard("{Escape}");

    expect(commands.cancelAuthSession).toHaveBeenCalledWith("auth-1");
    expect(props.onClose).toHaveBeenCalledTimes(1);
  });

  it("calls onClose when the underlying Terminal emits onClose (process exited)", async () => {
    const { props } = renderDialog();
    const user = userEvent.setup();

    // Click the stub's close button to trigger the Terminal's onClose
    await user.click(await screen.findByTestId("terminal-stub-close"));

    // Terminal-driven close does NOT cancel the auth session — backend
    // will emit AuthFlowCompleted or AuthFlowCancelled itself. Asserting
    // the contract: only onClose runs.
    expect(commands.cancelAuthSession).not.toHaveBeenCalled();
    expect(props.onClose).toHaveBeenCalledTimes(1);
  });

  it("renders nothing visible when open is false", () => {
    renderDialog({ open: false });
    expect(
      screen.queryByRole("heading", { name: /authentication required/i })
    ).not.toBeInTheDocument();
    expect(screen.queryByTestId("terminal-stub")).not.toBeInTheDocument();
  });
});
