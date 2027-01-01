//! What a Helm release carries, judged by the rule that withholds a private
//! key.
//!
//! A release keeps the values it was installed with, the manifest its chart
//! rendered and the chart's notes. None of them is an object the API server
//! hands over, so none passes `redact_private_keys` on its way out: this is
//! that rule for each of them, with the same nets.

use std::collections::HashSet;
use std::fmt::Write as _;
use std::io::Read as _;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::keda::{InputScope, KedaInputs};
use super::tls::{
    has_keda_fields, is_keda_object, is_private_key_text, redact_keda_value, redact_private_keys,
    still_withheld, Withheld, KEY_MAPS, WITHHELD_MARKER,
};

/// What of a release was withheld, and where. The frontend words it.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReleaseWithheld {
    /// Where in the values, as `tls.key` or `servers[0].key`.
    pub values: Vec<String>,
    pub manifest: Vec<WithheldDocument>,
    pub notes: bool,
}

/// One document of a release's manifest with something withheld in it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WithheldDocument {
    /// Its place among the manifest's documents, from one.
    pub position: usize,
    /// The template it was rendered from: its `# Source:` line.
    pub source: Option<String>,
    pub kind: Option<String>,
    pub name: Option<String>,
    pub what: WithheldPart,
}

/// How much of a document was withheld.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "says", rename_all = "camelCase")]
pub enum WithheldPart {
    /// These keys' values; every other line is as the chart rendered it.
    Keys { keys: Vec<String> },
    /// These keys' values, in a document written out again to leave them
    /// out: its layout is no longer the chart's.
    Rewritten { keys: Vec<String> },
    /// The document whole. It did not read as YAML, so nothing says it
    /// holds no key.
    Unread,
}

fn walk(value: &mut Value, path: &mut String, visit: &mut impl FnMut(&str, &mut Value)) {
    visit(path, value);
    let here = path.len();
    match value {
        Value::Array(items) => {
            for (at, item) in items.iter_mut().enumerate() {
                let _ = write!(path, "[{at}]");
                walk(item, path, visit);
                path.truncate(here);
            }
        }
        Value::Object(map) => {
            for (key, item) in map.iter_mut() {
                if here > 0 {
                    path.push('.');
                }
                path.push_str(key);
                walk(item, path, visit);
                path.truncate(here);
            }
        }
        _ => {}
    }
}

/// A chart may carry complete resources under e.g. `extraObjects` in its values.
pub fn withhold_strings(value: &mut Value) -> Vec<String> {
    withhold_strings_and_inputs(value, &mut KedaInputs::default())
}

pub(super) fn withhold_strings_and_inputs(
    value: &mut Value,
    inputs: &mut KedaInputs,
) -> Vec<String> {
    let resource = is_keda_object(value);
    let mut blanked = Vec::new();
    walk(value, &mut String::new(), &mut |path, item| {
        if let Value::String(text) = item {
            if is_private_key_text(text) {
                inputs.documents(text);
                *text = WITHHELD_MARKER.to_string();
                blanked.push(path.to_string());
            }
        } else if has_keda_fields(item) {
            if let Some(triggers) = super::tls::chart_triggers(item) {
                inputs.triggers(triggers);
            }
            if !path.is_empty() && is_keda_object(item) {
                inputs.include_resource(item);
            }
            let before = item.clone();
            redact_keda_value(item);
            if *item != before {
                for key in still_withheld(item) {
                    blanked.push(if path.is_empty() {
                        key
                    } else {
                        format!("{path}.{key}")
                    });
                }
            }
        }
    });
    if !resource {
        inputs.mask_copies(value, &mut blanked, InputScope::Plain);
    }
    blanked
}

/// Where values written as YAML still hold [`WITHHELD_MARKER`]. Empty for
/// text that does not read as YAML: its caller refuses it by the text.
#[must_use]
pub fn placeholders_in(values: &str) -> Vec<String> {
    let tree = serde_yaml::from_str::<Value>(values);
    tree.map_or_else(|_| Vec::new(), |mut tree| placeholders(&mut tree))
}

/// Where a tree still holds [`WITHHELD_MARKER`].
pub(super) fn placeholders(tree: &mut Value) -> Vec<String> {
    let mut held = Vec::new();
    walk(tree, &mut String::new(), &mut |path, item| {
        let key = path.rsplit('.').next() == Some(WITHHELD_MARKER);
        if key
            || item
                .as_str()
                .is_some_and(|text| text.trim() == WITHHELD_MARKER)
        {
            held.push(path.to_string());
        }
    });
    held
}

/// Free text as it may leave: whole, or the placeholder where it is a
/// private key. `true` where it was withheld.
pub fn withhold_text(text: &mut String) -> bool {
    let withheld = is_private_key_text(text);
    if withheld {
        *text = WITHHELD_MARKER.to_string();
    }
    withheld
}

/// One document of a manifest, as its text and what the rule found in it.
pub struct ManifestDocument<'a> {
    /// The `---` line and the comments above the first line of content. A
    /// chart's `# Source:` line is here.
    pub head: &'a str,
    pub body: &'a str,
    pub judged: Judged,
}

/// What the rule found in one document.
pub enum Judged {
    /// Comments, or nothing at all.
    Empty,
    /// No private key: the document leaves byte for byte.
    Clean,
    /// It would not read as YAML.
    Unread,
    Keys {
        /// The document with each key blanked.
        shown: Value,
        keys: Vec<String>,
        /// Its own text with only those values replaced, where its lines
        /// said plainly enough which they were.
        in_place: Option<String>,
    },
}

impl ManifestDocument<'_> {
    pub(crate) fn explicit_end(&self) -> bool {
        self.body.lines().any(|line| marker(line, "..."))
    }

    /// The template the chart rendered this from.
    #[must_use]
    pub fn source(&self) -> Option<String> {
        let lines = yaml_source(self.head).lines();
        let mut named = lines.filter_map(|line| line.trim().strip_prefix("# Source:"));
        named.next().map(|path| path.trim().to_string())
    }
}

pub(crate) fn yaml_source(text: &str) -> &str {
    text.strip_prefix('\u{feff}').unwrap_or(text)
}

fn marker(line: &str, prefix: &str) -> bool {
    let rest = line.strip_prefix(prefix);
    rest.is_some_and(|rest| rest.is_empty() || rest.starts_with(char::is_whitespace))
}

fn quiet(line: &str) -> bool {
    line.trim().is_empty() || line.trim_start().starts_with('#')
}

/// The lines before a document's first line of content.
fn head_of(text: &str, directives: bool) -> usize {
    let source = yaml_source(text);
    let mut len = text.len() - source.len();
    for line in source.split_inclusive('\n') {
        if !(quiet(line)
            || line.strip_prefix("---").is_some_and(quiet)
            || (directives && line.starts_with('%')))
        {
            break;
        }
        len += line.len();
    }
    len
}

/// A manifest's documents in order, each judged. Their texts, end to end,
/// are the manifest.
#[must_use]
pub fn manifest_documents(manifest: &str) -> Vec<ManifestDocument<'_>> {
    KedaInputs::from_manifest(manifest).judge_documents(manifest)
}

pub(super) fn document_texts(manifest: &str) -> Vec<&str> {
    let mut starts = vec![0];
    let source = yaml_source(manifest);
    let offset = manifest.len() - source.len();
    let mut at = offset;
    let mut prefix = Some(0);
    let mut directed = None;
    for line in source.split_inclusive('\n') {
        if marker(line, "---") {
            let start = directed.take().unwrap_or(at);
            if start > offset {
                starts.push(start);
            }
        }
        at += line.len();
        if line.starts_with('%') {
            directed = prefix;
        } else if !quiet(line) {
            prefix = marker(line, "...").then_some(at);
            directed = None;
        }
    }
    let ends = starts.iter().skip(1).copied().chain([manifest.len()]);
    starts
        .iter()
        .copied()
        .zip(ends)
        .map(|(start, end)| &manifest[start..end])
        .collect()
}
impl KedaInputs {
    pub(crate) fn judge_documents<'a>(&self, manifest: &'a str) -> Vec<ManifestDocument<'a>> {
        document_texts(manifest)
            .into_iter()
            .map(|text| {
                let mut opening = head_of(text, false);
                let judged = if opening == text.len() {
                    Judged::Empty
                } else {
                    judge(text, self)
                };
                if text[opening..].starts_with('%') && !matches!(judged, Judged::Unread) {
                    opening = head_of(text, true);
                }
                let (head, body) = text.split_at(opening);
                ManifestDocument { head, body, judged }
            })
            .collect()
    }
}

fn judge(text: &str, inputs: &KedaInputs) -> Judged {
    // Into JSON and not `serde_yaml::Value`, which refuses a mapping that
    // names a key twice. Charts render those, and the API server takes them.
    let Ok(mut shown) = serde_yaml::from_str::<Value>(yaml_source(text)) else {
        return Judged::Unread;
    };
    let mut keys = withhold_in_document(&mut shown);
    inputs.mask_copies(&mut shown, &mut keys, InputScope::Plain);
    // A copy in a YAML comment or a shadowed duplicate key is absent from the parsed tree.
    if keys.is_empty() && !inputs.contains_input(text) {
        return Judged::Clean;
    }
    let edited = blanked_in_place(text, &still_withheld(&shown));
    let in_place = (!inputs.contains_input(&edited)
        && serde_yaml::from_str::<Value>(yaml_source(&edited))
            .ok()
            .as_ref()
            == Some(&shown))
    .then_some(edited);
    Judged::Keys {
        shown,
        keys,
        in_place,
    }
}

/// A Kubernetes object is judged as its YAML tab judges it, by
/// [`redact_private_keys`], and a `List` by each of its items. Anything else
/// has no map whose names mean something, and is judged string by string.
fn withhold_in_document(document: &mut Value) -> Vec<String> {
    let names = |field: &str| document.get(field).is_some_and(Value::is_string);
    if !(names("apiVersion") && names("kind")) {
        return withhold_strings(document);
    }
    // Items first: each has key maps of its own, named as an object names them.
    let mut keys = Vec::new();
    let items = document.get_mut("items").and_then(Value::as_array_mut);
    for item in items.into_iter().flatten() {
        keys.extend(withhold_in_document(item));
    }
    let before = document.pointer("/metadata/annotations").cloned();
    keys.extend(redact_private_keys(document));
    keys.extend(changed_annotation_keys(before.as_ref(), document));
    let mut seen = HashSet::new();
    keys.retain(|key| seen.insert(key.clone()));
    keys
}

fn changed_annotation_keys(before: Option<&Value>, after: &Value) -> Vec<String> {
    let before = before.and_then(Value::as_object);
    let Some(after) = after
        .pointer("/metadata/annotations")
        .and_then(Value::as_object)
    else {
        return Vec::new();
    };
    after
        .iter()
        .filter(|(key, value)| before.and_then(|map| map.get(*key)) != Some(*value))
        .map(|(key, _)| format!("metadata.annotations.{key}"))
        .collect()
}

/// The key a line of a block mapping opens with: as written, and as named.
fn key_of(line: &str) -> Option<(&str, &str)> {
    let quote = line.chars().next().filter(|c| matches!(c, '"' | '\''));
    let (written, name) = if let Some(quote) = quote {
        let end = 1 + line[1..].find(quote)?;
        (&line[..=end], &line[1..end])
    } else {
        let last = line.ends_with(':').then(|| line.len() - 1);
        let end = line.find(": ").or(last)?;
        let written = line[..end].trim_end();
        (written, written)
    };
    let rest = line[written.len()..].trim_start().strip_prefix(':')?;
    (rest.is_empty() || rest.starts_with(' ')).then_some((written, name))
}

/// `text` with the value under each of `keys` replaced by the placeholder,
/// for the layout charts write: a key map opened at the left margin, a key
/// to a line, its value on that line or indented under it. Its caller reads
/// the result back and keeps it only where it is the document it meant.
fn blanked_in_place(text: &str, keys: &[String]) -> String {
    let mut out = String::with_capacity(text.len());
    let mut in_map = false;
    let mut key_indent = None;
    let mut blanking = None;
    for line in text.split_inclusive('\n') {
        let said = line.trim_end();
        let indent = said.len() - said.trim_start().len();
        if let Some(under) = blanking {
            if said.is_empty() || indent > under {
                continue;
            }
            blanking = None;
        }
        if said.is_empty() || said.trim_start().starts_with('#') {
            out.push_str(line);
            continue;
        }
        if indent == 0 {
            let opened = key_of(said).filter(|(written, _)| said[written.len()..].len() == 1);
            in_map = opened.is_some_and(|(_, name)| KEY_MAPS.iter().any(|(map, _)| *map == name));
            key_indent = None;
        } else if in_map && *key_indent.get_or_insert(indent) == indent {
            let key = key_of(&said[indent..]).filter(|(_, name)| keys.iter().any(|k| k == name));
            if let Some((written, _)) = key {
                let _ = write!(out, "{}{written}: '{WITHHELD_MARKER}'", &said[..indent]);
                out.push_str(&line[said.len()..]);
                blanking = Some(indent);
                continue;
            }
        }
        out.push_str(line);
    }
    out
}

/// The JSON of the release a Helm Secret stores under `release`: base64,
/// and gzip under it since Helm 3.
///
/// # Errors
///
/// In the decoder's own words, where the bytes are neither.
pub fn stored_release_json(stored: &[u8]) -> Result<Vec<u8>, String> {
    use base64::Engine;
    let packed = base64::engine::general_purpose::STANDARD
        .decode(stored)
        .map_err(|e| format!("base64: {e}"))?;
    unzipped(packed)
}

const GZIP: [u8; 2] = [0x1f, 0x8b];

fn unzipped(packed: Vec<u8>) -> Result<Vec<u8>, String> {
    if !packed.starts_with(&GZIP) {
        return Ok(packed);
    }
    let mut json = Vec::new();
    flate2::read::GzDecoder::new(&packed[..])
        .read_to_end(&mut json)
        .map_err(|e| format!("gzip: {e}"))?;
    Ok(json)
}

/// A stored release may hide only provider settings. That alone is not evidence of a private key.
pub(super) fn stored_release_reason(stored: &[u8], typed: bool) -> Option<Withheld> {
    let json = if stored.starts_with(&GZIP) {
        unzipped(stored.to_vec())
    } else if typed || stored.starts_with(b"H4sI") {
        stored_release_json(stored)
    } else {
        return None;
    };
    let release = serde_json::from_slice::<Value>(&json.ok()?).ok()?;
    if !typed && (release.get("chart").is_none() || release.get("info").is_none()) {
        return None;
    }
    match protection(&release) {
        Protection::Clear => None,
        Protection::Provider => Some(Withheld::ProviderInput),
        Protection::Release => Some(Withheld::HelmRelease),
    }
}

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Protection {
    Clear,
    Provider,
    Release,
}

pub(super) fn withholds(value: &Value) -> bool {
    protection(value) != Protection::Clear
}

fn protection(value: &Value) -> Protection {
    use Protection::{Clear, Provider, Release};
    match value {
        Value::String(text) if super::tls::is_key_material(text) => Release,
        Value::String(text) if super::tls::contains_keda_record(text) => Provider,
        Value::Array(items) => items.iter().map(protection).max().unwrap_or(Clear),
        Value::Object(map) => {
            let mut found = Clear;
            if has_keda_fields(value) {
                let mut shown = value.clone();
                redact_keda_value(&mut shown);
                if shown != *value {
                    found = Provider;
                }
            }
            for (key, item) in map {
                if let Some(text) = item.as_str().filter(|_| key == "manifest") {
                    found = found.max(manifest_protection(text));
                }
                found = found.max(protection(item));
                if found == Release {
                    break;
                }
            }
            found
        }
        _ => Clear,
    }
}

fn map_protection(value: &mut Value) -> Protection {
    use Protection::{Clear, Provider, Release};
    let mut found = Clear;
    for (_, reason) in super::tls::redact_key_maps(value, &mut KedaInputs::default()) {
        if reason != Withheld::ProviderInput {
            return Release;
        }
        found = Provider;
    }
    if let Some(items) = value.get_mut("items").and_then(Value::as_array_mut) {
        for item in items {
            found = found.max(map_protection(item));
        }
    }
    if let Some(annotations) = value
        .pointer("/metadata/annotations")
        .and_then(Value::as_object)
    {
        for mut record in annotations
            .values()
            .filter_map(|s| s.as_str().and_then(super::tls::embedded_object))
        {
            found = found.max(map_protection(&mut record));
        }
    }
    found
}

fn manifest_protection(manifest: &str) -> Protection {
    use Protection::{Clear, Provider, Release};
    let mut found = Clear;
    for doc in manifest_documents(manifest) {
        match doc.judged {
            Judged::Empty | Judged::Clean => (),
            Judged::Unread => return Release,
            Judged::Keys { .. } => {
                let original = [doc.head, doc.body].concat();
                let Ok(mut value) = serde_yaml::from_str::<Value>(yaml_source(&original)) else {
                    return Release;
                };
                found = found
                    .max(protection(&value))
                    .max(map_protection(&mut value))
                    .max(Provider);
            }
        }
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const KEY_PEM: &str = include_str!("../../tests/fixtures/leaf.key.pem");
    const LEAF_PEM: &str = include_str!("../../tests/fixtures/leaf.crt.pem");

    fn encoded(text: &str) -> String {
        use base64::Engine;
        base64::engine::general_purpose::STANDARD.encode(text)
    }

    /// The string as a chart's `| quote` renders it: one line, escaped.
    fn quoted(text: &str) -> String {
        serde_json::to_string(text).expect("a string")
    }

    /// The string as a block scalar under a key indented by two.
    fn block(text: &str) -> String {
        let lines: Vec<String> = text.lines().map(|line| format!("    {line}")).collect();
        format!("|\n{}", lines.join("\n"))
    }

    /// The one document of `text`: as it leaves with its own lines kept,
    /// and the keys blanked in it.
    fn kept(text: &str) -> (String, Vec<String>) {
        let mut documents = manifest_documents(text);
        assert_eq!(documents.len(), 1, "{text}");
        match documents.remove(0).judged {
            Judged::Keys {
                keys,
                in_place: Some(text),
                ..
            } => (text, keys),
            _ => panic!("not blanked in place: {text}"),
        }
    }

    /// Helm manifests use the same KEDA redaction door as ordinary YAML.
    #[test]
    fn a_keda_manifest_does_not_hand_provider_values_to_the_screen() {
        let text = "apiVersion: keda.sh/v1alpha1\nkind: ScaledObject\nmetadata:\n  name: payments\nspec:\n  triggers:\n    - type: kafka\n      metadata:\n        password: live-secret\n";
        let (shown, _) = crate::commands::helpers::shown_manifest(text);
        assert!(!shown.contains("live-secret"));
        assert!(shown.contains(WITHHELD_MARKER));
    }

    /// KEDA values stored only in kubectl's annotation are also redacted.
    #[test]
    fn a_keda_annotation_does_not_hand_provider_values_to_the_screen() {
        let text = "apiVersion: keda.sh/v1alpha1\nkind: ScaledObject\nmetadata:\n  name: payments\n  annotations:\n    kubectl.kubernetes.io/last-applied-configuration: '{\"apiVersion\":\"keda.sh/v1alpha1\",\"kind\":\"ScaledObject\",\"spec\":{\"triggers\":[{\"metadata\":{\"password\":\"annotation-secret\"}}]}}'\nspec:\n  triggers: []\n";
        let (shown, _) = crate::commands::helpers::shown_manifest(text);
        assert!(!shown.contains("annotation-secret"));
        assert!(shown.contains(WITHHELD_MARKER));
    }

    /// Dropping an unknown field without recording a replacement reuses the original document.
    #[test]
    fn keda_authentication_ref_extensions_do_not_escape_on_the_manifest_tab() {
        let text = "apiVersion: keda.sh/v1alpha1\nkind: ScaledJob\nspec:\n  triggers:\n    - type: kafka\n      authenticationRef:\n        name: payments\n        extra: provider-value\n";
        let (shown, withheld) = crate::commands::helpers::shown_manifest(text);
        assert!(!shown.contains("provider-value"));
        assert!(shown.contains("payments"));
        assert!(shown.contains(WITHHELD_MARKER));
        assert_eq!(withheld.len(), 1);
    }

    /// A saved configuration can be the only copy of a KEDA object in a chart.
    #[test]
    fn keda_records_in_nested_annotations_are_withheld_from_helm_values() {
        let record = json!({
            "apiVersion":"keda.sh/v1alpha1","kind":"ScaledObject",
            "spec":{"triggers":[{"metadata":{"password":"provider-value"}}]}
        });
        let mut values = json!({"extraObjects":[{
            "apiVersion":"v1","kind":"ConfigMap",
            "metadata":{"annotations":{"previous": record.to_string()}}
        }]});
        let release = json!({"config":values,"chart":{},"info":{}});
        let paths = withhold_strings(&mut values);
        assert!(!values.to_string().contains("provider-value"));
        assert_eq!(paths, ["extraObjects[0].metadata.annotations.previous"]);
        assert_eq!(placeholders_in(&values.to_string()), paths);
        assert!(withholds(&release));
    }

    /// extraDeploy also accepts literal YAML, including multiple manifests in one string.
    #[test]
    fn keda_resources_in_a_yaml_value_are_hidden_in_both_release_readers() {
        let bundle = "apiVersion: v1\nkind: ConfigMap\n---\napiVersion: keda.sh/v1alpha1\nkind: ScaledObject\nspec:\n  triggers:\n    - type: kafka\n      metadata:\n        password: provider-value\n";
        let mut values = json!({"extraDeploy":[bundle,"apiVersion: v1\nkind: ConfigMap"]});
        let release = json!({"config":values,"chart":{},"info":{}});
        assert_eq!(withhold_strings(&mut values), ["extraDeploy[0]"]);
        assert_eq!(values["extraDeploy"][0], WITHHELD_MARKER);
        assert_eq!(values["extraDeploy"][1], "apiVersion: v1\nkind: ConfigMap");
        assert!(withholds(&release));
    }

    /// A chart can take whole resources in its values without rendering them in this release.
    #[test]
    fn keda_objects_in_helm_values_are_hidden_in_both_readers() {
        let mut values = json!({"extraObjects": [{
            "apiVersion": "keda.sh/v1alpha1", "kind": "ScaledObject",
            "spec": {"triggers": [{"type":"kafka", "metadata": {"password": "provider-value"}}]}
        }]});
        let release = json!({"config": values, "chart": {}, "info": {}, "manifest": ""});
        let paths = withhold_strings(&mut values);
        assert_eq!(
            values["extraObjects"][0]["spec"]["triggers"][0]["metadata"]["password"],
            WITHHELD_MARKER
        );
        assert_eq!(
            paths,
            ["extraObjects[0].spec.triggers[0].metadata.password"]
        );
        assert!(withholds(&release));
        assert!(!withholds(
            &json!({"config": {"password": "ordinary-value"}})
        ));
    }

    /// A disabled chart can keep the trigger file in values without rendering a manifest.
    #[test]
    fn keda_untyped_trigger_files_never_leave_the_chart_or_its_storage_secret() {
        let fragment = "- type: rabbitmq\n  metadata:\n    host: internal-broker-value\n";
        for triggers in [
            json!(fragment),
            json!([fragment]),
            json!({"main":{"metadata":{"host":"internal-broker-value"}}}),
        ] {
            let mut values = json!({"worker":{"keda":{"enabled":false,"triggers":triggers}}});
            let release = json!({"config":values,"chart":{},"info":{},"manifest":""});
            let paths = withhold_strings(&mut values);
            assert!(!values.to_string().contains("internal-broker-value"));
            assert_eq!(values["worker"]["keda"]["enabled"], false);
            assert!(!paths.is_empty());
            assert!(withholds(&release));
        }
    }

    /// Scalar settings appear in unrelated versions and revision numbers.
    #[test]
    fn keda_lag_limits_are_not_a_release_revision_or_an_image_tag() {
        let inputs=KedaInputs::from_manifest("apiVersion: keda.sh/v1alpha1\nkind: ScaledObject\nspec:\n  triggers:\n  - type: kafka\n    metadata:\n      lagThreshold: '1'\n      allowIdleConsumers: 'true'\n");
        let mut description = "Rollback to 1".to_string();
        let mut values = json!({"image":{"tag":"1.23"},"flag":"true"});
        assert!(!inputs.text(&mut description));
        assert_eq!(description, "Rollback to 1");
        assert!(inputs.values(&mut values).is_empty());
        assert_eq!(values["image"]["tag"], "1.23");
    }

    /// Helm can infer a number or a boolean before the template quotes a provider credential.
    #[test]
    fn keda_credentials_keep_their_privacy_across_helm_scalar_types() {
        for (field, typed) in [
            ("password", json!(83_927_164)),
            ("sentinelPassword", json!(true)),
            ("apiKey", json!(391)),
            ("token", json!(false)),
            ("customProviderField", json!(27183)),
        ] {
            let text = typed.to_string();
            let manifest=format!("apiVersion: keda.sh/v1alpha1\nkind: ScaledObject\nspec:\n  triggers:\n  - type: redis\n    metadata:\n      {field}: '{text}'\n");
            let inputs = KedaInputs::from_manifest(&manifest);
            let mut values = json!({"backend":{"raw":typed,"quoted":text},"worker":"shop"});
            let mut description = format!("Rejected input {text}");
            let paths = inputs.values(&mut values);
            assert_eq!(values["backend"]["raw"], WITHHELD_MARKER);
            assert_eq!(values["backend"]["quoted"], WITHHELD_MARKER);
            assert_eq!(values["worker"], "shop");
            assert_eq!(paths.len(), 2);
            assert!(inputs.text(&mut description));
            assert_eq!(description, WITHHELD_MARKER);
        }
    }

    /// A service called redis must not erase the type of the trigger that uses it.
    #[test]
    fn keda_trigger_identity_survives_a_provider_copy_only_in_public_fields() {
        let trigger = json!({"type":"redis","name":"provider-connection-from-a-file",
            "metadata":{"address":"redis","password":"provider-connection-from-a-file"}});
        let mut values = json!({
            "keda":{"triggers":[trigger]},
            "other":{"type":"redis","name":"redis"},
            "copy":"redis"
        });
        let mut inputs = KedaInputs::default();
        inputs.include(&values);
        inputs.values(&mut values);
        let shown = &values["keda"]["triggers"][0];
        assert_eq!(shown["type"], "redis");
        assert_eq!(shown["name"], WITHHELD_MARKER);
        assert!(!values
            .to_string()
            .contains("provider-connection-from-a-file"));
        assert_eq!(shown["metadata"]["address"], WITHHELD_MARKER);
        assert_eq!(values["other"]["type"], WITHHELD_MARKER);
        assert_eq!(values["other"]["name"], WITHHELD_MARKER);
        assert_eq!(values["copy"], WITHHELD_MARKER);
    }

    /// Redis settings share their printable form with ordinary one-digit revisions.
    #[test]
    fn keda_redis_settings_do_not_mask_unrelated_release_fields() {
        for (field, setting) in [
            ("databaseIndex", "1"),
            ("enableTLS", "1"),
            ("databaseIndex", "12"),
            ("enableTLS", "0"),
        ] {
            let manifest=format!("apiVersion: keda.sh/v1alpha1\nkind: ScaledObject\nspec:\n  triggers:\n  - type: redis\n    metadata:\n      {field}: '{setting}'\n");
            let inputs = KedaInputs::from_manifest(&manifest);
            let mut description = format!("Rollback to {setting}");
            let before = json!({"image":{"tag":format!("{setting}.23")},"replicaCount":setting.parse::<u64>().unwrap()});
            let mut values = before.clone();
            assert!(!inputs.text(&mut description), "{field}");
            assert_eq!(description, format!("Rollback to {setting}"));
            assert!(inputs.values(&mut values).is_empty());
            assert_eq!(values, before);
        }
    }

    /// Only actual built-in trigger settings can be understood as tuning inputs.
    #[test]
    fn keda_external_triggers_and_authentication_metadata_are_opaque() {
        for (kind, spec) in [
            (
                "ScaledObject",
                "  triggers:\n  - type: external\n    metadata:\n      value: '38124'",
            ),
            (
                "ScaledJob",
                "  triggers:\n  - type: external-push\n    metadata:\n      lagThreshold: '38124'",
            ),
            (
                "TriggerAuthentication",
                "  provider:\n    metadata:\n      threshold: '38124'",
            ),
        ] {
            let manifest = format!("apiVersion: keda.sh/v1alpha1\nkind: {kind}\nspec:\n{spec}\n");
            let inputs = KedaInputs::from_manifest(&manifest);
            let mut values = json!({"copy":38124});
            assert_eq!(inputs.values(&mut values), ["copy"]);
            assert_eq!(values["copy"], WITHHELD_MARKER);
        }
    }

    /// A suffix alone says nothing about a field on an unknown scaler.
    #[test]
    fn keda_only_exempts_controls_on_the_declaring_scaler() {
        for (kind, field) in [
            ("third-party", "databaseIndex"),
            ("redis", "providerAccountNumberLimit"),
            ("redis", "enableProviderToken"),
        ] {
            let mut inputs = KedaInputs::default();
            inputs.include(&json!({"keda":{"triggers":[{"type":kind,"metadata":{(field):"1"}}]}}));
            let mut values = json!({"copy":1,"keep":2});
            assert_eq!(inputs.values(&mut values), ["copy"]);
            assert_eq!(values["copy"], WITHHELD_MARKER);
            assert_eq!(values["keep"], 2);
        }
    }

    /// A declared setting cannot make a password with the same spelling safe.
    #[test]
    fn keda_credentials_take_priority_over_an_equal_tuning_value() {
        let inputs=KedaInputs::from_manifest("apiVersion: keda.sh/v1alpha1\nkind: ScaledObject\nspec:\n  triggers:\n  - type: redis\n    metadata:\n      databaseIndex: '1'\n      password: '1'\n");
        let mut values = json!({"copy":1,"unrelated":2});
        assert_eq!(inputs.values(&mut values), ["copy"]);
        assert_eq!(values["copy"], WITHHELD_MARKER);
        assert_eq!(values["unrelated"], 2);
    }

    /// A chart can index triggers by a friendly name before rendering the list.
    #[test]
    fn keda_named_trigger_maps_and_files_share_the_typed_setting_rules() {
        let trigger = json!({"type":"redis","metadata":{"databaseIndex":"1","password":"private-test-string"}});
        for raw in [
            trigger.clone(),
            json!({"main":trigger}),
            json!([trigger]),
            json!(trigger.to_string()),
            json!({"main":trigger.to_string()}),
        ] {
            let mut values = json!({"keda":{"triggers":raw},"backend":"private-test-string","service":"redis","image":{"tag":"1.23"},"replicaCount":1});
            let mut inputs = KedaInputs::default();
            inputs.include(&values);
            inputs.values(&mut values);
            assert_eq!(values["backend"], WITHHELD_MARKER);
            assert_eq!(values["service"], "redis");
            assert_eq!(values["image"]["tag"], "1.23");
            assert_eq!(values["replicaCount"], 1);
            let mut description = "Rollback to 1".to_string();
            assert!(!inputs.text(&mut description));
        }
    }

    /// A Secret reference names a field to read. It does not contain the provider's value.
    #[test]
    fn keda_reference_names_do_not_hide_unrelated_chart_values() {
        let inputs=KedaInputs::from_manifest("apiVersion: keda.sh/v1alpha1\nkind: TriggerAuthentication\nspec:\n  secretTargetRef:\n  - {name: db, key: host, parameter: host}\n  configMapTargetRef:\n  - {name: config, key: server, parameter: server}\n  env:\n  - {name: REDIS_HOST, parameter: redis}\n");
        let before = json!({"image":"postgres-db","service":"localhost","sidecar":"redis-server","configName":"config"});
        let mut values = before.clone();
        assert!(inputs.values(&mut values).is_empty());
        assert_eq!(values, before);
    }

    /// An inactive chart can still store trigger metadata in the installer's values.
    #[test]
    fn keda_trigger_values_are_hidden_even_without_a_rendered_scaler() {
        let mut values = json!({"worker":{"keda":{"enabled":false,"triggers":[{"type":"external","metadata":{"host":"internal-broker-value"}}]}}});
        let release = json!({"config":values,"chart":{},"info":{},"manifest":""});
        let paths = withhold_strings(&mut values);
        assert_eq!(
            values["worker"]["keda"]["triggers"][0]["metadata"]["host"],
            WITHHELD_MARKER
        );
        assert_eq!(values["worker"]["keda"]["enabled"], false);
        assert_eq!(paths, ["worker.keda.triggers[0].metadata.host"]);
        assert!(withholds(&release));
    }

    /// `helm install --set privateKey=…` put the key on the Values tab in
    /// full. A values tree has no key map: fails if the key is missed four
    /// maps down under a name that says nothing, in a list, or as base64,
    /// wrapped the way `base64` prints it or not.
    #[test]
    fn a_private_key_in_the_values_is_withheld_at_any_depth_under_any_name() {
        let wrapped: Vec<String> = encoded(KEY_PEM)
            .as_bytes()
            .chunks(76)
            .map(|line| String::from_utf8_lossy(line).into_owned())
            .collect();
        let mut values = json!({
            "ingress": { "tls": { "material": { "blob": KEY_PEM, "cert": LEAF_PEM } } },
            "password": "hunter2",
            "replicaCount": 2,
            "servers": [{ "host": "a" }, { "host": "b", "identity": encoded(KEY_PEM) }],
            "wrapped": wrapped.join("\n"),
        });

        let blanked = withhold_strings(&mut values);

        assert_eq!(
            blanked,
            [
                "ingress.tls.material.blob",
                "servers[1].identity",
                "wrapped"
            ]
        );
        assert_eq!(
            values["ingress"]["tls"]["material"]["blob"],
            WITHHELD_MARKER
        );
        assert_eq!(values["servers"][1]["identity"], WITHHELD_MARKER);
        assert_eq!(values["wrapped"], WITHHELD_MARKER);
        let left = values.to_string();
        assert!(!left.contains("PRIVATE KEY") && !left.contains(&encoded(KEY_PEM)[..64]));
    }

    /// Would blank values the rule has no business in: a certificate, a
    /// password, base64 of something else, a string that names a key.
    #[test]
    fn values_with_no_private_key_in_them_are_left_as_they_were() {
        let mut values = json!({
            "tls": { "crt": LEAF_PEM, "crtB64": encoded(LEAF_PEM) },
            "password": "hunter2",
            "keyFile": "/etc/tls/tls.key",
            "note": "paste the PRIVATE KEY here",
            "ports": [80, 443],
        });
        let before = values.clone();

        assert!(withhold_strings(&mut values).is_empty());
        assert_eq!(values, before);
    }

    /// The Secret of the reported chart, `stringData` rendered with
    /// `| quote`. Fails if the key is on the Manifest tab, or if any line
    /// but the key's own is not the chart's to the byte.
    #[test]
    fn a_secret_rendered_with_stringdata_keeps_every_line_but_the_keys() {
        let rendered = |key: &str| {
            format!(
                "---\n# Source: keys/templates/secret.yaml\napiVersion: v1\nkind: Secret\n\
                 metadata: {{name: web-key}}\nstringData:\n  tls.key: {key}\n  \
                 password: \"hunter2\"   # kept\n"
            )
        };

        let (text, keys) = kept(&rendered(&quoted(KEY_PEM)));
        assert_eq!(keys, ["tls.key"]);
        assert_eq!(text, rendered(&format!("'{WITHHELD_MARKER}'")));

        // The same key as a block scalar, under a name that says nothing.
        let noted = |key: &str| rendered(key).replace("tls.key", "note");
        let (text, keys) = kept(&noted(&block(KEY_PEM)));
        assert_eq!(keys, ["note"]);
        assert_eq!(text, noted(&format!("'{WITHHELD_MARKER}'")));
    }

    /// `data` is base64, one `base64 -d` from the key. Fails if the key is
    /// handed over encoded, or the certificate beside it is not.
    #[test]
    fn a_secret_rendered_with_base64_data_keeps_the_certificate_and_not_the_key() {
        let rendered = |key: &str| {
            format!(
                "# Source: web/templates/tls.yaml\napiVersion: v1\nkind: Secret\n\
                 type: kubernetes.io/tls\nmetadata:\n  name: web-tls\ndata:\n  \
                 tls.crt: {}\n  \"tls.key\": {key}\n",
                encoded(LEAF_PEM)
            )
        };

        let (text, keys) = kept(&rendered(&encoded(KEY_PEM)));

        assert_eq!(keys, ["tls.key"]);
        assert_eq!(text, rendered(&format!("'{WITHHELD_MARKER}'")));
    }

    /// A `ConfigMap` is where a key gets pasted. Fails if the key under
    /// `data` or `binaryData` is handed over, or the config beside it is not.
    #[test]
    fn a_configmap_keeps_its_config_and_not_the_key_pasted_beside_it() {
        let rendered = |key: &str, bundle: &str| {
            format!(
                "apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: nginx\ndata:\n  \
                 nginx.conf: |\n    worker_processes 2;\n\n    events {{}}\n  \
                 server.key: {key}\nbinaryData:\n  bundle.p12: {bundle}\n"
            )
        };
        let marker = format!("'{WITHHELD_MARKER}'");

        let (text, mut keys) = kept(&rendered(&block(KEY_PEM), &encoded(KEY_PEM)));

        keys.sort();
        assert_eq!(keys, ["bundle.p12", "server.key"]);
        assert_eq!(text, rendered(&marker, &marker));
    }

    /// Charts render a mapping that names a key twice, and the API server
    /// takes it. A parser that refuses those left the Secret unjudged.
    #[test]
    fn a_document_that_names_a_key_twice_is_still_judged() {
        let rendered = |key: &str| {
            format!(
                "apiVersion: v1\nkind: Secret\nmetadata:\n  name: twice\n  labels:\n    \
                 app: web\n    app: web\ndata:\n  id_rsa: {key}\n"
            )
        };

        let (text, keys) = kept(&rendered(&encoded(KEY_PEM)));

        assert_eq!(keys, ["id_rsa"]);
        assert_eq!(text, rendered(&format!("'{WITHHELD_MARKER}'")));
    }

    /// A document with no `kind` is no object, and has no map whose names
    /// the rule knows: judged like values, by what each string is.
    #[test]
    fn a_document_that_is_no_kubernetes_object_is_judged_string_by_string() {
        let text = format!(
            "# Source: web/templates/settings.yaml\nsettings:\n  signing:\n    material: {}\n  \
             level: debug\n",
            quoted(KEY_PEM)
        );

        let mut documents = manifest_documents(&text);
        let Judged::Keys { shown, keys, .. } = documents.remove(0).judged else {
            panic!("the key was not found");
        };

        assert_eq!(keys, ["settings.signing.material"]);
        assert_eq!(shown["settings"]["signing"]["material"], WITHHELD_MARKER);
        assert_eq!(shown["settings"]["level"], "debug");
    }

    /// `kubectl get -o yaml` writes a `List`, and helm applies one: its
    /// Secrets are objects like any other.
    #[test]
    fn a_list_is_judged_item_by_item() {
        let text = format!(
            "apiVersion: v1\nkind: List\nitems:\n- apiVersion: v1\n  kind: Secret\n  \
             metadata:\n    name: deploy\n  data:\n    id_rsa: {}\n    user: Z2l0\n",
            encoded(KEY_PEM)
        );

        let mut documents = manifest_documents(&text);
        let Judged::Keys { shown, keys, .. } = documents.remove(0).judged else {
            panic!("the key was not found");
        };

        assert_eq!(keys, ["id_rsa"]);
        assert_eq!(shown["items"][0]["data"]["id_rsa"], WITHHELD_MARKER);
        assert_eq!(shown["items"][0]["data"]["user"], "Z2l0");
    }

    /// Text edited in place is offered only where it reads back as the
    /// document meant: a flow map names the key on a line the edit does not
    /// know, and left as it was that line is the key. And a line of prose
    /// that looks like the key's, inside another value, is not blanked.
    #[test]
    fn a_layout_the_lines_do_not_say_plainly_is_not_edited_in_place() {
        let flow = format!(
            "apiVersion: v1\nkind: Secret\nmetadata:\n  name: flow\ndata: {{\"tls.key\": \"{}\"}}\n",
            encoded(KEY_PEM)
        );
        let mut documents = manifest_documents(&flow);
        let Judged::Keys { keys, in_place, .. } = documents.remove(0).judged else {
            panic!("the key was not found");
        };
        assert_eq!(keys, ["tls.key"]);
        assert_eq!(in_place, None);

        let nested = format!(
            "apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: nested\ndata:\n  \
             readme: |\n    server.key: stays, it is prose\n  server.key: {}\n",
            block(KEY_PEM)
        );
        let (text, _) = kept(&nested);
        assert!(
            text.contains("    server.key: stays, it is prose\n"),
            "{text}"
        );
        assert!(!text.contains("PRIVATE KEY"), "{text}");
    }

    /// Values copied off the Values tab hold the placeholder where the key
    /// was. Fails if one is not found at depth, or a value that only quotes
    /// the placeholder is taken for one.
    #[test]
    fn the_placeholder_is_found_wherever_values_still_hold_it() {
        let values = format!(
            "tls:\n  privateKey: '{WITHHELD_MARKER}'\nservers:\n  - key: |\n      \
             {WITHHELD_MARKER}\nreadme: \"the app prints {WITHHELD_MARKER} for a key\"\n"
        );

        assert_eq!(
            placeholders_in(&values),
            ["servers[0].key", "tls.privateKey"]
        );
        assert!(placeholders_in("replicaCount: 2\n").is_empty());
    }

    /// A chart's notes are prose, and prose with a key in it is withheld
    /// whole, as a `ConfigMap` value with a key in it is.
    #[test]
    fn notes_that_print_a_private_key_are_withheld_and_others_are_not() {
        let mut notes = format!("Your key:\n\n{KEY_PEM}\nKeep it safe.\n");
        assert!(withhold_text(&mut notes));
        assert_eq!(notes, WITHHELD_MARKER);

        let mut plain = "1. Get the URL:\n  kubectl get svc web\n".to_string();
        assert!(!withhold_text(&mut plain));
        assert_eq!(plain, "1. Get the URL:\n  kubectl get svc web\n");
    }
}
