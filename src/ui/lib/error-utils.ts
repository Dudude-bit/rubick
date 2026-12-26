/**
 * Utility functions for handling errors with structured normalization
 */

import { withoutCredentials } from "@/lib/redact";
import { logError } from "@/lib/logger";
import { translate } from "@/i18n";
import { currentLocale } from "@/stores/localeStore";

/**
 * Normalized error structure for consistent error handling
 */
export interface NormalizedError {
  code: string;
  message: string;
  details?: unknown;
  timestamp: number;
  context?: string;
  isRetryable: boolean;
}

/**
 * Error codes for categorization
 */
/**
 * What an error is, as the backend says it: `src/contracts/error-codes.json`, plus
 * UNKNOWN for anything that did not come from there.
 */
export const ERROR_CODES = {
  UNKNOWN: "UNKNOWN_ERROR",
  NETWORK: "NETWORK_ERROR",
  TIMEOUT: "TIMEOUT_ERROR",
  AUTH: "AUTH_ERROR",
  CREDENTIALS_EXPIRED: "CREDENTIALS_EXPIRED",
  PERMISSION: "PERMISSION_DENIED",
  NOT_FOUND: "NOT_FOUND",
  VALIDATION: "VALIDATION_ERROR",
  KUBE_API: "KUBE_API_ERROR",
  INTERNAL: "INTERNAL_ERROR",
  CONFIG: "CONFIG_ERROR",
  PLUGIN: "PLUGIN_ERROR",
  TERMINAL: "TERMINAL_ERROR",
  LOG_STREAM: "LOG_STREAM_ERROR",
  NO_PREVIOUS_RUN: "NO_PREVIOUS_RUN",
  LIST_UNREAD: "LIST_UNREAD",
  LOG_NOT_KEPT: "LOG_NOT_KEPT",
  READ_DEADLINE: "READ_DEADLINE",
  NO_ANSWER: "NO_ANSWER",
  NOT_CONNECTED: "NOT_CONNECTED",
  LOCAL_PORT_PRIVILEGED: "LOCAL_PORT_PRIVILEGED",
  LOCAL_PORT_IN_USE: "LOCAL_PORT_IN_USE",
  NO_READY_POD: "NO_READY_POD",
  WITHHELD_VALUE: "WITHHELD_VALUE",
} as const;

type ErrorCode = (typeof ERROR_CODES)[keyof typeof ERROR_CODES];

/**
 * Whether an error message says the request is worth making again.
 *
 * Matched on whole words, and `network` is why: every Kubernetes error about
 * an object in `networking.k8s.io` — every Ingress, every NetworkPolicy —
 * contains the substring, so a flat `403 Forbidden` on an Ingress classifies
 * as a retryable network blip. A verdict is not a blip: the API server has
 * already decided, and asking again spends requests to be told the same
 * thing.
 */
function isRetryableError(message: string): boolean {
  const lower = message.toLowerCase();
  // A refusal wins over anything else in the sentence, including the API
  // group's own name.
  if (
    /\b(forbidden|unauthorized|not found|invalid|already exists)\b/.test(lower)
  ) {
    return false;
  }
  return /\b(timeout|timed out|connection|network|token expired)\b/.test(lower);
}

/**
 * The same verdict, on a thrown value rather than a message — which is the
 * query client's entire retry policy.
 *
 * Without one, React Query's default applies to every query in the app: three
 * further requests and about seven seconds of skeleton before an already
 * decided `Forbidden` reaches the screen. On a token that cannot see Secrets
 * that is four requests per failing list, per poll.
 *
 * A *number* of retries matters little here either way: a polled query
 * re-asks on its own interval, so its retry is the next poll.
 */
export function isWorthRetrying(error: unknown): boolean {
  return isRetryableError(normalizeTauriError(error));
}

/**
 * The code an error carries, read through `cause`: a page that re-throws
 * `new Error(message, { cause })` keeps the backend's code one level down.
 */
export function structuredErrorCode(error: unknown): ErrorCode | undefined {
  for (
    let at: unknown = error, depth = 0;
    at && typeof at === "object" && depth < 5;
    at = (at as { cause?: unknown }).cause, depth++
  ) {
    const err = at as Record<string, unknown>;
    if (typeof err.error_code === "string") {
      return err.error_code as ErrorCode;
    }
    if (typeof err.code === "string") {
      return err.code as ErrorCode;
    }
  }

  return undefined;
}

export function errorCode(error: unknown): ErrorCode {
  const code = structuredErrorCode(error);
  if (code !== undefined) return code;
  const message =
    typeof error === "string"
      ? error
      : error instanceof Error
        ? error.message
        : String(error);

  const lowerMessage = message.toLowerCase();

  // A refusal is read first and on whole words, for the reason
  // `isRetryableError` above names: the sentence names Kubernetes objects,
  // and they carry these words inside them. A bare `auth` tested first files
  // every refusal about Istio's `authorizationpolicies` — or any refusal in a
  // namespace called `auth`, or for a `system:serviceaccount:auth:…` — as an
  // authentication problem, drawn as a fault the reader could retry.
  if (/\b(forbidden|permission denied)\b/.test(lowerMessage)) {
    return ERROR_CODES.PERMISSION;
  }
  if (
    /\b(unauthorized|not authenticated|authentication failed)\b/.test(
      lowerMessage
    )
  ) {
    return ERROR_CODES.AUTH;
  }
  if (lowerMessage.includes("not found")) {
    return ERROR_CODES.NOT_FOUND;
  }
  if (lowerMessage.includes("timeout")) {
    return ERROR_CODES.TIMEOUT;
  }
  if (lowerMessage.includes("network") || lowerMessage.includes("connection")) {
    return ERROR_CODES.NETWORK;
  }
  if (lowerMessage.includes("kube") || lowerMessage.includes("kubernetes")) {
    return ERROR_CODES.KUBE_API;
  }
  if (lowerMessage.includes("invalid") || lowerMessage.includes("validation")) {
    return ERROR_CODES.VALIDATION;
  }

  return ERROR_CODES.UNKNOWN;
}

/**
 * Whether the cluster refused this, rather than failing at it.
 *
 * The difference is the whole message. "Could not read Pods" says something
 * is broken and invites a retry; a refusal is neither.
 */
export function isRefusal(error: unknown): boolean {
  const code = errorCode(error);
  // A list the subject was looked up in keeps no code of its cause, only the cluster's words.
  return (
    code === ERROR_CODES.PERMISSION ||
    (code === ERROR_CODES.LIST_UNREAD &&
      /\bis forbidden\b/.test(errorToShow(error)))
  );
}

/**
 * Whether nobody answered: the read deadline, a 5xx, a dropped connection.
 *
 * Asked of a write. The request left, so the cluster may have done it all
 * the same, and "failed" is a verdict on something nobody saw.
 */
export function isUnanswered(error: unknown): boolean {
  const code = errorCode(error);
  return code === ERROR_CODES.NO_ANSWER || code === ERROR_CODES.READ_DEADLINE;
}

/**
 * Normalize any error into a consistent NormalizedError structure
 *
 * @param error - Error to normalize (can be any type)
 * @param context - Optional context string for where the error occurred
 * @returns Normalized error structure
 */
export function normalizeError(
  error: unknown,
  context?: string
): NormalizedError {
  const message = normalizeTauriError(error);
  const code = errorCode(error);

  let details: unknown = undefined;
  if (error && typeof error === "object" && !(error instanceof Error)) {
    details = error;
  } else if (error instanceof Error && error.stack) {
    details = { stack: error.stack };
  }

  return {
    code,
    message,
    details,
    timestamp: Date.now(),
    context,
    isRetryable: isRetryableError(message),
  };
}

/**
 * Report an error - logs it and returns the normalized form
 *
 * @param error - Error to report
 * @param context - Optional context string
 * @returns Normalized error
 */
export function reportError(error: unknown, context?: string): NormalizedError {
  const normalized = normalizeError(error, context);

  logError(normalized.message, {
    context: context ?? "error",
    data: {
      code: normalized.code,
      details: normalized.details,
      isRetryable: normalized.isRetryable,
    },
  });

  return normalized;
}

/**
 * Normalize Tauri error to a readable string message
 *
 * @param error - Error to normalize (can be any type)
 * @returns Normalized error message as string
 */
export function normalizeTauriError(error: unknown): string {
  if (typeof error === "string") {
    return error;
  }

  if (error instanceof Error) {
    return error.message;
  }

  if (error && typeof error === "object") {
    const err = error as Record<string, unknown>;

    // The API error shape `{ error, code, error_code }` wins over `message`.
    if (typeof err.error === "string" && err.error) {
      const errorCode =
        err.error_code && typeof err.error_code === "string"
          ? `${err.error_code}: `
          : "";
      return `${errorCode}${err.error}`;
    }

    if (typeof err.message === "string" && err.message) {
      return err.message;
    }

    // Anything else goes on screen as JSON rather than as `[object Object]`.
    try {
      const json = JSON.stringify(error);
      if (err.code && typeof err.code === "string") {
        return `${err.code}: ${err.message || json}`;
      }
      return json;
    } catch {
      return "Unknown error occurred";
    }
  }

  return String(error);
}

/**
 * The failure as the server stated it, with our own framing taken off.
 *
 * `wrapCommand` prefixes every rejected invoke with the name of the Tauri
 * command it came from. That stays on the thrown `Error` — it is what makes a
 * console trace legible — but it is worth nothing to a reader looking at a
 * toast that should read "deployments.apps 'api' is forbidden". So it comes
 * off where the message is shown, not where it is made.
 */
export function verbatim(message: string): string {
  return message.replace(/^Tauri command '[^']*' failed: /, "");
}

/**
 * The API server's own sentence, where the backend sent one: `said` beside
 * `code` on its error, read through `cause` as {@link errorCode} reads it.
 */
function saidOf(error: unknown): string | null {
  for (
    let at: unknown = error, depth = 0;
    at && typeof at === "object" && depth < 5;
    at = (at as { cause?: unknown }).cause, depth++
  ) {
    const { said, says } = at as Record<string, unknown>;
    if (says === "incompleteReply")
      return translate(currentLocale(), "empty", "incompleteReply");
    if (typeof said === "string" && said) return said;
  }
  return null;
}

/**
 * What goes on screen: the server's sentence, never the Rust chain around it
 * ("Kubernetes API error: …", "Log streaming error: Failed to get logs: …").
 */
export function errorToShow(error: unknown): string {
  return withoutCredentials(
    saidOf(error) ?? verbatim(normalizeTauriError(error))
  );
}
