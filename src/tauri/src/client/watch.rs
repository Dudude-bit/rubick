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
        self.file
            .as_ref()
            .map(|file| file.as_ref().map(|f| &f.target))
            .map_err(String::as_str)
    }
}

pub(super) type Stamp = Vec<Input>;

#[derive(Debug, Clone, PartialEq, Eq)]
struct FileState {
    target: PathBuf,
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

pub(super) fn stamp(paths: Vec<PathBuf>) -> Stamp {
    paths
        .into_iter()
        .map(|path| {
            let read = super::expanded_path(&path)
                .canonicalize()
                .and_then(|target| {
                    let meta = std::fs::metadata(&target)?;
                    Ok(FileState {
                        target,
                        inode: inode(&meta),
                        size: meta.len(),
                        modified: meta.modified().unwrap_or(SystemTime::UNIX_EPOCH),
                    })
                });
            let file = match read {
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
    format!("{}\n{user}", value(cluster)).hash(&mut hasher);
    hasher.finish()
}

pub(crate) fn entry(kubeconfig: &Kubeconfig, context: &str) -> crate::error::Result<u64> {
    kubeconfig
        .contexts
        .iter()
        .find(|named| named.name == context)
        .map(|named| print(kubeconfig, named))
        .ok_or_else(|| crate::error::Error::NotConnected(context.to_string()))
}

fn prints(kubeconfig: &Kubeconfig) -> HashMap<String, u64> {
    kubeconfig
        .contexts
        .iter()
        .map(|named| (named.name.clone(), print(kubeconfig, named)))
        .collect()
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(super) struct Looked {
    changed: Vec<String>,
    named: bool,
    layout: bool,
}

fn same_inputs(left: &Stamp, right: &Stamp) -> bool {
    left.iter()
        .map(|input| &input.path)
        .eq(right.iter().map(|input| &input.path))
}

impl super::LoadedKubeconfig {
    /// Any read can move the CLI target between ticks, even A → B → A.
    /// Accumulate the affected names until the watcher hands them to the window.
    pub(super) fn note_changes(&mut self, previous: &mut Self) {
        if previous.stamp.is_empty() && previous.error.is_none() {
            return;
        }
        self.pending = previous.pending.take();
        if self.stamp == previous.stamp
            && self.files == previous.files
            && self.named == previous.named
        {
            return;
        }
        let old = previous.kubeconfig.as_ref().map(prints).unwrap_or_default();
        let new = self.kubeconfig.as_ref().map(prints).unwrap_or_default();
        let pending = self.pending.get_or_insert_default();
        pending.named |= old.len() != new.len() || new.keys().any(|name| !old.contains_key(name));
        pending.layout |= self.files != previous.files || self.named != previous.named;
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
    if lookup.files != loaded.stamp {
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
            return None;
        }
        // A file caught half written is retried on the next tick.
        loaded.load_selected(&lookup).ok()?;
        read();
    }
    loaded.pending.take()
}

/// Looks every two seconds for as long as the app runs, and tells the
/// window which contexts' entries changed: a connected one is connected
/// again, through the same path a reconnect takes.
pub async fn run(manager: Arc<K8sClientManager>, events: broadcast::Sender<AppEvent>) {
    loop {
        tokio::time::sleep(LOOK_EVERY).await;
        let result = manager
            .with_current_files(|loaded, overrides| Ok(look_then(loaded, overrides, || {})))
            .await;
        if let Ok(Some(Looked {
            changed,
            named,
            layout,
        })) = result
        {
            if !changed.is_empty() || named || layout {
                let _ = events.send(AppEvent::KubeconfigChanged { changed });
            }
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
