import type { Released } from "@/lib/kept-by-name";

// ClusterStore calls commands itself. It supplies the context without an import cycle.
let current: () => string | null = () => null;
type Generation = { id: number; controller: AbortController };
const generations = new Map<string | null, Generation>();
let next = 0;

export function followCommandContext(read: typeof current) {
  current = read;
}

export function forgetCommandOrigins(released: Released = () => true) {
  for (const [context, generation] of [...generations]) {
    if (!released(context) || generations.get(context) !== generation) continue;
    generations.delete(context);
    generation.controller.abort();
  }
}

export type OwnerCheck = "current" | "previous" | "unknown";

export interface Origin {
  context: string | null;
  generation: number;
  retired: AbortSignal;
  confirmation?: (
    signal: AbortSignal,
    onConfirmed?: (owner: OwnerCheck) => void
  ) => Promise<OwnerCheck>;
}

export function commandOrigin(): Origin {
  const context = current();
  let generation = generations.get(context);
  if (generation === undefined) {
    generation = { id: ++next, controller: new AbortController() };
    generations.set(context, generation);
  }
  return {
    context,
    generation: generation.id,
    retired: generation.controller.signal,
  };
}

const origins = new WeakMap<Error, Origin>();
let bound: Origin | undefined;

/** A background operation can ask its own cluster after the window has left it.
 * The wrapper captures the origin synchronously, before it waits for IPC. */
export function onOrigin<T>(origin: Origin, send: () => T): T {
  const previous = bound;
  bound = origin;
  try {
    return send();
  } finally {
    bound = previous;
  }
}

export function sendingFrom() {
  return bound ?? commandOrigin();
}

export function isCurrentOrigin(sent: Origin) {
  return sent.context === current() && knownOrigin(sent) !== null;
}

export function fromCommand(error: Error, origin: Origin): Error {
  origins.set(error, origin);
  return error;
}

/** A different kubeconfig may put another cluster behind the very same name. */
export function knownOrigin(sent: Origin): Origin | null {
  const generation = generations.get(sent.context);
  return generation && sent.generation === generation.id ? sent : null;
}

/** Replacing the client settles ownership even if the outstanding file or IPC read never returns. */
export async function checkOrigin(
  sent: Origin,
  signal: AbortSignal | undefined,
  read: (lifetime: AbortSignal) => Promise<OwnerCheck>
): Promise<OwnerCheck> {
  if (signal?.aborted) return "unknown";
  if (!knownOrigin(sent)) return "previous";
  const lifetime = new AbortController();
  const abortCheck = () => lifetime.abort();
  sent.retired.addEventListener("abort", abortCheck, { once: true });
  signal?.addEventListener("abort", abortCheck, { once: true });
  try {
    const answer = await read(lifetime.signal);
    if (signal?.aborted) return "unknown";
    return knownOrigin(sent) ? answer : "previous";
  } finally {
    sent.retired.removeEventListener("abort", abortCheck);
    signal?.removeEventListener("abort", abortCheck);
  }
}

export function failureSource(error: unknown): Origin {
  let cause = error;
  for (let depth = 0; depth < 5 && cause instanceof Error; depth++) {
    const sent = origins.get(cause);
    if (sent) return sent;
    cause = cause.cause;
  }
  return commandOrigin();
}

export function failureOrigin(error: unknown): Origin | null {
  return knownOrigin(failureSource(error));
}
