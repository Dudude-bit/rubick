//! Node commands

use crate::commands::filters::ResourceFilters;
use crate::commands::helpers::{
    get_cluster_resource_info, list_cluster_resource_infos, ResourceContext,
};
use crate::drain::{DrainHandle, DrainOptions};
use crate::error::{Error, Result};
use crate::resources::node_budget::{budget, NodeBudget};
use crate::resources::NodeInfo;
use crate::state::AppState;
use k8s_openapi::api::core::v1::{Namespace, Node, Pod};
use kube::api::ListParams;
use serde::{Deserialize, Serialize};
use tauri::State;

/// Node list filters
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NodeFilters {
    pub label_selector: Option<String>,
    pub field_selector: Option<String>,
    pub limit: Option<i64>,
    pub ready_only: Option<bool>,
}

/// The node's resource table: capacity, allocatable, and what the pods on
/// it have reserved and may burst to.
///
/// One cluster-wide list narrowed by `spec.nodeName`. Where that is refused
/// the pods are listed namespace by namespace, and a single refusal there
/// makes the sums unknown rather than smaller.
#[tauri::command]
pub async fn node_resource_budget(name: String, state: State<'_, AppState>) -> Result<NodeBudget> {
    crate::client::clock::timed(
        &state.perf,
        "nodeResourceBudget",
        budget_of_node(&state, name),
    )
    .await
}

async fn budget_of_node(state: &AppState, name: String) -> Result<NodeBudget> {
    crate::validation::validate_dns_subdomain(&name)?;
    let ctx = ResourceContext::for_list(state, None)?;
    let node = ctx.cluster_api::<Node>().get(&name).await?;
    let params = ListParams::default().fields(&format!("spec.nodeName={name}"));

    // A read error that is not a refusal leaves the sums unknown, with the
    // reason in the budget's `error`. An expired session is the exception: it
    // must propagate as `Err`, or the frontend's re-login never fires — it
    // only watches rejected commands for the CREDENTIALS_EXPIRED prefix.
    let unknown = |err: Error| -> Result<NodeBudget> {
        if matches!(err, Error::CredentialsExpired(_)) {
            Err(err)
        } else {
            Ok(budget(&node, None, Vec::new(), Some(err.to_string())))
        }
    };

    match ctx.cluster_api::<Pod>().list(&params).await {
        Ok(list) => return Ok(budget(&node, Some(&list.items), Vec::new(), None)),
        Err(e) => {
            let err = Error::from(e);
            if !err.is_refusal() {
                return unknown(err);
            }
        }
    }

    let namespaces = match ctx
        .cluster_api::<Namespace>()
        .list(&ListParams::default())
        .await
    {
        Ok(list) => list.items,
        Err(e) => return unknown(Error::from(e)),
    };
    let mut pods = Vec::new();
    let mut refused = Vec::new();
    for namespace in namespaces {
        let Some(ns) = namespace.metadata.name else {
            continue;
        };
        let api: kube::Api<Pod> = kube::Api::namespaced(ctx.client.clone(), &ns);
        match api.list(&params).await {
            Ok(list) => pods.extend(list.items),
            Err(e) => {
                let err = Error::from(e);
                if err.is_refusal() {
                    refused.push(ns);
                } else {
                    return unknown(err);
                }
            }
        }
    }
    if refused.is_empty() {
        Ok(budget(&node, Some(&pods), Vec::new(), None))
    } else {
        Ok(budget(&node, None, refused, None))
    }
}

/// List all nodes
#[tauri::command]
pub async fn list_nodes(
    filters: Option<NodeFilters>,
    state: State<'_, AppState>,
) -> Result<Vec<NodeInfo>> {
    let filters = filters.unwrap_or_default();
    let base_filters = ResourceFilters {
        namespace: None,
        label_selector: filters.label_selector.clone(),
        field_selector: filters.field_selector.clone(),
        limit: filters.limit,
    };
    let mut nodes: Vec<NodeInfo> = crate::client::clock::timed(
        &state.perf,
        "listNodes",
        list_cluster_resource_infos::<Node, NodeInfo>(Some(base_filters), state.clone()),
    )
    .await?;

    if filters.ready_only.unwrap_or(false) {
        nodes.retain(|n| n.status.ready);
    }

    Ok(nodes)
}

/// Get a single node by name
#[tauri::command]
pub async fn get_node(name: String, state: State<'_, AppState>) -> Result<NodeInfo> {
    crate::client::clock::timed(
        &state.perf,
        "getNode",
        get_cluster_resource_info::<Node, NodeInfo>(name, state.clone()),
    )
    .await
}

/// Cordon a node (mark as unschedulable)
#[tauri::command]
pub async fn cordon_node(
    context: String,
    name: String,
    session_id: String,
    state: State<'_, AppState>,
) -> Result<()> {
    schedule_on(&state, &context, &session_id, &name, true).await
}

async fn schedule_on(
    state: &AppState,
    context: &str,
    session_id: &str,
    name: &str,
    unschedulable: bool,
) -> Result<()> {
    crate::validation::validate_dns_subdomain(name)?;
    let (client, released) = node_session(state, context.to_owned(), session_id.to_owned())()
        .ok_or_else(|| Error::NotConnected(context.to_owned()))?;
    let write = crate::client::edits::SessionWrite::new(&client, released);
    let api: kube::Api<Node> = kube::Api::all(write.client.clone());

    let patch = serde_json::json!({
        "spec": { "unschedulable": unschedulable }
    });

    let params = kube::api::PatchParams::default();
    let patch = kube::api::Patch::Merge(&patch);
    write
        .answer(context, api.patch(name, &params, &patch))
        .await??;
    Ok(())
}

/// Uncordon a node (mark as schedulable)
#[tauri::command]
pub async fn uncordon_node(
    context: String,
    name: String,
    session_id: String,
    state: State<'_, AppState>,
) -> Result<()> {
    schedule_on(&state, &context, &session_id, &name, false).await
}

/// Start draining a node, and return at once.
///
/// Thin on purpose. The cordon, the surveying and the waiting all belong to
/// the drain itself — see [`crate::drain`], which owns them so that starting
/// one cannot leave a step out. What is left here is the name check, a
/// client, and where to find the one a renewal replaces it with.
///
/// Everything after this arrives as `drain-progress` / `drain-finished`
/// events, including a cordon that was refused.
///
/// The dialog names the connection it opened on. By the time the start
/// arrives, even the same context name may point at another cluster.
#[tauri::command]
pub async fn start_node_drain(
    context: String,
    name: String,
    options: DrainOptions,
    session_id: String,
    state: State<'_, AppState>,
) -> Result<DrainHandle> {
    drain_on(&state, context, name, options, session_id)
}

fn drain_on(
    state: &AppState,
    context: String,
    name: String,
    options: DrainOptions,
    session_id: String,
) -> Result<DrainHandle> {
    crate::validation::validate_dns_subdomain(&name)?;
    let missing = Error::NotConnected(context.clone());
    let current = node_session(state, context, session_id);
    let (_, released) = current().ok_or(missing)?;
    let client = move || current().map(|(held, _)| held);
    Ok(state
        .drain_manager
        .start_bound(client, released.child_token(), name, options))
}

fn node_session(
    state: &AppState,
    context: String,
    session_id: String,
) -> impl Fn() -> Option<(kube::Client, tokio_util::sync::CancellationToken)> + 'static {
    let sessions = state.sessions.clone();
    let lifecycle = state.cluster_lifecycle.clone();
    let clients = state.client_manager.clone();
    move || {
        // A renewal moves the client within this session. A reconnect replaces both.
        let _lifecycle = lifecycle.lock();
        let session = sessions.get(&context)?;
        if session.id != session_id {
            return None;
        }
        Some((
            (*clients.get_client(&context)?).clone(),
            session.released.clone(),
        ))
    }
}

/// Release the first event once the frontend is listening.
///
/// # Errors
///
/// Unknown ids error rather than passing quietly, so a typo in the handle
/// surfaces here and not as a drain that seems to emit nothing.
#[tauri::command]
pub fn node_drain_subscribed(drain_id: String, state: State<'_, AppState>) -> Result<()> {
    state.drain_manager.mark_subscribed(&drain_id)
}

/// Recover a missed ending without opening the start gate.
#[must_use]
#[tauri::command]
pub fn node_drain_active(drain_id: String, state: State<'_, AppState>) -> bool {
    state.drain_manager.is_active(&drain_id)
}

/// Stop asking. Pods already evicted stay evicted — an eviction is not a
/// transaction, and pretending it could be undone would be the worse lie.
#[tauri::command]
pub fn cancel_node_drain(drain_id: String, state: State<'_, AppState>) {
    state.drain_manager.cancel(&drain_id);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::client::served::test_server::{connected, failure};
    use crate::client::served::ServedIndex;
    use crate::drain::{DrainOutcome, DrainReport};
    use crate::state::AppEvent;
    use std::sync::Arc;
    use std::time::Duration;

    fn options() -> DrainOptions {
        DrainOptions {
            ignore_daemonsets: true,
            evict_unmanaged_pods: false,
            evict_pods_with_emptydir: false,
        }
    }

    type Calls = Arc<parking_lot::Mutex<Vec<String>>>;

    fn server(occupied: bool) -> (Arc<kube::Client>, Calls) {
        server_with(occupied, |_| None)
    }

    fn server_with(
        occupied: bool,
        on_request: impl Fn(&str) -> Option<(u16, &'static str)> + Send + Sync + 'static,
    ) -> (Arc<kube::Client>, Calls) {
        use http::{Request, Response};
        use kube::client::Body;
        let calls = Calls::default();
        let heard = calls.clone();
        let service = tower::service_fn(move |request: Request<Body>| {
            let request = crate::client::edits::same_reader(request).unwrap();
            let path = request.uri().path();
            let first = {
                let mut called = heard.lock();
                let unseen = !called.iter().any(|entry| entry == path);
                called.push(path.to_owned());
                unseen
            };
            let body = match path {
                "/api/v1/nodes/node-1" => {
                    r#"{"apiVersion":"v1","kind":"Node","metadata":{"name":"node-1"}}"#
                }
                "/api/v1/pods" if occupied && first => {
                    r#"{"apiVersion":"v1","kind":"PodList","metadata":{},"items":[{"metadata":{"name":"p","namespace":"n","uid":"original","ownerReferences":[{"apiVersion":"apps/v1","kind":"ReplicaSet","name":"rs","uid":"o"}]},"spec":{"containers":[]}}]}"#
                }
                "/api/v1/pods" => {
                    r#"{"apiVersion":"v1","kind":"PodList","metadata":{},"items":[]}"#
                }
                "/api/v1/namespaces/n/pods/p/eviction" => {
                    r#"{"kind":"Status","apiVersion":"v1","status":"Success"}"#
                }
                _ => panic!("unexpected drain request: {path}"),
            };
            let (code, body) = on_request(path).unwrap_or((200, body));
            async move {
                Ok::<_, std::convert::Infallible>(
                    Response::builder()
                        .status(code)
                        .body(Body::from(body.as_bytes().to_vec()))
                        .unwrap(),
                )
            }
        });
        (Arc::new(kube::Client::new(service, "n")), calls)
    }

    fn session(state: &AppState, context: &str) -> String {
        state
            .create_session(&crate::client::ClusterInfo {
                context: context.into(),
                session_id: None,
                server_version: "1.31".into(),
                platform: "linux/amd64".into(),
                git_version: "v1.31.0".into(),
                credentials_expire_at: None,
                connected_through: crate::client::ConnectionPath::Direct,
            })
            .id
    }

    fn identify(state: &AppState, client: &Arc<kube::Client>, uid: &str) -> Option<bool> {
        let mut namespace = Namespace::default();
        namespace.metadata.uid = Some(uid.into());
        let cluster = state.timeline.cluster("prod");
        let _lifecycle = state.cluster_lifecycle.lock();
        crate::commands::timeline::identify(state, "prod", client, &cluster, Ok(namespace))
    }

    /// There can be a long delay before the window receives the change and asks for a fresh connection.
    #[tokio::test]
    async fn a_replaced_cluster_is_offline_for_ordinary_views_before_the_window_reconnects() {
        let state = AppState::new().unwrap();
        let (first, _) = server(false);
        state.client_manager.install("prod", first.clone(), None);
        state.set_current_context(Some("prod".into()));
        session(&state, "prod");
        assert_eq!(identify(&state, &first, "A"), Some(false));
        assert!(state.current_client().is_ok());
        assert_eq!(identify(&state, &first, "B"), Some(true));
        assert!(matches!(
            state.current_client(),
            Err(Error::NotConnected(_))
        ));
        assert!(state.client_manager.get_client("prod").is_none());
        assert!(!state.still_holds("prod", &first));
        assert!(state.client_manager.connected_contexts().is_empty());
        let (next, _) = server(false);
        state.client_manager.install("prod", next.clone(), None);
        session(&state, "prod");
        assert!(Arc::ptr_eq(&state.current_client().unwrap(), &next));
        assert_eq!(state.client_manager.connected_contexts(), ["prod"]);
    }

    /// A namesake behind the same client cannot receive a drain even if the gate is still held.
    #[tokio::test]
    async fn a_cluster_uid_change_cancels_the_unsubscribed_drain_of_a_parked_session() {
        let state = AppState::new().unwrap();
        let mut events = state.subscribe();
        let (handle, calls) = starting(&state, false);
        let client = state.client_of("prod").unwrap();
        let parked = state.sessions.get("prod").unwrap().clone();
        state.set_current_context(Some("other".into()));
        assert_eq!(identify(&state, &client, "A"), Some(false));
        assert_eq!(identify(&state, &client, "B"), Some(true));
        let _ = state.drain_manager.mark_subscribed(&handle.drain_id);
        let mut notices = Vec::new();
        let outcome = tokio::time::timeout(Duration::from_secs(2), async {
            loop {
                let event = events.recv().await.unwrap();
                if event.channel() == "cluster-replaced" {
                    notices.push(serde_json::to_value(&event).unwrap());
                }
                if let AppEvent::DrainFinished {
                    drain_id, outcome, ..
                } = event
                {
                    assert_eq!(drain_id, handle.drain_id);
                    break outcome;
                }
            }
        })
        .await
        .unwrap();
        assert!(
            calls.lock().is_empty(),
            "cordon was sent after the UID changed"
        );
        assert_eq!(outcome, DrainOutcome::Cancelled);
        assert!(parked.released.is_cancelled());
        assert!(!state.sessions.contains_key("prod"));
        assert_eq!(state.get_current_context().as_deref(), Some("other"));
        assert_eq!(
            notices,
            [
                serde_json::json!({"channel":"cluster-replaced","context":"prod","session_id":parked.id})
            ]
        );
    }

    /// A renewal on A is allowed. B revokes both buttons and a late answer from A cannot revoke B.
    #[tokio::test]
    async fn a_cluster_uid_change_survives_renewal_and_allows_a_real_reconnect() {
        let state = AppState::new().unwrap();
        let (first, _) = server(false);
        state.client_manager.install("prod", first.clone(), None);
        let old = session(&state, "prod");
        assert_eq!(identify(&state, &first, "A"), Some(false));
        let (renewed, calls) = server(false);
        state.client_manager.install("prod", renewed.clone(), None);
        state.client_renewed("prod");
        let deadline = crate::client::CredentialDeadline {
            at: chrono::Utc::now() + chrono::Duration::minutes(10),
            entry: 7,
        };
        state
            .client_manager
            .set_credential_deadline("prod", Some(deadline));
        schedule_on(&state, "prod", &old, "node-1", true)
            .await
            .unwrap();
        assert_eq!(calls.lock().len(), 1);
        assert_eq!(identify(&state, &renewed, "B"), Some(true));
        assert!(state.client_manager.credential_deadline("prod").is_none());
        for cordon in [true, false] {
            assert!(matches!(
                schedule_on(&state, "prod", &old, "node-1", cordon).await,
                Err(Error::NotConnected(_))
            ));
        }
        assert_eq!(calls.lock().len(), 1);
        let (fresh, writes) = server(false);
        state.client_manager.install("prod", fresh.clone(), None);
        state.client_replaced("prod");
        let new = session(&state, "prod");
        assert_ne!(old, new);
        assert_eq!(identify(&state, &renewed, "A"), None);
        assert_eq!(identify(&state, &fresh, "B"), Some(false));
        schedule_on(&state, "prod", &new, "node-1", false)
            .await
            .unwrap();
        assert_eq!(writes.lock().len(), 1);
    }

    /// Renewing the same cluster leaves a subscribed operation free to use its new token.
    #[tokio::test]
    async fn a_cluster_uid_change_is_not_inferred_from_renewal_an_empty_uid_or_an_old_client() {
        let state = AppState::new().unwrap();
        let (handle, first) = starting(&state, false);
        let old = state.client_of("prod").unwrap();
        let mut events = state.subscribe();
        assert_eq!(identify(&state, &old, "A"), Some(false));
        let (renewed, current) = server(false);
        state.client_manager.install("prod", renewed.clone(), None);
        state.client_renewed("prod");
        assert_eq!(identify(&state, &old, "B"), None);
        assert_eq!(identify(&state, &renewed, ""), Some(false));
        assert_eq!(identify(&state, &renewed, "A"), Some(false));
        state
            .drain_manager
            .mark_subscribed(&handle.drain_id)
            .unwrap();
        let (outcome, _) = finished(&mut events, &handle.drain_id).await;
        assert_eq!(outcome, DrainOutcome::Drained);
        assert!(first.lock().is_empty());
        assert_eq!(current.lock().len(), 2);
    }

    /// A patch already answered by the old API must not be reported as a lost reply.
    #[tokio::test]
    async fn scheduling_keeps_the_original_answer_when_the_session_ends() {
        for cordon in [true, false] {
            for refused in [true, false] {
                let state = AppState::new().unwrap();
                let id = session(&state, "prod");
                let release = state.sessions.get("prod").unwrap().released.clone();
                let (client, calls) = server_with(false, move |_| {
                    release.cancel();
                    refused.then_some((403, r#"{"apiVersion":"v1","kind":"Status","status":"Failure","reason":"Forbidden","message":"forbidden","code":403}"#))
                });
                state.client_manager.install("prod", client, None);
                let result = schedule_on(&state, "prod", &id, "node-1", cordon).await;
                assert_eq!(*calls.lock(), ["/api/v1/nodes/node-1"]);
                if refused {
                    assert!(result.unwrap_err().is_refusal());
                } else {
                    result.unwrap();
                }
            }
        }
    }

    /// The released session may still have a client, but nothing has left the machine.
    #[tokio::test]
    async fn scheduling_after_release_is_not_an_uncertain_write() {
        let state = AppState::new().unwrap();
        let id = session(&state, "prod");
        let (client, calls) = server(false);
        state.client_manager.install("prod", client, None);
        state.sessions.get("prod").unwrap().released.cancel();
        for cordon in [true, false] {
            assert!(matches!(
                schedule_on(&state, "prod", &id, "node-1", cordon).await,
                Err(Error::NotConnected(_))
            ));
        }
        assert!(calls.lock().is_empty());
    }

    /// A credential refresh may still be waiting when the next session takes the name.
    #[tokio::test]
    async fn scheduling_stops_at_transport_if_the_session_ends_during_refresh() {
        use http::{Request, Response};
        use kube::client::Body;
        let state = AppState::new().unwrap();
        let id = session(&state, "prod");
        let release = state.sessions.get("prod").unwrap().released.clone();
        let calls = Calls::default();
        let heard = calls.clone();
        let service = tower::service_fn(move |request: Request<Body>| {
            let heard = heard.clone();
            release.cancel();
            async move {
                let allowed = crate::client::edits::same_reader(request)?;
                heard.lock().push(allowed.uri().path().to_owned());
                Ok::<_, tower::BoxError>(Response::new(Body::from(
                    br#"{"metadata":{"name":"node-1"}}"#.to_vec(),
                )))
            }
        });
        state
            .client_manager
            .install("prod", Arc::new(kube::Client::new(service, "n")), None);
        let result = schedule_on(&state, "prod", &id, "node-1", true).await;
        assert!(calls.lock().is_empty(), "old session reached the transport");
        assert!(matches!(result, Err(Error::NotConnected(_))), "{result:?}");
    }

    /// Dropping an operation while credentials are still refreshing cannot leave an unknown write.
    #[tokio::test]
    async fn scheduling_waiting_for_transport_is_not_an_uncertain_write() {
        use http::{Request, Response};
        use kube::client::Body;
        let state = AppState::new().unwrap();
        let id = session(&state, "prod");
        let release = state.sessions.get("prod").unwrap().released.clone();
        let service = tower::service_fn(move |request: Request<Body>| {
            let release = release.clone();
            async move {
                release.cancel();
                std::future::pending::<()>().await;
                let _ = crate::client::edits::same_reader(request)?;
                Ok::<_, tower::BoxError>(Response::new(Body::empty()))
            }
        });
        state
            .client_manager
            .install("prod", Arc::new(kube::Client::new(service, "n")), None);
        let result = tokio::time::timeout(
            Duration::from_secs(2),
            schedule_on(&state, "prod", &id, "node-1", false),
        )
        .await
        .unwrap();
        assert!(matches!(result, Err(Error::NotConnected(_))), "{result:?}");
    }

    /// A failed refresh never reached the node. Asking the operator to verify that patch is wrong.
    #[tokio::test]
    async fn scheduling_waiting_for_transport_preserves_a_local_failure() {
        failed_refresh(false).await;
    }

    /// The client deadline includes the queue, where the cluster has not received a PATCH.
    #[tokio::test]
    async fn scheduling_waiting_for_transport_does_not_blame_the_cluster_for_a_local_deadline() {
        failed_refresh(true).await;
    }

    async fn failed_refresh(timeout: bool) {
        use http::{Request, Response};
        use kube::client::Body;
        let state = AppState::new().unwrap();
        let id = session(&state, "prod");
        let service = tower::service_fn(move |_: Request<Body>| async move {
            let cause: tower::BoxError = if timeout {
                Box::new(tower::timeout::error::Elapsed::new())
            } else {
                Box::new(std::io::Error::other("refresh unavailable"))
            };
            Err::<Response<Body>, _>(cause)
        });
        state
            .client_manager
            .install("prod", Arc::new(kube::Client::new(service, "n")), None);
        let error = schedule_on(&state, "prod", &id, "node-1", true)
            .await
            .unwrap_err();
        let reason = if timeout {
            tower::timeout::error::Elapsed::new().to_string()
        } else {
            "refresh unavailable".into()
        };
        assert!(error.said().contains(&reason), "{error:?}");
        assert!(!error.said().contains("READ_DEADLINE"));
        assert!(!error.is_unanswered(), "{error:?}");
    }

    /// A reconnect cannot shorten the API's time to confirm or refuse a dispatched node change.
    #[tokio::test(start_paused = true)]
    async fn scheduling_waits_for_a_late_answer_on_the_original_session() {
        use http::{Request, Response};
        use kube::client::Body;
        for cordon in [true, false] {
            for refused in [true, false] {
                let state = AppState::new().unwrap();
                let id = session(&state, "prod");
                let release = state.sessions.get("prod").unwrap().released.clone();
                let service = tower::service_fn(move |request: Request<Body>| {
                    let release = release.clone();
                    async move {
                        let sent = crate::client::edits::same_reader(request)?;
                        assert_eq!(sent.uri().path(), "/api/v1/nodes/node-1");
                        release.cancel();
                        tokio::time::sleep(crate::client::READ_DEADLINE / 2).await;
                        let (code, body) = if refused {
                            (
                                403,
                                r#"{"status":"Failure","reason":"Forbidden","message":"forbidden","code":403}"#,
                            )
                        } else {
                            (200, r#"{"metadata":{"name":"node-1"}}"#)
                        };
                        Ok::<_, tower::BoxError>(
                            Response::builder()
                                .status(code)
                                .body(Body::from(body.as_bytes().to_vec()))
                                .unwrap(),
                        )
                    }
                });
                state.client_manager.install(
                    "prod",
                    Arc::new(kube::Client::new(service, "n")),
                    None,
                );
                let answer = schedule_on(&state, "prod", &id, "node-1", cordon).await;
                if refused {
                    assert!(answer.unwrap_err().is_refusal());
                } else {
                    answer.unwrap();
                }
            }
        }
    }

    /// Once the patch left the process, cancellation cannot say whether the server stored it.
    #[tokio::test(start_paused = true)]
    async fn a_cluster_uid_change_interrupts_a_cordon_with_an_unknown_outcome() {
        use http::{Request, Response};
        use kube::client::Body;
        let state = AppState::new().unwrap();
        let entered = Arc::new(tokio::sync::Notify::new());
        let seen = entered.clone();
        let service = tower::service_fn(move |request: Request<Body>| {
            let request = crate::client::edits::same_reader(request).unwrap();
            assert_eq!(request.uri().path(), "/api/v1/nodes/node-1");
            let seen = seen.clone();
            async move {
                seen.notify_one();
                std::future::pending::<std::result::Result<Response<Body>, std::convert::Infallible>>().await
            }
        });
        let client = Arc::new(kube::Client::new(service, "n"));
        state.client_manager.install("prod", client.clone(), None);
        let id = session(&state, "prod");
        identify(&state, &client, "A");
        let request = schedule_on(&state, "prod", &id, "node-1", true);
        let change = async {
            entered.notified().await;
            identify(&state, &client, "B");
        };
        let started = tokio::time::Instant::now();
        let (answer, ()) = tokio::time::timeout(
            crate::client::READ_DEADLINE + Duration::from_secs(2),
            async { tokio::join!(request, change) },
        )
        .await
        .expect("a new cluster must release the old request");
        assert!(started.elapsed() >= crate::client::READ_DEADLINE);
        assert!(answer.unwrap_err().is_unanswered());
    }

    /// Either button can be clicked before a same-name reconnect and reach Rust after it.
    #[tokio::test]
    async fn scheduling_refuses_the_replacement_behind_the_same_context() {
        let state = AppState::new().unwrap();
        let (client, calls) = server(false);
        let old = session(&state, "prod");
        state.client_manager.install("prod", client, None);
        session(&state, "prod");
        state.set_current_context(Some("prod".into()));
        for cordon in [true, false] {
            let result = schedule_on(&state, "prod", &old, "node-1", cordon).await;
            assert!(matches!(result, Err(Error::NotConnected(name)) if name == "prod"));
        }
        assert!(calls.lock().is_empty());
    }

    /// The window can have focused another cluster while a node patch was in transit.
    #[tokio::test]
    async fn scheduling_patches_only_the_requested_session_with_the_requested_value() {
        use http::{Request, Response};
        use kube::client::Body;
        let state = AppState::new().unwrap();
        let (other, unrelated) = server(false);
        state.client_manager.install("other", other, None);
        session(&state, "other");
        let id = session(&state, "prod");
        let values = Arc::new(parking_lot::Mutex::new(Vec::new()));
        let received = values.clone();
        let service = tower::service_fn(move |request: Request<Body>| {
            let received = received.clone();
            async move {
                assert_eq!(request.method(), http::Method::PATCH);
                assert_eq!(request.uri().path(), "/api/v1/nodes/node-1");
                let bytes = request.into_body().collect_bytes().await.unwrap();
                let patch: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
                received
                    .lock()
                    .push(patch["spec"]["unschedulable"].as_bool().unwrap());
                Ok::<_, std::convert::Infallible>(Response::new(Body::from(
                    br#"{"metadata":{"name":"node-1"}}"#.to_vec(),
                )))
            }
        });
        state
            .client_manager
            .install("prod", Arc::new(kube::Client::new(service, "n")), None);
        state.set_current_context(Some("other".into()));
        for cordon in [true, false] {
            schedule_on(&state, "prod", &id, "node-1", cordon)
                .await
                .unwrap();
        }
        assert_eq!(*values.lock(), [true, false]);
        assert!(unrelated.lock().is_empty());
    }

    fn starting(state: &AppState, occupied: bool) -> (DrainHandle, Calls) {
        let (client, calls) = server(occupied);
        state.client_manager.install("prod", client, None);
        let handle = drain_on(
            state,
            "prod".into(),
            "node-1".into(),
            options(),
            session(state, "prod"),
        )
        .unwrap();
        (handle, calls)
    }

    async fn finished(
        events: &mut tokio::sync::broadcast::Receiver<AppEvent>,
        id: &str,
    ) -> (DrainOutcome, DrainReport) {
        let result = tokio::time::timeout(Duration::from_secs(9), async {
            loop {
                if let AppEvent::DrainFinished {
                    drain_id,
                    outcome,
                    report,
                    ..
                } = events.recv().await.unwrap()
                {
                    assert_eq!(drain_id, id);
                    return (outcome, report);
                }
            }
        })
        .await
        .unwrap();
        tokio::task::yield_now().await;
        while let Ok(event) = events.try_recv() {
            assert!(!matches!(event, AppEvent::DrainFinished { drain_id, .. } if drain_id == id));
        }
        result
    }

    /// The start command itself may only reach Rust after the dialog's session was released.
    #[tokio::test]
    async fn a_bound_drain_refuses_a_late_start_for_a_previous_session() {
        let state = AppState::new().unwrap();
        let (replacement, calls) = server(false);
        let previous = session(&state, "prod");
        state.client_manager.install("prod", replacement, None);
        session(&state, "prod");
        let refused = drain_on(&state, "prod".into(), "node-1".into(), options(), previous);
        assert!(matches!(refused, Err(Error::NotConnected(name)) if name == "prod"));
        assert_eq!(state.drain_manager.active_drains(), 0);
        assert!(calls.lock().is_empty());
    }

    /// A renewed credential changes the client without changing the connection at the gate.
    #[tokio::test]
    async fn a_bound_drain_uses_the_renewed_client_before_the_first_request() {
        let state = AppState::new().unwrap();
        let mut events = state.subscribe();
        let (handle, first) = starting(&state, false);
        let (renewed, next) = server(false);
        state.client_manager.install("prod", renewed, None);
        state
            .drain_manager
            .mark_subscribed(&handle.drain_id)
            .unwrap();
        state
            .drain_manager
            .mark_subscribed(&handle.drain_id)
            .unwrap();
        let (outcome, _) = finished(&mut events, &handle.drain_id).await;
        assert!(first.lock().is_empty(), "the expired client was reused");
        assert_eq!(
            next.lock().as_slice(),
            ["/api/v1/nodes/node-1", "/api/v1/pods"]
        );
        assert_eq!(outcome, DrainOutcome::Drained);
    }

    /// Cancelling a delayed id after a reconnect must leave a successor's gate alone.
    #[tokio::test]
    async fn a_bound_drain_can_still_be_stopped_by_id_after_a_reconnect() {
        let state = AppState::new().unwrap();
        let mut events = state.subscribe();
        let (old, first) = starting(&state, false);
        let (new, second) = starting(&state, false);
        state.drain_manager.cancel(&old.drain_id);
        state.drain_manager.cancel(&old.drain_id);
        let (outcome, _) = finished(&mut events, &old.drain_id).await;
        assert_eq!(outcome, DrainOutcome::Cancelled);
        assert!(first.lock().is_empty());
        assert_eq!(
            state
                .drain_manager
                .mark_subscribed(&old.drain_id)
                .unwrap_err()
                .code(),
            "NOT_FOUND"
        );
        state.drain_manager.mark_subscribed(&new.drain_id).unwrap();
        let (outcome, _) = finished(&mut events, &new.drain_id).await;
        assert_eq!(outcome, DrainOutcome::Drained);
        assert_eq!(second.lock().len(), 2);
    }

    /// An old dialog can acknowledge its subscription just after a reconnect of the same name.
    #[tokio::test]
    async fn a_bound_drain_stops_before_cordon_if_the_connection_changed_at_the_gate() {
        let state = AppState::new().unwrap();
        let mut events = state.subscribe();
        let (handle, first) = starting(&state, false);
        let (replacement, next) = server(false);
        state.client_manager.install("prod", replacement, None);
        session(&state, "prod");
        assert!(matches!(
            state.drain_manager.mark_subscribed(&handle.drain_id),
            Err(Error::NotFound { kind, name, .. }) if kind == "Drain" && name == handle.drain_id
        ));
        let (outcome, report) = finished(&mut events, &handle.drain_id).await;
        assert!(!report.cordon_unanswered);
        assert!(report.refused.is_empty());
        assert!(
            first.lock().is_empty() && next.lock().is_empty(),
            "a stale drain sent a request"
        );
        assert_eq!(outcome, DrainOutcome::Cancelled);
        assert!(state
            .drain_manager
            .mark_subscribed(&handle.drain_id)
            .is_err());
    }

    /// Losing the session during the first pass must stop even before a later retry is needed.
    #[tokio::test]
    async fn a_bound_drain_checks_the_session_before_survey_and_eviction() {
        for (lose_after, count) in [("/api/v1/nodes/node-1", 1), ("/api/v1/pods", 2)] {
            let state = AppState::new().unwrap();
            let sessions = state.sessions.clone();
            let (client, calls) = server_with(true, move |path| {
                if path == lose_after {
                    sessions.remove("prod");
                }
                None
            });
            let mut events = state.subscribe();
            state.client_manager.install("prod", client, None);
            let handle = drain_on(
                &state,
                "prod".into(),
                "node-1".into(),
                options(),
                session(&state, "prod"),
            )
            .unwrap();
            state
                .drain_manager
                .mark_subscribed(&handle.drain_id)
                .unwrap();
            let (outcome, report) = finished(&mut events, &handle.drain_id).await;
            assert_eq!(calls.lock().len(), count);
            assert_eq!(outcome, DrainOutcome::Cancelled);
            assert_eq!(report.evicted, 0);
        }
    }

    /// Losing a session must wake a drain even when the server deferred its next retry for an hour.
    #[tokio::test]
    async fn a_released_session_drain_interrupts_a_long_retry_without_a_window_event() {
        let state = AppState::new().unwrap();
        let mut events = state.subscribe();
        let (client, calls) = server_with(true, |path| {
            path.ends_with("/eviction").then_some((429, r#"{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"TooManyRequests","code":429,"message":"retry later","details":{"retryAfterSeconds":3600}}"#))
        });
        state.client_manager.install("prod", client, None);
        let handle = drain_on(
            &state,
            "prod".into(),
            "node-1".into(),
            options(),
            session(&state, "prod"),
        )
        .unwrap();
        state
            .drain_manager
            .mark_subscribed(&handle.drain_id)
            .unwrap();
        let progress = tokio::time::timeout(Duration::from_secs(3), events.recv())
            .await
            .unwrap()
            .unwrap();
        assert!(
            matches!(progress, AppEvent::DrainProgress { ref drain_id, attempt: 1, ref report, .. } if *drain_id == handle.drain_id && report.refused.len() == 1)
        );
        state.remove_session("prod");
        let (outcome, report) = tokio::time::timeout(
            Duration::from_secs(1),
            finished(&mut events, &handle.drain_id),
        )
        .await
        .expect("the closed session must wake the drain");
        assert_eq!(outcome, DrainOutcome::Cancelled);
        assert_eq!(report.refused.len(), 1);
        assert_eq!(calls.lock().len(), 3);
    }

    /// Cancelling a drain must not cancel any other operation of the same session.
    #[tokio::test]
    async fn a_released_session_drain_id_never_stops_its_sibling() {
        let state = AppState::new().unwrap();
        let mut events = state.subscribe();
        let (first, original) = starting(&state, false);
        let id = state.sessions.get("prod").unwrap().id.clone();
        let second = drain_on(&state, "prod".into(), "node-1".into(), options(), id).unwrap();
        state.drain_manager.cancel(&first.drain_id);
        let (outcome, _) = finished(&mut events, &first.drain_id).await;
        assert_eq!(outcome, DrainOutcome::Cancelled);
        let (renewed, calls) = server(false);
        state.client_manager.install("prod", renewed, None);
        state
            .drain_manager
            .mark_subscribed(&second.drain_id)
            .unwrap();
        let (outcome, _) = finished(&mut events, &second.drain_id).await;
        assert_eq!(outcome, DrainOutcome::Drained);
        assert!(original.lock().is_empty());
        assert_eq!(calls.lock().len(), 2);
    }

    /// A namesake cluster's empty list is no proof that an evicted pod has left the original node.
    #[tokio::test]
    async fn a_bound_drain_cannot_finish_on_the_next_cluster_or_continue_after_disconnect() {
        enum Change {
            Reconnect,
            Disconnect,
            Renew,
        }
        for change in [Change::Reconnect, Change::Disconnect, Change::Renew] {
            let state = AppState::new().unwrap();
            let mut events = state.subscribe();
            let (handle, first) = starting(&state, true);
            state
                .drain_manager
                .mark_subscribed(&handle.drain_id)
                .unwrap();
            let progress = tokio::time::timeout(Duration::from_secs(3), events.recv())
                .await
                .unwrap()
                .unwrap();
            assert!(
                matches!(progress, AppEvent::DrainProgress { ref drain_id, attempt: 1, ref report, .. } if *drain_id == handle.drain_id && report.leaving == 1)
            );
            let (replacement, next) = server(false);
            if !matches!(change, Change::Renew) {
                state.client_manager.disconnect("prod");
                state.remove_session("prod");
            }
            if !matches!(change, Change::Disconnect) {
                state.client_manager.install("prod", replacement, None);
            }
            if matches!(change, Change::Reconnect) {
                session(&state, "prod");
            }
            let (outcome, report) = finished(&mut events, &handle.drain_id).await;
            assert_eq!(first.lock().len(), 3, "the released connection was reused");
            if matches!(change, Change::Renew) {
                assert_eq!(next.lock().as_slice(), ["/api/v1/pods"]);
                assert_eq!(outcome, DrainOutcome::Drained);
                assert_eq!((report.evicted, report.leaving), (1, 0));
            } else {
                assert!(
                    next.lock().is_empty(),
                    "the next cluster received a drain request"
                );
                assert_eq!(outcome, DrainOutcome::Cancelled);
                assert_eq!((report.evicted, report.leaving), (1, 1));
            }
        }
    }

    /// A missed start response gives the dialog no id it could use to stop an unattended drain.
    #[tokio::test]
    async fn a_bound_drain_without_a_listener_never_cordons_the_node() {
        let state = AppState::new().unwrap();
        let mut events = state.subscribe();
        let (handle, calls) = starting(&state, false);
        assert!(state.drain_manager.is_active(&handle.drain_id));
        assert!(!state.drain_manager.is_active("a-different-drain"));
        let (outcome, _) = finished(&mut events, &handle.drain_id).await;
        assert!(!state.drain_manager.is_active(&handle.drain_id));
        assert!(
            calls.lock().is_empty(),
            "the gate opened without an acknowledgement"
        );
        assert_eq!(outcome, DrainOutcome::Cancelled);
        assert!(state
            .drain_manager
            .mark_subscribed(&handle.drain_id)
            .is_err());
    }

    /// The dialog was opened on prod and the window is on another cluster by
    /// the time the start arrives. The start took the window's cluster, so
    /// the namesake node there was cordoned and its pods evicted. Fails if a
    /// drain asked for one cluster starts on, or so much as asks, another.
    #[tokio::test]
    async fn a_drain_asked_for_another_cluster_is_not_started_on_the_windows() {
        let (state, hits) =
            connected(ServedIndex::default(), |_, _| failure(404, "NotFound")).await;

        let refused = drain_on(
            &state,
            "prod".into(),
            "node-1".into(),
            options(),
            session(&state, "fake"),
        );

        assert!(matches!(
            refused,
            Err(Error::NotConnected(context)) if context == "prod"
        ));
        assert_eq!(state.drain_manager.active_drains(), 0);
        assert!(hits.lock().unwrap().is_empty());
    }

    /// The other half: the cluster asked for is the one cordoned, wherever
    /// the window has got to. Fails if the window's cluster decides anything.
    #[tokio::test]
    async fn a_drain_runs_on_the_cluster_it_was_asked_for() {
        let (state, hits) =
            connected(ServedIndex::default(), |_, _| failure(404, "NotFound")).await;
        state.set_current_context(Some("elsewhere".into()));
        let mut events = state.event_tx.subscribe();

        let handle = drain_on(
            &state,
            "fake".into(),
            "node-1".into(),
            options(),
            session(&state, "fake"),
        )
        .expect("the cluster it names is held");
        state
            .drain_manager
            .mark_subscribed(&handle.drain_id)
            .expect("known");

        loop {
            let event = tokio::time::timeout(Duration::from_secs(5), events.recv())
                .await
                .expect("an ending within five seconds")
                .expect("the channel is open");
            if matches!(event, AppEvent::DrainFinished { .. }) {
                break;
            }
        }
        assert_eq!(
            hits.lock().unwrap().get("/api/v1/nodes/node-1"),
            Some(&1),
            "the cordon went to the cluster the drain names"
        );
    }
}
