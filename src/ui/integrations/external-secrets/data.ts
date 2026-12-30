import type { CustomResourceInfo } from "@/generated/types";
import { commands } from "@/lib/commands";
import { ERROR_CODES, errorCode, errorToShow } from "@/lib/error-utils";

import {
  externalSecretRow,
  producerFrom,
  storeRow,
  type ExternalSecretRow,
} from "./model";
import type { SecretProducer } from "../registry";

export const GROUP = "external-secrets.io";
export const PICTURE_KEY = ["external-secrets", "picture"] as const;
export const EXTERNAL_SECRETS_CRD = `externalsecrets.${GROUP}`;
export const SECRET_STORES_CRD = `secretstores.${GROUP}`;
export const CLUSTER_SECRET_STORES_CRD = `clustersecretstores.${GROUP}`;

export interface UnreadKind {
  kind: string;
  crd: string;
  reason: string;
}

export interface ExternalSecretsPicture {
  externalSecrets: CustomResourceInfo[];
  secretStores: CustomResourceInfo[];
  clusterSecretStores: CustomResourceInfo[];
  unread: UnreadKind[];
}

interface KindRead {
  items: CustomResourceInfo[];
  unread: UnreadKind | null;
}

async function readKind(kind: string, crd: string): Promise<KindRead> {
  try {
    return {
      items: await commands.listCustomResources(crd, null, null, null),
      unread: null,
    };
  } catch (error) {
    // A missing CRD means the operator version does not serve this kind. It is
    // an absence, unlike a refusal or a failed read.
    if (errorCode(error) === ERROR_CODES.NOT_FOUND) {
      return { items: [], unread: null };
    }
    return {
      items: [],
      unread: { kind, crd, reason: errorToShow(error) },
    };
  }
}

async function storeFor(
  row: ExternalSecretRow
): Promise<SecretProducer["store"]> {
  if (!row.storeName) return null;
  const crd =
    row.storeKind === "ClusterSecretStore"
      ? CLUSTER_SECRET_STORES_CRD
      : SECRET_STORES_CRD;
  try {
    const resource = await commands.getCustomResource(
      crd,
      row.storeName,
      row.storeKind === "ClusterSecretStore" ? null : row.namespace
    );
    return storeRow(resource, row.storeKind);
  } catch (error) {
    // A deleted store is a useful diagnosis on the ExternalSecret itself. A
    // refusal or timeout remains unread and must reach the caller.
    if (errorCode(error) === ERROR_CODES.NOT_FOUND) return null;
    throw error;
  }
}

/** Read the three operator lists. Each kind keeps its own unread state. */
export async function fetchPicture(): Promise<ExternalSecretsPicture> {
  const [external, stores, clusterStores] = await Promise.all([
    readKind("ExternalSecret", EXTERNAL_SECRETS_CRD),
    readKind("SecretStore", SECRET_STORES_CRD),
    readKind("ClusterSecretStore", CLUSTER_SECRET_STORES_CRD),
  ]);
  return {
    externalSecrets: external.items,
    secretStores: stores.items,
    clusterSecretStores: clusterStores.items,
    unread: [external.unread, stores.unread, clusterStores.unread].filter(
      (entry): entry is UnreadKind => entry !== null
    ),
  };
}

/** Find every ExternalSecret that targets one namespaced Secret. */
export async function producerOf(
  namespace: string,
  secretName: string
): Promise<SecretProducer[]> {
  const resources = await commands.listCustomResources(
    EXTERNAL_SECRETS_CRD,
    namespace,
    null,
    null
  );
  const matches = resources
    .map(externalSecretRow)
    .filter((row) => row.targetName === secretName);

  return Promise.all(
    matches.map(async (row) =>
      producerFrom(
        resources.find((resource) => resource.name === row.name)!,
        await storeFor(row)
      )
    )
  );
}
