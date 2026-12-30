import { commands } from "@/lib/commands";
import { ERROR_CODES, errorCode } from "@/lib/error-utils";

import { RelatedShort, type RelatedObject } from "../registry";
import {
  CLUSTER_SECRET_STORES_CRD,
  EXTERNAL_SECRETS_CRD,
  SECRET_STORES_CRD,
} from "./data";
import { externalSecretRow } from "./model";

const GROUP = "external-secrets.io";

function externalSecretRelations(
  resource: Parameters<typeof externalSecretRow>[0]
): RelatedObject[] {
  const row = externalSecretRow(resource);
  const related: RelatedObject[] = [];
  if (row.targetName) {
    related.push({
      relation: "relSyncsInto",
      kind: "Secret",
      name: row.targetName,
      namespace: row.namespace,
      group: "",
    });
  }
  if (row.storeName) {
    related.push({
      relation: "relUsesStore",
      kind: row.storeKind,
      name: row.storeName,
      namespace: row.storeKind === "ClusterSecretStore" ? null : row.namespace,
      group: GROUP,
    });
  }
  return related;
}

async function storeIsReadable(
  kind: "SecretStore" | "ClusterSecretStore",
  name: string,
  namespace: string | null
) {
  const crd =
    kind === "ClusterSecretStore"
      ? CLUSTER_SECRET_STORES_CRD
      : SECRET_STORES_CRD;
  try {
    await commands.getCustomResource(crd, name, namespace);
  } catch (error) {
    // A deleted store is still a stated relation. Refusals and failures mean
    // the relation is only partially known and must reach the panel.
    if (errorCode(error) === ERROR_CODES.NOT_FOUND) return;
    throw error;
  }
}

async function externalSecretsIn(namespace: string | null) {
  return commands.listCustomResources(
    EXTERNAL_SECRETS_CRD,
    namespace,
    null,
    null
  );
}

export async function relatedTo(subject: {
  group: string;
  kind: string;
  namespace: string | null;
  name: string;
}): Promise<RelatedObject[] | null> {
  if (subject.group === GROUP && subject.kind === "ExternalSecret") {
    const resource = await commands.getCustomResource(
      EXTERNAL_SECRETS_CRD,
      subject.name,
      subject.namespace
    );
    const related = externalSecretRelations(resource);
    const store = related.find(
      (row) => row.kind === "SecretStore" || row.kind === "ClusterSecretStore"
    );
    if (store) {
      try {
        await storeIsReadable(
          store.kind as "SecretStore" | "ClusterSecretStore",
          store.name,
          store.namespace
        );
      } catch (error) {
        throw new RelatedShort(
          related.filter((row) => row.kind === "Secret"),
          error
        );
      }
    }
    return related;
  }

  if (subject.group === "" && subject.kind === "Secret") {
    const resources = await externalSecretsIn(subject.namespace);
    return resources
      .filter((resource) => {
        const row = externalSecretRow(resource);
        return row.targetName === subject.name;
      })
      .map((resource): RelatedObject => ({
        relation: "relSyncsInto",
        kind: "ExternalSecret",
        name: resource.name,
        namespace: resource.namespace,
        group: GROUP,
      }));
  }

  if (
    subject.group === GROUP &&
    (subject.kind === "SecretStore" || subject.kind === "ClusterSecretStore")
  ) {
    const resources = await externalSecretsIn(
      subject.kind === "ClusterSecretStore" ? null : subject.namespace
    );
    return resources
      .filter((resource) => {
        const row = externalSecretRow(resource);
        return (
          row.storeName === subject.name &&
          row.storeKind === subject.kind &&
          (subject.kind === "ClusterSecretStore" ||
            row.namespace === subject.namespace)
        );
      })
      .map((resource): RelatedObject => ({
        relation: "relManages",
        kind: "ExternalSecret",
        name: resource.name,
        namespace: resource.namespace,
        group: GROUP,
      }));
  }

  return null;
}
