import type {
  ContainerRestarts,
  EventInfo,
  ProbeFailure,
  ProbeKind,
} from "@/generated/types";
import type { T } from "@/i18n/useT";

/** How long a probe failure the kubelet reported still counts; `src/contracts/probe-failure-conformance.json` holds both halves to it. */
export const PROBE_WINDOW_MINUTES = 60;

const FAILED = /^(liveness|readiness|startup) probe failed/i;

const seen = (event: EventInfo): number | null => {
  const at = event.lastTimestamp ?? event.firstTimestamp;
  return at === null ? null : Date.parse(at);
};

/** A named container, an unknown owner, or an event about a container outside this set. */
export function probeContainer(
  event: EventInfo,
  names: readonly string[]
): string | null | undefined {
  const path = event.involvedObject.fieldPath;
  if (!path) return names.length === 1 ? names[0] : null;
  const named = /^spec\.(?:containers|initContainers)\{([^}]+)\}$/.exec(
    path
  )?.[1];
  if (!named) return null;
  return names.includes(named) ? named : undefined;
}

/**
 * What the events about one pod say of its probes, given the restarts of
 * the containers a probe runs in: the same answer as `probe_failure` in
 * Rust, which raises the Overview's row and the list's mark. Nothing where
 * none restarted, where no probe failed inside the window, and where the
 * events were not read.
 */
export function probeFailure(
  containers: readonly ContainerRestarts[],
  events: readonly EventInfo[] | undefined,
  now: number
): ProbeFailure | null {
  if (!events || !containers.some((c) => c.n > 0)) return null;
  const names = containers.map((c) => c.container);
  const cutoff = now - PROBE_WINDOW_MINUTES * 60_000;
  let newest: {
    event: EventInfo;
    probe: ProbeKind;
    owner: ContainerRestarts | null;
  } | null = null;
  for (const event of events) {
    if (event.type !== "Warning" || event.reason !== "Unhealthy") continue;
    const at = seen(event);
    if (at !== null && at < cutoff) continue;
    const probe = event.message?.match(FAILED)?.[1]?.toLowerCase() as
      | ProbeKind
      | undefined;
    if (!probe) continue;
    const name = probeContainer(event, names);
    if (name === undefined) continue;
    const owner = containers.find((c) => c.container === name) ?? null;
    if (owner && owner.n <= 0) continue;
    if (
      newest === null ||
      (at ?? -Infinity) > (seen(newest.event) ?? -Infinity)
    )
      newest = { event, probe, owner };
  }
  if (newest === null) return null;
  return {
    container: newest.owner?.container ?? null,
    probe: newest.probe,
    restarts: newest.owner?.n ?? containers.reduce((n, c) => n + c.n, 0),
    said: newest.event.message ?? "",
    since: newest.event.firstTimestamp ?? newest.event.lastTimestamp,
  };
}

/** The finding as one line, the words the page's headline and the Overview's row share. */
export const probeFailureHeadline = (failure: ProbeFailure, t: T): string =>
  failure.container === null
    ? t("empty", "probeFailingUnnamed", { probe: failure.probe })
    : t("empty", "probeFailing", {
        container: failure.container,
        probe: failure.probe,
      });
