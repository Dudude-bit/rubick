//! Conversions from kube types to the frontend-facing structs.

use std::collections::BTreeMap;

use k8s_openapi::apiextensions_apiserver::pkg::apis::apiextensions::v1::CustomResourceDefinition;
use kube::api::DynamicObject;
use kube::ResourceExt;

use crate::utils::Moment;

use super::types::{
    CrdAcceptedNames, CrdCondition, CrdDetailInfo, CrdInfo, CrdVersionInfo,
    CustomResourceDetailInfo, CustomResourceInfo, OwnerReferenceInfo, PrinterColumn,
};

impl From<&CustomResourceDefinition> for CrdInfo {
    fn from(crd: &CustomResourceDefinition) -> Self {
        let spec = &crd.spec;
        let names = &spec.names;

        let storage_version = spec.versions.iter().find(|v| v.storage).map_or_else(
            || {
                spec.versions
                    .first()
                    .map(|v| v.name.clone())
                    .unwrap_or_default()
            },
            |v| v.name.clone(),
        );

        CrdInfo {
            name: crd.name_any(),
            uid: crd.uid().unwrap_or_default(),
            group: spec.group.clone(),
            kind: names.kind.clone(),
            plural: names.plural.clone(),
            scope: spec.scope.clone(),
            version: storage_version,
            short_names: names.short_names.clone().unwrap_or_default(),
            categories: names.categories.clone().unwrap_or_default(),
            created_at: crd.creation_timestamp().map(|t| t.moment()),
        }
    }
}

impl From<&CustomResourceDefinition> for CrdDetailInfo {
    fn from(crd: &CustomResourceDefinition) -> Self {
        let spec = &crd.spec;
        let names = &spec.names;
        let status = crd.status.as_ref();

        let versions: Vec<CrdVersionInfo> = spec
            .versions
            .iter()
            .map(|v| {
                let schema = v
                    .schema
                    .as_ref()
                    .and_then(|s| s.open_api_v3_schema.as_ref())
                    .and_then(|s| serde_json::to_value(s).ok());

                let columns: Vec<PrinterColumn> = v
                    .additional_printer_columns
                    .as_ref()
                    .map(|cols| {
                        cols.iter()
                            .map(|c| PrinterColumn {
                                name: c.name.clone(),
                                column_type: c.type_.clone(),
                                json_path: c.json_path.clone(),
                                description: c.description.clone(),
                                priority: c.priority,
                            })
                            .collect()
                    })
                    .unwrap_or_default();

                CrdVersionInfo {
                    name: v.name.clone(),
                    served: v.served,
                    storage: v.storage,
                    deprecated: v.deprecated.unwrap_or(false),
                    deprecation_warning: v.deprecation_warning.clone(),
                    schema,
                    additional_printer_columns: columns,
                }
            })
            .collect();

        let conditions: Vec<CrdCondition> = status
            .and_then(|s| s.conditions.as_ref())
            .map(|conds| {
                conds
                    .iter()
                    .map(|c| CrdCondition {
                        condition_type: c.type_.clone(),
                        status: c.status.clone(),
                        reason: c.reason.clone(),
                        message: c.message.clone(),
                        last_transition_time: c.last_transition_time.as_ref().map(Moment::moment),
                    })
                    .collect()
            })
            .unwrap_or_default();

        let accepted = status.and_then(|s| s.accepted_names.as_ref()).map_or_else(
            || CrdAcceptedNames {
                kind: names.kind.clone(),
                plural: names.plural.clone(),
                singular: names.singular.clone(),
                short_names: names.short_names.clone().unwrap_or_default(),
                categories: names.categories.clone().unwrap_or_default(),
                list_kind: names.list_kind.clone(),
            },
            |a| CrdAcceptedNames {
                kind: a.kind.clone(),
                plural: a.plural.clone(),
                singular: a.singular.clone(),
                short_names: a.short_names.clone().unwrap_or_default(),
                categories: a.categories.clone().unwrap_or_default(),
                list_kind: a.list_kind.clone(),
            },
        );

        CrdDetailInfo {
            name: crd.name_any(),
            uid: crd.uid().unwrap_or_default(),
            group: spec.group.clone(),
            kind: names.kind.clone(),
            plural: names.plural.clone(),
            singular: names.singular.clone().unwrap_or_default(),
            scope: spec.scope.clone(),
            versions,
            short_names: names.short_names.clone().unwrap_or_default(),
            categories: names.categories.clone().unwrap_or_default(),
            labels: crd.labels().clone(),
            annotations: without_kubectl(crate::resources::annotations_of(&crd.metadata)),
            conditions,
            created_at: crd.creation_timestamp().map(|t| t.moment()),
            accepted_names: accepted,
        }
    }
}

/// Fields shared by `CustomResourceInfo` and `CustomResourceDetailInfo`.
/// Extracted into one struct so the two `dynamic_object_to_*` functions
/// don't duplicate the metadata-extraction logic.
struct CommonResourceFields {
    name: String,
    namespace: Option<String>,
    uid: String,
    api_version: String,
    kind: String,
    spec: serde_json::Value,
    status: Option<serde_json::Value>,
    labels: BTreeMap<String, String>,
    annotations: BTreeMap<String, String>,
    created_at: Option<chrono::DateTime<chrono::Utc>>,
    owner_references: Vec<OwnerReferenceInfo>,
    /// Every other top-level field, judged with the two above.
    rest: serde_json::Value,
}

/// External Secrets keeps values and credentials inside an ordinary CRD
/// `spec`. The generic CRD page and YAML editor use the same conversion door,
/// so strip those fields before either shape can leave Rust.
pub(super) fn redact_external_secrets_value(object: &mut serde_json::Value) {
    let Some(fields) = object.as_object_mut() else {
        return;
    };
    let group = fields
        .get("apiVersion")
        .and_then(serde_json::Value::as_str)
        .and_then(|version| version.split_once('/').map(|(group, _)| group));
    if group != Some("external-secrets.io") {
        return;
    }
    let kind = fields
        .get("kind")
        .and_then(serde_json::Value::as_str)
        .unwrap_or_default()
        .to_string();
    let Some(spec) = fields.get_mut("spec") else {
        return;
    };
    redact_external_secrets_spec(spec, kind.as_str());
}

fn redact_external_secrets_spec(spec: &mut serde_json::Value, kind: &str) {
    let Some(spec) = spec.as_object_mut() else {
        return;
    };
    match kind {
        "ExternalSecret" => {
            spec.remove("data");
            spec.remove("dataFrom");
            if let Some(template) = spec
                .get_mut("target")
                .and_then(serde_json::Value::as_object_mut)
                .and_then(|target| target.get_mut("template"))
                .and_then(serde_json::Value::as_object_mut)
            {
                template.remove("data");
                template.remove("stringData");
            }
            spec.remove("provider");
        }
        "SecretStore" | "ClusterSecretStore" => {
            if let Some(provider) = spec.get_mut("provider") {
                let names = provider
                    .as_object()
                    .map(|providers| {
                        providers
                            .keys()
                            .map(|name| (name.clone(), serde_json::Value::Null))
                            .collect()
                    })
                    .unwrap_or_default();
                *provider = serde_json::Value::Object(names);
            }
        }
        _ => {}
    }
}

/// Annotations without kubectl's own bookkeeping, which these pages leave out.
fn without_kubectl(mut annotations: BTreeMap<String, String>) -> BTreeMap<String, String> {
    annotations.retain(|key, _| !key.starts_with("kubectl.kubernetes.io"));
    annotations
}

fn extract_common_fields(obj: &DynamicObject) -> CommonResourceFields {
    let owner_references = obj
        .metadata
        .owner_references
        .as_ref()
        .map(|refs| {
            refs.iter()
                .map(|r| OwnerReferenceInfo {
                    api_version: r.api_version.clone(),
                    kind: r.kind.clone(),
                    name: r.name.clone(),
                    uid: r.uid.clone(),
                    controller: r.controller,
                })
                .collect()
        })
        .unwrap_or_default();

    // What the object says, judged once by the rule that withholds a private
    // key: a key map at the top level, and every string of `spec` and `status`.
    let mut rest = obj.data.clone();
    if let Some(fields) = rest.as_object_mut() {
        if let Some(types) = &obj.types {
            fields.insert(
                "apiVersion".to_string(),
                serde_json::Value::String(types.api_version.clone()),
            );
            fields.insert(
                "kind".to_string(),
                serde_json::Value::String(types.kind.clone()),
            );
        }
    }
    let mut inputs = if obj.labels().is_empty() && obj.annotations().is_empty() {
        crate::resources::KedaInputs::default()
    } else {
        crate::resources::KedaInputs::for_resource(&rest).unwrap_or_default()
    };
    crate::resources::redact_with_inputs(&mut rest, &mut inputs);
    if let Some(fields) = rest.as_object_mut() {
        fields.remove("apiVersion");
        fields.remove("kind");
    }
    if obj
        .types
        .as_ref()
        .and_then(|types| types.api_version.split_once('/').map(|(group, _)| group))
        == Some("external-secrets.io")
    {
        let kind = obj
            .types
            .as_ref()
            .map(|types| types.kind.as_str())
            .unwrap_or_default();
        if let Some(spec) = rest.get_mut("spec") {
            redact_external_secrets_spec(spec, kind);
        }
    }
    let mut take = |field: &str| rest.as_object_mut().and_then(|fields| fields.remove(field));
    let (spec, status) = (take("spec"), take("status"));

    let mut fields = CommonResourceFields {
        name: obj.name_any(),
        namespace: obj.namespace(),
        uid: obj.metadata.uid.clone().unwrap_or_default(),
        api_version: obj
            .types
            .as_ref()
            .map(|t| t.api_version.clone())
            .unwrap_or_default(),
        kind: obj
            .types
            .as_ref()
            .map(|t| t.kind.clone())
            .unwrap_or_default(),
        spec: spec.unwrap_or(serde_json::Value::Null),
        status,
        labels: obj.labels().clone(),
        annotations: without_kubectl(crate::resources::annotations_of(&obj.metadata)),
        created_at: obj.creation_timestamp().map(|t| t.moment()),
        owner_references,
        rest,
    };
    inputs.metadata("", &mut fields.labels);
    inputs.metadata(&fields.kind, &mut fields.annotations);
    fields
}

#[must_use]
pub fn dynamic_object_to_custom_resource_info(obj: &DynamicObject) -> CustomResourceInfo {
    let f = extract_common_fields(obj);
    CustomResourceInfo {
        name: f.name,
        namespace: f.namespace,
        uid: f.uid,
        resource_version: obj.metadata.resource_version.clone(),
        api_version: f.api_version,
        kind: f.kind,
        spec: f.spec,
        status: f.status,
        labels: f.labels,
        annotations: f.annotations,
        created_at: f.created_at,
        generation: obj.metadata.generation,
        owner_references: f.owner_references,
    }
}

#[must_use]
pub fn dynamic_object_to_detail_info(obj: &DynamicObject) -> CustomResourceDetailInfo {
    let f = extract_common_fields(obj);
    CustomResourceDetailInfo {
        name: f.name,
        namespace: f.namespace,
        uid: f.uid,
        api_version: f.api_version,
        kind: f.kind,
        spec: f.spec,
        status: f.status,
        labels: f.labels,
        annotations: f.annotations,
        created_at: f.created_at,
        generation: obj.metadata.generation,
        owner_references: f.owner_references,
        finalizers: obj.metadata.finalizers.clone().unwrap_or_default(),
        resource_version: obj.metadata.resource_version.clone(),
        fields: match f.rest {
            serde_json::Value::Object(fields) => fields.into_iter().collect(),
            _ => BTreeMap::new(),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// The list acts on this definition and its Events tab filters by the same UID.
    #[test]
    fn a_definition_carries_its_uid() {
        let crd: CustomResourceDefinition = serde_json::from_value(json!({
            "apiVersion": "apiextensions.k8s.io/v1",
            "kind": "CustomResourceDefinition",
            "metadata": { "name": "widgets.demo.io", "uid": "4afe41e6" },
            "spec": {
                "group": "demo.io",
                "names": { "kind": "Widget", "plural": "widgets" },
                "scope": "Namespaced",
                "versions": [],
            },
        }))
        .expect("a definition this test wrote");
        assert_eq!(CrdDetailInfo::from(&crd).uid, "4afe41e6");
        let row = serde_json::to_value(CrdInfo::from(&crd)).unwrap();
        assert_eq!(row["uid"], "4afe41e6");
    }

    /// An annotation edited from a list must be conditional on the exact version read.
    #[test]
    fn a_listed_custom_resource_carries_the_same_resource_version_as_the_detail() {
        let obj: DynamicObject = serde_json::from_value(json!({
            "apiVersion": "demo.io/v1", "kind": "Widget",
            "metadata": { "name": "api", "namespace": "shop", "uid": "w1", "resourceVersion": "014abc" },
        })).unwrap();
        let list = serde_json::to_value(dynamic_object_to_custom_resource_info(&obj)).unwrap();
        let detail = serde_json::to_value(dynamic_object_to_detail_info(&obj)).unwrap();
        assert_eq!(list["resourceVersion"], "014abc");
        assert_eq!(list["resourceVersion"], detail["resourceVersion"]);
    }

    /// An `EndpointSlice` keeps its endpoints at the top level; without them
    /// its peek read "No spec" about an object full of addresses.
    #[test]
    fn a_payload_kept_at_the_top_level_is_carried_beside_spec_and_status() {
        let obj: DynamicObject = serde_json::from_value(json!({
            "apiVersion": "discovery.k8s.io/v1",
            "kind": "EndpointSlice",
            "metadata": { "name": "kube-dns-f2mvh", "namespace": "kube-system" },
            "addressType": "IPv4",
            "endpoints": [{ "addresses": ["10.0.0.5"] }],
        }))
        .expect("object");
        let detail = dynamic_object_to_detail_info(&obj);
        assert_eq!(
            detail.fields.keys().map(String::as_str).collect::<Vec<_>>(),
            ["addressType", "endpoints"]
        );
        assert_eq!(detail.fields["addressType"], json!("IPv4"));
        assert_eq!(detail.spec, serde_json::Value::Null);
    }

    /// A Flux `HelmRelease` keeps its chart's values in `spec`, and the list
    /// row, the watch, the page and the peek carried `spec` and `status` as
    /// read. Fails if a key in either leaves on the row or the detail, or if
    /// what stood beside it does not.
    #[test]
    fn a_custom_resources_spec_and_status_leave_without_a_private_key() {
        const KEY: &str = include_str!("../../../tests/fixtures/leaf.key.pem");
        let obj: DynamicObject = serde_json::from_value(json!({
            "apiVersion": "helm.toolkit.fluxcd.io/v2",
            "kind": "HelmRelease",
            "metadata": { "name": "web", "namespace": "shop" },
            "spec": { "chart": "web", "values": { "tls": { "key": KEY } } },
            "status": { "lastAttemptedValues": KEY, "observedGeneration": 3 },
            "signing": [KEY],
        }))
        .expect("an object this test wrote");

        let row = dynamic_object_to_custom_resource_info(&obj);
        let detail = dynamic_object_to_detail_info(&obj);
        let marker = crate::resources::WITHHELD_MARKER;
        for (spec, status) in [(&row.spec, &row.status), (&detail.spec, &detail.status)] {
            assert_eq!(spec["values"]["tls"]["key"], marker);
            assert_eq!(spec["chart"], "web");
            let status = status.as_ref().expect("a status");
            assert_eq!(status["lastAttemptedValues"], marker);
            assert_eq!(status["observedGeneration"], 3);
        }
        assert_eq!(detail.fields["signing"], json!([marker]));
        assert_eq!(detail.fields.len(), 1, "spec and status are not repeated");
    }

    /// A custom resource's page and peek are built from this, beside the
    /// YAML tab that withholds the same key. Fails if the record a tool
    /// keeps in an annotation, or a key map at the top level, carries it.
    #[test]
    fn a_custom_resource_is_handed_over_without_a_private_key() {
        const KEY: &str = include_str!("../../../tests/fixtures/leaf.key.pem");
        let original = json!({ "kind": "Bundle", "data": { "client.key": KEY } });
        let obj: DynamicObject = serde_json::from_value(json!({
            "apiVersion": "demo.io/v1",
            "kind": "Bundle",
            "metadata": {
                "name": "edge",
                "annotations": { "kapp.k14s.io/original": original.to_string(), "team": "edge" },
            },
            "data": { "client.key": KEY, "ca.crt": "not a key" },
        }))
        .expect("an object this test wrote");

        let row = dynamic_object_to_custom_resource_info(&obj);
        let detail = dynamic_object_to_detail_info(&obj);
        for annotations in [&row.annotations, &detail.annotations] {
            assert_eq!(annotations["team"], "edge");
            assert!(annotations["kapp.k14s.io/original"].contains("\"client.key\":\"<withheld"));
            assert!(!annotations["kapp.k14s.io/original"].contains("PRIVATE KEY"));
        }
        assert_eq!(
            detail.fields["data"]["client.key"],
            crate::resources::WITHHELD_MARKER
        );
        assert_eq!(detail.fields["data"]["ca.crt"], "not a key");
    }

    /// External Secrets can place provider credentials and the values it will
    /// write under an ordinary CRD spec. Generic CRD pages must never hand
    /// those fields to the webview, even when they are not PEM private keys.
    #[test]
    fn an_external_secret_never_hands_provider_or_target_values_to_the_screen() {
        let obj: DynamicObject = serde_json::from_value(json!({
            "apiVersion": "external-secrets.io/v1beta1",
            "kind": "ExternalSecret",
            "metadata": {"name": "payments-sync", "namespace": "shop"},
            "spec": {
                "target": {
                    "name": "payments",
                    "template": {"data": {"credential": "supersecret-fixture-value"}}
                },
                "provider": {"vault": {"token": "provider-secret-value"}},
                "data": [{"remoteRef": {"key": "remote-secret"}}]
            }
        }))
        .expect("an ExternalSecret fixture");

        let row = dynamic_object_to_custom_resource_info(&obj);
        let detail = dynamic_object_to_detail_info(&obj);
        let handed = format!("{row:?}{detail:?}");
        assert!(!handed.contains("supersecret-fixture-value"));
        assert!(!handed.contains("provider-secret-value"));
        assert!(!handed.contains("remote-secret"));
    }

    /// The same row goes out on every watch tick. One template must not expand to a marker per argument.
    #[test]
    fn keda_scaled_job_templates_do_not_inflate_the_watch_payload() {
        let obj:DynamicObject=serde_json::from_value(json!({
            "apiVersion":"keda.sh/v1alpha1","kind":"ScaledJob","metadata":{"name":"worker","namespace":"shop"},
            "spec":{"jobTargetRef":{"parallelism":2,"backoffLimit":0,"template":{"spec":{"containers":[{
                "name":"worker","args":vec!["x";24000]
            }]}}},"triggers":[{"type":"kafka","metadata":{"topic":"internal-queue-value"}}]}
        })).unwrap();
        let row = dynamic_object_to_custom_resource_info(&obj);
        let bytes = crate::state::perf::wire_len(&row);
        assert!(bytes <= crate::state::perf::IPC_TARGET_BYTES, "{bytes} B");
        assert_eq!(
            row.spec["jobTargetRef"]["template"],
            crate::resources::WITHHELD_MARKER
        );
        assert_eq!(row.spec["jobTargetRef"]["parallelism"], 2);
        assert_eq!(row.spec["jobTargetRef"]["backoffLimit"], 0);
        let yaml = crate::commands::helpers::editor_yaml(&obj).unwrap();
        assert!(yaml.contains(crate::resources::WITHHELD_MARKER));
        assert!(!yaml.contains("internal-queue-value"));
    }

    /// Per-trigger limits are too late when a watch sends several maps as a single row.
    #[test]
    fn keda_masks_all_large_maps_within_one_watch_budget() {
        let fields: serde_json::Map<String, serde_json::Value> = (0..5000)
            .map(|i| (format!("k{i:04}"), json!("x")))
            .collect();
        let triggers = vec![json!({"type":"external","metadata":fields}); 4];
        let obj:DynamicObject=serde_json::from_value(json!({
            "apiVersion":"keda.sh/v1alpha1","kind":"ScaledObject","metadata":{"name":"worker","namespace":"shop"},
            "spec":{"triggers":triggers}
        })).unwrap();
        let row = dynamic_object_to_custom_resource_info(&obj);
        let bytes = crate::state::perf::wire_len(&row);
        assert!(bytes <= crate::state::perf::IPC_TARGET_BYTES, "{bytes} B");
        let triggers = row.spec["triggers"].as_array().unwrap();
        assert_eq!(triggers.len(), 4);
        assert!(
            triggers
                .iter()
                .all(|t| t["type"] == "external"
                    && t["metadata"] == crate::resources::WITHHELD_MARKER)
        );
    }

    /// A template may put a second copy of the provider input in an annotation.
    #[test]
    fn keda_provider_copies_are_hidden_on_the_same_objects_metadata() {
        let obj: DynamicObject = serde_json::from_value(json!({
            "apiVersion":"keda.sh/v1alpha1","kind":"ScaledObject",
            "metadata":{"name":"worker","annotations":{"copy":"prefix test-provider-value","keep":"ordinary"},
                        "labels":{"instance":"test-provider-value","app":"worker"}},
            "spec":{"triggers":[{"type":"redis","metadata":{"password":"test-provider-value"}}]}
        })).unwrap();
        let row = dynamic_object_to_custom_resource_info(&obj);
        let detail = dynamic_object_to_detail_info(&obj);
        let yaml = crate::commands::helpers::editor_yaml(&obj).unwrap();
        for rendered in [
            serde_json::to_string(&row).unwrap(),
            serde_json::to_string(&detail).unwrap(),
            yaml,
        ] {
            assert!(rendered.contains("ordinary"));
            assert!(rendered.contains("worker"));
            assert!(!rendered.contains("test-provider-value"));
        }
    }

    /// Pause controls typed by the controller must survive a matching secret or scaler option.
    #[test]
    fn keda_pause_controls_do_not_turn_into_withheld_credentials() {
        for (kind, key, value) in [
            ("ScaledObject", "paused", "false"),
            ("ScaledObject", "paused-scale-in", "0"),
            ("ScaledObject", "paused-scale-out", "F"),
            ("ScaledJob", "paused", "FALSE"),
            ("ScaledObject", "paused-replicas", "0"),
        ] {
            let name = format!("autoscaling.keda.sh/{key}");
            let obj: DynamicObject = serde_json::from_value(json!({
                "apiVersion":"keda.sh/v1alpha1","kind":kind,
                "metadata":{"name":"worker","annotations":{(name.clone()):value,"copy":value}},
                "spec":{"triggers":[{"type":"redis","metadata":{"password":value}}]}
            }))
            .unwrap();
            let row = dynamic_object_to_custom_resource_info(&obj);
            let detail = dynamic_object_to_detail_info(&obj);
            let yaml = crate::commands::helpers::editor_yaml(&obj).unwrap();
            let shown: serde_json::Value = serde_yaml::from_str(&yaml).unwrap();
            assert_eq!(row.annotations[&name], value);
            assert_eq!(row.annotations["copy"], crate::resources::WITHHELD_MARKER);
            assert_eq!(row.annotations, detail.annotations);
            assert_eq!(shown["metadata"]["annotations"][&name], value);
            assert_eq!(
                shown["metadata"]["annotations"]["copy"],
                crate::resources::WITHHELD_MARKER
            );
        }
    }

    /// Templates can also put a provider identifier in a label or annotation name.
    #[test]
    fn keda_provider_copies_as_metadata_keys_do_not_leave_the_crd() {
        let obj: DynamicObject = serde_json::from_value(json!({
            "apiVersion":"keda.sh/v1alpha1","kind":"ScaledObject",
            "metadata":{"name":"worker","labels":{"redis-internal":"on","keep":"shown"},
                        "annotations":{"shop.io/redis-internal":"on","keep":"shown"}},
            "spec":{"triggers":[{"type":"redis","metadata":{"address":"redis-internal"}}]}
        }))
        .unwrap();
        let row = dynamic_object_to_custom_resource_info(&obj);
        let detail = dynamic_object_to_detail_info(&obj);
        let yaml = crate::commands::helpers::editor_yaml(&obj).unwrap();
        for shown in [
            serde_json::to_string(&row).unwrap(),
            serde_json::to_string(&detail).unwrap(),
            yaml,
        ] {
            assert!(!shown.contains("redis-internal"));
            assert!(shown.contains("shown"));
        }
    }

    /// A Flux release exposes the same chart inputs as a Helm release, including a parent chart's copies.
    #[test]
    fn keda_inputs_in_a_nested_helm_release_protect_sibling_values_and_metadata() {
        let nested = json!({"keda":{"triggers":[{"type":"redis","metadata":{"password":"test-provider-value"}}]}});
        for values in [nested.clone(), json!({"worker":nested})] {
            let mut values = values;
            values["backend"] = json!({"password":"test-provider-value","keep":"ordinary"});
            let obj: DynamicObject = serde_json::from_value(json!({
                "apiVersion":"helm.toolkit.fluxcd.io/v2","kind":"HelmRelease",
                "metadata":{"name":"worker","annotations":{"copy":"token test-provider-value"}},
                "spec":{"values":values}
            }))
            .unwrap();
            let row = dynamic_object_to_custom_resource_info(&obj);
            let detail = dynamic_object_to_detail_info(&obj);
            let yaml = crate::commands::helpers::editor_yaml(&obj).unwrap();
            assert_eq!(
                row.spec["values"]["backend"]["password"],
                crate::resources::WITHHELD_MARKER
            );
            for rendered in [
                serde_json::to_string(&row).unwrap(),
                serde_json::to_string(&detail).unwrap(),
                yaml,
            ] {
                assert!(rendered.contains("ordinary"));
                assert!(!rendered.contains("test-provider-value"));
            }
        }
    }

    /// KEDA trigger metadata and authentication specs can contain credentials,
    /// even when their values do not look like PEM keys. Generic CRD responses
    /// must remove them before list, detail or YAML reaches the webview.
    #[test]
    fn a_keda_object_never_hands_trigger_or_authentication_values_to_the_screen() {
        let obj: DynamicObject = serde_json::from_value(json!({
            "apiVersion": "keda.sh/v1alpha1",
            "kind": "ScaledObject",
            "metadata": {"name": "payments-scaler", "namespace": "shop"},
            "spec": {
                "scaleTargetRef": {"name": "payments"},
                "jobTargetRef": {"template": {"spec": {"containers": [{"image": "private-image"}]}}},
                "triggers": [{
                    "type": "kafka",
                    "metadata": {"bootstrapServers": "kafka.shop:9092", "password": "keda-trigger-secret"},
                    "authenticationRef": {"name": "payments-auth"}
                }]
            }
        }))
        .expect("a KEDA fixture");

        let row = dynamic_object_to_custom_resource_info(&obj);
        let detail = dynamic_object_to_detail_info(&obj);
        let handed = format!("{row:?}{detail:?}");
        assert!(!handed.contains("keda-trigger-secret"));
        assert!(!handed.contains("kafka.shop:9092"));
        assert!(!handed.contains("private-image"));
        assert!(handed.contains("payments-auth"));
        let yaml = crate::commands::helpers::editor_yaml(&obj).expect("redacted YAML");
        assert!(!yaml.contains("keda-trigger-secret"));
        assert!(!yaml.contains("kafka.shop:9092"));
        assert!(!yaml.contains("private-image"));

        let auth: DynamicObject = serde_json::from_value(json!({
            "apiVersion": "keda.sh/v1alpha1",
            "kind": "TriggerAuthentication",
            "metadata": {"name": "payments-auth", "namespace": "shop"},
            "spec": {"secretTargetRef": [{"parameter": "password", "name": "payments", "key": "token"}]}
        }))
        .expect("a TriggerAuthentication fixture");
        let auth_detail = dynamic_object_to_detail_info(&auth);
        assert!(!format!("{auth_detail:?}").contains("secretTargetRef"));
        assert!(format!("{auth_detail:?}").contains("payments"));
    }
}
