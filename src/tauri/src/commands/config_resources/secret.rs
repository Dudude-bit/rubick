//! Secret commands — list / get / get-data (decoded) / delete.
//! YAML goes through the generic `get_manifest`, which redacts
//! private keys for every kind.

use super::data::ConfigData;
use crate::commands::helpers::{delete_resource, get_resource_info, list_in_scope};
use crate::error::Result;
use crate::resources::SecretInfo;
use crate::state::AppState;
use k8s_openapi::api::core::v1::Secret;
use tauri::State;

list_in_scope!(list_secrets_in, Secret, SecretInfo);

/// Get a Secret by name
#[tauri::command]
pub async fn get_secret(
    name: String,
    namespace: Option<String>,
    state: State<'_, AppState>,
) -> Result<SecretInfo> {
    crate::client::clock::timed(
        &state.perf,
        "getSecret",
        get_resource_info::<Secret, SecretInfo>(name, namespace, state.clone()),
    )
    .await
}

/// Get decoded Secret data.
///
/// A PEM private key is perfectly valid UTF-8, so decoding every value and
/// offering it for reveal and copy put `tls.key` one click from the
/// clipboard. Withholding happens in `ConfigData::from`, at the one door the
/// values come through, rather than in the component that draws them.
#[tauri::command]
pub async fn get_secret_data(
    name: String,
    namespace: Option<String>,
    state: State<'_, AppState>,
) -> Result<ConfigData> {
    let secret: Secret = crate::client::clock::timed(
        &state.perf,
        "getSecretData",
        crate::commands::helpers::get_resource(name, namespace, state.clone()),
    )
    .await?;
    Ok(ConfigData::from(&secret))
}

/// Delete Secret
#[tauri::command]
pub async fn delete_secret(
    name: String,
    namespace: Option<String>,
    expected_uid: String,
    state: State<'_, AppState>,
) -> Result<()> {
    delete_resource::<Secret>(name, namespace, state, expected_uid, None).await
}
