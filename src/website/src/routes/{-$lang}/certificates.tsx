import { createFileRoute } from "@tanstack/react-router";
import { pageHead } from "../../lib/site";
import { CertificatesPage } from "../../pages/certificates";

export const Route = createFileRoute("/{-$lang}/certificates")({
  head: ({ params }) => pageHead(params.lang, "/certificates"),
  component: CertificatesPage,
});
