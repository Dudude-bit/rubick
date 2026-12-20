//! Interactive authentication helpers for exec and OIDC flows.
//!
//! Public surface: `prepare_kubeconfig_for_context` — the rest is
//! split by flow into `cloud` (native GKE/AKS), `exec` (kubectl
//! exec credential plugins), and `oidc` (kubeconfig auth-provider
//! `oidc`). Shared exec-credential types live in `cred`.

mod cloud;
pub(crate) use cloud::NativeSession;
mod cred;
pub(crate) use cred::PromptText;
mod exec;
pub(crate) use exec::kubectl_command;
/// The silent flow's own ceiling, read by the renewal schedule's test: an
/// attempt that can outlive the credentials it renews is not a renewal, and
/// that is a relation between two constants nothing else states.
#[cfg(test)]
pub(crate) use exec::SILENT_FLOW_TIMEOUT_SECS;

/// What any text becomes before it is written to a file that outlives the
/// run. One door, because the two callers — a credential plugin's stdout and
/// a `config.toml` that would not parse — carry different secrets and the
/// same rule: `rubick.log` is pasted into issues.
#[must_use]
pub(crate) fn for_the_log(text: &str) -> String {
    cred::without_credentials(text)
}
mod oidc;
pub(crate) use oidc::{expiry_of as oidc_expiry, still_usable as oidc_token_usable};

use crate::error::{AuthError, Error, Result};
use crate::state::AppState;
use kube::config::{AuthInfo, ExecAuthCluster, Kubeconfig};
use secrecy::SecretString;

use cred::ExecCredentialStatus;

fn oidc_args(args: &[String]) -> bool {
    args.iter().any(|arg| arg.starts_with("--oidc-"))
}

/// Whether this sign-in may put anything on the reader's screen.
///
/// `Interactive` is somebody waiting for a cluster, where a browser tab and a
/// thirty-minute ceiling are fair. `Silent` is the background renewal, where
/// nothing was asked for and the window is likely showing another cluster: a
/// plugin needing a person fails there, and `Renewal::NeedsYou` says so.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AuthMode {
    Interactive(u64),
    Silent,
    InteractiveCli(u64),
    SilentCli,
}

impl AuthMode {
    /// Whether an event of this flow's may be sent to the frontend.
    pub(crate) fn is_seen(self) -> bool {
        self.generation().is_some()
    }

    pub(crate) fn generation(self) -> Option<u64> {
        match self {
            Self::Interactive(generation) | Self::InteractiveCli(generation) => Some(generation),
            Self::Silent | Self::SilentCli => None,
        }
    }

    pub(crate) fn selected_cli(self) -> bool {
        matches!(self, Self::InteractiveCli(_) | Self::SilentCli)
    }
}

/// A prepared kubeconfig, and the one fact about it that expires.
///
/// `apply_exec_credentials` strips the `exec` block that could renew it, so
/// the plugin's expiry timestamp is the only thing in the process that knows
/// the session has a deadline. It is carried out so a surface can say *when*,
/// and so `auth::renew` has a moment to run the plugin again before.
pub struct PreparedContext {
    pub(crate) browser_oidc: bool,
    pub(crate) oidc: Option<crate::client::watch::OidcStamp>,
    pub kubeconfig: Kubeconfig,
    pub(crate) native: Option<NativeSession>,
    /// `None` where the plugin named no deadline, which many do not.
    pub expires_at: Option<chrono::DateTime<chrono::Utc>>,
}

/// Prepare kubeconfig for a context, handling exec auth if needed.
///
/// # Errors
///
/// Returns an error if the context cannot be resolved, exec
/// authentication fails, or kubeconfig processing fails.
pub async fn prepare_kubeconfig_for_context(
    state: &AppState,
    kubeconfig: Kubeconfig,
    context_name: &str,
    mode: AuthMode,
) -> Result<PreparedContext> {
    let requested = NativeSession::requested(
        &kubeconfig,
        context_name,
        mode,
        crate::config::AppConfig::load,
    )?;
    prepare_for_login(state, kubeconfig, context_name, mode, requested).await
}

pub(crate) async fn prepare_for_login(
    state: &AppState,
    mut kubeconfig: Kubeconfig,
    context_name: &str,
    mode: AuthMode,
    requested: Option<NativeSession>,
) -> Result<PreparedContext> {
    let (user_name, cluster_name) = resolve_context(&kubeconfig, context_name)?;

    // First, get the exec config and check if we need cluster info
    let (exec_config, needs_cluster_info) = {
        let auth_info = find_auth_info_mut(&mut kubeconfig, &user_name)?;
        if let Some(exec) = auth_info.exec.clone() {
            (Some(exec.clone()), exec.provide_cluster_info)
        } else {
            (None, false)
        }
    };

    // Now resolve cluster info if needed (kubeconfig is no longer mutably borrowed)
    let exec_cluster = if needs_cluster_info {
        resolve_exec_cluster(&kubeconfig, &cluster_name)?
    } else {
        None
    };

    let previous = if mode == AuthMode::Silent && exec_config.is_some() {
        let source = crate::client::watch::entry(&kubeconfig, context_name)?;
        state.client_manager.native_session(context_name, source)?
    } else {
        requested
    };

    // Get auth_info again for modification
    let auth_info = find_auth_info_mut(&mut kubeconfig, &user_name)?;

    if let Some(exec_config) = exec_config {
        let (expires_at, native) = exec::run_exec_auth(
            state,
            context_name,
            &exec_config,
            exec_cluster,
            mode,
            previous,
            auth_info,
        )
        .await?;
        auth_info.exec = None;
        auth_info.auth_provider = None;
        return Ok(PreparedContext {
            browser_oidc: false,
            oidc: None,
            kubeconfig,
            expires_at,
            native,
        });
    }

    if let Some(provider) = auth_info.auth_provider.clone() {
        if provider.name == "oidc" {
            let (oidc_result, browser_oidc) =
                oidc::run_oidc_login(state, context_name, &user_name, &provider, mode).await?;
            let oidc = crate::client::watch::OidcStamp::issued(&provider, &oidc_result);
            let expires_at = apply_oidc_result(auth_info, oidc_result)?;
            return Ok(PreparedContext {
                browser_oidc,
                oidc: Some(oidc),
                kubeconfig,
                expires_at,
                native: None,
            });
        }
    }

    Ok(PreparedContext {
        browser_oidc: false,
        oidc: None,
        kubeconfig,
        expires_at: None,
        native: None,
    })
}

pub(super) fn resolve_context(
    kubeconfig: &Kubeconfig,
    context_name: &str,
) -> Result<(String, String)> {
    let context = kubeconfig
        .contexts
        .iter()
        .find(|ctx| ctx.name == context_name)
        .and_then(|ctx| ctx.context.as_ref())
        .ok_or_else(|| Error::Config(format!("Context {context_name} not found")))?;

    let user = context
        .user
        .clone()
        .ok_or_else(|| Error::Config(format!("Context {context_name} has no user")))?;
    Ok((user, context.cluster.clone()))
}

pub(super) fn azure_tenant(file: &Kubeconfig, context: &str) -> Option<String> {
    use secrecy::ExposeSecret;
    let (user, _) = resolve_context(file, context).ok()?;
    let token = file
        .auth_infos
        .iter()
        .find(|info| info.name == user)?
        .auth_info
        .as_ref()?
        .token
        .as_ref()?;
    let claims = cred::jwt_claims(token.expose_secret()).ok()?;
    if claims.get("idtyp").and_then(serde_json::Value::as_str) == Some("app") {
        return None;
    }
    Some(claims.get("tid")?.as_str()?.to_owned())
}

fn find_auth_info_mut<'a>(
    kubeconfig: &'a mut Kubeconfig,
    user_name: &str,
) -> Result<&'a mut AuthInfo> {
    let auth_info = kubeconfig
        .auth_infos
        .iter_mut()
        .find(|info| info.name == user_name)
        .ok_or_else(|| Error::Config(format!("Auth info {user_name} not found")))?;

    Ok(auth_info.auth_info.get_or_insert_with(AuthInfo::default))
}

fn resolve_exec_cluster(
    kubeconfig: &Kubeconfig,
    cluster_name: &str,
) -> Result<Option<ExecAuthCluster>> {
    let cluster = kubeconfig
        .clusters
        .iter()
        .find(|cluster| cluster.name == cluster_name)
        .and_then(|cluster| cluster.cluster.as_ref())
        .ok_or_else(|| Error::Config(format!("Cluster {cluster_name} not found")))?;

    let exec_cluster = ExecAuthCluster::try_from(cluster)
        .map_err(|e| Error::Config(format!("Failed to load cluster info: {e}")))?;
    Ok(Some(exec_cluster))
}

/// Apply what the kubeconfig's own `oidc` provider produced.
///
/// Its own function so the wiring is testable: the branch used to assign
/// `auth_info.token` itself, which meant a token a console had damaged was
/// refused on the exec path and sent on this one, and the deadline the
/// provider had just handed over was dropped on the floor.
fn apply_oidc_result(
    auth_info: &mut AuthInfo,
    result: crate::auth::AuthResult,
) -> Result<Option<chrono::DateTime<chrono::Utc>>> {
    let named = result.expires_at;
    // What the token itself says, and failing that what the provider said:
    // `expires_in` dates the access token, and the bearer is the id_token.
    let carried = apply_bearer_token(auth_info, result.token, "oidc auth provider")?;
    auth_info.auth_provider = None;
    Ok(carried.or(named))
}

/// The one place a credential becomes the one the client will send — both the
/// exec plugin and the kubeconfig's `oidc` provider, or one is validated and
/// the other taken on trust. Hands back the deadline the token carries.
fn apply_bearer_token(
    auth_info: &mut AuthInfo,
    mut token: String,
    source: &str,
) -> Result<Option<chrono::DateTime<chrono::Utc>>> {
    match cred::mend_bearer_token(&mut token) {
        // The length only — a token is a credential and does not go in a log.
        cred::TokenShape::Intact => tracing::info!(
            "Applied a {} character token from the {source}, intact.",
            token.len()
        ),
        cred::TokenShape::Mended { removed } => tracing::warn!(
            "The {source}'s token carried {removed} whitespace characters the \
             console that drew it put there. Removed."
        ),
        cred::TokenShape::Unusable { first_bad } => {
            return Err(Error::Auth(AuthError::Kubeconfig(format!(
                "The {source}'s token contains {first_bad:?}, which no HTTP header \
                 can carry, so the cluster would refuse it without saying why. The \
                 terminal it ran under corrupted its output; this is not a rejected \
                 login."
            ))));
        }
        cred::TokenShape::Empty => {
            return Err(Error::Auth(AuthError::Kubeconfig(format!(
                "The {source} returned a token that is entirely whitespace. Sending \
                 it would reach the cluster as no credential at all."
            ))));
        }
    }

    // Whitespace is only the damage that stops the JSON parsing. A console
    // wraps a line it cannot fit and hands back what it drew, so a token can
    // come back longer than it went out and still be whitespace-free and
    // ASCII-graphic. Read as a JWT, it says so.
    let deadline = match cred::read_jwt(&token) {
        cred::TokenReading::Damaged { why } => {
            return Err(Error::Auth(AuthError::Kubeconfig(format!(
                "The {source} returned a token that begins as a JWT and then {why}. \
                 The terminal it ran under damaged its output; the cluster would \
                 refuse this without saying why, and this is not a rejected login."
            ))));
        }
        cred::TokenReading::Jwt {
            expires_at: Some(at),
        } if at <= chrono::Utc::now() => {
            return Err(Error::Auth(AuthError::Kubeconfig(format!(
                "The {source} returned a token that expired at {at}. The cluster \
                 would refuse it as an unauthenticated request."
            ))));
        }
        cred::TokenReading::Jwt { expires_at } => expires_at,
        cred::TokenReading::Opaque => None,
    };

    auth_info.token = Some(SecretString::from(token));
    Ok(deadline)
}

/// Applies what the plugin returned, and hands back the deadline it named.
fn apply_exec_credentials(
    auth_info: &mut AuthInfo,
    status: ExecCredentialStatus,
) -> Result<Option<chrono::DateTime<chrono::Utc>>> {
    use base64::Engine;

    let plugin_deadline = status
        .expiration_timestamp
        .and_then(|stamp| chrono::DateTime::parse_from_rfc3339(&stamp).ok())
        .map(|stamp| stamp.with_timezone(&chrono::Utc));
    if let Some(at) = plugin_deadline.filter(|at| *at <= chrono::Utc::now()) {
        return Err(Error::Auth(AuthError::Kubeconfig(format!(
            "The credential plugin returned credentials that expired at {at}."
        ))));
    }

    // A plugin that names no deadline may still be carrying one inside the
    // token. Reading it there is the difference between the app knowing when
    // the session ends and guessing that it does not.
    let jwt_deadline = match status.token {
        Some(token) => apply_bearer_token(auth_info, token, "credential plugin")?,
        None => None,
    };
    // A plugin hands back PEM, but the fields it lands in are kubeconfig
    // fields, and kube reads those through a base64 decode. Storing the PEM
    // as-is leaves the decode to fail, and the failure is swallowed — the
    // client is then built with no certificate at all, and the server
    // answers the anonymous request with a denial that names no cause.
    if let Some(cert) = status.client_certificate_data {
        auth_info.client_certificate_data =
            Some(base64::engine::general_purpose::STANDARD.encode(cert));
    }
    if let Some(key) = status.client_key_data {
        auth_info.client_key_data = Some(SecretString::from(
            base64::engine::general_purpose::STANDARD.encode(key),
        ));
    }
    // A plugin that names no expiry, or names one this cannot parse, leaves
    // the deadline unknown — which is a different thing from "does not
    // expire", and is why the caller gets an `Option` rather than a guess.
    Ok(plugin_deadline.or(jwt_deadline))
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::Engine;
    use secrecy::ExposeSecret;

    const CERT: &str = "-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n";
    const KEY: &str = "-----BEGIN EC PRIVATE KEY-----\nMHcC\n-----END EC PRIVATE KEY-----\n";

    /// A plugin answers in PEM, and the kubeconfig fields this lands in are
    /// read through a base64 decode: kube swallows the failure and builds
    /// the client with no certificate at all, so the server refuses an
    /// anonymous request and names no cause. Would break if the PEM went
    /// into the fields as it came.
    #[test]
    fn a_plugins_pem_certificate_is_stored_the_way_kubeconfig_is_read() {
        let mut auth_info = AuthInfo::default();
        apply_exec_credentials(
            &mut auth_info,
            ExecCredentialStatus {
                expiration_timestamp: None,
                token: None,
                client_certificate_data: Some(CERT.to_string()),
                client_key_data: Some(KEY.to_string()),
            },
        )
        .expect("a certificate is not a token and has nothing to mend");

        let decoded = |field: &str| {
            base64::engine::general_purpose::STANDARD
                .decode(field)
                .expect("a kubeconfig field is base64")
        };
        let cert = auth_info
            .client_certificate_data
            .as_deref()
            .expect("the certificate");
        assert_eq!(decoded(cert), CERT.as_bytes());
        let key = auth_info.client_key_data.as_ref().expect("the key");
        assert_eq!(decoded(key.expose_secret()), KEY.as_bytes());
    }

    fn live_jwt() -> String {
        let exp = (chrono::Utc::now() + chrono::Duration::hours(1)).timestamp();
        let b64 = |raw: &[u8]| base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(raw);
        format!(
            "{}.{}.{}",
            b64(br#"{"alg":"RS256","typ":"JWT"}"#),
            b64(format!(r#"{{"sub":"a@b.c","exp":{exp}}}"#).as_bytes()),
            b64(&[7u8; 256])
        )
    }

    /// Both ways a credential reaches the client go through one door. The
    /// kubeconfig's own `oidc` provider used to assign `auth_info.token`
    /// itself, so a token a console had damaged was refused on the exec path
    /// and sent on this one — the same credential judged two ways. Would
    /// break if either caller stopped going through `apply_bearer_token`.
    #[test]
    fn the_oidc_provider_and_a_plugin_are_held_to_the_same_reading() {
        // A console that drew the token twice: three segments still, the
        // header still a header, and a payload that no longer decodes.
        let whole = live_jwt();
        let mut parts = whole.split('.');
        let (header, payload, signature) = (
            parts.next().expect("header"),
            parts.next().expect("payload"),
            parts.next().expect("signature"),
        );
        let damaged = format!("{header}.{payload}{}.{signature}", &payload[..24]);

        let mut from_plugin = AuthInfo::default();
        let plugin = apply_exec_credentials(&mut from_plugin, token_status(&damaged))
            .expect_err("a plugin's damaged token is refused");

        let mut from_provider = AuthInfo::default();
        let provider = apply_oidc_result(
            &mut from_provider,
            crate::auth::AuthResult {
                token: damaged,
                expires_at: None,
                refresh_token: None,
                token_type: "Bearer".to_string(),
            },
        )
        .expect_err("and so is the provider's");

        assert!(from_plugin.token.is_none() && from_provider.token.is_none());
        assert!(
            plugin.to_string().contains("begins as a JWT")
                && provider.to_string().contains("begins as a JWT"),
            "both name the same damage: {plugin} / {provider}"
        );
    }

    /// A token that says when it stops working hands that back, whichever
    /// door it came through. Before this, an OIDC user's session had no
    /// deadline at all and the app could only find out by failing.
    #[test]
    fn a_token_that_names_its_own_expiry_carries_the_deadline_out() {
        let mut auth_info = AuthInfo::default();
        let deadline = apply_bearer_token(&mut auth_info, live_jwt(), "oidc auth provider")
            .expect("a live token is applied");

        let left =
            (deadline.expect("the deadline the token names") - chrono::Utc::now()).num_seconds();
        assert!((3500..=3600).contains(&left), "{left}s left");
    }

    /// Okta's `id_token` lives an hour beside an access token good for eight,
    /// and `expires_in` is the access token's. Dated by it, the renewal was
    /// planned hours after the cluster had begun refusing the bearer.
    #[test]
    fn an_oidc_sign_in_is_dated_by_the_token_it_sends_not_by_expires_in() {
        let result = |token: &str| crate::auth::AuthResult {
            token: token.to_string(),
            expires_at: Some(chrono::Utc::now() + chrono::Duration::hours(8)),
            refresh_token: None,
            token_type: "Bearer".to_string(),
        };
        let left = |token: &str| {
            let deadline = apply_oidc_result(&mut AuthInfo::default(), result(token))
                .expect("applied")
                .expect("dated");
            (deadline - chrono::Utc::now()).num_seconds()
        };

        assert!((3500..=3600).contains(&left(&live_jwt())), "the id_token's");
        let opaque = left("ya29.opaque-access-token");
        assert!((28_700..=28_800).contains(&opaque), "{opaque}s left");
    }

    fn token_status(token: &str) -> ExecCredentialStatus {
        ExecCredentialStatus {
            expiration_timestamp: None,
            token: Some(token.to_string()),
            client_certificate_data: None,
            client_key_data: None,
        }
    }

    /// A console pads a wrapped row, and a space is ordinary data inside a
    /// JSON string — so the credential parses and the API server answers
    /// `Unauthorized` naming nothing (#106). Would break if the token reached
    /// `AuthInfo` with the console's spaces still in it.
    #[test]
    fn a_token_a_console_padded_is_stored_without_the_padding() {
        let mut auth_info = AuthInfo::default();
        apply_exec_credentials(&mut auth_info, token_status("header.pay load.sig \nnature"))
            .expect("whitespace is not a reason to refuse, it is one to remove");

        assert_eq!(
            auth_info.token.as_ref().expect("the token").expose_secret(),
            "header.payload.signature"
        );
    }

    /// Damage no header can carry stops before the request, with the byte
    /// named. Would break if an unusable token were stored and left to the
    /// server to refuse.
    #[test]
    fn a_token_carrying_what_no_console_explains_is_refused_here() {
        let mut auth_info = AuthInfo::default();
        let err = apply_exec_credentials(&mut auth_info, token_status("header.pay\u{7f}load.sig"))
            .expect_err("a token that cannot be a bearer credential is not sent");

        assert!(auth_info.token.is_none(), "nothing half-applied");
        assert!(
            err.to_string().contains("\\u{7f}"),
            "the message names the character found: {err}"
        );
    }

    /// `<` and `:` are bytes an HTTP header carries and real plugins emit —
    /// Rancher's `<id>:<secret>` among them. Would break if the refusal
    /// widened back to a charset narrower than the transport.
    #[test]
    fn a_token_with_punctuation_the_transport_accepts_is_applied() {
        let mut auth_info = AuthInfo::default();
        apply_exec_credentials(&mut auth_info, token_status("kubeconfig-u-abc:x9f7q2"))
            .expect("a colon is not damage");

        assert_eq!(
            auth_info.token.as_ref().expect("the token").expose_secret(),
            "kubeconfig-u-abc:x9f7q2"
        );
    }
}
