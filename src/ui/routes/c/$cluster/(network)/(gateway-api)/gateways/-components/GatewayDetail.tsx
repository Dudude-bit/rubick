/**
 * A Gateway, read as the thing that serves: its listeners — its own and the
 * ones ListenerSets contribute, told apart — the addresses a controller
 * gave it, and the routes attached to it, each with that controller's own
 * verdict.
 *
 * The class claim is drawn with its three honest states: claimed, refused,
 * and the one that ruins clusters quietly — a GatewayClass nothing ever
 * answered for, which is not an error anywhere and serves no traffic.
 */

import { changesTab } from "../../../../-changes/changes-tab";
import { useMemo } from "react";
import { DeleteAction } from "../../../../-object/DeleteAction";
import { useQuery } from "@tanstack/react-query";
import { Info, Route as RouteGlyph, Tag } from "lucide-react";

import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  CopyableAddresses,
  CopyableValue,
} from "@/components/ui/copyable-value";
import { Section, SectionHeader } from "@/components/ui/section";
import { Reading } from "@/components/ui/states";
import { Unknown } from "@/components/ui/unknown";
import { yamlTab } from "../../../../-object/yaml-tab";
import { eventsTab } from "../../../../-object/events-tab";
import { useObjectEvents } from "@/hooks/useObjectEvents";
import { ResourceDetailLayout } from "../../../../-object/ResourceDetailLayout";
import { readCountMark, viewGlyph } from "@/components/object/detail-tab";
import { ResourceRef } from "@/components/object/ResourceRef";
import { ProblemSummary } from "@/components/object/detail-blocks";
import { KeyValueSection, type KeyValue } from "../../../../-object/detail-kv";
import { ROLE_TONE } from "@/components/object/key-values";
import { recordToKeyValues } from "@/components/object/key-values";
import { CertificateLine } from "../../../../-object/CertificateFacts";
import { useResourceDetail } from "@/hooks";
import { useT, type T } from "@/i18n/useT";
import { verdictOf } from "@/lib/route-verdict";
import { GATEWAY_ROUTE_KINDS } from "@/lib/route-rows";
import { useGatewayApi } from "@/hooks/useGatewayApi";
import { useGatewayShare } from "./useGatewayShare";
import { useTlsCertificates } from "@/hooks/useTlsCertificates";
import { commands } from "@/lib/commands";
import { queryKeys } from "@/lib/query-keys";
import { deliveryOfKind } from "@/lib/delivery";
import { useDeliveryIntercept } from "../../../../-delivery/useDelivery";
import { ResourceType } from "@/lib/resource-registry";
import { cautioningCondition, failingCondition } from "@/lib/condition-health";
import {
  gatewayProgrammed,
  gatewayRefusalWords,
  parentIsGateway,
  programmedWord,
} from "@/lib/route-trace";
import { ROUTING_STALE } from "@/integrations";
import type { GatewayInfo, ListenerInfo, RouteInfo } from "@/generated/types";
import { None } from "@/components/ui/none";

const ROUTE_KINDS = new Set<string>(GATEWAY_ROUTE_KINDS);

/**
 * Whether this route reaches that Gateway — named directly, or through one
 * of its `ListenerSet`s.
 *
 * Namespace is resolved the way the API resolves it: an absent parentRef
 * namespace means the route's own. The ListenerSet half matters more than it
 * looks: a maintainer who keeps his Gateway bare and puts every listener in a
 * set per app had this tab come up empty while the Overview counted his
 * routes, because they all name the set.
 */
function attachesTo(route: RouteInfo, gateway: GatewayInfo): boolean {
  return route.parentRefs.some((parent) =>
    parentIsGateway(parent, route.namespace, gateway)
  );
}

/** The Accepted verdict this Gateway's controllers gave one route. */
function acceptedBy(
  route: RouteInfo,
  gateway: GatewayInfo,
  t: T
): { text: string; tone: "ok" | "err" | "mute" } {
  const verdict = verdictOf(
    // By the same resolution as `attachesTo`: a route through a set has its
    // verdict written against the set, not against this Gateway.
    route.parents.filter((parent) =>
      parentIsGateway(parent.parent, route.namespace, gateway)
    ),
    "Accepted"
  );
  switch (verdict.state) {
    case "none":
    case "undecided":
      return { text: t("empty", "gwNoControllerShort"), tone: "mute" };
    case "false":
      return {
        text: verdict.said.reason ?? t("empty", "gwRefusedWord"),
        tone: "err",
      };
    case "true":
      return { text: t("empty", "gwAcceptedWord"), tone: "ok" };
    case "pending":
      return { text: t("empty", "gwPolicyUnknown"), tone: "mute" };
  }
}

const TONE_CLASS = {
  ok: "text-ok",
  err: "text-err",
  mute: "text-fg-fnt",
} as const;

/**
 * A certificate a listener names in its own namespace, read there. A ref
 * with no namespace means the namespace of the object the listener was
 * written in: a ListenerSet's for its listeners, not the Gateway's.
 */
function ListenerCertificate({
  home,
  name,
  hosts,
}: {
  home: string;
  name: string;
  hosts: string[];
}) {
  const read = useTlsCertificates(home, [name])?.get(name);
  return <CertificateLine read={read} hosts={hosts} />;
}

function ListenerRows({ gateway }: { gateway: GatewayInfo }) {
  const t = useT();
  const homeOf = (listener: ListenerInfo) =>
    listener.fromListenerSet?.namespace ?? gateway.namespace;

  const broken = (listener: ListenerInfo) =>
    failingCondition(listener.conditions);
  const caution = (listener: ListenerInfo) =>
    cautioningCondition(listener.conditions);

  return (
    <Section>
      <SectionHeader
        title={t("columns", "listeners")}
        count={gateway.listeners.length}
      />
      {gateway.listeners.length === 0 ? (
        <p className="text-xs text-fg-fnt">{t("empty", "gwNoListeners")}</p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("columns", "name")}</TableHead>
              <TableHead>{t("columns", "protocol")}</TableHead>
              <TableHead>{t("columns", "port")}</TableHead>
              <TableHead>{t("columns", "hostname")}</TableHead>
              <TableHead>TLS</TableHead>
              <TableHead>{t("columns", "routesFrom")}</TableHead>
              <TableHead>{t("columns", "attached")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {gateway.listeners.map((listener) => (
              <TableRow
                key={`${listener.fromListenerSet ? `${listener.fromListenerSet.namespace}/${listener.fromListenerSet.name}` : ""}/${listener.name}`}
                data-quiet
              >
                <TableCell className="text-fg-mut">
                  {listener.name}
                  {listener.fromListenerSet && (
                    <span className="text-fg-fnt">
                      {" · "}
                      {t("empty", "fromListenerSet", {
                        name: listener.fromListenerSet.name,
                      })}
                    </span>
                  )}
                  {broken(listener) ? (
                    <span className="text-err">
                      {" "}
                      · {broken(listener)?.reason ?? t("empty", "brokenWord")}
                    </span>
                  ) : (
                    caution(listener) && (
                      <span className="text-warn">
                        {" "}
                        · {caution(listener)?.reason ?? caution(listener)?.type}
                      </span>
                    )
                  )}
                </TableCell>
                <TableCell className="text-fg-fnt">
                  {listener.protocol}
                </TableCell>
                <TableCell className="font-mono text-fg">
                  {listener.port}
                </TableCell>
                <TableCell className="font-mono text-fg-mut">
                  {/* An unset hostname is the catch-all, and saying so beats
                      an empty cell that reads as "serves nothing". */}
                  {listener.hostname ? (
                    <CopyableValue
                      value={listener.hostname}
                      label={t("action", "copyListenerHostname", {
                        host: listener.hostname,
                      })}
                      className="text-xs"
                    />
                  ) : (
                    t("empty", "gwAllHosts")
                  )}
                </TableCell>
                <TableCell>
                  {listener.tlsMode === null ? (
                    <None />
                  ) : (
                    <span className="text-fg-mut">
                      {listener.tlsMode}
                      {/* A cross-namespace ref is named and left to the
                          listener's ResolvedRefs: whether a ReferenceGrant
                          allows it is the controller's verdict. */}
                      {listener.certificateRefs.map((ref) =>
                        (ref.namespace ?? homeOf(listener)) ===
                        homeOf(listener) ? (
                          <ListenerCertificate
                            key={ref.name}
                            home={homeOf(listener)}
                            name={ref.name}
                            hosts={listener.hostname ? [listener.hostname] : []}
                          />
                        ) : (
                          <span
                            key={`${ref.namespace}/${ref.name}`}
                            className="block text-fg-fnt"
                          >
                            <ResourceRef
                              kind="Secret"
                              name={ref.name}
                              namespace={ref.namespace}
                              showKind={false}
                              showNamespace
                            />
                            {" ("}
                            {t("readings", "certCrossNamespace")}
                            {")"}
                          </span>
                        )
                      )}
                    </span>
                  )}
                </TableCell>
                <TableCell className="text-fg-fnt">
                  {/* The spec default is Same; kept as written, because an
                      absent field is the API's default and not something a
                      controller said. */}
                  {listener.allowedNamespaces ?? t("empty", "sameDefault")}
                </TableCell>
                <TableCell className="font-mono text-fg-mut">
                  {listener.attachedRoutes ?? (
                    <span className="text-fg-fnt">
                      {t("empty", "unknownLower")}
                    </span>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </Section>
  );
}

export function GatewayDetail() {
  const t = useT();
  const {
    name,
    namespace,
    resource: gateway,
    isLoading,
    error,
    yaml,
    copyYaml,
    activeTab,
    setActiveTab,
    goBack,
    deleteMutation,
    freshness,
    refetch,
  } = useResourceDetail<GatewayInfo>({
    resourceKind: ResourceType.Gateway,
    fetchResource: (name, ns) => commands.getGateway(name, ns),
    deleteResource: (name, ns, uid) => commands.deleteGateway(name, ns, uid),
    defaultTab: "overview",
  });

  const detectionQuery = useGatewayApi();
  const detection = detectionQuery.data;
  const deliveryQuery = deliveryOfKind(ResourceType.Gateway, gateway);
  const intercept = useDeliveryIntercept(deliveryQuery);
  const share = useGatewayShare(gateway);

  // The class claim, resolved the way IngressClass claiming is: the class
  // carries the controller that answers for it, and Accepted is that
  // controller's signature. Unknown or absent is the honest third state.
  const classes = useQuery({
    queryKey: queryKeys.gatewayClasses(),
    queryFn: commands.listGatewayClasses,
    staleTime: ROUTING_STALE,
    enabled: !!gateway,
  });
  const gatewayClass = classes.data?.find(
    (entry) => entry.name === gateway?.className
  );

  // Every route of every served kind, unscoped: routes attach across
  // namespaces, and a namespace-scoped list would call them absent.
  const routeKinds = (detection?.kinds ?? [])
    .map((kind) => kind.kind)
    .filter((kind) => ROUTE_KINDS.has(kind));
  const routes = useQuery({
    queryKey: ["gateway-attached-routes", ...routeKinds],
    queryFn: async () => {
      const lists = await Promise.all(
        routeKinds.map((kind) => commands.listGatewayRoutes(kind, null))
      );
      return lists.flat();
    },
    staleTime: ROUTING_STALE,
    enabled: routeKinds.length > 0,
  });
  const attached = useMemo(
    () =>
      gateway
        ? (routes.data ?? []).filter((route) => attachesTo(route, gateway))
        : [],
    [routes.data, gateway]
  );

  const events = useObjectEvents(ResourceType.Gateway, name, namespace, {
    refresh: "overview",
  });

  const programmed = gateway ? gatewayProgrammed(gateway) : undefined;
  const word = gateway ? programmedWord(gateway, t) : null;

  const classFact: KeyValue = (() => {
    // The name is a reference only where the object is there to open —
    // "no such GatewayClass" linking to a 404 would undercut its own words.
    const named = (tail: string) => (
      <span className="inline-flex flex-wrap items-baseline gap-x-1">
        <ResourceRef
          kind={ResourceType.GatewayClass}
          name={gateway?.className ?? ""}
          showKind={false}
        />
        <span>{tail}</span>
      </span>
    );
    if (!classes.data || !gateway) {
      return {
        label: t("columns", "class"),
        value: gateway?.className || <None />,
      };
    }
    if (!gatewayClass) {
      return {
        label: t("columns", "class"),
        value: `${gateway.className || t("empty", "noneLower")} (${t("empty", "noSuchGatewayClass")})`,
        tone: "err" as const,
      };
    }
    if (gatewayClass.accepted === true) {
      return {
        label: t("columns", "class"),
        value: named(
          `(${t("empty", "claimedBy", { name: gatewayClass.controllerName })})`
        ),
      };
    }
    if (gatewayClass.accepted === false) {
      return {
        label: t("columns", "class"),
        value: named(
          `(${t("empty", "refusedBy", { name: gatewayClass.controllerName })})`
        ),
        tone: "err" as const,
      };
    }
    return {
      label: t("columns", "class"),
      value: named(`(${t("empty", "noControllerClaimed")})`),
      tone: "warn" as const,
    };
  })();

  const facts: KeyValue[] = [
    classFact,
    ...(word
      ? [
          {
            label: t("columns", "programmed"),
            value: word.text,
            tone: ROLE_TONE[word.role],
          },
        ]
      : []),
    {
      label: t("columns", "addresses"),
      value: (
        <CopyableAddresses
          values={gateway?.addresses ?? []}
          label={t("columns", "gatewayAddress")}
          empty={t("empty", "nonePublished")}
        />
      ),
    },
    // The version this object was actually read at, said only where it is
    // not the current one — an old bundle is a fact about the cluster the
    // reader should not have to discover in a diff.
    ...(gateway && !gateway.apiVersion.endsWith("/v1")
      ? [
          {
            label: t("columns", "readAt"),
            value: gateway.apiVersion,
            tone: "warn" as const,
          },
        ]
      : []),
    ...(detection?.mixedBundle
      ? [
          {
            label: t("columns", "crdBundle"),
            value: t("empty", "mixedCrdBundle"),
            tone: "warn" as const,
          },
        ]
      : []),
    ...(detection?.installed && detection.mixedBundle === null
      ? [
          {
            label: t("columns", "crdBundle"),
            value: t("empty", "crdBundleUnread"),
          },
        ]
      : []),
  ];

  const tabs = [
    {
      id: "overview",
      label: t("nav", "overview"),
      glyph: viewGlyph(Info),
      content: (
        <>
          <KeyValueSection
            title={t("columns", "gateway")}
            items={facts}
            className="max-w-lg"
          />
          {gateway && <ListenerRows gateway={gateway} />}
        </>
      ),
    },
    {
      id: "routes",
      label: t("nav", "routes"),
      glyph: viewGlyph(RouteGlyph),
      // A refused cluster-wide route read is unknown, not zero: no tab digit
      // and no header count while the body says "could not read", the same way
      // the routes list page and the sidebar treat it.
      mark: readCountMark(
        routes.data && !(routes.isError && attached.length === 0)
          ? attached.length
          : null,
        null
      ),
      content: (
        <Section>
          <SectionHeader
            title={t("nav", "attachedRoutes")}
            count={
              routes.isError && attached.length === 0
                ? undefined
                : attached.length
            }
          />
          {detectionQuery.isLoading ? (
            <Reading>{t("empty", "readingRoutes")}</Reading>
          ) : routeKinds.length === 0 ? (
            <p className="text-xs text-fg-fnt">
              {t("empty", "gwNoRouteKinds")}
            </p>
          ) : routes.isLoading ? (
            <Reading>{t("empty", "readingRoutes")}</Reading>
          ) : routes.isError ? (
            <Unknown
              question={t("empty", "gwRoutesUnreadable")}
              error={routes.error}
              onRetry={() => routes.refetch()}
            />
          ) : attached.length === 0 ? (
            <p className="text-xs text-fg-fnt">
              {t("empty", "gwNoRouteNames")}
            </p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("columns", "kind")}</TableHead>
                  <TableHead>{t("columns", "route")}</TableHead>
                  <TableHead>{t("columns", "hostnames")}</TableHead>
                  <TableHead>{t("columns", "accepted")}</TableHead>
                  <TableHead>{t("columns", "rules")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {attached.map((route) => {
                  const verdict = gateway
                    ? acceptedBy(route, gateway, t)
                    : ({
                        text: t("empty", "unknownLower"),
                        tone: "mute",
                      } as const);
                  return (
                    <TableRow
                      key={`${route.kind}/${route.namespace}/${route.name}`}
                      data-quiet
                    >
                      <TableCell className="text-fg-fnt">
                        {route.kind}
                      </TableCell>
                      <TableCell>
                        <ResourceRef
                          kind={route.kind}
                          name={route.name}
                          namespace={route.namespace}
                          showKind={false}
                        />
                      </TableCell>
                      <TableCell className="font-mono text-fg-mut">
                        {route.hostnames.length > 0
                          ? route.hostnames.join(", ")
                          : t("empty", "gwAllHostsListenerServes")}
                      </TableCell>
                      <TableCell>
                        <span className={TONE_CLASS[verdict.tone]}>
                          {verdict.text}
                        </span>
                      </TableCell>
                      <TableCell className="text-fg-fnt">
                        {route.rules.length}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </Section>
      ),
    },
    {
      id: "metadata",
      label: t("nav", "metadata"),
      glyph: viewGlyph(Tag),
      content: (
        <>
          <KeyValueSection
            title={t("columns", "labels")}
            count={Object.keys(gateway?.labels ?? {}).length}
            items={recordToKeyValues(gateway?.labels ?? {})}
            emptyMessage={t("empty", "noLabels")}
          />
          <KeyValueSection
            title={t("columns", "annotations")}
            count={Object.keys(gateway?.annotations ?? {}).length}
            items={recordToKeyValues(gateway?.annotations ?? {})}
            emptyMessage={t("empty", "noAnnotations")}
          />
        </>
      ),
    },
    eventsTab(events, t, { kind: ResourceType.Gateway, name: name ?? "" }),
    changesTab(
      gateway
        ? {
            kind: "Gateway",
            group: "gateway.networking.k8s.io",
            name: gateway.name,
            namespace: gateway.namespace,
            createdAt: gateway.createdAt,
          }
        : null,
      t
    ),
    yamlTab({
      title: "Gateway YAML",
      yaml,
      resourceKind: ResourceType.Gateway,
      resourceName: name || "",
      namespace,
      onCopy: copyYaml,
    }),
  ];

  return (
    <ResourceDetailLayout
      freshness={freshness}
      resource={gateway}
      share={share}
      isLoading={isLoading}
      error={error}
      onRetry={refetch}
      resourceKind={ResourceType.Gateway}
      title={gateway?.name || ""}
      namespace={gateway?.namespace}
      createdAt={gateway?.createdAt}
      badges={
        gateway && (
          <span className="text-caption text-fg-mut">{gateway.className}</span>
        )
      }
      summary={
        gateway &&
        programmed?.status === "False" && (
          <ProblemSummary
            headline={t("empty", "gwNotProgrammedTitle")}
            detail={gatewayRefusalWords(gateway, programmed, t)}
          />
        )
      }
      onBack={goBack}
      tabs={tabs}
      activeTab={activeTab}
      onTabChange={setActiveTab}
      delivery={deliveryQuery}
      actions={
        <DeleteAction
          kind={ResourceType.Gateway}
          name={gateway?.name || ""}
          namespace={gateway?.namespace}
          detail={gateway}
          intercept={intercept("Delete")}
          mutation={deleteMutation}
        />
      }
    />
  );
}
