/**
 * Who delivered these objects — asked of every delivery controller the cluster
 * has, and of nothing at all when it has none.
 *
 * ## What this costs on a five-hundred-row list
 *
 * One call per installed controller, per page. Not per row: the claim is a
 * label the list already fetched, so "is this delivered" is free and works in a
 * table; only *confirming* the claim needs the owner, and the owners are read
 * once and shared across every row. A page of five hundred Deployments on a
 * cluster running both Argo and Flux costs three list calls — one for
 * Applications, one for Kustomizations, one for HelmReleases — and the rest is
 * map lookups. A page where nothing carries a delivery label costs **zero**
 * calls, because each vendor checks the labels before it reads anything.
 *
 * ## Why it asks everybody
 *
 * `useCapability` answers with the first provider, which is right for a
 * question with one answer. Delivery is not one: Argo and Flux are routinely
 * installed side by side, and an object claimed by both is a real and bad state
 * — two controllers each undoing the other — that a first-hit lookup could
 * never see.
 */

import { useT, type T } from "@/i18n/useT";
import { useCallback, useMemo } from "react";
import {
  hashKey,
  useQueries,
  type UseQueryResult,
} from "@tanstack/react-query";

import {
  deliveryKey,
  useCapabilityProviders,
  type Delivery,
  type DeliveryQuery,
} from "@/integrations";
import {
  deliveryIntercept,
  deliveryApplyIntercept,
  type DeliveryIntercept,
} from "@/lib/delivery";
import { queryKeys } from "@/lib/query-keys";
import { ERROR_CODES } from "@/lib/error-utils";
import { currentConnection } from "@/lib/refusals";

const STALE = 30_000;

export interface Deliveries {
  /**
   * Whether a provider is installed or its presence is still unknown.
   *
   * `false` is the state most readers are in and is not an error: every
   * surface draws exactly what it drew before delivery existed — no column, no
   * mark, and no gap where one would go.
   */
  available: boolean;
  answers: Array<Array<Delivery | null> | null>;
  hasClaims: boolean;
  /** Every answer about one object, and an empty list where nothing claims it. */
  of: (object: {
    group: string;
    kind: string;
    namespace: string | null;
    name: string;
  }) => Delivery[];
  isPending: boolean;
  /**
   * Set where a controller is installed and did not answer. Saying so is the
   * difference between "nothing delivers this" and "the app could not tell",
   * and the reader cannot infer which from silence.
   */
  error: Error | null;
  retry: () => Promise<unknown>;
}

const NONE: Delivery[] = [];

const NO_OBJECTS: DeliveryQuery[] = [];

function combine(results: UseQueryResult<Array<Delivery | null>>[]) {
  return {
    answers: results.flatMap((result) =>
      !result.error && result.data?.some(Boolean) ? [result.data] : []
    ),
    isPending: results.some((result) => result.isPending),
    error: results.find((result) => result.error)?.error ?? null,
    retry: () =>
      Promise.all(
        results
          .filter((result) => result.error)
          .map((result) => result.refetch())
      ),
  };
}

export function useDeliveries(
  source: DeliveryQuery[] | (() => DeliveryQuery[]),
  listedAt?: (position: number) => Parameters<Deliveries["of"]>[0]
): Deliveries {
  const t = useT();
  const { providers, unknown, scan } =
    useCapabilityProviders("delivery.source");
  const refusedAt = unknown ? scan.dataUpdatedAt : null;
  const refusal = useMemo(
    () =>
      refusedAt === null
        ? null
        : new Error(t("empty", "couldNotLookForExtensions"), {
            cause: { code: ERROR_CODES.PERMISSION, at: refusedAt },
          }),
    [refusedAt, t]
  );
  const discoveryError = scan.error ?? refusal;
  const detecting = scan.isPending && scan.fetchStatus !== "idle";
  const active = providers.length > 0;
  const available = active || detecting || !!discoveryError;
  const asked = typeof source === "function" || source.length > 0;
  const objects = useMemo(
    () =>
      !active ? NO_OBJECTS : typeof source === "function" ? source() : source,
    [source, active]
  );

  // The array identity churns on every render of every caller that builds it
  // inline, and a query key that churned with it would refetch for ever.
  //
  // The digest covers the claim as well as the identity, and it has to. A
  // delivery answer is computed from an object's labels and annotations, and
  // the app has two surfaces that hold the *same* object with different
  // metadata: a list row typed from `StatefulSetInfo`, which carries no labels
  // at all, and the peek over that row, which fetched the full object and has
  // them. Keyed by identity alone the second one reads the first one's cached
  // "nothing delivers this" and a peek's Scale dialog goes quiet about the
  // Argo CD that will undo the number — while the detail page, one route away,
  // says it. That silence is the exact belief this feature exists to prevent.
  const digest = useMemo(
    () => (objects.length ? deliveryDigest(objects) : ""),
    [objects]
  );
  const { answers, isPending, error, retry } = useQueries({
    queries: objects.length
      ? providers.map(({ id, capability }) => ({
          queryKey: queryKeys.delivery(
            id,
            currentConnection(),
            objects.length,
            digest
          ),
          queryFn: () => capability(objects),
          staleTime: STALE,
        }))
      : [],
    combine,
  });
  const byKey = useMemo(() => {
    const index = new Map<string, Delivery[]>();
    for (const answer of answers) {
      answer?.forEach((delivery, position) => {
        if (!delivery) return;
        // Two children can ask about one owner with different labels.
        const key = deliveryKey(
          listedAt ? listedAt(position) : objects[position]
        );
        const list = index.get(key);
        if (list) list.push(delivery);
        else index.set(key, [delivery]);
      });
    }
    return index;
  }, [answers, listedAt, objects]);

  const of = useCallback<Deliveries["of"]>(
    (object) => byKey.get(deliveryKey(object)) ?? NONE,
    [byKey]
  );
  return {
    available,
    answers,
    hasClaims: byKey.size > 0,
    of,
    isPending: isPending || (asked && detecting),
    error: error ?? (asked ? discoveryError : null),
    retry: () => Promise.all([retry(), discoveryError ? scan.refetch() : null]),
  };
}

/** The same question about one object, which is what a detail page asks. */
export function useDelivery(object: DeliveryQuery | null): {
  available: boolean;
  deliveries: Delivery[];
  isPending: boolean;
  error: Error | null;
  retry: Deliveries["retry"];
} {
  const objects = useMemo(() => (object ? [object] : []), [object]);
  const { available, of, isPending, error, retry } = useDeliveries(objects);
  const through = object?.through;
  return {
    available,
    deliveries: !object
      ? NONE
      : through
        ? of(object).map((delivery) => ({ ...delivery, through }))
        : of(object),
    isPending,
    error,
    retry,
  };
}

// Watch updates preserve unchanged objects. Sort and hash their metadata once.
const claims = new WeakMap<DeliveryQuery, number>();

export function deliveryDigest(objects: DeliveryQuery[]): string {
  let hash = 2166136261;
  for (const object of objects) {
    let claim = claims.get(object);
    if (claim === undefined) {
      const text = hashKey([
        deliveryKey(object),
        object.labels,
        object.annotations,
      ]);
      claim = 2166136261;
      for (let i = 0; i < text.length; i++) {
        claim = Math.imul(claim ^ text.charCodeAt(i), 16777619);
      }
      claims.set(object, claim);
    }
    hash = Math.imul(hash ^ claim, 16777619);
  }
  return (hash >>> 0).toString(36);
}

const verbs = {
  Restart: "restart",
  Scale: "scale",
  Delete: "delete",
  Run: "run",
  Apply: "apply",
} as const;

export function checkedIntercept(
  read: ReturnType<typeof useDelivery>,
  verb: string,
  t: T
): DeliveryIntercept | null {
  const label = Object.hasOwn(verbs, verb)
    ? t("action", verbs[verb as keyof typeof verbs])
    : verb;
  const incomplete = !!read.error || read.isPending;
  const confirmed =
    verb === "Apply" && !incomplete
      ? deliveryApplyIntercept(read.deliveries, t)
      : deliveryIntercept(read.deliveries, label, t);
  if (!incomplete) return confirmed;

  const check = { error: read.error, retry: read.retry };
  const message = confirmed
    ? t("readings", read.error ? "delOtherChecksFailed" : "delCheckingOthers")
    : t("readings", read.error ? "delCouldNotCheckWrite" : "delCheckingWrite");
  return confirmed
    ? {
        ...confirmed,
        description: [confirmed.description, message].join(" "),
        check,
      }
    : {
        title: t("readings", "delMayUndo"),
        subject: t("columns", "delivery"),
        lead: message,
        description: "",
        confirmLabel: t("action", "verbAnyway", { verb: label }),
        where: null,
        check,
      };
}

/**
 * What each destructive control on a page should say, or `null` for all of
 * them.
 *
 * One hook per page rather than one per button: the answer is about the
 * object, not about the verb, and the verb only changes the words.
 */
export function useDeliveryIntercept(
  object: DeliveryQuery | null,
  detail?: Pick<UseQueryResult, "isPending" | "error" | "refetch">
): (verb: string) => DeliveryIntercept | null {
  const t = useT();
  const unread = detail && (detail.isPending || detail.error);
  const read = useDelivery(unread ? null : object);
  if (read.available && detail && unread) {
    return (verb: string) =>
      checkedIntercept(
        {
          available: true,
          deliveries: NONE,
          isPending: detail.isPending,
          error: detail.error,
          retry: detail.refetch,
        },
        verb,
        t
      );
  }
  return (verb: string) => checkedIntercept(read, verb, t);
}
