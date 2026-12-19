import { copyText } from "@/lib/host";

let latest = 0;
let lastLink = 0;

/** A choice outlives its menu. An external link claims the clipboard only if it cannot open. */
export async function writeClipboard(
  source: string | (() => Promise<string | null>),
  via: "browser" | "desktop" | "fallback" = "browser"
): Promise<boolean> {
  const link = via === "fallback" ? ++lastLink : null;
  let choice = link === null ? ++latest : latest;
  const supersede = () => {
    if (choice === latest) latest++;
  };
  window.addEventListener("copy", supersede, true);
  window.addEventListener("cut", supersede, true);
  try {
    const text = typeof source === "string" ? source : await source();
    if (text === null || choice !== latest) return false;
    if (link !== null) {
      if (link !== lastLink) return false;
      choice = ++latest;
    }
    // WebKit can lose user activation while the command or link is checked.
    if (via === "browser" && typeof source === "string")
      await navigator.clipboard.writeText(text);
    else await copyText(text);
    return choice === latest;
  } catch (error) {
    if (choice !== latest) return false;
    throw error;
  } finally {
    window.removeEventListener("copy", supersede, true);
    window.removeEventListener("cut", supersede, true);
  }
}
