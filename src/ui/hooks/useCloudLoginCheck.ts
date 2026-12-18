import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import type { CloudLoginCheck, CloudLoginTarget } from "@/generated/types";
import { commands } from "@/lib/commands";
import { useClusterStore } from "@/stores/clusterStore";

export const LOGIN_CHECK_SECONDS = 5;
const WATCH_MS = 5 * 60_000;

type Status = CloudLoginCheck | "idle" | "watching" | "stopped" | "existing";

export function useCloudLoginCheck(
  context: string,
  target: CloudLoginTarget | undefined,
  browser: boolean,
  onStart?: () => void
) {
  const session = useMemo(
    () => ({ context, target, browser }),
    [context, target, browser]
  );
  const [progress, setProgress] = useState<{
    session: typeof session;
    status: Status;
    checking: boolean;
  }>();
  const start = useRef<(current: typeof session, manual: boolean) => void>(
    () => {}
  );
  const closeDialog = useEffectEvent(() => onStart?.());

  useEffect(() => {
    const { context, target, browser } = session;
    if (!target) return;
    let active = true;
    let busy = false;
    let deadline = Date.now() + WATCH_MS;
    let timer: ReturnType<typeof setTimeout>;
    let status: Status = browser ? "watching" : "idle";
    const show = (next: Status, checking = false) => {
      status = next;
      setProgress({ session, status, checking });
    };
    // A cached session may belong to the account being replaced. An
    // automatic check needs to see a transition to signed in first.
    let sawSignOut = false;
    const schedule = () => {
      timer = setTimeout(() => {
        if (Date.now() >= deadline) show("stopped");
        else void check(false);
      }, LOGIN_CHECK_SECONDS * 1000);
    };
    const check = async (manual: boolean) => {
      if (!active || busy) return;
      busy = true;
      show(status, true);
      const resume = manual || sawSignOut;
      const result = await commands
        .checkCloudLogin(context, target, browser && resume)
        .catch(() => "unknown" as const);
      if (!active) return;
      busy = false;
      if (result === "ready") {
        if (!resume) {
          show("existing");
          return;
        }
        active = false;
        show("ready");
        if (!browser) {
          void useClusterStore
            .getState()
            .connect(context, { login: target, alreadySignedIn: true });
          closeDialog();
        }
        return;
      }
      show(result);
      sawSignOut = result === "waiting";
      if (sawSignOut || result === "timedOut" || result === "unknown")
        schedule();
    };
    start.current = (current, manual) => {
      if (current !== session || !active || busy) return;
      clearTimeout(timer);
      deadline = Date.now() + WATCH_MS;
      if (!manual) {
        sawSignOut = false;
        status = "watching";
      }
      void check(manual);
    };
    if (browser) timer = setTimeout(() => void check(false), 0);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [session]);

  const current = progress?.session === session ? progress : undefined;
  return {
    status:
      current?.status ?? (browser ? ("watching" as const) : ("idle" as const)),
    checking: current?.checking ?? false,
    checkNow: () => start.current(session, true),
    watch: () => start.current(session, false),
  };
}
