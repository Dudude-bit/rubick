//! Temporary CRD fixtures share one create-only path and UID-checked cleanup.

use std::{panic::AssertUnwindSafe, time::Duration};

use futures::FutureExt;
use k8s_openapi::api::core::v1::Node;
use kube::api::{
    ApiResource, DeleteParams, DynamicObject, GroupVersionKind, ListParams, PostParams,
    Preconditions,
};
use kube::config::{KubeConfigOptions, Kubeconfig};
use kube::{Api, Client, Config, ResourceExt};
use serde::Deserialize;
use tokio::time::{sleep, timeout};

#[derive(Clone, Copy)]
pub(super) enum Fixture {
    Keda,
    ExternalSecrets,
}

const CRD_KIND: &str = "CustomResourceDefinition";

async fn client() -> Client {
    k8s_gui_lib::tls::provider();
    let context = std::env::var("K8S_GUI_INIT_CONTEXT").expect("select a dedicated kind context");
    let cluster = context
        .strip_prefix("kind-")
        .expect("only kind contexts are supported");
    let config = Config::from_custom_kubeconfig(
        Kubeconfig::read().expect("kubeconfig"),
        &KubeConfigOptions {
            context: Some(context.clone()),
            ..Default::default()
        },
    )
    .await
    .expect("kubeconfig context");
    assert!(
        matches!(
            config.cluster_url.host(),
            Some("127.0.0.1" | "[::1]" | "localhost")
        ),
        "only a local kind API server is supported"
    );
    let client = Client::try_from(config).expect("client");
    Api::<Node>::all(client.clone())
        .get(&format!("{cluster}-control-plane"))
        .await
        .expect("selected cluster is not the expected kind cluster");
    client
}

pub(super) struct Created {
    pub(super) api: Api<DynamicObject>,
    pub(super) name: String,
    pub(super) uid: String,
    pub(super) kind: String,
    instances: Option<Api<DynamicObject>>,
}

impl Created {
    async fn remove(&self) -> Result<(), String> {
        if let Some(instances) = &self.instances {
            let remaining = instances
                .list_metadata(&ListParams::default().limit(1))
                .await
                .map_err(|error| {
                    format!("check instances before removing {}: {error}", self.name)
                })?;
            if !remaining.items.is_empty() {
                return Err(format!(
                    "refusing to delete {} with other instances",
                    self.name
                ));
            }
        }
        let params = DeleteParams::default().preconditions(Preconditions {
            uid: Some(self.uid.clone()),
            resource_version: None,
        });
        match self.api.delete(&self.name, &params).await {
            Ok(_) => {}
            Err(kube::Error::Api(status)) if status.code == 404 => return Ok(()),
            Err(error) => return Err(format!("delete {}: {error}", self.name)),
        }
        timeout(Duration::from_secs(60), async {
            while let Some(found) = self
                .api
                .get_opt(&self.name)
                .await
                .map_err(|e| e.to_string())?
            {
                if found.uid().as_deref() != Some(self.uid.as_str()) {
                    return Err(format!("{} was replaced", self.name));
                }
                sleep(Duration::from_millis(150)).await;
            }
            Ok(())
        })
        .await
        .map_err(|_| format!("{} is still terminating", self.name))?
    }
}

fn api_for(client: &Client, object: &DynamicObject) -> Api<DynamicObject> {
    let gvk = GroupVersionKind::try_from(object.types.as_ref().expect("kind")).expect("GVK");
    let resource = ApiResource::from_gvk(&gvk);
    match object.namespace() {
        Some(ns) => Api::namespaced_with(client.clone(), &ns, &resource),
        None => Api::all_with(client.clone(), &resource),
    }
}

async fn install(fixture: Fixture, client: &Client, created: &mut Vec<Created>) -> String {
    let (label, group, start, end) = match fixture {
        Fixture::Keda => (
            "keda",
            "keda.sh",
            "# KEDA scaling diagnosis fixtures",
            "# End KEDA fixtures",
        ),
        Fixture::ExternalSecrets => (
            "external-secrets",
            "external-secrets.io",
            "# External Secrets Operator-shaped fixtures",
            "# End External Secrets fixtures",
        ),
    };
    let manifest = include_str!("../../../../tests/manifests/k8s-gui-all.yaml");
    let (_, block) = manifest.split_once(start).expect("fixture marker");
    let (block, _) = block.split_once(end).expect("end of fixture");
    let prefix = std::env::var("K8S_GUI_INIT_NAMESPACE").unwrap_or_else(|_| "k8s-gui-test".into());
    let ns = format!(
        "{prefix}-{label}-{}",
        &uuid::Uuid::new_v4().simple().to_string()[..12]
    );
    let mut objects: Vec<_> = serde_yaml::Deserializer::from_str(&format!("{start}{block}"))
        .map(|doc| DynamicObject::deserialize(doc).expect("fixture object"))
        .collect();
    if matches!(fixture, Fixture::Keda) {
        objects.extend(super::keda::provider_files());
    }
    for object in &mut objects {
        object.metadata.labels.get_or_insert_default().insert(
            "rubick.dudude-bit.dev/fixture".into(),
            format!("{label}-live"),
        );
        let ty = object.types.as_ref().expect("fixture kind");
        match (fixture, ty.kind.as_str()) {
            (_, CRD_KIND) => {
                assert_eq!(object.data["spec"]["group"], group);
                assert!(object.name_any().ends_with(&format!(".{group}")));
                assert!(
                    api_for(client, object)
                        .get_opt(&object.name_any())
                        .await
                        .expect("check CRD")
                        .is_none(),
                    "{} is already installed",
                    object.name_any()
                );
            }
            (Fixture::Keda, "ConfigMap" | "Secret") => {
                assert_eq!(object.name_any(), super::keda::SOURCE);
                object.metadata.namespace = Some(ns.clone());
            }
            (Fixture::Keda, "Deployment") => {
                assert_eq!(object.data["spec"]["replicas"], 0);
                assert_eq!(object.name_any(), "keda-paused-target");
                object.metadata.namespace = Some(ns.clone());
            }
            (
                Fixture::Keda,
                "HorizontalPodAutoscaler" | "ScaledObject" | "ScaledJob" | "TriggerAuthentication",
            )
            | (Fixture::ExternalSecrets, "ExternalSecret" | "SecretStore" | "Secret" | "Pod") => {
                object.metadata.namespace = Some(ns.clone());
            }
            (Fixture::Keda, "ClusterTriggerAuthentication")
            | (Fixture::ExternalSecrets, "ClusterSecretStore") => {
                assert!(object.namespace().is_none());
            }
            _ => panic!("unexpected fixture kind"),
        }
    }
    objects.insert(
        0,
        DynamicObject::new(
            &ns,
            &ApiResource::from_gvk(&GroupVersionKind::gvk("", "v1", "Namespace")),
        )
        .data(serde_json::json!({})),
    );
    for object in objects {
        let api = api_for(client, &object);
        let kind = object.types.as_ref().expect("kind").kind.clone();
        let stored = api
            .create(&PostParams::default(), &object)
            .await
            .expect("create fixture");
        let name = stored.name_any();
        let instances = (kind == CRD_KIND).then(|| {
            let spec = &object.data["spec"];
            let api_resource = ApiResource::from_gvk(&GroupVersionKind::gvk(
                spec["group"].as_str().expect("group"),
                spec["versions"][0]["name"].as_str().expect("version"),
                spec["names"]["kind"].as_str().expect("custom kind"),
            ));
            Api::all_with(client.clone(), &api_resource)
        });
        created.push(Created {
            api: api.clone(),
            name: name.clone(),
            uid: stored.uid().expect("object UID"),
            kind: kind.clone(),
            instances,
        });
        if kind == CRD_KIND {
            timeout(Duration::from_secs(60), async {
                loop {
                    let crd = api.get(&name).await.expect("read CRD");
                    if crd.data["status"]["conditions"]
                        .as_array()
                        .is_some_and(|conditions| {
                            conditions.iter().any(|entry| {
                                entry["type"] == "Established" && entry["status"] == "True"
                            })
                        })
                    {
                        break;
                    }
                    sleep(Duration::from_millis(200)).await;
                }
            })
            .await
            .expect("CRD not established");
        }
    }
    ns
}

impl Fixture {
    pub(super) async fn run(self, verify: impl AsyncFnOnce(&Client, &str, &[Created])) {
        let client = client().await;
        let mut created = Vec::new();
        let result = AssertUnwindSafe(async {
            let ns = install(self, &client, &mut created).await;
            verify(&client, &ns, &created).await;
        })
        .catch_unwind()
        .await;
        let mut errors = Vec::new();
        for item in created.iter().rev() {
            // A failed child deletion must not be bypassed by cascading its parent.
            if !errors.is_empty() && matches!(item.kind.as_str(), CRD_KIND | "Namespace") {
                continue;
            }
            if let Err(error) = item.remove().await {
                errors.push(error);
            }
        }
        assert!(errors.is_empty(), "fixture cleanup failed: {errors:?}");
        if let Err(panic) = result {
            std::panic::resume_unwind(panic);
        }
    }
}
