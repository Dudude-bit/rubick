import type { CustomResourceInfo } from "@/generated/types";
import { commands } from "@/lib/commands";
import { ERROR_CODES, errorCode, errorToShow } from "@/lib/error-utils";
import type { WorkloadScaleStory, WorkloadScaleSubject } from "../registry";
import {
  hpaSummaryOf,
  scaledJobRow,
  scaledObjectRow,
  type KedaScalerRow,
} from "./model";

export const GROUP = "keda.sh";
export const SCALED_OBJECTS_CRD = `scaledobjects.${GROUP}`;
export const SCALED_JOBS_CRD = `scaledjobs.${GROUP}`;
export const TRIGGER_AUTHENTICATIONS_CRD = `triggerauthentications.${GROUP}`;
export const CLUSTER_TRIGGER_AUTHENTICATIONS_CRD = `clustertriggerauthentications.${GROUP}`;
export const PICTURE_KEY = ["keda", "picture"] as const;
const HPA_CRD = "horizontalpodautoscalers.autoscaling";

export interface UnreadKind {
  kind: string;
  crd: string;
  reason: string;
}

export interface KedaPicture {
  scaledObjects: CustomResourceInfo[];
  scaledJobs: CustomResourceInfo[];
  triggerAuthentications: CustomResourceInfo[];
  clusterTriggerAuthentications: CustomResourceInfo[];
  unread: UnreadKind[];
}

interface KindRead {
  items: CustomResourceInfo[];
  unread: UnreadKind | null;
}

async function readKind(
  kind: string,
  crd: string,
  namespace: string | null = null
): Promise<KindRead> {
  try {
    return {
      items: await commands.listCustomResources(crd, namespace, null, null),
      unread: null,
    };
  } catch (error) {
    if (errorCode(error) === ERROR_CODES.NOT_FOUND)
      return { items: [], unread: null };
    return { items: [], unread: { kind, crd, reason: errorToShow(error) } };
  }
}

async function readScopedKind(
  kind: string,
  crd: string,
  namespaceScope: readonly string[]
): Promise<KindRead> {
  const namespaces: Array<string | null> =
    namespaceScope.length === 0 ? [null] : [...namespaceScope];
  const reads = await Promise.all(
    namespaces.map((namespace) => readKind(kind, crd, namespace))
  );
  return {
    items: reads.flatMap((read) => read.items),
    unread: reads.find((read) => read.unread)?.unread ?? null,
  };
}

export async function fetchPicture(
  namespaceScope: readonly string[] = []
): Promise<KedaPicture> {
  const [objects, jobs, auth, clusterAuth] = await Promise.all([
    readScopedKind("ScaledObject", SCALED_OBJECTS_CRD, namespaceScope),
    readScopedKind("ScaledJob", SCALED_JOBS_CRD, namespaceScope),
    readScopedKind(
      "TriggerAuthentication",
      TRIGGER_AUTHENTICATIONS_CRD,
      namespaceScope
    ),
    readKind(
      "ClusterTriggerAuthentication",
      CLUSTER_TRIGGER_AUTHENTICATIONS_CRD
    ),
  ]);
  return {
    scaledObjects: objects.items,
    scaledJobs: jobs.items,
    triggerAuthentications: auth.items,
    clusterTriggerAuthentications: clusterAuth.items,
    unread: [
      objects.unread,
      jobs.unread,
      auth.unread,
      clusterAuth.unread,
    ].filter((entry): entry is UnreadKind => entry !== null),
  };
}

function matchesTarget(row: KedaScalerRow, subject: WorkloadScaleSubject) {
  const targetGroup = row.targetApiVersion?.includes("/")
    ? row.targetApiVersion.split("/", 1)[0]
    : row.targetKind === "Job" || row.targetKind === "CronJob"
      ? "batch"
      : "apps";
  const subjectGroup =
    subject.group ??
    (subject.kind === "Job" || subject.kind === "CronJob" ? "batch" : "apps");
  if (row.kind === "ScaledJob" && subject.kind === "Job") {
    return (
      row.namespace === subject.namespace &&
      subject.ownerReferences?.some(
        (owner) =>
          owner.controller === true &&
          owner.kind === "ScaledJob" &&
          owner.api_version.startsWith(`${GROUP}/`) &&
          owner.name === row.name &&
          owner.uid === row.uid
      ) === true
    );
  }
  if (
    subject.kind === "ReplicaSet" &&
    row.targetKind === "Deployment" &&
    row.namespace === subject.namespace
  ) {
    return (
      subject.ownerReferences?.some(
        (owner) =>
          owner.controller === true &&
          owner.kind === "Deployment" &&
          owner.name === row.targetName &&
          (row.targetApiVersion?.includes("/")
            ? row.targetApiVersion.split("/", 1)[0]
            : "apps") === owner.api_version.split("/", 1)[0]
      ) === true
    );
  }
  return (
    row.targetName === subject.name &&
    row.targetKind === subject.kind &&
    targetGroup === subjectGroup &&
    row.namespace === subject.namespace
  );
}

function abortIfNeeded(signal?: AbortSignal) {
  if (!signal?.aborted) return;
  const error = new Error("KEDA scaler read was cancelled");
  error.name = "AbortError";
  throw error;
}

async function hpaFor(row: KedaScalerRow, signal?: AbortSignal) {
  abortIfNeeded(signal);
  if (!row.hpaName) return { hpa: null, unread: false };
  try {
    const hpa = await commands.getCustomResource(
      HPA_CRD,
      row.hpaName,
      row.namespace
    );
    abortIfNeeded(signal);
    return { hpa: hpaSummaryOf(hpa), unread: false };
  } catch (error) {
    abortIfNeeded(signal);
    if (errorCode(error) === ERROR_CODES.NOT_FOUND)
      return { hpa: null, unread: false };
    return { hpa: null, unread: true };
  }
}

async function listScaler(
  crd: string,
  namespace: string,
  signal?: AbortSignal
) {
  abortIfNeeded(signal);
  try {
    const items = await commands.listCustomResources(
      crd,
      namespace,
      null,
      null
    );
    abortIfNeeded(signal);
    return items;
  } catch (error) {
    abortIfNeeded(signal);
    // Older KEDA installs may not serve ScaledJob. That is a real absence,
    // while a refusal or transport failure must remain an unread answer.
    if (errorCode(error) === ERROR_CODES.NOT_FOUND) return [];
    throw error;
  }
}

function storyOf(
  row: KedaScalerRow,
  hpaRead: { hpa: WorkloadScaleStory["hpa"]; unread: boolean }
): WorkloadScaleStory {
  return {
    sourceKind: row.kind,
    sourceName: row.name,
    sourceNamespace: row.namespace,
    sourceCrd: row.kind === "ScaledJob" ? SCALED_JOBS_CRD : SCALED_OBJECTS_CRD,
    hpaApplicable: row.kind === "ScaledObject",
    targetKind: row.targetKind,
    targetName: row.targetName ?? "",
    targetApiVersion: row.targetApiVersion,
    paused: row.paused,
    pausedDirection: row.pausedDirection,
    conditions: row.conditions,
    triggers: row.triggers,
    authenticationRefs: row.authenticationRefs,
    lastActiveTime: row.lastActiveTime,
    hpaName: row.hpaName,
    hpaUnread: hpaRead.unread,
    hpa: hpaRead.hpa,
  };
}

/** Return every scaler for a workload. A failed list or HPA read remains an error. */
export async function scalersFor(
  subject: WorkloadScaleSubject,
  options: { signal?: AbortSignal } = {}
): Promise<WorkloadScaleStory[]> {
  abortIfNeeded(options.signal);
  const rows = await listScaler(
    subject.kind === "Job" ? SCALED_JOBS_CRD : SCALED_OBJECTS_CRD,
    subject.namespace,
    options.signal
  ).then((items) =>
    items.map(subject.kind === "Job" ? scaledJobRow : scaledObjectRow)
  );
  abortIfNeeded(options.signal);
  return Promise.all(
    rows
      .filter((row) => matchesTarget(row, subject))
      .map(async (row) => storyOf(row, await hpaFor(row, options.signal)))
  );
}
