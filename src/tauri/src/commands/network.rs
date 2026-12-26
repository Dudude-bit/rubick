//! Network-related Tauri commands
//!
//! Commands for managing Ingresses and Endpoints.

use std::collections::{BTreeMap, BTreeSet, HashMap};

use crate::error::{Error, Result};
use crate::resources::{
    published, ChainStop, EndpointsInfo, Existence, IngressDefaultBackend, IngressInfo,
    IngressRule, IngressTlsConfig, ListUnread, NetworkPolicyInfo, NotServing, ObjectRef,
    PolicyDoor, Selector, ServiceInfo, ServicePublished,
};
use crate::state::parts::Reply;
use crate::state::{AppState, Here};
use k8s_openapi::api::apps::v1::{Deployment, ReplicaSet, StatefulSet};
use k8s_openapi::api::core::v1::{Endpoints, Event, Pod, Service};
use k8s_openapi::api::discovery::v1::EndpointSlice;
use k8s_openapi::api::networking::v1::{Ingress, NetworkPolicy};
use kube::api::ListParams;
use kube::ResourceExt;
use serde::Serialize;
use tauri::State;

use crate::commands::filters::ResourceFilters;
use crate::commands::helpers::{
    across, api_in, delete_resource, get_resource_info, list_in_scope, list_resource_infos,
    ResourceContext, Scoped,
};
use crate::commands::other_policies::Discovery;
use crate::commands::overview::OverviewUnread;

/// List Ingresses
#[tauri::command]
pub async fn list_ingresses(
    filters: Option<ResourceFilters>,
    state: State<'_, AppState>,
) -> Result<Vec<IngressInfo>> {
    crate::client::clock::timed(
        &state.perf,
        "listIngresses",
        list_resource_infos::<Ingress, IngressInfo>(filters, state.clone()),
    )
    .await
}

list_in_scope!(list_ingresses_in, Ingress, IngressInfo);

/// What `ingressHealthOf` reads of an Ingress: its row without the labels,
/// the annotations and the TLS host summary, which are most of its weight.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IngressHealthInput {
    pub name: String,
    pub namespace: String,
    pub class_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub class_annotated: Option<bool>,
    pub rules: Vec<IngressRule>,
    pub default_backend: Option<IngressDefaultBackend>,
    pub load_balancer_ips: Vec<String>,
    pub tls_configs: Vec<IngressTlsConfig>,
}

impl From<&Ingress> for IngressHealthInput {
    fn from(ingress: &Ingress) -> Self {
        let info = IngressInfo::from(ingress);
        Self {
            name: info.name,
            namespace: info.namespace,
            class_name: info.class_name,
            class_annotated: info.class_annotated,
            rules: info.rules,
            default_backend: info.default_backend,
            load_balancer_ips: info.load_balancer_ips,
            tls_configs: info.tls_configs,
        }
    }
}

list_in_scope!(list_ingress_health_inputs, Ingress, IngressHealthInput);

/// Every `NetworkPolicy` in scope, with how many pods each one actually picks.
///
/// The count is the whole reason this is not `list_in_scope!`. A policy
/// whose `podSelector` matches nothing is accepted, listed, and protects
/// nothing, and no other screen in this app can say so: the selector is in
/// one object and the labels are in another. One pod list per namespace read
/// answers it for every policy there at once, the same arithmetic
/// `list_service_endpoints` does above.
///
/// **A refused pod list leaves the count `None`, never zero.** Zero is the
/// finding this page exists for; a reader without `list pods` must not be
/// handed it.
#[tauri::command]
pub async fn list_network_policies_in(
    scope: Option<Vec<String>>,
    state: State<'_, AppState>,
) -> Result<Scoped<NetworkPolicyInfo>> {
    let client = (*state.current_client()?).clone();
    crate::client::clock::timed(
        &state.perf,
        "listNetworkPoliciesIn",
        across(scope, |reach| policies_in(client.clone(), reach)),
    )
    .await
}

async fn policies_in(
    client: kube::Client,
    reach: Option<String>,
) -> Result<Vec<NetworkPolicyInfo>> {
    let params = ListParams::default();
    let policies_api = api_in::<NetworkPolicy>(&client, reach.as_deref());
    let pods_api = api_in::<Pod>(&client, reach.as_deref());
    // Metadata only: the question is which labels a pod carries, and the
    // bodies are the whole weight of a pod list on a cluster with ten
    // thousand of them — pulled on every poll of this page.
    let (policies, pods) =
        tokio::join!(policies_api.list(&params), pods_api.list_metadata(&params));
    let policies = policies?.items;
    let pods = pods.ok().map(|list| list.items);

    Ok(crate::resources::joined_to_pods(&policies, pods.as_deref()))
}

/// One `NetworkPolicy`, with the same pod count the list carries.
///
/// The count is read here too rather than carried over from the list: the
/// detail page is reachable by a pasted link, and a page that could only
/// count when the list had been opened first would show a blank where the
/// list showed a number.
#[tauri::command]
pub async fn get_network_policy(
    name: String,
    namespace: Option<String>,
    state: State<'_, AppState>,
) -> Result<NetworkPolicyInfo> {
    crate::validation::validate_dns_subdomain(&name)?;
    let ctx = ResourceContext::for_command(&state, namespace)?;
    crate::client::clock::timed(&state.perf, "getNetworkPolicy", async {
        let policy = ctx.namespaced_api::<NetworkPolicy>().get(&name).await?;
        let mut info = NetworkPolicyInfo::from(&policy);

        let selector = policy.spec.as_ref().and_then(|s| s.pod_selector.as_ref());
        // A refused pod list leaves the count `None`, never zero. Zero is the
        // finding this page exists for; a reader without `list pods` must not be
        // handed it.
        if let Ok(pods) = ctx
            .namespaced_api::<Pod>()
            .list_metadata(&ListParams::default())
            .await
        {
            info.join(selector, &pods.items.iter().collect::<Vec<_>>());
        }
        Ok(info)
    })
    .await
}

/// Delete a `NetworkPolicy`
#[tauri::command]
pub async fn delete_network_policy(
    name: String,
    namespace: Option<String>,
    expected_uid: String,
    state: State<'_, AppState>,
) -> Result<()> {
    delete_resource::<NetworkPolicy>(name, namespace, state, expected_uid, None).await
}

list_in_scope!(list_endpoints_in, Endpoints, EndpointsInfo);

/// What every Service in scope publishes, read off its own `EndpointSlices`.
///
/// One list of slices per scope, grouped by the `kubernetes.io/service-name`
/// label the controllers write — the answer for two hundred Services is two
/// lists and a pass over memory, not two hundred requests. Counts and the
/// source only: the endpoint rows are the Service page's business, and every
/// other caller here wants to know whether an address takes traffic.
#[tauri::command]
pub async fn list_service_endpoints(
    namespace: Option<String>,
    state: State<'_, AppState>,
) -> Result<Reply<Vec<ServicePublished>>> {
    crate::client::clock::timed(
        &state.perf,
        "listServiceEndpoints",
        service_reply(&state, async |here| {
            let ctx = ResourceContext::held(&here.client, namespace, false)?;
            Ok(published_in(&ctx, state.discovery(&here.context)).await?.1)
        }),
    )
    .await
}

async fn service_reply<T: Serialize>(
    state: &AppState,
    read: impl AsyncFnOnce(&Here<'_>) -> Result<T>,
) -> Result<Reply<T>> {
    let here = match state.here() {
        Ok(here) => here,
        Err(error) => return state.replies.deliver(String::new(), Err(error)),
    };
    let sending = state.replies.service(here.context.clone());
    let result = read(&here).await;
    if let Err(error) = here.check_client() {
        return state.replies.deliver(here.context, Err(error));
    }
    sending.deliver(result)
}

/// Every Service in scope and what each publishes.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceBacking {
    pub services: Vec<ServiceInfo>,
    pub published: Vec<ServicePublished>,
    /// When its lists were asked for: an answer read from them is no newer.
    pub read_at: chrono::DateTime<chrono::Utc>,
}

/// The Services and their answers from one list of each — what every routing
/// page reads to say what is behind a route, without listing Services twice.
#[tauri::command]
pub async fn list_service_backing(
    namespace: Option<String>,
    state: State<'_, AppState>,
) -> Result<Reply<ServiceBacking>> {
    crate::client::clock::timed(
        &state.perf,
        "listServiceBacking",
        service_reply(&state, async |here| {
            let ctx = ResourceContext::held(&here.client, namespace, false)?;
            let read_at = chrono::Utc::now();
            let (services, published, ..) =
                published_in(&ctx, state.discovery(&here.context)).await?;
            Ok(ServiceBacking {
                services: services.iter().map(ServiceInfo::from).collect(),
                published,
                read_at,
            })
        }),
    )
    .await
}

/// One namespace's Services as their health verdict reads them.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceHealthInputs {
    pub namespace: String,
    pub groups: Vec<ServiceHealthGroup>,
    /// The /24 (IPv4) or /64 (IPv6) of every endpoint address here: a
    /// superset of any one Service's, so an egress ipBlock that misses them
    /// all misses its pods. Empty past [`NETWORKS_KEPT`], as where there is
    /// no address: no block is then judged against it.
    pub networks: Vec<String>,
    /// The reads behind this namespace's verdicts that failed. Empty where
    /// none did, which is what absence means: it lists failures.
    pub unread: Vec<OverviewUnread>,
}

/// What `serviceHealthOf` reads of a Service and of what it publishes, and
/// nothing else, once for every Service in the namespace that reads the same.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceHealthGroup {
    pub names: Vec<String>,
    pub type_: String,
    pub selectorless: bool,
    pub ready: i32,
    pub draining: i32,
    pub not_ready: i32,
    pub unrouted: i32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stop: Option<ChainStop>,
    /// The TCP ports its pods take connections on, which a controller's
    /// egress policies are judged against.
    pub targets: Vec<i32>,
    /// Only a guarded or an unread door: an open one refuses nobody.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub door: Option<PolicyDoor>,
}

impl ServiceHealthGroup {
    /// A stop or a door belongs to its Service, so a Service with one stands alone.
    fn reads_like(&self, other: &Self) -> bool {
        self.stop.is_none()
            && other.stop.is_none()
            && self.door == other.door
            && !matches!(
                self.door,
                Some(PolicyDoor::Guarded { .. } | PolicyDoor::Overlaid { .. })
            )
            && self.targets == other.targets
            && self.type_ == other.type_
            && self.selectorless == other.selectorless
            && (self.ready, self.draining, self.not_ready, self.unrouted)
                == (other.ready, other.draining, other.not_ready, other.unrouted)
    }
}

/// The Services of a scope as their health verdict reads them, for the count
/// the shell keeps on every screen. `list_service_backing` carries each
/// Service whole, about 1.3 KiB apiece, past the IPC target at two hundred.
#[tauri::command]
pub async fn list_service_health_inputs(
    scope: Option<Vec<String>>,
    state: State<'_, AppState>,
) -> Result<Reply<Scoped<ServiceHealthInputs>>> {
    crate::client::clock::timed(
        &state.perf,
        "listServiceHealthInputs",
        service_reply(&state, async |here| health_in(&state, here, scope).await),
    )
    .await
}

/// See [`list_service_health_inputs`].
pub async fn service_health_inputs(
    state: &AppState,
    scope: Option<Vec<String>>,
) -> Result<Scoped<ServiceHealthInputs>> {
    health_in(state, &state.here()?, scope).await
}

async fn health_in(
    state: &AppState,
    here: &Here<'_>,
    scope: Option<Vec<String>>,
) -> Result<Scoped<ServiceHealthInputs>> {
    let discovery = state.discovery(&here.context);
    across(scope, |reach| {
        health_inputs_in((*here.client).clone(), reach, discovery)
    })
    .await
}

async fn health_inputs_in(
    client: kube::Client,
    reach: Option<String>,
    discovery: Discovery<'_>,
) -> Result<Vec<ServiceHealthInputs>> {
    let ctx = ResourceContext {
        client,
        namespace: reach,
    };
    let (services, published, networks, unread) = published_in(&ctx, discovery).await?;
    Ok(with_unread(
        health_inputs_of(&services, published, &networks),
        &unread,
    ))
}

/// Each namespace's answer beside the reads behind its verdicts that failed.
fn with_unread(
    mut inputs: Vec<ServiceHealthInputs>,
    unread: &[OverviewUnread],
) -> Vec<ServiceHealthInputs> {
    for each in &mut inputs {
        each.unread = unread
            .iter()
            .filter(|entry| entry.namespace.as_deref() == Some(each.namespace.as_str()))
            .cloned()
            .collect();
    }
    inputs
}

/// The slices say that no address of a Service is ready, or that it has
/// none, never why; the pods it selects do, and its page reads them. Asked
/// only in a namespace with such a Service, so a scope of healthy ones costs
/// no more than before, and in one round beside the workloads that say
/// whether those pods are only waiting, or scaled to zero or refused them
/// where the selector matches none: one read of each kind per namespace, whatever the number of
/// Services in it. A list that fails leaves the answer it would have
/// sharpened as it was, and is handed back by kind and namespace.
async fn with_unready_cause(
    client: &kube::Client,
    services: &[Service],
    published: Vec<ServicePublished>,
) -> (Vec<ServicePublished>, Vec<OverviewUnread>) {
    let asked = unexplained_namespaces(services, &published);
    if asked.is_empty() {
        return (published, Vec::new());
    }
    let reads = asked.into_iter().map(|ns| async move {
        let params = ListParams::default();
        let pods: kube::Api<Pod> = kube::Api::namespaced(client.clone(), &ns);
        let deployments: kube::Api<Deployment> = kube::Api::namespaced(client.clone(), &ns);
        let sets: kube::Api<StatefulSet> = kube::Api::namespaced(client.clone(), &ns);
        let replica_sets: kube::Api<ReplicaSet> = kube::Api::namespaced(client.clone(), &ns);
        let events: kube::Api<Event> = kube::Api::namespaced(client.clone(), &ns);
        let refused = ListParams::default().fields("type=Warning,reason=FailedCreate");
        let (pods, deployments, sets, replica_sets, refusals) = tokio::join!(
            pods.list(&params),
            deployments.list(&params),
            sets.list(&params),
            replica_sets.list(&params),
            events.list(&refused)
        );
        let mut unread = Vec::new();
        let read = Behind {
            pods: kept("Pod", &ns, pods, &mut unread),
            deployments: kept("Deployment", &ns, deployments, &mut unread),
            sets: kept("StatefulSet", &ns, sets, &mut unread),
            replica_sets: kept("ReplicaSet", &ns, replica_sets, &mut unread),
            refusals: kept("Event", &ns, refusals, &mut unread),
        };
        (ns, read, unread)
    });
    let mut unread = Vec::new();
    let read: HashMap<String, Behind> = futures::future::join_all(reads)
        .await
        .into_iter()
        .map(|(ns, read, lost)| {
            unread.extend(lost);
            (ns, read)
        })
        .collect();
    let now = chrono::Utc::now();
    let mut published: Vec<ServicePublished> = services
        .iter()
        .zip(published)
        .map(
            |(svc, published)| match read.get(&svc.namespace().unwrap_or_default()) {
                Some(behind) if unexplained(&published) => explained(svc, published, behind, now),
                _ => published,
            },
        )
        .collect();
    crate::commands::events::with_kubelet_words(
        client,
        services
            .iter()
            .zip(published.iter_mut())
            .filter_map(|(svc, entry)| {
                Some((svc.metadata.namespace.as_deref()?, entry.stop.as_mut()?))
            }),
    )
    .await;
    (published, unread)
}

/// A list's items, or its failure written down.
fn kept<K: Clone>(
    kind: &str,
    namespace: &str,
    answer: kube::Result<kube::core::ObjectList<K>>,
    unread: &mut Vec<OverviewUnread>,
) -> Option<Vec<K>> {
    match answer {
        Ok(list) => Some(list.items),
        Err(error) => {
            unread.push(OverviewUnread::of(
                kind,
                Some(namespace),
                &Error::from(error),
            ));
            None
        }
    }
}

/// What one namespace answered for the Services in it the slices left
/// unexplained. `None` is a list that failed.
struct Behind {
    pods: Option<Vec<Pod>>,
    deployments: Option<Vec<Deployment>>,
    sets: Option<Vec<StatefulSet>>,
    replica_sets: Option<Vec<ReplicaSet>>,
    refusals: Option<Vec<Event>>,
}

fn unexplained(published: &ServicePublished) -> bool {
    matches!(
        published.stop,
        Some(
            ChainStop::NoneReady {
                why: NotServing::InSlices,
                ..
            } | ChainStop::PublishesNothingYet { .. }
        )
    )
}

fn unexplained_namespaces(
    services: &[Service],
    published: &[ServicePublished],
) -> BTreeSet<String> {
    services
        .iter()
        .zip(published)
        .filter(|(_, published)| unexplained(published))
        .map(|(svc, _)| svc.namespace().unwrap_or_default())
        .collect()
}

/// A Service the slices left unexplained, said as its pods and the
/// workloads behind them read: none ready or none published with what each
/// waits on, and a selector matching no pod with whether it is scaled to
/// zero and which pods carry the most of it.
fn explained(
    svc: &Service,
    published: ServicePublished,
    behind: &Behind,
    now: chrono::DateTime<chrono::Utc>,
) -> ServicePublished {
    let selector = svc
        .spec
        .as_ref()
        .and_then(|s| s.selector.clone())
        .unwrap_or_default();
    let selected: Option<Vec<&Pod>> = behind.pods.as_ref().map(|pods| {
        pods.iter()
            .filter(|pod| Selector::Equality(&selector).matches(pod.labels()) == Some(true))
            .collect()
    });
    let published = match &selected {
        Some(selected) => published.with_stop(svc, Some(selected)),
        None => published,
    };
    let refusals = behind
        .refusals
        .as_deref()
        .zip(behind.pods.as_deref())
        .map(|(events, pods)| published::Refusals { events, pods });
    let (deployments, sets) = (
        behind.deployments.as_deref().unwrap_or_default(),
        behind.sets.as_deref().unwrap_or_default(),
    );
    let all_read = behind.deployments.is_some() && behind.sets.is_some();
    let waiting = published::makers(deployments, sets, behind.replica_sets.as_deref(), refusals);
    let published = published.with_workloads(svc, &waiting, all_read, selected.as_deref(), now);
    if !matches!(published.stop, Some(ChainStop::SelectsNothing { .. })) {
        return published;
    }
    published
        .with_makers(
            svc,
            &published::makers(deployments, sets, None, refusals),
            all_read,
        )
        .with_near_miss(svc, behind.pods.as_deref().unwrap_or_default())
}

fn health_inputs_of(
    services: &[Service],
    published: Vec<ServicePublished>,
    networks: &Networks,
) -> Vec<ServiceHealthInputs> {
    let mut by_namespace: BTreeMap<String, Vec<ServiceHealthGroup>> = BTreeMap::new();
    for (service, published) in services.iter().zip(published) {
        let spec = service.spec.as_ref();
        let read = ServiceHealthGroup {
            names: vec![service.name_any()],
            type_: spec
                .and_then(|s| s.type_.clone())
                .unwrap_or_else(|| "ClusterIP".to_string()),
            selectorless: spec
                .and_then(|s| s.selector.as_ref())
                .is_none_or(BTreeMap::is_empty),
            ready: published.ready,
            draining: published.draining,
            not_ready: published.not_ready,
            unrouted: published.unrouted,
            targets: published
                .ports
                .iter()
                .filter(|port| port.protocol == "TCP")
                .filter_map(|port| port.port)
                .collect::<BTreeSet<_>>()
                .into_iter()
                .collect(),
            stop: published.stop,
            door: published
                .door
                .filter(|door| !matches!(door, PolicyDoor::Open)),
        };
        let groups = by_namespace
            .entry(service.namespace().unwrap_or_default())
            .or_default();
        match groups.iter_mut().find(|group| group.reads_like(&read)) {
            Some(group) => group.names.extend(read.names),
            None => groups.push(read),
        }
    }
    by_namespace
        .into_iter()
        .map(|(namespace, groups)| ServiceHealthInputs {
            unread: Vec::new(),
            networks: networks
                .get(&namespace)
                .filter(|here| here.len() <= NETWORKS_KEPT)
                .map(|here| here.iter().cloned().collect())
                .unwrap_or_default(),
            namespace,
            groups,
        })
        .collect()
}

fn network_of(address: std::net::IpAddr) -> String {
    match address {
        std::net::IpAddr::V4(v4) => {
            let [a, b, c, _] = v4.octets();
            format!("{a}.{b}.{c}.0/24")
        }
        std::net::IpAddr::V6(v6) => {
            let [a, b, c, d, ..] = v6.segments();
            format!("{a:x}:{b:x}:{c:x}:{d:x}::/64")
        }
    }
}

async fn published_in(
    ctx: &ResourceContext,
    discovery: Discovery<'_>,
) -> Result<(
    Vec<Service>,
    Vec<ServicePublished>,
    Networks,
    Vec<OverviewUnread>,
)> {
    let params = ListParams::default();
    let services_api = ctx.namespaced_or_cluster_api::<Service>();
    let slices_api = ctx.namespaced_or_cluster_api::<EndpointSlice>();
    let policies_api = ctx.namespaced_or_cluster_api::<NetworkPolicy>();
    let (services, slices, policies, others) = Box::pin(async {
        tokio::join!(
            services_api.list(&params),
            slices_api.list(&params),
            policies_api.list(&params),
            discovery.other_policies(&ctx.client, ctx.namespace.as_deref())
        )
    })
    .await;
    let services = services?.items;
    let policies = policies
        .map(|list| list.items)
        .map_err(|error| ListUnread::from(Error::from(error)));

    // A cluster below 1.21 serves no `discovery.k8s.io/v1` at all, so the
    // legacy object answers and the reader is told which one did.
    let Ok(slices) = slices else {
        let legacy = ctx
            .namespaced_or_cluster_api::<Endpoints>()
            .list(&params)
            .await?
            .items;
        let published = services
            .iter()
            .map(|svc| {
                published::from_legacy(
                    svc,
                    service_ref(svc),
                    legacy.iter().find(|ep| {
                        ep.name_any() == svc.name_any() && ep.namespace() == svc.namespace()
                    }),
                )
                .with_stop(svc, None)
                .with_policies(svc, policies.as_deref(), &others)
                .summary()
            })
            .collect();
        let (published, unread) = with_unready_cause(&ctx.client, &services, published).await;
        return Ok((services, published, legacy_networks(&legacy), unread));
    };

    let published = published_from_slices(&services, &slices.items)
        .into_iter()
        .zip(&services)
        .map(|(published, svc)| published.with_policies(svc, policies.as_deref(), &others))
        .collect();
    let (published, unread) = with_unready_cause(&ctx.client, &services, published).await;
    Ok((services, published, networks_of(&slices.items), unread))
}

/// The /24 (IPv4) or /64 (IPv6) of every address listed, by namespace.
type Networks = BTreeMap<String, BTreeSet<String>>;

/// The most networks one namespace's answer names. Pods on four hundred
/// nodes sit in four hundred of them, and a hundred such namespaces would
/// put 700 KiB of addresses into one answer; past this none are sent.
const NETWORKS_KEPT: usize = 64;

/// Every address the slices list, ready or not. Read off the slices and not
/// off what each Service publishes: that is cut to one address apiece before
/// it gets here, and one address is not where a Service's pods sit.
fn networks_of(slices: &[EndpointSlice]) -> Networks {
    let mut networks = Networks::new();
    for slice in slices {
        let addresses = slice
            .endpoints
            .iter()
            .flat_map(|endpoint| &endpoint.addresses)
            .filter_map(|address| address.parse().ok());
        networks
            .entry(slice.namespace().unwrap_or_default())
            .or_default()
            .extend(addresses.map(network_of));
    }
    networks
}

fn legacy_networks(endpoints: &[Endpoints]) -> Networks {
    let mut networks = Networks::new();
    for object in endpoints {
        let addresses = object
            .subsets
            .iter()
            .flatten()
            .flat_map(|subset| {
                let ready = subset.addresses.iter().flatten();
                ready.chain(subset.not_ready_addresses.iter().flatten())
            })
            .filter_map(|address| address.ip.parse().ok());
        networks
            .entry(object.namespace().unwrap_or_default())
            .or_default()
            .extend(addresses.map(network_of));
    }
    networks
}

fn published_from_slices(services: &[Service], slices: &[EndpointSlice]) -> Vec<ServicePublished> {
    let mut by_service: HashMap<(String, String), Vec<&EndpointSlice>> = HashMap::new();
    for slice in slices {
        let Some(name) = slice.labels().get(published::SERVICE_NAME_LABEL) else {
            continue;
        };
        by_service
            .entry((slice.namespace().unwrap_or_default(), name.clone()))
            .or_default()
            .push(slice);
    }

    services
        .iter()
        .map(|svc| {
            let key = (svc.namespace().unwrap_or_default(), svc.name_any());
            published::from_slices(
                svc,
                service_ref(svc),
                by_service.get(&key).map_or(&[][..], Vec::as_slice),
                &[],
            )
            .with_stop(svc, None)
            .summary()
        })
        .collect()
}

fn service_ref(svc: &Service) -> ObjectRef {
    ObjectRef::new(
        "Service",
        &svc.name_any(),
        svc.namespace(),
        Existence::Present,
    )
}

/// Get a single Ingress by name
#[tauri::command]
pub async fn get_ingress(
    name: String,
    namespace: Option<String>,
    state: State<'_, AppState>,
) -> Result<IngressInfo> {
    crate::client::clock::timed(
        &state.perf,
        "getIngress",
        get_resource_info::<Ingress, IngressInfo>(name, namespace, state.clone()),
    )
    .await
}

/// Which controller will pick an Ingress up — including "none will".
///
/// An Ingress object is a request, not a fact: something has to claim it.
/// An `ingressClassName` no running controller claims looks perfectly
/// configured — correct YAML, no events, no error — and is simply never
/// served. `IngressClass` is a built-in kind, so this is core.
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IngressClassBinding {
    /// `spec.ingressClassName`, or `None` where the Ingress named none and
    /// is relying on the cluster's default.
    pub requested: Option<String>,
    /// The `IngressClass` that answers for it.
    pub resolved: Option<String>,
    /// `spec.controller` on that class — the implementation, in its own
    /// words, which is the part that says whether it is Traefik or nginx.
    pub controller: Option<String>,
    /// Whether `resolved` was found through the default-class annotation
    /// rather than by name.
    pub via_default: bool,
    /// Every class this cluster has. Named so an unmatched request can say
    /// what it could have asked for instead — and carrying each class's own
    /// controller, so a caller asking "which classes does *this* controller
    /// claim" gets its answer from this list rather than from one further
    /// call per class, each of which would list the same collection again.
    pub available: Vec<IngressClassSummary>,
}

/// One `IngressClass`, and the controller that answers for it.
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IngressClassSummary {
    pub name: String,
    /// `spec.controller`. Optional because the field is, though a class
    /// without one is claimed by nothing.
    pub controller: Option<String>,
    /// Carries the default-class annotation, so an Ingress that names no
    /// class lands here.
    pub is_default: bool,
    /// `spec.parameters`: the controller-specific object the class names.
    pub parameters: Option<IngressClassParameters>,
}

/// An `IngressClass`'s `spec.parameters`, as written.
#[derive(Debug, Clone, Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IngressClassParameters {
    pub api_group: Option<String>,
    pub kind: String,
    pub name: String,
    pub scope: Option<String>,
    pub namespace: Option<String>,
}

const DEFAULT_CLASS_ANNOTATION: &str = "ingressclass.kubernetes.io/is-default-class";

fn is_default(c: &k8s_openapi::api::networking::v1::IngressClass) -> bool {
    c.annotations()
        .get(DEFAULT_CLASS_ANNOTATION)
        .map(String::as_str)
        == Some("true")
}

fn summary_of(c: &k8s_openapi::api::networking::v1::IngressClass) -> IngressClassSummary {
    IngressClassSummary {
        name: c.name_any(),
        controller: c.spec.as_ref().and_then(|s| s.controller.clone()),
        is_default: is_default(c),
        parameters: c
            .spec
            .as_ref()
            .and_then(|s| s.parameters.as_ref())
            .map(|p| IngressClassParameters {
                api_group: p.api_group.clone(),
                kind: p.kind.clone(),
                name: p.name.clone(),
                scope: p.scope.clone(),
                namespace: p.namespace.clone(),
            }),
    }
}

#[tauri::command]
pub async fn resolve_ingress_class(
    class_name: Option<String>,
    state: State<'_, AppState>,
) -> Result<IngressClassBinding> {
    use kube::ResourceExt;

    let classes = crate::client::clock::timed(
        &state.perf,
        "resolveIngressClass",
        crate::commands::helpers::list_cluster_resources::<
            k8s_openapi::api::networking::v1::IngressClass,
        >(state.clone(), None, None, None),
    )
    .await?;

    let available: Vec<IngressClassSummary> = classes.items.iter().map(summary_of).collect();

    let (matched, via_default) = match &class_name {
        Some(wanted) => (
            classes.items.iter().find(|c| c.name_any() == *wanted),
            false,
        ),
        None => (classes.items.iter().find(|c| is_default(c)), true),
    };

    Ok(IngressClassBinding {
        requested: class_name,
        resolved: matched.map(ResourceExt::name_any),
        controller: matched.and_then(|c| c.spec.as_ref()?.controller.clone()),
        via_default: via_default && matched.is_some(),
        available,
    })
}

/// Delete an Ingress
#[tauri::command]
pub async fn delete_ingress(
    name: String,
    namespace: Option<String>,
    expected_uid: String,
    state: State<'_, AppState>,
) -> Result<()> {
    delete_resource::<Ingress>(name, namespace, state, expected_uid, None).await
}

/// Get a single Endpoints resource by name
#[tauri::command]
pub async fn get_endpoints(
    name: String,
    namespace: Option<String>,
    state: State<'_, AppState>,
) -> Result<EndpointsInfo> {
    crate::client::clock::timed(
        &state.perf,
        "getEndpoints",
        get_resource_info::<Endpoints, EndpointsInfo>(name, namespace, state.clone()),
    )
    .await
}

/// Delete an Endpoints resource
#[tauri::command]
pub async fn delete_endpoints(
    name: String,
    namespace: Option<String>,
    expected_uid: String,
    state: State<'_, AppState>,
) -> Result<()> {
    delete_resource::<Endpoints>(name, namespace, state, expected_uid, None).await
}

#[cfg(test)]
mod tests {
    use crate::client::served::ServedIndex;

    /// Discovery nobody has read yet, for a fake cluster that serves none.
    fn undiscovered() -> Discovery<'static> {
        Discovery {
            served: Box::leak(Box::default()),
            context: "fake",
        }
    }
    use super::*;
    use crate::state::perf::{wire_len, IPC_LIMIT_BYTES, IPC_TARGET_BYTES};
    use k8s_openapi::api::core::v1::{ObjectReference, ServicePort, ServiceSpec};
    use k8s_openapi::api::discovery::v1::{Endpoint, EndpointConditions, EndpointPort};
    use k8s_openapi::apimachinery::pkg::util::intstr::IntOrString;
    use kube::core::ObjectMeta;

    /// A refusal can be larger than the list. Losing the response must never produce an empty success.
    #[tokio::test]
    async fn a_large_service_refusal_reaches_the_reader_in_full() {
        use crate::client::served::test_server::connected;
        let words = "д".repeat(275 * 1024);
        for (status, reason, code) in [
            (403, "Forbidden", "PERMISSION_DENIED"),
            (401, "Unauthorized", "CREDENTIALS_EXPIRED"),
        ] {
            let body=serde_json::json!({"apiVersion":"v1","kind":"Status","status":"Failure","code":status,"reason":reason,"message":words}).to_string();
            let (state, _) = connected(ServedIndex::default(), move |path, _| {
                if path.ends_with("/services") {
                    (status, body.clone())
                } else {
                    (404, "{}".to_string())
                }
            })
            .await;
            let read = || service_health_inputs(&state, Some(vec!["shop".into()]));
            let failure = read().await.unwrap_err();
            assert_eq!(failure.code(), code);
            assert!(wire_len(&failure) > IPC_LIMIT_BYTES);
            let wire = serde_json::to_string(&failure).unwrap();
            let result = service_reply(&state, async |here| {
                health_in(&state, here, Some(vec!["shop".into()])).await
            })
            .await
            .unwrap();
            assert!(
                wire_len(&result) <= IPC_TARGET_BYTES,
                "{code} took {} bytes",
                wire.len()
            );
            let Reply::Parts { delivery } = result else {
                panic!("inline")
            };
            assert_eq!(delivery.failure.as_deref(), Some(code));
            let measures = crate::state::parts::tests::collect(&state.replies, &delivery.id, &wire);
            eprintln!(
                "{code} {} B, {} parts, {} B largest",
                wire.len(),
                measures.0,
                measures.1
            );
            assert!(measures.0 > 1);
        }
    }

    /// Renewing the same name during a read must not leave the old answer in the delivery queue.
    #[tokio::test]
    async fn a_service_reply_does_not_outlive_its_client() {
        use crate::client::served::test_server::{answering, connected};
        let (state, _) = connected(ServedIndex::default(), |_, _| (404, "{}".to_string())).await;
        let (new_client, _) = answering(|_, _| (404, "{}".to_string())).await;
        let result = service_reply(&state, async |_| {
            state
                .client_manager
                .install("fake", std::sync::Arc::new(new_client), None);
            state.client_renewed("fake");
            Ok(vec!["old".repeat(IPC_TARGET_BYTES)])
        })
        .await;
        assert!(matches!(result, Err(Error::NotConnected(_))));
    }

    const APPS: [&str; 8] = [
        "checkout-api",
        "payments-gateway",
        "inventory-worker",
        "orders-db-proxy",
        "notifications",
        "search-indexer",
        "storefront-web",
        "auth-session-cache",
    ];

    fn map(pairs: &[(&str, &str)]) -> BTreeMap<String, String> {
        pairs
            .iter()
            .map(|(k, v)| ((*k).to_string(), (*v).to_string()))
            .collect()
    }

    /// Helm-shaped Services in fifty namespaces with one to four addresses,
    /// none of them ready where `down` says so.
    fn synthetic(n: usize, down: impl Fn(usize) -> bool) -> (Vec<Service>, Vec<EndpointSlice>) {
        (0..n)
            .map(|i| {
                let app = APPS[i % APPS.len()];
                let name = format!("{app}-{i:04}");
                let namespace = format!("team-{:02}", i % 50);
                let service = Service {
                    metadata: ObjectMeta {
                        name: Some(name.clone()),
                        namespace: Some(namespace.clone()),
                        uid: Some(format!("7d0f3c2a-{i:04}-4b1e-9a6f-2c8d5e7b1a90")),
                        labels: Some(map(&[
                            ("app.kubernetes.io/name", app),
                            ("app.kubernetes.io/instance", &name),
                            ("app.kubernetes.io/managed-by", "Helm"),
                            ("helm.sh/chart", "service-1.4.2"),
                        ])),
                        annotations: Some(map(&[
                            ("meta.helm.sh/release-name", &name),
                            ("meta.helm.sh/release-namespace", &namespace),
                        ])),
                        ..Default::default()
                    },
                    spec: Some(ServiceSpec {
                        type_: Some("ClusterIP".to_string()),
                        cluster_ip: Some(format!("10.96.{}.{}", i / 250, i % 250)),
                        selector: Some(map(&[
                            ("app.kubernetes.io/name", app),
                            ("app.kubernetes.io/instance", &name),
                        ])),
                        ports: Some(vec![ServicePort {
                            name: Some("http".to_string()),
                            port: 80,
                            target_port: Some(IntOrString::String("http".to_string())),
                            protocol: Some("TCP".to_string()),
                            ..Default::default()
                        }]),
                        ..Default::default()
                    }),
                    ..Default::default()
                };
                let up = !down(i);
                let endpoints = (0..=i % 4)
                    .map(|e| Endpoint {
                        addresses: vec![format!("10.244.{}.{}", i / 120, (i * 2 + e) % 250)],
                        conditions: Some(EndpointConditions {
                            ready: Some(up),
                            serving: Some(up),
                            terminating: Some(false),
                        }),
                        node_name: Some(format!("worker-{}", e + 1)),
                        target_ref: Some(ObjectReference {
                            kind: Some("Pod".to_string()),
                            name: Some(format!("{name}-6d8f9c7b5-{e}x2kq")),
                            namespace: Some(namespace.clone()),
                            ..Default::default()
                        }),
                        ..Default::default()
                    })
                    .collect();
                let slice = EndpointSlice {
                    metadata: ObjectMeta {
                        name: Some(format!("{name}-h7x2p")),
                        namespace: Some(namespace),
                        labels: Some(map(&[(published::SERVICE_NAME_LABEL, &name)])),
                        ..Default::default()
                    },
                    address_type: "IPv4".to_string(),
                    endpoints,
                    ports: Some(vec![EndpointPort {
                        name: Some("http".to_string()),
                        port: Some(8080),
                        protocol: Some("TCP".to_string()),
                        ..Default::default()
                    }]),
                };
                (service, slice)
            })
            .unzip()
    }

    fn distinct_ports() -> (Vec<Service>, Vec<EndpointSlice>) {
        let (mut services, mut slices) = synthetic(2000, |_| false);
        for (i, (service, slice)) in services.iter_mut().zip(&mut slices).enumerate() {
            let ports: Vec<_> = ["web", "api", "adm", "rpc", "ops"]
                .into_iter()
                .zip(8080..)
                .map(|(name, port)| ServicePort {
                    name: Some(format!("{name}-{i:04}")),
                    port,
                    protocol: Some("TCP".into()),
                    target_port: Some(IntOrString::Int(port)),
                    ..Default::default()
                })
                .collect();
            slice.ports = Some(
                ports
                    .iter()
                    .map(|p| EndpointPort {
                        name: p.name.clone(),
                        port: Some(p.port),
                        protocol: p.protocol.clone(),
                        ..Default::default()
                    })
                    .collect(),
            );
            service.spec.as_mut().unwrap().ports = Some(ports);
        }
        (services, slices)
    }

    /// Every Service and endpoint must arrive when no two named port sets can share one row.
    #[test]
    fn large_service_answers_keep_every_port_inside_the_message_budget() {
        use crate::state::parts::tests::round_trip;

        let (services, slices) = distinct_ports();
        let published = published_from_slices(&services, &slices);
        let health = Scoped::whole(health_inputs_of(
            &services,
            published.clone(),
            &networks_of(&slices),
        ));
        let backing = ServiceBacking {
            services: services.iter().map(ServiceInfo::from).collect(),
            published,
            read_at: chrono::Utc::now(),
        };
        let sizes = [
            wire_len(&health),
            wire_len(&backing),
            wire_len(&backing.published),
        ];
        eprintln!(
            "2000 Services · 5 ports · bytes: health={} backing={} endpoints={}",
            sizes[0], sizes[1], sizes[2]
        );
        let messages = [
            round_trip(health),
            round_trip(&backing),
            round_trip(&backing.published),
        ];
        eprintln!("2000 Services · parts and largest messages: {messages:?}");
        assert!(sizes[1] > IPC_LIMIT_BYTES);
        for (size, (count, largest)) in sizes.into_iter().zip(messages) {
            assert_eq!(count > 1, size > IPC_TARGET_BYTES);
            assert!(largest <= IPC_TARGET_BYTES);
        }
    }

    /// The shell asks this on every screen. Fails when 2000 Services no
    /// longer fit half the IPC target, the other half being room for names
    /// longer than these twenty characters; the whole `ServiceInfo` passed
    /// the full target at about two hundred.
    #[test]
    fn two_thousand_services_fit_half_the_ipc_target() {
        let (services, slices) = synthetic(2000, |i| i % 50 == 7);
        let published = published_from_slices(&services, &slices);
        let whole = wire_len(&ServiceBacking {
            services: services.iter().map(ServiceInfo::from).collect(),
            published: published.clone(),
            read_at: chrono::Utc::now(),
        });
        let compact = wire_len(&Scoped::whole(health_inputs_of(
            &services,
            published,
            &networks_of(&slices),
        )));
        eprintln!(
            "2000 Services: {} B per Service whole, {} B compact, {compact} B in one message",
            whole / 2000,
            compact / 2000
        );
        assert!(
            compact <= IPC_TARGET_BYTES / 2,
            "{compact} bytes for 2000 Services"
        );
    }

    /// A Service with a stop stands alone, so a scope where nothing is ready
    /// is the most this answer weighs. Fails if that outgrows one message.
    #[test]
    fn two_thousand_services_with_nothing_ready_stay_under_the_ipc_limit() {
        let (services, slices) = synthetic(2000, |_| true);
        let published = published_from_slices(&services, &slices);
        let compact = wire_len(&Scoped::whole(health_inputs_of(
            &services,
            published,
            &networks_of(&slices),
        )));
        eprintln!("2000 Services, none ready: {compact} B in one message");
        assert!(compact < IPC_LIMIT_BYTES, "{compact} bytes");
    }

    /// The compact answer is the full one cut down and grouped, not a second
    /// reading of the cluster. Fails if a count or the stop is read afresh,
    /// if a Service is dropped or doubled, if two Services that read
    /// differently share a group, or if one with no selector or no type is
    /// described differently.
    #[test]
    fn the_compact_answer_is_the_full_one_cut_down() {
        let (mut services, slices) = synthetic(200, |i| i % 50 == 7);
        services[1].spec.as_mut().expect("a spec").selector = None;
        services[2].spec.as_mut().expect("a spec").type_ = None;
        let published = published_from_slices(&services, &slices);
        let inputs = health_inputs_of(&services, published.clone(), &networks_of(&slices));

        assert_eq!(inputs.len(), 50);
        let named: usize = inputs
            .iter()
            .flat_map(|ns| &ns.groups)
            .map(|group| group.names.len())
            .sum();
        assert_eq!(named, services.len());
        let group = |service: &Service| {
            let name = service.name_any();
            inputs
                .iter()
                .find(|ns| Some(&ns.namespace) == service.namespace().as_ref())
                .and_then(|ns| ns.groups.iter().find(|group| group.names.contains(&name)))
                .cloned()
                .expect("a group for every Service")
        };
        for (service, full) in services.iter().zip(&published) {
            let group = group(service);
            assert_eq!(
                (group.ready, group.draining, group.not_ready, group.unrouted),
                (full.ready, full.draining, full.not_ready, full.unrouted)
            );
            assert_eq!(
                serde_json::to_value(&group.stop).expect("json"),
                serde_json::to_value(&full.stop).expect("json")
            );
        }
        assert!(group(&services[7]).stop.is_some());
        assert_eq!(group(&services[7]).names.len(), 1);
        assert!(group(&services[1]).selectorless);
        assert!(!group(&services[0]).selectorless);
        assert_eq!(group(&services[2]).type_, "ClusterIP");
        assert!(group(&services[0]).names.len() > 1);
    }

    /// Sam's `web`: its slice carries no port because `targetPort` names a
    /// port no container declares. The compact answer keeps the stop that
    /// names it, so Needs attention can give the cause the Service page
    /// gives. Fails if the stop or its port names are dropped on the way.
    #[test]
    fn the_compact_answer_keeps_the_port_no_container_declares() {
        let (services, mut slices) = synthetic(1, |_| false);
        slices[0].ports = None;
        let published = published_from_slices(&services, &slices);
        let inputs = health_inputs_of(&services, published, &networks_of(&slices));

        let stop = serde_json::to_value(&inputs[0].groups[0].stop).expect("json");
        assert_eq!(stop["reason"], "publishesNothing");
        assert_eq!(stop["unnamedPorts"], serde_json::json!(["http"]));
    }

    /// The Ingresses list judges a controller at the policies over a
    /// backend's pods from this answer. Fails if a guarded or an unread door
    /// is dropped, if an open one is sent for every Service, or if a Service
    /// with a door shares a group, and so a door, with one that has none.
    #[test]
    fn the_compact_answer_keeps_a_guarded_or_unread_door_and_stands_it_alone() {
        let (services, slices) = synthetic(51, |_| false);
        let mut published = published_from_slices(&services, &slices);
        published[50] = ServicePublished {
            service: published[50].service.clone(),
            ..published[0].clone()
        };
        let team = |door: PolicyDoor| {
            let mut published = published.clone();
            published[0].door = Some(door);
            health_inputs_of(&services, published, &networks_of(&slices))
                .into_iter()
                .find(|ns| ns.namespace == "team-00")
                .expect("team-00")
                .groups
        };
        let guarded = team(PolicyDoor::Guarded {
            isolating: vec!["allow-nginx".into()],
            unsettled: vec![],
            ports: vec![],
        });
        assert_eq!(guarded.len(), 2);
        assert!(guarded
            .iter()
            .any(|group| group.names.len() == 1 && group.door.is_some()));
        let open = team(PolicyDoor::Open);
        assert_eq!(open.len(), 1);
        assert!(open[0].door.is_none());
        let unread = team(PolicyDoor::Unread {
            reason: "networkpolicies is forbidden".into(),
            code: "PERMISSION_DENIED".into(),
        });
        assert_eq!(unread.len(), 2);
        assert!(unread
            .iter()
            .any(|group| group.names.len() == 1
                && matches!(group.door, Some(PolicyDoor::Unread { .. }))));
    }

    /// A controller's egress policies are judged against the TCP ports a
    /// backend's pods take connections on. Fails if the ports are dropped, a
    /// UDP port is counted, or two Services on different ports share a
    /// group, and so one's ports.
    #[test]
    fn the_compact_answer_keeps_the_ports_each_service_is_reached_on() {
        let (services, slices) = synthetic(51, |_| false);
        let mut published = published_from_slices(&services, &slices);
        let port = |port: i32| crate::resources::PublishedPort {
            name: Some("http".to_string()),
            port: Some(port),
            protocol: "TCP".to_string(),
            exposed: true,
        };
        published[0].ports = vec![port(8080)];
        published[50] = ServicePublished {
            service: published[50].service.clone(),
            ports: vec![
                port(9090),
                port(8080),
                port(9090),
                crate::resources::PublishedPort {
                    protocol: "UDP".to_string(),
                    ..port(53)
                },
            ],
            ..published[0].clone()
        };
        let groups = health_inputs_of(&services, published, &networks_of(&slices))
            .into_iter()
            .find(|ns| ns.namespace == "team-00")
            .expect("team-00")
            .groups;
        assert_eq!(groups.len(), 2);
        assert!(groups.iter().any(|group| group.targets == vec![8080]));
        assert!(groups.iter().any(|group| group.targets == vec![8080, 9090]));
    }

    /// An egress ipBlock is judged against the networks a namespace's pods
    /// sit in, and they were read off what each Service publishes after it
    /// was cut to its first address: a block letting the controller reach
    /// the pods in a second subnet read as holding it back, in red. Fails if
    /// an address past a Service's first is dropped, one is kept whole, or
    /// counted under another namespace.
    #[test]
    fn the_compact_answer_keeps_the_networks_each_namespace_s_endpoints_sit_in() {
        let slice = |namespace: &str, addresses: &[&str]| -> EndpointSlice {
            serde_json::from_value(serde_json::json!({
                "metadata": {
                    "name": "web-x", "namespace": namespace,
                    "labels": { "kubernetes.io/service-name": "web" },
                },
                "addressType": "IPv4",
                "ports": [{ "port": 8080, "protocol": "TCP" }],
                "endpoints": addresses
                    .iter()
                    .map(|address| serde_json::json!({
                        "addresses": [address], "conditions": { "ready": true },
                    }))
                    .collect::<Vec<_>>(),
            }))
            .expect("a slice")
        };
        let service: Service = serde_json::from_value(serde_json::json!({
            "metadata": { "name": "web", "namespace": "team-00" },
            "spec": { "selector": { "app": "web" }, "ports": [{ "port": 8080 }] },
        }))
        .expect("a Service");
        let services = vec![service];
        let slices = vec![
            slice("team-00", &["10.42.1.7", "10.42.1.9", "10.42.3.4"]),
            slice("team-00", &["fd00:10:42:3::5"]),
            slice("team-01", &["10.42.9.1"]),
        ];
        let published = published_from_slices(&services, &slices);
        assert_eq!(published[0].endpoints.len(), 1, "cut to one address");
        let networks = health_inputs_of(&services, published, &networks_of(&slices))
            .into_iter()
            .find(|ns| ns.namespace == "team-00")
            .expect("team-00")
            .networks;
        assert_eq!(
            networks,
            vec!["10.42.1.0/24", "10.42.3.0/24", "fd00:10:42:3::/64"]
        );
    }

    /// One answer carries every namespace, and a namespace on every node
    /// names a network per node. Fails if a namespace past the cap still
    /// sends them, or sends some of them: a block is judged against all of a
    /// namespace's networks or none.
    #[test]
    fn a_namespace_in_more_networks_than_one_answer_holds_sends_none() {
        let service: Service = serde_json::from_value(serde_json::json!({
            "metadata": { "name": "web", "namespace": "team-00" },
            "spec": { "selector": { "app": "web" } },
        }))
        .expect("a Service");
        let spread = |count: usize| -> Networks {
            let here = (0..count).map(|node| format!("10.{}.{}.0/24", node / 256, node % 256));
            [("team-00".to_string(), here.collect())].into()
        };
        let sent = |networks: &Networks| {
            let published = published_from_slices(std::slice::from_ref(&service), &[]);
            health_inputs_of(std::slice::from_ref(&service), published, networks)
                .remove(0)
                .networks
                .len()
        };
        assert_eq!(sent(&spread(NETWORKS_KEPT)), NETWORKS_KEPT);
        assert_eq!(sent(&spread(NETWORKS_KEPT + 1)), 0);
    }

    /// A cluster below 1.21 answers from the legacy object, where the same
    /// cut happens. Fails if its not-ready addresses or a second subset's
    /// are left out of the networks.
    #[test]
    fn the_legacy_objects_addresses_are_all_counted_among_the_networks() {
        let endpoints: Endpoints = serde_json::from_value(serde_json::json!({
            "metadata": { "name": "web", "namespace": "team-00" },
            "subsets": [
                { "addresses": [{ "ip": "10.42.1.7" }],
                  "notReadyAddresses": [{ "ip": "10.42.2.7" }] },
                { "addresses": [{ "ip": "10.42.3.7" }] },
            ],
        }))
        .expect("an Endpoints");
        let networks = legacy_networks(&[endpoints]);
        assert_eq!(
            networks["team-00"].iter().collect::<Vec<_>>(),
            ["10.42.1.0/24", "10.42.2.0/24", "10.42.3.0/24"]
        );
    }

    /// The Ingress the attention count reads is its row cut down, not a
    /// second reading. Fails if a field the verdict reads changes on the way,
    /// or if the labels and annotations come back.
    #[test]
    fn an_ingress_health_input_is_its_row_without_the_metadata() {
        let ingress: Ingress = serde_json::from_value(serde_json::json!({
            "metadata": {
                "name": "storefront",
                "namespace": "net",
                "labels": { "app.kubernetes.io/name": "storefront" },
                "annotations": {
                    "kubectl.kubernetes.io/last-applied-configuration": "{\"apiVersion\":\"networking.k8s.io/v1\",\"kind\":\"Ingress\",\"metadata\":{\"name\":\"storefront\",\"namespace\":\"net\"},\"spec\":{\"ingressClassName\":\"nginx\",\"rules\":[{\"host\":\"shop.example.test\",\"http\":{\"paths\":[{\"backend\":{\"service\":{\"name\":\"web\",\"port\":{\"number\":80}}},\"path\":\"/\",\"pathType\":\"Prefix\"}]}}]}}",
                    "nginx.ingress.kubernetes.io/proxy-body-size": "16m"
                }
            },
            "spec": {
                "ingressClassName": "nginx",
                "tls": [{ "hosts": ["shop.example.test"], "secretName": "shop-tls" }],
                "rules": [{
                    "host": "shop.example.test",
                    "http": { "paths": [{
                        "path": "/",
                        "pathType": "Prefix",
                        "backend": { "service": { "name": "web", "port": { "number": 80 } } }
                    }] }
                }]
            }
        }))
        .expect("an Ingress");
        let whole = serde_json::to_value(IngressInfo::from(&ingress)).expect("json");
        let input = serde_json::to_value(IngressHealthInput::from(&ingress)).expect("json");

        let fields = input.as_object().expect("an object");
        assert_eq!(fields.len(), 7);
        for (field, value) in fields {
            assert_eq!(&whole[field], value, "{field}");
        }
        eprintln!(
            "one Ingress: {} B whole, {} B as its verdict reads it",
            wire_len(&whole),
            wire_len(&input)
        );
    }

    /// The count on every screen reads this row and never the annotations.
    /// Fails if an annotated class does not reach it, which is every GKE
    /// Ingress counted as served by nobody.
    #[test]
    fn an_ingress_health_input_carries_the_class_its_annotation_names() {
        let ingress: Ingress = serde_json::from_value(serde_json::json!({
            "metadata": {
                "name": "storefront",
                "namespace": "net",
                "annotations": { "kubernetes.io/ingress.class": "gce" }
            },
            "spec": { "defaultBackend": { "service": { "name": "web", "port": { "number": 80 } } } }
        }))
        .expect("an Ingress");
        let input = serde_json::to_value(IngressHealthInput::from(&ingress)).expect("json");

        assert_eq!(input["className"], "gce");
        assert_eq!(input["classAnnotated"], true);
    }

    /// The ALB page joins a class to its `IngressClassParams` through this
    /// reference, and the summary is now the only way it arrives: dropped
    /// here, every class reads as configured by nothing.
    #[test]
    fn a_class_summary_carries_the_parameters_it_names() {
        let class: k8s_openapi::api::networking::v1::IngressClass =
            serde_json::from_value(serde_json::json!({
                "metadata": { "name": "alb" },
                "spec": {
                    "controller": "ingress.k8s.aws/alb",
                    "parameters": {
                        "apiGroup": "elbv2.k8s.aws",
                        "kind": "IngressClassParams",
                        "name": "internet-facing"
                    }
                }
            }))
            .expect("an IngressClass");
        let summary = summary_of(&class);
        let parameters = summary.parameters.expect("the reference");
        assert_eq!(parameters.kind, "IngressClassParams");
        assert_eq!(parameters.name, "internet-facing");
        assert_eq!(parameters.api_group.as_deref(), Some("elbv2.k8s.aws"));
    }

    /// unready-demo as the cluster serves it: one `ClusterIP` Service, a slice
    /// holding two addresses that are not ready, and two Running pods failing
    /// their readiness probe.
    fn unready_demo(pods: (u16, String)) -> impl Fn(&str, usize) -> (u16, String) {
        let service = serde_json::json!({
            "apiVersion": "v1", "kind": "ServiceList", "metadata": {},
            "items": [{
                "metadata": { "name": "unready-demo", "namespace": "k8s-gui-test" },
                "spec": {
                    "type": "ClusterIP",
                    "clusterIP": "10.104.33.201",
                    "selector": { "app": "unready-demo" },
                    "ports": [{ "name": "http", "port": 80, "targetPort": 8080, "protocol": "TCP" }]
                }
            }]
        });
        let endpoint = |ip: &str, node: &str, pod: &str| {
            serde_json::json!({
                "addresses": [ip],
                "conditions": { "ready": false, "serving": false, "terminating": false },
                "nodeName": node,
                "targetRef": { "kind": "Pod", "name": pod, "namespace": "k8s-gui-test" }
            })
        };
        let slices = serde_json::json!({
            "apiVersion": "discovery.k8s.io/v1", "kind": "EndpointSliceList", "metadata": {},
            "items": [{
                "metadata": {
                    "name": "unready-demo-7xk2p",
                    "namespace": "k8s-gui-test",
                    "labels": { "kubernetes.io/service-name": "unready-demo" }
                },
                "addressType": "IPv4",
                "endpoints": [
                    endpoint("192.168.0.100", "controlplane", "unready-demo-6d4f8b7c9-2xkqp"),
                    endpoint("192.168.1.187", "node01", "unready-demo-6d4f8b7c9-9mzrt")
                ],
                "ports": [{ "name": "http", "port": 8080, "protocol": "TCP" }]
            }]
        });
        move |path, _| match path {
            "/api/v1/namespaces/k8s-gui-test/services" => (200, service.to_string()),
            "/apis/discovery.k8s.io/v1/namespaces/k8s-gui-test/endpointslices" => {
                (200, slices.to_string())
            }
            "/api/v1/namespaces/k8s-gui-test/pods" => pods.clone(),
            _ => (404, "{}".to_string()),
        }
    }

    fn failing_readiness() -> String {
        let pod = |name: &str, node: &str| {
            serde_json::json!({
                "metadata": {
                    "name": name,
                    "namespace": "k8s-gui-test",
                    "labels": { "app": "unready-demo" }
                },
                "spec": {
                    "nodeName": node,
                    "containers": [{ "name": "app", "image": "busybox:1.36" }]
                },
                "status": {
                    "phase": "Running",
                    "conditions": [
                        { "type": "Ready", "status": "False" },
                        { "type": "ContainersReady", "status": "False" }
                    ],
                    "containerStatuses": [{
                        "name": "app", "ready": false, "restartCount": 0,
                        "image": "busybox:1.36", "imageID": "",
                        "state": { "running": { "startedAt": "2026-10-06T21:00:00Z" } }
                    }]
                }
            })
        };
        serde_json::json!({
            "apiVersion": "v1", "kind": "PodList", "metadata": {},
            "items": [
                pod("unready-demo-6d4f8b7c9-2xkqp", "controlplane"),
                pod("unready-demo-6d4f8b7c9-9mzrt", "node01")
            ]
        })
        .to_string()
    }

    /// The Services list and the Overview ended unready-demo's reason with
    /// "the Service page will show the cause", while that page and the peek
    /// said its pods fail their readiness probe. Fails if the list reader
    /// stops asking the pods why.
    #[tokio::test]
    async fn a_service_with_only_unready_addresses_says_why_from_its_pods() {
        use crate::client::served::test_server::answering;
        let (client, _) = answering(unready_demo((200, failing_readiness()))).await;
        let inputs = health_inputs_in(client, Some("k8s-gui-test".to_string()), undiscovered())
            .await
            .expect("inputs");
        let stop = inputs[0].groups[0].stop.as_ref().expect("a stop");
        assert!(
            matches!(
                stop,
                ChainStop::NoneReady {
                    why: NotServing::FailingReadiness,
                    pods: 2,
                    ..
                }
            ),
            "{stop:?}"
        );
    }

    /// Pods nobody may list leave the slices' own answer, never a guess.
    #[tokio::test]
    async fn a_refused_pod_list_leaves_the_cause_to_the_service_page() {
        use crate::client::served::test_server::{answering, failure};
        let (client, _) = answering(unready_demo(failure(403, "Forbidden"))).await;
        let inputs = health_inputs_in(client, Some("k8s-gui-test".to_string()), undiscovered())
            .await
            .expect("inputs");
        let stop = inputs[0].groups[0].stop.as_ref().expect("a stop");
        assert!(
            matches!(
                stop,
                ChainStop::NoneReady {
                    why: NotServing::InSlices,
                    ..
                }
            ),
            "{stop:?}"
        );
    }

    /// The Overview said "Services could not be read" where the Services were
    /// read and their pods were refused. Fails if a failed read behind a
    /// namespace's verdicts is not named by its kind, its namespace and its
    /// code, or if a namespace whose reads all answered names one.
    #[tokio::test]
    async fn the_reads_behind_a_namespaces_verdicts_that_failed_are_named() {
        use crate::client::served::test_server::{answering, failure};
        let inputs_with = |pods: (u16, String)| async move {
            let base = unready_demo(pods);
            let (client, _) = answering(move |path, n| match path {
                "/apis/apps/v1/namespaces/k8s-gui-test/deployments"
                | "/apis/apps/v1/namespaces/k8s-gui-test/statefulsets"
                | "/apis/apps/v1/namespaces/k8s-gui-test/replicasets"
                | "/api/v1/namespaces/k8s-gui-test/events" => {
                    (200, r#"{"metadata":{},"items":[]}"#.to_string())
                }
                _ => base(path, n),
            })
            .await;
            health_inputs_in(client, Some("k8s-gui-test".to_string()), undiscovered())
                .await
                .expect("inputs")
                .remove(0)
        };

        let refused = inputs_with(failure(403, "Forbidden")).await;
        let named: Vec<(&str, Option<&str>, &str)> = refused
            .unread
            .iter()
            .map(|entry| {
                (
                    entry.kind.as_str(),
                    entry.namespace.as_deref(),
                    entry.code.as_str(),
                )
            })
            .collect();
        assert_eq!(
            named,
            [("Pod", Some("k8s-gui-test"), "PERMISSION_DENIED")],
            "{:?}",
            refused.unread
        );

        let answered = inputs_with((200, failing_readiness())).await;
        assert!(answered.unread.is_empty(), "{:?}", answered.unread);
    }

    /// Marco's ledger in the shell's count: pods refused, and the Deployment
    /// behind the Service waiting on them by its own counts. Fails if the list
    /// reader stops asking the workloads behind a Service with none ready, or
    /// with no address at all, or lets one off whose Deployments it could not
    /// read.
    #[tokio::test]
    async fn a_service_whose_workload_waits_on_unread_pods_says_so_in_the_shells_count() {
        use crate::client::served::test_server::{answering, failure};
        let deployments = serde_json::json!({
            "apiVersion": "apps/v1", "kind": "DeploymentList", "metadata": {},
            "items": [{
                "metadata": { "name": "unready-demo", "namespace": "k8s-gui-test", "generation": 1 },
                "spec": {
                    "replicas": 2,
                    "selector": { "matchLabels": { "app": "unready-demo" } },
                    "template": {
                        "metadata": { "labels": { "app": "unready-demo" } },
                        "spec": { "containers": [] }
                    }
                },
                "status": {
                    "observedGeneration": 1, "replicas": 2, "updatedReplicas": 2,
                    "availableReplicas": 0,
                    "conditions": [{
                        "type": "Available", "status": "False",
                        "reason": "MinimumReplicasUnavailable"
                    }]
                }
            }]
        })
        .to_string();
        let empty = serde_json::json!({
            "apiVersion": "discovery.k8s.io/v1", "kind": "EndpointSliceList",
            "metadata": {}, "items": []
        })
        .to_string();
        let stop_in = |answer: (u16, String), addressed: bool| {
            let base = unready_demo(failure(403, "Forbidden"));
            let empty = empty.clone();
            async move {
                let (client, _) = answering(move |path, n| match path {
                    "/apis/apps/v1/namespaces/k8s-gui-test/deployments" => answer.clone(),
                    "/apis/discovery.k8s.io/v1/namespaces/k8s-gui-test/endpointslices"
                        if !addressed =>
                    {
                        (200, empty.clone())
                    }
                    _ => base(path, n),
                })
                .await;
                health_inputs_in(client, Some("k8s-gui-test".to_string()), undiscovered())
                    .await
                    .expect("inputs")[0]
                    .groups[0]
                    .stop
                    .clone()
            }
        };
        let stop_with = |answer: (u16, String)| stop_in(answer, true);
        let unaddressed = stop_in((200, deployments.clone()), false).await;
        assert!(
            matches!(
                unaddressed,
                Some(ChainStop::PublishesNothingYet {
                    pods_unread: true,
                    ..
                })
            ),
            "{unaddressed:?}"
        );
        let waiting = stop_with((200, deployments)).await;
        assert!(
            matches!(
                waiting,
                Some(ChainStop::NoneReady {
                    why: NotServing::PodsUnread,
                    pods: 2,
                    ..
                })
            ),
            "{waiting:?}"
        );
        let refused = stop_with(failure(403, "Forbidden")).await;
        assert!(
            matches!(
                refused,
                Some(ChainStop::NoneReady {
                    why: NotServing::InSlices,
                    ..
                })
            ),
            "{refused:?}"
        );
    }

    /// hello-web as Lena left it: scaled to zero, so its Service has no slice
    /// endpoint and no pod carries app=hello-web.
    fn hello_web_at_zero(deployments: (u16, String)) -> impl Fn(&str, usize) -> (u16, String) {
        let list = |kind: &str, items: serde_json::Value| {
            serde_json::json!({ "apiVersion": "v1", "kind": kind, "metadata": {}, "items": items })
                .to_string()
        };
        let services = list(
            "ServiceList",
            serde_json::json!([{
                "metadata": { "name": "hello-web", "namespace": "lena-sandbox" },
                "spec": {
                    "type": "ClusterIP",
                    "selector": { "app": "hello-web" },
                    "ports": [{ "name": "http", "port": 80, "targetPort": 8080, "protocol": "TCP" }]
                }
            }]),
        );
        let slices = list("EndpointSliceList", serde_json::json!([]));
        let pods = list("PodList", serde_json::json!([]));
        let sets = list("StatefulSetList", serde_json::json!([]));
        move |path, _| match path {
            "/api/v1/namespaces/lena-sandbox/services" => (200, services.clone()),
            "/apis/discovery.k8s.io/v1/namespaces/lena-sandbox/endpointslices" => {
                (200, slices.clone())
            }
            "/api/v1/namespaces/lena-sandbox/pods" => (200, pods.clone()),
            "/apis/apps/v1/namespaces/lena-sandbox/deployments" => deployments.clone(),
            "/apis/apps/v1/namespaces/lena-sandbox/statefulsets" => (200, sets.clone()),
            _ => (404, "{}".to_string()),
        }
    }

    /// `root-db`'s headless Service read "No pod carries app=root-db" on the
    /// Services list and the Overview while Pod Security refused its only
    /// pod, which only a `FailedCreate` event says. Fails if the list reader
    /// stops reading the refusals, or claims one it could not read.
    #[tokio::test]
    async fn a_service_behind_a_stateful_set_refused_its_pods_says_so_in_the_shells_count() {
        use crate::client::served::test_server::{answering, failure};
        const SAID: &str = "create Pod root-db-0 in StatefulSet root-db failed error: pods \"root-db-0\" is forbidden: violates PodSecurity \"restricted:latest\": runAsNonRoot != true";
        let list = |kind: &str, items: serde_json::Value| {
            serde_json::json!({ "apiVersion": "v1", "kind": kind, "metadata": {}, "items": items })
                .to_string()
        };
        let services = list(
            "ServiceList",
            serde_json::json!([{
                "metadata": { "name": "root-db", "namespace": "refused-demo" },
                "spec": { "clusterIP": "None", "selector": { "app": "root-db" }, "ports": [{ "port": 5432 }] }
            }]),
        );
        let sets = list(
            "StatefulSetList",
            serde_json::json!([{
                "metadata": { "name": "root-db", "namespace": "refused-demo", "uid": "db" },
                "spec": {
                    "replicas": 1,
                    "serviceName": "root-db",
                    "selector": { "matchLabels": { "app": "root-db" } },
                    "template": { "metadata": { "labels": { "app": "root-db" } }, "spec": { "containers": [] } }
                }
            }]),
        );
        let events = list(
            "EventList",
            serde_json::json!([{
                "metadata": { "name": "root-db.1", "namespace": "refused-demo" },
                "type": "Warning", "reason": "FailedCreate", "message": SAID,
                "lastTimestamp": "2026-10-15T10:00:00Z",
                "involvedObject": { "kind": "StatefulSet", "name": "root-db", "uid": "db" }
            }]),
        );
        let stop_with = |refusals: (u16, String)| {
            let (services, sets) = (services.clone(), sets.clone());
            let empty = |kind: &str| list(kind, serde_json::json!([]));
            let (slices, pods, deployments) = (
                empty("EndpointSliceList"),
                empty("PodList"),
                empty("DeploymentList"),
            );
            async move {
                let (client, _) = answering(move |path, _| match path {
                    "/api/v1/namespaces/refused-demo/services" => (200, services.clone()),
                    "/apis/discovery.k8s.io/v1/namespaces/refused-demo/endpointslices" => {
                        (200, slices.clone())
                    }
                    "/api/v1/namespaces/refused-demo/pods" => (200, pods.clone()),
                    "/apis/apps/v1/namespaces/refused-demo/deployments" => {
                        (200, deployments.clone())
                    }
                    "/apis/apps/v1/namespaces/refused-demo/statefulsets" => (200, sets.clone()),
                    "/api/v1/namespaces/refused-demo/events" => refusals.clone(),
                    _ => (404, "{}".to_string()),
                })
                .await;
                health_inputs_in(client, Some("refused-demo".to_string()), undiscovered())
                    .await
                    .expect("inputs")[0]
                    .groups[0]
                    .stop
                    .clone()
            }
        };

        let refused = stop_with((200, events.clone())).await;
        assert!(
            matches!(&refused, Some(ChainStop::PodsRefused { workloads, said, .. })
                if workloads[0].kind == "StatefulSet" && said == SAID),
            "{refused:?}"
        );
        let unread = stop_with(failure(403, "Forbidden")).await;
        assert!(
            !matches!(unread, Some(ChainStop::PodsRefused { .. })),
            "{unread:?}"
        );
    }

    /// The Overview, the sidebar badge and the status bar counted hello-web
    /// at zero as a Service with no endpoints, and Marco, who may not list
    /// Deployments, was told in red there is nothing behind it. Fails if the
    /// list reader stops asking the workloads behind an empty selector, calls
    /// one idle whose Deployments it could not read, or says it looked.
    #[tokio::test]
    async fn a_service_behind_a_workload_scaled_to_zero_reads_idle_in_the_shells_count() {
        use crate::client::served::test_server::{answering, failure};
        let deployments = serde_json::json!({
            "apiVersion": "apps/v1", "kind": "DeploymentList", "metadata": {},
            "items": [{
                "metadata": { "name": "hello-web", "namespace": "lena-sandbox" },
                "spec": {
                    "replicas": 0,
                    "selector": { "matchLabels": { "app": "hello-web" } },
                    "template": {
                        "metadata": { "labels": { "app": "hello-web" } },
                        "spec": { "containers": [] }
                    }
                }
            }]
        });
        let stop_with = |answer: (u16, String)| async move {
            let (client, _) = answering(hello_web_at_zero(answer)).await;
            health_inputs_in(client, Some("lena-sandbox".to_string()), undiscovered())
                .await
                .expect("inputs")[0]
                .groups[0]
                .stop
                .clone()
        };

        let idle = stop_with((200, deployments.to_string())).await;
        assert!(
            matches!(&idle, Some(ChainStop::ScaledToZero { workloads, .. }) if workloads[0].name == "hello-web"),
            "{idle:?}"
        );
        let refused = stop_with(failure(403, "Forbidden")).await;
        assert!(
            matches!(
                refused,
                Some(ChainStop::SelectsNothing {
                    makers_read: false,
                    ..
                })
            ),
            "{refused:?}"
        );
        let none = serde_json::json!({ "apiVersion": "apps/v1", "kind": "DeploymentList", "metadata": {}, "items": [] });
        let empty = stop_with((200, none.to_string())).await;
        assert!(
            matches!(
                empty,
                Some(ChainStop::SelectsNothing {
                    makers_read: true,
                    ..
                })
            ),
            "{empty:?}"
        );
    }

    /// The GKE rig with its pods refused: `api`, scaled to zero, joined Needs
    /// attention in red as "nothing published yet", and with its Deployments
    /// failing, alertmanager behind a `StatefulSet` at zero stayed idle.
    /// Fails if a Service is called a fault that its unread pods could have
    /// called idle, is called idle beside a workload list that failed, or if
    /// one behind no workload at all is let off with its pods unread.
    #[tokio::test]
    async fn a_service_at_zero_is_neither_a_fault_nor_idle_beside_a_read_that_failed() {
        use crate::client::served::test_server::{answering, failure};
        let at_zero = serde_json::json!({
            "apiVersion": "apps/v1", "kind": "DeploymentList", "metadata": {},
            "items": [{
                "metadata": { "name": "hello-web", "namespace": "lena-sandbox" },
                "spec": {
                    "replicas": 0,
                    "selector": { "matchLabels": { "app": "hello-web" } },
                    "template": {
                        "metadata": { "labels": { "app": "hello-web" } },
                        "spec": { "containers": [] }
                    }
                }
            }]
        })
        .to_string();
        let none = serde_json::json!({ "apiVersion": "apps/v1", "kind": "DeploymentList", "metadata": {}, "items": [] }).to_string();
        let stop_with = |deployments: (u16, String),
                         pods: Option<(u16, String)>,
                         sets: Option<(u16, String)>| async move {
            let base = hello_web_at_zero(deployments);
            let (client, _) = answering(move |path, n| match (path, &pods, &sets) {
                ("/api/v1/namespaces/lena-sandbox/pods", Some(pods), _) => pods.clone(),
                ("/apis/apps/v1/namespaces/lena-sandbox/statefulsets", _, Some(sets)) => {
                    sets.clone()
                }
                _ => base(path, n),
            })
            .await;
            health_inputs_in(client, Some("lena-sandbox".to_string()), undiscovered())
                .await
                .expect("inputs")[0]
                .groups[0]
                .stop
                .clone()
        };
        let refused = || Some(failure(403, "Forbidden"));
        let pods_unread = |stop: &Option<ChainStop>| match stop {
            Some(ChainStop::PublishesNothingYet { pods_unread, .. }) => *pods_unread,
            other => panic!("{other:?}"),
        };

        let idle_unread = stop_with((200, at_zero.clone()), refused(), None).await;
        assert!(pods_unread(&idle_unread), "{idle_unread:?}");
        let both_unread = stop_with(failure(500, "InternalError"), refused(), None).await;
        assert!(pods_unread(&both_unread), "{both_unread:?}");
        let nothing_behind = stop_with((200, none), refused(), None).await;
        assert!(!pods_unread(&nothing_behind), "{nothing_behind:?}");
        let sets_failed =
            stop_with((200, at_zero), None, Some(failure(500, "InternalError"))).await;
        assert!(
            matches!(
                sets_failed,
                Some(ChainStop::SelectsNothing {
                    makers_read: false,
                    ..
                })
            ),
            "{sets_failed:?}"
        );
    }

    /// The Overview's row for Marco's checkout-api said only that no pod
    /// carries app=checkout-api,track=stable. Fails if the shell's read stops
    /// naming the pods one label short, which the Service page names.
    #[tokio::test]
    async fn a_selector_one_label_short_names_its_closest_pods_in_the_shells_count() {
        use crate::client::served::test_server::answering;
        let list = |kind: &str, items: serde_json::Value| {
            serde_json::json!({ "apiVersion": "v1", "kind": kind, "metadata": {}, "items": items })
                .to_string()
        };
        let services = list(
            "ServiceList",
            serde_json::json!([{
                "metadata": { "name": "checkout-api", "namespace": "team-checkout" },
                "spec": {
                    "type": "ClusterIP",
                    "selector": { "app": "checkout-api", "track": "stable" },
                    "ports": [{ "port": 80, "targetPort": 8080, "protocol": "TCP" }]
                }
            }]),
        );
        let canary = |name: &str| {
            serde_json::json!({
                "metadata": {
                    "name": name,
                    "namespace": "team-checkout",
                    "labels": { "app": "checkout-api", "track": "canary" }
                }
            })
        };
        let pods = list(
            "PodList",
            serde_json::json!([canary("checkout-api-a"), canary("checkout-api-b")]),
        );
        let empty = |kind: &str| list(kind, serde_json::json!([]));
        let (slices, deployments, sets) = (
            empty("EndpointSliceList"),
            empty("DeploymentList"),
            empty("StatefulSetList"),
        );
        let (client, _) = answering(move |path, _| match path {
            "/api/v1/namespaces/team-checkout/services" => (200, services.clone()),
            "/apis/discovery.k8s.io/v1/namespaces/team-checkout/endpointslices" => {
                (200, slices.clone())
            }
            "/api/v1/namespaces/team-checkout/pods" => (200, pods.clone()),
            "/apis/apps/v1/namespaces/team-checkout/deployments" => (200, deployments.clone()),
            "/apis/apps/v1/namespaces/team-checkout/statefulsets" => (200, sets.clone()),
            _ => (404, "{}".to_string()),
        })
        .await;
        let inputs = health_inputs_in(client, Some("team-checkout".to_string()), undiscovered())
            .await
            .expect("inputs");
        let stop = inputs[0].groups[0].stop.clone();
        let Some(ChainStop::SelectsNothing {
            near: Some(near), ..
        }) = stop
        else {
            panic!("the closest pods are named, got {stop:?}");
        };
        assert_eq!((near.pods.len(), near.lacks.as_str()), (2, "track=stable"));
    }

    /// Lena's Services list read "still reading" on every row for seconds:
    /// each unready Service asked for its own pods, then the workloads were
    /// asked, then the pods again for the Services selecting nothing, four
    /// rounds in a row. Fails if a namespace's pods or workloads are asked
    /// more than once, whatever the number of Services in it.
    #[tokio::test]
    async fn the_reads_behind_unready_services_ask_each_kind_once_per_namespace() {
        use crate::client::served::test_server::answering;
        let list = |kind: &str, items: serde_json::Value| {
            serde_json::json!({ "apiVersion": "v1", "kind": kind, "metadata": {}, "items": items })
                .to_string()
        };
        let service = |name: &str, track: &str| {
            serde_json::json!({
                "metadata": { "name": name, "namespace": "team-checkout" },
                "spec": {
                    "type": "ClusterIP",
                    "selector": { "app": "checkout-api", "track": track },
                    "ports": [{ "port": 80, "targetPort": 8080, "protocol": "TCP" }]
                }
            })
        };
        let services = list(
            "ServiceList",
            serde_json::json!([
                service("checkout-stable", "stable"),
                service("checkout-blue", "blue"),
                service("checkout-canary", "canary")
            ]),
        );
        let pods = list(
            "PodList",
            serde_json::json!([{
                "metadata": {
                    "name": "checkout-api-a",
                    "namespace": "team-checkout",
                    "labels": { "app": "checkout-api", "track": "canary" }
                },
                "status": { "phase": "Pending" }
            }]),
        );
        let empty = |kind: &str| list(kind, serde_json::json!([]));
        let (slices, deployments, sets, replica_sets) = (
            empty("EndpointSliceList"),
            empty("DeploymentList"),
            empty("StatefulSetList"),
            empty("ReplicaSetList"),
        );
        let (client, hits) = answering(move |path, _| match path {
            "/api/v1/namespaces/team-checkout/services" => (200, services.clone()),
            "/apis/discovery.k8s.io/v1/namespaces/team-checkout/endpointslices" => {
                (200, slices.clone())
            }
            "/api/v1/namespaces/team-checkout/pods" => (200, pods.clone()),
            "/apis/apps/v1/namespaces/team-checkout/deployments" => (200, deployments.clone()),
            "/apis/apps/v1/namespaces/team-checkout/statefulsets" => (200, sets.clone()),
            "/apis/apps/v1/namespaces/team-checkout/replicasets" => (200, replica_sets.clone()),
            _ => (404, "{}".to_string()),
        })
        .await;
        let served = ServedIndex::default();
        let (services, published, ..) = published_in(
            &ResourceContext {
                client,
                namespace: Some("team-checkout".to_string()),
            },
            Discovery {
                served: &served,
                context: "fake",
            },
        )
        .await
        .expect("published");
        let stops: BTreeMap<String, Option<ChainStop>> = services
            .iter()
            .map(ResourceExt::name_any)
            .zip(published.into_iter().map(|p| p.stop))
            .collect();
        assert!(
            matches!(
                stops["checkout-stable"],
                Some(ChainStop::SelectsNothing { near: Some(_), .. })
            ),
            "{stops:?}"
        );
        assert!(
            matches!(stops["checkout-canary"], Some(ChainStop::NoneReady { ref why, .. }) if *why != NotServing::InSlices),
            "{stops:?}"
        );
        let hits = hits.lock().expect("hits").clone();
        for kind in [
            "/api/v1/namespaces/team-checkout/pods",
            "/apis/apps/v1/namespaces/team-checkout/deployments",
            "/apis/apps/v1/namespaces/team-checkout/statefulsets",
            "/apis/apps/v1/namespaces/team-checkout/replicasets",
        ] {
            assert_eq!(hits.get(kind), Some(&1), "{kind} in {hits:?}");
        }
    }

    const CILIUM_GROUP: &str = r#"{"kind":"APIGroupList","apiVersion":"v1","groups":[{
        "name":"cilium.io",
        "versions":[{"groupVersion":"cilium.io/v2","version":"v2"}],
        "preferredVersion":{"groupVersion":"cilium.io/v2","version":"v2"}}]}"#;
    const CILIUM_KINDS: &str = r#"{"kind":"APIResourceList","apiVersion":"v1",
        "groupVersion":"cilium.io/v2","resources":[{
        "name":"ciliumnetworkpolicies","singularName":"","namespaced":true,
        "kind":"CiliumNetworkPolicy","verbs":["get","list","watch"]}]}"#;
    const FORBIDDEN: &str = r#"{"kind":"Status","code":403}"#;

    fn list_of(kind: &str, items: serde_json::Value) -> (u16, String) {
        let list = serde_json::json!({
            "apiVersion": "v1", "kind": kind, "metadata": {}, "items": items,
        });
        (200, list.to_string())
    }

    fn deny_all() -> (u16, String) {
        list_of(
            "NetworkPolicyList",
            serde_json::json!([{
                "metadata": { "name": "deny-all-ingress", "namespace": "team-checkout" },
                "spec": { "podSelector": {}, "policyTypes": ["Ingress"] }
            }]),
        )
    }

    /// What Service `log-demo` publishes, one ready pod behind it, on a
    /// cluster that serves Cilium's policy kind: `policies` is what the
    /// namespace's `NetworkPolicy` list answers, `cilium` what Cilium's does.
    async fn behind_policies(policies: (u16, String), cilium: (u16, String)) -> ServicePublished {
        use crate::client::served::test_server::answering;
        let services = list_of(
            "ServiceList",
            serde_json::json!([{
                "metadata": { "name": "log-demo", "namespace": "team-checkout" },
                "spec": {
                    "selector": { "app": "log-demo" },
                    "ports": [{ "port": 80, "targetPort": 8080, "protocol": "TCP" }]
                }
            }]),
        );
        let slices = list_of(
            "EndpointSliceList",
            serde_json::json!([{
                "metadata": {
                    "name": "log-demo-x",
                    "namespace": "team-checkout",
                    "labels": { "kubernetes.io/service-name": "log-demo" }
                },
                "addressType": "IPv4",
                "ports": [{ "port": 8080, "protocol": "TCP" }],
                "endpoints": [{ "addresses": ["10.0.0.1"], "conditions": { "ready": true } }]
            }]),
        );
        let (client, _) = answering(move |path, _| match path {
            "/api/v1/namespaces/team-checkout/services" => services.clone(),
            "/apis/discovery.k8s.io/v1/namespaces/team-checkout/endpointslices" => slices.clone(),
            "/apis/networking.k8s.io/v1/namespaces/team-checkout/networkpolicies" => {
                policies.clone()
            }
            "/apis" => (200, CILIUM_GROUP.to_string()),
            "/apis/cilium.io/v2" => (200, CILIUM_KINDS.to_string()),
            "/apis/cilium.io/v2/namespaces/team-checkout/ciliumnetworkpolicies" => cilium.clone(),
            _ => (404, "{}".to_string()),
        })
        .await;
        let served = ServedIndex::default();
        published_in(
            &ResourceContext {
                client,
                namespace: Some("team-checkout".to_string()),
            },
            Discovery {
                served: &served,
                context: "fake",
            },
        )
        .await
        .expect("published")
        .1
        .remove(0)
    }

    /// The routing pages, the Overview and the Services list read stops from
    /// here, and the chain from the neighbourhood: both say the same shut
    /// door. A policy list the reader is refused stops nothing and leaves the
    /// door unread, rather than open. Fails if this reader skips the
    /// policies, turns a 403 into a finding, or into no door at all; or if
    /// another engine's kind that is served and holds no policy in the
    /// namespace takes the stop away, as it would on every Cilium cluster.
    #[tokio::test]
    async fn a_service_behind_a_policy_that_admits_nothing_stops_at_the_pods_door() {
        let none = list_of("CiliumNetworkPolicyList", serde_json::json!([]));
        let shut = behind_policies(deny_all(), none.clone()).await.stop;
        assert!(
            matches!(
                &shut,
                Some(ChainStop::PolicyRefuses { policies, ports, no_rules: true, .. })
                    if policies == &["deny-all-ingress"] && ports == &[8080]
            ),
            "{shut:?}"
        );
        let refused = behind_policies((403, FORBIDDEN.to_string()), none).await;
        assert!(refused.stop.is_none(), "{:?}", refused.stop);
        assert!(
            matches!(refused.door, Some(PolicyDoor::Unread { .. })),
            "{:?}",
            refused.door
        );
    }

    fn overlaid_by_cilium(published: &ServicePublished) -> bool {
        published.stop.is_none()
            && matches!(
                &published.door,
                Some(PolicyDoor::Overlaid { alone, kinds, shut: true })
                    if alone.isolating == ["deny-all-ingress"]
                        && kinds == &["CiliumNetworkPolicy"]
            )
    }

    /// Cilium unites its own allows with a `NetworkPolicy`'s, so a
    /// default-deny beside a `CiliumNetworkPolicy` passes traffic, and every
    /// Service of the namespace read red "shut by `NetworkPolicy`". Fails if
    /// this reader does not ask for the other engines' policies, or still
    /// says the stop beside one.
    #[tokio::test]
    async fn a_policy_of_another_engine_in_the_namespace_leaves_the_shut_door_unsaid() {
        let one = list_of(
            "CiliumNetworkPolicyList",
            serde_json::json!([{ "metadata": { "name": "allow-web", "namespace": "team-checkout" } }]),
        );
        let published = behind_policies(deny_all(), one).await;
        assert!(overlaid_by_cilium(&published), "{published:?}");
    }

    /// A reader refused the other engine's policies has not been told there
    /// are none. Fails if a 403 on their list reads as an empty one, which
    /// brings the red verdict back for exactly the reader who cannot check.
    #[tokio::test]
    async fn another_engines_policies_nobody_may_list_are_not_taken_for_none() {
        let published = behind_policies(deny_all(), (403, FORBIDDEN.to_string())).await;
        assert!(overlaid_by_cilium(&published), "{published:?}");
    }
}
