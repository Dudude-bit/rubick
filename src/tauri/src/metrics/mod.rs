//! Kubernetes Metrics API integration.
//!
//! Provides functionality to fetch resource usage metrics (CPU, Memory)
//! from the Kubernetes Metrics API (`/apis/metrics.k8s.io/v1beta1/`).
//!
//! - `types`: frontend Metrics types + internal serde shapes
//! - `parse`: kube `DynamicObject` → frontend types, status mapping,
//!   shared `fetch_metrics` generic helper

mod parse;
mod types;

pub use types::{
    MetricsStatus, MetricsStatusKind, NodeMetrics, NodeMetricsResponse, PodMetrics,
    PodMetricsResponse,
};

use std::collections::HashMap;
use std::time::{Duration, Instant};

use parking_lot::Mutex;

use crate::commands::helpers::UnreadNamespace;
use crate::error::{Error, Result};
use crate::state::{AppState, Here};

use parse::{
    fetch_metrics, list_metrics, metrics_status_available, metrics_status_from_error,
    parse_node_metric, parse_pod_metric, registered,
};

/// Get pod metrics from Metrics API
pub async fn get_pod_metrics(
    namespace: Option<&str>,
    state: &AppState,
) -> Result<PodMetricsResponse> {
    let read = format!("pods/{}", namespace.unwrap_or("*"));
    let here = state.here()?;
    let (status, data) = remembered(state, &here, &read, async {
        fetch_metrics(&here.client, namespace, "PodMetrics", parse_pod_metric).await
    })
    .await?;
    Ok(PodMetricsResponse {
        status,
        data,
        unread: Vec::new(),
    })
}

/// Pod metrics across a scope, read in each namespace of it.
///
/// A cluster-wide read needs rights a namespace-scoped token lacks, and it
/// was what several selected namespaces asked for, so such a reader lost
/// every sample the same selection one namespace at a time would have shown.
pub async fn get_pod_metrics_in(
    scope: Option<&[String]>,
    state: &AppState,
) -> Result<PodMetricsResponse> {
    let Some(names) = scope else {
        return get_pod_metrics(None, state).await;
    };
    let read = format!("pods/{}", names.join(","));
    let mut unread = Vec::new();
    let here = state.here()?;
    let (status, data) = remembered(state, &here, &read, async {
        let answers =
            futures::future::join_all(names.iter().map(|name| {
                list_metrics(&here.client, Some(name), "PodMetrics", parse_pod_metric)
            }))
            .await;
        let answer = combined(names, answers.into_iter().collect::<Result<Vec<_>>>()?);
        unread = answer.unread;
        Ok((registered(&here.client, answer.status).await, answer.data))
    })
    .await?;
    Ok(PodMetricsResponse {
        status,
        data,
        unread,
    })
}

/// Several namespaces' samples as one. The status speaks for the scope only
/// when no namespace answered; otherwise the ones that did not are named in
/// `unread`, so their pods' missing samples are not taken for "not scraped
/// yet".
fn combined(
    names: &[String],
    answers: Vec<std::result::Result<Vec<PodMetrics>, kube::Error>>,
) -> PodMetricsResponse {
    let mut data = Vec::new();
    let mut unread = Vec::new();
    let mut failure: Option<MetricsStatus> = None;
    let mut mixed = false;
    for (name, answer) in names.iter().zip(answers) {
        match answer {
            Ok(mut part) => data.append(&mut part),
            Err(err) => {
                let status = metrics_status_from_error(&err);
                if let Some(previous) = &failure {
                    mixed |= priority(previous) != priority(&status);
                }
                if failure
                    .as_ref()
                    .is_none_or(|old| priority(&status) > priority(old))
                {
                    failure = Some(status);
                }
                // A 401 that got here is the metrics API's own, not the session's.
                let said = match crate::error::session_over(&err) {
                    Some(_) => Error::KubeApi(err),
                    None => Error::from(err),
                };
                unread.push(UnreadNamespace::of(name.clone(), &said));
            }
        }
    }
    let status = match failure {
        Some(status) if unread.len() == names.len() => {
            if !mixed {
                unread.clear();
            }
            status
        }
        _ => metrics_status_available(),
    };
    PodMetricsResponse {
        status,
        data,
        unread,
    }
}

// A single refusal must not cache a neighbour's outage for five minutes.
// A 404 still needs discovery before it can speak for the whole API.
fn priority(status: &MetricsStatus) -> u8 {
    match status.status {
        MetricsStatusKind::Available => 0,
        MetricsStatusKind::Forbidden => 1,
        MetricsStatusKind::NotInstalled => 2,
        MetricsStatusKind::Error => 3,
        MetricsStatusKind::NotAnswering => 4,
    }
}

/// Get node metrics from Metrics API
pub async fn get_node_metrics(state: &AppState) -> Result<NodeMetricsResponse> {
    node_metrics_here(state, &state.here()?).await
}

pub(crate) async fn node_metrics_here(
    state: &AppState,
    here: &Here<'_>,
) -> Result<NodeMetricsResponse> {
    let (status, data) = remembered(state, here, "nodes", async {
        fetch_metrics(&here.client, None, "NodeMetrics", parse_node_metric).await
    })
    .await?;
    Ok(NodeMetricsResponse { status, data })
}

/// How long "not installed" or "refused" stands before it is asked again,
/// as `src/contracts/unserved-retry.json` states it for both halves.
pub const UNSERVED_RETRY: Duration = Duration::from_secs(300);

/// The key "not installed" is filed under: it is the whole API's answer.
const WHOLE_API: &str = "";

/// Each context's last unserved metrics answers and when they came: "not
/// installed" for the whole API, "refused" for the one read refused. "Not
/// installed" is kept across a reconnect; a refusal answered the credentials
/// that asked, and goes with them.
#[derive(Default)]
pub struct Unserved(Mutex<HashMap<(String, String), (Instant, MetricsStatus)>>);

impl Unserved {
    /// The remembered answer for a read, while it still stands.
    #[must_use]
    pub fn standing(&self, context: &str, read: &str, now: Instant) -> Option<MetricsStatus> {
        let remembered = self.0.lock();
        [WHOLE_API, read].into_iter().find_map(|key| {
            let (at, status) = remembered.get(&(context.to_string(), key.to_string()))?;
            (now.saturating_duration_since(*at) < UNSERVED_RETRY).then(|| status.clone())
        })
    }

    /// Check again: the next read of this context asks the API.
    pub fn forget(&self, context: &str) {
        self.0.lock().retain(|(of, _), _| of != context);
    }

    /// The context's client was replaced: what its credentials were refused
    /// is asked again with the new ones.
    pub fn forget_refusals(&self, context: &str) {
        self.0
            .lock()
            .retain(|(of, read), _| of != context || read == WHOLE_API);
    }

    /// Every context's answers: under other kubeconfig files a name can be
    /// another cluster.
    pub fn forget_all(&self) {
        self.0.lock().clear();
    }

    /// Only an admin changes these two answers; anything else is asked again.
    pub fn record(&self, context: &str, read: &str, status: &MetricsStatus, now: Instant) {
        let mut remembered = self.0.lock();
        let key = |read: &str| (context.to_string(), read.to_string());
        match status.status {
            MetricsStatusKind::NotInstalled => {
                remembered.insert(key(WHOLE_API), (now, status.clone()));
            }
            MetricsStatusKind::Forbidden => {
                remembered.insert(key(read), (now, status.clone()));
            }
            MetricsStatusKind::Available => {
                remembered.remove(&key(WHOLE_API));
                remembered.remove(&key(read));
            }
            MetricsStatusKind::NotAnswering | MetricsStatusKind::Error => {
                remembered.remove(&key(read));
            }
        }
    }
}

/// Every metrics read goes through here, so a page load, a reconnect and the
/// overview's refresh share one unserved answer instead of each asking for
/// the same 404.
async fn remembered<T>(
    state: &AppState,
    here: &Here<'_>,
    read: &str,
    fetch: impl std::future::Future<Output = Result<(MetricsStatus, Vec<T>)>>,
) -> Result<(MetricsStatus, Vec<T>)> {
    if let Some(status) = state
        .metrics_unserved
        .standing(&here.context, read, Instant::now())
    {
        return Ok((status, Vec::new()));
    }
    let (status, data) = fetch.await?;
    if state.still_holds(&here.context, &here.client) {
        state
            .metrics_unserved
            .record(&here.context, read, &status, Instant::now());
    }
    Ok((status, data))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn status(status: MetricsStatusKind) -> MetricsStatus {
        MetricsStatus {
            status,
            message: None,
        }
    }

    /// The frontend slows its metrics reads to the same file's number; a
    /// constant edited on one side only is the drift this catches.
    #[test]
    fn the_unserved_retry_matches_the_shared_file() {
        const FILE: &str = include_str!("../../../contracts/unserved-retry.json");
        let file: serde_json::Value = serde_json::from_str(FILE).expect("json");
        assert_eq!(
            file["unservedRetrySeconds"],
            UNSERVED_RETRY.as_secs(),
            "src/contracts/unserved-retry.json"
        );
    }

    /// Lena's log: two 404s a refresh from a cluster with no metrics-server.
    /// "Not installed" and "refused" stand for the retry time, per context,
    /// and an answer that could change by itself is never held. Fails if the
    /// overview would ask again inside the window, or never ask again.
    #[test]
    fn an_unserved_answer_stands_for_the_retry_time_and_no_longer() {
        let unserved = Unserved::default();
        let at = Instant::now();
        unserved.record("lab", "nodes", &status(MetricsStatusKind::NotInstalled), at);
        unserved.record("prod", "nodes", &status(MetricsStatusKind::Error), at);

        let held = unserved.standing("lab", "pods/shop", at + Duration::from_secs(299));
        assert!(matches!(
            held.map(|s| s.status),
            Some(MetricsStatusKind::NotInstalled)
        ));
        assert!(unserved
            .standing("lab", "nodes", at + UNSERVED_RETRY)
            .is_none());
        assert!(unserved.standing("prod", "nodes", at).is_none());

        unserved.record("lab", "nodes", &status(MetricsStatusKind::Available), at);
        assert!(unserved.standing("lab", "pods/shop", at).is_none());
    }

    /// Marco may read his namespace's pod metrics and not the nodes'. A
    /// refusal is the refused read's alone, or one 403 would hide samples he
    /// is allowed.
    #[test]
    fn a_refusal_stands_for_the_read_refused_and_no_other() {
        let unserved = Unserved::default();
        let at = Instant::now();
        unserved.record("lab", "nodes", &status(MetricsStatusKind::Forbidden), at);
        assert!(matches!(
            unserved.standing("lab", "nodes", at).map(|s| s.status),
            Some(MetricsStatusKind::Forbidden)
        ));
        assert!(unserved.standing("lab", "pods/team", at).is_none());
    }

    /// Dana's log: fifteen "404 page not found" in eleven minutes from a
    /// cluster with no metrics-server, one per page load and four on a
    /// reconnect, because only the overview read the memory. These are the
    /// reads pages make, in the order a session makes them, then a reconnect
    /// to the same context and the same reads again. Fails if any of them
    /// asks the metrics API a second time inside the retry window.
    #[tokio::test]
    async fn a_cluster_with_no_metrics_server_is_asked_once_across_pages_and_a_reconnect() {
        use crate::client::served::{test_server::reconnectable, ServedIndex};
        crate::tls::provider();
        let (state, hits, kubeconfig) = reconnectable(ServedIndex::default(), |path, _| {
            if path == "/apis" {
                return (200, API_GROUPS_WITHOUT_METRICS.to_string());
            }
            (404, "404 page not found".to_string())
        })
        .await;
        let asked = || {
            hits.lock()
                .unwrap()
                .iter()
                .filter(|(path, _)| path.starts_with("/apis/metrics.k8s.io/"))
                .map(|(_, count)| *count)
                .sum::<usize>()
        };
        let scope = ["shop".to_string(), "net".to_string()];

        for visit in 0..2 {
            if visit == 1 {
                state.client_manager.disconnect("fake");
                state
                    .client_manager
                    .connect_with_kubeconfig("fake", kubeconfig.clone())
                    .await
                    .expect("reconnected");
            }
            let nodes = get_node_metrics(&state).await.expect("nodes");
            assert!(matches!(
                nodes.status.status,
                MetricsStatusKind::NotInstalled
            ));
            for namespace in [Some("shop"), None, Some("net")] {
                let pods = get_pod_metrics(namespace, &state).await.expect("pods");
                assert!(matches!(
                    pods.status.status,
                    MetricsStatusKind::NotInstalled
                ));
            }
            let scoped = get_pod_metrics_in(Some(&scope), &state)
                .await
                .expect("scoped");
            assert!(matches!(
                scoped.status.status,
                MetricsStatusKind::NotInstalled
            ));
        }
        assert_eq!(asked(), 1, "one 404 for the whole session");

        state.metrics_unserved.forget("fake");
        get_node_metrics(&state).await.expect("checked again");
        assert_eq!(asked(), 2, "Check again asks the API");
    }

    /// A 404 on one cluster must not ask the next tab whether its API is installed.
    #[tokio::test]
    async fn metrics_discovery_stays_on_the_cluster_that_answered_404() {
        use crate::client::served::{test_server::connected, ServedIndex};
        use std::sync::{Arc, OnceLock};
        crate::tls::provider();
        let window = Arc::new(OnceLock::new());
        let moved = window.clone();
        let (state, hits) = connected(ServedIndex::default(), move |path, _| {
            if path == "/apis" {
                return (200, API_GROUPS_WITHOUT_METRICS.to_string());
            }
            if path.starts_with("/apis/metrics.k8s.io/") {
                let current: &Arc<parking_lot::RwLock<Option<String>>> = moved.get().unwrap();
                *current.write() = Some("elsewhere".into());
            }
            (404, "404 page not found".into())
        })
        .await;
        window.set(state.current_context.clone()).unwrap();
        let nodes = get_node_metrics(&state).await.unwrap();
        assert!(
            matches!(nodes.status.status, MetricsStatusKind::NotInstalled),
            "{:?}",
            nodes.status
        );
        assert_eq!(hits.lock().unwrap().get("/apis"), Some(&1));
    }

    const GROUPS_WITH_METRICS: &str = r#"{"kind":"APIGroupList","apiVersion":"v1","groups":[{"name":"metrics.k8s.io","versions":[{"groupVersion":"metrics.k8s.io/v1beta1","version":"v1beta1"}],"preferredVersion":{"groupVersion":"metrics.k8s.io/v1beta1","version":"v1beta1"}}]}"#;

    const API_GROUPS_WITHOUT_METRICS: &str =
        r#"{"kind":"APIGroupList","apiVersion":"v1","groups":[]}"#;

    /// A spot node went down, metrics-server's pod moved,
    /// and its registered API answered 404 until it was back. Said as "not
    /// installed", the Nodes page told the on-call to have someone install
    /// it, and held that for five minutes. Fails if a 404 from a registered
    /// API is anything but not answering, if it is remembered rather than
    /// asked again, or if a 404 with no API registered stops being "not
    /// installed".
    #[tokio::test]
    async fn a_registered_metrics_api_that_answers_404_is_not_answering_and_asked_again() {
        use crate::client::served::{test_server::connected, ServedIndex};
        crate::tls::provider();
        let (state, hits) = connected(ServedIndex::default(), |path, _| {
            if path == "/apis" {
                return (200, GROUPS_WITH_METRICS.to_string());
            }
            (404, "404 page not found".to_string())
        })
        .await;
        let asked = |path: &str| hits.lock().unwrap().get(path).copied().unwrap_or(0);
        let scope = ["shop".to_string(), "net".to_string()];

        for _ in 0..2 {
            let nodes = get_node_metrics(&state).await.expect("nodes");
            assert!(matches!(
                nodes.status.status,
                MetricsStatusKind::NotAnswering
            ));
            assert_eq!(nodes.status.message.as_deref(), Some("404 page not found"));
            let pods = get_pod_metrics_in(Some(&scope), &state)
                .await
                .expect("scoped");
            assert!(matches!(
                pods.status.status,
                MetricsStatusKind::NotAnswering
            ));
        }
        assert_eq!(asked("/apis/metrics.k8s.io/v1beta1/nodes"), 2);
    }

    /// A token that lapsed under an open list: the metrics poll gets a 401
    /// in the moment before the renewal lands. Filed as "refused" it stood
    /// for five minutes over a session that was good again, with no request
    /// going out. Fails if a 401 is answered as a metrics status at all, or
    /// if the read after it is answered from memory.
    #[tokio::test]
    async fn a_401_is_the_session_ending_and_is_not_remembered_as_a_refusal() {
        use crate::client::served::{test_server::connected, test_server::failure, ServedIndex};
        crate::tls::provider();
        let (state, hits) = connected(ServedIndex::default(), |path, nth| {
            // The API server refuses a lapsed token itself, on any path.
            if path == "/version" {
                return failure(401, "Unauthorized");
            }
            if !path.starts_with("/apis/metrics.k8s.io/") {
                return (404, "{}".to_string());
            }
            if nth == 1 {
                return failure(401, "Unauthorized");
            }
            let kind = if path.ends_with("/nodes") {
                "NodeMetricsList"
            } else {
                "PodMetricsList"
            };
            (
                200,
                format!(
                    r#"{{"kind":"{kind}","apiVersion":"metrics.k8s.io/v1beta1","metadata":{{}},"items":[]}}"#
                ),
            )
        })
        .await;
        let asked = |path: &str| hits.lock().unwrap().get(path).copied().unwrap_or(0);
        let scope = ["shop".to_string()];

        assert!(matches!(
            get_node_metrics(&state).await,
            Err(Error::CredentialsExpired(_))
        ));
        assert!(matches!(
            get_pod_metrics_in(Some(&scope), &state).await,
            Err(Error::CredentialsExpired(_))
        ));

        let nodes = get_node_metrics(&state).await.expect("the session is back");
        assert!(matches!(nodes.status.status, MetricsStatusKind::Available));
        let pods = get_pod_metrics_in(Some(&scope), &state)
            .await
            .expect("the session is back");
        assert!(matches!(pods.status.status, MetricsStatusKind::Available));
        assert_eq!(asked("/apis/metrics.k8s.io/v1beta1/nodes"), 2);
        assert_eq!(
            asked("/apis/metrics.k8s.io/v1beta1/namespaces/shop/pods"),
            2
        );
    }

    /// A metrics-server that rejects the front proxy's certificate answers
    /// 401 while the API server takes the session. Taken for the session
    /// ending, every metrics poll put the whole window on "Credentials
    /// expired", and signing in again led straight back to it. Fails if a
    /// 401 the API server does not give itself leaves as an expired session,
    /// is not said as the metrics API's refusal, or is asked again inside
    /// the retry time.
    #[tokio::test]
    async fn a_401_from_the_metrics_api_alone_is_its_refusal_and_the_session_stands() {
        use crate::client::served::{test_server::connected, test_server::failure, ServedIndex};
        crate::tls::provider();
        let version = r#"{"major":"1","minor":"31","gitVersion":"v1.31.0","gitCommit":"","gitTreeState":"","buildDate":"","goVersion":"","compiler":"","platform":"linux/amd64"}"#;
        let (state, hits) = connected(ServedIndex::default(), move |path, _| {
            if path == "/version" {
                (200, version.to_string())
            } else if path.starts_with("/apis/metrics.k8s.io/") {
                failure(401, "Unauthorized")
            } else {
                (404, "{}".to_string())
            }
        })
        .await;
        let asked = |path: &str| hits.lock().unwrap().get(path).copied().unwrap_or(0);
        let scope = ["shop".to_string(), "team".to_string()];

        for _ in 0..2 {
            let nodes = get_node_metrics(&state).await.expect("the session stands");
            assert!(matches!(nodes.status.status, MetricsStatusKind::Forbidden));
            assert!(nodes.status.message.is_some(), "the metrics API's words");
            let pods = get_pod_metrics_in(Some(&scope), &state)
                .await
                .expect("the session stands");
            assert!(matches!(pods.status.status, MetricsStatusKind::Forbidden));
        }
        assert_eq!(asked("/apis/metrics.k8s.io/v1beta1/nodes"), 1);
        assert_eq!(
            asked("/apis/metrics.k8s.io/v1beta1/namespaces/shop/pods"),
            1
        );
    }

    /// A sign-in or a renewal can come back with rights the last credentials
    /// lacked, so a refusal goes with the client it answered. "Not installed"
    /// is the cluster's own fact and stays: asking it again on every
    /// reconnect was Dana's four 404s. Fails if either is treated as the
    /// other, or if another context's refusal is dropped.
    #[test]
    fn a_replaced_client_forgets_what_the_last_one_was_refused_and_nothing_else() {
        let unserved = Unserved::default();
        let at = Instant::now();
        unserved.record("lab", "nodes", &status(MetricsStatusKind::Forbidden), at);
        unserved.record("prod", "nodes", &status(MetricsStatusKind::Forbidden), at);
        unserved.record("old", "nodes", &status(MetricsStatusKind::NotInstalled), at);

        unserved.forget_refusals("lab");
        unserved.forget_refusals("old");

        assert!(unserved.standing("lab", "nodes", at).is_none());
        assert!(matches!(
            unserved.standing("prod", "nodes", at).map(|s| s.status),
            Some(MetricsStatusKind::Forbidden)
        ));
        assert!(matches!(
            unserved.standing("old", "pods/shop", at).map(|s| s.status),
            Some(MetricsStatusKind::NotInstalled)
        ));
    }

    fn sample(name: &str) -> PodMetrics {
        PodMetrics {
            name: name.into(),
            namespace: "ns".into(),
            cpu_millicores: Some(1.0),
            memory_bytes: Some(1),
        }
    }

    fn failure(code: u16, reason: &str) -> kube::Error {
        kube::Error::Api(Box::new(kube::core::Status {
            status: Some(kube::core::response::StatusSummary::Failure),
            message: "pods.metrics.k8s.io is forbidden".to_string(),
            reason: reason.to_string(),
            code,
            metadata: None,
            details: None,
        }))
    }

    fn names(list: &[&str]) -> Vec<String> {
        list.iter().map(|n| (*n).to_string()).collect()
    }

    /// One namespace refused beside one that answered: the answer is the
    /// samples that exist, not the refusal — and the refused one is named,
    /// or its pods' blank samples read as "not scraped yet" with no banner.
    #[test]
    fn a_namespace_refused_beside_one_that_answered_is_named_as_unread() {
        let answer = combined(
            &names(&["prod", "staging"]),
            vec![Ok(vec![sample("api")]), Err(failure(403, "Forbidden"))],
        );
        assert!(matches!(answer.status.status, MetricsStatusKind::Available));
        assert_eq!(answer.data.len(), 1);
        assert_eq!(answer.unread.len(), 1);
        assert_eq!(answer.unread[0].namespace, "staging");
        assert_eq!(answer.unread[0].code, "PERMISSION_DENIED");
    }

    /// Would break if a namespace's unread samples skipped the mapping every
    /// other unread namespace goes through: a read that ran out of time was
    /// a generic API fault here, beside the pods notice naming the deadline
    /// for the same namespace. A 401 that gets this far is the metrics API's
    /// own, the session asked and standing, so it is not filed as the
    /// session expiring.
    #[test]
    fn an_unread_namespace_says_why_as_every_other_read_does() {
        let deadline = kube::Error::Service(Box::new(tower::timeout::error::Elapsed::new()));
        let answer = combined(
            &names(&["prod", "staging", "billing"]),
            vec![
                Ok(vec![sample("api")]),
                Err(deadline),
                Err(failure(401, "Unauthorized")),
            ],
        );
        let codes: Vec<&str> = answer.unread.iter().map(|u| u.code.as_str()).collect();
        assert_eq!(codes, ["READ_DEADLINE", "KUBE_API_ERROR"]);
    }

    /// Only a refusal everywhere can stand for the whole selection.
    #[test]
    fn every_namespace_refusing_is_one_refusal() {
        let answer = combined(
            &names(&["prod", "staging"]),
            vec![
                Err(failure(403, "Forbidden")),
                Err(failure(403, "Forbidden")),
            ],
        );
        assert!(matches!(answer.status.status, MetricsStatusKind::Forbidden));
        assert!(answer.data.is_empty());
        assert!(answer.unread.is_empty(), "the status already says it");
    }

    /// A refusal next to a moving metrics server cannot delay recovery for five minutes.
    #[test]
    fn a_transient_failure_is_retried_in_either_namespace_order() {
        for reversed in [false, true] {
            let mut answers = vec![
                Err(failure(403, "Forbidden")),
                Err(failure(503, "ServiceUnavailable")),
            ];
            if reversed {
                answers.reverse();
            }
            let answer = combined(&names(&["prod", "staging"]), answers);
            assert!(matches!(
                answer.status.status,
                MetricsStatusKind::NotAnswering
            ));
            assert!(answer.data.is_empty());
            assert_eq!(answer.unread.len(), 2);
            assert_eq!(
                answer.unread[usize::from(reversed)].code,
                "PERMISSION_DENIED"
            );
            assert_eq!(answer.unread[usize::from(!reversed)].code, "NO_ANSWER");
            let cache = Unserved::default();
            let now = Instant::now();
            cache.record("ctx", "pods/prod,staging", &answer.status, now);
            assert!(cache.standing("ctx", "pods/prod,staging", now).is_none());
        }
    }

    /// A 403 for one namespace cannot hide a registered API's 404 or its recovery.
    #[tokio::test]
    async fn a_refusal_and_a_moving_registered_api_recover_without_a_reconnect() {
        use crate::client::served::{test_server, ServedIndex};
        crate::tls::provider();
        let (state,hits) = test_server::connected(ServedIndex::default(), |path, nth| {
            if path == "/apis" { return (200, GROUPS_WITH_METRICS.to_string()); }
            if path.ends_with("/prod/pods") { return test_server::failure(403, "Forbidden"); }
            if path.ends_with("/staging/pods") && nth > 1 {
                return (200, r#"{"kind":"PodMetricsList","apiVersion":"metrics.k8s.io/v1beta1","metadata":{},"items":[{"metadata":{"namespace":"staging","name":"api"},"containers":[{"usage":{"cpu":"2m"}}]}]}"#.to_string());
            }
            test_server::failure(404, "NotFound")
        }).await;
        let scope = names(&["prod", "staging"]);
        let first = get_pod_metrics_in(Some(&scope), &state).await.unwrap();
        assert_eq!(hits.lock().unwrap().get("/apis"), Some(&1));
        assert!(matches!(
            first.status.status,
            MetricsStatusKind::NotAnswering
        ));
        assert_eq!(first.unread.len(), 2);
        assert_eq!(first.unread[0].namespace, "prod");
        assert_eq!(first.unread[1].namespace, "staging");
        let next = get_pod_metrics_in(Some(&scope), &state).await.unwrap();
        assert!(matches!(next.status.status, MetricsStatusKind::Available));
        assert_eq!(next.data[0].name, "api");
        assert_eq!(next.unread.len(), 1);
        assert_eq!(next.unread[0].namespace, "prod");
    }
}
