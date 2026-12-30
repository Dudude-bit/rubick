import { ClusterList } from "@/components/cluster/ClusterList";
import {
  CloudLogin,
  LoginCheck,
  LoginFields,
  LoginProvider,
} from "@/components/cluster/CloudLogin";
import { useCloudLoginCheck } from "@/hooks/useCloudLoginCheck";
import { useCloudLogin } from "@/hooks/useCloudLogin";
import { ErrorDetails } from "@/components/ui/error-details";
import { Spinner } from "@/components/ui/spinner";
import { Eyebrow, Reading } from "@/components/ui/states";
import { Unknown } from "@/components/ui/unknown";
import { useState } from "react";
import { CircleCheck } from "lucide-react";

import { useClusterFilter, type ClusterFilter } from "@/hooks/useClusterFilter";
import { useKubeconfigPath } from "@/hooks/useKubeconfigPath";
import { useOpenCluster } from "@/hooks/useOpenCluster";
import { useShownPath } from "@/lib/hide-paths";
import { useRealtimeAge } from "@/hooks/useRealtimeAge";
import {
  connectingTo,
  failedAt,
  useClusterStore,
  wayBackTo,
} from "@/stores/clusterStore";
import { verbatim } from "@/lib/error-utils";
import { cn } from "@/lib/utils";
import type {
  ConnectAttempt,
  ConnectFailure,
  KubeconfigSource,
} from "@/generated/types";
import {
  FAILURE,
  failureLine,
  isSignInFailure,
  useConnectionError,
} from "@/components/cluster/connect-failure";
import { useT, type T } from "@/i18n/useT";
import { ClusterHealthPanel } from "./ClusterHealthPanel";

/**
 * The first screen anyone sees.
 *
 * The app has already read the kubeconfig and knows exactly which clusters
 * exist, so the screen is that list rather than a greeting pointing at a
 * control.
 *
 * Two people open it — someone who has never typed `kubectl`, and an SRE
 * who wants the path and the server's verbatim error. Splitting the
 * difference patronises one and fails the other, so every state here is
 * layered the way the pod pages already are: a plain sentence on top, the
 * machine's own words in mono underneath, both always present.
 *
 * Nothing below is written unless the backend actually said it. Where a
 * fact is not available the line is absent rather than plausible.
 */
export function ClusterFrontDoor() {
  const t = useT();
  const contexts = useClusterStore((s) => s.contexts);
  // The needle, the rows and the count beside the heading, from one place —
  // a heading that kept reading `contexts.length` would go on saying "42
  // contexts" over three rows, with nothing failing anywhere.
  const cluster = useClusterFilter();
  const connecting = useClusterStore(connectingTo);
  const failed = useClusterStore(failedAt);
  const connectStartedAt = useClusterStore((s) => s.connectStartedAt);
  const isLoading = useClusterStore((s) => s.isLoading);
  const error = useConnectionError();
  const openCluster = useOpenCluster();
  const disconnect = useClusterStore((s) => s.disconnect);
  const wayBack = useClusterStore(wayBackTo);

  const kubeconfig = useKubeconfigPath();

  if (connecting) {
    return (
      <Door>
        <Connecting
          context={connecting}
          startedAt={connectStartedAt}
          onCancel={() => (wayBack ? openCluster(wayBack) : disconnect())}
        />
      </Door>
    );
  }

  if (failed && error) {
    return (
      <Door>
        <Failed
          context={failed}
          message={error}
          onRetry={() => openCluster(failed)}
          wayBack={wayBack}
          onBack={openCluster}
        />
        <div className="mt-7">
          <ClusterList
            contexts={cluster.shown}
            total={cluster.total}
            filter={cluster.filter}
            onFilterChange={cluster.setFilter}
            query={cluster.query}
            inputRef={cluster.inputRef}
            onSelect={openCluster}
          />
        </div>
        <SourceLine kubeconfig={kubeconfig} />
      </Door>
    );
  }

  // Initialising: the kubeconfig is being read and the saved cluster is a
  // beat from auto-connecting. A static screen here reads as "nothing is
  // happening", which is the opposite of what is true.
  if (contexts.length === 0 && isLoading) {
    return (
      <Door>
        <div className="flex items-center gap-2.5 text-xs text-fg-mut">
          <Spinner size="sm" aria-hidden />
          {t("cluster", "readingKubeconfig")}
        </div>
      </Door>
    );
  }

  if (contexts.length === 0) {
    return (
      <Door>
        <NoClusters kubeconfig={kubeconfig} />
      </Door>
    );
  }

  return (
    <Door>
      {error === null &&
        kubeconfig.source !== undefined &&
        kubeconfig.source.error == null && (
          <ClusterHealthPanel contexts={contexts} onSelect={openCluster} />
        )}
      <Heading
        title={t("cluster", "connectACluster")}
        sub={subheading(t, cluster)}
      />
      <div className="mt-5">
        <ClusterList
          contexts={cluster.shown}
          total={cluster.total}
          filter={cluster.filter}
          onFilterChange={cluster.setFilter}
          query={cluster.query}
          inputRef={cluster.inputRef}
          onSelect={openCluster}
        />
      </div>
      <SourceLine kubeconfig={kubeconfig} />
    </Door>
  );
}

/**
 * How many clusters are on offer, and what to do about them.
 *
 * "Pick one to start" is dropped when the filter has excluded everything: the
 * count is still worth saying — it is how the reader knows the kubeconfig has
 * 93 clusters and their needle reached none of them — but an instruction to
 * pick one of nothing is an instruction that cannot be followed.
 */
function subheading(t: ReturnType<typeof useT>, cluster: ClusterFilter) {
  const filtered = cluster.filtering;
  const count = filtered
    ? t("count", "contextsMatching", {
        shown: cluster.shown.length,
        n: cluster.total,
      })
    : t("count", "contexts", { n: cluster.total });

  if (filtered && cluster.shown.length === 0) return count;
  return `${count} ${t("cluster", "pickOneToStart")}`;
}

/**
 * The column this screen is, and where it sits.
 *
 * Centred across the window; down the page, offset from the top rather
 * than centred. The block grows — one context is four lines, fifteen is a
 * full page — and vertical centring would slide the heading upward with
 * every cluster added, so the same screen would meet two people in two
 * different places. A fixed offset keeps "Connect a cluster" where it was
 * last time and lets the list grow downward.
 *
 * The offset is a fraction of the window rather than a constant so it stays
 * a proportion on a laptop and on a monitor, and it is clamped at both ends
 * so a short window does not lose the heading off the top and a tall one
 * does not strand it in the middle.
 */
function Door({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex h-full justify-center px-4">
      <div className="w-full min-w-0 max-w-[560px] pb-10 pt-[clamp(2rem,16vh,10rem)] animate-in fade-in duration-200">
        {children}
      </div>
    </div>
  );
}

function Heading({ title, sub }: { title: string; sub?: React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-[3px] wrap-anywhere">
      <h1 className="text-title font-semibold tracking-tight text-fg">
        {title}
      </h1>
      {sub && <p className="text-xs text-fg-mut">{sub}</p>}
    </div>
  );
}

/**
 * The second layer: what the machine did, in its own words. Kept in mono
 * and at the faintest contrast the theme has, so it is skipped by a
 * reader who does not want it and found instantly by one who does.
 */
function Machine({
  children,
  tone,
}: {
  children: React.ReactNode;
  tone?: "error";
}) {
  return (
    <p
      className={cn(
        "mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-caption",
        tone === "error" ? "text-err" : "text-fg-fnt"
      )}
    >
      {children}
    </p>
  );
}

const Mono = ({ children }: { children: React.ReactNode }) => (
  <span className="min-w-0 whitespace-pre-wrap wrap-anywhere font-mono">
    {children}
  </span>
);

/** A word to click that is not a button, because it is not the point of
 *  the screen it sits on. */
function Act({
  children,
  onClick,
  disabled,
}: {
  children: React.ReactNode;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="rounded-sm text-fg-mut underline decoration-dotted underline-offset-2 transition-colors hover:text-fg focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-info disabled:text-fg-fnt"
    >
      {children}
    </button>
  );
}

type Kubeconfig = ReturnType<typeof useKubeconfigPath>;

function ReloadAct({
  kubeconfig,
  children,
}: {
  kubeconfig: Kubeconfig;
  children: React.ReactNode;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <Act
      disabled={busy || kubeconfig.isPending}
      onClick={() => {
        setBusy(true);
        void Promise.resolve(kubeconfig.reload())
          .catch(() => undefined)
          .finally(() => setBusy(false));
      }}
    >
      {busy && (
        <Spinner size="xs" aria-hidden className="mr-1 inline align-middle" />
      )}
      {children}
    </Act>
  );
}

/** The kubeconfig as provenance, with both ways to change it in reach. */
function SourceLine({ kubeconfig }: { kubeconfig: Kubeconfig }) {
  const t = useT();
  const show = useShownPath();
  const read = readFile(kubeconfig.source);

  return (
    <div className="mt-5 flex flex-wrap items-baseline gap-x-3 gap-y-1 border-t border-hair pt-2.5 text-caption text-fg-fnt">
      {kubeconfig.sourceError ||
      kubeconfig.pathError ||
      kubeconfig.source?.error ? (
        <span className="text-warn">
          {t("settings", "kubeconfigUnreadable")}
        </span>
      ) : !kubeconfig.source ? (
        <span>{t("settings", "readingFile")}</span>
      ) : (
        <>
          <span>{t("cluster", "readFrom")}</span>
          <span className="min-w-0 whitespace-pre-wrap wrap-anywhere font-mono text-fg-mut">
            {read ? show(read) : t("cluster", "defaultLookup")}
          </span>
        </>
      )}
      <Act
        onClick={() => void kubeconfig.choose()}
        disabled={!kubeconfig.canChange}
      >
        {t("action", "change")}
      </Act>
      <ReloadAct kubeconfig={kubeconfig}>{t("action", "reload")}</ReloadAct>
      {kubeconfig.overridePath && (
        <Act
          onClick={() => kubeconfig.clearPath()}
          disabled={!kubeconfig.canChange}
        >
          {t("action", "useTheDefault")}
        </Act>
      )}
    </div>
  );
}

/** A failed lookup can establish neither absence nor a successful empty read. */
function NoClusters({ kubeconfig }: { kubeconfig: Kubeconfig }) {
  const t = useT();
  const source = kubeconfig.source;
  const found = source?.candidates.some((c) => c.exists === true) ?? false;
  const counts = source?.counts;
  // A file that did not parse was never read, whatever is on disk.
  const unreadable = Boolean(source?.error);
  const show = useShownPath();

  const lookupError = kubeconfig.sourceError ?? kubeconfig.pathError;
  if (lookupError) {
    return (
      <>
        <Unknown
          className="whitespace-pre-wrap wrap-anywhere"
          question={t("settings", "kubeconfigUnreadable")}
          error={lookupError}
          onRetry={() => kubeconfig.reload()}
        />
        <div className="mt-4 flex flex-wrap items-baseline gap-x-3 text-caption">
          <Act
            disabled={!kubeconfig.canChange}
            onClick={() => void kubeconfig.choose()}
          >
            {t("action", "chooseFile")}
          </Act>
        </div>
      </>
    );
  }

  if (!source) return <Reading>{t("cluster", "readingKubeconfig")}</Reading>;

  if (found) {
    return (
      <>
        <Heading
          title={t(
            "empty",
            unreadable ? "configWillNotParse" : "configHasNoClusters"
          )}
          sub={t(
            "empty",
            unreadable ? "configWillNotParseSub" : "configHasNoClustersSub"
          )}
        />
        <div className="mt-4 flex flex-wrap items-baseline gap-x-3 text-caption">
          <Act
            disabled={!kubeconfig.canChange}
            onClick={() => void kubeconfig.choose()}
          >
            {t("action", "chooseDifferentFile")}
          </Act>
          <ReloadAct kubeconfig={kubeconfig}>{t("action", "reload")}</ReloadAct>
        </div>
        <Machine>
          {!unreadable && (
            <>
              <span>{t("cluster", "wasRead")}</span>
              <Mono>{show(readFile(source) ?? "")}</Mono>
            </>
          )}
          {counts && (
            <span>
              · {t("count", "contexts", { n: counts.contexts })},{" "}
              {t("count", "clusters", { n: counts.clusters })},{" "}
              {t("count", "users", { n: counts.users })}
            </span>
          )}
          {source?.error && <Mono>{show(source.error)}</Mono>}
        </Machine>
      </>
    );
  }

  return (
    <>
      <Heading
        title={t("empty", "notConnectedYet")}
        sub={t("empty", "noKubeconfigFound")}
      />
      <Eyebrow className="mb-1 mt-5">{t("empty", "getOneRunning")}</Eyebrow>
      <Route name="Docker Desktop" hint={t("empty", "dockerDesktopHint")} />
      <Route
        name="minikube · kind · k3d"
        hint={t("empty", "localClusterHint")}
      />
      <Route
        name={t("empty", "haveOneElsewhere")}
        hint={t("empty", "pointAtConfigHint")}
      />
      <div className="mt-4 flex flex-wrap items-baseline gap-x-3 text-caption">
        <Act
          disabled={!kubeconfig.canChange}
          onClick={() => void kubeconfig.choose()}
        >
          {t("action", "chooseFile")}
        </Act>
        <ReloadAct kubeconfig={kubeconfig}>
          {t("action", "lookAgain")}
        </ReloadAct>
      </div>
      <Machine>
        <span>{t("empty", "lookedAt")}</span>
        {source.candidates.map((candidate, index) => (
          <Mono key={`${index}:${candidate.path}`}>{show(candidate.path)}</Mono>
        ))}
        <span>· {origin(source, t)}</span>
      </Machine>
    </>
  );
}

function origin(
  source: KubeconfigSource | undefined,
  t: ReturnType<typeof useT>
) {
  switch (source?.candidates[0]?.origin) {
    case "override":
      return t("cluster", "originOverride");
    case "env":
      return t("cluster", "originEnv");
    default:
      return t("settings", "provenanceDefault");
  }
}

/** A way to get a cluster, in the same row shape as a cluster. */
function Route({ name, hint }: { name: string; hint: string }) {
  return (
    <div className="grid grid-cols-[6px_1fr_auto] items-center gap-[9px] px-[7px] py-[5px] text-xs">
      <span className="h-1.5 w-1.5 rounded-full border border-fg-fnt" />
      <span className="truncate text-fg-mid">{name}</span>
      <span className="whitespace-nowrap text-caption text-fg-fnt">{hint}</span>
    </div>
  );
}

/**
 * Waiting, with the two things a wait has to say: how long it has been,
 * and how to stop it.
 */
function Connecting({
  context,
  startedAt,
  onCancel,
}: {
  context: string;
  startedAt: number | null;
  onCancel: () => void;
}) {
  const t = useT();
  const show = useShownPath();
  const elapsed = useRealtimeAge(
    startedAt ? new Date(startedAt).toISOString() : null
  );
  const login = useClusterStore((s) => s.pendingLogin);
  const browser = login?.alreadySignedIn ? undefined : login?.target;
  const check = useCloudLoginCheck(context, browser, true);
  const info = useClusterStore((s) =>
    s.contexts.find((ctx) => ctx.name === context)
  );

  return (
    <>
      <div className="flex items-start gap-2.5">
        {/* The one screen whose whole message is "something is happening":
            it says so with motion, not just with an ellipsis. */}
        <Spinner size="sm" aria-hidden className="mt-0.5 text-fg-fnt" />
        <Heading
          title={t("cluster", "connectingTo", { context })}
          sub={
            browser && check.status !== "ready"
              ? t("cluster", "loginBrowser")
              : !login && info?.exec_command
                ? t("cluster", "authPrompt")
                : t("cluster", "waitingForApiServer")
          }
        />
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1 text-caption text-fg-fnt">
        {login && <LoginProvider login={login.target} />}
        <Act onClick={onCancel}>{t("action", "cancel")}</Act>
        {startedAt && <span className="font-mono">{elapsed}</span>}
      </div>
      {/* Either fact is the machine's own; neither is invented, and when
          the kubeconfig carries neither, nothing is printed. */}
      {login ? (
        <div className="mt-4 space-y-3">
          <LoginFields login={login.target} />
          {browser && <LoginCheck check={check} />}
        </div>
      ) : (
        (info?.exec_command || info?.server) && (
          <Machine>
            {info.exec_command ? (
              <>
                <span>{t("cluster", "runningCommand")}</span>
                <Mono>{show(info.exec_command)}</Mono>
              </>
            ) : (
              <>
                <span>{t("cluster", "reaching")}</span>
                <Mono>{info.server}</Mono>
              </>
            )}
          </Machine>
        )
      )}
    </>
  );
}

/** Everything behind the human line, in the order it happened. */
function detailsOf(
  t: T,
  message: string,
  attempt: ConnectAttempt | undefined,
  server: string | null | undefined
): string {
  const proxy = attempt?.proxy;
  return [
    verbatim(message),
    proxy?.state === "failed"
      ? `${t("cluster", "proxyFailed", { kubectl: proxy.kubectl })}\n${verbatim(proxy.stderr.trim() || proxy.error)}`
      : null,
    server ? `${t("cluster", "server")} ${server}` : null,
  ]
    .filter(Boolean)
    .join("\n\n");
}

function Failed({
  context,
  message,
  onRetry,
  wayBack,
  onBack,
}: {
  context: string;
  message: string;
  onRetry: () => void;
  wayBack: string | null;
  onBack: (context: string) => void;
}) {
  const t = useT();
  const info = useClusterStore((s) =>
    s.contexts.find((ctx) => ctx.name === context)
  );
  const attempt = useClusterStore((s) => s.failedAttempt);
  const loginError = useClusterStore((s) => s.loginError);
  const failure: ConnectFailure =
    loginError === "loginCancelled"
      ? "signInCancelled"
      : loginError
        ? "signIn"
        : attempt?.direct.state === "failed"
          ? attempt.direct.failure
          : "unknown";
  const {
    data: login,
    isLoading,
    retry,
  } = useCloudLogin(
    failure === "credentials" || isSignInFailure(failure) ? context : null
  );
  const { icon: Icon, title } = FAILURE[failure];
  const cancelled = failure === "signInCancelled";

  return (
    <>
      <div className="flex items-start gap-2.5">
        <Icon
          aria-hidden="true"
          className={`mt-0.5 h-4 w-4 flex-none ${cancelled ? "text-fg-mut" : "text-err"}`}
        />
        <Heading
          title={
            cancelled
              ? t("auth", "cancelled")
              : t("cluster", title, { context })
          }
          sub={
            cancelled
              ? context
              : loginError
                ? message
                : failureLine(
                    t,
                    failure,
                    context,
                    info?.server,
                    info?.exec_command
                  )
          }
        />
      </div>
      {(login || isLoading || retry) && (
        <div className="mt-4">
          <CloudLogin context={context} login={login} retry={retry} />
        </div>
      )}
      <div className="mt-4 flex flex-wrap items-baseline gap-x-3 text-caption text-fg-fnt">
        <Act onClick={onRetry}>{t("action", "retry")}</Act>
        {wayBack && (
          <Act onClick={() => onBack(wayBack)}>
            <CircleCheck
              aria-hidden="true"
              className="mr-1 inline size-3 -translate-y-px text-ok"
            />
            {t("cluster", "backToConnected", { context: wayBack })}
          </Act>
        )}
        <span>{t("cluster", "orPickAnother")}</span>
      </div>
      <SecondWay attempt={attempt} />
      <ErrorDetails
        className="mt-2"
        text={detailsOf(t, message, attempt, info?.server)}
      />
    </>
  );
}

/**
 * Whether the second way in was tried, in one line. What kubectl printed,
 * and where kubectl lives, are details.
 */
function SecondWay({ attempt }: { attempt: ConnectAttempt | undefined }) {
  const t = useT();
  const proxy = attempt?.proxy;
  if (!proxy || proxy.state === "notTried" || proxy.state === "ok") return null;
  return (
    <Machine>
      <span>
        {proxy.state === "noKubectl"
          ? t("cluster", "proxyNoKubectl")
          : t("cluster", "proxyFailedToo")}
      </span>
    </Machine>
  );
}

/**
 * The path that was actually read: the first candidate that exists, since
 * that is the one `Kubeconfig::read` opens.
 */
function readFile(source: KubeconfigSource | undefined) {
  return (
    source?.candidates.find((candidate) => candidate.exists === true)?.path ??
    null
  );
}
