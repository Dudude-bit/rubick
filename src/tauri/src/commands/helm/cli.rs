//! CLI-driven helm commands — anything that mutates cluster state
//! (install / upgrade / rollback / uninstall / repo CRUD / search)
//! shells out to the helm binary instead of the API server.

use crate::cli::CliAvailability;
use crate::client::{CliTarget, ProcessLease, ProcessTarget};
use crate::error::{Error, PluginError, Result};
use crate::shell::ShellCommand;
use crate::state::AppState;
use serde::Deserialize;
use std::io::Write;
use std::time::Duration;
use tauri::State;

use super::manager::helm_manager;
use super::types::{HelmChartSearchResult, HelmInstallOptions, HelmRepository};

/// Check if Helm CLI is available
///
/// This command checks whether helm is available on the system,
/// returns version information, and lists all paths that were searched.
#[tauri::command]
pub async fn check_helm_availability() -> Result<CliAvailability> {
    let manager = helm_manager().await;
    Ok(manager.check_availability().await)
}

/// Run helm on its own files: repositories and the chart search.
async fn exec_helm_cli(args: &[&str], timeout_secs: u64) -> Result<String> {
    run(helm(args, timeout_secs).await?).await
}

/// Run helm against the cluster the app is showing.
async fn exec_helm_on_cluster(
    state: &AppState,
    args: &[&str],
    timeout_secs: u64,
    values: Option<&str>,
) -> Result<String> {
    let (mut command, lease) = prepare_helm(state, helm(args, timeout_secs)).await?;
    let file = values
        .map(|values| values_file(values, &lease.file))
        .transpose()
        .map_err(|e| {
            Error::Plugin(PluginError::ExecutionFailed(format!(
                "Failed to write values file: {e}"
            )))
        })?;
    if let Some(file) = &file {
        command = command.arg("-f").arg(file.as_os_str());
    }
    run_held(
        lease,
        file,
        async move { reported(command.run_to_exit().await) },
    )
    .await
}

// Closing a window may abandon the IPC future while Helm is applying a release.
async fn run_held(
    lease: ProcessLease,
    file: Option<tempfile::TempPath>,
    run: impl std::future::Future<Output = Result<String>> + Send + 'static,
) -> Result<String> {
    tokio::spawn(async move {
        let result = run.await;
        drop(file);
        drop(lease);
        result
    })
    .await
    .map_err(|_| Error::Internal("The Helm command did not finish.".into()))?
}

async fn prepare_helm(
    state: &AppState,
    lookup: impl std::future::Future<Output = Result<ShellCommand>>,
) -> Result<(ShellCommand, ProcessLease)> {
    let here = state.here()?;
    let command = lookup.await?;
    let target = current_target(state).await?;
    here.check_client()?;
    if here.context != target.cli.context
        || state.get_current_context().as_ref() != Some(&here.context)
    {
        return Err(Error::NotConnected(here.context));
    }
    let (cli, lease) = target.launch()?;
    Ok((aimed(command, &cli), lease))
}

async fn helm(args: &[&str], timeout_secs: u64) -> Result<ShellCommand> {
    let manager = helm_manager().await;
    Ok(manager
        .command()
        .await?
        .args(args)
        .timeout(Duration::from_secs(timeout_secs)))
}

/// What helm said, as it may leave this process: an install prints the
/// chart's notes, and notes are judged like the ones the release keeps.
async fn run(cmd: ShellCommand) -> Result<String> {
    reported(cmd.run_success().await)
}

fn reported(result: std::result::Result<String, crate::shell::ShellError>) -> Result<String> {
    let mut said = match result {
        Ok(said) => Ok(said),
        Err(e) => Err(e.to_string()),
    };
    let (Ok(text) | Err(text)) = &mut said;
    crate::resources::withhold_text(text);
    said.map_err(|e| Error::Plugin(PluginError::ExecutionFailed(e)))
}

/// The cluster a mutation is for. No current context is an error, never a
/// helm left to pick its own.
async fn current_target(state: &AppState) -> Result<ProcessTarget> {
    let context = state
        .get_current_context()
        .ok_or_else(|| Error::Internal(crate::error::messages::NO_CLUSTER.to_string()))?;
    state
        .client_manager
        .connected_process_target(&context)
        .await
}

/// The context by name, in the files the app read it from.
fn aimed(cmd: ShellCommand, target: &CliTarget) -> ShellCommand {
    let cmd = target
        .cloud_environment()
        .fold(cmd, |cmd, (key, value)| cmd.env(key, value));
    // Helm's own server and identity overrides take precedence over KUBECONFIG.
    cmd.without_env_prefix("HELM_KUBE")
        .arg("--kube-context")
        .arg(&target.context)
        .env("KUBECONFIG", &target.kubeconfig)
}

/// Rollback Helm release to a previous revision
#[tauri::command]
pub async fn helm_rollback(
    name: String,
    namespace: String,
    revision: i32,
    state: State<'_, AppState>,
) -> Result<String> {
    crate::validation::validate_dns_subdomain(&name)?;
    crate::validation::validate_namespace(&namespace)?;

    let revision_str = revision.to_string();

    exec_helm_on_cluster(
        &state,
        &["rollback", &name, &revision_str, "-n", &namespace],
        120,
        None,
    )
    .await
}

/// Uninstall Helm release
#[tauri::command]
pub async fn helm_uninstall(
    name: String,
    namespace: String,
    state: State<'_, AppState>,
) -> Result<String> {
    crate::validation::validate_dns_subdomain(&name)?;
    crate::validation::validate_namespace(&namespace)?;

    exec_helm_on_cluster(&state, &["uninstall", &name, "-n", &namespace], 120, None).await
}

/// List Helm repositories
#[tauri::command]
pub async fn list_helm_repos() -> Result<Vec<HelmRepository>> {
    let output = exec_helm_cli(&["repo", "list", "-o", "json"], 30).await?;

    let repos: Vec<HelmRepository> = serde_json::from_str(&output).map_err(|e| {
        Error::Plugin(PluginError::ExecutionFailed(format!(
            "Failed to parse repos: {e}"
        )))
    })?;

    Ok(repos)
}

/// Add Helm repository
#[tauri::command]
pub async fn add_helm_repo(name: String, url: String) -> Result<String> {
    exec_helm_cli(&["repo", "add", &name, &url], 60).await
}

/// Remove Helm repository
#[tauri::command]
pub async fn remove_helm_repo(name: String) -> Result<String> {
    exec_helm_cli(&["repo", "remove", &name], 30).await
}

/// Update Helm repositories
#[tauri::command]
pub async fn update_helm_repos() -> Result<String> {
    exec_helm_cli(&["repo", "update"], 120).await
}

/// One row of `helm search repo -o json`.
#[derive(Deserialize)]
struct SearchResult {
    name: String,
    version: String,
    app_version: String,
    description: String,
}

/// Search for Helm charts in repositories
#[tauri::command]
pub async fn helm_search_charts(keyword: String) -> Result<Vec<HelmChartSearchResult>> {
    // Search in all repos
    let output = exec_helm_cli(&["search", "repo", &keyword, "-o", "json"], 30).await?;

    let results: Vec<SearchResult> = serde_json::from_str(&output).map_err(|e| {
        Error::Plugin(PluginError::ExecutionFailed(format!(
            "Failed to parse search results: {e}"
        )))
    })?;

    Ok(results
        .into_iter()
        .map(|r| HelmChartSearchResult {
            name: r.name,
            version: r.version,
            app_version: r.app_version,
            description: r.description,
        })
        .collect())
}

/// Helper for install/upgrade operations
async fn helm_install_or_upgrade(
    command: &str,
    options: &HelmInstallOptions,
    state: &AppState,
) -> Result<String> {
    let values = values_to_send(options)?;
    let mut args = vec![
        command.to_string(),
        options.release_name.clone(),
        options.chart.clone(),
        "-n".to_string(),
        options.namespace.clone(),
    ];

    if let Some(version) = &options.version {
        args.push("--version".to_string());
        args.push(version.clone());
    }

    // Only for install
    if command == "install" && options.create_namespace {
        args.push("--create-namespace".to_string());
    }

    if options.wait {
        args.push("--wait".to_string());
    }

    if let Some(timeout) = &options.timeout {
        args.push("--timeout".to_string());
        args.push(timeout.clone());
    }

    let args_refs: Vec<&str> = args.iter().map(std::string::String::as_str).collect();
    exec_helm_on_cluster(state, &args_refs, 300, values).await
}

/// The values helm is to be handed, or none to leave it the ones the release
/// has. Values copied off the Values tab hold the placeholder where the app
/// withheld a private key, and helm would store it as the key: those are
/// refused, by the text, so no way of writing YAML carries it through.
fn values_to_send(options: &HelmInstallOptions) -> Result<Option<&str>> {
    let values = options.values.as_deref().filter(|v| !v.trim().is_empty());
    match values {
        Some(text) if crate::resources::withheld_in_document(text) => Err(Error::WithheldValue {
            keys: crate::resources::placeholders_in(text),
        }),
        values => Ok(values),
    }
}

/// The values as a file for `-f`: readable by this user only, since values
/// carry passwords, and removed when dropped.
fn values_file(values: &str, snapshot: &std::path::Path) -> std::io::Result<tempfile::TempPath> {
    let directory = snapshot.parent().ok_or(std::io::ErrorKind::InvalidInput)?;
    let mut file = tempfile::Builder::new()
        .prefix("helm-values-")
        .suffix(".yaml")
        .tempfile_in(directory)?;
    file.write_all(values.as_bytes())?;
    Ok(file.into_temp_path())
}

/// Install a Helm chart
#[tauri::command]
pub async fn helm_install(
    options: HelmInstallOptions,
    state: State<'_, AppState>,
) -> Result<String> {
    crate::validation::validate_dns_subdomain(&options.release_name)?;
    crate::validation::validate_namespace(&options.namespace)?;
    helm_install_or_upgrade("install", &options, &state).await
}

/// Upgrade a Helm release
#[tauri::command]
pub async fn helm_upgrade(
    options: HelmInstallOptions,
    state: State<'_, AppState>,
) -> Result<String> {
    crate::validation::validate_dns_subdomain(&options.release_name)?;
    crate::validation::validate_namespace(&options.namespace)?;
    helm_install_or_upgrade("upgrade", &options, &state).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cluster_target() -> CliTarget {
        CliTarget {
            source: 0,
            context: "prod".into(),
            kubeconfig: "/selected/config".into(),
            aws_profile: Some("selected".into()),
            google_account: Some("team@example.org".into()),
            azure_tenant: Some("team".into()),
        }
    }

    /// Helm's environment can replace the server, identity and TLS settings of a pinned file.
    #[test]
    fn a_helm_environment_cannot_redirect_a_cluster_command() {
        use std::ffi::OsString;
        let inherited = [
            "HELM_KUBEAPISERVER",
            "HELM_KUBEASGROUPS",
            "HELM_KUBEASUSER",
            "HELM_KUBECAFILE",
            "HELM_KUBECONTEXT",
            "HELM_KUBEINSECURE_SKIP_TLS_VERIFY",
            "HELM_KUBETLS_SERVER_NAME",
            "HELM_KUBETOKEN",
            "HELM_KUBE_FUTURE",
            "Helm_KubeMixedCase",
        ];
        let unrelated = [
            "HELM_NAMESPACE",
            "HELM_REPOSITORY_CACHE",
            "KUBE_EDITOR",
            "HTTP_PROXY",
        ];
        let command = aimed(
            ShellCommand::new("helm").arg("uninstall"),
            &cluster_target(),
        )
        .prepared(|| inherited.into_iter().chain(unrelated).map(OsString::from));
        for key in inherited {
            assert!(
                command
                    .as_std()
                    .get_envs()
                    .any(|(name, value)| name == key && value.is_none()),
                "still inherits {key}"
            );
        }
        for key in unrelated {
            assert!(
                !command.as_std().get_envs().any(|(name, _)| name == key),
                "changed {key}"
            );
        }
    }

    /// Tool configuration must not put a server override back after inheritance was filtered.
    #[test]
    fn a_helm_environment_cannot_restore_an_override_from_the_builder() {
        let configured = ShellCommand::new("helm")
            .arg("upgrade")
            .env("HELM_KUBEAPISERVER", "different-server")
            .env("HELM_KUBETOKEN", "fixture")
            .env("HELM_REPOSITORY_CONFIG", "local-repositories")
            .env("PATH", "tools");
        let command = aimed(configured, &cluster_target()).prepared(std::iter::empty);
        let env = |name: &str| {
            command
                .as_std()
                .get_envs()
                .find(|(key, _)| *key == name)
                .and_then(|(_, value)| value)
        };
        for key in ["HELM_KUBEAPISERVER", "HELM_KUBETOKEN"] {
            assert!(env(key).is_none());
        }
        for (key, value) in [
            ("PATH", "tools"),
            ("KUBECONFIG", "/selected/config"),
            ("HELM_REPOSITORY_CONFIG", "local-repositories"),
            ("AWS_PROFILE", "selected"),
            ("AWS_DEFAULT_PROFILE", "selected"),
            ("CLOUDSDK_CORE_ACCOUNT", "team@example.org"),
            ("AZURE_TENANT_ID", "team"),
        ] {
            assert!(env(key).is_some_and(|v| v == value), "missing {key}");
        }
    }

    /// Repository commands and unrelated tools retain their normal environment.
    #[test]
    fn a_helm_environment_is_only_filtered_for_cluster_operations() {
        for tool in ["helm", "other"] {
            let command = ShellCommand::new(tool)
                .arg("repo")
                .env("HELM_KUBEAPISERVER", "fixture")
                .prepared(|| std::iter::once("HELM_KUBETOKEN".into()));
            let mut env = command.as_std().get_envs();
            assert!(!env.any(|(name, _)| name == "HELM_KUBETOKEN"));
            assert!(command
                .as_std()
                .get_envs()
                .any(|(name, value)| name == "HELM_KUBEAPISERVER"
                    && value.is_some_and(|v| v == "fixture")));
        }
    }

    /// A replacement after lookup must not move an uninstall to the next cluster.
    #[tokio::test]
    async fn a_process_snapshot_keeps_helm_on_the_verified_cluster() {
        crate::tls::provider();
        let state = AppState::new().unwrap();
        let config = tempfile::NamedTempFile::new().unwrap();
        let before = "clusters: [{name: c, cluster: {server: 'http://127.0.0.1:41001'}}]\ncontexts: [{name: prod, context: {cluster: c}}]\n";
        std::fs::write(config.path(), before).unwrap();
        state
            .client_manager
            .load_kubeconfig_from_path(config.path().into())
            .await
            .unwrap();
        state.set_current_context(Some("prod".into()));
        state.client_manager.connect("prod").await.unwrap();
        let copied = state
            .client_manager
            .connected_cli_target("prod")
            .await
            .unwrap();
        assert_eq!(
            copied.kubeconfig,
            config.path().canonicalize().unwrap().as_os_str()
        );
        let prepared = prepare_helm(&state, async { Ok(ShellCommand::new("helm")) })
            .await
            .unwrap();
        let path = std::path::PathBuf::from(&prepared.0.envs["KUBECONFIG"]);
        std::fs::write(config.path(), before.replace("41001", "41002")).unwrap();
        let snapshot = kube::config::Kubeconfig::read_from(&path).unwrap();
        assert_eq!(
            snapshot.clusters[0]
                .cluster
                .as_ref()
                .unwrap()
                .server
                .as_deref(),
            Some("http://127.0.0.1:41001")
        );
        drop(prepared);
        assert!(!path.exists());
        assert!(config.path().exists());
    }

    /// A mutation may still be opening its files while the app is closing.
    #[tokio::test]
    async fn a_child_snapshot_holds_the_helm_file_through_quit_until_the_command_ends() {
        crate::tls::provider();
        let state = AppState::new().unwrap();
        let original = tempfile::NamedTempFile::new().unwrap();
        std::fs::write(original.path(), "clusters: [{name: c, cluster: {server: 'http://127.0.0.1:9'}}]\ncontexts: [{name: prod, context: {cluster: c}}]\n").unwrap();
        state
            .client_manager
            .load_kubeconfig_from_path(original.path().into())
            .await
            .unwrap();
        state.set_current_context(Some("prod".into()));
        state.client_manager.connect("prod").await.unwrap();
        let (command, lease) = prepare_helm(&state, async { Ok(ShellCommand::new("helm")) })
            .await
            .unwrap();
        let path = std::path::PathBuf::from(&command.envs["KUBECONFIG"]);
        let values = values_file("fixture: true", &lease.file).unwrap();
        let values_path = values.to_path_buf();
        let (entered, started) = tokio::sync::oneshot::channel();
        let (finish, finished) = tokio::sync::oneshot::channel();
        let ipc = run_held(lease, Some(values), async move {
            entered.send(()).unwrap();
            finished.await.unwrap();
            Err(Error::Internal("fixture failure".into()))
        });
        tokio::select! {
            _ = ipc => panic!("Helm returned before the command finished"),
            result = started => result.unwrap(),
        }
        let quit = crate::quit::WayOut::of(&state);
        let closing = quit.take();
        tokio::pin!(closing);
        tokio::select! {
            biased;
            () = &mut closing => panic!("quit returned while Helm still held its command"),
            () = tokio::task::yield_now() => {}
        }
        assert!(path.exists() && values_path.exists());
        assert!(current_target(&state).await.is_err());
        finish.send(()).unwrap();
        tokio::time::timeout(Duration::from_secs(2), closing)
            .await
            .unwrap();
        assert!(!path.exists() && !values_path.exists());
    }

    /// The window can still name a cluster while its next login is in progress.
    #[tokio::test]
    async fn a_helm_mutation_waits_for_the_connection_to_land() {
        crate::tls::provider();
        let state = AppState::new().unwrap();
        let config = tempfile::NamedTempFile::new().unwrap();
        std::fs::write(config.path(), "clusters: [{name: c, cluster: {server: 'http://127.0.0.1:9'}}]\ncontexts: [{name: prod, context: {cluster: c}}]\n").unwrap();
        state
            .client_manager
            .load_kubeconfig_from_path(config.path().into())
            .await
            .unwrap();
        state.set_current_context(Some("prod".into()));
        assert!(
            matches!(current_target(&state).await, Err(Error::NotConnected(name)) if name == "prod")
        );
        state.client_manager.connect("prod").await.unwrap();
        let target = current_target(&state).await.unwrap();
        assert_eq!(target.cli.context, "prod");
        assert_ne!(
            target.cli.kubeconfig,
            config.path().canonicalize().unwrap().as_os_str()
        );
        assert_eq!(target.file.as_os_str(), target.cli.kubeconfig);
    }

    /// A delayed lookup must not move an uninstall to the next session of the same name.
    #[tokio::test]
    async fn a_helm_mutation_stays_with_the_client_that_requested_it() {
        crate::tls::provider();
        let state = AppState::new().unwrap();
        let config = tempfile::NamedTempFile::new().unwrap();
        let manager = &state.client_manager;
        let load = |port: u16| {
            let text = format!("clusters: [{{name: c, cluster: {{server: 'http://127.0.0.1:{port}'}}}}]\ncontexts: [{{name: prod, context: {{cluster: c}}}}]\n");
            std::fs::write(config.path(), text).unwrap();
            manager.load_kubeconfig_from_path(config.path().into())
        };
        load(41001).await.unwrap();
        state.set_current_context(Some("prod".into()));
        manager.connect("prod").await.unwrap();
        let next = async {
            manager.disconnect("prod");
            load(41002).await?;
            manager.connect("prod").await?;
            Ok(ShellCommand::new("helm"))
        };
        assert!(
            matches!(prepare_helm(&state,next).await, Err(Error::NotConnected(name)) if name == "prod")
        );
        assert!(
            prepare_helm(&state, async { Ok(ShellCommand::new("helm")) })
                .await
                .is_ok()
        );
    }

    /// Given the context name alone, helm resolves it in its own kubeconfig.
    /// With a pinned file that is another file, and an uninstall lands on
    /// whichever cluster wears the same name there.
    #[tokio::test]
    async fn a_cluster_command_resolves_its_context_in_the_files_the_app_read() {
        let target = CliTarget {
            source: 0,
            context: "kubernetes-admin@kubernetes".to_string(),
            kubeconfig: "/clusters/prod.yaml".into(),
            aws_profile: Some("ops".into()),
            google_account: None,
            azure_tenant: None,
        };
        let stand_in = ShellCommand::new("sh").args([
            "-c",
            r#"printf '%s %s %s %s %s' "$KUBECONFIG" "$1" "$2" "$AWS_PROFILE" "$AWS_DEFAULT_PROFILE""#,
            "helm",
        ]);

        let seen = run(aimed(stand_in, &target)).await.expect("runs");

        assert_eq!(
            seen,
            "/clusters/prod.yaml --kube-context kubernetes-admin@kubernetes ops ops"
        );
    }

    fn options(values: Option<&str>) -> HelmInstallOptions {
        HelmInstallOptions {
            release_name: "web".to_string(),
            chart: "repo/web".to_string(),
            namespace: "shop".to_string(),
            version: None,
            values: values.map(str::to_string),
            create_namespace: false,
            wait: false,
            timeout: None,
        }
    }

    /// The Values tab shows the placeholder where it withheld a private
    /// key, with Copy. Pasted into Upgrade or Install and sent, helm stored
    /// the placeholder as the key. Fails if such values get as far as a
    /// file, however the YAML is written, or if clean values do not.
    #[test]
    fn values_that_still_hold_the_placeholder_are_never_handed_to_helm() {
        use crate::resources::WITHHELD_MARKER;
        let refused = |values: &str| match values_to_send(&options(Some(values))) {
            Err(Error::WithheldValue { keys }) => keys,
            other => panic!("sent: {other:?}"),
        };

        let copied = format!("password: hunter2\ntls:\n  privateKey: '{WITHHELD_MARKER}'\n");
        assert_eq!(refused(&copied), ["tls.privateKey"]);
        let json = r#"{"password":"\u003cwithheld: the app never shows a private key\u003e"}"#;
        assert_eq!(refused(json), ["password"]);
        let folded = "password: >-\n  <withheld: the app never\n  shows a private key>\n";
        assert_eq!(refused(folded), ["password"]);
        let allowed = r#"{"message":"\u003cpublic\u003e"}"#;
        assert_eq!(
            values_to_send(&options(Some(allowed))).unwrap(),
            Some(allowed)
        );
        let block = format!("privateKey: |-\n  {WITHHELD_MARKER}\n");
        assert_eq!(refused(&block), ["privateKey"]);
        // Text helm's parser may take and this one does not is still refused.
        assert!(refused(&format!("a: b: c\nkey: {WITHHELD_MARKER}\n")).is_empty());

        let clean = options(Some("password: hunter2\n"));
        let sent = values_to_send(&clean).expect("sent");
        assert_eq!(sent, Some("password: hunter2\n"));
        // No values at all: helm keeps the ones the release has.
        assert_eq!(values_to_send(&options(None)).expect("sent"), None);
        assert_eq!(values_to_send(&options(Some("  \n"))).expect("sent"), None);
    }

    /// The refusal comes before a file is written or a cluster is looked
    /// for: with no cluster connected, values that hold the placeholder are
    /// refused for what they hold, and clean ones for the missing cluster.
    #[tokio::test]
    async fn an_upgrade_and_an_install_refuse_the_placeholder_before_anything_else() {
        let state = AppState::new().expect("state");
        let copied = format!("privateKey: '{}'\n", crate::resources::WITHHELD_MARKER);

        for command in ["upgrade", "install"] {
            let refused = helm_install_or_upgrade(command, &options(Some(&copied)), &state).await;
            assert!(
                matches!(&refused, Err(Error::WithheldValue { keys }) if keys == &["privateKey"]),
                "{command}: {refused:?}"
            );
            let clean = helm_install_or_upgrade(command, &options(Some("a: b\n")), &state).await;
            assert!(
                matches!(clean, Err(Error::Internal(_))),
                "{command}: {clean:?}"
            );
        }
    }

    /// `helm install` prints the chart's notes, and the command hands back
    /// what helm printed. Fails if notes that print a key cross to the
    /// frontend, or if helm's ordinary words do not.
    #[tokio::test]
    async fn what_helm_prints_is_handed_back_without_a_private_key() {
        const KEY: &str = include_str!("../../../tests/fixtures/leaf.key.pem");
        let prints =
            |text: &str| ShellCommand::new("sh").args(["-c", r#"printf '%s' "$1""#, "helm", text]);

        let notes = format!("NAME: web\nNOTES:\nYour key:\n{KEY}");
        let said = run(prints(&notes)).await.expect("runs");
        assert_eq!(said, crate::resources::WITHHELD_MARKER);

        let said = run(prints("Release \"web\" has been upgraded.")).await;
        assert_eq!(said.expect("runs"), "Release \"web\" has been upgraded.");
    }

    /// Values carry passwords. Written with the default mode they sat in a
    /// shared temp directory, readable by every local user for the whole run.
    #[test]
    fn the_values_file_is_its_owners_alone_and_gone_after_the_run() {
        let directory = tempfile::tempdir().unwrap();
        let snapshot = directory.path().join("context");
        let file = values_file("password: hunter2\n", &snapshot).expect("written");
        let path = file.to_path_buf();
        assert_eq!(path.parent(), Some(directory.path()));

        assert_eq!(
            std::fs::read_to_string(&path).expect("readable"),
            "password: hunter2\n"
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&path)
                .expect("there")
                .permissions()
                .mode();
            assert_eq!(mode & 0o777, 0o600);
        }
        drop(file);
        assert!(!path.exists());
    }

    /// Without a current context the command used to run with no
    /// `--kube-context` at all, on whatever cluster helm itself points at.
    #[tokio::test]
    async fn a_cluster_command_with_no_cluster_connected_is_refused() {
        let state = AppState::new().expect("state");

        let refused = current_target(&state).await.expect_err("no cluster");

        assert!(
            refused
                .to_string()
                .contains(crate::error::messages::NO_CLUSTER),
            "{refused}"
        );
    }
}
