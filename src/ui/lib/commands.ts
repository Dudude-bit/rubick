import * as generatedCommands from "@/generated/commands";
import { incomplete, readInParts } from "@/lib/transport/parts";
import { isRefusal, normalizeTauriError } from "@/lib/error-utils";
import {
  sendingFrom,
  isCurrentOrigin,
  fromCommand,
  type Origin,
} from "@/lib/command-origin";
import { logInfo } from "@/lib/logger";
import { measured, perf } from "@/lib/perf";
import {
  currentConnection,
  forgetIfAskedAgain,
  isRead,
  noteAnswer,
  noteRefusal,
  readOf,
  refusalOf,
} from "@/lib/refusals";
import { stallWatch } from "@/lib/stall-watch";
import {
  credentialsExpired,
  expiryReason,
  isCredentialsExpired,
  readRenewals,
} from "@/lib/credentials";

type AsyncFn = (...args: unknown[]) => Promise<unknown>;
type Wrapped<T> = {
  [K in keyof T]: T[K] extends AsyncFn
    ? (...args: Parameters<T[K]>) => ReturnType<T[K]>
    : T[K];
};

/**
 * A command slower than this names itself in the log. The threshold is the
 * point where a wait starts being felt; everything under it would be noise
 * on a log every command in the app passes through.
 */
const SLOW_COMMAND_MS = 500;

/** A read answered by a stream, whose `<thing>Subscribed` gate opens it: its own answer is only the stream's id. */
const streamed = (name: string) =>
  `${name.replace(/^[a-z]+([A-Z])/, (_, first: string) => first.toLowerCase())}Subscribed` in
  generatedCommands;

export function wrapCommand<T extends AsyncFn>(fn: T, commandName?: string): T {
  const withErrors = wrapErrors(fn, commandName);
  const name = commandName ?? fn.name;
  const reads = isRead(name);
  const answers = reads && !streamed(name);
  return (async (...args: Parameters<T>) => {
    const sent = sendingFrom();
    const read = reads && isCurrentOrigin(sent) ? readOf(name, args) : null;
    if (read !== null) forgetIfAskedAgain(read);
    const refused = read === null ? undefined : refusalOf(read);
    if (refused !== undefined) throw refused;
    const connection = currentConnection();
    const renewal = readRenewals();
    const current = () => isCurrentOrigin(sent) && readRenewals() === renewal;
    const askedAt = Date.now();
    const startedAt = performance.now();
    try {
      const value = perf.recording
        ? await measured(name, () => withErrors(sent, ...args))
        : await withErrors(sent, ...args);
      stallWatch.noteAnswer(name, value);
      if (answers && read !== null && current())
        noteAnswer(name, args, askedAt, connection);
      return value;
    } catch (error) {
      if (read !== null && current() && isRefusal(error))
        noteRefusal(read, error, connection);
      throw error;
    } finally {
      const ms = Math.round(performance.now() - startedAt);
      if (ms >= SLOW_COMMAND_MS) {
        logInfo(`${commandName ?? fn.name} took ${ms}ms`, {
          context: "slow-command",
        });
      }
    }
  }) as T;
}

function wrapErrors<T extends AsyncFn>(fn: T, commandName?: string) {
  return async (sent: Origin, ...args: Parameters<T>) => {
    const connection = currentConnection();
    const renewal = readRenewals();
    try {
      return await fn(...args);
    } catch (error) {
      const name = commandName ?? (fn.name || "unknown");
      const message = normalizeTauriError(error);
      // Every call in the app comes through here, which is the whole reason
      // the check is here: a 401 is not about the request that got it — the
      // session is over and every other request is failing too. Noticing it
      // once, centrally, is what stops the next command added from
      // forgetting to.
      if (
        isCredentialsExpired(message) &&
        isCurrentOrigin(sent) &&
        renewal === readRenewals()
      ) {
        credentialsExpired(expiryReason(message), connection, sent);
      }
      // `cause` carries the backend's `{ code, message }`; `errorCode` reads it.
      throw fromCommand(
        new Error(`Tauri command '${name}' failed: ${message}`, {
          cause: error,
        }),
        sent
      );
    }
  };
}

/**
 * Commands that change config.toml. They ran one by one on the window thread;
 * off it, two that meet could reach the file in either order, and an older
 * namespace could be the one saved.
 */
export const CONFIG_WRITES: ReadonlySet<string> = new Set([
  "addRecentItem",
  "createPortForwardConfig",
  "deleteAzureProfile",
  "deleteContextBinding",
  "deleteGcpProfile",
  "deletePortForwardConfig",
  "forgetLokiConnection",
  "forgetPrometheusConnection",
  "saveAzureProfile",
  "saveClusterPreferences",
  "saveContextBinding",
  "saveGcpProfile",
  "saveLokiConnection",
  "savePrometheusConnection",
  "saveThemeConfig",
  "saveUpdaterSettings",
  "updatePortForwardConfig",
]);

let lastConfigWrite: Promise<unknown> = Promise.resolve();

/** Each call leaves after the one before it has answered. */
function inTurn<T extends AsyncFn>(fn: T): T {
  return ((...args: Parameters<T>) => {
    const turn = lastConfigWrite.then(() => fn(...args));
    lastConfigWrite = turn.catch(() => undefined);
    return turn;
  }) as T;
}

/**
 * Eagerly wraps every command, rather than proxying them: in production
 * builds a module namespace object's properties are non-configurable and
 * non-writable, so a Proxy 'get' handler returning the wrapped function
 * violates the invariant and throws "Proxy handler's 'get' result of a
 * non-configurable and non-writable property should be the same value as the
 * target's property".
 */
function wrapAllCommands<T extends Record<string, unknown>>(
  commands: T
): Wrapped<T> {
  const result = {} as Record<string, unknown>;

  for (const key of Object.keys(commands)) {
    const value = commands[key];
    if (typeof value === "function") {
      const wrapped = wrapCommand(value as AsyncFn, key);
      result[key] = CONFIG_WRITES.has(key) ? inTurn(wrapped) : wrapped;
    } else {
      result[key] = value;
    }
  }

  return result as Wrapped<T>;
}

let journalRevision = 0;
const inParts = readInParts(
  (id) => generatedCommands.replyPart(id),
  (id) => generatedCommands.replyFinish(id),
  (journal) => {
    const sent = sendingFrom();
    const connection = currentConnection();
    const renewal = readRenewals();
    const revision = journalRevision;
    return () =>
      isCurrentOrigin(sent) &&
      currentConnection() === connection &&
      readRenewals() === renewal &&
      (!journal || revision === journalRevision);
  }
);

const wrapped = wrapAllCommands({
  ...generatedCommands,
  timelineRead: inParts(() => generatedCommands.timelineRead, true),
  timelineClear: async () => {
    journalRevision++;
    try {
      await generatedCommands.timelineClear();
    } finally {
      journalRevision++;
    }
  },
  listCustomResources: inParts(() => generatedCommands.listCustomResources),
  listCustomResourcesIn: inParts(() => generatedCommands.listCustomResourcesIn),
  getCustomResource: inParts(() => generatedCommands.getCustomResource),
  getCustomResourceYaml: inParts(() => generatedCommands.getCustomResourceYaml),
  listResourceTable: inParts(() => generatedCommands.listResourceTable),
  getServedObject: inParts(() => generatedCommands.getServedObject),
  getServedObjectYaml: inParts(() => generatedCommands.getServedObjectYaml),
  listServedObjects: inParts(() => generatedCommands.listServedObjects),
  listServiceBacking: inParts(() => generatedCommands.listServiceBacking),
  listServiceEndpoints: inParts(() => generatedCommands.listServiceEndpoints),
  listServiceHealthInputs: inParts(
    () => generatedCommands.listServiceHealthInputs
  ),
});

function unwrapValue<A extends unknown[], T>(
  read: (...args: A) => Promise<{ value: T }>
) {
  return async (...args: A): Promise<T> => {
    const result = await read(...args);
    if (!Object.hasOwn(result, "value")) throw incomplete();
    return result.value;
  };
}

export const commands = {
  ...wrapped,
  getCustomResourceYaml: unwrapValue(wrapped.getCustomResourceYaml),
  getServedObject: unwrapValue(wrapped.getServedObject),
  getServedObjectYaml: unwrapValue(wrapped.getServedObjectYaml),
};
