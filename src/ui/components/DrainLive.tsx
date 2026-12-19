import { Lock } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { entriesOf, entryOf } from "@/lib/named";
import {
  forgetDrain,
  stopDrainByKey,
  useDrainStore,
  type DrainOutcome,
  type DrainReport,
  type DrainRefusal,
  type DrainState,
  type RefusedPod,
} from "@/stores/drainStore";
import type { en } from "@/i18n/catalogue";
import { useT, type T } from "@/i18n/useT";

/** The replacement may not even have that node, so the former drain remains reachable outside its page. */
export function PreviousDrains() {
  const t = useT();
  const { detached, shown, drains } = useDrainStore();
  const previous = entriesOf(detached).filter(([key]) => key !== shown);
  if (!previous.length) return null;
  return (
    <div className="fixed right-3 bottom-10 z-40 flex max-h-[35vh] max-w-[calc(100vw-1.5rem)] flex-col gap-1 overflow-y-auto p-1 scrollbar-lane">
      {previous.map(([key, context]) => {
        const state = entryOf(drains, key);
        if (!state || state.phase === "idle") return null;
        const title = t("action", "previousDrain", {
          context,
          name: state.node,
        });
        return (
          <Dialog
            key={key}
            onOpenChange={(open) => {
              useDrainStore.setState({ readingPrevious: open ? key : null });
              if (!open) forgetDrain(key);
            }}
          >
            <DialogTrigger asChild>
              <Button
                size="sm"
                variant="outline"
                className="h-auto min-h-8 max-w-sm shrink-0 justify-start bg-raise py-1 text-left whitespace-normal shadow-pop wrap-anywhere"
              >
                {title}
              </Button>
            </DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle className="pr-6 wrap-anywhere">
                  {title}
                </DialogTitle>
              </DialogHeader>
              <DrainLive
                state={state}
                t={t}
                onClose={() => forgetDrain(key)}
                onStop={() => void stopDrainByKey(key)}
              />
            </DialogContent>
          </Dialog>
        );
      })}
    </div>
  );
}

const REFUSAL_LABEL: Record<DrainRefusal, keyof typeof en.cluster> = {
  notNow: "refusalNotNow",
  nothingWouldReplaceIt: "refusalNothingWouldReplaceIt",
  holdsLocalData: "refusalHoldsLocalData",
  unanswered: "refusalUnanswered",
  other: "refusalOther",
};

/** A failed start has no report. A failed drain still reports what it moved. */
const OUTCOME_LABEL: Record<DrainOutcome, keyof typeof en.action> = {
  drained: "nodeIsDrained",
  stopped: "drainStopped",
  cancelled: "drainCancelled",
  failed: "drainFailed",
  refused: "drainRefused",
  unanswered: "drainUnanswered",
};

const waiting = (pods: RefusedPod[]) =>
  pods.filter((pod) => pod.refusal === "notNow");
const staying = (pods: RefusedPod[]) =>
  pods.filter(
    (pod) => pod.refusal !== "notNow" && pod.refusal !== "unanswered"
  );

/** A drain the cluster said no to is a lock in amber, not a red break. */
function DrainEnd({ refused, t }: { refused: boolean; t: T }) {
  return refused ? (
    <p className="inline-flex items-center gap-1.5 text-xs font-medium text-warn">
      <Lock className="h-3 w-3 flex-none" aria-hidden="true" />
      {t("action", "drainRefused")}
    </p>
  ) : (
    <p className="text-xs font-medium text-bad">{t("action", "drainFailed")}</p>
  );
}

/** The drain while it runs, and where it ended. */
export function DrainLive({
  state,
  t,
  onStop,
  onClose,
}: {
  state: DrainState;
  t: T;
  onStop: () => void;
  onClose: () => void;
}) {
  if (state.phase === "idle") return null;

  if (state.phase === "failed") {
    return (
      <>
        <div className="flex flex-col gap-1.5 wrap-anywhere">
          <DrainEnd refused={state.refused} t={t} />
          <p className="text-caption text-fg-fnt">{state.message}</p>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {t("action", "close")}
          </Button>
        </DialogFooter>
      </>
    );
  }

  const stop = (state.phase === "starting" || state.phase === "running") &&
    state.stop && (
      <p
        role="status"
        className={
          state.stop === "failed" ? "text-xs text-warn" : "text-xs text-fg-mut"
        }
      >
        {t(
          "action",
          state.stop === "failed" ? "drainStopUnconfirmed" : "drainStopping"
        )}
      </p>
    );
  if (state.phase === "starting") {
    return (
      <>
        {stop || (
          <p className="text-xs text-fg-mut">
            {t("empty", "readingWhatRefusesToMove")}
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onStop}>
            {t("action", "stopDraining")}
          </Button>
        </DialogFooter>
      </>
    );
  }

  const running = state.phase === "running";
  const report = state.report;
  const neverStarted = !running && state.neverStarted;
  if (!report)
    return (
      <>
        <p role="status" className="text-xs text-fg-mid">
          {t("empty", neverStarted ? "drainNotStarted" : "drainReportMissing")}
        </p>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {t("action", "close")}
          </Button>
        </DialogFooter>
      </>
    );
  const moved = Math.max(0, report.evicted - report.leaving);
  const held = waiting(report.refused);
  const stuck = staying(report.refused);
  const unknown = report.refused.filter((pod) => pod.refusal === "unanswered");
  const refused = held.length + stuck.length;
  const checkNode =
    report.cordonUnanswered ||
    unknown.length > 0 ||
    (!running &&
      ((state.outcome === "cancelled" && report.leaving > 0) ||
        state.outcome === "unanswered" ||
        state.outcome === null));
  const showMoved = moved > 0 || !checkNode;
  const remaining = running ? held.length : refused;
  const summary = (showMoved || remaining > 0) && (
    <p className="text-xs text-fg-mut">
      {showMoved && t("count", "podsMovedOff", { n: moved })}{" "}
      {remaining > 0 &&
        t("count", running ? "waitingOnPods" : "podsRefusedOrSkipped", {
          n: remaining,
        })}
    </p>
  );

  return (
    <>
      <div className="flex flex-col gap-1.5 wrap-anywhere">
        {stop}
        {running ? (
          <>
            {state.attempt > 0
              ? summary
              : !state.missed &&
                !state.stop && (
                  <p className="text-xs text-fg-mut">
                    {t("empty", "readingWhatRefusesToMove")}
                  </p>
                )}
            {state.attempt > 1 && (
              <p className="text-caption text-fg-fnt">
                {t("action", "drainingAttempt", { n: state.attempt })}
              </p>
            )}
            {state.missed && (
              <p className="text-caption text-warn">
                {t(
                  "empty",
                  state.attempt === 0
                    ? "drainFirstReportMissing"
                    : "drainReportsMissed"
                )}
              </p>
            )}
          </>
        ) : state.outcome === "refused" ? (
          <DrainEnd refused t={t} />
        ) : (
          <p
            className={
              state.outcome === "drained"
                ? "text-xs font-medium text-ok"
                : "text-xs font-medium text-fg-mid"
            }
          >
            {state.outcome === "cancelled" && state.stoppedByUser
              ? t("action", "drainStoppedByYou")
              : state.outcome
                ? t("action", OUTCOME_LABEL[state.outcome])
                : t("empty", "drainEndingMissed")}
          </p>
        )}

        {!running && summary}
        {report.leaving > 0 && (
          <p className="text-caption text-fg-fnt">
            {t("count", "podsStillLeaving", { n: report.leaving })}
          </p>
        )}
        {unknown.length > 0 && (
          <p className="text-xs text-fg-mid">
            {t("count", "unansweredEvictions", { n: unknown.length })}
          </p>
        )}
        <PodLines pods={unknown} t={t} />
        {checkNode && (
          <p className="text-caption text-warn">
            {t("empty", "drainCheckNode")}
          </p>
        )}

        <PodLines pods={held} t={t} />
        {held.length > 0 && (
          <p className="text-caption text-fg-fnt">
            {t("empty", "notNowExplained")}
          </p>
        )}
        {running && held.length > 0 && (
          <p className="text-caption text-fg-fnt">
            {t("empty", "waitingOnTheseExplained")}
          </p>
        )}

        <PodLines pods={stuck} t={t} />
        {stuck.length > 0 &&
          !running &&
          !checkNode &&
          state.outcome === "stopped" && (
            <p className="text-caption text-fg-fnt">
              {t("empty", "stoppedExplained")}
            </p>
          )}

        <Counts report={report} t={t} />
        {!running && state.message && (
          <p className="text-caption text-fg-fnt">{state.message}</p>
        )}
      </div>
      <DialogFooter>
        {running ? (
          <Button variant="outline" onClick={onStop}>
            {t("action", "stopDraining")}
          </Button>
        ) : (
          <Button variant="outline" onClick={onClose}>
            {t("action", "close")}
          </Button>
        )}
      </DialogFooter>
    </>
  );
}

function PodLines({ pods, t }: { pods: RefusedPod[]; t: T }) {
  if (pods.length === 0) return null;
  return (
    <div className="flex flex-col gap-1 pt-1">
      {pods.map((pod) => (
        <p
          key={`${pod.namespace}/${pod.name}`}
          className="text-caption text-fg-fnt"
        >
          <span className="font-mono text-fg-mid">
            {pod.namespace}/{pod.name}
          </span>
          : {pod.message ?? t("cluster", REFUSAL_LABEL[pod.refusal])}
        </p>
      ))}
    </div>
  );
}

/** The rest of what was on the node, so the counts add up to what was there. */
function Counts({ report, t }: { report: DrainReport; t: T }) {
  return (
    <>
      {report.daemonsetPodsLeft > 0 && (
        <p className="text-caption text-fg-fnt">
          {t("count", "daemonsetPodsStay", { n: report.daemonsetPodsLeft })}
        </p>
      )}
      {report.staticPodsLeft > 0 && (
        <p className="text-caption text-fg-fnt">
          {t("count", "staticPodsStay", { n: report.staticPodsLeft })}
        </p>
      )}
      {report.alreadyGone > 0 && (
        <p className="text-caption text-fg-fnt">
          {t("count", "podsHadAlreadyLeft", { n: report.alreadyGone })}
        </p>
      )}
    </>
  );
}
