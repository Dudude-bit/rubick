//! Tauri commands for manifest validate / apply / delete / get.

use crate::commands::helpers::{editor_yaml, ResourceContext};
use crate::error::{Error, Result};
use crate::state::AppState;
use kube::api::{Patch, PatchParams};
use tauri::State;

use super::parse::{api_resource_for, is_cluster_scoped, parse_all_documents};
use super::{
    Applied, AppliedDocument, ApplyOutcome, ApplySource, DryRun, DryRunDocument, DryRunOutcome,
    ManifestResult,
};

/// Validate a Kubernetes manifest (parse and check structure).
///
/// This performs client-side validation of the manifest without applying it.
#[tauri::command]
pub async fn validate_manifest(
    manifest: String,
    namespace: Option<String>,
    state: State<'_, AppState>,
) -> Result<ManifestResult> {
    let parsed_docs = match parse_all_documents(&manifest) {
        Ok(docs) => docs,
        Err(e) => return Ok(ManifestResult::error(e.to_string())),
    };

    let results: Vec<String> = parsed_docs
        .iter()
        .map(|p| p.format_id(&p.effective_namespace(namespace.as_deref()), "validated"))
        .collect();

    // Verify we have a connection for server-side validation
    if state.get_current_context().is_none() {
        return Ok(ManifestResult::error(
            "No cluster connected. Client-side validation passed, but server validation skipped."
                .to_string(),
        ));
    }

    Ok(ManifestResult::success(format!(
        "Validation passed:\n{}",
        results.join("\n")
    )))
}

/// Apply a Kubernetes manifest to the cluster using server-side apply
#[tauri::command]
pub async fn apply_manifest(
    manifest: String,
    namespace: Option<String>,
    source: ApplySource,
    state: State<'_, AppState>,
) -> Result<Applied> {
    apply_of(
        &state,
        &manifest,
        namespace.as_deref(),
        &Submission::Request(source),
    )
    .await
}

enum Submission {
    Request(ApplySource),
    // Exercise per-document dispatch and cancellation without granting raw PATCH over IPC.
    #[cfg(test)]
    Session {
        context: String,
        id: String,
    },
}

const CNPG_API: &str = "postgresql.cnpg.io/v1";

fn backup_target_changed() -> Error {
    Error::InvalidInput("CloudNativePG Backup".into())
}

struct Backup {
    namespace: String,
    cluster: String,
    name: String,
    method: String,
    plugin: Option<String>,
}

impl Backup {
    fn read(manifest: &str, namespace: Option<&str>) -> Result<Self> {
        let input: serde_json::Value =
            serde_yaml::from_str(manifest).map_err(|_| backup_target_changed())?;
        let field = |key| {
            input
                .pointer(key)
                .and_then(|v| v.as_str())
                .map(str::to_owned)
                .ok_or_else(backup_target_changed)
        };
        let namespace = namespace.ok_or_else(backup_target_changed)?.to_owned();
        let name = field("/metadata/name")?;
        let cluster = field("/spec/cluster/name")?;
        let method = field("/spec/method")?;
        crate::validation::validate_dns_label(&namespace)?;
        crate::validation::validate_dns_subdomain(&cluster)?;
        crate::validation::validate_dns_subdomain(&name)?;
        let (prefix, stamp) = name.rsplit_once('-').ok_or_else(backup_target_changed)?;
        if !cluster.starts_with(prefix)
            || (prefix != cluster
                && crate::validation::validate_dns_label(&format!("{cluster}-{stamp}")).is_ok())
            || stamp.len() != 18
            || !stamp.bytes().enumerate().all(|(i, c)| {
                if i == 8 {
                    c == b't'
                } else {
                    c.is_ascii_digit()
                }
            })
        {
            return Err(backup_target_changed());
        }
        let plugin = match method.as_str() {
            "barmanObjectStore" | "volumeSnapshot" => None,
            "plugin" => {
                let name = field("/spec/pluginConfiguration/name")?;
                crate::validation::validate_dns_subdomain(&name)?;
                Some(name)
            }
            _ => return Err(backup_target_changed()),
        };
        let request = Self {
            namespace,
            cluster,
            name,
            method,
            plugin,
        };
        if input != request.object() {
            return Err(backup_target_changed());
        }
        Ok(request)
    }

    fn object(&self) -> serde_json::Value {
        let mut object = serde_json::json!({
            "apiVersion": CNPG_API, "kind": "Backup",
            "metadata": {"name":self.name,"namespace":self.namespace},
            "spec":{"cluster":{"name":self.cluster},"method":self.method}
        });
        if let Some(plugin) = &self.plugin {
            object["spec"]["pluginConfiguration"] = serde_json::json!({"name":plugin});
        }
        object
    }

    fn available(&self, parent: &kube::core::DynamicObject, uid: &str) -> bool {
        let meta = &parent.metadata;
        let spec = &parent.data["spec"];
        let status = &parent.data["status"];
        let asleep = "cnpg.io/hibernation";
        if meta.uid.as_deref() != Some(uid)
            || meta.name.as_ref() != Some(&self.cluster)
            || meta.namespace.as_ref() != Some(&self.namespace)
            || meta.deletion_timestamp.is_some()
            || meta
                .annotations
                .as_ref()
                .and_then(|m| m.get(asleep))
                .is_some_and(|s| s == "on")
            || status["phase"] == "Cluster is hibernated"
            || status["conditions"].as_array().is_some_and(|rows| {
                rows.iter()
                    .any(|c| c["type"] == asleep && c["status"] == "True")
            })
        {
            return false;
        }
        match &self.plugin {
            Some(plugin) => spec["plugins"].as_array().is_some_and(|plugins| {
                plugins
                    .iter()
                    .any(|p| p["name"].as_str() == Some(plugin) && p["enabled"] != false)
            }),
            None => !spec["backup"][&self.method].is_null(),
        }
    }

    async fn documents(
        &self,
        here: &crate::state::Here<'_>,
        uid: &str,
        released: &tokio_util::sync::CancellationToken,
    ) -> Result<Vec<super::parse::ParsedManifest>> {
        if uid.trim().is_empty() {
            return Err(backup_target_changed());
        }
        // Build the sole POST body here. A caller's YAML never reaches create.
        let docs = parse_all_documents(&self.object().to_string())?;
        let ctx = ResourceContext::held(&here.client, Some(self.namespace.clone()), true)?;
        let api = ctx.dynamic_api_for_resource(&api_resource_for("Cluster", CNPG_API), false);
        let params = kube::api::ListParams::default()
            .fields(&format!("metadata.name={}", self.cluster))
            .limit(1);
        let parents = tokio::select! {
            biased;
            () = released.cancelled() => return Err(Error::NotConnected(here.context.clone())),
            answer = api.list(&params) => answer.map_err(|error| {
                let error = Error::from(error);
                // No Backup has been submitted when this read times out.
                if error.is_unanswered() { Error::Connection(error.said()) } else { error }
            })?,
        };
        if !matches!(parents.items.as_slice(), [parent] if self.available(parent, uid)) {
            return Err(backup_target_changed());
        }
        Ok(docs)
    }
}

/// Every document in turn, stopping at the first that did not go in: the
/// ones before it are stored, and the answer has to say so.
async fn apply_of(
    state: &AppState,
    manifest: &str,
    namespace: Option<&str>,
    source: &Submission,
) -> Result<Applied> {
    let (here, released) = {
        let _lifecycle = state.cluster_lifecycle.lock();
        let here = state.here()?;
        let session = match source {
            Submission::Request(ApplySource::Editor { .. }) => None,
            Submission::Request(ApplySource::Create { context, id, .. }) => Some((context, id)),
            #[cfg(test)]
            Submission::Session { context, id } => Some((context, id)),
        };
        let released = session
            .map(|(context, id)| {
                state
                    .sessions
                    .get(context)
                    .filter(|held| context == &here.context && &held.id == id)
                    .map(|session| session.released.clone())
                    .ok_or_else(|| Error::NotConnected(context.clone()))
            })
            .transpose()?;
        (here, released)
    };
    let mut edits = None;
    let mut stored = Vec::new();
    let parsed_docs = match (source, &released) {
        (Submission::Request(ApplySource::Create { uid, .. }), Some(token)) => {
            Backup::read(manifest, namespace)?
                .documents(&here, uid, token)
                .await?
        }
        (Submission::Request(ApplySource::Create { .. }), None) => {
            return Err(backup_target_changed())
        }
        _ => parse_all_documents(manifest)?,
    };
    let patch_params = PatchParams::apply("k8s-gui").force();
    let mut documents = Vec::new();
    let mut stopped = false;
    // Once, for every document: read again after the first one's wait, the
    // rest of a manifest went to whichever cluster the window was on by then.
    let client = here.client.as_ref();

    for parsed in parsed_docs {
        let ns = parsed.effective_namespace(namespace);
        let mut verified = None;
        let mut revision = None;
        let outcome = if stopped {
            ApplyOutcome::NotSent
        } else {
            let sent =
                async {
                    if let Submission::Request(ApplySource::Editor { id }) = source {
                        match super::history::editor(state, &here, id).await {
                            Ok(editor) => verified = Some(editor),
                            Err(
                                error @ (Error::CredentialsExpired(_) | Error::NotConnected(_)),
                            ) if documents.is_empty() => return Err(error),
                            Err(error) => {
                                return Ok(ApplyOutcome::Unverified {
                                    code: error.code().to_string(),
                                    said: shown(&error),
                                })
                            }
                        }
                    }
                    let session = released.as_ref().map(|token| {
                        crate::client::edits::SessionWrite::new(client, token.clone())
                    });
                    let sender = match (&verified, &session) {
                        (Some(editor), None) => &editor.requests.client,
                        (None, Some(write)) => &write.client,
                        _ => return Err(Error::NotConnected(here.context.clone())),
                    };
                    let ctx = ResourceContext::held(sender, Some(ns.clone()), true)?;
                    let api = ctx.dynamic_api_for_resource(
                        &parsed.api_resource,
                        is_cluster_scoped(&parsed.api_resource.kind),
                    );
                    let requested_at = chrono::Utc::now().timestamp_millis();
                    let send = async {
                        if matches!(source, Submission::Request(ApplySource::Create { .. })) {
                            api.create(&kube::api::PostParams::default(), &parsed.object)
                                .await
                        } else {
                            api.patch(&parsed.name(), &patch_params, &Patch::Apply(&parsed.object))
                                .await
                        }
                    };
                    let dispatched = if let Some(write) = &session {
                        write.answer(&here.context, send).await
                    } else {
                        match send.await {
                            Err(e) if crate::client::edits::blocked(&e) => {
                                Err(Error::NotConnected(here.context.clone()))
                            }
                            reply => Ok(reply),
                        }
                    };
                    let answer = match dispatched {
                        Ok(reply) => reply,
                        Err(error) if documents.is_empty() => return Err(error),
                        Err(error) => {
                            return Ok(ApplyOutcome::Unverified {
                                code: error.code().to_string(),
                                said: shown(&error),
                            })
                        }
                    };
                    if let Ok(object) = &answer {
                        let meta = &object.metadata;
                        revision = meta
                            .uid
                            .as_ref()
                            .filter(|uid| !uid.trim().is_empty())
                            .zip(meta.generation.filter(|&generation| generation > 0))
                            .map(|(uid, generation)| super::AppliedRevision {
                                uid: uid.clone(),
                                generation,
                                requested_at,
                            });
                    }
                    applied_of(answer)
                };
            match sent.await {
                Ok(outcome) => outcome,
                Err(error) => cut_short(error, documents.len())?,
            }
        };
        stopped = outcome != ApplyOutcome::Applied;
        let subject = super::history::YamlSubject::applied(&parsed, ns.clone());
        if let Some(editor) = verified.filter(|_| !stopped) {
            edits = Some(editor.with_prefix(edits));
            stored.push((subject.clone(), super::history::accepted_at()));
        }
        documents.push(AppliedDocument {
            id: parsed.format_id(&ns, "").trim_end().to_string(),
            subject,
            revision,
            outcome,
        });
    }

    // A history write failure cannot turn an accepted Kubernetes write into a retry.
    let history = if let Some(edits) = edits {
        Some(
            super::history::record(
                state,
                &here,
                edits,
                manifest.to_owned(),
                documents.len(),
                stored,
            )
            .await
            .unwrap_or(super::HistoryWrite::Failed),
        )
    } else {
        None
    };
    Ok(Applied { documents, history })
}

/// The answer for a document the command itself failed on: the session
/// ended, or the window left its cluster. With nothing stored yet that is
/// the command's own failure, by the door the sign-in screen listens at.
/// After `stored` documents went in it is this document's answer instead: a
/// failed command lists nothing, and the reader would apply them again.
fn cut_short(error: Error, stored: usize) -> Result<ApplyOutcome> {
    if stored == 0 {
        return Err(error);
    }
    Ok(ApplyOutcome::Refused {
        code: error.code().to_string(),
        said: shown(&error),
    })
}

/// How one document's apply ended.
///
/// The arms are the point. A 4xx is the server's own no and nothing was
/// stored. A deadline, a 5xx or a dropped connection is nobody answering a
/// request that left: admission can outlast the wait, and "failed" there is
/// a verdict on something nobody saw. A 401 is the session, and leaves by
/// the door the sign-in screen listens at.
fn applied_of<T>(patched: std::result::Result<T, kube::Error>) -> Result<ApplyOutcome> {
    let (refused, error) = match patched {
        Ok(_) => return Ok(ApplyOutcome::Applied),
        Err(e) if session_over(&e) => return Err(Error::from(e)),
        Err(e) => answered_no(e),
    };
    let said = shown(&error);
    Ok(if refused {
        ApplyOutcome::Refused {
            code: error.code().to_string(),
            said,
        }
    } else {
        ApplyOutcome::Unanswered { said }
    })
}

/// What the object looks like right now, before the dry run touched it.
enum Live {
    Present(String),
    Absent,
    /// Could not be read. Not the same as absent: a 403 here drawn as
    /// "would be created" tells a person they are about to make something
    /// that already exists.
    Unread(Error),
}

/// How the dry run itself ended when it did not end in an object.
enum NoAnswer {
    /// The server read the manifest and said no: a 4xx with a `Status`.
    Refused(Error),
    /// The server was never really asked, or never answered.
    Unanswered(String),
}

/// What a failed read of the current object means.
///
/// The one place the third state is actually built, and until now it was
/// reachable only through a live cluster: every unit test made `Absent` and
/// `Unread` by hand, so swapping the two arms changed nothing anybody ran.
/// A 404 is the object not being there; anything else is nobody having
/// looked, and the two are opposite answers.
fn live_failure(err: kube::Error) -> Live {
    match err {
        kube::Error::Api(status) if status.code == 404 => Live::Absent,
        other => Live::Unread(Error::from(other)),
    }
}

/// An error as a sentence for the screen, beside the reader's own language.
///
/// The marker is a wire format, not prose: `READ_DEADLINE: …` there is the
/// app's plumbing on screen, and so is the variant's own label.
fn shown(error: &Error) -> String {
    let said = error.said();
    let markers = ["READ_DEADLINE: ", "CREDENTIALS_EXPIRED: "];
    let prose = markers.iter().find_map(|marker| said.strip_prefix(marker));
    prose.unwrap_or(&said).to_string()
}

/// A 401 is the session being over, not the server refusing this manifest.
///
/// It reaches every document and every other command equally, the app has
/// one path for it, and that path starts with the command failing so the
/// wrapper can see the `CREDENTIALS_EXPIRED:` marker. Classified as a
/// refusal it blocked Apply — a sign-in problem dressed as the cluster
/// rejecting the reader's YAML — and put the wire marker on screen as prose.
fn session_over(err: &kube::Error) -> bool {
    crate::error::session_over(err).is_some()
}

/// What the live read means, or the one failure that is not about the
/// document at all.
///
/// The 401 arm is the point: filed with the 4xx refusals it blocks Apply as
/// though the cluster had rejected the YAML and puts the
/// `CREDENTIALS_EXPIRED:` wire marker on screen as the server's own words.
/// It lives here rather than inline in the loop because there it was one
/// `if` guard that could be deleted with the whole suite green — the loop
/// runs only against a cluster.
fn live_of(
    read: std::result::Result<kube::core::DynamicObject, kube::Error>,
) -> Result<(Live, Option<kube::core::DynamicObject>)> {
    match read {
        Ok(object) => {
            let yaml = editor_yaml(&object)?;
            Ok((Live::Present(yaml), Some(object)))
        }
        Err(e) if session_over(&e) => Err(Error::from(e)),
        Err(e) => Ok((live_failure(e), None)),
    }
}

/// The same door for the dry-run apply itself.
#[allow(clippy::type_complexity)]
fn would_of(
    applied: std::result::Result<kube::core::DynamicObject, kube::Error>,
) -> Result<(
    std::result::Result<String, NoAnswer>,
    Option<kube::core::DynamicObject>,
)> {
    match applied {
        Ok(object) => {
            let yaml = editor_yaml(&object)?;
            Ok((Ok(yaml), Some(object)))
        }
        Err(e) if session_over(&e) => Err(Error::from(e)),
        Err(e) => Ok((Err(no_answer(e)), None)),
    }
}

fn no_answer(err: kube::Error) -> NoAnswer {
    let (refused, error) = answered_no(err);
    if refused {
        NoAnswer::Refused(error)
    } else {
        NoAnswer::Unanswered(shown(&error))
    }
}

/// Whether the server itself said no, and the error it said it with. Only a
/// 4xx with a `Status` is its own answer; a deadline or a proxy's 502 is not.
fn answered_no(err: kube::Error) -> (bool, Error) {
    let error = Error::from(err);
    (!error.is_unanswered(), error)
}

/// Which of the six answers this document gets.
/// Whether applying would leave the object as it is.
///
/// Compared on the objects themselves and with the bookkeeping the server
/// rewrites on every write taken out, so a resourceVersion that moved is
/// not a change and a rotated private key is.
fn unchanged(now: &kube::core::DynamicObject, after: &kube::core::DynamicObject) -> bool {
    fn comparable(object: &kube::core::DynamicObject) -> serde_json::Value {
        let mut value = serde_json::to_value(object).unwrap_or(serde_json::Value::Null);
        if let Some(meta) = value.get_mut("metadata").and_then(|m| m.as_object_mut()) {
            for noise in [
                "resourceVersion",
                "generation",
                "managedFields",
                "creationTimestamp",
                "uid",
            ] {
                meta.remove(noise);
            }
        }
        value.as_object_mut().map(|o| o.remove("status"));
        value
    }
    comparable(now) == comparable(after)
}

/// Which of the six answers this document gets.
///
/// `same` is decided by the caller from the objects as the server holds
/// them, not from the strings shown here: those have their private keys
/// redacted to one constant, so a rotated `tls.key` compares equal and a
/// Secret whose whole point changed reads as "would not change".
fn classify(
    live: &Live,
    would: &std::result::Result<String, NoAnswer>,
    same: bool,
) -> DryRunOutcome {
    match (live, would) {
        (_, Err(NoAnswer::Refused(error))) => DryRunOutcome::Refused {
            code: error.code().to_string(),
            said: shown(error),
        },
        (_, Err(NoAnswer::Unanswered(said))) => DryRunOutcome::Unanswered { said: said.clone() },
        (Live::Unread(error), Ok(_)) => DryRunOutcome::LiveUnread {
            code: error.code().to_string(),
            said: shown(error),
        },
        (Live::Absent, Ok(_)) => DryRunOutcome::Created,
        (Live::Present(_), Ok(_)) if same => DryRunOutcome::Unchanged,
        (Live::Present(_), Ok(_)) => DryRunOutcome::Configured,
    }
}

/// Ask the server what applying this would do, without doing it.
///
/// The same server-side apply as `apply_manifest`, with `dryRun=All`: the
/// apiserver runs admission, fills defaults and answers with the object it
/// would have stored, and stores nothing. What comes back is that object
/// against the one there now, both cleaned the way the editor shows them.
#[tauri::command]
pub async fn dry_run_manifest(
    manifest: String,
    namespace: Option<String>,
    editor_id: String,
    state: State<'_, AppState>,
) -> Result<DryRun> {
    dry_run_for_editor(&state, &manifest, namespace.as_deref(), &editor_id).await
}

pub(super) async fn dry_run_for_editor(
    state: &AppState,
    manifest: &str,
    namespace: Option<&str>,
    editor_id: &str,
) -> Result<DryRun> {
    let parsed = parse_all_documents(manifest)?;
    let here = state.here()?;
    let editor = super::history::editor(state, &here, editor_id).await?;
    let answer = preview_documents(editor.requests.client.clone(), parsed, namespace).await;
    editor.requests.check(&here.context)?;
    answer
}

/// The parameters that make this a preview and not an apply.
///
/// Its own function so a test can hold `dry_run` on it: written inline, the
/// single call that made the difference between showing a change and making
/// one could be deleted with every test in the workspace still green.
fn preview_params() -> PatchParams {
    PatchParams::apply("k8s-gui").force().dry_run()
}

pub async fn dry_run_of(
    client: kube::Client,
    manifest: &str,
    namespace: Option<&str>,
) -> Result<DryRun> {
    preview_documents(client, parse_all_documents(manifest)?, namespace).await
}

async fn preview_documents(
    client: kube::Client,
    parsed_docs: Vec<super::parse::ParsedManifest>,
    namespace: Option<&str>,
) -> Result<DryRun> {
    let patch_params = preview_params();
    let mut documents = Vec::new();

    for parsed in parsed_docs {
        let ns = parsed.effective_namespace(namespace);
        let name = parsed.name();
        let ctx = ResourceContext::from_client(client.clone(), ns.clone());
        let api = ctx.dynamic_api_for_resource(
            &parsed.api_resource,
            is_cluster_scoped(&parsed.api_resource.kind),
        );

        // The objects as the server holds them, kept beside the redacted
        // text: "did anything change" is decided on these, because the text
        // has every private key replaced by one constant and a rotated
        // `tls.key` would compare equal to the old one.
        let (live, live_raw) = live_of(api.get(&name).await)?;
        let (would, would_raw) = would_of(
            api.patch(&name, &patch_params, &Patch::Apply(&parsed.object))
                .await,
        )?;

        let same = match (&live_raw, &would_raw) {
            (Some(now), Some(after)) => unchanged(now, after),
            _ => false,
        };
        let outcome = classify(&live, &would, same);
        documents.push(DryRunDocument {
            id: parsed.format_id(&ns, "").trim_end().to_string(),
            outcome,
            live: match &live {
                Live::Present(yaml) => Some(yaml.clone()),
                Live::Absent | Live::Unread(_) => None,
            },
            would: would.ok(),
        });
    }

    Ok(DryRun { documents })
}

/// Get a resource manifest as YAML
///
/// Fetches any Kubernetes resource by kind, apiVersion, name and namespace.
#[tauri::command]
pub async fn get_manifest(
    kind: String,
    api_version: String,
    name: String,
    namespace: Option<String>,
    editor_id: Option<String>,
    state: State<'_, AppState>,
) -> Result<String> {
    crate::validation::validate_path_segment(&name)?;
    crate::client::clock::timed(
        &state.perf,
        "getManifest",
        manifest_of(
            &state,
            &kind,
            &api_version,
            &name,
            namespace,
            editor_id.as_deref(),
        ),
    )
    .await
}

/// Where one object is read, for every reader of one by kind and version.
struct Served {
    api: kube::Api<kube::api::DynamicObject>,
    gateway: bool,
}

impl Served {
    // Gateway API kinds are pinned to /v1 by the frontend registry, but a
    // pre-graduation bundle serves them at v1beta1/v1alpha2 — the same
    // negotiation every gateway command does, so the YAML tab matches the
    // Overview it sits beside instead of 404ing. Where discovery gave no
    // version the registry's pin is a guess, and its 404 would read as the
    // object gone.
    async fn at(
        state: &AppState,
        kind: &str,
        api_version: &str,
        namespace: Option<String>,
        here: &crate::state::Here<'_>,
        editor: Option<&super::history::Editor>,
    ) -> Result<Self> {
        let gateway = api_version.starts_with("gateway.networking.k8s.io/");
        let api_resource = if gateway {
            crate::commands::gateway::served_api_resource(kind, state).await?
        } else {
            api_resource_for(kind, api_version)
        };
        let ns = namespace.unwrap_or_else(|| "default".to_string());
        here.check_client()?;
        let client = editor.map_or(here.client.as_ref(), |e| &e.requests.client);
        let ctx = ResourceContext::held(client, Some(ns), true)?;
        let api =
            ctx.dynamic_api_for_resource(&api_resource, is_cluster_scoped(&api_resource.kind));
        Ok(Self { api, gateway })
    }

    fn answered<T>(&self, state: &AppState, answer: kube::Result<T>) -> Result<T> {
        if self.gateway {
            crate::commands::gateway::answered(state, answer)
        } else {
            Ok(answer?)
        }
    }
}

async fn manifest_of(
    state: &AppState,
    kind: &str,
    api_version: &str,
    name: &str,
    namespace: Option<String>,
    editor_id: Option<&str>,
) -> Result<String> {
    let here = state.here()?;
    let editor = match editor_id {
        Some(id) => Some(super::history::editor(state, &here, id).await?),
        None => None,
    };
    let served = Served::at(state, kind, api_version, namespace, &here, editor.as_ref()).await?;
    let answer = served.api.get(name).await;
    if let Some(editor) = editor {
        editor.requests.check(&here.context)?;
    }
    let resource = served.answered(state, answer)?;
    here.check_client()?;

    // Every detail page's YAML tab comes through here, Secrets included, and
    // base64 is not a control: `tls.key` in a manifest is one `base64 -d`
    // from being the key.
    editor_yaml(&resource)
}

/// An object's uid, labels and annotations.
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ObjectMetadata {
    pub uid: Option<String>,
    pub labels: std::collections::BTreeMap<String, String>,
    pub annotations: std::collections::BTreeMap<String, String>,
}

/// One object's labels and annotations, for a reader that wants an
/// annotation rather than a manifest to parse for it. A metadata-only read:
/// no spec, and for a Secret no data.
#[tauri::command]
pub async fn get_object_metadata(
    kind: String,
    api_version: String,
    name: String,
    namespace: Option<String>,
    state: State<'_, AppState>,
) -> Result<ObjectMetadata> {
    crate::validation::validate_dns_subdomain(&name)?;
    crate::client::clock::timed(&state.perf, "getObjectMetadata", async {
        let here = state.here()?;
        let served = Served::at(&state, &kind, &api_version, namespace, &here, None).await?;
        let meta = served
            .answered(&state, served.api.get_metadata(&name).await)?
            .metadata;
        Ok(ObjectMetadata {
            annotations: crate::resources::annotations_of(&meta),
            uid: meta.uid,
            labels: meta.labels.unwrap_or_default(),
        })
    })
    .await
}

#[cfg(test)]
mod dry_run_tests {

    /// An expired session is not the cluster rejecting the document.
    ///
    /// A 401 filed with the 4xx refusals blocks Apply as though the YAML
    /// were wrong and prints `CREDENTIALS_EXPIRED: …` — the app's own wire
    /// marker — as the server's words. Both doors out were single `if`
    /// guards inside a loop that only runs against a cluster, so both could
    /// be deleted with the whole Rust suite green.
    #[test]
    fn an_expired_session_leaves_by_its_own_door_on_both_reads() {
        let status = |code: u16, message: &str| {
            kube::Error::Api(Box::new(kube::core::Status {
                code,
                message: message.to_string(),
                reason: message.to_string(),
                status: None,
                details: None,
                metadata: Option::default(),
            }))
        };

        let live = live_of(Err(status(401, "Unauthorized")));
        assert!(
            matches!(live, Err(crate::error::Error::CredentialsExpired(_))),
            "a 401 on the live read is the session, not the document"
        );
        let would = would_of(Err(status(401, "Unauthorized")));
        assert!(
            matches!(would, Err(crate::error::Error::CredentialsExpired(_))),
            "and the same on the dry-run apply"
        );

        // And the refusal that IS about the document still arrives as one.
        let (live, _) = live_of(Err(status(403, "deployments is forbidden")))
            .expect("a 403 is answered, not escaped");
        assert!(matches!(live, Live::Unread(_)));
        let (would, _) =
            would_of(Err(status(422, "Invalid"))).expect("a 422 is answered, not escaped");
        assert!(matches!(would, Err(NoAnswer::Refused(_))));
    }

    /// The one place the third state is actually built, and until now
    /// reachable only through a live cluster: every unit test made `Absent`
    /// and `Unread` by hand, so swapping the two arms changed nothing
    /// anybody ran. They are opposite answers — "there is no such object"
    /// versus "nobody could look" — and the second must not wear the
    /// first's face.
    #[test]
    fn a_404_is_the_object_missing_and_anything_else_is_nobody_looking() {
        let status = |code: u16, message: &str| {
            kube::Error::Api(Box::new(kube::core::Status {
                code,
                message: message.to_string(),
                reason: message.to_string(),
                status: None,
                details: None,
                metadata: Option::default(),
            }))
        };

        assert!(matches!(
            live_failure(status(404, "not found")),
            Live::Absent
        ));
        assert!(matches!(
            live_failure(status(403, "deployments is forbidden")),
            Live::Unread(_)
        ));

        // And the marker never reaches the prose: this string is rendered
        // beside the reader's own language.
        let elapsed: tower::BoxError = Box::new(tower::timeout::error::Elapsed::new());
        match live_failure(kube::Error::Service(elapsed)) {
            unread @ Live::Unread(_) => {
                let DryRunOutcome::LiveUnread { said, code } =
                    classify(&unread, &Ok(String::new()), false)
                else {
                    panic!("a timed-out read is unread");
                };
                assert_eq!(code, "READ_DEADLINE");
                assert!(
                    !said.starts_with("READ_DEADLINE:"),
                    "a wire marker is not a sentence: {said}"
                );
            }
            _ => panic!("a timed-out read is unread"),
        }
    }

    /// The equality that decides "would not change" must not be made on the
    /// text the reader sees: `editor_yaml` replaces every private key with
    /// one constant, so a rotated `tls.key` compares equal to the old one
    /// and a Secret whose whole point changed reads as "would not change" —
    /// with no diff drawn, because `Unchanged` suppresses it.
    #[test]
    fn a_rotated_private_key_is_a_change_even_though_both_are_redacted() {
        let secret = |key: &str| {
            let mut object = kube::core::DynamicObject::new(
                "tls",
                &kube::core::ApiResource::erase::<k8s_openapi::api::core::v1::Secret>(&()),
            );
            object.data = serde_json::json!({
                "type": "kubernetes.io/tls",
                "data": { "tls.key": key, "tls.crt": "Y2VydA==" }
            });
            object
        };
        let before = secret("b2xkLWtleQ==");
        let after = secret("bmV3LWtleQ==");

        // What the reader is shown is identical, by design.
        assert_eq!(
            editor_yaml(&before).expect("yaml"),
            editor_yaml(&after).expect("yaml"),
            "the redaction is the point of editor_yaml"
        );
        // And the verdict still has to say it changed.
        assert!(
            !unchanged(&before, &after),
            "a rotated key is a change, whatever the screen shows"
        );
        assert!(unchanged(&before, &secret("b2xkLWtleQ==")));
    }

    /// Both sides of the preview are drawn, and Copy takes them: the object
    /// there now and the one the server would store each carry the record
    /// `kubectl apply` keeps, and with it the key in full.
    #[test]
    fn neither_side_of_the_preview_carries_the_key_kubectl_recorded() {
        const KEY: &str = include_str!("../../../tests/fixtures/leaf.key.pem");
        let applied = serde_json::json!({ "kind": "ConfigMap", "data": { "server.key": KEY } });
        let config = || {
            let mut object = kube::core::DynamicObject::new(
                "nginx",
                &kube::core::ApiResource::erase::<k8s_openapi::api::core::v1::ConfigMap>(&()),
            );
            object.metadata.annotations = Some(
                [(
                    "kubectl.kubernetes.io/last-applied-configuration".to_string(),
                    applied.to_string(),
                )]
                .into(),
            );
            object.data = serde_json::json!({ "data": { "server.key": KEY } });
            object
        };

        let (live, _) = live_of(Ok(config())).expect("read");
        let (would, _) = would_of(Ok(config())).expect("answered");
        let Live::Present(live) = live else {
            panic!("the object is there")
        };
        let would = would.ok().expect("the server answered with an object");
        for yaml in [live, would] {
            assert!(yaml.contains("server.key"), "{yaml}");
            assert!(!yaml.contains("PRIVATE KEY"), "{yaml}");
        }
    }

    /// And the noise the server rewrites on every write is not a change, or
    /// every apply would read as one.
    #[test]
    fn bookkeeping_the_server_rewrites_is_not_a_change() {
        let with_version = |version: &str| {
            let mut object = kube::core::DynamicObject::new(
                "api",
                &kube::core::ApiResource::erase::<k8s_openapi::api::apps::v1::Deployment>(&()),
            );
            object.metadata.resource_version = Some(version.to_string());
            object.data = serde_json::json!({ "spec": { "replicas": 2 } });
            object
        };
        assert!(unchanged(&with_version("1"), &with_version("99")));
    }

    /// A 401 is not the cluster refusing this manifest.
    ///
    /// `no_answer` files everything in 400..500 as `Refused`, which blocks
    /// Apply and prints the error where the server's own words go — so an
    /// expired session read as "the cluster rejected your YAML", with the
    /// `CREDENTIALS_EXPIRED:` wire marker as the explanation. It reaches
    /// every document equally and the app already has one path for it.
    #[test]
    fn an_expired_session_is_not_a_refused_manifest() {
        let status_with = |code: u16, message: &str| kube::core::Status {
            code,
            message: message.to_string(),
            reason: message.to_string(),
            status: None,
            details: None,
            metadata: Option::default(),
        };
        let unauthorised = kube::Error::Api(Box::new(status_with(401, "Unauthorized")));
        assert!(
            super::session_over(&unauthorised),
            "401 has to leave by the door marked sign in again"
        );

        // And the refusals that really are ones, which must still block.
        for code in [403, 409, 422] {
            let refused = kube::Error::Api(Box::new(status_with(code, "denied")));
            assert!(
                !super::session_over(&refused),
                "{code} is about the request"
            );
            assert!(matches!(
                super::no_answer(refused),
                super::NoAnswer::Refused(_)
            ));
        }
    }

    /// The one call that separates showing a change from making one.
    ///
    /// `dry_run_of` runs in no test CI executes — all three callers are
    /// `#[ignore]`d and need a cluster — so deleting `.dry_run()` turned the
    /// preview into a real apply with the whole workspace green. On a
    /// cluster marked critical, that is an apply the reader never confirmed.
    #[test]
    fn the_preview_is_a_preview() {
        let params = super::preview_params();
        assert!(
            params.dry_run,
            "without this the confirmation dialog applies the manifest it is \
             asking about"
        );
        assert!(params.force, "server-side apply takes the field manager");
        assert_eq!(params.field_manager.as_deref(), Some("k8s-gui"));
    }
    use super::*;

    fn preview_failure(code: u16, message: &str) -> kube::Error {
        kube::Error::Api(Box::new(kube::core::Status {
            code,
            message: message.into(),
            ..Default::default()
        }))
    }

    /// The preview must distinguish an RBAC denial from a rejected document or an unread backend.
    #[test]
    fn preview_reports_the_code_of_the_failed_read_or_patch() {
        for (code, expected) in [(403, "PERMISSION_DENIED"), (422, "KUBE_API_ERROR")] {
            let read = live_failure(preview_failure(code, "same diagnostic"));
            let refused = no_answer(preview_failure(code, "same diagnostic"));
            for outcome in [
                classify(&read, &Ok("object".into()), false),
                classify(&Live::Absent, &Err(refused), false),
            ] {
                let wire = serde_json::to_value(outcome).unwrap();
                assert_eq!(wire["code"], expected, "{wire}");
                assert!(wire["said"].as_str().unwrap().contains("same diagnostic"));
            }
        }
    }

    /// The two answers with no current object mean opposite things, and a
    /// dry run that drew a refused read as "would be created" would tell a
    /// person they are about to make something that already exists.
    #[test]
    fn an_unread_object_is_not_one_that_would_be_created() {
        let accepted: std::result::Result<String, NoAnswer> = Ok("kind: Deployment\n".to_string());
        assert_eq!(
            classify(&Live::Absent, &accepted, false),
            DryRunOutcome::Created
        );
        assert_eq!(
            classify(
                &live_failure(preview_failure(403, "deployments is forbidden")),
                &accepted,
                false
            ),
            DryRunOutcome::LiveUnread {
                code: "PERMISSION_DENIED".into(),
                said: "deployments is forbidden".into()
            }
        );
    }

    /// A 502 from a proxy is not the server saying no, and drawing it as a
    /// refusal would block an apply the server never saw. Only a 4xx with a
    /// `Status` is the server's own answer.
    #[test]
    fn a_gateway_that_never_answered_is_not_a_refusal() {
        let status = |code: u16, reason: &str| {
            kube::Error::Api(
                kube::core::Status {
                    code,
                    reason: reason.into(),
                    message: "nope".into(),
                    ..Default::default()
                }
                .boxed(),
            )
        };
        assert!(matches!(
            no_answer(status(422, "Invalid")),
            NoAnswer::Refused(_)
        ));
        assert!(matches!(
            no_answer(status(403, "Forbidden")),
            NoAnswer::Refused(_)
        ));
        assert!(matches!(
            no_answer(status(502, "Failed to parse error data")),
            NoAnswer::Unanswered(_)
        ));
        assert!(matches!(
            no_answer(kube::Error::Service("connection reset".into())),
            NoAnswer::Unanswered(_)
        ));
    }

    #[test]
    fn the_same_object_back_is_no_change_and_a_different_one_is_a_change() {
        let now = Live::Present("spec:\n  replicas: 2\n".to_string());
        assert_eq!(
            classify(&now, &Ok("spec:\n  replicas: 2\n".to_string()), true),
            DryRunOutcome::Unchanged
        );
        assert_eq!(
            classify(&now, &Ok("spec:\n  replicas: 4\n".to_string()), false),
            DryRunOutcome::Configured
        );
    }

    /// A refusal is the server's answer, whatever is there now: the real
    /// apply would be refused the same way, and nothing is worth diffing.
    #[test]
    fn a_refusal_wins_over_whatever_is_there() {
        let refused = Err(no_answer(preview_failure(
            422,
            "admission webhook denied it",
        )));
        for live in [
            Live::Present("x".into()),
            Live::Absent,
            live_failure(preview_failure(403, "forbidden")),
        ] {
            assert_eq!(
                classify(&live, &refused, false),
                DryRunOutcome::Refused {
                    code: "KUBE_API_ERROR".into(),
                    said: "admission webhook denied it".into()
                }
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::super::{ApplyOutcome, ApplySource};
    use crate::client::served::test_server::{connected, failure, groups, resources};
    use crate::client::served::ServedIndex;
    use crate::error::Error;

    fn status(code: u16, reason: &str, message: &str) -> kube::Error {
        kube::Error::Api(Box::new(kube::core::Status {
            code,
            message: message.to_string(),
            reason: reason.to_string(),
            status: None,
            details: None,
            metadata: Option::default(),
        }))
    }

    /// Every failed patch used to come back as one "Failed to apply" result,
    /// so a PATCH the admission chain held past the read deadline was drawn
    /// as a failed apply the server may well have stored. A deadline, a 5xx
    /// and a dropped connection are nobody answering; only a 4xx is a no.
    #[test]
    fn an_apply_nobody_answered_is_not_one_the_server_refused() {
        let elapsed: tower::BoxError = Box::new(tower::timeout::error::Elapsed::new());
        match super::applied_of::<()>(Err(kube::Error::Service(elapsed))) {
            Ok(ApplyOutcome::Unanswered { said }) => {
                assert!(said.contains("did not answer within"), "{said}");
                assert!(!said.contains("READ_DEADLINE"), "a wire marker: {said}");
            }
            other => panic!("a deadline is nobody answering, not {other:?}"),
        }
        for unanswered in [
            status(502, "BadGateway", "bad gateway"),
            status(504, "Timeout", "request did not complete"),
            kube::Error::Service("connection reset".into()),
        ] {
            assert!(matches!(
                super::applied_of::<()>(Err(unanswered)),
                Ok(ApplyOutcome::Unanswered { .. })
            ));
        }

        assert_eq!(
            super::applied_of::<()>(Err(status(422, "Invalid", "replicas: must be >= 0")))
                .expect("answered"),
            ApplyOutcome::Refused {
                code: "KUBE_API_ERROR".into(),
                said: "replicas: must be >= 0".into(),
            }
        );
        assert_eq!(
            super::applied_of(Ok(())).expect("answered"),
            ApplyOutcome::Applied
        );
    }

    /// The frontend learns a 403 on the patch from the code, and remembers
    /// the refusal by it; some distributions send `Forbidden` with the code
    /// unset, and that is still the server's no and not silence.
    #[test]
    fn a_forbidden_apply_is_refused_with_its_code_however_it_is_filed() {
        for forbidden in [
            status(403, "Forbidden", "configmaps is forbidden"),
            status(0, "Forbidden", "configmaps is forbidden"),
        ] {
            assert_eq!(
                super::applied_of::<()>(Err(forbidden)).expect("answered"),
                ApplyOutcome::Refused {
                    code: "PERMISSION_DENIED".into(),
                    said: "configmaps is forbidden".into(),
                }
            );
        }
    }

    /// A 401 on the patch was folded into the "failed" result, so the
    /// command never failed, the wrapper never saw `CREDENTIALS_EXPIRED`
    /// and no sign-in was offered for an apply the session had outlived.
    #[test]
    fn an_expired_session_fails_the_apply_instead_of_answering_it() {
        for unauthorised in [
            status(401, "Unauthorized", "Unauthorized"),
            status(0, "Unauthorized", "Unauthorized"),
        ] {
            assert!(matches!(
                super::applied_of::<()>(Err(unauthorised)),
                Err(Error::CredentialsExpired(_))
            ));
        }
    }

    /// A dry run past the deadline printed the wire marker as the server's
    /// words, and with it lost the sentence that says how long was waited.
    #[test]
    fn a_dry_run_past_the_deadline_says_so_in_a_sentence() {
        let elapsed: tower::BoxError = Box::new(tower::timeout::error::Elapsed::new());
        match super::no_answer(kube::Error::Service(elapsed)) {
            super::NoAnswer::Unanswered(said) => {
                assert!(
                    said.starts_with("the cluster did not answer within"),
                    "{said}"
                );
            }
            super::NoAnswer::Refused(said) => panic!("a deadline is not a no: {said}"),
        }
    }

    async fn changing_reader(
        change_on: &'static str,
    ) -> (
        crate::state::AppState,
        String,
        std::sync::Arc<std::sync::atomic::AtomicUsize>,
    ) {
        use kube::client::Body;
        use std::sync::{
            atomic::{AtomicUsize, Ordering},
            Arc,
        };
        let state = crate::state::AppState::new().unwrap();
        let sent = Arc::new(AtomicUsize::new(0));
        let count = sent.clone();
        let service = tower::ServiceBuilder::new()
            .map_request(move |mut request: http::Request<Body>| {
                let reader = if request.uri().path().ends_with(change_on) {
                    "second"
                } else {
                    "first"
                };
                request.headers_mut().insert(
                    http::header::AUTHORIZATION,
                    http::HeaderValue::from_static(reader),
                );
                request
            })
            .filter(crate::client::edits::same_reader)
            .service_fn(move |request: http::Request<Body>| {
                let (code, body) = match request.uri().path() {
                    "/api/v1/namespaces/kube-system" => failure(403, "Forbidden"),
                    "/apis/authentication.k8s.io/v1/selfsubjectreviews" => (
                        201,
                        r#"{"status":{"userInfo":{"username":"first"}}}"#.into(),
                    ),
                    path if path.contains("/configmaps/") => {
                        count.fetch_add(1, Ordering::SeqCst);
                        (
                            200,
                            r#"{"apiVersion":"v1","kind":"ConfigMap","metadata":{"name":"a"}}"#
                                .into(),
                        )
                    }
                    path => panic!("unexpected editor request {path}"),
                };
                std::future::ready(Ok::<_, tower::BoxError>(
                    http::Response::builder()
                        .status(code)
                        .body(Body::from(body.into_bytes()))
                        .unwrap(),
                ))
            });
        state.client_manager.install(
            "default",
            Arc::new(kube::Client::new(service, "shop")),
            None,
        );
        state.set_current_context(Some("default".into()));
        let here = state.here().unwrap();
        let id = super::super::history::current_editor(&state, &here)
            .await
            .unwrap()
            .id;
        (state, id, sent)
    }

    /// A refresh inside a single client may happen after review but before the write.
    #[tokio::test]
    async fn a_changed_request_identity_stops_the_patch_without_losing_an_accepted_prefix() {
        use std::sync::atomic::Ordering;
        for prefix in [0, 1] {
            let (state, id, sent) = changing_reader(if prefix == 0 {
                "/configmaps/a"
            } else {
                "/configmaps/b"
            })
            .await;
            let applied =
                super::apply_of(&state, TWO_CONFIGMAPS, Some("shop"), &editing(&id)).await;
            assert_eq!(sent.load(Ordering::SeqCst), prefix);
            if prefix == 0 {
                assert!(matches!(applied, Err(Error::NotConnected(_))));
            } else {
                let reply = applied.unwrap();
                assert_eq!(reply.documents[0].outcome, ApplyOutcome::Applied);
                assert!(matches!(
                    reply.history,
                    Some(super::super::HistoryWrite::Temporary)
                ));
                assert!(
                    matches!(&reply.documents[1].outcome, ApplyOutcome::Unverified { code, .. } if code == "NOT_CONNECTED")
                );
            }
        }
    }

    /// Neither preview nor Reload may copy a different reader's data into an existing buffer.
    #[tokio::test]
    async fn a_changed_request_identity_stops_the_preview_and_reload() {
        let (state, id, sent) = changing_reader("/configmaps/a").await;
        let preview = super::dry_run_for_editor(&state, TWO_CONFIGMAPS, Some("shop"), &id).await;
        let reload = super::manifest_of(
            &state,
            "ConfigMap",
            "v1",
            "a",
            Some("shop".into()),
            Some(&id),
        )
        .await;
        assert_eq!(sent.load(std::sync::atomic::Ordering::SeqCst), 0);
        assert!(matches!(preview, Err(Error::NotConnected(_))));
        assert!(matches!(reload, Err(Error::NotConnected(_))));
    }

    /// A failed identity check before a PATCH cannot be a lost reply from that PATCH.
    #[tokio::test]
    async fn a_check_before_the_first_patch_never_reports_an_unanswered_write() {
        a_check_before_patch(0).await;
    }

    /// A later check can stop the stream without losing the first object's successful result.
    #[tokio::test]
    async fn a_check_before_the_second_patch_reports_the_stored_prefix_and_what_was_not_sent() {
        a_check_before_patch(1).await;
    }

    async fn a_check_before_patch(prefix: usize) {
        let (state, hits) = connected(ServedIndex::default(), move |path, nth| {
            if path.ends_with("/selfsubjectreviews") {
                if nth > prefix + 1 {
                    return failure(503, "ServiceUnavailable");
                }
                return (
                    201,
                    r#"{"status":{"userInfo":{"username":"editor"}}}"#.into(),
                );
            }
            if path.ends_with("/configmaps/a") {
                return (
                    200,
                    r#"{"apiVersion":"v1","kind":"ConfigMap","metadata":{"name":"a"}}"#.into(),
                );
            }
            failure(403, "Forbidden")
        })
        .await;
        let here = state.here().unwrap();
        state
            .client_manager
            .install(&here.context, here.client.clone(), None);
        let here = state.here().unwrap();
        let id = super::super::history::current_editor(&state, &here)
            .await
            .unwrap()
            .id;
        let result = super::apply_of(&state, TWO_CONFIGMAPS, Some("shop"), &editing(&id)).await;
        let calls = hits.lock().unwrap();
        assert_eq!(
            calls
                .get("/api/v1/namespaces/shop/configmaps/a")
                .copied()
                .unwrap_or_default(),
            prefix
        );
        assert!(!calls.contains_key("/api/v1/namespaces/shop/configmaps/b"));
        let reply = serde_json::to_value(result.unwrap()).unwrap();
        let stopped = &reply["documents"][prefix]["outcome"];
        assert_eq!(stopped["says"], "unverified");
        assert_eq!(stopped["code"], "NO_ANSWER");
        assert!(stopped["said"].as_str().is_some_and(|s| !s.is_empty()));
        if prefix == 0 {
            assert_eq!(reply["documents"][1]["outcome"]["says"], "notSent");
            assert!(reply.get("history").is_none());
        } else {
            assert_eq!(reply["documents"][0]["outcome"]["says"], "applied");
            assert_eq!(reply["history"], "temporary");
        }
    }

    /// The client may leave while its first write is waiting for a reply.
    #[tokio::test]
    async fn an_accepted_write_does_not_claim_a_temporary_revision_on_a_retired_connection() {
        use kube::client::Body;
        use std::sync::Arc;
        let state = Arc::new(crate::state::AppState::new().unwrap());
        let owner = Arc::downgrade(&state);
        let service = tower::service_fn(move |request: http::Request<Body>| {
            let state = owner.upgrade().unwrap();
            async move {
                let (code, body) = match request.uri().path() {
                    "/api/v1/namespaces/kube-system" => failure(403, "Forbidden"),
                    p if p.ends_with("/selfsubjectreviews") => (
                        201,
                        r#"{"status":{"userInfo":{"username":"editor"}}}"#.into(),
                    ),
                    "/api/v1/namespaces/shop/configmaps/a" => {
                        assert_eq!(request.method(), http::Method::PATCH);
                        state
                            .client_manager
                            .install("default", state.here().unwrap().client, None);
                        (
                            200,
                            r#"{"apiVersion":"v1","kind":"ConfigMap","metadata":{"name":"a"}}"#
                                .into(),
                        )
                    }
                    path => panic!("unexpected request {path}"),
                };
                Ok::<_, std::convert::Infallible>(
                    http::Response::builder()
                        .status(code)
                        .body(Body::from(body.into_bytes()))
                        .unwrap(),
                )
            }
        });
        state.client_manager.install(
            "default",
            Arc::new(kube::Client::new(service, "shop")),
            None,
        );
        state.set_current_context(Some("default".into()));
        let here = state.here().unwrap();
        let id = super::super::history::current_editor(&state, &here)
            .await
            .unwrap()
            .id;
        let applied = super::apply_of(&state, TWO_CONFIGMAPS, Some("shop"), &editing(&id))
            .await
            .unwrap();
        assert_eq!(applied.documents[0].outcome, ApplyOutcome::Applied);
        assert!(
            matches!(&applied.documents[1].outcome, ApplyOutcome::Unverified { code, .. } if code == "NOT_CONNECTED")
        );
        assert!(matches!(
            applied.history,
            Some(super::super::HistoryWrite::Failed)
        ));
    }

    /// Applying two renamed documents archives only what went in, on the client that sent it.
    #[tokio::test]
    async fn an_editor_records_the_accepted_prefix_and_cannot_apply_on_a_new_client() {
        let (state, hits) = connected(ServedIndex::default(), |path, _| {
            if path.ends_with("/selfsubjectreviews") {
                (
                    201,
                    r#"{"status":{"userInfo":{"username":"editor"}}}"#.to_owned(),
                )
            } else if path.ends_with("/configmaps/a") {
                (
                    200,
                    r#"{"apiVersion":"v1","kind":"ConfigMap","metadata":{"name":"a"}}"#.to_owned(),
                )
            } else {
                failure(403, "Forbidden")
            }
        })
        .await;
        let here = state.here().unwrap();
        let held = state
            .client_manager
            .editing(&here.context, &here.client)
            .unwrap();
        let id = super::super::history::current_editor(&state, &here)
            .await
            .unwrap()
            .id;
        let applied = super::apply_of(&state, TWO_CONFIGMAPS, Some("shop"), &editing(&id))
            .await
            .unwrap();
        assert_eq!(applied.documents[0].outcome, ApplyOutcome::Applied);
        assert!(matches!(
            applied.documents[1].outcome,
            ApplyOutcome::Refused { .. }
        ));
        assert_eq!(
            serde_json::to_value(&applied).unwrap()["history"],
            "temporary"
        );
        let saved = held.temporary.lock().await;
        assert_eq!(saved.len(), 1);
        let only = &saved.values().next().unwrap()[0].content;
        assert!(only.contains("name: a"));
        assert!(!only.contains("name: b"));
        drop(saved);
        state
            .client_manager
            .install(&here.context, here.client.clone(), None);
        let retried = super::apply_of(&state, TWO_CONFIGMAPS, Some("shop"), &editing(&id)).await;
        assert!(matches!(retried, Err(crate::error::Error::NotConnected(_))));
        let stale_read = super::manifest_of(
            &state,
            "ConfigMap",
            "v1",
            "a",
            Some("shop".into()),
            Some(&id),
        )
        .await;
        assert!(matches!(
            stale_read,
            Err(crate::error::Error::NotConnected(_))
        ));
        assert_eq!(
            hits.lock()
                .unwrap()
                .get("/api/v1/namespaces/shop/configmaps/a"),
            Some(&1)
        );
    }

    fn open_session(state: &crate::state::AppState) -> String {
        state
            .create_session(&crate::client::ClusterInfo {
                context: "fake".into(),
                session_id: None,
                server_version: "1.31".into(),
                platform: "linux/amd64".into(),
                git_version: "v1.31.0".into(),
                credentials_expire_at: None,
                connected_through: crate::client::ConnectionPath::Direct,
            })
            .id
    }

    fn operator_session(id: String) -> super::Submission {
        super::Submission::Session {
            context: "fake".into(),
            id,
        }
    }

    fn editing(id: &str) -> super::Submission {
        super::Submission::Request(ApplySource::Editor { id: id.into() })
    }

    /// An operator request can arrive after a new session took over the same context.
    #[tokio::test]
    async fn a_delayed_backup_never_patches_a_namesake_session() {
        let (state, hits) = connected(ServedIndex::default(), |_, _| {
            (200, r#"{"apiVersion":"postgresql.cnpg.io/v1","kind":"Backup","metadata":{"name":"pg"}}"#.to_owned())
        }).await;
        let old = open_session(&state);
        let next = open_session(&state);
        assert_ne!(old, next);
        let yaml = "apiVersion: postgresql.cnpg.io/v1\nkind: Backup\nmetadata: {namespace: shop, name: pg}\nspec: {cluster: {name: orders}}\n";
        let result = super::apply_of(&state, yaml, Some("shop"), &operator_session(old)).await;
        assert!(matches!(result, Err(Error::NotConnected(_))), "{result:?}");
        assert!(hits.lock().unwrap().is_empty());
        let accepted = super::apply_of(&state, yaml, Some("shop"), &operator_session(next))
            .await
            .unwrap();
        assert_eq!(accepted.documents[0].outcome, ApplyOutcome::Applied);
        assert_eq!(hits.lock().unwrap().values().sum::<usize>(), 1);
    }

    /// A valid parked session is not permission to send its manifest through the active tab.
    #[tokio::test]
    async fn a_delayed_backup_never_takes_the_active_tabs_client() {
        let (state, hits) =
            connected(ServedIndex::default(), |_, _| failure(403, "Forbidden")).await;
        let source = operator_session(open_session(&state));
        state
            .client_manager
            .install("other", state.client_of("fake").unwrap(), None);
        state.set_current_context(Some("other".into()));
        let answer = super::apply_of(&state, TWO_CONFIGMAPS, Some("shop"), &source).await;
        assert!(matches!(answer, Err(Error::NotConnected(_))), "{answer:?}");
        assert!(hits.lock().unwrap().is_empty());
    }

    /// A session already released before the first send has no uncertain write to report.
    #[tokio::test]
    async fn a_delayed_backup_cancelled_before_patch_never_reports_an_unanswered_write() {
        let (state, hits) =
            connected(ServedIndex::default(), |_, _| failure(403, "Forbidden")).await;
        let source = operator_session(open_session(&state));
        state.sessions.get("fake").unwrap().released.cancel();
        let answer = super::apply_of(&state, TWO_CONFIGMAPS, Some("shop"), &source).await;
        assert!(matches!(answer, Err(Error::NotConnected(_))), "{answer:?}");
        assert!(hits.lock().unwrap().is_empty());
    }

    /// A session closing as the first reply arrives must not erase the receipt or send the next patch.
    #[tokio::test]
    async fn applying_keeps_the_original_answer_when_the_session_ends() {
        let gate = tokio_util::sync::CancellationToken::new();
        let release = gate.clone();
        let (state, hits) = connected(ServedIndex::default(), move |path, _| {
            assert_eq!(path, "/api/v1/namespaces/shop/configmaps/a");
            release.cancel();
            (200, r#"{"apiVersion":"v1","kind":"ConfigMap","metadata":{"name":"a","namespace":"shop"}}"#.to_owned())
        }).await;
        let source = operator_session(open_session(&state));
        state.sessions.get_mut("fake").unwrap().released = gate;
        let result = super::apply_of(&state, TWO_CONFIGMAPS, Some("shop"), &source)
            .await
            .unwrap();
        assert_eq!(hits.lock().unwrap().values().sum::<usize>(), 1);
        assert_eq!(result.documents[0].outcome, ApplyOutcome::Applied);
        assert!(matches!(
            result.documents[1].outcome,
            ApplyOutcome::Unverified { .. }
        ));
    }

    /// A receipt for an earlier document proves nothing about the next request still in the queue.
    #[tokio::test]
    async fn a_patch_waiting_for_transport_does_not_inherit_the_first_dispatch() {
        queued_after_a_receipt(false).await;
    }

    /// A document that timed out locally must not report a missing answer from the API.
    #[tokio::test]
    async fn a_patch_waiting_for_transport_keeps_its_local_timeout_reason() {
        queued_after_a_receipt(true).await;
    }

    async fn queued_after_a_receipt(timeout: bool) {
        use http::{Request, Response};
        use kube::client::Body;
        use std::sync::Arc;
        let state = crate::state::AppState::new().unwrap();
        let source = operator_session(open_session(&state));
        let release = state.sessions.get("fake").unwrap().released.clone();
        let client = kube::Client::new(
            tower::service_fn(move |request: Request<Body>| {
                let release = release.clone();
                async move {
                    if request.uri().path().ends_with("/b") {
                        if timeout {
                            return Err::<_, tower::BoxError>(Box::new(
                                tower::timeout::error::Elapsed::new(),
                            ));
                        }
                        release.cancel();
                        std::future::pending::<()>().await;
                    }
                    let allowed = crate::client::edits::same_reader(request)?;
                    assert_eq!(allowed.uri().path(), "/api/v1/namespaces/shop/configmaps/a");
                    Ok::<_, tower::BoxError>(Response::new(Body::from(
                        br#"{"apiVersion":"v1","kind":"ConfigMap","metadata":{"name":"a"}}"#
                            .to_vec(),
                    )))
                }
            }),
            "shop",
        );
        state.client_manager.install("fake", Arc::new(client), None);
        state.set_current_context(Some("fake".into()));
        let result = tokio::time::timeout(
            Duration::from_secs(2),
            super::apply_of(&state, TWO_CONFIGMAPS, Some("shop"), &source),
        )
        .await
        .unwrap()
        .unwrap();
        assert_eq!(result.documents[0].outcome, ApplyOutcome::Applied);
        let ApplyOutcome::Unverified { code, said } = &result.documents[1].outcome else {
            panic!("{result:?}")
        };
        if timeout {
            assert_eq!(code, "NETWORK_ERROR");
            assert!(
                said.contains(&tower::timeout::error::Elapsed::new().to_string()),
                "{said}"
            );
        } else {
            assert_eq!(code, "NOT_CONNECTED");
        }
        assert_eq!(result.documents[2].outcome, ApplyOutcome::NotSent);
    }

    const BACKUP: &str = "apiVersion: postgresql.cnpg.io/v1\nkind: Backup\nmetadata: {namespace: shop, name: orders-20261221t123456789}\nspec: {cluster: {name: orders}, method: barmanObjectStore}\n";

    fn create_backup(id: String) -> super::Submission {
        super::Submission::Request(
            serde_json::from_value(serde_json::json!({
                "via": "create", "context": "fake", "id": id, "uid":"orders-uid"
            }))
            .unwrap(),
        )
    }

    /// Only a verified editor or a Backup with its expected Cluster UID can cross IPC.
    #[test]
    fn backup_input_requires_a_cluster_uid_and_never_grants_a_session_only_apply() {
        for via in ["create", "session"] {
            assert!(
                serde_json::from_value::<ApplySource>(serde_json::json!({
                    "via":via,"context":"fake","id":"original"
                }))
                .is_err(),
                "{via}"
            );
        }
    }

    /// A Backup action accepts exactly one object at the same address as the confirmed namespace.
    #[tokio::test]
    async fn backup_input_rejects_unrelated_or_ambiguous_documents_before_any_request() {
        let (state, hits) =
            connected(ServedIndex::default(), |_, _| failure(403, "Forbidden")).await;
        let source = create_backup(open_session(&state));
        for (case, ns, text) in [
            (
                "kind",
                Some("shop"),
                BACKUP.replace("kind: Backup", "kind: Cluster"),
            ),
            ("version", Some("shop"), BACKUP.replace(".io/v1", ".io/v2")),
            (
                "group",
                Some("shop"),
                BACKUP.replace("postgresql.cnpg.io", "database.example.org"),
            ),
            ("multiple", Some("shop"), format!("{BACKUP}---\n{BACKUP}")),
            ("namespace", Some("other"), BACKUP.to_owned()),
            ("no namespace", None, BACKUP.to_owned()),
            (
                "no object namespace",
                Some("shop"),
                BACKUP.replace("namespace: shop, ", ""),
            ),
            (
                "name",
                Some("shop"),
                BACKUP.replace("orders-2026", "inventory-2026"),
            ),
            (
                "method",
                Some("shop"),
                BACKUP.replace("barmanObjectStore", "other"),
            ),
            (
                "metadata",
                Some("shop"),
                BACKUP.replace("namespace: shop", "labels: {app: another}, namespace: shop"),
            ),
            (
                "extra spec",
                Some("shop"),
                BACKUP.replace("method:", "extra: true, method:"),
            ),
            (
                "plugin without name",
                Some("shop"),
                BACKUP.replace("barmanObjectStore", "plugin"),
            ),
            (
                "status",
                Some("shop"),
                format!("{BACKUP}status: {{phase: stopped}}\n"),
            ),
        ] {
            let result = super::apply_of(&state, &text, ns, &source).await;
            assert!(
                matches!(result, Err(Error::InvalidInput(_))),
                "{case}: {result:?}"
            );
            assert!(hits.lock().unwrap().is_empty(), "{case}");
        }
    }

    /// An old confirmation cannot be used when the current Cluster no longer offers the operation.
    #[tokio::test]
    async fn backup_input_checks_the_current_matching_cluster_before_posting() {
        for (uid, method) in [
            ("changed", "barmanObjectStore"),
            ("orders-uid", "volumeSnapshot"),
        ] {
            let (state, hits) =
                connected(ServedIndex::default(), move |path, _| {
                    if path.starts_with("/apis/postgresql.cnpg.io/v1/namespaces/shop/clusters") {
                        return (200, serde_json::json!({
                        "apiVersion":"postgresql.cnpg.io/v1","kind":"ClusterList","metadata":{},
                        "items":[{"apiVersion":"postgresql.cnpg.io/v1","kind":"Cluster",
                            "metadata":{"name":"orders","namespace":"shop","uid":uid},
                            "spec":{"backup":{(method):{}}}}]
                    }).to_string());
                    }
                    failure(403, "Forbidden")
                })
                .await;
            let source = create_backup(open_session(&state));
            let result = super::apply_of(&state, BACKUP, Some("shop"), &source).await;
            let seen = hits.lock().unwrap();
            assert!(
                seen.keys()
                    .all(|p| p.starts_with("/apis/postgresql.cnpg.io/v1/namespaces/shop/clusters")),
                "{seen:?}"
            );
            assert_eq!(seen.values().sum::<usize>(), 1);
            assert!(matches!(result, Err(Error::InvalidInput(_))), "{result:?}");
        }
    }

    const PARENT: &str = r#"{"apiVersion":"postgresql.cnpg.io/v1","kind":"ClusterList","metadata":{},"items":[{"apiVersion":"postgresql.cnpg.io/v1","kind":"Cluster","metadata":{"name":"orders","namespace":"shop","uid":"orders-uid"},"spec":{"backup":{"barmanObjectStore":{},"volumeSnapshot":{}},"plugins":[{"name":"barman-cloud.cloudnative-pg.io"}]}}]}"#;

    fn parent_read(
        request: &http::Request<kube::client::Body>,
    ) -> Option<http::Response<kube::client::Body>> {
        if request.method() != http::Method::GET {
            return None;
        }
        assert_eq!(
            request.uri().path(),
            "/apis/postgresql.cnpg.io/v1/namespaces/shop/clusters"
        );
        let query = request.uri().query().unwrap();
        assert!(
            query.contains("fieldSelector=metadata.name%3Dorders") && query.contains("limit=1"),
            "{query}"
        );
        Some(http::Response::new(kube::client::Body::from(
            PARENT.as_bytes().to_vec(),
        )))
    }

    /// Adding a timestamp may shorten the Backup name but never the reference to its parent.
    #[test]
    fn backup_input_accepts_a_shortened_label_for_a_long_cluster() {
        let parent = format!("new-{}", "a".repeat(59));
        let prefix = format!("new-{}", "a".repeat(40));
        let text = BACKUP
            .replace("orders-2026", &format!("{prefix}-2026"))
            .replace("name: orders}", &format!("name: {parent}}}"));
        let request = super::Backup::read(&text, Some("shop")).unwrap();
        assert_eq!(request.cluster, parent);
        assert_eq!(request.name, format!("{prefix}-20261221t123456789"));
        assert!(
            super::Backup::read(&BACKUP.replace("orders-2026", "ord-2026"), Some("shop")).is_err()
        );
    }

    /// The admitted body contains only the requested method and the selected plugin.
    #[test]
    fn backup_input_builds_the_three_configured_methods_and_refuses_a_sleeping_parent() {
        let doc = serde_json::from_str::<serde_json::Value>(PARENT).unwrap();
        for method in ["barmanObjectStore", "volumeSnapshot", "plugin"] {
            let mut input: serde_json::Value = serde_yaml::from_str(BACKUP).unwrap();
            input["spec"]["method"] = method.into();
            if method == "plugin" {
                input["spec"]["pluginConfiguration"] =
                    serde_json::json!({"name":"barman-cloud.cloudnative-pg.io"});
            }
            let request = super::Backup::read(&input.to_string(), Some("shop")).unwrap();
            assert_eq!(request.object(), input);
            let mut parent: kube::core::DynamicObject =
                serde_json::from_value(doc["items"][0].clone()).unwrap();
            assert!(request.available(&parent, "orders-uid"));
            if method == "plugin" {
                parent.data["spec"]["plugins"][0]["enabled"] = false.into();
                assert!(!request.available(&parent, "orders-uid"));
                parent.data["spec"]["plugins"][0]["enabled"] = true.into();
            }
            parent.data["status"] =
                serde_json::json!({"conditions":[{"type":"cnpg.io/hibernation","status":"True"}]});
            assert!(!request.available(&parent, "orders-uid"));
            parent.data["status"] = serde_json::json!({"phase":"Cluster is hibernated"});
            assert!(!request.available(&parent, "orders-uid"));
            parent.data["status"] = serde_json::Value::Null;
            parent.metadata.annotations =
                Some([("cnpg.io/hibernation".into(), "on".into())].into());
            assert!(!request.available(&parent, "orders-uid"));
        }
    }

    /// A failed preflight has not sent a Backup, even when the API did not answer.
    #[tokio::test]
    async fn backup_input_separates_unreadable_parent_from_a_lost_post() {
        for code in [403, 503] {
            let (state, hits) = connected(ServedIndex::default(), move |_, _| {
                failure(code, "Unavailable")
            })
            .await;
            let source = create_backup(open_session(&state));
            let error = super::apply_of(&state, BACKUP, Some("shop"), &source)
                .await
                .unwrap_err();
            assert_eq!(error.is_refusal(), code == 403);
            assert!(!error.is_unanswered());
            assert!(hits
                .lock()
                .unwrap()
                .keys()
                .all(|p| p.starts_with("/apis/postgresql.cnpg.io/v1/namespaces/shop/clusters")));
        }
    }

    /// Ending the session while checking the parent closes the gate before any POST.
    #[tokio::test]
    async fn backup_input_cannot_send_after_its_parent_read_loses_the_session() {
        let gate = tokio_util::sync::CancellationToken::new();
        let release = gate.clone();
        let (state, hits) = connected(ServedIndex::default(), move |_, _| {
            release.cancel();
            (200, PARENT.into())
        })
        .await;
        let source = create_backup(open_session(&state));
        state.sessions.get_mut("fake").unwrap().released = gate;
        let error = super::apply_of(&state, BACKUP, Some("shop"), &source)
            .await
            .unwrap_err();
        assert!(matches!(error, Error::NotConnected(_)));
        assert_eq!(hits.lock().unwrap().values().sum::<usize>(), 1);
    }

    /// Changing sessions while a Backup is being stored must not turn its acknowledgement into a retry.
    #[tokio::test(start_paused = true)]
    async fn a_late_backup_confirmation_belongs_to_the_original_session() {
        use http::{Request, Response};
        use kube::client::Body;
        use std::sync::Arc;
        let state = crate::state::AppState::new().unwrap();
        let source = create_backup(open_session(&state));
        let release = state.sessions.get("fake").unwrap().released.clone();
        let service = tower::service_fn(move |request: Request<Body>| {
            let release = release.clone();
            async move {
                if let Some(response) = parent_read(&request) {
                    return Ok(response);
                }
                let sent = crate::client::edits::same_reader(request)?;
                assert_eq!(sent.method(), http::Method::POST);
                assert_eq!(
                    sent.uri().path(),
                    "/apis/postgresql.cnpg.io/v1/namespaces/shop/backups"
                );
                release.cancel();
                tokio::time::sleep(crate::client::READ_DEADLINE / 2).await;
                Ok::<_,tower::BoxError>(Response::new(Body::from(
                    br#"{"apiVersion":"postgresql.cnpg.io/v1","kind":"Backup","metadata":{"name":"orders-20261221t123456789","namespace":"shop"}}"#.to_vec(),
                )))
            }
        });
        state
            .client_manager
            .install("fake", Arc::new(kube::Client::new(service, "shop")), None);
        state.set_current_context(Some("fake".into()));
        let yaml = BACKUP;
        let answer = super::apply_of(&state, yaml, Some("shop"), &source)
            .await
            .unwrap();
        assert_eq!(answer.documents[0].outcome, ApplyOutcome::Applied);
    }

    /// A retry must get `AlreadyExists` if the original object appeared in the meantime.
    #[tokio::test]
    async fn a_backup_create_cannot_replace_the_original_after_a_lost_reply() {
        use http::{Request, Response};
        use kube::client::Body;
        use std::sync::Arc;
        let state = crate::state::AppState::new().unwrap();
        let source = create_backup(open_session(&state));
        let service = tower::service_fn(move |request: Request<Body>| async move {
            if let Some(response) = parent_read(&request) {
                return Ok(response);
            }
            let request = crate::client::edits::same_reader(request)?;
            assert_eq!(request.method(), http::Method::POST);
            assert_eq!(
                request.uri().path(),
                "/apis/postgresql.cnpg.io/v1/namespaces/shop/backups"
            );
            let body = br#"{"status":"Failure","reason":"AlreadyExists","message":"Backup orders-20261221t123456789 already exists","code":409}"#;
            Ok::<_, tower::BoxError>(
                Response::builder()
                    .status(409)
                    .body(Body::from(body.to_vec()))
                    .unwrap(),
            )
        });
        state
            .client_manager
            .install("fake", Arc::new(kube::Client::new(service, "shop")), None);
        state.set_current_context(Some("fake".into()));
        let yaml = BACKUP;
        let answer = super::apply_of(&state, yaml, Some("shop"), &source)
            .await
            .unwrap();
        assert!(
            matches!(&answer.documents[0].outcome, ApplyOutcome::Refused {said,..} if said.contains("already exists")),
            "{answer:?}"
        );
    }

    /// Once the first patch has left, a replacement cannot prove it was refused or send the rest.
    #[tokio::test(start_paused = true)]
    async fn a_delayed_backup_losing_its_session_in_flight_has_an_unknown_result() {
        use http::{Request, Response};
        use kube::client::Body;
        use std::sync::Arc;
        let state = crate::state::AppState::new().unwrap();
        let entered = Arc::new(tokio::sync::Notify::new());
        let ready = entered.clone();
        let client = kube::Client::new(
            tower::service_fn(move |request: Request<Body>| {
                let request = crate::client::edits::same_reader(request).unwrap();
                assert_eq!(request.uri().path(), "/api/v1/namespaces/shop/configmaps/a");
                let started = ready.clone();
                async move {
                    started.notify_one();
                    std::future::pending::<
                        std::result::Result<Response<Body>, std::convert::Infallible>,
                    >()
                    .await
                }
            }),
            "shop",
        );
        state.client_manager.install("fake", Arc::new(client), None);
        state.set_current_context(Some("fake".into()));
        let old = open_session(&state);
        let source = operator_session(old.clone());
        let write = super::apply_of(&state, TWO_CONFIGMAPS, Some("shop"), &source);
        let change = async {
            entered.notified().await;
            assert_ne!(open_session(&state), old);
        };
        let started = tokio::time::Instant::now();
        let (answer, ()) = tokio::time::timeout(
            crate::client::READ_DEADLINE + Duration::from_secs(2),
            async { tokio::join!(write, change) },
        )
        .await
        .expect("a new session must release the old request");
        assert!(started.elapsed() >= crate::client::READ_DEADLINE);
        let answer = answer.unwrap();
        assert!(matches!(
            answer.documents[0].outcome,
            ApplyOutcome::Unanswered { .. }
        ));
        assert_eq!(answer.documents[1].outcome, ApplyOutcome::NotSent);
    }

    /// A renamed object and a refused sibling belong to their actual API groups, not the editor's opening key.
    #[tokio::test]
    async fn an_apply_names_the_exact_target_and_revision_of_each_write() {
        let (state, hits) = connected(ServedIndex::default(), |path, _| {
            if path == "/apis/apps/v1/namespaces/new/deployments/worker" {
                (200, r#"{"apiVersion":"apps/v1","kind":"Deployment","metadata":{"name":"worker","uid":"actual","generation":19}}"#.to_owned())
            } else {
                failure(403, "Forbidden")
            }
        }).await;
        let yaml = "apiVersion: apps/v1\nkind: Deployment\nmetadata: {namespace: new, name: worker, uid: old, generation: 1}\n---\napiVersion: other.test/v1\nkind: Deployment\nmetadata: {name: worker}\n---\napiVersion: v1\nkind: Node\nmetadata: {name: later}\n";
        let before = chrono::Utc::now().timestamp_millis();
        let reply = super::apply_of(
            &state,
            yaml,
            Some("shop"),
            &operator_session(open_session(&state)),
        )
        .await
        .unwrap();
        let after = chrono::Utc::now().timestamp_millis();
        let json = serde_json::to_value(&reply).unwrap();
        let rows = json["documents"].as_array().unwrap();
        assert_eq!(rows.len(), 3);
        assert_eq!(rows[0]["outcome"]["says"], "applied");
        assert_eq!(
            rows[0]["subject"],
            serde_json::json!({"group":"apps", "kind":"Deployment", "namespace":"new", "name":"worker"})
        );
        assert_eq!(rows[0]["revision"]["uid"], "actual");
        assert_eq!(rows[0]["revision"]["generation"], 19);
        let at = rows[0]["revision"]["requestedAt"].as_i64().unwrap();
        assert!((before..=after).contains(&at));
        assert_eq!(rows[1]["outcome"]["says"], "refused");
        assert_eq!(
            rows[1]["subject"],
            serde_json::json!({"group":"other.test","kind":"Deployment","namespace":"shop","name":"worker"})
        );
        assert!(rows[1]["revision"].is_null());
        assert_eq!(rows[2]["outcome"]["says"], "notSent");
        assert_eq!(
            rows[2]["subject"],
            serde_json::json!({"group":"","kind":"Node","namespace":null,"name":"later"})
        );
        assert!(rows[2]["revision"].is_null());
        assert_eq!(hits.lock().unwrap().len(), 2);
    }

    /// The editor's own metadata is never evidence of a stored revision.
    #[tokio::test]
    async fn an_apply_cannot_invent_a_missing_generation_or_uid() {
        let (state, _) = connected(ServedIndex::default(), |path, _| {
            let metadata = if path.ends_with("/missing") {
                serde_json::json!({"name":"missing","uid":"actual"})
            } else {
                serde_json::json!({"name":"empty","uid":"","generation":8})
            };
            (
                200,
                serde_json::json!({"apiVersion":"apps/v1","kind":"Deployment","metadata":metadata})
                    .to_string(),
            )
        })
        .await;
        let yaml = ["missing","empty"].map(|name| format!("apiVersion: apps/v1\nkind: Deployment\nmetadata: {{name: {name}, uid: user, generation: 5}}\n---\n")).concat();
        let reply = super::apply_of(
            &state,
            &yaml,
            Some("shop"),
            &operator_session(open_session(&state)),
        )
        .await
        .unwrap();
        assert_eq!(reply.documents.len(), 2);
        for d in &reply.documents {
            assert_eq!(d.outcome, ApplyOutcome::Applied);
            let row = serde_json::to_value(d).unwrap();
            assert!(row.get("revision").is_some_and(serde_json::Value::is_null));
        }
    }

    /// Three documents, the second refused: the early return dropped the
    /// first one's result, so nothing said it was already stored, and the
    /// third's fate went unstated. Fails if the first is not reported as
    /// applied, or the third is sent or left out.
    #[tokio::test]
    async fn a_refused_document_leaves_the_ones_before_it_applied_and_the_rest_unsent() {
        let config = |name: &str| {
            format!("apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: {name}\n---\n")
        };
        let path = |name: &str| format!("/api/v1/namespaces/shop/configmaps/{name}");
        let (state, hits) = connected(ServedIndex::default(), |path, _| {
            if path.ends_with("/configmaps/b") {
                failure(403, "Forbidden")
            } else {
                let stored = r#"{"apiVersion":"v1","kind":"ConfigMap","metadata":{"name":"x"}}"#;
                (200, stored.to_string())
            }
        })
        .await;

        let manifest = ["a", "b", "c"].map(config).concat();
        let applied = super::apply_of(
            &state,
            &manifest,
            Some("shop"),
            &operator_session(open_session(&state)),
        )
        .await
        .expect("the run is answered, document by document");

        let ids: Vec<&str> = applied.documents.iter().map(|d| d.id.as_str()).collect();
        assert_eq!(
            ids,
            ["configmap/shop a", "configmap/shop b", "configmap/shop c"]
        );
        assert_eq!(applied.documents[0].outcome, ApplyOutcome::Applied);
        assert!(matches!(
            &applied.documents[1].outcome,
            ApplyOutcome::Refused { code, .. } if code == "PERMISSION_DENIED"
        ));
        assert_eq!(applied.documents[2].outcome, ApplyOutcome::NotSent);
        let asked = hits.lock().unwrap();
        assert_eq!(asked.get(&path("a")), Some(&1));
        assert_eq!(asked.get(&path("c")), None, "sent after the refusal");
    }

    /// The client was read again for each document, after the wait for the
    /// one before: with the window on another cluster by then, the rest of
    /// the manifest was force-applied there. Fails if a later document asks
    /// any cluster but the one the first went to.
    #[tokio::test]
    async fn every_document_goes_to_the_cluster_the_first_did_though_the_window_moved_meanwhile() {
        use std::sync::{Arc, OnceLock};
        let window = Arc::new(OnceLock::new());
        let moved = window.clone();
        let (state, hits) = connected(ServedIndex::default(), move |path, _| {
            if path.ends_with("/configmaps/a") {
                let current: &Arc<parking_lot::RwLock<Option<String>>> =
                    moved.get().expect("the window");
                *current.write() = Some("elsewhere".to_string());
            }
            let stored = r#"{"apiVersion":"v1","kind":"ConfigMap","metadata":{"name":"x"}}"#;
            (200, stored.to_string())
        })
        .await;
        window.set(state.current_context.clone()).expect("unset");

        let manifest = ["a", "b"]
            .map(|name| {
                format!("apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: {name}\n---\n")
            })
            .concat();
        let applied = super::apply_of(
            &state,
            &manifest,
            Some("shop"),
            &operator_session(open_session(&state)),
        )
        .await
        .expect("both are answered by the cluster the apply began on");

        assert_eq!(applied.documents[1].outcome, ApplyOutcome::Applied);
        assert_eq!(
            hits.lock()
                .unwrap()
                .get("/api/v1/namespaces/shop/configmaps/b"),
            Some(&1)
        );
    }

    /// The YAML tab of every kind with a page of its own, the peek's YAML and
    /// the editor's buffer are this read. Found on a `ConfigMap` made with
    /// `kubectl apply`: the key withheld under `data`, and whole three lines
    /// lower in the annotation.
    #[tokio::test]
    async fn the_manifest_of_an_applied_configmap_carries_the_key_nowhere() {
        const KEY: &str = include_str!("../../../tests/fixtures/leaf.key.pem");
        let applied = serde_json::json!({ "kind": "ConfigMap", "data": { "server.key": KEY } });
        let stored = serde_json::json!({
            "apiVersion": "v1",
            "kind": "ConfigMap",
            "metadata": {
                "name": "nginx",
                "namespace": "team-a",
                "annotations": {
                    "kubectl.kubernetes.io/last-applied-configuration": applied.to_string(),
                },
            },
            "data": { "nginx.conf": "worker_processes 2;", "server.key": KEY },
        })
        .to_string();
        let (state, _) = connected(ServedIndex::default(), move |path, _| match path {
            "/api/v1/namespaces/team-a/configmaps/nginx" => (200, stored.clone()),
            _ => failure(404, "NotFound"),
        })
        .await;

        let yaml = super::manifest_of(
            &state,
            "ConfigMap",
            "v1",
            "nginx",
            Some("team-a".into()),
            None,
        )
        .await
        .expect("read");
        assert!(yaml.contains("nginx.conf: worker_processes 2;"), "{yaml}");
        assert!(yaml.contains("last-applied-configuration"), "{yaml}");
        assert!(!yaml.contains("PRIVATE KEY"), "{yaml}");
    }

    const TWO_CONFIGMAPS: &str = "apiVersion: v1\nkind: ConfigMap\nmetadata: {name: a}\n---\n\
        apiVersion: v1\nkind: ConfigMap\nmetadata: {name: b}\n---\n\
        apiVersion: v1\nkind: ConfigMap\nmetadata: {name: c}\n";

    /// A token that ran out between two documents failed the whole command:
    /// the editor said "Apply failed" and listed nothing, with the first
    /// document stored. Fails if the documents that went in are not listed
    /// beside the one the session ended on, or the rest are still sent.
    #[tokio::test]
    async fn an_apply_cut_by_the_session_ending_says_which_documents_went_in() {
        let (state, hits) = connected(ServedIndex::default(), |path, _| match path {
            "/api/v1/namespaces/shop/configmaps/a" => (
                200,
                r#"{"apiVersion":"v1","kind":"ConfigMap","metadata":{"name":"a"}}"#.to_string(),
            ),
            _ => failure(401, "Unauthorized"),
        })
        .await;

        let applied = super::apply_of(
            &state,
            TWO_CONFIGMAPS,
            Some("shop"),
            &operator_session(open_session(&state)),
        )
        .await
        .expect("an answer per document");

        let said: Vec<(&str, &ApplyOutcome)> = applied
            .documents
            .iter()
            .map(|doc| (doc.id.as_str(), &doc.outcome))
            .collect();
        assert_eq!(said[0], ("configmap/shop a", &ApplyOutcome::Applied));
        assert_eq!(said[1].0, "configmap/shop b");
        match said[1].1 {
            ApplyOutcome::Refused { code, said } => {
                assert_eq!(code, "CREDENTIALS_EXPIRED");
                assert!(
                    !said.contains("CREDENTIALS_EXPIRED"),
                    "a wire marker: {said}"
                );
            }
            other => panic!("the session ended on it: {other:?}"),
        }
        assert_eq!(said[2], ("configmap/shop c", &ApplyOutcome::NotSent));
        let sent = |name: &str| {
            let path = format!("/api/v1/namespaces/shop/configmaps/{name}");
            hits.lock().unwrap().get(path.as_str()).copied()
        };
        assert_eq!((sent("b"), sent("c")), (Some(1), None));
    }

    /// The cost of the one above: with nothing stored, the session ending
    /// is still the command failing, which is what puts the sign-in screen up.
    #[tokio::test]
    async fn an_apply_the_session_ended_before_fails_as_the_session_ending() {
        let (state, _) =
            connected(ServedIndex::default(), |_, _| failure(401, "Unauthorized")).await;

        let failed = super::apply_of(
            &state,
            TWO_CONFIGMAPS,
            Some("shop"),
            &operator_session(open_session(&state)),
        )
        .await;

        assert!(
            matches!(failed, Err(Error::CredentialsExpired(_))),
            "{failed:?}"
        );
    }

    /// Would keep the YAML tab of a route read at a version the cluster
    /// stopped serving on "not found" until discovery aged out, while the
    /// Overview beside it recovered on its next poll: its get was the one
    /// request on a Gateway API kind no test went through.
    #[tokio::test]
    async fn a_404_on_a_gateway_kind_sends_discovery_back() {
        let served = ServedIndex::aged(
            Duration::from_mins(1),
            Duration::from_mins(2),
            Duration::from_millis(100),
        );
        let (state, hits) = connected(served, |path, _| match path {
            "/apis" => (200, groups("v1", &["v1"])),
            "/apis/gateway.networking.k8s.io/v1" => {
                (200, resources("v1", &[("httproutes", "HTTPRoute", true)]))
            }
            _ => failure(404, "NotFound"),
        })
        .await;
        let asked = || hits.lock().unwrap().get("/apis").copied();
        let yaml = || {
            super::manifest_of(
                &state,
                "HTTPRoute",
                "gateway.networking.k8s.io/v1",
                "gone",
                Some("default".to_string()),
                None,
            )
        };

        assert!(yaml().await.is_err());
        tokio::time::sleep(Duration::from_millis(150)).await;
        assert!(yaml().await.is_err());
        assert_eq!(asked(), Some(1));
        assert!(yaml().await.is_err());
        assert_eq!(asked(), Some(2), "the YAML tab's 404 sent discovery back");
    }

    /// Would ask for a route at the registry's `v1`, which a pre-graduation
    /// bundle does not serve, whenever discovery failed, and hand the reader
    /// that version's 404 in place of the failure that actually happened.
    #[tokio::test]
    async fn a_gateway_kind_is_not_read_at_a_version_discovery_never_gave() {
        let (state, hits) = connected(ServedIndex::default(), |path, _| match path {
            "/apis" => failure(503, "ServiceUnavailable"),
            _ => failure(404, "NotFound"),
        })
        .await;

        let answer = super::manifest_of(
            &state,
            "TCPRoute",
            "gateway.networking.k8s.io/v1",
            "db",
            Some("default".to_string()),
            None,
        )
        .await;

        let guessed = "/apis/gateway.networking.k8s.io/v1/namespaces/default/tcproutes/db";
        assert_eq!(hits.lock().unwrap().get(guessed), None, "asked at a guess");
        match answer {
            Err(crate::error::Error::KubeApi(kube::Error::Api(status))) => {
                assert_eq!(status.code, 503, "the discovery failure, not a 404");
            }
            other => panic!("the discovery failure, not {other:?}"),
        }
    }
}
