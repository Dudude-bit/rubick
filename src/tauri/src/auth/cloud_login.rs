//! Browser sign-in for credential plugins that delegate to a local cloud CLI.
//! Never interpret diagnostics, links, or command lines printed by a plugin.
use crate::client::ClusterInfo;
use crate::commands::binaries::locate_on_user_path;
use crate::config::AppConfig;
use crate::error::Result;
use crate::shell::{ShellCommand, ShellError};
use crate::state::AppState;
use kube::config::{ExecConfig, Kubeconfig};
use serde::{Deserialize, Serialize};
use std::time::Duration;
use CloudLoginProvider::{AwsSso, Azure, Google, GoogleAdc};

mod last_account;
pub(crate) use last_account::{account_for, Account};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CloudLoginProvider {
    Google,
    GoogleAdc,
    AwsSso,
    Azure,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudLoginTarget {
    pub provider: CloudLoginProvider,
    pub identity: Option<String>,
    pub configuration: Option<String>,
    pub project: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudLoginOffer {
    pub target: CloudLoginTarget,
    pub command: String,
    pub choose_account_command: Option<String>,
    pub remembered: bool,
    pub aws_profiles: Vec<AwsLoginProfile>,
}

#[derive(Serialize)]
pub struct AwsLoginProfile {
    pub name: String,
    pub command: String,
}

#[derive(Serialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum CloudLoginResult {
    Complete { info: Box<ClusterInfo> },
    Changed,
    Cancelled,
    Unavailable,
    TimedOut,
    Failed,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum CloudLoginCheck {
    Ready,
    Waiting,
    Changed,
    Unavailable,
    TimedOut,
}

fn target(exec: &ExecConfig) -> Option<CloudLoginTarget> {
    let exe = exec.command.as_deref()?.rsplit(['/', '\\']).next()?;
    let exe = exe
        .strip_suffix(".exe")
        .or_else(|| exe.strip_suffix(".cmd"))
        .unwrap_or(exe);
    let args = exec.args.as_deref().unwrap_or_default();
    let flag = |names: &[&str]| {
        args.iter().enumerate().rev().find_map(|(i, arg)| {
            if names.contains(&arg.as_str()) {
                return Some(args.get(i + 1).cloned().unwrap_or_default());
            }
            let (key, value) = arg.split_once('=')?;
            names.contains(&key).then(|| value.to_string())
        })
    };
    let configured = |key: &str| {
        exec.env
            .as_deref()?
            .iter()
            .rev()
            .find(|var| var.get("name").is_some_and(|s| s == key))?
            .get("value")
            .cloned()
    };
    let setting =
        |key: &str| configured(key).or_else(|| std::env::var(key).ok().filter(|v| !v.is_empty()));
    let subcommand =
        |first: &str, second: &str| args.windows(2).any(|w| w[0] == first && w[1] == second);
    // Login CLIs run from the user's PATH or the app's settings. Never inherit
    // a kubeconfig's paths, browser, proxy, or other executable overrides.
    let (provider, identity) = match exe {
        "gke-gcloud-auth-plugin" | "gcloud"
            if (exe != "gcloud" || subcommand("config", "config-helper"))
                && configured("CLOUDSDK_CONFIG").is_none() =>
        {
            if args.iter().any(|arg| {
                matches!(
                    arg.trim_end_matches("=true"),
                    "--use_application_default_credentials"
                        | "--use-application-default-credentials"
                )
            }) {
                if setting("GOOGLE_APPLICATION_CREDENTIALS").is_some() {
                    return None;
                }
                (GoogleAdc, None)
            } else {
                (
                    Google,
                    flag(&["--account"]).or_else(|| setting("CLOUDSDK_CORE_ACCOUNT")),
                )
            }
        }
        "aws" if subcommand("eks", "get-token") && configured("AWS_CONFIG_FILE").is_none() => {
            // Static credentials and web identity can take precedence over
            // a named profile. An SSO session cannot renew either source.
            let profile = flag(&["--profile"]);
            if profile.is_none()
                && [
                    "AWS_ACCESS_KEY_ID",
                    "AWS_WEB_IDENTITY_TOKEN_FILE",
                    "AWS_CONTAINER_CREDENTIALS_RELATIVE_URI",
                    "AWS_CONTAINER_CREDENTIALS_FULL_URI",
                ]
                .iter()
                .any(|key| setting(key).is_some())
            {
                return None;
            }
            (
                AwsSso,
                profile
                    .or_else(|| setting("AWS_DEFAULT_PROFILE"))
                    .or_else(|| setting("AWS_PROFILE")),
            )
        }
        "kubelogin" | "az"
            if ((exe == "kubelogin"
                && args.first().is_some_and(|arg| arg == "get-token")
                && flag(&["-l", "--login"]).as_deref() == Some("azurecli"))
                || (exe == "az" && subcommand("account", "get-access-token")))
                && configured("AZURE_CONFIG_DIR").is_none() =>
        {
            (
                Azure,
                flag(&["--tenant-id", "--tenant", "-t"]).or_else(|| setting("AZURE_TENANT_ID")),
            )
        }
        _ => return None,
    };
    let google = matches!(provider, Google | GoogleAdc);
    let login = CloudLoginTarget {
        provider,
        identity,
        configuration: google
            .then(|| flag(&["--configuration"]).or_else(|| setting("CLOUDSDK_ACTIVE_CONFIG_NAME")))
            .flatten(),
        project: google
            .then(|| flag(&["--project"]).or_else(|| setting("CLOUDSDK_CORE_PROJECT")))
            .flatten(),
    };
    login.valid().then_some(login)
}

pub(crate) struct Login {
    target: CloudLoginTarget,
    program: Option<String>,
    remembered: bool,
    aws_binding: Option<String>,
    profiles: Vec<String>,
}

fn hint(value: &str) -> bool {
    value.len() <= 254
        && value.starts_with(|c: char| c.is_ascii_alphanumeric() || c == '_')
        && value
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"._-+@".contains(&c))
}

impl CloudLoginTarget {
    /// Only validated, shell-safe hints enter the preview. The app always
    /// executes typed arguments, never the displayed command.
    #[must_use]
    fn command(&self) -> String {
        let cli = match self.provider {
            Google | GoogleAdc => "gcloud",
            AwsSso => "aws",
            Azure => "az",
        };
        format!("{cli} {}", self.arguments().join(" "))
    }

    fn arguments(&self) -> Vec<String> {
        let mut args: Vec<String> = match self.provider {
            Google => {
                let mut args = vec!["auth".into(), "login".into(), "--force".into()];
                args.extend(self.identity.clone());
                args
            }
            GoogleAdc => vec!["auth".into(), "application-default".into(), "login".into()],
            AwsSso => vec![
                "sso".into(),
                "login".into(),
                "--profile".into(),
                self.identity.clone().unwrap_or_else(|| "default".into()),
            ],
            Azure => {
                let mut args = vec!["login".into(), "--output".into(), "none".into()];
                if let Some(tenant) = &self.identity {
                    args.extend(["--tenant".into(), tenant.clone()]);
                }
                args
            }
        };
        self.add_configuration(&mut args);
        args
    }

    fn add_configuration(&self, args: &mut Vec<String>) {
        if let Some(config) = &self.configuration {
            args.push(format!("--configuration={config}"));
        }
        if let Some(project) = &self.project {
            args.push(format!("--project={project}"));
        }
    }

    fn check_arguments(&self) -> Vec<String> {
        let mut args: Vec<String> = match self.provider {
            Google | GoogleAdc => {
                let mut args = vec!["auth".into()];
                if self.provider == GoogleAdc {
                    args.push("application-default".into());
                }
                args.extend(["print-access-token".into(), "--quiet".into()]);
                if let Some(account) = &self.identity {
                    args.push(format!("--account={account}"));
                }
                args
            }
            AwsSso => vec![
                "sts".into(),
                "get-caller-identity".into(),
                "--profile".into(),
                self.identity.clone().unwrap_or_else(|| "default".into()),
                "--output".into(),
                "json".into(),
            ],
            Azure => {
                let mut args = vec![
                    "account".into(),
                    "get-access-token".into(),
                    "--output".into(),
                    "none".into(),
                ];
                if let Some(tenant) = &self.identity {
                    args.extend(["--tenant".into(), tenant.clone()]);
                }
                args
            }
        };
        self.add_configuration(&mut args);
        args
    }

    fn valid(&self) -> bool {
        [&self.identity, &self.configuration, &self.project]
            .into_iter()
            .flatten()
            .all(|s| hint(s))
    }
}

impl Login {
    fn choose_account(&self) -> Option<CloudLoginTarget> {
        (self.remembered && self.target.provider != AwsSso).then(|| CloudLoginTarget {
            identity: None,
            ..self.target.clone()
        })
    }

    fn profile(&self, name: &str) -> CloudLoginTarget {
        CloudLoginTarget {
            identity: Some(name.into()),
            ..self.target.clone()
        }
    }

    async fn list_profiles(&mut self) {
        let Some(program) = self.program.as_ref().filter(|_| self.aws_binding.is_some()) else {
            return;
        };
        // Only ask the local CLI for names. It knows custom config locations
        // and never has to resolve credentials to list its profiles.
        let Ok(names) = ShellCommand::new(program)
            .args(["configure", "list-profiles"])
            .env("AWS_PAGER", "")
            .timeout(Duration::from_secs(3))
            .run_success()
            .await
        else {
            return;
        };
        self.profiles = names
            .lines()
            .filter(|name| hint(name))
            .map(str::to_owned)
            .collect();
        if let Some(current) = &self.target.identity {
            self.profiles.push(current.clone());
        }
        self.profiles.sort();
        self.profiles.dedup();
    }

    pub(crate) fn offer(&self) -> CloudLoginOffer {
        CloudLoginOffer {
            target: self.target.clone(),
            command: self.target.command(),
            choose_account_command: self.choose_account().map(|t| t.command()),
            remembered: self.remembered,
            aws_profiles: self
                .profiles
                .iter()
                .map(|name| AwsLoginProfile {
                    name: name.clone(),
                    command: self.profile(name).command(),
                })
                .collect(),
        }
    }

    /// Rebuild the choices from the current configuration. A stale window
    /// cannot drop an explicit setting or supply an arbitrary profile.
    pub(crate) fn select(mut self, selection: &CloudLoginTarget) -> Option<Self> {
        if self.target != *selection {
            self.target = self
                .choose_account()
                .into_iter()
                .chain(self.profiles.iter().map(|name| self.profile(name)))
                .find(|candidate| candidate == selection)?;
        }
        Some(self)
    }

    // A login remembered by Rubick is not pinned in kubeconfig. Asking for
    // its token can succeed while the plugin would use another CLI account.
    fn active_identity(&self) -> Option<(&str, Vec<String>)> {
        if !self.remembered {
            return None;
        }
        let expected = self.target.identity.as_deref()?;
        let mut args = match self.target.provider {
            Google => vec!["config", "get-value", "account", "--quiet"],
            Azure => vec!["account", "show", "--query", "tenantId", "--output", "tsv"],
            AwsSso | GoogleAdc => return None,
        }
        .into_iter()
        .map(str::to_owned)
        .collect();
        self.target.add_configuration(&mut args);
        Some((expected, args))
    }

    /// Only the status crosses the command boundary. The CLI's output may
    /// contain credentials, even when it fails.
    pub(crate) async fn check(&self) -> CloudLoginCheck {
        use CloudLoginCheck::{Ready, TimedOut, Unavailable, Waiting};
        let Some(program) = &self.program else {
            return Unavailable;
        };
        let probe = |args| {
            ShellCommand::new(program)
                .args(args)
                .env("AWS_PAGER", "")
                .env("AWS_CLI_AUTO_PROMPT", "off")
                .env("CLOUDSDK_CORE_DISABLE_PROMPTS", "1")
                .timeout(Duration::from_secs(10))
                .run()
        };
        let failure = |error| match error {
            ShellError::Failed { .. } => Waiting,
            ShellError::Timeout(_) => TimedOut,
            ShellError::Exec(_) => Unavailable,
        };
        if let Some((expected, args)) = self.active_identity() {
            match probe(args).await {
                Ok(output)
                    if output.success() && output.stdout.trim().eq_ignore_ascii_case(expected) => {}
                Ok(_) => return Waiting,
                Err(error) => return failure(error),
            }
        }
        match probe(self.target.check_arguments()).await {
            Ok(output)
                if output.success()
                    && (!matches!(self.target.provider, Google | GoogleAdc)
                        || !output.stdout.trim().is_empty()) =>
            {
                Ready
            }
            Ok(_) => Waiting,
            Err(error) => failure(error),
        }
    }

    pub(crate) fn connection_profile(self) -> Option<AwsProfile> {
        self.aws_binding
            .zip(self.target.identity)
            .map(|(key, name)| AwsProfile { key, name })
    }

    pub(crate) async fn run(&self) -> std::result::Result<(), CloudLoginResult> {
        use CloudLoginResult::{Failed, TimedOut, Unavailable};
        let Some(program) = &self.program else {
            return Err(Unavailable);
        };
        let mut command = ShellCommand::new(program)
            .args(self.target.arguments())
            .timeout(Duration::from_secs(300));
        if self.target.provider == CloudLoginProvider::Azure {
            // The newer subscription prompt needs a TTY after the browser closes.
            command = command.env("AZURE_CORE_LOGIN_EXPERIENCE_V2", "off");
        }
        match command.run().await {
            Ok(output) if output.success() => Ok(()),
            Ok(_) | Err(ShellError::Failed { .. }) => Err(Failed),
            Err(ShellError::Timeout(_)) => Err(TimedOut),
            Err(ShellError::Exec(_)) => Err(Unavailable),
        }
    }
}

async fn configured(state: &AppState, context: &str) -> Result<Option<Login>> {
    let file = state.client_manager.kubeconfig_clone().await?;
    configured_login(&file, context, &AppConfig::load()?)
}

pub(crate) async fn plan(state: &AppState, context: &str) -> Result<Option<Login>> {
    let mut login = configured(state, context).await?;
    if let Some(login) = &mut login {
        login.list_profiles().await;
    }
    Ok(login)
}

pub(crate) async fn selected(
    state: &AppState,
    context: &str,
    target: &CloudLoginTarget,
) -> Result<Option<Login>> {
    let Some(mut login) = configured(state, context).await? else {
        return Ok(None);
    };
    // Only an alternate AWS profile needs a fresh list from the CLI.
    if login.target != *target && login.aws_binding.is_some() {
        login.list_profiles().await;
    }
    Ok(login.select(target))
}

fn configured_login(file: &Kubeconfig, context: &str, config: &AppConfig) -> Result<Option<Login>> {
    let Some((mut target, account)) = last_account::for_context(file, context)? else {
        return Ok(None);
    };
    let aws_binding = account
        .as_ref()
        .filter(|_| target.provider == AwsSso && target.identity.is_none())
        .map(|a| a.key.clone());
    let program = match target.provider {
        Google | GoogleAdc => {
            let profile = config.cloud.get_gcp_profile_for_context(context);
            if profile.is_some_and(|p| p.prefer_native_auth && p.service_account_key_path.is_some())
            {
                return Ok(None);
            }
            target.project = target.project.or_else(|| profile?.default_project.clone());
            if target
                .identity
                .as_deref()
                .is_some_and(|s| s.ends_with(".gserviceaccount.com"))
            {
                return Ok(None);
            }
            profile
                .and_then(|p| p.gcloud_path.clone())
                .or_else(|| locate_on_user_path("gcloud"))
                .or_else(|| locate_on_user_path("~/google-cloud-sdk/bin/gcloud"))
        }
        AwsSso => locate_on_user_path("aws"),
        Azure => {
            let profile = config.cloud.get_azure_profile_for_context(context);
            target.identity = target.identity.or_else(|| profile?.tenant_id.clone());
            profile
                .and_then(|p| p.az_path.clone())
                .or_else(|| locate_on_user_path("az"))
        }
    };
    let saved = account.and_then(|a| a.saved(config));
    let remembered = target.identity.is_none() && saved.is_some();
    target.identity = target.identity.or(saved);
    if target.provider == AwsSso {
        target.identity.get_or_insert_with(|| "default".into());
    }
    Ok(target.valid().then_some(Login {
        target,
        program,
        remembered,
        aws_binding,
        profiles: Vec::new(),
    }))
}

/// A choice in Rubick belongs to one EKS connection. The aws sso login
/// command fills a cache but does not change what eks get-token will use.
pub(crate) struct AwsProfile {
    key: String,
    pub(crate) name: String,
}

impl AwsProfile {
    pub(crate) fn matches(&self, file: &Kubeconfig, context: &str) -> bool {
        matches!(last_account::for_context(file, context),
            Ok(Some((target, Some(account)))) if target.provider == AwsSso
                && target.identity.is_none() && account.key == self.key)
    }

    pub(crate) fn apply(&self, file: &mut Kubeconfig, context: &str) -> Result<()> {
        if !self.matches(file, context) {
            return Err(crate::error::Error::Config(
                "The AWS context changed during sign-in".into(),
            ));
        }
        let (user, _) = crate::auth::interactive::resolve_context(file, context)?;
        let exec = file
            .auth_infos
            .iter_mut()
            .find(|info| info.name == user)
            .and_then(|entry| entry.auth_info.as_mut()?.exec.as_mut())
            .ok_or_else(|| crate::error::Error::Config("Missing EKS credential plugin".into()))?;
        exec.args
            .get_or_insert_default()
            .extend(["--profile".into(), self.name.clone()]);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    pub(super) fn gke() -> Kubeconfig {
        Kubeconfig::from_yaml(
            "apiVersion: v1
kind: Config
clusters: [{name: store, cluster: {server: 'https://store.example.org'}}]
contexts:
- {name: prod, context: {cluster: store, user: gke}}
- {name: other, context: {cluster: store, user: gke}}
users:
- name: gke
  user:
    exec:
      command: gke-gcloud-auth-plugin
      env: [{name: CLOUDSDK_ACTIVE_CONFIG_NAME, value: work}]",
        )
        .unwrap()
    }

    #[test]
    fn an_unbound_gke_context_never_guesses_from_the_cli_default() {
        let dir = tempfile::tempdir().unwrap();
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
                gcloud_path: Some(dir.path().join("gcloud").to_string_lossy().into_owned()),
                ..Default::default()
            },
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let binary = dir.path().join("gcloud");
            std::fs::write(&binary, "#!/bin/sh\necho personal@example.org\n").unwrap();
            std::fs::set_permissions(binary, std::fs::Permissions::from_mode(0o700)).unwrap();
        }
        let login = configured_login(&gke(), "prod", &config).unwrap().unwrap();
        assert_eq!(login.target.identity, None);
    }

    pub(super) fn plugin(command: &str, args: &[&str], vars: &[(&str, &str)]) -> ExecConfig {
        serde_json::from_value(serde_json::json!({
            "command": command, "args": args,
            "env": vars.iter().map(|(name, value)| serde_json::json!({"name": name, "value": value})).collect::<Vec<_>>()
        })).unwrap()
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn checking_uses_the_selected_cli_without_login_or_returning_a_token() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let binary = dir.path().join("cli");
        std::fs::write(&binary, r#"#!/bin/sh
case "$*" in
    'config get-value account --quiet --configuration=work --project=shop'|'account show --query tenantId --output tsv')
        cat "$0.active" ;;
    'auth print-access-token --quiet --account=ops@example.org --configuration=work --project=shop'|'auth application-default print-access-token --quiet')
        printf 'private-token' ;;
    'sts get-caller-identity --profile ops --output json') exit 0 ;;
    'account get-access-token --output none --tenant example.org') exit 0 ;;
    *) exit 1 ;;
esac
"#).unwrap();
        std::fs::set_permissions(&binary, std::fs::Permissions::from_mode(0o700)).unwrap();
        for (provider, identity) in [
            (Google, Some("ops@example.org")),
            (GoogleAdc, None),
            (AwsSso, Some("ops")),
            (Azure, Some("example.org")),
        ] {
            let mut login = configured_login(&gke(), "prod", &AppConfig::default())
                .unwrap()
                .unwrap();
            let google = provider == Google;
            login.target = CloudLoginTarget {
                provider,
                identity: identity.map(String::from),
                project: google.then(|| "shop".into()),
                configuration: google.then(|| "work".into()),
            };
            login.program = Some(binary.to_string_lossy().into_owned());
            assert_eq!(
                serde_json::to_string(&login.check().await).unwrap(),
                r#""ready""#
            );
            if matches!(login.target.provider, Google | Azure) {
                login.remembered = true;
                let active = binary.with_extension("active");
                std::fs::write(&active, "other.example.org").unwrap();
                assert_eq!(login.check().await, CloudLoginCheck::Waiting);
                std::fs::write(&active, identity.unwrap()).unwrap();
                assert_eq!(login.check().await, CloudLoginCheck::Ready);
                login.remembered = false;
            }
            if identity.is_some() {
                login.target.identity = Some("wrong".into());
                assert_eq!(login.check().await, CloudLoginCheck::Waiting);
            }
            login.program = None;
            assert_eq!(login.check().await, CloudLoginCheck::Unavailable);
        }
    }

    /// An expired work account must not be replaced by gcloud's personal default.
    #[test]
    fn gke_keeps_the_account_configuration_and_project() {
        let exec = plugin(
            "/opt/bin/gke-gcloud-auth-plugin",
            &[],
            &[
                ("CLOUDSDK_CORE_ACCOUNT", "ops@example.org"),
                ("CLOUDSDK_ACTIVE_CONFIG_NAME", "work"),
                ("CLOUDSDK_CORE_PROJECT", "observability"),
            ],
        );
        let login = target(&exec).unwrap();
        assert_eq!(login.provider, CloudLoginProvider::Google);
        assert_eq!(login.identity.as_deref(), Some("ops@example.org"));
        assert_eq!(login.configuration.as_deref(), Some("work"));
        assert_eq!(login.project.as_deref(), Some("observability"));
        assert_eq!(login.command(),"gcloud auth login --force ops@example.org --configuration=work --project=observability");
        assert_eq!(
            login.arguments(),
            [
                "auth",
                "login",
                "--force",
                "ops@example.org",
                "--configuration=work",
                "--project=observability"
            ]
        );
        let adc = plugin(
            "gke-gcloud-auth-plugin",
            &["--use_application_default_credentials"],
            &[],
        );
        assert_eq!(
            target(&adc).unwrap().provider,
            CloudLoginProvider::GoogleAdc
        );
    }

    /// aws eks update-kubeconfig normally puts its profile in the exec environment.
    #[test]
    fn aws_uses_the_named_profile_and_an_explicit_flag_wins() {
        let mut exec = plugin(
            "aws",
            &["eks", "get-token", "--cluster-name", "prod"],
            &[("AWS_PROFILE", "work")],
        );
        assert_eq!(target(&exec).unwrap().identity.as_deref(), Some("work"));
        exec.args
            .as_mut()
            .unwrap()
            .push("--profile=shared".to_string());
        assert_eq!(target(&exec).unwrap().identity.as_deref(), Some("shared"));
        assert_eq!(
            target(&exec).unwrap().command(),
            "aws sso login --profile shared"
        );
        assert_eq!(
            target(&exec).unwrap().arguments(),
            ["sso", "login", "--profile", "shared"]
        );
    }

    /// The unrelated OIDC kubelogin must still receive its terminal prompts.
    #[test]
    fn only_azure_cli_logins_inherit_the_aks_tenant() {
        let exec = plugin(
            "kubelogin.exe",
            &["get-token", "-l", "azurecli", "--tenant-id=example.org"],
            &[],
        );
        let login = target(&exec).unwrap();
        assert_eq!(login.identity.as_deref(), Some("example.org"));
        assert_eq!(login.provider, CloudLoginProvider::Azure);
        assert_eq!(
            login.command(),
            "az login --output none --tenant example.org"
        );
        assert_eq!(
            login.arguments(),
            ["login", "--output", "none", "--tenant", "example.org"]
        );
        for args in [
            vec!["get-token", "--oidc-issuer-url=https://example.org"],
            vec!["get-token", "-l", "spn"],
        ] {
            assert!(target(&plugin("kubelogin", &args, &[])).is_none());
        }
    }

    /// The kubeconfig is data, never a command template for opening a browser.
    #[test]
    fn rejects_other_programs_and_switches_disguised_as_profiles() {
        assert!(target(&plugin(
            "aws",
            &["eks", "get-token"],
            &[("AWS_WEB_IDENTITY_TOKEN_FILE", "/var/run/identity")]
        ))
        .is_none());
        assert!(target(&plugin(
            "aws",
            &["eks", "get-token", "--profile", "work\nnext"],
            &[]
        ))
        .is_none());
        assert!(target(&plugin("fake-gcloud", &[], &[])).is_none());
        assert!(target(&plugin(
            "aws",
            &["eks", "get-token", "--profile", "--endpoint-url"],
            &[]
        ))
        .is_none());
        assert!(target(&plugin("aws", &["s3", "ls"], &[])).is_none());
    }
}
