import { useState } from "react";
import { Outlet } from "@tanstack/react-router";
import { useLocationHref } from "@/hooks/useLocationHref";
import { clusterOf } from "@/lib/links";
import { scopeCacheKey } from "@/lib/namespace-scope";

import { CredentialsExpired } from "./CredentialsExpired";
import { useExpiredCredentials } from "./useExpiredCredentials";
import { DeepLinkBanner } from "./DeepLinkBanner";
import { ScopeMissingNotice, ScopeMissingPage } from "./ScopeMissing";
import { readsScope } from "./scoped-page";
import { NOTHING_MISSING, type ScopeMissing } from "@/hooks/useScopeMissing";
import { ObjectMenu } from "../-object/ObjectMenu";
import { ClusterFrontDoor } from "../../../-components/ClusterFrontDoor";
import { PageSkeleton } from "@/components/ui/skeleton";
import { ScreenShareProvider } from "@/components/share/screen-share";
import { connectingTo, failedAt, useClusterStore } from "@/stores/clusterStore";
import { useScopeTabStore } from "@/stores/scopeTabStore";

/** The route's page, or the one screen that stands in for every page. */
export function PageArea({
  missing: scope = NOTHING_MISSING,
}: {
  /** The namespaces of the scope the cluster does not have. */
  missing?: ScopeMissing;
}) {
  const expired = useExpiredCredentials();
  const pending = useScopeTabStore((s) => s.pendingHref);
  const connection = useClusterStore((s) =>
    s.isConnected ? s.currentContext : null
  );
  const namespace = useClusterStore((s) => scopeCacheKey(s.namespaceScope));
  const [rendered, setRendered] = useState(namespace);
  if (!pending && rendered !== namespace) setRendered(namespace);
  const connecting = useClusterStore(connectingTo);
  const failed = useClusterStore(failedAt);
  // A held cluster coming back: the cache is still the last one's until it lands.
  const returning = useClusterStore((s) => s.pendingContext !== null);
  const href = useLocationHref();
  const path = href.split("?")[0];
  const scoped = readsScope(path);
  // Keep the outlet alive for an ordinary route change. Never mount the old
  // route under another tab's cluster or namespace while the router catches up.
  const catchingUp =
    pending !== null &&
    (!connection ||
      clusterOf(path) !== connection ||
      clusterOf(pending.split("?")[0]) !== connection ||
      (rendered !== namespace && pending !== href));

  // A browser sign-in must stay cancellable even after a 401.
  if (connecting || failed) return <ClusterFrontDoor />;
  // A refused session replaces the page: every list under it would draw its
  // empty state, which is how an expired token said a cluster had no pods.
  if (expired) return <CredentialsExpired expired={expired} />;
  if (catchingUp || returning) return <PageSkeleton className="p-0" />;
  // Nor is a namespace that is not there read as an empty one.
  if (scoped && scope.checking) return <PageSkeleton className="p-0" />;
  return (
    <>
      <DeepLinkBanner />
      <ObjectMenu />
      {scoped && scope.whole ? (
        <ScopeMissingPage missing={scope.missing} />
      ) : (
        <>
          {scope.missing.length > 0 && (
            <ScopeMissingNotice missing={scope.missing} />
          )}
          <ScreenShareProvider>
            <Outlet />
          </ScreenShareProvider>
        </>
      )}
    </>
  );
}
