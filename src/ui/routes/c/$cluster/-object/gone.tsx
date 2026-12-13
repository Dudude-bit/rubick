import { useQuery } from "@tanstack/react-query";
import { Ghost } from "lucide-react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { ErrorDetails } from "@/components/ui/error-details";
import { ResourceRef } from "@/components/object/ResourceRef";
import { parts } from "@/i18n/parts";
import { useT } from "@/i18n/useT";
import { commands } from "@/lib/commands";
import { errorToShow } from "@/lib/error-utils";
import { queryKeys } from "@/lib/query-keys";
import { STALE_TIMES } from "@/lib/refresh";
import type { KnownOwners, Owner } from "@/hooks/useLastOwners";
import { OwnerRef } from "../-peek/OwnerRef";
import {
  readDeploymentReplicaSets,
  revisionOwnerIssue,
} from "@/lib/deployment-revisions";
import { RevisionOwnerNotice } from "./RevisionOwnerNotice";

/**
 * A replaced pod's read is a 404, and the raw ApiError said only that. The
 * last read still names who owned it, and so who made what runs now. With no
 * read to go by, nothing says it ever existed, so it is not said to be gone.
 */
export function GoneNotice({
  kind,
  namespace,
  owners,
  error,
  className,
}: {
  kind: string;
  namespace: string | null;
  owners: KnownOwners;
  error: Error | string;
  className?: string;
}) {
  const t = useT();
  const owner = owners?.find((o) => o.controller) ?? owners?.[0];
  const ref = owner && <OwnerRef owner={owner} namespace={namespace} />;
  return (
    <Alert className={className}>
      <Ghost aria-hidden="true" />
      <AlertTitle className="text-fg">
        {t("empty", owners === undefined ? "absentTitle" : "goneTitle", {
          kind,
        })}
      </AlertTitle>
      <AlertDescription className="space-y-1.5">
        {owner?.kind === "ReplicaSet" && namespace ? (
          <ReplicaSetSuccession owner={owner} namespace={namespace} />
        ) : owner ? (
          <p>
            {parts(
              t(
                "empty",
                REPLACES.has(owner.kind) ? "goneReplacedBy" : "goneOwnedBy",
                { kind: owner.kind }
              ),
              { owner: ref }
            )}
          </p>
        ) : (
          // Only a read that looked can say nothing owned it.
          owners && <p>{t("empty", "goneUnowned")}</p>
        )}
        <ErrorDetails text={errorToShow(error)} />
      </AlertDescription>
    </Alert>
  );
}

/**
 * What replaces a pod a ReplicaSet owned. After a rollout that ReplicaSet is
 * scaled to 0 and replaces nothing: the Deployment above it does, through its
 * current one. Until the ReplicaSet is read, only the ownership is said.
 */
function ReplicaSetSuccession({
  owner,
  namespace,
}: {
  owner: Owner;
  namespace: string;
}) {
  const t = useT();
  const replicaSetRead = useQuery({
    queryKey: queryKeys.detail("ReplicaSet", namespace, owner.name),
    queryFn: () => commands.getReplicaset(owner.name, namespace),
    staleTime: STALE_TIMES.resourceDetail,
    retry: false,
    enabled: !!owner.uid?.trim(),
  });
  const replicaSetIssue = revisionOwnerIssue(
    owner,
    replicaSetRead,
    t,
    replicaSetRead.data ? (replicaSetRead.data.uid?.trim() ?? "") : undefined
  );
  const replicaSet = replicaSetIssue ? undefined : replicaSetRead.data;
  const deployment = replicaSet?.ownerReferences.find(
    (ref) => ref.controller && ref.kind === "Deployment"
  );
  const wants = (replicaSet?.replicas.desired ?? 0) > 0;
  // A live ReplicaSet may outlast its Deployment. Confirm that link with a
  // single GET, without requiring permission to list the other revisions.
  const parent = useQuery({
    queryKey: queryKeys.detail("Deployment", namespace, deployment?.name),
    queryFn: () => commands.getDeployment(deployment!.name, namespace),
    enabled: wants && !!deployment?.uid?.trim(),
    staleTime: 0,
    retry: false,
  });
  const siblings = useQuery({
    queryKey: queryKeys.deploymentReplicaSets(
      namespace,
      deployment?.name,
      deployment?.uid
    ),
    queryFn: () =>
      readDeploymentReplicaSets(deployment!.name, namespace, deployment?.uid),
    enabled: !!deployment && !wants,
    staleTime: STALE_TIMES.resourceList,
    retry: false,
  });
  const issue =
    replicaSetIssue ??
    (wants
      ? revisionOwnerIssue(
          deployment,
          parent,
          t,
          parent.data ? (parent.data.uid?.trim() ?? "") : undefined
        )
      : revisionOwnerIssue(deployment, siblings, t));
  if (issue)
    return (
      <>
        <p>
          {parts(
            t("empty", wants ? "goneReplacedBy" : "goneOwnedBy", {
              kind: owner.kind,
            }),
            {
              owner: replicaSetIssue ? (
                owner.name
              ) : (
                <OwnerRef owner={owner} namespace={namespace} />
              ),
            }
          )}
        </p>
        <RevisionOwnerNotice issue={issue} />
      </>
    );
  const current = siblings.data?.find(
    (rs) =>
      rs.revision !== null &&
      rs.revision === rs.currentRevision &&
      rs.name !== owner.name
  );
  const nodes = {
    owner: <OwnerRef owner={owner} namespace={namespace} />,
    replicaSet: <OwnerRef owner={owner} namespace={namespace} />,
    deployment: deployment && (
      <ResourceRef
        kind="Deployment"
        name={deployment.name}
        namespace={namespace}
        showKind={false}
      />
    ),
    current: current && (
      <ResourceRef
        kind="ReplicaSet"
        name={current.name}
        namespace={namespace}
        showKind={false}
      />
    ),
  };
  const key =
    !replicaSet || (!wants && deployment && siblings.isPending)
      ? "goneOwnedBy"
      : wants
        ? deployment && parent.isSuccess && !parent.isFetching
          ? "goneThroughReplicaSet"
          : "goneReplacedBy"
        : !deployment
          ? "goneScaledDown"
          : current
            ? "goneRolledTo"
            : "goneRolledOn";
  return <p>{parts(t("empty", key, { kind: owner.kind }), nodes)}</p>;
}

/** Controllers that make a new object when one of theirs disappears. */
const REPLACES = new Set([
  "ReplicaSet",
  "StatefulSet",
  "DaemonSet",
  "ReplicationController",
  "Job",
  "Deployment",
]);
