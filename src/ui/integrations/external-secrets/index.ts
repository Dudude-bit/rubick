import { RefreshCw } from "lucide-react";

import { defineVendor, pageCount } from "../registry";
import { crd } from "./crd";
import {
  EXTERNAL_SECRETS_CRD,
  fetchPicture,
  PICTURE_KEY,
  producerOf,
} from "./data";
import { externalSecretRow } from "./model";
import { relatedTo } from "./related";
import { reportOf } from "./report";

export default defineVendor({
  id: "external-secrets",
  name: "External Secrets",
  extension: {
    gives: "externalSecretsGives",
    icon: RefreshCw,
    operator: true,
  },
  provides: {
    "secret.producer": ({ namespace, secretName }) =>
      producerOf(namespace, secretName),
    "object.related": relatedTo,
    "object.report": reportOf,
  },
  page: {
    count: pageCount({
      queryKey: PICTURE_KEY,
      queryFn: () => fetchPicture(),
      select: (picture) => picture.externalSecrets.length,
      tone: (picture) => {
        const failing = picture.externalSecrets.some(
          (resource) => externalSecretRow(resource).ready?.status === "False"
        );
        return failing ? "err" : picture.unread.length > 0 ? "unchecked" : null;
      },
      staleTime: 60_000,
    }),
    load: () => import("./page"),
    gate: { crd: EXTERNAL_SECRETS_CRD, namespaced: true },
  },
  crd,
});
