import { replaceEqualDeep } from "@tanstack/react-router";

const written = new WeakSet<object>();

/** A list a watch wrote, whose untouched rows are already the objects they were. */
export function watched<T extends object>(value: T): T {
  written.add(value);
  return value;
}

/**
 * Structural sharing, except for a watch's write. A row inserted or deleted
 * shifts every row after it, and the deep comparison matched each against
 * its old neighbour and handed back a copy: half of a 10 000-row list new
 * objects for one new pod.
 */
export function shareStructure(previous: unknown, next: unknown): unknown {
  if (typeof next === "object" && next !== null && written.has(next))
    return next;
  // The router can build copies without a prototype, keeping __proto__ as data.
  return replaceEqualDeep(previous, next, true);
}

// Keep no chain of prior lists alive while the pointer holds an old answer.
const edits = new WeakMap<
  unknown[],
  { previous?: WeakRef<unknown[]>; at: number[] }
>();

/** Without an exact predecessor these positions are hints, never evidence that the other rows agree. */
export function replacedRows<T>(
  previous: T[] | undefined,
  next: T[],
  at: number[]
): T[] {
  if (at.length === 0) return previous ?? next;
  if (previous || at.length < next.length)
    edits.set(next, { previous: previous && new WeakRef(previous), at });
  return next;
}

export function replacementsOf<T>(rows: T[]) {
  const edit = edits.get(rows);
  const previous = edit?.previous?.deref() as T[] | undefined;
  return previous && edit ? { previous, at: edit.at } : undefined;
}

export function rowsDiffer<T>(held: T[], live: T[]): boolean {
  if (held === live) return false;
  if (held.length !== live.length) return true;
  const changed = (i: number) =>
    held[i] !== live[i] && shareStructure(held[i], live[i]) !== held[i];
  const edit = edits.get(live);
  if (edit) {
    if (edit.at.some(changed)) return true;
    if (edit.previous?.deref() === held) return false;
  }
  // The last batch may have undone a change while another one still stands.
  return held.some((_, i) => changed(i));
}
