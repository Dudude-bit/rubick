use super::CloudSession;
use crate::error::{Error, Result};
use kube::config::{AuthInfo, Kubeconfig};
use std::ffi::OsString;

// An attempt can already have started kubectl proxy without having a session
// in the manager yet. The app must release those files even when exit skips Drop.
#[derive(Default)]
pub(crate) enum CliFiles {
    #[default]
    Unused,
    Open(tempfile::TempDir),
    Closed,
}

impl CliFiles {
    fn directory(&mut self) -> Result<&std::path::Path> {
        if matches!(self, Self::Unused) {
            let mut builder = tempfile::Builder::new();
            builder.prefix("rubick-cli-");
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                builder.permissions(std::fs::Permissions::from_mode(0o700));
            }
            *self = Self::Open(builder.tempdir()?);
        }
        match self {
            Self::Open(dir) => Ok(dir.path()),
            _ => Err(Error::Config("Rubick is closing.".into())),
        }
    }
}

// Never persist an arbitrary plugin environment or fall back to a different
// identity by silently dropping one of its settings.
fn portable_exec(exec: &mut kube::config::ExecConfig) -> Result<()> {
    let known_env = exec.env.iter().flatten().all(|pair| {
        pair.len() == 2
            && pair.contains_key("value")
            && matches!(
                pair.get("name").map(String::as_str),
                Some(
                    "PATH"
                        | "AWS_PROFILE"
                        | "AWS_DEFAULT_PROFILE"
                        | "AWS_REGION"
                        | "AWS_DEFAULT_REGION"
                        | "CLOUDSDK_ACTIVE_CONFIG_NAME"
                        | "CLOUDSDK_CORE_ACCOUNT"
                        | "CLOUDSDK_CORE_PROJECT"
                        | "AZURE_TENANT_ID"
                        | "AZURE_CLI_TIMEOUT"
                        | "ARM_TENANT_ID"
                )
            )
    });
    let known_args = exec
        .args
        .iter()
        .flatten()
        .filter(|arg| arg.starts_with('-'))
        .all(|arg| {
            let flag = arg.split('=').next().unwrap_or_default();
            matches!(
                flag,
                "--account"
                    | "--configuration"
                    | "--project"
                    | "--use_application_default_credentials"
                    | "--use-application-default-credentials"
                    | "--impersonate_service_account"
                    | "--use_edge_cloud"
                    | "--location"
                    | "--cluster"
                    | "--profile"
                    | "--region"
                    | "--cluster-name"
                    | "--cluster-id"
                    | "--role"
                    | "--role-arn"
                    | "--output"
                    | "--no-cli-pager"
                    | "--tenant-id"
                    | "-t"
                    | "--subscription"
                    | "-s"
                    | "--login"
                    | "-l"
                    | "--server-id"
                    | "--client-id"
                    | "--environment"
                    | "-e"
                    | "--use-azurerm-env-vars"
                    | "--disable-environment-override"
                    | "--legacy"
                    | "--timeout"
                    | "--token-cache-dir"
                    | "--cache-dir"
                    | "--authority-host"
            )
        });
    if !known_env || !known_args {
        return Err(Error::Config(
            "Cannot copy this plugin's extra settings into a temporary kubeconfig.".into(),
        ));
    }
    exec.other.clear();
    exec.install_hint = None;
    Ok(())
}

impl CloudSession {
    // Some plugins cache by command-line flag, ignoring the CLI's environment.
    // Give them just this context's exec stanza for the life of this session.
    pub(super) fn pinned_file(
        &self,
        file: &Kubeconfig,
        context: &str,
        files: &mut CliFiles,
    ) -> Result<OsString> {
        let directory = files.directory()?;
        if let Some(path) = self.cli_config.get() {
            return Ok(path.as_os_str().to_owned());
        }
        let (user, cluster) = crate::auth::interactive::resolve_context(file, context)?;
        let mut selected = Kubeconfig {
            api_version: Some("v1".into()),
            kind: Some("Config".into()),
            current_context: Some(context.to_owned()),
            contexts: file
                .contexts
                .iter()
                .filter(|c| c.name == context)
                .take(1)
                .cloned()
                .collect(),
            clusters: file
                .clusters
                .iter()
                .filter(|c| c.name == cluster)
                .take(1)
                .cloned()
                .collect(),
            auth_infos: file
                .auth_infos
                .iter()
                .filter(|a| a.name == user)
                .take(1)
                .cloned()
                .collect(),
            ..Default::default()
        };
        self.apply(&mut selected, context)?;
        for entry in &mut selected.contexts {
            entry.other.clear();
            if let Some(ctx) = &mut entry.context {
                ctx.other.clear();
                ctx.extensions = None;
            }
        }
        for entry in &mut selected.clusters {
            entry.other.clear();
            if let Some(cluster) = &mut entry.cluster {
                cluster.other.clear();
                cluster.extensions = None;
                if cluster
                    .proxy_url
                    .as_deref()
                    .is_some_and(|url| url.contains('@'))
                {
                    return Err(Error::Config(
                        "Cannot copy proxy credentials into a temporary kubeconfig.".into(),
                    ));
                }
            }
        }
        let entry = selected
            .auth_infos
            .first_mut()
            .ok_or_else(|| Error::Config("Missing cloud user".into()))?;
        let mut auth = entry
            .auth_info
            .take()
            .ok_or_else(|| Error::Config("Missing cloud user".into()))?;
        if let Some(exec) = &mut auth.exec {
            portable_exec(exec)?;
        }
        entry.other.clear();
        entry.auth_info = Some(AuthInfo {
            exec: auth.exec,
            impersonate: auth.impersonate,
            impersonate_uid: auth.impersonate_uid,
            impersonate_groups: auth.impersonate_groups,
            impersonate_user_extra: auth.impersonate_user_extra,
            ..Default::default()
        });
        let mut scratch = tempfile::Builder::new()
            .prefix("context-")
            .tempfile_in(directory)?;
        serde_json::to_writer(&mut scratch, &selected)?;
        let path = self.cli_config.get_or_init(|| scratch.into_temp_path());
        Ok(path.as_os_str().to_owned())
    }
}

#[cfg(test)]
mod tests {
    use super::super::{account_for, configured_login, tests::gke};
    use crate::{client::K8sClientManager, config::AppConfig};
    use kube::config::Kubeconfig;
    use std::path::PathBuf;

    impl super::CloudSession {
        pub(crate) async fn fixture(file: &Kubeconfig) -> Self {
            let mut config = AppConfig::default();
            let account = account_for(file, "prod").unwrap();
            config
                .last_cloud_logins
                .insert(account.key, "ops@example.org".into());
            configured_login(file, "prod", &config)
                .unwrap()
                .unwrap()
                .connection_profile()
                .await
                .unwrap()
        }
    }

    async fn loaded(file: &Kubeconfig) -> (K8sClientManager, tempfile::NamedTempFile) {
        let original = tempfile::NamedTempFile::new().unwrap();
        std::fs::write(original.path(), serde_json::to_vec(file).unwrap()).unwrap();
        let manager = K8sClientManager::new();
        manager
            .load_kubeconfig_from_path(original.path().to_owned())
            .await
            .unwrap();
        (manager, original)
    }

    /// A proxy already has its file while the cluster has not yet answered /version.
    #[tokio::test]
    async fn a_cloud_binding_removes_the_pending_proxy_file_on_exit() {
        let file = gke();
        let session = super::CloudSession::fixture(&file).await;
        let (manager, _original) = loaded(&file).await;
        let path = PathBuf::from(
            manager
                .cli_target_for_login("prod", Some(&session))
                .await
                .unwrap()
                .kubeconfig,
        );
        assert!(path.exists());
        manager.shutdown_proxies();
        assert!(!path.exists());
        let late = super::CloudSession::fixture(&file).await;
        assert!(manager
            .cli_target_for_login("prod", Some(&late))
            .await
            .is_err());
    }

    /// The project shown at sign-in also keys the plugin cache for a named Google account.
    #[tokio::test]
    async fn a_cloud_binding_applies_the_gcp_project_to_direct_and_external_reads() {
        let mut file = gke();
        let exec = file.auth_infos[0]
            .auth_info
            .as_mut()
            .unwrap()
            .exec
            .as_mut()
            .unwrap();
        exec.args = Some(vec!["--account=ops@example.org".into()]);
        let mut config = AppConfig::default();
        config.cloud.context_bindings.insert(
            "prod".into(),
            crate::config::ContextBinding {
                gcp_profile: Some("work".into()),
                ..Default::default()
            },
        );
        config.cloud.gcp_profiles.insert(
            "work".into(),
            crate::config::GcpProfile {
                default_project: Some("shop".into()),
                ..Default::default()
            },
        );
        let session = configured_login(&file, "prod", &config)
            .unwrap()
            .unwrap()
            .connection_profile()
            .await
            .unwrap();
        let (manager, _original) = loaded(&file).await;
        let mut direct = file.clone();
        session.apply(&mut direct, "prod").unwrap();
        let target = manager
            .cli_target_for_login("prod", Some(&session))
            .await
            .unwrap();
        for prepared in [direct, Kubeconfig::read_from(target.kubeconfig).unwrap()] {
            let exec = prepared.auth_infos[0]
                .auth_info
                .as_ref()
                .unwrap()
                .exec
                .as_ref()
                .unwrap();
            assert_eq!(
                super::super::flag(exec.args.as_ref().unwrap(), &["--project"]).as_deref(),
                Some("shop")
            );
        }
    }

    /// GKE Edge, service-account delegation and AKS subscriptions use provider-specific flags.
    #[test]
    fn a_cloud_binding_preserves_non_secret_provider_options() {
        for options in [
            vec!["--impersonate_service_account=reader@example.org"],
            vec!["--use_edge_cloud", "--location", "eu", "--cluster", "shop"],
            vec!["get-token", "-l", "azurecli", "--subscription", "work"],
            vec!["get-token", "-l", "azurecli", "-s", "work"],
        ] {
            let mut exec = kube::config::ExecConfig {
                args: Some(options.iter().map(ToString::to_string).collect()),
                ..Default::default()
            };
            super::portable_exec(&mut exec).expect("a standard provider option");
            assert_eq!(exec.args.unwrap(), options);
        }
    }

    /// The cloud file already carries the absolute CA path resolved beside the link.
    #[cfg(unix)]
    #[tokio::test]
    async fn a_linked_cloud_kubeconfig_can_use_its_scoped_cli_copy() {
        let mut file = gke();
        file.clusters[0]
            .cluster
            .as_mut()
            .unwrap()
            .certificate_authority = Some("ca.pem".into());
        let dir = tempfile::tempdir().unwrap();
        let link = dir.path().join("config");
        let (manager, original) = loaded(&file).await;
        std::os::unix::fs::symlink(original.path(), &link).unwrap();
        manager.load_kubeconfig_from_path(link).await.unwrap();
        let session =
            super::CloudSession::fixture(&manager.kubeconfig_clone().await.unwrap()).await;
        manager.use_cloud_session("prod", session);
        let path = PathBuf::from(manager.cli_target("prod").await.unwrap().kubeconfig);
        assert_ne!(path, original.path().canonicalize().unwrap());
        let copy = Kubeconfig::read_from(&path).unwrap();
        assert_eq!(
            copy.clusters[0]
                .cluster
                .as_ref()
                .unwrap()
                .certificate_authority
                .as_deref(),
            dir.path().canonicalize().unwrap().join("ca.pem").to_str()
        );
        manager.shutdown_proxies();
        assert!(!path.exists());
    }

    /// macOS exits without running the destructors of managed Tauri state.
    #[tokio::test]
    async fn a_cloud_cli_removes_the_private_file_on_application_exit() {
        let file = gke();
        let session = super::CloudSession::fixture(&file).await;
        let (manager, _original) = loaded(&file).await;
        manager.use_cloud_session("prod", session);
        let path = PathBuf::from(manager.cli_target("prod").await.unwrap().kubeconfig);
        assert!(path.exists());
        manager.shutdown_proxies();
        assert!(!path.exists());
    }

    /// Unknown extensions and annotations do not belong in the short-lived CLI file.
    #[tokio::test]
    async fn a_cloud_cli_leaves_unrelated_context_and_cluster_metadata_in_the_original() {
        let mut file = gke();
        let marker = "fixture-only-metadata";
        file.clusters[0]
            .other
            .insert("custom".into(), marker.into());
        file.contexts[0]
            .context
            .as_mut()
            .unwrap()
            .other
            .insert("custom".into(), marker.into());
        file.auth_infos[0]
            .auth_info
            .as_mut()
            .unwrap()
            .exec
            .as_mut()
            .unwrap()
            .other
            .insert("custom".into(), marker.into());
        let session = super::CloudSession::fixture(&file).await;
        let mut files = super::CliFiles::default();
        let path = session.pinned_file(&file, "prod", &mut files).unwrap();
        assert!(!std::fs::read_to_string(path).unwrap().contains(marker));
    }

    /// A private exec environment cannot be silently copied or silently dropped.
    #[tokio::test]
    async fn a_cloud_cli_declines_to_duplicate_unrecognised_plugin_overrides() {
        let mut file = gke();
        let exec = file.auth_infos[0]
            .auth_info
            .as_mut()
            .unwrap()
            .exec
            .as_mut()
            .unwrap();
        exec.env.get_or_insert_default().push(
            [
                ("name".to_string(), "CUSTOM_CREDENTIAL".to_string()),
                ("value".to_string(), "opaque-fixture".to_string()),
            ]
            .into(),
        );
        let session = super::CloudSession::fixture(&file).await;
        assert!(session
            .pinned_file(&file, "prod", &mut super::CliFiles::default())
            .is_err());
    }

    /// A shell might have different AWS defaults from the desktop app.
    #[tokio::test]
    async fn a_cloud_cli_passes_the_chosen_eks_profile_as_an_explicit_flag() {
        let mut file = gke();
        let exec = file.auth_infos[0]
            .auth_info
            .as_mut()
            .unwrap()
            .exec
            .as_mut()
            .unwrap();
        exec.command = Some("aws".into());
        exec.args = Some(
            [
                "--region",
                "eu-west-1",
                "eks",
                "get-token",
                "--cluster-name",
                "shop",
                "--output",
                "json",
                "--role",
                "arn:aws:iam::000000000000:role/ops",
            ]
            .map(String::from)
            .to_vec(),
        );
        exec.env = None;
        let mut login = configured_login(&file, "prod", &AppConfig::default())
            .unwrap()
            .unwrap();
        login.profiles = vec!["team".into()];
        let target = login.profile("team");
        let session = login
            .select(&target)
            .unwrap()
            .connection_profile()
            .await
            .unwrap();
        let original = tempfile::NamedTempFile::new().unwrap();
        std::fs::write(original.path(), serde_json::to_vec(&file).unwrap()).unwrap();
        let manager = K8sClientManager::new();
        manager
            .load_kubeconfig_from_path(original.path().to_owned())
            .await
            .unwrap();
        manager.use_cloud_session("prod", session);
        let config = manager.cli_target("prod").await.unwrap();
        let pinned = Kubeconfig::read_from(config.kubeconfig).unwrap();
        let args = pinned.auth_infos[0]
            .auth_info
            .as_ref()
            .unwrap()
            .exec
            .as_ref()
            .unwrap()
            .args
            .as_ref()
            .unwrap();
        assert!(args.windows(2).any(|p| p == ["--profile", "team"]));
        assert!(args
            .windows(2)
            .any(|p| p == ["--role", "arn:aws:iam::000000000000:role/ops"]));
    }

    /// kubectl and Helm must not fall back to a different cached GKE account.
    #[tokio::test]
    async fn a_cloud_cli_uses_only_the_selected_context_and_releases_it_on_disconnect() {
        let mut file = gke();
        let mut other = file.auth_infos[0].clone();
        other.name = "another-user".into();
        file.auth_infos.push(other);
        file.contexts[1].context.as_mut().unwrap().user = Some("another-user".into());
        file.auth_infos[0].auth_info.as_mut().unwrap().token_file = Some("not-for-this-cli".into());
        let mut config = AppConfig::default();
        let identity = "ops@example.org";
        config
            .last_cloud_logins
            .insert(account_for(&file, "prod").unwrap().key, identity.into());
        let login = configured_login(&file, "prod", &config).unwrap().unwrap();
        let target = login.offer().target;
        let session = login
            .select(&target)
            .unwrap()
            .connection_profile()
            .await
            .unwrap();
        let original = tempfile::NamedTempFile::new().unwrap();
        let bytes = serde_json::to_vec(&file).unwrap();
        std::fs::write(original.path(), &bytes).unwrap();
        let manager = K8sClientManager::new();
        manager
            .load_kubeconfig_from_path(original.path().to_owned())
            .await
            .unwrap();
        manager.use_cloud_session("prod", session);
        let path = PathBuf::from(manager.cli_target("prod").await.unwrap().kubeconfig);
        let selected = Kubeconfig::read_from(&path).unwrap();
        assert_eq!(selected.contexts.len(), 1);
        assert_eq!(selected.current_context.as_deref(), Some("prod"));
        assert_eq!(selected.auth_infos.len(), 1);
        assert_eq!(selected.auth_infos[0].name, "gke");
        let auth = selected.auth_infos[0].auth_info.as_ref().unwrap();
        assert!(auth.token_file.is_none());
        let args = auth.exec.as_ref().unwrap().args.as_ref().unwrap();
        assert!(args.windows(2).any(|pair| pair == ["--account", identity]));
        assert_eq!(
            manager.cli_target("prod").await.unwrap().kubeconfig,
            path.as_os_str()
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                std::fs::metadata(&path).unwrap().permissions().mode() & 0o077,
                0
            );
        }
        manager.disconnect("prod");
        assert!(!path.exists());
        assert_eq!(std::fs::read(original.path()).unwrap(), bytes);
    }
}
