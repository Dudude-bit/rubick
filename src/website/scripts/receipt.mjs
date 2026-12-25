import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { TEXT } from "../src/lib/lang.ts";
import { fill, SITE } from "../src/lib/site.ts";
import { CLIENT, files, pages } from "./files.mjs";

const OWN = new URL(SITE.url).host;
const kilobytes = (list, size) =>
  Math.round(list.reduce((sum, file) => sum + size(file), 0) / 1024);
const ending = (suffix) => files.filter((file) => file.endsWith(suffix));
const zipped = (file) => gzipSync(readFileSync(file)).length;

const measured = {
  js: kilobytes(ending(".js"), zipped),
  css: kilobytes(ending(".css"), zipped),
  fonts: kilobytes(ending(".woff2"), (file) => statSync(file).size),
};

const strangers = new Set();
const missing = new Set();
for (const page of pages) {
  const html = readFileSync(page, "utf8");
  for (const [tag] of html.matchAll(
    /<(?:script|link|img|image|iframe|source)\b[^>]*>/gi
  )) {
    if (/rel=["'](?:canonical|alternate|me)["']/.test(tag)) continue;
    for (const [, list] of tag.matchAll(
      /(?:src|href|srcset)=["']([^"']+)["']/gi
    )) {
      for (const candidate of list.split(",")) {
        const [url] = candidate.trim().split(/\s+/);
        const { host, pathname } = new URL(url, SITE.url);
        if (host !== OWN) strangers.add(host);
        else if (!existsSync(join(CLIENT, pathname))) missing.add(pathname);
      }
    }
  }
}
if (strangers.size > 0) {
  console.error(`third-party resources: ${[...strangers].join(", ")}`);
  process.exit(1);
}
if (missing.size > 0) {
  console.error(`files that do not exist: ${[...missing].join(", ")}`);
  process.exit(1);
}

const marker = /(<span data-receipt="(\w+)"[^>]*>)[^<]*(<\/span>)/g;
for (const page of pages) {
  const html = readFileSync(page, "utf8");
  const found = html.match(marker)?.length ?? 0;
  if (found !== 1) {
    console.error(`${page}: expected one receipt, found ${found}`);
    process.exit(1);
  }
  writeFileSync(
    page,
    html.replace(
      marker,
      (_, open, lang, close) =>
        `${open}${fill(TEXT[lang].footer.receipt.text, measured)}${close}`
    )
  );
}
console.log(fill(TEXT.en.footer.receipt.text, measured));
console.log(`written into ${pages.length} pages`);
