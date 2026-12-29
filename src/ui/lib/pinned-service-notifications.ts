import { entryOf, entriesOf, withEntry, type Named } from "@/lib/named";

export type PinnedServiceHealth = "healthy" | "broken";

/**
 * Apply the latest known health for each pinned service.
 *
 * `null` means the cluster did not answer this read. It leaves the last
 * answered health in place so a refusal cannot turn into a false transition.
 */
export function observePinnedServiceStates(
  previous: Named<PinnedServiceHealth>,
  current: Named<PinnedServiceHealth | null>
): {
  states: Named<PinnedServiceHealth>;
  notify: string[];
} {
  let states = previous;
  const notify: string[] = [];
  for (const [key, health] of entriesOf(current)) {
    if (health === null) continue;
    if (entryOf(states, key) === "healthy" && health === "broken")
      notify.push(key);
    states = withEntry(states, key, health);
  }
  return { states, notify };
}
