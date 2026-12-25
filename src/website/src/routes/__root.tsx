import {
  createRootRoute,
  HeadContent,
  Outlet,
  Scripts,
  useRouterState,
} from "@tanstack/react-router";
import monoLatin from "@fontsource-variable/jetbrains-mono/files/jetbrains-mono-latin-wght-normal.woff2?url";
import rubikLatin from "@fontsource-variable/rubik/files/rubik-latin-wght-normal.woff2?url";
import { LangContext, langOfPath } from "../lib/lang";
import { preloadFont } from "../lib/site";
import { NotFoundPage } from "../pages/not-found";
import appCss from "../styles.css?url";

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { name: "color-scheme", content: "light dark" },
    ],
    links: [
      preloadFont(rubikLatin),
      preloadFont(monoLatin),
      { rel: "stylesheet", href: appCss },
      { rel: "icon", type: "image/svg+xml", href: "/logo.svg" },
      { rel: "apple-touch-icon", href: "/apple-touch-icon.png" },
    ],
  }),
  component: RootComponent,
  notFoundComponent: NotFoundPage,
});

function RootComponent() {
  const lang = useRouterState({
    select: (state) => langOfPath(state.location.pathname),
  });
  return (
    <html lang={lang}>
      <head>
        <meta
          name="theme-color"
          media="(prefers-color-scheme: light)"
          content="#f4f7fd"
        />
        <meta
          name="theme-color"
          media="(prefers-color-scheme: dark)"
          content="#14171d"
        />
        <HeadContent />
      </head>
      <body>
        <LangContext value={lang}>
          <Outlet />
        </LangContext>
        <Scripts />
      </body>
    </html>
  );
}
