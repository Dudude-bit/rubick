import type { PodMetrics, NodeMetrics, NodeInfo } from "@/generated/types";
import type { PodRow } from "@/lib/pod-rows";
import { replacedRows, replacementsOf } from "@/lib/watched-rows";
import { hasTerminated } from "@/lib/pod-status";

export interface PodWithMetrics extends PodRow {
  cpuMillicores: number | null;
  memoryBytes: number | null;
  /** It has finished or runs no container now: nothing to measure, which is neither a zero nor a reading that failed. */
  idle?: boolean;
}

export interface NodeWithMetrics extends NodeInfo {
  cpuMillicores: number | null;
  memoryBytes: number | null;
}

export interface ResourceMetrics {
  cpuMillicores: number | null;
  memoryBytes: number | null;
  /** No pod of it runs, by a pod read that answered: nothing to measure, which is neither a zero nor a reading that failed. */
  idle?: boolean;
}

const stopped = ({ state }: PodRow["containers"][number]) =>
  state.type === "waiting" || state.type === "terminated";

const runsNothing = (pod: PodRow) =>
  pod.containers.length > 0 &&
  pod.containers.every(stopped) &&
  pod.initContainers.every(stopped);

function joinMetrics<Row extends object, Sample extends ResourceMetrics>(
  keyOf: (row: Row | Sample) => string,
  idle?: (row: Row, measured: boolean) => boolean
) {
  type Joined = Row & ResourceMetrics;
  const indexes = new WeakMap<Sample[], Map<string, Sample>>();
  const joined = new WeakMap<Row, Joined>();
  const lists = new WeakMap<Row[], { samples: Sample[]; rows: Joined[] }>();
  return (resources: Row[], samples: Sample[]): Joined[] => {
    const cached = lists.get(resources);
    if (cached?.samples === samples) return cached.rows;
    let index = indexes.get(samples);
    if (!index) {
      index = new Map();
      for (const sample of samples) index.set(keyOf(sample), sample);
      indexes.set(samples, index);
    }
    const merge = (resource: Row) => {
      const sample = index.get(keyOf(resource));
      const cpuMillicores = sample?.cpuMillicores ?? null;
      const memoryBytes = sample?.memoryBytes ?? null;
      const old = joined.get(resource);
      if (
        old &&
        old.cpuMillicores === cpuMillicores &&
        old.memoryBytes === memoryBytes
      )
        return old;
      const row = {
        ...resource,
        cpuMillicores,
        memoryBytes,
        ...(idle?.(
          resource,
          cpuMillicores !== null || memoryBytes !== null
        ) && { idle: true }),
      };
      joined.set(resource, row);
      return row;
    };
    const edit = replacementsOf(resources);
    const prior = edit && lists.get(edit.previous);
    let rows: Joined[];
    if (edit && prior?.samples === samples) {
      rows = prior.rows.slice();
      for (const at of edit.at) rows[at] = merge(resources[at]);
      replacedRows(prior.rows, rows, edit.at);
    } else if (cached) {
      const changed: number[] = [];
      const next = resources.map((resource, at) => {
        const row = merge(resource);
        if (row !== cached.rows[at]) changed.push(at);
        return row;
      });
      rows = replacedRows(cached.rows, next, changed);
    } else {
      rows = resources.map(merge);
    }
    lists.set(resources, { samples, rows });
    return rows;
  };
}

export const mergePodsWithMetrics = joinMetrics<
  PodRow & { kubeletWarned?: boolean },
  PodMetrics
>(
  (pod) => pod.namespace + "/" + pod.name,
  (pod, measured) => hasTerminated(pod) || (!measured && runsNothing(pod))
);
export const mergeNodesWithMetrics = joinMetrics<NodeInfo, NodeMetrics>(
  (node) => node.name
);

const emptyTotal = () => ({
  cpu: 0,
  memory: 0,
  cpuRead: 0,
  memoryRead: 0,
  running: 0,
  count: 0,
});
type Total = ReturnType<typeof emptyTotal>;

// Counts distinguish the last sample disappearing from a measured zero.
function account(
  total: Total,
  sample: Partial<ResourceMetrics>,
  delta: 1 | -1
) {
  total.count += delta;
  if (!sample.idle) total.running += delta;
  if (sample.cpuMillicores != null) {
    total.cpu += delta * sample.cpuMillicores;
    total.cpuRead += delta;
  }
  if (sample.memoryBytes != null) {
    total.memory += delta * sample.memoryBytes;
    total.memoryRead += delta;
  }
}

export function aggregatePodMetrics(
  metrics: Array<{ cpuMillicores?: number | null; memoryBytes?: number | null }>
): ResourceMetrics {
  const total = emptyTotal();
  for (const sample of metrics) account(total, sample, 1);
  return {
    cpuMillicores: total.cpuRead ? total.cpu : null,
    memoryBytes: total.memoryRead ? total.memory : null,
  };
}

/**
 * Which workload of a list's kind a pod is summed under, by name, or null
 * where it is none of theirs.
 */
export type PodOwner = (pod: Pick<PodRow, "workload">) => string | null;

// The separator is a character no Kubernetes name can contain.
const key = (namespace: string, name: string) => `${namespace}\u0000${name}`;

const byPods = new WeakMap<
  PodWithMetrics[],
  { ownerOf: PodOwner; totals: Map<string, Total> }
>();
const aggregates = new WeakMap<object, ResourceMetrics>();
const projected = new WeakMap<
  object[],
  {
    ownerOf: PodOwner;
    unread: Pick<ReadonlySet<string>, "has">;
    pods: WeakRef<PodWithMetrics[]>;
    rows: ResourceMetrics[];
    index: Map<string, number>;
  }
>();

function summedByOwner(pods: PodWithMetrics[], ownerOf: PodOwner) {
  const cached = byPods.get(pods);
  if (cached?.ownerOf === ownerOf) return cached.totals;
  const edit = replacementsOf(pods);
  const prior = edit && byPods.get(edit.previous);
  const reused = prior?.ownerOf === ownerOf ? prior.totals : undefined;
  const totals = reused ?? new Map<string, Total>();
  const apply = (pod: PodWithMetrics, delta: 1 | -1) => {
    if (hasTerminated(pod)) return;
    const owner = ownerOf(pod);
    if (owner === null) return;
    const at = key(pod.namespace, owner);
    const total = totals.get(at) ?? emptyTotal();
    account(total, pod, delta);
    if (total.count) totals.set(at, total);
    else totals.delete(at);
  };
  if (edit && reused) {
    // Only projected numbers escape this cache. Give the index to its successor,
    // and rebuild if a second reader later asks for the earlier list.
    byPods.delete(edit.previous);
    for (const i of edit.at) {
      apply(edit.previous[i], -1);
      apply(pods[i], 1);
    }
  } else {
    for (const pod of pods) apply(pod, 1);
  }
  byPods.set(pods, { ownerOf, totals });
  return totals;
}

export function attachAggregatedPodMetrics<
  T extends { name: string; namespace: string },
>(
  resources: T[],
  pods: PodWithMetrics[],
  ownerOf: PodOwner,
  /** Null until the pod list answers. An empty set means every namespace answered. */
  unread: Pick<ReadonlySet<string>, "has"> | null
): Array<T & ResourceMetrics> {
  const totals = unread && summedByOwner(pods, ownerOf);
  const measure = (resource: T) => {
    const read = unread?.has(resource.namespace) === false;
    const own = read
      ? totals?.get(key(resource.namespace, resource.name))
      : undefined;
    const cpuMillicores = own?.cpuRead ? own.cpu : null;
    const memoryBytes = own?.memoryRead ? own.memory : null;
    const idle = read && !own?.running;
    const previous = aggregates.get(resource);
    if (
      previous &&
      previous.cpuMillicores === cpuMillicores &&
      previous.memoryBytes === memoryBytes &&
      !!previous.idle === idle
    )
      return previous as T & ResourceMetrics;
    const next = {
      ...resource,
      cpuMillicores,
      memoryBytes,
      ...(idle && { idle: true }),
    };
    aggregates.set(resource, next);
    return next;
  };
  const edit = replacementsOf(pods);
  const last = projected.get(resources);
  if (
    edit &&
    last &&
    last.ownerOf === ownerOf &&
    last.unread === unread &&
    last.pods.deref() === edit.previous
  ) {
    const touched = new Set<number>();
    for (const at of edit.at) {
      for (const pod of [edit.previous[at], pods[at]]) {
        const owner = ownerOf(pod);
        if (owner === null) continue;
        const position = last.index.get(key(pod.namespace, owner));
        if (position !== undefined) touched.add(position);
      }
    }
    const before = last.rows as Array<T & ResourceMetrics>;
    const changed: number[] = [];
    let rows = before;
    for (const at of touched) {
      const row = measure(resources[at]);
      if (row === before[at]) continue;
      if (rows === before) rows = before.slice();
      rows[at] = row;
      changed.push(at);
    }
    last.pods = new WeakRef(pods);
    last.rows = replacedRows(before, rows, changed);
    return rows;
  }
  const index = new Map<string, number>();
  const changes: number[] = [];
  const rows = resources.map((resource, at) => {
    index.set(key(resource.namespace, resource.name), at);
    const previous = aggregates.get(resource);
    const row = measure(resource);
    if (row !== previous) changes.push(at);
    return row;
  });
  if (unread)
    projected.set(resources, {
      ownerOf,
      unread,
      pods: new WeakRef(pods),
      rows,
      index,
    });
  else projected.delete(resources);
  return replacedRows(undefined, rows, changes);
}

/**
 * A pod is its controller's: the workload Rust read off its owner reference,
 * a Deployment's through its ReplicaSet, as the row's verdict and its page
 * count them. Read off the pod's name instead, by every prefix ending before
 * a `-`, StatefulSet `db` was shown `db` and `db-replica` summed.
 */
const ownedBy =
  (kind: string): PodOwner =>
  (pod) =>
    pod.workload?.kind === kind ? pod.workload.name : null;

export const matchDeploymentPods = ownedBy("Deployment");
export const matchStatefulSetPods = ownedBy("StatefulSet");
export const matchDaemonSetPods = ownedBy("DaemonSet");
export const matchJobPods = ownedBy("Job");

/**
 * A CronJob's pods name their Job and nothing above it, so the Job's name is
 * read exactly as the controller writes it: `<cronjob>-<minute>`.
 */
export const matchCronJobPods: PodOwner = (pod) =>
  pod.workload?.kind === "Job"
    ? (/^(.+)-\d+$/.exec(pod.workload.name)?.[1] ?? null)
    : null;
