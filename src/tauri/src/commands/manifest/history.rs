//! An editor never supplies a storage key. The active client identifies the
//! reader, and the documents the API accepted identify what was changed.

use std::sync::Arc;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::State;

use crate::client::edits::{EditRequests, Editing, Reading, Revisions};
use crate::commands::helpers::shown_manifest;
use crate::commands::settings::{off_main, read_config, with_config};
use crate::config::YamlHistoryEntry;
use crate::error::{Error, Result};
use crate::resources::{manifest_documents, shown_text, Judged};
use crate::state::{AppState, Here};

use super::parse::{is_cluster_scoped, ParsedManifest};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct YamlSubject {
    pub group: String,
    pub kind: String,
    pub namespace: Option<String>,
    pub name: String,
}

impl YamlSubject {
    fn key(&self, owner: Option<&str>) -> Result<String> {
        let parts =
            serde_json::to_vec(&(owner, self)).map_err(|e| Error::Serialization(e.to_string()))?;
        Ok(format!("yaml-v2-{:x}", Sha256::digest(parts)))
    }

    pub(super) fn applied(document: &ParsedManifest, namespace: String) -> Self {
        let kind = document.api_resource.kind.clone();
        Self {
            group: document.api_resource.group.clone(),
            namespace: (!is_cluster_scoped(&kind)).then_some(namespace),
            kind,
            name: document.name(),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct YamlRevision {
    pub timestamp: i64,
    pub temporary: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct YamlHistory {
    pub entries: Vec<YamlRevision>,
    pub temporary: bool,
}

impl YamlHistory {
    fn with_local(mut self, local: Self) -> Self {
        self.entries.extend(local.entries);
        self.entries
            .sort_by_key(|row| std::cmp::Reverse(row.timestamp));
        self
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct YamlRevisionPage {
    pub content: String,
    pub next: Option<usize>,
}

fn history_content(content: &str) -> String {
    shown_text(&shown_manifest(content).0)
}

struct Author {
    key: String,
    account: String,
    temporary: bool,
}

impl Author {
    fn identity(&self, temporary: bool) -> Result<&str> {
        if temporary {
            Ok(&self.account)
        } else if self.temporary {
            Err(missing())
        } else {
            Ok(&self.key)
        }
    }
}

async fn verified_user(here: &Here<'_>, requests: &EditRequests) -> Result<Option<Author>> {
    use k8s_openapi::api::{authentication::v1::SelfSubjectReview, core::v1::Namespace};
    use kube::{api::PostParams, Api};

    let namespaces = Api::<Namespace>::all(requests.client.clone());
    let reviews = Api::<SelfSubjectReview>::all(requests.client.clone());
    let limit = std::time::Duration::from_secs(3);
    let params = PostParams::default();
    let request = SelfSubjectReview::default();
    // Commit a new UID as soon as it arrives, even if a concurrent edit cannot read it.
    let observe = async {
        let namespace = tokio::time::timeout(limit, namespaces.get_metadata("kube-system")).await;
        let cluster = match namespace {
            Ok(Ok(ns)) => ns.metadata.uid.filter(|s| !s.trim().is_empty()),
            Ok(Err(error)) => {
                let error = Error::from(error);
                if matches!(error, Error::CredentialsExpired(_)) {
                    return Err(error);
                }
                None
            }
            Err(_) => None,
        };
        if let Some(uid) = &cluster {
            here.observe_cluster(uid)?;
        }
        Ok(cluster)
    };
    let (cluster, review) = tokio::join!(
        observe,
        tokio::time::timeout(limit, reviews.create(&params, &request))
    );
    here.check_client()?;
    requests.check(&here.context)?;
    let cluster = cluster?;
    let review = review.map_err(|_| Error::ReadDeadline { after_secs: 3 })??;
    let Some(user) = review.status.and_then(|status| status.user_info) else {
        return Ok(None);
    };
    let Some(name) = user
        .username
        .filter(|s| !s.trim().is_empty() && s != "system:anonymous")
    else {
        return Ok(None);
    };
    let subject =
        serde_json::to_vec(&(&name, &user.uid)).map_err(|e| Error::Serialization(e.to_string()))?;
    let parts = serde_json::to_vec(&(&here.context, &cluster, name, user.uid))
        .map_err(|e| Error::Serialization(e.to_string()))?;
    Ok(Some(Author {
        key: format!("{:x}", Sha256::digest(parts)),
        account: format!("{:x}", Sha256::digest(subject)),
        temporary: cluster.is_none(),
    }))
}

pub(super) struct Editor {
    pub requests: EditRequests,
    edits: Arc<Editing>,
    author: Result<Author>,
    pub id: String,
}

impl Editor {
    // Archive a stream on disk only if every accepted document had the same verified owner.
    pub(super) fn with_prefix(mut self, earlier: Option<Self>) -> Self {
        if let Some(previous) = earlier {
            self.author = match (previous.author, self.author) {
                (Ok(old), Ok(new)) if old.account != new.account => Err(missing()),
                (Ok(old), Ok(new)) => Ok(if old.temporary { old } else { new }),
                (Err(error), _) | (_, Err(error)) => Err(error),
            };
        }
        self
    }
}

fn check_binding(state: &AppState, here: &Here<'_>, edits: &Arc<Editing>) -> Result<()> {
    let current = state.client_manager.editing(&here.context, &here.client)?;
    if Arc::ptr_eq(&current, edits) {
        Ok(())
    } else {
        Err(Error::NotConnected(here.context.clone()))
    }
}

// kube-client can reread a token file without replacing the client.
pub(super) async fn current_editor(state: &AppState, here: &Here<'_>) -> Result<Editor> {
    let edits = state.client_manager.editing(&here.context, &here.client)?;
    let requests = EditRequests::new(&here.client);
    let author = match verified_user(here, &requests).await {
        Err(error @ (Error::CredentialsExpired(_) | Error::NotConnected(_))) => return Err(error),
        Err(error) => Err(error),
        Ok(author) => author.ok_or(Error::Auth(crate::error::AuthError::UnverifiedAccount)),
    };
    let mut digest = Sha256::new();
    digest.update(&edits.id);
    let author = if state
        .client_manager
        .fixed_editor_account(&here.context, &here.client)
        .await
    {
        author
    } else {
        let reader = author?;
        digest.update(&reader.account);
        Ok(reader)
    };
    check_binding(state, here, &edits)?;
    let id = format!("{:x}", digest.finalize());
    Ok(Editor {
        requests,
        edits,
        author,
        id,
    })
}

pub(super) async fn editor(state: &AppState, here: &Here<'_>, id: &str) -> Result<Editor> {
    let editor = current_editor(state, here).await?;
    if editor.id != id {
        return Err(Error::NotConnected(here.context.clone()));
    }
    Ok(editor)
}

#[tauri::command]
pub async fn begin_yaml_edit(context: String, state: State<'_, AppState>) -> Result<String> {
    let here = state.here()?;
    if here.context != context {
        return Err(Error::NotConnected(context));
    }
    Ok(current_editor(&state, &here).await?.id)
}

#[tauri::command]
pub async fn verify_yaml_edit(
    editor_id: String,
    context: Option<String>,
    state: State<'_, AppState>,
) -> Result<()> {
    let here = match context {
        Some(name) => state.here_for(name)?,
        None => state.here()?,
    };
    editor(&state, &here, &editor_id).await?;
    Ok(())
}

fn listing(map: &Revisions, key: &str, temporary: bool) -> YamlHistory {
    let entries = map
        .get(key)
        .into_iter()
        .flatten()
        .map(|entry| YamlRevision {
            timestamp: entry.timestamp,
            temporary,
            label: entry.label.as_deref().map(shown_text),
        })
        .collect();
    YamlHistory { entries, temporary }
}

#[tauri::command]
pub async fn get_yaml_history(
    editor_id: String,
    resource: YamlSubject,
    state: State<'_, AppState>,
) -> Result<YamlHistory> {
    crate::client::clock::timed(&state.perf, "getYamlHistory", async {
        let here = state.here()?;
        let editor = editor(&state, &here, &editor_id).await?;
        let owner = editor.author?;
        let local = listing(
            &*editor.edits.temporary.lock().await,
            &resource.key(Some(owner.identity(true)?))?,
            true,
        );
        let history = if owner.temporary {
            local
        } else {
            let key = resource.key(Some(owner.identity(false)?))?;
            read_config(move |config| listing(&config.yaml_editor.history, &key, false))
                .await?
                .with_local(local)
        };
        check_binding(&state, &here, &editor.edits)?;
        Ok(history)
    })
    .await
}

fn missing() -> Error {
    Error::not_found("Revision", "YAML", "")
}

fn revision(map: &Revisions, key: &str, at: i64) -> Result<String> {
    let entry = map
        .get(key)
        .and_then(|list| list.iter().find(|row| row.timestamp == at))
        .ok_or_else(missing)?;
    Ok(history_content(&entry.content))
}

fn page(text: &str, offset: usize) -> Result<YamlRevisionPage> {
    // Even six-byte JSON escapes fit below the IPC target.
    let rest = text.get(offset..).ok_or_else(missing)?;
    let len = rest.floor_char_boundary(32 * 1024);
    Ok(YamlRevisionPage {
        content: rest[..len].to_string(),
        next: (len < rest.len()).then_some(offset + len),
    })
}

#[tauri::command]
pub async fn read_yaml_revision(
    editor_id: String,
    resource: YamlSubject,
    timestamp: i64,
    temporary: bool,
    offset: usize,
    state: State<'_, AppState>,
) -> Result<YamlRevisionPage> {
    let here = state.here()?;
    let editor = editor(&state, &here, &editor_id).await?;
    let owner = editor.author?;
    let key = resource.key(Some(owner.identity(temporary)?))?;
    let mut reading = editor.edits.reading.lock().await;
    if !reading
        .as_ref()
        .is_some_and(|r| r.key == key && r.timestamp == timestamp)
    {
        let text = if temporary {
            let entries = editor.edits.temporary.lock().await;
            entries
                .get(&key)
                .and_then(|list| list.iter().find(|row| row.timestamp == timestamp))
                .map(|row| row.content.clone())
                .ok_or_else(missing)?
        } else {
            let from = key.clone();
            read_config(move |config| revision(&config.yaml_editor.history, &from, timestamp))
                .await??
        };
        *reading = Some(Reading {
            key,
            timestamp,
            text,
        });
    }
    check_binding(&state, &here, &editor.edits)?;
    let answer = page(&reading.as_ref().ok_or_else(missing)?.text, offset)?;
    if answer.next.is_none() {
        *reading = None;
    }
    Ok(answer)
}

pub(super) fn accepted_at() -> i64 {
    static LAST: parking_lot::Mutex<i64> = parking_lot::Mutex::new(0);
    let mut last = LAST.lock();
    *last = chrono::Utc::now()
        .timestamp_millis()
        .max(last.saturating_add(1));
    *last
}

fn remember(map: &mut Revisions, saved: Vec<(String, String)>, times: Vec<i64>) {
    for ((key, content), mut timestamp) in saved.into_iter().zip(times) {
        let entries = map.entry(key).or_default();
        while entries.iter().any(|entry| entry.timestamp == timestamp) {
            timestamp = timestamp.wrapping_add(1);
        }
        entries.insert(
            entries.partition_point(|entry| entry.timestamp > timestamp),
            YamlHistoryEntry {
                timestamp,
                content,
                label: Some("Applied".into()),
            },
        );
        entries.truncate(20);
    }
}

fn documents(
    text: &str,
    total: usize,
    applied: &[YamlSubject],
    identity: Option<&str>,
) -> Result<Vec<(String, String)>> {
    let mut parts = Vec::new();
    for part in manifest_documents(text) {
        if matches!(part.judged, Judged::Empty) {
            continue;
        }
        let source = [part.head, part.body].concat();
        match super::parse::yaml_documents(&source)?.len() {
            0 => (),
            1 => parts.push(source),
            _ => return Err(missing()),
        }
    }
    if parts.len() != total {
        return Err(missing());
    }
    let inputs = crate::resources::KedaInputs::from_manifest(text);
    let mut saved = Vec::new();
    for (subject, part) in applied.iter().zip(parts) {
        let content = shown_text(&inputs.shown_manifest(&part).0);
        saved.push((subject.key(identity)?, content));
    }
    Ok(saved)
}

pub(super) async fn record(
    state: &AppState,
    here: &Here<'_>,
    editor: Editor,
    manifest: String,
    total: usize,
    applied: Vec<(YamlSubject, i64)>,
) -> Result<super::HistoryWrite> {
    let owner = editor.author?;
    let persistent = !owner.temporary;
    let identity = owner.identity(owner.temporary)?.to_owned();
    let (applied, times): (Vec<_>, Vec<_>) = applied.into_iter().unzip();
    let saved = off_main(move || documents(&manifest, total, &applied, Some(&identity))).await?;
    if persistent {
        with_config(move |config| remember(&mut config.yaml_editor.history, saved, times)).await?;
        Ok(super::HistoryWrite::Saved)
    } else {
        let mut local = editor.edits.temporary.lock().await;
        check_binding(state, here, &editor.edits)?;
        remember(&mut local, saved, times);
        Ok(super::HistoryWrite::Temporary)
    }
}
#[cfg(test)]
mod tests {
    use super::*;

    /// Restore must withhold the same fields as the original manifest editor.
    #[test]
    fn stored_yaml_never_brings_a_private_field_back_to_the_screen() {
        let saved = YamlHistoryEntry {
            timestamp: 41,
            content: "apiVersion: v1\nkind: Secret\nmetadata: {name: demo}\ntype: kubernetes.io/tls\ndata:\n  tls.key: c2FtcGxl\n  note: dmFsdWU=\n".into(),
            label: None,
        };
        let map = Revisions::from([("original".into(), vec![saved])]);
        let shown = revision(&map, "original", 41).unwrap();
        assert!(shown.contains(crate::resources::WITHHELD_MARKER));
        assert!(!shown.contains("c2FtcGxl"));
        assert!(shown.contains("dmFsdWU="));
    }

    use kube::client::Body;
    use serde_json::json;

    fn object(name: &str, namespace: Option<&str>) -> YamlSubject {
        YamlSubject {
            group: String::new(),
            kind: "ConfigMap".into(),
            name: name.into(),
            namespace: namespace.map(String::from),
        }
    }

    fn replying(uid: &'static str, name: &'static str, id: &'static str) -> Arc<kube::Client> {
        replying_as(uid, move || name, id)
    }

    fn replying_as(
        uid: &'static str,
        account: impl Fn() -> &'static str + Send + Sync + 'static,
        id: &'static str,
    ) -> Arc<kube::Client> {
        replying_with(move || (uid, account()), id)
    }

    fn replying_with(
        pair: impl Fn() -> (&'static str, &'static str) + Send + Sync + 'static,
        id: &'static str,
    ) -> Arc<kube::Client> {
        let service = tower::service_fn(move |request: http::Request<Body>| {
            let (uid, name) = pair();
            async move {
                if name == "no reply" && request.method() == http::Method::POST {
                    return std::future::pending().await;
                }
                let (status, body) = match request.uri().path() {
                    "/api/v1/namespaces/kube-system" => {
                        assert_eq!(request.method(), http::Method::GET);
                        (
                            200,
                            json!({"apiVersion":"v1","kind":"Namespace","metadata":{"name":"kube-system","uid":uid}}),
                        )
                    }
                    "/apis/authentication.k8s.io/v1/selfsubjectreviews" => {
                        assert_eq!(request.method(), http::Method::POST);
                        let identity = if name == "absent" {
                            json!({})
                        } else {
                            json!({"username":name,"uid":id})
                        };
                        (
                            201,
                            json!({"apiVersion":"authentication.k8s.io/v1","kind":"SelfSubjectReview","status":{"userInfo":identity}}),
                        )
                    }
                    path => panic!("unexpected history request {path}"),
                };
                let (status, body) = if (status == 200 && uid == "denied")
                    || (status == 201 && name == "denied")
                {
                    (
                        403,
                        json!({"kind":"Status","status":"Failure","message":"Forbidden","code":403,"reason":"Forbidden"}),
                    )
                } else if status == 201 && name == "unavailable" {
                    (
                        503,
                        json!({"kind":"Status","status":"Failure","reason":"ServiceUnavailable","code":503,"message":"review unavailable"}),
                    )
                } else {
                    (status, body)
                };
                Ok::<_, std::convert::Infallible>(
                    http::Response::builder()
                        .status(status)
                        .body(Body::from(body.to_string().into_bytes()))
                        .unwrap(),
                )
            }
        });
        Arc::new(kube::Client::new(service, "default"))
    }

    async fn installed(state: &AppState, source: &str, client: Arc<kube::Client>) {
        let config = kube::config::Kubeconfig::from_yaml(&format!(
            "apiVersion: v1\nkind: Config\ncontexts:\n- name: default\n  context: {{cluster: shop, user: reader}}\nusers:\n- name: reader\n  user: {{{source}}}\n"
        )).unwrap();
        let fingerprint = crate::client::watch::entry(&config, "default").unwrap();
        state.client_manager.selection().await.kubeconfig = Some(config);
        state
            .client_manager
            .install_from("default", client, None, Some(fingerprint), None, None);
        state.set_current_context(Some("default".into()));
    }

    fn timeline_uid(state: &AppState, here: &Here<'_>, uid: &str) {
        let cluster = state.timeline.cluster(&here.context);
        let mut namespace = k8s_openapi::api::core::v1::Namespace::default();
        namespace.metadata.uid = Some(uid.into());
        let _lifecycle = state.cluster_lifecycle.lock();
        crate::commands::timeline::identify(
            state,
            &here.context,
            &here.client,
            &cluster,
            Ok(namespace),
        )
        .unwrap();
    }

    /// Even with no window session the journal can invalidate a temporary history owner.
    #[tokio::test]
    async fn a_cluster_uid_change_seen_in_the_journal_invalidates_a_restricted_editor() {
        let state = AppState::new().unwrap();
        installed(
            &state,
            "tokenFile: never-read",
            replying("denied", "reader", "user"),
        )
        .await;
        let here = state.here().unwrap();
        timeline_uid(&state, &here, "A");
        let opened = current_editor(&state, &here).await.unwrap();
        let id = opened.id.clone();
        let subject = object("web", Some("shop"));
        let save = |editor| {
            record(
                &state,
                &here,
                editor,
                "apiVersion: v1\nkind: ConfigMap\nmetadata: {name: web, namespace: shop}\n".into(),
                1,
                vec![(subject.clone(), accepted_at())],
            )
        };
        save(opened).await.unwrap();
        let held = editor(&state, &here, &id).await.unwrap();
        assert_eq!(held.edits.temporary.lock().await.len(), 1);
        timeline_uid(&state, &here, "B");
        assert!(matches!(
            editor(&state, &here, &id).await,
            Err(Error::NotConnected(_))
        ));
        assert!(matches!(
            current_editor(&state, &here).await,
            Err(Error::NotConnected(_))
        ));
        assert!(matches!(save(held).await, Err(Error::NotConnected(_))));
        installed(
            &state,
            "tokenFile: never-read",
            replying("denied", "reader", "user"),
        )
        .await;
        let new = state.here().unwrap();
        let fresh = current_editor(&state, &new).await.unwrap();
        assert_ne!(fresh.id, id);
        assert!(fresh.edits.temporary.lock().await.is_empty());
        assert!(editor(&state, &new, &fresh.id).await.is_ok());
    }

    /// The very first verified UID binds both readers. A 403 must never count as a replacement.
    #[tokio::test]
    async fn a_cluster_uid_change_is_shared_whichever_reader_observed_it_first() {
        for editor_first in [true, false] {
            let state = AppState::new().unwrap();
            let uid = Arc::new(parking_lot::Mutex::new(if editor_first {
                "A"
            } else {
                "denied"
            }));
            let selected = uid.clone();
            installed(
                &state,
                "tokenFile: never-read",
                replying_with(move || (*selected.lock(), "user"), ""),
            )
            .await;
            let here = state.here().unwrap();
            let session = state.create_session(&crate::client::ClusterInfo {
                context: "default".into(),
                session_id: None,
                server_version: "1.31".into(),
                platform: "linux/amd64".into(),
                git_version: "v1.31.0".into(),
                credentials_expire_at: None,
                connected_through: crate::client::ConnectionPath::Direct,
            });
            if !editor_first {
                timeline_uid(&state, &here, "A");
            }
            let opened = current_editor(&state, &here).await.unwrap();
            *uid.lock() = "denied";
            editor(&state, &here, &opened.id).await.unwrap();
            assert!(!session.released.is_cancelled());
            if editor_first {
                timeline_uid(&state, &here, "B");
            } else {
                *uid.lock() = "B";
                assert!(matches!(
                    editor(&state, &here, &opened.id).await,
                    Err(Error::NotConnected(_))
                ));
            }
            assert!(
                session.released.is_cancelled(),
                "editor first: {editor_first}"
            );
            let loaded = state.client_manager.loaded().await;
            assert!(state
                .client_manager
                .needs_reconnect(&loaded, "default", |_| false));
            *uid.lock() = "denied";
            assert!(matches!(
                editor(&state, &here, &opened.id).await,
                Err(Error::NotConnected(_))
            ));
        }
    }

    /// A fixed client can still edit without sharing history if the cluster does not support review.
    #[tokio::test]
    async fn a_client_without_a_fixed_identity_needs_review_but_an_inline_account_does_not() {
        let state = AppState::new().unwrap();
        installed(
            &state,
            "username: fixture-only",
            replying("cluster", "denied", ""),
        )
        .await;
        let here = state.here().unwrap();
        let opened = current_editor(&state, &here).await.unwrap();
        assert!(opened.author.err().unwrap().is_refusal());
        assert!(editor(&state, &here, &opened.id).await.is_ok());
    }

    /// A fixed login cannot authorize an edit on a different server just because identity checks failed.
    #[tokio::test]
    async fn a_changed_cluster_invalidates_a_fixed_editor_even_if_the_user_review_fails() {
        for (start, end) in [
            ("reader", "denied"),
            ("denied", "denied"),
            ("unavailable", ""),
            ("reader", "no reply"),
        ] {
            let state = AppState::new().unwrap();
            let target = Arc::new(parking_lot::Mutex::new(("first", start)));
            let reply = target.clone();
            installed(
                &state,
                "username: fixture-only",
                replying_with(move || *reply.lock(), ""),
            )
            .await;
            let here = state.here().unwrap();
            let opened = current_editor(&state, &here).await.unwrap();
            *target.lock() = ("first", "denied");
            let still_here = editor(&state, &here, &opened.id).await.unwrap();
            assert!(still_here.author.err().unwrap().is_refusal());
            *target.lock() = ("second", end);
            assert!(
                matches!(
                    editor(&state, &here, &opened.id).await,
                    Err(Error::NotConnected(_))
                ),
                "{start} then {end}"
            );
        }
    }

    /// Two restricted accounts on the same mutable client must not get an identical permission to write.
    #[tokio::test]
    async fn a_client_without_a_fixed_identity_needs_the_callers_account_before_editing() {
        let state = AppState::new().unwrap();
        installed(
            &state,
            "tokenFile: never-read",
            replying("cluster", "denied", ""),
        )
        .await;
        let here = state.here().unwrap();
        assert!(current_editor(&state, &here)
            .await
            .err()
            .is_some_and(|e| e.is_refusal()));
    }

    /// The very same draft can be checked again once the API names the reader.
    #[tokio::test]
    async fn an_unidentified_reader_is_not_a_malformed_manifest() {
        use std::sync::atomic::{AtomicBool, Ordering};
        for missing in ["absent", "", "  ", "system:anonymous"] {
            let unnamed = Arc::new(AtomicBool::new(false));
            let checked = unnamed.clone();
            let state = AppState::new().unwrap();
            let client = replying_as(
                "uid",
                move || {
                    if checked.load(Ordering::SeqCst) {
                        missing
                    } else {
                        "reader"
                    }
                },
                "",
            );
            installed(&state, "tokenFile: never-read", client).await;
            let here = state.here().unwrap();
            let opened = current_editor(&state, &here).await.unwrap();
            unnamed.store(true, Ordering::SeqCst);
            let valid = "apiVersion: v1\nkind: ConfigMap\nmetadata: { name: demo }";
            let error = super::super::commands::dry_run_for_editor(&state, valid, None, &opened.id)
                .await
                .unwrap_err();
            assert_eq!(error.code(), "AUTH_ERROR");
            unnamed.store(false, Ordering::SeqCst);
            assert!(editor(&state, &here, &opened.id).await.is_ok());
        }
    }

    /// An unavailable identity service is not proof of a new account. The same binding can be checked again.
    #[tokio::test]
    async fn a_temporary_identity_failure_blocks_the_write_without_claiming_a_reconnect() {
        use std::sync::atomic::{AtomicBool, Ordering};
        let failed = Arc::new(AtomicBool::new(false));
        let reading = failed.clone();
        let state = AppState::new().unwrap();
        state.set_current_context(Some("default".into()));
        let client = replying_as(
            "uid",
            move || {
                if reading.load(Ordering::SeqCst) {
                    "unavailable"
                } else {
                    "reader"
                }
            },
            "",
        );
        installed(&state, "tokenFile: never-read", client).await;
        let here = state.here().unwrap();
        let opened = current_editor(&state, &here).await.unwrap();
        failed.store(true, Ordering::SeqCst);
        let error = super::super::commands::dry_run_for_editor(&state, "data: [", None, &opened.id)
            .await
            .unwrap_err();
        assert_eq!(error.code(), "VALIDATION_ERROR");
        assert!(editor(&state, &here, &opened.id)
            .await
            .err()
            .is_some_and(|err| err.is_unanswered()));
        failed.store(false, Ordering::SeqCst);
        assert!(editor(&state, &here, &opened.id).await.is_ok());
    }

    /// Losing permission to read the UID is not evidence that the cluster changed.
    #[tokio::test]
    async fn a_temporarily_unreadable_uid_does_not_authorize_saved_history_or_rebind_the_editor() {
        let state = AppState::new().unwrap();
        let cluster = Arc::new(parking_lot::Mutex::new("one"));
        let reading = cluster.clone();
        let client = replying_with(move || (*reading.lock(), "user"), "");
        installed(&state, "tokenFile: never-read", client).await;
        let here = state.here().unwrap();
        let opened = current_editor(&state, &here).await.unwrap();
        assert!(!opened.author.unwrap().temporary);
        *cluster.lock() = "denied";
        assert!(
            editor(&state, &here, &opened.id)
                .await
                .unwrap()
                .author
                .unwrap()
                .temporary
        );
        *cluster.lock() = "one";
        assert!(
            !editor(&state, &here, &opened.id)
                .await
                .unwrap()
                .author
                .unwrap()
                .temporary
        );
        *cluster.lock() = "two";
        assert!(matches!(
            editor(&state, &here, &opened.id).await,
            Err(Error::NotConnected(_))
        ));
    }

    /// A fast second check cannot use the old client while the first one's identity request is stuck.
    #[tokio::test]
    async fn a_changed_uid_is_binding_even_before_a_parallel_account_check_finishes() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        let state = AppState::new().unwrap();
        let target = Arc::new(parking_lot::Mutex::new(("first", "reader")));
        let next = target.clone();
        let requests = Arc::new(AtomicUsize::new(0));
        let count = requests.clone();
        let client = replying_with(
            move || {
                let pair = *next.lock();
                if pair.0 == "second" {
                    count.fetch_add(1, Ordering::SeqCst);
                }
                pair
            },
            "",
        );
        installed(&state, "tokenFile: never-read", client).await;
        let here = state.here().unwrap();
        let opened = current_editor(&state, &here).await.unwrap();
        *target.lock() = ("second", "no reply");
        let first = editor(&state, &here, &opened.id);
        tokio::pin!(first);
        tokio::select! {
            biased;
            result = &mut first => assert!(matches!(result, Err(Error::NotConnected(_)))),
            () = async {
                while requests.load(Ordering::SeqCst) < 2 { tokio::task::yield_now().await; }
                tokio::task::yield_now().await;
            } => {}
        }
        *target.lock() = ("denied", "reader");
        assert!(matches!(
            editor(&state, &here, &opened.id).await,
            Err(Error::NotConnected(_))
        ));
    }

    /// Once the same address answered for another cluster, an unreadable UID cannot revive the old editor.
    #[tokio::test]
    async fn a_confirmed_cluster_change_cannot_be_undone_by_an_inconclusive_check() {
        let state = AppState::new().unwrap();
        let cluster = Arc::new(parking_lot::Mutex::new("one"));
        let reading = cluster.clone();
        let client = replying_with(move || (*reading.lock(), "user"), "");
        installed(&state, "tokenFile: never-read", client).await;
        let here = state.here().unwrap();
        let opened = current_editor(&state, &here).await.unwrap();
        *cluster.lock() = "denied";
        let pending = editor(&state, &here, &opened.id).await.unwrap();
        assert!(pending.author.as_ref().unwrap().temporary);
        for uid in ["two", "denied", "one"] {
            *cluster.lock() = uid;
            assert!(
                matches!(
                    editor(&state, &here, &opened.id).await,
                    Err(Error::NotConnected(_))
                ),
                "{uid}"
            );
        }
        let late = record(
            &state,
            &here,
            pending,
            "apiVersion: v1\nkind: ConfigMap\nmetadata: {name: web, namespace: shop}\n".into(),
            1,
            vec![(object("web", Some("shop")), accepted_at())],
        )
        .await;
        assert!(matches!(late, Err(Error::NotConnected(_))));
        assert!(opened.edits.temporary.lock().await.is_empty());
    }

    /// A token file may change the account without replacing `kube::Client`.
    #[tokio::test]
    async fn a_changed_account_on_the_same_client_invalidates_an_earlier_editor() {
        use std::sync::atomic::{AtomicBool, Ordering};
        for uid in ["cluster", "denied"] {
            let state = AppState::new().unwrap();
            state.set_current_context(Some("default".into()));
            let changed = Arc::new(AtomicBool::new(false));
            let reading = changed.clone();
            let client = replying_as(
                uid,
                move || {
                    if reading.load(Ordering::SeqCst) {
                        "new"
                    } else {
                        "old"
                    }
                },
                "",
            );
            state.client_manager.install("default", client, None);
            let here = state.here().unwrap();
            let old = current_editor(&state, &here).await.unwrap();
            assert_eq!(old.author.as_ref().unwrap().temporary, uid == "denied");
            changed.store(true, Ordering::SeqCst);
            assert!(matches!(
                editor(&state, &here, &old.id).await,
                Err(Error::NotConnected(_))
            ));
            let new = current_editor(&state, &here).await.unwrap();
            assert_ne!(old.author.unwrap().key, new.author.unwrap().key);
            assert!(editor(&state, &here, &new.id).await.is_ok());
        }
    }

    /// The same context can be reused for a different server, account or service account UID.
    #[tokio::test]
    async fn a_saved_revision_is_specific_to_the_cluster_account_and_resource() {
        let state = AppState::new().unwrap();
        let mut keys = std::collections::BTreeSet::new();
        for (context, uid, name, id, resource) in [
            ("default", "A", "reader", "first", "web"),
            ("default", "B", "reader", "first", "web"),
            ("default", "A", "editor", "first", "web"),
            ("default", "A", "reader", "next", "web"),
            ("other", "A", "reader", "first", "web"),
            ("default", "A", "reader", "first", "other"),
        ] {
            state.set_current_context(Some(context.into()));
            state
                .client_manager
                .install(context, replying(uid, name, id), None);
            let here = state.here().unwrap();
            let requests = EditRequests::new(&here.client);
            let account = verified_user(&here, &requests).await.unwrap().unwrap().key;
            let subject = object(resource, Some("shop"));
            let key = subject.key(Some(&account)).unwrap();
            assert!(!key.contains(name));
            assert_eq!(
                subject
                    .key(Some(
                        &verified_user(&here, &requests).await.unwrap().unwrap().key
                    ))
                    .ok()
                    .as_ref(),
                Some(&key)
            );
            assert!(keys.insert(key), "separate histories were merged");
        }
        let old = state.here().unwrap();
        state
            .client_manager
            .install("default", replying("B", "reader", "first"), None);
        assert!(matches!(
            verified_user(&old, &EditRequests::new(&old.client)).await,
            Err(Error::NotConnected(_))
        ));
    }

    /// A refused or incomplete identity cannot authorize a disk read or write.
    #[tokio::test]
    async fn a_missing_identity_cannot_fall_back_to_a_context_name() {
        let state = AppState::new().unwrap();
        state.set_current_context(Some("default".into()));
        for (uid, name) in [
            ("", "reader"),
            ("A", ""),
            ("A", "system:anonymous"),
            ("denied", "reader"),
            ("A", "denied"),
        ] {
            state
                .client_manager
                .install("default", replying(uid, name, ""), None);
            let here = state.here().unwrap();
            let result = verified_user(&here, &EditRequests::new(&here.client)).await;
            if name == "denied" {
                assert!(result.err().unwrap().is_refusal());
            } else if name == "reader" {
                assert!(result.unwrap().unwrap().temporary);
            } else {
                assert!(result.unwrap().is_none());
            }
        }
    }

    /// A client renewal can change the account without changing the current context.
    #[tokio::test]
    async fn an_editor_and_its_local_revisions_cannot_follow_a_replaced_client() {
        let state = AppState::new().unwrap();
        state.set_current_context(Some("default".into()));
        let install = || {
            state
                .client_manager
                .install("default", replying("denied", "reader", "first"), None);
        };
        install();
        let here = state.here().unwrap();
        let old = state
            .client_manager
            .editing("default", &here.client)
            .unwrap();
        let opened = current_editor(&state, &here).await.unwrap();
        let id = opened.id.clone();
        assert!(opened.author.as_ref().unwrap().temporary);
        let subject = object("web", Some("shop"));
        let original = "apiVersion: v1\nkind: ConfigMap\nmetadata: {name: web, namespace: shop}\n";
        record(
            &state,
            &here,
            opened,
            original.into(),
            1,
            vec![(subject.clone(), accepted_at())],
        )
        .await
        .unwrap();
        assert_eq!(old.temporary.lock().await.len(), 1);
        install();
        let new = state.here().unwrap();
        assert!(matches!(
            editor(&state, &new, &id).await,
            Err(Error::NotConnected(_))
        ));
        assert!(matches!(
            editor(&state, &here, &id).await,
            Err(Error::NotConnected(_))
        ));
        let next = state
            .client_manager
            .editing("default", &new.client)
            .unwrap();
        let opened = current_editor(&state, &new).await.unwrap();
        assert!(opened.author.unwrap().temporary);
        assert!(next.temporary.lock().await.is_empty());
        assert!(editor(&state, &new, &opened.id).await.is_ok());
    }

    /// Two Gateway APIs use the same kind and name. Versions of one API address the same object.
    #[test]
    fn a_revision_belongs_to_the_api_group_across_its_versions() {
        let key = |api: &str| {
            let manifest =
                format!("apiVersion: {api}\nkind: Gateway\nmetadata: {{name: ingress}}\n");
            let parsed = super::super::parse::parse_all_documents(&manifest).unwrap();
            YamlSubject::applied(&parsed[0], "shop".into())
                .key(Some("me"))
                .unwrap()
        };
        assert_eq!(
            key("gateway.networking.k8s.io/v1"),
            key("gateway.networking.k8s.io/v1beta1")
        );
        assert_ne!(
            key("gateway.networking.k8s.io/v1"),
            key("networking.istio.io/v1")
        );
    }

    /// The editor must keep comments and attach them only to the nonempty documents Apply accepted.
    #[test]
    fn a_yaml_null_between_two_objects_cannot_shift_or_erase_their_revisions() {
        let first = "apiVersion: v1\nkind: ConfigMap\nmetadata: {name: a}\n";
        let second = "---\n# second\napiVersion: v1\nkind: ConfigMap\nmetadata: {name: b}\n";
        for empty in ["null", "~", "NULL", "# no object", ""] {
            let all = format!("{first}---\n{empty}\n{second}");
            let parsed = super::super::parse::parse_all_documents(&all).unwrap();
            assert_eq!(parsed.len(), 2);
            let subjects: Vec<_> = parsed
                .iter()
                .map(|p| YamlSubject::applied(p, "shop".into()))
                .collect();
            let rows = documents(&all, 2, &subjects, None).unwrap();
            assert_eq!(rows.len(), 2);
            assert_eq!(rows[0].1, first);
            assert_eq!(rows[1].1, second);
        }
    }

    /// A slow second request can delay the first accepted write past a later update of that object.
    #[test]
    fn a_late_history_save_does_not_make_an_older_apply_the_newest_revision() {
        let mut map = Revisions::default();
        let first = accepted_at();
        let next = accepted_at();
        assert!(next > first);
        remember(&mut map, vec![("k".into(), "new".into())], vec![next]);
        remember(&mut map, vec![("k".into(), "old".into())], vec![first]);
        let entries = &map["k"];
        assert_eq!(entries[0].content, "new");
        assert_eq!(entries[1].content, "old");
    }

    /// A byte order mark is part of the stored source, not a document before its directive.
    #[test]
    fn a_byte_order_mark_before_a_directive_keeps_the_accepted_revision() {
        for prefix in ["\u{feff}", "\u{feff}# first\n", "\u{feff}# first\r\n"] {
            let all = format!("{prefix}%YAML 1.1\n---\napiVersion: v1\nkind: ConfigMap\nmetadata: {{name: one}}\n");
            let parsed = super::super::parse::parse_all_documents(&all).unwrap();
            let subject = YamlSubject::applied(&parsed[0], "shop".into());
            let saved = documents(&all, 1, &[subject], None).unwrap();
            assert_eq!(saved[0].1, all);
        }
    }

    /// A valid directive belongs to the document it introduces, even after an explicit end.
    #[test]
    fn history_keeps_directives_with_the_objects_the_server_accepted() {
        let first = "# first\n%YAML 1.1\n---\napiVersion: v1\nkind: ConfigMap\nmetadata: {name: one}\n...\n";
        let second = "# second\n%TAG !local! tag:example.org,2026:\n---\napiVersion: v1\nkind: ConfigMap\nmetadata: {name: two}\n";
        let all = format!("{first}{second}");
        let parsed = super::super::parse::parse_all_documents(&all).unwrap();
        let subjects: Vec<_> = parsed
            .iter()
            .map(|p| YamlSubject::applied(p, "shop".into()))
            .collect();
        let saved = documents(&all, 2, &subjects, None).unwrap();
        assert_eq!(saved[0].1, first);
        assert_eq!(saved[1].1, second);
    }

    /// Saving an earlier document must account for the provider input later in the same apply.
    #[test]
    fn keda_copies_do_not_survive_the_split_into_individual_revisions() {
        let source="apiVersion: v1\nkind: ConfigMap\nmetadata: {name: worker}\ndata: {host: test-provider-value, keep: public}\n---\napiVersion: keda.sh/v1alpha1\nkind: ScaledObject\nmetadata: {name: scaler}\nspec:\n  triggers:\n  - type: redis\n    metadata: {password: test-provider-value}\n";
        let saved = documents(source, 2, &[object("worker", Some("shop"))], None).unwrap();
        assert_eq!(saved.len(), 1);
        assert!(saved[0].1.contains("public"));
        assert!(saved[0].1.contains(crate::resources::WITHHELD_MARKER));
        assert!(!saved[0].1.contains("test-provider-value"));
    }

    /// The caller can change the names and namespaces, repeat an object, or submit several.
    #[test]
    fn only_the_accepted_documents_get_their_own_revisions() {
        let first = "apiVersion: v1\nkind: ConfigMap\nmetadata: {name: web, namespace: cluster}\n";
        let second = "---\n# a note\napiVersion: v1\nkind: ConfigMap\nmetadata: {name: shop}\n";
        let third = "---\napiVersion: v1\nkind: ConfigMap\nmetadata: {name: refused}\n";
        let all = format!("{first}{second}{third}");
        let parsed = super::super::parse::parse_all_documents(&all).unwrap();
        let stored: Vec<_> = parsed
            .iter()
            .take(2)
            .map(|p| YamlSubject::applied(p, p.effective_namespace(Some("fallback"))))
            .collect();
        let mut map = Revisions::default();
        remember(
            &mut map,
            documents(&all, 3, &stored, Some("reader")).unwrap(),
            vec![10, 11],
        );
        let key = |name, ns| object(name, ns).key(Some("reader")).unwrap();
        assert_eq!(map.len(), 2);
        assert_eq!(map[&key("web", Some("cluster"))][0].content, first);
        assert!(!map.contains_key(&key("web", None)));
        assert_eq!(map[&key("shop", Some("fallback"))][0].content, second);
        assert!(!map.contains_key(&key("refused", Some("fallback"))));
        let cluster = super::super::parse::parse_all_documents(
            "apiVersion: v1\nkind: Namespace\nmetadata: {name: shop}\n",
        )
        .unwrap();
        assert!(YamlSubject::applied(&cluster[0], "fallback".into())
            .namespace
            .is_none());
    }

    /// One object may have twenty manifests, each bigger than the IPC budget.
    #[test]
    fn listing_a_large_history_never_transfers_the_manifests() {
        let text = format!("kind: ConfigMap\ndata: {{entry: {}}}\n", "z".repeat(65536));
        let mut map = Revisions::default();
        for n in 0..21 {
            remember(
                &mut map,
                vec![("fixture".into(), format!("# {n}\n{text}"))],
                vec![100],
            );
        }
        let answer = listing(&map, "fixture", false);
        assert!(!answer.temporary);
        let wire = serde_json::to_string(&answer).unwrap();
        assert_eq!(answer.entries.len(), 20);
        assert!(wire.len() < 256 * 1024, "{} bytes", wire.len());
        assert!(!wire.contains("ConfigMap"));
        let mut expected = 20;
        for head in answer.entries {
            let body = revision(&map, "fixture", head.timestamp).unwrap();
            assert!(body.starts_with(&format!("# {expected}\n")));
            expected -= 1;
        }
        assert!(revision(&map, "fixture", 100).is_err());
    }

    /// A reader who regains the UID may have two versions at the same millisecond.
    #[test]
    fn a_revision_keeps_its_source_when_the_uid_becomes_readable_again() {
        let mut map = Revisions::default();
        remember(
            &mut map,
            vec![("only-here".into(), "session".into())],
            vec![7],
        );
        remember(&mut map, vec![("saved".into(), "durable".into())], vec![7]);
        remember(
            &mut map,
            vec![("only-here".into(), "latest".into())],
            vec![8],
        );
        let both = listing(&map, "saved", false).with_local(listing(&map, "only-here", true));
        let wire = serde_json::to_value(&both).unwrap();
        assert_eq!(wire["temporary"], false);
        assert_eq!(
            wire["entries"],
            json!([
                {"timestamp":8,"temporary":true,"label":"Applied"},
                {"timestamp":7,"temporary":false,"label":"Applied"},
                {"timestamp":7,"temporary":true,"label":"Applied"}
            ])
        );
    }

    /// Losing and regaining namespace read access must neither expose disk entries nor move local text there.
    #[tokio::test]
    async fn a_temporary_apply_remains_available_to_the_same_reader_after_a_check_recovers() {
        let state = AppState::new().unwrap();
        let cluster = Arc::new(parking_lot::Mutex::new("one"));
        let reading = cluster.clone();
        let client = replying_with(move || (*reading.lock(), "user"), "");
        installed(&state, "tokenFile: never-read", client).await;
        let here = state.here().unwrap();
        let first = current_editor(&state, &here).await.unwrap();
        let id = first.id.clone();
        let subject = object("web", Some("shop"));
        let at = accepted_at();
        *cluster.lock() = "denied";
        let next = editor(&state, &here, &id).await.unwrap();
        assert!(next.author.as_ref().unwrap().identity(false).is_err());
        let local = next.with_prefix(Some(first));
        assert!(local.author.as_ref().unwrap().temporary);
        *cluster.lock() = "one";
        let last = editor(&state, &here, &id)
            .await
            .unwrap()
            .with_prefix(Some(local));
        assert!(last.author.as_ref().unwrap().temporary);
        let yaml = "apiVersion: v1\nkind: ConfigMap\nmetadata: {name: web, namespace: shop}\n";
        let stored = record(
            &state,
            &here,
            last,
            yaml.into(),
            1,
            vec![(subject.clone(), at)],
        )
        .await
        .unwrap();
        assert!(matches!(stored, super::super::HistoryWrite::Temporary));
        let recovered = editor(&state, &here, &id).await.unwrap();
        let reader = recovered.author.unwrap();
        let local_key = subject.key(Some(reader.identity(true).unwrap())).unwrap();
        let disk_key = subject.key(Some(reader.identity(false).unwrap())).unwrap();
        assert_ne!(local_key, disk_key);
        let entries = recovered.edits.temporary.lock().await;
        assert_eq!(revision(&entries, &local_key, at).unwrap(), yaml);
        assert!(revision(&entries, &disk_key, at).is_err());
    }

    /// Split at UTF-8 boundaries and budget JSON escapes too.
    #[test]
    fn a_revision_arrives_intact_in_bounded_pages() {
        let text = format!("{}{}", "я🌍€".repeat(135_000), "\u{1}".repeat(70_000));
        let mut joined = String::new();
        let mut at = 0;
        loop {
            let part = page(&text, at).unwrap();
            assert!(serde_json::to_vec(&part).unwrap().len() < 256 * 1024);
            joined.push_str(&part.content);
            let Some(end) = part.next else {
                break;
            };
            assert!(end > at);
            at = end;
        }
        assert_eq!(joined, text);
        assert!(page(&text, 1).is_err());
        assert!(page(&text, text.len() + 1).is_err());
    }
}
