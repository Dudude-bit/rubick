import {
  LANGS,
  langOfParam,
  localized,
  otherLang,
  TEXT,
  type Lang,
} from "./lang";

const GH = "https://github.com/Dudude-bit/rubick";

export const SITE = { name: "Rubick", url: "https://rubick.tech" };

export const LINKS = {
  github: GH,
  releases: `${GH}/releases/latest`,
  contributing: `${GH}/blob/main/CONTRIBUTING.md`,
  security: `${GH}/blob/main/SECURITY.md`,
  license: `${GH}/blob/main/LICENSE`,
  aur: "https://aur.archlinux.org/packages/rubick-kubernetes-bin",
  aurKeeper: "https://github.com/Prototik",
  kubetools: "https://github.com/collabnix/kubetools",
  brew: "brew install --cask Dudude-bit/tap/rubick",
  manifest: `${SITE.url}/broken.yaml`,
  report: `${GH}/issues/new?${new URLSearchParams({
    title: "Rubick got this wrong: ",
    body: [
      "**What the cluster reported**",
      "",
      "**What Rubick showed**",
      "",
      "**What was actually true**",
      "",
      "**Rubick version, Kubernetes version**",
      "",
      "**Smallest manifest that reproduces it** (no kubeconfigs, no secrets)",
      "",
      "```yaml",
      "```",
    ].join("\n"),
  })}`,
};

export const RIVALS = [
  { slug: "radar", name: "Radar" },
  { slug: "headlamp", name: "Headlamp" },
  { slug: "k9s", name: "k9s" },
  { slug: "lens", name: "Lens" },
] as const;

export type Rival = (typeof RIVALS)[number];

export const fill = (text: string, values: Record<string, string | number>) =>
  text.replace(/\{(\w+)\}/g, (whole, key: string) =>
    String(values[key] ?? whole)
  );

export const preloadFont = (href: string) => ({
  rel: "preload",
  as: "font",
  type: "font/woff2",
  href,
  crossOrigin: "anonymous" as const,
});

export const urlOf = (lang: Lang, path: string) =>
  `${SITE.url}${localized(lang, path)}`.replace(/\/$/, "");

export type PagePath = keyof (typeof TEXT)["en"]["meta"];

export const CHANGED: Record<PagePath, string> = {
  "/": "2026-12-25",
  "/compare": "2026-12-25",
  "/vs/radar": "2026-12-25",
  "/vs/headlamp": "2026-12-25",
  "/vs/k9s": "2026-12-25",
  "/vs/lens": "2026-12-25",
  "/delivery": "2026-12-25",
  "/certificates": "2026-12-25",
};

export const PAGES = Object.keys(CHANGED) as PagePath[];

export const cardOf = (lang: Lang, path: PagePath) =>
  `/og/${path === "/" ? "home" : path.slice(1).replace("/", "-")}-${lang}.png`;

const LOCALES = { en: "en_US", ru: "ru_RU" };

const node = (name: string) => ({ "@id": `${SITE.url}/#${name}` });

const graphOf = (lang: Lang, path: PagePath) => {
  const { title, description } = TEXT[lang].meta[path];
  const home = path === "/";
  return {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "Organization",
        ...node("organization"),
        name: SITE.name,
        url: SITE.url,
        logo: `${SITE.url}/apple-touch-icon.png`,
        sameAs: [GH],
      },
      {
        "@type": "WebSite",
        ...node("website"),
        name: SITE.name,
        url: SITE.url,
        inLanguage: LANGS,
        publisher: node("organization"),
      },
      {
        "@type": "SoftwareApplication",
        ...node("app"),
        name: SITE.name,
        alternateName: ["Rubick Kubernetes client", "Rubick for Kubernetes"],
        description: TEXT[lang].meta["/"].description,
        url: urlOf(lang, "/"),
        image: `${SITE.url}/apple-touch-icon.png`,
        screenshot: `${SITE.url}/images/overview-${lang}.avif`,
        applicationCategory: "DeveloperApplication",
        operatingSystem: "macOS, Windows, Linux",
        offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
        isAccessibleForFree: true,
        license: "https://www.gnu.org/licenses/gpl-3.0.html",
        downloadUrl: LINKS.releases,
        sameAs: [GH],
        subjectOf: {
          "@type": "CreativeWork",
          name: "Kubetools, a curated list of Kubernetes tools by Collabnix",
          url: LINKS.kubetools,
        },
        publisher: node("organization"),
      },
      {
        "@type": home ? "WebPage" : "TechArticle",
        "@id": `${urlOf(lang, path)}#page`,
        url: urlOf(lang, path),
        [home ? "name" : "headline"]: title,
        description,
        inLanguage: lang,
        dateModified: CHANGED[path],
        image: `${SITE.url}${cardOf(lang, path)}`,
        [home ? "mainEntity" : "about"]: node("app"),
        isPartOf: node("website"),
        author: node("organization"),
        publisher: node("organization"),
      },
    ],
  };
};

export function pageHead(param: string | undefined, path: PagePath) {
  const lang = langOfParam(param);
  const { title, description, headline } = TEXT[lang].meta[path];
  const url = urlOf(lang, path);
  const image = `${SITE.url}${cardOf(lang, path)}`;
  return {
    meta: [
      { title },
      { name: "description", content: description },
      { name: "robots", content: "max-image-preview:large" },
      { property: "og:site_name", content: SITE.name },
      { property: "og:type", content: path === "/" ? "website" : "article" },
      { property: "og:title", content: title },
      { property: "og:description", content: description },
      { property: "og:url", content: url },
      { property: "og:locale", content: LOCALES[lang] },
      {
        property: "og:locale:alternate",
        content: LOCALES[otherLang(lang)],
      },
      { property: "og:image", content: image },
      { property: "og:image:type", content: "image/png" },
      { property: "og:image:width", content: "1200" },
      { property: "og:image:height", content: "630" },
      { property: "og:image:alt", content: headline },
      { name: "twitter:card", content: "summary_large_image" },
      { name: "twitter:title", content: title },
      { name: "twitter:description", content: description },
      { name: "twitter:image", content: image },
      { name: "twitter:image:alt", content: headline },
    ],
    links: [
      { rel: "canonical", href: url },
      ...LANGS.map((code) => ({
        rel: "alternate",
        hrefLang: code,
        href: urlOf(code, path),
      })),
      { rel: "alternate", hrefLang: "x-default", href: urlOf("en", path) },
    ],
    scripts: [
      {
        type: "application/ld+json",
        children: JSON.stringify(graphOf(lang, path)).replace(/</g, "\\u003c"),
      },
    ],
  };
}
