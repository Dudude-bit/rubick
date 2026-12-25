import { createContext, use } from "react";
import { en } from "../text/en";
import { ru } from "../text/ru";

export const TEXT = { en, ru };
export const LANGS = ["en", "ru"] as const;

export type Lang = (typeof LANGS)[number];
export type Text = typeof en;

export const langOfParam = (param: string | undefined): Lang =>
  param === "ru" ? "ru" : "en";

export const langOfPath = (path: string) => langOfParam(path.split("/")[1]);

export const otherLang = (lang: Lang): Lang => (lang === "en" ? "ru" : "en");

export const bare = (path: string) =>
  path.replace(/^\/ru(?=\/|$)/, "").replace(/(.)\/$/, "$1") || "/";

export const localized = (lang: Lang, path: string) => {
  if (lang === "en") return path;
  return path === "/" || path.startsWith("/#")
    ? `/ru${path.slice(1)}`
    : `/ru${path}`;
};

export const LangContext = createContext<Lang>("en");

export function useText() {
  const lang = use(LangContext);
  return {
    lang,
    t: TEXT[lang],
    to: (path: string) => localized(lang, path),
  };
}
