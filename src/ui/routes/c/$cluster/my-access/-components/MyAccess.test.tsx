import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type { OwnRules } from "@/generated/types";
import { useClusterStore } from "@/stores/clusterStore";
import { usePrivacyStore } from "@/stores/privacyStore";
import { renderWithRouter } from "@/test/render";

const answers = vi.hoisted(() => ({
  asked: [] as string[],
  copied: vi.fn(async (_text: string) => {}),
  cli: vi.fn((context: string) =>
    Promise.resolve({ files: `/home/me/.kube/${context}.yaml` })
  ),
  review: (namespace: string): Promise<OwnRules> =>
    Promise.resolve({
      namespace,
      rules: [],
      incomplete: false,
      evaluationError: null,
    }),
}));
vi.mock("@/lib/host", async (original) => ({
  ...(await original<typeof import("@/lib/host")>()),
  copyText: answers.copied,
}));

vi.mock("@/lib/commands", () => ({
  commands: {
    cliKubeconfig: answers.cli,
    reviewOwnRules: (namespace: string) => {
      answers.asked.push(namespace);
      return answers.review(namespace);
    },
  },
}));

const { MyAccess } = await import("./MyAccess");

const rule = (resources: string[], verbs: string[]) => ({
  apiGroups: [""],
  resources,
  resourceNames: [],
  nonResourceUrls: [],
  verbs,
});

const scoped = (namespaceScope: string[]) =>
  useClusterStore.setState({
    currentContext: "test",
    isConnected: true,
    namespaceScope,
  });

beforeEach(() => {
  answers.asked = [];
  answers.cli.mockReset();
  answers.copied.mockReset();
  answers.review = (namespace) =>
    Promise.resolve({
      namespace,
      rules: [rule(["pods"], ["get", "list"])],
      incomplete: false,
      evaluationError: null,
    });
  scoped(["team-checkout"]);
});

describe("what the signed-in user may do", () => {
  /** The header can name a private path both in the failed read and after retry. */
  it("hides the file in the reason and the restored can-i command", async () => {
    const before = usePrivacyStore.getState();
    usePrivacyStore.setState({
      hidePaths: true,
      identity: { roots: [{ root: "/home/me", standIn: "~" }], user: "me" },
    });
    answers.cli.mockRejectedValueOnce(
      new Error("unreadable /home/me/.kube/test.yaml")
    );
    try {
      await renderWithRouter(<MyAccess />);
      expect(await screen.findByText(/unreadable/)).toHaveTextContent(
        "~/.kube/test.yaml"
      );
      expect(screen.getByText(/auth can-i/)).toHaveTextContent(
        "KUBECONFIG=FILES"
      );
      const copy = screen.getByRole("button", { name: "Copy command" });
      expect(copy).toBeDisabled();
      fireEvent.click(screen.getByRole("button", { name: "Ask again" }));
      expect(
        await screen.findByText(/~\/\.kube\/test\.yaml.*auth can-i/)
      ).toBeVisible();
      expect(document.body).not.toHaveTextContent("/home/me");
      expect(screen.getByText(/example.*full path/i)).toBeVisible();
      fireEvent.click(copy);
      await waitFor(() =>
        expect(answers.copied).toHaveBeenCalledWith(
          "KUBECONFIG=/home/me/.kube/test.yaml kubectl --context test auth can-i --list -n team-checkout"
        )
      );
      await waitFor(() => expect(copy).toBeEnabled());
      act(() => usePrivacyStore.setState({ hidePaths: false }));
      expect(screen.queryByText(/example.*full path/i)).toBeNull();
      expect(screen.getByText(/auth can-i/)).toHaveTextContent(
        "/home/me/.kube/test.yaml"
      );
    } finally {
      usePrivacyStore.setState(before);
    }
  });

  /** A long filename must wrap without changing its spaces or embedded newline. */
  it("offers a checked copy for the selected namespace even with a long multiline path", async () => {
    const files = `/dir  with spaces/\n${"a".repeat(200)}`;
    answers.cli.mockResolvedValue({ files });
    await renderWithRouter(<MyAccess />);
    const copy = screen.getByRole("button", { name: "Copy command" });
    await waitFor(() => expect(copy).toBeEnabled());
    const line = screen.getByText(/auth can-i/);
    expect(line.textContent).toContain(files);
    expect(line).toHaveClass(
      "max-w-full",
      "whitespace-pre-wrap",
      "wrap-anywhere"
    );
    answers.cli.mockResolvedValue({ files: "/different" });
    fireEvent.click(copy);
    await screen.findByText(/KUBECONFIG=\/different/);
    expect(answers.copied).not.toHaveBeenCalled();
    fireEvent.click(copy);
    await waitFor(() =>
      expect(answers.copied).toHaveBeenCalledWith(
        "KUBECONFIG=/different kubectl --context test auth can-i --list -n team-checkout"
      )
    );
  });

  /** Marco's question without kubectl: his own rules in his namespace. */
  it("draws the cluster's rules for the namespace on screen", async () => {
    await renderWithRouter(<MyAccess />);
    expect(await screen.findByText("pods")).toBeInTheDocument();
    expect(screen.getByText("In team-checkout")).toBeInTheDocument();
    expect(answers.asked).toEqual(["team-checkout"]);
  });

  /**
   * At 1024 wide Lena read "can-i -" on one line and "-list" on the next.
   * Fails if a fitting command doesn't stay together, the sentence loses it, or
   * it leaves out the cluster on screen, its files or the namespace this
   * page answers for, which runs it against another cluster or namespace.
   */
  it("keeps the whole can-i --list line for this cluster in the description", async () => {
    scoped(["team-checkout"]);
    await renderWithRouter(<MyAccess />);
    const line =
      "KUBECONFIG=/home/me/.kube/test.yaml kubectl --context test auth can-i --list -n team-checkout";
    const command = await screen.findByText(line);
    expect(command).toHaveClass(
      "inline-block",
      "max-w-full",
      "whitespace-pre-wrap"
    );
    expect(command.parentElement?.textContent).toBe(
      `The rules the cluster says apply to you, ClusterRoleBindings included, as ${line} prints them.`
    );
  });

  /**
   * Rights are per namespace: an answer for one picked at random would be
   * read as the answer for all. Fails if the page asks without a namespace.
   */
  it("asks for one namespace under All namespaces instead of answering for one", async () => {
    scoped([]);
    await renderWithRouter(<MyAccess />);
    expect(
      screen.getByText(/Rules are granted per namespace/)
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Choose a namespace" })
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Copy command" })).toBeDisabled();
    expect(screen.getByText(/Choose a namespace to copy/)).toBeVisible();
    expect(screen.queryByText(/auth can-i/)).toBeNull();
    expect(answers.asked).toEqual([]);
  });

  /** A webhook authorizer that cannot list rules: the list is a floor, and says so. */
  it("shows the incomplete flag and the evaluation error, and gives no total", async () => {
    answers.review = (namespace) =>
      Promise.resolve({
        namespace,
        rules: [rule(["pods"], ["get"])],
        incomplete: true,
        evaluationError: "webhook authorizer does not support rule listing",
      });
    await renderWithRouter(<MyAccess />);
    expect(
      await screen.findByText(/The cluster says this list is incomplete/)
    ).toBeVisible();
    expect(
      screen.getByText("webhook authorizer does not support rule listing")
    ).toBeVisible();
    expect(
      screen.getByText("In team-checkout").parentElement
    ).not.toHaveTextContent("1");
  });

  /** An error reported beside a complete list is still shown. */
  it("shows an evaluation error the cluster reported on a complete list", async () => {
    answers.review = (namespace) =>
      Promise.resolve({
        namespace,
        rules: [],
        incomplete: false,
        evaluationError: 'role.rbac.authorization.k8s.io "gone" not found',
      });
    await renderWithRouter(<MyAccess />);
    expect(
      await screen.findByText(/reported an error while working out this list/)
    ).toBeVisible();
    expect(screen.getByText(/"gone" not found/)).toBeVisible();
  });

  /** A review the cluster refused is not an empty list of rules. */
  it("says it could not ask, with the refusal, rather than listing nothing", async () => {
    answers.review = () =>
      Promise.reject({
        code: "PERMISSION_DENIED",
        message: "selfsubjectrulesreviews is forbidden",
      });
    await renderWithRouter(<MyAccess />);
    expect(
      await screen.findByText(
        "Could not ask the cluster what you may do in team-checkout."
      )
    ).toBeVisible();
    expect(screen.queryByText(/lists no rules/)).toBeNull();
  });

  it("answers for whichever of several picked namespaces is chosen", async () => {
    scoped(["team-checkout", "payments"]);
    await renderWithRouter(<MyAccess />);
    await screen.findByText("In team-checkout");
    fireEvent.click(screen.getByRole("button", { name: "payments" }));
    expect(await screen.findByText("In payments")).toBeInTheDocument();
    expect(answers.asked).toContain("payments");
  });
});
