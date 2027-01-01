use serde_json::{json, Value};

use super::project::{changed, followed, moves, snapshot, Snapshot, ROW_FIELDS};
use super::spans::{HEARTBEAT_MISSED_MS, HEARTBEAT_MS};
use super::store::{Store, MAX_CHANGES, MAX_NORMAL, PAGE_BYTES, PAGE_ROWS};
use super::*;

const T0: i64 = 1_800_000_000_000;

fn snap(kind: &str, group: &str, object: &Value) -> Snapshot {
    snapshot(followed(kind, group).expect("followed"), object)
}

fn deployment(image: &str, replicas: i64, env: &str) -> Value {
    json!({
        "metadata": {
            "name": "api", "namespace": "shop", "generation": replicas,
            "creationTimestamp": "2026-11-01T00:00:00Z",
            "labels": {"app": "api"},
            "annotations": {"deployment.kubernetes.io/revision": "3"}
        },
        "spec": {
            "replicas": replicas,
            "template": {"spec": {"containers": [
                {"name": "api", "image": image,
                 "env": [
                    {"name": "DB_PASSWORD", "value": env},
                    {"name": "DB_HOST", "valueFrom": {"configMapKeyRef": {"name": "db", "key": "host"}}}
                 ],
                 "resources": {"requests": {"cpu": "100m"}},
                 "readinessProbe": {"httpGet": {"path": "/ready", "port": 8080}}},
                {"name": "sidecar", "image": "envoy:1"}
            ]}}
        }
    })
}

fn moved(path: &str, from: Option<&str>, to: Option<&str>) -> FieldMove {
    FieldMove::Moved {
        path: path.to_string(),
        from: from.map(str::to_string),
        to: to.map(str::to_string),
    }
}

/// The headline of a rollout: fails if the image is not said in the
/// container's own path, or the replicas beside it.
#[test]
fn a_new_image_and_a_scale_are_said_in_the_objects_own_paths() {
    let before = snap("Deployment", "apps", &deployment("nginx:1.27", 2, "s3cret"));
    let after = snap("Deployment", "apps", &deployment("nginx:1.28", 3, "s3cret"));
    let found = moves(&before, &after);
    assert!(found.contains(&moved(
        "spec.template.spec.containers[api].image",
        Some("nginx:1.27"),
        Some("nginx:1.28")
    )));
    assert!(found.contains(&moved("spec.replicas", Some("2"), Some("3"))));
    assert_eq!(found.len(), 2, "{found:?}");
}

/// A container list read in another order is the same template. Fails if
/// containers are compared by position.
#[test]
fn containers_reordered_are_no_change() {
    let mut other = deployment("nginx:1.27", 2, "s3cret");
    other["spec"]["template"]["spec"]["containers"]
        .as_array_mut()
        .unwrap()
        .reverse();
    let before = snap("Deployment", "apps", &deployment("nginx:1.27", 2, "s3cret"));
    assert!(moves(&before, &snap("Deployment", "apps", &other)).is_empty());
}

/// An env literal may be a password. Fails if its value reaches a row, or
/// if the change to it goes unsaid.
#[test]
fn an_env_literal_is_named_and_its_value_is_not_kept() {
    let before = snap(
        "Deployment",
        "apps",
        &deployment("nginx:1", 2, "first-value"),
    );
    let after = snap(
        "Deployment",
        "apps",
        &deployment("nginx:1", 2, "second-value"),
    );
    let said = changed(&before, &after).expect("a change");
    let RowSays::Changed { fields, .. } = &said else {
        panic!("{said:?}")
    };
    assert_eq!(
        fields,
        &[FieldMove::NotKept {
            path: "spec.template.spec.containers[api].env[DB_PASSWORD].value".into(),
            was: true,
            is: true,
        }]
    );
    let wire = serde_json::to_string(&said).unwrap();
    assert!(!wire.contains("first-value") && !wire.contains("second-value"));
}

/// Where an env var is set from is a reference, not a secret. Fails if a
/// moved reference is withheld like a literal.
#[test]
fn an_env_reference_is_kept() {
    let mut other = deployment("nginx:1", 2, "v");
    other["spec"]["template"]["spec"]["containers"][0]["env"][1]["valueFrom"]["configMapKeyRef"]
        ["key"] = json!("address");
    let found = moves(
        &snap("Deployment", "apps", &deployment("nginx:1", 2, "v")),
        &snap("Deployment", "apps", &other),
    );
    assert_eq!(
        found,
        [moved(
            "spec.template.spec.containers[api].env[DB_HOST].valueFrom.configMapKeyRef.key",
            Some("host"),
            Some("address")
        )]
    );
}

fn config_map(data: &Value) -> Value {
    json!({"metadata": {"name": "app", "namespace": "shop"}, "data": data})
}

/// A `ConfigMap` or `Secret` change says which keys moved and never what they
/// hold. Fails if a value reaches the row, or a changed, added or removed key
/// goes unsaid.
#[test]
fn a_config_map_and_a_secret_say_keys_and_never_values() {
    let before = snap(
        "ConfigMap",
        "",
        &config_map(&json!({"a": "one", "b": "two", "old": "x"})),
    );
    let after = snap(
        "ConfigMap",
        "",
        &config_map(&json!({"a": "one", "b": "TWO", "new": "y"})),
    );
    let not_kept = |path: &str, was, is| FieldMove::NotKept {
        path: path.into(),
        was,
        is,
    };
    assert_eq!(
        moves(&before, &after),
        [
            not_kept("data.b", true, true),
            not_kept("data.new", false, true),
            not_kept("data.old", true, false)
        ]
    );
    let secret = |value: &str| {
        json!({"metadata": {"name": "db", "namespace": "shop"}, "type": "Opaque",
               "data": {"password": value}})
    };
    let said = changed(
        &snap("Secret", "", &secret("aHVudGVyMg==")),
        &snap("Secret", "", &secret("c3dvcmRmaXNo")),
    )
    .expect("a change");
    let wire = serde_json::to_string(&said).unwrap();
    assert!(wire.contains("data.password"), "{wire}");
    assert!(!wire.contains("aHVudGVyMg==") && !wire.contains("c3dvcmRmaXNo"));
}

/// The annotation `kubectl apply` leaves holds the whole object, a Secret's
/// values with it. Fails if a change to it is a row.
#[test]
fn the_last_applied_annotation_is_never_diffed() {
    let with = |applied: &str| {
        json!({"metadata": {"name": "db", "namespace": "shop",
            "annotations": {"kubectl.kubernetes.io/last-applied-configuration": applied}},
            "type": "Opaque", "data": {}})
    };
    let before = snap(
        "Secret",
        "",
        &with(r#"{"data":{"password":"aHVudGVyMg=="}}"#),
    );
    let after = snap(
        "Secret",
        "",
        &with(r#"{"data":{"password":"c3dvcmRmaXNo"}}"#),
    );
    assert!(changed(&before, &after).is_none());
}

/// kapp, Rancher and others keep a copy of the object in an annotation of
/// their own naming, a Secret's values and a container's env literals with
/// it. Fails if such a value reaches a row under any name, or a short plain
/// annotation stops being said.
#[test]
fn an_annotation_that_may_copy_the_object_is_compared_by_digest_alone() {
    let secret = |value: &str| {
        let copy = json!({"apiVersion": "v1", "data": {"password": value}, "kind": "Secret"});
        json!({"metadata": {"name": "db", "namespace": "shop",
            "annotations": {"kapp.k14s.io/original": copy.to_string(), "team": value}},
            "type": "Opaque", "data": {"password": value}})
    };
    let said = changed(
        &snap("Secret", "", &secret("aHVudGVyMg==")),
        &snap("Secret", "", &secret("c3dvcmRmaXNo")),
    )
    .expect("a change");
    let wire = serde_json::to_string(&said).unwrap();
    assert!(
        !wire.contains("aHVudGVyMg==") && !wire.contains("c3dvcmRmaXNo"),
        "{wire}"
    );
    assert!(
        wire.contains("metadata.annotations[kapp.k14s.io/original]"),
        "{wire}"
    );

    let annotated = |note: &str, at: &str| {
        let mut object = deployment("nginx:1", 2, note);
        let copy = deployment("nginx:1", 2, note).to_string();
        object["metadata"]["annotations"] = json!({
            "banzaicloud.com/last-applied": copy,
            "objectset.rio.cattle.io/applied": format!("H4sIAAAAAAAA/{}", note.repeat(60)),
            "kubectl.kubernetes.io/restartedAt": at,
        });
        object
    };
    let found = moves(
        &snap("Deployment", "apps", &annotated("first-value", "10:00")),
        &snap("Deployment", "apps", &annotated("second-value", "11:00")),
    );
    let wire = serde_json::to_string(&found).unwrap();
    assert!(
        !wire.contains("first-value") && !wire.contains("second-value"),
        "{wire}"
    );
    assert!(found.contains(&moved(
        "metadata.annotations[kubectl.kubernetes.io/restartedAt]",
        Some("10:00"),
        Some("11:00")
    )));
    for key in [
        "banzaicloud.com/last-applied",
        "objectset.rio.cattle.io/applied",
    ] {
        let path = format!("metadata.annotations[{key}]");
        assert!(
            found.contains(&FieldMove::NotKept {
                path: path.clone(),
                was: true,
                is: true
            }),
            "{path}: {wire}"
        );
    }
}

/// Istio renews its election in a `ConfigMap` annotation every few seconds:
/// three such rows took nine of sixteen lines on screen, without end. Fails
/// if a renewal alone is a row, or a data change made with it is lost.
#[test]
fn a_leader_election_renewal_is_not_a_change() {
    let lock = |renewed: &str, data: &str| {
        let record = format!(r#"{{"holderIdentity":"istiod-1","renewTime":"{renewed}"}}"#);
        json!({"metadata": {"name": "istio-leader", "namespace": "istio-system",
            "annotations": {"control-plane.alpha.kubernetes.io/leader": record}},
            "data": {"k": data}})
    };
    let at = |renewed: &str, data: &str| snap("ConfigMap", "", &lock(renewed, data));
    let before = at("2026-11-17T10:00:00Z", "a");
    assert!(changed(&before, &at("2026-11-17T10:00:02Z", "a")).is_none());
    let found = moves(&before, &at("2026-11-17T10:00:04Z", "b"));
    assert_eq!(
        found,
        [FieldMove::NotKept {
            path: "data.k".into(),
            was: true,
            is: true
        }]
    );
}

/// A private key never reaches the screen, whatever field carries it.
/// Fails if a kept value skips the one door.
#[test]
fn a_private_key_in_a_kept_field_is_withheld() {
    let key = [
        "-----BEGIN ",
        "PRIVATE KEY-----\nMIIBVQIBADANBgkqhkiG9w0BAQEFAASC\n-----END ",
        "PRIVATE KEY-----",
    ]
    .concat();
    let with = |note: &str| {
        json!({"metadata": {"name": "api", "namespace": "shop"},
               "spec": {"type": "ClusterIP", "loadBalancerClass": note}})
    };
    let said = changed(
        &snap("Service", "", &with("plain")),
        &snap("Service", "", &with(&key)),
    )
    .expect("a change");
    let wire = serde_json::to_string(&said).unwrap();
    assert!(!wire.contains("MIIBVQIBADANBgkqhkiG9w0BAQEFAASC"), "{wire}");
    assert!(wire.contains(crate::resources::WITHHELD_MARKER), "{wire}");
}

fn node(unschedulable: bool, ready: &str, heartbeat: &str) -> Value {
    json!({"metadata": {"name": "worker"},
           "spec": if unschedulable { json!({"unschedulable": true}) } else { json!({"podCIDR": "10.0.0.0/24"}) },
           "status": {"conditions": [{"type": "Ready", "status": ready,
               "lastHeartbeatTime": heartbeat, "reason": "KubeletReady"}]}})
}

/// A cordon and a node going not-ready are changes; the kubelet's heartbeat
/// is not. Fails if heartbeat times are compared, or a condition's status is not.
#[test]
fn a_cordon_and_a_condition_are_changes_and_a_heartbeat_is_not() {
    let base = snap("Node", "", &node(false, "True", "10:00"));
    assert!(moves(&base, &snap("Node", "", &node(false, "True", "10:01"))).is_empty());
    let found = moves(&base, &snap("Node", "", &node(true, "Unknown", "10:02")));
    assert_eq!(
        found,
        [
            moved("spec.podCIDR", Some("10.0.0.0/24"), None),
            moved("spec.unschedulable", None, Some("true")),
            moved(
                "status.conditions[Ready].status",
                Some("True"),
                Some("Unknown")
            )
        ]
    );
}

/// A volume grown is said where the claim asked and where it was given.
#[test]
fn a_claim_resized_says_the_request_and_the_capacity() {
    let pvc = |asked: &str, given: &str| {
        json!({"metadata": {"name": "data", "namespace": "shop"},
               "spec": {"resources": {"requests": {"storage": asked}}},
               "status": {"phase": "Bound", "capacity": {"storage": given}}})
    };
    let found = moves(
        &snap("PersistentVolumeClaim", "", &pvc("1Gi", "1Gi")),
        &snap("PersistentVolumeClaim", "", &pvc("2Gi", "2Gi")),
    );
    assert_eq!(
        found,
        [
            moved("spec.resources.requests.storage", Some("1Gi"), Some("2Gi")),
            moved("status.capacity.storage", Some("1Gi"), Some("2Gi"))
        ]
    );
}

/// A label whose key is not a plain word is bracketed, as kubectl's
/// jsonpath would need it. Fails if the key is split at its dots.
#[test]
fn a_namespace_label_is_said_under_its_whole_key() {
    let ns = |level: &str| {
        json!({"metadata": {"name": "shop",
            "labels": {"pod-security.kubernetes.io/enforce": level}}})
    };
    assert_eq!(
        moves(
            &snap("Namespace", "", &ns("baseline")),
            &snap("Namespace", "", &ns("restricted"))
        ),
        [moved(
            "metadata.labels[pod-security.kubernetes.io/enforce]",
            Some("baseline"),
            Some("restricted")
        )]
    );
}

/// "Roll back to before this" needs the revision before a template change.
/// Fails if a scale names one, or a rollout does not.
#[test]
fn a_template_change_names_the_revision_before_it_and_a_scale_does_not() {
    let before = snap("Deployment", "apps", &deployment("nginx:1", 2, "v"));
    let named = |after: &Snapshot, before: &Snapshot| match changed(before, after) {
        Some(RowSays::Changed { before, .. }) => before,
        other => panic!("{other:?}"),
    };
    let rolled = snap("Deployment", "apps", &deployment("nginx:2", 2, "v"));
    assert_eq!(named(&rolled, &before).as_deref(), Some("3"));
    let scaled = snap("Deployment", "apps", &deployment("nginx:1", 5, "v"));
    assert_eq!(named(&scaled, &before), None);
    let set = |image: &str| {
        json!({"metadata": {"name": "db", "namespace": "shop"},
               "spec": {"template": {"spec": {"containers": [{"name": "db", "image": image}]}}},
               "status": {"updateRevision": "db-7c9"}})
    };
    let pg16 = snap("StatefulSet", "apps", &set("pg:16"));
    let pg17 = snap("StatefulSet", "apps", &set("pg:17"));
    assert_eq!(named(&pg17, &pg16).as_deref(), Some("db-7c9"));
}

/// A row past its fields counts the rest instead of growing without end.
#[test]
fn a_row_names_at_most_its_share_of_fields_and_counts_the_rest() {
    let labels = |value: &str| {
        let map: serde_json::Map<String, Value> =
            (0..50).map(|n| (format!("l{n}"), json!(value))).collect();
        json!({"metadata": {"name": "app", "namespace": "shop", "labels": map}, "data": {}})
    };
    match changed(
        &snap("ConfigMap", "", &labels("a")),
        &snap("ConfigMap", "", &labels("b")),
    ) {
        Some(RowSays::Changed { fields, more, .. }) => {
            assert_eq!((fields.len(), more), (ROW_FIELDS, 50 - ROW_FIELDS));
        }
        other => panic!("{other:?}"),
    }
}

fn change(id: &str, at: i64, kind: &str, namespace: Option<&str>, name: &str) -> TimelineRow {
    TimelineRow {
        id: id.into(),
        seq: 0,
        at,
        kind: kind.into(),
        group: String::new(),
        namespace: namespace.map(str::to_string),
        name: name.into(),
        what: RowSays::Created,
        at_relist: false,
    }
}

fn event(uid: &str, type_: &str, count: i32, last: i64) -> EventInfo {
    let moment = chrono::DateTime::from_timestamp_millis(last).unwrap();
    EventInfo {
        name: format!("{uid}.1"),
        namespace: "shop".into(),
        uid: uid.into(),
        type_: type_.into(),
        reason: Some("BackOff".into()),
        message: Some("Back-off restarting failed container".into()),
        source: Some("kubelet".into()),
        involved_object: crate::resources::InvolvedObjectInfo {
            field_path: None,
            api_version: Some("v1".into()),
            kind: "Pod".into(),
            name: "api-7c9".into(),
            namespace: Some("shop".into()),
            uid: Some("pod-1".into()),
        },
        count: Some(count),
        first_timestamp: Some(moment),
        last_timestamp: Some(moment),
    }
}

fn query(show: Show) -> TimelineQuery {
    TimelineQuery {
        context: "kind".into(),
        subject: None,
        scope: None,
        from: 0,
        show,
        after: None,
        before: None,
    }
}

fn holder(
    root: Option<std::path::PathBuf>,
    keep: bool,
) -> (Arc<Timelines>, broadcast::Receiver<AppEvent>) {
    let (tx, rx) = broadcast::channel(64);
    (Arc::new(Timelines::new(root, keep, tx)), rx)
}

fn series_row(event: EventInfo) -> TimelineRow {
    let at = event.last_timestamp.unwrap().timestamp_millis();
    TimelineRow {
        id: event.uid.clone(),
        seq: 0,
        at,
        kind: "Pod".into(),
        group: String::new(),
        namespace: Some("shop".into()),
        name: "api-7c9".into(),
        what: RowSays::Event {
            event: Box::new(event),
        },
        at_relist: false,
    }
}

/// An event written by an older release must not reappear with unfiltered provider text.
#[test]
fn keda_history_is_masked_again_on_restore() {
    let mut store = Store::default();
    let mut old = event("keda", "Warning", 1, T0);
    old.involved_object.kind = "ScaledObject".into();
    old.involved_object.api_version = Some("keda.sh/v1alpha1".into());
    old.message = Some("Url[0]: 'provider-value'".into());
    let mut row = series_row(old);
    row.seq = 1;
    store.restore(vec![row], LetGoes::default(), T0);
    let (rows, _) = store.page(&query(Show::All));
    let RowSays::Event { event } = &rows[0].what else {
        panic!("expected event")
    };
    assert_eq!(
        event.message.as_deref(),
        Some(crate::resources::WITHHELD_MARKER)
    );
}

/// Every renewal hands each event over again. Fails if one held as it is
/// takes a new number, which writes it to disk again and sends it to the
/// window again, or a real repeat is not recorded.
#[test]
fn an_event_handed_over_again_as_it_is_held_is_not_recorded_again() {
    let (timelines, _rx) = holder(None, false);
    let cluster = timelines.cluster("kind");
    let now = ClusterTimeline::now();
    cluster.event(event("e1", "Warning", 3, now), now);
    let newest = cluster.page(&query(Show::All)).newest;
    cluster.event(event("e1", "Warning", 3, now), now + 1000);
    assert_eq!(cluster.page(&query(Show::All)).newest, newest);
    cluster.event(event("e1", "Warning", 4, now + 1000), now + 1000);
    assert_eq!(cluster.page(&query(Show::All)).newest, newest + 1);
}

/// A repeat is the series' latest, not another row. Fails if each repeat
/// adds a row, or the repeat keeps its old place for a reader of `after`.
#[test]
fn a_series_repeat_replaces_its_row_and_is_newer_for_a_reader_of_after() {
    let mut store = Store::default();
    store.record(series_row(event("e1", "Warning", 1, T0)), T0);
    store.record(change("c1", T0 + 10, "Deployment", Some("shop"), "api"), T0);
    let seen = store.newest();
    store.record(series_row(event("e1", "Warning", 7, T0 + 20)), T0);
    let (rows, _) = store.page(&query(Show::All));
    assert_eq!(rows.len(), 2);
    let RowSays::Event { event } = &rows[0].what else {
        panic!("{rows:?}")
    };
    assert_eq!(event.count, Some(7));
    let (newer, more) = store.page(&TimelineQuery {
        after: Some(seen),
        ..query(Show::All)
    });
    assert_eq!((newer.len(), more), (1, false));
    assert_eq!(newer[0].id, "e1");
}

/// A pod's start-up noise cannot push a warning out. Fails if the classes
/// share one bound, or the bound lets go without saying so.
#[test]
fn normal_events_past_their_bound_let_go_of_their_own_and_say_so() {
    let mut store = Store::default();
    store.record(series_row(event("warn", "Warning", 1, T0)), T0);
    for n in 0..=MAX_NORMAL {
        let at = T0 + 1 + i64::try_from(n).unwrap();
        store.record(series_row(event(&format!("n{n}"), "Normal", 1, at)), T0);
    }
    let (warnings, _) = store.page(&query(Show::Warnings));
    assert_eq!(warnings.len(), 1);
    let said = store.let_go();
    assert_eq!(said.normal.map(|l| l.before), Some(T0 + 1));
    assert_eq!((said.warnings, said.changes), (None, None));
}

/// The cap a change row meets is said, so the stretch it leaves is never
/// drawn as a quiet one. Fails if the oldest goes silently.
#[test]
fn changes_past_their_bound_say_where_they_were_let_go() {
    let mut store = Store::default();
    for n in 0..=MAX_CHANGES {
        let at = T0 + i64::try_from(n).unwrap();
        store.record(
            change(&n.to_string(), at, "ConfigMap", Some("shop"), "a"),
            T0,
        );
    }
    assert_eq!(
        store.let_go().changes.map(|l| (l.before, l.cleared)),
        Some((T0, false))
    );
}

/// Rows older than any window go without a word: no page reaches them.
#[test]
fn rows_past_the_widest_window_go_without_being_said_to() {
    let mut store = Store::default();
    store.record(
        change("old", T0 - KEEP_FOR_MS - 1, "ConfigMap", Some("shop"), "a"),
        T0,
    );
    assert!(store.page(&query(Show::All)).0.is_empty());
    assert_eq!(store.let_go().changes, None);
}

/// An oversized revision in a rollout must not strand the cursor or disappear after a restart.
#[test]
fn large_journal_rows_keep_both_cursor_directions_and_the_whole_revision() {
    let root = tempfile::tempdir().unwrap();
    let open = || holder(Some(root.path().to_path_buf()), true);
    let now = ClusterTimeline::now();
    let revision = "7".repeat(200 * 1024);
    let mut previous = deployment("web:1", 2, "literal");
    previous["metadata"]["annotations"]["deployment.kubernetes.io/revision"] = json!(revision);
    let mut wide = change("large", now - 1, "Deployment", Some("shop"), "api");
    wide.what = changed(
        &snap("Deployment", "apps", &previous),
        &snap("Deployment", "apps", &deployment("web:2", 2, "literal")),
    )
    .unwrap();
    assert!(matches!(&wide.what,RowSays::Changed{before:Some(s),..} if s==&revision));
    let check = |cluster: &ClusterTimeline, top: bool| {
        let all = query(Show::All);
        let mut page = cluster.page(&all);
        if !top {
            assert_eq!(page.rows.len(), 1);
            assert_eq!(page.rows[0].at, now);
            assert!(page.more);
            page = cluster.page(&TimelineQuery {
                before: Some(Cursor {
                    at: now,
                    seq: page.rows[0].seq,
                }),
                ..query(Show::All)
            });
        }
        assert_eq!(page.rows.len(), 1, "a continuation needs a cursor");
        let row = &page.rows[0];
        assert_eq!(row.at, now - 1);
        assert_eq!(row.what, wide.what);
        assert!(page.more);
        let tail = cluster.page(&TimelineQuery {
            before: Some(Cursor {
                at: row.at,
                seq: row.seq,
            }),
            ..query(Show::All)
        });
        assert_eq!(tail.rows.len(), 1);
        assert_eq!(tail.rows[0].at, now - 2);
        assert!(!tail.more);
        if top {
            let next = cluster.page(&TimelineQuery {
                after: Some(tail.rows[0].seq),
                ..query(Show::All)
            });
            assert_eq!(next.rows, page.rows);
            assert!(!next.more);
        }
    };
    {
        let (timelines, _rx) = open();
        let cluster = timelines.cluster("kind");
        cluster.seen_cluster("uid-a".into());
        cluster.change(change("old", now - 2, "ConfigMap", Some("shop"), "old"));
        cluster.change(wide.clone());
        check(&cluster, true);
        cluster.change(change("new", now, "ConfigMap", Some("shop"), "new"));
        check(&cluster, false);
        timelines.flush();
    }
    let (timelines, _rx) = open();
    check(&timelines.cluster("kind"), false);
}

/// A quiet page can still carry several days of interrupted observation.
#[test]
fn large_journal_coverage_respects_the_message_budget_even_without_rows() {
    let (timelines, _rx) = holder(None, false);
    let now = ClusterTimeline::now();
    let mut page = timelines.cluster("kind").page(&TimelineQuery {
        from: now - 900_000,
        ..query(Show::All)
    });
    let kinds = [
        "Deployment",
        "StatefulSet",
        "DaemonSet",
        "ReplicaSet",
        "Job",
        "CronJob",
        "Service",
        "Ingress",
        "NetworkPolicy",
        "ConfigMap",
        "Secret",
        "PersistentVolumeClaim",
        "HorizontalPodAutoscaler",
    ]
    .map(String::from);
    page.spans.followed = (1..=3600)
        .rev()
        .map(|n| {
            let from = now - n * 120_000;
            ObservedSpan {
                from,
                to: Some(from + 60_000),
                seen_at: from + 60_000,
                kinds: kinds.to_vec(),
                ..Default::default()
            }
        })
        .collect();
    assert!(page.rows.is_empty());
    let bytes = crate::state::perf::wire_len(&page);
    eprintln!("journal coverage: {bytes} bytes");
    assert!(bytes > crate::state::perf::IPC_LIMIT_BYTES);
    let (parts, largest) = crate::state::parts::tests::round_trip(page);
    eprintln!("journal coverage: {parts} parts, largest {largest} bytes");
    assert!(parts > 1 && largest <= crate::state::perf::IPC_TARGET_BYTES);
}

/// One answer stays under the IPC budget, and the next page starts where it
/// stopped. Fails if a page grows past either bound, or paging skips or
/// repeats a row.
#[test]
fn pages_stay_under_their_bounds_and_follow_on_without_a_gap() {
    let mut store = Store::default();
    for n in 0..1_200 {
        let mut row = change(&n.to_string(), T0 + n, "ConfigMap", Some("shop"), "a");
        row.what = RowSays::Changed {
            fields: vec![moved(
                "metadata.labels.x",
                Some(&"a".repeat(200)),
                Some("b"),
            )],
            more: 0,
            before: None,
        };
        store.record(row, T0);
    }
    let mut seen = Vec::new();
    let mut before = None;
    let mut pages = 0;
    loop {
        let (rows, more) = store.page(&TimelineQuery {
            before,
            ..query(Show::All)
        });
        pages += 1;
        assert!(rows.len() <= PAGE_ROWS);
        assert!(serde_json::to_vec(&rows).unwrap().len() <= PAGE_BYTES + rows.len() + 2);
        before = rows.last().map(|row| Cursor {
            at: row.at,
            seq: row.seq,
        });
        seen.extend(rows.into_iter().map(|row| row.at));
        if !more {
            break;
        }
    }
    let expected: Vec<i64> = (0..1_200).rev().map(|n| T0 + n).collect();
    assert_eq!(seen, expected);
    assert!(pages > 2, "the bytes bound never cut a page");
}

/// "Changes only" has no events and "Warnings only" nothing but warnings.
#[test]
fn each_filter_shows_its_own_rows() {
    let mut store = Store::default();
    store.record(change("c", T0, "Deployment", Some("shop"), "api"), T0);
    store.record(series_row(event("w", "Warning", 1, T0 + 1)), T0);
    store.record(series_row(event("n", "Normal", 1, T0 + 2)), T0);
    let ids = |show| -> Vec<String> {
        store
            .page(&query(show))
            .0
            .into_iter()
            .map(|row| row.id)
            .collect()
    };
    assert_eq!(ids(Show::All), ["n", "w", "c"]);
    assert_eq!(ids(Show::Changes), ["c"]);
    assert_eq!(ids(Show::Warnings), ["w"]);
}

/// A node is every namespace's; a Namespace row is its own namespace's.
#[test]
fn a_scope_keeps_cluster_rows_and_the_namespaces_own() {
    let mut store = Store::default();
    store.record(change("1", T0, "Node", None, "worker"), T0);
    store.record(change("2", T0 + 1, "Namespace", None, "shop"), T0);
    store.record(change("3", T0 + 2, "Namespace", None, "kube-system"), T0);
    store.record(
        change("4", T0 + 3, "ConfigMap", Some("kube-system"), "x"),
        T0,
    );
    store.record(change("5", T0 + 4, "ConfigMap", Some("shop"), "y"), T0);
    store.record(change("6", T0 + 5, "Secret", Some("shop"), "y"), T0);
    let (rows, _) = store.page(&TimelineQuery {
        scope: Some(vec!["shop".into()]),
        ..query(Show::All)
    });
    let ids: Vec<&str> = rows.iter().map(|row| row.id.as_str()).collect();
    assert_eq!(ids, ["6", "5", "2", "1"]);
    let (one, _) = store.page(&TimelineQuery {
        subject: Some(TimelineSubject {
            kind: "ConfigMap".into(),
            group: None,
            namespace: Some("shop".into()),
            name: "y".into(),
        }),
        ..query(Show::All)
    });
    assert_eq!(one.len(), 1);
}

/// A machine asleep watched nothing. Fails if a late heartbeat stretches
/// the span over the hours it slept.
#[test]
fn a_late_heartbeat_ends_the_span_where_it_was_last_alive() {
    let mut spans = SpanSets::default();
    spans.begin(Source::Followed, T0, Cover::default());
    spans.heartbeat(T0 + HEARTBEAT_MS);
    let woke = T0 + HEARTBEAT_MS + HEARTBEAT_MISSED_MS + 1;
    spans.heartbeat(woke);
    let list = &spans.followed;
    assert_eq!(list.len(), 2);
    assert_eq!(list[0].to, Some(T0 + HEARTBEAT_MS));
    assert_eq!((list[1].from, list[1].to), (woke, None));
}

/// The laptop slept eight hours, and on waking a watch broke before the
/// heartbeat ran. Fails if the span that break ended covers the sleep, or a
/// span ended in time does not end then.
#[test]
fn a_span_ended_after_a_sleep_ends_where_it_was_last_alive() {
    let mut spans = SpanSets::default();
    spans.begin(Source::Followed, T0, Cover::default());
    spans.heartbeat(T0 + HEARTBEAT_MS);
    spans.end(Source::Followed, T0 + 8 * 60 * 60 * 1000);
    assert_eq!(spans.followed[0].to, Some(T0 + HEARTBEAT_MS));
    spans.begin(Source::Meta, T0, Cover::default());
    spans.end(Source::Meta, T0 + HEARTBEAT_MS);
    assert_eq!(spans.meta[0].to, Some(T0 + HEARTBEAT_MS));
}

/// What was open when the app last ran ended with it. Fails if a span read
/// back still runs, which draws the hours the app was closed as watched.
#[test]
fn a_span_read_back_ends_where_it_was_last_alive() {
    let mut spans = SpanSets::default();
    spans.begin(Source::Meta, T0, Cover::default());
    spans.heartbeat(T0 + HEARTBEAT_MS);
    spans.closed();
    assert_eq!(spans.meta[0].to, Some(T0 + HEARTBEAT_MS));
    assert!(!spans.open(Source::Meta));
}

/// Spans that watched alike fold; one refused a kind stays apart, so the
/// refusal is still said; an old one goes.
#[test]
fn spans_fold_only_where_they_watched_alike() {
    let refused = Cover {
        unwatched: vec!["Secret".into()],
        ..Cover::default()
    };
    let mut spans = SpanSets::default();
    spans.begin(Source::Followed, T0 - KEEP_FOR_MS - 10, Cover::default());
    spans.end(Source::Followed, T0 - KEEP_FOR_MS - 5);
    spans.begin(Source::Followed, T0, Cover::default());
    spans.end(Source::Followed, T0 + 10);
    spans.begin(Source::Followed, T0 + 10, Cover::default());
    spans.end(Source::Followed, T0 + 20);
    spans.begin(Source::Followed, T0 + 20, refused);
    spans.prune(T0 + 30);
    let list = &spans.followed;
    assert_eq!(list.len(), 2, "{list:?}");
    assert_eq!((list[0].from, list[0].to), (T0, Some(T0 + 20)));
    assert_eq!(list[1].unwatched, ["Secret"]);
}

#[cfg(unix)]
fn mode_of(path: &std::path::Path) -> u32 {
    use std::os::unix::fs::PermissionsExt;
    std::fs::metadata(path).unwrap().permissions().mode() & 0o777
}

/// What the timeline keeps is the reader's alone, as `config.toml` is, and
/// never holds a value it withheld or the digest it compared it by. Fails
/// if a file is readable by others, or either reaches the disk or the window.
#[cfg(unix)]
#[test]
fn kept_files_are_private_and_hold_no_value_and_no_digest() {
    use super::project::digest;

    let root = tempfile::tempdir().unwrap();
    let (timelines, _rx) = holder(Some(root.path().to_path_buf()), true);
    let cluster = timelines.cluster("kind");
    let secret = |value: &str| {
        json!({"metadata": {"name": "db", "namespace": "shop"}, "type": "Opaque",
               "data": {"password": value}})
    };
    let before = snap("Secret", "", &secret("aHVudGVyMg=="));
    let after = snap("Secret", "", &secret("c3dvcmRmaXNo"));
    let mut row = change("1", ClusterTimeline::now(), "Secret", Some("shop"), "db");
    row.what = changed(&before, &after).unwrap();
    cluster.change(row);
    cluster.spans(|spans, now| spans.begin(Source::Followed, now, Cover::default()));
    timelines.flush();

    let dir = disk::dir_of(root.path(), "kind");
    assert_eq!(mode_of(&dir), 0o700);
    let digests = [digest("aHVudGVyMg=="), digest("c3dvcmRmaXNo")];
    let mut files = 0;
    for file in std::fs::read_dir(&dir).unwrap().flatten() {
        files += 1;
        assert_eq!(mode_of(&file.path()), 0o600, "{:?}", file.path());
        let text = std::fs::read_to_string(file.path()).unwrap();
        assert!(!text.contains("aHVudGVyMg==") && !text.contains("c3dvcmRmaXNo"));
        for digest in digests {
            assert!(!text.contains(&digest.to_string()) && !text.contains(&format!("{digest:x}")));
        }
    }
    assert_eq!(files, 2, "a state file and a segment");
    let page = serde_json::to_string(&cluster.page(&query(Show::All))).unwrap();
    assert!(page.contains("data.password"));
    for digest in digests {
        assert!(!page.contains(&digest.to_string()) && !page.contains(&format!("{digest:x}")));
    }
}

/// A temporarily inaccessible directory conceals the numbering of
/// earlier clients. Appending from one would vouch for both histories.
#[test]
fn an_unreadable_directory_does_not_reuse_the_previous_clusters_numbers() {
    let root = tempfile::tempdir().unwrap();
    let open = || holder(Some(root.path().to_path_buf()), true).0;
    let first = open();
    let cluster = first.cluster("kind");
    cluster.seen_cluster("uid-a".into());
    cluster.change(change(
        "old",
        ClusterTimeline::now() - 1000,
        "Deployment",
        None,
        "a",
    ));
    first.flush();

    let dir = disk::dir_of(root.path(), "kind");
    let aside = root.path().join("aside");
    std::fs::rename(&dir, &aside).unwrap();
    std::fs::write(&dir, b"not a directory").unwrap();
    let next = open();
    let cluster = next.cluster("kind");
    cluster.seen_cluster("uid-b".into());
    std::fs::remove_file(&dir).unwrap();
    std::fs::rename(&aside, &dir).unwrap();
    recorded(&cluster, "new");
    next.flush();
    let restored = open().cluster("kind");
    restored.seen_cluster("uid-b".into());
    assert!(!placed(&restored.page(&query(Show::All)))
        .0
        .contains(&"old".into()));
    assert!(matches!(
        cluster.page(&query(Show::All)).keeping,
        Keeping::Failed { .. }
    ));
    next.clear().unwrap();
    recorded(&cluster, "safe");
    next.flush();
    let current = cluster.page(&query(Show::All));
    assert_eq!(current.unreadable, 0);
    assert_eq!(current.keeping, Keeping::Kept);
    let restored = open().cluster("kind");
    restored.seen_cluster("uid-b".into());
    assert_eq!(
        placed(&restored.page(&query(Show::All))),
        (vec!["safe".into()], vec![])
    );
}

/// Reading the same future event must not give its segment another week on every restart.
#[test]
fn the_storage_deadline_is_local_even_when_the_event_says_9999() {
    for class in ["Normal", "Warning"] {
        let root = tempfile::tempdir().unwrap();
        let now = ClusterTimeline::now();
        let dir = root.path();
        let mut future = series_row(event("future", class, 1, LAST_SECOND_OF_9999));
        future.seq = 1;
        let mut near = series_row(event("fast", class, 1, now + 600_000));
        near.seq = 2;
        let mut times = disk::Journal::default();
        disk::write(
            dir,
            &disk::Pending {
                rows: vec![future, near],
                ..Default::default()
            },
            Some(&disk::State::default()),
            now,
            &mut times,
        )
        .unwrap();
        let segment = dir.join(if class == "Normal" {
            "normal-000001.jsonl"
        } else {
            "warnings-000001.jsonl"
        });
        for elapsed in [0, KEEP_FOR_MS / 2, KEEP_FOR_MS + 120_000] {
            let loaded = disk::load(dir, now + elapsed);
            assert_eq!(loaded.rows.len(), 2);
            assert_eq!(loaded.rows[0].at, LAST_SECOND_OF_9999);
            assert!(loaded.blocked.is_none());
            assert!(segment_ms(&segment) <= now + 600_000);
            times = loaded.journal;
        }
        let expired = now + KEEP_FOR_MS + 600_001;
        let loaded = disk::load(dir, expired);
        assert!(
            loaded.rows.is_empty(),
            "a cluster clock cannot pin a segment"
        );
        assert_eq!(loaded.unreadable, 0);
        disk::write(
            dir,
            &disk::Pending::default(),
            Some(&disk::State::default()),
            expired,
            &mut times,
        )
        .unwrap();
        assert!(!segment.exists());
    }
}

/// A fresh open of a legacy file used to raise its mtime into the next millennium.
#[test]
fn legacy_future_timestamps_do_not_advance_the_retention_origin() {
    for inherited in [false, true] {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path();
        let now = ClusterTimeline::now();
        let path = event_segment(dir, LAST_SECOND_OF_9999);
        if inherited {
            std::fs::File::options()
                .write(true)
                .open(&path)
                .unwrap()
                .set_modified(std::time::UNIX_EPOCH + std::time::Duration::from_secs(2_147_483_647))
                .unwrap();
        }
        disk::SET_TIME_AS.set(Some(Err(std::io::ErrorKind::PermissionDenied)));
        for elapsed in [0, KEEP_FOR_MS / 3, KEEP_FOR_MS / 2, KEEP_FOR_MS] {
            let loaded = disk::load(dir, now + elapsed);
            assert_eq!(loaded.rows.len(), 1);
            assert_eq!(loaded.rows[0].at, LAST_SECOND_OF_9999);
        }
        let later = now + KEEP_FOR_MS + 3_600_000;
        let mut expired = disk::load(dir, later);
        assert!(
            expired.rows.is_empty(),
            "inherited future mtime: {inherited}"
        );
        assert_eq!(expired.unreadable, 0);
        disk::write(
            dir,
            &disk::Pending::default(),
            Some(&disk::State::default()),
            later,
            &mut expired.journal,
        )
        .unwrap();
        assert!(!path.exists());
    }
}

/// An old event in a segment that is still being appended to must not become young again.
#[test]
fn a_new_append_does_not_restore_an_expired_future_event_or_reuse_its_number() {
    let root = tempfile::tempdir().unwrap();
    let dir = root.path();
    let now = ClusterTimeline::now();
    let mut times = disk::Journal::default();
    for (id, at, seq, written) in [
        ("far", LAST_SECOND_OF_9999, 7, now),
        ("recent", now + KEEP_FOR_MS / 2, 8, now + KEEP_FOR_MS / 2),
    ] {
        let mut row = series_row(event(id, "Warning", 1, at));
        row.seq = seq;
        disk::write(
            dir,
            &disk::Pending {
                rows: vec![row],
                ..Default::default()
            },
            Some(&disk::State::default()),
            written,
            &mut times,
        )
        .unwrap();
    }
    let later = now + KEEP_FOR_MS + 3_600_000;
    let loaded = disk::load(dir, later);
    assert_eq!(
        loaded
            .rows
            .iter()
            .map(|row| row.id.as_str())
            .collect::<Vec<_>>(),
        ["recent"]
    );
    assert_eq!(loaded.rows[0].seq, 8);
    assert_eq!(loaded.unreadable, 0);
}

fn skip_entry(path: Option<&std::path::Path>) {
    disk::FAILED_ENTRY.with(|slot| *slot.borrow_mut() = path.map(std::path::Path::to_path_buf));
}

/// A state write can fail after all three classes reached disk. The last row has another owner.
#[test]
fn an_append_without_its_new_state_cannot_follow_a_context_to_another_cluster() {
    for isolated in [false, true] {
        let root = tempfile::tempdir().unwrap();
        let open = || holder(Some(root.path().to_path_buf()), true).0;
        let dir = disk::dir_of(root.path(), "kind");
        {
            let timelines = open();
            let cluster = timelines.cluster("kind");
            cluster.seen_cluster("uid-a".into());
            recorded(&cluster, "before");
            timelines.flush();
            if isolated {
                skip_entry(Some(&dir.join("changes-000001.jsonl")));
                recorded(&cluster, "split");
                timelines.flush();
                skip_entry(None);
            }
            let active = if isolated {
                dir.join("recovered-000001")
            } else {
                dir.clone()
            };
            let state = active.join("state.json");
            let prior = std::fs::read(&state).unwrap();
            let now = ClusterTimeline::now();
            recorded(&cluster, "after");
            cluster.event(event("alert", "Warning", 1, now), now);
            cluster.event(event("notice", "Normal", 1, now), now);
            timelines.client_replaced("kind");
            cluster.handed_over();
            cluster.not_identified("unavailable".into());
            recorded(&cluster, "unrelated");
            disk::FAIL_FINAL_STATE.set(true);
            timelines.flush();
            assert!(matches!(
                cluster.page(&query(Show::All)).keeping,
                Keeping::Failed { .. }
            ));
            assert_eq!(std::fs::read(&state).unwrap(), prior);
            assert!(std::fs::read_to_string(active.join("changes-000001.jsonl"))
                .unwrap()
                .contains("after"));
        }
        let restored = open();
        let cluster = restored.cluster("kind");
        cluster.seen_cluster("uid-b".into());
        let expected = vec!["unrelated".to_owned()];
        assert_eq!(
            placed(&cluster.page(&query(Show::All))),
            (vec![], expected.clone())
        );
        recorded(&cluster, "new-b");
        restored.flush();
        let again = open().cluster("kind");
        again.seen_cluster("uid-b".into());
        assert_eq!(
            placed(&again.page(&query(Show::All))),
            (vec!["new-b".into()], expected)
        );
    }
}

/// A missing or unreadable first state cannot make a row ownerless or fabricate watched time.
#[test]
fn a_row_can_vouch_for_itself_after_the_first_state_write_fails() {
    for broken in [false, true] {
        let root = tempfile::tempdir().unwrap();
        let open = || holder(Some(root.path().to_path_buf()), true).0;
        let dir = disk::dir_of(root.path(), "kind");
        {
            let first = open();
            let cluster = first.cluster("kind");
            cluster.seen_cluster("uid-a".into());
            cluster.spans(|spans, at| spans.begin(Source::Meta, at, Cover::default()));
            recorded(&cluster, "mine");
            disk::FAIL_FINAL_STATE.set(true);
            first.flush();
            assert!(!dir.join("state.json").exists());
        }
        if broken {
            std::fs::write(dir.join("state.json"), b"broken").unwrap();
        }
        let same = open().cluster("kind");
        same.seen_cluster("uid-a".into());
        let page = same.page(&query(Show::All));
        assert_eq!(placed(&page), (vec!["mine".into()], vec![]));
        assert_eq!(page.unreadable, usize::from(broken));
        assert!(page.spans.meta.is_empty());
        let other = open().cluster("kind");
        other.seen_cluster("uid-b".into());
        assert!(other.page(&query(Show::All)).rows.is_empty());
    }
}

/// Only the matching recording may inherit a UID read after the previous state was saved.
#[test]
fn a_late_uid_in_an_uncommitted_tail_does_not_adopt_a_neighbour() {
    let root = tempfile::tempdir().unwrap();
    let open = || holder(Some(root.path().to_path_buf()), true).0;
    {
        let first = open();
        let cluster = first.cluster("kind");
        cluster.not_identified("unavailable".into());
        recorded(&cluster, "other");
        first.client_replaced("kind");
        cluster.handed_over();
        cluster.not_identified("unavailable".into());
        recorded(&cluster, "before");
        first.flush();
        cluster.seen_cluster("uid-a".into());
        recorded(&cluster, "confirmed");
        disk::FAIL_FINAL_STATE.set(true);
        first.flush();
    }
    let restored = open().cluster("kind");
    restored.seen_cluster("uid-a".into());
    assert_eq!(
        placed(&restored.page(&query(Show::All))),
        (
            vec!["before".into(), "confirmed".into()],
            vec!["other".into()]
        )
    );
    let other = open().cluster("kind");
    other.seen_cluster("uid-b".into());
    assert_eq!(
        placed(&other.page(&query(Show::All))),
        (vec![], vec!["other".into()])
    );
}

/// A missing journal is empty. A journal we could not open has no usable size.
#[test]
fn a_failed_storage_count_is_not_reported_as_an_empty_journal() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("timeline");
    let timelines = holder(Some(path.clone()), true).0;
    let empty = timelines.kept().unwrap();
    assert_eq!((empty.bytes, empty.clusters), (0, 0));
    std::fs::write(&path, b"inaccessible").unwrap();
    assert!(timelines.kept().is_err());
}

/// A valid first directory must not hide a failure in a recovery directory or one of its entries.
#[test]
fn settings_never_shows_a_partial_recovery_size() {
    let root = tempfile::tempdir().unwrap();
    let timelines = holder(Some(root.path().to_path_buf()), true).0;
    let dir = disk::dir_of(root.path(), "kind");
    let cluster = timelines.cluster("kind");
    recorded(&cluster, "before");
    timelines.flush();
    let first = dir.join("changes-000001.jsonl");
    skip_entry(Some(&first));
    recorded(&cluster, "after");
    timelines.flush();
    skip_entry(None);
    let recovery = dir.join("recovered-000001");
    let tail = recovery.join("changes-000001.jsonl");
    assert!(tail.is_file());
    let full = timelines.kept().unwrap();
    for missing in [&dir, &first, &recovery, &tail] {
        skip_entry(Some(missing));
        let answer = timelines.kept();
        skip_entry(None);
        assert!(answer.is_err(), "omitted {missing:?}");
    }
    let again = timelines.kept().unwrap();
    assert_eq!(again.bytes, full.bytes);
    assert_eq!(again.clusters, 1);
    timelines.clear().unwrap();
    assert_eq!(timelines.kept().unwrap().bytes, 0);
}

/// A partial scan seals a set for new appends, but not for expiry of its verified neighbours.
#[test]
fn a_partial_set_expires_verified_segments_and_rechecks_the_missing_one_in_place() {
    let root = tempfile::tempdir().unwrap();
    let dir = root.path();
    let now = ClusterTimeline::now();
    let old = now - KEEP_FOR_MS - 60_000;
    let stamp = |path: &std::path::Path| {
        std::fs::File::options()
            .write(true)
            .open(path)
            .unwrap()
            .set_modified(
                std::time::UNIX_EPOCH + std::time::Duration::from_millis(old.try_into().unwrap()),
            )
            .unwrap();
    };
    let expired = dir.join("changes-000001.jsonl");
    let mut row = change("expired", old, "Deployment", None, "api");
    row.seq = 1;
    std::fs::write(
        &expired,
        format!("{}\n", serde_json::to_string(&row).unwrap()),
    )
    .unwrap();
    stamp(&expired);
    let broken = dir.join("changes-000002.jsonl");
    std::fs::write(&broken, b"{broken\n").unwrap();
    stamp(&broken);
    let hidden = dir.join("warnings-000001.jsonl");
    let mut warning = series_row(event("late", "Warning", 1, old));
    warning.seq = 3;
    std::fs::write(
        &hidden,
        format!("{}\n", serde_json::to_string(&warning).unwrap()),
    )
    .unwrap();
    stamp(&hidden);
    let current = event_segment(dir, old + 300_000);
    stamp(&current);
    let current_bytes = std::fs::read(&current).unwrap();
    skip_entry(Some(&hidden));
    let mut loaded = disk::load(dir, now);
    assert!(loaded.blocked.is_some());
    let tick = |journal: &mut disk::Journal| {
        disk::write(
            dir,
            &disk::Pending::default(),
            Some(&disk::State::default()),
            now,
            journal,
        )
        .unwrap()
    };
    tick(&mut loaded.journal);
    assert!(!expired.exists());
    assert!(hidden.exists());
    assert_eq!(std::fs::read(&broken).unwrap(), b"{broken\n");
    assert_eq!(std::fs::read(&current).unwrap(), current_bytes);
    skip_entry(None);
    tick(&mut loaded.journal);
    assert!(!hidden.exists());
    assert_eq!(std::fs::read(&broken).unwrap(), b"{broken\n");
    assert_eq!(std::fs::read(&current).unwrap(), current_bytes);
    assert_eq!(segment_ms(&current), old);
}

/// Old binaries could leave a row with no recording between two otherwise continuous witnesses.
#[test]
fn an_unlabelled_hole_between_owned_rows_stays_unplaced() {
    let root = tempfile::tempdir().unwrap();
    let open = || holder(Some(root.path().to_path_buf()), true).0;
    let dir = disk::dir_of(root.path(), "kind");
    let path = dir.join("changes-000001.jsonl");
    {
        let timelines = open();
        let cluster = timelines.cluster("kind");
        cluster.seen_cluster("uid-a".into());
        recorded(&cluster, "before");
        timelines.flush();
        for id in ["first", "unknown", "last"] {
            recorded(&cluster, id);
        }
        disk::FAIL_FINAL_STATE.set(true);
        timelines.flush();
    }
    let text = std::fs::read_to_string(&path).unwrap();
    let mut mixed = String::new();
    for line in text.lines() {
        let mut row: Value = serde_json::from_str(line).unwrap();
        if row["id"] == "unknown" {
            row.as_object_mut().unwrap().remove("origin");
        }
        mixed.push_str(&row.to_string());
        mixed.push('\n');
    }
    std::fs::write(&path, mixed).unwrap();
    let other = open().cluster("kind");
    other.seen_cluster("uid-b".into());
    assert_eq!(
        placed(&other.page(&query(Show::All))),
        (vec![], vec!["unknown".into()])
    );
}

/// A recovered file with an inherited future mtime must not stay pinned by an earlier failed read.
#[test]
fn a_repaired_file_is_rechecked_before_the_next_session() {
    let root = tempfile::tempdir().unwrap();
    let dir = root.path();
    let base = ClusterTimeline::now();
    let now = base + KEEP_FOR_MS + 86_400_000;
    let path = event_segment(dir, base);
    let mut good: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    good["recordedAt"] = json!(base);
    let replace = |data: &str| {
        std::fs::write(&path, data).unwrap();
        std::fs::File::options()
            .write(true)
            .open(&path)
            .unwrap()
            .set_modified(std::time::UNIX_EPOCH + std::time::Duration::from_secs(2_147_483_647))
            .unwrap();
    };
    replace("{broken\n");
    let mut partial = disk::load(dir, now);
    assert_eq!(partial.unreadable, 1);
    let tick = |journal: &mut disk::Journal| {
        disk::write(
            dir,
            &disk::Pending::default(),
            Some(&disk::State::default()),
            now,
            journal,
        )
        .unwrap();
    };
    tick(&mut partial.journal);
    assert_eq!(std::fs::read(&path).unwrap(), b"{broken\n");
    replace(&format!("{good}\n"));
    tick(&mut partial.journal);
    assert!(!path.exists());
}

/// Removing an expired segment also ends the lifetime of its temporary date.
#[test]
fn an_expired_segment_does_not_leave_its_deferred_date_behind() {
    let root = tempfile::tempdir().unwrap();
    let dir = root.path();
    let base = ClusterTimeline::now();
    let day = 86_400_000;
    let path = future_legacy_pair(dir, base);
    let sibling = dir.join("changes-000001.jsonl");
    std::fs::write(&sibling, b"").unwrap();
    skip_entry(Some(&sibling));
    let mut loaded = disk::load(dir, base + 6 * day);
    let dates = dir.join("recovered-times-v1");
    assert_eq!(std::fs::read_dir(&dates).unwrap().count(), 2);
    disk::write(
        dir,
        &disk::Pending::default(),
        Some(&disk::State::default()),
        base + 14 * day,
        &mut loaded.journal,
    )
    .unwrap();
    skip_entry(None);
    assert!(!path.exists());
    assert_eq!(std::fs::read_dir(&dates).unwrap().count(), 1);
}

/// A registered segment that cannot be measured cannot be treated as unrelated and free.
#[test]
fn a_segment_replaced_by_a_directory_is_not_silently_removed_from_the_size() {
    let root = tempfile::tempdir().unwrap();
    let timelines = holder(Some(root.path().to_path_buf()), true).0;
    let dir = disk::dir_of(root.path(), "kind");
    let cluster = timelines.cluster("kind");
    recorded(&cluster, "first");
    timelines.flush();
    let path = dir.join("changes-000001.jsonl");
    let aside = root.path().join("aside");
    let size = timelines.kept().unwrap().bytes;
    std::fs::rename(&path, &aside).unwrap();
    std::fs::create_dir(&path).unwrap();
    assert!(timelines.kept().is_err());
    std::fs::remove_dir(&path).unwrap();
    std::fs::rename(&aside, &path).unwrap();
    assert_eq!(timelines.kept().unwrap().bytes, size);
}

/// A hidden tail can contain a newer sequence than the last successful state write.
#[test]
fn a_bad_entry_keeps_the_other_segments_and_reserves_numbers_when_the_tail_returns() {
    let root = tempfile::tempdir().unwrap();
    let open = || holder(Some(root.path().to_path_buf()), true).0;
    let now = ClusterTimeline::now();
    let dir = disk::dir_of(root.path(), "kind");
    let hidden = dir.join("warnings-000001.jsonl");
    {
        let first = open();
        let cluster = first.cluster("kind");
        cluster.seen_cluster("uid-a".into());
        recorded(&cluster, "");
        first.flush();
    }
    let mut unseen = series_row(event("unplaced", "Warning", 1, now));
    unseen.seq = 2;
    crate::config::private_file::append(
        &hidden,
        format!("{}\n", serde_json::to_string(&unseen).unwrap()).as_bytes(),
    )
    .unwrap();
    let originals = [
        dir.join("state.json"),
        dir.join("changes-000001.jsonl"),
        hidden.clone(),
    ]
    .map(|path| (std::fs::read(&path).unwrap(), path));
    skip_entry(Some(&hidden));
    assert!(disk::write(
        &dir,
        &disk::Pending::default(),
        Some(&disk::State::default()),
        now,
        &mut disk::Journal::default()
    )
    .is_err());
    for id in ["", "again"] {
        let timelines = open();
        let cluster = timelines.cluster("kind");
        cluster.seen_cluster("uid-a".into());
        let page = cluster.page(&query(Show::All));
        assert_eq!(page.unreadable, 1);
        assert!(placed(&page).0.contains(&"c1".to_string()));
        if id == "again" {
            assert!(placed(&page).0.contains(&"c2".to_string()));
        }
        recorded(&cluster, id);
        timelines.flush();
        assert_eq!(cluster.page(&query(Show::All)).keeping, Keeping::Kept);
        for (bytes, path) in &originals {
            assert_eq!(std::fs::read(path).unwrap(), *bytes);
        }
        skip_entry(None);
        assert_eq!(timelines.kept().unwrap().clusters, 1);
        skip_entry(Some(&hidden));
    }
    skip_entry(None);
    for _ in 0..2 {
        let timelines = open();
        let cluster = timelines.cluster("kind");
        cluster.seen_cluster("uid-a".into());
        let page = cluster.page(&query(Show::All));
        assert_eq!(page.unreadable, 0);
        assert_eq!(
            placed(&page),
            (
                vec!["again".into(), "c1".into(), "c3".into()],
                vec!["unplaced".into()]
            )
        );
        let mut seq: Vec<_> = page.rows.iter().map(|row| row.seq).collect();
        seq.sort_unstable();
        assert_eq!(seq, [1, 2, 3, 4]);
        timelines.flush();
    }
}

/// A directory fault between loading and flushing must not drop the rows taken by that flush.
#[test]
fn an_entry_failure_at_flush_preserves_the_new_batch_across_restart() {
    let root = tempfile::tempdir().unwrap();
    let open = || holder(Some(root.path().to_path_buf()), true).0;
    let dir = disk::dir_of(root.path(), "kind");
    let timelines = open();
    let cluster = timelines.cluster("kind");
    cluster.seen_cluster("uid-a".into());
    recorded(&cluster, "before");
    timelines.flush();
    let first = dir.join("changes-000001.jsonl");
    let original = std::fs::read(&first).unwrap();
    skip_entry(Some(&first));
    recorded(&cluster, "during");
    timelines.flush();
    assert_eq!(std::fs::read(&first).unwrap(), original);
    skip_entry(None);
    recorded(&cluster, "after");
    timelines.flush();
    let restored = open().cluster("kind");
    restored.seen_cluster("uid-a".into());
    assert_eq!(
        placed(&restored.page(&query(Show::All))).0,
        ["after", "before", "during"]
    );
}

/// Old known rows cannot reappear when an isolated writer sees B, then A again.
#[test]
fn an_isolated_journal_remembers_a_uid_turn_and_never_saves_private_rows() {
    let root = tempfile::tempdir().unwrap();
    let open = || holder(Some(root.path().to_path_buf()), true).0;
    let now = ClusterTimeline::now();
    let dir = disk::dir_of(root.path(), "kind");
    {
        let timelines = open();
        let cluster = timelines.cluster("kind");
        cluster.not_identified("unavailable".into());
        recorded(&cluster, "unknown");
        timelines.client_replaced("kind");
        cluster.handed_over();
        cluster.seen_cluster("uid-a".into());
        recorded(&cluster, "old-a");
        cluster.event(event("hidden-a", "Warning", 1, now), now);
        timelines.flush();
    }
    skip_entry(Some(&dir.join("warnings-000001.jsonl")));
    {
        let timelines = open();
        let cluster = timelines.cluster("kind");
        cluster.seen_cluster("uid-b".into());
        recorded(&cluster, "old-b");
        timelines.flush();
        timelines.set_keep(false);
        recorded(&cluster, "off");
        timelines.flush();
        timelines.set_keep(true);
        timelines.client_replaced("kind");
        cluster.handed_over();
        cluster.seen_cluster("uid-a".into());
        recorded(&cluster, "new-a");
        timelines.flush();
    }
    skip_entry(None);
    for _ in 0..2 {
        let timelines = open();
        let cluster = timelines.cluster("kind");
        cluster.seen_cluster("uid-a".into());
        assert_eq!(
            placed(&cluster.page(&query(Show::All))),
            (vec!["new-a".into()], vec!["unknown".into()])
        );
        timelines.flush();
    }
}

/// Clear removes all sets and revokes an in-flight batch even if the primary set was unreadable.
#[test]
fn clearing_a_partly_read_journal_discards_its_isolated_rows_too() {
    let root = tempfile::tempdir().unwrap();
    let open = || holder(Some(root.path().to_path_buf()), true).0;
    let dir = disk::dir_of(root.path(), "kind");
    let first = open();
    recorded(&first.cluster("kind"), "before");
    first.flush();
    skip_entry(Some(&dir.join("changes-000001.jsonl")));
    let next = open();
    let cluster = next.cluster("kind");
    recorded(&cluster, "isolated");
    next.flush();
    assert!(disk::load(&dir, ClusterTimeline::now())
        .rows
        .iter()
        .any(|r| r.id == "isolated"));
    recorded(&cluster, "in-flight");
    let taken = Timelines::take(&cluster, true);
    next.clear().unwrap();
    next.write(&cluster, true, taken);
    skip_entry(None);
    recorded(&cluster, "after");
    next.flush();
    let page = open().cluster("kind").page(&query(Show::All));
    assert_eq!(page.rows.len(), 1);
    assert_eq!(page.rows[0].id, "after");
    assert_eq!(page.unreadable, 0);
    assert_eq!(page.keeping, Keeping::Kept);
}

/// A bad file in one class cannot hide good changes or grant access through a foreign link.
#[cfg(unix)]
#[test]
fn a_segment_link_does_not_hide_other_classes_or_receive_their_writes() {
    let root = tempfile::tempdir().unwrap();
    let open = || holder(Some(root.path().to_path_buf()), true).0;
    let dir = disk::dir_of(root.path(), "kind");
    let first = open();
    recorded(&first.cluster("kind"), "before");
    first.flush();
    let outside = root.path().join("outside");
    std::fs::write(&outside, b"private outside data\n").unwrap();
    let stamp = segment_ms(&outside);
    let link = dir.join("warnings-000001.jsonl");
    std::os::unix::fs::symlink(&outside, &link).unwrap();
    let next = open();
    let cluster = next.cluster("kind");
    let page = cluster.page(&query(Show::All));
    assert_eq!(page.unreadable, 1);
    assert_eq!(page.rows.len(), 1);
    assert_eq!(page.rows[0].id, "before");
    cluster.event(
        event("new", "Warning", 1, ClusterTimeline::now()),
        ClusterTimeline::now(),
    );
    next.flush();
    assert_eq!(std::fs::read(&outside).unwrap(), b"private outside data\n");
    assert_eq!(segment_ms(&outside), stamp);
    assert!(link.is_symlink());
    std::fs::remove_file(&link).unwrap();
    let restored = open().cluster("kind");
    assert_eq!(restored.page(&query(Show::All)).rows.len(), 2);
}

/// Sealing the primary journal must not grant an extra set of segments to a busy class.
#[test]
fn the_class_bound_applies_to_the_combined_recovered_journal() {
    let root = tempfile::tempdir().unwrap();
    let open = || holder(Some(root.path().to_path_buf()), true).0;
    let dir = disk::dir_of(root.path(), "kind");
    let now = ClusterTimeline::now();
    for n in 1..=4 {
        let mut row = series_row(event(&format!("old-{n}"), "Warning", 1, now));
        row.seq = n;
        crate::config::private_file::dir(&dir).unwrap();
        crate::config::private_file::write(
            &dir.join(format!("warnings-{n:06}.jsonl")),
            format!("{}\n", serde_json::to_string(&row).unwrap()).as_bytes(),
        )
        .unwrap();
    }
    let hidden = dir.join("changes-000001.jsonl");
    std::fs::write(&hidden, b"").unwrap();
    skip_entry(Some(&hidden));
    let isolated = open();
    isolated
        .cluster("kind")
        .event(event("new", "Warning", 1, now), now);
    isolated.flush();
    assert!(!dir.join("warnings-000001.jsonl").exists());
    skip_entry(None);
    let repaired = open();
    let cluster = repaired.cluster("kind");
    recorded(&cluster, "tick");
    repaired.flush();
    let loaded = disk::load(&dir, now);
    assert!(loaded.let_go.warnings.is_some());
    let mut ids: Vec<_> = loaded
        .rows
        .iter()
        .filter(|row| matches!(row.what, RowSays::Event { .. }))
        .map(|row| row.id.as_str())
        .collect();
    ids.sort_unstable();
    assert_eq!(ids, ["new", "old-2", "old-3", "old-4"]);
}

/// Appending another event used to change the only local time available for a legacy row.
#[test]
fn appending_to_a_legacy_future_segment_cannot_renew_its_deadline() {
    let dir = tempfile::tempdir().unwrap();
    let now = ClusterTimeline::now();
    let older = event_segment(dir.path(), LAST_SECOND_OF_9999);
    let local = now - KEEP_FOR_MS + 60_000;
    std::fs::File::options()
        .write(true)
        .open(&older)
        .unwrap()
        .set_modified(
            std::time::UNIX_EPOCH + std::time::Duration::from_millis(local.try_into().unwrap()),
        )
        .unwrap();
    let mut loaded = disk::load(dir.path(), now);
    assert_eq!(loaded.rows.len(), 1);
    let mut fresh = series_row(event("fresh", "Normal", 1, now));
    fresh.seq = 2;
    disk::write(
        dir.path(),
        &disk::Pending {
            rows: vec![fresh],
            ..Default::default()
        },
        Some(&disk::State::default()),
        now,
        &mut loaded.journal,
    )
    .unwrap();
    let restored = disk::load(dir.path(), now + 3_600_000);
    assert_eq!(
        restored
            .rows
            .iter()
            .map(|row| row.id.as_str())
            .collect::<Vec<_>>(),
        ["fresh"]
    );
}

/// A file can round down even a modest lead. The reader keeps the event and restores local time.
#[test]
fn a_clipped_clock_within_the_allowance_keeps_the_original_file_time() {
    let dir = tempfile::tempdir().unwrap();
    let now = ClusterTimeline::now();
    let path = event_segment(dir.path(), now + 600_000);
    set_segment_ms(&path, now);
    let before = segment_ms(&path);
    disk::SET_TIME_AS.set(Some(Ok(
        std::time::UNIX_EPOCH + std::time::Duration::from_secs(10)
    )));
    let loaded = disk::load(dir.path(), now);
    assert!(loaded.blocked.is_none());
    assert_eq!(loaded.rows.len(), 1);
    assert_eq!(loaded.rows[0].at, now + 600_000);
    assert_eq!(segment_ms(&path), before);
}

/// A future row may be absent from the returned rows while its number still exists on disk.
#[test]
fn an_expired_skewed_row_keeps_its_number_reserved() {
    let root = tempfile::tempdir().unwrap();
    let dir = disk::dir_of(root.path(), "kind");
    let now = ClusterTimeline::now();
    let old = now - KEEP_FOR_MS - 3_600_000;
    let mut far = series_row(event("old", "Normal", 1, LAST_SECOND_OF_9999));
    far.seq = 41;
    disk::write(
        &dir,
        &disk::Pending {
            rows: vec![far],
            ..Default::default()
        },
        Some(&disk::State::default()),
        old,
        &mut disk::Journal::default(),
    )
    .unwrap();
    let timelines = holder(Some(root.path().to_path_buf()), true).0;
    let cluster = timelines.cluster("kind");
    assert!(cluster.page(&query(Show::All)).rows.is_empty());
    recorded(&cluster, "after");
    let page = cluster.page(&query(Show::All));
    assert_eq!(page.rows[0].seq, 42);
    assert_eq!(page.rows[0].id, "after");
}

/// A turn already committed in the first set must not discard the new cluster a second time.
#[test]
fn an_earlier_uid_turn_never_retires_the_cluster_recorded_after_it() {
    let root = tempfile::tempdir().unwrap();
    let open = || holder(Some(root.path().to_path_buf()), true).0;
    let dir = disk::dir_of(root.path(), "kind");
    let timelines = open();
    let cluster = timelines.cluster("kind");
    cluster.seen_cluster("uid-a".into());
    recorded(&cluster, "old-a");
    timelines.flush();
    timelines.client_replaced("kind");
    cluster.handed_over();
    cluster.seen_cluster("uid-b".into());
    recorded(&cluster, "same-b");
    timelines.flush();
    skip_entry(Some(&dir.join("changes-000001.jsonl")));
    recorded(&cluster, "new-b");
    timelines.flush();
    skip_entry(None);
    let restored = open().cluster("kind");
    restored.seen_cluster("uid-b".into());
    assert_eq!(
        placed(&restored.page(&query(Show::All))),
        (vec!["new-b".into(), "same-b".into()], vec![])
    );
}

/// An isolated writer starts with the range already seen before its first flush.
#[test]
fn the_first_recovery_flush_preserves_the_observed_interval() {
    let root = tempfile::tempdir().unwrap();
    let open = || holder(Some(root.path().to_path_buf()), true).0;
    let dir = disk::dir_of(root.path(), "kind");
    let first = open();
    recorded(&first.cluster("kind"), "old");
    first.flush();
    skip_entry(Some(&dir.join("changes-000001.jsonl")));
    let next = open();
    let cluster = next.cluster("kind");
    cluster.seen_cluster("uid-a".into());
    let start = cluster.spans(|spans, at| {
        spans.begin(Source::Followed, at, Cover::default());
        at
    });
    recorded(&cluster, "new");
    std::thread::sleep(std::time::Duration::from_millis(5));
    cluster.spans(SpanSets::heartbeat);
    next.flush();
    skip_entry(None);
    for _ in 0..2 {
        let timelines = open();
        let cluster = timelines.cluster("kind");
        cluster.seen_cluster("uid-a".into());
        let page = cluster.page(&query(Show::All));
        assert_eq!(page.spans.followed.len(), 1);
        assert_eq!(page.spans.followed[0].from, start);
        assert!(page.spans.followed[0].seen_at > start);
        timelines.flush();
    }
}

/// Switching off must drop earlier identified rows without saving anything recorded while off.
#[test]
fn a_turn_while_off_never_copies_session_rows_to_the_recovered_set() {
    let root = tempfile::tempdir().unwrap();
    let open = || holder(Some(root.path().to_path_buf()), true).0;
    let dir = disk::dir_of(root.path(), "kind");
    let first = open();
    let cluster = first.cluster("kind");
    cluster.seen_cluster("uid-a".into());
    recorded(&cluster, "old");
    first.flush();
    skip_entry(Some(&dir.join("changes-000001.jsonl")));
    let second = open();
    let cluster = second.cluster("kind");
    cluster.seen_cluster("uid-a".into());
    recorded(&cluster, "also-old");
    second.flush();
    second.set_keep(false);
    second.client_replaced("kind");
    cluster.handed_over();
    cluster.seen_cluster("uid-b".into());
    recorded(&cluster, "private");
    second.flush();
    assert_eq!(cluster.page(&query(Show::All)).keeping, Keeping::Off);
    skip_entry(None);
    let restored = open().cluster("kind");
    restored.seen_cluster("uid-a".into());
    let page = restored.page(&query(Show::All));
    assert_eq!(page.unreadable, 0);
    assert!(page.rows.is_empty(), "{:?}", page.rows);
}

/// An unreadable second set must not hide the first or reuse its own sequence numbers.
#[test]
fn a_second_isolated_set_recovers_independently_and_in_order() {
    let root = tempfile::tempdir().unwrap();
    let open = || holder(Some(root.path().to_path_buf()), true).0;
    let dir = disk::dir_of(root.path(), "kind");
    let first = open();
    let cluster = first.cluster("kind");
    cluster.seen_cluster("uid-a".into());
    recorded(&cluster, "");
    first.flush();
    for hidden in [
        dir.join("changes-000001.jsonl"),
        dir.join("recovered-000001/changes-000001.jsonl"),
    ] {
        skip_entry(Some(&hidden));
        let next = open();
        let cluster = next.cluster("kind");
        cluster.seen_cluster("uid-a".into());
        recorded(&cluster, "");
        next.flush();
        assert_eq!(cluster.page(&query(Show::All)).keeping, Keeping::Kept);
    }
    skip_entry(None);
    for _ in 0..2 {
        let restored = open();
        let cluster = restored.cluster("kind");
        cluster.seen_cluster("uid-a".into());
        let page = cluster.page(&query(Show::All));
        assert_eq!(page.unreadable, 0);
        assert_eq!(placed(&page).0, ["c1", "c2", "c3"]);
        assert_eq!(page.newest, 3);
        restored.flush();
    }
    assert!(!dir.join("recovered-000003").exists());
}

/// A pre-existing folder with the expected name need not be one of our recovery sets.
#[test]
fn an_unmarked_recovery_folder_is_never_read_or_written_and_cannot_hide_a_later_set() {
    let root = tempfile::tempdir().unwrap();
    let open = || holder(Some(root.path().to_path_buf()), true).0;
    let dir = disk::dir_of(root.path(), "kind");
    let other = dir.join("recovered-000001");
    std::fs::create_dir_all(&other).unwrap();
    let foreign = event_segment(&other, ClusterTimeline::now());
    let saved = std::fs::read(&foreign).unwrap();
    let first = open();
    let cluster = first.cluster("kind");
    let page = cluster.page(&query(Show::All));
    assert!(
        page.rows.is_empty(),
        "a lookalike's rows must never reach the page"
    );
    assert_eq!(page.unreadable, 1);
    cluster.seen_cluster("uid-a".into());
    recorded(&cluster, "own");
    first.flush();
    assert_eq!(std::fs::read(&foreign).unwrap(), saved);
    assert_eq!(std::fs::read_dir(&other).unwrap().count(), 1);
    std::fs::rename(&other, root.path().join("aside")).unwrap();
    let restored = open().cluster("kind");
    restored.seen_cluster("uid-a".into());
    let page = restored.page(&query(Show::All));
    assert_eq!(page.unreadable, 0);
    assert_eq!(placed(&page).0, ["own"]);
}

/// A link masking one set must not prevent recovery of a later healthy set or touch the link's target.
#[cfg(unix)]
#[test]
fn a_link_at_a_recovery_path_cannot_capture_or_block_new_rows() {
    let root = tempfile::tempdir().unwrap();
    let open = || holder(Some(root.path().to_path_buf()), true).0;
    let dir = disk::dir_of(root.path(), "kind");
    let outside = root.path().join("private");
    let link = dir.join("recovered-000001");
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::create_dir_all(&outside).unwrap();
    std::os::unix::fs::symlink(&outside, &link).unwrap();
    let timelines = open();
    let cluster = timelines.cluster("kind");
    recorded(&cluster, "safe");
    timelines.flush();
    assert_eq!(std::fs::read_dir(&outside).unwrap().count(), 0);
    assert!(link.is_symlink());
    assert_eq!(cluster.page(&query(Show::All)).keeping, Keeping::Kept);
    let next = open();
    let page = next.cluster("kind").page(&query(Show::All));
    assert_eq!(page.unreadable, 1);
    assert_eq!(page.rows[0].id, "safe");
    let bytes = next.kept().unwrap().bytes;
    std::fs::remove_file(&link).unwrap();
    let restored = open();
    assert_eq!(restored.kept().unwrap().bytes, bytes);
    let cluster = restored.cluster("kind");
    assert_eq!(cluster.page(&query(Show::All)).rows[0].id, "safe");
    recorded(&cluster, "more");
    restored.flush();
    let page = open().cluster("kind").page(&query(Show::All));
    assert_eq!(page.rows.len(), 2);
    assert_eq!(page.unreadable, 0);
}

/// The creation date of a legacy segment tells when it started, not when it was last appended to.
#[test]
fn an_old_file_with_future_mtime_keeps_todays_legacy_event_only_for_its_week() {
    let dir = tempfile::tempdir().unwrap();
    let now = ClusterTimeline::now() + KEEP_FOR_MS + 86_400_000;
    let path = event_segment(dir.path(), LAST_SECOND_OF_9999);
    let mut fresh = series_row(event("today", "Normal", 1, now));
    fresh.seq = 2;
    crate::config::private_file::append(
        &path,
        format!("{}\n", serde_json::to_string(&fresh).unwrap()).as_bytes(),
    )
    .unwrap();
    std::fs::File::options()
        .write(true)
        .open(&path)
        .unwrap()
        .set_modified(std::time::UNIX_EPOCH + std::time::Duration::from_secs(2_147_483_647))
        .unwrap();
    let initial: Vec<Value> = std::fs::read_to_string(&path)
        .unwrap()
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    let mut repaired = None;
    for at in [now, now + KEEP_FOR_MS / 2, now + KEEP_FOR_MS] {
        let mut loaded = disk::load(dir.path(), at);
        assert!(loaded.blocked.is_none());
        assert_eq!(loaded.unreadable, 0);
        assert_eq!(loaded.rows, [fresh.clone()]);
        assert_eq!(segment_ms(&path), now, "the rollback reader only has mtime");
        disk::write(
            dir.path(),
            &disk::Pending::default(),
            Some(&disk::State::default()),
            at,
            &mut loaded.journal,
        )
        .unwrap();
        let text = std::fs::read_to_string(&path).unwrap();
        if let Some(previous) = &repaired {
            assert_eq!(previous, &text);
        } else {
            let rows: Vec<Value> = text
                .lines()
                .map(|line| {
                    let mut row: Value = serde_json::from_str(line).unwrap();
                    let stamp = row.as_object_mut().unwrap().remove("recordedAt").unwrap();
                    assert!(stamp.as_i64().is_some_and(|at| at <= now));
                    row
                })
                .collect();
            assert_eq!(rows, initial);
            repaired = Some(text);
        }
    }
    let later = now + KEEP_FOR_MS + 3_600_000;
    let mut expired = disk::load(dir.path(), later);
    assert!(expired.rows.is_empty());
    disk::write(
        dir.path(),
        &disk::Pending::default(),
        Some(&disk::State::default()),
        later,
        &mut expired.journal,
    )
    .unwrap();
    assert!(!path.exists());
}

/// The first flush need not coincide with a heartbeat. The next one confirms time on both sides.
#[test]
fn a_split_after_the_last_heartbeat_keeps_the_whole_observed_interval() {
    let root = tempfile::tempdir().unwrap();
    let open = || holder(Some(root.path().to_path_buf()), true).0;
    let dir = disk::dir_of(root.path(), "kind");
    let timelines = open();
    let cluster = timelines.cluster("kind");
    cluster.seen_cluster("uid-a".into());
    let start = cluster.spans(|spans, at| {
        spans.begin(Source::Followed, at, Cover::default());
        spans.begin(Source::Meta, at, Cover::default());
        at
    });
    std::thread::sleep(std::time::Duration::from_millis(5));
    recorded(&cluster, "before");
    timelines.flush();
    skip_entry(Some(&dir.join("changes-000001.jsonl")));
    std::thread::sleep(std::time::Duration::from_millis(5));
    let end = cluster.spans(|spans, at| {
        spans.heartbeat(at);
        at
    });
    timelines.flush();
    skip_entry(None);
    for _ in 0..2 {
        let restored = open();
        let cluster = restored.cluster("kind");
        cluster.seen_cluster("uid-a".into());
        let page = cluster.page(&query(Show::All));
        for spans in [page.spans.followed, page.spans.meta] {
            assert_eq!(spans.len(), 1, "{spans:?}");
            assert_eq!(
                (spans[0].from, spans[0].seen_at, spans[0].to),
                (start, end, Some(end))
            );
        }
        restored.flush();
    }
}

/// A later UID confirms only this connection's earlier part, including a split with no newer row.
#[test]
fn a_late_confirmation_survives_a_split_without_adopting_an_unrelated_session() {
    for with_tail in [true, false] {
        let root = tempfile::tempdir().unwrap();
        let open = || holder(Some(root.path().to_path_buf()), true).0;
        let dir = disk::dir_of(root.path(), "kind");
        let timelines = open();
        let cluster = timelines.cluster("kind");
        cluster.not_identified("unavailable".into());
        recorded(&cluster, "other");
        timelines.client_replaced("kind");
        cluster.handed_over();
        cluster.not_identified("unavailable".into());
        recorded(&cluster, "x");
        timelines.flush();
        cluster.seen_cluster("uid-a".into());
        if with_tail {
            recorded(&cluster, "y");
        }
        skip_entry(Some(&dir.join("changes-000001.jsonl")));
        timelines.flush();
        let expected: Vec<String> = if with_tail {
            vec!["x".into(), "y".into()]
        } else {
            vec!["x".into()]
        };
        assert_eq!(
            placed(&cluster.page(&query(Show::All))),
            (expected.clone(), vec!["other".into()])
        );
        skip_entry(None);
        for _ in 0..2 {
            let restored = open();
            let cluster = restored.cluster("kind");
            cluster.seen_cluster("uid-a".into());
            assert_eq!(
                placed(&cluster.page(&query(Show::All))),
                (expected.clone(), vec!["other".into()])
            );
            restored.flush();
        }
        let restored = open();
        let cluster = restored.cluster("kind");
        cluster.seen_cluster("uid-b".into());
        assert_eq!(
            placed(&cluster.page(&query(Show::All))),
            (vec![], vec!["other".into()])
        );
        restored.flush();
        assert!(!disk::load(&dir, ClusterTimeline::now())
            .rows
            .iter()
            .any(|r| r.id == "x"));
    }
}

/// A cleared cluster must not leave the old connection drawn as watched and quiet.
#[test]
fn removing_another_cluster_while_off_also_retires_its_observations() {
    for isolated in [false, true] {
        let root = tempfile::tempdir().unwrap();
        let open = || holder(Some(root.path().to_path_buf()), true).0;
        let dir = disk::dir_of(root.path(), "kind");
        if isolated {
            let first = open();
            let cluster = first.cluster("kind");
            cluster.seen_cluster("uid-a".into());
            recorded(&cluster, "old-a");
            first.flush();
            skip_entry(Some(&dir.join("changes-000001.jsonl")));
        }
        let timeline = open();
        let cluster = timeline.cluster("kind");
        cluster.seen_cluster("uid-a".into());
        cluster.spans(|spans, at| {
            spans.begin(Source::Followed, at, Cover::default());
            spans.begin(Source::Meta, at, Cover::default());
        });
        recorded(&cluster, "also-old");
        std::thread::sleep(std::time::Duration::from_millis(5));
        cluster.spans(SpanSets::heartbeat);
        timeline.flush();
        timeline.set_keep(false);
        timeline.client_replaced("kind");
        cluster.handed_over();
        cluster.seen_cluster("private-uid-b".into());
        cluster.spans(|spans, at| spans.begin(Source::Meta, at, Cover::default()));
        recorded(&cluster, "private-row");
        timeline.flush();
        skip_entry(None);
        let state_path = if isolated {
            dir.join("recovered-000001/state.json")
        } else {
            dir.join("state.json")
        };
        let raw = std::fs::read_to_string(&state_path).unwrap();
        assert!(!raw.contains("private-uid-b"));
        assert!(!raw.contains("private-row"));
        for _ in 0..2 {
            let restored = open();
            let cluster = restored.cluster("kind");
            cluster.seen_cluster("uid-a".into());
            let page = cluster.page(&query(Show::All));
            assert!(page.rows.is_empty());
            assert!(
                page.spans.followed.is_empty(),
                "isolated={isolated}: {:?}",
                page.spans
            );
            assert!(page.spans.meta.is_empty());
            assert_eq!(page.unreadable, 0);
            restored.flush();
        }
        assert!(!raw.contains("uid-a"), "{raw}");
    }
}

/// X was confirmed in the new set. Switching owners before the old file returns revokes X too.
#[test]
fn the_earlier_part_cannot_return_as_unplaced_after_its_confirmation_was_revoked() {
    let root = tempfile::tempdir().unwrap();
    let open = || holder(Some(root.path().to_path_buf()), true).0;
    let dir = disk::dir_of(root.path(), "kind");
    let timelines = open();
    let cluster = timelines.cluster("kind");
    cluster.not_identified("unavailable".into());
    recorded(&cluster, "unrelated");
    timelines.client_replaced("kind");
    cluster.handed_over();
    cluster.not_identified("unavailable".into());
    recorded(&cluster, "old-x");
    timelines.flush();
    skip_entry(Some(&dir.join("changes-000001.jsonl")));
    cluster.seen_cluster("uid-a".into());
    recorded(&cluster, "old-y");
    timelines.flush();
    timelines.client_replaced("kind");
    cluster.handed_over();
    cluster.seen_cluster("uid-b".into());
    recorded(&cluster, "new-b");
    timelines.flush();
    skip_entry(None);
    for _ in 0..2 {
        let restored = open();
        let cluster = restored.cluster("kind");
        cluster.seen_cluster("uid-b".into());
        let page = cluster.page(&query(Show::All));
        assert_eq!(
            placed(&page),
            (vec!["new-b".into()], vec!["unrelated".into()])
        );
        restored.flush();
    }
}

/// Restoring the beginning of a continuous watch must not fill a real interruption.
#[test]
fn an_actual_interruption_survives_a_split_and_two_reopens() {
    let root = tempfile::tempdir().unwrap();
    let open = || holder(Some(root.path().to_path_buf()), true).0;
    let dir = disk::dir_of(root.path(), "kind");
    let timelines = open();
    let cluster = timelines.cluster("kind");
    cluster.seen_cluster("uid-a".into());
    cluster.spans(|spans, at| spans.begin(Source::Followed, at, Cover::default()));
    recorded(&cluster, "before");
    let stop = cluster.spans(|spans, at| {
        spans.end(Source::Followed, at);
        at
    });
    timelines.flush();
    skip_entry(Some(&dir.join("changes-000001.jsonl")));
    std::thread::sleep(std::time::Duration::from_millis(5));
    let resume = cluster.spans(|spans, at| {
        spans.begin(Source::Followed, at, Cover::default());
        at
    });
    recorded(&cluster, "after");
    std::thread::sleep(std::time::Duration::from_millis(5));
    cluster.spans(SpanSets::heartbeat);
    timelines.flush();
    skip_entry(None);
    for _ in 0..2 {
        let restored = open();
        let cluster = restored.cluster("kind");
        cluster.seen_cluster("uid-a".into());
        let spans = cluster.page(&query(Show::All)).spans.followed;
        assert_eq!(spans.len(), 2, "{spans:?}");
        assert_eq!(spans[0].to, Some(stop));
        assert_eq!(spans[1].from, resume);
        assert!(stop < resume);
        restored.flush();
    }
}

/// Revocation and confirmation can both happen between writer ticks.
#[test]
fn an_unflushed_uid_confirmation_is_still_revoked_while_the_file_is_hidden() {
    for (keep, fail) in [(true, false), (false, false), (true, true)] {
        let root = tempfile::tempdir().unwrap();
        let open = || holder(Some(root.path().to_path_buf()), true).0;
        let dir = disk::dir_of(root.path(), "kind");
        let timelines = open();
        let cluster = timelines.cluster("kind");
        cluster.not_identified("unavailable".into());
        recorded(&cluster, "unrelated");
        timelines.client_replaced("kind");
        cluster.handed_over();
        cluster.not_identified("unavailable".into());
        recorded(&cluster, "x");
        timelines.flush();
        skip_entry(Some(&dir.join("changes-000001.jsonl")));
        cluster.seen_cluster("uid-a".into());
        recorded(&cluster, "y");
        if !keep {
            timelines.set_keep(false);
        }
        timelines.client_replaced("kind");
        cluster.handed_over();
        cluster.seen_cluster("uid-b".into());
        recorded(&cluster, "new-b");
        disk::FAIL_FINAL_STATE.set(fail);
        timelines.flush();
        if fail {
            assert!(matches!(
                cluster.page(&query(Show::All)).keeping,
                Keeping::Failed { .. }
            ));
        }
        skip_entry(None);
        for _ in 0..2 {
            let restored = open();
            let cluster = restored.cluster("kind");
            cluster.seen_cluster("uid-b".into());
            let expected: Vec<String> = if keep { vec!["new-b".into()] } else { vec![] };
            assert_eq!(
                placed(&cluster.page(&query(Show::All))),
                (expected, vec!["unrelated".into()])
            );
            restored.flush();
        }
    }
}

/// A later split must carry a confirmation recovered from another class even when that file vanishes.
#[test]
fn an_older_recovered_confirmation_is_still_revocable_after_a_second_split() {
    for fail in [false, true] {
        let root = tempfile::tempdir().unwrap();
        let open = || holder(Some(root.path().to_path_buf()), true).0;
        let dir = disk::dir_of(root.path(), "kind");
        {
            let timelines = open();
            let cluster = timelines.cluster("kind");
            cluster.not_identified("unavailable".into());
            recorded(&cluster, "unrelated");
            timelines.client_replaced("kind");
            cluster.handed_over();
            cluster.not_identified("unavailable".into());
            recorded(&cluster, "before");
            timelines.flush();
            cluster.seen_cluster("uid-a".into());
            let now = ClusterTimeline::now();
            cluster.event(event("proof", "Warning", 1, now), now);
            disk::FAIL_FINAL_STATE.set(true);
            timelines.flush();
        }
        std::thread::sleep(std::time::Duration::from_millis(5));
        {
            let same = open();
            let cluster = same.cluster("kind");
            cluster.seen_cluster("uid-a".into());
            assert_eq!(
                placed(&cluster.page(&query(Show::All))),
                (
                    vec!["before".into(), "proof".into()],
                    vec!["unrelated".into()]
                )
            );
            skip_entry(Some(&dir.join("warnings-000001.jsonl")));
            disk::FAIL_FINAL_STATE.set(fail);
            same.flush();
        }
        let other = open();
        let cluster = other.cluster("kind");
        cluster.seen_cluster("uid-b".into());
        recorded(&cluster, "new-b");
        other.flush();
        skip_entry(None);
        let fresh = open().cluster("kind");
        fresh.seen_cluster("uid-b".into());
        assert_eq!(
            placed(&fresh.page(&query(Show::All))),
            (vec!["new-b".into()], vec!["unrelated".into()]),
            "failed checkpoint={fail}"
        );
    }
}

/// A missing current UID cannot withdraw a recovered row's confirmed owner.
#[test]
fn an_unknown_identity_does_not_discard_a_recovered_owner_during_a_split() {
    recover_before_identification(false);
}

/// A stale state may still name A while its surviving rows belong to B.
#[test]
fn a_stale_identity_does_not_discard_a_recovered_owner_during_a_split() {
    recover_before_identification(true);
}

fn recover_before_identification(stale: bool) {
    for uid in ["uid-b", "uid-c"] {
        for keep in [true, false] {
            let root = tempfile::tempdir().unwrap();
            let open = || holder(Some(root.path().to_path_buf()), true).0;
            let dir = disk::dir_of(root.path(), "kind");
            {
                let first = open();
                let cluster = first.cluster("kind");
                if stale {
                    cluster.seen_cluster("uid-a".into());
                    recorded(&cluster, "old-a");
                    first.flush();
                }
                cluster.seen_cluster("uid-b".into());
                recorded(&cluster, "mine-b");
                disk::FAIL_FINAL_STATE.set(true);
                first.flush();
            }
            {
                let unsettled = open();
                let cluster = unsettled.cluster("kind");
                cluster.not_identified("unavailable".into());
                assert_eq!(
                    placed(&cluster.page(&query(Show::All))),
                    (vec![], vec!["mine-b".into()])
                );
                skip_entry(Some(&dir.join("changes-000001.jsonl")));
                unsettled.flush();
                skip_entry(None);
            }
            let expected: Vec<String> = if uid == "uid-b" {
                vec!["mine-b".into()]
            } else {
                vec![]
            };
            for _ in 0..2 {
                let current = open();
                current.set_keep(keep);
                let cluster = current.cluster("kind");
                cluster.seen_cluster(uid.into());
                assert_eq!(
                    placed(&cluster.page(&query(Show::All))),
                    (expected.clone(), vec![]),
                    "uid={uid}, keep={keep}, stale={stale}"
                );
                current.flush();
            }
        }
    }
}

/// A failed checkpoint must retry without waiting for a row that may never arrive.
#[test]
fn an_unwritten_confirmation_retries_even_while_nothing_is_recorded() {
    retry_confirmation(false);
}

/// A newly appended row cannot be the only trace of a retried confirmation.
#[test]
fn an_unwritten_confirmation_is_durable_before_the_next_append() {
    retry_confirmation(true);
}

fn retry_confirmation(with_row: bool) {
    let root = tempfile::tempdir().unwrap();
    let open = || holder(Some(root.path().to_path_buf()), true).0;
    let dir = disk::dir_of(root.path(), "kind");
    {
        let first = open();
        let cluster = first.cluster("kind");
        cluster.not_identified("unavailable".into());
        recorded(&cluster, "unknown");
        first.flush();
        cluster.seen_cluster("uid-a".into());
        let now = ClusterTimeline::now();
        cluster.event(event("proof", "Warning", 1, now), now);
        disk::FAIL_FINAL_STATE.set(true);
        first.flush();
    }
    {
        let same = open();
        let cluster = same.cluster("kind");
        cluster.seen_cluster("uid-a".into());
        skip_entry(Some(&dir.join("warnings-000001.jsonl")));
        disk::FAIL_CHECKPOINT.set(true);
        same.flush();
        assert!(matches!(
            cluster.page(&query(Show::All)).keeping,
            Keeping::Failed { .. }
        ));
        if with_row {
            recorded(&cluster, "another-a");
            disk::FAIL_FINAL_STATE.set(true);
        }
        same.flush();
        if !with_row {
            assert_eq!(cluster.page(&query(Show::All)).keeping, Keeping::Kept);
        }
    }
    let next = open();
    let cluster = next.cluster("kind");
    cluster.seen_cluster("uid-b".into());
    let remaining = cluster.page(&query(Show::All));
    skip_entry(None);
    assert!(remaining.rows.is_empty(), "{:?}", placed(&remaining));
}

/// A real turn to B cannot leave A's identity beside an appended B row, even across a second split.
#[test]
fn a_hidden_new_owner_survives_the_next_identification_even_without_a_final_state() {
    for mode in ["on", "off-then-on", "first", "unknown"] {
        let root = tempfile::tempdir().unwrap();
        let open = || holder(Some(root.path().to_path_buf()), true).0;
        let dir = disk::dir_of(root.path(), "kind");
        {
            let timelines = open();
            let cluster = timelines.cluster("kind");
            if mode != "first" {
                if mode == "unknown" {
                    cluster.not_identified("unavailable".into());
                } else {
                    cluster.seen_cluster("uid-a".into());
                }
                recorded(&cluster, "before");
                timelines.flush();
                timelines.client_replaced("kind");
                cluster.handed_over();
            }
            if mode == "off-then-on" {
                timelines.set_keep(false);
            }
            cluster.seen_cluster("uid-b".into());
            if mode == "off-then-on" {
                recorded(&cluster, "private-b");
                timelines.flush();
                assert!(!std::fs::read_to_string(dir.join("state.json"))
                    .unwrap()
                    .contains("uid-b"));
                timelines.set_keep(true);
            }
            recorded(&cluster, "mine-b");
            disk::FAIL_FINAL_STATE.set(true);
            timelines.flush();
            assert!(matches!(
                cluster.page(&query(Show::All)).keeping,
                Keeping::Failed { .. }
            ));
        }
        skip_entry(Some(&dir.join("changes-000001.jsonl")));
        {
            let same = open();
            let cluster = same.cluster("kind");
            cluster.seen_cluster("uid-b".into());
            recorded(&cluster, "new-b");
            same.flush();
        }
        skip_entry(None);
        for _ in 0..2 {
            let same = open();
            let cluster = same.cluster("kind");
            cluster.seen_cluster("uid-b".into());
            let unknown = if mode == "unknown" {
                vec!["before".into()]
            } else {
                vec![]
            };
            assert_eq!(
                placed(&cluster.page(&query(Show::All))),
                (vec!["mine-b".into(), "new-b".into()], unknown),
                "{mode}"
            );
            same.flush();
        }
    }
}

/// A failed checkpoint precedes every append. Retry that packet exactly once unless the user revokes it.
#[test]
fn the_unappended_packet_survives_a_checkpoint_failure_until_it_is_revoked() {
    for action in ["retry", "switch", "clear", "off", "toggle"] {
        let root = tempfile::tempdir().unwrap();
        let open = || holder(Some(root.path().to_path_buf()), true).0;
        let dir = disk::dir_of(root.path(), "kind");
        let timelines = open();
        let cluster = timelines.cluster("kind");
        cluster.not_identified("unavailable".into());
        recorded(&cluster, "old-a");
        timelines.flush();
        cluster.seen_cluster("uid-a".into());
        recorded(&cluster, "queued-a");
        skip_entry(Some(&dir.join("changes-000001.jsonl")));
        disk::FAIL_CHECKPOINT.set(true);
        timelines.flush();
        skip_entry(None);
        assert!(matches!(
            cluster.page(&query(Show::All)).keeping,
            Keeping::Failed { .. }
        ));
        assert!(!dir.join("recovered-000001/changes-000001.jsonl").exists());
        let uid = if action == "switch" { "uid-b" } else { "uid-a" };
        match action {
            "switch" => {
                cluster.seen_cluster(uid.into());
            }
            "clear" => timelines.clear().unwrap(),
            "off" | "toggle" => {
                timelines.set_keep(false);
                recorded(&cluster, "private");
                if action == "off" {
                    timelines.flush();
                }
                timelines.set_keep(true);
            }
            _ => {}
        }
        timelines.flush();
        recorded(&cluster, "next");
        timelines.flush();
        let restored = open().cluster("kind");
        restored.seen_cluster(uid.into());
        let (actual, unknown) = placed(&restored.page(&query(Show::All)));
        let expected = match action {
            "retry" => vec!["next", "old-a", "queued-a"],
            "off" | "toggle" => vec!["next", "old-a"],
            _ => vec!["next"],
        };
        assert_eq!(actual, expected, "{action}");
        assert!(unknown.is_empty(), "{action}: {unknown:?}");
    }
}

/// A failed final state must not let the next split reuse a number already appended to a hidden file.
#[test]
fn a_turn_keeps_its_appended_rows_when_the_same_writer_then_splits() {
    for with_row in [true, false] {
        let root = tempfile::tempdir().unwrap();
        let open = || holder(Some(root.path().to_path_buf()), true).0;
        let dir = disk::dir_of(root.path(), "kind");
        let timelines = open();
        let cluster = timelines.cluster("kind");
        cluster.seen_cluster("uid-a".into());
        recorded(&cluster, "old-a");
        timelines.flush();
        cluster.seen_cluster("uid-b".into());
        recorded(&cluster, "mine-b");
        disk::FAIL_FINAL_STATE.set(true);
        timelines.flush();
        assert!(matches!(
            cluster.page(&query(Show::All)).keeping,
            Keeping::Failed { .. }
        ));
        skip_entry(Some(&dir.join("changes-000001.jsonl")));
        if with_row {
            recorded(&cluster, "new-b");
        }
        timelines.flush();
        skip_entry(None);
        assert!(dir.join("recovered-000001").is_dir());
        for _ in 0..2 {
            let same = open();
            let cluster = same.cluster("kind");
            cluster.seen_cluster("uid-b".into());
            let expected = if with_row {
                vec!["mine-b".into(), "new-b".into()]
            } else {
                vec!["mine-b".into()]
            };
            assert_eq!(placed(&cluster.page(&query(Show::All))), (expected, vec![]));
            same.flush();
        }
    }
}

/// Refusing to create the very first file cannot lose the packet or reserve its numbers.
#[test]
fn the_first_open_failure_retries_every_class_on_the_next_idle_tick() {
    let root = tempfile::tempdir().unwrap();
    let dir = disk::dir_of(root.path(), "kind");
    let timelines = holder(Some(root.path().to_path_buf()), true).0;
    let cluster = timelines.cluster("kind");
    cluster.seen_cluster("uid-a".into());
    let now = ClusterTimeline::now();
    recorded(&cluster, "change");
    cluster.event(event("warning", "Warning", 1, now), now);
    cluster.event(event("normal", "Normal", 1, now), now);
    let path = dir.join("changes-000001.jsonl");
    crate::config::private_file::OMIT_CREATE_FOR
        .with(|slot| *slot.borrow_mut() = Some(path.clone()));
    timelines.flush();
    crate::config::private_file::OMIT_CREATE_FOR.with(|slot| *slot.borrow_mut() = None);
    assert!(!path.exists());
    assert!(matches!(
        cluster.page(&query(Show::All)).keeping,
        Keeping::Failed { .. }
    ));
    let high = cluster.publishing.lock().high;
    timelines.flush();
    assert_eq!(cluster.page(&query(Show::All)).keeping, Keeping::Kept);
    let restored = holder(Some(root.path().to_path_buf()), true)
        .0
        .cluster("kind");
    restored.seen_cluster("uid-a".into());
    assert_eq!(
        placed(&restored.page(&query(Show::All))),
        (
            vec!["change".into(), "normal".into(), "warning".into()],
            vec![]
        )
    );
    assert_eq!(high, 0);
    assert!(cluster.inner.lock().unkept.is_empty());
    assert_eq!(disk::load(&dir, now).rows.len(), 3);
    #[cfg(unix)]
    assert_eq!(mode_of(&path), 0o600);
}

/// A later open error cannot turn an already written class into a replayable packet.
#[test]
fn failing_to_open_the_second_class_preserves_the_first_without_replaying_it() {
    let root = tempfile::tempdir().unwrap();
    let dir = disk::dir_of(root.path(), "kind");
    let timelines = holder(Some(root.path().to_path_buf()), true).0;
    let cluster = timelines.cluster("kind");
    cluster.seen_cluster("uid-a".into());
    let now = ClusterTimeline::now();
    recorded(&cluster, "written");
    cluster.event(event("not-written", "Warning", 1, now), now);
    let path = dir.join("warnings-000001.jsonl");
    crate::config::private_file::OMIT_CREATE_FOR
        .with(|slot| *slot.borrow_mut() = Some(path.clone()));
    timelines.flush();
    crate::config::private_file::OMIT_CREATE_FOR.with(|slot| *slot.borrow_mut() = None);
    assert!(matches!(
        cluster.page(&query(Show::All)).keeping,
        Keeping::Failed { .. }
    ));
    assert!(!path.exists());
    assert_eq!(cluster.publishing.lock().high, 2);
    assert!(!cluster.inner.lock().unkept.is_empty());
    timelines.flush();
    recorded(&cluster, "after");
    timelines.flush();
    let saved = disk::load(&dir, now);
    assert_eq!(
        saved
            .rows
            .iter()
            .map(|r| (r.seq, r.id.as_str()))
            .collect::<Vec<_>>(),
        [(1, "written"), (3, "after")]
    );
    assert_eq!(saved.unreadable, 0);
}

/// An old checkpoint may be followed by a fresh row through exactly the same connection.
#[test]
fn a_fresh_uncommitted_change_keeps_its_owner_after_a_week_without_a_flush() {
    resumed_tail(true, false, None);
}

/// A cluster clock in year 9999 cannot change the local lifetime of either append.
#[test]
fn a_fresh_uncommitted_event_keeps_its_owner_but_the_older_skewed_event_still_expires() {
    resumed_tail(true, true, None);
}

/// More than one append may survive without a single successful state write.
#[test]
fn a_tail_with_no_prior_checkpoint_uses_its_last_local_time_without_claiming_the_gap() {
    resumed_tail(false, true, None);
}

/// Proof for the recovered suffix must not vouch for a week of the earlier recording.
#[test]
fn a_split_after_recovering_a_recent_row_never_extends_the_earlier_observation() {
    resumed_tail(true, false, Some("changes-000001.jsonl"));
}

/// A recovered event's local clock cannot keep an earlier skewed event or its old range alive.
#[test]
fn a_split_after_recovering_a_skewed_event_never_revives_the_old_range() {
    resumed_tail(true, true, Some("normal-000001.jsonl"));
}

fn resumed_tail(checkpoint: bool, skew: bool, hide: Option<&str>) {
    let root = tempfile::tempdir().unwrap();
    let dir = disk::dir_of(root.path(), "kind");
    let open = || holder(Some(root.path().to_path_buf()), true).0;
    let now = ClusterTimeline::now();
    let old = now - KEEP_FOR_MS - 86_400_000;
    {
        let first = open();
        let cluster = first.cluster("kind");
        cluster.seen_cluster("uid-a".into());
        cluster.change(change("old", old, "Pod", None, "api"));
        if checkpoint && skew {
            cluster.event(event("expired", "Normal", 1, LAST_SECOND_OF_9999), old);
        }
        let mut initial = Timelines::take(&cluster, true);
        initial.now = old;
        let range = initial.state.as_mut().unwrap().lineages.last_mut().unwrap();
        range.from = old - 1000;
        range.to = old;
        disk::FAIL_FINAL_STATE.set(!checkpoint);
        first.write(&cluster, true, initial);
        assert_eq!(dir.join("state.json").exists(), checkpoint);
        if skew {
            cluster.event(event("fresh", "Normal", 1, LAST_SECOND_OF_9999), now);
        } else {
            recorded(&cluster, "fresh");
        }
        disk::FAIL_FINAL_STATE.set(true);
        first.flush();
        assert!(matches!(
            cluster.page(&query(Show::All)).keeping,
            Keeping::Failed { .. }
        ));
    }
    let recovered = disk::load(&dir, ClusterTimeline::now());
    assert_eq!(recovered.unreadable, 0);
    assert!(!recovered
        .lineages
        .iter()
        .any(|r| r.from < now - 86_400_000 && r.to >= now - 86_400_000));
    let expected = (vec!["fresh".into()], vec![]);
    for pass in 0..2 {
        let same = open();
        let cluster = same.cluster("kind");
        cluster.seen_cluster("uid-a".into());
        assert_eq!(placed(&cluster.page(&query(Show::All))), expected);
        let hidden = hide.filter(|_| pass == 0).map(|name| dir.join(name));
        skip_entry(hidden.as_deref());
        same.flush();
        skip_entry(None);
        let page = cluster.page(&query(Show::All));
        if hide.is_some() {
            assert!(dir.join("recovered-000001/state.json").is_file());
            let joined = disk::load(&dir, ClusterTimeline::now());
            assert_eq!(joined.unreadable, 0);
            assert!(!joined
                .lineages
                .iter()
                .any(|r| r.from < now - 86_400_000 && r.to >= now - 86_400_000));
            assert!(!page.vouched.iter().any(|r| r.first == 1));
        }
        assert_eq!(placed(&page), expected);
        assert!(page.spans.meta.is_empty() && page.spans.followed.is_empty());
    }
    if skew {
        let later = disk::load(&dir, now + KEEP_FOR_MS + 3_600_000);
        assert!(!later
            .rows
            .iter()
            .any(|row| row.id == "fresh" || row.id == "expired"));
    }
    let other = open();
    let cluster = other.cluster("kind");
    cluster.seen_cluster("uid-b".into());
    recorded(&cluster, "new-b");
    other.flush();
    let again = open().cluster("kind");
    again.seen_cluster("uid-b".into());
    assert_eq!(
        placed(&again.page(&query(Show::All))),
        (vec!["new-b".into()], vec![])
    );
    assert!(!disk::load(&dir, now)
        .rows
        .iter()
        .any(|row| row.id == "fresh"));
}

/// A second class may never have reached the file. The first cannot be appended twice.
#[test]
fn a_failure_after_the_first_append_blocks_replay_and_marks_the_observation_gap() {
    let root = tempfile::tempdir().unwrap();
    let open = || holder(Some(root.path().to_path_buf()), true).0;
    let timelines = open();
    let cluster = timelines.cluster("kind");
    cluster.seen_cluster("uid-a".into());
    recorded(&cluster, "before");
    timelines.flush();
    recorded(&cluster, "first");
    let now = ClusterTimeline::now();
    cluster.event(event("lost", "Warning", 1, now), now);
    disk::FAIL_AFTER_APPEND.set(true);
    timelines.flush();
    assert!(matches!(
        cluster.page(&query(Show::All)).keeping,
        Keeping::Failed { .. }
    ));
    assert!(!cluster.inner.lock().unkept.is_empty());
    assert_eq!(cluster.publishing.lock().high, 3);
    timelines.flush();
    recorded(&cluster, "after");
    timelines.flush();
    let again = open().cluster("kind");
    again.seen_cluster("uid-a".into());
    assert_eq!(
        placed(&again.page(&query(Show::All))),
        (
            vec!["after".into(), "before".into(), "first".into()],
            vec![]
        )
    );
}

/// A short write can leave half an object in a file this same writer still holds.
#[test]
fn the_next_row_is_not_glued_to_a_torn_json_record() {
    cut_last_append(false);
}

/// A complete JSON object can be read but is not a boundary for the next append.
#[test]
fn a_complete_object_without_a_newline_survives_the_next_append() {
    cut_last_append(true);
}

fn cut_last_append(full: bool) {
    for restart in [false, true] {
        let root = tempfile::tempdir().unwrap();
        let open = || holder(Some(root.path().to_path_buf()), true).0;
        let path = disk::dir_of(root.path(), "kind").join("changes-000001.jsonl");
        let first = open();
        let cluster = first.cluster("kind");
        cluster.seen_cluster("uid-a".into());
        recorded(&cluster, "before");
        first.flush();
        recorded(&cluster, "cut");
        disk::CUT_APPEND.set(Some(full));
        first.flush();
        assert!(matches!(
            cluster.page(&query(Show::All)).keeping,
            Keeping::Failed { .. }
        ));
        let original = std::fs::read(&path).unwrap();
        assert!(!original.ends_with(b"\n"));
        let next = if restart { open() } else { first };
        let cluster = next.cluster("kind");
        cluster.seen_cluster("uid-a".into());
        recorded(&cluster, "after");
        next.flush();
        let restored = open().cluster("kind");
        restored.seen_cluster("uid-a".into());
        let page = restored.page(&query(Show::All));
        let expected = if full {
            vec!["after".into(), "before".into(), "cut".into()]
        } else {
            vec!["after".into(), "before".into()]
        };
        assert_eq!(placed(&page), (expected, vec![]), "restart={restart}");
        assert_eq!(page.unreadable, usize::from(!full));
        assert_eq!(std::fs::read(&path).unwrap(), original);
    }
}

/// A long outage must not turn a bounded store into an unbounded retry queue.
#[test]
fn failed_packets_keep_the_newest_rows_per_class_and_report_every_eviction() {
    let root = tempfile::tempdir().unwrap();
    let open = || holder(Some(root.path().to_path_buf()), true).0;
    let dir = disk::dir_of(root.path(), "kind");
    let timelines = open();
    let cluster = timelines.cluster("kind");
    cluster.seen_cluster("uid-a".into());
    std::fs::write(&dir, b"unavailable").unwrap();
    let base = ClusterTimeline::now() - 1000;
    disk::RETRY_CAPS.set(Some([2, 1, 1]));
    for (id, delta) in [("c3", 3), ("c1", 1), ("c2", 2)] {
        cluster.change(change(id, base + delta, "Pod", None, "api"));
    }
    for (id, class, delta) in [
        ("w2", "Warning", 2),
        ("w1", "Warning", 1),
        ("n1", "Normal", 1),
        ("n2", "Normal", 2),
    ] {
        cluster.event(event(id, class, 1, base + delta), base + delta);
    }
    timelines.flush();
    assert!(matches!(
        cluster.page(&query(Show::All)).keeping,
        Keeping::Failed { .. }
    ));
    cluster.change(change("c4", base + 4, "Pod", None, "api"));
    timelines.flush();
    assert!(matches!(
        cluster.page(&query(Show::All)).keeping,
        Keeping::Failed { .. }
    ));
    std::fs::rename(&dir, root.path().join("moved")).unwrap();
    for id in ["fresh-1", "fresh-2", "fresh-3"] {
        recorded(&cluster, id);
    }
    timelines.flush();
    disk::RETRY_CAPS.set(None);
    let restored = open().cluster("kind");
    restored.seen_cluster("uid-a".into());
    let page = restored.page(&query(Show::All));
    let (actual, unknown) = placed(&page);
    assert_eq!(
        actual,
        ["c3", "c4", "fresh-1", "fresh-2", "fresh-3", "n2", "w2"]
    );
    assert!(unknown.is_empty());
    assert_eq!(page.let_go.changes.unwrap().before, base + 2);
    assert_eq!(page.let_go.warnings.unwrap().before, base + 1);
    assert_eq!(page.let_go.normal.unwrap().before, base + 1);
    assert!(!cluster.inner.lock().unkept.is_empty());
}

/// Repeating one event during an outage cannot evict an independent warning.
#[test]
fn the_retry_budget_counts_a_series_once_within_its_recording() {
    retry_series(4);
}

/// A correction may move an event backwards. Its newest version is the last one received.
#[test]
fn a_retry_keeps_the_corrected_count_even_when_its_timestamp_moves_backwards() {
    retry_series(1);
}

fn retry_series(corrected: i64) {
    let root = tempfile::tempdir().unwrap();
    let dir = disk::dir_of(root.path(), "kind");
    let timelines = holder(Some(root.path().to_path_buf()), true).0;
    let cluster = timelines.cluster("kind");
    cluster.seen_cluster("uid-a".into());
    std::fs::write(&dir, b"unavailable").unwrap();
    let base = ClusterTimeline::now() - 1000;
    disk::RETRY_CAPS.set(Some([2, 2, 2]));
    cluster.event(event("w1", "Warning", 1, base + 2), base + 2);
    cluster.event(event("w2", "Warning", 1, base + 3), base + 3);
    timelines.flush();
    cluster.event(event("w2", "Warning", 2, base + corrected), base + 4);
    timelines.flush();
    assert!(matches!(
        cluster.page(&query(Show::All)).keeping,
        Keeping::Failed { .. }
    ));
    std::fs::rename(&dir, root.path().join("moved")).unwrap();
    timelines.flush();
    disk::RETRY_CAPS.set(None);
    let restored = holder(Some(root.path().to_path_buf()), true)
        .0
        .cluster("kind");
    restored.seen_cluster("uid-a".into());
    let page = restored.page(&query(Show::All));
    assert_eq!(placed(&page), (vec!["w1".into(), "w2".into()], vec![]));
    let row = page.rows.iter().find(|r| r.id == "w2").unwrap();
    assert!(matches!(&row.what, RowSays::Event { event } if event.count == Some(2)));
    assert_eq!(row.at, base + corrected);
    assert_eq!(page.let_go.warnings, None);
    assert!(cluster.inner.lock().unkept.is_empty());
}

/// A later connection's confirmation can still be revoked while the unplaced event stays.
#[test]
fn a_retry_never_merges_the_same_event_id_from_two_recordings() {
    let root = tempfile::tempdir().unwrap();
    let dir = disk::dir_of(root.path(), "kind");
    let timelines = holder(Some(root.path().to_path_buf()), true).0;
    let cluster = timelines.cluster("kind");
    cluster.not_identified("unavailable".into());
    std::fs::write(&dir, b"unavailable").unwrap();
    let base = ClusterTimeline::now() - 1000;
    disk::RETRY_CAPS.set(Some([2, 2, 2]));
    cluster.event(event("shared", "Warning", 1, base), base);
    timelines.flush();
    timelines.client_replaced("kind");
    cluster.handed_over();
    cluster.seen_cluster("uid-a".into());
    cluster.event(event("shared", "Warning", 2, base + 1), base + 1);
    timelines.flush();
    cluster.seen_cluster("uid-b".into());
    std::fs::rename(&dir, root.path().join("moved")).unwrap();
    timelines.flush();
    disk::RETRY_CAPS.set(None);
    let restored = holder(Some(root.path().to_path_buf()), true)
        .0
        .cluster("kind");
    restored.seen_cluster("uid-b".into());
    let page = restored.page(&query(Show::All));
    assert_eq!(placed(&page), (vec![], vec!["shared".into()]));
    assert!(matches!(&page.rows[0].what, RowSays::Event { event } if event.count == Some(1)));
}

/// A tail the writer cannot read must not cost the remaining classes of an already started batch.
#[cfg(unix)]
#[test]
fn a_write_only_tail_is_reported_and_the_next_event_starts_its_own_segment() {
    use std::os::unix::fs::PermissionsExt;
    for changes in [true, false] {
        let root = tempfile::tempdir().unwrap();
        let open = || holder(Some(root.path().to_path_buf()), true).0;
        let dir = disk::dir_of(root.path(), "kind");
        let path = dir.join("normal-000001.jsonl");
        let base = ClusterTimeline::now() - 1000;
        let first = open();
        let cluster = first.cluster("kind");
        cluster.seen_cluster("uid-a".into());
        cluster.event(event("before", "Normal", 1, base), base);
        first.flush();
        let original = std::fs::read(&path).unwrap();
        let permissions = std::fs::metadata(&path).unwrap().permissions();
        let next = open();
        let cluster = next.cluster("kind");
        cluster.seen_cluster("uid-a".into());
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o200)).unwrap();
        if changes {
            recorded(&cluster, "change");
        }
        cluster.event(event("after", "Normal", 1, base + 1), base + 1);
        next.flush();
        std::fs::set_permissions(&path, permissions).unwrap();
        let restored = open().cluster("kind");
        restored.seen_cluster("uid-a".into());
        let page = restored.page(&query(Show::All));
        let mut expected = vec!["after".into(), "before".into()];
        if changes {
            expected.push("change".into());
        }
        assert_eq!(placed(&page), (expected, vec![]), "changes={changes}");
        assert_eq!(page.unreadable, 0);
        assert!(dir.join("normal-000002.jsonl").is_file());
        assert_eq!(std::fs::read(&path).unwrap(), original);
        let current = cluster.page(&query(Show::All));
        assert_eq!(current.keeping, Keeping::Kept);
        assert_eq!(current.unreadable, 1);
        assert!(cluster.inner.lock().unkept.is_empty());
    }
}

/// A correction older than the window removes the previous version without saving its text.
#[test]
fn an_expired_correction_retires_the_saved_warning() {
    correct_outside_window("Warning", "Warning", false);
}

/// Losing the directory must not turn an expired correction into a forgotten update.
#[test]
fn an_expired_correction_still_retires_the_saved_warning_after_a_retry() {
    correct_outside_window("Warning", "Warning", true);
}

/// The superseded version may be in the other class's file.
#[test]
fn an_expired_correction_retires_the_other_event_class() {
    for (before, after) in [("Warning", "Normal"), ("Normal", "Warning")] {
        correct_outside_window(before, after, false);
    }
}

/// A class change and a storage outage must agree with the live series.
#[test]
fn an_expired_correction_retires_the_other_event_class_after_a_retry() {
    for (before, after) in [("Warning", "Normal"), ("Normal", "Warning")] {
        correct_outside_window(before, after, true);
    }
}

fn correct_outside_window(before: &str, after: &str, outage: bool) {
    let root = tempfile::tempdir().unwrap();
    let open = || holder(Some(root.path().to_path_buf()), true).0;
    let dir = disk::dir_of(root.path(), "kind");
    let held = root.path().join("held");
    let first = open();
    let cluster = first.cluster("kind");
    cluster.seen_cluster("uid-a".into());
    let now = ClusterTimeline::now();
    let edge = now - KEEP_FOR_MS;
    cluster.event(event("peer", before, 1, now), now);
    cluster.event(event("corrected", before, 1, edge + 60_000), now);
    first.flush();
    let saved = open().cluster("kind");
    saved.seen_cluster("uid-a".into());
    assert_eq!(
        placed(&saved.page(&query(Show::All))),
        (vec!["corrected".into(), "peer".into()], vec![])
    );
    if outage {
        std::fs::rename(&dir, &held).unwrap();
        std::fs::write(&dir, b"unavailable").unwrap();
    }
    let mut correction = event("corrected", after, 2, edge - 60_000);
    correction.message = Some("already-expired-update".into());
    cluster.event(correction, now);
    let expected = (vec!["peer".into()], vec![]);
    assert_eq!(placed(&cluster.page(&query(Show::All))), expected);
    first.flush();
    if outage {
        assert!(matches!(
            cluster.page(&query(Show::All)).keeping,
            Keeping::Failed { .. }
        ));
        std::fs::rename(&dir, root.path().join("moved")).unwrap();
        std::fs::rename(&held, &dir).unwrap();
        first.flush();
    }
    assert_eq!(cluster.page(&query(Show::All)).keeping, Keeping::Kept);
    for _ in 0..2 {
        let restored = open();
        let cluster = restored.cluster("kind");
        cluster.seen_cluster("uid-a".into());
        let page = cluster.page(&query(Show::All));
        assert_eq!(
            placed(&page),
            expected,
            "{before} to {after}, outage={outage}"
        );
        assert_eq!(page.unreadable, 0);
        assert_eq!(page.let_go, LetGoes::default());
        restored.flush();
    }
    for entry in std::fs::read_dir(&dir).unwrap() {
        let path = entry.unwrap().path();
        if path.is_file() {
            assert!(!std::fs::read_to_string(path)
                .unwrap()
                .contains("already-expired-update"));
        }
    }
}

/// The client can identify the cluster after its first event, even after the first flush.
#[test]
fn the_same_connection_can_confirm_a_correction_after_the_event_expires() {
    for tick in [true, false] {
        let root = tempfile::tempdir().unwrap();
        let open = || holder(Some(root.path().to_path_buf()), true).0;
        let now = ClusterTimeline::now();
        let first = open();
        let cluster = first.cluster("kind");
        cluster.seen_cluster("uid-a".into());
        cluster.event(event("w", "Warning", 1, now), now);
        cluster.event(event("peer", "Warning", 1, now), now);
        first.flush();
        let next = open();
        let cluster = next.cluster("kind");
        cluster.event(event("w", "Normal", 2, now - KEEP_FOR_MS - 1000), now);
        if tick {
            next.flush();
        }
        cluster.seen_cluster("uid-a".into());
        next.flush();
        let restored = open().cluster("kind");
        restored.seen_cluster("uid-a".into());
        assert_eq!(
            placed(&restored.page(&query(Show::All))),
            (vec!["peer".into()], vec![]),
            "tick={tick}"
        );
    }
}

/// An upgrade can leave a confirmed recording without the newer per-connection ID.
#[test]
fn an_expired_update_also_retires_a_pre_upgrade_version_on_the_same_cluster() {
    let root = tempfile::tempdir().unwrap();
    let dir = disk::dir_of(root.path(), "kind");
    let open = || holder(Some(root.path().to_path_buf()), true).0;
    let now = ClusterTimeline::now();
    let first = open();
    let cluster = first.cluster("kind");
    cluster.seen_cluster("uid-a".into());
    cluster.event(event("legacy", "Warning", 1, now), now);
    cluster.event(event("peer", "Warning", 1, now), now);
    first.flush();
    let state = dir.join("state.json");
    let mut value: Value = serde_json::from_slice(&std::fs::read(&state).unwrap()).unwrap();
    for line in value["lineages"].as_array_mut().unwrap() {
        line.as_object_mut().unwrap().remove("recording");
    }
    std::fs::write(&state, value.to_string()).unwrap();
    let segment = dir.join("warnings-000001.jsonl");
    let mut old = String::new();
    for line in std::fs::read_to_string(&segment).unwrap().lines() {
        let mut row: Value = serde_json::from_str(line).unwrap();
        row.as_object_mut().unwrap().remove("origin");
        old.push_str(&row.to_string());
        old.push('\n');
    }
    std::fs::write(&segment, old).unwrap();
    let next = open();
    let cluster = next.cluster("kind");
    cluster.seen_cluster("uid-a".into());
    cluster.event(event("legacy", "Normal", 2, now - KEEP_FOR_MS - 1000), now);
    next.flush();
    let restored = open().cluster("kind");
    restored.seen_cluster("uid-a".into());
    assert_eq!(
        placed(&restored.page(&query(Show::All))),
        (vec!["peer".into()], vec![])
    );
}

/// A different connection can never confirm an unknown client's correction.
#[test]
fn a_new_connection_cannot_apply_someone_elses_unconfirmed_correction() {
    let root = tempfile::tempdir().unwrap();
    let open = || holder(Some(root.path().to_path_buf()), true).0;
    let now = ClusterTimeline::now();
    let first = open();
    let cluster = first.cluster("kind");
    cluster.seen_cluster("uid-a".into());
    cluster.event(event("w", "Warning", 1, now), now);
    first.flush();
    let next = open();
    let cluster = next.cluster("kind");
    cluster.not_identified("unavailable".into());
    cluster.event(event("w", "Normal", 2, now - KEEP_FOR_MS - 1000), now);
    next.flush();
    next.client_replaced("kind");
    cluster.handed_over();
    cluster.seen_cluster("uid-a".into());
    next.flush();
    let restored = open().cluster("kind");
    restored.seen_cluster("uid-a".into());
    assert_eq!(
        placed(&restored.page(&query(Show::All))),
        (vec!["w".into()], vec![])
    );
}

/// Corrections to a series never saved must not leave the private Event ID in state.
#[test]
fn no_correction_is_written_for_an_event_seen_only_with_saving_off() {
    let root = tempfile::tempdir().unwrap();
    let dir = disk::dir_of(root.path(), "kind");
    let timelines = holder(Some(root.path().to_path_buf()), true).0;
    let cluster = timelines.cluster("kind");
    let now = ClusterTimeline::now();
    cluster.seen_cluster("uid-a".into());
    recorded(&cluster, "before");
    timelines.flush();
    timelines.set_keep(false);
    cluster.event(event("private-id", "Warning", 1, now), now);
    timelines.set_keep(true);
    recorded(&cluster, "after");
    timelines.flush();
    cluster.event(
        event("private-id", "Normal", 2, now - KEEP_FOR_MS - 1000),
        now,
    );
    timelines.flush();
    let text = std::fs::read_to_string(dir.join("state.json")).unwrap();
    assert!(!text.contains("private-id"));
    assert!(!dir.join("normal-000001.jsonl").exists());
    assert!(!dir.join("warnings-000001.jsonl").exists());
}

/// Repeatedly correcting fresh events while storage is down cannot create an unbounded index.
#[test]
fn unsaved_event_versions_do_not_leave_any_correction_after_a_retry() {
    let root = tempfile::tempdir().unwrap();
    let dir = disk::dir_of(root.path(), "kind");
    let timelines = holder(Some(root.path().to_path_buf()), true).0;
    let cluster = timelines.cluster("kind");
    let now = ClusterTimeline::now();
    cluster.seen_cluster("uid-a".into());
    std::fs::write(&dir, b"unavailable").unwrap();
    for uid in ["only-a", "only-b"] {
        cluster.event(event(uid, "Warning", 1, now), now);
        timelines.flush();
        cluster.event(event(uid, "Warning", 2, now - KEEP_FOR_MS - 1000), now);
        timelines.flush();
    }
    std::fs::rename(&dir, root.path().join("moved")).unwrap();
    recorded(&cluster, "saved");
    timelines.flush();
    let text = std::fs::read_to_string(dir.join("state.json")).unwrap();
    assert!(!text.contains("only-a") && !text.contains("only-b"));
    assert!(!dir.join("warnings-000001.jsonl").exists());
    let saved = disk::load(&dir, now);
    assert_eq!(
        saved.rows.iter().map(|r| r.id.as_str()).collect::<Vec<_>>(),
        ["saved"]
    );
}

/// The last short-lived version cannot let the first, longer-lived version return.
#[test]
fn successive_corrections_keep_the_longest_deadline_across_classes() {
    let root = tempfile::tempdir().unwrap();
    let dir = disk::dir_of(root.path(), "kind");
    let timelines = holder(Some(root.path().to_path_buf()), true).0;
    let cluster = timelines.cluster("kind");
    let now = ClusterTimeline::now();
    let day = 86_400_000;
    cluster.seen_cluster("uid-a".into());
    cluster.event(event("peer", "Normal", 1, now), now);
    for (count, class, age) in [
        (1, "Warning", 0),
        (2, "Normal", 2),
        (3, "Warning", 3),
        (4, "Normal", 8),
    ] {
        cluster.event(event("many", class, count, now - age * day), now);
        timelines.flush();
    }
    let saved = disk::load(&dir, now + 6 * day);
    assert_eq!(saved.unreadable, 0);
    assert_eq!(
        saved.rows.iter().map(|r| r.id.as_str()).collect::<Vec<_>>(),
        ["peer"]
    );
}

/// A first correction may be the only evidence for a new client's confirmed identity.
#[test]
fn the_correction_checkpoint_survives_a_failed_final_state() {
    failed_correction_state(false, false);
}

/// A recovered set may lose its final state before the corrected row is readable again.
#[test]
fn a_correction_reaches_the_checkpoint_before_a_split_appends() {
    failed_correction_state(true, false);
}

/// Learning the UID can be the only change after the first correction reached disk.
#[test]
fn a_late_correction_confirmation_is_durable_before_the_next_row() {
    failed_correction_state(false, true);
}

fn failed_correction_state(split: bool, late: bool) {
    let root = tempfile::tempdir().unwrap();
    let dir = disk::dir_of(root.path(), "kind");
    let open = || holder(Some(root.path().to_path_buf()), true).0;
    let now = ClusterTimeline::now();
    let first = open();
    let cluster = first.cluster("kind");
    cluster.seen_cluster("uid-a".into());
    cluster.event(event("old", "Warning", 1, now), now);
    cluster.event(event("peer", "Warning", 1, now), now);
    first.flush();
    let second = open();
    let cluster = second.cluster("kind");
    cluster.event(event("old", "Normal", 2, now - KEEP_FOR_MS - 1000), now);
    if late {
        second.flush();
    }
    cluster.seen_cluster("uid-a".into());
    if split {
        skip_entry(Some(&dir.join("warnings-000001.jsonl")));
    }
    recorded(&cluster, "new");
    disk::FAIL_FINAL_STATE.set(true);
    second.flush();
    skip_entry(None);
    assert!(matches!(
        cluster.page(&query(Show::All)).keeping,
        Keeping::Failed { .. }
    ));
    let restored = open().cluster("kind");
    restored.seen_cluster("uid-a".into());
    let page = restored.page(&query(Show::All));
    assert_eq!(placed(&page), (vec!["new".into(), "peer".into()], vec![]));
    assert_eq!(page.unreadable, 0);
}

/// An already expired event with no previous version never creates an event segment.
#[test]
fn a_new_expired_event_leaves_neither_a_segment_nor_an_id_on_disk() {
    let root = tempfile::tempdir().unwrap();
    let dir = disk::dir_of(root.path(), "kind");
    let timelines = holder(Some(root.path().to_path_buf()), true).0;
    let cluster = timelines.cluster("kind");
    cluster.seen_cluster("uid-a".into());
    let now = ClusterTimeline::now();
    cluster.event(
        event("not-retained", "Normal", 1, now - KEEP_FOR_MS - 1000),
        now,
    );
    timelines.flush();
    assert_eq!(cluster.page(&query(Show::All)).keeping, Keeping::Kept);
    assert!(!dir.join("normal-000001.jsonl").exists());
    assert!(!std::fs::read_to_string(dir.join("state.json"))
        .unwrap()
        .contains("not-retained"));
}

/// The earlier set may receive proof only from a later recovery, after its rows were decoded.
#[test]
fn an_earlier_correction_reaches_the_owner_proved_by_a_later_recovery() {
    let root = tempfile::tempdir().unwrap();
    let dir = disk::dir_of(root.path(), "kind");
    let open = || holder(Some(root.path().to_path_buf()), true).0;
    let now = ClusterTimeline::now();
    let first = open();
    let cluster = first.cluster("kind");
    cluster.seen_cluster("uid-a".into());
    cluster.event(event("w", "Warning", 1, now), now);
    cluster.event(event("peer", "Warning", 1, now), now);
    first.flush();
    let next = open();
    let cluster = next.cluster("kind");
    cluster.event(event("w", "Normal", 2, now - KEEP_FOR_MS - 1000), now);
    next.flush();
    cluster.seen_cluster("uid-a".into());
    skip_entry(Some(&dir.join("warnings-000001.jsonl")));
    next.flush();
    skip_entry(None);
    assert!(dir.join("recovered-000001/state.json").is_file());
    for _ in 0..2 {
        let restored = open();
        let cluster = restored.cluster("kind");
        cluster.seen_cluster("uid-a".into());
        let page = cluster.page(&query(Show::All));
        assert_eq!(placed(&page), (vec!["peer".into()], vec![]));
        assert_eq!(page.unreadable, 0);
        restored.flush();
    }
}

/// A different connection's appended row cannot prove who made an expired correction.
#[test]
fn a_correction_is_confirmed_even_when_only_another_connection_appends() {
    let root = tempfile::tempdir().unwrap();
    let open = || holder(Some(root.path().to_path_buf()), true).0;
    let now = ClusterTimeline::now();
    let first = open();
    let cluster = first.cluster("kind");
    cluster.seen_cluster("uid-a".into());
    cluster.event(event("old", "Warning", 1, now), now);
    cluster.event(event("peer", "Warning", 1, now), now);
    first.flush();
    let next = open();
    let cluster = next.cluster("kind");
    cluster.seen_cluster("uid-a".into());
    recorded(&cluster, "new");
    next.client_replaced("kind");
    cluster.handed_over();
    cluster.seen_cluster("uid-a".into());
    cluster.event(event("old", "Normal", 2, now - KEEP_FOR_MS - 1000), now);
    disk::FAIL_FINAL_STATE.set(true);
    next.flush();
    assert!(matches!(
        cluster.page(&query(Show::All)).keeping,
        Keeping::Failed { .. }
    ));
    let restored = open().cluster("kind");
    restored.seen_cluster("uid-a".into());
    let page = restored.page(&query(Show::All));
    assert_eq!(placed(&page), (vec!["new".into(), "peer".into()], vec![]));
    assert_eq!(page.unreadable, 0);
}

/// The first successful flush after a week cannot revive expired rows or a far-ahead event.
#[test]
fn an_expired_retry_never_reaches_a_new_segment() {
    let root = tempfile::tempdir().unwrap();
    let dir = disk::dir_of(root.path(), "kind");
    let timelines = holder(Some(root.path().to_path_buf()), true).0;
    let cluster = timelines.cluster("kind");
    cluster.seen_cluster("uid-a".into());
    std::fs::write(&dir, b"unavailable").unwrap();
    let old = ClusterTimeline::now() - KEEP_FOR_MS - 86_400_000;
    cluster.change(change("expired", old, "Pod", None, "api"));
    cluster.event(event("future", "Normal", 1, LAST_SECOND_OF_9999), old);
    let mut packet = Timelines::take(&cluster, true);
    packet.now = old;
    packet.since = old - 100;
    timelines.write(&cluster, true, packet);
    assert!(matches!(
        cluster.page(&query(Show::All)).keeping,
        Keeping::Failed { .. }
    ));
    std::fs::rename(&dir, root.path().join("moved")).unwrap();
    recorded(&cluster, "fresh");
    timelines.flush();
    let saved = disk::load(&dir, ClusterTimeline::now());
    assert_eq!(
        saved.rows.iter().map(|r| r.id.as_str()).collect::<Vec<_>>(),
        ["fresh"]
    );
    assert_eq!(saved.unreadable, 0);
    assert!(!dir.join("normal-000001.jsonl").exists());
    assert_eq!(saved.let_go, LetGoes::default());
}

/// Time spent waiting for storage must not restart a skewed event's retention clock.
#[test]
fn a_retry_keeps_the_first_local_observation_time() {
    let root = tempfile::tempdir().unwrap();
    let dir = disk::dir_of(root.path(), "kind");
    let timelines = holder(Some(root.path().to_path_buf()), true).0;
    let cluster = timelines.cluster("kind");
    cluster.seen_cluster("uid-a".into());
    std::fs::write(&dir, b"unavailable").unwrap();
    let first = ClusterTimeline::now() - 86_400_000;
    cluster.event(event("future", "Warning", 1, LAST_SECOND_OF_9999), first);
    let mut packet = Timelines::take(&cluster, true);
    packet.now = first;
    packet.since = first - 100;
    timelines.write(&cluster, true, packet);
    timelines.flush();
    std::fs::rename(&dir, root.path().join("moved")).unwrap();
    timelines.flush();
    let saved = disk::load(&dir, ClusterTimeline::now());
    assert_eq!(saved.rows.len(), 1);
    assert_eq!(saved.rows[0].at, LAST_SECOND_OF_9999);
    let text = std::fs::read_to_string(dir.join("warnings-000001.jsonl")).unwrap();
    let written: serde_json::Value = serde_json::from_str(&text).unwrap();
    assert_eq!(written["recordedAt"], first);
    assert!(disk::load(&dir, first + KEEP_FOR_MS + 3_600_000)
        .rows
        .is_empty());
}

/// Creating the isolated directory can fail before the first checkpoint or append.
#[cfg(unix)]
#[test]
fn a_failed_recovery_directory_creation_retries_the_packet_on_an_idle_tick() {
    use std::os::unix::fs::PermissionsExt;
    let root = tempfile::tempdir().unwrap();
    let open = || holder(Some(root.path().to_path_buf()), true).0;
    let dir = disk::dir_of(root.path(), "kind");
    let timelines = open();
    let cluster = timelines.cluster("kind");
    cluster.seen_cluster("uid-a".into());
    recorded(&cluster, "old-a");
    timelines.flush();
    recorded(&cluster, "queued-a");
    skip_entry(Some(&dir.join("changes-000001.jsonl")));
    std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o500)).unwrap();
    timelines.flush();
    std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700)).unwrap();
    skip_entry(None);
    assert!(matches!(
        cluster.page(&query(Show::All)).keeping,
        Keeping::Failed { .. }
    ));
    timelines.flush();
    assert_eq!(cluster.page(&query(Show::All)).keeping, Keeping::Kept);
    let same = open().cluster("kind");
    same.seen_cluster("uid-a".into());
    assert_eq!(
        placed(&same.page(&query(Show::All))),
        (vec!["old-a".into(), "queued-a".into()], vec![])
    );
}

fn future_legacy_pair(dir: &std::path::Path, base: i64) -> std::path::PathBuf {
    let day = 86_400_000;
    let path = event_segment(dir, base + 9 * day);
    let mut near = series_row(event("near", "Normal", 1, base + 6 * day));
    near.seq = 2;
    crate::config::private_file::append(
        &path,
        format!("{}\n", serde_json::to_string(&near).unwrap()).as_bytes(),
    )
    .unwrap();
    std::fs::File::options()
        .write(true)
        .open(&path)
        .unwrap()
        .set_modified(std::time::UNIX_EPOCH + std::time::Duration::from_secs(2_147_483_647))
        .unwrap();
    path
}

/// A cluster date that becomes plausible later cannot start a second retention window.
#[test]
fn a_legacy_event_stays_expired_when_the_local_clock_catches_up_to_it() {
    let root = tempfile::tempdir().unwrap();
    let dir = root.path();
    let base = ClusterTimeline::now();
    let day = 86_400_000;
    let path = future_legacy_pair(dir, base);
    let initial = disk::load(dir, base + 6 * day);
    assert_eq!(initial.rows.len(), 2);
    assert_eq!(initial.rows[0].at, base + 9 * day);
    assert_eq!(initial.rows[1].at, base + 6 * day);
    let stable = std::fs::read(&path).unwrap();
    for elapsed in [8, 9, 10, 13] {
        let now = base + elapsed * day;
        let mut current = disk::load(dir, now);
        assert!(current.blocked.is_none());
        assert_eq!(current.unreadable, 0);
        let ids: Vec<_> = current.rows.iter().map(|r| r.id.as_str()).collect();
        assert_eq!(ids, ["near"], "day {elapsed}");
        disk::write(
            dir,
            &disk::Pending::default(),
            Some(&disk::State::default()),
            now,
            &mut current.journal,
        )
        .unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), stable);
    }
    let now = base + 14 * day;
    let mut expired = disk::load(dir, now);
    assert!(expired.rows.is_empty());
    disk::write(
        dir,
        &disk::Pending::default(),
        Some(&disk::State::default()),
        now,
        &mut expired.journal,
    )
    .unwrap();
    assert!(!path.exists());
}

/// Keeping off or an incomplete directory must never cause a legacy file to be rewritten.
#[test]
fn a_legacy_repair_respects_disabled_keeping_and_incomplete_reads() {
    let root = tempfile::tempdir().unwrap();
    let dir = disk::dir_of(root.path(), "kind");
    crate::config::private_file::dir(&dir).unwrap();
    let base = ClusterTimeline::now();
    let path = future_legacy_pair(&dir, base);
    let saved = std::fs::read(&path).unwrap();
    let stamp = segment_ms(&path);
    let off = holder(Some(root.path().to_path_buf()), false).0;
    let page = off.cluster("kind").page(&query(Show::All));
    assert_eq!(page.keeping, Keeping::Off);
    off.flush();
    let uncertain = disk::load_for(&dir, base + 8 * 86_400_000, false);
    assert!(uncertain.unreadable > 0);
    assert!(!uncertain.rows.iter().any(|r| r.id == "near"));
    assert!(!dir.join("recovered-times-v1").exists());
    assert_eq!(std::fs::read(&path).unwrap(), saved);
    assert_eq!(segment_ms(&path), stamp);
    let hidden = dir.join("changes-000001.jsonl");
    std::fs::write(&hidden, b"").unwrap();
    skip_entry(Some(&hidden));
    let partial = disk::load(&dir, base + 6 * 86_400_000);
    assert!(partial.blocked.is_some());
    assert!(partial.unreadable > 0);
    assert_eq!(std::fs::read(&path).unwrap(), saved);
    assert_eq!(segment_ms(&path), stamp);
    skip_entry(None);
    crate::config::private_file::append(&path, b"{broken\n").unwrap();
    let broken = std::fs::read(&path).unwrap();
    std::fs::File::options()
        .write(true)
        .open(&path)
        .unwrap()
        .set_modified(std::time::UNIX_EPOCH + std::time::Duration::from_secs(2_147_483_647))
        .unwrap();
    assert!(disk::load(&dir, base + 6 * 86_400_000).unreadable > 0);
    assert_eq!(std::fs::read(&path).unwrap(), broken);
}

/// A temporary inability to migrate cannot buy an already expired event another week.
#[test]
fn the_first_legacy_observation_survives_a_read_only_segment() {
    delayed_repair(false, 6);
}

/// Losing a neighbouring directory entry must not let late events return on a complete read.
#[test]
fn the_first_legacy_observation_survives_a_missing_neighbour() {
    delayed_repair(true, 6);
}

/// The first saved date already vouches for near, even if the original segment is read-only.
#[test]
fn a_read_only_segment_keeps_its_recent_append_on_the_first_read() {
    delayed_repair(false, 8);
}

/// The fallback date is useful immediately, before the next complete directory scan.
#[test]
fn a_missing_neighbour_keeps_the_recent_append_on_the_first_read() {
    delayed_repair(true, 8);
}

fn delayed_repair(hidden: bool, first_day: i64) {
    let root = tempfile::tempdir().unwrap();
    let dir = disk::dir_of(root.path(), "kind");
    crate::config::private_file::dir(&dir).unwrap();
    let base = ClusterTimeline::now();
    let day = 86_400_000;
    let path = future_legacy_pair(&dir, base);
    let original = std::fs::read(&path).unwrap();
    let sibling = dir.join("changes-000001.jsonl");
    let writable = std::fs::metadata(&path).unwrap().permissions();
    if hidden {
        std::fs::write(&sibling, b"").unwrap();
        skip_entry(Some(&sibling));
    } else {
        let mut permissions = writable.clone();
        permissions.set_readonly(true);
        std::fs::set_permissions(&path, permissions).unwrap();
    }
    for (elapsed, name) in [(6, "six"), (8, "eight")] {
        if elapsed < first_day {
            continue;
        }
        let now = base + elapsed * day;
        let mut held = disk::load(&dir, now);
        assert!(held.blocked.is_some());
        assert_eq!(held.unreadable, usize::from(hidden));
        assert_eq!(held.rows.iter().any(|r| r.id == "late"), elapsed == 6);
        assert!(
            held.rows.iter().any(|r| r.id == "near"),
            "first_day={first_day}, hidden={hidden}"
        );
        let repeat = disk::load(&dir, now);
        assert_eq!(repeat.rows, held.rows);
        let mut row = series_row(event(name, "Normal", 1, now));
        row.seq = held.journal.high + 1;
        disk::write(
            &dir,
            &disk::Pending {
                rows: vec![row],
                ..Default::default()
            },
            Some(&disk::State::default()),
            now,
            &mut held.journal,
        )
        .unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), original);
    }
    if hidden {
        skip_entry(None);
    } else {
        std::fs::set_permissions(&path, writable).unwrap();
    }
    let off = disk::load_for(&dir, base + 9 * day, false);
    assert_eq!(off.unreadable, 0);
    assert!(off.rows.iter().any(|r| r.id == "near"));
    assert!(!off.rows.iter().any(|r| r.id == "late"));
    assert_eq!(std::fs::read(&path).unwrap(), original);
    for elapsed in [9, 10, 13] {
        let repaired = disk::load(&dir, base + elapsed * day);
        assert!(repaired.blocked.is_none());
        assert_eq!(repaired.unreadable, 0);
        let ids: Vec<_> = repaired.rows.iter().map(|r| r.id.as_str()).collect();
        let expected = if first_day == 6 {
            vec!["near", "six", "eight"]
        } else {
            vec!["near", "eight"]
        };
        assert_eq!(ids, expected, "hidden={hidden}, day {elapsed}");
    }
    assert_eq!(
        std::fs::read_dir(dir.join("recovered-times-v1"))
            .unwrap()
            .count(),
        1
    );
    let text = std::fs::read_to_string(&path).unwrap();
    let late: Value = serde_json::from_str(text.lines().next().unwrap()).unwrap();
    assert!(late["recordedAt"]
        .as_i64()
        .is_some_and(|at| at <= base + 600_000));
    let timelines = holder(Some(root.path().to_path_buf()), true).0;
    timelines.clear().unwrap();
    assert!(!dir.exists());
}

/// A stale recovery path must not hold up a switch between two fully dated journals.
#[test]
fn replacing_a_cluster_with_stamped_rows_does_not_need_legacy_dates() {
    for isolated in [false, true] {
        let root = tempfile::tempdir().unwrap();
        let open = || holder(Some(root.path().to_path_buf()), true).0;
        let dir = disk::dir_of(root.path(), "kind");
        let before = open();
        let old = before.cluster("kind");
        old.seen_cluster("uid-a".into());
        let now = ClusterTimeline::now();
        old.event(event("old-a", "Normal", 1, now), now);
        before.flush();
        if isolated {
            skip_entry(Some(&dir.join("normal-000001.jsonl")));
            recorded(&old, "also-old");
            before.flush();
            skip_entry(None);
        }
        let obstruction = dir.join("recovered-times-v1");
        std::fs::write(&obstruction, b"unrelated").unwrap();
        let next = open();
        let cluster = next.cluster("kind");
        cluster.seen_cluster("uid-b".into());
        cluster.event(event("new-b", "Normal", 1, now), now);
        next.flush();
        let after = cluster.page(&query(Show::All));
        assert_eq!(after.keeping, Keeping::Kept, "isolated={isolated}");
        assert_eq!(after.unreadable, 0);
        let reopened = open().cluster("kind");
        reopened.seen_cluster("uid-b".into());
        assert_eq!(
            placed(&reopened.page(&query(Show::All))),
            (vec!["new-b".into()], vec![])
        );
        assert_eq!(std::fs::read(&obstruction).unwrap(), b"unrelated");
    }
}

/// A missing date store matters only if an actual rewrite keeps a legacy row.
#[test]
fn dropping_nothing_or_the_last_legacy_row_ignores_unusable_dates() {
    for remove in [false, true] {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path();
        let now = ClusterTimeline::now();
        let path = event_segment(dir, now);
        let saved = std::fs::read(&path).unwrap();
        let mut current = disk::load(dir, now);
        let obstruction = dir.join("recovered-times-v1");
        std::fs::create_dir(&obstruction).unwrap();
        std::fs::write(obstruction.join("unrelated.json"), b"foreign").unwrap();
        let seq = if remove { 1 } else { 2 };
        let pending = disk::Pending {
            drop: vec![disk::Revocation {
                range: (seq, seq),
                recording: None,
            }],
            ..Default::default()
        };
        disk::write(dir, &pending, None, now, &mut current.journal).unwrap();
        let remaining = std::fs::read(&path).unwrap();
        assert_eq!(remaining, if remove { vec![] } else { saved });
        assert_eq!(
            std::fs::read(obstruction.join("unrelated.json")).unwrap(),
            b"foreign"
        );
    }
}

/// The segment is already durable when removal of its old date fails. Keep the new rows too.
#[cfg(unix)]
#[test]
fn a_refused_date_cleanup_keeps_recording_without_inventing_a_gap() {
    use std::os::unix::fs::PermissionsExt;
    for isolated in [false, true] {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path();
        let base = ClusterTimeline::now();
        let day = 86_400_000;
        future_legacy_pair(dir, base);
        let sibling = dir.join("changes-000001.jsonl");
        std::fs::write(&sibling, b"").unwrap();
        skip_entry(Some(&sibling));
        let mut first = disk::load(dir, base + 6 * day);
        assert!(first.unreadable > 0);
        if isolated {
            disk::write(
                dir,
                &disk::Pending::default(),
                Some(&disk::State::default()),
                base + 6 * day,
                &mut first.journal,
            )
            .unwrap();
        }
        skip_entry(None);
        let now = base + 9 * day;
        let mut held = disk::load_for(dir, now, false);
        assert_eq!(held.rows.len(), 1);
        let folder = dir.join("recovered-times-v1");
        std::fs::set_permissions(&folder, std::fs::Permissions::from_mode(0o500)).unwrap();
        let mut next = series_row(event("new", "Normal", 1, now));
        next.seq = 3;
        let pending = disk::Pending {
            rows: vec![next],
            drop: vec![disk::Revocation {
                range: (2, 2),
                recording: None,
            }],
            ..Default::default()
        };
        let result = disk::write(
            dir,
            &pending,
            Some(&disk::State::default()),
            now,
            &mut held.journal,
        );
        std::fs::set_permissions(&folder, std::fs::Permissions::from_mode(0o700)).unwrap();
        result.unwrap();
        assert_eq!(held.journal.missed, 0, "isolated={isolated}");
        let after = disk::load(dir, now);
        assert_eq!(after.rows.len(), 1);
        assert_eq!(after.rows[0].id, "new");
    }
}

/// A redundant marker left on a read-only volume says nothing about the completeness of the read.
#[cfg(unix)]
#[test]
fn the_first_successful_repair_does_not_count_an_unremoved_date_as_a_read_gap() {
    use std::os::unix::fs::PermissionsExt;
    let root = tempfile::tempdir().unwrap();
    let dir = root.path();
    let now = ClusterTimeline::now();
    let day = 86_400_000;
    future_legacy_pair(dir, now);
    let sibling = dir.join("changes-000001.jsonl");
    std::fs::write(&sibling, b"").unwrap();
    skip_entry(Some(&sibling));
    assert_eq!(disk::load(dir, now + 6 * day).unreadable, 1);
    skip_entry(None);
    let dates = dir.join("recovered-times-v1");
    std::fs::set_permissions(&dates, std::fs::Permissions::from_mode(0o500)).unwrap();
    let saved = disk::load(dir, now + 9 * day);
    std::fs::set_permissions(&dates, std::fs::Permissions::from_mode(0o700)).unwrap();
    assert_eq!(saved.unreadable, 0);
    assert!(saved.blocked.is_none());
    assert_eq!(saved.rows.len(), 1);
    assert_eq!(saved.rows[0].id, "near");
}

/// If yesterday's date disappears between load and flush, today's row still reaches disk.
#[test]
fn losing_a_saved_date_between_load_and_flush_keeps_the_new_batch() {
    for isolated in [false, true] {
        interrupted_retirement(isolated, true);
    }
}

/// Append must not give an existing read-only segment its owner's write bit back.
#[test]
fn an_append_leaves_a_now_read_only_tail_untouched() {
    let dir = tempfile::tempdir().unwrap();
    let now = ClusterTimeline::now();
    let mut held = series_row(event("held", "Normal", 1, now));
    held.seq = 1;
    let mut new = series_row(event("new", "Normal", 1, now));
    new.seq = 2;
    let write = |row, journal: &mut disk::Journal| {
        disk::write(
            dir.path(),
            &disk::Pending {
                rows: vec![row],
                ..Default::default()
            },
            Some(&disk::State::default()),
            now,
            journal,
        )
    };
    write(held, &mut disk::Journal::default()).unwrap();
    let mut loaded = disk::load(dir.path(), now);
    let path = dir.path().join("normal-000001.jsonl");
    let bytes = std::fs::read(&path).unwrap();
    let writable = std::fs::metadata(&path).unwrap().permissions();
    let mut permissions = writable.clone();
    permissions.set_readonly(true);
    std::fs::set_permissions(&path, permissions).unwrap();
    let result = write(new, &mut loaded.journal);
    let kept_read_only = std::fs::metadata(&path).unwrap().permissions().readonly();
    std::fs::set_permissions(&path, writable).unwrap();
    result.unwrap();
    assert!(kept_read_only);
    assert_eq!(std::fs::read(&path).unwrap(), bytes);
    assert!(dir.path().join("normal-000002.jsonl").is_file());
    let saved = disk::load(dir.path(), now);
    let ids: Vec<_> = saved.rows.iter().map(|r| r.id.as_str()).collect();
    assert_eq!(ids, ["held", "new"]);
    assert_eq!(saved.unreadable, 0);
}

/// Read-only inputs must not be overwritten through a writable parent directory.
#[test]
fn losing_write_access_to_a_segment_after_load_keeps_the_new_batch() {
    for isolated in [false, true] {
        interrupted_retirement(isolated, false);
    }
}

fn interrupted_retirement(isolated: bool, broken_date: bool) {
    let root = tempfile::tempdir().unwrap();
    let dir = root.path();
    let base = ClusterTimeline::now();
    let day = 86_400_000;
    let path = future_legacy_pair(dir, base);
    let original = std::fs::read(&path).unwrap();
    let sibling = dir.join("changes-000001.jsonl");
    std::fs::write(&sibling, b"").unwrap();
    skip_entry(Some(&sibling));
    let mut first = disk::load(dir, base + 6 * day);
    if isolated {
        disk::write(
            dir,
            &disk::Pending::default(),
            Some(&disk::State::default()),
            base + 6 * day,
            &mut first.journal,
        )
        .unwrap();
    }
    skip_entry(None);
    let now = base + 9 * day;
    let mut held = disk::load_for(dir, now, false);
    assert_eq!(held.rows.len(), 1);
    assert_eq!(held.rows[0].id, "near");
    let date = std::fs::read_dir(dir.join("recovered-times-v1"))
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .find(|p| p.extension().is_some_and(|ext| ext == "json"))
        .unwrap();
    let valid = std::fs::read(&date).unwrap();
    let writable = std::fs::metadata(&path).unwrap().permissions();
    if broken_date {
        std::fs::write(&date, b"broken").unwrap();
    } else {
        let mut permissions = writable.clone();
        permissions.set_readonly(true);
        std::fs::set_permissions(&path, permissions).unwrap();
    }
    let mut next = series_row(event("new", "Normal", 1, now));
    next.seq = 3;
    let pending = disk::Pending {
        rows: vec![next],
        drop: vec![disk::Revocation {
            range: (2, 2),
            recording: None,
        }],
        ..Default::default()
    };
    let written = disk::write(
        dir,
        &pending,
        Some(&disk::State::default()),
        now,
        &mut held.journal,
    );
    if !broken_date {
        std::fs::set_permissions(&path, writable).unwrap();
    }
    written.unwrap();
    let delayed = disk::load_for(dir, now, false);
    assert_eq!(delayed.rows.iter().filter(|r| r.id == "new").count(), 1);
    if broken_date {
        assert!(delayed.unreadable > 0);
        std::fs::write(&date, &valid).unwrap();
    }
    assert!(
        std::fs::read(&path).unwrap() == original,
        "the source segment was overwritten"
    );
    for _ in 0..2 {
        let mut restored = disk::load(dir, now);
        assert_eq!(restored.unreadable, 0);
        let ids: Vec<_> = restored.rows.iter().map(|r| r.id.as_str()).collect();
        assert_eq!(
            ids,
            ["new"],
            "isolated={isolated}, broken_date={broken_date}"
        );
        disk::write(
            dir,
            &disk::Pending::default(),
            Some(&disk::State::default()),
            now,
            &mut restored.journal,
        )
        .unwrap();
    }
}

/// A damaged state in an older set must not veto a new cluster or preserve its predecessor's spans.
#[test]
fn failed_state_retirement_preserves_the_next_clusters_rows_and_privacy() {
    for isolated in [false, true] {
        let root = tempfile::tempdir().unwrap();
        let open = || holder(Some(root.path().to_path_buf()), true).0;
        let dir = disk::dir_of(root.path(), "kind");
        let first = open();
        let old = first.cluster("kind");
        old.seen_cluster("uid-a".into());
        old.spans(|spans, at| spans.begin(Source::Meta, at, Cover::default()));
        recorded(&old, "old-a");
        first.flush();
        if isolated {
            skip_entry(Some(&dir.join("changes-000001.jsonl")));
            recorded(&old, "old-tail");
            first.flush();
            skip_entry(None);
        }
        let state = dir.join("state.json");
        let valid = std::fs::read(&state).unwrap();
        let second = open();
        let cluster = second.cluster("kind");
        if !isolated {
            second.set_keep(false);
        }
        std::fs::write(&state, b"broken").unwrap();
        cluster.seen_cluster("uid-b".into());
        if !isolated {
            recorded(&cluster, "private-b");
            second.flush();
            assert_eq!(cluster.page(&query(Show::All)).keeping, Keeping::Off);
            second.set_keep(true);
        }
        recorded(&cluster, "new-b");
        second.flush();
        assert_eq!(cluster.page(&query(Show::All)).keeping, Keeping::Kept);
        assert_eq!(std::fs::read(&state).unwrap(), b"broken");
        std::fs::write(&state, &valid).unwrap();
        for _ in 0..2 {
            let restored = open();
            let cluster = restored.cluster("kind");
            cluster.seen_cluster("uid-b".into());
            let page = cluster.page(&query(Show::All));
            assert_eq!(placed(&page), (vec!["new-b".into()], vec![]));
            assert!(page.spans.meta.is_empty());
            restored.flush();
        }
    }
}

/// Removing one cluster's neighbour cannot change another event's first retention date.
#[test]
fn removing_a_neighbour_while_off_keeps_a_deferred_expiry() {
    for isolated in [false, true] {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path();
        let base = ClusterTimeline::now();
        let day = 86_400_000;
        let path = future_legacy_pair(dir, base);
        let sibling = dir.join("changes-000001.jsonl");
        std::fs::write(&sibling, b"").unwrap();
        skip_entry(Some(&sibling));
        let mut first = disk::load(dir, base + 6 * day);
        assert!(first.unreadable > 0);
        assert_eq!(first.rows.len(), 2);
        if isolated {
            disk::write(
                dir,
                &disk::Pending::default(),
                Some(&disk::State::default()),
                base + 6 * day,
                &mut first.journal,
            )
            .unwrap();
        }
        let expired = disk::load(dir, base + 8 * day);
        skip_entry(None);
        assert!(!expired.rows.iter().any(|r| r.id == "late"));
        let now = base + 9 * day;
        let mut off = disk::load_for(dir, now, false);
        assert_eq!(off.rows.len(), 1);
        assert_eq!(off.rows[0].id, "near");
        let drop = disk::Pending {
            drop: vec![disk::Revocation {
                range: (2, 2),
                recording: None,
            }],
            ..Default::default()
        };
        disk::write(dir, &drop, None, now, &mut off.journal).unwrap();
        let restored = disk::load_for(dir, now, false);
        assert_eq!(restored.unreadable, 0);
        assert!(
            restored.rows.is_empty(),
            "isolated={isolated}: {:?}",
            restored.rows
        );
        let kept = std::fs::read_to_string(path).unwrap();
        assert!(!kept.contains("near"));
        let late: Value = serde_json::from_str(kept.lines().next().unwrap()).unwrap();
        assert!(late["recordedAt"]
            .as_i64()
            .is_some_and(|at| at <= base + 600_000));
    }
}

/// A file name can be reused while the previous segment is still awaiting repair.
#[test]
fn a_saved_retention_date_only_applies_to_the_bytes_first_seen() {
    let root = tempfile::tempdir().unwrap();
    let dir = root.path();
    let base = ClusterTimeline::now();
    let day = 86_400_000;
    let path = future_legacy_pair(dir, base);
    let sibling = dir.join("changes-000001.jsonl");
    std::fs::write(&sibling, b"").unwrap();
    skip_entry(Some(&sibling));
    let first = disk::load(dir, base + 6 * day);
    skip_entry(None);
    assert!(first.unreadable > 0);
    let original = std::fs::read_to_string(&path).unwrap();
    let replace = |text: &str| {
        std::fs::write(&path, text).unwrap();
        std::fs::File::options()
            .write(true)
            .open(&path)
            .unwrap()
            .set_modified(std::time::UNIX_EPOCH + std::time::Duration::from_secs(2_147_483_647))
            .unwrap();
    };
    replace(&original.replace("late", "replacement"));
    let next = disk::load(dir, base + 9 * day);
    assert!(next.blocked.is_none());
    assert!(next.rows.iter().any(|r| r.id == "replacement"));
    replace(&original);
    let restored = disk::load(dir, base + 10 * day);
    assert!(restored.blocked.is_none());
    assert_eq!(restored.rows.len(), 1);
    assert_eq!(restored.rows[0].id, "near");
}

/// Losing the saved first date must not let an uncertain row silently restart its week.
#[test]
fn an_unreadable_first_date_keeps_the_input_and_reports_the_gap() {
    let root = tempfile::tempdir().unwrap();
    let dir = disk::dir_of(root.path(), "kind");
    crate::config::private_file::dir(&dir).unwrap();
    let base = ClusterTimeline::now();
    let day = 86_400_000;
    let path = future_legacy_pair(&dir, base);
    let sibling = dir.join("changes-000001.jsonl");
    std::fs::write(&sibling, b"").unwrap();
    let original = std::fs::read(&path).unwrap();
    skip_entry(Some(&sibling));
    let first = disk::load(&dir, base + 6 * day);
    skip_entry(None);
    assert!(first.unreadable > 0);
    let folder = dir.join("recovered-times-v1");
    let marker = std::fs::read_dir(&folder)
        .unwrap()
        .map(|f| f.unwrap().path())
        .find(|f| f.extension().is_some_and(|ext| ext == "json"))
        .unwrap();
    #[cfg(unix)]
    {
        assert_eq!(mode_of(&folder), 0o700);
        assert_eq!(mode_of(&marker), 0o600);
    }
    let prior = std::fs::read_to_string(&marker).unwrap();
    assert!(!prior.contains("late"));
    assert!(!prior.contains("near"));
    let size = disk::measure(root.path()).unwrap().0;
    assert_eq!(size, (original.len() + prior.len()) as u64);
    std::fs::write(&marker, b"broken").unwrap();
    let uncertain = disk::load(&dir, base + 9 * day);
    assert!(uncertain.blocked.is_some());
    assert!(uncertain.unreadable > 0);
    assert!(!uncertain.rows.iter().any(|r| r.id == "late"));
    assert_eq!(std::fs::read(&path).unwrap(), original);
    assert_eq!(std::fs::read(&marker).unwrap(), b"broken");
    let timelines = holder(Some(root.path().to_path_buf()), true).0;
    timelines.clear().unwrap();
    assert!(!folder.exists());
}

/// If the migration cannot be made durable, a later read cannot silently give a row a new age.
#[cfg(unix)]
#[test]
fn a_read_only_legacy_segment_keeps_its_bytes_and_reports_an_ambiguous_age() {
    use std::os::unix::fs::PermissionsExt;
    let root = tempfile::tempdir().unwrap();
    let dir = root.path();
    let base = ClusterTimeline::now();
    let path = future_legacy_pair(dir, base);
    let saved = std::fs::read(&path).unwrap();
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o400)).unwrap();
    std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o500)).unwrap();
    let seen = disk::load(dir, base + 9 * 86_400_000);
    std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700)).unwrap();
    assert!(!dir.join("recovered-times-v1").exists());
    let intact = std::fs::read(&path).unwrap();
    let mode = mode_of(&path);
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600)).unwrap();
    assert_eq!(intact, saved);
    assert_eq!(mode, 0o400);
    assert!(seen.blocked.is_some());
    assert!(seen.unreadable > 0);
    assert!(!seen.rows.iter().any(|r| r.id == "late"));
}

/// A first read cannot repopulate the in-memory history while Clear is
/// removing a cluster not yet visible to its cache walk.
#[test]
fn a_cold_read_waits_for_the_clear_in_progress() {
    let root = tempfile::tempdir().unwrap();
    let first = holder(Some(root.path().to_path_buf()), true).0;
    recorded(&first.cluster("kind"), "old");
    first.flush();
    let again = holder(Some(root.path().to_path_buf()), true).0;
    let clearing = again.io.lock();
    let (started, reading) = std::sync::mpsc::channel();
    let (published, rows) = std::sync::mpsc::channel();
    let reader = again.clone();
    let thread = std::thread::spawn(move || {
        started.send(()).unwrap();
        published.send(reader.cluster("kind")).unwrap();
    });
    reading.recv().unwrap();
    let early = rows.recv_timeout(std::time::Duration::from_millis(100));
    disk::clear(root.path()).unwrap();
    drop(clearing);
    let loaded = early.unwrap_or_else(|_| {
        rows.recv_timeout(std::time::Duration::from_secs(2))
            .unwrap()
    });
    thread.join().unwrap();
    assert!(loaded.page(&query(Show::All)).rows.is_empty());
    assert!(again
        .cluster("kind")
        .page(&query(Show::All))
        .rows
        .is_empty());
}

/// Closing the app between writer ticks must persist the last row,
/// without waiting for a background tick that can no longer run.
#[tokio::test]
async fn a_normal_quit_saves_the_last_changes() {
    let root = tempfile::tempdir().unwrap();
    let mut state = crate::state::AppState::new().unwrap();
    state.timeline = holder(Some(root.path().to_path_buf()), true).0;
    let cluster = state.timeline.cluster("kind");
    cluster.seen_cluster("uid-a".into());
    recorded(&cluster, "last");
    crate::quit::WayOut::of(&state).take().await;
    let restored = holder(Some(root.path().to_path_buf()), true)
        .0
        .cluster("kind");
    restored.seen_cluster("uid-a".into());
    assert_eq!(
        placed(&restored.page(&query(Show::All))),
        (vec!["last".into()], vec![])
    );
}

/// The signal handler has already waited for persistence. The window's
/// exit callback must return immediately, even when the disk is busy.
#[tokio::test]
async fn a_second_exit_callback_does_not_wait_for_the_disk_again() {
    let mut state = crate::state::AppState::new().unwrap();
    state.timeline = holder(None, false).0;
    state.timeline.cluster("kind");
    crate::quit::WayOut::of(&state).take().await;
    let second = crate::quit::WayOut::of(&state);
    let _busy = state.timeline.io.lock();
    assert!(futures::FutureExt::now_or_never(second.take()).is_some());
}

/// Yesterday's rows are there after a restart, and the span that was open
/// ends where the app last ran. Fails if either is lost or the span runs on.
#[test]
fn a_restart_reads_back_the_rows_and_ends_the_open_span() {
    let root = tempfile::tempdir().unwrap();
    let now = ClusterTimeline::now();
    {
        let (timelines, _rx) = holder(Some(root.path().to_path_buf()), true);
        let cluster = timelines.cluster("kind");
        cluster.seen_cluster("uid-a".into());
        cluster.change(change("1", now, "Deployment", Some("shop"), "api"));
        cluster.event(event("e1", "Warning", 3, now), now);
        cluster.spans(|spans, at| spans.begin(Source::Followed, at, Cover::default()));
        timelines.flush();
    }
    let (timelines, _rx) = holder(Some(root.path().to_path_buf()), true);
    let cluster = timelines.cluster("kind");
    assert!(!cluster.seen_cluster("uid-a".into()));
    let page = cluster.page(&query(Show::All));
    assert_eq!(page.rows.len(), 2);
    assert_eq!(page.unreadable, 0);
    let span = &page.spans.followed[0];
    assert_eq!(span.to, Some(span.seen_at));
    assert_eq!(page.keeping, Keeping::Kept);
    assert!(page.newest >= 2);
}

/// A line the app could not read is skipped and counted, not a reason to
/// lose the rest. Fails if one bad line empties the timeline or goes unsaid.
#[test]
fn an_unreadable_line_is_skipped_and_counted() {
    let root = tempfile::tempdir().unwrap();
    let now = ClusterTimeline::now();
    {
        let (timelines, _rx) = holder(Some(root.path().to_path_buf()), true);
        timelines
            .cluster("kind")
            .change(change("1", now, "Deployment", Some("shop"), "api"));
        timelines.flush();
    }
    let segment = disk::dir_of(root.path(), "kind").join("changes-000001.jsonl");
    crate::config::private_file::append(&segment, b"{not json\n").unwrap();
    let (timelines, _rx) = holder(Some(root.path().to_path_buf()), true);
    let page = timelines.cluster("kind").page(&query(Show::All));
    assert_eq!((page.rows.len(), page.unreadable), (1, 1));
}

/// A machine with no data folder keeps nothing between restarts. Fails if
/// the timeline says it is kept while there is nowhere to keep it.
#[test]
fn with_no_data_folder_keeping_on_is_said_to_keep_nothing() {
    let (timelines, _rx) = holder(None, true);
    let cluster = timelines.cluster("kind");
    assert_eq!(cluster.page(&query(Show::All)).keeping, Keeping::Nowhere);
    timelines.set_keep(false);
    assert_eq!(cluster.page(&query(Show::All)).keeping, Keeping::Off);
    timelines.set_keep(true);
    assert_eq!(cluster.page(&query(Show::All)).keeping, Keeping::Nowhere);
}

/// Two switches of keeping that meet: one saves on, the other saves off and
/// applies it, then the first applies on. Fails if the file and the app end
/// up disagreeing, which keeps writing a timeline the reader turned off.
#[tokio::test]
async fn two_keeping_switches_that_meet_end_as_the_file_says() {
    let (timelines, _rx) = holder(None, false);
    let saved = Arc::new(Mutex::new(None));
    let slow = {
        let saved = saved.clone();
        async move {
            *saved.lock() = Some(true);
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
            Ok::<(), ()>(())
        }
    };
    let fast = {
        let saved = saved.clone();
        async move {
            *saved.lock() = Some(false);
            Ok::<(), ()>(())
        }
    };
    let first = {
        let timelines = timelines.clone();
        tokio::spawn(async move { timelines.keep_saved(true, slow).await })
    };
    tokio::time::sleep(std::time::Duration::from_millis(5)).await;
    timelines.keep_saved(false, fast).await.unwrap();
    first.await.unwrap().unwrap();
    assert_eq!(*saved.lock(), Some(timelines.keeps()));
}

/// Settings › Clear pressed while a flush had taken what to write: the
/// write recreated the folder with the rows just cleared. Fails if what was
/// taken before a clear reaches the disk after it.
#[test]
fn what_a_flush_took_before_a_clear_is_not_written_after_it() {
    let root = tempfile::tempdir().unwrap();
    let (timelines, _rx) = holder(Some(root.path().to_path_buf()), true);
    let cluster = timelines.cluster("kind");
    cluster.change(change(
        "1",
        ClusterTimeline::now(),
        "Deployment",
        Some("shop"),
        "api",
    ));
    let taken = Timelines::take(&cluster, true);
    timelines.clear().unwrap();
    timelines.write(&cluster, true, taken);
    let (again, _rx) = holder(Some(root.path().to_path_buf()), true);
    assert!(again
        .cluster("kind")
        .page(&query(Show::All))
        .rows
        .is_empty());
}

/// Another cluster under the name, and the folder of the one before would
/// not go. Fails if the wipe is forgotten after the failure, so the next
/// write puts the new cluster's name on the old cluster's rows.
#[cfg(unix)]
#[test]
fn a_wipe_that_failed_is_done_on_the_next_write() {
    use std::os::unix::fs::PermissionsExt;
    let root = tempfile::tempdir().unwrap();
    let (timelines, _rx) = holder(Some(root.path().to_path_buf()), true);
    let cluster = timelines.cluster("kind");
    cluster.seen_cluster("uid-a".into());
    cluster.change(change(
        "old",
        ClusterTimeline::now(),
        "Deployment",
        Some("shop"),
        "api",
    ));
    timelines.flush();
    let dir = disk::dir_of(root.path(), "kind");
    let mode = |mode| std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(mode));
    assert!(cluster.seen_cluster("uid-b".into()));
    mode(0o500).unwrap();
    timelines.flush();
    mode(0o700).unwrap();
    assert!(matches!(
        cluster.page(&query(Show::All)).keeping,
        Keeping::Failed { .. }
    ));
    cluster.change(change(
        "new",
        ClusterTimeline::now(),
        "Deployment",
        Some("shop"),
        "api",
    ));
    timelines.flush();
    let (again, _rx) = holder(Some(root.path().to_path_buf()), true);
    let ids: Vec<String> = again
        .cluster("kind")
        .page(&query(Show::All))
        .rows
        .iter()
        .map(|row| row.id.clone())
        .collect();
    assert_eq!(
        ids,
        ["new"],
        "the old cluster's row read back as this one's"
    );
}

/// Keeping off on a busy cluster: every flush dropped rows, and each left a
/// stretch of its own, eighty thousand a day walked on every flush. Fails if
/// stretches that meet are not one.
#[test]
fn stretches_not_kept_that_meet_are_one() {
    let root = tempfile::tempdir().unwrap();
    let (timelines, _rx) = holder(Some(root.path().to_path_buf()), false);
    let cluster = timelines.cluster("kind");
    for n in 0..50 {
        cluster.change(change(
            &n.to_string(),
            ClusterTimeline::now(),
            "Deployment",
            Some("shop"),
            "api",
        ));
        timelines.flush();
    }
    assert_eq!(cluster.inner.lock().unkept.len(), 1);
}

/// The client behind the name changed each time `kube-system` was read:
/// rows checked against cluster A stayed "this cluster's" while the name now
/// led to another. Fails if what is held is not said to be unsettled, or a
/// read that settles it does not clear it.
#[test]
fn rows_held_when_the_cluster_could_not_be_settled_are_said_to_be() {
    let (timelines, _rx) = holder(None, false);
    let cluster = timelines.cluster("kind");
    cluster.seen_cluster("uid-a".into());
    cluster.spans(|spans, now| spans.begin(Source::Followed, now, Cover::default()));
    timelines.client_replaced("kind");
    cluster.handed_over();
    cluster.unsettled();
    assert_eq!(
        cluster.page(&query(Show::All)).identity,
        Identity::Unsettled
    );
    assert!(!cluster.seen_cluster("uid-a".into()));
    assert_eq!(cluster.page(&query(Show::All)).identity, Identity::Known);
}

/// A reconnect and an inconclusive check can both precede the first
/// row. The next connection must still see that uncertainty.
#[test]
fn an_empty_history_remembers_a_replacement_and_an_unsettled_check() {
    let (timelines, _rx) = holder(None, false);
    let cluster = timelines.cluster("kind");
    cluster.seen_cluster("uid-a".into());
    timelines.client_replaced("kind");
    assert_eq!(cluster.inner.lock().checked, Identity::NotChecked);
    cluster.unsettled();
    assert_eq!(cluster.inner.lock().checked, Identity::Unsettled);
    recorded(&cluster, "during");
    cluster.handed_over();
    assert_eq!(
        cluster.page(&query(Show::All)).identity,
        Identity::Unsettled
    );
    assert_eq!(
        placed(&cluster.page(&query(Show::All))),
        (vec![], vec!["during".into()])
    );
}

/// Two follows met: one settled the cluster through the client held, the
/// other's three reads each went through a client already replaced. Fails
/// if the second call's failure turns that check into "perhaps another".
#[test]
fn a_check_through_the_client_held_outlasts_another_call_that_could_not_settle() {
    let (timelines, _rx) = holder(None, false);
    let cluster = timelines.cluster("kind");
    cluster.spans(|spans, now| spans.begin(Source::Followed, now, Cover::default()));
    timelines.client_replaced("kind");
    cluster.handed_over();
    cluster.seen_cluster("uid-a".into());
    cluster.unsettled();
    assert_eq!(cluster.page(&query(Show::All)).identity, Identity::Known);
}

/// The ids of a page's rows a connection read to be this cluster recorded,
/// and of the rest, each sorted.
fn placed(page: &TimelinePage) -> (Vec<String>, Vec<String>) {
    let vouched = |seq: u64| {
        page.vouched
            .iter()
            .any(|stretch| seq >= stretch.first && stretch.last.is_none_or(|last| seq <= last))
    };
    let (mut sure, mut unsure): (Vec<String>, Vec<String>) = (Vec::new(), Vec::new());
    for row in &page.rows {
        if vouched(row.seq) {
            sure.push(row.id.clone());
        } else {
            unsure.push(row.id.clone());
        }
    }
    sure.sort();
    unsure.sort();
    (sure, unsure)
}

fn recorded(cluster: &ClusterTimeline, id: &str) {
    cluster.change(change(
        id,
        ClusterTimeline::now(),
        "Deployment",
        Some("shop"),
        "api",
    ));
}

/// Reconnected to a cluster whose `kube-system` was refused, recorded, and
/// restarted on the old cluster: the rows the refused connection recorded
/// were written under the old uid and read back as its history. Fails if a
/// later run vouches for rows no read placed.
#[test]
fn rows_a_refused_connection_recorded_are_not_the_old_clusters_in_a_later_run() {
    let root = tempfile::tempdir().unwrap();
    {
        let (timelines, _rx) = holder(Some(root.path().to_path_buf()), true);
        let cluster = timelines.cluster("kind");
        cluster.seen_cluster("uid-a".into());
        recorded(&cluster, "before");
        timelines.client_replaced("kind");
        cluster.handed_over();
        cluster.not_identified("forbidden".into());
        recorded(&cluster, "after");
        timelines.flush();
    }
    let (timelines, _rx) = holder(Some(root.path().to_path_buf()), true);
    let cluster = timelines.cluster("kind");
    assert!(!cluster.seen_cluster("uid-a".into()));
    assert_eq!(
        placed(&cluster.page(&query(Show::All))),
        (vec!["before".to_string()], vec!["after".to_string()])
    );
}

/// A reader who never could read `kube-system`, restarted where it can:
/// every row was adopted as the first cluster read's. Fails if they are
/// called its, or let go.
#[test]
fn rows_no_read_ever_placed_are_kept_and_not_adopted_by_the_first_cluster_read() {
    let root = tempfile::tempdir().unwrap();
    {
        let (timelines, _rx) = holder(Some(root.path().to_path_buf()), true);
        let cluster = timelines.cluster("kind");
        cluster.not_identified("forbidden".into());
        recorded(&cluster, "kept");
        timelines.flush();
    }
    let (timelines, _rx) = holder(Some(root.path().to_path_buf()), true);
    let cluster = timelines.cluster("kind");
    assert!(!cluster.seen_cluster("uid-a".into()));
    assert_eq!(
        placed(&cluster.page(&query(Show::All))),
        (vec![], vec!["kept".to_string()])
    );
}

/// Read, then a connection that could not read, then read again: fails if
/// the stretch in between is vouched for, or either read stretch is not,
/// in this run or the next.
#[test]
fn a_connection_that_could_not_read_leaves_the_read_ones_around_it_placed() {
    let root = tempfile::tempdir().unwrap();
    let expected = (
        vec!["one".to_string(), "three".to_string()],
        vec!["two".to_string()],
    );
    {
        let (timelines, _rx) = holder(Some(root.path().to_path_buf()), true);
        let cluster = timelines.cluster("kind");
        cluster.seen_cluster("uid-a".into());
        recorded(&cluster, "one");
        timelines.client_replaced("kind");
        cluster.handed_over();
        cluster.not_identified("forbidden".into());
        recorded(&cluster, "two");
        timelines.client_replaced("kind");
        cluster.handed_over();
        cluster.seen_cluster("uid-a".into());
        recorded(&cluster, "three");
        assert_eq!(placed(&cluster.page(&query(Show::All))), expected);
        timelines.flush();
    }
    let (timelines, _rx) = holder(Some(root.path().to_path_buf()), true);
    let cluster = timelines.cluster("kind");
    cluster.seen_cluster("uid-a".into());
    assert_eq!(placed(&cluster.page(&query(Show::All))), expected);
}

/// Event time comes from the cluster. A fast clock can keep a row in
/// the window longer than the connection that recorded it.
#[test]
fn an_event_outliving_its_connection_stays_placed_after_a_restart() {
    let root = tempfile::tempdir().unwrap();
    let now = ClusterTimeline::now();
    {
        let (timelines, _rx) = holder(Some(root.path().to_path_buf()), true);
        let cluster = timelines.cluster("kind");
        cluster.seen_cluster("uid-a".into());
        let ended = now - KEEP_FOR_MS - 60_000;
        cluster.event(event("late", "Warning", 1, ended + 300_000), ended);
        {
            let mut inner = cluster.inner.lock();
            inner.current.from = ended - 10_000;
            inner.reconnected(ended);
        }
        cluster.seen_cluster("uid-a".into());
        cluster.event(event("recent", "Warning", 1, now), now);
        timelines.flush();
        assert_eq!(
            placed(&cluster.page(&query(Show::Warnings))),
            (vec!["late".into(), "recent".into()], vec![])
        );
    }
    let (timelines, _rx) = holder(Some(root.path().to_path_buf()), true);
    let cluster = timelines.cluster("kind");
    cluster.seen_cluster("uid-a".into());
    timelines.flush();
    assert_eq!(
        placed(&cluster.page(&query(Show::Warnings))),
        (vec!["late".into(), "recent".into()], vec![])
    );
    timelines.client_replaced("kind");
    assert!(cluster.seen_cluster("uid-b".into()));
    assert!(cluster.page(&query(Show::Warnings)).rows.is_empty());
}

fn backdated_events(root: &std::path::Path) -> Arc<Timelines> {
    let (timelines, _rx) = holder(Some(root.to_owned()), true);
    let cluster = timelines.cluster("kind");
    let ended = ClusterTimeline::now() - KEEP_FOR_MS - 60_000;
    cluster.seen_cluster("uid-a".into());
    cluster.event(event("late", "Warning", 1, ended + 300_000), ended);
    cluster.event(event("expired", "Normal", 1, ended), ended);
    {
        let mut inner = cluster.inner.lock();
        inner.current.from = ended - 10_000;
        inner.reconnected(ended);
    }
    timelines.flush();
    let dir = disk::dir_of(root, "kind");
    // The older writer kept this entire file until its next sweep.
    let mut expired = series_row(event("expired", "Normal", 1, ended));
    expired.seq = 2;
    crate::config::private_file::write(
        &dir.join("normal-000001.jsonl"),
        format!("{}\n", serde_json::to_string(&expired).unwrap()).as_bytes(),
    )
    .unwrap();
    let at = std::time::UNIX_EPOCH + std::time::Duration::from_millis(ended.try_into().unwrap());
    for name in ["warnings-000001.jsonl", "normal-000001.jsonl"] {
        std::fs::File::options()
            .write(true)
            .open(dir.join(name))
            .unwrap()
            .set_modified(at)
            .unwrap();
    }
    timelines
}

fn set_segment_ms(path: &std::path::Path, at: i64) {
    std::fs::File::options()
        .write(true)
        .open(path)
        .unwrap()
        .set_modified(
            std::time::UNIX_EPOCH + std::time::Duration::from_millis(at.try_into().unwrap()),
        )
        .unwrap();
}

fn segment_ms(path: &std::path::Path) -> i64 {
    std::fs::metadata(path)
        .unwrap()
        .modified()
        .unwrap()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis()
        .try_into()
        .unwrap()
}

/// The previous release skips and removes a whole segment by its modification time.
#[test]
fn reopening_an_old_segment_protects_the_current_event_without_extending_observation() {
    let root = tempfile::tempdir().unwrap();
    drop(backdated_events(root.path()));
    let dir = disk::dir_of(root.path(), "kind");
    let warning = dir.join("warnings-000001.jsonl");
    let expired = dir.join("normal-000001.jsonl");
    let before = std::fs::read(dir.join("state.json")).unwrap();
    let ended = segment_ms(&expired);
    let loaded = disk::load(&dir, ClusterTimeline::now());
    assert_eq!(loaded.rows.len(), 1);
    assert_eq!(loaded.rows[0].id, "late");
    assert_eq!(segment_ms(&warning), loaded.rows[0].at);
    assert_eq!(segment_ms(&expired), ended);
    assert_eq!(std::fs::read(dir.join("state.json")).unwrap(), before);
}

/// Appending to the same file resets its timestamp to this machine's clock.
#[test]
fn a_newer_event_keeps_both_classes_visible_after_an_older_append() {
    let root = tempfile::tempdir().unwrap();
    let timelines = holder(Some(root.path().to_path_buf()), true).0;
    let cluster = timelines.cluster("kind");
    let dir = disk::dir_of(root.path(), "kind");
    let now = ClusterTimeline::now();
    for at in [now + 600_000, now] {
        for kind in ["Warning", "Normal"] {
            cluster.event(event(&format!("{kind}-{at}"), kind, 1, at), now);
        }
        timelines.flush();
        for name in ["warnings-000001.jsonl", "normal-000001.jsonl"] {
            assert_eq!(segment_ms(&dir.join(name)), now + 600_000, "{name}");
        }
    }
}

/// Removing a different cluster's row replaces the file even with keeping off.
#[test]
fn rewriting_a_segment_dates_only_the_events_that_remain() {
    let root = tempfile::tempdir().unwrap();
    let now = ClusterTimeline::now();
    let mut first = series_row(event("kept", "Normal", 1, now + 300_000));
    first.seq = 1;
    let mut second = series_row(event("removed", "Normal", 1, now + 600_000));
    second.seq = 2;
    let mut times = disk::Journal::default();
    let mut pending = disk::Pending {
        rows: vec![first, second],
        ..Default::default()
    };
    disk::write(
        root.path(),
        &pending,
        Some(&disk::State::default()),
        now,
        &mut times,
    )
    .unwrap();
    pending.rows.clear();
    pending.drop.push(disk::Revocation {
        range: (2, 2),
        recording: None,
    });
    disk::write(root.path(), &pending, None, now, &mut times).unwrap();
    let segment = root.path().join("normal-000001.jsonl");
    assert_eq!(segment_ms(&segment), now + 300_000);
    let loaded = disk::load(root.path(), now);
    assert_eq!(loaded.rows.len(), 1);
    assert_eq!(loaded.rows[0].id, "kept");
}

/// A bad timestamp must neither mask a recoverable row nor pin the segment forever.
#[test]
fn an_invalid_event_instant_is_reported_without_hiding_its_neighbour() {
    let root = tempfile::tempdir().unwrap();
    let now = ClusterTimeline::now();
    let good = series_row(event("ok", "Warning", 1, now + 600_000));
    let mut bad = series_row(event("bad", "Warning", 1, now));
    bad.at = i64::MAX;
    let path = root.path().join("warnings-000001.jsonl");
    std::fs::write(
        &path,
        format!(
            "{}\n{}\n",
            serde_json::to_string(&good).unwrap(),
            serde_json::to_string(&bad).unwrap()
        ),
    )
    .unwrap();
    // A legacy row's ten minutes start at the file's mtime, which can lag the wall clock.
    for (written, expected) in [(now - 1, now - 1), (now, now + 600_000)] {
        set_segment_ms(&path, written);
        let loaded = disk::load(root.path(), now);
        assert_eq!(loaded.unreadable, 1);
        assert_eq!(loaded.rows, std::slice::from_ref(&good));
        assert_eq!(segment_ms(&path), expected);
    }
}

/// A malformed instant must fail before it can pin an otherwise valid segment.
#[test]
fn an_unrepresentable_event_time_is_not_appended() {
    let dir = tempfile::tempdir().unwrap();
    let now = ClusterTimeline::now();
    let mut row = series_row(event("bad", "Warning", 1, now));
    row.at = i64::MAX;
    let pending = disk::Pending {
        rows: vec![row],
        ..Default::default()
    };
    let result = disk::write(
        dir.path(),
        &pending,
        Some(&disk::State::default()),
        now,
        &mut disk::Journal::default(),
    );
    assert!(result.is_err());
    assert!(!dir.path().join("warnings-000001.jsonl").exists());
}

/// Reopening the repaired file must not bring its expired rows back into the window.
#[test]
fn a_current_event_does_not_revive_its_expired_neighbour_on_the_second_open() {
    let root = tempfile::tempdir().unwrap();
    let now = ClusterTimeline::now();
    let mut late = series_row(event("late", "Normal", 1, now - KEEP_FOR_MS + 300_000));
    late.seq = 1;
    let mut old = series_row(event("expired", "Normal", 1, now - KEEP_FOR_MS - 300_000));
    old.seq = 2;
    let path = root.path().join("normal-000001.jsonl");
    std::fs::write(
        &path,
        format!(
            "{}\n{}\n",
            serde_json::to_string(&late).unwrap(),
            serde_json::to_string(&old).unwrap()
        ),
    )
    .unwrap();
    std::fs::File::options()
        .write(true)
        .open(&path)
        .unwrap()
        .set_modified(
            std::time::UNIX_EPOCH + std::time::Duration::from_millis(old.at.try_into().unwrap()),
        )
        .unwrap();
    for _ in 0..2 {
        let loaded = disk::load(root.path(), now);
        let mut store = Store::default();
        store.restore(loaded.rows, loaded.let_go, now);
        assert!(store.holds(&late));
        assert!(!store.holds(&old));
        assert_eq!(
            store.newest(),
            old.seq,
            "do not reuse a number still on disk"
        );
        assert_eq!(segment_ms(&path), late.at);
    }
}

const LAST_SECOND_OF_9999: i64 = 253_402_300_799_000;

fn event_segment(dir: &std::path::Path, at: i64) -> std::path::PathBuf {
    let path = dir.join("normal-000001.jsonl");
    let mut row = series_row(event("late", "Normal", 1, at));
    row.seq = 1;
    std::fs::write(&path, format!("{}\n", serde_json::to_string(&row).unwrap())).unwrap();
    path
}

/// An appendable file may still refuse an explicit timestamp, including the last second of 9999.
#[test]
fn a_refused_timestamp_does_not_stop_later_writes_or_the_next_session() {
    disk::SET_TIME_AS.set(Some(Err(std::io::ErrorKind::PermissionDenied)));
    let root = tempfile::tempdir().unwrap();
    let now = ClusterTimeline::now();
    let open = || holder(Some(root.path().to_path_buf()), true).0;
    for (step, id) in ["far", "after", "restart"].into_iter().enumerate() {
        let timelines = open();
        let cluster = timelines.cluster("kind");
        cluster.seen_cluster("uid-a".into());
        let at = if step == 0 { LAST_SECOND_OF_9999 } else { now };
        cluster.event(event(id, "Warning", 1, at), now);
        recorded(&cluster, &format!("change-{step}"));
        timelines.flush();
        assert_eq!(cluster.page(&query(Show::All)).keeping, Keeping::Kept);
        let saved = disk::load(&disk::dir_of(root.path(), "kind"), now);
        assert!(saved.blocked.is_none());
        assert_eq!(saved.unreadable, 0);
        assert_eq!(saved.rows.len(), 2 * (step + 1));
        assert!(saved.rows.iter().any(|row| row.id == id));
        assert_eq!(saved.identity.as_deref(), Some("uid-a"));
    }
}

/// A filesystem that reports success but clips the date cannot decide whether a row is current.
#[test]
fn a_clipped_timestamp_keeps_an_old_segment_until_its_last_event_expires() {
    let root = tempfile::tempdir().unwrap();
    let dir = root.path();
    let now = ClusterTimeline::now();
    let path = event_segment(dir, LAST_SECOND_OF_9999);
    let before = segment_ms(&path);
    let clipped = std::time::UNIX_EPOCH + std::time::Duration::from_secs(2_147_483_647);
    disk::SET_TIME_AS.set(Some(Ok(clipped)));
    let later = now + KEEP_FOR_MS + 60_000;
    let mut loaded = disk::load(dir, later);
    assert!(loaded.blocked.is_none());
    assert_eq!(loaded.unreadable, 0);
    assert_eq!(loaded.rows.len(), 1);
    assert_eq!(loaded.rows[0].at, LAST_SECOND_OF_9999);
    assert_eq!(segment_ms(&path), before);
    let flush = |now, times: &mut disk::Journal| {
        disk::write(
            dir,
            &disk::Pending::default(),
            Some(&disk::State::default()),
            now,
            times,
        )
        .unwrap()
    };
    flush(later, &mut loaded.journal);
    assert!(path.exists());
    assert_eq!(disk::load(dir, later).rows.len(), 1);
    let loss = flush(LAST_SECOND_OF_9999 + KEEP_FOR_MS + 1, &mut loaded.journal);
    assert!(!path.exists());
    assert!(loss.normal.is_none());
}

/// A failed verification after a successful set cannot block the next append.
#[test]
fn an_unreadable_timestamp_after_repair_preserves_the_original_date_and_the_next_row() {
    let root = tempfile::tempdir().unwrap();
    let dir = root.path();
    let now = ClusterTimeline::now();
    let path = event_segment(dir, now + 600_000);
    set_segment_ms(&path, now);
    let before = segment_ms(&path);
    disk::FAIL_TIME_CHECK.set(true);
    let mut loaded = disk::load(dir, now);
    assert!(loaded.blocked.is_none());
    assert_eq!(loaded.unreadable, 0);
    assert_eq!(segment_ms(&path), before);
    let mut next = series_row(event("next", "Normal", 1, now));
    next.seq = 2;
    let pending = disk::Pending {
        rows: vec![next],
        ..Default::default()
    };
    disk::write(
        dir,
        &pending,
        Some(&disk::State::default()),
        now,
        &mut loaded.journal,
    )
    .unwrap();
    let saved = disk::load(dir, now);
    assert!(saved.blocked.is_none());
    assert_eq!(
        saved
            .rows
            .iter()
            .map(|row| row.id.as_str())
            .collect::<Vec<_>>(),
        ["late", "next"]
    );
}

/// Dropping another cluster's rows must finish even when the remaining timestamp is out of range.
#[test]
fn an_unsupported_timestamp_does_not_abort_removal_of_another_clusters_rows() {
    let root = tempfile::tempdir().unwrap();
    let dir = root.path();
    let now = ClusterTimeline::now();
    let path = event_segment(dir, LAST_SECOND_OF_9999);
    let mut discarded = series_row(event("other", "Normal", 1, now));
    discarded.seq = 2;
    crate::config::private_file::append(
        &path,
        format!("{}\n", serde_json::to_string(&discarded).unwrap()).as_bytes(),
    )
    .unwrap();
    disk::SET_TIME_AS.set(Some(Err(std::io::ErrorKind::Unsupported)));
    let mut times = disk::Journal::default();
    let pending = disk::Pending {
        drop: vec![disk::Revocation {
            range: (2, 2),
            recording: None,
        }],
        ..Default::default()
    };
    disk::write(dir, &pending, None, now, &mut times).unwrap();
    assert_eq!(disk::last_event(&times, &path), Some(LAST_SECOND_OF_9999));
    let saved = disk::load(dir, now);
    assert!(saved.blocked.is_none());
    assert_eq!(saved.unreadable, 0);
    assert_eq!(saved.rows.len(), 1);
    assert_eq!(saved.rows[0].id, "late");
}

/// A read-only disk can return the event but cannot make a rollback safe.
#[cfg(unix)]
#[test]
fn a_file_reopened_for_append_after_failed_timestamp_repair_can_still_record() {
    use std::os::unix::fs::PermissionsExt;
    let root = tempfile::tempdir().unwrap();
    drop(backdated_events(root.path()));
    let dir = disk::dir_of(root.path(), "kind");
    let path = dir.join("warnings-000001.jsonl");
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o400)).unwrap();
    let timelines = holder(Some(root.path().to_path_buf()), true).0;
    let cluster = timelines.cluster("kind");
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600)).unwrap();
    cluster.seen_cluster("uid-a".into());
    let page = cluster.page(&query(Show::Warnings));
    assert_eq!(placed(&page).0, ["late"]);
    assert_eq!(page.unreadable, 0);
    assert_eq!(page.keeping, Keeping::Kept);
    let now = ClusterTimeline::now();
    cluster.event(event("next", "Warning", 1, now), now);
    timelines.flush();
    let saved = disk::load(&dir, now);
    assert!(saved.blocked.is_none());
    assert!(saved.rows.iter().any(|row| row.id == "next"));
}

/// Opening a timeline must never change a file outside it through a segment symlink.
#[cfg(unix)]
#[test]
fn a_link_in_place_of_an_event_segment_cannot_redate_an_unrelated_file() {
    let root = tempfile::tempdir().unwrap();
    let now = ClusterTimeline::now();
    let outside = root.path().join("outside");
    let dir = root.path().join("journal");
    std::fs::create_dir(&dir).unwrap();
    let row = series_row(event("late", "Warning", 1, now + 600_000));
    std::fs::write(&outside, serde_json::to_vec(&row).unwrap()).unwrap();
    set_segment_ms(&outside, now);
    let before = segment_ms(&outside);
    std::os::unix::fs::symlink(&outside, dir.join("warnings-000001.jsonl")).unwrap();
    let loaded = disk::load(&dir, now);
    assert!(loaded.blocked.is_some());
    assert_eq!(segment_ms(&outside), before);
}

/// A single event in an old segment may still be in the requested week.
#[test]
fn old_event_files_are_read_by_their_rows_time() {
    let root = tempfile::tempdir().unwrap();
    drop(backdated_events(root.path()));
    let (again, _rx) = holder(Some(root.path().to_path_buf()), true);
    let cluster = again.cluster("kind");
    cluster.seen_cluster("uid-a".into());
    assert_eq!(
        placed(&cluster.page(&query(Show::All))),
        (vec!["late".into()], vec![])
    );
    again.flush();
    assert!(disk::dir_of(root.path(), "kind")
        .join("warnings-000001.jsonl")
        .exists());
}

/// Pruning during an unrelated write cannot discard a later event in
/// a segment that has not been appended to for a week.
#[test]
fn a_flush_keeps_an_old_segment_only_while_an_event_still_reaches_the_window() {
    let root = tempfile::tempdir().unwrap();
    let timelines = backdated_events(root.path());
    let dir = disk::dir_of(root.path(), "kind");
    let warning = dir.join("warnings-000001.jsonl");
    let latest = segment_ms(&warning) + 300_000;
    std::fs::write(dir.join("warnings-000002.jsonl"), b"").unwrap();
    recorded(&timelines.cluster("kind"), "change");
    timelines.flush();
    assert!(warning.exists());
    assert_eq!(segment_ms(&warning), latest);
    assert!(!dir.join("normal-000001.jsonl").exists());
}

/// Another cluster under the name: what was read to be the old one goes,
/// and what no read placed stays. Fails if the old cluster's rows outlive
/// the turn, or the unplaced ones are let go or called the new one's.
#[test]
fn another_cluster_lets_go_of_the_old_ones_rows_and_keeps_the_unplaced() {
    let (timelines, _rx) = holder(None, false);
    let cluster = timelines.cluster("kind");
    cluster.seen_cluster("uid-a".into());
    recorded(&cluster, "one");
    timelines.client_replaced("kind");
    cluster.handed_over();
    cluster.not_identified("forbidden".into());
    recorded(&cluster, "two");
    timelines.client_replaced("kind");
    cluster.handed_over();
    assert!(cluster.seen_cluster("uid-b".into()));
    assert_eq!(
        placed(&cluster.page(&query(Show::All))),
        (vec![], vec!["two".to_string()])
    );
}

/// The cluster under the name before this one let rows go at a bound, and
/// this one's page said its own history was let go. Fails if what the old
/// cluster let go is said of the new one, or a check of the same cluster
/// again forgets what it let go.
#[test]
fn another_cluster_does_not_inherit_what_the_old_one_let_go() {
    let (timelines, _rx) = holder(None, false);
    let let_go = LetGoes {
        changes: Some(LetGo {
            before: ClusterTimeline::now(),
            cleared: false,
        }),
        ..LetGoes::default()
    };
    for (context, again, said) in [("kind", "uid-b", None), ("same", "uid-a", let_go.changes)] {
        let cluster = timelines.cluster(context);
        cluster.seen_cluster("uid-a".into());
        cluster
            .inner
            .lock()
            .store
            .restore(Vec::new(), let_go, ClusterTimeline::now());
        timelines.client_replaced(context);
        cluster.handed_over();
        cluster.seen_cluster(again.into());
        assert_eq!(cluster.page(&query(Show::All)).let_go.changes, said);
    }
}

/// Keeping was off while a row was recorded; back on, another cluster
/// under the name rewrote what was held from memory, and that row reached
/// the disk. Fails if a row recorded while keeping was off is kept.
#[test]
fn a_row_recorded_while_keeping_was_off_is_not_kept_when_the_cluster_turns() {
    let root = tempfile::tempdir().unwrap();
    {
        let (timelines, _rx) = holder(Some(root.path().to_path_buf()), true);
        let cluster = timelines.cluster("kind");
        cluster.seen_cluster("uid-a".into());
        recorded(&cluster, "a-row");
        timelines.flush();
        timelines.set_keep(false);
        timelines.client_replaced("kind");
        cluster.handed_over();
        cluster.not_identified("forbidden".into());
        recorded(&cluster, "off-row");
        timelines.set_keep(true);
        timelines.client_replaced("kind");
        cluster.handed_over();
        assert!(cluster.seen_cluster("uid-b".into()));
        timelines.flush();
    }
    let (timelines, _rx) = holder(Some(root.path().to_path_buf()), true);
    let page = timelines.cluster("kind").page(&query(Show::All));
    let ids: Vec<&str> = page.rows.iter().map(|row| row.id.as_str()).collect();
    assert!(ids.is_empty(), "kept {ids:?}");
}

/// A failed rewrite must retry removing A, even with keeping off, and
/// leave the cluster we could not identify alone.
#[test]
fn rows_kept_survive_a_turn_whose_first_write_fails() {
    for keep in [true, false] {
        let root = tempfile::tempdir().unwrap();
        {
            let (timelines, _rx) = holder(Some(root.path().to_path_buf()), true);
            let cluster = timelines.cluster("kind");
            cluster.not_identified("forbidden".into());
            recorded(&cluster, "kept");
            timelines.client_replaced("kind");
            cluster.handed_over();
            cluster.seen_cluster("uid-a".into());
            recorded(&cluster, "a-row");
            timelines.flush();
            timelines.set_keep(keep);
            timelines.client_replaced("kind");
            cluster.handed_over();
            let dir = disk::dir_of(root.path(), "kind");
            let aside = root.path().join("aside");
            std::fs::rename(&dir, &aside).unwrap();
            std::fs::write(&dir, b"not a directory").unwrap();
            assert!(cluster.seen_cluster("uid-b".into()));
            timelines.flush();
            assert!(
                matches!(
                    cluster.page(&query(Show::All)).keeping,
                    Keeping::Failed { .. }
                ),
                "keep={keep}"
            );
            std::fs::remove_file(&dir).unwrap();
            std::fs::rename(&aside, &dir).unwrap();
            timelines.flush();
        }
        let (timelines, _rx) = holder(Some(root.path().to_path_buf()), true);
        let page = timelines.cluster("kind").page(&query(Show::All));
        let ids: Vec<&str> = page.rows.iter().map(|row| row.id.as_str()).collect();
        assert_eq!(ids, ["kept"], "keep={keep}");
    }
}

/// A flush prepared for A must not publish that snapshot after B was
/// identified. Its unplaced rows still belong on disk.
#[test]
fn a_turn_before_the_flush_writes_keeps_only_the_unplaced_and_new_rows() {
    let root = tempfile::tempdir().unwrap();
    let (timelines, _rx) = holder(Some(root.path().to_path_buf()), true);
    let cluster = timelines.cluster("kind");
    recorded(&cluster, "unplaced");
    timelines.client_replaced("kind");
    cluster.handed_over();
    cluster.seen_cluster("uid-a".into());
    recorded(&cluster, "old");
    let taken = Timelines::take(&cluster, true);
    timelines.client_replaced("kind");
    cluster.handed_over();
    assert!(cluster.seen_cluster("uid-b".into()));
    recorded(&cluster, "new");
    timelines.write(&cluster, true, taken);
    let dir = disk::dir_of(root.path(), "kind");
    let before_retry = disk::load(&dir, ClusterTimeline::now());
    assert!(!before_retry.rows.iter().any(|row| row.id == "old"));
    assert_ne!(before_retry.identity.as_deref(), Some("uid-a"));
    timelines.flush();
    let (again, _rx) = holder(Some(root.path().to_path_buf()), true);
    let restored = again.cluster("kind");
    assert!(!restored.seen_cluster("uid-b".into()));
    assert_eq!(
        placed(&restored.page(&query(Show::All))),
        (vec!["new".into()], vec!["unplaced".into()])
    );
}

/// The new client's watches take over one kind at a time, and until they
/// all have, the old client's go on feeding the recorder: its rows took the
/// new connection's numbers and were called the cluster read since. Fails
/// if a row recorded before the handover is vouched for by another cluster
/// read since, is not where the same cluster is read again, or a row
/// recorded after it is not.
#[test]
fn rows_recorded_before_the_watches_are_handed_over_are_not_another_clusters() {
    let (timelines, _rx) = holder(None, false);
    for (context, again, expected) in [
        ("kind", "uid-b", (vec!["after"], vec!["during"])),
        ("same", "uid-a", (vec!["after", "before", "during"], vec![])),
    ] {
        let cluster = timelines.cluster(context);
        cluster.seen_cluster("uid-a".into());
        recorded(&cluster, "before");
        timelines.client_replaced(context);
        recorded(&cluster, "during");
        cluster.seen_cluster(again.into());
        cluster.handed_over();
        recorded(&cluster, "after");
        let page = cluster.page(&TimelineQuery {
            context: context.into(),
            ..query(Show::All)
        });
        let (sure, unsure) = placed(&page);
        let expected = (
            expected.0.into_iter().map(String::from).collect::<Vec<_>>(),
            expected.1.into_iter().map(String::from).collect::<Vec<_>>(),
        );
        assert_eq!((sure, unsure), expected, "{context}");
    }
}

/// The same UID confirms the handover even if the namespace read
/// finished last, but a second reconnect must not inherit that check.
#[test]
fn a_late_identity_check_vouches_only_for_its_own_handover() {
    let (timelines, _rx) = holder(None, false);
    for (context, replace_again) in [("same", false), ("again", true)] {
        let cluster = timelines.cluster(context);
        cluster.seen_cluster("uid-a".into());
        timelines.client_replaced(context);
        recorded(&cluster, "during");
        cluster.handed_over();
        if replace_again {
            timelines.client_replaced(context);
            cluster.handed_over();
        }
        cluster.seen_cluster("uid-a".into());
        let (sure, unsure) = placed(&cluster.page(&query(Show::All)));
        let expected = vec!["during".to_owned()];
        assert_eq!(
            (sure, unsure),
            if replace_again {
                (vec![], expected)
            } else {
                (expected, vec![])
            }
        );
    }
}

/// Two answers of one epoch, one asked before a reconnect: the window could
/// not tell which said the later word on which rows are this cluster's.
/// Fails if a reconnect, a handover or a check leaves the attribution where
/// it was.
#[test]
fn the_word_on_which_rows_are_this_clusters_moves_with_every_change_to_it() {
    let (timelines, _rx) = holder(None, false);
    let cluster = timelines.cluster("kind");
    let mut said = cluster.page(&query(Show::All)).attribution;
    let mut moved = |step: &str| {
        let now = cluster.page(&query(Show::All)).attribution;
        assert!(now > said, "{step} left it at {now}");
        said = now;
    };
    cluster.seen_cluster("uid-a".into());
    moved("a check");
    timelines.client_replaced("kind");
    moved("a reconnect");
    cluster.not_identified("forbidden".into());
    moved("a refused check");
    cluster.handed_over();
    moved("a handover");
}

/// A kept file that says nothing of its connections, as a build before
/// them wrote it, or says it unreadably: fails if anything in it is
/// vouched for, its watching drawn, or the rest of the file is lost.
#[test]
fn a_kept_file_without_a_word_of_its_connections_vouches_for_nothing() {
    let root = tempfile::tempdir().unwrap();
    let last_start = {
        let (timelines, _rx) = holder(Some(root.path().to_path_buf()), true);
        let cluster = timelines.cluster("kind");
        cluster.seen_cluster("uid-a".into());
        recorded(&cluster, "one");
        let start = cluster.spans(|spans, now| {
            spans.begin(Source::Followed, now, Cover::default());
            now
        });
        timelines.flush();
        start
    };
    let dir = disk::dir_of(root.path(), "kind");
    let segment = dir.join("changes-000001.jsonl");
    let mut legacy: Value = serde_json::from_slice(&std::fs::read(&segment).unwrap()).unwrap();
    legacy.as_object_mut().unwrap().remove("origin");
    std::fs::write(&segment, format!("{legacy}\n")).unwrap();
    let path = dir.join("state.json");
    let written: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    let read_back = |state: &Value, same_millisecond: bool| {
        std::fs::write(&path, serde_json::to_vec(state).unwrap()).unwrap();
        let (timelines, _rx) = holder(Some(root.path().to_path_buf()), true);
        let cluster = timelines.cluster("kind");
        cluster.seen_cluster("uid-a".into());
        if same_millisecond {
            cluster.inner.lock().current.from = last_start;
        }
        cluster.page(&query(Show::All))
    };
    let page = read_back(&written, false);
    assert_eq!(placed(&page), (vec!["one".to_string()], vec![]));
    assert_eq!(page.spans.followed.len(), 1);
    let mut without = written.clone();
    without.as_object_mut().unwrap().remove("lineages");
    let mut garbled = written.clone();
    garbled["lineages"] = json!("garbled");
    for state in [without, garbled] {
        for same_millisecond in [true, false] {
            let page = read_back(&state, same_millisecond);
            assert_eq!(placed(&page), (vec![], vec!["one".to_string()]));
            assert!(page.spans.followed.is_empty());
            assert_eq!(page.unreadable, 0);
        }
    }
}

/// What no connection vouched for before the one held now is cut out of
/// what was watched. Fails if a stretch between, before or after the
/// vouched ones is drawn watched.
#[test]
fn watching_no_connection_vouched_for_is_cut_out() {
    assert_eq!(
        unvouched(vec![(30, 40), (10, 20)], 50),
        vec![(i64::MIN, 10), (20, 30), (40, 50)]
    );
    assert_eq!(unvouched(vec![(10, 60)], 50), vec![(i64::MIN, 10)]);
    assert_eq!(unvouched(vec![], 50), vec![(i64::MIN, 50)]);
}

/// A switch of keeping waits for the flush under way: one that read
/// keeping on before it wrote rows and said "kept" after it was turned off.
/// Fails if the switch lands while a flush holds the files.
#[test]
fn a_keeping_switch_waits_for_a_flush_under_way() {
    let (timelines, _rx) = holder(None, true);
    let held = timelines.io.lock();
    let switching = {
        let timelines = timelines.clone();
        std::thread::spawn(move || timelines.set_keep(false))
    };
    std::thread::sleep(std::time::Duration::from_millis(50));
    assert!(timelines.keeps(), "switched while a flush held the files");
    drop(held);
    switching.join().unwrap();
    assert!(!timelines.keeps());
}

/// A flush that read keeping on said "kept" after it was turned off, and
/// the next flush, with nothing to write, left it. Fails if keeping off is
/// not said once nothing more is written.
#[test]
fn keeping_off_is_said_after_a_flush_that_read_it_on() {
    let root = tempfile::tempdir().unwrap();
    let (timelines, _rx) = holder(Some(root.path().to_path_buf()), true);
    let cluster = timelines.cluster("kind");
    cluster.change(change(
        "1",
        ClusterTimeline::now(),
        "Deployment",
        Some("shop"),
        "api",
    ));
    let taken = Timelines::take(&cluster, true);
    timelines.set_keep(false);
    timelines.write(&cluster, true, taken);
    timelines.flush();
    assert_eq!(cluster.page(&query(Show::All)).keeping, Keeping::Off);
}

/// The client behind the name was replaced, and the window went on holding
/// "known" until something else changed: it reads a page only when told.
/// Fails if a replaced client is not told to the window.
#[test]
fn a_replaced_client_is_told_to_the_window() {
    let (timelines, mut rx) = holder(None, false);
    let cluster = timelines.cluster("kind");
    cluster.seen_cluster("uid-a".into());
    cluster.spans(|spans, now| spans.begin(Source::Followed, now, Cover::default()));
    timelines.flush();
    while rx.try_recv().is_ok() {}
    timelines.client_replaced("kind");
    timelines.flush();
    assert!(matches!(
        rx.try_recv(),
        Ok(AppEvent::TimelineChanged { spans: true, .. })
    ));
}

/// Keeping off writes nothing and says the timeline lasts this session.
#[test]
fn with_keeping_off_nothing_is_written() {
    let root = tempfile::tempdir().unwrap();
    let (timelines, _rx) = holder(Some(root.path().to_path_buf()), false);
    let cluster = timelines.cluster("kind");
    cluster.change(change(
        "1",
        ClusterTimeline::now(),
        "Deployment",
        Some("shop"),
        "api",
    ));
    timelines.flush();
    assert!(!disk::dir_of(root.path(), "kind").exists());
    assert_eq!(cluster.page(&query(Show::All)).keeping, Keeping::Off);
    assert_eq!(timelines.kept().unwrap().bytes, 0);
}

/// Enabling keeping before the next tick must not retroactively save a
/// private row or present that part of the span as a quiet interval.
#[test]
fn enabling_keeping_before_a_flush_does_not_save_the_previous_rows_or_their_span() {
    let root = tempfile::tempdir().unwrap();
    let (timelines, _rx) = holder(Some(root.path().to_path_buf()), false);
    let cluster = timelines.cluster("kind");
    cluster.seen_cluster("uid-a".into());
    cluster.spans(|spans, now| spans.begin(Source::Followed, now, Cover::default()));
    let private = ClusterTimeline::now();
    recorded(&cluster, "off");
    std::thread::sleep(std::time::Duration::from_millis(5));
    timelines.set_keep(true);
    recorded(&cluster, "on");
    cluster.spans(SpanSets::heartbeat);
    timelines.flush();
    let (again, _rx) = holder(Some(root.path().to_path_buf()), true);
    let restored = again.cluster("kind");
    restored.seen_cluster("uid-a".into());
    let page = restored.page(&query(Show::All));
    assert_eq!(placed(&page), (vec!["on".into()], vec![]));
    assert!(!page.spans.followed.is_empty());
    assert!(page.spans.followed.iter().all(|span| span.from > private));
}

/// Keeping off from ten to eleven, then on again: the rows of that hour were
/// never written, and the spans written after cover it. Fails if, read back
/// after a restart, that hour is watched, which draws it quiet over the
/// rollouts made in it.
#[test]
fn a_stretch_whose_rows_were_not_kept_is_not_written_as_watched() {
    let root = tempfile::tempdir().unwrap();
    let pause = || std::thread::sleep(std::time::Duration::from_millis(5));
    let (timelines, _rx) = holder(Some(root.path().to_path_buf()), false);
    let cluster = timelines.cluster("kind");
    cluster.seen_cluster("uid-a".into());
    cluster.spans(|spans, now| spans.begin(Source::Followed, now, Cover::default()));
    pause();
    let recorded = ClusterTimeline::now();
    cluster.change(change("1", recorded, "Deployment", Some("shop"), "api"));
    pause();
    cluster.spans(SpanSets::heartbeat);
    pause();
    timelines.flush();
    pause();
    timelines.set_keep(true);
    timelines.flush();
    let (again, _rx) = holder(Some(root.path().to_path_buf()), true);
    let restored = again.cluster("kind");
    restored.seen_cluster("uid-a".into());
    let read = restored.page(&query(Show::All));
    assert!(!read.spans.followed.is_empty());
    assert!(read.rows.is_empty());
    assert!(
        read.spans
            .followed
            .iter()
            .all(|span| recorded < span.from || span.to.is_some_and(|to| to < recorded)),
        "{:?}",
        read.spans.followed
    );
}

/// A cluster with nothing new is not written again: an idle app was a full
/// fsync a second per cluster, and a context only read was a folder in
/// Settings. Fails if a flush writes a cluster that recorded nothing.
#[test]
fn a_cluster_with_nothing_new_is_not_written() {
    let root = tempfile::tempdir().unwrap();
    let (timelines, _rx) = holder(Some(root.path().to_path_buf()), true);
    let _read = timelines.cluster("read-only");
    let cluster = timelines.cluster("kind");
    cluster.change(change(
        "1",
        ClusterTimeline::now(),
        "Deployment",
        Some("shop"),
        "api",
    ));
    timelines.flush();
    assert!(!disk::dir_of(root.path(), "read-only").exists());
    let state = disk::dir_of(root.path(), "kind").join("state.json");
    std::fs::remove_file(&state).unwrap();
    timelines.flush();
    assert!(!state.exists());
}

/// A disk that refuses is said, and the session's rows stay. Fails if a
/// write error passes as kept.
#[test]
fn a_disk_that_refuses_is_said() {
    let root = tempfile::tempdir().unwrap();
    let blocker = root.path().join("file");
    std::fs::write(&blocker, b"x").unwrap();
    let (timelines, _rx) = holder(Some(blocker), true);
    let cluster = timelines.cluster("kind");
    cluster.change(change(
        "1",
        ClusterTimeline::now(),
        "Deployment",
        Some("shop"),
        "api",
    ));
    timelines.flush();
    let page = cluster.page(&query(Show::All));
    assert!(
        matches!(page.keeping, Keeping::Failed { .. }),
        "{:?}",
        page.keeping
    );
    assert_eq!(page.rows.len(), 1);
}

/// Clearing forgets what was kept, here and on disk, and says the rows were
/// cleared rather than drawing their stretch quiet.
#[test]
fn clearing_forgets_everything_and_says_so() {
    let root = tempfile::tempdir().unwrap();
    let (timelines, _rx) = holder(Some(root.path().to_path_buf()), true);
    let cluster = timelines.cluster("kind");
    cluster.change(change(
        "1",
        ClusterTimeline::now(),
        "Deployment",
        Some("shop"),
        "api",
    ));
    timelines.flush();
    let epoch = cluster.page(&query(Show::All)).epoch;
    timelines.clear().unwrap();
    let page = cluster.page(&query(Show::All));
    assert!(page.rows.is_empty());
    assert!(
        page.epoch > epoch,
        "a reader holding the cleared rows would keep them"
    );
    assert!(page.let_go.changes.is_some_and(|l| l.cleared));
    timelines.flush();
    let (again, _rx) = holder(Some(root.path().to_path_buf()), true);
    let read = again.cluster("kind").page(&query(Show::All));
    assert!(read.rows.is_empty());
    assert!(read.let_go.warnings.is_some_and(|l| l.cleared));
}

/// Another cluster under the name is not this one's history. Fails if a
/// rebuilt cluster inherits the old rows, a reader holding them is not told
/// the rows started over, or a reader who cannot read `kube-system` loses
/// rows this run recorded.
#[test]
fn another_cluster_under_the_name_starts_over_and_an_unknown_one_does_not() {
    let (timelines, _rx) = holder(None, false);
    let cluster = timelines.cluster("kind");
    assert!(!cluster.seen_cluster("uid-a".into()));
    cluster.change(change(
        "1",
        ClusterTimeline::now(),
        "Deployment",
        Some("shop"),
        "api",
    ));
    cluster.not_identified("namespaces \"kube-system\" is forbidden".into());
    let page = cluster.page(&query(Show::All));
    assert_eq!((page.rows.len(), page.identity), (1, Identity::Known));
    assert!(cluster.seen_cluster("uid-b".into()));
    let again = cluster.page(&query(Show::All));
    assert!(again.rows.is_empty());
    assert!(
        again.epoch > page.epoch,
        "a reader holding the old rows keeps them"
    );
}

/// Rows kept from an earlier run, read by someone who may not read
/// `kube-system`: they may be another cluster's that had the name. Fails if
/// that is not said, or is still said once the cluster was checked.
#[test]
fn rows_kept_before_are_said_to_be_unchecked_where_the_cluster_could_not_be_read() {
    let root = tempfile::tempdir().unwrap();
    {
        let (timelines, _rx) = holder(Some(root.path().to_path_buf()), true);
        let cluster = timelines.cluster("kind");
        cluster.seen_cluster("uid-a".into());
        recorded(&cluster, "old");
        cluster.spans(|spans, now| spans.begin(Source::Followed, now, Cover::default()));
        timelines.flush();
    }
    let (timelines, _rx) = holder(Some(root.path().to_path_buf()), true);
    let cluster = timelines.cluster("kind");
    // Two connections can meet in the same millisecond.
    {
        let mut inner = cluster.inner.lock();
        inner.current.from = inner.earlier.followed[0].seen_at;
    }
    let before = cluster.page(&query(Show::All));
    assert_eq!(placed(&before), (vec![], vec!["old".into()]));
    assert!(before.spans.followed.is_empty());
    assert_eq!(
        cluster.page(&query(Show::All)).identity,
        Identity::NotChecked
    );
    cluster.not_identified("forbidden".into());
    recorded(&cluster, "current");
    let page = cluster.page(&query(Show::All));
    assert_eq!(
        page.identity,
        Identity::Unknown {
            message: "forbidden".into()
        }
    );
    assert_eq!(placed(&page), (vec!["current".into()], vec!["old".into()]));
    assert!(page.spans.followed.is_empty());
    assert!(!cluster.seen_cluster("uid-a".into()));
    let page = cluster.page(&query(Show::All));
    assert_eq!(page.identity, Identity::Known);
    assert_eq!(
        placed(&page),
        (vec!["current".into(), "old".into()], vec![])
    );
    assert_eq!(page.spans.followed.len(), 1);
    let fresh = timelines.cluster("never-kept");
    assert_eq!(fresh.page(&query(Show::All)).identity, Identity::Known);
}

/// The window is told once a flush, and only of a cluster that recorded.
#[test]
fn the_window_is_told_once_a_flush_for_a_cluster_that_recorded() {
    let (timelines, mut rx) = holder(None, false);
    let cluster = timelines.cluster("kind");
    timelines.cluster("quiet");
    cluster.change(change(
        "1",
        ClusterTimeline::now(),
        "Deployment",
        Some("shop"),
        "api",
    ));
    cluster.change(change(
        "2",
        ClusterTimeline::now(),
        "Deployment",
        Some("shop"),
        "api",
    ));
    timelines.flush();
    timelines.flush();
    let mut told = Vec::new();
    while let Ok(event) = rx.try_recv() {
        told.push(event.to_json().unwrap());
    }
    assert_eq!(told.len(), 1, "{told:?}");
    assert!(told[0].contains("\"context\":\"kind\""));
}

/// Removing A from a segment must not leave A's fast clock as the
/// loss boundary when the remaining rows of B rotate out.
#[test]
fn a_previous_clusters_future_event_does_not_date_the_next_clusters_eviction() {
    let root = tempfile::tempdir().unwrap();
    let timelines = holder(Some(root.path().to_path_buf()), true).0;
    let cluster = timelines.cluster("kind");
    let now = ClusterTimeline::now();
    cluster.seen_cluster("uid-a".into());
    cluster.event(event("future", "Warning", 1, now + 86_400_000), now);
    timelines.flush();
    timelines.client_replaced("kind");
    cluster.handed_over();
    cluster.event(event("current", "Warning", 1, now + 60_000), now);
    timelines.flush();
    cluster.seen_cluster("uid-b".into());
    timelines.flush();
    let dir = disk::dir_of(root.path(), "kind");
    for n in 2..=5 {
        std::fs::write(dir.join(format!("warnings-{n:06}.jsonl")), b"").unwrap();
    }
    recorded(&cluster, "rotate");
    timelines.flush();
    let restored = disk::load(&dir, now);
    assert_eq!(restored.let_go.warnings.unwrap().before, now + 60_000);
}

/// The size bound goes by whole segments, oldest first, and says what went.
#[test]
fn segments_past_their_count_go_oldest_first_and_are_said() {
    let root = tempfile::tempdir().unwrap();
    let dir = root.path().join("c");
    std::fs::create_dir_all(&dir).unwrap();
    for n in 1..=10 {
        std::fs::write(dir.join(format!("changes-{n:06}.jsonl")), b"").unwrap();
    }
    let state = disk::State::default();
    let let_go = disk::write(
        &dir,
        &disk::Pending::default(),
        Some(&state),
        ClusterTimeline::now(),
        &mut disk::Journal::default(),
    )
    .unwrap();
    assert!(!dir.join("changes-000001.jsonl").exists());
    assert!(!dir.join("changes-000002.jsonl").exists());
    assert!(dir.join("changes-000003.jsonl").exists());
    assert!(let_go.changes.is_some());
    assert_eq!(let_go.warnings, None);
}

/// A segment older than the widest window is not read back and goes.
#[test]
fn a_segment_past_the_widest_window_is_neither_read_nor_kept() {
    let root = tempfile::tempdir().unwrap();
    let now = ClusterTimeline::now();
    {
        let (timelines, _rx) = holder(Some(root.path().to_path_buf()), true);
        timelines
            .cluster("kind")
            .change(change("1", now, "Deployment", Some("shop"), "api"));
        timelines.flush();
    }
    let segment = disk::dir_of(root.path(), "kind").join("changes-000001.jsonl");
    let long_ago = std::time::SystemTime::now()
        - std::time::Duration::from_millis(u64::try_from(KEEP_FOR_MS).unwrap() + 60_000);
    std::fs::File::options()
        .write(true)
        .open(&segment)
        .unwrap()
        .set_modified(long_ago)
        .unwrap();
    let (timelines, _rx) = holder(Some(root.path().to_path_buf()), true);
    let cluster = timelines.cluster("kind");
    assert!(cluster.page(&query(Show::All)).rows.is_empty());
    cluster.change(change("2", now, "Deployment", Some("shop"), "api"));
    timelines.flush();
    let (again, _rx) = holder(Some(root.path().to_path_buf()), true);
    let page = again.cluster("kind").page(&query(Show::All));
    let ids: Vec<&str> = page.rows.iter().map(|row| row.id.as_str()).collect();
    assert_eq!(ids, ["2"]);
    assert_eq!(page.let_go.changes, None);
}

/// What a followed object costs to hold, and a first list of ten thousand
/// `ConfigMaps` and `Secrets` to read, for the bounds the timeline states. Run
/// with `--ignored --nocapture`; it measures, so it asserts only that the
/// numbers came out.
#[test]
#[ignore = "measures; run by hand"]
fn what_a_followed_object_costs() {
    use k8s_openapi::api::core::v1::{ConfigMap, Secret};
    let ca = "MIIC/jCCAeagAwIBAgIBADANBgkqhkiG9w0BAQsFADAVMRMwEQYDVQQDEwprdWJl".repeat(18);
    let config_map = |n: usize| -> ConfigMap {
        serde_json::from_value(json!({
            "metadata": {"name": "kube-root-ca.crt", "namespace": format!("perf-{n}"),
                "annotations": {"kubernetes.io/description": "Contains a CA bundle"}},
            "data": {"ca.crt": ca}
        }))
        .unwrap()
    };
    let secret = |n: usize| -> Secret {
        serde_json::from_value(json!({
            "metadata": {"name": format!("app-{n}"), "namespace": "perf-0",
                "labels": {"app": "api"}},
            "type": "Opaque",
            "data": {"user": "YWRtaW4=", "password": "aHVudGVyMg==", "url": "cG9zdGdyZXM6Ly8="}
        }))
        .unwrap()
    };
    for (what, object) in [
        ("Deployment", deployment("nginx:1.27", 3, "v")),
        ("ConfigMap", serde_json::to_value(config_map(0)).unwrap()),
        ("Secret", serde_json::to_value(secret(0)).unwrap()),
        ("Node", node(false, "True", "10:00")),
    ] {
        let group = if what == "Deployment" { "apps" } else { "" };
        println!(
            "{what}: {} bytes held",
            snap(what, group, &object).heap_bytes()
        );
    }
    for (what, project) in [
        (
            "ConfigMap",
            Box::new(|n| serde_json::to_value(config_map(n)).unwrap())
                as Box<dyn Fn(usize) -> Value>,
        ),
        (
            "Secret",
            Box::new(|n| serde_json::to_value(secret(n)).unwrap()),
        ),
    ] {
        let objects: Vec<Value> = (0..10_000).map(&project).collect();
        let started = std::time::Instant::now();
        let held: usize = objects
            .iter()
            .map(|object| snap(what, "", object).heap_bytes())
            .sum();
        println!(
            "10 000 {what}s: {:?} to read, {} KiB held",
            started.elapsed(),
            held / 1024
        );
        assert!(held > 0);
    }
}

mod recording {
    use super::*;
    use crate::timeline::project::FOLLOWED;
    use crate::timeline::recorder::{Named, Recorder, Sight, Slot, SlotState};

    fn followed_kind(kind: &str) -> &'static project::Followed {
        FOLLOWED.iter().find(|f| f.kind == kind).expect("followed")
    }

    fn recorder() -> (Arc<Timelines>, Arc<ClusterTimeline>, Recorder) {
        let (timelines, _rx) = holder(None, false);
        let cluster = timelines.cluster("kind");
        let recorder = Recorder::new(cluster.clone());
        (timelines, cluster, recorder)
    }

    fn rows(cluster: &ClusterTimeline) -> Vec<TimelineRow> {
        cluster.page(&query(Show::All)).rows
    }

    fn says(row: &TimelineRow) -> &'static str {
        match row.what {
            RowSays::Created => "created",
            RowSays::Deleted => "deleted",
            RowSays::Changed { .. } => "changed",
            RowSays::Generation { .. } => "generation",
            RowSays::Event { .. } => "event",
        }
    }

    fn slot(kind: &str, namespace: Option<&str>) -> Slot {
        Slot {
            kind: kind.into(),
            namespace: namespace.map(str::to_string),
        }
    }

    /// Identifying B after the initial refusal must not shut watches
    /// already reading B. An unchanged slot will not reopen its span.
    #[test]
    fn identifying_a_new_cluster_keeps_its_live_coverage_and_interruption() {
        for blind in [false, true] {
            let root = tempfile::tempdir().unwrap();
            {
                let (timelines, _rx) = holder(Some(root.path().to_path_buf()), true);
                let cluster = timelines.cluster("kind");
                cluster.seen_cluster("uid-a".into());
                recorded(&cluster, "old");
                cluster.spans(|spans, now| {
                    spans.begin(
                        Source::Followed,
                        now - 5_000,
                        Cover {
                            kinds: vec!["Secret".into()],
                            ..Cover::default()
                        },
                    );
                });
                timelines.flush();
            }
            let (timelines, _rx) = holder(Some(root.path().to_path_buf()), true);
            let cluster = timelines.cluster("kind");
            cluster.not_identified("forbidden".into());
            let mut recorder = Recorder::new(cluster.clone());
            let deployment = slot("Deployment", None);
            recorder.state(Source::Followed, deployment.clone(), SlotState::Live, None);
            recorder.state(
                Source::Meta,
                slot("jobs.batch", None),
                SlotState::Live,
                None,
            );
            recorded(&cluster, "current");
            if blind {
                recorder.interrupted(&deployment, None, Some("offline"));
                recorder.state(Source::Followed, deployment, SlotState::Blind, None);
            }
            assert!(cluster.seen_cluster("uid-b".into()));
            recorder.heartbeat();
            let page = cluster.page(&query(Show::All));
            assert_eq!(placed(&page), (vec!["current".into()], vec![]));
            assert!(page.spans.open(Source::Meta));
            assert_eq!(page.spans.open(Source::Followed), !blind);
            assert!(page
                .spans
                .followed
                .iter()
                .all(|span| span.kinds == ["Deployment"]));
            assert_eq!(
                page.down.map(|issue| issue.kind),
                blind.then(|| "Deployment".to_string())
            );
        }
    }

    /// A Secret deployed by kapp, its value changed: the tool rewrites the
    /// copy it keeps in an annotation. Fails if either value reaches a kept
    /// file or the window by that copy.
    #[cfg(unix)]
    #[test]
    fn a_secret_copied_into_an_annotation_reaches_no_file_and_no_page() {
        let root = tempfile::tempdir().unwrap();
        let (timelines, _rx) = holder(Some(root.path().to_path_buf()), true);
        let cluster = timelines.cluster("kind");
        let mut recorder = Recorder::new(cluster.clone());
        let secret = |value: &str| {
            let copy = json!({"apiVersion": "v1", "data": {"password": value}, "kind": "Secret"});
            json!({"metadata": {"name": "db", "namespace": "shop",
                "creationTimestamp": "2026-11-01T00:00:00Z",
                "annotations": {"kapp.k14s.io/original": copy.to_string()}},
                "type": "Opaque", "data": {"password": value}})
        };
        let kind = followed_kind("Secret");
        recorder.listed(kind, None, [&secret("aHVudGVyMg==")], true);
        recorder.applied(kind, None, &secret("c3dvcmRmaXNo"));
        timelines.flush();

        let page = serde_json::to_string(&cluster.page(&query(Show::All))).unwrap();
        assert!(page.contains("kapp.k14s.io/original"), "{page}");
        let mut files = 0;
        for file in std::fs::read_dir(disk::dir_of(root.path(), "kind"))
            .unwrap()
            .flatten()
        {
            files += 1;
            let text = std::fs::read_to_string(file.path()).unwrap();
            for said in [&text, &page] {
                assert!(!said.contains("aHVudGVyMg==") && !said.contains("c3dvcmRmaXNo"));
            }
        }
        assert!(files > 0, "nothing was written");
    }

    /// A first list is what was there, not what changed. Fails if it writes
    /// a row per object, or the change after it is not one.
    #[test]
    fn a_first_list_is_a_baseline_and_the_change_after_it_is_a_row() {
        let (_t, cluster, mut recorder) = recorder();
        let kind = followed_kind("Deployment");
        recorder.listed(kind, None, [&deployment("nginx:1", 2, "v")], true);
        assert!(rows(&cluster).is_empty());
        recorder.applied(kind, None, &deployment("nginx:2", 2, "v"));
        let found = rows(&cluster);
        assert_eq!(found.len(), 1);
        assert_eq!(says(&found[0]), "changed");
        assert!(!found[0].at_relist);
    }

    /// What changed while nothing watched is noticed at the list after the
    /// break, and said to have been. Fails if it is lost, or passed off as
    /// seen happening.
    #[test]
    fn a_list_after_a_break_says_what_moved_in_the_gap() {
        let (_t, cluster, mut recorder) = recorder();
        let kind = followed_kind("ConfigMap");
        let cm = |name: &str, value: &str| {
            json!({"metadata": {"name": name, "namespace": "shop",
                "creationTimestamp": "2026-11-01T00:00:00Z"}, "data": {"k": value}})
        };
        recorder.listed(kind, None, [&cm("a", "1"), &cm("gone", "1")], true);
        recorder.listed(kind, None, [&cm("a", "2"), &cm("new", "1")], false);
        let mut found: Vec<(&str, String, bool)> = rows(&cluster)
            .iter()
            .map(|row| (says(row), row.name.clone(), row.at_relist))
            .collect();
        found.sort();
        assert_eq!(
            found,
            [
                ("changed", "a".to_string(), true),
                ("created", "new".to_string(), true),
                ("deleted", "gone".to_string(), true)
            ]
        );
    }

    /// A late report of a deleted object, then a list without it. Fails if
    /// the late report held the object again, so the list said it was
    /// deleted a second time.
    #[test]
    fn a_late_report_of_a_deleted_object_is_not_deleted_twice() {
        let (_t, cluster, mut recorder) = recorder();
        let kind = followed_kind("Deployment");
        let old = deployment("nginx:1", 2, "v");
        recorder.listed(kind, None, [&old], true);
        recorder.deleted(kind, None, &old);
        recorder.applied(kind, None, &old);
        recorder.listed(kind, None, std::iter::empty(), false);
        let found: Vec<&str> = rows(&cluster).iter().map(says).collect();
        assert_eq!(found, ["deleted"]);
    }

    /// An object deleted and then reported again late is not born again;
    /// one made anew under the name is. Fails if either is said wrong.
    #[test]
    fn a_late_report_of_a_deleted_object_does_not_revive_it_and_a_new_one_is_created() {
        let (_t, cluster, mut recorder) = recorder();
        let kind = followed_kind("Deployment");
        let old = deployment("nginx:1", 2, "v");
        recorder.listed(kind, None, [&old], true);
        recorder.deleted(kind, None, &old);
        recorder.applied(kind, None, &old);
        let mut anew = deployment("nginx:1", 2, "v");
        anew["metadata"]["creationTimestamp"] = json!("2026-11-02T00:00:00Z");
        recorder.applied(kind, None, &anew);
        let found: Vec<&str> = rows(&cluster).iter().map(says).collect();
        assert_eq!(found.len(), 2, "{found:?}");
        assert!(found.contains(&"deleted") && found.contains(&"created"));
    }

    /// A CI cluster creating and deleting namespaces all day, each with its
    /// own `ConfigMap`. Fails if the recorder holds something of every object
    /// it ever saw deleted for as long as the app stays connected.
    #[test]
    fn what_is_held_of_the_deleted_lets_go_after_a_while() {
        let (_t, _cluster, mut recorder) = recorder();
        let kind = followed_kind("ConfigMap");
        let cm = |name: &str| {
            json!({"metadata": {"name": name, "namespace": "ci",
                "creationTimestamp": "2026-11-01T00:00:00Z"}})
        };
        let runs: Vec<Value> = (0..100).map(|n| cm(&format!("run-{n}"))).collect();
        recorder.listed(kind, None, runs.iter(), true);
        for run in &runs {
            recorder.deleted_at(kind, None, run, T0);
        }
        assert_eq!(recorder.gone_held(), 100);
        let late = cm("late");
        recorder.applied(kind, None, &late);
        recorder.deleted_at(kind, None, &late, T0 + 11 * 60 * 1000);
        assert_eq!(recorder.gone_held(), 1);
    }

    fn followed_spans(cluster: &ClusterTimeline) -> Vec<ObservedSpan> {
        cluster.page(&query(Show::All)).spans.followed
    }

    /// The span opens once every watch has listed or been refused, names a
    /// refused kind, and ends when one goes blind or lists again. Fails if a
    /// kind nobody was let watch is spoken for, or a blind stretch is drawn
    /// as watched.
    #[test]
    fn the_span_opens_on_every_watch_and_names_what_was_refused() {
        let (_t, cluster, mut recorder) = recorder();
        for kind in ["Deployment", "Secret", "Event"] {
            recorder.state(Source::Followed, slot(kind, None), SlotState::Listing, None);
        }
        recorder.state(
            Source::Followed,
            slot("Deployment", None),
            SlotState::Live,
            None,
        );
        recorder.state(Source::Followed, slot("Event", None), SlotState::Live, None);
        assert!(
            followed_spans(&cluster).is_empty(),
            "opened while Secret listed"
        );
        recorder.state(
            Source::Followed,
            slot("Secret", None),
            SlotState::Refused,
            None,
        );
        let open = followed_spans(&cluster);
        assert_eq!(open.len(), 1);
        assert_eq!(open[0].unwatched, ["Secret"]);
        assert_eq!(open[0].kinds, ["Deployment", "Secret"]);
        assert_eq!(open[0].to, None);
        recorder.state(
            Source::Followed,
            slot("Deployment", None),
            SlotState::Blind,
            None,
        );
        assert!(followed_spans(&cluster)[0].to.is_some());
    }

    /// A kind refused across the cluster and read in the window's namespaces
    /// is watched there and nowhere else. Fails if the span claims the whole
    /// cluster, or names the namespaces it was refused in too.
    #[test]
    fn a_kind_read_in_some_namespaces_narrows_the_span_and_names_the_rest() {
        let (_t, cluster, mut recorder) = recorder();
        recorder.state(
            Source::Followed,
            slot("Deployment", None),
            SlotState::Live,
            None,
        );
        recorder.state(
            Source::Followed,
            slot("Secret", None),
            SlotState::Refused,
            None,
        );
        recorder.state(
            Source::Followed,
            slot("Secret", Some("shop")),
            SlotState::Live,
            None,
        );
        recorder.state(
            Source::Followed,
            slot("Secret", Some("ops")),
            SlotState::Refused,
            None,
        );
        let span = followed_spans(&cluster).pop().expect("a span");
        assert_eq!(span.scope, ["shop"]);
        assert_eq!(span.unwatched_in, ["Secret/ops"]);
        assert!(span.unwatched.is_empty());
    }

    /// A narrowed span speaks for the namespaces its watches report reading,
    /// another reader's among them, and only where every kind is read. Fails
    /// if it names a namespace one kind was not read in, or a span no
    /// namespace is whole in claims the whole cluster.
    #[test]
    fn a_narrowed_span_speaks_for_where_every_kind_is_read() {
        let (_t, cluster, mut recorder) = recorder();
        for (kind, namespace, state) in [
            ("Deployment", None, SlotState::Refused),
            ("Deployment", Some("shop"), SlotState::Live),
            ("Deployment", Some("payments"), SlotState::Live),
            ("Secret", None, SlotState::Refused),
            ("Secret", Some("shop"), SlotState::Live),
        ] {
            recorder.state(Source::Followed, slot(kind, namespace), state, None);
        }
        assert_eq!(
            followed_spans(&cluster).pop().expect("a span").scope,
            ["shop"]
        );
        recorder.state(
            Source::Followed,
            slot("Secret", Some("shop")),
            SlotState::Refused,
            None,
        );
        let span = followed_spans(&cluster).pop().expect("a span");
        assert_eq!(
            (span.scope, span.unwatched),
            (
                vec!["payments".to_string(), "shop".to_string()],
                vec!["Secret".to_string()]
            )
        );
        recorder.state(
            Source::Followed,
            slot("Secret", Some("ops")),
            SlotState::Live,
            None,
        );
        assert!(followed_spans(&cluster)
            .iter()
            .all(|span| span.to.is_some()));
    }

    /// The window opened on `team-a`, refused, then moved to `audit-test`:
    /// minutes later the header still named `team-a` as refused. Fails if a
    /// namespace the window left is still named, or still holds the span.
    #[test]
    fn a_namespace_the_window_left_is_no_longer_named_as_refused() {
        let (_t, cluster, mut recorder) = recorder();
        for (namespace, state) in [
            (None, SlotState::Refused),
            (Some("team-a"), SlotState::Refused),
            (Some("audit-test"), SlotState::Live),
            (Some("ops"), SlotState::Listing),
        ] {
            recorder.state(Source::Followed, slot("Deployment", namespace), state, None);
        }
        assert!(
            followed_spans(&cluster)
                .iter()
                .all(|span| span.to.is_some()),
            "ops lists"
        );
        recorder.rescope(Some(&["audit-test".to_string()]));
        let span = followed_spans(&cluster).pop().expect("a span");
        assert_eq!(span.to, None);
        assert_eq!(span.scope, ["audit-test"]);
        assert!(span.unwatched_in.is_empty(), "{:?}", span.unwatched_in);
    }

    /// `ops`, left by the window while it listed, is still fed for another
    /// reader: its watch failing later re-entered it and shut the span over
    /// `audit-test`. Fails if a state of a slot outside the window can shut
    /// it again; one live there is still held, as `rescope` holds it.
    #[test]
    fn a_slot_the_window_left_does_not_shut_its_span_when_it_fails_later() {
        let (_t, cluster, mut recorder) = recorder();
        for (namespace, state) in [
            (Some("audit-test"), SlotState::Live),
            (Some("ops"), SlotState::Listing),
        ] {
            recorder.state(Source::Followed, slot("Deployment", namespace), state, None);
        }
        recorder.rescope(Some(&["audit-test".to_string()]));
        recorder.state(
            Source::Followed,
            slot("Deployment", Some("ops")),
            SlotState::Blind,
            None,
        );
        let span = followed_spans(&cluster).pop().expect("a span");
        assert_eq!(
            (span.to, span.scope),
            (None, vec!["audit-test".to_string()])
        );
        recorder.state(
            Source::Followed,
            slot("Deployment", Some("ops")),
            SlotState::Live,
            None,
        );
        assert_eq!(
            recorder.slot_state(Source::Followed, &slot("Deployment", Some("ops"))),
            Some(SlotState::Live)
        );
    }

    /// A refusal that arrives while watching is a new stretch with its own
    /// words. Fails if the span goes on claiming the kind it lost.
    #[test]
    fn a_refusal_while_watching_starts_a_span_that_says_it() {
        let (_t, cluster, mut recorder) = recorder();
        recorder.state(
            Source::Followed,
            slot("Secret", None),
            SlotState::Listing,
            None,
        );
        recorder.state(
            Source::Followed,
            slot("Deployment", None),
            SlotState::Live,
            None,
        );
        recorder.state(
            Source::Followed,
            slot("Secret", None),
            SlotState::Live,
            None,
        );
        recorder.state(
            Source::Followed,
            slot("Secret", None),
            SlotState::Refused,
            None,
        );
        let spans = followed_spans(&cluster);
        assert_eq!(spans.len(), 2);
        assert!(spans[0].to.is_some() && spans[0].unwatched.is_empty());
        assert_eq!(spans[1].unwatched, ["Secret"]);
    }

    fn named(uid: &str, generation: Option<i64>, controlled: bool) -> Named {
        Named {
            kind: "Job".into(),
            group: "batch".into(),
            uid: uid.into(),
            name: format!("job-{uid}"),
            namespace: Some("shop".into()),
            generation,
            controlled,
        }
    }

    /// One image set on a Deployment wrote nine by-name rows: the generation
    /// of its `Pod`, both `ReplicaSet`s and an `EndpointSlice`, four times
    /// over. Fails if what a controller made, or an `EndpointSlice`, has a
    /// generation row of its own, or an object nobody owns stops having one.
    #[test]
    fn what_a_controller_made_and_an_endpoint_slice_leave_their_changes_to_their_owner() {
        let (_t, cluster, mut recorder) = recorder();
        let slice = |generation| Named {
            kind: "EndpointSlice".into(),
            group: "discovery.k8s.io".into(),
            uid: "slice".into(),
            name: "web-96nx5".into(),
            namespace: Some("shop".into()),
            generation: Some(generation),
            controlled: false,
        };
        recorder.named_seen(&named("pod", Some(1), true), Sight::First);
        recorder.named_seen(&slice(5), Sight::First);
        recorder.named_seen(&named("lone", Some(1), false), Sight::First);
        recorder.named_seen(&named("pod", Some(2), true), Sight::Watched);
        recorder.named_seen(&slice(6), Sight::Watched);
        recorder.named_seen(&named("lone", Some(2), false), Sight::Watched);
        let found: Vec<String> = rows(&cluster).iter().map(|row| row.name.clone()).collect();
        assert_eq!(found, ["job-lone"]);
    }

    /// Seen by name only: a moved generation is a row that says so, a birth
    /// a controller made is its owner's, and a kind that keeps no generation
    /// says nothing of a change it cannot see. Fails if any of the three is
    /// said otherwise.
    #[test]
    fn a_kind_seen_by_name_says_its_generation_and_leaves_owned_births_to_their_owner() {
        let (_t, cluster, mut recorder) = recorder();
        recorder.named_seen(&named("a", Some(1), false), Sight::First);
        recorder.named_seen(&named("b", None, false), Sight::First);
        assert!(rows(&cluster).is_empty(), "a first sight is a baseline");
        recorder.named_seen(&named("a", Some(2), false), Sight::Watched);
        recorder.named_seen(&named("b", None, false), Sight::Watched);
        recorder.named_seen(&named("c", Some(1), true), Sight::Watched);
        recorder.named_seen(&named("d", Some(1), false), Sight::Watched);
        recorder.named_gone("c", false);
        recorder.named_gone("d", false);
        let found: Vec<(&str, String)> = rows(&cluster)
            .iter()
            .map(|row| (says(row), row.name.clone()))
            .collect();
        assert_eq!(found.len(), 3, "{found:?}");
        assert!(found.contains(&("generation", "job-a".to_string())));
        assert!(found.contains(&("created", "job-d".to_string())));
        assert!(found.contains(&("deleted", "job-d".to_string())));
    }
}

mod following {
    use super::*;
    use crate::feeds::{FeedState, Update, Whole};
    use crate::ownership::{KindKey, News, SlotKey};
    use crate::timeline::follow::{feed, hear};
    use crate::timeline::recorder::Recorder;
    use kube::api::DynamicObject;

    fn kind(group: &str, plural: &str) -> KindKey {
        KindKey {
            group: group.into(),
            plural: plural.into(),
        }
    }

    fn slot(group: &str, plural: &str) -> SlotKey {
        SlotKey {
            kind: kind(group, plural),
            namespace: None,
        }
    }

    fn object(value: Value) -> Arc<DynamicObject> {
        Arc::new(serde_json::from_value(value).expect("an object"))
    }

    fn api(image: &str) -> Arc<DynamicObject> {
        let mut value = deployment(image, 2, "v");
        value["apiVersion"] = json!("apps/v1");
        value["kind"] = json!("Deployment");
        object(value)
    }

    fn state(group: &str, plural: &str, state: FeedState) -> Update {
        Update::State {
            slot: slot(group, plural),
            state,
        }
    }

    fn whole(why: Whole, objects: Vec<Arc<DynamicObject>>) -> Update {
        Update::Whole {
            slot: slot("apps", "deployments"),
            why,
            objects,
        }
    }

    fn setup() -> (Arc<Timelines>, Arc<ClusterTimeline>, Recorder) {
        let (timelines, _rx) = holder(None, false);
        let cluster = timelines.cluster("kind");
        let recorder = Recorder::new(cluster.clone());
        (timelines, cluster, recorder)
    }

    /// The old namespace stops before the clean cluster list. A second
    /// refusal must not mark shop watched again until a real list answers.
    #[tokio::test]
    async fn cutover_closes_the_namespace_span_until_the_next_list_answers() {
        paused_namespace(true, false).await;
        paused_namespace(false, false).await;
    }

    /// An immediately refused cluster list also ends the former client's
    /// namespace coverage, even without a successful cluster list first.
    #[tokio::test]
    async fn cutover_closes_the_previous_clients_namespace_on_an_immediate_refusal() {
        paused_namespace(true, true).await;
    }

    async fn paused_namespace(refusal: bool, renew: bool) {
        use crate::client::served::test_server::{answering, failure};
        use crate::feeds::Feeds;
        use crate::ownership::slots::{AfterEvent, SlotHost};
        use tokio::sync::Semaphore;
        use tokio_util::sync::CancellationToken;

        let (_t, cluster, mut recorder) = setup();
        let feeds = Feeds::new((Arc::new(Semaphore::new(0)), Arc::new(Semaphore::new(0))));
        let client = answering(|_, _| failure(500, "unexpected")).await.0;
        let wide = slot("apps", "deployments");
        let shop = SlotKey {
            kind: wide.kind.clone(),
            namespace: Some("shop".into()),
        };
        let mut ask = crate::timeline::follow::ask(Some(vec!["shop".into()]));
        ask.kinds = vec![wide.kind.clone()];
        let mut sub = feeds.joined("kind", client, &ask);
        let generation = feeds.context("kind").unwrap().serving();
        let resource =
            kube::discovery::ApiResource::erase::<k8s_openapi::api::apps::v1::Deployment>(&());
        let token = CancellationToken::new();
        let send = |key, event| generation.saw(key, &resource, event, &token);
        let read = |key| {
            send(key, kube::runtime::watcher::Event::Init);
            send(key, kube::runtime::watcher::Event::InitDone)
        };
        let mut receive = || {
            while let Ok(update) = sub.updates.try_recv() {
                feed(&mut recorder, update);
            }
        };
        generation.refused(&wide, "forbidden".into(), &token);
        assert_eq!(read(&shop), AfterEvent::Continue);
        receive();
        let open = cluster.page(&query(Show::All));
        assert_eq!(open.spans.followed.last().unwrap().scope, ["shop"]);
        assert_eq!(open.spans.followed.last().unwrap().to, None);
        let replacement = if renew {
            let client = answering(|_, _| failure(500, "unexpected")).await.0;
            feeds.client_replaced("kind", Some(client));
            let new = feeds.context("kind").unwrap().newest();
            new.refused(&wide, "new refusal".into(), &token);
            Some(new)
        } else {
            sub.lease.retry_failed();
            send(&wide, kube::runtime::watcher::Event::Init);
            assert_eq!(read(&shop), AfterEvent::Continue);
            assert_eq!(
                send(&wide, kube::runtime::watcher::Event::InitDone),
                AfterEvent::Relist
            );
            send(&wide, kube::runtime::watcher::Event::Init);
            if refusal {
                generation.refused(&wide, "forbidden".into(), &token);
            }
            None
        };
        receive();
        let waiting = cluster.page(&query(Show::All));
        assert!(
            waiting.spans.followed.last().unwrap().to.is_some(),
            "the paused shop watch cannot cover the gap"
        );
        assert_eq!(waiting.down.expect("paused namespace").kind, "Deployment");
        if let Some(new) = replacement {
            new.saw(
                &shop,
                &resource,
                kube::runtime::watcher::Event::Init,
                &token,
            );
            assert_eq!(
                new.saw(
                    &shop,
                    &resource,
                    kube::runtime::watcher::Event::InitDone,
                    &token
                ),
                AfterEvent::Continue
            );
        } else if refusal {
            assert_eq!(read(&shop), AfterEvent::Continue);
        } else {
            assert_eq!(
                send(&wide, kube::runtime::watcher::Event::InitDone),
                AfterEvent::Continue
            );
        }
        receive();
        let resumed = cluster.page(&query(Show::All));
        assert!(resumed.down.is_none());
        let span = resumed.spans.followed.last().unwrap();
        assert_eq!(span.to, None);
        if refusal {
            assert_eq!(span.scope, ["shop"]);
        } else {
            assert!(span.scope.is_empty());
        }
        feeds.client_replaced("kind", None);
    }

    /// A successful cluster list replaces narrower access. Compare shop
    /// with its last list, without inventing creations in newly visible ops.
    #[test]
    fn watch_again_expands_coverage_without_losing_the_namespaced_history() {
        let (_t, cluster, mut recorder) = setup();
        let ns = |name: &str| SlotKey {
            namespace: Some(name.into()),
            ..slot("apps", "deployments")
        };
        let denied = || FeedState::Refused {
            message: "forbidden".into(),
        };
        feed(&mut recorder, state("apps", "deployments", denied()));
        feed(
            &mut recorder,
            Update::State {
                slot: ns("ops"),
                state: denied(),
            },
        );
        feed(
            &mut recorder,
            Update::State {
                slot: ns("shop"),
                state: FeedState::Synced,
            },
        );
        feed(
            &mut recorder,
            Update::Whole {
                slot: ns("shop"),
                why: Whole::Fresh,
                objects: vec![api("nginx:1")],
            },
        );
        let before = cluster.page(&query(Show::All));
        assert_eq!(before.spans.followed.last().unwrap().scope, ["shop"]);
        feed(
            &mut recorder,
            state("apps", "deployments", FeedState::Syncing),
        );
        feed(
            &mut recorder,
            state("apps", "deployments", FeedState::Synced),
        );
        let mut ops = api("nginx:1");
        Arc::make_mut(&mut ops).metadata.namespace = Some("ops".into());
        feed(
            &mut recorder,
            whole(Whole::Fresh, vec![api("nginx:2"), ops]),
        );
        let page = cluster.page(&query(Show::All));
        let span = page.spans.followed.last().unwrap();
        assert_eq!(span.to, None);
        assert!(span.scope.is_empty());
        assert!(span.unwatched_in.is_empty());
        assert_eq!(page.rows.len(), 1);
        assert_eq!(page.rows[0].namespace.as_deref(), Some("shop"));
        assert!(page.rows[0].at_relist);
    }

    /// The retry marker is not a successful read. A second failure keeps
    /// its own reason when the first watch is back.
    #[test]
    fn a_failed_watch_keeps_its_reason_until_its_relist_answers() {
        let (_t, cluster, mut recorder) = setup();
        let down =
            || serde_json::to_value(cluster.page(&query(Show::All))).unwrap()["down"].clone();
        let failed = |message: &str| FeedState::Failed {
            message: message.into(),
        };
        feed(
            &mut recorder,
            state("apps", "deployments", FeedState::Synced),
        );
        feed(
            &mut recorder,
            state("apps", "deployments", failed("server returned 500")),
        );
        let stopped = down();
        assert_eq!(stopped["kind"], "Deployment");
        assert_eq!(stopped["message"], "server returned 500");
        assert!(stopped["at"].as_i64().is_some_and(|at| at > 0));
        feed(
            &mut recorder,
            state("apps", "deployments", FeedState::Syncing),
        );
        assert_eq!(down(), stopped);
        feed(
            &mut recorder,
            state("", "events", failed("events unavailable")),
        );
        feed(
            &mut recorder,
            state("apps", "deployments", FeedState::Synced),
        );
        assert_eq!(down()["message"], "events unavailable");
        feed(&mut recorder, state("", "events", FeedState::Synced));
        assert_eq!(down(), Value::Null);
        assert_eq!(
            cluster
                .page(&query(Show::All))
                .spans
                .followed
                .last()
                .unwrap()
                .to,
            None
        );
    }

    /// A watch that broke and listed again: the span ends where the layer
    /// says it last saw, the next opens on the list, and what moved in
    /// between is said to have been noticed. Fails if the blind stretch is
    /// drawn as watched, or the change is lost or passed off as seen.
    #[test]
    fn a_break_ends_the_span_where_the_watch_went_blind_and_the_relist_says_what_moved() {
        let (_t, cluster, mut recorder) = setup();
        feed(
            &mut recorder,
            state("apps", "deployments", FeedState::Synced),
        );
        feed(&mut recorder, whole(Whole::Fresh, vec![api("nginx:1")]));
        // After the span began, whatever the date the test runs on: a fixed
        // moment fell out of the week kept and was pruned.
        let blind_at = ClusterTimeline::now();
        let blind = chrono::DateTime::from_timestamp_millis(blind_at)
            .unwrap()
            .to_rfc3339();
        feed(
            &mut recorder,
            state(
                "apps",
                "deployments",
                FeedState::Blind {
                    since: blind.clone(),
                    message: Some("server unavailable".into()),
                },
            ),
        );
        let down = cluster.page(&query(Show::All)).down.expect("broken watch");
        assert_eq!(down.at, blind_at);
        assert_eq!(down.message.as_deref(), Some("server unavailable"));
        feed(
            &mut recorder,
            state("apps", "deployments", FeedState::Synced),
        );
        feed(&mut recorder, whole(Whole::Relist, vec![api("nginx:2")]));
        let page = cluster.page(&query(Show::All));
        let spans = page.spans.followed;
        assert_eq!(spans.len(), 2);
        assert_eq!(spans[0].to, Some(blind_at));
        assert_eq!(spans[1].to, None);
        assert_eq!(page.rows.len(), 1);
        assert!(page.rows[0].at_relist);
    }

    /// A queue that overflowed is handed the whole set again with no break
    /// in the watch: the app was watching all along. Fails if that draws a
    /// gap, or loses what moved while the updates were dropped.
    #[test]
    fn a_queue_that_overflowed_is_a_relist_and_not_a_gap() {
        let (_t, cluster, mut recorder) = setup();
        feed(
            &mut recorder,
            state("apps", "deployments", FeedState::Synced),
        );
        feed(&mut recorder, whole(Whole::Fresh, vec![api("nginx:1")]));
        feed(&mut recorder, whole(Whole::Relist, vec![api("nginx:2")]));
        let page = cluster.page(&query(Show::All));
        assert_eq!(page.spans.followed.len(), 1);
        assert_eq!(page.spans.followed[0].to, None);
        assert_eq!(page.rows.len(), 1);
        assert!(page.rows[0].at_relist);
    }

    /// A Gateway route kind the cluster does not serve is not one of the
    /// kinds. Fails if it keeps the span shut, or is named as refused.
    #[test]
    fn a_kind_the_cluster_does_not_serve_holds_nothing_shut() {
        let (_t, cluster, mut recorder) = setup();
        feed(
            &mut recorder,
            state(
                "gateway.networking.k8s.io",
                "httproutes",
                FeedState::Syncing,
            ),
        );
        feed(
            &mut recorder,
            state("apps", "deployments", FeedState::Synced),
        );
        assert!(cluster.page(&query(Show::All)).spans.followed.is_empty());
        feed(
            &mut recorder,
            state(
                "gateway.networking.k8s.io",
                "httproutes",
                FeedState::Unserved,
            ),
        );
        let spans = cluster.page(&query(Show::All)).spans.followed;
        assert_eq!(spans.len(), 1);
        assert_eq!(spans[0].kinds, ["Deployment"]);
        assert!(spans[0].unwatched.is_empty());
    }

    fn core_event(uid: &str, count: i32) -> Arc<DynamicObject> {
        object(json!({
            "apiVersion": "v1", "kind": "Event",
            "metadata": {"name": format!("api.{uid}"), "namespace": "shop", "uid": uid},
            "type": "Warning", "reason": "BackOff", "message": "Back-off restarting",
            "involvedObject": {"kind": "Pod", "name": "api-1", "namespace": "shop"},
            "count": count, "lastTimestamp": chrono::Utc::now().to_rfc3339(),
        }))
    }

    /// Reconnecting to the same UID can still compare the two lists.
    /// A different cluster gets a baseline, never a cross-cluster diff.
    #[test]
    fn only_a_confirmed_return_to_the_same_cluster_compares_the_handover() {
        for (uid, changes) in [("uid-a", 1), ("uid-b", 0)] {
            let (timelines, cluster, mut recorder) = setup();
            cluster.seen_cluster("uid-a".into());
            feed(&mut recorder, whole(Whole::Fresh, vec![api("nginx:1")]));
            let next = timelines.client_replaced("kind");
            cluster.seen_cluster(uid.into());
            assert!(recorder.accepts(next));
            feed(&mut recorder, whole(Whole::Handover, vec![api("nginx:2")]));
            let page = cluster.page(&query(Show::Changes));
            assert_eq!(page.rows.len(), changes, "{uid}");
            if changes == 1 {
                assert!(matches!(page.rows[0].what, RowSays::Changed { .. }));
                assert!(page.rows[0].at_relist);
            }
        }
    }

    /// A late subscriber can inherit the previous client's Event list
    /// and live changes while the replacement is still listing.
    #[tokio::test]
    async fn a_late_follower_never_confirms_the_previous_clients_events() {
        handoff(64, false).await;
    }

    /// The one-off handover marker cannot be relied on when the snapshot
    /// fills the queue. The next relist alone must restore placement.
    #[tokio::test]
    async fn a_full_queue_recovers_placement_from_the_next_list() {
        handoff(2, false).await;
    }

    /// A queued list and marker for B may be read only after C connects.
    #[tokio::test]
    async fn two_replacements_before_the_queue_drains_leave_only_the_last_client_confirmed() {
        handoff(64, true).await;
    }

    async fn handoff(capacity: usize, twice: bool) {
        use crate::client::served::test_server::{answering, failure};
        use crate::feeds::Feeds;
        use crate::ownership::slots::SlotHost;
        use kube::runtime::watcher::Event;
        use tokio::sync::Semaphore;
        use tokio_util::sync::CancellationToken;

        let (timelines, cluster, _recorder) = setup();
        let feeds = Feeds::new((Arc::new(Semaphore::new(0)), Arc::new(Semaphore::new(0))))
            .lingering(
                std::time::Duration::from_secs(60),
                std::time::Duration::from_secs(60),
                capacity,
            );
        let client = answering(|_, _| failure(500, "unexpected")).await.0;
        let events = slot("", "events");
        let mut ask = follow::ask(None);
        ask.kinds = vec![events.kind.clone()];
        let mut other = ask.clone();
        if !twice && capacity > 2 {
            // The page's other watch will still be handing over when we read.
            other.kinds.push(kind("apps", "deployments"));
        }
        let _other = feeds.joined("kind", client.clone(), &other);
        let context = feeds.context("kind").unwrap();
        let old = context.serving();
        let resource =
            kube::discovery::ApiResource::erase::<k8s_openapi::api::core::v1::Event>(&());
        let stop = CancellationToken::new();
        let send = |generation: &crate::feeds::Generation, event| {
            generation.saw(&events, &resource, event, &stop);
        };
        let list = |generation: &crate::feeds::Generation, id| {
            send(generation, Event::Init);
            send(generation, Event::InitApply((*core_event(id, 1)).clone()));
            send(generation, Event::InitDone);
        };
        cluster.seen_cluster("uid-a".into());
        list(&old, "old");
        let reconnect = || {
            let connection = timelines.client_replaced("kind");
            feeds.replace("kind", Some(client.clone()), Some(connection));
        };
        reconnect();
        assert!(cluster.seen_cluster("uid-b".into()));
        timelines.follow("kind".into(), feeds.joined("kind", client.clone(), &ask));
        send(&old, Event::Apply((*core_event("old-live", 1)).clone()));
        if twice {
            list(&context.newest(), "middle");
            reconnect();
            assert!(cluster.seen_cluster("uid-c".into()));
        }
        let new = context.newest();
        list(&new, "new");
        let drain = || async {
            let drained = new.retry();
            assert!(timelines.tell("kind", follow::Control::Retry));
            tokio::time::timeout(std::time::Duration::from_secs(2), drained)
                .await
                .unwrap();
        };
        drain().await;
        send(&new, Event::Apply((*core_event("new-live", 1)).clone()));
        drain().await;
        let page = cluster.page(&query(Show::Warnings));
        assert_eq!(
            placed(&page),
            (vec!["new".into(), "new-live".into()], vec![])
        );
        feeds.client_replaced("kind", None);
    }

    /// Replacing the subscription while a list is being projected must
    /// prevent its last row and teardown from affecting the new follower.
    #[tokio::test]
    async fn a_cancelled_recorder_cannot_write_or_close_its_successors_span() {
        use crate::client::served::test_server::{answering, failure};
        use crate::feeds::Feeds;
        use tokio::sync::Semaphore;

        let (timelines, cluster, _) = setup();
        let feeds = Feeds::new((Arc::new(Semaphore::new(0)), Arc::new(Semaphore::new(0))));
        let client = answering(|_, _| failure(500, "unexpected")).await.0;
        let mut ask = follow::ask(None);
        ask.kinds = vec![slot("", "events").kind];
        let subscribe =
            || timelines.follow("kind".into(), feeds.joined("kind", client.clone(), &ask));
        subscribe();
        let mut old = Recorder::new(cluster.clone());
        subscribe();
        let mut current = Recorder::new(cluster.clone());
        let add = |recorder: &mut Recorder, id| {
            feed(
                recorder,
                Update::Applied {
                    slot: slot("", "events"),
                    object: core_event(id, 1),
                },
            );
        };
        add(&mut current, "current");
        cluster.spans(|spans, now| spans.begin(Source::Followed, now, Cover::default()));
        add(&mut old, "cancelled");
        old.stop();
        let page = cluster.page(&query(Show::Warnings));
        assert_eq!(placed(&page), (vec!["current".into()], vec![]));
        assert!(page.spans.open(Source::Followed));
        feeds.client_replaced("kind", None);
    }

    /// Each series is one row, its repeats replace it, and the cluster
    /// letting it expire takes nothing back. Fails if any of the three is
    /// said otherwise.
    #[test]
    fn events_are_one_row_a_series_and_their_expiry_is_not_news() {
        let (_t, cluster, mut recorder) = setup();
        feed(
            &mut recorder,
            Update::Whole {
                slot: slot("", "events"),
                why: Whole::Fresh,
                objects: vec![core_event("e1", 1), core_event("e2", 1)],
            },
        );
        feed(
            &mut recorder,
            Update::Applied {
                slot: slot("", "events"),
                object: core_event("e1", 5),
            },
        );
        feed(
            &mut recorder,
            Update::Deleted {
                slot: slot("", "events"),
                object: core_event("e2", 1),
            },
        );
        let rows = cluster.page(&query(Show::Warnings)).rows;
        assert_eq!(rows.len(), 2);
        let counts: Vec<Option<i32>> = rows
            .iter()
            .map(|row| match &row.what {
                RowSays::Event { event } => event.count,
                _ => None,
            })
            .collect();
        assert!(counts.contains(&Some(5)) && counts.contains(&Some(1)));
    }

    fn news_of(uid: &str, generation: i64, sight: crate::ownership::Sight) -> News {
        News::Seen {
            uid: uid.into(),
            node: crate::ownership::Node {
                key: kind("batch", "jobs"),
                kind: "Job".into(),
                version: "v1".into(),
                name: format!("job-{uid}"),
                namespace: Some("shop".into()),
                owners: Vec::new(),
                generation: Some(generation),
            },
            sight,
        }
    }

    /// A kind read by its list alone whose next turn never came: the index
    /// counted it stale after ninety seconds, while the timeline went on
    /// calling the stretch watched. Fails if an overdue list does not end the
    /// name-only span, or a fresh list does not open it again.
    #[test]
    fn a_list_whose_next_turn_is_overdue_ends_the_name_only_span() {
        let (_t, cluster, mut recorder) = setup();
        let listed = |at| News::State {
            slot: SlotKey {
                kind: kind("batch", "jobs"),
                namespace: None,
            },
            state: crate::ownership::SlotState::Listed { at },
        };
        let open = |cluster: &ClusterTimeline| {
            cluster
                .page(&query(Show::All))
                .spans
                .meta
                .iter()
                .any(|span| span.to.is_none())
        };
        hear(
            &mut recorder,
            listed(chrono::Utc::now() - chrono::Duration::seconds(100)),
        );
        assert!(open(&cluster));
        recorder.overdue(ClusterTimeline::now());
        assert!(!open(&cluster), "an overdue list drawn as watched");
        hear(&mut recorder, listed(chrono::Utc::now()));
        recorder.overdue(ClusterTimeline::now());
        assert!(open(&cluster));
    }

    /// The window moved from `shop` to `ops` and back: the index stopped
    /// reading `shop`'s Jobs and read them again. Fails if a generation that
    /// moved while they were not read is said to have been seen moving, or
    /// the slot let go keeps the name-only span shut.
    #[test]
    fn a_namespace_the_index_let_go_is_a_first_sight_when_read_again() {
        use crate::ownership::SlotState::{Live, Syncing};
        let (_t, cluster, mut recorder) = setup();
        let shop = SlotKey {
            kind: kind("batch", "jobs"),
            namespace: Some("shop".into()),
        };
        let ops = SlotKey {
            namespace: Some("ops".into()),
            ..shop.clone()
        };
        let state = |slot: &SlotKey, state| News::State {
            slot: slot.clone(),
            state,
        };
        hear(&mut recorder, state(&shop, Live));
        hear(
            &mut recorder,
            news_of("j1", 1, crate::ownership::Sight::First),
        );
        hear(&mut recorder, state(&shop, Syncing));
        hear(
            &mut recorder,
            News::Dropped {
                slot: shop.clone(),
                uids: vec!["j1".into()],
            },
        );
        hear(&mut recorder, state(&ops, Live));
        let open = |cluster: &ClusterTimeline| {
            cluster
                .page(&query(Show::All))
                .spans
                .meta
                .iter()
                .any(|span| span.to.is_none())
        };
        assert!(open(&cluster), "the slot let go holds the span shut");
        hear(&mut recorder, state(&shop, Syncing));
        hear(
            &mut recorder,
            news_of("j1", 2, crate::ownership::Sight::First),
        );
        hear(&mut recorder, state(&shop, Live));
        assert!(cluster.page(&query(Show::All)).rows.is_empty());
    }

    /// What the index reads by name only has a span of its own and leaves
    /// the followed kinds to their watches. Fails if a followed kind's index
    /// slot holds the name-only span shut, or a moved generation is not a row.
    #[test]
    fn the_index_speaks_for_the_kinds_only_it_reads() {
        let (_t, cluster, mut recorder) = setup();
        hear(
            &mut recorder,
            News::State {
                slot: slot("apps", "deployments"),
                state: crate::ownership::SlotState::Syncing,
            },
        );
        hear(
            &mut recorder,
            News::State {
                slot: slot("batch", "jobs"),
                state: crate::ownership::SlotState::Live,
            },
        );
        hear(
            &mut recorder,
            news_of("a", 1, crate::ownership::Sight::First),
        );
        hear(
            &mut recorder,
            news_of("a", 2, crate::ownership::Sight::Watched),
        );
        let page = cluster.page(&query(Show::All));
        assert_eq!(page.spans.meta.len(), 1);
        assert_eq!(page.spans.meta[0].to, None);
        assert_eq!(page.rows.len(), 1);
        assert!(matches!(page.rows[0].what, RowSays::Generation { .. }));
        recorder.meta_ended();
        assert!(cluster.page(&query(Show::All)).spans.meta[0].to.is_some());
    }
}

mod listed_for_a_reader {
    use super::*;
    use crate::feeds::{FeedState, Update, Whole};
    use crate::ownership::{KindKey, SlotKey};
    use crate::timeline::follow::feed;
    use crate::timeline::recorder::Recorder;
    use kube::api::DynamicObject;

    fn slot() -> SlotKey {
        SlotKey {
            kind: KindKey {
                group: String::new(),
                plural: "configmaps".into(),
            },
            namespace: None,
        }
    }

    fn state(state: FeedState) -> Update {
        Update::State {
            slot: slot(),
            state,
        }
    }

    fn whole(why: Whole, value: &str) -> Update {
        let object: DynamicObject = serde_json::from_value(json!({
            "apiVersion": "v1", "kind": "ConfigMap",
            "metadata": {"name": "app", "namespace": "shop", "uid": "u",
                "creationTimestamp": "2026-11-01T00:00:00Z"},
            "data": {"k": value},
        }))
        .expect("a ConfigMap");
        Update::Whole {
            slot: slot(),
            why,
            objects: vec![Arc::new(object)],
        }
    }

    fn setup() -> (Arc<Timelines>, Arc<ClusterTimeline>, Recorder) {
        let (timelines, _rx) = holder(None, false);
        let cluster = timelines.cluster("kind");
        let recorder = Recorder::new(cluster.clone());
        (timelines, cluster, recorder)
    }

    /// The layer keeps no `ConfigMap` or `Secret`, so a reader that fell behind
    /// is listed them again while their changes wait. The watch never broke:
    /// fails if that list draws a gap, or loses what moved meanwhile.
    #[test]
    fn a_list_for_a_reader_that_fell_behind_is_not_a_gap() {
        let (_t, cluster, mut recorder) = setup();
        feed(&mut recorder, state(FeedState::Synced));
        feed(&mut recorder, whole(Whole::Fresh, "1"));
        feed(&mut recorder, state(FeedState::Syncing));
        feed(&mut recorder, state(FeedState::Synced));
        feed(&mut recorder, whole(Whole::Relist, "2"));
        let page = cluster.page(&query(Show::All));
        assert_eq!(page.spans.followed.len(), 1, "{:?}", page.spans.followed);
        assert_eq!(page.spans.followed[0].to, None);
        assert_eq!(page.rows.len(), 1);
        assert!(page.rows[0].at_relist);
    }

    /// A list for the reader that failed leaves it holding nothing current
    /// until the retry answers. Fails if that stretch is drawn as watched,
    /// or the span does not open again with the set that follows.
    #[test]
    fn a_list_that_failed_is_not_watched_until_the_retry_answers() {
        let (_t, cluster, mut recorder) = setup();
        feed(&mut recorder, state(FeedState::Synced));
        feed(&mut recorder, whole(Whole::Fresh, "1"));
        feed(&mut recorder, state(FeedState::Syncing));
        feed(
            &mut recorder,
            state(FeedState::Failed {
                message: "timed out".into(),
            }),
        );
        let shut = cluster.page(&query(Show::All)).spans.followed;
        assert!(shut[0].to.is_some());
        feed(&mut recorder, state(FeedState::Synced));
        feed(&mut recorder, whole(Whole::Relist, "2"));
        let page = cluster.page(&query(Show::All));
        assert_eq!(page.spans.followed.len(), 2);
        assert_eq!(page.spans.followed[1].to, None);
        assert!(page.rows[0].at_relist);
    }
}
