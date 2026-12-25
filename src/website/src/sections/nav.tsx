import { useRouterState } from "@tanstack/react-router";
import { FaGithub } from "react-icons/fa6";
import { LuLanguages, LuRoute, LuScale } from "react-icons/lu";
import { ButtonLink } from "../components/button-link";
import { LogoMark } from "../components/logo-mark";
import { bare, localized, otherLang, useText } from "../lib/lang";
import { LINKS, SITE } from "../lib/site";

const item =
  "inline-flex min-h-11 min-w-11 items-center justify-center gap-2 text-note text-mute transition-colors duration-150 hover:text-ink";

export function Nav() {
  const { lang, t, to } = useText();
  const path = useRouterState({ select: (state) => state.location.pathname });
  const other = otherLang(lang);
  return (
    <header className="flex h-20 items-center gap-x-2 sm:gap-x-7">
      <a
        href={to("/")}
        aria-label={t.nav.home}
        className="mr-auto flex min-h-11 items-center gap-2.5 text-[1.25rem] font-semibold tracking-[-0.02em]"
      >
        <LogoMark className="size-6.5" />
        {SITE.name}
      </a>
      <nav
        aria-label={t.nav.label}
        className="flex items-center gap-x-1 sm:gap-x-7"
      >
        <a href={to("/#paths")} className={`${item} max-lg:hidden`}>
          <LuRoute aria-hidden className="size-4.5" />
          {t.nav.paths}
        </a>
        <a href={to("/compare")} className={`${item} max-md:hidden`}>
          <LuScale aria-hidden className="size-4.5" />
          {t.nav.compare}
        </a>
        <a href={LINKS.github} className={`${item} max-sm:hidden`}>
          <FaGithub aria-hidden className="size-4.5 max-md:size-5" />
          <span className="max-md:sr-only">GitHub</span>
        </a>
        <a
          href={localized(other, bare(path))}
          hrefLang={other}
          lang={other}
          aria-label={`${t.nav.languageShort}, ${t.nav.language}`}
          className={item}
        >
          <LuLanguages aria-hidden className="size-4.5" />
          <span className="max-sm:hidden">{t.nav.language}</span>
          <span className="sm:hidden">{t.nav.languageShort}</span>
        </a>
        <ButtonLink href={to("/#install")}>{t.nav.download}</ButtonLink>
      </nav>
    </header>
  );
}
