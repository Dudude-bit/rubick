import { commands } from "@/lib/commands";
import { ERROR_CODES, errorCode } from "@/lib/error-utils";
import { RelatedShort, type RelatedObject } from "../registry";
import { GROUP, SCALED_JOBS_CRD, SCALED_OBJECTS_CRD } from "./data";
import { scaledJobRow, scaledObjectRow } from "./model";

const scalerCrd = (kind: string) =>
  kind === "ScaledJob" ? SCALED_JOBS_CRD : SCALED_OBJECTS_CRD;

function targetGroup(kind: string) {
  return kind === "CronJob" || kind === "Job" ? "batch" : "apps";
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
      group: targetGroup(row.targetKind),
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
  kind: string;
  namespace: string | null;
  name: string;
}) {
  const [objects, jobs] = await Promise.all([
    commands.listCustomResources(
      SCALED_OBJECTS_CRD,
      subject.namespace,
      null,
      null
    ),
    commands.listCustomResources(
      SCALED_JOBS_CRD,
      subject.namespace,
      null,
      null
    ),
  ]);
  const seen = new Set<string>();
  return [...objects, ...jobs]
    .map(rowFor)
    .filter(
      (row) =>
        row.targetKind === subject.kind &&
        row.targetName === subject.name &&
        row.namespace === subject.namespace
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
  if (isWorkload(subject.kind)) return workloadRelations(subject);
  if (
    subject.group === GROUP &&
    (subject.kind === "TriggerAuthentication" ||
      subject.kind === "ClusterTriggerAuthentication")
  ) {
    // Authentication references are deliberately withheld by Rust, so the
    // safe answer is an owned kind with no disclosed edges.
    return [];
  }
  return null;
}
