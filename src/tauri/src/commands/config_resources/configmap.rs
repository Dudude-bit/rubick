//! `ConfigMap` commands — list / get / get-data / set-key / delete.

use super::data::ConfigData;
use crate::commands::helpers::{delete_resource, get_resource_info, list_in_scope};
use crate::error::Result;
use crate::resources::ConfigMapInfo;
use crate::state::AppState;
use k8s_openapi::api::core::v1::ConfigMap;
use tauri::State;

list_in_scope!(list_configmaps_in, ConfigMap, ConfigMapInfo);

/// Get a `ConfigMap` by name
#[tauri::command]
pub async fn get_configmap(
    name: String,
    namespace: Option<String>,
    state: State<'_, AppState>,
) -> Result<ConfigMapInfo> {
    crate::client::clock::timed(
        &state.perf,
        "getConfigmap",
        get_resource_info::<ConfigMap, ConfigMapInfo>(name, namespace, state.clone()),
    )
    .await
}

/// Get `ConfigMap` data.
///
/// Redacted through the same door as a Secret's values: nothing stops someone
/// pasting a private key into a `ConfigMap` — it happens — and it carries no
/// `type`, so the PEM-label and key-name nets are the ones that catch it.
///
/// `binaryData` is read too, or a `ConfigMap` holding only binary keys looks
/// empty.
#[tauri::command]
pub async fn get_configmap_data(
    name: String,
    namespace: Option<String>,
    state: State<'_, AppState>,
) -> Result<ConfigData> {
    let configmap: ConfigMap = crate::client::clock::timed(
        &state.perf,
        "getConfigmapData",
        crate::commands::helpers::get_resource(name, namespace, state.clone()),
    )
    .await?;

    Ok(ConfigData::from(&configmap))
}

/// Write one key of a `ConfigMap`, leaving the rest alone.
///
/// A merge patch on that one field rather than a replace of the object (#107).
/// Editing the whole `ConfigMap` as YAML turns a value that is itself JSON
/// into an indentation puzzle where one mis-typed space rewrites a key nobody
/// touched; patching one field cannot do that, and it will not clobber a
/// change somebody else made to a different key in the meantime.
///
/// `binaryData` is deliberately out of scope. A key held there is bytes, and
/// a text box is not the way to edit bytes — the YAML editor still is.
#[tauri::command]
pub async fn set_configmap_key(
    name: String,
    key: String,
    value: String,
    namespace: Option<String>,
    state: State<'_, AppState>,
) -> Result<()> {
    use kube::api::{Patch, PatchParams};

    crate::validation::validate_dns_subdomain(&name)?;
    let patch = key_patch(key, value)?;

    let ctx = crate::commands::helpers::ResourceContext::for_command(&state, namespace)?;
    let api: kube::Api<ConfigMap> = ctx.namespaced_api();

    api.patch(&name, &PatchParams::default(), &Patch::Merge(&patch))
        .await?;
    Ok(())
}

fn key_patch(key: String, value: String) -> Result<serde_json::Value> {
    crate::validation::validate_config_key(&key)?;
    if crate::resources::withheld_in_file(&value) {
        return Err(crate::error::Error::WithheldValue { keys: vec![key] });
    }
    Ok(serde_json::json!({ "data": { key: value } }))
}

/// Delete `ConfigMap`
#[tauri::command]
pub async fn delete_configmap(
    name: String,
    namespace: Option<String>,
    expected_uid: String,
    state: State<'_, AppState>,
) -> Result<()> {
    delete_resource::<ConfigMap>(name, namespace, state, expected_uid, None).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{error::Error, resources::WITHHELD_MARKER};

    /// Pasting a chart into the one-key editor must not store display placeholders in Flux.
    #[test]
    fn keda_key_edits_reject_withheld_values_and_preserve_ordinary_notes() {
        for value in [
            WITHHELD_MARKER.to_string(),
            serde_json::to_string(WITHHELD_MARKER).unwrap(),
            format!("setting: public\n---\n'{WITHHELD_MARKER}'"),
            format!("password: '{WITHHELD_MARKER}'"),
            format!("{{\"{WITHHELD_MARKER}\":123}}"),
        ] {
            assert!(
                matches!(key_patch("values.yaml".into(),value),Err(Error::WithheldValue { keys }) if keys==["values.yaml"])
            );
        }
        let readme = format!("the app prints {WITHHELD_MARKER} for a key");
        assert_eq!(
            key_patch("readme".into(), readme.clone()).unwrap()["data"]["readme"],
            readme
        );
        let text = format!("note: the app prints {WITHHELD_MARKER} for a key");
        assert_eq!(
            key_patch("readme".into(), text.clone()).unwrap()["data"]["readme"],
            text
        );
        let example = format!("example.{WITHHELD_MARKER}: literal");
        assert_eq!(
            key_patch("readme".into(), example.clone()).unwrap()["data"]["readme"],
            example
        );
        for file in [
            format!("password: {WITHHELD_MARKER}\npassword: keep"),
            format!("password: {WITHHELD_MARKER}"),
            format!("password: '{WITHHELD_MARKER}'\nbroken: ["),
        ] {
            assert!(matches!(
                key_patch("values".into(), file),
                Err(Error::WithheldValue { .. })
            ));
        }
    }
}
