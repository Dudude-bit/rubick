/**
 * Is the connected Prometheus the right one, and does it have what the app
 * asks it for.
 *
 * A probe proves the address speaks PromQL; it cannot tell you the
 * Prometheus you reached is watching this cluster at all. The
 * organisation's central Prometheus, scraping four clusters and none of
 * them this one, connects, reads as healthy, and draws charts about
 * somebody else's pods. So this tab is one comparison and one inventory:
 * the nodes it knows against the nodes this cluster has, and the metric
 * families the app's queries are built on.
 */

import { failedWithNothing } from "../kit";
import { useQuery } from "@tanstack/react-query";
import { Plug } from "lucide-react";

import { Link } from "@tanstack/react-router";

import { Section, SectionHeader } from "@/components/ui/section";
import { pageLink } from "@/lib/links";
import { queryKeys } from "@/lib/query-keys";
import { useClusterStore } from "@/stores/clusterStore";
import { addressOf } from "../address";
import { useShareSection } from "@/components/share/screen-share";
import { iconSvg } from "@/lib/icon-svg";
import { ORDER } from "@/lib/report-parts";
import {
  Cell,
  Chain,
  Column,
  Finding,
  StaleRead,
  VendorReadFailure,
} from "../page-kit";
import { Reading } from "@/components/ui/states";
import { ROUTING_STALE } from "../ingress";
import { useSavedConnection } from "./saved-connection";
import { FAMILIES, coverage, verdict } from "./coverage";
import { useT } from "@/i18n/useT";

export default function Connection() {
  const context = useClusterStore((state) => state.currentContext);
  const t = useT();
  // The wake belongs to the page, not to this tab: `page.tsx` already calls
  // it, and this is its child, so two wakes raced to start the same saved
  // forward on every visit.

  const found = useQuery({
    queryKey: queryKeys.integrationData(context, "prometheus", "coverage"),
    queryFn: coverage,
    // A cluster's node set changes with a scale-up, not by the second, and
    // this is a diagnosis rather than a reading.
    staleTime: ROUTING_STALE,
  });

  // The saved address, so every metric on this page is a doorway into the
  // Prometheus graph UI rather than a wall of names to retype there.
  const saved = useSavedConnection(ROUTING_STALE);
  const base = saved.data?.url?.replace(/\/+$/, "") ?? null;
  const graph = (expression: string) =>
    base === null
      ? null
      : `${base}/graph?g0.expr=${encodeURIComponent(expression)}&g0.tab=0`;

  useShareSection("prometheus-connection", () => {
    if (!saved.data) return null;
    const address = addressOf(saved.data.url);
    const unread = found.error ? t("empty", "promCouldNotAsk") : null;
    const reached = found.data ? verdict(found.data, t) : null;
    return {
      id: "prometheus-connection",
      order: ORDER.own,
      title: t("monitors", "tabConnection"),
      icon: iconSvg(Plug),
      unread,
      body: {
        type: "facts",
        rows: [
          {
            label: t("columns", "address"),
            values: [
              {
                text: address.shown,
                mono: true,
              },
            ],
          },
          {
            label: t("share", "intConnectionAuth"),
            values: [
              {
                text:
                  saved.data.authType === "bearer"
                    ? t("monitors", "bearerToken")
                    : address.basic
                      ? t("share", "intAuthBasicInUrl")
                      : t("share", "intAuthNone"),
              },
            ],
          },
          ...(unread || !reached
            ? []
            : [
                {
                  label: t("share", "intConnectionReachable"),
                  values: [{ text: reached.text, role: reached.tone }],
                },
              ]),
        ],
      },
    };
  });

  if (failedWithNothing(saved)) {
    return (
      <VendorReadFailure
        title={t("monitors", "couldNotReadSavedAddress")}
        error={saved.error}
        onRetry={() => void saved.refetch()}
      />
    );
  }

  if (failedWithNothing(found)) {
    return (
      <VendorReadFailure
        title={t("empty", "promCouldNotAsk")}
        error={found.error}
        onRetry={() => void found.refetch()}
      />
    );
  }

  const state = found.data ? verdict(found.data, t) : null;
  const edit = (
    <Link
      {...pageLink("integrations", { vendor: "prometheus" })}
      className="text-info hover:underline"
    >
      {t("monitors", "editInSettings")}
    </Link>
  );

  // No address is no comparison to draw: the page's only content would be
  // the coverage query's failure to reach anything.
  if (saved.data === null) {
    return (
      <Section className="max-w-[64ch] py-8">
        <p className="text-xs text-fg-mut">
          {t("monitors", "noAddress")} {edit}
        </p>
      </Section>
    );
  }

  return (
    <div className="flex flex-col gap-[22px]">
      <SectionHeader
        title={t("monitors", "tabConnection")}
        count={state?.text}
        description={t("empty", "promPageDescription")}
      />
      <StaleRead read={found} label="Prometheus" />
      <StaleRead read={saved} label={t("monitors", "savedAddressLabel")} />

      {saved.data && (
        <p className="text-xs text-fg-mut">
          <span className="font-mono text-fg">
            {addressOf(saved.data.url).shown}
          </span>
          {saved.data.authType === "bearer" &&
            ` · ${t("monitors", "bearerToken")}`}{" "}
          {edit}
        </p>
      )}

      {found.isPending ? (
        <Reading>{t("empty", "promAsking")}</Reading>
      ) : !found.data ? null : (
        <>
          <Section>
            <SectionHeader
              title={t("empty", "promWhichCluster")}
              description={t("empty", "promNodeNamesWhy")}
            />
            {found.data.problem ? (
              <Finding tone="warn" title={t("empty", "promComparisonFailed")}>
                {t("readings", found.data.problem)}
              </Finding>
            ) : (
              <div className="flex flex-col gap-3">
                <Chain>
                  <Column label={t("columns", "thisCluster")}>
                    <Cell>
                      {t("count", "nodes", { n: found.data.clusterNodes })}
                    </Cell>
                  </Column>
                  <Column label={t("columns", "itKnows")}>
                    <Cell
                      bad={found.data.matched === 0}
                      warn={found.data.unseen.length > 0}
                    >
                      {t("count", "ofThem", { n: found.data.matched })}
                    </Cell>
                  </Column>
                  <Column label={t("columns", "alsoScraping")}>
                    <Cell
                      title={found.data.foreign.join(", ") || undefined}
                      under={
                        found.data.foreign.length > 0
                          ? t("empty", "promForeignNodes")
                          : undefined
                      }
                    >
                      {found.data.foreign.length === 0
                        ? t("empty", "nothingElse")
                        : t("count", "otherNodes", {
                            n: found.data.foreign.length,
                          })}
                    </Cell>
                  </Column>
                </Chain>

                {found.data.matched === 0 && (
                  <Finding tone="err" title={t("empty", "promNotWatching")}>
                    {t("empty", "promNotWatchingBody", {
                      n: found.data.clusterNodes,
                    })}
                  </Finding>
                )}

                {found.data.matched > 0 && found.data.unseen.length > 0 && (
                  <Finding
                    tone="warn"
                    title={t("count", "nodesNotScraped", {
                      n: found.data.unseen.length,
                    })}
                  >
                    <span className="font-mono">
                      {found.data.unseen.join(", ")}
                    </span>{" "}
                    {t("empty", "promUnseenNodesBody")}
                  </Finding>
                )}
              </div>
            )}
          </Section>

          <Section>
            <SectionHeader
              title={t("empty", "promWhatAppAsks")}
              description={t("empty", "promFamiliesWhy")}
            />
            <div className="flex flex-col gap-1.5">
              {FAMILIES.map((family) => {
                const absent = found.data.missing.some(
                  (entry) => entry.metric === family.metric
                );
                return (
                  <Chain key={family.metric}>
                    <Column label={t("columns", "metric")}>
                      <Cell
                        bad={absent}
                        title={family.metric}
                        under={
                          typeof found.data.series[family.metric] === "number"
                            ? t("count", "seriesRightNow", {
                                n: Number(found.data.series[family.metric]),
                              })
                            : undefined
                        }
                      >
                        {graph(family.metric) ? (
                          <a
                            href={graph(family.metric)!}
                            target="_blank"
                            rel="noreferrer"
                            className="font-mono text-info underline-offset-2 hover:underline"
                          >
                            {family.metric}
                          </a>
                        ) : (
                          <span className="font-mono">{family.metric}</span>
                        )}
                      </Cell>
                    </Column>
                    <Column label={t("columns", "powers")}>
                      <Cell title={t("readings", family.powers)}>
                        {t("readings", family.powers)}
                      </Cell>
                    </Column>
                    <Column label={t("columns", "scrapedFrom")}>
                      <Cell
                        under={absent ? t("empty", "noSeriesAtAll") : undefined}
                      >
                        {t("readings", family.from)}
                      </Cell>
                    </Column>
                  </Chain>
                );
              })}
            </div>
            {found.data.missing.length > 0 && (
              <div className="mt-3">
                <Finding
                  tone="err"
                  title={t("count", "familiesAbsent", {
                    n: found.data.missing.length,
                  })}
                >
                  {t("empty", "promNothingCarries")}{" "}
                  <span className="font-mono">
                    {found.data.missing
                      .map((family) => family.metric)
                      .join(", ")}
                  </span>
                  {t("empty", "promMissingFamiliesTail")}
                </Finding>
              </div>
            )}
          </Section>
        </>
      )}
    </div>
  );
}
