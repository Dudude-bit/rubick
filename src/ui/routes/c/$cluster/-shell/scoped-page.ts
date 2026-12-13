import { narrowingHelps, toKind } from "@/lib/resource-registry";

/** The cluster's own pages that read the window's namespaces, beside the lists of namespaced kinds. */
const SCOPED_PAGES = new Set([
  "",
  "events",
  "changes",
  "topology",
  "traffic",
  "audit",
  "cost",
  "helm",
]);

/**
 * Whether the page at `pathname` draws what the window's namespaces hold: the
 * Overview, Events, Changes, Topology, Traffic, Audit, Cost, Helm, integration
 * pages and namespaced lists. An object page names its own namespace.
 */
export function readsScope(pathname: string): boolean {
  const [, , page = "", ...rest] = pathname.split("/").filter(Boolean);
  if (page === "integrations") return rest.length === 1;
  if (rest.length > 0) return false;
  if (SCOPED_PAGES.has(page)) return true;
  const kind = toKind(page);
  return kind !== null && narrowingHelps(kind);
}
