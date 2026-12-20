//! Browser sign-in for credential plugins that delegate to a local cloud CLI.
//! Never interpret diagnostics, links, or command lines printed by a plugin.
use crate::client::ClusterInfo;
use crate::commands::binaries::{locate_on_user_path, same_name_on, ExecProgram};
use crate::config::AppConfig;
use crate::error::Result;
use crate::shell::{ShellCommand, ShellError};
use crate::state::AppState;
use kube::config::{ExecConfig, Kubeconfig};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::time::Duration;
use CloudLoginProvider::{AwsSso, Azure, Google, GoogleAdc};

mod cli_config;
mod last_account;
pub(crate) use cli_config::CliFiles;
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
    pub binding: String,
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

#[derive(Debug, Serialize)]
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
    Unknown,
    Changed,
    Unavailable,
    TimedOut,
}

pub(super) fn executable(exec: &ExecConfig) -> Option<ExecProgram> {
    ExecProgram::from_command(exec.command.as_deref()?)
}

pub(super) fn flag(args: &[String], names: &[&str]) -> Option<String> {
    args.iter().enumerate().rev().find_map(|(i, arg)| {
        if names.contains(&arg.as_str()) {
            return Some(args.get(i + 1).cloned().unwrap_or_default());
        }
        let (key, value) = arg.split_once('=')?;
        names.contains(&key).then(|| value.to_string())
    })
}

pub(super) fn azure_tenant_variable(args: &[String]) -> Option<&'static str> {
    let enabled = |name| args.iter().any(|arg| arg.trim_end_matches("=true") == name);
    if enabled("--disable-environment-override") {
        None
    } else if enabled("--use-azurerm-env-vars") {
        Some("ARM_TENANT_ID")
    } else {
        Some("AZURE_TENANT_ID")
    }
}

pub(super) fn invalid_subscription(value: &str) -> bool {
    value.trim().is_empty() || value.starts_with('-') || value.chars().any(char::is_control)
}

pub(super) fn adc_argument(arg: &str) -> bool {
    matches!(
        arg.split('=').next(),
        Some("--use_application_default_credentials" | "--use-application-default-credentials")
    )
}

pub(super) fn google_adc(args: &[String]) -> Option<bool> {
    let mut selected = None;
    for arg in args.iter().take_while(|arg| arg.as_str() != "--") {
        if !adc_argument(arg) {
            continue;
        }
        let value = arg.split_once('=').map_or("true", |(_, value)| value);
        let value = match value {
            "true" | "1" | "t" | "T" | "True" | "TRUE" => true,
            "false" | "0" | "f" | "F" | "False" | "FALSE" => false,
            _ => return None,
        };
        if selected.replace(value).is_some_and(|prior| prior != value) {
            return None;
        }
    }
    Some(selected.unwrap_or(false))
}

fn target(exec: &ExecConfig) -> Option<CloudLoginTarget> {
    let exe = executable(exec)?;
    let args = exec.args.as_deref().unwrap_or_default();
    let flag = |names: &[&str]| flag(args, names);
    let configured = |key: &str| {
        exec.env
            .as_deref()?
            .iter()
            .rev()
            .find(|var| {
                var.get("name")
                    .is_some_and(|s| same_name_on(s, key, cfg!(windows)))
            })?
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
        ExecProgram::GkePlugin
            if configured("CLOUDSDK_CONFIG").is_none()
                && setting("CLOUDSDK_AUTH_ACCESS_TOKEN").is_none() =>
        {
            if google_adc(args)? {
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
        ExecProgram::Aws
            if subcommand("eks", "get-token") && configured("AWS_CONFIG_FILE").is_none() =>
        {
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
                    .or_else(|| configured("AWS_DEFAULT_PROFILE"))
                    .or_else(|| configured("AWS_PROFILE"))
                    .or_else(|| setting("AWS_DEFAULT_PROFILE"))
                    .or_else(|| setting("AWS_PROFILE")),
            )
        }
        ExecProgram::Kubelogin
            if args.first().is_some_and(|arg| arg == "get-token")
                && flag(&["-l", "--login"]).as_deref() == Some("azurecli")
                && configured("AZURE_CONFIG_DIR").is_none() =>
        {
            let variable = azure_tenant_variable(args);
            let explicit = flag(&["--tenant-id", "-t"]);
            if explicit.as_ref().is_some_and(|id| {
                variable
                    .and_then(configured)
                    .is_some_and(|value| &value != id)
            }) {
                return None;
            }
            (Azure, explicit.or_else(|| variable.and_then(setting)))
        }
        _ => return None,
    };
    let google = matches!(provider, Google | GoogleAdc);
    let login = CloudLoginTarget {
        binding: String::new(),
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
    subscription: Option<String>,
    file_binding: String,
    program: Option<String>,
    kubelogin_path: Option<String>,
    custom_program: bool,
    remembered: bool,
    replacing: Option<String>,
    can_choose_profile: bool,
    profiles: Vec<String>,
}

pub(super) fn hint(value: &str) -> bool {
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

    fn check_arguments(&self, subscription: Option<&str>) -> Vec<String> {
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
                if let Some(subscription) = subscription {
                    args.extend(["--subscription".into(), subscription.to_owned()]);
                } else if let Some(tenant) = &self.identity {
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

    async fn list_profiles(&mut self) -> std::result::Result<(), CloudLoginCheck> {
        if !self.can_choose_profile {
            return Ok(());
        }
        let program = self.program.as_ref().ok_or(CloudLoginCheck::Unavailable)?;
        let names = ShellCommand::new(program)
            .args(["configure", "list-profiles"])
            .env("AWS_PAGER", "")
            .env("AWS_CLI_AUTO_PROMPT", "off")
            .timeout(Duration::from_secs(3))
            .run_success()
            .await
            .map_err(|error| probe_failure(&error))?;
        self.profiles = names
            .lines()
            .filter(|name| hint(name))
            .map(str::to_owned)
            .collect();
        if self
            .target
            .identity
            .as_ref()
            .is_some_and(|name| !self.profiles.contains(name))
        {
            self.target.identity = None;
            self.remembered = false;
        }
        self.profiles.sort();
        self.profiles.dedup();
        Ok(())
    }

    pub(crate) fn offer(&self) -> CloudLoginOffer {
        let command = |target: &CloudLoginTarget| {
            let Some(path) = self.program.as_ref().filter(|_| self.custom_program) else {
                return target.command();
            };
            let executable = if cfg!(windows) {
                let mut quoted = String::new();
                for c in path.chars() {
                    if matches!(c, '\'' | '\u{2018}'..='\u{201b}') {
                        quoted.push(c);
                    }
                    quoted.push(c);
                }
                format!("& '{quoted}'")
            } else {
                format!("'{}'", path.replace('\'', r"'\''"))
            };
            format!("{executable} {}", target.arguments().join(" "))
        };
        CloudLoginOffer {
            target: self.target.clone(),
            command: if self.target.provider == AwsSso && self.target.identity.is_none() {
                String::new()
            } else {
                command(&self.target)
            },
            choose_account_command: self.choose_account().as_ref().map(command),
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
        if selection.provider == AwsSso && selection.identity.is_none() {
            return None;
        }
        if self.target != *selection {
            if selection.identity.is_none() {
                self.replacing.clone_from(&self.target.identity);
            }
            self.target = self
                .choose_account()
                .into_iter()
                .chain(self.profiles.iter().map(|name| self.profile(name)))
                .find(|candidate| candidate == selection)?;
        }
        Some(self)
    }

    async fn probe(&self, args: Vec<String>) -> std::result::Result<String, CloudLoginCheck> {
        let program = self.program.as_ref().ok_or(CloudLoginCheck::Unavailable)?;
        ShellCommand::new(program)
            .args(args)
            .env("AWS_PAGER", "")
            .env("AWS_CLI_AUTO_PROMPT", "off")
            .env("CLOUDSDK_CORE_DISABLE_PROMPTS", "1")
            .timeout(Duration::from_secs(10))
            .run_success()
            .await
            .map_err(|error| probe_failure(&error))
    }

    async fn active_identity(&self) -> std::result::Result<String, CloudLoginCheck> {
        use CloudLoginCheck::{Unknown, Waiting};
        let domain = self
            .subscription
            .as_deref()
            .zip(self.target.identity.as_deref())
            .filter(|(_, value)| value.contains('.'));
        let mut args = match self.target.provider {
            Google => vec!["config", "get-value", "account", "--quiet"],
            Azure if domain.is_some() => vec![
                "account",
                "show",
                "--query",
                "[tenantId,tenantDefaultDomain]",
                "--output",
                "json",
            ],
            Azure => vec!["account", "show", "--query", "tenantId", "--output", "tsv"],
            AwsSso | GoogleAdc => return Err(Unknown),
        }
        .into_iter()
        .map(str::to_owned)
        .collect();
        self.target.add_configuration(&mut args);
        if let Some(subscription) = &self.subscription {
            args.extend(["--subscription".into(), subscription.clone()]);
        }
        let answer = self.probe(args).await?;
        if let Some((subscription, expected)) = domain {
            let (id, name): (String, Option<String>) =
                serde_json::from_str(&answer).map_err(|_| Unknown)?;
            if !Account::valid_for(&Azure, &id) {
                return Err(Unknown);
            }
            if name.is_some_and(|name| name.eq_ignore_ascii_case(expected)) {
                return Ok(id);
            }
            // The local profile only records the primary domain. A tenant can own several.
            let answer = self
                .probe(vec![
                    "rest".into(),
                    "--method".into(),
                    "get".into(),
                    "--url".into(),
                    "/tenants?api-version=2022-12-01".into(),
                    "--subscription".into(),
                    subscription.into(),
                    "--query".into(),
                    "value[].[tenantId,domains]".into(),
                    "--output".into(),
                    "json".into(),
                ])
                .await?;
            let tenants: Vec<(String, Option<Vec<String>>)> =
                serde_json::from_str(&answer).map_err(|_| Unknown)?;
            let domains = tenants
                .into_iter()
                .find(|(tenant, _)| tenant.eq_ignore_ascii_case(&id))
                .and_then(|(_, domains)| domains)
                .filter(|names| !names.is_empty())
                .ok_or(Unknown)?;
            return domains
                .iter()
                .any(|name| name.eq_ignore_ascii_case(expected))
                .then_some(id)
                .ok_or(Waiting);
        }
        let active = answer.trim();
        if active.is_empty() {
            return Err(Unknown);
        }
        if self
            .replacing
            .as_ref()
            .is_some_and(|old| active.eq_ignore_ascii_case(old))
            || self
                .target
                .identity
                .as_ref()
                .is_some_and(|expected| !active.eq_ignore_ascii_case(expected))
        {
            return Err(Waiting);
        }
        Ok(active.to_owned())
    }

    /// Only a positive answer about a different account proves a mismatch.
    /// A failed probe may be a temporary CLI or network failure.
    pub(crate) async fn check(&self) -> CloudLoginCheck {
        use CloudLoginCheck::{Ready, Unknown};
        if self.subscription.is_some()
            || self.remembered && matches!(self.target.provider, Google | Azure)
        {
            if let Err(status) = self.active_identity().await {
                return status;
            }
        }
        match self
            .probe(self.target.check_arguments(self.subscription.as_deref()))
            .await
        {
            Ok(answer)
                if matches!(self.target.provider, Google | GoogleAdc)
                    && answer.trim().is_empty() =>
            {
                Unknown
            }
            Ok(_) => Ready,
            Err(status) => status,
        }
    }

    pub(crate) async fn connection_profile(
        mut self,
    ) -> std::result::Result<CloudSession, CloudLoginResult> {
        // After "choose another" it is the CLI, not the old hint, that knows who won.
        if self.subscription.is_some()
            || self.target.identity.is_none() && matches!(self.target.provider, Google | Azure)
        {
            let active = self
                .active_identity()
                .await
                .map_err(|status| match status {
                    CloudLoginCheck::TimedOut => CloudLoginResult::TimedOut,
                    CloudLoginCheck::Unavailable => CloudLoginResult::Unavailable,
                    _ => CloudLoginResult::Failed,
                })?;
            if !Account::valid_for(&self.target.provider, &active) {
                return Err(CloudLoginResult::Failed);
            }
            self.target.identity = Some(active);
        }
        Ok(CloudSession {
            target: self.target,
            subscription: self.subscription,
            file_binding: self.file_binding,
            program: self.program.filter(|_| self.custom_program),
            kubelogin_path: self.kubelogin_path,
            cli_config: std::sync::OnceLock::new(),
        })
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

fn probe_failure(error: &ShellError) -> CloudLoginCheck {
    match error {
        ShellError::Failed { .. } => CloudLoginCheck::Unknown,
        ShellError::Timeout(_) => CloudLoginCheck::TimedOut,
        ShellError::Exec(_) => CloudLoginCheck::Unavailable,
    }
}

async fn configured(state: &AppState, context: &str) -> Result<Option<Login>> {
    let file = state.client_manager.kubeconfig_clone().await?;
    configured_login(&file, context, &AppConfig::load()?)
}

pub(crate) async fn plan(state: &AppState, context: &str) -> Result<Option<Login>> {
    let mut login = configured(state, context).await?;
    if let Some(login) = &mut login {
        login.list_profiles().await.map_err(|_| {
            crate::error::Error::Config("Could not read the AWS CLI profiles".into())
        })?;
    }
    Ok(login)
}

pub(crate) async fn still_configured(
    state: &AppState,
    context: &str,
    target: &CloudLoginTarget,
) -> Result<bool> {
    Ok(configured(state, context)
        .await?
        .is_some_and(|login| login.target.binding == target.binding))
}

pub(crate) async fn selected(
    state: &AppState,
    context: &str,
    target: &CloudLoginTarget,
) -> std::result::Result<Login, CloudLoginCheck> {
    let login = configured(state, context)
        .await
        .map_err(|_| CloudLoginCheck::Unknown)?
        .ok_or(CloudLoginCheck::Changed)?;
    recheck(login, target).await
}

async fn recheck(
    mut login: Login,
    target: &CloudLoginTarget,
) -> std::result::Result<Login, CloudLoginCheck> {
    if login.target.binding != target.binding {
        return Err(CloudLoginCheck::Changed);
    }
    if login.can_choose_profile {
        login.list_profiles().await?;
    }
    login.select(target).ok_or(CloudLoginCheck::Changed)
}

pub(super) fn exec_for<'a>(file: &'a Kubeconfig, user: &str) -> Result<&'a ExecConfig> {
    file.auth_infos
        .iter()
        .find(|info| info.name == user)
        .and_then(|entry| entry.auth_info.as_ref()?.exec.as_ref())
        .ok_or_else(|| crate::error::Error::Config("Missing cloud credential plugin".into()))
}

fn configured_login(file: &Kubeconfig, context: &str, config: &AppConfig) -> Result<Option<Login>> {
    let Some((mut target, account)) = last_account::for_context(file, context)? else {
        return Ok(None);
    };
    let can_choose_profile = target.provider == AwsSso && target.identity.is_none();
    let mut custom_program = false;
    let mut kubelogin_path = None;
    let mut subscription = None;
    let binding = config.cloud.context_bindings.get(context);
    let mut profile_name = None;
    let program = match target.provider {
        Google | GoogleAdc => {
            profile_name = binding.and_then(|b| b.gcp_profile.as_deref());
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
            let path = profile.and_then(|p| p.gcloud_path.clone());
            custom_program = path.is_some();
            path.or_else(|| locate_on_user_path("gcloud")).or_else(|| {
                custom_program = true;
                locate_on_user_path("~/google-cloud-sdk/bin/gcloud")
            })
        }
        AwsSso => locate_on_user_path("aws"),
        Azure => {
            profile_name = binding.and_then(|b| b.azure_profile.as_deref());
            let profile = config.cloud.get_azure_profile_for_context(context);
            let (user, _) = crate::auth::interactive::resolve_context(file, context)?;
            let exec = exec_for(file, &user)?;
            let args = exec.args.as_deref().unwrap_or_default();
            subscription = flag(args, &["--subscription", "-s"]);
            if flag(args, &["--tenant-id", "-t"]).is_some() {
                // Azure CLI rejects a token request with both arguments.
                if subscription.is_some() {
                    return Ok(None);
                }
            } else if subscription.is_none() && target.identity.is_none() {
                subscription = profile.and_then(|p| p.default_subscription.clone());
            }
            if subscription.as_deref().is_some_and(invalid_subscription) {
                return Ok(None);
            }
            kubelogin_path = profile.and_then(|p| p.kubelogin_path.clone());
            target.identity = target.identity.or_else(|| profile?.tenant_id.clone());
            let path = profile.and_then(|p| p.az_path.clone());
            custom_program = path.is_some();
            path.or_else(|| locate_on_user_path("az"))
        }
    };
    let file_binding = target.binding.clone();
    target.binding = format!(
        "{:x}",
        Sha256::digest(serde_json::to_vec(&(
            &file_binding,
            profile_name,
            program.as_ref().filter(|_| custom_program),
            &kubelogin_path,
            &subscription,
            &target.project,
            &target.identity,
        ))?)
    );
    // Let the selected subscription identify its tenant, even if a different one was used last time.
    let saved = account
        .filter(|_| subscription.is_none())
        .and_then(|a| a.saved(config));
    let remembered = target.identity.is_none() && saved.is_some();
    target.identity = target.identity.or(saved);
    if target.provider == AwsSso {
        target.identity.get_or_insert_with(|| "default".into());
    }
    Ok(target.valid().then_some(Login {
        target,
        subscription,
        file_binding,
        program,
        kubelogin_path,
        custom_program,
        remembered,
        replacing: None,
        can_choose_profile,
        profiles: Vec::new(),
    }))
}

/// A sign-in belongs to one version of one context, including on renewal.
pub(crate) struct CloudSession {
    pub(crate) target: CloudLoginTarget,
    subscription: Option<String>,
    file_binding: String,
    program: Option<String>,
    kubelogin_path: Option<String>,
    cli_config: std::sync::OnceLock<tempfile::TempPath>,
}

fn prepare_cli_environment(exec: &mut ExecConfig, windows: bool) -> Result<()> {
    let Some(env) = &mut exec.env else {
        return Ok(());
    };
    // Validate before discarding PATH or shadowed entries, so no malformed
    // record can disappear before the export checks the remaining names.
    let invalid = || crate::error::Error::Config("Invalid credential plugin environment.".into());
    for pair in &mut *env {
        if pair.len() != 2 || !pair.contains_key("value") {
            return Err(invalid());
        }
        let name = pair
            .get_mut("name")
            .filter(|name| !name.is_empty())
            .ok_or_else(invalid)?;
        if windows {
            name.make_ascii_uppercase();
        }
    }
    let mut seen = std::collections::HashSet::new();
    env.reverse();
    env.retain(|pair| pair["name"] != "PATH" && seen.insert(pair["name"].clone()));
    env.reverse();
    Ok(())
}

impl CloudSession {
    pub(crate) fn matches_settings(
        &self,
        file: &Kubeconfig,
        context: &str,
        config: &AppConfig,
    ) -> Result<bool> {
        Ok(configured_login(file, context, config)?
            .is_some_and(|login| login.target.binding == self.target.binding))
    }

    pub(crate) fn matches(&self, file: &Kubeconfig, context: &str) -> bool {
        matches!(last_account::for_context(file, context),
            Ok(Some((target, _))) if target.binding == self.file_binding && target.provider == self.target.provider)
    }

    fn user(&self, file: &Kubeconfig, context: &str) -> Result<String> {
        if !self.matches(file, context) {
            return Err(crate::error::Error::Config(
                "The cloud context changed. Reconnect before continuing.".into(),
            ));
        }
        Ok(crate::auth::interactive::resolve_context(file, context)?.0)
    }

    pub(crate) fn apply(&self, file: &mut Kubeconfig, context: &str) -> Result<()> {
        let user = self.user(file, context)?;
        let exec = file
            .auth_infos
            .iter_mut()
            .find(|info| info.name == user)
            .and_then(|entry| entry.auth_info.as_mut()?.exec.as_mut())
            .ok_or_else(|| crate::error::Error::Config("Missing cloud credential plugin".into()))?;
        let azure_plugin = self.target.provider == Azure;
        if azure_plugin && self.kubelogin_path.is_some() {
            exec.command.clone_from(&self.kubelogin_path);
        }
        // The plugin calls gcloud or az by name. Its PATH comes from Rubick,
        // never from the kubeconfig's exec environment.
        prepare_cli_environment(exec, cfg!(windows))?;
        if let Some(program) = &self.program {
            if self.target.provider == AwsSso {
                exec.command = Some(program.clone());
            } else if let Some(dir) = std::path::Path::new(program)
                .parent()
                .filter(|dir| !dir.as_os_str().is_empty())
            {
                let path = std::env::join_paths(
                    std::iter::once(dir.to_path_buf())
                        .chain(crate::commands::binaries::search_directories()),
                )
                .map_err(|error| crate::error::Error::Config(error.to_string()))?;
                let path = path
                    .into_string()
                    .map_err(|_| crate::error::Error::Config("The CLI path is not text".into()))?;
                exec.env.get_or_insert_default().push(
                    [
                        ("name".to_string(), "PATH".to_string()),
                        ("value".to_string(), path),
                    ]
                    .into(),
                );
            }
        }
        let args = exec.args.get_or_insert_default();
        if let Some((names, value)) = self.project_or_subscription() {
            if flag(args, names).is_none() {
                args.extend([names[0].into(), value.to_owned()]);
            }
        }
        if self.subscription.is_some() {
            // The subscription has already been checked against the tenant.
            if azure_tenant_variable(args).is_some() {
                args.push("--disable-environment-override".into());
            }
            return Ok(());
        }
        let Some(identity) = &self.target.identity else {
            return Ok(());
        };
        let names: &[&str] = match self.target.provider {
            AwsSso => &["--profile"],
            Google => &["--account"],
            Azure => &["--tenant-id", "-t"],
            GoogleAdc => return Ok(()),
        };
        if flag(args, names).is_none() {
            args.extend([names[0].into(), identity.clone()]);
        }
        if azure_plugin {
            if let Some(key) = azure_tenant_variable(args) {
                let env = exec.env.get_or_insert_default();
                if !env.iter().any(|pair| {
                    pair.get("name")
                        .is_some_and(|name| same_name_on(name, key, cfg!(windows)))
                }) {
                    env.push(
                        [
                            ("name".to_string(), key.to_owned()),
                            ("value".to_string(), identity.clone()),
                        ]
                        .into(),
                    );
                }
            }
        }
        Ok(())
    }

    fn project_or_subscription(&self) -> Option<(&'static [&'static str], &str)> {
        match self.target.provider {
            Google => Some((&["--project"], self.target.project.as_deref()?)),
            Azure => Some((&["--subscription", "-s"], self.subscription.as_deref()?)),
            _ => None,
        }
    }

    pub(crate) fn aim(
        &self,
        file: &Kubeconfig,
        cli: &mut crate::client::CliTarget,
        files: &mut CliFiles,
    ) -> Result<()> {
        let user = self.user(file, &cli.context)?;
        let exec = exec_for(file, &user)?;
        let args = exec.args.as_deref().unwrap_or_default();
        if self.program.is_some()
            || self.kubelogin_path.is_some()
            || self.subscription.is_some()
            || self
                .project_or_subscription()
                .is_some_and(|(names, _)| flag(args, names).is_none())
        {
            cli.kubeconfig = self.pinned_file(file, &cli.context, files)?;
            return Ok(());
        }
        match self.target.provider {
            AwsSso => {
                if flag(args, &["--profile"]).is_none() {
                    cli.kubeconfig = self.pinned_file(file, &cli.context, files)?;
                }
                cli.aws_profile.clone_from(&self.target.identity);
            }
            GoogleAdc => {}
            Google if flag(args, &["--account"]).is_some() => {
                cli.google_account.clone_from(&self.target.identity);
            }
            Azure if azure_tenant_variable(args) == Some("AZURE_TENANT_ID") => {
                cli.azure_tenant.clone_from(&self.target.identity);
            }
            Azure
                if azure_tenant_variable(args) != Some("ARM_TENANT_ID")
                    && flag(args, &["--tenant-id", "-t"]).is_some() => {}
            Google | Azure => cli.kubeconfig = self.pinned_file(file, &cli.context, files)?,
        }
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

    /// Settings are the only way to point Rubick at a CLI outside the PATH.
    #[test]
    fn a_cloud_login_preview_keeps_the_chosen_executable() {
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
                gcloud_path: Some("/tools/Dev Team's CLI/gcloud".into()),
                ..Default::default()
            },
        );
        let login = configured_login(&gke(), "prod", &config).unwrap().unwrap();
        let executable = if cfg!(windows) {
            "& '/tools/Dev Team''s CLI/gcloud'"
        } else {
            r"'/tools/Dev Team'\''s CLI/gcloud'"
        };
        assert_eq!(
            login.offer().command,
            format!("{executable} auth login --force --configuration=work")
        );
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
                binding: login.target.binding.clone(),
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
                assert_eq!(
                    serde_json::to_string(&login.check().await).unwrap(),
                    r#""unknown""#,
                    "an unsuccessful probe is not proof of sign-out"
                );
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

    /// Standalone cloud helpers print provider-specific JSON instead of an `ExecCredential`.
    #[test]
    fn a_plugin_reply_is_required_before_offering_browser_login() {
        for (command, args) in [
            ("gcloud", &["config", "config-helper", "--format=json"][..]),
            ("az", &["account", "get-access-token", "--output=json"][..]),
        ] {
            let mut file = gke();
            file.auth_infos[0].auth_info.as_mut().unwrap().exec = Some(plugin(command, args, &[]));
            assert!(
                configured_login(&file, "prod", &AppConfig::default())
                    .unwrap()
                    .is_none(),
                "unexpected sign-in for {command}"
            );
        }
        for (command, args) in [
            ("gke-gcloud-auth-plugin", &[][..]),
            ("kubelogin", &["get-token", "-l", "azurecli"][..]),
            ("aws", &["eks", "get-token", "--profile=work"][..]),
        ] {
            assert!(target(&plugin(command, args, &[])).is_some());
        }
    }

    /// Azure kubelogin can ignore the usual tenant variable by configuration.
    #[test]
    fn a_cloud_login_only_offers_tenants_the_plugin_honours() {
        for option in ["--disable-environment-override", "--use-azurerm-env-vars"] {
            let exec = plugin(
                "kubelogin",
                &["get-token", "-l", "azurecli", option],
                &[("AZURE_TENANT_ID", "unrelated")],
            );
            assert_eq!(target(&exec).unwrap().identity, None);
        }
        let exec = plugin(
            "az",
            &["account", "get-access-token"],
            &[("AZURE_TENANT_ID", "unrelated")],
        );
        assert!(target(&exec).is_none());
    }

    /// A browser login offered for a different program could replace the
    /// identity that its own get-token command would have used.
    #[test]
    fn a_direct_plugin_offers_azure_only_for_the_platforms_executable_name() {
        for (name, expected) in [
            ("/tools/kubelogin.exe", true),
            ("kubelogin.cmd", true),
            ("KuBeLoGiN.ExE", cfg!(windows)),
            ("kubelogin.CMD", cfg!(windows)),
            ("kubelogin.exe.bak", false),
        ] {
            let login = target(&plugin(
                name,
                &["get-token", "-l", "azurecli", "--tenant-id=example.org"],
                &[],
            ));
            assert_eq!(
                login.is_some_and(|t| t.provider == Azure),
                expected,
                "{name}"
            );
        }
        let exec = plugin(
            "kubelogin.exe",
            &["get-token", "--login=azurecli"],
            &[
                ("AZURE_TENANT_ID", "first.example.org"),
                ("Azure_Tenant_Id", "last.example.org"),
            ],
        );
        let tenant = if cfg!(windows) {
            "last.example.org"
        } else {
            "first.example.org"
        };
        assert_eq!(target(&exec).unwrap().identity.as_deref(), Some(tenant));
    }

    /// A selected SDK owns PATH. A Unix variable named Path is distinct,
    /// while a Windows tenant already present under another case is the same key.
    #[test]
    fn an_exec_environment_preserves_only_independent_names_when_selecting_a_cli() {
        let mut file = gke();
        file.auth_infos[0].auth_info.as_mut().unwrap().exec = Some(plugin(
            "kubelogin.exe",
            &[
                "get-token",
                "--login=azurecli",
                "--tenant-id=last.example.org",
            ],
            &[
                ("PATH", "/from-file"),
                ("Path", "separate"),
                ("Azure_Tenant_Id", "last.example.org"),
            ],
        ));
        let (target, _) = last_account::for_context(&file, "prod").unwrap().unwrap();
        let session = CloudSession {
            file_binding: target.binding.clone(),
            target,
            subscription: None,
            program: None,
            kubelogin_path: None,
            cli_config: std::sync::OnceLock::new(),
        };
        session.apply(&mut file, "prod").unwrap();
        let exec = file.auth_infos[0]
            .auth_info
            .as_ref()
            .unwrap()
            .exec
            .as_ref()
            .unwrap();
        let env = exec.env.as_ref().unwrap();
        assert!(!env.iter().any(|pair| pair["name"] == "PATH"));
        assert_eq!(
            env.iter()
                .any(|pair| pair["name"] == "Path" && pair["value"] == "separate"),
            !cfg!(windows)
        );
        let tenants = env
            .iter()
            .filter(|pair| pair["name"].eq_ignore_ascii_case("AZURE_TENANT_ID"))
            .count();
        assert_eq!(tenants, if cfg!(windows) { 1 } else { 2 });
    }

    fn copy_exec(exec: ExecConfig) -> Result<ExecConfig> {
        let mut file = gke();
        file.auth_infos[0].auth_info.as_mut().unwrap().exec = Some(exec);
        let (target, _) = last_account::for_context(&file, "prod")?.expect("fixture has a login");
        let session = CloudSession {
            file_binding: target.binding.clone(),
            target,
            subscription: None,
            program: Some("selected".into()),
            kubelogin_path: None,
            cli_config: std::sync::OnceLock::new(),
        };
        let mut cli = crate::client::CliTarget {
            context: "prod".into(),
            source: 0,
            kubeconfig: std::ffi::OsString::default(),
            aws_profile: None,
            google_account: None,
            azure_tenant: None,
        };
        let mut files = CliFiles::default();
        session.aim(&file, &mut cli, &mut files)?;
        let copied = Kubeconfig::read_from(cli.kubeconfig).unwrap();
        Ok(exec_for(&copied, "gke")?.clone())
    }

    /// The Windows plugin and the copied command need the same last
    /// value. On Unix an unknown case variant still blocks the export.
    #[test]
    fn an_exec_environment_exports_the_selected_azure_arm_and_aws_values() {
        for (command, args, canonical, mixed) in [
            (
                "kubelogin.exe",
                &["get-token", "--login=azurecli", "--tenant-id=last"][..],
                "AZURE_TENANT_ID",
                "Azure_Tenant_Id",
            ),
            (
                "kubelogin.exe",
                &[
                    "get-token",
                    "--login=azurecli",
                    "--tenant-id=last",
                    "--use-azurerm-env-vars",
                ][..],
                "ARM_TENANT_ID",
                "Arm_Tenant_Id",
            ),
            (
                "aws",
                &["eks", "get-token", "--profile=last"][..],
                "AWS_PROFILE",
                "Aws_Profile",
            ),
        ] {
            let first = mixed.to_ascii_lowercase();
            let mut exec = plugin(command, args, &[(&first, "first"), (mixed, "last")]);
            if !cfg!(windows) {
                assert!(matches!(
                    copy_exec(exec.clone()),
                    Err(crate::error::Error::Config(_))
                ));
                prepare_cli_environment(&mut exec, true).unwrap();
            }
            let copied = copy_exec(exec).expect("known Windows settings can be copied");
            let env = copied.env.unwrap();
            assert_eq!(env.len(), 1);
            assert_eq!(env[0]["name"], canonical);
            assert_eq!(env[0]["value"], "last");
        }
    }

    /// Neither a shadowed entry nor a removed PATH may conceal a malformed
    /// record. A private override must never be copied into an export.
    #[test]
    fn an_exec_environment_blocks_malformed_and_unknown_entries_before_copying() {
        for pair in [
            serde_json::json!({"name":"PATH","value":"unused","extra":"unrecognised"}),
            serde_json::json!({"name":"PATH"}),
            serde_json::json!({"name":"AWS_PROFILE","extra":"unrecognised","value":"first"}),
            serde_json::json!({"name":"AWS_PROFILE"}),
            serde_json::json!({"value":"incomplete"}),
            serde_json::json!({"name":"Private_Override","value":"unrecognised"}),
        ] {
            let mut exec = plugin(
                "aws",
                &["eks", "get-token", "--profile=last"],
                &[("AWS_PROFILE", "last")],
            );
            exec.env
                .as_mut()
                .unwrap()
                .insert(0, serde_json::from_value(pair).unwrap());
            assert!(matches!(
                copy_exec(exec),
                Err(crate::error::Error::Config(_))
            ));
        }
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
