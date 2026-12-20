//! Authentication module
//!
//! Native providers for the clouds whose token endpoints this app talks to
//! directly: OIDC, GCP GKE and Azure AKS.
//!
//! Everything else — EKS included — authenticates through the kubeconfig
//! `exec` block, the same credential plugin `kubectl` runs. See
//! `interactive` for that path, and Settings -> Diagnostics for what it
//! reports when a plugin is missing.

mod azure_aks;
pub mod cloud_login;
mod gcp_gke;
mod interactive;

pub(crate) use interactive::{
    for_the_log, kubectl_command, oidc_expiry, oidc_token_usable, prepare_for_login,
};
pub(crate) use interactive::{NativeSession, PromptText};
mod kubeconfig_tokens;
mod oidc;
pub mod renew;

pub use azure_aks::{is_aks_exec_command, parse_aks_exec_args, AksClusterInfo, AzureAksAuth};
pub use gcp_gke::{is_gke_exec_command, GcpGkeAuth};
pub use interactive::{prepare_kubeconfig_for_context, AuthMode, PreparedContext};
pub use oidc::OidcAuth;

use serde::{Deserialize, Serialize};

pub(crate) const MAX_EXEC_OUTPUT: usize = 1024 * 1024;

pub(crate) fn with_sign_in_settings<T>(
    read: impl FnOnce(&crate::config::AppConfig) -> crate::error::Result<T>,
) -> crate::error::Result<T> {
    // A parse error can quote a line containing credentials. Keep errors
    // from the sign-in itself distinct from the settings read.
    crate::commands::settings::with_locked_config(|config| Ok(read(config))).map_err(|_| {
        crate::error::Error::Auth(crate::error::AuthError::NeedsPerson(
            "Could not read the cloud sign-in settings. Check the settings file and retry.".into(),
        ))
    })?
}

/// Authentication result with token and expiry.
///
/// Note: `Debug` is implemented manually so the access and refresh
/// tokens never leak into logs / panic messages / `dbg!()`. Serde
/// still round-trips the full struct because that's intentional —
/// callers explicitly reach for serialization.
#[derive(Clone, Serialize, Deserialize)]
pub struct AuthResult {
    /// Access token or credential
    pub token: String,

    /// Token expiry timestamp (if known)
    pub expires_at: Option<chrono::DateTime<chrono::Utc>>,

    /// Refresh token (for OIDC)
    pub refresh_token: Option<String>,

    /// Token type (Bearer, etc.)
    pub token_type: String,
}

impl std::fmt::Debug for AuthResult {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("AuthResult")
            .field("token", &"<redacted>")
            .field("expires_at", &self.expires_at)
            .field(
                "refresh_token",
                &self.refresh_token.as_ref().map(|_| "<redacted>"),
            )
            .field("token_type", &self.token_type)
            .finish()
    }
}

/// Trait for authentication providers
#[async_trait::async_trait]
pub trait AuthProvider: Send + Sync {
    /// Get authentication token/credentials
    async fn authenticate(&self) -> crate::error::Result<AuthResult>;

    /// Refresh authentication if supported
    async fn refresh(&self, auth: &AuthResult) -> crate::error::Result<AuthResult>;

    /// Check if refresh is supported
    fn supports_refresh(&self) -> bool;

    /// Get provider name
    fn name(&self) -> &'static str;
}
