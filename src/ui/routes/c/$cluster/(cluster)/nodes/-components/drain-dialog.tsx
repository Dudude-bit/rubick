/**
 * The drain, from the click to the last pod, in one dialog.
 *
 * A drain is where a PodDisruptionBudget stops being a number on a workload
 * page and becomes the reason a command sits there, so this names the budget
 * before the click and then stays open and says what is happening — a spinner
 * cannot tell "still going" from "stuck".
 *
 * **It does not block, it tells.** Draining into a spent budget is a
 * legitimate thing to do; the eviction is refused for now and asked again,
 * and a tool that refuses to let you try gets worked around. What it must
 * never do is promise the waiting and then answer a refused eviction with a
 * direct `DELETE` — the one call that consults no budget at all.
 *
 * The two opt-ins decide which pods are in the set, never how they leave it,
 * and both start off, because each one ends something the cluster will not
 * bring back.
 */

import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { Lock } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { DrainOptions } from "@/generated/types";
import type {
  DrainOutcome,
  DrainReport,
  DrainRefusal,
  DrainState,
  RefusedPod,
} from "@/stores/drainStore";
import { useConnections } from "@/hooks/useConnections";
import { useCriticalGate } from "@/hooks/useCriticalGate";
import { budgetRule, drainBlockers } from "@/lib/governance";
import { objectLink } from "@/lib/links";
import { ResourceType } from "@/lib/resource-registry";
import type { en } from "@/i18n/catalogue";
import type { T } from "@/i18n/useT";
import { useT } from "@/i18n/useT";

/** What the operator ticked, alongside the node. */
export type DrainChoices = Omit<DrainOptions, "ignoreDaemonsets"> & {
  /** Ask for a desktop notification when the drain ends, either way. */
  tellMeWhen?: boolean;
};

const REFUSAL_LABEL: Record<DrainRefusal, keyof typeof en.cluster> = {
  notNow: "refusalNotNow",
  nothingWouldReplaceIt: "refusalNothingWouldReplaceIt",
  holdsLocalData: "refusalHoldsLocalData",
  other: "refusalOther",
};

/**
 * Total over the four outcomes, with no fallback on purpose.
 *
 * `drained` normally never reaches this view — the list closes the dialog and
 * says so in a toast. It is still named here: a partial map needs a default,
 * and a default is how a new outcome silently wears an old one's label.
 *
 * `failed` here is not the `failed` phase. That one is the command being
 * refused before any drain existed; this one is a drain that was running and
 * broke, so it arrives with a report of what it had already moved.
 */
const OUTCOME_LABEL: Record<DrainOutcome, keyof typeof en.action> = {
  drained: "nodeIsDrained",
  stopped: "drainStopped",
  cancelled: "drainCancelled",
  failed: "drainFailed",
  refused: "drainRefused",
};

/** Split for the two lists: one is waiting, the other is not going to move. */
const waiting = (pods: RefusedPod[]) =>
  pods.filter((pod) => pod.refusal === "notNow");
const staying = (pods: RefusedPod[]) =>
  pods.filter((pod) => pod.refusal !== "notNow");

export function DrainDialog({
  node,
  state,
  onOpenChange,
  onConfirm,
  onCancelDrain,
  onItsPage = false,
}: {
  /** The node to drain, or `null` for a closed dialog. */
  node: string | null;
  /** Opened from the node's own page, where "Open the node first" leads nowhere. */
  onItsPage?: boolean;
  state: DrainState;
  onOpenChange: (open: boolean) => void;
  onConfirm: (node: string, choices: DrainChoices) => void;
  onCancelDrain: () => void;
}) {
  const t = useT();

  // Closable at every moment, including mid-drain: the panel says leaving the
  // window does not stop the drain, and the node's row reopens this, running
  // drain and all.
  return (
    <Dialog open={!!node} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {t("action", "drainNamed", { name: node ?? "" })}
          </DialogTitle>
        </DialogHeader>
        {state.phase === "idle" ? (
          // Keyed by node so each one starts from a clean pair of opt-ins.
          // Carrying the last node's answers over would be the dialog
          // answering a question this reader was never asked.
          <DrainConfirm
            key={node ?? ""}
            node={node}
            onItsPage={onItsPage}
            t={t}
            onCancel={() => onOpenChange(false)}
            onConfirm={onConfirm}
          />
        ) : (
          <DrainLive
            state={state}
            t={t}
            onStop={onCancelDrain}
            onClose={() => onOpenChange(false)}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

/** Everything read and decided before the drain runs. */
function DrainConfirm({
  node,
  onItsPage,
  t,
  onCancel,
  onConfirm,
}: {
  node: string | null;
  onItsPage: boolean;
  t: T;
  onCancel: () => void;
  onConfirm: (node: string, choices: DrainChoices) => void;
}) {
  const [choices, setChoices] = useState<DrainChoices>({
    evictUnmanagedPods: false,
    evictPodsWithEmptydir: false,
    tellMeWhen: false,
  });
  // Draining a node on a cluster the person marked critical is a change to
  // that cluster, so the drain waits on the cluster's own name — the same gate
  // Scale, Apply and every confirmation use, notice and field inseparable.
  const gate = useCriticalGate(node !== null);

  // Asked for only while the dialog is open: a node's neighbourhood is every
  // pod on it in every namespace, which is not a read to make from a list row.
  const query = useConnections(
    ResourceType.Node,
    node ?? undefined,
    null,
    !!node
  );
  const { blockers, unknown, unread } = drainBlockers(query, t);

  return (
    <>
      {gate.notice}
      <div className="flex flex-col gap-1.5">
        <p className="text-xs text-fg-mut">{t("empty", "drainExplained")}</p>
        {query.isPending && node && (
          <p className="text-caption text-fg-fnt">
            {t("empty", "readingWhatRefusesToMove")}
          </p>
        )}
        {unread !== null && (
          <p className="pt-1 text-xs text-warn">
            {t("empty", "budgetsUnread", { why: unread })}
          </p>
        )}
        {unknown.length > 0 && (
          <p className="pt-1 text-xs text-fg-mut">
            {t("empty", "budgetsNoStatus", {
              names: unknown
                .map(
                  ({ budget }) =>
                    `${budget.object.namespace}/${budget.object.name}`
                )
                .join(", "),
            })}
          </p>
        )}
        {blockers.length > 0 && (
          <div className="flex flex-col gap-1 pt-1">
            <p className="text-xs font-medium text-warn">
              {t("count", "budgetsAllowNoEviction", { n: blockers.length })}
            </p>
            {blockers.map(({ budget, pods }) => (
              <p
                key={`${budget.object.namespace}/${budget.object.name}`}
                className="text-caption text-fg-fnt"
              >
                <span className="font-mono text-fg-mid">
                  {budget.object.namespace}/{budget.object.name}
                </span>
                :{" "}
                {t("empty", "budgetRuleHealthyCovering", {
                  rule: budgetRule(budget.facts, t),
                  healthy: budget.facts.currentHealthy,
                  expected: budget.facts.expectedPods,
                  pods: t("cluster", "podCount", { n: pods }),
                })}
                {budget.facts.cannotAllow && (
                  <span className="text-warn">
                    {" "}
                    {t("empty", "budgetCannotAllow")}
                  </span>
                )}
              </p>
            ))}
          </div>
        )}
        <p className="pt-1 text-caption text-fg-fnt">
          {t("empty", "drainKeepsAsking")}
        </p>
        <div className="flex flex-col border-t border-hair pt-1.5">
          <OptIn
            checked={choices.evictUnmanagedPods}
            onChange={(next) =>
              setChoices((was) => ({ ...was, evictUnmanagedPods: next }))
            }
            label={t("action", "evictUnmanagedPods")}
            explained={t("empty", "evictUnmanagedPodsExplained")}
          />
          <OptIn
            checked={choices.evictPodsWithEmptydir}
            onChange={(next) =>
              setChoices((was) => ({ ...was, evictPodsWithEmptydir: next }))
            }
            label={t("action", "evictPodsWithLocalData")}
            explained={t("empty", "evictPodsWithLocalDataExplained")}
          />
          <OptIn
            checked={choices.tellMeWhen === true}
            onChange={(next) =>
              setChoices((was) => ({ ...was, tellMeWhen: next }))
            }
            label={t("tell", "askDrain")}
            explained={t("tell", "askDrainExplained")}
          />
        </div>
        {node && !onItsPage && (
          <Link
            {...objectLink({ kind: ResourceType.Node, name: node })!}
            className="pt-1 text-caption text-info hover:underline"
          >
            {t("action", "openTheNodeFirst")}
          </Link>
        )}
      </div>
      {gate.input}
      <DialogFooter>
        <Button variant="outline" onClick={onCancel} data-autofocus>
          {t("action", "cancel")}
        </Button>
        <Button
          variant="destructive"
          disabled={gate.blocked}
          onClick={() => node && onConfirm(node, choices)}
        >
          {blockers.length > 0 || unread !== null
            ? t("action", "drainAnyway")
            : t("action", "drain")}
        </Button>
      </DialogFooter>
    </>
  );
}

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
function DrainLive({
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
        <div className="flex flex-col gap-1.5">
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

  if (state.phase === "starting") {
    return (
      <>
        <p className="text-xs text-fg-mut">
          {t("empty", "readingWhatRefusesToMove")}
        </p>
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
  const held = waiting(report.refused);
  const stuck = staying(report.refused);

  return (
    <>
      <div className="flex flex-col gap-1.5">
        {running ? (
          <>
            <p className="text-xs text-fg-mut">
              {t("count", "podsMovedOff", { n: report.evicted })}{" "}
              {held.length > 0 &&
                t("count", "waitingOnPods", { n: held.length })}
            </p>
            {report.leaving > 0 && (
              <p className="text-caption text-fg-fnt">
                {t("count", "podsStillLeaving", { n: report.leaving })}
              </p>
            )}
            {state.attempt > 1 && (
              <p className="text-caption text-fg-fnt">
                {t("action", "drainingAttempt", { n: state.attempt })}
              </p>
            )}
            {state.missed && (
              <p className="text-caption text-warn">
                {t("empty", "drainReportsMissed")}
              </p>
            )}
          </>
        ) : state.outcome === "refused" ? (
          <DrainEnd refused t={t} />
        ) : (
          <p className="text-xs font-medium text-fg-mid">
            {state.outcome
              ? t("action", OUTCOME_LABEL[state.outcome])
              : t("empty", "drainEndingMissed")}
          </p>
        )}

        {!running && (
          <p className="text-xs text-fg-mut">
            {t("count", "podsMovedOff", { n: report.evicted })}{" "}
            {report.refused.length > 0 &&
              t("count", "podsStayedOnTheNode", { n: report.refused.length })}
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
        {stuck.length > 0 && !running && (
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

/** One opt-in, with the consequence under it rather than in a tooltip. */
function OptIn({
  checked,
  onChange,
  label,
  explained,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  explained: string;
}) {
  return (
    <label className="flex cursor-pointer items-start gap-2 py-1">
      <Checkbox
        className="mt-0.5"
        checked={checked}
        onCheckedChange={(next) => onChange(next === true)}
      />
      <span className="flex flex-col gap-0.5">
        <span className="text-xs text-fg-mid">{label}</span>
        <span className="text-caption text-fg-fnt">{explained}</span>
      </span>
    </label>
  );
}
