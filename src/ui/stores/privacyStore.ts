import { create, createStore } from "zustand";
import { persist } from "zustand/middleware";

import type { PathIdentity } from "@/generated/types";
import { commands } from "@/lib/commands";
import { logError } from "@/lib/logger";

interface PrivacyState {
  hidePaths: boolean;
  preferenceUnsaved: boolean;
  setHidePaths: (hide: boolean) => void;
  checkingIdentity: boolean;
  identity: PathIdentity | "unavailable" | null;
}

// Persist writes on every update, even for a field omitted by partialize.
const preference = createStore(
  persist<{ hidePaths: boolean }>(() => ({ hidePaths: true }), {
    name: "privacy",
    version: 1,
  })
);

function savePreference(hidePaths: boolean): boolean {
  if (!preference.persist) return false;
  try {
    preference.setState({ hidePaths }, true);
    return true;
  } catch {
    if (!hidePaths) return false;
    // Removing a stale opt-out restores the safe default even when the quota is full.
    try {
      preference.persist.clearStorage();
      return true;
    } catch {
      return false;
    }
  }
}

/** Diagnostics' "Redact names and paths", which every screen printing a local path follows. */
export const usePrivacyStore = create<PrivacyState>((set) => ({
  hidePaths: preference.getState().hidePaths !== false,
  preferenceUnsaved: false,
  setHidePaths: (hidePaths) =>
    set({ hidePaths, preferenceUnsaved: !savePreference(hidePaths) }),
  identity: null,
  checkingIdentity: false,
}));

/** Before the first render, so no path is drawn before it can be hidden. */
export async function loadPathIdentity() {
  if (usePrivacyStore.getState().checkingIdentity) return;
  usePrivacyStore.setState({ checkingIdentity: true, identity: "unavailable" });
  try {
    const identity = await commands.pathIdentity();
    usePrivacyStore.setState({
      identity: identity ?? "unavailable",
      checkingIdentity: false,
    });
  } catch {
    usePrivacyStore.setState({
      identity: "unavailable",
      checkingIdentity: false,
    });
    logError("Could not read what to hide in paths", { context: "privacy" });
  }
}
