export type Theme = "light" | "dark" | "system";

import fontSizeContract from "../../contracts/font-size.json";

export const FONT_SIZE_OPTIONS =
  fontSizeContract.options as unknown as readonly [16, 18, 20, 22];
export type FontSize = (typeof FONT_SIZE_OPTIONS)[number];
export const DEFAULT_FONT_SIZE: FontSize = fontSizeContract.default as FontSize;

/** Current rem scale, with 16px as the layout's baseline. */
export function fontScale(): number {
  if (typeof document === "undefined") return 1;
  const raw =
    document.documentElement.style.fontSize ||
    getComputedStyle(document.documentElement).fontSize;
  const size = Number.parseFloat(raw);
  return Number.isFinite(size) && size > 0 ? size / 16 : 1;
}

const KEY = "rubick.theme";
const FONT_SIZE_KEY = "rubick.font-size";
const FONT_SIZE_EXPLICIT_KEY = "rubick.font-size-explicit";
/** The class under which a theme switch fades the colour of words and glyphs too, and for how long. */
const FADE = "theme-fade";
const FADE_MS = 200;

let switches = 0;

/** After the frame drawn in the new theme: the fades start there, however long that frame took. */
const afterSwitchedFrame = (run: () => void) =>
  requestAnimationFrame(() => requestAnimationFrame(run));

/**
 * The theme last applied, kept in localStorage so the first frame is
 * painted in it. The backend's setting stays the truth and replaces this
 * once it is read; until then, this is what the window looked like last.
 */
export function cachedTheme(): Theme {
  let held: string | null = null;
  try {
    held =
      typeof localStorage === "undefined" ? null : localStorage.getItem(KEY);
  } catch {
    // A blocked local cache falls back to the built-in dark theme.
  }
  return held === "light" || held === "dark" || held === "system"
    ? held
    : "dark";
}

/** Values from the old config and hand-edited files must never set arbitrary CSS. */
export function normalizeFontSize(value: unknown): FontSize {
  if (value === 14) return DEFAULT_FONT_SIZE;
  return FONT_SIZE_OPTIONS.includes(value as FontSize)
    ? (value as FontSize)
    : DEFAULT_FONT_SIZE;
}

export function cachedFontSize(): FontSize {
  try {
    if (typeof localStorage === "undefined") return DEFAULT_FONT_SIZE;
    const value = Number(localStorage.getItem(FONT_SIZE_KEY));
    return normalizeFontSize(Number.isFinite(value) ? value : undefined);
  } catch {
    return DEFAULT_FONT_SIZE;
  }
}

export function cachedExplicitFontSize(): FontSize | null {
  try {
    if (typeof localStorage === "undefined") return null;
    if (localStorage.getItem(FONT_SIZE_EXPLICIT_KEY) !== "1") return null;
    const value = Number(localStorage.getItem(FONT_SIZE_KEY));
    return Number.isFinite(value) ? normalizeFontSize(value) : null;
  } catch {
    return null;
  }
}

export function applyFontSize(value: unknown): FontSize {
  const fontSize = normalizeFontSize(value);
  document.documentElement.style.fontSize = `${fontSize}px`;
  try {
    localStorage.setItem(FONT_SIZE_KEY, String(fontSize));
  } catch {
    // The DOM setting is still useful when storage is disabled or full.
  }
  return fontSize;
}

export function markFontSizeExplicit(): void {
  try {
    localStorage.setItem(FONT_SIZE_EXPLICIT_KEY, "1");
  } catch {
    // An unavailable cache must never block the setting itself.
  }
}

/**
 * Paints the window in `theme`: the class every token hangs on, the native
 * controls' scheme, and the page background, which `index.html` sets to the
 * dark canvas so nothing is white before the stylesheet arrives.
 */
export function applyTheme(theme: Theme): void {
  const resolved =
    theme === "system"
      ? window.matchMedia("(prefers-color-scheme: dark)").matches
        ? "dark"
        : "light"
      : theme;
  const root = document.documentElement;
  const switching = root.classList.contains(
    resolved === "dark" ? "light" : "dark"
  );
  root.classList.remove("light", "dark");
  root.classList.add(resolved);
  if (switching) {
    root.classList.add(FADE);
    const at = ++switches;
    afterSwitchedFrame(() =>
      window.setTimeout(() => {
        if (at === switches) root.classList.remove(FADE);
      }, FADE_MS)
    );
  }
  root.style.colorScheme = resolved;
  root.style.backgroundColor = "hsl(var(--canvas))";
  localStorage.setItem(KEY, theme);
}
