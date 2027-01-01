//! Native helm-secret reads — list / detail / history. Helm 3 stores
//! each release as a Kubernetes Secret with `owner=helm` label and a
//! gzipped+base64'd JSON `release` blob inside `data`. Reading them
//! directly from the API server avoids the helm CLI dependency for
//! the read-only paths.

use crate::commands::helpers::{across, api_in, ResourceContext, Scoped};
use crate::error::{Error, PluginError, Result};
use crate::state::AppState;
use futures::StreamExt;
use k8s_openapi::api::core::v1::Secret;
use kube::api::ListParams;
use kube::Api;
use std::collections::HashMap;
use tauri::State;

use super::types::{HelmRelease, HelmReleaseDetail, HelmRevision, HelmSecretRelease};

/// Why a release secret would not decode, in the decoder's own words.
///
/// A plain `String`, not an `Error`: every caller either carries it as a fact
/// about one release — a row that says what it could not read — or wraps it
/// once. Returning an `Error` here meant the callers wrapped an already
/// formatted error, and the reader got `Plugin error: Plugin execution
/// failed:` twice in one sentence.
fn decode_helm_release(data: &[u8]) -> std::result::Result<HelmSecretRelease, String> {
    let json = crate::resources::stored_release_json(data)?;
    serde_json::from_slice(&json).map_err(|e| e.to_string())
}

/// The release a secret holds, or why it could not be read out of it. The one
/// way in, so a secret that will not read is an answer and never a skip.
fn release_in(secret: &Secret) -> std::result::Result<HelmSecretRelease, String> {
    let data = secret.data.as_ref().and_then(|data| data.get("release"));
    decode_helm_release(&data.ok_or("the secret has no `release` data")?.0)
}

/// The revision a release secret is labelled with, readable or not.
fn labelled_revision(secret: &Secret) -> i32 {
    let labels = secret.metadata.labels.as_ref();
    labels
        .and_then(|labels| labels.get("version"))
        .and_then(|v| v.parse().ok())
        .unwrap_or(0)
}

/// The newest revision of a release, as the metadata list named it.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Winner {
    namespace: String,
    secret: String,
    release: String,
    revision: i32,
}

/// The newest revision of each release, picked from metadata alone.
///
/// Helm labels every release Secret with `name` and `version`, so the
/// winners are known before a single payload is transferred — and the
/// payloads are the whole cost: each revision carries the release's full
/// gzipped chart, so listing them whole transfers a history of blobs to
/// throw all but one of each away. Versions compare as numbers, because
/// `"10"` loses to `"9"` as a string.
fn latest_release_secrets<'a>(
    entries: impl Iterator<
        Item = (
            &'a str,
            &'a str,
            Option<&'a std::collections::BTreeMap<String, String>>,
        ),
    >,
) -> Vec<Winner> {
    let mut best: HashMap<(String, String), Winner> = HashMap::new();
    for (namespace, secret_name, labels) in entries {
        let Some(labels) = labels else { continue };
        let Some(release) = labels.get("name") else {
            continue;
        };
        let revision = labels
            .get("version")
            .and_then(|v| v.parse::<i32>().ok())
            .unwrap_or(0);
        let key = (namespace.to_string(), release.clone());
        if best.get(&key).is_some_and(|seen| seen.revision >= revision) {
            continue;
        }
        let winner = Winner {
            namespace: namespace.to_string(),
            secret: secret_name.to_string(),
            release: release.clone(),
            revision,
        };
        best.insert(key, winner);
    }
    best.into_values().collect()
}

/// The Helm page's read: the latest revision of every release in the scope,
/// from the release secrets themselves, one LIST per namespace.
#[tauri::command]
pub async fn list_helm_releases_in(
    scope: Option<Vec<String>>,
    state: State<'_, AppState>,
) -> Result<Scoped<HelmRelease>> {
    let client = (*state.current_client()?).clone();
    crate::client::clock::timed(
        &state.perf,
        "listHelmReleasesIn",
        across(scope, |reach| releases_in(client.clone(), reach)),
    )
    .await
}

async fn releases_in(client: kube::Client, reach: Option<String>) -> Result<Vec<HelmRelease>> {
    let secrets: Api<Secret> = api_in(&client, reach.as_deref());

    // Metadata first, payloads for the winners only: this list used to
    // fetch every revision of every release whole — on the reported
    // cluster half the transfer was superseded blobs decoded and thrown
    // away, and the page took seven seconds to say five names.
    let lp = ListParams::default().labels("owner=helm");
    let metas = secrets.list_metadata(&lp).await?;
    let winners = latest_release_secrets(metas.items.iter().filter_map(|meta| {
        Some((
            meta.metadata.namespace.as_deref()?,
            meta.metadata.name.as_deref()?,
            meta.metadata.labels.as_ref(),
        ))
    }));

    let fetched = futures::stream::iter(winners)
        .map(|winner| {
            let client = client.clone();
            async move {
                let got = Api::<Secret>::namespaced(client, &winner.namespace)
                    .get(&winner.secret)
                    .await;
                (winner, got)
            }
        })
        .buffer_unordered(6)
        .collect::<Vec<_>>()
        .await;

    let mut releases = Vec::with_capacity(fetched.len());
    for (winner, got) in fetched {
        let read = match got {
            Ok(secret) => release_in(&secret),
            // Deleted between the metadata list and the get: a release that
            // changed under us. Any other failure is a release the list named
            // and this read did not reach, which is a row saying so.
            Err(kube::Error::Api(status)) if status.code == 404 => continue,
            Err(error) => match Error::from(error) {
                expired @ Error::CredentialsExpired(_) => return Err(expired),
                other => Err(other.to_string()),
            },
        };
        releases.push(row_of(winner, read));
    }
    releases.sort_by(|a, b| (&a.namespace, &a.name).cmp(&(&b.namespace, &b.name)));

    Ok(releases)
}

/// One row for one release the list named: what was read, or the release by
/// its labels with why it was not.
fn row_of(winner: Winner, read: std::result::Result<HelmSecretRelease, String>) -> HelmRelease {
    let blank = HelmRelease {
        name: winner.release,
        namespace: winner.namespace,
        revision: winner.revision,
        status: String::new(),
        chart: String::new(),
        app_version: None,
        updated: String::new(),
        source: "native".to_string(),
        suspended: None,
        source_ref: None,
        unreadable: None,
    };
    match read {
        Ok(release) => HelmRelease {
            name: release.name,
            namespace: release.namespace,
            revision: release.version,
            status: release.info.status,
            chart: format!(
                "{}-{}",
                release.chart.metadata.name, release.chart.metadata.version
            ),
            app_version: release.chart.metadata.app_version,
            updated: release.info.last_deployed.unwrap_or_default(),
            ..blank
        },
        Err(why) => {
            tracing::warn!("Helm release {} was not read: {why}", blank.name);
            HelmRelease {
                unreadable: Some(why),
                ..blank
            }
        }
    }
}

/// One revision of a release, as the metadata of its Secret names it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReleaseRevision {
    pub namespace: String,
    pub release: String,
    pub secret: String,
    /// The Secret's `resourceVersion`: it moves when the Secret is rewritten.
    pub version: String,
    pub revision: i32,
    pub status: String,
}

/// One object a release's stored manifest names.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReleaseObject {
    pub api: String,
    pub kind: String,
    pub name: String,
}

/// The revision of each release that `helm upgrade` diffs the next one
/// against: the last where it is deployed, else the newest deployed, else
/// the last where it failed or was superseded (helm `pkg/action/upgrade.go`,
/// the same in Helm 3 and 4). A release with none of those has nothing an
/// upgrade would build from.
#[must_use]
pub fn upgraded_from(revisions: Vec<ReleaseRevision>) -> Vec<ReleaseRevision> {
    let mut releases: HashMap<(String, String), Vec<ReleaseRevision>> = HashMap::new();
    for revision in revisions {
        releases
            .entry((revision.namespace.clone(), revision.release.clone()))
            .or_default()
            .push(revision);
    }
    let mut picked: Vec<ReleaseRevision> = releases
        .into_values()
        .filter_map(|mut history| {
            history.sort_by_key(|revision| revision.revision);
            let last = history.last()?;
            if last.status == "deployed" {
                return Some(last.clone());
            }
            let deployed = history.iter().rev().find(|r| r.status == "deployed");
            deployed
                .or_else(|| {
                    ["failed", "superseded"]
                        .contains(&last.status.as_str())
                        .then_some(last)
                })
                .cloned()
        })
        .collect();
    picked.sort_by(|a, b| (&a.namespace, &a.release).cmp(&(&b.namespace, &b.release)));
    picked
}

/// Every release in `reach` at the revision an upgrade builds from, from
/// the Secrets' metadata alone.
///
/// # Errors
///
/// The list was refused or failed.
pub async fn upgraded_from_in(
    client: &kube::Client,
    reach: Option<&str>,
) -> Result<Vec<ReleaseRevision>> {
    let secrets: Api<Secret> = api_in(client, reach);
    let metas = secrets
        .list_metadata(&ListParams::default().labels("owner=helm"))
        .await?;
    let revisions = metas.items.into_iter().filter_map(|meta| {
        let labels = meta.metadata.labels.as_ref()?;
        Some(ReleaseRevision {
            namespace: meta.metadata.namespace.clone()?,
            release: labels.get("name")?.clone(),
            secret: meta.metadata.name.clone()?,
            version: meta.metadata.resource_version.clone().unwrap_or_default(),
            revision: labels.get("version")?.parse().ok()?,
            status: labels.get("status").cloned().unwrap_or_default(),
        })
    });
    Ok(upgraded_from(revisions.collect()))
}

/// What a decoded release's manifest names, read through the rule that
/// withholds a key, or the YAML parser's words where a document would not
/// read. A `List` names its items.
fn objects_of(release: &HelmSecretRelease) -> std::result::Result<Vec<ReleaseObject>, String> {
    fn named(value: &serde_json::Value, into: &mut Vec<ReleaseObject>) {
        let text = |key: &str| value.get(key).and_then(serde_json::Value::as_str);
        if let Some(items) = value.get("items").and_then(serde_json::Value::as_array) {
            for item in items {
                named(item, into);
            }
            return;
        }
        if let (Some(api), Some(kind)) = (text("apiVersion"), text("kind")) {
            let name = value
                .pointer("/metadata/name")
                .and_then(serde_json::Value::as_str)
                .unwrap_or_default();
            into.push(ReleaseObject {
                api: api.to_string(),
                kind: kind.to_string(),
                name: name.to_string(),
            });
        }
    }
    let shown = release.shown();
    let mut objects = Vec::new();
    for document in crate::resources::manifest_documents(&shown.manifest) {
        if document.body.trim().is_empty() {
            continue;
        }
        let value: serde_json::Value =
            serde_yaml::from_str(document.body).map_err(|e| e.to_string())?;
        named(&value, &mut objects);
    }
    Ok(objects)
}

/// The objects one release Secret's manifest names; `None` where the
/// Secret is gone, and the decoder's words where it would not read.
///
/// # Errors
///
/// The read was refused or failed.
pub async fn release_objects(
    client: &kube::Client,
    namespace: &str,
    secret: &str,
) -> Result<Option<std::result::Result<Vec<ReleaseObject>, String>>> {
    let got = Api::<Secret>::namespaced(client.clone(), namespace)
        .get_opt(secret)
        .await?;
    Ok(got.map(|secret| release_in(&secret).and_then(|release| objects_of(&release))))
}

#[cfg(test)]
mod tests {
    /// Vendor, release name, and the labels that vendor stamped on it.
    type LabelledRelease<'a> = (&'a str, &'a str, Option<&'a BTreeMap<String, String>>);

    use super::*;
    use base64::{engine::general_purpose::STANDARD, Engine};
    use std::collections::BTreeMap;

    fn labels(name: &str, version: &str) -> BTreeMap<String, String> {
        BTreeMap::from([
            ("owner".to_string(), "helm".to_string()),
            ("name".to_string(), name.to_string()),
            ("version".to_string(), version.to_string()),
        ])
    }

    /// A cluster answering each path with one status and body.
    fn cluster(answers: Vec<(&'static str, u16, serde_json::Value)>) -> kube::Client {
        let service = tower::service_fn(move |request: http::Request<kube::client::Body>| {
            let (_, status, body) = answers
                .iter()
                .find(|(path, ..)| *path == request.uri().path())
                .unwrap_or_else(|| panic!("unexpected read of {}", request.uri()))
                .clone();
            async move {
                Ok::<_, std::convert::Infallible>(
                    http::Response::builder()
                        .status(status)
                        .body(kube::client::Body::from(body.to_string().into_bytes()))
                        .unwrap(),
                )
            }
        });
        kube::Client::new(service, "default")
    }

    fn says(code: u16, reason: &str) -> serde_json::Value {
        serde_json::json!({
            "kind": "Status", "apiVersion": "v1", "metadata": {}, "status": "Failure",
            "message": format!("secrets is {reason}"), "reason": reason, "code": code,
        })
    }

    fn secret_name(release: &str, revision: i32) -> String {
        format!("sh.helm.release.v1.{release}.v{revision}")
    }

    /// The release secret Helm writes for one revision, payload and labels.
    fn stored(release: &str, revision: i32) -> serde_json::Value {
        let payload = serde_json::json!({
            "name": release, "namespace": "shop", "version": revision,
            "info": { "status": "deployed" },
            "chart": { "metadata": { "name": release, "version": "1.0.0" } },
        });
        serde_json::json!({
            "apiVersion": "v1", "kind": "Secret",
            "metadata": {
                "name": secret_name(release, revision), "namespace": "shop",
                "labels": labels(release, &revision.to_string()),
            },
            "data": { "release": STANDARD.encode(STANDARD.encode(payload.to_string())) },
        })
    }

    /// What the metadata list says of the same secrets.
    fn listed(releases: &[(&str, i32)]) -> serde_json::Value {
        let items: Vec<_> = releases
            .iter()
            .map(|(release, revision)| serde_json::json!({ "metadata": stored(release, *revision)["metadata"] }))
            .collect();
        serde_json::json!({
            "kind": "PartialObjectMetadataList", "apiVersion": "meta.k8s.io/v1",
            "metadata": {}, "items": items,
        })
    }

    /// A role that may list secrets and not get them, a timeout, a reset: the
    /// release was dropped with a log line, and with every get failing the
    /// page said the cluster has 0 releases. Only a 404 is a release gone.
    #[tokio::test]
    async fn a_release_whose_secret_could_not_be_fetched_is_a_row_saying_so() {
        let client = cluster(vec![
            (
                "/api/v1/secrets",
                200,
                listed(&[("api", 1), ("web", 3), ("gone", 2)]),
            ),
            (
                "/api/v1/namespaces/shop/secrets/sh.helm.release.v1.api.v1",
                200,
                stored("api", 1),
            ),
            (
                "/api/v1/namespaces/shop/secrets/sh.helm.release.v1.web.v3",
                403,
                says(403, "Forbidden"),
            ),
            (
                "/api/v1/namespaces/shop/secrets/sh.helm.release.v1.gone.v2",
                404,
                says(404, "NotFound"),
            ),
        ]);

        let rows = releases_in(client, None).await.expect("the list was read");

        let seen: Vec<_> = rows
            .iter()
            .map(|row| (row.name.as_str(), row.revision, row.unreadable.is_some()))
            .collect();
        assert_eq!(seen, [("api", 1, false), ("web", 3, true)]);
        let why = rows[1].unreadable.as_deref().expect("why");
        assert!(why.contains("secrets is Forbidden"), "{why}");
    }

    /// A 401 is about the session, not one release. As a row it would sit in
    /// a tooltip, and nothing would notice the session had expired.
    #[tokio::test]
    async fn an_expired_session_fails_the_read_instead_of_marking_a_row() {
        let client = cluster(vec![
            ("/api/v1/secrets", 200, listed(&[("web", 3)])),
            (
                "/api/v1/namespaces/shop/secrets/sh.helm.release.v1.web.v3",
                401,
                says(401, "Unauthorized"),
            ),
        ]);

        let failed = releases_in(client, None).await.expect_err("expired");

        assert!(matches!(failed, Error::CredentialsExpired(_)), "{failed}");
    }

    /// A revision that would not read was left out of the history: with a
    /// hole in it the history read as whole, and with nothing readable the
    /// page said Helm keeps none for the release.
    #[test]
    fn a_revision_that_will_not_read_stays_in_the_history_saying_so() {
        let secret = |revision| -> Secret {
            serde_json::from_value(stored("web", revision)).expect("a secret")
        };
        let mut garbled = secret(2);
        let payload = k8s_openapi::ByteString(b"not a release".to_vec());
        garbled.data = Some(BTreeMap::from([("release".to_string(), payload)]));
        let mut hollow = secret(3);
        hollow.data = None;

        let history = revisions_of([secret(1), garbled, hollow]);

        let seen: Vec<_> = history
            .iter()
            .map(|entry| (entry.revision, entry.unreadable.is_some()))
            .collect();
        assert_eq!(seen, [(3, true), (2, true), (1, false)]);
    }

    /// An older revision decoding is not an answer about a newer one that
    /// does not. The list row says revision 5 could not be read; opening it
    /// used to render revision 4's values and manifest as the release.
    #[test]
    fn refuses_a_stale_revision_when_the_newest_one_will_not_decode() {
        // Opening the row asks for the release, not a revision.
        assert!(shadows_the_answer(None, 4, 5));
        assert!(!shadows_the_answer(None, 5, 4));
        // Asked for one revision, only that revision shadows the answer.
        assert!(shadows_the_answer(Some(4), 5, 4));
        assert!(!shadows_the_answer(Some(5), 4, 3));
    }

    /// The reported release: one Secret template, the key given with
    /// `--set`, notes that print it. Its Values and Manifest tabs drew the
    /// key in full. Fails if anything a Helm read hands out carries it, as
    /// text or base64, or if the page is not told what was left out where.
    #[test]
    fn a_release_is_handed_out_with_its_private_key_withheld_and_named() {
        use crate::resources::{ReleaseWithheld, WithheldDocument, WithheldPart, WITHHELD_MARKER};
        const KEY: &str = include_str!("../../../tests/fixtures/leaf.key.pem");
        let manifest = format!(
            "---\n# Source: keys/templates/secret.yaml\napiVersion: v1\nkind: Secret\n\
             metadata: {{name: web-key}}\nstringData:\n  tls.key: {}\n  password: \"hunter2\"\n\
             ---\n# Source: keys/templates/encoded.yaml\napiVersion: v1\nkind: Secret\n\
             metadata:\n  name: web-encoded\ndata:\n  blob: {}\n",
            serde_json::to_string(KEY).expect("a string"),
            STANDARD.encode(KEY),
        );
        let mut secret = stored("web", 1);
        let payload = serde_json::json!({
            "name": "web", "namespace": "shop", "version": 1,
            "info": {
                "status": "deployed", "description": "Install complete",
                "notes": format!("The key in use:\n{KEY}"),
            },
            "chart": { "metadata": { "name": "keys", "version": "0.1.0" } },
            "config": { "password": "hunter2", "privateKey": KEY },
            "manifest": manifest,
        });
        secret["data"]["release"] = STANDARD.encode(STANDARD.encode(payload.to_string())).into();
        let secret: Secret = serde_json::from_value(secret).expect("a secret");
        let winner = Winner {
            namespace: "shop".to_string(),
            secret: secret_name("web", 1),
            release: "web".to_string(),
            revision: 1,
        };

        let detail = detail_of(release_in(&secret).expect("decodes"));
        let row = row_of(winner, release_in(&secret));
        let history = revisions_of([secret]);

        let handed = serde_json::json!([detail, row, history]).to_string();
        assert!(handed.contains("Install complete") && handed.contains("hunter2"));
        assert!(!handed.contains("PRIVATE KEY"), "{handed}");
        assert!(!handed.contains(&STANDARD.encode(KEY)[..64]), "{handed}");
        assert_eq!(detail.values["privateKey"], WITHHELD_MARKER);
        assert_eq!(detail.notes.as_deref(), Some(WITHHELD_MARKER));
        let document = |position, template: &str, name: &str, key: &str| WithheldDocument {
            position,
            source: Some(format!("keys/templates/{template}")),
            kind: Some("Secret".to_string()),
            name: Some(name.to_string()),
            what: WithheldPart::Keys {
                keys: vec![key.to_string()],
            },
        };
        assert_eq!(
            detail.withheld,
            ReleaseWithheld {
                values: vec!["privateKey".to_string()],
                manifest: vec![
                    document(1, "secret.yaml", "web-key", "tls.key"),
                    document(2, "encoded.yaml", "web-encoded", "blob"),
                ],
                notes: true,
            }
        );
    }

    /// A failed upgrade's one line is Helm's error, and Helm's error quotes
    /// the template it could not apply. Fails if the line leaves the detail
    /// or a history row with a key in it, or an ordinary line does not.
    #[test]
    fn a_releases_description_is_handed_out_without_a_key_it_quotes() {
        use crate::resources::WITHHELD_MARKER;
        const KEY: &str = include_str!("../../../tests/fixtures/leaf.key.pem");
        let with = |description: &str| {
            let mut secret = stored("web", 1);
            let payload = serde_json::json!({
                "name": "web", "namespace": "shop", "version": 1,
                "info": { "status": "failed", "description": description },
                "chart": { "metadata": { "name": "keys", "version": "0.1.0" } },
            });
            secret["data"]["release"] =
                STANDARD.encode(STANDARD.encode(payload.to_string())).into();
            serde_json::from_value::<Secret>(secret).expect("a secret")
        };
        let said = |secret: Secret| {
            let detail = detail_of(release_in(&secret).expect("decodes"));
            let history = revisions_of([secret]);
            (detail.description, history[0].description.clone())
        };

        let quoted = with(&format!(
            "Upgrade \"web\" failed: cannot patch \"web-key\": {KEY}"
        ));
        let marker = Some(WITHHELD_MARKER.to_string());
        assert_eq!(said(quoted), (marker.clone(), marker));
        let plain = Some("Install complete".to_string());
        assert_eq!(said(with("Install complete")), (plain.clone(), plain));
    }

    fn keda_release_detail(manifest: &str, config: serde_json::Value) -> HelmReleaseDetail {
        let payload = serde_json::json!({
            "name":"shop","namespace":"default","version":1,"chart":{"metadata":{"name":"shop","version":"1"}},
            "info":{"status":"deployed"},"manifest":manifest,"config":config
        });
        let encoded = STANDARD.encode(payload.to_string());
        detail_of(decode_helm_release(encoded.as_bytes()).unwrap())
    }

    /// The same chart value can be used by a Deployment before or after its scaler.
    #[test]
    fn keda_inputs_cannot_escape_through_a_second_helm_document() {
        let provider = "---\n# Source: shop/scale.yaml\napiVersion: keda.sh/v1alpha1\nkind: ScaledObject\nmetadata: {name: orders, annotations: {copy: test-provider-value}}\nspec:\n  triggers:\n  - type: redis\n    metadata: {password: test-provider-value}\n";
        let deployment = "---\n# Source: shop/work.yaml\napiVersion: apps/v1\nkind: Deployment\nmetadata: {name: shop}\nspec:\n  template:\n    spec:\n      containers:\n      - name: worker\n        env: [{name: DB, value: 'use test-provider-value'}]\n";
        let clean = "---\n# Source: shop/clean.yaml\napiVersion: v1\nkind: ConfigMap\nmetadata: {name: clean}\ndata: {note: public} # keep as rendered\n";
        for pair in [[provider, deployment], [deployment, provider]] {
            let manifest = [pair[0], pair[1], clean].concat();
            let detail = keda_release_detail(&manifest, serde_json::Value::Null);
            assert!(!serde_json::to_string(&detail)
                .unwrap()
                .contains("test-provider-value"));
            assert!(detail.manifest.ends_with(clean));
            assert!(detail.manifest.contains("# Source: shop/work.yaml"));
            assert!(detail.manifest.contains("name: worker"));
            let documents = &detail.withheld.manifest;
            assert_eq!(documents.len(), 2);
            assert_eq!(documents[0].position, 1);
            assert_eq!(documents[1].position, 2);
            assert!(documents.iter().any(|d| d.name.as_deref() == Some("shop")));
        }
    }

    /// An encoded values file may be the only typed copy on the entire release.
    #[test]
    fn keda_encoded_sources_protect_other_documents_notes_history_and_values() {
        let file = STANDARD.encode(
            "keda:\n  triggers:\n  - type: redis\n    metadata: {password: test-provider-value}\n",
        );
        let other = "---\napiVersion: apps/v1\nkind: Deployment\nmetadata: {name: shop}\nspec:\n  template:\n    spec:\n      containers: [{name: app, env: [{name: DB, value: test-provider-value}]}]\n";
        for (kind, field) in [("ConfigMap", "binaryData"), ("Secret", "data")] {
            let source = format!("---\napiVersion: v1\nkind: {kind}\nmetadata: {{name: settings}}\n{field}: {{values.yaml: {file}}}\n");
            for manifest in [[&source, other].concat(), [other, &source].concat()] {
                let payload = serde_json::json!({
                    "name":"shop","namespace":"default","version":1,"chart":{"metadata":{"name":"shop","version":"1"}},
                    "info":{"status":"deployed","notes":"Using test-provider-value","description":"Failed test-provider-value"},
                    "manifest":manifest,"config":{"backend":{"password":"test-provider-value","keep":"ordinary"}}
                });
                let release =
                    decode_helm_release(STANDARD.encode(payload.to_string()).as_bytes()).unwrap();
                let description = release.description();
                let detail = detail_of(release);
                assert_eq!(detail.values["backend"]["keep"], "ordinary");
                assert_eq!(detail.withheld.manifest.len(), 2, "{kind}");
                assert_eq!(
                    description.as_deref(),
                    Some(crate::resources::WITHHELD_MARKER)
                );
                let rendered = serde_json::to_string(&detail).unwrap();
                assert!(!rendered.contains("test-provider-value"));
                assert!(!rendered.contains(&file));
            }
        }
    }

    /// Secret data is still a copy of the input when a chart uses b64enc.
    #[test]
    fn keda_inputs_in_an_unrendered_trigger_are_masked_in_both_secret_maps() {
        let encoded = STANDARD.encode("test-provider-value");
        let text=format!("---\n# Source: shop/secret.yaml\napiVersion: v1\nkind: Secret\nmetadata: {{name: db}}\ndata:\n  password: {encoded}\nstringData:\n  other: test-provider-value\n  public: allowed\n");
        let config = serde_json::json!({"keda":{"enabled":false,"triggers":[{"type":"redis","metadata":{"password":"test-provider-value"}}]}});
        let detail = keda_release_detail(&text, config);
        assert!(!detail.manifest.contains(&encoded));
        assert!(!detail.manifest.contains("test-provider-value"));
        assert!(detail.manifest.contains("public: allowed"));
        assert_eq!(detail.withheld.manifest.len(), 1);
    }

    /// Built-in controls must not make every image, source path or boolean in another file a secret.
    #[test]
    fn keda_standard_vhost_and_queue_flags_leave_the_neighbouring_deployment_intact() {
        let scaler = "---\napiVersion: keda.sh/v1alpha1\nkind: ScaledObject\nmetadata: {name: worker, annotations: {autoscaling.keda.sh/paused: 'false'}}\nspec:\n  triggers:\n  - type: rabbitmq\n    metadata: {vhostName: '/'}\n  - type: aws-sqs-queue\n    metadata: {scaleOnInFlight: 'false', scaleOnDelayed: 'true'}\n";
        let clean = "---\n# Source: shop/templates/deployment.yaml\napiVersion: apps/v1\nkind: Deployment\nmetadata: {name: worker}\nspec:\n  template:\n    spec:\n      automountServiceAccountToken: false\n      containers: [{name: worker, image: registry/team/shop, stdin: true}]\n";
        let detail = keda_release_detail(&[scaler, clean].concat(), serde_json::Value::Null);
        assert!(detail.manifest.ends_with(clean));
        assert_eq!(detail.withheld.manifest.len(), 1);
        assert_eq!(
            detail.withheld.manifest[0].kind.as_deref(),
            Some("ScaledObject")
        );
    }

    /// Cron replicas, query targets and scaler flags are common version and workload values.
    #[test]
    fn keda_builtin_scaler_settings_cannot_blank_a_deployment_or_a_release_revision() {
        let clean = "---\n# Source: shop/deployment.yaml\napiVersion: apps/v1\nkind: Deployment\nmetadata: {name: worker}\nspec: {replicas: 1, paused: false}\n";
        for (scaler, controls) in [
            (
                "cron",
                "timezone: UTC, start: '0 8 * * *', end: '0 18 * * *', desiredReplicas: '1'",
            ),
            ("mysql", "queryValue: '1'"),
            ("postgresql", "targetQueryValue: '1'"),
            ("metrics-api", "targetValue: '1'"),
            (
                "aws-cloudwatch",
                "targetMetricValue: '1', minMetricValue: '1'",
            ),
            ("prometheus", "ignoreNullValues: 'false'"),
            ("rabbitmq", "useRegex: 'false'"),
        ] {
            let manifest = format!("apiVersion: keda.sh/v1alpha1\nkind: ScaledObject\nmetadata: {{name: autoscaler}}\nspec:\n  triggers:\n  - type: {scaler}\n    metadata: {{{controls}}}\n{clean}");
            let detail =
                keda_release_detail(&manifest, serde_json::json!({"revision":1,"paused":false}));
            assert!(detail.manifest.ends_with(clean), "{scaler}");
            assert_eq!(detail.values["revision"], 1, "{scaler}");
            assert_eq!(detail.values["paused"], false, "{scaler}");
            let mut note = "Rollback to 1".to_string();
            assert!(
                !crate::resources::KedaInputs::from_manifest(&manifest).text(&mut note),
                "{scaler}"
            );
        }
    }

    /// A template may encode a literal for a Deployment instead of writing to a Secret.
    #[test]
    fn keda_chart_inputs_encoded_as_an_env_value_are_still_private() {
        let encoded = STANDARD.encode("test-provider-value");
        let manifest = format!("apiVersion: apps/v1\nkind: Deployment\nmetadata: {{name: worker}}\nspec:\n  template:\n    spec:\n      containers:\n      - name: app\n        env: [{{name: DB, value: '{encoded}'}}, {{name: HEADER, value: 'Basic {encoded}'}}]\n");
        let config = serde_json::json!({"keda":{"triggers":[{"type":"redis","metadata":{"password":"test-provider-value"}}]}});
        let detail = keda_release_detail(&manifest, config);
        assert!(!detail.manifest.contains(&encoded));
        assert!(detail.manifest.contains("HEADER"));
        assert_eq!(detail.withheld.manifest.len(), 1);
    }

    /// Basic encodes the user and password together, which changes the password's Base64 alignment.
    #[test]
    fn keda_credentials_in_encoded_connections_are_withheld_on_every_helm_surface() {
        let encoded = STANDARD.encode("user:test-provider-value");
        let url = STANDARD.encode("redis://owner:test-provider-value@cache:6379");
        let manifest = format!("apiVersion: apps/v1\nkind: Deployment\nmetadata: {{name: worker}}\nspec:\n  template:\n    spec:\n      containers:\n      - name: app\n        env: [{{name: HEADER, value: 'Basic {encoded}'}}, {{name: DB, value: '{url}'}}]\n");
        let payload = serde_json::json!({
            "name":"shop","namespace":"default","version":1,"chart":{"metadata":{"name":"shop","version":"1"}},
            "info":{"status":"deployed","notes":format!("Authorization: Basic {encoded}"),"description":format!("using {url}")},
            "manifest":manifest,
            "config":{"header":format!("Basic {encoded}"),"keda":{"triggers":[{"type":"redis","metadata":{"password":"test-provider-value"}}]}}
        });
        let release = decode_helm_release(STANDARD.encode(payload.to_string()).as_bytes()).unwrap();
        let description = release.description();
        let detail = detail_of(release);
        assert!(detail.manifest.contains("HEADER"));
        assert!(!detail.manifest.contains(&encoded));
        assert!(!detail.manifest.contains(&url));
        assert_eq!(
            description.as_deref(),
            Some(crate::resources::WITHHELD_MARKER)
        );
        assert_eq!(
            detail.notes.as_deref(),
            Some(crate::resources::WITHHELD_MARKER)
        );
        assert_eq!(detail.values["header"], crate::resources::WITHHELD_MARKER);
    }

    /// A Secret key is opaque even if its name is a Kubernetes field name.
    #[test]
    fn keda_encoded_secrets_stay_hidden_under_arbitrary_data_keys() {
        let encoded = STANDARD.encode("user:test-provider-value");
        for key in ["metadata", "annotations", "labels", "stringData"] {
            let manifest = format!("apiVersion: v1\nkind: Secret\nmetadata: {{name: worker}}\ndata: {{{key}: {encoded}, keep: YWJj}}\n");
            let config = serde_json::json!({"keda":{"triggers":[{"type":"redis","metadata":{"password":"test-provider-value"}}]}});
            let detail = keda_release_detail(&manifest, config);
            assert!(!detail.manifest.contains(&encoded), "{key}");
            assert!(detail.manifest.contains("YWJj"));
        }
    }

    /// Helm installers key configuration maps by an address and port.
    #[test]
    fn keda_addresses_in_values_keys_do_not_survive_with_a_port_suffix() {
        let config = serde_json::json!({
            "keda":{"triggers":[{"type":"redis","metadata":{"address":"redis-internal"}}]},
            "backends":{"redis-internal:6379":"cache","public":"visible"}
        });
        let detail = keda_release_detail("", config);
        assert_eq!(detail.values["backends"]["public"], "visible");
        assert!(!serde_json::to_string(&detail)
            .unwrap()
            .contains("redis-internal"));
    }

    /// A template can put the address in a map key. The withheld-keys list is visible too.
    #[test]
    fn keda_input_copies_cannot_escape_through_configmap_keys_or_the_summary() {
        for value in ["public", "redis-internal"] {
            let manifest = format!("apiVersion: v1\nkind: ConfigMap\nmetadata: {{name: worker}}\ndata: {{redis-internal: {value}, keep: shown}}\n");
            let config = serde_json::json!({"keda":{"triggers":[{"type":"redis","metadata":{"address":"redis-internal"}}]}});
            let detail = keda_release_detail(&manifest, config);
            assert!(!serde_json::to_string(&detail)
                .unwrap()
                .contains("redis-internal"));
            assert!(detail.manifest.contains("shown"));
            assert!(detail.manifest.contains(crate::resources::WITHHELD_MARKER));
            assert_eq!(detail.withheld.manifest.len(), 1);
        }
    }

    /// Quoted control values in a rendered resource are facts even if a credential has the same spelling.
    #[test]
    fn keda_manifest_preserves_the_typed_pause_without_exposing_other_copies() {
        let input = "apiVersion: keda.sh/v1alpha1\nkind: ScaledObject\nmetadata: {name: worker, annotations: {autoscaling.keda.sh/paused: 'false', copy: 'false'}}\nspec:\n  triggers:\n  - type: redis\n    metadata: {password: 'false'}\n";
        let detail = keda_release_detail(input, serde_json::Value::Null);
        let doc: serde_json::Value = serde_yaml::from_str(&detail.manifest).unwrap();
        assert_eq!(
            doc["metadata"]["annotations"]["autoscaling.keda.sh/paused"],
            "false"
        );
        assert_eq!(
            doc["metadata"]["annotations"]["copy"],
            crate::resources::WITHHELD_MARKER
        );
        assert_eq!(
            doc["spec"]["triggers"][0]["metadata"]["password"],
            crate::resources::WITHHELD_MARKER
        );
    }

    /// A template can echo a value in the source line or in an inline comment.
    #[test]
    fn keda_inputs_are_absent_from_comments_and_the_withheld_summary() {
        let text="---\n# Source: shop/test-provider-value.yaml\napiVersion: v1\nkind: ConfigMap\nmetadata: {name: example}\ndata: {public: kept} # test-provider-value\n---\n# only test-provider-value\n";
        let config = serde_json::json!({"keda":{"triggers":[{"type":"redis","metadata":{"password":"test-provider-value"}}]}});
        let detail = keda_release_detail(text, config);
        assert!(!serde_json::to_string(&detail)
            .unwrap()
            .contains("test-provider-value"));
        assert!(detail.manifest.contains("kept"));
    }

    /// The chart may copy a value into a KEDA field without retaining the object's type in values.
    #[test]
    fn keda_inputs_in_a_chart_stay_hidden_in_values_notes_and_history() {
        use crate::resources::WITHHELD_MARKER;
        let mut secret = stored("web", 1);
        let manifest="apiVersion: keda.sh/v1alpha1\nkind: ScaledObject\nmetadata: {name: orders}\nspec:\n  triggers:\n  - type: rabbitmq\n    metadata:\n      host: internal-broker-value\n---\napiVersion: keda.sh/v1alpha1\nkind: TriggerAuthentication\nmetadata: {name: login}\nspec:\n  vault:\n    address: internal-vault-value\n";
        let payload = serde_json::json!({
            "name":"web","namespace":"shop","version":1,"chart":{"metadata":{"name":"shop","version":"1"}},
            "info":{"status":"failed","description":"Bad URL internal-broker-value","notes":"Backend at internal-vault-value"},
            "manifest": manifest,
            "config":{"keda":{"triggers":[{"type":"rabbitmq","metadata":{"host":"internal-broker-value"}}]},
                "backend":{"address":"internal-vault-value"},"ordinary":{"host":"other-service","replicas":3}}
        });
        secret["data"]["release"] = STANDARD.encode(STANDARD.encode(payload.to_string())).into();
        let secret: Secret = serde_json::from_value(secret).unwrap();
        let detail = detail_of(release_in(&secret).unwrap());
        assert_eq!(
            detail.values["keda"]["triggers"][0]["metadata"]["host"],
            WITHHELD_MARKER
        );
        assert_eq!(detail.values["backend"]["address"], WITHHELD_MARKER);
        assert_eq!(detail.values["ordinary"], payload["config"]["ordinary"]);
        assert_eq!(detail.values["keda"]["triggers"][0]["type"], "rabbitmq");
        assert!(detail
            .withheld
            .values
            .contains(&"keda.triggers[0].metadata.host".into()));
        assert!(detail.withheld.notes);
        assert_eq!(detail.notes.as_deref(), Some(WITHHELD_MARKER));
        assert_eq!(detail.description.as_deref(), Some(WITHHELD_MARKER));
        assert_eq!(
            revisions_of([secret])[0].description.as_deref(),
            Some(WITHHELD_MARKER)
        );
        let shown = serde_json::to_string(&detail).unwrap();
        assert!(!shown.contains("internal-broker-value"));
        assert!(!shown.contains("internal-vault-value"));
    }

    /// Helm accepts files as values, and the template may trim or interpolate them.
    #[test]
    fn keda_provider_strings_cannot_escape_in_values_files() {
        use crate::resources::WITHHELD_MARKER;
        let manifest="apiVersion: keda.sh/v1alpha1\nkind: ScaledObject\nspec:\n  triggers:\n  - type: rabbitmq\n    metadata:\n      host: internal-broker-value\n";
        let payload = serde_json::json!({
            "name":"shop","namespace":"default","version":1,"chart":{"metadata":{"name":"shop","version":"1"}},
            "info":{"status":"deployed"},"manifest":manifest,
            "config":{"extraTriggers":"- type: rabbitmq\n  metadata:\n    host: internal-broker-value\n",
                "connection":"internal-broker-value\n", "ordinary":"shop"}
        });
        let encoded = STANDARD.encode(payload.to_string());
        let detail = detail_of(decode_helm_release(encoded.as_bytes()).unwrap());
        assert_eq!(detail.values["extraTriggers"], WITHHELD_MARKER);
        assert_eq!(detail.values["connection"], WITHHELD_MARKER);
        assert_eq!(detail.values["ordinary"], "shop");
        assert_eq!(detail.withheld.values.len(), 2);
    }

    /// A Job pod template and a numeric threshold do not turn every release setting into credentials.
    #[test]
    fn keda_template_flags_and_thresholds_leave_unrelated_settings_and_history_intact() {
        use crate::resources::WITHHELD_MARKER;
        let manifest="apiVersion: keda.sh/v1alpha1\nkind: ScaledJob\nspec:\n  jobTargetRef:\n    template:\n      spec:\n        automountServiceAccountToken: false\n        containers: [{name: app, image: worker}]\n  triggers:\n  - type: rabbitmq\n    metadata:\n      value: '1'\n      mode: QueueLength\n";
        let payload = serde_json::json!({
            "name":"shop","namespace":"default","version":1,"chart":{"metadata":{"name":"shop","version":"1"}},
            "info":{"status":"deployed","description":"Rollback to 1","notes":"Use app version 1"},"manifest":manifest,
            "config":{"keda":{"triggers":[{"type":"rabbitmq","metadata":{"value":"1","mode":"QueueLength"}}]},
                "ingress":{"enabled":false},"container":"app","revision":"1"}
        });
        let encoded = STANDARD.encode(payload.to_string());
        let release = decode_helm_release(encoded.as_bytes()).unwrap();
        assert_eq!(release.description().as_deref(), Some("Rollback to 1"));
        let detail = detail_of(release);
        assert_eq!(detail.description.as_deref(), Some("Rollback to 1"));
        assert_eq!(detail.notes.as_deref(), Some("Use app version 1"));
        assert_eq!(detail.values["ingress"]["enabled"], false);
        assert_eq!(detail.values["container"], "app");
        assert_eq!(detail.values["revision"], "1");
        assert_eq!(
            detail.values["keda"]["triggers"][0]["metadata"]["value"],
            WITHHELD_MARKER
        );
    }

    /// A disabled chart can still echo the installer's trigger inputs in notes and history.
    #[test]
    fn keda_unrendered_chart_inputs_are_private_in_every_copy() {
        use crate::resources::WITHHELD_MARKER;
        for triggers in [
            serde_json::json!([{"type":"redis","metadata":{"password":"private-test-string"}}]),
            serde_json::json!("- type: redis\n  metadata:\n    password: private-test-string\n"),
            serde_json::json!(["type: redis\nmetadata:\n  password: private-test-string\n"]),
            serde_json::json!(["- type: redis\n  metadata:\n    password: private-test-string\n"]),
        ] {
            let payload = serde_json::json!({
                "name":"shop","namespace":"default","version":1,"chart":{"metadata":{"name":"shop","version":"1"}},
                "info":{"status":"deployed","description":"Reused private-test-string","notes":"Redis at private-test-string"},
                "config":{"worker":{"keda":{"enabled":false,"triggers":triggers}},"backend":{"raw":"private-test-string"},"service":"localhost"}
            });
            let encoded = STANDARD.encode(payload.to_string());
            let release = decode_helm_release(encoded.as_bytes()).unwrap();
            let history = release.description();
            let detail = detail_of(release);
            assert_eq!(detail.values["backend"]["raw"], WITHHELD_MARKER);
            assert_eq!(detail.values["service"], "localhost");
            assert_eq!(detail.notes.as_deref(), Some(WITHHELD_MARKER));
            assert_eq!(detail.description.as_deref(), Some(WITHHELD_MARKER));
            assert_eq!(history.as_deref(), Some(WITHHELD_MARKER));
            assert!(!serde_json::to_string(&detail)
                .unwrap()
                .contains("private-test-string"));
        }
    }

    /// The rendered release can be empty even when extraDeploy embeds a complete resource.
    #[test]
    fn keda_embedded_documents_hide_aliases_in_values_notes_and_history() {
        use crate::resources::WITHHELD_MARKER;
        let bundle="apiVersion: v1\nkind: ConfigMap\n---\napiVersion: keda.sh/v1alpha1\nkind: ScaledJob\nspec:\n  triggers:\n  - type: redis\n    metadata:\n      password: private-test-string\n";
        let payload = serde_json::json!({
            "name":"shop","namespace":"default","version":1,"chart":{"metadata":{"name":"shop","version":"1"}},
            "info":{"status":"deployed","description":"Reused private-test-string","notes":"Redis at private-test-string"},
            "config":{"extraDeploy":[bundle,"ScaledObject"],"backend":{"raw":"private-test-string"},"service":"localhost"}
        });
        let encoded = STANDARD.encode(payload.to_string());
        let release = decode_helm_release(encoded.as_bytes()).unwrap();
        let history = release.description();
        let detail = detail_of(release);
        assert_eq!(detail.values["backend"]["raw"], WITHHELD_MARKER);
        assert_eq!(detail.values["extraDeploy"][0], WITHHELD_MARKER);
        assert_eq!(detail.values["extraDeploy"][1], "ScaledObject");
        assert_eq!(detail.values["service"], "localhost");
        assert_eq!(detail.notes.as_deref(), Some(WITHHELD_MARKER));
        assert_eq!(detail.description.as_deref(), Some(WITHHELD_MARKER));
        assert_eq!(history.as_deref(), Some(WITHHELD_MARKER));
    }

    /// A release with no key in it is told nothing was withheld, and its
    /// notes, values and manifest are the ones Helm stored.
    #[test]
    fn a_release_with_no_private_key_is_handed_out_as_helm_stored_it() {
        let manifest = "---\n# Source: web/templates/cm.yaml\napiVersion: v1\nkind: ConfigMap\n\
                        metadata:\n  name: web\ndata:\n  level: debug # for now\n";
        let payload = serde_json::json!({
            "name": "web", "namespace": "shop", "version": 1,
            "info": { "status": "deployed", "notes": "1. Get the URL" },
            "chart": { "metadata": { "name": "web", "version": "1.0.0" } },
            "config": { "level": "debug" },
            "manifest": manifest,
        });
        let encoded = STANDARD.encode(payload.to_string());

        let detail = detail_of(decode_helm_release(encoded.as_bytes()).expect("decodes"));

        assert_eq!(
            detail.withheld,
            crate::resources::ReleaseWithheld::default()
        );
        assert_eq!(detail.manifest, manifest);
        assert_eq!(detail.values, serde_json::json!({ "level": "debug" }));
        assert_eq!(detail.notes.as_deref(), Some("1. Get the URL"));
    }

    /// A chart installed on its defaults, which is what Helm writes when
    /// nobody passed `--set` or `-f`: no `config` key at all. Requiring it
    /// made every such release fail to decode, and the list — which drops
    /// what it cannot read with a warning nobody sees — said the cluster
    /// had none. Reproduced against a real `helm install` on kind.
    #[test]
    fn reads_a_release_installed_with_no_values_of_its_own() {
        let json = br#"{
            "name": "shop-api",
            "namespace": "k8s-gui-test",
            "version": 1,
            "info": { "status": "deployed" },
            "chart": { "metadata": { "name": "shop-api", "version": "0.1.0" } }
        }"#;
        let encoded = STANDARD.encode(json);
        let release = decode_helm_release(encoded.as_bytes()).expect("decodes");
        assert_eq!(release.name, "shop-api");
        assert_eq!(release.shown().values, serde_json::Value::Null);
    }

    /// A history of superseded revisions must cost one fetch, not ten —
    /// and the tenth beats the ninth numerically, where a string compare
    /// would hand the win to `"9"`.
    #[test]
    fn picks_the_newest_revision_of_each_release() {
        let traefik: Vec<BTreeMap<String, String>> = (1..=10)
            .map(|v| labels("traefik", &v.to_string()))
            .collect();
        let argo = [labels("argocd", "1"), labels("argocd", "2")];
        let entries: Vec<LabelledRelease> = traefik
            .iter()
            .enumerate()
            .map(|(i, l)| ("traefik", TRAEFIK_NAMES[i], Some(l)))
            .chain([
                ("argocd", "sh.helm.release.v1.argocd.v1", Some(&argo[0])),
                ("argocd", "sh.helm.release.v1.argocd.v2", Some(&argo[1])),
            ])
            .collect();

        let mut winners: Vec<_> = latest_release_secrets(entries.into_iter())
            .into_iter()
            .map(|winner| (winner.namespace, winner.secret))
            .collect();
        winners.sort();
        assert_eq!(
            winners,
            vec![
                (
                    "argocd".to_string(),
                    "sh.helm.release.v1.argocd.v2".to_string()
                ),
                (
                    "traefik".to_string(),
                    "sh.helm.release.v1.traefik.v10".to_string()
                ),
            ]
        );
    }

    const TRAEFIK_NAMES: [&str; 10] = [
        "sh.helm.release.v1.traefik.v1",
        "sh.helm.release.v1.traefik.v2",
        "sh.helm.release.v1.traefik.v3",
        "sh.helm.release.v1.traefik.v4",
        "sh.helm.release.v1.traefik.v5",
        "sh.helm.release.v1.traefik.v6",
        "sh.helm.release.v1.traefik.v7",
        "sh.helm.release.v1.traefik.v8",
        "sh.helm.release.v1.traefik.v9",
        "sh.helm.release.v1.traefik.v10",
    ];

    /// Two releases wearing one name in different namespaces are two
    /// releases; a secret with no helm `name` label is none at all.
    #[test]
    fn keeps_namespaces_apart_and_skips_the_unlabelled() {
        let one = labels("api", "3");
        let two = labels("api", "5");
        let entries: Vec<LabelledRelease> = vec![
            ("backend", "sh.helm.release.v1.api.v3", Some(&one)),
            ("frontend", "sh.helm.release.v1.api.v5", Some(&two)),
            ("backend", "some-other-secret", None),
        ];

        let mut winners: Vec<_> = latest_release_secrets(entries.into_iter())
            .into_iter()
            .map(|winner| (winner.namespace, winner.secret))
            .collect();
        winners.sort();
        assert_eq!(
            winners,
            vec![
                (
                    "backend".to_string(),
                    "sh.helm.release.v1.api.v3".to_string()
                ),
                (
                    "frontend".to_string(),
                    "sh.helm.release.v1.api.v5".to_string()
                ),
            ]
        );
    }

    fn revision(release: &str, revision: i32, status: &str) -> ReleaseRevision {
        ReleaseRevision {
            namespace: "shop".to_string(),
            release: release.to_string(),
            secret: secret_name(release, revision),
            version: format!("{revision}0"),
            revision,
            status: status.to_string(),
        }
    }

    fn picked(history: &[(i32, &str)]) -> Option<i32> {
        let revisions = history
            .iter()
            .map(|(n, status)| revision("web", *n, status))
            .collect();
        let picked = upgraded_from(revisions);
        assert!(picked.len() <= 1);
        picked.first().map(|r| r.revision)
    }

    /// `helm upgrade` diffs against the last revision where it is deployed,
    /// else the newest deployed one, else the last where it failed or was
    /// superseded, and against nothing while only a pending or uninstalled
    /// revision exists. Would break if the newest revision were taken
    /// whatever its status, as the Helm page's row does.
    #[test]
    fn a_release_is_judged_at_the_revision_helm_upgrade_diffs_against() {
        assert_eq!(picked(&[(1, "superseded"), (2, "deployed")]), Some(2));
        assert_eq!(
            picked(&[(1, "superseded"), (2, "deployed"), (3, "failed")]),
            Some(2)
        );
        assert_eq!(picked(&[(1, "deployed"), (2, "pending-upgrade")]), Some(1));
        assert_eq!(picked(&[(1, "failed"), (2, "failed")]), Some(2));
        assert_eq!(picked(&[(9, "deployed"), (10, "failed")]), Some(9));
        assert_eq!(picked(&[(1, "pending-install")]), None);
        assert_eq!(picked(&[(1, "uninstalled")]), None);
    }

    /// The release Secret Helm writes, holding `manifest`.
    fn holding(manifest: &str) -> serde_json::Value {
        let payload = serde_json::json!({
            "name": "web", "namespace": "shop", "version": 2,
            "info": { "status": "deployed" },
            "chart": { "metadata": { "name": "web", "version": "1.0.0" } },
            "manifest": manifest,
        });
        serde_json::json!({
            "apiVersion": "v1", "kind": "Secret",
            "metadata": { "name": secret_name("web", 2), "namespace": "shop" },
            "data": { "release": STANDARD.encode(STANDARD.encode(payload.to_string())) },
        })
    }

    /// Every object a stored manifest names comes back with its version and
    /// kind, the items of a `List` among them, and a Secret that is gone is
    /// none rather than a failure. Would break if the documents were split
    /// on `---` inside a value, or a `List` were taken as one object.
    #[tokio::test]
    async fn the_objects_a_release_stores_are_named_with_the_version_they_were_written_at() {
        let manifest = "---\n# Source: web/templates/ingress.yaml\napiVersion: extensions/v1beta1\nkind: Ingress\nmetadata:\n  name: web\n  annotations:\n    note: \"--- not a document\"\n---\n# Source: web/templates/list.yaml\napiVersion: v1\nkind: List\nitems:\n  - apiVersion: policy/v1beta1\n    kind: PodDisruptionBudget\n    metadata:\n      name: web\n  - apiVersion: apps/v1\n    kind: Deployment\n    metadata:\n      name: web\n---\n# Source: web/templates/empty.yaml\n";
        let path = "/api/v1/namespaces/shop/secrets/sh.helm.release.v1.web.v2";
        let client = cluster(vec![
            (path, 200, holding(manifest)),
            (
                "/api/v1/namespaces/shop/secrets/gone",
                404,
                says(404, "NotFound"),
            ),
        ]);

        let objects = release_objects(&client, "shop", &secret_name("web", 2))
            .await
            .expect("read")
            .expect("there")
            .expect("decoded");
        let named: Vec<(&str, &str, &str)> = objects
            .iter()
            .map(|o| (o.api.as_str(), o.kind.as_str(), o.name.as_str()))
            .collect();
        assert_eq!(
            named,
            vec![
                ("extensions/v1beta1", "Ingress", "web"),
                ("policy/v1beta1", "PodDisruptionBudget", "web"),
                ("apps/v1", "Deployment", "web"),
            ]
        );
        let gone = release_objects(&client, "shop", "gone")
            .await
            .expect("read");
        assert!(gone.is_none());
    }

    /// The live check's releases decode as the app reads a cluster's: the
    /// Secret's bytes are its `stringData` text. Would break if the fixture
    /// were stored in a shape Helm does not write, and the check then showed
    /// the release as unreadable instead of what it names.
    #[test]
    fn the_live_checks_releases_read_as_helm_stores_them() {
        use serde::Deserialize;
        const FIXTURE: &str = include_str!("../../../../../tests/manifests/audit-upgrade.yaml");
        let mut named = Vec::new();
        for document in serde_yaml::Deserializer::from_str(FIXTURE) {
            let value = serde_json::Value::deserialize(document).expect("yaml");
            let text = value["stringData"]["release"].as_str().expect("release");
            let secret: Secret = serde_json::from_value(serde_json::json!({
                "metadata": value["metadata"],
                "data": { "release": STANDARD.encode(text) },
            }))
            .expect("secret");
            let release = release_in(&secret).expect("decodes");
            let objects = objects_of(&release).expect("reads");
            named.push((
                release.name.clone(),
                release.version,
                objects.into_iter().map(|o| o.api).collect::<Vec<_>>(),
            ));
        }
        let apis = |list: &[&str]| list.iter().map(ToString::to_string).collect::<Vec<_>>();
        assert_eq!(
            named,
            vec![
                (
                    "legacy-web".to_string(),
                    1,
                    apis(&[
                        "apps/v1",
                        "extensions/v1beta1",
                        "policy/v1beta1",
                        "widgets.audit.example.com/v1",
                    ])
                ),
                (
                    "moved-on".to_string(),
                    1,
                    apis(&["networking.k8s.io/v1beta1"])
                ),
                ("moved-on".to_string(), 2, apis(&["networking.k8s.io/v1"])),
            ]
        );
    }
}

/// Whether the secret that would not decode is the one the reader asked for.
///
/// Asked for a revision, it is that revision. Asked for the release — which
/// is what opening a row does — it is any revision newer than the newest one
/// that did decode. Answering with an older revision's values and manifest
/// would present yesterday's release as today's, on the very page opened
/// from a row that correctly said it could not be read.
fn shadows_the_answer(asked: Option<i32>, newest_decoded: i32, unreadable_at: i32) -> bool {
    match asked {
        Some(target) => unreadable_at == target,
        None => unreadable_at > newest_decoded,
    }
}

/// Get Helm release detail (values, manifest, notes)
#[tauri::command]
pub async fn get_helm_release_detail(
    name: String,
    namespace: String,
    revision: Option<i32>,
    state: State<'_, AppState>,
) -> Result<HelmReleaseDetail> {
    crate::validation::validate_dns_subdomain(&name)?;
    crate::validation::validate_namespace(&namespace)?;
    crate::client::clock::timed(
        &state.perf,
        "getHelmReleaseDetail",
        release_detail(&state, name, namespace, revision),
    )
    .await
}

async fn release_detail(
    state: &AppState,
    name: String,
    namespace: String,
    revision: Option<i32>,
) -> Result<HelmReleaseDetail> {
    let ctx = ResourceContext::for_command(state, Some(namespace.clone()))?;
    let secrets: Api<Secret> = ctx.namespaced_api();

    // Find the specific revision or latest
    let lp = ListParams::default().labels(&format!("owner=helm,name={name}"));
    let secret_list = secrets.list(&lp).await?;

    let mut target_release: Option<HelmSecretRelease> = None;
    let mut max_revision = 0;
    // A secret that is there and will not decode is not a release that is
    // not there. Dropping both into one answer made "not found" — which the
    // frontend paints as "this may be gone" — the report for a release the
    // cluster holds and this app could not read.
    //
    // Carried with its revision, from the label, because an older revision
    // decoding is not an answer about a newer one that does not: handing
    // back revision 4 as "the release" while the list row correctly says
    // revision 5 is unreadable is the same lie one page further on.
    let mut unreadable: Option<(i32, String)> = None;

    for secret in secret_list {
        let at = labelled_revision(&secret);
        match release_in(&secret) {
            Ok(release) => {
                if let Some(target_rev) = revision {
                    if release.version == target_rev {
                        target_release = Some(release);
                    }
                } else if release.version > max_revision {
                    max_revision = release.version;
                    target_release = Some(release);
                }
            }
            Err(error) => {
                tracing::warn!("Failed to decode Helm release secret: {error}");
                if unreadable.as_ref().is_none_or(|(seen, _)| at > *seen) {
                    unreadable = Some((at, error));
                }
            }
        }
    }

    let shadowed = unreadable
        .as_ref()
        .is_some_and(|(at, _)| shadows_the_answer(revision, max_revision, *at));

    let release = match (target_release, unreadable) {
        (Some(_), Some((_, why))) if shadowed => {
            return Err(Error::Plugin(PluginError::ExecutionFailed(format!(
                "Release {name} in namespace {namespace} could not be read: {why}"
            ))))
        }
        (Some(release), _) => release,
        (None, Some((_, why))) => {
            return Err(Error::Plugin(PluginError::ExecutionFailed(format!(
                "Release {name} in namespace {namespace} could not be read: {why}"
            ))))
        }
        (None, None) => {
            return Err(Error::Plugin(PluginError::ExecutionFailed(format!(
                "Release {name} not found in namespace {namespace}"
            ))))
        }
    };

    Ok(detail_of(release))
}

fn detail_of(release: HelmSecretRelease) -> HelmReleaseDetail {
    let shown = release.shown();
    HelmReleaseDetail {
        name: release.name,
        namespace: release.namespace,
        revision: release.version,
        description: shown.description,
        status: release.info.status,
        chart: release.chart.metadata.name.clone(),
        chart_version: release.chart.metadata.version,
        app_version: release.chart.metadata.app_version,
        first_deployed: release.info.first_deployed,
        last_deployed: release.info.last_deployed,
        values: shown.values,
        manifest: shown.manifest,
        notes: shown.notes,
        withheld: shown.withheld,
    }
}

/// Get Helm release history
#[tauri::command]
pub async fn get_helm_history(
    name: String,
    namespace: String,
    state: State<'_, AppState>,
) -> Result<Vec<HelmRevision>> {
    crate::validation::validate_dns_subdomain(&name)?;
    crate::validation::validate_namespace(&namespace)?;
    crate::client::clock::timed(
        &state.perf,
        "getHelmHistory",
        release_history(&state, name, namespace),
    )
    .await
}

async fn release_history(
    state: &AppState,
    name: String,
    namespace: String,
) -> Result<Vec<HelmRevision>> {
    let ctx = ResourceContext::for_command(state, Some(namespace.clone()))?;
    let secrets: Api<Secret> = ctx.namespaced_api();

    let lp = ListParams::default().labels(&format!("owner=helm,name={name}"));
    Ok(revisions_of(secrets.list(&lp).await?))
}

/// Every revision the cluster holds, newest first. One that will not decode
/// is a row by its label: left out, a history with a hole in it reads as
/// whole, and one with nothing readable as a release Helm keeps none for.
fn revisions_of(secrets: impl IntoIterator<Item = Secret>) -> Vec<HelmRevision> {
    let mut history: Vec<HelmRevision> = secrets
        .into_iter()
        .map(|secret| match release_in(&secret) {
            Ok(release) => HelmRevision {
                revision: release.version,
                description: release.description(),
                updated: release.info.last_deployed.unwrap_or_default(),
                status: release.info.status,
                chart: format!(
                    "{}-{}",
                    release.chart.metadata.name, release.chart.metadata.version
                ),
                app_version: release.chart.metadata.app_version,
                unreadable: None,
            },
            Err(why) => HelmRevision {
                revision: labelled_revision(&secret),
                updated: String::new(),
                status: String::new(),
                chart: String::new(),
                app_version: None,
                description: None,
                unreadable: Some(why),
            },
        })
        .collect();
    history.sort_by_key(|entry| std::cmp::Reverse(entry.revision));
    history
}
