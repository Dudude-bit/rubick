import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import type { AuditFinding } from "@/generated/types";
import { useToast } from "@/components/ui/use-toast";
import { useClusterStore } from "@/stores/clusterStore";
import { usePrivacyStore } from "@/stores/privacyStore";
import { setHostOs } from "@/lib/platform";

const hostCopy = vi.hoisted(() => vi.fn(async (_text: string) => {}));
vi.mock("@/lib/host", async (original) => ({
  ...(await original<typeof import("@/lib/host")>()),
  copyText: hostCopy,
}));

const cliKubeconfig = vi.fn((context: string) =>
  Promise.resolve({
    files: `/home/me/.kube/${context}.yaml:/home/me/.kube/config`,
  })
);
vi.mock("@/lib/commands", () => ({
  commands: { cliKubeconfig: (context: string) => cliKubeconfig(context) },
}));

const { RuleExplained } = await import("./FindingList");

describe("the fix a finding offers to copy", () => {
  beforeEach(() => {
    hostCopy.mockReset();
    cliKubeconfig.mockReset();
    useClusterStore.setState({ currentContext: "default", isConnected: true });
  });

  /** Hiding a home directory on screen must not send its stand-in to the shell. */
  it("hides the path before shell quoting and copies the real command", async () => {
    const before = usePrivacyStore.getState();
    const files = "/home/o'neal/.kube/config";
    usePrivacyStore.setState({
      hidePaths: true,
      identity: {
        roots: [{ root: "/home/o'neal", standIn: "~" }],
        user: "o'neal",
      },
    });
    cliKubeconfig.mockResolvedValue({ files });
    const writeText = vi.fn(async (_text: string) => {});
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    try {
      render(
        <QueryClientProvider client={new QueryClient()}>
          <RuleExplained
            rule="removed-api-in-helm-release"
            kind="HelmRelease.helm.sh"
          />
        </QueryClientProvider>
      );
      const copy = screen.getByRole("button", { name: "Copy" });
      await waitFor(() => expect(copy).toBeEnabled());
      expect(screen.getByText(/helm mapkubeapis/)).toHaveTextContent(
        "~/.kube/config"
      );
      expect(document.body).not.toHaveTextContent("neal");
      expect(screen.getByText(/example.*full path/i)).toBeVisible();
      fireEvent.click(copy);
      await waitFor(() => expect(hostCopy).toHaveBeenCalledTimes(1));
      expect(hostCopy.mock.calls[0][0]).toContain(
        "KUBECONFIG='/home/o'\\''neal/.kube/config'"
      );
      cliKubeconfig.mockRejectedValueOnce(new Error(`unreadable ${files}`));
      await waitFor(() => expect(copy).toBeEnabled());
      fireEvent.click(copy);
      expect(await screen.findByText(/unreadable/)).toHaveTextContent(
        "unreadable ~/.kube/config"
      );
      expect(hostCopy).toHaveBeenCalledTimes(1);
      expect(writeText).not.toHaveBeenCalled();
      act(() => usePrivacyStore.setState({ hidePaths: false }));
      expect(screen.getByText(/unreadable/)).toHaveTextContent(files);
    } finally {
      usePrivacyStore.setState(before);
    }
  });

  /** A change between opening a finding and copying its delete command must never retarget that click. */
  it.each([
    [{ files: "/other/config" }, "KUBECONFIG=/other/config"],
    [{ awsProfile: "ops" }, "AWS_PROFILE=ops"],
    [
      { googleAccount: "ops@example.org" },
      "CLOUDSDK_CORE_ACCOUNT=ops@example.org",
    ],
    [
      { azureTenant: "shop.onmicrosoft.com" },
      "AZURE_TENANT_ID=shop.onmicrosoft.com",
    ],
  ] as const)(
    "waits for another click on the updated command after %j",
    async (change, marker) => {
      const writeText = vi.fn(async (_text: string) => {});
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: { writeText },
      });
      const { result } = renderHook(() => useToast());
      const previous = result.current.toasts[0]?.id;
      render(
        <QueryClientProvider client={new QueryClient()}>
          <RuleExplained
            rule="pss-privileged"
            kind="Pod"
            subject={{ kind: "Pod", namespace: "shop", name: "web-x" }}
            finding={{
              rule: "pss-privileged",
              severity: "high",
              what: [
                {
                  says: "set",
                  at: { list: "ephemeralContainers", container: "debugger" },
                  field: "securityContext.privileged",
                  value: "true",
                },
              ],
            }}
          />
        </QueryClientProvider>
      );
      const copy = screen.getByRole("button", { name: "Copy" });
      await waitFor(() => expect(copy).toBeEnabled());
      cliKubeconfig.mockResolvedValue({
        files: "/home/me/.kube/default.yaml:/home/me/.kube/config",
        ...change,
      });
      fireEvent.click(copy);
      await waitFor(() =>
        expect(result.current.toasts[0]?.id).not.toBe(previous)
      );
      expect(writeText).not.toHaveBeenCalled();
      expect(hostCopy).not.toHaveBeenCalled();
      expect(result.current.toasts[0].title).toBe("Could not copy");
      const renewed = await screen.findByText((text) => text.includes(marker));
      expect(renewed.textContent).toContain("delete pod web-x");
      fireEvent.click(copy);
      await waitFor(() =>
        expect(hostCopy).toHaveBeenCalledWith(renewed.textContent)
      );
    }
  );

  function showHelmFix() {
    const writeText = vi.fn(async (_text: string) => {});
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    render(
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
      >
        <RuleExplained
          rule="removed-api-in-helm-release"
          kind="HelmRelease.helm.sh"
          subject={{
            kind: "HelmRelease.helm.sh",
            namespace: "shop",
            name: "web",
          }}
          finding={{
            rule: "removed-api-in-helm-release",
            severity: "high",
            what: [
              {
                says: "stored",
                kind: "Ingress",
                name: "web",
                api: "extensions/v1beta1",
                served: false,
                removal: {
                  removed: "1.22",
                  replacement: "networking.k8s.io/v1",
                  since: null,
                },
              },
            ],
          }}
        />
      </QueryClientProvider>
    );
    return writeText;
  }

  /** A later choice of chart YAML wins even if the earlier Helm command has yet to answer. */
  it.each(["answers", "fails"])(
    "keeps the chart on the clipboard when a delayed command %s",
    async (outcome) => {
      const writeText = showHelmFix();
      const { result } = renderHook(() => useToast());
      const command = screen.getByRole("button", { name: "Copy" });
      await waitFor(() => expect(command).toBeEnabled());
      let finish!: () => void;
      cliKubeconfig.mockReturnValueOnce(
        new Promise((resolve, reject) => {
          finish = () =>
            outcome === "answers"
              ? resolve({
                  files: "/home/me/.kube/default.yaml:/home/me/.kube/config",
                })
              : reject(new Error("files unread"));
        })
      );
      fireEvent.click(command);
      expect(cliKubeconfig).toHaveBeenCalledTimes(2);
      await waitFor(() => expect(command).toBeDisabled());
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Copy YAML" }));
      });
      expect(writeText).toHaveBeenCalledWith(
        "apiVersion: networking.k8s.io/v1\nkind: Ingress"
      );
      const chartToast = result.current.toasts[0].id;
      await act(async () => finish());
      if (outcome === "answers")
        await waitFor(() => expect(command).toBeEnabled());
      else await screen.findByText(/files unread/);
      expect(writeText).toHaveBeenCalledTimes(1);
      expect(hostCopy).not.toHaveBeenCalled();
      expect(result.current.toasts[0].id).toBe(chartToast);
    }
  );

  /** A chart fragment is never a shell command, even when both changes are needed. */
  it("can copy the chart separately while the Helm target is unreadable", async () => {
    const reason = `files unread /work dir/\n${"a".repeat(200)}`;
    cliKubeconfig.mockRejectedValueOnce(new Error(reason));
    const writeText = showHelmFix();
    const message = await screen.findByText(/files unread/);
    expect(message.textContent).toContain(reason);
    expect(message).toHaveClass("wrap-anywhere", "whitespace-pre-wrap");
    const command = screen.getByRole("button", { name: "Copy" });
    expect(command).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Copy YAML" }));
    expect(cliKubeconfig).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenLastCalledWith(
      "apiVersion: networking.k8s.io/v1\nkind: Ingress"
    );
    fireEvent.click(screen.getByRole("button", { name: "Ask again" }));
    await waitFor(() => expect(command).toBeEnabled());
    cliKubeconfig.mockRejectedValueOnce(new Error("file moved"));
    fireEvent.click(command);
    await screen.findByText(/file moved/);
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(command).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Ask again" }));
    await waitFor(() => expect(command).toBeEnabled());
    fireEvent.click(command);
    await waitFor(() => expect(hostCopy).toHaveBeenCalledTimes(1));
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(hostCopy.mock.calls[0][0]).toContain(
      "helm mapkubeapis web --namespace shop"
    );
    expect(hostCopy.mock.calls[0][0]).not.toContain("apiVersion:");
  });

  /** A YAML value that looks like a shell variable does not need any CLI target. */
  it("still lets the reader copy a plain YAML fix naming KUBECONFIG while the files are unknown", async () => {
    cliKubeconfig.mockRejectedValueOnce(new Error("files unread"));
    render(
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
      >
        <RuleExplained
          rule="env-secret-literal"
          kind="Pod"
          finding={{
            rule: "env-secret-literal",
            severity: "medium",
            what: [
              {
                says: "envLiteral",
                at: { list: "containers", container: "web" },
                variable: "KUBECONFIG",
              },
            ],
          }}
        />
      </QueryClientProvider>
    );
    expect(screen.getByText(/name: KUBECONFIG/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Copy" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Ask again" })).toBeNull();
  });

  /** Pasting the initial rewrite cannot drop storedVersions after a partial replace. */
  it("copies the rewrite alone and offers the status patch with its own instruction", async () => {
    const copied = hostCopy;
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: vi.fn() },
    });
    const files = "/first\nsecond";
    cliKubeconfig.mockResolvedValue({ files });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <RuleExplained
          rule="crd-version-deprecated"
          kind="CustomResourceDefinition"
          subject={{
            kind: "CustomResourceDefinition",
            namespace: null,
            name: "crontabs.example.com",
          }}
          finding={{
            rule: "crd-version-deprecated",
            severity: "medium",
            what: [
              {
                says: "deprecated",
                version: "v1alpha1",
                warning: null,
                stored: true,
                storage: false,
              },
              {
                says: "storedAs",
                group: "example.com",
                kind: "CronTab",
                storage: "true",
                stored: ["v1alpha1", "true"],
                current: ["true"],
              },
            ],
          }}
        />
      </QueryClientProvider>
    );
    const copy = screen.getByRole("button", { name: "Copy" });
    await waitFor(() => expect(copy).toBeEnabled());
    fireEvent.click(copy);
    await waitFor(() => expect(copied).toHaveBeenCalledTimes(1));
    expect(copied.mock.calls[0][0]).toContain("replace -f -");
    expect(copied.mock.calls[0][0]).not.toContain("storedVersions");
    expect(screen.getByText(/every object/i)).toHaveTextContent(
      /get.*replace/i
    );
    const patch = screen.getByRole("button", { name: "Copy status patch" });
    await waitFor(() => expect(patch).toBeEnabled());
    cliKubeconfig.mockRejectedValueOnce(new Error("file replaced"));
    fireEvent.click(patch);
    await screen.findByText(/file replaced/);
    expect(copied).toHaveBeenCalledTimes(1);
    expect(patch).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Ask again" }));
    await waitFor(() => expect(patch).toBeEnabled());
    fireEvent.click(patch);
    await waitFor(() => expect(copied).toHaveBeenCalledTimes(2));
    expect(copied.mock.calls[1][0]).toContain(files);
    expect(copied.mock.calls[1][0]).toContain(
      "patch customresourcedefinitions crontabs.example.com"
    );
    expect(copied.mock.calls[1][0]).not.toContain("replace -f -");
  });

  /** A failed lookup left a runnable Copy action and no explanation on Windows. */
  it("holds the fix until a PowerShell command can use the current profile", async () => {
    setHostOs("windows");
    try {
      cliKubeconfig.mockRejectedValueOnce(new Error("profile changed"));
      render(
        <QueryClientProvider
          client={
            new QueryClient({ defaultOptions: { queries: { retry: false } } })
          }
        >
          <RuleExplained
            rule="pss-privileged"
            kind="Pod"
            finding={{
              rule: "pss-privileged",
              severity: "high",
              what: [
                {
                  says: "set",
                  at: { list: "ephemeralContainers", container: "debugger" },
                  field: "securityContext.privileged",
                  value: "true",
                },
              ],
            }}
            subject={{ kind: "Pod", namespace: "shop", name: "web-x" }}
          />
        </QueryClientProvider>
      );
      expect(await screen.findByText(/profile changed/)).toBeVisible();
      const copy = screen.getByRole("button", { name: "Copy" });
      expect(copy).toBeDisabled();
      fireEvent.click(screen.getByRole("button", { name: "Ask again" }));
      await waitFor(() => expect(copy).toBeEnabled());
    } finally {
      setHostOs("linux");
    }
  });

  /**
   * Two kubeconfig files can each call a cluster `default`. Fails if the
   * command shown leaves out the files the app read the context on screen
   * from, so a terminal reading its own file deletes the other cluster's pod.
   */
  it("names the files the app read the cluster on screen from", async () => {
    const finding: AuditFinding = {
      rule: "pss-privileged",
      severity: "high",
      what: [
        {
          says: "set",
          at: { list: "ephemeralContainers", container: "debugger" },
          field: "securityContext.privileged",
          value: "true",
        },
      ],
    };
    render(
      <QueryClientProvider client={new QueryClient()}>
        <RuleExplained
          rule="pss-privileged"
          kind="Pod"
          finding={finding}
          subject={{ kind: "Pod", namespace: "shop", name: "web-x" }}
        />
      </QueryClientProvider>
    );
    expect(
      await screen.findByText(
        "KUBECONFIG=/home/me/.kube/default.yaml:/home/me/.kube/config kubectl --context default delete pod web-x --namespace shop"
      )
    ).toBeInTheDocument();
    expect(cliKubeconfig).toHaveBeenCalledWith("default");
  });

  /**
   * The files were named once, then the kubeconfig changed and naming them
   * failed: the answer held from before named files the app no longer reads
   * the context from. Fails if the fix goes on naming them, or does not say
   * why it cannot.
   */
  it("names no files from before a failed ask, and says why with a way to ask again", async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={client}>
        <RuleExplained
          rule="pss-privileged"
          kind="Pod"
          finding={{
            rule: "pss-privileged",
            severity: "high",
            what: [
              {
                says: "set",
                at: { list: "ephemeralContainers", container: "debugger" },
                field: "securityContext.privileged",
                value: "true",
              },
            ],
          }}
          subject={{ kind: "Pod", namespace: "shop", name: "web-x" }}
        />
      </QueryClientProvider>
    );
    await screen.findByText(/^KUBECONFIG=\/home\/me/);
    cliKubeconfig.mockImplementationOnce(() =>
      Promise.reject(new Error('"default" is named in both a.yaml and b.yaml'))
    );
    await act(() => client.invalidateQueries());
    expect(
      await screen.findByText(
        "KUBECONFIG=FILES kubectl --context default delete pod web-x --namespace shop"
      )
    ).toBeInTheDocument();
    expect(screen.getByText(/could not be told/).textContent).toContain(
      "is named in both a.yaml and b.yaml"
    );
    cliKubeconfig.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Ask again" }));
    await waitFor(() => expect(cliKubeconfig).toHaveBeenCalledWith("default"));
  });
});
