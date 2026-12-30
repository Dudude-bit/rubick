//! Headless, read-only Model Context Protocol support.

pub mod context;
pub mod protocol;
pub mod tools;

use protocol::{
    decode_request, encode_error, initialize_response, tools_list_response, DecodeError,
};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

const PROTOCOL_VERSION: &str = "2025-06-18";
const MAX_FRAME_BYTES: usize = 256 * 1024;

/// Run the MCP server over newline-delimited JSON-RPC on stdin/stdout.
pub async fn run_stdio() -> std::io::Result<()> {
    let stdin = tokio::io::stdin();
    let mut lines = BufReader::new(stdin).lines();
    let mut stdout = tokio::io::stdout();

    while let Some(line) = lines.next_line().await? {
        let response = match decode_request(line.as_bytes()) {
            Ok(request) => Box::pin(dispatch(request)).await,
            Err(error) => {
                let code = match error {
                    DecodeError::MalformedJson(_) => -32700,
                    DecodeError::InvalidRequest(_) => -32600,
                };
                Some(encode_error(None, code, &error.to_string()).map_err(std::io::Error::other))
            }
        };
        if let Some(response) = response {
            let response = response?;
            let response = if response.len() > MAX_FRAME_BYTES {
                encode_error(None, -32001, "MCP response exceeds the byte limit")
                    .map_err(std::io::Error::other)?
            } else {
                response
            };
            stdout.write_all(&response).await?;
            stdout.write_all(b"\n").await?;
            stdout.flush().await?;
        }
    }
    Ok(())
}

async fn dispatch(request: protocol::JsonRpcRequest) -> Option<Result<Vec<u8>, std::io::Error>> {
    request.id.as_ref()?;
    let id = request.id.clone();
    let result = match request.method.as_str() {
        "initialize" => initialize_response(id, PROTOCOL_VERSION),
        "initialized" => return None,
        "ping" => serde_json::to_vec(&serde_json::json!({
            "jsonrpc": "2.0",
            "id": id,
            "result": {},
        })),
        "tools/list" => tools_list_response(id),
        "tools/call" => Box::pin(dispatch_tool_call(id, request.params)).await,
        _ => encode_error(id, -32601, "method not found"),
    };
    Some(result.map_err(std::io::Error::other))
}

async fn dispatch_tool_call(
    id: Option<protocol::JsonRpcId>,
    params: Option<serde_json::Value>,
) -> Result<Vec<u8>, serde_json::Error> {
    let Some(object) = params.as_ref().and_then(serde_json::Value::as_object) else {
        return encode_error(id, -32602, "tool arguments must be an object");
    };
    let Some(name) = object.get("name").and_then(serde_json::Value::as_str) else {
        return encode_error(id, -32602, "tool name is required");
    };
    let arguments = object.get("arguments").cloned();
    match Box::pin(tools::call(name, arguments)).await {
        Ok(value) => serde_json::to_vec(&serde_json::json!({
            "jsonrpc": "2.0",
            "id": id,
            "result": {
                "content": [{"type": "text", "text": serde_json::to_string(&value)?}],
                "structuredContent": value,
                "isError": false,
            },
        })),
        Err(error) => encode_error(id, -32000, &error.said()),
    }
}
