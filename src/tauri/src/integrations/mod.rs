//! Extensions, in two kinds that must not be confused for each other.
//!
//! **Detected.** Something whose whole state is objects on the same API
//! server, so "is it there" has a yes or a no with no address to fill in and
//! nothing guessed: `certificates.cert-manager.io` exists as a CRD or it does
//! not; the app is not sniffing a port or matching a name. For most that fact
//! is a marker CRD. ingress-nginx installs none, so the fact is a declared
//! field instead — `IngressClass.spec.controller` is the implementation
//! naming itself. The rule is not "a CRD", it is "the cluster says so in a
//! field somebody had to write". [`detect_in_cluster_extensions`] answers for
//! all of them.
//!
//! **Configured.** Anything needing its own URL, and usually a credential the
//! kubeconfig does not carry, cannot be detected without guessing — and
//! guessing at `monitoring`, at a Service named `prometheus`, at a port is
//! wrong often enough to be worse than asking. So it is an address the reader
//! gives us, per cluster, probed rather than looked up. [`prometheus`] and
//! [`loki`] hold the network half of themselves here, because a bearer token
//! has no business in the webview; what they share of it is in [`wire`].
//!
//! One folder per extension. Nothing outside this module imports one by name
//! — the frontend asks for a capability and a lint rule keeps that true.
pub mod cert_manager;
pub mod hubble;
pub mod ingress_nginx;
pub mod loki;
pub mod prometheus;
pub mod wire;

use k8s_openapi::apiextensions_apiserver::pkg::apis::apiextensions::v1::CustomResourceDefinition;
use kube::ResourceExt;
use serde::{Deserialize, Serialize};
use tauri::State;

use crate::error::Result;
use crate::state::AppState;

/// Whether an extension is installed in the connected cluster.
///
/// No "reachable" and no "last checked": there is nothing to reach. The
/// CRDs are in the same list the app already reads.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DetectedExtension {
    pub id: String,
    /// `None` where the cluster would not say. A reader without rights over
    /// `CustomResourceDefinition`s cannot be told "not installed" about every
    /// extension that announces itself with one — that is a different fact,
    /// and it is not one this app is entitled to assert.
    pub installed: Option<bool>,
    /// What the extension labels its own CRDs with, where it labels them.
    pub version: Option<String>,
}

/// Pod annotations a vendor reads off a pod the overview store keeps,
/// which otherwise strips them all: Istio's ambient enrollment, written by
/// istio-cni once the pod's traffic is redirected, is what says the mesh
/// sees a pod that runs no sidecar.
pub const KEPT_POD_ANNOTATIONS: &[&str] = &["ambient.istio.io/redirection"];

/// The extensions whose whole Rust-side knowledge is a marker CRD.
///
/// cert-manager has a folder because it has a command behind it; these have
/// nothing but the name of the object whose existence *is* the install. The
/// first marker present wins, so a vendor that renamed its API group lists
/// the current spelling first.
const MARKERS: &[(&str, &[&str])] = &[
    (
        "traefik",
        &[
            "ingressroutes.traefik.io",
            "ingressroutes.traefik.containo.us",
        ],
    ),
    ("flux", &["kustomizations.kustomize.toolkit.fluxcd.io"]),
    ("istio", &["virtualservices.networking.istio.io"]),
    ("argocd", &["applications.argoproj.io"]),
    // The CNI, detected by the policy kind rather than by the agent's
    // DaemonSet: the DaemonSet is named by whoever installed it, and a
    // cluster can perfectly well run Cilium without anyone having written a
    // policy — so the kind's existence is the install and a count of the
    // objects is not.
    ("cilium", &["ciliumnetworkpolicies.cilium.io"]),
    // Operators: a controller that runs a database for you. Detected by the
    // kind a person creates, because the operator's own Deployment is named
    // by whoever installed it and its CRD is not.
    ("cloudnativepg", &["clusters.postgresql.cnpg.io"]),
    ("scylla", &["scyllaclusters.scylla.scylladb.com"]),
    ("external-secrets", &["externalsecrets.external-secrets.io"]),
    ("keda", &["scaledobjects.keda.sh"]),
    // Any of the operator's three kinds is the install; a bare CRD apply
    // without the operator still counts, which is right: the monitors exist
    // and nothing reads them. The same vendor also takes an address, see
    // `prometheus`: a cluster can have either, both, or neither.
    (
        "prometheus",
        &[
            "servicemonitors.monitoring.coreos.com",
            "podmonitors.monitoring.coreos.com",
            "prometheuses.monitoring.coreos.com",
        ],
    ),
    // The three managed offerings' own controllers. What is detected is the
    // controller, never the cloud: a cluster cannot fail to be on GKE, but
    // it can perfectly well be on GKE with HTTP load balancing turned off,
    // and "Google Cloud · not installed" would be nonsense where "GKE
    // Ingress · not installed" is a fact.
    //
    // GKE's Ingress stack is two controllers that ship and are turned on
    // together — ingress-gce owns the two config kinds, gke-managed-certs
    // owns the certificate — so one row covers both. `BackendConfig` leads
    // because it is the one every GKE cluster with an Ingress has.
    (
        "gke-ingress",
        &[
            "backendconfigs.cloud.google.com",
            "frontendconfigs.networking.gke.io",
            "managedcertificates.networking.gke.io",
        ],
    ),
    (
        "aws-load-balancer-controller",
        &[
            "targetgroupbindings.elbv2.k8s.aws",
            "ingressclassparams.elbv2.k8s.aws",
        ],
    ),
    // Two separate AKS add-ons under one row, because the reader turns them
    // on in one place and neither is worth a row of its own. aad-pod-identity
    // is deprecated in favour of Workload Identity and is still what a great
    // many clusters run, which is exactly why it is worth reading.
    (
        "aks-addons",
        &[
            "azureidentitybindings.aadpodidentity.k8s.io",
            "azureidentities.aadpodidentity.k8s.io",
            "azureingressprohibitedtargets.appgw.ingress.k8s.io",
        ],
    ),
];

fn detect_by_marker<C: ResourceExt>(crds: &[C], id: &str, markers: &[&str]) -> DetectedExtension {
    let found = markers
        .iter()
        .find(|marker| crds.iter().any(|crd| crd.name_any() == **marker));
    DetectedExtension {
        id: id.to_string(),
        installed: Some(found.is_some()),
        version: found.and_then(|marker| version_from(crds, marker)),
    }
}

/// What is installed in this cluster.
///
/// One request for all of the CRD-marked ones, and one more for the vendor
/// that has no CRDs to be marked by — see [`ingress_nginx`], which is
/// detected by the controller string an `IngressClass` declares rather than
/// by an object whose existence is the install.
#[tauri::command]
pub async fn detect_in_cluster_extensions(
    state: State<'_, AppState>,
) -> Result<Vec<DetectedExtension>> {
    crate::client::clock::timed(
        &state.perf,
        "detectInClusterExtensions",
        detected_extensions(state.clone()),
    )
    .await
}

async fn detected_extensions(state: State<'_, AppState>) -> Result<Vec<DetectedExtension>> {
    // Each source answers for itself. One refusal used to take the whole
    // screen with it: a reader without rights over IngressClasses lost
    // cert-manager, Traefik and everything else that had answered fine.
    // Names and labels are all the markers read; the whole list carried
    // every CRD's schema, tens of megabytes on a cluster that has many.
    let crds: kube::Api<CustomResourceDefinition> =
        crate::commands::helpers::ResourceContext::for_list(&state, None)?.cluster_api();
    let crds = match crds
        .list_metadata(&kube::api::ListParams::default())
        .await
        .map_err(crate::error::Error::from)
    {
        Ok(list) => Some(list.items),
        // Only a refusal degrades. It is an answer about this account's
        // rights and leaves every other source worth asking. A timeout or a
        // dead connection is a fault, and dressing it as "no rights to look"
        // would send somebody to their cluster admin about a network blip.
        Err(err) if err.is_refusal() => None,
        Err(err) => return Err(err),
    };

    let mut detected = vec![match &crds {
        Some(items) => cert_manager::detect(items),
        None => unknown(cert_manager::ID),
    }];
    detected.extend(MARKERS.iter().map(|(id, markers)| match &crds {
        Some(items) => detect_by_marker(items, id, markers),
        None => unknown(id),
    }));
    detected.push(match ingress_nginx::detect(state).await {
        Ok(found) => found,
        Err(err) if err.is_refusal() => unknown(ingress_nginx::ID),
        Err(err) => return Err(err),
    });
    Ok(detected)
}

/// An extension the cluster would not answer about.
fn unknown(id: &str) -> DetectedExtension {
    DetectedExtension {
        id: id.to_string(),
        installed: None,
        version: None,
    }
}

/// The `app.kubernetes.io/version` an extension stamps on its own CRDs.
///
/// Read off the object rather than off a Deployment's image tag: the CRDs
/// are what detection already looked at, and an operator installed by Helm,
/// by manifest or by an operator-of-operators labels them the same way.
fn version_from<C: ResourceExt>(crds: &[C], name: &str) -> Option<String> {
    crds.iter()
        .find(|crd| crd.name_any() == name)?
        .labels()
        .get("app.kubernetes.io/version")
        .cloned()
}

/// Refuses a loopback `url` that another cluster's port-forward listens on.
///
/// A parked cluster stays connected and its tunnels stay up, so an address
/// saved on the same local port is answered with that cluster's data and
/// nothing fails. Asked wherever a saved address is about to be queried.
pub(crate) fn own_tunnel(
    state: &AppState,
    context: &str,
    url: &str,
) -> std::result::Result<(), String> {
    own_tunnel_among(&state.port_forward_sessions, context, url)
}

/// [`own_tunnel`] for a reader that holds the tunnels and not the state.
pub(crate) fn own_tunnel_among(
    sessions: &dashmap::DashMap<String, crate::state::PortForwardSession>,
    context: &str,
    url: &str,
) -> std::result::Result<(), String> {
    let tunnels: Vec<(u16, String)> = sessions
        .iter()
        .map(|session| (session.local_port, session.context.clone()))
        .collect();
    match tunnel_of_another(url, context, &tunnels) {
        Some(other) => Err(format!(
            "{url} is a port-forward into {other}, not into {context}"
        )),
        None => Ok(()),
    }
}

/// The other cluster whose tunnel holds a loopback `url`'s port, if one does.
fn tunnel_of_another<'a>(
    url: &str,
    context: &str,
    tunnels: &'a [(u16, String)],
) -> Option<&'a str> {
    let url = url::Url::parse(url).ok()?;
    let loopback = match url.host()? {
        url::Host::Domain(name) => name == "localhost",
        url::Host::Ipv4(ip) => ip.is_loopback(),
        url::Host::Ipv6(ip) => ip.is_loopback(),
    };
    let port = url.port_or_known_default()?;
    let mut holders = tunnels
        .iter()
        .filter(|(local, _)| loopback && *local == port)
        .map(|(_, of)| of.as_str());
    if holders.clone().any(|of| of == context) {
        return None;
    }
    holders.next()
}

#[cfg(test)]
mod tests {
    use super::*;
    use k8s_openapi::apiextensions_apiserver::pkg::apis::apiextensions::v1::CustomResourceDefinitionSpec;
    use k8s_openapi::apimachinery::pkg::apis::meta::v1::ObjectMeta;

    /// A marker a supplier asks about is an annotation the overview store
    /// keeps: one it strips would count every such pod as not observed,
    /// with nothing failing. Read from the supplier's own source.
    #[test]
    fn every_annotation_a_supplier_marks_pods_by_is_kept_by_the_store() {
        let source = include_str!("../../../ui/integrations/prometheus/traffic.ts");
        let marked: Vec<&str> = source
            .split("annotated: [")
            .skip(1)
            .flat_map(|rest| rest.split(']').next().unwrap_or_default().split(','))
            .map(|entry| entry.trim().trim_matches('"'))
            .filter(|entry| !entry.is_empty())
            .collect();
        assert!(!marked.is_empty(), "the scan found no marker");
        for mark in marked {
            let key = mark.split('=').next().unwrap_or(mark);
            assert!(KEPT_POD_ANNOTATIONS.contains(&key), "{key} is stripped");
        }
    }

    fn crd(name: &str) -> CustomResourceDefinition {
        CustomResourceDefinition {
            metadata: ObjectMeta {
                name: Some(name.to_string()),
                ..Default::default()
            },
            spec: CustomResourceDefinitionSpec::default(),
            status: None,
        }
    }

    /// Would break if a Traefik that never went through the v3 migration
    /// stopped being detected — `traefik.containo.us` is the whole of what a
    /// v2 cluster serves, and reporting it absent would tell the reader the
    /// proxy in front of their cluster is not there.
    /// A vendor the frontend draws as detected and no marker names is
    /// permanently "not installed": the frontend can only draw what detection
    /// reports, and the id has to be the same string on both sides.
    ///
    /// The list is read from the frontend rather than written here. It was
    /// three ids long against twelve vendors, so the one added with the
    /// Prometheus work — the case it exists for — was never looked at, and a
    /// vendor added tomorrow would not be either.
    #[test]
    fn every_operator_the_frontend_draws_has_a_marker() {
        let integrations = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("ui")
            .join("integrations");
        let mut drawn: Vec<String> = Vec::new();
        for entry in std::fs::read_dir(&integrations).expect("read integrations") {
            let dir = entry.expect("a directory entry").path();
            let index = dir.join("index.ts");
            if !index.is_file() {
                continue;
            }
            let source = std::fs::read_to_string(&index).expect("read an index");
            // A vendor whose page is backed by custom resources declares a
            // `crd` view; that is exactly the set detection has to name.
            if !source.lines().any(|line| line.trim() == "crd,") {
                continue;
            }
            let id = source
                .split_once("id: \"")
                .and_then(|(_, rest)| rest.split_once('"'))
                .map(|(id, _)| id.to_string())
                .expect("a vendor declares an id");
            drawn.push(id);
        }
        assert!(
            drawn.len() >= 12,
            "found only {} vendors with a crd view: {drawn:?}",
            drawn.len()
        );

        let unnamed: Vec<&String> = drawn
            .iter()
            .filter(|id| {
                // cert-manager and ingress-nginx are detected by their own
                // functions rather than by a marker row, and carry their id
                // as a constant.
                !MARKERS.iter().any(|(marker, _)| *marker == id.as_str())
                    && id.as_str() != cert_manager::ID
                    && id.as_str() != ingress_nginx::ID
            })
            .collect();
        assert!(
            unnamed.is_empty(),
            "drawn by the frontend and named by no marker, so detection \
             reports them not installed for ever: {unnamed:?}"
        );
    }

    #[test]
    fn a_renamed_api_group_is_still_the_same_vendor() {
        let v2 = vec![crd("ingressroutes.traefik.containo.us")];
        assert_eq!(
            detect_by_marker(&v2, "traefik", MARKERS[0].1).installed,
            Some(true)
        );

        let v3 = vec![crd("ingressroutes.traefik.io")];
        assert_eq!(
            detect_by_marker(&v3, "traefik", MARKERS[0].1).installed,
            Some(true)
        );
    }

    /// Would break if a cloud's row started depending on the whole set of
    /// its CRDs rather than on any one of them. A GKE cluster that has never
    /// been given a Google-managed certificate has no
    /// `managedcertificates.networking.gke.io` at all, and reporting the
    /// Ingress stack absent there would hide the `BackendConfigs` it does have.
    #[test]
    fn any_one_of_a_clouds_crds_is_the_install() {
        let by_id = |id: &str| MARKERS.iter().find(|(name, _)| *name == id).unwrap().1;
        for id in ["gke-ingress", "aws-load-balancer-controller", "aks-addons"] {
            for marker in by_id(id) {
                let alone = vec![crd(marker)];
                assert_eq!(
                    detect_by_marker(&alone, id, by_id(id)).installed,
                    Some(true),
                    "{id} was not detected by {marker} on its own"
                );
            }
        }
    }

    /// Would break if the clouds' markers started overlapping each other —
    /// an `elbv2.k8s.aws` CRD reported as GKE would put a row on a cluster
    /// that has nothing of the sort.
    #[test]
    fn one_clouds_crds_never_detect_another() {
        let clouds = ["gke-ingress", "aws-load-balancer-controller", "aks-addons"];
        for (id, markers) in MARKERS.iter().filter(|(id, _)| clouds.contains(id)) {
            let installed: Vec<_> = markers.iter().map(|marker| crd(marker)).collect();
            for other in clouds.iter().filter(|other| *other != id) {
                let other_markers = MARKERS.iter().find(|(n, _)| n == other).unwrap().1;
                assert_eq!(
                    detect_by_marker(&installed, other, other_markers).installed,
                    Some(false),
                    "{id}'s CRDs were read as {other}"
                );
            }
        }
    }

    /// Would break if detection started reporting every vendor as present,
    /// or if the marker list went empty for one of them.
    #[test]
    fn a_cluster_with_none_of_them_says_so() {
        let other = vec![crd("widgets.demo.k8s-gui.io")];
        for (id, markers) in MARKERS {
            assert!(!markers.is_empty(), "{id} has no marker to detect it by");
            assert_eq!(detect_by_marker(&other, id, markers).installed, Some(false));
        }
    }

    fn tunnels() -> Vec<(u16, String)> {
        vec![(20000, "prod".to_string()), (20001, "staging".to_string())]
    }

    /// Would break if staging's Prometheus, saved on the port prod's parked
    /// tunnel holds, were queried: staging's alerts were prod's, in green.
    #[test]
    fn an_address_on_another_clusters_tunnel_is_named_as_that_clusters() {
        for url in [
            "http://localhost:20000",
            "http://127.0.0.1:20000/prometheus",
            "http://[::1]:20000",
        ] {
            assert_eq!(
                tunnel_of_another(url, "staging", &tunnels()),
                Some("prod"),
                "{url}"
            );
        }
    }

    /// Would break if the guard refused a cluster its own tunnel, or an
    /// address that is no tunnel of this app's at all.
    #[test]
    fn an_address_on_its_own_tunnel_or_on_none_is_left_alone() {
        for url in [
            "http://localhost:20001",
            "http://localhost:9090",
            "http://prometheus.example.com:20000",
            "not an address",
        ] {
            assert_eq!(tunnel_of_another(url, "staging", &tunnels()), None, "{url}");
        }
    }
}
