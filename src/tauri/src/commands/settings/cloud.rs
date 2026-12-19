//! Cloud auth profile commands — GCP profiles, Azure profiles, kubeconfig
//! context bindings, CLI tool paths and the kubeconfig path override.

use crate::auth::AuthProvider;
use crate::config::{AppConfig, AzureProfile, CliPathsConfig, ContextBinding, GcpProfile};
use crate::error::{Error, Result};
use serde::{Deserialize, Serialize};

use super::helpers::{read_config, update_config, with_config};

// --- GCP profiles -----------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GcpProfileInfo {
    pub name: String,
    pub profile: GcpProfile,
}

#[tauri::command]
pub async fn list_gcp_profiles() -> Result<Vec<GcpProfileInfo>> {
    read_config(move |config| {
        config
            .cloud
            .gcp_profiles
            .iter()
            .map(|(name, profile)| GcpProfileInfo {
                name: name.clone(),
                profile: profile.clone(),
            })
            .collect()
    })
    .await
}

#[tauri::command]
pub async fn save_gcp_profile(name: String, profile: GcpProfile) -> Result<()> {
    with_config(move |config| {
        config
            .cloud
            .gcp_profiles
            .insert(name, profile.clean_empty_strings());
    })
    .await
}

#[tauri::command]
pub async fn delete_gcp_profile(name: String) -> Result<()> {
    with_config(move |config| {
        config.cloud.gcp_profiles.remove(&name);
        // Also remove any context bindings using this profile
        for binding in config.cloud.context_bindings.values_mut() {
            if binding.gcp_profile.as_ref() == Some(&name) {
                binding.gcp_profile = None;
            }
        }
    })
    .await
}

#[tauri::command]
pub async fn test_gcp_profile(name: String) -> Result<String> {
    use crate::auth::GcpGkeAuth;

    let config = AppConfig::load()?;
    let profile = config.cloud.gcp_profiles.get(&name);

    let service_account_path = profile
        .and_then(|p| p.service_account_key_path.clone())
        .map(std::path::PathBuf::from);

    let auth = GcpGkeAuth::new(service_account_path);

    match auth.authenticate().await {
        Ok(result) => {
            let expires = result.expires_at.map_or_else(
                || "unknown".to_string(),
                |t| t.format("%Y-%m-%d %H:%M:%S UTC").to_string(),
            );
            Ok(format!(
                "Authentication successful! Token expires: {expires}"
            ))
        }
        Err(e) => Ok(format!("Authentication failed: {e}")),
    }
}

// --- Azure profiles ---------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AzureProfileInfo {
    pub name: String,
    pub profile: AzureProfile,
}

#[tauri::command]
pub async fn list_azure_profiles() -> Result<Vec<AzureProfileInfo>> {
    read_config(move |config| {
        config
            .cloud
            .azure_profiles
            .iter()
            .map(|(name, profile)| AzureProfileInfo {
                name: name.clone(),
                profile: profile.clone(),
            })
            .collect()
    })
    .await
}

#[tauri::command]
pub async fn save_azure_profile(name: String, profile: AzureProfile) -> Result<()> {
    with_config(move |config| {
        config
            .cloud
            .azure_profiles
            .insert(name, profile.clean_empty_strings());
    })
    .await
}

#[tauri::command]
pub async fn delete_azure_profile(name: String) -> Result<()> {
    with_config(move |config| {
        config.cloud.azure_profiles.remove(&name);
        // Also remove any context bindings using this profile
        for binding in config.cloud.context_bindings.values_mut() {
            if binding.azure_profile.as_ref() == Some(&name) {
                binding.azure_profile = None;
            }
        }
    })
    .await
}

#[tauri::command]
pub async fn test_azure_profile(name: String) -> Result<String> {
    use crate::auth::AzureAksAuth;

    let config = AppConfig::load()?;
    let profile = config.cloud.azure_profiles.get(&name);

    let (use_cli_fallback, tenant_id) =
        profile.map_or((false, None), |p| (p.use_cli_fallback, p.tenant_id.clone()));

    let auth = AzureAksAuth::new(use_cli_fallback, tenant_id);

    match auth.authenticate().await {
        Ok(result) => {
            let expires = result.expires_at.map_or_else(
                || "unknown".to_string(),
                |t| t.format("%Y-%m-%d %H:%M:%S UTC").to_string(),
            );
            Ok(format!(
                "Authentication successful! Token expires: {expires}"
            ))
        }
        Err(e) => Ok(format!("Authentication failed: {e}")),
    }
}

// --- Context bindings -------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextBindingInfo {
    pub context_name: String,
    pub gcp_profile: Option<String>,
    pub azure_profile: Option<String>,
}

#[tauri::command]
pub async fn list_context_bindings() -> Result<Vec<ContextBindingInfo>> {
    read_config(move |config| {
        config
            .cloud
            .context_bindings
            .iter()
            .map(|(context_name, binding)| ContextBindingInfo {
                context_name: context_name.clone(),
                gcp_profile: binding.gcp_profile.clone(),
                azure_profile: binding.azure_profile.clone(),
            })
            .collect()
    })
    .await
}

#[tauri::command]
pub async fn get_context_binding(context: String) -> Result<ContextBinding> {
    read_config(move |config| {
        config
            .cloud
            .context_bindings
            .get(&context)
            .cloned()
            .unwrap_or_default()
    })
    .await
}

#[tauri::command]
pub async fn save_context_binding(context: String, binding: ContextBinding) -> Result<()> {
    with_config(move |config| {
        // If both profiles are None, remove the binding entirely
        if binding.gcp_profile.is_none() && binding.azure_profile.is_none() {
            config.cloud.context_bindings.remove(&context);
        } else {
            config.cloud.context_bindings.insert(context, binding);
        }
    })
    .await
}

#[tauri::command]
pub async fn delete_context_binding(context: String) -> Result<()> {
    with_config(move |config| {
        config.cloud.context_bindings.remove(&context);
    })
    .await
}

// --- CLI paths --------------------------------------------------------------

#[tauri::command]
pub async fn get_cli_paths() -> Result<CliPathsConfig> {
    read_config(move |config| config.cli_paths.clone()).await
}

#[tauri::command]
pub async fn save_cli_paths(cli_paths: CliPathsConfig) -> Result<()> {
    // Filter empty strings
    let cleaned = CliPathsConfig {
        helm_path: cli_paths.helm_path.filter(|s| !s.is_empty()),
        kubectl_path: cli_paths.kubectl_path.filter(|s| !s.is_empty()),
    };

    with_config(move |config| {
        config.cli_paths = cleaned;
    })
    .await?;

    // So the managers pick up the new custom paths immediately.
    crate::commands::kubectl::reload_kubectl_manager().await;
    crate::commands::helm::reload_helm_manager().await;

    Ok(())
}

// --- Kubeconfig path override -----------------------------------------------

/// Every pinned kubeconfig path, in merge order.
///
/// Empty means nothing is pinned and the default lookup applies.
#[tauri::command]
pub async fn get_kubeconfig_paths() -> Result<Vec<String>> {
    read_config(saved_paths).await?
}

fn saved_paths(config: &AppConfig) -> Result<Vec<String>> {
    crate::commands::cluster::pinned_files(
        &config.kubernetes.kubeconfig_paths,
        config.kubernetes.kubeconfig_path.as_ref(),
    )
    .into_iter()
    .map(|path| crate::commands::cluster::as_text(path.into_os_string()))
    .collect()
}

/// Persist a kubeconfig override path. Validates the path resolves and
/// parses as a kubeconfig file (so the user can't save garbage that
/// would brick the next startup). Empty string clears the override.
#[tauri::command]
pub async fn set_kubeconfig_path(
    path: String,
    expected: Vec<String>,
    state: tauri::State<'_, crate::state::AppState>,
) -> Result<()> {
    set_kubeconfig_paths(vec![path], expected, state).await
}

/// Pin these files, in this order, as the kubeconfig the app reads.
///
/// The whole list at once rather than one add and one remove: the files
/// merge, and merging depends on the order, so "the list is now this" is the
/// only statement that says what the app will read. It also keeps the check
/// honest — the new list is loaded before anything is written, so a file that
/// will not parse leaves the reader on the set they had rather than
/// half-applying. An empty list goes back to the default lookup.
#[tauri::command]
pub async fn set_kubeconfig_paths(
    paths: Vec<String>,
    expected: Vec<String>,
    state: tauri::State<'_, crate::state::AppState>,
) -> Result<()> {
    repin(&state, selected_files(paths), expected).await
}

fn selected_files(paths: Vec<String>) -> Vec<std::path::PathBuf> {
    paths
        .into_iter()
        .filter(|p| !p.is_empty())
        .map(std::path::PathBuf::from)
        .collect()
}

fn record_selection(
    config: &mut AppConfig,
    expected: &[String],
    saved: Vec<std::path::PathBuf>,
) -> Result<()> {
    // Path equality normalises repeated separators; the picker does not.
    if saved_paths(config)? != expected {
        return Err(Error::Config("Kubeconfig file selection changed".into()));
    }
    // Older builds read only the first file.
    config.kubernetes.kubeconfig_path = saved.first().cloned();
    config.kubernetes.kubeconfig_paths = saved;
    Ok(())
}

async fn repin(
    state: &crate::state::AppState,
    wanted: Vec<std::path::PathBuf>,
    expected: Vec<String>,
) -> Result<()> {
    let saved = wanted.clone();
    state
        .client_manager
        .save_selection(
            wanted,
            update_config(move |config| record_selection(config, &expected, saved)),
        )
        .await?;

    // Every session was bound to the previous kubeconfig and would now
    // point at the wrong cluster. The caller reconnects the one on screen.
    crate::commands::cluster::teardown_all(state);

    Ok(())
}

/// Clear the kubeconfig override, reverting to default lookup.
#[tauri::command]
pub async fn clear_kubeconfig_path(
    expected: Vec<String>,
    state: tauri::State<'_, crate::state::AppState>,
) -> Result<()> {
    repin(&state, Vec::new(), expected).await
}

#[cfg(test)]
mod tests {
    use crate::client::tests::KubeconfigEnv;
    use crate::client::K8sClientManager;
    use std::sync::atomic::{AtomicBool, Ordering};

    /// Settings may be looking at an older set of pins, even with the same first file.
    #[test]
    fn a_stale_selection_cannot_overwrite_a_newer_file_list() {
        let mut config = crate::config::AppConfig::default();
        let paths = vec!["work".into(), " .//a\nb ".into(), "lab".into()];
        super::record_selection(&mut config, &[], paths.clone()).unwrap();
        for expected in [
            vec!["work"],
            vec!["work", "lab", " .//a\nb "],
            vec!["work", " ./a\nb ", "lab"],
            vec!["work", " .//a\nb", "lab"],
        ] {
            let expected = expected.into_iter().map(String::from).collect::<Vec<_>>();
            let result = super::record_selection(&mut config, &expected, Vec::new());
            assert!(result.is_err(), "stale selection was saved: {expected:?}");
            assert_eq!(config.kubernetes.kubeconfig_paths, paths);
            assert_eq!(config.kubernetes.kubeconfig_path.as_ref(), paths.first());
        }
    }

    /// A legacy single pin still belongs to the reader when older versions save it.
    #[test]
    fn a_legacy_pin_can_be_cleared_only_by_the_reader_that_saw_it() {
        let mut config = crate::config::AppConfig::default();
        config.kubernetes.kubeconfig_path = Some("work".into());
        assert!(super::record_selection(&mut config, &[], Vec::new()).is_err());
        super::record_selection(&mut config, &["work".into()], Vec::new()).unwrap();
        assert!(config.kubernetes.kubeconfig_path.is_none());
        assert!(config.kubernetes.kubeconfig_paths.is_empty());
    }

    /// The file the picker returned may differ from its neighbour by one space.
    #[test]
    fn saving_a_selection_keeps_whitespace_that_is_part_of_a_filename() {
        let paths =
            super::selected_files(vec!["/tmp/work ".into(), " other".into(), String::new()]);
        assert_eq!(
            paths,
            [
                std::path::PathBuf::from("/tmp/work "),
                std::path::PathBuf::from(" other")
            ]
        );
    }

    const GOOD: &str =
        "apiVersion: v1\nkind: Config\ncontexts:\n  - name: prod\n    context:\n      \
                        cluster: prod\n      user: prod\nclusters: []\nusers: []\n";

    /// "Use default lookup" with no default file wrote the cleared pin to
    /// `config.toml` and then failed: the toast said it could not, every
    /// cluster kept working, and the pin was gone after the next launch.
    /// Fails if a default lookup that finds no file is saved all the same.
    #[tokio::test]
    async fn a_default_lookup_that_finds_no_file_is_refused_before_anything_is_saved() {
        let dir = tempfile::tempdir().expect("tempdir");
        let pinned = dir.path().join("work.yaml");
        std::fs::write(&pinned, GOOD).expect("write");
        let manager = K8sClientManager::new();
        manager
            .load_kubeconfig_resolved(vec![pinned.clone()])
            .await
            .expect("the pinned file loads");

        let saved = AtomicBool::new(false);
        let env = KubeconfigEnv::set(dir.path().join("no-such-file.yaml")).await;
        let cleared = manager
            .save_selection(Vec::new(), async {
                saved.store(true, Ordering::SeqCst);
                Ok(())
            })
            .await;
        drop(env);

        assert!(cleared.is_err(), "there is no default file to go back to");
        assert!(!saved.load(Ordering::SeqCst), "the pin was cleared on disk");
        assert_eq!(
            manager.kubeconfig_path().await,
            Some(pinned.canonicalize().expect("canonical")),
            "the app still lives on the file it had"
        );
    }

    /// Saving a valid pin can fail, in which case copied commands must still target the old file.
    #[tokio::test]
    async fn a_refused_save_keeps_the_file_the_cluster_came_from() {
        let dir = tempfile::tempdir().unwrap();
        let old = dir.path().join("old");
        let new = dir.path().join("new");
        for file in [&old, &new] {
            std::fs::write(file, GOOD).unwrap();
        }
        let manager = K8sClientManager::new();
        manager
            .load_kubeconfig_from_path(old.clone())
            .await
            .unwrap();
        let saved = manager
            .save_selection(vec![new], async {
                Err(crate::error::Error::Config("disk full".into()))
            })
            .await;
        assert!(saved.unwrap_err().to_string().contains("disk full"));
        assert_eq!(
            manager.cli_target("prod").await.unwrap().kubeconfig,
            old.canonicalize().unwrap()
        );
    }

    /// The other half: a list that loads is the one that is saved.
    #[tokio::test]
    async fn a_default_lookup_that_loads_is_saved() {
        let dir = tempfile::tempdir().expect("tempdir");
        let default = dir.path().join("config");
        std::fs::write(&default, GOOD).expect("write");
        let manager = K8sClientManager::new();

        let saved = AtomicBool::new(false);
        let mut config = crate::config::AppConfig::default();
        let previous = vec![String::from("missing"), String::from("blocked")];
        super::record_selection(&mut config, &[], super::selected_files(previous.clone())).unwrap();
        let env = KubeconfigEnv::set(&default).await;
        let cleared = manager
            .save_selection(Vec::new(), async {
                saved.store(true, Ordering::SeqCst);
                super::record_selection(&mut config, &previous, Vec::new())
            })
            .await;
        drop(env);

        cleared.expect("the default file loads");
        assert!(saved.load(Ordering::SeqCst));
        assert!(super::saved_paths(&config).unwrap().is_empty());
        assert_eq!(
            manager.kubeconfig_path().await,
            Some(default.canonicalize().unwrap())
        );
    }
}
