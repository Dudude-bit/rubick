import {
  commandOrigin,
  failureOrigin,
  type Origin,
} from "@/lib/command-origin";
import { withoutCredentials } from "@/lib/redact";
import { toast } from "@/components/ui/use-toast";
import { translate } from "@/i18n";
import { errorToShow, isUnanswered } from "@/lib/error-utils";
import { shownPath } from "@/lib/hide-paths";
import { writeToastsHeld } from "@/lib/write-hold";
import { currentLocale } from "@/stores/localeStore";
import { recordWriteFailure } from "@/stores/writeLogStore";

export function writeTitle(title: string, origin: Origin | null) {
  const label = shownPath(withoutCredentials(title));
  if (!origin)
    return translate(currentLocale(), "action", "previousClusterWrite", {
      title: label,
    });
  return origin.context && origin.context !== commandOrigin().context
    ? `${shownPath(origin.context)} · ${label}`
    : label;
}

/** A failure on screen: our title, then the server's words without our framing. */
export function toastError(title: string, error: unknown) {
  return toast({
    title,
    description: shownPath(errorToShow(error)),
    variant: "destructive",
  });
}

/**
 * The third answer of a write, said where it is the one that came: nobody
 * answered. Not a failure, so not drawn as one, and `true` so the caller
 * does not go on to call it one.
 */
export function toastedUnanswered(error: unknown, action?: string): boolean {
  if (!isUnanswered(error)) return false;
  const locale = currentLocale();
  recordWriteFailure(
    action ?? translate(locale, "action", "writeUnanswered"),
    error
  );
  if (writeToastsHeld()) return true;
  toast({
    title: writeTitle(
      translate(locale, "action", "writeUnanswered"),
      failureOrigin(error)
    ),
    description: translate(locale, "action", "writeUnansweredDetail", {
      said: shownPath(errorToShow(error)),
    }),
  });
  return true;
}

/** A write's failure on screen, or that nobody answered it. */
export function toastWriteError(
  title: string,
  error: unknown,
  action?: string
) {
  if (toastedUnanswered(error, action)) return;
  recordWriteFailure(title, error);
  toastError(writeTitle(title, failureOrigin(error)), error);
}
