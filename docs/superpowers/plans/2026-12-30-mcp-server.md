# Rubick read-only MCP server Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add an off-by-default `Rubick mcp serve` stdio server with three bounded, read-only MCP tools that expose safe cluster attention, object stories and search results.

**Architecture:** `main` detects the exact `mcp serve` mode before creating a Tauri window. A headless runner owns JSON-RPC framing and dispatch, while a tool layer creates a validated context client and calls existing Rust readers. Every response passes through a byte bound and withheld-value scan before it reaches stdout.

**Tech Stack:** Rust 2021, Tokio, serde/serde_json, kube, existing `AppState`, `K8sClientManager`, resource redaction helpers and search/overview/connections/timeline modules.

**Spec:** `docs/superpowers/specs/2026-12-30-mcp-server-design.md`

## Global Constraints

- The server is stdio-only and off by default. It must not open a TCP listener.
- Tools are read-only. No apply, delete, exec, drain, port-forward, credential-management or interactive login path is callable.
- Every request names a kubeconfig context. Unknown contexts fail before any client lookup.
- Refused, timed-out and partial reads stay explicit in `notChecked`; empty collections never stand for failed reads.
- Every object-shaped answer passes through the existing redaction helpers, and any withheld marker in a serialized response is rejected.
- Protocol frames go to stdout. Diagnostics go to stderr or the existing log file.
- Full Rust and frontend suites remain required, with Mac full runs using `-j 2` and `-- --test-threads=2`.

## Review Focus

- A context with a forbidden Secret list must return an unread item and zero Secret values. Test in the attention tool integration test.
- An unknown context must fail before a kube client is built. Test in the dispatcher test.
- A large object story must be bounded and say it was truncated. Test in the response-limit test.
- A private key nested under an object or event message must never reach stdout. Test with the withheld corpus and serialized tool output.
- EOF and malformed JSON must terminate or return a JSON-RPC error without corrupting the next frame. Test in protocol tests.

---

### Task 1: Protocol framing and headless entrypoint

**Files:**
- Create: `src/tauri/src/mcp/mod.rs`
- Create: `src/tauri/src/mcp/protocol.rs`
- Create: `src/tauri/src/mcp/protocol_tests.rs` or inline tests beside `protocol.rs`
- Modify: `src/tauri/src/lib.rs`
- Modify: `src/tauri/src/main.rs`

**Interfaces:**
- Produces `pub async fn run_stdio() -> k8s_gui_lib::error::Result<()>`.
- Produces `JsonRpcRequest`, `JsonRpcResponse`, `McpError` and a line-framed read/write loop with one response per request.
- `main` calls `run_stdio()` and exits before `tauri::Builder` when `argv[1..] == ["mcp", "serve"]`.

- [ ] **Step 1: Write failing protocol tests** for initialize, tools/list, one request/one response, malformed JSON, unknown method, EOF and stdout-only framing.
- [ ] **Step 2: Run the protocol tests** and verify they fail because the module and runner do not exist.
- [ ] **Step 3: Implement the protocol types and line loop** with JSON-RPC ids, MCP initialize metadata, tool listing dispatch hook, stderr-only diagnostics and a fixed request/response byte ceiling.
- [ ] **Step 4: Add the early `mcp serve` branch** before GUI initialization, initialize tracing/TLS for headless mode, and return a non-zero process result on fatal setup errors.
- [ ] **Step 5: Run protocol tests and a child-process smoke** that sends initialize, tools/list and EOF. Verify stdout contains only protocol JSON.
- [ ] **Step 6: Commit** `feat: add stdio mcp protocol`.

### Task 2: Context-bound reader and attention tool

**Files:**
- Create: `src/tauri/src/mcp/context.rs`
- Create: `src/tauri/src/mcp/tools.rs`
- Create: `src/tauri/src/mcp/tools_tests.rs`
- Modify: `src/tauri/src/commands/overview.rs` only if a safe reader helper must become `pub(crate)`

**Interfaces:**
- `ContextReader::load(context: &str) -> Result<Self>` validates the name, loads kubeconfig, verifies the context exists and connects with the existing client manager.
- `attention(input: AttentionInput) -> Result<AttentionOutput>` returns bounded problems, unconfirmed rows, unread kinds, `complete`, `readAt` and `notChecked`.

- [ ] **Step 1: Write failing tests** for unknown context rejection, a healthy overview, a forbidden/partial read carried in `notChecked`, and a bounded response.
- [ ] **Step 2: Run the tests** and confirm the missing MCP reader/tool fails for the intended reason.
- [ ] **Step 3: Implement `ContextReader`** using `AppState::new`, `load_kubeconfig`, `list_contexts` and `connect`, with no current-window or interactive-login fallback.
- [ ] **Step 4: Implement `rubick_cluster_attention`** by calling `listed_overview_for_client` with optional namespace scope and mapping the existing overview contract without translating cluster-written words.
- [ ] **Step 5: Add refusal/unread integration coverage** against the existing narrow kind identity and assert no empty-list-as-success result.
- [ ] **Step 6: Commit** `feat: expose cluster attention through mcp`.

### Task 3: Safe object story and connections

**Files:**
- Create: `src/tauri/src/mcp/story.rs`
- Create: `src/tauri/src/mcp/story_tests.rs`
- Modify: `src/tauri/src/commands/events.rs` to expose a bounded internal events reader if needed
- Modify: `src/tauri/src/commands/timeline.rs` to expose a read-only internal timeline helper if needed
- Modify: `src/tauri/src/resources/*` only where an existing redaction-safe summary is not reusable

**Interfaces:**
- `object_story(input: ObjectStoryInput) -> Result<ObjectStoryOutput>` validates `kind`, `namespace` and `name`, then returns safe object status, bounded events, bounded changes, connection edges and `notChecked`.

- [ ] **Step 1: Write failing tests** for a normal object, missing object, refused neighbor, bounded event/change limits, and a Secret/private-key fixture that must be withheld.
- [ ] **Step 2: Run the tests** and verify the story implementation is absent or fails on the expected assertion.
- [ ] **Step 3: Reuse `ResourceContext`, existing dynamic-object summaries and `connections_of`** for the object and connection sections. Keep vendor-owned unrelated kinds as `null`/unread according to the existing contract.
- [ ] **Step 4: Extract bounded internal readers** from events and timeline without adding new Tauri commands. Preserve existing pagination, identity and unread semantics.
- [ ] **Step 5: Pass every object/value/text field through the existing redaction doors**, scan the final response for `WITHHELD_MARKER`, and return an explicit refusal if the bound is exceeded.
- [ ] **Step 6: Commit** `feat: expose safe object stories through mcp`.

### Task 4: Search tool and dispatcher

**Files:**
- Modify: `src/tauri/src/mcp/tools.rs`
- Modify: `src/tauri/src/mcp/mod.rs`
- Create: `src/tauri/src/mcp/search_tests.rs`

**Interfaces:**
- `search(input: SearchInput) -> Result<SearchOutput>` validates the query and limit, runs the existing bounded `SearchManager` request for one context, waits for terminal status, and returns hits plus unread context/kind details.

- [ ] **Step 1: Write failing tests** for a successful search, an unread kind, a context failure and the configured hit limit.
- [ ] **Step 2: Run the tests** and verify the dispatcher has no search tool yet.
- [ ] **Step 3: Adapt the existing search plan/manager** to a headless request and collect its events until the context reaches a terminal state, without creating a Tauri event listener.
- [ ] **Step 4: Register exactly three tools** in tools/list and reject every other tool name, including all mutation-like names.
- [ ] **Step 5: Run protocol, tool and integration tests** and verify stable JSON shapes and terminal statuses.
- [ ] **Step 6: Commit** `feat: add bounded mcp search`.

### Task 5: Full verification, live kind smoke and documentation

**Files:**
- Create: `src/tauri/tests/mcp_stdio.rs`
- Modify: `README.md` with the local `Rubick mcp serve` launch example and safety statement
- Modify: `docs/superpowers/specs/2026-12-30-mcp-server-design.md` only for verified deviations

- [ ] **Step 1: Run the child-process MCP smoke** against a dedicated kind context. Exercise initialize, tools/list, attention, object story, search, refusal and EOF.
- [ ] **Step 2: Run `cargo fmt --all -- --check` and `cargo clippy --workspace --all-targets -j 2 -- -D warnings`.**
- [ ] **Step 3: Run `cargo test --workspace -j 2 -- --test-threads=2` and `bun run test`.** Read every non-zero tally.
- [ ] **Step 4: Run `bun run lint`, `bunx tsc --noEmit` and `bun run build`.** Record normal chunk warnings separately from failures.
- [ ] **Step 5: Run the independent review and CodeRabbit review.** If CodeRabbit rate-limits, wait for the stated reset and rerun before requesting merge approval.
- [ ] **Step 6: Commit documentation and verification updates** only after all checks are recorded.

