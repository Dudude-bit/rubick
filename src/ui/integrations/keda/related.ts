import { commands } from "@/lib/commands";
import { ERROR_CODES, errorCode } from "@/lib/error-utils";
import { RelatedShort, type RelatedObject } from "../registry";
import { GROUP, SCALED_JOBS_CRD, SCALED_OBJECTS_CRD } from "./data";
import { scaledJobRow, scaledObjectRow } from "./model";

const scalerCrd = (kind: string) =>
  kind === "ScaledJob" ? SCALED_JOBS_CRD : SCALED_OBJECTS_CRD;

async function listScaler(crd: string, namespace: string | null) {
  try {
    return await commands.listCustomResources(crd, namespace, null, null);
  } catch (error) {
    if (errorCode(error) === ERROR_CODES.NOT_FOUND) return [];
    throw error;
  }
}

function targetGroup(kind: string, apiVersion: string | null) {
  if (!apiVersion)
    return kind === "ReplicationController"
      ? ""
      : kind === "CronJob" || kind === "Job"
        ? "batch"
        : "apps";
  if (apiVersion.includes("/")) return apiVersion.split("/", 1)[0];
  return "";
}

function isWorkload(kind: string) {
  return [
    "Deployment",
    "StatefulSet",
    "DaemonSet",
    "ReplicaSet",
    "Job",
    "CronJob",
  ].includes(kind);
}

type ControllerOwner = {
  api_version: string;
  kind: string;
  name: string;
  uid: string;
  controller?: boolean;
};

function rowFor(resource: Parameters<typeof scaledObjectRow>[0]) {
  return resource.kind === "ScaledJob"
    ? scaledJobRow(resource)
    : scaledObjectRow(resource);
}

async function scalerRelations(subject: {
  kind: string;
  namespace: string | null;
  name: string;
}) {
  const resource = await commands.getCustomResource(
    scalerCrd(subject.kind),
    subject.name,
    subject.namespace
  );
  const row = rowFor(resource);
  const related: RelatedObject[] = [];
  if (row.targetName) {
    related.push({
      relation: "relManages",
      kind: row.targetKind,
      name: row.targetName,
      namespace: row.namespace,
      group: targetGroup(row.targetKind, row.targetApiVersion),
    });
  }
  for (const authentication of row.authenticationRefs) {
    if (
      related.some(
        (entry) =>
          entry.kind === authentication.kind &&
          entry.name === authentication.name &&
          entry.namespace ===
            (authentication.kind === "ClusterTriggerAuthentication"
              ? null
              : row.namespace)
      )
    )
      continue;
    related.push({
      relation: "relReadsFrom",
      kind: authentication.kind,
      name: authentication.name,
      namespace:
        authentication.kind === "ClusterTriggerAuthentication"
          ? null
          : row.namespace,
      group: GROUP,
    });
  }
  if (row.hpaName) {
    related.push({
      relation: "relWaitsFor",
      kind: "HorizontalPodAutoscaler",
      name: row.hpaName,
      namespace: row.namespace,
      group: "autoscaling",
    });
    try {
      await commands.getCustomResource(
        "horizontalpodautoscalers.autoscaling",
        row.hpaName,
        row.namespace
      );
    } catch (error) {
      if (errorCode(error) !== ERROR_CODES.NOT_FOUND)
        throw new RelatedShort(related, error);
    }
  }
  return related;
}

async function workloadRelations(subject: {
  group: string;
  kind: string;
  namespace: string | null;
  name: string;
}) {
  const reads = await Promise.all(
    [
      listScaler(SCALED_OBJECTS_CRD, subject.namespace),
      subject.kind === "Job"
        ? listScaler(SCALED_JOBS_CRD, subject.namespace)
        : Promise.resolve([]),
      subject.kind === "Job"
        ? commands
            .getJob(subject.name, subject.namespace ?? "")
            .then((job) => job.ownerReferences)
        : subject.kind === "ReplicaSet"
          ? commands
              .getReplicaset(subject.name, subject.namespace)
              .then((replicaSet) => replicaSet.ownerReferences)
          : Promise.resolve([]),
    ].map((read) =>
      read.then((value) => ({ value })).catch((error) => ({ error }))
    )
  );
  const failed = reads.find(
    (read): read is { error: unknown } =>
      "error" in read && errorCode(read.error) !== ERROR_CODES.NOT_FOUND
  );
  const objects = "error" in reads[0] ? [] : reads[0].value;
  const jobs = "error" in reads[1] ? [] : reads[1].value;
  const owners = (
    "error" in reads[2] ? [] : reads[2].value
  ) as ControllerOwner[];
  const replicaSetOwner =
    subject.kind === "ReplicaSet"
      ? owners.find(
          (owner) =>
            owner.controller === true &&
            owner.kind === "Deployment" &&
            owner.api_version.startsWith("apps/")
        )
      : null;
  const seen = new Set<string>();
  const related = [...objects, ...jobs]
    .map((resource) => rowFor(resource as Parameters<typeof rowFor>[0]))
    .filter((row) =>
      row.kind === "ScaledJob"
        ? subject.kind === "Job" &&
          row.namespace === subject.namespace &&
          owners.some(
            (owner) =>
              "controller" in owner &&
              owner.controller === true &&
              owner.kind === "ScaledJob" &&
              owner.api_version.startsWith(`${GROUP}/`) &&
              owner.name === row.name &&
              owner.uid === row.uid
          )
        : row.namespace === subject.namespace &&
          (subject.kind === "ReplicaSet"
            ? (row.targetKind === subject.kind &&
                row.targetName === subject.name &&
                targetGroup(row.targetKind, row.targetApiVersion) ===
                  subject.group) ||
              (replicaSetOwner != null &&
                row.targetKind === replicaSetOwner.kind &&
                row.targetName === replicaSetOwner.name &&
                targetGroup(row.targetKind, row.targetApiVersion) ===
                  subject.group)
            : row.targetKind === subject.kind &&
              row.targetName === subject.name &&
              targetGroup(row.targetKind, row.targetApiVersion) ===
                subject.group)
    )
    .filter((row) => {
      const key = `${row.kind}/${row.namespace}/${row.name}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .map((row): RelatedObject => ({
      relation: "relGovernedBy",
      kind: row.kind,
      name: row.name,
      namespace: row.namespace,
      group: GROUP,
    }));
  if (failed) throw new RelatedShort(related, failed.error);
  return related;
}

async function authenticationRelations(subject: {
  kind: string;
  namespace: string | null;
  name: string;
}) {
  const namespace =
    subject.kind === "ClusterTriggerAuthentication" ? null : subject.namespace;
  const reads = await Promise.all(
    [
      listScaler(SCALED_OBJECTS_CRD, namespace),
      listScaler(SCALED_JOBS_CRD, namespace),
    ].map((read) =>
      read.then((value) => ({ value })).catch((error) => ({ error }))
    )
  );
  const failed = reads.find(
    (read): read is { error: unknown } => "error" in read
  );
  const [objects, jobs] = reads.map((read) =>
    "error" in read ? [] : read.value
  );
  const related = [...objects, ...jobs]
    .map(rowFor)
    .filter((row) =>
      row.authenticationRefs.some(
        (authentication) =>
          authentication.kind === subject.kind &&
          authentication.name === subject.name &&
          (subject.kind === "ClusterTriggerAuthentication" ||
            row.namespace === subject.namespace)
      )
    )
    .map((row): RelatedObject => ({
      relation: "relUsedBy",
      kind: row.kind,
      name: row.name,
      namespace: row.namespace,
      group: GROUP,
    }));
  if (failed) throw new RelatedShort(related, failed.error);
  return related;
}

export async function relatedTo(subject: {
  group: string;
  kind: string;
  namespace: string | null;
  name: string;
}): Promise<RelatedObject[] | null> {
  if (
    subject.group === GROUP &&
    (subject.kind === "ScaledObject" || subject.kind === "ScaledJob")
  )
    return scalerRelations(subject);
  if (
    isWorkload(subject.kind) &&
    ((subject.group === "apps" &&
      ["Deployment", "StatefulSet", "DaemonSet", "ReplicaSet"].includes(
        subject.kind
      )) ||
      (subject.group === "batch" && ["Job", "CronJob"].includes(subject.kind)))
  )
    return workloadRelations(subject);
  if (
    subject.group === GROUP &&
    (subject.kind === "TriggerAuthentication" ||
      subject.kind === "ClusterTriggerAuthentication")
  ) {
    return authenticationRelations(subject);
  }
  return null;
}
