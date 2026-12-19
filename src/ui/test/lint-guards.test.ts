import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

const VIOLATIONS: Record<string, string> = {
  "no-refetch-interval": `export const q = { refetchInterval: 1000 };`,
  "no-raw-colour": `export const c = "flex bg-red-500";`,
  "no-theme-branch": `export const c = "dark:bg-canvas";`,
  "no-legacy-token": `export const c = "text-muted-foreground";`,
  "no-vendor-import": `export { x } from "@/integrations/cert-manager";`,
  "status-is-a-code": `export const b = <Badge status={t("ready")} />;`,
  "no-native-select": `export const s = <select />;`,
  "no-overlay-scrollbar": `export const c = "overflow-y-auto scrollbar-thin";`,
  "type-scale": `export const c = "flex text-[11.5px]";`,
};

/** Rules that hold only inside a folder, each case written there. */
const PLACED: Record<string, [string, string]> = {
  "store-records-are-named": [
    "stores",
    `export interface S { lastUsed: Record<string, number>; marks: { [context: string]: number } }`,
  ],
};

/**
 * A store's records by the shape they are written in, at the path they are
 * written to, and how many reports each is owed.
 */
const STORE_SHAPES: Record<string, [string, number]> = {
  "stores/forwards/nested.ts": [
    "export type Saved = Record<string, number>;",
    1,
  ],
  "stores/union-index.ts": [
    "export interface S { marks: { [context: string | symbol]: number } }",
    1,
  ],
  "stores/union-record.ts": [
    "export type Saved = Record<string | symbol, number>;",
    1,
  ],
  "stores/heritage.ts": [
    "export interface Saved extends Record<string, number> {}",
    1,
  ],
  "stores/implements.ts": [
    "export class Saved implements Record<string, number> { [key: symbol]: number }",
    1,
  ],
  "stores/local-record.ts": [
    "interface Record<K, V> { key: K; value: V } export interface Saved extends Record<string, number> {}",
    0,
  ],
  "stores/imported-record.ts": [
    'import type { Pair as Record } from "./pair"; export type Saved = Record<string, number>;',
    0,
  ],
  "stores/nested-record.ts": [
    "function local() { type Record<K, V> = [K, V]; const pair: Record<string, number> = ['a', 1]; return pair; } export type Saved = Record<string, number>;",
    1,
  ],
  "stores/value-record.ts": [
    "const Record = 1; export type Saved = Record<string, number>;",
    1,
  ],
  "stores/symbol-index.ts": [
    "export interface S { tags: { [tag: symbol]: number } }",
    0,
  ],
  "stores/forwards/nested.test.ts": [
    "export type Fixture = Record<string, number>;",
    0,
  ],
};

const CLEAN = `
import { useCapability } from "@/integrations";
import { IntegrationPage } from "./integrations/-components/IntegrationPage";
export const c = "bg-canvas text-fg-mut border-hair text-caption text-[0.85em]";
export const b = <Badge status={code}>{t("ready")}</Badge>;
export const s = <Select />;
export const l = "overflow-y-auto scrollbar-lane [scrollbar-width:none]";
export const cm = { scrollbarColor: "auto" };
export type Outside = Record<string, number>;
`;

interface Diagnostic {
  code: string;
  severity: string;
  filename: string;
}

let dir: string;
let found: Diagnostic[];

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "rubick-lint-"));
  for (const [rule, code] of Object.entries(VIOLATIONS))
    writeFileSync(join(dir, `${rule}.tsx`), code);
  for (const [rule, [folder, code]] of Object.entries(PLACED)) {
    mkdirSync(join(dir, folder), { recursive: true });
    writeFileSync(join(dir, folder, `${rule}.tsx`), code);
  }
  for (const [path, [code]] of Object.entries(STORE_SHAPES)) {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), `${code}\n${VIOLATIONS["no-raw-colour"]}`);
  }
  writeFileSync(join(dir, "clean.tsx"), CLEAN);
  const run = spawnSync(
    "node_modules/.bin/vp",
    ["lint", "-f", "json", "--threads=2", dir],
    { encoding: "utf8" }
  );
  found = (JSON.parse(run.stdout) as { diagnostics: Diagnostic[] }).diagnostics;
}, 60_000);

afterAll(() => rmSync(dir, { recursive: true, force: true }));

const rubickIn = (file: string) =>
  found
    .filter((d) => d.filename.endsWith(`/${file}`))
    .filter((d) => d.code.startsWith("rubick("));

describe("the project's own lint guards", () => {
  /**
   * The guards live in a local plugin the config has to load and switch on
   * by name; a rule dropped from the config fails nothing and guards nothing.
   */
  it.each([...Object.keys(VIOLATIONS), ...Object.keys(PLACED)])(
    "refuse %s as an error",
    (rule) => {
      expect(rubickIn(`${rule}.tsx`)).toContainEqual(
        expect.objectContaining({ code: `rubick(${rule})`, severity: "error" })
      );
    }
  );

  /** Fails if a store's string-keyed record, either way it is spelled, passes: the guard counts both. */
  it("refuse each string-keyed record in a store", () => {
    expect(
      rubickIn("store-records-are-named.tsx").filter(
        (d) => d.code === "rubick(store-records-are-named)"
      )
    ).toHaveLength(2);
  });

  /**
   * A string-keyed record is refused in a store however it is written and
   * wherever under `stores/` it lies; a store's test may still use one.
   * Fails if a shape or a folder gets past the rule.
   */
  it.each(Object.entries(STORE_SHAPES))(
    "count %s as the store rule's to refuse",
    (path, [, owed]) => {
      const codes = rubickIn(path).map((d) => d.code);
      expect(codes).toContain("rubick(no-raw-colour)");
      expect(
        codes.filter((code) => code === "rubick(store-records-are-named)")
      ).toHaveLength(owed);
    }
  );

  /** Fails if a scrollbar width or colour reaches WebKit through a style object or a class built in a template, the two ways around the class name. */
  it("refuse an overlay scrollbar however it is spelled", () => {
    const spelled = {
      "overlay-object.tsx": `export const s = { scrollbarWidth: "thin" };`,
      "overlay-template.tsx":
        "export const c = (x: string) => `${x} [scrollbar-color:red]`;",
    };
    const at = mkdtempSync(join(tmpdir(), "rubick-lint-"));
    try {
      for (const [file, code] of Object.entries(spelled))
        writeFileSync(join(at, file), code);
      const run = spawnSync(
        "node_modules/.bin/vp",
        ["lint", "-f", "json", "--threads=2", at],
        { encoding: "utf8" }
      );
      const codes = (
        JSON.parse(run.stdout) as { diagnostics: Diagnostic[] }
      ).diagnostics.map((d) => `${d.filename.split("/").pop()} ${d.code}`);
      for (const file of Object.keys(spelled))
        expect(codes).toContain(`${file} rubick(no-overlay-scrollbar)`);
    } finally {
      rmSync(at, { recursive: true, force: true });
    }
  }, 60_000);

  /** index.css is not linted. Fails if a utility there sets a scrollbar width or colour, which brings the overlay back to every scroller wearing it. */
  it("find no overlay scrollbar in the stylesheet", () => {
    const css = readFileSync("src/ui/index.css", "utf8");
    expect(css).not.toMatch(/scrollbar-width:(?!\s*none\b)/);
    expect(css).not.toMatch(/scrollbar-color:(?!\s*auto\b)/);
  });

  /** A pattern that also matched role tokens would be switched off within a day. */
  it("pass the code they point people to", () => {
    expect(rubickIn("clean.tsx")).toEqual([]);
  });
});
