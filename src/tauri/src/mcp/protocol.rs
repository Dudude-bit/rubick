#![allow(clippy::needless_pass_by_value)]

use serde::{Deserialize, Serialize};

#[derive(Debug)]
pub enum DecodeError {
    MalformedJson(String),
    InvalidRequest(String),
}

impl std::fmt::Display for DecodeError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::MalformedJson(message) | Self::InvalidRequest(message) => {
                formatter.write_str(message)
            }
        }
    }
}

/// JSON-RPC ids accepted by MCP clients.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum JsonRpcId {
    Number(i64),
    String(String),
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct JsonRpcRequest {
    pub jsonrpc: String,
    pub id: Option<JsonRpcId>,
    pub method: String,
    #[serde(default)]
    pub params: Option<serde_json::Value>,
}

/// Decode one newline-delimited JSON-RPC request.
pub fn decode_request(line: &[u8]) -> Result<JsonRpcRequest, DecodeError> {
    let request: JsonRpcRequest = serde_json::from_slice(line).map_err(|error| {
        DecodeError::MalformedJson(format!("invalid JSON-RPC request: {error}"))
    })?;
    if request.jsonrpc != "2.0" {
        return Err(DecodeError::InvalidRequest(
            "JSON-RPC version must be 2.0".to_string(),
        ));
    }
    if request.method.trim().is_empty() {
        return Err(DecodeError::InvalidRequest(
            "JSON-RPC method must not be empty".to_string(),
        ));
    }
    Ok(request)
}

/// Encode a JSON-RPC error response without leaking internal details.
pub fn encode_error(
    id: Option<JsonRpcId>,
    code: i64,
    message: &str,
) -> Result<Vec<u8>, serde_json::Error> {
    serde_json::to_vec(&serde_json::json!({
        "jsonrpc": "2.0",
        "id": id,
        "error": {
            "code": code,
            "message": message,
        },
    }))
}

/// Encode the MCP initialize result for the protocol version the server implements.
pub fn initialize_response(
    id: Option<JsonRpcId>,
    protocol_version: &str,
) -> Result<Vec<u8>, serde_json::Error> {
    serde_json::to_vec(&serde_json::json!({
        "jsonrpc": "2.0",
        "id": id,
        "result": {
            "protocolVersion": protocol_version,
            "capabilities": { "tools": { "listChanged": false } },
            "serverInfo": { "name": "rubick", "version": env!("CARGO_PKG_VERSION") },
        },
    }))
}

/// Encode the fixed read-only tool catalogue.
pub fn tools_list_response(id: Option<JsonRpcId>) -> Result<Vec<u8>, serde_json::Error> {
    let tools = [
        tool_schema(
            "rubick_cluster_attention",
            "Read what needs attention in one kubeconfig context.",
            serde_json::json!({
                "type": "object",
                "properties": {
                    "context": { "type": "string" },
                    "namespace": { "type": ["string", "null"] }
                },
                "required": ["context"]
            }),
        ),
        tool_schema(
            "rubick_object_story",
            "Read a safe story for one Kubernetes object.",
            serde_json::json!({
                "type": "object",
                "properties": {
                    "context": { "type": "string" },
                    "kind": { "type": "string" },
                    "namespace": { "type": ["string", "null"] },
                    "name": { "type": "string" },
                    "eventLimit": { "type": ["integer", "null"] },
                    "changeLimit": { "type": ["integer", "null"] }
                },
                "required": ["context", "kind", "name"]
            }),
        ),
        tool_schema(
            "rubick_search",
            "Search bounded resource names in one kubeconfig context.",
            serde_json::json!({
                "type": "object",
                "properties": {
                    "context": { "type": "string" },
                    "query": { "type": "string" },
                    "limit": { "type": ["integer", "null"] }
                },
                "required": ["context", "query"]
            }),
        ),
    ];
    serde_json::to_vec(&serde_json::json!({
        "jsonrpc": "2.0",
        "id": id,
        "result": { "tools": tools },
    }))
}

fn tool_schema(
    name: &str,
    description: &str,
    input_schema: serde_json::Value,
) -> serde_json::Value {
    serde_json::json!({
        "name": name,
        "description": description,
        "inputSchema": input_schema,
    })
}
