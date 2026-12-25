import { createFileRoute } from "@tanstack/react-router";
import { pageHead } from "../../lib/site";
import { ComparePage } from "../../pages/compare";

export const Route = createFileRoute("/{-$lang}/compare")({
  head: ({ params }) => pageHead(params.lang, "/compare"),
  component: ComparePage,
});
