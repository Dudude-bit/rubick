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
import {
  act,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { Toaster } from "@/components/ui/toaster";
import { YamlEditorAction } from "./YamlEditorAction";
import userEvent from "@testing-library/user-event";

import { renderWithRouter, testQueryClient } from "@/test/render";
import { useCopyToClipboard } from "@/hooks/useCopyToClipboard";
import { editorSession, useYamlEditorStore } from "@/stores/yamlEditorStore";
import { commandOrigin, fromCommand } from "@/lib/command-origin";
import { currentConnection } from "@/lib/refusals";
import { toastWriteResult } from "@/lib/toast-error";
import { followApply } from "./apply-receipt";
import { useClusterIdentityStore } from "@/stores/clusterIdentityStore";
import { usePrivacyStore } from "@/stores/privacyStore";
import { WritesTab } from "../-shell/activity/WritesTab";
import { marcoReview } from "@/test/marco";
import { WITHHELD_MARKER } from "@/lib/withheld";
import {
  credentialsRenewed,
  credentialsExpired,
  confirmExpiry,
  credentialsRestored,
  readExpiredCredentials,
} from "@/lib/credentials";
import { namesRebound } from "@/lib/kept-by-name";
import { useTellMeWhenStore } from "@/stores/tellMeWhenStore";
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
const toast = vi.hoisted(() => vi.fn());
const beginYamlEdit = vi.fn(async (context: string) => "client:" + context);
const verifyYamlEdit = vi.fn(
  async (_id: string, _context: string | null) => {}
);
const hostWrite = vi.hoisted(() => vi.fn(async (_text: string) => {}));
vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({
  writeText: hostWrite,
}));
const validateManifest = vi.fn();
const getYamlHistory = vi.fn();
const readYamlRevision = vi.fn();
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
    beginYamlEdit: (context: string) => beginYamlEdit(context),
    verifyYamlEdit: (id: string, context: string | null) =>
      verifyYamlEdit(id, context),
    getYamlHistory: (...args: unknown[]) => getYamlHistory(...args),
    readYamlRevision: (...args: unknown[]) => readYamlRevision(...args),
    validateManifest: (...args: unknown[]) => validateManifest(...args),
  },
}));

vi.mock("@/components/ui/use-toast", async (original) => {
  const actual = await original<typeof import("@/components/ui/use-toast")>();
  toast.mockImplementation(actual.toast);
  return {
    ...actual,
    toast,
    useToast: () => ({ ...actual.useToast(), toast }),
  };
});

// CodeMirror wants a layout jsdom does not have, and none of this is about
// the text surface: the buffer is set through the store instead.
vi.mock("./YamlEditor", () => ({
  YamlEditor: ({ value }: { value: string }) => <pre>{value}</pre>,
}));
vi.mock("./YamlDiffViewer", () => ({
  YamlDiffViewer: ({
    original,
    modified,
  }: {
    original: string;
    modified: string;
  }) => (
    <div data-testid="diff" data-original={original} data-modified={modified} />
  ),
}));

const { YamlEditorDialog } = await import("./YamlEditorDialog");

function noticeText(description: React.ReactNode) {
  const view = render(<>{description}</>);
  const text = view.container.textContent;
  view.unmount();
  return text;
}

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
  verifyYamlEdit.mockReset();
  useTellMeWhenStore.setState({ watches: [] });
  useWriteLog.setState({ records: [], pending: [], previous: [] });
  connections = () => ({ object: null, edges: [], notLookedAt: [] });
  useYamlEditorStore.getState().closeEditor();
  getYamlHistory
    .mockReset()
    .mockResolvedValue({ entries: [], temporary: false });
  readYamlRevision.mockReset();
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

/** A missing identity API must not take away the local editor or authorise a write. */
it.each(["PERMISSION_DENIED", "NOT_FOUND", "AUTH_ERROR"])(
  "opens a local draft when SelfSubjectReview cannot name the account, %s",
  async (code) => {
    beginYamlEdit.mockRejectedValueOnce(
      Object.assign(new Error("account check unavailable"), { code })
    );
    const user = await openWith(PLAIN);
    const note = await screen.findByText(/SelfSubjectReview/, {
      selector: "[role=status]",
    });
    expect(note).toHaveTextContent("Local draft");
    expect(note).toHaveTextContent("account check unavailable");
    expect(note).not.toHaveTextContent("kubectl proxy");
    expect(getYamlHistory).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: /History/ })).toBeNull();
    const apply = screen.getByRole("button", { name: "Apply" });
    expect(apply).toHaveAttribute("aria-disabled", "true");
    await user.click(apply);
    expect(dryRunManifest).not.toHaveBeenCalled();
    expect(applyManifest).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Copy to Clipboard" }));
    expect(await navigator.clipboard.readText()).toBe(
      PLAIN.replace("replicas: 2", "replicas: 4")
    );
  }
);

/** A lost session is not an invitation to read again against whichever client is now current. */
it.each(["NOT_CONNECTED", "CREDENTIALS_EXPIRED", "NO_ANSWER"])(
  "does not fall back to a local draft after a connection error, %s",
  async (code) => {
    beginYamlEdit.mockRejectedValueOnce(
      Object.assign(new Error("connection missing"), { code })
    );
    const fetchYaml = vi.fn(async () => PLAIN);
    await expect(
      useYamlEditorStore.getState().openEditor({
        title: "Edit Deployment: api",
        resourceKey: { kind: "Deployment", name: "api", namespace: "shop" },
        fetchYaml,
      })
    ).rejects.toThrow("connection missing");
    expect(fetchYaml).not.toHaveBeenCalled();
    expect(useYamlEditorStore.getState().open).toBe(false);
  }
);

/** A proxy can renew the upstream account without telling Rubick. The draft stays local. */
it("keeps a local copyable draft when kubectl proxy cannot bind an account", async () => {
  useClusterStore.setState({ connectedThrough: "kubectl_proxy" });
  try {
    const user = await openWith(PLAIN);
    expect(
      await screen.findByText(/kubectl proxy/, { selector: "[role=status]" })
    ).toBeVisible();
    expect(beginYamlEdit).not.toHaveBeenCalled();
    expect(getYamlHistory).not.toHaveBeenCalled();
    const apply = screen.getByRole("button", { name: "Apply" });
    expect(apply).toHaveAttribute("aria-disabled", "true");
    await user.click(apply);
    expect(dryRunManifest).not.toHaveBeenCalled();
    expect(applyManifest).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Copy to Clipboard" }));
    expect(await navigator.clipboard.readText()).toBe(
      PLAIN.replace("replicas: 2", "replicas: 4")
    );
  } finally {
    useClusterStore.setState({ connectedThrough: null });
  }
});

describe("restoring from YAML history", () => {
  const previous = {
    label: "Before scaling",
    timestamp: 7,
    content: PLAIN.replace("replicas: 2", "replicas: 7"),
  };
  const history = () => screen.queryByRole("button", { name: /History/ });

  /** A lost client can answer the list first. A later GET error must not speak a second time. */
  it.each(["active", "closed", "reopened"])(
    "handles a lost history binding before the manifest arrives, %s",
    async (state) => {
      let failList!: (error: Error) => void;
      let failGet!: (error: Error) => void;
      getYamlHistory.mockReturnValueOnce(
        new Promise((_, no) => {
          failList = no;
        })
      );
      const fetchYaml = vi.fn(
        () =>
          new Promise<string>((_, no) => {
            failGet = no;
          })
      );
      await renderWithRouter(
        <>
          <YamlEditorAction
            title="YAML"
            menuLabel="Read YAML"
            resourceKey={{ kind: "Deployment", name: "api", namespace: "shop" }}
            fetchYaml={fetchYaml}
          />
          <YamlEditorDialog />
          <Toaster />
        </>,
        { at: "/c/test", route: "/c/$cluster" }
      );
      await userEvent.click(screen.getByRole("button", { name: "Read YAML" }));
      expect(fetchYaml).toHaveBeenCalledOnce();
      const editor = useYamlEditorStore.getState;
      if (state !== "active") act(() => editor().closeEditor());
      if (state === "reopened") {
        await act(() =>
          editor().openEditor({
            title: "Next",
            resourceKey: { kind: "Deployment", name: "api", namespace: "shop" },
            fetchYaml: async () => PLAIN,
          })
        );
        act(() => editor().setEditedContent("new draft"));
      }
      await act(async () =>
        failList(Object.assign(new Error("lost"), { code: "NOT_CONNECTED" }))
      );
      if (state === "active") {
        expect(
          screen.getByText(/connection changed while the manifest/i)
        ).toBeVisible();
        expect(editor().open).toBe(false);
      }
      await act(async () => failGet(new Error("late GET failure")));
      expect(toast).toHaveBeenCalledTimes(state === "active" ? 1 : 0);
      expect(screen.queryByText("late GET failure")).toBeNull();
      if (state === "reopened")
        expect(editor().editedContent).toBe("new draft");
    }
  );

  /** After an unsuccessful open, the reader still needs the cause of the manifest failure. */
  it("keeps the manifest error on screen when the revision list fails later", async () => {
    let reject!: (error: Error) => void;
    getYamlHistory.mockReturnValueOnce(
      new Promise((_, no) => {
        reject = no;
      })
    );
    await renderWithRouter(
      <>
        <YamlEditorAction
          title="Edit Deployment: api"
          menuLabel="Read YAML"
          resourceKey={{ kind: "Deployment", name: "api", namespace: "shop" }}
          fetchYaml={async () => {
            throw new Error("manifest unavailable");
          }}
        />
        <Toaster />
      </>,
      { at: "/c/test", route: "/c/$cluster" }
    );
    await userEvent.click(screen.getByRole("button", { name: "Read YAML" }));
    expect(await screen.findByText("manifest unavailable")).toBeVisible();
    await act(async () => reject(new Error("delayed history error")));
    expect(screen.getByText("Could not read the manifest")).toBeVisible();
    expect(screen.getByText("manifest unavailable")).toBeVisible();
    expect(screen.queryByText("delayed history error")).toBeNull();
  });

  /** A revision selection that the store must ignore cannot look available. */
  it.each(["validation", "apply"])(
    "closes a live history menu during %s and keeps Copy usable",
    async (operation) => {
      getYamlHistory.mockResolvedValueOnce({
        entries: [
          {
            timestamp: previous.timestamp,
            temporary: false,
            label: previous.label,
          },
        ],
        temporary: false,
      });
      const user = await openWith(PLAIN);
      const editor = useYamlEditorStore.getState;
      const draft = editor().editedContent;
      const busy =
        operation === "apply"
          ? editor().setIsApplying
          : editor().setIsValidating;
      await user.click(await screen.findByRole("button", { name: /History/ }));
      const item = await screen.findByRole("menuitem", {
        name: /Before scaling/,
      });
      act(() => {
        busy(true);
        item.click();
      });
      expect(history()).toBeNull();
      expect(editor().getResourceHistory()).toEqual([]);
      expect(readYamlRevision).not.toHaveBeenCalled();
      expect(editor().editedContent).toBe(draft);
      expect(
        screen.getByRole("button", { name: "Copy to Clipboard" })
      ).toBeEnabled();
      act(() => busy(false));
      expect(history()).toBeEnabled();
    }
  );

  /** The client may stay put while gaining or losing access to the persisted history. */
  it.each([true, false])(
    "hides the old revisions and mode until history is reread after a gap, temporary %s",
    async (temporary) => {
      let finish!: () => void;
      getYamlHistory
        .mockResolvedValueOnce({
          temporary: !temporary,
          entries: [
            { timestamp: 7, temporary: !temporary, label: "Prior revision" },
          ],
        })
        .mockReturnValueOnce(
          new Promise((resolve) => {
            finish = () =>
              resolve({
                temporary,
                entries: [{ timestamp: 7, temporary, label: "Fresh revision" }],
              });
          })
        );
      const user = await openWith(PLAIN);
      const editor = useYamlEditorStore.getState;
      const mode = () => screen.queryByText(/Saved history is unavailable/);
      const draft = editor().editedContent;
      expect(!!mode()).toBe(!temporary);
      await user.click(await screen.findByRole("button", { name: /History/ }));
      const old = await screen.findByRole("menuitem", {
        name: /Prior revision/,
      });
      try {
        await act(async () => {
          useClusterStore.setState({ checkingEntries: ["test"] });
          useClusterStore.setState({ checkingEntries: [] });
        });
        expect(verifyYamlEdit).toHaveBeenCalledExactlyOnceWith(
          "client:test",
          null
        );
        expect(getYamlHistory).toHaveBeenCalledTimes(2);
        expect(history()).toBeNull();
        expect(mode()).toBeNull();
        expect(editor().getResourceHistory()).toEqual([]);
        act(() => old.click());
        expect(readYamlRevision).not.toHaveBeenCalled();
      } finally {
        await act(async () => finish());
      }
      expect(!!mode()).toBe(temporary);
      expect(editor().editedContent).toBe(draft);
      expect(await editor().restoreFromHistory(7, !temporary)).toBe(false);
      await user.click(await screen.findByRole("button", { name: /History/ }));
      expect(
        await screen.findByRole("menuitem", { name: /Fresh revision/ })
      ).toBeVisible();
      expect(screen.queryByText("Prior revision")).toBeNull();
    }
  );

  /** A persistent entry and one held by the live connection can carry the same timestamp. */
  it("labels the temporary revision and restores each namesake from its own source", async () => {
    getYamlHistory.mockResolvedValueOnce({
      temporary: false,
      entries: [
        { timestamp: 7, temporary: true, label: "Applied" },
        { timestamp: 7, temporary: false, label: "Applied" },
      ],
    });
    readYamlRevision.mockImplementation(
      async (_id, _subject, _stamp, temporary) => ({
        content: temporary ? "temporary draft" : "saved draft",
        next: null,
      })
    );
    const user = await openWith(PLAIN);
    for (const temporary of [true, false]) {
      await user.click(await screen.findByRole("button", { name: /History/ }));
      const items = await screen.findAllByRole("menuitem", { name: /Applied/ });
      expect(items).toHaveLength(2);
      expect(items[0]).toHaveTextContent("This connection only");
      expect(items[1]).not.toHaveTextContent("This connection only");
      await user.click(items[temporary ? 0 : 1]);
      expect(readYamlRevision).toHaveBeenLastCalledWith(
        "client:test",
        {
          group: "apps",
          namespace: "shop",
          kind: "Deployment",
          name: "api",
        },
        7,
        temporary,
        0
      );
      expect(useYamlEditorStore.getState().editedContent).toBe(
        temporary ? "temporary draft" : "saved draft"
      );
    }
  });

  /** An unread history must not look like a successful empty read. */
  it("keeps the history error in the editor until the next successful read", async () => {
    getYamlHistory.mockRejectedValueOnce(new Error("history unavailable"));
    await openWith(PLAIN);
    expect(toast).not.toHaveBeenCalled();
    const editor = useYamlEditorStore.getState;
    expect
      .soft(screen.queryByText(/Could not read the edit history/))
      .not.toBeNull();
    expect.soft(editor().historyError).toBe("history unavailable");
    expect(history()).toBeNull();
    act(() => editor().closeEditor());
    await act(() =>
      editor().openEditor({
        title: "Edit Deployment: api",
        resourceKey: { kind: "Deployment", name: "api", namespace: "shop" },
        fetchYaml: async () => PLAIN,
      })
    );
    expect(editor().historyError).toBeNull();
    expect(screen.queryByText(/Could not read the edit history/)).toBeNull();
    expect(history()).toBeNull();
  });

  /** An early restore was reported as successful and then overwritten by the pending read. */
  it("offers history only after loading the manifest and keeps the selected revision", async () => {
    getYamlHistory.mockResolvedValueOnce({
      entries: [
        {
          timestamp: previous.timestamp,
          temporary: false,
          label: previous.label,
        },
      ],
      temporary: false,
    });
    readYamlRevision.mockResolvedValue({
      content: previous.content,
      next: null,
    });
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
    getYamlHistory.mockResolvedValueOnce({
      entries: [
        {
          timestamp: previous.timestamp,
          temporary: false,
          label: previous.label,
        },
      ],
      temporary: false,
    });
    readYamlRevision.mockResolvedValue({
      content: previous.content,
      next: null,
    });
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

  /** A 503 during verification precedes PATCH. Only a sent write can have an unknown outcome. */
  it.each([
    ["NO_ANSWER", false],
    ["PERMISSION_DENIED", false],
    ["NO_ANSWER", true],
    ["NOT_CONNECTED", true],
    ["CREDENTIALS_EXPIRED", true],
  ] as const)(
    "names an unsent document when verification reports %s after a previous write = %s",
    async (code, partial) => {
      credentialsRestored();
      const reason = "verification unavailable";
      if (code === "PERMISSION_DENIED")
        checkAccess.mockImplementation(async (questions: unknown[]) =>
          questions.map(() => ({
            allowed: applyManifest.mock.calls.length === 0,
            reason: null,
          }))
        );
      try {
        const result = await applyAnswering(async () => ({
          documents: [
            ...(partial
              ? [{ id: "configmap/shop a", outcome: { says: "applied" } }]
              : []),
            {
              id: "deployment/shop api",
              outcome: { says: "unverified", code, said: reason },
            },
            ...(partial
              ? [{ id: "configmap/shop c", outcome: { says: "notSent" } }]
              : []),
          ],
        }));
        expect(result).toHaveAttribute("data-verdict", "failed");
        expect(result).toHaveTextContent(
          "deployment/shop api not sent. Could not verify the connection. verification unavailable"
        );
        expect(result).not.toHaveTextContent(
          /may have been applied|refused|got no answer/i
        );
        if (partial) {
          expect(result).toHaveTextContent("configmap/shop a applied");
          expect(result).toHaveTextContent("configmap/shop c not sent");
        }
        told(
          code === "NOT_CONNECTED"
            ? "Previous cluster · Only some documents were applied"
            : partial
              ? "Only some documents were applied"
              : "Apply failed",
          "destructive"
        );
        expect(toast).toHaveBeenCalledOnce();
        expect(noticeText(toast.mock.calls[0][0].description)).toContain(
          "not sent. Could not verify the connection. verification unavailable"
        );
        expect(useWriteLog.getState().records).toHaveLength(0);
        expect(readExpiredCredentials()?.reason).toBe(
          code === "CREDENTIALS_EXPIRED" ? reason : undefined
        );
        expect(useYamlEditorStore.getState().editorId).toBe(
          code === "NOT_CONNECTED" ? null : "client:test"
        );
        if (code === "PERMISSION_DENIED") {
          expect(checkAccess).not.toHaveBeenCalledWith([
            expect.objectContaining({ verb: "patch" }),
          ]);
          expect(
            screen.getByRole("button", { name: "Apply" })
          ).not.toHaveAttribute("aria-disabled", "true");
        }
      } finally {
        credentialsRestored();
      }
    }
  );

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
    told("Only some documents were applied", "destructive");
    expect(noticeText(toast.mock.calls[0][0].description)).toContain(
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
          subject: {
            group: "apps",
            kind: "Deployment",
            namespace: "shop",
            name: "api",
          },
          revision: null,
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
  /** Replacing the client is conclusive even while the first verification is still in flight. */
  it("retires every outstanding reader during the first check without waiting for IPC", async () => {
    const origin = followApply(
      commandOrigin(),
      "client:test",
      editorSession()
    ).answered(false, true)!;
    let finish!: () => void;
    verifyYamlEdit.mockReturnValueOnce(
      new Promise<void>((ok) => {
        finish = ok;
      })
    );
    const update = vi.fn();
    toast.mockReturnValueOnce({ id: "owner", update });
    recordWriteFailure("Apply", fromCommand(new Error("no reply"), origin));
    toastWriteResult("Apply", origin, {});
    expect(verifyYamlEdit).toHaveBeenCalledOnce();
    expect(useWriteLog.getState().pending).toHaveLength(1);
    await act(async () => credentialsRenewed());
    expect(useWriteLog.getState().pending).toHaveLength(0);
    expect(useWriteLog.getState().previous).toHaveLength(1);
    expect(update).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ title: "Previous cluster · Apply" })
    );
    await act(async () => finish());
    expect(useWriteLog.getState().records).toHaveLength(0);
    expect(useWriteLog.getState().previous).toHaveLength(1);
    expect(update).toHaveBeenCalledOnce();
    expect(applyManifest).not.toHaveBeenCalled();
  });

  /** A definitive retirement of this exact generation settles the log and notice, even offline. */
  it.each(["renewed", "rebound", "renewed during retry"] as const)(
    "retires every outstanding reader when an unconfirmed connection is %s",
    async (change) => {
      const origin = followApply(
        commandOrigin(),
        "client:test",
        editorSession()
      ).answered(false, true)!;
      const update = vi.fn();
      toast.mockReturnValueOnce({ id: "owner", update });
      verifyYamlEdit.mockRejectedValueOnce(new Error("offline"));
      let finish!: () => void;
      if (change === "renewed during retry")
        verifyYamlEdit.mockReturnValueOnce(
          new Promise<void>((ok) => {
            finish = ok;
          })
        );
      recordWriteFailure("Apply", fromCommand(new Error("no reply"), origin));
      toastWriteResult("Apply", origin, {});
      render(<WritesTab />);
      const retry = await screen.findByRole("button", {
        name: "Check connection again",
      });
      await act(async () =>
        namesRebound({ names: ["different"], checking: false })
      );
      expect(useWriteLog.getState().pending).toHaveLength(1);
      expect(update).not.toHaveBeenCalled();
      if (change === "renewed during retry") await userEvent.click(retry);
      await act(async () => {
        if (change === "rebound")
          namesRebound({ names: ["test"], checking: false });
        else credentialsRenewed();
      });
      expect(useWriteLog.getState().pending).toHaveLength(0);
      expect(useWriteLog.getState().previous).toHaveLength(1);
      expect(update).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ title: "Previous cluster · Apply" })
      );
      expect(verifyYamlEdit).toHaveBeenCalledTimes(
        change === "renewed during retry" ? 2 : 1
      );
      if (change === "renewed during retry") await act(async () => finish());
      expect(useWriteLog.getState().records).toHaveLength(0);
      expect(useWriteLog.getState().retries.size).toBe(0);
      expect(applyManifest).not.toHaveBeenCalled();
    }
  );

  /** One check serves all documents, a visible notification and a provisional login warning. */
  it.each([false, true])(
    "updates every remaining reader of an earlier receipt, dismissed %s",
    async (dismissed) => {
      const origin = followApply(
        commandOrigin(),
        "client:test",
        editorSession()
      ).answered(false, true)!;
      const update = vi.fn();
      toast.mockReturnValueOnce({ id: "receipt", update });
      verifyYamlEdit
        .mockRejectedValueOnce(new Error("offline"))
        .mockRejectedValueOnce(lost());
      credentialsRestored();
      try {
        recordWriteFailure(
          "First",
          fromCommand(new Error("no reply one"), origin)
        );
        recordWriteFailure(
          "Second",
          fromCommand(new Error("no reply two"), origin)
        );
        toastWriteResult("Apply", origin, {});
        credentialsExpired("old session", currentConnection(), origin);
        confirmExpiry(origin);
        await act(async () => {});
        expect(useWriteLog.getState().pending).toHaveLength(2);
        expect(verifyYamlEdit).toHaveBeenCalledOnce();
        expect(readExpiredCredentials()?.reason).toBe("old session");
        expect(update).not.toHaveBeenCalled();
        if (dismissed) toast.mock.calls.at(-1)![0].onDismiss();
        render(<WritesTab />);
        await userEvent.click(
          screen.getAllByRole("button", { name: "Check connection again" })[0]
        );
        await waitFor(() =>
          expect(useWriteLog.getState().previous).toHaveLength(2)
        );
        expect(readExpiredCredentials()).toBeNull();
        expect(useWriteLog.getState().pending).toHaveLength(0);
        expect(verifyYamlEdit).toHaveBeenCalledTimes(2);
        if (dismissed) expect(update).not.toHaveBeenCalled();
        else
          expect(update).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({ title: "Previous cluster · Apply" })
          );
        expect(applyManifest).not.toHaveBeenCalled();
      } finally {
        credentialsRestored();
      }
    }
  );

  /** A delayed confirmation cannot put a row back after the user cleared it. */
  it("drops an outstanding retry when the write is cleared", async () => {
    const origin = followApply(
      commandOrigin(),
      "client:test",
      editorSession()
    ).answered(false, true)!;
    let finish!: () => void;
    verifyYamlEdit
      .mockRejectedValueOnce(new Error("offline"))
      .mockReturnValueOnce(
        new Promise<void>((ok) => {
          finish = ok;
        })
      );
    recordWriteFailure("Apply", fromCommand(new Error("no reply"), origin));
    render(<WritesTab />);
    await userEvent.click(
      await screen.findByRole("button", { name: "Check connection again" })
    );
    expect(verifyYamlEdit).toHaveBeenCalledTimes(2);
    expect(
      screen.queryByRole("button", { name: "Check connection again" })
    ).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Clear" }));
    await act(async () => finish());
    expect(useWriteLog.getState().records).toHaveLength(0);
    expect(useWriteLog.getState().pending).toHaveLength(0);
    expect(useWriteLog.getState().previous).toHaveLength(0);
    expect(useWriteLog.getState().retries.size).toBe(0);
  });

  /** After a short outage a later reader can settle the same write without another Apply. */
  it.each(["current", "previous", "cleared"] as const)(
    "settles the original pending write after a second reader verifies it as %s",
    async (outcome) => {
      const origin = followApply(
        commandOrigin(),
        "client:test",
        editorSession()
      ).answered(false, true)!;
      verifyYamlEdit.mockRejectedValueOnce(new Error("reader waiting"));
      if (outcome === "previous") verifyYamlEdit.mockRejectedValueOnce(lost());
      else verifyYamlEdit.mockResolvedValueOnce(undefined);
      recordWriteFailure("Apply", fromCommand(new Error("no reply"), origin));
      await act(async () => {});
      expect(useWriteLog.getState().pending).toHaveLength(1);
      expect(verifyYamlEdit).toHaveBeenCalledOnce();
      if (outcome === "cleared") useWriteLog.getState().clear(origin.context);
      expect(await origin.confirmation!(new AbortController().signal)).toBe(
        outcome === "previous" ? "previous" : "current"
      );
      expect(useWriteLog.getState().pending).toHaveLength(0);
      expect(useWriteLog.getState().records).toHaveLength(
        outcome === "current" ? 1 : 0
      );
      expect(useWriteLog.getState().previous).toHaveLength(
        outcome === "previous" ? 1 : 0
      );
      expect(applyManifest).not.toHaveBeenCalled();
    }
  );

  /** The log may be the only surface still open after a failed check of a closed editor. */
  it("rechecks an unconfirmed connection from Writes without submitting the write", async () => {
    const origin = followApply(
      commandOrigin(),
      "client:test",
      editorSession()
    ).answered(false, true)!;
    verifyYamlEdit
      .mockRejectedValueOnce(new Error("offline"))
      .mockRejectedValueOnce(new Error("still offline"))
      .mockResolvedValueOnce(undefined);
    recordWriteFailure(
      "Apply",
      fromCommand(
        Object.assign(new Error("no reply"), { code: "NO_ANSWER" }),
        origin
      )
    );
    render(<WritesTab />);
    const check = () =>
      screen.findByRole("button", { name: "Check connection again" });
    await userEvent.click(await check());
    await waitFor(() => expect(verifyYamlEdit).toHaveBeenCalledTimes(2));
    expect(screen.getByText("Cluster unconfirmed")).toBeVisible();
    expect(screen.getByText(/no reply/)).toBeVisible();
    await userEvent.click(await check());
    await waitFor(() =>
      expect(screen.queryByText("Cluster unconfirmed")).toBeNull()
    );
    expect(
      screen.queryByRole("button", { name: "Check connection again" })
    ).toBeNull();
    expect(verifyYamlEdit).toHaveBeenCalledTimes(3);
    expect(useWriteLog.getState().records).toMatchObject([
      { title: "Apply", outcome: "unanswered" },
    ]);
    expect(applyManifest).not.toHaveBeenCalled();
  });

  /** A temporary outage must not give a later notice the failed check from the write log. */
  it("shares the outstanding owner check and retries an unknown answer for a later reader", async () => {
    const sent = commandOrigin();
    const apply = followApply(sent, "client:test", editorSession());
    const origin = apply.answered(false, true)!;
    verifyYamlEdit
      .mockRejectedValueOnce(new Error("reader waiting"))
      .mockResolvedValueOnce(undefined);
    const read = () => origin.confirmation!(new AbortController().signal);
    expect(await Promise.all([read(), read()])).toEqual(["unknown", "unknown"]);
    expect(verifyYamlEdit).toHaveBeenCalledExactlyOnceWith(
      "client:test",
      "test"
    );
    expect(await read()).toBe("current");
    expect(await read()).toBe("current");
    expect(verifyYamlEdit).toHaveBeenCalledTimes(2);
  });

  /** One closed window's old success cannot clear a later file check for its notice. */
  it("rechecks a closed editor after another file check between readers", async () => {
    const apply = followApply(commandOrigin(), "client:test", editorSession());
    const origin = apply.answered(false, true)!;
    const read = () => origin.confirmation!(new AbortController().signal);
    expect(await read()).toBe("current");
    useClusterStore.setState({ checkingEntries: ["test"] });
    verifyYamlEdit.mockRejectedValueOnce(lost());
    useClusterStore.setState({ checkingEntries: [] });
    expect(await read()).toBe("previous");
    expect(verifyYamlEdit).toHaveBeenCalledTimes(2);
  });

  const APPLIED = {
    history: "saved",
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
      screen.getByRole("button", {
        name: confirm || command === dryRunManifest ? /^Apply$/ : /Validate/,
      })
    );
    if (confirm) await user.click(await confirming());
    await waitFor(() => expect(command).toHaveBeenCalledTimes(1));
    return {
      user,
      answer: (value: unknown) => act(async () => answer(value)),
      fail: (error: Error) => act(async () => fail(error)),
    };
  }

  const lost = () =>
    new Error("editor no longer belongs to this client", {
      cause: { code: "NOT_CONNECTED" },
    });
  const reopen = async () => {
    await act(() =>
      useYamlEditorStore.getState().openEditor({
        title: "Edit Deployment: api",
        resourceKey: { kind: "Deployment", name: "api", namespace: "shop" },
        fetchYaml: async () => PLAIN,
      })
    );
    act(() => useYamlEditorStore.getState().setEditedContent("new draft"));
  };

  function submitted(name: string, generation = 9, group = "apps") {
    return {
      id: "deployment/retail " + name,
      subject: { kind: "Deployment", group, name, namespace: "retail" },
      revision: { uid: "uid-" + name, generation, requestedAt: 12345 },
      outcome: { says: "applied" },
    };
  }

  /** A bridge gap can hide a renewal. An earlier 401 is not a request to sign in again on its successor. */
  it("withdraws only its own expiry when the editor later confirms a replacement", async () => {
    credentialsRestored();
    const { answer } = await pending(applyManifest, true);
    verifyYamlEdit.mockRejectedValueOnce(lost());
    act(() => useClusterStore.setState({ checkingEntries: ["test"] }));
    try {
      await answer({
        documents: [
          {
            ...submitted("denied"),
            revision: null,
            outcome: {
              says: "refused",
              code: "CREDENTIALS_EXPIRED",
              said: "old session",
            },
          },
        ],
      });
      expect(readExpiredCredentials()?.reason).toBe("old session");
      await act(async () => useClusterStore.setState({ checkingEntries: [] }));
      await waitFor(() =>
        expect(useYamlEditorStore.getState().editorId).toBeNull()
      );
      expect(verifyYamlEdit).toHaveBeenCalledExactlyOnceWith(
        "client:test",
        null
      );
      expect(readExpiredCredentials()).toBeNull();
    } finally {
      await act(async () => useClusterStore.setState({ checkingEntries: [] }));
      credentialsRestored();
    }
  });

  /** Losing the editor after a successful PATCH must retire only the opening that sent it. */
  it.each(["same", "reopened"] as const)(
    "retires a rejected watch binding without touching a later buffer, %s",
    async (which) => {
      const { answer } = await pending(applyManifest, true);
      let reject!: (error: Error) => void;
      verifyYamlEdit.mockReturnValueOnce(
        new Promise<void>((_, no) => {
          reject = no;
        })
      );
      await answer({ history: "failed", documents: [submitted("renamed")] });
      expect(verifyYamlEdit).toHaveBeenCalledOnce();
      expect(screen.getByRole("button", { name: "Apply" })).toHaveAttribute(
        "aria-disabled",
        "true"
      );
      expect(screen.getByRole("button", { name: "Validate" })).toBeDisabled();
      if (which === "reopened") {
        act(() => useYamlEditorStore.getState().closeEditor());
        await reopen();
      }
      await act(async () => reject(lost()));
      const editor = useYamlEditorStore.getState();
      expect(editor.open).toBe(true);
      if (which === "reopened") {
        expect(editor.editorId).toBe("client:test");
        expect(editor.editedContent).toBe("new draft");
        expect(screen.getByRole("button", { name: "Validate" })).toBeEnabled();
      } else {
        expect(editor.editorId).toBeNull();
        expect(editor.editedContent).toBe(EDITED);
        expect(editor.applyResult?.verdict).toBe("ok");
        expect(screen.getByRole("button", { name: "Validate" })).toBeDisabled();
        expect(screen.getByRole("button", { name: "Apply" })).toHaveAttribute(
          "aria-disabled",
          "true"
        );
      }
    }
  );

  /** A delayed owner check can outlast the first notice, including when another toast takes its place. */
  it.each(["dismiss", "replace"] as const)(
    "reports a watch that did not start after the Apply notice vanished, %s",
    async (which) => {
      const { answer } = await pending(applyManifest, true);
      let reject!: (error: Error) => void;
      verifyYamlEdit.mockReturnValueOnce(
        new Promise<void>((_, no) => {
          reject = no;
        })
      );
      render(<Toaster />);
      await answer({ documents: [submitted("renamed")] });
      expect(
        await screen.findByText("Cluster unconfirmed · Apply succeeded")
      ).toBeVisible();
      const original = toast.mock.results.at(-1)?.value;
      act(() => {
        if (which === "dismiss") original.dismiss();
        else toast({ title: "Another notice" });
      });
      await act(async () => reject(lost()));
      expect(
        await screen.findByText(
          /No watch was started for deployment\/retail renamed/
        )
      ).toBeVisible();
      expect(useYamlEditorStore.getState().applyResult?.verdict).toBe("ok");
      expect(useTellMeWhenStore.getState().watches).toHaveLength(0);
    }
  );

  /** After Rubick has said it could not start a watch, retrying the owner check must not start one silently. */
  it("reports an unavailable watch once and settles the write on Retry without adding it later", async () => {
    const { user, answer } = await pending(applyManifest, true);
    act(() => useClusterStore.setState({ checkingEntries: ["test"] }));
    try {
      render(<Toaster />);
      verifyYamlEdit.mockRejectedValueOnce(new Error("reader waiting"));
      await answer({
        documents: [
          submitted("renamed"),
          {
            ...submitted("denied"),
            revision: null,
            outcome: { says: "unanswered", said: "delayed admission" },
          },
        ],
      });
      await act(async () => useClusterStore.setState({ checkingEntries: [] }));
      expect(
        await screen.findByText(
          /No watch was started for deployment\/retail renamed/
        )
      ).toBeVisible();
      expect(useWriteLog.getState().pending).toHaveLength(1);
      await user.click(screen.getByRole("button", { name: "Retry" }));
      await waitFor(() =>
        expect(useWriteLog.getState().records).toHaveLength(1)
      );
      expect(useTellMeWhenStore.getState().watches).toHaveLength(0);
    } finally {
      await act(async () => useClusterStore.setState({ checkingEntries: [] }));
    }
  });

  /** A file check can supersede an earlier successful reply even while both verifiers share the same id. */
  it.each(["current", "changed"] as const)(
    "settles the provisional write using the newest check when a gap interrupts verification, %s",
    async (which) => {
      const { answer } = await pending(applyManifest, true);
      let earlier!: () => void;
      let later!: () => void;
      verifyYamlEdit
        .mockReturnValueOnce(
          new Promise<void>((yes) => {
            earlier = yes;
          })
        )
        .mockImplementationOnce(
          () =>
            new Promise<void>((yes, no) => {
              later = () => (which === "current" ? yes() : no(lost()));
            })
        );
      const log = useWriteLog.getState;
      credentialsRestored();
      try {
        await answer({
          documents: [
            submitted("renamed"),
            {
              ...submitted("denied"),
              revision: null,
              outcome: {
                says: "refused",
                code: "CREDENTIALS_EXPIRED",
                said: "earlier session",
              },
            },
          ],
        });
        expect(verifyYamlEdit).toHaveBeenCalledOnce();
        act(() => useClusterStore.setState({ checkingEntries: ["test"] }));
        await act(async () =>
          useClusterStore.setState({ checkingEntries: [] })
        );
        expect(verifyYamlEdit).toHaveBeenCalledTimes(2);
        const row = log().pending[0];
        await act(async () => earlier());
        expect.soft(log().pending).toEqual([row]);
        expect.soft(log().records).toHaveLength(0);
        expect.soft(useTellMeWhenStore.getState().watches).toHaveLength(0);
        await act(async () => later());
        await waitFor(() => expect(log().pending).toHaveLength(0));
        expect(log().records).toEqual(which === "current" ? [row] : []);
        expect(log().previous).toEqual(which === "changed" ? [row] : []);
        expect(useTellMeWhenStore.getState().watches).toHaveLength(
          which === "current" ? 1 : 0
        );
        expect(readExpiredCredentials()?.reason).toBe(
          which === "current" ? "earlier session" : undefined
        );
        expect(verifyYamlEdit).toHaveBeenCalledTimes(2);
      } finally {
        credentialsRestored();
        await act(async () =>
          useClusterStore.setState({ checkingEntries: [] })
        );
      }
    }
  );

  /** A watch check can be the first indication of an outage even without a file event. */
  it("settles the provisional write after an interrupted rollout check is retried in the editor", async () => {
    const { user, answer } = await pending(applyManifest, true);
    verifyYamlEdit.mockRejectedValueOnce(
      Object.assign(new Error("reader waiting"), { code: "NO_ANSWER" })
    );
    await answer({
      documents: [
        submitted("renamed"),
        {
          ...submitted("denied"),
          revision: null,
          outcome: { says: "unanswered", said: "delayed admission" },
        },
      ],
    });
    expect(useWriteLog.getState().pending).toHaveLength(1);
    expect(await screen.findByText(/reader waiting/)).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(useWriteLog.getState().records).toHaveLength(1));
    expect(useTellMeWhenStore.getState().watches).toHaveLength(0);
    expect(verifyYamlEdit).toHaveBeenCalledTimes(2);
  });

  /** Closing the draft after a failed verification does not mean the user requested another attempt. */
  it("keeps a write unconfirmed when the failed ownership check is closed without Retry", async () => {
    const { answer } = await pending(applyManifest, true);
    verifyYamlEdit.mockRejectedValueOnce(new Error("reader waiting"));
    await answer({
      documents: [
        submitted("renamed"),
        {
          ...submitted("denied"),
          revision: null,
          outcome: { says: "unanswered", said: "delayed admission" },
        },
      ],
    });
    expect(await screen.findByText(/reader waiting/)).toBeVisible();
    await act(async () => useYamlEditorStore.getState().closeEditor());
    expect(verifyYamlEdit).toHaveBeenCalledOnce();
    expect(useWriteLog.getState().pending).toHaveLength(1);
    expect(useWriteLog.getState().records).toHaveLength(0);
    expect(useTellMeWhenStore.getState().watches).toHaveLength(0);
  });

  /** Retry completes the original decision, including for a 401 and an already-cleared log. */
  it.each(["same", "changed", "cleared"] as const)(
    "settles the provisional write when Retry resolves its editor binding, %s",
    async (which) => {
      const { user, answer } = await pending(applyManifest, true);
      credentialsRestored();
      act(() => useClusterStore.setState({ checkingEntries: ["test"] }));
      try {
        verifyYamlEdit.mockRejectedValueOnce(
          Object.assign(new Error("reader waiting"), { code: "NO_ANSWER" })
        );
        await answer({
          documents: [
            {
              ...submitted("denied"),
              revision: null,
              outcome: {
                says: "refused",
                code: "CREDENTIALS_EXPIRED",
                said: "earlier session",
              },
            },
          ],
        });
        await act(async () =>
          useClusterStore.setState({ checkingEntries: [] })
        );
        expect(await screen.findByText(/reader waiting/)).toBeVisible();
        const log = useWriteLog.getState;
        const row = log().pending[0];
        expect(row.said).toBe("earlier session");
        if (which === "cleared") act(() => log().clear("test"));
        if (which === "changed") verifyYamlEdit.mockRejectedValueOnce(lost());
        await user.click(screen.getByRole("button", { name: "Retry" }));
        expect(verifyYamlEdit).toHaveBeenCalledTimes(2);
        await waitFor(() => expect(log().pending).toHaveLength(0));
        expect(log().records).toEqual(which === "same" ? [row] : []);
        expect(log().previous).toEqual(which === "changed" ? [row] : []);
        expect(readExpiredCredentials()?.reason).toBe(
          which === "changed" ? undefined : "earlier session"
        );
      } finally {
        await act(async () =>
          useClusterStore.setState({ checkingEntries: [] })
        );
        credentialsRestored();
      }
    }
  );

  /** The preview stays open while a diagnostics check changes what can be shown. */
  it.each([
    ["refused", "PERMISSION_DENIED", true],
    ["refused", "KUBE_API_ERROR", false],
    ["liveUnread", "PERMISSION_DENIED", true],
    ["liveUnread", "NO_ANSWER", false],
    ["unanswered", "NO_ANSWER", false],
    ["command", "PERMISSION_DENIED", true],
    ["command", "CONFIG_ERROR", false],
  ] as const)(
    "protects a dry run diagnostic while it is visible, %s %s",
    async (says, code, denied) => {
      const { answer, fail } = await pending(dryRunManifest, false);
      const before = usePrivacyStore.getState();
      const action =
        'cannot patch resource "deployments/scale" in API group "apps" in the namespace "retail"';
      const said = 'at /home/iris/cluster User "reader" ' + action;
      try {
        act(() =>
          usePrivacyStore.setState({
            hidePaths: false,
            identity: "unavailable",
          })
        );
        const command = says === "command";
        if (command) await fail(new Error(said, { cause: { code } }));
        else
          await answer({
            documents: [
              {
                id: "Deployment/retail/api",
                live: null,
                would: null,
                outcome: { says, code, said },
              },
            ],
          });
        const preview = await screen.findByTestId(
          command ? "dry-run-standing" : "dry-run-document"
        );
        await waitFor(() => expect(preview).toHaveTextContent("/home/iris"));
        act(() => usePrivacyStore.setState({ hidePaths: true }));
        expect(preview).not.toHaveTextContent("/home/iris");
        expect(preview).toHaveTextContent("Path hidden");
        if (denied) expect(preview).toHaveTextContent(action);
        else expect(preview).not.toHaveTextContent("deployments/scale");
        expect(applyManifest).not.toHaveBeenCalled();
      } finally {
        act(() => usePrivacyStore.setState(before));
      }
    }
  );

  /** A local document error can end the preview before the API server is asked. */
  it("does not blame the cluster for a preview rejected locally", async () => {
    const { fail } = await pending(dryRunManifest, false);
    await fail(
      new Error("Missing apiVersion", { cause: { code: "VALIDATION_ERROR" } })
    );
    const preview = await screen.findByTestId("dry-run-standing");
    await waitFor(() =>
      expect(preview).toHaveTextContent("Missing apiVersion")
    );
    expect(preview).not.toHaveTextContent("The cluster did not answer");
    expect(preview).toHaveTextContent("Fix the manifest");
    expect(preview).toHaveClass("text-err");
    expect(
      screen.getAllByRole("button", { name: /^Apply/ }).at(-1)
    ).toBeDisabled();
    expect(applyManifest).not.toHaveBeenCalled();
  });

  /** An anonymous response cannot confirm which account would perform the write. */
  it("offers a new account check without blaming a valid draft", async () => {
    const { fail, user } = await pending(dryRunManifest, false);
    await fail(
      new Error("SelfSubjectReview.status.userInfo.username", {
        cause: { code: "AUTH_ERROR" },
      })
    );
    const status = await screen.findByTestId("dry-run-standing");
    await waitFor(() => expect(status).toHaveTextContent("verify the account"));
    expect(status).not.toHaveTextContent("Fix the manifest");
    expect(status).toHaveClass("text-warn");
    expect(
      screen.getAllByRole("button", { name: /^Apply/ }).at(-1)
    ).toBeDisabled();
    expect(applyManifest).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Ask again" }));
    await confirming();
    expect(dryRunManifest).toHaveBeenCalledTimes(2);
    expect(dryRunManifest.mock.calls[1]).toEqual(dryRunManifest.mock.calls[0]);
    expect(applyManifest).not.toHaveBeenCalled();
  });

  /** Only a structured rejection of the manifest is final. A failed preview can still be retried. */
  it.each([
    ["WITHHELD_VALUE", true],
    ["NO_ANSWER", false],
    ["NETWORK_ERROR", false],
  ] as const)(
    "distinguishes preview failure %s from a valid reason to block Apply",
    async (code, block) => {
      const { fail, user } = await pending(dryRunManifest, false);
      await fail(new Error("invalid response", { cause: { code } }));
      const result = await screen.findByTestId("dry-run-standing");
      await waitFor(() => expect(result).toHaveTextContent("invalid response"));
      expect(result).toHaveClass(block ? "text-err" : "text-warn");
      const confirm = screen.getAllByRole("button", { name: /^Apply/ }).at(-1)!;
      if (block) expect(confirm).toBeDisabled();
      else expect(confirm).toBeEnabled();
      await user.click(screen.getByRole("button", { name: "Cancel" }));
      act(() =>
        useYamlEditorStore
          .getState()
          .setEditedContent(PLAIN.replace("replicas: 2", "replicas: 5"))
      );
      await user.click(screen.getByRole("button", { name: "Apply" }));
      await confirming();
      expect(dryRunManifest).toHaveBeenCalledTimes(2);
      expect(applyManifest).not.toHaveBeenCalled();
    }
  );

  /** A server refusal is structured independently from the local paths surrounding its description. */
  it("preserves the refused API operation in the Apply result and notification", async () => {
    const { answer } = await pending(applyManifest, true);
    checkAccess.mockResolvedValueOnce([{ allowed: false }]);
    const before = usePrivacyStore.getState();
    const action =
      'cannot patch resource "deployments/scale" in API group "apps" in the namespace "retail"';
    try {
      act(() =>
        usePrivacyStore.setState({ hidePaths: true, identity: "unavailable" })
      );
      await answer({
        documents: [
          {
            ...submitted("denied"),
            revision: null,
            outcome: {
              says: "refused",
              code: "PERMISSION_DENIED",
              said: 'at /home/iris/cluster User "reader" ' + action,
            },
          },
        ],
      });
      const result = screen.getByTestId("yaml-result");
      expect(result).toHaveTextContent(action);
      expect(result).not.toHaveTextContent("/home/iris");
      const text = noticeText(toast.mock.calls[0][0].description);
      expect(text).toContain(action);
      expect(text).not.toContain("/home/iris");
    } finally {
      act(() => usePrivacyStore.setState(before));
    }
  });

  /** The receipt is the last copy of the object address if the editor was closed before a partial answer. */
  it("keeps the submitted API address in both receipts when local paths are unavailable", async () => {
    const { answer } = await pending(applyManifest, true);
    const privacy = usePrivacyStore.getState();
    act(() => {
      useYamlEditorStore.getState().closeEditor();
      usePrivacyStore.setState({ hidePaths: true, identity: "unavailable" });
    });
    try {
      render(<Toaster />);
      await answer({
        documents: [
          {
            id: "configmap/retail base",
            subject: {
              group: "",
              kind: "ConfigMap",
              name: "base",
              namespace: "retail",
            },
            outcome: { says: "applied" },
          },
          {
            ...submitted("renamed"),
            revision: null,
            outcome: {
              says: "unanswered",
              said: "timeout at /home/iris/cluster",
            },
          },
        ],
      });
      expect(
        await screen.findByText(/deployment\/retail renamed/)
      ).toBeVisible();
      const { container } = render(<WritesTab />);
      expect(container).toHaveTextContent("Apply · deployment/retail renamed");
      expect(document.body.innerHTML).not.toContain("/home/iris");
      expect(JSON.stringify(useWriteLog.getState().records)).not.toContain(
        "/home/iris"
      );
    } finally {
      act(() => usePrivacyStore.setState(privacy));
    }
  });

  /** An editor result stays visible after the person changes how local paths are shown. */
  it.each(["apply", "validate", "validation reply"])(
    "keeps the submitted API address separate from a local error in the editor, %s",
    async (which) => {
      const applying = which === "apply";
      const { fail, answer } = await pending(
        applying ? applyManifest : validateManifest,
        applying
      );
      const before = usePrivacyStore.getState();
      const message = "cannot read /home/iris/cluster";
      try {
        act(() =>
          usePrivacyStore.setState({
            hidePaths: false,
            identity: "unavailable",
          })
        );
        if (which === "validation reply")
          await answer({
            success: false,
            stdout: "",
            stderr: message,
            exit_code: 1,
          });
        else
          await fail(
            Object.assign(new Error(message), { code: "CONFIG_ERROR" })
          );
        const result = screen.getByTestId("yaml-result");
        expect(result).toHaveTextContent(message);
        act(() => usePrivacyStore.setState({ hidePaths: true }));
        expect(result).not.toHaveTextContent("/home/iris");
        expect(result).toHaveTextContent("Path hidden");
        act(() =>
          usePrivacyStore.setState({
            identity: {
              roots: [{ root: "/home/iris", standIn: "~" }],
              user: "iris",
            },
          })
        );
        expect(result).toHaveTextContent("cannot read ~/cluster");
      } finally {
        act(() => usePrivacyStore.setState(before));
      }
    }
  );

  /** Only the notice and any pending record need a delayed answer once the editor closes. */
  it.each([
    "applied",
    "unverified",
    "unanswered",
    "identity denied",
    "unknown kind",
  ] as const)(
    "stops waiting for an untracked Apply after the last consumer leaves, %s",
    async (says) => {
      const { answer } = await pending(applyManifest, true);
      act(() => {
        useClusterStore.setState({ checkingEntries: ["test"] });
        useYamlEditorStore.getState().closeEditor();
      });
      const listen = useClusterStore.subscribe;
      const active = new Set<() => void>();
      const spy = vi
        .spyOn(useClusterStore, "subscribe")
        .mockImplementation((listener) => {
          const off = listen(listener);
          active.add(off);
          return () => {
            active.delete(off);
            off();
          };
        });
      try {
        await answer({
          documents: [
            {
              id: "configmap/retail base",
              subject: {
                group: "",
                kind: says === "unknown kind" ? "ExternalThing" : "ConfigMap",
                name: "base",
                namespace: "retail",
              },
              outcome: {
                says:
                  says === "identity denied"
                    ? "unverified"
                    : says === "unknown kind"
                      ? "refused"
                      : says,
                code:
                  says === "identity denied" || says === "unknown kind"
                    ? "PERMISSION_DENIED"
                    : "NO_ANSWER",
                said: "still waiting",
              },
            },
          ],
        });
        expect(active.size).toBeGreaterThan(0);
        await act(async () => toast.mock.results.at(-1)?.value.dismiss());
        if (says === "unanswered" || says === "unknown kind") {
          expect(active.size).toBeGreaterThan(0);
          expect(useWriteLog.getState().pending).toHaveLength(1);
          act(() => useWriteLog.getState().clear("test"));
        }
        expect(active.size).toBe(0);
      } finally {
        spy.mockRestore();
        await act(async () =>
          useClusterStore.setState({ checkingEntries: [] })
        );
      }
    }
  );

  /** After the file check resolves, a slow IPC must no longer keep an abandoned notice subscribed. */
  it.each([false, true])(
    "stops waiting for an untracked Apply during the shared owner request, with log %s",
    async (logged) => {
      const { answer } = await pending(applyManifest, true);
      act(() => {
        useClusterStore.setState({ checkingEntries: ["test"] });
        useYamlEditorStore.getState().closeEditor();
      });
      const listen = useClusterStore.subscribe;
      const active = new Set<() => void>();
      const spy = vi
        .spyOn(useClusterStore, "subscribe")
        .mockImplementation((listener) => {
          const off = listen(listener);
          active.add(off);
          return () => {
            active.delete(off);
            off();
          };
        });
      let finish!: () => void;
      verifyYamlEdit.mockReturnValueOnce(
        new Promise<void>((yes) => {
          finish = yes;
        })
      );
      try {
        await answer({
          documents: [
            {
              id: "configmap/retail base",
              outcome: logged
                ? { says: "unanswered", said: "delayed admission" }
                : { says: "applied" },
            },
          ],
        });
        await act(async () =>
          useClusterStore.setState({ checkingEntries: [] })
        );
        expect(verifyYamlEdit).toHaveBeenCalledOnce();
        await act(async () => toast.mock.results.at(-1)?.value.dismiss());
        if (logged) {
          expect(useWriteLog.getState().pending).toHaveLength(1);
          expect(active.size).toBeGreaterThan(0);
          act(() => useWriteLog.getState().clear("test"));
        }
        expect(active.size).toBe(0);
      } finally {
        spy.mockRestore();
        await act(async () => finish());
      }
      expect(useWriteLog.getState().records).toHaveLength(0);
    }
  );

  /** The Apply itself succeeds even when the subsequent watch cannot be tied to the same connection. */
  it.each(["unknown", "changed", "away"] as const)(
    "reports a skipped watch without losing the stored result after the owner check, %s",
    async (which) => {
      const { answer } = await pending(applyManifest, true);
      const update = vi.fn();
      toast.mockReturnValueOnce({ id: "stored", update });
      if (which === "away") {
        act(() => {
          useYamlEditorStore.getState().closeEditor();
          useClusterStore.setState({ currentContext: "next" });
        });
      } else {
        verifyYamlEdit.mockRejectedValueOnce(
          which === "unknown" ? new Error("not verified") : lost()
        );
      }
      await answer({ documents: [submitted("renamed")] });
      if (which !== "away")
        await waitFor(() =>
          expect(verifyYamlEdit).toHaveBeenCalledExactlyOnceWith(
            "client:test",
            "test"
          )
        );
      const notice = Object.assign(
        {},
        toast.mock.calls[0][0],
        ...update.mock.calls.map(([props]) => props)
      );
      expect.soft(notice.title).toContain("Apply succeeded");
      expect
        .soft(noticeText(notice.description))
        .toContain("deployment/retail renamed applied");
      expect
        .soft(noticeText(notice.description))
        .toContain("No watch was started for deployment/retail renamed");
      expect(toast).toHaveBeenCalledOnce();
      expect(useTellMeWhenStore.getState().watches).toHaveLength(0);
    }
  );

  /** A closed editor is verified by its original context even after another tab has focus. */
  it("checks a held opening after the user left it and never starts a watch on the new tab", async () => {
    const { answer } = await pending(applyManifest, true);
    act(() => {
      useClusterStore.setState({ checkingEntries: ["test"] });
      useYamlEditorStore.getState().closeEditor();
      useClusterStore.setState({ currentContext: "dev" });
    });
    try {
      await answer({ documents: [submitted("away")] });
      expect(verifyYamlEdit).not.toHaveBeenCalled();
    } finally {
      await act(async () => useClusterStore.setState({ checkingEntries: [] }));
    }
    await waitFor(() =>
      expect(verifyYamlEdit).toHaveBeenCalledExactlyOnceWith(
        "client:test",
        "test"
      )
    );
    expect(useTellMeWhenStore.getState().watches).toHaveLength(0);
  });

  /** The editor can hold a completely different object by the time the accepted prefix is reported. */
  it.each(["complete", "partial", "closed"] as const)(
    "follows the stored workloads by actual target and acknowledged generation, %s",
    async (which) => {
      const { answer } = await pending(applyManifest, true);
      if (which === "closed")
        act(() => useYamlEditorStore.getState().closeEditor());
      checkAccess.mockClear().mockResolvedValue([{ allowed: true }]);
      const refused = {
        ...submitted("denied"),
        revision: null,
        outcome: {
          says: "refused",
          code: "PERMISSION_DENIED",
          said: "not allowed",
        },
      };
      await answer({
        documents: [
          submitted("renamed"),
          submitted("alien", 14, "unrelated.example"),
          submitted("worker", 15),
          ...(which === "partial"
            ? [refused, { ...submitted("later"), outcome: { says: "notSent" } }]
            : []),
        ],
      });
      await waitFor(() =>
        expect(useTellMeWhenStore.getState().watches).toHaveLength(2)
      );
      expect(useTellMeWhenStore.getState().watches).toMatchObject([
        {
          context: "test",
          namespace: "retail",
          name: "renamed",
          after: {
            action: "apply",
            askedAt: 12345,
            applied: { uid: "uid-renamed", generation: 9 },
          },
        },
        {
          context: "test",
          namespace: "retail",
          name: "worker",
          after: {
            action: "apply",
            askedAt: 12345,
            applied: { uid: "uid-worker", generation: 15 },
          },
        },
      ]);
      if (which === "partial")
        expect(checkAccess).toHaveBeenCalledWith([
          expect.objectContaining({
            verb: "patch",
            group: "apps",
            resource: "deployments",
            name: "denied",
            namespace: "retail",
          }),
        ]);
    }
  );

  /** A custom group may reuse a built-in kind. Its rejection says nothing about the opened Deployment. */
  it.each(["apps", "other.example"])(
    "checks a renamed refusal in its own group only, %s",
    async (group) => {
      const { answer } = await pending(applyManifest, true);
      checkAccess.mockClear().mockResolvedValue([{ allowed: true }]);
      await answer({
        documents: [
          {
            ...submitted("worker", 9, group),
            revision: null,
            outcome: {
              says: "refused",
              code: "PERMISSION_DENIED",
              said: "no patch",
            },
          },
        ],
      });
      const patches = checkAccess.mock.calls
        .flatMap(([questions]) => questions)
        .filter((q) => q.verb === "patch");
      if (group === "apps")
        expect(patches).toMatchObject([
          {
            name: "worker",
            namespace: "retail",
            resource: "deployments",
            group: "apps",
          },
        ]);
      else expect(patches).toHaveLength(0);
    }
  );

  /** Credentials can change without changing the route, context, or connection attempt number. */
  it.each(["applied", "expired"] as const)(
    "does not let the previous token start a watch or expire a renewal, %s",
    async (which) => {
      credentialsRestored();
      const { answer } = await pending(applyManifest, true);
      act(() => credentialsRenewed());
      try {
        await answer({
          documents: [
            submitted("former"),
            ...(which === "expired"
              ? [
                  {
                    ...submitted("second"),
                    revision: null,
                    outcome: {
                      says: "refused",
                      code: "CREDENTIALS_EXPIRED",
                      said: "old token",
                    },
                  },
                ]
              : []),
          ],
        });
        expect.soft(useTellMeWhenStore.getState().watches).toHaveLength(0);
        expect.soft(readExpiredCredentials()).toBeNull();
        expect.soft(useWriteLog.getState().records).toHaveLength(0);
        expect.soft(toast.mock.calls[0][0].title).toContain("Previous");
      } finally {
        credentialsRestored();
      }
    }
  );

  /** The file can be unchanged even though a missed renewal retired this editor's client. */
  it.each(["applied", "refused", "rejected"] as const)(
    "waits for the actual editor after a bridge gap before claiming a %s reply",
    async (which) => {
      const { answer, fail } = await pending(applyManifest, true);
      let reject!: (error: Error) => void;
      const verified = new Promise<void>((_, no) => {
        reject = no;
      });
      verifyYamlEdit.mockImplementation(() => verified);
      const update = vi.fn();
      toast.mockReturnValueOnce({ id: "check", update });
      act(() => useClusterStore.setState({ checkingEntries: ["test"] }));
      if (which === "rejected") await fail(new Error("command refused"));
      else
        await answer({
          documents: [
            which === "applied"
              ? submitted("worker")
              : {
                  ...submitted("worker"),
                  revision: null,
                  outcome: {
                    says: "refused",
                    said: "denied",
                    code: "PERMISSION_DENIED",
                  },
                },
          ],
        });
      expect(useYamlEditorStore.getState().applyResult).not.toBeNull();
      await act(async () => useClusterStore.setState({ checkingEntries: [] }));
      await waitFor(() =>
        expect(verifyYamlEdit).toHaveBeenCalledWith("client:test", null)
      );
      expect.soft(useTellMeWhenStore.getState().watches).toHaveLength(0);
      expect.soft(useWriteLog.getState().records).toHaveLength(0);
      expect.soft(update).not.toHaveBeenCalled();
      await act(async () => reject(lost()));
      expect.soft(useTellMeWhenStore.getState().watches).toHaveLength(0);
      expect.soft(useWriteLog.getState().records).toHaveLength(0);
      expect.soft(update).toHaveBeenCalledWith({
        id: "check",
        title: expect.stringContaining("Previous"),
      });
      if (which === "applied") {
        expect(update.mock.lastCall?.[0].id).toBe("check");
        expect(noticeText(update.mock.lastCall?.[0].description)).toContain(
          "No watch was started"
        );
      }
    }
  );

  /** Without a UID and generation the next ready row could be a different object or spec. */
  it("reports a missing rollout identity without guessing which object to follow", async () => {
    const { answer } = await pending(applyManifest, true);
    await answer({ documents: [{ ...submitted("worker"), revision: null }] });
    expect(useTellMeWhenStore.getState().watches).toHaveLength(0);
    expect(noticeText(toast.mock.calls[0][0].description)).toContain(
      "No rollout watch"
    );
  });

  /** Losing the renewal event must not leave the obsolete editor ready for another write. */
  it.each(["dry run", "apply", "document"])(
    "keeps a copyable draft when the current %s loses the editor binding",
    async (step) => {
      getYamlHistory.mockResolvedValueOnce({
        entries: [{ timestamp: 5, temporary: false, label: "Previous" }],
        temporary: false,
      });
      const dry = step === "dry run";
      const { fail, answer } = await pending(
        dry ? dryRunManifest : applyManifest,
        !dry
      );
      if (step === "document") {
        await answer({
          documents: [
            {
              id: "deployment/shop api",
              outcome: {
                says: "refused",
                code: "NOT_CONNECTED",
                said: "editor no longer belongs to this client",
              },
            },
          ],
        });
      } else await fail(lost());
      await screen.findByText(/The connection changed/);
      expect(useYamlEditorStore.getState()).toMatchObject({
        editorId: null,
        openedConnection: null,
        history: [],
        editedContent: EDITED,
        isApplying: false,
        isValidating: false,
        open: true,
      });
      expect(screen.queryByText("Apply Changes?")).toBeNull();
      expect(screen.queryByRole("button", { name: /History/ })).toBeNull();
      expect(
        screen.getByRole("button", { name: "Copy to Clipboard" })
      ).toBeEnabled();
      expect(screen.getByRole("button", { name: "Apply" })).toHaveAttribute(
        "aria-disabled",
        "true"
      );
      expect(screen.getByRole("button", { name: "Validate" })).toBeDisabled();
      expect(applyManifest).toHaveBeenCalledTimes(dry ? 0 : 1);
    }
  );

  /** Two openings can have the same editor id. Only the requesting opening can be detached. */
  it.each(["dry run", "apply"])(
    "leaves a reopened draft alone when the previous %s loses its binding",
    async (step) => {
      const dry = step === "dry run";
      const { fail } = await pending(
        dry ? dryRunManifest : applyManifest,
        !dry
      );
      act(() => useYamlEditorStore.getState().closeEditor());
      getYamlHistory.mockResolvedValueOnce({
        entries: [{ timestamp: 9, temporary: false }],
        temporary: false,
      });
      await reopen();
      await fail(lost());
      expect(useYamlEditorStore.getState()).toMatchObject({
        editorId: "client:test",
        editedContent: "new draft",
        history: [{ timestamp: 9, temporary: false }],
      });
      expect(screen.queryByText(/The connection changed/)).toBeNull();
      expect(screen.getByRole("button", { name: "Validate" })).toBeEnabled();
    }
  );

  /** The backend knows whether both sign-ins refer to the same owner. Re-read only with the live editor's id. */
  it.each(["same", "different"])(
    "refreshes the reopened object's own history after a late success for the %s user",
    async (owner) => {
      const { answer } = await pending(applyManifest, true);
      act(() => {
        useYamlEditorStore.getState().closeEditor();
        credentialsRenewed();
      });
      beginYamlEdit.mockResolvedValueOnce("new-editor");
      getYamlHistory.mockResolvedValueOnce({
        entries: [{ timestamp: 8, temporary: false }],
        temporary: false,
      });
      await reopen();
      const active = [{ timestamp: 8, temporary: false }];
      if (owner === "same") active.unshift({ timestamp: 9, temporary: false });
      getYamlHistory.mockResolvedValueOnce({
        entries: active,
        temporary: false,
      });
      await answer(APPLIED);
      expect(getYamlHistory).toHaveBeenCalledTimes(3);
      expect(getYamlHistory).toHaveBeenLastCalledWith("new-editor", {
        group: "apps",
        kind: "Deployment",
        name: "api",
        namespace: "shop",
      });
      expect(useYamlEditorStore.getState()).toMatchObject({
        editorId: "new-editor",
        editedContent: "new draft",
        history: active,
        applyResult: null,
        appliedContent: null,
      });
    }
  );

  /** Refreshing a different opening must not replace the only place left for the old write's result. */
  it("keeps the previous apply verdict in the toaster and says why the new editor cannot read history", async () => {
    const { answer } = await pending(applyManifest, true);
    act(() => useYamlEditorStore.getState().closeEditor());
    beginYamlEdit.mockResolvedValueOnce("next-owner");
    await reopen();
    getYamlHistory.mockRejectedValueOnce(new Error("owner check unavailable"));
    render(<Toaster />);
    await answer(APPLIED);
    const warning = await screen.findByText(/Could not read the edit history/);
    expect(warning).toHaveTextContent("owner check unavailable");
    expect(screen.getByText("Apply succeeded")).toBeVisible();
    expect(screen.getByText("deployment/shop api applied")).toBeVisible();
    expect(toast).toHaveBeenCalledOnce();
    expect(useYamlEditorStore.getState().editedContent).toBe("new draft");
    expect(screen.queryByTestId("yaml-result")).toBeNull();
  });

  /** While the second GET waits, its first list must not erase the first editor's only verdict. */
  it.each(["history failed", "refused", "unanswered"])(
    "keeps the previous %s verdict while the next editor is still loading",
    async (outcome) => {
      const { answer } = await pending(applyManifest, true);
      const editor = useYamlEditorStore.getState;
      act(() => editor().closeEditor());
      let reject!: (error: Error) => void;
      let finish!: (value: string) => void;
      getYamlHistory.mockReturnValueOnce(
        new Promise((_, no) => {
          reject = no;
        })
      );
      const yaml = new Promise<string>((resolve) => {
        finish = resolve;
      });
      let opening!: Promise<void>;
      await act(async () => {
        opening = editor().openEditor({ ...settings, fetchYaml: () => yaml });
      });
      render(<Toaster />);
      try {
        expect(getYamlHistory).toHaveBeenCalledTimes(2);
        if (outcome === "history failed")
          await answer({ ...APPLIED, history: "failed" });
        else
          await answer({
            documents: [
              {
                id: "deployment/shop api",
                outcome:
                  outcome === "refused"
                    ? {
                        says: "refused",
                        code: "KUBE_API_ERROR",
                        said: "denied",
                      }
                    : { says: "unanswered", said: "no reply" },
              },
            ],
          });
        const title =
          outcome === "history failed"
            ? "Apply succeeded"
            : outcome === "refused"
              ? "Apply failed"
              : "The cluster did not answer";
        expect(screen.getByText(title)).toBeVisible();
        await act(async () => reject(new Error("second history unavailable")));
        expect(editor().isLoading).toBe(true);
        expect(screen.getByText(title)).toBeVisible();
        expect(toast).toHaveBeenCalledOnce();
      } finally {
        await act(async () => {
          finish("kind: ConfigMap\n");
          await opening;
        });
      }
      expect(
        screen.getByText(/Could not read the edit history/)
      ).toHaveTextContent("second history unavailable");
      expect(screen.queryByTestId("yaml-result")).toBeNull();
    }
  );

  /** The initial history request may finish after a write that left no revision to reload. */
  it("keeps the only apply verdict when the initial list fails after a write", async () => {
    let reject!: (error: Error) => void;
    getYamlHistory.mockReturnValueOnce(
      new Promise((_, no) => {
        reject = no;
      })
    );
    const { answer } = await pending(applyManifest, true);
    render(<Toaster />);
    await answer({ ...APPLIED, history: "failed" });
    await act(async () => reject(new Error("could not list revisions")));
    expect(
      screen.getByText(/Could not read the edit history/)
    ).toHaveTextContent("could not list revisions");
    expect(screen.getByText("Apply succeeded")).toBeVisible();
    expect(toast).toHaveBeenCalledOnce();
  });

  /** Losing the history binding cannot cancel a document that already reached the server. */
  it("keeps the write's verdict if the list loses its binding before the reply", async () => {
    let reject!: (error: Error) => void;
    getYamlHistory.mockReturnValueOnce(
      new Promise((_, no) => {
        reject = no;
      })
    );
    const { answer } = await pending(applyManifest, true);
    await act(async () => reject(lost()));
    const editor = useYamlEditorStore.getState;
    expect(editor().editorId).toBeNull();
    expect(editor().isApplying).toBe(true);
    await answer(APPLIED);
    expect(screen.getByTestId("yaml-result")).toHaveAttribute(
      "data-verdict",
      "ok"
    );
    expect(editor().isApplying).toBe(false);
    expect(editor().editedContent).toBe(EDITED);
    expect(getYamlHistory).toHaveBeenCalledOnce();
    expect(toast).toHaveBeenCalledOnce();
  });

  /** A missed renewal during a write must be checked even when nothing went into history. */
  it.each(["403", "503", "exception", "history unavailable", "stored"])(
    "keeps the actual %s result but blocks the old client until verification",
    async (outcome) => {
      getYamlHistory.mockResolvedValueOnce({
        entries: [{ timestamp: 8, temporary: false }],
        temporary: false,
      });
      const { answer, fail } = await pending(applyManifest, true);
      const editor = useYamlEditorStore.getState;
      let reject!: (error: Error) => void;
      verifyYamlEdit.mockReturnValueOnce(
        new Promise<void>((_, no) => {
          reject = no;
        })
      );
      act(() => {
        useClusterStore.setState({ checkingEntries: ["test"] });
        useClusterStore.setState({ checkingEntries: [] });
      });
      expect(editor().isApplying).toBe(true);
      if (outcome === "exception") await fail(new Error("request rejected"));
      else if (outcome === "403" || outcome === "503") {
        await answer({
          documents: [
            {
              id: "deployment/shop api",
              outcome:
                outcome === "403"
                  ? { says: "refused", code: "KUBE_API_ERROR", said: "denied" }
                  : { says: "unanswered", said: "no answer" },
            },
          ],
        });
      } else {
        await answer({
          ...APPLIED,
          history: outcome === "stored" ? "saved" : "failed",
        });
      }
      const verdict =
        outcome === "503"
          ? "unanswered"
          : outcome === "403" || outcome === "exception"
            ? "failed"
            : "ok";
      expect(screen.getByTestId("yaml-result")).toHaveAttribute(
        "data-verdict",
        verdict
      );
      expect(verifyYamlEdit).toHaveBeenCalledExactlyOnceWith(
        "client:test",
        null
      );
      expect(getYamlHistory).toHaveBeenCalledOnce();
      expect(screen.queryByRole("button", { name: /History/ })).toBeNull();
      expect(screen.getByRole("button", { name: "Apply" })).toHaveAttribute(
        "aria-disabled",
        "true"
      );
      expect(screen.getByRole("button", { name: "Validate" })).toBeDisabled();
      const count = toast.mock.calls.length;
      await act(async () => reject(lost()));
      expect(editor().editorId).toBeNull();
      expect(editor().open).toBe(true);
      expect(editor().editedContent).toBe(EDITED);
      expect(screen.getByTestId("yaml-result")).toHaveAttribute(
        "data-verdict",
        verdict
      );
      expect(
        screen.getByRole("button", { name: "Copy to Clipboard" })
      ).toBeEnabled();
      expect(toast).toHaveBeenCalledTimes(count);
    }
  );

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
        .soft(applyManifest)
        .toHaveBeenCalledExactlyOnceWith(EDITED, "shop", {
          via: "editor",
          id: "client:test",
        });
      expect.soft(getYamlHistory).toHaveBeenCalledTimes(2);
      expect.soft(getYamlHistory).toHaveBeenLastCalledWith("client:test", {
        group: "apps",
        kind: "Deployment",
        namespace: "shop",
        name: "api",
      });
      if (when !== "unrelated") {
        expect(verifyYamlEdit).toHaveBeenCalledExactlyOnceWith(
          "client:test",
          null
        );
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
        expect(getYamlHistory).toHaveBeenCalledTimes(1);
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
      expect(getYamlHistory).toHaveBeenCalledTimes(2);
    }
  );

  /** A closed toast can never be corrected by a later kubeconfig answer. */
  it.each(["applied", "rejected", "unanswered"] as const)(
    "qualifies the %s notice before confirmation and corrects it for the original client",
    async (result) => {
      const { answer, fail } = await pending(applyManifest, true);
      const update = vi.fn();
      toast.mockReturnValueOnce({ id: "pending", update });
      const expected = {
        applied: "Apply succeeded",
        rejected: "Apply failed",
        unanswered: "The cluster did not answer",
      }[result];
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
          .toBe(`Cluster unconfirmed · ${expected}`);
        expect(update).not.toHaveBeenCalled();
      } finally {
        await act(async () =>
          useClusterStore.setState({ checkingEntries: [] })
        );
      }
      expect(toast).toHaveBeenCalledOnce();
      expect(update).toHaveBeenCalledExactlyOnceWith({
        id: "pending",
        title: expected,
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
      expect(getYamlHistory).toHaveBeenCalledTimes(1);
    } finally {
      await act(async () => {
        namesRebound({ names: ["test"], checking: false });
        useClusterStore.setState({ checkingEntries: [] });
      });
    }
    expect(getYamlHistory).toHaveBeenCalledTimes(1);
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

  /** A missed change to another context retires approval, not the validation of this same draft. */
  it.each(["early", "late"])(
    "preserves Validate across an unrelated revision caught after a bridge gap, %s",
    async (when) => {
      const { answer } = await pending(validateManifest, false);
      const valid = {
        success: true,
        stdout: "validated untouched draft",
        stderr: "",
        exit_code: 0,
      };
      if (when === "early") await answer(valid);
      act(() => {
        useClusterStore.setState({ checkingEntries: ["test", "dev"] });
        namesRebound({ names: ["test", "dev"], checking: true, missed: true });
        namesRebound({ names: ["dev"], checking: false });
      });
      await act(async () => useClusterStore.setState({ checkingEntries: [] }));
      if (when === "late") await answer(valid);
      expect(verifyYamlEdit).toHaveBeenCalledExactlyOnceWith(
        "client:test",
        null
      );
      expect(useYamlEditorStore.getState().validationResult).toEqual(valid);
      expect(screen.getByTestId("yaml-result")).toHaveTextContent(valid.stdout);
      expect(screen.getByRole("button", { name: "Validate" })).toBeEnabled();
    }
  );

  /** A dropped event pauses new requests but does not change the text that Validate read. */
  it.each(["success", "refusal", "error"] as const)(
    "retains a validation %s on an unchanged draft during a file recheck",
    async (outcome) => {
      const { answer, fail } = await pending(validateManifest, false);
      const editor = useYamlEditorStore.getState;
      act(() => useClusterStore.setState({ checkingEntries: ["test"] }));
      try {
        if (outcome === "error") await fail(new Error("invalid document"));
        else
          await answer({
            success: outcome === "success",
            stdout: outcome === "success" ? "draft valid" : "",
            stderr: outcome === "success" ? "" : "invalid document",
            exit_code: outcome === "success" ? 0 : 1,
          });
        expect(editor().isValidating).toBe(false);
        expect(screen.getByRole("button", { name: /Validate/ })).toBeDisabled();
        expect(editor().validationResult?.success).toBe(outcome === "success");
        expect(screen.getByTestId("yaml-result")).toHaveTextContent(
          outcome === "success" ? "draft valid" : "invalid document"
        );
      } finally {
        await act(async () =>
          useClusterStore.setState({ checkingEntries: [] })
        );
      }
      expect(editor().validationResult?.success).toBe(outcome === "success");
      expect(validateManifest).toHaveBeenCalledOnce();
      expect(screen.getByRole("button", { name: /Validate/ })).toBeEnabled();
    }
  );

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
      expect(getYamlHistory).toHaveBeenCalledTimes(1);
      expect(useWriteLog.getState().records).toHaveLength(0);
      expect(checkAccess).not.toHaveBeenCalled();
      expect(toast.mock.calls.at(-1)?.[0].title).toContain("Previous cluster");
    }
  );

  /** Access to persistent history may have returned between a temporary save and the next list. */
  it.each(["open", "closed", "partial", "partial and closed"])(
    "names the temporary save in the actual apply verdict, %s",
    async (when) => {
      const { answer, user } = await pending(applyManifest, true);
      const closed = when.includes("closed");
      const partial = when.includes("partial");
      if (closed) act(() => useYamlEditorStore.getState().closeEditor());
      else
        getYamlHistory.mockResolvedValueOnce({
          temporary: false,
          entries: [{ timestamp: 8, temporary: true, label: "Applied" }],
        });
      render(<Toaster />);
      await answer({
        history: "temporary",
        documents: partial
          ? [
              ...APPLIED.documents,
              {
                id: "configmap/shop b",
                outcome: {
                  says: "refused",
                  code: "KUBE_API_ERROR",
                  said: "quota",
                },
              },
            ]
          : APPLIED.documents,
      });
      const message = screen.getByText(/saved only for this connection/);
      expect(message).toHaveTextContent("deployment/shop api applied");
      expect(message.parentElement).toHaveTextContent(
        partial ? "Only some documents were applied" : "Apply succeeded"
      );
      if (partial)
        expect(message).toHaveTextContent("configmap/shop b refused: quota");
      expect(toast).toHaveBeenCalledOnce();
      expect(getYamlHistory).toHaveBeenCalledTimes(closed ? 1 : 2);
      if (!closed) {
        expect(screen.queryByText(/Saved history is unavailable/)).toBeNull();
        await user.click(
          await screen.findByRole("button", { name: /History/ })
        );
        expect(
          await screen.findByRole("menuitem", { name: /This connection only/ })
        ).toBeVisible();
      }
    }
  );

  /** The toaster has one slot. A second notification used to immediately erase the history warning. */
  it.each(["open", "closed", "partial", "partial and closed"])(
    "keeps the history warning with the actual apply verdict, %s",
    async (when) => {
      const { answer } = await pending(applyManifest, true);
      const partial = when.includes("partial");
      const closed = when.includes("closed");
      if (closed) act(() => useYamlEditorStore.getState().closeEditor());
      render(<Toaster />);
      const documents = partial
        ? [
            ...APPLIED.documents,
            {
              id: "configmap/shop b",
              outcome: {
                says: "refused",
                code: "KUBE_API_ERROR",
                said: "quota",
              },
            },
          ]
        : APPLIED.documents;
      await answer({ documents, history: "failed" });
      if (!closed)
        expect(screen.getByTestId("yaml-result")).toHaveAttribute(
          "data-verdict",
          partial ? "failed" : "ok"
        );
      expect(toast).toHaveBeenCalledTimes(1);
      const warning = await screen.findByText(/could not be saved to history/);
      expect(warning).toHaveTextContent("deployment/shop api applied");
      expect(warning.parentElement).toHaveTextContent(
        partial ? "Only some documents were applied" : "Apply succeeded"
      );
      if (partial) {
        expect(warning).toHaveTextContent("configmap/shop b refused: quota");
        expect(warning.parentElement).not.toHaveTextContent("Apply succeeded");
      }
      expect(getYamlHistory).toHaveBeenCalledTimes(1);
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

    expect(applyManifest).toHaveBeenCalledExactlyOnceWith(EDITED, "shop", {
      via: "editor",
      id: "client:test",
    });
    expect(getYamlHistory).toHaveBeenCalledTimes(1);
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
    expect(store.getResourceHistory()).toEqual([]);
    expect(applyManifest.mock.calls[0]).toEqual([
      EDITED,
      "shop",
      { via: "editor", id: "client:test" },
    ]);
    expect(getYamlHistory).toHaveBeenLastCalledWith("client:test", {
      group: "",
      kind: "ConfigMap",
      namespace: "shop",
      name: "settings",
    });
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
      await screen.findByText(
        /Preview unavailable.*dryRun is not supported by this webhook.*diff/
      )
    ).toBeInTheDocument();
    expect(screen.getByTestId("diff")).toBeInTheDocument();
    expect(
      screen.getAllByRole("button", { name: /^Apply$/ }).at(-1)
    ).toBeEnabled();
  });
});

describe("a confirmation opened again over the same buffer", () => {
  /** Equal redacted documents cannot override the API server's configured verdict. */
  it("warns when the server would change a field hidden in both versions", async () => {
    const yaml = "data:\n  server.key: '" + WITHHELD_MARKER + "'\n";
    dryRunManifest.mockResolvedValue({
      documents: [
        {
          id: "configmap/shop key",
          outcome: { says: "configured" },
          live: yaml,
          would: yaml,
        },
      ],
    });
    const user = await openWith(PLAIN);
    await user.click(screen.getByRole("button", { name: /^Apply$/ }));
    const doc = await screen.findByTestId("dry-run-document");
    expect(doc).toHaveTextContent("would change");
    expect(doc).toHaveTextContent("The change is not visible in the preview.");
    expect(screen.queryByTestId("diff")).toBeNull();
  });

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
    expect(dryRunManifest).toHaveBeenCalledWith(PLAIN, "shop", "client:test");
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
  /** A missing live object is no basis for a diff against an empty file. */
  it("compares the two local buffers if neither the live object nor its preview arrived", async () => {
    dryRunManifest.mockResolvedValue({
      documents: [
        {
          id: "deployment/shop api",
          outcome: { says: "unanswered", said: "offline" },
          live: null,
          would: null,
        },
      ],
    });
    const user = await openWith(PLAIN);
    await user.click(screen.getByRole("button", { name: /^Apply$/ }));
    const preview = await screen.findByTestId("dry-run");
    expect(preview).toHaveTextContent("Your edits to the file");
    const diff = screen.getByTestId("diff");
    expect(diff.getAttribute("data-original")).toBe(PLAIN);
    expect(diff.getAttribute("data-modified")).toBe(
      PLAIN.replace("replicas: 2", "replicas: 4")
    );
  });

  /** Each server diff is for one object. The editor's fallback is for the whole file, once. */
  it("never compares one live document with an entire multi-document draft", async () => {
    const original = [
      PLAIN,
      PLAIN,
      PLAIN.replace("name: api", "name: workers"),
    ].join("\n---\n");
    const pending = {
      id: "deployment/shop api",
      outcome: { says: "unanswered", said: "offline" },
      live: "one object",
      would: null,
    };
    dryRunManifest.mockResolvedValue({
      documents: [
        pending,
        pending,
        {
          id: "deployment/shop workers",
          outcome: { says: "configured" },
          live: "old worker",
          would: "new worker",
        },
      ],
    });
    const user = await openWith(original);
    await user.click(screen.getByRole("button", { name: /^Apply$/ }));
    await screen.findByTestId("dry-run");
    expect(screen.getAllByTestId("dry-run-document")).toHaveLength(3);
    const pairs = screen
      .getAllByTestId("diff")
      .map((view) => [
        view.getAttribute("data-original"),
        view.getAttribute("data-modified"),
      ]);
    expect(pairs).toEqual([
      ["old worker", "new worker"],
      [original, original.replace("replicas: 2", "replicas: 4")],
    ]);
  });

  /** Without local edits or a live object the confirmation cannot promise a comparison. */
  it("makes no diff promise when neither an edit nor a live object is available", async () => {
    dryRunManifest.mockResolvedValue({
      documents: [
        {
          id: "deployment/shop api",
          outcome: { says: "unanswered", said: "offline" },
          live: null,
          would: null,
        },
      ],
    });
    const user = await openWith(PLAIN);
    act(() => useYamlEditorStore.getState().resetToOriginal());
    await user.click(screen.getByRole("button", { name: /^Apply$/ }));
    const preview = await screen.findByTestId("dry-run");
    expect(preview).toHaveTextContent("No local edits");
    expect(preview).not.toHaveTextContent("editor's own diff");
    expect(screen.queryByTestId("diff")).toBeNull();
  });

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
    expect(screen.getByTestId("diff")).toHaveAttribute(
      "data-original",
      "spec:\n  replicas: 2\n"
    );
    expect(screen.getByTestId("dry-run")).toHaveTextContent(
      "Draft compared with the current object"
    );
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

/** Checking an ordinary escaped letter in a recursive draft used to take down the editor. */
it("keeps the editor usable after a recursive YAML draft", async () => {
  await renderWithRouter(<YamlEditorDialog />, {
    at: "/c/test",
    route: "/c/$cluster",
  });
  await useYamlEditorStore.getState().openEditor({
    title: "Edit ConfigMap: notes",
    resourceKey: { kind: "ConfigMap", name: "notes", namespace: "shop" },
    fetchYaml: async () =>
      "kind: ConfigMap\nmetadata: {name: notes}\ndata: {note: public}\n",
  });
  const marked =
    "kind: ConfigMap\nmetadata: {name: notes}\nspec: &s {self: *s}\ndata:\n  note: ";
  act(() =>
    useYamlEditorStore.getState().setEditedContent(marked + '"\\u0041"')
  );
  const apply = () => screen.getByRole("button", { name: /^Apply$/ });
  expect(apply()).toBeInTheDocument();
  act(() =>
    useYamlEditorStore
      .getState()
      .setEditedContent(marked + JSON.stringify(WITHHELD_MARKER))
  );
  expect(await screen.findByRole("status")).toHaveTextContent(
    /^Withheld: note\./
  );
  expect(apply()).toHaveAttribute("aria-disabled", "true");
  expect(dryRunManifest).not.toHaveBeenCalled();
  expect(applyManifest).not.toHaveBeenCalled();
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
  /** A local draft needs only the right to read the object, even if a direct session refused PATCH. */
  it("allows a local proxy draft of a readable object after a patch refusal", async () => {
    checkAccess.mockImplementation(marcoReview);
    useClusterStore.setState((s) => ({
      connectedThrough: "direct",
      connectionAttemptId: s.connectionAttemptId + 1,
    }));
    try {
      const read = vi.fn(async () => "data:\n  setting: test\n");
      await renderWithRouter(
        <>
          <YamlEditorAction
            title="ConfigMap"
            fetchYaml={read}
            resourceKey={{
              kind: "ConfigMap",
              name: "checkout-config",
              namespace: "team-checkout",
            }}
          />
          <YamlEditorDialog />
        </>,
        { at: "/c/test", route: "/c/$cluster" }
      );
      const edit = () => screen.getByRole("button", { name: "Edit YAML" });
      await waitFor(() =>
        expect(edit()).toHaveAttribute("aria-disabled", "true")
      );
      act(() =>
        useClusterStore.setState({ connectedThrough: "kubectl_proxy" })
      );
      await waitFor(() =>
        expect(edit()).not.toHaveAttribute("aria-disabled", "true")
      );
      await userEvent.click(edit());
      await waitFor(() => expect(read).toHaveBeenCalledWith(null));
      expect(screen.getByRole("button", { name: "Apply" })).toHaveAttribute(
        "aria-disabled",
        "true"
      );
      expect(applyManifest).not.toHaveBeenCalled();
    } finally {
      useClusterStore.setState({ connectedThrough: null });
      checkAccess.mockReset();
    }
  });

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

  /** Failed query keys are copied to the application log and the status bar. Neither is the editor. */
  it("keeps the draft and the editor identifier out of the preview diagnostics", async () => {
    const client = testQueryClient();
    const draft = PLAIN + "\n# local-note-for-this-editor\n";
    await renderWithRouter(<YamlEditorDialog />, {
      at: "/c/test",
      route: "/c/$cluster",
      client,
    });
    await act(() =>
      useYamlEditorStore.getState().openEditor({
        title: "Edit Deployment",
        resourceKey: { kind: "Deployment", name: "api", namespace: "shop" },
        fetchYaml: async () => PLAIN,
      })
    );
    act(() => useYamlEditorStore.getState().setEditedContent(draft));
    dryRunManifest.mockRejectedValueOnce(new Error("preview unavailable"));
    await userEvent.click(screen.getByRole("button", { name: /^Apply$/ }));
    await waitFor(() =>
      expect(screen.getByTestId("dry-run-standing")).toHaveTextContent(
        "preview unavailable"
      )
    );
    expect(dryRunManifest).toHaveBeenCalledWith(draft, "shop", "client:test");
    const failed = client
      .getQueryCache()
      .getAll()
      .find((q) => q.state.error?.message === "preview unavailable");
    expect(failed).toBeDefined();
    const metadata = JSON.stringify([failed!.queryKey, failed!.queryHash]);
    expect(metadata).not.toContain("local-note-for-this-editor");
    expect(metadata).not.toContain("client:test");
  });

  /** A delayed formatter can replace the buffer between the preview and a click on the old Confirm. */
  it("retires the preview before a different draft can be submitted", async () => {
    const user = await openWith(PLAIN);
    await user.click(screen.getByRole("button", { name: /^Apply$/ }));
    const old = await confirming();
    const next = PLAIN.replace("replicas: 2", "replicas: 8");
    act(() => {
      useYamlEditorStore.getState().setEditedContent(next);
      old.click();
    });
    expect(applyManifest).not.toHaveBeenCalled();
    expect(screen.queryByText("Apply Changes?")).toBeNull();
    await user.click(screen.getByRole("button", { name: /^Apply$/ }));
    await user.click(await confirming());
    expect(dryRunManifest).toHaveBeenLastCalledWith(
      next,
      "shop",
      "client:test"
    );
    expect(applyManifest).toHaveBeenCalledExactlyOnceWith(next, "shop", {
      via: "editor",
      id: "client:test",
    });
  });

  /** A validation names the namespace it checked, which may have changed before the answer. */
  it.each(["ready", "waiting", "rejected", "fixed"] as const)(
    "keeps a %s validation with the namespace it describes",
    async (when) => {
      const before = useClusterStore.getState().currentNamespace;
      const fixed = when === "fixed";
      const manifest = fixed ? PLAIN : PLAIN.replace("  namespace: shop\n", "");
      useClusterStore.setState({ currentNamespace: "shop" });
      let answer!: (result: unknown) => void;
      let reject!: (e: Error) => void;
      validateManifest.mockReturnValueOnce(
        new Promise((ok, fail) => {
          answer = ok;
          reject = fail;
        })
      );
      const dismiss = vi.fn();
      try {
        await renderWithRouter(<YamlEditorDialog />, {
          at: "/c/test",
          route: "/c/$cluster",
        });
        await act(() =>
          useYamlEditorStore.getState().openEditor({
            title: "Edit Deployment",
            resourceKey: {
              kind: "Deployment",
              name: "api",
              namespace: fixed ? "shop" : undefined,
            },
            fetchYaml: async () => manifest,
          })
        );
        await userEvent.click(screen.getByRole("button", { name: /Validate/ }));
        expect(validateManifest).toHaveBeenCalledWith(manifest, "shop");
        const finish = () =>
          act(async () =>
            answer({
              success: true,
              stdout: "deployment/shop api validated",
              stderr: "",
              exit_code: 0,
            })
          );
        if (when === "ready" || fixed) {
          toast.mockReturnValueOnce({ id: "validation", dismiss });
          await finish();
          expect(
            await screen.findByText(/deployment\/shop api validated/)
          ).toBeVisible();
        }
        act(() => useClusterStore.setState({ currentNamespace: "elsewhere" }));
        if (when === "waiting") await finish();
        if (when === "rejected")
          await act(async () => reject(new Error("error in shop")));
        if (fixed) {
          expect(
            screen.getByText(/deployment\/shop api validated/)
          ).toBeVisible();
          expect(dismiss).not.toHaveBeenCalled();
          return;
        }
        expect(useYamlEditorStore.getState().validationResult).toBeNull();
        expect(screen.queryByTestId("yaml-result")).toBeNull();
        if (when === "ready") expect(dismiss).toHaveBeenCalledOnce();
        else expect(toast).not.toHaveBeenCalled();
        validateManifest.mockResolvedValueOnce({
          success: true,
          stdout: "deployment/elsewhere api validated",
          stderr: "",
          exit_code: 0,
        });
        await userEvent.click(screen.getByRole("button", { name: /Validate/ }));
        expect(validateManifest).toHaveBeenLastCalledWith(
          manifest,
          "elsewhere"
        );
        expect(
          await screen.findByText(/deployment\/elsewhere api validated/)
        ).toBeVisible();
      } finally {
        act(() => useClusterStore.setState({ currentNamespace: before }));
      }
    }
  );

  /** A namespace change can retire Validate without erasing a write that already took place. */
  it("keeps an Apply receipt after a change of default namespace", async () => {
    const before = useClusterStore.getState().currentNamespace;
    useClusterStore.setState({ currentNamespace: "shop" });
    try {
      await renderWithRouter(<YamlEditorDialog />, {
        at: "/c/test",
        route: "/c/$cluster",
      });
      await act(() =>
        useYamlEditorStore.getState().openEditor({
          title: "Edit Deployment",
          resourceKey: { kind: "Deployment", name: "api" },
          fetchYaml: async () => PLAIN.replace("  namespace: shop\n", ""),
        })
      );
      await userEvent.click(screen.getByRole("button", { name: "Apply" }));
      await userEvent.click(await confirming());
      await waitFor(() =>
        expect(useYamlEditorStore.getState().applyResult?.verdict).toBe("ok")
      );
      const receipt = useYamlEditorStore.getState().applyResult;
      act(() => useClusterStore.setState({ currentNamespace: "elsewhere" }));
      expect(useYamlEditorStore.getState().applyResult).toBe(receipt);
    } finally {
      act(() => useClusterStore.setState({ currentNamespace: before }));
    }
  });

  /** A document without its own namespace uses the selection that the reader confirmed. */
  it("retires an old default namespace before sending a manifest", async () => {
    const before = useClusterStore.getState().currentNamespace;
    const manifest = PLAIN.replace("  namespace: shop\n", "");
    useClusterStore.setState({ currentNamespace: "shop" });
    try {
      await renderWithRouter(<YamlEditorDialog />, {
        at: "/c/test",
        route: "/c/$cluster",
      });
      await act(() =>
        useYamlEditorStore.getState().openEditor({
          title: "Edit Deployment",
          resourceKey: { kind: "Deployment", name: "api" },
          fetchYaml: async () => manifest,
        })
      );
      await userEvent.click(screen.getByRole("button", { name: /^Apply$/ }));
      const old = await confirming();
      expect(dryRunManifest).toHaveBeenCalledWith(
        manifest,
        "shop",
        "client:test"
      );
      act(() => {
        useClusterStore.setState({ currentNamespace: "elsewhere" });
        old.click();
      });
      expect(applyManifest).not.toHaveBeenCalled();
      expect(screen.queryByText("Apply Changes?")).toBeNull();
    } finally {
      act(() => useClusterStore.setState({ currentNamespace: before }));
    }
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

  /** A file check cannot prove which user is behind a connection. A temporary refusal is reversible. */
  it("does not restore approval or history until the editor check succeeds on explicit retry", async () => {
    getYamlHistory.mockResolvedValueOnce({
      entries: [{ timestamp: 5, temporary: false }],
      temporary: false,
    });
    const user = await openWith(PLAIN, true);
    await user.click(screen.getByRole("button", { name: /^Apply$/ }));
    const confirm = await confirming();
    let reject!: (error: Error) => void;
    verifyYamlEdit.mockReturnValueOnce(
      new Promise<void>((_, no) => {
        reject = no;
      })
    );
    reconnects.mockResolvedValueOnce({ stale: [], revision: 0 });
    act(() => {
      for (const handler of lagListeners) handler(1, 0);
    });
    await waitFor(() => expect(reconnects).toHaveBeenCalledOnce());
    await waitFor(() =>
      expect(verifyYamlEdit).toHaveBeenCalledExactlyOnceWith(
        "client:test",
        null
      )
    );
    expect(confirm).toBeDisabled();
    act(() => confirm.click());
    expect(applyManifest).not.toHaveBeenCalled();
    await act(async () =>
      reject(
        new Error("identity service offline", {
          cause: { code: "NO_ANSWER" },
        })
      )
    );
    expect(screen.queryByText("Apply Changes?")).toBeNull();
    expect(screen.getByText(/identity service offline/)).toBeVisible();
    expect(screen.queryByRole("button", { name: /History/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Apply" })).toHaveAttribute(
      "aria-disabled",
      "true"
    );
    expect(
      screen.getByRole("button", { name: "Copy to Clipboard" })
    ).toBeEnabled();
    expect(getYamlHistory).toHaveBeenCalledOnce();
    let verify!: () => void;
    verifyYamlEdit.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        verify = resolve;
      })
    );
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(screen.getByRole("button", { name: "Validate" })).toBeDisabled();
    getYamlHistory.mockResolvedValueOnce({
      entries: [{ timestamp: 6, temporary: false }],
      temporary: false,
    });
    await act(async () => verify());
    expect(screen.getByRole("button", { name: "Validate" })).toBeEnabled();
    expect(screen.getByRole("button", { name: /History/ })).toBeEnabled();
    expect(getYamlHistory).toHaveBeenCalledTimes(2);
    expect(useYamlEditorStore.getState().getResourceHistory()).toEqual([
      { timestamp: 6, temporary: false },
    ]);
    expect(screen.queryByText(/identity service offline/)).toBeNull();
    expect(verifyYamlEdit).toHaveBeenCalledTimes(2);
    expect(applyManifest).not.toHaveBeenCalled();
    expect(useYamlEditorStore.getState().editedContent).toContain(
      "replicas: 4"
    );
  });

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
