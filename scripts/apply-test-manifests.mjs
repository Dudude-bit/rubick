import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import process from "node:process";
import { URL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { loadAll } from "js-yaml";

const fixture = "rubick.dudude-bit.dev/fixture";
const lastApplied = "kubectl.kubernetes.io/last-applied-configuration";
const selected = process.env.K8S_GUI_TEST_CONTEXT;
const context =
  selected ??
  execFileSync("kubectl", ["config", "current-context"], {
    encoding: "utf8",
  }).trim();
if (!context) throw new Error("Select a disposable test cluster.");

function kubectl(args, input) {
  return execFileSync("kubectl", ["--context", context, ...args], {
    input,
    encoding: "utf8",
    stdio: ["pipe", "pipe", "inherit"],
  });
}

function get(resource, name, namespace) {
  const scope = namespace ? ["-n", namespace] : [];
  const definition = resource === "crd";
  // A collision with a real Secret must never bring its data into this process.
  const owner = fixture.replaceAll(".", "\\.");
  const output = definition
    ? "json"
    : `jsonpath={.metadata.uid}{"\\t"}{.metadata.resourceVersion}{"\\t"}{.metadata.labels.${owner}}{"\\t"}{.metadata.deletionTimestamp}{"\\t"}{.spec.replicas}`;
  const text = kubectl([
    "get",
    resource,
    name,
    ...scope,
    "--ignore-not-found",
    "-o",
    output,
  ]);
  if (!text) return null;
  if (definition) return JSON.parse(text);
  const [uid, resourceVersion, label, deletionTimestamp, replicas] =
    text.split("\t");
  if (!uid || !resourceVersion || replicas === undefined)
    throw new Error(
      `Refusing to use incomplete metadata for ${resource}/${name}`
    );
  return {
    metadata: {
      name,
      uid,
      resourceVersion,
      labels: { [fixture]: label },
      deletionTimestamp,
    },
    spec: { replicas: replicas ? Number(replicas) : null },
  };
}

function legacyDefinition(current, definition) {
  const { metadata, spec } = current;
  if (
    definition.metadata.labels[fixture] !== "external-secrets" ||
    (metadata.labels && Object.keys(metadata.labels).length) ||
    metadata.ownerReferences?.length ||
    metadata.finalizers?.length ||
    !metadata.annotations?.[lastApplied] ||
    Object.keys(metadata.annotations).length !== 1
  )
    return false;
  const legacy = {
    ...definition,
    metadata: { name: definition.metadata.name },
  };
  const saved = JSON.parse(metadata.annotations[lastApplied]);
  // kubectl can record the annotation map it just emptied for the saved copy.
  if (isDeepStrictEqual(saved?.metadata?.annotations, {}))
    delete saved.metadata.annotations;
  if (!isDeepStrictEqual(saved, legacy)) return false;
  // Defaults added by the API server to the old kubectl-applied fixture.
  const actual = { ...spec, names: { ...spec.names } };
  if (isDeepStrictEqual(actual.conversion, { strategy: "None" }))
    delete actual.conversion;
  if (actual.names.listKind === actual.names.kind + "List")
    delete actual.names.listKind;
  if (actual.preserveUnknownFields === false)
    delete actual.preserveUnknownFields;
  return isDeepStrictEqual(actual, definition.spec);
}

function checkOwner(current, desired) {
  if (!current) return;
  const { metadata } = current;
  const owner = metadata.labels?.[fixture];
  if (
    !metadata.uid ||
    !metadata.resourceVersion ||
    metadata.deletionTimestamp ||
    !(
      owner === desired.metadata.labels[fixture] ||
      (desired.kind === "CustomResourceDefinition" &&
        legacyDefinition(current, desired))
    )
  )
    throw new Error(
      `Refusing to modify ${desired.kind}/${metadata.name} without matching fixture ownership. Use a fresh cluster or verify the original fixture in tests/manifests/README.md.`
    );
}

const source = readFileSync("tests/manifests/k8s-gui-all.yaml", "utf8");
const first = source.indexOf("# External Secrets Operator-shaped fixtures");
if (first < 0) throw new Error("Missing test fixture boundary");
const ordinary = source.slice(0, first);
const definitions = new Map();
const samples = [];
for (const object of loadAll(source.slice(first)).filter(Boolean)) {
  const label = object.metadata?.labels?.[fixture];
  if (label !== "external-secrets" && label !== "keda")
    throw new Error(`Missing fixture ownership for ${object.kind}`);
  if (object.kind === "CustomResourceDefinition")
    definitions.set(object.spec.names.kind, object);
  else samples.push(object);
}

const hpa = samples.find((item) => item.kind === "HorizontalPodAutoscaler");
const pausedTarget = samples.find((item) => item.kind === "Deployment");
const waiting = samples.find((item) => item.kind === "Pod");
const { namespace } = hpa.metadata;
function checkSecret() {
  const name = waiting.spec.containers[0].envFrom[0].secretRef.name;
  if (get("secret", name, waiting.metadata.namespace))
    throw new Error(`Refusing to give the test Pod access to Secret/${name}`);
}

function checkTarget() {
  const target = hpa.spec.scaleTargetRef.name;
  if (get("deployment", target, namespace))
    throw new Error(`Refusing to autoscale an existing Deployment/${target}`);
}

if (!selected) {
  const server = kubectl([
    "config",
    "view",
    "--minify",
    "-o",
    "jsonpath={.clusters[0].cluster.server}",
  ]);
  if (
    !context.startsWith("kind-") ||
    !["127.0.0.1", "[::1]", "localhost"].includes(new URL(server).hostname) ||
    !get("node", context.slice(5) + "-control-plane")
  )
    throw new Error(
      "Select a local kind cluster or explicitly set K8S_GUI_TEST_CONTEXT to a disposable cluster."
    );
}
checkTarget();
checkSecret();
const installed = new Map();
for (const [kind, definition] of definitions) {
  const current = get("crd", definition.metadata.name);
  checkOwner(current, definition);
  installed.set(kind, current);
}

// Check all existing names before the first write. New CRDs can only have new instances.
const pending = [];
for (const sample of samples) {
  const { kind, metadata } = sample;
  const definition = definitions.get(kind);
  const resource =
    definition?.metadata.name ?? (sample === hpa ? "hpa" : kind.toLowerCase());
  const current =
    definition && !installed.get(kind)
      ? null
      : get(resource, metadata.name, metadata.namespace);
  checkOwner(current, sample);
  if (sample === pausedTarget && current && current.spec.replicas !== 0)
    throw new Error("Refusing to scale an existing Deployment");
  if (current) {
    // Never rewrite Secret data or a running Pod's assigned fields.
    if (kind === "Secret" || kind === "Pod") continue;
    const { uid, resourceVersion } = current.metadata;
    Object.assign(metadata, { uid, resourceVersion });
  }
  pending.push({ sample, command: current ? "replace" : "create" });
}

for (const [kind, definition] of definitions) {
  const current = installed.get(kind);
  const name = definition.metadata.name;
  if (!current)
    kubectl(["create", "--save-config", "-f", "-"], JSON.stringify(definition));
  else if (!current.metadata.labels?.[fixture]) {
    kubectl([
      "label",
      "crd",
      name,
      `${fixture}=external-secrets`,
      `--resource-version=${current.metadata.resourceVersion}`,
    ]);
  }
  kubectl([
    "wait",
    "--for=condition=Established",
    "--timeout=60s",
    `crd/${name}`,
  ]);
}

kubectl(["apply", "-f", "tests/manifests/k8s-gui-crds.yaml"]);
kubectl(["apply", "-f", "-"], ordinary);
for (const { sample, command } of pending) {
  if (sample === hpa) checkTarget();
  if (sample === waiting) checkSecret();
  kubectl([command, "--save-config", "-f", "-"], JSON.stringify(sample));
}
