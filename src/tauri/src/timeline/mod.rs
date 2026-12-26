//! What this app saw happen on a cluster, on one clock: each change to an
//! object it followed, in the object's own field paths, and each series of
//! the cluster's events, beside the stretches it was and was not watching.
//!
//! Kept per cluster in memory and, unless the reader turned it off, on disk
//! (`disk`), each bounded by age and by size, and a row let go at a bound is
//! said to have been let go: the stretch it leaves is never drawn quiet.
//!
//! Nothing a change row says can be a value the app does not show: an env
//! literal, every `ConfigMap` or `Secret` value and every annotation that may
//! copy them are compared by a digest that never leaves this process (`project`).

mod disk;
pub(crate) mod follow;
pub mod project;
pub mod recorder;
mod spans;
mod store;

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::Duration;

use dashmap::DashMap;
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use tokio::sync::broadcast;

use crate::feeds::Connection;
use crate::resources::EventInfo;
use crate::state::AppEvent;

pub use spans::{Cover, ObservedSpan, Source, SpanSets};
use store::Store;
pub use store::{Show, TimelineSubject};

/// How long anything is kept: the widest window the page draws.
pub const KEEP_FOR_MS: i64 = 7 * 24 * 60 * 60 * 1000;

/// How often what was recorded is written and the window told of it.
const FLUSH_EVERY: Duration = Duration::from_secs(1);

/// One row of the timeline.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TimelineRow {
    /// A change's own number, or an event's uid: a series is one row.
    pub id: String,
    /// The order rows were recorded in on this cluster. A series takes a new
    /// one each time it repeats.
    pub seq: u64,
    /// Milliseconds since the epoch: when the change was seen, or the
    /// series' last occurrence.
    pub at: i64,
    pub kind: String,
    pub group: String,
    pub namespace: Option<String>,
    pub name: String,
    pub what: RowSays,
    /// Found by comparing a list with what was seen before a break, not
    /// watched happening: `at` is when it was noticed.
    #[serde(default)]
    pub at_relist: bool,
}

/// What one row says happened.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "says", rename_all = "camelCase")]
pub enum RowSays {
    Created,
    Deleted,
    /// A followed object changed in these fields. `more` were left out of a
    /// row past its size; `before` names the revision that was current
    /// before a change to the template, where the object names one.
    Changed {
        fields: Vec<FieldMove>,
        more: usize,
        before: Option<String>,
    },
    /// Seen by name only: the generation moved, and what changed was not seen.
    Generation {
        from: Option<i64>,
        to: Option<i64>,
    },
    /// One of the cluster's events, as the Events page reads it.
    Event {
        event: Box<EventInfo>,
    },
}

/// One field of a change.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "says", rename_all = "camelCase")]
pub enum FieldMove {
    /// A kept value before and after; `None` where the field was absent.
    Moved {
        path: String,
        from: Option<String>,
        to: Option<String>,
    },
    /// A value the timeline does not keep, an env literal, a `ConfigMap` or
    /// `Secret` value, or an annotation that may copy one: only whether it
    /// was there, and that it changed.
    NotKept { path: String, was: bool, is: bool },
}

/// Where the rows of one class stop: older ones were let go.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LetGo {
    /// The newest moment among the rows let go.
    pub before: i64,
    /// The reader cleared them in Settings, rather than a bound.
    #[serde(default)]
    pub cleared: bool,
}

/// What each class of row has let go of, `None` where nothing.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LetGoes {
    pub changes: Option<LetGo>,
    pub warnings: Option<LetGo>,
    pub normal: Option<LetGo>,
}

/// Whether this cluster's timeline is kept between restarts.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "says", rename_all = "camelCase")]
pub enum Keeping {
    Kept,
    /// Turned off in Settings: what is here lasts until the app closes.
    Off,
    /// On, and this machine has no data folder to keep it in: what is here
    /// lasts until the app closes.
    Nowhere,
    /// The disk refused: what is here lasts until the app closes.
    Failed {
        message: String,
    },
}

/// What keeping amounts to for a timeline kept in `dir`.
fn keeping_of(keep: bool, dir: Option<&PathBuf>, blocked: Option<&String>) -> Keeping {
    match (keep, dir, blocked) {
        (false, _, _) => Keeping::Off,
        (true, None, _) => Keeping::Nowhere,
        (true, Some(_), Some(message)) => Keeping::Failed {
            message: message.clone(),
        },
        (true, Some(_), None) => Keeping::Kept,
    }
}

/// Whether the rows kept from an earlier run are this cluster's.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "says", rename_all = "camelCase")]
pub enum Identity {
    /// Checked through the client held now, or nothing is held from before
    /// it: what it recorded came through it.
    Known,
    /// Held from an earlier run or a connection before this one, and not
    /// checked through the client held now.
    NotChecked,
    /// Kept from an earlier run, and `kube-system` could not be read: the
    /// rows may be another cluster's that had this name.
    Unknown { message: String },
    /// Kept, and the client behind the name changed each time `kube-system`
    /// was read: the rows may be another cluster's, even where they were
    /// checked before.
    Unsettled,
}

/// The question a timeline surface asks.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TimelineQuery {
    pub context: String,
    pub subject: Option<TimelineSubject>,
    /// The namespaces on screen, `None` for all of them.
    pub scope: Option<Vec<String>>,
    pub from: i64,
    pub show: Show,
    /// Only rows recorded after this `seq`, newest first.
    pub after: Option<u64>,
    /// The page below this row, by its `at` and `seq`.
    pub before: Option<Cursor>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Cursor {
    pub at: i64,
    pub seq: u64,
}

/// Rows by `seq` that a connection read to be this cluster recorded, or
/// the connection held now: from `first` to `last`, or on while `last` is
/// `None`. A row outside every one may be another cluster's.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SeqStretch {
    pub first: u64,
    pub last: Option<u64>,
}

/// One page of the timeline, newest first, and everything needed to say
/// what the page cannot.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TimelinePage {
    pub rows: Vec<TimelineRow>,
    pub down: Option<WatchInterruption>,
    /// Rows past this page remain: older ones for a page read `before`,
    /// newer ones for a page read `after`, which is then read again whole.
    pub more: bool,
    /// The newest `seq` this cluster has recorded.
    pub newest: u64,
    pub spans: SpanSets,
    pub let_go: LetGoes,
    pub keeping: Keeping,
    /// Read errors in kept files or directories. One error can hide multiple rows.
    pub unreadable: usize,
    /// Moves each time the rows start over, for another cluster under the
    /// name or a clear: a reader holding another's rows reads the first page
    /// again, since `newest` numbers from the start once more.
    pub epoch: u64,
    pub identity: Identity,
    pub vouched: Vec<SeqStretch>,
    /// Moves each time `identity` or `vouched` may: of two answers of one
    /// epoch, the higher is the later word on which rows are this cluster's.
    pub attribution: u64,
}

/// The oldest failed watch that has not yet answered its relist.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WatchInterruption {
    pub at: i64,
    pub kind: String,
    pub message: Option<String>,
}

/// What is kept on this machine, for Settings.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Kept {
    pub keep: bool,
    pub bytes: u64,
    pub clusters: usize,
}

pub struct ClusterTimeline {
    context: String,
    dir: Option<PathBuf>,
    publishing: Mutex<disk::Journal>,
    inner: Mutex<Inner>,
}

struct Previous {
    connection: Connection,
    uid: String,
    first: u64,
}

struct Inner {
    follower: u64,
    connection: Connection,
    store: Store,
    /// Two connections can meet in the very same millisecond. Keep the
    /// current spans apart until the previous cluster has been identified.
    earlier: SpanSets,
    spans: SpanSets,
    down: std::collections::BTreeMap<recorder::Slot, WatchInterruption>,
    pending: disk::Pending,
    keeping: Keeping,
    off_since: Option<i64>,
    /// An incomplete load cannot safely number new rows after those on disk.
    blocked: Option<String>,
    unreadable: usize,
    /// The cluster this name was last seen to be, by its `kube-system` uid.
    identity: Option<String>,
    /// Whether this name was read through the client held now.
    checked: Identity,
    /// The connections recording ended through, oldest first.
    past: Vec<disk::Lineage>,
    /// The connection recording now; its `last` and `to` are set as it ends.
    current: disk::Lineage,
    /// No message through the new connection has reached this recorder yet.
    interim: bool,
    /// The preceding client and the first row since its replacement.
    previous: Option<Previous>,
    /// See [`TimelinePage::attribution`].
    attribution: u64,
    epoch: u64,
    /// An older snapshot can retry after a turn, never after a clear.
    last_clear: u64,
    /// What the files' own bounds let go, kept apart from what memory did.
    disk_let_go: LetGoes,
    /// When rows were last taken to be written.
    flushed_at: i64,
    /// The stretches whose rows were dropped unwritten, keeping being off or
    /// the disk refusing: spans written later leave them out, or a restart
    /// would draw them watched and quiet.
    unkept: Vec<(i64, i64)>,
    /// Something to tell the window and to write since the last flush.
    told: Told,
}

impl Inner {
    /// A change to an object, numbered and kept.
    fn change(&mut self, row: TimelineRow) {
        let now = ClusterTimeline::now();
        self.current.recorded(disk::retained_at(row.at, now));
        let event = matches!(row.what, RowSays::Event { .. });
        let save = self.off_since.is_none();
        if event && save {
            if let (Some(recording), Some((at, first, through))) = (
                self.current.recording,
                self.store
                    .series_version(&row.id)
                    .filter(|(at, _, _)| *at > row.at),
            ) {
                self.pending.corrections.note(
                    recording,
                    &row.id,
                    first,
                    through,
                    disk::retained_at(at, now),
                );
            }
        }
        let row = self.store.record_from(row, now, self.current.first, save);
        if let Some(since) = self.off_since {
            self.unkept_from(since, now + 1);
        } else if !event || row.at >= now.saturating_sub(KEEP_FOR_MS) {
            self.pending.rows.push(row);
        }
        self.told.rows = true;
    }

    /// One of the cluster's events: a repeat replaces its series' row, and
    /// one handed over again as it is held, by a list or a renewal, is not
    /// recorded again.
    fn event(&mut self, event: EventInfo, seen: i64) {
        let at = [event.last_timestamp, event.first_timestamp]
            .into_iter()
            .flatten()
            .map(|moment| moment.timestamp_millis())
            .next()
            .unwrap_or(seen);
        let row = TimelineRow {
            id: event.uid.clone(),
            seq: 0,
            at,
            kind: event.involved_object.kind.clone(),
            group: store::group_of(event.involved_object.api_version.as_deref()),
            namespace: event.involved_object.namespace.clone(),
            name: event.involved_object.name.clone(),
            what: RowSays::Event {
                event: Box::new(event),
            },
            at_relist: false,
        };
        if self.store.holds(&row) {
            return;
        }
        self.change(row);
    }

    /// The spans this cluster's sources were watched over, changed in place.
    fn spans<T>(&mut self, change: impl FnOnce(&mut SpanSets, i64) -> T) -> T {
        let said = change(&mut self.spans, ClusterTimeline::now());
        self.told.spans = true;
        said
    }

    /// Only a confirmed return to the same cluster can reuse its baseline.
    fn handed_over(&mut self) -> Option<Connection> {
        if !std::mem::take(&mut self.interim) {
            return None;
        }
        let read = (self.checked == Identity::Known)
            .then(|| self.identity.clone())
            .flatten();
        let same = read
            .as_ref()
            .and_then(|uid| self.previous.take().filter(|previous| previous.uid == *uid));
        self.current.uid = same.as_ref().map(|previous| previous.uid.clone());
        self.reconnected(ClusterTimeline::now());
        self.current.uid = read;
        self.told.spans = true;
        same.map(|previous| previous.connection)
    }

    fn stop_recording(&mut self) {
        self.down.clear();
        self.spans(|spans, now| {
            spans.end(Source::Followed, now);
            spans.end(Source::Meta, now);
        });
    }

    /// The connection recording ends here; the next numbers its rows after.
    fn reconnected(&mut self, now: i64) {
        self.attribution += 1;
        let next = disk::Lineage {
            uid: None,
            recording: Some(uuid::Uuid::new_v4()),
            first: self.store.newest() + 1,
            last: 0,
            last_row_at: None,
            from: now,
            to: now,
        };
        let mut ended = std::mem::replace(&mut self.current, next);
        ended.last = self.store.newest();
        ended.to = now;
        self.past.push(ended);
        self.earlier.extend(std::mem::take(&mut self.spans));
        self.earlier.prune(now);
    }

    /// Whether `lineage` was read to be the cluster this name is held to be.
    fn vouches(&self, lineage: &disk::Lineage) -> bool {
        self.checked == Identity::Known && lineage.uid.is_some() && lineage.uid == self.identity
    }

    /// A stretch whose rows were not written, joined to the one before where
    /// they meet: rows dropped every second for a day are one stretch, not
    /// eighty thousand walked on every flush.
    fn unkept_from(&mut self, since: i64, now: i64) {
        match self.unkept.last_mut() {
            Some(last) if since <= last.1 => last.1 = last.1.max(now),
            _ => self.unkept.push((since, now)),
        }
    }
}

/// What one flush took of a cluster to write.
struct Taken {
    pending: disk::Pending,
    told: Told,
    /// What `state.json` is to say; `None` with keeping off, which writes none.
    state: Option<disk::State>,
    since: i64,
    now: i64,
    epoch: u64,
}

#[derive(Default)]
struct Told {
    rows: bool,
    spans: bool,
}

impl ClusterTimeline {
    fn now() -> i64 {
        chrono::Utc::now().timestamp_millis()
    }

    pub fn change(&self, row: TimelineRow) {
        self.inner.lock().change(row);
    }

    pub fn event(&self, event: EventInfo, seen: i64) {
        self.inner.lock().event(event, seen);
    }

    pub fn spans<T>(&self, change: impl FnOnce(&mut SpanSets, i64) -> T) -> T {
        self.inner.lock().spans(change)
    }

    pub(crate) fn connection(&self) -> Connection {
        self.inner.lock().connection
    }

    pub(crate) fn contradicts_checked_uid(&self, uid: &str) -> bool {
        let inner = self.inner.lock();
        inner.checked == Identity::Known
            && inner.identity.as_deref().is_some_and(|known| known != uid)
    }

    /// Told which cluster this name turned out to be. Another one drops what
    /// was kept under the name, and says so.
    pub fn seen_cluster(&self, identity: String) -> bool {
        let mut publishing = self.publishing.lock();
        let mut inner = self.inner.lock();
        let another = inner
            .identity
            .as_ref()
            .is_some_and(|known| *known != identity);
        // What a connection read to be another cluster recorded goes; what
        // no connection could place stays, as perhaps anyone's.
        let theirs =
            |lineage: &disk::Lineage| lineage.uid.as_ref().is_some_and(|uid| *uid != identity);
        let mut gone: Vec<_> = inner
            .past
            .iter()
            .filter(|lineage| theirs(lineage))
            .map(|lineage| disk::Revocation::through(lineage, lineage.last))
            .collect();
        // Read through this very connection to be another: what it recorded
        // so far goes, and it records from here on as the one read now.
        let replaced_current = theirs(&inner.current);
        if replaced_current {
            gone.push(disk::Revocation::through(
                &inner.current,
                inner.store.newest(),
            ));
            inner.current.first = inner.store.newest() + 1;
            inner.current.recording = Some(uuid::Uuid::new_v4());
            inner.current.last_row_at = None;
        }
        if another || !gone.is_empty() {
            publishing.replaced(&identity);
            inner.past.retain(|lineage| !theirs(lineage));
            inner
                .store
                .retain(|row| !gone.iter().any(|revoked| revoked.contains(row.seq)));
            inner.store.forget_let_go();
            inner.earlier = SpanSets::default();
            if replaced_current || inner.interim {
                inner.stop_recording();
                inner.spans = SpanSets::default();
            }
            inner.disk_let_go = LetGoes::default();
            inner.pending.forget(&gone);
            inner.pending.drop.extend(gone);
            inner.epoch += 1;
            inner.told.rows = true;
        }
        if !inner.interim {
            if let Some(previous) = inner
                .previous
                .take()
                .filter(|previous| previous.uid == identity)
            {
                if let Some(range) = inner.past.last_mut().filter(|r| r.first == previous.first) {
                    range.uid = Some(previous.uid);
                }
            }
            inner.current.uid = Some(identity.clone());
        }
        if inner.identity.as_deref() != Some(&identity) || inner.checked != Identity::Known {
            inner.identity = Some(identity);
            inner.checked = Identity::Known;
            inner.told.spans = true;
        }
        inner.attribution += 1;
        another
    }

    /// Which cluster this name is could not be read: nothing is dropped, and
    /// what was kept from an earlier run is said to be perhaps another's.
    pub fn not_identified(&self, message: String) {
        let mut inner = self.inner.lock();
        if inner.checked != Identity::Known {
            inner.checked = Identity::Unknown { message };
            inner.attribution += 1;
            inner.told.spans = true;
        }
    }

    /// The client behind the name was replaced, perhaps by another
    /// cluster's: whether what is held is this cluster's is checked again,
    /// and so is what is recorded next, held or not. Nothing is dropped; the
    /// next check decides.
    fn unchecked(&self, connection: Connection) {
        let mut inner = self.inner.lock();
        inner.previous = inner.current.uid.clone().map(|uid| Previous {
            connection: inner.connection,
            uid,
            first: inner.store.newest() + 1,
        });
        inner.connection = connection;
        inner.stop_recording();
        inner.reconnected(Self::now());
        inner.interim = true;
        if inner.checked == Identity::Known {
            inner.checked = Identity::NotChecked;
        }
        inner.told.spans = true;
    }

    #[cfg(test)]
    fn handed_over(&self) {
        let _ = self.inner.lock().handed_over();
    }

    /// Which cluster this name is could not be settled: the client kept
    /// changing while it was read. What is held is said to be perhaps
    /// another's until a read through the client held settles it; nothing
    /// is dropped. A check that already did stands: a reconnect since would
    /// have unchecked it.
    pub fn unsettled(&self) {
        let mut inner = self.inner.lock();
        if inner.checked != Identity::Known {
            inner.checked = Identity::Unsettled;
            inner.attribution += 1;
            inner.told.spans = true;
        }
    }

    /// One page of what was recorded.
    #[must_use]
    pub fn page(&self, query: &TimelineQuery) -> TimelinePage {
        let inner = self.inner.lock();
        let (rows, more) = inner.store.page(query);
        let current = &inner.current;
        let mut vouched: Vec<SeqStretch> = inner
            .past
            .iter()
            .filter(|lineage| inner.vouches(lineage))
            .map(|lineage| SeqStretch {
                first: lineage.first,
                last: Some(lineage.last),
            })
            .collect();
        if !inner.interim {
            vouched.push(SeqStretch {
                first: current.first,
                last: None,
            });
        }
        let sure: Vec<(i64, i64)> = inner
            .past
            .iter()
            .filter(|lineage| inner.vouches(lineage))
            .map(|lineage| (lineage.from, lineage.to))
            .collect();
        let before = inner.store.oldest().is_some_and(|seq| seq < current.first)
            || !inner.earlier.followed.is_empty()
            || !inner.earlier.meta.is_empty();
        let mut spans = if sure.is_empty() {
            SpanSets::default()
        } else {
            inner.earlier.without(&unvouched(sure, current.from))
        };
        if !inner.interim {
            spans.extend(inner.spans.clone());
        }
        TimelinePage {
            rows,
            down: inner.down.values().min_by_key(|issue| issue.at).cloned(),
            more,
            newest: inner.store.newest(),
            spans,
            let_go: inner.store.let_go(),
            keeping: inner.keeping.clone(),
            unreadable: inner.unreadable,
            epoch: inner.epoch,
            identity: if before {
                inner.checked.clone()
            } else {
                Identity::Known
            },
            vouched,
            attribution: inner.attribution,
        }
    }

    /// Everything recorded is forgotten, here and on disk, and said to
    /// have been cleared.
    fn clear(&self) {
        let mut inner = self.inner.lock();
        inner.store.clear(Self::now());
        inner.epoch += 1;
        inner.last_clear = inner.epoch;
        inner.blocked = None;
        inner.unreadable = 0;
        inner.current.last_row_at = None;
        inner.disk_let_go = LetGoes::default();
        inner.pending = disk::Pending {
            wipe: true,
            ..disk::Pending::default()
        };
        inner.told = Told {
            rows: true,
            spans: true,
        };
    }
}

#[derive(Clone, Copy, Default)]
pub(crate) struct FollowRequest {
    scope: u64,
    identity: u64,
}

/// Every cluster's timeline, and the task that writes them.
pub struct Timelines {
    root: Option<PathBuf>,
    keep: AtomicBool,
    clusters: DashMap<String, Arc<ClusterTimeline>>,
    events: broadcast::Sender<AppEvent>,
    writer: OnceLock<()>,
    /// The one context being recorded: the cluster on screen.
    following: Mutex<Option<follow::Follower>>,
    next_follow: Mutex<Option<FollowRequest>>,
    /// One keeping switch at a time, saved and then applied.
    keeping_turn: tokio::sync::Mutex<()>,
    /// One writer of the files at a time: a flush, or a clear.
    io: Mutex<()>,
}

impl Timelines {
    /// `root` is where timelines are kept; `None` keeps nothing on disk.
    #[must_use]
    pub fn new(root: Option<PathBuf>, keep: bool, events: broadcast::Sender<AppEvent>) -> Self {
        Self {
            root,
            keep: AtomicBool::new(keep),
            clusters: DashMap::new(),
            events,
            writer: OnceLock::new(),
            following: Mutex::new(None),
            next_follow: Mutex::new(Some(FollowRequest::default())),
            keeping_turn: tokio::sync::Mutex::new(()),
            io: Mutex::new(()),
        }
    }

    // Both ends of a follow request run under the client's lifecycle lock.
    pub(crate) fn begin_follow(&self, context: &str, retry: bool) -> Option<(FollowRequest, bool)> {
        let woken = retry && self.tell(context, follow::Control::Retry);
        let mut next = self.next_follow.lock();
        let request = next.as_mut()?;
        // Retry supersedes an earlier UID read but leaves a pending rescope in place.
        if !woken {
            request.scope += 1;
        }
        request.identity += 1;
        Some((*request, woken))
    }

    pub(crate) fn latest_scope(&self, request: FollowRequest) -> bool {
        self.next_follow
            .lock()
            .is_some_and(|latest| latest.scope == request.scope)
    }

    pub(crate) fn latest_identity(&self, request: FollowRequest) -> bool {
        self.next_follow
            .lock()
            .is_some_and(|latest| latest.identity == request.identity)
    }

    pub(crate) fn follows(&self, context: &str) -> bool {
        self.following
            .lock()
            .as_ref()
            .is_some_and(|follower| follower.context == context && !follower.control.is_closed())
    }

    /// Records `context` from what `subscription` hands over, in place of
    /// whatever was recorded before.
    pub(crate) fn follow(&self, context: String, subscription: crate::feeds::Subscription) {
        let cluster = self.cluster(&context);
        let mut following = self.following.lock();
        following.take();
        *following = Some(follow::spawn(context, cluster, subscription));
    }

    pub(crate) fn disconnect(&self, context: &str) {
        let mut following = self.following.lock();
        if following
            .as_ref()
            .is_some_and(|follower| follower.context == context)
        {
            following.take();
        }
    }

    /// Tells the follower of `context`, where it is the one recording.
    /// `false` where none is.
    pub(crate) fn tell(&self, context: &str, control: follow::Control) -> bool {
        let following = self.following.lock();
        following
            .as_ref()
            .filter(|follower| follower.context == context)
            .is_some_and(|follower| follower.tell(control))
    }

    /// Where this machine keeps timelines, beside nothing else.
    #[must_use]
    pub fn default_root() -> Option<PathBuf> {
        dirs::data_local_dir().map(|dir| dir.join("k8s-gui").join("timeline"))
    }

    #[must_use]
    pub fn keeps(&self) -> bool {
        self.keep.load(Ordering::Relaxed)
    }

    /// Keeping between restarts on or off. Off writes nothing more and
    /// deletes nothing: what is kept stays until it is cleared.
    pub fn set_keep(&self, keep: bool) {
        // Between flushes: one under way read keeping before it, and would
        // write and say "kept" after it was turned off.
        let _io = self.io.lock();
        self.keep.store(keep, Ordering::Relaxed);
        for cluster in &self.clusters {
            let mut inner = cluster.inner.lock();
            inner.keeping = keeping_of(keep, cluster.dir.as_ref(), inner.blocked.as_ref());
            if keep {
                inner.off_since = None;
            } else {
                let now = ClusterTimeline::now();
                inner.off_since.get_or_insert(now);
                if inner.pending.has_rows() {
                    let since = inner.flushed_at;
                    inner.unkept_from(since, now + 1);
                    inner.pending.rows.clear();
                    inner.pending.retry.clear();
                    inner.pending.corrections = disk::Corrections::default();
                }
            }
            inner.told.spans = true;
        }
    }

    /// A context's client was replaced by a connect or a disconnect, not a
    /// renewal: the cluster behind the name may be another one now.
    pub(crate) fn client_replaced(&self, context: &str) -> Connection {
        let connection = Connection::default();
        if self.next_follow.lock().is_some() {
            if let Some(cluster) = self.clusters.get(context) {
                cluster.unchecked(connection);
            }
        }
        connection
    }

    /// Keeping saved by `save` and then set here, as one step: two switches
    /// that meet are applied in the order they were saved, and the file and
    /// the app never disagree about whether the timeline is kept.
    ///
    /// # Errors
    ///
    /// What `save` failed with; keeping is then left as it was.
    pub async fn keep_saved<E>(
        &self,
        keep: bool,
        save: impl std::future::Future<Output = Result<(), E>>,
    ) -> Result<(), E> {
        let _turn = self.keeping_turn.lock().await;
        save.await?;
        self.set_keep(keep);
        Ok(())
    }

    /// A context's timeline, read back from disk the first time it is asked
    /// for. Blocks on the disk: call it off the window's thread.
    pub fn cluster(&self, context: &str) -> Arc<ClusterTimeline> {
        if let Some(held) = self.clusters.get(context) {
            return held.clone();
        }
        let _io = self.io.lock();
        if let Some(held) = self.clusters.get(context) {
            return held.clone();
        }
        let dir = self.root.as_ref().map(|root| disk::dir_of(root, context));
        let now = ClusterTimeline::now();
        let loaded = dir
            .as_deref()
            .map(|dir| disk::load_for(dir, now, self.keeps()))
            .unwrap_or_default();
        let mut store = Store::default();
        store.restore(loaded.rows, loaded.let_go, now);
        store.number_past(loaded.journal.high);
        let current = disk::Lineage {
            uid: None,
            recording: Some(uuid::Uuid::new_v4()),
            first: store.newest() + 1,
            last: 0,
            last_row_at: None,
            from: now,
            to: now,
        };
        let disk_let_go = loaded.let_go;
        let mut earlier = loaded.spans;
        earlier.closed();
        earlier.prune(now);
        let keeping = keeping_of(self.keeps(), dir.as_ref(), loaded.blocked.as_ref());
        let cluster = Arc::new(ClusterTimeline {
            context: context.to_string(),
            dir,
            publishing: Mutex::new(loaded.journal),
            inner: Mutex::new(Inner {
                follower: 0,
                connection: Connection::default(),
                store,
                earlier,
                spans: SpanSets::default(),
                down: std::collections::BTreeMap::new(),
                pending: disk::Pending::default(),
                keeping,
                off_since: (!self.keeps()).then_some(now),
                blocked: loaded.blocked,
                unreadable: loaded.unreadable,
                identity: loaded.identity,
                checked: Identity::NotChecked,
                past: loaded.lineages,
                current,
                interim: false,
                previous: None,
                attribution: 0,
                epoch: 0,
                last_clear: 0,
                disk_let_go,
                flushed_at: now,
                unkept: Vec::new(),
                told: Told::default(),
            }),
        });
        self.clusters.insert(context.to_string(), cluster.clone());
        cluster
    }

    /// The writer, started from the first caller inside the runtime.
    pub fn start_writer(self: &Arc<Self>) {
        if tokio::runtime::Handle::try_current().is_err() {
            return;
        }
        let mut started = false;
        self.writer.get_or_init(|| started = true);
        if !started {
            return;
        }
        let timelines = Arc::downgrade(self);
        tokio::spawn(async move {
            let mut tick = tokio::time::interval(FLUSH_EVERY);
            tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
            loop {
                tick.tick().await;
                let Some(timelines) = timelines.upgrade() else {
                    break;
                };
                if timelines.next_follow.lock().is_none() {
                    break;
                }
                let _ = tokio::task::spawn_blocking(move || timelines.flush()).await;
            }
        });
    }

    pub(crate) fn finish(&self, lifecycle: &Mutex<()>) {
        {
            // No pending or new follow can change the UID during the final write.
            let _lifecycle = lifecycle.lock();
            self.next_follow.lock().take();
            self.following.lock().take();
        }
        self.flush();
    }

    /// Writes what each cluster recorded since the last flush and tells the
    /// window, at most once per flush per cluster.
    pub fn flush(&self) {
        let clusters: Vec<Arc<ClusterTimeline>> =
            self.clusters.iter().map(|held| held.clone()).collect();
        for cluster in clusters {
            let _io = self.io.lock();
            let keep = self.keeps();
            let taken = Self::take(&cluster, keep);
            self.write(&cluster, keep, taken);
        }
    }

    /// What a cluster recorded since the last flush, taken to be written.
    fn take(cluster: &ClusterTimeline, keep: bool) -> Taken {
        let now = ClusterTimeline::now();
        let mut inner = cluster.inner.lock();
        let told = std::mem::take(&mut inner.told);
        let mut pending = std::mem::take(&mut inner.pending);
        pending.expire(now);
        let since = std::mem::replace(&mut inner.flushed_at, now);
        if !keep && cluster.dir.is_some() && pending.has_rows() {
            inner.unkept_from(since, now);
        }
        inner.unkept.retain(|(_, to)| now - to < KEEP_FOR_MS);
        let oldest = now - KEEP_FOR_MS;
        inner.past.retain(|lineage| {
            lineage.to >= oldest || lineage.last_row_at.is_some_and(|at| at >= oldest)
        });
        let state = keep.then(|| {
            let mut lineages = inner.past.clone();
            lineages.push(disk::Lineage {
                last: inner.store.newest(),
                to: now,
                ..inner.current.clone()
            });
            let mut spans = inner.earlier.without(&inner.unkept);
            spans.extend(inner.spans.without(&inner.unkept));
            disk::State {
                context: cluster.context.clone(),
                identity: inner.identity.clone(),
                spans,
                let_go: disk::merged(inner.store.let_go(), inner.disk_let_go),
                lineages,
                recovery: None,
                corrections: disk::Corrections::default(),
            }
        });
        Taken {
            pending,
            told,
            state,
            since,
            now,
            epoch: inner.epoch,
        }
    }

    /// A snapshot for a previous cluster must not replace the new one's
    /// state. Keep its unplaced rows ahead of any recorded since.
    fn write(&self, cluster: &ClusterTimeline, keep: bool, taken: Taken) {
        let Taken {
            pending,
            told,
            state,
            since,
            now,
            epoch,
        } = taken;
        let mut publishing = cluster.publishing.lock();
        let writable = {
            let mut inner = cluster.inner.lock();
            if inner.epoch != epoch {
                if inner.last_clear <= epoch {
                    inner.pending.retry_before(pending, keep);
                    inner.told.rows = true;
                }
                return;
            }
            inner.blocked.is_none() || publishing.writable
        };
        // A cluster with nothing new since is not written again: an idle
        // one was a full fsync a second, and a context merely read was a
        // folder in Settings.
        let changed = told.rows || told.spans || publishing.checkpoint_due;
        let deletes = pending.wipe || !pending.drop.is_empty();
        if let (Some(dir), true) = (&cluster.dir, writable && ((keep && changed) || deletes)) {
            let written = disk::write(dir, &pending, state.as_ref(), now, &mut publishing);
            let mut inner = cluster.inner.lock();
            inner.unreadable += std::mem::take(&mut publishing.missed);
            let next = match written {
                Ok(let_go) => {
                    inner.blocked = None;
                    inner.disk_let_go = disk::merged(inner.disk_let_go, let_go);
                    keeping_of(keep, Some(dir), None)
                }
                Err(disk::WriteFailure::BeforeAppend(error)) => {
                    let mut pending = pending;
                    let lost = pending.bound_retry(now, state.as_ref(), publishing.high);
                    if lost != LetGoes::default() {
                        inner.disk_let_go = disk::merged(inner.disk_let_go, lost);
                        inner.unkept_from(since, now.saturating_add(1));
                    }
                    inner.pending.retry_before(pending, keep);
                    inner.flushed_at = since;
                    inner.told.spans = true;
                    Keeping::Failed {
                        message: error.to_string(),
                    }
                }
                Err(disk::WriteFailure::AppendAttempted(error)) => {
                    inner.unkept_from(since, now.saturating_add(1));
                    inner.told.spans = true;
                    Keeping::Failed {
                        message: error.to_string(),
                    }
                }
            };
            if inner.keeping != next {
                inner.keeping = next;
                let _ = self.events.send(AppEvent::TimelineChanged {
                    context: cluster.context.clone(),
                    rows: false,
                    spans: true,
                });
            }
        } else if !keep {
            // Nothing written with keeping off: it is off, whatever a flush
            // that read it on before left said.
            let mut inner = cluster.inner.lock();
            if inner.keeping != Keeping::Off {
                inner.keeping = Keeping::Off;
                let _ = self.events.send(AppEvent::TimelineChanged {
                    context: cluster.context.clone(),
                    rows: false,
                    spans: true,
                });
            }
        }
        if told.rows || told.spans {
            let _ = self.events.send(AppEvent::TimelineChanged {
                context: cluster.context.clone(),
                rows: told.rows,
                spans: told.spans,
            });
        }
    }

    /// What is kept on disk, for Settings. Blocks on the disk.
    pub fn kept(&self) -> std::io::Result<Kept> {
        let _io = self.io.lock();
        let (bytes, clusters) = self.root.as_deref().map_or(Ok((0, 0)), disk::measure)?;
        Ok(Kept {
            keep: self.keeps(),
            bytes,
            clusters,
        })
    }

    /// Forgets every cluster's timeline, in memory and on disk. Blocks on
    /// the disk.
    ///
    /// # Errors
    ///
    /// The kept files could not be removed.
    pub fn clear(&self) -> std::io::Result<()> {
        let _io = self.io.lock();
        for cluster in &self.clusters {
            cluster.clear();
        }
        if let Some(root) = &self.root {
            disk::clear(root)?;
        }
        Ok(())
    }
}

/// The stretches before `from` that no connection in `sure` vouches for,
/// oldest first: watching then may have been another cluster's.
fn unvouched(mut sure: Vec<(i64, i64)>, from: i64) -> Vec<(i64, i64)> {
    sure.sort_unstable();
    let mut holes = Vec::new();
    let mut at = i64::MIN;
    for (start, end) in sure {
        if start > at {
            holes.push((at, start.min(from)));
        }
        at = at.max(end);
    }
    if at < from {
        holes.push((at, from));
    }
    holes.retain(|(start, end)| start < end);
    holes
}

#[cfg(test)]
mod tests;
