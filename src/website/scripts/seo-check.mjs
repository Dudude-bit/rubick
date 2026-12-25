import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { LANGS, localized, TEXT } from "../src/lib/lang.ts";
import { cardOf, CHANGED, PAGES, SITE, urlOf } from "../src/lib/site.ts";
import { CLIENT } from "./files.mjs";
import { DESCRIPTION, TITLE, widthIn } from "./serp.mjs";

const wrong = [];
const taken = new Map();
const plain = (text) =>
  text
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
const fileOf = (path) => join(CLIENT, path, "index.html");
const all = (html, pattern) =>
  [...html.matchAll(pattern)].map(([, hit]) => hit);
const idsIn = (path) =>
  all(readFileSync(fileOf(path), "utf8"), /\sid="([^"]+)"/g);

const cardSize = (path) => {
  const file = join(CLIENT, path);
  if (!existsSync(file)) return "missing";
  const head = readFileSync(file).subarray(16, 24);
  return `${head.readUInt32BE(0)}x${head.readUInt32BE(4)}`;
};

for (const lang of LANGS) {
  for (const path of PAGES) {
    const at = localized(lang, path);
    const html = readFileSync(fileOf(at), "utf8");
    const url = urlOf(lang, path);
    const { title, description, headline } = TEXT[lang].meta[path];
    const expect = (what, found, wanted) => {
      if (JSON.stringify(found) !== JSON.stringify(wanted))
        wrong.push(
          `${at}: ${what} is ${JSON.stringify(found)}, not ${JSON.stringify(wanted)}`
        );
    };
    const meta = (key) =>
      all(
        html,
        new RegExp(`<meta (?:name|property)="${key}" content="([^"]*)"`, "g")
      ).map(plain);

    expect("html lang", all(html, /<html[^>]*\slang="([^"]*)"/g), [lang]);
    expect("title", all(html, /<title>([^<]*)</g).map(plain), [title]);
    expect("description", meta("description"), [description]);
    expect("brand in the title", title.split(SITE.name).length - 1, 1);
    expect("number of h1", all(html, /<(h1)[\s>]/g).length, 1);
    expect("robots", meta("robots"), ["max-image-preview:large"]);
    expect("canonical", all(html, /rel="canonical" href="([^"]*)"/g), [url]);
    expect(
      "alternates",
      [...html.matchAll(/hrefLang="([^"]*)" href="(https:[^"]*)"/gi)].map(
        ([, code, href]) => `${code} ${href}`
      ),
      [
        ...LANGS.map((code) => `${code} ${urlOf(code, path)}`),
        `x-default ${urlOf("en", path)}`,
      ]
    );

    const image = `${SITE.url}${cardOf(lang, path)}`;
    expect("size of the card", cardSize(cardOf(lang, path)), "1200x630");
    for (const [key, wanted] of Object.entries({
      "og:site_name": SITE.name,
      "og:type": path === "/" ? "website" : "article",
      "og:title": title,
      "og:description": description,
      "og:url": url,
      "og:locale": lang === "ru" ? "ru_RU" : "en_US",
      "og:locale:alternate": lang === "ru" ? "en_US" : "ru_RU",
      "og:image": image,
      "og:image:type": "image/png",
      "og:image:width": "1200",
      "og:image:height": "630",
      "og:image:alt": headline,
      "twitter:card": "summary_large_image",
      "twitter:title": title,
      "twitter:description": description,
      "twitter:image": image,
      "twitter:image:alt": headline,
    }))
      expect(key, meta(key), [wanted]);

    for (const [what, text, budget] of [
      ["title", title, TITLE],
      ["description", description, DESCRIPTION],
    ]) {
      const wide = widthIn(text, budget);
      if (wide > budget.room)
        wrong.push(
          `${at}: ${what} is ${wide}px, a result shows ${budget.room}px`
        );
      if (taken.has(text))
        wrong.push(`${at}: ${what} is already used by ${taken.get(text)}`);
      taken.set(text, at);
    }

    const graphs = all(
      html,
      /<script type="application\/ld\+json">(.*?)<\/script>/gs
    ).map((text) => JSON.parse(text)["@graph"]);
    expect("number of json-ld blocks", graphs.length, 1);
    const nodes = graphs[0];
    const page = nodes.at(-1);
    expect("json-ld page", [page.url, page.dateModified], [url, CHANGED[path]]);
    const known = new Set(nodes.map((item) => item["@id"]));
    for (const reference of all(JSON.stringify(nodes), /\{"@id":"([^"]*)"\}/g))
      if (!known.has(reference))
        wrong.push(`${at}: json-ld points at ${reference}, which is not there`);

    for (const href of new Set(all(html, /<a [^>]*href="(\/[^"]*)"/g))) {
      const [to, id] = href.split("#");
      const target = to === "" ? at : to;
      if (!existsSync(fileOf(target)))
        wrong.push(`${at}: links to ${href}, which is not built`);
      else if (id && !idsIn(target).includes(id))
        wrong.push(`${at}: links to ${href}, which has no such place`);
    }
  }

  const lost = readFileSync(fileOf(localized(lang, "/404")), "utf8");
  if (!lost.includes('<meta name="robots" content="noindex"'))
    wrong.push(`${lang} 404 page can be indexed`);
}

const sitemap = readFileSync(join(CLIENT, "sitemap.xml"), "utf8");
const listed = all(sitemap, /<loc>([^<]*)</g).sort();
const built = LANGS.flatMap((lang) =>
  PAGES.map((path) => urlOf(lang, path))
).sort();
if (listed.join() !== built.join())
  wrong.push(`sitemap lists ${listed.length} pages, ${built.length} are built`);

if (wrong.length > 0) {
  console.error(wrong.join("\n"));
  process.exit(1);
}
console.log(`${built.length} pages pass the search checks`);
