import { logError } from "@/lib/logger";

/**
 * What the window keeps under a context name and nothing else: the last
 * counts, the owners a read named, a baseline, a manifest being edited.
 *
 * A kubeconfig change can put another cluster behind a name, and every
 * holder named here lets go when one does. A holder not named here goes on
 * answering for the cluster that had the name before.
 */
type Rebind = { names: readonly string[]; checking: boolean; missed?: boolean };
export type Released = (context: string | null) => boolean;
interface Holder {
  forget: (released: Released) => void;
  checking?: (names: readonly string[]) => void;
  unheld?: boolean;
}
const holders = new Set<Holder>();

/** One holder let go: a throw from it, a store whose write failed, is logged and the rest are still told. */
function tell<T extends unknown[]>(forget: (...args: T) => void, ...args: T) {
  try {
    forget(...args);
  } catch (error) {
    logError("A holder kept by a context name could not let go", {
      context: "kept-by-name",
      data: { error },
    });
  }
}

/** Names a holder, and returns how to take it off again. */
export function keptByName(
  forget: Holder["forget"],
  options?: Omit<Holder, "forget">
): () => void {
  const holder = { forget, ...options };
  holders.add(holder);
  return () => void holders.delete(holder);
}

/** Without a scope every session was released. A notice alone can precede verification. */
export function namesRebound(change?: Rebind): void {
  const names = new Set(change?.names);
  const released: Released = (name) =>
    !change || (name !== null && names.has(name));
  // When a change was lost, there is no client left to verify a closed tab's name.
  const unheld: Released = (name) => name !== null && !names.has(name);
  for (const holder of [...holders]) {
    if (change?.checking) {
      if (holder.checking) tell(holder.checking, change.names);
      if (change.missed && holder.unheld) tell(holder.forget, unheld);
    } else tell(holder.forget, released);
  }
}

const persisted = new Set<(context: string) => void>();
const turned = new Set<string>();

/**
 * Names a holder of what is persisted under a context name: pins, things
 * being watched for, the namespaces last used. It outlives the window, so it
 * is not let go on a kubeconfig change, where most names still mean the
 * cluster they did. It is told the one name that turned out not to, and,
 * named after that, every name that turned this session: a store first
 * loaded with a lazy screen still holds what it kept for the old cluster.
 */
export function persistedByName(forget: (context: string) => void): () => void {
  persisted.add(forget);
  for (const context of turned) tell(forget, context);
  return () => void persisted.delete(forget);
}

/** `context` is another cluster than the one last seen under the name. */
export function nameIsAnotherCluster(context: string): void {
  turned.add(context);
  for (const forget of [...persisted]) tell(forget, context);
}
