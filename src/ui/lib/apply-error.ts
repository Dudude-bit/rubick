import type { ApplyOutcome, YamlSubject } from "@/generated/types";
import { fromCommand, type Origin } from "./command-origin";
import { ERROR_CODES } from "./error-utils";

/** Only API fields can distinguish an object address from a local path. */
export function appliedAddress(subject: YamlSubject) {
  if (!subject) return null;
  const { kind, namespace, name } = subject;
  if (
    !/^[A-Za-z][A-Za-z0-9._-]*$/.test(kind) ||
    !/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(name) ||
    (namespace !== null && !/^[a-z0-9][a-z0-9-]*$/.test(namespace))
  )
    return null;
  const scope = namespace ? "/" + namespace : "";
  return `${kind.toLowerCase()}${scope} ${name}`;
}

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
