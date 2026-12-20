//! Native cloud SDK authentication (GKE / AKS) — the fast-path that
//! avoids spawning the cloud CLI when the user has profile-driven
//! native auth available.

use crate::auth::cloud_login::{
    azure_tenant_variable, exec_for, executable, flag, google_adc, hint,
};
use crate::auth::{parse_aks_exec_args, AzureAksAuth, GcpGkeAuth};
use crate::cli::cloud::{AzTool, GcloudTool, GkeAuthPluginTool, KubeloginTool};
use crate::cli::CliToolManager;
use crate::commands::binaries::{same_name_on, ExecProgram};
use crate::config::AppConfig;
use crate::error::{AuthError, Error, Result};
use kube::config::{ExecConfig, Kubeconfig};
use std::path::PathBuf;
use std::sync::Arc;

use super::cred::ExecCredentialStatus;
use crate::auth::azure_aks::AzureAccount;

#[derive(Clone, PartialEq, Eq)]
enum Profile {
    Google {
        name: Option<String>,
        key: Option<String>,
        enabled: bool,
    },
    Azure {
        name: Option<String>,
        tenant: Option<String>,
        allow_cli: bool,
        enabled: bool,
    },
}

enum Account {
    Plugin,
    Google(GcpGkeAuth),
    Azure(AzureAccount, Option<AzureIdentity>),
}

#[derive(PartialEq, Eq)]
struct AzureIdentity {
    tenant: String,
    subject: Option<String>,
}

impl AzureIdentity {
    fn of(token: &str) -> Option<Self> {
        let claims = super::cred::jwt_claims(token).ok()?;
        let tenant = uuid::Uuid::try_parse(claims.get("tid")?.as_str()?).ok()?;
        let subject = claims
            .get("oid")
            .or_else(|| claims.get("sub"))
            .and_then(serde_json::Value::as_str)
            .filter(|value| !value.is_empty());
        (!tenant.is_nil()).then(|| Self {
            tenant: tenant.to_string(),
            subject: subject.map(str::to_owned),
        })
    }
}

#[derive(Clone)]
pub(crate) struct NativeSession {
    profile: Profile,
    account: Arc<Account>,
}

impl PartialEq for NativeSession {
    fn eq(&self, other: &Self) -> bool {
        Arc::ptr_eq(&self.account, &other.account)
    }
}

#[cfg(test)]
impl NativeSession {
    pub(crate) fn retained(&self) -> impl Fn() -> bool {
        let weak = Arc::downgrade(&self.account);
        move || weak.strong_count() > 0
    }

    pub(crate) fn gke(name: Option<&str>, key: Option<&str>) -> Self {
        Self {
            profile: Profile::Google {
                name: name.map(str::to_owned),
                key: key.map(str::to_owned),
                enabled: true,
            },
            account: Arc::new(Account::Google(GcpGkeAuth::new(key.map(PathBuf::from)))),
        }
    }

    pub(crate) fn aks(name: Option<&str>, tenant: &str, principal: bool) -> Self {
        Self {
            profile: Profile::Azure {
                name: name.map(str::to_owned),
                tenant: Some(tenant.into()),
                allow_cli: false,
                enabled: true,
            },
            account: Arc::new(Account::Azure(
                if principal {
                    AzureAccount::Principal {
                        tenant: tenant.into(),
                        client: "test".into(),
                    }
                } else {
                    AzureAccount::Cli {
                        tenant: Some(tenant.into()),
                    }
                },
                Some(AzureIdentity {
                    tenant: tenant.into(),
                    subject: Some("test".into()),
                }),
            )),
        }
    }
}

// Global cloud CLI managers
static GCLOUD: std::sync::LazyLock<CliToolManager<GcloudTool>> =
    std::sync::LazyLock::new(|| CliToolManager::new(GcloudTool::new()));

static GKE_AUTH_PLUGIN: std::sync::LazyLock<CliToolManager<GkeAuthPluginTool>> =
    std::sync::LazyLock::new(|| CliToolManager::new(GkeAuthPluginTool::new()));

static AZ: std::sync::LazyLock<CliToolManager<AzTool>> =
    std::sync::LazyLock::new(|| CliToolManager::new(AzTool::new()));

static KUBELOGIN: std::sync::LazyLock<CliToolManager<KubeloginTool>> =
    std::sync::LazyLock::new(|| CliToolManager::new(KubeloginTool::new()));

#[derive(Clone, Copy)]
enum Provider {
    Google,
    Azure,
}

impl Provider {
    fn of(exec: &ExecConfig) -> Option<Self> {
        match executable(exec)? {
            ExecProgram::GkePlugin | ExecProgram::Gcloud => Some(Self::Google),
            ExecProgram::Az | ExecProgram::AzureKubelogin => Some(Self::Azure),
            ExecProgram::Kubelogin
                if !super::oidc_args(exec.args.as_deref().unwrap_or_default()) =>
            {
                Some(Self::Azure)
            }
            _ => None,
        }
    }

    fn failure(self, message: &str) -> Error {
        Error::Auth(match self {
            Self::Google => AuthError::GcpAuth(message.into()),
            Self::Azure => AuthError::AzureAuth(message.into()),
        })
    }

    fn select(self, exec: &ExecConfig, context: &str, config: &AppConfig) -> Result<Profile> {
        let cloud = &config.cloud;
        let binding = cloud.context_bindings.get(context);
        let missing = || {
            self.failure(
                "The bound cloud profile is missing. Check the context binding in Settings.",
            )
        };
        match self {
            Self::Google => {
                let name = binding.and_then(|b| b.gcp_profile.clone());
                let profile = name
                    .as_ref()
                    .map(|name| cloud.gcp_profiles.get(name).ok_or_else(missing))
                    .transpose()?;
                Ok(Profile::Google {
                    name,
                    key: profile.and_then(|p| p.service_account_key_path.clone()),
                    enabled: profile.is_none_or(|p| p.prefer_native_auth),
                })
            }
            Self::Azure => {
                let name = binding.and_then(|b| b.azure_profile.clone());
                let profile = name
                    .as_ref()
                    .map(|name| cloud.azure_profiles.get(name).ok_or_else(missing))
                    .transpose()?;
                let args = exec.args.as_deref().unwrap_or_default();
                let tenant_env = azure_tenant_variable(args).and_then(|key| {
                    exec.env.iter().flatten().rev().find(|pair| {
                        pair.get("name")
                            .is_some_and(|name| same_name_on(name, key, cfg!(windows)))
                    })
                });
                let explicit = file_tenant(exec);
                let subscription = flag(args, &["--subscription", "-s"]);
                let inherited =
                    explicit.is_none() && tenant_env.is_none() && subscription.is_none();
                let tenant = explicit.or_else(|| profile.and_then(|p| p.tenant_id.clone()));
                if tenant_env.is_some_and(|pair| pair.get("value").is_none_or(|value| !hint(value)))
                    || tenant.as_deref().is_some_and(|id| !hint(id))
                    || subscription
                        .as_deref()
                        .is_some_and(crate::auth::cloud_login::invalid_subscription)
                {
                    return Err(self.failure(
                        "Invalid Azure tenant or subscription. Check the kubeconfig and the bound profile.",
                    ));
                }
                let selected = Profile::Azure {
                    name,
                    tenant,
                    allow_cli: profile.is_some_and(|p| p.use_cli_fallback),
                    enabled: profile.is_none_or(|p| p.prefer_native_auth),
                };
                if inherited
                    && profile.is_some_and(|p| p.prefer_native_auth && p.tenant_id.is_some())
                    && !selected.uses_sdk(exec)
                {
                    return Err(self.failure(
                        "The plugin cannot use the profile's Azure tenant. Set the tenant in the kubeconfig or select plugin authentication.",
                    ));
                }
                Ok(selected)
            }
        }
    }
}

fn plugin<'a>(file: &'a Kubeconfig, context: &str) -> Result<&'a ExecConfig> {
    let (user, _) = super::resolve_context(file, context)?;
    exec_for(file, &user).map_err(|_| NativeSession::changed())
}

fn file_tenant(exec: &ExecConfig) -> Option<String> {
    flag(exec.args.as_deref()?, &["--tenant-id", "-t"])
}

fn azure_options(args: &[String]) -> bool {
    let Some(options) = parse_aks_exec_args(args) else {
        return false;
    };
    options.environment == "AzurePublicCloud"
        && options
            .server_id
            .as_deref()
            .is_none_or(|id| id == crate::auth::azure_aks::AKS_SERVER)
        && args.iter().filter(|arg| arg.starts_with('-')).all(|arg| {
            matches!(
                arg.split('=').next(),
                Some(
                    "-l" | "--login"
                        | "--server-id"
                        | "--environment"
                        | "-e"
                        | "--disable-environment-override"
                )
            )
        })
}

impl Profile {
    fn uses_sdk(&self, exec: &ExecConfig) -> bool {
        let args = exec.args.as_deref().unwrap_or_default();
        let defaults = exec.env.as_ref().is_none_or(Vec::is_empty);
        match self {
            Self::Google { enabled, key, .. } => {
                *enabled && (key.is_some() || (defaults && (args.is_empty() || adc_plugin(args))))
            }
            Self::Azure {
                enabled, tenant, ..
            } => {
                *enabled
                    && defaults
                    && (args.is_empty()
                        || args == ["get-token"]
                        || (file_tenant(exec).is_none()
                            && azure_cli(exec, tenant.as_deref())
                            && azure_options(args)))
            }
        }
    }
}

fn azure_cli(exec: &ExecConfig, tenant: Option<&str>) -> bool {
    let args = exec.args.as_deref().unwrap_or_default();
    let env = exec.env.as_deref().unwrap_or_default();
    executable(exec) == Some(ExecProgram::Kubelogin)
        && args.first().is_some_and(|arg| arg == "get-token")
        && flag(args, &["-l", "--login"]).as_deref() == Some("azurecli")
        && flag(args, &["--subscription", "-s", "--azure-config-dir"]).is_none()
        && tenant.is_some_and(hint)
        && env.iter().all(|pair| {
            pair.get("name")
                .is_some_and(|key| same_name_on(key, "AZURE_TENANT_ID", cfg!(windows)))
                && pair.contains_key("value")
        })
        && env
            .last()
            .is_none_or(|pair| pair.get("value").map(String::as_str) == tenant)
}

fn adc_plugin(args: &[String]) -> bool {
    google_adc(args) == Some(true)
        && args
            .iter()
            .all(|arg| crate::auth::cloud_login::adc_argument(arg))
}

impl NativeSession {
    pub(crate) fn changed() -> Error {
        Error::Auth(AuthError::NeedsPerson(
            "The cloud sign-in settings changed. Reconnect to use the current profile.".into(),
        ))
    }

    pub(crate) fn requested(
        file: &Kubeconfig,
        context: &str,
        mode: super::AuthMode,
        load: impl FnOnce() -> Result<AppConfig>,
    ) -> Result<Option<Self>> {
        if !mode.is_seen() || mode.selected_cli() {
            return Ok(None);
        }
        let (user, _) = super::resolve_context(file, context)?;
        let Ok(exec) = exec_for(file, &user) else {
            return Ok(None);
        };
        Ok(
            choice(exec, context, mode, None, load)?.map(|profile| Self {
                profile,
                account: Arc::new(Account::Plugin),
            }),
        )
    }

    pub(crate) fn check(
        &self,
        file: &Kubeconfig,
        context: &str,
        settings: &AppConfig,
    ) -> Result<()> {
        let exec = plugin(file, context)?;
        let current = Provider::of(exec)
            .ok_or_else(Self::changed)?
            .select(exec, context, settings)?;
        if current != self.profile {
            return Err(Self::changed());
        }
        Ok(())
    }

    pub(super) fn invalid_credentials(&self) -> Error {
        let provider = match self.profile {
            Profile::Google { .. } => Provider::Google,
            Profile::Azure { .. } => Provider::Azure,
        };
        provider.failure(
            "The native provider returned unusable credentials. Reconnect to sign in again.",
        )
    }

    fn confirm(&mut self, token: &str, renewing: bool) -> Result<()> {
        let Account::Azure(AzureAccount::Cli { tenant }, prior) = self.account.as_ref() else {
            return Ok(());
        };
        let issued = AzureIdentity::of(token);
        if renewing {
            if prior.is_none() || *prior != issued {
                return Err(Self::changed());
            }
            return Ok(());
        }
        let mut tenant = tenant.clone();
        if let Some(identity) = &issued {
            if tenant
                .as_deref()
                .and_then(|id| uuid::Uuid::try_parse(id).ok())
                .is_some_and(|id| id.to_string() != identity.tenant)
            {
                return Err(Provider::Azure.failure(
                    "Azure returned a different tenant. Check the profile and reconnect.",
                ));
            }
            tenant.get_or_insert_with(|| identity.tenant.clone());
        }
        let confirmed = issued.filter(|identity| identity.subject.is_some());
        self.account = Arc::new(Account::Azure(AzureAccount::Cli { tenant }, confirmed));
        Ok(())
    }

    fn may_use_plugin(&self, exec: &ExecConfig) -> bool {
        match (&self.profile, self.account.as_ref()) {
            (Profile::Google { .. }, Account::Google(auth)) => auth.may_use_plugin(),
            (Profile::Azure { name, tenant, .. }, Account::Azure(AzureAccount::Cli { .. }, _)) => {
                name.is_none()
                    || tenant.is_none()
                    || (file_tenant(exec) == *tenant && azure_cli(exec, tenant.as_deref()))
            }
            _ => false,
        }
    }

    pub(crate) fn by_plugin(&self) -> bool {
        matches!(self.account.as_ref(), Account::Plugin)
    }

    pub(crate) fn require_cli(&self) -> Result<()> {
        // Neither the current az user nor the ADC file names the provider
        // held by this SDK session. The account may have changed already.
        if self.by_plugin() {
            Ok(())
        } else {
            Err(Error::Config(
                "The CLI cannot confirm this native sign-in. Reconnect using the plugin first."
                    .into(),
            ))
        }
    }
}

fn choice(
    exec: &ExecConfig,
    context: &str,
    mode: super::AuthMode,
    previous: Option<&NativeSession>,
    load: impl FnOnce() -> Result<AppConfig>,
) -> Result<Option<Profile>> {
    // A session established by the plugin must keep using it on renewal.
    if mode.selected_cli() || (!mode.is_seen() && previous.is_none()) {
        return Ok(None);
    }
    let Some(provider) = Provider::of(exec) else {
        return if previous.is_none() {
            Ok(None)
        } else {
            Err(NativeSession::changed())
        };
    };
    let config = load().map_err(|_| {
        provider.failure(
            "Could not read the cloud sign-in settings. Check the settings file and retry.",
        )
    })?;
    let selected = provider.select(exec, context, &config)?;
    if previous.is_some_and(|previous| selected != previous.profile) {
        return Err(NativeSession::changed());
    }
    Ok(Some(selected))
}

fn finish(
    mut session: NativeSession,
    result: Result<crate::auth::AuthResult>,
    first_plugin: Option<&ExecConfig>,
) -> Option<Result<(ExecCredentialStatus, NativeSession)>> {
    let result = match result {
        Ok(result) => result,
        Err(error @ Error::Auth(AuthError::NeedsPerson(_))) => return Some(Err(error)),
        Err(_) if first_plugin.is_some_and(|exec| session.may_use_plugin(exec)) => return None,
        Err(_) => {
            let error = match session.profile {
                Profile::Google { .. } => Provider::Google.failure(
                    "Could not use the configured GKE credentials. Check the cloud profile and reconnect.",
                ),
                Profile::Azure { .. } => Provider::Azure.failure(
                    "Could not use the configured AKS credentials. Check the cloud profile and reconnect.",
                ),
            };
            return Some(Err(error));
        }
    };
    if let Err(error) = session.confirm(&result.token, first_plugin.is_none()) {
        return Some(Err(error));
    }
    let status = ExecCredentialStatus {
        expiration_timestamp: result.expires_at.map(|t| t.to_rfc3339()),
        token: Some(result.token),
        client_certificate_data: None,
        client_key_data: None,
    };
    Some(Ok((status, session)))
}

pub(super) async fn try_native_cloud_auth(
    exec: &ExecConfig,
    context: &str,
    mode: super::AuthMode,
    previous: Option<NativeSession>,
) -> Option<Result<(ExecCredentialStatus, NativeSession)>> {
    let session = previous?;
    if !mode.is_seen() {
        if let Err(error) = choice(exec, context, mode, Some(&session), AppConfig::load) {
            return Some(Err(error));
        }
        let result = match (&session.profile, session.account.as_ref()) {
            (Profile::Google { .. }, Account::Google(auth)) => auth.authenticate_session().await,
            (Profile::Azure { tenant, .. }, Account::Azure(account, confirmed)) => {
                if matches!(account, AzureAccount::Cli { .. }) && confirmed.is_none() {
                    return Some(Err(NativeSession::changed()));
                }
                AzureAksAuth::new(false, tenant.clone())
                    .authenticate_as(Some(account))
                    .await
                    .1
            }
            _ => return Some(Err(NativeSession::changed())),
        };
        return finish(session, result, None);
    }
    let profile = session.profile;
    if !profile.uses_sdk(exec) {
        return None;
    }
    let (account, result) = match &profile {
        Profile::Google { key, .. } => {
            let auth = GcpGkeAuth::new(key.as_ref().map(PathBuf::from));
            let result = auth.authenticate_session().await;
            (Account::Google(auth), result)
        }
        Profile::Azure {
            tenant, allow_cli, ..
        } => {
            let auth = AzureAksAuth::new(*allow_cli, tenant.clone());
            let selected = azure_cli(exec, tenant.as_deref()).then(|| AzureAccount::Cli {
                tenant: tenant.clone(),
            });
            let (source, result) = auth.authenticate_as(selected.as_ref()).await;
            (Account::Azure(source, None), result)
        }
    };
    finish(
        NativeSession {
            profile,
            account: Arc::new(account),
        },
        result,
        Some(exec),
    )
}

/// Resolve cloud CLI binary path using unified CLI infrastructure.
pub(super) async fn resolve_cloud_cli_path(command: &str) -> Option<PathBuf> {
    let path = PathBuf::from(command);
    if path.is_absolute() {
        return Some(path);
    }
    // A provider's CLI and its credential plugin accept different arguments.
    match ExecProgram::named(command)? {
        ExecProgram::GkePlugin => GKE_AUTH_PLUGIN.resolve_path().await.ok(),
        ExecProgram::Gcloud => GCLOUD.resolve_path().await.ok(),
        ExecProgram::Kubelogin => KUBELOGIN.resolve_path().await.ok(),
        ExecProgram::Az => AZ.resolve_path().await.ok(),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::auth::AuthMode;

    /// The browser login and a copied command must resolve the same ADC
    /// flags. Conflicting arguments do not identify a safe provider.
    #[test]
    fn a_native_login_agrees_with_the_cloud_login_offer_on_adc() {
        let adc = "--use_application_default_credentials";
        let off = "--use-application-default-credentials=false";
        for (args, expected) in [
            (&[][..], Some(false)),
            (&[off][..], Some(false)),
            (&[adc, adc][..], Some(true)),
            (&[adc, off][..], None),
            (&[off, adc][..], None),
            (&["--", adc][..], Some(false)),
        ] {
            let args = args
                .iter()
                .map(|arg| (*arg).to_string())
                .collect::<Vec<_>>();
            assert_eq!(google_adc(&args), expected);
            assert_eq!(adc_plugin(&args), expected == Some(true));
        }
    }

    fn exec(name: &str, args: &[&str]) -> ExecConfig {
        ExecConfig {
            command: Some(name.into()),
            args: Some(args.iter().map(|arg| (*arg).into()).collect()),
            ..Default::default()
        }
    }

    /// A command with its own directory or an unrelated suffix is not
    /// permission to look up another program through the cloud manager.
    #[test]
    fn a_direct_plugin_keeps_its_directory_and_non_executable_suffixes() {
        for name in [
            "./kubelogin",
            "/tools/kubelogin.exe",
            "kubelogin.backup",
            "az.conf",
            "gcloud.txt",
        ] {
            assert!(ExecProgram::named(name).is_none(), "{name}");
        }
        assert_eq!(
            ExecProgram::named("kubelogin.exe"),
            Some(ExecProgram::Kubelogin)
        );
    }

    /// A program with a different spelling on Unix must not opt in to
    /// native credentials. On Windows the SDK and CLI must recognise it alike.
    #[test]
    fn a_direct_plugin_uses_the_same_azure_name_for_native_and_cli_login() {
        for (name, expected) in [
            ("kubelogin.exe", true),
            ("Kubelogin", cfg!(windows)),
            ("KuBeLoGiN.ExE", cfg!(windows)),
            ("kubelogin.CMD", cfg!(windows)),
            ("kubelogin.backup", false),
        ] {
            let plugin = exec(name, &["get-token", "-l", "azurecli"]);
            assert_eq!(
                matches!(Provider::of(&plugin), Some(Provider::Azure)),
                expected,
                "{name}"
            );
            assert_eq!(azure_cli(&plugin, Some("tenant")), expected, "{name}");
            assert!(Provider::of(&exec(name, &["get-token", "--oidc-issuer-url=test"])).is_none());
        }
        let mut plugin = exec("kubelogin.exe", &["get-token", "-l", "azurecli"]);
        plugin.env = Some(vec![[
            ("name".into(), "Azure_Tenant_Id".into()),
            ("value".into(), "tenant".into()),
        ]
        .into()]);
        assert_eq!(azure_cli(&plugin, Some("tenant")), cfg!(windows));
    }

    /// A shadowed tenant cannot veto a matching fallback, and an unrelated
    /// environment entry still prevents the SDK from replacing the plugin.
    #[test]
    fn an_exec_environment_checks_only_the_effective_tenant_for_azure_cli() {
        let mut plugin = exec("kubelogin.exe", &["get-token", "--login=azurecli"]);
        let pair = |name: &str, value: &str| -> std::collections::HashMap<String, String> {
            [
                ("name".to_owned(), name.to_owned()),
                ("value".to_owned(), value.to_owned()),
            ]
            .into()
        };
        let first = pair("AZURE_TENANT_ID", "first.example.org");
        plugin.env = Some(vec![
            first.clone(),
            pair("AZURE_TENANT_ID", "last.example.org"),
        ]);
        assert!(azure_cli(&plugin, Some("last.example.org")));
        assert!(!azure_cli(&plugin, Some("first.example.org")));
        plugin.env = Some(vec![first, pair("Azure_Tenant_Id", "last.example.org")]);
        assert_eq!(azure_cli(&plugin, Some("last.example.org")), cfg!(windows));
        plugin
            .env
            .as_mut()
            .unwrap()
            .push(pair("AZURE_CONFIG_DIR", "private"));
        assert!(!azure_cli(&plugin, Some("last.example.org")));
    }

    fn tenant_profile(plugin: &ExecConfig, enabled: bool) -> Result<Profile> {
        let mut settings = AppConfig::default();
        settings
            .cloud
            .context_bindings
            .entry("prod".into())
            .or_default()
            .azure_profile = Some("selected".into());
        let profile = settings
            .cloud
            .azure_profiles
            .entry("selected".into())
            .or_default();
        profile.tenant_id = Some("chosen".into());
        profile.prefer_native_auth = enabled;
        Provider::Azure.select(plugin, "prod", &settings)
    }

    /// kubelogin can ignore the usual environment override. Falling back
    /// to that plugin would silently use the desktop's current tenant.
    #[test]
    fn a_native_login_keeps_the_bound_tenant_when_the_plugin_ignores_environment() {
        let plugin = exec(
            "kubelogin",
            &[
                "get-token",
                "-l",
                "azurecli",
                "--server-id",
                crate::auth::azure_aks::AKS_SERVER,
                "--disable-environment-override",
            ],
        );
        let profile = tenant_profile(&plugin, true).unwrap();
        assert!(profile.uses_sdk(&plugin));
        assert!(matches!(profile, Profile::Azure { tenant: Some(ref t), .. } if t == "chosen"));
        assert!(!tenant_profile(&plugin, false).unwrap().uses_sdk(&plugin));
    }

    /// An explicitly configured timeout cannot be discarded in order to
    /// use the SDK. Neither can it justify losing a tenant on the plugin.
    #[test]
    fn a_native_login_refuses_an_unrepresentable_profile_before_fallback() {
        let mut plugin = exec("kubelogin", &["get-token", "-l", "azurecli"]);
        plugin.env = Some(vec![[
            ("name".into(), "AZURE_CLI_TIMEOUT".into()),
            ("value".into(), "12".into()),
        ]
        .into()]);
        assert!(matches!(
            tenant_profile(&plugin, true),
            Err(Error::Auth(AuthError::AzureAuth(_)))
        ));
        assert!(!tenant_profile(&plugin, false).unwrap().uses_sdk(&plugin));
        for option in ["--tenant-id=from-file", "--subscription=from-file"] {
            plugin.args = Some(vec![
                "get-token".into(),
                "-l".into(),
                "azurecli".into(),
                option.into(),
            ]);
            assert!(!tenant_profile(&plugin, true).unwrap().uses_sdk(&plugin));
        }
        plugin.args = Some(vec!["get-token".into(), "-l".into(), "azurecli".into()]);
        plugin.env = Some(vec![[
            ("name".into(), "AZURE_TENANT_ID".into()),
            ("value".into(), "explicit".into()),
        ]
        .into()]);
        assert!(!tenant_profile(&plugin, true).unwrap().uses_sdk(&plugin));
        plugin
            .args
            .as_mut()
            .unwrap()
            .push("--disable-environment-override".into());
        assert!(matches!(
            tenant_profile(&plugin, true),
            Err(Error::Auth(AuthError::AzureAuth(_)))
        ));
    }

    /// An SDK default on this computer may be a different account from
    /// the named plugin option, its environment or its login method.
    #[test]
    fn a_native_login_preserves_an_explicit_plugin_identity() {
        let mut env = exec("kubelogin", &["get-token", "-l", "azurecli"]);
        env.env = Some(vec![[
            ("name".into(), "AZURE_CONFIG_DIR".into()),
            ("value".into(), "example".into()),
        ]
        .into()]);
        let mut gcp = exec("gke-gcloud-auth-plugin", &[]);
        gcp.env = Some(vec![[
            ("name".into(), "GOOGLE_APPLICATION_CREDENTIALS".into()),
            ("value".into(), "example".into()),
        ]
        .into()]);
        for plugin in [
            exec("gke-gcloud-auth-plugin", &["--account", "chosen"]),
            exec(
                "gke-gcloud-auth-plugin",
                &["--impersonate_service_account=chosen"],
            ),
            exec("gke-gcloud-auth-plugin", &["--configuration=chosen"]),
            exec("kubelogin", &["get-token", "-l", "spn"]),
            exec(
                "kubelogin",
                &["get-token", "--login=azurecli", "--subscription=chosen"],
            ),
            exec(
                "kubelogin",
                &["get-token", "-l", "azurecli", "--client-id=chosen"],
            ),
            env,
            gcp,
        ] {
            let profile = choice(&plugin, "prod", AuthMode::Interactive(1), None, || {
                Ok(AppConfig::default())
            })
            .unwrap()
            .unwrap();
            assert!(!profile.uses_sdk(&plugin));
        }
    }

    /// An empty tenant argument cannot displace a bound tenant and turn
    /// into a request for the current az user's default.
    #[test]
    fn a_native_login_refuses_an_invalid_explicit_tenant() {
        for args in [
            &["get-token", "-l", "azurecli", "--tenant-id="][..],
            &["get-token", "-l", "azurecli", "-t", "  "][..],
            &["get-token", "--tenant-id"][..],
            &["get-token", "--tenant-id", "--debug"][..],
        ] {
            let mut settings = AppConfig::default();
            settings
                .cloud
                .context_bindings
                .entry("prod".into())
                .or_default()
                .azure_profile = Some("chosen".into());
            settings
                .cloud
                .azure_profiles
                .entry("chosen".into())
                .or_default()
                .tenant_id = Some("bound".into());
            let result = choice(
                &exec("kubelogin", args),
                "prod",
                AuthMode::Interactive(1),
                None,
                || Ok(settings),
            );
            assert!(matches!(result, Err(Error::Auth(AuthError::AzureAuth(_)))));
        }
    }

    /// Dropping an empty tenant from an explicit environment is another
    /// way to ask for a different default account.
    #[test]
    fn a_native_login_refuses_an_empty_exec_tenant() {
        let mut plugin = exec("kubelogin", &["get-token", "-l", "azurecli"]);
        plugin.env = Some(vec![[
            ("name".into(), "AZURE_TENANT_ID".into()),
            ("value".into(), String::new()),
        ]
        .into()]);
        let result = choice(&plugin, "prod", AuthMode::Interactive(1), None, || {
            Ok(AppConfig::default())
        });
        assert!(matches!(result, Err(Error::Auth(AuthError::AzureAuth(_)))));
    }

    /// Preserving a plugin's own account must not disable an explicit
    /// service account selected in Rubick or the ordinary SDK defaults.
    #[test]
    fn a_native_login_keeps_native_defaults_and_an_explicit_google_override() {
        for plugin in [
            exec("gke-gcloud-auth-plugin", &[]),
            exec("kubelogin", &["get-token"]),
        ] {
            let profile = choice(&plugin, "prod", AuthMode::Interactive(1), None, || {
                Ok(AppConfig::default())
            })
            .unwrap();
            assert!(profile.is_some_and(|profile| profile.uses_sdk(&plugin)));
        }
        let plugin = exec("gke-gcloud-auth-plugin", &["--account=other"]);
        let mut settings = AppConfig::default();
        settings
            .cloud
            .context_bindings
            .entry("prod".into())
            .or_default()
            .gcp_profile = Some("selected".into());
        settings
            .cloud
            .gcp_profiles
            .entry("selected".into())
            .or_default()
            .service_account_key_path = Some("chosen.json".into());
        let chosen = choice(&plugin, "prod", AuthMode::Interactive(1), None, || {
            Ok(settings)
        })
        .unwrap();
        assert!(chosen
            .as_ref()
            .is_some_and(|profile| profile.uses_sdk(&plugin)));
        assert!(matches!(chosen, Some(Profile::Google { key: Some(_), .. })));
    }

    /// The account used by a working plugin cannot change to ADC on
    /// renewal. An unrelated plugin must not consult the user's profiles.
    #[test]
    fn a_native_login_skips_settings_for_existing_plugins_and_explicit_cli_logins() {
        for (command, args, mode) in [
            ("aws", &["eks", "get-token"][..], AuthMode::Interactive(1)),
            ("/tools/azure/aws", &[][..], AuthMode::Interactive(1)),
            (
                "kubelogin",
                &["get-token", "--oidc-issuer-url=test"][..],
                AuthMode::Interactive(1),
            ),
            (
                "gke-gcloud-auth-plugin",
                &[][..],
                AuthMode::InteractiveCli(1),
            ),
            ("gke-gcloud-auth-plugin", &[][..], AuthMode::Silent),
            (
                "kubelogin",
                &["get-token", "-l", "azurecli"][..],
                AuthMode::SilentCli,
            ),
        ] {
            let selected = choice(&exec(command, args), "prod", mode, None, || {
                panic!("ordinary plugin looked up a different identity")
            })
            .unwrap();
            assert!(selected.is_none());
        }
    }

    /// Settings failures and a missing named profile differ from an
    /// unbound context. Neither can authorize fallback to a local account.
    #[test]
    fn a_native_login_reports_unreadable_or_removed_settings() {
        let mode = AuthMode::Interactive(1);
        for plugin in [
            exec("gke-gcloud-auth-plugin", &[]),
            exec("kubelogin", &["get-token", "--login", "azurecli"]),
        ] {
            let unavailable = choice(&plugin, "prod", mode, None, || {
                Err(Error::Config("private detail".into()))
            });
            let Err(error) = unavailable else {
                panic!("settings failure became a default");
            };
            assert!(!error.to_string().contains("private detail"));
            let mut config = AppConfig::default();
            config.cloud.context_bindings.insert(
                "prod".into(),
                crate::config::ContextBinding {
                    gcp_profile: Some("missing".into()),
                    azure_profile: Some("missing".into()),
                },
            );
            assert!(choice(&plugin, "prod", mode, None, || Ok(config)).is_err());
        }
    }

    /// The stored selection must be checked before invoking either
    /// provider, including a change from native to plugin authentication.
    #[test]
    fn a_native_login_checks_the_profile_before_a_silent_request() {
        let plugin = exec("gke-gcloud-auth-plugin", &[]);
        let mut settings = AppConfig::default();
        settings
            .cloud
            .context_bindings
            .entry("prod".into())
            .or_default()
            .gcp_profile = Some("selected".into());
        settings
            .cloud
            .gcp_profiles
            .entry("selected".into())
            .or_default()
            .service_account_key_path = Some("one.json".into());
        let prior = NativeSession::gke(Some("selected"), Some("one.json"));
        let check = |settings| {
            choice(&plugin, "prod", AuthMode::Silent, Some(&prior), || {
                Ok(settings)
            })
        };
        assert!(check(settings.clone()).unwrap().is_some());
        settings
            .cloud
            .gcp_profiles
            .get_mut("selected")
            .unwrap()
            .service_account_key_path = Some("two.json".into());
        assert!(matches!(
            check(settings.clone()),
            Err(Error::Auth(AuthError::NeedsPerson(_)))
        ));
        settings
            .cloud
            .gcp_profiles
            .get_mut("selected")
            .unwrap()
            .prefer_native_auth = false;
        assert!(check(settings.clone()).is_err());
        let disabled = choice(&plugin, "prod", AuthMode::Interactive(1), None, || {
            Ok(settings)
        })
        .unwrap()
        .unwrap();
        assert!(!disabled.uses_sdk(&plugin));
    }

    /// Default credentials may be absent on a workstation. An explicit
    /// service account, a tenant or any established login must not drift.
    #[test]
    fn a_native_login_falls_back_only_before_an_unbound_sign_in() {
        let denied = || Err(Error::Config("private detail".into()));
        let default = NativeSession::gke(None, None);
        let plugin = exec("gke-gcloud-auth-plugin", &[]);
        assert!(finish(default.clone(), denied(), Some(&plugin)).is_none());
        assert!(matches!(finish(default, denied(), None), Some(Err(_))));
        for grant in [
            NativeSession::gke(Some("chosen"), Some("first.json")),
            NativeSession::aks(Some("chosen"), "one", false),
            NativeSession::aks(None, "one", true),
        ] {
            let Some(Err(error)) = finish(grant, denied(), Some(&plugin)) else {
                panic!("unbound fallback");
            };
            assert!(!error.to_string().contains("private detail"));
        }
    }

    /// With no settings override the file's tenant belongs to kubelogin
    /// too. An unavailable SDK must not prevent the original sign-in.
    #[test]
    fn a_native_login_keeps_the_aks_plugins_own_tenant_on_default_fallback() {
        let from_file = NativeSession::aks(None, "one", false);
        let plugin = exec(
            "kubelogin",
            &["get-token", "-l", "azurecli", "--tenant-id=one"],
        );
        assert!(finish(
            from_file,
            Err(Error::Config("missing CLI".into())),
            Some(&plugin)
        )
        .is_none());
        let mut settings = AppConfig::default();
        settings
            .cloud
            .context_bindings
            .entry("prod".into())
            .or_default()
            .azure_profile = Some("chosen".into());
        settings
            .cloud
            .azure_profiles
            .entry("chosen".into())
            .or_default()
            .tenant_id = Some("other".into());
        let mut bound = NativeSession::aks(Some("chosen"), "one", false);
        bound.profile = Provider::Azure.select(&plugin, "prod", &settings).unwrap();
        assert!(finish(
            bound,
            Err(Error::Config("missing CLI".into())),
            Some(&plugin)
        )
        .is_none());
    }

    /// Two az users can share one tenant. Losing the accepted subject on
    /// renewal is not evidence that the CLI is still using the same account.
    #[test]
    fn a_native_login_checks_the_identity_of_a_renewed_azure_cli_token() {
        use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
        const TENANT: &str = "11111111-2222-3333-4444-555555555555";
        let token = |user: &str, tenant: &str| {
            let claims = serde_json::json!({"tid":tenant, "oid":user});
            Ok(crate::auth::AuthResult {
                token: format!(
                    "{}.{}.x",
                    URL_SAFE_NO_PAD.encode(br#"{"alg":"RS256"}"#),
                    URL_SAFE_NO_PAD.encode(claims.to_string())
                ),
                expires_at: None,
                token_type: "Bearer".into(),
                refresh_token: None,
            })
        };
        let first = NativeSession::aks(Some("chosen"), TENANT, false);
        let plugin = exec("kubelogin", &["get-token", "-l", "azurecli"]);
        let Some(Ok((_, held))) = finish(first, token("first", TENANT), Some(&plugin)) else {
            panic!("valid initial sign-in was refused");
        };
        assert!(matches!(
            finish(held.clone(), token("first", TENANT), None),
            Some(Ok(_))
        ));
        for result in [
            token("second", TENANT),
            token("first", "other"),
            token("", TENANT),
        ] {
            assert!(matches!(
                finish(held.clone(), result, None),
                Some(Err(Error::Auth(AuthError::NeedsPerson(_))))
            ));
        }
        let prior = NativeSession::aks(Some("chosen"), TENANT, false);
        let other = "22222222-3333-4444-5555-666666666666";
        for user in ["first", ""] {
            assert!(matches!(
                finish(prior.clone(), token(user, other), Some(&plugin)),
                Some(Err(Error::Auth(AuthError::AzureAuth(_))))
            ));
        }
        let Some(Ok((_, unknown))) = finish(prior, token("", TENANT), Some(&plugin)) else {
            panic!("an initial token may need a cluster probe");
        };
        assert!(unknown.require_cli().is_err());
        assert!(held.require_cli().is_err());
        assert!(matches!(
            finish(unknown, token("first", TENANT), None),
            Some(Err(Error::Auth(AuthError::NeedsPerson(_))))
        ));
    }
}
