//! KEDA-shaped CRDs on a dedicated kind cluster, without an operator.

use kube::api::{ApiResource, DynamicObject, GroupVersionKind, ListParams, Patch, PatchParams};
use kube::{Api, Client, ResourceExt};

use super::crd_fixture::{Created, Fixture};

pub(super) const SOURCE: &str = "keda-provider-settings";

pub(super) fn provider_files() -> [DynamicObject; 2] {
    use base64::{engine::general_purpose::STANDARD, Engine};
    let encoded = STANDARD.encode("user:rubick-provider-copy");
    let wrapped = format!("{}\n{}\n", &encoded[..16], &encoded[16..]);
    [("ConfigMap", "data"), ("Secret", "stringData")].map(|(kind, field)| {
        serde_json::from_value(serde_json::json!({
            "apiVersion":"v1", "kind":kind,
            "metadata":{"name":SOURCE,"annotations":{"related":"rubick-provider-copy"}},
            (field):{
                "values.yaml":"keda:\n  triggers:\n  - type: redis\n    metadata: {password: rubick-provider-copy}\n",
                "backend.conf":"password=rubick-provider-copy",
                "wrapped.txt":wrapped,
                "keep":"public"
            }
        })).expect("configuration source")
    })
}

async fn verify_files(client: &Client, ns: &str, created: &[Created]) {
    use k8s_gui_lib::commands::{helpers::editor_yaml, ConfigData};
    use k8s_gui_lib::resources::{ConfigMapInfo, SecretInfo, WITHHELD_MARKER};
    use k8s_openapi::api::core::v1::{ConfigMap, Secret};
    let cm = Api::<ConfigMap>::namespaced(client.clone(), ns)
        .get(SOURCE)
        .await
        .expect("owned ConfigMap");
    let secret = Api::<Secret>::namespaced(client.clone(), ns)
        .get(SOURCE)
        .await
        .expect("owned Secret");
    for (kind, uid) in [("ConfigMap", cm.uid()), ("Secret", secret.uid())] {
        let own = created
            .iter()
            .find(|entry| entry.kind == kind && entry.name == SOURCE)
            .expect("fixture UID");
        assert_eq!(uid.as_ref(), Some(&own.uid));
    }
    let cm_info = ConfigMapInfo::from(&cm);
    let secret_info = SecretInfo::from(&secret);
    for value in [&cm_info.annotations, &secret_info.annotations] {
        assert_eq!(value["related"], WITHHELD_MARKER);
    }
    for data in [ConfigData::from(&cm), ConfigData::from(&secret)] {
        assert_eq!(data.values.len(), 1);
        assert_eq!(data.values["keep"], "public");
        assert!(data.binary.is_empty());
        assert_eq!(data.withheld.len(), 3);
        for key in ["backend.conf", "values.yaml", "wrapped.txt"] {
            assert_eq!(
                serde_json::to_value(&data.withheld[key]).unwrap()["says"],
                "providerInput"
            );
        }
    }
    for yaml in [editor_yaml(&cm).unwrap(), editor_yaml(&secret).unwrap()] {
        assert!(!yaml.contains("rubick-provider-copy"));
        let shown: serde_json::Value = serde_yaml::from_str(&yaml).unwrap();
        for key in ["backend.conf", "values.yaml", "wrapped.txt"] {
            assert_eq!(shown["data"][key], WITHHELD_MARKER);
        }
    }
}

fn resources(client: &Client, kind: &str, namespace: Option<&str>) -> Api<DynamicObject> {
    let resource = ApiResource::from_gvk(&GroupVersionKind::gvk("keda.sh", "v1alpha1", kind));
    if let Some(ns) = namespace {
        Api::namespaced_with(client.clone(), ns, &resource)
    } else {
        Api::all_with(client.clone(), &resource)
    }
}

#[tokio::test]
#[ignore = "needs a dedicated local kind cluster without KEDA"]
async fn keda_fixture_keeps_scaling_status_and_redacts_provider_values() {
    Fixture::Keda.run(verify).await;
}

async fn verify(client: &Client, ns: &str, created: &[Created]) {
    use k8s_gui_lib::commands::crds::{
        dynamic_object_to_custom_resource_info as list_row, dynamic_object_to_detail_info as detail,
    };
    verify_files(client, ns, created).await;
    let scaled_objects = resources(client, "ScaledObject", Some(ns));
    let rows = scaled_objects
        .list(&ListParams::default())
        .await
        .expect("scalers")
        .items;
    let healthy = rows
        .iter()
        .find(|row| row.name_any() == "keda-healthy")
        .expect("healthy ScaledObject");
    let paused = rows
        .iter()
        .find(|row| row.name_any() == "keda-paused")
        .expect("paused ScaledObject");
    let healthy_info = serde_json::to_value(list_row(healthy)).expect("healthy list row");
    let paused_info = serde_json::to_value(list_row(paused)).expect("paused list row");
    assert_eq!(
        healthy_info["spec"]["scaleTargetRef"]["name"],
        "keda-healthy-target"
    );
    let status = &healthy_info["status"];
    assert_eq!(status["hpaName"], "keda-hpa-healthy");
    assert_eq!(status["conditions"][0]["type"], "Ready");
    assert_eq!(status["conditions"][0]["status"], "True");
    assert_eq!(status["conditions"][1]["type"], "Active");
    assert_eq!(status["conditions"][1]["status"], "True");
    assert_eq!(
        status["conditions"][1]["message"],
        "Scaling is performed because triggers are active"
    );
    assert_eq!(
        status["triggersActivity"]["s0-kafka-orders"]["isActive"],
        true
    );
    assert_eq!(status["health"]["s0-kafka-orders"]["status"], "Happy");
    assert_eq!(
        paused_info["annotations"]["autoscaling.keda.sh/paused"],
        "true"
    );

    let deployments = Api::<k8s_openapi::api::apps::v1::Deployment>::namespaced(client.clone(), ns);
    let target = deployments
        .get("keda-paused-target")
        .await
        .expect("paused target");
    let workload = k8s_gui_lib::resources::DeploymentInfo::from(&target);
    assert_eq!(paused_info["spec"]["scaleTargetRef"]["name"], workload.name);
    assert_eq!(workload.replicas.desired, 0);
    assert_eq!(workload.namespace, ns);

    let failing = resources(client, "ScaledJob", Some(ns))
        .get("keda-failing")
        .await
        .expect("failing ScaledJob");
    let failing_info = serde_json::to_value(list_row(&failing)).expect("failing job row");
    assert_eq!(failing_info["status"]["conditions"][0]["status"], "False");
    assert_eq!(
        failing_info["status"]["conditions"][0]["reason"],
        "ScaledJobCheckFailed"
    );

    assert_eq!(
        failing_info["status"]["conditions"][0]["message"],
        "ScaledJob doesn't have correct triggers specification"
    );
    let created_hpa = created
        .iter()
        .find(|item| item.kind == "HorizontalPodAutoscaler")
        .expect("fixture HPA");
    let hpa_api = &created_hpa.api;
    let current = hpa_api.get(&created_hpa.name).await.expect("owned HPA");
    assert_eq!(current.uid().as_deref(), Some(created_hpa.uid.as_str()));
    let hpa = hpa_api.patch_status(
        &created_hpa.name,
        &PatchParams::default(),
        &Patch::Merge(serde_json::json!({
            "metadata": {"uid": created_hpa.uid, "resourceVersion":current.resource_version().expect("HPA version")},
            "status": {
                "currentReplicas": 2, "desiredReplicas": 3,
                "currentMetrics": [{
                    "type": "External",
                    "external": {
                        "metric": { "name": "s0-kafka-orders" },
                        "current": { "value": "7" }
                    }
                }]
            }
        })),
    ).await.expect("set status on the owned HPA");
    let handed_hpa = serde_json::to_value(detail(&hpa)).expect("HPA detail");
    assert_eq!(
        handed_hpa["spec"]["scaleTargetRef"]["name"],
        healthy_info["spec"]["scaleTargetRef"]["name"]
    );
    assert_eq!(
        handed_hpa["spec"]["metrics"][0]["external"]["metric"]["name"],
        "s0-kafka-orders"
    );
    assert_eq!(
        handed_hpa["status"]["currentMetrics"][0]["external"]["current"]["value"],
        "7"
    );
    assert_eq!(
        handed_hpa["spec"]["metrics"][0]["external"]["target"]["value"],
        "10"
    );
    let auth = resources(client, "TriggerAuthentication", Some(ns))
        .get("keda-auth")
        .await
        .expect("namespaced authentication");
    let cluster_auth = resources(client, "ClusterTriggerAuthentication", None)
        .get("keda-cluster-auth")
        .await
        .expect("cluster authentication");
    let safe = serde_json::json!({
        "scaledObjects":[healthy_info,paused_info],
        "scaledJobs":[failing_info],
        "triggerAuthentications":[detail(&auth)],
        "clusterTriggerAuthentications":[detail(&cluster_auth)],
        "hpa":handed_hpa,
        "workload":workload,
        "details":[detail(healthy),detail(paused),detail(&failing)]
    });
    let text = safe.to_string();
    for sentinel in [
        "keda-trigger-secret",
        "kafka.shop:9092",
        "keda-job-secret",
        "keda-auth-secret-value",
        "keda-cluster-secret-value",
        "secretTargetRef",
        "sqs.example.invalid",
    ] {
        assert!(
            !text.contains(sentinel),
            "provider data in a converted object"
        );
    }
}
