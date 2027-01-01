import type { T } from "@/i18n/useT";

/**
 * What an object carries in place of a private key. The backend writes it
 * and refuses to send it back; `src/contracts/withheld-value.json` holds the
 * two to one text and one answer.
 */
export const WITHHELD_MARKER = "<withheld: the app never shows a private key>";

const MARKER_START = WITHHELD_MARKER.split(" ", 1)[0];

/** Folded YAML can split the text and JSON can escape the brackets. */
export function mayHoldMarker(text: string): boolean {
  return (
    text.includes(MARKER_START) ||
    /\\(?:x|u00|U000000)[0-7][\da-fA-F]/.test(text)
  );
}

/** Display only. The original text stays intact for identity, edits and write checks. */
export function displayWithheld(value: string, t: T): string {
  return value.includes(WITHHELD_MARKER)
    ? value.replaceAll(WITHHELD_MARKER, t("share", "textHidden"))
    : value;
}
