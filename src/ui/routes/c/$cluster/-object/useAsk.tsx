import { useEffect, useRef, useState, type ReactNode } from "react";

import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { toast } from "@/components/ui/use-toast";
import { entryOf } from "@/lib/named";
import {
  ASK_OF,
  isOpen,
  MAX_WATCHES_PER_CLUSTER,
  OUTCOME_DEADLINE_MS,
  type After,
  type Watch,
  type WatchKind,
} from "@/lib/tell-me-when";
import { useClusterStore } from "@/stores/clusterStore";
import { useTellMeWhenStore } from "@/stores/tellMeWhenStore";
import { useT } from "@/i18n/useT";

export interface AskTarget {
  kind: WatchKind;
  namespace: string | null;
  name: string;
  sessionId?: string;
  crd?: Watch["crd"];
}

interface Request {
  watch: Watch;
  connection: string | null;
  stillOpen?: () => boolean;
  verify?: () => Promise<boolean>;
}

type Ask = (
  target: AskTarget,
  after?: After,
  stillOpen?: () => boolean,
  verify?: () => Promise<boolean>
) => void;

function matches(w: Watch, context: string | null, target: AskTarget) {
  return (
    w.context === context &&
    w.kind === target.kind &&
    w.namespace === target.namespace &&
    w.name === target.name &&
    w.sessionId === target.sessionId &&
    isOpen(w)
  );
}

function access(request: Request, active = useClusterStore.getState()) {
  const { watch, connection, stillOpen, verify } = request;
  const live = stillOpen?.();
  if (live === false) return "closed";

  const here = watch.context === active.currentContext;
  const focused = here && connection === active.sessionId;
  if (focused && (active.isConnected || (!verify && watch.kind !== "Node")))
    return "interactive";

  // The operation answers by id. A missing focus reply is not a new owner.
  if (
    watch.kind !== "Node" ||
    !watch.sessionId ||
    !connection ||
    !live ||
    verify
  )
    return "closed";
  const owner =
    (here ? active.sessionId : null) ??
    entryOf(active.lastSessions, watch.context);
  return owner !== undefined && owner !== connection ? "closed" : "byId";
}

function current(request: Request, active = useClusterStore.getState()) {
  return access(request, active) === "interactive";
}

function keep(previous: Watch, next: Watch) {
  if (!next.after) return true;
  const before = previous.after?.applied;
  const after = next.after.applied;
  if (
    before &&
    after &&
    before.uid === after.uid &&
    before.generation !== after.generation
  )
    return before.generation > after.generation;
  return (
    (previous.after?.askedAt ?? previous.startedAt) >
    (next.after.askedAt ?? next.startedAt)
  );
}

function label(target: AskTarget) {
  return `${target.kind} · ${target.namespace ? `${target.namespace}/` : ""}${target.name}`;
}

function timing(after: Watch["after"]) {
  const startedAt = Date.now();
  return {
    startedAt,
    deadline: after ? startedAt + OUTCOME_DEADLINE_MS : null,
  };
}

/**
 * The one way a "tell me when" is started, from any surface.
 *
 * Adding past the cap opens a dialog listing what is being watched and asks
 * which to give up; nothing is dropped on the person's behalf. `dialog` is
 * mounted by the caller beside its other dialogs.
 */
export function useAsk(): {
  ask: Ask;
  stop: (target: AskTarget) => void;
  watching: (target: AskTarget) => boolean;
  dialog: ReactNode;
} {
  const t = useT();
  const context = useClusterStore((s) => s.currentContext);
  const connection = useClusterStore((s) => s.sessionId);
  const watches = useTellMeWhenStore((s) => s.watches);
  // One Apply can ask about several documents before the next render.
  const queue = useRef<Request[]>([]);
  const [pending, setPending] = useState<Request>();
  const [dropId, setDropId] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const reselect = useRef<Request | null>(null);
  const update = (next: Request[]) => {
    if (queue.current[0] !== next[0]) {
      setDropId(null);
      setChecking(false);
    }
    queue.current = next;
    setPending(next[0]);
  };
  const notStarted = (targets: AskTarget[]) =>
    toast({
      title: t("tell", "watchNotStarted", {
        name: targets.map(label).join(", "),
      }),
    });
  const discard = (item: Request, rejected = false) => {
    if (!queue.current.includes(item)) return;
    const skipped: Watch[] = [];
    const rest = queue.current.filter((entry) => {
      if (entry !== item && current(entry)) return true;
      if (entry.verify && (entry !== item || rejected))
        skipped.push(entry.watch);
      return false;
    });
    update(rest);
    if (skipped.length) notStarted(skipped);
  };

  const ask: Ask = (target, after, stillOpen, verify) => {
    if (!context) return;
    const start = timing(after);
    const watch: Watch = {
      id: crypto.randomUUID(),
      context,
      kind: target.kind,
      namespace: target.namespace,
      name: target.name,
      ask: ASK_OF[target.kind],
      ...start,
      status: { state: "watching" },
      baseline: null,
      sessionId: target.sessionId,
      crd: target.crd,
      after: after
        ? { ...after, askedAt: after.askedAt ?? start.startedAt }
        : null,
    };
    const request = { watch, connection, stillOpen, verify };
    const permission = access(request);
    if (permission === "closed") {
      if (verify) notStarted([target]);
      return;
    }
    const store = useTellMeWhenStore.getState();
    if (permission === "byId") {
      if (store.add(watch) === "full")
        toast({
          title: t("action", "inCluster", {
            context,
            text: t("tell", "full", { max: MAX_WATCHES_PER_CLUSTER }),
          }),
          description: label(target),
        });
      return;
    }
    const waiting = queue.current.find((entry) =>
      matches(entry.watch, context, target)
    );
    const active = store.watches.find((w) => matches(w, context, target));
    if (
      (waiting && current(waiting) && keep(waiting.watch, watch)) ||
      (active && keep(active, watch))
    )
      return;
    if (active) store.replace(active.id, watch);
    else if (store.add(watch) === "full") {
      update(
        waiting
          ? queue.current.map((entry) => (entry === waiting ? request : entry))
          : [...queue.current, request]
      );
      return;
    }
    if (waiting) discard(waiting);
  };

  const stop = (target: AskTarget) => {
    const store = useTellMeWhenStore.getState();
    const found = store.watches.find((w) => matches(w, context, target));
    if (found) store.remove(found.id);
  };

  const live = useClusterStore((state) => !pending || current(pending, state));
  useEffect(() => {
    return () => {
      queue.current = [];
    };
  }, []);
  useEffect(() => {
    if (pending && !live) discard(pending, true);
  });

  const open = pending
    ? watches.filter((w) => w.context === context && isOpen(w))
    : [];
  const spare = open.length < MAX_WATCHES_PER_CLUSTER;
  const selected = spare ? null : open.find((w) => w.id === dropId);
  const confirm = async () => {
    if (!pending || queue.current[0] !== pending) return;
    if (!current(pending)) return discard(pending, true);
    if (pending.verify) {
      setChecking(true);
      let verified = false;
      try {
        verified = await pending.verify();
      } catch {
        // A failed read is not permission to replace a reminder.
      }
      if (queue.current[0] !== pending) return;
      setChecking(false);
      if (!verified || !current(pending)) return discard(pending, true);
    }
    const store = useTellMeWhenStore.getState();
    const held = store.watches.filter(
      (w) => w.context === pending.watch.context && isOpen(w)
    );
    if (
      selected
        ? !held.some(
            (w) =>
              w.id === selected.id && matches(w, selected.context, selected)
          )
        : held.length >= MAX_WATCHES_PER_CLUSTER
    ) {
      reselect.current = pending;
      setDropId(null);
      return;
    }
    const watch = { ...pending.watch, ...timing(pending.watch.after) };
    if (store.add(watch) === "full" && selected)
      store.replace(selected.id, watch);
  };
  const dialog =
    pending && live ? (
      <ConfirmDialog
        key={pending.watch.id}
        open
        title={t("tell", "pendingTarget", { name: label(pending.watch) })}
        description={spare ? undefined : t("tell", "fullBody")}
        confirmLabel={spare ? undefined : t("tell", "swap")}
        cancelLabel={t("tell", "keepAll")}
        confirmDisabled={!spare && !selected}
        onOpenChange={(next) => {
          if (next) return;
          if (reselect.current === pending) reselect.current = null;
          else discard(pending);
        }}
        onConfirm={confirm}
      >
        {!spare && (
          <>
            <p className="text-title">
              {t("tell", "full", { max: MAX_WATCHES_PER_CLUSTER })}
            </p>
            <RadioGroup
              value={dropId ?? ""}
              onValueChange={setDropId}
              disabled={checking}
              className="max-h-[280px] overflow-auto"
            >
              {open.map((w) => (
                <label
                  key={w.id}
                  className="flex cursor-pointer items-center gap-2 py-1 text-xs"
                >
                  <RadioGroupItem value={w.id} />
                  <span className="min-w-0 wrap-anywhere font-mono">
                    {label(w)}
                  </span>
                </label>
              ))}
            </RadioGroup>
          </>
        )}
      </ConfirmDialog>
    ) : null;
  return {
    ask,
    stop,
    watching: (target) => watches.some((w) => matches(w, context, target)),
    dialog,
  };
}
