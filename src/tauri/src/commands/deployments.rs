//! Deployment-specific commands

use crate::commands::filters::ResourceFilters;
use crate::commands::helpers::{
    check_uid, delete_resource, list_in_scope, list_resource_infos, restart_resource,
    scale_resource, ResourceContext,
};
use crate::error::Result;
use crate::resources::{runs_for, DeploymentInfo, Owners, PodInfo};
use crate::state::AppState;
use k8s_openapi::api::apps::v1::{Deployment, ReplicaSet};
use k8s_openapi::api::core::v1::Pod;
use kube::api::{Patch, PatchParams};
use serde::Serialize;
use tauri::State;

/// List deployments with optional filters
#[tauri::command]
pub async fn list_deployments(
    filters: Option<ResourceFilters>,
    state: State<'_, AppState>,
) -> Result<Vec<DeploymentInfo>> {
    crate::client::clock::timed(
        &state.perf,
        "listDeployments",
        list_resource_infos::<Deployment, DeploymentInfo>(filters, state.clone()),
    )
    .await
}

list_in_scope!(list_deployments_in, Deployment, DeploymentInfo);

async fn deployment_detail(
    state: &AppState,
    name: String,
    namespace: Option<String>,
) -> Result<DeploymentInfo> {
    crate::validation::validate_name::<Deployment>(&name)?;
    let ctx = ResourceContext::for_command(state, namespace)?;
    let deployment: Deployment = ctx.namespaced_api().get(&name).await?;
    let mut info = DeploymentInfo::from(&deployment);
    let selector = deployment.spec.as_ref().map(|s| &s.selector);
    info.rollout = crate::commands::workloads::with_own_pods(
        &ctx,
        info.rollout,
        "Deployment",
        &deployment.metadata,
        selector,
    )
    .await;
    Ok(info)
}

/// Get a single deployment by name
#[tauri::command]
pub async fn get_deployment(
    name: String,
    namespace: Option<String>,
    state: State<'_, AppState>,
) -> Result<DeploymentInfo> {
    crate::client::clock::timed(
        &state.perf,
        "getDeployment",
        Box::pin(deployment_detail(&state, name, namespace)),
    )
    .await
}

/// Delete a deployment
#[tauri::command]
pub async fn delete_deployment(
    name: String,
    namespace: Option<String>,
    expected_uid: String,
    state: State<'_, AppState>,
) -> Result<()> {
    delete_resource::<Deployment>(name, namespace, state, expected_uid, None).await
}

/// Scale a deployment
#[tauri::command]
pub async fn scale_deployment(
    name: String,
    replicas: i32,
    namespace: Option<String>,
    expected_uid: String,
    state: State<'_, AppState>,
) -> Result<()> {
    scale_resource::<Deployment>(name, replicas, namespace, state, expected_uid).await
}

/// Restart a deployment (rolling restart)
#[tauri::command]
pub async fn restart_deployment(
    name: String,
    namespace: Option<String>,
    expected_uid: String,
    state: State<'_, AppState>,
) -> Result<()> {
    restart_resource::<Deployment>(name, namespace, state, expected_uid).await
}

/// Update deployment image
#[tauri::command]
pub async fn update_deployment_image(
    name: String,
    container_name: String,
    image: String,
    namespace: Option<String>,
    expected_uid: String,
    state: State<'_, AppState>,
) -> Result<()> {
    crate::validation::validate_name::<Deployment>(&name)?;
    crate::validation::validate_dns_label(&container_name)?;
    let ctx = ResourceContext::for_command(&state, namespace)?;
    let api: kube::Api<Deployment> = ctx.namespaced_api();
    update_image(&api, &name, &container_name, &image, &expected_uid).await
}

async fn update_image(
    api: &kube::Api<Deployment>,
    name: &str,
    container_name: &str,
    image: &str,
    expected_uid: &str,
) -> Result<()> {
    use crate::error::Error;
    use serde_json::json;
    let deployment = api.get(name).await?;
    check_uid("Deployment", &deployment.metadata, expected_uid)?;
    let (index, container) = deployment
        .spec
        .as_ref()
        .and_then(|spec| spec.template.spec.as_ref())
        .and_then(|pod| {
            pod.containers
                .iter()
                .enumerate()
                .find(|(_, c)| c.name == container_name)
        })
        .ok_or_else(|| Error::InvalidInput(format!("Container '{container_name}' not found")))?;
    let container_path = format!("/spec/template/spec/containers/{index}");
    let mut ops = vec![
        json!({"op":"test", "path":"/metadata/uid", "value":expected_uid}),
        json!({"op":"test", "path":format!("{container_path}/name"), "value":container_name}),
    ];
    // A concurrent edit of a sibling or a field unknown to these bindings survives.
    if let Some(previous) = &container.image {
        ops.push(json!({"op":"test", "path":format!("{container_path}/image"), "value":previous}));
    } else {
        let version = deployment
            .metadata
            .resource_version
            .ok_or_else(|| Error::InvalidInput("metadata.resourceVersion".into()))?;
        ops.push(json!({"op":"test", "path":"/metadata/resourceVersion", "value":version}));
    }
    ops.push(json!({"op":"add", "path":format!("{container_path}/image"), "value":image}));
    let patch = serde_json::from_value(serde_json::Value::Array(ops))?;
    api.patch(name, &PatchParams::default(), &Patch::Json::<()>(patch))
        .await?;
    Ok(())
}

/// A Deployment's pods, and the uid of the Deployment they were read for: one
/// made again under its name is another object, and a read of the old one's
/// pods is not an answer about it.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeploymentPods {
    pub uid: String,
    pub pods: Vec<PodInfo>,
}

/// Get deployment pods
#[tauri::command]
pub async fn get_deployment_pods(
    name: String,
    namespace: Option<String>,
    state: State<'_, AppState>,
) -> Result<DeploymentPods> {
    crate::client::clock::timed(
        &state.perf,
        "getDeploymentPods",
        Box::pin(deployment_pods(&state, name, namespace)),
    )
    .await
}

async fn deployment_pods(
    state: &AppState,
    name: String,
    namespace: Option<String>,
) -> Result<DeploymentPods> {
    let ctx = ResourceContext::for_command(state, namespace)?;

    // Its pods are readable when it is not: a deployments fault left the peek
    // without the cause its row told. Matched then by their ReplicaSets' name.
    let deploy_api: kube::Api<Deployment> = ctx.namespaced_api();
    let deployment = match deploy_api.get(&name).await {
        Ok(deployment) => Some(deployment),
        Err(kube::Error::Api(status)) if status.code == 404 => {
            return Err(kube::Error::Api(status).into());
        }
        Err(_) => None,
    };

    // The whole selector, so a Deployment claiming its pods by a set-based
    // requirement returns the pods the controller returns rather than none.
    let params = match &deployment {
        Some(deployment) => kube::api::ListParams::default().labels(
            &crate::resources::Selector::Query(deployment.spec.as_ref().map(|s| &s.selector))
                .query_text()
                .ok_or_else(|| {
                    crate::error::Error::InvalidInput("Deployment has no selector".to_string())
                })?,
        ),
        None => kube::api::ListParams::default(),
    };
    // The pods its ReplicaSets control, by uid: the old pods of a Deployment
    // deleted and made again under its name carry the same labels.
    let (pods_api, sets_api) = (
        ctx.namespaced_api::<Pod>(),
        ctx.namespaced_api::<ReplicaSet>(),
    );
    let (pods, sets) = tokio::join!(pods_api.list(&params), sets_api.list(&params));
    let sets = sets.ok();
    let uid = deployment.as_ref().and_then(|d| d.metadata.uid.as_deref());
    let owners = Owners::of_deployment(&name, uid, sets.as_ref().map(|sets| sets.items.as_slice()));
    let listed = pods?;
    let owned: Vec<&Pod> = listed
        .items
        .iter()
        .filter(|pod| {
            (deployment.is_some() && matches!(owners, Owners::Named(_))) || runs_for(pod, &owners)
        })
        .collect();
    Ok(DeploymentPods {
        uid: uid.unwrap_or_default().to_string(),
        pods: owned.into_iter().map(PodInfo::from).collect(),
    })
}

#[cfg(test)]
mod detail_tests {
    use super::*;
    use crate::client::served::{
        test_server::{connected, failure},
        ServedIndex,
    };
    use crate::resources::Rollout;

    async fn image_request(uid: &str) -> Result<serde_json::Value> {
        use http::{Method, Request, Response};
        use kube::client::Body;
        let (sent, mut requests) = tokio::sync::mpsc::unbounded_channel();
        let service = tower::service_fn(move |request: Request<Body>| {
            let sent = sent.clone();
            async move {
                if request.method() == Method::PATCH {
                    let bytes = request.into_body().collect_bytes().await.unwrap();
                    sent.send(serde_json::from_slice(&bytes).unwrap()).unwrap();
                }
                let original = serde_json::json!({
                    "metadata":{"name":"api","namespace":"shop","uid":"chosen"},
                    "spec":{
                        "selector":{"matchLabels":{"app":"api"}},
                        "template":{"spec":{"containers":[
                            {"name":"sidecar","image":"proxy:1"},
                            {"name":"api","image":"app:1"}
                        ]}}
                    }
                });
                Ok::<_, std::convert::Infallible>(Response::new(Body::from(
                    original.to_string().into_bytes(),
                )))
            }
        });
        let api = kube::Api::namespaced(kube::Client::new(service, "shop"), "shop");
        update_image(&api, "api", "api", "app:2", uid).await?;
        Ok(requests.try_recv().expect("the image patch"))
    }

    /// Updating a single image must not write back a stale copy of the workload.
    #[tokio::test]
    async fn an_image_edit_cannot_overwrite_another_container_or_a_replacement() {
        let body = image_request("chosen").await.unwrap();
        let patch: json_patch::Patch = serde_json::from_value(body).expect("a targeted JSON patch");
        let current = serde_json::json!({
            "metadata":{"uid":"chosen"},
            "spec":{"replicas":9,"template":{"spec":{"containers":[
                {"name":"sidecar","image":"proxy:2"},
                {"name":"api","image":"app:1","futureField":true}
            ]}}}
        });
        let mut after = current.clone();
        json_patch::patch(&mut after, &patch).unwrap();
        let mut expected = current.clone();
        expected["spec"]["template"]["spec"]["containers"][1]["image"] = "app:2".into();
        assert_eq!(after, expected);
        for path in [
            "/metadata/uid",
            "/spec/template/spec/containers/1/name",
            "/spec/template/spec/containers/1/image",
        ] {
            let mut changed = current.clone();
            *changed.pointer_mut(path).unwrap() = "replacement".into();
            let before = changed.clone();
            assert!(json_patch::patch(&mut changed, &patch).is_err(), "{path}");
            assert_eq!(changed, before);
        }
    }

    /// A replacement found by the initial GET must never be patched.
    #[tokio::test]
    async fn an_image_edit_rejects_a_replacement_before_writing() {
        assert!(matches!(
            image_request("previous").await,
            Err(crate::error::Error::NotFound { .. })
        ));
    }

    fn pod(name: &str, replica_set: &str, ready: bool, waiting: &str) -> serde_json::Value {
        let hash = replica_set.rsplit('-').next().unwrap_or_default();
        serde_json::json!({
            "metadata": {
                "name": name,
                "namespace": "shop",
                "labels": { "app": "cart", "pod-template-hash": hash },
                "creationTimestamp": (chrono::Utc::now() - chrono::Duration::seconds(2)).to_rfc3339(),
                "ownerReferences": [{
                    "apiVersion": "apps/v1", "kind": "ReplicaSet",
                    "name": replica_set, "uid": replica_set, "controller": true,
                }],
            },
            "status": {
                "phase": if ready { "Running" } else { "Pending" },
                "conditions": [{ "type": "Ready", "status": if ready { "True" } else { "False" } }],
                "containerStatuses": [{
                    "name": "cart", "image": "cart", "imageID": "", "ready": ready, "restartCount": 0,
                    "state": if ready { serde_json::json!({ "running": {} }) }
                             else { serde_json::json!({ "waiting": { "reason": waiting } }) },
                }],
            },
        })
    }

    /// `cart` the second after Dana scaled it from 3 to 4, as kubectl printed it.
    fn cart() -> String {
        serde_json::json!({
            "apiVersion": "apps/v1", "kind": "Deployment",
            "metadata": { "name": "cart", "namespace": "shop", "uid": "cart", "generation": 3 },
            "spec": {
                "replicas": 4,
                "selector": { "matchLabels": { "app": "cart" } },
                "template": { "metadata": { "labels": { "app": "cart" } } },
            },
            "status": {
                "observedGeneration": 3, "replicas": 4, "updatedReplicas": 4,
                "readyReplicas": 3, "availableReplicas": 3, "unavailableReplicas": 1,
                "conditions": [
                    {
                        "type": "Available", "status": "True",
                        "reason": "MinimumReplicasAvailable",
                        "message": "Deployment has minimum availability.",
                    },
                    {
                        "type": "Progressing", "status": "True",
                        "reason": "NewReplicaSetAvailable",
                        "message": "ReplicaSet \"cart-9df89489c\" has successfully progressed.",
                    },
                ],
            },
        })
        .to_string()
    }

    /// The page, the peek and Share of `cart` with its fourth pod waiting as
    /// `new_pod` says, or with the pod list refused when `new_pod` is empty.
    /// A failing pod of `cart-legacy`, which shares the label, is always there.
    async fn read(new_pod: &'static str) -> Rollout {
        let (state, _) = connected(ServedIndex::default(), move |path, _| match path {
            "/apis/apps/v1/namespaces/shop/deployments/cart" => (200, cart()),
            "/api/v1/namespaces/shop/pods" if new_pod.is_empty() => failure(403, "Forbidden"),
            "/api/v1/namespaces/shop/pods" => (
                200,
                serde_json::json!({
                    "apiVersion": "v1", "kind": "PodList", "metadata": {},
                    "items": [
                        pod("cart-9df89489c-a1", "cart-9df89489c", true, ""),
                        pod("cart-9df89489c-b2", "cart-9df89489c", true, ""),
                        pod("cart-9df89489c-c3", "cart-9df89489c", true, ""),
                        pod("cart-9df89489c-d4", "cart-9df89489c", false, new_pod),
                        pod("cart-legacy-7f9c4-e5", "cart-legacy-7f9c4", false, "CrashLoopBackOff"),
                    ],
                })
                .to_string(),
            ),
            _ => (404, "{}".into()),
        })
        .await;
        deployment_detail(&state, "cart".into(), Some("shop".into()))
            .await
            .expect("the Deployment")
            .rollout
    }

    /// Dana's scale read amber Degraded on the page while the fourth pod was
    /// being created. Fails if the Deployment's own pods are not asked, if a
    /// stuck one is let off, or if another Deployment's pod is counted.
    #[tokio::test]
    async fn a_deployment_scaling_up_reads_coming_up_only_while_its_new_pod_is_starting() {
        assert_eq!(
            read("ContainerCreating").await,
            Rollout::ComingUp {
                available: 3,
                desired: 4
            }
        );
        let short = Rollout::Short {
            available: 3,
            desired: 4,
        };
        assert_eq!(read("ImagePullBackOff").await, short);
    }

    /// Sam deleted big-pull and applied it again with its old pod still
    /// terminating: the new Deployment's Pods tab listed the old pod beside
    /// its own, the `ReplicaSet` of the same name standing in for both. Fails
    /// if a pod is listed under a Deployment that does not control the
    /// `ReplicaSet` controlling it, or if one it does control is dropped.
    #[tokio::test]
    async fn a_deployment_lists_only_the_pods_its_own_replica_sets_control() {
        let mut old = pod("cart-9df89489c-z9", "cart-9df89489c", false, "");
        old["metadata"]["ownerReferences"][0]["uid"] = "rs-of-the-deleted-cart".into();
        old["metadata"]["deletionTimestamp"] = chrono::Utc::now().to_rfc3339().into();
        let pods = serde_json::json!({
            "apiVersion": "v1", "kind": "PodList", "metadata": {},
            "items": [old, pod("cart-9df89489c-a1", "cart-9df89489c", false, "ContainerCreating")],
        })
        .to_string();
        let sets = serde_json::json!({
            "apiVersion": "apps/v1", "kind": "ReplicaSetList", "metadata": {},
            "items": [{
                "metadata": {
                    "name": "cart-9df89489c", "namespace": "shop", "uid": "cart-9df89489c",
                    "ownerReferences": [{
                        "apiVersion": "apps/v1", "kind": "Deployment",
                        "name": "cart", "uid": "cart", "controller": true,
                    }],
                },
            }],
        })
        .to_string();
        let (state, _) = connected(ServedIndex::default(), move |path, _| match path {
            "/apis/apps/v1/namespaces/shop/deployments/cart" => (200, cart()),
            "/api/v1/namespaces/shop/pods" => (200, pods.clone()),
            "/apis/apps/v1/namespaces/shop/replicasets" => (200, sets.clone()),
            _ => (404, "{}".into()),
        })
        .await;

        let listed = deployment_pods(&state, "cart".into(), Some("shop".into()))
            .await
            .expect("the pods");
        assert_eq!(
            listed
                .pods
                .iter()
                .map(|pod| pod.name.as_str())
                .collect::<Vec<_>>(),
            ["cart-9df89489c-a1"]
        );
        assert_eq!(listed.uid, "cart");
    }

    /// lab/api peeked during a deployments 500 lost "1 of 1 pod: migrate
    /// exited" while its row told it from pods that were readable. Fails if a
    /// failed Deployment read takes its pods with it, or lets a namesake's in.
    #[tokio::test]
    async fn a_deployment_that_cannot_be_read_still_lists_its_pods_by_name() {
        let pods = serde_json::json!({
            "apiVersion": "v1", "kind": "PodList", "metadata": {},
            "items": [
                pod("cart-9df89489c-a1", "cart-9df89489c", false, "CrashLoopBackOff"),
                pod("cart-legacy-7f9c4-e5", "cart-legacy-7f9c4", false, "CrashLoopBackOff"),
            ],
        })
        .to_string();
        let (state, _) = connected(ServedIndex::default(), move |path, _| match path {
            "/apis/apps/v1/namespaces/shop/deployments/cart" => failure(500, "InternalError"),
            "/api/v1/namespaces/shop/pods" => (200, pods.clone()),
            _ => (404, "{}".into()),
        })
        .await;

        let listed = deployment_pods(&state, "cart".into(), Some("shop".into()))
            .await
            .expect("the pods, though the Deployment was not read");
        assert_eq!(
            listed
                .pods
                .iter()
                .map(|pod| pod.name.as_str())
                .collect::<Vec<_>>(),
            ["cart-9df89489c-a1"]
        );
        assert_eq!(listed.uid, "", "nobody read which Deployment this is");
    }

    /// The page fell back on the counts in silence when the pod list was
    /// refused, and drew them as confidently as a verdict its pods had
    /// confirmed. Fails if a refused read is taken for pods that were read.
    #[tokio::test]
    async fn a_refused_pod_list_leaves_the_deployment_the_controllers_verdict_alone() {
        assert_eq!(
            read("").await,
            Rollout::PodsUnread {
                controller: Box::new(Rollout::Short {
                    available: 3,
                    desired: 4,
                }),
            }
        );
    }
}
