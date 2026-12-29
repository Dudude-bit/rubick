import { create } from "zustand";
import { persist } from "zustand/middleware";

import { persistedByName } from "@/lib/kept-by-name";
import { pinKey, type ServicePin } from "@/lib/my-services";
import type { PinnedServiceHealth } from "@/lib/pinned-service-notifications";
import {
  entryOf,
  entriesOf,
  named,
  storedEntries,
  withoutEntry,
  withEntry,
  type Named,
} from "@/lib/named";

export function notificationKeyOf(pin: ServicePin): string {
  return `${encodeURIComponent(pin.context)}/${pinKey(pin)}`;
}

interface PinnedServiceNotificationsState {
  /** Desktop alerts for every pinned service. Disabled for new users. */
  all: boolean;
  /** Per-service exceptions to the global setting. */
  overrides: Named<boolean>;
  /** Last answered health, used to detect a real healthy → broken transition. */
  states: Named<PinnedServiceHealth>;
  setAll: (enabled: boolean) => void;
  setOverride: (pin: ServicePin, enabled: boolean | null) => void;
  setStates: (states: Named<PinnedServiceHealth>) => void;
  enabledFor: (pin: ServicePin) => boolean;
}

export const usePinnedServiceNotificationsStore =
  create<PinnedServiceNotificationsState>()(
    persist(
      (set, get) => ({
        all: false,
        overrides: named<boolean>(),
        states: named<PinnedServiceHealth>(),
        setAll: (all) => set({ all }),
        setOverride: (pin, enabled) =>
          set((state) => ({
            overrides:
              enabled === null
                ? withoutEntry(state.overrides, notificationKeyOf(pin))
                : withEntry(state.overrides, notificationKeyOf(pin), enabled),
          })),
        setStates: (states) => {
          const previous = get().states;
          const keys = Object.keys(states);
          if (
            keys.length === Object.keys(previous).length &&
            keys.every((key) => entryOf(previous, key) === entryOf(states, key))
          ) {
            return;
          }
          set({ states });
        },
        enabledFor: (pin) => {
          const state = get();
          return entryOf(state.overrides, notificationKeyOf(pin)) ?? state.all;
        },
      }),
      {
        name: "pinned-service-notifications",
        version: 1,
        migrate: (persisted) => {
          const value = persisted as {
            all?: unknown;
            overrides?: unknown;
            states?: unknown;
          };
          return {
            all: value?.all === true,
            overrides: named(
              storedEntries(value?.overrides).filter(
                (entry): entry is [string, boolean] =>
                  typeof entry[1] === "boolean"
              )
            ),
            states: named(
              storedEntries(value?.states).filter(
                (entry): entry is [string, PinnedServiceHealth] =>
                  entry[1] === "healthy" || entry[1] === "broken"
              )
            ),
          } as PinnedServiceNotificationsState;
        },
      }
    )
  );

persistedByName((context) => {
  const prefix = `${encodeURIComponent(context)}/`;
  usePinnedServiceNotificationsStore.setState((state) => ({
    overrides: named(
      entriesOf(state.overrides).filter(([key]) => !key.startsWith(prefix))
    ),
    states: named(
      entriesOf(state.states).filter(([key]) => !key.startsWith(prefix))
    ),
  }));
});
