# External Secrets diagnosis

## Intent

Issue #342 asks Rubick to explain why an `ExternalSecret` did not produce the
`Secret` a workload is waiting for. The answer must join the operator's own
objects and conditions without exposing provider credentials or Secret values.

## Goals

- Detect External Secrets Operator from its served CRDs. There is no address or
  connection form.
- Add an in-cluster vendor integration for `ExternalSecret`, `SecretStore`, and
  `ClusterSecretStore`.
- Show the target Secret, referenced store, Ready/sync conditions, refresh time,
  and the operator's own reason/message. Controller text remains verbatim.
- Add a capability that resolves a Secret to the `ExternalSecret` objects that
  target it, preserving the difference between no producer, a refused read,
  and a producer whose status is failing.
- Use that capability in Secret detail and in the existing missing-Secret
  diagnosis for a waiting Pod, so the reader sees the producer and its state.
- Keep all reads bounded to the named Secret/namespace and use existing query
  keys, command wrappers, CRD lookup, links, and role tokens.
- Add unit/component tests, live kind fixtures for the three CRDs and a missing
  target Secret, and a browser smoke check for the resulting diagnosis.

## Non-goals

- Never read or render provider credentials, `Secret.data`, `data` values,
  `target.template.data`, or decoded provider responses.
- Do not add write actions, reconciliation, refresh triggers, or provider API
  clients.
- Do not make the core resource registry or Pod status depend on a vendor.
- Do not claim a Secret is unmanaged when the producer read was refused or
  failed.

## Constraints

- The integration is detected, optional, and registered only under
  `src/ui/integrations/`.
- Vendor-specific joins go through `Capabilities`, while shared surfaces ask
  for a capability and do not import the vendor.
- CRD list/detail paths use the existing `commands.listCustomResources` and
  `commands.getCustomResource` wrappers and the current `CrdView` contract.
- Every failed read carries an explicit unknown state. An empty list means the
  API answered with no objects.
- A Secret's page already withholds values. New sections must use the same
  metadata-only boundary.
- Rust and frontend tests follow the repository's existing colocated test
  rules. Full Rust verification uses `cargo test --workspace -j 2`, and full
  frontend verification uses Bun.

## Approaches

### A. Full detected integration (chosen)

Add an `external-secrets` vendor with CRD columns, a `secret.producer`
capability, and shared UI blocks on Secret detail and missing-Secret Pod
diagnosis. This is the only approach that answers both halves of the issue and
keeps vendor knowledge behind the existing seam.

### B. CRD pages only

Add the three CRD views and status columns. This is smaller, but leaves a
waiting workload disconnected from the object that should have created its
Secret.

### C. Core-only enrichment

Teach the core Secret/Pod code about External Secrets directly. This could
produce a fast first result, but violates the integration boundary and makes
the core depend on an optional operator.

## Design

### Vendor data

`external-secrets/index.ts` registers the detected vendor and its CRD view.
`crd.ts` provides columns for target/store/Ready state without reading secret
values. `data.ts` contains bounded reads and typed metadata helpers. Condition
selection recognises the operator's `Ready` condition and retains its reason,
message, and observed time as cluster-authored text.

### Producer capability

Add `secret.producer` to the capability registry. Its input is a namespaced
Secret name. Its result distinguishes:

- `null` when the operator is installed and no `ExternalSecret` targets it
- a metadata-only producer record when a target exists
- a thrown read error when the operator could not answer

The vendor resolves targets by listing `ExternalSecret` metadata and matching
`spec.target.name` in the requested namespace. It follows
`spec.secretStoreRef` only to read store readiness and provider type names. It
does not return store `spec` fields that can contain credentials.

### Shared surfaces

`SecretDetail` renders a small producer section beside the existing certificate
section. The missing-Secret branch of the Pod diagnosis extracts only a Secret
reference already stated by the kubelet/event, asks the capability, and adds a
link and the producer's state. Absent capability leaves today's core diagnosis
unchanged. A refusal or failed read says that the producer could not be checked.

### Tests and live proof

- Pure model tests cover condition precedence, store scope, target matching,
  missing target, refusal, and private-field exclusion.
- UI tests cover absent, ready, failing, and unreadable capability states on
  Secret and Pod surfaces.
- A kind fixture installs the three CRDs and creates ready, failing, and
  missing-target examples. The live test verifies the exact metadata-only
  response and that a waiting Pod names the producer without exposing values.
- Browser smoke checks the Secret page and the Pod diagnosis at 375px and
  1440px in Chrome and WebKit.

## Review focus

- A 403 must never become “no ExternalSecret exists”.
- A Secret with two producers must show both, without choosing one silently.
- A cluster-scoped `ClusterSecretStore` must not be linked as namespaced.
- A target template or provider field containing a private key must never cross
  the metadata boundary.
- A watch or refresh must not replace a known producer with an empty answer.

## Builder decisions

The implementer may choose the concrete result type, query key names, and the
existing component slot for the producer section, provided the contracts above
remain intact and the shared surfaces stay vendor-agnostic.

## Verification evidence

- `bun run build` completed with exit code 0 on the final worktree. Vite emitted
  only the repository's existing chunk-size and ineffective-dynamic-import
  warnings.
- `cargo test -p k8s-gui --test live external_secrets:: --no-run -j 2`
  completed with exit code 0. macOS linker emitted the existing
  `__eh_frame section too large` warning.
- `K8S_GUI_INIT_CONTEXT=kind-rubick-gui K8S_GUI_INIT_NAMESPACE=k8s-gui-test
  cargo test -p k8s-gui --test live external_secrets:: -- --ignored
  --nocapture --test-threads=1` completed with 1 passed and 0 failed.
- Live kind data showed `payments-sync=True/SecretSynced`,
  `payments-failing=False/SecretSyncedError`,
  `payments-global=Unknown/WaitingForProvider`, `SecretStore/vault=True`,
  and `ClusterSecretStore/global-vault=True`. The waiting Pod's kubelet event
  contained `Error: secret "missing-payments" not found`.
- Browser smoke at 375px and 1440px in Chrome and WebKit was skipped. The only
  Vite server on port 5173 belonged to the original checkout, and stopping or
  reusing that owner's process would not prove this worktree's UI.
