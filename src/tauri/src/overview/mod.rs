//! The overview's inputs, held from watches instead of listed every round.
//!
//! Every ten seconds the window asked for the overview once per namespace in
//! scope and once more for the rail, and each answer was a full pod LIST,
//! with a cluster-wide one beside every namespaced one for the scheduler
//! view: four namespaces was five full lists a round on a cluster of ten
//! thousand pods. A watch per kind, kept in a store, answers the same
//! question from memory; a request only projects its namespaces out.
//!
//! The store serves only while every watch it holds is healthy. A refused or
//! broken watch is not stale data quietly served as fresh: the request falls
//! back to listing, exactly as before, and the cache is retried later.

use std::collections::BTreeSet;
use std::fmt::Debug;
use std::hash::Hash;
use std::sync::Arc;
use std::time::{Duration, Instant};

use dashmap::{DashMap, DashSet};
use futures::StreamExt;
use k8s_openapi::api::apps::v1::{DaemonSet, Deployment, StatefulSet};
use k8s_openapi::api::batch::v1::Job;
use k8s_openapi::api::core::v1::{Container, Event, Node, Pod};
use kube::runtime::reflector::{self, Store};
use kube::runtime::watcher::{self, Config as WatcherConfig};
use kube::runtime::WatchStreamExt;
use kube::{Api, Client, Resource};
use parking_lot::Mutex;
use serde::de::DeserializeOwned;
use tokio::sync::{broadcast, Notify};
use tokio_util::sync::CancellationToken;

use crate::commands::overview::{KeptSides, OverviewUnread};
use crate::state::AppEvent;

pub mod holders;
pub use holders::HolderMemo;

/// Errors in a row before a kind counts as broken and the cache stops serving.
const BROKEN_STREAK: u32 = 3;
/// Errors in a row before the whole cluster's watches are dropped.
const GIVE_UP_STREAK: u32 = 10;
/// How long a dropped cluster waits before a request may start it again.
const COOLDOWN: Duration = Duration::from_mins(5);
/// What is left of that wait once a whole listing has answered: the cluster
/// is back, and the Overview said "polling" for minutes after every fault.
const EASED: Duration = Duration::from_secs(30);
/// Watches nobody has asked for this long are stopped.
const IDLE_AFTER: Duration = Duration::from_mins(3);
const REAP_EVERY: Duration = Duration::from_secs(30);
/// How often the wait for readiness looks at whether a kind has given up.
const BROKEN_POLL: Duration = Duration::from_millis(250);
/// The first request waits this long for the stores to fill before listing.
const READY_TIMEOUT: Duration = Duration::from_mins(1);
/// Just under the five minutes kube used to enforce; see `watch::WATCH_TIMEOUT_SECS`.
const WATCH_TIMEOUT_SECS: u32 = 290;
const PAGE_SIZE: u32 = 500;
/// The scopes whose last whole read is kept at once: the window's and the
/// namespace picker's, with room for a switch between them.
const KEPT_SCOPES: usize = 8;

#[derive(Clone, Copy, PartialEq, Eq)]
enum RefusedRead {
    List,
    Watch,
}

/// Watches per connected cluster, started on the first overview request.
#[derive(Default)]
pub struct OverviewCache {
    clusters: Arc<DashMap<String, Arc<ClusterWatch>>>,
    cooldown: Arc<DashMap<String, Instant>>,
    /// Clusters that refused a watch: not started again until a reconnect.
    refused: Arc<DashMap<String, RefusedRead>>,
    /// Per cluster, the counts it refused: not asked again until a reconnect.
    refused_counts: DashMap<String, Arc<RefusedCounts>>,
    holders: DashMap<String, Arc<HolderMemo>>,
    /// What each cluster's last whole read of a scope found beside the stores.
    beside: DashMap<(String, Option<Vec<String>>), Arc<KeptSides>>,
    /// What the last probe of each scope's lists found, and when: a retry
    /// on a struggling API server asked five lists per namespace each time.
    probed: DashMap<ScopeKey, (Instant, Vec<OverviewUnread>)>,
    /// Where a change the stores took is announced, so a screen showing the
    /// overview reads it again then rather than a ten-second poll later.
    events: Option<broadcast::Sender<AppEvent>>,
}

/// A cluster's name and the namespaces a read reached, `None` for all of them.
type ScopeKey = (String, Option<Vec<String>>);

/// How long a probe of a scope's lists answers for it.
pub const PROBE_EVERY: Duration = Duration::from_secs(30);

/// The steady rate a cluster's changes are announced at under churn.
/// Changes past it are gathered into the next announcement, never dropped.
const ANNOUNCE_EVERY: Duration = Duration::from_secs(1);
/// Announcements a quiet cluster may spend back to back before the steady
/// rate holds. A drain is four or five changes inside a second: on a strict
/// one a second, the Deployment's status 30 ms behind its pod's delete waited
/// out the rest of the second, and Sam's Overview counted it Ready meanwhile.
const ANNOUNCE_BURST: f64 = 4.0;
/// How long a change waits for the rest of its burst: a delete, its
/// replacement and the controller's status land within this of each other.
const ANNOUNCE_GATHER: Duration = Duration::from_millis(50);

/// The announcements a cluster may still spend: refilled at the steady rate, up to a burst.
#[derive(Debug, Clone, Copy)]
struct Pace {
    left: f64,
    at: tokio::time::Instant,
}

impl Pace {
    fn full(now: tokio::time::Instant) -> Self {
        Self {
            left: ANNOUNCE_BURST,
            at: now,
        }
    }

    fn left(&self, now: tokio::time::Instant) -> f64 {
        let refilled =
            now.saturating_duration_since(self.at).as_secs_f64() / ANNOUNCE_EVERY.as_secs_f64();
        (self.left + refilled).min(ANNOUNCE_BURST)
    }

    /// When a change first noted at `noted` may be announced.
    fn due(&self, noted: tokio::time::Instant) -> tokio::time::Instant {
        let gathered = noted + ANNOUNCE_GATHER;
        let short = 1.0 - self.left(gathered);
        if short <= 0.0 {
            gathered
        } else {
            gathered + ANNOUNCE_EVERY.mul_f64(short)
        }
    }

    fn spend(&mut self, now: tokio::time::Instant) {
        self.left = self.left(now) - 1.0;
        self.at = now;
    }
}

/// What changed in a cluster's stores since it was last announced.
#[derive(Default)]
struct Changes {
    touched: Mutex<Touched>,
    pending: Notify,
}

#[derive(Default, Debug, PartialEq, Eq)]
struct Touched {
    namespaces: BTreeSet<String>,
    cluster: bool,
}

impl Changes {
    /// An object added, changed or removed; a list a watch resyncs from is
    /// not news about any of them.
    fn note<K: Resource>(&self, event: &watcher::Event<K>) {
        let (watcher::Event::Apply(object) | watcher::Event::Delete(object)) = event else {
            return;
        };
        {
            let mut touched = self.touched.lock();
            match &object.meta().namespace {
                Some(namespace) => {
                    touched.namespaces.insert(namespace.clone());
                }
                None => touched.cluster = true,
            }
        }
        self.pending.notify_one();
    }

    fn take(&self) -> Touched {
        std::mem::take(&mut *self.touched.lock())
    }
}

/// The kinds, by reach and plural, a cluster refused to count.
pub type RefusedCounts = DashSet<String>;

/// What the stores held at one moment. Arcs, not clones: ten thousand pods
/// are looked at, not copied, on every request.
pub struct Snapshot {
    pub pods: Vec<Arc<Pod>>,
    /// The claims each of `pods` mounts, by uid.
    pub claims: Arc<KeptClaims>,
    pub nodes: Vec<Arc<Node>>,
    pub deployments: Vec<Arc<Deployment>>,
    pub stateful_sets: Vec<Arc<StatefulSet>>,
    pub daemon_sets: Vec<Arc<DaemonSet>>,
    pub jobs: Vec<Arc<Job>>,
    /// Warning events only; the watch is field-selected to them.
    pub events: Vec<Arc<Event>>,
}

struct ClusterWatch {
    pods: Store<Pod>,
    claims: Arc<KeptClaims>,
    nodes: Store<Node>,
    deployments: Store<Deployment>,
    stateful_sets: Store<StatefulSet>,
    daemon_sets: Store<DaemonSet>,
    jobs: Store<Job>,
    events: Store<Event>,
    health: Arc<Mutex<Health>>,
    stop: CancellationToken,
}

/// Which watches are failing, and when the cache was last asked.
#[derive(Debug)]
pub struct Health {
    streaks: [(&'static str, u32); KINDS.len()],
    last_used: Instant,
}

const KINDS: [&str; 7] = [
    "Pod",
    "Node",
    "Deployment",
    "StatefulSet",
    "DaemonSet",
    "Job",
    "Event",
];

impl Health {
    fn new(kinds: [&'static str; KINDS.len()]) -> Self {
        Self {
            streaks: kinds.map(|kind| (kind, 0)),
            last_used: Instant::now(),
        }
    }

    /// One more error for `kind`; the streak it is now on.
    fn failed(&mut self, kind: &str) -> u32 {
        let slot = self.slot(kind);
        slot.1 += 1;
        slot.1
    }

    /// One watcher item for `kind`.
    ///
    /// The rule is here rather than at the call site so the loop cannot
    /// forget it: `Event::Init` is the marker kube sends before every list
    /// attempt, so a refused stream alternates marker and error for ever.
    /// Counting the marker kept this ladder on its first rung and neither
    /// `broken` nor `given up` was reachable under a 403.
    fn saw<K>(&mut self, kind: &str, event: &kube::runtime::watcher::Event<K>) {
        if crate::watch::complete(event) {
            self.recovered(kind);
        }
    }

    fn recovered(&mut self, kind: &str) {
        self.slot(kind).1 = 0;
    }

    fn slot(&mut self, kind: &str) -> &mut (&'static str, u32) {
        self.streaks
            .iter_mut()
            .find(|(name, _)| *name == kind)
            .expect("a kind this cache watches")
    }

    /// Every kind is either healthy or recovering; nothing is known broken.
    #[must_use]
    pub fn serves(&self) -> bool {
        self.broken().is_empty()
    }

    fn broken(&self) -> BTreeSet<&'static str> {
        self.streaks
            .iter()
            .filter(|(_, streak)| *streak >= BROKEN_STREAK)
            .map(|(kind, _)| *kind)
            .collect()
    }
}

fn namespace_and_name<K: kube::Resource>(object: &K) -> (&str, &str) {
    let meta = object.meta();
    (
        meta.namespace.as_deref().unwrap_or_default(),
        meta.name.as_deref().unwrap_or_default(),
    )
}

/// The apiserver's own order, which is by namespace then name.
fn by_name<K: kube::Resource>(mut items: Vec<Arc<K>>) -> Vec<Arc<K>> {
    // Borrowed keys: cloning both strings on every comparison was four
    // allocations per compare across every pod in the cluster.
    items.sort_by(|a, b| namespace_and_name(a.as_ref()).cmp(&namespace_and_name(b.as_ref())));
    items
}

impl OverviewCache {
    /// A cache that announces the changes its stores take on `events`.
    #[must_use]
    pub fn announcing(events: broadcast::Sender<AppEvent>) -> Self {
        Self {
            events: Some(events),
            ..Self::default()
        }
    }

    /// The stores' contents for `context`, or `None` when they cannot be
    /// trusted: not started and in cooldown, still filling past the wait,
    /// or a watch is broken. `None` means "list instead".
    pub async fn snapshot(
        &self,
        context: &str,
        client: impl FnOnce() -> Client,
    ) -> Option<Snapshot> {
        if self.cooling_down(context) {
            return None;
        }
        let watch = self
            .clusters
            .entry(context.to_string())
            .or_insert_with(|| Arc::new(self.start(context, client())))
            .clone();
        // Health is consulted *while* waiting, not after it. A watch the
        // cluster refuses never becomes ready, so waiting the whole minute
        // first meant a refused kind cost every overview request a minute
        // before falling back to listing — and the requests come every ten
        // seconds. The cache knows it is broken within a couple of retries.
        let ready = tokio::time::timeout(READY_TIMEOUT, async {
            tokio::select! {
                ready = watch.wait_until_ready() => ready,
                () = watch.until_broken() => false,
            }
        })
        .await;
        match ready {
            Ok(true) => {}
            Ok(false) | Err(_) => return None,
        }
        let mut health = watch.health.lock();
        health.last_used = Instant::now();
        if !health.serves() {
            tracing::debug!(context, broken = ?health.broken(), "overview cache not serving");
            return None;
        }
        drop(health);
        // By name, because a reflector store hands its contents back in hash
        // order while the listing path gets the apiserver's own. Without
        // this the node rows and any problems that tie reshuffle between
        // polls — a list that changes under the reader while nothing in the
        // cluster did, and which differs from what listing shows.
        Some(Snapshot {
            pods: by_name(watch.pods.state()),
            claims: watch.claims.clone(),
            nodes: by_name(watch.nodes.state()),
            deployments: by_name(watch.deployments.state()),
            stateful_sets: by_name(watch.stateful_sets.state()),
            daemon_sets: by_name(watch.daemon_sets.state()),
            jobs: by_name(watch.jobs.state()),
            events: by_name(watch.events.state()),
        })
    }

    /// Stop and drop the watches of one cluster; the next request starts them again.
    ///
    /// The cooldown goes with them, or "starts them again" would be false:
    /// a cluster dropped after ten failures holds a five-minute pause, and
    /// a reader who reconnects — the one event that plausibly fixes what
    /// failed — would keep listing for the rest of it.
    pub fn forget(&self, context: &str) {
        if let Some((_, watch)) = self.clusters.remove(context) {
            watch.stop.cancel();
        }
        self.cooldown.remove(context);
        self.refused.remove(context);
        self.refused_counts.remove(context);
        self.holders.remove(context);
        self.beside.retain(|(of, _), _| of != context);
        self.probed.retain(|(of, _), _| of != context);
    }

    pub fn forget_all(&self) {
        for entry in self.clusters.iter() {
            entry.value().stop.cancel();
        }
        self.clusters.clear();
        self.cooldown.clear();
        self.refused.clear();
        self.refused_counts.clear();
        self.holders.clear();
        self.beside.clear();
        self.probed.clear();
    }

    /// The counts `context` refused on this connection.
    #[must_use]
    pub fn refused_counts(&self, context: &str) -> Arc<RefusedCounts> {
        self.refused_counts
            .entry(context.to_string())
            .or_default()
            .clone()
    }

    /// Who held the names `context`'s warnings gave, as last read.
    #[must_use]
    pub fn holders(&self, context: &str) -> Arc<HolderMemo> {
        self.holders.entry(context.to_string()).or_default().clone()
    }

    /// Keeps what a whole read of `scope` found beside the stores, and hands
    /// it back: the read builds its own answer from what is kept here.
    #[must_use]
    pub fn keep_sides(
        &self,
        context: &str,
        scope: &Option<Vec<String>>,
        beside: KeptSides,
    ) -> Arc<KeptSides> {
        let key = (context.to_string(), scope.clone());
        // A scope is whatever the reader picks; the ones left behind go.
        if self.beside.len() >= KEPT_SCOPES && !self.beside.contains_key(&key) {
            self.beside.clear();
        }
        let beside = Arc::new(beside);
        self.beside.insert(key, beside.clone());
        beside
    }

    /// What the last whole read of `scope` found beside the stores.
    #[must_use]
    pub fn kept_sides(&self, context: &str, scope: &Option<Vec<String>>) -> Option<Arc<KeptSides>> {
        self.beside
            .get(&(context.to_string(), scope.clone()))
            .map(|kept| kept.clone())
    }

    /// What the last probe of `scope`'s lists found, while it is younger than [`PROBE_EVERY`].
    #[must_use]
    pub fn probed(
        &self,
        context: &str,
        scope: &Option<Vec<String>>,
    ) -> Option<Vec<OverviewUnread>> {
        self.probed
            .get(&(context.to_string(), scope.clone()))
            .filter(|kept| kept.0.elapsed() < PROBE_EVERY)
            .map(|kept| kept.1.clone())
    }

    pub fn keep_probe(
        &self,
        context: &str,
        scope: &Option<Vec<String>>,
        lost: Vec<OverviewUnread>,
    ) {
        let key = (context.to_string(), scope.clone());
        if lost.is_empty() {
            self.probed.remove(&key);
            return;
        }
        if self.probed.len() >= KEPT_SCOPES && !self.probed.contains_key(&key) {
            self.probed.clear();
        }
        self.probed.insert(key, (Instant::now(), lost));
    }

    /// The watches this process holds, for diagnostics.
    #[must_use]
    pub fn watching(&self) -> Vec<String> {
        self.clusters.iter().map(|e| e.key().clone()).collect()
    }

    /// Listing every kind again proves list access, never the watch verb.
    pub fn listed_whole(&self, context: &str) {
        self.refused
            .remove_if(context, |_, read| *read == RefusedRead::List);
        self.ease_cooldown(context, Instant::now());
    }

    fn ease_cooldown(&self, context: &str, now: Instant) {
        if let Some(mut until) = self.cooldown.get_mut(context) {
            *until = (*until).min(now + EASED);
        }
    }

    fn cooling_down(&self, context: &str) -> bool {
        if self.refused.contains_key(context) {
            return true;
        }
        // The read guard is released before `remove` asks for the write
        // lock on the same shard; holding both is a deadlock, not a race.
        let until = self.cooldown.get(context).map(|until| *until);
        match until {
            Some(until) if Instant::now() < until => true,
            Some(_) => {
                self.cooldown.remove(context);
                false
            }
            None => false,
        }
    }

    fn start(&self, context: &str, client: Client) -> ClusterWatch {
        let health = Arc::new(Mutex::new(Health::new(KINDS)));
        let stop = CancellationToken::new();
        let cluster = WatchConfigs {
            context: context.to_string(),
            health: health.clone(),
            stop: stop.clone(),
            clusters: self.clusters.clone(),
            cooldown: self.cooldown.clone(),
            refused: self.refused.clone(),
            changes: Arc::new(Changes::default()),
        };
        let watcher_config = || {
            WatcherConfig::default()
                .timeout(WATCH_TIMEOUT_SECS)
                .page_size(PAGE_SIZE)
        };

        let claims: Arc<KeptClaims> = Arc::default();
        let kept = claims.clone();
        let pods = cluster.spawn(
            "Pod",
            Api::all(client.clone()),
            watcher_config(),
            move |pod: &mut Pod| {
                keep_claims(&kept, pod);
                strip_pod(pod);
            },
        );
        cluster.spawn_claims_pruner(pods.clone(), claims.clone());
        let nodes = cluster.spawn(
            "Node",
            Api::all(client.clone()),
            watcher_config(),
            strip_node,
        );
        let deployments = cluster.spawn(
            "Deployment",
            Api::all(client.clone()),
            watcher_config(),
            strip_deployment,
        );
        let stateful_sets = cluster.spawn(
            "StatefulSet",
            Api::all(client.clone()),
            watcher_config(),
            strip_stateful_set,
        );
        let daemon_sets = cluster.spawn(
            "DaemonSet",
            Api::all(client.clone()),
            watcher_config(),
            strip_daemon_set,
        );
        let jobs = cluster.spawn("Job", Api::all(client.clone()), watcher_config(), strip_job);
        let events = cluster.spawn(
            "Event",
            Api::all(client),
            watcher_config().fields("type=Warning"),
            strip_event,
        );

        cluster.spawn_reaper(IDLE_AFTER);
        if let Some(events) = &self.events {
            cluster.spawn_announcer(events.clone());
        }
        tracing::info!(context, "overview watches started");
        ClusterWatch {
            pods,
            claims,
            nodes,
            deployments,
            stateful_sets,
            daemon_sets,
            jobs,
            events,
            health,
            stop,
        }
    }
}

impl ClusterWatch {
    /// True once every store has its first list; false when a writer was
    /// dropped, which is the cluster being forgotten mid-wait.
    /// Resolves once any kind has failed often enough to stop serving.
    ///
    /// Polled rather than signalled: the streaks are behind a mutex the
    /// drivers already take on every error, and a watcher channel for a
    /// question asked once per request is more machinery than it saves.
    async fn until_broken(&self) {
        loop {
            if !self.health.lock().serves() {
                return;
            }
            tokio::time::sleep(BROKEN_POLL).await;
        }
    }

    async fn wait_until_ready(&self) -> bool {
        let all = tokio::join!(
            self.pods.wait_until_ready(),
            self.nodes.wait_until_ready(),
            self.deployments.wait_until_ready(),
            self.stateful_sets.wait_until_ready(),
            self.daemon_sets.wait_until_ready(),
            self.jobs.wait_until_ready(),
            self.events.wait_until_ready(),
        );
        all.0.is_ok()
            && all.1.is_ok()
            && all.2.is_ok()
            && all.3.is_ok()
            && all.4.is_ok()
            && all.5.is_ok()
            && all.6.is_ok()
    }
}

/// What every kind's driver shares.
#[derive(Clone)]
struct WatchConfigs {
    context: String,
    health: Arc<Mutex<Health>>,
    stop: CancellationToken,
    clusters: Arc<DashMap<String, Arc<ClusterWatch>>>,
    cooldown: Arc<DashMap<String, Instant>>,
    refused: Arc<DashMap<String, RefusedRead>>,
    changes: Arc<Changes>,
}

impl WatchConfigs {
    fn spawn<K>(
        &self,
        kind: &'static str,
        api: Api<K>,
        config: WatcherConfig,
        strip: impl FnMut(&mut K) + Clone + Send + 'static,
    ) -> Store<K>
    where
        K: Resource + Clone + DeserializeOwned + Debug + Send + Sync + 'static,
        K::DynamicType: Default + Eq + Hash + Clone,
    {
        let (store, mut writer) = reflector::store();
        let health = self.health.clone();
        let stop = self.stop.clone();
        let context = self.context.clone();
        let clusters = self.clusters.clone();
        let cooldown = self.cooldown.clone();
        let refused = self.refused.clone();
        let changes = self.changes.clone();
        tokio::spawn(async move {
            let fresh = move || {
                watcher::watcher(api.clone(), config.clone())
                    .modify(strip.clone())
                    .default_backoff()
                    .boxed()
            };
            let mut events = fresh();
            loop {
                let next = tokio::select! {
                    biased;
                    () = stop.cancelled() => break,
                    next = events.next() => next,
                };
                match next {
                    Some(Ok(event)) => {
                        writer.apply_watcher_event(&event);
                        health.lock().saw(kind, &event);
                        changes.note(&event);
                    }
                    Some(Err(error)) if crate::error::watch_refused(&error) => {
                        // A one-namespace token was refused all seven kinds, ten times each, every five minutes.
                        tracing::warn!(
                            context,
                            kind,
                            error = %crate::error::watch_failure(&error),
                            "overview watch refused; listing instead until a reconnect"
                        );
                        let denial = if matches!(error, watcher::Error::InitialListFailed(_)) {
                            RefusedRead::List
                        } else {
                            RefusedRead::Watch
                        };
                        clusters.remove_if(&context, |_, watch| {
                            if !Arc::ptr_eq(&watch.health, &health) {
                                return false;
                            }
                            refused.insert(context.clone(), denial);
                            true
                        });
                        stop.cancel();
                        break;
                    }
                    Some(Err(error)) => {
                        let streak = health.lock().failed(kind);
                        if streak == BROKEN_STREAK {
                            tracing::warn!(context, kind, %error, "overview watch broken; listing instead");
                            // A watch kube resumes from its resourceVersion
                            // answers nothing on a quiet kind, so the streak
                            // never ends; a list's answer does end it.
                            events = fresh();
                        }
                        if streak >= GIVE_UP_STREAK {
                            tracing::warn!(
                                context,
                                kind,
                                "overview watch given up; retry after cooldown"
                            );
                            clusters.remove_if(&context, |_, watch| {
                                if !Arc::ptr_eq(&watch.health, &health) {
                                    return false;
                                }
                                cooldown.insert(context.clone(), Instant::now() + COOLDOWN);
                                true
                            });
                            stop.cancel();
                            break;
                        }
                    }
                    None => break,
                }
            }
        });
        store
    }

    /// Announces what the stores took, a burst as it lands and steady churn
    /// at [`ANNOUNCE_EVERY`] (see [`Pace`]), and only while they serve: a
    /// broken store is listed instead, and an announcement would only make
    /// that listing more frequent.
    fn spawn_announcer(&self, events: broadcast::Sender<AppEvent>) {
        let changes = self.changes.clone();
        let health = self.health.clone();
        let stop = self.stop.clone();
        let context = self.context.clone();
        tokio::spawn(async move {
            let mut pace = Pace::full(tokio::time::Instant::now());
            loop {
                tokio::select! {
                    biased;
                    () = stop.cancelled() => break,
                    () = changes.pending.notified() => {}
                }
                let due = pace.due(tokio::time::Instant::now());
                tokio::select! {
                    biased;
                    () = stop.cancelled() => break,
                    () = tokio::time::sleep_until(due) => {}
                }
                let touched = changes.take();
                if touched == Touched::default() || !health.lock().serves() {
                    continue;
                }
                pace.spend(tokio::time::Instant::now());
                let _ = events.send(AppEvent::OverviewChanged {
                    context: context.clone(),
                    namespaces: touched.namespaces.into_iter().collect(),
                    cluster: touched.cluster,
                });
            }
        });
    }

    /// Lets go of departed pods' claims on the reaper's beat: a delete the
    /// watch missed across a relist would otherwise keep its entry forever.
    fn spawn_claims_pruner(&self, pods: Store<Pod>, claims: Arc<KeptClaims>) {
        let stop = self.stop.clone();
        tokio::spawn(async move {
            loop {
                tokio::select! {
                    biased;
                    () = stop.cancelled() => break,
                    () = tokio::time::sleep(REAP_EVERY) => {}
                }
                prune_claims(&claims, &pods, Instant::now());
            }
        });
    }

    /// Stops the cluster's watches once nothing has asked for them in `idle`.
    fn spawn_reaper(&self, idle: Duration) {
        let health = self.health.clone();
        let stop = self.stop.clone();
        let clusters = self.clusters.clone();
        let context = self.context.clone();
        tokio::spawn(async move {
            loop {
                tokio::select! {
                    biased;
                    () = stop.cancelled() => break,
                    () = tokio::time::sleep(REAP_EVERY) => {}
                }
                if health.lock().last_used.elapsed() > idle {
                    tracing::info!(context, "overview watches idle; stopped");
                    if let Some((_, watch)) = clusters.remove(&context) {
                        watch.stop.cancel();
                    }
                    stop.cancel();
                    break;
                }
            }
        });
    }
}

fn strip_container(container: &mut Container) {
    container.env = None;
    container.env_from = None;
    container.volume_mounts = None;
    container.volume_devices = None;
    container.command = None;
    container.args = None;
    container.lifecycle = None;
    container.liveness_probe = None;
    container.startup_probe = None;
    container.security_context = None;
}

/// What the overview never reads, dropped before the object is stored: the
/// store holds every pod in the cluster, and a pod's env, mounts and probes
/// are most of its bytes. The readiness probe stays: a not-Ready pod's cause
/// quotes it, and without it every one read as declaring none. So does a
/// static pod's mirror annotation, the uid its events carry (`events_uid`),
/// and the few a vendor reads (`integrations::KEPT_POD_ANNOTATIONS`).
/// The claims a pod mounts are kept beside it ([`KeptClaims`]), never on it.
pub fn strip_pod(pod: &mut Pod) {
    pod.metadata.managed_fields = None;
    pod.metadata.annotations = pod.metadata.annotations.take().and_then(|mut kept| {
        kept.retain(|key, _| {
            key == crate::resources::MIRROR_POD_ANNOTATION
                || crate::integrations::KEPT_POD_ANNOTATIONS.contains(&key.as_str())
        });
        (!kept.is_empty()).then_some(kept)
    });
    if let Some(spec) = pod.spec.as_mut() {
        spec.volumes = None;
        spec.affinity = None;
        spec.tolerations = None;
        spec.containers.iter_mut().for_each(strip_container);
        if let Some(init) = spec.init_containers.as_mut() {
            init.iter_mut().for_each(strip_container);
        }
        if let Some(ephemeral) = spec.ephemeral_containers.as_mut() {
            ephemeral.clear();
        }
    }
}

/// The claims each stored pod mounts, by its uid: what the cost page bills
/// to the pod's workload. Beside the store rather than on the pod, so no
/// reader of a stored pod is shown something the cluster did not write.
/// Each with when it was last noted, so a pod listed while the store is
/// still swapping in a list is not taken for one it let go.
pub type KeptClaims = DashMap<String, (Arc<[String]>, Instant)>;

/// How long a pod's claims outlive its absence from the store: longer than
/// any list a watch waits out before the store holds what it listed.
const CLAIMS_GRACE: Duration = Duration::from_secs(600);

/// Notes `pod`'s claims before it is stripped of its volumes.
pub fn keep_claims(kept: &KeptClaims, pod: &Pod) {
    let Some(uid) = pod.metadata.uid.as_deref() else {
        return;
    };
    let claims: Vec<String> = pod
        .spec
        .iter()
        .flat_map(|s| s.volumes.iter().flatten())
        .filter_map(|v| {
            v.persistent_volume_claim
                .as_ref()
                .map(|c| c.claim_name.clone())
        })
        .collect();
    if claims.is_empty() {
        kept.remove(uid);
    } else {
        kept.insert(uid.to_string(), (claims.into(), Instant::now()));
    }
}

/// Lets go of the claims of pods the store no longer holds and has not been
/// told of for [`CLAIMS_GRACE`]. A watch listing anew fills a buffer the
/// store swaps in only when the list ends: until then the store is the old
/// one, and the pods just listed are not in it.
fn prune_claims(kept: &KeptClaims, pods: &Store<Pod>, now: Instant) {
    let live: std::collections::HashSet<String> = pods
        .state()
        .iter()
        .filter_map(|pod| pod.metadata.uid.clone())
        .collect();
    kept.retain(|uid, (_, noted)| {
        live.contains(uid) || now.saturating_duration_since(*noted) < CLAIMS_GRACE
    });
}

pub fn strip_node(node: &mut Node) {
    node.metadata.managed_fields = None;
    node.metadata.annotations = None;
    if let Some(status) = node.status.as_mut() {
        status.images = None;
        status.volumes_attached = None;
        status.volumes_in_use = None;
    }
}

pub fn strip_deployment(deployment: &mut Deployment) {
    deployment.metadata.managed_fields = None;
    deployment.metadata.annotations = None;
    if let Some(spec) = deployment.spec.as_mut() {
        spec.template.spec = None;
        spec.template.metadata = None;
    }
}

pub fn strip_stateful_set(set: &mut StatefulSet) {
    set.metadata.managed_fields = None;
    set.metadata.annotations = None;
    if let Some(spec) = set.spec.as_mut() {
        spec.template.spec = None;
        spec.template.metadata = None;
        spec.volume_claim_templates = None;
    }
}

pub fn strip_daemon_set(set: &mut DaemonSet) {
    set.metadata.managed_fields = None;
    set.metadata.annotations = None;
    if let Some(spec) = set.spec.as_mut() {
        spec.template.spec = None;
        spec.template.metadata = None;
    }
}

pub fn strip_job(job: &mut Job) {
    job.metadata.managed_fields = None;
    job.metadata.annotations = None;
    if let Some(spec) = job.spec.as_mut() {
        spec.template.spec = None;
        spec.template.metadata = None;
    }
}

pub fn strip_event(event: &mut Event) {
    event.metadata.managed_fields = None;
    event.metadata.annotations = None;
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A stored pod carries nothing the cluster did not write: its claims
    /// are kept beside it by uid, for the cost page, and let go once the
    /// store no longer holds it. Fails if they go back onto the pod, where
    /// every reader of a stored pod would show them as the cluster's.
    #[test]
    fn a_stored_pod_s_claims_are_kept_beside_it_and_never_on_it() {
        let mut pod: Pod = serde_json::from_value(serde_json::json!({
            "metadata": {"name": "db-0", "namespace": "shop", "uid": "u-db-0"},
            "spec": {"containers": [], "volumes": [
                {"name": "data", "persistentVolumeClaim": {"claimName": "data-db-0"}},
                {"name": "kube-api-access", "projected": {"sources": []}},
            ]},
        }))
        .unwrap();
        let kept = KeptClaims::default();
        keep_claims(&kept, &pod);
        strip_pod(&mut pod);
        assert!(pod.spec.as_ref().unwrap().volumes.is_none());
        assert!(
            pod.metadata.annotations.is_none(),
            "nothing written onto the pod"
        );
        assert_eq!(
            &*kept.get("u-db-0").unwrap().0.clone(),
            ["data-db-0".to_string()]
        );

        let (store, mut writer) = reflector::store::<Pod>();
        writer.apply_watcher_event(&watcher::Event::InitDone);
        prune_claims(&kept, &store, Instant::now() + CLAIMS_GRACE);
        assert!(
            kept.is_empty(),
            "a pod the store does not hold keeps no claims"
        );
    }

    /// A pod listed while the watch lists anew is noted before the store
    /// holds it: the store swaps the list in only when it ends. The pruner
    /// waking in between must not let its claims go, or its workload loses
    /// its storage until the pod changes. Fails if a just-noted pod absent
    /// from the old store were pruned at once.
    #[test]
    fn a_pod_noted_during_a_list_keeps_its_claims_until_the_store_holds_it() {
        let pod: Pod = serde_json::from_value(serde_json::json!({
            "metadata": {"name": "db-0", "namespace": "shop", "uid": "u-db-0"},
            "spec": {"containers": [], "volumes": [
                {"name": "data", "persistentVolumeClaim": {"claimName": "data-db-0"}},
            ]},
        }))
        .unwrap();
        let (store, mut writer) = reflector::store::<Pod>();
        writer.apply_watcher_event(&watcher::Event::Init);
        let kept = KeptClaims::default();
        keep_claims(&kept, &pod);
        writer.apply_watcher_event(&watcher::Event::InitApply(pod.clone()));

        prune_claims(&kept, &store, Instant::now());
        assert!(kept.contains_key("u-db-0"), "listing, not gone");

        writer.apply_watcher_event(&watcher::Event::InitDone);
        prune_claims(&kept, &store, Instant::now() + CLAIMS_GRACE * 2);
        assert!(kept.contains_key("u-db-0"), "held by the store now");
    }

    fn in_namespace(namespace: Option<&str>) -> Pod {
        let mut pod = Pod::default();
        pod.metadata.name = Some("checkout-k6j2n".to_string());
        pod.metadata.namespace = namespace.map(str::to_string);
        pod
    }

    /// Sam's Overview read "41 of 62 ready" for six seconds after kubectl was
    /// back at 40: it was read every ten seconds while the stores under it
    /// knew at once. Fails if a change is not announced, if a resync counts
    /// as one, or if a cache that stopped serving still announces.
    #[tokio::test]
    async fn changes_are_announced_as_they_land_and_only_while_served() {
        let (tx, mut rx) = broadcast::channel(16);
        let cluster = WatchConfigs {
            context: "k3d-rubick".to_string(),
            health: Arc::new(Mutex::new(Health::new(KINDS))),
            stop: CancellationToken::new(),
            clusters: Arc::default(),
            cooldown: Arc::default(),
            refused: Arc::default(),
            changes: Arc::new(Changes::default()),
        };
        cluster.spawn_announcer(tx);
        let said = |event: AppEvent| match event {
            AppEvent::OverviewChanged {
                context,
                namespaces,
                cluster,
            } => (context, namespaces, cluster),
            other => panic!("not an overview change: {other:?}"),
        };

        cluster
            .changes
            .note(&watcher::Event::InitApply(in_namespace(Some("shop"))));
        cluster
            .changes
            .note(&watcher::Event::Apply(in_namespace(Some("shop"))));
        let first = tokio::time::timeout(Duration::from_millis(500), rx.recv())
            .await
            .expect("announced at once")
            .expect("an event");
        assert_eq!(
            said(first),
            ("k3d-rubick".to_string(), vec!["shop".to_string()], false)
        );

        cluster
            .changes
            .note(&watcher::Event::Delete(in_namespace(Some("team-blind"))));
        cluster
            .changes
            .note(&watcher::Event::Apply(in_namespace(None)));
        let gathered = tokio::time::timeout(Duration::from_millis(500), rx.recv())
            .await
            .expect("the next change announced at once too")
            .expect("an event");
        assert_eq!(
            said(gathered),
            (
                "k3d-rubick".to_string(),
                vec!["team-blind".to_string()],
                true
            )
        );

        for _ in 0..BROKEN_STREAK {
            cluster.health.lock().failed("Pod");
        }
        cluster
            .changes
            .note(&watcher::Event::Apply(in_namespace(Some("shop"))));
        assert!(
            tokio::time::timeout(Duration::from_millis(1500), rx.recv())
                .await
                .is_err(),
            "a cache that is not serving announced a change"
        );
        cluster.stop.cancel();
    }

    /// The Overview said "polling" for minutes after Deployments came back from
    /// a 500: kube resumed the watch in silence and the streak never ended.
    /// Fails if a broken kind is not listed again, which is what ends it.
    #[tokio::test]
    async fn a_broken_kind_lists_again_and_serves_once_the_list_answers() {
        use http::{Request, Response};
        use kube::client::Body;

        let lists = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let listed = lists.clone();
        let service = tower::service_fn(move |request: Request<Body>| {
            let watching = request.uri().query().unwrap_or_default().contains("watch=");
            if !watching {
                listed.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            }
            async move {
                let (code, body) = if watching {
                    (
                        500,
                        r#"{"kind":"Status","apiVersion":"v1","metadata":{},"status":"Failure","message":"chaos","code":500}"#,
                    )
                } else {
                    (
                        200,
                        r#"{"kind":"DeploymentList","apiVersion":"apps/v1","metadata":{"resourceVersion":"5"},"items":[]}"#,
                    )
                };
                Ok::<_, std::convert::Infallible>(
                    Response::builder()
                        .status(code)
                        .body(Body::from(body.as_bytes().to_vec()))
                        .unwrap(),
                )
            }
        });
        let cluster = WatchConfigs {
            context: "prod".to_string(),
            health: Arc::new(Mutex::new(Health::new(KINDS))),
            stop: CancellationToken::new(),
            clusters: Arc::default(),
            cooldown: Arc::default(),
            refused: Arc::default(),
            changes: Arc::new(Changes::default()),
        };
        let _store = cluster.spawn::<Deployment>(
            "Deployment",
            Api::all(Client::new(service, "default")),
            WatcherConfig::default(),
            |_| {},
        );
        let health = cluster.health.clone();
        let came_back = tokio::time::timeout(Duration::from_secs(30), async {
            while lists.load(std::sync::atomic::Ordering::SeqCst) < 2 || !health.lock().serves() {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await;
        cluster.stop.cancel();
        assert!(came_back.is_ok(), "a broken kind never served again");
    }

    /// When each change in `noted` (ms) is announced under [`Pace`], as the announcer spends it.
    fn announced(noted: &[u64]) -> Vec<u64> {
        let zero = tokio::time::Instant::now();
        let mut pace = Pace::full(zero);
        let mut said = Vec::new();
        let mut next = 0;
        while let Some(&first) = noted.get(next) {
            let due = pace.due(zero + Duration::from_millis(first));
            pace.spend(due);
            let at = u64::try_from(due.duration_since(zero).as_millis()).expect("ms");
            said.push(at);
            next += noted[next..].iter().take_while(|&&ms| ms <= at).count();
        }
        said
    }

    /// Sam's drain: the delete announced at once and the Deployment's status,
    /// 30 ms behind it, held for the rest of the second, so the Overview counted
    /// big-pull Ready 0.6 to 1.0 s after kubectl said 0/1, and the new pod
    /// was named at 114 ms or 676 ms depending on which side of the read it
    /// landed. Fails if a change inside a drain waits longer than the gather.
    #[test]
    fn a_drain_is_announced_as_it_lands() {
        let drain = [0, 10, 30, 150, 400, 1300, 1320];
        let said = announced(&drain);
        for change in drain {
            let heard = said.iter().find(|&&at| at >= change).expect("announced");
            assert!(
                heard - change <= 50,
                "the change at {change} ms waited until {heard} ms ({said:?})"
            );
        }
    }

    /// The overview is the costliest read in the app, and every announcement
    /// is one. Fails if churn is announced faster than once a second past the
    /// first burst, or if a quiet spell does not earn the burst back.
    #[test]
    fn steady_churn_is_announced_once_a_second() {
        let churn: Vec<u64> = (0..1000).map(|at| at * 10).collect();
        let said = announced(&churn);
        assert!(
            said.len() <= 4 + 10,
            "{} announcements in ten seconds of churn",
            said.len()
        );
        let mut after = churn.clone();
        after.extend([14_000, 14_200, 14_400]);
        let said = announced(&after);
        assert_eq!(&said[said.len() - 3..], [14_050, 14_250, 14_450]);
    }

    /// One broken watch is enough: an overview built from four fresh stores and one stale one is one stale overview.
    #[test]
    fn one_broken_kind_stops_the_cache_from_serving() {
        let mut health = Health::new(KINDS);
        assert!(health.serves());
        for _ in 0..BROKEN_STREAK - 1 {
            health.failed("Node");
        }
        assert!(health.serves(), "a blip is not a break");
        health.failed("Node");
        assert!(!health.serves());
        assert_eq!(health.broken().into_iter().collect::<Vec<_>>(), ["Node"]);
        health.recovered("Node");
        assert!(health.serves());
    }

    /// The ladder exists to give up on a watch the cluster refuses — and it
    /// could not, because kube announces every list attempt with `Init` and
    /// the loop counted that as the cluster answering. The streak never
    /// passed one, so `broken` never came and neither did the cooldown.
    #[test]
    fn a_refused_watch_still_climbs_the_ladder() {
        use k8s_openapi::api::core::v1::Pod;
        use kube::runtime::watcher::Event;

        let mut health = Health::new(KINDS);
        for _ in 0..BROKEN_STREAK {
            // What a refused stream actually sends: the marker, then the
            // error, over and over.
            health.saw::<Pod>("Pod", &Event::Init);
            health.failed("Pod");
        }
        assert!(
            !health.serves(),
            "a watch refused three times over is a broken one"
        );

        // And an answer still ends the streak.
        health.saw("Pod", &Event::Apply(Pod::default()));
        assert!(health.serves());
    }

    /// A cluster in cooldown is not restarted by the next request.
    #[test]
    fn a_cluster_that_gave_up_is_not_restarted_until_the_cooldown_passes() {
        let cache = OverviewCache::default();
        assert!(!cache.cooling_down("prod"));
        cache
            .cooldown
            .insert("prod".to_string(), Instant::now() + COOLDOWN);
        assert!(cache.cooling_down("prod"));
        let passed = Instant::now()
            .checked_sub(Duration::from_secs(1))
            .expect("a second ago exists");
        cache.cooldown.insert("prod".to_string(), passed);
        assert!(!cache.cooling_down("prod"));
        assert!(
            cache.cooldown.get("prod").is_none(),
            "an expired cooldown is forgotten"
        );
    }

    /// Forgetting is what a reconnect does, and it is the one event that
    /// plausibly fixes whatever made the watches give up. Leaving the
    /// cooldown behind made `forget`'s own promise — "the next request
    /// starts them again" — false for the next five minutes.
    /// A retry on an API server that was already timing out asked five lists
    /// per namespace on every read. Fails if a probe younger than the window
    /// is not reused, an older one is, or a reconnect keeps it.
    #[test]
    fn a_probe_answers_for_its_scope_until_it_ages_or_the_cluster_is_forgotten() {
        let cache = OverviewCache::default();
        let scope = Some(vec!["shop".to_string()]);
        let lost = vec![OverviewUnread {
            kind: "Deployment".to_string(),
            namespace: Some("shop".to_string()),
            code: "NO_ANSWER".to_string(),
            message: "etcdserver: request timed out".to_string(),
        }];
        assert_eq!(cache.probed("prod", &scope), None);
        cache.keep_probe("prod", &scope, lost.clone());
        assert_eq!(cache.probed("prod", &scope), Some(lost.clone()));
        assert_eq!(cache.probed("prod", &None), None);
        cache.forget("prod");
        assert_eq!(cache.probed("prod", &scope), None);
        let aged = Instant::now()
            .checked_sub(PROBE_EVERY + Duration::from_secs(1))
            .expect("an instant past the window");
        cache
            .probed
            .insert(("prod".to_string(), scope.clone()), (aged, lost));
        assert_eq!(cache.probed("prod", &scope), None);
    }

    /// After a fault cleared the Overview polled for up to five minutes,
    /// grey "polling" beside every list's "live". Fails if a whole listing
    /// does not cut the pause to the eased wait, or lengthens a shorter one.
    #[test]
    fn a_whole_listing_cuts_the_pause_after_the_watches_gave_up() {
        let cache = OverviewCache::default();
        let now = Instant::now();
        cache.cooldown.insert("prod".to_string(), now + COOLDOWN);
        cache.ease_cooldown("prod", now);
        assert_eq!(
            cache.cooldown.get("prod").map(|until| *until),
            Some(now + EASED)
        );
        cache
            .cooldown
            .insert("prod".to_string(), now + Duration::from_secs(5));
        cache.ease_cooldown("prod", now);
        assert_eq!(
            cache.cooldown.get("prod").map(|until| *until),
            Some(now + Duration::from_secs(5))
        );
        cache.ease_cooldown("stage", now);
        assert!(cache.cooldown.get("stage").is_none());
    }

    /// The reflector still serves its old rows until the last page arrives.
    #[test]
    fn a_partial_relist_does_not_restore_the_old_snapshot() {
        let mut health = Health::new(KINDS);
        for _ in 0..BROKEN_STREAK {
            health.failed("Pod");
        }
        health.saw("Pod", &watcher::Event::InitApply(Pod::default()));
        assert!(!health.serves());
        health.saw("Pod", &watcher::Event::<Pod>::InitDone);
        assert!(health.serves());
    }

    /// An earlier success cannot prove that a list still answers.
    #[test]
    fn a_successful_probe_does_not_hide_a_later_refusal() {
        let cache = OverviewCache::default();
        cache.keep_probe("lab", &None, Vec::new());
        assert!(cache.probed("lab", &None).is_none());
    }

    /// A pods 403 for a few seconds kept the Overview polling for the rest of
    /// the connection. Fails if a whole listing does not ask a refused watch
    /// again, or clears another cluster's refusal.
    #[test]
    fn a_whole_listing_retries_a_watch_whose_initial_list_was_refused() {
        let cache = OverviewCache::default();
        cache.refused.insert("prod".to_string(), RefusedRead::List);
        cache.refused.insert("stage".to_string(), RefusedRead::List);
        assert!(cache.cooling_down("prod"));
        cache.listed_whole("prod");
        assert!(!cache.cooling_down("prod"));
        assert!(cache.cooling_down("stage"));
    }

    #[test]
    fn forgetting_a_cluster_lifts_the_pause_it_was_holding() {
        let cache = OverviewCache::default();
        cache
            .cooldown
            .insert("prod".to_string(), Instant::now() + COOLDOWN);
        assert!(cache.cooling_down("prod"));

        cache.forget("prod");
        assert!(
            !cache.cooling_down("prod"),
            "a reconnect has to be able to start the watches again"
        );
    }

    /// A refusal is the token's rights, which no retry or cooldown changes:
    /// the seven cluster-wide watches came back every five minutes and were
    /// refused ten times each. Fails if a refused cluster is started again
    /// before the reconnect that could change its rights.
    #[test]
    fn a_refused_cluster_is_not_restarted_until_a_reconnect() {
        let cache = OverviewCache::default();
        cache.refused.insert("prod".to_string(), RefusedRead::Watch);
        cache.listed_whole("prod");
        assert!(cache.cooling_down("prod"));
        assert!(!cache.cooling_down("dev"), "only the cluster that refused");

        cache.forget("prod");
        assert!(!cache.cooling_down("prod"));
    }

    /// A reflector store hands its contents back in hash order. The listing
    /// path gets the apiserver's, so without a sort the two answers differ
    /// and the watch-served one reshuffles between polls while nothing in
    /// the cluster changed.
    #[test]
    fn a_snapshot_is_in_the_order_the_apiserver_would_have_given() {
        let node = |name: &str| {
            let mut node = Node::default();
            node.metadata.name = Some(name.to_string());
            Arc::new(node)
        };
        let jumbled = vec![node("worker-3"), node("control"), node("worker-1")];
        let ordered: Vec<_> = by_name(jumbled)
            .iter()
            .map(|n| n.metadata.name.clone().unwrap_or_default())
            .collect();
        assert_eq!(ordered, ["control", "worker-1", "worker-3"]);
    }

    /// The same for the whole-window teardown, which a kubeconfig change runs.
    #[test]
    fn forgetting_every_cluster_lifts_every_pause() {
        let cache = OverviewCache::default();
        for context in ["prod", "dev"] {
            cache
                .cooldown
                .insert(context.to_string(), Instant::now() + COOLDOWN);
        }
        cache.forget_all();
        assert!(!cache.cooling_down("prod"));
        assert!(!cache.cooling_down("dev"));
    }

    /// The sidebar calls a count of these kinds live while the overview is
    /// served from the stores. Fails if a kind is watched or dropped here alone.
    #[test]
    fn the_watched_kinds_match_the_shared_file() {
        const FILE: &str = include_str!("../../../contracts/overview-watches.json");
        let file: serde_json::Value = serde_json::from_str(FILE).expect("json");
        assert_eq!(
            file["kinds"],
            serde_json::json!(KINDS),
            "src/contracts/overview-watches.json"
        );
    }
}
