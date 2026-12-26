//! Session bookkeeping types stored on `AppState` — one per active
//! resource-bearing operation (cluster connection, port-forward,
//! interactive auth flow).

/// Session information for active connections
#[derive(Debug, Clone)]
pub struct Session {
    pub id: String,
    pub context: String,
    pub(crate) released: tokio_util::sync::CancellationToken,
    pub(crate) cluster_uid: std::sync::Arc<std::sync::OnceLock<String>>,
    pub connected_at: chrono::DateTime<chrono::Utc>,
    /// What the connect that made this session learned, handed back when
    /// the window returns to it without connecting again.
    pub info: crate::client::ClusterInfo,
}

/// Port-forward session information
#[derive(Debug, Clone)]
pub struct PortForwardSession {
    pub id: String,
    pub context: String,
    pub pod: String,
    pub namespace: String,
    pub local_port: u16,
    pub remote_port: u16,
    pub auto_reconnect: bool,
    pub created_at: chrono::DateTime<chrono::Utc>,
    pub via: crate::commands::port_forward::ForwardVia,
}

/// Auth session control for interactive flows
#[derive(Debug)]
pub struct AuthSessionControl {
    pub context: String,
    pub flow: String,
    /// Whether anybody is being shown this sign-in. False for a background
    /// renewal: cancelling one still cancels it, but must not toast
    /// "authentication cancelled" at a reader who started none.
    pub seen: bool,
    pub(super) cancel_tx: Option<tokio::sync::oneshot::Sender<crate::error::AuthError>>,
    /// A check can finish the browser wait, but only for this exact login.
    pub(crate) cloud_wait: Option<(
        crate::auth::cloud_login::CloudLoginTarget,
        tokio::sync::oneshot::Sender<()>,
    )>,
}
