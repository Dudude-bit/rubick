//! The kubeconfig, looked at again while the app runs. A connected
//! context's client is built once from its entry; `kind create` and every
//! cloud CLI rewrite that entry by writing a new file and renaming it over
//! the old, so the files are stated by inode as well as size and time, and
//! an entry is compared by what it says: a token a CLI refreshed in place is
//! not another cluster.

use std::collections::hash_map::DefaultHasher;
use std::collections::HashMap;
use std::hash::{Hash, Hasher};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, SystemTime};

use kube::config::Kubeconfig;
use tokio::sync::broadcast;

use super::K8sClientManager;
use crate::state::AppEvent;

const LOOK_EVERY: Duration = Duration::from_secs(2);

/// What a `kubectl`-style auth provider rewrites in place on every refresh.
const REFRESHED: &[&str] = &[
    "access-token",
    "expiry",
    "expires-in",
    "expires-on",
    "id-token",
    "refresh-token",
];

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Input {
    pub path: PathBuf,
    file: Result<Option<FileState>, String>,
}

impl Input {
    pub fn target(&self) -> Result<Option<&PathBuf>, &str> {
        self.selected().map(|file| file.map(|(target, _)| target))
    }

    pub(super) fn selected(&self) -> Result<Option<(&PathBuf, &std::path::Path)>, &str> {
        self.file
            .as_ref()
            .map(|file| file.as_ref().map(|f| (&f.target, f.base.as_path())))
            .map_err(String::as_str)
    }

    #[cfg(test)]
    pub(super) fn set_base(&mut self, base: PathBuf) {
        self.file.as_mut().unwrap().as_mut().unwrap().base = base;
    }
}

pub(super) type Stamp = Vec<Input>;

#[derive(Debug, Clone, PartialEq, Eq)]
struct FileState {
    target: PathBuf,
    base: PathBuf,
    inode: u64,
    size: u64,
    modified: SystemTime,
}

#[cfg(unix)]
fn inode(meta: &std::fs::Metadata) -> u64 {
    use std::os::unix::fs::MetadataExt;
    meta.ino()
}

#[cfg(not(unix))]
fn inode(_: &std::fs::Metadata) -> u64 {
    0
}

impl FileState {
    fn read(path: &std::path::Path) -> std::io::Result<Self> {
        let selected = super::expanded_path(path);
        // A trailing separator or "/." must not turn a non-file path into a file.
        let bytes = selected.as_os_str().as_encoded_bytes();
        let leaf = selected
            .file_name()
            .filter(|name| bytes.ends_with(name.as_encoded_bytes()));
        let (base, target) = if let (Some(parent), Some(name)) = (selected.parent(), leaf) {
            // A directory link can switch between two directories with
            // links to one config but different certificates.
            let base = parent.join(".").canonicalize()?;
            let target = base.join(name).canonicalize()?;
            (base, target)
        } else {
            let directory = selected.canonicalize()?;
            (directory.clone(), directory)
        };
        let meta = std::fs::metadata(&target)?;
        if leaf.is_none() && !meta.is_dir() {
            return Err(std::io::ErrorKind::NotADirectory.into());
        }
        Ok(Self {
            target,
            base,
            inode: inode(&meta),
            size: meta.len(),
            modified: meta.modified().unwrap_or(SystemTime::UNIX_EPOCH),
        })
    }
}

pub(super) fn stamp(paths: Vec<PathBuf>) -> Stamp {
    paths
        .into_iter()
        .map(|path| {
            let file = match FileState::read(&path) {
                Ok(held) => Ok(Some(held)),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
                Err(e) => Err(format!(
                    "Cannot resolve kubeconfig path {}: {e}",
                    path.display()
                )),
            };
            Input { path, file }
        })
        .collect()
}

/// Refreshed tokens need not move a watch. A command, however, must use
/// the credentials that were actually issued to the connected client.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) struct OidcStamp {
    id: Option<[u8; 32]>,
    refresh: Option<[u8; 32]>,
}

impl std::fmt::Debug for OidcStamp {
    fn fmt(&self, out: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        out.write_str("OidcStamp")
    }
}

impl OidcStamp {
    pub(crate) fn from_provider(provider: &kube::config::AuthProviderConfig) -> Self {
        let field = |key| provider.config.get(key).map(String::as_str);
        Self::new(field("id-token"), field("refresh-token"))
    }

    pub(crate) fn issued(
        provider: &kube::config::AuthProviderConfig,
        result: &crate::auth::AuthResult,
    ) -> Self {
        Self::new(
            Some(&result.token),
            result
                .refresh_token
                .as_deref()
                .or_else(|| provider.config.get("refresh-token").map(String::as_str)),
        )
    }

    pub(crate) fn new(id: Option<&str>, refresh: Option<&str>) -> Self {
        use sha2::{Digest, Sha256};
        let stamp = |text: &str| Sha256::digest(text.as_bytes()).into();
        Self {
            id: id.map(stamp),
            refresh: refresh.map(stamp),
        }
    }
}

pub(super) fn user_name<'a>(file: &'a Kubeconfig, name: &str) -> Option<&'a str> {
    let entry = file
        .contexts
        .iter()
        .find(|c| c.name == name)?
        .context
        .as_ref()?;
    entry.user.as_deref()
}

pub(crate) fn user<'a>(file: &'a Kubeconfig, name: &str) -> Option<&'a kube::config::AuthInfo> {
    let name = user_name(file, name)?;
    file.auth_infos
        .iter()
        .find(|u| u.name == name)?
        .auth_info
        .as_ref()
}

pub(crate) fn oidc(file: &Kubeconfig, name: &str) -> Option<OidcStamp> {
    let user = user(file, name).filter(|user| user.exec.is_none())?;
    let provider = user.auth_provider.as_ref().filter(|p| p.name == "oidc")?;
    Some(OidcStamp::from_provider(provider))
}

/// The entry that supplied a client, excluding tokens rewritten by its own refresh.
fn print(kubeconfig: &Kubeconfig, named: &kube::config::NamedContext) -> u64 {
    let value = |item: Option<serde_json::Value>| item.unwrap_or(serde_json::Value::Null);
    let context = named.context.as_ref();
    let cluster = context.and_then(|c| {
        kubeconfig
            .clusters
            .iter()
            .find(|cluster| cluster.name == c.cluster)
            .and_then(|cluster| serde_json::to_value(&cluster.cluster).ok())
    });
    let mut user = value(context.and_then(|c| c.user.as_ref()).and_then(|name| {
        kubeconfig
            .auth_infos
            .iter()
            .find(|user| user.name == *name)
            .and_then(|user| serde_json::to_value(&user.auth_info).ok())
    }));
    if let Some(config) = user
        .pointer_mut("/auth-provider/config")
        .and_then(serde_json::Value::as_object_mut)
    {
        config.retain(|key, _| !REFRESHED.contains(&key.as_str()));
    }
    let mut hasher = DefaultHasher::new();
    if let Some(context) = context {
        (&context.cluster, &context.user, &context.namespace).hash(&mut hasher);
    }
    format!("{}\n{user}", value(cluster)).hash(&mut hasher);
    hasher.finish()
}

pub(crate) fn find_entry(kubeconfig: &Kubeconfig, context: &str) -> Option<u64> {
    kubeconfig
        .contexts
        .iter()
        .find(|named| named.name == context)
        .map(|named| print(kubeconfig, named))
}

pub(crate) fn entry(kubeconfig: &Kubeconfig, context: &str) -> crate::error::Result<u64> {
    find_entry(kubeconfig, context)
        .ok_or_else(|| crate::error::Error::NotConnected(context.to_string()))
}

fn prints(kubeconfig: &Kubeconfig) -> HashMap<String, u64> {
    let mut entries = HashMap::new();
    for named in &kubeconfig.contexts {
        entries
            .entry(named.name.clone())
            .or_insert_with(|| print(kubeconfig, named));
    }
    entries
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(super) struct Looked {
    changed: Vec<String>,
    named: bool,
    pub(super) layout: bool,
}

pub(super) fn same_inputs(left: &Stamp, right: &Stamp) -> bool {
    left.iter()
        .map(|input| input.path.as_os_str())
        .eq(right.iter().map(|input| input.path.as_os_str()))
}

impl super::LoadedKubeconfig {
    /// Any read can move the CLI target between ticks, even A → B → A.
    /// Accumulate the affected names until the watcher hands them to the window.
    pub(super) fn note_changes(&mut self, previous: &mut Self) {
        if previous.stamp.is_empty() && previous.error.is_none() {
            return;
        }
        self.pending = previous.pending.take();
        let old = previous.kubeconfig.as_ref().map(prints).unwrap_or_default();
        let new = self.kubeconfig.as_ref().map(prints).unwrap_or_default();
        let layout = self.pinned != previous.pinned
            || !same_inputs(&self.stamp, &previous.stamp)
            || self.files != previous.files
            || self.named != previous.named
            || self.rebased != previous.rebased
            || previous.error.is_some();
        if self.stamp == previous.stamp && !layout && old == new {
            return;
        }
        let pending = self.pending.get_or_insert_default();
        pending.named |= old.len() != new.len() || new.keys().any(|name| !old.contains_key(name));
        pending.layout |= layout;
        pending.changed.extend(
            old.into_iter()
                .filter_map(|(name, prior)| (new.get(&name) != Some(&prior)).then_some(name)),
        );
        pending.changed.sort_unstable();
        pending.changed.dedup();
    }
}

fn look_then(
    loaded: &mut super::LoadedKubeconfig,
    overrides: Vec<PathBuf>,
    read: impl FnOnce(),
) -> Option<Looked> {
    let lookup = super::Lookup::current(overrides);
    if lookup.files != loaded.stamp || loaded.error.is_some() {
        if loaded.stamp.is_empty() {
            if loaded.error.is_none()
                || lookup
                    .files
                    .iter()
                    .all(|input| matches!(input.file, Ok(None)))
            {
                return None;
            }
        } else if !same_inputs(&lookup.files, &loaded.stamp) {
            loaded.retry_current = false;
            return loaded.pending.take();
        }
        // A half-written file is retried without holding back the last successful load.
        if loaded.load_selected(&lookup).is_ok() {
            read();
        }
    }
    loaded.pending.take()
}

fn poll(
    loaded: &mut super::LoadedKubeconfig,
    read: crate::error::Result<Vec<PathBuf>>,
) -> Option<Looked> {
    let Ok(paths) = loaded.overrides(read) else {
        return loaded.pending.take();
    };
    // These pins were read under the selection lock. Another window may have saved them.
    let pinned = !paths.is_empty();
    let new_pins = loaded.pinned != pinned
        || (loaded.pinned
            && !paths
                .iter()
                .map(|p| p.as_os_str())
                .eq(loaded.stamp.iter().map(|input| input.path.as_os_str())));
    if !loaded.stamp.is_empty() && new_pins {
        let _ = loaded.load(paths);
        return loaded.pending.take();
    }
    look_then(loaded, paths, || {})
}

fn notification(
    loaded: &mut super::LoadedKubeconfig,
    paths: crate::error::Result<Vec<PathBuf>>,
) -> Option<AppEvent> {
    let Looked {
        changed,
        named,
        layout,
    } = poll(loaded, paths)?;
    if !changed.is_empty() {
        loaded.revision += 1;
    } else if !named && !layout {
        return None;
    }
    Some(AppEvent::KubeconfigChanged {
        changed,
        revision: loaded.revision,
    })
}

/// Looks every two seconds for as long as the app runs, and tells the
/// window which contexts' entries changed: a connected one is connected
/// again, through the same path a reconnect takes.
pub async fn run(manager: Arc<K8sClientManager>, events: broadcast::Sender<AppEvent>) {
    loop {
        tokio::time::sleep(LOOK_EVERY).await;
        let result = {
            let mut loaded = manager.selection().await;
            notification(
                &mut loaded,
                crate::commands::cluster::read_kubeconfig_overrides(),
            )
        };
        if let Some(event) = result {
            let _ = events.send(event);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn look(manager: &K8sClientManager, overrides: Vec<PathBuf>) -> Option<Looked> {
        look_then(&mut *manager.loaded.write().await, overrides, || {})
    }

    fn config(server: &str, token: &str) -> String {
        format!(
            "apiVersion: v1\nkind: Config\ncurrent-context: kind-x\n\
             clusters: [{{name: kind-x, cluster: {{server: '{server}'}}}}, {{name: other, cluster: {{server: 'https://10.0.0.1'}}}}]\n\
             users: [{{name: kind-x, user: {{auth-provider: {{name: oidc, config: {{client-id: app, id-token: '{token}'}}}}}}}}]\n\
             contexts: [{{name: kind-x, context: {{cluster: kind-x, user: kind-x}}}}, {{name: other, context: {{cluster: other, user: kind-x}}}}]\n"
        )
    }

    /// Writes `text` beside `path` and renames it over, as kind and kubectl do.
    fn replace(path: &std::path::Path, text: &str) {
        let beside = path.with_extension("tmp");
        std::fs::write(&beside, text).expect("write");
        std::fs::rename(&beside, path).expect("rename");
    }

    /// A lost event can leave work under a released name. A mere layout change cannot.
    #[tokio::test]
    async fn a_missed_entry_change_is_detectable_without_any_connection_held() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config");
        let state = crate::state::AppState::new().unwrap();
        let manager = &state.client_manager;
        std::fs::write(&path, config("https://a.invalid", "one")).unwrap();
        manager
            .load_kubeconfig_from_path(path.clone())
            .await
            .unwrap();
        let answer = async || {
            let reply = crate::commands::cluster::stale_sessions(&state, vec![])
                .await
                .unwrap();
            serde_json::to_value(reply).unwrap()
        };
        assert_eq!(
            answer().await,
            serde_json::json!({"revision":0, "stale":[]})
        );
        for (port, revision) in [(2, 1), (3, 2)] {
            replace(&path, &config(&format!("https://a.invalid:{port}"), "one"));
            let event =
                notification(&mut *manager.selection().await, Ok(vec![path.clone()])).unwrap();
            let payload = serde_json::to_value(event).unwrap();
            assert_eq!(payload["changed"], serde_json::json!(["kind-x"]));
            assert_eq!(payload["revision"], revision);
            assert_eq!(
                answer().await,
                serde_json::json!({"revision":revision, "stale":[]})
            );
        }
        let extra = dir.path().join("extra");
        std::fs::write(&extra, "contexts: []\n").unwrap();
        let event = notification(&mut *manager.selection().await, Ok(vec![path, extra])).unwrap();
        let payload = serde_json::to_value(event).unwrap();
        assert_eq!(payload["changed"], serde_json::json!([]));
        assert_eq!(payload["revision"], 2);
        assert_eq!(
            answer().await,
            serde_json::json!({"revision":2, "stale":[]})
        );
    }

    /// Missing settings do not revoke an endpoint change that was already observed.
    #[tokio::test]
    async fn an_unreadable_pin_list_does_not_hold_the_last_reconnect_hostage() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config");
        let manager = K8sClientManager::new();
        for port in [41001, 41002] {
            replace(&path, &plain(port));
            manager
                .load_kubeconfig_from_path(path.clone())
                .await
                .unwrap();
        }
        let mut loaded = manager.selection().await;
        let broken = || Err(crate::error::Error::Config("settings unreadable".into()));
        let seen = poll(&mut loaded, broken()).unwrap();
        assert_eq!(seen.changed, ["shop"]);
        assert!(loaded.checked().is_err());
        assert_eq!(poll(&mut loaded, broken()), None);
        let back = poll(&mut loaded, Ok(vec![path])).unwrap();
        assert!(back.layout && back.changed.is_empty());
        assert!(loaded.checked().is_ok());
    }

    /// A new settings read must not strand the change already observed in a successful reload.
    #[tokio::test]
    async fn a_changed_pin_cannot_swallow_a_different_endpoint_already_seen() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config");
        let manager = K8sClientManager::new();
        for port in [41001, 41002] {
            replace(&path, &plain(port));
            manager
                .load_kubeconfig_from_path(path.clone())
                .await
                .unwrap();
        }
        let other = dir.path().join("other");
        let notice = look(&manager, vec![other]).await;
        assert!(notice.is_some_and(|seen| seen.changed == ["shop"]));
        assert_eq!(
            manager.kubeconfig_path().await.unwrap(),
            path.canonicalize().unwrap()
        );
    }

    /// The client uses the first definition in a document, even if a later one repeats its name.
    #[tokio::test]
    async fn a_duplicate_name_cannot_hide_a_change_to_the_entry_that_won() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config");
        let manager = K8sClientManager::new();
        for port in [41001, 41002] {
            let text = plain(port).replace(
                "cluster: a}}]",
                "cluster: a}}, {name: shop, context: {cluster: ignored}}]",
            );
            replace(&path, &text);
            manager
                .load_kubeconfig_from_path(path.clone())
                .await
                .unwrap();
        }
        let active = manager.kubeconfig().await.unwrap();
        assert_eq!(active.contexts.len(), 2);
        let seen = look(&manager, vec![path]).await.unwrap();
        assert_eq!(seen.changed, ["shop"]);
    }

    /// A failed reread does not make the old cluster a safe source for a new search.
    #[tokio::test]
    async fn a_one_off_search_cannot_use_an_old_parse_after_a_failed_load() {
        crate::tls::provider();
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config");
        let manager = K8sClientManager::new();
        replace(&path, &plain(41001));
        manager
            .load_kubeconfig_from_path(path.clone())
            .await
            .unwrap();
        assert!(manager.temporary_client("shop").await.is_ok());
        replace(&path, "contexts: [");
        manager.load_kubeconfig_from_path(path).await.unwrap_err();
        let why = manager.kubeconfig_error().await.unwrap();
        assert!(
            matches!(manager.temporary_client("shop").await, Err(crate::error::Error::Config(e)) if e == why)
        );
        assert!(
            matches!(manager.kubeconfig_clone().await, Err(crate::error::Error::Config(e)) if e == why)
        );
    }

    /// A real read can observe a different server even when the file metadata was preserved.
    #[tokio::test]
    async fn an_explicit_read_with_the_same_stamp_still_reports_a_different_server() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config");
        std::fs::write(&path, config("https://127.0.0.1:41001", "test")).unwrap();
        let manager = K8sClientManager::new();
        manager
            .load_kubeconfig_from_path(path.clone())
            .await
            .unwrap();
        let original = manager.loaded().await.stamp;
        let modified = std::fs::metadata(&path).unwrap().modified().unwrap();
        std::fs::write(&path, config("https://127.0.0.1:41002", "test")).unwrap();
        std::fs::File::options()
            .write(true)
            .open(&path)
            .unwrap()
            .set_modified(modified)
            .unwrap();
        manager
            .load_kubeconfig_from_path(path.clone())
            .await
            .unwrap();
        assert_eq!(original, manager.loaded().await.stamp);
        assert_eq!(
            look(&manager, vec![path]).await.unwrap().changed,
            ["kind-x"]
        );
    }

    /// A rename back to the same inode should clear the old error without another write.
    #[tokio::test]
    async fn an_identical_file_restored_after_a_read_error_is_tried_again() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config");
        let backup = dir.path().join("backup");
        std::fs::write(&path, config("https://127.0.0.1:41001", "test")).unwrap();
        let manager = K8sClientManager::new();
        manager
            .load_kubeconfig_from_path(path.clone())
            .await
            .unwrap();
        std::fs::rename(&path, &backup).unwrap();
        look(&manager, vec![path.clone()]).await;
        assert!(manager.kubeconfig_error().await.is_some());
        std::fs::rename(backup, &path).unwrap();
        look(&manager, vec![path.clone()]).await;
        assert!(manager.kubeconfig_error().await.is_none());
        assert!(manager.cli_target("kind-x").await.is_ok());
        assert!(look(&manager, vec![path]).await.is_none());
    }

    /// A later parse failure cannot swallow the notice for the last successful reload.
    #[tokio::test]
    async fn a_failed_tick_delivers_an_earlier_change_once_and_withholds_the_unread_cli() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config");
        let manager = K8sClientManager::new();
        for port in [41001, 41002] {
            replace(&path, &config(&format!("https://127.0.0.1:{port}"), "test"));
            manager
                .load_kubeconfig_from_path(path.clone())
                .await
                .unwrap();
        }
        replace(&path, "clusters: [");
        assert_eq!(
            look(&manager, vec![path.clone()]).await.unwrap().changed,
            ["kind-x"]
        );
        assert!(manager.kubeconfig_error().await.is_some());
        assert!(manager.cli_target("kind-x").await.is_err());
        assert!(look(&manager, vec![path]).await.is_none());
    }

    fn plain(port: u16) -> String {
        format!("apiVersion: v1\nkind: Config\nclusters: [{{name: a, cluster: {{server: 'http://127.0.0.1:{port}'}}}}]\ncontexts: [{{name: shop, context: {{cluster: a}}}}]\n")
    }

    /// A different default namespace changes what a command without -n would operate on.
    #[tokio::test]
    async fn a_namespace_change_retires_the_previous_cli_target() {
        crate::tls::provider();
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config");
        let manager = K8sClientManager::new();
        replace(&path, &plain(41001));
        manager
            .load_kubeconfig_from_path(path.clone())
            .await
            .unwrap();
        manager.connect("shop").await.unwrap();
        replace(
            &path,
            &plain(41001).replace("cluster: a", "cluster: a, namespace: other"),
        );
        manager
            .load_kubeconfig_from_path(path.clone())
            .await
            .unwrap();
        assert!(manager.cli_target("shop").await.is_err());
        assert_eq!(look(&manager, vec![path]).await.unwrap().changed, ["shop"]);
    }

    /// Path equality strips a trailing separator that the filesystem refuses on a file.
    #[tokio::test]
    async fn a_retry_never_strips_a_separator_from_a_broken_pin() {
        crate::tls::provider();
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config");
        let manager = K8sClientManager::new();
        replace(&path, &plain(41001));
        manager
            .load_kubeconfig_from_path(path.clone())
            .await
            .unwrap();
        manager.connect("shop").await.unwrap();
        manager
            .load_kubeconfig_from_path(path.join(""))
            .await
            .unwrap_err();
        assert!(manager.connected_cli_target("shop").await.is_err());
    }

    /// Selecting the same file by another route still changes the controls in Settings.
    #[tokio::test]
    async fn pinning_the_current_environment_file_refreshes_settings_without_reconnecting() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config");
        replace(&path, &plain(41001));
        let _env = crate::client::tests::KubeconfigEnv::set(&path).await;
        let manager = K8sClientManager::new();
        manager.load_kubeconfig().await.unwrap();
        let mut loaded = manager.selection().await;
        let alternate = dir.path().join(".").join("config");
        for pins in [vec![path.clone()], vec![alternate], vec![path], Vec::new()] {
            let seen = poll(&mut loaded, Ok(pins.clone())).expect("new file selection");
            assert!(seen.layout && seen.changed.is_empty());
            assert!(poll(&mut loaded, Ok(pins)).is_none());
        }
    }

    /// The original config may recover after Settings has already selected another file.
    #[tokio::test]
    async fn a_retry_cannot_reopen_a_pin_superseded_during_a_failed_read() {
        crate::tls::provider();
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config");
        let manager = K8sClientManager::new();
        replace(&path, &plain(41001));
        manager
            .load_kubeconfig_from_path(path.clone())
            .await
            .unwrap();
        manager.connect("shop").await.unwrap();
        replace(&path, "clusters: [");
        assert!(manager.connected_cli_target("shop").await.is_err());
        let next = dir.path().join("second");
        replace(&next, &plain(41002));
        let event = poll(&mut *manager.selection().await, Ok(vec![next.clone()])).unwrap();
        assert_eq!(event.changed, ["shop"]);
        assert_eq!(
            manager.kubeconfig_path().await.unwrap(),
            next.canonicalize().unwrap()
        );
        replace(&path, &plain(41001));
        assert!(manager.connected_cli_target("shop").await.is_err());
    }

    /// Ask again must see the repaired file without waiting for a background tick.
    #[tokio::test]
    async fn a_user_retry_reads_the_repaired_file_but_not_a_superseded_selection() {
        crate::tls::provider();
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config");
        let manager = K8sClientManager::new();
        replace(&path, &plain(41001));
        manager
            .load_kubeconfig_from_path(path.clone())
            .await
            .unwrap();
        manager.connect("shop").await.unwrap();
        replace(&path, "clusters: [");
        assert!(manager.connected_cli_target("shop").await.is_err());
        replace(&path, &plain(41001));
        let target = manager.connected_cli_target("shop").await.unwrap();
        assert_eq!(target.kubeconfig, path.canonicalize().unwrap().as_os_str());
        manager
            .load_kubeconfig_from_path(dir.path().join("missing"))
            .await
            .unwrap_err();
        assert!(manager.connected_cli_target("shop").await.is_err());
        manager.load_kubeconfig_from_path(path).await.unwrap();
        let error = crate::error::Error::Config("settings unreadable".into());
        poll(&mut *manager.selection().await, Err(error));
        assert!(manager.connected_cli_target("shop").await.is_err());
    }

    /// A terminal opens the file again, even if the watcher's next tick is two seconds away.
    #[tokio::test]
    async fn a_cluster_command_checks_the_file_contents_before_the_next_tick() {
        crate::tls::provider();
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config");
        let manager = K8sClientManager::new();
        replace(&path, &plain(41001));
        manager
            .load_kubeconfig_from_path(path.clone())
            .await
            .unwrap();
        manager.connect("shop").await.unwrap();
        assert!(manager.connected_cli_target("shop").await.is_ok());
        let modified = std::fs::metadata(&path).unwrap().modified().unwrap();
        std::fs::write(&path, plain(41002)).unwrap();
        std::fs::File::options()
            .write(true)
            .open(&path)
            .unwrap()
            .set_modified(modified)
            .unwrap();
        assert!(
            matches!(manager.connected_cli_target("shop").await, Err(crate::error::Error::NotConnected(name)) if name == "shop")
        );
        assert_eq!(look(&manager, vec![path]).await.unwrap().changed, ["shop"]);
    }

    /// A copied command is actionable immediately, even before the window receives the notice.
    #[tokio::test]
    async fn no_deadline_is_needed_to_keep_cli_commands_on_the_connected_cluster() {
        crate::tls::provider();
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config");
        replace(&path, &plain(41001));
        let manager = K8sClientManager::new();
        manager
            .load_kubeconfig_from_path(path.clone())
            .await
            .unwrap();
        let held = manager.connect("shop").await.unwrap();
        assert!(manager.cli_target("shop").await.is_ok());
        replace(&path, &plain(41002));
        manager
            .load_kubeconfig_from_path(path.clone())
            .await
            .unwrap();
        assert!(manager.cli_target("shop").await.is_err());
        assert!(manager.still_holds("shop", &held));
        assert_eq!(look(&manager, vec![path]).await.unwrap().changed, ["shop"]);
    }

    /// An accumulated name must not force a second reconnect after the new session already landed.
    #[tokio::test]
    async fn a_fresh_session_is_left_alone_after_a_round_trip_between_ticks() {
        crate::tls::provider();
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config");
        let manager = K8sClientManager::new();
        for port in [41001, 41002, 41001] {
            replace(&path, &plain(port));
            manager
                .load_kubeconfig_from_path(path.clone())
                .await
                .unwrap();
        }
        manager.connect("shop").await.unwrap();
        let next = look(&manager, vec![path]).await.unwrap();
        assert_eq!(
            next.changed,
            ["shop"],
            "clear state saved under the old name"
        );
        assert!(!manager.needs_reconnect(&manager.loaded().await, "shop", |_| true));
        assert!(manager.cli_target("shop").await.is_ok());
    }

    /// A lookup that finds only the second file must not swallow a reconnection when Add is a no-op.
    #[tokio::test]
    async fn a_lookup_that_loses_the_winning_file_still_notifies_the_open_session() {
        let dir = tempfile::tempdir().unwrap();
        let first = dir.path().join("first");
        let second = dir.path().join("second");
        std::fs::write(&first, config("https://127.0.0.1:41001", "test")).unwrap();
        std::fs::write(&second, config("https://127.0.0.1:41002", "test")).unwrap();
        let listed = std::env::join_paths([&first, &second]).unwrap();
        let _env = crate::client::tests::KubeconfigEnv::set(listed).await;
        let manager = K8sClientManager::new();
        manager.load_kubeconfig().await.unwrap();
        assert_eq!(
            manager.cli_target("kind-x").await.unwrap().kubeconfig,
            first.canonicalize().unwrap()
        );
        std::fs::remove_file(first).unwrap();
        manager.load_kubeconfig_resolved(vec![]).await.unwrap();
        let looked = look(&manager, vec![])
            .await
            .expect("the first file disappeared");
        assert_eq!(looked.changed, ["kind-x"]);
        assert!(looked.layout);
        assert_eq!(
            manager.cli_target("kind-x").await.unwrap().kubeconfig,
            second.canonicalize().unwrap()
        );
        assert!(look(&manager, vec![]).await.is_none());
    }

    /// A kubeconfig replaced by rename with another server for a context is
    /// seen, and names that context alone. Fails if a replaced file goes
    /// unseen, which left the app dialling a deleted cluster until restart.
    #[tokio::test]
    async fn a_file_replaced_by_rename_names_the_context_whose_entry_moved() {
        let dir = tempfile::tempdir().expect("dir");
        let path = dir.path().join("config");
        let token = || format!("t{}", "1".repeat(12));
        std::fs::write(&path, config("https://127.0.0.1:41001", &token())).expect("write");
        let manager = K8sClientManager::new();
        manager
            .load_kubeconfig_from_path(path.clone())
            .await
            .expect("load");
        let pinned = vec![path.clone()];
        assert_eq!(look(&manager, pinned.clone()).await, None);

        replace(&path, &config("https://127.0.0.1:41002", &token()));
        assert_eq!(
            look(&manager, pinned.clone()).await,
            Some(Looked {
                changed: vec!["kind-x".to_string()],
                named: false,
                layout: false
            })
        );
        assert_eq!(look(&manager, pinned).await, None);
    }

    /// A context added to the file is said, so the window's list shows it,
    /// with no entry changed. Fails if a CLI's new context waits for a
    /// restart to appear.
    #[tokio::test]
    async fn a_context_added_to_the_file_is_said() {
        let dir = tempfile::tempdir().expect("dir");
        let path = dir.path().join("config");
        let token = format!("t{}", "1".repeat(12));
        std::fs::write(&path, config("https://127.0.0.1:41001", &token)).expect("write");
        let manager = K8sClientManager::new();
        manager
            .load_kubeconfig_from_path(path.clone())
            .await
            .expect("load");
        let added = config("https://127.0.0.1:41001", &token).replace(
            "contexts: [",
            "contexts: [{name: dev, context: {cluster: other, user: kind-x}}, ",
        );
        replace(&path, &added);
        assert_eq!(
            look(&manager, vec![path]).await,
            Some(Looked {
                changed: Vec::new(),
                named: true,
                layout: false
            })
        );
    }

    /// A file written again while the last version was being read is looked
    /// at again. Fails if the stamp kept is the newer file's beside the older
    /// file's entries, which left the client on the old entry for good.
    #[tokio::test]
    async fn a_file_written_again_during_a_read_is_read_again() {
        let dir = tempfile::tempdir().expect("dir");
        let path = dir.path().join("config");
        let token = format!("t{}", "1".repeat(12));
        std::fs::write(&path, config("https://127.0.0.1:41001", &token)).expect("write");
        let manager = K8sClientManager::new();
        manager
            .load_kubeconfig_from_path(path.clone())
            .await
            .expect("load");
        replace(&path, &config("https://127.0.0.1:41002", &token));
        let again = config("https://127.0.0.1:41003", &token);
        let looked = look_then(
            &mut *manager.loaded.write().await,
            vec![path.clone()],
            || {
                replace(&path, &again);
            },
        );
        assert!(looked.is_some_and(|looked| looked.changed == vec!["kind-x".to_string()]));
        assert_eq!(
            look(&manager, vec![path]).await,
            Some(Looked {
                changed: vec!["kind-x".to_string()],
                named: false,
                layout: false
            })
        );
    }

    /// A tick that began before a repin must never bring back the previous files.
    #[tokio::test]
    async fn a_late_look_at_the_old_pin_does_not_replace_the_new_pin() {
        let dir = tempfile::tempdir().unwrap();
        let first = dir.path().join("first");
        let second = dir.path().join("second");
        std::fs::write(&first, config("https://127.0.0.1:41001", "test")).unwrap();
        std::fs::write(&second, config("https://127.0.0.1:41002", "test")).unwrap();
        let manager = K8sClientManager::new();
        manager
            .load_kubeconfig_from_path(first.clone())
            .await
            .unwrap();
        manager
            .save_selection(vec![second.clone()], async { Ok(()) })
            .await
            .unwrap();
        replace(&first, &config("https://127.0.0.1:41003", "test"));
        let looked = look(&manager, vec![first]).await;
        assert_eq!(
            manager.cli_target("kind-x").await.unwrap().kubeconfig,
            second.canonicalize().unwrap()
        );
        assert_eq!(looked, None);
        assert!(look(&manager, vec![second]).await.is_none());
    }

    /// A kubeconfig created after an empty startup should not require restarting the app.
    #[tokio::test]
    async fn a_first_file_created_after_a_failed_load_is_seen() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config");
        let _env = crate::client::tests::KubeconfigEnv::set(&path).await;
        let manager = K8sClientManager::new();
        assert!(manager.load_kubeconfig().await.is_err());
        std::fs::write(&path, config("https://127.0.0.1:41001", "test")).unwrap();
        let looked = look(&manager, vec![]).await.unwrap();
        assert!(looked.named);
        assert!(manager.kubeconfig_error().await.is_none());
        assert_eq!(
            manager.cli_target("kind-x").await.unwrap().kubeconfig,
            path.canonicalize().unwrap()
        );
        assert!(look(&manager, vec![]).await.is_none());
    }

    /// The watcher may start before the first list of contexts populates the manager.
    #[tokio::test]
    async fn a_move_between_first_load_and_first_tick_does_not_cost_an_extra_tick() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config");
        let manager = K8sClientManager::new();
        std::fs::write(&path, config("https://127.0.0.1:41001", "test")).unwrap();
        manager
            .load_kubeconfig_from_path(path.clone())
            .await
            .unwrap();
        replace(&path, &config("https://127.0.0.1:41002", "test"));
        let looked = look(&manager, vec![path]).await.unwrap();
        assert_eq!(looked.changed, ["kind-x"]);
    }

    /// The previous target can be unchanged while a file name now points elsewhere.
    #[cfg(unix)]
    #[tokio::test]
    async fn switching_a_pinned_symlink_redirects_the_cli_even_with_identical_entries() {
        let dir = tempfile::tempdir().unwrap();
        let a = dir.path().join("a");
        let b = dir.path().join("b");
        let link = dir.path().join("pinned");
        let next = dir.path().join("next");
        for file in [&a, &b] {
            std::fs::write(file, config("https://127.0.0.1:41001", "test")).unwrap();
        }
        std::os::unix::fs::symlink(&a, &link).unwrap();
        let manager = K8sClientManager::new();
        manager
            .load_kubeconfig_from_path(link.clone())
            .await
            .unwrap();
        assert_eq!(
            manager.cli_target("kind-x").await.unwrap().kubeconfig,
            a.canonicalize().unwrap()
        );
        std::os::unix::fs::symlink(&b, &next).unwrap();
        std::fs::rename(next, &link).unwrap();
        let looked = look(&manager, vec![link.clone()]).await.unwrap();
        assert!(looked.layout);
        assert!(looked.changed.is_empty());
        assert_eq!(
            manager.cli_target("kind-x").await.unwrap().kubeconfig,
            b.canonicalize().unwrap()
        );
        assert!(look(&manager, vec![link]).await.is_none());
    }

    /// The disk can return to A between ticks even though Settings read B and handed its path to the window.
    #[cfg(unix)]
    #[tokio::test]
    async fn a_symlink_that_came_back_after_an_intervening_load_restores_the_original_cli_target() {
        let dir = tempfile::tempdir().unwrap();
        let link = dir.path().join("active");
        let a = dir.path().join("first");
        let b = dir.path().join("second");
        for (path, server) in [
            (&a, "https://127.0.0.1:41001"),
            (&b, "https://127.0.0.1:41002"),
        ] {
            std::fs::write(path, config(server, "test")).unwrap();
        }
        let point = |path: &std::path::Path| {
            let swap = dir.path().join("swap");
            std::os::unix::fs::symlink(path, &swap).unwrap();
            std::fs::rename(swap, &link).unwrap();
        };
        let manager = K8sClientManager::new();
        point(&a);
        manager
            .load_kubeconfig_from_path(link.clone())
            .await
            .unwrap();
        for reload in [false, true] {
            point(&b);
            manager
                .load_kubeconfig_from_path(link.clone())
                .await
                .unwrap();
            assert_eq!(
                manager.cli_target("kind-x").await.unwrap().kubeconfig,
                b.canonicalize().unwrap()
            );
            point(&a);
            if reload {
                manager
                    .load_kubeconfig_from_path(link.clone())
                    .await
                    .unwrap();
            }
            let looked = look(&manager, vec![link.clone()]).await;
            assert_eq!(
                manager.cli_target("kind-x").await.unwrap().kubeconfig,
                a.canonicalize().unwrap()
            );
            let looked = looked.expect("cached CLI paths need to be read again");
            assert!(looked.layout);
            assert_eq!(looked.changed, ["kind-x"]);
            assert!(look(&manager, vec![link.clone()]).await.is_none());
        }
    }

    /// A missing first entry can later supply a different cluster under an existing name.
    #[tokio::test]
    async fn an_env_file_that_appears_takes_its_place_in_the_merge() {
        let dir = tempfile::tempdir().unwrap();
        let high = dir.path().join("priority");
        let low = dir.path().join("fallback");
        let _env =
            crate::client::tests::KubeconfigEnv::set(std::env::join_paths([&high, &low]).unwrap())
                .await;
        std::fs::write(&low, config("https://127.0.0.1:41001", "test")).unwrap();
        let manager = K8sClientManager::new();
        manager.load_kubeconfig().await.unwrap();
        assert_eq!(
            manager.cli_target("kind-x").await.unwrap().kubeconfig,
            low.canonicalize().unwrap()
        );
        std::fs::write(&high, config("https://127.0.0.1:41002", "test")).unwrap();
        let looked = look(&manager, vec![]).await.unwrap();
        assert_eq!(looked.changed, ["kind-x"]);
        assert!(looked.layout);
        assert_eq!(
            manager.cli_target("kind-x").await.unwrap().kubeconfig,
            high.canonicalize().unwrap()
        );
        assert!(look(&manager, vec![]).await.is_none());
        std::fs::remove_file(&high).unwrap();
        let looked = look(&manager, vec![]).await.unwrap();
        assert_eq!(looked.changed, ["kind-x"]);
        assert_eq!(
            manager.cli_target("kind-x").await.unwrap().kubeconfig,
            low.canonicalize().unwrap()
        );
    }

    /// Replacing the first file before the watcher starts used to lose the change.
    #[tokio::test]
    async fn a_move_before_the_watcher_starts_is_seen_on_its_first_look() {
        move_entry(true).await;
    }

    /// The merged entry stays the same, but the copied command must move.
    #[tokio::test]
    async fn an_entry_moved_to_another_file_is_said_though_nothing_changed() {
        move_entry(false).await;
    }

    async fn move_entry(before_start: bool) {
        let dir = tempfile::tempdir().expect("dir");
        let first = dir.path().join("first.yaml");
        let second = dir.path().join("second.yaml");
        let both = config("https://127.0.0.1:41001", "test");
        std::fs::write(&first, &both).expect("write");
        std::fs::write(&second, &both).expect("write");
        let manager = K8sClientManager::new();
        let pinned = vec![first.clone(), second.clone()];
        manager
            .load_kubeconfig_resolved(pinned.clone())
            .await
            .expect("load");
        let target = || manager.cli_target("kind-x");
        assert_eq!(
            target().await.unwrap().kubeconfig,
            first.canonicalize().unwrap()
        );
        if !before_start {
            assert!(look(&manager, pinned.clone()).await.is_none());
        }
        replace(
            &first,
            "apiVersion: v1\nkind: Config\ncontexts: []\nclusters: []\nusers: []\n",
        );
        assert_eq!(
            look(&manager, pinned.clone()).await,
            Some(Looked {
                changed: Vec::new(),
                named: false,
                layout: true
            })
        );
        assert_eq!(
            target().await.unwrap().kubeconfig,
            second.canonicalize().unwrap()
        );
        assert_eq!(look(&manager, pinned).await, None);
    }

    /// A token an auth provider refreshed in place changes the file and no
    /// entry. Fails if every refresh reconnected the window.
    #[tokio::test]
    async fn a_token_refreshed_in_place_is_no_entry_changed() {
        let dir = tempfile::tempdir().expect("dir");
        let path = dir.path().join("config");
        std::fs::write(
            &path,
            config("https://127.0.0.1:41001", &format!("t{}", "1".repeat(12))),
        )
        .expect("write");
        let manager = K8sClientManager::new();
        manager
            .load_kubeconfig_from_path(path.clone())
            .await
            .expect("load");

        replace(
            &path,
            &config("https://127.0.0.1:41001", &format!("t{}", "2".repeat(12))),
        );
        assert_eq!(
            look(&manager, vec![path]).await,
            Some(Looked {
                changed: Vec::new(),
                named: false,
                layout: false
            })
        );
    }
}
