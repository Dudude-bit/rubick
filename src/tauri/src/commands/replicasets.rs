//! `ReplicaSet` commands.
//!
//! There is no `list_replicasets`: nobody browses this kind, so the app has
//! no list page to feed. The three questions it does ask are "which revision
//! is this", "what is it running" and "which revisions does this Deployment
//! have" — and the last one lives here rather than beside
//! `get_deployment_pods` because of what it returns.

use crate::commands::helpers::{check_uid, require_uid, ResourceContext};
use crate::error::{Error, Result};
use crate::resources::{PodInfo, ReplicaSetInfo, Selector, REVISION_ANNOTATION};
use crate::state::AppState;
use k8s_openapi::api::apps::v1::{Deployment, ReplicaSet};
use k8s_openapi::api::core::v1::Pod;
use kube::{Api, ResourceExt};
use tauri::State;

#[tauri::command]
pub async fn get_replicaset(
    name: String,
    namespace: Option<String>,
    state: State<'_, AppState>,
) -> Result<ReplicaSetInfo> {
    crate::validation::validate_name::<ReplicaSet>(&name)?;
    let ctx = ResourceContext::for_command(&state, namespace)?;
    crate::client::clock::timed(&state.perf, "getReplicaset", async {
        let rs = ctx.raw_api::<ReplicaSet>().get(&name).await?;
        let current = owner_revision(&ctx, &rs).await;
        Ok(ReplicaSetInfo::of(&rs, current)?)
    })
    .await
}

/// The pods this revision is running.
///
/// By the `ReplicaSet`'s own selector, which carries `pod-template-hash` —
/// so it names this revision's pods exactly, where the Deployment's
/// selector would return every revision's at once.
#[tauri::command]
pub async fn get_replicaset_pods(
    name: String,
    namespace: Option<String>,
    state: State<'_, AppState>,
) -> Result<Vec<PodInfo>> {
    crate::validation::validate_name::<ReplicaSet>(&name)?;
    let ctx = ResourceContext::for_command(&state, namespace)?;

    crate::client::clock::timed(&state.perf, "getReplicasetPods", async {
        let rs: ReplicaSet = ctx.namespaced_api().get(&name).await?;
        let selector = Selector::Query(rs.spec.as_ref().map(|s| &s.selector))
            .query_text()
            .ok_or_else(|| Error::InvalidInput("ReplicaSet has no selector".to_string()))?;

        let params = kube::api::ListParams::default().labels(&selector);
        let pods = ctx.namespaced_api::<Pod>().list(&params).await?;

        Ok(pods.items.iter().map(PodInfo::from).collect())
    })
    .await
}

/// A Deployment's revisions, newest first.
///
/// Filtered by owner rather than by the selector alone: a selector match is
/// what makes a `ReplicaSet` a *candidate* for adoption, and the controller
/// reference is what says it was adopted.
#[tauri::command]
pub async fn get_deployment_replicasets(
    name: String,
    namespace: Option<String>,
    expected_uid: String,
    state: State<'_, AppState>,
) -> Result<Vec<ReplicaSetInfo>> {
    crate::client::clock::timed(
        &state.perf,
        "getDeploymentReplicasets",
        deployment_revisions(&state, name, namespace, &expected_uid),
    )
    .await
}

async fn deployment_revisions(
    state: &AppState,
    name: String,
    namespace: Option<String>,
    expected_uid: &str,
) -> Result<Vec<ReplicaSetInfo>> {
    crate::validation::validate_name::<Deployment>(&name)?;
    require_uid(expected_uid)?;
    let ctx = ResourceContext::for_command(state, namespace)?;

    let deployment: Deployment = ctx.namespaced_api().get(&name).await?;
    check_uid("Deployment", &deployment.metadata, expected_uid)?;
    let current = deployment.annotations().get(REVISION_ANNOTATION).cloned();

    let selector = Selector::Query(deployment.spec.as_ref().map(|s| &s.selector))
        .query_text()
        .ok_or_else(|| Error::InvalidInput("Deployment has no selector".to_string()))?;

    let params = kube::api::ListParams::default().labels(&selector);
    let list = ctx.raw_api::<ReplicaSet>().list(&params).await?;

    let mut revisions = list
        .items
        .iter()
        .filter(|rs| {
            rs.owner_references()
                .iter()
                .any(|owner| owner.uid == expected_uid && owner.controller.unwrap_or(false))
        })
        .map(|rs| ReplicaSetInfo::of(rs, current.clone()))
        .collect::<serde_json::Result<Vec<_>>>()?;

    // Revision is a decimal counter the controller writes as a string, so
    // "10" sorts before "9" as text. Anything unparseable sorts last rather
    // than pretending to be revision zero.
    revisions.sort_by_key(|rs| std::cmp::Reverse(rs.revision.as_deref().and_then(parse_revision)));
    Ok(revisions)
}

fn parse_revision(value: &str) -> Option<u64> {
    value.parse().ok()
}

/// The revision the owning Deployment is on, or `None` when nothing owns
/// this `ReplicaSet`.
///
/// A failed read is `None` too, deliberately: the reader came for the
/// revision they are looking at, and losing the whole page because the
/// owner is gone or unreadable answers a smaller question with a bigger
/// failure.
async fn owner_revision(ctx: &ResourceContext, rs: &impl ResourceExt) -> Option<String> {
    let owner = rs
        .owner_references()
        .iter()
        .find(|owner| owner.kind == "Deployment" && owner.controller.unwrap_or(false))?;

    let api: Api<Deployment> = ctx.namespaced_api();
    let deployment = api.get(&owner.name).await.ok()?;
    check_uid("Deployment", &deployment.metadata, &owner.uid).ok()?;
    deployment.annotations().get(REVISION_ANNOTATION).cloned()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::client::served::{
        test_server::{connected, Hits},
        ServedIndex,
    };
    use serde_json::json;

    const OWNER: &str = "/apis/apps/v1/namespaces/shop/deployments/api";
    const LIST: &str = "/apis/apps/v1/namespaces/shop/replicasets";

    async fn cluster(status: u16, uid: &'static str) -> (AppState, Hits) {
        connected(ServedIndex::default(), move |path, _| match path {
            OWNER if status == 200 => (
                200,
                json!({
                    "apiVersion": "apps/v1", "kind": "Deployment",
                    "metadata": {"name":"api", "namespace":"shop", "uid":uid,
                        "annotations": {REVISION_ANNOTATION: "9"}},
                    "spec":{"selector":{"matchLabels":{"app":"api"}},"template":{}}
                })
                .to_string(),
            ),
            OWNER => (
                status,
                json!({
                    "status":"Failure", "message":"owner read failed", "code":status,
                    "reason": if status==404 {"NotFound"} else {"Forbidden"}
                })
                .to_string(),
            ),
            LIST => (
                200,
                json!({
                    "kind":"ReplicaSetList", "apiVersion":"apps/v1", "metadata":{}, "items":[]
                })
                .to_string(),
            ),
            _ => (404, "{}".into()),
        })
        .await
    }

    async fn revisions(state: &AppState, expected: &str) -> Result<Vec<ReplicaSetInfo>> {
        deployment_revisions(state, "api".into(), Some("shop".into()), expected).await
    }

    /// A replacement with no children used to be reported as the original Deployment's empty history.
    #[tokio::test]
    async fn even_an_empty_history_belongs_to_the_selected_deployment() {
        let (state, hits) = cluster(200, "new").await;
        let error = revisions(&state, "old").await.expect_err("replacement");
        assert_eq!(error.code(), "NOT_FOUND");
        assert!(!hits.lock().expect("hits").contains_key(LIST));
        assert!(revisions(&state, "new")
            .await
            .expect("owner read")
            .is_empty());
        assert_eq!(hits.lock().expect("hits").get(LIST), Some(&1));
    }

    /// A missing identifier proves neither that an owner went away nor that its history was empty.
    #[tokio::test]
    async fn missing_owner_identifiers_do_not_authorise_a_name_only_list() {
        for (actual, expected) in [("new", " "), ("", "old")] {
            let (state, hits) = cluster(200, actual).await;
            let error = revisions(&state, expected).await.expect_err("no UID");
            assert_eq!(error.code(), "VALIDATION_ERROR");
            assert!(!hits.lock().expect("hits").contains_key(LIST));
        }
    }

    /// The owner might be gone, or its GET refused. Neither case means it owns zero revisions.
    #[tokio::test]
    async fn missing_and_unread_owners_keep_their_distinct_answers() {
        for (status, code) in [(404, "NOT_FOUND"), (403, "PERMISSION_DENIED")] {
            let (state, _) = cluster(status, "old").await;
            assert_eq!(
                revisions(&state, "old")
                    .await
                    .expect_err("owner read")
                    .code(),
                code
            );
        }
    }

    /// A new Deployment's current revision says nothing about an older ReplicaSet.
    #[tokio::test]
    async fn a_recreated_owner_cannot_mark_an_old_replica_set_current() {
        let (state, _) = cluster(200, "new").await;
        let ctx = ResourceContext::for_command(&state, Some("shop".into())).expect("context");
        for (uid, expected) in [("old", None), ("", None), ("new", Some("9"))] {
            let rs: ReplicaSet = serde_json::from_value(json!({
                "metadata": {"name": "api-1", "ownerReferences":[
                    {"name":"api","uid":uid,"apiVersion":"apps/v1","kind":"Deployment","controller":true}
                ]}
            })).expect("replica set");
            assert_eq!(owner_revision(&ctx, &rs).await.as_deref(), expected);
        }
    }
}
