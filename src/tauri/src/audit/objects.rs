//! Rules about one object that is not a pod template: a `ConfigMap`, a role,
//! a binding, an autoscaler, a disruption budget.

use k8s_openapi::api::autoscaling::v2::HorizontalPodAutoscaler;
use k8s_openapi::api::core::v1::ConfigMap;
use k8s_openapi::api::policy::v1::PodDisruptionBudget;
use k8s_openapi::api::rbac::v1::{ClusterRoleBinding, PolicyRule, RoleRef, Subject as RbacSubject};

use super::{AuditFinding, AuditSeverity, RuleId, What};
use crate::resources::{shown_text, ConfigValues, Withheld};

/// Every key of a `ConfigMap` that holds a private key, by name and by the
/// net that caught it; never the value. The same nets withhold it from the
/// Data tab, the YAML tab and a shared file.
#[must_use]
pub fn config_map(config: &ConfigMap) -> Vec<AuditFinding> {
    let mut keys: Vec<What> = Vec::new();
    for (key, entry) in ConfigValues::config_map(config).read() {
        if let Err(net) = entry {
            if net != Withheld::ProviderInput {
                keys.push(What::Key {
                    key: shown_text(&key),
                    net,
                });
            }
        }
    }
    finding_if(RuleId::ConfigMapPrivateKey, keys)
}

fn finding_if(rule: RuleId, what: Vec<What>) -> Vec<AuditFinding> {
    if what.is_empty() {
        Vec::new()
    } else {
        vec![AuditFinding::of(rule, what)]
    }
}

/// Every rule of a role granting every verb on every resource. High where
/// its groups take in RBAC's own, which is the power to grant more; within
/// other groups, the rule's usual severity.
#[must_use]
pub fn role(rules: Option<&Vec<PolicyRule>>) -> Vec<AuditFinding> {
    let star = |list: Option<&Vec<String>>| list.is_some_and(|list| list.iter().any(|v| v == "*"));
    let what: Vec<What> = rules
        .into_iter()
        .flatten()
        .filter(|rule| star(Some(&rule.verbs)) && star(rule.resources.as_ref()))
        .map(|rule| What::Wildcard {
            groups: rule.api_groups.clone().unwrap_or_default(),
        })
        .collect();
    let grants = what.iter().any(|what| {
        matches!(what, What::Wildcard { groups } if groups.iter().any(|g| g == "*" || g == "rbac.authorization.k8s.io"))
    });
    finding_if(RuleId::WildcardRole, what)
        .into_iter()
        .map(|mut finding| {
            if grants {
                finding.severity = AuditSeverity::High;
            }
            finding
        })
        .collect()
}

/// The one subject Kubernetes binds `cluster-admin` to itself: the
/// `system:masters` group (reference/access-authn-authz/rbac, user-facing
/// roles). `system:authenticated` or an account in `kube-system` holds it
/// only because someone bound it.
fn the_systems(subject: &RbacSubject) -> bool {
    subject.kind == "Group" && subject.name == "system:masters"
}

/// Every subject a binding grants `cluster-admin` to that is not the
/// system's own. `namespace` is a `RoleBinding`'s, which its `ServiceAccount`
/// subjects default to.
#[must_use]
pub fn binding(
    role: &RoleRef,
    subjects: Option<&Vec<RbacSubject>>,
    namespace: Option<&str>,
) -> Vec<AuditFinding> {
    if role.kind != "ClusterRole" || role.name != "cluster-admin" {
        return Vec::new();
    }
    let what = subjects
        .into_iter()
        .flatten()
        .map(|subject| RbacSubject {
            namespace: subject.namespace.clone().or_else(|| {
                (subject.kind == "ServiceAccount")
                    .then(|| namespace.map(str::to_string))
                    .flatten()
            }),
            ..subject.clone()
        })
        .filter(|subject| !the_systems(subject))
        .map(|subject| What::Subject {
            kind: subject.kind,
            name: shown_text(&subject.name),
            namespace: subject.namespace,
            role: role.name.clone(),
        })
        .collect();
    finding_if(RuleId::ClusterAdminBinding, what)
}

/// A binding an installer makes on every cluster it sets up, as Kubernetes
/// makes `cluster-admin` → `system:masters`: shown with the system's own,
/// never hidden. kubeadm binds the group in its `admin.conf` certificate to
/// `cluster-admin` since 1.29, the binding and the group both named
/// `kubeadm:cluster-admins` (kubeadm's constants.go,
/// `ClusterAdminsGroupAndClusterRoleBinding`;
/// reference/setup-tools/kubeadm/implementation-details). Only that binding
/// with that one subject: another subject added, or the group bound
/// elsewhere, is someone's doing.
#[must_use]
pub fn an_installers_own(binding: &ClusterRoleBinding) -> bool {
    const KUBEADM: &str = "kubeadm:cluster-admins";
    let subjects = binding.subjects.as_deref().unwrap_or_default();
    binding.metadata.name.as_deref() == Some(KUBEADM)
        && binding.role_ref.kind == "ClusterRole"
        && binding.role_ref.name == "cluster-admin"
        && matches!(subjects, [only] if only.kind == "Group" && only.name == KUBEADM)
}

/// An autoscaler whose floor is its ceiling scales nothing.
#[must_use]
pub fn autoscaler(hpa: &HorizontalPodAutoscaler) -> Vec<AuditFinding> {
    let Some(spec) = hpa.spec.as_ref() else {
        return Vec::new();
    };
    let min = spec.min_replicas.unwrap_or(1);
    if min == spec.max_replicas {
        vec![AuditFinding::of(
            RuleId::AutoscalerPinned,
            vec![What::Range {
                min,
                max: spec.max_replicas,
            }],
        )]
    } else {
        Vec::new()
    }
}

/// A budget that allows no eviction even with every pod it selects healthy,
/// read as the drain dialog and the workload pages read it.
#[must_use]
pub fn budget(pdb: &PodDisruptionBudget) -> Vec<AuditFinding> {
    let Some(status) = pdb.status.as_ref() else {
        return Vec::new();
    };
    if crate::resources::disruption::cannot_allow(status.desired_healthy, status.expected_pods) {
        vec![AuditFinding::of(
            RuleId::BudgetBlocksDisruption,
            vec![What::Budget {
                required: status.desired_healthy,
                selected: status.expected_pods,
            }],
        )]
    } else {
        Vec::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// A key built at run time, so no secret-shaped literal sits in the source.
    fn private_key_pem() -> String {
        let label = ["PRIV", "ATE KEY"].concat();
        format!("-----BEGIN {label}-----\nMIIBVgIBADANBgkqhkiG9w0BAQEFAASCAUAwggE8AgEAAkEA\n-----END {label}-----\n")
    }

    /// The key is named and its value never travels. Fails if a private key
    /// is missed, a certificate beside it is called one, or the PEM is on the wire.
    #[test]
    fn a_config_map_key_holding_a_private_key_is_named_without_its_value() {
        let pem = private_key_pem();
        let config: ConfigMap = serde_json::from_value(json!({
            "metadata": { "name": "app" },
            "data": { "server.pem": pem, "ca.crt": "-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n" }
        }))
        .unwrap();
        let findings = config_map(&config);
        assert_eq!(findings.len(), 1);
        let keys: Vec<&What> = findings[0].what.iter().collect();
        assert!(matches!(keys.as_slice(), [What::Key { key, .. }] if key == "server.pem"));
        assert!(!serde_json::to_string(&findings)
            .unwrap()
            .contains("MIIBVgIBADAN"));
    }

    fn check_helm_storage(release: &serde_json::Value, contains_key: bool) {
        use base64::Engine;
        use std::io::Write as _;
        let mut compressed =
            flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
        compressed
            .write_all(release.to_string().as_bytes())
            .unwrap();
        let encoded =
            base64::engine::general_purpose::STANDARD.encode(compressed.finish().unwrap());
        let config: ConfigMap =
            serde_json::from_value(json!({"metadata":{"name":"chart"},"data":{"release":encoded}}))
                .unwrap();
        let values = ConfigValues::config_map(&config);
        assert!(values.read().next().unwrap().1.is_err());
        assert_eq!(config_map(&config).len(), usize::from(contains_key));
    }

    /// A chart stored by Helm can contain a real key alongside ordinary scaler settings.
    #[test]
    fn keda_config_in_helm_storage_only_reports_a_key_if_there_is_one() {
        for key in [false, true] {
            let mut release = json!({
                "chart":{},"info":{"status":"deployed"},"config":{
                    "keda":{"triggers":[{"type":"cron","metadata":{"desiredReplicas":"1"}}]}
                }
            });
            if key {
                release["config"]["tls"] = json!(private_key_pem());
            }
            check_helm_storage(&release, key);
        }
    }

    /// A stored Secret's protected settings and private key may be in different encoded entries.
    #[test]
    fn keda_release_checks_each_encoded_file_before_claiming_a_private_key() {
        use base64::{engine::general_purpose::STANDARD, Engine};
        let file = "keda:\n  triggers:\n  - type: cron\n    metadata: {desiredReplicas: '1'}\n";
        for (encoded, key) in [(true, false), (false, true), (false, false), (true, true)] {
            let mut secret =
                json!({"apiVersion":"v1","kind":"Secret","metadata":{"name":"settings"}});
            if encoded {
                secret["data"] = json!({"values.yaml":STANDARD.encode(file)});
            } else {
                secret["stringData"] = json!({"values.yaml":file});
            }
            if key {
                secret["data"]["server.key"] =
                    json!(STANDARD.encode([0x30, 0x82, 0x04, 0xa4, 0xff]));
            }
            let release =
                json!({"chart":{},"info":{"status":"deployed"},"manifest":secret.to_string()});
            check_helm_storage(&release, key);
        }
    }

    /// A KEDA threshold in a Flux values file is not evidence of an exposed private key.
    #[test]
    fn keda_settings_alone_are_not_a_private_key_audit_finding() {
        let mut config: ConfigMap = serde_json::from_value(json!({
            "metadata":{"name":"worker"},
            "data":{"values.yaml":"keda:\n  triggers:\n  - type: kafka\n    metadata: {lagThreshold: '1'}\n"}
        })).unwrap();
        assert!(config_map(&config).is_empty());
        config
            .data
            .as_mut()
            .unwrap()
            .insert("server.pem".into(), private_key_pem());
        let findings = config_map(&config);
        assert_eq!(findings.len(), 1);
        assert!(
            matches!(findings[0].what.as_slice(), [What::Key { key, .. }] if key=="server.pem")
        );
    }

    /// Fails if a role is flagged for a wildcard on one side only.
    #[test]
    fn only_every_verb_on_every_resource_is_a_wildcard_role() {
        let rules = |verbs: &[&str], resources: &[&str]| -> Vec<PolicyRule> {
            vec![serde_json::from_value(json!({
                "apiGroups": ["*"], "verbs": verbs, "resources": resources
            }))
            .unwrap()]
        };
        assert_eq!(role(Some(&rules(&["*"], &["*"]))).len(), 1);
        assert!(role(Some(&rules(&["get", "list"], &["*"]))).is_empty());
        assert!(role(Some(&rules(&["*"], &["pods"]))).is_empty());
    }

    /// kubeadm's own binding is the installer's, by its name and its one
    /// subject together. Fails if it is not, or if the group bound by any
    /// other binding, or that binding with a subject added, is taken for it.
    #[test]
    fn only_kubeadms_own_binding_with_its_one_subject_is_the_installers() {
        let binding = |name: &str, role: &str, subjects: serde_json::Value| -> ClusterRoleBinding {
            serde_json::from_value(json!({
                "metadata": { "name": name },
                "roleRef": { "apiGroup": "rbac.authorization.k8s.io", "kind": "ClusterRole", "name": role },
                "subjects": subjects
            }))
            .unwrap()
        };
        let group = json!({ "kind": "Group", "name": "kubeadm:cluster-admins" });
        let own = binding("kubeadm:cluster-admins", "cluster-admin", json!([group]));
        assert!(an_installers_own(&own));
        let added = binding(
            "kubeadm:cluster-admins",
            "cluster-admin",
            json!([group, { "kind": "User", "name": "alice" }]),
        );
        assert!(!an_installers_own(&added));
        assert!(!an_installers_own(&binding(
            "open",
            "cluster-admin",
            json!([group])
        )));
        assert!(!an_installers_own(&binding(
            "kubeadm:cluster-admins",
            "edit",
            json!([group])
        )));
    }

    /// A wildcard within one group cannot reach RBAC and grant more, so it
    /// is not ranked with one that can. Fails if `apps/*` is High, or if
    /// `*` or RBAC's own group is not.
    #[test]
    fn a_wildcard_is_high_only_where_its_groups_take_in_rbac() {
        let severity = |groups: &[&str]| {
            let rules: Vec<PolicyRule> = vec![serde_json::from_value(json!({
                "apiGroups": groups, "verbs": ["*"], "resources": ["*"]
            }))
            .unwrap()];
            role(Some(&rules)).first().map(|finding| finding.severity)
        };
        assert_eq!(severity(&["apps"]), Some(AuditSeverity::Medium));
        assert_eq!(severity(&["ceph.rook.io"]), Some(AuditSeverity::Medium));
        assert_eq!(severity(&["*"]), Some(AuditSeverity::High));
        assert_eq!(
            severity(&["apps", "rbac.authorization.k8s.io"]),
            Some(AuditSeverity::High)
        );
    }

    /// Only the default binding of `system:masters` is the system's own.
    /// Fails if it is flagged, or if a chart's account, a `kube-system`
    /// account or a `system:` group everyone is in holds cluster-admin
    /// unflagged.
    #[test]
    fn a_cluster_admin_binding_names_only_subjects_that_are_not_the_systems() {
        let role: RoleRef = serde_json::from_value(json!({
            "apiGroup": "rbac.authorization.k8s.io", "kind": "ClusterRole", "name": "cluster-admin"
        }))
        .unwrap();
        let subjects: Vec<RbacSubject> = serde_json::from_value(json!([
            { "kind": "Group", "name": "system:masters" },
            { "kind": "ServiceAccount", "name": "addon", "namespace": "kube-system" },
            { "kind": "ServiceAccount", "name": "installer" }
        ]))
        .unwrap();
        let findings = binding(&role, Some(&subjects), Some("tools"));
        let account = |name: &str, namespace: &str| What::Subject {
            kind: "ServiceAccount".to_string(),
            name: name.to_string(),
            namespace: Some(namespace.to_string()),
            role: "cluster-admin".to_string(),
        };
        assert_eq!(
            findings[0].what,
            vec![
                account("addon", "kube-system"),
                account("installer", "tools")
            ]
        );
        let only_system = &subjects[..1];
        assert!(binding(&role, Some(&only_system.to_vec()), None).is_empty());
        for (kind, name, namespace) in [
            ("Group", "system:authenticated", None),
            ("Group", "system:unauthenticated", None),
            ("Group", "system:serviceaccounts", None),
            ("User", "system:anonymous", None),
            ("ServiceAccount", "tiller", Some("kube-system")),
            ("ServiceAccount", "default", Some("kube-monitoring")),
        ] {
            let subject: RbacSubject = serde_json::from_value(
                json!({ "kind": kind, "name": name, "namespace": namespace }),
            )
            .unwrap();
            let findings = binding(&role, Some(&vec![subject]), None);
            assert!(
                matches!(findings.first().map(|f| f.what.as_slice()), Some([What::Subject { name: n, .. }]) if n == name),
                "{kind} {name} holds cluster-admin unflagged"
            );
        }
    }
}
