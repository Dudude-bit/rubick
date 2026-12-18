//! Remember only what can be used to repeat a successful browser sign-in.

use super::{hint, target, CloudLoginProvider, CloudLoginTarget};
use crate::client::K8sClientManager;
use crate::commands::settings::with_config;
use crate::config::AppConfig;
use crate::error::Result;
use k8s_openapi::api::authentication::v1::SelfSubjectReview;
use kube::{api::PostParams, config::Kubeconfig, Api, Client};
use sha2::{Digest, Sha256};
use std::sync::Arc;
use std::time::Duration;
use CloudLoginProvider::{AwsSso, Azure, Google, GoogleAdc};

fn personal_email(value: &str) -> bool {
    let Some((name, domain)) = value.split_once('@') else {
        return false;
    };
    hint(value)
        && !name.ends_with('.')
        && !name.contains("..")
        && domain.contains('.')
        && domain.split('.').all(|label| {
            !label.is_empty()
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-')
        })
        && !domain
            .to_ascii_lowercase()
            .ends_with(".gserviceaccount.com")
}

pub(crate) struct Account {
    context: String,
    pub(super) key: String,
    provider: CloudLoginProvider,
    identity: Option<String>,
}

pub(crate) fn account_for(file: &Kubeconfig, context: &str) -> Option<Account> {
    let (_, account) = for_context(file, context).ok().flatten()?;
    account
}

pub(super) fn for_context(
    file: &Kubeconfig,
    context: &str,
) -> Result<Option<(CloudLoginTarget, Option<Account>)>> {
    let (user, cluster) = crate::auth::interactive::resolve_context(file, context)?;
    let Some(auth) = file
        .auth_infos
        .iter()
        .find(|info| info.name == user)
        .and_then(|entry| entry.auth_info.as_ref())
    else {
        return Ok(None);
    };
    let Some(exec) = auth.exec.as_ref() else {
        return Ok(None);
    };
    let Some(mut login) = target(exec) else {
        return Ok(None);
    };
    let Some(api) = file
        .clusters
        .iter()
        .find(|item| item.name == cluster)
        .and_then(|item| item.cluster.as_ref())
        .filter(|api| api.server.is_some())
    else {
        return Ok(None);
    };
    // Keep the original key for GKE when upgrading an existing config.
    let mut digest = Sha256::new();
    match login.provider {
        AwsSso => digest.update(b"aws:"),
        Azure => digest.update(b"azure:"),
        Google => {}
        GoogleAdc => digest.update(b"adc:"),
    }
    digest.update(serde_json::to_vec(&(
        context,
        user,
        cluster,
        &api.server,
        &api.tls_server_name,
        &api.certificate_authority,
        &api.certificate_authority_data,
        &login.configuration,
        &login.project,
    ))?);
    let key = format!("{:x}", digest.finalize());
    // Even an explicit account or an impersonation must be bound to the
    // same cluster and plug-in when the browser comes back.
    let environment: Vec<_> = exec
        .env
        .iter()
        .flatten()
        .map(|pair| (pair.get("name"), pair.get("value")))
        .collect();
    let extra = auth
        .impersonate_user_extra
        .as_ref()
        .map(|values| values.iter().collect::<std::collections::BTreeMap<_, _>>());
    login.binding = format!(
        "{:x}",
        Sha256::digest(serde_json::to_vec(&(
            &key,
            &login.identity,
            (
                &auth.impersonate,
                &auth.impersonate_uid,
                &auth.impersonate_groups,
                extra
            ),
            (&api.proxy_url, api.insecure_skip_tls_verify),
            (
                &exec.api_version,
                &exec.interactive_mode,
                exec.provide_cluster_info
            ),
            &exec.command,
            &exec.args,
            environment,
        ))?)
    );
    let account = (login.provider != GoogleAdc
        && (login.provider != Google || login.identity.is_none())
        && auth.impersonate.is_none())
    .then(|| Account {
        context: context.into(),
        key,
        provider: login.provider.clone(),
        identity: login.identity.clone(),
    });
    Ok(Some((login, account)))
}

impl Account {
    pub(super) fn valid_for(provider: &CloudLoginProvider, value: &str) -> bool {
        match provider {
            Google => personal_email(value),
            AwsSso => hint(value),
            Azure => value.len() == 36 && uuid::Uuid::try_parse(value).is_ok_and(|id| !id.is_nil()),
            GoogleAdc => false,
        }
    }

    fn valid(&self, value: &str) -> bool {
        Self::valid_for(&self.provider, value)
    }

    pub(crate) fn selected(&mut self, choice: &CloudLoginTarget) {
        if self.provider == AwsSso {
            self.identity.clone_from(&choice.identity);
        }
    }

    pub(super) fn saved(&self, config: &AppConfig) -> Option<String> {
        config
            .last_cloud_logins
            .get(&self.key)
            .filter(|value| self.valid(value))
            .cloned()
    }

    fn save(
        self,
        config: &mut AppConfig,
        manager: &K8sClientManager,
        client: &Arc<Client>,
        identity: String,
    ) {
        if self.valid(&identity) && manager.still_holds(&self.context, client) {
            config.last_cloud_logins.insert(self.key, identity);
        }
    }

    pub(crate) fn read_tenant(&mut self, prepared: &Kubeconfig) {
        if self.provider == Azure {
            // The currently selected az subscription may belong to another
            // tenant. Only read the tenant of the token offered to this API.
            self.identity = crate::auth::interactive::azure_tenant(prepared, &self.context);
        }
    }

    async fn confirmed(&self, client: &Client) -> Option<String> {
        let username = confirmed_user(client).await?;
        let identity = match self.provider {
            Google => username,
            AwsSso | Azure => self.identity.clone()?,
            GoogleAdc => return None,
        };
        self.valid(&identity).then_some(identity)
    }

    pub(crate) fn remember(self, manager: Arc<K8sClientManager>, client: Arc<Client>) {
        // A proxy uses its own credentials. The failed direct connection's
        // token cannot tell us which Azure tenant the proxy used.
        if self.provider == Azure
            && manager.path_of(&self.context) != Some(crate::client::ConnectionPath::Direct)
        {
            return;
        }
        if self.provider != Google && self.identity.is_none() {
            return;
        }
        tokio::spawn(async move {
            let Some(identity) = self.confirmed(&client).await else {
                return;
            };
            let result =
                with_config(move |config| self.save(config, &manager, &client, identity)).await;
            if result.is_err() {
                tracing::warn!("Could not save the last cloud sign-in in Rubick settings");
            }
        });
    }
}

async fn confirmed_user(client: &Client) -> Option<String> {
    let reviews = Api::<SelfSubjectReview>::all(client.clone());
    let review = tokio::time::timeout(
        Duration::from_secs(3),
        reviews.create(&PostParams::default(), &SelfSubjectReview::default()),
    )
    .await
    .ok()?
    .ok()?;
    review
        .status?
        .user_info?
        .username
        .filter(|user| !user.trim().is_empty() && !user.starts_with("system:"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::auth::cloud_login::{configured_login, tests::gke};
    use kube::client::Body;
    use serde_json::json;

    fn cloud(command: &str, args: &[&str]) -> Kubeconfig {
        let mut file = gke();
        file.auth_infos[0].auth_info.as_mut().unwrap().exec =
            Some(super::super::tests::plugin(command, args, &[]));
        file
    }

    const TENANT: &str = "3a60c671-82aa-460d-827f-4237e15cd448";

    /// Two identities can share the same impersonated name and have different access.
    #[test]
    fn a_cloud_binding_includes_every_impersonation_field_and_the_api_transport() {
        let mut file = cloud("aws", &["eks", "get-token", "--profile=ops"]);
        let auth = file.auth_infos[0].auth_info.as_mut().unwrap();
        auth.impersonate = Some("reader".into());
        auth.impersonate_groups = Some(vec!["shop".into()]);
        let config = AppConfig::default();
        let offered = configured_login(&file, "prod", &config)
            .unwrap()
            .unwrap()
            .target;
        for field in ["groups", "uid", "extra", "proxy", "tls"] {
            let mut other = file.clone();
            let auth = other.auth_infos[0].auth_info.as_mut().unwrap();
            let server = other.clusters[0].cluster.as_mut().unwrap();
            match field {
                "groups" => auth.impersonate_groups = Some(vec!["ops".into()]),
                "uid" => auth.impersonate_uid = Some("another".into()),
                "extra" => {
                    auth.impersonate_user_extra = Some([("org".into(), vec!["ops".into()])].into());
                }
                "proxy" => server.proxy_url = Some("http://127.0.0.1:8080".into()),
                "tls" => server.insecure_skip_tls_verify = Some(true),
                _ => unreachable!(),
            }
            let next = configured_login(&other, "prod", &config).unwrap().unwrap();
            assert!(next.select(&offered).is_none(), "{field} changed");
        }
    }

    /// A named subscription may belong to a different tenant than the CLI default.
    #[cfg(unix)]
    #[tokio::test]
    async fn a_cloud_binding_checks_the_aks_subscription_and_keeps_it_for_the_plugin() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let az = dir.path().join("az");
        std::fs::write(
            &az,
            format!(
                r#"#!/bin/sh
case "$*" in
    'account show --query tenantId --output tsv --subscription work') printf '%s' '{TENANT}' ;;
    'account get-access-token --output none --subscription work') exit 0 ;;
    *) exit 1 ;;
esac
"#
            ),
        )
        .unwrap();
        std::fs::set_permissions(&az, std::fs::Permissions::from_mode(0o700)).unwrap();
        for explicit in [false, true] {
            let mut args = vec!["get-token", "-l", "azurecli"];
            if explicit {
                args.extend(["-s", "work"]);
            }
            let file = cloud("kubelogin", &args);
            let mut config = AppConfig::default();
            config.cloud.context_bindings.insert(
                "prod".into(),
                crate::config::ContextBinding {
                    azure_profile: Some("team".into()),
                    ..Default::default()
                },
            );
            config.cloud.azure_profiles.insert(
                "team".into(),
                crate::config::AzureProfile {
                    az_path: Some(az.to_string_lossy().into_owned()),
                    default_subscription: Some(if explicit { "other" } else { "work" }.into()),
                    tenant_id: explicit.then(|| TENANT.to_owned()),
                    ..Default::default()
                },
            );
            let login = configured_login(&file, "prod", &config).unwrap().unwrap();
            assert_eq!(login.check().await, super::super::CloudLoginCheck::Ready);
            let session = login.connection_profile().await.unwrap();
            assert_eq!(session.target.identity.as_deref(), Some(TENANT));
            let mut prepared = file.clone();
            session.apply(&mut prepared, "prod").unwrap();
            let exec = prepared.auth_infos[0]
                .auth_info
                .as_ref()
                .unwrap()
                .exec
                .as_ref()
                .unwrap();
            let chosen = super::super::flag(exec.args.as_ref().unwrap(), &["--subscription", "-s"]);
            assert_eq!(chosen.as_deref(), Some("work"));
            assert!(
                super::super::flag(exec.args.as_ref().unwrap(), &["--tenant-id", "-t"]).is_none()
            );
            assert!(super::super::azure_tenant_variable(exec.args.as_ref().unwrap()).is_none());
            let original = dir.path().join("config");
            std::fs::write(&original, serde_json::to_vec(&file).unwrap()).unwrap();
            let manager = K8sClientManager::new();
            manager.load_kubeconfig_from_path(original).await.unwrap();
            let path = manager
                .cli_target_for_login("prod", Some(&session))
                .await
                .unwrap()
                .kubeconfig;
            let external = Kubeconfig::read_from(path).unwrap();
            assert_eq!(
                external.auth_infos[0]
                    .auth_info
                    .as_ref()
                    .unwrap()
                    .exec
                    .as_ref()
                    .unwrap()
                    .args,
                exec.args
            );
            config
                .cloud
                .azure_profiles
                .get_mut("team")
                .unwrap()
                .default_subscription = Some("changed".into());
            assert_eq!(
                session.matches_settings(&file, "prod", &config).unwrap(),
                explicit
            );
        }
    }

    /// Settings accept a tenant domain, but the profile for a subscription reports a GUID.
    #[cfg(unix)]
    #[tokio::test]
    async fn a_cloud_binding_compares_the_tenant_domain_and_keeps_the_verified_id() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let az = dir.path().join("az");
        std::fs::write(&az, format!(r#"#!/bin/sh
case "$*" in
    'account show --query tenantId --output tsv --subscription work') printf '%s' '{TENANT}' ;;
    'account show --query [tenantId,tenantDefaultDomain] --output json --subscription work') cat "$0.answer" ;;
    'rest --method get --url /tenants?api-version=2022-12-01 --subscription work --query value[].[tenantId,domains] --output json') cat "$0.domains" ;;
    *) exit 1 ;;
esac
"#)).unwrap();
        std::fs::set_permissions(&az, std::fs::Permissions::from_mode(0o700)).unwrap();
        let file = cloud(
            "kubelogin",
            &["get-token", "-l", "azurecli", "--subscription", "work"],
        );
        let mut login = configured_login(&file, "prod", &AppConfig::default())
            .unwrap()
            .unwrap();
        login.program = Some(az.to_string_lossy().into_owned());
        login.target.identity = Some("Team.example.org".into());
        let answer = |domain: Option<&str>| {
            std::fs::write(
                az.with_extension("answer"),
                json!([TENANT, domain]).to_string(),
            )
            .unwrap();
        };
        answer(Some("team.example.org"));
        assert_eq!(login.active_identity().await.as_deref(), Ok(TENANT));
        answer(Some("other.example.org"));
        let domains = |entries: serde_json::Value| {
            std::fs::write(az.with_extension("domains"), entries.to_string()).unwrap();
        };
        domains(json!([[TENANT, ["other.example.org", "team.example.org"]]]));
        assert_eq!(login.active_identity().await.as_deref(), Ok(TENANT));
        domains(json!([
            ["3a60c671-82aa-460d-827f-4237e15cd447", ["team.example.org"]],
            [TENANT, ["other.example.org"]]
        ]));
        assert_eq!(
            login.active_identity().await,
            Err(super::super::CloudLoginCheck::Waiting)
        );
        domains(json!([[TENANT, null]]));
        assert_eq!(
            login.active_identity().await,
            Err(super::super::CloudLoginCheck::Unknown)
        );
        answer(None);
        domains(json!([[TENANT, ["team.example.org"]]]));
        assert_eq!(login.active_identity().await.as_deref(), Ok(TENANT));
        domains(json!([]));
        assert_eq!(
            login.active_identity().await,
            Err(super::super::CloudLoginCheck::Unknown)
        );
    }

    /// Azure CLI refuses a request that specifies both the subscription and the tenant.
    #[test]
    fn a_cloud_binding_never_adds_a_default_subscription_to_an_explicit_tenant() {
        let mut config = AppConfig::default();
        config.cloud.context_bindings.insert(
            "prod".into(),
            crate::config::ContextBinding {
                azure_profile: Some("team".into()),
                ..Default::default()
            },
        );
        config.cloud.azure_profiles.insert(
            "team".into(),
            crate::config::AzureProfile {
                default_subscription: Some("work".into()),
                ..Default::default()
            },
        );
        let mut args = vec!["get-token", "-l", "azurecli", "--tenant-id", TENANT];
        let login = configured_login(&cloud("kubelogin", &args), "prod", &config)
            .unwrap()
            .unwrap();
        assert!(login.subscription.is_none());
        assert_eq!(login.target.identity.as_deref(), Some(TENANT));
        args.extend(["--subscription", "another"]);
        assert!(
            configured_login(&cloud("kubelogin", &args), "prod", &config)
                .unwrap()
                .is_none()
        );
    }

    /// Two tenants can be open in az. An unrelated CLI default must never
    /// become the next login for a cluster whose own token names another.
    #[tokio::test]
    async fn aks_remembers_only_a_tenant_from_an_accepted_user_token() {
        use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
        let mut file = cloud("kubelogin", &["get-token", "-l", "azurecli"]);
        let mut binding = account_for(&file, "prod").unwrap();
        let member = signed_in_as("member");
        for (claims, expected) in [
            (json!({"tid": TENANT}), Some(TENANT)),
            (json!({"tid": TENANT, "idtyp":"app"}), None),
            (json!({"tid": "--debug"}), None),
            (json!({"tid": "00000000-0000-0000-0000-000000000000"}), None),
            (json!({"oid":TENANT}), None),
        ] {
            let token = format!(
                "{}.{}.x",
                URL_SAFE_NO_PAD.encode(br#"{"alg":"RS256"}"#),
                URL_SAFE_NO_PAD.encode(claims.to_string())
            );
            file.auth_infos[0].auth_info.as_mut().unwrap().token = Some(token.into());
            binding.read_tenant(&file);
            assert_eq!(binding.confirmed(&member).await.as_deref(), expected);
            for denied in ["", "system:anonymous", "system:serviceaccount:ops:bot"] {
                assert!(binding.confirmed(&signed_in_as(denied)).await.is_none());
            }
        }
    }

    /// Two kubeconfigs can name their context, CLI and profile alike.
    #[test]
    fn a_cloud_login_is_bound_to_the_cluster_on_screen_before_the_browser_opens() {
        for mut file in [
            gke(),
            cloud("aws", &["eks", "get-token", "--profile=work"]),
            cloud("kubelogin", &["get-token", "-l", "azurecli"]),
        ] {
            let config = AppConfig::default();
            let offered = configured_login(&file, "prod", &config)
                .unwrap()
                .unwrap()
                .offer();
            file.clusters[0].cluster.as_mut().unwrap().server =
                Some("https://second.example.org".into());
            let next = configured_login(&file, "prod", &config).unwrap().unwrap();
            assert!(
                next.select(&offered.target).is_none(),
                "a stale choice was reused"
            );
        }
    }

    /// An unread profile list says nothing about a named profile's existence.
    #[tokio::test]
    async fn a_cloud_login_keeps_an_aws_choice_when_the_list_is_unavailable() {
        let file = cloud("aws", &["eks", "get-token", "--cluster-name", "shop"]);
        let mut login = configured_login(&file, "prod", &AppConfig::default())
            .unwrap()
            .unwrap();
        login.program = None;
        let selected = login.profile("team");
        assert!(
            matches!(
                super::super::recheck(login, &selected).await,
                Err(super::super::CloudLoginCheck::Unavailable)
            ),
            "failure to read profiles was reported as changed settings"
        );
    }

    /// Equal user hints on two profiles must not authorize the newly configured CLI.
    #[test]
    fn a_cloud_login_rechecks_the_settings_binding_and_executable() {
        let file = gke();
        let mut config = AppConfig::default();
        for name in ["work", "other"] {
            config.cloud.gcp_profiles.insert(
                name.into(),
                crate::config::GcpProfile {
                    gcloud_path: Some("/custom/gcloud".into()),
                    ..Default::default()
                },
            );
        }
        let choose = |name: &str| crate::config::ContextBinding {
            gcp_profile: Some(name.into()),
            ..Default::default()
        };
        let login = |config: &AppConfig| configured_login(&file, "prod", config).unwrap().unwrap();
        config
            .cloud
            .context_bindings
            .insert("prod".into(), choose("work"));
        let target = login(&config).target;
        config
            .cloud
            .context_bindings
            .insert("prod".into(), choose("other"));
        assert!(login(&config).select(&target).is_none(), "profile changed");
        config
            .cloud
            .context_bindings
            .insert("prod".into(), choose("work"));
        config
            .cloud
            .gcp_profiles
            .get_mut("work")
            .unwrap()
            .gcloud_path = Some("/other/gcloud".into());
        assert!(login(&config).select(&target).is_none(), "CLI changed");
        let before = login(&config).target;
        config.last_cloud_logins.insert(
            account_for(&file, "prod").unwrap().key,
            "new@example.org".into(),
        );
        assert_eq!(
            login(&config).target.binding,
            before.binding,
            "the remembered account is not a setting"
        );
    }

    /// The check, renewed client and browser must all refer to the chosen binary.
    #[tokio::test]
    async fn a_cloud_login_pins_the_configured_executable_in_the_prepared_context() {
        let mut config = AppConfig::default();
        config.cloud.context_bindings.insert(
            "prod".into(),
            crate::config::ContextBinding {
                gcp_profile: Some("work".into()),
                azure_profile: Some("work".into()),
            },
        );
        config.cloud.gcp_profiles.insert(
            "work".into(),
            crate::config::GcpProfile {
                gcloud_path: Some("/custom/gcloud".into()),
                ..Default::default()
            },
        );
        config.cloud.azure_profiles.insert(
            "work".into(),
            crate::config::AzureProfile {
                az_path: Some("/custom/az".into()),
                kubelogin_path: Some("/tools/kubelogin".into()),
                ..Default::default()
            },
        );
        for (mut file, sdk, plugin) in [
            (
                cloud("gke-gcloud-auth-plugin", &["--account=a@example.org"]),
                "/custom/gcloud",
                "gke-gcloud-auth-plugin",
            ),
            (
                cloud(
                    "kubelogin",
                    &["get-token", "-l", "azurecli", "--tenant-id=example.org"],
                ),
                "/custom/az",
                "/tools/kubelogin",
            ),
        ] {
            let login = configured_login(&file, "prod", &config).unwrap().unwrap();
            assert!(login.offer().command.contains(sdk));
            let session = login.connection_profile().await.unwrap();
            session.apply(&mut file, "prod").unwrap();
            let exec = file.auth_infos[0]
                .auth_info
                .as_ref()
                .unwrap()
                .exec
                .as_ref()
                .unwrap();
            assert_eq!(exec.command.as_deref(), Some(plugin));
            let path = exec
                .env
                .as_ref()
                .unwrap()
                .iter()
                .find(|var| var.get("name").is_some_and(|name| name == "PATH"))
                .and_then(|var| var.get("value"))
                .unwrap();
            assert_eq!(
                std::env::split_paths(path).next().unwrap(),
                std::path::Path::new("/custom")
            );
        }
    }

    /// The CLI, auth plug-in and subsequent renewals must use the same identity.
    #[tokio::test]
    async fn a_cloud_login_follows_the_selected_identity_until_disconnected() {
        for (file, identity) in [
            (gke(), "ops@example.org"),
            (cloud("kubelogin", &["get-token", "-l", "azurecli"]), TENANT),
            (
                cloud("aws", &["eks", "get-token", "--profile=work"]),
                "work",
            ),
        ] {
            let mut config = AppConfig::default();
            let account = account_for(&file, "prod").unwrap();
            config
                .last_cloud_logins
                .insert(account.key, identity.into());
            let login = configured_login(&file, "prod", &config).unwrap().unwrap();
            let offer = login.offer();
            assert_eq!(offer.target.identity.as_deref(), Some(identity));
            let session = login
                .select(&offer.target)
                .unwrap()
                .connection_profile()
                .await
                .expect("a signed-in session");
            let mut direct = file.clone();
            session.apply(&mut direct, "prod").unwrap();
            assert_eq!(
                for_context(&direct, "prod")
                    .unwrap()
                    .unwrap()
                    .0
                    .identity
                    .as_deref(),
                Some(identity)
            );
            let mut rebound = file.clone();
            rebound.clusters[0].cluster.as_mut().unwrap().server =
                Some("https://next.example.org".into());
            assert!(!session.matches(&rebound, "prod"));
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("config");
            std::fs::write(&path, serde_json::to_string(&file).unwrap()).unwrap();
            let manager = K8sClientManager::new();
            manager
                .load_kubeconfig_from_path(path.clone())
                .await
                .unwrap();
            let prepared_target = manager.cli_target_for_login("prod", Some(&session)).await;
            match offer.target.provider {
                Google => {
                    let pinned =
                        Kubeconfig::read_from(prepared_target.unwrap().kubeconfig).unwrap();
                    assert_eq!(
                        for_context(&pinned, "prod")
                            .unwrap()
                            .unwrap()
                            .0
                            .identity
                            .as_deref(),
                        Some(identity)
                    );
                }
                Azure => assert_eq!(
                    prepared_target.unwrap().azure_tenant.as_deref(),
                    Some(identity)
                ),
                AwsSso => assert_eq!(
                    prepared_target.unwrap().aws_profile.as_deref(),
                    Some(identity)
                ),
                GoogleAdc => unreachable!(),
            }
            manager.use_cloud_session("prod", session);
            let (renewed, mode) = manager.renewal_config("prod").await.unwrap();
            assert!(mode.selected_cli() && !mode.is_seen());
            assert_eq!(
                for_context(&renewed, "prod")
                    .unwrap()
                    .unwrap()
                    .0
                    .identity
                    .as_deref(),
                Some(identity)
            );
            std::fs::write(&path, serde_json::to_string(&rebound).unwrap()).unwrap();
            manager.load_kubeconfig_from_path(path).await.unwrap();
            assert!(manager.renewal_config("prod").await.is_err());
            assert!(manager.cli_target("prod").await.is_err());
            manager.disconnect("prod");
            assert!(manager.cli_target("prod").await.is_ok());
        }
    }

    /// A valid cached account can be the very one the reader wants to replace.
    #[cfg(unix)]
    #[tokio::test]
    async fn a_cloud_login_for_another_account_waits_for_the_previous_one_to_change() {
        use std::os::unix::fs::PermissionsExt;
        let file = gke();
        let mut config = AppConfig::default();
        let previous = "before@example.org";
        config
            .last_cloud_logins
            .insert(account_for(&file, "prod").unwrap().key, previous.into());
        let login = configured_login(&file, "prod", &config).unwrap().unwrap();
        let other = login.choose_account().unwrap();
        let mut selected = login.select(&other).unwrap();
        let dir = tempfile::tempdir().unwrap();
        let cli = dir.path().join("gcloud");
        std::fs::write(
            &cli,
            r#"#!/bin/sh
case "$*" in
    "config get-value account "*) cat "$0.active" ;;
    "auth print-access-token "*) printf ok ;;
    *) exit 1 ;;
esac
"#,
        )
        .unwrap();
        std::fs::set_permissions(&cli, std::fs::Permissions::from_mode(0o700)).unwrap();
        selected.program = Some(cli.to_string_lossy().into_owned());
        std::fs::write(cli.with_extension("active"), previous).unwrap();
        assert_eq!(
            selected.check().await,
            super::super::CloudLoginCheck::Waiting
        );
        std::fs::write(cli.with_extension("active"), "next@example.org").unwrap();
        assert_eq!(selected.check().await, super::super::CloudLoginCheck::Ready);
        let session = selected.connection_profile().await.unwrap();
        let mut prepared = file.clone();
        session.apply(&mut prepared, "prod").unwrap();
        assert_eq!(
            for_context(&prepared, "prod")
                .unwrap()
                .unwrap()
                .0
                .identity
                .as_deref(),
            Some("next@example.org")
        );
    }

    /// Impersonation precludes remembering the user, not selecting their actual AWS profile.
    #[test]
    fn a_cloud_login_with_impersonation_can_choose_a_profile_without_saving_it() {
        let mut file = cloud("aws", &["eks", "get-token", "--cluster-name", "shop"]);
        file.auth_infos[0].auth_info.as_mut().unwrap().impersonate = Some("reader".into());
        assert!(account_for(&file, "prod").is_none());
        let login = configured_login(&file, "prod", &AppConfig::default())
            .unwrap()
            .unwrap();
        assert!(login.can_choose_profile);
        assert!(!login.remembered);
    }

    /// The SSO browser flow opens a profile, but only the EKS plugin can
    /// prove it works. Keep it through renewal without editing kubeconfig.
    #[cfg(unix)]
    #[tokio::test]
    async fn the_local_sso_profile_follows_the_session_and_cannot_cross_contexts() {
        use std::os::unix::fs::PermissionsExt;
        let file = cloud("aws", &["eks", "get-token", "--cluster-name", "shop"]);
        let dir = tempfile::tempdir().unwrap();
        let binary = dir.path().join("aws");
        std::fs::write(
            &binary,
            r#"#!/bin/sh
case "$*" in
    'configure list-profiles') printf '%s\n' team dev team --bad 'x y' ;;
    'sso login --profile team') exit 0 ;;
    *) exit 1 ;;
esac
"#,
        )
        .unwrap();
        std::fs::set_permissions(&binary, std::fs::Permissions::from_mode(0o700)).unwrap();
        let config = AppConfig::default();
        let mut login = configured_login(&file, "prod", &config).unwrap().unwrap();
        login.program = Some(binary.to_string_lossy().into_owned());
        login.list_profiles().await.unwrap();
        let offer = login.offer();
        assert_eq!(
            offer
                .aws_profiles
                .iter()
                .map(|p| p.name.as_str())
                .collect::<Vec<_>>(),
            ["dev", "team"]
        );
        assert!(offer.target.identity.is_none());
        assert!(offer.command.is_empty());
        let mut other = offer.target.clone();
        other.identity = Some("unlisted".into());
        assert!(configured_login(&file, "prod", &config)
            .unwrap()
            .unwrap()
            .select(&other)
            .is_none());
        other.identity = Some("team".into());
        let selected = login.select(&other).unwrap();
        assert_eq!(selected.target.command(), offer.aws_profiles[1].command);
        assert!(selected.run().await.is_ok());
        let profile = selected.connection_profile().await.expect("signed in");
        let mut prepared = file.clone();
        profile.apply(&mut prepared, "prod").unwrap();
        let binding = account_for(&prepared, "prod").unwrap();
        assert_eq!(
            binding
                .confirmed(&signed_in_as("developer"))
                .await
                .as_deref(),
            Some("team")
        );
        assert!(binding.confirmed(&signed_in_as("")).await.is_none());
        assert!(!profile.matches(&file, "other"));
        assert!(!profile.matches(&prepared, "prod"));
        let manager = K8sClientManager::new();
        let path = dir.path().join("cluster.yaml");
        std::fs::write(&path, serde_json::to_string(&file).unwrap()).unwrap();
        manager.load_kubeconfig_from_path(path).await.unwrap();
        manager.use_cloud_session("prod", profile);
        assert_eq!(
            manager
                .cli_target("prod")
                .await
                .unwrap()
                .aws_profile
                .as_deref(),
            Some("team")
        );
        assert!(manager
            .cli_target("other")
            .await
            .unwrap()
            .aws_profile
            .is_none());
        let (renewal, mode) = manager.renewal_config("prod").await.unwrap();
        assert!(mode.selected_cli() && !mode.is_seen());
        assert_eq!(
            account_for(&renewal, "prod").unwrap().identity.as_deref(),
            Some("team")
        );
        manager.disconnect("prod");
        assert!(manager
            .cli_target("prod")
            .await
            .unwrap()
            .aws_profile
            .is_none());
        assert!(
            account_for(&manager.renewal_config("prod").await.unwrap().0, "prod")
                .unwrap()
                .identity
                .is_none()
        );
    }

    /// Dropping an explicit setting must leave the last known working choice
    /// available only for the cluster that accepted it.
    #[tokio::test]
    async fn eks_and_aks_offer_their_own_last_sign_in_after_restart() {
        let aws = cloud("aws", &["eks", "get-token", "--cluster-name", "shop"]);
        let azure = cloud("kubelogin", &["get-token", "-l", "azurecli"]);
        let manager = K8sClientManager::new();
        let client = signed_in_as("member");
        manager.install("prod", client.clone(), None);
        let mut config = AppConfig::default();
        for (file, value) in [(&aws, "platform"), (&azure, TENANT)] {
            account_for(file, "prod").expect("cloud binding").save(
                &mut config,
                &manager,
                &client,
                value.into(),
            );
        }
        let restored: AppConfig = toml::from_str(&toml::to_string(&config).unwrap()).unwrap();
        let plan = |file: &Kubeconfig| configured_login(file, "prod", &restored).unwrap().unwrap();
        assert_eq!(
            plan(&aws).offer().command,
            "aws sso login --profile platform"
        );
        let offer = plan(&azure).offer();
        assert_eq!(
            offer.command,
            format!("az login --output none --tenant {TENANT}")
        );
        assert_eq!(
            offer.choose_account_command.as_deref(),
            Some("az login --output none")
        );
        assert_eq!(plan(&gke()).target.identity, None);
        let pinned = cloud("aws", &["eks", "get-token", "--profile=engineering"]);
        assert_eq!(
            plan(&pinned).target.identity.as_deref(),
            Some("engineering")
        );
        assert!(plan(&pinned).select(&plan(&aws).target).is_none());
        let pinned = cloud(
            "kubelogin",
            &["get-token", "-l", "azurecli", "--tenant-id=example.org"],
        );
        assert_eq!(
            plan(&pinned).target.identity.as_deref(),
            Some("example.org")
        );
        assert!(plan(&pinned).choose_account().is_none());
        assert_eq!(
            configured_login(&azure, "other", &restored)
                .unwrap()
                .unwrap()
                .target
                .identity,
            None
        );
    }

    fn signed_in_as(email: &'static str) -> Arc<Client> {
        let service = tower::service_fn(move |request: http::Request<Body>| async move {
            assert_eq!(request.method(), http::Method::POST);
            assert_eq!(
                request.uri().path(),
                "/apis/authentication.k8s.io/v1/selfsubjectreviews"
            );
            let body = if email.is_empty() {
                json!({"kind":"Status", "status":"Failure", "code":403, "message":"Forbidden", "reason":"Forbidden"})
            } else {
                json!({"kind":"SelfSubjectReview","apiVersion":"authentication.k8s.io/v1",
                    "status":{"userInfo":{"username":email,"extra":{"private":["do-not-keep"]}}}})
            };
            Ok::<_, std::convert::Infallible>(
                http::Response::builder()
                    .status(if email.is_empty() { 403 } else { 201 })
                    .body(Body::from(body.to_string().into_bytes()))
                    .unwrap(),
            )
        });
        Arc::new(Client::new(service, "default"))
    }

    #[tokio::test]
    async fn a_confirmed_account_survives_restart_but_not_a_rebound_context() {
        let mut file = gke();
        let mut config = AppConfig::default();
        let manager = K8sClientManager::new();
        let current = signed_in_as("ops@example.org");
        let old = signed_in_as("old@example.org");
        manager.install("prod", old.clone(), None);
        account_for(&file, "prod").unwrap().save(
            &mut config,
            &manager,
            &old,
            confirmed_user(&old).await.unwrap(),
        );
        assert_eq!(
            account_for(&file, "prod")
                .unwrap()
                .saved(&config)
                .as_deref(),
            Some("old@example.org")
        );
        manager.install("prod", current.clone(), None);
        for client in [&current, &old] {
            let email = confirmed_user(client).await.unwrap();
            account_for(&file, "prod")
                .unwrap()
                .save(&mut config, &manager, client, email);
        }
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config.toml");
        let saved = toml::to_string(&config).unwrap();
        assert!(!saved.contains("do-not-keep") && !saved.contains("old@example.org"));
        crate::config::private_file::write(&path, saved.as_bytes()).unwrap();
        let restored = AppConfig::load_from(&path).unwrap();
        let previous: AppConfig =
            toml::from_str(&saved.replace("last_cloud_logins", "last_gke_accounts")).unwrap();
        assert_eq!(previous.last_cloud_logins, restored.last_cloud_logins);
        let plan =
            |file: &Kubeconfig, name| configured_login(file, name, &restored).unwrap().unwrap();
        let offer = plan(&file, "prod").offer();
        assert_eq!(offer.target.identity.as_deref(), Some("ops@example.org"));
        assert!(offer.command.contains("ops@example.org"));
        assert_eq!(plan(&file, "other").target.identity, None);
        let mut selection = offer.target;
        selection.identity = Some("unrelated@example.org".into());
        assert!(plan(&file, "prod").select(&selection).is_none());
        selection.identity = None;
        let chosen = plan(&file, "prod").select(&selection).unwrap();
        assert_eq!(
            chosen.target.command(),
            offer.choose_account_command.unwrap()
        );
        assert!(!chosen.target.command().contains('@'));
        file.clusters[0].cluster.as_mut().unwrap().server =
            Some("https://other.example.org".into());
        assert_eq!(plan(&file, "prod").target.identity, None);
    }

    #[tokio::test]
    async fn no_account_from_a_denial_or_non_personal_identity() {
        for id in [
            "",
            "system:anonymous",
            "robot@project.iam.gserviceaccount.com",
            "ops@example.org --flag",
            "a@b@c.dev",
            "name@-invalid.example.org",
            "name..name@example.org",
        ] {
            assert!(account_for(&gke(), "prod")
                .unwrap()
                .confirmed(&signed_in_as(id))
                .await
                .is_none());
        }
    }

    #[test]
    fn explicit_credentials_and_impersonation_never_consult_the_previous_user() {
        let mut file = gke();
        let account = account_for(&file, "prod").unwrap();
        let mut config = AppConfig::default();
        config
            .last_cloud_logins
            .insert(account.key, "old@example.org".into());
        file.auth_infos[0].auth_info.as_mut().unwrap().impersonate =
            Some("alias@example.org".into());
        assert!(account_for(&file, "prod").is_none());
        let auth = file.auth_infos[0].auth_info.as_mut().unwrap();
        auth.impersonate = None;
        auth.exec.as_mut().unwrap().args = Some(vec!["--account=pinned@example.org".into()]);
        let login = configured_login(&file, "prod", &config).unwrap().unwrap();
        assert_eq!(login.target.identity.as_deref(), Some("pinned@example.org"));
        assert!(login.choose_account().is_none());
        let mut without = login.target.clone();
        without.identity = None;
        assert!(login.select(&without).is_none());
    }
}
