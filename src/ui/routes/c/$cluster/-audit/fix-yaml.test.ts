import { load } from "js-yaml";
import { describe, expect, it } from "vite-plus/test";

import type { AuditFinding, RuleId } from "@/generated/types";
import { setHostOs } from "@/lib/platform";

import { fixYaml } from "./fix-yaml";
import { RULE_IDS } from "./rules";

const privileged: AuditFinding = {
  rule: "pss-privileged",
  severity: "high",
  what: [
    {
      says: "set",
      at: { list: "initContainers", container: "setup" },
      field: "securityContext.privileged",
      value: "true",
    },
  ],
};

function migration(os: string, files: string) {
  setHostOs(os);
  try {
    return fixYaml(
      "crd-version-deprecated",
      "CustomResourceDefinition",
      {
        rule: "crd-version-deprecated",
        severity: "medium",
        what: [
          {
            says: "deprecated",
            version: "v1alpha1",
            warning: null,
            stored: true,
            storage: false,
          },
          {
            says: "storedAs",
            group: "example.com",
            kind: "CronTab",
            storage: "true",
            stored: ["v1alpha1", "true"],
            current: ["true"],
          },
        ],
      },
      {
        kind: "CustomResourceDefinition",
        namespace: null,
        name: "crontabs.example.com",
      },
      { context: "default", files }
    );
  } finally {
    setHostOs("linux");
  }
}

describe("the fix Audit offers to copy", () => {
  /**
   * A CronJob keeps its pod spec two levels deeper than a Deployment and a
   * Pod one level shallower. Fails if a fix is laid out at the wrong path,
   * where merging it changes nothing.
   */
  it("lays the fix out where the object's kind keeps its pod spec", () => {
    expect(fixYaml("pss-privileged", "CronJob", privileged)).toMatch(
      /^spec:\n {2}jobTemplate:\n {4}spec:\n {6}template:\n {8}spec:\n {10}initContainers:\n {12}- name: setup\n/
    );
    expect(fixYaml("pss-privileged", "Pod", privileged)).toMatch(
      /^spec:\n {2}initContainers:\n {4}- name: setup\n {6}securityContext:\n {8}privileged: false$/
    );
  });

  /**
   * A container's own securityContext overrides the pod's, an autoscaler's
   * floor overrides the workload's replicas, and an ephemeral container
   * cannot be changed at all. Fails if a fix is put where the setting that
   * wins is left as it was.
   */
  it("puts each fix where the setting that wins is", () => {
    const root = (
      at: {
        list: "containers" | "ephemeralContainers";
        container: string;
      } | null
    ): AuditFinding => ({
      rule: "pss-run-as-user-root",
      severity: "medium",
      what: [
        { says: "set", at, field: "securityContext.runAsUser", value: "0" },
      ],
    });
    expect(
      fixYaml(
        "pss-run-as-user-root",
        "Pod",
        root({ list: "containers", container: "app" })
      )
    ).toBe(
      "spec:\n  containers:\n    - name: app\n      securityContext:\n        runAsUser: 10001\n        runAsGroup: 10001"
    );
    expect(fixYaml("pss-run-as-user-root", "Pod", root(null))).toBe(
      "spec:\n  securityContext:\n    runAsUser: 10001\n    runAsGroup: 10001"
    );
    expect(
      fixYaml("pss-seccomp-unconfined", "Deployment", {
        ...root({ list: "containers", container: "app" }),
        rule: "pss-seccomp-unconfined",
      })
    ).toMatch(
      /containers:\n {8}- name: app\n {10}securityContext:\n {12}seccompProfile:/
    );
    expect(
      fixYaml(
        "pss-run-as-user-root",
        "Pod",
        root({ list: "ephemeralContainers", container: "debugger" }),
        { kind: "Pod", namespace: "shop", name: "web-x" }
      )
    ).toEqual({
      command:
        "KUBECONFIG=FILES kubectl --context CONTEXT delete pod web-x --namespace shop",
    });
    // Named after an ordinary container, as the backend names them: the
    // ephemeral one still cannot take a change, so the pod goes.
    const both = root({ list: "containers", container: "app" });
    both.what.push({
      says: "set",
      at: { list: "ephemeralContainers", container: "debugger" },
      field: "securityContext.runAsUser",
      value: "0",
    });
    expect(
      fixYaml("pss-run-as-user-root", "Pod", both, {
        kind: "Pod",
        namespace: "shop",
        name: "web-x",
      })
    ).toEqual({
      command:
        "KUBECONFIG=FILES kubectl --context CONTEXT delete pod web-x --namespace shop",
    });
    const single = (
      autoscaler: string | null,
      ceiling: number | null = null
    ): AuditFinding => ({
      rule: "single-replica",
      severity: "medium",
      what: [{ says: "replicas", replicas: 1, autoscaler, ceiling }],
    });
    expect(fixYaml("single-replica", "Deployment", single("web", 6))).toBe(
      "apiVersion: autoscaling/v2\nkind: HorizontalPodAutoscaler\nmetadata:\n  name: web\nspec:\n  minReplicas: 2"
    );
    // A ceiling of one is raised with the floor, or the pair is refused.
    expect(fixYaml("single-replica", "Deployment", single("web", 1))).toBe(
      "apiVersion: autoscaling/v2\nkind: HorizontalPodAutoscaler\nmetadata:\n  name: web\nspec:\n  minReplicas: 2\n  maxReplicas: 2"
    );
    expect(fixYaml("single-replica", "Deployment", single(null))).toBe(
      "spec:\n  replicas: 2"
    );
  });

  /**
   * A release whose stored manifest names a version this cluster no longer
   * serves is mapped in place by the Helm plugin, named with the release, and
   * its chart moves each kind to its replacement; a version still served
   * needs the chart alone, and PodSecurityPolicy, with no replacement, needs
   * Pod Security Admission. Fails if the plugin were offered for a version
   * it would not map yet, or the fix named no release.
   */
  it("maps a release's stored manifest only where a version is already gone", () => {
    const release = {
      kind: "HelmRelease.helm.sh",
      namespace: "shop",
      name: "web",
    };
    const stored = (served: boolean, api: string, kind: string) => ({
      says: "stored" as const,
      kind,
      name: "web",
      api,
      served,
      removal: {
        removed: "1.22",
        replacement:
          kind === "PodSecurityPolicy" ? null : "networking.k8s.io/v1",
        since: null,
      },
    });
    const gone: AuditFinding = {
      rule: "removed-api-in-helm-release",
      severity: "high",
      what: [
        { says: "revision", revision: 2, status: "deployed" },
        stored(false, "extensions/v1beta1", "Ingress"),
        stored(false, "networking.k8s.io/v1beta1", "Ingress"),
      ],
    };
    expect(fixYaml(gone.rule, release.kind, gone, release)).toEqual({
      command:
        "helm plugin install https://github.com/helm/helm-mapkubeapis\nKUBECONFIG=FILES helm mapkubeapis web --namespace shop --kube-context CONTEXT",
      chart: "apiVersion: networking.k8s.io/v1\nkind: Ingress",
    });
    const due: AuditFinding = {
      ...gone,
      severity: "medium",
      what: [stored(true, "policy/v1beta1", "PodSecurityPolicy")],
    };
    const fix = fixYaml(due.rule, release.kind, due, release);
    expect(fix).not.toMatch(/mapkubeapis/);
    expect(fix).toMatch(/pod-security\.kubernetes\.io\/enforce: baseline/);
  });

  /** A writer's fix is its object's kind at the version replacing the one it wrote through. */
  it("moves a writer to the version that replaces the one it wrote through", () => {
    const written: AuditFinding = {
      rule: "deprecated-api-writer",
      severity: "medium",
      what: [
        {
          says: "written",
          manager: "ci",
          operation: "Update",
          time: null,
          api: "batch/v1beta1",
          removal: { removed: "1.25", replacement: "batch/v1", since: "1.21" },
        },
      ],
    };
    expect(fixYaml(written.rule, "CronJob", written)).toBe(
      "apiVersion: batch/v1\nkind: CronJob"
    );
  });

  /**
   * Objects that may still be stored at a deprecated version are rewritten
   * at the storage version and the old version taken out of the CRD's
   * status.storedVersions, the documented steps, named with the CRD; with
   * none stored there, manifests move to the version it serves undeprecated.
   * Fails if the migration were offered where nothing is stored, or named
   * no CRD.
   */
  it("migrates a CRD's stored objects only where they may be stored at the deprecated version", () => {
    const crd = {
      kind: "CustomResourceDefinition",
      namespace: null,
      name: "crontabs.example.com",
    };
    const storedAs = {
      says: "storedAs" as const,
      group: "example.com",
      kind: "CronTab",
      storage: "v1",
      stored: ["v1alpha1", "v1"],
      current: ["v1"],
    };
    const held: AuditFinding = {
      rule: "crd-version-deprecated",
      severity: "medium",
      what: [
        {
          says: "deprecated",
          version: "v1alpha1",
          warning: null,
          stored: true,
          storage: false,
        },
        storedAs,
      ],
    };
    expect(fixYaml(held.rule, crd.kind, held, crd)).toEqual({
      command:
        "KUBECONFIG=FILES kubectl --context CONTEXT get crontabs.example.com --all-namespaces -o json | KUBECONFIG=FILES kubectl --context CONTEXT replace -f -",
      patch:
        "KUBECONFIG=FILES kubectl --context CONTEXT patch customresourcedefinitions crontabs.example.com --subresource=status --type=merge -p 'status: {storedVersions: [!!str v1]}'",
    });
    const loose: AuditFinding = {
      ...held,
      severity: "low",
      what: [
        {
          says: "deprecated",
          version: "v1beta1",
          warning: null,
          stored: false,
          storage: false,
        },
        { ...storedAs, stored: ["v1"] },
      ],
    };
    expect(fixYaml(loose.rule, crd.kind, loose, crd)).toBe(
      "apiVersion: example.com/v1\nkind: CronTab"
    );
  });

  /** A different file on just the replace or the patch can change a second cluster. */
  it.each(["linux", "windows"])(
    "keeps all three CRD commands on the same files on %s",
    (os) => {
      const files =
        os === "windows"
          ? "C:\\work\\.kube\\config"
          : "/home/me/.kube/k3s.yaml:/home/me/.kube/config";
      const fix = migration(os, files);
      if (typeof fix === "string" || !fix.patch)
        throw new Error("Missing separate patch");
      const [get, replace] = fix.command.split(" | ");
      const prefix =
        os === "windows"
          ? "kubectl --context 'default' "
          : "KUBECONFIG=" + files + " kubectl --context default ";
      if (os === "windows") {
        expect(get).toContain("$env:KUBECONFIG = '" + files + "'");
        expect(fix.patch).toContain("$env:KUBECONFIG = '" + files + "'");
      }
      expect(get).toContain(
        prefix + "get crontabs.example.com --all-namespaces -o json"
      );
      expect(replace.startsWith(prefix + "replace -f -")).toBe(true);
      expect(fix.command).not.toContain("patch");
      expect(fix.patch).toContain(
        prefix +
          "patch customresourcedefinitions crontabs.example.com --subresource=status --type=merge"
      );
    }
  );

  /** The status update must not run with a failed rewrite, even with a line break in a filename. */
  it.each(["linux", "windows"])(
    "keeps a multiline target out of a commented patch on %s",
    (os) => {
      const files = "/work/first\nsecond";
      const fix = migration(os, files);
      if (typeof fix === "string" || !fix.patch)
        throw new Error("Missing separate patch");
      expect(fix.command).toContain(files);
      expect(fix.command).toContain("replace -f -");
      expect(fix.command).not.toContain("storedVersions");
      expect(fix.patch).toContain(files);
      expect(fix.patch).not.toContain("replace -f -");
      const yaml = fix.patch.match(/-p '([^']+)'/)?.[1];
      if (!yaml) throw new Error("Missing status patch");
      expect(load(yaml)).toEqual({ status: { storedVersions: ["true"] } });
    }
  );

  /** A client asking for a deprecated API moves to its replacement where the guide names one. */
  it("moves a client the server counted to the replacement, or shows what the group serves", () => {
    const asked: AuditFinding = {
      rule: "deprecated-api-requested",
      severity: "medium",
      what: [
        {
          says: "requested",
          kind: "Ingress",
          removed: "1.22",
          replacement: "networking.k8s.io/v1",
        },
      ],
    };
    expect(fixYaml(asked.rule, "DeprecatedAPI.k8s.io", asked)).toBe(
      "apiVersion: networking.k8s.io/v1\nkind: Ingress"
    );
    const unknown: AuditFinding = {
      ...asked,
      what: [
        { says: "requested", kind: null, removed: null, replacement: null },
      ],
    };
    expect(
      fixYaml(unknown.rule, "DeprecatedAPI.k8s.io", unknown, {
        kind: "DeprecatedAPI.k8s.io",
        namespace: null,
        name: "example.com/v1beta1 widgets/status",
      })
    ).toEqual({
      command:
        "KUBECONFIG=FILES kubectl --context CONTEXT api-resources --api-group=example.com",
    });
  });

  /** Fails if a rule has no fix, or one with a word of prose in it. */
  /**
   * One finding about two containers is fixed in both: the backend folds
   * every container a rule found into one finding. Fails if the second
   * container keeps its setting, its literal or its floating image.
   */
  it("fixes every container a finding names, each with its own values", () => {
    const seat = (container: string) => ({
      list: "containers" as const,
      container,
    });
    const unconfined: AuditFinding = {
      rule: "pss-seccomp-unconfined",
      severity: "medium",
      what: [
        {
          says: "set",
          at: seat("app"),
          field: "securityContext.seccompProfile.type",
          value: "Unconfined",
        },
        {
          says: "set",
          at: seat("proxy"),
          field: "securityContext.seccompProfile.type",
          value: "Unconfined",
        },
      ],
    };
    const both = fixYaml("pss-seccomp-unconfined", "Pod", {
      ...unconfined,
      what: [
        {
          says: "set",
          at: null,
          field: "securityContext.seccompProfile.type",
          value: "Unconfined",
        },
        unconfined.what[0],
      ],
    });
    expect(both).toMatch(/^spec:\n {2}securityContext:\n {4}seccompProfile:/);
    expect(both).toContain("- name: app\n      securityContext:");
    const fix = fixYaml("pss-seccomp-unconfined", "Pod", unconfined);
    expect(fix).toContain(
      "- name: app\n      securityContext:\n        seccompProfile:"
    );
    expect(fix).toContain(
      "- name: proxy\n      securityContext:\n        seccompProfile:"
    );
    const images: AuditFinding = {
      rule: "image-tag-latest",
      severity: "low",
      what: [
        { says: "image", at: seat("app"), image: "web:latest" },
        { says: "image", at: seat("proxy"), image: "envoy" },
      ],
    };
    const pinned = fixYaml("image-tag-latest", "Pod", images);
    expect(pinned).toContain("- name: app\n      image: web:1.2.3");
    expect(pinned).toContain("- name: proxy\n      image: envoy:1.2.3");
    const literals: AuditFinding = {
      rule: "env-secret-literal",
      severity: "medium",
      what: [
        { says: "envLiteral", at: seat("app"), variable: "DB_PASSWORD" },
        { says: "envLiteral", at: seat("worker"), variable: "API_TOKEN" },
      ],
    };
    const env = fixYaml("env-secret-literal", "Pod", literals);
    expect(env).toMatch(/- name: app\n {6}env:\n {8}- name: DB_PASSWORD/);
    expect(env).toMatch(/- name: worker\n {6}env:\n {8}- name: API_TOKEN/);
  });

  /**
   * kubectl and helm act on their kubeconfig's current context unless told,
   * and on the terminal's own file: a pod deleted by name there may be
   * another cluster's. Fails if any command the fix offers leaves out the
   * cluster on screen or the files the app read it from.
   */
  it("names the cluster on screen in every command it offers", () => {
    const ephemeral: AuditFinding = {
      rule: "pss-privileged",
      severity: "high",
      what: [
        {
          says: "set",
          at: { list: "ephemeralContainers", container: "debugger" },
          field: "securityContext.privileged",
          value: "true",
        },
      ],
    };
    const pod = { kind: "Pod", namespace: "shop", name: "web-x" };
    // Two files can call two clusters `default`: the files the app read the
    // context from go with its name.
    const files = "/home/me/.kube/k3s.yaml:/home/me/.kube/config";
    expect(
      fixYaml("pss-privileged", "Pod", ephemeral, pod, {
        context: "default",
        files,
      })
    ).toEqual({
      command: `KUBECONFIG=${files} kubectl --context default delete pod web-x --namespace shop`,
    });
    expect(
      fixYaml("pss-privileged", "Pod", ephemeral, pod, {
        context: "my cluster's prod",
        files: "/Users/me/My Files/config",
      })
    ).toEqual({
      command:
        "KUBECONFIG='/Users/me/My Files/config' kubectl --context 'my cluster'\\''s prod' delete pod web-x --namespace shop",
    });
    const commands = (RULE_IDS as readonly RuleId[])
      .map((rule) =>
        fixYaml(rule, "Deployment", undefined, undefined, {
          context: "default",
          files,
        })
      )
      .flatMap((fix) =>
        (typeof fix === "string" ? fix : fix.command).split("\n")
      )
      .filter((line) => /\b(kubectl|helm) /.test(line))
      .filter((line) => !line.startsWith("helm plugin"));
    expect(commands.length).toBeGreaterThan(0);
    for (const line of commands) {
      expect(line).toMatch(/--(kube-)?context default/);
      expect(line.startsWith(`KUBECONFIG=${files} `)).toBe(true);
    }
  });

  it("offers a fix for every rule, written in the API's fields only", () => {
    for (const rule of RULE_IDS) {
      const fix = fixYaml(rule, "Deployment");
      const yaml = typeof fix === "string" ? fix : fix.command;
      expect(yaml, rule).toBeTruthy();
      expect(yaml, rule).not.toMatch(/[<>]/);
    }
  });
});
