use crate::commands::overview::ClusterProblem;
use crate::error::{Error, Result};
use crate::state::AppState;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use tauri::State;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ClusterHealthStatus {
    Healthy,
    Attention,
    Unread,
    Failed,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClusterHealthSummary {
    pub context: String,
    pub status: ClusterHealthStatus,
    pub attention: Vec<ClusterProblem>,
    pub unconfirmed: Vec<ClusterProblem>,
    pub reason: Option<String>,
    pub last_read: Option<DateTime<Utc>>,
    pub complete: bool,
}

pub(crate) fn normalize_contexts(contexts: Vec<String>) -> Vec<String> {
    let mut seen = HashSet::new();
    contexts
        .into_iter()
        .filter(|context| seen.insert(context.clone()))
        .collect()
}

/// Return one honest placeholder per requested context until the temporary
/// client fan-out is attached in the next task. Unknown names are rejected
/// before any client lookup so the command cannot probe an arbitrary name.
#[tauri::command]
pub async fn get_cluster_health(
    contexts: Vec<String>,
    state: State<'_, AppState>,
) -> Result<Vec<ClusterHealthSummary>> {
    let available = state.client_manager.list_contexts().await?;
    let known: HashSet<_> = available.into_iter().map(|context| context.name).collect();
    let contexts = normalize_contexts(contexts);
    if let Some(unknown) = contexts.iter().find(|context| !known.contains(*context)) {
        return Err(Error::InvalidInput(format!(
            "Unknown kubeconfig context '{unknown}'"
        )));
    }
    Ok(contexts
        .into_iter()
        .map(|context| ClusterHealthSummary {
            context,
            status: ClusterHealthStatus::Unread,
            attention: Vec::new(),
            unconfirmed: Vec::new(),
            reason: Some("Cluster health has not been read yet".to_string()),
            last_read: None,
            complete: false,
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::Utc;
    use serde_json::json;

    #[test]
    fn empty_context_input_produces_no_rows() {
        assert!(normalize_contexts(Vec::new()).is_empty());
    }

    #[test]
    fn duplicate_contexts_keep_the_first_ordered_occurrence() {
        assert_eq!(
            normalize_contexts(vec!["prod".into(), "prod".into(), "dev".into()]),
            vec!["prod", "dev"]
        );
    }

    #[test]
    fn every_health_status_serializes_with_a_stable_status_tag() {
        let statuses = [
            ClusterHealthStatus::Healthy,
            ClusterHealthStatus::Attention,
            ClusterHealthStatus::Unread,
            ClusterHealthStatus::Failed,
        ];
        let wire: Vec<_> = statuses
            .into_iter()
            .map(|status| {
                serde_json::to_value(ClusterHealthSummary {
                    context: "prod".into(),
                    status,
                    attention: Vec::new(),
                    unconfirmed: Vec::new(),
                    reason: None,
                    last_read: Some(Utc::now()),
                    complete: true,
                })
                .unwrap()
            })
            .collect();

        assert_eq!(
            wire.iter()
                .map(|value| value["status"].clone())
                .collect::<Vec<_>>(),
            vec![
                json!("healthy"),
                json!("attention"),
                json!("unread"),
                json!("failed")
            ]
        );
    }
}
