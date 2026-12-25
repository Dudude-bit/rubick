import { readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";

export const CLIENT = join(
  resolve(import.meta.dirname, ".."),
  "dist",
  "client"
);

export const files = readdirSync(CLIENT, {
  recursive: true,
  withFileTypes: true,
})
  .filter((entry) => entry.isFile())
  .map((entry) => join(entry.parentPath, entry.name));

export const pages = files.filter((file) => file.endsWith(".html"));

export const pathOf = (page) =>
  `/${relative(CLIENT, page)}`
    .replace(/index\.html$/, "")
    .replace(/(.)\/$/, "$1");
