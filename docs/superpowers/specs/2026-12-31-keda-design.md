# KEDA scaling diagnosis

## Intent

Issue #341 asks Rubick to explain why a workload managed by KEDA is not at the
replica or job count the reader expects. The answer has to connect KEDA's own
objects, conditions, triggers and the HPA it creates, while keeping provider
credentials out of every screen and IPC response.

## Goals

- Detect KEDA from the CRDs it serves without probing a URL or guessing from a
  Deployment name.
- Add a detected integration for `ScaledObject`, `ScaledJob`,
  `TriggerAuthentication` and `ClusterTriggerAuthentication`.
- Show a ScaledObject or ScaledJob's target, pause state, conditions, trigger
  types, safe trigger health, last active time and the HPA KEDA names when the
  cluster provides it.
- Show a workload the KEDA scaler that governs it and explain why the current
  count is known, failing, paused, or not checked.
- Preserve the difference between no KEDA scaler, an unread scaler read, and a
  scaler whose own condition says it is failing.
- Keep KEDA trigger metadata and authentication material out of generic CRD
  detail, YAML, reports, live payloads and shared workload rows.
- Add unit, component and live kind evidence for the three-state diagnosis.

## Non-goals

- Do not install KEDA, call an external metric provider, or trigger a scale.
- Do not read provider credentials, trigger metadata values, Secret data,
  `TriggerAuthentication.spec`, or decoded provider responses.
- Do not make HPA, workload status or the core resource registry depend on KEDA.
- Do not claim that a trigger is below or above threshold unless the HPA or
  KEDA status provides that value.
- Do not show a zero or an empty trigger list for a refused or unanswered read.

## Existing product seams

- HPA is already a core kind. `governance.ts`, `AutoscalerScales` and
  `WorkloadOverview` own the generic autoscaler story.
- Integration vendors are detected in Rust and registered in
  `src/ui/integrations/registry.ts`.
- Shared workload screens ask capabilities and do not import a vendor folder.
- Generic CRD conversion currently sends `spec` to detail and YAML, so KEDA
  needs an explicit Rust redaction path before any KEDA object can reach the
  webview.
- The kind fixture already contains HPA specimens and a live kind harness.

## Chosen approach

Add a full detected KEDA integration. It owns KEDA CRD pages and safe KEDA
joins, while a new `workload.scaler` capability lets the shared workload
overview draw one KEDA section beside the existing governance rows.

A CRD-only page would leave the person to connect a ScaledObject to a workload
by hand. Putting KEDA conditionals into HPA or scale core would make ordinary
workloads depend on an optional vendor. The capability seam keeps both halves
separate.

## Vendor data contract

The vendor reads these CRDs with the existing command wrappers.

- `scaledobjects.keda.sh`
- `scaledjobs.keda.sh`
- `triggerauthentications.keda.sh`
- `clustertriggerauthentications.keda.sh`

The Rust detection marker is `scaledobjects.keda.sh`. The other CRDs are
optional pages and are read with their own `served` / `unread` state.

`ScaledObject` safe model fields are `metadata.name/namespace`,
`spec.scaleTargetRef.name/kind/apiVersion`, `spec.minReplicaCount`,
`spec.maxReplicaCount`, `spec.pollingInterval`, `spec.cooldownPeriod`, the
boolean pause annotations, trigger `type` and `name`, `status.conditions`,
`status.health` keys and statuses, `status.hpaName`,
`status.lastActiveTime`, and the safe HPA summary. `ScaledJob` uses the
corresponding `jobTargetRef`, job limits, triggers, conditions, health and
last-active fields.

Trigger metadata values and authentication references are never copied into
wire models. The UI can say `kafka trigger` or `cpu trigger`, but it cannot
print a trigger's connection string, token, password, query, or threshold
unless a current HPA metric explicitly supplies a value for that row.

## Workload capability contract

Add `Capabilities["workload.scaler"]` with this input.

```ts
type WorkloadScaleSubject = {
  kind: string;
  namespace: string;
  name: string;
};
```

The result is a list of safe stories. Each story contains the ScaledObject or
ScaledJob reference, target reference, `paused: boolean | null`, controller
conditions, trigger summaries, last active time, and an optional HPA summary.
A failed read throws. An installed KEDA with no matching scaler returns `[]`.

The shared workload block renders one row per story. A row is green only for a
known active condition, red for an explicit failing condition, amber for
paused or an unread answer, and neutral for a known scaler with no current
metric. Current and target metric values appear only when the HPA status/spec
contains them. Missing values say they were not written.

## Relations and reports

`object.related` owns these edges.

- ScaledObject or ScaledJob → its workload target.
- ScaledObject → its named HPA when `status.hpaName` is present.
- ScaledObject / ScaledJob → TriggerAuthentication or
  ClusterTriggerAuthentication by safe name and scope.
- Workload → all matching ScaledObjects / ScaledJobs in its namespace.

`object.report` shows the same safe facts as the KEDA page. It never receives
or prints provider metadata values.

## Private-data boundary

The Rust CRD conversion must redact KEDA before `CustomResourceInfo`,
detail info or YAML leave the process.

- For `ScaledObject` and `ScaledJob`, keep only the safe target, limits,
  timing fields, trigger `type/name`, pause annotations, and status fields.
  Remove every trigger `metadata` map and every authentication reference
  payload. The status health map may keep trigger names, counters and status
  words, never provider values.
- For `TriggerAuthentication` and `ClusterTriggerAuthentication`, keep only
  metadata and safe reference names. Remove the entire `spec` payload before
  generic detail, YAML, report or share can see it.
- Add Rust tests with non-PEM sentinels in trigger metadata and authentication
  specs. Add a live assertion that neither sentinel leaves the metadata
  response.

## UI direction

Three directions were considered.

1. **Diagnostic chain** with a compact KEDA row inside `WorkloadOverview`, a
   trigger table below it, and role-token tones. Adjectives are diagnostic,
   compact, explicit. This is the chosen direction because the person starts
   on the workload and the existing overview already answers who controls the
   count.
2. **Vendor dashboard first** with large KEDA cards and a separate workload
   link. Adjectives are prominent, broad, navigational. It makes the person
   leave the workload to answer the immediate question.
3. **Timeline-first** with trigger events above current state. Adjectives are
   chronological, sparse, historical. It lacks a reliable current answer when
   KEDA has not written metric values.

The chosen direction uses existing role tokens, existing typography and the
current `WorkloadOverview` spacing. No new palette or font is introduced.

## Tests and live proof

- Pure model tests cover explicit/default target references, pause annotation
  parsing, condition precedence, health-state mapping, HPA metric presence,
  cluster-scoped authentication links and metadata redaction.
- Data tests cover bounded list/get calls, namespace matching, not-found versus
  refusal, HPA lookup, and positional unread state.
- Component tests cover absent KEDA, pending detection, unread reads, paused,
  failing, healthy, no-current-metric and multiple-scaler states.
- Workload overview tests assert the KEDA block appears beside governance and
  preserves the core HPA answer when KEDA is absent.
- The kind fixture adds KEDA CRDs, a healthy ScaledObject, a paused ScaledObject,
  a failing ScaledJob, a safe HPA and credential-shaped sentinels. The ignored
  live test applies only this fixture block, checks real conditions and HPA
  linkage, asserts metadata-only output, then deletes the exact resources.
- Browser smoke will cover the KEDA page and one Deployment workload at 375px
  and 1440px in Chrome and WebKit when a process from this worktree can be
  opened. An unrelated Vite process will not be reused as evidence.

## Verification evidence

- Task 1 focused model tests passed: `6` tests. Rust redaction test passed: `1`
  test. `bunx tsc --noEmit` passed.
- Task 2 focused integration tests passed: `6` files, `14` tests. `bun run
  lint` and `bunx tsc --noEmit` passed.
- Task 3 hook, component and overview tests passed: `3` files, `17` tests.
  `bun run lint` and `bunx tsc --noEmit` passed.
- Live build passed with
  `cargo test -p k8s-gui --test live keda:: --no-run -j 2`.
- Live kind scenario passed with
  `K8S_GUI_INIT_CONTEXT=kind-rubick-gui K8S_GUI_INIT_NAMESPACE=k8s-gui-test
  cargo test -p k8s-gui --test live keda:: -- --ignored --nocapture
  --test-threads=1`. It applied and removed only the KEDA block, checked real
  Ready/Active/paused status, HPA current metrics, and found no trigger or
  authentication sentinels in converted output.
- Browser smoke and WebKit have not run yet. The live test emitted the existing
  macOS linker warning about `__eh_frame` size, with exit code `0`.
- Final focused recheck after independent review passed `9` files and `36`
  frontend tests, plus the Rust redaction test `1/1`, with lint and TypeScript
  clean. The final review approved the branch at `ec678111`.
