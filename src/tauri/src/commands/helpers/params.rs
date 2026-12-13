//! Request options shared by the typed and dynamic Kubernetes clients.

use kube::api::{DeleteParams, ListParams, ObjectMeta};
use std::collections::BTreeMap;

/// Build `ListParams` from optional selectors and limit
#[must_use]
pub fn build_list_params(
    label_selector: Option<&str>,
    field_selector: Option<&str>,
    limit: Option<i64>,
) -> ListParams {
    let mut params = ListParams::default();
    if let Some(labels) = label_selector {
        params = params.labels(labels);
    }
    if let Some(fields) = field_selector {
        params = params.fields(fields);
    }
    if let Some(limit) = limit {
        if limit > 0 {
            params = params.limit(limit as u32);
        }
    }
    params
}

/// Build a label selector string from key-value pairs.
///
/// For the equality-only shape — a Service's selector, a filter the reader
/// typed. Anything holding a `metav1.LabelSelector` goes through
/// [`Selector::Query`](crate::resources::Selector) instead, which is the only
/// form that can express `matchExpressions`.
#[must_use]
pub fn build_label_selector(labels: &BTreeMap<String, String>) -> String {
    crate::resources::Selector::Equality(labels)
        .query_text()
        .unwrap_or_default()
}

pub(crate) fn require_uid<T: AsRef<str>>(uid: T) -> crate::error::Result<T> {
    if uid.as_ref().trim().is_empty() {
        return Err(crate::error::Error::InvalidInput("metadata.uid".into()));
    }
    Ok(uid)
}

pub(crate) fn check_uid(kind: &str, meta: &ObjectMeta, expected: &str) -> crate::error::Result<()> {
    let actual = require_uid(meta.uid.as_deref().unwrap_or_default())?;
    if actual != require_uid(expected)? {
        return Err(crate::error::Error::not_found(
            kind,
            meta.name.as_deref().unwrap_or_default(),
            meta.namespace.as_deref().unwrap_or_default(),
        ));
    }
    Ok(())
}

pub(crate) fn deletion_for(
    expected_uid: String,
    params: Option<DeleteParams>,
) -> crate::error::Result<DeleteParams> {
    let mut params = params.unwrap_or_default();
    params.preconditions.get_or_insert_default().uid = Some(require_uid(expected_uid)?);
    Ok(params)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A pod or job can be replaced between the last watch update and Delete.
    #[test]
    fn deletion_names_the_selected_uid_and_preserves_the_deletion_policy() {
        let options = DeleteParams::background().grace_period(0);
        let params = deletion_for("original".into(), Some(options)).unwrap();
        let body = serde_json::to_value(params).unwrap();
        assert_eq!(body["preconditions"]["uid"], "original");
        assert_eq!(body["gracePeriodSeconds"], 0);
        assert_eq!(body["propagationPolicy"], "Background");
        let default = serde_json::to_value(deletion_for("first".into(), None).unwrap()).unwrap();
        assert_eq!(default["preconditions"]["uid"], "first");
    }

    /// Omitting the precondition when a row has no UID would allow any namesake.
    #[test]
    fn deletion_without_a_selected_uid_is_refused() {
        for uid in ["", "   "] {
            assert!(matches!(
                deletion_for(uid.into(), None),
                Err(crate::error::Error::InvalidInput(_))
            ));
        }
    }
}
