import { lazy, Suspense, useEffect, useState, type ReactNode } from "react";
import { Menu, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import { Sidebar } from "./Sidebar";
import { PageArea } from "./PageArea";
import { ScopeTabs } from "./ScopeTabs";
import { StatusBar } from "./StatusBar";
import { CommandPalette } from "./CommandPalette";
import { PeekPanel } from "../-peek/PeekPanel";
import { PeekHost, usePeekDock } from "../-peek/peek-dock";
import { useViewportWidth } from "../-peek/peek-width";
import { useYamlEditorStore } from "@/stores/yamlEditorStore";
import { useScopeTabStore } from "@/stores/scopeTabStore";
import { PageSkeleton } from "@/components/ui/skeleton";
import { useScopeTabs } from "./useScopeTabs";
import { useCopyLink } from "./useCopyLink";
import { useShortcuts } from "./useShortcuts";
import { ShortcutsOverlay } from "./ShortcutsOverlay";
import { WhatsNew } from "./WhatsNew";
import { useClusterForwards } from "@/hooks/useClusterForwards";
import { usePrefetchCoreLists } from "./usePrefetchCoreLists";
import { useRefusedScope } from "./useRefusedScope";
import { useScopeMissing } from "@/hooks/useScopeMissing";
import { useScopeFromAddress } from "./useScopeFromAddress";
import { useCritical } from "@/hooks/useCritical";
import { useT } from "@/i18n/useT";
import { useWindowCluster } from "./useWindowCluster";
import { holdTitlesOnResize } from "@/lib/hold-titles";
import {
  useFollowedOverview,
  useScopedOverview,
} from "@/hooks/useClusterOverview";

// Loaded on first use: it carries the YAML parser and the diff view, which
// nothing needs until an object is opened for editing.
const YamlEditorDialog = lazy(() =>
  import("../-yaml/YamlEditorDialog").then((m) => ({
    default: m.YamlEditorDialog,
  }))
);

/** Mounted from the first open on, so later ones do not wait for the chunk. */
function EditorWhenOpened() {
  const open = useYamlEditorStore((state) => state.open);
  const [opened, setOpened] = useState(open);
  if (open && !opened) setOpened(true);
  if (!opened) return null;
  return (
    <Suspense fallback={null}>
      <YamlEditorDialog />
    </Suspense>
  );
}

function Navigation({
  children,
  color,
}: {
  children: ReactNode;
  color: string;
}) {
  const t = useT();
  const active = useScopeTabStore((s) => s.activeId);
  const [openedOn, setOpenedOn] = useState<string | null>(null);
  if (openedOn !== null && openedOn !== active) setOpenedOn(null);
  const title = t("action", "paletteNavigation");
  return (
    <Sheet
      open={openedOn === active}
      onOpenChange={(open) => setOpenedOn(open ? active : null)}
    >
      <SheetTrigger asChild>
        <Button size="icon" variant="ghost" aria-label={title}>
          <Menu className="size-4" aria-hidden />
        </Button>
      </SheetTrigger>
      <SheetContent
        side="left"
        aria-describedby={undefined}
        style={{ "--cluster": color } as React.CSSProperties}
        className="flex w-52 flex-col gap-0 p-0 [&>aside]:min-h-0 [&>aside]:flex-1 [&>aside]:border-0"
        onClick={(event) => {
          if (
            (event.target as Element).closest(
              "a[href],button[aria-haspopup=dialog]"
            )
          )
            setOpenedOn(null);
        }}
      >
        <SheetTitle className="border-b border-hair px-3 py-3 text-xs">
          {title}
        </SheetTitle>
        {children}
      </SheetContent>
    </Sheet>
  );
}

export function Layout({
  lost,
}: {
  /**
   * The page of a tab whose cluster the kubeconfig no longer lists. The
   * sidebar and the status bar are a cluster's and stand down; the strip and
   * the palette are the window's, and the way to another tab or cluster.
   */
  lost?: ReactNode;
} = {}) {
  const t = useT();
  const { context: currentContext, color } = useWindowCluster();
  const { critical } = useCritical();
  const dock = usePeekDock();
  const [peekHost, setPeekHost] = useState<HTMLElement | null>(null);
  useScopeTabs();
  useCopyLink();
  useShortcuts();
  // Opens the tunnels this cluster asked to have up. Only the ones marked
  // for it — everything else waits to be pressed in the rail.
  useClusterForwards();
  // Warms the three lists every session opens, so their pages open from
  // cache instead of spending their first second asking.
  usePrefetchCoreLists();
  useRefusedScope();
  useScopeFromAddress();
  useFollowedOverview(useScopedOverview().data);
  // Asked once for the shell: the page, the rail and the strip say it alike.
  const missing = useScopeMissing();
  const compact = useViewportWidth() < 576;
  const sidebar = !lost && <Sidebar missing={missing} compact={compact} />;
  useEffect(holdTitlesOnResize, []);

  return (
    <div
      className="flex h-window flex-col overflow-hidden bg-canvas text-fg-mid"
      // The cluster's colour is a runtime value, so it rides a custom
      // property on the shell and every consumer reads `--cluster`
      // instead of being handed a colour prop.
      style={
        {
          "--cluster": color,
        } as React.CSSProperties
      }
    >
      {/* 2px along the top edge: unmissable in peripheral vision, zero
          competition with the content below it. Critical infrastructure
          gets a band with words instead: the colour alone is what the
          reader has stopped seeing by the time it matters. */}
      {critical && currentContext ? (
        <div
          data-window-cluster="accent"
          role="status"
          className="flex h-5 flex-none items-center justify-center gap-2 bg-err px-3 font-mono text-caption font-semibold uppercase tracking-[0.08em] text-canvas"
        >
          <TriangleAlert className="h-3 w-3" aria-hidden="true" />
          {t("cluster", "criticalStripe", { context: currentContext })}
        </div>
      ) : (
        <div
          data-window-cluster="accent"
          className="h-0.5 flex-none bg-(--cluster)"
        />
      )}
      <a
        href="#main-content"
        onClick={(event) => {
          event.preventDefault();
          document.getElementById("main-content")?.focus();
        }}
        // In the flow, not over it: while focused it is a strip above the
        // window's rows, so it covers nothing a reader needs.
        className="sr-only flex-none focus:not-sr-only focus:flex focus:h-7 focus:items-center focus:border-b focus:border-hair focus:bg-raise focus:px-3 focus:text-xs focus:text-fg focus:outline-hidden focus:ring-1 focus:ring-inset focus:ring-info"
      >
        {t("action", "skipToContent")}
      </a>
      <div className="flex flex-1 overflow-hidden">
        {!compact && sidebar}
        <div className="flex flex-1 flex-col overflow-hidden">
          <ScopeTabs>
            {compact && sidebar && (
              <Navigation color={color}>{sidebar}</Navigation>
            )}
          </ScopeTabs>
          <div
            ref={setPeekHost}
            className="relative flex min-h-0 flex-1 flex-col overflow-hidden"
          >
            <main
              id="main-content"
              tabIndex={-1}
              className="flex-1 outline-hidden overflow-auto scrollbar-lane [scrollbar-gutter:stable] pb-4 pl-4 pr-2"
              style={dock}
            >
              {/* `h-full` is what lets a page opt out of the page scroll: a page
                that sizes itself to this box exactly fills it and this
                container never gets anything to scroll. Pages taller than it
                overflow as before. The top gap is here, not on the scroller:
                a sticky tab bar sticks below a scroller's padding, and the
                page showed through the strip above it. */}
              <div className="h-full pt-4">
                {lost ?? (
                  <Suspense fallback={<PageSkeleton className="p-0" />}>
                    <PageArea missing={missing} />
                  </Suspense>
                )}
              </div>
            </main>
          </div>
          {!lost && <StatusBar missing={missing} />}
        </div>
      </div>
      <CommandPalette />
      <ShortcutsOverlay />
      <EditorWhenOpened />
      <WhatsNew />
      {/* Outside the outlet: one instance, and it survives the route change
          that `Open full page` performs. */}
      <PeekHost.Provider value={peekHost}>
        <PeekPanel />
      </PeekHost.Provider>
    </div>
  );
}
