//! External Secrets fixtures on a dedicated local kind cluster without an operator.
//!
//! ```text
//! K8S_GUI_INIT_CONTEXT=kind-rubick-gui K8S_GUI_INIT_NAMESPACE=k8s-gui-test \
//!   cargo test -j 2 --test live external_secrets:: -- --ignored --nocapture --test-threads=1
//! ```

use std::time::{Duration, Instant};

use k8s_openapi::api::core::v1::{Event, Pod};
use kube::api::{ApiResource, DynamicObject, GroupVersionKind, ListParams};
use kube::{Api, Client, ResourceExt};

use super::crd_fixture::{Created, Fixture};

const GROUP: &str = "external-secrets.io";
const VERSION: &str = "v1beta1";

fn external_secrets(client: Client, kind: &str, namespace: &str) -> Api<DynamicObject> {
    let resource = ApiResource::from_gvk(&GroupVersionKind::gvk(GROUP, VERSION, kind));
    Api::namespaced_with(client, namespace, &resource)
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
#[ignore = "needs a dedicated local kind cluster without External Secrets"]
async fn external_secrets_fixture_exposes_real_status_and_missing_secret_event() {
    Fixture::ExternalSecrets.run(verify).await;
}

async fn verify(client: &Client, ns: &str, _: &[Created]) {
    let external = external_secrets(client.clone(), "ExternalSecret", ns);
    let rows = external
        .list(&ListParams::default())
        .await
        .expect("ExternalSecret list")
        .items;
    let names: Vec<_> = rows.iter().map(ResourceExt::name_any).collect();
    println!("ExternalSecrets: {names:?}");
    for wanted in ["payments-sync", "payments-failing", "payments-global"] {
        assert!(
            names.iter().any(|name| name == wanted),
            "{wanted} is missing"
        );
    }

    let failing = external
        .get("payments-failing")
        .await
        .expect("failing ExternalSecret");
    assert_eq!(
        field(&failing, &["spec", "target", "name"]),
        Some(serde_json::json!("missing-payments"))
    );
    assert_eq!(
        field(&failing, &["status", "conditions", "0", "status"]),
        Some(serde_json::json!("False"))
    );
    assert_eq!(
        field(&failing, &["status", "conditions", "0", "reason"]),
        Some(serde_json::json!("SecretSyncedError"))
    );

    let ready = external
        .get("payments-sync")
        .await
        .expect("ready ExternalSecret");
    let info = k8s_gui_lib::commands::crds::dynamic_object_to_custom_resource_info(&ready);
    let handed = serde_json::to_string(&info).expect("metadata response");
    assert!(!handed.contains("supersecret-fixture-value"));
    assert!(!handed.contains("should-never-be-rendered"));

    let global = external
        .get("payments-global")
        .await
        .expect("global ExternalSecret");
    assert_eq!(
        field(&global, &["spec", "secretStoreRef", "kind"]),
        Some(serde_json::json!("ClusterSecretStore"))
    );

    let pod_api: Api<Pod> = Api::namespaced(client.clone(), ns);
    let pod = pod_api
        .get("external-secret-waiting")
        .await
        .expect("waiting Pod");
    let secret_name = pod
        .spec
        .as_ref()
        .and_then(|spec| spec.containers.first())
        .and_then(|container| container.env_from.as_ref())
        .and_then(|env| env.first())
        .and_then(|source| source.secret_ref.as_ref())
        .map(|secret| secret.name.clone());
    assert_eq!(secret_name.as_deref(), Some("missing-payments"));

    let events: Api<Event> = Api::namespaced(client.clone(), ns);
    let field_selector = "involvedObject.name=external-secret-waiting".to_string();
    let deadline = Instant::now() + Duration::from_secs(30);
    let mut found = false;
    while Instant::now() < deadline {
        let items = events
            .list(&ListParams::default().fields(&field_selector))
            .await
            .expect("Pod events");
        found = items.items.iter().any(|event| {
            event
                .message
                .as_deref()
                .is_some_and(|message| message.contains("secret \"missing-payments\" not found"))
        });
        if found {
            break;
        }
        tokio::time::sleep(Duration::from_secs(1)).await;
    }
    assert!(found, "kubelet did not report the missing Secret event");
}
