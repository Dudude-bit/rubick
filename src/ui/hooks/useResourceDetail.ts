/**
 * Unified hook for resource detail pages
 *
 * Provides common functionality for all detail pages including:
 * - Resource data fetching with loading/error states
 * - YAML fetching for YAML tab
 * - Tab management
 * - Navigation helpers
 * - Copy to clipboard
 */

import { requiredUid } from "@/hooks/useReadUid";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { useNavigate, useParams } from "@tanstack/react-router";
import {
  useMutation,
  useQueryClient,
  keepPreviousData,
  type QueryClient,
  type QueryKey,
} from "@tanstack/react-query";
import { useToast } from "@/components/ui/use-toast";
import { useCopyToClipboard } from "@/hooks/useCopyToClipboard";
import { useLiveQuery, type Freshness } from "@/hooks/useLiveQuery";
import { useAppSearch, useSetSearch } from "@/hooks/useSearchParam";
import { useResourceYaml } from "./useResourceYaml";
import { useRereadWith } from "./useRereadWith";
import { queryKeys } from "@/lib/query-keys";
import { STALE_TIMES, type RefreshRate } from "@/lib/refresh";
import { useT } from "@/i18n/useT";
import { ERROR_CODES, errorCode } from "@/lib/error-utils";
import { toastWriteError } from "@/lib/toast-error";
import { useRememberOwners } from "./useLastOwners";
import { useObjectWatch, watchedByName } from "./useObjectWatch";
import { useHeldRow } from "./useHeldRow";
import { asksAgainOnMount, useStaleNotFound } from "./useStaleNotFound";
import { backInTab } from "@/stores/scopeTabStore";
import { askAgain, askedAgainFirst } from "@/lib/refusals";

export interface UseResourceDetailOptions<T> {
  /** Resource kind for YAML command (e.g., "Pod", "Deployment") */
  resourceKind: string;
  /** Whether this is a cluster-scoped resource (no namespace) */
  isClusterScoped?: boolean;
  /** Function for fetching resource */
  fetchResource: (name: string, namespace: string | null) => Promise<T>;
  /** Function for deleting resource */
  deleteResource?: (
    name: string,
    namespace: string | null,
    expectedUid: string
  ) => Promise<void>;
  /** Optional callback when resource is fetched */
  onResourceFetched?: (resource: T) => void;
  /** Optional callback after successful deletion */
  onDeleted?: () => void;
  /** Enable placeholder data for smoother transitions */
  placeholderData?: boolean;
  /** Default tab to show */
  defaultTab?: string;
  /** Which rate this re-reads at, or `false` for a watch-fed page. */
  refresh?: RefreshRate | false;
  /** Override stale time */
  staleTime?: number;
}

export interface UseResourceDetailResult<T> {
  // Route params
  name: string | undefined;
  namespace: string | undefined;

  // Resource data
  resource: T | undefined;
  isLoading: boolean;
  error: Error | null;
  refetch: () => Promise<unknown>;
  /** What the header's freshness reading is drawn from. */
  freshness: Freshness;
  /** The object the page's own watch last delivered, while it feeds the page: built from the object alone, in the shape `subscribe_object_watch` gives the kind. */
  watched: unknown;

  // YAML data
  yaml: string | undefined;
  isLoadingYaml: boolean;
  yamlError: Error | null;
  copyYaml: () => void;
  refetchYaml: () => Promise<unknown>;

  // Tab management
  activeTab: string;
  setActiveTab: (tab: string) => void;

  // Navigation
  goBack: () => void;
  navigate: ReturnType<typeof useNavigate>;

  deleteMutation: ReturnType<
    typeof useMutation<void, Error, string | undefined>
  > | null;

  // Toast
  toast: ReturnType<typeof useToast>["toast"];

  // Clipboard
  copyToClipboard: ReturnType<typeof useCopyToClipboard>;
}

/**
 * Hook for resource detail pages with common functionality
 */
export function useResourceDetail<T>(
  options: UseResourceDetailOptions<T>
): UseResourceDetailResult<T> {
  const t = useT();
  const {
    resourceKind,
    isClusterScoped = false,
    fetchResource,
    deleteResource,
    onResourceFetched,
    onDeleted,
    placeholderData = true,
    defaultTab = "overview",
    refresh = "resourceDetail",
    staleTime = STALE_TIMES.resourceDetail,
  } = options;

  // For cluster-scoped resources, namespace won't be in the URL
  const { namespace: nsParam, name } = useParams({ strict: false });
  const namespace = isClusterScoped ? undefined : nsParam;
  const navigate = useNavigate();
  const { toast } = useToast();
  const copyToClipboard = useCopyToClipboard();
  const queryClient = useQueryClient();

  // A link may name the tab it was copied from; the page's own default is
  // for arrivals that did not say.
  const activeTab = useAppSearch().tab ?? defaultTab;
  const setSearch = useSetSearch();
  const setActiveTab = useCallback(
    (tab: string) =>
      setSearch(
        { tab: tab === defaultTab ? undefined : tab },
        { replace: true }
      ),
    [setSearch, defaultTab]
  );

  // Opening the page asks the cluster once more, as a list visit does: a
  // refusal kept from minutes before is not this look's answer.
  const visit = useMemo(
    () => askedAgainFirst(),
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- one visit per object
    [resourceKind, namespace, name]
  );

  // Fetch resource data
  const {
    data: held,
    isLoading: reading,
    isPlaceholderData,
    error: readError,
    errorUpdatedAt,
    isFetching,
    refetch,
    freshness,
  } = useLiveQuery<T, Error, T, QueryKey>({
    queryKey: queryKeys.detail(resourceKind, namespace, name),
    queryFn: async () => {
      if (!name) throw new Error("Name is required");
      const result = await visit(() => fetchResource(name, namespace || null));
      onResourceFetched?.(result);
      return result;
    },
    enabled: !!name,
    placeholderData: placeholderData ? keepPreviousData : undefined,
    staleTime,
    retryOnMount: asksAgainOnMount(
      queryClient.getQueryState(queryKeys.detail(resourceKind, namespace, name))
    ),
    refresh,
    // A kind the watch does not follow by name has only its own read to say
    // that an object made again under its name is back.
    rereadsGone: !watchedByName(resourceKind),
  });

  // A failed re-read of the object already on screen is not a page.
  //
  // `ResourceDetailLayout` replaces the whole page with "Could not read this
  // pod" for any error, so one dropped poll — an expiring token, a blip
  // between the app and the API server — threw away a page the reader was
  // working in, and the next poll two seconds later brought it back. The rule
  // is the list's: an error only speaks when there is nothing left to show,
  // and the header's freshness reading is what says the page is going stale.
  //
  // `isPlaceholderData` is the whole distinction. It marks data belonging to
  // the *previous* name — the reader has navigated, and holding a pod's fields
  // under another pod's URL because the new one 404'd is the one thing this
  // must never do. Then the error is the page.
  //
  // NotFound is not a dropped poll: the object is gone, and the page says so
  // as the peek does, from the owners its last read named.
  const reappearing = useStaleNotFound(resourceKind, namespace, name, {
    error: readError,
    errorUpdatedAt,
    isFetching,
  });
  const kept = reappearing ? undefined : held;
  const isLoading = reading || reappearing;
  const holdsThisObject = kept !== undefined && !isPlaceholderData;
  // The peek's rule: a read that failed with nothing of this object held
  // draws the list's row of it, said to be from that list's read.
  const listed = useHeldRow(
    resourceKind,
    namespace ?? null,
    name,
    !reappearing &&
      !holdsThisObject &&
      !!readError &&
      !isResourceNotFoundError(readError)
  );
  const resource = listed ? (listed.row as T) : kept;
  const error =
    reappearing ||
    listed ||
    (holdsThisObject && !isResourceNotFoundError(readError))
      ? null
      : readError;
  useRememberOwners(
    { kind: resourceKind, name: name ?? "", namespace },
    holdsThisObject ? kept : undefined
  );

  usePartsReadAgainOnAnswer(!!readError, holdsThisObject, namespace, name);

  useRereadWith(
    queryKeys.detail(resourceKind, namespace, name),
    queryKeys.manifest(resourceKind, namespace, name)
  );
  const { live, row: watched } = useObjectWatch(
    resourceKind,
    namespace,
    name,
    isResourceNotFoundError(readError)
  );
  const {
    data: cachedYaml,
    isLoading: isLoadingYaml,
    error: yamlError,
    refetch: refetchYaml,
  } = useResourceYaml(resourceKind, name, namespace, activeTab);

  const yaml = yamlError ? undefined : cachedYaml;
  const copyYaml = useCallback(() => {
    if (yaml) {
      copyToClipboard(yaml, t("action", "yamlCopied"));
    }
  }, [yaml, copyToClipboard, t]);

  const goBack = backInTab;

  const deleteMutation = useMutation({
    mutationFn: async (expectedUid: string | undefined) => {
      if (!name || !deleteResource) return;
      await deleteResource(
        name,
        namespace || null,
        requiredUid(expectedUid, t)
      );
    },
    onSuccess: () => {
      toast({
        title: t("action", "kindDeletionRequested", { kind: resourceKind }),
        description: name ?? "",
      });
      queryClient.invalidateQueries({
        queryKey: queryKeys.details(resourceKind),
      });
      if (onDeleted) {
        onDeleted();
      } else {
        goBack();
      }
    },
    onError: (err) =>
      toastWriteError(
        t("action", "couldNotDo", {
          action: t("action", "delete").toLowerCase(),
          name: name ?? "",
        }),
        err,
        [
          t("action", "delete"),
          resourceKind,
          namespace ? `${namespace}/${name}` : name,
        ].join(" · ")
      ),
  });

  return {
    name,
    namespace,
    resource,
    isLoading,
    error,
    refetch,
    freshness:
      listed || live
        ? {
            ...freshness,
            ...(listed && {
              dataUpdatedAt: listed.at,
              stale: true,
              failure: readError,
            }),
            ...(live && { live }),
          }
        : freshness,
    watched,
    yaml,
    isLoadingYaml,
    yamlError,
    copyYaml,
    refetchYaml,
    activeTab,
    setActiveTab,
    goBack,
    navigate,
    deleteMutation,
    toast,
    copyToClipboard,
  };
}

/**
 * Whether the object is gone, as the backend's code says — not a refused
 * list, and not a container with no previous run, both of which read "not
 * found" to a substring.
 */
export function isResourceNotFoundError(error: Error | null | string): boolean {
  if (!error) return false;
  return errorCode(error) === ERROR_CODES.NOT_FOUND;
}

/**
 * Asks again, afresh, every failed read on screen about one object but the
 * object's own: its pods, its connections, its revisions. A part refused or
 * failed while the object could not be read keeps that answer otherwise.
 */
export function rereadFailedParts(
  client: QueryClient,
  namespace: string | null | undefined,
  name: string
): Promise<void> {
  return askAgain(() =>
    client.refetchQueries(
      {
        type: "active",
        predicate: ({ queryKey, state }) =>
          state.status === "error" &&
          queryKey.includes(name) &&
          (!namespace || queryKey.includes(namespace)),
      },
      { cancelRefetch: false }
    )
  );
}

/**
 * When the object's own read answers again after failing, every failed part
 * read through it is asked again: nothing else would soon, since a failing
 * read backs off and a refused one is kept.
 */
export function usePartsReadAgainOnAnswer(
  failing: boolean,
  answered: boolean,
  namespace: string | null | undefined,
  name: string | undefined
): void {
  const client = useQueryClient();
  const wasFailing = useRef(failing);
  useEffect(() => {
    const recovered = wasFailing.current && !failing && answered;
    wasFailing.current = failing;
    if (recovered && name) void rereadFailedParts(client, namespace, name);
  }, [failing, answered, client, namespace, name]);
}
