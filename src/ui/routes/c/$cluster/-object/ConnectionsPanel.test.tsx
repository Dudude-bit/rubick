import type { ReactElement } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { act, screen } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";

import { renderWithRouter } from "@/test/render";
import { ConnectionsPanel } from "./ConnectionsPanel";
import type { ConnectionsQuery } from "@/hooks/useConnections";
import type { ObjectRef, ResourceConnections } from "@/generated/types";

/**
 * Inside a query client, because the frame now asks a capability where this
 * object came from. With nothing installed it answers "nothing", which is the
 * state this whole file's cluster is in and exactly what it must draw.
 */
const wrap = (ui: ReactElement) =>
  renderWithRouter(ui, {
    at: "/c/prod/deployments/k8s-gui-test/mounts-demo",
    route: "/c/$cluster/$resource/$namespace/$name",
  });

const subject: ObjectRef = {
  kind: "Deployment",
  name: "mounts-demo",
  namespace: "k8s-gui-test",
  existence: "present",
  facts: null,
};

const query = (
  state: Partial<{
    data: ResourceConnections;
    error: Error | null;
    isPending: boolean;
  }>
) =>
  ({
    data: undefined,
    error: null,
    isPending: false,
    ...state,
  }) as ConnectionsQuery;

const answered = (
  parts: Partial<Omit<ResourceConnections, "subject">>
): ResourceConnections => ({
  subject,
  edges: [],
  stops: [],
  published: [],
  notLookedAt: [],
  ...parts,
});

describe("ConnectionsPanel", () => {
  it("draws the kinds it never asked about", async () => {
    /** The one group most likely to be dropped as noise. Without it, an
     *  absent Autoscaling section reads as "no HPA scales this Deployment",
     *  which is a claim the app cannot make: it has never read one. If this
     *  fails, the view has gone from honest to confident. */
    await wrap(
      <ConnectionsPanel
        query={query({
          data: answered({
            notLookedAt: [
              {
                kind: "HorizontalPodAutoscaler",
                why: {
                  says: "unanswered",
                  version: "autoscaling/v2",
                  said: "404",
                },
              },
              {
                kind: "PodDisruptionBudget",
                why: { says: "unanswered", version: "policy/v1", said: "403" },
              },
            ],
          }),
        })}
      />
    );

    expect(screen.getByText("Not looked at")).toBeInTheDocument();
    expect(screen.getByText("Autoscaling")).toBeInTheDocument();
    expect(screen.getByText("Disruption budget")).toBeInTheDocument();
    expect(
      screen.getByText(
        /asked for autoscaling\/v2 and the cluster did not answer/
      )
    ).toBeInTheDocument();
  });

  it("says a name was read off a pod spec rather than looked up", async () => {
    /** A ConfigMap the app never listed and a ConfigMap that exists arrive
     *  here identical. Dropping the note is how a typo in a volume name
     *  starts looking like a healthy mount. */
    await wrap(
      <ConnectionsPanel
        query={query({
          data: answered({
            edges: [
              {
                from: subject,
                to: {
                  kind: "ConfigMap",
                  name: "demo-config",
                  namespace: "k8s-gui-test",
                  existence: "notChecked",
                  facts: null,
                },
                relation: {
                  verb: "uses",
                  usages: [
                    {
                      how: "mount",
                      container: "app",
                      path: "/etc/app",
                      readOnly: false,
                      subPath: null,
                      volume: "config",
                      projected: false,
                      optional: false,
                    },
                  ],
                },
              },
            ],
          }),
        })}
      />
    );

    expect(screen.getByText("mounted at /etc/app")).toBeInTheDocument();
    expect(screen.getByText("not checked")).toBeInTheDocument();
  });

  /**
   * Argo CD's optional Secrets read "not in this namespace" in red here and
   * on the map, while the pod ran without them and the Environment section
   * said so. Fails if an object every use of which is optional is drawn
   * red, or one that is not loses its red.
   */
  it("says a missing object the pod may start without is optional, in the warning tone", async () => {
    const secret = (name: string) => ({
      kind: "Secret",
      name,
      namespace: "k8s-gui-test",
      existence: "missing" as const,
      facts: null,
    });
    const mount = (volume: string, optional: boolean) => ({
      how: "mount" as const,
      container: "app",
      path: `/etc/${volume}`,
      readOnly: true,
      subPath: null,
      volume,
      projected: false,
      optional,
    });
    await wrap(
      <ConnectionsPanel
        query={query({
          data: answered({
            edges: [
              {
                from: subject,
                to: secret("dex-tls"),
                relation: { verb: "uses", usages: [mount("tls", true)] },
              },
              {
                from: subject,
                to: secret("db-password"),
                relation: { verb: "uses", usages: [mount("db", false)] },
              },
            ],
          }),
        })}
      />
    );
    const [optional, required] = screen.getAllByText(
      "does not exist in this namespace"
    );
    expect(optional).toHaveClass("text-warn");
    expect(required).toHaveClass("text-err");
    expect(
      screen.getAllByText("optional, so the pod starts without it")
    ).toHaveLength(1);
  });

  it("tells an answered nothing apart from a question never asked", async () => {
    /** Three states, three screens. An empty page that only says "nothing"
     *  is indistinguishable from one that failed, so the empty one states
     *  what was read as well as what was found. */
    await wrap(
      <ConnectionsPanel
        query={query({
          data: {
            subject: {
              kind: "ConfigMap",
              name: "lonely-demo",
              namespace: "k8s-gui-test",
              existence: "notChecked",
              facts: null,
            },
            edges: [],
            stops: [],
            published: [],
            notLookedAt: [],
          },
        })}
      />
    );
    expect(
      screen.getByText(/Nothing in k8s-gui-test states an edge/)
    ).toBeInTheDocument();
    expect(
      screen.getByText(/was read; none of them names it/)
    ).toBeInTheDocument();

    await wrap(<ConnectionsPanel query={query({ isPending: true })} />);
    expect(
      screen.getByText("Reading what connects to this…")
    ).toBeInTheDocument();

    await wrap(
      <ConnectionsPanel
        query={query({ error: new Error("connection refused") })}
      />
    );
    expect(screen.getByText(/connection refused/)).toBeInTheDocument();
  });

  /** checkout-worker sat on the Secret's tab as an ordinary user while the
   *  key it reads was not there; this fails if the mark is not drawn. */
  it("marks a user that reads a key the Secret does not hold", async () => {
    const secret: ObjectRef = {
      kind: "Secret",
      name: "checkout-db",
      namespace: "team-checkout",
      existence: "notChecked",
      facts: null,
    };
    await wrap(
      <ConnectionsPanel
        query={query({
          data: {
            subject: secret,
            edges: [
              {
                from: {
                  kind: "Deployment",
                  name: "checkout-worker",
                  namespace: "team-checkout",
                  existence: "present",
                  facts: null,
                },
                to: secret,
                relation: {
                  verb: "uses",
                  usages: [
                    {
                      how: "env",
                      container: "worker",
                      name: "DB_PASSWORD",
                      key: "DB_PASSWORD",
                      optional: false,
                      keyPresent: false,
                    },
                  ],
                },
              },
            ],
            stops: [],
            published: [],
            notLookedAt: [],
          },
        })}
      />
    );
    const mark = screen.getByText("key DB_PASSWORD is not in this Secret");
    expect(mark).toHaveClass("text-err");
  });

  /** The ConfigMap end of a connection said "0 keys", counting neither its users' keys nor repeated reads correctly. */
  it("counts distinct keys at both ends and keeps required omissions visible", async () => {
    const configMap = { ...subject, kind: "ConfigMap", name: "params" };
    const usages = Array.from({ length: 8 }, (_, n) => ({
      how: "env" as const,
      container: "api",
      name: `VAR_${n}`,
      key: `setting.${n % 7}`,
      keyPresent: n % 7 !== 0,
      optional: n === 0,
    }));
    const edge = {
      from: subject,
      to: configMap,
      relation: { verb: "uses" as const, usages },
    };
    for (const end of [configMap, subject]) {
      const { unmount } = await wrap(
        <ConnectionsPanel
          query={query({
            data: { ...answered({ edges: [edge] }), subject: end },
          })}
        />
      );
      expect(screen.getByText("7 keys referenced, 1 absent")).toBeVisible();
      const line = screen.getByText("key setting.0 is not in this ConfigMap");
      expect(line).toBeVisible();
      expect(line).toHaveClass("text-err");
      unmount();
    }
  });

  /** A row of mounts folded into "0 keys referenced" and hid the paths. */
  it("leaves mount paths visible even beside a folded list of keys", async () => {
    const mounts = Array.from({ length: 7 }, (_, n) => ({
      how: "mount" as const,
      container: "app",
      path: `/etc/cfg/${n}`,
      readOnly: false,
      subPath: null,
      volume: "config",
      projected: false,
      optional: false,
    }));
    const keys = Array.from({ length: 7 }, (_, n) => ({
      how: "env" as const,
      container: "app",
      name: `VAR_${n}`,
      key: `setting.${n}`,
      keyPresent: true,
      optional: false,
    }));
    for (const extra of [[], keys]) {
      const { unmount } = await wrap(
        <ConnectionsPanel
          query={query({
            data: answered({
              edges: [
                {
                  from: subject,
                  to: { ...subject, kind: "ConfigMap", name: "params" },
                  relation: { verb: "uses", usages: [...mounts, ...extra] },
                },
              ],
            }),
          })}
        />
      );
      expect(screen.getByText(/mounted at \/etc\/cfg\/6/)).toBeVisible();
      if (extra.length)
        expect(screen.getByText("7 keys referenced")).toBeVisible();
      else expect(screen.queryByText(/keys referenced/)).toBeNull();
      unmount();
    }
  });

  /**
   * argocd-cmd-params-cm drew thirty env lines by default, every key present.
   * Fails if a reference to many keys stops folding into one line that counts
   * the keys and the absent ones, or if a small one folds.
   */
  it("folds a reference to many keys into one counted line", async () => {
    const configMap: ObjectRef = {
      kind: "ConfigMap",
      name: "cmd-params",
      namespace: "k8s-gui-test",
      existence: "present",
      facts: null,
    };
    const env = (n: number) => ({
      how: "env" as const,
      container: "server",
      name: `KEY_${n}`,
      key: `key.${n}`,
      optional: false,
      keyPresent: n !== 3,
    });
    const edge = (count: number) => ({
      from: subject,
      to: configMap,
      relation: {
        verb: "uses" as const,
        usages: Array.from({ length: count }, (_, n) => env(n)),
      },
    });
    const { unmount } = await wrap(
      <ConnectionsPanel
        query={query({ data: answered({ edges: [edge(30)] }) })}
      />
    );
    const summary = screen.getByText("30 keys referenced, 1 absent");
    expect(summary.closest("details")).not.toHaveAttribute("open");
    expect(screen.getByText("key key.3 is not in this ConfigMap")).toHaveClass(
      "text-err"
    );
    unmount();

    await wrap(
      <ConnectionsPanel
        query={query({ data: answered({ edges: [edge(3)] }) })}
      />
    );
    expect(screen.queryByText(/keys referenced/)).toBeNull();
  });

  /**
   * argocd-redis listed four keys and the three optional ones it lacked row
   * by row, where a ConfigMap of the same size folds. Fails if the lines a
   * row would draw, and not only the keys it reads, decide whether it folds.
   */
  it("folds a Secret's few keys and its absent optional ones the way a ConfigMap folds", async () => {
    const secret: ObjectRef = {
      kind: "Secret",
      name: "redis",
      namespace: "k8s-gui-test",
      existence: "present",
      facts: null,
    };
    const env = (n: number) => ({
      how: "env" as const,
      container: "server",
      name: `KEY_${n}`,
      key: `key.${n}`,
      optional: n > 0,
      keyPresent: n === 0,
    });
    await wrap(
      <ConnectionsPanel
        query={query({
          data: answered({
            edges: [
              {
                from: subject,
                to: secret,
                relation: {
                  verb: "uses" as const,
                  usages: [0, 1, 2, 3].map(env),
                },
              },
            ],
          }),
        })}
      />
    );
    const summary = screen.getByText("4 keys referenced, 3 absent");
    expect(summary.closest("details")).not.toHaveAttribute("open");
  });

  /**
   * An owner reference names a group. Read by the kind alone, a pod made by
   * a namesake of a built-in controller linked to the built-in's page.
   */
  it("opens an owner by its group and draws a namesake as text while its CRD is unknown", async () => {
    const pod: ObjectRef = { ...subject, kind: "Pod", name: "web-0" };
    const owner = (group: string, name: string): ObjectRef => ({
      ...subject,
      kind: "StatefulSet",
      name,
      group,
      existence: "notChecked",
    });
    await wrap(
      <ConnectionsPanel
        query={query({
          data: {
            ...answered({
              edges: [
                {
                  from: owner("apps", "db"),
                  to: pod,
                  relation: { verb: "owns", controller: true },
                },
                {
                  from: owner("apps.kruise.io", "kruise-db"),
                  to: pod,
                  relation: { verb: "owns", controller: false },
                },
              ],
            }),
            subject: pod,
          },
        })}
      />
    );
    expect(
      await screen.findByRole("link", { name: "StatefulSet db" })
    ).toHaveAttribute("href", "/c/prod/statefulsets/k8s-gui-test/db");
    expect(
      screen.queryByRole("link", { name: "StatefulSet kruise-db" })
    ).toBeNull();
    expect(screen.getByText("StatefulSet kruise-db")).toBeInTheDocument();
  });
});

describe("a neighbourhood read that does not answer", () => {
  /**
   * The Connections tab reads the same answer the Overview's path in does.
   * Fails if it stays on "Reading what connects" for good instead of saying
   * the cluster did not answer.
   */
  it("says the cluster did not answer after ten seconds of reading", async () => {
    vi.useFakeTimers();
    try {
      await wrap(<ConnectionsPanel query={query({ isPending: true })} />);
      expect(
        screen.getByText("Reading what connects to this…")
      ).toBeInTheDocument();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      expect(
        screen.getByText(/The cluster did not answer within 10 seconds\./)
      ).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("ConnectionsPanel on a pod whose node the reader may not read", () => {
  /**
   * Marco's Connections tab drew "Runs on" as a plain link to a node his
   * access refuses, while the Overview padlocked the same node. Fails if
   * the Runs on row loses the padlock the node's own read earns it.
   */
  it("padlocks the node it runs on", async () => {
    vi.mocked(invoke).mockImplementation(async (command: string) => {
      if (command === "get_node")
        throw { code: "PERMISSION_DENIED", message: "nodes is forbidden" };
      return undefined;
    });
    const pod: ObjectRef = {
      kind: "Pod",
      name: "checkout-api-649f5449-h6x2v",
      namespace: "team-checkout",
      existence: "present",
      facts: null,
    };
    await wrap(
      <ConnectionsPanel
        query={query({
          data: {
            ...answered({}),
            subject: pod,
            edges: [
              {
                from: pod,
                to: {
                  kind: "Node",
                  name: "k3d-rubick-live-agent-0",
                  namespace: null,
                  existence: "present",
                  facts: null,
                },
                relation: { verb: "runsOn" },
              },
            ],
          },
        })}
      />
    );
    expect(await screen.findByTestId("node-refused")).toHaveAttribute(
      "aria-label",
      "Your access does not allow reading Node k3d-rubick-live-agent-0."
    );
    vi.mocked(invoke).mockImplementation(async () => undefined);
  });
});
