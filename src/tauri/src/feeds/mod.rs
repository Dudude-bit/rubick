//! One watch per cluster and kind, however many readers in the backend
//! follow it.
//!
//! A reader subscribes to kinds and is handed, per slot (a kind across the
//! cluster, or in one namespace where the cluster refused the kind across
//! it), the whole set when it joins, then each change in order, the whole
//! set again after every relist, and each change of the slot's state. The
//! first subscriber of a kind starts its watch; the last one leaving lets it
//! linger, then stops it. The watches draw on the budget the ownership index
//! holds, through the same slot loop.
//!
//! What is kept is what a late subscriber needs: the current version of each
//! object, once, shared by `Arc` with every reader, `managedFields` dropped.
//! A late subscriber's whole set is read from it under the lock every change
//! is fanned out under, so it sees each change once and needs no watch of
//! its own.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::sync::{Arc, Weak};
use std::time::{Duration, Instant};

use dashmap::DashMap;
use k8s_openapi::api::apps::v1::{DaemonSet, Deployment, ReplicaSet, StatefulSet};
use k8s_openapi::api::autoscaling::v2::HorizontalPodAutoscaler;
use k8s_openapi::api::batch::v1::{CronJob, Job};
use k8s_openapi::api::core::v1::{
    ConfigMap, Event as CoreEvent, LimitRange, Namespace, Node, PersistentVolumeClaim, Pod, Secret,
    Service, ServiceAccount,
};
use k8s_openapi::api::networking::v1::{Ingress, NetworkPolicy};
use k8s_openapi::api::policy::v1::PodDisruptionBudget;
use k8s_openapi::api::rbac::v1::{ClusterRole, ClusterRoleBinding, Role, RoleBinding};
use kube::api::{Api, DynamicObject, ListParams};
use kube::discovery::ApiResource;
use kube::runtime::watcher::{self, Event};
use kube::Client;
use parking_lot::Mutex;
use tokio::sync::{mpsc, Notify, Semaphore};
use tokio_util::sync::CancellationToken;

use crate::error::Result;
use crate::ownership::slots::{spawn_slot, AfterEvent, SlotHost, PAGE_WITHIN};
use crate::ownership::{KindKey, SlotKey, SlotState, LISTED_FOR};

/// How long a kind nobody follows keeps its watch: a page left and opened
/// again does not list the cluster twice.
const LINGER: Duration = Duration::from_mins(1);
/// How long a page-bound subscription lives without a `touch`.
pub(crate) const PAGE_IDLE: Duration = Duration::from_mins(3);
const REAP_EVERY: Duration = Duration::from_secs(5);
/// How long a kind with no watch free waits for its next list.
const RELIST_EVERY: Duration = Duration::from_secs(30);
/// Updates a subscriber may leave unread before it is resent the whole set.
const QUEUE: usize = 4096;
/// Objects per page of a list served to one late reader.
const LIST_PAGE: u32 = 500;

/// How one slot is being read, as a subscriber is told it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FeedState {
    Syncing,
    /// Waiting for a watch: the app holds as many open as it allows itself.
    Queued,
    Synced,
    /// The watch broke after its list answered; what was served is as of `since`.
    Blind {
        since: String,
        message: Option<String>,
    },
    Refused {
        message: String,
    },
    Failed {
        message: String,
    },
    /// Discovery serves no such kind on this cluster.
    Unserved,
}

impl FeedState {
    pub(crate) fn of(state: &SlotState) -> Self {
        match state {
            SlotState::Queued => Self::Queued,
            SlotState::Syncing => Self::Syncing,
            SlotState::Live | SlotState::Listed { .. } => Self::Synced,
            SlotState::Stale { since } => Self::Blind {
                since: since.clone(),
                message: None,
            },
            SlotState::Refused { message } => Self::Refused {
                message: message.clone(),
            },
            SlotState::Failed { message } => Self::Failed {
                message: message.clone(),
            },
        }
    }

    /// Whether a new client's read of the slot has said what it will say.
    fn settled(&self) -> bool {
        !matches!(self, Self::Syncing | Self::Queued)
    }
}

/// Why a subscriber is handed a slot's whole set.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Whole {
    /// A set to start from, with nothing to compare it with: the first of
    /// this slot it is handed, or the first since its namespaces moved.
    Fresh,
    /// After a break or a list turn: what it held and is not here was
    /// deleted while nobody watched.
    Relist,
    /// A new client (a renewal, a reconnect) took the slot over, with no gap.
    Handover,
}

#[derive(Debug, Clone)]
pub enum Update {
    Whole {
        slot: SlotKey,
        why: Whole,
        objects: Vec<Arc<DynamicObject>>,
    },
    /// An object added or changed. May repeat one a `Whole` already held.
    Applied {
        slot: SlotKey,
        object: Arc<DynamicObject>,
    },
    Deleted {
        slot: SlotKey,
        object: Arc<DynamicObject>,
    },
    State {
        slot: SlotKey,
        state: FeedState,
    },
    /// Every kind is now served by the context's newest client.
    HandedOver,
}

/// What keeps a subscription.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Binding {
    /// A page's: let go when not touched for `PAGE_IDLE`.
    Page,
    /// A session's: held until dropped or the cluster disconnects.
    Session,
}

#[derive(Debug, Clone)]
pub struct Ask {
    pub kinds: Vec<KindKey>,
    /// Where a kind refused across the cluster is read instead; `None` is
    /// the whole cluster.
    pub scope: Option<Vec<String>>,
    /// Objects outside `scope` are not handed over: a page drawing the
    /// window's namespaces. A recorder of the whole cluster is handed
    /// everything the layer reads, and `scope` only says where to fall back.
    pub narrow: bool,
    pub binding: Binding,
}

/// A reconnect changes the cluster behind a name. A credential renewal
/// changes the client, but stays on the same connection.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) struct Connection(u64);

impl Default for Connection {
    fn default() -> Self {
        use std::sync::atomic::{AtomicU64, Ordering};
        static NEXT: AtomicU64 = AtomicU64::new(1);
        Self(NEXT.fetch_add(1, Ordering::Relaxed))
    }
}

pub(crate) struct Delivery {
    pub connection: Connection,
    pub update: Update,
}

impl From<Delivery> for Update {
    fn from(delivery: Delivery) -> Self {
        delivery.update
    }
}

pub struct Updates {
    pub(crate) deliveries: mpsc::Receiver<Delivery>,
}

impl Updates {
    pub async fn recv(&mut self) -> Option<Update> {
        self.deliveries.recv().await.map(Into::into)
    }

    pub fn try_recv(&mut self) -> std::result::Result<Update, mpsc::error::TryRecvError> {
        self.deliveries.try_recv().map(Into::into)
    }
}

pub struct Subscription {
    pub updates: Updates,
    pub lease: Lease,
    pub(crate) connection: Connection,
}

/// Held while the subscriber follows its kinds; dropping it lets them go.
pub struct Lease {
    context: Weak<ContextFeeds>,
    id: u64,
}

impl Lease {
    /// Wake waits after a failure, leaving healthy watches running.
    pub(crate) fn retry_failed(&self) {
        if let Some(context) = self.context.upgrade() {
            context.retry.notify_waiters();
            context.retry_refused(self.id);
        }
    }

    pub(crate) fn active(&self) -> bool {
        self.context.upgrade().is_some_and(|context| {
            context
                .inner
                .lock()
                .subscribers
                .get(&self.id)
                .is_some_and(|reader| !reader.tx.is_closed())
        })
    }

    /// A page-bound subscriber says it is still on screen.
    pub fn touch(&self) {
        if let Some(context) = self.context.upgrade() {
            if let Some(sub) = context.inner.lock().subscribers.get_mut(&self.id) {
                sub.touched = Instant::now();
            }
        }
    }

    /// A snapshot about to be read cannot wait for the reaper's next
    /// turn. After draining the queue, ask for any sets that did not fit.
    pub(crate) fn catch_up(&self) -> bool {
        let Some(context) = self.context.upgrade() else {
            return false;
        };
        let lists = {
            let mut inner = context.inner.lock();
            if !inner
                .subscribers
                .get(&self.id)
                .is_some_and(|sub| sub.lagged)
            {
                return false;
            }
            inner.resync(self.id);
            std::mem::take(&mut inner.to_list)
        };
        for request in lists {
            context.spawn_list(request);
        }
        true
    }

    /// The window's namespaces changed: every set it was handed is handed
    /// again within the new ones, and a kind refused across the cluster is
    /// read in them.
    pub fn rescope(&self, scope: Option<Vec<String>>) {
        if let Some(context) = self.context.upgrade() {
            let (kinds, lists) = {
                let mut inner = context.inner.lock();
                let Some(sub) = inner.subscribers.get_mut(&self.id) else {
                    return;
                };
                let filter = scope.clone().filter(|_| sub.narrow);
                let moved = namespaces(sub.scope.as_deref()) != namespaces(filter.as_deref());
                sub.scope = filter;
                sub.fallback = scope.into_iter().flatten().collect();
                let kinds = sub.kinds.clone();
                if moved {
                    inner.recut(self.id);
                }
                (kinds, std::mem::take(&mut inner.to_list))
            };
            for request in lists {
                context.spawn_list(request);
            }
            for kind in kinds {
                context.fall_back_all(&kind);
            }
        }
    }
}

impl Drop for Lease {
    fn drop(&mut self) {
        if let Some(context) = self.context.upgrade() {
            context.leave(|id, _| id == self.id);
        }
    }
}

/// What the layer keeps of a kind's objects between changes.
#[derive(Debug, Clone, Copy, Default)]
pub enum Keep {
    /// Each object as it arrived, `managedFields` dropped.
    #[default]
    Whole,
    /// Each object cut at arrival to what readers read; they are handed
    /// the same cut copy.
    Trimmed(fn(&mut DynamicObject)),
    /// Nothing between changes: a reader joining late is served its set by
    /// one list, never by a second watch.
    Nothing,
}

/// Fixed per kind, never per subscriber: one watch has one shape.
#[derive(Debug, Clone, Copy, Default)]
pub struct Params {
    pub fields: Option<&'static str>,
    pub keep: Keep,
}

/// Helm keeps every release whole in a Secret of this type, megabytes each,
/// and its history is read elsewhere.
const NOT_HELM_RELEASES: &str = "type!=helm.sh/release.v1";

/// A Secret's values and a `ConfigMap`'s data sitting in the process for a
/// whole session is more than any reader needs; a pod's env, probes and
/// mounts are most of its bytes and no reader of a feed reads them.
#[must_use]
pub fn params(kind: &KindKey) -> Params {
    match (kind.group.as_str(), kind.plural.as_str()) {
        ("", "secrets") => Params {
            fields: Some(NOT_HELM_RELEASES),
            keep: Keep::Nothing,
        },
        ("", "configmaps") => Params {
            fields: None,
            keep: Keep::Nothing,
        },
        ("", "pods") => Params {
            fields: None,
            keep: Keep::Trimmed(trim_pod),
        },
        _ => Params::default(),
    }
}

/// What a container carries that no feed reader reads.
const CONTAINER_DROPPED: &[&str] = &[
    "command",
    "args",
    "workingDir",
    "livenessProbe",
    "readinessProbe",
    "startupProbe",
    "lifecycle",
    "volumeDevices",
    "securityContext",
    "terminationMessagePath",
    "terminationMessagePolicy",
    "imagePullPolicy",
    "resizePolicy",
    "stdin",
    "stdinOnce",
    "tty",
];

const SPEC_DROPPED: &[&str] = &[
    "tolerations",
    "affinity",
    "securityContext",
    "dnsConfig",
    "topologySpreadConstraints",
    "enableServiceLinks",
    "preemptionPolicy",
    "schedulerName",
    "terminationGracePeriodSeconds",
    "hostAliases",
];

const STATUS_DROPPED: &[&str] = &[
    "imageID",
    "containerID",
    "allocatedResources",
    "resources",
    "volumeMounts",
    "user",
];

/// What a container reads from `ConfigMap`s, `Secret`s and volumes, kept as
/// references: an env entry only where it names a key of a `ConfigMap` or a
/// `Secret`, and never its literal value; `envFrom` whole, which names no
/// value; each mount's volume, path, subPath and readOnly.
fn keep_references(container: &mut serde_json::Map<String, serde_json::Value>) {
    if let Some(serde_json::Value::Array(env)) = container.get_mut("env") {
        env.retain_mut(|entry| {
            let name = entry.get("name").cloned();
            let reference = ["configMapKeyRef", "secretKeyRef"].iter().find_map(|key| {
                let held = entry.pointer(&format!("/valueFrom/{key}"))?;
                Some(serde_json::json!({ *key: held }))
            });
            match (name, reference) {
                (Some(name), Some(reference)) => {
                    *entry = serde_json::json!({ "name": name, "valueFrom": reference });
                    true
                }
                _ => false,
            }
        });
        if env.is_empty() {
            container.remove("env");
        }
    }
    if let Some(serde_json::Value::Array(mounts)) = container.get_mut("volumeMounts") {
        for mount in mounts.iter_mut() {
            if let serde_json::Value::Object(mount) = mount {
                mount.retain(|field, _| {
                    matches!(
                        field.as_str(),
                        "name" | "mountPath" | "subPath" | "readOnly"
                    )
                });
            }
        }
    }
}

/// A pod cut to its identity, owners, placement, containers' names, images,
/// ports, resources and the references they read, volumes, and status
/// without the runtime's ids.
pub fn trim_pod(pod: &mut DynamicObject) {
    if let Some(annotations) = pod.metadata.annotations.as_mut() {
        annotations.remove("kubectl.kubernetes.io/last-applied-configuration");
    }
    let drop_all = |value: Option<&mut serde_json::Value>, fields: &[&str]| {
        if let Some(serde_json::Value::Object(map)) = value {
            for field in fields {
                map.remove(*field);
            }
        }
    };
    let each = |list: Option<&mut serde_json::Value>, fields: &[&str]| {
        if let Some(serde_json::Value::Array(items)) = list {
            for item in items {
                if let serde_json::Value::Object(map) = item {
                    for field in fields {
                        map.remove(*field);
                    }
                }
            }
        }
    };
    let spec = pod.data.get_mut("spec");
    if let Some(spec) = spec {
        for list in ["containers", "initContainers", "ephemeralContainers"] {
            each(spec.get_mut(list), CONTAINER_DROPPED);
        }
        for list in ["containers", "initContainers"] {
            if let Some(serde_json::Value::Array(containers)) = spec.get_mut(list) {
                for container in containers.iter_mut() {
                    if let serde_json::Value::Object(container) = container {
                        keep_references(container);
                    }
                }
            }
        }
        each(
            spec.get_mut("ephemeralContainers"),
            &["env", "envFrom", "volumeMounts"],
        );
        drop_all(Some(spec), SPEC_DROPPED);
    }
    if let Some(status) = pod.data.get_mut("status") {
        for list in [
            "containerStatuses",
            "initContainerStatuses",
            "ephemeralContainerStatuses",
        ] {
            each(status.get_mut(list), STATUS_DROPPED);
        }
    }
}

/// The kinds the app knows without asking discovery, and their scope.
#[must_use]
pub fn built_in(kind: &KindKey) -> Option<(ApiResource, bool)> {
    let known = [
        (ApiResource::erase::<Deployment>(&()), true),
        (ApiResource::erase::<StatefulSet>(&()), true),
        (ApiResource::erase::<DaemonSet>(&()), true),
        (ApiResource::erase::<ReplicaSet>(&()), true),
        (ApiResource::erase::<Job>(&()), true),
        (ApiResource::erase::<CronJob>(&()), true),
        (ApiResource::erase::<Pod>(&()), true),
        (ApiResource::erase::<Service>(&()), true),
        (ApiResource::erase::<ServiceAccount>(&()), true),
        (ApiResource::erase::<ConfigMap>(&()), true),
        (ApiResource::erase::<Secret>(&()), true),
        (ApiResource::erase::<LimitRange>(&()), true),
        (ApiResource::erase::<PersistentVolumeClaim>(&()), true),
        (ApiResource::erase::<CoreEvent>(&()), true),
        (ApiResource::erase::<Ingress>(&()), true),
        (ApiResource::erase::<NetworkPolicy>(&()), true),
        (ApiResource::erase::<PodDisruptionBudget>(&()), true),
        (ApiResource::erase::<HorizontalPodAutoscaler>(&()), true),
        (ApiResource::erase::<Role>(&()), true),
        (ApiResource::erase::<RoleBinding>(&()), true),
        (ApiResource::erase::<ClusterRole>(&()), false),
        (ApiResource::erase::<ClusterRoleBinding>(&()), false),
        (ApiResource::erase::<Node>(&()), false),
        (ApiResource::erase::<Namespace>(&()), false),
    ];
    known
        .into_iter()
        .find(|(resource, _)| resource.group == kind.group && resource.plural == kind.plural)
}

#[must_use]
pub fn key_of(resource: &ApiResource) -> KindKey {
    KindKey {
        group: resource.group.clone(),
        plural: resource.plural.clone(),
    }
}

/// A slot as a subscriber joining now is told it: its state, and its set where listed.
type Known = (SlotKey, FeedState, Option<Vec<Arc<DynamicObject>>>);

/// What a take-over lets go of, done once the context's lock is released:
/// a generation's own locks are never taken under it.
enum Retire {
    Generation(Arc<Generation>),
    Kind(Arc<Generation>, KindKey),
    Pause(Arc<Generation>, KindKey),
}

/// Every context's feeds.
pub struct Feeds {
    contexts: Arc<DashMap<String, Arc<ContextFeeds>>>,
    watches: Arc<Semaphore>,
    turns: Arc<Semaphore>,
    linger: Duration,
    page_idle: Duration,
    queue: usize,
    /// How long one page of a reader's own list may take, body and all.
    page_within: Duration,
}

impl Feeds {
    /// `budget` is the ownership index's: watches and list turns, shared.
    #[must_use]
    pub fn new(budget: (Arc<Semaphore>, Arc<Semaphore>)) -> Self {
        Self {
            contexts: Arc::new(DashMap::new()),
            watches: budget.0,
            turns: budget.1,
            linger: LINGER,
            page_idle: PAGE_IDLE,
            queue: QUEUE,
            page_within: PAGE_WITHIN,
        }
    }

    /// Follows `ask.kinds` of the cluster in hand. A kind discovery does not
    /// serve is said `Unserved` and nothing more.
    pub async fn subscribe(&self, here: &crate::state::Here<'_>, ask: Ask) -> Result<Subscription> {
        let start = self.prepare(here, ask).await?;
        let _lifecycle = here.hold_client()?;
        Ok(start())
    }

    /// Discovery can outlive the active tab. Let its caller check again
    /// before it starts watches or installs a context's first client.
    pub(crate) async fn prepare<'a>(
        &'a self,
        here: &crate::state::Here<'_>,
        ask: Ask,
    ) -> Result<impl FnOnce() -> Subscription + 'a> {
        let mut kinds = Vec::new();
        let mut unserved = Vec::new();
        for kind in &ask.kinds {
            let resolved = match built_in(kind) {
                Some(found) => Some(found),
                None => here
                    .served(&kind.group, &kind.plural)
                    .await?
                    .map(|served| (served.resource, served.namespaced)),
            };
            match resolved {
                Some(found) => kinds.push((kind.clone(), found)),
                None => unserved.push(kind.clone()),
            }
        }
        let context = here.context.clone();
        let client = (*here.client).clone();
        Ok(move || {
            self.with_context(&context, client, |feeds| {
                feeds.join(&ask, &kinds, &unserved)
            })
        })
    }

    // The reaper needs exclusive access until the old watches have stopped.
    // Keep our entry through join so it cannot retire a just-reopened kind.
    fn with_context<T>(
        &self,
        name: &str,
        client: Client,
        use_feeds: impl FnOnce(&Arc<ContextFeeds>) -> T,
    ) -> T {
        if let Some(held) = self.contexts.get(name) {
            return use_feeds(&held);
        }
        let held = self.contexts.entry(name.to_string()).or_insert_with(|| {
            let context = Arc::new(ContextFeeds {
                name: name.to_string(),
                inner: Mutex::new(Inner::default()),
                stop: CancellationToken::new(),
                watches: self.watches.clone(),
                turns: self.turns.clone(),
                retry: Arc::new(Notify::new()),
                linger: self.linger,
                page_idle: self.page_idle,
                queue: self.queue,
                page_within: self.page_within,
            });
            let generation = context.generation(client, None);
            {
                let mut inner = context.inner.lock();
                inner.serving = generation.id;
                inner.generations.insert(generation.id, generation);
            }
            spawn_reaper(self.contexts.clone(), context.clone());
            context
        });
        use_feeds(&held)
    }

    #[cfg(test)]
    fn context_for(&self, name: &str, client: Client) -> Arc<ContextFeeds> {
        self.with_context(name, client, Arc::clone)
    }

    /// A context's client was replaced or let go. With a new client every
    /// kind is read again on it, the old one serving until the new one has
    /// said what it will; with none every subscription ends.
    pub fn client_replaced(&self, context: &str, client: Option<Client>) {
        self.replace(context, client, Some(Connection::default()));
    }

    pub(crate) fn replace(
        &self,
        context: &str,
        client: Option<Client>,
        connection: Option<Connection>,
    ) {
        if let Some(client) = client {
            if let Some(held) = self.contexts.get(context) {
                held.hand_over(client, connection);
            }
        } else if let Some((_, held)) = self.contexts.remove(context) {
            held.end();
        }
    }

    pub fn forget_all(&self) {
        self.contexts.retain(|_, held| {
            held.end();
            false
        });
    }

    #[cfg(test)]
    pub(crate) fn lingering(mut self, linger: Duration, page_idle: Duration, queue: usize) -> Self {
        self.linger = linger;
        self.page_idle = page_idle;
        self.queue = queue;
        self
    }

    #[cfg(test)]
    pub(crate) fn listing_within(mut self, page_within: Duration) -> Self {
        self.page_within = page_within;
        self
    }

    #[cfg(test)]
    pub(crate) fn context(&self, name: &str) -> Option<Arc<ContextFeeds>> {
        self.contexts.get(name).map(|held| held.clone())
    }

    /// Joins `ask`'s built-in kinds on `client`, discovery aside.
    #[cfg(test)]
    pub(crate) fn joined(&self, name: &str, client: Client, ask: &Ask) -> Subscription {
        let kinds: Vec<_> = ask
            .kinds
            .iter()
            .filter_map(|kind| Some((kind.clone(), built_in(kind)?)))
            .collect();
        self.with_context(name, client, |feeds| feeds.join(ask, &kinds, &[]))
    }
}

struct Subscriber {
    kinds: BTreeSet<KindKey>,
    /// What it is handed is held to these namespaces; `None` is everything.
    scope: Option<Vec<String>>,
    /// Where it asks a kind refused across the cluster to be read.
    fallback: BTreeSet<String>,
    narrow: bool,
    binding: Binding,
    touched: Instant,
    tx: mpsc::Sender<Delivery>,
    /// Slots it has been handed a whole set of.
    seen: BTreeSet<SlotKey>,
    /// Its queue filled: it is resent every whole set once there is room.
    lagged: bool,
    /// While lagged, the slots not yet handed whole again.
    behind: BTreeSet<SlotKey>,
    /// Slots of a kind kept as nothing whose set is being listed for it,
    /// and the changes that arrived meanwhile.
    pending: BTreeMap<SlotKey, Pending>,
}

struct Pending {
    stop: Arc<CancellationToken>,
    buffered: Vec<Update>,
}

impl Drop for Pending {
    fn drop(&mut self) {
        self.stop.cancel();
    }
}

struct PrivateList {
    id: u64,
    slot: SlotKey,
    stop: Arc<CancellationToken>,
}

struct KindFeed {
    resource: ApiResource,
    namespaced: bool,
    /// The generation whose reads subscribers are handed.
    serving: u64,
    released_at: Option<Instant>,
}

/// What a late reader is served from, one per live object: the object as
/// compact JSON, a fraction of what it costs as a tree, read back on demand.
#[derive(Default)]
struct SlotStore {
    objects: HashMap<String, Box<str>>,
    /// What a list under way has handed so far.
    listing: Option<Listing>,
    synced: bool,
}

#[derive(Default)]
struct Listing {
    objects: HashMap<String, Arc<DynamicObject>>,
    overlap: Option<u64>,
}

#[derive(Default)]
struct Inner {
    connection: Connection,
    generations: BTreeMap<u64, Arc<Generation>>,
    serving: u64,
    next_generation: u64,
    kinds: BTreeMap<KindKey, KindFeed>,
    subscribers: BTreeMap<u64, Subscriber>,
    closed: Arc<Notify>,
    next_subscriber: u64,
    states: BTreeMap<(u64, SlotKey), FeedState>,
    stores: BTreeMap<(u64, SlotKey), SlotStore>,
    /// Lists to start once the lock is let go: a subscriber and the slot.
    to_list: Vec<PrivateList>,
}

fn uid_of(object: &DynamicObject) -> Option<String> {
    object.metadata.uid.clone()
}

fn kept(slot: &SlotKey, mut object: DynamicObject) -> Arc<DynamicObject> {
    object.metadata.managed_fields = None;
    if let Keep::Trimmed(trim) = params(&slot.kind).keep {
        trim(&mut object);
    }
    Arc::new(object)
}

fn pack(object: &DynamicObject) -> Option<Box<str>> {
    serde_json::to_string(object)
        .ok()
        .map(String::into_boxed_str)
}

fn unpacked<'a>(objects: impl Iterator<Item = &'a Box<str>>) -> Vec<Arc<DynamicObject>> {
    #[cfg(test)]
    UNPACKED.with(|count| count.set(count.get() + 1));
    objects
        .filter_map(|text| serde_json::from_str(text).ok().map(Arc::new))
        .collect()
}

#[cfg(test)]
thread_local! {
    /// How many stores were unpacked on this thread.
    static UNPACKED: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

fn keeps(kind: &KindKey) -> bool {
    !matches!(params(kind).keep, Keep::Nothing)
}

/// The slot an update is about; `None` for one about every slot.
fn slot_of(update: &Update) -> Option<&SlotKey> {
    match update {
        Update::Whole { slot, .. }
        | Update::Applied { slot, .. }
        | Update::Deleted { slot, .. }
        | Update::State { slot, .. } => Some(slot),
        Update::HandedOver => None,
    }
}

/// A `resourceVersion` as the number etcd writes, where it is one.
fn version_of(object: &DynamicObject) -> Option<u64> {
    object.metadata.resource_version.as_deref()?.parse().ok()
}

fn namespaces(scope: Option<&[String]>) -> Option<BTreeSet<&str>> {
    scope.map(|names| names.iter().map(String::as_str).collect())
}

fn in_scope(scope: Option<&[String]>, object: &DynamicObject) -> bool {
    match (scope, object.metadata.namespace.as_deref()) {
        (Some(names), Some(namespace)) => names.iter().any(|name| name == namespace),
        _ => true,
    }
}

impl Inner {
    /// Every namespace a subscriber to `kind` names, read in when it is
    /// refused across the cluster.
    fn fallen_back(&self, kind: &KindKey) -> BTreeSet<String> {
        self.subscribers
            .values()
            .filter(|sub| sub.kinds.contains(kind))
            .flat_map(|sub| sub.fallback.iter().cloned())
            .collect()
    }

    fn namespace_answered(&mut self, generation: u64, slot: &SlotKey) {
        if slot.namespace.is_none() || !self.serves(generation, &slot.kind) {
            return;
        }
        let wide = SlotKey {
            kind: slot.kind.clone(),
            namespace: None,
        };
        // A replacement client may be listing the same kind while this
        // client still serves it. Share the fact of overlap, never the data.
        for (&id, _) in self.generations.range(generation..) {
            if let Some(list) = self
                .stores
                .get_mut(&(id, wide.clone()))
                .and_then(|store| store.listing.as_mut())
            {
                list.overlap = Some(generation);
            }
        }
    }

    fn detach(&mut self, id: u64, slot: &SlotKey, keep_last: bool) {
        let key = (id, slot.clone());
        if self.serves(id, &slot.kind) {
            for sub in self.subscribers.values_mut() {
                sub.pending.remove(slot);
                sub.behind.remove(slot);
                if !keep_last {
                    sub.seen.remove(slot);
                }
            }
        }
        if keep_last {
            let watched = self.stores.get_mut(&key).is_some_and(|store| {
                store.listing = None;
                let watched = store.synced;
                // Do not launch a private list on a paused watch.
                store.synced &= keeps(&slot.kind);
                watched
            });
            let state = if watched {
                FeedState::Blind {
                    since: chrono::Utc::now().to_rfc3339(),
                    message: None,
                }
            } else {
                FeedState::Syncing
            };
            self.state(id, slot, state);
        } else {
            self.stores.remove(&key);
            self.states.remove(&key);
        }
    }

    fn detach_kind(&mut self, id: u64, kind: &KindKey, keep_last: bool) {
        if keep_last && !self.serves(id, kind) {
            return;
        }
        let previous: Vec<_> = self
            .states
            .keys()
            .filter(|(g, slot)| *g == id && slot.kind == *kind)
            .map(|(_, slot)| slot.clone())
            .collect();
        for slot in previous {
            self.detach(id, &slot, keep_last);
        }
    }

    fn leave(&mut self, leaving: impl Fn(u64, &Subscriber) -> bool) -> BTreeSet<KindKey> {
        let mut kinds = BTreeSet::new();
        self.subscribers.retain(|&id, sub| {
            if !leaving(id, sub) {
                return true;
            }
            kinds.append(&mut sub.kinds);
            false
        });
        let now = Instant::now();
        for kind in &kinds {
            let followed = self.subscribers.values().any(|s| s.kinds.contains(kind));
            if let (false, Some(feed)) = (followed, self.kinds.get_mut(kind)) {
                feed.released_at = Some(now);
            }
        }
        kinds
    }

    /// Hands `update` to every subscriber of `slot`'s kind whose scope holds it.
    fn fan_out(&mut self, slot: &SlotKey, update: &Update) {
        let ids: Vec<u64> = self
            .subscribers
            .iter()
            .filter(|(_, sub)| sub.kinds.contains(&slot.kind))
            .map(|(id, _)| *id)
            .collect();
        for id in ids {
            if let Some(sub) = self.subscribers.get_mut(&id) {
                if let Some(buffer) = sub.pending.get_mut(slot) {
                    match update {
                        Update::Applied { .. } | Update::Deleted { .. } => {
                            buffer.buffered.push(update.clone());
                            continue;
                        }
                        // A whole set supersedes the list under way.
                        Update::Whole { .. } => {
                            sub.pending.remove(slot);
                        }
                        Update::State { .. } | Update::HandedOver => {}
                    }
                }
            }
            let scoped = {
                let sub = &self.subscribers[&id];
                match update {
                    Update::Whole { slot, why, objects } => {
                        let why = match (sub.seen.contains(slot), *why) {
                            (false, _) => Whole::Fresh,
                            (true, Whole::Fresh) => Whole::Relist,
                            (true, why) => why,
                        };
                        Update::Whole {
                            slot: slot.clone(),
                            why,
                            objects: objects
                                .iter()
                                .filter(|o| in_scope(sub.scope.as_deref(), o))
                                .cloned()
                                .collect(),
                        }
                    }
                    Update::Applied { object, .. } | Update::Deleted { object, .. }
                        if !in_scope(sub.scope.as_deref(), object) =>
                    {
                        continue;
                    }
                    other => other.clone(),
                }
            };
            self.send(id, scoped);
        }
    }

    fn connection_of(&self, slot: &SlotKey) -> Option<Connection> {
        self.kinds
            .get(&slot.kind)
            .and_then(|kind| self.generations.get(&kind.serving))
            .map(|generation| generation.connection)
    }

    fn send(&mut self, id: u64, update: Update) {
        let Some(sub) = self.subscribers.get(&id) else {
            return;
        };
        let slot = slot_of(&update).cloned();
        // A slot still to be handed whole again has this change in that set.
        if sub.lagged && slot.as_ref().is_some_and(|slot| sub.behind.contains(slot)) {
            self.resync(id);
            return;
        }
        let connection = match &update {
            Update::HandedOver => self.connection,
            // A discovery miss has no watch. A later 404 belongs to its own client.
            Update::State {
                slot,
                state: FeedState::Unserved,
            } if !sub.kinds.contains(&slot.kind) => self.connection,
            _ => {
                let Some(source) = slot.as_ref().and_then(|slot| self.connection_of(slot)) else {
                    return;
                };
                source
            }
        };
        let whole = matches!(update, Update::Whole { .. });
        let Some(sub) = self.subscribers.get_mut(&id) else {
            return;
        };
        match sub.tx.try_send(Delivery { connection, update }) {
            // A set it never received is not one it has seen.
            Ok(()) if whole => sub.seen.extend(slot),
            Ok(()) => {}
            Err(mpsc::error::TrySendError::Full(_)) if sub.lagged => sub.behind.extend(slot),
            Err(mpsc::error::TrySendError::Full(_)) => {
                sub.lagged = true;
                let behind = self.followed_slots(id);
                if let Some(sub) = self.subscribers.get_mut(&id) {
                    sub.behind = behind;
                }
            }
            Err(mpsc::error::TrySendError::Closed(_)) => {
                // Sending can hold a slot. The reaper releases all the reader's
                // slots once this one is unlocked.
                self.closed.notify_one();
                return;
            }
        }
        if self.subscribers.get(&id).is_some_and(|sub| sub.lagged) {
            self.resync(id);
        }
    }

    /// Every slot subscriber `id` follows, where the generation serving its
    /// kind holds a state for it.
    fn followed_slots(&self, id: u64) -> BTreeSet<SlotKey> {
        let Some(sub) = self.subscribers.get(&id) else {
            return BTreeSet::new();
        };
        self.states
            .keys()
            .filter(|(generation, slot)| {
                sub.kinds.contains(&slot.kind) && self.serves(*generation, &slot.kind)
            })
            .map(|(_, slot)| slot.clone())
            .collect()
    }

    /// A subscriber that fell behind is handed each slot it follows as it
    /// stands, its state and then its set, a slot at a time as its queue
    /// has room, and is caught up once every one has been. What it lost
    /// meanwhile, a state among them, is in these; a change to a slot
    /// already handed again reaches it as any change does.
    fn resync(&mut self, id: u64) {
        loop {
            let Some(sub) = self.subscribers.get(&id) else {
                return;
            };
            let Some(slot) = sub.behind.first().cloned() else {
                break;
            };
            let serving = self
                .kinds
                .get(&slot.kind)
                .map(|feed| feed.serving)
                .filter(|_| sub.kinds.contains(&slot.kind));
            let state = serving.and_then(|g| self.states.get(&(g, slot.clone())).cloned());
            let store = serving
                .and_then(|g| self.stores.get(&(g, slot.clone())))
                .filter(|store| store.synced);
            let (Some(state), Some(connection)) = (state, self.connection_of(&slot)) else {
                // Let go of meanwhile: nothing to hand.
                if let Some(sub) = self.subscribers.get_mut(&id) {
                    sub.behind.remove(&slot);
                }
                continue;
            };
            if store.is_some() && !keeps(&slot.kind) {
                if sub.tx.capacity() == 0 {
                    return;
                }
                // Listed for it, which says its own states.
                if let Some(sub) = self.subscribers.get_mut(&id) {
                    sub.behind.remove(&slot);
                }
                self.list_for(id, slot);
                continue;
            }
            // Room first: a full queue is asked again on every change, and
            // unpacking a store to drop it holds every reader of the context.
            if sub.tx.capacity() < 1 + usize::from(store.is_some()) {
                return;
            }
            let whole = store.map(|store| Update::Whole {
                slot: slot.clone(),
                why: if sub.seen.contains(&slot) {
                    Whole::Relist
                } else {
                    Whole::Fresh
                },
                objects: unpacked(store.objects.values())
                    .into_iter()
                    .filter(|o| in_scope(sub.scope.as_deref(), o))
                    .collect(),
            });
            let Some(sub) = self.subscribers.get_mut(&id) else {
                return;
            };
            let _ = sub.tx.try_send(Delivery {
                connection,
                update: Update::State {
                    slot: slot.clone(),
                    state,
                },
            });
            if let Some(whole) = whole {
                sub.seen.insert(slot.clone());
                let _ = sub.tx.try_send(Delivery {
                    connection,
                    update: whole,
                });
            }
            sub.behind.remove(&slot);
        }
        if let Some(sub) = self.subscribers.get_mut(&id) {
            sub.lagged = false;
        }
    }

    /// Subscriber `id`'s namespaces moved: each slot it was handed is handed
    /// whole again within the new ones, from the store or by a list where
    /// the kind is kept as nothing. Changes only ever reached it within the
    /// old ones, so what the new ones hold arrives no other way.
    fn recut(&mut self, id: u64) {
        let Some(sub) = self.subscribers.get_mut(&id) else {
            return;
        };
        let scope = sub.scope.clone();
        for slot in std::mem::take(&mut sub.seen) {
            let held = self
                .kinds
                .get(&slot.kind)
                .and_then(|feed| self.stores.get(&(feed.serving, slot.clone())))
                .filter(|store| store.synced)
                .map(|store| keeps(&slot.kind).then(|| unpacked(store.objects.values())));
            match held {
                Some(Some(objects)) => self.send(
                    id,
                    Update::Whole {
                        slot,
                        why: Whole::Fresh,
                        objects: objects
                            .into_iter()
                            .filter(|o| in_scope(scope.as_deref(), o))
                            .collect(),
                    },
                ),
                Some(None) => self.list_for(id, slot),
                None => {}
            }
        }
    }

    /// Lists `slot` for subscriber `id` alone, once the lock is let go; the
    /// slot's changes wait in its queue until the set has arrived.
    fn list_for(&mut self, id: u64, slot: SlotKey) {
        let Some(connection) = self.connection_of(&slot) else {
            return;
        };
        let Some(sub) = self.subscribers.get_mut(&id) else {
            return;
        };
        if sub.pending.contains_key(&slot) {
            return;
        }
        if sub.tx.capacity() == 0 {
            sub.lagged = true;
            sub.behind.insert(slot);
            return;
        }
        let stop = Arc::new(CancellationToken::new());
        sub.pending.insert(
            slot.clone(),
            Pending {
                stop: stop.clone(),
                buffered: Vec::new(),
            },
        );
        let _ = sub.tx.try_send(Delivery {
            connection,
            update: Update::State {
                slot: slot.clone(),
                state: FeedState::Syncing,
            },
        });
        self.to_list.push(PrivateList { id, slot, stop });
    }

    fn waiting(&self, request: &PrivateList) -> bool {
        self.subscribers
            .get(&request.id)
            .and_then(|sub| sub.pending.get(&request.slot))
            .is_some_and(|pending| Arc::ptr_eq(&pending.stop, &request.stop))
    }

    /// The set listed for `id` arrived: handed whole, then each change
    /// that came meanwhile and is newer than the list.
    fn listed_for(
        &mut self,
        id: u64,
        slot: &SlotKey,
        objects: Vec<Arc<DynamicObject>>,
        at: Option<u64>,
    ) {
        let Some(sub) = self.subscribers.get_mut(&id) else {
            return;
        };
        let Some(mut waited) = sub.pending.remove(slot) else {
            return;
        };
        let why = if sub.seen.contains(slot) {
            Whole::Relist
        } else {
            Whole::Fresh
        };
        let scope = sub.scope.clone();
        if let Some(id) = self.kinds.get(&slot.kind).map(|kind| kind.serving) {
            self.namespace_answered(id, slot);
        }
        let state = self
            .kinds
            .get(&slot.kind)
            .and_then(|feed| self.states.get(&(feed.serving, slot.clone())))
            .cloned()
            .unwrap_or(FeedState::Synced);
        self.send(
            id,
            Update::State {
                slot: slot.clone(),
                state,
            },
        );
        self.send(
            id,
            Update::Whole {
                slot: slot.clone(),
                why,
                objects: objects
                    .into_iter()
                    .filter(|o| in_scope(scope.as_deref(), o))
                    .collect(),
            },
        );
        for update in waited.buffered.drain(..) {
            let handed = match &update {
                Update::Applied { object, .. } => {
                    in_scope(scope.as_deref(), object)
                        && match (version_of(object), at) {
                            (Some(version), Some(at)) => version > at,
                            _ => true,
                        }
                }
                Update::Deleted { object, .. } => in_scope(scope.as_deref(), object),
                _ => true,
            };
            if handed {
                self.send(id, update);
            }
        }
    }

    /// A list for `id` failed: it is told, and the list is tried again. What
    /// waited on it is let go: the next list holds it.
    fn list_failed(&mut self, id: u64, slot: &SlotKey, message: String) {
        let Some(connection) = self.connection_of(slot) else {
            return;
        };
        if let Some(sub) = self.subscribers.get_mut(&id) {
            if let Some(waited) = sub.pending.get_mut(slot) {
                waited.buffered.clear();
                let _ = sub.tx.try_send(Delivery {
                    connection,
                    update: Update::State {
                        slot: slot.clone(),
                        state: FeedState::Failed { message },
                    },
                });
            }
        }
    }

    /// The generation `generation` has settled every slot of `kind` it
    /// reads: it serves the kind from now, and the one before lets it go.
    fn take_over(&mut self, generation: u64, kind: &KindKey) -> Vec<Retire> {
        let Some(feed) = self.kinds.get(kind) else {
            return Vec::new();
        };
        if feed.serving >= generation {
            return Vec::new();
        }
        let settled = self
            .states
            .iter()
            .filter(|((g, slot), _)| *g == generation && slot.kind == *kind)
            .all(|(_, state)| state.settled());
        if !settled {
            return Vec::new();
        }
        let old = feed.serving;
        let wide = SlotKey {
            kind: kind.clone(),
            namespace: None,
        };
        if !matches!(
            self.states.get(&(generation, wide)),
            Some(FeedState::Synced)
        ) {
            self.detach_kind(old, kind, true);
        }
        for subscriber in self.subscribers.values_mut() {
            subscriber.pending.retain(|slot, _| &slot.kind != kind);
        }
        if let Some(feed) = self.kinds.get_mut(kind) {
            feed.serving = generation;
        }
        let slots: Vec<SlotKey> = self
            .states
            .keys()
            .filter(|(g, slot)| *g == generation && slot.kind == *kind)
            .map(|(_, slot)| slot.clone())
            .collect();
        for slot in slots {
            let state = self.states[&(generation, slot.clone())].clone();
            self.fan_out(
                &slot,
                &Update::State {
                    slot: slot.clone(),
                    state,
                },
            );
            let objects = self
                .stores
                .get(&(generation, slot.clone()))
                .filter(|store| store.synced)
                .map(|store| unpacked(store.objects.values()));
            if let Some(objects) = objects {
                self.fan_out(
                    &slot,
                    &Update::Whole {
                        slot: slot.clone(),
                        why: Whole::Handover,
                        objects,
                    },
                );
            }
        }
        self.stores
            .retain(|(g, slot), _| !(*g == old && slot.kind == *kind));
        if !keeps(kind) {
            for ((g, slot), store) in &mut self.stores {
                if *g == generation && slot.kind == *kind {
                    store.objects.clear();
                }
            }
        }
        self.states
            .retain(|(g, slot), _| !(*g == old && slot.kind == *kind));
        let still_serves = self.kinds.values().any(|feed| feed.serving == old);
        if still_serves {
            return self
                .generations
                .get(&old)
                .map(|old| Retire::Kind(old.clone(), kind.clone()))
                .into_iter()
                .collect();
        }
        self.retire_unused()
    }

    /// The newest client is still listing. Any other generation that no
    /// longer serves a single kind has been passed, even if it never listed.
    fn retire_unused(&mut self) -> Vec<Retire> {
        let Some((&newest, _)) = self.generations.last_key_value() else {
            return Vec::new();
        };
        let serving: BTreeSet<_> = self.kinds.values().map(|feed| feed.serving).collect();
        self.serving = serving.first().copied().unwrap_or(newest);
        let mut retired = Vec::new();
        self.generations.retain(|id, client| {
            if *id == newest || serving.contains(id) {
                true
            } else {
                retired.push(Retire::Generation(client.clone()));
                false
            }
        });
        if retired.is_empty() {
            return retired;
        }
        self.stores
            .retain(|(id, _), _| self.generations.contains_key(id));
        self.states
            .retain(|(id, _), _| self.generations.contains_key(id));
        if self.generations.len() == 1 {
            let ids: Vec<u64> = self.subscribers.keys().copied().collect();
            for id in ids {
                self.send(id, Update::HandedOver);
            }
        }
        retired
    }

    fn serves(&self, generation: u64, kind: &KindKey) -> bool {
        self.kinds
            .get(kind)
            .is_some_and(|feed| feed.serving == generation)
    }

    /// Records a slot's state; tells subscribers where the generation serves it.
    fn state(&mut self, generation: u64, slot: &SlotKey, state: FeedState) {
        let key = (generation, slot.clone());
        if self.states.get(&key) == Some(&state) {
            return;
        }
        self.states.insert(key, state.clone());
        if self.serves(generation, &slot.kind) {
            self.fan_out(
                slot,
                &Update::State {
                    slot: slot.clone(),
                    state,
                },
            );
        }
    }
}

pub(crate) struct ContextFeeds {
    name: String,
    inner: Mutex<Inner>,
    stop: CancellationToken,
    watches: Arc<Semaphore>,
    turns: Arc<Semaphore>,
    retry: Arc<Notify>,
    linger: Duration,
    page_idle: Duration,
    queue: usize,
    page_within: Duration,
}

impl ContextFeeds {
    fn generation(
        self: &Arc<Self>,
        client: Client,
        connection: Option<Connection>,
    ) -> Arc<Generation> {
        let (id, connection) = {
            let mut inner = self.inner.lock();
            inner.next_generation += 1;
            if let Some(connection) = connection {
                inner.connection = connection;
            }
            (inner.next_generation, inner.connection)
        };
        Arc::new(Generation {
            id,
            connection,
            client,
            stop: self.stop.child_token(),
            slots: Mutex::new(BTreeMap::new()),
            stops: Mutex::new(BTreeMap::new()),
            feeds: Arc::downgrade(self),
            watches: self.watches.clone(),
            turns: self.turns.clone(),
            refusals: Mutex::default(),
            retry: self.retry.clone(),
        })
    }

    fn join(
        self: &Arc<Self>,
        ask: &Ask,
        kinds: &[(KindKey, (ApiResource, bool))],
        unserved: &[KindKey],
    ) -> Subscription {
        // Discovery has no slot to replay. Deliver all its answers before
        // the cached snapshots, which a full queue can request again.
        let (tx, updates) = mpsc::channel(self.queue.max(unserved.len()).max(2));
        let mut start: Vec<(Arc<Generation>, KindKey, ApiResource)> = Vec::new();
        let id = {
            let mut inner = self.inner.lock();
            inner.next_subscriber += 1;
            let id = inner.next_subscriber;
            inner.subscribers.insert(
                id,
                Subscriber {
                    kinds: kinds.iter().map(|(kind, _)| kind.clone()).collect(),
                    scope: ask.scope.clone().filter(|_| ask.narrow),
                    fallback: ask.scope.iter().flatten().cloned().collect(),
                    narrow: ask.narrow,
                    binding: ask.binding,
                    touched: Instant::now(),
                    tx,
                    seen: BTreeSet::new(),
                    lagged: false,
                    behind: BTreeSet::new(),
                    pending: BTreeMap::new(),
                },
            );
            let serving = inner.serving;
            for (kind, (resource, namespaced)) in kinds {
                if let Some(feed) = inner.kinds.get_mut(kind) {
                    feed.released_at = None;
                    continue;
                }
                inner.kinds.insert(
                    kind.clone(),
                    KindFeed {
                        resource: resource.clone(),
                        namespaced: *namespaced,
                        serving,
                        released_at: None,
                    },
                );
                for generation in inner.generations.values() {
                    start.push((generation.clone(), kind.clone(), resource.clone()));
                }
            }
            for kind in unserved {
                inner.send(
                    id,
                    Update::State {
                        slot: SlotKey {
                            kind: kind.clone(),
                            namespace: None,
                        },
                        state: FeedState::Unserved,
                    },
                );
            }
            // What is already known, as a subscriber joining then would see it.
            let known: Vec<Known> = inner
                .states
                .iter()
                .filter(|((generation, slot), _)| {
                    inner.subscribers[&id].kinds.contains(&slot.kind)
                        && inner.serves(*generation, &slot.kind)
                })
                .map(|((generation, slot), state)| {
                    let objects = inner
                        .stores
                        .get(&(*generation, slot.clone()))
                        .filter(|store| store.synced)
                        .map(|store| unpacked(store.objects.values()));
                    (slot.clone(), state.clone(), objects)
                })
                .collect();
            for (slot, state, objects) in known {
                if objects.is_some() && !keeps(&slot.kind) {
                    inner.list_for(id, slot);
                    continue;
                }
                inner.send(
                    id,
                    Update::State {
                        slot: slot.clone(),
                        state,
                    },
                );
                if let Some(objects) = objects {
                    let scope = ask.scope.clone().filter(|_| ask.narrow);
                    let objects = objects
                        .into_iter()
                        .filter(|o| in_scope(scope.as_deref(), o))
                        .collect();
                    inner.send(
                        id,
                        Update::Whole {
                            slot,
                            why: Whole::Fresh,
                            objects,
                        },
                    );
                }
            }
            (id, std::mem::take(&mut inner.to_list), inner.connection)
        };
        let (id, lists, connection) = id;
        for request in lists {
            self.spawn_list(request);
        }
        for (generation, kind, resource) in start {
            generation.start(&kind, resource);
        }
        for (kind, _) in kinds {
            self.fall_back_all(kind);
        }
        Subscription {
            updates: Updates {
                deliveries: updates,
            },
            connection,
            lease: Lease {
                context: Arc::downgrade(self),
                id,
            },
        }
    }

    /// Lists `slot` for subscriber `id` on the client serving its kind, a
    /// page at a time, until it answers or the subscriber stops waiting.
    fn spawn_list(self: &Arc<Self>, request: PrivateList) {
        let context = self.clone();
        tokio::spawn(async move {
            let mut failures = 0;
            loop {
                let (client, resource) = {
                    let inner = context.inner.lock();
                    if !inner.waiting(&request) {
                        return;
                    }
                    let Some(feed) = inner.kinds.get(&request.slot.kind) else {
                        return;
                    };
                    let Some(generation) = inner.generations.get(&feed.serving) else {
                        return;
                    };
                    (generation.client.clone(), feed.resource.clone())
                };
                let listed = tokio::select! {
                    biased;
                    () = request.stop.cancelled() => return,
                    () = context.stop.cancelled() => return,
                    listed = list_slot(client,&resource,&request.slot,context.page_within) => listed,
                };
                {
                    let mut inner = context.inner.lock();
                    // A new request for the very same slot may be waiting.
                    if !inner.waiting(&request) {
                        return;
                    }
                    match listed {
                        Ok((objects, at)) => {
                            inner.listed_for(request.id, &request.slot, objects, at);
                            return;
                        }
                        Err(error) => {
                            failures += 1;
                            inner.list_failed(request.id, &request.slot, error.said());
                        }
                    }
                }
                tokio::select! {
                    biased;
                    () = request.stop.cancelled() => return,
                    () = context.stop.cancelled() => return,
                    () = context.retry.notified() => {}
                    () = tokio::time::sleep(crate::watch::backoff_for(failures)) => {}
                }
            }
        });
    }

    // A refusal ends the task, so it has no retry waiter. Only retry the
    // requesting reader's kinds on the current client.
    fn retry_refused(&self, id: u64) {
        let (generation, denied) = {
            let inner = self.inner.lock();
            let Some(reader) = inner.subscribers.get(&id) else {
                return;
            };
            let Some(generation) = inner.generations.values().next_back() else {
                return;
            };
            let denied: Vec<_> = inner
                .states
                .iter()
                .filter(|((g, slot), state)| {
                    *g == generation.id
                        && reader.kinds.contains(&slot.kind)
                        && slot
                            .namespace
                            .as_ref()
                            .is_none_or(|ns| reader.fallback.contains(ns))
                        && matches!(state, FeedState::Refused { .. })
                })
                .filter_map(|((_, slot), _)| {
                    Some((slot.clone(), inner.kinds.get(&slot.kind)?.resource.clone()))
                })
                .collect();
            (generation.clone(), denied)
        };
        for (slot, resource) in denied {
            generation.spawn(&slot, resource, true);
        }
    }

    /// Reads a kind refused across the cluster in every namespace a
    /// subscriber's scope names, in each generation that refused it, and
    /// lets go of a namespace no subscriber names any longer: a reader moving
    /// through namespaces would otherwise hold a watch in each it ever saw.
    fn fall_back_all(&self, kind: &KindKey) {
        self.fall_back_all_then(kind, || {});
    }

    /// [`Self::fall_back_all`], with `between` run once the namespaces asked
    /// for are read and before a slot is stopped: where a test has a reader
    /// join in between.
    fn fall_back_all_then(&self, kind: &KindKey, mut between: impl FnMut()) {
        let (generations, resource) = {
            let inner = self.inner.lock();
            let Some(feed) = inner.kinds.get(kind).filter(|feed| feed.namespaced) else {
                return;
            };
            (
                inner.generations.values().cloned().collect::<Vec<_>>(),
                feed.resource.clone(),
            )
        };
        let whole = SlotKey {
            kind: kind.clone(),
            namespace: None,
        };
        for generation in generations {
            // Read under the slots and stopped before they are let go: a
            // reader that joins after the read waits for them, then finds its
            // slot gone and starts it, rather than finding it held and losing it.
            let (namespaces, refused) = {
                let mut slots = generation.slots.lock();
                let namespaces = self.inner.lock().fallen_back(kind);
                between();
                let unasked: Vec<SlotKey> = slots
                    .keys()
                    .filter(|slot| {
                        slot.kind == *kind
                            && slot
                                .namespace
                                .as_ref()
                                .is_some_and(|namespace| !namespaces.contains(namespace))
                    })
                    .cloned()
                    .collect();
                for slot in &unasked {
                    generation.stop_slot(&mut slots, slot);
                }
                let refused = matches!(slots.get(&whole), Some(SlotState::Refused { .. }));
                (namespaces, refused)
            };
            if !refused {
                continue;
            }
            for namespace in &namespaces {
                let slot = SlotKey {
                    kind: kind.clone(),
                    namespace: Some(namespace.clone()),
                };
                generation.spawn(&slot, resource.clone(), false);
            }
        }
    }

    /// Starts every followed kind again on `client`; the generation serving
    /// now goes on serving each kind until the new one has settled it.
    fn hand_over(self: &Arc<Self>, client: Client, connection: Option<Connection>) {
        let generation = self.generation(client, connection);
        let (kinds, retired) = {
            let mut inner = self.inner.lock();
            inner.generations.insert(generation.id, generation.clone());
            let kinds: Vec<_> = inner
                .kinds
                .iter()
                .map(|(kind, feed)| (kind.clone(), feed.resource.clone()))
                .collect();
            (kinds, inner.retire_unused())
        };
        Generation::release(retired);
        for (kind, resource) in kinds {
            generation.start(&kind, resource);
            self.fall_back_all(&kind);
        }
    }

    fn leave(&self, leaving: impl Fn(u64, &Subscriber) -> bool) {
        let kinds = self.inner.lock().leave(leaving);
        for kind in kinds {
            self.fall_back_all(&kind);
        }
    }

    /// Every subscription of the context ends: its senders are dropped.
    fn end(&self) {
        self.stop.cancel();
        let mut inner = self.inner.lock();
        inner.subscribers.clear();
        inner.kinds.clear();
        inner.stores.clear();
        inner.states.clear();
        inner.generations.clear();
    }

    /// Lets go of page subscriptions nobody touched, and of kinds nobody
    /// has followed for the linger. `true` once nothing is left.
    #[cfg(test)]
    pub(crate) fn reap(self: &Arc<Self>, now: Instant) -> bool {
        self.reap_then(now, || {})
    }

    fn reap_then(self: &Arc<Self>, now: Instant, before_stop: impl FnOnce()) -> bool {
        let generations: Vec<Arc<Generation>> =
            self.inner.lock().generations.values().cloned().collect();
        for generation in generations {
            generation.overdue(chrono::Utc::now());
        }
        self.leave(|_, sub| {
            sub.tx.is_closed()
                || (sub.binding == Binding::Page
                    && now.duration_since(sub.touched) > self.page_idle)
        });
        let mut stopping: Vec<(Arc<Generation>, KindKey)> = Vec::new();
        let (empty, lists, retired) = {
            let mut inner = self.inner.lock();
            // A reader that read its queue empty after falling behind is
            // caught up from here too, not only on the next change: there may
            // be none.
            let behind: Vec<u64> = inner
                .subscribers
                .iter()
                .filter(|(_, sub)| sub.lagged)
                .map(|(id, _)| *id)
                .collect();
            for id in behind {
                inner.resync(id);
            }
            let done: Vec<KindKey> = inner
                .kinds
                .iter()
                .filter(|(_, feed)| {
                    feed.released_at
                        .is_some_and(|at| now.duration_since(at) >= self.linger)
                })
                .map(|(kind, _)| kind.clone())
                .collect();
            for kind in done {
                inner.kinds.remove(&kind);
                for generation in inner.generations.values() {
                    stopping.push((generation.clone(), kind.clone()));
                }
            }
            let retired = if stopping.is_empty() {
                Vec::new()
            } else {
                inner.retire_unused()
            };
            // A kind kept as nothing is caught up by listing it again: the
            // lists a catch-up asked for are run here, or nothing would.
            (
                inner.kinds.is_empty() && inner.subscribers.is_empty(),
                std::mem::take(&mut inner.to_list),
                retired,
            )
        };
        before_stop();
        Generation::release(retired);
        if !stopping.is_empty() {
            for (generation, kind) in stopping {
                generation.stop_kind(&kind);
            }
            // The final list may have landed between release and cancellation.
            let mut inner = self.inner.lock();
            let Inner {
                kinds,
                stores,
                states,
                ..
            } = &mut *inner;
            stores.retain(|(_, slot), _| kinds.contains_key(&slot.kind));
            states.retain(|(_, slot), _| kinds.contains_key(&slot.kind));
        }
        for request in lists {
            self.spawn_list(request);
        }
        empty
    }

    #[cfg(test)]
    pub(crate) fn serving(&self) -> Arc<Generation> {
        let inner = self.inner.lock();
        inner.generations[&inner.serving].clone()
    }

    #[cfg(test)]
    pub(crate) fn newest(&self) -> Arc<Generation> {
        let inner = self.inner.lock();
        inner
            .generations
            .values()
            .next_back()
            .expect("a generation")
            .clone()
    }
}

/// Every object of `slot`, narrowed and cut as its watch is, and the
/// collection's resourceVersion the list was read at. Each page is given up
/// after `within`: the client's own deadline ends at the response head, and
/// a body that stalls part-way would hold the reader listing for good.
async fn list_slot(
    client: Client,
    resource: &ApiResource,
    slot: &SlotKey,
    within: Duration,
) -> Result<(Vec<Arc<DynamicObject>>, Option<u64>)> {
    let api: Api<DynamicObject> = match &slot.namespace {
        Some(namespace) => Api::namespaced_with(client, namespace, resource),
        None => Api::all_with(client, resource),
    };
    let mut params = ListParams::default().limit(LIST_PAGE);
    if let Some(fields) = self::params(&slot.kind).fields {
        params = params.fields(fields);
    }
    let mut objects = Vec::new();
    let mut at = None;
    loop {
        let page = tokio::time::timeout(within, api.list(&params))
            .await
            .map_err(|_| crate::error::Error::ReadDeadline {
                after_secs: within.as_secs(),
            })??;
        at = at.or_else(|| page.metadata.resource_version.as_deref()?.parse().ok());
        objects.extend(page.items.into_iter().map(|object| kept(slot, object)));
        match page.metadata.continue_.filter(|token| !token.is_empty()) {
            Some(token) => params = params.continue_token(&token),
            None => return Ok((objects, at)),
        }
    }
}

fn spawn_reaper(contexts: Arc<DashMap<String, Arc<ContextFeeds>>>, context: Arc<ContextFeeds>) {
    let closed = context.inner.lock().closed.clone();
    tokio::spawn(async move {
        loop {
            tokio::select! {
                biased;
                () = context.stop.cancelled() => break,
                () = closed.notified() => {}
                () = tokio::time::sleep(REAP_EVERY) => {}
            }
            if reap_context(&contexts, &context, || {}) {
                break;
            }
        }
    });
}

fn reap_context(
    contexts: &DashMap<String, Arc<ContextFeeds>>,
    context: &Arc<ContextFeeds>,
    before_stop: impl FnOnce(),
) -> bool {
    let removed = contexts.remove_if(&context.name, |_, held| {
        Arc::ptr_eq(held, context) && held.reap_then(Instant::now(), before_stop)
    });
    if removed.is_some() {
        context.stop.cancel();
    }
    removed.is_some()
}

/// Every watch one client holds for a context: the slot loop's host.
pub(crate) struct Generation {
    id: u64,
    connection: Connection,
    client: Client,
    stop: CancellationToken,
    slots: Mutex<BTreeMap<SlotKey, SlotState>>,
    stops: Mutex<BTreeMap<SlotKey, CancellationToken>>,
    feeds: Weak<ContextFeeds>,
    watches: Arc<Semaphore>,
    turns: Arc<Semaphore>,
    refusals: Mutex<BTreeMap<SlotKey, String>>,
    retry: Arc<Notify>,
}

impl Generation {
    fn start(self: &Arc<Self>, kind: &KindKey, resource: ApiResource) {
        let slot = SlotKey {
            kind: kind.clone(),
            namespace: None,
        };
        self.spawn(&slot, resource, false);
    }

    /// Starts reading `slot`; one left waiting for a watch says so, rather
    /// than nothing until its turn comes.
    fn spawn(self: &Arc<Self>, slot: &SlotKey, resource: ApiResource, retry: bool) {
        spawn_slot(
            self,
            slot.clone(),
            resource,
            RELIST_EVERY,
            PAGE_WITHIN,
            retry,
        );
        let slots = self.slots.lock();
        if matches!(slots.get(slot), Some(SlotState::Queued)) {
            let id = self.id;
            self.tell(|inner| {
                inner.state(id, slot, FeedState::Queued);
            });
        }
    }

    /// A slot read by its list alone whose next turn is long overdue is no
    /// longer the kind as it is: it says since when, as the ownership index
    /// says of the same slot.
    fn overdue(&self, now: chrono::DateTime<chrono::Utc>) {
        let slots = self.slots.lock();
        let id = self.id;
        for (slot, state) in slots.iter() {
            let SlotState::Listed { at } = state else {
                continue;
            };
            if now
                .signed_duration_since(*at)
                .to_std()
                .is_ok_and(|age| age > LISTED_FOR)
            {
                let blind = FeedState::Blind {
                    since: at.to_rfc3339(),
                    message: None,
                };
                self.tell(|inner| {
                    inner.state(id, slot, blind);
                });
            }
        }
    }

    /// Stops one slot and lets go of what it held, under the slots' lock the
    /// caller holds.
    fn stop_slot(&self, slots: &mut BTreeMap<SlotKey, SlotState>, slot: &SlotKey) {
        if let Some(stop) = self.stops.lock().remove(slot) {
            stop.cancel();
        }
        slots.remove(slot);
        let id = self.id;
        self.tell(|inner| {
            inner.detach(id, slot, false);
        });
    }

    fn stop_kind(&self, kind: &KindKey) {
        self.stop_kind_locked(&mut self.slots.lock(), kind);
    }

    fn stop_kind_locked(&self, slots: &mut BTreeMap<SlotKey, SlotState>, kind: &KindKey) {
        let mut stops = self.stops.lock();
        slots.retain(|slot, _| {
            if slot.kind != *kind {
                return true;
            }
            if let Some(stop) = stops.remove(slot) {
                stop.cancel();
            }
            false
        });
    }

    /// Hands the context what changed, under its lock; the slots' lock is
    /// held by the caller, which is the order every path takes them in.
    fn tell(&self, change: impl FnOnce(&mut Inner)) {
        let Some(feeds) = self.feeds.upgrade() else {
            return;
        };
        let lists = {
            let mut inner = feeds.inner.lock();
            // A retired generation's last words are nobody's.
            if !inner.generations.contains_key(&self.id) {
                return;
            }
            change(&mut inner);
            std::mem::take(&mut inner.to_list)
        };
        for request in lists {
            feeds.spawn_list(request);
        }
    }

    // Only after releasing our slots. Taking the previous generation's
    // lock also waits out its last publication before a fresh list can start.
    fn release(retired: Vec<Retire>) {
        for retire in retired {
            match retire {
                Retire::Generation(generation) => generation.stop.cancel(),
                Retire::Kind(generation, kind) => generation.stop_kind(&kind),
                Retire::Pause(generation, kind) => {
                    generation.stop_kind(&kind);
                    let id = generation.id;
                    generation.tell(|inner| {
                        inner.detach_kind(id, &kind, true);
                    });
                }
            }
        }
    }

    #[cfg(test)]
    pub(crate) fn holds(&self, slot: &SlotKey) -> bool {
        self.slots.lock().contains_key(slot)
    }

    #[cfg(test)]
    pub(crate) fn id(&self) -> u64 {
        self.id
    }
}

impl SlotHost for Generation {
    type Object = DynamicObject;

    fn api(&self, slot: &SlotKey, resource: &ApiResource) -> Api<DynamicObject> {
        match &slot.namespace {
            Some(namespace) => Api::namespaced_with(self.client.clone(), namespace, resource),
            None => Api::all_with(self.client.clone(), resource),
        }
    }

    fn narrowed(&self, slot: &SlotKey, config: watcher::Config) -> watcher::Config {
        match params(&slot.kind).fields {
            Some(fields) => config.fields(fields),
            None => config,
        }
    }

    fn stop(&self) -> &CancellationToken {
        &self.stop
    }

    fn watches(&self) -> &Arc<Semaphore> {
        &self.watches
    }

    fn turns(&self) -> &Arc<Semaphore> {
        &self.turns
    }

    fn slots(&self) -> &Mutex<BTreeMap<SlotKey, SlotState>> {
        &self.slots
    }

    fn begin_slot(
        &self,
        slot: &SlotKey,
        resource: &ApiResource,
        slots: &BTreeMap<SlotKey, SlotState>,
        retry: bool,
    ) -> bool {
        let Some(feeds) = self.feeds.upgrade() else {
            return false;
        };
        let inner = feeds.inner.lock();
        let Some(feed) = inner.kinds.get(&slot.kind) else {
            return false;
        };
        if !inner.generations.contains_key(&self.id)
            || self.id < feed.serving
            || feed.resource.version != resource.version
        {
            return false;
        }
        if let Some(namespace) = &slot.namespace {
            if !feed.namespaced
                || !inner.subscribers.values().any(|reader| {
                    reader.kinds.contains(&slot.kind) && reader.fallback.contains(namespace)
                })
            {
                return false;
            }
            if !retry {
                let wide = SlotKey {
                    kind: slot.kind.clone(),
                    namespace: None,
                };
                // A paused namespace has a last snapshot but no task.
                return matches!(slots.get(&wide), Some(SlotState::Refused { .. }))
                    && matches!(slots.get(slot), None | Some(SlotState::Syncing));
            }
        }
        if retry {
            if !matches!(slots.get(slot), Some(SlotState::Refused { .. })) {
                return false;
            }
            self.refusals.lock().remove(slot);
        }
        true
    }

    fn stops(&self) -> &Mutex<BTreeMap<SlotKey, CancellationToken>> {
        &self.stops
    }

    fn retry(&self) -> impl std::future::Future<Output = ()> + Send {
        self.retry.notified()
    }

    fn known_refusal(&self, slot: &SlotKey) -> Option<String> {
        self.refusals.lock().get(slot).cloned()
    }

    fn told_refused(&self, slot: &SlotKey) {
        let (group, plural) = (&slot.kind.group, &slot.kind.plural);
        let namespace = slot.namespace.as_deref().unwrap_or_default();
        tracing::debug!(group, plural, namespace, "feeds: refused");
    }

    fn saw(
        &self,
        slot: &SlotKey,
        _resource: &ApiResource,
        event: Event<DynamicObject>,
        stop: &CancellationToken,
    ) -> AfterEvent {
        let mut slots = self.slots.lock();
        if stop.is_cancelled() {
            return AfterEvent::Continue;
        }
        let id = self.id;
        let mut action = AfterEvent::Continue;
        let mut retired = Vec::new();
        match event {
            Event::Init => {
                if !matches!(
                    slots.get(slot),
                    Some(SlotState::Stale { .. } | SlotState::Listed { .. })
                ) {
                    slots.insert(slot.clone(), SlotState::Syncing);
                }
                let syncing = matches!(slots[slot], SlotState::Syncing);
                self.tell(|inner| {
                    inner.stores.entry((id, slot.clone())).or_default().listing =
                        Some(Listing::default());
                    if syncing {
                        inner.state(id, slot, FeedState::Syncing);
                    }
                });
            }
            Event::InitApply(object) => {
                self.tell(|inner| {
                    let store = inner.stores.entry((id, slot.clone())).or_default();
                    if let (Some(uid), Some(listing)) = (uid_of(&object), store.listing.as_mut()) {
                        listing.objects.insert(uid, kept(slot, object));
                    }
                });
            }
            Event::InitDone => {
                let mut narrower = Vec::new();
                if slot.namespace.is_none() {
                    self.refusals
                        .lock()
                        .retain(|other, _| other.kind != slot.kind);
                    narrower = slots
                        .keys()
                        .filter(|other| other.kind == slot.kind && other.namespace.is_some())
                        .cloned()
                        .collect();
                    let mut stops = self.stops.lock();
                    for other in &narrower {
                        if let Some(stop) = stops.remove(other) {
                            stop.cancel();
                        }
                    }
                }
                self.tell(|inner| {
                    let Some(list) = inner
                        .stores
                        .get_mut(&(id, slot.clone()))
                        .and_then(|store| store.listing.take())
                    else {
                        return;
                    };
                    for other in &narrower {
                        if list.overlap.is_some() {
                            slots.insert(other.clone(), SlotState::Syncing);
                        } else {
                            slots.remove(other);
                        }
                        inner.detach(id, other, list.overlap.is_some());
                    }
                    // The server can take the two snapshots in either order.
                    // Only the next list begins after the last narrow update.
                    if let Some(previous) = list.overlap {
                        if previous != id && inner.serves(previous, &slot.kind) {
                            if let Some(older) = inner.generations.get(&previous) {
                                retired.push(Retire::Pause(older.clone(), slot.kind.clone()));
                            }
                        }
                        slots.insert(slot.clone(), SlotState::Syncing);
                        inner.state(id, slot, FeedState::Syncing);
                        action = AfterEvent::Relist;
                        return;
                    }
                    slots.insert(slot.clone(), SlotState::Live);
                    inner.namespace_answered(id, slot);
                    let listed = list.objects;
                    let store = inner.stores.entry((id, slot.clone())).or_default();
                    let again = store.synced;
                    let objects: Vec<Arc<DynamicObject>> = listed.values().cloned().collect();
                    store.synced = true;
                    // A kind kept as nothing holds its set only while a new
                    // client is to hand it over.
                    let serving = inner.serves(id, &slot.kind);
                    let store = inner.stores.entry((id, slot.clone())).or_default();
                    store.objects = if serving && !keeps(&slot.kind) {
                        HashMap::new()
                    } else {
                        listed
                            .iter()
                            .filter_map(|(uid, object)| Some((uid.clone(), pack(object)?)))
                            .collect()
                    };
                    inner.state(id, slot, FeedState::Synced);
                    if serving {
                        inner.fan_out(
                            slot,
                            &Update::Whole {
                                slot: slot.clone(),
                                why: if again { Whole::Relist } else { Whole::Fresh },
                                objects,
                            },
                        );
                    } else {
                        retired = inner.take_over(id, &slot.kind);
                    }
                });
            }
            Event::Apply(object) => {
                self.tell(|inner| {
                    let Some(uid) = uid_of(&object) else {
                        return;
                    };
                    let object = kept(slot, object);
                    inner.namespace_answered(id, slot);
                    let serving = inner.serves(id, &slot.kind);
                    if keeps(&slot.kind) || !serving {
                        if let Some(text) = pack(&object) {
                            inner
                                .stores
                                .entry((id, slot.clone()))
                                .or_default()
                                .objects
                                .insert(uid, text);
                        }
                    }
                    if serving {
                        inner.fan_out(
                            slot,
                            &Update::Applied {
                                slot: slot.clone(),
                                object,
                            },
                        );
                    }
                });
            }
            Event::Delete(object) => {
                self.tell(|inner| {
                    let Some(uid) = uid_of(&object) else {
                        return;
                    };
                    inner.namespace_answered(id, slot);
                    inner
                        .stores
                        .entry((id, slot.clone()))
                        .or_default()
                        .objects
                        .remove(&uid);
                    if inner.serves(id, &slot.kind) {
                        inner.fan_out(
                            slot,
                            &Update::Deleted {
                                slot: slot.clone(),
                                object: kept(slot, object),
                            },
                        );
                    }
                });
            }
        }
        drop(slots);
        Self::release(retired);
        action
    }

    fn listed(&self, slot: &SlotKey, stop: &CancellationToken) {
        let mut slots = self.slots.lock();
        if stop.is_cancelled() {
            return;
        }
        slots.insert(
            slot.clone(),
            SlotState::Listed {
                at: chrono::Utc::now(),
            },
        );
    }

    fn failed(&self, slot: &SlotKey, message: String, stop: &CancellationToken) {
        let mut slots = self.slots.lock();
        if stop.is_cancelled() {
            return;
        }
        let next = match slots.get(slot) {
            Some(SlotState::Live) => SlotState::Stale {
                since: chrono::Utc::now().to_rfc3339(),
            },
            Some(SlotState::Listed { at }) => SlotState::Stale {
                since: at.to_rfc3339(),
            },
            Some(stale @ SlotState::Stale { .. }) => stale.clone(),
            _ => SlotState::Failed {
                message: message.clone(),
            },
        };
        let state = match &next {
            SlotState::Stale { since } => FeedState::Blind {
                since: since.clone(),
                message: Some(message),
            },
            _ => FeedState::of(&next),
        };
        slots.insert(slot.clone(), next);
        let id = self.id;
        let mut retired = Vec::new();
        self.tell(|inner| {
            if let Some(store) = inner.stores.get_mut(&(id, slot.clone())) {
                store.listing = None;
            }
            inner.state(id, slot, state);
            retired = inner.take_over(id, &slot.kind);
        });
        drop(slots);
        Self::release(retired);
    }

    fn refused(self: &Arc<Self>, slot: &SlotKey, message: String, stop: &CancellationToken) {
        let mut retired = Vec::new();
        {
            let mut slots = self.slots.lock();
            if stop.is_cancelled() {
                return;
            }
            self.refusals.lock().insert(slot.clone(), message.clone());
            self.stops.lock().remove(slot);
            slots.insert(
                slot.clone(),
                SlotState::Refused {
                    message: message.clone(),
                },
            );
            let id = self.id;
            self.tell(|inner| {
                inner.stores.remove(&(id, slot.clone()));
                inner.state(id, slot, FeedState::Refused { message });
                retired = inner.take_over(id, &slot.kind);
            });
        }
        Self::release(retired);
        if slot.namespace.is_none() {
            if let Some(feeds) = self.feeds.upgrade() {
                feeds.fall_back_all(&slot.kind);
            }
        }
    }

    fn retire(&self, kind: &KindKey, stop: &CancellationToken) {
        let mut slots = self.slots.lock();
        if stop.is_cancelled() {
            return;
        }
        self.stop_kind_locked(&mut slots, kind);
        self.refusals.lock().retain(|slot, _| &slot.kind != kind);
        let mut retired = Vec::new();
        let id = self.id;
        let slot = SlotKey {
            kind: kind.clone(),
            namespace: None,
        };
        self.tell(|inner| {
            // Only the kind-wide answer may survive a 404, including on replay.
            inner.detach_kind(id, kind, false);
            inner.state(id, &slot, FeedState::Unserved);
            retired = inner.take_over(id, kind);
        });
        drop(slots);
        Self::release(retired);
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::client::served::test_server::{answering, failure};

    /// Feeds whose watches never get a permit: every slot waits, and the
    /// test hands its events in by hand.
    fn feeds() -> Feeds {
        Feeds::new((Arc::new(Semaphore::new(0)), Arc::new(Semaphore::new(0))))
    }

    async fn client() -> Client {
        answering(|_, _| failure(500, "InternalError")).await.0
    }

    fn deployments() -> (KindKey, (ApiResource, bool)) {
        let resource = ApiResource::erase::<Deployment>(&());
        (key_of(&resource), (resource, true))
    }

    fn whole(kind: &KindKey) -> SlotKey {
        SlotKey {
            kind: kind.clone(),
            namespace: None,
        }
    }

    fn deployment(namespace: &str, name: &str, version: &str) -> DynamicObject {
        serde_json::from_value(json!({
            "apiVersion": "apps/v1", "kind": "Deployment",
            "metadata": { "name": name, "namespace": namespace, "uid": format!("{namespace}/{name}"),
                "resourceVersion": version, "managedFields": [{ "manager": "kubectl" }] }
        }))
        .unwrap()
    }

    fn ask(scope: Option<Vec<&str>>, binding: Binding) -> Ask {
        Ask {
            kinds: vec![deployments().0],
            scope: scope.map(|names| names.into_iter().map(str::to_string).collect()),
            narrow: true,
            binding,
        }
    }

    fn drain(sub: &mut Subscription) -> Vec<Update> {
        let mut seen = Vec::new();
        while let Ok(update) = sub.updates.try_recv() {
            seen.push(update);
        }
        seen
    }

    fn names(objects: &[Arc<DynamicObject>]) -> Vec<String> {
        let mut names: Vec<String> = objects
            .iter()
            .map(|o| o.metadata.name.clone().unwrap_or_default())
            .collect();
        names.sort();
        names
    }

    /// Lists `objects` on `generation`'s slot, as a watch's first list would.
    fn list(generation: &Generation, slot: &SlotKey, objects: Vec<DynamicObject>) {
        let resource = deployments().1 .0;
        let stop = CancellationToken::new();
        generation.saw(slot, &resource, Event::Init, &stop);
        for object in objects {
            generation.saw(slot, &resource, Event::InitApply(object), &stop);
        }
        generation.saw(slot, &resource, Event::InitDone, &stop);
    }

    fn apply(generation: &Generation, slot: &SlotKey, object: DynamicObject) {
        let resource = deployments().1 .0;
        generation.saw(
            slot,
            &resource,
            Event::Apply(object),
            &CancellationToken::new(),
        );
    }

    /// Three features following Deployments is one watch of them. Fails if
    /// a second subscriber starts a second slot.
    #[tokio::test]
    async fn two_subscribers_of_a_kind_share_one_watch() {
        let feeds = feeds();
        let client = client().await;
        let context = feeds.context_for("prod", client.clone());
        let again = feeds.context_for("prod", client);
        assert!(Arc::ptr_eq(&context, &again));
        let _first = context.join(&ask(None, Binding::Page), &[deployments()], &[]);
        let _second = again.join(&ask(None, Binding::Session), &[deployments()], &[]);
        let generation = context.serving();
        assert_eq!(generation.stops.lock().len(), 1);
        assert!(generation.holds(&whole(&deployments().0)));
        context.end();
    }

    /// Audit and the cluster map on screen together follow each kind they
    /// share through one watch: both pages reach the same context, and the
    /// slots opened are the kinds either asks for, not the sum of both asks.
    /// Would break if one of them spelled a kind other than the layer does,
    /// or reached a context of its own.
    #[tokio::test]
    async fn audit_and_the_map_together_open_one_watch_per_kind() {
        type Resolved = Vec<(KindKey, (ApiResource, bool))>;
        let feeds = feeds();
        let client = client().await;
        let context = feeds.context_for("prod", client.clone());
        let theirs = feeds.context_for("prod", client);
        assert!(Arc::ptr_eq(&context, &theirs));
        let audit = crate::audit::feed_ask(None);
        let map = crate::topology::ask(None);
        let resolved = |ask: &Ask| -> (Resolved, Vec<KindKey>) {
            let (known, unknown): (Vec<_>, Vec<_>) =
                ask.kinds.iter().partition(|kind| built_in(kind).is_some());
            (
                known
                    .into_iter()
                    .map(|kind| (kind.clone(), built_in(kind).expect("built in")))
                    .collect(),
                unknown.into_iter().cloned().collect(),
            )
        };
        let (audit_kinds, audit_unserved) = resolved(&audit);
        let (map_kinds, map_unserved) = resolved(&map);
        let _audit = context.join(&audit, &audit_kinds, &audit_unserved);
        let _map = theirs.join(&map, &map_kinds, &map_unserved);

        let shared = audit_kinds
            .iter()
            .filter(|(kind, _)| map_kinds.iter().any(|(other, _)| other == kind))
            .count();
        let either: BTreeSet<&KindKey> = audit_kinds
            .iter()
            .chain(&map_kinds)
            .map(|(kind, _)| kind)
            .collect();
        assert!(shared >= 8, "the two pages share {shared} kinds");
        // One resource spelled two ways would be two slots, or one and none.
        let mut spelled: BTreeMap<(&str, &str), BTreeSet<&KindKey>> = BTreeMap::new();
        for kind in audit.kinds.iter().chain(&map.kinds) {
            let stem = kind.plural.trim_end_matches('s');
            spelled
                .entry((kind.group.as_str(), stem))
                .or_default()
                .insert(kind);
        }
        let twice: Vec<_> = spelled.values().filter(|keys| keys.len() > 1).collect();
        assert!(twice.is_empty(), "{twice:?}");
        assert!(audit_unserved.is_empty(), "{audit_unserved:?}");
        let opened = context.serving().stops.lock().len();
        assert_eq!(
            opened,
            either.len(),
            "watches opened against kinds asked for"
        );
        context.end();
    }

    /// The timeline follows for the whole session kinds that Audit and the
    /// cluster map follow while on screen. With all three, each kind is one
    /// watch; with the two pages closed, every kind the timeline asks for is
    /// still watched and only the pages' own kinds stop. Would break if the
    /// timeline spelled a kind its own way, or a page's leaving took a watch
    /// a session subscriber still holds.
    #[tokio::test]
    async fn the_timeline_beside_audit_and_the_map_keeps_its_kinds_when_they_close() {
        let feeds = feeds().lingering(Duration::ZERO, Duration::ZERO, QUEUE);
        let context = feeds.context_for("prod", client().await);
        let split = |ask: &Ask| {
            let (known, unknown): (Vec<_>, Vec<_>) =
                ask.kinds.iter().partition(|kind| built_in(kind).is_some());
            let known: Vec<(KindKey, (ApiResource, bool))> = known
                .into_iter()
                .map(|kind| (kind.clone(), built_in(kind).expect("built in")))
                .collect();
            (known, unknown.into_iter().cloned().collect::<Vec<_>>())
        };
        let timeline = crate::timeline::follow::ask(None);
        let audit = crate::audit::feed_ask(None);
        let map = crate::topology::ask(None);
        let (timeline_kinds, timeline_unserved) = split(&timeline);
        let (audit_kinds, audit_unserved) = split(&audit);
        let (map_kinds, map_unserved) = split(&map);
        let _timeline = context.join(&timeline, &timeline_kinds, &timeline_unserved);
        let audit_page = context.join(&audit, &audit_kinds, &audit_unserved);
        let map_page = context.join(&map, &map_kinds, &map_unserved);

        let ours: BTreeSet<&KindKey> = timeline_kinds.iter().map(|(kind, _)| kind).collect();
        let either: BTreeSet<&KindKey> = timeline_kinds
            .iter()
            .chain(&audit_kinds)
            .chain(&map_kinds)
            .map(|(kind, _)| kind)
            .collect();
        let shared = audit_kinds
            .iter()
            .chain(&map_kinds)
            .filter(|(kind, _)| ours.contains(kind))
            .map(|(kind, _)| kind)
            .collect::<BTreeSet<_>>()
            .len();
        assert!(
            shared >= 8,
            "the timeline shares {shared} kinds with the pages"
        );
        let mut spelled: BTreeMap<(&str, &str), BTreeSet<&KindKey>> = BTreeMap::new();
        for kind in timeline.kinds.iter().chain(&audit.kinds).chain(&map.kinds) {
            let stem = kind.plural.trim_end_matches('s');
            spelled
                .entry((kind.group.as_str(), stem))
                .or_default()
                .insert(kind);
        }
        let twice: Vec<_> = spelled.values().filter(|keys| keys.len() > 1).collect();
        assert!(twice.is_empty(), "{twice:?}");
        let generation = context.serving();
        assert_eq!(generation.stops.lock().len(), either.len());

        drop(audit_page);
        drop(map_page);
        context.reap(Instant::now());
        for kind in &either {
            assert_eq!(
                generation.holds(&whole(kind)),
                ours.contains(kind),
                "{kind:?} after the pages closed"
            );
        }
        context.end();
    }

    /// A subscriber arriving after the list is handed what is there from
    /// the store, with no watch of its own, and then each change once, as
    /// the first one is. Fails if it misses the set, or a change reaches
    /// either of them twice or not at all.
    #[tokio::test]
    async fn a_late_subscriber_is_handed_what_is_there_then_each_change_once() {
        let feeds = feeds();
        let context = feeds.context_for("prod", client().await);
        let mut first = context.join(&ask(None, Binding::Page), &[deployments()], &[]);
        let generation = context.serving();
        let slot = whole(&deployments().0);
        list(
            &generation,
            &slot,
            vec![
                deployment("shop", "web", "1"),
                deployment("shop", "api", "1"),
            ],
        );
        let mut late = context.join(&ask(None, Binding::Page), &[deployments()], &[]);
        let joined = drain(&mut late);
        assert!(joined.iter().any(|u| matches!(
            u,
            Update::State {
                state: FeedState::Synced,
                ..
            }
        )));
        let set = joined.iter().find_map(|u| match u {
            Update::Whole {
                why: Whole::Fresh,
                objects,
                ..
            } => Some(names(objects)),
            _ => None,
        });
        assert_eq!(set, Some(vec!["api".to_string(), "web".to_string()]));
        assert!(
            generation.stops.lock().len() == 1,
            "the late one opened a watch"
        );
        drain(&mut first);

        apply(&generation, &slot, deployment("shop", "cart", "1"));
        for sub in [&mut first, &mut late] {
            let changes = drain(sub);
            assert_eq!(changes.len(), 1);
            let Update::Applied { object, .. } = &changes[0] else {
                panic!("{changes:?}");
            };
            assert_eq!(object.metadata.name.as_deref(), Some("cart"));
            assert!(object.metadata.managed_fields.is_none());
        }
        context.end();
    }

    /// All attempts ended in 403. Granting access and pressing Watch again
    /// must deliver data on the reader's existing subscription.
    #[tokio::test]
    async fn watch_again_reads_a_previously_refused_kind_without_reconnecting() {
        const PATH: &str = "/apis/apps/v1/deployments";
        let (client, hits) = answering(|path, nth| {
            match (path,nth) {
            (PATH,1) => failure(403,"Forbidden"),
            (PATH,_) => (200,json!({
                "kind":"DeploymentList", "apiVersion":"apps/v1", "metadata":{"resourceVersion":"2"},
                "items":[deployment("shop","api","2")]
            }).to_string()),
            _=> failure(404,"NotFound"),
        }
        })
        .await;
        let feeds = Feeds::new((Arc::new(Semaphore::new(0)), Arc::new(Semaphore::new(1))));
        let context = feeds.context_for("prod", client);
        let mut sub = context.join(&ask(None, Binding::Session), &[deployments()], &[]);
        tokio::time::timeout(Duration::from_secs(3), async {
            while !matches!(
                sub.updates.recv().await.unwrap(),
                Update::State {
                    state: FeedState::Refused { .. },
                    ..
                }
            ) {}
        })
        .await
        .expect("initial refusal");
        assert_eq!(hits.lock().unwrap().get(PATH), Some(&1));
        sub.lease.retry_failed();
        sub.lease.retry_failed();
        let objects = tokio::time::timeout(Duration::from_secs(3), async {
            loop {
                if let Update::Whole { objects, .. } = sub.updates.recv().await.unwrap() {
                    break objects;
                }
            }
        })
        .await
        .expect("a fresh read after permission was granted");
        assert_eq!(names(&objects), ["api"]);
        assert_eq!(hits.lock().unwrap().get(PATH), Some(&2));
        context.end();
    }

    /// A broader grant retires remembered denials too. The next time it
    /// is lost, a returning namespace gets a real attempt under the new rules.
    #[tokio::test]
    async fn watch_again_rechecks_a_retired_fallback_if_cluster_access_is_lost_again() {
        let feeds = feeds();
        let context = feeds.context_for("prod", client().await);
        let sub = context.join(
            &ask(Some(vec!["shop"]), Binding::Session),
            &[deployments()],
            &[],
        );
        let generation = context.serving();
        let kind = deployments().0;
        let wide = whole(&kind);
        let shop = SlotKey {
            kind,
            namespace: Some("shop".into()),
        };
        refuse(&generation, &wide);
        refuse(&generation, &shop);
        sub.lease.rescope(None);
        assert!(!generation.holds(&shop));
        assert!(generation.known_refusal(&shop).is_some());
        sub.lease.retry_failed();
        list(&generation, &wide, vec![deployment("shop", "web", "1")]);
        assert!(generation.known_refusal(&shop).is_none());
        sub.lease.rescope(Some(vec!["shop".into()]));
        refuse(&generation, &wide);
        assert!(
            generation.stops.lock().contains_key(&shop),
            "a stale cached refusal replaced a fresh read"
        );
        context.end();
    }

    /// The session records what other pages see, but retrying it must
    /// not start a denied namespace requested only by a different page.
    #[tokio::test]
    async fn watch_again_retries_only_the_requesting_readers_fallback_namespaces() {
        let feeds = feeds();
        let context = feeds.context_for("prod", client().await);
        let first = context.join(
            &crate::timeline::follow::ask(Some(vec!["shop".into()])),
            &[deployments()],
            &[],
        );
        let other = context.join(
            &ask(Some(vec!["tools"]), Binding::Page),
            &[deployments()],
            &[],
        );
        let generation = context.serving();
        let kind = deployments().0;
        let wide = whole(&kind);
        let shop = SlotKey {
            kind: kind.clone(),
            namespace: Some("shop".into()),
        };
        let tools = SlotKey {
            kind,
            namespace: Some("tools".into()),
        };
        for slot in [&wide, &shop, &tools] {
            refuse(&generation, slot);
        }
        first.lease.retry_failed();
        assert!(generation.stops.lock().contains_key(&wide));
        assert!(generation.stops.lock().contains_key(&shop));
        assert!(!generation.stops.lock().contains_key(&tools));
        assert!(generation.known_refusal(&tools).is_some());
        other.lease.retry_failed();
        assert!(generation.stops.lock().contains_key(&tools));
        context.end();
    }

    /// An earlier page of the new cluster list can arrive after a change
    /// on the live namespace watch. Do not roll that change back or replay
    /// a deletion as a creation for the current reader or the next one.
    #[tokio::test]
    async fn watch_again_keeps_changes_seen_on_the_fallback_while_the_cluster_lists() {
        let feeds = feeds();
        let context = feeds.context_for("prod", client().await);
        let mut sub = context.join(
            &ask(Some(vec!["shop"]), Binding::Session),
            &[deployments()],
            &[],
        );
        let (kind, (resource, _)) = deployments();
        let wide = whole(&kind);
        let shop = SlotKey {
            kind,
            namespace: Some("shop".into()),
        };
        let generation = context.serving();
        refuse(&generation, &wide);
        list(
            &generation,
            &shop,
            vec![
                deployment("shop", "web", "1"),
                deployment("shop", "api", "1"),
            ],
        );
        sub.lease.retry_failed();
        let token = CancellationToken::new();
        generation.saw(&wide, &resource, Event::Init, &token);
        apply(&generation, &shop, deployment("shop", "web", "4"));
        apply(&generation, &shop, deployment("shop", "new", "5"));
        generation.saw(
            &shop,
            &resource,
            Event::Delete(deployment("shop", "api", "6")),
            &token,
        );
        apply(&generation, &shop, deployment("shop", "worker", "2"));
        apply(&generation, &shop, deployment("shop", "opaque", "a-live"));
        for (name, version) in [
            ("web", "3"),
            ("api", "2"),
            ("worker", "7"),
            ("opaque", "z-page"),
        ] {
            generation.saw(
                &wide,
                &resource,
                Event::InitApply(deployment("shop", name, version)),
                &token,
            );
        }
        drain(&mut sub);
        let action = generation.saw(&wide, &resource, Event::InitDone, &token);
        require_relist(action, &mut sub, &wide);
        list(
            &generation,
            &wide,
            vec![
                deployment("shop", "web", "4"),
                deployment("shop", "new", "5"),
                deployment("shop", "worker", "7"),
                deployment("shop", "opaque", "a-live"),
            ],
        );
        let mut late = context.join(&ask(None, Binding::Page), &[deployments()], &[]);
        for reader in [&mut sub, &mut late] {
            let objects = drain(reader)
                .into_iter()
                .find_map(|update| match update {
                    Update::Whole { slot, objects, .. } if slot == wide => Some(objects),
                    _ => None,
                })
                .expect("the complete cluster list");
            assert_eq!(names(&objects), ["new", "opaque", "web", "worker"]);
            for (name, version) in [
                ("web", "4"),
                ("worker", "7"),
                ("new", "5"),
                ("opaque", "a-live"),
            ] {
                let object = objects
                    .iter()
                    .find(|object| object.metadata.name.as_deref() == Some(name))
                    .unwrap();
                assert_eq!(object.metadata.resource_version.as_deref(), Some(version));
            }
        }
        context.end();
    }

    fn require_relist(action: AfterEvent, reader: &mut Subscription, wide: &SlotKey) {
        assert_eq!(action, AfterEvent::Relist);
        assert!(!drain(reader).iter().any(|update| matches!(update,
            Update::Whole{slot,..}|Update::State{slot,state:FeedState::Synced} if slot==wide)));
    }

    fn web_at(version: &str, replicas: i32) -> DynamicObject {
        let mut object = deployment("shop", "web", version);
        object.data["spec"] = json!({ "replicas": replicas });
        object
    }

    fn recovered_list(reader: &mut Subscription, wide: &SlotKey) -> Vec<Arc<DynamicObject>> {
        drain(reader)
            .into_iter()
            .find_map(|update| match update {
                Update::Whole { slot, objects, .. } if &slot == wide => Some(objects),
                _ => None,
            })
            .expect("the restored cluster list")
    }

    /// Starting at the first cluster list would replay the growth to 3
    /// replicas and resurrect a deletion. Later changes must still arrive.
    #[tokio::test]
    async fn restored_watch_skips_the_overlap_but_delivers_the_next_update_and_delete() {
        let feeds = feeds();
        let context = feeds.context_for("prod", client().await);
        let mut sub = context.join(
            &ask(Some(vec!["shop"]), Binding::Session),
            &[deployments()],
            &[],
        );
        let generation = context.serving();
        let (kind, (resource, _)) = deployments();
        let wide = whole(&kind);
        let shop = SlotKey {
            kind,
            namespace: Some("shop".into()),
        };
        refuse(&generation, &wide);
        let old = || vec![web_at("10", 1), deployment("shop", "gone", "9")];
        list(&generation, &shop, old());
        sub.lease.retry_failed();
        let token = CancellationToken::new();
        let send = |slot, event| generation.saw(slot, &resource, event, &token);
        send(&wide, Event::Init);
        for object in old() {
            send(&wide, Event::InitApply(object));
        }
        let overlap = || {
            [
                Event::Apply(web_at("11", 2)),
                Event::Apply(web_at("12", 3)),
                Event::Apply(deployment("shop", "gone", "13")),
                Event::Delete(deployment("shop", "gone", "14")),
            ]
        };
        for event in overlap() {
            send(&shop, event);
        }
        let counts: Vec<_> = drain(&mut sub)
            .into_iter()
            .filter_map(|update| match update {
                Update::Applied { object, .. } => object.data["spec"]["replicas"].as_i64(),
                _ => None,
            })
            .collect();
        assert_eq!(counts, [2, 3]);
        let old_watch = generation.stops.lock()[&shop].clone();
        require_relist(send(&wide, Event::InitDone), &mut sub, &wide);
        list(&generation, &wide, vec![web_at("12", 3)]);
        let restored = recovered_list(&mut sub, &wide);
        assert_eq!(names(&restored), ["web"]);
        assert_eq!(restored[0].data["spec"]["replicas"], 3);
        for event in overlap() {
            generation.saw(&shop, &resource, event, &old_watch);
        }
        let replay = drain(&mut sub);
        assert!(
            replay.is_empty(),
            "already delivered by the namespace: {replay:?}"
        );
        send(&wide, Event::Apply(web_at("15", 4)));
        send(&wide, Event::Delete(web_at("16", 4)));
        assert!(
            matches!(drain(&mut sub).as_slice(), [Update::Applied{object:next,..},Update::Deleted{object:gone,..}]
            if version_of(next)==Some(15) && version_of(gone)==Some(16))
        );
        let mut late = context.join(&ask(None, Binding::Page), &[deployments()], &[]);
        assert!(recovered_list(&mut late, &wide).is_empty());
        context.end();
    }

    /// A successful namespace relist while the cluster lists demands
    /// another read, including the other namespaces and any removals.
    #[tokio::test]
    async fn restored_watch_includes_the_namespace_list_that_finished_while_it_was_paging() {
        let feeds = feeds();
        let context = feeds.context_for("prod", client().await);
        let mut sub = context.join(
            &crate::timeline::follow::ask(Some(vec!["shop".into()])),
            &[deployments()],
            &[],
        );
        let generation = context.serving();
        let (kind, (resource, _)) = deployments();
        let wide = whole(&kind);
        let shop = SlotKey {
            kind,
            namespace: Some("shop".into()),
        };
        refuse(&generation, &wide);
        list(
            &generation,
            &shop,
            vec![web_at("10", 1), deployment("shop", "gone", "9")],
        );
        drain(&mut sub);
        sub.lease.retry_failed();
        let token = CancellationToken::new();
        let send = |event| generation.saw(&wide, &resource, event, &token);
        send(Event::Init);
        send(Event::InitApply(web_at("10", 1)));
        list(
            &generation,
            &shop,
            vec![web_at("12", 3), deployment("shop", "added", "13")],
        );
        assert_eq!(names(&recovered_list(&mut sub, &shop)), ["added", "web"]);
        send(Event::InitApply(deployment("shop", "gone", "9")));
        send(Event::InitApply(deployment("ops", "other", "7")));
        let old_watch = generation.stops.lock()[&shop].clone();
        require_relist(send(Event::InitDone), &mut sub, &wide);
        list(
            &generation,
            &wide,
            vec![
                web_at("12", 3),
                deployment("shop", "added", "13"),
                deployment("ops", "other", "7"),
            ],
        );
        let mut late = context.join(&ask(None, Binding::Page), &[deployments()], &[]);
        for reader in [&mut sub, &mut late] {
            let restored = recovered_list(reader, &wide);
            assert_eq!(names(&restored), ["added", "other", "web"]);
            assert!(restored.iter().any(
                |object| version_of(object) == Some(12) && object.data["spec"]["replicas"] == 3
            ));
        }
        for stale in [
            Event::Apply(web_at("11", 2)),
            Event::Apply(web_at("12", 3)),
            Event::Apply(deployment("shop", "added", "13")),
            Event::Delete(deployment("shop", "gone", "14")),
        ] {
            generation.saw(&shop, &resource, stale, &old_watch);
        }
        send(Event::Apply(web_at("15", 4)));
        assert!(
            matches!(drain(&mut sub).as_slice(),[Update::Applied{object,..}] if version_of(object)==Some(15))
        );
        context.end();
    }

    /// A namespace list already in flight before recovery cannot veto a
    /// creation or bring back an object missing in the newer cluster list.
    #[tokio::test]
    async fn restored_watch_checks_when_a_late_namespace_list_started() {
        let feeds = feeds();
        let context = feeds.context_for("prod", client().await);
        let mut sub = context.join(
            &ask(Some(vec!["shop"]), Binding::Session),
            &[deployments()],
            &[],
        );
        let generation = context.serving();
        let (kind, (resource, _)) = deployments();
        let wide = whole(&kind);
        let shop = SlotKey {
            kind,
            namespace: Some("shop".into()),
        };
        refuse(&generation, &wide);
        let token = CancellationToken::new();
        let send = |slot, event| generation.saw(slot, &resource, event, &token);
        send(&shop, Event::Init);
        sub.lease.retry_failed();
        send(&wide, Event::Init);
        for object in [
            web_at("8", 1),
            deployment("shop", "gone", "9"),
            deployment("shop", "ahead", "16"),
        ] {
            send(&shop, Event::InitApply(object));
        }
        send(&shop, Event::InitDone);
        for object in [
            web_at("12", 3),
            deployment("shop", "new", "13"),
            deployment("shop", "ahead", "10"),
        ] {
            send(&wide, Event::InitApply(object));
        }
        require_relist(send(&wide, Event::InitDone), &mut sub, &wide);
        list(
            &generation,
            &wide,
            vec![
                web_at("12", 3),
                deployment("shop", "new", "13"),
                deployment("shop", "ahead", "16"),
            ],
        );
        let restored = recovered_list(&mut sub, &wide);
        assert_eq!(names(&restored), ["ahead", "new", "web"]);
        assert!(restored.iter().any(|item| version_of(item) == Some(12)));
        assert!(restored.iter().any(|item| version_of(item) == Some(16)));
        context.end();
    }

    /// The new list covers even opaque versions on a kind that stores
    /// no object bodies. A late event from the old watch cannot undo it.
    #[tokio::test]
    async fn restored_watch_recognises_opaque_replays_without_keeping_config_map_bodies() {
        let feeds = feeds();
        let context = feeds.context_for("prod", client().await);
        let resource = ApiResource::erase::<ConfigMap>(&());
        let kind = key_of(&resource);
        let mut request = ask(Some(vec!["shop"]), Binding::Session);
        request.kinds = vec![kind.clone()];
        let mut sub = context.join(&request, &[(kind.clone(), (resource.clone(), true))], &[]);
        let generation = context.serving();
        let wide = whole(&kind);
        let shop = SlotKey {
            kind,
            namespace: Some("shop".into()),
        };
        let object = |version: &str| {
            serde_json::from_value::<DynamicObject>(json!({
            "apiVersion":"v1","kind":"ConfigMap",
            "metadata":{"namespace":"shop","name":"config","uid":"cm","resourceVersion":version},
            "data":{"value":version}
        })).unwrap()
        };
        let token = CancellationToken::new();
        let send = |slot, event| generation.saw(slot, &resource, event, &token);
        refuse(&generation, &wide);
        send(&shop, Event::Init);
        send(&shop, Event::InitApply(object("old")));
        send(&shop, Event::InitDone);
        sub.lease.retry_failed();
        send(&wide, Event::Init);
        send(&wide, Event::InitApply(object("old")));
        for version in ["z-first", "b-second"] {
            send(&shop, Event::Apply(object(version)));
        }
        let old_watch = generation.stops.lock()[&shop].clone();
        require_relist(send(&wide, Event::InitDone), &mut sub, &wide);
        send(&wide, Event::Init);
        send(&wide, Event::InitApply(object("b-second")));
        assert_eq!(send(&wide, Event::InitDone), AfterEvent::Continue);
        let restored = recovered_list(&mut sub, &wide);
        assert_eq!(restored[0].data["data"]["value"], "b-second");
        for version in ["z-first", "b-second"] {
            generation.saw(&shop, &resource, Event::Apply(object(version)), &old_watch);
        }
        send(&wide, Event::Apply(object("a-next")));
        assert!(
            matches!(drain(&mut sub).as_slice(), [Update::Applied{object,..}] if object.data["data"]["value"]=="a-next")
        );
        let key = (generation.id, wide);
        assert!(context.inner.lock().stores[&key].objects.is_empty());
        context.end();
    }

    type Reply = tokio::sync::oneshot::Sender<(u16, String)>;
    type Requests = mpsc::UnboundedReceiver<(http::Uri, Reply)>;

    fn paused_api() -> (Client, Requests) {
        use kube::client::Body;
        let (send, requests) = mpsc::unbounded_channel();
        let service = tower::service_fn(move |request: http::Request<Body>| {
            let send = send.clone();
            async move {
                let (reply, answer) = tokio::sync::oneshot::channel();
                send.send((request.uri().clone(), reply)).unwrap();
                let (status, body): (u16, String) = answer.await.unwrap();
                Ok::<_, std::convert::Infallible>(
                    http::Response::builder()
                        .status(status)
                        .body(Body::from(body.into_bytes()))
                        .unwrap(),
                )
            }
        });
        (Client::new(service, "shop"), requests)
    }

    fn listed_at(version: &str, objects: &[DynamicObject]) -> (u16, String) {
        (
            200,
            json!({"apiVersion":"apps/v1","kind":"DeploymentList",
            "metadata":{"resourceVersion":version},"items":objects})
            .to_string(),
        )
    }

    async fn next_call(requests: &mut Requests, path: &str, watch: Option<&str>) -> Reply {
        let (uri, reply) = requests.recv().await.unwrap();
        assert_eq!(uri.path(), path);
        let query = uri.query().unwrap_or("");
        assert_eq!(
            query
                .split('&')
                .any(|part| matches!(part, "watch=1" | "watch=true")),
            watch.is_some(),
            "{uri}"
        );
        if let Some(version) = watch {
            assert!(
                query
                    .split('&')
                    .any(|part| part.strip_prefix("resourceVersion=") == Some(version)),
                "{uri}"
            );
        }
        reply
    }

    #[derive(Clone, Copy)]
    enum Recovery {
        Opaque,
        Created,
        Refused,
        Failed,
    }

    async fn recovery(case: Recovery) {
        const ALL: &str = "/apis/apps/v1/deployments";
        const SHOP: &str = "/apis/apps/v1/namespaces/shop/deployments";
        let (client, mut requests) = paused_api();
        let watched = matches!(case, Recovery::Opaque);
        let feeds = Feeds::new((
            Arc::new(Semaphore::new(if watched { 3 } else { 0 })),
            Arc::new(Semaphore::new(1)),
        ));
        let context = feeds.context_for("prod", client);
        let mut sub = context.join(
            &ask(Some(vec!["shop"]), Binding::Session),
            &[deployments()],
            &[],
        );
        let generation = context.serving();
        let (kind, (resource, _)) = deployments();
        let wide = whole(&kind);
        let shop = SlotKey {
            kind,
            namespace: Some("shop".into()),
        };
        next_call(&mut requests, ALL, None)
            .await
            .send(failure(403, "Forbidden"))
            .unwrap();
        next_call(&mut requests, SHOP, None)
            .await
            .send(listed_at("old", &[web_at("old", 1)]))
            .unwrap();
        while !matches!(sub.updates.recv().await.unwrap(),Update::Whole{slot,..} if slot==shop) {}
        let _watch = if watched {
            Some(next_call(&mut requests, SHOP, Some("old")).await)
        } else {
            None
        };
        let narrow = generation.stops.lock()[&shop].clone();
        sub.lease.retry_failed();
        let first = next_call(&mut requests, ALL, None).await;
        let delayed = match case {
            Recovery::Opaque => {
                list(&generation, &shop, vec![web_at("final", 3)]);
                vec![web_at("old", 1)]
            }
            Recovery::Created => {
                list(&generation, &shop, vec![]);
                vec![deployment("shop", "new", "13")]
            }
            Recovery::Refused => {
                apply(&generation, &shop, web_at("11", 2));
                vec![]
            }
            Recovery::Failed => {
                generation.saw(&shop, &resource, Event::Delete(web_at("11", 1)), &narrow);
                vec![web_at("old", 1)]
            }
        };
        let known = drain(&mut sub);
        assert!(known.iter().any(|update|matches!(update,Update::Whole{slot,..}|Update::Applied{slot,..}|Update::Deleted{slot,..} if slot==&shop)));
        first.send(listed_at("old", &delayed)).unwrap();
        let second = loop {
            tokio::select! {
                reply=next_call(&mut requests,ALL,None) => break reply,
                update=sub.updates.recv()=>assert!(!matches!(update.unwrap(),Update::Whole{..}|Update::State{state:FeedState::Synced,..}),
                    "an overlapping list was published before a new snapshot"),
            }
        };
        assert!(narrow.is_cancelled());
        generation.saw(&shop, &resource, Event::Apply(web_at("mid", 2)), &narrow);
        for update in drain(&mut sub) {
            assert!(!matches!(
                update,
                Update::Whole { .. }
                    | Update::Applied { .. }
                    | Update::State {
                        state: FeedState::Synced,
                        ..
                    }
            ));
        }
        match case {
            Recovery::Opaque | Recovery::Created => {
                let fresh = if watched {
                    web_at("final", 3)
                } else {
                    deployment("shop", "new", "14")
                };
                second.send(listed_at("final", &[fresh])).unwrap();
                let objects = loop {
                    if let Update::Whole { slot, objects, .. } = sub.updates.recv().await.unwrap() {
                        assert_eq!(slot, wide);
                        break objects;
                    }
                };
                if watched {
                    assert_eq!(objects[0].data["spec"]["replicas"], 3);
                    let watch = next_call(&mut requests, ALL, Some("final")).await;
                    let next = json!({"type":"MODIFIED","object":web_at("next",4)});
                    watch.send((200, format!("{next}\n"))).unwrap();
                    assert!(
                        matches!(sub.updates.recv().await.unwrap(),Update::Applied{object,..} if object.data["spec"]["replicas"]==4)
                    );
                } else {
                    assert_eq!(names(&objects), ["new"]);
                    assert_eq!(version_of(&objects[0]), Some(14));
                }
            }
            Recovery::Refused => {
                second.send(failure(403, "Forbidden")).unwrap();
                let retry = next_call(&mut requests, SHOP, None).await;
                retry.send(listed_at("after", &[])).unwrap();
                let mut denied = false;
                loop {
                    match sub.updates.recv().await.unwrap() {
                        Update::State {
                            slot,
                            state: FeedState::Refused { .. },
                        } if slot == wide => denied = true,
                        Update::Whole { slot, objects, why } => {
                            assert!(denied);
                            assert_eq!(slot, shop);
                            assert!(objects.is_empty());
                            assert_eq!(why, Whole::Relist);
                            break;
                        }
                        _ => {}
                    }
                }
            }
            Recovery::Failed => {
                second.send(failure(400, "BadRequest")).unwrap();
                loop {
                    match sub.updates.recv().await.unwrap() {
                        Update::State {
                            slot,
                            state: FeedState::Failed { .. },
                        } if slot == wide => break,
                        Update::Whole { .. }
                        | Update::State {
                            state: FeedState::Synced,
                            ..
                        } => panic!("read failed"),
                        _ => {}
                    }
                }
            }
        }
        context.end();
    }

    /// A relist may jump straight to final without ever showing mid.
    /// The first watch must start at the fresh list's version.
    #[tokio::test]
    async fn cutover_starts_the_watch_after_the_last_opaque_namespace_snapshot() {
        tokio::time::timeout(Duration::from_secs(4), recovery(Recovery::Opaque))
            .await
            .unwrap();
    }

    /// An empty shop list cannot hide an object created before the cluster
    /// snapshot. A list-only turn must retry immediately, without a watch.
    #[tokio::test]
    async fn cutover_reloads_a_creation_after_an_empty_namespace_list() {
        tokio::time::timeout(Duration::from_secs(4), recovery(Recovery::Created))
            .await
            .unwrap();
    }

    /// A late Apply cannot restore a deleted UID. A new refusal restarts
    /// namespace reads and remembers their original reader's baseline.
    #[tokio::test]
    async fn cutover_restarts_the_fallback_after_a_second_refusal() {
        tokio::time::timeout(Duration::from_secs(4), recovery(Recovery::Refused))
            .await
            .unwrap();
    }

    /// A delete while listing is not a clean transfer either. A failed
    /// second read cannot report a synced slot or a replacement list.
    #[tokio::test]
    async fn cutover_reports_a_failed_read_without_publishing_the_overlapping_list() {
        tokio::time::timeout(Duration::from_secs(4), recovery(Recovery::Failed))
            .await
            .unwrap();
    }

    /// While a new client is listing, the previous client still serves
    /// its namespace. The next list must be free of both the early snapshot
    /// and any further writes from that client.
    #[tokio::test]
    async fn cutover_renews_after_the_previous_clients_last_namespace_change() {
        let feeds = feeds();
        let context = feeds.context_for("prod", client().await);
        let mut sub = context.join(
            &ask(Some(vec!["shop"]), Binding::Session),
            &[deployments()],
            &[],
        );
        let old = context.serving();
        let (kind, (resource, _)) = deployments();
        let wide = whole(&kind);
        let shop = SlotKey {
            kind,
            namespace: Some("shop".into()),
        };
        refuse(&old, &wide);
        list(&old, &shop, vec![web_at("old", 1)]);
        let previous = old.stops.lock()[&shop].clone();
        feeds.client_replaced("prod", Some(client().await));
        let new = context.newest();
        assert_ne!(old.id, new.id);
        let token = new.stops.lock()[&wide].clone();
        let send = |event| new.saw(&wide, &resource, event, &token);
        send(Event::Init);
        send(Event::InitApply(web_at("stale", 1)));
        drain(&mut sub);
        old.saw(
            &shop,
            &resource,
            Event::Apply(web_at("final", 3)),
            &previous,
        );
        assert!(
            matches!(drain(&mut sub).as_slice(),[Update::Applied{object,..}] if object.data["spec"]["replicas"]==3)
        );
        require_relist(send(Event::InitDone), &mut sub, &wide);
        send(Event::Init);
        old.saw(
            &shop,
            &resource,
            Event::Apply(web_at("too-late", 9)),
            &previous,
        );
        assert!(drain(&mut sub).is_empty());
        send(Event::InitApply(web_at("current", 4)));
        assert_eq!(send(Event::InitDone), AfterEvent::Continue);
        let handed = drain(&mut sub);
        assert!(handed.iter().any(|update|matches!(update,Update::Whole{slot,objects,..} if slot==&wide && objects.len()==1 && objects[0].data["spec"]["replicas"]==4)));
        assert_eq!(
            handed
                .iter()
                .filter(|event| matches!(event, Update::HandedOver))
                .count(),
            1
        );
        assert!(old.stop.is_cancelled());
        context.end();
    }

    /// A fresh refusal belongs to the new credentials. Retiring the old
    /// namespace must not retire other kinds still in use on that client.
    #[tokio::test]
    async fn cutover_renews_only_the_kind_being_transferred_and_keeps_the_new_refusal() {
        let feeds = feeds();
        let context = feeds.context_for("prod", client().await);
        let mut sub = context.join(
            &ask(Some(vec!["shop"]), Binding::Session),
            &[deployments()],
            &[],
        );
        let service = ApiResource::erase::<Service>(&());
        let other = whole(&key_of(&service));
        let mut request = ask(None, Binding::Page);
        request.kinds = vec![other.kind.clone()];
        let mut sibling = context.join(
            &request,
            &[(other.kind.clone(), (service.clone(), true))],
            &[],
        );
        let old = context.serving();
        let (kind, (resource, _)) = deployments();
        let wide = whole(&kind);
        let shop = SlotKey {
            kind,
            namespace: Some("shop".into()),
        };
        refuse(&old, &wide);
        list(&old, &shop, vec![web_at("old", 1)]);
        let previous = old.stops.lock()[&shop].clone();
        let other_stop = old.stops.lock()[&other].clone();
        feeds.client_replaced("prod", Some(client().await));
        let new = context.newest();
        let token = new.stops.lock()[&wide].clone();
        new.saw(&wide, &resource, Event::Init, &token);
        list(&old, &shop, vec![web_at("final", 3)]);
        require_relist(
            new.saw(&wide, &resource, Event::InitDone, &token),
            &mut sub,
            &wide,
        );
        new.saw(&wide, &resource, Event::Init, &token);
        new.refused(&wide, "new refusal".into(), &token);
        old.saw(
            &shop,
            &resource,
            Event::Apply(web_at("too-late", 9)),
            &previous,
        );
        let changes = drain(&mut sub);
        assert!(changes.iter().any(|update|matches!(update,Update::State{slot,state:FeedState::Refused{message}} if slot==&wide && message=="new refusal")));
        assert!(!changes
            .iter()
            .any(|update| matches!(update, Update::Applied { .. } | Update::Whole { .. })));
        assert!(new.stops.lock().contains_key(&shop));
        assert!(!other_stop.is_cancelled());
        drain(&mut sibling);
        let event=serde_json::from_value(json!({"kind":"Service","apiVersion":"v1","metadata":{"uid":"svc","name":"web","namespace":"shop"}})).unwrap();
        old.saw(&other, &service, Event::Apply(event), &other_stop);
        assert!(
            matches!(drain(&mut sibling).as_slice(),[Update::Applied{slot,..}] if slot==&other)
        );
        context.end();
    }

    /// A private `ConfigMap` list was in flight for the old client. Its
    /// response must not consume a new request for the same namespace.
    #[tokio::test]
    async fn cutover_cancels_an_old_private_list_before_the_same_slot_is_requested_again() {
        const PATH: &str = "/api/v1/namespaces/shop/configmaps";
        let feeds = feeds();
        let (before, mut original) = paused_api();
        let (after, mut renewed) = paused_api();
        let context = feeds.context_for("prod", before);
        let resource = ApiResource::erase::<ConfigMap>(&());
        let kind = key_of(&resource);
        let wide = whole(&kind);
        let shop = SlotKey {
            kind: kind.clone(),
            namespace: Some("shop".into()),
        };
        let resolved = [(kind.clone(), (resource, true))];
        let mut request = ask(Some(vec!["shop"]), Binding::Session);
        request.kinds = vec![kind];
        let _holder = context.join(&request, &resolved, &[]);
        let config = |value: &str| {
            serde_json::from_value::<DynamicObject>(json!({
            "apiVersion":"v1","kind":"ConfigMap","metadata":{"name":"config","uid":"cm","namespace":"shop","resourceVersion":value},
            "data":{"value":value}
        })).unwrap()
        };
        let old = context.serving();
        refuse(&old, &wide);
        list(&old, &shop, vec![config("before")]);
        let mut reader = context.join(&request, &resolved, &[]);
        let mut delayed =
            tokio::time::timeout(Duration::from_secs(3), next_call(&mut original, PATH, None))
                .await
                .unwrap();
        feeds.client_replaced("prod", Some(after));
        let new = context.newest();
        list(&new, &wide, vec![config("after")]);
        assert_eq!(
            recovered_list(&mut reader, &wide)[0].data["data"]["value"],
            "after"
        );
        refuse(&new, &wide);
        list(&new, &shop, vec![config("fresh")]);
        assert_eq!(
            recovered_list(&mut reader, &shop)[0].data["data"]["value"],
            "fresh"
        );
        reader.lease.rescope(None);
        let current =
            tokio::time::timeout(Duration::from_secs(3), next_call(&mut renewed, PATH, None))
                .await
                .unwrap();
        tokio::time::timeout(Duration::from_secs(2), delayed.closed())
            .await
            .expect("old private list still active");
        let response = |value: &str| {
            (200,json!({"apiVersion":"v1","kind":"ConfigMapList","metadata":{"resourceVersion":value},"items":[config(value)]}).to_string())
        };
        assert!(delayed.send(response("before")).is_err());
        current.send(response("current")).unwrap();
        let latest = tokio::time::timeout(Duration::from_secs(3), async {
            loop {
                if let Update::Whole { slot, objects, .. } = reader.updates.recv().await.unwrap() {
                    assert_eq!(slot, shop);
                    break objects;
                }
            }
        })
        .await
        .unwrap();
        assert_eq!(latest[0].data["data"]["value"], "current");
        context.end();
    }

    /// The working fallback must cover the retry, then retire before two
    /// streams start sending changes to the same object.
    #[tokio::test]
    async fn watch_again_keeps_fallbacks_until_the_cluster_list_covers_them() {
        let feeds = feeds();
        let context = feeds.context_for("prod", client().await);
        let mut sub = context.join(
            &ask(Some(vec!["shop", "ops"]), Binding::Session),
            &[deployments()],
            &[],
        );
        let (kind, (resource, _)) = deployments();
        let wide = whole(&kind);
        let shop = SlotKey {
            kind: kind.clone(),
            namespace: Some("shop".into()),
        };
        let ops = SlotKey {
            kind,
            namespace: Some("ops".into()),
        };
        let generation = context.serving();
        refuse(&generation, &wide);
        refuse(&generation, &ops);
        list(&generation, &shop, vec![deployment("shop", "web", "1")]);
        let working = generation.stops.lock().get(&shop).unwrap().clone();
        drain(&mut sub);
        sub.lease.retry_failed();
        let token = CancellationToken::new();
        generation.saw(&wide, &resource, Event::Init, &token);
        assert!(!working.is_cancelled());
        generation.saw(
            &shop,
            &resource,
            Event::Apply(deployment("shop", "web", "2")),
            &working,
        );
        assert!(drain(&mut sub)
            .iter()
            .any(|update| matches!(update,Update::Applied{slot,..} if slot==&shop)));
        generation.saw(
            &wide,
            &resource,
            Event::InitApply(deployment("shop", "web", "2")),
            &token,
        );
        let action = generation.saw(&wide, &resource, Event::InitDone, &token);
        require_relist(action, &mut sub, &wide);
        assert!(working.is_cancelled());
        let mut waiting = context.join(&ask(None, Binding::Page), &[deployments()], &[]);
        let snapshot = recovered_list(&mut waiting, &shop);
        assert_eq!(version_of(&snapshot[0]), Some(2));
        list(&generation, &wide, vec![deployment("shop", "web", "2")]);
        assert!(!generation.holds(&shop));
        assert!(!generation.holds(&ops));
        generation.refused(&shop, "late denial".into(), &working);
        assert!(generation.known_refusal(&shop).is_none());
        context.end();
    }

    fn refuse(generation: &Arc<Generation>, slot: &SlotKey) {
        let stop = generation.stops.lock().get(slot).unwrap().clone();
        generation.refused(slot, "denied".into(), &stop);
        stop.cancel();
    }

    /// Retrying a denied namespace must not restart the working sibling
    /// or allow another reader's unrelated refusal to start a new watch.
    #[tokio::test]
    async fn watch_again_keeps_a_working_namespace_and_retries_the_refused_slots() {
        let feeds = feeds();
        let context = feeds.context_for("prod", client().await);
        let mut sub = context.join(
            &ask(Some(vec!["shop", "billing"]), Binding::Session),
            &[deployments()],
            &[],
        );
        let (kind, _) = deployments();
        let wide = whole(&kind);
        let shop = SlotKey {
            kind: kind.clone(),
            namespace: Some("shop".into()),
        };
        let billing = SlotKey {
            kind: kind.clone(),
            namespace: Some("billing".into()),
        };
        let generation = context.serving();
        refuse(&generation, &wide);
        refuse(&generation, &billing);
        list(&generation, &shop, vec![deployment("shop", "web", "1")]);
        let working = generation.stops.lock().get(&shop).unwrap().clone();
        let config = ApiResource::erase::<ConfigMap>(&());
        let config_key = key_of(&config);
        let mut other_ask = ask(None, Binding::Page);
        other_ask.kinds = vec![config_key.clone()];
        let _other = context.join(&other_ask, &[(config_key.clone(), (config, true))], &[]);
        let unrelated = whole(&config_key);
        refuse(&generation, &unrelated);
        drain(&mut sub);
        sub.lease.retry_failed();
        assert!(generation.stops.lock().contains_key(&wide));
        assert!(generation.stops.lock().contains_key(&billing));
        assert!(!generation.stops.lock().contains_key(&unrelated));
        assert!(generation.known_refusal(&unrelated).is_some());
        assert!(!working.is_cancelled());
        apply(&generation, &shop, deployment("shop", "web", "2"));
        let seen = drain(&mut sub);
        assert!(!seen
            .iter()
            .any(|update| matches!(update, Update::Whole { .. })));
        assert!(seen
            .iter()
            .any(|update| matches!(update,Update::Applied{slot,..} if slot==&shop)));
        context.end();
    }

    /// A refusal after the first list must not turn the next list into a
    /// new baseline for a recorder that already knew the old objects.
    #[tokio::test]
    async fn watch_again_compares_the_recovered_list_only_for_readers_that_saw_the_original() {
        let feeds = feeds();
        let context = feeds.context_for("prod", client().await);
        let mut sub = context.join(&ask(None, Binding::Session), &[deployments()], &[]);
        let generation = context.serving();
        let slot = whole(&deployments().0);
        list(&generation, &slot, vec![deployment("shop", "old", "1")]);
        drain(&mut sub);
        refuse(&generation, &slot);
        let mut late = context.join(&ask(None, Binding::Page), &[deployments()], &[]);
        assert!(!drain(&mut late)
            .iter()
            .any(|update| matches!(update, Update::Whole { .. })));
        sub.lease.retry_failed();
        list(&generation, &slot, vec![deployment("shop", "new", "2")]);
        for (reader, expected) in [(&mut sub, Whole::Relist), (&mut late, Whole::Fresh)] {
            assert!(drain(reader).iter().any(|update| matches!(update,Update::Whole{why,objects,..} if *why==expected && names(objects)==["new"])));
        }
        context.end();
    }

    /// Watch again wakes this cluster's failed reads, without asking
    /// another cluster to retry or opening a second set of watches.
    #[tokio::test]
    async fn watch_again_wakes_only_the_failed_waits_of_its_cluster() {
        use futures::FutureExt;
        let feeds = feeds();
        let context = feeds.context_for("prod", client().await);
        let other = feeds.context_for("dev", client().await);
        let sub = context.join(&ask(None, Binding::Session), &[deployments()], &[]);
        let generation = context.serving();
        let retry = generation.retry();
        let unaffected = other.retry.notified();
        sub.lease.retry_failed();
        assert!(retry.now_or_never().is_some());
        assert!(unaffected.now_or_never().is_none());
        assert!(generation.retry().now_or_never().is_none());
        context.end();
        other.end();
    }

    /// After a break the whole set comes again, marked as a relist, so what
    /// went missing while nobody watched can be told. Fails if the relist
    /// is handed as changes, or as a first set.
    #[tokio::test]
    async fn a_relist_after_a_break_hands_the_whole_set_again() {
        let feeds = feeds();
        let context = feeds.context_for("prod", client().await);
        let mut sub = context.join(&ask(None, Binding::Session), &[deployments()], &[]);
        let generation = context.serving();
        let slot = whole(&deployments().0);
        list(
            &generation,
            &slot,
            vec![
                deployment("shop", "web", "1"),
                deployment("shop", "api", "1"),
            ],
        );
        drain(&mut sub);
        generation.failed(
            &slot,
            "connection reset".to_string(),
            &CancellationToken::new(),
        );
        let broke = drain(&mut sub);
        assert!(matches!(
            broke.as_slice(),
            [Update::State {
                state: FeedState::Blind { message: Some(message), .. },
                ..
            }] if message == "connection reset"
        ));
        list(&generation, &slot, vec![deployment("shop", "web", "2")]);
        let relisted = drain(&mut sub);
        let set = relisted.iter().find_map(|u| match u {
            Update::Whole { why, objects, .. } => Some((*why, names(objects))),
            _ => None,
        });
        assert_eq!(set, Some((Whole::Relist, vec!["web".to_string()])));
        context.end();
    }

    /// Refused across the cluster, the kind is read in each namespace a
    /// subscriber's scope names, and the refusal is told with the cluster's
    /// words. Fails if a namespace-bound reader is left with nothing.
    #[tokio::test]
    async fn a_kind_refused_across_the_cluster_is_read_in_each_namespace_asked_for() {
        let feeds = feeds();
        let context = feeds.context_for("prod", client().await);
        let mut sub = context.join(
            &ask(Some(vec!["shop", "billing"]), Binding::Page),
            &[deployments()],
            &[],
        );
        let generation = context.serving();
        let kind = deployments().0;
        SlotHost::refused(
            &generation,
            &whole(&kind),
            "deployments is forbidden".to_string(),
            &CancellationToken::new(),
        );
        for namespace in ["shop", "billing"] {
            assert!(generation.holds(&SlotKey {
                kind: kind.clone(),
                namespace: Some(namespace.to_string()),
            }));
        }
        assert!(drain(&mut sub).iter().any(|u| matches!(
            u,
            Update::State { state: FeedState::Refused { message }, .. } if message == "deployments is forbidden"
        )));
        let other = context.join(
            &ask(Some(vec!["ops"]), Binding::Page),
            &[deployments()],
            &[],
        );
        assert!(generation.holds(&SlotKey {
            kind,
            namespace: Some("ops".to_string()),
        }));
        drop(other);
        context.end();
    }

    /// A reader that joins on a namespace while the last reader of it leaves
    /// keeps it read: the leaver's fall-back read who asks for what before
    /// the joiner was there. Fails if the leaver stops the slot the joiner
    /// found held, which left the joiner registered and handed nothing of
    /// that namespace again.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_reader_joining_as_the_last_reader_of_its_namespace_leaves_keeps_it_read() {
        let feeds = feeds();
        let context = feeds.context_for("prod", client().await);
        let leaving = context.join(
            &ask(Some(vec!["billing"]), Binding::Page),
            &[deployments()],
            &[],
        );
        let staying = context.join(
            &ask(Some(vec!["shop"]), Binding::Page),
            &[deployments()],
            &[],
        );
        let generation = context.serving();
        let kind = deployments().0;
        SlotHost::refused(
            &generation,
            &whole(&kind),
            "deployments is forbidden".to_string(),
            &CancellationToken::new(),
        );
        let billing = SlotKey {
            kind: kind.clone(),
            namespace: Some("billing".to_string()),
        };
        assert!(generation.holds(&billing));

        // The leaver's drop, with a reader of billing joining in between.
        context.inner.lock().leave(|id, _| id == leaving.lease.id);
        let (hand, arrived) = std::sync::mpsc::channel();
        let mut joiner = Some((context.clone(), tokio::runtime::Handle::current()));
        let mut kept = None;
        context.fall_back_all_then(&kind, || {
            let Some((on, runtime)) = joiner.take() else {
                return;
            };
            let hand = hand.clone();
            std::thread::spawn(move || {
                let _entered = runtime.enter();
                let sub = on.join(
                    &ask(Some(vec!["billing"]), Binding::Page),
                    &[deployments()],
                    &[],
                );
                let _ = hand.send(sub);
            });
            let asked = Instant::now();
            while context.inner.lock().subscribers.len() < 2 {
                assert!(
                    asked.elapsed() < Duration::from_secs(5),
                    "the reader never joined"
                );
                std::thread::yield_now();
            }
            // Given its time to finish, where nothing holds it back.
            kept = arrived.recv_timeout(Duration::from_millis(200)).ok();
        });
        let joiner = kept.unwrap_or_else(|| {
            arrived
                .recv_timeout(Duration::from_secs(5))
                .expect("the reader joined")
        });
        assert!(
            generation.holds(&billing),
            "the joiner's namespace was stopped under it"
        );
        drop((joiner, staying, leaving));
        context.end();
    }

    /// A namespace no reader asks for any longer stops being read on its
    /// own. Fails if a reader moving through namespaces keeps a watch in
    /// each it ever looked at, which spent the shared budget in twenty moves.
    #[tokio::test]
    async fn a_namespace_no_reader_asks_for_is_let_go() {
        let feeds = feeds();
        let context = feeds.context_for("prod", client().await);
        let sub = context.join(
            &ask(Some(vec!["shop", "billing"]), Binding::Page),
            &[deployments()],
            &[],
        );
        let generation = context.serving();
        let kind = deployments().0;
        SlotHost::refused(
            &generation,
            &whole(&kind),
            "deployments is forbidden".to_string(),
            &CancellationToken::new(),
        );
        let held = |namespace: &str| {
            generation.holds(&SlotKey {
                kind: kind.clone(),
                namespace: Some(namespace.to_string()),
            })
        };
        let other = context.join(
            &ask(Some(vec!["ops"]), Binding::Page),
            &[deployments()],
            &[],
        );
        assert!(held("shop") && held("billing") && held("ops"));

        sub.lease.rescope(Some(vec!["shop".to_string()]));
        assert!(held("shop") && !held("billing") && held("ops"));
        drop(other);
        assert!(
            held("shop") && !held("ops"),
            "a reader that left kept its namespace read"
        );
        context.end();
    }

    /// A reader moved to other namespaces is handed, from the store, what is
    /// there now as a set to start from; only a real move hands anything.
    /// Fails if a namespace added to the scope reads as empty until the next
    /// break, which is what Audit said of it and why the Timeline wrote its
    /// objects as created when they changed.
    #[tokio::test]
    async fn a_reader_moved_to_other_namespaces_is_handed_what_is_there_now() {
        let feeds = feeds();
        let context = feeds.context_for("prod", client().await);
        let mut sub = context.join(
            &ask(Some(vec!["shop"]), Binding::Page),
            &[deployments()],
            &[],
        );
        let generation = context.serving();
        let slot = whole(&deployments().0);
        list(
            &generation,
            &slot,
            vec![
                deployment("shop", "web", "1"),
                deployment("payments", "api", "1"),
            ],
        );
        drain(&mut sub);
        let sets = |updates: Vec<Update>| -> Vec<(Whole, Vec<String>)> {
            updates
                .into_iter()
                .filter_map(|u| match u {
                    Update::Whole { why, objects, .. } => Some((why, names(&objects))),
                    _ => None,
                })
                .collect()
        };

        sub.lease.rescope(Some(vec!["payments".to_string()]));
        assert_eq!(
            sets(drain(&mut sub)),
            vec![(Whole::Fresh, vec!["api".to_string()])]
        );
        sub.lease.rescope(Some(vec!["payments".to_string()]));
        assert!(
            drain(&mut sub).is_empty(),
            "the same namespaces moved nothing"
        );
        sub.lease.rescope(None);
        assert_eq!(
            sets(drain(&mut sub)),
            vec![(Whole::Fresh, vec!["api".to_string(), "web".to_string()])]
        );
        apply(&generation, &slot, deployment("payments", "api", "2"));
        assert!(matches!(
            drain(&mut sub).as_slice(),
            [Update::Applied { .. }]
        ));
        context.end();
    }

    /// A kind kept as nothing has no store to hand from, so a moved reader
    /// is listed its set, said to be reading meanwhile. Fails if a moved
    /// reader of `ConfigMaps` is left with the old namespaces' set.
    #[tokio::test]
    async fn a_reader_moved_on_a_kind_kept_as_nothing_is_listed_its_new_namespaces() {
        let (client, hits) = answering(|path, _| {
            if path == "/api/v1/configmaps" {
                let item = |namespace: &str, name: &str| json!({ "metadata": { "name": name, "namespace": namespace, "uid": format!("{namespace}/{name}"), "resourceVersion": "450" } });
                let items = vec![item("shop", "app"), item("payments", "ledger")];
                (200, json!({ "apiVersion": "v1", "kind": "ConfigMapList", "metadata": { "resourceVersion": "500" }, "items": items }).to_string())
            } else {
                failure(404, "NotFound")
            }
        })
        .await;
        let feeds = feeds();
        let context = feeds.context_for("prod", client);
        let maps = (
            slot_of("", "configmaps").kind,
            (ApiResource::erase::<ConfigMap>(&()), true),
        );
        let mut ask = config_maps_of(&context);
        ask.scope = Some(vec!["shop".to_string()]);
        let mut sub = context.join(&ask, &[maps], &[]);
        let generation = context.serving();
        let slot = slot_of("", "configmaps");
        list(&generation, &slot, vec![config_map("app", "100")]);
        drain(&mut sub);

        sub.lease.rescope(Some(vec!["payments".to_string()]));
        let seen = whole_within(&mut sub).await;
        assert!(matches!(
            seen.first(),
            Some(Update::State {
                state: FeedState::Syncing,
                ..
            })
        ));
        let set = seen.iter().find_map(|u| match u {
            Update::Whole { why, objects, .. } => Some((*why, names(objects))),
            _ => None,
        });
        assert_eq!(set, Some((Whole::Fresh, vec!["ledger".to_string()])));
        assert_eq!(hits.lock().unwrap().get("/api/v1/configmaps"), Some(&1));
        context.end();
    }

    /// A kind left waiting for a watch says so at once. Fails if it reads
    /// as nothing at all until its turn, which the map drew as not installed.
    #[tokio::test]
    async fn a_kind_waiting_for_a_watch_says_it_is_queued() {
        let feeds = feeds();
        let context = feeds.context_for("prod", client().await);
        let mut sub = context.join(&ask(None, Binding::Page), &[deployments()], &[]);
        let slot = whole(&deployments().0);
        assert!(drain(&mut sub).iter().any(|u| matches!(
            u,
            Update::State { slot: at, state: FeedState::Queued } if *at == slot
        )));
        context.end();
    }

    /// A list whose next turn is long overdue says since when, as the
    /// ownership index says of the same slot. Fails if an old list reads as
    /// synced for good.
    #[tokio::test]
    async fn a_list_long_overdue_says_since_when() {
        let feeds = feeds();
        let context = feeds.context_for("prod", client().await);
        let mut sub = context.join(&ask(None, Binding::Page), &[deployments()], &[]);
        drain(&mut sub);
        let slot = whole(&deployments().0);
        let at = chrono::Utc::now()
            - chrono::Duration::from_std(LISTED_FOR + Duration::from_secs(1)).expect("a span");
        context
            .serving()
            .slots
            .lock()
            .insert(slot, SlotState::Listed { at });
        context.reap(Instant::now());
        let since = at.to_rfc3339();
        assert!(drain(&mut sub).iter().any(|u| matches!(
            u,
            Update::State { state: FeedState::Blind { since: said, .. }, .. } if *said == since
        )));
        context.end();
    }

    /// With the window on `shop`, a page draws `shop` and the timeline records
    /// the cluster, whose span says it watched the whole of it. Fails if the
    /// timeline loses a rollout in `payments` the whole-cluster watch saw, a
    /// page is handed it, or the timeline stops falling back to its window's
    /// namespaces where the cluster refuses.
    #[tokio::test]
    async fn the_timeline_is_handed_the_whole_cluster_and_a_page_its_namespaces() {
        let feeds = feeds();
        let context = feeds.context_for("prod", client().await);
        let window = Some(vec!["shop".to_string()]);
        let mut page = context.join(
            &ask(Some(vec!["shop"]), Binding::Page),
            &[deployments()],
            &[],
        );
        let mut timeline = context.join(
            &crate::timeline::follow::ask(window.clone()),
            &[deployments()],
            &[],
        );
        let generation = context.serving();
        let slot = whole(&deployments().0);
        list(
            &generation,
            &slot,
            vec![
                deployment("shop", "web", "1"),
                deployment("payments", "api", "1"),
            ],
        );
        apply(&generation, &slot, deployment("payments", "api", "2"));
        let named = |updates: Vec<Update>| -> Vec<String> {
            updates
                .iter()
                .flat_map(|update| match update {
                    Update::Whole { objects, .. } => names(objects),
                    Update::Applied { object, .. } => {
                        vec![object.metadata.name.clone().unwrap_or_default()]
                    }
                    _ => Vec::new(),
                })
                .collect()
        };
        assert_eq!(named(drain(&mut page)), ["web"]);
        assert_eq!(named(drain(&mut timeline)), ["api", "web", "api"]);
        timeline.lease.rescope(Some(vec!["ops".to_string()]));
        apply(&generation, &slot, deployment("payments", "api", "3"));
        assert_eq!(named(drain(&mut timeline)), ["api"]);

        let refusing = feeds.context_for("staging", client().await);
        let _timeline = refusing.join(&crate::timeline::follow::ask(window), &[deployments()], &[]);
        let generation = refusing.serving();
        SlotHost::refused(
            &generation,
            &whole(&deployments().0),
            "deployments is forbidden".to_string(),
            &CancellationToken::new(),
        );
        assert!(generation.holds(&SlotKey {
            kind: deployments().0,
            namespace: Some("shop".to_string()),
        }));
        context.end();
        refusing.end();
    }

    /// Reopening a page while its previous watch is stopping must leave
    /// a live subscription even when this was the context's last kind.
    #[tokio::test]
    async fn a_reader_rejoining_a_reaped_kind_keeps_its_watch() {
        for last in [false, true] {
            let feeds = Arc::new(feeds().lingering(Duration::ZERO, PAGE_IDLE, QUEUE));
            let client = client().await;
            let request = ask(None, Binding::Session);
            let first = feeds.joined("prod", client.clone(), &request);
            let context = feeds.context("prod").unwrap();
            let _other = (!last).then(|| {
                let mut other = ask(None, Binding::Session);
                other.kinds = vec![key_of(&ApiResource::erase::<Pod>(&()))];
                feeds.joined("prod", client.clone(), &other)
            });
            drop(first);
            let (start, go) = std::sync::mpsc::channel();
            let (done, joined) = std::sync::mpsc::channel();
            let source = feeds.clone();
            let reader = tokio::task::spawn_blocking(move || {
                go.recv().unwrap();
                let reader = source.joined("prod", client, &request);
                let _ = done.send(());
                reader
            });
            reap_context(&feeds.contexts, &context, || {
                start.send(()).unwrap();
                let _ = joined.recv_timeout(Duration::from_millis(100));
            });
            let mut reader = reader.await.unwrap();
            let live = feeds.context("prod").expect("the page is still subscribed");
            let slot = whole(&deployments().0);
            let generation = live.serving();
            assert!(generation.holds(&slot));
            list(&generation, &slot, vec![deployment("shop", "web", "2")]);
            assert!(drain(&mut reader).iter().any(|update| matches!(update, Update::Whole { objects, .. } if names(objects) == ["web"])));
            live.end();
        }
    }

    /// A final list can still arrive after a kind was released and before
    /// its slot was stopped. The next subscriber must wait for its own list.
    #[tokio::test]
    async fn a_reaped_watch_cannot_repopulate_the_next_subscribers_snapshot() {
        let feeds = feeds().lingering(Duration::ZERO, PAGE_IDLE, QUEUE);
        let client = client().await;
        let request = ask(None, Binding::Session);
        let old = feeds.joined("prod", client.clone(), &request);
        let mut other = ask(None, Binding::Session);
        other.kinds = vec![key_of(&ApiResource::erase::<Pod>(&()))];
        let _other = feeds.joined("prod", client.clone(), &other);
        let context = feeds.context("prod").unwrap();
        let slot = whole(&deployments().0);
        let generation = context.serving();
        drop(old);
        reap_context(&feeds.contexts, &context, || {
            list(&generation, &slot, vec![deployment("shop", "old", "1")]);
        });
        let mut next = feeds.joined("prod", client, &request);
        list(&generation, &slot, vec![deployment("shop", "new", "2")]);
        let lists: Vec<_> = drain(&mut next)
            .into_iter()
            .filter_map(|update| match update {
                Update::Whole { objects, .. } => Some(names(&objects)),
                _ => None,
            })
            .collect();
        assert_eq!(lists, [vec!["new"]]);
        context.end();
    }

    /// The old watch selected a 404 just before its stop was cancelled.
    /// Reporting it after a new join must leave the new list running.
    #[tokio::test]
    async fn a_reaped_watch_cannot_end_the_watch_that_reopened_the_kind() {
        let feeds = feeds().lingering(Duration::ZERO, PAGE_IDLE, QUEUE);
        let client = client().await;
        let request = ask(None, Binding::Session);
        let old = feeds.joined("prod", client.clone(), &request);
        let mut other = ask(None, Binding::Session);
        other.kinds = vec![key_of(&ApiResource::erase::<Pod>(&()))];
        let _other = feeds.joined("prod", client.clone(), &other);
        let context = feeds.context("prod").unwrap();
        let slot = whole(&deployments().0);
        let generation = context.serving();
        let stop = generation.stops.lock()[&slot].clone();
        drop(old);
        reap_context(&feeds.contexts, &context, || {});
        assert!(stop.is_cancelled());
        let mut next = feeds.joined("prod", client, &request);
        generation.retire(&slot.kind, &stop);
        assert!(generation.holds(&slot));
        assert!(!drain(&mut next).iter().any(|update| matches!(
            update,
            Update::State {
                state: FeedState::Unserved,
                ..
            }
        )));
        context.end();
    }

    /// A watch retiring on the old connection and a fresh discovery
    /// can both report the same kind unserved. Only one answers for B.
    #[tokio::test]
    async fn a_reaped_watch_reports_its_own_connections_unserved_answer() {
        let feeds = feeds();
        let request = ask(None, Binding::Session);
        let mut reader = feeds.joined("prod", client().await, &request);
        let context = feeds.context("prod").unwrap();
        let old = context.serving();
        drain(&mut reader);
        feeds.client_replaced("prod", Some(client().await));
        let current = context.newest();
        assert_ne!(old.connection, current.connection);
        let stop = old.stops.lock()[&whole(&deployments().0)].clone();
        old.retire(&deployments().0, &stop);
        let answer = |reader: &mut Subscription| {
            let delivery = reader.updates.deliveries.try_recv().expect("unserved");
            assert!(matches!(
                delivery.update,
                Update::State {
                    state: FeedState::Unserved,
                    ..
                }
            ));
            delivery.connection
        };
        let mut discovery = context.join(&request, &[], &request.kinds);
        assert_eq!(answer(&mut discovery), current.connection);
        assert_eq!(answer(&mut reader), old.connection);
        context.end();
    }

    fn http_routes() -> (KindKey, (ApiResource, bool)) {
        let resource = ApiResource {
            group: "gateway.networking.k8s.io".into(),
            version: "v1".into(),
            api_version: "gateway.networking.k8s.io/v1".into(),
            kind: "HTTPRoute".into(),
            plural: "httproutes".into(),
        };
        (key_of(&resource), (resource, true))
    }

    /// A namespace can return just before a sibling reports that the CRD
    /// is gone. Its cached denial must not be sent after Unserved.
    #[tokio::test]
    async fn a_cached_refusal_cannot_revive_a_kind_that_was_just_retired() {
        let feeds = feeds();
        let context = feeds.context_for("prod", client().await);
        let resolved = [http_routes()];
        let wide = whole(&resolved[0].0);
        let local = |ns: &str| SlotKey {
            kind: wide.kind.clone(),
            namespace: Some(ns.into()),
        };
        let shop = local("shop");
        let billing = local("billing");
        let mut request = ask(Some(vec!["shop", "billing"]), Binding::Session);
        request.kinds = vec![wide.kind.clone()];
        let mut reader = context.join(&request, &resolved, &[]);
        let generation = context.serving();
        refuse(&generation, &wide);
        refuse(&generation, &shop);
        generation.stop_slot(&mut generation.slots.lock(), &shop);
        assert!(generation.known_refusal(&shop).is_some());
        assert!(!generation.holds(&shop));
        drain(&mut reader);
        let billing_stop = generation.stops.lock()[&billing].clone();
        crate::ownership::slots::spawn_slot_then(
            &generation,
            shop.clone(),
            resolved[0].1 .0.clone(),
            RELIST_EVERY,
            PAGE_WITHIN,
            false,
            || generation.retire(&wide.kind, &billing_stop),
        );
        let answers = drain(&mut reader);
        assert!(
            matches!(answers.as_slice(), [Update::State { slot, state: FeedState::Unserved }] if *slot == wide),
            "answers after retirement {answers:?}"
        );
        assert!(!generation.holds(&shop));
        assert!(generation.known_refusal(&shop).is_none());
        context.end();
    }

    /// A previous fallback pass already chose shop when a later scope
    /// dropped it. Neither a real watch nor a cached denial may come back.
    #[tokio::test]
    async fn a_delayed_scope_cannot_reopen_an_unrequested_feed_namespace() {
        let mut revived = Vec::new();
        for cached in [false, true] {
            let feeds = feeds();
            let context = feeds.context_for("prod", client().await);
            let resolved = [http_routes()];
            let wide = whole(&resolved[0].0);
            let shop = SlotKey {
                kind: wide.kind.clone(),
                namespace: Some("shop".into()),
            };
            let billing = SlotKey {
                kind: wide.kind.clone(),
                namespace: Some("billing".into()),
            };
            let mut request = ask(Some(vec!["billing", "shop"]), Binding::Session);
            request.kinds = vec![wide.kind.clone()];
            let mut reader = context.join(&request, &resolved, &[]);
            let generation = context.serving();
            refuse(&generation, &wide);
            assert!(generation.holds(&shop));
            if cached {
                refuse(&generation, &shop);
            }
            reader.lease.rescope(Some(vec!["billing".into()]));
            assert!(!generation.holds(&shop));
            drain(&mut reader);
            generation.spawn(&shop, resolved[0].1 .0.clone(), false);
            assert!(generation.holds(&billing));
            if generation.holds(&shop) || !drain(&mut reader).is_empty() {
                revived.push(cached);
            }
            context.end();
        }
        assert!(revived.is_empty(), "revived feed, cached = {revived:?}");
    }

    /// A CRD removed after a namespace fallback must not become live
    /// again when a reader joins or catches up from a full queue.
    #[tokio::test]
    async fn a_retired_kind_is_unserved_for_both_late_and_lagging_readers() {
        let feeds = feeds().lingering(LINGER, PAGE_IDLE, 4);
        let context = feeds.context_for("prod", client().await);
        let resolved = [http_routes()];
        let wide = whole(&resolved[0].0);
        let shop = SlotKey {
            kind: wide.kind.clone(),
            namespace: Some("shop".into()),
        };
        let mut request = ask(Some(vec!["shop", "billing"]), Binding::Session);
        request.kinds = vec![wide.kind.clone()];
        let mut reader = context.join(&request, &resolved, &[]);
        let generation = context.serving();
        refuse(&generation, &wide);
        drain(&mut reader);
        let route = |version: &str| {
            serde_json::from_value(json!({
                "apiVersion":"gateway.networking.k8s.io/v1", "kind":"HTTPRoute",
                "metadata": {"name":"web","namespace":"shop","uid":"web","resourceVersion":version}
            }))
            .unwrap()
        };
        list(&generation, &shop, vec![route("1")]);
        assert!(drain(&mut reader).iter().any(
            |update| matches!(update, Update::Whole { objects, .. } if names(objects) == ["web"])
        ));
        for version in ["2", "3", "4", "5"] {
            apply(&generation, &shop, route(version));
        }
        let cancel = generation.stops.lock()[&shop].clone();
        generation.retire(&wide.kind, &cancel);
        assert!(cancel.is_cancelled());
        assert_eq!(drain(&mut reader).len(), 4);
        context.reap(Instant::now());
        let replayed = drain(&mut reader);
        let mut late = context.join(&request, &resolved, &[]);
        let initial = drain(&mut late);
        let unserved = |seen: &[Update]| matches!(seen, [Update::State { slot, state: FeedState::Unserved }] if *slot == wide);
        assert!(
            unserved(&initial) && unserved(&replayed),
            "late {initial:?}, replay {replayed:?}"
        );
        context.end();
    }

    /// The private list the old fallback started must never replace a
    /// later Unserved answer with a namespace's former contents.
    #[tokio::test]
    async fn a_retired_kind_cancels_the_private_namespace_list_in_flight() {
        let feeds = feeds();
        let (client, mut calls) = paused_api();
        let context = feeds.context_for("prod", client);
        let mut request = config_maps_of(&context);
        request.scope = Some(vec!["shop".into()]);
        let wide = slot_of("", "configmaps");
        let shop = SlotKey {
            kind: wide.kind.clone(),
            namespace: Some("shop".into()),
        };
        let resolved = [(
            wide.kind.clone(),
            (ApiResource::erase::<ConfigMap>(&()), true),
        )];
        let _holder = context.join(&request, &resolved, &[]);
        let generation = context.serving();
        refuse(&generation, &wide);
        list(&generation, &shop, vec![config_map("app", "1")]);
        let mut reader = context.join(&request, &resolved, &[]);
        let mut pending = tokio::time::timeout(
            Duration::from_secs(2),
            next_call(&mut calls, "/api/v1/namespaces/shop/configmaps", None),
        )
        .await
        .unwrap();
        drain(&mut reader);
        let cancel = generation.stops.lock()[&shop].clone();
        generation.retire(&wide.kind, &cancel);
        tokio::time::timeout(Duration::from_secs(2), pending.closed())
            .await
            .expect("retired list still active");
        assert!(
            matches!(drain(&mut reader).as_slice(), [Update::State { slot, state: FeedState::Unserved }] if *slot == wide)
        );
        context.end();
    }

    /// A new instance of a removed kind may allow a cluster-wide list.
    /// The old fallback's cached 403 must not prevent a new attempt.
    #[tokio::test]
    async fn a_retired_kind_gets_a_new_cluster_read_after_recreation() {
        let feeds = feeds().lingering(Duration::ZERO, PAGE_IDLE, QUEUE);
        let context = feeds.context_for("prod", client().await);
        let _other = context.join(&ask(None, Binding::Session), &[deployments()], &[]);
        let resolved = [http_routes()];
        let wide = whole(&resolved[0].0);
        let shop = SlotKey {
            kind: wide.kind.clone(),
            namespace: Some("shop".into()),
        };
        let mut request = ask(Some(vec!["shop"]), Binding::Session);
        request.kinds = vec![wide.kind.clone()];
        let first = context.join(&request, &resolved, &[]);
        let generation = context.serving();
        refuse(&generation, &wide);
        let cancel = generation.stops.lock()[&shop].clone();
        generation.retire(&wide.kind, &cancel);
        drop(first);
        assert!(!context.reap(Instant::now()));
        let _next = context.join(&request, &resolved, &[]);
        assert!(
            generation.stops.lock().contains_key(&wide),
            "previous refusal kept"
        );
        context.end();
    }

    /// Unknown optional resources still have to stop holding a span
    /// shut when the known list filled a late subscriber's entire queue.
    #[tokio::test]
    async fn a_reader_with_a_full_snapshot_gets_discoverys_unserved_answer() {
        let feeds = feeds().lingering(LINGER, PAGE_IDLE, 2);
        let context = feeds.context_for("prod", client().await);
        let _other = context.join(&ask(None, Binding::Page), &[deployments()], &[]);
        let slot = whole(&deployments().0);
        list(
            &context.serving(),
            &slot,
            vec![deployment("shop", "web", "1")],
        );
        let missing = ["httproutes", "grpcroutes", "gateways"].map(|plural| KindKey {
            group: "gateway.networking.k8s.io".into(),
            plural: plural.into(),
        });
        let mut request = ask(None, Binding::Session);
        request.kinds.extend(missing.iter().cloned());
        let mut reader = context.join(&request, &[deployments()], &missing);
        let mut seen = drain(&mut reader);
        for _ in 0..3 {
            context.reap(Instant::now());
            seen.extend(drain(&mut reader));
        }
        assert!(seen
            .iter()
            .any(|u| matches!(u, Update::Whole { objects, .. } if names(objects) == ["web"])));
        for kind in missing {
            assert!(seen.iter().any(|u| matches!(u, Update::State { slot, state: FeedState::Unserved } if slot.kind == kind)));
        }
        context.end();
    }

    /// A generation can lose its final kind when a page leaves, with
    /// nobody remaining to complete another cutover for that kind.
    #[tokio::test]
    async fn cutover_finishes_when_the_previous_clients_last_kind_is_reaped() {
        let feeds = feeds().lingering(Duration::ZERO, PAGE_IDLE, QUEUE);
        let context = feeds.context_for("prod", client().await);
        let mut reading = context.join(&ask(None, Binding::Session), &[deployments()], &[]);
        let pod = ApiResource::erase::<Pod>(&());
        let mut page = ask(None, Binding::Page);
        page.kinds = vec![key_of(&pod)];
        let leaving = context.join(&page, &[(key_of(&pod), (pod, true))], &[]);
        let old = context.serving();
        feeds.client_replaced("prod", Some(client().await));
        let current = context.newest();
        list(
            &current,
            &whole(&deployments().0),
            vec![deployment("shop", "web", "2")],
        );
        assert!(!old.stop.is_cancelled());
        drain(&mut reading);
        drop(leaving);
        assert!(!context.reap(Instant::now()));
        assert!(old.stop.is_cancelled());
        assert_eq!(context.serving().id(), current.id());
        assert!(drain(&mut reading)
            .iter()
            .any(|update| matches!(update, Update::HandedOver)));
        context.end();
    }

    /// If C finishes before B, B can never serve another kind or keep
    /// consuming a watch slot after A has been retired.
    #[tokio::test]
    async fn cutover_retires_a_middle_client_overtaken_by_the_newest() {
        let feeds = feeds();
        let context = feeds.context_for("prod", client().await);
        let mut sub = context.join(&ask(None, Binding::Session), &[deployments()], &[]);
        let slot = whole(&deployments().0);
        list(
            &context.serving(),
            &slot,
            vec![deployment("shop", "old", "1")],
        );
        feeds.client_replaced("prod", Some(client().await));
        let middle = context.newest();
        feeds.client_replaced("prod", Some(client().await));
        let latest = context.newest();
        drain(&mut sub);
        list(&latest, &slot, vec![deployment("shop", "current", "3")]);
        list(&middle, &slot, vec![deployment("shop", "middle", "2")]);
        assert!(middle.stop.is_cancelled());
        assert_eq!(context.serving().id(), latest.id());
        let received = drain(&mut sub);
        assert!(received
            .iter()
            .any(|update| matches!(update, Update::HandedOver)));
        let lists: Vec<_> = received
            .iter()
            .filter_map(|u| match u {
                Update::Whole { objects, .. } => Some(names(objects)),
                _ => None,
            })
            .collect();
        assert_eq!(lists, [vec!["current"]]);
        context.end();
    }

    /// A renewed client reads every kind again; the old one serves until the
    /// new one has listed, then the new set is handed over with no gap.
    /// Fails if a change on the old client is lost before the hand-over, or
    /// one on it is still handed after.
    #[tokio::test]
    async fn a_renewed_client_takes_over_once_synced_with_no_gap() {
        let feeds = feeds();
        let context = feeds.context_for("prod", client().await);
        let mut sub = context.join(&ask(None, Binding::Session), &[deployments()], &[]);
        let old = context.serving();
        let slot = whole(&deployments().0);
        list(&old, &slot, vec![deployment("shop", "web", "1")]);
        drain(&mut sub);

        feeds.client_replaced("prod", Some(client().await));
        let new = context.newest();
        assert_ne!(new.id(), old.id());
        assert!(new.holds(&slot));
        apply(&old, &slot, deployment("shop", "api", "1"));
        assert!(matches!(
            drain(&mut sub).as_slice(),
            [Update::Applied { .. }]
        ));

        list(
            &new,
            &slot,
            vec![
                deployment("shop", "web", "1"),
                deployment("shop", "api", "1"),
            ],
        );
        let handed = drain(&mut sub);
        let set = handed.iter().find_map(|u| match u {
            Update::Whole {
                why: Whole::Handover,
                objects,
                ..
            } => Some(names(objects)),
            _ => None,
        });
        assert_eq!(set, Some(vec!["api".to_string(), "web".to_string()]));
        assert!(handed.iter().any(|u| matches!(u, Update::HandedOver)));
        assert!(old.stop.is_cancelled());

        apply(&old, &slot, deployment("shop", "late", "1"));
        assert!(drain(&mut sub).is_empty(), "the old client still speaks");
        context.end();
    }

    /// A disconnect ends every subscription. Fails if a reader keeps waiting
    /// on a cluster no client reads.
    #[tokio::test]
    async fn a_disconnect_ends_every_subscription() {
        let feeds = feeds();
        let context = feeds.context_for("prod", client().await);
        let mut sub = context.join(&ask(None, Binding::Session), &[deployments()], &[]);
        drain(&mut sub);
        feeds.client_replaced("prod", None);
        let ended = tokio::time::timeout(Duration::from_secs(2), sub.updates.recv()).await;
        assert!(matches!(ended, Ok(None)), "{ended:?}");
        assert!(feeds.context("prod").is_none());
    }

    /// A page can expire before its owner drops its lease. The session
    /// keeps the kind, but no longer needs the page's namespace.
    #[tokio::test]
    async fn a_lost_reader_on_timeout_releases_its_own_namespace() {
        lose_reader(false).await;
    }

    /// The receiver can close while its lease is still held by another
    /// task. Its last watch must end even when that lease never drops.
    #[tokio::test]
    async fn a_lost_reader_on_channel_close_releases_its_own_namespace() {
        lose_reader(true).await;
    }

    async fn lose_reader(closed: bool) {
        let feeds = feeds();
        let context = feeds.context_for("prod", client().await);
        let _session = context.join(
            &ask(Some(vec!["billing"]), Binding::Session),
            &[deployments()],
            &[],
        );
        let page = context.join(
            &ask(Some(vec!["shop"]), Binding::Page),
            &[deployments()],
            &[],
        );
        let generation = context.serving();
        let wide = whole(&deployments().0);
        let local = |ns: &str| SlotKey {
            kind: wide.kind.clone(),
            namespace: Some(ns.into()),
        };
        let shop = local("shop");
        let billing = local("billing");
        refuse(&generation, &wide);
        let stopped = generation.stops.lock()[&shop].clone();
        let held = generation.stops.lock()[&billing].clone();
        if closed {
            drop(page.updates);
            generation.failed(&shop, "gone".into(), &stopped);
            tokio::time::timeout(Duration::from_secs(2), stopped.cancelled())
                .await
                .expect("closed reader released");
        } else {
            assert!(!context.reap(Instant::now() + PAGE_IDLE + Duration::from_secs(1)));
        }
        assert!(
            stopped.is_cancelled() && !generation.holds(&shop),
            "shop still watched"
        );
        assert!(!held.is_cancelled() && generation.holds(&billing));
        drop(page.lease);
        assert!(generation.holds(&billing));
        context.end();
    }

    /// The last subscriber leaving lets the kind linger, then stops its
    /// watch; a page nobody touches is let go. Fails if a watch outlives
    /// every reader, or a page-bound one is kept for good.
    #[tokio::test]
    async fn the_last_reader_leaving_stops_the_watch_after_the_linger() {
        let feeds = feeds().lingering(Duration::ZERO, Duration::ZERO, QUEUE);
        let context = feeds.context_for("prod", client().await);
        let session = context.join(&ask(None, Binding::Session), &[deployments()], &[]);
        let page = context.join(&ask(None, Binding::Page), &[deployments()], &[]);
        let generation = context.serving();
        let slot = whole(&deployments().0);
        assert!(!context.reap(Instant::now()));
        assert!(
            generation.holds(&slot),
            "a session-bound reader still follows it"
        );
        drop(session);
        context.reap(Instant::now());
        assert!(context.reap(Instant::now()));
        assert!(!generation.holds(&slot));
        drop(page);
        context.end();
    }

    /// A reader that falls behind is handed its slot's state and whole set
    /// once there is room, not left holding half of the changes; a set it
    /// never received comes as its first. Fails if a watch that broke while
    /// it was behind still reads as synced, or if its first set comes as a
    /// relist, which the Timeline compared with nothing and wrote every
    /// object as created.
    #[tokio::test]
    async fn a_reader_that_falls_behind_is_handed_the_whole_set_again() {
        let feeds = feeds().lingering(LINGER, PAGE_IDLE, 2);
        let context = feeds.context_for("prod", client().await);
        let mut sub = context.join(&ask(None, Binding::Session), &[deployments()], &[]);
        let generation = context.serving();
        let slot = whole(&deployments().0);
        list(&generation, &slot, vec![deployment("shop", "web", "1")]);
        for n in 0..5 {
            apply(
                &generation,
                &slot,
                deployment("shop", &format!("burst-{n}"), "1"),
            );
        }
        let first = drain(&mut sub);
        assert!(
            !first.iter().any(|u| matches!(u, Update::Whole { .. })),
            "the queue held the first set: {first:?}"
        );
        generation.failed(
            &slot,
            "connection reset".to_string(),
            &CancellationToken::new(),
        );
        let caught_up = drain(&mut sub);
        assert!(
            matches!(
                caught_up.as_slice(),
                [
                    Update::State {
                        state: FeedState::Blind { .. },
                        ..
                    },
                    Update::Whole {
                        why: Whole::Fresh,
                        ..
                    }
                ]
            ),
            "{caught_up:?}"
        );
        let Update::Whole { objects, .. } = &caught_up[1] else {
            unreachable!()
        };
        assert_eq!(objects.len(), 6);
        apply(&generation, &slot, deployment("shop", "after", "1"));
        assert!(matches!(
            drain(&mut sub).as_slice(),
            [Update::Applied { .. }]
        ));
        context.end();
    }

    /// A reader too far behind for every slot to fit its queue at once is
    /// caught up a slot at a time as it reads. Fails if catching up waits
    /// for room for every slot together, which a reader of more slots than
    /// half its queue never has, and it is then handed nothing again.
    #[tokio::test]
    async fn a_reader_of_more_slots_than_its_queue_holds_is_caught_up_a_slot_at_a_time() {
        let feeds = feeds().lingering(LINGER, PAGE_IDLE, 4);
        let context = feeds.context_for("prod", client().await);
        let mut sub = context.join(
            &ask(Some(vec!["a", "b", "c"]), Binding::Session),
            &[deployments()],
            &[],
        );
        let generation = context.serving();
        let kind = deployments().0;
        SlotHost::refused(
            &generation,
            &whole(&kind),
            "forbidden".to_string(),
            &CancellationToken::new(),
        );
        let slot = |namespace: &str| SlotKey {
            kind: kind.clone(),
            namespace: Some(namespace.to_string()),
        };
        for namespace in ["a", "b", "c"] {
            list(
                &generation,
                &slot(namespace),
                vec![deployment(namespace, "web", "1")],
            );
        }
        let mut sets = BTreeSet::new();
        for version in 2..30 {
            for update in drain(&mut sub) {
                if let Update::Whole { slot, .. } = update {
                    sets.insert(slot.namespace);
                }
            }
            if sets.len() == 3 {
                break;
            }
            apply(
                &generation,
                &slot("a"),
                deployment("a", "web", &version.to_string()),
            );
        }
        assert_eq!(sets.len(), 3, "sets handed: {sets:?}");
        context.end();
    }

    /// A reader that read its queue empty after falling behind waited for
    /// the next change to be handed the slots it was behind on, and a quiet
    /// cluster sends none. Fails if a reader's slots are not all handed with
    /// nothing changing after it fell behind.
    #[tokio::test]
    async fn a_reader_caught_up_on_a_quiet_cluster_is_handed_every_slot() {
        let feeds = feeds().lingering(LINGER, PAGE_IDLE, 4);
        let context = feeds.context_for("prod", client().await);
        let mut sub = context.join(
            &ask(Some(vec!["a", "b", "c"]), Binding::Session),
            &[deployments()],
            &[],
        );
        let generation = context.serving();
        let kind = deployments().0;
        SlotHost::refused(
            &generation,
            &whole(&kind),
            "forbidden".to_string(),
            &CancellationToken::new(),
        );
        let slot = |namespace: &str| SlotKey {
            kind: kind.clone(),
            namespace: Some(namespace.to_string()),
        };
        for namespace in ["a", "b", "c"] {
            list(
                &generation,
                &slot(namespace),
                vec![deployment(namespace, "web", "1")],
            );
        }
        let mut sets = BTreeSet::new();
        for _ in 0..10 {
            for update in drain(&mut sub) {
                if let Update::Whole { slot, .. } = update {
                    sets.insert(slot.namespace);
                }
            }
            if sets.len() == 3 {
                break;
            }
            context.reap(Instant::now());
        }
        assert_eq!(sets.len(), 3, "sets handed: {sets:?}");
        context.end();
    }

    /// A reader whose queue stayed full had every slot it was behind on
    /// unpacked on every change, only to be dropped for want of room, while
    /// the context's lock was held. Fails if a full queue unpacks a store.
    #[tokio::test]
    async fn a_reader_with_no_room_has_no_store_unpacked_for_it() {
        let feeds = feeds().lingering(LINGER, PAGE_IDLE, 2);
        let context = feeds.context_for("prod", client().await);
        let _sub = context.join(&ask(None, Binding::Session), &[deployments()], &[]);
        let generation = context.serving();
        let slot = whole(&deployments().0);
        list(&generation, &slot, vec![deployment("shop", "web", "1")]);
        for n in 0..3 {
            apply(
                &generation,
                &slot,
                deployment("shop", &format!("burst-{n}"), "1"),
            );
        }
        let before = UNPACKED.with(std::cell::Cell::get);
        for n in 0..5 {
            apply(
                &generation,
                &slot,
                deployment("shop", &format!("more-{n}"), "1"),
            );
        }
        assert_eq!(UNPACKED.with(std::cell::Cell::get), before);
        context.end();
    }

    /// Helm keeps each release whole in a Secret, megabytes apiece, and its
    /// history is read elsewhere. Fails if Secrets are watched with them.
    #[tokio::test]
    async fn secrets_are_watched_without_helm_releases() {
        let feeds = feeds();
        let context = feeds.context_for("prod", client().await);
        let generation = context.serving();
        let secrets = SlotKey {
            kind: KindKey {
                group: String::new(),
                plural: "secrets".to_string(),
            },
            namespace: None,
        };
        let narrowed = generation.narrowed(&secrets, watcher::Config::default());
        assert_eq!(
            narrowed.field_selector.as_deref(),
            Some("type!=helm.sh/release.v1")
        );
        let other = generation.narrowed(&whole(&deployments().0), watcher::Config::default());
        assert_eq!(other.field_selector, None);
        context.end();
    }

    /// Heap bytes a JSON tree holds, as the `BTreeMap` serde keeps an object
    /// in: each entry's key and value plus a node's share, each array's
    /// slots, each string's buffer.
    fn heap_bytes(value: &serde_json::Value) -> usize {
        use serde_json::Value;
        let slot = std::mem::size_of::<Value>();
        let entry = std::mem::size_of::<String>() + slot;
        match value {
            Value::String(text) => text.capacity(),
            Value::Array(items) => {
                items.capacity() * slot + items.iter().map(heap_bytes).sum::<usize>()
            }
            Value::Object(map) => map
                .iter()
                .map(|(key, value)| entry * 3 / 2 + key.capacity() + heap_bytes(value))
                .sum(),
            _ => 0,
        }
    }

    /// What the store of one slot holds, in heap bytes and as JSON.
    fn resident(context: &ContextFeeds, slot: &SlotKey) -> (usize, usize) {
        let inner = context.inner.lock();
        inner
            .stores
            .iter()
            .filter(|((_, held), _)| held == slot)
            .flat_map(|(_, store)| store.objects.iter())
            .map(|(uid, text)| {
                let entry = std::mem::size_of::<String>() + std::mem::size_of::<Box<str>>();
                (entry * 2 + uid.capacity() + text.len(), text.len())
            })
            .fold((0, 0), |(heap, json), (h, j)| (heap + h, json + j))
    }

    fn hex(n: usize, width: usize) -> String {
        format!("{n:0width$x}")
    }

    /// A pod as a Deployment stamps it out on a real cluster: two
    /// containers with env, probes and mounts, the projected token volume,
    /// five conditions and two container statuses.
    pub(crate) fn realistic_pod(n: usize) -> serde_json::Value {
        let mut env: Vec<serde_json::Value> = (0..8)
            .map(|e| json!({ "name": format!("SETTING_{e}"), "value": format!("value-for-setting-{e}-of-the-web-app") }))
            .collect();
        env.extend([
            json!({ "name": "DB_PASSWORD", "valueFrom": { "secretKeyRef": { "name": "web-db", "key": "password" } } }),
            json!({ "name": "FEATURE", "valueFrom": { "configMapKeyRef": { "name": "web-flags", "key": "feature", "optional": true } } }),
            json!({ "name": "POD_IP", "valueFrom": { "fieldRef": { "apiVersion": "v1", "fieldPath": "status.podIP" } } }),
        ]);
        let probe = json!({ "httpGet": { "path": "/healthz", "port": 8080, "scheme": "HTTP" },
            "timeoutSeconds": 1, "periodSeconds": 10, "successThreshold": 1, "failureThreshold": 3 });
        let container = |name: &str| {
            json!({
                "name": name, "image": format!("registry.example.com/team/{name}:1.4.2"),
                "ports": [{ "name": "http", "containerPort": 8080, "protocol": "TCP" }],
                "env": env, "envFrom": [{ "configMapRef": { "name": "web-env" } }],
                "args": ["--config=/etc/web/config.yaml", "--log-level=info"],
                "resources": { "requests": { "cpu": "100m", "memory": "128Mi" }, "limits": { "memory": "256Mi" } },
                "volumeMounts": [{ "name": "config", "mountPath": "/etc/web", "mountPropagation": "None" },
                    { "name": "kube-api-access-x2k9p", "readOnly": true, "mountPath": "/var/run/secrets/kubernetes.io/serviceaccount" }],
                "livenessProbe": probe, "readinessProbe": probe,
                "terminationMessagePath": "/dev/termination-log", "terminationMessagePolicy": "File",
                "imagePullPolicy": "IfNotPresent",
                "securityContext": { "allowPrivilegeEscalation": false, "runAsNonRoot": true, "capabilities": { "drop": ["ALL"] } }
            })
        };
        let condition = |kind: &str| json!({ "type": kind, "status": "True", "lastProbeTime": null, "lastTransitionTime": "2026-11-01T10:00:05Z" });
        let status = |name: &str| {
            json!({
                "name": name, "state": { "running": { "startedAt": "2026-11-01T10:00:03Z" } }, "lastState": {},
                "ready": true, "restartCount": 0, "image": format!("registry.example.com/team/{name}:1.4.2"),
                "imageID": format!("registry.example.com/team/{name}@sha256:{}", hex(n, 64)),
                "containerID": format!("containerd://{}", hex(n + 1, 64)), "started": true
            })
        };
        json!({
            "apiVersion": "v1", "kind": "Pod",
            "metadata": {
                "name": format!("web-7d9f8c6b5d-{n:05}"), "generateName": "web-7d9f8c6b5d-",
                "namespace": format!("team-{}", n % 50), "uid": format!("{}-pod", hex(n, 24)),
                "resourceVersion": format!("{}", 100_000 + n), "creationTimestamp": "2026-11-01T10:00:00Z",
                "labels": { "app": "web", "pod-template-hash": "7d9f8c6b5d", "app.kubernetes.io/name": "web",
                    "app.kubernetes.io/instance": "web", "app.kubernetes.io/version": "1.4.2" },
                "annotations": { "kubectl.kubernetes.io/restartedAt": "2026-11-01T10:00:00Z",
                    "prometheus.io/scrape": "true", "prometheus.io/port": "9090" },
                "ownerReferences": [{ "apiVersion": "apps/v1", "kind": "ReplicaSet", "name": "web-7d9f8c6b5d",
                    "uid": hex(n, 32), "controller": true, "blockOwnerDeletion": true }]
            },
            "spec": {
                "volumes": [
                    { "name": "config", "configMap": { "name": "web-config", "defaultMode": 420 } },
                    { "name": "kube-api-access-x2k9p", "projected": { "defaultMode": 420, "sources": [
                        { "serviceAccountToken": { "expirationSeconds": 3607, "path": "token" } },
                        { "configMap": { "name": "kube-root-ca.crt", "items": [{ "key": "ca.crt", "path": "ca.crt" }] } },
                        { "downwardAPI": { "items": [{ "path": "namespace", "fieldRef": { "apiVersion": "v1", "fieldPath": "metadata.namespace" } }] } }
                    ] } }
                ],
                "containers": [container("web"), container("proxy")],
                "restartPolicy": "Always", "terminationGracePeriodSeconds": 30, "dnsPolicy": "ClusterFirst",
                "serviceAccountName": "web", "serviceAccount": "web", "nodeName": format!("node-{}", n % 20),
                "securityContext": {}, "schedulerName": "default-scheduler",
                "tolerations": [
                    { "key": "node.kubernetes.io/not-ready", "operator": "Exists", "effect": "NoExecute", "tolerationSeconds": 300 },
                    { "key": "node.kubernetes.io/unreachable", "operator": "Exists", "effect": "NoExecute", "tolerationSeconds": 300 }
                ],
                "priority": 0, "enableServiceLinks": true, "preemptionPolicy": "PreemptLowerPriority"
            },
            "status": {
                "phase": "Running",
                "conditions": [condition("PodReadyToStartContainers"), condition("Initialized"), condition("Ready"),
                    condition("ContainersReady"), condition("PodScheduled")],
                "hostIP": "10.0.0.2", "hostIPs": [{ "ip": "10.0.0.2" }],
                "podIP": format!("10.244.{}.{}", n / 250 % 250, n % 250), "podIPs": [{ "ip": "10.244.0.5" }],
                "startTime": "2026-11-01T10:00:00Z",
                "containerStatuses": [status("web"), status("proxy")], "qosClass": "Burstable"
            }
        })
    }

    /// A `ConfigMap` of an app's settings, about a kilobyte and a half.
    fn realistic_config_map(n: usize) -> serde_json::Value {
        json!({ "apiVersion": "v1", "kind": "ConfigMap",
            "metadata": { "name": format!("settings-{n:05}"), "namespace": format!("team-{}", n % 50),
                "uid": format!("{}-cm", hex(n, 24)), "resourceVersion": format!("{}", 200_000 + n),
                "creationTimestamp": "2026-11-01T10:00:00Z", "labels": { "app": "web" } },
            "data": { "config.yaml": "x: 1\n".repeat(200), "feature-flags": "on,".repeat(100) } })
    }

    /// A Secret with three keys, about two kilobytes, built at run time.
    fn realistic_secret(n: usize) -> serde_json::Value {
        let value = "QUJD".repeat(160);
        json!({ "apiVersion": "v1", "kind": "Secret", "type": "Opaque",
            "metadata": { "name": format!("credentials-{n:05}"), "namespace": format!("team-{}", n % 50),
                "uid": format!("{}-s", hex(n, 24)), "resourceVersion": format!("{}", 300_000 + n),
                "creationTimestamp": "2026-11-01T10:00:00Z" },
            "data": { "one": value, "two": value, "three": value } })
    }

    fn slot_of(group: &str, plural: &str) -> SlotKey {
        SlotKey {
            kind: KindKey {
                group: group.to_string(),
                plural: plural.to_string(),
            },
            namespace: None,
        }
    }

    /// Lists `objects` on a slot whatever its kind.
    fn list_values(
        generation: &Generation,
        slot: &SlotKey,
        objects: impl Iterator<Item = serde_json::Value>,
    ) {
        let resource = deployments().1 .0;
        let stop = CancellationToken::new();
        generation.saw(slot, &resource, Event::Init, &stop);
        for object in objects {
            generation.saw(
                slot,
                &resource,
                Event::InitApply(serde_json::from_value(object).unwrap()),
                &stop,
            );
        }
        generation.saw(slot, &resource, Event::InitDone, &stop);
    }

    /// What the layer keeps of 10 000 pods, `ConfigMaps` and Secrets, beside
    /// what keeping each whole would cost. Fails if a `ConfigMap` or a Secret
    /// is kept between changes, or a pod is kept with what nobody reads.
    /// Run with `--nocapture` for the numbers.
    #[tokio::test]
    async fn ten_thousand_pods_config_maps_and_secrets_keep_what_readers_need() {
        let feeds = feeds();
        let context = feeds.context_for("prod", client().await);
        let _reader = context.join(
            &Ask {
                kinds: vec![
                    slot_of("", "pods").kind,
                    slot_of("", "configmaps").kind,
                    slot_of("", "secrets").kind,
                ],
                scope: None,
                narrow: true,
                binding: Binding::Session,
            },
            &[
                (
                    slot_of("", "pods").kind,
                    (ApiResource::erase::<Pod>(&()), true),
                ),
                (
                    slot_of("", "configmaps").kind,
                    (ApiResource::erase::<ConfigMap>(&()), true),
                ),
                (
                    slot_of("", "secrets").kind,
                    (ApiResource::erase::<Secret>(&()), true),
                ),
            ],
            &[],
        );
        let generation = context.serving();
        let mut report = Vec::new();
        for (slot, build) in [
            (
                slot_of("", "pods"),
                realistic_pod as fn(usize) -> serde_json::Value,
            ),
            (slot_of("", "configmaps"), realistic_config_map),
            (slot_of("", "secrets"), realistic_secret),
        ] {
            let whole: usize = (0..10_000)
                .map(|n| heap_bytes(&build(n)) + std::mem::size_of::<DynamicObject>())
                .sum();
            let whole_json: usize = (0..10_000).map(|n| build(n).to_string().len()).sum();
            list_values(&generation, &slot, (0..10_000).map(build));
            let (heap, json) = resident(&context, &slot);
            report.push(format!(
                "{}: {} MiB whole ({} MiB as JSON), {} MiB kept ({} MiB as JSON)",
                slot.kind.plural,
                whole >> 20,
                whole_json >> 20,
                heap >> 20,
                json >> 20
            ));
            eprintln!("{}", report.last().unwrap());
            match slot.kind.plural.as_str() {
                "pods" => {
                    assert!(heap * 4 < whole, "pods kept as trees");
                    assert!(
                        json * 5 < whole_json * 3,
                        "a pod kept with what nobody reads"
                    );
                }
                _ => assert_eq!(heap, 0, "{} kept between changes", slot.kind.plural),
            }
        }
        eprintln!("feeds, 10 000 each: {}", report.join("; "));
        context.end();
    }

    /// A pod is cut at arrival to what readers read, and readers are handed
    /// the cut copy. Fails if env, probes or mounts are kept, or if what a
    /// map draws from (owners, labels, node, images, ports, status) is lost.
    #[tokio::test]
    async fn a_pod_is_cut_at_arrival_to_what_readers_read() {
        let feeds = feeds();
        let context = feeds.context_for("prod", client().await);
        let pods = slot_of("", "pods");
        let mut sub = context.join(
            &Ask {
                kinds: vec![pods.kind.clone()],
                scope: None,
                narrow: true,
                binding: Binding::Session,
            },
            &[(pods.kind.clone(), (ApiResource::erase::<Pod>(&()), true))],
            &[],
        );
        list_values(&context.serving(), &pods, std::iter::once(realistic_pod(7)));
        let handed = drain(&mut sub)
            .into_iter()
            .find_map(|u| match u {
                Update::Whole { objects, .. } => objects.into_iter().next(),
                _ => None,
            })
            .expect("the pod is handed over");
        let container = &handed.data["spec"]["containers"][0];
        assert!(container.get("livenessProbe").is_none() && container.get("args").is_none());
        assert_eq!(
            container["env"],
            json!([
                { "name": "DB_PASSWORD", "valueFrom": { "secretKeyRef": { "name": "web-db", "key": "password" } } },
                { "name": "FEATURE", "valueFrom": { "configMapKeyRef": { "name": "web-flags", "key": "feature", "optional": true } } },
            ])
        );
        assert_eq!(
            container["envFrom"],
            json!([{ "configMapRef": { "name": "web-env" } }])
        );
        assert_eq!(
            container["volumeMounts"][0],
            json!({ "name": "config", "mountPath": "/etc/web" })
        );
        assert_eq!(container["image"], "registry.example.com/team/web:1.4.2");
        assert_eq!(container["ports"][0]["containerPort"], 8080);
        assert_eq!(handed.data["spec"]["nodeName"], "node-7");
        assert_eq!(handed.data["status"]["phase"], "Running");
        assert!(handed.data["status"]["containerStatuses"][0]
            .get("imageID")
            .is_none());
        assert_eq!(
            handed.metadata.owner_references.as_ref().map(Vec::len),
            Some(1)
        );
        assert_eq!(
            handed.metadata.labels.as_ref().map(|l| l["app"].as_str()),
            Some("web")
        );
        context.end();
    }

    /// What a pod reads from a `ConfigMap` or a `Secret` survives the trim as a
    /// reference, on containers and init containers alike, and no literal
    /// value does; an ephemeral container keeps none of it. Would break if a
    /// pod owned by a custom resource lost the edges the map draws from its
    /// environment, or a literal came back with them.
    #[test]
    fn a_trimmed_pod_keeps_the_references_its_containers_read_and_no_literal() {
        let literal = format!("lit-{}", "eral");
        let mut pod: DynamicObject = serde_json::from_value(json!({
            "apiVersion": "v1", "kind": "Pod", "metadata": { "name": "cart-0", "namespace": "shop" },
            "spec": {
                "initContainers": [{ "name": "migrate", "image": "cart:1",
                    "envFrom": [{ "secretRef": { "name": "cart-env" }, "prefix": "DB_" }],
                    "env": [{ "name": "MODE", "value": literal }] }],
                "containers": [{ "name": "cart", "image": "cart:1",
                    "env": [{ "name": "TOKEN", "valueFrom": { "secretKeyRef": { "name": "cart-api", "key": "token" } } },
                            { "name": "LIMIT", "valueFrom": { "resourceFieldRef": { "resource": "limits.memory" } } }],
                    "volumeMounts": [{ "name": "data", "mountPath": "/data", "subPath": "cart", "readOnly": true,
                                       "subPathExpr": "$(POD)" }] }],
                "ephemeralContainers": [{ "name": "debug", "image": "busybox",
                    "envFrom": [{ "secretRef": { "name": "cart-env" } }],
                    "volumeMounts": [{ "name": "data", "mountPath": "/data" }] }]
            }
        }))
        .unwrap();

        trim_pod(&mut pod);

        let spec = &pod.data["spec"];
        assert_eq!(
            spec["initContainers"][0]["envFrom"],
            json!([{ "secretRef": { "name": "cart-env" }, "prefix": "DB_" }])
        );
        assert!(spec["initContainers"][0].get("env").is_none());
        assert_eq!(
            spec["containers"][0]["env"],
            json!([{ "name": "TOKEN", "valueFrom": { "secretKeyRef": { "name": "cart-api", "key": "token" } } }])
        );
        assert_eq!(
            spec["containers"][0]["volumeMounts"],
            json!([{ "name": "data", "mountPath": "/data", "subPath": "cart", "readOnly": true }])
        );
        let debug = &spec["ephemeralContainers"][0];
        assert!(debug.get("envFrom").is_none() && debug.get("volumeMounts").is_none());
        assert!(!pod.data.to_string().contains(&literal));
    }

    fn config_map_list(at: &str, names: &[&str]) -> String {
        let items: Vec<serde_json::Value> = names
            .iter()
            .map(|name| json!({ "metadata": { "name": name, "namespace": "shop", "uid": format!("shop/{name}"), "resourceVersion": "450" }, "data": { "k": "v" } }))
            .collect();
        json!({ "apiVersion": "v1", "kind": "ConfigMapList", "metadata": { "resourceVersion": at }, "items": items }).to_string()
    }

    fn config_map(name: &str, version: &str) -> DynamicObject {
        serde_json::from_value(json!({ "apiVersion": "v1", "kind": "ConfigMap",
            "metadata": { "name": name, "namespace": "shop", "uid": format!("shop/{name}"), "resourceVersion": version } }))
        .unwrap()
    }

    fn config_maps_of(context: &Arc<ContextFeeds>) -> Ask {
        let _ = context;
        Ask {
            kinds: vec![slot_of("", "configmaps").kind],
            scope: None,
            narrow: true,
            binding: Binding::Session,
        }
    }

    async fn whole_within(sub: &mut Subscription) -> Vec<Update> {
        let mut seen = Vec::new();
        let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
        while let Ok(Some(update)) = tokio::time::timeout_at(deadline, sub.updates.recv()).await {
            let done = matches!(update, Update::Whole { .. });
            seen.push(update);
            if done {
                break;
            }
        }
        while let Ok(update) = sub.updates.try_recv() {
            seen.push(update);
        }
        seen
    }

    /// A scope change can require a private list while the queue is
    /// full. The new namespace is still listing until that list answers.
    #[tokio::test]
    async fn a_reader_with_a_full_queue_still_learns_its_private_list_is_pending() {
        let feeds = feeds().lingering(LINGER, PAGE_IDLE, 4);
        let context = feeds.context_for("prod", client().await);
        let slot = slot_of("", "configmaps");
        let maps = (
            slot.kind.clone(),
            (ApiResource::erase::<ConfigMap>(&()), true),
        );
        let mut reader = context.join(&config_maps_of(&context), &[maps], &[]);
        let generation = context.serving();
        list(&generation, &slot, vec![config_map("app", "1")]);
        assert!(drain(&mut reader)
            .iter()
            .any(|u| matches!(u, Update::Whole { .. })));
        for version in ["2", "3", "4", "5"] {
            apply(&generation, &slot, config_map("app", version));
        }
        reader.lease.rescope(Some(vec!["payments".into()]));
        let mut seen = drain(&mut reader);
        context.reap(Instant::now());
        seen.extend(drain(&mut reader));
        assert!(
            seen.iter().any(|u| matches!(
                u,
                Update::State {
                    state: FeedState::Syncing,
                    ..
                }
            )),
            "private list never reported as pending"
        );
        context.end();
    }

    /// A `ConfigMap` is kept by nobody between changes, so a reader joining
    /// late is served its set by one list, not the store and not a second
    /// watch; a change that came while the list was out is handed after it
    /// only where it is newer than the list. Fails if the late reader waits
    /// for good, is handed nothing, or is handed a change the list already held.
    #[tokio::test]
    async fn a_late_reader_of_a_kind_kept_as_nothing_is_served_by_one_list() {
        let (client, hits) = answering(|path, _| {
            if path == "/api/v1/configmaps" {
                (200, config_map_list("500", &["app", "db"]))
            } else {
                failure(404, "NotFound")
            }
        })
        .await;
        let feeds = feeds();
        let context = feeds.context_for("prod", client);
        let maps = (
            slot_of("", "configmaps").kind,
            (ApiResource::erase::<ConfigMap>(&()), true),
        );
        let mut first = context.join(&config_maps_of(&context), std::slice::from_ref(&maps), &[]);
        let generation = context.serving();
        let slot = slot_of("", "configmaps");
        list(&generation, &slot, vec![config_map("app", "100")]);
        drain(&mut first);
        assert_eq!(resident(&context, &slot).0, 0);

        let mut late = context.join(&config_maps_of(&context), &[maps], &[]);
        apply(&generation, &slot, config_map("db", "400"));
        apply(&generation, &slot, config_map("cache", "600"));
        let seen = whole_within(&mut late).await;
        let set = seen.iter().find_map(|u| match u {
            Update::Whole {
                why: Whole::Fresh,
                objects,
                ..
            } => Some(names(objects)),
            _ => None,
        });
        assert_eq!(set, Some(vec!["app".to_string(), "db".to_string()]));
        let after: Vec<String> = seen
            .iter()
            .filter_map(|u| match u {
                Update::Applied { object, .. } => object.metadata.name.clone(),
                _ => None,
            })
            .collect();
        assert_eq!(after, vec!["cache".to_string()]);
        assert_eq!(hits.lock().unwrap().get("/api/v1/configmaps"), Some(&1));
        assert_eq!(
            generation.stops.lock().len(),
            1,
            "a second watch was opened"
        );
        context.end();
    }

    /// A change that waited on a reader's own list is handed only within its
    /// namespaces, as the list is. Fails if a `ConfigMap` edited elsewhere
    /// during the list reaches it, which the Timeline wrote as created.
    #[tokio::test]
    async fn a_change_that_waited_on_a_list_is_handed_only_within_the_readers_namespaces() {
        let (client, _) = answering(|path, _| {
            if path == "/api/v1/configmaps" {
                (200, config_map_list("500", &["app"]))
            } else {
                failure(404, "NotFound")
            }
        })
        .await;
        let feeds = feeds();
        let context = feeds.context_for("prod", client);
        let maps = (
            slot_of("", "configmaps").kind,
            (ApiResource::erase::<ConfigMap>(&()), true),
        );
        let mut first = context.join(&config_maps_of(&context), std::slice::from_ref(&maps), &[]);
        let generation = context.serving();
        let slot = slot_of("", "configmaps");
        list(&generation, &slot, vec![config_map("app", "100")]);
        drain(&mut first);

        let mut ask = config_maps_of(&context);
        ask.scope = Some(vec!["shop".to_string()]);
        let mut late = context.join(&ask, &[maps], &[]);
        let elsewhere: DynamicObject = serde_json::from_value(json!({ "apiVersion": "v1", "kind": "ConfigMap",
            "metadata": { "name": "ledger", "namespace": "payments", "uid": "payments/ledger", "resourceVersion": "600" } }))
        .unwrap();
        apply(&generation, &slot, elsewhere.clone());
        let resource = ApiResource::erase::<ConfigMap>(&());
        generation.saw(
            &slot,
            &resource,
            Event::Delete(elsewhere),
            &CancellationToken::new(),
        );
        apply(&generation, &slot, config_map("cache", "700"));
        let seen = whole_within(&mut late).await;
        let changed: Vec<String> = seen
            .iter()
            .filter_map(|u| match u {
                Update::Applied { object, .. } | Update::Deleted { object, .. } => {
                    object.metadata.name.clone()
                }
                _ => None,
            })
            .collect();
        assert_eq!(changed, vec!["cache".to_string()]);
        context.end();
    }

    /// An API server whose `ConfigMap` list sends its head, half its body,
    /// and nothing more.
    async fn stalled_body() -> Client {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
            .await
            .expect("bind");
        let url = format!("http://{}", listener.local_addr().expect("addr"));
        tokio::spawn(async move {
            while let Ok((mut socket, _)) = listener.accept().await {
                tokio::spawn(async move {
                    let mut buf = vec![0u8; 8192];
                    let _ = socket.read(&mut buf).await;
                    let body = config_map_list("500", &["app", "db"]);
                    let head = format!(
                        "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n",
                        body.len()
                    );
                    let _ = socket.write_all(head.as_bytes()).await;
                    let _ = socket.write_all(&body.as_bytes()[..body.len() / 2]).await;
                    tokio::time::sleep(Duration::from_mins(10)).await;
                });
            }
        });
        Client::try_from(kube::Config::new(url.parse().expect("url"))).expect("client")
    }

    /// A reader's own list whose body stalls is given up within the page's
    /// deadline: the reader is told it failed, and the changes that waited
    /// on it are let go for the next list to hold. Fails if it reads as
    /// listing for good while those changes pile up.
    #[tokio::test]
    async fn a_readers_own_list_whose_body_stalls_reads_as_failed() {
        let feeds = feeds().listing_within(Duration::from_millis(200));
        let context = feeds.context_for("prod", stalled_body().await);
        let maps = (
            slot_of("", "configmaps").kind,
            (ApiResource::erase::<ConfigMap>(&()), true),
        );
        let mut first = context.join(&config_maps_of(&context), std::slice::from_ref(&maps), &[]);
        let generation = context.serving();
        let slot = slot_of("", "configmaps");
        list(&generation, &slot, vec![config_map("app", "100")]);
        drain(&mut first);

        let mut late = context.join(&config_maps_of(&context), &[maps], &[]);
        apply(&generation, &slot, config_map("db", "400"));
        let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
        let mut failed = false;
        while let Ok(Some(update)) = tokio::time::timeout_at(deadline, late.updates.recv()).await {
            if matches!(
                update,
                Update::State {
                    state: FeedState::Failed { .. },
                    ..
                }
            ) {
                failed = true;
                break;
            }
        }
        assert!(failed, "the reader was never told its list failed");
        let waiting: Vec<usize> = context
            .inner
            .lock()
            .subscribers
            .values()
            .filter_map(|sub| sub.pending.get(&slot).map(|list| list.buffered.len()))
            .collect();
        assert_eq!(waiting, vec![0], "what waited on the list is held");
        context.end();
    }

    /// A reader behind on a kept kind and on one kept as nothing, its queue
    /// too full to be handed the first: the reaper's catch-up reached the
    /// second once the queue was read, asked for its list, and nothing ran
    /// it. Fails if the set kept as nothing is not handed with no change
    /// arriving after the reader fell behind.
    #[tokio::test]
    async fn a_reader_behind_on_a_kind_kept_as_nothing_is_listed_again_on_a_quiet_cluster() {
        let (client, _) = answering(|path, _| {
            if path == "/api/v1/secrets" {
                let items = json!([{ "metadata": { "name": "tls", "namespace": "shop", "uid": "shop/tls", "resourceVersion": "450" } }]);
                (200, json!({ "apiVersion": "v1", "kind": "SecretList", "metadata": { "resourceVersion": "900" }, "items": items }).to_string())
            } else {
                failure(404, "NotFound")
            }
        })
        .await;
        let feeds = feeds().lingering(LINGER, PAGE_IDLE, 4);
        let context = feeds.context_for("prod", client);
        let pods = slot_of("", "pods");
        let secrets = slot_of("", "secrets");
        let mut sub = context.join(
            &Ask {
                kinds: vec![pods.kind.clone(), secrets.kind.clone()],
                scope: None,
                narrow: true,
                binding: Binding::Session,
            },
            &[
                (pods.kind.clone(), (ApiResource::erase::<Pod>(&()), true)),
                (
                    secrets.kind.clone(),
                    (ApiResource::erase::<Secret>(&()), true),
                ),
            ],
            &[],
        );
        let generation = context.serving();
        list(&generation, &pods, vec![config_map("web", "100")]);
        list(&generation, &secrets, vec![]);
        for n in 0..6 {
            apply(&generation, &pods, config_map(&format!("burst-{n}"), "200"));
        }
        drain(&mut sub);
        context.reap(Instant::now());
        let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
        let mut handed = None;
        while let Ok(Some(update)) = tokio::time::timeout_at(deadline, sub.updates.recv()).await {
            if let Update::Whole { slot, objects, .. } = update {
                if slot == secrets {
                    handed = Some(names(&objects));
                    break;
                }
            }
        }
        assert_eq!(handed, Some(vec!["tls".to_string()]));
        context.end();
    }

    /// A reader of a kind kept as nothing that falls behind is listed its
    /// set again, there being no store to resend it from.
    #[tokio::test]
    async fn a_reader_that_falls_behind_on_a_kind_kept_as_nothing_is_listed_again() {
        let (client, _) = answering(|path, _| {
            if path == "/api/v1/configmaps" {
                (200, config_map_list("900", &["app", "db", "cache"]))
            } else {
                failure(404, "NotFound")
            }
        })
        .await;
        let feeds = feeds().lingering(LINGER, PAGE_IDLE, 2);
        let context = feeds.context_for("prod", client);
        let maps = (
            slot_of("", "configmaps").kind,
            (ApiResource::erase::<ConfigMap>(&()), true),
        );
        let mut sub = context.join(&config_maps_of(&context), &[maps], &[]);
        let generation = context.serving();
        let slot = slot_of("", "configmaps");
        list(&generation, &slot, vec![config_map("app", "100")]);
        for n in 0..5 {
            apply(&generation, &slot, config_map(&format!("burst-{n}"), "200"));
        }
        drain(&mut sub);
        apply(&generation, &slot, config_map("after", "300"));
        let seen = whole_within(&mut sub).await;
        let set = seen.iter().find_map(|u| match u {
            Update::Whole { objects, .. } => Some(names(objects)),
            _ => None,
        });
        assert_eq!(
            set,
            Some(vec![
                "app".to_string(),
                "cache".to_string(),
                "db".to_string()
            ])
        );
        context.end();
    }
}
