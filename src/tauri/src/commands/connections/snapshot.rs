//! The namespace snapshot: one list per kind, taken once and read from both
//! ends.

use super::*;
use crate::client::served::ServedIndex;
use crate::commands::other_policies::Discovery;

/// One list per kind, taken once and read from both ends.
pub(super) struct Snapshot {
    /// All three carry their failure rather than aborting the call. A
    /// neighbourhood is a set of independent reads, and one the cluster
    /// refused is a gap in the answer, not the end of it: the subject is
    /// usually still readable, and a page that dies whole tells a person
    /// nothing at all about the object they opened.
    pub(super) pods: Read<Pod>,
    pub(super) services: Read<Service>,
    pub(super) ingresses: Read<Ingress>,
    /// `Err` carries the refusal, and it is not an empty list. A token
    /// without `persistentvolumeclaims` used to reach `named_object` with no
    /// claims at all, which resolved every claim a pod mounts to
    /// `Existence::Missing` and told a person, in red, that a volume that is
    /// mounted and healthy does not exist.
    pub(super) claims: Read<PersistentVolumeClaim>,
    /// `Err` carries why the read failed, and is not the same answer as an
    /// empty list: `autoscaling/v2` is not served by every cluster this app
    /// connects to, and "nothing scales this" is not what a 404 means.
    pub(super) autoscalers: Read<HorizontalPodAutoscaler>,
    pub(super) budgets: Read<PodDisruptionBudget>,
    /// Read for one question: whether a Service matching no pod is behind
    /// workloads scaled to zero. A refusal leaves that unsaid and nothing else.
    pub(super) deployments: Read<Deployment>,
    pub(super) stateful_sets: Read<StatefulSet>,
    /// Which pods are a Deployment's own: those its `ReplicaSets` control, by
    /// uid. A refusal reads them off the `ReplicaSets`' names instead.
    pub(super) replica_sets: Read<ReplicaSet>,
    /// The namespace's `FailedCreate` warnings: a `StatefulSet` refused its
    /// pods says so nowhere else.
    pub(super) refusals: Read<k8s_openapi::api::core::v1::Event>,
    /// Read for one question: whether the policies on a Service's pods shut
    /// them to every client. A refusal leaves that unsaid and nothing else.
    pub(super) policies: CodedRead<k8s_openapi::api::networking::v1::NetworkPolicy>,
    /// The other engines' policies in force beside them, without which
    /// `policies` is not the whole of what decides.
    pub(super) others: crate::resources::OtherPolicies,
    /// What every Service in the namespace publishes, in one list keyed by
    /// the `kubernetes.io/service-name` label — the same shape the Services
    /// and the Ingresses are read under.
    pub(super) slices: Read<EndpointSlice>,
    /// Only read where the slice list did not answer. A cluster below 1.21
    /// serves no `discovery.k8s.io/v1` at all, and a confident empty there
    /// would be the app inventing an outage out of its own API version.
    pub(super) legacy: Read<Endpoints>,
    /// When the lists were asked for: an answer read from them is no newer.
    pub(super) taken_at: chrono::DateTime<chrono::Utc>,
    /// The namespace's Gateway API routes, all five kinds in one list —
    /// empty where the caller brought no detection, or the cluster serves
    /// none of them. A kind whose list failed is in `gateway_unread`.
    pub(super) gateway_routes: Vec<crate::resources::RouteInfo>,
    /// Every Gateway in the cluster, unscoped: a route in this namespace
    /// ordinarily attaches to a Gateway in another one, and a
    /// namespace-scoped list would call every such parent missing.
    pub(super) gateways: Option<Vec<crate::resources::GatewayInfo>>,
    /// Every `ListenerSet`, read beside the Gateways: a route naming a set
    /// resolves through the set's own parentRef. `None` where not read.
    pub(super) listener_sets: Option<Vec<crate::resources::ListenerSetInfo>>,
    /// Every `GatewayClass`, read by the reader the Gateways pages use: `Err`
    /// with the cluster's words where the list was refused or failed, and
    /// `None` where this caller does not ask about classes at all.
    pub(super) gateway_classes:
        Option<std::result::Result<Vec<crate::resources::GatewayClassInfo>, String>>,
    /// The Gateway API kinds whose list failed.
    pub(super) gateway_unread: Vec<UnexploredKind>,
}

/// Snapshots shared by the calls that arrive together.
///
/// "My services" with twelve pins asked for twelve neighbourhoods at once,
/// and each listed its namespace's seven kinds again: ~120 lists a round for
/// what was mostly three namespaces. Calls for the same (context, namespace,
/// Gateway kinds) share one read in flight, and reuse it for [`SHARED_FOR`].
/// A snapshot with any read that failed is not kept past its own flight — a
/// refusal is an answer for the callers who were waiting, not for the next.
pub struct Snapshots {
    entries: dashmap::DashMap<SnapshotKey, Held>,
    kept_for: std::time::Duration,
}

impl Default for Snapshots {
    fn default() -> Self {
        Self {
            entries: dashmap::DashMap::new(),
            kept_for: SHARED_FOR,
        }
    }
}

type SnapshotKey = (String, String, String);
type SnapshotCell = Arc<tokio::sync::OnceCell<Arc<Snapshot>>>;
/// A shared read: when it began, by both clocks, and its answer once it lands.
type Held = (
    std::time::Instant,
    chrono::DateTime<chrono::Utc>,
    SnapshotCell,
);

/// How long a finished snapshot is reused: enough for a round of cards that
/// arrived a little apart. Kept short because an edit is followed by a
/// re-read, and an answer from before the edit would show the old object
/// for a whole polling interval. A read still in flight is shared however
/// long it takes.
pub(super) const SHARED_FOR: std::time::Duration = std::time::Duration::from_millis(250);

impl Snapshots {
    #[cfg(test)]
    pub(super) async fn get(
        &self,
        context: &str,
        ctx: &ResourceContext,
        gateway: Option<&crate::resources::GatewayApiDetection>,
    ) -> Result<Arc<Snapshot>> {
        Ok(self.take(context, ctx, gateway, None, None).await?.0)
    }

    /// The snapshot, and whether its read began before this call asked. A
    /// read that began before `not_before` is not joined: one that begins
    /// now answers, for the callers after it to share.
    async fn take(
        &self,
        context: &str,
        ctx: &ResourceContext,
        gateway: Option<&crate::resources::GatewayApiDetection>,
        not_before: Option<chrono::DateTime<chrono::Utc>>,
        served: Option<&ServedIndex>,
    ) -> Result<(Arc<Snapshot>, bool)> {
        let key = (
            context.to_string(),
            ctx.namespace.clone().unwrap_or_default(),
            gateway
                .filter(|d| d.installed)
                .map(|d| {
                    d.kinds
                        .iter()
                        .map(|k| format!("{}@{}", k.plural, k.read_version))
                        .collect::<Vec<_>>()
                        .join(",")
                })
                .unwrap_or_default(),
        );
        let now = std::time::Instant::now();
        self.entries.retain(|_, (at, _, cell)| {
            !cell.initialized() || now.duration_since(*at) < self.kept_for
        });
        let (cell, joined) = match self.entries.entry(key.clone()) {
            dashmap::Entry::Occupied(held)
                if not_before.is_none_or(|after| held.get().1 >= after) =>
            {
                (held.get().2.clone(), true)
            }
            entry => {
                let cell = SnapshotCell::default();
                entry.insert((now, chrono::Utc::now(), cell.clone()));
                (cell, false)
            }
        };
        let snapshot = cell
            .get_or_try_init(|| async {
                let discovery = served.map(|served| Discovery { served, context });
                Snapshot::of(ctx, gateway, discovery).await.map(Arc::new)
            })
            .await?
            .clone();
        if snapshot.any_unread() {
            self.entries
                .remove_if(&key, |_, (_, _, held)| Arc::ptr_eq(held, &cell));
        }
        Ok((snapshot, joined))
    }
}

/// Where a neighbourhood's snapshot comes from: read fresh, or shared through
/// [`Snapshots`] under a context's name.
#[derive(Clone, Copy, Default)]
pub struct Source<'a> {
    pub(super) shared: Option<(&'a Snapshots, &'a str)>,
    /// The context's discovery, where the caller holds it; read afresh where not.
    pub(super) served: Option<&'a ServedIndex>,
    /// A shared read that began before this answers nobody here.
    pub(super) not_before: Option<chrono::DateTime<chrono::Utc>>,
}

impl<'a> Source<'a> {
    #[must_use]
    pub fn shared(snapshots: &'a Snapshots, context: &'a str) -> Self {
        Self {
            shared: Some((snapshots, context)),
            served: None,
            not_before: None,
        }
    }

    /// Reads which kinds the cluster serves through `served`, which the
    /// context's other readers share.
    #[must_use]
    pub fn discovering(self, served: &'a ServedIndex) -> Self {
        Self {
            served: Some(served),
            ..self
        }
    }

    /// Joins no shared read that began before `at`: the caller has seen the
    /// cluster change since, and a read from before it would answer for it.
    #[must_use]
    pub fn not_before(self, at: Option<chrono::DateTime<chrono::Utc>>) -> Self {
        Self {
            not_before: at,
            ..self
        }
    }

    pub(super) async fn snapshot(
        self,
        ctx: &ResourceContext,
        gateway: Option<&crate::resources::GatewayApiDetection>,
    ) -> Result<Arc<Snapshot>> {
        match self.shared {
            Some((snapshots, context)) => Ok(snapshots
                .take(context, ctx, gateway, self.not_before, self.served)
                .await?
                .0),
            None => Snapshot::of(ctx, gateway, None).await.map(Arc::new),
        }
    }

    /// The snapshot a subject is read out of. A shared read that began before
    /// this call and lacks the subject is no word on it — the object may be
    /// newer than the read — so one that begins now answers instead.
    pub(super) async fn subject_snapshot(
        self,
        ctx: &ResourceContext,
        gateway: Option<&crate::resources::GatewayApiDetection>,
        lacks_subject: impl Fn(&Snapshot) -> bool,
    ) -> Result<Arc<Snapshot>> {
        let Some((snapshots, context)) = self.shared else {
            return Snapshot::of(ctx, gateway, None).await.map(Arc::new);
        };
        let (snapshot, joined) = snapshots
            .take(context, ctx, gateway, self.not_before, self.served)
            .await?;
        if joined && lacks_subject(&snapshot) {
            let now = Some(chrono::Utc::now());
            return Ok(snapshots
                .take(context, ctx, gateway, now, self.served)
                .await?
                .0);
        }
        Ok(snapshot)
    }
}

/// Whether a list that answered holds nothing `is_it` picks.
pub(super) fn lacks<K>(list: &Read<K>, is_it: impl Fn(&K) -> bool) -> bool {
    list.as_ref().is_ok_and(|items| !items.iter().any(is_it))
}

/// A list whose failure is part of the answer rather than the end of it, and
/// so is carried alongside the items instead of aborting the whole call.
pub(super) type Read<K> = std::result::Result<Vec<K>, String>;

pub(super) fn read<K: Clone>(list: kube::Result<kube::core::ObjectList<K>>) -> Read<K> {
    // Through the app's own `Error`, not `kube::Error`'s Display. That is
    // the one place a 401 gets its `CREDENTIALS_EXPIRED:` prefix and a
    // timed-out read its `READ_DEADLINE:` one — the wire formats the
    // frontend matches on — and the only place an API failure is turned
    // into the cluster's own sentence rather than kube 4's `Status` struct
    // printed at the reader.
    list.map(|list| list.items)
        .map_err(|err| Error::from(err).said())
}

/// [`read`], except for a session the cluster no longer accepts. That is not
/// one kind unread but every read failing, and the frontend has to hear it as
/// `CREDENTIALS_EXPIRED` to ask for a sign-in.
pub(super) fn read_live<K: Clone>(
    list: kube::Result<kube::core::ObjectList<K>>,
) -> Result<Read<K>> {
    Ok(coded_live(list)?.map_err(|unread| unread.said))
}

/// A [`Read`] whose failure keeps its code, where a reader tells a refusal
/// from a fault.
pub(super) type CodedRead<K> = std::result::Result<Vec<K>, crate::resources::ListUnread>;

/// [`read_live`], with the failure's code kept beside its words.
pub(super) fn coded_live<K: Clone>(
    list: kube::Result<kube::core::ObjectList<K>>,
) -> Result<CodedRead<K>> {
    match list {
        Ok(list) => Ok(Ok(list.items)),
        Err(err) => match Error::from(err) {
            expired @ Error::CredentialsExpired(_) => Err(expired),
            other => Ok(Err(other.into())),
        },
    }
}

/// The subject, out of the list it would be in.
///
/// The two failures are different answers, and this is the only place that
/// keeps them apart. A list that answered and does not hold the name means
/// the object is gone. A list nobody could read means nobody knows, and
/// "not found" there tells a person their object was deleted while it is
/// running.
pub(super) fn found<'a, K>(
    list: &'a Read<K>,
    kind: &str,
    namespace: &str,
    name: &str,
    is_it: impl Fn(&K) -> bool,
) -> Result<&'a K> {
    let items = list.as_ref().map_err(|said| Error::ListUnread {
        kind: kind.to_string(),
        name: name.to_string(),
        said: said.clone(),
    })?;
    items
        .iter()
        .find(|item| is_it(item))
        .ok_or_else(|| Error::not_found(kind, name, namespace))
}

/// The subject, out of its own GET, gone in the same words [`found`] uses.
///
/// Only a 404 that names this object is its absence. One that names nothing
/// is a path the cluster does not serve, and keeps the cluster's words.
pub(super) fn got<K>(
    answer: kube::Result<K>,
    kind: &str,
    namespace: &str,
    name: &str,
) -> Result<K> {
    answer.map_err(|err| match err {
        kube::Error::Api(status)
            if status.code == 404 && status.details.as_ref().is_some_and(|d| d.name == name) =>
        {
            Error::not_found(kind, name, namespace)
        }
        other => Error::from(other),
    })
}

impl Snapshot {
    /// The namespace's pods, Services, Ingresses, claims, autoscalers and
    /// disruption budgets, in six concurrent lists.
    ///
    /// The pods are listed unscoped on purpose. A Service's readiness is a
    /// fact about every pod it selects, and a selector-scoped list would only
    /// ever show the subject's own — which is how a Service that looks empty
    /// from one workload turns out to be served by another.
    pub(super) async fn of(
        ctx: &ResourceContext,
        gateway: Option<&crate::resources::GatewayApiDetection>,
        discovery: Option<Discovery<'_>>,
    ) -> Result<Self> {
        let own = ServedIndex::default();
        let discovery = discovery.unwrap_or(Discovery {
            served: &own,
            context: "",
        });
        Box::pin(Self::read(ctx, gateway, discovery)).await
    }

    async fn read(
        ctx: &ResourceContext,
        gateway: Option<&crate::resources::GatewayApiDetection>,
        discovery: Discovery<'_>,
    ) -> Result<Self> {
        let taken_at = chrono::Utc::now();
        let params = ListParams::default();
        let pods_api = ctx.namespaced_api::<Pod>();
        let services_api = ctx.namespaced_api::<Service>();
        let ingresses_api = ctx.namespaced_api::<Ingress>();
        let claims_api = ctx.namespaced_api::<PersistentVolumeClaim>();
        let autoscalers_api = ctx.namespaced_api::<HorizontalPodAutoscaler>();
        let budgets_api = ctx.namespaced_api::<PodDisruptionBudget>();
        let slices_api = ctx.namespaced_api::<EndpointSlice>();
        let deployments_api = ctx.namespaced_api::<Deployment>();
        let sets_api = ctx.namespaced_api::<StatefulSet>();
        let replica_sets_api = ctx.namespaced_api::<ReplicaSet>();
        let events_api = ctx.namespaced_api::<k8s_openapi::api::core::v1::Event>();
        let policies_api = ctx.namespaced_api::<k8s_openapi::api::networking::v1::NetworkPolicy>();
        let refused = ListParams::default().fields("type=Warning,reason=FailedCreate");
        let (
            pods,
            services,
            ingresses,
            claims,
            autoscalers,
            budgets,
            slices,
            deployments,
            stateful_sets,
            replica_sets,
            refusals,
            policies,
            others,
        ) = tokio::join!(
            pods_api.list(&params),
            services_api.list(&params),
            ingresses_api.list(&params),
            claims_api.list(&params),
            autoscalers_api.list(&params),
            budgets_api.list(&params),
            slices_api.list(&params),
            deployments_api.list(&params),
            sets_api.list(&params),
            replica_sets_api.list(&params),
            events_api.list(&refused),
            policies_api.list(&params),
            discovery.other_policies(&ctx.client, ctx.namespace.as_deref()),
        );
        let slices = read_live(slices)?;
        // The one read that is not in the join, and deliberately: it is the
        // fallback for a cluster that serves no slices, and paying a round
        // trip for it on every call to every other cluster would be the cost
        // this feature is supposed to bring down.
        let legacy = match slices {
            Ok(_) => Err("the slices answered".to_string()),
            Err(_) => read_live(ctx.namespaced_api::<Endpoints>().list(&params).await)?,
        };
        let (gateway_routes, gateways, listener_sets, gateway_classes, gateway_unread) =
            gateway_lists(ctx, gateway).await?;
        Ok(Self {
            pods: read_live(pods)?,
            services: read_live(services)?,
            ingresses: read_live(ingresses)?,
            claims: read_live(claims)?,
            autoscalers: read_live(autoscalers)?,
            budgets: read_live(budgets)?,
            deployments: read_live(deployments)?,
            stateful_sets: read_live(stateful_sets)?,
            replica_sets: read_live(replica_sets)?,
            refusals: read_live(refusals)?,
            policies: coded_live(policies)?,
            others,
            slices,
            legacy,
            taken_at,
            gateway_routes,
            gateways,
            listener_sets,
            gateway_classes,
            gateway_unread,
        })
    }

    /// A namespace's lists as the cluster map holds them, and what the map
    /// reads beside them. The `FailedCreate` refusals are the held Warnings
    /// carrying that reason, the field selector [`Self::read`] asks for; the
    /// legacy Endpoints are never held, so a refused slice list falls back to
    /// the pods' readiness.
    pub(super) fn from_stores(held: super::map::Held) -> (Self, super::map::Beside) {
        let refusals = held.warnings.as_ref().map_err(Clone::clone).map(|events| {
            events
                .iter()
                .filter(|event| event.reason.as_deref() == Some("FailedCreate"))
                .cloned()
                .collect()
        });
        let legacy = match &held.slices {
            Ok(_) => Err("the slices answered".to_string()),
            Err(said) => Err(said.clone()),
        };
        (
            Self {
                pods: held.pods,
                services: held.services,
                ingresses: held.ingresses,
                claims: held.claims,
                autoscalers: held.autoscalers,
                budgets: held.budgets,
                deployments: held.deployments,
                stateful_sets: held.stateful_sets,
                replica_sets: held.replica_sets,
                refusals,
                policies: held.policies,
                others: held.others,
                slices: held.slices,
                legacy,
                taken_at: held.taken_at,
                gateway_routes: held.gateway_routes,
                gateways: held.gateways,
                listener_sets: held.listener_sets,
                gateway_classes: None,
                gateway_unread: held.gateway_unread,
            },
            super::map::Beside {
                namespace: held.namespace,
                daemon_sets: held.daemon_sets,
                jobs: held.jobs,
                cron_jobs: held.cron_jobs,
                warnings: held.warnings,
                config_maps: held.config_maps,
                secrets: held.secrets,
                accounts: held.accounts,
                gateways_here: held.gateways_here,
                routes_read: held.routes_read,
            },
        )
    }

    /// Whether any list failed, which makes the snapshot one caller's answer
    /// and not one to hand the next.
    pub(super) fn any_unread(&self) -> bool {
        self.pods.is_err()
            || self.services.is_err()
            || self.ingresses.is_err()
            || self.claims.is_err()
            || self.autoscalers.is_err()
            || self.budgets.is_err()
            || (self.slices.is_err() && self.legacy.is_err())
            || !self.gateway_unread.is_empty()
    }

    /// The items, or none where the read did not answer.
    ///
    /// A caller that turns an empty answer into a *statement* — "no Service
    /// fronts this", "this selects no pods" — must not lean on these alone:
    /// the refusal is named in `not_looked_at`, and the surface owes the
    /// reader that instead of the negative.
    pub(super) fn pods(&self) -> &[Pod] {
        self.pods.as_deref().unwrap_or_default()
    }

    pub(super) fn services(&self) -> &[Service] {
        self.services.as_deref().unwrap_or_default()
    }

    pub(super) fn ingresses(&self) -> &[Ingress] {
        self.ingresses.as_deref().unwrap_or_default()
    }

    /// The namespace's Deployments and `StatefulSets`, as the scaled-to-zero
    /// rule reads them.
    pub(super) fn makers(&self) -> Vec<published::PodMaker<'_>> {
        published::makers(
            self.deployments.as_deref().unwrap_or_default(),
            self.stateful_sets.as_deref().unwrap_or_default(),
            self.replica_sets.as_deref().ok(),
            self.refusals
                .as_deref()
                .ok()
                .zip(self.pods.as_deref().ok())
                .map(|(events, pods)| published::Refusals { events, pods }),
        )
    }

    /// Whether both lists [`Self::makers`] reads were read.
    pub(super) fn makers_read(&self) -> bool {
        self.deployments.is_ok() && self.stateful_sets.is_ok()
    }

    /// What one Service publishes, from whichever object answered.
    ///
    /// The three sources produce one shape, so nothing downstream branches on
    /// which one spoke — it only says so. `None` where none of the three was
    /// read: a count of zero there would be nobody's, and reads as "no
    /// endpoints" all the same.
    pub(super) fn published_of(
        &self,
        svc: &Service,
        svc_ref: ObjectRef,
        selected: &[&Pod],
    ) -> Option<ServicePublished> {
        match (&self.slices, &self.legacy) {
            (Ok(slices), _) => Some(published::from_slices(
                svc,
                svc_ref,
                &published::slices_of(slices, &svc.name_any()),
                selected,
            )),
            (Err(_), Ok(legacy)) => Some(published::from_legacy(
                svc,
                svc_ref,
                legacy.iter().find(|ep| ep.name_any() == svc.name_any()),
            )),
            (Err(_), Err(_)) => self
                .pods
                .is_ok()
                .then(|| published::from_pod_readiness(svc, svc_ref, selected)),
        }
    }

    /// Why nothing says what a Service publishes: the cluster's words
    /// refusing the slices, where the legacy object and the pods went unread
    /// with them.
    pub(super) fn published_unread(&self) -> Option<&str> {
        let slices = self.slices.as_ref().err()?;
        (self.legacy.is_err() && self.pods.is_err()).then_some(slices.as_str())
    }
}

const ROUTE_KINDS: [&str; 5] = ["HTTPRoute", "GRPCRoute", "TLSRoute", "TCPRoute", "UDPRoute"];

/// The Gateway API halves of a snapshot, where the caller brought the
/// cluster's detection along.
///
/// The detection is the frontend's cached one-scan-per-cluster answer —
/// passed in rather than re-derived here, so a workload page costs no CRD
/// list. A kind whose list fails is named unread, and the page draws the
/// chain it has rather than failing the whole neighbourhood.
///
/// The gateways come back as `None` when that list was never read — no
/// detection, the kind not served, or the list refused. "The API server does
/// not have this Gateway" is a claim only a list that answered can make, and
/// a namespace-scoped reader gets a 403 on this cluster-wide one.
pub(super) async fn gateway_lists(
    ctx: &ResourceContext,
    gateway: Option<&crate::resources::GatewayApiDetection>,
) -> Result<(
    Vec<crate::resources::RouteInfo>,
    Option<Vec<crate::resources::GatewayInfo>>,
    Option<Vec<crate::resources::ListenerSetInfo>>,
    Option<std::result::Result<Vec<crate::resources::GatewayClassInfo>, String>>,
    Vec<UnexploredKind>,
)> {
    use crate::resources::{GatewayClassInfo, GatewayInfo, ListenerSetInfo, RouteInfo};

    let Some(detection) = gateway.filter(|d| d.installed) else {
        return Ok((Vec::new(), None, None, None, Vec::new()));
    };

    let params = ListParams::default();
    // Cluster-wide on purpose, twice over: a route in another namespace may
    // cross-namespace-target this Service through a ReferenceGrant, and its
    // gateway may live in a third namespace still. Scoping either list to
    // the subject's namespace silently hid both. Kinds list concurrently —
    // six serial round trips were pure latency.
    //
    // A reader bound to a namespace is refused both, and can often still
    // list the routes in its own: those are read so the chain keeps the way
    // in it can see, and the kind stays unread for the namespaces it cannot.
    // Not the Gateways: a partial list would read as "this Gateway does not
    // exist" for every one outside it.
    let fetches = detection.kinds.iter().map(|served| {
        let api_resource = served.api_resource();
        let kind = served.kind.clone();
        let everywhere = ctx.dynamic_api_for_resource(&api_resource, true);
        let here = ctx
            .namespace
            .clone()
            .filter(|_| ROUTE_KINDS.contains(&kind.as_str()))
            .map(|ns| {
                let api = kube::Api::<kube::core::DynamicObject>::namespaced_with(
                    ctx.client.clone(),
                    &ns,
                    &api_resource,
                );
                (ns, api)
            });
        let params = params.clone();
        async move {
            let list = everywhere.list(&params).await.map_err(Error::from);
            let here = match (list.as_ref().is_err_and(Error::is_refusal), here) {
                (true, Some((ns, api))) => Some((ns, api.list(&params).await.map_err(Error::from))),
                _ => None,
            };
            (kind, api_resource, list, here)
        }
    });
    let mut routes = Vec::new();
    let mut gateways: Option<Vec<crate::resources::GatewayInfo>> = None;
    // `None` until the kind answers: not having read the sets and having
    // found none are different facts, and the graph reports a route's
    // Gateway missing on the strength of the second.
    // A cluster that serves no ListenerSet has none.
    let mut sets: Option<Vec<ListenerSetInfo>> = (!detection
        .kinds
        .iter()
        .any(|served| served.kind == "ListenerSet"))
    .then(Vec::new);
    // As the Routes page reads them: a cluster that serves no GatewayClass
    // has none, and a list that was refused or failed is said so, never
    // taken for "every class is claimed".
    let mut classes: std::result::Result<Vec<GatewayClassInfo>, String> = Ok(Vec::new());
    let mut unread = Vec::new();
    for (kind, api_resource, list, here) in futures::future::join_all(fetches).await {
        let items = match (list, here) {
            (Ok(list), _) => list.items,
            (Err(expired @ Error::CredentialsExpired(_)), _)
            | (Err(_), Some((_, Err(expired @ Error::CredentialsExpired(_))))) => {
                return Err(expired)
            }
            (Err(refused), Some((ns, Ok(list)))) => {
                unread.push(UnexploredKind::namespace_only(
                    &kind,
                    &api_resource.api_version,
                    &ns,
                    &refused.said(),
                ));
                list.items
            }
            (Err(failed), _) => {
                if kind == "GatewayClass" {
                    classes = Err(failed.said());
                }
                unread.push(UnexploredKind::unanswered(
                    &kind,
                    &api_resource.api_version,
                    &failed.said(),
                ));
                continue;
            }
        };
        match kind.as_str() {
            kind if ROUTE_KINDS.contains(&kind) => {
                routes.extend(items.into_iter().map(|obj| {
                    RouteInfo::read(&crate::commands::gateway::with_types(obj, &api_resource))
                }));
            }
            "Gateway" => {
                gateways
                    .get_or_insert_with(Vec::new)
                    .extend(items.into_iter().map(|obj| {
                        GatewayInfo::read(&crate::commands::gateway::with_types(obj, &api_resource))
                    }));
            }
            "GatewayClass" => {
                classes = Ok(items.iter().map(GatewayClassInfo::read).collect());
            }
            "ListenerSet" => {
                sets.get_or_insert_with(Vec::new)
                    .extend(items.into_iter().map(|obj| {
                        ListenerSetInfo::read(&crate::commands::gateway::with_types(
                            obj,
                            &api_resource,
                        ))
                    }));
            }
            _ => {}
        }
    }
    // Without this every Gateway here carries an empty set list that nothing
    // marked unread, and a route naming a ListenerSet resolves to no Gateway
    // at all — which the graph then reports as a Gateway that does not exist.
    if let Some(gateways) = gateways.as_mut() {
        for gateway in gateways.iter_mut() {
            gateway.merge_listener_sets(sets.as_deref());
        }
    }
    Ok((routes, gateways, sets, Some(classes), unread))
}

#[cfg(test)]
mod refused_list_tests {
    use super::*;

    const REFUSED: &str = "ApiError: services is forbidden: User \
         \"system:serviceaccount:k8s-gui-test:narrow\" cannot list resource \
         \"services\" in API group \"\" in the namespace \"k8s-gui-test\": Forbidden";

    fn named(name: &str) -> Service {
        Service {
            metadata: kube::core::ObjectMeta {
                name: Some(name.to_string()),
                ..Default::default()
            },
            ..Default::default()
        }
    }

    /// The failure this half of the fix is about. A token refused `services`
    /// was told the Service it had open did not exist, which sends a person
    /// to rebuild something that is running.
    #[test]
    fn a_subject_whose_list_was_refused_is_unknown_rather_than_gone() {
        let refused: Read<Service> = Err(REFUSED.to_string());
        let err = found(&refused, "Service", "shop", "shop", |svc| {
            svc.name_any() == "shop"
        })
        .expect_err("a refused list cannot answer");

        match err {
            Error::ListUnread { kind, name, said } => {
                assert_eq!(kind, "Service");
                assert_eq!(name, "shop");
                assert!(said.contains("is forbidden"), "the cluster's own words");
            }
            other => panic!("a refusal is not {other:?}"),
        }
    }

    /// The panel prints this message, and "shop is not there" without the
    /// namespace is a different claim from "shop is not there **in shop**"
    /// on a cluster where the same name exists elsewhere. The test asserted
    /// only the variant, which is how the empty string survived.
    #[test]
    fn the_not_found_message_says_where_it_looked() {
        let answered: Read<Service> = Ok(Vec::new());
        let err = found(&answered, "Service", "shop", "web", |svc: &Service| {
            svc.name_any() == "web"
        })
        .expect_err("a list that answered and lacks the name");

        match err {
            Error::NotFound {
                kind,
                name,
                namespace,
            } => {
                assert_eq!((kind.as_str(), name.as_str()), ("Service", "web"));
                assert_eq!(
                    namespace, "shop",
                    "the panel says where it looked, or the claim is about the cluster"
                );
            }
            other => panic!("a list that answered gives NotFound, not {other:?}"),
        }
    }

    /// Every list this reads goes through `read`, and that is where an
    /// error keeps or loses its identity. `kube::Error`'s own Display is
    /// neither the cluster's sentence nor a marker the frontend can match:
    /// a 401 carried no `CREDENTIALS_EXPIRED:` so the session-expiry screen
    /// never came up, a timed-out read carried no `READ_DEADLINE:`, and an
    /// API failure printed kube 4's `Status` struct at the reader.
    #[test]
    fn a_refused_list_keeps_the_words_the_rest_of_the_app_matches_on() {
        let status = |code: u16, message: &str| {
            kube::Error::Api(Box::new(kube::core::Status {
                code,
                message: message.to_string(),
                reason: message.to_string(),
                status: None,
                details: None,
                metadata: Option::default(),
            }))
        };

        let expired: Read<Pod> = read(Err(status(401, "Unauthorized")));
        assert!(
            expired
                .as_ref()
                .expect_err("401 is a failure")
                .starts_with("CREDENTIALS_EXPIRED:"),
            "the wire marker is how the app notices a session is over: {expired:?}"
        );

        let refused: Read<Pod> = read(Err(status(403, "pods is forbidden")));
        let said = refused.expect_err("403 is a failure");
        assert!(
            said.contains("pods is forbidden"),
            "the cluster's own words, not a struct dump: {said}"
        );
        assert!(
            !said.contains("Status {"),
            "kube's Debug output is not a sentence: {said}"
        );
    }

    /// The accessors' documented rule, which nothing checked: they hand a
    /// refusal back as an empty slice, so a caller that turns emptiness
    /// into a statement says it about a list nobody read. This holds the
    /// shape — a refusal is indistinguishable through the accessor — so
    /// that the guards at the verdict sites are the only thing standing
    /// between a 403 and "there is simply nothing behind it".
    #[test]
    fn the_accessors_cannot_tell_a_refusal_from_an_empty_list() {
        let refused = all_refused();
        let answered = Snapshot {
            pods: Ok(Vec::new()),
            services: Ok(Vec::new()),
            ingresses: Ok(Vec::new()),
            ..all_refused()
        };

        assert!(refused.pods().is_empty());
        assert!(answered.pods().is_empty());
        assert_eq!(refused.pods().len(), answered.pods().len());

        // Which is why the difference has to be read off the `Result`, and
        // every verdict site does exactly that.
        assert!(refused.pods.is_err());
        assert!(answered.pods.is_ok());
        assert!(refused.services.is_err());
        assert!(refused.ingresses.is_err());
    }

    /// The whole neighbourhood, with every list refused, for the verdict
    /// tests below. Only the subject's own read has to succeed.
    fn all_refused() -> Snapshot {
        Snapshot {
            pods: Err(REFUSED.to_string()),
            services: Err(REFUSED.to_string()),
            ingresses: Err(REFUSED.to_string()),
            claims: Err(REFUSED.to_string()),
            autoscalers: Err(REFUSED.to_string()),
            budgets: Err(REFUSED.to_string()),
            deployments: Err(REFUSED.to_string()),
            stateful_sets: Err(REFUSED.to_string()),
            replica_sets: Err(REFUSED.to_string()),
            refusals: Ok(Vec::new()),
            policies: Ok(Vec::new()),
            others: crate::resources::OtherPolicies::none(),
            slices: Err(REFUSED.to_string()),
            legacy: Err(REFUSED.to_string()),
            taken_at: chrono::Utc::now(),
            gateways: None,
            listener_sets: None,
            gateway_classes: None,
            gateway_routes: Vec::new(),
            gateway_unread: Vec::new(),
        }
    }

    fn selecting(name: &str, selector: &[(&str, &str)]) -> Service {
        let mut svc = Service::default();
        svc.metadata.name = Some(name.to_string());
        svc.metadata.namespace = Some("shop".to_string());
        svc.spec = Some(k8s_openapi::api::core::v1::ServiceSpec {
            selector: Some(
                selector
                    .iter()
                    .map(|(k, v)| ((*k).to_string(), (*v).to_string()))
                    .collect(),
            ),
            ..Default::default()
        });
        svc
    }

    /// The defect this PR exists to remove, found on the page it did not
    /// cover: `snapshot.pods()` is `unwrap_or_default()`, so a refused pod
    /// list is an empty slice and the Service page said "No pod carries
    /// app=shop" — in red, beside "there is simply nothing behind it" —
    /// about a Service whose pods nobody was allowed to look at.
    ///
    /// Deleting the `pods.is_err()` guard in `note_reach` puts that back.
    #[test]
    fn a_service_whose_pods_were_refused_does_not_claim_it_selects_nothing() {
        let svc = selecting("shop", &[("app", "shop")]);
        let svc_ref = service_ref(&svc, "shop");
        let mut out = Neighbourhood::new();
        let pods_refused = Snapshot {
            slices: Ok(Vec::new()),
            ..all_refused()
        };

        note_reach(&svc, &svc_ref, &pods_refused, &mut out, Carry::Whole);

        assert_eq!(out.published.len(), 1);
        assert!(
            !out.stops
                .iter()
                .any(|stop| matches!(stop, ChainStop::SelectsNothing { .. })),
            "a list nobody read is not a selector that matched nothing: {:?}",
            out.stops
        );
    }

    /// A reader refused the slices, the legacy object and the pods got an
    /// answer of zero addresses read from none of them, and the Service's
    /// page drew it as red "No endpoints" over "publishes no address at
    /// all". Fails if a Service nothing was read of is given counts, or if
    /// the answer stops naming what went unread in the cluster's words; and
    /// if the deduction from pods that were read is lost with it.
    #[test]
    fn a_service_nothing_was_read_of_is_given_no_counts_and_the_refusal_is_named() {
        let svc = selecting("shop", &[("app", "shop")]);
        let svc_ref = service_ref(&svc, "shop");
        let mut out = Neighbourhood::new();

        note_reach(&svc, &svc_ref, &all_refused(), &mut out, Carry::Whole);

        assert!(out.published.is_empty(), "{:?}", out.published);
        assert!(out.stops.is_empty(), "{:?}", out.stops);
        let named = |snapshot: &Snapshot| {
            unanswered(snapshot).into_iter().any(|entry| {
                entry.kind == "EndpointSlice"
                    && matches!(&entry.why, crate::resources::Unread::Unanswered { said, .. } if said == REFUSED)
            })
        };
        assert!(named(&all_refused()));

        let pods_read = Snapshot {
            pods: Ok(Vec::new()),
            ..all_refused()
        };
        note_reach(&svc, &svc_ref, &pods_read, &mut out, Carry::Whole);
        assert_eq!(out.published.len(), 1);
        assert_eq!(
            out.published[0].source,
            crate::resources::EndpointSource::PodReadiness
        );
        assert!(!named(&pods_read));
    }

    /// And the other half: a pod list that really answered and really holds
    /// nothing matching is a Service selecting nothing, which is worth
    /// saying plainly and in red, once the workloads that could have been
    /// scaled to zero answered too.
    #[test]
    fn a_service_whose_pods_answered_and_matched_nothing_still_says_so() {
        let svc = selecting("shop", &[("app", "shop")]);
        let svc_ref = service_ref(&svc, "shop");
        let mut out = Neighbourhood::new();
        let answered = Snapshot {
            pods: Ok(Vec::new()),
            deployments: Ok(Vec::new()),
            stateful_sets: Ok(Vec::new()),
            ..all_refused()
        };

        note_reach(&svc, &svc_ref, &answered, &mut out, Carry::Whole);

        assert!(
            out.stops.iter().any(|stop| matches!(
                stop,
                ChainStop::SelectsNothing {
                    makers_read: true,
                    ..
                }
            )),
            "an answered, empty list is a real finding: {:?}",
            out.stops
        );
    }

    /// Marco may list pods and not Deployments: his idle-web, scaled to
    /// zero, read in red "there is simply nothing behind it". Fails if a
    /// refused workload list stops being carried onto the stop.
    #[test]
    fn a_service_selecting_nothing_says_its_workloads_were_not_read() {
        let svc = selecting("idle-web", &[("app", "idle-web")]);
        let svc_ref = service_ref(&svc, "shop");
        let mut out = Neighbourhood::new();
        let pods_only = Snapshot {
            pods: Ok(Vec::new()),
            ..all_refused()
        };

        note_reach(&svc, &svc_ref, &pods_only, &mut out, Carry::Whole);

        assert!(
            out.stops.iter().any(|stop| matches!(
                stop,
                ChainStop::SelectsNothing {
                    makers_read: false,
                    ..
                }
            )),
            "{:?}",
            out.stops
        );
    }

    /// Lena's hello-web at zero: the Service page said in red that no pod
    /// carries app=hello-web and listed nothing it connects to, while the
    /// Deployment named the Service. Fails if the snapshot's Deployments stop
    /// reaching the stop, or the idle workload loses its edge.
    #[test]
    fn a_service_behind_a_deployment_at_zero_stops_by_intent_and_names_it() {
        let svc = selecting("hello-web", &[("app", "hello-web")]);
        let svc_ref = service_ref(&svc, "shop");
        let parked: Deployment = serde_json::from_value(serde_json::json!({
            "metadata": { "name": "hello-web", "namespace": "shop" },
            "spec": {
                "replicas": 0,
                "selector": { "matchLabels": { "app": "hello-web" } },
                "template": { "metadata": { "labels": { "app": "hello-web" } } }
            }
        }))
        .expect("a Deployment");
        let snapshot = Snapshot {
            pods: Ok(Vec::new()),
            deployments: Ok(vec![parked]),
            stateful_sets: Ok(Vec::new()),
            ..all_refused()
        };
        let mut out = Neighbourhood::new();

        note_reach(&svc, &svc_ref, &snapshot, &mut out, Carry::Whole);
        idle_behind(&svc_ref, &mut out);

        assert!(
            matches!(out.stops.as_slice(), [ChainStop::ScaledToZero { .. }]),
            "{:?}",
            out.stops
        );
        let named: Vec<_> = out
            .edges
            .iter()
            .map(|edge| {
                (
                    edge.from.name.as_str(),
                    edge.to.kind.as_str(),
                    edge.to.name.as_str(),
                )
            })
            .collect();
        assert_eq!(named, [("hello-web", "Deployment", "hello-web")]);
    }

    /// The other half, and why the first is not "always say unknown": a list
    /// that really answered and really lacks the name is the object being
    /// gone, which is worth saying plainly.
    #[test]
    fn a_subject_absent_from_a_list_that_answered_is_still_not_found() {
        let answered: Read<Service> = Ok(vec![named("carts")]);
        let err = found(&answered, "Service", "shop", "shop", |svc| {
            svc.name_any() == "shop"
        })
        .expect_err("the list answered and does not hold it");

        assert!(
            matches!(err, Error::NotFound { .. }),
            "a list that answered still reports a missing object as missing"
        );
    }

    #[test]
    fn a_subject_a_list_holds_is_returned() {
        let answered: Read<Service> = Ok(vec![named("shop")]);
        let svc = found(&answered, "Service", "shop", "shop", |svc| {
            svc.name_any() == "shop"
        })
        .expect("it is right there");
        assert_eq!(svc.name_any(), "shop");
    }

    /// `root-db`'s Service page said no pod carries app=root-db while Pod
    /// Security refused its only pod. Fails if the page's snapshot stops
    /// handing the namespace's refusals to the workloads behind a Service.
    #[test]
    fn a_stateful_set_behind_a_service_carries_the_refusal_its_events_hold() {
        let set: StatefulSet = serde_json::from_value(serde_json::json!({
            "metadata": { "name": "root-db", "namespace": "shop", "uid": "db" },
            "spec": {
                "selector": { "matchLabels": { "app": "db" } },
                "serviceName": "root-db",
                "template": { "metadata": { "labels": { "app": "db" } } },
            },
        }))
        .expect("set parses");
        let refusal: k8s_openapi::api::core::v1::Event = serde_json::from_value(serde_json::json!({
            "metadata": { "name": "root-db.1", "namespace": "shop" },
            "type": "Warning", "reason": "FailedCreate", "message": "pods \"root-db-0\" is forbidden",
            "involvedObject": { "kind": "StatefulSet", "name": "root-db", "uid": "db" },
        }))
        .expect("event parses");
        let snapshot = Snapshot {
            pods: Ok(Vec::new()),
            services: Ok(Vec::new()),
            ingresses: Ok(Vec::new()),
            claims: Ok(Vec::new()),
            autoscalers: Ok(Vec::new()),
            budgets: Ok(Vec::new()),
            deployments: Ok(Vec::new()),
            stateful_sets: Ok(vec![set]),
            replica_sets: Ok(Vec::new()),
            refusals: Ok(vec![refusal]),
            policies: Ok(Vec::new()),
            others: crate::resources::OtherPolicies::none(),
            slices: Ok(Vec::new()),
            legacy: Err("the slices answered".to_string()),
            taken_at: chrono::Utc::now(),
            gateway_routes: Vec::new(),
            gateways: None,
            listener_sets: None,
            gateway_classes: None,
            gateway_unread: Vec::new(),
        };
        assert_eq!(
            snapshot.makers()[0].refused.as_deref(),
            Some("pods \"root-db-0\" is forbidden")
        );
    }

    /// Every refused list reaches the one place the page collects them, so a
    /// group that goes quiet has a reason beside it rather than reading as
    /// "there are none".
    #[test]
    fn each_refused_list_is_named_among_the_kinds_nobody_looked_at() {
        let snapshot = Snapshot {
            pods: Err("pods is forbidden".to_string()),
            services: Err(REFUSED.to_string()),
            ingresses: Err("ingresses.networking.k8s.io is forbidden".to_string()),
            claims: Err("persistentvolumeclaims is forbidden".to_string()),
            autoscalers: Ok(Vec::new()),
            budgets: Ok(Vec::new()),
            deployments: Ok(Vec::new()),
            stateful_sets: Ok(Vec::new()),
            replica_sets: Ok(Vec::new()),
            refusals: Ok(Vec::new()),
            policies: Ok(Vec::new()),
            others: crate::resources::OtherPolicies::none(),
            slices: Ok(Vec::new()),
            legacy: Err("the slices answered".to_string()),
            taken_at: chrono::Utc::now(),
            gateway_routes: Vec::new(),
            gateways: None,
            listener_sets: None,
            gateway_classes: None,
            gateway_unread: Vec::new(),
        };

        let unread = unanswered(&snapshot);
        for kind in ["Pod", "Service", "Ingress", "PersistentVolumeClaim"] {
            assert!(
                unread.iter().any(|entry| entry.kind == kind),
                "{kind} was refused and is not named"
            );
        }
    }

    /// The fix this file exists for, on the page it was added to last.
    ///
    /// An Ingress whose backend Service is not in a list the cluster
    /// refused must not be called missing: `Missing` renders as "routes to a
    /// backend that was never created" and brings a stop that paints the hop
    /// red. Both conditions sat in a loop that runs only against a cluster,
    /// so either could be inverted with the whole suite green.
    #[test]
    fn a_backend_in_a_refused_list_is_not_a_backend_that_was_never_created() {
        let (refused, stops) = absent_backend("checkout", "shop", false);
        assert_eq!(refused.existence, Existence::NotChecked);
        assert!(!stops, "a list nobody read does not stop the path");

        let (answered, stops) = absent_backend("checkout", "shop", true);
        assert_eq!(answered.existence, Existence::Missing);
        assert!(stops, "a list that answered and lacks it does");
    }
}

#[cfg(test)]
mod read_live_tests {
    use super::*;
    use k8s_openapi::api::core::v1::ConfigMap;

    fn refused(code: u16, reason: &str) -> kube::Result<kube::core::ObjectList<ConfigMap>> {
        Err(kube::Error::Api(Box::new(kube::core::Status {
            status: Some(kube::core::response::StatusSummary::Failure),
            message: format!("{reason} for this list"),
            reason: reason.to_string(),
            code,
            metadata: None,
            details: None,
        })))
    }

    /// A 401 inside a panel that reads only lists came back as a graph with
    /// six kinds unread, and the sign-in the session needed was never asked.
    #[test]
    fn an_expired_session_ends_the_call() {
        assert!(matches!(
            read_live(refused(401, "Unauthorized")),
            Err(Error::CredentialsExpired(_))
        ));
    }

    /// A refusal of one kind is still one kind unread.
    #[test]
    fn a_refused_kind_is_part_of_the_answer() {
        let answer = read_live(refused(403, "Forbidden")).expect("an answer");
        assert!(answer.expect_err("unread").contains("Forbidden"));
    }

    /// The Overview draws a refused policy list under a lock and a failed
    /// one under a triangle. Fails if the code is dropped on the way to the
    /// door, or a server error is filed as a refusal.
    #[test]
    fn a_refused_kind_keeps_its_code_apart_from_a_failed_one() {
        let code = |list| {
            coded_live(list)
                .expect("an answer")
                .expect_err("unread")
                .code
        };
        assert_eq!(code(refused(403, "Forbidden")), "PERMISSION_DENIED");
        assert_eq!(code(refused(500, "InternalError")), "NO_ANSWER");
    }
}

#[cfg(test)]
mod shared_tests {
    use super::*;
    use crate::client::served::test_server::{answering, failure, server};

    const NS: &str = "shop";

    fn empty() -> String {
        serde_json::json!({ "apiVersion": "v1", "kind": "List", "metadata": {}, "items": [] })
            .to_string()
    }

    /// Every list a snapshot takes, answering empty; `pods` as given.
    fn routes(pods: (u16, String)) -> Vec<(&'static str, u16, String)> {
        vec![
            ("/api/v1/namespaces/shop/pods", pods.0, pods.1),
            ("/api/v1/namespaces/shop/services", 200, empty()),
            (
                "/api/v1/namespaces/shop/persistentvolumeclaims",
                200,
                empty(),
            ),
            (
                "/apis/networking.k8s.io/v1/namespaces/shop/ingresses",
                200,
                empty(),
            ),
            (
                "/apis/autoscaling/v2/namespaces/shop/horizontalpodautoscalers",
                200,
                empty(),
            ),
            (
                "/apis/policy/v1/namespaces/shop/poddisruptionbudgets",
                200,
                empty(),
            ),
            (
                "/apis/discovery.k8s.io/v1/namespaces/shop/endpointslices",
                200,
                empty(),
            ),
        ]
    }

    fn pod_lists(hits: &crate::client::served::test_server::Hits) -> usize {
        hits.lock()
            .unwrap()
            .get("/api/v1/namespaces/shop/pods")
            .copied()
            .unwrap_or(0)
    }

    /// Twelve cards asking at once are one set of lists, and asking again
    /// inside the second is none; after it, the lists are read again.
    #[tokio::test]
    async fn calls_together_share_one_read_for_as_long_as_it_is_kept() {
        let (client, hits) = server(routes((200, empty()))).await;
        let ctx = ResourceContext::from_client(client, NS.to_string());
        let snapshots = Snapshots {
            kept_for: std::time::Duration::from_millis(300),
            ..Snapshots::default()
        };

        let asks = (0..12).map(|_| snapshots.get("kind", &ctx, None));
        for answer in futures::future::join_all(asks).await {
            assert!(answer.expect("a snapshot").pods.is_ok());
        }
        snapshots.get("kind", &ctx, None).await.expect("again");
        assert_eq!(pod_lists(&hits), 1);

        tokio::time::sleep(std::time::Duration::from_millis(350)).await;
        snapshots.get("kind", &ctx, None).await.expect("later");
        assert_eq!(pod_lists(&hits), 2);
    }

    /// Sam's chain named a draining pod for a second after its successor was
    /// published: the re-read a slice change asked for joined a read begun
    /// before the change. Fails if a read older than `not_before` is joined.
    #[tokio::test]
    async fn a_read_begun_before_the_caller_saw_a_change_is_not_joined() {
        let (client, hits) = server(routes((200, empty()))).await;
        let ctx = ResourceContext::from_client(client, NS.to_string());
        let snapshots = Snapshots::default();

        snapshots.get("kind", &ctx, None).await.expect("first");
        let seen = Some(chrono::Utc::now());
        let source = Source::shared(&snapshots, "kind");
        source.snapshot(&ctx, None).await.expect("joined");
        assert_eq!(pod_lists(&hits), 1);
        source
            .not_before(seen)
            .snapshot(&ctx, None)
            .await
            .expect("fresh");
        assert_eq!(pod_lists(&hits), 2);
        source
            .not_before(seen)
            .snapshot(&ctx, None)
            .await
            .expect("joins the fresh one");
        assert_eq!(pod_lists(&hits), 2);
    }

    /// A read in flight is shared however long it takes; only a finished
    /// one ages out. Expiring the flight too gave each of twelve cards a
    /// read of its own the moment the window was shorter than the lists.
    #[tokio::test]
    async fn a_read_in_flight_is_shared_even_past_the_window() {
        let (client, hits) = server(routes((200, empty()))).await;
        let ctx = ResourceContext::from_client(client, NS.to_string());
        let snapshots = Snapshots {
            kept_for: std::time::Duration::ZERO,
            ..Snapshots::default()
        };
        let asks = (0..12).map(|_| snapshots.get("kind", &ctx, None));
        futures::future::join_all(asks).await;
        assert_eq!(pod_lists(&hits), 1);
    }

    /// A refusal reaches the callers who were waiting for that read, and no
    /// one after: the next call asks the cluster again.
    #[tokio::test]
    async fn a_snapshot_with_a_refused_list_is_not_handed_to_the_next_caller() {
        let (client, hits) = server(routes((403, "{}".to_string()))).await;
        let ctx = ResourceContext::from_client(client, NS.to_string());
        let snapshots = Snapshots::default();

        let first = snapshots.get("kind", &ctx, None).await.expect("a snapshot");
        assert!(
            first.pods.is_err(),
            "the refusal is carried, not an empty list"
        );
        snapshots.get("kind", &ctx, None).await.expect("again");
        assert_eq!(pod_lists(&hits), 2);
    }

    const SERVICES: &str = "/api/v1/namespaces/shop/services";

    /// Service `b` created while another card's read was in flight. Joining
    /// that read handed `b` a Services list from before it existed, and its
    /// page said "Service b not found" about an object that is there.
    #[tokio::test]
    async fn a_subject_newer_than_the_read_it_joined_is_read_again() {
        let table = routes((200, empty()));
        let (client, hits) = answering(move |path, nth| {
            if path == SERVICES && nth > 1 {
                let b = serde_json::json!({ "metadata": { "name": "b", "namespace": NS } });
                let list = serde_json::json!({ "apiVersion": "v1", "kind": "List", "metadata": {}, "items": [b] });
                return (200, list.to_string());
            }
            table
                .iter()
                .find(|(route, _, _)| *route == path)
                .map_or((404, "{}".to_string()), |(_, status, body)| {
                    (*status, body.clone())
                })
        })
        .await;
        let ctx = ResourceContext::from_client(client, NS.to_string());
        let snapshots = Snapshots::default();

        let (first, b) = tokio::join!(snapshots.get("kind", &ctx, None), async {
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
            let source = Source::shared(&snapshots, "kind");
            connections_through(source, &ctx, "Service", "b", None).await
        });
        assert!(first
            .expect("read")
            .services
            .as_ref()
            .is_ok_and(Vec::is_empty));
        assert_eq!(b.expect("b is there").subject.name, "b");
        assert_eq!(hits.lock().unwrap().get(SERVICES), Some(&2));
    }

    /// Every list answering empty, `path` as given.
    fn with(path: &'static str, answer: (u16, String)) -> Vec<(&'static str, u16, String)> {
        let mut table = routes((200, empty()));
        table.retain(|(route, _, _)| *route != path);
        table.push((path, answer.0, answer.1));
        table
    }

    /// Would leave a session the cluster no longer accepts as one list "not
    /// looked at": the sign-in is asked for on `CREDENTIALS_EXPIRED` alone.
    #[tokio::test]
    async fn an_expired_session_on_any_list_ends_the_read() {
        let (client, _) = server(with(SERVICES, failure(401, "Unauthorized"))).await;
        let ctx = ResourceContext::from_client(client, NS.to_string());

        match Snapshot::of(&ctx, None, None).await {
            Err(Error::CredentialsExpired(_)) => {}
            Err(other) => panic!("a 401 is the session over, not {other:?}"),
            Ok(_) => panic!("a 401 on the Services list read as a snapshot"),
        }
    }

    /// The chain read its door from `NetworkPolicy` objects alone, so beside
    /// a `CiliumNetworkPolicy` that admits the traffic it ended in a shut
    /// door. Fails if the snapshot does not read which other engines'
    /// policies hold an object in its namespace.
    #[tokio::test]
    async fn the_other_engines_policies_in_the_namespace_are_read_with_the_snapshot() {
        const CILIUM: &str = "/apis/cilium.io/v2/namespaces/shop/ciliumnetworkpolicies";
        let groups = serde_json::json!({
            "kind": "APIGroupList", "apiVersion": "v1",
            "groups": [{
                "name": "cilium.io",
                "versions": [{ "groupVersion": "cilium.io/v2", "version": "v2" }],
                "preferredVersion": { "groupVersion": "cilium.io/v2", "version": "v2" },
            }],
        });
        let kinds = serde_json::json!({
            "kind": "APIResourceList", "apiVersion": "v1", "groupVersion": "cilium.io/v2",
            "resources": [{
                "name": "ciliumnetworkpolicies", "singularName": "", "namespaced": true,
                "kind": "CiliumNetworkPolicy", "verbs": ["get", "list", "watch"],
            }],
        });
        let held = serde_json::json!({
            "apiVersion": "v1", "kind": "List", "metadata": {},
            "items": [{ "metadata": { "name": "allow-web", "namespace": NS } }],
        });
        let mut table = routes((200, empty()));
        table.push(("/apis", 200, groups.to_string()));
        table.push(("/apis/cilium.io/v2", 200, kinds.to_string()));
        table.push((CILIUM, 200, held.to_string()));
        let (client, _) = server(table).await;
        let ctx = ResourceContext::from_client(client, NS.to_string());

        let snapshot = Snapshot::of(&ctx, None, None).await.expect("a read");
        assert_eq!(snapshot.others.over(NS), ["CiliumNetworkPolicy"]);
        assert!(snapshot.others.over("elsewhere").is_empty());
    }

    /// Would draw a route chain with no routes and nothing unread for a token
    /// refused `list httproutes`: an empty `notLookedAt` says every kind was
    /// read, and the snapshot was then handed to the next caller too.
    #[tokio::test]
    async fn a_refused_route_kind_is_named_unread() {
        let (client, _) = server(with(
            "/apis/gateway.networking.k8s.io/v1/httproutes",
            failure(403, "Forbidden"),
        ))
        .await;
        let ctx = ResourceContext::from_client(client, NS.to_string());

        let snapshot = Snapshot::of(&ctx, Some(&detecting("HTTPRoute", "httproutes")), None)
            .await
            .expect("a read");
        assert!(snapshot.any_unread());
        let unread = unanswered(&snapshot);
        let route = unread
            .iter()
            .find(|entry| entry.kind == "HTTPRoute")
            .expect("the refused route kind is named");
        assert!(matches!(
            &route.why,
            crate::resources::Unread::Unanswered { version, .. }
                if version == "gateway.networking.k8s.io/v1"
        ));
    }

    fn detecting(kind: &str, plural: &str) -> crate::resources::GatewayApiDetection {
        crate::resources::GatewayApiDetection {
            installed: true,
            bundle_version: None,
            channel: None,
            mixed_bundle: Some(false),
            kinds: vec![crate::resources::ServedGatewayKind {
                kind: kind.into(),
                plural: plural.into(),
                versions: vec!["v1".into()],
                read_version: "v1".into(),
            }],
        }
    }

    const ROUTES_EVERYWHERE: &str = "/apis/gateway.networking.k8s.io/v1/httproutes";
    const ROUTES_HERE: &str = "/apis/gateway.networking.k8s.io/v1/namespaces/shop/httproutes";

    /// Marco, bound to his team's namespace, is refused every namespace's
    /// routes and may list his own, and the chain to his Service lost the
    /// `HTTPRoute` in front of it. Fails if a refused cluster-wide route list
    /// is not read again in the subject's namespace, or if that read is
    /// taken for the whole cluster.
    #[tokio::test]
    async fn a_route_kind_refused_cluster_wide_is_read_in_the_subjects_namespace() {
        let mine =
            serde_json::json!({ "apiVersion": "v1", "kind": "List", "metadata": {}, "items": [{
            "apiVersion": "gateway.networking.k8s.io/v1",
            "kind": "HTTPRoute",
            "metadata": { "name": "checkout", "namespace": NS },
            "spec": {},
        }] })
            .to_string();
        let mut table = with(ROUTES_EVERYWHERE, failure(403, "Forbidden"));
        table.push((ROUTES_HERE, 200, mine));
        let (client, _) = server(table).await;
        let ctx = ResourceContext::from_client(client, NS.to_string());

        let snapshot = Snapshot::of(&ctx, Some(&detecting("HTTPRoute", "httproutes")), None)
            .await
            .expect("a read");
        let names: Vec<_> = snapshot
            .gateway_routes
            .iter()
            .map(|r| r.name.as_str())
            .collect();
        assert_eq!(names, ["checkout"]);
        let route = unanswered(&snapshot)
            .into_iter()
            .find(|entry| entry.kind == "HTTPRoute")
            .expect("the other namespaces are still unread");
        assert!(matches!(
            &route.why,
            crate::resources::Unread::NamespaceOnly { namespace, .. } if namespace == NS
        ));
    }

    /// Fails if a list that failed for any reason but a refusal is asked
    /// again in one namespace, or if the Gateways are: a Gateway list that
    /// answered is what lets the graph call a route's Gateway missing.
    #[tokio::test]
    async fn only_a_refused_route_list_is_read_again_in_one_namespace() {
        const GATEWAYS_EVERYWHERE: &str = "/apis/gateway.networking.k8s.io/v1/gateways";
        const GATEWAYS_HERE: &str = "/apis/gateway.networking.k8s.io/v1/namespaces/shop/gateways";
        let mut table = with(ROUTES_EVERYWHERE, failure(500, "InternalError"));
        table.push((ROUTES_HERE, 200, empty()));
        table.push((GATEWAYS_EVERYWHERE, 403, failure(403, "Forbidden").1));
        table.push((GATEWAYS_HERE, 200, empty()));
        let (client, hits) = server(table).await;
        let ctx = ResourceContext::from_client(client, NS.to_string());

        for (kind, plural) in [("HTTPRoute", "httproutes"), ("Gateway", "gateways")] {
            let snapshot = Snapshot::of(&ctx, Some(&detecting(kind, plural)), None)
                .await
                .expect("a read");
            assert!(matches!(
                unanswered(&snapshot)
                    .iter()
                    .find(|entry| entry.kind == kind)
                    .map(|e| &e.why),
                Some(crate::resources::Unread::Unanswered { .. })
            ));
            assert!(snapshot.gateways.is_none());
        }
        let hits = hits.lock().unwrap();
        assert_eq!(hits.get(ROUTES_HERE), None);
        assert_eq!(hits.get(GATEWAYS_HERE), None);
    }

    /// Sam's big-pull page drew "1 ready" from the Service deleted before it
    /// under the same name, and "No pod carries app=big-pull" from lists read
    /// before its pod was made. Fails if a Service's answer stops naming the
    /// uid it read or when its lists were asked for, which a page compares.
    #[tokio::test]
    async fn a_services_answer_names_the_uid_it_read() {
        let service = serde_json::json!({ "metadata": {
            "name": "big-pull", "namespace": NS, "uid": "second-big-pull",
        } });
        let list = serde_json::json!({ "apiVersion": "v1", "kind": "List", "metadata": {}, "items": [service] });
        let (client, _) = server(with(SERVICES, (200, list.to_string()))).await;
        let ctx = ResourceContext::from_client(client, NS.to_string());

        let answer = connections_through(Source::default(), &ctx, "Service", "big-pull", None)
            .await
            .expect("an answer");
        assert_eq!(answer.subject_uid.as_deref(), Some("second-big-pull"));
        assert!(answer.read_at.is_some_and(|at| at <= chrono::Utc::now()));
        assert_eq!(
            serde_json::to_value(&answer).expect("json")["subjectUid"],
            "second-big-pull"
        );
    }

    /// Only a read that began before the call is asked again: one of its own
    /// that lacks the subject is the subject gone, for one list's price.
    #[tokio::test]
    async fn a_subject_missing_from_its_own_read_is_not_found_at_once() {
        let (client, hits) = server(routes((200, empty()))).await;
        let ctx = ResourceContext::from_client(client, NS.to_string());
        let snapshots = Snapshots::default();

        let source = Source::shared(&snapshots, "kind");
        let gone = connections_through(source, &ctx, "Service", "b", None).await;
        assert!(matches!(gone, Err(Error::NotFound { .. })), "{gone:?}");
        assert_eq!(hits.lock().unwrap().get(SERVICES), Some(&1));
    }
}
