import { openOutside } from "@/lib/host";
import { writeClipboard } from "@/lib/clipboard";

import { toast } from "@/components/ui/use-toast";

/**
 * Hand a web address to the system browser.
 *
 * The webview has no second window, so following a real `href` would navigate
 * the app away from itself; every outward link in this app is an anchor with
 * the true destination and an intercepted gesture, and this is what the
 * gesture does.
 *
 * There may be no browser to hand it to — a bare container, a sandbox. Saying
 * nothing would look like a dead control, so the address goes where the reader
 * can still use it and the toast says which it is.
 */

import type { T } from "@/i18n/useT";
export async function openExternal(
  url: string,
  site: string,
  t: T
): Promise<void> {
  const label =
    site === url && URL.canParse(url) ? new URL(url).host || site : site;
  let description: string;
  try {
    const copied = await writeClipboard(async () => {
      try {
        await openOutside(url);
        return null;
      } catch {
        return url;
      }
    }, "fallback");
    if (!copied) return;
    description = t("action", "addressOnClipboard", { site: label, url });
  } catch {
    description = t("action", "siteHasItAt", { site: label, url });
  }
  toast({
    title: t("action", "couldNotOpenBrowser"),
    description,
    webAddress: url,
    variant: "destructive",
  });
}
