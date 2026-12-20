/**
 * The Usage block, on every page that has one.
 *
 * Everything a detail page says about resource consumption lives here, so
 * the answer cannot drift between kinds.
 */
import { AskAgain } from "../-supplier/AskAgain";
import * as React from "react";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";

import { Section, SectionHeader } from "@/components/ui/section";
import { SegmentedControl } from "@/components/ui/states";
import { Spinner } from "@/components/ui/spinner";
import { Unknown } from "@/components/ui/unknown";
import { UsageRow } from "@/components/object/detail-blocks";
import type { TrafficChartProps } from "./traffic-chart";
import { BAND_H } from "./band-frame";
import {
  NO_LIMIT_NOTE,
  UsageChart,
  UsageNote,
  UsageRowsSkeleton,
  WATCHING_NOTE,
} from "./usage-chart";
import { useUsageHistory } from "./useUsageHistory";
import { useCapabilityState, USAGE_RANGES } from "@/integrations";
import type { CapabilityState } from "@/integrations";
import type {
  DeclaredHistory,
  NodeBasis,
  UsageRange,
  UsageScope,
  VolumeFullness,
} from "@/integrations";
import { errorToShow } from "@/lib/error-utils";
import { heldWhileAskedAgain, queryKeys } from "@/lib/query-keys";
import { formatWhen } from "@/lib/utils";
import { pageLink } from "@/lib/links";
import { formatQuantity } from "@/lib/metric-format";
import {
  ABSENCE_SHORT,
  MetricsAbsenceContext,
  absenceOf,
} from "@/lib/metrics-absence";
import { watchedFor } from "@/lib/usage-history";
import { storageSummary } from "@/lib/storage-summary";
import type { MetricsStatus, ResourceConnections } from "@/generated/types";
import { useT } from "@/i18n/useT";
import { parts } from "@/i18n/parts";
import { sayWords, type Saying } from "@/i18n/say";
import type { EmptyKey, NoLimitNote } from "./usage-chart";
import { declaredQuantity } from "@/lib/metric-format";

export interface UsageBlockProps {
  /** "Usage" on a workload, "Headroom" on a node. */
  title?: string;
  /** The kind, for the buffer key. */
  kind: string;
  /** Identity of the object being charted. A different uid is a different
   *  buffer, which is how a replaced pod starts a fresh line. */
  uid: string | null | undefined;
  /** What the block is measuring over, e.g. "summed over 3 pods". */
  scope?: string;
  cpu: number | null | undefined;
  memory: number | null | undefined;
  cpuLimit: number | null;
  memoryLimit: number | null;
  /** What the object asks for today; drawn as a line beside the ceiling. */
  cpuRequest?: number | null;
  memoryRequest?: number | null;
  /** What the ceiling is called here: a pod has limits, a node a capacity. */
  limitNoun?: "limitWord" | "capacityWord";
  /** The sentence shown when there is no ceiling at all; each band says its own measure's when only one lacks one. */
  noLimitNote?: NoLimitNote;
  restarts?: number | null;
  /** `dataUpdatedAt` of the metrics query. */
  sampledAt: number | null | undefined;
  status: MetricsStatus | null;
  /**
   * How the metrics read itself is going. With no answer yet the bands are a
   * skeleton, and with a failure and no answer they are `Unknown`: neither is
   * "not reporting", which is what an object metrics-server was asked about
   * and had nothing for looks like.
   */
  reading?: { pending: boolean; error: unknown; retry: () => unknown };
  /** Drives the storage summary; already fetched by every page with a
   *  Connections tab, so this costs nothing. */
  connections?: ResourceConnections | null;
  /** Extra rows below the charts — the node's pod tally, which is a count
   *  from the pod list rather than a reading from metrics-server. */
  children?: React.ReactNode;
  /**
   * What a history supplier would be asked about.
   *
   * Optional, and its absence is not a degraded state: with no scope the
   * ranges simply stay dimmed. Never guessed from `kind` and `uid` — a wrong
   * scope draws a confident chart of somebody else's workload.
   */
  history?: UsageScope;
  /**
   * Whether anything is running behind this block.
   *
   * False on a finished Job, a suspended CronJob or a Deployment scaled to
   * zero, and only ever set where a supplier can answer for the past. It
   * turns off every claim about *now*: no sample is recorded into the watched
   * buffer, the caption drops the live-window label rather than counting up a
   * window nobody is watching, and the bands report their peak instead of a
   * last reading the reader would take for a current one.
   */
  live?: boolean;
  /**
   * Why there is nothing running, in the caller's own words.
   *
   * Only read when {@link live} is false, and finished here because only this
   * block knows whether the supplier came back with anything: "this is what
   * Prometheus kept" under two empty rows promises a past nothing recorded.
   */
  idleNote?: string;
}

/** Whole phrases per noun: a built "{noun}s" printed "capacitys". */
const DECLARED = {
  limitWord: {
    none: "usageNoneDeclaredLimit",
    against: "usageAgainstDeclaredLimit",
  },
  capacityWord: {
    none: "usageNoneDeclaredCapacity",
    against: "usageAgainstDeclaredCapacity",
  },
} as const;

/**
 * The sentence one band says alone, while the other measure has a ceiling:
 * about its own measure, as the line above it is. "No limits declared" under
 * CPU was untrue beside a Memory band drawing its limit.
 */
const ONE_MEASURE_NOTE: Record<
  NoLimitNote,
  Record<"cpu" | "memory", EmptyKey>
> = {
  noLimitSet: { cpu: "noCpuLimitSet", memory: "noMemoryLimitSet" },
  noLimitsDeclared: {
    cpu: "noCpuLimitDeclared",
    memory: "noMemoryLimitDeclared",
  },
  limitsNotKnown: { cpu: "limitsNotKnown", memory: "limitsNotKnown" },
};

export function UsageBlock({
  title,
  kind,
  uid,
  scope,
  cpu,
  memory,
  cpuLimit,
  memoryLimit,
  cpuRequest = null,
  memoryRequest = null,
  limitNoun = "limitWord",
  noLimitNote = NO_LIMIT_NOTE,
  restarts,
  sampledAt,
  status,
  reading,
  connections,
  children,
  history,
  live = true,
  idleNote,
}: UsageBlockProps) {
  const t = useT();
  const absence = absenceOf(status);
  const available = absence === null;
  const unanswered = status === null && live && cpu == null && memory == null;
  const metricsFailed = unanswered && Boolean(reading?.error);
  const metricsPending =
    unanswered && !metricsFailed && reading?.pending === true;
  /** Nothing declares a ceiling for either measure. */
  const neither =
    (cpuLimit === null || cpuLimit <= 0) &&
    (memoryLimit === null || memoryLimit <= 0);

  const samples = useUsageHistory({
    kind,
    uid,
    cpuMillicores: cpu,
    memoryBytes: memory,
    restarts,
    sampledAt,
    enabled: available && live,
  });

  const storage = React.useMemo(
    () => storageSummary(connections),
    [connections]
  );

  const past = useRangedHistory(history, available, live);

  // The span between the first and last readings, so the caption cannot
  // keep counting up while the metrics query is failing.
  const watched = samples.length > 0 ? watchedFor(samples) : null;

  // Both bands read the same buffer, so "watching from now" and "no limit
  // set" are facts about the workload, not about CPU and then again about
  // memory. Said once, under the pair. Null until the supplier has answered;
  // false when it answered with an empty window, which is a different
  // sentence from "not yet".
  const kept = past.window === null ? null : past.window.samples.length > 0;

  const shared = !live
    ? // A ceiling is only worth naming beside a series that can be read
      // against it. Under two "not reporting" rows it is noise.
      neither && kept
      ? t("empty", noLimitNote)
      : null
    : available && samples.length > 0 && samples.length < 2
      ? t("empty", WATCHING_NOTE, { time: formatWhen(samples[0].t, "clock") })
      : available && samples.length >= 2 && neither
        ? t("empty", noLimitNote)
        : null;

  // The integration extends the core answer and never replaces it: until a
  // range has actually arrived, this is the watched window, unchanged.
  const drawing = past.window ?? { samples, resolution: null };
  // With no metrics-server there is no live line to draw, but a window
  // Prometheus kept is a chart on its own: the block used to refuse to
  // draw anything at all, and the history it could have shown went unseen.
  const drawable = !live || available || past.window !== null;
  const liveLine = live && available;
  const declared = past.window?.declared;
  // Absent flag means answered: a supplier that never had the question
  // cannot be the one that failed to answer it.
  const declaredKnown = past.window?.declaredKnown !== false;

  const caption =
    live && !available
      ? // The block cannot promise a comparison the workload does not
        // declare — that pairing is what made an empty track read as 0%.
        t("readings", DECLARED[limitNoun][neither ? "none" : "against"])
      : past.window !== null
        ? [
            scope,
            t("count", "fromEndpoint", { endpoint: past.endpoint }),
            sayWords(past.window.resolution, t),
          ]
            .filter(Boolean)
            .join(" · ")
        : [
            scope,
            // Nothing is running, so no window is being watched and there is
            // no honest span to print: the caption is just the scope, and the
            // range picker beside it is the whole offer.
            !live
              ? null
              : watched === null
                ? t("count", "watchingFromNow")
                : t("count", "watchedSincePageOpen", {
                    span: watched,
                    time: formatWhen(samples[0].t, "clock"),
                  }),
          ]
            .filter(Boolean)
            .join(" · ");

  const block = (
    <Section>
      <SectionHeader
        title={title ?? t("columns", "usage")}
        count={caption}
        actions={
          available ||
          past.status === "ready" ||
          past.status === "unreachable" ? (
            <RangePicker
              enabled={past.enabled}
              selected={past.range}
              onSelect={past.select}
              loading={past.loading}
            />
          ) : undefined
        }
      />
      <div
        className={past.switching ? "opacity-60 transition-opacity" : undefined}
      >
        {past.window === null && metricsPending ? (
          <UsageRowsSkeleton />
        ) : past.window === null && metricsFailed ? (
          <Unknown
            className="mx-1.5 my-1"
            question={t("empty", "usageMetricsNotRead")}
            error={reading?.error}
            onRetry={reading?.retry}
          />
        ) : drawable ? (
          <>
            <UsageChart
              label="CPU"
              type="cpu"
              samples={drawing.samples}
              limit={cpuLimit}
              request={cpuRequest}
              limitNoun={limitNoun}
              noLimitNote={neither ? null : ONE_MEASURE_NOTE[noLimitNote].cpu}
              current={available ? (cpu ?? null) : null}
              suppressNote={shared !== null}
              live={liveLine}
              idle={!live}
              ranged={past.window !== null}
              declared={
                declared === undefined
                  ? undefined
                  : declared === null
                    ? null
                    : { request: declared.cpuRequest, limit: declared.cpuLimit }
              }
            />
            <UsageChart
              label={t("columns", "memory")}
              type="memory"
              samples={drawing.samples}
              limit={memoryLimit}
              request={memoryRequest}
              limitNoun={limitNoun}
              noLimitNote={
                neither ? null : ONE_MEASURE_NOTE[noLimitNote].memory
              }
              current={available ? (memory ?? null) : null}
              suppressNote={shared !== null}
              live={liveLine}
              idle={!live}
              ranged={past.window !== null}
              declared={
                declared === undefined
                  ? undefined
                  : declared === null
                    ? null
                    : {
                        request: declared.memoryRequest,
                        limit: declared.memoryLimit,
                      }
              }
            />
            {live && absence !== null && (
              <UsageNote>
                {t("empty", "historyWithoutMetricsServer", {
                  vendor: past.vendor,
                  reason: t("cluster", ABSENCE_SHORT[absence]),
                })}
              </UsageNote>
            )}
            {/* Only where the supplier actually answered. A refused or
             *  failed probe also lands here as `null`, and saying
             *  "kube-state-metrics is not in this Prometheus" about an
             *  install that is there and answering is the collapse. */}
            {declared === null && declaredKnown && (
              <UsageNote>{t("empty", "declaredNowOnly")}</UsageNote>
            )}
            {declared === null && !declaredKnown && (
              <UsageNote>{t("empty", "declaredUnknown")}</UsageNote>
            )}
            {past.window?.basis === "pods" && kept && (
              <UsageNote tone="mut">
                {t("empty", "nodesFromPods", { vendor: past.vendor })}
              </UsageNote>
            )}
            {past.traffic && (
              // A window with nothing drawable draws no row, so the space is
              // held only for one that has something to draw.
              <React.Suspense
                fallback={
                  past.traffic.points.some(
                    (point) => point.rx !== null || point.tx !== null
                  ) ? (
                    <div style={{ height: BAND_H + 16 }} />
                  ) : null
                }
              >
                <TrafficChart window={past.traffic} />
              </React.Suspense>
            )}
            {shared && <UsageNote>{shared}</UsageNote>}
            {!live && idleNote && (
              <UsageNote>
                {idleNote}
                {past.status === "ready" && (
                  <>
                    {" "}
                    {kept === null
                      ? t("empty", "readingWhatVendorKept", {
                          vendor: past.vendor,
                        })
                      : kept
                        ? t("empty", "noLiveLineVendorKept", {
                            vendor: past.vendor,
                          })
                        : t("empty", "vendorNothingInWindow", {
                            vendor: past.vendor,
                          })}
                  </>
                )}
              </UsageNote>
            )}
          </>
        ) : (
          <>
            {/* Not an empty plot. metrics-server missing is a cluster the
             *  reader can fix, and the row that says so already exists. */}
            <UsageRow label="CPU" used={null} total={cpuLimit} type="cpu" />
            <UsageRow
              label={t("columns", "memory")}
              used={null}
              total={memoryLimit}
              type="memory"
            />
          </>
        )}
        {/* Outside the branch on purpose: with no metrics-server and a
         *  Prometheus read that failed there is nothing to draw, and this
         *  note is the only place that failure is spoken. Inside, it was
         *  the silent fallback its own doc comment warns about. */}
        <HistoryNote
          state={past}
          available={liveLine && samples.length > 0 && past.window === null}
        />
        {past.trafficError != null && (
          <UsageNote tone="warn">
            {t("empty", "trafficNotRead", {
              vendor: past.vendor,
              reason: errorToShow(past.trafficError),
            })}
          </UsageNote>
        )}
        {children}
      </div>
      {storage && <StorageRow summary={storage} />}
    </Section>
  );
  return (
    <MetricsAbsenceContext.Provider value={absence}>
      {block}
    </MetricsAbsenceContext.Provider>
  );
}

/**
 * The offer, the loss, or nothing — the three states a configured
 * integration owes the surface it upgrades.
 *
 * The middle one is the trap: an integration that silently falls back looks
 * identical to one that was never configured, and the reader concludes the
 * feature is broken rather than their Prometheus.
 */
function HistoryNote({
  state,
  available,
}: {
  state: RangedHistory;
  /** With no live window, "longer than this" points at nothing. */
  available: boolean;
}) {
  const t = useT();
  if (state.status === "unreachable") {
    return (
      <UsageNote tone="warn">
        {t("empty", available ? "vendorDidNotAnswer" : "vendorHistoryNotRead", {
          vendor: state.vendor,
          reason: state.reason,
        })}
        {state.unreachable && (
          <>
            {" "}
            <AskAgain power={state.unreachable} />
          </>
        )}
      </UsageNote>
    );
  }
  if (state.status === "absent" && state.offerable) {
    return (
      <UsageNote>
        {parts(
          t(
            "empty",
            available ? "longerNeedsPrometheus" : "historyNeedsPrometheus"
          ),
          {
            link: (
              <Link
                {...pageLink("integrations")}
                className="text-info hover:underline"
              >
                {t("action", "connectOne")}
              </Link>
            ),
          }
        )}
      </UsageNote>
    );
  }
  return null;
}

/**
 * Live where a supplier is answering, dimmed and inert where none is.
 *
 * The title names what is missing, because a control that is off for an
 * undiscoverable reason is worse than no control.
 */
function RangePicker({
  enabled,
  selected,
  onSelect,
  loading,
}: {
  enabled: boolean;
  selected: UsageRange | null;
  onSelect: (range: UsageRange | null) => void;
  loading: boolean;
}) {
  const t = useT();
  return (
    <span className="flex items-center gap-1">
      {loading && (
        <Spinner
          size="xs"
          aria-label={t("action", "readingInline")}
          className="flex-none"
        />
      )}
      <SegmentedControl
        label={t("columns", "usage")}
        value={selected}
        onChange={onSelect}
        onClear={() => onSelect(null)}
        segments={USAGE_RANGES.map((range) => ({
          value: range,
          label: range,
          disabled: !enabled,
          title: enabled
            ? t("action", "askForLastRange", { range })
            : t("action", "rangeNeedsPrometheus"),
        }))}
      />
    </span>
  );
}

interface RangedHistory {
  /** Which state the supplier is in. */
  status: "absent" | "reading" | "unreachable" | "ready";
  /** The supplier's probe, where it is what did not answer. */
  unreachable: Extract<
    CapabilityState<"usage.history">,
    { state: "unreachable" }
  > | null;
  /** True only where a range could actually be asked for and drawn. */
  enabled: boolean;
  /** Whether the quiet offer is worth making — see {@link HistoryNote}. */
  offerable: boolean;
  range: UsageRange | null;
  select: (range: UsageRange | null) => void;
  loading: boolean;
  /** The window on screen is the previous range's while the new one is read. */
  switching: boolean;
  window: {
    samples: readonly UsageSampleLike[];
    resolution: Saying;
    declared?: DeclaredHistory | null;
    /** See {@link UsageWindow.declaredKnown}: `false` is "could not tell". */
    declaredKnown?: boolean;
    basis?: NodeBasis;
  } | null;
  traffic: TrafficLike | null;
  trafficError: unknown;
  endpoint: string;
  vendor: string;
  reason: string;
}

type UsageSampleLike = Parameters<typeof watchedFor>[0][number];
type TrafficLike = NonNullable<TrafficChartProps["window"]>;

/** recharts again, loaded with the first window that has traffic in it. */
const TrafficChart = React.lazy(() =>
  import("./traffic-chart").then((module) => ({
    default: module.TrafficChart,
  }))
);

/**
 * The past, where something can answer for it.
 *
 * Nothing here blocks the live chart: the block renders its watched window on
 * the first frame and this fills in beside it, so the page is never slower
 * with the integration than without one.
 */
function useRangedHistory(
  scope: UsageScope | undefined,
  available: boolean,
  live: boolean
): RangedHistory {
  const power = useCapabilityState("usage.history");
  const trafficPower = useCapabilityState("network.traffic");
  // A block with nothing running opens on a range instead of on nothing:
  // there is no live window to fall back to, so an unselected picker would
  // draw an empty plot over a supplier that has the answer. 6h rather than
  // 15m because the workloads this happens to stopped hours ago.
  const [range, setRange] = React.useState<UsageRange | null>(
    live && available ? null : "6h"
  );

  const ready = power.state === "ready";
  // Not gated on metrics-server: what Prometheus kept is a different source
  // and stands on its own. `available` only decides whether a live line
  // joins it.
  const enabled = ready && scope !== undefined;

  const historyKey = queryKeys.supplied(
    "usage-history",
    ready ? power.source : null,
    scope,
    range
  );
  const query = useQuery({
    queryKey: historyKey,
    queryFn: () =>
      (power as Extract<typeof power, { state: "ready" }>).use({
        scope: scope!,
        range: range!,
      }),
    enabled: enabled && range !== null,
    placeholderData:
      range === null ? undefined : heldWhileAskedAgain(historyKey),
    // A range query is expensive on somebody else's server and the window it
    // describes barely moves; re-asking on every tab switch would be rude.
    staleTime: 30_000,
    retry: false,
  });

  const trafficQuery = useQuery({
    queryKey: queryKeys.supplied(
      "network-traffic",
      trafficPower.state === "ready" ? trafficPower.source : null,
      scope,
      range
    ),
    queryFn: () =>
      (trafficPower as Extract<typeof trafficPower, { state: "ready" }>).use({
        scope: scope!,
        range: range!,
      }),
    enabled:
      trafficPower.state === "ready" &&
      scope !== undefined &&
      available &&
      range !== null,
    staleTime: 30_000,
    retry: false,
  });

  // A range that was asked for and refused is the unreachable state too —
  // the probe may have passed minutes ago and the server gone since.
  const broke = range !== null && query.error !== null;
  const status: RangedHistory["status"] =
    power.state === "unreachable" || broke
      ? "unreachable"
      : ready
        ? "ready"
        : power.state;

  return {
    status,
    unreachable: power.state === "unreachable" ? power : null,
    enabled,
    // Offered only where a scope exists to ask about: a block that cannot be
    // upgraded must not advertise an upgrade.
    offerable: scope !== undefined,
    range,
    // Deselecting means "back to the live window", and there is not one to
    // go back to when nothing is running: it would empty the block rather
    // than reveal anything.
    select:
      live && available ? setRange : (next) => next !== null && setRange(next),
    loading: query.isFetching,
    window: range !== null && query.data ? query.data : null,
    switching: query.isPlaceholderData,
    traffic: range !== null ? (trafficQuery.data ?? null) : null,
    trafficError: range !== null ? trafficQuery.error : null,
    endpoint: "endpoint" in power ? power.endpoint : "",
    vendor: "vendor" in power ? power.vendor : "",
    reason:
      power.state === "unreachable"
        ? power.reason
        : query.error
          ? errorToShow(query.error)
          : "",
  };
}

/**
 * How full each volume is, where something can measure it.
 *
 * One instant query per namespace on the summary, and nothing at all where
 * no supplier is connected — the fallback sentence below is the answer in
 * that case and it costs no requests to say it.
 */
function useFullness(summary: ReturnType<typeof storageSummary>): {
  byClaim: Map<string, VolumeFullness>;
  error: unknown;
  retry: () => unknown;
} {
  const power = useCapabilityState("volume.fullness");
  const namespace = summary?.claims[0]?.namespace ?? null;
  const claims = React.useMemo(
    () =>
      (summary?.claims ?? [])
        .filter((claim) => claim.namespace === namespace)
        .map((claim) => claim.name)
        .sort(),
    [summary, namespace]
  );

  const { data, error, refetch } = useQuery({
    queryKey: queryKeys.supplied(
      "volume-fullness",
      power.state === "ready" ? power.source : null,
      namespace,
      claims
    ),
    queryFn: () =>
      (power as Extract<typeof power, { state: "ready" }>).use({
        namespace: namespace!,
        claims,
      }),
    enabled: power.state === "ready" && namespace !== null && claims.length > 0,
    staleTime: 60_000,
    retry: false,
  });

  const byClaim = React.useMemo(
    () => new Map((data ?? []).map((entry) => [entry.claim, entry])),
    [data]
  );
  return { byClaim, error: data ? null : error, retry: refetch };
}

function StorageRow({
  summary,
}: {
  summary: NonNullable<ReturnType<typeof storageSummary>>;
}) {
  const t = useT();
  const { claims, declared, unbound } = summary;
  const { byClaim: fullness, error, retry } = useFullness(summary);
  // The fallback sentence is not replaced wholesale: a cluster where the
  // kubelet reports some volumes and not others still owes the reader the
  // reason the quiet ones are quiet.
  const measured = claims.filter((claim) => fullness.has(claim.name)).length;
  return (
    <div className="mt-1 border-t border-hair pt-2">
      <div className="grid grid-cols-[92px_minmax(0,1fr)] items-baseline gap-3 px-1.5">
        <span className="text-caption text-fg-mut">{t("nav", "storage")}</span>
        <span className="text-caption text-fg-mut">
          {t("count", "volumes", { n: claims.length })}
          {declared && (
            <>
              {" · "}
              <span className="font-mono tabular-nums text-fg-mid">
                {declared}
              </span>{" "}
              {t("count", "declaredWord")}
            </>
          )}
          {unbound > 0 && (
            <span className="text-warn">
              {" · "}
              {t("count", "notBound", { n: unbound })}
            </span>
          )}
        </span>
      </div>
      <ul className="mt-1">
        {claims.map((claim) => (
          <li
            key={`${claim.namespace ?? ""}/${claim.name}`}
            className="grid grid-cols-[92px_minmax(0,1fr)] gap-3 px-1.5 py-0.5"
          >
            <span />
            <span className="text-caption text-fg-fnt">
              <span className="text-fg-mid">{claim.name}</span>
              {[
                claim.capacity && declaredQuantity("storage", claim.capacity),
                claim.storageClass,
                claim.phase,
                ...claim.paths,
              ]
                .filter(Boolean)
                .map((part) => ` · ${part}`)
                .join("")}
              <Fullness measured={fullness.get(claim.name)} />
            </span>
          </li>
        ))}
      </ul>
      {/* The half of the disk question this app cannot answer on its own,
       *  said in words rather than implied by an empty bar — and still said
       *  for the volumes nothing measured, because "no kubelet scraping"
       *  and "an unprovisioned volume" look identical from here. */}
      {error != null ? (
        <Unknown
          className="mx-1.5 mt-1"
          question={t("empty", "fullnessNotRead")}
          error={error}
          onRetry={retry}
        />
      ) : (
        measured < claims.length && (
          <p className="px-1.5 pt-1 text-caption leading-snug text-fg-fnt">
            {measured === 0
              ? t("empty", "declaredSizeNotFullness")
              : t("empty", "declaredSizeForUnreported", {
                  n: claims.length - measured,
                })}
          </p>
        )
      )}
    </div>
  );
}

/**
 * Used against capacity, in the kubelet's own two numbers.
 *
 * Never a bare percentage: the capacity a kubelet reports is the filesystem
 * behind the volume, and for a provisioner that enforces no quota — a
 * `local-path` or a `hostPath` — that is the node's disk, not the claim's
 * declared size. Printing both makes the gap visible instead of confusing.
 */
function Fullness({ measured }: { measured?: VolumeFullness }) {
  const t = useT();
  if (!measured) return null;
  const share = Math.round((measured.usedBytes / measured.capacityBytes) * 100);
  const tone =
    share > 90 ? "text-err" : share > 75 ? "text-warn" : "text-fg-mut";
  return (
    <>
      {" · "}
      <span className={tone}>
        {t("count", "usedOfTotal", {
          used: formatQuantity(measured.usedBytes, "memory"),
          total: formatQuantity(measured.capacityBytes, "memory"),
        })}
        {" · "}
        {share}%
      </span>
    </>
  );
}
