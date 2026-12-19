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
import { DrainLive } from "@/components/DrainLive";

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
import type { DrainState } from "@/stores/drainStore";
import { useConnections } from "@/hooks/useConnections";
import { useCriticalGate } from "@/hooks/useCriticalGate";
import { budgetRule, drainBlockers } from "@/lib/governance";
import { objectLink } from "@/lib/links";
import { ResourceType } from "@/lib/resource-registry";
import type { T } from "@/i18n/useT";
import { useT } from "@/i18n/useT";

/** What the operator ticked, alongside the node. */
export type DrainChoices = Omit<DrainOptions, "ignoreDaemonsets"> & {
  /** Ask for a desktop notification when the drain ends, either way. */
  tellMeWhen?: boolean;
};

export function DrainDialog({
  node,
  state,
  onOpenChange,
  onConfirm,
  onCancelDrain,
  blocked,
  previous,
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
  blocked?: string;
  previous?: string;
}) {
  const t = useT();

  // Closable at every moment, including mid-drain: the panel says leaving the
  // window does not stop the drain, and the node's row reopens this, running
  // drain and all.
  return (
    <Dialog open={!!node} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="pr-6 wrap-anywhere">
            {t("action", "drainNamed", { name: node ?? "" })}
          </DialogTitle>
          {previous && (
            <p className="text-xs text-warn wrap-anywhere">{previous}</p>
          )}
        </DialogHeader>
        {state.phase === "idle" ? (
          // Keyed by node so each one starts from a clean pair of opt-ins.
          // Carrying the last node's answers over would be the dialog
          // answering a question this reader was never asked.
          <DrainConfirm
            key={node ?? ""}
            node={node}
            onItsPage={onItsPage}
            blocked={blocked}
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
  blocked,
  t,
  onCancel,
  onConfirm,
}: {
  node: string | null;
  onItsPage: boolean;
  blocked?: string;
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
    !!node && !blocked
  );
  const { blockers, unknown, unread } = drainBlockers(query, t);

  return (
    <>
      {gate.notice}
      <div className="flex flex-col gap-1.5">
        <p className="text-xs text-fg-mut">{t("empty", "drainExplained")}</p>
        {query.isPending &&
          query.fetchStatus === "fetching" &&
          node &&
          !blocked && (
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
      {blocked && (
        <p role="status" className="text-xs text-warn">
          {blocked}
        </p>
      )}
      <DialogFooter>
        <Button variant="outline" onClick={onCancel} data-autofocus>
          {t("action", "cancel")}
        </Button>
        <Button
          variant="destructive"
          disabled={gate.blocked || !!blocked}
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
