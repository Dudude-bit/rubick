//! Explicit kubeconfig context selection for headless MCP readers.

use std::collections::BTreeSet;
use std::sync::Arc;

use kube::Client;

use crate::auth::{prepare_kubeconfig_for_context, AuthMode};
use crate::error::{Error, Result};
use crate::state::AppState;

/// Reject an empty or unknown context before constructing a Kubernetes client.
pub fn validate_context_name(context: &str, known: &BTreeSet<String>) -> Result<()> {
    let context = context.trim();
    if context.is_empty() {
        return Err(Error::InvalidInput("context must not be empty".to_string()));
    }
    if !known.contains(context) {
        return Err(Error::InvalidInput(format!(
            "unknown kubeconfig context: {context}"
        )));
    }
    Ok(())
}

/// A client bound to one explicitly requested kubeconfig context.
pub struct ContextReader {
    pub state: Arc<AppState>,
    pub context: String,
    pub client: Arc<Client>,
}

impl ContextReader {
    /// Load kubeconfig, validate the name and connect without using GUI state.
    pub async fn load(context: &str) -> Result<Self> {
        let state = Arc::new(AppState::new()?);
        let overrides = crate::commands::cluster::read_kubeconfig_overrides()?;
        state
            .client_manager
            .load_kubeconfig_resolved(overrides)
            .await?;
        let known = state
            .client_manager
            .list_contexts()
            .await?
            .into_iter()
            .map(|entry| entry.name)
            .collect::<BTreeSet<_>>();
        validate_context_name(context, &known)?;
        let context = context.trim().to_owned();
        let kubeconfig = state.client_manager.kubeconfig_clone().await?;
        let prepared =
            prepare_kubeconfig_for_context(&state, kubeconfig, &context, AuthMode::Silent).await?;
        let client = state
            .client_manager
            .connect_with_kubeconfig(&context, prepared.kubeconfig)
            .await?;
        Ok(Self {
            state,
            context,
            client,
        })
    }
}
