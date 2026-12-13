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

type Origin = ReturnType<typeof commandOrigin>;
const origins = new WeakMap<Error, Origin>();

export function fromCommand(error: Error, origin: Origin): Error {
  origins.set(error, origin);
  return error;
}

/** A different kubeconfig may put another cluster behind the very same name. */
export function failureOrigin(error: unknown): Origin | null {
  let cause = error;
  for (let depth = 0; depth < 5 && cause instanceof Error; depth++) {
    const sent = origins.get(cause);
    if (sent) return sent.generation === generation ? sent : null;
    cause = cause.cause;
  }
  return commandOrigin();
}
