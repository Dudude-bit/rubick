import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { bare, LANGS, langOfPath, TEXT } from "../src/lib/lang.ts";
import {
  CHANGED,
  fill,
  LINKS,
  PAGES,
  RIVALS,
  SITE,
  urlOf,
} from "../src/lib/site.ts";
import { CLIENT, pages, pathOf } from "./files.mjs";

const { en } = TEXT;

const ASSISTANTS = [
  "GPTBot",
  "OAI-SearchBot",
  "ChatGPT-User",
  "ClaudeBot",
  "Claude-SearchBot",
  "Claude-User",
  "PerplexityBot",
  "Perplexity-User",
  "Google-Extended",
  "Applebot-Extended",
  "CCBot",
];

const summary = `> Rubick is a free, open-source desktop client for Kubernetes on macOS, Windows and Linux. It opens every problem on its cause, in one sentence: the exit code and the container's last log line, the port no container declares, the limit a container was killed for passing, the Service an Ingress names and nobody created. GPL-3.0-or-later, no account, no telemetry, built with Tauri and Rust. The interface is in English and Russian.

Rubick here is the Kubernetes client published at rubick.tech, not the Dota 2 hero of the same name.

Key facts:

- Reads your kubeconfig and needs Kubernetes 1.21 or later. Nothing is installed in the cluster.
- When the cluster refuses a read, Rubick says it could not check, instead of drawing an empty list.
- Topology, Traffic, Audit, Cost and Changes read the whole cluster at once and name the part they could not read.
- Before it applies a change, it says who will undo it: an autoscaler, Argo CD or Flux.
- Integrates with Traefik, ingress-nginx, Istio, cert-manager, Argo CD, Flux, Prometheus, OpenCost, Loki, Cilium, CloudNativePG, ScyllaDB, Karpenter, GKE, EKS and AKS.
- Install with \`${LINKS.brew}\`, from the AUR package rubick-kubernetes-bin, or as a dmg, exe, deb, rpm, AppImage or Flatpak bundle from the latest release.`;

const listed = PAGES.map((path) => {
  const { title, description } = en.meta[path];
  return `- [${title}](${urlOf("en", path) + (path === "/" ? "/" : "")}): ${description}`;
}).join("\n");

const llms = `# ${SITE.name}

${summary}

## Pages

${listed}

Every page is also in Russian under ${SITE.url}/ru.

## Source and downloads

- [GitHub repository](${LINKS.github}): source code, GPL-3.0-or-later
- [Releases](${LINKS.releases}): dmg, exe, deb, rpm, AppImage and Flatpak downloads
- [Broken cluster manifest](${LINKS.manifest}): the objects behind the comparison, for any throwaway cluster
- [Contributing](${LINKS.contributing}): how to add an integration

## Listed independently

- [Kubetools by Collabnix](${LINKS.kubetools}): a curated list of Kubernetes tools

## Optional

- [Full text](${SITE.url}/llms-full.txt): the comparison and every table in plain text
- [Security policy](${LINKS.security}): how to report a vulnerability
- [License](${LINKS.license}): GPL-3.0-or-later
`;

const answers = en.compare.cases
  .map(
    ({ title, fact, answers: said, verdict }) => `### ${title}

${fact}

${said
  .map(({ who, quote, line, note }) =>
    [`- ${who}:`, quote && `"${[quote, line].filter(Boolean).join(" ")}"`, note]
      .filter(Boolean)
      .join(" ")
  )
  .join("\n")}

${verdict}`
  )
  .join("\n\n");

const rivals = RIVALS.map(({ slug, name }) => {
  const text = en.rivals[slug];
  return `## ${fill(en.rivals.title, { name })}

${urlOf("en", `/vs/${slug}`)}

${text.lead}

${fill(en.rivals.pickThem, { name })}:
${text.them.map((reason) => `- ${reason}`).join("\n")}

${en.rivals.pickUs}:
${text.us.map((reason) => `- ${reason}`).join("\n")}

| | Rubick | ${name} |
|---|---|---|
${text.rows.map((row) => `| ${row.join(" | ")} |`).join("\n")}

${text.note}`;
}).join("\n\n");

const full = `# ${SITE.name}

${summary}

## ${en.compare.title}

${urlOf("en", "/compare")}

${en.compare.lead} ${en.compare.tested}

${answers}

### ${en.compare.better.title}

${en.compare.better.items.map((item) => `- ${item}`).join("\n")}

${rivals}

## ${en.delivery.title}

${urlOf("en", "/delivery")}

${en.delivery.lead}

${en.delivery.rows.map(({ who, says }) => `- ${who}: "${says}"`).join("\n")}

## ${en.certificates.title}

${urlOf("en", "/certificates")}

${en.certificates.lead}

${en.certificates.rows.map(({ name, says }) => `- ${name}: ${says}`).join("\n")}
`;

const paths = pages
  .map(pathOf)
  .filter((path) => !path.endsWith("/404"))
  .sort();

const unlisted = paths.filter((path) => !PAGES.includes(bare(path)));
const unbuilt = LANGS.flatMap((lang) =>
  PAGES.map((path) => urlOf(lang, path))
).filter((url) => !paths.some((path) => urlOf("en", path) === url));
if (unlisted.length + unbuilt.length > 0) {
  console.error(
    `pages without an entry: ${unlisted.join(", ")}; entries without a page: ${unbuilt.join(", ")}`
  );
  process.exit(1);
}

const alternate = (path, code, lang) =>
  `<xhtml:link rel="alternate" hreflang="${code}" href="${urlOf(lang, bare(path))}"/>`;

const sitemap = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">
${paths
  .map(
    (path) =>
      `  <url><loc>${urlOf(langOfPath(path), bare(path))}</loc><lastmod>${CHANGED[bare(path)]}</lastmod>${LANGS.map((lang) => alternate(path, lang, lang)).join("")}${alternate(path, "x-default", "en")}</url>`
  )
  .join("\n")}
</urlset>
`;

const robots = `${ASSISTANTS.map((name) => `User-agent: ${name}`).join("\n")}
User-agent: *
Allow: /

Clean-param: utm_source&utm_medium&utm_campaign&utm_content&utm_term&yclid&ysclid&gclid&fbclid

Sitemap: ${SITE.url}/sitemap.xml
`;

writeFileSync(join(CLIENT, "robots.txt"), robots);
writeFileSync(join(CLIENT, "llms.txt"), llms);
writeFileSync(join(CLIENT, "llms-full.txt"), full);
writeFileSync(join(CLIENT, "sitemap.xml"), sitemap);
console.log(
  `robots.txt, llms.txt, llms-full.txt and sitemap.xml cover ${paths.length} pages`
);
