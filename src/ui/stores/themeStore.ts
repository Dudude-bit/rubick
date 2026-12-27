/**
 * Theme Store
 *
 * Manages the application's color theme with persistence via backend.
 * Supports light, dark, and system-preference themes.
 *
 * @module stores/themeStore
 */

import { create } from "zustand";
import { translate } from "@/i18n";
import { commands } from "@/lib/commands";
import {
  applyFontSize,
  applyTheme,
  cachedExplicitFontSize,
  cachedFontSize,
  cachedTheme,
  DEFAULT_FONT_SIZE,
  normalizeFontSize,
  markFontSizeExplicit,
  type FontSize,
  type Theme,
} from "@/lib/theme";
import { toastError } from "@/lib/toast-error";
import { currentLocale } from "./localeStore";

export type { Theme };

/** Theme store state and actions */
interface ThemeState {
  /** Current theme setting */
  theme: Theme;
  /** Root font size in CSS pixels. */
  fontSize: FontSize;
  accentColor: string;
  compact: boolean;
  /** Loading state */
  loading: boolean;
  /** Set the active theme; the promise settles once it is saved, or said not to be. */
  setTheme: (theme: Theme) => Promise<void>;
  /** Set and persist the root font size. */
  setFontSize: (fontSize: number) => Promise<void>;
  /** Load theme from backend */
  loadTheme: () => Promise<void>;
}

/** The theme chosen and not yet handed to a save, and the save in flight. */
let unsaved: {
  theme?: Theme;
  fontSize?: FontSize;
  accentColor?: string;
  compact?: boolean;
  errorKey: "themeNotSaved" | "fontSizeNotSaved" | "preferencesNotSaved";
} | null = null;
let saving: Promise<void> | null = null;
let chosenTheme = false;
let chosenFontSize = false;
let initialLoadDone = false;
let releaseInitialLoad!: () => void;
const initialLoad = new Promise<void>((resolve) => {
  releaseInitialLoad = resolve;
});

function saveInBackground(): Promise<void> {
  if (saving) return saving;
  const drain = async (): Promise<void> => {
    if (!initialLoadDone) await initialLoad;
    await saveChosen();
  };
  saving = drain().finally(() => {
    saving = null;
  });
  return saving;
}

/** A click made while a write is finishing waits for the follow-up write too. */
function requestSave(): Promise<void> {
  const current = saving;
  if (!current) return saveInBackground();
  return current.then(
    () =>
      new Promise<void>((resolve, reject) => {
        queueMicrotask(() => {
          if (!unsaved) {
            resolve();
            return;
          }
          saveInBackground().then(resolve, reject);
        });
      })
  );
}

/** One save at a time and the last choice last, so two quick switches cannot land on disk in the other order. */
async function saveChosen(): Promise<void> {
  while (unsaved !== null) {
    const choice = unsaved;
    unsaved = null;
    try {
      await commands.saveThemeConfig({
        theme: choice.theme ?? null,
        accentColor: choice.accentColor ?? null,
        fontSize: choice.fontSize ?? null,
        compact: choice.compact ?? null,
      });
    } catch (error) {
      const errorKey =
        choice.theme !== undefined && choice.fontSize !== undefined
          ? "preferencesNotSaved"
          : choice.errorKey;
      toastError(translate(currentLocale(), "settings", errorKey), error);
    }
  }
}

/**
 * Zustand store for theme management
 *
 * @example
 * ```tsx
 * const { theme, setTheme } = useThemeStore();
 * setTheme("dark");
 * ```
 */
export const useThemeStore = create<ThemeState>((set) => ({
  theme: cachedTheme(),
  fontSize: cachedFontSize(),
  accentColor: "#3b82f6",
  compact: false,
  loading: false,

  setTheme: (theme) => {
    chosenTheme = true;
    set((state) => ({ theme, fontSize: state.fontSize }));
    unsaved = {
      ...unsaved,
      theme,
      errorKey: "themeNotSaved",
    };
    return requestSave();
  },

  setFontSize: (value) => {
    const fontSize = normalizeFontSize(value);
    markFontSizeExplicit();
    chosenFontSize = true;
    applyFontSize(fontSize);
    set((state) => ({ theme: state.theme, fontSize }));
    unsaved = {
      ...unsaved,
      fontSize,
      errorKey: "fontSizeNotSaved",
    };
    return requestSave();
  },

  loadTheme: async () => {
    set({ loading: true });
    try {
      const config = await commands.getThemeConfig();
      // A theme picked while this was read is newer than what it read.
      const state = useThemeStore.getState();
      const backendFontSize = normalizeFontSize(
        config?.fontSize ?? DEFAULT_FONT_SIZE
      );
      const historicalChoice = config?.fontSizeHistorical
        ? cachedExplicitFontSize()
        : null;
      const fontSize = historicalChoice ?? backendFontSize;
      const theme = (config?.theme || "dark") as Theme;
      set({
        theme: chosenTheme ? state.theme : theme,
        fontSize: chosenFontSize ? state.fontSize : fontSize,
        accentColor: config?.accentColor ?? state.accentColor,
        compact: config?.compact ?? state.compact,
      });
      if (!chosenFontSize) applyFontSize(fontSize);
      if (
        !chosenFontSize &&
        historicalChoice !== null &&
        historicalChoice !== backendFontSize
      ) {
        unsaved = {
          ...unsaved,
          fontSize: historicalChoice,
          errorKey: "fontSizeNotSaved",
        };
        void saveInBackground();
      }
    } catch (error) {
      console.error("Failed to load theme:", error);
    } finally {
      initialLoadDone = true;
      releaseInitialLoad();
      set({ loading: false });
    }
  },
}));

/** Paints each theme the store takes in the click that chose it: through React the switch waited for the whole app to render again. */
export function followTheme(): () => void {
  applyTheme(useThemeStore.getState().theme);
  applyFontSize(useThemeStore.getState().fontSize);
  return useThemeStore.subscribe((state, before) => {
    if (state.theme !== before.theme) applyTheme(state.theme);
    if (state.fontSize !== before.fontSize) applyFontSize(state.fontSize);
  });
}

// Initialize theme on store creation
if (typeof window !== "undefined") {
  const store = useThemeStore.getState();
  store.loadTheme().catch(console.error);
}
