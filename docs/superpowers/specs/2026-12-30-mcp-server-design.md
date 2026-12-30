# Rubick read-only MCP server

## Intent

Issue #343 asks for a local, read-only MCP server that lets an agent ask the
same cluster questions Rubick answers for a person. The first release covers
the active kubeconfig context selected explicitly by the caller and returns
structured answers with an explicit list of what was not checked and why.

The server is off by default. It runs only when a user starts
`Rubick mcp serve` and speaks MCP JSON-RPC over stdin/stdout. It never opens a
TCP listener, changes the cluster, starts an interactive login, or returns a
private value.

## Goals

- Expose a stable MCP stdio entry point from the existing Rubick executable.
- Let an agent ask what needs attention in one context and why.
- Let an agent ask for one object's story with status, related events, recent
  changes, connections, and unread portions.
- Carry unknown and refused reads as structured data instead of empty lists or
  healthy defaults.
- Reuse the Rust resource readers and the existing redaction doors so Secret
  values, private keys, credentials and withheld markers never cross MCP.
- Keep output bounded and deterministic. Every tool response has a byte cap
  and pagination or truncation metadata where the source is larger.

## Non-goals

- No MCP prompts, sampling, roots, subscriptions or remote HTTP transport in
  the first release.
- No mutation tools, shell commands, exec, port-forward, drain, apply, delete,
  or credential-management actions.
- No automatic access to whichever context happens to be current in the GUI.
  The caller must pass a context name and it must exist in kubeconfig.
- No real cloud sign-in initiated by an agent request.

## Safety and data contract

The server accepts only a context name and read-only query fields. It validates
resource kind, namespace and name with the existing DNS validators. It creates
a client through `K8sClientManager` for that context and asks the same Rust
readers used by the app. A failed, refused or timed-out read stays an explicit
unread item with its error code and safe reason.

All object-shaped data passes through `resources::tls::{shown, shown_value,
shown_text, annotations_of, editor_yaml}` or an existing safe summary type.
The MCP response is rejected if the withheld marker appears anywhere in the
serialized result. Secret data, private keys, bearer tokens, kubeconfig
credentials and raw YAML are never returned.

The server writes protocol JSON-RPC only to stdout. Diagnostics go to the
existing file logger or stderr so an agent never receives log noise as a
protocol frame.

## Tools

### `rubick_cluster_attention`

Input `{ "context": string, "namespace": string | null }`.

Returns the bounded `ClusterOverview` attention summary for the requested
scope. It includes problems, unconfirmed rows, unread kinds and warning-event
gaps. It also returns `complete`, `readAt`, and a `notChecked` array containing
the exact kind and safe reason for every unanswered read.

### `rubick_object_story`

Input `{ "context": string, "kind": string, "namespace": string | null,
"name": string, "eventLimit": number | null, "changeLimit": number | null }`.

Returns a safe object summary, its current status facts, the object-scoped
event story, bounded change history, connection edges and `notChecked`. Missing
objects, refused reads and objects whose related kind belongs to another
vendor are distinct states in the response.

### `rubick_search`

Input `{ "context": string, "query": string, "limit": number | null }`.

Returns bounded resource hits from the same search reader as the command
palette. Each context result has a terminal status and unread reason when a
kind could not be searched.

## Process and protocol

`main` checks for the exact `mcp serve` argument before constructing the Tauri
window. The MCP runner initializes tracing and the TLS provider, loads
kubeconfig, validates each JSON-RPC request, and dispatches only the three
named tools. Unknown methods and unknown tools return JSON-RPC errors. EOF
shuts the process down cleanly.

The protocol layer is independent of the readers. It owns framing, request
validation, byte limits, error mapping and withheld-value scanning. The reader
layer owns context selection and safe product data. This keeps MCP usable in a
headless process without importing Tauri window state.

## Approaches considered

1. A loopback HTTP server inside the running GUI would share active caches but
   would add a network listener and a lifecycle/authentication surface.
2. A separate `rubick-mcp` sidecar would isolate the GUI but duplicate packaging
   and context/client setup.
3. The selected approach is a stdio mode in the existing binary. It is local,
   off by default, easy for MCP clients to launch, and keeps one Rust reader
   implementation as the reference client.

## Verification

- Unit tests cover framing, dispatch, context validation, byte bounds,
  withheld-marker rejection and JSON-RPC errors.
- Rust integration tests run the server as a child process with a fixture
  kubeconfig and a kind cluster for real read, refusal and unread cases.
- The existing full Rust and frontend suites remain required.
- A manual stdio smoke sends `initialize`, `tools/list`, one attention request,
  one object story request and EOF, then asserts protocol-only stdout.
