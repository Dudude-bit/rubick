//! Tauri commands that operate on existing debug sessions: delete /
//! list / get-status / extend-timeout / cancel.

use std::time::{SystemTime, UNIX_EPOCH};

use k8s_openapi::api::core::v1::Pod;
use kube::api::Api;
use tauri::State;

use crate::commands::helpers::{check_uid, confirmed_gone, deletion_for, ResourceContext};
use crate::error::{Error, Result};
use crate::state::AppState;

use super::status::{check_container_status, check_ephemeral_container_status};
use super::types::{DebugOperation, DebugOperationType, DebugStatus, MadePod};

/// Delete a debug pod
#[tauri::command]
pub async fn delete_debug_pod(
    pod_name: String,
    namespace: Option<String>,
    expected_uid: String,
    state: State<'_, AppState>,
) -> Result<()> {
    crate::validation::validate_name::<Pod>(&pod_name)?;

    let ctx = ResourceContext::for_command(&state, namespace)?;
    let api: Api<Pod> = ctx.namespaced_api();

    let pod = api.get(&pod_name).await?;
    check_uid("Pod", &pod.metadata, &expected_uid)?;
    let params = deletion_for(expected_uid, None)?;
    let labels = pod.metadata.labels.unwrap_or_default();

    // Either label: this app makes throwaway pods two ways now — the debug
    // toolbox and the Checks tab's copy — and "is this one of ours" is one
    // question. Knowing only the older label left the newer pods deletable
    // by nothing here.
    let ours = ["k8s-gui/debug-pod", "k8s-gui/check-pod"]
        .iter()
        .any(|label| labels.get(*label).map(String::as_str) == Some("true"));
    if !ours {
        return Err(Error::InvalidInput(format!(
            "Pod '{pod_name}' is not a throwaway pod created by k8s-gui"
        )));
    }

    api.delete(&pod_name, &params).await?;

    Ok(())
}

/// Get status of a debug operation
#[tauri::command]
pub async fn get_debug_status(
    operation_id: String,
    state: State<'_, AppState>,
) -> Result<DebugStatus> {
    crate::client::clock::timed(
        &state.perf,
        "getDebugStatus",
        Box::pin(debug_status(&state, operation_id)),
    )
    .await
}

fn pods_of(state: &AppState, operation: &DebugOperation) -> Result<Api<Pod>> {
    let _lifecycle = state.cluster_lifecycle.lock();
    let session_id = state
        .sessions
        .get(&operation.context)
        .map(|session| session.id.clone());
    if session_id != operation.session_id {
        return Err(Error::NotConnected(operation.context.clone()));
    }
    let client = state.client_of(&operation.context)?;
    Ok(Api::namespaced((*client).clone(), &operation.namespace))
}

async fn debug_status(state: &AppState, operation_id: String) -> Result<DebugStatus> {
    // Get operation from storage
    let operation = state
        .debug_operations
        .get(&operation_id)
        .map(|r| r.clone())
        .ok_or_else(|| Error::InvalidInput(format!("Operation {operation_id} not found")))?;

    // Check timeout
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();

    if now > operation.created_at + u64::from(operation.timeout_seconds) {
        // Don't remove on timeout - user may choose "Keep Waiting"
        return Ok(DebugStatus::Timeout);
    }

    let api = pods_of(state, &operation)?;

    let pod = match api.get(&operation.pod_name).await {
        Ok(p) => p,
        Err(kube::Error::Api(e)) if e.code == 404 => {
            take_operation(state, &operation_id, &operation.pod_uid)?;
            return Ok(DebugStatus::failed("Pod not found"));
        }
        Err(e) => return Err(Error::from(e)),
    };

    match check_uid("Pod", &pod.metadata, &operation.pod_uid) {
        Ok(()) => {}
        Err(Error::NotFound { .. }) => {
            take_operation(state, &operation_id, &operation.pod_uid)?;
            return Ok(DebugStatus::failed("Pod not found"));
        }
        Err(error) => return Err(error),
    }

    // Check container status based on operation type
    let status = match operation.operation_type {
        DebugOperationType::Ephemeral => {
            check_ephemeral_container_status(&pod, &operation.container_name)
        }
        DebugOperationType::CopyPod | DebugOperationType::NodeDebug => {
            check_container_status(&pod, &operation.container_name)
        }
    };

    match status {
        DebugStatus::Failed { error, .. } => {
            // A concurrent Leave or Cancel may already own the decision.
            take_operation(state, &operation_id, &operation.pod_uid)?;
            // A pod made for a debugger that will not run has nothing to
            // enter, and a copy goes on running the workload a second
            // time: it is removed here, or handed back by name.
            let pod = match operation.operation_type {
                DebugOperationType::Ephemeral => None,
                DebugOperationType::CopyPod | DebugOperationType::NodeDebug => Some(MadePod {
                    deleted: removed(&api, &operation.pod_name, &operation.pod_uid).await,
                    name: operation.pod_name,
                }),
            };
            Ok(DebugStatus::Failed { error, pod })
        }
        waiting => Ok(waiting),
    }
}

/// Whether `name` is confirmed gone: deleted now, or not there to delete.
async fn removed(api: &Api<Pod>, name: &str, uid: &str) -> bool {
    let Ok(params) = deletion_for(uid.to_owned(), None) else {
        return false;
    };
    match api.delete(name, &params).await {
        Ok(_) => confirmed_gone(api, name, uid).await,
        Err(kube::Error::Api(e)) => e.code == 404,
        Err(_) => false,
    }
}

/// Extend debug operation timeout (for "Keep Waiting" action)
#[tauri::command]
pub async fn extend_debug_timeout(
    operation_id: String,
    additional_seconds: Option<u32>,
    state: State<'_, AppState>,
) -> Result<()> {
    let additional = additional_seconds.unwrap_or(120);

    // Update the operation's created_at to effectively extend the timeout
    if let Some(mut operation) = state.debug_operations.get_mut(&operation_id) {
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs();
        // Reset created_at to now, so timeout_seconds applies from now
        operation.created_at = now;
        // Optionally update timeout if provided
        if additional_seconds.is_some() {
            operation.timeout_seconds = additional;
        }
        Ok(())
    } else {
        Err(Error::InvalidInput(format!(
            "Operation {operation_id} not found"
        )))
    }
}

/// Stop tracking the pod without deleting it, on Leave or when the shell takes over.
#[tauri::command]
pub fn release_debug_operation(
    operation_id: String,
    expected_uid: String,
    state: State<'_, AppState>,
) -> Result<()> {
    take_operation(&state, &operation_id, &expected_uid).map(drop)
}

#[tauri::command]
pub async fn cancel_debug_operation(
    operation_id: String,
    expected_uid: String,
    state: State<'_, AppState>,
) -> Result<()> {
    cancel_operation(&state, &operation_id, &expected_uid).await
}

fn take_operation(
    state: &AppState,
    operation_id: &str,
    expected_uid: &str,
) -> Result<DebugOperation> {
    state
        .debug_operations
        .remove_if(operation_id, |_, op| {
            !expected_uid.trim().is_empty() && op.pod_uid == expected_uid
        })
        .map(|(_, op)| op)
        .ok_or_else(|| Error::InvalidInput(format!("Operation {operation_id} not found")))
}

async fn cancel_operation(state: &AppState, operation_id: &str, expected_uid: &str) -> Result<()> {
    let operation = take_operation(state, operation_id, expected_uid)?;
    // For CopyPod and NodeDebug, delete the created pod
    match operation.operation_type {
        DebugOperationType::CopyPod | DebugOperationType::NodeDebug => {
            let api = pods_of(state, &operation)?;

            // Delete the pod, ignore if not found
            let params = deletion_for(operation.pod_uid, None)?;
            match api.delete(&operation.pod_name, &params).await {
                Ok(_) => {}
                Err(kube::Error::Api(e)) if e.code == 404 => {}
                Err(e) => return Err(Error::from(e)),
            }
        }
        DebugOperationType::Ephemeral => {
            // Cannot remove ephemeral container, it will be cleaned up with the pod
        }
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::client::served::{
        test_server::{answering, connected, failure, Hits},
        ServedIndex,
    };

    const MADE: &str = "/api/v1/namespaces/shop/pods/orders-debug-1";

    fn waited_on(operation_type: DebugOperationType) -> DebugOperation {
        DebugOperation {
            id: "op".into(),
            context: "fake".into(),
            session_id: None,
            operation_type,
            pod_name: "orders-debug-1".into(),
            pod_uid: "made-1".into(),
            container_name: "debugger-1".into(),
            namespace: "shop".into(),
            created_at: SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_secs(),
            timeout_seconds: 120,
        }
    }

    /// A running pod whose debugger ran to its end: `curlimages/curl` with
    /// no command, say.
    fn debugger_exited() -> String {
        let exited = serde_json::json!([{
            "name": "debugger-1",
            "state": { "terminated": { "exitCode": 0, "reason": "Completed" } },
            "ready": false, "restartCount": 0, "image": "", "imageID": "",
        }]);
        serde_json::json!({
            "apiVersion": "v1", "kind": "Pod",
            "metadata": { "name": "orders-debug-1", "namespace": "shop", "uid": "made-1" },
            "spec": { "containers": [{ "name": "app" }, { "name": "debugger-1" }] },
            "status": {
                "phase": "Running",
                "containerStatuses": exited,
                "ephemeralContainerStatuses": exited,
            },
        })
        .to_string()
    }

    async fn switched() -> (AppState, Hits, Hits) {
        let (state, dev) = connected(ServedIndex::default(), |path, nth| match path {
            MADE if nth == 1 => (200, debugger_exited()),
            MADE => failure(404, "NotFound"),
            _ => failure(403, "Forbidden"),
        })
        .await;
        let (prod, other) = answering(|_, _| failure(404, "NotFound")).await;
        state
            .client_manager
            .install("prod", std::sync::Arc::new(prod), None);
        state
            .debug_operations
            .insert("op".into(), waited_on(DebugOperationType::CopyPod));
        state.set_current_context(Some("prod".into()));
        (state, dev, other)
    }

    /// The same name can start describing a different cluster while a modal is open.
    #[tokio::test]
    async fn a_reused_context_is_not_the_session_that_started_the_debugger() {
        let (state, dev, prod) = switched().await;
        state.set_current_context(Some("fake".into()));
        state.create_session(&crate::client::ClusterInfo {
            context: "fake".into(),
            session_id: None,
            server_version: "1.31".into(),
            platform: "linux/amd64".into(),
            git_version: "v1.31.0".into(),
            credentials_expire_at: None,
            connected_through: crate::client::ConnectionPath::Direct,
        });
        let status = debug_status(&state, "op".into()).await;
        assert!(matches!(status, Err(Error::NotConnected(_))), "{status:?}");
        let cancelled = cancel_operation(&state, "op", "made-1").await;
        assert!(
            matches!(cancelled, Err(Error::NotConnected(_))),
            "{cancelled:?}"
        );
        assert!(dev.lock().unwrap().is_empty());
        assert!(prod.lock().unwrap().is_empty());
    }

    /// Token renewal keeps the session but replaces the client to use on the next call.
    #[tokio::test]
    async fn a_debug_cancel_uses_the_renewed_client_of_its_original_session() {
        let (state, dev, prod) = switched().await;
        let (renewed, hits) = answering(|_, _| failure(404, "NotFound")).await;
        state
            .client_manager
            .install("fake", std::sync::Arc::new(renewed), None);
        state.client_renewed("fake");
        cancel_operation(&state, "op", "made-1").await.unwrap();
        assert_eq!(hits.lock().unwrap().get(MADE), Some(&1));
        assert!(dev.lock().unwrap().is_empty());
        assert!(prod.lock().unwrap().is_empty());
    }

    /// A 404 on the tab visible now says nothing about the pod we made.
    #[tokio::test]
    async fn a_debug_poll_asks_the_cluster_that_created_the_pod() {
        let (state, dev, prod) = switched().await;
        let status = debug_status(&state, "op".into()).await.unwrap();
        assert!(
            matches!(status, DebugStatus::Failed { pod: Some(_), .. }),
            "{status:?}"
        );
        assert_eq!(dev.lock().unwrap().get(MADE), Some(&2));
        assert!(prod.lock().unwrap().is_empty());
    }

    /// Switching to another cluster must not send cancellation to that cluster.
    #[tokio::test]
    async fn a_debug_cancel_asks_the_cluster_that_created_the_pod() {
        let (state, dev, prod) = switched().await;
        cancel_operation(&state, "op", "made-1").await.unwrap();
        assert_eq!(dev.lock().unwrap().get(MADE), Some(&1));
        assert!(prod.lock().unwrap().is_empty());
        assert!(state.debug_operations.is_empty());
    }

    /// Losing a client is not evidence that its running pod was cleaned up.
    #[tokio::test]
    async fn a_disconnected_debug_operation_does_not_claim_cleanup() {
        let (state, dev, prod) = switched().await;
        state.client_manager.disconnect("fake");
        let result = cancel_operation(&state, "op", "made-1").await;
        assert!(
            matches!(result, Err(Error::NotConnected(ref name)) if name == "fake"),
            "{result:?}"
        );
        assert!(dev.lock().unwrap().is_empty());
        assert!(prod.lock().unwrap().is_empty());
        assert!(state.debug_operations.is_empty());
    }

    /// A stale timeout must neither delete nor forget a different operation.
    #[tokio::test]
    async fn a_debug_cancel_requires_the_pod_uid_that_came_back_with_the_operation() {
        let (state, dev, prod) = switched().await;
        let result = cancel_operation(&state, "op", "another").await;
        assert!(result.is_err());
        assert!(state.debug_operations.contains_key("op"));
        assert!(dev.lock().unwrap().is_empty());
        assert!(prod.lock().unwrap().is_empty());
    }

    /// Leave may win while a failing GET is already on the wire.
    #[tokio::test]
    async fn a_late_debug_status_cannot_delete_a_pod_the_reader_kept() {
        let (state, hits) =
            connected(ServedIndex::default(), |_, _| (200, debugger_exited())).await;
        state
            .debug_operations
            .insert("op".into(), waited_on(DebugOperationType::CopyPod));
        let leave = async {
            tokio::time::timeout(std::time::Duration::from_secs(3), async {
                while !hits.lock().unwrap().contains_key(MADE) {
                    tokio::task::yield_now().await;
                }
            })
            .await
            .unwrap();
            take_operation(&state, "op", "made-1").unwrap();
        };
        let (result, ()) = tokio::join!(debug_status(&state, "op".into()), leave);
        assert!(result.is_err(), "{result:?}");
        assert_eq!(hits.lock().unwrap().get(MADE), Some(&1));
        assert!(state.debug_operations.is_empty());
    }

    /// A ready response still in transit can be overtaken by the reader's Cancel.
    #[tokio::test]
    async fn a_ready_debug_copy_is_held_until_the_reader_takes_or_cancels_it() {
        let (state, hits) = connected(ServedIndex::default(), |_, _| {
            let mut pod: serde_json::Value = serde_json::from_str(&debugger_exited()).unwrap();
            pod["status"]["containerStatuses"][0]["state"] = serde_json::json!({"running":{}});
            pod["status"]["containerStatuses"][0]["ready"] = true.into();
            (200, pod.to_string())
        })
        .await;
        state
            .debug_operations
            .insert("op".into(), waited_on(DebugOperationType::CopyPod));
        let result = debug_status(&state, "op".into()).await.unwrap();
        assert!(matches!(result, DebugStatus::Ready { .. }), "{result:?}");
        take_operation(&state, "op", "made-1").expect("release without deleting");
        assert_eq!(hits.lock().unwrap().get(MADE), Some(&1));
        assert!(state.debug_operations.is_empty());
    }

    async fn status_of(
        operation_type: DebugOperationType,
        delete: (u16, String),
    ) -> (DebugStatus, usize, bool) {
        status_after(operation_type, delete, failure(404, "NotFound")).await
    }

    async fn status_after(
        operation_type: DebugOperationType,
        delete: (u16, String),
        after: (u16, String),
    ) -> (DebugStatus, usize, bool) {
        let (state, hits) = connected(ServedIndex::default(), move |path, nth| match path {
            MADE if nth == 1 => (200, debugger_exited()),
            MADE if nth == 2 => delete.clone(),
            MADE => after.clone(),
            _ => (404, "{}".into()),
        })
        .await;
        state
            .debug_operations
            .insert("op".into(), waited_on(operation_type));
        let status = debug_status(&state, "op".into()).await.expect("a status");
        let asked = hits.lock().unwrap().get(MADE).copied().unwrap_or(0);
        (status, asked, state.debug_operations.is_empty())
    }

    /// Accepted is not gone. A follow-up read can find the same pod, a
    /// namesake, no pod, or an answer that tells us nothing.
    #[tokio::test]
    async fn an_accepted_debug_cleanup_only_confirms_a_departed_uid() {
        let accepted = (
            202,
            r#"{"kind":"Status","apiVersion":"v1","status":"Success","code":202}"#.to_string(),
        );
        for delete in [(200, debugger_exited()), accepted] {
            for (after, gone) in [
                ((200, debugger_exited()), false),
                (failure(403, "Forbidden"), false),
                (failure(503, "ServiceUnavailable"), false),
                ((200, "{}".into()), false),
                ((200, debugger_exited().replace("made-1", "next")), true),
                (failure(404, "NotFound"), true),
            ] {
                let (status, requests, _) =
                    status_after(DebugOperationType::CopyPod, delete.clone(), after).await;
                let DebugStatus::Failed { pod: Some(pod), .. } = status else {
                    panic!("{status:?}");
                };
                assert_eq!(pod.deleted, gone);
                assert_eq!(requests, 3);
            }
        }
    }

    /// Cleaning up a failed debugger must never remove its replacement.
    #[tokio::test]
    async fn a_debug_operation_leaves_a_replacement_pod_alone() {
        let (state, hits) = connected(ServedIndex::default(), |path, _| match path {
            MADE => (200, debugger_exited().replace("made-1", "replacement")),
            _ => (404, "{}".into()),
        })
        .await;
        state
            .debug_operations
            .insert("op".into(), waited_on(DebugOperationType::CopyPod));
        let status = debug_status(&state, "op".into()).await.expect("a status");
        assert!(
            matches!(status, DebugStatus::Failed { pod: None, .. }),
            "{status:?}"
        );
        assert_eq!(hits.lock().unwrap().get(MADE).copied(), Some(1));
        assert!(state.debug_operations.is_empty());
    }

    /// A copy whose debugger exited was forgotten where it stood: every
    /// container of the workload running a second time, for an hour, with
    /// Cancel answering "Operation not found".
    #[tokio::test]
    async fn a_copy_whose_debugger_failed_is_deleted_and_reported_gone() {
        for made in [DebugOperationType::CopyPod, DebugOperationType::NodeDebug] {
            let (status, asked, forgotten) = status_of(made, (200, debugger_exited())).await;
            assert_eq!(
                status,
                DebugStatus::Failed {
                    error: "Container terminated: Completed".into(),
                    pod: Some(MadePod {
                        name: "orders-debug-1".into(),
                        deleted: true,
                    }),
                }
            );
            assert_eq!(asked, 3, "read, deleted, then checked");
            assert!(forgotten);
        }
    }

    /// A reader allowed to create pods and not to delete them: the copy is
    /// still there, and the answer names it rather than saying nothing.
    #[tokio::test]
    async fn a_copy_that_cannot_be_deleted_is_handed_back_by_name() {
        let (status, _, _) =
            status_of(DebugOperationType::CopyPod, failure(403, "Forbidden")).await;
        assert!(
            matches!(
                &status,
                DebugStatus::Failed { pod: Some(MadePod { name, deleted: false }), .. }
                    if name == "orders-debug-1"
            ),
            "{status:?}"
        );
    }

    /// The pod an ephemeral container was added to is the reader's own
    /// workload, not something this app made.
    #[tokio::test]
    async fn an_ephemeral_debugger_that_failed_deletes_nothing() {
        let (status, asked, _) =
            status_of(DebugOperationType::Ephemeral, (200, debugger_exited())).await;
        assert!(
            matches!(status, DebugStatus::Failed { pod: None, .. }),
            "{status:?}"
        );
        assert_eq!(asked, 1, "read, and not deleted");
    }
}
