//! Service-specific commands

use k8s_openapi::api::core::v1::Service;
use tauri::State;

use crate::commands::filters::ServiceFilters;
use crate::commands::helpers::{
    delete_resource, get_resource_info, list_in_scope, list_resource_infos,
};
use crate::error::Result;
use crate::resources::ServiceInfo;
use crate::state::AppState;

/// List services with optional filters
#[tauri::command]
pub async fn list_services(
    filters: Option<ServiceFilters>,
    state: State<'_, AppState>,
) -> Result<Vec<ServiceInfo>> {
    let filters = filters.unwrap_or_default();
    let mut services: Vec<ServiceInfo> = crate::client::clock::timed(
        &state.perf,
        "listServices",
        list_resource_infos::<Service, ServiceInfo>(Some(filters.base.clone()), state.clone()),
    )
    .await?;

    // Apply type filter if specified
    if let Some(svc_type) = &filters.service_type {
        services.retain(|s| s.type_.eq_ignore_ascii_case(svc_type));
    }

    Ok(services)
}

list_in_scope!(list_services_in, Service, ServiceInfo);

/// Get a single service by name
#[tauri::command]
pub async fn get_service(
    name: String,
    namespace: Option<String>,
    state: State<'_, AppState>,
) -> Result<ServiceInfo> {
    crate::client::clock::timed(
        &state.perf,
        "getService",
        get_resource_info::<Service, ServiceInfo>(name, namespace, state.clone()),
    )
    .await
}

/// Delete a service
#[tauri::command]
pub async fn delete_service(
    name: String,
    namespace: Option<String>,
    expected_uid: String,
    state: State<'_, AppState>,
) -> Result<()> {
    delete_resource::<Service>(name, namespace, state, expected_uid, None).await
}
