# UI Zoom Config Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give readers a persistent global text-size setting that makes Rubick readable on large displays without shrinking existing installations.

**Architecture:** Reuse the existing `ThemeConfig.fontSize` wire field and config persistence. The frontend theme store owns the cached value, applies it to the document root before the first render, saves it with the existing theme command, and exposes four bounded choices in Appearance settings. The old backend default of 14 was never applied by the UI, so it migrates to the current visual baseline of 16 once it is read.

**Tech Stack:** Rust (Tauri 2, serde config), React 19 + TypeScript, Zustand persist/theme store, Tailwind rem scale, Vite+ tests.

## Global Constraints

- The setting must affect the whole window through the root rem scale, including settings, routes, dialogs, tables and terminal-adjacent UI that uses rem-based tokens.
- Values are bounded to 16, 18, 20 and 22 CSS pixels. Unknown or invalid stored values resolve to 16.
- An existing stored 14 is the unused historical default and migrates to 16. A later explicit choice is preserved.
- `saveThemeConfig` remains the single persistence path and keeps theme and font size ordered when users click quickly.
- Copy is in both `catalogue.ts` and `ru.ts`; no strings are written in components outside the catalogue.
- Generated command/type bindings are not hand-edited.
- Tests use `vite-plus/test`, and full Rust runs use the repository's `cargo … -j 2` rule.
- No raw Tailwind colors or legacy tokens are added.

## Review Focus

- A saved 14 from a previous Rubick build must not make the current window smaller on first launch after this change. Test the migration explicitly.
- Changing the size twice while the first save is pending must persist the last choice and leave the document root at the last choice. Test the ordered save queue.
- An invalid persisted value must resolve to 16 and must not write an arbitrary CSS size. Test the clamp/normalization.
- The setting must be reachable and understandable in English and Russian. Render the Appearance row through its existing settings test harness.
- The global scale must not create horizontal overflow at the normal narrow app width. Exercise the setting in the UI smoke pass.

### Task 1: Normalize the existing config value

**Files:**
- Modify: `src/tauri/src/config/app.rs`
- Modify: `src/tauri/src/config/as_4_21_2.rs` only if the compatibility fixture needs the explicit default
- Test: inline config tests in `src/tauri/src/config/app.rs`

- [x] Add a named default of 16 and a normalization helper that maps the historical unused 14 to 16 and rejects values outside 16–22 or odd values.
- [x] Add tests for default 16, historical 14 migration, valid 18 preservation and invalid values resolving to 16.
- [x] Run the focused config tests.

### Task 2: Make the theme store apply and persist text size

**Files:**
- Modify: `src/ui/lib/theme.ts`
- Modify: `src/ui/stores/themeStore.ts`
- Test: `src/ui/stores/themeStore.test.ts`
- Modify: `src/ui/main.tsx` to apply the cached size before the first render

- [x] Add constants, cached-value parsing and `applyFontSize` for the bounded values.
- [x] Extend the store with `fontSize` and `setFontSize`, preserve the last choice while saves are in flight, and write the final choice through `saveThemeConfig`.
- [x] Load and normalize the backend value without overwriting a click made during startup.
- [x] Add tests for immediate root painting, ordered last-choice persistence, invalid cached values and the historical 14 migration.
- [ ] Run the focused store tests.

### Task 3: Add the Appearance control and copy

**Files:**
- Modify: `src/ui/components/settings/AppearanceSettings.tsx`
- Modify: `src/ui/i18n/catalogue.ts`
- Modify: `src/ui/i18n/ru.ts`
- Test: `src/ui/components/settings/AppearanceSettings.test.tsx`

- [x] Add a select row with 16, 18, 20 and 22 px choices and a hint explaining that it changes the whole app text size.
- [x] Wire the row to `useThemeStore` and keep the settings search keywords in the catalogue.
- [x] Add English and Russian copy and test that the row is rendered and selecting a value calls the store.
- [x] Run the focused Appearance tests and the catalogue guard.

### Task 4: Full verification and review loop

- [x] Run `bun run lint` and the focused plus full frontend tests. The full suite remains red in existing unrelated infrastructure-heavy suites.
- [x] Run `cargo test --workspace -j 2` because config defaults are shared with Rust.
- [x] Run Playwright at 375 and 1440 widths, verify the setting changes the root size, and confirm no horizontal overflow in the main shell and Settings.
- [x] Run the independent review pass, fix every confirmed finding, and repeat review until no confirmed product or safety finding remains.
- [ ] Commit, open the PR, wait for CI and CodeRabbit, request merge consent, merge, verify main, and close #381 with a short issue comment.
