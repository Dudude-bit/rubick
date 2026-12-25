import { createFileRoute, notFound, Outlet } from "@tanstack/react-router";
import rubikCyrillic from "@fontsource-variable/rubik/files/rubik-cyrillic-wght-normal.woff2?url";
import { preloadFont } from "../../lib/site";

export const Route = createFileRoute("/{-$lang}")({
  beforeLoad: ({ params }) => {
    if (params.lang !== undefined && params.lang !== "ru") throw notFound();
  },
  head: ({ params }) =>
    params.lang === "ru" ? { links: [preloadFont(rubikCyrillic)] } : {},
  component: Outlet,
});
