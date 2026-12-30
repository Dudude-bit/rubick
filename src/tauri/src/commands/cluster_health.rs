use crate::client::K8sClientManager;
use crate::commands::overview::{listed_overview_for_client, ClusterProblem};
use crate::error::{Error, Result};
use crate::state::AppState;
use chrono::{DateTime, Utc};
use futures::Future;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::sync::Arc;
use tauri::State;
use tokio::sync::Semaphore;
use tokio::time::{timeout, Duration};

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

async fn read_context_health(
    context: String,
    client_manager: Arc<K8sClientManager>,
) -> Result<ClusterHealthSummary> {
    let client = client_manager.temporary_client(&context).await?;
    let overview = listed_overview_for_client(&client).await?;
    let status = status_for(
        overview.problems.is_empty(),
        overview.unread.is_empty(),
        overview.unconfirmed.is_empty(),
    );
    let reason = overview
        .unread
        .first()
        .map(|entry| entry.message.clone())
        .or_else(|| {
            (!overview.unconfirmed.is_empty())
                .then(|| "Some workload states are unconfirmed".to_string())
        });
    let complete = overview.unread.is_empty() && overview.unconfirmed.is_empty();
    Ok(ClusterHealthSummary {
        context,
        status,
        attention: overview.problems,
        unconfirmed: overview.unconfirmed,
        reason,
        last_read: Some(Utc::now()),
        complete,
    })
}

fn status_for(no_problems: bool, no_unread: bool, no_unconfirmed: bool) -> ClusterHealthStatus {
    if !no_problems {
        ClusterHealthStatus::Attention
    } else if no_unread && no_unconfirmed {
        ClusterHealthStatus::Healthy
    } else {
        ClusterHealthStatus::Unread
    }
}

fn failed_summary(context: String, reason: String) -> ClusterHealthSummary {
    ClusterHealthSummary {
        context,
        status: ClusterHealthStatus::Failed,
        attention: Vec::new(),
        unconfirmed: Vec::new(),
        reason: Some(reason),
        last_read: None,
        complete: false,
    }
}

async fn fan_out_contexts<F, Fut>(
    contexts: Vec<String>,
    limit: usize,
    deadline: Duration,
    read: F,
) -> Vec<ClusterHealthSummary>
where
    F: Fn(String) -> Fut + Send + Sync + 'static,
    Fut: Future<Output = std::result::Result<ClusterHealthSummary, String>> + Send + 'static,
{
    let semaphore = Arc::new(Semaphore::new(limit.max(1)));
    let read = Arc::new(read);
    let tasks = contexts.into_iter().map(|context| {
        let semaphore = semaphore.clone();
        let read = read.clone();
        tokio::spawn(async move {
            let permit = semaphore.acquire_owned().await;
            if permit.is_err() {
                return failed_summary(context, "health reader stopped".to_string());
            }
            match timeout(deadline, read(context.clone())).await {
                Ok(Ok(mut summary)) => {
                    summary.context = context;
                    summary
                }
                Ok(Err(reason)) => failed_summary(context, reason),
                Err(_) => failed_summary(context, "read deadline exceeded".to_string()),
            }
        })
    });
    let mut rows = Vec::new();
    for task in futures::future::join_all(tasks).await {
        rows.push(
            task.unwrap_or_else(|error| failed_summary("unknown".to_string(), error.to_string())),
        );
    }
    rows
}

/// Return one honest placeholder per requested context until the temporary
/// client fan-out is attached in the next task. Unknown names are rejected
/// before any client lookup so the command cannot probe an arbitrary name.
#[tauri::command]
pub async fn get_cluster_health(
    contexts: Vec<String>,
    state: State<'_, AppState>,
) -> Result<Vec<ClusterHealthSummary>> {
    crate::client::clock::timed(&state.perf, "getClusterHealth", async {
        let available = state.client_manager.list_contexts().await?;
        let known: HashSet<_> = available.into_iter().map(|context| context.name).collect();
        let contexts = normalize_contexts(contexts);
        if let Some(unknown) = contexts.iter().find(|context| !known.contains(*context)) {
            return Err(Error::InvalidInput(format!(
                "Unknown kubeconfig context '{unknown}'"
            )));
        }
        let client_manager = state.client_manager.clone();
        Ok(
            fan_out_contexts(contexts, 3, Duration::from_secs(20), move |context| {
                let client_manager = client_manager.clone();
                async move {
                    read_context_health(context, client_manager)
                        .await
                        .map_err(|error| error.said())
                }
            })
            .await,
        )
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::Utc;
    use serde_json::json;
    use std::sync::Arc;
    use tokio::sync::Mutex;
    use tokio::time::{sleep, Duration};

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

    fn summary(context: &str, status: ClusterHealthStatus) -> ClusterHealthSummary {
        ClusterHealthSummary {
            context: context.into(),
            status,
            attention: Vec::new(),
            unconfirmed: Vec::new(),
            reason: None,
            last_read: None,
            complete: status == ClusterHealthStatus::Healthy,
        }
    }

    #[tokio::test]
    async fn fan_out_keeps_order_and_returns_a_terminal_row_for_each_context() {
        let rows = fan_out_contexts(
            vec!["fast".into(), "refused".into()],
            2,
            Duration::from_secs(1),
            |context: String| async move {
                if context == "refused" {
                    Err("forbidden".to_string())
                } else {
                    Ok(summary(&context, ClusterHealthStatus::Healthy))
                }
            },
        )
        .await;

        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].context, "fast");
        assert_eq!(rows[0].status, ClusterHealthStatus::Healthy);
        assert_eq!(rows[1].context, "refused");
        assert_eq!(rows[1].status, ClusterHealthStatus::Failed);
        assert_eq!(rows[1].reason.as_deref(), Some("forbidden"));
    }

    #[tokio::test]
    async fn fan_out_marks_a_context_that_misses_its_deadline_as_failed() {
        let rows = fan_out_contexts(
            vec!["slow".into()],
            1,
            Duration::from_millis(5),
            |_context: String| async {
                sleep(Duration::from_millis(50)).await;
                Ok(summary("slow", ClusterHealthStatus::Healthy))
            },
        )
        .await;

        assert_eq!(rows[0].status, ClusterHealthStatus::Failed);
        assert_eq!(rows[0].reason.as_deref(), Some("read deadline exceeded"));
    }

    #[tokio::test]
    async fn fan_out_never_exceeds_its_concurrency_bound() {
        let active = Arc::new(Mutex::new(0usize));
        let maximum = Arc::new(Mutex::new(0usize));
        let active_for_read = active.clone();
        let maximum_for_read = maximum.clone();
        let contexts = (0..6).map(|n| format!("ctx-{n}")).collect();

        let rows = fan_out_contexts(
            contexts,
            2,
            Duration::from_secs(1),
            move |context: String| {
                let active = active_for_read.clone();
                let maximum = maximum_for_read.clone();
                async move {
                    {
                        let mut current = active.lock().await;
                        *current += 1;
                        let mut max = maximum.lock().await;
                        *max = (*max).max(*current);
                    }
                    sleep(Duration::from_millis(5)).await;
                    *active.lock().await -= 1;
                    Ok(summary(&context, ClusterHealthStatus::Healthy))
                }
            },
        )
        .await;

        assert_eq!(rows.len(), 6);
        assert!(*maximum.lock().await <= 2);
    }

    #[test]
    fn partial_read_with_attention_stays_attention_and_not_complete() {
        assert_eq!(
            status_for(false, false, true),
            ClusterHealthStatus::Attention
        );
        assert_eq!(status_for(true, false, true), ClusterHealthStatus::Unread);
    }
}
