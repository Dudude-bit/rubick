//! Inputs shared by a scaler, chart values, a rendered manifest or a configuration source.

use serde_json::Value;
use std::collections::{BTreeMap, HashSet};

use super::helm::{placeholders, withhold_strings, withhold_text};
use super::tls::{is_keda_object, still_withheld, WITHHELD_MARKER};

mod controls;
use controls::{is_tuning_value, pause_control};

#[derive(Clone, Copy)]
pub(super) enum InputScope<'a> {
    Plain,
    Chart,
    Metadata(&'a str),
    Annotations(&'a str),
    Keys,
    Encoded,
    Scaler { chart: bool },
    Trigger,
}

/// An installer may pass the same value to a chart under an unrelated key.
#[derive(Default)]
pub(crate) struct KedaInputs {
    hidden: HashSet<String>,
    shortest: Option<usize>,
    unread: bool,
}

impl KedaInputs {
    pub(crate) fn from_manifest(source: &str) -> Self {
        let mut inputs = Self::default();
        for text in super::helm::document_texts(source) {
            inputs.documents(text);
        }
        inputs
    }

    pub(super) fn include_file(&mut self, bytes: &[u8]) {
        if let Ok(text) = std::str::from_utf8(bytes) {
            self.documents(text);
        }
    }

    pub(super) fn documents(&mut self, source: &str) {
        let encoded_source = (source.contains("Secret") || source.contains("ConfigMap"))
            && (source.contains("data") || source.contains("binaryData"));
        if encoded_source {
            // A Secret can be the only typed copy. Unrelated prose mentioning "Secret" is not YAML.
            let parsed =
                super::tls::structured_documents(source, |document| self.include(document));
            if parsed.is_ok() {
                return;
            }
        }
        if super::tls::keda_documents(source, |document| self.include(document)).is_err() {
            self.unread = true;
        }
    }

    pub(crate) fn include(&mut self, value: &Value) {
        match value {
            Value::Object(fields) => {
                if let Some(triggers) = super::tls::chart_triggers(value) {
                    self.triggers(triggers);
                }
                if is_keda_object(value) {
                    self.include_resource(value);
                }
                let encoded = match value["kind"].as_str() {
                    Some("Secret") => value.get("data"),
                    Some("ConfigMap") => value.get("binaryData"),
                    _ => None,
                };
                if let Some(files) = encoded.and_then(Value::as_object) {
                    for text in files.values().filter_map(Value::as_str) {
                        use base64::{engine::general_purpose::STANDARD, Engine};
                        if let Ok(bytes) =
                            STANDARD.decode(text.split_whitespace().collect::<String>())
                        {
                            self.include_file(&bytes);
                        }
                    }
                }
                for child in fields.values() {
                    self.include(child);
                }
            }
            Value::Array(children) => {
                for child in children {
                    self.include(child);
                }
            }
            Value::String(text) => self.documents(text),
            _ => (),
        }
    }

    pub(crate) fn for_resource(value: &Value) -> Option<Self> {
        if !is_keda_object(value) || value.get("spec").is_none() {
            return None;
        }
        let mut inputs = Self::default();
        inputs.include_resource(value);
        (!inputs.hidden.is_empty() || inputs.unread).then_some(inputs)
    }

    pub(super) fn include_resource(&mut self, value: &Value) {
        match value["kind"].as_str() {
            Some("ScaledObject" | "ScaledJob") => {
                self.triggers(&value["spec"]["triggers"]);
            }
            Some("TriggerAuthentication" | "ClusterTriggerAuthentication") => {
                if let Some(spec) = value["spec"].as_object() {
                    for (key, input) in spec {
                        if !matches!(
                            key.as_str(),
                            "secretTargetRef" | "configMapTargetRef" | "env"
                        ) {
                            self.collect(input);
                        }
                    }
                }
            }
            _ => (),
        }
    }

    pub(super) fn triggers(&mut self, raw: &Value) {
        match raw {
            Value::Array(rows) => {
                for row in rows {
                    self.triggers(row);
                }
            }
            Value::String(text) => {
                match super::tls::structured_documents(text, |document| self.triggers(document)) {
                    Ok(true) => (),
                    Ok(false) => self.collect(raw),
                    Err(_) => self.unread = true,
                }
            }
            Value::Object(fields) if raw["type"].is_string() => {
                let kind = raw.get("type").and_then(Value::as_str);
                for (name, value) in fields {
                    if let Some(metadata) = value.as_object().filter(|_| name == "metadata") {
                        for (field, input) in metadata {
                            if !is_tuning_value(kind, field, input) {
                                self.collect(input);
                            }
                        }
                    } else if let Some(fields) =
                        value.as_object().filter(|_| name == "authenticationRef")
                    {
                        for (field, input) in fields {
                            if !super::tls::public_auth_ref_field(field, input) {
                                self.collect(input);
                            }
                        }
                    } else if !super::tls::public_trigger_field(name, value) {
                        self.collect(value);
                    }
                }
            }
            Value::Object(named) => {
                for trigger in named.values() {
                    self.triggers(trigger);
                }
            }
            _ => self.collect(raw),
        }
    }

    fn collect(&mut self, original: &Value) {
        match original {
            Value::Object(fields) => {
                for value in fields.values() {
                    self.collect(value);
                }
            }
            Value::Array(values) => {
                for value in values {
                    self.collect(value);
                }
            }
            Value::String(s) if !s.trim().is_empty() && s != WITHHELD_MARKER => self.remember(s),
            Value::Number(_) | Value::Bool(_) => self.remember(&original.to_string()),
            _ => (),
        }
    }

    fn remember(&mut self, input: &str) {
        use base64::{engine::general_purpose::STANDARD, Engine};
        self.shortest = Some(
            self.shortest
                .map_or(input.len(), |length| length.min(input.len())),
        );
        if self.hidden.insert(input.to_string()) {
            self.hidden.insert(STANDARD.encode(input));
        }
    }

    pub(crate) fn values(&self, values: &mut Value) -> Vec<String> {
        let mut paths = withhold_strings(values);
        self.mask_copies(values, &mut paths, InputScope::Chart);
        paths
    }

    pub(crate) fn metadata(&self, annotations_for: &str, map: &mut BTreeMap<String, String>) {
        if self.hidden.is_empty() && !self.unread {
            return;
        }
        let before = map.len();
        map.retain(|key, text| {
            if pause_control(annotations_for, key, text) {
                return true;
            }
            if self.contains_input(key) {
                return false;
            }
            self.text(text);
            true
        });
        if map.len() < before {
            map.insert(WITHHELD_MARKER.into(), WITHHELD_MARKER.into());
        }
    }

    pub(super) fn trigger_copies(&self, triggers: &mut Value) {
        self.mask_tree(triggers, InputScope::Trigger);
    }

    pub(super) fn resource_metadata(&self, object: &mut Value) {
        let kind = object["kind"].as_str().unwrap_or_default().to_owned();
        if let Some(labels) = object.pointer_mut("/metadata/labels") {
            self.mask_tree(labels, InputScope::Keys);
        }
        if let Some(annotations) = object.pointer_mut("/metadata/annotations") {
            self.mask_tree(annotations, InputScope::Annotations(&kind));
        }
    }

    pub(super) fn mask_copies(
        &self,
        values: &mut Value,
        paths: &mut Vec<String>,
        scope: InputScope<'_>,
    ) {
        if self.hidden.is_empty() && !self.unread {
            return;
        }
        if self.mask_tree(values, scope) {
            if matches!(scope, InputScope::Plain) {
                paths.extend(still_withheld(values));
            } else {
                paths.extend(placeholders(values));
            }
        }
        self.protect_paths(paths);
    }

    pub(super) fn protect_paths(&self, paths: &mut Vec<String>) {
        let mut seen = HashSet::new();
        for path in paths.iter_mut() {
            if self.contains_input(path) {
                *path = WITHHELD_MARKER.to_string();
            }
        }
        paths.retain(|key| seen.insert(key.clone()));
    }

    fn mask_tree(&self, value: &mut Value, scope: InputScope<'_>) -> bool {
        use InputScope::{Annotations, Chart, Encoded, Keys, Metadata, Plain, Scaler, Trigger};
        match value {
            Value::Object(_) => {
                let kind = is_keda_object(value)
                    .then(|| value["kind"].as_str().unwrap_or_default().to_owned());
                let has_triggers = super::tls::chart_triggers(value).is_some();
                let chart = matches!(scope, Chart | Scaler { chart: true } | Trigger);
                let Some(map) = value.as_object_mut() else {
                    return false;
                };
                let before = map.len();
                let mut changed = false;
                map.retain(|key, item| {
                    if let Annotations(kind) = scope {
                        if item.as_str().is_some_and(|s| pause_control(kind, key, s)) {
                            return true;
                        }
                    }
                    if matches!(scope, Trigger)
                        && !self.unread
                        && controls::fixed_trigger_field(key, item)
                    {
                        return true;
                    }
                    let opaque = chart || matches!(scope, Annotations(_) | Keys | Encoded);
                    if key != WITHHELD_MARKER
                        && (self.hidden.contains(key) || opaque && self.contains_input(key))
                    {
                        return false;
                    }
                    let child = match (scope, key.as_str()) {
                        (_, "keda") if has_triggers => Scaler { chart },
                        (_, "spec")
                            if matches!(kind.as_deref(), Some("ScaledObject" | "ScaledJob")) =>
                        {
                            Scaler { chart }
                        }
                        (Scaler { .. }, "triggers") if item.is_array() => Trigger,
                        (Encoded, _) | (_, "data" | "binaryData") => Encoded,
                        (Metadata(kind), "annotations") => Annotations(kind),
                        (_, "metadata") if kind.is_some() => {
                            Metadata(kind.as_deref().unwrap_or_default())
                        }
                        (_, "values" | "valuesObject") => Chart,
                        _ if chart => Chart,
                        (_, "annotations" | "labels" | "stringData") => Keys,
                        _ => Plain,
                    };
                    changed |= self.mask_tree(item, child);
                    true
                });
                if map.len() < before {
                    map.insert(WITHHELD_MARKER.into(), WITHHELD_MARKER.into());
                    changed = true;
                }
                return changed;
            }
            Value::Array(items) => {
                let mut changed = false;
                for child in items {
                    changed |= self.mask_tree(child, scope);
                }
                return changed;
            }
            Value::Number(_) | Value::Bool(_) => {
                if !self.unread && !self.hidden.contains(&value.to_string()) {
                    return false;
                }
            }
            Value::String(s) => {
                if s == WITHHELD_MARKER
                    || !(self.contains_input(s) || matches!(scope, Encoded) && self.encoded_file(s))
                {
                    return false;
                }
            }
            Value::Null => return false,
        }
        *value = WITHHELD_MARKER.into();
        true
    }

    // Secret.data and ConfigMap.binaryData wrap the original file one more time.
    fn encoded_file(&self, text: &str) -> bool {
        use base64::{engine::general_purpose::STANDARD, Engine};
        STANDARD
            .decode(text.split_whitespace().collect::<String>())
            .is_ok_and(|bytes| self.contains_file_input(&bytes))
    }

    fn encoded_copy(&self, text: &str) -> bool {
        use base64::{engine::general_purpose::STANDARD_NO_PAD, Engine};
        let token = text.trim_end_matches('=');
        if self.shortest.is_none_or(|len| token.len() * 3 / 4 < len) {
            return false;
        }
        STANDARD_NO_PAD.decode(token).is_ok_and(|bytes| {
            let decoded = String::from_utf8_lossy(&bytes);
            self.hidden.iter().any(|input| decoded.contains(input))
        })
    }

    fn wrapped_copy(&self, field: &str) -> bool {
        let field = field.trim();
        if !field.contains(char::is_whitespace) {
            return false;
        }
        // A folded field can start after a word such as Basic. Four Base64 characters
        // fill a whole group, so later starts with the same alignment add no new bytes.
        let mut joined = String::with_capacity(field.len());
        let mut starts = [None; 4];
        for word in field.split_whitespace() {
            let at = joined.len();
            starts[at % 4].get_or_insert(at);
            joined.push_str(word);
        }
        starts.into_iter().flatten().any(|at| {
            let token = &joined[at..];
            self.encoded_copy(token)
                || !token.len().is_multiple_of(4)
                    && self.encoded_copy(&token[..token.len() / 4 * 4])
        })
    }

    pub(super) fn contains_file_input(&self, bytes: &[u8]) -> bool {
        self.unread
            || !self.hidden.is_empty() && self.contains_input(&String::from_utf8_lossy(bytes))
    }

    pub(crate) fn contains_input(&self, text: &str) -> bool {
        if self.unread {
            return true;
        }
        if self.shortest.is_none_or(|len| text.len() < len) {
            return false;
        }
        // A Basic credential or a connection string can be encoded as one field, including its user.
        let separator = |c: char| !c.is_ascii_alphanumeric() && !matches!(c, '+' | '/');
        self.hidden.iter().any(|s| text.contains(s))
            || text.split(separator).any(|token| self.encoded_copy(token))
            || text
                .split(|c| separator(c) && !c.is_whitespace())
                .any(|field| self.wrapped_copy(field))
    }

    pub(crate) fn text(&self, text: &mut String) -> bool {
        if self.contains_input(text) {
            *text = WITHHELD_MARKER.to_string();
            true
        } else {
            withhold_text(text)
        }
    }
}
