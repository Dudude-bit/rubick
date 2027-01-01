//! KEDA-shaped CRDs against a real kind cluster.
//!
//! The fixture deliberately has no operator. The app's diagnosis is built from
//! the API objects and must remain useful while the controller is absent.

use std::{fs, path::PathBuf, process::Command};

use kube::api::{ApiResource, DynamicObject, GroupVersionKind, ListParams, Patch, PatchParams};
use kube::config::{KubeConfigOptions, Kubeconfig};
use kube::{Api, Client, Config, ResourceExt};

const GROUP: &str = "keda.sh";
const VERSION: &str = "v1alpha1";
const FIXTURE_MARKER: &str = "# KEDA scaling diagnosis fixtures";

fn context() -> String {
    std::env::var("K8S_GUI_INIT_CONTEXT").unwrap_or_else(|_| "kind-rubick-gui".into())
}

fn namespace() -> String {
    std::env::var("K8S_GUI_INIT_NAMESPACE").unwrap_or_else(|_| "k8s-gui-test".into())
}

struct FixtureGuard {
    path: PathBuf,
    crd_path: PathBuf,
    context: String,
    namespace: String,
    namespace_created: bool,
    cleanup_cluster: bool,
}

impl Drop for FixtureGuard {
    fn drop(&mut self) {
        if let Err(error) = self.cleanup() {
            eprintln!("KEDA fixture cleanup failed: {error}");
        }
    }
}

impl FixtureGuard {
    fn remove_file_if_present(path: &PathBuf, label: &str) -> Result<(), String> {
        match fs::remove_file(path) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(error) => Err(format!("could not remove {label}: {error}")),
        }
    }

    fn cleanup(&mut self) -> Result<(), String> {
        let mut errors = Vec::new();
        let mut keep_manifest = false;
        if self.cleanup_cluster {
            let result = Command::new("kubectl")
                .args([
                    "--context",
                    &self.context,
                    "delete",
                    "--ignore-not-found",
                    "-f",
                    self.path.to_string_lossy().as_ref(),
                ])
                .output();
            match result {
                Ok(deleted) if deleted.status.success() => {
                    self.cleanup_cluster = false;
                }
                Ok(deleted) => {
                    keep_manifest = true;
                    errors.push(format!(
                        "could not delete KEDA fixture: {}",
                        String::from_utf8_lossy(&deleted.stderr)
                    ));
                }
                Err(error) => {
                    keep_manifest = true;
                    errors.push(format!("could not delete KEDA fixture: {error}"));
                }
            }
        }
        if self.namespace_created {
            let result = Command::new("kubectl")
                .args([
                    "--context",
                    &self.context,
                    "delete",
                    "namespace",
                    &self.namespace,
                ])
                .output();
            match result {
                Ok(deleted) if deleted.status.success() => {
                    self.namespace_created = false;
                }
                Ok(deleted) => errors.push(format!(
                    "could not delete fixture namespace: {}",
                    String::from_utf8_lossy(&deleted.stderr)
                )),
                Err(error) => {
                    errors.push(format!("could not delete fixture namespace: {error}"));
                }
            }
        }
        if !keep_manifest {
            if let Err(error) = Self::remove_file_if_present(&self.path, "KEDA fixture manifest") {
                errors.push(error);
            }
        }
        if let Err(error) = Self::remove_file_if_present(&self.crd_path, "KEDA CRD manifest") {
            errors.push(error);
        }
        if errors.is_empty() {
            Ok(())
        } else {
            Err(errors.join("; "))
        }
    }
}

fn apply_fixture(context: &str) -> FixtureGuard {
    let manifest = include_str!("../../../../tests/manifests/k8s-gui-all.yaml");
    let block = manifest
        .split_once(FIXTURE_MARKER)
        .map(|(_, rest)| format!("{FIXTURE_MARKER}{rest}"))
        .expect("KEDA fixture marker");
    let selected_namespace = namespace();
    let block = block.replace(
        "namespace: k8s-gui-test",
        &format!("namespace: {selected_namespace}"),
    );
    let path = std::env::temp_dir().join(format!("rubick-keda-{}.yaml", std::process::id()));
    let crd_path =
        std::env::temp_dir().join(format!("rubick-keda-crds-{}.yaml", std::process::id()));
    let mut guard = FixtureGuard {
        path: path.clone(),
        crd_path: crd_path.clone(),
        context: context.to_string(),
        namespace: selected_namespace.clone(),
        namespace_created: false,
        cleanup_cluster: false,
    };
    fs::write(&path, block).expect("write KEDA fixture");
    for crd in [
        "scaledobjects.keda.sh",
        "scaledjobs.keda.sh",
        "triggerauthentications.keda.sh",
        "clustertriggerauthentications.keda.sh",
    ] {
        let existing = Command::new("kubectl")
            .args([
                "--context",
                context,
                "get",
                "crd",
                crd,
                "--ignore-not-found",
                "-o",
                "name",
            ])
            .output()
            .expect("kubectl get KEDA CRD");
        assert!(
            existing.status.success(),
            "could not read KEDA CRD {crd}: {}",
            String::from_utf8_lossy(&existing.stderr)
        );
        assert!(existing.stdout.is_empty(), "KEDA CRD {crd} already exists");
    }
    let namespace_exists = Command::new("kubectl")
        .args([
            "--context",
            context,
            "get",
            "namespace",
            &selected_namespace,
        ])
        .status()
        .expect("kubectl get namespace");
    if !namespace_exists.success() {
        let created = Command::new("kubectl")
            .args([
                "--context",
                context,
                "create",
                "namespace",
                &selected_namespace,
            ])
            .status()
            .expect("kubectl create namespace");
        assert!(created.success(), "could not create fixture namespace");
        guard.namespace_created = true;
    }
    let existing_hpa = Command::new("kubectl")
        .args([
            "--context",
            context,
            "get",
            "hpa",
            "keda-hpa-healthy",
            "--namespace",
            &selected_namespace,
            "--ignore-not-found",
            "-o",
            "name",
        ])
        .output()
        .expect("kubectl get KEDA fixture HPA");
    assert!(
        existing_hpa.status.success(),
        "could not read KEDA fixture HPA: {}",
        String::from_utf8_lossy(&existing_hpa.stderr)
    );
    assert!(
        existing_hpa.stdout.is_empty(),
        "KEDA fixture HPA keda-hpa-healthy already exists"
    );
    guard.cleanup_cluster = true;
    let crds = fs::read_to_string(&path)
        .expect("read KEDA fixture")
        .split("---")
        .filter(|document| document.contains("kind: CustomResourceDefinition"))
        .collect::<Vec<_>>()
        .join("---");
    fs::write(&crd_path, crds).expect("write KEDA CRDs");
    let crd_apply = Command::new("kubectl")
        .args([
            "--context",
            context,
            "apply",
            "-f",
            crd_path.to_string_lossy().as_ref(),
        ])
        .output()
        .expect("kubectl apply KEDA CRDs");
    assert!(
        crd_apply.status.success(),
        "kubectl apply KEDA CRDs failed: {}",
        String::from_utf8_lossy(&crd_apply.stderr)
    );
    for crd in [
        "scaledobjects.keda.sh",
        "scaledjobs.keda.sh",
        "triggerauthentications.keda.sh",
        "clustertriggerauthentications.keda.sh",
    ] {
        let waited = Command::new("kubectl")
            .args([
                "--context",
                context,
                "wait",
                "--for=condition=Established",
                "--timeout=60s",
                "crd",
                crd,
            ])
            .status()
            .expect("kubectl wait KEDA CRD");
        assert!(waited.success(), "KEDA CRD {crd} was not established");
    }
    let output = Command::new("kubectl")
        .args([
            "--context",
            context,
            "apply",
            "-f",
            path.to_string_lossy().as_ref(),
        ])
        .output()
        .expect("kubectl apply");
    assert!(
        output.status.success(),
        "kubectl apply failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    let _ = fs::remove_file(&crd_path);
    guard
}

async fn client() -> Client {
    k8s_gui_lib::tls::provider();
    let config = Config::from_custom_kubeconfig(
        Kubeconfig::read().expect("kubeconfig"),
        &KubeConfigOptions {
            context: Some(context()),
            ..Default::default()
        },
    )
    .await
    .expect("kubeconfig context");
    Client::try_from(config).expect("client")
}

fn resources(client: Client, plural: &str, kind: &str, namespaced: bool) -> Api<DynamicObject> {
    let resource = ApiResource::from_gvk(&GroupVersionKind::gvk(GROUP, VERSION, kind));
    if namespaced {
        Api::namespaced_with(client, &namespace(), &resource)
    } else {
        let _ = plural;
        Api::all_with(client, &resource)
    }
}

fn field(object: &DynamicObject, path: &[&str]) -> Option<serde_json::Value> {
    let mut value = serde_json::to_value(&object.data).ok()?;
    for key in path {
        value = if let Some(items) = value.as_array() {
            items.get(key.parse::<usize>().ok()?)?.clone()
        } else {
            value.get(*key)?.clone()
        };
    }
    Some(value)
}

#[tokio::test]
#[ignore = "needs the KEDA-shaped fixture on a live kind cluster"]
async fn keda_fixture_keeps_scaling_status_and_redacts_provider_values() {
    let context = context();
    let mut fixture = apply_fixture(&context);
    let client = client().await;
    let ns = namespace();

    let scaled_objects = resources(client.clone(), "scaledobjects", "ScaledObject", true);
    let objects = scaled_objects
        .list(&ListParams::default())
        .await
        .expect("ScaledObject list")
        .items;
    let names: Vec<_> = objects.iter().map(ResourceExt::name_any).collect();
    assert!(names.iter().any(|name| name == "keda-healthy"));
    assert!(names.iter().any(|name| name == "keda-paused"));

    let healthy = scaled_objects
        .get("keda-healthy")
        .await
        .expect("healthy ScaledObject");
    assert_eq!(
        field(&healthy, &["spec", "scaleTargetRef", "name"]),
        Some(serde_json::json!("keda-healthy-target"))
    );
    assert_eq!(
        field(&healthy, &["status", "hpaName"]),
        Some(serde_json::json!("keda-hpa-healthy"))
    );
    let healthy_info =
        k8s_gui_lib::commands::crds::dynamic_object_to_custom_resource_info(&healthy);
    let handed = serde_json::to_string(&healthy_info).expect("safe ScaledObject JSON");
    assert!(!handed.contains("keda-trigger-secret"));
    assert!(!handed.contains("kafka.shop:9092"));

    let paused = scaled_objects
        .get("keda-paused")
        .await
        .expect("paused ScaledObject");
    assert_eq!(
        paused.annotations().get("autoscaling.keda.sh/paused"),
        Some(&"true".to_string())
    );

    let scaled_jobs = resources(client.clone(), "scaledjobs", "ScaledJob", true);
    let failing = scaled_jobs
        .get("keda-failing")
        .await
        .expect("failing ScaledJob");
    assert_eq!(
        field(&failing, &["status", "conditions", "0", "status"]),
        Some(serde_json::json!("False"))
    );
    let failing_info =
        k8s_gui_lib::commands::crds::dynamic_object_to_custom_resource_info(&failing);
    let handed = serde_json::to_string(&failing_info).expect("safe ScaledJob JSON");
    assert!(!handed.contains("keda-job-secret"));

    let hpa_api: Api<DynamicObject> = Api::namespaced_with(
        client.clone(),
        &ns,
        &ApiResource::from_gvk(&GroupVersionKind::gvk(
            "autoscaling",
            "v2",
            "HorizontalPodAutoscaler",
        )),
    );
    hpa_api
        .patch_status(
            "keda-hpa-healthy",
            &PatchParams::default(),
            &Patch::Merge(serde_json::json!({
                "status": {
                    "currentReplicas": 2,
                    "desiredReplicas": 3,
                    "currentMetrics": [{
                        "type": "External",
                        "external": {
                            "metric": { "name": "orders" },
                            "current": { "value": "7" }
                        }
                    }]
                }
            })),
        )
        .await
        .expect("patch HPA status");
    let hpa = hpa_api.get("keda-hpa-healthy").await.expect("fixture HPA");
    assert_eq!(
        field(
            &hpa,
            &[
                "status",
                "currentMetrics",
                "0",
                "external",
                "current",
                "value"
            ]
        ),
        Some(serde_json::json!("7"))
    );
    let hpa_info = k8s_gui_lib::commands::crds::dynamic_object_to_detail_info(&hpa);
    let handed_hpa = serde_json::to_value(&hpa_info).expect("safe HPA JSON");
    assert_eq!(
        handed_hpa["spec"]["metrics"][0]["external"]["metric"]["name"],
        "orders"
    );
    assert_eq!(
        handed_hpa["status"]["currentMetrics"][0]["external"]["current"]["value"],
        "7"
    );
    assert_eq!(
        handed_hpa["spec"]["metrics"][0]["external"]["target"]["value"],
        "10"
    );

    let auth = resources(
        client.clone(),
        "triggerauthentications",
        "TriggerAuthentication",
        true,
    )
    .get("keda-auth")
    .await
    .expect("namespaced TriggerAuthentication");
    let auth_info = k8s_gui_lib::commands::crds::dynamic_object_to_detail_info(&auth);
    let handed = serde_json::to_string(&auth_info).expect("safe TriggerAuthentication JSON");
    assert!(!handed.contains("keda-auth-secret-value"));
    assert!(!handed.contains("secretTargetRef"));

    let cluster_auth = resources(
        client,
        "clustertriggerauthentications",
        "ClusterTriggerAuthentication",
        false,
    )
    .get("keda-cluster-auth")
    .await
    .expect("cluster TriggerAuthentication");
    let cluster_info = k8s_gui_lib::commands::crds::dynamic_object_to_detail_info(&cluster_auth);
    let handed = serde_json::to_string(&cluster_info).expect("safe cluster authentication JSON");
    assert!(!handed.contains("keda-cluster-secret-value"));
    fixture
        .cleanup()
        .expect("clean up KEDA fixture and manifests");
}
