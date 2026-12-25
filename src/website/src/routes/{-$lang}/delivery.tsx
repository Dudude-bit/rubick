import { createFileRoute } from "@tanstack/react-router";
import { pageHead } from "../../lib/site";
import { DeliveryPage } from "../../pages/delivery";

export const Route = createFileRoute("/{-$lang}/delivery")({
  head: ({ params }) => pageHead(params.lang, "/delivery"),
  component: DeliveryPage,
});
