import { requiredUid } from "@/hooks/useReadUid";
import { changesTab } from "../../../-changes/changes-tab";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { DeleteAction } from "../../../-object/DeleteAction";
import { CauseEvidence } from "../../../-object/CauseLine";
import { useCauseEvidence } from "../../../-object/useCauseEvidence";
import { causeWords, kubeletWarned } from "@/lib/pod-cause";
import { settingUp, troubleCause } from "@/lib/share/pod-status";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  AlignLeft,
  ArrowRight,
  BadgeCheck,
  Bug,
  FolderOpen,
  Stethoscope,
  Info,
  Network,
  Shield,
  SquareTerminal,
} from "lucide-react";

import { Section, SectionHeader } from "@/components/ui/section";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/use-toast";
import { CopyableAddress } from "@/components/ui/copyable-value";
import { MetricsStatusBanner } from "../../../-metrics";
import { DebugPodDialog } from "../../../-debug";
import { FilesTab, type ReadThrough } from "./FilesTab";
import { StartOnAsk } from "./StartOnAsk";
import { ChecksTab } from "./ChecksTab";
import { LogViewer } from "../../../-logs/LogViewer";
import { PodShell } from "./PodShell";
import { yamlTab } from "../../../-object/yaml-tab";
import { RelatedResources } from "../../-components/RelatedResources";
import { serviceAccountRow } from "../../-components/identity-rows";
import { TrafficChain } from "../../../-object/TrafficChain";
import { NodeRef } from "../../../-object/NodeRef";
import { ChainWatches } from "../../../-object/ChainWatches";
import { connectionsTab } from "../../../-object/connections-tab";
import { ResourceDetailLayout } from "../../../-object/ResourceDetailLayout";
import {
  conditionsMark,
  countMark,
  kindGlyph,
  liveMark,
  severityMark,
  viewGlyph,
} from "@/components/object/detail-tab";
import { ContainerRows } from "../../../-object/container-rows";
import {
  FactBlock,
  WorkloadOverview,
} from "../../-components/workload-overview";
import { AlertsAbout } from "../../../-object/AlertsAbout";
import {
  ConditionRows,
  DetailAction,
  ProblemSummary,
  ReasonedAction,
} from "@/components/object/detail-blocks";
import { usePodDenied } from "@/lib/access";
import { podForwardReason } from "../../../-peek/peek-actions";
import { UsageBlock } from "../../../-usage/usage-block";
import { ImageRef } from "@/components/object/ImageRef";
import { ResourceMessage } from "@/components/object/ResourceMessage";
import { MostLikelyPanel } from "./MostLikelyPanel";
import { PodStatusBadge } from "./PodStatusBadge";
import { EndedAgo } from "../../../-object/EndedAgo";
import { ReplacedNote } from "../../../-object/ReplacedNote";
import { usePodShare } from "./usePodShare";
import { usePodWaiting } from "./usePodWaiting";
import { VolumeRows } from "./volume-rows";
import { KeyValueSection, type KeyValue } from "../../../-object/detail-kv";
import { recordToKeyValues } from "@/components/object/key-values";
import { PortForwardDialog } from "@/components/port-forward/PortForwardDialog";
import { podForwardPorts } from "@/lib/port-forward";
import { PodNetworkPolicies } from "./PodNetworkPolicies";
import { usePodReplacementSearch } from "./usePodReplacementSearch";
import { probeFailure, probeFailureHeadline } from "@/lib/probe-failure";
import { unreadOf, type Problem } from "../../../-object/problem";
import { useMetrics, useResourceDetail, useClusterInfo } from "@/hooks";
import { isResourceNotFoundError } from "@/hooks/useResourceDetail";
import { useSilentNodes } from "@/hooks/useSilentNodes";
import { silenceOf } from "@/lib/node-reporting";
import { useChainAnswer } from "@/hooks/useChainAnswer";
import { useRereadWith } from "@/hooks/useRereadWith";
import { useObjectEvents } from "@/hooks/useObjectEvents";
import { eventsTab } from "../../../-object/events-tab";
import { useNodePlacement } from "./useNodePlacement";
import { SpotMark } from "../../../-object/spot-mark";
import { ExitWords, RestartsWords } from "../../../-object/ExitAgo";
import { ProbeFailureDetail } from "../../../-object/FindingLine";
import { RunLogWords } from "../../../-object/RunLogWords";
import { parts } from "@/i18n/parts";
import { commands } from "@/lib/commands";
import { deliveryOfKind } from "@/lib/delivery";
import { useDeliveryIntercept } from "../../../-delivery/useDelivery";
import { normalizeTauriError } from "@/lib/error-utils";
import { queryKeys } from "@/lib/query-keys";
import { parseCPU, parseMemory } from "@/lib/k8s-quantity";
import { mergePodsWithMetrics } from "@/lib/metrics";
import { ResourceType } from "@/lib/resource-registry";
import { objectLink } from "@/lib/links";
import { useAppSearch, useSetSearch } from "@/hooks/useSearchParam";
import { failingCondition } from "@/lib/condition-health";
import {
  lifetimeContainers,
  offeredContainers,
  shellTarget,
  podContainers,
  podReadiness,
} from "@/lib/container-sequence";
import { statusRole } from "@/lib/status-role";
import {
  loopingContainer,
  loopingNow,
  loopState,
  restartsAreNews,
  seenLoop,
  withKnownLoop,
  type SeenLoop,
} from "@/lib/crash-loop";
import { describeTermination, lastTermination } from "@/lib/pod-status";
import { useClusterStore } from "@/stores/clusterStore";
import {
  heardSessions,
  useTerminalSessionStore,
} from "@/stores/terminalSessionStore";
import { asksFor, useShellAskStore } from "@/stores/shellAskStore";
import { useScopeTabStore } from "@/stores/scopeTabStore";
import { endShell, keptOn, useKeptShellStore } from "@/stores/keptShellStore";
import type {
  ContainerInfo,
  DebugResult,
  EventInfo,
  PodInfo,
} from "@/generated/types";
import { useT } from "@/i18n/useT";
import { auditTab } from "../../../-audit/audit-tab";
import { useObjectAudit } from "../../../-audit/useAudit";
import { toastError, toastWriteError } from "@/lib/toast-error";
import { errorToShow } from "@/lib/error-utils";
import { TONE_TEXT } from "@/lib/tone";

type InContainer = { uid: string; container: string };
const sameShell = (a: InContainer, b: InContainer) =>
  a.uid === b.uid && a.container === b.container;

/**
 * The shell the reader asked for: one container of one pod, by uid, so it
 * follows neither a restart into a sibling nor the name into a new pod.
 */
interface ShellPane {
  /** The page it was asked on, which stays mounted across a move to another pod. */
  pod: string;
  uid: string;
  container: string;
  /** The reader ended it, which leaves the tab offering a new one. */
  ended: boolean;
  /** Its pane has not opened the exec yet: the only one this ask may open. */
  unspent: boolean;
  /** The ask from outside the page it answers, by its stamp, so one ask is one pane. */
  from: number | null;
}

interface PodProblem {
  /** The kubelet's own word for it, for the header row. */
  reason: string;
  /** A sentence, not a node: the tab strip puts it in an accessible name. */
  headline: string;
  detail: ReactNode;
  tone: "err" | "warn" | "info";
  /** The tab that holds the rest of the story. */
  tab: "containers" | "conditions";
}

/** A container that has not started yet is not a container in trouble. */
const STARTING = new Set(["containercreating", "podinitializing", "creating"]);

const CANNOT_PULL =
  /^(ImagePull|ErrImagePull|InvalidImageName|RegistryUnavailable)/i;

function describeWaiting(
  pod: PodInfo,
  container: ContainerInfo,
  reason: string,
  t: ReturnType<typeof useT>
): Omit<PodProblem, "tab"> {
  if (CANNOT_PULL.test(reason)) {
    return {
      reason,
      headline: t("empty", "cannotPullImage", { container: container.name }),
      detail: (
        <>
          <ImageRef image={container.image} inline />{" "}
          {t("empty", "imagePullRetrying")}
        </>
      ),
      tone: "err",
    };
  }
  if (reason.toLowerCase() === "crashloopbackoff") {
    return crashLoop(pod, container, reason, t);
  }
  if (/^CreateContainer(Config)?Error$/i.test(reason)) {
    return {
      reason,
      headline: t("empty", "cannotBeBuilt", { container: container.name }),
      detail: t("empty", "missingConfigMapSecretOrVolume"),
      tone: "err",
    };
  }
  return {
    reason,
    headline: t("empty", "waitingToStart", { container: container.name }),
    detail: reason,
    tone: statusRole(reason) === "err" ? "err" : "warn",
  };
}

/**
 * The pod as read, its loop carried across a read the kubelet sent without
 * the last exit, from what this page saw before it and from the pod's events.
 */
function useKnownLoop(
  read: PodInfo | undefined,
  events: readonly EventInfo[] | undefined
): PodInfo | undefined {
  const [seen, setSeen] = useState<SeenLoop | null>(null);
  const pod = useMemo(
    () => read && withKnownLoop(read, seen, events ?? []),
    [read, seen, events]
  );
  const next = pod ? seenLoop(pod, seen) : seen;
  if (next !== seen) setSeen(next);
  return pod;
}

/** The same loop whichever instant of the back-off the read caught. */
function crashLoop(
  pod: PodInfo,
  container: ContainerInfo,
  reason: string,
  t: ReturnType<typeof useT>
): Omit<PodProblem, "tab"> {
  const last = lastTermination(container);
  return {
    reason,
    headline: t("empty", "startsAndExits", { container: container.name }),
    detail: last ? (
      <>
        {parts(
          t("empty", "crashRestartsWithLastRun", { n: container.restartCount }),
          { how: <ExitWords termination={last} between=", " /> }
        )}{" "}
        <RunLogWords
          pod={pod.name}
          namespace={pod.namespace}
          container={container}
          run="failed"
        />
      </>
    ) : (
      t("empty", "crashRestartsNoLastRun", { n: container.restartCount })
    ),
    tone: "err",
  };
}

/** A container the kubelet keeps restarting while its events say a probe fails: the exit it left and the probe's own words, the link between them named as the guess it is. */
function probeProblem(
  pod: PodInfo,
  events: readonly EventInfo[] | undefined,
  t: ReturnType<typeof useT>
): Omit<PodProblem, "tab"> | null {
  const containers = lifetimeContainers(pod);
  const failure = probeFailure(
    containers.map((c) => ({ container: c.name, n: c.restartCount })),
    events,
    Date.now()
  );
  if (!failure) return null;
  return {
    reason: failure.probe,
    headline: probeFailureHeadline(failure, t),
    detail: <ProbeFailureDetail pod={pod} failure={failure} />,
    tone: "warn",
  };
}

/**
 * What is wrong with this pod, in one sentence, or nothing.
 *
 * Containers first and conditions second, because a container reason is
 * the specific answer and `Ready=False · containers with unready status:
 * [app]` is the same fact with the answer taken out. The Ready family is
 * skipped for that reason: it can only ever restate the loop above it.
 */
function podProblem(
  pod: PodInfo | null | undefined,
  waiting: boolean,
  events: readonly EventInfo[] | undefined,
  t: ReturnType<typeof useT>
): PodProblem | null {
  if (!pod || pod.status.phase === "Succeeded") return null;
  // A verdict on the whole pod outranks what its containers did: an evicted
  // pod's init container reads exit 137 because the node stopped it.
  if (pod.status.reason) return podVerdict(pod, pod.status.reason, t);

  const loop = loopState(pod.status);
  const looping =
    loop === "looping" ? loopingContainer(podContainers(pod)) : null;

  // Init containers included, and first: a pod in `Init:CrashLoopBackOff`
  // has app containers that all read `PodInitializing`, so scanning only
  // `.containers` found nothing wrong with the one pod whose trouble has
  // a name. `podContainers` puts the sequence in run order, so the first
  // thing found is the first thing that broke.
  for (const container of podContainers(pod)) {
    const state = container.state;
    if (
      state.type === "waiting" &&
      state.reason &&
      !STARTING.has(state.reason.toLowerCase())
    ) {
      return {
        ...describeWaiting(pod, container, state.reason, t),
        tab: "containers",
      };
    }
    if (state.type === "terminated" && state.termination.exitCode !== 0) {
      const { termination } = state;
      // The exit that just ended a run of the loop is the loop's latest, and
      // the loop is what the page has been saying all along.
      if (loopingNow(container) || looping?.name === container.name)
        return {
          ...crashLoop(pod, container, termination.reason ?? "Error", t),
          tab: "containers",
        };
      return {
        reason: termination.reason ?? "Error",
        headline: t("empty", "containerExitedWith", {
          container: container.name,
          code: termination.exitCode,
        }),
        detail: t("empty", "lastRunNotClean", {
          how: describeTermination(termination),
        }),
        tone: "err",
        tab: "containers",
      };
    }
  }

  if (looping) {
    return {
      ...crashLoop(pod, looping, pod.status.display, t),
      tab: "containers",
    };
  }
  const unreported =
    loop === "unreported"
      ? podContainers(pod).find(
          (c) => c.restartCount > 0 && !lastTermination(c)
        )
      : undefined;
  if (unreported) {
    return {
      reason: pod.status.display,
      headline: t("empty", "restartedExitUnreported", {
        container: unreported.name,
      }),
      detail: t("empty", "restartsExitUnreportedDetail", {
        n: unreported.restartCount,
      }),
      tone: "warn",
      tab: "containers",
    };
  }

  const probing = probeProblem(pod, events, t);
  if (probing) return { ...probing, tab: "containers" };

  const condition = failingCondition(pod.status.conditions, [
    "Ready",
    "ContainersReady",
  ]);
  if (condition) {
    // Inside its wait the scheduler's words are news about a pod still
    // coming, as the badge beside them says, and turn into a fault with it.
    return {
      reason: condition.reason ?? condition.type,
      headline:
        condition.type === "PodScheduled"
          ? t("empty", waiting ? "waitingForNode" : "noNodeWillTakePod")
          : t("empty", "conditionIsStatus", {
              type: condition.type,
              status: condition.status,
            }),
      detail: (
        <ResourceMessage
          message={condition.message ?? condition.reason ?? ""}
          subject={{ kind: "Pod", name: pod.name, namespace: pod.namespace }}
        />
      ),
      tone: waiting
        ? "info"
        : condition.reason === "Unschedulable"
          ? "err"
          : "warn",
      tab: "conditions",
    };
  }

  if (pod.status.message) return podVerdict(pod, null, t);

  return null;
}

/** What the kubelet or the node controller said about the whole pod: eviction and the other node-level verdicts. */
function podVerdict(
  pod: PodInfo,
  reason: string | null,
  t: ReturnType<typeof useT>
): PodProblem {
  return {
    reason: reason ?? "Failed",
    headline: reason ?? t("empty", "thisPodFailed"),
    detail: (
      <ResourceMessage
        message={pod.status.message ?? ""}
        subject={{ kind: "Pod", name: pod.name, namespace: pod.namespace }}
      />
    ),
    tone: "err",
    tab: "conditions",
  };
}

/** Whether opening Files would run anything: a stopped pod's tab only shows its mounts. */
function filesWouldRun(pod: PodInfo, through: ReadThrough | null): boolean {
  return (
    through !== null ||
    offeredContainers(pod).some((c) => c.state.type === "running")
  );
}

export function PodDetail() {
  const t = useT();
  const navigate = useNavigate();
  const router = useRouter();
  const { toast } = useToast();
  const { currentContext, connectionAttemptId } = useClusterStore();
  const queryClient = useQueryClient();
  const { data: clusterInfo } = useClusterInfo();

  // `?shell=<container>` is how somewhere else — the peek panel, a link —
  // asks for a shell on this pod. A terminal is unusable in a drawer, so it
  // opens here, at full width, where the session behaves like any other.
  const requestedShell = useAppSearch().shell ?? null;
  const setSearch = useSetSearch();

  const [shellPane, setShellPane] = useState<ShellPane | null>(null);
  // The Debug dialog, open for one asker: the shell opens a terminal in the
  // debug container, the Files tab reads through it and says which container
  // it wants read. Set whole at every opening, so no opening inherits the
  // last one's purpose.
  const [debug, setDebug] = useState<{
    uid: string;
    for: "shell" | "files";
    target: string | null;
  } | null>(null);
  // The debug container the Files tab reads through, on the pod it is in.
  const [filesVia, setFilesVia] = useState<
    (ReadThrough & { uid: string }) | null
  >(null);
  // Which container the Logs tab was sent to read, from a row in the
  // Containers tab. The viewer decides where to open on its own when
  // nobody has asked, so this stays null for an ordinary visit.
  //
  // The pod it was asked for is stored with it: this page stays mounted
  // across a move to another pod, and a container name is not unique
  // between them — carrying `app` over would solo a container in a pod
  // nobody asked about.
  const [logRequest, setLogRequest] = useState<{
    pod: string;
    container: string;
  } | null>(null);

  const {
    resource: read,
    isLoading,
    error,
    name,
    namespace,
    yaml,
    activeTab,
    setActiveTab,
    refetch,
    copyYaml,
    deleteMutation,
    freshness,
  } = useResourceDetail<PodInfo>({
    resourceKind: ResourceType.Pod,
    fetchResource: (name, namespace) => commands.getPod(name, namespace),
    deleteResource: (name, namespace, uid) =>
      commands.deletePod(name, namespace, null, uid),
    // A link that asked for a shell asked to land on it, not to arrive at the
    // Overview with a terminal running somewhere off screen.
    defaultTab: requestedShell ? "shell" : undefined,
  });

  // A gone pod is the page's whole answer; nothing else about it is asked.
  const gone = isResourceNotFoundError(error);
  const chain = useChainAnswer(ResourceType.Pod, name, namespace, {
    enabled: !gone,
  });
  const connections = chain.read;
  // The chain reads the pod the header has just read, not a poll later.
  useRereadWith(queryKeys.detail(ResourceType.Pod, namespace, name), chain.key);
  // The pod's own events, for the "most likely" sentence: read here rather
  // than inside the panel so a refusal reaches it as a line, not a crash.
  const podEvents = useObjectEvents("Pod", name, namespace, {
    enabled: !gone,
    refresh: "slow",
  });
  const pod = useKnownLoop(read, podEvents.data);
  if (debug && debug.uid !== pod?.uid) setDebug(null);
  const trouble = pod ? troubleCause(pod) : null;
  const evidence = useCauseEvidence(
    pod ?? { name: "", namespace: "" },
    trouble ?? (pod ? settingUp(pod) : null)
  );
  const cause = trouble ? evidence : kubeletWarned(evidence);
  const warned = !trouble && cause !== null;
  const waiting = usePodWaiting(pod) && !warned;
  const notUpTone = waiting ? ("info" as const) : ("warn" as const);

  const audit = useObjectAudit(
    name && namespace ? { kind: "Pod", namespace, name } : null,
    pod ? pod.uid : null,
    !!pod && !gone
  );
  const share = usePodShare(pod, podEvents.data ?? [], podEvents.error, audit);
  const nodeIsSpot = useNodePlacement(pod?.nodeName)?.spot ?? false;
  // The kubelet on this pod's node writes its status. If the node stopped
  // answering, everything below is the last thing it said, not the state now.
  const silence = silenceOf(pod?.nodeName, useSilentNodes(Boolean(pod)));

  const {
    savedLabels,
    isSearching: isSearchingReplacement,
    findReplacement,
  } = usePodReplacementSearch(pod, name, namespace);

  const [portForwardOpen, setPortForwardOpen] = useState(false);
  const denied = usePodDenied(
    pod?.namespace || namespace || null,
    name ?? null
  );

  const { podMetrics, podStatus, podSampledAt, podMetricsQuery } = useMetrics({
    namespace: namespace || null,
    includeNodes: false,
    enabled: !!pod && !gone,
  });

  const podWithMetrics = useMemo(() => {
    if (!pod) return null;
    return mergePodsWithMetrics([pod], podMetrics)[0] ?? null;
  }, [pod, podMetrics]);

  const restartMutation = useMutation({
    mutationFn: async (uid: string | undefined) => {
      if (!name) return;
      try {
        await commands.restartPod(name, namespace || null, requiredUid(uid, t));
      } catch (err) {
        throw new Error(normalizeTauriError(err), { cause: err });
      }
    },
    onSuccess: () => {
      toast({
        title: t("action", "podRestarted"),
        description: t("action", "podRestartingDetail", { name: name ?? "" }),
      });
      queryClient.invalidateQueries({
        queryKey: queryKeys.detail(ResourceType.Pod, namespace, name),
      });
      refetch();
    },
    onError: (err) =>
      toastWriteError(
        t("action", "failedToRestartPod", { name: name ?? "" }),
        err
      ),
  });

  const podKey = `${namespace}/${name}`;
  const logContainer = logRequest?.pod === podKey ? logRequest.container : null;

  // What the reader asked to run in this pod from this page. Landing on the
  // tab is not asking: a link, a restored tab and a page moved to the next
  // pod all land there with nobody having said a word. Each ask is for the
  // pod it was made on, by uid: one re-created under the name was not asked.
  const pane = shellPane?.pod === podKey ? shellPane : null;
  const [filesAsked, setFilesAsked] = useState<string | null>(null);

  // The shell this tab started here and kept while the reader was elsewhere:
  // their ask, already spent on the shell it attaches to.
  const tabId = useScopeTabStore((state) => state.activeId);
  const kept = useKeptShellStore((state) =>
    keptOn(state.shells, {
      tab: tabId,
      context: currentContext,
      namespace,
      pod: name,
    })
  );
  const shellAsk = useShellAskStore((state) => state.ask);
  const dropShellAsk = useShellAskStore((state) => state.drop);
  const askedElsewhere = asksFor(shellAsk, namespace, name) ? shellAsk : null;
  if (askedElsewhere && pane?.from !== askedElsewhere.at)
    setShellPane({
      pod: podKey,
      uid: askedElsewhere.uid,
      container: askedElsewhere.container,
      ended: false,
      unspent: true,
      from: askedElsewhere.at,
    });
  else if (kept && !pane)
    setShellPane({
      pod: podKey,
      uid: kept.uid,
      container: kept.container,
      ended: false,
      unspent: false,
      from: null,
    });
  useEffect(() => {
    if (!askedElsewhere) return;
    dropShellAsk();
    if (kept && !sameShell(kept, askedElsewhere)) void endShell(kept.id);
  }, [askedElsewhere, dropShellAsk, kept]);

  // The reader's click for a shell: in the container it names, else the one
  // the pane already has, else the one on offer. A live pane is left alone.
  const askShell = useCallback(
    (container?: string) => {
      if (!pod) return;
      const here = pane?.uid === pod.uid ? pane : null;
      const wanted =
        container ?? here?.container ?? shellTarget(pod, requestedShell);
      if (!wanted || (here && !here.ended && here.container === wanted)) return;
      const next = { uid: pod.uid, container: wanted };
      if (kept && !sameShell(kept, next)) void endShell(kept.id);
      setShellPane({
        ...next,
        pod: podKey,
        ended: false,
        unspent: true,
        from: null,
      });
    },
    [pod, pane, requestedShell, kept, podKey]
  );
  const claimShell = () => {
    if (!pane?.unspent) return false;
    setShellPane({ ...pane, unspent: false });
    return true;
  };
  const askFiles = useCallback(() => setFilesAsked(pod?.uid ?? null), [pod]);

  // A click on the tab, open or not, is the ask, and after an end it asks again.
  const askOn = useCallback(
    (tab: string) => {
      if (tab === "shell") askShell();
      else if (tab === "files") askFiles();
    },
    [askShell, askFiles]
  );

  const openTab = useCallback(
    (tab: string) => {
      askOn(tab);
      setActiveTab(tab);
    },
    [askOn, setActiveTab]
  );

  const openTerminal = (containerName: string) => {
    askShell(containerName);
    setActiveTab("shell");
  };

  const openLogs = (containerName: string) => {
    setLogRequest({ pod: podKey, container: containerName });
    setActiveTab("logs");
  };

  const handleDebugStart = (result: DebugResult) => {
    if (result.isNewPod) {
      navigate(
        objectLink({
          kind: ResourceType.Pod,
          name: result.podName,
          namespace: result.namespace,
        })!
      );
    } else if (debug?.for === "files") {
      if (!pod) return;
      // Its process 1 is the container it was pointed at, and only then.
      if (result.seesRootOf === null) {
        toast({
          title: t("files", "viaShowsNoContainer", {
            debug: result.containerName,
          }),
          description: t("files", "viaShowsNoContainerWhy"),
          variant: "destructive",
        });
        return;
      }
      setFilesVia({
        uid: pod.uid,
        via: { container: result.containerName, root: "/proc/1/root" },
        of: result.seesRootOf,
      });
      openTab("files");
    } else {
      openTerminal(result.containerName);
    }
  };

  // Debug pods (created by copy/node debug) get a delete-now reminder
  // when the terminal closes — they keep running otherwise.
  // Both labels: the debug toolbox and the Checks tab's copy are both pods
  // this app made and both worth offering to remove when the reader is done.
  const through = pod && filesVia?.uid === pod.uid ? filesVia : null;

  const isDebugPod =
    pod?.labels?.["k8s-gui/debug-pod"] === "true" ||
    pod?.labels?.["k8s-gui/check-pod"] === "true";

  const reminder = useRef<ReturnType<typeof toast> | null>(null);
  useEffect(
    () => () => {
      reminder.current?.dismiss();
      reminder.current = null;
    },
    [currentContext, connectionAttemptId, podKey, pod?.uid]
  );

  const handleTerminalClose = useCallback(() => {
    setShellPane((prev) =>
      prev?.pod === podKey ? { ...prev, ended: true, unspent: false } : prev
    );
    // The URL asked for this shell; once it is closed it would be lying, and
    // a reload would reopen a terminal nobody asked for again.
    if (requestedShell) setSearch({ shell: undefined }, { replace: true });

    if (isDebugPod && pod) {
      let requested = false;
      const offered = toast({
        title: t("action", "deleteDebugPod", { pod: pod.name }),
        description: t("action", "debugPodDeleteHint"),
        action: (
          <Button
            size="sm"
            variant="destructive"
            onClick={async () => {
              if (requested || reminder.current !== offered) return;
              requested = true;
              offered.dismiss();
              try {
                await commands.deleteDebugPod(
                  pod.name,
                  pod.namespace,
                  requiredUid(pod.uid, t)
                );
                if (reminder.current !== offered) return;
                toast({
                  title: t("action", "debugPodDeletionRequested"),
                  description: pod.name,
                });
                router.history.back();
              } catch (err) {
                toastWriteError(t("action", "failedToDelete"), err);
              }
            }}
          >
            {t("action", "deleteNow")}
          </Button>
        ),
        duration: 10000,
      });
      reminder.current = offered;
    }
  }, [isDebugPod, pod, podKey, t, toast, router, requestedShell, setSearch]);

  const handleFindReplacement = savedLabels
    ? () =>
        findReplacement().then((replacement) => {
          if (replacement.is === "unread") {
            toastError(
              t("action", "replacementNotLookedFor"),
              replacement.error
            );
          } else if (replacement.is === "found") {
            toast({
              title: t("action", "foundReplacementPod"),
              description: t("action", "switchingTo", {
                name: replacement.pod.name,
              }),
            });
            navigate({
              ...objectLink({
                kind: ResourceType.Pod,
                name: replacement.pod.name,
                namespace: replacement.pod.namespace,
              })!,
              replace: true,
            });
          } else {
            toast({
              title: t("action", "noReplacementFound"),
              description: t("empty", "noMatchingRunningPods"),
              variant: "destructive",
            });
          }
        })
    : undefined;

  const podEnded =
    pod?.status.phase === "Succeeded" || pod?.status.phase === "Failed";
  const podIdle = podEnded || podWithMetrics?.idle === true;
  const placement: KeyValue[] = [
    {
      label: t("columns", "node"),
      value: pod?.nodeName ? (
        <span className="inline-flex min-w-0 flex-wrap items-baseline gap-x-2">
          <NodeRef name={pod.nodeName} />
          {nodeIsSpot && <SpotMark says="spot" />}
        </span>
      ) : (
        t("empty", "unscheduled")
      ),
      tone: pod?.nodeName ? undefined : notUpTone,
    },
    // Said in words as well as in the mark, because the mark alone would read
    // as a warning about this pod. "It will be evicted at some point and that
    // is fine" is a different fact from "it keeps dying", and the row that
    // carries it sits beside Restarts, which is the fact it is mistaken for.
    ...(nodeIsSpot
      ? [
          {
            label: t("columns", "spotNode"),
            value: t("empty", "spotNodeNote"),
          },
        ]
      : []),
    {
      label: t("columns", "podIp"),
      value: (
        <CopyableAddress value={pod?.podIp} label={t("columns", "podIp")} />
      ),
    },
    {
      label: t("columns", "hostIp"),
      value: (
        <CopyableAddress value={pod?.hostIp} label={t("columns", "hostIp")} />
      ),
    },
    {
      label: t("columns", "restarts"),
      value: pod ? <RestartsWords pod={pod} /> : 0,
      tone: pod && restartsAreNews(pod) ? "warn" : undefined,
    },
    // Where the raw phase stays reachable — "the pod really is in phase
    // Running while its container loops" is a thing an SRE has to be able
    // to check. Only when it disagrees with the header, which is the only
    // time the two are not the same word twice.
    ...(pod && pod.status.phase !== pod.status.display
      ? [{ label: t("columns", "phase"), value: pod.status.phase, mono: true }]
      : []),
    {
      label: t("columns", "containers"),
      value: pod
        ? t("count", "ofTotalReady", {
            n: podReadiness(pod).ready,
            total: podReadiness(pod).total,
          })
        : t("empty", "unknownLower"),
      tone: pod && !podReadiness(pod).allReady ? notUpTone : undefined,
    },
    serviceAccountRow(pod?.serviceAccountName, pod?.namespace, t),
  ];

  const eventsRead = podEvents.error ? undefined : podEvents.data;
  const problem = useMemo(
    () => podProblem(pod, waiting, eventsRead, t),
    [pod, waiting, eventsRead, t]
  );
  const causeSaid = cause && causeWords(cause, t);
  const toneSaid = causeSaid?.tone ?? problem?.tone;
  const badgeRole = statusRole(pod?.status.display ?? "");
  const chipProblem: Problem | null =
    (toneSaid === "err" || toneSaid === "warn") &&
    badgeRole !== "err" &&
    badgeRole !== "warn"
      ? {
          tone: toneSaid,
          n: 1,
          title: causeSaid?.sentence ?? problem?.headline ?? "",
        }
      : null;

  // A shell the reader opened and left is invisible the moment they click
  // Logs. The store already knows it is there; the dot is how the tab says so.
  // Only this tab's: another tab's shell on the same pod is not attached here.
  const shellSession = useTerminalSessionStore((state) =>
    kept
      ? heardSessions(state).find((session) => session.id === kept.id)
      : undefined
  );

  const deliveryQuery = deliveryOfKind(ResourceType.Pod, pod);
  const intercept = useDeliveryIntercept(deliveryQuery);

  const likely = (part: "panel" | "actions" = "panel") =>
    pod && (
      <MostLikelyPanel
        part={part}
        pod={pod}
        cause={cause}
        events={podEvents.data ?? []}
        eventsError={podEvents.error ? errorToShow(podEvents.error) : null}
        // The log tab opened on the current run with no container selected
        // landed on whatever the pane happened to be showing.
        onOpenTab={(tab, container) =>
          tab === "logs" && container ? openLogs(container) : openTab(tab)
        }
      />
    );

  return (
    <>
      <ChainWatches services={chain.services} reads={[chain.key]} />
      <ResourceDetailLayout
        freshness={freshness}
        resource={pod}
        share={share}
        delivery={deliveryQuery}
        isLoading={isLoading}
        error={error}
        resourceKind={ResourceType.Pod}
        unread={unreadOf([[t("columns", "events"), podEvents.error]])}
        trouble={chipProblem}
        statusRole={badgeRole}
        title={pod?.name || name || "Pod"}
        namespace={pod?.namespace || namespace}
        createdAt={pod?.createdAt}
        onBack={() => router.history.back()}
        activeTab={activeTab}
        onTabChange={openTab}
        onTabAgain={askOn}
        statusBadge={
          pod?.status.display ? (
            <PodStatusBadge
              pod={warned ? { ...pod, kubeletWarned: true } : pod}
              silence={silence}
            />
          ) : null
        }
        // The kubelet's word for the trouble, on every tab — but only when
        // the badge is not already saying it. Now the badge carries the
        // derived status, `CrashLoopBackOff CrashLoopBackOff` is what the
        // unconditional version renders.
        badges={
          <>
            {problem &&
              // `endsWith`: `Init:CrashLoopBackOff` already ends in the init
              // container's own reason, and both would say it twice.
              !pod?.status.display?.endsWith(problem.reason) && (
                <span className={`text-caption ${TONE_TEXT[problem.tone]}`}>
                  {problem.reason}
                </span>
              )}
            {pod?.status.failedAt && <EndedAgo at={pod.status.failedAt} />}
            {pod?.status.gone === "replaced" && (
              <span className="text-caption text-fg-mut">
                {t("cluster", "attentionReplacedPod")}
              </span>
            )}
          </>
        }
        onFindReplacement={handleFindReplacement}
        isSearchingReplacement={isSearchingReplacement}
        goneNote={
          ((pane && !pane.ended) || shellSession) && (
            <p className="flex items-center gap-1.5 text-xs text-warn">
              <SquareTerminal className="h-3.5 w-3.5 flex-none" aria-hidden />
              {t("empty", "shellEndedPodGone")}
            </p>
          )
        }
        tellsCause={Boolean(problem || causeSaid)}
        summary={
          (problem || causeSaid || pod?.status.gone === "replaced") && (
            <>
              {(problem || causeSaid) && (
                <ProblemSummary
                  headline={causeSaid?.sentence ?? problem?.headline}
                  detail={
                    causeSaid ? (
                      <CauseEvidence words={causeSaid} inline />
                    ) : (
                      problem?.detail
                    )
                  }
                  tone={causeSaid?.tone ?? problem?.tone}
                  action={
                    <>
                      <DetailAction
                        label={t(
                          "action",
                          (problem?.tab ?? "conditions") === "containers"
                            ? "seeContainers"
                            : "seeConditions"
                        )}
                        icon={ArrowRight}
                        onClick={() =>
                          setActiveTab(problem?.tab ?? "conditions")
                        }
                      />
                      {likely("actions")}
                    </>
                  }
                />
              )}
              {pod && <ReplacedNote pod={pod} className="mt-2" />}
            </>
          )
        }
        actions={
          <>
            <ReasonedAction
              label={t("action", "debug")}
              icon={Bug}
              onClick={() =>
                pod && setDebug({ uid: pod.uid, for: "shell", target: null })
              }
              disabled={!currentContext || !pod}
              reason={denied.debug}
            />
            <ReasonedAction
              label={t("action", "portForward")}
              icon={Network}
              onClick={() => setPortForwardOpen(true)}
              disabled={!currentContext || !pod}
              reason={denied.portForward ?? podForwardReason(pod, t)}
            />
            <DeleteAction
              restart
              kind={ResourceType.Pod}
              name={pod?.name || name || "Pod"}
              namespace={pod?.namespace || namespace}
              detail={pod}
              intercept={intercept("Restart")}
              mutation={restartMutation}
              disabled={!pod}
            />
            <DeleteAction
              kind={ResourceType.Pod}
              name={pod?.name || name || "Pod"}
              namespace={pod?.namespace || namespace}
              detail={pod}
              intercept={intercept("Delete")}
              mutation={deleteMutation}
              disabled={!pod}
            />
          </>
        }
        tabs={[
          {
            id: "overview",
            label: t("nav", "overview"),
            glyph: viewGlyph(Info),
            content: (
              <>
                {podStatus?.status !== "available" && (
                  <MetricsStatusBanner status={podStatus} />
                )}
                {likely()}

                {/* A Pod is the only member of the family with no count block: it
                  does not have a replica count, it *is* one, and the page that
                  answers "who sets the number" for it is the owner at the top
                  of its chain — which `RelatedResources` names below, with the
                  clause saying which of the two hops the count lives on. What
                  takes the first slot is the question a Pod does have in the
                  same place: where the one is. */}
                <WorkloadOverview
                  alerts={
                    <AlertsAbout
                      kind={ResourceType.Pod}
                      name={name ?? ""}
                      namespace={namespace ?? null}
                    />
                  }
                  count={
                    <FactBlock
                      title={t("columns", "placement")}
                      items={placement}
                    />
                  }
                  usage={
                    <UsageBlock
                      kind={ResourceType.Pod}
                      uid={pod?.uid}
                      live={!podIdle}
                      scope={podIdle ? t("empty", "nothingRunning") : undefined}
                      idleNote={t(
                        "empty",
                        podEnded
                          ? "usagePodEndedNote"
                          : "usagePodNotRunningNote"
                      )}
                      cpu={podWithMetrics?.cpuMillicores}
                      memory={podWithMetrics?.memoryBytes}
                      cpuLimit={pod?.cpuLimits ? parseCPU(pod.cpuLimits) : null}
                      cpuRequest={
                        pod?.cpuRequests ? parseCPU(pod.cpuRequests) : null
                      }
                      memoryRequest={
                        pod?.memoryRequests
                          ? parseMemory(pod.memoryRequests)
                          : null
                      }
                      memoryLimit={
                        pod?.memoryLimits ? parseMemory(pod.memoryLimits) : null
                      }
                      restarts={pod?.restartCount ?? null}
                      sampledAt={podSampledAt}
                      status={podStatus}
                      reading={{
                        pending: podMetricsQuery.isPending,
                        error: podMetricsQuery.data
                          ? null
                          : podMetricsQuery.error,
                        retry: podMetricsQuery.refetch,
                      }}
                      connections={connections.data}
                      history={
                        pod?.namespace && pod?.name
                          ? {
                              kind: "pod",
                              namespace: pod.namespace,
                              pod: pod.name,
                            }
                          : undefined
                      }
                    />
                  }
                  traffic={<TrafficChain query={connections} />}
                >
                  {pod && (
                    <RelatedResources
                      ownerReferences={pod.ownerReferences}
                      namespace={pod.namespace}
                      connections={connections.data}
                    />
                  )}
                </WorkloadOverview>

                {pod && (
                  <VolumeRows
                    volumes={pod.volumes}
                    namespace={pod.namespace}
                    containerCount={
                      pod.containers.length + pod.initContainers.length
                    }
                  />
                )}
                <KeyValueSection
                  title={t("columns", "labels")}
                  count={Object.keys(pod?.labels ?? {}).length}
                  items={recordToKeyValues(pod?.labels ?? {})}
                  emptyMessage={t("empty", "noLabels")}
                />
                <KeyValueSection
                  title={t("columns", "annotations")}
                  count={Object.keys(pod?.annotations ?? {}).length}
                  items={recordToKeyValues(pod?.annotations ?? {})}
                  emptyMessage={t("empty", "noAnnotations")}
                />
              </>
            ),
          },
          connectionsTab(connections, t, deliveryQuery),
          {
            id: "network-policies",
            // The kind's own name, which is never translated.
            label: "NetworkPolicies",
            glyph: viewGlyph(Shield),
            content: pod ? <PodNetworkPolicies pod={pod} /> : null,
          },
          {
            id: "containers",
            label: t("columns", "containers"),
            // A container has no kind of its own; it is what a Pod is made of,
            // so it arrives under the Pod's cube and the Pod's hue — the same
            // mark the reader clicked to get here.
            glyph: kindGlyph(ResourceType.Pod),
            // The dot displaces the count rather than joining it: a pod with a
            // dead container is not asking how many it has.
            mark:
              problem?.tab === "containers"
                ? severityMark(problem.tone, problem.headline)
                : countMark(pod ? podContainers(pod).length : 0),
            content: pod ? (
              <ContainerRows
                pod={pod}
                namespace={pod.namespace}
                podName={pod.name}
                onOpenShell={openTerminal}
                shellDenied={denied.shell}
                onOpenLogs={openLogs}
              />
            ) : null,
          },
          {
            id: "logs",
            label: t("action", "logs"),
            glyph: viewGlyph(AlignLeft),
            kind: "surface",
            content: pod ? (
              <LogViewer
                key={`logs:${logContainer ?? ""}`}
                podName={pod.name}
                podUid={pod.uid}
                namespace={pod.namespace}
                containers={podContainers(pod)}
                soloContainer={logContainer}
              />
            ) : null,
          },
          {
            id: "shell",
            label: t("columns", "shell"),
            glyph: viewGlyph(SquareTerminal),
            kind: "surface",
            mark: shellSession
              ? liveMark(
                  t("empty", "sessionAttachedTo", {
                    container: shellSession.container,
                  })
                )
              : undefined,
            content: pod ? (
              <PodShell
                pod={pod}
                asked={pane?.uid === pod.uid ? pane : null}
                named={requestedShell}
                onStart={askShell}
                onClaim={claimShell}
                onChoose={openTerminal}
                onOpenLogs={openLogs}
                onDebug={() =>
                  pod && setDebug({ uid: pod.uid, for: "shell", target: null })
                }
                denied={denied}
                onEnd={handleTerminalClose}
              />
            ) : null,
          },
          {
            id: "files",
            label: t("columns", "files"),
            glyph: viewGlyph(FolderOpen),
            kind: "surface",
            content: !pod ? null : filesAsked === pod.uid ||
              !filesWouldRun(pod, through) ? (
              <FilesTab
                key={`files:${pod.uid}:${through?.via.container ?? ""}`}
                pod={pod}
                through={through}
                onDebug={(target) =>
                  pod && setDebug({ uid: pod.uid, for: "files", target })
                }
                debugDenied={denied.ephemeral}
                onStopVia={() => setFilesVia(null)}
              />
            ) : (
              <StartOnAsk
                icon={FolderOpen}
                headline={t("empty", "filesWait")}
                body={t("empty", "filesWaitBody", {
                  tab: t("columns", "files"),
                })}
                action={t("action", "readFiles")}
                onStart={askFiles}
              />
            ),
          },
          {
            id: "checks",
            label: t("checks", "tab"),
            glyph: viewGlyph(Stethoscope),
            content: pod ? (
              <ChecksTab key={`checks:${pod.uid}`} pod={pod} />
            ) : null,
          },
          {
            id: "conditions",
            label: t("columns", "conditions"),
            glyph: viewGlyph(BadgeCheck),
            mark:
              problem?.tab === "conditions" && problem.tone === "info"
                ? severityMark(problem.tone, problem.headline)
                : conditionsMark(pod?.status.conditions, t),
            content: (
              <Section>
                <SectionHeader
                  title={t("columns", "conditions")}
                  count={pod?.status.conditions.length}
                />
                <ConditionRows
                  conditions={pod?.status.conditions ?? []}
                  subject={{ kind: ResourceType.Pod, name, namespace }}
                />
              </Section>
            ),
          },
          auditTab(audit, t),
          eventsTab(podEvents, t, { kind: ResourceType.Pod, name: name ?? "" }),
          changesTab(
            pod
              ? {
                  kind: "Pod",
                  name: pod.name,
                  namespace: pod.namespace,
                  createdAt: pod.createdAt,
                }
              : null,
            t
          ),
          yamlTab({
            yaml,
            onCopy: copyYaml,
            title: pod?.name || "Pod YAML",
            resourceKind: ResourceType.Pod,
            resourceName: pod?.name || name || "",
            namespace: pod?.namespace || namespace,
          }),
        ]}
      />

      {pod && (
        <PortForwardDialog
          open={portForwardOpen}
          onOpenChange={setPortForwardOpen}
          target={{
            kind: "Pod",
            name: pod.name,
            namespace: pod.namespace,
            ports: podForwardPorts(pod),
          }}
        />
      )}

      {pod && (
        <DebugPodDialog
          key={pod.uid}
          expectedUid={pod.uid}
          open={debug !== null}
          onOpenChange={(open) => {
            if (!open) setDebug(null);
          }}
          podName={pod.name}
          namespace={pod.namespace}
          containers={lifetimeContainers(pod).map((c) => c.name)}
          preferredTarget={debug?.target ?? undefined}
          traceByDefault={debug?.for === "files"}
          kubernetesVersion={clusterInfo?.git_version}
          onDebugStart={handleDebugStart}
        />
      )}
    </>
  );
}
