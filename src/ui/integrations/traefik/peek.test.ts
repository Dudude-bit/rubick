import { describe, expect, it } from "vite-plus/test";

import type { CustomResourceDetailInfo } from "@/generated/types";
import { peekIngressRoute, peekMiddleware } from "./peek";

import { queryKeys } from "@/lib/query-keys";
import { testQueryClient } from "@/test/render";
import { translate } from "@/i18n";
import type { T } from "@/i18n/useT";

/** The English catalogue — what these expectations are written in. */
const t: T = (section, key, values) => translate("en", section, key, values);

const resource = (
  spec: unknown,
  kind = "IngressRoute"
): CustomResourceDetailInfo =>
  ({
    name: "api-ingressroute",
    namespace: "backend",
    kind,
    apiVersion: "traefik.io/v1alpha1",
    spec,
    status: null,
    labels: {},
    annotations: {},
    createdAt: null,
    ownerReferences: [],
  }) as unknown as CustomResourceDetailInfo;

const rows = (
  summary: ReturnType<typeof peekIngressRoute>,
  title: string
): Array<[unknown, unknown]> =>
  (summary.groups.find((group) => group.title === title)?.items ?? []).map(
    (item) => [item.label, item.value]
  );

describe("what an IngressRoute peek says", () => {
  /**
   * The reported gap, against the reported object: everything anybody opens
   * the peek for — the rule, the priority, the services, the middlewares —
   * is in the spec, and the generic flattener showed "routes: 1 entries".
   */
  it("reads the whole route out of the spec", () => {
    const summary = peekIngressRoute(
      resource({
        entryPoints: ["web"],
        routes: [
          {
            kind: "Rule",
            match: "Host(`api.example.com`, `api.example.org`)",
            middlewares: [{ name: "canonical-host" }, { name: "compress" }],
            priority: 120,
            services: [{ name: "api", port: 8080 }],
          },
        ],
      }),
      t
    );

    expect(rows(summary, "Routing")).toContainEqual(["Entry points", "web"]);

    const route = rows(summary, "Route");
    expect(route).toContainEqual([
      "Match",
      "Host(`api.example.com`, `api.example.org`)",
    ]);
    expect(route).toContainEqual([
      "Hosts",
      "api.example.com · api.example.org",
    ]);
    expect(route).toContainEqual(["Priority", "120"]);
    // The Service and the middlewares are links now — the next hops down —
    // so the assertion is that the rows exist, not their rendered nodes.
    expect(route.map(([label]) => label)).toContain("Service");
    expect(route.map(([label]) => label)).toContain("Middlewares");
  });

  /** An unset priority is still an answer: Traefik's rule-length default. */
  it("states the defaulted priority rather than omitting it", () => {
    const match = "Host(`shop.example.com`)";
    const summary = peekIngressRoute(
      resource({
        routes: [{ match, services: [{ name: "web", port: 80 }] }],
      }),
      t
    );

    expect(rows(summary, "Route")).toContainEqual([
      "Priority",
      `${match.length}: the rule's length, Traefik's default`,
    ]);
  });

  /** `tls: {}` means the default certificate, not "no TLS". */
  it("reads the three spellings of TLS apart", () => {
    const bare = peekIngressRoute(resource({ routes: [] }), t);
    expect(rows(bare, "Routing")).toContainEqual([
      "TLS",
      "none declared, though an entry point may still carry it",
    ]);

    const named = peekIngressRoute(
      resource({ routes: [], tls: { secretName: "wildcard-tls" } }),
      t
    );
    expect(rows(named, "Routing")).toContainEqual(["TLS", "wildcard-tls"]);

    const empty = peekIngressRoute(resource({ routes: [], tls: {} }), t);
    expect(rows(empty, "Routing")).toContainEqual([
      "TLS",
      "the proxy's default certificate",
    ]);
  });
});

describe("what a Middleware peek says", () => {
  /** Refresh can share a nested list but replace its parent with a dictionary without toString. */
  it("renders nested middleware values after a partial refresh", () => {
    const read = (depth: number) =>
      resource(
        {
          ipAllowList: { ipStrategy: { depth, excludedIPs: ["127.0.0.1/32"] } },
          chain: { middlewares: [{ name: "auth", toString: "label" }] },
          basicAuth: { users: ["example:withheld"] },
        },
        "Middleware"
      );
    const client = testQueryClient();
    const key = queryKeys.customResource(
      "middlewares.traefik.io",
      "backend",
      "api-ingressroute"
    );
    client.setQueryData(key, read(1));
    const updated = client.setQueryData<CustomResourceDetailInfo>(
      key,
      read(2)
    )!;
    const peek = peekMiddleware(updated, t);
    expect(rows(peek, "ipAllowList")).toContainEqual([
      "ipStrategy",
      '{"depth":2,"excludedIPs":["127.0.0.1/32"]}',
    ]);
    expect(rows(peek, "chain")).toContainEqual([
      "middlewares",
      '{"name":"auth","toString":"label"}',
    ]);
    expect(rows(peek, "basicAuth")).toContainEqual(["users", "…"]);
  });

  it("names the type and its settings", () => {
    const summary = peekMiddleware(
      resource(
        { redirectRegex: { regex: "^https?://x/(.*)", replacement: "/$1" } },
        "Middleware"
      ),
      t
    );

    const items = rows(summary, "redirectRegex");
    expect(items).toContainEqual(["regex", "^https?://x/(.*)"]);
    expect(items).toContainEqual(["replacement", "/$1"]);
  });
});
