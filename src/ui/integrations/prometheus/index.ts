import type { VendorFact } from "../registry";
import { Flame } from "lucide-react";

import { commands } from "@/lib/commands";
import { addressOf } from "../address";
import { explain, unreachable } from "../reachability";
import { errorToShow } from "@/lib/error-utils";
import {
  defineVendor,
  pageCount,
  USAGE_RANGES,
  type ConnectionDraft,
  type ProbeResult,
  type SavedConnection,
} from "../registry";
import {
  networkTraffic,
  nodeUsage,
  usageHistory,
  volumeFullness,
} from "./client";
import { alertsAboutObject } from "./alerts/client";
import { costHistory, costNow, workloadUsage } from "./cost";
import { crd } from "./monitors/crd";
import {
  MONITORS_KEY,
  MONITORS_STALE,
  monitorCount,
  readPicture,
  worstTone,
} from "./monitors/data";
import { RANGE_SPECS } from "./queries";
import { reportOf } from "./report";
import { flowSources, readFlows } from "./traffic";
import { readSavedConnection } from "./saved-connection";
import { formatSince } from "@/lib/utils";

/**
 * Prometheus, with two ways in.
 *
 * **An address** (tier three): there is no reliable way to find the
 * Prometheus that answers PromQL for this cluster — it may be
 * kube-prometheus-stack in `monitoring`, a bare Deployment somewhere,
 * Thanos, Mimir, or a SaaS endpoint outside the cluster entirely. Sniffing
 * for a namespace called `monitoring` or a Service called `prometheus`
 * would be the same guessing this app refuses everywhere else. So it is a
 * URL the reader gives us, per cluster, in Settings.
 *
 * **The operator's kinds** (tier two): ServiceMonitor, PodMonitor and
 * Prometheus objects are detected like any other CRD, and read on the
 * Monitors tab in `./monitors`. The two halves answer different questions
 * about one thing, which is why they are one row: the objects say what was
 * configured to be scraped, the address says what is really being scraped.
 * A cluster can have either, both, or neither.
 *
 * What the address gives, and what each one owes when it is gone:
 *
 * - `usage.history` — the ranges come alive. Absent, the chart draws the
 *   window the app watched itself, exactly as it does today.
 * - `volume.fullness` — the storage row gains used and capacity. Absent, it
 *   keeps the sentence about declared size that it already says.
 * - `network.traffic` — a third band. Absent, the band is not drawn, because
 *   there is no core answer to fall back to and a placeholder would be a
 *   nag repeated on every page.
 * - `cost.now`, `cost.history` — what the cluster costs, where OpenCost's
 *   series are in this Prometheus. Absent, the Cost page estimates from
 *   prices the reader entered, or says how to get either.
 * - `usage.workloads` — a day of every workload's use, for efficiency.
 *   Absent, efficiency is "not measured".
 * - `traffic.flows` — who talks to whom, where Istio's, Hubble's, Beyla's
 *   or Caretta's series are here. Absent, the Traffic page says what would
 *   supply it.
 */
export default defineVendor({
  id: "prometheus",
  name: "Prometheus",
  extension: {
    gives: "prometheusGives",
    icon: Flame,
  },
  connect: {
    // Reachable from a desktop, because that is where the request comes
    // from. It used to read `http://prometheus.monitoring:9090` — a name only
    // the cluster resolves, so the field was teaching the one address that
    // cannot work.
    urlPlaceholder: "https://prometheus.example.com",
    // `kube-prometheus-stack` names Alertmanager, node-exporter and
    // kube-state-metrics after Prometheus too, and every one of them answers
    // HTTP on a port. Offering them would hand the reader a connection that
    // works and a page that stays empty.
    inCluster: {
      names: ["prometheus", "thanos-query", "thanos-querier"],
      ports: [9090, 10902],
      subpathExample: "/prometheus",
      prefer: ["thanos-query", "operated", "server"],
      avoid: [
        "alertmanager",
        "node-exporter",
        "kube-state-metrics",
        "operator",
        "pushgateway",
        "adapter",
        "blackbox",
      ],
    },
    read: readSavedConnection,
    save: (context: string, draft: ConnectionDraft) =>
      commands.savePrometheusConnection(
        context,
        draft.url,
        draft.authType,
        draft.token,
        draft.insecureTls
      ),
    forget: (context: string) => commands.forgetPrometheusConnection(context),
    probe: async (draft?: ConnectionDraft): Promise<ProbeResult> => {
      try {
        const answer = await commands.probePrometheus(
          draft?.url ?? null,
          draft?.authType ?? null,
          draft?.token ?? null,
          draft?.insecureTls ?? null
        );
        if (!answer.ok) {
          const said = answer.reason ?? null;
          // The transport's own words stay — somebody searching for
          // "Name or service not known" has to find it — and the shape of
          // the address adds the half it cannot know. See `../reachability`.
          const shape = unreachable(draft?.url ?? "", said ?? "");
          return {
            ok: false,
            at: answer.at,
            reason: answer.noAddress
              ? { key: "connNoAddress" }
              : shape
                ? {
                    key: "connReasonAndShape",
                    values: {
                      said: said ?? "",
                      shape: explain(shape),
                    },
                  }
                : said === null
                  ? { key: "connDidNotSayWhy" }
                  : { key: "verbatimLine", values: { said } },
          };
        }
        return {
          ok: true,
          at: answer.at,
          latencyMs: answer.latencyMs,
          version: answer.version ?? null,
        };
      } catch (error) {
        // A command that threw is still a failed probe, not a crash: the row
        // has somewhere to print this and the surfaces have a fallback.
        return {
          ok: false,
          at: Date.now(),
          reason: {
            key: "verbatimLine",
            values: { said: errorToShow(error) },
          },
        };
      }
    },
    facts: (saved: SavedConnection, probe: ProbeResult): VendorFact[] => {
      if (!probe.ok) {
        return [
          { text: addressOf(saved.url).shown },
          {
            say: {
              key: "connDidNotAnswer" as const,
              values: { reason: probe.reason ?? "" },
            },
            tone: "err" as const,
          },
        ];
      }
      return [
        { text: addressOf(saved.url).shown },
        {
          say: {
            key: "connAnsweredAgo",
            values: { age: formatSince(probe.at, Date.now()) },
          },
        },
        // What the address buys, named rather than implied — the row's whole
        // job is to say what you get for having plumbed it.
        {
          say: {
            key: "connRanges" as const,
            values: { ranges: USAGE_RANGES.join(" · ") },
          },
        },
        // One range's resolution spelled out, so "what does a bucket hide"
        // is answerable from this row rather than only from a chart caption.
        {
          say: {
            key: "promResolutionOf" as const,
            values: { range: "1h", resolution: RANGE_SPECS["1h"].resolution },
          },
        },
      ];
    },
  },
  page: {
    count: pageCount({
      queryKey: MONITORS_KEY,
      queryFn: readPicture,
      scoped: true,
      select: monitorCount,
      tone: worstTone,
      staleTime: MONITORS_STALE,
    }),
    load: () => import("./page"),
    // The Connection tab stands without the operator's kinds, so a token
    // refused the monitors still has a page to open.
    gate: null,
    answers: { "alerts.about": "?tab=alerts", "usage.nodes": "?tab=monitors" },
  },
  crd,
  provides: {
    "alerts.about": alertsAboutObject,
    "usage.history": usageHistory,
    "usage.nodes": nodeUsage,
    "volume.fullness": volumeFullness,
    "network.traffic": networkTraffic,
    "cost.now": costNow,
    "cost.history": costHistory,
    "usage.workloads": workloadUsage,
    "traffic.flows": { sources: flowSources, read: readFlows },
    "object.report": reportOf,
  },
});
