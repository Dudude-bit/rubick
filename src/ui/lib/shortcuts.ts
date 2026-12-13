/**
 * Every key the app answers to, in one table.
 *
 * The overlay behind `?` draws this list, the central handler in
 * `useShortcuts` reads its chords from it, and `shortcuts.test.ts` walks the
 * source tree for `keydown` listeners and refuses any file that is not named
 * here. That last part is the point: a shortcut added in a component's own
 * listener used to be invisible to everything, and the overlay would have
 * quietly stopped being complete the first time somebody did that.
 */

import type { en } from "@/i18n/catalogue";
import { clusterLink, listLink, type AppLink } from "@/lib/links";
import { ResourceType } from "@/lib/resource-registry";

export type ShortcutSection =
  | "global"
  | "navigate"
  | "page"
  | "tabs"
  | "table"
  | "tree"
  | "logs"
  | "map";

export interface Shortcut {
  id: string;
  section: ShortcutSection;
  /** One entry per key pressed in turn: `["g", "p"]` is a chord. `mod` is ⌘ or Ctrl. */
  keys: string[];
  labelKey: keyof typeof en.shortcuts;
  /** Where a chord goes. Only the navigate section has one. */
  path?: AppLink;
  /** Which detail tab a page key opens. Only the page section has one. */
  tab?: string;
}

/** How long the second key of a chord may take. */
export const CHORD_MS = 1500;

/**
 * Two letters closer than this are typing, not a shortcut, and a letter key
 * waits this long before it acts. WebKitGTK delivers keys ahead of a click
 * it is still holding while the page is busy, so text typed into a field the
 * click had not focused yet arrived as page keys.
 */
export const TYPING_MS = 120;

/** A field pressed this recently means the letters are meant for it, wherever the focus went. */
export const FIELD_PRESS_MS = 1000;

/** The event the detail layout listens for: open this tab if the page has it. */
export const DETAIL_TAB_OPEN = "detail-tab-open";

export const SHORTCUTS: readonly Shortcut[] = [
  { id: "palette", section: "global", keys: ["mod+k"], labelKey: "palette" },
  { id: "settings", section: "global", keys: ["mod+,"], labelKey: "settings" },
  {
    id: "copyLink",
    section: "global",
    keys: ["mod+shift+c"],
    labelKey: "copyLink",
  },
  { id: "help", section: "global", keys: ["?", "F1"], labelKey: "help" },
  { id: "escape", section: "global", keys: ["esc"], labelKey: "escape" },
  // Claimed only on the screen that *is* the cluster list, which is why the
  // table names the file rather than the hook: the same component renders a
  // pane inside a resource page and deliberately leaves the key alone there.
  {
    id: "filterClusters",
    section: "global",
    keys: ["mod+f"],
    labelKey: "filterClusters",
  },
  // Advertised on screen where they work, and so owed a place here: the
  // overlay is titled "every key the app answers to", and the Files tab was
  // printing its own hint for a key this table had never heard of.
  {
    id: "downloadFile",
    section: "table",
    keys: ["mod+s"],
    labelKey: "downloadFile",
  },
  {
    id: "upADirectory",
    section: "table",
    keys: ["del"],
    labelKey: "upADirectory",
  },
  {
    id: "selectLogs",
    section: "logs",
    keys: ["mod+a"],
    labelKey: "selectLogs",
  },
  {
    id: "connectCluster",
    section: "global",
    keys: ["enter"],
    labelKey: "connectCluster",
  },
  {
    id: "scopeAnother",
    section: "global",
    keys: ["mod+enter"],
    labelKey: "scopeAnother",
  },

  {
    id: "goOverview",
    section: "navigate",
    keys: ["g", "o"],
    labelKey: "goOverview",
    path: clusterLink(),
  },
  {
    id: "goPods",
    section: "navigate",
    keys: ["g", "p"],
    labelKey: "goPods",
    path: listLink(ResourceType.Pod),
  },
  {
    id: "goDeployments",
    section: "navigate",
    keys: ["g", "d"],
    labelKey: "goDeployments",
    path: listLink(ResourceType.Deployment),
  },
  {
    id: "goServices",
    section: "navigate",
    keys: ["g", "s"],
    labelKey: "goServices",
    path: listLink(ResourceType.Service),
  },
  {
    id: "goIngresses",
    section: "navigate",
    keys: ["g", "i"],
    labelKey: "goIngresses",
    path: listLink(ResourceType.Ingress),
  },
  {
    id: "goNodes",
    section: "navigate",
    keys: ["g", "n"],
    labelKey: "goNodes",
    path: listLink(ResourceType.Node),
  },
  {
    id: "goEvents",
    section: "navigate",
    keys: ["g", "e"],
    labelKey: "goEvents",
    path: listLink(ResourceType.Event),
  },
  {
    id: "goJobs",
    section: "navigate",
    keys: ["g", "j"],
    labelKey: "goJobs",
    path: listLink(ResourceType.Job),
  },
  {
    id: "goConfigMaps",
    section: "navigate",
    keys: ["g", "c"],
    labelKey: "goConfigMaps",
    path: listLink(ResourceType.ConfigMap),
  },

  {
    id: "tabOverview",
    section: "page",
    keys: ["o"],
    labelKey: "tabOverview",
    tab: "overview",
  },
  {
    id: "tabLogs",
    section: "page",
    keys: ["l"],
    labelKey: "tabLogs",
    tab: "logs",
  },
  {
    id: "tabYaml",
    section: "page",
    keys: ["y"],
    labelKey: "tabYaml",
    tab: "yaml",
  },
  {
    id: "tabEvents",
    section: "page",
    keys: ["e"],
    labelKey: "tabEvents",
    tab: "events",
  },

  { id: "nextTab", section: "tabs", keys: ["ctrl+tab"], labelKey: "nextTab" },
  {
    id: "previousTab",
    section: "tabs",
    keys: ["ctrl+shift+tab"],
    labelKey: "previousTab",
  },
  { id: "newTab", section: "tabs", keys: ["mod+t"], labelKey: "newTab" },
  { id: "closeTab", section: "tabs", keys: ["mod+w"], labelKey: "closeTab" },
  { id: "goBack", section: "tabs", keys: ["alt+←"], labelKey: "goBack" },
  { id: "nthTab", section: "tabs", keys: ["mod+1…9"], labelKey: "nthTab" },

  {
    id: "rowMove",
    section: "table",
    keys: ["↑", "↓", "j", "k"],
    labelKey: "rowMove",
  },
  { id: "rowOpen", section: "table", keys: ["enter"], labelKey: "rowOpen" },
  {
    id: "rowControls",
    section: "table",
    keys: ["←", "→"],
    labelKey: "rowControls",
  },
  { id: "rowClear", section: "table", keys: ["esc"], labelKey: "rowClear" },
  { id: "rowFilter", section: "table", keys: ["/"], labelKey: "rowFilter" },

  { id: "mapFind", section: "map", keys: ["/"], labelKey: "mapFind" },
  { id: "mapOpen", section: "map", keys: ["enter"], labelKey: "mapOpen" },
  { id: "mapPeek", section: "map", keys: ["space"], labelKey: "mapPeek" },

  { id: "treeUp", section: "tree", keys: ["alt+↑"], labelKey: "treeUp" },
  { id: "treeDown", section: "tree", keys: ["alt+↓"], labelKey: "treeDown" },
  {
    id: "treeSiblings",
    section: "tree",
    keys: ["alt+shift+←", "alt+shift+→"],
    labelKey: "treeSiblings",
  },

  {
    id: "soloContainer",
    section: "logs",
    keys: ["1…9"],
    labelKey: "soloContainer",
  },
  {
    id: "allContainers",
    section: "logs",
    keys: ["0"],
    labelKey: "allContainers",
  },
];

export const SECTIONS: readonly ShortcutSection[] = [
  "global",
  "navigate",
  "page",
  "tabs",
  "table",
  "tree",
  "logs",
  "map",
];

/**
 * Every file allowed to own a `keydown` listener, with what it owns.
 *
 * The test reads this and the tree. A new listener anywhere else fails it,
 * which is how the overlay stays complete without anyone remembering to
 * update it.
 */
export const KEYDOWN_SITES: Readonly<Record<string, string>> = {
  "src/ui/routes/c/$cluster/-shell/useShortcuts.ts":
    "the central handler: ?, g-chords, page keys, alt+left for Back",
  "src/ui/lib/select-all-guard.ts":
    "not a shortcut: mod+a outside a field, an editor or a region with its own select-all selects nothing",
  "src/ui/routes/c/$cluster/-shell/CommandPalette.tsx": "mod+k",
  "src/ui/components/settings/SettingsOverlay.tsx": "mod+,",
  "src/ui/routes/c/$cluster/-shell/useCopyLink.ts": "mod+shift+c",
  "src/ui/routes/c/$cluster/-shell/useScopeTabs.ts":
    "ctrl+tab, mod+t, mod+w, mod+1..9",
  "src/ui/routes/c/$cluster/-logs/LogViewer.tsx": "0..9 solo a container",
  "src/ui/components/cluster/ClusterList.tsx":
    "mod+f focuses the cluster filter, on the front door only",
  "src/ui/routes/c/$cluster/-shell/ScopeTabs.tsx":
    "not a shortcut: arrows, Home and End walk the tab bar, which takes one tab stop; mod+click and mod+Enter add a namespace instead of replacing it",
  "src/ui/routes/c/$cluster/-logs/LogList.tsx":
    "mod+a selects the rendered window, not the whole buffer",
  "src/ui/routes/c/$cluster/(workloads)/pods/-components/FilesTab.tsx":
    "mod+s downloads, Backspace goes up",
  "src/ui/routes/c/$cluster/-object/ownership-keys.ts":
    "alt+up, alt+down and alt+shift+arrows move along ownership on an object's page",
  "src/ui/lib/focus-modality.ts":
    "not a shortcut: notices the reader is on the keyboard, so focus rings show, and wraps Tab inside the window",
  "src/ui/lib/window-activity.ts":
    "not a shortcut: notices that the reader is here",
  "src/ui/routes/c/$cluster/-peek/peek-escape.ts":
    "esc closes the open peek ahead of the row or filter under it",
  "src/ui/lib/stall-watch.ts":
    "not a shortcut: remembers the last key for the Why slow sheet",
  "src/ui/components/object/DetailTabs.tsx":
    "not a shortcut: bare arrows, Home and End walk the tab strip; a chord passes through",
  "src/ui/lib/native-menu.ts":
    "Menu and shift+F10 open the focused control's context menu",
  "src/ui/routes/c/$cluster/-shell/Sidebar.tsx":
    "not a shortcut: arrows, Home and End walk the sidebar's rows, which take one tab stop",
  "src/ui/components/ui/data-table.tsx":
    "not a shortcut: bare left and right walk the focused row's links; a chord passes through",
  "src/ui/routes/c/$cluster/-overview/health.tsx":
    "not a shortcut: a bare down arrow with nothing focused enters the Overview's problem rows, and up and down walk them",
  "src/ui/routes/c/$cluster/-topology/Topology.tsx":
    "/ goes to the map's search",
};

export function chordsOf(): Shortcut[] {
  return SHORTCUTS.filter((entry) => entry.section === "navigate");
}

export function pageKeysOf(): Shortcut[] {
  return SHORTCUTS.filter((entry) => entry.section === "page");
}
