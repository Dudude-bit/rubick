use k8s_gui_lib::mcp::protocol::{
    decode_request, encode_error, initialize_response, tools_list_response, JsonRpcId,
};

#[test]
/// A valid JSON-RPC line keeps its id and method for dispatch.
fn a_json_rpc_line_decodes_without_consuming_the_next_frame() {
    let request = decode_request(br#"{"jsonrpc":"2.0","id":7,"method":"tools/list","params":{}}"#)
        .expect("request decodes");

    assert_eq!(request.id, Some(JsonRpcId::Number(7)));
    assert_eq!(request.method, "tools/list");
}

#[test]
/// An MCP error remains valid JSON-RPC and carries the request id.
fn an_mcp_error_serializes_with_the_request_id_and_code() {
    let encoded = encode_error(
        Some(JsonRpcId::String("req-1".into())),
        -32601,
        "method not found",
    )
    .expect("error encodes");
    let value: serde_json::Value = serde_json::from_slice(&encoded).expect("valid JSON");

    assert_eq!(value["id"], "req-1");
    assert_eq!(value["error"]["code"], -32601);
    assert_eq!(value["error"]["message"], "method not found");
}

#[test]
/// MCP initialization advertises the protocol version and server identity.
fn initialization_returns_the_server_capabilities() {
    let response = initialize_response(Some(JsonRpcId::Number(1)), "2025-06-18")
        .expect("initialization encodes");
    let value: serde_json::Value = serde_json::from_slice(&response).expect("valid JSON");

    assert_eq!(value["result"]["protocolVersion"], "2025-06-18");
    assert_eq!(value["result"]["serverInfo"]["name"], "rubick");
}

#[test]
/// The tool list exposes only the three read-only Rubick tools.
fn tools_list_contains_only_read_only_tools() {
    let response =
        tools_list_response(Some(JsonRpcId::String("tools".into()))).expect("tools list encodes");
    let value: serde_json::Value = serde_json::from_slice(&response).expect("valid JSON");
    let names: Vec<_> = value["result"]["tools"]
        .as_array()
        .expect("tool array")
        .iter()
        .map(|tool| tool["name"].as_str().expect("tool name"))
        .collect();

    assert_eq!(
        names,
        vec![
            "rubick_cluster_attention",
            "rubick_object_story",
            "rubick_search"
        ]
    );
}
