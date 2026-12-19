import { useCallback } from "react";
import { useQuery } from "@tanstack/react-query";

import { commands } from "@/lib/commands";
import { isRefusal } from "@/lib/error-utils";
import { queryKeys } from "@/lib/query-keys";
import {
  MAY,
  currentConnection,
  noteRefusal,
  readOf,
  settleRefusal,
  useRefusedAmong,
  useRefusedReads,
  useRightsAsked,
} from "@/lib/refusals";
import { seedScope } from "@/lib/namespace-scope";
import { listQueryFor, toKind } from "@/lib/resource-registry";
import { useClusterStore } from "@/stores/clusterStore";
import type { ListQuery } from "@/generated/types";
import type { T } from "@/i18n/useT";
import { useT } from "@/i18n/useT";
import { cliLine, useCliTarget, word, type CliTarget } from "@/lib/kubectl";

/**
 * The verbs an action needs: delete takes an object away, patch is every
 * edit, scale and restart, create is a shell, a forward or a debug pod.
 */
export type GuardedVerb = "delete" | "patch" | "create";

const GUARDED = ["delete", "patch"] as const;

/** What an action is about, in the terms the API server's authorizer matches. */
export interface Guarded {
  group: string;
  resource: string;
  namespace: string | null;
  /** The part of the object the verb reaches: `exec` in `pods/exec`. */
  subresource?: string;
  /**
   * The object the action is on, or `null` for one that does not exist yet.
   * Required: a Role may grant a verb on named objects alone, and RBAC
   * refuses the nameless question for those.
   */
  name: string | null;
}

/** One question for the authorizer: may this user `verb` this. */
export interface Asked extends Guarded {
  verb: GuardedVerb;
}

export function guardedOf(
  kind: string,
  namespace: string | null,
  name: string | null
): Guarded | null {
  const known = toKind(kind);
  if (!known) return null;
  const { group, resource, namespaced } = listQueryFor(known);
  if (namespaced && !namespace) return null;
  return { group, resource, namespace: namespaced ? namespace : null, name };
}

/** The refusal memory's key for one verb on one resource. */
export function deniedRead(verb: GuardedVerb, on: Guarded): string {
  return readOf(MAY, [
    verb,
    on.group,
    on.resource,
    on.namespace,
    on.name,
    ...(on.subresource ? [on.subresource] : []),
  ])!;
}

/**
 * A refusal learned by trying, kept only once the authorizer confirms it. An
 * admission webhook, a quota and PodSecurity answer 403 as well, and those
 * are about this object, not about what this user may do.
 */
export function noteDenied(
  verb: GuardedVerb,
  on: Guarded | null,
  error: unknown
): void {
  if (!on || !isRefusal(error)) return;
  const connection = currentConnection();
  commands.checkAccess([questionOf({ ...on, verb })]).then(
    ([answer]) => {
      if (answer?.allowed === false)
        noteRefusal(deniedRead(verb, on), error, connection);
    },
    () => {}
  );
}

function questionOf({
  verb,
  group,
  resource,
  namespace,
  subresource,
  name,
}: Asked) {
  return {
    verb,
    group,
    resource,
    namespace,
    subresource,
    name: name ?? undefined,
  };
}

/**
 * The authorizer's answer to each of `asked`, in order; `null` where it
 * would not say. The one way to ask outside this module: an `Asked` has to
 * state the object's name, or that there is none.
 */
export async function askAccess(
  asked: readonly Asked[]
): Promise<(boolean | null)[]> {
  const answers = await commands.checkAccess(asked.map(questionOf));
  return asked.map((_, at) => answers[at]?.allowed ?? null);
}

/**
 * Asks the cluster's access review, once per connection, each of `asked`.
 * A "no" goes to the refusal memory; a review that would not answer, or
 * could not be asked, leaves none there, so the action stays offered with
 * no claim about it. A "no" from before a renewal stands until then.
 */
export function useAccessReview(asked: readonly Asked[]): void {
  const connection = useClusterStore((s) => s.connectionAttemptId);
  const context = useClusterStore((s) => s.currentContext);
  const connected = useClusterStore((s) => s.isConnected);
  const rights = useRightsAsked();
  const reads = asked.map((query) => deniedRead(query.verb, query)).sort();
  useQuery({
    queryKey: queryKeys.accessReview(context, connection, rights, reads),
    enabled: connected && !!context && asked.length > 0,
    staleTime: Infinity,
    retry: false,
    refetchOnWindowFocus: false,
    queryFn: async () => {
      let answers: Awaited<ReturnType<typeof commands.checkAccess>> = [];
      try {
        answers = await commands.checkAccess(asked.map(questionOf));
        return answers.map((answer) => answer.allowed);
      } finally {
        asked.forEach((query, at) => {
          settleRefusal(
            deniedRead(query.verb, query),
            answers[at]?.allowed === false,
            `SelfSubjectAccessReview: may not ${questionWords(query)}`,
            connection
          );
        });
      }
    },
  });
}

/**
 * `create pods --subresource=exec -n shop`: the question as `kubectl auth
 * can-i` takes it. `pods/exec` there names a pod called exec, and the answer
 * to that is no wherever only the subresource is granted. Asked of the
 * cluster on screen: another cluster's answer is about another cluster.
 */
function questionWords(asked: Asked): string {
  const resource = asked.group
    ? `${asked.resource}.${asked.group}`
    : asked.resource;
  return [
    asked.verb,
    asked.name ? `${resource}/${word(asked.name)}` : resource,
    ...(asked.subresource ? [`--subresource=${asked.subresource}`] : []),
    // Without a namespace kubectl asks in the context's own, where a Role
    // can say yes to what the cluster-wide question was told no.
    ...(asked.namespace ? ["-n", word(asked.namespace)] : ["--all-namespaces"]),
  ].join(" ");
}

const checkOf = (asked: Asked, cli: CliTarget) =>
  cliLine("kubectl", cli, `auth can-i ${questionWords(asked)}`);

const explainCheck = (t: T, cli: CliTarget, reason: string) => {
  if (cli.pathHidden) return `${reason} ${t("action", "cliExample")}`;
  if (cli.why)
    return `${reason} ${t("audit", "cliFilesUnread", { why: cli.why })}`;
  return reason;
};

/** Why `verb` on `on` is not this user's to run, as `kubectl auth can-i` would ask it. */
export function deniedWords(
  t: T,
  verb: GuardedVerb,
  on: Guarded,
  cli: CliTarget
): string {
  return explainCheck(
    t,
    cli,
    t("action", "notPermitted", { check: checkOf({ ...on, verb }, cli) })
  );
}

/**
 * Why each of `asked` is not this user's to run, in the same order: a
 * reason where the review said no, nothing where it said yes or could not
 * say. `null` asks nothing.
 */
export function useDeniedOf(
  asked: readonly (Asked | null)[]
): (string | undefined)[] {
  const t = useT();
  const cli = useCliTarget();
  const connection = useClusterStore((s) => s.connectionAttemptId);
  const real = asked.filter((query): query is Asked => query !== null);
  useAccessReview(real);
  const refused = useRefusedAmong(
    connection,
    real.map((query) => deniedRead(query.verb, query))
  );
  return asked.map((query) =>
    query && refused.has(deniedRead(query.verb, query))
      ? deniedWords(t, query.verb, query, cli)
      : undefined
  );
}

/** Whether this user may delete and patch `on`, each refusal with its reason. */
export function useDenied(
  on: Guarded | null
): Partial<Record<(typeof GUARDED)[number], string>> {
  const [remove, patch] = useDeniedOf(
    GUARDED.map((verb) => (on ? { ...on, verb } : null))
  );
  return { delete: remove, patch };
}

/**
 * What a pod's own actions ask, as one review every surface that draws them
 * shares: the peek, the row menu, the palette, the page and the dialogs.
 */
function podAsks(
  namespace: string | null,
  pod: string | null
): (Asked | null)[] | null {
  if (!namespace) return null;
  const pods = { group: "", resource: "pods", namespace };
  const named = pod ? { ...pods, name: pod } : null;
  return [
    named && { ...named, verb: "patch", subresource: "ephemeralcontainers" },
    // A debug copy is a new pod, and a create carries no name to match.
    { ...pods, name: null, verb: "create" },
    named && { ...named, verb: "create", subresource: "exec" },
    named && { ...named, verb: "create", subresource: "portforward" },
  ];
}

/**
 * Why nothing that enters a container can start in this session, whatever
 * the authorizer says: it reaches the cluster through `kubectl proxy`, whose
 * default `--reject-paths` answers every exec and attach with a bare 403.
 * Port forwards and logs pass.
 */
function useProxyRefusal(): string | undefined {
  const t = useT();
  const through = useClusterStore((s) => s.connectedThrough);
  return through === "kubectl_proxy"
    ? t("action", "notThroughKubectlProxy")
    : undefined;
}

export interface PodDenied {
  /** An ephemeral debug container, `kubectl debug` without `--copy-to`. */
  ephemeral?: string;
  /** A debug copy of the pod, which is a new pod. */
  copy?: string;
  /** Debug at all: only when neither way is open. */
  debug?: string;
  shell?: string;
  portForward?: string;
}

/**
 * Why each of `pod`'s own actions is not this user's to run in `namespace`.
 * With no pod named, only the copy is asked: it alone is about no pod yet.
 */
export function usePodDenied(
  namespace: string | null,
  pod: string | null
): PodDenied {
  const t = useT();
  const cli = useCliTarget();
  const asks = podAsks(namespace, pod);
  const [ephemeral, copy, shell, portForward] = useDeniedOf(
    asks ?? [null, null, null, null]
  );
  // A debug container or a copy is entered by an exec, so the proxy shuts
  // those ways too: started there, they are pods nobody can get into.
  const proxy = useProxyRefusal();
  const debug =
    asks?.[0] && asks[1] && ephemeral && copy
      ? explainCheck(
          t,
          cli,
          t("action", "notPermittedEither", {
            check: checkOf(asks[0], cli),
            other: checkOf(asks[1], cli),
          })
        )
      : undefined;
  return {
    ephemeral: proxy ?? ephemeral,
    copy: proxy ?? copy,
    debug: proxy ?? debug,
    shell: proxy ?? shell,
    portForward,
  };
}

/**
 * The namespace a node's debug pod goes into unless the reader types another:
 * the one in view, else the kubeconfig context's, else `default`, as
 * `kubectl debug node` picks.
 */
export function useNodeDebugNamespace(): string {
  const scope = useClusterStore((s) => s.namespaceScope);
  const configured = useClusterStore(
    (s) => s.contexts.find((c) => c.name === s.currentContext)?.namespace
  );
  return scope[0] ?? seedScope(configured)[0] ?? "default";
}

/**
 * Why a node's debug pod is not this user's to start in `namespace`: it is a
 * new pod there, and the app's way into it afterwards is an exec.
 */
export function useNodeDebugDenied(
  namespace: string | null
): string | undefined {
  // The debug pod is new and named by the cluster, so neither question has a name.
  const pods = namespace
    ? { group: "", resource: "pods", namespace, name: null }
    : null;
  const [create, exec] = useDeniedOf(
    pods
      ? [
          { ...pods, verb: "create" },
          { ...pods, verb: "create", subresource: "exec" },
        ]
      : [null, null]
  );
  const proxy = useProxyRefusal();
  return proxy ?? create ?? exec;
}

/** Why the cluster will not take an edited manifest of this object from this user. */
export function useEditDenied(
  key: { kind: string; name: string; namespace?: string | null } | null
): string | undefined {
  return useDenied(key && guardedOf(key.kind, key.namespace ?? null, key.name))
    .patch;
}

/**
 * Why `verb` is refused on a list row: the authorizer's "no" about that row,
 * asked by its menu, its peek or its page. A nameless "no" says nothing of a
 * row a Role grants by name, so a row nobody has asked about stays offered.
 */
export function useRowDenial(
  list: ListQuery | null,
  verb: GuardedVerb
): (row: { name: string; namespace?: string | null }) => string | undefined {
  const t = useT();
  const cli = useCliTarget();
  const connection = useClusterStore((s) => s.connectionAttemptId);
  const refused = useRefusedReads(connection);
  const group = list?.group;
  const resource = list?.resource;
  const namespaced = list?.namespaced;
  return useCallback(
    (row) => {
      if (group === undefined || resource === undefined) return undefined;
      const on = {
        group,
        resource,
        namespace: namespaced ? (row.namespace ?? null) : null,
        name: row.name,
      };
      return refused.has(deniedRead(verb, on))
        ? deniedWords(t, verb, on, cli)
        : undefined;
    },
    [group, resource, namespaced, verb, refused, t, cli]
  );
}
