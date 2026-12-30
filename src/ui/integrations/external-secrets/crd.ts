import type { CrdColumn } from "../kit";
import { matchMultiple, orNone, orNotWritten, readyColumn } from "../kit";
import type { CrdView, SecretStoreKind } from "../registry";

import { externalSecretRow, storeRow } from "./model";

const GROUP = "external-secrets.io";

const externalSecretColumns: CrdColumn[] = [
  {
    id: "target",
    header: "targetSecret",
    accessor: (resource) => externalSecretRow(resource).targetName,
    cell: orNone,
  },
  {
    id: "store",
    header: "secretStore",
    accessor: (resource) => {
      const row = externalSecretRow(resource);
      return row.storeName ? `${row.storeKind}/${row.storeName}` : null;
    },
    cell: orNone,
  },
  readyColumn,
  {
    id: "refresh",
    header: "refreshTime",
    accessor: (resource) => externalSecretRow(resource).refreshTime,
    cell: orNotWritten,
  },
  {
    id: "creationPolicy",
    header: "creationPolicy",
    accessor: (resource) => externalSecretRow(resource).creationPolicy,
    cell: orNone,
  },
  {
    id: "reason",
    header: "controllerReason",
    accessor: (resource) => externalSecretRow(resource).ready?.reason,
    cell: orNone,
  },
  {
    id: "message",
    header: "controllerMessage",
    accessor: (resource) => externalSecretRow(resource).ready?.message,
    cell: orNone,
  },
];

function storeColumns(kind: SecretStoreKind): CrdColumn[] {
  return [
    {
      id: "provider",
      header: "provider",
      accessor: (resource) => storeRow(resource, kind).provider,
      cell: orNone,
    },
    readyColumn,
  ];
}

const match = matchMultiple([
  [GROUP, "ExternalSecret"],
  [GROUP, "SecretStore"],
  [GROUP, "ClusterSecretStore"],
]);

export const crd: CrdView = {
  matches: match,
  columnsFor: (kind) => {
    switch (kind) {
      case "ExternalSecret":
        return externalSecretColumns;
      case "SecretStore":
        return storeColumns("SecretStore");
      case "ClusterSecretStore":
        return storeColumns("ClusterSecretStore");
      default:
        return [];
    }
  },
};
