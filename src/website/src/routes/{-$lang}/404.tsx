import { createFileRoute } from "@tanstack/react-router";
import { langOfParam, TEXT } from "../../lib/lang";
import { NotFoundPage } from "../../pages/not-found";

export const Route = createFileRoute("/{-$lang}/404")({
  head: ({ params }) => ({
    meta: [
      { title: TEXT[langOfParam(params.lang)].lost },
      { name: "robots", content: "noindex" },
    ],
  }),
  component: NotFoundPage,
});
