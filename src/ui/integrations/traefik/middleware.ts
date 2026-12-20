import { redact } from "@/lib/redact";

/** Inline htpasswd entries: a hash is a password with extra steps. */
const CREDENTIAL_KEYS = new Set(["users", "usersFile"]);

/**
 * One setting for the panel and its report: nested values
 * written out rather than `[object Object]`, credentials left out by name,
 * and the rest through the same redaction as a log line — a `forwardAuth`
 * address or a header can hold a token.
 */
export function settingWords(
  key: string,
  value: unknown,
  separator = ","
): string {
  if (CREDENTIAL_KEYS.has(key)) return "…";
  const word = (item: unknown) =>
    typeof item === "object" && item !== null
      ? JSON.stringify(item)
      : String(item);
  const text = Array.isArray(value)
    ? value.map(word).join(separator)
    : word(value);
  return redact(text);
}
