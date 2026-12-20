use super::{CloudLoginProvider, CloudSession};
use crate::client::{CliTarget, ProcessTarget};
use crate::error::{Error, Result};
use kube::config::{AuthInfo, Kubeconfig};
use std::ffi::OsString;

// An attempt can already have started kubectl proxy without having a session
// in the manager yet. The app must release those files even when exit skips Drop.
#[derive(Default)]
pub(crate) enum CliFiles {
    #[default]
    Unused,
    Open {
        directory: tempfile::TempDir,
        closing: tokio::sync::watch::Sender<bool>,
    },
    Closed,
}

impl CliFiles {
    pub(crate) fn ensure_open(&self) -> Result<()> {
        match self {
            Self::Unused => Ok(()),
            Self::Open { closing, .. } if !*closing.borrow() => Ok(()),
            _ => Err(Error::Config("Rubick is closing.".into())),
        }
    }

    fn directory(&mut self) -> Result<&std::path::Path> {
        self.ensure_open()?;
        if matches!(self, Self::Unused) {
            let mut builder = tempfile::Builder::new();
            builder.prefix("rubick-cli-");
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                builder.permissions(std::fs::Permissions::from_mode(0o700));
            }
            // On Windows inherit the user's profile ACL, even with a shared TEMP.
            #[cfg(windows)]
            let directory = builder.tempdir_in(dirs::data_local_dir().ok_or_else(|| {
                Error::Config("No private directory for a cluster command.".into())
            })?)?;
            #[cfg(not(windows))]
            let directory = builder.tempdir()?;
            *self = Self::Open {
                directory,
                closing: tokio::sync::watch::Sender::new(false),
            };
        }
        match self {
            Self::Open { directory, .. } => Ok(directory.path()),
            _ => Err(Error::Config(
                "No private directory for a cluster command.".into(),
            )),
        }
    }

    pub(crate) fn begin_shutdown(&mut self) -> Option<tokio::sync::watch::Sender<bool>> {
        if let Self::Open { closing, .. } = self {
            closing.send_replace(true);
            Some(closing.clone())
        } else {
            *self = Self::Closed;
            None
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

fn selected(file: &Kubeconfig, context: &str) -> Result<Kubeconfig> {
    let absent = || Error::NotConnected(context.to_owned());
    let mut entry = file
        .contexts
        .iter()
        .find(|c| c.name == context)
        .cloned()
        .ok_or_else(absent)?;
    let ctx = entry.context.as_mut().ok_or_else(absent)?;
    entry.other.clear();
    ctx.other.clear();
    ctx.extensions = None;
    let mut cluster = file
        .clusters
        .iter()
        .find(|c| c.name == ctx.cluster)
        .cloned()
        .ok_or_else(absent)?;
    let api = cluster.cluster.as_mut().ok_or_else(absent)?;
    if api
        .server
        .as_deref()
        .is_none_or(|server| server.trim().is_empty())
    {
        return Err(absent());
    }
    cluster.other.clear();
    api.other.clear();
    let mut users = Vec::new();
    if let Some(user) = ctx.user.as_deref().filter(|name| !name.is_empty()) {
        let mut named = file
            .auth_infos
            .iter()
            .find(|u| u.name == user)
            .cloned()
            .ok_or_else(absent)?;
        named.other.clear();
        if let Some(auth) = &mut named.auth_info {
            auth.other.clear();
            auth.extensions = None;
            if let Some(exec) = &mut auth.exec {
                exec.other.clear();
                exec.install_hint = None;
            }
        }
        users.push(named);
    }
    if let Some(extensions) = &mut api.extensions {
        let needed = users
            .first()
            .and_then(|u| u.auth_info.as_ref()?.exec.as_ref())
            .is_some_and(|exec| exec.provide_cluster_info);
        extensions.retain(|ext| needed && ext.name == "client.authentication.k8s.io/exec");
    }
    Ok(Kubeconfig {
        api_version: Some("v1".into()),
        kind: Some("Config".into()),
        current_context: Some(context.to_owned()),
        contexts: vec![entry],
        clusters: vec![cluster],
        auth_infos: users,
        ..Default::default()
    })
}

fn plugin_only(auth: &mut AuthInfo) {
    *auth = AuthInfo {
        exec: auth.exec.take(),
        impersonate: auth.impersonate.take(),
        impersonate_uid: auth.impersonate_uid.take(),
        impersonate_groups: auth.impersonate_groups.take(),
        impersonate_user_extra: auth.impersonate_user_extra.take(),
        ..Default::default()
    };
}

fn has_certificate(auth: &AuthInfo) -> bool {
    use secrecy::ExposeSecret;
    let present = |value: &str| !value.is_empty();
    let certificate = auth.client_certificate.as_deref().is_some_and(present)
        || auth.client_certificate_data.as_deref().is_some_and(present);
    let key = auth.client_key.as_deref().is_some_and(present)
        || auth
            .client_key_data
            .as_ref()
            .is_some_and(|key| !key.expose_secret().is_empty());
    certificate && key
}

fn incomplete_basic(auth: &AuthInfo) -> bool {
    auth.username
        .as_deref()
        .is_some_and(|name| !name.is_empty())
        && auth.password.is_none()
}

fn check_method(auth: &AuthInfo) -> Result<()> {
    let oidc = auth
        .auth_provider
        .as_ref()
        .is_some_and(|p| p.name == "oidc");
    if (auth.exec.is_some() || oidc || has_bearer(auth))
        && auth.username.is_some()
        && auth.password.is_some()
    {
        return Err(Error::Config(
            "The kubeconfig combines Basic authentication with another sign-in method. Choose one before running this command.".into(),
        ));
    }
    if auth.exec.is_some() && has_certificate(auth) {
        return Err(Error::Config(
            "The CLI would skip the plugin because a client certificate is also configured. Choose one sign-in method in the kubeconfig.".into(),
        ));
    }
    Ok(())
}

fn has_bearer(auth: &AuthInfo) -> bool {
    use secrecy::ExposeSecret;
    auth.token
        .as_ref()
        .is_some_and(|t| !t.expose_secret().is_empty())
        || auth
            .token_file
            .as_ref()
            .is_some_and(|path| !path.is_empty())
}

fn pin_kubectl(exec: &mut kube::config::ExecConfig, kubectl: Option<&str>) -> Result<()> {
    use crate::commands::binaries::{
        bare_kubectl, exec_path, launcher_path, user_path, ExecProgram,
    };
    let Some(command) = exec.command.as_deref() else {
        return Ok(());
    };
    if ExecProgram::from_command(command) != Some(ExecProgram::Kubectl) {
        return Ok(());
    }
    if bare_kubectl(command) {
        let path = kubectl
            .filter(|file| std::path::Path::new(file).is_absolute())
            .ok_or_else(|| Error::Plugin(crate::error::PluginError::NotFound("kubectl".into())))?;
        exec.command = Some(path.to_owned());
    }
    if exec_path(exec).is_none() {
        let path = launcher_path(
            exec.command.as_deref().map(std::path::Path::new),
            user_path(),
        );
        exec.env.get_or_insert_default().push(
            [
                ("name".to_owned(), "PATH".to_owned()),
                ("value".to_owned(), path),
            ]
            .into(),
        );
    }
    Ok(())
}

fn process_credentials(
    auth: &mut AuthInfo,
    for_proxy: bool,
) -> Result<Option<chrono::DateTime<chrono::Utc>>> {
    check_method(auth)?;
    if auth.exec.is_some() {
        if has_bearer(auth) {
            return Err(Error::Config(
                "The credential plugin may return a certificate alongside a separate bearer token. Choose one sign-in method in the kubeconfig.".into(),
            ));
        }
        plugin_only(auth);
        return Ok(None);
    }
    let Some(provider) = auth.auth_provider.as_mut().filter(|p| p.name == "oidc") else {
        if incomplete_basic(auth) {
            if !has_bearer(auth) && !has_certificate(auth) {
                return Err(Error::Config(
                    "The kubeconfig has a username without a password. Complete or remove Basic authentication before running this command.".into(),
                ));
            }
            auth.username = None;
        }
        return Ok(None);
    };
    // A child refreshing a private copy would spend the source's one-use refresh token.
    let token = provider
        .config
        .remove("id-token")
        .filter(|token| {
            if for_proxy {
                // The caller verifies the exact issued pair, including a recent short rotation.
                crate::auth::oidc_expiry(token).is_some_and(|at| at > chrono::Utc::now())
            } else {
                crate::auth::oidc_token_usable(token)
            }
        })
        .ok_or_else(|| {
            Error::Config(
                "Reconnect to refresh the OIDC sign-in before running this command.".into(),
            )
        })?;
    let expiry = crate::auth::oidc_expiry(&token);
    auth.auth_provider = None;
    auth.token_file = None;
    auth.username = None;
    auth.password = None;
    auth.token = Some(token.into());
    Ok(expiry)
}

impl CliFiles {
    pub(crate) fn check_original_identity(auth: &AuthInfo) -> Result<()> {
        check_method(auth)?;
        let username = auth
            .username
            .as_ref()
            .is_some_and(|value| !value.is_empty());
        if incomplete_basic(auth)
            || (auth.exec.is_some() && auth.auth_provider.is_some())
            || ((has_bearer(auth) || username)
                && (auth.exec.is_some() || auth.auth_provider.is_some()))
        {
            return Err(Error::Config(
                "The original kubeconfig offers competing credentials. Choose one sign-in method before copying a command.".into(),
            ));
        }
        Ok(())
    }

    fn write(&mut self, config: &Kubeconfig) -> Result<tempfile::TempPath> {
        let mut scratch = tempfile::Builder::new()
            .prefix("context-")
            .tempfile_in(self.directory()?)?;
        serde_json::to_writer(&mut scratch, config)?;
        Ok(scratch.into_temp_path())
    }

    pub(crate) fn process_target(
        &mut self,
        file: &Kubeconfig,
        context: &str,
        source: u64,
        session: Option<&CloudSession>,
        for_proxy: bool,
        kubectl: Option<&str>,
    ) -> Result<ProcessTarget> {
        let oidc = crate::client::watch::oidc(file, context);
        let mut config = selected(file, context)?;
        if let Some(session) = session {
            session.apply(&mut config, context)?;
        }
        let oidc_expires_at = match config
            .auth_infos
            .first_mut()
            .and_then(|u| u.auth_info.as_mut())
        {
            Some(auth) if session.is_some() => {
                // Supported cloud logins always return a bearer, so no old token survives.
                check_method(auth)?;
                plugin_only(auth);
                None
            }
            Some(auth) => process_credentials(auth, for_proxy)?,
            None => None,
        };
        if let Some(exec) = config
            .auth_infos
            .first_mut()
            .and_then(|entry| entry.auth_info.as_mut()?.exec.as_mut())
        {
            pin_kubectl(exec, kubectl)?;
        }
        let file = self.write(&config)?;
        let Self::Open { closing, .. } = self else {
            return Err(Error::Config("Rubick is closing.".into()));
        };
        let kubeconfig = std::env::join_paths([file.as_os_str()]).map_err(|_| {
            Error::Config("The temporary kubeconfig cannot be used as a single path.".into())
        })?;
        Ok(ProcessTarget {
            closing: closing.clone(),
            oidc,
            cli: CliTarget {
                context: context.to_owned(),
                source,
                kubeconfig,
                aws_profile: session
                    .filter(|s| s.target.provider == CloudLoginProvider::AwsSso)
                    .and_then(|s| s.target.identity.clone()),
                google_account: None,
                azure_tenant: None,
            },
            file,
            oidc_expires_at,
        })
    }
}

impl CloudSession {
    // A copied command outlives the click. Only this restricted export may be kept for a session.
    pub(super) fn pinned_file(
        &self,
        file: &Kubeconfig,
        context: &str,
        files: &mut CliFiles,
    ) -> Result<OsString> {
        if let Some(auth) = crate::client::watch::user(file, context) {
            check_method(auth)?;
        }
        files.directory()?;
        if let Some(path) = self.cli_config.get() {
            return Ok(path.as_os_str().to_owned());
        }
        let mut config = selected(file, context)?;
        self.apply(&mut config, context)?;
        let cluster = config.clusters[0]
            .cluster
            .as_mut()
            .ok_or_else(|| Error::NotConnected(context.into()))?;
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
        let auth = config
            .auth_infos
            .first_mut()
            .and_then(|entry| entry.auth_info.as_mut())
            .ok_or_else(|| Error::Config("Missing cloud user".into()))?;
        if let Some(exec) = &mut auth.exec {
            portable_exec(exec)?;
        }
        plugin_only(auth);
        let scratch = files.write(&config)?;
        let path = self.cli_config.get_or_init(|| scratch);
        Ok(path.as_os_str().to_owned())
    }
}

#[cfg(test)]
mod tests {
    use super::super::{account_for, configured_login, tests::gke};
    use crate::{client::K8sClientManager, config::AppConfig, error::Error};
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

    /// The copied command opens the original. It must not skip the same
    /// plugin the app and its private process snapshot would use.
    #[tokio::test]
    async fn copied_and_started_commands_cannot_disagree_on_competing_credentials() {
        for other in [
            "token: placeholder",
            "tokenFile: session",
            "username: example, password: placeholder",
            "client-certificate: user.pem, client-key: user.key",
            "auth-provider: {name: oidc, config: {id-token: placeholder}}",
        ] {
            let config = Kubeconfig::from_yaml(&format!(
                "clusters: [{{name: c, cluster: {{server: 'https://test.invalid'}}}}]\n\
                contexts: [{{name: prod, context: {{cluster: c, user: a}}}}]\n\
                users: [{{name: a, user: {{exec: {{command: example}}, {other}}}}}]"
            ))
            .unwrap();
            let (manager, _file) = loaded(&config).await;
            assert!(matches!(
                manager.cli_target("prod").await,
                Err(Error::Config(_))
            ));
            let process = manager
                .process_target_for_login("prod", None, "kubectl")
                .await;
            if other.starts_with("auth-provider") {
                let snapshot =
                    Kubeconfig::read_from(&process.as_ref().unwrap().cli.kubeconfig).unwrap();
                let auth = snapshot.auth_infos[0].auth_info.as_ref().unwrap();
                assert_eq!(
                    auth.exec.as_ref().unwrap().command.as_deref(),
                    Some("example")
                );
                assert!(
                    auth.token.is_none()
                        && auth.token_file.is_none()
                        && auth.auth_provider.is_none()
                );
            } else {
                assert!(matches!(process, Err(Error::Config(_))));
            }
        }
    }

    /// A plugin may answer with a certificate while the direct client keeps its bearer.
    #[test]
    fn a_child_snapshot_never_drops_the_bearer_beside_an_exec_certificate() {
        for inline in [false, true] {
            let mut file = gke();
            let auth = file.auth_infos[0].auth_info.as_mut().unwrap();
            if inline {
                auth.token = Some("fixture".into());
            } else {
                auth.token_file = Some("fixture.token".into());
            }
            assert!(super::process_credentials(auth, false).is_err());
        }
    }

    /// Client-go may choose Basic with only a username, while kube requires a password too.
    #[test]
    fn a_child_snapshot_does_not_export_a_username_over_dynamic_credentials() {
        for mut file in [gke(), oidc(chrono::Utc::now().timestamp() + 3600)] {
            let auth = file.auth_infos[0].auth_info.as_mut().unwrap();
            auth.username = Some("reader".into());
            assert!(super::CliFiles::check_original_identity(auth).is_err());
            super::process_credentials(auth, false).unwrap();
            assert!(auth.username.is_none());
            assert!(auth.exec.is_some() || auth.token.is_some());
        }
    }

    /// kubectl sends Basic for a lone username. kube-client requires an actual password.
    #[test]
    fn a_child_snapshot_does_not_invent_basic_auth_without_a_password() {
        let mut auth = kube::config::AuthInfo {
            username: Some("reader".into()),
            ..Default::default()
        };
        assert!(super::CliFiles::check_original_identity(&auth).is_err());
        assert!(super::process_credentials(&mut auth, false).is_err());
    }

    /// kubectl cannot combine a bearer with the Basic method selected by kube-client.
    #[test]
    fn a_child_snapshot_rejects_competing_basic_and_bearer_credentials() {
        let mut auth = kube::config::AuthInfo {
            username: Some("reader".into()),
            password: Some("fixture".into()),
            token: Some("bearer-fixture".into()),
            ..Default::default()
        };
        assert!(super::CliFiles::check_original_identity(&auth).is_err());
        assert!(super::process_credentials(&mut auth, false).is_err());
        auth.token = None;
        super::CliFiles::check_original_identity(&auth).unwrap();
        super::process_credentials(&mut auth, false).unwrap();
        assert!(auth.username.is_some() && auth.password.is_some());
    }

    /// An incomplete Basic method must not replace the client certificate on a private command.
    #[test]
    fn a_child_snapshot_keeps_the_certificate_without_a_stray_username() {
        let mut auth = kube::config::AuthInfo {
            username: Some("reader".into()),
            client_certificate: Some("client.crt".into()),
            client_key: Some("client.key".into()),
            ..Default::default()
        };
        assert!(super::CliFiles::check_original_identity(&auth).is_err());
        super::process_credentials(&mut auth, false).unwrap();
        assert!(auth.username.is_none());
        assert!(auth.client_certificate.is_some() && auth.client_key.is_some());
    }

    /// A bearer remains usable for a private command if the incomplete Basic method is removed.
    #[test]
    fn a_child_snapshot_keeps_the_explicit_bearer_instead_of_an_incomplete_basic_method() {
        for inline in [false, true] {
            let mut auth = kube::config::AuthInfo {
                username: Some("reader".into()),
                token: inline.then(|| "bearer-fixture".into()),
                token_file: (!inline).then(|| "token-fixture".into()),
                ..Default::default()
            };
            assert!(super::CliFiles::check_original_identity(&auth).is_err());
            super::process_credentials(&mut auth, false).unwrap();
            assert!(auth.username.is_none());
            assert_eq!(auth.token.is_some(), inline);
            assert_eq!(auth.token_file.is_some(), !inline);
        }
    }

    /// A browser-selected cloud plugin always issues a bearer, so the stale one can be removed.
    #[tokio::test]
    async fn a_child_snapshot_reconciles_the_verified_cloud_plugin_for_export_and_execution() {
        for inline in [false, true] {
            let mut file = gke();
            let auth = file.auth_infos[0].auth_info.as_mut().unwrap();
            auth.username = Some("reader".into());
            auth.token = inline.then(|| "old-fixture".into());
            auth.token_file = (!inline).then(|| "old-file".into());
            let session = super::CloudSession::fixture(&file).await;
            let (manager, _original) = loaded(&file).await;
            let held = manager
                .process_target_for_login("prod", Some(&session), "kubectl")
                .await
                .unwrap();
            manager.use_cloud_session("prod", session);
            let copied = manager.cli_target("prod").await.unwrap();
            for path in [&held.cli.kubeconfig, &copied.kubeconfig] {
                let selected = Kubeconfig::read_from(path).unwrap();
                let auth = selected.auth_infos[0].auth_info.as_ref().unwrap();
                assert!(
                    auth.username.is_none() && auth.token.is_none() && auth.token_file.is_none()
                );
                assert!(auth.exec.is_some());
            }
        }
    }

    /// A pinned GKE account must not silently replace Basic or mutual TLS on export.
    #[tokio::test]
    async fn a_pinned_cloud_command_keeps_the_same_identity_checks_as_a_process() {
        for basic in [true, false] {
            let mut file = gke();
            let auth = file.auth_infos[0].auth_info.as_mut().unwrap();
            if basic {
                auth.username = Some("viewer".into());
                auth.password = Some("placeholder".into());
            } else {
                auth.client_certificate = Some("viewer.pem".into());
                auth.client_key = Some("viewer.key".into());
            }
            let session = super::CloudSession::fixture(&file).await;
            let (manager, _file) = loaded(&file).await;
            assert!(matches!(
                manager
                    .process_target_for_login("prod", Some(&session), "kubectl")
                    .await,
                Err(Error::Config(_))
            ));
            manager.use_cloud_session("prod", session);
            assert!(matches!(
                manager.cli_target("prod").await,
                Err(Error::Config(_))
            ));
        }
    }

    fn credential_file(launcher: &str, path: Option<&str>) -> Kubeconfig {
        let mut file = Kubeconfig::from_yaml(
            "clusters: [{name: c, cluster: {server: 'https://test.invalid'}}]\n\
             contexts: [{name: prod, context: {cluster: c, user: a}}]\n\
             users: [{name: a, user: {exec: {command: kubectl, args: [oidc-login, get-token]}}}]",
        )
        .unwrap();
        let exec = file.auth_infos[0]
            .auth_info
            .as_mut()
            .unwrap()
            .exec
            .as_mut()
            .unwrap();
        exec.command = Some(launcher.to_owned());
        exec.env = path.map(|value| {
            vec![[
                ("name".to_owned(), "PATH".to_owned()),
                ("value".to_owned(), value.to_owned()),
            ]
            .into()]
        });
        file
    }

    /// The child must use the same kubectl as sign-in even if its own PATH would choose another one.
    #[test]
    fn a_kubectl_choice_reaches_helm_and_the_proxy_without_replacing_the_helpers_path() {
        let root = tempfile::tempdir().unwrap();
        let launcher = root.path().join("custom-kubectl");
        std::fs::write(&launcher, b"fixture").unwrap();
        let selected = launcher.to_str().unwrap();
        for proxy in [true, false] {
            for path in [None, Some(""), Some("plugin-tools")] {
                let input = credential_file("kubectl", path);
                let mut files = super::CliFiles::Unused;
                let target = files
                    .process_target(&input, "prod", 0, None, proxy, Some(selected))
                    .unwrap();
                let file = Kubeconfig::read_from(&target.cli.kubeconfig).unwrap();
                let exec = file.auth_infos[0]
                    .auth_info
                    .as_ref()
                    .unwrap()
                    .exec
                    .as_ref()
                    .unwrap();
                assert_eq!(exec.command.as_deref(), Some(selected));
                let actual = crate::commands::binaries::exec_path(exec).unwrap();
                if let Some(path) = path {
                    assert_eq!(actual, path);
                } else {
                    assert_eq!(
                        std::env::split_paths(actual).next().as_deref(),
                        Some(root.path())
                    );
                }
                assert_eq!(
                    crate::client::watch::user(&input, "prod")
                        .unwrap()
                        .exec
                        .as_ref()
                        .unwrap()
                        .command
                        .as_deref(),
                    Some("kubectl")
                );
            }
        }
    }

    /// An absolute kubeconfig entry owns its helper directory, even with a different configured proxy.
    #[test]
    fn a_kubectl_choice_does_not_override_an_explicit_launcher_or_its_helper_directory() {
        let root = tempfile::tempdir().unwrap();
        let directory = root.path().join("explicit");
        let exact = directory.join("kubectl");
        let configured = root.path().join("custom-kubectl");
        let input = credential_file(exact.to_str().unwrap(), None);
        let mut files = super::CliFiles::Unused;
        let target = files
            .process_target(&input, "prod", 0, None, true, configured.to_str())
            .unwrap();
        let file = Kubeconfig::read_from(&target.cli.kubeconfig).unwrap();
        let exec = crate::client::watch::user(&file, "prod")
            .unwrap()
            .exec
            .as_ref()
            .unwrap();
        assert_eq!(exec.command.as_deref(), exact.to_str());
        let search = crate::commands::binaries::exec_path(exec).unwrap();
        assert_eq!(
            std::env::split_paths(search).next().as_deref(),
            Some(directory.as_path())
        );
    }

    /// An unavailable selection cannot silently authorize a PATH-based fallback in the snapshot.
    #[test]
    fn a_kubectl_choice_is_required_for_a_bare_snapshot_launcher_only() {
        for proxy in [false, true] {
            let mut files = super::CliFiles::Unused;
            assert!(matches!(
                files.process_target(
                    &credential_file("kubectl", None),
                    "prod",
                    0,
                    None,
                    proxy,
                    None
                ),
                Err(Error::Plugin(_))
            ));
            let other = credential_file("other", None);
            let target = files
                .process_target(&other, "prod", 0, None, proxy, None)
                .unwrap();
            let file = Kubeconfig::read_from(&target.cli.kubeconfig).unwrap();
            let exec = crate::client::watch::user(&file, "prod")
                .unwrap()
                .exec
                .as_ref()
                .unwrap();
            assert_eq!(exec.command.as_deref(), Some("other"));
            assert!(exec.env.is_none());
        }
    }

    /// A merged kubeconfig must not expose another account or move the plugin's files.
    #[tokio::test]
    async fn a_process_snapshot_scopes_and_resolves_the_selected_entries() {
        let file = Kubeconfig::from_yaml(
            "clusters:
- {name: shop, cluster: {server: 'https://shop.example.org', certificate-authority: ca.pem}}
- {name: other, cluster: {server: 'https://other.example.org'}}
contexts:
- {name: other, context: {cluster: other, user: unrelated}}
- {name: prod, context: {cluster: shop, user: reader, namespace: stock}}
users:
- {name: unrelated, user: {token: unrelated-fixture}}
- name: reader
  user:
    exec: {command: ./tools/login, args: [get-token]}
    as: viewer
    as-groups: [audit]
current-context: other",
        )
        .unwrap();
        let (manager, original) = loaded(&file).await;
        let target = manager
            .process_target_for_login("prod", None, "kubectl")
            .await
            .unwrap();
        let path = PathBuf::from(&target.cli.kubeconfig);
        let selected = Kubeconfig::from_yaml(&std::fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(selected.contexts.len(), 1);
        assert_eq!(selected.current_context.as_deref(), Some("prod"));
        assert_eq!(
            selected.contexts[0]
                .context
                .as_ref()
                .unwrap()
                .namespace
                .as_deref(),
            Some("stock")
        );
        assert_eq!(selected.clusters.len(), 1);
        assert_eq!(selected.auth_infos.len(), 1);
        let base = original.path().parent().unwrap().canonicalize().unwrap();
        let cluster = selected.clusters[0].cluster.as_ref().unwrap();
        assert_eq!(
            PathBuf::from(cluster.certificate_authority.as_ref().unwrap()),
            base.join("ca.pem")
        );
        let auth = selected.auth_infos[0].auth_info.as_ref().unwrap();
        assert_eq!(auth.impersonate.as_deref(), Some("viewer"));
        let command = auth.exec.as_ref().unwrap().command.as_ref().unwrap();
        assert_eq!(PathBuf::from(command), base.join("tools/login"));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            for entry in [&*path, path.parent().unwrap()] {
                assert_eq!(
                    std::fs::metadata(entry).unwrap().permissions().mode() & 0o077,
                    0
                );
            }
        }
        manager.shutdown_proxies().await;
        assert!(!path.exists());
        assert!(original.path().exists());
    }

    fn oidc(exp: i64) -> Kubeconfig {
        use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
        let header = URL_SAFE_NO_PAD.encode(br#"{"alg":"RS256"}"#);
        let payload = URL_SAFE_NO_PAD.encode(format!(r#"{{"exp":{exp}}}"#));
        Kubeconfig::from_yaml(&format!(
            "clusters: [{{name: c, cluster: {{server: 'https://shop.example.org'}}}}]
contexts: [{{name: prod, context: {{cluster: c, user: reader}}}}]
users:
- name: reader
  user:
    auth-provider:
      name: oidc
      config:
        id-token: {header}.{payload}.fixture
        refresh-token: refresh-fixture
        client-secret: client-fixture"
        ))
        .unwrap()
    }

    /// Only Rubick can rotate a refresh token and persist its replacement in the source.
    #[tokio::test]
    async fn a_process_snapshot_leaves_oidc_refresh_to_the_original_file() {
        use secrecy::ExposeSecret;
        let file = oidc(chrono::Utc::now().timestamp() + 3600);
        let (manager, original) = loaded(&file).await;
        let before = std::fs::read(original.path()).unwrap();
        let target = manager
            .process_target_for_login("prod", None, "kubectl")
            .await
            .unwrap();
        assert!(target.oidc_expires_at.is_some());
        let selected = Kubeconfig::read_from(&target.cli.kubeconfig).unwrap();
        let user = selected.auth_infos[0].auth_info.as_ref().unwrap();
        assert!(user.auth_provider.is_none());
        let provider = file.auth_infos[0]
            .auth_info
            .as_ref()
            .unwrap()
            .auth_provider
            .as_ref()
            .unwrap();
        assert!(
            user.token.as_ref().unwrap().expose_secret() == provider.config["id-token"],
            "the snapshot must send the issued bearer"
        );
        drop(target);
        assert!(
            std::fs::read(original.path()).unwrap() == before,
            "packaging must not modify the source"
        );
    }

    /// An OIDC bearer and transport client certificate authenticate different hops.
    #[test]
    fn a_process_snapshot_keeps_the_client_certificate_beside_oidc() {
        use secrecy::ExposeSecret;
        for inline in [false, true] {
            let mut file = oidc(chrono::Utc::now().timestamp() + 3600);
            let auth = file.auth_infos[0].auth_info.as_mut().unwrap();
            if inline {
                auth.client_certificate_data = Some("certificate-fixture".into());
                auth.client_key_data = Some("key-fixture".into());
            } else {
                auth.client_certificate = Some("client.crt".into());
                auth.client_key = Some("client.key".into());
            }
            auth.token_file = Some("different-token".into());
            super::process_credentials(auth, false).unwrap().unwrap();
            assert!(auth.token.is_some());
            assert!(auth.auth_provider.is_none() && auth.token_file.is_none());
            if inline {
                assert_eq!(
                    auth.client_certificate_data.as_deref(),
                    Some("certificate-fixture")
                );
                assert!(auth
                    .client_key_data
                    .as_ref()
                    .is_some_and(|k| k.expose_secret() == "key-fixture"));
            } else {
                assert_eq!(auth.client_certificate.as_deref(), Some("client.crt"));
                assert_eq!(auth.client_key.as_deref(), Some("client.key"));
            }
        }
    }

    /// Client-go may skip an exec plugin when the file already supplies a TLS identity.
    #[test]
    fn a_process_snapshot_declines_a_certificate_that_would_supersede_the_plugin() {
        let mut file = gke();
        let auth = file.auth_infos[0].auth_info.as_mut().unwrap();
        auth.client_certificate = Some("client.crt".into());
        auth.client_key = Some("client.key".into());
        assert!(super::process_credentials(auth, false).is_err());
    }

    /// kube-client can select Basic ahead of a prepared token. No child may guess which one won.
    #[test]
    fn a_process_snapshot_declines_competing_basic_and_dynamic_credentials() {
        for mut file in [gke(), oidc(chrono::Utc::now().timestamp() + 3600)] {
            let auth = file.auth_infos[0].auth_info.as_mut().unwrap();
            auth.username = Some("reader".into());
            auth.password = Some("password-fixture".into());
            assert!(super::process_credentials(auth, false).is_err());
        }
    }

    /// A stale bearer cannot be repaired by spending the original's refresh token elsewhere.
    #[tokio::test]
    async fn a_process_snapshot_refuses_an_expired_oidc_identity() {
        let (manager, _original) = loaded(&oidc(1)).await;
        assert!(manager
            .process_target_for_login("prod", None, "kubectl")
            .await
            .is_err());
    }

    /// Each child owns its own file, including when a cloud profile already has an export.
    #[tokio::test]
    async fn a_process_snapshot_keeps_the_cloud_selection_until_the_child_finishes() {
        let file = gke();
        let session = super::CloudSession::fixture(&file).await;
        let (manager, _original) = loaded(&file).await;
        let first = manager
            .process_target_for_login("prod", Some(&session), "kubectl")
            .await
            .unwrap();
        let next = manager
            .process_target_for_login("prod", Some(&session), "kubectl")
            .await
            .unwrap();
        assert_ne!(first.cli.kubeconfig, next.cli.kubeconfig);
        let path = PathBuf::from(&first.cli.kubeconfig);
        let selected = Kubeconfig::read_from(&path).unwrap();
        let exec = selected.auth_infos[0]
            .auth_info
            .as_ref()
            .unwrap()
            .exec
            .as_ref()
            .unwrap();
        assert!(exec
            .args
            .as_ref()
            .unwrap()
            .windows(2)
            .any(|p| p == ["--account", "ops@example.org"]));
        drop(session);
        assert!(path.exists());
        drop(first);
        assert!(!path.exists());
        assert!(PathBuf::from(&next.cli.kubeconfig).exists());
    }

    /// A prepared command that has not started yet must not hold up or outlive shutdown.
    #[tokio::test]
    async fn a_child_snapshot_cannot_launch_after_shutdown() {
        let (manager, _original) = loaded(&gke()).await;
        let target = manager
            .process_target_for_login("prod", None, "kubectl")
            .await
            .unwrap();
        let path = target.file.to_path_buf();
        assert!(path.exists());
        tokio::time::timeout(
            std::time::Duration::from_secs(2),
            manager.shutdown_proxies(),
        )
        .await
        .unwrap();
        assert!(!path.exists());
        assert!(target.launch().is_err());
    }

    /// Only proxy startup verifies a known rotation and immediately probes the new bearer.
    #[test]
    fn a_child_snapshot_keeps_the_renewal_margin_for_helm() {
        let mut file = oidc(chrono::Utc::now().timestamp() + 50);
        let auth = file.auth_infos[0].auth_info.as_mut().unwrap();
        assert!(super::process_credentials(auth, false).is_err());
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
        manager.shutdown_proxies().await;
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

    /// Settings uses the real file's directory. A KUBECONFIG entry uses the link's.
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
        manager
            .load_kubeconfig_from_path(link.clone())
            .await
            .unwrap();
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
            original
                .path()
                .canonicalize()
                .unwrap()
                .parent()
                .unwrap()
                .join("ca.pem")
                .to_str()
        );
        let mut loaded = crate::client::LoadedKubeconfig::default();
        loaded
            .load_selected(&crate::client::Lookup::new(
                vec![],
                Some(link.into_os_string()),
            ))
            .unwrap();
        let file = loaded.checked().unwrap();
        let session = super::CloudSession::fixture(file).await;
        let mut files = super::CliFiles::default();
        let exported = session.pinned_file(file, "prod", &mut files).unwrap();
        let process = files
            .process_target(file, "prod", 0, Some(&session), true, None)
            .unwrap();
        for config in [exported, process.cli.kubeconfig] {
            let copy = Kubeconfig::read_from(config).unwrap();
            assert_eq!(
                copy.clusters[0]
                    .cluster
                    .as_ref()
                    .unwrap()
                    .certificate_authority
                    .as_deref(),
                dir.path().canonicalize().unwrap().join("ca.pem").to_str()
            );
        }
        manager.shutdown_proxies().await;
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
        manager.shutdown_proxies().await;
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
