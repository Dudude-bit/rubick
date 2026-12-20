//! GCP GKE native authentication provider
//!
//! Provides native authentication for Google Kubernetes Engine clusters
//! using the `gcp_auth` crate instead of relying on the `gcloud` CLI.

use super::{AuthProvider, AuthResult};
use crate::error::{AuthError, Error, Result};
use async_trait::async_trait;
use std::path::PathBuf;
use std::sync::Arc;

/// GCP GKE authentication provider
///
/// Uses `gcp_auth` to obtain access tokens through:
/// - Application Default Credentials (ADC)
/// - Service account JSON key file
/// - GCE metadata server (when running on GCP)
/// - User credentials from `gcloud auth application-default login`
pub struct GcpGkeAuth {
    session_provider: tokio::sync::OnceCell<Arc<dyn gcp_auth::TokenProvider>>,
    /// Optional path to service account JSON key file
    service_account_key_path: Option<PathBuf>,
    /// Scopes for the token (defaults to cloud-platform)
    scopes: Vec<String>,
}

impl GcpGkeAuth {
    /// Create a new GCP GKE auth provider
    ///
    /// # Arguments
    ///
    /// * `service_account_key_path` - Optional path to a service account JSON key file.
    ///   If not provided, uses Application Default Credentials.
    #[must_use]
    pub fn new(service_account_key_path: Option<PathBuf>) -> Self {
        Self {
            session_provider: tokio::sync::OnceCell::new(),
            service_account_key_path,
            scopes: vec!["https://www.googleapis.com/auth/cloud-platform".to_string()],
        }
    }

    pub(super) async fn authenticate_session(&self) -> Result<AuthResult> {
        let provider = self
            .session_provider
            .get_or_try_init(|| self.native_provider())
            .await?;
        self.authenticate_using(provider.as_ref()).await
    }

    pub(super) fn may_use_plugin(&self) -> bool {
        self.service_account_key_path.is_none() && self.session_provider.get().is_none()
    }

    // The SDK's last resort asks the active gcloud account every time.
    // Leave that choice to the original plugin at initial sign-in.
    async fn native_provider(&self) -> Result<Arc<dyn gcp_auth::TokenProvider>> {
        if self.service_account_key_path.is_some() {
            return self.create_auth_provider().await;
        }
        if let Some(account) = gcp_auth::CustomServiceAccount::from_env().map_err(|_| {
            Error::Auth(AuthError::NeedsPerson(
                "Cannot read the configured Google credentials. Check the key and reconnect."
                    .into(),
            ))
        })? {
            return Ok(Arc::new(account));
        }
        if let Ok(account) = gcp_auth::ConfigDefaultCredentials::new().await {
            return Ok(Arc::new(account));
        }
        let metadata = gcp_auth::MetadataServiceAccount::new().await.map_err(|_| {
            Error::Auth(AuthError::GcpAuth(
                "No native Google credentials available.".into(),
            ))
        })?;
        Ok(Arc::new(metadata))
    }

    async fn authenticate_using(
        &self,
        provider: &dyn gcp_auth::TokenProvider,
    ) -> Result<AuthResult> {
        let scopes: Vec<&str> = self.scopes.iter().map(String::as_str).collect();
        let token = provider.token(&scopes).await.map_err(|e| {
            Error::Auth(AuthError::GcpAuth(format!(
                "Failed to obtain GCP access token: {e}"
            )))
        })?;

        Ok(AuthResult {
            token: token.as_str().to_string(),
            expires_at: Some(token.expires_at()),
            refresh_token: None,
            token_type: "Bearer".to_string(),
        })
    }

    /// Create the appropriate authentication provider based on configuration
    async fn create_auth_provider(&self) -> Result<Arc<dyn gcp_auth::TokenProvider>> {
        if let Some(key_path) = &self.service_account_key_path {
            // Use service account key file
            if !key_path.exists() {
                return Err(Error::Auth(AuthError::GcpAuth(format!(
                    "Service account key file not found: {}",
                    key_path.display()
                ))));
            }

            let key_json = std::fs::read_to_string(key_path).map_err(|e| {
                Error::Auth(AuthError::GcpAuth(format!(
                    "Failed to read service account key file: {e}"
                )))
            })?;

            let service_account =
                gcp_auth::CustomServiceAccount::from_json(&key_json).map_err(|e| {
                    Error::Auth(AuthError::GcpAuth(format!(
                        "Invalid service account key file: {e}"
                    )))
                })?;

            Ok(Arc::new(service_account) as Arc<dyn gcp_auth::TokenProvider>)
        } else {
            // Use Application Default Credentials
            let provider = gcp_auth::provider().await.map_err(|e| {
                Error::Auth(AuthError::GcpAuth(format!(
                    "Failed to initialize GCP Application Default Credentials: {e}. \
                     Try running 'gcloud auth application-default login' or set \
                     GOOGLE_APPLICATION_CREDENTIALS environment variable."
                )))
            })?;
            Ok(provider)
        }
    }
}

#[async_trait]
impl AuthProvider for GcpGkeAuth {
    async fn authenticate(&self) -> Result<AuthResult> {
        let provider = self.create_auth_provider().await?;
        self.authenticate_using(provider.as_ref()).await
    }

    async fn refresh(&self, _auth: &AuthResult) -> Result<AuthResult> {
        // GCP tokens can be refreshed by obtaining a new one
        // The gcp_auth library handles caching and refresh internally
        self.authenticate().await
    }

    fn supports_refresh(&self) -> bool {
        true
    }

    fn name(&self) -> &'static str {
        "gcp_gke"
    }
}

/// Detect if an exec command is for GKE authentication
///
/// Returns true if the command appears to be a GKE auth plugin
#[must_use]
pub fn is_gke_exec_command(command: &str) -> bool {
    let cmd_lower = command.to_lowercase();
    cmd_lower.contains("gke-gcloud-auth-plugin")
        || cmd_lower.contains("gcloud")
        || (cmd_lower.contains("google") && cmd_lower.contains("auth"))
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Cached(Arc<gcp_auth::Token>);

    #[async_trait]
    impl gcp_auth::TokenProvider for Cached {
        async fn token(
            &self,
            _: &[&str],
        ) -> std::result::Result<Arc<gcp_auth::Token>, gcp_auth::Error> {
            Ok(self.0.clone())
        }

        async fn project_id(&self) -> std::result::Result<Arc<str>, gcp_auth::Error> {
            unreachable!()
        }
    }

    /// Re-reading a cached token must not give it another 55 minutes, or
    /// read another account from the key path while renewing this session.
    #[tokio::test]
    async fn a_native_login_uses_the_same_google_provider_and_the_token_deadline() {
        let token: gcp_auth::Token =
            serde_json::from_str(r#"{"access_token":"fake","expires_in":90}"#).unwrap();
        let expires_at = token.expires_at();
        let provider = Arc::new(Cached(Arc::new(token)));
        let defaults = GcpGkeAuth::new(None);
        assert!(defaults.may_use_plugin());
        assert!(defaults.session_provider.set(provider.clone()).is_ok());
        assert!(!defaults.may_use_plugin());
        drop(defaults);
        let weak = Arc::downgrade(&provider);
        let directory = tempfile::tempdir().unwrap();
        let auth = GcpGkeAuth::new(Some(directory.path().join("gone.json")));
        assert!(auth.session_provider.set(provider).is_ok());
        for _ in 0..2 {
            let result = auth.authenticate_session().await.unwrap();
            assert_eq!(result.expires_at, Some(expires_at));
        }
        drop(auth);
        assert!(weak.upgrade().is_none());
    }

    #[test]
    fn test_gcp_gke_auth_creation() {
        let auth = GcpGkeAuth::new(None);
        assert_eq!(auth.name(), "gcp_gke");
        assert!(auth.supports_refresh());
    }

    #[test]
    fn test_gcp_gke_auth_with_service_account() {
        let auth = GcpGkeAuth::new(Some(PathBuf::from("/path/to/key.json")));
        assert_eq!(auth.name(), "gcp_gke");
    }

    #[test]
    fn test_is_gke_exec_command() {
        assert!(is_gke_exec_command("gke-gcloud-auth-plugin"));
        assert!(is_gke_exec_command("/usr/bin/gke-gcloud-auth-plugin"));
        assert!(is_gke_exec_command("gcloud"));
        assert!(!is_gke_exec_command("aws-iam-authenticator"));
        assert!(!is_gke_exec_command("kubelogin"));
    }
}
