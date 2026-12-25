import { createFileRoute, notFound } from "@tanstack/react-router";
import { pageHead, RIVALS, type Rival } from "../../../lib/site";
import { RivalPage } from "../../../pages/rival";

const named = (slug: string): Rival => {
  const rival = RIVALS.find((item) => item.slug === slug);
  if (!rival) throw notFound();
  return rival;
};

export const Route = createFileRoute("/{-$lang}/vs/$rival")({
  loader: ({ params }) => named(params.rival),
  head: ({ params, loaderData }) =>
    loaderData ? pageHead(params.lang, `/vs/${loaderData.slug}`) : {},
  component: Rivalry,
});

function Rivalry() {
  return <RivalPage rival={Route.useLoaderData()} />;
}
