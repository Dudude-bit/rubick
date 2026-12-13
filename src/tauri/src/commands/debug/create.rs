//! Tauri commands that create a debug session: ephemeral / copy-pod /
//! node-debug.

use std::collections::BTreeMap;
use std::time::{SystemTime, UNIX_EPOCH};

use k8s_openapi::api::core::v1::{
    Capabilities, Container, HostPathVolumeSource, Node, Pod, PodSpec, SecurityContext, Toleration,
    Volume, VolumeMount,
};
use k8s_openapi::apimachinery::pkg::apis::meta::v1::ObjectMeta;
use kube::api::{Api, DeleteParams, Patch, PatchParams};
use tauri::State;

use crate::commands::helpers::{check_uid, ResourceContext, TemporaryPod};
use crate::error::Result;
use crate::state::AppState;
use crate::utils::require_namespace;

use super::types::{
    generate_debug_pod_name, generate_debugger_name, DebugConfig, DebugOperation,
    DebugOperationType,
};

const TRACE: &str = "SYS_PTRACE";

/// The ephemeral container as the API takes it. It states no security
/// context unless the reader asked to trace processes: the capability is
/// outside Pod Security baseline, and added always it had every Debug in a
/// namespace enforcing that level refused.
fn ephemeral_container(name: &str, config: &DebugConfig) -> serde_json::Value {
    let mut container = serde_json::json!({
        "name": name,
        "image": config.image,
        "stdin": true,
        "tty": true,
    });
    if config.trace_processes {
        container["securityContext"] = serde_json::json!({ "capabilities": { "add": [TRACE] } });
    }
    // Add target container if specified (for process namespace sharing)
    if let Some(ref target) = config.target_container {
        container["targetContainerName"] = serde_json::json!(target);
    }
    // Add custom command if specified
    if let Some(ref cmd) = config.command {
        if !cmd.is_empty() {
            container["command"] = serde_json::json!(cmd);
        }
    }
    container
}

/// The debugger container of a pod copy, under the same rule.
fn debugger_container(name: &str, config: &DebugConfig) -> Container {
    Container {
        name: name.to_string(),
        image: Some(config.image.clone()),
        stdin: Some(true),
        tty: Some(true),
        command: config.command.clone(),
        security_context: config.trace_processes.then(|| SecurityContext {
            capabilities: Some(Capabilities {
                add: Some(vec![TRACE.to_string()]),
                ..Default::default()
            }),
            ..Default::default()
        }),
        ..Default::default()
    }
}

// The context and session must belong to the client that sends the POST,
// even if another tab becomes active before the response arrives.
fn debug_context(
    state: &AppState,
    namespace: Option<String>,
) -> Result<(ResourceContext, String, Option<String>)> {
    let _lifecycle = state.cluster_lifecycle.lock();
    let here = state.here()?;
    let session_id = state
        .sessions
        .get(&here.context)
        .map(|session| session.id.clone());
    let ctx = ResourceContext::held(&here.client, namespace, true)?;
    Ok((ctx, here.context, session_id))
}

async fn create_made(api: &Api<Pod>, pod: Pod) -> Result<String> {
    let (guard, uid) = TemporaryPod::create(api, pod, DeleteParams::default()).await?;
    guard.keep();
    Ok(uid)
}

async fn selected_pod(api: &Api<Pod>, name: &str, expected_uid: &str) -> Result<Pod> {
    let pod = api.get(name).await?;
    check_uid("Pod", &pod.metadata, expected_uid)?;
    Ok(pod)
}

fn ephemeral_patch(container_name: &str, config: &DebugConfig, uid: &str) -> serde_json::Value {
    serde_json::json!({
        "metadata": { "uid": uid },
        "spec": {
            "ephemeralContainers": [ephemeral_container(container_name, config)]
        }
    })
}

async fn attach_ephemeral(
    api: &Api<Pod>,
    pod_name: &str,
    container_name: &str,
    config: &DebugConfig,
    pod_uid: &str,
) -> Result<()> {
    let patch = ephemeral_patch(container_name, config, pod_uid);

    api.patch_subresource(
        "ephemeralcontainers",
        pod_name,
        &PatchParams::default(),
        &Patch::Strategic(&patch),
    )
    .await?;
    Ok(())
}

/// Add an ephemeral debug container to an existing pod
#[tauri::command]
pub async fn debug_pod_ephemeral(
    pod_name: String,
    namespace: Option<String>,
    config: DebugConfig,
    expected_uid: String,
    state: State<'_, AppState>,
) -> Result<DebugOperation> {
    crate::validation::validate_name::<Pod>(&pod_name)?;

    let (ctx, context, session_id) = debug_context(&state, namespace)?;
    let api: Api<Pod> = ctx.namespaced_api();
    let ns = require_namespace(ctx.namespace.clone(), "default".to_string())?;

    selected_pod(&api, &pod_name, &expected_uid).await?;
    let pod_uid = expected_uid;

    let container_name = generate_debugger_name();

    attach_ephemeral(&api, &pod_name, &container_name, &config, &pod_uid).await?;

    // Create and store the debug operation
    let operation_id = crate::utils::generate_id("debug");
    let created_at = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();
    let timeout_seconds = config.timeout_seconds.unwrap_or(120);

    let operation = DebugOperation {
        id: operation_id.clone(),
        context,
        session_id,
        operation_type: DebugOperationType::Ephemeral,
        pod_name,
        pod_uid,
        container_name,
        namespace: ns,
        created_at,
        timeout_seconds,
    };

    state
        .debug_operations
        .insert(operation_id, operation.clone());

    Ok(operation)
}

/// Create a copy of a pod with a debug container
#[tauri::command]
pub async fn debug_pod_copy(
    pod_name: String,
    namespace: Option<String>,
    config: DebugConfig,
    expected_uid: String,
    state: State<'_, AppState>,
) -> Result<DebugOperation> {
    crate::validation::validate_name::<Pod>(&pod_name)?;

    let (ctx, context, session_id) = debug_context(&state, namespace)?;
    let api: Api<Pod> = ctx.namespaced_api();
    let ns = require_namespace(ctx.namespace.clone(), "default".to_string())?;

    let original_pod = selected_pod(&api, &pod_name, &expected_uid).await?;

    let debug_pod_name = generate_debug_pod_name(&pod_name);
    let container_name = generate_debugger_name();

    let debug_container = debugger_container(&container_name, &config);

    // Clone and modify the pod spec
    let mut new_spec = original_pod.spec.clone().unwrap_or_default();

    // Clear ephemeral containers - cannot be set on pod creation
    new_spec.ephemeral_containers = None;

    // Clear scheduling constraints to allow rescheduling
    new_spec.node_name = None;
    new_spec.node_selector = None;

    // Enable process namespace sharing if requested
    if config.share_processes {
        new_spec.share_process_namespace = Some(true);
    }

    new_spec.containers.push(debug_container);

    // Set restart policy to Never for debug pods
    new_spec.restart_policy = Some("Never".to_string());

    // Add TTL - auto-terminate after 1 hour
    new_spec.active_deadline_seconds = Some(3600);

    // Get current timestamp for labels
    let created_at = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();

    // Create labels for the debug pod
    let mut labels = BTreeMap::new();
    labels.insert("k8s-gui/debug-pod".to_string(), "true".to_string());
    labels.insert("k8s-gui/created-at".to_string(), created_at.to_string());
    // An annotation: a pod's name can pass the 63 characters a label holds.
    let annotations = BTreeMap::from([("k8s-gui/debug-source".to_string(), pod_name.clone())]);

    let debug_pod = Pod {
        metadata: ObjectMeta {
            name: Some(debug_pod_name.clone()),
            namespace: Some(ns.clone()),
            labels: Some(labels),
            annotations: Some(annotations),
            // Don't copy owner references - we don't want controllers managing this pod
            ..Default::default()
        },
        spec: Some(new_spec),
        ..Default::default()
    };

    let pod_uid = create_made(&api, debug_pod).await?;

    // Create and store the debug operation
    let operation_id = crate::utils::generate_id("debug");
    let timeout_seconds = config.timeout_seconds.unwrap_or(120);

    let operation = DebugOperation {
        id: operation_id.clone(),
        context,
        session_id,
        operation_type: DebugOperationType::CopyPod,
        pod_name: debug_pod_name,
        pod_uid,
        container_name,
        namespace: ns,
        created_at,
        timeout_seconds,
    };

    state
        .debug_operations
        .insert(operation_id, operation.clone());

    Ok(operation)
}

/// Create a privileged debug pod on a specific node
#[tauri::command]
pub async fn debug_node(
    node_name: String,
    namespace: Option<String>,
    config: DebugConfig,
    expected_uid: String,
    state: State<'_, AppState>,
) -> Result<DebugOperation> {
    debug_on_node(&state, node_name, namespace, config, &expected_uid).await
}

async fn debug_on_node(
    state: &AppState,
    node_name: String,
    namespace: Option<String>,
    config: DebugConfig,
    expected_uid: &str,
) -> Result<DebugOperation> {
    crate::validation::validate_name::<Node>(&node_name)?;

    let (ctx, context, session_id) = debug_context(state, namespace)?;
    let api: Api<Pod> = ctx.namespaced_api();
    let ns = require_namespace(ctx.namespace.clone(), "default".to_string())?;

    let node = ctx.cluster_api::<Node>().get_metadata(&node_name).await?;
    check_uid("Node", &node.metadata, expected_uid)?;

    let debug_pod_name = generate_debug_pod_name(&format!("node-{node_name}"));
    let container_name = "debugger".to_string();

    // Build command - default to shell if not specified
    let command = config
        .command
        .unwrap_or_else(|| vec!["/bin/sh".to_string()]);

    // Get current timestamp for labels and operation tracking
    let created_at = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();

    // Create labels
    let mut labels = BTreeMap::new();
    labels.insert("k8s-gui/debug-pod".to_string(), "true".to_string());
    labels.insert("k8s-gui/created-at".to_string(), created_at.to_string());
    // An annotation: a node's name runs to 253 characters, a label to 63.
    let annotations = BTreeMap::from([("k8s-gui/debug-node".to_string(), node_name.clone())]);

    // Create the privileged debug pod
    let debug_pod = Pod {
        metadata: ObjectMeta {
            name: Some(debug_pod_name.clone()),
            namespace: Some(ns.clone()),
            labels: Some(labels),
            annotations: Some(annotations),
            ..Default::default()
        },
        spec: Some(PodSpec {
            node_name: Some(node_name),
            host_pid: Some(true),
            host_network: Some(true),
            host_ipc: Some(true),
            containers: vec![Container {
                name: container_name.clone(),
                image: Some(config.image),
                stdin: Some(true),
                tty: Some(true),
                command: Some(command),
                security_context: Some(SecurityContext {
                    privileged: Some(true),
                    ..Default::default()
                }),
                volume_mounts: Some(vec![VolumeMount {
                    name: "host-root".to_string(),
                    mount_path: "/host".to_string(),
                    read_only: Some(false),
                    ..Default::default()
                }]),
                ..Default::default()
            }],
            volumes: Some(vec![Volume {
                name: "host-root".to_string(),
                host_path: Some(HostPathVolumeSource {
                    path: "/".to_string(),
                    type_: Some("Directory".to_string()),
                }),
                ..Default::default()
            }]),
            restart_policy: Some("Never".to_string()),
            // Add TTL - auto-terminate after 1 hour
            active_deadline_seconds: Some(3600),
            // Tolerate all taints to run on any node
            tolerations: Some(vec![Toleration {
                operator: Some("Exists".to_string()),
                ..Default::default()
            }]),
            ..Default::default()
        }),
        ..Default::default()
    };

    let pod_uid = create_made(&api, debug_pod).await?;

    // Create and store the debug operation
    let operation_id = crate::utils::generate_id("debug");
    let timeout_seconds = config.timeout_seconds.unwrap_or(120);

    let operation = DebugOperation {
        id: operation_id.clone(),
        context,
        session_id,
        operation_type: DebugOperationType::NodeDebug,
        pod_name: debug_pod_name,
        pod_uid,
        container_name,
        namespace: ns,
        created_at,
        timeout_seconds,
    };

    state
        .debug_operations
        .insert(operation_id, operation.clone());

    Ok(operation)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A refusal or a replacement often mentions the subresource in its message.
    /// It must not be reported as a cluster that cannot run a debugger.
    #[tokio::test]
    async fn a_debugger_keeps_the_actual_reason_for_a_refused_patch() {
        use http::{Request, Response};
        use kube::client::Body;
        for (code, reason, expected) in [
            (403, "Forbidden", "PERMISSION_DENIED"),
            (404, "NotFound", "NOT_FOUND"),
            (409, "Conflict", "KUBE_API_ERROR"),
            (422, "Invalid", "KUBE_API_ERROR"),
            (503, "ServiceUnavailable", "NO_ANSWER"),
        ] {
            let service = tower::service_fn(move |_: Request<Body>| async move {
                let status = serde_json::json!({
                    "apiVersion": "v1", "kind": "Status", "status": "Failure",
                    "code": code, "reason": reason, "message": "ephemeralContainers: request rejected"
                });
                Ok::<_, std::convert::Infallible>(
                    Response::builder()
                        .status(code)
                        .body(Body::from(status.to_string().into_bytes()))
                        .unwrap(),
                )
            });
            let api = Api::namespaced(kube::Client::new(service, "shop"), "shop");
            let err = attach_ephemeral(&api, "api", "debugger", &config(false), "chosen")
                .await
                .expect_err("the write was not confirmed");
            assert_eq!(err.code(), expected, "{code}: {err}");
        }
    }

    /// A node with the same name may now be a different machine. No Pod may be created there.
    #[tokio::test]
    async fn node_debug_checks_the_selected_node_before_creating_any_pod() {
        use crate::client::served::{test_server, ServedIndex};
        let (state, hits) = test_server::connected(ServedIndex::default(), |path, _| match path {
            "/api/v1/nodes/node01" => (
                200,
                r#"{"kind":"Node","apiVersion":"v1","metadata":{"name":"node01","uid":"new"}}"#
                    .to_string(),
            ),
            _ => test_server::failure(403, "Forbidden"),
        })
        .await;
        let run = |uid| {
            debug_on_node(
                &state,
                "node01".into(),
                Some("shop".into()),
                config(false),
                uid,
            )
        };
        let replaced = run("old").await;
        assert!(matches!(
            replaced,
            Err(crate::error::Error::NotFound { .. })
        ));
        assert!(run("").await.is_err());
        let creates = || {
            hits.lock()
                .unwrap()
                .get("/api/v1/namespaces/shop/pods")
                .copied()
                .unwrap_or(0)
        };
        assert_eq!(creates(), 0);
        assert!(run("new").await.unwrap_err().is_refusal());
        assert_eq!(creates(), 1);
    }

    /// A failed read cannot authorise a debug pod on an unverified node.
    #[tokio::test]
    async fn node_debug_keeps_a_refused_node_read_without_trying_to_create_a_pod() {
        use crate::client::served::{test_server, ServedIndex};
        let (state, hits) = test_server::connected(ServedIndex::default(), |_, _| {
            test_server::failure(403, "Forbidden")
        })
        .await;
        let failed = debug_on_node(
            &state,
            "node01".into(),
            Some("shop".into()),
            config(false),
            "old",
        )
        .await;
        assert!(failed.unwrap_err().is_refusal());
        let asked = hits.lock().unwrap();
        assert_eq!(asked.get("/api/v1/nodes/node01"), Some(&1));
        assert!(!asked.contains_key("/api/v1/namespaces/shop/pods"));
    }

    /// The initial GET must not hand a new pod to either debug mode.
    #[tokio::test]
    async fn debugging_a_pod_rejects_a_replacement() {
        use crate::client::served::test_server::answering;
        let (client, _) = answering(|_, _| {
            (
                200,
                r#"{"metadata":{"name":"api","namespace":"shop","uid":"replacement"}}"#.to_string(),
            )
        })
        .await;
        let api = Api::namespaced(client, "shop");
        assert!(matches!(
            selected_pod(&api, "api", "previous").await,
            Err(crate::error::Error::NotFound { .. })
        ));
        assert!(selected_pod(&api, "api", "replacement").await.is_ok());
    }

    /// Pin the original UID on the pod, never on the ephemeral container.
    #[test]
    fn an_ephemeral_debugger_is_added_only_to_the_selected_pod() {
        let patch = ephemeral_patch("debugger", &config(false), "chosen");
        assert_eq!(patch["metadata"]["uid"], "chosen");
        assert_eq!(patch["spec"]["ephemeralContainers"][0]["name"], "debugger");
    }

    fn config(trace_processes: bool) -> DebugConfig {
        DebugConfig {
            image: "busybox".into(),
            target_container: Some("app".into()),
            command: None,
            share_processes: true,
            trace_processes,
            timeout_seconds: None,
        }
    }

    /// A namespace enforcing Pod Security baseline refuses a container that
    /// adds `SYS_PTRACE`, and both modes added it always: Debug could not
    /// be used there at all, where `kubectl debug` works.
    #[test]
    fn a_debug_container_asks_for_no_capability_the_reader_did_not() {
        let ephemeral = ephemeral_container("debugger-1", &config(false));
        assert_eq!(ephemeral.get("securityContext"), None, "{ephemeral}");
        assert_eq!(ephemeral["targetContainerName"], "app");
        assert_eq!(
            debugger_container("debugger-1", &config(false)).security_context,
            None
        );
    }

    async fn cleanup_after_lost_create(ours: bool) -> Vec<(http::Method, serde_json::Value)> {
        use http::{Method, Request, Response};
        use kube::client::Body;

        let (sent, mut requests) = tokio::sync::mpsc::unbounded_channel();
        let stored = std::sync::Arc::new(std::sync::Mutex::new(serde_json::Value::Null));
        let service = tower::service_fn(move |request: Request<Body>| {
            let stored = stored.clone();
            let sent = sent.clone();
            async move {
                let method = request.method().clone();
                let bytes = request.into_body().collect_bytes().await.unwrap();
                let body = if bytes.is_empty() {
                    serde_json::Value::Null
                } else {
                    serde_json::from_slice(&bytes).unwrap()
                };
                sent.send((method.clone(), body.clone())).unwrap();
                let (code, reply) = if method == Method::POST {
                    let mut pod = body;
                    if !ours {
                        pod["metadata"]["annotations"] =
                            serde_json::json!({"k8s-gui/creation": "other"});
                    }
                    pod["metadata"]["uid"] = serde_json::json!("stored-uid");
                    *stored.lock().unwrap() = pod;
                    (500, "{}".to_owned())
                } else {
                    (200, stored.lock().unwrap().to_string())
                };
                Ok::<_, std::convert::Infallible>(
                    Response::builder()
                        .status(code)
                        .body(Body::from(reply.into_bytes()))
                        .unwrap(),
                )
            }
        });
        let api: Api<Pod> = Api::namespaced(kube::Client::new(service, "shop"), "shop");
        let mut pod = Pod::default();
        pod.metadata.name = Some("orders-debug-1".into());
        let err = create_made(&api, pod).await.expect_err("nobody answered");
        assert!(err.is_unanswered(), "{err}");
        drop(api);
        let mut log = Vec::new();
        while let Some(request) =
            tokio::time::timeout(std::time::Duration::from_secs(2), requests.recv())
                .await
                .unwrap()
        {
            log.push(request);
        }
        log
    }

    /// A lost create response leaves no UID. Only the matching creation can be removed.
    #[tokio::test]
    async fn a_pod_whose_create_nobody_answered_is_asked_to_go() {
        use http::Method;
        let log = cleanup_after_lost_create(true).await;
        let methods: Vec<_> = log.iter().map(|(method, _)| method.clone()).collect();
        assert_eq!(methods, [Method::POST, Method::GET, Method::DELETE]);
        assert_eq!(log[2].1["preconditions"]["uid"], "stored-uid");
    }

    /// A 5xx does not tell us whether the name already belonged to someone else.
    #[tokio::test]
    async fn a_lost_create_does_not_remove_another_operations_pod() {
        use http::Method;
        let log = cleanup_after_lost_create(false).await;
        let methods: Vec<_> = log.into_iter().map(|(method, _)| method).collect();
        assert_eq!(methods, [Method::POST, Method::GET]);
    }

    /// A refusal is the cluster's own no: nothing was stored, nothing to remove.
    #[tokio::test]
    async fn a_refused_create_leaves_nothing_to_remove() {
        use crate::client::served::test_server::{answering, failure};
        let (client, hits) = answering(|path, _| match path {
            "/api/v1/namespaces/shop/pods" => failure(403, "Forbidden"),
            _ => (200, "{}".into()),
        })
        .await;
        let api: Api<Pod> = Api::namespaced(client, "shop");
        let mut pod = Pod::default();
        pod.metadata.name = Some("orders-debug-1".into());

        let err = create_made(&api, pod).await.expect_err("refused");

        assert!(err.is_refusal(), "{err}");
        tokio::time::sleep(std::time::Duration::from_millis(200)).await;
        assert_eq!(hits.lock().unwrap().len(), 1, "only the create was sent");
    }

    /// Asked for, it is the one capability and nothing beside it.
    #[test]
    fn process_tracing_adds_sys_ptrace_when_the_reader_asks_for_it() {
        let ephemeral = ephemeral_container("debugger-1", &config(true));
        assert_eq!(
            ephemeral["securityContext"],
            serde_json::json!({ "capabilities": { "add": ["SYS_PTRACE"] } })
        );
        let copied = debugger_container("debugger-1", &config(true));
        let context = copied.security_context.expect("a security context");
        assert_eq!(
            context.capabilities.and_then(|c| c.add),
            Some(vec!["SYS_PTRACE".to_string()])
        );
        assert_eq!(context.privileged, None);
    }
}
