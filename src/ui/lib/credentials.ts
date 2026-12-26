/**
 * Whether the cluster still accepts the credentials this session was built
 * with — and the one place that decides it.
 *
 * A `401` is not an answer about the request that got it. Every request the
 * window makes afterwards gets the same one, because the token the client was
 * built with is simply not accepted any more: `prepare_kubeconfig_for_context`
 * runs the credential plugin once at connect and then strips the `exec` block
 * that could renew it. `auth::renew` runs the plugin again before the deadline
 * and replaces the client, which is why this is rarer than it was — but only
 * where the plugin named a deadline and could answer without a person, so the
 * screen it guards is still reachable. Nothing else notices — `isConnected` is set once
 * at connect, a count the cluster refused draws as nothing, and a list that
 * failed renders its *empty* state — so an expired token tells the reader, on
 * every screen at once, that their cluster has no pods in it. The failure this
 * module exists to end is the confident wrong answer, not a missing error
 * screen.
 *
 * A module and not a store because it is set from `lib/commands.ts`, the one
 * choke point every Tauri call already passes through: no per-surface wiring,
 * nothing to forget on the next command added. `clusterStore` imports
 * `commands`, so `commands` cannot import `clusterStore`; this imports only
 * `refusals`, which imports neither, and both sides may have it.
 */

import {
  commandOrigin,
  forgetCommandOrigins,
  type Origin,
  type OwnerCheck,
} from "@/lib/command-origin";
import { currentConnection, forgetRefusals } from "@/lib/refusals";

/**
 * The marker `Error::CredentialsExpired` puts at the front of its message.
 *
 * An error crosses as `{ code, message }`, and this prefix at the front of
 * the message is a wire format of its own: it is matched rather than the
 * prose after it, and a message is all some callers have. Sniffing the API server's own
 * English is how `isRetryableError` came to read every Ingress error as a
 * network blip. Defined in `src/tauri/src/error.rs`.
 */
const MARKER = "CREDENTIALS_EXPIRED:";

export function isCredentialsExpired(message: string): boolean {
  return message.includes(MARKER);
}

/** What went wrong, with this app's framing taken off. */
export function expiryReason(message: string): string {
  const at = message.indexOf(MARKER);
  if (at === -1) return message;
  return message.slice(at + MARKER.length).trim();
}

export interface ExpiredCredentials {
  /** The API server's own sentence. */
  reason: string;
  /** When this was noticed, so a surface can say how long ago. */
  at: number;
}

let expired: ExpiredCredentials | null = null;
let reportedBy: Origin | undefined;
const listeners = new Set<(state: ExpiredCredentials | null) => void>();

function publish() {
  for (const listener of listeners) listener(expired);
}

/**
 * Record that this context's session is over.
 *
 * First one wins until it is cleared: the window makes many requests at once
 * and they all fail together, so the reader is owed the first sentence rather
 * than whichever request happened to land last. Only an answer on the
 * `connection` the window still has counts: a 401 from the cluster it left,
 * or from the session a reconnect replaced, is not about this one.
 */
export function credentialsExpired(
  reason: string,
  connection: number,
  origin?: Origin
): void {
  if (expired || connection !== currentConnection()) return;
  reportedBy = origin;
  expired = { reason, at: Date.now() };
  publish();
}

/** Cleared by a reconnect that worked, and by leaving the cluster. */
export function credentialsRestored(): void {
  if (!expired) return;
  expired = null;
  reportedBy = undefined;
  publish();
}

export function confirmExpiry(origin: Origin): void {
  if (!origin.confirmation || reportedBy !== origin) return;
  const controller = new AbortController();
  const stop = subscribeToCredentials(() => {
    if (reportedBy === origin) return;
    stop();
    controller.abort();
  });
  const settle = (owner: OwnerCheck) => {
    if (owner === "unknown" || controller.signal.aborted) return;
    stop();
    if (owner === "previous" && reportedBy === origin) credentialsRestored();
  };
  void origin.confirmation(controller.signal, settle).then(settle);
}

export function readExpiredCredentials(): ExpiredCredentials | null {
  return expired;
}

export function subscribeToCredentials(
  listener: (state: ExpiredCredentials | null) => void
): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * How many times a context's credentials have been replaced under the window.
 *
 * A renewal swaps the client every long-running read was built on, and a
 * `kube::Client` carries the token it was made with. Anything holding one
 * reads this and starts again.
 */
let renewals = 0;
const renewalListeners = new Set<() => void>();

/**
 * Called from the backend's `credentials-renewed` event. A refusal was an
 * answer to the old credentials, so it is let go before anything asks again.
 */
export function credentialsRenewed(): void {
  const { context } = commandOrigin();
  forgetCommandOrigins((name) => name === context);
  forgetRefusals();
  renewals += 1;
  for (const listener of renewalListeners) listener();
}

export function readRenewals(): number {
  return renewals;
}

export function subscribeToRenewals(listener: () => void): () => void {
  renewalListeners.add(listener);
  return () => renewalListeners.delete(listener);
}
