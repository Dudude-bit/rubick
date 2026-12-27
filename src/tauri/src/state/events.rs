//! `AppEvent` enum and the per-variant payload helpers carried over
//! the broadcast channel to the frontend.

use crate::logs::{LogFormat, LogLevel, StyledSegment};
use std::collections::BTreeMap;

/// One log line as carried inside a `LogBatch`. Mirrors the subset of
/// `LogLine` that the frontend consumes — pod/container/namespace are
/// per-batch context (already known by the receiving hook) so they're
/// omitted here to keep the payload small.
#[derive(Debug, Clone, serde::Serialize)]
pub struct LogLineEvent {
    pub message: String,
    pub timestamp: Option<String>,
    pub level: Option<LogLevel>,
    pub format: LogFormat,
    pub fields: Option<BTreeMap<String, String>>,
    pub raw: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub segments: Option<Vec<StyledSegment>>,
}

/// Operation type for a resource-watch event. Mirrors `kube::runtime::watcher::Event`
/// flattened to a string the frontend can switch on.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum WatchOp {
    /// Resource was added or updated (the watcher merges these).
    Applied,
    /// Resource was deleted.
    Deleted,
    /// A (re)sync started. What follows, up to the matching `synced`,
    /// is the complete new state — but only once `synced` arrives, so
    /// the frontend stages the burst instead of clearing what it
    /// holds. Clearing here paints "no resources in the current scope"
    /// over a healthy cluster for the whole burst: the list query is
    /// long since loaded, so nothing renders a skeleton, and a resync
    /// is exactly when an apiserver restart or a "too old resource
    /// version" makes a reader look at their cluster.
    Restarted,
    /// The resync is complete: what was staged since `restarted` is
    /// the whole collection and can be swapped in as one update.
    Synced,
    /// Watch failed N times in a row without recovery (typically RBAC
    /// `watch` verb missing, or kube-apiserver unreachable). The
    /// frontend should fall back to periodic refresh and tell the
    /// user. The watcher task keeps retrying in the background; if
    /// it eventually recovers, an `applied`/`restarted` resets the
    /// state and a fresh `failed` would only be emitted after another
    /// streak of errors.
    Failed,
}

/// A resource serialised once, where the watch read it: the broadcast clone
/// and the bridge copy its bytes instead of walking a tree of `Value`s, about
/// eight times less work on a ten-thousand-pod resync.
pub type RawJson = Box<serde_json::value::RawValue>;

/// One change inside a `ResourceWatchEvent` batch.
#[derive(Debug, Clone, serde::Serialize)]
pub struct WatchChange {
    pub op: WatchOp,
    /// The transformed resource on `applied`/`deleted`. `None` on the
    /// resync markers and on `failed`, which say something about the
    /// stream rather than about an object.
    pub resource: Option<RawJson>,
}

/// Why a long-lived stream stopped without the frontend asking it to.
///
/// The two read completely differently on screen and only one of them
/// has an action behind it, so the distinction has to survive the trip
/// to the frontend rather than being flattened into one message.
// kebab-case, not lowercase: `gone` and `broken` are unaffected, and a
// multi-word variant has to arrive as `no-previous-run` rather than as
// an unreadable `nopreviousrun`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum StreamFailureKind {
    /// The thing being streamed is no longer there: the pod was
    /// deleted, the container exited, the log source reached EOF while
    /// following. Expected, and no amount of retrying brings it back.
    Gone,
    /// The transport failed while the resource itself may well still be
    /// running: a rejected WebSocket upgrade, an unreachable
    /// kube-apiserver, a read error mid-stream. Retrying is worth
    /// offering.
    Broken,
    /// The previous run that was asked for does not exist: the
    /// container has never restarted, so there is nothing before the
    /// run already on screen. Nothing is wrong — the question has no
    /// answer, and the control that asked it should say so instead of
    /// reporting a failure.
    NoPreviousRun,
    /// The run happened and the node dropped its log. Not a transport
    /// failure: retrying reaches the same node, which still does not have it.
    LogNotKept,
    /// The node stopped following a container the pod's status still shows
    /// on the same run: it closed the body, or gave up with its own words
    /// (`failed to create fsnotify watcher: too many open files`), which the
    /// message carries. The container did not end, so following again is
    /// worth offering.
    FollowStopped,
    /// The cluster said no to this user: a 403. Nothing broke and nothing
    /// is gone, so the panel leads with the refusal rather than a retry.
    Refused,
}

/// The kubelet's answer, with a 200 and `text/plain`, when the node no longer
/// has the log: a refusal shaped exactly like output. Matched as the whole
/// body, never as a substring, so a program printing the sentence among its
/// own lines keeps its logs.
#[must_use]
pub fn is_runtime_dropped_log(body: &str) -> bool {
    let body = body.trim();
    !body.contains('\n') && body.starts_with(DROPPED_LOG)
}

const DROPPED_LOG: &str = "unable to retrieve container logs for ";

/// The same refusal inside an error rather than a body: some versions answer
/// the log request with a 400 carrying that sentence, and by the time it
/// reaches `classify` it is wrapped in the apiserver's and this app's own
/// words. Read as a substring on purpose — error text is not container
/// output, which is why `is_runtime_dropped_log` must never be.
#[must_use]
pub fn mentions_dropped_log(text: &str) -> bool {
    text.contains(DROPPED_LOG)
}

/// The apiserver's phrasing when `--previous` is asked of a container
/// that has never restarted: a 400 reading `previous terminated
/// container "wait-for-db" in pod "init-demo" not found`.
///
/// It has to be recognised before the generic rule below, which sees
/// the trailing "not found" and would announce that the pod is gone —
/// the exact lie `StreamFailureKind` exists to prevent, aimed this time
/// at a pod sitting there perfectly intact.
#[must_use]
pub fn is_missing_previous_run(text: &str) -> bool {
    text.contains("previous terminated container")
}

impl StreamFailureKind {
    /// Classify a backend error as "the resource went away" vs "the
    /// connection broke".
    ///
    /// Only a `NotFound` — either our own variant or a 404 the
    /// apiserver phrased as `pods "x" not found` — proves the resource
    /// is gone. Everything else is treated as a transport failure,
    /// deliberately: telling someone their pod is gone when it is
    /// actually running sends them hunting through a healthy cluster,
    /// which is the failure mode this whole event exists to kill.
    #[must_use]
    pub fn classify(error: &crate::error::Error) -> Self {
        if error.is_refusal() {
            return Self::Refused;
        }
        if matches!(error, crate::error::Error::NoPreviousRun { .. }) {
            return Self::NoPreviousRun;
        }
        if matches!(error, crate::error::Error::LogNotKept { .. }) {
            return Self::LogNotKept;
        }
        if matches!(error, crate::error::Error::NotFound { .. }) {
            return Self::Gone;
        }
        let text = error.to_string();
        if is_missing_previous_run(&text) {
            return Self::NoPreviousRun;
        }
        // Before the generic rule below: this sentence ends in nothing
        // recognisable, so it would fall through to `Broken` and be offered a
        // reconnect that reaches the same node, which still does not have it.
        if mentions_dropped_log(&text) {
            return Self::LogNotKept;
        }
        let text = text.to_lowercase();
        if text.contains("not found") || text.contains("notfound") {
            Self::Gone
        } else {
            Self::Broken
        }
    }
}

/// Peel the Rust error wrapping off a message before it goes on screen.
///
/// `Error`'s `Display` prepends its variant label and each call site
/// prepends its own context, so a rejected exec upgrade arrives as
/// `Terminal error: Failed to exec: failed to upgrade to a WebSocket
/// connection: 500`. Only the innermost clause tells the reader
/// anything; the prefixes are bookkeeping from layers they never see.
#[must_use]
pub fn readable_cause(error: &crate::error::Error) -> String {
    const WRAPPERS: [&str; 9] = [
        "Permission denied: ",
        "Terminal error: ",
        "Log streaming error: ",
        "Kubernetes API error: ",
        "Connection error: ",
        "Internal error: ",
        "Failed to exec: ",
        "Failed to start log stream: ",
        "Failed to get logs: ",
    ];

    let text = error.to_string();
    let mut rest = text.trim();
    while let Some(stripped) = WRAPPERS.iter().find_map(|w| rest.strip_prefix(w)) {
        rest = stripped.trim();
    }
    crate::resources::shown_text(if rest.is_empty() { text.trim() } else { rest })
}

/// Why an interactive sign-in ended without a credential.
///
/// `Said` is the provider's or the helper's own words and is quoted; the
/// rest are the app's own observation, named so the reader sees them in
/// their own language. A plain cancellation carries nothing: the toast
/// already says the flow was cancelled, in the reader's language.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(tag = "says", rename_all = "camelCase")]
pub enum AuthOutcome {
    /// The provider's or the credential helper's own words.
    Said { text: String },
    /// The wait for the browser ran out.
    TimedOut,
    /// The exec plugin answered without a token in it.
    NoTokenInCredential,
    /// The callback's `state` did not match the one sent.
    StateMismatch,
    /// A newer attempt on the same context took over.
    Superseded,
    /// The reader moved to another cluster while this was waiting.
    SwitchedAway,
}

/// Events that can be broadcast to frontend.
///
/// Serialised flat, as the fields of the variant plus `channel`, the event's
/// name: `{ "channel": "log-batch", "stream_id": …, "lines": … }`. The tag
/// is what lets the generated TypeScript union hand each listener its own
/// payload type, so a renamed field or channel fails to compile there.
/// Fields stay `snake_case`, unlike command answers.
#[derive(Debug, Clone, serde::Serialize)]
#[serde(tag = "channel", rename_all = "kebab-case")]
pub enum AppEvent {
    /// Batch of log lines for a single stream. The streamer flushes
    /// every ~50ms (or sooner if the buffer fills) so that verbose
    /// pods don't generate one Tauri round-trip per line. Always
    /// non-empty.
    LogBatch {
        stream_id: String,
        lines: Vec<LogLineEvent>,
    },
    /// A log that is read rather than followed, a previous run above all,
    /// reached its end. `lines` is how many it held before intake chose
    /// among them, so a pane with none can tell a run that wrote nothing
    /// from one whose lines it did not keep. After the stream's last batch;
    /// a read that failed says `stream-failed` instead.
    LogRead { stream_id: String, lines: u64 },
    /// A batch of Kubernetes watch changes for one stream. Forwarded
    /// to the frontend so it can update the `TanStack` Query cache
    /// directly. Each `resource` JSON is the typed resource serialized
    /// via the same path the list/get commands use.
    ///
    /// Batched for the same reason as `LogBatch`: one Tauri event per
    /// watch event is one JS task per watch event, which React cannot
    /// batch across, so a thousand-object init burst costs a thousand
    /// renders — each rebuilding the whole table — and a thousand
    /// slots in a broadcast channel that holds a thousand.
    ///
    /// `changes` is in arrival order and never empty.
    #[serde(rename = "resource-event")]
    ResourceWatchEvent {
        stream_id: String,
        changes: Vec<WatchChange>,
        /// Set on `failed` batches with the error string (RBAC
        /// denial, network error, etc.). None for every other op.
        error: Option<String>,
    },
    /// A log stream or terminal session stopped on its own — not
    /// because the frontend closed it.
    ///
    /// Without it the failure reaches only `tracing`, and the waiting
    /// panel renders its empty state: "No output yet" for a stream
    /// that died on connect, a blank terminal for an exec whose
    /// WebSocket upgrade was rejected after `open_pod_shell` had
    /// already handed back a session id. An empty state that means "it
    /// broke" sends the reader hunting through their cluster.
    ///
    /// `stream_id` is the log stream id or the terminal session id —
    /// whichever the receiving panel is holding. `message` is written
    /// to be read by a person, not a `{:?}` of a Rust error.
    StreamFailed {
        stream_id: String,
        kind: StreamFailureKind,
        message: String,
    },
    /// A batch of cross-cluster search matches from one cluster.
    ///
    /// Emitted per (cluster, kind) as soon as that query answers, so a
    /// four-cluster search paints three clusters' results while the
    /// fourth is still connecting.
    SearchHits {
        search_id: String,
        context: String,
        replace: bool,
        hits: Vec<crate::search::SearchHit>,
    },
    /// One cluster's state within a search.
    ///
    /// Every active cluster emits exactly one terminal status —
    /// `done`, `failed` or `skipped` — so the frontend never has to
    /// guess whether an empty result list means "nothing matched" or
    /// "this cluster never answered". `reason` + `message` carry the
    /// why in words the reader can act on.
    SearchStatus {
        search_id: String,
        context: String,
        status: crate::search::SearchContextStatus,
        reason: Option<crate::search::SearchFailureKind>,
        message: Option<String>,
        matched: u32,
        truncated: bool,
        /// The kinds whose names were compared; a kind the cluster does not
        /// serve is in no list at all.
        searched: Vec<crate::search::SearchedKind>,
        /// The kinds this cluster would not list, each with why. Empty when
        /// every kind was read; `matched` counts only the others.
        unreadable: Vec<crate::search::UnreadKind>,
        /// The kinds the ownership index was still listing when this was said.
        loading: Vec<crate::search::SearchedKind>,
    },
    /// Terminal output received
    TerminalOutput { session_id: String, data: String },
    /// Terminal session closed
    TerminalClosed {
        session_id: String,
        status: Option<String>,
    },
    /// Every shell the backend holds in a container, whenever one opens,
    /// connects, starts closing or is gone.
    TerminalSessions {
        sessions: Vec<crate::terminal::TerminalSessionInfo>,
    },
    /// Port-forward status update. `pod` and `remote_port` are where the
    /// forward points now, which a `moved` changes. `stopped` and `failed`
    /// are terminal, and every forward ends on exactly one of them.
    PortForwardStatus {
        id: String,
        pod: String,
        namespace: String,
        local_port: u16,
        remote_port: u16,
        status: String,
        note: Option<crate::commands::port_forward::ForwardNote>,
        attempt: Option<u32>,
    },
    /// Auth URL requested for interactive login
    AuthUrlRequested {
        context: String,
        url: String,
        flow: String,
        session_id: Option<String>,
        /// Where the provider is expected to send the browser back, when the
        /// flow has one. A provider only accepts an address its client has
        /// registered, and the reader is the only person who can add it —
        /// naming it while they wait beats naming it once the wait times out.
        redirect_uri: Option<String>,
    },
    /// Auth flow completed
    AuthFlowCompleted {
        session_id: String,
        context: String,
        success: bool,
        why: Option<AuthOutcome>,
    },
    /// Auth flow cancelled
    AuthFlowCancelled {
        session_id: String,
        context: String,
        why: Option<AuthOutcome>,
    },
    /// A context's credentials were replaced without anybody being asked.
    ///
    /// Sent so the window can rebuild what holds the old ones: a watch keeps
    /// the `kube::Client` it started with, so a renewal that only swapped the
    /// manager's copy would renew the session and kill the screens anyway.
    CredentialsRenewed { context: String },
    /// The kubeconfig changed on disk, and these contexts' entries with it:
    /// a server, a CA or credentials. Another cluster may be behind a name.
    KubeconfigChanged { changed: Vec<String>, revision: u64 },
    /// The same endpoint now serves another cluster. Name the released session
    /// so a delayed event cannot disconnect a newer sign-in.
    ClusterReplaced { context: String, session_id: String },
    /// Auth terminal session created (for interactive exec auth)
    AuthTerminalSessionCreated {
        auth_session_id: String,
        terminal_session_id: String,
        context: String,
        command: String,
    },
    /// Where a drain stands after one look at the node.
    ///
    /// One per attempt, so a drain waiting on a budget is visibly alive
    /// rather than a spinner the reader has to guess about.
    DrainProgress {
        drain_id: String,
        node: String,
        /// 1 for the first look. The reader is told which try this is
        /// because "still waiting" and "stuck" look identical otherwise.
        attempt: u32,
        report: crate::drain::DrainReport,
    },
    /// A drain stopped, for one of the four reasons in `DrainOutcome`.
    ///
    /// Always exactly one per drain, so the frontend never has to decide
    /// whether silence means finished or lost.
    DrainFinished {
        drain_id: String,
        node: String,
        outcome: crate::drain::DrainOutcome,
        report: crate::drain::DrainReport,
        /// Only for `Failed`, and quoted from whatever broke.
        message: Option<String>,
    },
    /// Rows of one directory listing, as the tool prints them; never empty.
    FilesBatch {
        stream_id: String,
        entries: Vec<crate::files::FileEntry>,
    },
    /// The listing ended with rows, or with none and that being the answer.
    FilesDone {
        stream_id: String,
        /// Which rung answered; `None` for a listing stopped before any ran.
        with: Option<crate::files::ListedWith>,
        entries: usize,
        /// The listing was cut short; `entries` is what was seen, not a total.
        partial: bool,
        /// Lines the parser could not read, so the count is not the whole.
        unreadable: usize,
        elapsed_ms: u64,
    },
    /// The listing ended without an answer, and why: `noTools`, `refused`,
    /// `notRunning` or `failed`. Exactly one of this or `FilesDone`.
    FilesFailed {
        stream_id: String,
        reason: crate::files::ListingFailure,
        message: String,
        exit_code: Option<i32>,
        stderr: String,
        tried: Vec<String>,
    },
    /// One chunk of a pod list, sized to the IPC target; never empty.
    PodRowsBatch {
        stream_id: String,
        rows: Vec<crate::resources::PodRow>,
    },
    /// The list ended. `complete` is false when it was stopped, in which
    /// case `rows` is how many arrived and not how many there are. `rows`
    /// counts every row sent, those of an `unread` namespace included.
    PodRowsDone {
        stream_id: String,
        rows: usize,
        complete: bool,
        elapsed_ms: u64,
        unread: Vec<crate::commands::helpers::UnreadNamespace>,
    },
    /// The list ended without an answer; the message is the same text the
    /// unstreamed command would have failed with, so every reader of it
    /// still matches. Exactly one of this or `PodRowsDone`.
    PodRowsFailed { stream_id: String, message: String },
    /// The bridge to the window fell behind and `missed` events are gone.
    ///
    /// Emitted by the bridge itself, never broadcast. A watched list that
    /// lost events is short rather than stale, so every watch treats this
    /// as a failure and resumes polling.
    EventBridgeLagged { missed: u64 },
    /// The overview's watched stores for `context` changed: in `namespaces`
    /// where a namespaced object did, and across the cluster where a node did.
    /// At most one a second per cluster, so a reader that reads the overview
    /// again on it reads no faster than that.
    OverviewChanged {
        context: String,
        namespaces: Vec<String>,
        cluster: bool,
    },
    /// Audit's watched kinds for `context` changed, and `revision` with them.
    /// At most one a second, so the page reads again no faster than that.
    AuditChanged { context: String, revision: u64 },
    /// Changes to a cluster map, sized to the IPC target; never empty.
    TopologyBatch {
        stream_id: String,
        pieces: Vec<crate::resources::topology::TopologyPiece>,
    },
    /// The scope has been drawn once whole; batches after it are changes.
    TopologyReady { stream_id: String },
    /// The stream ended; exactly one per stream, on every path.
    TopologyEnded {
        stream_id: String,
        end: crate::resources::topology::TopologyEnd,
    },
    /// Live flows whose last minute changed, and the pairs it emptied. The
    /// first after connecting names the relay; `lost` and `untracked` are
    /// running counts of events Hubble dropped and pairs past the cap.
    HubbleFlows {
        stream_id: String,
        pairs: Vec<crate::integrations::hubble::LivePair>,
        gone: Vec<crate::integrations::hubble::LiveKey>,
        relay: Option<crate::integrations::hubble::RelayAt>,
        lost: u64,
        untracked: u64,
        /// Pairs the relay sent that wait for a read of their pods.
        waiting: u64,
        unreached: Vec<crate::integrations::hubble::UnreachedNode>,
    },
    /// A live stream ended; exactly one per stream, on every path.
    HubbleFlowsEnded {
        stream_id: String,
        end: crate::integrations::hubble::LiveEnd,
    },
    /// `context`'s timeline recorded new rows, or its spans or what it keeps
    /// changed. At most one a second per cluster; the window reads again
    /// from the newest row it holds.
    TimelineChanged {
        context: String,
        rows: bool,
        spans: bool,
    },
}

impl AppEvent {
    /// Tauri event channel name. Frontend `listen("...")` subscribes
    /// per-channel.
    #[must_use]
    pub fn channel(&self) -> &'static str {
        match self {
            AppEvent::LogBatch { .. } => "log-batch",
            AppEvent::LogRead { .. } => "log-read",
            AppEvent::StreamFailed { .. } => "stream-failed",
            AppEvent::ResourceWatchEvent { .. } => "resource-event",
            AppEvent::SearchHits { .. } => "search-hits",
            AppEvent::SearchStatus { .. } => "search-status",
            AppEvent::TerminalOutput { .. } => "terminal-output",
            AppEvent::TerminalClosed { .. } => "terminal-closed",
            AppEvent::TerminalSessions { .. } => "terminal-sessions",
            AppEvent::PortForwardStatus { .. } => "port-forward-status",
            AppEvent::AuthUrlRequested { .. } => "auth-url-requested",
            AppEvent::AuthFlowCompleted { .. } => "auth-flow-completed",
            AppEvent::AuthFlowCancelled { .. } => "auth-flow-cancelled",
            AppEvent::CredentialsRenewed { .. } => "credentials-renewed",
            AppEvent::KubeconfigChanged { .. } => "kubeconfig-changed",
            AppEvent::ClusterReplaced { .. } => "cluster-replaced",
            AppEvent::AuthTerminalSessionCreated { .. } => "auth-terminal-session-created",
            AppEvent::DrainProgress { .. } => "drain-progress",
            AppEvent::DrainFinished { .. } => "drain-finished",
            AppEvent::FilesBatch { .. } => "files-batch",
            AppEvent::FilesDone { .. } => "files-done",
            AppEvent::FilesFailed { .. } => "files-failed",
            AppEvent::PodRowsBatch { .. } => "pod-rows-batch",
            AppEvent::PodRowsDone { .. } => "pod-rows-done",
            AppEvent::PodRowsFailed { .. } => "pod-rows-failed",
            AppEvent::EventBridgeLagged { .. } => "event-bridge-lagged",
            AppEvent::OverviewChanged { .. } => "overview-changed",
            AppEvent::AuditChanged { .. } => "audit-changed",
            AppEvent::TopologyBatch { .. } => "topology-batch",
            AppEvent::TopologyReady { .. } => "topology-ready",
            AppEvent::TopologyEnded { .. } => "topology-ended",
            AppEvent::HubbleFlows { .. } => "hubble-flows",
            AppEvent::HubbleFlowsEnded { .. } => "hubble-flows-ended",
            AppEvent::TimelineChanged { .. } => "timeline-changed",
        }
    }

    /// The payload as the frontend receives it, serialised once.
    ///
    /// # Errors
    ///
    /// Only where a value inside cannot be JSON, which none of these can.
    pub fn to_json(&self) -> serde_json::Result<String> {
        serde_json::to_string(self)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    impl AppEvent {
        /// What the frontend receives, parsed back.
        fn payload(&self) -> serde_json::Value {
            serde_json::from_str(&self.to_json().expect("serialises")).expect("parses")
        }
    }

    fn report() -> crate::drain::DrainReport {
        crate::drain::DrainReport {
            cordon_unanswered: false,
            evicted: 1,
            already_gone: 0,
            leaving: 0,
            daemonset_pods_left: 2,
            static_pods_left: 0,
            refused: Vec::new(),
        }
    }

    /// One of every variant. The match in `sample_index` is exhaustive, so
    /// a new variant does not compile until it has a number, and
    /// `every_variant_has_a_sample` fails until it has a sample here.
    fn every_variant() -> Vec<AppEvent> {
        vec![
            AppEvent::LogBatch {
                stream_id: "log-1".into(),
                lines: vec![LogLineEvent {
                    message: "hello".into(),
                    timestamp: Some("2026-09-23T00:00:00Z".into()),
                    level: None,
                    format: LogFormat::Plain,
                    fields: None,
                    raw: "hello".into(),
                    segments: None,
                }],
            },
            AppEvent::ResourceWatchEvent {
                stream_id: "rw-1".into(),
                changes: vec![WatchChange {
                    op: WatchOp::Applied,
                    resource: Some(
                        serde_json::value::to_raw_value(&serde_json::json!({ "name": "api-0" }))
                            .unwrap(),
                    ),
                }],
                error: None,
            },
            AppEvent::StreamFailed {
                stream_id: "log-1".into(),
                kind: StreamFailureKind::Gone,
                message: "gone".into(),
            },
            AppEvent::SearchHits {
                search_id: "search-1".into(),
                context: "prod".into(),
                replace: false,
                hits: vec![],
            },
            AppEvent::SearchStatus {
                search_id: "search-1".into(),
                context: "prod".into(),
                status: crate::search::SearchContextStatus::Done,
                reason: None,
                message: None,
                matched: 0,
                truncated: false,
                searched: Vec::new(),
                unreadable: Vec::new(),
                loading: Vec::new(),
            },
            AppEvent::TerminalOutput {
                session_id: "term-1".into(),
                data: "$ ".into(),
            },
            AppEvent::TerminalClosed {
                session_id: "term-1".into(),
                status: Some("exit 0".into()),
            },
            AppEvent::PortForwardStatus {
                id: "pf-1".into(),
                pod: "api-0".into(),
                namespace: "shop".into(),
                local_port: 8080,
                remote_port: 80,
                status: "connected".into(),
                note: None,
                attempt: Some(1),
            },
            AppEvent::AuthUrlRequested {
                context: "infra-eu1".into(),
                url: "https://example".into(),
                flow: "exec".into(),
                session_id: Some("auth-1".into()),
                redirect_uri: None,
            },
            AppEvent::AuthFlowCompleted {
                session_id: "auth-1".into(),
                context: "infra-eu1".into(),
                success: true,
                why: None,
            },
            AppEvent::AuthFlowCancelled {
                session_id: "auth-1".into(),
                context: "infra-eu1".into(),
                why: Some(AuthOutcome::TimedOut),
            },
            AppEvent::CredentialsRenewed {
                context: "infra-eu1".into(),
            },
            AppEvent::AuthTerminalSessionCreated {
                auth_session_id: "auth-1".into(),
                terminal_session_id: "term-1".into(),
                context: "infra-eu1".into(),
                command: "kubectl oidc-login".into(),
            },
            AppEvent::DrainProgress {
                drain_id: "drain-1".into(),
                node: "server-0".into(),
                attempt: 1,
                report: report(),
            },
            AppEvent::DrainFinished {
                drain_id: "drain-1".into(),
                node: "server-0".into(),
                outcome: crate::drain::DrainOutcome::Drained,
                report: report(),
                message: None,
            },
            AppEvent::FilesBatch {
                stream_id: "files-1".into(),
                entries: vec![],
            },
            AppEvent::FilesDone {
                stream_id: "files-1".into(),
                with: Some(crate::files::ListedWith::GnuFind),
                entries: 3,
                partial: false,
                unreadable: 0,
                elapsed_ms: 12,
            },
            AppEvent::FilesFailed {
                stream_id: "files-1".into(),
                reason: crate::files::ListingFailure::NoTools,
                message: "no ls".into(),
                exit_code: Some(127),
                stderr: String::new(),
                tried: vec!["ls".into()],
            },
            AppEvent::PodRowsBatch {
                stream_id: "pods-1".into(),
                rows: vec![],
            },
            AppEvent::PodRowsDone {
                stream_id: "pods-1".into(),
                rows: 0,
                complete: true,
                elapsed_ms: 1,
                unread: Vec::new(),
            },
            AppEvent::PodRowsFailed {
                stream_id: "pods-1".into(),
                message: "refused".into(),
            },
            AppEvent::EventBridgeLagged { missed: 12 },
            AppEvent::OverviewChanged {
                context: "k3d-rubick".into(),
                namespaces: vec!["shop".into()],
                cluster: false,
            },
            AppEvent::AuditChanged {
                context: "k3d-rubick".into(),
                revision: 7,
            },
            AppEvent::TerminalSessions { sessions: vec![] },
            AppEvent::LogRead {
                stream_id: "log-1".into(),
                lines: 2,
            },
            AppEvent::TopologyBatch {
                stream_id: "map-1".into(),
                pieces: vec![],
            },
            AppEvent::TopologyReady {
                stream_id: "map-1".into(),
            },
            AppEvent::TopologyEnded {
                stream_id: "map-1".into(),
                end: crate::resources::topology::TopologyEnd::Closed,
            },
            AppEvent::HubbleFlows {
                stream_id: "hubble-1".into(),
                pairs: vec![],
                gone: vec![],
                relay: None,
                lost: 0,
                untracked: 0,
                waiting: 0,
                unreached: vec![],
            },
            AppEvent::HubbleFlowsEnded {
                stream_id: "hubble-1".into(),
                end: crate::integrations::hubble::LiveEnd::NotEnabled,
            },
            AppEvent::TimelineChanged {
                context: "kind-rubick".into(),
                rows: true,
                spans: false,
            },
            AppEvent::KubeconfigChanged {
                changed: vec!["kind-rubick".into()],
                revision: 1,
            },
            AppEvent::ClusterReplaced {
                context: "kind-rubick".into(),
                session_id: "old-session".into(),
            },
        ]
    }

    fn sample_index(event: &AppEvent) -> usize {
        match event {
            AppEvent::LogBatch { .. } => 0,
            AppEvent::ResourceWatchEvent { .. } => 1,
            AppEvent::StreamFailed { .. } => 2,
            AppEvent::SearchHits { .. } => 3,
            AppEvent::SearchStatus { .. } => 4,
            AppEvent::TerminalOutput { .. } => 5,
            AppEvent::TerminalClosed { .. } => 6,
            AppEvent::PortForwardStatus { .. } => 7,
            AppEvent::AuthUrlRequested { .. } => 8,
            AppEvent::AuthFlowCompleted { .. } => 9,
            AppEvent::AuthFlowCancelled { .. } => 10,
            AppEvent::CredentialsRenewed { .. } => 11,
            AppEvent::AuthTerminalSessionCreated { .. } => 12,
            AppEvent::DrainProgress { .. } => 13,
            AppEvent::DrainFinished { .. } => 14,
            AppEvent::FilesBatch { .. } => 15,
            AppEvent::FilesDone { .. } => 16,
            AppEvent::FilesFailed { .. } => 17,
            AppEvent::PodRowsBatch { .. } => 18,
            AppEvent::PodRowsDone { .. } => 19,
            AppEvent::PodRowsFailed { .. } => 20,
            AppEvent::EventBridgeLagged { .. } => 21,
            AppEvent::TerminalSessions { .. } => 22,
            AppEvent::OverviewChanged { .. } => 23,
            AppEvent::LogRead { .. } => 24,
            AppEvent::AuditChanged { .. } => 25,
            AppEvent::TopologyBatch { .. } => 26,
            AppEvent::TopologyReady { .. } => 27,
            AppEvent::TopologyEnded { .. } => 28,
            AppEvent::HubbleFlows { .. } => 29,
            AppEvent::HubbleFlowsEnded { .. } => 30,
            AppEvent::TimelineChanged { .. } => 31,
            AppEvent::KubeconfigChanged { .. } => 32,
            AppEvent::ClusterReplaced { .. } => 33,
        }
    }

    /// Without it a variant added later is serialised by nothing here.
    #[test]
    fn every_variant_has_a_sample() {
        let mut seen: Vec<usize> = every_variant().iter().map(sample_index).collect();
        seen.sort_unstable();
        assert_eq!(seen, (0..=33).collect::<Vec<_>>());
    }

    /// Every `AppEvent` payload must be a flat object — no `type`
    /// wrapper key, no `data` nesting. The frontend hooks read fields
    /// like `event.payload.context` directly; the `#[serde(tag, content)]`
    /// representation sits one level deeper and silently breaks every
    /// consumer — an `AuthTerminalSessionCreated` nested that way opens
    /// the modal with empty context/command and a `terminalSessionId:
    /// undefined` that disconnects the inner terminal.
    #[test]
    fn payload_is_flat_object_for_every_variant() {
        for event in every_variant() {
            let payload = event.payload();
            let obj = payload
                .as_object()
                .unwrap_or_else(|| panic!("{} payload was not a JSON object", event.channel()));
            // `data` is a real field of `terminal-output`; a wrapped payload
            // would also lose `channel` from the top level, checked below.
            assert!(
                !obj.contains_key("type"),
                "{} payload looks tagged-enum-wrapped, but the frontend reads fields at top level",
                event.channel()
            );
            assert_eq!(
                obj.get("channel").and_then(|c| c.as_str()),
                Some(event.channel()),
                "the tag the TypeScript union narrows on is the channel it arrives on"
            );
        }
    }

    /// Every field the frontend's `<AuthTerminal>` modal consumes must
    /// be present at the top level of the payload; one missing opens
    /// the modal blank.
    #[test]
    fn auth_terminal_session_created_payload_is_flat_with_modal_fields() {
        let event = AppEvent::AuthTerminalSessionCreated {
            auth_session_id: "auth-1".into(),
            terminal_session_id: "term-1".into(),
            context: "infra-eu1".into(),
            command: "kubectl oidc-login get-token".into(),
        };
        let payload = event.payload();

        assert_eq!(
            payload.get("auth_session_id").and_then(|v| v.as_str()),
            Some("auth-1"),
        );
        assert_eq!(
            payload.get("terminal_session_id").and_then(|v| v.as_str()),
            Some("term-1"),
        );
        assert_eq!(
            payload.get("context").and_then(|v| v.as_str()),
            Some("infra-eu1"),
        );
        assert_eq!(
            payload.get("command").and_then(|v| v.as_str()),
            Some("kubectl oidc-login get-token"),
        );
    }

    #[test]
    fn channel_names_are_kebab_case() {
        // Tauri convention. Frontend listens on these strings.
        let cases = [
            (
                AppEvent::AuthTerminalSessionCreated {
                    auth_session_id: String::new(),
                    terminal_session_id: String::new(),
                    context: String::new(),
                    command: String::new(),
                },
                "auth-terminal-session-created",
            ),
            (
                AppEvent::AuthUrlRequested {
                    context: String::new(),
                    url: String::new(),
                    flow: String::new(),
                    session_id: None,
                    redirect_uri: None,
                },
                "auth-url-requested",
            ),
            (
                AppEvent::StreamFailed {
                    stream_id: String::new(),
                    kind: StreamFailureKind::Broken,
                    message: String::new(),
                },
                "stream-failed",
            ),
        ];

        for (event, expected) in cases {
            assert_eq!(event.channel(), expected);
        }
    }

    /// The frontend reads `changes` as a list and switches on each
    /// `op` as a bare lowercase string. A batch arriving as anything
    /// but an array — or an op serialized as `Synced` — means every
    /// consumer silently applies nothing.
    #[test]
    fn resource_watch_payload_carries_an_ordered_list_of_ops() {
        let payload = AppEvent::ResourceWatchEvent {
            stream_id: "rw-1".into(),
            changes: vec![
                WatchChange {
                    op: WatchOp::Restarted,
                    resource: None,
                },
                WatchChange {
                    op: WatchOp::Applied,
                    resource: Some(
                        serde_json::value::to_raw_value(&serde_json::json!({ "name": "api-0" }))
                            .unwrap(),
                    ),
                },
                WatchChange {
                    op: WatchOp::Synced,
                    resource: None,
                },
            ],
            error: None,
        }
        .payload();

        let changes = payload
            .get("changes")
            .and_then(|c| c.as_array())
            .expect("changes must be a JSON array");
        let ops: Vec<_> = changes
            .iter()
            .map(|c| c.get("op").and_then(|o| o.as_str()).unwrap())
            .collect();
        assert_eq!(ops, vec!["restarted", "applied", "synced"]);
        assert_eq!(
            changes[1].get("resource").and_then(|r| r.get("name")),
            Some(&serde_json::json!("api-0")),
        );
    }

    /// The frontend switches on `kind` as a bare lowercase string
    /// (`"gone"` / `"broken"`); serde's default would emit `"Gone"` and
    /// every comparison would silently fall through to the retry path.
    #[test]
    fn stream_failed_payload_carries_id_kind_and_message() {
        let payload = AppEvent::StreamFailed {
            stream_id: "log-7".into(),
            kind: StreamFailureKind::Gone,
            message: "default/api-0 stopped streaming".into(),
        }
        .payload();

        assert_eq!(
            payload.get("stream_id").and_then(|v| v.as_str()),
            Some("log-7")
        );
        assert_eq!(payload.get("kind").and_then(|v| v.as_str()), Some("gone"));
        assert_eq!(
            payload.get("message").and_then(|v| v.as_str()),
            Some("default/api-0 stopped streaming"),
        );

        let broken = AppEvent::StreamFailed {
            stream_id: "term-7".into(),
            kind: StreamFailureKind::Broken,
            message: "upgrade rejected".into(),
        }
        .payload();
        assert_eq!(broken.get("kind").and_then(|v| v.as_str()), Some("broken"));
    }

    /// A cluster that failed and a cluster that matched nothing both
    /// end a search with zero hits. The payload has to keep them
    /// apart, or the palette repeats the "No output yet" lie one more
    /// time — this time for a whole cluster.
    #[test]
    fn search_status_payload_separates_a_failure_from_an_empty_result() {
        use crate::search::{SearchContextStatus, SearchFailureKind, SearchedKind, UnreadKind};

        let empty = AppEvent::SearchStatus {
            search_id: "s-1".into(),
            context: "dev".into(),
            status: SearchContextStatus::Done,
            reason: None,
            message: None,
            matched: 0,
            truncated: false,
            searched: Vec::new(),
            unreadable: Vec::new(),
            loading: Vec::new(),
        }
        .payload();
        assert_eq!(empty.get("status").and_then(|v| v.as_str()), Some("done"));
        assert!(empty.get("reason").is_some_and(serde_json::Value::is_null));

        let failed = AppEvent::SearchStatus {
            search_id: "s-1".into(),
            context: "prod".into(),
            status: SearchContextStatus::Failed,
            reason: Some(SearchFailureKind::Unreachable),
            message: Some("connection refused".into()),
            matched: 0,
            truncated: false,
            searched: Vec::new(),
            unreadable: Vec::new(),
            loading: Vec::new(),
        }
        .payload();
        assert_eq!(
            failed.get("status").and_then(|v| v.as_str()),
            Some("failed")
        );
        assert_eq!(
            failed.get("reason").and_then(|v| v.as_str()),
            Some("unreachable"),
            "the frontend switches on kebab-case reasons"
        );
        assert_eq!(
            failed.get("message").and_then(|v| v.as_str()),
            Some("connection refused"),
        );

        let skipped = AppEvent::SearchStatus {
            search_id: "s-1".into(),
            context: "stage".into(),
            status: SearchContextStatus::Skipped,
            reason: Some(SearchFailureKind::NotConnected),
            message: Some("not connected".into()),
            matched: 0,
            truncated: false,
            searched: Vec::new(),
            unreadable: Vec::new(),
            loading: Vec::new(),
        }
        .payload();
        assert_eq!(
            skipped.get("reason").and_then(|v| v.as_str()),
            Some("not-connected"),
        );

        let partial = AppEvent::SearchStatus {
            search_id: "s-1".into(),
            context: "dev".into(),
            status: SearchContextStatus::Done,
            reason: None,
            message: None,
            matched: 2,
            truncated: false,
            searched: vec![SearchedKind {
                kind: "Pod".into(),
                group: String::new(),
                plural: "pods".into(),
            }],
            unreadable: vec![UnreadKind {
                kind: "Service".into(),
                group: String::new(),
                plural: "services".into(),
                reason: SearchFailureKind::Forbidden,
                message: "services is forbidden".into(),
                namespaces: vec!["shop".into()],
            }],
            loading: Vec::new(),
        }
        .payload();
        assert_eq!(
            partial.get("unreadable"),
            Some(&serde_json::json!([{
                "kind": "Service",
                "group": "",
                "plural": "services",
                "reason": "forbidden",
                "message": "services is forbidden",
                "namespaces": ["shop"],
            }])),
            "each unread kind travels as data with its own reason, not inside a sentence"
        );
        assert_eq!(
            partial.get("searched"),
            Some(&serde_json::json!([{ "kind": "Pod", "group": "", "plural": "pods" }])),
        );
    }

    #[test]
    fn classify_separates_a_missing_resource_from_a_broken_connection() {
        use crate::error::Error;

        assert_eq!(
            StreamFailureKind::classify(&Error::NotFound {
                kind: "Pod".into(),
                name: "api-0".into(),
                namespace: "default".into(),
            }),
            StreamFailureKind::Gone,
        );
        assert_eq!(
            StreamFailureKind::classify(&Error::LogStream(
                "Failed to start log stream: ApiError: pods \"api-0\" not found: NotFound".into()
            )),
            StreamFailureKind::Gone,
        );
        // The k3d reproduction: exec answers the upgrade with a 500.
        // Nothing about that says the pod is gone.
        assert_eq!(
            StreamFailureKind::classify(&Error::Terminal(
                "Failed to exec: failed to upgrade to a WebSocket connection: 500".into()
            )),
            StreamFailureKind::Broken,
        );
    }

    /// A refused exec was offered Reconnect under "No shell on", a could-not-look
    /// drawn as no. Fails if a 403 is classified as a broken connection.
    #[test]
    fn classify_tells_a_refusal_apart_from_a_broken_connection() {
        use crate::error::Error;

        let refused = Error::PermissionDenied(
            "Failed to exec: failed to upgrade to a WebSocket connection: \
             failed to switch protocol: 403 Forbidden"
                .into(),
        );
        assert_eq!(
            StreamFailureKind::classify(&refused),
            StreamFailureKind::Refused
        );
        assert_eq!(
            readable_cause(&refused),
            "failed to upgrade to a WebSocket connection: failed to switch protocol: 403 Forbidden"
        );
    }

    /// A container that has never restarted has no previous run, and
    /// the apiserver says so in a sentence ending "not found". Read by
    /// the generic rule that would be `Gone` — the pod announced as
    /// deleted while it sits in the list, running.
    #[test]
    fn classify_separates_a_missing_previous_run_from_a_missing_pod() {
        use crate::error::Error;

        // Verbatim from k3d, `kubectl logs init-demo -c wait-for-db --previous`.
        let apiserver = "Failed to start log stream: ApiError: previous terminated \
                         container \"wait-for-db\" in pod \"init-demo\" not found: BadRequest";
        assert_eq!(
            StreamFailureKind::classify(&Error::LogStream(apiserver.into())),
            StreamFailureKind::NoPreviousRun,
        );
        assert_eq!(
            StreamFailureKind::classify(&Error::NoPreviousRun {
                container: "wait-for-db".into()
            }),
            StreamFailureKind::NoPreviousRun,
        );
        // And the real disappearance still reads as one.
        assert_eq!(
            StreamFailureKind::classify(&Error::LogStream(
                "Failed to start log stream: ApiError: pods \"init-demo\" not found: NotFound"
                    .into()
            )),
            StreamFailureKind::Gone,
        );
    }

    /// The frontend switches on the bare string. `lowercase` would have
    /// emitted `nopreviousrun`.
    #[test]
    fn stream_failure_kinds_serialize_kebab_case() {
        let kinds = [
            (StreamFailureKind::Gone, "gone"),
            (StreamFailureKind::Broken, "broken"),
            (StreamFailureKind::NoPreviousRun, "no-previous-run"),
            (StreamFailureKind::LogNotKept, "log-not-kept"),
        ];
        for (kind, expected) in kinds {
            assert_eq!(serde_json::to_value(kind).unwrap(), expected);
        }
    }

    #[test]
    fn readable_cause_strips_stacked_wrapper_prefixes() {
        use crate::error::Error;

        assert_eq!(
            readable_cause(&Error::Terminal(
                "Failed to exec: failed to upgrade to a WebSocket connection: 500".into()
            )),
            "failed to upgrade to a WebSocket connection: 500",
        );
        assert_eq!(
            readable_cause(&Error::LogStream(
                "Failed to start log stream: connection refused".into()
            )),
            "connection refused",
        );
        // Nothing to peel: the text survives intact.
        assert_eq!(
            readable_cause(&Error::Connection("kube-apiserver unreachable".into())),
            "kube-apiserver unreachable",
        );
    }
}

#[cfg(test)]
mod runtime_dropped_log_tests {
    use super::*;

    /// Recorded from a v1.36 node whose containerd had already collected the
    /// previous container. The apiserver answered 200 with `text/plain` and
    /// this as the whole body, so nothing but the words tells it from output.
    const SAID: &str = "unable to retrieve container logs for containerd://3bb6fd00e2a155012f125f8daba848e7614637b61bbbcd51720e2baa5cbeff8a";

    #[test]
    fn a_refusal_the_kubelet_returned_with_a_200_is_not_a_log_line() {
        assert!(is_runtime_dropped_log(SAID));
        assert!(is_runtime_dropped_log(&format!("{SAID}\n")));
        assert_eq!(
            StreamFailureKind::classify(&crate::error::Error::LogNotKept {
                container: "migrate".to_string(),
                said: SAID.to_string(),
            }),
            StreamFailureKind::LogNotKept
        );
    }

    /// The sentence is only the kubelet's when it is the whole body. A
    /// program that prints it among its own lines still has its logs, and
    /// hiding them behind a refusal would be the same lie pointed the other
    /// way.
    #[test]
    fn a_container_that_prints_the_sentence_itself_keeps_its_logs() {
        assert!(!is_runtime_dropped_log(&format!("starting\n{SAID}\ndone")));
        // The case the whole-body clause exists for: an entrypoint wrapper
        // that echoes a captured error as its first line, and keeps going.
        assert!(!is_runtime_dropped_log(&format!(
            "{SAID}\nrows copied: 412"
        )));
        assert!(!is_runtime_dropped_log("applying 015_backfill.sql"));
        assert!(!is_runtime_dropped_log(""));
    }

    /// Some versions answer the log request with a 400 carrying the same
    /// sentence. By the time it reaches `classify` it is wrapped in the
    /// apiserver's words and this app's own, so the whole-body rule cannot
    /// see it — and it fell through to `Broken`, with a reconnect that
    /// reaches the same node and fails the same way for ever.
    #[test]
    fn the_same_refusal_inside_an_error_is_not_a_broken_connection() {
        let wrapped = crate::error::Error::LogStream(format!(
            "Failed to start log stream: ApiError: BadRequest: {SAID}"
        ));
        assert!(mentions_dropped_log(&wrapped.to_string()));
        assert_eq!(
            StreamFailureKind::classify(&wrapped),
            StreamFailureKind::LogNotKept
        );
    }

    /// The neighbouring case, which the apiserver phrases completely
    /// differently: a 400 with a `Status` object. Reading one as the other
    /// turns "the run never happened" into "the node lost it", and the two
    /// send a reader to different places.
    #[test]
    fn a_run_that_never_happened_is_still_its_own_answer() {
        assert!(!is_runtime_dropped_log(
            "previous terminated container \"seed\" in pod \"init-demo\" not found"
        ));
        assert!(is_missing_previous_run(
            "previous terminated container \"seed\" in pod \"init-demo\" not found"
        ));
    }
}
