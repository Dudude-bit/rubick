import type { Reply, ReplyPart } from "@/generated/types";
import { perf, recordPartSize, sizeOf } from "@/lib/perf";
import { LIST_DEADLINE_SECONDS } from "@/lib/read-deadline";

export const DELIVERY_MS = 15000;

export function incomplete(code = "NO_ANSWER") {
  return {
    code,
    says: "incompleteReply",
    message:
      code === "CREDENTIALS_EXPIRED"
        ? "CREDENTIALS_EXPIRED:"
        : "Incomplete IPC response",
  };
}

/** A deadline for a single IPC message excludes the time the cluster takes to answer. */
export async function withinDelivery<T>(
  result: Promise<T>,
  ms = DELIVERY_MS
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      result,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(incomplete()), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function parse(parts: string[]): Promise<unknown> {
  if (typeof Worker === "undefined") return JSON.parse(parts.join(""));
  const worker = new Worker(
    new URL("@/workers/ipc.worker.ts", import.meta.url),
    { type: "module" }
  );
  try {
    return await withinDelivery(
      new Promise((resolve, reject) => {
        worker.onerror = worker.onmessageerror = () => reject(incomplete());
        worker.onmessage = ({ data }) => resolve(data);
        worker.postMessage(parts);
      })
    );
  } finally {
    worker.terminate();
  }
}

export class Parts {
  private text: string[] = [];
  private count = 0;
  private largest = 0;

  get started() {
    return this.text.length > 0;
  }
  get complete() {
    return this.started && this.text.length === this.count;
  }

  add(part: ReplyPart) {
    if (
      !part ||
      !Number.isSafeInteger(part.count) ||
      part.index !== this.text.length ||
      part.index >= part.count ||
      (this.started && this.count !== part.count) ||
      typeof part.text !== "string" ||
      !part.text
    )
      throw incomplete();
    this.count = part.count;
    this.text.push(part.text);
    if (perf.recording)
      this.largest = Math.max(this.largest, sizeOf(part).bytes ?? 0);
  }

  measure(answer: object) {
    if (this.largest) recordPartSize(answer, this.largest);
  }

  async value<T>(): Promise<T> {
    if (!this.complete) throw incomplete();
    try {
      const answer = await parse(this.text);
      if (!answer || typeof answer !== "object") throw incomplete();
      this.measure(answer);
      return answer as T;
    } catch {
      throw incomplete();
    }
  }
}

/** A part is taken once. No callback remains registered if the window closes or a reply goes missing. */
export function readInParts(
  next: (id: string) => Promise<ReplyPart>,
  finish: (id: string) => Promise<boolean>,
  started: (journal: boolean) => () => boolean
) {
  return function inParts<A extends unknown[], T extends object>(
    call: () => (...args: A) => Promise<Reply<T>>,
    journal = false
  ) {
    return async (...args: A): Promise<T> => {
      const current = started(journal);
      // Service discovery, the lists, legacy fallback and unready causes each have a read deadline.
      const first = journal
        ? LIST_DEADLINE_SECONDS * 1000
        : 6 * LIST_DEADLINE_SECONDS * 1000 + DELIVERY_MS;
      let answer: Reply<T>;
      try {
        answer = await withinDelivery(call()(...args), first);
      } catch (error) {
        if (!current()) throw incomplete();
        throw error;
      }
      if (!current()) throw incomplete();
      if (!answer || typeof answer !== "object") throw incomplete();
      if (!("delivery" in answer)) return answer;
      const { delivery } = answer;
      if (
        !delivery ||
        typeof delivery.id !== "string" ||
        !delivery.id ||
        Object.keys(answer).length !== 1
      )
        throw incomplete();
      const { id, failure } = delivery;
      if (failure !== null && (typeof failure !== "string" || !failure))
        throw incomplete();
      const parts = new Parts();
      let value: T | { code: string; message: string } | undefined;
      try {
        while (!parts.complete) {
          const part = await withinDelivery(next(id));
          if (!current()) throw incomplete();
          parts.add(part);
        }
        value = await parts.value<T>();
        if (!current()) throw incomplete();
        if (
          failure !== null &&
          (!("code" in value) ||
            value.code !== failure ||
            !("message" in value) ||
            typeof value.message !== "string")
        )
          throw incomplete();
      } catch {
        value = undefined;
      }
      // The window may still be waiting for the renewal event when the server retires a reply.
      const active =
        (await withinDelivery(finish(id)).catch(() => false)) === true &&
        current();
      if (!active || !value) {
        const error = incomplete(active ? (failure ?? undefined) : undefined);
        parts.measure(error);
        throw error;
      }
      if (failure !== null) throw value;
      return value;
    };
  };
}
