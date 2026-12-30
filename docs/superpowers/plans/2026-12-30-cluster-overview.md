# One Page for Every Cluster Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a front-door dashboard that reads every kubeconfig context independently and never paints an unreadable cluster as healthy.

**Architecture:** Rust owns a bounded fan-out over `K8sClientManager::temporary_client`, reusing the overview listing pipeline with no active-session mutation. A generated `get_cluster_health` command returns one terminal summary per context. React Query stores summaries under context-keyed entries, and a colocated front-door component renders explicit healthy, attention, unread and failed rows.

**Tech Stack:** Rust, Tauri 2 commands, kube client, Tokio semaphore/timeouts, React 19, TanStack Router, TanStack Query, Zustand, Vite+ tests, English/Russian catalogue.

**Spec:** `docs/superpowers/specs/2026-12-30-cluster-overview-design.md`

## Global Constraints

- The active context, route, namespace scope and credentials must never change while the dashboard reads other contexts.
- A failed, refused or timed-out context must carry its failure and cannot render as healthy or empty.
- The fan-out has a fixed concurrency bound and a per-context deadline.
- Every command is async, registered in `generate_handler!`, and regenerated into the TypeScript bindings.
- All frontend IPC goes through `commands`, all in-app links through `@/lib/links`, all polling through `useLiveQueries` and refresh constants.
- Copy is catalogue-backed in English and Russian. Kubernetes kind and status names stay verbatim.
- Full frontend and Rust verification use the repository's `-j 2` and test-thread limits.

## Review Focus

- One refused context alongside one healthy context must leave only the refused row unknown and keep the healthy row green. Test in the fan-out command and front-door component.
- A slow context must time out without delaying a fast context past the per-context deadline. Test the semaphore worker with a fake client/read closure.
- A refresh must retain each context's last completed answer while its next read is pending. Test the query hook with a stale answer and a pending refetch.
- Switching the active context while a dashboard read is in flight must not retarget the read or overwrite the active page cache. Test the command's explicit context and the hook's query keys.
- A partial overview must show attention plus an unread marker and never say “nothing needs attention”. Test the summary mapper and the row copy.

---

### Task 1: Define the cross-context health contract

**Files:**
- Create: `src/tauri/src/commands/cluster_health.rs`
- Modify: `src/tauri/src/commands/mod.rs`
- Modify: `src/tauri/src/main.rs:207-560`
- Test: `src/tauri/src/commands/cluster_health.rs` inline tests

**Interfaces:**
- Produces `ClusterHealthStatus` with `healthy`, `attention`, `unread`, and `failed` variants.
- Produces `ClusterHealthSummary { context: String, status: ClusterHealthStatus, attention: Vec<ClusterProblem>, unconfirmed: Vec<ClusterProblem>, reason: Option<String>, last_read: Option<DateTime<Utc>>, complete: bool }` serialized in camelCase.
- Produces `pub async fn get_cluster_health(contexts: Vec<String>, state: State<'_, AppState>) -> Result<Vec<ClusterHealthSummary>>`.

- [ ] **Step 1: Write failing contract tests** for empty input, duplicate contexts, stable ordering, and serialization of every status variant.
- [ ] **Step 2: Run the focused Rust test** with `cargo test -p k8s-gui cluster_health -- --test-threads=2` and verify the new tests fail because the contract is absent.
- [ ] **Step 3: Implement the owned types and command shell** in `cluster_health.rs`, accept only context names returned by `K8sClientManager::list_contexts` (context names are kubeconfig identifiers, not DNS labels), and register the module and command.
- [ ] **Step 4: Run the focused Rust test** and verify the contract tests pass.
- [ ] **Step 5: Regenerate bindings** with `make gen-entities-tauri`, verify the command count guard, and inspect the generated `getClusterHealth` signature.
- [ ] **Step 6: Commit** with `feat: add cross-context health contract`.

### Task 2: Implement bounded temporary-client fan-out

**Files:**
- Modify: `src/tauri/src/commands/cluster_health.rs`
- Modify: `src/tauri/src/commands/overview.rs:3581-3650` to expose a temporary-client listing helper
- Test: `src/tauri/src/commands/cluster_health.rs` inline tests

**Interfaces:**
- Consumes `ClusterHealthSummary` from Task 1 and `K8sClientManager::temporary_client`.
- Produces `read_context_health(context: String, state: Arc<AppState>) -> ClusterHealthSummary` with a per-context timeout and a shared semaphore.
- Produces an overview listing helper that accepts `&Client`, `scope: Option<&[String]>`, `Sides`, and no `Here` or active-session cache.

- [ ] **Step 1: Write failing tests** for a fast context plus a refused context, a timeout, a partial overview, and a bounded maximum of concurrent reads using a test closure or mock server.
- [ ] **Step 2: Run the focused Rust tests** and verify they fail before fan-out exists.
- [ ] **Step 3: Extract the no-watch listing path** from `overview.rs` so it can build a `ClusterOverview` from an explicit temporary client with `holders: None`, no `state.here()` and no writes to the active overview cache.
- [ ] **Step 4: Implement the semaphore and `tokio::time::timeout` fan-out**. Preserve input order, return a terminal summary for every context, and map refusal/no-answer through existing error helpers.
- [ ] **Step 5: Run the focused Rust tests** and verify all failure-mode assertions pass.
- [ ] **Step 6: Run `cargo fmt --all -- --check`** and the relevant Rust binary tests.
- [ ] **Step 7: Commit** with `feat: read cluster health across contexts`.

### Task 3: Add the frontend query and summary mapper

**Files:**
- Create: `src/ui/hooks/useClusterHealth.ts`
- Create: `src/ui/lib/cluster-health.ts`
- Create: `src/ui/lib/cluster-health.test.ts`
- Modify: `src/ui/lib/query-keys.ts`
- Modify: `src/ui/generated/commands.ts` through the generator

**Interfaces:**
- `queryKeys.clusterHealth(contexts: readonly string[]): string[]` is the only cache key for the dashboard batch.
- `useClusterHealth(contexts: readonly string[])` returns `data`, `isPending`, `isFetching`, `error`, `refetch` and per-context summaries.
- `clusterHealthWords(summary, t)` returns catalogue-backed status and reason sayings without translating cluster-written names.

- [ ] **Step 1: Write failing mapper tests** for healthy, attention, unread, failed, partial and stale summaries.
- [ ] **Step 2: Run the mapper tests** and verify they fail.
- [ ] **Step 3: Implement the total status-to-presentation map** and the context-keyed query using `useLiveQueries` with the existing shell refresh rate.
- [ ] **Step 4: Run the mapper and hook tests** and verify they pass.
- [ ] **Step 5: Run `bunx tsc --noEmit`** to verify generated command types and query key types.
- [ ] **Step 6: Commit** with `feat: add cluster health query`.

### Task 4: Render the front-door dashboard

**Files:**
- Create: `src/ui/routes/-components/ClusterHealthPanel.tsx`
- Create: `src/ui/routes/-components/ClusterHealthPanel.test.tsx`
- Modify: `src/ui/routes/-components/ClusterFrontDoor.tsx`
- Modify: `src/ui/i18n/catalogue.ts`
- Modify: `src/ui/i18n/ru.ts`

**Interfaces:**
- `ClusterHealthPanel` accepts `contexts: ContextInfo[]` and `onSelect(context: string)`.
- Rows use `clusterLink(context)` and expose retry for unread/failed summaries.

- [ ] **Step 1: Write failing component tests** for all statuses, last-read age, retry, keyboard focus and navigation.
- [ ] **Step 2: Run the component tests** and verify they fail.
- [ ] **Step 3: Implement the panel** above the existing picker with role tokens, explicit unknown/failure copy, and no raw path strings.
- [ ] **Step 4: Add English and Russian catalogue entries** with all placeholders supplied.
- [ ] **Step 5: Run the component tests, lint and TypeScript** and verify they pass.
- [ ] **Step 6: Commit** with `feat: show health for every cluster`.

### Task 5: End-to-end verification and independent review

**Files:**
- Modify: `src/tauri/tests/live/main.rs` or the existing live module for a two-context scenario, only if the harness can provide two contexts without new infrastructure.
- Test: all touched frontend and Rust tests.

- [ ] **Step 1: Run `bun run lint`**.
- [ ] **Step 2: Run `bunx tsc --noEmit`**.
- [ ] **Step 3: Run `bun run test`** and read every non-zero tally.
- [ ] **Step 4: Run `bun run build`**.
- [ ] **Step 5: Run `cargo fmt --all -- --check`**.
- [ ] **Step 6: Run `cargo test --workspace -j 2 -- --test-threads=2`**.
- [ ] **Step 7: Run the live kind scenario** when two contexts are available, otherwise record the exact missing fixture and keep the unit coverage as evidence.
- [ ] **Step 8: Open a PR linked to #344, request CodeRabbit, wait for independent review and CI, fix every real finding, and request separate merge approval.**

