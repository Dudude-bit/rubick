import {
  commandOrigin,
  failureOrigin,
  knownOrigin,
  type Origin,
  type OwnerCheck,
} from "@/lib/command-origin";
import { withoutCredentials } from "@/lib/redact";
import { toast } from "@/components/ui/use-toast";
import { translate } from "@/i18n";
import { errorToShow, isUnanswered } from "@/lib/error-utils";
import { shownError, shownPath } from "@/lib/hide-paths";
import { writeToastsHeld } from "@/lib/write-hold";
import { currentLocale } from "@/stores/localeStore";
import { recordWriteFailure, writeConfirmation } from "@/stores/writeLogStore";
import type { YamlSubject } from "@/generated/types";
import { appliedAddress } from "@/lib/apply-error";

export function writeTitle(title: string, origin: Origin | null) {
  const label = shownPath(withoutCredentials(title));
  if (!origin)
    return translate(currentLocale(), "action", "previousClusterWrite", {
      title: label,
    });
  return origin.context && origin.context !== commandOrigin().context
    ? `${shownPath(withoutCredentials(origin.context))} · ${label}`
    : label;
}

export function toastWriteResult(
  title: string,
  origin: Origin | null,
  props: Pick<
    Parameters<typeof toast>[0],
    "description" | "variant" | "refused"
  >
) {
  const label = writeTitle(title, origin);
  const controller = new AbortController();
  const check = origin && writeConfirmation(origin, controller.signal, settle);
  if (!origin || !check) {
    return toast({ ...props, title: label });
  }
  const notice = toast({
    ...props,
    onDismiss: () => controller.abort(),
    title: translate(currentLocale(), "action", "unconfirmedClusterWrite", {
      title: label,
    }),
  });
  function settle(owner: OwnerCheck) {
    if (!origin || controller.signal.aborted) return;
    if (owner === "unknown" && knownOrigin(origin)) return;
    notice.update({
      id: notice.id,
      title: writeTitle(
        title,
        owner === "previous" ? null : knownOrigin(origin)
      ),
    });
  }
  void check.then(settle);
  return notice;
}

/** A failure on screen: our title, then the server's words without our framing. */
export function toastError(title: string, error: unknown) {
  return toast({
    title,
    ...shownError(error),
    variant: "destructive",
  });
}

/**
 * The third answer of a write, said where it is the one that came: nobody
 * answered. Not a failure, so not drawn as one, and `true` so the caller
 * does not go on to call it one.
 */
export function toastedUnanswered(
  error: unknown,
  action?: string,
  subject?: YamlSubject,
  onNotice?: (dismiss: () => void) => void
): boolean {
  if (!isUnanswered(error)) return false;
  const locale = currentLocale();
  const title = translate(locale, "action", "writeUnanswered");
  recordWriteFailure(action ?? title, error, subject);
  if (writeToastsHeld()) return true;
  const target = subject && appliedAddress(subject) ? subject : null;
  const notice = toastWriteResult(
    target
      ? [title, action, `${target.kind} ${target.name}`, target.namespace]
          .filter(Boolean)
          .join(" · ")
      : title,
    failureOrigin(error),
    {
      description: translate(
        locale,
        "action",
        target ? "checkOriginalWrite" : "writeUnansweredDetail",
        {
          said: shownPath(errorToShow(error)),
        }
      ),
    }
  );
  if (notice) onNotice?.(notice.dismiss);
  return true;
}

/** A write's failure on screen, or that nobody answered it. */
export function toastWriteError(
  title: string,
  error: unknown,
  action?: string,
  subject?: YamlSubject
) {
  if (toastedUnanswered(error, action, subject)) return;
  recordWriteFailure(title, error);
  toastWriteResult(title, failureOrigin(error), {
    ...shownError(error),
    variant: "destructive",
  });
}
