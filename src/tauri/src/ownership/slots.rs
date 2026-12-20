//! One metadata-only watch per kind, or per kind and namespace where the
//! cluster refused the kind across it. With no watch free a kind is read by
//! that watch's list alone, a turn at a time, until one is.

use std::collections::BTreeMap;
use std::sync::Arc;
use std::time::{Duration, Instant};

use futures::StreamExt;
use kube::api::{Api, DynamicObject};
use kube::core::PartialObjectMeta;
use kube::discovery::ApiResource;
use kube::runtime::watcher::{self, Event};
use parking_lot::Mutex;
use tokio::sync::Semaphore;
use tokio_util::sync::CancellationToken;
use tracing::Level;

use super::graph::{Node, OwnerLink, SlotKey};
use super::{ClusterIndex, News, Sight, SlotState, RELIST_EVERY, TURN_PAUSE};
use crate::error::watch_failure;
use crate::watch::backoff_for;

/// Just under the five minutes an API server allows a watch.
const WATCH_TIMEOUT_SECS: u32 = 290;
const PAGE_SIZE: u32 = 500;

/// How long one page of a list may take, body included. The client's own
/// deadline ends at the response head, so a body that stalled part-way kept
/// its kind listing, and the turn it was listed on, for good.
pub(crate) const PAGE_WITHIN: Duration = crate::client::READ_DEADLINE;

type Meta = PartialObjectMeta<DynamicObject>;

pub(super) fn spawn(index: &Arc<ClusterIndex>, slot: SlotKey, resource: ApiResource) {
    spawn_relisting(index, slot, resource, RELIST_EVERY, PAGE_WITHIN);
}

/// The wait between turns and the deadline of a page are parameters so a test
/// can use ones it can wait out.
fn spawn_relisting(
    index: &Arc<ClusterIndex>,
    slot: SlotKey,
    resource: ApiResource,
    relist_every: Duration,
    page_within: Duration,
) {
    spawn_slot(index, slot, resource, relist_every, page_within, false);
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum AfterEvent {
    Continue,
    Relist,
}

/// Where one kind's watch writes, and what it shares with every other.
///
/// The ownership index is one host, holding metadata; Audit is another,
/// holding whole objects. Both draw on the same watches and turns, so a
/// screen that adds a host does not add to what the process holds open.
pub(crate) trait SlotHost: Send + Sync + 'static {
    type Object: kube::Resource
        + Clone
        + serde::de::DeserializeOwned
        + std::fmt::Debug
        + Send
        + 'static;

    fn api(&self, slot: &SlotKey, resource: &ApiResource) -> Api<Self::Object>;
    /// What the list and watch of `slot` are narrowed by, beyond the page size
    /// and the timeout every slot shares.
    fn narrowed(&self, _slot: &SlotKey, config: watcher::Config) -> watcher::Config {
        config
    }
    /// The host's own stop, which every slot's is a child of.
    fn stop(&self) -> &CancellationToken;
    fn watches(&self) -> &Arc<Semaphore>;
    fn turns(&self) -> &Arc<Semaphore>;
    fn retry(&self) -> impl std::future::Future<Output = ()> + Send {
        std::future::pending()
    }
    fn slots(&self) -> &Mutex<BTreeMap<SlotKey, SlotState>>;
    /// Recheck the plan under the same lock that reserves or removes a slot.
    fn begin_slot(
        &self,
        slot: &SlotKey,
        resource: &ApiResource,
        slots: &BTreeMap<SlotKey, SlotState>,
        retry: bool,
    ) -> bool;
    fn stops(&self) -> &Mutex<BTreeMap<SlotKey, CancellationToken>>;
    /// What this connection was refused here before, not asked again.
    fn known_refusal(&self, slot: &SlotKey) -> Option<String>;
    fn told_refused(&self, slot: &SlotKey) {
        told_refused(slot);
    }
    fn saw(
        &self,
        slot: &SlotKey,
        resource: &ApiResource,
        event: Event<Self::Object>,
        stop: &CancellationToken,
    ) -> AfterEvent;
    fn listed(&self, slot: &SlotKey, stop: &CancellationToken);
    fn failed(&self, slot: &SlotKey, message: String, stop: &CancellationToken);
    fn refused(self: &Arc<Self>, slot: &SlotKey, message: String, stop: &CancellationToken);
    fn retire(&self, kind: &super::KindKey, stop: &CancellationToken);
}

pub(crate) fn spawn_slot<H: SlotHost>(
    index: &Arc<H>,
    slot: SlotKey,
    resource: ApiResource,
    relist_every: Duration,
    page_within: Duration,
    retry: bool,
) {
    spawn_slot_then(
        index,
        slot,
        resource,
        relist_every,
        page_within,
        retry,
        || {},
    );
}

pub(crate) fn spawn_slot_then<H: SlotHost>(
    index: &Arc<H>,
    slot: SlotKey,
    resource: ApiResource,
    relist_every: Duration,
    page_within: Duration,
    retry: bool,
    before_cached: impl FnOnce(),
) {
    let stop = index.stop().child_token();
    let mut watch;
    {
        let mut slots = index.slots().lock();
        if stop.is_cancelled() || !index.begin_slot(&slot, &resource, &slots, retry) {
            return;
        }
        let cached = index.known_refusal(&slot);
        let mut stops = index.stops().lock();
        if stops.contains_key(&slot) {
            return;
        }
        stops.insert(slot.clone(), stop.clone());
        if let Some(message) = cached {
            // A namespace can leave or the kind disappear before publication.
            // Reserve the same cancellable slot a network read would own.
            slots.insert(slot.clone(), SlotState::Syncing);
            drop(stops);
            drop(slots);
            before_cached();
            index.refused(&slot, message, &stop);
            return;
        }
        watch = index.watches().clone().try_acquire_owned().ok();
        let state = if watch.is_some() {
            SlotState::Syncing
        } else {
            SlotState::Queued
        };
        slots.insert(slot.clone(), state);
    }
    let index = index.clone();
    tokio::spawn(async move {
        let api = index.api(&slot, &resource);
        let config = index.narrowed(
            &slot,
            watcher::Config::default()
                .page_size(PAGE_SIZE)
                .timeout(WATCH_TIMEOUT_SECS),
        );
        let mut failures = Streak::default();
        // After a failure the kind is listed afresh: kube's resumed watch says
        // nothing when it succeeds, so the slot stayed stale for good.
        'list: loop {
            // A watch held for life left every kind past the ceiling unread
            // for good: without one, the kind takes a turn at being listed.
            let turn = if watch.is_some() {
                None
            } else {
                tokio::select! {
                    biased;
                    () = stop.cancelled() => break,
                    Ok(freed) = index.watches().clone().acquire_owned() => {
                        watch = Some(freed);
                        None
                    }
                    Ok(turn) = index.turns().clone().acquire_owned() => Some(turn),
                    else => break,
                }
            };
            let wait = {
                let stream = watcher::watcher(api.clone(), config.clone());
                futures::pin_mut!(stream);
                // Until the list is whole each step is a page; after it, a
                // watch that may say nothing for minutes.
                let mut listing = true;
                loop {
                    let next = tokio::select! {
                        biased;
                        () = stop.cancelled() => break 'list,
                        next = stream.next() => next,
                        () = tokio::time::sleep(page_within), if listing => {
                            let after_secs = page_within.as_secs();
                            let late = crate::error::Error::ReadDeadline { after_secs };
                            index.failed(&slot, late.said(), &stop);
                            break failures.failed(Instant::now());
                        }
                    };
                    match next {
                        Some(Ok(event)) => {
                            let listed = matches!(event, Event::InitDone);
                            if index.saw(&slot, &resource, event, &stop) == AfterEvent::Relist {
                                continue 'list;
                            }
                            if listed {
                                listing = false;
                                failures.live(Instant::now());
                            }
                            // The stream's next step opens the watch.
                            if listed && watch.is_none() {
                                index.listed(&slot, &stop);
                                break relist_every;
                            }
                        }
                        Some(Err(error)) => {
                            let message = watch_failure(&error);
                            if refused(&error) {
                                index.told_refused(&slot);
                                index.refused(&slot, message, &stop);
                                break 'list;
                            }
                            if gone(&error) {
                                index.retire(&slot.kind, &stop);
                                break 'list;
                            }
                            index.failed(&slot, message, &stop);
                            break failures.failed(Instant::now());
                        }
                        None => break 'list,
                    }
                }
            };
            let retry = index.retry();
            if turn.is_some() {
                tokio::select! {
                    biased;
                    () = stop.cancelled() => break,
                    () = tokio::time::sleep(TURN_PAUSE) => {}
                }
            }
            drop(turn);
            tokio::select! {
                biased;
                () = stop.cancelled() => break,
                Ok(freed) = index.watches().clone().acquire_owned(), if watch.is_none() => {
                    watch = Some(freed);
                }
                () = retry, if failures.live_since.is_none() => {}
                () = tokio::time::sleep(wait) => {}
            }
        }
    });
}

/// How long a watch stays live before its next failure waits from the
/// first rung again; kube's own ramp tops out here too.
const STEADY: Duration = Duration::from_secs(30);

/// Failures in a row, for the wait before listing again. A list that
/// answers is not a recovery: one whose watch then fails at once would
/// list again every second, for ever.
#[derive(Debug, Default)]
struct Streak {
    errors: u32,
    live_since: Option<Instant>,
}

impl Streak {
    fn live(&mut self, now: Instant) {
        self.live_since = Some(now);
    }

    fn failed(&mut self, now: Instant) -> Duration {
        if self
            .live_since
            .take()
            .is_some_and(|since| now.duration_since(since) >= STEADY)
        {
            self.errors = 0;
        }
        self.errors += 1;
        backoff_for(self.errors)
    }
}

/// A kind refused across the cluster warns once per connection, since a
/// refusal is kept and never asked again; its namespaces add nothing above debug.
pub(super) fn refusal_level(slot: &SlotKey) -> Level {
    if slot.namespace.is_none() {
        Level::WARN
    } else {
        Level::DEBUG
    }
}

fn told_refused(slot: &SlotKey) {
    let (group, plural) = (&slot.kind.group, &slot.kind.plural);
    let namespace = slot.namespace.as_deref().unwrap_or_default();
    if refusal_level(slot) == Level::WARN {
        tracing::warn!(group, plural, "ownership index: refused across the cluster");
    } else {
        tracing::debug!(
            group,
            plural,
            namespace,
            "ownership index: refused in the namespace"
        );
    }
}

fn refused(error: &watcher::Error) -> bool {
    use watcher::Error as Watch;
    match error {
        Watch::InitialListFailed(e) | Watch::WatchStartFailed(e) | Watch::WatchFailed(e) => {
            matches!(e, kube::Error::Api(status) if status.code == 403 || status.reason == "Forbidden")
        }
        Watch::WatchError(status) => status.code == 403,
        Watch::NoResourceVersion => false,
    }
}

/// The cluster no longer serves the kind: its CRD was deleted.
fn gone(error: &watcher::Error) -> bool {
    use watcher::Error as Watch;
    matches!(
        error,
        Watch::InitialListFailed(kube::Error::Api(status))
            | Watch::WatchStartFailed(kube::Error::Api(status)) if status.code == 404
    )
}

fn node_of(meta: &Meta, resource: &ApiResource) -> Option<(String, Node)> {
    let metadata = &meta.metadata;
    let uid = metadata.uid.clone()?;
    let owners = metadata
        .owner_references
        .iter()
        .flatten()
        .map(|reference| OwnerLink {
            uid: reference.uid.clone(),
            controller: reference.controller.unwrap_or(false),
        })
        .collect();
    Some((
        uid,
        Node {
            key: super::KindKey {
                group: resource.group.clone(),
                plural: resource.plural.clone(),
            },
            kind: resource.kind.clone(),
            version: resource.version.clone(),
            name: metadata.name.clone().unwrap_or_default(),
            namespace: metadata.namespace.clone(),
            owners,
            generation: metadata.generation,
        },
    ))
}

impl SlotHost for ClusterIndex {
    type Object = Meta;

    fn api(&self, slot: &SlotKey, resource: &ApiResource) -> Api<Meta> {
        match &slot.namespace {
            Some(namespace) => Api::namespaced_with(self.client.clone(), namespace, resource),
            None => Api::all_with(self.client.clone(), resource),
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
        _retry: bool,
    ) -> bool {
        let watched = self.watched.lock();
        let Some(kind) = watched.get(&slot.kind) else {
            return false;
        };
        if kind.resource.version != resource.version {
            return false;
        }
        let Some(namespace) = &slot.namespace else {
            return true;
        };
        let wide = SlotKey {
            kind: slot.kind.clone(),
            namespace: None,
        };
        kind.namespaced
            && !slots.contains_key(slot)
            && matches!(slots.get(&wide), Some(SlotState::Refused { .. }))
            && self.scope.lock().contains(namespace)
    }

    fn stops(&self) -> &Mutex<BTreeMap<SlotKey, CancellationToken>> {
        &self.stops
    }

    fn known_refusal(&self, slot: &SlotKey) -> Option<String> {
        self.refusals.lock().get(slot).cloned()
    }

    fn saw(
        &self,
        slot: &SlotKey,
        resource: &ApiResource,
        event: Event<Meta>,
        stop: &CancellationToken,
    ) -> AfterEvent {
        ClusterIndex::saw(self, slot, resource, event, stop);
        AfterEvent::Continue
    }

    fn listed(&self, slot: &SlotKey, stop: &CancellationToken) {
        ClusterIndex::listed(self, slot, stop);
    }

    fn failed(&self, slot: &SlotKey, message: String, stop: &CancellationToken) {
        ClusterIndex::failed(self, slot, message, stop);
    }

    fn refused(self: &Arc<Self>, slot: &SlotKey, message: String, stop: &CancellationToken) {
        ClusterIndex::refused(self, slot, message, stop);
    }

    fn retire(&self, kind: &super::KindKey, stop: &CancellationToken) {
        ClusterIndex::retire(self, kind, stop);
    }
}

impl ClusterIndex {
    /// Every write a watch makes checks its stop under the slots' lock, which
    /// is the lock a namespace leaving the scope drops the slot under.
    fn saw(
        &self,
        slot: &SlotKey,
        resource: &ApiResource,
        event: Event<Meta>,
        stop: &CancellationToken,
    ) {
        let mut slots = self.slots.lock();
        if stop.is_cancelled() {
            return;
        }
        let mut graph = self.graph.write();
        let listing = matches!(event, Event::InitApply(_));
        match event {
            // The marker comes before a list that may still fail: what a
            // broken watch held stays stale until the list has answered.
            Event::Init => {
                graph.relist(slot);
                if !matches!(
                    slots.get(slot),
                    Some(SlotState::Stale { .. } | SlotState::Listed { .. })
                ) {
                    slots.insert(slot.clone(), SlotState::Syncing);
                    self.tell(News::State {
                        slot: slot.clone(),
                        state: SlotState::Syncing,
                    });
                }
            }
            Event::InitApply(meta) | Event::Apply(meta) => {
                let sight = match (listing, slots.get(slot)) {
                    (false, _) => Sight::Watched,
                    (true, Some(SlotState::Stale { .. } | SlotState::Listed { .. })) => {
                        Sight::Relist
                    }
                    (true, _) => Sight::First,
                };
                if let Some((uid, node)) = node_of(&meta, resource) {
                    self.tell(News::Seen {
                        uid: uid.clone(),
                        node: node.clone(),
                        sight,
                    });
                    graph.apply(slot, uid, node);
                }
            }
            Event::InitDone => {
                for uid in graph.listed(slot) {
                    self.tell(News::Gone {
                        uid,
                        relisted: true,
                    });
                }
                slots.insert(slot.clone(), SlotState::Live);
                self.tell(News::State {
                    slot: slot.clone(),
                    state: SlotState::Live,
                });
            }
            Event::Delete(meta) => {
                if let Some(uid) = meta.metadata.uid.as_deref() {
                    self.tell(News::Gone {
                        uid: uid.to_string(),
                        relisted: false,
                    });
                    graph.delete(slot, uid);
                }
            }
        }
    }

    /// A list with no watch behind it has answered: what the slot holds is
    /// from now, until its next turn.
    fn listed(&self, slot: &SlotKey, stop: &CancellationToken) {
        let mut slots = self.slots.lock();
        if !stop.is_cancelled() {
            let at = chrono::Utc::now();
            slots.insert(slot.clone(), SlotState::Listed { at });
            self.tell(News::State {
                slot: slot.clone(),
                state: SlotState::Listed { at },
            });
        }
    }

    /// A kind the cluster stopped serving holds nothing and is no longer one
    /// of the kinds: it is neither read nor named as not read.
    fn retire(&self, kind: &super::KindKey, stop: &CancellationToken) {
        let mut slots = self.slots.lock();
        if stop.is_cancelled() {
            return;
        }
        self.tell(News::Retired { kind: kind.clone() });
        self.watched.lock().remove(kind);
        self.refusals.lock().retain(|slot, _| &slot.kind != kind);
        let mut stops = self.stops.lock();
        let mut graph = self.graph.write();
        slots.retain(|slot, _| {
            if slot.kind != *kind {
                return true;
            }
            if let Some(stop) = stops.remove(slot) {
                stop.cancel();
            }
            let uids = graph.drop_slot(slot);
            self.tell(News::Dropped {
                slot: slot.clone(),
                uids,
            });
            false
        });
    }

    /// A live watch that breaks keeps what it held, marked as of now, and a
    /// list as of when it answered; one that never listed has nothing to keep.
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
            _ => SlotState::Failed { message },
        };
        self.tell(News::State {
            slot: slot.clone(),
            state: next.clone(),
        });
        slots.insert(slot.clone(), next);
    }

    /// Nothing more will be read here. Across the cluster, the window's
    /// namespaces are tried instead.
    fn refused(self: &Arc<Self>, slot: &SlotKey, message: String, stop: &CancellationToken) {
        {
            let mut slots = self.slots.lock();
            if stop.is_cancelled() {
                return;
            }
            self.refusals.lock().insert(slot.clone(), message.clone());
            self.stops.lock().remove(slot);
            let uids = self.graph.write().drop_slot(slot);
            self.tell(News::Dropped {
                slot: slot.clone(),
                uids,
            });
            self.tell(News::State {
                slot: slot.clone(),
                state: SlotState::Refused {
                    message: message.clone(),
                },
            });
            slots.insert(slot.clone(), SlotState::Refused { message });
        }
        if slot.namespace.is_none() {
            let namespaces = self.scope.lock().clone();
            self.fall_back(&slot.kind, &namespaces);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::client::served::test_server::{answering, failure};
    use crate::ownership::{KindKey, SearchName};

    /// A list that answers and a watch that fails at once is not a
    /// recovery. Fails if a list starts the wait over, which listed every
    /// kind again every second for as long as its watch kept failing.
    #[test]
    fn a_watch_that_fails_right_after_its_list_waits_longer_each_time() {
        let start = Instant::now();
        let mut streak = Streak::default();
        let waits: Vec<Duration> = (0..4u64)
            .map(|n| {
                streak.live(start + Duration::from_secs(n * 10));
                streak.failed(start + Duration::from_secs(n * 10 + 1))
            })
            .collect();
        assert_eq!(waits, [1, 2, 4, 8].map(Duration::from_secs));
    }

    /// A watch that served for a while and broke once is one failure, not
    /// the next of every failure since the index started.
    #[test]
    fn a_watch_that_stayed_live_waits_from_the_first_rung() {
        let start = Instant::now();
        let mut streak = Streak::default();
        for _ in 0..5 {
            streak.failed(start);
        }
        streak.live(start);
        assert_eq!(streak.failed(start + STEADY), Duration::from_secs(1));
    }

    /// A watch's last event can land while its namespace leaves the scope;
    /// written after, it put back a slot nothing would stop again. Fails if
    /// a watch whose stop was taken writes anything.
    #[tokio::test]
    async fn a_watch_stopped_by_the_scope_writes_nothing_more() {
        let (client, _) = answering(|_, _| (404, "{}".to_string())).await;
        let index = ClusterIndex::holding(client, &[]);
        let slot = SlotKey {
            kind: KindKey {
                group: String::new(),
                plural: "pods".to_string(),
            },
            namespace: Some("web".to_string()),
        };
        let resource = ApiResource::erase::<k8s_openapi::api::core::v1::Pod>(&());
        let stop = CancellationToken::new();
        stop.cancel();

        let written = || std::mem::take(&mut *index.slots.lock()).len();
        index.saw(&slot, &resource, Event::InitDone, &stop);
        let listed = written();
        index.failed(&slot, "reset".to_string(), &stop);
        let failed = written();
        index.refused(&slot, "forbidden".to_string(), &stop);
        let refused = written();
        index.listed(&slot, &stop);
        let dated = written();

        assert_eq!((listed, failed, refused, dated), (0, 0, 0, 0));
        assert_eq!(index.known_refusal(&slot), None);
    }

    /// An old fallback can be ready to start just after a later
    /// rescope removed the namespace, with or without a cached denial.
    #[tokio::test]
    async fn a_delayed_scope_cannot_start_a_metadata_watch_after_its_namespace_left() {
        let mut revived = Vec::new();
        for cached in [false, true] {
            let (client, _) = answering(|_, _| failure(403, "Forbidden")).await;
            let (wide, _) = pods();
            let index = ClusterIndex::holding(client, &[("Pod", wide.kind.clone())]);
            let shop = SlotKey {
                kind: wide.kind.clone(),
                namespace: Some("shop".into()),
            };
            let billing = SlotKey {
                kind: wide.kind.clone(),
                namespace: Some("billing".into()),
            };
            let cancel = CancellationToken::new();
            index.rescope(Some(vec!["shop".into(), "billing".into()]));
            index.refused(&wide, "forbidden".into(), &cancel);
            assert!(index.slots.lock().contains_key(&shop));
            if cached {
                index.refused(&shop, "forbidden".into(), &cancel);
            }
            index.rescope(Some(vec!["billing".into()]));
            assert!(!index.slots.lock().contains_key(&shop));
            index.fall_back(&wide.kind, &["shop".into()].into());
            assert!(index.slots.lock().contains_key(&billing));
            if index.slots.lock().contains_key(&shop) {
                revived.push(cached);
            }
            index.stop.cancel();
        }
        assert!(revived.is_empty(), "revived metadata, cached = {revived:?}");
    }

    /// A pass that captured the resource before a 404 cannot reserve
    /// new slots for the retired kind.
    #[tokio::test]
    async fn a_delayed_scope_cannot_start_a_retired_metadata_kind() {
        let (client, _) = answering(|_, _| failure(404, "NotFound")).await;
        let (wide, resource) = pods();
        let index = ClusterIndex::holding(client, &[("Pod", wide.kind.clone())]);
        let shop = SlotKey {
            kind: wide.kind.clone(),
            namespace: Some("shop".into()),
        };
        let cancel = CancellationToken::new();
        index.rescope(Some(vec!["shop".into()]));
        index.refused(&wide, "forbidden".into(), &cancel);
        index.retire(&wide.kind, &cancel);
        spawn(&index, shop, resource);
        assert!(
            index.slots.lock().is_empty(),
            "retired metadata kind reopened"
        );
        index.stop.cancel();
    }

    /// A remembered refusal read just before a namespace leaves the
    /// selection must not put that namespace back into the live index.
    #[tokio::test]
    async fn a_cached_refusal_cannot_restore_a_namespace_that_left_the_scope() {
        let (client, _) = answering(|_, _| failure(403, "Forbidden")).await;
        let (mut slot, resource) = pods();
        let index = ClusterIndex::holding(client, &[("Pod", slot.kind.clone())]);
        slot.namespace = Some("shop".into());
        let stop = CancellationToken::new();
        index.refused(&slot, "forbidden".to_string(), &stop);
        index.rescope(None);
        assert!(index.known_refusal(&slot).is_some());
        index.refused(
            &SlotKey {
                kind: slot.kind.clone(),
                namespace: None,
            },
            "forbidden".into(),
            &stop,
        );
        index.scope.lock().insert("shop".into());
        spawn_slot_then(
            &index,
            slot.clone(),
            resource,
            RELIST_EVERY,
            PAGE_WITHIN,
            false,
            || index.rescope(None),
        );
        assert!(index.scope.lock().is_empty());
        assert!(
            !index.slots.lock().contains_key(&slot),
            "departed namespace revived"
        );
        index.stop.cancel();
    }

    /// A sibling's 404 retires the kind, including its previous denials.
    /// A rediscovered resource must not inherit the first one's refusal.
    #[tokio::test]
    async fn a_cached_refusal_cannot_outlive_a_retired_metadata_kind() {
        let (client, _) = answering(|_, _| failure(403, "Forbidden")).await;
        let (mut slot, resource) = pods();
        let index = ClusterIndex::holding(client, &[("Pod", slot.kind.clone())]);
        slot.namespace = Some("shop".into());
        let stop = CancellationToken::new();
        index.refused(&slot, "forbidden".to_string(), &stop);
        index.rescope(None);
        assert!(index.known_refusal(&slot).is_some());
        index.refused(
            &SlotKey {
                kind: slot.kind.clone(),
                namespace: None,
            },
            "forbidden".into(),
            &stop,
        );
        index.scope.lock().insert("shop".into());
        spawn_slot_then(
            &index,
            slot.clone(),
            resource,
            RELIST_EVERY,
            PAGE_WITHIN,
            false,
            || index.retire(&slot.kind, &stop),
        );
        assert!(
            index.known_refusal(&slot).is_none(),
            "retired refusal retained"
        );
        assert!(!index.slots.lock().contains_key(&slot));
        index.stop.cancel();
    }

    /// The namespace left the selection before its last list returned 404.
    /// The metadata watch that replaced it still owns the kind.
    #[tokio::test]
    async fn a_watch_stopped_before_not_found_cannot_retire_its_successor() {
        let (client, _) = answering(|_, _| failure(404, "NotFound")).await;
        let (slot, _) = pods();
        let index = ClusterIndex::holding(client, &[("Pod", slot.kind.clone())]);
        let stop = CancellationToken::new();
        stop.cancel();
        SlotHost::retire(&*index, &slot.kind, &stop);
        assert!(index.knows(&slot.kind));
        assert_eq!(index.slots.lock().get(&slot), Some(&SlotState::Syncing));
    }

    fn pods() -> (SlotKey, ApiResource) {
        (
            SlotKey {
                kind: KindKey {
                    group: String::new(),
                    plural: "pods".to_string(),
                },
                namespace: None,
            },
            ApiResource::erase::<k8s_openapi::api::core::v1::Pod>(&()),
        )
    }

    fn configmaps() -> (SlotKey, ApiResource) {
        (
            SlotKey {
                kind: KindKey {
                    group: String::new(),
                    plural: "configmaps".to_string(),
                },
                namespace: None,
            },
            ApiResource::erase::<k8s_openapi::api::core::v1::ConfigMap>(&()),
        )
    }

    /// The marker of a new list comes before the list, which may fail again:
    /// taken for an answer, it turned "stale since 14:02" into "still
    /// listing" and then "failed" while the cluster stayed away. Fails if a
    /// stale kind stops being stale before its list has answered.
    #[tokio::test]
    async fn a_broken_watch_stays_stale_until_its_new_list_has_answered() {
        let (client, _) = answering(|_, _| (404, "{}".to_string())).await;
        let (slot, resource) = pods();
        let index = ClusterIndex::holding(client, &[("Pod", slot.kind.clone())]);
        let stop = CancellationToken::new();
        let state = || index.slots.lock().get(&slot).cloned();

        index.saw(&slot, &resource, Event::InitDone, &stop);
        index.failed(&slot, "reset".to_string(), &stop);
        let broken = state();
        assert!(
            matches!(broken, Some(SlotState::Stale { .. })),
            "{broken:?}"
        );

        index.saw(&slot, &resource, Event::Init, &stop);
        index.failed(&slot, "reset".to_string(), &stop);
        assert_eq!(state(), broken);

        index.saw(&slot, &resource, Event::Init, &stop);
        index.saw(&slot, &resource, Event::InitDone, &stop);
        assert_eq!(state(), Some(SlotState::Live));
    }

    /// Every kind was listed and watched whole: opening Delete pulled each
    /// Helm release Secret and `ConfigMap` in full to keep its metadata. Fails
    /// if a list or a watch asks for more than metadata.
    #[tokio::test]
    async fn a_kind_is_listed_and_watched_as_metadata_only() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
            .await
            .expect("bind");
        let url = format!("http://{}", listener.local_addr().expect("addr"));
        let asked: Arc<parking_lot::Mutex<Vec<String>>> = Arc::default();
        let seen = asked.clone();
        tokio::spawn(async move {
            while let Ok((mut socket, _)) = listener.accept().await {
                let mut buf = vec![0u8; 8192];
                let n = socket.read(&mut buf).await.unwrap_or(0);
                let request = String::from_utf8_lossy(&buf[..n]).to_lowercase();
                let first = {
                    let mut seen = seen.lock();
                    seen.push(request);
                    seen.len() == 1
                };
                let body = if first { list("5").1 } else { String::new() };
                let reply = format!(
                    "HTTP/1.1 200 X\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = socket.write_all(reply.as_bytes()).await;
            }
        });
        let client =
            kube::Client::try_from(kube::Config::new(url.parse().expect("url"))).expect("client");
        let (slot, resource) = pods();
        let index = ClusterIndex::holding(client, &[("Pod", slot.kind.clone())]);

        spawn(&index, slot, resource);
        for _ in 0..300 {
            if asked.lock().len() >= 2 {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        index.stop.cancel();

        let asked = asked.lock().clone();
        assert!(asked.len() >= 2, "no list and watch: {asked:?}");
        assert!(
            asked[0].contains("as=partialobjectmetadatalist"),
            "{asked:?}"
        );
        assert!(asked[1].contains("watch=true"), "{asked:?}");
        assert!(asked[1].contains("as=partialobjectmetadata"), "{asked:?}");
    }

    /// Every watch the index may hold, taken: whatever starts next finds none.
    fn every_watch(index: &ClusterIndex) -> tokio::sync::OwnedSemaphorePermit {
        let all = u32::try_from(index.watches.available_permits()).expect("a count");
        index
            .watches
            .clone()
            .try_acquire_many_owned(all)
            .expect("every watch free")
    }

    async fn until(what: impl Fn() -> bool) {
        for _ in 0..300 {
            if what() {
                return;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    }

    /// The names the index holds of a kind, each in `shop`.
    fn shop(names: &[&str]) -> Vec<SearchName> {
        names
            .iter()
            .map(|name| SearchName {
                name: (*name).to_string(),
                namespace: Some("shop".to_string()),
                uid: (*name).to_string(),
            })
            .collect()
    }

    /// A watch per kind, and per namespace for each refused kind, each on a
    /// connection of its own, had no ceiling: a few hundred took every file
    /// the process may open. Its first ceiling kept each watch for life, so
    /// a kind past it waited for a turn that never came and was never read.
    /// Fails if a kind with no watch free is not read, or opens a watch.
    #[tokio::test]
    async fn a_kind_past_the_ceiling_is_read_by_its_list_and_opens_no_watch() {
        let (client, hits) = answering(|path, _| match path {
            "/api/v1/configmaps" => list("5"),
            _ => (200, String::new()),
        })
        .await;
        let (slot, maps) = configmaps();
        let index = ClusterIndex::holding(client, &[("ConfigMap", slot.kind.clone())]);
        let _held = every_watch(&index);

        spawn(&index, slot.clone(), maps);
        until(|| index.not_read().kinds.is_empty()).await;

        assert_eq!(index.not_read().kinds, []);
        assert_eq!(index.names(&slot.kind, None), Ok(shop(&["api"])));
        // A watch asks again as soon as this server's empty answer ends.
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert_eq!(hits.lock().unwrap().get("/api/v1/configmaps"), Some(&1));
        index.stop.cancel();
    }

    /// Listed once and never again, a kind with no watch kept what was
    /// deleted minutes ago and missed everything created since. Fails if its
    /// turn does not come round again.
    #[tokio::test]
    async fn a_kind_read_by_its_list_is_listed_again_on_its_next_turn() {
        let (client, _) = answering(|path, nth| match (path, nth) {
            ("/api/v1/configmaps", 1) => list("5"),
            ("/api/v1/configmaps", _) => list_naming("6", "web"),
            _ => (200, String::new()),
        })
        .await;
        let (slot, maps) = configmaps();
        let index = ClusterIndex::holding(client, &[("ConfigMap", slot.kind.clone())]);
        let _held = every_watch(&index);
        let names = || index.names(&slot.kind, None);

        spawn_relisting(
            &index,
            slot.clone(),
            maps,
            Duration::from_millis(50),
            PAGE_WITHIN,
        );
        until(|| names() == Ok(shop(&["web"]))).await;

        assert_eq!(names(), Ok(shop(&["web"])));
        index.stop.cancel();
    }

    /// A kind with no watch is asked for again and again, and a cluster that
    /// answers in milliseconds was asked as fast as it answered. Fails if a
    /// turn is given up the moment its list ends.
    #[tokio::test]
    async fn kinds_with_no_watch_are_listed_no_faster_than_their_turns_allow() {
        let (client, hits) = answering(|path, _| match path {
            "/api/v1/configmaps" => list("5"),
            _ => (200, String::new()),
        })
        .await;
        let (slot, maps) = configmaps();
        let index = ClusterIndex::holding(client, &[("ConfigMap", slot.kind.clone())]);
        let _held = every_watch(&index);

        spawn_relisting(&index, slot, maps, Duration::ZERO, PAGE_WITHIN);
        tokio::time::sleep(TURN_PAUSE * 3).await;

        let asked = hits.lock().unwrap().get("/api/v1/configmaps").copied();
        assert!(asked.is_some_and(|lists| lists <= 3), "{asked:?}");
        index.stop.cancel();
    }

    /// Fails if a kind read by its list goes on being listed once a watch
    /// is free: a cluster left behind gives its watches up after three
    /// minutes, and the one on screen would poll every kind for good.
    #[tokio::test]
    async fn a_kind_read_by_its_list_takes_a_watch_when_one_comes_free() {
        let (client, _) = answering(|path, nth| match (path, nth) {
            ("/api/v1/configmaps", 1 | 2) => list("5"),
            _ => (200, String::new()),
        })
        .await;
        let (slot, maps) = configmaps();
        let index = ClusterIndex::holding(client, &[("ConfigMap", slot.kind.clone())]);
        let held = every_watch(&index);
        let state = || index.slots.lock().get(&slot).cloned();

        spawn(&index, slot.clone(), maps);
        until(|| matches!(state(), Some(SlotState::Listed { .. }))).await;
        assert!(
            matches!(state(), Some(SlotState::Listed { .. })),
            "{:?}",
            state()
        );

        drop(held);
        until(|| state() == Some(SlotState::Live)).await;
        assert_eq!(state(), Some(SlotState::Live));
        assert_eq!(
            index.watches.available_permits(),
            crate::ownership::MAX_WATCHES - 1
        );
        index.stop.cancel();
    }

    fn secrets() -> (SlotKey, ApiResource) {
        (
            SlotKey {
                kind: KindKey {
                    group: String::new(),
                    plural: "secrets".to_string(),
                },
                namespace: None,
            },
            ApiResource::erase::<k8s_openapi::api::core::v1::Secret>(&()),
        )
    }

    /// An API server that lists one object of every kind, except that the
    /// list at `stalls` sends its head, the start of its body, and no more.
    async fn stalling(stalls: &'static str) -> kube::Client {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
            .await
            .expect("bind");
        let url = format!("http://{}", listener.local_addr().expect("addr"));
        tokio::spawn(async move {
            while let Ok((mut socket, _)) = listener.accept().await {
                tokio::spawn(async move {
                    let mut buf = vec![0u8; 8192];
                    let n = socket.read(&mut buf).await.unwrap_or(0);
                    let request = String::from_utf8_lossy(&buf[..n]).to_string();
                    let path = request.split_whitespace().nth(1).unwrap_or("");
                    let body = list("5").1;
                    let (length, sent) = if path.starts_with(stalls) {
                        (body.len(), &body[..body.len() / 2])
                    } else {
                        (body.len(), body.as_str())
                    };
                    let head = format!(
                        "HTTP/1.1 200 X\r\ncontent-type: application/json\r\ncontent-length: {length}\r\nconnection: close\r\n\r\n"
                    );
                    let _ = socket.write_all(head.as_bytes()).await;
                    let _ = socket.write_all(sent.as_bytes()).await;
                    if sent.len() < length {
                        tokio::time::sleep(Duration::from_mins(10)).await;
                    }
                });
            }
        });
        kube::Client::try_from(kube::Config::new(url.parse().expect("url"))).expect("client")
    }

    /// The client's deadline ends at the response head. A list whose body
    /// stalled part-way kept its turn for as long as the connection lived,
    /// and eight of them left every kind past the watches unread. Fails if
    /// the kind queued behind a stalled list is never listed, or if the
    /// stalled kind reads as anything but could not be read.
    #[tokio::test]
    async fn a_list_whose_body_stalls_gives_its_turn_back_and_reads_as_failed() {
        use crate::ownership::{reading_of, Reading, LISTS_AT_ONCE};

        let client = stalling("/api/v1/configmaps").await;
        let (stalled, maps) = configmaps();
        let (behind, kept) = secrets();
        let index = ClusterIndex::holding(
            client,
            &[
                ("ConfigMap", stalled.kind.clone()),
                ("Secret", behind.kind.clone()),
            ],
        );
        let _held = every_watch(&index);
        let but_one = u32::try_from(LISTS_AT_ONCE - 1).expect("a count");
        let _taken = index.turns.clone().try_acquire_many_owned(but_one);
        let state = |slot: &SlotKey| index.slots.lock().get(slot).cloned();

        let page_within = Duration::from_millis(200);
        spawn_relisting(&index, stalled.clone(), maps, RELIST_EVERY, page_within);
        until(|| state(&stalled) == Some(SlotState::Syncing)).await;
        spawn(&index, behind.clone(), kept);

        until(|| index.names(&behind.kind, None).is_ok()).await;
        assert_eq!(index.names(&behind.kind, None), Ok(shop(&["api"])));
        // Its next turn reads "still listing" again, so the answer is caught.
        let mut readings = Vec::new();
        for _ in 0..300 {
            readings.push(reading_of(&stalled.kind, &index.slots.lock().clone()));
            if matches!(readings.last(), Some(Some(Reading::Failed { .. }))) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        assert!(
            matches!(readings.last(), Some(Some(Reading::Failed { .. }))),
            "{:?}",
            readings.last()
        );
        assert!(!readings.contains(&None), "read as live with nothing in it");
        index.stop.cancel();
    }

    /// A kind whose turn has not come holds nothing: read as anything but
    /// waiting, it is "read, and nothing there". Fails if it says otherwise
    /// before its list, asks the cluster with no turn free, or is never
    /// listed once one is.
    #[tokio::test]
    async fn a_kind_waiting_for_its_turn_says_so_until_it_is_listed() {
        let (client, hits) = answering(|path, _| match path {
            "/api/v1/configmaps" => list("5"),
            _ => (200, String::new()),
        })
        .await;
        let (slot, maps) = configmaps();
        let index = ClusterIndex::holding(client, &[("ConfigMap", slot.kind.clone())]);
        let _held = every_watch(&index);
        let turns = u32::try_from(index.turns.available_permits()).expect("a count");
        let taken = index.turns.clone().try_acquire_many_owned(turns);
        let reading = || crate::ownership::reading_of(&slot.kind, &index.slots.lock().clone());

        spawn(&index, slot.clone(), maps);
        tokio::time::sleep(Duration::from_millis(150)).await;
        assert_eq!(reading(), Some(crate::ownership::Reading::Queued));
        assert_eq!(hits.lock().unwrap().get("/api/v1/configmaps"), None);

        drop(taken);
        until(|| reading().is_none()).await;
        assert_eq!(reading(), None);
        index.stop.cancel();
    }

    /// Fails if a kind still waiting for its first turn lets a watch that
    /// came free go by: with every turn taken it would wait on, unread.
    #[tokio::test]
    async fn a_kind_waiting_for_its_turn_takes_a_watch_that_comes_free_first() {
        let (client, _) = answering(|path, nth| match (path, nth) {
            ("/api/v1/configmaps", 1) => list("5"),
            _ => (200, String::new()),
        })
        .await;
        let (slot, maps) = configmaps();
        let index = ClusterIndex::holding(client, &[("ConfigMap", slot.kind.clone())]);
        let held = every_watch(&index);
        let turns = u32::try_from(index.turns.available_permits()).expect("a count");
        let _taken = index.turns.clone().try_acquire_many_owned(turns);
        let state = || index.slots.lock().get(&slot).cloned();

        spawn(&index, slot.clone(), maps);
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert_eq!(state(), Some(SlotState::Queued));

        drop(held);
        until(|| state() == Some(SlotState::Live)).await;
        assert_eq!(state(), Some(SlotState::Live));
        index.stop.cancel();
    }

    /// A kind read by its list holds what that list said. Fails if the
    /// marker of its next turn reads as "still listing", which took every
    /// such kind out of the answer twice a minute, or if a turn that fails
    /// is dated by the failure rather than by the list still held.
    #[tokio::test]
    async fn a_listed_kind_keeps_its_list_through_its_next_turn_and_a_failed_one() {
        let (client, _) = answering(|_, _| (404, "{}".to_string())).await;
        let (slot, resource) = pods();
        let index = ClusterIndex::holding(client, &[("Pod", slot.kind.clone())]);
        let stop = CancellationToken::new();
        let state = || index.slots.lock().get(&slot).cloned();

        index.saw(&slot, &resource, Event::InitDone, &stop);
        index.listed(&slot, &stop);
        let Some(SlotState::Listed { at }) = state() else {
            panic!("not listed: {:?}", state());
        };

        index.saw(&slot, &resource, Event::Init, &stop);
        assert_eq!(state(), Some(SlotState::Listed { at }));

        index.failed(&slot, "reset".to_string(), &stop);
        let since = at.to_rfc3339();
        assert_eq!(state(), Some(SlotState::Stale { since }));
    }

    /// A deleted CRD's kind answered 404 to every list, for ever, and stood
    /// among the kinds not read where no object of it can exist. Fails if a
    /// kind the cluster no longer serves is still watched or still named.
    #[tokio::test]
    async fn a_kind_the_cluster_stopped_serving_is_no_longer_one_of_the_kinds() {
        let (client, hits) = answering(|_, _| failure(404, "NotFound")).await;
        let (slot, resource) = pods();
        let index = ClusterIndex::holding(client, &[("Pod", slot.kind.clone())]);

        spawn(&index, slot.clone(), resource);
        for _ in 0..300 {
            if index.kinds().is_empty() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        tokio::time::sleep(Duration::from_millis(1200)).await;

        assert!(index.kinds().is_empty());
        assert!(index.slots.lock().is_empty());
        assert_eq!(index.not_read().kinds, []);
        assert_eq!(hits.lock().unwrap().get("/api/v1/pods"), Some(&1));
        index.stop.cancel();
    }

    fn meta(uid: &str, generation: i64, controller: Option<&str>) -> Meta {
        serde_json::from_value(serde_json::json!({
            "apiVersion": "meta.k8s.io/v1",
            "kind": "PartialObjectMetadata",
            "metadata": {
                "name": uid, "namespace": "shop", "uid": uid, "generation": generation,
                "ownerReferences": controller.map_or_else(Vec::new, |owner| vec![serde_json::json!({
                    "apiVersion": "apps/v1", "kind": "ReplicaSet", "name": owner,
                    "uid": owner, "controller": true,
                })]),
            },
        }))
        .expect("metadata")
    }

    /// The timeline hears what the index sees: what it held when it began
    /// to listen, each object as it moves, each state, and what a list
    /// after a break no longer found. Fails if any of them goes untold, or
    /// a relist's objects are told as watched.
    #[tokio::test]
    async fn the_index_tells_its_listener_what_it_holds_and_each_change_after() {
        use super::super::News;
        let client = kube::Client::try_from(kube::Config::new(
            "http://127.0.0.1:9".parse().expect("url"),
        ))
        .expect("client");
        let (slot, resource) = pods();
        let index = ClusterIndex::holding(client, &[("Pod", slot.kind.clone())]);
        let stop = CancellationToken::new();
        index.saw(&slot, &resource, Event::Init, &stop);
        index.saw(
            &slot,
            &resource,
            Event::InitApply(meta("a", 1, None)),
            &stop,
        );
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        index.listen(tx);
        index.saw(
            &slot,
            &resource,
            Event::InitApply(meta("b", 1, Some("rs"))),
            &stop,
        );
        index.saw(&slot, &resource, Event::InitDone, &stop);
        index.saw(&slot, &resource, Event::Apply(meta("a", 2, None)), &stop);
        index.failed(&slot, "broke".to_string(), &stop);
        index.saw(&slot, &resource, Event::Init, &stop);
        index.saw(
            &slot,
            &resource,
            Event::InitApply(meta("a", 3, None)),
            &stop,
        );
        index.saw(&slot, &resource, Event::InitDone, &stop);
        let mut told = Vec::new();
        while let Ok(news) = rx.try_recv() {
            told.push(match news {
                News::Seen { uid, node, sight } => {
                    format!("seen {uid} {:?} {sight:?}", node.generation)
                }
                News::Gone { uid, relisted } => format!("gone {uid} {relisted}"),
                News::State { state, .. } => format!("state {state:?}")
                    .split_whitespace()
                    .take(2)
                    .collect::<Vec<_>>()
                    .join(" "),
                News::Retired { .. } => "retired".to_string(),
                News::Dropped { uids, .. } => format!("dropped {}", uids.join(",")),
            });
        }
        assert_eq!(
            told,
            [
                "state Syncing",
                "seen a Some(1) First",
                "seen b Some(1) First",
                "state Live",
                "seen a Some(2) Watched",
                "state Stale",
                "seen a Some(3) Relist",
                "gone b true",
                "state Live",
            ]
        );
        assert!(index.listened());
    }

    fn list(resource_version: &str) -> (u16, String) {
        list_naming(resource_version, "api")
    }

    /// A list of one object, `name` in `shop`.
    fn list_naming(resource_version: &str, name: &str) -> (u16, String) {
        (
            200,
            serde_json::json!({
                "apiVersion": "meta.k8s.io/v1",
                "kind": "PartialObjectMetadataList",
                "metadata": { "resourceVersion": resource_version },
                "items": [{
                    "apiVersion": "meta.k8s.io/v1",
                    "kind": "PartialObjectMetadata",
                    "metadata": {
                        "name": name, "namespace": "shop", "uid": name,
                        "resourceVersion": resource_version,
                    },
                }],
            })
            .to_string(),
        )
    }

    /// A VPN reconnect broke every watch once; kube resumed each from where
    /// it was and said nothing, so every kind read "stale since" for as long
    /// as the index ran and no Delete could say nothing was hidden. Fails if
    /// a watch that broke is not read live again once the cluster answers.
    #[tokio::test]
    async fn a_watch_that_broke_once_is_live_again_when_the_cluster_answers() {
        let (client, _) = answering(|path, nth| match (path, nth) {
            ("/api/v1/pods", 1 | 3) => list("5"),
            ("/api/v1/pods", 2) => failure(500, "InternalError"),
            ("/api/v1/pods", _) => (200, String::new()),
            _ => (404, "{}".to_string()),
        })
        .await;
        let pods = KindKey {
            group: String::new(),
            plural: "pods".to_string(),
        };
        let index = ClusterIndex::holding(client, &[("Pod", pods.clone())]);
        let slot = SlotKey {
            kind: pods,
            namespace: None,
        };
        let resource = ApiResource {
            group: String::new(),
            version: "v1".to_string(),
            api_version: "v1".to_string(),
            kind: "Pod".to_string(),
            plural: "pods".to_string(),
        };
        let state = || index.slots.lock().get(&slot).cloned();

        spawn(&index, slot.clone(), resource);
        let mut seen = Vec::new();
        for _ in 0..400 {
            let now = state();
            if seen.last() != Some(&now) {
                seen.push(now.clone());
            }
            if matches!(now, Some(SlotState::Live)) && seen.len() > 2 {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        index.stop.cancel();

        assert!(
            seen.iter()
                .any(|state| matches!(state, Some(SlotState::Stale { .. }))),
            "the watch never broke: {seen:?}"
        );
        assert_eq!(seen.last(), Some(&Some(SlotState::Live)), "{seen:?}");
    }
}
