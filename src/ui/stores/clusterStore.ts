/**
 * Cluster Store
 *
 * Manages Kubernetes cluster connection state including contexts,
 * namespaces, and connection status. Handles loading contexts from
 * kubeconfig and connecting/disconnecting from clusters.
 *
 * @module stores/clusterStore
 */

import type {
  ClusterInfo,
  CloudLoginTarget,
  ConnectAttempt,
  ConnectFailure,
  ConnectionPath,
} from "@/generated/types";
import { translate } from "@/i18n";
import type { en } from "@/i18n/catalogue";
import { currentLocale } from "./localeStore";
import { create } from "zustand";

import type { ContextInfo } from "@/generated/types";
import { errorToShow } from "@/lib/error-utils";
import { commands } from "@/lib/commands";
import { credentialsRestored } from "@/lib/credentials";
import { keptByName, namesRebound } from "@/lib/kept-by-name";
import {
  followCommandContext,
  forgetCommandOrigins,
} from "@/lib/command-origin";
import {
  entriesOf,
  entryOf,
  named,
  withEntry,
  withoutEntry,
  type Named,
} from "@/lib/named";
import { followConnections } from "@/lib/refusals";
import {
  clampScope,
  decodeScope,
  seedScope,
  wireNamespace,
} from "@/lib/namespace-scope";
import { useClusterRecencyStore } from "./clusterRecencyStore";
import { heldClusters } from "./heldClusters";
import { useNamespaceRecencyStore } from "./namespaceRecencyStore";

/** Cluster store state and actions */
interface ClusterState {
  contexts: ContextInfo[];
  /** The kubeconfig was read: `contexts` is its answer, not an empty start. */
  contextsKnown: boolean;
  /** A saved file selection is a new arrival even when the tab's address did not change. */
  selectionRevision: number;
  kubeconfigRevision: number;
  checkingEntries: string[];
  /**
   * Where the launch sends the window: the cluster it was last connected
   * to, else the kubeconfig's current context. `null` once it was left.
   */
  lastContext: string | null;
  currentContext: string | null;
  sessionId: string | null;
  lastSessions: Named<string>;
  /**
   * The one namespace to ask the API server for, or `""` for the whole
   * cluster. Derived from {@link namespaceScope} and never set on its own —
   * every command in the app takes one namespace, and this is it.
   */
  currentNamespace: string;
  /**
   * Which namespaces the window is looking at. Empty is the whole cluster,
   * and never longer than `SCOPE_LIMIT`.
   *
   * Lists are read as one cluster-wide request narrowed on this side, while
   * the aggregates are read once per namespace; see `lib/namespace-scope.ts`
   * for why that is the shape, what it costs, and where the ceiling comes
   * from.
   */
  namespaceScope: string[];
  /**
   * The selection each context was last left on.
   *
   * Switching clusters used to clear the scope, so somebody with rights to
   * two namespaces in each of six clusters reselected them every time they
   * moved. The window remembers instead, per context, and restores on the
   * way back.
   *
   * Held here as well as on disk because a switch has to happen in one
   * render — reading it back over IPC would let a beat of the new cluster
   * render under the old cluster's scope.
   */
  savedScopes: Named<string[]>;
  isConnected: boolean;
  /**
   * Which way the session reaches the cluster, once connected. Through a
   * proxy, kubectl holds the credentials and the app's own path failed.
   */
  connectedThrough: ConnectionPath | null;
  isLoading: boolean;
  isAuthenticating: boolean;
  error: string | null;
  pendingContext: string | null;
  pendingLogin: { target: CloudLoginTarget; alreadySignedIn: boolean } | null;
  loginError: LoginError | null;
  errorContext: string | null;
  failedAttempt: ConnectAttempt | undefined;
  connectionAttemptId: number;
  /**
   * When the in-flight connect started, so the waiting screen can say how
   * long it has been waiting instead of showing a spinner that means
   * nothing. Null whenever nothing is in flight.
   */
  connectStartedAt: number | null;
  /**
   * The cluster this window was last connected to, kept across a disconnect
   * so that reconnecting somewhere else still counts as a change.
   */
  lastConnected: string | null;
  /**
   * How many times this window has landed on a different cluster than the
   * one before, so a surface holding a route from the old one can let go.
   */
  contextSwitches: number;
  /**
   * The contexts whose sessions the backend holds, as it last said. More
   * than the current one while a parked scope tab shows another cluster, or
   * while a switch has not landed and the cluster it left is the way back.
   */
  live: string[];
  /**
   * The cluster a switch left while connected to it, kept until the switch
   * lands, so one that fails leaves the reader somewhere to go back to.
   */
  wayBack: string | null;
  /**
   * Every context whose last connect failed, with why, until it lands. Kept
   * apart from `error`, which is the screen's and goes with the next move.
   */
  failures: Named<ConnectFailed>;
  /** Which way each session that landed reaches its cluster. */
  paths: Named<ConnectionPath>;
  /** When the window last turned to `currentContext`: an answer older than this is from before. */
  turnedAt: number;

  // Actions
  loadContexts: () => Promise<void>;
  switchContext: (context: string) => Promise<void>;
  switchNamespace: (namespace: string) => Promise<void>;
  /** Look at these namespaces, or at the whole cluster for an empty list. */
  setNamespaceScope: (namespaces: string[]) => Promise<void>;
  /**
   * `keepRoute` for a caller taking the reader somewhere itself — a deep
   * link, a tab activation. Without it the move counts as a switch and the
   * route being delivered is the one let go of.
   */
  connect: (
    context?: string,
    options?: {
      keepRoute?: boolean;
      login?: CloudLoginTarget;
      alreadySignedIn?: boolean;
    }
  ) => Promise<void>;
  disconnect: () => Promise<void>;
  /** Disconnect every held cluster nothing on screen uses any longer. */
  release: () => Promise<void>;
  /**
   * The backend let go of every session, as it does when the kubeconfig
   * files change. The cluster on screen is connected again where the new
   * files still name it, and left where they do not. Either way a name may
   * be another cluster now, and what was kept under one is let go.
   */
  sessionsDropped: (reload?: () => Promise<void>) => Promise<void>;
  /**
   * The kubeconfig changed on disk, and these contexts' entries with it: a
   * server, a CA or credentials. A held one is let go, and the one on screen
   * connected again from its new entry, or left where the file no longer
   * names it. A name may be another cluster now.
   */
  entriesChanged: (changed: string[]) => Promise<void>;
}

type LoginError = Extract<keyof typeof en.cluster, `login${string}`>;

export type ConnectFailed =
  | { kind: ConnectFailure; error: string; loginError?: never }
  | { kind: "signIn"; loginError: LoginError; error?: never };

const noError = {
  error: null,
  errorContext: null,
  failedAttempt: undefined,
  loginError: null,
};

let releases = 0;
const released = new Set<(live: ReadonlySet<string>) => void>();

export function subscribeToReleases(
  listener: (live: ReadonlySet<string>) => void
) {
  released.add(listener);
  return () => {
    released.delete(listener);
  };
}

let contextRead = 0;
const awaitingContexts = new Set<(result: Promise<void>) => void>();

// A repin and a watch can both be waiting for the list. Only the latest
// read publishes it, so only that read can release either caller.
function latestContextRead(
  load: (read: number) => Promise<void>
): Promise<void> {
  const read = ++contextRead;
  const ready = new Promise<void>((resolve) => awaitingContexts.add(resolve));
  const result = load(read);
  const settle = () => {
    if (read !== contextRead) return;
    for (const resolve of awaitingContexts) resolve(result);
    awaitingContexts.clear();
  };
  void result.then(settle, settle);
  return ready;
}

/**
 * Held sessions made from a kubeconfig entry that has since changed, until
 * they are let go or the reader connects the name afresh. None is fit to
 * focus, whatever a release answers.
 */
const outdated = new Set<string>();
/** Each one let go, by the last release asked then: an answer to it may still name it. */
const letGoAt = new Map<string, number>();

/**
 * A cluster stops being in use when the reader leaves it, not when it was
 * connected: "last used 15m ago" sat beside one in use seconds before.
 */
function leaving(state: {
  isConnected: boolean;
  currentContext: string | null;
}) {
  if (state.isConnected && state.currentContext)
    useClusterRecencyStore.getState().recordUse(state.currentContext);
}

/**
 * What the window looks at after moving to `context`.
 *
 * Staying put keeps whatever is on screen. Moving restores what that cluster
 * was last left on — clearing it was the behaviour somebody with rights to
 * two namespaces in each of six clusters had to undo on every switch.
 */
export function scopeFor(
  state: {
    savedScopes: Named<string[]>;
    namespaceScope: string[];
    contexts: ContextInfo[];
  },
  context: string,
  changed: boolean
): { namespaceScope: string[]; currentNamespace: string } {
  const scope = changed
    ? clampScope(
        entryOf(state.savedScopes, context) ??
          seedScope(state.contexts.find((c) => c.name === context)?.namespace)
      )
    : state.namespaceScope;
  return { namespaceScope: scope, currentNamespace: wireNamespace(scope) };
}

/** The context a connect is in flight to. */
export const connectingTo = (s: ClusterState): string | null =>
  s.isAuthenticating ? s.pendingContext : null;

/** The context the last connect failed for, while its error stands. */
export const failedAt = (s: ClusterState): string | null =>
  s.error || s.loginError ? s.errorContext : null;

/** The cluster a switch left, while the backend still holds it. */
export const wayBackTo = (s: ClusterState): string | null =>
  s.wayBack !== null && s.live.includes(s.wayBack) ? s.wayBack : null;

/** A held cluster coming back: its reads wait for the backend, its session never went. */
export const returningTo = (s: ClusterState): string | null =>
  s.pendingContext !== null &&
  !s.isAuthenticating &&
  s.live.includes(s.pendingContext)
    ? s.pendingContext
    : null;

/** For whatever says "connected": `isConnected` gates reads, so it lags a held cluster coming back. */
export const hasSession = (s: ClusterState): boolean =>
  s.isConnected || returningTo(s) !== null;

export const useClusterStore = create<ClusterState>((set, get) => ({
  contexts: [],
  contextsKnown: false,
  selectionRevision: 0,
  kubeconfigRevision: 0,
  checkingEntries: [],
  lastContext: null,
  currentContext: null,
  sessionId: null,
  lastSessions: named(),
  currentNamespace: "", // Empty string means all namespaces
  namespaceScope: [],
  savedScopes: named(),
  isConnected: false,
  connectedThrough: null,
  isLoading: false,
  isAuthenticating: false,
  ...noError,
  pendingContext: null,
  pendingLogin: null,
  connectionAttemptId: 0,
  connectStartedAt: null,
  lastConnected: null,
  contextSwitches: 0,
  live: [],
  wayBack: null,
  failures: named(),
  paths: named(),
  turnedAt: 0,

  loadContexts: () =>
    latestContextRead(async (read) => {
      const opening = get();
      set({ isLoading: true, ...noError });
      try {
        const contexts = await commands.listContexts();
        let lastContext = await commands.getCurrentContext();
        let savedScopes: Named<string[]> | undefined;

        // Restore saved cluster preferences
        try {
          const prefs = await commands.getClusterPreferences();
          if (
            prefs.lastContext &&
            contexts.some((c) => c.name === prefs.lastContext)
          ) {
            // Restore the saved scope if there is one. What is stored here is
            // one namespace or none — see `lib/namespace-scope.ts` — so this is
            // the same window every build has always reopened; `decodeScope`
            // covers the joined values earlier builds of this feature wrote.
            // Every context's selection, not only the one being reopened:
            // the first switch to another cluster has to restore without a
            // round-trip.
            // The list wins where there is one — `namespaces` only ever holds
            // a single namespace, so a selection of three reads as one there.
            savedScopes = named<string[]>([
              ...entriesOf(named(prefs.namespaces)).map(
                ([context, stored]): [string, string[]] => [
                  context,
                  clampScope(decodeScope(stored)),
                ]
              ),
              ...entriesOf(named(prefs.scopes ?? {})).map(
                ([context, stored]): [string, string[]] => [
                  context,
                  clampScope(stored),
                ]
              ),
              // A local choice can be newer than the pending read, including "all".
              ...entriesOf(get().savedScopes),
            ]);
            lastContext = prefs.lastContext;
          }
        } catch {
          // Ignore errors loading preferences - not critical
        }
        // The address decides which cluster to connect to; this only says
        // which one the front door sends the window back to. Said once, by
        // the launch's read: Reload or another file picked at the door read
        // the kubeconfig again, and sent the window into a cluster before the
        // list was drawn, the one just left on purpose included.
        if (read !== contextRead) return;
        const now = get();
        const launch =
          !now.contextsKnown &&
          now.connectionAttemptId === 0 &&
          now.currentContext === null &&
          now.connectionAttemptId === opening.connectionAttemptId;
        const scope =
          launch &&
          lastContext &&
          savedScopes &&
          now.namespaceScope === opening.namespaceScope
            ? entryOf(savedScopes, lastContext)
            : undefined;
        set({
          contexts,
          contextsKnown: true,
          lastContext: launch ? lastContext : now.lastContext,
          savedScopes: savedScopes ?? now.savedScopes,
          ...(scope && {
            namespaceScope: scope,
            currentNamespace: wireNamespace(scope),
          }),
          isLoading: false,
        });
      } catch (error) {
        if (read !== contextRead) return;
        set({
          error: errorToShow(error),
          isLoading: false,
        });
      }
    }),

  switchContext: async (context: string) => {
    const previousContext = get().currentContext;
    const changed = previousContext !== null && previousContext !== context;
    set({
      currentContext: context,
      ...(previousContext !== context && { sessionId: null }),
      ...scopeFor(get(), context, changed),
      ...noError,
    });
  },

  switchNamespace: async (namespace: string) => {
    await get().setNamespaceScope(namespace === "" ? [] : [namespace]);
  },

  setNamespaceScope: async (namespaces: string[]) => {
    // No isLoading for a scope change: it causes flickering, and the queries
    // refetch on their own once the key changes.
    const context = get().currentContext;
    const left = get().namespaceScope;
    // The one place the ceiling is applied. A selection this window cannot
    // afford to answer for would leave every number on screen describing a
    // subset of the namespaces its own label names.
    const scope = clampScope([
      ...new Set(namespaces.filter((name) => name !== "")),
    ]);
    // The connect error stays: a tab re-applying its scope after a failed
    // connect wiped the only record of why.
    set({
      namespaceScope: scope,
      currentNamespace: wireNamespace(scope),
    });
    if (context) {
      // The wire value, not the selection: this field is one opaque string
      // per context that a build without this feature reads straight into
      // `currentNamespace`. The selection itself is kept by the scope tab.
      set((state) => ({
        savedScopes: withEntry(state.savedScopes, context, scope),
      }));
      // The scope left behind too: without a list it is offered only from here.
      useNamespaceRecencyStore.getState().record(context, [...scope, ...left]);
      commands
        .saveClusterPreferences(null, context, wireNamespace(scope), scope)
        .catch(() => {
          // Ignore errors saving preferences - not critical
        });
    }
  },

  connect: async (context, options) => {
    const targetContext = context ?? get().currentContext;
    if (!targetContext) {
      set({
        ...noError,
        error: translate(currentLocale(), "cluster", "noClusterSelected"),
      });
      return;
    }

    // A user can replace the waiting plugin with a cloud sign-in once.
    const before = get();
    const login = options?.login;
    const alreadySignedIn = options?.alreadySignedIn ?? false;
    if (
      before.pendingContext === targetContext &&
      (!login || before.pendingLogin)
    ) {
      return;
    }

    // A connect still in flight elsewhere is abandoned, and its sign-in
    // modal only closes on the cancel this sends.
    if (
      before.isAuthenticating &&
      before.pendingContext !== null &&
      before.pendingContext !== targetContext
    ) {
      commands.disconnectCluster(before.pendingContext).catch(() => {
        // Best-effort cleanup to avoid stale auth sessions.
      });
    }
    // After a disconnect there is no previous context, and the scope left
    // behind is the last cluster's — not this one's.
    const changed = before.currentContext !== targetContext;
    const attemptId = before.connectionAttemptId + 1;
    if (changed) leaving(before);
    const moving = {
      ...noError,
      pendingContext: targetContext,
      pendingLogin: login ? { target: login, alreadySignedIn } : null,
      currentContext: targetContext,
      ...scopeFor(before, targetContext, changed),
      isConnected: false,
      sessionId: null,
      connectedThrough: null,
      connectionAttemptId: attemptId,
      wayBack:
        before.isConnected && changed ? before.currentContext : before.wayBack,
      turnedAt: changed ? Date.now() : before.turnedAt,
    };

    const landed = (info: ClusterInfo) => {
      const connectedContext = info.context || targetContext;
      const previous = entryOf(get().lastSessions, connectedContext);
      // Reconnecting can beat the file notice. The new client would pass that check.
      if (previous !== undefined && previous !== info.session_id)
        namesRebound({ names: [connectedContext], checking: false });
      // On the way in, not on the attempt: a failed connect left the reader
      // where they were.
      const arrived =
        !options?.keepRoute &&
        get().lastConnected !== null &&
        get().lastConnected !== connectedContext;
      set({
        pendingLogin: null,
        lastConnected: connectedContext,
        contextSwitches: get().contextSwitches + (arrived ? 1 : 0),
        currentContext: connectedContext,
        sessionId: info.session_id ?? null,
        lastSessions: info.session_id
          ? withEntry(get().lastSessions, connectedContext, info.session_id)
          : withoutEntry(get().lastSessions, connectedContext),
        isConnected: true,
        connectedThrough: info.connected_through,
        isLoading: false,
        isAuthenticating: false,
        pendingContext: null,
        connectStartedAt: null,
        wayBack: null,
        live: [...new Set([...get().live, connectedContext])],
        failures: withoutEntry(get().failures, connectedContext),
        paths: withEntry(get().paths, connectedContext, info.connected_through),
      });
      // Only a connection that landed counts as "used": ordering the
      // front door by clusters the reader failed to reach would put the
      // broken ones on top.
      useClusterRecencyStore.getState().recordUse(connectedContext);
      // Save selected cluster on successful connection
      commands
        .saveClusterPreferences(connectedContext, null, null, null)
        .catch(() => {
          // Ignore errors saving preferences - not critical
        });
      void get().release();
    };

    // A cluster the backend still holds comes back as it was left: no
    // sign-in, no probe, no waiting screen.
    const focusing = !login && changed && before.live.includes(targetContext);
    if (focusing) {
      set({
        ...moving,
        connectedThrough: entryOf(before.paths, targetContext) ?? null,
        isLoading: false,
        isAuthenticating: false,
        connectStartedAt: null,
      });
      const info = await commands.focusCluster(targetContext).catch(() => null);
      if (get().connectionAttemptId !== attemptId) return;
      if (info) {
        landed(info);
        return;
      }
    }

    outdated.delete(targetContext);
    const endLogin = (loginError: LoginError) => {
      set({
        pendingLogin: null,
        pendingContext: null,
        connectStartedAt: null,
        loginError,
        errorContext: targetContext,
        isLoading: false,
        isAuthenticating: false,
        failures:
          loginError === "loginCancelled"
            ? withoutEntry(get().failures, targetContext)
            : withEntry(get().failures, targetContext, {
                kind: "signIn",
                loginError,
              }),
      });
      void get().release();
    };
    set({
      // Focus already moved the window. A tab may have set its own scope since.
      ...(focusing ? { connectedThrough: null } : moving),
      isLoading: true,
      isAuthenticating: true,
      connectStartedAt: Date.now(),
      live: get().live.filter((name) => name !== targetContext),
    });
    try {
      let info: ClusterInfo;
      if (login) {
        const result = await commands.cloudLogin(
          targetContext,
          login,
          alreadySignedIn
        );
        if (result.status !== "complete") {
          if (get().connectionAttemptId !== attemptId) return;
          const message = {
            cancelled: "loginCancelled",
            unavailable: "loginUnavailable",
            failed:
              login.provider === "awsSso" ? "loginAwsFailed" : "loginFailed",
            changed: "loginChanged",
            timedOut: "loginTimeout",
          } as const;
          return endLogin(message[result.status]);
        }
        info = result.info;
      } else {
        info = await commands.connectCluster(targetContext);
      }
      if (get().connectionAttemptId !== attemptId) {
        // Landed after the reader moved on, so nothing on screen uses it.
        void get().release();
        return;
      }
      landed(info);
      // A connect that landed is a session the cluster accepts, and it is
      // the only proof that lifts the refusal banner: "Sign in again"
      // reconnects to the same context, so the context-change clearing in
      // useExpiredCredentials never fires for exactly the button built to
      // recover from it.
      credentialsRestored();
    } catch (error) {
      if (get().connectionAttemptId !== attemptId) {
        return;
      }
      // The backend filed the attempt before answering; its kind is what
      // every reader leads with.
      const attempt = await commands
        .connectionAttempt(targetContext)
        .catch(() => null);
      if (get().connectionAttemptId !== attemptId) {
        return;
      }
      if (
        attempt?.direct.state === "failed" &&
        attempt.direct.failure === "signInCancelled"
      )
        return endLogin("loginCancelled");
      const shown = errorToShow(error);
      set({
        // Every reader of this field puts it on screen.
        error: shown,
        errorContext: targetContext,
        failedAttempt: attempt ?? undefined,
        failures: withEntry(get().failures, targetContext, {
          kind:
            attempt?.direct.state === "failed"
              ? attempt.direct.failure
              : "unknown",
          error: shown,
        }),
        isLoading: false,
        isAuthenticating: false,
        isConnected: false,
        connectedThrough: null,
        sessionId: null,
        pendingContext: null,
        pendingLogin: null,
        connectStartedAt: null,
      });
      void get().release();
    }
  },

  disconnect: async () => {
    const { pendingContext, isAuthenticating } = get();
    leaving(get());
    set({
      isConnected: false,
      sessionId: null,
      connectedThrough: null,
      currentContext: null,
      // Leaving a cluster on purpose: the front door must not send the
      // window straight back to it.
      lastContext: null,
      pendingContext: null,
      pendingLogin: null,
      ...noError,
      isAuthenticating: false,
      isLoading: false,
      connectStartedAt: null,
      wayBack: null,
      // A connect already in flight would otherwise resolve after this and
      // hand the window back a cluster the user just left — bumping the
      // attempt id is what makes disconnecting the last word.
      connectionAttemptId: get().connectionAttemptId + 1,
    });
    if (isAuthenticating && pendingContext) {
      await commands.disconnectCluster(pendingContext).catch((error) => {
        console.error("Error disconnecting:", error);
      });
    }
    await commands.focusCluster(null).catch(() => null);
    await get().release();
  },

  release: async () => {
    const state = get();
    const keep = new Set(
      [state.currentContext, state.wayBack, ...heldClusters()].filter(
        (name): name is string => name !== null && !outdated.has(name)
      )
    );
    const asked = ++releases;
    const live = await commands.releaseClusters([...keep]).catch(() => null);
    if (
      !live ||
      asked !== releases ||
      get().connectionAttemptId !== state.connectionAttemptId
    )
      return;
    const remaining = live.filter(
      (name) => !outdated.has(name) && (letGoAt.get(name) ?? -1) < asked
    );
    set({ live: remaining });
    const confirmed = new Set(remaining);
    for (const listener of released) listener(confirmed);
  },

  entriesChanged: async (changed: string[]) => {
    // Contexts added or gone, none of them changed: the list is all.
    if (changed.length === 0) return get().loadContexts();
    // An editor can open on the old client while the backend checks the file.
    namesRebound({ names: changed, checking: false });
    const moved = new Set(changed);
    const before = get();
    const { currentContext, pendingContext } = before;
    const reconnect =
      currentContext !== null &&
      moved.has(currentContext) &&
      (before.isConnected || pendingContext === currentContext);
    // The backend already released these clients under the same lock as
    // the comparison. A second disconnect by name could remove a new login.
    for (const name of changed) {
      outdated.add(name);
      letGoAt.set(name, releases);
    }
    // Out of `live` before the first wait: a switch to one of them meanwhile
    // connects it afresh, where `live` would focus the old entry's client.
    set({
      ...(reconnect && {
        connectionAttemptId: before.connectionAttemptId + 1,
        pendingContext: currentContext,
        pendingLogin: null,
        sessionId: null,
        connectedThrough: null,
        isConnected: false,
      }),
      live: before.live.filter((name) => !moved.has(name)),
      wayBack:
        before.wayBack !== null && moved.has(before.wayBack)
          ? null
          : before.wayBack,
    });
    const attemptId = get().connectionAttemptId;
    await get().loadContexts();
    for (const name of changed) {
      if (outdated.delete(name)) letGoAt.set(name, releases);
    }
    const now = get();
    // The reader connected elsewhere during the read: the window
    // follows them, not the cluster it showed when the file changed.
    if (
      !reconnect ||
      now.connectionAttemptId !== attemptId ||
      now.currentContext !== currentContext
    )
      return;
    set({ pendingContext: null });
    if (!now.contexts.some((c) => c.name === currentContext)) {
      await get().disconnect();
      return;
    }
    await get().connect(currentContext, { keepRoute: true });
  },

  sessionsDropped: async (reload) => {
    const before = get();
    const { currentContext } = before;
    const reconnect =
      before.isConnected ||
      before.isAuthenticating ||
      before.pendingContext !== null;
    const attempt = before.connectionAttemptId + 1;
    namesRebound();
    set({
      lastSessions: named(),
      live: [],
      paths: named(),
      wayBack: null,
      isConnected: false,
      sessionId: null,
      connectedThrough: null,
      ...(reload && {
        contexts: [],
        contextsKnown: false,
        lastContext: null,
        selectionRevision: before.selectionRevision + 1,
      }),
      pendingContext: reconnect ? currentContext : null,
      pendingLogin: null,
      connectStartedAt: null,
      ...noError,
      isAuthenticating: false,
      connectionAttemptId: attempt,
    });
    if (reload) await reload();
    const now = get();
    if (
      !reconnect ||
      !currentContext ||
      now.currentContext !== currentContext ||
      now.connectionAttemptId !== attempt
    )
      return;
    set({ pendingContext: null });
    if (now.error) return;
    if (!now.contexts.some((c) => c.name === currentContext)) {
      await get().disconnect();
      return;
    }
    await get().connect(currentContext, { keepRoute: true });
  },
}));

followConnections(() => useClusterStore.getState().connectionAttemptId);
followCommandContext(() => useClusterStore.getState().currentContext);
keptByName(
  (released) => {
    forgetCommandOrigins(released);
    if (released(useClusterStore.getState().currentContext))
      credentialsRestored();
  },
  { unheld: true }
);

/** An answer about a write belongs to the client that sent it, even when a recheck is pending. */
export async function waitForKubeconfig(
  context: string | null,
  signal?: AbortSignal
) {
  if (context === null) return;
  while (
    !signal?.aborted &&
    useClusterStore.getState().checkingEntries.includes(context)
  ) {
    await new Promise<void>((resolve) => {
      const finish = () => {
        signal?.removeEventListener("abort", finish);
        off();
        resolve();
      };
      const off = useClusterStore.subscribe(({ checkingEntries }) => {
        if (!checkingEntries.includes(context)) finish();
      });
      signal?.addEventListener("abort", finish, { once: true });
    });
  }
}

// Quitting is the last moment the cluster on screen was in use.
if (typeof window !== "undefined")
  window.addEventListener("pagehide", () =>
    leaving(useClusterStore.getState())
  );
