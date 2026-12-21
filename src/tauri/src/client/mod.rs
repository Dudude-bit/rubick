//! Kubernetes client management
//!
//! This module provides a client manager that handles multiple Kubernetes
//! cluster connections with support for different authentication methods.

use crate::auth::{
    cloud_login::{CliFiles, CloudSession},
    AuthMode,
};
use crate::error::{AuthError, Error, KubeErrorExt, Result};
use dashmap::DashMap;
use kube::{
    config::{KubeConfigOptions, Kubeconfig},
    Client, Config,
};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use tokio::sync::RwLock;

pub mod clock;
mod context;
pub(crate) mod edits;
mod floors;
mod hedge;
#[cfg(unix)]
pub mod open_files;
pub mod proxy;
mod references;
mod send_again;
pub mod served;
pub mod watch;
pub use context::{ContextAuth, ContextInfo};
pub use proxy::{KubectlProxy, ProxyFailure};

/// Which way a session reaches its cluster.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ConnectionPath {
    /// The app's own client with the credentials it prepared.
    Direct,
    /// Through a `kubectl proxy` the app started, kubectl holding the keys.
    KubectlProxy,
}

/// How the app's own path ended.
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum PathOutcome {
    Ok,
    Failed {
        error: String,
        failure: ConnectFailure,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ConnectFailure {
    Dns,
    Refused,
    Timeout,
    Tls,
    Credentials,
    SignIn,
    SignInTimeout,
    SignInCancelled,
    SignInWindowFailed,
    Unknown,
}

impl ConnectFailure {
    /// The variant first; the connect path flattens transport errors into
    /// `Error::Connection` text, so those are read from the cause chain that
    /// `test_connection` keeps in it.
    #[must_use]
    pub fn of(error: &Error) -> Self {
        match error {
            Error::Timeout(_) | Error::ReadDeadline { .. } => Self::Timeout,
            Error::CredentialsExpired(_) => Self::Credentials,
            Error::Auth(crate::error::AuthError::Cancelled) => Self::SignInCancelled,
            Error::Auth(crate::error::AuthError::WindowFailed) => Self::SignInWindowFailed,
            Error::Auth(_) => Self::SignIn,
            _ => Self::from_text(&error.to_string()),
        }
    }

    fn from_text(text: &str) -> Self {
        let lower = text.to_lowercase();
        let says = |words: &[&str]| words.iter().any(|word| lower.contains(word));
        if says(&[
            "dns error",
            "failed to lookup address",
            "name or service not known",
            "nodename nor servname",
            "no such host",
            "temporary failure in name resolution",
        ]) {
            Self::Dns
        } else if says(&[
            "connection refused",
            "os error 111",
            "os error 61)",
            "os error 10061",
        ]) {
            Self::Refused
        } else if says(&[
            "timed out",
            "deadline has elapsed",
            "os error 110",
            "os error 60)",
            "os error 10060",
        ]) {
            Self::Timeout
        } else if says(&["certificate", "tls", "handshake", "x509"]) {
            Self::Tls
        } else if says(&["unauthorized", "401"]) {
            Self::Credentials
        } else {
            Self::Unknown
        }
    }
}

/// An error and every cause under it, each said once: hyper's own `Display`
/// stops at "client error (Connect)", and the reason is two sources down.
pub(crate) fn with_causes(error: &(dyn std::error::Error + 'static)) -> String {
    let clean = |error: &(dyn std::error::Error + 'static)| {
        if let Some(kube) = error.downcast_ref::<kube::Error>() {
            return kube.display_clean();
        }
        // The cause under `kube::Error::Api` is the `Status`, whose Display is nginx's whole page.
        error
            .downcast_ref::<Box<kube::core::Status>>()
            .map(|status| &**status)
            .or_else(|| error.downcast_ref::<kube::core::Status>())
            .map_or_else(|| error.to_string(), crate::error::server_words)
    };
    let mut text = clean(error);
    let mut cursor = error.source();
    while let Some(cause) = cursor {
        let said = clean(cause);
        if !text.contains(&said) {
            text.push_str(": ");
            text.push_str(&said);
        }
        cursor = cause.source();
    }
    text
}

/// How the fallback ended, or why it never began.
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum ProxyOutcome {
    /// The direct path worked, or the failure was one a proxy cannot fix.
    NotTried,
    /// Nothing to fall back to: no kubectl on the search path.
    NoKubectl,
    Failed {
        error: String,
        stdout: String,
        stderr: String,
        kubectl: String,
    },
    Ok {
        port: u16,
        kubectl: String,
    },
}

/// The last attempt to reach a context, both ways, for the diagnostics
/// panel and the front door's hint.
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectAttempt {
    pub context: String,
    pub at: String,
    pub direct: PathOutcome,
    pub proxy: ProxyOutcome,
}

/// What the last kubeconfig load left behind.
#[derive(Debug, Clone, Default)]
pub struct LoadedKubeconfig {
    /// As parsed. A failed reload keeps the previous one.
    pub kubeconfig: Option<Kubeconfig>,
    /// Which file each context's name was read from, when several pinned
    /// files were merged: the first file to name something wins, and once
    /// merged nothing in the result says where any of it came from. Empty
    /// for a lookup with a single candidate.
    pub origins: HashMap<String, PathBuf>,
    /// Why the last load failed. `None` beside a `None` kubeconfig means
    /// nothing has been loaded yet, which must not be drawn as a file that
    /// would not parse.
    pub error: Option<String>,
    /// The file `kubeconfig` was read from, the first of them for a merge. A
    /// failed reload leaves it alone, as it leaves `kubeconfig`.
    pub source: Option<PathBuf>,
    /// Every file `kubeconfig` was read from, in merge order.
    pub files: Vec<PathBuf>,
    pub(crate) revision: u64,
    rebased: std::collections::HashSet<String>,
    pinned: bool,
    retry_current: bool,
    /// Taken before parsing, so a replacement during or after the read is seen.
    stamp: watch::Stamp,
    pending: Option<watch::Looked>,
    starting: Option<Starting>,
    /// What each of `files` names, in the same order. Empty for a single file.
    pub named: Vec<FileNames>,
    /// The file the load in `error` was reading, since naming the file to fix
    /// is most of the answer. Its own field: in `source` it put the parse of
    /// one file under the name of another.
    pub failed_source: Option<PathBuf>,
}

#[derive(Debug, Clone)]
struct Starting {
    oidc: Option<BoundOidc>,
    generation: u64,
    context: String,
    source: u64,
}

impl LoadedKubeconfig {
    pub(crate) fn user_file(&self, user: &str) -> Option<&std::path::Path> {
        let (first, unique) = self.user_origin(user)?;
        unique.then_some(first)
    }

    /// Merging selects the first claimant for reads. Writing also needs
    /// proof that no other file or entry claims the same name.
    fn user_origin(&self, user: &str) -> Option<(&std::path::Path, bool)> {
        let file = self.checked().ok()?;
        if let [path] = self.files.as_slice() {
            let mut matching = file.auth_infos.iter().filter(|entry| entry.name == user);
            matching.next()?;
            return Some((path.as_path(), matching.next().is_none()));
        }
        if self.files.len() != self.named.len() {
            return None;
        }
        let mut owner = None;
        for (path, names) in self.files.iter().zip(&self.named) {
            let mut matching = names.users.iter().filter(|name| *name == user);
            if matching.next().is_some() {
                let first = *owner.get_or_insert(path.as_path());
                if matching.next().is_some() || first != path.as_path() {
                    return Some((first, false));
                }
            }
        }
        owner.map(|first| (first, true))
    }

    pub(crate) fn bind_oidc(
        &self,
        context: &str,
        stamp: Option<watch::OidcStamp>,
    ) -> Option<BoundOidc> {
        let stamp = stamp?;
        let path = self
            .checked()
            .ok()
            .and_then(|file| watch::user_name(file, context))
            .and_then(|user| self.user_origin(user))
            .map(|(first, _)| first.to_owned());
        Some(BoundOidc {
            stamp,
            path,
            browser_from: None,
        })
    }

    pub(crate) fn bind_browser_oidc(
        &self,
        context: &str,
        stamp: Option<watch::OidcStamp>,
    ) -> Option<BoundOidc> {
        let mut bound = self.bind_oidc(context, stamp)?;
        bound.browser_from =
            watch::oidc(self.checked().ok()?, context).filter(|stored| *stored != bound.stamp);
        Some(bound)
    }

    pub(crate) fn for_attempt(
        &mut self,
        context: &str,
        generation: u64,
    ) -> Result<(Kubeconfig, u64)> {
        let file = self.checked()?;
        let source = watch::entry(file, context)?;
        let oidc = self.bind_oidc(context, watch::oidc(file, context));
        if let Some(started) = &self.starting {
            if started.generation == generation
                && (started.context != context || started.source != source || started.oidc != oidc)
            {
                return Err(Error::NotConnected(context.to_owned()));
            }
        }
        let file = file.clone();
        self.starting = Some(Starting {
            oidc,
            generation,
            context: context.to_owned(),
            source,
        });
        Ok((file, source))
    }

    pub(crate) fn may_land(
        &self,
        context: &str,
        generation: u64,
        source: u64,
        issued: Option<watch::OidcStamp>,
        browser_oidc: bool,
    ) -> Result<bool> {
        let file = self.checked()?;
        if watch::find_entry(file, context) != Some(source) {
            return Ok(false);
        }
        let current = self.bind_oidc(context, watch::oidc(file, context));
        if current.is_none() && issued.is_none() {
            return Ok(true);
        }
        let Some(start) = self
            .starting
            .as_ref()
            .filter(|s| s.generation == generation && s.context == context && s.source == source)
        else {
            return Ok(false);
        };
        // Only a browser login intentionally leaves the original pair on disk.
        if browser_oidc {
            return Ok(start.oidc == current);
        }
        Ok(current.as_ref().is_some_and(|now| {
            Some(now.stamp) == issued
                && start
                    .oidc
                    .as_ref()
                    .is_some_and(|prior| prior.path == now.path)
        }))
    }

    pub(crate) fn checked(&self) -> Result<&Kubeconfig> {
        if let Some(why) = &self.error {
            return Err(Error::Config(why.clone()));
        }
        self.kubeconfig
            .as_ref()
            .ok_or_else(|| Error::Config("Kubeconfig not loaded".into()))
    }

    /// A CLI opens a live path. Verify the actual contents even between watcher ticks.
    pub(crate) fn recheck(&mut self) -> Result<&Kubeconfig> {
        if !self.retry_current {
            self.checked()?;
        }
        let paths = if self.pinned {
            self.stamp.iter().map(|input| input.path.clone()).collect()
        } else {
            Vec::new()
        };
        if let Err(error) = self.load(paths) {
            return Err(Error::Config(
                self.error.clone().unwrap_or_else(|| error.to_string()),
            ));
        }
        self.checked()
    }

    fn overrides(&mut self, read: Result<Vec<PathBuf>>) -> Result<Vec<PathBuf>> {
        read.map_err(|error| {
            self.retry_current = false;
            self.failed(error.to_string(), None)
        })
    }

    pub(crate) fn needs_cli_copy(&self, context: &str) -> bool {
        self.rebased.contains(context)
    }

    fn failed(&mut self, why: String, source: Option<PathBuf>) -> Error {
        if !self.stamp.is_empty() && self.error.as_ref() != Some(&why) {
            self.pending.get_or_insert_default().layout = true;
        }
        self.error = Some(why.clone());
        self.failed_source = source;
        Error::Auth(AuthError::Kubeconfig(why))
    }

    fn missing(&mut self, path: &std::path::Path) -> Error {
        self.failed(
            format!(
                "Cannot resolve kubeconfig path {}: file not found",
                path.display()
            ),
            Some(path.to_path_buf()),
        )
    }

    /// Only the default lookup skips missing files. Keep them in the stamp
    /// since one that appears later can take precedence over a file we read.
    pub(crate) fn load(&mut self, overrides: Vec<PathBuf>) -> Result<()> {
        self.load_selected(&Lookup::current(overrides))
    }

    pub(crate) fn load_selected(&mut self, lookup: &Lookup) -> Result<()> {
        // A repair can be retried directly only when the failed read was of these same inputs.
        self.retry_current = self.pinned == (lookup.origin == "override")
            && !self.stamp.is_empty()
            && watch::same_inputs(&self.stamp, &lookup.files);
        let mut paths = Vec::new();
        for input in &lookup.files {
            match input.selected() {
                Ok(Some((target, base))) => paths.push((target.clone(), base)),
                Ok(None) if lookup.origin != "override" => {}
                Ok(None) => return Err(self.missing(&input.path)),
                Err(why) => return Err(self.failed(why.to_string(), Some(input.path.clone()))),
            }
        }
        if paths.is_empty() {
            if let Some(first) = lookup.files.first() {
                return Err(self.missing(&first.path));
            }
            let why = "Failed to read kubeconfig: there is no home directory to find it in";
            return Err(self.failed(why.to_string(), None));
        }

        let multiple = paths.len() > 1;
        let mut next = Self {
            stamp: lookup.files.clone(),
            pinned: lookup.origin == "override",
            revision: self.revision,
            ..Self::default()
        };
        let mut references = references::References::default();
        for (path, base) in paths {
            // 5.3.0 resolved pins and merges, but opened a single unpinned file by name.
            let base = if next.pinned || multiple {
                path.parent().unwrap_or(base)
            } else {
                base
            };
            let parsed = references.read(&path, base).map_err(|e| {
                self.failed(
                    format!("Failed to read kubeconfig from {}: {e}", path.display()),
                    Some(path.clone()),
                )
            })?;
            if lookup.files.len() > 1 {
                // kube merges first-wins. After the merge the losing file's
                // names are no longer available to reconstruct a CLI target.
                for context in &parsed.contexts {
                    next.origins
                        .entry(context.name.clone())
                        .or_insert_with(|| path.clone());
                }
            }
            if multiple {
                next.named.push(FileNames::of(&parsed));
            }
            next.kubeconfig = Some(match next.kubeconfig {
                None => parsed,
                Some(first) => first.merge(parsed).map_err(|e| {
                    self.failed(
                        format!("Could not merge {}: {e}", path.display()),
                        Some(path.clone()),
                    )
                })?,
            });
            next.files.push(path);
        }
        if let Some(merged) = &next.kubeconfig {
            next.rebased = references.changed_contexts(merged);
        }
        next.source = next.files.first().cloned();
        next.starting = self.starting.take();
        next.note_changes(self);
        *self = next;
        Ok(())
    }
}

/// What one merged file names: the merge keeps the first of each name and
/// nothing of where the others stood.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct FileNames {
    contexts: Vec<String>,
    clusters: Vec<String>,
    users: Vec<String>,
}

impl FileNames {
    fn of(file: &Kubeconfig) -> Self {
        Self {
            contexts: file.contexts.iter().map(|c| c.name.clone()).collect(),
            clusters: file.clusters.iter().map(|c| c.name.clone()).collect(),
            users: file.auth_infos.iter().map(|u| u.name.clone()).collect(),
        }
    }
}

/// A name a context needs, and where a file keeps names of its sort.
type Wanted<'a> = (Option<&'a str>, fn(&FileNames) -> &[String]);

/// The files a CLI needs to resolve `context`, and no other that names it.
///
/// client-go has merged same-named entries first-wins in some releases and
/// last-wins in others (kubectl 1.37 takes the first file's, helm 3.12 the
/// last's), so a CLI handed every file can act as another file's user under
/// the name on screen. Where the files it needs disagree among themselves no
/// list of them is safe, and that is an error rather than a guess.
///
/// A name the loaded kubeconfig does not hold is refused: every file handed
/// out for it is one the CLI will not find it in. That lookup is also what a
/// context name from the window is checked by, since a name such as an EKS
/// ARN is no DNS label.
fn files_for(context: &str, loaded: &LoadedKubeconfig) -> Result<Vec<PathBuf>> {
    let found = loaded
        .kubeconfig
        .as_ref()
        .map(|merged| merged.contexts.iter().find(|c| c.name == context));
    if let Some(None) = found {
        return Err(Error::Config(format!(
            "No context named \"{context}\" in the kubeconfig the app read."
        )));
    }
    let entry = found.flatten().and_then(|named| named.context.as_ref());
    let Some(entry) = entry.filter(|_| !loaded.named.is_empty()) else {
        return Ok(loaded.files.clone());
    };
    let wanted: [Wanted; 3] = [
        (Some(context), |file| &file.contexts),
        (Some(entry.cluster.as_str()), |file| &file.clusters),
        (entry.user.as_deref(), |file| &file.users),
    ];
    let names = |file: usize, (name, of): &Wanted| {
        name.is_some_and(|name| of(&loaded.named[file]).iter().any(|n| n == name))
    };
    let first: Vec<Option<usize>> = wanted
        .iter()
        .map(|want| (0..loaded.named.len()).find(|&file| names(file, want)))
        .collect();
    let mut kept: Vec<usize> = first.iter().flatten().copied().collect();
    kept.sort_unstable();
    kept.dedup();
    for (want, first) in wanted.iter().zip(&first) {
        let again = kept
            .iter()
            .find(|&&file| Some(file) != *first && names(file, want));
        if let (Some(&again), Some(first)) = (again, first) {
            return Err(Error::Config(format!(
                "\"{}\" is named in both {} and {}, and helm and kubectl do not agree from one \
                 version to the next on which of the two they read. Name it in one of them.",
                want.0.unwrap_or_default(),
                loaded.files[*first].display(),
                loaded.files[again].display(),
            )));
        }
    }
    if kept.is_empty() {
        return Ok(loaded.files.clone());
    }
    Ok(kept
        .into_iter()
        .map(|file| loaded.files[file].clone())
        .collect())
}

/// Where an external CLI has to look to act on the cluster the app shows.
///
/// A context name alone is resolved in the CLI's own kubeconfig, which with a
/// pinned file is another file and can be another cluster under that name.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CliTarget {
    pub context: String,
    pub(crate) source: u64,
    /// The files the app read, joined as the child's `KUBECONFIG`.
    pub kubeconfig: std::ffi::OsString,
    pub(crate) aws_profile: Option<String>,
    pub(crate) google_account: Option<String>,
    pub(crate) azure_tenant: Option<String>,
}

impl CliTarget {
    pub(crate) fn cloud_environment(&self) -> impl Iterator<Item = (&'static str, &str)> {
        [
            ("AWS_PROFILE", self.aws_profile.as_deref()),
            ("AWS_DEFAULT_PROFILE", self.aws_profile.as_deref()),
            ("CLOUDSDK_CORE_ACCOUNT", self.google_account.as_deref()),
            ("AZURE_TENANT_ID", self.azure_tenant.as_deref()),
        ]
        .into_iter()
        .filter_map(|(name, value)| value.map(|value| (name, value)))
    }
}

/// The private file stays with the child even when its session is replaced.
#[derive(Debug)]
pub(crate) struct ProcessTarget {
    pub oidc: Option<watch::OidcStamp>,
    pub cli: CliTarget,
    pub file: tempfile::TempPath,
    pub oidc_expires_at: Option<chrono::DateTime<chrono::Utc>>,
    pub closing: tokio::sync::watch::Sender<bool>,
}

pub(crate) struct ProcessLease {
    pub file: tempfile::TempPath,
    pub closing: tokio::sync::watch::Receiver<bool>,
}

impl ProcessTarget {
    pub(crate) fn launch(self) -> Result<(CliTarget, ProcessLease)> {
        let closing = self.closing.subscribe();
        if *closing.borrow() {
            return Err(Error::Config("Rubick is closing.".into()));
        }
        Ok((
            self.cli,
            ProcessLease {
                file: self.file,
                closing,
            },
        ))
    }
}

#[derive(Clone, Copy)]
pub(crate) struct CredentialDeadline {
    pub at: chrono::DateTime<chrono::Utc>,
    pub entry: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct BoundOidc {
    stamp: watch::OidcStamp,
    path: Option<PathBuf>,
    browser_from: Option<watch::OidcStamp>,
}

pub(crate) type OidcSessions = HashMap<String, std::sync::Weak<Client>>;

struct Connected {
    client: Arc<Client>,
    binding: Binding,
    oidc: Option<BoundOidc>,
    source: Option<u64>,
    native: Option<crate::auth::NativeSession>,
}

// A renewal keeps the verified cluster but starts a private history of its own.
enum Binding {
    Active {
        uid: Arc<std::sync::OnceLock<String>>,
        editing: Option<Arc<edits::Editing>>,
    },
    // A standalone journal can rediscover its server, but cannot reuse an editor.
    Unbound,
    Reconnect,
}

impl Binding {
    fn active(&self) -> bool {
        matches!(self, Self::Active { .. })
    }
}

impl Connected {
    fn matches(&self, loaded: &LoadedKubeconfig, context: &str, source: u64) -> bool {
        self.binding.active()
            && self.source == Some(source)
            && loaded.checked().is_ok_and(|file| {
                self.oidc == loaded.bind_oidc(context, watch::oidc(file, context))
            })
    }

    fn uses_oidc(&self, loaded: &LoadedKubeconfig, context: &str, user: &str) -> bool {
        let Ok(file) = loaded.checked() else {
            return false;
        };
        self.oidc.is_some()
            && watch::user_name(file, context) == Some(user)
            && watch::find_entry(file, context)
                .is_some_and(|source| self.matches(loaded, context, source))
    }
}

/// Manages Kubernetes client connections for multiple clusters
pub struct K8sClientManager {
    /// Active clients by context name
    clients: DashMap<String, Connected>,
    cloud_sessions: DashMap<String, CloudSession>,
    cli_files: parking_lot::Mutex<CliFiles>,

    /// The kubeconfig and what is known about how it was loaded, under one
    /// lock. Five separate ones let a reader see the new file beside the
    /// old error, between two writes that belong together.
    loaded: RwLock<LoadedKubeconfig>,

    /// When each context's credentials stop being accepted, where the
    /// credential plugin said so. Absent for a context that named no deadline
    /// or uses none — see `ClusterInfo::credentials_expire_at`.
    credential_deadlines: DashMap<String, CredentialDeadline>,

    /// The `kubectl proxy` behind a context connected the second way. Kept
    /// here so it lives exactly as long as the client that talks through it.
    proxies: DashMap<String, KubectlProxy>,

    /// Which way each connected context is reached.
    paths: DashMap<String, ConnectionPath>,

    /// What the last connect to each context found, both ways, under the
    /// number of the attempt that found it.
    attempts: DashMap<String, (u64, Option<ConnectAttempt>)>,

    /// Where custom kinds are served, per context.
    served: served::ServedIndex,
}

/// The retry policy this app is willing to have applied under it.
///
/// kube 4 turns client-level retries on by default: fifteen attempts, backing
/// off to a thousand seconds, on 429, 503 and 504. Evicting a pod answers 429
/// when a `PodDisruptionBudget` will not allow it — and `drain` is built on
/// receiving that answer itself, so it can name the budget holding the node
/// and wait in a `select!` the reader can cancel. Left on, an eviction would
/// sit inside kube for a quarter of an hour, deaf to that cancel and
/// invisible to the progress the dialog is drawing.
fn without_client_retries(mut config: Config) -> Config {
    config.default_retry = false;
    config
}

/// How long one request may take before the app stops waiting and says so.
///
/// Applied as a layer on every client, and it bounds the wait **for the
/// response head only**: `tower::timeout` races the future that yields
/// `Response<Body>`, and kube collects the body outside that call
/// (`request_text`: `self.send(..).await?` is timed, `into_body().collect()`
/// is not). For a LIST the expensive part — the apiserver reading etcd and
/// assembling — happens before it writes anything, so that is covered. What
/// is not covered is a transfer that stalls part-way through a body already
/// begun; nothing here bounds that, and the 8 s "still reading" block is what
/// a reader sees if it happens. Deliberately not kube's socket-level
/// `read_timeout`, which would cut every idle watch.
///
/// For a watch, a log follow or an exec this is the first byte, so the
/// streams this app lives on are untouched. The number is also the one the
/// frontend says in its sentence, so it lives in `src/contracts/read-deadlines.json`
/// and a test on each side holds the two equal.
// Seconds on purpose: the number is `listDeadlineSeconds` from the shared
// file, and a test holds the two equal. `from_mins(1)` would read tidier and
// hide which number this is.
#[allow(clippy::duration_suboptimal_units)]
pub const READ_DEADLINE: std::time::Duration = std::time::Duration::from_secs(60);

/// How many requests one fan-out keeps in flight on a cluster: the ownership
/// index's lists, the catalogue's groups, the authorizer's questions. The
/// rest wait their turn, and a wait is not a failure: a deadline on one
/// starts when its turn comes.
pub const ASKS_AT_ONCE: usize = 8;

/// The one place a client is built, so every client carries the deadline.
fn build_client(config: Config) -> Result<Client> {
    client_with_deadline(config, READ_DEADLINE)
}

/// The deadline is a parameter so a test can use one it can wait out. The
/// layer itself is the whole of the behaviour; without this seam the only
/// way to reach it was a sixty-second test, so it had none and deleting the
/// layer left every Rust test green.
fn client_with_deadline(config: Config, deadline: std::time::Duration) -> Result<Client> {
    client_with(config, deadline, hedge::HEDGE_AFTER)
}

fn client_with(
    mut config: Config,
    deadline: std::time::Duration,
    hedge_after: std::time::Duration,
) -> Result<Client> {
    use kube::client::ConfigExt;

    // Keep kube's refreshable authentication, with a check between it and the transport.
    let refresh =
        if config.auth_info.token_file.is_some() || config.auth_info.auth_provider.is_some() {
            let layer = config
                .auth_layer()
                .map_err(|e| Error::Connection(format!("Failed to create client: {e}")))?;
            let user = &mut config.auth_info;
            user.token_file = None;
            user.auth_provider = None;
            user.exec = None;
            user.token = None;
            user.username = None;
            user.password = None;
            layer
        } else {
            None
        };
    let builder = kube::client::ClientBuilder::try_from(config)
        .map_err(|e| Error::Connection(format!("Failed to create client: {e}")))?;
    Ok(builder
        // Check after the queue as well as after authentication. The session can end during either wait.
        .with_layer(&tower::ServiceBuilder::new().filter(edits::same_reader))
        // Authentication and retries clone the service under them. Kube's boxed stack cannot be cloned.
        .with_layer(&tower::buffer::BufferLayer::new(1024))
        .with_layer(&tower::ServiceBuilder::new().option_layer(refresh))
        .with_layer(&tower::retry::RetryLayer::new(
            send_again::SendAgain::default(),
        ))
        // Inside the floors, so a list asked again without its floor is hedged too.
        .with_layer(&hedge::Hedge::after(hedge_after))
        .with_layer(&floors::Floors::default())
        // Outside the floors, so a list asked again without its floor shares the one deadline.
        .with_layer(&tower::timeout::TimeoutLayer::new(deadline))
        .with_layer(&clock::Clock)
        .build())
}

impl K8sClientManager {
    /// Create a new client manager
    #[must_use]
    pub fn new() -> Self {
        Self {
            clients: DashMap::new(),
            cloud_sessions: DashMap::new(),
            cli_files: parking_lot::Mutex::default(),
            loaded: RwLock::new(LoadedKubeconfig::default()),
            credential_deadlines: DashMap::new(),
            proxies: DashMap::new(),
            paths: DashMap::new(),
            attempts: DashMap::new(),
            served: served::ServedIndex::default(),
        }
    }

    /// A manager reading discovery through `served`, for a test that cannot
    /// wait out the real ages.
    #[cfg(test)]
    pub(crate) fn with_served(served: served::ServedIndex) -> Self {
        Self {
            served,
            ..Self::new()
        }
    }

    /// Load kubeconfig from default locations.
    pub async fn load_kubeconfig(&self) -> Result<()> {
        self.load_kubeconfig_resolved(Vec::new()).await
    }

    /// Take the pin list under the same lock as its replacement. A lookup
    /// that picked its files earlier could install them after Settings saved.
    pub(crate) async fn with_current_files<T>(
        &self,
        read: impl FnOnce(&mut LoadedKubeconfig, Vec<PathBuf>) -> Result<T>,
    ) -> Result<T> {
        let mut loaded = self.loaded.write().await;
        read(
            &mut loaded,
            crate::commands::cluster::read_kubeconfig_overrides()?,
        )
    }

    pub(crate) async fn reload_current(&self) -> Result<()> {
        let mut loaded = self.loaded.write().await;
        let paths = loaded.overrides(crate::commands::cluster::read_kubeconfig_overrides())?;
        loaded.load(paths)
    }

    pub(crate) async fn save_selection(
        &self,
        paths: Vec<PathBuf>,
        save: impl std::future::Future<Output = Result<()>>,
    ) -> Result<()> {
        let mut loaded = self.loaded.write().await;
        let mut next = LoadedKubeconfig::default();
        let pinned = !paths.is_empty();
        next.load(paths).map_err(|e| {
            Error::Config(if pinned {
                format!("Invalid kubeconfig path: {e}")
            } else {
                e.to_string()
            })
        })?;
        save.await?;
        next.revision = loaded.revision;
        *loaded = next;
        Ok(())
    }

    /// The kubeconfig this manager holds, as it was parsed.
    ///
    /// Exposed for screens that report on the configuration rather than use
    /// it: re-reading the file would answer about a different moment, and
    /// possibly a different file.
    pub async fn kubeconfig(&self) -> Option<Kubeconfig> {
        self.loaded.read().await.kubeconfig.clone()
    }

    /// Everything the last load left, read at one moment.
    pub async fn loaded(&self) -> LoadedKubeconfig {
        self.loaded.read().await.clone()
    }

    /// Publish the client and any cloud profile together to CLI readers.
    pub(crate) async fn selection(&self) -> tokio::sync::RwLockWriteGuard<'_, LoadedKubeconfig> {
        self.loaded.write().await
    }

    pub(crate) fn needs_reconnect(
        &self,
        loaded: &LoadedKubeconfig,
        context: &str,
        latest: impl FnOnce(u64) -> bool,
    ) -> bool {
        let current = loaded
            .kubeconfig
            .as_ref()
            .and_then(|file| watch::find_entry(file, context));
        if let Some(held) = self.clients.get(context) {
            return !held.binding.active() || current.is_none() || held.source != current;
        }
        loaded.starting.as_ref().is_some_and(|start| {
            start.context == context && latest(start.generation) && current != Some(start.source)
        })
    }

    pub(crate) fn check_oidc_login(
        &self,
        loaded: &LoadedKubeconfig,
        context: &str,
        user: &str,
        provider: &kube::config::AuthProviderConfig,
        mode: AuthMode,
    ) -> Result<()> {
        let file = loaded.checked()?;
        let source = watch::entry(file, context)?;
        let current = watch::oidc(file, context);
        let same = if let Some(generation) = mode.generation() {
            loaded.starting.as_ref().is_some_and(|start| {
                start.generation == generation
                    && start.context == context
                    && start.source == source
                    && start.oidc == loaded.bind_oidc(context, current)
            })
        } else {
            self.clients
                .get(context)
                .is_some_and(|held| held.matches(loaded, context, source))
        };
        if !same
            || watch::user_name(file, context) != Some(user)
            || current != Some(watch::OidcStamp::from_provider(provider))
        {
            return Err(Error::NotConnected(context.to_owned()));
        }
        Ok(())
    }

    /// Why the last load failed, if it did.
    ///
    /// `None` alongside a `None` kubeconfig means nothing has been loaded
    /// yet — which is a different thing from a file that would not parse,
    /// and the two must not be drawn the same way.
    pub async fn kubeconfig_error(&self) -> Option<String> {
        self.loaded.read().await.error.clone()
    }

    /// An empty selection uses the normal lookup, including missing candidates.
    pub async fn load_kubeconfig_resolved(&self, overrides: Vec<PathBuf>) -> Result<()> {
        self.loaded.write().await.load(overrides)
    }

    /// Load several pinned files in merge order.
    pub async fn load_kubeconfig_from_paths(&self, paths: Vec<PathBuf>) -> Result<()> {
        if paths.is_empty() {
            return Err(Error::Config("No kubeconfig files to merge".to_string()));
        }
        self.load_kubeconfig_resolved(paths).await
    }

    /// Which file a context was read from, where more than one was pinned.
    ///
    /// Empty for a single file, because then every context came from it and
    /// saying so on every row is noise.
    pub async fn context_origins(&self) -> HashMap<String, PathBuf> {
        self.loaded.read().await.origins.clone()
    }

    /// Get a clone of the loaded kubeconfig
    pub async fn kubeconfig_clone(&self) -> Result<Kubeconfig> {
        self.loaded.read().await.checked().cloned()
    }

    pub(crate) fn use_cloud_session(&self, context: &str, profile: CloudSession) {
        self.cloud_sessions.insert(context.to_owned(), profile);
    }

    pub(crate) fn oidc_sessions(&self, loaded: &LoadedKubeconfig, user: &str) -> OidcSessions {
        self.clients
            .iter()
            .filter(|held| held.uses_oidc(loaded, held.key(), user))
            .map(|held| (held.key().clone(), Arc::downgrade(&held.client)))
            .collect()
    }

    // One stored refresh token can back several independent connection timers.
    pub(crate) fn accept_oidc_rotation(
        &self,
        loaded: &LoadedKubeconfig,
        user: &str,
        sessions: &OidcSessions,
        issued: watch::OidcStamp,
    ) {
        for mut held in self.clients.iter_mut() {
            let context = held.key();
            // A new name can join during the exchange. A captured name
            // must still belong to the exact client we saw before it.
            if sessions
                .get(context)
                .is_none_or(|owner| owner.ptr_eq(&Arc::downgrade(&held.client)))
                && held.uses_oidc(loaded, context, user)
            {
                let next = loaded.bind_oidc(context, Some(issued));
                held.oidc = next;
            }
        }
    }

    pub(crate) fn native_session(
        &self,
        context: &str,
        source: u64,
    ) -> Result<Option<crate::auth::NativeSession>> {
        self.clients
            .get(context)
            .filter(|held| held.binding.active() && held.source == Some(source))
            .map(|held| held.native.clone())
            .ok_or_else(|| Error::NotConnected(context.to_string()))
    }

    pub(crate) async fn renewal_config(&self, context: &str) -> Result<(Kubeconfig, AuthMode)> {
        let loaded = self.loaded.read().await;
        let mut file = loaded.checked()?.clone();
        if let Some(held) = self.clients.get(context) {
            if !held.binding.active() {
                return Err(Error::NotConnected(context.to_owned()));
            }
            let stored = loaded.bind_oidc(context, watch::oidc(&file, context));
            if held.oidc != stored {
                if held
                    .oidc
                    .as_ref()
                    .zip(stored.as_ref())
                    .is_some_and(|(active, current)| {
                        active.browser_from == Some(current.stamp)
                            && active.path.is_some()
                            && active.path == current.path
                            && held.source.is_some_and(|source| {
                                watch::find_entry(&file, context) == Some(source)
                            })
                    })
                {
                    return Err(Error::Auth(AuthError::NeedsPerson(
                        "the browser sign-in did not save renewable credentials".into(),
                    )));
                }
                return Err(Error::NotConnected(context.to_owned()));
            }
        }
        let mode = if let Some(session) = self.cloud_sessions.get(context) {
            session.apply(&mut file, context)?;
            AuthMode::SilentCli
        } else {
            AuthMode::Silent
        };
        // A renewal keeps the connection's history. A new endpoint or
        // identity needs a full reconnect, even before the next file tick.
        if let Some(deadline) = self.credential_source(context) {
            if watch::entry(&file, context)? != deadline.entry {
                return Err(Error::NotConnected(context.to_string()));
            }
        }
        Ok((file, mode))
    }

    /// Load kubeconfig from a specific path.
    pub async fn load_kubeconfig_from_path(&self, path: PathBuf) -> Result<()> {
        self.load_kubeconfig_resolved(vec![path]).await
    }

    /// The kubeconfig this manager loaded, already canonicalised.
    ///
    /// `None` before the first load. Exposed so a diagnostic screen can name
    /// the file the app actually reads: re-deriving it from `KUBECONFIG` and
    /// `~/.kube/config` would let the screen name a different file whenever a
    /// symlink is involved, which is the disagreement such a screen exists to
    /// prevent.
    pub async fn kubeconfig_path(&self) -> Option<PathBuf> {
        self.loaded.read().await.source.clone()
    }

    /// `context` with the files this manager resolves it in, for a CLI run
    /// against that cluster.
    ///
    /// # Errors
    ///
    /// Nothing is loaded, a path cannot be put in a path list, or the files
    /// the context needs name one of its entries twice.
    pub async fn cli_target(&self, context: &str) -> Result<CliTarget> {
        let loaded = self.loaded.read().await;
        let held = self.clients.get(context);
        let session = self.cloud_sessions.get(context);
        self.target_from(&loaded, context, session.as_deref(), held.as_deref())
    }

    pub(crate) async fn connected_cli_target(&self, context: &str) -> Result<CliTarget> {
        self.with_connected_target(context, |loaded, session, held| {
            self.target_from(loaded, context, session, Some(held))
        })
        .await
    }

    pub(crate) async fn connected_process_target(&self, context: &str) -> Result<ProcessTarget> {
        let owner = self
            .get_client(context)
            .ok_or_else(|| Error::NotConnected(context.to_owned()))?;
        let needs_kubectl = watch::user(self.loaded.read().await.checked()?, context)
            .and_then(|auth| auth.exec.as_ref()?.command.as_deref())
            .is_some_and(crate::commands::binaries::bare_kubectl);
        // Resolving a user-selected binary can wait for its version. Don't hold a client or file lock.
        let kubectl = if needs_kubectl {
            Some(crate::auth::kubectl_command().await?)
        } else {
            None
        };
        self.with_connected_target(context, |loaded, session, held| {
            if !Arc::ptr_eq(&owner, &held.client) {
                return Err(Error::NotConnected(context.to_owned()));
            }
            self.process_target_from(loaded, context, session, Some(held), kubectl.as_deref())
        })
        .await
    }

    async fn with_connected_target<T>(
        &self,
        context: &str,
        build: impl FnOnce(&LoadedKubeconfig, Option<&CloudSession>, &Connected) -> Result<T>,
    ) -> Result<T> {
        let offline = || Error::NotConnected(context.to_owned());
        let client = self.get_client(context).ok_or_else(offline)?;
        let mut loaded = self.selection().await;
        loaded.recheck()?;
        let held = self.clients.get(context).ok_or_else(offline)?;
        if !Arc::ptr_eq(&held.client, &client) {
            return Err(offline());
        }
        let session = self.cloud_sessions.get(context);
        build(&loaded, session.as_deref(), &held)
    }

    #[cfg(test)]
    pub(crate) async fn cli_target_for_login(
        &self,
        context: &str,
        session: Option<&CloudSession>,
    ) -> Result<CliTarget> {
        let mut loaded = self.selection().await;
        loaded.recheck()?;
        self.target_from(&loaded, context, session, None)
    }

    pub(crate) async fn process_target_for_login(
        &self,
        context: &str,
        session: Option<&CloudSession>,
        kubectl: &str,
    ) -> Result<ProcessTarget> {
        let mut loaded = self.selection().await;
        loaded.recheck()?;
        self.process_target_from(&loaded, context, session, None, Some(kubectl))
    }

    fn checked_target<'a>(
        loaded: &'a LoadedKubeconfig,
        context: &str,
        held: Option<&Connected>,
    ) -> Result<(&'a Kubeconfig, u64)> {
        let file = loaded.checked()?;
        let source = watch::find_entry(file, context).ok_or_else(|| {
            Error::Config(format!(
                "No context named \"{context}\" in the kubeconfig the app read."
            ))
        })?;
        if held.is_some_and(|client| !client.matches(loaded, context, source)) {
            return Err(Error::NotConnected(context.to_string()));
        }
        if let Some(native) = held.and_then(|client| client.native.as_ref()) {
            native.require_cli()?;
        }
        Ok((file, source))
    }

    fn process_target_from(
        &self,
        loaded: &LoadedKubeconfig,
        context: &str,
        session: Option<&CloudSession>,
        held: Option<&Connected>,
        kubectl: Option<&str>,
    ) -> Result<ProcessTarget> {
        let (file, source) = Self::checked_target(loaded, context, held)?;
        self.cli_files.lock().process_target(
            file,
            context,
            source,
            session,
            held.is_none(),
            kubectl,
        )
    }

    fn target_from(
        &self,
        loaded: &LoadedKubeconfig,
        context: &str,
        session: Option<&CloudSession>,
        held: Option<&Connected>,
    ) -> Result<CliTarget> {
        let (file, source) = Self::checked_target(loaded, context, held)?;
        let mut cli = self.cli_files.lock();
        cli.ensure_open()?;
        let mut target = CliTarget {
            context: context.to_string(),
            source,
            kubeconfig: std::ffi::OsString::new(),
            aws_profile: None,
            google_account: None,
            azure_tenant: None,
        };
        if let Some(session) = session {
            session.aim(file, &mut target, &mut cli)?;
        }
        if !target.kubeconfig.is_empty() {
            return Ok(target);
        }
        let files = files_for(context, loaded)?;
        if files.is_empty() {
            return Err(Error::Config("Kubeconfig not loaded".to_string()));
        }
        target.kubeconfig = std::env::join_paths(&files)
            .map_err(|e| Error::Config(format!("kubeconfig paths cannot be joined: {e}")))?;
        if let Some(user) = watch::user(file, context) {
            CliFiles::check_original_identity(user)?;
        }
        if loaded.needs_cli_copy(context) {
            return Err(Error::Config(
                "The linked kubeconfig uses relative file paths. Use absolute paths before running a cluster command.".into(),
            ));
        }
        Ok(target)
    }

    /// Get list of available contexts
    pub async fn list_contexts(&self) -> Result<Vec<ContextInfo>> {
        let loaded = self.loaded.read().await;
        let kubeconfig = loaded
            .kubeconfig
            .as_ref()
            .ok_or_else(|| Error::Config("Kubeconfig not loaded".to_string()))?;

        let current_context = kubeconfig.current_context.clone();

        let contexts = kubeconfig
            .contexts
            .iter()
            .map(|ctx| {
                let context = ctx.context.as_ref();
                let cluster = context.map(|c| c.cluster.clone()).unwrap_or_default();
                let user = context.and_then(|c| c.user.clone()).unwrap_or_default();
                ContextInfo {
                    name: ctx.name.clone(),
                    server: server_for_cluster(kubeconfig, &cluster),
                    exec_command: exec_command_for_user(kubeconfig, &user),
                    auth: auth_for_user(kubeconfig, &user),
                    cluster,
                    user,
                    namespace: context.and_then(|c| c.namespace.clone()),
                    is_current: Some(&ctx.name) == current_context.as_ref(),
                }
            })
            .collect();

        Ok(contexts)
    }

    /// Get current context name
    pub async fn get_current_context(&self) -> Result<Option<String>> {
        let loaded = self.loaded.read().await;
        let kubeconfig = loaded
            .kubeconfig
            .as_ref()
            .ok_or_else(|| Error::Config("Kubeconfig not loaded".to_string()))?;

        Ok(kubeconfig.current_context.clone())
    }

    /// Connect to a cluster by context name
    pub async fn connect(&self, context: &str) -> Result<Arc<Client>> {
        if let Some(client) = self.get_client(context) {
            return Ok(client);
        }
        self.connect_with_kubeconfig(context, self.kubeconfig_clone().await?)
            .await
    }

    /// A one-off search is not an open tab or a session the window can release.
    pub(crate) async fn temporary_client(&self, context: &str) -> Result<Client> {
        build_client(self.create_config(context).await?)
    }

    /// Connect to a cluster using a provided kubeconfig
    pub async fn connect_with_kubeconfig(
        &self,
        context: &str,
        kubeconfig: Kubeconfig,
    ) -> Result<Arc<Client>> {
        // Built before the old one is let go: a failure between the two
        // used to leave the context with no client at all.
        let source = watch::entry(&kubeconfig, context)?;
        let oidc = watch::oidc(&kubeconfig, context);
        let client = Self::prepared_client(context, kubeconfig).await?;
        let loaded = self.loaded.read().await;
        let oidc = loaded.bind_oidc(context, oidc);
        self.install_from(context, client.clone(), None, Some(source), oidc, None);
        tracing::info!("Connected to cluster with prepared config: {}", context);
        Ok(client)
    }

    /// A client for `context` as a prepared kubeconfig describes it, held by
    /// nobody. A connect or a renewal asks it one question before it takes
    /// the place of anything, and one that is abandoned drops it unseen.
    pub async fn prepared_client(context: &str, kubeconfig: Kubeconfig) -> Result<Arc<Client>> {
        let options = KubeConfigOptions {
            context: Some(context.to_string()),
            ..Default::default()
        };

        let config = Config::from_custom_kubeconfig(kubeconfig, &options)
            .await
            .map(without_client_retries)
            .map_err(|e| {
                Error::Config(format!(
                    "Failed to create config for context {context}: {e}"
                ))
            })?;
        Ok(Arc::new(build_client(config)?))
    }

    /// Make `client` the one `context` is reached with: through `proxy`
    /// where there is one, which then lives as long as the client does.
    pub fn install(&self, context: &str, client: Arc<Client>, proxy: Option<KubectlProxy>) {
        self.install_from(context, client, proxy, None, None, None);
    }

    pub(crate) fn install_from(
        &self,
        context: &str,
        client: Arc<Client>,
        proxy: Option<KubectlProxy>,
        source: Option<u64>,
        oidc: Option<BoundOidc>,
        native: Option<crate::auth::NativeSession>,
    ) {
        self.clients.insert(
            context.to_string(),
            Connected {
                client,
                binding: Binding::Active {
                    uid: Arc::default(),
                    // A proxy chooses the upstream account after our last check.
                    editing: proxy.is_none().then(|| Arc::new(edits::Editing::new())),
                },
                oidc,
                source,
                native,
            },
        );
        if let Some(proxy) = proxy {
            self.paths
                .insert(context.to_string(), ConnectionPath::KubectlProxy);
            self.proxies.insert(context.to_string(), proxy);
        } else {
            self.proxies.remove(context);
            self.paths
                .insert(context.to_string(), ConnectionPath::Direct);
        }
    }

    /// Connect through a proxy the caller already brought up. The client
    /// carries no credentials: the proxy has them, and refreshes them.
    pub fn connect_through_proxy(&self, context: &str, proxy: KubectlProxy) -> Result<Arc<Client>> {
        let client = Self::proxy_client(&proxy)?;
        tracing::info!(
            "Connected to cluster {} through kubectl proxy on port {}",
            context,
            proxy.port
        );
        self.install(context, client.clone(), Some(proxy));
        Ok(client)
    }

    /// A client that talks through `proxy`, held by nobody.
    pub fn proxy_client(proxy: &KubectlProxy) -> Result<Arc<Client>> {
        let url: http::Uri = proxy
            .url()
            .parse()
            .map_err(|e| Error::Connection(format!("proxy address: {e}")))?;
        Ok(Arc::new(build_client(without_client_retries(
            Config::new(url),
        ))?))
    }

    /// Which way a connected context is reached; `None` when it is not.
    pub fn path_of(&self, context: &str) -> Option<ConnectionPath> {
        self.paths.get(context).map(|p| *p)
    }

    pub(crate) fn begin_attempt(&self, context: &str, generation: u64) {
        self.attempts.insert(context.to_owned(), (generation, None));
    }

    /// File what the attempt numbered `generation` found. One that returns
    /// after a later attempt at the same context has filed is not the last.
    pub fn record_attempt(&self, generation: u64, attempt: ConnectAttempt) {
        let mut filed = self
            .attempts
            .entry(attempt.context.clone())
            .or_insert((generation, None));
        if filed.0 <= generation {
            *filed = (generation, Some(attempt));
        }
    }

    pub fn attempt_for(&self, context: &str) -> Option<ConnectAttempt> {
        self.attempts.get(context).and_then(|a| a.1.clone())
    }

    /// Every context's last attempt, newest first.
    pub fn attempts(&self) -> Vec<ConnectAttempt> {
        let mut all: Vec<ConnectAttempt> =
            self.attempts.iter().filter_map(|a| a.1.clone()).collect();
        all.sort_by(|a, b| b.at.cmp(&a.at));
        all
    }

    /// Create kube config for a context
    async fn create_config(&self, context: &str) -> Result<Config> {
        let kubeconfig = self.kubeconfig_clone().await?;

        let options = KubeConfigOptions {
            context: Some(context.to_string()),
            ..Default::default()
        };

        Config::from_custom_kubeconfig(kubeconfig, &options)
            .await
            .map(without_client_retries)
            .map_err(|e| {
                Error::Config(format!(
                    "Failed to create config for context {context}: {e}"
                ))
            })
    }

    /// Disconnect from a cluster
    pub fn disconnect(&self, context: &str) {
        self.clients.remove(context);
        self.credential_deadlines.remove(context);
        self.cloud_sessions.remove(context);
        self.paths.remove(context);
        self.served.forget(context);
        // Dropping it kills the process; nothing else talks to that port.
        self.proxies.remove(context);
        tracing::info!("Disconnected from cluster: {}", context);
    }

    /// Drop every cached client and config. Used when the kubeconfig
    /// override is changed — the old clients were authenticated against
    /// the previous kubeconfig and would now point at the wrong (or
    /// non-existent) cluster.
    pub fn disconnect_all(&self) {
        self.clients.clear();
        self.cloud_sessions.clear();
        self.paths.clear();
        self.served.clear();
        self.proxies.clear();
        self.credential_deadlines.clear();
        self.attempts.clear();
        tracing::info!("Disconnected from all clusters");
    }

    /// The macOS event loop can exit without running destructors. Stop even
    /// proxies still connecting and let active Helm commands finish before
    /// removing the private directory their children may still need.
    pub async fn shutdown_proxies(&self) {
        let closing = self.cli_files.lock().begin_shutdown();
        self.proxies.clear();
        self.cloud_sessions.clear();
        if let Some(closing) = closing {
            closing.closed().await;
        }
        *self.cli_files.lock() = CliFiles::Closed;
        self.paths.clear();
    }

    /// Get an existing client
    /// Where custom kinds are served, per context.
    #[must_use]
    pub fn served(&self) -> &served::ServedIndex {
        &self.served
    }

    pub fn get_client(&self, context: &str) -> Option<Arc<Client>> {
        // A retired entry only remembers that the window must reconnect.
        self.clients
            .get(context)
            .filter(|held| !matches!(held.binding, Binding::Reconnect))
            .map(|held| held.client.clone())
    }

    pub(crate) async fn fixed_editor_account(&self, context: &str, client: &Arc<Client>) -> bool {
        let loaded = self.loaded.read().await;
        let Ok(file) = loaded.checked() else {
            return false;
        };
        let Some(held) = self.clients.get(context) else {
            return false;
        };
        held.binding.active()
            && Arc::ptr_eq(&held.client, client)
            && matches!(self.path_of(context), Some(ConnectionPath::Direct))
            && held.source.is_some()
            && held.source == watch::find_entry(file, context)
            && watch::user(file, context).is_some_and(|user| {
                user.token_file.is_none() && user.exec.is_none() && user.auth_provider.is_none()
            })
    }

    pub(crate) fn session_uid(&self, context: &str) -> Arc<std::sync::OnceLock<String>> {
        self.clients
            .get(context)
            .and_then(|held| match &held.binding {
                Binding::Active { uid, .. } => Some(uid.clone()),
                _ => None,
            })
            .unwrap_or_default()
    }

    pub(crate) fn continue_session(&self, context: &str, uid: Arc<std::sync::OnceLock<String>>) {
        if let Some(mut held) = self.clients.get_mut(context) {
            if let Binding::Active { uid: current, .. } = &mut held.binding {
                *current = uid;
            }
        }
    }

    /// Only a live client can retire its binding, and it can do so only once.
    pub(crate) fn observed_cluster(
        &self,
        context: &str,
        client: &Arc<Client>,
        uid: &str,
        window: bool,
    ) -> Result<bool> {
        let offline = || Error::NotConnected(context.to_owned());
        let mut held = self
            .clients
            .get_mut(context)
            .filter(|held| Arc::ptr_eq(&held.client, client))
            .ok_or_else(offline)?;
        let Binding::Active { uid: current, .. } = &held.binding else {
            return Err(offline());
        };
        if uid.trim().is_empty() || current.get_or_init(|| uid.to_owned()) == uid {
            return Ok(false);
        }
        held.binding = if window {
            Binding::Reconnect
        } else {
            Binding::Unbound
        };
        Ok(true)
    }

    pub(crate) fn editing(
        &self,
        context: &str,
        client: &Arc<Client>,
    ) -> Result<Arc<edits::Editing>> {
        self.clients
            .get(context)
            .filter(|held| Arc::ptr_eq(&held.client, client))
            .and_then(|held| match &held.binding {
                Binding::Active { editing, .. } => editing.clone(),
                _ => None,
            })
            .ok_or_else(|| Error::NotConnected(context.to_owned()))
    }

    pub(crate) fn still_holds(&self, context: &str, client: &Arc<Client>) -> bool {
        self.get_client(context)
            .is_some_and(|current| Arc::ptr_eq(&current, client))
    }

    /// Get list of connected contexts
    pub fn connected_contexts(&self) -> Vec<String> {
        self.clients
            .iter()
            .filter(|held| !matches!(held.binding, Binding::Reconnect))
            .map(|r| r.key().clone())
            .collect()
    }

    /// Remember when this context's credentials stop working, where the
    /// plugin that issued them said so.
    pub(crate) fn set_credential_deadline(
        &self,
        context: &str,
        expires_at: Option<CredentialDeadline>,
    ) {
        match expires_at {
            Some(at) => {
                self.credential_deadlines.insert(context.to_string(), at);
            }
            None => {
                // A reconnect that learned no deadline must not leave the
                // previous one standing: it belonged to a token that is gone.
                self.credential_deadlines.remove(context);
            }
        }
    }

    /// When this context's credentials stop working, if anything said.
    #[must_use]
    pub fn credential_deadline(&self, context: &str) -> Option<chrono::DateTime<chrono::Utc>> {
        self.credential_source(context).map(|deadline| deadline.at)
    }

    pub(crate) fn credential_source(&self, context: &str) -> Option<CredentialDeadline> {
        self.credential_deadlines.get(context).map(|bound| *bound)
    }

    pub(crate) fn renewal_source(
        &self,
        loaded: &LoadedKubeconfig,
        context: &str,
        bound: CredentialDeadline,
        native: Option<&crate::auth::NativeSession>,
        settings: Option<&crate::config::AppConfig>,
    ) -> Result<Option<u64>> {
        let file = loaded.checked()?;
        let Some(source) = watch::find_entry(file, context) else {
            return Ok(None);
        };
        if !self
            .clients
            .get(context)
            .is_some_and(|held| held.matches(loaded, context, source))
        {
            return Ok(None);
        }
        if self.native_session(context, source)?.as_ref() != native {
            return Err(crate::auth::NativeSession::changed());
        }
        if let Some(native) = native {
            native.check(
                file,
                context,
                settings.ok_or_else(crate::auth::NativeSession::changed)?,
            )?;
        }
        let effective = if let Some(profile) = self.cloud_sessions.get(context) {
            let mut file = file.clone();
            profile.apply(&mut file, context)?;
            watch::entry(&file, context)?
        } else {
            source
        };
        Ok((effective == bound.entry).then_some(source))
    }

    /// Test connection to a cluster
    pub async fn test_connection(&self, context: &str) -> Result<ClusterInfo> {
        let offline = || Error::NotConnected(context.to_owned());
        let client = self.get_client(context).ok_or_else(offline)?;
        let answer = Self::ask_version(
            context,
            &client,
            self.credential_deadline(context),
            self.path_of(context).ok_or_else(offline)?,
        )
        .await;
        if !self.still_holds(context, &client) {
            return Err(offline());
        }
        answer
    }

    /// `/version` asked of `client` itself, whoever holds it: the proof a
    /// connect or a renewal needs before its client replaces the context's.
    pub async fn ask_version(
        context: &str,
        client: &Client,
        deadline: Option<chrono::DateTime<chrono::Utc>>,
        connected_through: ConnectionPath,
    ) -> Result<ClusterInfo> {
        let version = client.apiserver_version().await.map_err(|e| {
            Error::Connection(format!("Failed to get server version: {}", with_causes(&e)))
        })?;

        Ok(ClusterInfo {
            context: context.to_string(),
            session_id: None,
            server_version: format!("{}.{}", version.major, version.minor),
            platform: version.platform,
            git_version: version.git_version,
            credentials_expire_at: deadline.map(|at| at.to_rfc3339()),
            connected_through,
        })
    }
}

impl Default for K8sClientManager {
    fn default() -> Self {
        Self::new()
    }
}

/// Information about a connected cluster
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct ClusterInfo {
    pub context: String,
    /// Assigned on landing, stable across credential renewals. A probe has none.
    pub session_id: Option<String>,
    pub server_version: String,
    pub platform: String,
    pub git_version: String,
    /// When the credentials this session was built with stop being accepted.
    ///
    /// `None` where the credential plugin named no deadline, or where the
    /// context does not use one at all — a client certificate does not expire
    /// on the hour. The `exec` block that could renew it is stripped when the
    /// session is prepared, so this is the moment every request in the window
    /// would start failing — and it is what `auth::renew` schedules against,
    /// which is why a context that names none is not covered.
    pub credentials_expire_at: Option<String>,
    /// Which way this session reaches the cluster. Through a proxy, kubectl
    /// holds the credentials and `credentials_expire_at` is nothing.
    pub connected_through: ConnectionPath,
}

/// The API server URL a context will dial, as the kubeconfig writes it.
fn server_for_cluster(kubeconfig: &Kubeconfig, cluster: &str) -> Option<String> {
    kubeconfig
        .clusters
        .iter()
        .find(|entry| entry.name == cluster)
        .and_then(|entry| entry.cluster.as_ref())
        .and_then(|cluster| cluster.server.clone())
}

/// The credential plugin a context runs, printed the way a shell would.
///
/// Arguments are joined with a single space and left unquoted: this is
/// read, never executed, and quoting it would put characters on screen
/// that the app is not going to send.
fn exec_command_for_user(kubeconfig: &Kubeconfig, user: &str) -> Option<String> {
    let exec = kubeconfig
        .auth_infos
        .iter()
        .find(|entry| entry.name == user)
        .and_then(|entry| entry.auth_info.as_ref())
        .and_then(|auth| auth.exec.as_ref())?;
    let command = exec.command.as_ref()?;
    Some(match exec.args.as_ref() {
        Some(args) if !args.is_empty() => format!("{command} {}", args.join(" ")),
        _ => command.clone(),
    })
}

/// Which credential a user entry holds, in the order kube-rs would try
/// them: a plugin or a provider takes over the whole exchange, so it
/// outranks any certificate or token sitting in the same entry.
///
/// A user entry that is absent, empty, or holds only a client *key* is
/// deliberately `Unrecognised`. The screen prints that as "cannot tell
/// from the file", which is true; naming a mechanism the app did not
/// find would put a confident wrong sentence on a debugging screen.
fn auth_for_user(kubeconfig: &Kubeconfig, user: &str) -> ContextAuth {
    let Some(auth) = kubeconfig
        .auth_infos
        .iter()
        .find(|entry| entry.name == user)
        .and_then(|entry| entry.auth_info.as_ref())
    else {
        return ContextAuth::Unrecognised;
    };

    if auth.exec.is_some() {
        return ContextAuth::Exec;
    }
    if let Some(provider) = auth.auth_provider.as_ref() {
        return ContextAuth::AuthProvider {
            name: provider.name.clone(),
        };
    }
    if auth.client_certificate_data.is_some() {
        return ContextAuth::ClientCertificate { source: None };
    }
    if let Some(path) = auth.client_certificate.as_ref() {
        return ContextAuth::ClientCertificate {
            source: Some(path.clone()),
        };
    }
    if auth.token.is_some() {
        return ContextAuth::Token { source: None };
    }
    if let Some(path) = auth.token_file.as_ref() {
        return ContextAuth::Token {
            source: Some(path.clone()),
        };
    }
    if auth.username.is_some() || auth.password.is_some() {
        return ContextAuth::Basic {
            username: auth.username.clone(),
        };
    }
    ContextAuth::Unrecognised
}

/// Settings, the watcher and the loader use the same paths and the same resolved targets.
pub(crate) struct Lookup {
    pub origin: &'static str,
    pub files: Vec<watch::Input>,
    pub env: Option<std::ffi::OsString>,
}

impl Lookup {
    pub fn current(overrides: Vec<PathBuf>) -> Self {
        let env = if overrides.is_empty() {
            std::env::var_os("KUBECONFIG")
        } else {
            None
        };
        Self::new(overrides, env)
    }

    pub fn new(overrides: Vec<PathBuf>, env: Option<std::ffi::OsString>) -> Self {
        let (origin, paths) = if overrides.is_empty() {
            let paths: Vec<_> = env
                .iter()
                .flat_map(std::env::split_paths)
                .filter(|path| !path.as_os_str().is_empty())
                .collect();
            if paths.is_empty() {
                (
                    "default",
                    dirs::home_dir()
                        .map(|home| home.join(".kube").join("config"))
                        .into_iter()
                        .collect(),
                )
            } else {
                ("env", paths)
            }
        } else {
            ("override", overrides)
        };
        Self {
            origin,
            files: watch::stamp(paths),
            env,
        }
    }
}

fn expanded_path(path: &std::path::Path) -> PathBuf {
    if let Ok(rest) = path.strip_prefix("~") {
        if let Some(home) = dirs::home_dir() {
            return home.join(rest);
        }
    }
    path.to_path_buf()
}

pub(crate) fn canonicalize_kubeconfig_path(path: &std::path::Path) -> Result<PathBuf> {
    let expanded = expanded_path(path);
    expanded.canonicalize().map_err(|e| {
        Error::Auth(AuthError::Kubeconfig(format!(
            "Cannot resolve kubeconfig path {}: {e}",
            expanded.display()
        )))
    })
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::io::Write;

    /// Parser excerpts must not cross IPC or survive in Diagnostics with account data.
    #[test]
    fn a_kubeconfig_parse_error_names_the_file_without_quoting_the_source() {
        let file = tempfile::NamedTempFile::new().unwrap();
        std::fs::write(file.path(), "kind: Config\nusers: [private-test-marker").unwrap();
        let mut loaded = LoadedKubeconfig::default();
        let error = loaded
            .load(vec![file.path().into()])
            .unwrap_err()
            .to_string();
        let reason = loaded.error.unwrap();
        for message in [&error, &reason] {
            assert!(!message.contains("private-test-marker"));
            assert!(message.contains("line 2"));
        }
        assert_eq!(
            loaded.failed_source.unwrap(),
            file.path().canonicalize().unwrap()
        );
    }

    /// A late information request from the old page cannot open a new session.
    #[tokio::test]
    async fn asking_for_cluster_info_never_reconnects_a_released_context() {
        crate::tls::provider();
        let (state, hits, config) =
            served::test_server::reconnectable(served::ServedIndex::default(), |_, _| {
                (404, "{}".to_string())
            })
            .await;
        let manager = &state.client_manager;
        let file = tempfile::NamedTempFile::new().unwrap();
        std::fs::write(file.path(), serde_json::to_vec(&config).unwrap()).unwrap();
        manager
            .load_kubeconfig_from_path(file.path().into())
            .await
            .unwrap();
        manager.disconnect("fake");
        assert!(
            matches!(manager.test_connection("fake").await, Err(Error::NotConnected(name)) if name == "fake")
        );
        assert!(manager.get_client("fake").is_none());
        assert!(hits.lock().unwrap().is_empty());
    }

    /// An answer that raced a disconnect belongs to the old tab.
    #[tokio::test]
    async fn cluster_info_is_withdrawn_when_the_client_is_released_during_its_read() {
        crate::tls::provider();
        let held = Arc::new(std::sync::OnceLock::<std::sync::Weak<K8sClientManager>>::new());
        let observing = held.clone();
        let (state, _) = served::test_server::connected(served::ServedIndex::default(), move |_, _| {
            observing.get().unwrap().upgrade().unwrap().disconnect("fake");
            (200, r#"{"major":"1","minor":"31","gitVersion":"v1.31.0","gitCommit":"","gitTreeState":"","buildDate":"","goVersion":"","compiler":"","platform":"linux/amd64"}"#.into())
        }).await;
        assert!(held.set(Arc::downgrade(&state.client_manager)).is_ok());
        let answer = state.client_manager.test_connection("fake").await;
        assert!(matches!(answer, Err(Error::NotConnected(name)) if name == "fake"));
        assert!(state.client_manager.get_client("fake").is_none());
    }

    /// Only references written as relative belong beside the selected link.
    /// The absolute CA already under the target and a bare plugin stay put.
    #[test]
    fn a_stamped_kubeconfig_resolves_each_document_beside_the_selected_link() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let links = root.join("links");
        let real = root.join("real");
        std::fs::create_dir(&links).unwrap();
        std::fs::create_dir(&real).unwrap();
        let target = real.join("config");
        let input = links.join("config");
        let absolute = real.join("elsewhere.pem");
        let command = PathBuf::from("plugins").join("login");
        let clusters = serde_json::json!({
            "clusters": [
                {"name":"one","cluster":{"certificate-authority":"ca.pem"}},
                {"name":"two","cluster":{"certificate-authority":absolute}}
            ],
            "contexts": [
                {"name":"custom-ca","context":{"cluster":"one","user":"system"}},
                {"name":"custom-user","context":{"cluster":"two","user":"local"}},
                {"name":"plain","context":{"cluster":"two","user":"system"}}
            ]
        });
        let users = serde_json::json!({"users":[
            {"name":"local","user":{"client-certificate":"cert.pem","client-key":"key.pem",
                "tokenFile":"токен","exec":{"command":command}}},
            {"name":"system","user":{"exec":{"command":"aws"}}}
        ]});
        let text = format!("{clusters}\n---\n{users}\n");
        let utf16 = || std::iter::once(0xfeff).chain(text.encode_utf16());
        #[cfg(unix)]
        std::os::unix::fs::symlink(&target, &input).unwrap();
        for bytes in [
            text.as_bytes().to_vec(),
            format!("\u{feff}{text}").into_bytes(),
            utf16().flat_map(u16::to_le_bytes).collect(),
            utf16().flat_map(u16::to_be_bytes).collect(),
        ] {
            std::fs::write(&target, bytes).unwrap();
            #[cfg(unix)]
            let lookup = Lookup::new(vec![], Some(input.clone().into_os_string()));
            #[cfg(not(unix))]
            let lookup = {
                let mut lookup = Lookup::new(vec![], Some(target.clone().into_os_string()));
                lookup.files[0].path = input.clone();
                lookup.files[0].set_base(links.clone());
                lookup
            };
            let mut loaded = LoadedKubeconfig::default();
            loaded.load_selected(&lookup).unwrap();
            assert_eq!(loaded.files.as_slice(), std::slice::from_ref(&target));
            let file = loaded.kubeconfig.as_ref().unwrap();
            let ca = |i: usize| {
                file.clusters[i]
                    .cluster
                    .as_ref()
                    .unwrap()
                    .certificate_authority
                    .as_deref()
            };
            assert_eq!(ca(0), links.join("ca.pem").to_str());
            assert_eq!(ca(1), absolute.to_str());
            let local = file.auth_infos[0].auth_info.as_ref().unwrap();
            assert_eq!(
                local.client_certificate.as_deref(),
                links.join("cert.pem").to_str()
            );
            assert_eq!(local.client_key.as_deref(), links.join("key.pem").to_str());
            assert_eq!(local.token_file.as_deref(), links.join("токен").to_str());
            let exec = |i: usize| {
                file.auth_infos[i]
                    .auth_info
                    .as_ref()
                    .unwrap()
                    .exec
                    .as_ref()
                    .unwrap()
                    .command
                    .as_deref()
            };
            assert_eq!(exec(0), links.join(&command).to_str());
            assert_eq!(exec(1), Some("aws"));
            assert!(loaded.needs_cli_copy("custom-ca"));
            assert!(loaded.needs_cli_copy("custom-user"));
            assert!(!loaded.needs_cli_copy("plain"));
        }
    }

    /// Settings has always read a pinned file at its real location. A single
    /// KUBECONFIG entry is opened at the selected name instead.
    #[cfg(unix)]
    #[test]
    fn a_pinned_link_and_an_environment_link_keep_their_own_certificate_directories() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let real = root.join("real");
        std::fs::create_dir(&real).unwrap();
        let config = real.join("config");
        let link = root.join("chosen");
        std::fs::write(
            &config,
            r"
clusters: [{name: c, cluster: {certificate-authority: ca.pem}}]
users: [{name: u, user: {tokenFile: session}}]
contexts: [{name: test, context: {cluster: c, user: u}}]
",
        )
        .unwrap();
        std::os::unix::fs::symlink(&config, &link).unwrap();
        let mut loaded = LoadedKubeconfig::default();
        for (lookup, folder, moved) in [
            (Lookup::new(vec![link.clone()], None), &real, false),
            (
                Lookup::new(vec![], Some(link.into_os_string())),
                &root,
                true,
            ),
        ] {
            loaded.load_selected(&lookup).unwrap();
            let file = loaded.checked().unwrap();
            let cluster = file.clusters[0].cluster.as_ref().unwrap();
            assert_eq!(
                cluster.certificate_authority.as_deref(),
                folder.join("ca.pem").to_str()
            );
            let user = file.auth_infos[0].auth_info.as_ref().unwrap();
            assert_eq!(user.token_file.as_deref(), folder.join("session").to_str());
            assert_eq!(loaded.needs_cli_copy("test"), moved);
        }
    }

    /// Merging two existing environment files used the resolved paths in 5.3.0.
    #[cfg(unix)]
    #[test]
    fn a_merged_environment_link_reads_certificates_beside_its_target() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let real = root.join("real");
        std::fs::create_dir(&real).unwrap();
        let first = real.join("config");
        let link = root.join("chosen");
        let second = root.join("other");
        std::fs::write(&first, "clusters: [{name: c, cluster: {certificate-authority: ca.pem}}]\nusers: [{name: u, user: {tokenFile: session}}]\ncontexts: [{name: test, context: {cluster: c, user: u}}]\n").unwrap();
        std::os::unix::fs::symlink(&first, &link).unwrap();
        let paths = std::env::join_paths([&link, &second]).unwrap();
        let mut loaded = LoadedKubeconfig::default();
        for folder in [&root, &real] {
            if folder == &real {
                std::fs::write(&second, "contexts: []\n").unwrap();
            }
            loaded
                .load_selected(&Lookup::new(vec![], Some(paths.clone())))
                .unwrap();
            let file = loaded.checked().unwrap();
            assert_eq!(
                file.clusters[0]
                    .cluster
                    .as_ref()
                    .unwrap()
                    .certificate_authority
                    .as_deref(),
                folder.join("ca.pem").to_str()
            );
            assert_eq!(
                file.auth_infos[0]
                    .auth_info
                    .as_ref()
                    .unwrap()
                    .token_file
                    .as_deref(),
                folder.join("session").to_str()
            );
        }
    }

    /// A later file's paths must not disqualify an earlier context, cluster
    /// or user. A context in another file can still need that user's paths.
    #[cfg(unix)]
    #[test]
    fn a_stamped_kubeconfig_checks_only_the_winning_references_for_a_cli() {
        let dir = tempfile::tempdir().unwrap();
        let first = dir.path().join("first");
        let real = dir.path().join("real");
        std::fs::create_dir(&real).unwrap();
        let second = real.join("second");
        let link = dir.path().join("link");
        std::fs::write(
            &first,
            r"
clusters: [{name: c, cluster: {server: https://first.invalid}}]
users: [{name: u, user: {exec: {command: aws}}}]
contexts:
- {name: kept, context: {cluster: c, user: u}}
- {name: split, context: {cluster: c, user: local}}
",
        )
        .unwrap();
        std::fs::write(
            &second,
            r"
clusters: [{name: c, cluster: {certificate-authority: ca.pem}}]
users:
- {name: u, user: {client-certificate: cert.pem}}
- {name: local, user: {tokenFile: session}}
contexts: [{name: kept, context: {cluster: c, user: local}}]
",
        )
        .unwrap();
        std::os::unix::fs::symlink(&second, &link).unwrap();
        let mut loaded = LoadedKubeconfig::default();
        let environment =
            |paths: &[&PathBuf]| Lookup::new(vec![], Some(std::env::join_paths(paths).unwrap()));
        loaded
            .load_selected(&environment(&[&first, &link]))
            .unwrap();
        assert!(!loaded.needs_cli_copy("kept"));
        assert!(!loaded.needs_cli_copy("split"));
        assert_eq!(
            watch::user(loaded.checked().unwrap(), "split")
                .unwrap()
                .token_file
                .as_deref(),
            real.canonicalize().unwrap().join("session").to_str(),
        );
        let manager = K8sClientManager::new();
        assert_eq!(
            manager
                .target_from(&loaded, "kept", None, None)
                .unwrap()
                .kubeconfig,
            first.canonicalize().unwrap().as_os_str(),
        );
        loaded
            .load_selected(&environment(&[&link, &first]))
            .unwrap();
        assert!(!loaded.needs_cli_copy("kept"));
        assert_eq!(
            manager
                .target_from(&loaded, "kept", None, None)
                .unwrap()
                .kubeconfig,
            second.canonicalize().unwrap().as_os_str()
        );
        loaded.load_selected(&environment(&[&link])).unwrap();
        assert!(loaded.needs_cli_copy("kept"));
        let refused = manager
            .target_from(&loaded, "kept", None, None)
            .unwrap_err();
        assert!(refused.to_string().contains("relative file paths"));
        loaded.load(vec![second]).unwrap();
        assert!(!loaded.needs_cli_copy("kept"));
    }

    /// Two directories can link the same file but keep different CAs.
    /// Swapping the directory must not mix a new CA with the earlier read.
    #[cfg(unix)]
    #[test]
    fn a_stamped_kubeconfig_keeps_its_directory_when_an_ancestor_link_moves() {
        use std::os::unix::fs::symlink;
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let target = root.join("real");
        std::fs::write(
            &target,
            "clusters: [{name: c, cluster: {certificate-authority: ca.pem}}]",
        )
        .unwrap();
        let first = root.join("first");
        let second = root.join("second");
        for parent in [&first, &second] {
            std::fs::create_dir(parent).unwrap();
            symlink(&target, parent.join("config")).unwrap();
        }
        let link = root.join("user");
        symlink(&first, &link).unwrap();
        let before = Lookup::new(vec![], Some(link.join("config").into_os_string()));
        let swap = root.join("swap");
        symlink(&second, &swap).unwrap();
        std::fs::rename(swap, &link).unwrap();
        let after = Lookup::new(vec![], Some(link.join("config").into_os_string()));
        assert_ne!(before.files, after.files, "the parents differ");
        for (lookup, parent) in [(before, first), (after, second)] {
            let mut loaded = LoadedKubeconfig::default();
            loaded.load_selected(&lookup).unwrap();
            let file = loaded.kubeconfig.unwrap();
            let ca = file.clusters[0]
                .cluster
                .as_ref()
                .unwrap()
                .certificate_authority
                .as_deref();
            assert_eq!(ca, parent.join("ca.pem").to_str());
        }
    }

    /// A non-Unicode directory cannot be encoded in kube's string fields.
    /// Falling back to a relative path would read from the process directory.
    #[cfg(unix)]
    #[test]
    fn a_stamped_kubeconfig_rejects_an_unrepresentable_base_only_when_needed() {
        use std::os::unix::ffi::OsStringExt;
        let dir = tempfile::tempdir().unwrap();
        let native = dir.path().join(std::ffi::OsString::from_vec(vec![0xff]));
        let file = write_kubeconfig(dir.path(), "config", &["first"]);
        let mut lookup = Lookup::new(vec![], Some(file.clone().into_os_string()));
        lookup.files[0].path = native.join("config");
        lookup.files[0].set_base(native.clone());
        let mut loaded = LoadedKubeconfig::default();
        loaded.load_selected(&lookup).unwrap();
        std::fs::write(&file, "users: [{name: u, user: {tokenFile: session}}]").unwrap();
        let mut lookup = Lookup::new(vec![], Some(file.into_os_string()));
        lookup.files[0].path = native.join("config");
        lookup.files[0].set_base(native);
        assert!(loaded.load_selected(&lookup).is_err());
        assert_eq!(loaded.kubeconfig.unwrap().contexts[0].name, "first");
    }

    /// Settings still knows a directory exists. A separator after a regular
    /// filename must not be stripped to make an invalid selection readable.
    #[test]
    fn a_stamped_kubeconfig_preserves_directory_suffixes() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().canonicalize().unwrap();
        let lookup = Lookup::new(vec![dir.path().join("")], None);
        assert_eq!(lookup.files[0].target(), Ok(Some(&folder)));
        let file = write_kubeconfig(dir.path(), "config", &["first"]);
        let mut loaded = LoadedKubeconfig::default();
        assert!(loaded.load(vec![file.join("")]).is_err());
    }

    /// A truncated two-byte code unit must fail the reload without a panic.
    #[test]
    fn a_stamped_kubeconfig_rejects_truncated_utf16() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config");
        for bytes in [[0xff, 0xfe, 0], [0xfe, 0xff, 0]] {
            std::fs::write(&path, bytes).unwrap();
            let mut loaded = LoadedKubeconfig::default();
            assert!(loaded.load(vec![path.clone()]).is_err());
            assert!(loaded.error.is_some());
        }
    }

    /// The home shorthand names one component and works with native path bytes.
    #[cfg(unix)]
    #[test]
    fn a_tilde_inside_a_filename_is_literal_and_native_bytes_round_trip() {
        use std::os::unix::ffi::OsStringExt;
        let literal = PathBuf::from("~backup");
        assert_eq!(expanded_path(&literal), literal);
        let name = std::ffi::OsString::from_vec(vec![0xff]);
        assert_eq!(
            expanded_path(&PathBuf::from("~").join(&name)),
            dirs::home_dir().unwrap().join(name)
        );
    }

    /// One unrepresentable path cannot redirect the other files to the home cluster.
    #[cfg(unix)]
    #[tokio::test]
    async fn a_non_unicode_env_entry_keeps_the_rest_of_the_selected_files() {
        use std::os::unix::ffi::OsStringExt;

        let dir = tempfile::tempdir().unwrap();
        let wanted = write_kubeconfig(dir.path(), "wanted", &["shop"]);
        let other = dir
            .path()
            .join("gone")
            .join(std::ffi::OsString::from_vec(vec![0xff]));
        let listed = std::env::join_paths([&wanted, &other]).unwrap();
        let _env = KubeconfigEnv::set(listed).await;
        let lookup = Lookup::current(vec![]);
        assert_eq!(lookup.origin, "env");
        let mut loaded = LoadedKubeconfig::default();
        loaded.load_selected(&lookup).unwrap();
        assert_eq!(loaded.files, [wanted.canonicalize().unwrap()]);
    }

    /// Re-resolving a link after recording it can leave an unrelated client under an unchanged stamp.
    #[cfg(unix)]
    #[test]
    fn the_loader_uses_the_targets_it_stamped_even_if_a_link_changes_during_the_read() {
        let dir = tempfile::tempdir().unwrap();
        let a = write_kubeconfig(dir.path(), "a", &["first"]);
        let b = write_kubeconfig(dir.path(), "b", &["second"]);
        let link = dir.path().join("link");
        std::os::unix::fs::symlink(&a, &link).unwrap();
        let paths = vec![link.clone()];
        let lookup = Lookup::new(paths, None);
        let swap = dir.path().join("swap");
        std::os::unix::fs::symlink(&b, &swap).unwrap();
        std::fs::rename(swap, link).unwrap();
        let mut loaded = LoadedKubeconfig::default();
        loaded.load_selected(&lookup).unwrap();
        assert_eq!(loaded.files, [a.canonicalize().unwrap()]);
        assert_eq!(loaded.kubeconfig.unwrap().contexts[0].name, "first");
    }

    /// A cluster that refuses `/version` failed the connection with kube's
    /// `Debug` dump of the status on the Clusters screen. Fails if a refusal
    /// in the chain is said with its `Status { ... }` tail again.
    #[test]
    fn a_refused_version_read_is_said_without_the_status_dump() {
        let status: kube::core::Status = serde_json::from_str(
            r#"{"kind":"Status","apiVersion":"v1","metadata":{},"status":"Failure","message":"forbidden: User \"system:anonymous\" cannot get path \"/version\"","reason":"Forbidden","details":{},"code":403}"#,
        )
        .unwrap();
        let shown = with_causes(&kube::Error::Api(Box::new(status)));
        assert!(shown.contains("cannot get path"), "{shown}");
        assert!(!shown.contains("Status {"), "{shown}");
    }

    /// Dana's app log held nginx's whole 502 page under "Failed to get server
    /// version: 502 Bad Gateway". Fails if the `Status` under the error is
    /// said again with its body.
    #[test]
    fn an_html_page_in_the_chain_is_said_as_its_status_line() {
        let status = kube::core::Status::failure(
            "<html>\r\n<head><title>502 Bad Gateway</title></head>\r\n<body>\r\n<center><h1>502 Bad Gateway</h1></center>\r\n<hr><center>nginx</center>\r\n</body>\r\n</html>\r\n",
            "Failed to parse error data",
        )
        .with_code(502);
        let shown = with_causes(&kube::Error::Api(Box::new(status)));
        assert_eq!(shown, "502 Bad Gateway");
    }

    #[tokio::test]
    async fn test_client_manager_creation() {
        let manager = K8sClientManager::new();
        assert!(manager.connected_contexts().is_empty());
    }

    /// Every context row on the Clusters screen states how it
    /// authenticates. If this fails, either a shape the file describes
    /// perfectly well has started reading as "cannot tell", or — worse —
    /// an entry the app cannot classify has started claiming a mechanism.
    #[test]
    fn every_user_shape_is_classified_or_admitted() {
        let kubeconfig: Kubeconfig = serde_yaml::from_str(
            r"
apiVersion: v1
kind: Config
users:
  - name: embedded-cert
    user:
      client-certificate-data: Zm9v
      client-key-data: YmFy
  - name: cert-on-disk
    user:
      client-certificate: /home/u/.minikube/client.crt
      client-key: /home/u/.minikube/client.key
  - name: inline-token
    user:
      token: abc123
  - name: token-on-disk
    user:
      tokenFile: /var/run/secrets/token
  - name: basic
    user:
      username: admin
      password: hunter2
  - name: legacy-oidc
    user:
      auth-provider:
        name: oidc
  - name: plugin
    user:
      exec:
        apiVersion: client.authentication.k8s.io/v1beta1
        command: kubelogin
  - name: plugin-wins-over-cert
    user:
      client-certificate-data: Zm9v
      exec:
        apiVersion: client.authentication.k8s.io/v1beta1
        command: kubelogin
  - name: empty
    user: {}
  - name: key-only
    user:
      client-key: /home/u/only.key
",
        )
        .expect("parse");

        let of = |user: &str| auth_for_user(&kubeconfig, user);
        assert_eq!(
            of("embedded-cert"),
            ContextAuth::ClientCertificate { source: None }
        );
        assert_eq!(
            of("cert-on-disk"),
            ContextAuth::ClientCertificate {
                source: Some("/home/u/.minikube/client.crt".to_string())
            }
        );
        assert_eq!(of("inline-token"), ContextAuth::Token { source: None });
        assert_eq!(
            of("token-on-disk"),
            ContextAuth::Token {
                source: Some("/var/run/secrets/token".to_string())
            }
        );
        assert_eq!(
            of("basic"),
            ContextAuth::Basic {
                username: Some("admin".to_string())
            }
        );
        assert_eq!(
            of("legacy-oidc"),
            ContextAuth::AuthProvider {
                name: "oidc".to_string()
            }
        );
        assert_eq!(of("plugin"), ContextAuth::Exec);
        assert_eq!(of("plugin-wins-over-cert"), ContextAuth::Exec);
        assert_eq!(of("empty"), ContextAuth::Unrecognised);
        assert_eq!(of("key-only"), ContextAuth::Unrecognised);
        assert_eq!(of("no-such-user"), ContextAuth::Unrecognised);
    }

    #[test]
    fn canonicalize_resolves_dot_segments() {
        // a/./b/../b → a/b after canonicalize, given a/b exists.
        let dir = tempfile::tempdir().expect("tempdir");
        let real = dir.path().join("real-kubeconfig");
        std::fs::File::create(&real)
            .unwrap()
            .write_all(b"apiVersion: v1\nkind: Config\n")
            .unwrap();

        let twisty = dir.path().join("./real-kubeconfig");

        let resolved = canonicalize_kubeconfig_path(&twisty).expect("canonicalize");
        // Compare against the real path's canonical form (handles macOS
        // /var → /private/var symlink).
        assert_eq!(
            resolved,
            real.canonicalize().unwrap(),
            "twisty path should resolve to the same canonical path"
        );
    }

    #[tokio::test]
    async fn load_kubeconfig_resolved_uses_override_path_when_some() {
        // The auth flow's "use my override" semantics: when
        // AppConfig.kubeconfig_path is Some, `load_kubeconfig_resolved`
        // must read that file (not $KUBECONFIG / ~/.kube/config).
        let dir = tempfile::tempdir().expect("tempdir");
        let override_path = dir.path().join("custom-kubeconfig.yaml");
        std::fs::write(
            &override_path,
            b"apiVersion: v1\nkind: Config\ncurrent-context: my-override-ctx\ncontexts:\n  - name: my-override-ctx\n    context:\n      cluster: c\n      user: u\nclusters: []\nusers: []\n",
        )
        .unwrap();

        let manager = K8sClientManager::new();
        manager
            .load_kubeconfig_resolved(vec![override_path.clone()])
            .await
            .expect("load with override");

        let loaded = manager.kubeconfig().await.expect("kubeconfig populated");
        assert_eq!(
            loaded.current_context.as_deref(),
            Some("my-override-ctx"),
            "override path should have been loaded, not the default kubeconfig"
        );
        // The override path is recorded so a later command (e.g. a
        // "show me which kubeconfig is active" UI affordance) can read it.
        let recorded = manager.kubeconfig_path().await;
        assert_eq!(recorded, Some(override_path.canonicalize().unwrap()));
    }

    #[tokio::test]
    async fn load_kubeconfig_resolved_falls_back_to_default_when_none() {
        // None override must route through `load_kubeconfig()`, which
        // respects $KUBECONFIG or ~/.kube/config.
        let dir = tempfile::tempdir().expect("tempdir");
        let fake_kubeconfig = dir.path().join("test-default.yaml");
        std::fs::write(
            &fake_kubeconfig,
            b"apiVersion: v1\nkind: Config\ncurrent-context: from-env\ncontexts:\n  - name: from-env\n    context:\n      cluster: c\n      user: u\nclusters: []\nusers: []\n",
        )
        .unwrap();

        let manager = K8sClientManager::new();
        let env = KubeconfigEnv::set(&fake_kubeconfig).await;
        let result = manager.load_kubeconfig_resolved(Vec::new()).await;
        drop(env);
        result.expect("load with default");

        assert_eq!(
            manager.kubeconfig_path().await,
            Some(fake_kubeconfig.canonicalize().unwrap()),
            "a default load names the file $KUBECONFIG pointed at"
        );
    }

    /// Tests that set `$KUBECONFIG` take turns: it is one variable for the
    /// whole process.
    static KUBECONFIG_TURN: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

    pub(crate) struct KubeconfigEnv {
        prior: Option<std::ffi::OsString>,
        _turn: tokio::sync::MutexGuard<'static, ()>,
    }

    impl KubeconfigEnv {
        pub(crate) async fn set(value: impl AsRef<std::ffi::OsStr>) -> Self {
            let turn = KUBECONFIG_TURN.lock().await;
            let prior = std::env::var_os("KUBECONFIG");
            // SAFETY: every test that writes the variable holds the turn.
            unsafe { std::env::set_var("KUBECONFIG", value) };
            Self { prior, _turn: turn }
        }
    }

    impl Drop for KubeconfigEnv {
        fn drop(&mut self) {
            // SAFETY: as in `set`, under the turn.
            unsafe {
                match self.prior.take() {
                    Some(v) => std::env::set_var("KUBECONFIG", v),
                    None => std::env::remove_var("KUBECONFIG"),
                }
            }
        }
    }

    /// Would put the last good file's name beside a failed default load's
    /// error, sending the reader to fix a file that was fine — or the failed
    /// file's name beside the good file's parse, naming as the app's
    /// kubeconfig a file that would not load.
    #[tokio::test]
    async fn a_default_load_that_fails_names_the_file_it_read() {
        let dir = tempfile::tempdir().expect("tempdir");
        let good = write_kubeconfig(dir.path(), "good.yaml", &["prod"]);
        let bad = dir.path().join("bad.yaml");
        std::fs::write(&bad, "clusters: [ this is not\n").unwrap();

        let manager = K8sClientManager::new();
        manager
            .load_kubeconfig_resolved(vec![good.clone()])
            .await
            .expect("good");
        let env = KubeconfigEnv::set(&bad).await;
        let failed = manager.load_kubeconfig().await;
        drop(env);

        assert!(failed.is_err());
        let loaded = manager.loaded().await;
        assert!(loaded.error.is_some());
        assert_eq!(loaded.failed_source, Some(bad.canonicalize().unwrap()));
        assert_eq!(loaded.source, Some(good.canonicalize().unwrap()));
        assert_eq!(
            manager.kubeconfig_path().await,
            Some(good.canonicalize().unwrap()),
            "the file the app still reads its contexts from"
        );
    }

    /// Would keep naming a file that failed once after a later load
    /// succeeded, beside no error.
    #[tokio::test]
    async fn a_load_that_succeeds_clears_the_failed_file() {
        let dir = tempfile::tempdir().expect("tempdir");
        let good = write_kubeconfig(dir.path(), "good.yaml", &["prod"]);
        let gone = dir.path().join("gone.yaml");

        let manager = K8sClientManager::new();
        assert!(manager.load_kubeconfig_from_path(gone).await.is_err());
        assert!(manager.loaded().await.failed_source.is_some());
        manager.load_kubeconfig_from_path(good).await.expect("good");

        let loaded = manager.loaded().await;
        assert_eq!(loaded.error, None);
        assert_eq!(loaded.failed_source, None);
    }

    /// Would fail the whole load on a `$KUBECONFIG` entry that is not there,
    /// which the list it came from drops as kubectl does — and name the raw
    /// variable, a path that does not exist, as the file.
    #[tokio::test]
    async fn a_missing_entry_beside_one_file_loads_that_file() {
        let dir = tempfile::tempdir().expect("tempdir");
        let good = write_kubeconfig(dir.path(), "good.yaml", &["prod"]);
        let listed = std::env::join_paths([dir.path().join("gone.yaml"), good.clone()]).unwrap();

        let manager = K8sClientManager::new();
        let env = KubeconfigEnv::set(&listed).await;
        let loaded = manager.load_kubeconfig().await;
        drop(env);

        loaded.expect("the file that is there loads");
        assert_eq!(
            manager.kubeconfig_path().await,
            Some(good.canonicalize().unwrap())
        );
    }

    /// Would leave the previous file and no error on record after a pinned
    /// file that is not there: the failure never reached the diagnostics.
    #[tokio::test]
    async fn a_missing_pinned_file_is_the_failure_on_record() {
        let dir = tempfile::tempdir().expect("tempdir");
        let good = write_kubeconfig(dir.path(), "good.yaml", &["prod"]);
        let gone = dir.path().join("gone.yaml");

        let manager = K8sClientManager::new();
        manager
            .load_kubeconfig_resolved(vec![good.clone()])
            .await
            .expect("good");
        assert!(manager
            .load_kubeconfig_from_path(gone.clone())
            .await
            .is_err());

        let loaded = manager.loaded().await;
        assert!(loaded.error.is_some());
        assert_eq!(loaded.failed_source, Some(gone));
        assert_eq!(loaded.source, Some(good.canonicalize().unwrap()));
    }

    /// A CLI left to its own defaults, or to a file the context is not in,
    /// resolves the name somewhere the app did not read it.
    #[tokio::test]
    async fn a_cli_is_pointed_at_the_file_its_context_was_read_from() {
        let dir = tempfile::tempdir().expect("tempdir");
        let work = write_kubeconfig(dir.path(), "work.yaml", &["prod"]);
        let home = write_kubeconfig(dir.path(), "home.yaml", &["lab"]);
        let both = [work.canonicalize().unwrap(), home.canonicalize().unwrap()];

        let manager = K8sClientManager::new();
        manager
            .load_kubeconfig_resolved(vec![work.clone(), home])
            .await
            .expect("merged");
        let merged = manager.cli_target("lab").await.expect("target");
        assert_eq!(merged.context, "lab");
        assert_eq!(merged.kubeconfig, both[1].as_os_str());

        manager
            .load_kubeconfig_resolved(vec![work])
            .await
            .expect("one file");
        let single = manager.cli_target("prod").await.expect("target");
        assert_eq!(single.kubeconfig, both[0].as_os_str());
    }

    /// helm 3.12 takes the last file's entry for a name two files carry and
    /// kubectl 1.37 the first's. Handed both files, an uninstall confirmed on
    /// one cluster ran as the other file's user.
    #[tokio::test]
    async fn a_context_two_files_name_reaches_a_cli_in_the_one_file_the_app_took_it_from() {
        let dir = tempfile::tempdir().expect("tempdir");
        let first = write_whole(dir.path(), "first.yaml", "dup", "dup", "admin");
        let second = write_whole(dir.path(), "second.yaml", "dup", "dup", "guest");

        let manager = K8sClientManager::new();
        manager
            .load_kubeconfig_resolved(vec![first.clone(), second])
            .await
            .expect("merged");

        let target = manager.cli_target("dup").await.expect("target");
        assert_eq!(target.kubeconfig, first.canonicalize().unwrap().as_os_str());
    }

    /// A context in one file with its cluster in another needs both, and
    /// only those: a third file is one more place to name it again.
    #[tokio::test]
    async fn a_context_spread_over_two_files_reaches_a_cli_in_both_and_no_other() {
        let dir = tempfile::tempdir().expect("tempdir");
        let other = write_whole(dir.path(), "other.yaml", "lab", "lab", "lab");
        let contexts = write_whole(dir.path(), "contexts.yaml", "prod", "", "prod");
        let clusters = write_whole(dir.path(), "clusters.yaml", "", "prod", "");
        let wanted = [
            contexts.canonicalize().unwrap(),
            clusters.canonicalize().unwrap(),
        ];

        let manager = K8sClientManager::new();
        manager
            .load_kubeconfig_resolved(vec![other, contexts, clusters])
            .await
            .expect("merged");

        let target = manager.cli_target("prod").await.expect("target");
        assert_eq!(target.kubeconfig, std::env::join_paths(&wanted).unwrap());
    }

    /// Two original files disagree, but the verified snapshot uses exactly one cluster.
    #[tokio::test]
    async fn a_child_snapshot_accepts_the_unambiguous_result_of_a_conflicting_merge() {
        let dir = tempfile::tempdir().unwrap();
        let first = write_whole(dir.path(), "first.yaml", "prod", "prod", "");
        let second = write_whole(dir.path(), "second.yaml", "prod", "prod", "test-user");
        let manager = K8sClientManager::new();
        manager
            .load_kubeconfig_resolved(vec![first, second])
            .await
            .unwrap();
        assert!(manager.cli_target("prod").await.is_err());
        let proxy = manager
            .process_target_for_login("prod", None, "kubectl")
            .await
            .unwrap();
        crate::tls::provider();
        manager.connect("prod").await.unwrap();
        let helm = manager.connected_process_target("prod").await.unwrap();
        for target in [proxy, helm] {
            let config = Kubeconfig::read_from(&target.cli.kubeconfig).unwrap();
            assert_eq!(config.clusters.len(), 1);
            assert_eq!(
                config.clusters[0]
                    .cluster
                    .as_ref()
                    .unwrap()
                    .server
                    .as_deref(),
                Some("https://first.yaml.invalid")
            );
            assert!(config.auth_infos[0]
                .auth_info
                .as_ref()
                .unwrap()
                .token
                .is_some());
        }
    }

    /// Where the context is in one file and its cluster in a second that
    /// names the context again, every list of files reads two ways.
    #[tokio::test]
    async fn a_cli_has_no_target_where_the_files_a_context_needs_name_it_twice() {
        let dir = tempfile::tempdir().expect("tempdir");
        let contexts = write_whole(dir.path(), "contexts.yaml", "prod", "", "prod");
        let again = write_whole(dir.path(), "again.yaml", "prod", "prod", "guest");

        let manager = K8sClientManager::new();
        manager
            .load_kubeconfig_resolved(vec![contexts, again])
            .await
            .expect("merged");

        let refused = manager.cli_target("prod").await.expect_err("ambiguous");
        let said = refused.to_string();
        assert!(
            said.contains("contexts.yaml") && said.contains("again.yaml"),
            "{said}"
        );
    }

    /// One file naming a context (cluster and user of the context's name),
    /// a cluster and a user; an empty name leaves that entry out.
    fn write_whole(
        dir: &std::path::Path,
        file: &str,
        context: &str,
        cluster: &str,
        user: &str,
    ) -> PathBuf {
        let path = dir.join(file);
        let entry = |name: &str, body: String| {
            if name.is_empty() {
                " []".to_string()
            } else {
                format!("\n  - name: {body}")
            }
        };
        let text = [
            "apiVersion: v1\nkind: Config\ncontexts:".to_string(),
            entry(
                context,
                format!("{context}\n    context:\n      cluster: {context}\n      user: {context}"),
            ),
            "\nclusters:".to_string(),
            entry(
                cluster,
                format!("{cluster}\n    cluster:\n      server: https://{file}.invalid"),
            ),
            "\nusers:".to_string(),
            entry(user, format!("{context}\n    user:\n      token: {user}")),
        ]
        .concat();
        std::fs::write(&path, text + "\n").expect("fixture");
        path
    }

    /// A default load reads one file out of `$KUBECONFIG`; the CLI gets that
    /// file rather than the variable, whose missing entries the app dropped.
    #[tokio::test]
    async fn a_cli_is_pointed_at_the_file_a_default_load_read() {
        let dir = tempfile::tempdir().expect("tempdir");
        let good = write_kubeconfig(dir.path(), "good.yaml", &["prod"]);

        let manager = K8sClientManager::new();
        let env = KubeconfigEnv::set(&good).await;
        let loaded = manager.load_kubeconfig().await;
        drop(env);
        loaded.expect("loads");

        let target = manager.cli_target("prod").await.expect("target");
        assert_eq!(target.kubeconfig, good.canonicalize().unwrap().as_os_str());
    }

    /// A context gone from the kubeconfig, or never in it, is no target:
    /// every loaded file was handed out for it, and the CLI found it in none.
    #[tokio::test]
    async fn a_context_the_kubeconfig_does_not_hold_is_no_cli_target() {
        let dir = tempfile::tempdir().expect("tempdir");
        let work = write_kubeconfig(dir.path(), "work.yaml", &["prod"]);
        let home = write_kubeconfig(dir.path(), "home.yaml", &["lab"]);
        let manager = K8sClientManager::new();
        manager
            .load_kubeconfig_resolved(vec![work, home])
            .await
            .expect("merged");
        let refused = manager.cli_target("default").await.expect_err("not there");
        assert!(refused.to_string().contains("No context named \"default\""));
        assert!(manager.cli_target("lab").await.is_ok());
    }

    /// With nothing loaded there are no files to name, and a CLI started
    /// anyway would be reading its own.
    #[tokio::test]
    async fn a_cli_has_no_target_before_a_kubeconfig_is_loaded() {
        let manager = K8sClientManager::new();
        assert!(manager.cli_target("prod").await.is_err());
    }

    fn write_kubeconfig(dir: &std::path::Path, name: &str, contexts: &[&str]) -> PathBuf {
        let path = dir.join(name);
        let mut file = std::fs::File::create(&path).expect("fixture");
        writeln!(file, "apiVersion: v1\nkind: Config\ncontexts:").expect("write");
        for context in contexts {
            writeln!(
                file,
                "  - name: {context}\n    context:\n      cluster: {context}\n      user: {context}"
            )
            .expect("write");
        }
        writeln!(file, "clusters: []\nusers: []").expect("write");
        path
    }

    /// Two files, one cluster list. The whole point of #80: a work file and
    /// a home file without having to paste them into one.
    #[tokio::test]
    async fn several_files_become_one_cluster_list() {
        let dir = tempfile::tempdir().expect("tempdir");
        let work = write_kubeconfig(dir.path(), "work.yaml", &["prod", "stage"]);
        let home = write_kubeconfig(dir.path(), "home.yaml", &["nas"]);

        let manager = K8sClientManager::new();
        manager
            .load_kubeconfig_resolved(vec![work, home])
            .await
            .expect("both files parse");

        let kubeconfig = manager.kubeconfig().await.expect("merged");
        let mut names: Vec<&str> = kubeconfig
            .contexts
            .iter()
            .map(|c| c.name.as_str())
            .collect();
        names.sort_unstable();
        assert_eq!(names, ["nas", "prod", "stage"]);
    }

    /// Which file a context came from, which is the question somebody with
    /// two files is actually asking.
    #[tokio::test]
    async fn each_context_remembers_the_file_it_came_from() {
        let dir = tempfile::tempdir().expect("tempdir");
        let work = write_kubeconfig(dir.path(), "work.yaml", &["prod"]);
        let home = write_kubeconfig(dir.path(), "home.yaml", &["nas"]);

        let manager = K8sClientManager::new();
        manager
            .load_kubeconfig_resolved(vec![work.clone(), home.clone()])
            .await
            .expect("both files parse");

        let origins = manager.context_origins().await;
        assert_eq!(origins.get("prod"), Some(&work.canonicalize().unwrap()));
        assert_eq!(origins.get("nas"), Some(&home.canonicalize().unwrap()));
    }

    /// kube merges the way kubectl does: the first file to name something
    /// wins, and the later one does not overwrite it. A reader who put their
    /// work file first expects work's `prod` to be the `prod` they get.
    #[tokio::test]
    async fn the_first_file_to_name_a_context_keeps_it() {
        let dir = tempfile::tempdir().expect("tempdir");
        let first = write_kubeconfig(dir.path(), "first.yaml", &["shared"]);
        let second = write_kubeconfig(dir.path(), "second.yaml", &["shared", "extra"]);

        let manager = K8sClientManager::new();
        manager
            .load_kubeconfig_resolved(vec![first.clone(), second])
            .await
            .expect("both files parse");

        let kubeconfig = manager.kubeconfig().await.expect("merged");
        assert_eq!(
            kubeconfig
                .contexts
                .iter()
                .filter(|c| c.name == "shared")
                .count(),
            1,
            "a name claimed twice is one context, not two"
        );
        assert_eq!(
            manager.context_origins().await.get("shared"),
            Some(&first.canonicalize().unwrap()),
            "the file that won the merge is the one named"
        );
    }

    /// A file that will not parse fails the load rather than being skipped.
    /// Skipping would leave a cluster list with holes in it and nothing on
    /// screen to say which file is broken, or that one is.
    #[tokio::test]
    async fn one_unreadable_file_fails_the_whole_load() {
        let dir = tempfile::tempdir().expect("tempdir");
        let good = write_kubeconfig(dir.path(), "good.yaml", &["prod"]);
        let bad = dir.path().join("bad.yaml");
        std::fs::write(&bad, "clusters: [ this is not\n  a kubeconfig\n").expect("write");

        let manager = K8sClientManager::new();
        let failed = manager
            .load_kubeconfig_resolved(vec![good, bad.clone()])
            .await;

        let err = failed.expect_err("a broken file is not a partial success");
        assert!(
            err.to_string().contains("bad.yaml"),
            "the error has to name the file to go and fix: {err}"
        );
    }

    #[test]
    fn canonicalize_rejects_missing_file() {
        let bogus = std::path::Path::new("/nonexistent/path/to/kubeconfig-xyz-12345");
        let err = canonicalize_kubeconfig_path(bogus).unwrap_err();
        match err {
            Error::Auth(AuthError::Kubeconfig(msg)) => {
                assert!(
                    msg.contains("Cannot resolve"),
                    "expected resolve error, got {msg:?}"
                );
            }
            other => panic!("expected Kubeconfig auth error, got {other:?}"),
        }
    }
}

#[cfg(test)]
mod read_deadline_tests {
    use super::*;

    /// The frontend says this number in a sentence, and neither side can see
    /// the other's constant. `src/contracts/read-deadlines.json` holds them equal;
    /// this test and its twin in `src/ui/lib/read-deadline.test.ts` enforce it.
    #[test]
    fn the_read_deadline_is_the_number_the_shared_file_states() {
        const SHARED: &str = include_str!("../../../contracts/read-deadlines.json");

        #[derive(serde::Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Deadlines {
            list_deadline_seconds: u64,
        }

        let shared: Deadlines = serde_json::from_str(SHARED).expect("shared deadlines parse");
        assert_eq!(READ_DEADLINE.as_secs(), shared.list_deadline_seconds);
    }

    /// The deadline itself, against a server that accepts the connection and
    /// then says nothing — which is the shape this exists for. Deleting the
    /// layer from `client_with_deadline` leaves this hanging until the test
    /// harness kills it; nothing else in the suite notices it is gone.
    #[tokio::test]
    async fn a_server_that_accepts_and_never_answers_ends_in_a_deadline() {
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
            .await
            .expect("bind");
        let port = listener.local_addr().expect("addr").port();
        // Accepted and then held: the client gets a connection and no bytes.
        tokio::spawn(async move {
            let mut held = Vec::new();
            while let Ok((socket, _)) = listener.accept().await {
                held.push(socket);
            }
        });

        let config = Config::new(
            format!("http://127.0.0.1:{port}")
                .parse()
                .expect("cluster url"),
        );
        let client =
            client_with_deadline(config, std::time::Duration::from_millis(200)).expect("client");

        let request = http::Request::get("/api/v1/namespaces")
            .body(Vec::new())
            .expect("request");
        let answer = tokio::time::timeout(
            std::time::Duration::from_secs(10),
            client.request_text(request),
        )
        .await;

        let answer = answer.expect("the deadline has to end the wait, not the test harness");
        assert!(
            answer.is_err(),
            "a server that never answers cannot produce a body"
        );
    }
}
