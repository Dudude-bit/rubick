import { useMemo, useState } from "react";
import { Bell, BellOff, ExternalLink, PinOff } from "lucide-react";

import { ObjectLink } from "@/components/object/ResourceRef";
import { useShareSection } from "@/components/share/screen-share";
import {
  lastChangeOf,
  lastChangeWords,
  pinShare,
  VERDICT_ROLE,
  verdictWords,
  WAY_WORDS,
} from "./service-card-share";
import { TOGGLE } from "./toggle";
import { useConnections } from "@/hooks/useConnections";
import { useDoorAsk } from "@/hooks/useDoorAsk";
import { useIngressRouting } from "@/hooks/useIngressRouting";
import { useRouteTls } from "@/hooks/useRouteTls";
import { trafficChains, unreadWhy } from "@/lib/connections";
import { ROLE_TEXT } from "@/lib/status-role";
import { cn, formatWhen } from "@/lib/utils";
import { Reading } from "@/components/ui/states";
import { Unknown } from "@/components/ui/unknown";
import { RealtimeAge } from "@/components/ui/realtime";
import { RolloutBadge } from "../-object/RolloutSummary";
import {
  CARD_REFRESH,
  entryPointsOf,
  openQuestionsOf,
  pinKey,
  stateOf,
  waitingFor,
  waysVerdict,
  wayState,
  type EntryPoint,
  type ServicePin,
  type ServiceState,
  type WaysVerdict,
  type WayState,
} from "@/lib/my-services";
import { ASK_SHORT } from "@/lib/tell-me-when";
import { useTimeline } from "@/hooks/useTimeline";
import { rowWords } from "@/lib/changes";
import { useTellMeWhenStore } from "@/stores/tellMeWhenStore";
import { usePinnedServiceNotificationsStore } from "@/stores/pinnedServiceNotificationsStore";
import { useT, type T } from "@/i18n/useT";

/** How far back a card looks for its service's last change: as far as the timeline keeps. */
const LAST_CHANGE_MS = 7 * 24 * 60 * 60_000;

const WAY_TONE: Record<WayState, string> = {
  noController: "text-err",
  noAddress: "text-warn",
  unread: "text-fg-fnt",
  unsure: "text-fg-fnt",
  shut: "text-err",
  empty: "text-warn",
};

function WayWord({ way, t }: { way: EntryPoint; t: T }) {
  const state = wayState(way);
  if (!state) return null;
  return (
    <span className={cn("flex-none", WAY_TONE[state])}>
      {WAY_WORDS[state](t)}
    </span>
  );
}

/** How many ways in one card shows before it stops listing them. */
const WAYS_SHOWN = 3;

/**
 * One pinned service, answering the five things a person would otherwise
 * open four screens for: what state it is in, how traffic reaches it, what
 * changed, what this app is waiting on, and what nobody looked at.
 *
 * The neighbourhood read is the query the object's own page makes, under the
 * same key, so opening a card's service costs no request at all.
 */
export function ServiceCard({
  pin,
  onUnpin,
}: {
  pin: ServicePin;
  onUnpin: () => void;
}) {
  const t = useT();
  const connections = useConnections(
    pin.kind,
    pin.name,
    pin.namespace,
    true,
    CARD_REFRESH
  );
  const timeline = useTimeline({
    subject: {
      kind: pin.kind,
      group: null,
      namespace: pin.namespace,
      name: pin.name,
    },
    windowMs: LAST_CHANGE_MS,
    show: "changes",
  });
  const watches = useTellMeWhenStore((s) => s.watches);
  const notificationsEnabled = usePinnedServiceNotificationsStore((s) =>
    s.enabledFor(pin)
  );
  const setNotificationOverride = usePinnedServiceNotificationsStore(
    (s) => s.setOverride
  );

  const state = stateOf(
    connections.data,
    connections.error,
    pin,
    connections.isPending
  );
  const tlsOf = useRouteTls(connections.data);
  const routed = useIngressRouting(connections.data);
  const door = useDoorAsk();
  const chains = useMemo(
    () =>
      connections.data
        ? trafficChains(connections.data, t, {
            tlsOf,
            routing: routed.routing,
            door,
          })
        : [],
    [connections.data, t, tlsOf, routed.routing, door]
  );
  const ways = entryPointsOf(connections.data, chains);
  const unread = openQuestionsOf(connections.data);
  const waiting = useMemo(() => waitingFor(watches, pin), [watches, pin]);
  const latest = lastChangeOf(timeline);
  const [allWays, setAllWays] = useState(false);
  const shownWays = allWays ? ways.entries : ways.entries.slice(0, WAYS_SHOWN);

  useShareSection(`pin:${pinKey(pin)}`, () =>
    pinShare(pin, state, ways, unread, latest, waiting, t)
  );

  return (
    <div
      className="flex flex-col rounded border border-hair px-3 py-2.5"
      data-testid="service-card"
    >
      <div className="flex items-baseline gap-2">
        <ObjectLink
          kind={pin.kind}
          name={pin.name}
          namespace={pin.namespace}
          className="truncate text-title font-medium text-fg hover:underline"
        >
          {pin.name}
        </ObjectLink>
        <span className="truncate font-mono text-caption text-fg-fnt">
          {pin.namespace}
        </span>
        <StateWords state={state} verdict={waysVerdict(ways)} t={t} />
        <button
          type="button"
          aria-label={t(
            "services",
            pin.kind === "CronJob"
              ? "notifyUnsupported"
              : notificationsEnabled
                ? "notifyOff"
                : "notifyOn"
          )}
          title={t(
            "services",
            pin.kind === "CronJob"
              ? "notifyUnsupported"
              : notificationsEnabled
                ? "notifyOff"
                : "notifyOn"
          )}
          disabled={pin.kind === "CronJob"}
          onClick={() => setNotificationOverride(pin, !notificationsEnabled)}
          className="-my-2 flex h-10 w-10 flex-none items-center justify-center rounded text-fg-fnt transition-colors hover:bg-hover hover:text-fg-mut active:scale-[0.96] focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-info disabled:cursor-not-allowed disabled:opacity-50"
        >
          {notificationsEnabled && pin.kind !== "CronJob" ? (
            <Bell aria-hidden="true" className="h-3.5 w-3.5" />
          ) : (
            <BellOff aria-hidden="true" className="h-3.5 w-3.5" />
          )}
        </button>
        <button
          type="button"
          aria-label={t("services", "unpin")}
          onClick={onUnpin}
          className="-my-1 -mr-1.5 ml-auto flex h-6 w-6 flex-none items-center justify-center rounded text-fg-fnt transition-colors hover:bg-hover hover:text-fg-mut focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-info"
        >
          <PinOff aria-hidden="true" className="h-3.5 w-3.5" />
        </button>
      </div>

      {state.state === "unread" && (
        <Unknown
          className="mt-1.5"
          question={t("services", "couldNotRead")}
          error={connections.error ?? state.why}
          onRetry={() => void connections.refetch()}
        />
      )}

      {/* The same label track every other block in this app uses, so the
          values line up with the page around the card rather than being
          pushed out by the longest label in it. */}
      <dl className="mt-1.5 grid grid-cols-[minmax(0,132px)_minmax(0,1fr)] gap-x-3 gap-y-1 text-caption">
        <dt className="text-fg-fnt">{t("services", "wayIn")}</dt>
        <dd className="min-w-0 text-fg-mut">
          {connections.isPending ? (
            <Reading>{t("services", "reading")}</Reading>
          ) : !ways.known ? (
            <span className="text-fg-fnt">{t("services", "notReadYet")}</span>
          ) : ways.entries.length === 0 ? (
            <span>{t("services", "nothingPublishes")}</span>
          ) : (
            <ul className="flex flex-col gap-0.5">
              {shownWays.map((way) => (
                <li
                  key={way.key}
                  className="flex min-w-0 items-baseline gap-1.5"
                >
                  {way.url ? (
                    <ExternalLink
                      aria-hidden="true"
                      className="h-3 w-3 flex-none translate-y-px text-fg-fnt"
                    />
                  ) : null}
                  <span className="truncate font-mono text-fg">
                    {way.url ?? way.label}
                  </span>
                  {way.detail ? (
                    <span className="truncate text-fg-fnt">{way.detail}</span>
                  ) : null}
                  {/*
                    Three answers, not two. A way in whose backing nobody
                    read — every URL entry, until a published hop matches it
                    — drew exactly like one confirmed to be serving, on the
                    card whose whole job is to say what is known.
                  */}
                  <WayWord way={way} t={t} />
                </li>
              ))}
              {ways.entries.length > WAYS_SHOWN ? (
                <li>
                  <button
                    type="button"
                    aria-expanded={allWays}
                    onClick={() => setAllWays(!allWays)}
                    className={TOGGLE}
                  >
                    {allWays
                      ? t("action", "showFewer")
                      : t("services", "moreWays", {
                          n: ways.entries.length - WAYS_SHOWN,
                        })}
                  </button>
                </li>
              ) : null}
            </ul>
          )}
        </dd>

        <dt className="text-fg-fnt">{t("services", "lastChange")}</dt>
        {latest && "unplaced" in latest ? (
          // The doubt on a line of its own: at the end of the change's line
          // it was the part cut off, and the row read as this cluster's.
          <dd className="min-w-0 text-fg-mut">
            <span className="block truncate font-mono">
              {rowWords(latest.unplaced, t)}
            </span>
            <span className="block text-warn">
              {t("changes", "journalUnplaced")}
            </span>
          </dd>
        ) : (
          <dd className="min-w-0 truncate text-fg-mut">
            {!latest || !("what" in latest) ? (
              <span className="text-fg-fnt">
                {lastChangeWords(latest, t, (ms) => formatWhen(ms, "moment"))}
              </span>
            ) : (
              <>
                <span className="font-mono">{rowWords(latest, t)}</span>
                <span className="ml-1 text-fg-fnt">
                  <RealtimeAge timestamp={new Date(latest.at).toISOString()} />
                </span>
              </>
            )}
          </dd>
        )}

        {waiting.length > 0 ? (
          <>
            <dt className="text-fg-fnt">{t("services", "waitingOn")}</dt>
            <dd className="min-w-0 truncate text-info">
              {waiting
                .map((watch) => t("tell", ASK_SHORT[watch.ask]))
                .join(" · ")}
            </dd>
          </>
        ) : null}

        {unread.length > 0 ? (
          <>
            <dt className="text-warn">{t("services", "notLookedAt")}</dt>
            <dd
              className="min-w-0 truncate text-fg-fnt"
              title={unread.map((kind) => unreadWhy(kind.why, t)).join("\n")}
            >
              {unread.map((kind) => kind.kind).join(", ")}
            </dd>
          </>
        ) : null}
      </dl>
    </div>
  );
}

/**
 * The state, and the two answers a count of replicas cannot carry.
 *
 * A service somebody deleted and one this token may not read both arrive as
 * no numbers, and drawing either as "0 ready" tells a person their service is
 * down when it is not there, or when nobody looked.
 */
function StateWords({
  state,
  verdict,
  t,
}: {
  state: ServiceState;
  verdict: WaysVerdict | null;
  t: T;
}) {
  if (state.state === "gone") {
    return (
      <span className="flex-none font-mono text-caption text-err">
        {t("services", "gone")}
      </span>
    );
  }
  if (state.state === "reading") {
    return (
      <span className="flex-none text-caption text-fg-fnt">
        {t("services", "reading")}
      </span>
    );
  }
  if (state.state === "unread") {
    return (
      <span
        className="flex-none text-caption text-fg-fnt"
        title={state.why || undefined}
      >
        {t("services", "couldNotRead")}
      </span>
    );
  }
  const count = (
    <span
      className={cn(
        "flex-none font-mono text-caption tabular-nums",
        verdict && verdict.says !== "some"
          ? "text-fg-mut"
          : state.state === "ready"
            ? "text-ok"
            : "text-warn"
      )}
    >
      {t("services", "readyOf", { ready: state.ready, total: state.total })}
    </span>
  );
  return (
    <span className="flex min-w-0 items-baseline gap-1.5">
      {state.state === "short" && state.rollout ? (
        <RolloutBadge rollout={state.rollout} />
      ) : null}
      {count}
      {verdict ? (
        <span
          className={cn(
            "truncate text-caption",
            ROLE_TEXT[VERDICT_ROLE[verdict.says]]
          )}
        >
          {verdictWords(verdict, t)}
        </span>
      ) : null}
    </span>
  );
}
