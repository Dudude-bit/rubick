//! Lighter resource types — Namespace, `ConfigMap`, Secret, Event.
//! Grouped because each is a single struct with one `From` impl,
//! all driven by the same metadata-extraction pattern.

use crate::utils::Moment;
use chrono::{DateTime, Utc};
use k8s_openapi::api::core::v1::{ConfigMap, Event, Namespace, Secret};
use kube::ResourceExt;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// Namespace information
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NamespaceInfo {
    pub name: String,
    pub uid: String,
    pub status: String,
    pub labels: BTreeMap<String, String>,
    pub created_at: Option<DateTime<Utc>>,
}

impl From<&Namespace> for NamespaceInfo {
    fn from(ns: &Namespace) -> Self {
        Self {
            name: ns.name_any(),
            uid: ns.uid().unwrap_or_default(),
            status: ns
                .status
                .as_ref()
                .and_then(|s| s.phase.clone())
                .unwrap_or_else(|| "Active".to_string()),
            labels: ns.labels().clone(),
            created_at: ns.creation_timestamp().map(|t| t.moment()),
        }
    }
}

/// `ConfigMap` information
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfigMapInfo {
    pub name: String,
    pub namespace: String,
    pub uid: String,
    pub data_keys: Vec<String>,
    pub labels: BTreeMap<String, String>,
    pub annotations: BTreeMap<String, String>,
    pub created_at: Option<DateTime<Utc>>,
}

impl From<&ConfigMap> for ConfigMapInfo {
    fn from(cm: &ConfigMap) -> Self {
        let data = crate::resources::ConfigValues::config_map(cm);
        let mut info = Self {
            name: cm.name_any(),
            namespace: cm.namespace().unwrap_or_default(),
            uid: cm.uid().unwrap_or_default(),
            // Both maps: a ConfigMap holding only `binaryData` is not an
            // empty ConfigMap, and the key count on the page comes from here.
            data_keys: data.keys(),
            labels: cm.labels().clone(),
            annotations: crate::resources::annotations_of(&cm.metadata),
            created_at: cm.creation_timestamp().map(|t| t.moment()),
        };
        data.metadata(&mut info.labels);
        data.metadata(&mut info.annotations);
        info
    }
}

/// Secret information (without sensitive data)
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SecretInfo {
    pub name: String,
    pub namespace: String,
    pub uid: String,
    pub type_: String,
    pub data_keys: Vec<String>,
    pub labels: BTreeMap<String, String>,
    pub annotations: BTreeMap<String, String>,
    pub created_at: Option<DateTime<Utc>>,
}

impl From<&Secret> for SecretInfo {
    fn from(secret: &Secret) -> Self {
        let data = crate::resources::ConfigValues::secret(secret);
        let mut info = Self {
            name: secret.name_any(),
            namespace: secret.namespace().unwrap_or_default(),
            uid: secret.uid().unwrap_or_default(),
            type_: secret.type_.clone().unwrap_or_else(|| "Opaque".to_string()),
            data_keys: data.keys(),
            labels: secret.labels().clone(),
            annotations: crate::resources::annotations_of(&secret.metadata),
            created_at: secret.creation_timestamp().map(|t| t.moment()),
        };
        data.metadata(&mut info.labels);
        data.metadata(&mut info.annotations);
        info
    }
}

/// Event information
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EventInfo {
    pub name: String,
    pub namespace: String,
    pub uid: String,
    pub type_: String,
    pub reason: Option<String>,
    pub message: Option<String>,
    pub source: Option<String>,
    pub involved_object: InvolvedObjectInfo,
    pub count: Option<i32>,
    pub first_timestamp: Option<DateTime<Utc>>,
    pub last_timestamp: Option<DateTime<Utc>>,
}

/// Involved object information
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InvolvedObjectInfo {
    /// What tells a kind from a custom one of the same name; absent where the event names none.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub api_version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub field_path: Option<String>,
    pub kind: String,
    pub name: String,
    pub namespace: Option<String>,
    pub uid: Option<String>,
}

impl EventInfo {
    pub(crate) fn shown_message(event: &Event) -> Option<String> {
        let reference = &event.involved_object;
        event.message.as_deref().map(|message| {
            crate::resources::shown_event_message(
                reference.api_version.as_deref(),
                reference.kind.as_deref(),
                event.reason.as_deref(),
                message,
            )
        })
    }

    pub(crate) fn redact_restored_message(&mut self) {
        if let Some(message) = &mut self.message {
            *message = crate::resources::shown_event_message(
                self.involved_object.api_version.as_deref(),
                Some(&self.involved_object.kind),
                self.reason.as_deref(),
                message,
            );
        }
    }

    pub(crate) fn last_seen(event: &Event) -> Option<DateTime<Utc>> {
        event
            .last_timestamp
            .as_ref()
            .map(Moment::moment)
            .or_else(|| {
                event
                    .series
                    .as_ref()
                    .and_then(|s| s.last_observed_time.as_ref())
                    .map(Moment::moment)
            })
            .or_else(|| event.event_time.as_ref().map(Moment::moment))
    }
}

impl From<&Event> for EventInfo {
    fn from(event: &Event) -> Self {
        Self {
            name: event.name_any(),
            namespace: event.namespace().unwrap_or_default(),
            uid: event.uid().unwrap_or_default(),
            type_: event.type_.clone().unwrap_or_default(),
            reason: event.reason.clone(),
            message: Self::shown_message(event),
            source: event.source.as_ref().and_then(|s| s.component.clone()),
            involved_object: InvolvedObjectInfo {
                api_version: event.involved_object.api_version.clone(),
                field_path: event.involved_object.field_path.clone(),
                kind: event.involved_object.kind.clone().unwrap_or_default(),
                name: event.involved_object.name.clone().unwrap_or_default(),
                namespace: event.involved_object.namespace.clone(),
                uid: event.involved_object.uid.clone(),
            },
            // Everything below has a second home on the `events.k8s.io`
            // API, and a controller writing there leaves the core-v1
            // fields unset: the time is in `event_time`, a repeat's
            // latest occurrence and tally in `series`. Without the
            // fallbacks those rows arrive undated, and undated sorts
            // last — so the newest events from anything modern landed at
            // the bottom of a feed whose whole promise is "newest first".
            // `events.k8s.io` leaves `series` unset on an event seen once.
            count: event.count.or(match (&event.series, &event.event_time) {
                (Some(series), _) => series.count,
                (None, Some(_)) => Some(1),
                (None, None) => None,
            }),
            first_timestamp: event
                .first_timestamp
                .as_ref()
                .map(Moment::moment)
                .or_else(|| event.event_time.as_ref().map(Moment::moment)),
            last_timestamp: Self::last_seen(event),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use k8s_openapi::api::core::v1::EventSeries;
    use k8s_openapi::apimachinery::pkg::apis::meta::v1::{MicroTime, Time};

    /// List, watch and detail headers also include the names of data entries and object metadata.
    #[test]
    fn keda_source_keys_and_provider_copies_stay_out_of_config_and_secret_headers() {
        let file = "keda:\n  triggers:\n  - type: redis\n    metadata: {address: redis-internal}\n";
        let cm: ConfigMap = serde_json::from_value(serde_json::json!({
            "metadata":{"name":"app","annotations":{"copy":"redis-internal"}},
            "data":{"values.yaml":file,"redis-internal":"value","other":"visible"}
        }))
        .unwrap();
        let secret = Secret {
            metadata: cm.metadata.clone(),
            data: Some(
                cm.data
                    .as_ref()
                    .unwrap()
                    .iter()
                    .map(|(key, value)| {
                        (
                            key.clone(),
                            k8s_openapi::ByteString(value.as_bytes().to_vec()),
                        )
                    })
                    .collect(),
            ),
            ..Default::default()
        };
        for shown in [
            serde_json::to_value(ConfigMapInfo::from(&cm)).unwrap(),
            serde_json::to_value(SecretInfo::from(&secret)).unwrap(),
        ] {
            assert_eq!(shown["dataKeys"].as_array().unwrap().len(), 3);
            assert!(!shown.to_string().contains("redis-internal"));
            assert!(shown.to_string().contains("other"));
        }
    }

    /// A scaler can include a URL or query in the failure it emits as a Kubernetes event.
    #[test]
    fn keda_event_messages_never_repeat_provider_values() {
        let mut event = Event::default();
        event.involved_object.kind = Some("ScaledObject".to_string());
        event.involved_object.api_version = Some("keda.sh/v1alpha1".to_string());
        event.reason = Some("KEDAScalerFailed".into());
        event.message = Some("Url[0]: 'provider-value'".into());
        let shown = EventInfo::from(&event);
        assert_eq!(shown.reason, event.reason);
        assert_eq!(
            shown.message.as_deref(),
            Some(crate::resources::WITHHELD_MARKER)
        );
        event.involved_object.api_version = Some("other.example/v1".to_string());
        event.reason = Some("Retry".into());
        assert_eq!(EventInfo::from(&event).message, event.message);
    }

    /// The frontend tells a custom kind from a built-in namesake by the
    /// group in `apiVersion`. Fails if the field is dropped on the way, or
    /// written as `null` where the event names none.
    #[test]
    fn an_event_carries_the_api_version_of_its_object() {
        let about = |api_version: Option<&str>| {
            let mut event = Event::default();
            event.involved_object.kind = Some("StatefulSet".to_string());
            event.involved_object.api_version = api_version.map(str::to_string);
            serde_json::to_value(EventInfo::from(&event)).expect("an event serialises")
        };
        assert_eq!(
            about(Some("apps.kruise.io/v1beta1"))["involvedObject"]["apiVersion"],
            "apps.kruise.io/v1beta1"
        );
        assert!(about(None)["involvedObject"].get("apiVersion").is_none());
    }

    fn at(rfc3339: &str) -> DateTime<Utc> {
        DateTime::parse_from_rfc3339(rfc3339).unwrap().into()
    }

    /// The same instant as the cluster hands it over. `Time` and `MicroTime`
    /// carry `jiff` since k8s-openapi 0.28, so a fixture builds objects with
    /// this and asserts against `at`.
    fn stamp(rfc3339: &str) -> k8s_openapi::jiff::Timestamp {
        crate::utils::moment::as_cluster_time(at(rfc3339))
            .expect("an instant this test wrote itself")
    }

    /// An event written through `events.k8s.io` carries its time in
    /// `eventTime` and `series`, and nothing in the core-v1 fields. Read
    /// without the fallback it is undated — and the events feed sorts
    /// undated last, so the newest rows in a cluster whose controllers
    /// use the current API sat at the bottom of a "newest first" list.
    #[test]
    fn a_new_api_event_is_dated_from_event_time_and_series() {
        let event = Event {
            event_time: Some(MicroTime(stamp("2026-08-13T10:00:00Z"))),
            series: Some(EventSeries {
                count: Some(7),
                last_observed_time: Some(MicroTime(stamp("2026-08-13T10:05:00Z"))),
            }),
            ..Default::default()
        };

        let info = EventInfo::from(&event);
        assert_eq!(info.first_timestamp, Some(at("2026-08-13T10:00:00Z")));
        assert_eq!(
            info.last_timestamp,
            Some(at("2026-08-13T10:05:00Z")),
            "a series' latest occurrence is newer than the first sighting"
        );
        assert_eq!(info.count, Some(7));
    }

    /// A singleton written through `events.k8s.io` has no `series`, and its
    /// row said "none" in the Count column while its story counted it once.
    /// Fails if a singleton is not counted once, or if an event that says
    /// nothing of how often it happened is given a count.
    #[test]
    fn a_new_api_event_seen_once_counts_once_and_an_unsaid_count_stays_unknown() {
        let once = Event {
            event_time: Some(MicroTime(stamp("2026-08-13T10:00:00Z"))),
            ..Default::default()
        };
        assert_eq!(EventInfo::from(&once).count, Some(1));
        assert_eq!(EventInfo::from(&Event::default()).count, None);
    }

    /// The core-v1 fields still win where a controller sets them.
    #[test]
    fn a_core_v1_event_keeps_its_own_timestamps() {
        let event = Event {
            first_timestamp: Some(Time(stamp("2026-08-13T09:00:00Z"))),
            last_timestamp: Some(Time(stamp("2026-08-13T09:30:00Z"))),
            count: Some(2),
            event_time: Some(MicroTime(stamp("2026-08-13T10:00:00Z"))),
            ..Default::default()
        };

        let info = EventInfo::from(&event);
        assert_eq!(info.first_timestamp, Some(at("2026-08-13T09:00:00Z")));
        assert_eq!(info.last_timestamp, Some(at("2026-08-13T09:30:00Z")));
        assert_eq!(info.count, Some(2));
    }
}
