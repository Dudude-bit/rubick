# External Secrets Diagnosis Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a detected External Secrets integration that explains producer, store, and sync state for a Secret and for a workload waiting on a missing Secret, without exposing values or credentials.

**Architecture:** Keep operator-specific parsing and joins in `src/ui/integrations/external-secrets/`. Add a `secret.producer` capability to the shared integration registry, then consume it through vendor-agnostic hooks and sections on Secret and Pod surfaces. Reuse existing CRD commands, resource links, status/condition helpers, query keys, and metadata-only rendering.

**Tech Stack:** Tauri 2 Rust command wrappers already present, React 19, TypeScript, TanStack Query, Vite+, Bun, kind live fixtures, Playwright browser smoke.

**Spec:** `docs/superpowers/specs/2026-12-30-external-secrets-design.md`

## Global Constraints

- The integration is detected, optional, and registered only under `src/ui/integrations/`.
- Vendor-specific joins go through `Capabilities`, while shared surfaces ask for a capability and do not import the vendor.
- Every failed read carries an explicit unknown state. An empty list means the API answered with no objects.
- Never read or render provider credentials, `Secret.data`, `data` values, `target.template.data`, or decoded provider responses.
- A cluster-scoped `ClusterSecretStore` must never be linked as namespaced.
- Frontend tests live beside their subject and use `vite-plus/test`.
- Full Rust verification uses `cargo test --workspace -j 2`; full frontend verification uses Bun.

## Review Focus

- A 403 must never become “no ExternalSecret exists”. Pin this in `producer.test.ts` and the hook test.
- A Secret with two producers must show both without choosing one silently. Pin this in model and component tests.
- A cluster-scoped `ClusterSecretStore` must link without a namespace. Pin this in link/model tests.
- A private key or provider credential nested in a CRD must never cross the metadata boundary. Pin this in the parser test and live response assertion.
- A refresh must not replace a known producer with an empty answer. Pin this in the query/hook test.

---

### Task 1: Shared capability contract and pure External Secrets model

**Files:**
- Modify: `src/ui/integrations/registry.ts`
- Modify: `src/ui/i18n/catalogue.ts`
- Modify: `src/ui/i18n/ru.ts`
- Create: `src/ui/integrations/external-secrets/model.ts`
- Test: `src/ui/integrations/external-secrets/model.test.ts`

**Interfaces:**
- Produces `SecretProducerCondition`, `SecretProducerStore`, `SecretProducer`, and `Capabilities["secret.producer"]`.
- Produces `externalSecretRow(resource)`, `storeRow(resource, kind)`, and `producerFrom(resource, store)` pure helpers.

- [ ] **Step 1: Write failing model tests** for target-name defaulting, `Ready` condition precedence, `Ready=False` reason/message retention, `ClusterSecretStore` namespace `null`, two producers, `creationPolicy: None`, and recursive exclusion of private/provider fields.
- [ ] **Step 2: Run `bun run test -- src/ui/integrations/external-secrets/model.test.ts` and verify the missing module/helper failure.
- [ ] **Step 3: Add the typed capability contract and pure metadata-only model helpers.** Read only `metadata.name/namespace`, `spec.target`, `spec.secretStoreRef`, safe policy/refresh fields, and `status.conditions`/`refreshTime`.
- [ ] **Step 4: Add catalogue keys for the new section, CRD page captions, producer states, unread/read-failure text, and store scope. Keep operator reason/message verbatim.
- [ ] **Step 5: Run the focused model and catalogue tests and verify they pass.
- [ ] **Step 6: Commit `feat: add external secrets capability contract`.

### Task 2: Detected vendor, CRD views, bounded reads, and integration page

**Files:**
- Create: `src/ui/integrations/external-secrets/index.ts`
- Create: `src/ui/integrations/external-secrets/crd.ts`
- Create: `src/ui/integrations/external-secrets/data.ts`
- Create: `src/ui/integrations/external-secrets/page.tsx`
- Create: `src/ui/integrations/external-secrets/report.ts`
- Create: `src/ui/integrations/external-secrets/related.ts`
- Modify: `src/ui/integrations/index.ts`
- Test: `src/ui/integrations/external-secrets/data.test.ts`
- Test: `src/ui/integrations/external-secrets/crd.test.ts`
- Test: `src/ui/integrations/external-secrets/related.test.ts`
- Test: `src/ui/integrations/external-secrets/page.test.tsx`

**Interfaces:**
- `external-secrets/index.ts` exports a `defineVendor` record with `id: "external-secrets"`, CRD view, page gate on `externalsecrets.external-secrets.io`, and `provides.secret.producer`.
- `data.ts` exports `fetchPicture()` and `producerOf(namespace, secretName)`.
- `related.ts` exports `relatedTo(subject)` returning `RelatedObject[] | null` for ExternalSecret, SecretStore, and ClusterSecretStore.
- `report.ts` exports `reportOf(object, t)` returning vendor report sections without private fields.

- [ ] **Step 1: Write failing tests** for bounded list/get calls, target matching in one namespace, default target name, store lookup by scope, not-found versus refused reads, and `null` versus `[]` ownership.
- [ ] **Step 2: Run the focused tests and verify they fail for the absent vendor module/functions.
- [ ] **Step 3: Implement CRD constants and pure/list query helpers for `externalsecrets.external-secrets.io`, `secretstores.external-secrets.io`, and `clustersecretstores.external-secrets.io`.
- [ ] **Step 4: Implement the detected vendor, register it in `VENDORS`, and add three CRD column sets. Columns may show names, store kind/name, Ready status, reason/message, refresh time, and target policy, but never arbitrary provider/spec values.
- [ ] **Step 5: Implement `producerOf` to list ExternalSecrets in the requested namespace, match `spec.target.name` including its default, and read only the referenced store's safe metadata and Ready condition. Propagate refusal/failure instead of returning an empty list.
- [ ] **Step 6: Implement `relatedTo` for explicit target/store edges and reverse Secret producer edges. Use `RelatedShort` when a later read fails after earlier rows were obtained.
- [ ] **Step 7: Implement the integration page with tabs for ExternalSecrets, SecretStores, and ClusterSecretStores, unread markers, and links to real object pages.
- [ ] **Step 8: Implement `reportOf` for object detail/share using role tokens and verbatim controller messages.
- [ ] **Step 9: Run the focused integration tests and `bun run lint`; verify pass with no vendor import outside the integration tree.
- [ ] **Step 10: Commit `feat: add External Secrets integration`.

### Task 3: Secret producer hook and Secret detail surface

**Files:**
- Create: `src/ui/hooks/useSecretProducers.ts`
- Create: `src/ui/components/object/SecretProducers.tsx`
- Modify: `src/ui/routes/c/$cluster/(config)/secrets/-components/SecretDetail.tsx`
- Test: `src/ui/hooks/useSecretProducers.test.ts`
- Test: `src/ui/components/object/SecretProducers.test.tsx`
- Test: `src/ui/routes/c/$cluster/(config)/secrets/-components/SecretDetail.test.tsx`

**Interfaces:**
- `useSecretProducers(namespace, name)` returns `{ available, producers, error }` and never spreads a React Query result.
- `SecretProducers` accepts that result and renders absent, ready, failing, multiple, and unreadable states.

- [ ] **Step 1: Write failing hook/component tests** for absent capability, two producers, failing Ready condition, unreadable producer lookup, and provider-field redaction.
- [ ] **Step 2: Run the focused tests and verify RED.
- [ ] **Step 3: Implement the hook with `useCapabilities("secret.producer")`, composed `queryKeys`, and a stable query key by context/namespace/name. Preserve errors and never coerce them to empty producers.
- [ ] **Step 4: Implement the metadata-only section with links to each ExternalSecret and store, condition tone based on raw condition status, and controller reason/message as text.
- [ ] **Step 5: Place it next to the existing certificate section on Secret detail without changing the existing Data/YAML withholding path.
- [ ] **Step 6: Run focused tests, `bun run lint`, and `bunx tsc --noEmit`; verify GREEN.
- [ ] **Step 7: Commit `feat: explain ExternalSecret producers on Secrets`.

### Task 4: Missing-Secret Pod diagnosis

**Files:**
- Create: `src/ui/routes/c/$cluster/(workloads)/pods/-components/secret-producer-diagnosis.tsx`
- Modify: `src/ui/routes/c/$cluster/(workloads)/pods/-components/MostLikelyPanel.tsx`
- Modify: `src/ui/routes/c/$cluster/(workloads)/pods/-components/PodDetail.tsx`
- Test: `src/ui/routes/c/$cluster/(workloads)/pods/-components/secret-producer-diagnosis.test.tsx`
- Test: `src/ui/routes/c/$cluster/(workloads)/pods/-components/MostLikelyPanel.test.tsx`
- Test: `src/ui/routes/c/$cluster/(workloads)/pods/-components/PodDetail.test.tsx`

**Interfaces:**
- `secretNameFromMissingReference(events, subject)` returns a stated Secret reference or `null` and never guesses from volume names.
- `SecretProducerDiagnosis` receives the stated Secret reference and `useSecretProducers` result and renders only when the Pod's event/status is a missing-Secret condition.

- [ ] **Step 1: Write failing tests** for a kubelet `secret "name" not found` message naming the producer, a missing ConfigMap not invoking the producer capability, multiple producers, refusal, and a message without a trusted Secret anchor.
- [ ] **Step 2: Run the focused tests and verify RED.
- [ ] **Step 3: Implement extraction by reusing the existing trusted message-anchor parser rather than matching arbitrary names.
- [ ] **Step 4: Implement the diagnosis section with a link to the missing Secret, each ExternalSecret producer and its status. Keep the existing generic Pod diagnosis when the integration is absent or unreadable.
- [ ] **Step 5: Add it to the Pod detail and peek path at the existing problem block, without changing unrelated waiting reasons.
- [ ] **Step 6: Run focused tests, `bun run lint`, and `bunx tsc --noEmit`; verify GREEN.
- [ ] **Step 7: Commit `feat: connect missing Secrets to External Secrets`.

### Task 5: Live kind fixtures and product verification

**Files:**
- Modify: `tests/manifests/k8s-gui-all.yaml`
- Modify: `tests/manifests/README.md`
- Create or modify: `src/tauri/tests/live/external_secrets.rs`
- Modify: `src/tauri/tests/live.rs`
- Modify: `docs/superpowers/specs/2026-12-30-external-secrets-design.md` with evidence links only after verification

- [ ] **Step 1: Add a bounded fixture** containing the three CRDs, a ready ExternalSecret, a failing ExternalSecret with a controller-authored condition, a Secret target, a Pod that references a missing target, and a nested credential-shaped field for redaction proof. Do not install a provider or call an external service.
- [ ] **Step 2: Add ignored live tests** that apply the fixture, run the integration read and missing-Secret scenario against kind, assert metadata-only output and refusal/absence distinctions, then clean up exact fixture resources.
- [ ] **Step 3: Run the live harness against `kind-rubick-gui` and record command, exit code, and cluster evidence.
- [ ] **Step 4: Open the app with the fixture and verify the Secret section and Pod diagnosis in Chrome and WebKit at 375px and 1440px. Confirm the running process is the build under test.
- [ ] **Step 5: Commit `test: verify External Secrets on kind`.

### Task 6: Full gates, independent review, and PR

**Files:**
- No new product files. Update only the plan ledger and PR description with evidence.

- [ ] **Step 1: Run `cargo fmt --all` and `cargo clippy --workspace --all-targets -- -D warnings` with the Mac build limits.
- [ ] **Step 2: Run `cargo test --workspace -j 2` with `-- --test-threads=2` where applicable and read every non-zero tally line.
- [ ] **Step 3: Run `bun run test`, `bun run lint`, `bunx tsc --noEmit`, and `bun run build`.
- [ ] **Step 4: Run the live kind scenario and browser smoke again on the final commit.
- [ ] **Step 5: Perform an independent review of the complete diff against the design doc, especially unknown-state propagation and the private-data boundary. Fix every real finding and rerun affected gates.
- [ ] **Step 6: Open the PR for #342, request CodeRabbit with the normal `gh` flow, wait until the review is complete for the final commit, and inspect the whole summary including security, outside-diff, and nitpick sections.
- [ ] **Step 7: Fix every actionable finding, rerun verification, and repeat CodeRabbit until the final review is clean.
- [ ] **Step 8: Ask for separate merge approval only after CI, live checks, browser smoke, and CodeRabbit are complete. Merge and close #342 only after that approval.

## Self-review

- Every design goal maps to Tasks 1–5. No provider API or write action is introduced.
- The five review-focus cases each have a named test in Tasks 1–4 and a live assertion in Task 5.
- The capability names and result types are consistent across registry, vendor, hook, and shared surfaces.
- The plan keeps the integration optional and leaves core Pod/Secret behavior intact when absent or unreadable.
