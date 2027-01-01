import type { ReplicaSetInfo } from "@/generated/types";

export function verifiedOwnerReferences(
  ownerReferences: ReplicaSetInfo["ownerReferences"] | undefined,
  owner: { uid?: string } | undefined,
  ownerIssue: unknown,
  siblingsData: unknown
) {
  if (!owner?.uid?.trim() || ownerIssue || siblingsData === undefined)
    return undefined;
  return ownerReferences;
}
