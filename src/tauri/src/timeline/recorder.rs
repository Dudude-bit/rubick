//! What the watches saw, turned into rows and spans: one baseline per object
//! a followed kind holds, a row for each change after it, a row for each
//! object created or deleted, and a span while every watch is live or was
//! refused. A list after a break is compared with what was seen before it,
//! and what differs is said to have been noticed then, not seen happening.

use std::collections::{BTreeMap, BTreeSet, HashMap, VecDeque};
use std::sync::Arc;

use serde_json::Value;

use super::project::{changed, followed, snapshot, Followed, Snapshot};
use super::spans::{Cover, Source};
use super::{ClusterTimeline, RowSays, TimelineRow};
use crate::feeds::Connection;
use crate::resources::EventInfo;

/// Where one watch reads a kind: the whole cluster, or one namespace.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
pub struct Slot {
    pub kind: String,
    pub namespace: Option<String>,
}

/// How one watch stands.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SlotState {
    /// Listing, first or again after a break: nothing it holds is current.
    Listing,
    Live,
    /// The cluster refused it; it is named, and holds nothing shut.
    Refused,
    /// Broken for another reason: what it would have seen is unknown.
    Blind,
}

/// How an object of a kind read by name only came to be seen.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Sight {
    /// What was there when reading began.
    First,
    /// In a list after a break or a list turn: what differs moved unseen.
    Relist,
    Watched,
}

/// The kinds the followed spans speak for are these, not Event.
const EVENT: &str = "Event";

type Key = (Option<String>, String);

fn key_of(object: &Value) -> Option<Key> {
    let meta = object.get("metadata")?;
    let name = meta.get("name")?.as_str()?.to_string();
    let namespace = meta
        .get("namespace")
        .and_then(Value::as_str)
        .map(str::to_string);
    Some((namespace, name))
}

/// How long the creation time of a deleted object is held: longer than any
/// hand-over between clients or list a watch makes again, after which no
/// report of it is late but simply wrong.
const GONE_FOR_MS: i64 = 10 * 60 * 1000;

/// What one slot of a followed kind holds.
#[derive(Default)]
struct Objects {
    seen: HashMap<Key, Snapshot>,
    /// The creation time of what was deleted under each key, so a late
    /// report of it does not bring it back.
    gone: HashMap<Key, Option<String>>,
    /// When each went, oldest first, so `gone` lets go of them in turn and
    /// does not grow with every object a busy cluster ever deleted.
    went: VecDeque<(i64, Key, Option<String>)>,
}

impl Objects {
    fn forget_gone(&mut self, now: i64) {
        while self
            .went
            .front()
            .is_some_and(|(at, ..)| now - at >= GONE_FOR_MS)
        {
            if let Some((_, key, born)) = self.went.pop_front() {
                if self.gone.get(&key) == Some(&born) {
                    self.gone.remove(&key);
                }
            }
        }
    }
}

/// One object of a kind read by name only.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Named {
    pub kind: String,
    pub group: String,
    pub uid: String,
    pub name: String,
    pub namespace: Option<String>,
    pub generation: Option<i64>,
    /// A controller owns it: its birth and death are its owner's story.
    pub controlled: bool,
}

pub struct Recorder {
    timeline: Arc<ClusterTimeline>,
    follower: u64,
    connection: Connection,
    objects: HashMap<(&'static str, &'static str, Option<String>), Objects>,
    named: HashMap<String, Named>,
    slots: BTreeMap<(Source, Slot), SlotState>,
    /// When each name-only slot read by its list alone was listed: live until
    /// its next turn is overdue, as the index counts it.
    listed: BTreeMap<Slot, i64>,
    /// The window's namespaces as last rescoped: a followed slot outside
    /// them is held only while live.
    scope: Rescoped,
}

enum Rescoped {
    /// Never: every slot is held as told.
    Not,
    /// Every namespace, read across the cluster.
    Everywhere,
    To(Vec<String>),
}

fn now() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

impl Recorder {
    #[must_use]
    pub fn new(timeline: Arc<ClusterTimeline>) -> Self {
        let (follower, connection) = {
            let inner = timeline.inner.lock();
            (inner.follower, inner.connection)
        };
        Self {
            timeline,
            follower,
            connection,
            objects: HashMap::new(),
            named: HashMap::new(),
            slots: BTreeMap::new(),
            listed: BTreeMap::new(),
            scope: Rescoped::Not,
        }
    }

    // A long list can still be projecting objects during a reconnect or a
    // tab change. Check again under the lock that assigns the row number.
    fn writing(&self) -> Option<parking_lot::MutexGuard<'_, super::Inner>> {
        let inner = self.timeline.inner.lock();
        (inner.follower == self.follower && inner.connection == self.connection).then_some(inner)
    }

    pub(super) fn accepts(&mut self, connection: Connection) -> bool {
        let mut inner = self.timeline.inner.lock();
        if inner.follower != self.follower || inner.connection != connection {
            return false;
        }
        let same = inner.handed_over();
        drop(inner);
        if connection != self.connection {
            if same != Some(self.connection) {
                self.objects.clear();
            }
            self.connection = connection;
            self.named.clear();
            self.listed.clear();
            self.slots.retain(|(source, slot), state| {
                *state = SlotState::Listing;
                *source == Source::Followed && slot.namespace.is_none()
            });
        }
        true
    }

    fn row(followed: &Followed, key: &Key, what: RowSays) -> TimelineRow {
        TimelineRow {
            id: String::new(),
            seq: 0,
            at: 0,
            kind: followed.kind.to_string(),
            group: followed.group.to_string(),
            namespace: key.0.clone(),
            name: key.1.clone(),
            what,
            at_relist: false,
        }
    }

    fn record(&self, mut row: TimelineRow, at_relist: bool) {
        row.at = now();
        row.at_relist = at_relist;
        if let Some(mut inner) = self.writing() {
            inner.change(row);
        }
    }

    fn slot_objects(&mut self, followed: &'static Followed, slot: Option<&str>) -> &mut Objects {
        self.objects
            .entry((followed.kind, followed.group, slot.map(str::to_string)))
            .or_default()
    }

    // A restored cluster watch supersedes its namespace watches. Where
    // both had a baseline the narrower watch has the newer one.
    fn take_fallbacks(&mut self, followed: &'static Followed) -> BTreeSet<String> {
        let mut namespaces = BTreeSet::new();
        let mut seen = HashMap::new();
        for ((_, _, namespace), objects) in self.objects.extract_if(|(kind, group, ns), _| {
            *kind == followed.kind && *group == followed.group && ns.is_some()
        }) {
            namespaces.extend(namespace);
            seen.extend(objects.seen);
        }
        if !namespaces.is_empty() {
            let all = self.slot_objects(followed, None);
            all.seen
                .retain(|(ns, _), _| !ns.as_ref().is_some_and(|name| namespaces.contains(name)));
            all.seen.extend(seen);
        }
        namespaces
    }

    /// A slot's whole list. The first is a baseline and says nothing; one
    /// after a break, a list turn or a lost update is compared with what
    /// was held, and what moved is said to have been noticed now.
    pub fn listed<'a>(
        &mut self,
        followed: &'static Followed,
        slot: Option<&str>,
        items: impl IntoIterator<Item = &'a Value>,
        first: bool,
    ) {
        let mut fresh = HashMap::new();
        for object in items {
            if let Some(key) = key_of(object) {
                fresh.insert(key, snapshot(followed, object));
            }
        }
        let fallbacks = if slot.is_none() {
            self.take_fallbacks(followed)
        } else {
            BTreeSet::new()
        };
        let first = first
            || !self.objects.contains_key(&(
                followed.kind,
                followed.group,
                slot.map(str::to_string),
            ));
        let objects = self.slot_objects(followed, slot);
        if first && fallbacks.is_empty() {
            objects.seen = fresh;
            return;
        }
        let mut rows = Vec::new();
        for (key, next) in &fresh {
            if first && !key.0.as_ref().is_some_and(|name| fallbacks.contains(name)) {
                continue;
            }
            match objects.seen.get(key) {
                Some(prev) if prev.born == next.born => {
                    if let Some(what) = changed(prev, next) {
                        rows.push(Self::row(followed, key, what));
                    }
                }
                _ => rows.push(Self::row(followed, key, RowSays::Created)),
            }
        }
        for key in objects.seen.keys() {
            if !fresh.contains_key(key) {
                rows.push(Self::row(followed, key, RowSays::Deleted));
            }
        }
        objects.seen = fresh;
        for row in rows {
            self.record(row, true);
        }
    }

    /// One object of a followed kind as it is now.
    pub fn applied(&mut self, followed: &'static Followed, slot: Option<&str>, object: &Value) {
        let Some(key) = key_of(object) else {
            return;
        };
        let next = snapshot(followed, object);
        let objects = self.slot_objects(followed, slot);
        // A late report of what was deleted is not it back: held again, the
        // next list without it said it was deleted a second time.
        if !objects.seen.contains_key(&key) && objects.gone.get(&key) == Some(&next.born) {
            return;
        }
        let what = match objects.seen.get(&key) {
            Some(prev) if prev.born == next.born => changed(prev, &next),
            _ => Some(RowSays::Created),
        };
        objects.gone.remove(&key);
        objects.seen.insert(key.clone(), next);
        if let Some(what) = what {
            self.record(Self::row(followed, &key, what), false);
        }
    }

    /// One object of a followed kind deleted.
    pub fn deleted(&mut self, followed: &'static Followed, slot: Option<&str>, object: &Value) {
        self.deleted_at(followed, slot, object, now());
    }

    pub(crate) fn deleted_at(
        &mut self,
        followed: &'static Followed,
        slot: Option<&str>,
        object: &Value,
        at: i64,
    ) {
        let Some(key) = key_of(object) else {
            return;
        };
        let objects = self.slot_objects(followed, slot);
        objects.forget_gone(at);
        let Some(prev) = objects.seen.remove(&key) else {
            return;
        };
        objects.gone.insert(key.clone(), prev.born.clone());
        objects.went.push_back((at, key.clone(), prev.born));
        self.record(Self::row(followed, &key, RowSays::Deleted), false);
    }

    /// How many deleted objects' creation times are held.
    #[cfg(test)]
    #[must_use]
    pub(crate) fn gone_held(&self) -> usize {
        self.objects
            .values()
            .map(|objects| objects.gone.len())
            .sum()
    }

    /// One of the cluster's events, new or repeated.
    pub fn event(&self, event: &k8s_openapi::api::core::v1::Event) {
        let event = EventInfo::from(event);
        if let Some(mut inner) = self.writing() {
            inner.event(event, now());
        }
    }

    fn named_row(item: &Named, what: RowSays) -> TimelineRow {
        TimelineRow {
            id: String::new(),
            seq: 0,
            at: 0,
            kind: item.kind.clone(),
            group: item.group.clone(),
            namespace: item.namespace.clone(),
            name: item.name.clone(),
            what,
            at_relist: false,
        }
    }

    /// One object of a kind read by name only, as it is now: its generation
    /// moved, or it is new. A followed kind is said whole by its own watch,
    /// and what a controller made is its owner's story, birth and changes
    /// alike: a rollout was a screen of generations of its `Pod`, both
    /// `ReplicaSet`s and an `EndpointSlice`. An `EndpointSlice` moves on every
    /// readiness flip of its Service's pods, owned or not.
    pub fn named_seen(&mut self, item: &Named, sight: Sight) {
        if item.kind == EVENT || followed(&item.kind, &item.group).is_some() {
            return;
        }
        let owned =
            item.controlled || (item.kind == "EndpointSlice" && item.group == "discovery.k8s.io");
        let before = self.named.insert(item.uid.clone(), item.clone());
        let what = match before {
            Some(prev)
                if !owned && prev.generation != item.generation && item.generation.is_some() =>
            {
                prev.generation.map(|from| RowSays::Generation {
                    from: Some(from),
                    to: item.generation,
                })
            }
            None if sight != Sight::First && !item.controlled => Some(RowSays::Created),
            _ => None,
        };
        if let Some(what) = what {
            self.record(Self::named_row(item, what), sight == Sight::Relist);
        }
    }

    /// One object of a kind read by name only, deleted, or absent from a
    /// list after a break.
    pub fn named_gone(&mut self, uid: &str, relisted: bool) {
        if let Some(item) = self.named.remove(uid) {
            if !item.controlled {
                self.record(Self::named_row(&item, RowSays::Deleted), relisted);
            }
        }
    }

    pub(crate) fn interrupted(&self, slot: &Slot, since: Option<i64>, message: Option<&str>) {
        if !self.held(Source::Followed, slot, SlotState::Blind) {
            return;
        }
        let Some(mut inner) = self.writing() else {
            return;
        };
        inner
            .down
            .entry(slot.clone())
            .or_insert_with(|| super::WatchInterruption {
                at: since.unwrap_or_else(now),
                kind: slot.kind.clone(),
                message: message.map(crate::resources::shown_text),
            });
        inner.told.spans = true;
    }

    /// How one watch stands now. A source's span is open while every one
    /// of its watches is live or refused and one is live; a change in what
    /// was refused ends it and starts the next, which says the new refusal.
    /// A watch gone blind ends it where it was last known to see, `since`.
    ///
    /// A followed slot outside the window's namespaces, still fed for
    /// another reader, is held as `rescope` holds it: while live, and never
    /// to shut the window's span when it lists or goes blind.
    pub fn state(&mut self, source: Source, slot: Slot, state: SlotState, since: Option<i64>) {
        let was = self.cover(source);
        if source == Source::Followed && slot.namespace.is_none() && state == SlotState::Live {
            self.slots.retain(|(of, other), _| {
                *of != source || other.kind != slot.kind || other.namespace.is_none()
            });
        }
        if self.held(source, &slot, state) {
            self.slots.insert((source, slot), state);
        } else {
            self.slots.remove(&(source, slot));
        }
        self.settle(source, was.as_ref(), since);
    }

    fn held(&self, source: Source, slot: &Slot, state: SlotState) -> bool {
        source != Source::Followed
            || state == SlotState::Live
            || match (&slot.namespace, &self.scope) {
                (None, _) | (_, Rescoped::Not) => true,
                (Some(_), Rescoped::Everywhere) => false,
                (Some(namespace), Rescoped::To(names)) => names.contains(namespace),
            }
    }

    /// The window's namespaces moved: a kind refused across the cluster is
    /// no longer asked for in the namespaces it left, so what stood there is
    /// not this watch's to name or to wait on. A slot live for another
    /// reader is still handed over, and stays.
    pub fn rescope(&mut self, scope: Option<&[String]>) {
        let was = self.cover(Source::Followed);
        self.scope = scope.map_or(Rescoped::Everywhere, |names| Rescoped::To(names.to_vec()));
        let held: Vec<_> = self
            .slots
            .iter()
            .filter(|((source, slot), state)| !self.held(*source, slot, **state))
            .map(|(key, _)| key.clone())
            .collect();
        for key in held {
            self.slots.remove(&key);
        }
        self.settle(Source::Followed, was.as_ref(), None);
    }

    /// How one watch stands, as last told.
    #[must_use]
    pub fn slot_state(&self, source: Source, slot: &Slot) -> Option<SlotState> {
        self.slots.get(&(source, slot.clone())).copied()
    }

    /// A kind the cluster does not serve holds nothing shut and is not
    /// named as refused: it is not one of the kinds.
    pub fn forget(&mut self, source: Source, kind: &str) {
        let was = self.cover(source);
        self.slots
            .retain(|(of, slot), _| !(*of == source && slot.kind == kind));
        self.settle(source, was.as_ref(), None);
    }

    fn settle(&mut self, source: Source, was: Option<&Cover>, since: Option<i64>) {
        let now = self.cover(source);
        let Some(mut inner) = self.writing() else {
            return;
        };
        if source == Source::Followed {
            let before = inner.down.len();
            inner.down.retain(|slot, _| {
                matches!(
                    self.slot_state(source, slot),
                    Some(SlotState::Blind | SlotState::Listing)
                )
            });
            if before != inner.down.len() {
                inner.told.spans = true;
            }
        }
        if was == now.as_ref() {
            return;
        }
        inner.spans(|spans, at| match now {
            None => spans.end(source, since.map_or(at, |since| since.min(at))),
            Some(cover) => spans.begin(source, at, cover),
        });
    }

    /// What a source's span watches now, or `None` where it is shut.
    fn cover(&self, source: Source) -> Option<Cover> {
        let slots: Vec<(&Slot, SlotState)> = self
            .slots
            .iter()
            .filter(|((of, _), _)| *of == source)
            .map(|((_, slot), state)| (slot, *state))
            .collect();
        if !slots.iter().any(|(_, state)| *state == SlotState::Live)
            || slots
                .iter()
                .any(|(_, state)| matches!(state, SlotState::Listing | SlotState::Blind))
        {
            return None;
        }
        let mut by_kind: BTreeMap<&str, Vec<(&Option<String>, SlotState)>> = BTreeMap::new();
        for (slot, state) in slots {
            by_kind
                .entry(&slot.kind)
                .or_default()
                .push((&slot.namespace, state));
        }
        let mut cover = Cover::default();
        // The namespaces every kind not read across the cluster is read in.
        let mut narrowed: Option<BTreeSet<&str>> = None;
        let mut refused_in = BTreeSet::new();
        for (kind, slots) in by_kind {
            let live = slots.iter().any(|(_, state)| *state == SlotState::Live);
            let wide = slots
                .iter()
                .any(|(namespace, state)| namespace.is_none() && *state == SlotState::Live);
            if live {
                refused_in.extend(
                    slots
                        .iter()
                        .filter(|(_, state)| *state == SlotState::Refused)
                        .filter_map(|(namespace, _)| namespace.as_ref())
                        .map(|namespace| format!("{kind}/{namespace}")),
                );
                if !wide {
                    let here: BTreeSet<&str> = slots
                        .iter()
                        .filter(|(_, state)| *state == SlotState::Live)
                        .filter_map(|(namespace, _)| namespace.as_deref())
                        .collect();
                    narrowed = Some(match narrowed {
                        None => here,
                        Some(all) => all.intersection(&here).copied().collect(),
                    });
                }
            } else {
                cover.unwatched.push(kind.to_string());
            }
            // The meta source reads every kind it is let: naming them all on
            // each of its spans would say nothing the followed ones need.
            if source == Source::Followed && kind != EVENT {
                cover.kinds.push(kind.to_string());
            }
        }
        cover.unwatched_in = refused_in.into_iter().collect();
        // A kind read only in some namespaces makes the whole span speak for
        // those alone, as its watches report them: saying less is the honest
        // side, and a span no namespace is whole in speaks for none.
        if let Some(namespaces) = narrowed {
            if namespaces.is_empty() {
                return None;
            }
            cover.scope = namespaces.into_iter().map(str::to_string).collect();
        }
        Some(cover)
    }

    /// Still watching: the open spans are stamped alive.
    pub fn heartbeat(&self) {
        if let Some(mut inner) = self.writing() {
            inner.spans(super::spans::SpanSets::heartbeat);
        }
    }

    /// A slot no longer read: it holds nothing shut, and what it held is a
    /// first sight when it is read again, neither gone nor moved unseen.
    pub fn dropped(&mut self, source: Source, slot: Slot, uids: &[String]) {
        self.listed.remove(&slot);
        let was = self.cover(source);
        self.slots.remove(&(source, slot));
        for uid in uids {
            self.named.remove(uid);
        }
        self.settle(source, was.as_ref(), None);
    }

    /// A name-only slot read by its list alone was listed at `at`; `None`
    /// where it is read any other way now.
    pub fn listed_at(&mut self, slot: Slot, at: Option<i64>) {
        match at {
            Some(at) => self.listed.insert(slot, at),
            None => self.listed.remove(&slot),
        };
    }

    /// A list whose next turn is overdue is no longer the kind as it is: the
    /// index calls it stale from then, and the span ends where it was read.
    pub fn overdue(&mut self, now: i64) {
        let after = i64::try_from(crate::ownership::LISTED_FOR.as_millis()).unwrap_or(i64::MAX);
        let late: Vec<(Slot, i64)> = self
            .listed
            .iter()
            .filter(|(_, at)| now - **at > after)
            .map(|(slot, at)| (slot.clone(), *at))
            .collect();
        for (slot, at) in late {
            self.listed.remove(&slot);
            self.state(Source::Meta, slot, SlotState::Blind, Some(at));
        }
    }

    /// The name-only reading ended: its span ends now, and what it held is
    /// a first sight when it is read again.
    pub fn meta_ended(&mut self) {
        self.listed.clear();
        self.slots.retain(|(source, _), _| *source != Source::Meta);
        self.named.clear();
        if let Some(mut inner) = self.writing() {
            inner.spans(|spans, now| spans.end(Source::Meta, now));
        }
    }

    /// The watches stopped: every span ends now.
    pub fn stop(&mut self) {
        self.slots.clear();
        if let Some(mut inner) = self.writing() {
            inner.stop_recording();
        }
    }
}
