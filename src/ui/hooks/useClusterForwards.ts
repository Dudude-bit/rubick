/**
 * Bringing a saved port-forward up: on its own when the reader asked for
 * that, and otherwise when they press the row.
 *
 * A forward is a listening socket on this machine and a connection into the
 * cluster, so it is not started just because somebody once pressed a button.
 * But a saved forward always draws its row, tunnel up or down: a row that
 * vanishes is indistinguishable from an integration never set up. `autoStart`
 * decides only whether the reader has to press it.
 */

import { SaidError } from "@/i18n/say";
import { useEffect, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { commands } from "@/lib/commands";
import {
  connectOf,
  forward,
  normalisedSubpath,
  type Forwarded,
} from "@/integrations";
import type { PortForwardSessionInfo, ServiceInfo } from "@/generated/types";
import {
  forwardOf,
  forwardsFor,
  type ForwardPreference,
  useClusterForwardStore,
} from "@/stores/clusterForwardStore";
import { useClusterStore } from "@/stores/clusterStore";

function sameTarget(
  session: PortForwardSessionInfo,
  context: string,
  preference: ForwardPreference
): boolean {
  return (
    session.context === context &&
    session.namespace === preference.namespace &&
    session.via.kind === "service" &&
    session.via.name === preference.service &&
    session.via.port === preference.remotePort
  );
}

function holderOf(
  sessions: readonly PortForwardSessionInfo[],
  context: string,
  preference: ForwardPreference
) {
  const held = sessions.find((s) => s.localPort === preference.localPort);
  if (!held) return "free";
  return sameTarget(held, context, preference) ? "own" : "other";
}

/**
 * The Service a preference names, as it is *now*.
 *
 * Read again rather than stored: its ports can be edited, and a preference
 * carrying a stale port would forward to nothing while looking right.
 */
async function serviceOf(
  preference: ForwardPreference
): Promise<ServiceInfo | null> {
  const services = await commands.listServices({
    namespace: preference.namespace,
    fieldSelector: `metadata.name=${preference.service}`,
    labelSelector: null,
    serviceType: null,
    limit: null,
  });
  return (
    services.find(
      (service) =>
        service.name === preference.service &&
        service.namespace === preference.namespace
    ) ?? null
  );
}

/**
 * Sessions this app has open onto the same Service port, whatever local port
 * they are on.
 *
 * Reconnecting an integration picks a fresh local port and leaves the previous
 * tunnel up behind it: a socket nobody listens to and a cluster connection
 * nobody uses, both alive until the app restarts. They are stopped, not left.
 * Matched by the Service the session forwards through, never by its pod-side
 * port, which is the `targetPort` and not the port the reader chose.
 */
export function orphansIn(
  sessions: readonly PortForwardSessionInfo[],
  context: string,
  preference: ForwardPreference,
  keep: number | null
): string[] {
  return sessions
    .filter(
      (session) =>
        sameTarget(session, context, preference) && session.localPort !== keep
    )
    .map((session) => session.id);
}

function asSaved(preference: ForwardPreference): Forwarded {
  const subpath = normalisedSubpath(preference.subpath);
  return {
    ...preference,
    subpath,
    url: `http://localhost:${preference.localPort}${subpath}`,
  };
}

function addressOf(preference: ForwardPreference) {
  const { namespace, service, remotePort, localPort, subpath } = preference;
  return JSON.stringify([
    namespace,
    service,
    remotePort,
    localPort,
    normalisedSubpath(subpath),
  ]);
}

// The navigation row and the page it opens can ask for the same tunnel at once.
const waking = new Map<string, Promise<Forwarded>>();

export function wake(
  vendorId: string,
  context: string,
  preference: ForwardPreference
): Promise<Forwarded> {
  const attempt = useClusterStore.getState().connectionAttemptId;
  const key = JSON.stringify([
    attempt,
    context,
    vendorId,
    addressOf(preference),
  ]);
  const pending = waking.get(key);
  if (pending) return pending;
  const result = resume(vendorId, context, preference, attempt).finally(() => {
    waking.delete(key);
  });
  waking.set(key, result);
  return result;
}

/**
 * Put a saved forward back up.
 *
 * The local port is kept where it can be, because the integration's address
 * is `http://localhost:<port>` and an address that moves under a connection
 * is worse than a slow one. Where the machine has taken it since — another
 * app, another cluster's tunnel — a free one is chosen and **the connection's
 * address is rewritten to match**. The token and the TLS setting are
 * untouched, since saving without a token keeps the stored one.
 */
async function resume(
  vendorId: string,
  context: string,
  preference: ForwardPreference,
  attempt: number
): Promise<Forwarded> {
  const latest = () =>
    forwardOf(useClusterForwardStore.getState().forwards, context, vendorId);
  const original = latest();
  const address = addressOf(preference);
  const replaced = () => {
    const now = latest();
    return now ? addressOf(now) !== address : original !== undefined;
  };
  const left = () => {
    const now = useClusterStore.getState();
    return (
      now.currentContext !== context ||
      now.connectionAttemptId !== attempt ||
      replaced()
    );
  };
  const sessions = await commands.listPortForwards();
  if (left()) return asSaved(preference);
  const open = holderOf(sessions, context, preference) === "own";
  const service = open ? null : await serviceOf(preference);
  if (left()) return asSaved(preference);
  if (!open && !service) {
    throw new SaidError(
      {
        key: "forwardServiceGone",
        values: { where: `${preference.namespace}/${preference.service}` },
      },
      `${preference.namespace}/${preference.service} is not in this cluster any more, so there is nothing to forward to.`
    );
  }

  for (const id of orphansIn(
    sessions,
    context,
    preference,
    open ? preference.localPort : null
  )) {
    await commands.stopPortForward(id);
    if (left()) return asSaved(preference);
  }
  if (!service) return asSaved(preference);
  const found = await forward(
    context,
    service,
    [preference.remotePort],
    preference.localPort,
    preference.subpath
  );
  let keep = false;
  try {
    if (left()) return asSaved(preference);
    if (found.localPort !== preference.localPort) {
      const connect = connectOf(vendorId);
      if (connect) {
        const saved = await connect.read();
        if (left()) return asSaved(preference);
        await connect.save(context, {
          url: `http://localhost:${found.localPort}${normalisedSubpath(preference.subpath)}`,
          authType: saved?.authType ?? "none",
          token: "",
          insecureTls: saved?.insecureTls ?? false,
        });
      }
    }
    // The save above names the original cluster, even after a tab switch.
    if (replaced()) return asSaved(preference);
    if (
      found.localPort !== preference.localPort ||
      found.remotePort !== preference.remotePort
    ) {
      useClusterForwardStore.getState().remember(context, vendorId, {
        ...(latest() ?? preference),
        localPort: found.localPort,
        remotePort: found.remotePort,
      });
    }
    keep = true;
    return found;
  } finally {
    if (!keep) await commands.stopPortForward(found.sessionId);
  }
}

/**
 * Wake a vendor's saved forward because the reader opened its page.
 *
 * Tunnels die with the app, so after a relaunch the page behind one opens
 * onto "could not ask it anything". Navigating here names the vendor as
 * plainly as pressing its sidebar row would: one attempt per mount, nothing
 * when the tunnel is already up, and the row stays the retry for an attempt
 * that failed.
 */
export function useWakeOnVisit(vendorId: string): void {
  const context = useClusterStore((state) => state.currentContext);
  const forwards = useClusterForwardStore((state) => state.forwards);
  const queryClient = useQueryClient();
  const tried = useRef(false);

  useEffect(() => {
    if (tried.current || context === null) return;
    const preference = forwardOf(forwards, context, vendorId);
    if (!preference) return;
    tried.current = true;
    void (async () => {
      const sessions = await commands.listPortForwards();
      if (holderOf(sessions, context, preference) === "own") return;
      await wake(vendorId, context, preference);
      // Everything asked before the tunnel came up was answered by a dead
      // socket — including the verdict this page opened onto.
      await queryClient.invalidateQueries();
    })().catch(() => undefined);
  }, [context, forwards, vendorId, queryClient]);
}

/**
 * Wake every forward this cluster asked to have up.
 *
 * Mounted once, beside the other shell-level hooks. Runs per context and only
 * for the ones marked `autoStart`; everything else waits to be pressed —
 * except a forward whose address another cluster's tunnel is answering,
 * which would read that cluster's data until this one had its own.
 */
export function useClusterForwards(): void {
  const context = useClusterStore((state) => state.currentContext);
  const isConnected = useClusterStore((state) => state.isConnected);
  const forwards = useClusterForwardStore((state) => state.forwards);
  const queryClient = useQueryClient();
  // One attempt per cluster per session. A forward that could not come up is
  // not retried in a loop behind the reader's back; pressing the row is the
  // retry.
  const tried = useRef(new Set<string>());

  useEffect(() => {
    if (!isConnected || context === null) return;
    const saved = forwardsFor(forwards, context);
    if (saved.length === 0) return;
    let left = false;
    void commands
      .listPortForwards()
      .then((sessions) => {
        if (left) return;
        for (const [vendorId, preference] of saved) {
          const borrowed = holderOf(sessions, context, preference) === "other";
          const key = `${context}/${vendorId}`;
          if (!borrowed && (!preference.autoStart || tried.current.has(key)))
            continue;
          tried.current.add(key);
          void wake(vendorId, context, preference)
            // Anything asked before the tunnel came up was answered by a dead
            // socket and cached as such; the probe and every page verdict have
            // to be asked again now that there is somewhere to ask.
            .then(() => queryClient.invalidateQueries())
            .catch(() => undefined);
        }
      })
      .catch(() => undefined);
    return () => {
      left = true;
    };
  }, [context, isConnected, forwards, queryClient]);
}
