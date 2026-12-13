import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { useQuery } from "@tanstack/react-query";
import { useVirtualizer } from "@tanstack/react-virtual";
import { pickSavePath } from "@/lib/host";
import {
  ArrowUpDown,
  Download,
  File,
  FileSymlink,
  Folder,
  HardDrive,
  House,
  SearchX,
  Square,
} from "lucide-react";

import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Reading as ReadingLine } from "@/components/ui/states";
import { Unknown } from "@/components/ui/unknown";
import { TableSkeleton } from "@/components/ui/skeleton";
import { ReasonTip } from "@/components/object/detail-blocks";
import { useToast } from "@/components/ui/use-toast";
import { useCopyToClipboard } from "@/hooks/useCopyToClipboard";
import { useNow, useNowTenths } from "@/hooks/useNow";
import { commands } from "@/lib/commands";
import { currentConnection } from "@/lib/refusals";
import { queryKeys } from "@/lib/query-keys";
import {
  DOWNLOAD_CONFIRM_BYTES,
  DOWNLOAD_MAX_BYTES,
  PREVIEW_MAX_BYTES,
  crumbs,
  declaredMounts,
  joinPath,
  matches,
  modeText,
  mountDir,
  mountFor,
  startPath,
  parentOf,
  sortEntries,
  type FileEntry,
  type SortKey,
  volumeSources,
} from "@/lib/container-files";
import { formatBytes } from "@/lib/k8s-quantity";
import { formatShortcut } from "@/lib/platform";
import { cn, formatDecimal, formatSince, formatWhen } from "@/lib/utils";
import type { PodInfo, PodVolumeInfo, Via } from "@/generated/types";
import { offeredContainers } from "@/lib/container-sequence";
import { useT } from "@/i18n/useT";
import { useContainerFiles, type ListingState } from "./useContainerFiles";
import { toastError } from "@/lib/toast-error";
import { shownPath } from "@/lib/hide-paths";
import { TONE_TEXT } from "@/lib/tone";

const ROW_PX = 26;

/**
 * The key of the ".." row. A NUL, because that and `/` are the only bytes a
 * filename cannot hold — a plain `"up"` collided with a directory that had a
 * file called `up` in it, and React drew one of the two rows.
 */
const UP_ROW_KEY = "\u0000up";

/** One array, so an idle tab's memo is not invalidated by a fresh `[]`. */
const NO_ENTRIES: FileEntry[] = [];

/**
 * A debug container read through, and the container whose root it shows:
 * the one it was pointed at, whatever the tab had open when it was started.
 */
export interface ReadThrough {
  via: Via;
  of: string;
}

export interface FilesTabProps {
  pod: PodInfo;
  /** Reading through a debug container the page started for this tab. */
  through: ReadThrough | null;
  onDebug: (container: string) => void;
  onStopVia: () => void;
  /** Why the cluster will not add a debug container for this user. */
  debugDenied?: string;
}

/**
 * The files of one container, read and never written.
 *
 * One list, not a tree: every level is one exec. The rows carry the mount
 * they come from, because the pod already says so. Every way the read can
 * end is a different sentence, and none of them is an empty list.
 */
export function FilesTab({
  pod,
  through,
  onDebug,
  onStopVia,
  debugDenied,
}: FilesTabProps) {
  const t = useT();
  // offeredContainers, not pod.containers: every other pod surface counts
  // the init containers too, and a sidecar that only exists as an
  // initContainer was simply missing from the strip here — but *run* order
  // then put the mesh proxy first, and the tab opened on it rather than on
  // the container the reader came to look at. The Shell tab asks the same
  // question and gets the same order.
  const containers = offeredContainers(pod);
  // The container being read, and the run of it the reader asked to read. A
  // restart makes the name a different container; the old rows stay, with a
  // banner, and nothing is read in the new one until asked.
  const via = through?.via ?? null;
  const [reading, setReading] = useState(() => {
    const first = through
      ? containers.find((c) => c.name === through.of)
      : (containers.find((c) => c.state.type === "running") ?? containers[0]);
    return {
      container: first?.name ?? "",
      restarts: first?.restartCount ?? 0,
    };
  });
  const containerName = reading.container;
  const container = containers.find((c) => c.name === containerName) ?? null;
  const [sort, setSort] = useState<{ key: SortKey; descending: boolean }>({
    key: "name",
    descending: false,
  });
  const [filter, setFilter] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [mountsOnly, setMountsOnly] = useState(false);

  const life = `${pod.uid}:${containerName}:${reading.restarts}`;
  const restarts = container?.restartCount ?? 0;
  const restartedSinceRead = reading.restarts !== restarts;
  // Every click that reads asks of the container that is there now.
  const readNow = useCallback(
    () => setReading({ container: containerName, restarts }),
    [containerName, restarts]
  );
  const running = via !== null || container?.state.type === "running";

  // Where the container's own processes start is where its files make
  // sense; the first mount is usually the injected token directory.
  const asksWorkingDir =
    running && via === null && container !== null && !restartedSinceRead;
  const workingDir = useQuery({
    queryKey: queryKeys.containerWorkingDir(
      pod.namespace,
      pod.uid,
      containerName
    ),
    queryFn: () =>
      commands.containerWorkingDir(pod.name, pod.namespace, containerName),
    enabled: asksWorkingDir,
    staleTime: Infinity,
    retry: false,
  });
  const start =
    asksWorkingDir && workingDir.isPending
      ? null
      : startPath(pod.volumes, containerName, workingDir.data ?? null);
  const [picked, setPicked] = useState<{
    container: string;
    path: string;
  } | null>(null);
  const path = picked?.container === containerName ? picked.path : start;
  const setPath = useCallback(
    (next: string) => {
      setPicked({ container: containerName, path: next });
      readNow();
    },
    [containerName, readNow]
  );
  const mounts = declaredMounts(pod.volumes, containerName);

  const target = useMemo(
    () =>
      container && running && !mountsOnly && path !== null
        ? {
            pod: pod.name,
            namespace: pod.namespace,
            container: container.name,
            path,
            via,
            life,
          }
        : null,
    [container, running, mountsOnly, pod.name, pod.namespace, path, via, life]
  );
  const { state, stop, reload } = useContainerFiles(target, restartedSinceRead);

  // Until this container has answered once, the tab has no path, columns or
  // names to show; a later directory keeps the bar it already earned.
  const scope = `${life}:${via?.container ?? ""}`;
  const [answeredIn, setAnsweredIn] = useState<string | null>(null);
  const answered =
    state.phase === "done" ||
    state.phase === "failed" ||
    (state.phase === "reading" && state.entries.length > 0);
  if (answered && answeredIn !== scope) setAnsweredIn(scope);
  const beforeAnswer =
    state.phase === "reading" && !answered && answeredIn !== scope;

  // Two stages, and in this order. Sorting the filtered list meant every
  // keystroke re-sorted up to MAX_ENTRIES rows, and every 100 ms batch
  // re-filtered them; and the memo watched the whole `state`, so a phase
  // change with the same rows did the work again. Filtering preserves order,
  // so a keystroke is now a walk and no sort at all.
  const entries = state.phase === "idle" ? NO_ENTRIES : state.entries;
  const filterLabel =
    state.phase === "reading"
      ? t("files", "filterNamesReading")
      : t("files", "filterNames", { n: entries.length });
  const sorted = useMemo(
    () => sortEntries(entries, sort.key, sort.descending),
    [entries, sort]
  );
  const rows = useMemo(
    () => (filter ? sorted.filter((e) => matches(e, filter)) : sorted),
    [sorted, filter]
  );
  const narrowing = filter.trim() !== "";
  const filterRef = useRef<HTMLInputElement>(null);
  const clearFilter = () => {
    setFilter("");
    filterRef.current?.focus();
  };

  // The preview execs into the container, and every selection is one exec.
  // Holding ArrowDown down a directory opened one session per keypress, all
  // but the last of them for a row nobody looked at.
  const previewed = useDebounced(selected, 200);
  const selectedEntry = rows.find((r) => r.name === selected) ?? null;
  const previewEntry =
    previewed === selected && !restartedSinceRead ? selectedEntry : null;

  const open = useCallback(
    (entry: FileEntry) => {
      if (path === null) return;
      if (entry.kind === "dir") {
        setPath(joinPath(path, entry.name));
        setSelected(null);
        setFilter("");
      } else {
        setSelected(entry.name);
      }
    },
    [path, setPath]
  );
  const up = useCallback(() => {
    if (path === null) return;
    setPath(parentOf(path));
    setSelected(null);
    setFilter("");
  }, [path, setPath]);

  const { toast } = useToast();
  const downloadKey =
    selectedEntry && selectedEntry.kind !== "dir" && !restartedSinceRead
      ? JSON.stringify([
          life,
          via,
          path,
          selectedEntry.name,
          selectedEntry.size,
        ])
      : null;
  const [bigDownload, setBigDownload] = useState<string | null>(null);
  if (bigDownload !== null && bigDownload !== downloadKey) setBigDownload(null);
  const activeDownload = useRef<string | null>(null);
  useEffect(() => {
    activeDownload.current = downloadKey;
    return () => {
      activeDownload.current = null;
    };
  }, [downloadKey]);
  const [downloading, setDownloading] = useState<string | null>(null);
  const downloadingRef = useRef(false);
  const download = useCallback(
    async (confirmed = false) => {
      if (!selectedEntry || !container || path === null || !downloadKey) return;
      if (downloadingRef.current) return;
      // The button is disabled past the cap; ⌘S reached the same command with
      // nothing in its way, and the reader got a refusal from the backend
      // instead of the sentence the button's tooltip had been showing.
      if (selectedEntry.size > DOWNLOAD_MAX_BYTES) {
        toast({
          title: t("files", "downloadFailed", { name: selectedEntry.name }),
          description: t("files", "tooBigToDownload", {
            cap: formatBytes(DOWNLOAD_MAX_BYTES, { decimals: 0 }),
          }),
          variant: "destructive",
        });
        return;
      }
      if (selectedEntry.size > DOWNLOAD_CONFIRM_BYTES && !confirmed) {
        setBigDownload(downloadKey);
        return;
      }
      downloadingRef.current = true;
      setDownloading(downloadKey);
      const connection = currentConnection();
      try {
        const destination = await pickSavePath({
          defaultPath: selectedEntry.name,
        });
        if (
          !destination ||
          activeDownload.current !== downloadKey ||
          connection !== currentConnection()
        )
          return;
        const result = await commands.downloadContainerFile(
          pod.name,
          pod.namespace,
          container.name,
          joinPath(path, selectedEntry.name),
          via,
          destination
        );
        if (result.state === "noTools" || result.state === "failed") {
          toast({
            title: t("files", "downloadFailed", { name: selectedEntry.name }),
            description:
              result.state === "noTools"
                ? t("files", "noCatInImage")
                : result.message,
            variant: "destructive",
          });
        } else {
          toast({
            title: t("files", "downloaded", { name: selectedEntry.name }),
            description:
              result.state === "written"
                ? `${shownPath(destination)} · ${formatBytes(result.bytes)}`
                : shownPath(destination),
          });
        }
      } catch (error) {
        toastError(
          t("files", "downloadFailed", { name: selectedEntry.name }),
          error
        );
      } finally {
        downloadingRef.current = false;
        setDownloading(null);
      }
    },
    [
      selectedEntry,
      downloadKey,
      container,
      pod.name,
      pod.namespace,
      path,
      via,
      toast,
      t,
    ]
  );

  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const index = rows.findIndex((r) => r.name === selected);
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setSelected(rows[Math.min(rows.length - 1, index + 1)]?.name ?? null);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setSelected(rows[Math.max(0, index - 1)]?.name ?? null);
    } else if (event.key === "Enter" && selectedEntry) {
      event.preventDefault();
      open(selectedEntry);
    } else if (event.key === "Backspace" && filter === "") {
      event.preventDefault();
      up();
    } else if (
      (event.metaKey || event.ctrlKey) &&
      event.key.toLowerCase() === "s"
    ) {
      event.preventDefault();
      void download();
    }
  };

  if (!container) {
    return (
      <p className="p-3 text-xs text-fg-mut">{t("files", "noContainers")}</p>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <ConfirmDialog
        open={bigDownload !== null && bigDownload === downloadKey}
        onOpenChange={(open) => {
          if (!open) setBigDownload(null);
        }}
        title={t("files", "bigDownloadTitle", {
          name: selectedEntry?.name ?? "",
          size: formatBytes(selectedEntry?.size ?? 0),
        })}
        description={t("files", "bigDownloadBody")}
        confirmLabel={t("action", "download")}
        onConfirm={() => void download(true)}
      />
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-hair px-3 py-2 text-caption">
        <span
          className="flex items-center gap-0.5"
          role="tablist"
          aria-label={t("columns", "containers")}
        >
          {containers.map((c) => (
            <button
              key={c.name}
              type="button"
              role="tab"
              aria-selected={c.name === containerName}
              // While a debug container is the way in, the bytes come from
              // its /proc/1/root — one specific container. Switching used to
              // change only the label, so the rows of one container were
              // shown under another's name.
              disabled={via !== null && c.name !== containerName}
              title={
                via !== null && c.name !== containerName
                  ? t("files", "cannotSwitchViaDebug")
                  : undefined
              }
              onClick={() => {
                setReading({ container: c.name, restarts: c.restartCount });
                setSelected(null);
                setMountsOnly(false);
              }}
              className={cn(
                "rounded px-1.5 py-0.5 font-mono",
                c.name === containerName
                  ? "bg-sel text-fg"
                  : via !== null
                    ? "cursor-not-allowed text-fg-fnt"
                    : "text-fg-mut hover:bg-hover hover:text-fg"
              )}
            >
              {c.name}
              {c.state.type !== "running" && (
                <span className="ml-1 text-fg-fnt">· {c.state.type}</span>
              )}
            </button>
          ))}
        </span>
        <Status state={state} onStop={stop} />
        {narrowing && state.phase !== "idle" && (
          <span data-testid="files-shown" className="text-fg-mut">
            {t("files", "shownOf", { shown: rows.length, n: entries.length })}
          </span>
        )}
      </div>

      {via && (
        <Notice tone="warn">
          {t("files", "viaDebug", {
            debug: via.container,
            root: via.root,
            container: container.name,
          })}{" "}
          <button
            type="button"
            onClick={onStopVia}
            className="text-info hover:underline"
          >
            {t("files", "stopVia")}
          </button>
        </Notice>
      )}
      {restartedSinceRead && target !== null && (
        <Notice tone="warn">
          {/* A tab opened between runs, or restarted before its read
              answered, has no listing for the restart to be "since". */}
          {t(
            "files",
            answeredIn === scope ? "restartedSince" : "restartedUnlisted",
            { container: container.name, restarts: container.restartCount }
          )}{" "}
          <button
            type="button"
            onClick={readNow}
            className="text-info hover:underline"
          >
            {t("files", "readNewContainer")}
          </button>
        </Notice>
      )}

      {target !== null && !beforeAnswer && (
        <div className="flex flex-wrap items-center gap-1 border-b border-hair px-3 py-1.5 font-mono text-caption">
          {crumbs(target.path).map((crumb, i) => (
            <span
              key={crumb.path}
              data-testid="files-crumb"
              className="flex items-center gap-1"
            >
              {i > 1 && <span className="text-fg-fnt">/</span>}
              <button
                type="button"
                onClick={() => {
                  setPath(crumb.path);
                  setSelected(null);
                  setFilter("");
                }}
                className={cn(
                  "rounded px-1 hover:bg-hover",
                  crumb.path === path ? "text-fg" : "text-fg-mut"
                )}
              >
                {crumb.name === "/" ? "/" : crumb.name}
              </button>
            </span>
          ))}
          <Places
            container={containerName}
            workingDir={workingDir.data ?? null}
            mounts={mounts}
            path={path}
            onGo={(next) => {
              setPath(next);
              setSelected(null);
              setFilter("");
            }}
          />
          {(entries.length > 0 || state.phase === "reading") && (
            <Input
              ref={filterRef}
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              aria-label={filterLabel}
              placeholder={filterLabel}
              className="ml-auto w-48"
            />
          )}
        </div>
      )}

      {!running && !mountsOnly ? (
        <NotRunning
          container={container.name}
          state={container.state.type}
          onDebug={onDebug}
          debugDenied={debugDenied}
          onMounts={() => setMountsOnly(true)}
        />
      ) : mountsOnly ? (
        <MountsOnly
          pod={pod}
          container={container.name}
          onBack={() => setMountsOnly(false)}
        />
      ) : path === null ? (
        <ReadingLine className="px-3 py-6">
          {t("files", "findingWorkingDir", { container: container.name })}
        </ReadingLine>
      ) : beforeAnswer ? (
        <div
          data-testid="files-loading"
          aria-busy
          aria-label={t("files", "listingOf", { path })}
          className="px-3 py-2"
        >
          <TableSkeleton
            widths={[260, 100, 80, 90]}
            rows={8}
            showSearch={false}
            compact
          />
        </div>
      ) : state.phase === "idle" ? null : state.phase === "failed" ? (
        <Failure
          state={state}
          container={container.name}
          image={container.image}
          path={path}
          onDebug={onDebug}
          debugDenied={debugDenied}
          onMounts={() => setMountsOnly(true)}
          onRetry={() => {
            readNow();
            reload();
          }}
        />
      ) : (
        <div className="flex min-h-0 flex-1">
          <div
            className="flex min-h-0 flex-1 flex-col outline-none"
            tabIndex={0}
            onKeyDown={onKey}
            role="grid"
            aria-label={t("files", "listingOf", { path })}
          >
            <div className="grid grid-cols-[minmax(0,1fr)_100px_80px_90px] gap-x-3 border-b border-hair px-3 py-1 text-caption text-fg-fnt">
              <SortHead
                k="name"
                sort={sort}
                onSort={setSort}
                label={t("columns", "name")}
              />
              <span>{t("files", "mode")}</span>
              <SortHead
                k="size"
                sort={sort}
                onSort={setSort}
                label={t("files", "size")}
                right
              />
              <SortHead
                k="modified"
                sort={sort}
                onSort={setSort}
                label={t("files", "modified")}
                right
              />
            </div>
            {state.phase === "done" && state.entries.length === 0 ? (
              // "This directory is empty" is a claim about a read that
              // finished and saw everything. A read the reader cut short,
              // and a read whose every line the parser refused, are two
              // other answers — and neither is "there is nothing here".
              state.stopped ? (
                <Sentence>{t("files", "stoppedBeforeAnything")}</Sentence>
              ) : state.lost ? (
                <Sentence>
                  {t("files", "nothingArrived", { n: state.lost })}
                </Sentence>
              ) : state.unreadable ? (
                <Sentence>
                  {t("files", "nothingReadable", { n: state.unreadable })}
                </Sentence>
              ) : (
                <Sentence>{t("files", "emptyDirectory", { path })}</Sentence>
              )
            ) : (
              <Rows
                rows={rows}
                path={path}
                pod={pod}
                container={container.name}
                selected={selected}
                onSelect={setSelected}
                onOpen={open}
                canGoUp={path !== "/"}
                onUp={up}
                after={
                  narrowing &&
                  rows.length === 0 &&
                  entries.length > 0 && (
                    <NoMatch
                      filter={filter.trim()}
                      reading={state.phase === "reading"}
                      onClear={clearFilter}
                    />
                  )
                }
              />
            )}
            <p className="border-t border-hair px-3 py-1 text-micro text-fg-fnt">
              {t("files", "keys", { download: formatShortcut("mod+s") })}
            </p>
          </div>
          {previewEntry && previewEntry.kind !== "dir" && (
            <Preview
              pod={pod}
              container={container.name}
              path={joinPath(path, previewEntry.name)}
              entry={previewEntry}
              life={life}
              via={via}
              onDownload={() => void download()}
              downloadState={
                downloading === null
                  ? "idle"
                  : downloading === downloadKey
                    ? "saving"
                    : "other"
              }
            />
          )}
        </div>
      )}
    </div>
  );
}

/**
 * `value`, once it has stopped changing for `ms`. Its own timer rather than
 * a shared clock: it is following a person's finger on the arrow keys, and
 * the point is the pause between presses.
 */
function useDebounced<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(id);
  }, [value, ms]);
  return settled;
}

/** A filter that hides every name says so, with the way back. */
function NoMatch({
  filter,
  reading,
  onClear,
}: {
  filter: string;
  reading: boolean;
  onClear: () => void;
}) {
  const t = useT();
  return (
    <p
      role="status"
      className="flex items-center gap-2 px-3 py-3 text-xs text-fg-mut"
    >
      <SearchX className="h-3.5 w-3.5 flex-none text-fg-fnt" aria-hidden />
      {t("files", reading ? "noNameMatchesYet" : "noNameMatches", { filter })}
      <button
        type="button"
        onClick={onClear}
        className="text-info hover:underline focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-info"
      >
        {t("files", "clearFilter")}
      </button>
    </p>
  );
}

function Sentence({ children }: { children: React.ReactNode }) {
  return <p className="px-3 py-6 text-xs text-fg-mut">{children}</p>;
}

function Notice({
  tone,
  children,
}: {
  tone: "warn" | "err";
  children: React.ReactNode;
}) {
  return (
    <p
      role="status"
      className={cn(
        "border-b border-hair px-3 py-1.5 text-caption",
        TONE_TEXT[tone]
      )}
    >
      {children}
    </p>
  );
}

function Reading({
  entries,
  startedAt,
  onStop,
}: {
  entries: number;
  startedAt: number;
  onStop: () => void;
}) {
  const t = useT();
  // Ten times a second, and only while its surface is on screen.
  const now = useNowTenths();
  // A listing whose start nobody recorded is timed by nobody: the sentence
  // without the seconds, rather than a confident "0.0 s".
  const seconds =
    startedAt === 0
      ? null
      : formatDecimal(Math.max(0, now - startedAt) / 1000, 1);
  return (
    <span className="flex items-center gap-2 text-fg-fnt">
      {seconds === null
        ? t("files", "readingSoFarUntimed", { n: entries })
        : t("files", "readingSoFar", { n: entries, seconds })}
      <button
        type="button"
        onClick={onStop}
        className="flex items-center gap-1 rounded px-1.5 py-0.5 text-fg-mut hover:bg-hover hover:text-fg"
      >
        <Square className="h-3 w-3" />
        {t("action", "stop")}
      </button>
    </span>
  );
}

function Status({
  state,
  onStop,
}: {
  state: ListingState;
  onStop: () => void;
}) {
  const t = useT();
  if (state.phase === "idle") return null;
  if (state.phase === "reading") {
    return (
      <Reading
        entries={state.entries.length}
        startedAt={state.startedAt}
        onStop={onStop}
      />
    );
  }
  if (state.phase === "done") {
    return (
      <span className="text-fg-fnt">
        {/* Which rung answered and how long it took are two more things the
         *  reader can be told or not told. Cut short before the backend
         *  said, the sentence is the one without them. */}
        {state.with === null || state.elapsedMs === null
          ? t("files", "stoppedUntimed", { n: state.entries.length })
          : t("files", state.stopped ? "stoppedAfter" : "readVia", {
              how: t(
                "files",
                state.with === "gnuFind" ? "gnuFind" : "busyboxStat"
              ),
              n: state.entries.length,
              seconds: formatDecimal(state.elapsedMs / 1000, 1),
            })}
        {/* The count is what was seen, and says so when that is not the
         *  whole: cut off at the row cap, or with lines nobody could read. */}
        {state.partial && !state.stopped && (
          <span className="ml-1 text-warn">
            {t("files", "cappedAt", { n: state.entries.length })}
          </span>
        )}
        {state.unreadable !== null && state.unreadable > 0 && (
          <span className="ml-1 text-warn">
            {t("files", "unreadableLines", { n: state.unreadable })}
          </span>
        )}
        {state.lost !== null && state.lost > 0 && (
          <span className="ml-1 text-warn">
            {t("files", "lostOnTheWay", { n: state.lost })}
          </span>
        )}
      </span>
    );
  }
  return null;
}

function SortHead({
  k,
  sort,
  onSort,
  label,
  right = false,
}: {
  k: SortKey;
  sort: { key: SortKey; descending: boolean };
  onSort: (next: { key: SortKey; descending: boolean }) => void;
  label: string;
  right?: boolean;
}) {
  const active = sort.key === k;
  return (
    <button
      type="button"
      onClick={() =>
        onSort({ key: k, descending: active ? !sort.descending : k !== "name" })
      }
      className={cn(
        "flex items-center gap-1 hover:text-fg",
        right && "justify-end",
        active && "text-fg"
      )}
    >
      {label}
      {active && <ArrowUpDown className="h-3 w-3" />}
    </button>
  );
}

function Rows({
  rows,
  path,
  pod,
  container,
  selected,
  onSelect,
  onOpen,
  canGoUp,
  onUp,
  after,
}: {
  rows: FileEntry[];
  path: string;
  pod: PodInfo;
  container: string;
  selected: string | null;
  onSelect: (name: string) => void;
  onOpen: (entry: FileEntry) => void;
  canGoUp: boolean;
  onUp: () => void;
  after?: React.ReactNode;
}) {
  const t = useT();
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const count = rows.length + (canGoUp ? 1 : 0);
  // oxlint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer({
    count,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_PX,
    overscan: 20,
    // A size before the first measurement: without one a test's jsdom, which
    // measures every box as zero, draws no rows at all.
    initialRect: { width: 800, height: 600 },
  });
  const now = useNow();

  // Scroll to the selection when the *selection* moves. With `rows` in the
  // deps this re-fired on every streamed batch, so a reader scrolling
  // through a directory that was still arriving was yanked back to their
  // selected row ten times a second. `rows` is read, not watched.
  const latestRows = useRef(rows);
  latestRows.current = rows;
  useEffect(() => {
    const index = latestRows.current.findIndex((r) => r.name === selected);
    if (index >= 0) virtualizer.scrollToIndex(index + (canGoUp ? 1 : 0));
  }, [selected, canGoUp, virtualizer]);

  return (
    <div
      ref={scrollRef}
      className="min-h-0 flex-1 overflow-auto scrollbar-lane"
    >
      <div style={{ height: virtualizer.getTotalSize(), position: "relative" }}>
        {virtualizer.getVirtualItems().map((item) => {
          const style = {
            position: "absolute" as const,
            top: 0,
            left: 0,
            width: "100%",
            height: ROW_PX,
            transform: `translateY(${item.start}px)`,
          };
          if (canGoUp && item.index === 0) {
            return (
              <button
                key={UP_ROW_KEY}
                type="button"
                style={style}
                onDoubleClick={onUp}
                onClick={onUp}
                className="grid grid-cols-[minmax(0,1fr)_100px_80px_90px] items-center gap-x-3 px-3 text-left font-mono text-xs text-fg-mut hover:bg-hover"
              >
                <span className="flex items-center gap-2">
                  <Folder className="h-3.5 w-3.5 text-fg-fnt" />
                  ..
                </span>
              </button>
            );
          }
          const entry = rows[item.index - (canGoUp ? 1 : 0)];
          const tag = mountFor(
            joinPath(path, entry.name),
            container,
            pod.volumes
          );
          const Icon =
            entry.kind === "dir"
              ? Folder
              : entry.kind === "symlink"
                ? FileSymlink
                : File;
          return (
            <div
              key={entry.name}
              role="row"
              aria-selected={entry.name === selected}
              style={style}
              onClick={() => onSelect(entry.name)}
              onDoubleClick={() => onOpen(entry)}
              className={cn(
                "grid cursor-default grid-cols-[minmax(0,1fr)_100px_80px_90px] items-center gap-x-3 px-3 font-mono text-xs",
                entry.name === selected ? "bg-sel text-fg" : "hover:bg-hover"
              )}
            >
              <span className="flex min-w-0 items-center gap-2">
                <Icon className="h-3.5 w-3.5 flex-none text-fg-fnt" />
                <span className="truncate">{entry.name}</span>
                {entry.target && (
                  <span className="truncate text-fg-fnt">→ {entry.target}</span>
                )}
                {tag && (
                  <span
                    className="ml-1 truncate rounded border border-hair px-1 text-micro text-fg-mut"
                    // Every source, because with more than one the badge
                    // deliberately names none of them.
                    title={`${tag.sources
                      .map((r) => `${r.kind} ${r.name}`.trim())
                      .join(" · ")} ${tag.at}`.trim()}
                  >
                    {t("files", "fromMount", { name: tag.name ?? tag.kind })}
                  </span>
                )}
              </span>
              <span className="text-fg-fnt">{modeText(entry)}</span>
              <span className="text-right tabular-nums text-fg-mut">
                {entry.kind === "dir" ? "" : formatBytes(entry.size)}
              </span>
              <span
                className="text-right tabular-nums text-fg-fnt"
                title={
                  entry.modified ? formatWhen(entry.modified * 1000) : undefined
                }
              >
                {entry.modified ? formatSince(entry.modified * 1000, now) : ""}
              </span>
            </div>
          );
        })}
      </div>
      {after}
    </div>
  );
}

function Failure({
  state,
  container,
  image,
  path,
  onDebug,
  debugDenied,
  onMounts,
  onRetry,
}: {
  state: Extract<ListingState, { phase: "failed" }>;
  container: string;
  image: string;
  path: string;
  onDebug: (container: string) => void;
  debugDenied?: string;
  onMounts: () => void;
  onRetry: () => void;
}) {
  const t = useT();
  const link = "text-info hover:underline";
  const viaDebug = (
    <ReasonTip reason={debugDenied}>
      <button
        type="button"
        onClick={() => !debugDenied && onDebug(container)}
        aria-disabled={debugDenied ? true : undefined}
        className={debugDenied ? "cursor-default text-info opacity-40" : link}
      >
        {t("files", "openViaDebug")}
      </button>
    </ReasonTip>
  );
  if (state.reason === "noTools") {
    return (
      <div className="px-3 py-6 text-xs">
        <p className="font-medium text-fg">{t("files", "noToolsTitle")}</p>
        <p className="mt-1 text-fg-mut">
          {t("files", "noToolsBody", {
            tried: state.tried.join(", "),
            container,
            image,
          })}
        </p>
        <p className="mt-3 flex gap-4">
          {viaDebug}
          <button type="button" onClick={onMounts} className={link}>
            {t("files", "readMountsInstead")}
          </button>
        </p>
        <p className="mt-2 text-caption text-fg-fnt">
          {t("files", "debugExplained")}
        </p>
      </div>
    );
  }
  // The path itself could not be opened. Retrying reads the same
  // permissions again; a debug container is the way in, so it is offered
  // here the way it is for an image with no tools.
  if (state.reason === "unopenable") {
    return (
      <div className="px-3 py-6 text-xs">
        <p className="font-medium text-err">
          {t("files", "unopenable", { path })}
        </p>
        <p className="mt-3 flex gap-4">
          {viaDebug}
          <button type="button" onClick={onRetry} className={link}>
            {t("action", "retry")}
          </button>
        </p>
      </div>
    );
  }
  if (state.reason === "unheard") {
    return (
      <div className="px-3 py-6 text-xs">
        <p className="font-medium text-warn">{t("files", "listingUnheard")}</p>
        <button type="button" onClick={onRetry} className={cn("mt-3", link)}>
          {t("action", "retry")}
        </button>
      </div>
    );
  }
  if (state.reason === "refused") {
    return (
      <div className="px-3 py-6">
        <Unknown
          question={t("files", "execRefused", { container })}
          error={state.stderr.trim() || state.message}
          onRetry={onRetry}
        />
      </div>
    );
  }
  const title =
    state.reason === "notRunning"
      ? t("files", "notRunningNow", { container })
      : state.exitCode === null
        ? t("files", "listFailedNoCode")
        : t("files", "listFailed", { code: state.exitCode });
  return (
    <div className="px-3 py-6 text-xs">
      <p className="font-medium text-err">{title}</p>
      <pre className="mt-1 whitespace-pre-wrap font-mono text-caption text-fg-mut">
        {state.stderr.trim() || state.message}
      </pre>
      <button type="button" onClick={onRetry} className={cn("mt-3", link)}>
        {t("action", "retry")}
      </button>
    </div>
  );
}

/**
 * A container with nothing to exec into. A debug container is offered only
 * to an account the cluster lets add one; a sentence pointing at a way in
 * that is shut is advice nobody can follow.
 */
function NotRunning({
  container,
  state,
  onDebug,
  debugDenied,
  onMounts,
}: {
  container: string;
  state: string;
  onDebug: (container: string) => void;
  debugDenied?: string;
  onMounts: () => void;
}) {
  const t = useT();
  const link = "text-info hover:underline";
  return (
    <div className="px-3 py-6 text-xs">
      <p className="text-fg-mut">
        {t("files", "notRunning", { container, state })}
      </p>
      <p className="mt-3 flex gap-4">
        <button type="button" onClick={onMounts} className={link}>
          {t("files", "readMountsInstead")}
        </button>
        {!debugDenied && (
          <button
            type="button"
            onClick={() => onDebug(container)}
            className={link}
          >
            {t("files", "openViaDebug")}
          </button>
        )}
      </p>
    </div>
  );
}

/** Where the reader can jump to: the working directory and each declared mount. */
function Places({
  container,
  workingDir,
  mounts,
  path,
  onGo,
}: {
  container: string;
  workingDir: string | null;
  mounts: ReturnType<typeof declaredMounts>;
  path: string | null;
  onGo: (path: string) => void;
}) {
  const t = useT();
  const places = [
    ...(workingDir
      ? [
          {
            at: workingDir,
            icon: House,
            title: t("files", "workingDirPlace", { container }),
          },
        ]
      : []),
    ...mounts.map(({ volume, mount }) => ({
      at: mountDir(mount),
      icon: HardDrive,
      title: `${mount.path} · ${sourceWords(volume)}${mount.readOnly ? " · ro" : ""}`,
    })),
  ].filter(
    (place, index, all) => all.findIndex((p) => p.at === place.at) === index
  );
  if (places.length === 0) return null;
  return (
    <span className="ml-2 flex flex-wrap items-center gap-1">
      {places.map(({ at, icon: Icon, title }) => (
        <button
          key={at}
          type="button"
          title={title}
          aria-pressed={at === path}
          onClick={() => onGo(at)}
          className={cn(
            "flex max-w-[220px] items-center gap-1 rounded border border-hair px-1.5 py-px",
            at === path
              ? "bg-sel text-fg"
              : "text-fg-mut hover:bg-hover hover:text-fg"
          )}
        >
          <Icon className="h-3 w-3 flex-none" aria-hidden="true" />
          <span className="truncate">{at}</span>
        </button>
      ))}
    </span>
  );
}

function MountsOnly({
  pod,
  container,
  onBack,
}: {
  pod: PodInfo;
  container: string;
  onBack: () => void;
}) {
  const t = useT();
  const mounts = pod.volumes.flatMap((volume) =>
    volume.mounts
      .filter((m) => m.container === container)
      .map((m) => ({ volume, mount: m }))
  );
  return (
    <div className="px-3 py-4 text-xs">
      <p className="text-fg-mut">
        {t("files", "mountsOnlyIntro", { container })}
      </p>
      <ul className="mt-2 space-y-1 font-mono">
        {mounts.map(({ volume, mount }) => (
          <li key={`${volume.name}:${mount.path}`}>
            {mount.path}
            <span className="ml-2 text-fg-fnt">
              {sourceWords(volume)}
              {mount.readOnly ? " · ro" : ""}
            </span>
          </li>
        ))}
        {mounts.length === 0 && (
          <li className="text-fg-fnt">{t("files", "noMounts")}</li>
        )}
      </ul>
      <button
        type="button"
        onClick={onBack}
        className="mt-3 text-info hover:underline"
      >
        {t("action", "back")}
      </button>
    </div>
  );
}

function Preview({
  pod,
  container,
  path,
  entry,
  life,
  via,
  onDownload,
  downloadState,
}: {
  pod: PodInfo;
  container: string;
  path: string;
  entry: FileEntry;
  /** The listing's `uid:container:restarts`, keyed on for the same reason. */
  life: string;
  via: Via | null;
  onDownload: () => void;
  downloadState: "idle" | "saving" | "other";
}) {
  const t = useT();
  const copy = useCopyToClipboard();
  const query = useQuery({
    queryKey: [
      "container-file",
      // The life, like the listing: a restart replaces the filesystem
      // outside the mounts, so a cached preview is of a container that no
      // longer exists.
      life,
      container,
      path,
      via?.container ?? "",
    ],
    queryFn: () =>
      commands.readContainerFile(pod.name, pod.namespace, container, path, via),
    staleTime: 10_000,
    retry: false,
  });
  const tag = mountFor(path, container, pod.volumes);
  const read = query.data;
  // Split once per answer, not once per render: the preview is up to
  // PREVIEW_MAX_BYTES of text and this sat in the component body.
  const lines = useMemo(
    () =>
      read?.state === "preview" && read.preview.text
        ? read.preview.text.split("\n").length
        : null,
    [read]
  );
  const tooBig = entry.size > DOWNLOAD_MAX_BYTES;

  return (
    <div className="flex w-[46%] min-w-0 flex-col border-l border-hair">
      <div className="border-b border-hair px-3 py-2 text-caption">
        <p className="truncate font-mono text-xs text-fg">{path}</p>
        <p className="mt-0.5 text-fg-fnt">
          {formatBytes(entry.size)}
          {read?.state === "preview" &&
            ` · ${read.preview.binary ? t("files", "binary") : t("files", "text")}`}
          {/* Beside the file's whole size, a bare count reads as the file's
           *  line count — and the preview stopped at the cap, so it is the
           *  count of what was read and a floor on the rest. */}
          {lines !== null &&
            ` · ${
              read?.state === "preview" && read.preview.truncated
                ? t("files", "lineCountAtLeast", { n: lines })
                : t("files", "lineCount", { n: lines })
            }`}
          {tag &&
            ` · ${
              tag.sources.length > 1
                ? t("files", "mountedFromSeveral", {
                    name: tag.volume,
                    n: tag.sources.length,
                  })
                : tag.name === null
                  ? t("files", "mountedFromSource", {
                      source: tag.kind,
                      volume: tag.volume,
                    })
                  : t("files", "mountedFrom", {
                      kind: tag.kind,
                      name: tag.name,
                    })
            }`}
        </p>
        <p className="mt-1 flex gap-3">
          <button
            type="button"
            onClick={() => copy(path, t("files", "pathCopied"))}
            className="text-info hover:underline"
          >
            {t("files", "copyPath")}
          </button>
          <button
            type="button"
            onClick={onDownload}
            disabled={tooBig || downloadState !== "idle"}
            aria-busy={downloadState === "saving" || undefined}
            className="flex items-center gap-1 text-info hover:underline disabled:cursor-not-allowed disabled:opacity-50"
            title={
              tooBig
                ? t("files", "tooBigToDownload", {
                    cap: formatBytes(DOWNLOAD_MAX_BYTES, { decimals: 0 }),
                  })
                : downloadState === "other"
                  ? t("files", "otherDownload")
                  : undefined
            }
          >
            {downloadState === "saving" ? (
              <Spinner size="xs" aria-hidden="true" />
            ) : (
              <Download className="h-3 w-3" />
            )}
            {t("action", "download")}
          </button>
        </p>
      </div>
      <div className="min-h-0 flex-1 overflow-auto scrollbar-lane px-3 py-2 font-mono text-caption">
        {query.isPending ? (
          <ReadingLine>{t("action", "readingInline")}</ReadingLine>
        ) : query.error ? (
          <Unknown
            question={t("files", "previewNotRead", { name: entry.name })}
            error={query.error}
            onRetry={() => query.refetch()}
          />
        ) : read?.state === "noTools" ? (
          <span className="text-fg-mut">{t("files", "noHeadInImage")}</span>
        ) : read?.state === "failed" ? (
          <span className="text-err">
            {t("files", "readFailed", { code: read.exit_code ?? "?" })}{" "}
            {read.message}
          </span>
        ) : read?.state === "withheld" ? (
          <span className="text-fg-mut">{t("files", "previewWithheld")}</span>
        ) : read?.state === "preview" && read.preview.binary ? (
          <div className="text-fg-mut">
            <p>{t("files", "noPreviewBinary")}</p>
            <p className="mt-1 text-fg-fnt">
              {t("files", "nonTextShare", {
                percent: Math.round(read.preview.nonTextShare * 100),
              })}
            </p>
          </div>
        ) : read?.state === "preview" ? (
          <>
            {/* The bytes were not UTF-8 and what is below is our repair of
             *  them. Drawn above the text, because a reader who scrolls to
             *  the bottom for it has already read a file we changed. */}
            {read.preview.lossy && (
              <p className="mb-2 text-warn">{t("files", "previewRepaired")}</p>
            )}
            <pre className="whitespace-pre-wrap break-all text-fg-mid">
              {read.preview.text}
            </pre>
            {read.preview.truncated && (
              <p className="mt-2 text-fg-fnt">
                {t("files", "previewTruncated", {
                  cap: formatBytes(PREVIEW_MAX_BYTES, { decimals: 0 }),
                })}
              </p>
            )}
          </>
        ) : null}
      </div>
    </div>
  );
}

function sourceWords(volume: PodVolumeInfo): string {
  const [only, ...more] = volumeSources(volume);
  return only && more.length === 0
    ? `${only.kind} ${only.name}`.trim()
    : volume.source;
}
