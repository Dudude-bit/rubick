//! The map's lists from the shared watch layer: each update parsed, as it
//! arrives, into the stripped form the map keeps, and nothing else kept.

use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

use k8s_openapi::api::apps::v1::{DaemonSet, Deployment, ReplicaSet, StatefulSet};
use k8s_openapi::api::autoscaling::v2::HorizontalPodAutoscaler;
use k8s_openapi::api::batch::v1::{CronJob, Job};
use k8s_openapi::api::core::v1::{Event, PersistentVolumeClaim, Pod, Service};
use k8s_openapi::api::discovery::v1::EndpointSlice;
use k8s_openapi::api::networking::v1::{Ingress, NetworkPolicy};
use k8s_openapi::api::policy::v1::PodDisruptionBudget;
use kube::api::DynamicObject;
use kube::discovery::ApiResource;
use serde::de::DeserializeOwned;
use tokio::sync::mpsc;

use super::{named, ClusterMap, Feed, Kind, Object, Reading, HELM_RELEASE};
use crate::feeds::{Ask, Binding, Update};
use crate::ownership::KindKey;
use crate::resources::{GatewayInfo, ListenerSetInfo, RouteInfo};

const GATEWAY_API: &str = "gateway.networking.k8s.io";

impl Kind {
    /// The kind as the watch layer is asked for it.
    #[must_use]
    pub fn key(self) -> KindKey {
        let (group, plural) = match self {
            Kind::Namespace => ("", "namespaces"),
            Kind::Pod => ("", "pods"),
            Kind::Deployment => ("apps", "deployments"),
            Kind::StatefulSet => ("apps", "statefulsets"),
            Kind::DaemonSet => ("apps", "daemonsets"),
            Kind::ReplicaSet => ("apps", "replicasets"),
            Kind::Job => ("batch", "jobs"),
            Kind::CronJob => ("batch", "cronjobs"),
            Kind::Service => ("", "services"),
            Kind::EndpointSlice => ("discovery.k8s.io", "endpointslices"),
            Kind::Ingress => ("networking.k8s.io", "ingresses"),
            Kind::Claim => ("", "persistentvolumeclaims"),
            Kind::Autoscaler => ("autoscaling", "horizontalpodautoscalers"),
            Kind::Budget => ("policy", "poddisruptionbudgets"),
            Kind::Policy => ("networking.k8s.io", "networkpolicies"),
            Kind::Event => ("", "events"),
            Kind::ConfigMap => ("", "configmaps"),
            Kind::Secret => ("", "secrets"),
            Kind::ServiceAccount => ("", "serviceaccounts"),
            Kind::HttpRoute => (GATEWAY_API, "httproutes"),
            Kind::GrpcRoute => (GATEWAY_API, "grpcroutes"),
            Kind::TlsRoute => (GATEWAY_API, "tlsroutes"),
            Kind::TcpRoute => (GATEWAY_API, "tcproutes"),
            Kind::UdpRoute => (GATEWAY_API, "udproutes"),
            Kind::Gateway => (GATEWAY_API, "gateways"),
            Kind::ListenerSet => (GATEWAY_API, "listenersets"),
        };
        KindKey {
            group: group.to_string(),
            plural: plural.to_string(),
        }
    }

    fn of(key: &KindKey) -> Option<Kind> {
        Kind::ALL.iter().copied().find(|kind| kind.key() == *key)
    }
}

/// Every kind the map reads, followed for as long as the page touches it.
#[must_use]
pub fn ask(scope: Option<Vec<String>>) -> Ask {
    Ask {
        kinds: Kind::ALL.iter().map(|kind| kind.key()).collect(),
        scope,
        narrow: true,
        binding: Binding::Page,
    }
}

/// The resources the Gateway API kinds are served as, for the types their
/// objects are read with. A kind the cluster does not serve is absent here,
/// and the layer says `Unserved` of it.
pub async fn types_of(
    here: &crate::state::Here<'_>,
) -> (BTreeMap<Kind, ApiResource>, BTreeSet<Kind>) {
    let mut types = BTreeMap::new();
    // A kind discovery could not answer for is not a kind the cluster does
    // not serve: it is asked again when its objects arrive.
    let mut unresolved = BTreeSet::new();
    for &kind in Kind::ALL.iter().filter(|kind| kind.optional()) {
        let key = kind.key();
        match here.served(&key.group, &key.plural).await {
            Ok(Some(served)) => {
                types.insert(kind, served.resource);
            }
            Ok(None) => {}
            Err(_) => {
                unresolved.insert(kind);
            }
        }
    }
    (types, unresolved)
}

/// Asks discovery again what a Gateway API kind is served as.
/// The resource, `None` where the kind is not served, and discovery's words
/// where it could not say.
pub type Resolve = Arc<
    dyn Fn(
            Kind,
        ) -> std::pin::Pin<
            Box<dyn std::future::Future<Output = Result<Option<ApiResource>, String>> + Send>,
        > + Send
        + Sync,
>;

/// What a slot of a kind discovery cannot name yet is held as: its last
/// state, its last whole set, and since that set the last word on each
/// object, each with the place it arrived in. A new set or a change to one
/// object replaces what it outdates, so a slot of a kind discovery never
/// names holds no more than one copy of its list.
#[derive(Default)]
struct Kept {
    state: Option<(u64, Update)>,
    whole: Option<(u64, Update)>,
    since: BTreeMap<(String, String), (u64, Update)>,
}

impl Kept {
    fn keep(&mut self, at: u64, update: Update) {
        match &update {
            Update::State { .. } => self.state = Some((at, update)),
            Update::Whole { .. } => {
                self.since.clear();
                self.whole = Some((at, update));
            }
            Update::Applied { object, .. } | Update::Deleted { object, .. } => {
                let key = (
                    object.metadata.namespace.clone().unwrap_or_default(),
                    object.metadata.name.clone().unwrap_or_default(),
                );
                self.since.insert(key, (at, update));
            }
            Update::HandedOver => {}
        }
    }

    fn replay(self) -> impl Iterator<Item = (u64, Update)> {
        self.state
            .into_iter()
            .chain(self.whole)
            .chain(self.since.into_values())
    }
}

/// The slot an update is about, where it is about one.
fn slot_of(update: &Update) -> Option<&crate::ownership::SlotKey> {
    match update {
        Update::Whole { slot, .. }
        | Update::Applied { slot, .. }
        | Update::Deleted { slot, .. }
        | Update::State { slot, .. } => Some(slot),
        Update::HandedOver => None,
    }
}

/// The kind an update is about, where it is about one.
fn kind_of(update: &Update) -> Option<Kind> {
    match update {
        Update::Whole { slot, .. }
        | Update::Applied { slot, .. }
        | Update::Deleted { slot, .. }
        | Update::State { slot, .. } => Kind::of(&slot.kind),
        Update::HandedOver => None,
    }
}

/// A built-in kind out of a dynamic object.
fn typed<K: DeserializeOwned>(object: &DynamicObject) -> Option<K> {
    serde_json::from_value(serde_json::to_value(object).ok()?).ok()
}

fn with_types(object: &DynamicObject, resource: Option<&ApiResource>) -> Option<DynamicObject> {
    Some(crate::commands::gateway::with_types(
        object.clone(),
        resource?,
    ))
}

/// What the map keeps of one object; `None` for what it keeps nothing of: an
/// event that is not a Warning, a Helm release's own Secret.
fn parse(
    kind: Kind,
    object: &DynamicObject,
    types: &BTreeMap<Kind, ApiResource>,
) -> Option<Object> {
    let resource = types.get(&kind);
    let built = |object: Object| Some(object.stripped());
    match kind {
        Kind::Namespace => Some(Object::Namespace(Box::new(named(&object.metadata)))),
        Kind::ConfigMap => Some(Object::ConfigMap(Box::new(named(&object.metadata)))),
        Kind::ServiceAccount => Some(Object::ServiceAccount(Box::new(named(&object.metadata)))),
        Kind::Secret => (object.data.get("type").and_then(serde_json::Value::as_str)
            != Some(HELM_RELEASE))
        .then(|| Object::Secret(Box::new(named(&object.metadata)))),
        Kind::Pod => typed::<Pod>(object).map(Object::pod),
        Kind::Event => typed::<Event>(object).and_then(Object::warning),
        Kind::Deployment => built(Object::Deployment(Box::new(typed::<Deployment>(object)?))),
        Kind::StatefulSet => built(Object::StatefulSet(Box::new(typed::<StatefulSet>(object)?))),
        Kind::DaemonSet => built(Object::DaemonSet(Box::new(typed::<DaemonSet>(object)?))),
        Kind::ReplicaSet => built(Object::ReplicaSet(Box::new(typed::<ReplicaSet>(object)?))),
        Kind::Job => built(Object::Job(Box::new(typed::<Job>(object)?))),
        Kind::CronJob => built(Object::CronJob(Box::new(typed::<CronJob>(object)?))),
        Kind::Service => built(Object::Service(Box::new(typed::<Service>(object)?))),
        Kind::EndpointSlice => built(Object::EndpointSlice(Box::new(typed::<EndpointSlice>(
            object,
        )?))),
        Kind::Ingress => built(Object::Ingress(Box::new(typed::<Ingress>(object)?))),
        Kind::Claim => built(Object::Claim(Box::new(typed::<PersistentVolumeClaim>(
            object,
        )?))),
        Kind::Autoscaler => built(Object::Autoscaler(Box::new(typed::<
            HorizontalPodAutoscaler,
        >(object)?))),
        Kind::Budget => built(Object::Budget(Box::new(typed::<PodDisruptionBudget>(
            object,
        )?))),
        Kind::Policy => built(Object::Policy(Box::new(typed::<NetworkPolicy>(object)?))),
        Kind::HttpRoute => Some(Object::HttpRoute(Box::new(RouteInfo::read(&with_types(
            object, resource,
        )?)))),
        Kind::GrpcRoute => Some(Object::GrpcRoute(Box::new(RouteInfo::read(&with_types(
            object, resource,
        )?)))),
        Kind::TlsRoute => Some(Object::TlsRoute(Box::new(RouteInfo::read(&with_types(
            object, resource,
        )?)))),
        Kind::TcpRoute => Some(Object::TcpRoute(Box::new(RouteInfo::read(&with_types(
            object, resource,
        )?)))),
        Kind::UdpRoute => Some(Object::UdpRoute(Box::new(RouteInfo::read(&with_types(
            object, resource,
        )?)))),
        Kind::Gateway => Some(Object::Gateway(Box::new(GatewayInfo::read(&with_types(
            object, resource,
        )?)))),
        Kind::ListenerSet => Some(Object::ListenerSet(Box::new(ListenerSetInfo::read(
            &with_types(object, resource)?,
        )))),
    }
}

/// One update from the layer as the map takes it.
pub(super) fn feeds_of(update: Update, types: &BTreeMap<Kind, ApiResource>) -> Vec<Feed> {
    match update {
        Update::Whole { slot, objects, .. } => {
            let Some(kind) = Kind::of(&slot.kind) else {
                return Vec::new();
            };
            vec![Feed::Relisted {
                kind,
                namespace: slot.namespace,
                objects: objects
                    .iter()
                    .filter_map(|object| parse(kind, object, types))
                    .collect(),
            }]
        }
        Update::Applied { slot, object } => Kind::of(&slot.kind)
            .and_then(|kind| parse(kind, &object, types))
            .map(Feed::Applied)
            .into_iter()
            .collect(),
        Update::Deleted { slot, object } => Kind::of(&slot.kind)
            .and_then(|kind| parse(kind, &object, types))
            .map(Feed::Deleted)
            .into_iter()
            .collect(),
        Update::State { slot, state } => Kind::of(&slot.kind)
            .map(|kind| Feed::Read {
                kind,
                namespace: slot.namespace,
                reading: state,
            })
            .into_iter()
            .collect(),
        Update::HandedOver => Vec::new(),
    }
}

/// Feeds `map` from the layer until it closes the channel, then ends the
/// map: the cluster was let go, and every stream on it says so. What arrived
/// together is parsed together, off the reactor.
pub async fn pump(
    mut updates: mpsc::Receiver<impl Into<Update>>,
    map: Arc<ClusterMap>,
    mut types: BTreeMap<Kind, ApiResource>,
    mut unresolved: BTreeSet<Kind>,
    resolve: Option<Resolve>,
    // How often discovery is asked again while something is held: a quiet
    // cluster sends nothing else that would ask.
    again: std::time::Duration,
) {
    let Some(resolve) = resolve else {
        return pump_resolved(updates, map, types).await;
    };
    // What arrived for a kind discovery could not name: parsed without its
    // type it would be dropped, and its list read as empty.
    let mut held: BTreeMap<Kind, BTreeMap<crate::ownership::SlotKey, Kept>> = BTreeMap::new();
    let mut said: BTreeMap<Kind, String> = BTreeMap::new();
    let mut arrived: u64 = 0;
    // A kind discovery says is not served is not a kind read and empty, whatever
    // the layer last said of it: its objects cannot be parsed without a type.
    let mut unserved: BTreeSet<Kind> = Kind::ALL
        .iter()
        .copied()
        .filter(|kind| kind.optional() && !types.contains_key(kind) && !unresolved.contains(kind))
        .collect();
    let mut retry = tokio::time::interval_at(tokio::time::Instant::now() + again, again);
    retry.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        let batch = tokio::select! {
            first = updates.recv() => {
                let Some(first) = first else { break };
                let mut batch = vec![first.into()];
                while let Ok(more) = updates.try_recv() {
                    batch.push(more.into());
                }
                batch
            }
            _ = retry.tick(), if !held.is_empty() => Vec::new(),
        };
        // The layer reading a kind discovery said is not served is word that
        // the answer was old: the kind is asked about again before its
        // updates are judged.
        for update in &batch {
            let Some(kind) = kind_of(update).filter(|kind| unserved.contains(kind)) else {
                continue;
            };
            if !matches!(
                update,
                Update::State {
                    state: Reading::Unserved,
                    ..
                }
            ) {
                unserved.remove(&kind);
                unresolved.insert(kind);
            }
        }
        let waiting: BTreeSet<Kind> = batch
            .iter()
            .filter_map(kind_of)
            .chain(held.keys().copied())
            .filter(|kind| unresolved.contains(kind))
            .collect();
        for kind in waiting {
            match resolve(kind).await {
                Ok(Some(resource)) => {
                    types.insert(kind, resource);
                    unresolved.remove(&kind);
                    said.remove(&kind);
                }
                Ok(None) => {
                    unserved.insert(kind);
                    unresolved.remove(&kind);
                    said.remove(&kind);
                }
                Err(why) => {
                    said.insert(kind, why);
                }
            }
        }
        let named: Vec<Kind> = held
            .keys()
            .copied()
            .filter(|kind| !unresolved.contains(kind))
            .collect();
        let mut replayed: Vec<(u64, Update)> = named
            .iter()
            .flat_map(|kind| held.remove(kind).unwrap_or_default().into_values())
            .flat_map(Kept::replay)
            .collect();
        // In the order it came: the cluster's list and a namespace's overlap,
        // and the later replaces the earlier.
        replayed.sort_by_key(|(at, _)| *at);
        let mut ready = Vec::new();
        for update in replayed.into_iter().map(|(_, update)| update).chain(batch) {
            match kind_of(&update) {
                Some(kind) if unserved.contains(&kind) => {
                    if let Update::State { slot, .. } = update {
                        ready.push(Update::State {
                            slot,
                            state: Reading::Unserved,
                        });
                    }
                }
                Some(kind) if unresolved.contains(&kind) => {
                    // The map is told the kind was not read, in discovery's
                    // words, never that it was read and holds nothing.
                    if let Update::State { slot, .. } = &update {
                        ready.push(Update::State {
                            slot: slot.clone(),
                            state: Reading::Failed {
                                message: said.get(&kind).cloned().unwrap_or_default(),
                            },
                        });
                    }
                    if let Some(slot) = slot_of(&update).cloned() {
                        arrived += 1;
                        held.entry(kind)
                            .or_default()
                            .entry(slot)
                            .or_default()
                            .keep(arrived, update);
                    }
                }
                _ => ready.push(update),
            }
        }
        if !ready.is_empty() && !feed_batch(ready, &map, &types).await {
            break;
        }
    }
    map.end();
}

/// How often a map asks discovery again for a kind it holds updates for.
pub const RESOLVE_AGAIN: std::time::Duration = std::time::Duration::from_secs(30);

/// The pump where every kind's type is known from the open.
async fn pump_resolved(
    mut updates: mpsc::Receiver<impl Into<Update>>,
    map: Arc<ClusterMap>,
    types: BTreeMap<Kind, ApiResource>,
) {
    while let Some(first) = updates.recv().await {
        let mut batch = vec![first.into()];
        while let Ok(more) = updates.try_recv() {
            batch.push(more.into());
        }
        if !feed_batch(batch, &map, &types).await {
            break;
        }
    }
    map.end();
}

/// Parses a batch off the reactor and feeds it to the map; `false` where the
/// parse could not run.
async fn feed_batch(
    batch: Vec<Update>,
    map: &ClusterMap,
    types: &BTreeMap<Kind, ApiResource>,
) -> bool {
    let types = Arc::new(types.clone());
    let Ok(feeds) = tokio::task::spawn_blocking(move || {
        batch
            .into_iter()
            .flat_map(|update| feeds_of(update, &types))
            .collect::<Vec<_>>()
    })
    .await
    else {
        return false;
    };
    map.feed(feeds);
    true
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    /// A kind discovery could not name for long kept every update for it: each
    /// relist on top of the last, each change to one object again, a bounded
    /// channel turned into a store that only grew. Fails if a newer set does
    /// not replace an older one with its changes, or a newer word on an object
    /// does not replace the older.
    #[test]
    fn a_kind_discovery_cannot_name_keeps_one_copy_of_its_list() {
        let gateways = crate::ownership::SlotKey {
            kind: Kind::Gateway.key(),
            namespace: None,
        };
        let object = |name: &str, version: u32| {
            Arc::new(
                serde_json::from_value::<DynamicObject>(json!({
                    "metadata": { "name": name, "namespace": "infra", "resourceVersion": version.to_string() },
                    "spec": { "gatewayClassName": "envoy", "listeners": [] },
                }))
                .expect("a dynamic object"),
            )
        };
        let mut kept = Kept::default();
        kept.keep(
            1,
            Update::State {
                slot: gateways.clone(),
                state: Reading::Synced,
            },
        );
        kept.keep(
            2,
            Update::Whole {
                slot: gateways.clone(),
                why: crate::feeds::Whole::Fresh,
                objects: vec![object("a", 1), object("b", 1)],
            },
        );
        for version in 2..100 {
            kept.keep(
                u64::from(version) + 1,
                Update::Applied {
                    slot: gateways.clone(),
                    object: object("c", version),
                },
            );
        }
        let replayed: Vec<String> = kept
            .replay()
            .map(|(_, update)| match update {
                Update::State { .. } => "state".to_string(),
                Update::Whole { objects, .. } => format!("whole {}", objects.len()),
                Update::Applied { object, .. } => format!(
                    "applied {}",
                    object.metadata.resource_version.clone().unwrap_or_default()
                ),
                other => format!("{other:?}"),
            })
            .collect();
        assert_eq!(replayed, ["state", "whole 2", "applied 99"]);

        let mut kept = Kept::default();
        kept.keep(
            1,
            Update::Whole {
                slot: gateways.clone(),
                why: crate::feeds::Whole::Fresh,
                objects: vec![object("a", 1), object("b", 1)],
            },
        );
        kept.keep(
            2,
            Update::Applied {
                slot: gateways.clone(),
                object: object("c", 1),
            },
        );
        kept.keep(
            3,
            Update::Whole {
                slot: gateways.clone(),
                why: crate::feeds::Whole::Relist,
                objects: vec![object("a", 2)],
            },
        );
        let replayed: Vec<_> = kept.replay().collect();
        assert!(
            matches!(
                replayed.as_slice(),
                [(3, Update::Whole { slot, why: crate::feeds::Whole::Relist, objects })]
                    if *slot == gateways && objects == &[object("a", 2)]
            ),
            "{replayed:?}"
        );
    }
}
