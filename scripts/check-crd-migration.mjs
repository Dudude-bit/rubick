// Use the installed kubectl against a loopback API. A shell function in its
// place would bypass the native encoding boundary in PowerShell 5.1.
import process from "node:process";
import console from "node:console";
import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import assert from "node:assert/strict";
import { fixYaml } from "../src/ui/routes/c/$cluster/-audit/fix-yaml.ts";
import { setHostOs } from "../src/ui/lib/platform.ts";

const windows = process.platform === "win32";
setHostOs(windows ? "windows" : "linux");
const work = mkdtempSync(join(tmpdir(), "rubick-crd-"));
const files = join(work, "test config");
const name = "crontabs.example.com";
const note = "café 東京";
const object = {
  kind: "CronTab",
  apiVersion: "example.com/v1",
  metadata: {
    name: "morning",
    namespace: "default",
    resourceVersion: "1",
    annotations: { note },
  },
};
const crd = {
  kind: "CustomResourceDefinition",
  apiVersion: "apiextensions.k8s.io/v1",
  metadata: { name },
  status: { storedVersions: ["v1alpha1", "true"] },
};
const itemPath = "/apis/example.com/v1/namespaces/default/crontabs/morning";
const statusPath = `/apis/apiextensions.k8s.io/v1/customresourcedefinitions/${name}/status`;
const groups = [];
const routes = {
  "/api": { kind: "APIVersions", versions: ["v1"] },
  "/apis": { kind: "APIGroupList", apiVersion: "v1", groups },
  "/api/v1": { kind: "APIResourceList", groupVersion: "v1", resources: [] },
  "/apis/example.com/v1/crontabs": {
    apiVersion: object.apiVersion,
    kind: "CronTabList",
    items: [object],
  },
  [itemPath]: object,
  [statusPath]: crd,
  "/openapi/v3": { paths: {} },
};
for (const [plural, { kind, apiVersion, metadata }] of [
  ["crontabs", object],
  ["customresourcedefinitions", crd],
]) {
  const [group, version] = apiVersion.split("/");
  const v = { version, groupVersion: apiVersion };
  groups.push({ name: group, versions: [v], preferredVersion: v });
  routes[`/apis/${apiVersion}`] = {
    kind: "APIResourceList",
    groupVersion: apiVersion,
    resources: [
      {
        name: plural,
        namespaced: !!metadata.namespace,
        kind,
        verbs: ["get", "list", "update", "patch"],
      },
    ],
  };
}
const writes = [];
const server = createServer(async (req, res) => {
  const path = req.url.split("?")[0];
  if (path === "/openapi/v2") {
    res.setHeader("Content-Type", "application/octet-stream");
    return res.end();
  }
  let body = "";
  req.setEncoding("utf8");
  for await (const chunk of req) body += chunk;
  if (req.method !== "GET") writes.push([req.method, path, JSON.parse(body)]);
  res.setHeader("Content-Type", "application/json");
  if (!Object.hasOwn(routes, path)) res.statusCode = 404;
  res.end(
    JSON.stringify(
      routes[path] ?? {
        kind: "Status",
        status: "Failure",
        code: 404,
        reason: "NotFound",
      }
    )
  );
});
try {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  writeFileSync(
    files,
    JSON.stringify({
      apiVersion: "v1",
      kind: "Config",
      clusters: [
        {
          name: "mock",
          cluster: { server: "http://127.0.0.1:" + server.address().port },
        },
      ],
      contexts: [{ name: "test", context: { cluster: "mock", user: "test" } }],
      users: [{ name: "test", user: {} }],
    })
  );
  const { command, patch } = fixYaml(
    "crd-version-deprecated",
    crd.kind,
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
    { kind: crd.kind, name, namespace: null },
    { context: "test", files }
  );
  const run = async (line) => {
    const ps = [
      "$ErrorActionPreference = 'Stop'",
      "if ($PSVersionTable.PSVersion.ToString(2) -ne '5.1') { throw 'Windows PowerShell 5.1 required' }",
      "Write-Output ($PSVersionTable.PSVersion.ToString())",
      line,
      "exit $LASTEXITCODE",
    ].join("; ");
    const { stdout } = await promisify(execFile)(
      windows ? "powershell.exe" : "/bin/sh",
      windows
        ? ["-NoProfile", "-NonInteractive", "-Command", ps]
        : ["-c", line],
      {
        cwd: work,
        env: {
          ...process.env,
          HOME: work,
          USERPROFILE: work,
          KUBECONFIG: join(work, "unused"),
        },
      }
    );
    console.log(stdout.trim());
  };
  await run(command);
  assert.equal(writes.length, 1);
  assert.deepEqual(writes[0].slice(0, 2), ["PUT", itemPath]);
  assert.equal(writes[0][2].metadata.annotations.note, note);
  console.log("CRD annotation preserved", note);
  await run(patch);
  assert.equal(writes.length, 2);
  assert.deepEqual(writes[1].slice(0, 2), ["PATCH", statusPath]);
  assert.deepEqual(writes[1][2], { status: { storedVersions: ["true"] } });
  console.log("The status patch contains a string");
} finally {
  server.close();
  rmSync(work, { recursive: true });
}
