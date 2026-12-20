import {
  Ban,
  KeyRound,
  SearchX,
  ShieldX,
  SquareTerminal,
  TimerOff,
  WifiOff,
  type LucideIcon,
} from "lucide-react";

import type { ConnectFailure } from "@/generated/types";
import { useT, type T } from "@/i18n/useT";
import { useClusterStore, type ConnectFailed } from "@/stores/clusterStore";

export const AUTH_TOAST_DURATION_MS = 10 * 60 * 1000;

export function isSignInFailure(kind: ConnectFailure | undefined) {
  return (
    kind === "signIn" ||
    kind === "signInTimeout" ||
    kind === "signInCancelled" ||
    kind === "signInWindowFailed"
  );
}

export const FAILURE: Record<
  ConnectFailure,
  {
    icon: LucideIcon;
    title: "didNotAnswer" | "couldNotConnect";
    line:
      | "failDns"
      | "failRefused"
      | "failTimeout"
      | "failTls"
      | "failCredentials"
      | "failSignIn"
      | "failSignInTimeout"
      | "failSignInWindow"
      | "loginCancelled"
      | "notReachable";
  }
> = {
  dns: { icon: SearchX, title: "couldNotConnect", line: "failDns" },
  refused: { icon: Ban, title: "couldNotConnect", line: "failRefused" },
  timeout: { icon: TimerOff, title: "didNotAnswer", line: "failTimeout" },
  tls: { icon: ShieldX, title: "couldNotConnect", line: "failTls" },
  credentials: {
    icon: KeyRound,
    title: "couldNotConnect",
    line: "failCredentials",
  },
  signIn: {
    icon: SquareTerminal,
    title: "couldNotConnect",
    line: "failSignIn",
  },
  signInTimeout: {
    icon: TimerOff,
    title: "couldNotConnect",
    line: "failSignInTimeout",
  },
  signInWindowFailed: {
    icon: SquareTerminal,
    title: "couldNotConnect",
    line: "failSignInWindow",
  },
  signInCancelled: {
    icon: Ban,
    title: "couldNotConnect",
    line: "loginCancelled",
  },
  unknown: { icon: WifiOff, title: "didNotAnswer", line: "notReachable" },
};

/** The server's host and port, which name the machine without a path. */
function hostOf(server: string | null | undefined): string | null {
  if (!server) return null;
  try {
    return new URL(server).host || null;
  } catch {
    return null;
  }
}

/** The program a credential plugin runs, without the directory it lives in. */
function pluginOf(command: string | null | undefined): string | null {
  const program = command?.trim().split(/\s+/)[0];
  return program ? (program.split(/[\\/]/).pop() ?? null) : null;
}

export function useConnectionError() {
  const t = useT();
  return useClusterStore((s) =>
    s.loginError ? t("cluster", s.loginError) : s.error
  );
}

export function failureLine(
  t: T,
  failure: ConnectFailure | ConnectFailed,
  context: string,
  server: string | null | undefined,
  exec: string | null | undefined
): string {
  if (typeof failure !== "string") {
    if (failure.loginError) return t("cluster", failure.loginError);
    failure = failure.kind;
  }
  const host = hostOf(server) ?? context;
  if (failure === "signIn") {
    const plugin = pluginOf(exec);
    return plugin
      ? t("cluster", "failPlugin", { plugin })
      : t("cluster", "failSignIn");
  }
  return t("cluster", FAILURE[failure].line, { host, context });
}
