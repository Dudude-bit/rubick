// ClusterStore calls commands itself. It supplies the context without an import cycle.
let current: () => string | null = () => null;
let generation = 0;

export function followCommandContext(read: typeof current) {
  current = read;
}

export function forgetCommandOrigins() {
  generation++;
}

export function commandOrigin() {
  return { context: current(), generation };
}

export type Origin = ReturnType<typeof commandOrigin>;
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
  return sent.generation === generation && sent.context === current();
}

export function fromCommand(error: Error, origin: Origin): Error {
  origins.set(error, origin);
  return error;
}

/** A different kubeconfig may put another cluster behind the very same name. */
export function knownOrigin(sent: Origin): Origin | null {
  return sent.generation === generation ? sent : null;
}

export function failureOrigin(error: unknown): Origin | null {
  let cause = error;
  for (let depth = 0; depth < 5 && cause instanceof Error; depth++) {
    const sent = origins.get(cause);
    if (sent) return knownOrigin(sent);
    cause = cause.cause;
  }
  return commandOrigin();
}
