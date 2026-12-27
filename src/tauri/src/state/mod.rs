//! Application state management.
//!
//! Holds active connections, cached data, and the event broadcast
//! channel.
//!
//! - `events`:   `AppEvent` enum + `LogLineEvent` + `WatchOp`
//! - `sessions`: Session / `PortForwardSession` / `AuthSessionControl`
//!   bookkeeping types
//! - `streams`:  the table, gate and cancel every frontend stream shares

mod events;
pub mod parts;
pub mod perf;
mod sessions;
pub mod streams;

pub use events::{
    is_missing_previous_run, is_runtime_dropped_log, readable_cause, AppEvent, AuthOutcome,
    LogLineEvent, RawJson, StreamFailureKind, WatchChange, WatchOp,
};
pub use sessions::{AuthSessionControl, PortForwardSession, Session};

use crate::client::K8sClientManager;
use crate::config::AppConfig;
use crate::error::{AuthError, Error, Result};
use crate::terminal::TerminalManager;
use dashmap::DashMap;
use parking_lot::RwLock;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use tokio::sync::broadcast;
use uuid::Uuid;

/// The cluster a command began on: its name, its client and its discovery,
/// read together and once. A command that waits and then asks again goes
/// through this: the window's cluster is another one after a tab change, and
/// a second read of it sends the rest of the command there.
pub struct Here<'a> {
    pub context: String,
    pub client: Arc<kube::Client>,
    state: &'a AppState,
}

impl Here<'_> {
    pub(crate) fn observe_cluster(&self, uid: &str) -> Result<()> {
        let _lifecycle = self.state.cluster_lifecycle.lock();
        self.state.observe_cluster(&self.context, &self.client, uid)
    }

    pub(crate) fn check_client(&self) -> Result<()> {
        if self.state.still_holds(&self.context, &self.client) {
            Ok(())
        } else {
            Err(crate::error::Error::NotConnected(self.context.clone()))
        }
    }

    pub(crate) fn hold_client(&self) -> Result<parking_lot::MutexGuard<'_, ()>> {
        let lifecycle = self.state.cluster_lifecycle.lock();
        self.check_client()?;
        Ok(lifecycle)
    }

    /// See [`AppState::served`].
    pub async fn served(
        &self,
        group: &str,
        plural: &str,
    ) -> Result<Option<crate::client::served::Served>> {
        self.state
            .client_manager
            .served()
            .resource(&self.context, &self.client, group, plural)
            .await
    }

    /// See [`AppState::served_kind`].
    pub async fn served_kind(
        &self,
        group: &str,
        plural: &str,
    ) -> Result<Option<crate::client::served::ServedKind>> {
        self.state
            .client_manager
            .served()
            .kind(&self.context, &self.client, group, plural)
            .await
    }

    /// See [`AppState::served_kinds`].
    pub async fn served_kinds(
        &self,
        group: &str,
    ) -> Result<Option<Vec<crate::client::served::ServedKind>>> {
        self.state
            .client_manager
            .served()
            .kinds(&self.context, &self.client, group)
            .await
    }

    /// See [`AppState::served_recommended`].
    pub async fn served_recommended(
        &self,
        group: &str,
    ) -> Result<
        Option<
            Vec<(
                kube::discovery::ApiResource,
                kube::discovery::ApiCapabilities,
            )>,
        >,
    > {
        self.state
            .client_manager
            .served()
            .recommended(&self.context, &self.client, group)
            .await
    }

    /// See [`AppState::served_answer`].
    pub fn served_answer<T>(&self, group: &str, answer: kube::Result<T>) -> kube::Result<T> {
        self.state
            .client_manager
            .served()
            .answered(&self.context, group, answer)
    }
}

/// Global application state
pub struct AppState {
    /// Application configuration
    pub config: Arc<RwLock<AppConfig>>,

    /// Kubernetes client manager
    pub client_manager: Arc<K8sClientManager>,

    /// Active sessions by context
    pub sessions: Arc<DashMap<String, Session>>,

    /// Current active context
    pub current_context: Arc<RwLock<Option<String>>>,

    /// Terminal session manager
    pub terminal_manager: Arc<TerminalManager>,

    /// Resource watch manager. Owns active `kube::runtime::watcher`
    /// streams keyed by stream id; the frontend subscribes per
    /// resource list and gets `resource-event` Tauri events instead
    /// of polling every 2 seconds.
    pub watch_manager: Arc<crate::watch::WatchManager>,

    /// Cross-cluster search manager. Owns the in-flight fan-out and
    /// its cancellation, the same way `watch_manager` owns watches.
    pub search_manager: Arc<crate::search::SearchManager>,

    /// Node drains in flight. Owns the retry loop and its cancellation,
    /// the same way `search_manager` owns a fan-out.
    pub drain_manager: Arc<crate::drain::DrainManager>,

    /// Neighbourhood snapshots shared by the calls that arrive together.
    pub neighbourhoods: crate::commands::connections::Snapshots,

    /// Credential renewals waiting on a deadline, one per connected context.
    pub renew_manager: Arc<crate::auth::renew::RenewManager>,

    /// Active port-forward sessions
    pub port_forward_sessions: Arc<DashMap<String, PortForwardSession>>,

    /// One cancel and one subscribe gate per live forward, held for the
    /// session's whole life: its connections are detached tasks and listen
    /// to the same cancel.
    pub port_forwards: streams::Streams,

    /// Log streams.
    pub log_streams: streams::Streams,

    /// Pod lists arriving in chunks.
    pub pod_row_streams: streams::Streams,

    /// Directory listings arriving in chunks.
    pub file_listings: streams::Streams,

    /// Event broadcaster
    pub event_tx: broadcast::Sender<AppEvent>,

    /// Active auth sessions
    pub auth_sessions: DashMap<String, AuthSessionControl>,

    /// Monotonic counter for connection attempts
    pub connect_generation: AtomicU64,

    /// Held while a context's session is made, brought back or torn down,
    /// so a release cannot tear down the context a focus has just made
    /// current, and a superseded connect cannot land after the newer one.
    pub cluster_lifecycle: Arc<parking_lot::Mutex<()>>,
    pub(crate) way_out: Arc<tokio::sync::OnceCell<()>>,

    /// Active debug operations (ephemeral container/debug pod creation)
    pub debug_operations: DashMap<String, crate::commands::debug::DebugOperation>,

    /// What went over the IPC bridge while Diagnostics recorded.
    pub perf: Arc<perf::PerfCounters>,
    pub replies: parts::Replies,

    /// The overview's inputs, watched rather than listed per round.
    pub overview_cache: Arc<crate::overview::OverviewCache>,
    /// Which contexts' metrics API was not installed or refused, and when.
    pub metrics_unserved: crate::metrics::Unserved,
    pub ownership: Arc<crate::ownership::OwnershipIndexes>,
    /// What this app saw happen on each cluster, and what it keeps of it.
    pub timeline: Arc<crate::timeline::Timelines>,
    /// One watch per cluster and kind, for every backend reader that follows one.
    pub feeds: Arc<crate::feeds::Feeds>,
    /// Audit's watches, held while the Audit page is on screen.
    pub audit: Arc<crate::audit::AuditIndexes>,
    /// Cluster maps being drawn.
    pub topology_streams: streams::Streams,
    /// Live flows from Hubble Relay, one stream per Traffic page.
    pub hubble_streams: streams::Streams,
}

impl AppState {
    /// Create a new application state
    pub fn new() -> Result<Self> {
        // Never `?` on config here: a broken file must not fail `setup` and
        // leave Tauri with no window. `load_or_recover` moves it aside instead.
        #[cfg(not(test))]
        let config = AppConfig::load_or_recover();
        // A unit test must never recover or change the reader's own file.
        #[cfg(test)]
        let config = AppConfig::default();
        let (event_tx, _) = broadcast::channel(1000);
        // A unit test's state keeps nothing in the reader's own folder.
        let timeline_root = if cfg!(test) {
            None
        } else {
            crate::timeline::Timelines::default_root()
        };
        let timeline = Arc::new(crate::timeline::Timelines::new(
            timeline_root,
            config.timeline.keep,
            event_tx.clone(),
        ));

        let client_manager = Arc::new(K8sClientManager::new());

        let drain_manager = Arc::new(crate::drain::DrainManager::new(event_tx.clone()));
        let renew_manager = Arc::new(crate::auth::renew::RenewManager::new());

        let overview_cache = Arc::new(crate::overview::OverviewCache::announcing(event_tx.clone()));
        let event_tx_audit = event_tx.clone();

        let ownership = Arc::new(crate::ownership::OwnershipIndexes::default());

        let search_manager = Arc::new(crate::search::SearchManager::new(
            event_tx.clone(),
            client_manager.clone(),
        ));

        Ok(Self {
            config: Arc::new(RwLock::new(config)),
            client_manager,
            search_manager,
            drain_manager,
            neighbourhoods: crate::commands::connections::Snapshots::default(),
            renew_manager,
            sessions: Arc::new(DashMap::new()),
            current_context: Arc::new(RwLock::new(None)),
            terminal_manager: Arc::new(TerminalManager::new(event_tx.clone())),
            watch_manager: Arc::new(crate::watch::WatchManager::new(event_tx.clone())),
            port_forward_sessions: Arc::new(DashMap::new()),
            port_forwards: streams::Streams::default(),
            log_streams: streams::Streams::default(),
            pod_row_streams: streams::Streams::default(),
            file_listings: streams::Streams::default(),
            event_tx,
            auth_sessions: DashMap::new(),
            connect_generation: AtomicU64::new(0),
            cluster_lifecycle: Arc::default(),
            way_out: Arc::default(),
            debug_operations: DashMap::new(),
            perf: Arc::new(perf::PerfCounters::default()),
            replies: parts::Replies::default(),
            overview_cache,
            metrics_unserved: crate::metrics::Unserved::default(),
            feeds: Arc::new(crate::feeds::Feeds::new(ownership.budget())),
            ownership,
            audit: Arc::new(crate::audit::AuditIndexes::new(event_tx_audit)),
            topology_streams: streams::Streams::default(),
            hubble_streams: streams::Streams::default(),
            timeline,
        })
    }

    /// Subscribe to application events
    pub fn subscribe(&self) -> broadcast::Receiver<AppEvent> {
        self.event_tx.subscribe()
    }

    /// Increment and return the current connection attempt generation
    pub fn next_connect_generation(&self) -> u64 {
        self.connect_generation.fetch_add(1, Ordering::SeqCst) + 1
    }

    /// Check if the generation is still the latest
    pub fn is_latest_connect_generation(&self, generation: u64) -> bool {
        self.connect_generation.load(Ordering::SeqCst) == generation
    }

    /// Emit an event to all subscribers
    pub fn emit(&self, event: AppEvent) {
        let _ = self.event_tx.send(event);
    }

    /// Keep the session live through the synchronous send, so cancellation is always last.
    pub(crate) fn announce_auth(&self, event: AppEvent) {
        let (AppEvent::AuthTerminalSessionCreated {
            auth_session_id: id,
            ..
        }
        | AppEvent::AuthUrlRequested {
            session_id: Some(id),
            ..
        }) = &event
        else {
            return self.emit(event);
        };
        if let Some(session) = self.auth_sessions.get(id) {
            if session.seen {
                self.emit(event);
            }
        }
    }

    /// Create a new auth session. `None` for a sign-in somebody would be
    /// shown when the window does not point at `context`: the connect it is
    /// for was let go of before it got this far, when there was no session
    /// yet to cancel, and its terminal or browser tab would open for nobody.
    pub fn create_auth_session(
        &self,
        context: &str,
        flow: &str,
        generation: Option<u64>,
    ) -> Option<(
        String,
        tokio::sync::oneshot::Receiver<crate::error::AuthError>,
    )> {
        let seen = generation.is_some();
        // With a disconnect, which cancels what is here and then moves the
        // window: one that began between the two would be missed by both.
        let _lifecycle = self.cluster_lifecycle.lock();
        if generation.is_some_and(|generation| {
            !self.is_latest_connect_generation(generation)
                || self.get_current_context().as_deref() != Some(context)
        }) {
            return None;
        }
        let session_id = Uuid::new_v4().to_string();
        let (cancel_tx, cancel_rx) = tokio::sync::oneshot::channel();
        let session = AuthSessionControl {
            context: context.to_string(),
            flow: flow.to_string(),
            seen,
            cancel_tx: Some(cancel_tx),
            cloud_wait: None,
        };
        self.auth_sessions.insert(session_id.clone(), session);
        Some((session_id, cancel_rx))
    }

    /// Remove an auth session
    pub fn remove_auth_session(&self, session_id: &str) -> Option<AuthSessionControl> {
        self.auth_sessions
            .remove(session_id)
            .map(|(_, session)| session)
    }

    // A racing completion must see the reason as soon as the session is gone.
    pub(crate) fn stop_auth_session(
        &self,
        id: &str,
        reason: AuthError,
    ) -> Option<AuthSessionControl> {
        self.auth_sessions
            .remove_if_mut(id, |_, session| {
                if let Some(tx) = session.cancel_tx.take() {
                    let _ = tx.send(reason);
                }
                true
            })
            .map(|(_, session)| session)
    }

    pub(crate) fn finish_auth_session(
        &self,
        id: &str,
        stop: &mut tokio::sync::oneshot::Receiver<AuthError>,
    ) -> Result<AuthSessionControl> {
        self.remove_auth_session(id)
            .ok_or_else(|| Error::Auth(stop.try_recv().unwrap_or(AuthError::Cancelled)))
    }

    /// Cancel every auth session for a context, and name the ones somebody
    /// was being shown. Only the seen ones come back: the caller's next move
    /// is to say a sign-in was cancelled, and a renewal is not one.
    pub fn cancel_auth_sessions_for_context(&self, context: &str) -> Vec<String> {
        let session_ids: Vec<String> = self
            .auth_sessions
            .iter()
            .filter_map(|entry| {
                if entry.value().context == context {
                    Some(entry.key().clone())
                } else {
                    None
                }
            })
            .collect();
        let mut seen = Vec::new();
        for session_id in &session_ids {
            if let Some(session) = self.stop_auth_session(session_id, AuthError::Cancelled) {
                if session.seen {
                    seen.push(session_id.clone());
                }
            }
        }
        seen
    }

    /// Get current context
    pub fn get_current_context(&self) -> Option<String> {
        self.current_context.read().clone()
    }

    /// The current context's client, or why there is none.
    pub fn current_client(&self) -> Result<Arc<kube::Client>> {
        Ok(self.here()?.client)
    }

    /// The client held for `context`, wherever the window is. What runs
    /// longer than one call asks by the name it was started on: the window's
    /// cluster is another one after a tab change.
    pub fn client_of(&self, context: &str) -> Result<Arc<kube::Client>> {
        self.client_manager
            .get_client(context)
            .ok_or_else(|| crate::error::Error::NotConnected(context.to_string()))
    }

    /// Whether `client` is still the one held for `context`: a reconnect, a
    /// renewal or another cluster put behind the name replaces it. What
    /// learned something through an older client must not write it down as
    /// the context's.
    #[must_use]
    pub fn still_holds(&self, context: &str, client: &Arc<kube::Client>) -> bool {
        self.client_manager.still_holds(context, client)
    }

    /// Where `plural` in `group` is served on the current cluster; `None`
    /// where it is not installed.
    ///
    /// # Errors
    ///
    /// No cluster, or discovery could not be read.
    pub async fn served(
        &self,
        group: &str,
        plural: &str,
    ) -> Result<Option<crate::client::served::Served>> {
        self.here()?.served(group, plural).await
    }

    /// `plural` in `group` on the current cluster, with every version that
    /// serves it; `None` where it is not installed.
    ///
    /// # Errors
    ///
    /// No cluster, or discovery could not be read.
    pub async fn served_kind(
        &self,
        group: &str,
        plural: &str,
    ) -> Result<Option<crate::client::served::ServedKind>> {
        self.here()?.served_kind(group, plural).await
    }

    /// Every kind `group` serves on the current cluster, with each version
    /// that serves it; `None` where the group is not served.
    ///
    /// # Errors
    ///
    /// No cluster, or discovery could not be read.
    pub async fn served_kinds(
        &self,
        group: &str,
    ) -> Result<Option<Vec<crate::client::served::ServedKind>>> {
        self.here()?.served_kinds(group).await
    }

    /// Every kind `group` serves on the current cluster, at the version
    /// kubectl would use; `None` where the group is not served.
    ///
    /// # Errors
    ///
    /// No cluster, or discovery could not be read.
    pub async fn served_recommended(
        &self,
        group: &str,
    ) -> Result<
        Option<
            Vec<(
                kube::discovery::ApiResource,
                kube::discovery::ApiCapabilities,
            )>,
        >,
    > {
        self.here()?.served_recommended(group).await
    }

    /// Discovery as read for `context`, for a reader that asks it of a
    /// client it already holds.
    #[must_use]
    pub fn discovery<'a>(
        &'a self,
        context: &'a str,
    ) -> crate::commands::other_policies::Discovery<'a> {
        crate::commands::other_policies::Discovery {
            served: self.client_manager.served(),
            context,
        }
    }

    /// A request's answer from where discovery put a kind of `group` on the
    /// current cluster, a 404 sending discovery back: see
    /// [`crate::client::served::ServedIndex::answered`].
    pub fn served_answer<T>(&self, group: &str, answer: kube::Result<T>) -> kube::Result<T> {
        match self.get_current_context() {
            Some(context) => self
                .client_manager
                .served()
                .answered(&context, group, answer),
            None => answer,
        }
    }

    /// The window's cluster as it is now, to go on asking after a wait.
    pub fn here(&self) -> Result<Here<'_>> {
        let context = self.get_current_context().ok_or_else(|| {
            crate::error::Error::Internal(crate::error::messages::NO_CLUSTER.to_string())
        })?;
        self.here_for(context)
    }

    pub(crate) fn here_for(&self, context: String) -> Result<Here<'_>> {
        Ok(Here {
            client: self.client_of(&context)?,
            context,
            state: self,
        })
    }

    /// Called under `cluster_lifecycle` as soon as either reader sees a UID.
    /// Discovery and account checks can still be waiting for their answers.
    pub(crate) fn observe_cluster(
        &self,
        context: &str,
        client: &Arc<kube::Client>,
        uid: &str,
    ) -> Result<()> {
        let window = self.sessions.contains_key(context);
        if !self
            .client_manager
            .observed_cluster(context, client, uid, window)?
        {
            return Ok(());
        }
        let previous = self.sessions.remove(context).map(|(_, session)| session);
        if let Some(session) = &previous {
            session.released.cancel();
        }
        self.renew_manager.forget(context);
        self.client_manager.set_credential_deadline(context, None);
        self.client_manager.served().forget(context);
        self.client_replaced(context);
        if let Some(session) = previous {
            self.emit(AppEvent::ClusterReplaced {
                context: context.to_owned(),
                session_id: session.id,
            });
        }
        Err(crate::error::Error::NotConnected(context.to_owned()))
    }

    /// A context's client was replaced or let go: a connect, a disconnect,
    /// a credential renewal. Everything in this process built on the old one
    /// lets go here, so a holder added later has one place to be named. The
    /// overview's watches and the ownership index hold the client itself; a
    /// metrics refusal was an answer to its credentials.
    pub fn client_replaced(&self, context: &str) {
        let connection = self.timeline.client_replaced(context);
        self.let_go_of_client(context, Some(connection));
        self.audit.forget(context);
    }

    /// A credential renewal: the same cluster under a new token. What was
    /// read of it and holds no client, the releases Audit decoded, is kept,
    /// or every renewal would fetch each release Secret again.
    pub fn client_renewed(&self, context: &str) {
        if let Some(session) = self.sessions.get(context) {
            self.client_manager
                .continue_session(context, session.cluster_uid.clone());
        }
        self.let_go_of_client(context, None);
        self.audit.renewed(context);
    }

    fn let_go_of_client(&self, context: &str, connection: Option<crate::feeds::Connection>) {
        self.replies.forget(context);
        self.overview_cache.forget(context);
        self.ownership.forget(context);
        self.search_manager.forget(context);
        let client = self.client_of(context).ok().map(|c| (*c).clone());
        if client.is_none() {
            self.timeline.disconnect(context);
        }
        self.feeds.replace(context, client, connection);
        self.metrics_unserved.forget_refusals(context);
    }

    /// Set current context
    pub fn set_current_context(&self, context: Option<String>) {
        *self.current_context.write() = context;
    }

    /// Create a new session
    pub fn create_session(&self, info: &crate::client::ClusterInfo) -> Session {
        let session = Session {
            id: Uuid::new_v4().to_string(),
            context: info.context.clone(),
            cluster_uid: self.client_manager.session_uid(&info.context),
            released: tokio_util::sync::CancellationToken::new(),
            connected_at: chrono::Utc::now(),
            info: info.clone(),
        };
        if let Some(previous) = self.sessions.insert(info.context.clone(), session.clone()) {
            previous.released.cancel();
        }
        session
    }

    /// Remove a session
    pub fn remove_session(&self, context: &str) {
        if let Some((_, session)) = self.sessions.remove(context) {
            session.released.cancel();
        }
    }
}

impl Default for AppState {
    fn default() -> Self {
        Self::new().expect("Failed to create default AppState")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A reconnect put another cluster behind the name, which may not read
    /// `kube-system`: the rows held went on reading as this cluster's, with
    /// no word. Fails if a replaced client leaves them checked.
    #[test]
    fn a_replaced_client_leaves_what_the_timeline_holds_to_be_checked_again() {
        use crate::timeline::{Cover, Identity, Show, Source, TimelineQuery};
        let state = AppState::new().unwrap();
        let context = "rubick-test-a-replaced-client";
        let cluster = state.timeline.cluster(context);
        cluster.seen_cluster("uid-a".into());
        cluster.spans(|spans, now| spans.begin(Source::Followed, now, Cover::default()));
        state.client_replaced(context);
        cluster.not_identified("namespaces is forbidden".into());
        let page = cluster.page(&TimelineQuery {
            context: context.into(),
            subject: None,
            scope: None,
            from: 0,
            show: Show::All,
            after: None,
            before: None,
        });
        assert!(
            matches!(page.identity, Identity::Unknown { .. }),
            "{:?}",
            page.identity
        );
    }

    #[test]
    fn test_session_management() {
        let state = AppState::new().unwrap();

        let session = state.create_session(&crate::client::ClusterInfo {
            context: "test-context".to_string(),
            session_id: None,
            server_version: "1.31".to_string(),
            platform: "linux/amd64".to_string(),
            git_version: "v1.31.0".to_string(),
            credentials_expire_at: None,
            connected_through: crate::client::ConnectionPath::Direct,
        });
        assert_eq!(session.context, "test-context");
        assert!(state.sessions.contains_key("test-context"));

        state.remove_session("test-context");
        assert!(!state.sessions.contains_key("test-context"));
    }

    #[test]
    fn test_event_subscription() {
        let state = AppState::new().unwrap();
        let mut rx = state.subscribe();

        state.emit(AppEvent::PodRowsFailed {
            stream_id: "rows-1".to_string(),
            message: "test".to_string(),
        });

        // Event should be received
        let event = rx.try_recv();
        assert!(event.is_ok());
    }
}
