import { describe, expect, it, vi } from "vite-plus/test";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import type { AuditFinding } from "@/generated/types";
import { useClusterStore } from "@/stores/clusterStore";
import { setHostOs } from "@/lib/platform";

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
  /** A chart fragment is never a shell command, even when both changes are needed. */
  it("can copy the chart separately while the Helm target is unreadable", async () => {
    useClusterStore.setState({ currentContext: "default" });
    cliKubeconfig.mockRejectedValueOnce(new Error("files unread"));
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
    await screen.findByText(/files unread/);
    const command = screen.getByRole("button", { name: "Copy" });
    expect(command).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Copy YAML" }));
    expect(writeText).toHaveBeenLastCalledWith(
      "apiVersion: networking.k8s.io/v1\nkind: Ingress"
    );
    fireEvent.click(screen.getByRole("button", { name: "Ask again" }));
    await waitFor(() => expect(command).toBeEnabled());
    fireEvent.click(command);
    expect(writeText.mock.calls[1][0]).toContain(
      "helm mapkubeapis web --namespace shop"
    );
    expect(writeText.mock.calls[1][0]).not.toContain("apiVersion:");
  });

  /** A YAML value that looks like a shell variable does not need any CLI target. */
  it("still lets the reader copy a plain YAML fix naming KUBECONFIG while the files are unknown", async () => {
    useClusterStore.setState({ currentContext: "default" });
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
    useClusterStore.setState({ currentContext: "default" });
    const copied = vi.fn(async (_text: string) => {});
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: copied },
    });
    const files = "/first\nsecond";
    cliKubeconfig.mockResolvedValueOnce({ files });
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
    expect(copied.mock.calls[0][0]).toContain("replace -f -");
    expect(copied.mock.calls[0][0]).not.toContain("storedVersions");
    expect(screen.getByText(/every object/i)).toHaveTextContent(
      /get.*replace/i
    );
    fireEvent.click(screen.getByRole("button", { name: "Copy status patch" }));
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
      useClusterStore.setState({ currentContext: "default" });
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
    useClusterStore.setState({ currentContext: "default" });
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
    useClusterStore.setState({ currentContext: "default" });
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
