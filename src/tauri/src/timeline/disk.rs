//! A cluster's timeline on disk: `state.json`, rewritten whole, with the
//! cluster's identity, its spans and what was let go; and each class of row
//! appended to segments of its own, so a flood of normal events is pruned
//! without taking a warning or a change with it. Every file is the owner's
//! alone, written as `config.toml` is.

use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::io::{self, BufRead, BufReader, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::Once;
use std::time::{Duration, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use super::store::{Class, MAX_CHANGES, MAX_NORMAL, MAX_WARNINGS};
use super::{LetGo, LetGoes, SpanSets, TimelineRow, KEEP_FOR_MS};
use crate::config::private_file;

/// A segment past this size is closed and the next one opened.
pub(super) const SEGMENT_BYTES: u64 = 4 * 1024 * 1024;

const STATE: &str = "state.json";
const OWNER: &str = ".rubick-recovery-v1";
const FIRST_LOOKS: &str = "recovered-times-v1";

/// Segments each class keeps; past them the oldest goes.
const fn segments_of(class: Class) -> usize {
    match class {
        Class::Changes => 8,
        Class::Warnings | Class::Normal => 4,
    }
}

const fn stem(class: Class) -> &'static str {
    match class {
        Class::Changes => "changes",
        Class::Warnings => "warnings",
        Class::Normal => "normal",
    }
}

const CLASSES: [Class; 3] = [Class::Changes, Class::Warnings, Class::Normal];

// A backwards correction can expire before an earlier version of the same Event.
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
struct Replaced {
    #[serde(skip)]
    first: u64,
    through: u64,
    at: i64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub(super) struct Corrections {
    versions: BTreeMap<String, BTreeMap<uuid::Uuid, Replaced>>,
    confirmed: BTreeMap<uuid::Uuid, String>,
}

impl Corrections {
    pub fn note(&mut self, recording: uuid::Uuid, id: &str, first: u64, through: u64, at: i64) {
        let saved = self
            .versions
            .entry(id.to_owned())
            .or_default()
            .entry(recording)
            .or_insert(Replaced { first, through, at });
        saved.first = saved.first.min(first);
        saved.through = saved.through.max(through);
        saved.at = saved.at.max(at);
    }

    fn extend(&mut self, more: &Self, offset: u64, high: u64) {
        for (id, series) in &more.versions {
            for (&recording, prior) in series {
                if prior.first <= high {
                    self.note(
                        recording,
                        id,
                        prior.first,
                        prior.through.saturating_sub(offset),
                        prior.at,
                    );
                }
            }
        }
    }

    fn include_set(&mut self, set: &Self, offset: u64) {
        for (id, series) in &set.versions {
            for (&source, prior) in series {
                self.note(
                    source,
                    id,
                    0,
                    prior.through.saturating_add(offset),
                    prior.at,
                );
            }
        }
        self.confirmed.extend(set.confirmed.clone());
    }

    fn retain(&mut self, keep: impl Fn(&uuid::Uuid, &Replaced) -> bool) {
        let mut active = HashSet::new();
        self.versions.retain(|_, series| {
            series.retain(|recording, prior| keep(recording, prior));
            active.extend(series.keys().copied());
            !series.is_empty()
        });
        self.confirmed.retain(|id, _| active.contains(id));
    }

    // The correction can outlive the state write that would otherwise identify its source.
    fn confirm(&mut self, owners: &[Lineage]) -> bool {
        if self.is_empty() {
            return false;
        }
        let missing: HashSet<_> = self
            .versions
            .values()
            .flat_map(|series| series.keys().copied())
            .filter(|id| !self.confirmed.contains_key(id))
            .collect();
        if missing.is_empty() {
            return false;
        }
        let before = self.confirmed.len();
        for line in owners {
            if let (Some(id), Some(uid)) = (line.recording, &line.uid) {
                if missing.contains(&id) {
                    self.confirmed.insert(id, uid.clone());
                }
            }
        }
        before != self.confirmed.len()
    }

    fn expire(&mut self, oldest: i64) {
        self.retain(|_, prior| prior.at >= oldest);
    }

    fn forget(&mut self, gone: &[Revocation]) {
        if !gone.is_empty() {
            self.retain(|id, _| !gone.iter().any(|r| r.recording.as_ref() == Some(id)));
        }
    }

    fn replaces(&self, row: &TimelineRow, owners: &[Lineage]) -> bool {
        if self.versions.is_empty() || !matches!(row.what, super::RowSays::Event { .. }) {
            return false;
        }
        let Some(series) = self.versions.get(&row.id) else {
            return false;
        };
        let Some(old) = covering(owners, row.seq) else {
            return false;
        };
        series.iter().any(|(source, prior)| {
            row.seq <= prior.through
                && (old.recording == Some(*source)
                    || old.uid.as_ref().is_some_and(|uid| {
                        self.confirmed.get(source) == Some(uid)
                            || owners
                                .iter()
                                .any(|line| line.recording == Some(*source) && line.uid == old.uid)
                    }))
        })
    }

    fn is_empty(&self) -> bool {
        self.versions.is_empty()
    }
}

/// The rows recorded since the last write, and whether to start over first.
#[derive(Default)]
pub(super) struct Pending {
    pub rows: Vec<TimelineRow>,
    pub retry: Vec<(TimelineRow, i64)>,
    pub corrections: Corrections,
    pub wipe: bool,
    /// Rows by `seq` to take out of what is kept, another cluster's: done
    /// again after a failure, and nothing in them is appended.
    pub drop: Vec<Revocation>,
}

pub(super) struct Revocation {
    pub range: (u64, u64),
    pub recording: Option<uuid::Uuid>,
}

impl Revocation {
    pub fn through(lineage: &Lineage, last: u64) -> Self {
        Self {
            range: (lineage.first, last),
            recording: lineage.recording,
        }
    }

    pub fn contains(&self, seq: u64) -> bool {
        (self.range.0..=self.range.1).contains(&seq)
    }
}

impl Pending {
    fn queued(&self, now: i64) -> impl Iterator<Item = (&TimelineRow, i64)> {
        self.retry
            .iter()
            .map(|(row, at)| (row, *at))
            .chain(self.rows.iter().map(move |row| (row, now)))
    }

    pub fn has_rows(&self) -> bool {
        !self.retry.is_empty() || !self.rows.is_empty() || !self.corrections.is_empty()
    }

    pub fn forget(&mut self, gone: &[Revocation]) {
        if !gone.is_empty() {
            let keep = |row: &TimelineRow| !gone.iter().any(|r| r.contains(row.seq));
            self.corrections.forget(gone);
            self.rows.retain(keep);
            self.retry.retain(|(row, _)| keep(row));
        }
    }

    pub fn retry_before(&mut self, mut earlier: Self, keep: bool) {
        self.wipe |= earlier.wipe;
        self.drop.append(&mut earlier.drop);
        if keep {
            earlier.forget(&self.drop);
            self.corrections.extend(&earlier.corrections, 0, u64::MAX);
            self.rows.splice(..0, earlier.rows);
            earlier.retry.append(&mut self.retry);
            self.retry = earlier.retry;
        }
    }

    pub fn expire(&mut self, now: i64) {
        let oldest = now.saturating_sub(KEEP_FOR_MS);
        self.corrections.expire(oldest);
        self.retry
            .retain(|(row, at)| row.at >= oldest && *at >= oldest);
    }

    // Only failed packets count against the retry budget. Preserve their original write time.
    pub fn bound_retry(&mut self, now: i64, state: Option<&State>, high: u64) -> LetGoes {
        let mut lost = LetGoes::default();
        let Some(state) = state.filter(|_| !self.rows.is_empty() || !self.corrections.is_empty())
        else {
            return lost;
        };
        self.retry.extend(
            std::mem::take(&mut self.rows)
                .into_iter()
                .map(|row| (row, now)),
        );
        // An Event's latest correction can move its time backwards. Connections can be revoked independently.
        let mut seen = HashSet::new();
        let mut replaced = HashSet::new();
        for (row, _) in self.retry.iter().rev() {
            if matches!(row.what, super::RowSays::Event { .. })
                && covering(&state.lineages, row.seq)
                    .and_then(|line| line.recording)
                    .is_some_and(|id| !seen.insert((id, row.id.as_str())))
            {
                replaced.insert(row.seq);
            }
        }
        self.retry.retain(|(row, _)| {
            !replaced.contains(&row.seq) && !self.corrections.replaces(row, &state.lineages)
        });
        self.corrections.retain(|_, prior| prior.first <= high);
        self.expire(now);
        let caps = [MAX_CHANGES, MAX_WARNINGS, MAX_NORMAL];
        #[cfg(test)]
        let caps = RETRY_CAPS.get().unwrap_or(caps);
        for ((class, cap), slot) in CLASSES.into_iter().zip(caps).zip([
            &mut lost.changes,
            &mut lost.warnings,
            &mut lost.normal,
        ]) {
            if self.retry.len() <= cap {
                continue;
            }
            let mut keys: Vec<_> = self
                .retry
                .iter()
                .filter(|(row, _)| Class::of(&row.what) == class)
                .map(|(row, _)| (row.at, row.seq))
                .collect();
            if keys.len() > cap {
                let boundary = keys.len() - cap - 1;
                let cut = *keys.select_nth_unstable(boundary).1;
                self.retry
                    .retain(|(row, _)| Class::of(&row.what) != class || (row.at, row.seq) > cut);
                *slot = Some(LetGo {
                    before: cut.0,
                    cleared: false,
                });
            }
        }
        if self.retry.capacity() > 2 * caps.iter().sum::<usize>() {
            self.retry.shrink_to_fit();
        }
        lost
    }
}

fn dropped(drop: &[(u64, u64)], seq: u64) -> bool {
    drop.iter()
        .any(|(first, last)| (*first..=*last).contains(&seq))
}

/// The rows numbered inside `drop` taken out of every segment: what was
/// kept and is not another cluster's stays, and nothing held only in
/// memory is written by it.
fn drop_rows(
    root: &Path,
    held: &Segments,
    drop: &[(u64, u64)],
    times: &mut EventTimes,
    now: i64,
) -> io::Result<()> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Numbered {
        seq: u64,
        at: Option<i64>,
        recorded_at: Option<i64>,
    }
    for (&class, list) in held {
        for (_, path) in list {
            let text = std::fs::read_to_string(path)?;
            let mut changed = false;
            let mut remaining = Vec::new();
            for line in text.lines() {
                let row = serde_json::from_str::<Numbered>(line).ok();
                if row.as_ref().is_some_and(|row| dropped(drop, row.seq)) {
                    changed = true;
                } else {
                    remaining.push((line, row));
                }
            }
            if !changed {
                continue;
            }
            if regular(path)?.permissions().readonly() {
                return Err(io::ErrorKind::PermissionDenied.into());
            }
            let events = class != stem(Class::Changes);
            let mut legacy = LegacyClock::new(path, modified_ms(path), now);
            let mut repair = None;
            if events {
                let dates = remaining
                    .iter()
                    .filter_map(|(_, row)| row.as_ref())
                    .map(|r| r.recorded_at);
                repair = Repair::open(root, path, legacy, dates, || {
                    Sha256::digest(text.as_bytes()).into()
                })?;
                if let Some(record) = &repair {
                    legacy = record.clock;
                }
            }
            let mut kept = String::with_capacity(text.len());
            let mut clock = EventTime::default();
            for (line, row) in remaining {
                if let Some(row) = row.filter(|_| events) {
                    if let Some(at) = row.at.filter(|at| valid_event_time(*at)) {
                        let recorded = legacy.recorded(at);
                        clock.include(at, row.recorded_at.or(recorded), None)?;
                        if row.recorded_at.is_none() {
                            let mut value: serde_json::Value =
                                serde_json::from_str(line).map_err(io::Error::other)?;
                            value["recordedAt"] = recorded.into();
                            kept.push_str(&value.to_string());
                            kept.push('\n');
                            continue;
                        }
                    }
                }
                kept.push_str(line);
                kept.push('\n');
            }
            private_file::write(path, kept.as_bytes())?;
            if let Some(stored) = repair {
                stored.forget();
            }
            if events {
                clock.protect(path, modified_ms(path));
                times.insert(path.clone(), clock);
            }
        }
    }
    Ok(())
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct State {
    pub context: String,
    pub identity: Option<String>,
    pub spans: SpanSets,
    pub let_go: LetGoes,
    /// Read leniently: a list that does not parse vouches for nothing.
    #[serde(default, deserialize_with = "lenient")]
    pub lineages: Vec<Lineage>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub recovery: Option<Recovery>,
    #[serde(default, skip_serializing_if = "Corrections::is_empty")]
    pub corrections: Corrections,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(super) struct Recovery {
    from: i64,
    retired: bool,
    // A revoked confirmation must not become an unknown row just because its file was unreadable.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    owners: BTreeMap<uuid::Uuid, Option<Confirmation>>,
    // Local to the original set, even if an unreadable earlier file changes its global offset.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    removed: BTreeMap<usize, BTreeSet<(u64, u64)>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Confirmation {
    uid: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    through: Option<i64>,
}

impl Recovery {
    fn revoke_others(&mut self, current: Option<&str>) {
        self.retired = true;
        for owner in self.owners.values_mut() {
            if owner.as_ref().map(|proof| proof.uid.as_str()) != current {
                *owner = None;
            }
        }
    }
}

/// One stretch of recording through one connection, from a start or a
/// reconnect to the next. The cluster read through it vouches for its rows
/// and its watching; one never read vouches for nothing, in any later run.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Lineage {
    /// The `kube-system` uid read through this connection.
    #[serde(default)]
    pub uid: Option<String>,
    // A flush can split one connection across sets, including before its UID is known.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub recording: Option<uuid::Uuid>,
    /// Its first and last row, by `seq`.
    pub first: u64,
    pub last: u64,
    pub from: i64,
    pub to: i64,
    // Event time comes from the cluster. It can outlive the observation
    // interval but must never extend the stretch we claim to have watched.
    #[serde(skip)]
    pub last_row_at: Option<i64>,
}

impl Lineage {
    pub fn recorded(&mut self, at: i64) {
        self.last_row_at = Some(self.last_row_at.map_or(at, |last| last.max(at)));
    }
}

fn lenient<'de, D: serde::Deserializer<'de>>(read: D) -> Result<Vec<Lineage>, D::Error> {
    let value = serde_json::Value::deserialize(read)?;
    Ok(serde_json::from_value(value).unwrap_or_default())
}

/// The rollback reader needs to tolerate clusters up to ten minutes ahead.
const CLOCK_LEAD_MS: i64 = 10 * 60 * 1000;

pub(super) fn retained_at(at: i64, recorded: i64) -> i64 {
    at.min(recorded.saturating_add(CLOCK_LEAD_MS))
}

#[derive(Serialize, Deserialize)]
struct Origin {
    recording: uuid::Uuid,
    uid: Option<String>,
}

fn covering(lineages: &[Lineage], seq: u64) -> Option<&Lineage> {
    lineages
        .get(lineages.partition_point(|range| range.last < seq))
        .filter(|range| range.first <= seq)
}

fn origin(lineages: &[Lineage], seq: u64) -> Option<Origin> {
    let line = covering(lineages, seq)?;
    Some(Origin {
        recording: line.recording?,
        uid: line.uid.clone(),
    })
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Stored<T> {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    recorded_at: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    origin: Option<Origin>,
    #[serde(flatten)]
    row: T,
}

#[derive(Default)]
struct EventTime {
    latest: Option<i64>,
    retained: Option<i64>,
    limit: Option<i64>,
    compatible: Option<i64>,
    legacy_ahead: bool,
    checked: Option<(u64, std::time::SystemTime)>,
}

impl EventTime {
    fn include(&mut self, at: i64, written: Option<i64>, legacy: Option<i64>) -> io::Result<i64> {
        let local = written.or(legacy).ok_or(io::ErrorKind::InvalidData)?;
        let kept = retained_at(at, local);
        self.latest = self.latest.max(Some(at));
        self.retained = self.retained.max(Some(kept));
        self.limit = self.limit.max(Some(local.saturating_add(CLOCK_LEAD_MS)));
        if kept == at {
            self.compatible = self.compatible.max(Some(at));
        } else if written.is_none() {
            self.legacy_ahead = true;
        }
        Ok(kept)
    }

    fn age(&self, modified: Option<i64>) -> Option<i64> {
        self.retained
            .max(modified.map(|m| m.min(self.limit.unwrap_or(m))))
    }

    fn protect(&self, path: &Path, modified: Option<i64>) {
        // Old rows without a local clock use mtime itself as their anchor.
        if !self.legacy_ahead {
            if let Some(at) = self.compatible {
                protect_event_time(path, modified, at);
            }
        }
    }
}

type EventTimes = BTreeMap<PathBuf, EventTime>;

#[cfg(test)]
pub(super) fn last_event(journal: &Journal, path: &Path) -> Option<i64> {
    journal.times.get(path)?.latest
}

#[derive(Default)]
struct Archive {
    index: usize,
    offset: u64,
    blocked: bool,
    retired: Vec<(u64, u64)>,
}

#[derive(Default)]
pub(super) struct Journal {
    times: EventTimes,
    corrections: Corrections,
    sealed: Vec<Archive>,
    index: usize,
    offset: u64,
    pub high: u64,
    recovery: Option<Recovery>,
    replacement: Option<String>,
    pub checkpoint_due: bool,
    opened: Option<i64>,
    isolate: bool,
    pub writable: bool,
    pub missed: usize,
}

impl Journal {
    fn archive(&mut self, blocked: bool, now: i64, next: usize) {
        self.sealed.push(Archive {
            index: self.index,
            offset: self.offset,
            blocked,
            ..Archive::default()
        });
        self.corrections = Corrections::default();
        self.index = next;
        self.offset = self.high;
        self.recovery = Some(Recovery {
            from: self.opened.unwrap_or(now),
            retired: false,
            owners: BTreeMap::new(),
            removed: BTreeMap::new(),
        });
        self.isolate = false;
    }

    pub fn replaced(&mut self, uid: &str) {
        self.replacement = Some(uid.to_owned());
    }
}

/// What was read back from one cluster's folder.
#[derive(Default)]
pub(super) struct Loaded {
    recovered: BTreeSet<usize>,
    prior_corrections: Corrections,
    pub blocked: Option<String>,
    pub journal: Journal,
    pub rows: Vec<TimelineRow>,
    pub spans: SpanSets,
    pub let_go: LetGoes,
    pub identity: Option<String>,
    pub lineages: Vec<Lineage>,
    pub unreadable: usize,
}

impl Loaded {
    // An append can outlive its state write. Only consecutive witnessed numbers may be joined.
    fn recover_tail(&mut self, mut tail: Vec<(u64, i64, Origin)>) {
        if tail.is_empty() {
            return;
        }
        tail.sort_unstable_by_key(|(seq, _, _)| *seq);
        // Keep the tail a point: a new row proves no watching since the last checkpoint.
        let saved = self.lineages.len();
        for (seq, at, by) in tail {
            if let Some(last) = self.lineages[saved..].last_mut().filter(|last| {
                last.recording == Some(by.recording)
                    && last.uid == by.uid
                    && last.last.checked_add(1) == Some(seq)
            }) {
                last.last = seq;
                last.to = last.to.max(at);
                last.from = last.to;
            } else {
                self.lineages.push(Lineage {
                    uid: by.uid,
                    recording: Some(by.recording),
                    first: seq,
                    last: seq,
                    from: at,
                    to: at,
                    last_row_at: None,
                });
            }
        }
        self.lineages.sort_by_key(|range| (range.first, range.last));
    }

    // The last saved context identity can predate an append. Only a recording can vouch for a row.
    fn resolve_owners(&mut self, recovery: Option<&Recovery>) {
        let known: BTreeMap<_, _> = self
            .lineages
            .iter()
            .filter_map(|line| Some((line.recording?, line.uid.as_ref()?.clone())))
            .collect();
        let mut gone = Vec::new();
        self.lineages.retain_mut(|range| {
            let claim = range.recording.and_then(|id| recovery?.owners.get(&id));
            let keep = match claim {
                Some(None) => false,
                Some(Some(proof)) => {
                    range.uid = Some(proof.uid.clone());
                    if let Some(through) = proof.through {
                        range.to = range.to.max(through);
                    }
                    true
                }
                None => {
                    if range.uid.is_none() {
                        range.uid = range.recording.and_then(|id| known.get(&id).cloned());
                    }
                    range.uid.is_none() || !recovery.is_some_and(|r| r.retired)
                }
            };
            if !keep {
                gone.push((range.first, range.last));
            }
            keep
        });
        if let Some(recovery) = recovery {
            let mut ceiling = self.journal.offset;
            for layer in self.journal.sealed.iter().rev() {
                if let Some(removed) = recovery.removed.get(&layer.index) {
                    let high = ceiling - layer.offset;
                    for &(first, last) in removed {
                        if first > 0 && first <= last && first <= high {
                            gone.push((layer.offset + first, layer.offset + last.min(high)));
                        }
                    }
                }
                ceiling = layer.offset;
            }
        }
        if !gone.is_empty() {
            self.journal.retire(&gone);
            self.rows.retain(|r| !dropped(&gone, r.seq));
        }
    }

    fn failed(&mut self, error: &std::io::Error) {
        self.unreadable += 1;
        self.blocked.get_or_insert_with(|| error.to_string());
    }
}

/// One cluster's folder. Named by a digest of the context name, which may
/// hold anything a file name may not.
pub(super) fn dir_of(root: &Path, context: &str) -> PathBuf {
    let digest = Sha256::digest(context.as_bytes());
    let name = digest[..16].iter().fold(String::new(), |mut name, byte| {
        use std::fmt::Write;
        let _ = write!(name, "{byte:02x}");
        name
    });
    root.join(name)
}

type Segments = BTreeMap<&'static str, Vec<(u64, PathBuf)>>;

fn directory(path: &Path) -> io::Result<bool> {
    match std::fs::symlink_metadata(path) {
        Ok(meta) if meta.is_dir() => Ok(true),
        Ok(_) => Err(io::ErrorKind::InvalidData.into()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(error),
    }
}

fn regular(path: &Path) -> io::Result<std::fs::Metadata> {
    let meta = std::fs::symlink_metadata(path)?;
    if !meta.is_file() {
        return Err(io::ErrorKind::InvalidData.into());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if meta.nlink() != 1 {
            return Err(io::ErrorKind::InvalidData.into());
        }
    }
    Ok(meta)
}

// Even a complete final JSON object may have lost its separator in a short write.
fn appendable(path: &Path) -> io::Result<bool> {
    let meta = regular(path)?;
    if meta.permissions().readonly() || meta.len() >= SEGMENT_BYTES {
        return Ok(false);
    }
    if meta.len() == 0 {
        return Ok(true);
    }
    let mut file = std::fs::File::open(path)?;
    file.seek(SeekFrom::End(-1))?;
    let mut last = [0];
    file.read_exact(&mut last)?;
    Ok(last == *b"\n")
}

fn set_dir(dir: &Path, index: usize) -> PathBuf {
    if index == 0 {
        dir.to_owned()
    } else {
        dir.join(format!("recovered-{index:06}"))
    }
}

fn recovery_index(name: &str) -> Option<usize> {
    let n: usize = name.strip_prefix("recovered-")?.parse().ok()?;
    (n > 0 && name == format!("recovered-{n:06}")).then_some(n)
}

fn owned(dir: &Path) -> io::Result<()> {
    if !directory(dir)? || regular(&dir.join(OWNER))?.len() != 0 {
        return Err(io::ErrorKind::InvalidData.into());
    }
    Ok(())
}

fn create_owned(target: &Path) -> io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        std::fs::DirBuilder::new().mode(0o700).create(target)?;
    }
    #[cfg(not(unix))]
    std::fs::create_dir(target)?;
    if let Err(error) = private_file::write(&target.join(OWNER), b"") {
        let _ = std::fs::remove_dir(target);
        return Err(error);
    }
    Ok(())
}

fn entries(dir: &Path) -> io::Result<impl Iterator<Item = io::Result<std::fs::DirEntry>>> {
    let files = std::fs::read_dir(dir)?;
    #[cfg(test)]
    let files = files.map(|entry| {
        let item = entry?;
        if FAILED_ENTRY.with(|slot| slot.borrow().as_ref() == Some(&item.path())) {
            Err(io::ErrorKind::PermissionDenied.into())
        } else {
            Ok(item)
        }
    });
    Ok(files)
}

fn segment_name(name: &str) -> Option<(&'static str, u64)> {
    let (class, number) = name.strip_suffix(".jsonl")?.rsplit_once('-')?;
    let found = CLASSES.iter().map(|c| stem(*c)).find(|s| *s == class)?;
    Some((found, number.parse().ok()?))
}

fn inventory(
    dir: &Path,
    mut issue: impl FnMut(io::Error),
) -> io::Result<(Segments, BTreeSet<usize>)> {
    let mut out = Segments::new();
    let mut recovered = BTreeSet::new();
    if !directory(dir)? {
        return Ok((out, recovered));
    }
    for entry in entries(dir)? {
        let path = match entry {
            Ok(entry) => entry.path(),
            Err(error) => {
                issue(error);
                continue;
            }
        };
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if let Some(index) = recovery_index(name) {
            recovered.insert(index);
            continue;
        }
        let Some((class, number)) = segment_name(name) else {
            continue;
        };
        if let Err(error) = regular(&path) {
            issue(error);
            continue;
        }
        out.entry(class).or_default().push((number, path));
    }
    for list in out.values_mut() {
        list.sort();
    }
    Ok((out, recovered))
}

fn scan_set(dir: &Path, index: usize, mut issue: impl FnMut(io::Error)) -> io::Result<Segments> {
    if index != 0 {
        owned(dir)?;
    }
    let (found, _) = inventory(dir, &mut issue)?;
    if let Err(error) = regular(&dir.join(STATE)) {
        if error.kind() != io::ErrorKind::NotFound {
            issue(error);
        }
    }
    Ok(found)
}

fn segments(dir: &Path, index: usize) -> io::Result<Segments> {
    let mut fault = None;
    let found = scan_set(dir, index, |e| fault = Some(e))?;
    fault.map_or(Ok(found), Err)
}

fn millis(time: std::time::SystemTime) -> Option<i64> {
    i64::try_from(time.duration_since(UNIX_EPOCH).ok()?.as_millis()).ok()
}

fn modified_ms(path: &Path) -> Option<i64> {
    millis(regular(path).ok()?.modified().ok()?)
}

#[derive(Clone, Copy, Serialize, Deserialize)]
struct LegacyClock {
    local: Option<i64>,
    through: Option<i64>,
}

impl LegacyClock {
    fn new(path: &Path, modified: Option<i64>, now: i64) -> Self {
        let through = now.saturating_add(CLOCK_LEAD_MS);
        if modified.is_some_and(|at| at <= through) {
            return Self {
                local: modified,
                through: None,
            };
        }
        let local = regular(path).ok().and_then(|meta| {
            let created = meta.created().ok().and_then(millis);
            #[cfg(unix)]
            let created = created.or_else(|| {
                use std::os::unix::fs::MetadataExt;
                meta.ctime()
                    .checked_mul(1000)?
                    .checked_add(meta.ctime_nsec() / 1_000_000)
            });
            created
        });
        Self {
            local,
            through: Some(through),
        }
    }

    fn recorded(self, at: i64) -> Option<i64> {
        // The creation time of a file can predate an append by weeks.
        if self.through.is_some_and(|upper| at <= upper) {
            self.local.max(Some(at))
        } else {
            self.local
        }
    }
}

fn has_first_looks(root: &Path) -> bool {
    let dir = root.join(FIRST_LOOKS);
    match directory(&dir) {
        Ok(false) => false,
        Err(_) => true,
        Ok(true) => std::fs::read_dir(dir).map_or(true, |mut files| {
            files.any(|file| file.map_or(true, |file| file.file_name() != OWNER))
        }),
    }
}

struct Repair {
    path: PathBuf,
    marker: PathBuf,
    clock: LegacyClock,
    digest: [u8; 32],
    first: bool,
    uncertain: Vec<usize>,
}

impl Repair {
    fn open(
        root: &Path,
        path: &Path,
        clock: LegacyClock,
        mut dates: impl Iterator<Item = Option<i64>>,
        digest: impl FnOnce() -> [u8; 32],
    ) -> io::Result<Option<Self>> {
        if dates.all(|date| date.is_some()) || (clock.through.is_none() && !has_first_looks(root)) {
            return Ok(None);
        }
        let digest = digest();
        let relative = path.strip_prefix(root).map_err(io::Error::other)?;
        let mut key = Sha256::new();
        key.update(relative.as_os_str().as_encoded_bytes());
        key.update(digest);
        let dir = root.join(FIRST_LOOKS);
        let marker = dir.join(format!("{:x}.json", key.finalize()));
        let mut earlier = None;
        if directory(&dir)? {
            owned(&dir)?;
            match regular(&marker) {
                Ok(_) => {
                    let saved: LegacyClock = serde_json::from_slice(&std::fs::read(&marker)?)
                        .map_err(io::Error::other)?;
                    if saved.through.is_none() {
                        return Err(io::ErrorKind::InvalidData.into());
                    }
                    earlier = Some(saved);
                }
                Err(error) if error.kind() == io::ErrorKind::NotFound => {}
                Err(error) => return Err(error),
            }
        }
        let clock = earlier.unwrap_or(clock);
        Ok(clock.through.map(|_| Self {
            path: path.to_path_buf(),
            marker,
            clock,
            digest,
            first: earlier.is_none(),
            uncertain: Vec::new(),
        }))
    }

    fn checked_text(&self) -> io::Result<String> {
        regular(&self.path)?;
        let text = std::fs::read_to_string(&self.path)?;
        let actual: [u8; 32] = Sha256::digest(text.as_bytes()).into();
        if actual != self.digest {
            return Err(io::ErrorKind::InvalidData.into());
        }
        Ok(text)
    }

    // Remember the first horizon even when the segment itself must stay untouched.
    fn postpone(&self) -> io::Result<()> {
        self.checked_text()?;
        let dir = self.marker.parent().ok_or(io::ErrorKind::InvalidInput)?;
        if directory(dir)? {
            owned(dir)?;
        } else {
            let root = dir.parent().ok_or(io::ErrorKind::InvalidInput)?;
            if std::fs::symlink_metadata(root)?.permissions().readonly() {
                return Err(io::ErrorKind::PermissionDenied.into());
            }
            create_owned(dir)?;
        }
        if !matches!(regular(&self.marker), Err(error) if error.kind() == io::ErrorKind::NotFound) {
            return Err(io::ErrorKind::AlreadyExists.into());
        }
        let bytes = serde_json::to_vec(&self.clock).map_err(io::Error::other)?;
        private_file::write(&self.marker, &bytes)
    }

    fn forget(&self) {
        if self.first {
            return;
        }
        if let Err(error) = self.remove_marker() {
            tracing::warn!(kind = ?error.kind(), "Could not remove a redundant timeline date.");
        }
    }

    fn remove_marker(&self) -> io::Result<()> {
        let dir = self.marker.parent().ok_or(io::ErrorKind::InvalidInput)?;
        owned(dir)?;
        regular(&self.marker)?;
        if std::fs::symlink_metadata(dir)?.permissions().readonly() {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        std::fs::remove_file(&self.marker)
    }

    fn save(&self) -> io::Result<()> {
        let metadata = regular(&self.path)?;
        if metadata.permissions().readonly() {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        let text = self.checked_text()?;
        let mut stamped = String::with_capacity(text.len());
        for line in text.split_inclusive('\n') {
            let value: serde_json::Value = serde_json::from_str(line).map_err(io::Error::other)?;
            if let Some(recorded) = value.get("recordedAt") {
                if !recorded.is_i64() {
                    return Err(io::ErrorKind::InvalidData.into());
                }
                stamped.push_str(line);
                continue;
            }
            let at = value
                .get("at")
                .and_then(serde_json::Value::as_i64)
                .ok_or(io::ErrorKind::InvalidData)?;
            if value
                .pointer("/what/says")
                .and_then(serde_json::Value::as_str)
                != Some("event")
            {
                return Err(io::ErrorKind::InvalidData.into());
            }
            let recorded = self.clock.recorded(at).ok_or(io::ErrorKind::InvalidData)?;
            let start = line.find('{').ok_or(io::ErrorKind::InvalidData)? + 1;
            // Keep every original byte, including fields a newer writer may have added.
            stamped.push_str(&line[..start]);
            stamped.push_str("\"recordedAt\":");
            stamped.push_str(&recorded.to_string());
            stamped.push(',');
            stamped.push_str(&line[start..]);
        }
        private_file::write(&self.path, stamped.as_bytes())
    }
}

fn valid_event_time(at: i64) -> bool {
    chrono::DateTime::from_timestamp_millis(at).is_some()
}

#[cfg(test)]
thread_local! {
    pub(super) static FAIL_CHECKPOINT: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
    pub(super) static CUT_APPEND: std::cell::Cell<Option<bool>> = const { std::cell::Cell::new(None) };
    pub(super) static RETRY_CAPS: std::cell::Cell<Option<[usize; 3]>> = const { std::cell::Cell::new(None) };
    pub(super) static FAIL_AFTER_APPEND: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
    pub(super) static FAIL_FINAL_STATE: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
    pub(super) static FAILED_ENTRY: std::cell::RefCell<Option<PathBuf>> = const { std::cell::RefCell::new(None) };
    pub(super) static SET_TIME_AS: std::cell::Cell<Option<Result<std::time::SystemTime, io::ErrorKind>>> =
        const { std::cell::Cell::new(None) };
    pub(super) static FAIL_TIME_CHECK: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

// Older releases decide whether to read or delete a segment solely by mtime.
fn protect_event_time(path: &Path, modified: Option<i64>, latest: i64) {
    if latest == i64::MIN || modified.is_some_and(|at| at >= latest) {
        return;
    }
    if let Err(error) = set_event_time(path, latest) {
        static FAILED: Once = Once::new();
        FAILED.call_once(|| {
            tracing::warn!(
                kind = ?error.kind(),
                "Could not set a timeline timestamp. Older releases may discard events early."
            );
        });
    }
}

fn set_event_time(path: &Path, latest: i64) -> io::Result<()> {
    let millis = u64::try_from(latest).map_err(|_| io::ErrorKind::InvalidData)?;
    let target = UNIX_EPOCH
        .checked_add(Duration::from_millis(millis))
        .ok_or(io::ErrorKind::InvalidData)?;
    let mut options = std::fs::File::options();
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW);
    }
    let file = options.write(true).open(path)?;
    let before = file.metadata()?.modified()?;
    if before < target {
        let requested = target;
        #[cfg(test)]
        let requested = SET_TIME_AS.get().transpose()?.unwrap_or(requested);
        file.set_modified(requested)?;
        let observed = file.metadata().and_then(|meta| meta.modified());
        #[cfg(test)]
        let observed = if FAIL_TIME_CHECK.get() {
            Err(io::ErrorKind::Unsupported.into())
        } else {
            observed
        };
        match observed {
            Ok(actual) if actual >= target => return Ok(()),
            Ok(_) => {
                static CLIPPED: Once = Once::new();
                CLIPPED.call_once(|| tracing::warn!(
                    "A timeline timestamp was rounded down. Older releases may discard events early."
                ));
            }
            Err(error) => {
                static UNVERIFIED: Once = Once::new();
                UNVERIFIED.call_once(|| tracing::warn!(
                    kind = ?error.kind(),
                    "Could not read back a timeline timestamp. Older releases may discard events early."
                ));
            }
        }
        file.set_modified(before)?;
    }
    Ok(())
}

fn load_set(root: &Path, dir: &Path, now: i64, keep: bool) -> Loaded {
    let mut loaded = Loaded::default();
    let state_path = dir.join(STATE);
    match regular(&state_path).and_then(|_| std::fs::read(&state_path)) {
        Ok(text) => match serde_json::from_slice::<State>(&text) {
            Ok(state) => {
                loaded.spans = state.spans;
                loaded.let_go = state.let_go;
                loaded.identity = state.identity;
                loaded.lineages = state.lineages;
                loaded.journal.recovery = state.recovery;
                loaded.journal.corrections = state.corrections;
                loaded
                    .journal
                    .corrections
                    .expire(now.saturating_sub(KEEP_FOR_MS));
            }
            Err(_) => loaded.failed(&io::ErrorKind::InvalidData.into()),
        },
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) => loaded.failed(&error),
    }
    loaded.journal.high = loaded
        .lineages
        .iter()
        .map(|lineage| lineage.last)
        .max()
        .unwrap_or(0);
    let held = match inventory(dir, |e| loaded.failed(&e)) {
        Ok((held, recovered)) => {
            loaded.recovered = recovered;
            held
        }
        Err(error) => {
            loaded.failed(&error);
            return loaded;
        }
    };
    let oldest = now.saturating_sub(KEEP_FOR_MS);
    let mut repairs = Vec::new();
    let mut tail = Vec::new();
    let deferred = has_first_looks(root);
    for (class, list) in held {
        for (_, path) in list {
            let events = class != stem(Class::Changes);
            let modified = modified_ms(&path);
            if !events && modified.is_some_and(|at| at < oldest) {
                continue;
            }
            let file = match std::fs::File::open(&path) {
                Ok(file) => file,
                Err(error) => {
                    loaded.failed(&error);
                    continue;
                }
            };
            let mut reader = BufReader::new(file);
            let mut line = String::new();
            let mut legacy = LegacyClock::new(&path, modified, now);
            let mut digest = (events && (legacy.through.is_some() || deferred)).then(Sha256::new);
            let mut rows = Vec::new();
            loop {
                line.clear();
                match reader.read_line(&mut line) {
                    Ok(0) => break,
                    Ok(_) => {}
                    Err(error) => {
                        loaded.failed(&error);
                        break;
                    }
                }
                if let Some(digest) = &mut digest {
                    digest.update(line.as_bytes());
                }
                let Ok(mut stored) = serde_json::from_str::<Stored<TimelineRow>>(&line) else {
                    loaded.unreadable += 1;
                    continue;
                };
                let seq = stored.row.seq;
                loaded.journal.high = loaded.journal.high.max(seq);
                if let Some(by) = stored
                    .origin
                    .take()
                    .filter(|_| covering(&loaded.lineages, seq).is_none())
                {
                    tail.push((
                        seq,
                        stored.recorded_at.unwrap_or(stored.row.at).min(now),
                        by,
                    ));
                }
                if events {
                    rows.push(stored);
                } else {
                    loaded.rows.push(stored.row);
                }
            }
            if !events {
                continue;
            }
            let mut repair = None;
            if let Some(digest) = digest {
                let dates = rows.iter().map(|r| r.recorded_at);
                match Repair::open(root, &path, legacy, dates, || digest.finalize().into()) {
                    Ok(found) => {
                        if let Some(record) = &found {
                            legacy = record.clock;
                        }
                        repair = found;
                    }
                    Err(error) => {
                        loaded.failed(&error);
                        rows.retain(|stored| stored.recorded_at.is_some());
                    }
                }
            }
            let start = loaded.rows.len();
            let mut clock = EventTime::default();
            for Stored {
                row, recorded_at, ..
            } in rows
            {
                if !valid_event_time(row.at) {
                    loaded.unreadable += 1;
                    continue;
                }
                let kept = match clock.include(row.at, recorded_at, legacy.recorded(row.at)) {
                    Ok(kept) => kept,
                    Err(error) => {
                        loaded.failed(&error);
                        continue;
                    }
                };
                if kept >= oldest
                    && recorded_at.is_none()
                    && legacy.local.is_none_or(|t| retained_at(row.at, t) < oldest)
                {
                    if let Some(repair) = repair.as_mut().filter(|repair| repair.first) {
                        repair.uncertain.push(loaded.rows.len());
                    }
                }
                if kept >= oldest || row.at < oldest {
                    loaded.rows.push(row);
                }
            }
            if let Some(repair) = repair {
                repairs.push(repair);
            }
            if clock.age(modified).is_some_and(|at| at < oldest) {
                loaded.rows.truncate(start);
            }
            loaded.journal.times.insert(path, clock);
        }
    }
    if !repairs.is_empty() {
        let complete = loaded.unreadable == 0;
        let mut missing = BTreeSet::new();
        for repair in repairs {
            let saved = if keep && complete {
                repair.save()
            } else {
                Err(io::ErrorKind::InvalidData.into())
            };
            if let Err(error) = saved {
                if keep || !complete {
                    loaded.blocked.get_or_insert_with(|| error.to_string());
                }
                if keep && repair.first {
                    match repair.postpone() {
                        Ok(()) => continue,
                        Err(failure) => {
                            tracing::warn!(kind = ?failure.kind(), "Could not keep a timeline date.");
                        }
                    }
                }
                if !repair.uncertain.is_empty() {
                    loaded.failed(&error);
                }
                missing.extend(repair.uncertain);
            } else {
                if let Some(clock) = loaded.journal.times.get_mut(&repair.path) {
                    clock.legacy_ahead = false;
                }
                repair.forget();
            }
        }
        if !missing.is_empty() {
            let mut index = 0;
            loaded.rows.retain(|_| {
                let show = !missing.contains(&index);
                index += 1;
                show
            });
        }
    }
    if keep && loaded.blocked.is_none() {
        for (path, clock) in &loaded.journal.times {
            let modified = modified_ms(path);
            if clock.age(modified).is_some_and(|age| age >= oldest) {
                clock.protect(path, modified);
            }
        }
    }
    loaded.recover_tail(tail);
    loaded.rows.sort_by_key(|row| row.seq);
    let mut lineages = loaded.lineages.iter_mut().peekable();
    for row in &loaded.rows {
        while lineages.peek().is_some_and(|range| range.last < row.seq) {
            lineages.next();
        }
        if let Some(range) = lineages.peek_mut().filter(|range| range.first <= row.seq) {
            range.recorded(retained_at(row.at, range.to));
        }
    }
    loaded
}

fn renumber(row: &mut TimelineRow, seq: u64) {
    if !matches!(row.what, super::RowSays::Event { .. }) && row.id == format!("c{}", row.seq) {
        row.id = format!("c{seq}");
    }
    row.seq = seq;
}

fn shifted_ranges(ranges: &[(u64, u64)], offset: u64, high: u64) -> Vec<(u64, u64)> {
    ranges
        .iter()
        .filter_map(|&(first, last)| {
            let start = first.max(offset + 1);
            let end = last.min(high);
            (start <= end).then(|| (start - offset, end - offset))
        })
        .collect()
}

impl Loaded {
    fn resolved(mut self) -> Self {
        self.resolve_owners(None);
        let mut corrections = std::mem::take(&mut self.prior_corrections);
        corrections.include_set(&self.journal.corrections, self.journal.offset);
        if !corrections.is_empty() {
            corrections.confirm(&self.lineages);
            self.rows
                .retain(|row| !corrections.replaces(row, &self.lineages));
        }
        self
    }

    fn join(&mut self, mut next: Self, now: i64, index: usize) -> io::Result<()> {
        let offset = self.journal.high;
        let shift = |n: u64| {
            offset
                .checked_add(n)
                .filter(|n| *n < u64::MAX)
                .ok_or(io::ErrorKind::InvalidData)
        };
        let high = shift(next.journal.high)?;
        for row in &mut next.rows {
            let seq = shift(row.seq)?;
            renumber(row, seq);
        }
        for range in &mut next.lineages {
            range.first = shift(range.first)?;
            range.last = shift(range.last)?;
        }
        self.prior_corrections
            .include_set(&self.journal.corrections, self.journal.offset);
        self.journal.archive(self.journal.isolate, now, index);
        let recovery = next.journal.recovery.unwrap_or(Recovery {
            from: now,
            retired: false,
            owners: BTreeMap::new(),
            removed: BTreeMap::new(),
        });
        self.resolve_owners(Some(&recovery));
        self.journal.corrections = next.journal.corrections;
        if recovery.retired {
            self.identity = None;
            self.spans = SpanSets::default();
            self.let_go = LetGoes::default();
        }
        self.journal.recovery = Some(recovery);
        self.journal.isolate = next.blocked.is_some() || next.unreadable != 0;
        self.journal.high = high;
        self.journal.times.append(&mut next.journal.times);
        self.blocked = self.blocked.take().or(next.blocked);
        self.unreadable += next.unreadable;
        self.identity = next.identity.or_else(|| self.identity.take());
        self.let_go = merged(self.let_go, next.let_go);
        self.rows.extend(next.rows);
        self.lineages.extend(next.lineages);
        self.spans.extend(next.spans);
        Ok(())
    }
}

#[cfg(test)]
pub(super) fn load(dir: &Path, now: i64) -> Loaded {
    load_for(dir, now, true)
}

pub(super) fn load_for(dir: &Path, now: i64, keep: bool) -> Loaded {
    if let Err(error) = directory(dir) {
        let mut loaded = Loaded::default();
        loaded.failed(&error);
        return loaded.resolved();
    }
    let mut loaded = load_set(dir, dir, now, keep);
    loaded.journal.isolate = loaded.blocked.is_some() || loaded.unreadable != 0;
    loop {
        // Probe even if the listing missed a name. A removed obstruction can also leave a gap.
        let Some(next) = loaded.journal.index.checked_add(1) else {
            loaded.failed(&io::ErrorKind::InvalidData.into());
            return loaded.resolved();
        };
        let index = match std::fs::symlink_metadata(set_dir(dir, next)) {
            Ok(_) => next,
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                let Some(&known) = loaded.recovered.range(next..).next() else {
                    break;
                };
                known
            }
            Err(error) => {
                loaded.failed(&error);
                return loaded.resolved();
            }
        };
        let path = set_dir(dir, index);
        let part = match owned(&path) {
            Ok(()) => load_set(dir, &path, now, keep),
            Err(error) => {
                let mut missing = Loaded::default();
                missing.failed(&error);
                missing
            }
        };
        if let Err(error) = loaded.join(part, now, index) {
            loaded.failed(&error);
            return loaded.resolved();
        }
    }
    loaded.journal.writable = true;
    loaded.journal.opened = Some(now);
    loaded.resolved()
}

impl Journal {
    fn retire(&mut self, gone: &[(u64, u64)]) {
        let mut high = self.offset;
        for layer in self.sealed.iter_mut().rev() {
            layer
                .retired
                .extend(shifted_ranges(gone, layer.offset, high));
            high = layer.offset;
        }
    }

    fn isolate(&mut self, dir: &Path, now: i64) -> io::Result<PathBuf> {
        if !self.writable || !directory(dir)? {
            return Err(io::ErrorKind::InvalidData.into());
        }
        let next = self
            .index
            .checked_add(1)
            .ok_or(io::ErrorKind::InvalidData)?;
        let target = set_dir(dir, next);
        if std::fs::symlink_metadata(dir)?.permissions().readonly() {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        create_owned(&target)?;
        self.archive(true, now, next);
        Ok(target)
    }

    fn can_append(&mut self, path: &Path) -> bool {
        if self.times.get(path).is_some_and(|clock| clock.legacy_ahead) {
            return false;
        }
        match appendable(path) {
            Ok(allowed) => allowed,
            Err(error) => {
                self.missed += 1;
                tracing::warn!(kind = ?error.kind(), "Could not read the last timeline segment.");
                false
            }
        }
    }

    fn earlier(&mut self, dir: &Path, now: i64) -> Segments {
        let mut all = Segments::new();
        for layer in &mut self.sealed {
            let mut partial = false;
            let found = scan_set(&set_dir(dir, layer.index), layer.index, |_| partial = true);
            if !layer.blocked && (partial || found.is_err()) {
                self.missed += 1;
                layer.blocked = true;
            }
            let Ok(held) = found else { continue };
            if !layer.blocked && !layer.retired.is_empty() {
                let removal =
                    drop_rows(dir, &held, &layer.retired, &mut self.times, now).and_then(|()| {
                        checkpoint(
                            &set_dir(dir, layer.index),
                            None,
                            &layer.retired,
                            None,
                            self.replacement.as_deref(),
                            None,
                        )
                    });
                if let Err(error) = removal {
                    tracing::warn!(kind = ?error.kind(), "Could not clean an older timeline set.");
                    layer.blocked = true;
                } else {
                    layer.retired.clear();
                }
            }
            for (class, list) in held {
                all.entry(class).or_default().extend(list);
            }
        }
        all
    }

    // Only this phase may switch sets. No new row has been appended yet.
    fn prepare(
        &mut self,
        dir: &Path,
        active: &Path,
        pending: &Pending,
        state: Option<&State>,
        ranges: &[(u64, u64)],
        now: i64,
    ) -> io::Result<Segments> {
        let own = segments(active, self.index).inspect_err(|_| self.missed += 1)?;
        let gone = shifted_ranges(ranges, self.offset, u64::MAX);
        if !gone.is_empty() {
            drop_rows(dir, &own, &gone, &mut self.times, now)?;
        }
        self.retire(ranges);
        let mut held = self.earlier(dir, now);
        let mut changed = self.checkpoint_due || self.replacement.is_some() || !ranges.is_empty();
        if let Some(recovery) = &mut self.recovery {
            for layer in &self.sealed {
                if !layer.blocked {
                    changed |= recovery.removed.remove(&layer.index).is_some();
                } else if !layer.retired.is_empty() {
                    let removed = recovery.removed.entry(layer.index).or_default();
                    for &range in &layer.retired {
                        changed |= removed.insert(range);
                    }
                }
            }
            if self.replacement.is_some() {
                recovery.revoke_others(self.replacement.as_deref());
            }
            // Revocation can precede the flush that would first have saved the UID.
            recovery.owners.extend(
                pending
                    .drop
                    .iter()
                    .filter_map(|r| r.recording.map(|id| (id, None))),
            );
            if let Some(state) = state {
                for range in &state.lineages {
                    if range.first > self.offset {
                        continue;
                    }
                    if let (Some(id), Some(uid)) = (range.recording, &range.uid) {
                        // A recovered point proves who recorded the row, not a continuous watch.
                        let through = (range.from < range.to).then_some(range.to);
                        let proof = recovery.owners.entry(id).or_insert_with(|| {
                            changed = true;
                            Some(Confirmation {
                                uid: uid.clone(),
                                through,
                            })
                        });
                        if let Some(proof) = proof {
                            proof.through = proof.through.max(through);
                        }
                    }
                }
            }
        }
        self.corrections.expire(now.saturating_sub(KEEP_FOR_MS));
        self.corrections.forget(&pending.drop);
        let mut corrections = self.corrections.clone();
        let corrected = state.is_some_and(|state| {
            corrections.extend(&pending.corrections, self.offset, self.high);
            corrections.confirm(&state.lineages) || !pending.corrections.is_empty()
        });
        if self.replacement.is_some() || (self.recovery.is_some() && changed) || corrected {
            self.checkpoint_due = true;
            if state.is_some() && !directory(active)? {
                private_file::dir(active)?;
            }
            checkpoint(
                active,
                self.recovery.as_ref(),
                &gone,
                state,
                self.replacement.as_deref(),
                Some(&corrections),
            )?;
            self.corrections = corrections;
            self.checkpoint_due = false;
            self.replacement = None;
        }
        for (class, list) in own {
            held.entry(class).or_default().extend(list);
        }
        Ok(held)
    }

    fn state(&self, state: &State, let_go: LetGoes) -> State {
        let mut current = state.clone();
        current.corrections = self.corrections.clone();
        current.let_go = merged(current.let_go, let_go);
        if let Some(recovery) = &self.recovery {
            let from = recovery.from;
            current.recovery = Some(recovery.clone());
            current.spans = current.spans.without(&[(i64::MIN, from)]);
            current.lineages.retain_mut(|range| {
                if range.last <= self.offset && range.first <= self.offset {
                    return false;
                }
                // A failed scan can split one connection across two sets.
                range.from = range.from.max(from.min(range.to));
                range.first = range.first.saturating_sub(self.offset).max(1);
                range.last = range.last.saturating_sub(self.offset);
                true
            });
        }
        current
    }
}

// A new owner or a cross-set proof must reach disk before its first row.
fn checkpoint(
    dir: &Path,
    recovery: Option<&Recovery>,
    gone: &[(u64, u64)],
    state: Option<&State>,
    replacement: Option<&str>,
    corrections: Option<&Corrections>,
) -> io::Result<()> {
    let path = dir.join(STATE);
    let mut kept = match regular(&path).and_then(|meta| {
        if meta.permissions().readonly() {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        std::fs::read(path)
    }) {
        Ok(text) => serde_json::from_slice::<State>(&text).map_err(io::Error::other)?,
        Err(error)
            if error.kind() == io::ErrorKind::NotFound && recovery.is_none() && state.is_none() =>
        {
            return Ok(())
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => State::default(),
        Err(error) => return Err(error),
    };
    kept.identity = state.and_then(|saved| saved.identity.clone());
    if let Some(corrections) = corrections {
        kept.corrections = corrections.clone();
    }
    if (recovery.is_none() && state.is_none()) || replacement.is_some() {
        kept.spans = SpanSets::default();
        kept.let_go = LetGoes::default();
        kept.lineages.retain(|r| {
            (r.uid.is_none() || r.uid.as_deref() == replacement)
                && !gone
                    .iter()
                    .any(|&(first, last)| first <= r.last && r.first <= last)
        });
    }
    if let Some(active) = recovery {
        kept.recovery = Some(active.clone());
    } else if replacement.is_some() || state.is_none() {
        if let Some(earlier) = &mut kept.recovery {
            earlier.revoke_others(replacement);
        }
    }
    #[cfg(test)]
    if FAIL_CHECKPOINT.replace(false) {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    save_state(dir, &kept)
}

fn save_state(dir: &Path, state: &State) -> io::Result<()> {
    let text = serde_json::to_vec(state).map_err(io::Error::other)?;
    private_file::write(&dir.join(STATE), &text)
}

#[derive(Debug)]
pub(super) enum WriteFailure {
    BeforeAppend(io::Error),
    AppendAttempted(io::Error),
}

pub(super) fn write(
    dir: &Path,
    pending: &Pending,
    state: Option<&State>,
    now: i64,
    journal: &mut Journal,
) -> Result<LetGoes, WriteFailure> {
    let mut attempted = false;
    write_batch(dir, pending, state, now, journal, &mut attempted).map_err(|error| {
        if attempted {
            WriteFailure::AppendAttempted(error)
        } else {
            WriteFailure::BeforeAppend(error)
        }
    })
}

/// A failed scan seals that set. No number from it is ever used to append to it.
fn write_batch(
    dir: &Path,
    pending: &Pending,
    state: Option<&State>,
    now: i64,
    journal: &mut Journal,
    attempted: &mut bool,
) -> io::Result<LetGoes> {
    if pending.wipe {
        if directory(dir)? {
            std::fs::remove_dir_all(dir)?;
        }
        *journal = Journal {
            opened: Some(now),
            writable: true,
            ..Journal::default()
        };
    }
    directory(dir)?;
    let ranges: Vec<_> = pending.drop.iter().map(|r| r.range).collect();
    let isolated = journal.isolate;
    let mut active = if isolated {
        journal.isolate(dir, now)?
    } else {
        set_dir(dir, journal.index)
    };
    let mut held = match journal.prepare(dir, &active, pending, state, &ranges, now) {
        Ok(held) => held,
        Err(error) if isolated || !journal.writable => return Err(error),
        Err(error) => {
            tracing::warn!(kind = ?error.kind(), "Could not update the current timeline set.");
            active = journal.isolate(dir, now)?;
            journal.prepare(dir, &active, pending, state, &ranges, now)?
        }
    };
    let Some(state) = state else {
        return Ok(LetGoes::default());
    };
    private_file::dir(&active)?;
    let aged = prune(dir, &active, &mut held, now, &mut journal.times);
    for class in CLASSES {
        let mut lines = Vec::new();
        let mut clock = EventTime::default();
        for (row, recorded) in pending.queued(now).filter(|(row, _)| {
            Class::of(&row.what) == class
                && !dropped(&ranges, row.seq)
                && !pending.corrections.replaces(row, &state.lineages)
        }) {
            let origin = origin(&state.lineages, row.seq);
            let mut local;
            let row = if journal.offset == 0 {
                row
            } else {
                let seq = row
                    .seq
                    .checked_sub(journal.offset)
                    .filter(|n| *n > 0)
                    .ok_or(io::ErrorKind::InvalidData)?;
                local = row.clone();
                renumber(&mut local, seq);
                &local
            };
            if class != Class::Changes {
                if !valid_event_time(row.at) {
                    return Err(io::ErrorKind::InvalidData.into());
                }
                clock.include(row.at, Some(recorded), None)?;
            }
            serde_json::to_writer(
                &mut lines,
                &Stored {
                    row,
                    origin,
                    recorded_at: (class != Class::Changes).then_some(recorded),
                },
            )
            .map_err(io::Error::other)?;
            lines.push(b'\n');
        }
        if lines.is_empty() {
            continue;
        }
        let segments = held.entry(stem(class)).or_default();
        let last = segments
            .last()
            .filter(|(_, path)| path.parent() == Some(active.as_path()));
        let path = match last {
            Some((_, path)) if journal.can_append(path) => path.clone(),
            _ => {
                let next = last
                    .map_or(Some(1), |(number, _)| number.checked_add(1))
                    .ok_or(io::ErrorKind::InvalidData)?;
                let path = active.join(format!("{}-{next:06}.jsonl", stem(class)));
                if !matches!(std::fs::symlink_metadata(&path), Err(e) if e.kind() == io::ErrorKind::NotFound)
                {
                    return Err(io::ErrorKind::AlreadyExists.into());
                }
                segments.push((next, path.clone()));
                path
            }
        };
        let mut file = private_file::open_append(&path)?;
        if !*attempted {
            // Reserve numbers, not ownership. Even an error can leave part of this batch on disk.
            journal.high = journal.high.max(
                pending
                    .queued(now)
                    .map(|(row, _)| row.seq)
                    .max()
                    .unwrap_or(0),
            );
            *attempted = true;
        }
        #[cfg(test)]
        if let Some(full) = CUT_APPEND.take() {
            let end = if full {
                lines.len() - 1
            } else {
                lines.len() / 2
            };
            file.write_all(&lines[..end])?;
            return Err(io::ErrorKind::WriteZero.into());
        }
        file.write_all(&lines)?;
        #[cfg(test)]
        if FAIL_AFTER_APPEND.replace(false) {
            return Err(io::ErrorKind::WriteZero.into());
        }
        if class != Class::Changes {
            let saved = journal.times.entry(path).or_default();
            saved.latest = saved.latest.max(clock.latest);
            saved.compatible = saved.compatible.max(clock.compatible);
            saved.limit = saved.limit.max(clock.limit);
            saved.retained = saved.retained.max(clock.retained);
        }
    }
    let let_go = merged(
        aged,
        prune(dir, &active, &mut held, now, &mut journal.times),
    );
    #[cfg(test)]
    if FAIL_FINAL_STATE.replace(false) {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    save_state(&active, &journal.state(state, let_go))?;
    journal.high = journal
        .high
        .max(state.lineages.iter().map(|r| r.last).max().unwrap_or(0));
    Ok(let_go)
}

// A sealed set may regain a file we have never read. Recheck the complete file before deletion.
fn check_segment(
    root: &Path,
    path: &Path,
    class: Class,
    now: i64,
    times: &mut EventTimes,
    removing: bool,
) -> io::Result<Option<Repair>> {
    let meta = regular(path)?;
    if meta.permissions().readonly() {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    let stamp = (meta.len(), meta.modified()?);
    let mut file = std::fs::File::open(path)?;
    if !removing
        && times
            .get(path)
            .is_some_and(|clock| clock.checked == Some(stamp))
    {
        return Ok(None);
    }
    let mut text = String::new();
    file.read_to_string(&mut text)?;
    let mut dates = Vec::new();
    for line in text.lines() {
        let Stored {
            row, recorded_at, ..
        } = serde_json::from_str::<Stored<TimelineRow>>(line).map_err(io::Error::other)?;
        if Class::of(&row.what) != class {
            return Err(io::ErrorKind::InvalidData.into());
        }
        if class != Class::Changes {
            if !valid_event_time(row.at) {
                return Err(io::ErrorKind::InvalidData.into());
            }
            dates.push((row.at, recorded_at));
        }
    }
    let mut clock = EventTime::default();
    let mut repair = None;
    if !dates.is_empty() {
        let mut legacy = LegacyClock::new(path, millis(stamp.1), now);
        repair = Repair::open(
            root,
            path,
            legacy,
            dates.iter().map(|(_, date)| *date),
            || Sha256::digest(text.as_bytes()).into(),
        )?;
        if let Some(record) = &mut repair {
            if record.first {
                record.postpone()?;
                record.first = false;
            }
            legacy = record.clock;
        }
        for (at, written) in dates {
            clock.include(at, written, legacy.recorded(at))?;
        }
    }
    let after = regular(path)?;
    if (after.len(), after.modified()?) != stamp {
        return Err(io::ErrorKind::InvalidData.into());
    }
    clock.checked = Some(stamp);
    times.insert(path.to_path_buf(), clock);
    Ok(repair)
}

/// Count the independent sets as one journal, oldest set first.
fn prune(
    root: &Path,
    active: &Path,
    held: &mut Segments,
    now: i64,
    times: &mut EventTimes,
) -> LetGoes {
    let mut let_go = LetGoes::default();
    let oldest = now.saturating_sub(KEEP_FOR_MS);
    for class in CLASSES {
        let Some(list) = held.get_mut(stem(class)) else {
            continue;
        };
        let mut left = segments_of(class);
        let crowded = list.len() > left;
        list.reverse();
        list.retain(|(_, path)| {
            let modified = modified_ms(path);
            let age = |times: &EventTimes| {
                times
                    .get(path)
                    .map_or(modified, |clock| clock.age(modified))
            };
            let removing = left == 0 || age(times).is_some_and(|at| at < oldest);
            let recheck_event = class != Class::Changes
                && (path.parent() != Some(active) || !times.contains_key(path));
            let repair = if removing || crowded || recheck_event {
                let Ok(repair) = check_segment(root, path, class, now, times, removing) else {
                    return true;
                };
                repair
            } else {
                None
            };
            let at = age(times);
            let old = at.is_some_and(|at| at < oldest);
            if left > 0 && !old {
                left -= 1;
                if let Some(clock) = times.get(path).filter(|_| path.parent() == Some(active)) {
                    clock.protect(path, modified);
                }
                return true;
            }
            if std::fs::remove_file(path).is_err() {
                return true;
            }
            times.remove(path);
            if let Some(record) = repair {
                record.forget();
            }
            if !old {
                let said = LetGo {
                    before: at.unwrap_or(now),
                    cleared: false,
                };
                let slot = match class {
                    Class::Changes => &mut let_go.changes,
                    Class::Warnings => &mut let_go.warnings,
                    Class::Normal => &mut let_go.normal,
                };
                *slot = Some(slot.map_or(said, |was| LetGo {
                    before: was.before.max(said.before),
                    cleared: false,
                }));
            }
            false
        });
        list.reverse();
    }
    let_go
}

/// The later of two accounts of what each class let go.
pub(super) fn merged(a: LetGoes, b: LetGoes) -> LetGoes {
    let later = |a: Option<LetGo>, b: Option<LetGo>| match (a, b) {
        (Some(a), Some(b)) => Some(if b.before > a.before { b } else { a }),
        (a, b) => a.or(b),
    };
    LetGoes {
        changes: later(a.changes, b.changes),
        warnings: later(a.warnings, b.warnings),
        normal: later(a.normal, b.normal),
    }
}

/// How many bytes are kept, in how many clusters' folders.
pub(super) fn measure(root: &Path) -> io::Result<(u64, usize)> {
    if !directory(root)? {
        return Ok((0, 0));
    }
    let mut bytes = 0;
    let mut clusters = 0;
    for entry in entries(root)? {
        let entry = entry?;
        if !entry.file_type()?.is_dir() {
            continue;
        }
        clusters += 1;
        for file in entries(&entry.path())? {
            let file = file?;
            let kind = file.file_type()?;
            let path = file.path();
            let name = path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or_default();
            if kind.is_file() || name == STATE || segment_name(name).is_some() {
                bytes += regular(&path)?.len();
            } else if kind.is_dir() && (name == FIRST_LOOKS || recovery_index(name).is_some()) {
                owned(&path)?;
                for held in entries(&path)? {
                    bytes += regular(&held?.path())?.len();
                }
            }
        }
    }
    Ok((bytes, clusters))
}

/// Removes every cluster's folder.
pub(super) fn clear(root: &Path) -> std::io::Result<()> {
    match std::fs::remove_dir_all(root) {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(error),
        _ => Ok(()),
    }
}
