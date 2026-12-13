import { commands } from "@/lib/commands";
import { revisionsOfOwner } from "@/lib/changes";
import { ERROR_CODES, errorCode } from "@/lib/error-utils";
import type { T } from "@/i18n/useT";

/** Only the server can check the owner of an empty list. Check the owner on returned rows as well. */
export async function readDeploymentReplicaSets(
  name: string,
  namespace: string | null,
  uid: string | undefined
) {
  if (!uid?.trim()) return null;
  const rows = await commands.getDeploymentReplicasets(name, namespace, uid);
  return revisionsOfOwner(rows, uid);
}

export type OwnerIssue = {
  label: string;
  error: unknown;
  retry?: () => unknown;
};

export function revisionOwnerIssue(
  owner: { kind: string; name: string; uid?: string } | undefined,
  read: { error: unknown; data: unknown; refetch: () => unknown },
  t: T,
  observedUid?: string
): OwnerIssue | null {
  if (!owner) return null;
  const { kind, name, uid } = owner;
  if (
    (!read.error && !!uid?.trim() && !!observedUid && observedUid !== uid) ||
    (read.error && errorCode(read.error) === ERROR_CODES.NOT_FOUND)
  )
    return { label: t("lineage", "ownerGone", { kind, name }), error: null };
  if (!uid?.trim() || observedUid === "" || read.error || read.data === null)
    return {
      label: t("lineage", "ownerUnread", { kind, name }),
      error:
        read.error ??
        t(
          "action",
          uid?.trim() && observedUid !== "" ? "writeReplaced" : "writeNeedsUid"
        ),
      retry: uid?.trim() ? read.refetch : undefined,
    };
  return null;
}
