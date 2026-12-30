# One page for every cluster

## Intent

Give a person responsible for several kubeconfig contexts one screen that
answers which clusters are connected, which need attention, which could not be
read, and when each answer last completed. A context that has not answered is
always shown as unknown or failed. It is never shown as healthy by default.

## Goals

- List every context returned by the kubeconfig reader.
- Read a bounded health summary for each context without changing the active
  cluster, route, namespace scope or credentials shown in the window.
- Keep each context's state independent. A refusal or timeout in one cluster
  must not change another cluster's row.
- Show attention findings using the same attention ranking and known/unread
  rules as the existing cluster overview.
- Keep the last completed answer and its timestamp while a refresh is running.
- Let a row open that context through the existing cluster switch flow.
- Make partial and failed reads explicit in English and Russian.

## Non-goals

- Opening simultaneous interactive sessions that renew credentials forever.
- Showing full workload lists, logs, metrics charts or namespace details for
  every cluster.
- Automatically connecting a context when a row is opened.
- Publishing or changing kubeconfig entries.

## Anti-goals

- Switching the active context behind the reader's back.
- Reusing the active-cluster React Query cache for another context.
- Treating an empty summary as "nothing needs attention" when the read failed
  or never completed.
- Letting an unavailable cluster block results from the remaining contexts.

## Constraints

- The current backend keeps the active cluster in `AppState::current_context`,
  while `K8sClientManager::temporary_client` already builds a one-off client
  for a named context.
- Existing `get_cluster_overview` is tied to `state.here()` and its watch-fed
  stores. The new command must use a separate read path that accepts an
  explicit context and temporary client.
- A fan-out must have a concurrency bound and a per-context deadline. The
  frontend must receive terminal status for every context, including early
  connection errors.
- Every command crossing IPC needs a generated binding, a registration in
  `generate_handler!`, and an error code or existing error shape that keeps
  refusal and no-answer distinct.
- The new page uses existing role tokens, `queryKeys`, `useLiveQueries`, links
  from `@/lib/links`, and the project's Cyrillic-capable catalogue.

## Approaches

### Selected approach — bounded backend fan-out

Add a command that accepts the context names and returns one terminal record per
context. The Rust side creates temporary clients with a small semaphore, reads
a compact summary, and records `lastRead` only after a complete answer. The
summary carries `attention`, `unconfirmed`, `unread`, and a completeness flag.
The frontend owns a context-keyed query with a separate cache entry for each
context and renders rows as they answer. A failed or timed-out record stays
visible as unknown with its reason.

This keeps the active session untouched and makes the three states explicit.
The backend can share the existing attention ranking and resource-read helpers
without holding a permanent client for every kubeconfig context.

### Rejected — switch the active context for every row

This would reuse `get_cluster_overview`, but it would mutate navigation,
namespace scope, client replacement and auth state while the page is reading.
It can also invalidate the screen the person is using. It violates the
requirement that the page itself never change the active cluster.

### Rejected — show only held-session data

This is cheap, but contexts not visited in this window would all be unknown and
the screen would fail to answer which of them needs attention. It also makes an
old held answer look current unless every cache has an independent freshness
contract.

## Proposed contract

The command returns a list keyed by the exact context name. Each item contains

- `context`
- `status` as `reading`, `healthy`, `attention`, `unread` or `failed`
- `attention` as the bounded list of ranked attention lines
- `unconfirmed` as the bounded list of controller-only warnings
- `reason` as a safe error sentence for `unread` or `failed`
- `lastRead` as an ISO timestamp only for a completed summary
- `complete` to distinguish a complete healthy answer from a partial read

The command emits one terminal result per requested context. A context that
cannot create a client or misses its deadline returns `failed` or `unread`,
while other contexts continue. The frontend stores the last completed item and
marks the query as fetching separately so a refresh cannot erase a previous
answer.

## Screen shape

The front door gains a page-level section above the existing cluster picker.
Each row shows the context name, server/provider identity where available, a
status word, the first ranked attention reason, and the age of the last
completed read. Unknown and failed rows expose the reason and a retry action.
Pressing a row uses the existing context link and switch flow.

## Verification

- Rust unit tests for bounded fan-out, per-context terminal events, refusal,
  timeout, partial summary and active-context isolation.
- Frontend tests for healthy, attention, unread, failed and stale rows, plus
  navigation and refresh behaviour.
- Full frontend lint, type check, tests and build.
- `cargo fmt --all -- --check` and `cargo test --workspace -j 2 --
  --test-threads=2`.
- A live kind scenario with two contexts where one is refused, confirming the
  refused row never becomes healthy and the other row still answers.
