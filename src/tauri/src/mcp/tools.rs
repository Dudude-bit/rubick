//! Read-only MCP tools backed by the same Rust readers as the GUI.

use kube::api::{Api, DynamicObject};
use kube::discovery::ApiResource;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::commands::connections::connections_of;
use crate::commands::helpers::ResourceContext;
use crate::commands::overview::listed_overview_for_client_in;
use crate::error::{Error, Result};
use crate::mcp::context::ContextReader;
use crate::resources::{shown, WITHHELD_MARKER};
use crate::search::{
    Coordinates, SearchContextStatus, SearchManager, SearchRequest, SEARCHABLE_KINDS,
};
use crate::validation::{validate_dns_label, validate_dns_subdomain};

const DEFAULT_LIMIT: u32 = 50;
const MAX_LIMIT: u32 = 100;
pub const MAX_RESPONSE_BYTES: usize = 256 * 1024;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AttentionInput {
    context: String,
    namespace: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ObjectStoryInput {
    context: String,
    kind: String,
    namespace: Option<String>,
    name: String,
    event_limit: Option<u32>,
    change_limit: Option<u32>,
}

#[derive(Debug, Deserialize)]
struct SearchInput {
    context: String,
    query: String,
    limit: Option<u32>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct SearchHit {
    kind: String,
    group: String,
    plural: String,
    namespace: Option<String>,
    name: String,
    uid: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct SearchUnread {
    kind: String,
    group: String,
    plural: String,
    message: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct SearchOutput {
    query: String,
    hits: Vec<SearchHit>,
    unread: Vec<SearchUnread>,
    complete: bool,
    truncated: bool,
}

/// Dispatch one of the three read-only tools.
pub async fn call(name: &str, params: Option<Value>) -> Result<Value> {
    match name {
        "rubick_cluster_attention" => attention(parse(params)?).await,
        "rubick_object_story" => object_story(parse(params)?).await,
        "rubick_search" => search(parse(params)?).await,
        _ => Err(Error::InvalidInput(format!("unknown MCP tool: {name}"))),
    }
}

fn parse<T: for<'de> Deserialize<'de>>(params: Option<Value>) -> Result<T> {
    serde_json::from_value(params.unwrap_or_else(|| Value::Object(serde_json::Map::default())))
        .map_err(|error| Error::InvalidInput(format!("invalid tool arguments: {error}")))
}

async fn attention(input: AttentionInput) -> Result<Value> {
    let namespace = validate_namespace(input.namespace)?;
    let reader = ContextReader::load(&input.context).await?;
    let overview = listed_overview_for_client_in(&reader.client, namespace.as_deref()).await?;
    safe_value(
        serde_json::to_value(overview).map_err(|error| Error::Serialization(error.to_string()))?,
    )
}

async fn object_story(input: ObjectStoryInput) -> Result<Value> {
    let namespace = validate_namespace(input.namespace)?;
    validate_dns_subdomain(&input.name)?;
    let reader = ContextReader::load(&input.context).await?;
    let (resource, cluster_scoped) = resource_for_kind_on_reader(&reader, &input.kind).await?;
    if cluster_scoped && namespace.is_some() {
        return Err(Error::InvalidInput(format!(
            "{kind} is cluster-scoped",
            kind = input.kind
        )));
    }
    let api = if cluster_scoped {
        Api::<DynamicObject>::all_with((*reader.client).clone(), &resource)
    } else {
        match namespace.as_deref() {
            Some(namespace) => Api::<DynamicObject>::namespaced_with(
                (*reader.client).clone(),
                namespace,
                &resource,
            ),
            None => Api::<DynamicObject>::all_with((*reader.client).clone(), &resource),
        }
    };
    let object = api.get(&input.name).await.map_err(Error::from)?;
    let shown_object = shown(&object).map_err(|error| Error::Serialization(error.to_string()))?;
    let event_limit = input.event_limit.unwrap_or(DEFAULT_LIMIT).min(MAX_LIMIT);
    let change_limit = input.change_limit.unwrap_or(DEFAULT_LIMIT).min(MAX_LIMIT);
    let mut result = serde_json::json!({
        "context": reader.context,
        "kind": resource.kind,
        "namespace": object.metadata.namespace,
        "name": object.metadata.name,
        "uid": object.metadata.uid,
        "object": shown_object,
        "notChecked": [
            { "kind": "events", "reason": "MCP story reader does not load event history yet" },
            { "kind": "changes", "reason": "MCP story reader does not load timeline history yet" }
        ],
        "events": { "items": [], "complete": false, "limit": event_limit },
        "changes": { "items": [], "complete": false, "limit": change_limit },
    });
    if !cluster_scoped {
        let ctx = ResourceContext::held(&reader.client, namespace, false)?;
        match connections_of(&ctx, &input.kind, &input.name, None).await {
            Ok(connections) => {
                result["connections"] = serde_json::to_value(connections)
                    .map_err(|error| Error::Serialization(error.to_string()))?;
            }
            Err(error) => result["notChecked"]
                .as_array_mut()
                .expect("story notChecked is an array")
                .push(serde_json::json!({
                    "kind": "connections",
                    "code": error.code(),
                    "message": error.said(),
                })),
        }
    }
    let _ = (input.event_limit, input.change_limit);
    let too_large =
        serde_json::to_vec(&result).map_or(true, |bytes| bytes.len() > MAX_RESPONSE_BYTES);
    if too_large {
        result["object"] = serde_json::json!({
            "metadata": {
                "name": result["name"],
                "namespace": result["namespace"],
                "uid": result["uid"],
            }
        });
        result["truncated"] = Value::Bool(true);
        result["truncationReason"] =
            Value::String("object exceeded the MCP response byte limit".to_string());
    }
    safe_value(result)
}

async fn search(input: SearchInput) -> Result<Value> {
    let query = input.query.trim().to_ascii_lowercase();
    if query.len() < crate::search::MIN_QUERY_LEN {
        return Err(Error::InvalidInput(format!(
            "query must contain at least {} characters",
            crate::search::MIN_QUERY_LEN
        )));
    }
    let reader = ContextReader::load(&input.context).await?;
    let limit = input.limit.unwrap_or(DEFAULT_LIMIT).clamp(1, MAX_LIMIT) as usize;
    let mut events = reader.state.subscribe();
    let handle = SearchManager::start_from_request(
        &reader.state,
        SearchRequest {
            query: input.query.clone(),
            contexts: vec![reader.context.clone()],
            all_contexts: false,
            scope: None,
            kinds: None,
            session: None,
            everything: false,
            connect_contexts: Vec::new(),
            limit_per_context: Some(limit as u32),
        },
    )
    .await?;
    reader
        .state
        .search_manager
        .mark_subscribed(&handle.search_id)?;
    let mut hits = Vec::new();
    let mut unread = Vec::new();
    let mut locally_truncated = false;
    let outcome: Result<(bool, bool)> = async {
        loop {
            let event = tokio::time::timeout(std::time::Duration::from_secs(30), events.recv())
                .await
                .map_err(|_| Error::InvalidInput("search timed out".to_string()))?
                .map_err(|error| Error::Internal(format!("search event stream: {error}")))?;
            match event {
                crate::state::AppEvent::SearchHits {
                    search_id,
                    context,
                    hits: batch,
                    ..
                } if search_id == handle.search_id && context == reader.context => {
                    hits.extend(batch.into_iter().map(|hit| SearchHit {
                        kind: hit.kind,
                        group: hit.group,
                        plural: hit.plural,
                        namespace: hit.namespace,
                        name: hit.name,
                        uid: Some(hit.uid),
                    }));
                    if hits.len() > limit {
                        hits.truncate(limit);
                        locally_truncated = true;
                    }
                }
                crate::state::AppEvent::SearchStatus {
                    search_id,
                    context,
                    status,
                    unreadable,
                    truncated: capped,
                    ..
                } if search_id == handle.search_id && context == reader.context => {
                    unread.extend(unreadable.into_iter().map(|item| SearchUnread {
                        kind: item.kind,
                        group: item.group,
                        plural: item.plural,
                        message: item.message,
                    }));
                    break Ok((
                        matches!(status, SearchContextStatus::Done)
                            && unread.is_empty()
                            && !capped
                            && !locally_truncated,
                        capped || locally_truncated,
                    ));
                }
                _ => {}
            }
        }
    }
    .await;
    reader.state.search_manager.cancel(&handle.search_id);
    let (complete, truncated) = outcome?;
    safe_value(
        serde_json::to_value(SearchOutput {
            query: input.query,
            hits,
            unread: unread.clone(),
            complete,
            truncated,
        })
        .map_err(|error| Error::Serialization(error.to_string()))?,
    )
}

async fn resource_for_kind_on_reader(
    reader: &ContextReader,
    kind: &str,
) -> Result<(ApiResource, bool)> {
    let Some(entry) = SEARCHABLE_KINDS.iter().find(|entry| entry.label == kind) else {
        return Err(Error::InvalidInput(format!(
            "unsupported resource kind: {kind}"
        )));
    };
    match &entry.coordinates {
        Coordinates::Typed(make) => Ok((make(), entry.cluster_scoped)),
        Coordinates::Served { group, plural } => {
            let here = reader.state.here_for(reader.context.clone())?;
            let served = here.served(group, plural).await?.ok_or_else(|| {
                Error::InvalidInput(format!("resource kind is not served: {kind}"))
            })?;
            Ok((served.resource, !served.namespaced))
        }
    }
}

fn validate_namespace(namespace: Option<String>) -> Result<Option<String>> {
    namespace
        .map(|namespace| {
            validate_dns_label(&namespace)?;
            Ok(namespace)
        })
        .transpose()
}

fn safe_value(value: Value) -> Result<Value> {
    let bytes =
        serde_json::to_vec(&value).map_err(|error| Error::Serialization(error.to_string()))?;
    if bytes.len() > MAX_RESPONSE_BYTES {
        return Err(Error::InvalidInput(format!(
            "MCP response exceeds {MAX_RESPONSE_BYTES} bytes"
        )));
    }
    if String::from_utf8_lossy(&bytes).contains(WITHHELD_MARKER) {
        return Err(Error::Serialization(
            "withheld value in MCP response".to_string(),
        ));
    }
    Ok(value)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    /// A response containing the withheld marker must never cross the MCP boundary.
    fn a_withheld_marker_is_rejected_from_tool_output() {
        let value = serde_json::json!({"data": WITHHELD_MARKER});
        assert!(safe_value(value).is_err());
    }

    #[test]
    /// A response larger than the IPC budget is rejected before framing.
    fn an_oversized_tool_output_is_rejected_before_serialization() {
        let value = serde_json::json!({"text": "x".repeat(MAX_RESPONSE_BYTES)});
        assert!(safe_value(value).is_err());
    }

    #[test]
    /// Only the registered searchable kinds can be requested for an object story.
    fn an_object_story_kind_must_be_registered() {
        assert!(SEARCHABLE_KINDS.iter().any(|entry| entry.label == "Pod"));
        assert!(!SEARCHABLE_KINDS
            .iter()
            .any(|entry| entry.label == "made-up-kind"));
    }
}
