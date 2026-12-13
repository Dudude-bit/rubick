import { describe, expect, it } from "vite-plus/test";

import { translate } from "@/i18n";
import type { T } from "@/i18n/useT";
import { autoscalerReplicas, type AutoscalerFacts } from "@/lib/governance";
import type { ReactElement } from "react";

import { ScaleTargetRef } from "./AutoscalerScales";
import type { ScaleTarget } from "./scale-target";
import { ProblemSummary } from "@/components/object/detail-blocks";
import { objectFacets, objectFinding, stateOf } from "./facets";

/** The key itself, so a group is found by the catalogue key it is titled with. */
const t = ((_section: string, key: string) => key) as never;

const group = (object: unknown, title: string) =>
  objectFacets(object, t).groups.find((g) => g.title === title);

describe("what any object says about itself", () => {
  /** A manager that wrote twice is one writer, as of its latest write. */
  it("names each writer once, with its latest write", () => {
    const writers = group(
      {
        metadata: {
          managedFields: [
            {
              manager: "helm",
              operation: "Update",
              time: "2026-10-01T00:00:00Z",
            },
            {
              manager: "helm",
              operation: "Apply",
              time: "2026-10-03T00:00:00Z",
            },
            {
              manager: "kubectl",
              operation: "Update",
              time: "2026-10-02T00:00:00Z",
            },
          ],
        },
      },
      "writtenBy"
    );
    expect(writers?.items.map((item) => item.label)).toEqual([
      "helm",
      "kubectl",
    ]);
    expect(String(writers?.items[0].value)).toMatch(/^Apply/);
  });

  /** An object nobody wrote fields of has no writers group, not an empty one. */
  it("leaves out the writers of an object with no managed fields", () => {
    expect(group({ metadata: {} }, "writtenBy")).toBeUndefined();
  });

  /** The badge reads a Ready condition when no phase or state was given. */
  it("takes its state from a Ready condition", () => {
    const summary = objectFacets(
      { status: { conditions: [{ type: "Ready", status: "False" }] } },
      t
    );
    expect(summary.status).toBe("NotReady");
  });
});

describe("a conditions list on any object", () => {
  /**
   * A finished pod's PodReadyToStartContainers=False has no reason of its
   * own. Fails if the generic reader tints a condition without the ones
   * beside it, which alone say the pod has ended.
   */
  it("reads each condition among the others", () => {
    const tone = (reason: string) =>
      objectFacets(
        {
          status: {
            conditions: [
              { type: "PodReadyToStartContainers", status: "False" },
              { type: "Ready", status: "False", reason },
            ],
          },
        },
        t
      )
        .groups.flatMap((g) => g.items)
        .find((item) =>
          String(item.label).endsWith("PodReadyToStartContainers")
        )?.tone;
    expect(tone("PodCompleted")).toBeUndefined();
    expect(tone("ContainersNotReady")).toBe("info");
  });
});

describe("the one word for a custom resource's state", () => {
  const ready = (condition: Record<string, unknown>) =>
    stateOf({ conditions: [{ type: "Ready", ...condition }] });

  /**
   * A Flux Kustomization mid-reconcile is `Ready=Unknown, reason
   * Progressing`: its list row said Progressing and its page NotReady. Fails
   * if an Unknown Ready is read as a no, or says anything but the
   * controller's own reason where it gave one.
   */
  it("says a Ready that is Unknown in the controller's own word, never as not ready", () => {
    expect(ready({ status: "Unknown", reason: "Progressing" })).toBe(
      "Progressing"
    );
    expect(ready({ status: "Unknown" })).toBe("Unknown");
    expect(ready({ status: "Unknown", reason: "" })).toBe("Unknown");
  });

  /** Fails if a yes or a no stops being said, or the page's `ready` flag is lost to the peek. */
  it("says a written yes or no, from a condition or a flag", () => {
    expect(ready({ status: "True", reason: "Succeeded" })).toBe("Ready");
    expect(ready({ status: "False", reason: "BuildFailed" })).toBe("NotReady");
    expect(stateOf({ ready: true })).toBe("Ready");
    expect(stateOf({ ready: false })).toBe("NotReady");
  });

  /** Fails if a status nobody wrote, or one with no Ready in it, is given a word. */
  it("says nothing where the controller has written no Ready", () => {
    expect(stateOf(null)).toBeUndefined();
    expect(stateOf({})).toBeUndefined();
    expect(
      stateOf({ conditions: [{ type: "Synced", status: "True" }] })
    ).toBeUndefined();
  });
});

const titles = (object: unknown) =>
  objectFacets(object, t).groups.map((g) => g.title);

const rows = (object: unknown, title: string) =>
  group(object, title)?.items.map((item) => [item.label, item.value]);

const props = (value: unknown) =>
  (value as { props: Record<string, unknown> }).props;

describe("a kind that keeps what it says at the top level", () => {
  const slice = {
    apiVersion: "discovery.k8s.io/v1",
    kind: "EndpointSlice",
    metadata: { name: "kube-dns-f2mvh", namespace: "kube-system" },
    addressType: "IPv4",
    endpoints: [
      { addresses: ["10.0.0.5"], conditions: { ready: true } },
      { addresses: ["10.0.0.6"], conditions: { ready: false } },
    ],
    ports: [{ name: "dns", port: 53, protocol: "UDP" }],
  };

  /** The reported case: two addresses on screen in YAML, "No spec" above it. */
  it("draws its endpoints and ports instead of saying it has no spec", () => {
    expect(titles(slice)).not.toContain("spec");
    expect(titles(slice)).not.toContain("status");
    expect(rows(slice, "fields")).toEqual([["addressType", "IPv4"]]);
    expect(group(slice, "endpoints")?.count).toBe(2);
    expect(rows(slice, "endpoints")).toContainEqual([
      "1.conditions.ready",
      "false",
    ]);
    expect(rows(slice, "ports")).toContainEqual(["0.port", "53"]);
  });

  /**
   * Sam's `web` slice: twelve rows, then nothing, so the second endpoint read
   * as one with no node and no target pod, and `ports: null`, why the
   * Service had no endpoints, was not on the page at all.
   */
  it("says how many fields it left out and draws a null that is there", () => {
    const endpoint = (ip: string) => ({
      addresses: [ip],
      conditions: { ready: true, serving: true, terminating: false },
      nodeName: "node01",
      targetRef: { kind: "Pod", name: ip, namespace: "net", uid: "u" },
    });
    const web = {
      kind: "EndpointSlice",
      metadata: { name: "web-5dwk4", namespace: "net" },
      addressType: "IPv4",
      endpoints: [endpoint("192.168.1.137"), endpoint("192.168.0.61")],
      ports: null,
    };
    const en: T = (section, key, values) =>
      translate("en", section, key, values);
    const items =
      objectFacets(web, en).groups.find((g) => g.title === "endpoints")
        ?.items ?? [];
    expect(items).toHaveLength(13);
    expect(items.at(-1)).toEqual({
      label: "…",
      value: "6 more fields, in the YAML tab",
    });
    expect(rows(web, "fields")).toContainEqual(["ports", "null"]);
  });

  it("adds no such row when everything fits", () => {
    expect(rows(slice, "endpoints")?.at(-1)).toEqual([
      "1.conditions.ready",
      "false",
    ]);
  });

  it("reads a revision's number and its data", () => {
    const revision = {
      kind: "ControllerRevision",
      metadata: { name: "cache-5d77c77895" },
      revision: 1,
      data: { spec: { template: { $patch: "replace" } } },
    };
    expect(rows(revision, "fields")).toEqual([["revision", "1"]]);
    expect(rows(revision, "data")).toEqual([
      ["spec.template.$patch", "replace"],
    ]);
  });

  /** A Secret reached this way names its keys and never shows their values. */
  it("names a secret's keys without their values", () => {
    const secret = {
      apiVersion: "v1",
      kind: "Secret",
      metadata: { name: "token" },
      data: { password: "aHVudGVyMg==" },
    };
    expect(rows(secret, "data")).toEqual([["password", "••••••"]]);
  });

  /** "No spec" is still the answer for an object that says nothing else. */
  it("says there is no spec only when there is nothing else", () => {
    expect(titles({ metadata: { name: "bare" } })).toEqual(
      expect.arrayContaining(["status", "spec"])
    );
    expect(group({ metadata: {} }, "spec")?.items).toEqual([]);
  });

  /** Unknown is not "none": a kind discovery has not answered for keeps its status line. */
  it("drops the status only of a kind discovery says has none", () => {
    const lease = {
      kind: "Lease",
      metadata: {},
      spec: { holderIdentity: "a" },
    };
    const titlesFor = (hasStatus?: boolean) =>
      objectFacets(lease, t, hasStatus).groups.map((g) => g.title);
    expect(titlesFor(false)).not.toContain("status");
    expect(titlesFor(undefined)).toContain("status");
    expect(titlesFor(true)).toContain("status");
    expect(
      objectFacets({ ...lease, status: { phase: "x" } }, t, false).groups.map(
        (g) => g.title
      )
    ).toContain("status");
  });

  /**
   * Marco's ServiceAccount peek said "Spec: No spec", as if the object had an
   * empty one; the kind has none. Unknown is not "none": a kind discovery has
   * not answered for keeps the line.
   */
  it("says nothing about a spec a kind with no status subresource does not have", () => {
    const account = { kind: "ServiceAccount", metadata: { name: "default" } };
    const titlesFor = (hasStatus?: boolean) =>
      objectFacets(account, t, hasStatus).groups.map((g) => g.title);
    expect(titlesFor(false)).not.toContain("spec");
    expect(titlesFor(undefined)).toContain("spec");
    expect(titlesFor(true)).toContain("spec");
    expect(
      objectFacets(
        { kind: "Lease", metadata: {}, spec: { holderIdentity: "a" } },
        t,
        false
      ).groups.map((g) => g.title)
    ).toContain("spec");
  });

  it("keeps an object's spec and status where it has them", () => {
    const lease = {
      kind: "Lease",
      metadata: { name: "node-1" },
      spec: { holderIdentity: "node-1" },
    };
    expect(titles(lease).slice(0, 2)).toEqual(["status", "spec"]);
    expect(rows(lease, "spec")).toEqual([["holderIdentity", "node-1"]]);
  });

  /** A value that is a whole document folds rather than walls the column. */
  it("folds a long value into a document", () => {
    const config = { metadata: {}, data: { "nginx.conf": "a\nb" } };
    expect(group(config, "data")?.items[0].document).toBe("a\nb");
  });
});

describe("roles and bindings", () => {
  const role = {
    apiVersion: "rbac.authorization.k8s.io/v1",
    kind: "Role",
    metadata: { name: "developer", namespace: "team-checkout" },
    rules: [
      { apiGroups: [""], resources: ["pods", "pods/log"], verbs: ["get"] },
      {
        apiGroups: ["apps"],
        resources: ["deployments"],
        resourceNames: ["web"],
        verbs: ["*"],
      },
    ],
  };

  /** Rules are what a role is for; dotted paths made them unreadable. */
  it("reads a role's rules as a table of what it grants", () => {
    const rules = group(role, "rules");
    expect(rules?.count).toBe(2);
    expect(rules?.table?.columns).toEqual([
      "apiGroups",
      "resources",
      "resourceNames",
      "verbs",
    ]);
    expect(rules?.table?.rows[0]).toEqual([
      { words: ['""'] },
      { words: ["pods", "pods/log"] },
      { words: [], none: "anyName" },
      { words: ["get"] },
    ]);
    expect(rules?.table?.rows[1][2]).toEqual({
      words: ["web"],
      none: "anyName",
    });
  });

  it("adds a column for non-resource URLs only where a rule has them", () => {
    const reader = {
      ...role,
      kind: "ClusterRole",
      rules: [{ nonResourceURLs: ["/healthz"], verbs: ["get"] }],
    };
    const table = group(reader, "rules")?.table;
    expect(table?.columns.at(-1)).toBe("nonResourceURLs");
    expect(table?.rows[0][2]).toEqual({ words: [], none: undefined });
  });

  const binding = {
    apiVersion: "rbac.authorization.k8s.io/v1",
    kind: "RoleBinding",
    metadata: { name: "marco-developer", namespace: "team-checkout" },
    subjects: [
      { kind: "ServiceAccount", name: "marco", namespace: "team-checkout" },
      { kind: "User", name: "priya@example.com" },
    ],
    roleRef: {
      apiGroup: "rbac.authorization.k8s.io",
      kind: "ClusterRole",
      name: "view",
    },
  };

  /** A ServiceAccount subject opens its object; a User is only a name. */
  it("links a ServiceAccount subject to its own page", () => {
    const [account, user] = group(binding, "subjects")!.items;
    expect(account.label).toBe("ServiceAccount");
    expect(props(account.value)).toMatchObject({
      kind: "ServiceAccount",
      name: "marco",
      namespace: "team-checkout",
      crd: "serviceaccounts",
      showNamespace: false,
    });
    expect(user).toMatchObject({
      label: "User",
      value: "priya@example.com",
    });
  });

  it("links the role it grants, cluster-wide for a ClusterRole", () => {
    const [granted] = group(binding, "roleRef")!.items;
    expect(granted.label).toBe("ClusterRole");
    expect(props(granted.value)).toMatchObject({
      kind: "ClusterRole",
      name: "view",
      namespace: null,
      crd: "clusterroles.rbac.authorization.k8s.io",
    });
  });

  it("shows the namespace of a subject from another one", () => {
    const across = {
      ...binding,
      subjects: [{ kind: "ServiceAccount", name: "ci", namespace: "tools" }],
    };
    const [account] = group(across, "subjects")!.items;
    expect(props(account.value)).toMatchObject({
      namespace: "tools",
      showNamespace: true,
    });
  });
});

describe("an autoscaler that cannot read its metrics", () => {
  const conditions = [
    { type: "AbleToScale", status: "True", reason: "SucceededGetScale" },
    {
      type: "ScalingActive",
      status: "False",
      reason: "FailedGetResourceMetric",
      message: "the HPA was unable to compute the replica count",
    },
  ];
  const hpaBlind = {
    apiVersion: "autoscaling/v2",
    kind: "HorizontalPodAutoscaler",
    metadata: { name: "hpa-blind", namespace: "k8s-gui-test" },
    spec: {
      minReplicas: 2,
      maxReplicas: 5,
      scaleTargetRef: {
        apiVersion: "apps/v1",
        kind: "Deployment",
        name: "log-demo",
      },
    },
    status: { currentReplicas: 2, desiredReplicas: 0, conditions },
  };

  /**
   * Sam's peek printed a bare desiredReplicas 0 for hpa-blind, and Lena's
   * page then printed "nothing computed" where kubectl prints 0. Fails if
   * either reader drops the number the cluster wrote, or stops saying beside
   * it why it is not a wish, or the two word it apart.
   */
  it("says the zero the cluster wrote, and why it is not a wish, where the Deployment's row does", () => {
    const en = ((section: string, key: string, values?: never) =>
      translate("en", section as never, key as never, values)) as T;
    const row = objectFacets(hpaBlind, en)
      .groups.find((g) => g.title === "Status")
      ?.items.find((item) => item.label === "desiredReplicas");
    const deployment = autoscalerReplicas(
      {
        kind: "autoscaler",
        uid: "hpa-uid",
        minReplicas: 2,
        maxReplicas: 5,
        currentReplicas: 2,
        desiredReplicas: 0,
        metrics: [],
        conditions: conditions.map((c) => ({
          ...c,
          message: c.message ?? null,
          lastTransitionTime: null,
        })),
        lastScaleTime: null,
      } as AutoscalerFacts,
      en
    );
    expect(row?.value).toBe("0, not computing now: ScalingActive is False");
    expect(deployment).toContain(
      "0 wanted, not computing now: ScalingActive is False"
    );
  });

  /** Sam read a blank beside currentMetrics.0.type, where the controller wrote an empty type; fails if an empty string draws as nothing. */
  it("draws a field written empty as the empty string it is", () => {
    const empty = {
      ...hpaBlind,
      status: { ...hpaBlind.status, currentMetrics: [{ type: "" }] },
    };
    const row = group(empty, "status")?.items.find(
      (item) => item.label === "currentMetrics.0.type"
    );
    expect(row?.value).toBe('""');
  });

  /**
   * Lena's HPA page drew its target as three raw scaleTargetRef rows with no
   * link while the peek named it. Fails if the spec stops folding them into
   * one row that links the object the autoscaler scales.
   */
  it("reads scaleTargetRef as the object it names, linked", () => {
    const rows = group(hpaBlind, "spec")?.items ?? [];
    expect(rows.map((row) => row.label)).toEqual([
      "minReplicas",
      "maxReplicas",
      "scaleTargetRef",
    ]);
    const link = rows[2].value as ReactElement<{
      target: ScaleTarget;
      namespace: string | null;
    }>;
    expect(link.type).toBe(ScaleTargetRef);
    expect(link.props).toEqual({
      target: { apiVersion: "apps/v1", kind: "Deployment", name: "log-demo" },
      namespace: "k8s-gui-test",
    });
  });

  /** A computed zero stays the number; fails if every autoscaler loses it. */
  it("keeps a computed count as written", () => {
    const fine = {
      ...hpaBlind,
      status: {
        ...hpaBlind.status,
        desiredReplicas: 3,
        conditions: [{ type: "ScalingActive", status: "True" }],
      },
    };
    const row = group(fine, "status")?.items.find(
      (item) => item.label === "desiredReplicas"
    );
    expect(row?.value).toBe("3");
  });
});

describe("a disruption budget read on its own page and peek", () => {
  const en: T = (section, key, values) => translate("en", section, key, values);
  const budget = (status: Record<string, number> | undefined) => ({
    apiVersion: "policy/v1",
    kind: "PodDisruptionBudget",
    metadata: { name: "pdb-stateful-demo", namespace: "k8s-gui-test" },
    spec: { minAvailable: 1 },
    status,
  });
  const unmeetable = budget({
    disruptionsAllowed: 0,
    currentHealthy: 1,
    desiredHealthy: 1,
    expectedPods: 1,
  });

  /** The workload it covers already says this; fails if the budget's own screens stop saying it. */
  it("leads with the budget that requires every pod it covers", () => {
    const finding = objectFinding(unmeetable, en);
    expect(finding?.tone).toBe("warn");
    expect(finding?.title).toBe(
      "pdb-stateful-demo cannot allow any disruption: it requires 1 healthy of 1 selected"
    );
    const lead = objectFacets(unmeetable, en).lead as ReactElement<{
      tone: string;
      headline: string;
    }>;
    expect(lead.type).toBe(ProblemSummary);
    expect(lead.props.tone).toBe("warn");
    expect(lead.props.headline).toBe(finding?.title);
  });

  /** A count the status does not carry is not a zero; fails if a missing one reads as 0 healthy, below the floor. */
  it("says nothing it was not told by the budget's controller", () => {
    expect(objectFacets(budget(undefined), en).lead).toBeFalsy();
    expect(
      objectFinding(
        budget({ disruptionsAllowed: 0, desiredHealthy: 1, expectedPods: 2 }),
        en
      )
    ).toBeNull();
  });

  it("says nothing about a budget with room, or one spent for a moment", () => {
    for (const status of [
      {
        disruptionsAllowed: 1,
        currentHealthy: 2,
        desiredHealthy: 1,
        expectedPods: 2,
      },
      {
        disruptionsAllowed: 0,
        currentHealthy: 2,
        desiredHealthy: 2,
        expectedPods: 3,
      },
    ])
      expect(objectFinding(budget(status), en)).toBeNull();
  });

  /** The verdict is the policy API's; another group's kind of the same name is not read as one. */
  it("does not read a same-named kind from another group as a budget", () => {
    expect(
      objectFinding({ ...unmeetable, apiVersion: "example.com/v1" }, en)
    ).toBeNull();
  });
});
