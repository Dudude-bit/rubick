//! Wire types for cross-cluster resource search.
//!
//! Everything here crosses the IPC boundary, so the shapes are the
//! frontend's contract: a hit always says which cluster it came from,
//! and a cluster always says what state it is in — never a bare empty
//! list that the reader has to interpret.

use kube::discovery::ApiResource;
use serde::{Deserialize, Serialize};

/// One matching resource. `context` is repeated on every hit (rather
/// than only on the enclosing batch) because the frontend flattens
/// hits from every cluster into one ranked list and would otherwise
/// lose the provenance.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    pub context: String,
    pub kind: String,
    /// Where the kind is served, which is how a kind with no page of its own opens.
    pub group: String,
    pub namespace: Option<String>,
    pub name: String,
    pub plural: String,
    pub uid: String,
}

/// A kind whose names a search compared.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchedKind {
    pub kind: String,
    pub group: String,
    pub plural: String,
}

/// A kind a cluster would not list, and why, in the cluster's own words.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UnreadKind {
    pub kind: String,
    pub group: String,
    pub plural: String,
    pub reason: SearchFailureKind,
    pub message: String,
    /// The namespaces whose read failed; empty for a read across the cluster.
    pub namespaces: Vec<String>,
}

/// Where a single cluster stands in a search.
///
/// The frontend renders one row per context and switches on this; the
/// terminal states (`done` / `failed` / `skipped`) are deliberately
/// three separate things. "Found nothing", "could not be reached" and
/// "not connected, so not searched" read identically as an empty list
/// and mean completely different things.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SearchContextStatus {
    /// Establishing a client before it can be queried. Only ever the
    /// initial state when the caller explicitly asked to connect.
    Connecting,
    /// Querying a live client.
    Searching,
    /// Finished. `matched` is final; `message` may carry a partial
    /// note (e.g. secrets were forbidden but everything else worked).
    Done,
    /// Could not be searched. `reason` + `message` say why.
    Failed,
    /// Deliberately not searched — not connected, or not a context we
    /// know about. Carries `reason` + `message` too.
    Skipped,
}

/// Why a cluster could not be searched, in a form the UI can act on
/// (offer "connect", offer "retry", or just explain).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum SearchFailureKind {
    /// No live client for this context and the caller did not ask to
    /// create one. The actionable UI is "search it anyway" / "connect".
    NotConnected,
    /// The name is not in the kubeconfig at all — a typo, or a context
    /// that was removed.
    UnknownContext,
    /// The API server did not answer: refused, DNS, no route.
    Unreachable,
    /// Connect or query exceeded its budget. Distinct from
    /// `Unreachable` because a retry is more likely to help.
    Timeout,
    /// 401/403. The cluster is fine, the credentials are not enough.
    Forbidden,
    /// Anything else; `message` is the only useful thing.
    Other,
}

/// Classify an error and phrase it for a person.
///
/// Both halves need the whole source chain, not the top-level
/// `Display`. A refused TCP connect surfaces from kube as
/// `ServiceError: client error (Connect)` — which tells the reader
/// nothing and classifies as `Other`. Two links down the chain sits
/// `Connection refused (os error 111)`, which is the sentence worth
/// putting on screen and the one that identifies an unreachable
/// cluster.
///
/// An API rejection is the exception and has to be pulled out before
/// the chain walk. `kube::Error::Api` renders as `ApiError: {0} ({0:?})`
/// — the readable half and a `Debug` dump of the same struct in one
/// string — and because the readable half is a substring of it, the
/// chain dedup drops the good link and leaves the dump. The server
/// already wrote the sentence for a person in `ErrorResponse.message`
/// (it is what `kubectl` prints), so use that and the HTTP code rather
/// than pattern-matching prose.
#[must_use]
pub fn describe_failure(error: &crate::error::Error) -> (SearchFailureKind, String) {
    use crate::error::Error;

    if let Error::KubeApi(kube::Error::Api(response)) = error {
        if !response.message.is_empty() {
            let kind = match response.code {
                401 | 403 => SearchFailureKind::Forbidden,
                408 | 504 => SearchFailureKind::Timeout,
                _ => SearchFailureKind::classify_text(&response.message),
            };
            return (kind, crate::error::server_words(response));
        }
    }

    let chain = error_chain(error);
    let message = chain
        .last()
        .cloned()
        .unwrap_or_else(|| crate::state::readable_cause(error));

    // These two variants carry their meaning in the type, not the
    // prose: "Permission denied: …" contains none of the words the
    // text classifier looks for.
    let kind = match error {
        // A read that ran out of *our* deadline is the same kind of answer as
        // one that ran out of the cluster's: a retry, or a narrower question,
        // is what helps. Without this arm the marker text falls to the
        // classifier, which knows none of its words and files it as `Other`.
        Error::Timeout(_) | Error::ReadDeadline { .. } => SearchFailureKind::Timeout,
        // A 401 no longer arrives as `KubeApi` — it has its own variant now.
        // The fan-out has no state for "this cluster's session is over", and
        // refused is the nearest true thing it can say about one row.
        Error::PermissionDenied(_) | Error::CredentialsExpired(_) => SearchFailureKind::Forbidden,
        _ => SearchFailureKind::classify_text(&chain.join(" | ")),
    };
    (kind, message)
}

/// Top-level message plus every distinct `source()` beneath it.
fn error_chain(error: &crate::error::Error) -> Vec<String> {
    let mut chain = vec![crate::state::readable_cause(error)];
    let mut source = std::error::Error::source(error);
    while let Some(current) = source {
        let text = current.to_string();
        if !text.is_empty() && !chain.iter().any(|seen| seen.contains(&text)) {
            chain.push(text);
        }
        source = current.source();
    }
    chain
}

impl SearchFailureKind {
    /// Bucket an error by the words in it.
    ///
    /// Everything unrecognised lands in `Other` rather than
    /// `Unreachable`: claiming a cluster is down when the real problem
    /// was a malformed exec plugin sends the reader to the wrong place.
    fn classify_text(raw: &str) -> Self {
        let text = raw.to_lowercase();
        if text.contains("forbidden")
            || text.contains("unauthorized")
            || text.contains(" 401")
            || text.contains(" 403")
        {
            return Self::Forbidden;
        }
        if text.contains("timed out") || text.contains("timeout") {
            return Self::Timeout;
        }
        if text.contains("connection refused")
            || text.contains("connection reset")
            || text.contains("dns error")
            || text.contains("no route to host")
            || text.contains("failed to lookup address")
            || text.contains("tcp connect error")
            || text.contains("network is unreachable")
        {
            return Self::Unreachable;
        }
        Self::Other
    }
}

/// One cluster's slot in a search, as handed back by
/// `start_resource_search` before any event arrives. Lets the palette
/// paint the full set of rows immediately — live, connecting, skipped
/// — instead of growing them as events trickle in.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchTarget {
    pub context: String,
    pub status: SearchContextStatus,
    pub reason: Option<SearchFailureKind>,
    pub message: Option<String>,
}

impl SearchTarget {
    #[must_use]
    pub fn searching(context: String) -> Self {
        Self {
            context,
            status: SearchContextStatus::Searching,
            reason: None,
            message: None,
        }
    }

    #[must_use]
    pub fn connecting(context: String) -> Self {
        Self {
            context,
            status: SearchContextStatus::Connecting,
            reason: None,
            message: None,
        }
    }

    #[must_use]
    pub fn skipped(context: String, reason: SearchFailureKind, message: impl Into<String>) -> Self {
        Self {
            context,
            status: SearchContextStatus::Skipped,
            reason: Some(reason),
            message: Some(message.into()),
        }
    }

    /// True when this target will actually be queried — the manager
    /// only spawns work for these.
    #[must_use]
    pub fn is_active(&self) -> bool {
        matches!(
            self.status,
            SearchContextStatus::Searching | SearchContextStatus::Connecting
        )
    }
}

/// What the frontend asks for.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchRequest {
    /// Substring matched case-insensitively against name and namespace.
    pub query: String,
    /// Context names to search. Empty means "the current context" —
    /// the cheap default the palette uses on every keystroke.
    #[serde(default)]
    pub contexts: Vec<String>,
    /// Search every context in the kubeconfig. Overrides `contexts`.
    #[serde(default)]
    pub all_contexts: bool,
    /// The namespaces every searched context is read in, each on its own;
    /// None = the whole cluster.
    #[serde(default)]
    pub scope: Option<Vec<String>>,
    /// Kind labels to search; None = every kind in `SEARCHABLE_KINDS`.
    #[serde(default)]
    pub kinds: Option<Vec<String>>,
    /// One opening of the palette. Names listed under it are filtered again
    /// on the next keystroke rather than listed again.
    #[serde(default)]
    pub session: Option<String>,
    /// Also read every other kind the current cluster serves, through its
    /// ownership index, which is started for it.
    #[serde(default)]
    pub everything: bool,
    /// Allow connecting contexts that have no live client yet. False
    /// on keystroke-driven searches: connecting can run an exec
    /// credential plugin, and typing must never trigger an auth prompt.
    #[serde(default)]
    pub connect: bool,
    /// Hits to collect per cluster before the search stops early and
    /// reports `truncated`.
    #[serde(default)]
    pub limit_per_context: Option<u32>,
}

/// What `start_resource_search` hands back.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHandle {
    /// Id to filter events on and to cancel with.
    pub search_id: String,
    /// Every requested context with its initial state, including the
    /// ones that will never be queried.
    pub targets: Vec<SearchTarget>,
}

/// A kind the search knows how to list, with the scope needed to build
/// its `Api`. Built-in kinds carry their typed `ApiResource`; the Gateway
/// API kinds are looked up in the context's served index, because which
/// version serves them depends on the bundle a cluster runs.
pub struct SearchableKind {
    pub label: &'static str,
    pub cluster_scoped: bool,
    pub coordinates: Coordinates,
}

impl SearchableKind {
    /// The group and plural discovery files this kind under.
    #[must_use]
    pub fn key(&self) -> (String, String) {
        match &self.coordinates {
            Coordinates::Typed(resource) => {
                let resource = resource();
                (resource.group, resource.plural)
            }
            Coordinates::Served { group, plural } => ((*group).to_string(), (*plural).to_string()),
        }
    }
}

/// Where a searchable kind is listed.
pub enum Coordinates {
    Typed(fn() -> ApiResource),
    /// A custom kind: whichever version the cluster serves it at, and not
    /// asked for at all where it serves none.
    Served {
        group: &'static str,
        plural: &'static str,
    },
}

macro_rules! searchable {
    ($label:literal, $ty:ty, $cluster_scoped:expr) => {
        SearchableKind {
            label: $label,
            cluster_scoped: $cluster_scoped,
            coordinates: Coordinates::Typed(|| ApiResource::erase::<$ty>(&())),
        }
    };
}

/// A Gateway API kind, at whatever version the cluster serves it.
///
/// A version written here was wrong somewhere: the route trio, `ListenerSet`
/// and `BackendTLSPolicy` were alpha until Gateway API 1.5 and are `v1`-only
/// from 1.6, so either spelling 404'd five of the nine kinds on one side of
/// that line.
macro_rules! searchable_gateway {
    ($label:literal, $plural:literal, $cluster_scoped:expr) => {
        SearchableKind {
            label: $label,
            cluster_scoped: $cluster_scoped,
            coordinates: Coordinates::Served {
                group: "gateway.networking.k8s.io",
                plural: $plural,
            },
        }
    };
}

/// Everything the search can look at, and what an unqualified query hits:
/// every kind the app has a type for. Events are left out, turning over by
/// the thousand with names nobody searches by.
pub static SEARCHABLE_KINDS: &[SearchableKind] = &[
    searchable!("Pod", k8s_openapi::api::core::v1::Pod, false),
    searchable!("Deployment", k8s_openapi::api::apps::v1::Deployment, false),
    searchable!(
        "StatefulSet",
        k8s_openapi::api::apps::v1::StatefulSet,
        false
    ),
    searchable!("DaemonSet", k8s_openapi::api::apps::v1::DaemonSet, false),
    searchable!("ReplicaSet", k8s_openapi::api::apps::v1::ReplicaSet, false),
    searchable!("Job", k8s_openapi::api::batch::v1::Job, false),
    searchable!("CronJob", k8s_openapi::api::batch::v1::CronJob, false),
    searchable!(
        "HorizontalPodAutoscaler",
        k8s_openapi::api::autoscaling::v2::HorizontalPodAutoscaler,
        false
    ),
    searchable!(
        "PodDisruptionBudget",
        k8s_openapi::api::policy::v1::PodDisruptionBudget,
        false
    ),
    searchable!("Service", k8s_openapi::api::core::v1::Service, false),
    searchable!("Endpoints", k8s_openapi::api::core::v1::Endpoints, false),
    searchable!(
        "EndpointSlice",
        k8s_openapi::api::discovery::v1::EndpointSlice,
        false
    ),
    searchable!("Ingress", k8s_openapi::api::networking::v1::Ingress, false),
    searchable!(
        "NetworkPolicy",
        k8s_openapi::api::networking::v1::NetworkPolicy,
        false
    ),
    searchable_gateway!("Gateway", "gateways", false),
    searchable_gateway!("GatewayClass", "gatewayclasses", true),
    searchable_gateway!("HTTPRoute", "httproutes", false),
    searchable_gateway!("GRPCRoute", "grpcroutes", false),
    searchable_gateway!("TLSRoute", "tlsroutes", false),
    searchable_gateway!("TCPRoute", "tcproutes", false),
    searchable_gateway!("UDPRoute", "udproutes", false),
    searchable_gateway!("ListenerSet", "listenersets", false),
    searchable_gateway!("BackendTLSPolicy", "backendtlspolicies", false),
    searchable!("ConfigMap", k8s_openapi::api::core::v1::ConfigMap, false),
    searchable!("Secret", k8s_openapi::api::core::v1::Secret, false),
    searchable!(
        "ServiceAccount",
        k8s_openapi::api::core::v1::ServiceAccount,
        false
    ),
    searchable!("Role", k8s_openapi::api::rbac::v1::Role, false),
    searchable!("RoleBinding", k8s_openapi::api::rbac::v1::RoleBinding, false),
    searchable!("ClusterRole", k8s_openapi::api::rbac::v1::ClusterRole, true),
    searchable!(
        "ClusterRoleBinding",
        k8s_openapi::api::rbac::v1::ClusterRoleBinding,
        true
    ),
    searchable!(
        "PersistentVolumeClaim",
        k8s_openapi::api::core::v1::PersistentVolumeClaim,
        false
    ),
    searchable!(
        "PersistentVolume",
        k8s_openapi::api::core::v1::PersistentVolume,
        true
    ),
    searchable!(
        "StorageClass",
        k8s_openapi::api::storage::v1::StorageClass,
        true
    ),
    searchable!("Lease", k8s_openapi::api::coordination::v1::Lease, false),
    searchable!("Node", k8s_openapi::api::core::v1::Node, true),
    searchable!("Namespace", k8s_openapi::api::core::v1::Namespace, true),
    searchable!(
        "CustomResourceDefinition",
        k8s_openapi::apiextensions_apiserver::pkg::apis::apiextensions::v1::CustomResourceDefinition,
        true
    ),
];
