import { useMemo } from "react";

import type { PathIdentity } from "@/generated/types";
import { currentLocale, useLocale } from "@/stores/localeStore";
import { translate, type Locale } from "@/i18n";
import { usePrivacyStore } from "@/stores/privacyStore";
import { refusalOperation } from "@/lib/refusal";
import { errorToShow, isRefusal } from "@/lib/error-utils";

const CONTINUES = /^[\p{Alphabetic}\p{N}_.-]$/u;

const lastChar = (text: string) => [...text.slice(-2)].at(-1);

function replaceWhole(
  text: string,
  needle: string,
  by: string,
  starts: (before: string | undefined) => boolean
): string {
  if (!needle) return text;
  let out = "";
  let rest = text;
  for (let at = rest.indexOf(needle); at !== -1; at = rest.indexOf(needle)) {
    const before = lastChar(rest.slice(0, at)) ?? lastChar(out);
    const next = rest.codePointAt(at + needle.length);
    const ends =
      next === undefined || !CONTINUES.test(String.fromCodePoint(next));
    out += rest.slice(0, at) + (starts(before) && ends ? by : needle);
    rest = rest.slice(at + needle.length);
  }
  return out + rest;
}

/** `PathIdentity::hide` in redact.rs, held to it by path-redaction-conformance.json. */
export function hidePath(text: string, { roots, user }: PathIdentity): string {
  let out = text;
  for (const { root, standIn } of roots)
    out = replaceWhole(out, root, standIn, () => true);
  return user
    ? replaceWhole(
        out,
        user,
        "<user>",
        (before) => before === "/" || before === "\\"
      )
    : out;
}

/** Only the complete address the app offered to open can bypass path hiding. */
function offeredAddress(text: string, address?: string) {
  if (
    !address ||
    !/^https?:\/\/[^/\\\s?#@]+(?:[/?#][^\s\\]*)?$/i.test(address) ||
    !URL.canParse(address)
  )
    return null;
  const at = text.lastIndexOf(address);
  if (at < 0 || (at > 0 && !/\s/.test(text[at - 1]))) return null;
  const after = text.slice(at + address.length);
  if (!/^[.,]?(?:\s|$)/.test(after)) return null;
  return { before: text.slice(0, at), address, after };
}

const showing =
  (
    hide: boolean,
    identity: PathIdentity | "unavailable" | null,
    locale: Locale,
    refused = false,
    keep = false
  ) =>
  (text: string, webAddress?: string) => {
    if (!hide || !identity || !text) return text;
    const offered = offeredAddress(text, webAddress);
    const operation = refused && !offered ? refusalOperation(text) : null;
    if (operation) {
      const { before, action, after } = operation;
      if (identity !== "unavailable")
        return hidePath(before, identity) + action + hidePath(after, identity);
      const safe = `User "<user>" ${action}`;
      if (text !== safe && !/[\\/]/.test(text)) return text;
      // Keep the masked operation. The hint belongs to the current diagnostics state and language.
      return keep
        ? safe
        : `${safe} · ${translate(locale, "settings", "localPathHidden")}`;
    }
    if (identity === "unavailable") {
      const rest = offered ? offered.before + offered.after : text;
      if (!/[\\/]/.test(rest)) return text;
      const hidden = translate(locale, "settings", "localPathHidden");
      return offered ? hidden + " " + offered.address : hidden;
    }
    return offered
      ? hidePath(offered.before, identity) +
          offered.address +
          hidePath(offered.after, identity)
      : hidePath(text, identity);
  };

/** A text naming paths on this computer as a toast or a handler may say it. */
export const shownPath = (text: string): string => {
  const { hidePaths, identity } = usePrivacyStore.getState();
  return showing(hidePaths, identity, currentLocale())(text);
};

/** A notice can be redacted twice, when stored and when privacy changes while it is visible. */
export function shownError(
  error: unknown,
  message = errorToShow(error),
  keep = true
) {
  if (!isRefusal(error) || !refusalOperation(message))
    return { description: shownPath(message) };
  const { hidePaths, identity } = usePrivacyStore.getState();
  return {
    description: showing(
      hidePaths,
      identity,
      currentLocale(),
      true,
      keep
    )(message),
    refused: true,
  };
}

/** {@link shownPath} for a render, drawn again when the box is ticked. */
export function useShownPath(
  refused = false
): (text: string, webAddress?: string) => string {
  const hide = usePrivacyStore((state) => state.hidePaths);
  const identity = usePrivacyStore((state) => state.identity);
  const locale = useLocale();
  return useMemo(
    () => showing(hide, identity, locale, refused),
    [hide, identity, locale, refused]
  );
}
