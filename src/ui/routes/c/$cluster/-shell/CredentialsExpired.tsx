/**
 * The screen for a session the cluster has stopped accepting.
 *
 * It replaces the whole page because the whole page is wrong. A `401` is not
 * about the request that got it: the token this window was built with is
 * refused for everything, so every list, every count and every chart behind
 * this is empty or stale — and a failed list renders its *empty* state, which
 * tells the reader on every screen at once that their cluster has no pods in
 * it. A banner over a page of zeroes leaves the zeroes on screen.
 *
 * Not `ClusterFrontDoor`: that is for a window with no cluster and answers
 * with the list to pick from. This reader has a cluster, knows which one, and
 * needs to be let back in — so the screen names the cluster, says what expired
 * and when, gives the API server's own sentence for anyone who has to paste it
 * somewhere, and offers one button.
 *
 * `auth::renew` means this screen is no longer the only ending, and the
 * reader is owed which one it was. The sentence comes from a total map; a
 * state with nothing to say says nothing rather than borrow a neighbour's.
 */

import { CloudLogin } from "@/components/cluster/CloudLogin";
import { useCloudLogin } from "@/hooks/useCloudLogin";
import { ErrorDetails } from "@/components/ui/error-details";
import { KeyRound } from "lucide-react";

import { Button } from "@/components/ui/button";
import { EmptyPage } from "@/components/ui/empty-page";
import { useClusterInfo } from "@/hooks/useClusterInfo";
import { useRenewal } from "@/hooks/useCredentialRenewal";
import { useRealtimeAge } from "@/hooks/useRealtimeAge";
import { verbatim } from "@/lib/error-utils";
import { useClusterStore } from "@/stores/clusterStore";
import type { ExpiredCredentials } from "@/lib/credentials";
import type { Renewal } from "@/generated/types";
import type { en } from "@/i18n/catalogue";
import { useT } from "@/i18n/useT";

/** Total by construction: a new `Renewal` will not compile until it is here. */
const WHY: Record<Renewal, keyof typeof en.cluster> = {
  scheduled: "renewalWasScheduled",
  noDeadline: "renewalNoDeadline",
  passed: "renewalPassed",
  needsYou: "renewalNeedsYouBody",
  failed: "renewalFailed",
  ranOut: "renewalRanOut",
  lastChance: "renewalLastChance",
  delegated: "renewalDelegated",
  unknown: "renewalUnknown",
};

export function CredentialsExpired({
  expired,
}: {
  expired: ExpiredCredentials;
}) {
  const t = useT();
  const context = useClusterStore((state) => state.currentContext);
  const connect = useClusterStore((state) => state.connect);
  const isAuthenticating = useClusterStore((state) => state.isAuthenticating);
  const { data: info } = useClusterInfo();
  const renewal = useRenewal();
  const { data: login, isLoading, retry } = useCloudLogin(context);

  // When the plugin named a deadline at connect this is the real one; where it
  // named none, how long ago the refusal arrived is the only honest timing
  // this screen has, and it is described as that rather than as an expiry.
  const deadline = info?.credentials_expire_at ?? null;
  const since = useRealtimeAge(deadline ?? new Date(expired.at).toISOString());

  return (
    <EmptyPage
      icon={KeyRound}
      title={
        context
          ? t("cluster", "sessionRefusedNamed", { context })
          : t("cluster", "sessionRefused")
      }
      body={`${
        deadline
          ? t("cluster", "credentialsExpiredAgo", { since })
          : t("cluster", "credentialsRefusedAgo", { since })
      }${login || isLoading ? "" : t("cluster", "credentialsExpiredBody")}`}
    >
      {context && (login || isLoading || retry) && (
        <CloudLogin context={context} login={login} retry={retry} />
      )}
      {!login && !isLoading && (
        <Button
          size="sm"
          pending={isAuthenticating}
          onClick={() => {
            if (context) void connect(context);
          }}
        >
          {isAuthenticating
            ? t("cluster", "signingIn")
            : t("cluster", "signInAgain")}
        </Button>
      )}
      <ErrorDetails
        className="mt-1 w-full"
        text={[t("cluster", WHY[renewal]), verbatim(expired.reason)]
          .filter(Boolean)
          .join("\n")}
      />
    </EmptyPage>
  );
}
