import type { Released } from "@/lib/kept-by-name";

// ClusterStore calls commands itself. It supplies the context without an import cycle.
let current: () => string | null = () => null;
const generations = new Map<string | null, number>();
let next = 0;

export function followCommandContext(read: typeof current) {
  current = read;
}

export function forgetCommandOrigins(released: Released = () => true) {
  for (const context of generations.keys()) {
    if (released(context)) generations.delete(context);
  }
}

export type OwnerCheck = "current" | "previous" | "unknown";

export interface Origin {
  context: string | null;
  generation: number;
  confirmation?: (signal: AbortSignal) => Promise<OwnerCheck>;
}

export function commandOrigin(): Origin {
  const context = current();
  let generation = generations.get(context);
  if (generation === undefined) {
    generation = ++next;
    generations.set(context, generation);
  }
  return { context, generation };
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
  return sent.generation === generations.get(sent.context) ? sent : null;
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
