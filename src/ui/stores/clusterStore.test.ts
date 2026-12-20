import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

vi.mock("@/lib/commands", () => ({
  commands: {
    connectCluster: vi.fn(async (context: string) => ({ context })),
    cloudLogin: vi.fn(async (context: string) => ({
      status: "complete",
      info: { context },
    })),
    disconnectCluster: vi.fn(async () => undefined),
    focusCluster: vi.fn(async () => null),
    releaseClusters: vi.fn(async () => []),
    connectionAttempt: vi.fn(async () => null),
    saveClusterPreferences: vi.fn(async () => undefined),
    listContexts: vi.fn(async () => [{ name: "dev" }, { name: "prod" }]),
    getCurrentContext: vi.fn(async () => "dev"),
    beginYamlEdit: vi.fn(async (context: string) => "client:" + context),
    getYamlHistory: vi.fn(async () => ({ entries: [], temporary: false })),
    getClusterPreferences: vi.fn(async () => ({
      lastContext: "prod",
      namespaces: {},
      scopes: {},
    })),
  },
}));

import { commands } from "@/lib/commands";
import { useYamlEditorStore } from "./yamlEditorStore";
import {
  credentialsExpired,
  credentialsRestored,
  readExpiredCredentials,
} from "@/lib/credentials";
import { keptByName, namesRebound } from "@/lib/kept-by-name";
import { inFlightOnce } from "@/lib/in-flight";
import { recordWriteFailure, useWriteLog } from "./writeLogStore";
import { commandOrigin, fromCommand } from "@/lib/command-origin";
import { SCOPE_LIMIT } from "@/lib/namespace-scope";
import { currentConnection } from "@/lib/refusals";
import type { ClusterInfo, ContextInfo } from "@/generated/types";
import {
  hasSession,
  scopeFor,
  subscribeToReleases,
  useClusterStore,
  wayBackTo,
} from "./clusterStore";
import { holdClusters } from "./heldClusters";
import { useClusterRecencyStore } from "./clusterRecencyStore";
import { entriesOf, entryOf, named } from "@/lib/named";

const saveClusterPreferences = vi.mocked(commands.saveClusterPreferences);

const state = () => useClusterStore.getState();

beforeEach(() => {
  saveClusterPreferences.mockClear();
  useClusterStore.setState({
    currentContext: "prod-eu",
    currentNamespace: "",
    namespaceScope: [],
  });
});

describe("ending an interactive sign-in", () => {
  /** Escape and a cancelled cloud login both leave a retry, never a broken-cluster badge. */
  it.each(["plugin", "cloud"] as const)(
    "keeps a cancelled %s attempt out of the failure list",
    async (via) => {
      const previous = state();
      try {
        useClusterStore.setState({
          failures: named({ prod: { kind: "signIn", error: "old failure" } }),
        });
        if (via === "plugin") {
          vi.mocked(commands.connectCluster).mockRejectedValueOnce(
            new Error("cancelled")
          );
          vi.mocked(commands.connectionAttempt).mockResolvedValueOnce({
            context: "prod",
            at: "2026-12-19T13:00:00Z",
            direct: {
              state: "failed",
              error: "cancelled",
              failure: "signInCancelled",
            },
            proxy: { state: "notTried" },
          });
          await state().connect("prod");
        } else {
          vi.mocked(commands.cloudLogin).mockResolvedValueOnce({
            status: "cancelled",
          });
          await state().connect("prod", {
            login: {
              provider: "google",
              configuration: null,
              identity: null,
              binding: "dev",
              project: null,
            },
          });
        }
        expect(state().loginError).toBe("loginCancelled");
        expect(state().errorContext).toBe("prod");
        expect(state().isAuthenticating).toBe(false);
        expect(state().isConnected).toBe(false);
        expect(entryOf(state().failures, "prod")).toBeUndefined();
      } finally {
        useClusterStore.setState(previous);
      }
    }
  );
});

describe("a confirmed release of inactive sessions", () => {
  /** An early disconnect or a late release answer must not move a live drain to a past session. */
  it("only notifies owners of the latest successful release and keeps held sessions", async () => {
    const seen: string[][] = [];
    const off = subscribeToReleases((live) => seen.push([...live]));
    const earlier = gate();
    const release = vi.mocked(commands.releaseClusters);
    try {
      release.mockImplementationOnce(async () => {
        await earlier.promise;
        return [];
      });
      const delayed = state().release();
      release.mockRejectedValueOnce(new Error("cannot check"));
      await state().release();
      expect(seen).toEqual([]);
      release.mockResolvedValueOnce(["held"]);
      await state().release();
      earlier.open();
      await delayed;
      expect(seen).toEqual([["held"]]);
      release.mockResolvedValueOnce([]);
      await state().release();
      expect(seen).toEqual([["held"], []]);
    } finally {
      earlier.open();
      off();
    }
  });
});

describe("a connection that lands before the file notice", () => {
  /** A delayed file check now finds the replacement already current and has nothing left to release. */
  it.each([false, true])(
    "retires the original writes and reads before the new client can use the name, missed notice %s",
    async (missed) => {
      const context = missed ? "late-recheck" : "late-notice";
      const connect = async (session_id: string) => {
        vi.mocked(commands.connectCluster).mockResolvedValueOnce({
          context,
          session_id,
        } as ClusterInfo);
        await state().connect(context);
      };
      useWriteLog.setState({ records: [] });
      await connect("first");
      const old = commandOrigin();
      const pending = gate();
      let count = 0;
      const read = inFlightOnce(async () => {
        const request = ++count;
        await pending.promise;
        return request;
      });
      const first = read();
      recordWriteFailure("first", new Error("first failed"));
      expect(useWriteLog.getState().records.map((r) => r.title)).toEqual([
        "first",
      ]);
      await state().disconnect();
      await connect("replacement");
      recordWriteFailure("replacement", new Error("new failure"));
      recordWriteFailure("late", fromCommand(new Error("late refusal"), old));
      const second = read();
      namesRebound({ names: [context], checking: true, missed });
      await state().entriesChanged([]);
      expect.soft(read()).toBe(second);
      expect
        .soft(useWriteLog.getState().records.map((r) => r.title))
        .toEqual(["replacement"]);
      pending.open();
      expect(await Promise.all([first, second])).toEqual([1, 2]);
      useWriteLog.setState({ records: [] });
    }
  );

  /** Focusing a live tab is not a reconnect. */
  it("keeps a write with the session when a second tab returns to it", async () => {
    const context = "return-to-tab";
    const info = { context, session_id: "same" } as ClusterInfo;
    vi.mocked(commands.connectCluster).mockResolvedValueOnce(info);
    await state().connect(context);
    recordWriteFailure("held write", new Error("refused"));
    await state().connect("other");
    useClusterStore.setState({ live: [context, "other"] });
    vi.mocked(commands.focusCluster).mockResolvedValueOnce(info);
    await state().connect(context);
    expect(state().sessionId).toBe("same");
    expect(useWriteLog.getState().records[0]?.title).toBe("held write");
    useWriteLog.setState({ records: [] });
  });
});

describe("what the window is scoped to", () => {
  it("derives the wire value from the selection", async () => {
    await state().setNamespaceScope(["web"]);
    expect(state().currentNamespace).toBe("web");

    // Several has no single namespace to ask for, so the lists read the
    // cluster and narrow afterwards.
    await state().setNamespaceScope(["web", "api"]);
    expect(state().currentNamespace).toBe("");
  });

  it("drops empties and duplicates rather than passing them on", async () => {
    await state().setNamespaceScope(["web", "", "web", "api"]);
    expect(state().namespaceScope).toEqual(["web", "api"]);
  });

  /**
   * Would take the ceiling off what a scope makes more expensive: the
   * overview reads every selected namespace every ten seconds, the events
   * feed asks each one every second, and this is the one place that number
   * is bounded.
   */
  it("never watches more namespaces than it can answer for", async () => {
    await state().setNamespaceScope(
      Array.from({ length: SCOPE_LIMIT + 4 }, (_, i) => `ns-${i}`)
    );
    expect(state().namespaceScope).toHaveLength(SCOPE_LIMIT);
    expect(state().namespaceScope[0]).toBe("ns-0");
  });
});

describe("moving between clusters", () => {
  const login = {
    binding: "original",
    provider: "google",
    identity: "ops@example.org",
    configuration: "work",
    project: null,
  } as const;

  const signedIn = {
    status: "complete",
    info: {
      context: "prod-eu",
      connected_through: "kubectl_proxy",
    } as ClusterInfo,
  } as const;

  /** A second connect would throw away the profile used for the browser sign-in. */
  it("keeps the session opened by the browser flow without connecting twice", async () => {
    const pending = gate();
    vi.mocked(commands.cloudLogin)
      .mockClear()
      .mockReturnValueOnce(pending.promise.then(() => signedIn));
    vi.mocked(commands.connectCluster).mockClear();
    useClusterStore.setState({
      pendingContext: "prod-eu",
      isAuthenticating: true,
    });
    const first = state().connect("prod-eu", { login });
    const second = state().connect("prod-eu", { login });
    expect(commands.cloudLogin).toHaveBeenCalledExactlyOnceWith(
      "prod-eu",
      login,
      false
    );
    expect(commands.connectCluster).not.toHaveBeenCalled();
    pending.open();
    await Promise.all([first, second]);
    expect(commands.connectCluster).not.toHaveBeenCalled();
    expect(state().connectedThrough).toBe("kubectl_proxy");
    expect(state().pendingLogin).toBeNull();
    expect(state().isConnected).toBe(true);
  });

  it("uses the checked profile without opening the browser again", async () => {
    vi.mocked(commands.cloudLogin).mockClear().mockResolvedValueOnce(signedIn);
    vi.mocked(commands.connectCluster).mockClear();
    const profile = {
      ...login,
      provider: "awsSso",
      identity: "ops",
      configuration: null,
    } as const;
    const connecting = state().connect("prod-eu", {
      login: profile,
      alreadySignedIn: true,
    });
    expect(state().pendingLogin).toEqual({
      target: profile,
      alreadySignedIn: true,
    });
    const second = state().connect("prod-eu", {
      login: profile,
      alreadySignedIn: true,
    });
    await Promise.all([connecting, second]);
    expect(state().pendingLogin).toBeNull();
    expect(commands.cloudLogin).toHaveBeenCalledExactlyOnceWith(
      "prod-eu",
      profile,
      true
    );
    expect(commands.connectCluster).not.toHaveBeenCalled();
    expect(state().isConnected).toBe(true);
  });

  /** A late browser answer must not take the reader back to the old cluster. */
  it("ignores cloud login after a disconnect", async () => {
    const pending = gate();
    vi.mocked(commands.cloudLogin).mockReturnValueOnce(
      pending.promise.then(() => signedIn)
    );
    vi.mocked(commands.connectCluster).mockClear();
    const moving = state().connect("prod-eu", { login });
    await state().disconnect();
    pending.open();
    await moving;
    expect(commands.connectCluster).not.toHaveBeenCalled();
  });

  /** The name is the same but a successful sign-in was for the entry that went away. */
  it.each(["during", "after"])(
    "ignores a cloud sign-in that answers %s the kubeconfig re-read",
    async (when) => {
      const browser = gate();
      const reread = gate();
      const info = { ...signedIn.info, context: "prod" };
      vi.mocked(commands.cloudLogin)
        .mockClear()
        .mockReturnValueOnce(
          browser.promise.then(() => ({ ...signedIn, info }))
        );
      vi.mocked(commands.connectCluster).mockClear();
      vi.mocked(commands.disconnectCluster).mockClear();
      const first = state().connect("prod", { login });
      await state().entriesChanged(["dev"]);
      expect(state().pendingLogin?.target).toEqual(login);
      expect(commands.disconnectCluster).not.toHaveBeenCalledWith("prod");

      vi.mocked(commands.listContexts).mockReturnValueOnce(
        reread.promise.then(() => [{ name: "prod" } as ContextInfo])
      );
      const changed = state().entriesChanged(["prod"]);
      if (when === "after") {
        reread.open();
        await changed;
      }
      browser.open();
      await first;
      if (when === "during") {
        const connected = hasSession(state());
        reread.open();
        await changed;
        expect(connected).toBe(false);
      }
      expect(commands.disconnectCluster).not.toHaveBeenCalledWith("prod");
      expect(commands.connectCluster).toHaveBeenCalledExactlyOnceWith("prod");
      expect(commands.cloudLogin).toHaveBeenCalledOnce();
      expect(saveClusterPreferences).toHaveBeenCalledOnce();
      expect(state().isConnected).toBe(true);
      expect(state().connectedThrough).not.toBe("kubectl_proxy");
      expect(state().pendingLogin).toBeNull();
    }
  );

  /** A delayed focus can bring back the old cluster before the replacement is read. */
  it("reconnects a changed entry while switching back to a held tab", async () => {
    const focus = gate();
    vi.mocked(commands.focusCluster).mockReturnValueOnce(
      focus.promise.then(() => ({ ...signedIn.info, context: "prod" }))
    );
    vi.mocked(commands.connectCluster).mockClear();
    useClusterStore.setState({ currentContext: "dev", live: ["dev", "prod"] });
    const switching = state().connect("prod");
    await state().entriesChanged(["prod"]);
    focus.open();
    await switching;
    expect(commands.connectCluster).toHaveBeenCalledExactlyOnceWith("prod");
    expect(state().currentContext).toBe("prod");
    expect(state().connectedThrough).not.toBe("kubectl_proxy");
    expect(state().isConnected).toBe(true);
  });

  /**
   * Reported from a shop with six clusters and rights to a couple of
   * namespaces in each: switching cleared the selection every time, so the
   * same two or three namespaces were picked again on every move.
   */
  it("restores what that cluster was last left on", async () => {
    useClusterStore.setState({
      savedScopes: named({ "prod-eu": ["web"], "prod-us": ["api", "jobs"] }),
      currentContext: "prod-eu",
      namespaceScope: ["web"],
      currentNamespace: "web",
    });

    await state().switchContext("prod-us");

    expect(state().namespaceScope).toEqual(["api", "jobs"]);
    // Two namespaces have no single wire value; the selection is the truth.
    expect(state().currentNamespace).toBe("");
  });

  it("gives the whole cluster to one it has never been asked about", async () => {
    useClusterStore.setState({
      savedScopes: named({ "prod-eu": ["web"] }),
      currentContext: "prod-eu",
      namespaceScope: ["web"],
      currentNamespace: "web",
    });

    await state().switchContext("staging");

    expect(state().namespaceScope).toEqual([]);
    expect(state().currentNamespace).toBe("");
  });

  /** After a disconnect there is no current context, and the scope left
   *  behind belonged to the last cluster: connecting elsewhere kept it, and
   *  the new cluster opened filtered to a namespace it does not have. */
  it("does not carry the last cluster's scope across a disconnect", async () => {
    useClusterStore.setState({
      savedScopes: named({ "prod-eu": ["web"] }),
      currentContext: null,
      namespaceScope: ["web"],
      currentNamespace: "web",
    });

    await state().connect("staging");

    expect(state().namespaceScope).toEqual([]);
  });

  /**
   * A Role that reads one namespace cannot read "All namespaces", and the
   * kubeconfig already says which one it is. Fails if a cluster with nothing
   * stored stops opening on its context's namespace.
   */
  it("opens a cluster on its kubeconfig namespace when nothing is stored", async () => {
    useClusterStore.setState({
      contexts: [
        { name: "marco", namespace: "team-checkout" },
      ] as unknown as ContextInfo[],
      savedScopes: named({}),
      currentContext: null,
      namespaceScope: [],
    });

    await state().connect("marco");

    expect(state().namespaceScope).toEqual(["team-checkout"]);
    expect(state().currentNamespace).toBe("team-checkout");
  });

  /** Fails if the kubeconfig overrules a scope the reader chose there. */
  it("keeps a stored choice over the kubeconfig namespace", async () => {
    useClusterStore.setState({
      contexts: [
        { name: "marco", namespace: "team-checkout" },
      ] as unknown as ContextInfo[],
      savedScopes: named({ marco: [] }),
      currentContext: null,
      namespaceScope: [],
    });

    await state().connect("marco");

    expect(state().namespaceScope).toEqual([]);
  });

  /** Switching to the cluster already open changes nothing. */
  it("leaves the scope alone when the context has not moved", async () => {
    useClusterStore.setState({
      savedScopes: named({ "prod-eu": ["something", "else"] }),
      currentContext: "prod-eu",
      namespaceScope: ["web", "api"],
      currentNamespace: "",
    });

    await state().switchContext("prod-eu");

    expect(state().namespaceScope).toEqual(["web", "api"]);
  });
});

describe("what is written to disk", () => {
  /**
   * Would break every screen of a build that does not have this feature.
   * `ClusterPreferences.namespaces` is one string per context and older
   * builds read it straight into `currentNamespace`; handed `"web,api"` they
   * would ask for a namespace that does not exist and show nothing anywhere,
   * without ever saying why.
   */
  it("saves a namespace an older build can still ask for", async () => {
    await state().setNamespaceScope(["web", "api"]);
    expect(saveClusterPreferences).toHaveBeenCalledWith(null, "prod-eu", "", [
      "web",
      "api",
    ]);

    await state().setNamespaceScope(["web"]);
    expect(saveClusterPreferences).toHaveBeenLastCalledWith(
      null,
      "prod-eu",
      "web",
      ["web"]
    );
  });

  /**
   * The whole selection rides in its own field, so the wire value stays the
   * single namespace an older build knows how to ask for while this one
   * keeps all of it.
   */
  it("keeps the whole selection beside the one an older build reads", async () => {
    await state().setNamespaceScope(["web", "api", "jobs"]);
    const [, , wire, scope] = saveClusterPreferences.mock.lastCall!;
    expect(wire).toBe("");
    expect(scope).toEqual(["web", "api", "jobs"]);
  });

  it("writes nothing while no cluster owns the scope", async () => {
    useClusterStore.setState({ currentContext: null });
    await state().setNamespaceScope(["web"]);
    expect(saveClusterPreferences).not.toHaveBeenCalled();
  });
});

/**
 * The refusal flag is raised at the commands choke point; the only thing
 * that may lower it is a session the cluster actually accepted. "Sign in
 * again" reconnects to the *same* context, so clearing must ride on the
 * connect that worked — the context-change effect never fires for it, and
 * the reader was left staring at the banner over a healthy session.
 */
describe("an expired session and the reconnect", () => {
  beforeEach(() => credentialsRestored());

  it("clears the refusal when the same context connects again", async () => {
    credentialsExpired("Unauthorized", currentConnection());
    await state().connect("prod-eu");
    expect(readExpiredCredentials()).toBeNull();
    expect(state().isConnected).toBe(true);
  });

  it("keeps the refusal when the reconnect fails too", async () => {
    credentialsExpired("Unauthorized", currentConnection());
    vi.mocked(commands.connectCluster).mockRejectedValueOnce(
      new Error("still refused")
    );
    await state().connect("prod-eu");
    expect(readExpiredCredentials()).not.toBeNull();
    expect(state().isConnected).toBe(false);
  });
});

describe("a kubeconfig entry that changed on disk", () => {
  /**
   * `kind delete` and `kind create` rewrote the connected context's server,
   * CA and certificate. Fails if the window goes on dialling the old address
   * until a restart, keeps a held cluster built from the old entry, or
   * connects again a cluster whose entry did not move.
   */
  it("connects the cluster on screen again and lets go of a held one", async () => {
    const connect = vi.mocked(commands.connectCluster);
    const disconnect = vi.mocked(commands.disconnectCluster);
    vi.mocked(commands.releaseClusters).mockResolvedValue(["prod", "dev"]);
    await state().connect("prod");
    await vi.waitFor(() => expect(state().live).toEqual(["prod", "dev"]));
    useClusterStore.setState({ wayBack: "dev" });
    connect.mockClear();
    disconnect.mockClear();

    await state().entriesChanged(["dev"]);
    expect(connect).not.toHaveBeenCalled();
    expect(disconnect).not.toHaveBeenCalled();
    expect(state().wayBack).toBeNull();
    expect(state().live).toEqual(["prod"]);

    await state().entriesChanged(["prod"]);
    expect(connect.mock.calls.map(([name]) => name)).toEqual(["prod"]);
    expect(state().isConnected).toBe(true);
    vi.mocked(commands.releaseClusters).mockResolvedValue([]);
  });
});

describe("a context added to the kubeconfig", () => {
  /**
   * A context added, none changed: the list is read again and nothing else
   * moves. Fails if what the window keeps under every name is let go, or a
   * cluster is connected again, for a context someone added.
   */
  it("reads the list again and keeps what is kept by name", async () => {
    const list = vi.mocked(commands.listContexts);
    const connect = vi.mocked(commands.connectCluster);
    list.mockClear();
    connect.mockClear();
    let forgotten = 0;
    const release = keptByName(() => {
      forgotten += 1;
    });
    await state().entriesChanged([]);
    release();
    expect(list).toHaveBeenCalled();
    expect(forgotten).toBe(0);
    expect(connect).not.toHaveBeenCalled();
  });
});

describe("a changed kubeconfig entry while the reader moves", () => {
  /**
   * Reading the changed contexts takes a moment, and the reader connects
   * to another meanwhile. Fails if the window is then sent back to the
   * cluster it showed when the file changed, or the one the reader went to
   * is disconnected as a held one.
   */
  it("follows the reader to the cluster it went to", async () => {
    const connect = vi.mocked(commands.connectCluster);
    const disconnect = vi.mocked(commands.disconnectCluster);
    vi.mocked(commands.releaseClusters).mockResolvedValue(["prod", "dev"]);
    await state().connect("prod");
    await vi.waitFor(() => expect(state().live).toEqual(["prod", "dev"]));
    connect.mockClear();
    disconnect.mockClear();
    vi.mocked(commands.listContexts).mockImplementationOnce(async () => {
      await state().connect("stage");
      return [{ name: "stage" }, { name: "prod" }] as ContextInfo[];
    });

    await state().entriesChanged(["prod", "dev"]);
    expect(connect.mock.calls.map(([name]) => name)).toEqual(["stage"]);
    expect(state().currentContext).toBe("stage");
    vi.mocked(commands.releaseClusters).mockResolvedValue([]);
  });

  /**
   * Every held entry changed, and the reader picks the second held one
   * while the new list is still being read. Fails if that switch focuses the
   * client the old entry built, which then is skipped as the reader's own
   * and kept: the window goes on reading the cluster that is gone.
   */
  it("connects afresh a changed held cluster the reader goes to meanwhile", async () => {
    const connect = vi.mocked(commands.connectCluster);
    const focus = vi.mocked(commands.focusCluster);
    const disconnect = vi.mocked(commands.disconnectCluster);
    vi.mocked(commands.releaseClusters).mockResolvedValue([
      "prod",
      "dev",
      "stage",
    ]);
    await state().connect("prod");
    await vi.waitFor(() =>
      expect(state().live).toEqual(["prod", "dev", "stage"])
    );
    connect.mockClear();
    focus.mockClear();
    disconnect.mockClear();
    vi.mocked(commands.listContexts).mockImplementationOnce(async () => {
      await state().connect("stage");
      return [{ name: "stage" }, { name: "prod" }] as ContextInfo[];
    });

    await state().entriesChanged(["prod", "dev", "stage"]);
    expect(focus).not.toHaveBeenCalledWith("stage");
    expect(connect.mock.calls.map(([name]) => name)).toEqual(["stage"]);
    expect(disconnect).not.toHaveBeenCalled();
    expect(state().currentContext).toBe("stage");
    vi.mocked(commands.releaseClusters).mockResolvedValue([]);
  });
});

describe("a connect that failed", () => {
  /**
   * The field is read by the cluster door, its toast and the alert panel.
   * Kept with the command in front, two of them printed
   * "Tauri command 'connectCluster' failed:" over the server's words.
   */
  it("keeps the server's words without the command in front", async () => {
    vi.mocked(commands.connectCluster).mockRejectedValueOnce(
      new Error(
        "Tauri command 'connectCluster' failed: exec plugin: aws-iam-authenticator not found"
      )
    );
    await state().connect("prod-eu");
    expect(state().error).toBe("exec plugin: aws-iam-authenticator not found");
  });

  /** The same field, set by an unreadable kubeconfig. */
  it("keeps the server's words when the contexts could not be read", async () => {
    vi.mocked(commands.listContexts).mockRejectedValueOnce(
      new Error("Tauri command 'listContexts' failed: kubeconfig: bad yaml")
    );
    await state().loadContexts();
    expect(state().error).toBe("kubeconfig: bad yaml");
  });
});

describe("restoring the last cluster on launch", () => {
  beforeEach(() => {
    vi.mocked(commands.connectCluster).mockClear();
    useClusterStore.setState({
      contextsKnown: false,
      lastContext: null,
      currentContext: null,
      connectionAttemptId: 0,
      pendingContext: null,
      isAuthenticating: false,
    });
  });

  /**
   * The address is the only thing that connects. A store that still
   * connected on launch would race the cluster the address names, and a
   * deep link would open under the saved cluster's name.
   */
  it("remembers the saved cluster for the front door and connects to nothing", async () => {
    await state().loadContexts();
    expect(state().lastContext).toBe("prod");
    expect(state().contextsKnown).toBe(true);
    expect(vi.mocked(commands.connectCluster)).not.toHaveBeenCalled();
  });

  async function loadWithDelayedPreferences() {
    const reading = gate();
    const reply = gate();
    vi.mocked(commands.getClusterPreferences).mockImplementationOnce(
      async () => {
        reading.open();
        await reply.promise;
        return {
          lastContext: "prod",
          namespaces: {},
          scopes: { prod: ["shop"] },
        };
      }
    );
    const loading = state().loadContexts();
    await reading.promise;
    return () => {
      reply.open();
      return loading;
    };
  }

  /** A watch update can arrive while a manual reload is still reading preferences. */
  it("keeps a context added by a newer kubeconfig read when the old preferences arrive", async () => {
    vi.mocked(commands.listContexts).mockResolvedValueOnce([
      { name: "prod" } as ContextInfo,
    ]);
    const finish = await loadWithDelayedPreferences();
    await state().loadContexts();
    expect(state().contexts.map((entry) => entry.name)).toEqual([
      "dev",
      "prod",
    ]);
    await finish();
    expect(state().contexts.map((entry) => entry.name)).toEqual([
      "dev",
      "prod",
    ]);
  });

  /** A superseded failure must not replace the error of the active connection. */
  it("drops a stale kubeconfig error after the next read succeeds", async () => {
    const pending = gate();
    vi.mocked(commands.listContexts).mockImplementationOnce(async () => {
      await pending.promise;
      throw new Error("old file");
    });
    const old = state().loadContexts();
    await state().loadContexts();
    pending.open();
    await old;
    expect(state().error).toBeNull();
    expect(state().contextsKnown).toBe(true);
  });

  /** A delayed preference read belongs to the launch, never to the cluster opened since. */
  it("keeps the scope of the cluster opened while preferences were being read", async () => {
    useClusterStore.setState({
      savedScopes: named({ dev: ["ops"] }),
      live: [],
    });
    const finish = await loadWithDelayedPreferences();
    await state().connect("dev");
    await finish();
    expect(state().currentContext).toBe("dev");
    expect(state().namespaceScope).toEqual(["ops"]);
    expect(state().currentNamespace).toBe("ops");
    expect(entryOf(state().savedScopes, "dev")).toEqual(["ops"]);
    expect(entryOf(state().savedScopes, "prod")).toEqual(["shop"]);
  });

  /** A late launch answer could send the front door straight into a cluster just left. */
  it("stays at the front door after disconnecting during the initial read", async () => {
    useClusterStore.setState({ savedScopes: named(), live: [] });
    const finish = await loadWithDelayedPreferences();
    await state().connect("dev");
    await state().disconnect();
    await finish();
    expect(state().currentContext).toBeNull();
    expect(state().lastContext).toBeNull();
    expect(state().namespaceScope).toEqual([]);
  });

  /** Reload can race both a namespace choice and an explicit return to all namespaces. */
  it.each([{ scope: ["ops", "monitoring"] }, { scope: [] }])(
    "keeps the newer choice $scope on screen and on the next visit",
    async ({ scope }) => {
      useClusterStore.setState({
        contextsKnown: true,
        currentContext: "prod",
        savedScopes: named({ prod: ["shop"] }),
        namespaceScope: ["shop"],
        currentNamespace: "shop",
      });
      const finish = await loadWithDelayedPreferences();
      await state().setNamespaceScope(scope);
      await finish();
      expect(state().namespaceScope).toEqual(scope);
      expect(state().currentNamespace).toBe("");
      await state().switchContext("dev");
      await state().switchContext("prod");
      expect(state().namespaceScope).toEqual(scope);
    }
  );

  /**
   * An unreadable kubeconfig is not one that lists nothing: the cluster
   * route says "could not read", never "not in your kubeconfig".
   */
  it("does not call the contexts known when they could not be read", async () => {
    useClusterStore.setState({ contextsKnown: false });
    vi.mocked(commands.listContexts).mockRejectedValueOnce(
      new Error("Tauri command 'listContexts' failed: kubeconfig: bad yaml")
    );
    await state().loadContexts();
    expect(state().contextsKnown).toBe(false);
  });

  /** Leaving a cluster on purpose must not bounce the front door straight back to it. */
  it("forgets the last cluster on a deliberate disconnect", async () => {
    await state().loadContexts();
    await state().disconnect();
    expect(state().lastContext).toBeNull();
  });

  /**
   * Reload and Change sit on the front door, and both read the kubeconfig
   * again. That read named the last cluster once more, and the door sent
   * the window into it before drawing its list: the cluster just left, or
   * the current context of the file just picked. Fails if a read after the
   * launch's decides where the door sends the window.
   */
  it("does not send the window back into a cluster when the kubeconfig is read again", async () => {
    useClusterStore.setState({ contextsKnown: false, lastContext: null });
    await state().loadContexts();
    expect(state().lastContext).toBe("prod");
    await state().disconnect();

    await state().loadContexts();

    expect(state().lastContext).toBeNull();
    expect(state().contexts.map((c) => c.name)).toEqual(["dev", "prod"]);
  });

  /** Fails if a launch whose first read failed never learns where to go from the read that worked. */
  it("still names the last cluster when the first read that works is not the first read", async () => {
    useClusterStore.setState({ contextsKnown: false, lastContext: null });
    vi.mocked(commands.listContexts).mockRejectedValueOnce(
      new Error("Tauri command 'listContexts' failed: kubeconfig: bad yaml")
    );
    await state().loadContexts();
    expect(state().lastContext).toBeNull();

    await state().loadContexts();

    expect(state().lastContext).toBe("prod");
  });
});

describe("landing on a different cluster", () => {
  /**
   * The counter is what tells a surface holding a route from the old cluster
   * to let go, so it has to move on exactly the connects that make a route
   * meaningless — and on no others, or every reconnect would throw the
   * reader off the page they were reading.
   */
  it("counts a move to another cluster and not a reconnect to the same one", async () => {
    useClusterStore.setState({
      lastConnected: null,
      contextSwitches: 0,
      currentContext: null,
    });

    await state().connect("dev");
    expect(state().contextSwitches).toBe(0);

    await state().connect("dev");
    expect(state().contextSwitches).toBe(0);

    await state().connect("prod");
    expect(state().contextSwitches).toBe(1);
  });

  /** Disconnecting does not make the next cluster the first one. */
  it("still counts the move when the window was disconnected in between", async () => {
    useClusterStore.setState({
      lastConnected: null,
      contextSwitches: 0,
      currentContext: null,
    });

    await state().connect("dev");
    await state().disconnect();
    await state().connect("prod");

    expect(state().contextSwitches).toBe(1);
  });

  /**
   * A deep link names the cluster and the object together, and arrives by
   * connecting and then navigating. Counting that as a switch would have the
   * tab let go of the very route the link is opening.
   */
  it("does not count a connect that is bringing its own route", async () => {
    useClusterStore.setState({
      lastConnected: null,
      contextSwitches: 0,
      currentContext: null,
    });
    await state().connect("dev");
    await state().connect("prod", { keepRoute: true });

    expect(state().contextSwitches).toBe(0);
  });

  /** A connect that failed left the reader where they were. */
  it("does not count a connect that never landed", async () => {
    useClusterStore.setState({
      lastConnected: null,
      contextSwitches: 0,
      currentContext: null,
    });
    await state().connect("dev");

    vi.mocked(commands.connectCluster).mockRejectedValueOnce(
      new Error("no route to host")
    );
    await state().connect("prod");

    expect(state().contextSwitches).toBe(0);
  });
});

interface Gate {
  promise: Promise<void>;
  open: () => void;
  fail: (error: Error) => void;
}

function gate(): Gate {
  let open!: () => void;
  let fail!: (error: Error) => void;
  const promise = new Promise<void>((resolve, reject) => {
    open = resolve;
    fail = reject;
  });
  return { promise, open, fail };
}

/**
 * The backend as the store sees it: which contexts hold a session, and which
 * one every read goes to. A connect lets go of its own context's session at
 * once and holds one only once it lands; a release never takes the current.
 */
function fakeBackend() {
  const live = new Set<string>();
  const gates = new Map<string, Gate>();
  let current: string | null = null;
  vi.mocked(commands.connectCluster).mockImplementation(async (context) => {
    current = context;
    live.delete(context);
    await gates.get(context)?.promise;
    live.add(context);
    return { context } as ClusterInfo;
  });
  vi.mocked(commands.focusCluster).mockImplementation(async (context) => {
    current = context;
    return context !== null && live.has(context)
      ? ({ context } as ClusterInfo)
      : null;
  });
  vi.mocked(commands.disconnectCluster).mockImplementation(async (context) => {
    live.delete(context);
    if (current === context) current = null;
  });
  vi.mocked(commands.releaseClusters).mockImplementation(async (keep) => {
    for (const name of [...live])
      if (!keep.includes(name) && name !== current) live.delete(name);
    return [...live].sort();
  });
  vi.mocked(commands.connectionAttempt).mockImplementation(async (context) => ({
    context,
    at: "2026-10-12T01:32:06Z",
    direct: {
      state: "failed",
      error: "deadline has elapsed",
      failure: "timeout",
    },
    proxy: { state: "notTried" },
  }));
  return {
    live,
    hold: (context: string) => {
      const held = gate();
      gates.set(context, held);
      return held;
    },
  };
}

/** Lets every pending promise, and the ones they start, settle. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("switching clusters keeps the one left until the new one lands", () => {
  let backend: ReturnType<typeof fakeBackend>;

  beforeEach(async () => {
    vi.clearAllMocks();
    holdClusters(() => []);
    useClusterStore.setState({
      currentContext: null,
      isConnected: false,
      pendingContext: null,
      isAuthenticating: false,
      error: null,
      errorContext: null,
      live: [],
      wayBack: null,
      failures: named({}),
      lastConnected: null,
    });
    backend = fakeBackend();
    await state().connect("acme-staging");
    await settle();
    vi.clearAllMocks();
  });

  afterEach(() => {
    holdClusters(() => []);
    vi.mocked(commands.connectCluster).mockImplementation(
      async (context) => ({ context }) as ClusterInfo
    );
    vi.mocked(commands.focusCluster).mockImplementation(async () => null);
    vi.mocked(commands.disconnectCluster).mockImplementation(
      async () => undefined
    );
    vi.mocked(commands.releaseClusters).mockImplementation(async () => []);
    vi.mocked(commands.connectionAttempt).mockImplementation(async () => null);
  });

  /** A drain authorized before a switch must not inherit another login to a namesake cluster. */
  it("binds the window to the landed session on both connect and focus, and clears it during a switch", async () => {
    vi.mocked(commands.connectCluster).mockResolvedValueOnce({
      context: "ops",
      session_id: "ops-session",
    } as ClusterInfo);
    await state().connect("ops");
    expect.soft(state().sessionId).toBe("ops-session");
    useClusterStore.setState({ live: ["ops", "acme-staging"] });
    vi.mocked(commands.focusCluster).mockResolvedValueOnce({
      context: "acme-staging",
      session_id: "staging-session",
    } as ClusterInfo);
    const focusing = state().connect("acme-staging");
    expect.soft(state().sessionId).toBeNull();
    await focusing;
    expect.soft(state().sessionId).toBe("staging-session");
    await state().disconnect();
    expect(state().sessionId).toBeNull();
  });

  /**
   * Live round 23: Dana on acme-staging tried acme-prod-eu, which is
   * unreachable, and was left with no live cluster at all. Fails if the
   * switch lets go of the cluster it is leaving before the new one answers.
   */
  it("leaves the previous cluster live, current in Settings and a way back, when the switch fails", async () => {
    const prod = backend.hold("acme-prod-eu");
    const switching = state().connect("acme-prod-eu");
    prod.fail(new Error("client error (Connect): deadline has elapsed"));
    await switching;
    await settle();

    expect(commands.disconnectCluster).not.toHaveBeenCalledWith("acme-staging");
    expect([...backend.live]).toEqual(["acme-staging"]);
    expect(state().live).toEqual(["acme-staging"]);
    expect(wayBackTo(state())).toBe("acme-staging");
    expect(state().errorContext).toBe("acme-prod-eu");
  });

  /**
   * Going back must show the cluster's screens at once. Fails if it
   * reconnects, or passes through the connecting state on the way.
   */
  it("goes back to the cluster it kept without connecting or a connecting pause", async () => {
    const prod = backend.hold("acme-prod-eu");
    const switching = state().connect("acme-prod-eu");
    prod.fail(new Error("deadline has elapsed"));
    await switching;
    await settle();
    vi.mocked(commands.connectCluster).mockClear();

    let connecting = false;
    const stop = useClusterStore.subscribe((s) => {
      if (s.isAuthenticating) connecting = true;
    });
    await state().connect("acme-staging", { keepRoute: true });
    stop();

    expect(commands.focusCluster).toHaveBeenCalledWith("acme-staging");
    expect(commands.connectCluster).not.toHaveBeenCalled();
    expect(connecting).toBe(false);
    expect(state().isConnected).toBe(true);
    expect(state().currentContext).toBe("acme-staging");
  });

  /**
   * Live round 25: Back to acme-staging read "not connected" for 0.4 to
   * 3.4 s while the backend turned to it. Fails if any state on the way back
   * says the kept cluster has no session.
   */
  it("says a kept cluster is connected at every step of the way back", async () => {
    const prod = backend.hold("acme-prod-eu");
    const switching = state().connect("acme-prod-eu");
    prod.fail(new Error("deadline has elapsed"));
    await switching;
    await settle();

    const said: boolean[] = [];
    const stop = useClusterStore.subscribe((s) => said.push(hasSession(s)));
    await state().connect("acme-staging", { keepRoute: true });
    stop();

    expect(said.length).toBeGreaterThan(1);
    expect(said).not.toContain(false);
  });

  /** Fails if a session through kubectl reads as the ordinary path while it comes back. */
  it("keeps naming the proxy while a cluster reached through it comes back", async () => {
    holdClusters(() => ["acme-staging", "acme-dev"]);
    vi.mocked(commands.connectCluster).mockImplementationOnce(
      async (context) => {
        backend.live.add(context);
        return { context, connected_through: "kubectl_proxy" } as ClusterInfo;
      }
    );
    await state().connect("acme-dev");
    await state().connect("acme-staging");
    await settle();

    const said: (string | null)[] = [];
    const stop = useClusterStore.subscribe((s) => {
      if (s.currentContext === "acme-dev") said.push(s.connectedThrough);
    });
    vi.mocked(commands.focusCluster).mockImplementationOnce(
      async (context) =>
        ({ context, connected_through: "kubectl_proxy" }) as ClusterInfo
    );
    await state().connect("acme-dev");
    stop();

    expect(said.length).toBeGreaterThan(1);
    expect(new Set(said)).toEqual(new Set(["kubectl_proxy"]));
  });

  /** Fails if a switch that landed leaves the cluster it left connected. */
  it("disconnects the previous cluster once the switch lands", async () => {
    await state().connect("acme-dev");
    await settle();

    expect([...backend.live]).toEqual(["acme-dev"]);
    expect(state().live).toEqual(["acme-dev"]);
    expect(state().wayBack).toBeNull();
  });

  /**
   * Scope tabs on two clusters: switching between them must not reconnect,
   * and a switch in one tab must not tear down the cluster another shows.
   * Fails if the parked tab's cluster is let go of after a landing.
   */
  it("keeps a cluster another tab shows, and comes back to it without connecting", async () => {
    holdClusters(() => ["acme-staging"]);
    await state().connect("acme-dev");
    await settle();
    expect([...backend.live].sort()).toEqual(["acme-dev", "acme-staging"]);

    holdClusters(() => ["acme-dev"]);
    vi.mocked(commands.connectCluster).mockClear();
    await state().connect("acme-staging");
    await settle();

    expect(commands.connectCluster).not.toHaveBeenCalled();
    expect(state().isConnected).toBe(true);
    expect(state().live).toEqual(["acme-dev", "acme-staging"]);
  });

  /**
   * A backend that let the session go answers a focus with nothing; the
   * window connects instead of claiming a cluster it does not hold.
   */
  it("connects after all when the backend no longer holds the cluster", async () => {
    useClusterStore.setState({ live: ["acme-staging", "acme-gone"] });

    await state().connect("acme-gone");

    expect(commands.focusCluster).toHaveBeenCalledWith("acme-gone");
    expect(commands.connectCluster).toHaveBeenCalledWith("acme-gone");
    expect(state().isConnected).toBe(true);
  });

  /** A tab can set its scope while the backend decides whether it still holds the cluster. */
  it("keeps a namespace chosen during focus when the tab needs a new connection", async () => {
    const focus = gate();
    vi.mocked(commands.focusCluster).mockReturnValueOnce(
      focus.promise.then(() => null)
    );
    useClusterStore.setState({
      live: ["acme-staging", "acme-dev"],
      savedScopes: named({ "acme-dev": ["shop"] }),
    });
    const switching = state().connect("acme-dev", { keepRoute: true });
    await state().setNamespaceScope(["ops"]);
    focus.open();
    await switching;
    expect(commands.focusCluster).toHaveBeenCalledWith("acme-dev");
    expect(commands.connectCluster).toHaveBeenCalledWith("acme-dev");
    expect(state().isConnected).toBe(true);
    expect(state().namespaceScope).toEqual(["ops"]);
    expect(state().currentNamespace).toBe("ops");
  });

  /**
   * Two switches in a row: the second wins, the first's sign-in is closed,
   * and the one that landed late is not left connected for nothing. Fails if
   * the abandoned attempt is not cancelled or its session outlives it.
   */
  it("lets the last of two quick switches win and leaves no session nothing uses", async () => {
    const prod = backend.hold("acme-prod-eu");
    const dev = backend.hold("acme-dev");
    const first = state().connect("acme-prod-eu");
    const second = state().connect("acme-dev");

    expect(commands.disconnectCluster).toHaveBeenCalledWith("acme-prod-eu");

    prod.open();
    await first;
    await settle();
    expect(state().pendingContext).toBe("acme-dev");
    expect([...backend.live]).toEqual(["acme-staging"]);

    dev.open();
    await second;
    await settle();
    expect(state().currentContext).toBe("acme-dev");
    expect([...backend.live]).toEqual(["acme-dev"]);
  });

  /**
   * A disconnect while a switch is still connecting is the last word: the
   * switch never lands on screen, and neither cluster keeps a session.
   */
  it("ends a disconnect issued mid-switch with nothing connected", async () => {
    const prod = backend.hold("acme-prod-eu");
    const switching = state().connect("acme-prod-eu");

    await state().disconnect();
    expect(commands.disconnectCluster).toHaveBeenCalledWith("acme-prod-eu");
    expect(commands.focusCluster).toHaveBeenCalledWith(null);

    prod.open();
    await switching;
    await settle();

    expect(state().isConnected).toBe(false);
    expect(state().currentContext).toBeNull();
    expect([...backend.live]).toEqual([]);
  });

  /**
   * Live round 24: a new tab on acme-prod-eu re-applied its namespace after
   * the connect failed, and that wiped the error, so Settings and the front
   * door said "not connected" with no reason anywhere. Fails if a scope
   * change clears the failure, or if moving on loses it.
   */
  it("keeps a failed connect, with its kind and words, past a scope change and a move elsewhere", async () => {
    const prod = backend.hold("acme-prod-eu");
    const switching = state().connect("acme-prod-eu");
    prod.fail(new Error("client error (Connect): deadline has elapsed"));
    await switching;

    await state().setNamespaceScope(["team-checkout"]);
    expect(state().errorContext).toBe("acme-prod-eu");
    expect(state().failedAttempt?.direct).toMatchObject({
      state: "failed",
      failure: "timeout",
    });

    await state().connect("acme-staging");
    expect(state().failedAttempt).toBeUndefined();
    expect(entryOf(state().failures, "acme-prod-eu")).toEqual({
      kind: "timeout",
      error: "client error (Connect): deadline has elapsed",
    });
  });

  /** Fails if one context's failure overwrites another's. */
  it("keeps each context's failure apart", async () => {
    const prod = backend.hold("acme-prod-eu");
    const first = state().connect("acme-prod-eu");
    prod.fail(new Error("deadline has elapsed"));
    await first;
    const dr = backend.hold("acme-dr");
    const second = state().connect("acme-dr");
    dr.fail(new Error("connection refused"));
    await second;

    expect(Object.keys(state().failures).sort()).toEqual([
      "acme-dr",
      "acme-prod-eu",
    ]);
  });

  /** Fails if a context that lands keeps reading as failed. */
  it("forgets a failure once that context lands", async () => {
    const prod = backend.hold("acme-prod-eu");
    const switching = state().connect("acme-prod-eu");
    prod.fail(new Error("deadline has elapsed"));
    await switching;

    prod.open();
    backend.hold("acme-prod-eu").open();
    await state().connect("acme-prod-eu");

    expect(state().failures).toEqual({});
  });

  /**
   * The front door said acme-staging was last used 15 minutes ago, seconds
   * after it was on screen: the time was the connect's. Fails if leaving a
   * cluster does not count as its last use.
   */
  it("counts leaving a cluster as its last use", async () => {
    useClusterRecencyStore.setState({ lastUsed: named({ "acme-staging": 1 }) });

    await state().connect("acme-dev");

    expect(
      entryOf(useClusterRecencyStore.getState().lastUsed, "acme-staging")
    ).toBeGreaterThan(1);
  });
});

describe("the kubeconfig files changed under a connected window", () => {
  const listed = (...names: string[]) =>
    names.map((name) => ({ name }) as ContextInfo);

  beforeEach(() => {
    vi.clearAllMocks();
    holdClusters(() => []);
    useClusterStore.setState({
      contexts: listed("acme-staging", "acme-prod-eu"),
      currentContext: "acme-staging",
      isConnected: true,
      pendingContext: null,
      isAuthenticating: false,
      error: null,
      errorContext: null,
      live: ["acme-staging", "acme-prod-eu"],
      paths: named({ "acme-staging": "direct", "acme-prod-eu": "direct" }),
      wayBack: null,
    });
  });

  /**
   * Adding a second file drops every client in the backend. Fails if the
   * window goes on saying connected with nothing behind it: every read then
   * answers "No cluster connected" until the reader picks the cluster again.
   */
  it("connects the cluster on screen again, as a new connection", async () => {
    const before = currentConnection();

    await state().sessionsDropped();

    expect(commands.connectCluster).toHaveBeenCalledWith("acme-staging");
    expect(state().isConnected).toBe(true);
    expect(state().currentContext).toBe("acme-staging");
    expect(Object.keys(state().paths)).toEqual(["acme-staging"]);
    expect(currentConnection()).toBeGreaterThan(before);
  });

  /** Fails if a cluster the new files no longer name stays "connected". */
  it("leaves a cluster the new files do not name", async () => {
    useClusterStore.setState({ contexts: listed("acme-prod-eu") });

    await state().sessionsDropped();

    expect(commands.connectCluster).not.toHaveBeenCalled();
    expect(state().isConnected).toBe(false);
    expect(state().currentContext).toBeNull();
    expect(state().live).toEqual([]);
  });

  /**
   * A connect in flight was made from the old files and can no longer land.
   * Fails if the window waits on it instead of asking again.
   */
  it("asks again for a cluster whose connect was in flight", async () => {
    useClusterStore.setState({
      isConnected: false,
      isAuthenticating: true,
      pendingContext: "acme-staging",
    });

    await state().sessionsDropped();

    expect(commands.connectCluster).toHaveBeenCalledWith("acme-staging");
    expect(state().isConnected).toBe(true);
  });

  /**
   * Fails if a window that was not connected is connected by a file change,
   * or still counts the sessions the backend dropped as held.
   */
  it("connects nothing for a window that was not connected", async () => {
    useClusterStore.setState({ isConnected: false });

    await state().sessionsDropped();

    expect(commands.connectCluster).not.toHaveBeenCalled();
    expect(state().isConnected).toBe(false);
    expect(state().live).toEqual([]);
  });

  /**
   * k3s names every cluster `default`: after the files change, the name on
   * screen can be another cluster. Fails if what was kept under a context
   * name is not let go before the window connects to that name again.
   */
  it("lets go of what was kept by context name before connecting again", async () => {
    const connectedAt: boolean[] = [];
    const off = keptByName(() =>
      connectedAt.push(vi.mocked(commands.connectCluster).mock.calls.length > 0)
    );

    await state().sessionsDropped();
    off();

    expect(connectedAt).toEqual([false]);
    expect(commands.connectCluster).toHaveBeenCalledWith("acme-staging");
  });

  /**
   * At the front door the last cluster's answers are still cached under its
   * name. Fails if a file change there leaves them for the next connect.
   */
  it("lets go of it for a window that was not connected too", async () => {
    const forget = vi.fn();
    const off = keptByName(forget);
    useClusterStore.setState({ isConnected: false, currentContext: null });

    await state().sessionsDropped();
    off();

    expect(forget).toHaveBeenCalledTimes(1);
  });
});

describe("clusters named like what every object has", () => {
  const listed = (...names: string[]) =>
    names.map((name) => ({ name }) as ContextInfo);

  /**
   * `__proto__` and `constructor` are context names like any other. Fails
   * if a scope saved under `__proto__` is lost on launch (assigning it set
   * the record's prototype), or if moving to a cluster with no saved scope
   * reads `constructor`'s or `toString`'s inherited function as one, which
   * threw in the middle of the switch.
   */
  it("restores, reads and lists the scopes saved under __proto__ and constructor", async () => {
    const names = listed("prod", "__proto__", "constructor", "toString");
    vi.mocked(commands.listContexts).mockResolvedValueOnce(names);
    vi.mocked(commands.getClusterPreferences).mockResolvedValueOnce({
      lastContext: "constructor",
      namespaces: JSON.parse('{"__proto__":"shop","prod":"api"}'),
      scopes: JSON.parse('{"constructor":["web","jobs"]}'),
    } as never);
    useClusterStore.setState({
      savedScopes: named(),
      namespaceScope: [],
      contextsKnown: false,
      connectionAttemptId: 0,
      currentContext: null,
      lastContext: null,
    });
    await state().loadContexts();
    expect(entriesOf(state().savedScopes)).toEqual([
      ["__proto__", ["shop"]],
      ["prod", ["api"]],
      ["constructor", ["web", "jobs"]],
    ]);
    expect(state().namespaceScope).toEqual(["web", "jobs"]);
    const at = { ...state(), contexts: names };
    expect(scopeFor(at, "__proto__", true).namespaceScope).toEqual(["shop"]);
    expect(scopeFor(at, "toString", true).namespaceScope).toEqual([]);
  });
});

describe("sessions made from a kubeconfig entry that has since changed", () => {
  let backend: ReturnType<typeof fakeBackend>;
  let letGo: Gate;

  beforeEach(async () => {
    vi.clearAllMocks();
    useClusterStore.setState({
      currentContext: null,
      isConnected: false,
      pendingContext: null,
      isAuthenticating: false,
      live: [],
      wayBack: null,
      failures: named({}),
    });
    backend = fakeBackend();
    // Tabs show dev and stage, so a release keeps them.
    holdClusters(() => ["dev", "stage"]);
    for (const name of ["dev", "stage", "prod"]) await state().connect(name);
    await settle();
    letGo = gate();
    vi.clearAllMocks();
  });

  afterEach(() => {
    holdClusters(() => []);
    vi.mocked(commands.connectCluster).mockImplementation(
      async (context) => ({ context }) as ClusterInfo
    );
    vi.mocked(commands.focusCluster).mockImplementation(async () => null);
    vi.mocked(commands.disconnectCluster).mockImplementation(
      async () => undefined
    );
    vi.mocked(commands.releaseClusters).mockImplementation(async () => []);
    vi.mocked(commands.connectionAttempt).mockImplementation(async () => null);
  });

  function changedWhileReading() {
    backend.live.delete("dev");
    backend.live.delete("stage");
    vi.mocked(commands.listContexts).mockReturnValueOnce(
      letGo.promise.then(() => [{ name: "prod" } as ContextInfo])
    );
    return state().entriesChanged(["dev", "stage"]);
  }

  /** A real reconnect must preserve a dirty buffer without transferring it to the new client. */
  it("keeps edits detached across a replacement but leaves an unrelated draft usable", async () => {
    const editor = useYamlEditorStore.getState;
    await editor().openEditor({
      title: "shop",
      resourceKey: { kind: "ConfigMap", name: "shop", namespace: "default" },
      fetchYaml: async () => "original",
    });
    const connection = editor().openedConnection;
    editor().setEditedContent("unsaved");
    try {
      await state().entriesChanged(["dev"]);
      expect.soft(editor()).toMatchObject({
        open: true,
        editedContent: "unsaved",
        openedConnection: connection,
      });
      await state().entriesChanged(["prod"]);
      expect(editor()).toMatchObject({
        open: true,
        editedContent: "unsaved",
        openedConnection: null,
      });
      expect(state().currentContext).toBe("prod");
    } finally {
      editor().closeEditor();
    }
  });

  /** A reader can open an editor after the notice, while the stale-session check waits. */
  it("drops a manifest read in the gap before switching to the replacement cluster", async () => {
    const editor = useYamlEditorStore.getState;
    const reread = gate();
    vi.mocked(commands.listContexts).mockReturnValueOnce(
      reread.promise.then(() => [{ name: "prod" } as ContextInfo])
    );
    await editor().openEditor({
      title: "shop",
      resourceKey: { kind: "ConfigMap", name: "shop", namespace: "default" },
      fetchYaml: async () => "old cluster",
    });
    expect(editor().originalContent).toBe("old cluster");
    const moved = state().entriesChanged(["prod"]);
    const open = editor().open;
    reread.open();
    await moved;
    expect(open).toBe(false);
    expect(editor().editedContent).toBe("");
    expect(state().isConnected).toBe(true);
    expect(state().currentContext).toBe("prod");
  });

  /** Going away and back during the read must not focus the cluster the file replaced. */
  it("reconnects the tab left and reopened while its changed entry is read", async () => {
    holdClusters(() => ["dev", "stage", "prod"]);
    const reread = gate();
    vi.mocked(commands.listContexts).mockReturnValueOnce(
      reread.promise.then(() => [{ name: "prod" } as ContextInfo])
    );
    const changed = state().entriesChanged(["prod"]);
    const connected = hasSession(state());
    await state().connect("dev");
    await settle();
    const kept = backend.live.has("prod");
    await state().connect("prod");
    reread.open();
    await changed;
    expect(connected).toBe(false);
    expect(kept).toBe(false);
    expect(commands.focusCluster).toHaveBeenCalledExactlyOnceWith("dev");
    expect(commands.connectCluster).toHaveBeenCalledExactlyOnceWith("prod");
    expect(state().currentContext).toBe("prod");
    expect(state().isConnected).toBe(true);
  });

  /**
   * A delayed release can still name the old session while the new
   * list is being read. A switch must not focus that client.
   */
  it("connects afresh a changed cluster a release named while others were let go", async () => {
    const changing = changedWhileReading();
    await settle();
    vi.mocked(commands.releaseClusters).mockResolvedValueOnce([
      "prod",
      "dev",
      "stage",
    ]);
    await state().release();
    await state().connect("stage");
    expect(commands.focusCluster).not.toHaveBeenCalledWith("stage");
    expect(commands.connectCluster).toHaveBeenCalledWith("stage");
    letGo.open();
    await changing;
    expect(commands.disconnectCluster).not.toHaveBeenCalled();
  });

  /**
   * A release asked while stage still held its old session answered after
   * the watcher had let it go: stage read "live" in the cluster list and
   * Settings with nothing behind it. Fails if an answer asked before a
   * session was let go puts it back.
   */
  it("keeps a session let go out of live when a release asked before answers after", async () => {
    const plain = vi.mocked(commands.releaseClusters).getMockImplementation();
    const answered = gate();
    vi.mocked(commands.releaseClusters).mockImplementationOnce(async (keep) => {
      const said = (await plain?.(keep)) ?? [];
      await answered.promise;
      return said;
    });
    const releasing = state().release();
    await settle();
    const changing = changedWhileReading();
    await settle();
    letGo.open();
    await changing;
    answered.open();
    await releasing;
    expect(state().live).toEqual(["prod"]);
  });

  /**
   * The reader connected stage afresh during the re-read, then went
   * to qa with stage's tab still open. Fails if the watcher disconnects the new
   * session by the name it listed before.
   */
  it("keeps a session connected afresh after the change, once the reader moves on", async () => {
    const changing = changedWhileReading();
    await settle();
    await state().connect("stage");
    await state().connect("qa");
    letGo.open();
    await changing;
    expect(commands.disconnectCluster).not.toHaveBeenCalled();
    expect(backend.live.has("stage")).toBe(true);
  });
});
