/**
 * The two facts the interception lives or dies by.
 *
 * One test fails if an ordinary save ever grows a warning, and one fails if a
 * delivered save ever stops carrying one. They are a pair on purpose: each is
 * the other's cost. A warning nobody sees is worthless, and a warning everyone
 * sees is worse than worthless, because it teaches the reader to click through
 * the one that mattered.
 *
 * Everything is driven through the real store, the real capability lookup and
 * the real Argo resolver — only the cluster is a fixture. A test that mocked
 * `useDelivery` would pass with the interception wired to nothing.
 */

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import { act, renderHook, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { renderWithRouter, testQueryClient } from "@/test/render";
import { useCopyToClipboard } from "@/hooks/useCopyToClipboard";
import { useYamlEditorStore } from "@/stores/yamlEditorStore";
import { useClusterIdentityStore } from "@/stores/clusterIdentityStore";
import { marcoReview } from "@/test/marco";
import { WITHHELD_MARKER } from "@/lib/withheld";
import { credentialsRestored, readExpiredCredentials } from "@/lib/credentials";
import { entryOf } from "@/lib/named";
import { namesRebound } from "@/lib/kept-by-name";
import { recordWriteFailure, useWriteLog } from "@/stores/writeLogStore";
import { useWatchForKubeconfig } from "@/hooks/useWatchForKubeconfig";

type Notice = (event: {
  payload: { changed: string[]; revision: number };
}) => void;
const notices = new Set<Notice>();
const lagListeners = new Set<(missed: number, wait: number) => void>();
const reconnects = vi.fn();
vi.mock("@/lib/events", async (original) => ({
  ...(await original<typeof import("@/lib/events")>()),
  listenBridgeLag: async (handler: (missed: number, wait: number) => void) => {
    lagListeners.add(handler);
    return () => lagListeners.delete(handler);
  },
  listenEvent: async (channel: string, handler: Notice) => {
    if (channel === "kubeconfig-changed") notices.add(handler);
    return () => notices.delete(handler);
  },
}));
const detectInClusterExtensions = vi.fn();
const listCustomResources = vi.fn();
const applyManifest = vi.fn();
const dryRunManifest = vi.fn();
const checkAccess = vi.fn();
const toast = vi.fn();
const hostWrite = vi.hoisted(() => vi.fn(async (_text: string) => {}));
vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({
  writeText: hostWrite,
}));
const validateManifest = vi.fn();
const getYamlHistory = vi.fn();
const addYamlHistoryEntry = vi.fn(async (..._: unknown[]) => {});
/** The neighbourhood the dialog asks about, per test. */
let connections: () => {
  object: null;
  edges: unknown[];
  notLookedAt: unknown[];
} = () => ({
  object: null,
  edges: [],
  notLookedAt: [],
});

vi.mock("@/lib/commands", () => ({
  commands: {
    kubeconfigReconnects: (names: string[]) => reconnects(names),
    listContexts: async () => [{ name: "test" }],
    getCurrentContext: async () => "test",
    getClusterPreferences: async () => ({ lastContext: null }),
    detectInClusterExtensions: () => detectInClusterExtensions(),
    detectGatewayApi: async () => ({
      installed: false,
      bundleVersion: null,
      channel: null,
      mixedBundle: null,
      kinds: [],
    }),
    forgetDiscovery: async () => undefined,
    listCustomResources: (...args: unknown[]) => listCustomResources(...args),
    applyManifest: (...args: unknown[]) => applyManifest(...args),
    dryRunManifest: (...args: unknown[]) => dryRunManifest(...args),
    checkAccess: (...args: unknown[]) => checkAccess(...args),
    getResourceConnections: async () => connections(),
    getYamlHistory: () => getYamlHistory(),
    addYamlHistoryEntry: (...args: unknown[]) => addYamlHistoryEntry(...args),
    validateManifest: (...args: unknown[]) => validateManifest(...args),
  },
}));

vi.mock("@/components/ui/use-toast", () => ({
  toast: (...args: unknown[]) => toast(...args),
  useToast: () => ({ toast }),
}));

// CodeMirror wants a layout jsdom does not have, and none of this is about
// the text surface: the buffer is set through the store instead.
vi.mock("./YamlEditor", () => ({
  YamlEditor: ({ value }: { value: string }) => <pre>{value}</pre>,
}));
vi.mock("./YamlDiffViewer", () => ({
  YamlDiffViewer: () => <div data-testid="diff" />,
}));

const { YamlEditorDialog } = await import("./YamlEditorDialog");

const DEPLOYMENT = (labels: string[]) =>
  [
    "apiVersion: apps/v1",
    "kind: Deployment",
    "metadata:",
    "  name: api",
    "  namespace: shop",
    ...(labels.length > 0 ? ["  labels:", ...labels] : []),
    "spec:",
    "  replicas: 2",
    "",
  ].join("\n");

const LABELLED = DEPLOYMENT(["    argocd.argoproj.io/instance: shop"]);
const PLAIN = DEPLOYMENT([]);

/** An Argo Application, with or without this Deployment in its inventory. */
function application(listsTheDeployment: boolean) {
  return {
    name: "shop",
    namespace: "argocd",
    uid: "u",
    apiVersion: "argoproj.io/v1alpha1",
    kind: "Application",
    createdAt: null,
    labels: {},
    annotations: {},
    ownerReferences: [],
    spec: {
      project: "prod",
      source: { repoURL: "https://github.com/acme/infra", path: "envs/prod" },
      syncPolicy: { automated: { selfHeal: true } },
    },
    status: {
      sync: { status: "Synced", revision: "a3f21c9" },
      health: { status: "Healthy" },
      resources: listsTheDeployment
        ? [
            {
              group: "apps",
              kind: "Deployment",
              namespace: "shop",
              name: "api",
            },
          ]
        : [],
    },
  };
}

/** The confirmation's own button, once it has heard what it confirms. */
async function confirming(name: RegExp = /^Apply$/) {
  const button = screen.getAllByRole("button", { name }).at(-1) as HTMLElement;
  await waitFor(() => expect(button).toBeEnabled());
  return button;
}

function WatchedEditor() {
  useWatchForKubeconfig();
  return <YamlEditorDialog />;
}

async function openWith(yamlText: string, watch = false) {
  await renderWithRouter(watch ? <WatchedEditor /> : <YamlEditorDialog />, {
    at: "/c/test",
    route: "/c/$cluster",
  });
  await useYamlEditorStore.getState().openEditor({
    title: "Edit Deployment: api",
    resourceKey: { kind: "Deployment", name: "api", namespace: "shop" },
    fetchYaml: async () => yamlText,
  });
  // An edit, because "Apply" with nothing changed is not the case at issue.
  useYamlEditorStore
    .getState()
    .setEditedContent(yamlText.replace("replicas: 2", "replicas: 4"));
  return userEvent.setup();
}

beforeEach(() => {
  vi.clearAllMocks();
  toast.mockReturnValue({ id: "notice", update: vi.fn() });
  useWriteLog.setState({ records: [] });
  connections = () => ({ object: null, edges: [], notLookedAt: [] });
  useYamlEditorStore.getState().closeEditor();
  getYamlHistory.mockResolvedValue([]);
  applyManifest.mockResolvedValue({
    documents: [{ id: "deployment/shop api", outcome: { says: "applied" } }],
  });
  dryRunManifest.mockResolvedValue({
    documents: [
      {
        id: "deployment/shop api",
        outcome: { says: "configured" },
        live: "spec:\n  replicas: 2\n",
        would: "spec:\n  replicas: 4\n",
      },
    ],
  });
  detectInClusterExtensions.mockResolvedValue([
    { id: "argocd", installed: true, version: null },
  ]);
  listCustomResources.mockResolvedValue([application(true)]);
});

const { useClusterStore } = await import("@/stores/clusterStore");

// The detection scan is gated on a standing connection now — these tests
// exercise what detection hands out, so the gate is opened for them.
beforeEach(() => {
  useClusterStore.setState({ isConnected: true, currentContext: "test" });
});

describe("restoring from YAML history", () => {
  const previous = {
    label: "Before scaling",
    timestamp: 7,
    content: PLAIN.replace("replicas: 2", "replicas: 7"),
  };
  const history = () => screen.queryByRole("button", { name: /History/ });

  /** Dismissing a toast must not make an unread history look like a successful empty read. */
  it("keeps the history error in the editor until the next successful read", async () => {
    getYamlHistory.mockRejectedValueOnce(new Error("history unavailable"));
    await openWith(PLAIN);
    toast.mockClear();
    const editor = useYamlEditorStore.getState;
    expect
      .soft(screen.queryByText(/Could not read the edit history/))
      .not.toBeNull();
    expect.soft(editor().historyUnread).toBe(true);
    expect(history()).toBeNull();
    act(() => editor().closeEditor());
    await act(() =>
      editor().openEditor({
        title: "Edit Deployment: api",
        resourceKey: { kind: "Deployment", name: "api", namespace: "shop" },
        fetchYaml: async () => PLAIN,
      })
    );
    expect(editor().historyUnread).toBe(false);
    expect(screen.queryByText(/Could not read the edit history/)).toBeNull();
    expect(history()).toBeNull();
  });

  /** An early restore was reported as successful and then overwritten by the pending read. */
  it("offers history only after loading the manifest and keeps the selected revision", async () => {
    getYamlHistory.mockResolvedValueOnce([previous]);
    const user = userEvent.setup();
    const editor = useYamlEditorStore.getState;
    await renderWithRouter(<YamlEditorDialog />, {
      at: "/c/test",
      route: "/c/$cluster",
    });
    let finish!: (value: string) => void;
    const reply = new Promise<string>((resolve) => {
      finish = resolve;
    });
    const fetchYaml = vi.fn(() => reply);
    let loaded!: Promise<void>;
    await act(async () => {
      loaded = editor().openEditor({
        title: "Edit Deployment: api",
        resourceKey: { kind: "Deployment", name: "api", namespace: "shop" },
        fetchYaml,
      });
    });
    try {
      expect(fetchYaml).toHaveBeenCalledOnce();
      expect(screen.getByRole("button", { name: /Validate/ })).toBeDisabled();
      expect.soft(history()).toBeNull();
    } finally {
      await act(async () => {
        finish(PLAIN);
        await loaded;
      });
    }
    await user.click(await screen.findByRole("button", { name: /History/ }));
    await user.click(
      await screen.findByRole("menuitem", { name: /Before scaling/ })
    );
    expect(await screen.findByText(/replicas: 7/)).toBeVisible();
    expect(editor().originalContent).toBe(PLAIN);
    expect(editor().editedContent).toBe(previous.content);
    expect(toast).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Restored" })
    );
  });

  /** The menu may still be mounted when its connection is withdrawn. */
  it("ignores an old menu click and hides history when the draft loses its connection", async () => {
    getYamlHistory.mockResolvedValueOnce([previous]);
    const user = await openWith(PLAIN);
    const editor = useYamlEditorStore.getState;
    const draft = editor().editedContent;
    await user.click(await screen.findByRole("button", { name: /History/ }));
    const item = await screen.findByRole("menuitem", {
      name: /Before scaling/,
    });
    act(() => {
      namesRebound();
      item.click();
    });
    expect.soft(history()).toBeNull();
    expect.soft(editor().editedContent).toBe(draft);
    expect(toast).not.toHaveBeenCalledWith(
      expect.objectContaining({ title: "Restored" })
    );
  });
});

describe("applying an edited manifest", () => {
  /** The toolbar copies the current edit, and no older command may arrive over it. */
  it("keeps the edited YAML and waits for its write before saying it was copied", async () => {
    const user = await openWith(PLAIN);
    const { result } = renderHook(() => useCopyToClipboard());
    let answer!: (text: string) => void;
    const earlier = result.current(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        })
    );
    let written!: () => void;
    const write = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          written = resolve;
        })
    );
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: write },
    });
    await user.click(screen.getByRole("button", { name: "Copy to Clipboard" }));
    expect(write).toHaveBeenCalledWith(
      PLAIN.replace("replicas: 2", "replicas: 4")
    );
    expect(toast).not.toHaveBeenCalled();
    await act(async () => written());
    expect(toast).toHaveBeenCalledWith(
      expect.objectContaining({ description: "YAML copied to clipboard." })
    );
    await act(async () => {
      answer("older");
      await earlier;
    });
    expect(hostWrite).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledTimes(1);
  });

  /** A rejected write leaves the edited buffer ready for another try. */
  it("reports a refused write of the manifest", async () => {
    const user = await openWith(PLAIN);
    const write = vi
      .fn()
      .mockRejectedValueOnce(new Error("YAML write refused"));
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: write },
    });
    const button = screen.getByRole("button", { name: "Copy to Clipboard" });
    await user.click(button);
    expect(toast).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Could not copy",
        description: "YAML write refused",
      })
    );
    expect(button).toBeEnabled();
  });
  /**
   * The load-bearing one. Most objects on most clusters are delivered by
   * nothing, and the interception has to cost them exactly zero: the same
   * confirmation, the same word on the button, the same number of clicks.
   */
  it("does not tax a save nothing delivers", async () => {
    const user = await openWith(PLAIN);

    await user.click(screen.getByRole("button", { name: /^Apply$/ }));
    expect(await screen.findByText("Apply Changes?")).toBeInTheDocument();
    expect(screen.queryByText(/will undo this/i)).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Apply anyway/ })
    ).not.toBeInTheDocument();

    await user.click(await confirming());
    await waitFor(() => expect(applyManifest).toHaveBeenCalledTimes(1));
  });

  it("says who will undo it, and where the change belongs, before applying", async () => {
    const user = await openWith(LABELLED);

    // The quiet mark, beside the editor's own description — the same one the
    // page header carries, on a modal that covers that header.
    expect(await screen.findByText(/Argo CD · shop/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /^Apply$/ }));
    // The title states it and the lead repeats it in the sentence it heads.
    expect(await screen.findAllByText(/Argo CD will undo this/)).toHaveLength(
      2
    );
    expect(screen.getByText(/envs\/prod/)).toBeInTheDocument();

    // It tells; it does not block.
    await user.click(await confirming(/Apply anyway/));
    await waitFor(() => expect(applyManifest).toHaveBeenCalledTimes(1));
  });

  /** Discovery can be pending or refused before any delivery provider is known. */
  it("keeps the Apply check pending until the delivery scan answers and retries a refused scan", async () => {
    let finish!: (answer: unknown[]) => void;
    detectInClusterExtensions.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      })
    );
    const user = await openWith(LABELLED);
    await user.click(screen.getByRole("button", { name: /^Apply$/ }));
    expect(
      await screen.findByText(/Checking whether a delivery controller/)
    ).toBeVisible();
    await act(async () =>
      finish([{ id: "argocd", installed: null, version: null }])
    );
    expect(
      await screen.findByText(
        /A delivery controller may undo this change. The check failed/
      )
    ).toBeVisible();
    expect(
      screen
        .getByText(/The cluster would not say what is installed/)
        .closest("[data-read]")
    ).toHaveAttribute("data-read", "refused");
    expect(listCustomResources).not.toHaveBeenCalled();
    await user.click(
      screen.getByRole("button", { name: "Try the read again" })
    );
    expect(await screen.findAllByText(/Argo CD will undo this/)).toHaveLength(
      2
    );
    expect(detectInClusterExtensions).toHaveBeenCalledTimes(2);
    expect(applyManifest).not.toHaveBeenCalled();
  });

  /** A network fault is not a refusal or proof that no controller exists. */
  it("retries a lost delivery scan without applying and clears the warning on confirmed absence", async () => {
    detectInClusterExtensions
      .mockRejectedValueOnce(new Error("discovery offline"))
      .mockResolvedValue([]);
    const user = await openWith(LABELLED);
    await user.click(screen.getByRole("button", { name: /^Apply$/ }));
    expect(
      (await screen.findByText(/discovery offline/)).closest("[data-read]")
    ).toHaveAttribute("data-read", "failed");
    await user.click(
      screen.getByRole("button", { name: "Try the read again" })
    );
    await waitFor(() =>
      expect(screen.queryByText(/discovery offline/)).toBeNull()
    );
    expect(screen.queryByRole("button", { name: "Apply anyway" })).toBeNull();
    expect(detectInClusterExtensions).toHaveBeenCalledTimes(2);
    expect(applyManifest).not.toHaveBeenCalled();
  });

  /** Another vendor's unknown installation must not erase a positive answer or send a second inventory request. */
  it("keeps the confirmed revert when another delivery provider could not be detected", async () => {
    detectInClusterExtensions.mockResolvedValueOnce([
      { id: "argocd", installed: true, version: null },
      { id: "flux", installed: null, version: null },
    ]);
    const user = await openWith(LABELLED);
    await user.click(screen.getByRole("button", { name: /^Apply$/ }));
    expect(await screen.findAllByText(/Argo CD will undo this/)).toHaveLength(
      2
    );
    expect(
      await screen.findByText(/Could not check the other delivery controllers/)
    ).toBeVisible();
    await user.click(
      screen.getByRole("button", { name: "Try the read again" })
    );
    await waitFor(() =>
      expect(
        screen.queryByText(/Could not check the other delivery controllers/)
      ).toBeNull()
    );
    expect(screen.getAllByText(/Argo CD will undo this/)).toHaveLength(2);
    expect(listCustomResources).toHaveBeenCalledTimes(1);
    expect(applyManifest).not.toHaveBeenCalled();
  });

  /** The cluster can refuse the owner's inventory while still allowing the manifest to be written. */
  it("retries an unread delivery owner from the Apply dialog without submitting", async () => {
    listCustomResources.mockRejectedValueOnce(
      new Error("owner inventory unavailable")
    );
    const user = await openWith(LABELLED);
    await user.click(screen.getByRole("button", { name: /^Apply$/ }));
    expect(
      await screen.findByText(/owner inventory unavailable/)
    ).toBeVisible();
    await user.click(
      screen.getByRole("button", { name: "Try the read again" })
    );
    expect(await screen.findAllByText(/Argo CD will undo this/)).toHaveLength(
      2
    );
    expect(applyManifest).not.toHaveBeenCalled();
  });

  it("calls a stale label stale instead of promising a revert", async () => {
    listCustomResources.mockResolvedValue([application(false)]);
    const user = await openWith(LABELLED);

    await user.click(screen.getByRole("button", { name: /^Apply$/ }));
    expect(
      await screen.findByText(/Nothing is applying this object/)
    ).toBeInTheDocument();
    expect(screen.getByText(/does not list it/)).toBeInTheDocument();
    expect(screen.queryByText(/will undo this/)).not.toBeInTheDocument();
    // No consequence to override, so no "anyway".
    expect(
      screen.queryByRole("button", { name: /Apply anyway/ })
    ).not.toBeInTheDocument();
  });
});

describe("applying on critical infrastructure", () => {
  beforeEach(() => {
    useClusterIdentityStore.setState({ marks: {} });
    useClusterIdentityStore.getState().setCritical("test", true);
  });

  afterEach(() => {
    useClusterIdentityStore.setState({ marks: {} });
  });

  /**
   * Applying a manifest replaces the whole object — the most powerful write
   * here — so on the marked cluster it takes the same typed-name gate the
   * confirmations do. Without it the apply's own confirmation, which delivery
   * had already taught the reader to click through, was the way past.
   */
  /**
   * The whole reason the replica comparison exists. It was moved behind
   * `useDeferredValue` here and nothing asserted it still reaches the
   * confirmation: hardwiring `replicasMoved` to `false` left the entire
   * frontend suite green, and with it an Apply that silently loses to the
   * autoscaler seconds later.
   */
  it("warns that an autoscaler will put the replica count back", async () => {
    connections = () => ({
      object: null,
      notLookedAt: [],
      edges: [
        {
          relation: { verb: "governs" },
          from: {
            kind: "HorizontalPodAutoscaler",
            name: "api",
            namespace: "shop",
            facts: {
              kind: "autoscaler",
              uid: "hpa-uid",
              minReplicas: 2,
              maxReplicas: 10,
              conditions: [],
            },
          },
          to: { kind: "Deployment", name: "api", namespace: "shop" },
        },
      ],
    });
    const user = await openWith(PLAIN);
    await user.click(screen.getByRole("button", { name: /^Apply$/ }));
    expect(
      await screen.findAllByText(/will put this number back/)
    ).not.toHaveLength(0);
  });

  it("holds Apply until the cluster's name is typed", async () => {
    const user = await openWith(PLAIN);

    await user.click(screen.getByRole("button", { name: /^Apply$/ }));
    expect(await screen.findByText("Apply Changes?")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("test");

    const confirm = screen
      .getAllByRole("button", { name: /^Apply$/ })
      .at(-1) as HTMLElement;
    expect(confirm).toBeDisabled();

    await user.type(screen.getByPlaceholderText("test"), "test");
    await waitFor(() => expect(confirm).toBeEnabled());

    await user.click(confirm);
    await waitFor(() => expect(applyManifest).toHaveBeenCalledTimes(1));
  });
});

describe("what an apply says when it ends", () => {
  // A refusal one test teaches the app is kept for the connection: the next
  // test gets a connection of its own.
  afterEach(() => {
    checkAccess.mockReset();
    useClusterStore.setState((s) => ({
      connectionAttemptId: s.connectionAttemptId + 1,
    }));
  });

  const told = (title: string, variant: "default" | "destructive") =>
    expect(toast).toHaveBeenCalledWith(
      expect.objectContaining({ title, variant })
    );

  async function applyAnswering(answer: () => Promise<unknown>) {
    applyManifest.mockImplementation(answer);
    const user = await openWith(PLAIN);
    await user.click(screen.getByRole("button", { name: /^Apply$/ }));
    await user.click(await confirming());
    await waitFor(() => expect(applyManifest).toHaveBeenCalledTimes(1));
    return screen.findByTestId("yaml-result");
  }

  /**
   * The read deadline is on every request, writes included, and the layer
   * that fires it only drops our side: a chain of admission webhooks can
   * outlast the wait and the server store it all the same. The backend
   * answered every such patch "failed", and the result block drew it red.
   * Fails if an apply nobody answered is called failed, or drawn as one.
   */
  it("does not call an apply nobody answered a failed one", async () => {
    const result = await applyAnswering(async () => ({
      documents: [
        {
          id: "deployment/shop api",
          outcome: {
            says: "unanswered",
            said: "the cluster did not answer within 60 s",
          },
        },
      ],
    }));

    expect(result).toHaveAttribute("data-verdict", "unanswered");
    expect(result).toHaveTextContent("The cluster did not answer");
    expect(result).toHaveTextContent(
      "deployment/shop api got no answer (the cluster did not answer within 60 s). It may have been applied"
    );
    told("The cluster did not answer", "default");
    expect(toast).toHaveBeenCalledTimes(1);
  });

  /**
   * The apply stops at the first document that does not go in, and used to
   * answer with that one alone: nothing said the two before it were stored.
   * Fails if a stored document is not named as stored, or an unsent one is
   * left out.
   */
  it("says which documents went in before the one that was refused", async () => {
    const result = await applyAnswering(async () => ({
      documents: [
        { id: "configmap/shop a", outcome: { says: "applied" } },
        {
          id: "configmap/shop b",
          outcome: {
            says: "refused",
            code: "KUBE_API_ERROR",
            said: "exceeded quota",
          },
        },
        { id: "configmap/shop c", outcome: { says: "notSent" } },
      ],
    }));

    expect(result).toHaveAttribute("data-verdict", "failed");
    expect(result).toHaveTextContent("configmap/shop a applied");
    expect(result).toHaveTextContent(
      "configmap/shop b refused: exceeded quota"
    );
    expect(result).toHaveTextContent("configmap/shop c not sent");
    expect(useWriteLog.getState().records).toMatchObject([
      {
        title: expect.stringContaining("configmap/shop b"),
        outcome: "failed",
        said: "exceeded quota",
      },
    ]);
    told("Apply failed", "destructive");
    expect(toast.mock.calls[0][0].description).toContain(
      "configmap/shop a applied"
    );
  });

  /**
   * A token that ran out between two documents comes back as the answer of
   * the document it ran out on, with the ones stored before it listed. Fails
   * if they are not listed, or the sign-in screen is not told the session
   * is over: the command did not fail, so nothing else would tell it.
   */
  it("lists what went in before the session ended, and says the session ended", async () => {
    credentialsRestored();
    const result = await applyAnswering(async () => ({
      documents: [
        { id: "configmap/shop a", outcome: { says: "applied" } },
        {
          id: "configmap/shop b",
          outcome: {
            says: "refused",
            code: "CREDENTIALS_EXPIRED",
            said: "token expired",
          },
        },
        { id: "configmap/shop c", outcome: { says: "notSent" } },
      ],
    }));

    expect(result).toHaveTextContent("configmap/shop a applied");
    expect(result).toHaveTextContent("configmap/shop b refused: token expired");
    expect(readExpiredCredentials()?.reason).toBe("token expired");
    credentialsRestored();
  });

  /**
   * A 403 on the patch never reached the code that remembers refusals: the
   * backend folded it into a "failed" result, and the refusal was only ever
   * looked for on a rejected command. Fails if Apply stays offered once the
   * authorizer confirms the refusal.
   */
  it("remembers a patch the cluster refused this user", async () => {
    checkAccess.mockImplementation(async (questions: unknown[]) =>
      questions.map(() => ({
        allowed: applyManifest.mock.calls.length === 0,
        reason: null,
      }))
    );
    await applyAnswering(async () => ({
      documents: [
        {
          id: "deployment/shop api",
          outcome: {
            says: "refused",
            code: "PERMISSION_DENIED",
            said: "deployments.apps is forbidden",
          },
        },
      ],
    }));

    await waitFor(() =>
      expect(screen.getByRole("button", { name: /^Apply$/ })).toHaveAttribute(
        "aria-disabled",
        "true"
      )
    );
  });

  /** A command that fails whole sent nothing, or lost its session: that one is a failure. */
  it("calls a command that failed whole a failed apply", async () => {
    const result = await applyAnswering(async () => {
      throw new Error("Not connected to test");
    });

    expect(result).toHaveAttribute("data-verdict", "failed");
    expect(result).toHaveTextContent("Not connected to test");
    told("Apply failed", "destructive");
  });

  /** And the ordinary case keeps its word: every document in, said as a success. */
  it("calls an apply every document went into a success", async () => {
    const result = await applyAnswering(async () => ({
      documents: [{ id: "deployment/shop api", outcome: { says: "applied" } }],
    }));

    expect(result).toHaveAttribute("data-verdict", "ok");
    expect(useWriteLog.getState().records).toHaveLength(0);
    expect(result).toHaveTextContent("deployment/shop api applied");
    expect(toast).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Apply succeeded" })
    );
  });
});

describe("an answer that comes back after its editor is gone", () => {
  const APPLIED = {
    documents: [{ id: "deployment/shop api", outcome: { says: "applied" } }],
  };
  const EDITED = PLAIN.replace("replicas: 2", "replicas: 4");
  const settings = {
    title: "Edit ConfigMap: settings",
    resourceKey: { kind: "ConfigMap", name: "settings", namespace: "shop" },
    fetchYaml: async () => "kind: ConfigMap\n",
  };

  /** Sends `command` from the editor on the Deployment and holds its answer. */
  async function pending(
    command: typeof applyManifest,
    confirm: boolean,
    watch = false
  ) {
    let answer: (value: unknown) => void = () => {};
    let fail!: (error: Error) => void;
    command.mockReturnValueOnce(
      new Promise((resolve, reject) => {
        answer = resolve;
        fail = reject;
      })
    );
    const user = await openWith(PLAIN, watch);
    await user.click(
      screen.getByRole("button", { name: confirm ? /^Apply$/ : /Validate/ })
    );
    if (confirm) await user.click(await confirming());
    await waitFor(() => expect(command).toHaveBeenCalledTimes(1));
    return {
      user,
      answer: (value: unknown) => act(async () => answer(value)),
      fail: (error: Error) => act(async () => fail(error)),
    };
  }

  /** A missed notice rechecks all live clients. Only a confirmed replacement can retire an in-flight write. */
  it.each(["during", "after", "unrelated"] as const)(
    "keeps the write and its history when a recheck leaves the client unchanged, reply %s",
    async (when) => {
      useClusterStore.setState({ checkingEntries: [], kubeconfigRevision: 0 });
      const { answer } = await pending(applyManifest, true, true);
      const update = vi.fn();
      toast.mockReturnValueOnce({ id: "original", update });
      const editor = useYamlEditorStore.getState;
      const connection = editor().openedConnection;
      let finish!: () => void;
      const revision = when === "unrelated" ? 1 : 2;
      reconnects.mockReturnValueOnce(
        new Promise((resolve) => {
          finish = () => resolve({ stale: ["dev"], revision });
        })
      );
      try {
        act(() => {
          for (const handler of notices)
            handler({ payload: { changed: ["dev"], revision } });
        });
        await waitFor(() => expect(reconnects).toHaveBeenCalledOnce());
        expect.soft(editor().openedConnection).toBe(connection);
        expect.soft(editor().isApplying).toBe(true);
        if (when === "during") await answer(APPLIED);
      } finally {
        await act(async () => finish());
      }
      if (when !== "during") await answer(APPLIED);
      await waitFor(() => expect(editor().isApplying).toBe(false));
      expect.soft(editor().openedConnection).toBe(connection);
      expect.soft(editor().appliedContent).toBe(EDITED);
      expect.soft(screen.queryByText("Unsaved Changes")).toBeNull();
      expect
        .soft(screen.getByRole("button", { name: /Validate/ }))
        .toBeEnabled();
      expect
        .soft(addYamlHistoryEntry)
        .toHaveBeenCalledExactlyOnceWith(
          "test:Deployment:shop:api",
          expect.objectContaining({ content: EDITED })
        );
      if (when === "during") {
        expect(toast).toHaveBeenCalledWith(
          expect.objectContaining({
            title: "Cluster unconfirmed · Apply succeeded",
          })
        );
        expect(update).toHaveBeenCalledExactlyOnceWith({
          id: "original",
          title: "Apply succeeded",
        });
      } else {
        expect(toast).toHaveBeenCalledWith(
          expect.objectContaining({ title: "Apply succeeded" })
        );
      }
      expect(screen.getByTestId("yaml-result")).toHaveAttribute(
        "data-verdict",
        "ok"
      );
    }
  );

  /** A broken file can take hours to repair. Only a new write and the history update must wait. */
  it.each(["applied", "rejected", "unanswered"] as const)(
    "shows the %s Apply result during a check that has not answered",
    async (outcome) => {
      const { answer, fail } = await pending(applyManifest, true);
      act(() => {
        useClusterStore.setState({ checkingEntries: ["test"] });
        namesRebound({ names: ["test"], checking: true });
      });
      try {
        if (outcome === "rejected") await fail(new Error("command refused"));
        else
          await answer(
            outcome === "applied"
              ? APPLIED
              : {
                  documents: [
                    {
                      id: "deployment/shop api",
                      outcome: { says: "unanswered", said: "timeout" },
                    },
                  ],
                }
          );
        const editor = useYamlEditorStore.getState();
        expect.soft(editor.isApplying).toBe(false);
        expect
          .soft(editor.applyResult?.verdict)
          .toBe(
            outcome === "applied"
              ? "ok"
              : outcome === "rejected"
                ? "failed"
                : "unanswered"
          );
        expect
          .soft(editor.appliedContent === EDITED)
          .toBe(outcome === "applied");
        expect(addYamlHistoryEntry).not.toHaveBeenCalled();
        expect(screen.getByRole("button", { name: /^Apply$/ })).toHaveAttribute(
          "aria-disabled",
          "true"
        );
        expect(screen.getByTestId("yaml-result")).toHaveTextContent(
          outcome === "rejected"
            ? "command refused"
            : outcome === "applied"
              ? "api"
              : "timeout"
        );
      } finally {
        await act(async () =>
          useClusterStore.setState({ checkingEntries: [] })
        );
      }
      expect(addYamlHistoryEntry).toHaveBeenCalledTimes(
        outcome === "applied" ? 1 : 0
      );
    }
  );

  /** A closed toast can never be corrected by a later kubeconfig answer. */
  it.each(["applied", "rejected", "unanswered"] as const)(
    "qualifies the %s notice before confirmation and corrects it for the original client",
    async (result) => {
      const { answer, fail } = await pending(applyManifest, true);
      const update = vi.fn();
      toast.mockReturnValueOnce({ id: "pending", update });
      act(() => useClusterStore.setState({ checkingEntries: ["test"] }));
      try {
        if (result === "applied") await answer(APPLIED);
        else if (result === "rejected")
          await fail(new Error("command refused"));
        else
          await fail(
            Object.assign(new Error("deadline"), { code: "NO_ANSWER" })
          );
        expect(toast).toHaveBeenCalledOnce();
        expect
          .soft(toast.mock.calls[0][0].title)
          .toMatch(/^Cluster unconfirmed · /);
        expect(update).not.toHaveBeenCalled();
      } finally {
        await act(async () =>
          useClusterStore.setState({ checkingEntries: [] })
        );
      }
      expect(toast).toHaveBeenCalledOnce();
      expect(update).toHaveBeenCalledExactlyOnceWith({
        id: "pending",
        title: toast.mock.calls[0][0].title.replace(
          /^Cluster unconfirmed · /,
          ""
        ),
      });
    }
  );

  /** A provisional failure cannot push another cluster's oldest record out of the bounded log. */
  it.each(["refused", "rejected", "unanswered"] as const)(
    "keeps all 50 other writes through the %s reply from a client that gets replaced",
    async (result) => {
      useClusterStore.setState({ currentContext: "dev" });
      for (let n = 0; n < 50; n++)
        recordWriteFailure("Apply", new Error("dev-" + n));
      const prior = useWriteLog.getState().records;
      expect(prior.at(-1)?.said).toBe("dev-0");
      useClusterStore.setState({ currentContext: "test" });
      const { answer, fail } = await pending(applyManifest, true);
      act(() => useClusterStore.setState({ checkingEntries: ["test"] }));
      try {
        if (result === "rejected") await fail(new Error("command refused"));
        else
          await answer({
            documents: [
              {
                id: "deployment/shop api",
                outcome: {
                  says: result,
                  code: "PERMISSION_DENIED",
                  said: "not verified",
                },
              },
            ],
          });
        expect.soft(useWriteLog.getState().records.at(-1)?.said).toBe("dev-0");
        expect.soft(useWriteLog.getState().records[0].context).toBe("dev");
      } finally {
        await act(async () => {
          namesRebound({ names: ["test"], checking: false });
          useClusterStore.setState({ checkingEntries: [] });
        });
      }
      expect(useWriteLog.getState().records).toEqual(prior);
    }
  );

  /** A later write stays newer than the pending record. Clearing the log discards both. */
  it.each([false, true])(
    "orders an earlier failure when its owner is confirmed, cleared %s",
    async (clear) => {
      const { fail } = await pending(applyManifest, true);
      act(() => useClusterStore.setState({ checkingEntries: ["test"] }));
      try {
        await fail(new Error("old"));
        expect.soft(useWriteLog.getState().records).toHaveLength(0);
        if (clear) act(() => useWriteLog.getState().clear("test"));
        act(() => {
          useClusterStore.setState({ currentContext: "dev" });
          recordWriteFailure("Edit", new Error("new"));
        });
      } finally {
        await act(async () =>
          useClusterStore.setState({ checkingEntries: [] })
        );
      }
      expect(
        useWriteLog.getState().records.map((r) => [r.context, r.said])
      ).toEqual(
        clear
          ? [["dev", "new"]]
          : [
              ["dev", "new"],
              ["test", "old"],
            ]
      );
    }
  );

  /** An expired second document is a response, so the IPC rejection handler never sees it. */
  it.each(["current", "replaced", "reconnected", "away"] as const)(
    "signals expiry during a file check only for its client, now %s",
    async (owner) => {
      credentialsRestored();
      const { answer } = await pending(applyManifest, true);
      act(() => {
        useClusterStore.setState({ checkingEntries: ["test"] });
        if (owner === "replaced")
          namesRebound({ names: ["test"], checking: false });
        if (owner === "reconnected")
          useClusterStore.setState((s) => ({
            connectionAttemptId: s.connectionAttemptId + 1,
          }));
        if (owner === "away")
          useClusterStore.setState({ currentContext: "dev" });
      });
      try {
        await answer({
          documents: [
            { id: "configmap/shop already", outcome: { says: "applied" } },
            {
              id: "deployment/shop api",
              outcome: {
                says: "refused",
                code: "CREDENTIALS_EXPIRED",
                said: "expired during Apply",
              },
            },
          ],
        });
        expect
          .soft(readExpiredCredentials()?.reason)
          .toBe(owner === "current" ? "expired during Apply" : undefined);
        expect.soft(useWriteLog.getState().records).toHaveLength(0);
        act(() => namesRebound({ names: ["dev"], checking: false }));
        expect
          .soft(readExpiredCredentials()?.reason)
          .toBe(owner === "current" ? "expired during Apply" : undefined);
        act(() => namesRebound({ names: ["test"], checking: false }));
        expect(readExpiredCredentials()).toBeNull();
      } finally {
        await act(async () =>
          useClusterStore.setState({ checkingEntries: [] })
        );
        credentialsRestored();
      }
    }
  );

  /** A write that returned during a recheck cannot be filed under the replacement's name. */
  it("keeps an answer received during a recheck out of a replacement's history", async () => {
    const { answer } = await pending(applyManifest, true);
    const update = vi.fn();
    toast.mockReturnValueOnce({ id: "original", update });
    act(() => {
      useClusterStore.setState({ checkingEntries: ["test"] });
      namesRebound({ names: ["test"], checking: true });
    });
    try {
      await answer(APPLIED);
      expect(addYamlHistoryEntry).not.toHaveBeenCalled();
    } finally {
      await act(async () => {
        namesRebound({ names: ["test"], checking: false });
        useClusterStore.setState({ checkingEntries: [] });
      });
    }
    expect(addYamlHistoryEntry).not.toHaveBeenCalled();
    expect(update).toHaveBeenCalledWith({
      id: "original",
      title: expect.stringContaining("Previous cluster"),
    });
    expect(useYamlEditorStore.getState().openedConnection).toBeNull();
  });

  /** Losing the origin of a pending write also erases its unanswered document from Activity. */
  it("keeps an unanswered write in the original client's log through an unrelated change", async () => {
    const { answer } = await pending(applyManifest, true);
    act(() => {
      namesRebound({ names: ["test", "dev"], checking: true });
      namesRebound({ names: ["dev"], checking: false });
    });
    await answer({
      documents: [
        {
          id: "deployment/shop api",
          outcome: {
            says: "unanswered",
            code: "NO_ANSWER",
            said: "admission timed out",
          },
        },
      ],
    });
    expect(await screen.findByTestId("yaml-result")).toHaveAttribute(
      "data-verdict",
      "unanswered"
    );
    act(() => namesRebound({ names: ["dev"], checking: false }));
    expect(useWriteLog.getState().records).toMatchObject([
      { context: "test", outcome: "unanswered", said: "admission timed out" },
    ]);
    act(() => namesRebound({ names: ["test"], checking: false }));
    expect(useWriteLog.getState().records).toHaveLength(0);
  });

  /** A delayed validation describes only the submitted buffer, even if the opening is unchanged. */
  it.each(["success", "refusal", "error"])(
    "ignores an earlier validation %s and enables a check of the new text",
    async (outcome) => {
      const { user, answer, fail } = await pending(validateManifest, false);
      const draft = EDITED + "invalid: [\n";
      act(() => useYamlEditorStore.getState().setEditedContent(draft));
      const validate = screen.getByRole("button", { name: /Validate/ });
      expect(validate).toBeDisabled();
      if (outcome === "error") await fail(new Error("old error"));
      else
        await answer({
          success: outcome === "success",
          stdout: "old answer",
          stderr: "",
          exit_code: 0,
        });
      await waitFor(() => expect(validate).toBeEnabled());
      expect.soft(screen.queryByTestId("yaml-result")).toBeNull();
      expect.soft(toast).not.toHaveBeenCalled();
      validateManifest.mockResolvedValueOnce({
        success: false,
        stdout: "",
        stderr: "new error",
        exit_code: 1,
      });
      await user.click(validate);
      expect(validateManifest).toHaveBeenLastCalledWith(draft, "shop");
      expect(await screen.findByText("new error")).toBeVisible();
    }
  );

  /** Validation and Apply share one result area, but a saved buffer stays saved. */
  it("clears the previous result on each new action without forgetting the saved text", async () => {
    const { user, answer } = await pending(applyManifest, true);
    await answer(APPLIED);
    expect(await screen.findByTestId("yaml-result")).toHaveAttribute(
      "data-verdict",
      "ok"
    );
    let validate!: () => void;
    validateManifest.mockReturnValueOnce(
      new Promise((resolve) => {
        validate = () =>
          resolve({
            success: false,
            stderr: "current refusal",
            stdout: "",
            exit_code: 1,
          });
      })
    );
    await user.click(screen.getByRole("button", { name: /Validate/ }));
    expect.soft(screen.queryByTestId("yaml-result")).toBeNull();
    await act(async () => validate());
    expect
      .soft(screen.getByTestId("yaml-result"))
      .toHaveTextContent("current refusal");
    expect(screen.queryByText("Unsaved Changes")).toBeNull();
    let apply!: () => void;
    applyManifest.mockReturnValueOnce(
      new Promise((resolve) => {
        apply = () => resolve(APPLIED);
      })
    );
    await user.click(screen.getByRole("button", { name: /^Apply$/ }));
    await user.click(await confirming());
    try {
      expect(screen.queryByTestId("yaml-result")).toBeNull();
    } finally {
      await act(async () => apply());
    }
    expect(await screen.findByTestId("yaml-result")).toHaveAttribute(
      "data-verdict",
      "ok"
    );
    expect(screen.queryByText("Unsaved Changes")).toBeNull();
  });

  /** A tab switch can retire a request without closing its editor. */
  it("drops the previous client's validation while releasing its busy state", async () => {
    const { answer } = await pending(validateManifest, false);
    act(() =>
      useClusterStore.setState((state) => ({
        connectionAttemptId: state.connectionAttemptId + 1,
      }))
    );
    await answer({
      success: true,
      stdout: "old answer",
      stderr: "",
      exit_code: 0,
    });
    expect(screen.queryByTestId("yaml-result")).toBeNull();
    expect(toast).not.toHaveBeenCalled();
    expect(useYamlEditorStore.getState().isValidating).toBe(false);
  });

  /** Apply confirms only the text it sent. A later keystroke still needs a discard decision. */
  it.each([false, true])(
    "asks about an unsaved draft only when edited during Apply = %s",
    async (changed) => {
      const { user, answer } = await pending(applyManifest, true);
      if (changed)
        act(() =>
          useYamlEditorStore.getState().setEditedContent(EDITED + "# later\n")
        );
      await answer(APPLIED);
      expect(!!screen.queryByText("Unsaved Changes")).toBe(changed);
      await user.click(screen.getAllByRole("button", { name: "Close" })[0]);
      expect(useYamlEditorStore.getState().open).toBe(changed);
      if (changed) {
        expect(
          screen.getByRole("alertdialog", { name: /discard.*changes/i })
        ).toBeVisible();
        expect(useYamlEditorStore.getState().editedContent).toBe(
          EDITED + "# later\n"
        );
      }
    }
  );

  /** The write log must outlive the editor without blaming stored or unsent documents. */
  it.each(["refused", "unanswered"] as const)(
    "keeps a late %s document on the original cluster",
    async (says) => {
      const { answer } = await pending(applyManifest, true);
      expect(useWriteLog.getState().records).toHaveLength(0);
      act(() => {
        useYamlEditorStore.getState().closeEditor();
        useClusterStore.setState((s) => ({
          currentContext: "prod",
          connectionAttemptId: s.connectionAttemptId + 1,
        }));
      });
      checkAccess.mockClear().mockResolvedValue([]);
      await answer({
        documents: [
          { id: "configmap/shop a", outcome: { says: "applied" } },
          {
            id: "deployment/shop api",
            outcome: {
              says,
              code: "PERMISSION_DENIED",
              said: "admission response",
            },
          },
          { id: "configmap/shop c", outcome: { says: "notSent" } },
        ],
      });
      expect(useWriteLog.getState().records).toMatchObject([
        {
          context: "test",
          outcome: says,
          title: expect.stringContaining("deployment/shop api"),
          said: "admission response",
        },
      ]);
      expect(toast).toHaveBeenCalledOnce();
      expect(toast.mock.calls[0][0].title).toContain("test");
      expect(checkAccess).not.toHaveBeenCalled();
    }
  );

  /** A new kubeconfig may have rebound the same name between the request and its answer. */
  it.each(["applied", "refused"] as const)(
    "keeps a late %s reply out of a replacement cluster",
    async (says) => {
      const { answer } = await pending(applyManifest, true);
      act(() => namesRebound());
      checkAccess.mockClear().mockResolvedValue([]);
      await answer({
        documents: [
          {
            id: "deployment/shop api",
            outcome: { says, code: "PERMISSION_DENIED", said: "policy" },
          },
        ],
      });
      expect(addYamlHistoryEntry).not.toHaveBeenCalled();
      expect(useWriteLog.getState().records).toHaveLength(0);
      expect(checkAccess).not.toHaveBeenCalled();
      expect(toast.mock.calls.at(-1)?.[0].title).toContain("Previous cluster");
    }
  );

  /**
   * Close is live while an apply is out, and the history key was read from
   * the store when the answer came: with no editor open it was empty and the
   * applied revision was never recorded. Fails if it is not filed under the
   * object it was applied to.
   */
  it("files the applied manifest under its own object when the editor has closed", async () => {
    const { answer } = await pending(applyManifest, true);
    act(() => useYamlEditorStore.getState().closeEditor());
    await answer(APPLIED);

    expect(addYamlHistoryEntry).toHaveBeenCalledWith(
      "test:Deployment:shop:api",
      expect.objectContaining({ content: EDITED, label: "Applied" })
    );
    expect(toast).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Apply succeeded" })
    );
  });

  /**
   * With another object's editor opened meanwhile, the answer landed there:
   * "Success" under a manifest nobody applied, the first object's manifest
   * in the second one's history, and the second editor's own apply released
   * while still out. Fails if any of the three reaches the editor on screen.
   */
  it("leaves an editor opened on another object since untouched", async () => {
    const { user, answer } = await pending(applyManifest, true);
    act(() => useYamlEditorStore.getState().closeEditor());
    await act(() => useYamlEditorStore.getState().openEditor(settings));
    act(() =>
      useYamlEditorStore.getState().setEditedContent("kind: ConfigMap\n#\n")
    );
    applyManifest.mockReturnValueOnce(new Promise(() => {}));
    await user.click(screen.getByRole("button", { name: /^Apply$/ }));
    await user.click(await confirming());
    await waitFor(() => expect(applyManifest).toHaveBeenCalledTimes(2));

    await answer(APPLIED);

    const store = useYamlEditorStore.getState();
    expect(screen.queryByTestId("yaml-result")).toBeNull();
    expect(store.isApplying).toBe(true);
    expect(
      entryOf(store.history, "test:ConfigMap:shop:settings") ?? []
    ).toEqual([]);
    expect(entryOf(store.history, "test:Deployment:shop:api")).toEqual([
      expect.objectContaining({ content: EDITED }),
    ]);
  });

  /** The same for Validate: "valid" about one manifest must not appear under another. */
  it("does not answer a validation in an editor opened on another object since", async () => {
    const { answer } = await pending(validateManifest, false);
    act(() => useYamlEditorStore.getState().closeEditor());
    await act(() => useYamlEditorStore.getState().openEditor(settings));
    act(() => useYamlEditorStore.getState().setIsValidating(true));

    await answer({ success: true, stdout: "ok", stderr: "", exit_code: 0 });

    expect(screen.queryByTestId("yaml-result")).toBeNull();
    expect(useYamlEditorStore.getState().isValidating).toBe(true);
    expect(toast).not.toHaveBeenCalled();
  });
});

describe("what the cluster says it would do", () => {
  /**
   * The editor's diff is the buffer against the file it was given. The
   * server's is the object it would store against the one it holds, with
   * defaults and admission in it, and it is the one that answers "what will
   * this actually do".
   */
  it("shows the server's answer once it has one, per document", async () => {
    const user = await openWith(PLAIN);
    await user.click(screen.getByRole("button", { name: /^Apply$/ }));

    expect(await screen.findByTestId("dry-run")).toBeInTheDocument();
    expect(screen.getByText("deployment/shop api")).toBeInTheDocument();
    expect(screen.getByText(/would change/)).toBeInTheDocument();
    expect(
      screen.getAllByRole("button", { name: /^Apply$/ }).at(-1)
    ).toBeEnabled();
  });

  /** A refusal is the server's answer already; a real apply would be refused the same way. */
  it("does not offer to apply what the server has refused", async () => {
    dryRunManifest.mockResolvedValue({
      documents: [
        {
          id: "deployment/shop api",
          outcome: {
            says: "refused",
            said: 'admission webhook "policy" denied the request: replicas above 3 need an approval label',
          },
          live: "spec:\n  replicas: 2\n",
          would: null,
        },
      ],
    });
    const user = await openWith(PLAIN);
    await user.click(screen.getByRole("button", { name: /^Apply$/ }));

    expect(await screen.findByText(/is refused/)).toBeInTheDocument();
    expect(screen.getByText(/need an approval label/)).toBeInTheDocument();
    expect(
      screen.getAllByRole("button", { name: /^Apply$/ }).at(-1)
    ).toBeDisabled();
  });

  /**
   * A dry run the cluster did not answer is not a reason to lose the
   * confirmation: the editor's own diff stands in, and says that it is
   * standing in.
   */
  it("falls back to the editor's diff, and says so, when the dry run fails", async () => {
    dryRunManifest.mockRejectedValue(
      new Error("dryRun is not supported by this webhook")
    );
    const user = await openWith(PLAIN);
    await user.click(screen.getByRole("button", { name: /^Apply$/ }));

    expect(
      await screen.findByText(/did not answer the dry run/)
    ).toBeInTheDocument();
    expect(screen.getByTestId("diff")).toBeInTheDocument();
    expect(
      screen.getAllByRole("button", { name: /^Apply$/ }).at(-1)
    ).toBeEnabled();
  });
});

describe("a confirmation opened again over the same buffer", () => {
  /**
   * The answer was kept under the buffer's text for as long as the editor
   * stayed open, so Apply, Cancel, an image rolled by CI, Apply again drew
   * the first answer under "what it holds now" and the forced apply put the
   * old image back unseen. Fails if the second opening does not ask again,
   * or draws anything of the first answer.
   */
  it("asks the server again and shows nothing of the earlier answer", async () => {
    const user = await openWith(PLAIN);
    await user.click(screen.getByRole("button", { name: /^Apply$/ }));
    expect(await screen.findByText(/would change/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /^Cancel$/ }));
    expect(dryRunManifest).toHaveBeenCalledTimes(1);

    let answer: (run: unknown) => void = () => {};
    dryRunManifest.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      })
    );
    await user.click(screen.getByRole("button", { name: /^Apply$/ }));

    expect(await screen.findByText(/Asking the cluster/)).toBeInTheDocument();
    expect(screen.queryByTestId("dry-run")).toBeNull();
    expect(dryRunManifest).toHaveBeenCalledTimes(2);

    await act(async () =>
      answer({
        documents: [
          {
            id: "deployment/shop api",
            outcome: { says: "created" },
            live: null,
            would: "spec:\n  replicas: 4\n",
          },
        ],
      })
    );
    expect(await screen.findByText(/would be created/)).toBeInTheDocument();
    expect(screen.queryByText(/would change/)).toBeNull();
  });
});

describe("a replica count that moved on the cluster under the editor", () => {
  const at = (replicas: number) =>
    PLAIN.replace("replicas: 2", `replicas: ${replicas}`);
  const LABELLED_BY_HAND = PLAIN.replace(
    "  namespace: shop",
    "  namespace: shop\n  labels:\n    tier: web"
  );
  const answered = (live: number) => ({
    documents: [
      {
        id: "deployment/shop api",
        outcome: { says: "configured" },
        live: at(live),
        would: at(2),
      },
    ],
  });

  /** Opens on the Deployment at 2 replicas; the edit, if any, leaves the count alone. */
  async function openAt2(edited?: string) {
    await renderWithRouter(<YamlEditorDialog />, {
      at: "/c/test",
      route: "/c/$cluster",
    });
    await useYamlEditorStore.getState().openEditor({
      title: "Edit Deployment: api",
      resourceKey: { kind: "Deployment", name: "api", namespace: "shop" },
      fetchYaml: async () => PLAIN,
    });
    if (edited) useYamlEditorStore.getState().setEditedContent(edited);
    return userEvent.setup();
  }

  beforeEach(() => {
    connections = () => ({
      object: null,
      notLookedAt: [],
      edges: [
        {
          relation: { verb: "governs" },
          from: {
            kind: "HorizontalPodAutoscaler",
            name: "api",
            namespace: "shop",
            facts: {
              kind: "autoscaler",
              uid: "hpa-uid",
              minReplicas: 2,
              maxReplicas: 10,
              conditions: [],
            },
          },
          to: { kind: "Deployment", name: "api", namespace: "shop" },
        },
      ],
    });
  });

  /**
   * The editor read the Deployment at 2; the autoscaler went to 12; the
   * reader changed a label. Both buffers say 2, so nothing named the
   * autoscaler and the forced apply cut ten pods with a plain "Apply". Fails
   * if the confirmation does not say the count moved and who owns it.
   */
  it("says the count moved and names the autoscaler that owns it", async () => {
    dryRunManifest.mockResolvedValue(answered(12));
    const user = await openAt2(LABELLED_BY_HAND);
    await user.click(screen.getByRole("button", { name: /^Apply$/ }));

    expect(await screen.findByTestId("replicas-moved")).toHaveTextContent(
      "has moved to 12 since this manifest was read. Applying sets it to 2."
    );
    expect(
      await screen.findAllByText(/will put this number back/)
    ).not.toHaveLength(0);
    expect(
      screen.getByRole("button", { name: /Apply anyway/ })
    ).toBeInTheDocument();
  });

  /** The cost of the one above: a save that leaves the count where the cluster has it names no autoscaler. */
  it("stays quiet when the cluster holds the count being applied", async () => {
    dryRunManifest.mockResolvedValue(answered(2));
    const user = await openAt2(LABELLED_BY_HAND);
    await user.click(screen.getByRole("button", { name: /^Apply$/ }));

    expect(await screen.findByTestId("dry-run")).toBeInTheDocument();
    expect(screen.queryByTestId("replicas-moved")).toBeNull();
    expect(screen.queryByText(/will put this number back/)).toBeNull();
    expect(screen.queryByRole("button", { name: /Apply anyway/ })).toBeNull();
  });

  /**
   * With the current object unread, or the dry run unanswered, nobody knows
   * whether the count moved. Fails if that is drawn as a save the autoscaler
   * has no part in.
   */
  it.each([
    [
      "the current object could not be read",
      () =>
        dryRunManifest.mockResolvedValue({
          documents: [
            {
              id: "deployment/shop api",
              outcome: { says: "liveUnread", said: "deployments is forbidden" },
              live: null,
              would: at(2),
            },
          ],
        }),
    ],
    [
      "the dry run was not answered",
      () => dryRunManifest.mockRejectedValue(new Error("connection reset")),
    ],
  ])(
    "names the autoscaler and what went unchecked when %s",
    async (_, given) => {
      given();
      const user = await openAt2(LABELLED_BY_HAND);
      await user.click(screen.getByRole("button", { name: /^Apply$/ }));

      expect(
        await screen.findByText(
          /Whether this apply changes the replica count could not be checked/
        )
      ).toBeInTheDocument();
      expect(screen.getAllByText(/will put this number back/)).not.toHaveLength(
        0
      );
      expect(screen.queryByTestId("replicas-moved")).toBeNull();
    }
  );

  /**
   * Apply is offered on an untouched buffer, and that buffer is as old as
   * the read: with no dry run the confirmation drew nothing and the apply
   * reset the count all the same. Fails if the server is not asked.
   */
  it("asks the server what an untouched buffer would do", async () => {
    dryRunManifest.mockResolvedValue(answered(12));
    const user = await openAt2();
    await user.click(screen.getByRole("button", { name: /^Apply$/ }));

    expect(await screen.findByTestId("replicas-moved")).toBeInTheDocument();
    expect(dryRunManifest).toHaveBeenCalledWith(PLAIN, "shop");
  });

  /** With nothing edited there is no editor's diff to fall back on, and the sentence must not promise one. */
  it("does not promise the editor's diff where the buffer was not edited", async () => {
    dryRunManifest.mockRejectedValue(new Error("connection reset"));
    const user = await openAt2();
    await user.click(screen.getByRole("button", { name: /^Apply$/ }));

    expect(await screen.findByTestId("dry-run-standing")).toHaveTextContent(
      "(connection reset), so what applying would change is unknown."
    );
    expect(screen.queryByTestId("diff")).toBeNull();
  });
});

describe("a confirmation that has not yet heard from the cluster", () => {
  const at = (replicas: number) =>
    PLAIN.replace("replicas: 2", `replicas: ${replicas}`);
  /** A promise the test settles, and the call that settles it. */
  function held<T>() {
    let settle: (value: T) => void = () => {};
    const promise = new Promise<T>((resolve) => (settle = resolve));
    return { promise, settle: (value: T) => act(async () => settle(value)) };
  }

  /**
   * A fast click on Confirm beat the preview, and with it every warning the
   * preview is what brings: the apply went out under a plain "Apply" that
   * had said nothing yet. Fails if Confirm can be pressed before the dry
   * run answers, or stays held once it has.
   */
  it("holds Confirm until the dry run has answered", async () => {
    const dryRun = held<unknown>();
    dryRunManifest.mockReturnValue(dryRun.promise);
    const user = await openWith(PLAIN);
    await user.click(screen.getByRole("button", { name: /^Apply$/ }));

    expect(await screen.findByTestId("dry-run-standing")).toHaveTextContent(
      "Asking the cluster what would change"
    );
    const confirm = screen
      .getAllByRole("button", { name: /^Apply/ })
      .at(-1) as HTMLElement;
    expect(confirm).toBeDisabled();
    await user.click(confirm);
    expect(applyManifest).not.toHaveBeenCalled();

    await dryRun.settle({
      documents: [
        {
          id: "deployment/shop api",
          outcome: { says: "configured" },
          live: at(2),
          would: at(4),
        },
      ],
    });
    await user.click(await confirming());
    await waitFor(() => expect(applyManifest).toHaveBeenCalledTimes(1));
  });

  /**
   * The dry run is what shows a count that moved under the editor, and only
   * then is the autoscaler asked about. Fails if Confirm is offered between
   * the two, as a plain "Apply", while the autoscaler's note is on its way.
   */
  it("holds Confirm until the autoscaler the dry run pointed at has been read", async () => {
    const read = held<ReturnType<typeof connections>>();
    connections = () => read.promise as never;
    dryRunManifest.mockResolvedValue({
      documents: [
        {
          id: "deployment/shop api",
          outcome: { says: "configured" },
          live: at(12),
          would: at(2),
        },
      ],
    });
    await renderWithRouter(<YamlEditorDialog />, {
      at: "/c/test",
      route: "/c/$cluster",
    });
    await useYamlEditorStore.getState().openEditor({
      title: "Edit Deployment: api",
      resourceKey: { kind: "Deployment", name: "api", namespace: "shop" },
      fetchYaml: async () => PLAIN,
    });
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: /^Apply$/ }));

    expect(await screen.findByTestId("replicas-moved")).toBeInTheDocument();
    const confirm = screen
      .getAllByRole("button", { name: /^Apply/ })
      .at(-1) as HTMLElement;
    expect(confirm).toBeDisabled();

    await read.settle({ object: null, edges: [], notLookedAt: [] });
    await waitFor(() => expect(confirm).toBeEnabled());
  });
});

describe("a dry run nobody answered", () => {
  /** A proxy's 502 is not the server saying no; blocking on it would block an apply the server never saw. */
  it("says the question went unanswered and leaves the apply enabled", async () => {
    dryRunManifest.mockResolvedValue({
      documents: [
        {
          id: "deployment/shop api",
          outcome: { says: "unanswered", said: "502 Bad Gateway" },
          live: null,
          would: null,
        },
      ],
    });
    const user = await openWith(PLAIN);
    await user.click(screen.getByRole("button", { name: /^Apply$/ }));

    expect(
      await screen.findByText(/got no answer from the cluster/)
    ).toBeInTheDocument();
    expect(screen.getByText(/502 Bad Gateway/)).toBeInTheDocument();
    expect(
      screen.getAllByRole("button", { name: /^Apply$/ }).at(-1)
    ).toBeEnabled();
  });
});

describe("what the dry run is asked, and what it draws", () => {
  /**
   * `dryRunManifest` was a `vi.fn()` nothing ever inspected. I pointed the
   * queryFn at the *unedited* buffer and a namespace that does not exist
   * and the whole suite stayed green — a preview of a different question
   * than the one Apply will ask, which is the one thing a preview must not
   * be.
   */
  it("asks about the edited buffer, in the object's own namespace", async () => {
    const user = await openWith(PLAIN);
    await user.click(screen.getByRole("button", { name: /^Apply$/ }));

    await waitFor(() => expect(dryRunManifest).toHaveBeenCalled());
    const [manifest, namespace] = dryRunManifest.mock.calls.at(-1) as [
      string,
      string | null,
    ];
    expect(manifest).toContain("replicas: 4");
    expect(manifest).not.toBe(PLAIN);
    expect(namespace).toBe("shop");
  });

  /**
   * `live` is null for an object that is not there AND for one the read
   * failed on, and the diff took the second for the first: against "" the
   * whole document draws green, "this would all be created", about an
   * object that may exist and be about to be overwritten.
   */
  it("draws no diff when the current object could not be read", async () => {
    dryRunManifest.mockResolvedValue({
      documents: [
        {
          id: "deployment/shop api",
          outcome: {
            says: "liveUnread",
            said: "deployments is forbidden (code: 403)",
          },
          live: null,
          would: "spec:\n  replicas: 4\n",
        },
      ],
    });
    const user = await openWith(PLAIN);
    await user.click(screen.getByRole("button", { name: /^Apply$/ }));

    expect(
      await screen.findByText(/deployments is forbidden/)
    ).toBeInTheDocument();
    expect(screen.queryByTestId("diff")).toBeNull();
  });

  /**
   * The sentence for an unanswered document promises "this is the editor's
   * own diff", and `would` is null there — so the block drew nothing and
   * the promise was empty on the one screen that exists to show a change
   * before it is made.
   */
  it("shows the editor's own diff when the server said nothing", async () => {
    dryRunManifest.mockResolvedValue({
      documents: [
        {
          id: "deployment/shop api",
          outcome: { says: "unanswered", said: "502 Bad Gateway" },
          live: "spec:\n  replicas: 2\n",
          would: null,
        },
      ],
    });
    const user = await openWith(PLAIN);
    await user.click(screen.getByRole("button", { name: /^Apply$/ }));

    expect(await screen.findByText(/502 Bad Gateway/)).toBeInTheDocument();
    expect(screen.getByTestId("diff")).toBeInTheDocument();
  });

  /** And the case it must still draw: an object that really is not there. */
  it("still draws the diff for an object that would be created", async () => {
    dryRunManifest.mockResolvedValue({
      documents: [
        {
          id: "deployment/shop api",
          outcome: { says: "created" },
          live: null,
          would: "spec:\n  replicas: 4\n",
        },
      ],
    });
    const user = await openWith(PLAIN);
    await user.click(screen.getByRole("button", { name: /^Apply$/ }));

    await waitFor(() => expect(screen.getByTestId("diff")).toBeInTheDocument());
  });
});

describe("a manifest that holds a withheld private key", () => {
  const CONFIG = (withKey: boolean) =>
    [
      "apiVersion: v1",
      "kind: ConfigMap",
      "metadata:",
      "  name: nginx",
      "  namespace: shop",
      "data:",
      "  nginx.conf: worker_processes 2;",
      ...(withKey ? [`  server.key: '${WITHHELD_MARKER}'`] : []),
      "",
    ].join("\n");

  /**
   * A ConfigMap's private key reaches the editor as a placeholder, and Apply
   * stored that placeholder as the key: no edit needed, nothing about it in
   * the confirmation. Fails if Apply is offered, or the cluster is asked
   * anything, while the placeholder is still in the buffer.
   */
  it("names the withheld key and offers no apply until it is out of the buffer", async () => {
    await renderWithRouter(<YamlEditorDialog />, {
      at: "/c/test",
      route: "/c/$cluster",
    });
    await useYamlEditorStore.getState().openEditor({
      title: "Edit ConfigMap: nginx",
      resourceKey: { kind: "ConfigMap", name: "nginx", namespace: "shop" },
      fetchYaml: async () => CONFIG(true),
    });
    const user = userEvent.setup();

    expect(await screen.findByRole("status")).toHaveTextContent(
      /^Withheld: server\.key\..*would write the placeholder as the value/
    );
    const apply = () => screen.getByRole("button", { name: /^Apply$/ });
    expect(apply()).toHaveAttribute("aria-disabled", "true");
    await user.click(apply());
    expect(screen.queryByText("Apply Changes?")).toBeNull();
    expect(dryRunManifest).not.toHaveBeenCalled();
    expect(applyManifest).not.toHaveBeenCalled();

    act(() => useYamlEditorStore.getState().setEditedContent(CONFIG(false)));
    expect(screen.queryByRole("status")).toBeNull();
    await user.click(apply());
    expect(await screen.findByText("Apply Changes?")).toBeInTheDocument();
  });
});

describe("a manifest whose kubectl record holds a withheld private key", () => {
  const RECORD = JSON.stringify({
    kind: "ConfigMap",
    data: {
      "nginx.conf": "worker_processes 2;",
      "server.key": WITHHELD_MARKER,
    },
  });
  const APPLIED = [
    "apiVersion: v1",
    "kind: ConfigMap",
    "metadata:",
    "  name: nginx",
    "  namespace: shop",
    "  annotations:",
    `    kubectl.kubernetes.io/last-applied-configuration: '${RECORD}'`,
    "data:",
    "  nginx.conf: worker_processes 2;",
    "",
  ].join("\n");

  /**
   * The record kubectl keeps reaches the editor with its key blanked, and
   * nothing the reader can edit under `data` takes the placeholder out of
   * it. Fails if that alone withholds Apply, or if the editor stops saying
   * the annotation is not sent.
   */
  it("says the record is not sent and still offers apply", async () => {
    dryRunManifest.mockResolvedValue({ documents: [] });
    await renderWithRouter(<YamlEditorDialog />, {
      at: "/c/test",
      route: "/c/$cluster",
    });
    await useYamlEditorStore.getState().openEditor({
      title: "Edit ConfigMap: nginx",
      resourceKey: { kind: "ConfigMap", name: "nginx", namespace: "shop" },
      fetchYaml: async () => APPLIED,
    });
    const user = userEvent.setup();

    expect(await screen.findByRole("note")).toHaveTextContent(
      /^Withheld inside kubectl\.kubernetes\.io\/last-applied-configuration: server\.key\..*leaves it out of what Apply sends\.$/
    );
    expect(screen.queryByRole("status")).toBeNull();
    const apply = screen.getByRole("button", { name: /^Apply$/ });
    expect(apply).not.toHaveAttribute("aria-disabled");
    await user.click(apply);
    expect(await screen.findByText("Apply Changes?")).toBeInTheDocument();
  });
});

describe("applying where the cluster says this user may not", () => {
  /**
   * Marco opened Edit YAML on checkout-config and the editor offered a live
   * Apply that his Role refuses. Fails if Apply opens its confirmation or
   * reaches the cluster while can-i patch configmaps says no.
   */
  it("greys Apply with the can-i question and applies nothing", async () => {
    checkAccess.mockImplementation(marcoReview);
    useClusterStore.setState((s) => ({
      connectionAttemptId: s.connectionAttemptId + 1,
    }));
    await renderWithRouter(<YamlEditorDialog />, {
      at: "/c/test",
      route: "/c/$cluster",
    });
    await useYamlEditorStore.getState().openEditor({
      title: "Edit ConfigMap: checkout-config",
      resourceKey: {
        kind: "ConfigMap",
        name: "checkout-config",
        namespace: "team-checkout",
      },
      fetchYaml: async () => "data:\n  LOG_LEVEL: info\n",
    });
    useYamlEditorStore
      .getState()
      .setEditedContent("data:\n  LOG_LEVEL: debug\n");
    const user = userEvent.setup();

    const apply = () => screen.getByRole("button", { name: /^Apply$/ });
    await waitFor(() =>
      expect(apply()).toHaveAttribute("aria-disabled", "true")
    );
    await user.hover(apply());
    expect(
      (
        await screen.findAllByText(
          /can-i patch configmaps\/checkout-config -n team-checkout/
        )
      ).length
    ).toBeGreaterThan(0);
    await user.click(apply());
    expect(screen.queryByText("Apply Changes?")).toBeNull();
    expect(applyManifest).not.toHaveBeenCalled();
  });
});

describe("a manifest read from a cluster the window has left", () => {
  beforeEach(() => {
    checkAccess.mockReset();
    useClusterStore.setState((s) => ({
      connectionAttemptId: s.connectionAttemptId + 1,
      checkingEntries: [],
      kubeconfigRevision: 0,
    }));
  });

  /** After a shell remount the first confirmation is again number one, possibly on a different client. */
  it.each([true, false])(
    "never joins a dry run still pending after remount, new connection = %s",
    async (replace) => {
      const client = testQueryClient();
      const user = userEvent.setup();
      const ask = async () => {
        const page = await renderWithRouter(<YamlEditorDialog />, {
          at: "/c/test",
          route: "/c/$cluster",
          client,
        });
        if (!useYamlEditorStore.getState().open)
          await act(async () =>
            useYamlEditorStore.getState().openEditor({
              title: "Edit Deployment: api",
              resourceKey: {
                kind: "Deployment",
                name: "api",
                namespace: "shop",
              },
              fetchYaml: async () => PLAIN,
            })
          );
        await user.click(screen.getByRole("button", { name: /^Apply$/ }));
        await screen.findByText("Apply Changes?");
        return page;
      };
      let finish!: () => void;
      dryRunManifest.mockReturnValueOnce(
        new Promise((resolve) => {
          finish = () =>
            resolve({
              documents: [
                {
                  id: "deployment/shop api",
                  outcome: { says: "refused", said: "old rejection" },
                },
              ],
            });
        })
      );
      try {
        const previous = await ask();
        expect(dryRunManifest).toHaveBeenCalledOnce();
        previous.unmount();
        if (replace) {
          useYamlEditorStore.getState().closeEditor();
          useClusterStore.setState((s) => ({
            connectionAttemptId: s.connectionAttemptId + 1,
          }));
        }
        await ask();
        expect(dryRunManifest).toHaveBeenCalledTimes(2);
      } finally {
        await act(async () => finish());
      }
      expect(await confirming()).toBeEnabled();
      expect(screen.queryByText(/old rejection/)).toBeNull();
    }
  );

  /** Lag can come from unrelated watches. Hold the action until checked without throwing away the work. */
  it("holds an already open approval during lag and keeps it if the revision is unchanged", async () => {
    let finish!: () => void;
    reconnects.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = () => resolve({ stale: [], revision: 0 });
      })
    );
    const user = await openWith(PLAIN, true);
    const draft = useYamlEditorStore.getState().editedContent;
    await user.click(screen.getByRole("button", { name: /^Apply$/ }));
    await screen.findByText("Apply Changes?");
    const confirm = await confirming();
    try {
      act(() => {
        for (const handler of lagListeners) handler(1, 0);
        confirm.click();
      });
      expect(applyManifest).not.toHaveBeenCalled();
      expect(confirm).toBeDisabled();
      await waitFor(() => expect(reconnects).toHaveBeenCalledOnce());
    } finally {
      await act(async () => finish());
    }
    await waitFor(() => expect(confirm).toBeEnabled());
    expect(confirm).toBeInTheDocument();
    expect(useYamlEditorStore.getState().editedContent).toBe(draft);
    expect(dryRunManifest).toHaveBeenCalledTimes(1);
  });

  /** An old reply must not enable an earlier editor after the reader moves to another client. */
  it("keeps a draft and blocks validation through a late lag response and a client change", async () => {
    let finish!: () => void;
    reconnects
      .mockReturnValueOnce(
        new Promise((resolve) => {
          finish = () => resolve({ stale: ["test"], revision: 1 });
        })
      )
      .mockResolvedValueOnce({ stale: [], revision: 1 });
    await openWith(PLAIN, true);
    const draft = useYamlEditorStore.getState().editedContent;
    const validate = screen.getByRole("button", { name: /Validate/ });
    act(() => {
      for (const handler of lagListeners) handler(1, 0);
      validate.click();
    });
    await waitFor(() => expect(reconnects).toHaveBeenCalledOnce());
    await act(async () => {
      useClusterStore.setState((s) => ({
        connectionAttemptId: s.connectionAttemptId + 1,
      }));
      finish();
    });
    await waitFor(() => expect(reconnects).toHaveBeenCalledTimes(2));
    expect(validate).toBeDisabled();
    expect(validateManifest).not.toHaveBeenCalled();
    expect(useYamlEditorStore.getState().editedContent).toBe(draft);
    expect(applyManifest).not.toHaveBeenCalled();
  });

  /** A symlink can return to A while the backend is checking A → B. The old confirmation still expires. */
  it("keeps a draft while rechecking its connection and asks for fresh approval on the same client", async () => {
    let finish!: () => void;
    reconnects.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = () => resolve({ stale: [], revision: 1 });
      })
    );
    const user = await openWith(PLAIN, true);
    const draft = useYamlEditorStore.getState().editedContent;
    await user.click(screen.getByRole("button", { name: /^Apply$/ }));
    await screen.findByText("Apply Changes?");
    const oldConfirm = await confirming();
    try {
      act(() => {
        for (const handler of notices)
          handler({ payload: { changed: ["test"], revision: 1 } });
        oldConfirm.click();
      });
      expect.soft(applyManifest).not.toHaveBeenCalled();
      expect.soft(screen.queryByText("Apply Changes?")).toBeNull();
      expect(useYamlEditorStore.getState().editedContent).toBe(draft);
      expect(screen.getByRole("button", { name: /Validate/ })).toBeDisabled();
      expect(screen.getByRole("button", { name: /^Apply$/ })).toHaveAttribute(
        "aria-disabled",
        "true"
      );
    } finally {
      await act(async () => finish());
    }
    expect(useYamlEditorStore.getState().editedContent).toBe(draft);
    expect(screen.queryByText("Apply Changes?")).toBeNull();
    expect(screen.getByRole("button", { name: /Validate/ })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: /^Apply$/ }));
    await screen.findByText("Apply Changes?");
    await waitFor(() => expect(dryRunManifest).toHaveBeenCalledTimes(2));
    expect(applyManifest).not.toHaveBeenCalled();
  });

  /** The old confirmation can never be used to send the draft to the new client. */
  it("keeps a changed buffer for copying but retires the confirmation when a name is rebound", async () => {
    const user = await openWith(PLAIN);
    const draft = useYamlEditorStore.getState().editedContent;
    await user.click(screen.getByRole("button", { name: /^Apply$/ }));
    await screen.findByText("Apply Changes?");
    await confirming();
    act(() => namesRebound());
    expect(screen.queryByText("Apply Changes?")).toBeNull();
    expect(useYamlEditorStore.getState().editedContent).toBe(draft);
    expect(screen.getByText(/replicas: 4/)).toBeVisible();
    expect(screen.getByText(/connection changed/i)).toBeVisible();
    const copy = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockRejectedValueOnce(new Error("YAML write refused"))
      .mockResolvedValueOnce();
    try {
      const button = screen.getByRole("button", { name: "Copy to Clipboard" });
      await user.click(button);
      expect(toast).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "Could not copy",
          description: "YAML write refused",
        })
      );
      expect(button).toBeEnabled();
      expect(useYamlEditorStore.getState().editedContent).toBe(draft);
      await user.click(button);
      expect(copy.mock.calls).toEqual([[draft], [draft]]);
      expect(toast).toHaveBeenCalledWith(
        expect.objectContaining({ description: "YAML copied to clipboard." })
      );
      expect(useYamlEditorStore.getState().editedContent).toBe(draft);
    } finally {
      copy.mockRestore();
    }
    expect(screen.getByRole("button", { name: /Validate/ })).toBeDisabled();
    const apply = screen.getByRole("button", { name: /^Apply$/ });
    expect(apply).toHaveAttribute("aria-disabled", "true");
    await user.click(apply);
    expect(screen.queryByText("Apply Changes?")).toBeNull();
    expect(applyManifest).not.toHaveBeenCalled();
    expect(validateManifest).not.toHaveBeenCalled();
    expect(dryRunManifest).toHaveBeenCalledTimes(1);
  });

  /** Escape and both close buttons must ask before discarding a draft from another cluster. */
  it.each(["Escape", "Close", "X"])(
    "keeps edits on cancel and discards them only on confirmation via %s",
    async (action) => {
      const user = await openWith(PLAIN);
      const draft = useYamlEditorStore.getState().editedContent;
      act(() => useClusterStore.setState({ currentContext: "other" }));
      const close = async () => {
        if (action === "Escape") {
          await user.click(screen.getByText(/replicas: 4/));
          await user.keyboard("{Escape}");
        } else {
          const buttons = screen.getAllByRole("button", { name: "Close" });
          await user.click(
            buttons[action === "Close" ? 0 : buttons.length - 1]
          );
        }
      };
      await close();
      expect(useYamlEditorStore.getState().editedContent).toBe(draft);
      expect(
        screen.getByRole("alertdialog", { name: /discard.*changes/i })
      ).toBeVisible();
      await user.click(screen.getByRole("button", { name: "Cancel" }));
      expect(useYamlEditorStore.getState().editedContent).toBe(draft);
      await close();
      await user.click(screen.getByRole("button", { name: "Discard changes" }));
      expect(useYamlEditorStore.getState()).toMatchObject({
        open: false,
        editedContent: "",
      });
      expect(applyManifest).not.toHaveBeenCalled();
    }
  );

  /** The confirmation is a second dialog. Closing the editor must dismiss both. */
  it("drops the confirmation and its dry run as soon as the editor is released", async () => {
    checkAccess.mockReset();
    useClusterStore.setState((s) => ({
      connectionAttemptId: s.connectionAttemptId + 1,
    }));
    const user = await openWith(PLAIN);
    act(() => useYamlEditorStore.getState().resetToOriginal());
    await user.click(screen.getByRole("button", { name: /^Apply$/ }));
    await screen.findByText("Apply Changes?");
    await waitFor(() => expect(dryRunManifest).toHaveBeenCalledTimes(1));
    act(() => namesRebound());
    expect(screen.queryAllByRole("dialog")).toHaveLength(0);
    expect(dryRunManifest).toHaveBeenCalledTimes(1);
    expect(applyManifest).not.toHaveBeenCalled();
  });

  /** Importing the formatter can finish after a new edit or even another editor opening. */
  it.each(["edit", "reopen"])(
    "never replaces a later buffer when formatting finishes after %s",
    async (change) => {
      await openWith(PLAIN);
      const editor = useYamlEditorStore.getState;
      const updated = "kind: ConfigMap\nmetadata: { name: new }\n";
      let success: boolean | undefined;
      await act(async () => {
        const formatted = editor().formatYaml();
        if (change === "reopen") {
          editor().closeEditor();
          await editor().openEditor({
            title: "Settings",
            resourceKey: {
              kind: "ConfigMap",
              name: "settings",
              namespace: "shop",
            },
            fetchYaml: async () => updated,
          });
        } else editor().setEditedContent(updated);
        success = await formatted;
      });
      expect(editor().editedContent).toBe(updated);
      expect(success).toBe(false);
    }
  );

  /** Returning to a name cannot restore a session that was replaced. */
  it("asks the reader to reopen the manifest when both the name and connection have changed", async () => {
    checkAccess.mockReset();
    useClusterStore.setState((s) => ({
      connectionAttemptId: s.connectionAttemptId + 1,
    }));
    const user = await openWith(PLAIN);
    act(() =>
      useClusterStore.setState((s) => ({
        currentContext: "prod",
        connectionAttemptId: s.connectionAttemptId + 1,
      }))
    );
    const apply = screen.getByRole("button", { name: /^Apply$/ });
    await user.hover(apply);
    expect(
      (await screen.findAllByText(/reopen the manifest/i)).length
    ).toBeGreaterThan(0);
    expect(apply).toHaveAttribute("aria-disabled", "true");
  });

  /** A dropped file notice can leave an editor open under the same name on another connection. */
  it("keeps the edit but sends nothing when another connection takes the same context name", async () => {
    checkAccess.mockReset();
    useClusterStore.setState((s) => ({
      connectionAttemptId: s.connectionAttemptId + 1,
    }));
    const user = await openWith(PLAIN);
    const draft = useYamlEditorStore.getState().editedContent;
    await user.click(screen.getByRole("button", { name: /^Apply$/ }));
    expect(await screen.findByText("Apply Changes?")).toBeInTheDocument();
    act(() =>
      useClusterStore.setState((s) => ({
        connectionAttemptId: s.connectionAttemptId + 1,
      }))
    );
    expect(screen.queryByText("Apply Changes?")).toBeNull();
    expect(useYamlEditorStore.getState().editedContent).toBe(draft);
    const apply = screen.getByRole("button", { name: /^Apply$/ });
    expect(apply).toHaveAttribute("aria-disabled", "true");
    const validate = screen.getByRole("button", { name: /Validate/ });
    expect(validate).toBeDisabled();
    await user.hover(apply);
    expect(
      (await screen.findAllByText(/connection changed/i)).length
    ).toBeGreaterThan(0);
    await user.click(apply);
    expect(applyManifest).not.toHaveBeenCalled();
    expect(validateManifest).not.toHaveBeenCalled();
    expect(screen.queryByText("Apply Changes?")).toBeNull();
  });

  /**
   * The editor sits over the whole shell, so Ctrl+Tab moved the window to
   * prod under a staging manifest and Apply sent it to prod. Fails if Apply
   * or Validate stay live once the window is on another cluster.
   */
  it("applies nothing and says where the manifest came from", async () => {
    checkAccess.mockReset();
    useClusterStore.setState((s) => ({
      connectionAttemptId: s.connectionAttemptId + 1,
    }));
    const user = await openWith(PLAIN);
    await user.click(screen.getByRole("button", { name: /^Apply$/ }));
    expect(await screen.findByText("Apply Changes?")).toBeInTheDocument();

    act(() => useClusterStore.setState({ currentContext: "prod" }));

    expect(screen.queryByText("Apply Changes?")).toBeNull();
    const apply = screen.getByRole("button", { name: /^Apply$/ });
    expect(apply).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("button", { name: /Validate/ })).toBeDisabled();
    await user.hover(apply);
    expect(
      (await screen.findAllByText(/Read from test, and the window is on/))
        .length
    ).toBeGreaterThan(0);
    await user.click(apply);
    expect(screen.queryByText("Apply Changes?")).toBeNull();
    expect(applyManifest).not.toHaveBeenCalled();
  });
});
