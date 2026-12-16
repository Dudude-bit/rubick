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
    let Some(login) = auth.exec.as_ref().and_then(target) else {
        return Ok(None);
    };
    // Impersonation returns the assumed user. That address cannot be
    // offered to gcloud as the person who signed in.
    if login.provider == GoogleAdc
        || (login.provider == Google && login.identity.is_some())
        || auth.impersonate.is_some()
    {
        return Ok(Some((login, None)));
    }
    let account = file
        .clusters
        .iter()
        .find(|item| item.name == cluster)
        .and_then(|item| item.cluster.as_ref())
        .and_then(|api| {
            let binding = serde_json::to_vec(&(
                context,
                user,
                cluster,
                api.server.as_deref()?,
                &api.tls_server_name,
                &api.certificate_authority,
                &api.certificate_authority_data,
                &login.configuration,
                &login.project,
            ))
            .ok()?;
            // Keep the original key for GKE when upgrading an existing config.
            let mut digest = Sha256::new();
            match login.provider {
                AwsSso => digest.update(b"aws:"),
                Azure => digest.update(b"azure:"),
                Google => {}
                GoogleAdc => return None,
            }
            digest.update(binding);
            Some(Account {
                context: context.into(),
                key: format!("{:x}", digest.finalize()),
                provider: login.provider.clone(),
                identity: login.identity.clone(),
            })
        });
    Ok(Some((login, account)))
}

impl Account {
    fn valid(&self, value: &str) -> bool {
        match self.provider {
            Google => personal_email(value),
            AwsSso => hint(value),
            Azure => value.len() == 36 && uuid::Uuid::try_parse(value).is_ok_and(|id| !id.is_nil()),
            GoogleAdc => false,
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
        login.list_profiles().await;
        let offer = login.offer();
        assert_eq!(
            offer
                .aws_profiles
                .iter()
                .map(|p| p.name.as_str())
                .collect::<Vec<_>>(),
            ["default", "dev", "team"]
        );
        let mut other = offer.target.clone();
        other.identity = Some("unlisted".into());
        assert!(configured_login(&file, "prod", &config)
            .unwrap()
            .unwrap()
            .select(&other)
            .is_none());
        other.identity = Some("team".into());
        let selected = login.select(&other).unwrap();
        assert_eq!(selected.target.command(), offer.aws_profiles[2].command);
        assert!(selected.run().await.is_ok());
        let profile = selected.connection_profile().expect("signed in");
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
        manager.use_aws_profile("prod", profile);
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
        let renewal = manager.renewal_config("prod").await.unwrap();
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
            account_for(&manager.renewal_config("prod").await.unwrap(), "prod")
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
