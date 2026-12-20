/**
 * What the Argo CD page reads, and what it costs.
 *
 * One list call answers the sidebar's count and draws every row, because an
 * `Application`'s status carries its source, its destination, its resources
 * and its last failure in the same object. The other three — ApplicationSets,
 * projects, and the controller's own workloads — are only needed by the tabs
 * that name them, and are not fetched until one is opened.
 *
 * None of it is paged. "Which of my applications is not in sync" is a
 * question about all of them, and an answer for the first fifty is a wrong
 * answer.
 */

import { useLiveQuery } from "@/hooks/useLiveQuery";

import { STALE_TIMES } from "@/lib/refresh";
import { commands } from "@/lib/commands";
import { ERROR_CODES, errorCode } from "@/lib/error-utils";
import { queryKeys } from "@/lib/query-keys";
import { useClusterStore } from "@/stores/clusterStore";
import type { CustomResourceInfo, IngressInfo } from "@/generated/types";
import { covers } from "@/lib/certificates";
import type { Saying } from "@/i18n/say";
import { listOrFailure, type ListRead } from "../ingress";
import type { ServiceRoute } from "../registry";
import { readApplication, type ArgoApp } from "./model";

export const GROUP = "argoproj.io";
export const APPLICATIONS_CRD = `applications.${GROUP}`;
export const APPLICATIONSETS_CRD = `applicationsets.${GROUP}`;
export const PROJECTS_CRD = `appprojects.${GROUP}`;

/** Every Argo component labels its own workload with this. */
const CONTROLLER_SELECTOR = "app.kubernetes.io/part-of=argocd";

export const ARGO_STALE = STALE_TIMES.resourceList;

export const APPLICATIONS_KEY = ["argocd", "applications"] as const;

export async function fetchApplications(): Promise<ArgoApp[]> {
  const objects = await commands.listCustomResources(
    APPLICATIONS_CRD,
    null,
    null,
    null
  );
  return objects.map(readApplication);
}

export function useApplications() {
  const context = useClusterStore((state) => state.currentContext);
  return useLiveQuery({
    refresh: "resourceList",
    queryKey: queryKeys.integrationData(context, ...APPLICATIONS_KEY),
    queryFn: fetchApplications,
    staleTime: ARGO_STALE,
  });
}

/**
 * An Argo install without the ApplicationSet controller has no such CRD, and
 * saying "could not be read" would call a supported install broken. Anything
 * else — a refusal above all — is a list nobody read, not an empty one.
 */
export async function fetchApplicationSets(): Promise<CustomResourceInfo[]> {
  try {
    return await commands.listCustomResources(
      APPLICATIONSETS_CRD,
      null,
      null,
      null
    );
  } catch (error) {
    if (errorCode(error) === ERROR_CODES.NOT_FOUND) return [];
    throw error;
  }
}

export function useApplicationSets() {
  const context = useClusterStore((state) => state.currentContext);
  return useLiveQuery({
    refresh: "resourceList",
    queryKey: queryKeys.integrationData(context, "argocd", "applicationsets"),
    queryFn: fetchApplicationSets,
    staleTime: ARGO_STALE,
  });
}

export function useProjects() {
  const context = useClusterStore((state) => state.currentContext);
  return useLiveQuery({
    refresh: "resourceList",
    queryKey: queryKeys.integrationData(context, "argocd", "projects"),
    queryFn: () => commands.listCustomResources(PROJECTS_CRD, null, null, null),
    staleTime: ARGO_STALE,
  });
}

export interface ArgoComponent {
  kind: "Deployment" | "StatefulSet";
  name: string;
  namespace: string;
  image: string | null;
  ready: number;
  desired: number;
}

export interface ControllerInfo {
  components: ArgoComponent[];
  /** The Ingress putting Argo's own UI on a hostname — see {@link uiFront}. */
  ui: UiFront | null;
  /** Where its workloads run, which is where `argocd-server` is too. */
  namespace: string;
  /** Why the list is empty, where every read answered and it still is. */
  problem: Saying | null;
  /**
   * The kinds whose list failed, whether or not the other found anything:
   * the application controller is a StatefulSet, so a refused StatefulSet
   * list beside a full Deployment one is a list missing its controller.
   */
  unread: Array<{ kind: ArgoComponent["kind"]; failure: Saying }>;
}

/**
 * Where Argo CD's own web UI is, and only where the cluster states it.
 *
 * This is the same judgement the image-registry link follows: an address is
 * offered when it falls out of an object mechanically, and never otherwise.
 * `argocd-server` is a ClusterIP with no route from the reader's machine, so
 * the only thing that makes the UI reachable is an Ingress somebody created
 * for it — and that Ingress states the host and whether it is served over
 * TLS. With no such Ingress there is no address to guess, and the page says
 * so rather than offering a link into a connection error.
 */
/** The Service Argo's own UI answers on, wherever it is routed from. */
export const SERVER_SERVICE = "argocd-server";

/**
 * The same address, from whatever routes `argocd-server` when no Ingress
 * does — see the `service.routes` capability.
 *
 * Three outcomes rather than a URL or nothing, because the middle one is
 * real and used to be invisible: a host this app can name but whose scheme
 * it cannot settle. Linking that host would be guessing at `https://` for
 * something that may only answer in the clear, and saying nothing about it
 * would repeat the bug this exists to fix — the reader knows the host, and
 * being told there is no address is what made the page wrong.
 */
export interface RoutedUi {
  /** Safe to link, or `null` where the scheme is not settled. */
  url: string | null;
  /** The hostname, where anything routes the Service at all. */
  host: string | null;
  /** What routes it, so the sentence can name the object. */
  via: ServiceRoute["source"] | null;
}

export function uiFromRoutes(routes: ServiceRoute[]): RoutedUi {
  // The gRPC way in serves the same Service and no browser — Argo's CLI
  // ingress pins `h2c` — so it is the UI's address only when there is no
  // other route at all.
  const browsable = routes.filter((route) => !route.h2c);
  const pool = browsable.length > 0 ? browsable : routes;
  // A route whose scheme is settled can be linked; among those, TLS wins,
  // because a host served both ways is one somebody should reach securely.
  const settled = pool.filter((route) => route.tls !== null);
  const best = settled.find((route) => route.tls) ?? settled[0] ?? pool[0];
  if (!best) return { url: null, host: null, via: null };
  return {
    url:
      best.tls === null
        ? null
        : `${best.tls ? "https" : "http"}://${best.host}${best.path === "/" ? "" : best.path}`,
    host: best.host,
    via: best.source,
  };
}

export interface UiFront {
  via: { kind: "Ingress"; name: string; namespace: string };
  host: string;
  /** `spec.tls` alone; the controller serving the Ingress may say otherwise. */
  spec: boolean;
}

export function uiFront(
  ingresses: IngressInfo[],
  namespace: string
): UiFront | null {
  for (const ingress of ingresses) {
    if (ingress.namespace !== namespace) continue;
    const serves = ingress.rules.some((rule) =>
      rule.paths.some((path) => path.backendService === SERVER_SERVICE)
    );
    if (!serves) continue;
    const rule = ingress.rules.find((candidate) => candidate.host !== "");
    if (!rule) continue;
    // `covers`, not equality: a wildcard Secret is how most people serve a
    // subdomain, and read literally this returned `http://` for a host that
    // only answers on 443.
    const spec =
      ingress.hasCatchAllTls ||
      covers(ingress.tlsHosts, rule.host) ||
      ingress.tlsConfigs.some((config) => covers(config.hosts, rule.host));
    return {
      via: {
        kind: "Ingress",
        name: ingress.name,
        namespace: ingress.namespace,
      },
      host: rule.host,
      spec,
    };
  }
  return null;
}

/** The Ingress's address once its controller has settled the scheme, if it has. */
export function uiFromFront(front: UiFront, tls: boolean | null): RoutedUi {
  return {
    url: tls === null ? null : `${tls ? "https" : "http"}://${front.host}`,
    host: front.host,
    via: front.via,
  };
}

/**
 * The way into Argo's UI: an address that can be linked, from the Ingress or
 * from a route, before a host whose scheme is not settled. An Ingress whose
 * TLS could not be read used to stand in front of a route that could be
 * linked.
 */
export function shownUi(
  viaIngress: RoutedUi | null,
  viaRoutes: RoutedUi
): RoutedUi {
  return (
    [viaIngress, viaRoutes].find((front) => front?.url) ??
    viaIngress ??
    viaRoutes
  );
}

/**
 * What a finding can say of the line-by-line diff: a link, a host it will
 * not guess a scheme for, that the address is still being read, or that
 * nothing read gives one.
 */
export type WayIn = { url: string } | { host: string } | "reading" | "none";

export function wayInto(
  front: RoutedUi,
  reading: boolean,
  app: { name: string; namespace: string }
): WayIn {
  const url = applicationUrl(front.url, app);
  if (url) return { url };
  if (front.host) return { host: front.host };
  return reading ? "reading" : "none";
}

/** The reads that failed, each with the kind it was a list of. */
function unreadOf(
  reads: Array<[ArgoComponent["kind"], ListRead<unknown>]>
): ControllerInfo["unread"] {
  return reads.flatMap(([kind, read]) =>
    read.failure ? [{ kind, failure: read.failure }] : []
  );
}

export function useController() {
  const context = useClusterStore((state) => state.currentContext);
  return useLiveQuery({
    refresh: "resourceList",
    queryKey: queryKeys.integrationData(context, "argocd", "controller"),
    queryFn: async (): Promise<ControllerInfo> => {
      const filters = {
        namespace: null,
        labelSelector: CONTROLLER_SELECTOR,
        fieldSelector: null,
        limit: null,
      };
      const [deploymentRead, statefulSetRead, ingresses] = await Promise.all([
        listOrFailure(commands.listDeployments(filters)),
        listOrFailure(commands.listStatefulsets(filters)),
        // Only where the UI answers: a refusal costs the link, not the page.
        commands.listIngresses(null).catch((): IngressInfo[] => []),
      ]);
      const deployments = deploymentRead.items;
      const statefulSets = statefulSetRead.items;

      const components: ArgoComponent[] = [
        ...deployments.map((deployment) => ({
          kind: "Deployment" as const,
          name: deployment.name,
          namespace: deployment.namespace,
          image: deployment.containers[0]?.image ?? null,
          ready: deployment.replicas.ready,
          desired: deployment.replicas.desired,
        })),
        ...statefulSets.map((set) => ({
          kind: "StatefulSet" as const,
          name: set.name,
          namespace: set.namespace,
          // The list call carries no containers for a StatefulSet, and the
          // application controller is one. Its image is on its own page.
          image: null,
          ready: set.replicas.ready,
          desired: set.replicas.desired,
        })),
      ].sort((left, right) => left.name.localeCompare(right.name));

      const namespace = components[0]?.namespace ?? "argocd";
      const unread = unreadOf([
        ["Deployment", deploymentRead],
        ["StatefulSet", statefulSetRead],
      ]);
      return {
        components,
        ui: uiFront(ingresses, namespace),
        namespace,
        problem:
          components.length === 0 && unread.length === 0
            ? {
                key: "argoNoWorkloads",
                values: { selector: CONTROLLER_SELECTOR },
              }
            : null,
        unread,
      };
    },
    staleTime: ARGO_STALE,
  });
}

/**
 * The deep link into Argo's own UI for one Application.
 *
 * The diff is the one thing Argo does better than this app could without a
 * credential, so it is handed over rather than approximated. `null` when
 * there is no address — see {@link uiFront}.
 */
export function applicationUrl(
  ui: string | null,
  app: { name: string; namespace: string }
): string | null {
  if (!ui) return null;
  return `${ui}/applications/${encodeURIComponent(app.namespace)}/${encodeURIComponent(app.name)}`;
}
