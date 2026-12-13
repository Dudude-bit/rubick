import type { ApplyOutcome } from "@/generated/types";
import { fromCommand, type Origin } from "./command-origin";
import { ERROR_CODES } from "./error-utils";

/** Apply can resolve with a refusal or a missing reply inside a document. */
export function applyError(
  outcome: Extract<ApplyOutcome, { said: string }>,
  sent: Origin,
  fallback = ""
) {
  const code =
    outcome.says === "unanswered" ? ERROR_CODES.NO_ANSWER : outcome.code;
  const said = outcome.said || fallback;
  return fromCommand(Object.assign(new Error(said), { code, said }), sent);
}
