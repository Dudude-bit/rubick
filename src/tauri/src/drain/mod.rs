//! Draining a node, including the waiting.
//!
//! A drain is not one call, it is a conversation. The eviction API refuses
//! while a `PodDisruptionBudget` has nothing spare and agrees the moment a
//! replacement is ready somewhere else, so `kubectl drain` asks again, and
//! again, until it can leave. Anything that gives up on the first refusal is
//! not draining a node, it is reporting on one.
//!
//! Two rules, both of which this has broken before:
//!
//! * **Never delete a pod an eviction refused.** A `DELETE` is the one call
//!   that does not consult the budget, so falling back to it answers a
//!   budget's refusal by deleting the pod it was protecting.
//! * **Never say it will wait and then not.** The drain dialog promises this
//!   waiting, so the waiting lives here.
//!
//! Shaped after [`crate::search`], which had already solved the same
//! problem: an operation too long for one command call, that has to report
//! as it goes and stop when told. Same `watch` cancellation, same session
//! map, same gate that holds the first event until the frontend is
//! listening.

use std::collections::HashSet;
use std::time::Duration;

use k8s_openapi::api::core::v1::Pod;
use kube::api::ListParams;
use kube::{Api, Client};
use serde::{Deserialize, Serialize};
use tokio::sync::broadcast;
use tokio_util::sync::CancellationToken;

use crate::error::{Error, Result};
use crate::resources::MIRROR_POD_ANNOTATION;
use crate::state::streams::Streams;
use crate::state::AppEvent;
use crate::utils::generate_id;

/// How long to wait before asking again, by attempt.
///
/// It climbs because a budget waiting on a slow rollout should not be asked
/// every two seconds for an hour, and it caps because a drain must not sit
/// idle long after the replacement is ready. The last value repeats.
const BACKOFF: [Duration; 4] = [
    Duration::from_secs(2),
    Duration::from_secs(5),
    Duration::from_secs(10),
    Duration::from_secs(15),
];

/// A lost start reply leaves the listener without an id to stop the drain.
const SUBSCRIBE_GATE_TIMEOUT: Duration = Duration::from_secs(5);

// --- what the caller asks for -------------------------------------------

/// Which pods a drain is allowed to move.
///
/// These decide membership, never the method: everything in the set leaves
/// by eviction. That is the distinction `kubectl drain` draws with `--force`
/// and `--delete-emptydir-data`, and never a licence to delete.
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DrainOptions {
    /// Leave `DaemonSet` pods where they are. On by default, as in `kubectl`:
    /// their controller would put them straight back.
    pub ignore_daemonsets: bool,
    /// Include pods no controller owns. Moving one ends it for good.
    pub evict_unmanaged_pods: bool,
    /// Include pods with an `emptyDir`, whose contents do not outlive them.
    pub evict_pods_with_emptydir: bool,
}

/// Handed back the moment a drain starts; everything else arrives as events.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DrainHandle {
    /// Id to filter events on, and to cancel with.
    pub drain_id: String,
}

// --- what comes back -----------------------------------------------------

/// Why a pod is still on the node.
///
/// A code rather than a sentence: the reader's language is chosen in the
/// webview, and a refusal phrased here would arrive in whatever language
/// this file happens to be written in.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DrainRefusal {
    /// HTTP 429 — the API declined this eviction *for now*. The only
    /// refusal worth asking about again, and the reason this module waits.
    ///
    /// Deliberately not called "budget". Kubernetes answers 429 both for a
    /// spent `PodDisruptionBudget` and for its own eviction-rate throttle.
    /// The two are told apart in `details`, checked against a live cluster:
    /// the budget case fills `causes` with a `DisruptionBudget` entry (the
    /// drain dialog reads the budgets itself and names them anyway), and the
    /// throttle case sets `retry_after_seconds`, which `outcome_of` honours
    /// in the wait. The code carries neither, because either way the answer
    /// is the same — wait, and ask again.
    NotNow,
    /// No controller owns this pod, so evicting it ends it for good.
    /// Terminal: waiting will not change it, only `evict_unmanaged_pods`.
    NothingWouldReplaceIt,
    /// The pod has an `emptyDir`, whose contents do not outlive it.
    /// Terminal, like the one above, and answered by
    /// `evict_pods_with_emptydir`.
    HoldsLocalData,
    /// There was no conclusive response. Never send a second eviction for this UID.
    Unanswered,
    /// Anything else. `message` carries the API's own words, which is all
    /// there is when this app has no name for the failure.
    Other,
}

impl DrainRefusal {
    /// Whether asking again could ever give a different answer.
    ///
    /// The whole loop turns on this. Retrying a pod nothing would replace is
    /// asking the cluster a question only the operator can answer.
    #[must_use]
    pub fn worth_asking_again(self) -> bool {
        matches!(self, DrainRefusal::NotNow)
    }
}

/// One pod without a confirmed eviction, and why.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RefusedPod {
    pub namespace: String,
    pub name: String,
    pub refusal: DrainRefusal,
    /// The original message for `Other` or `Unanswered`, when available.
    pub message: Option<String>,
}

impl RefusedPod {
    fn new(namespace: String, name: String, refusal: DrainRefusal) -> Self {
        Self {
            namespace,
            name,
            refusal,
            message: None,
        }
    }
}

/// Where a drain stood at the last look.
///
/// A report rather than a `Result`: a drain that moved forty pods and is
/// waiting on one is neither a success nor a failure, and refusals joined
/// into a single error string would put English where the catalogue cannot
/// reach it, and leave the dialog a blob to print instead of a list to walk.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DrainReport {
    pub cordon_unanswered: bool,
    /// Evictions accepted across all attempts, including those still leaving.
    pub evicted: u32,
    /// Pods that had already left when their turn came. Neither evicted by
    /// this drain nor refused by anything — kept apart from both so that
    /// neither count claims them.
    pub already_gone: u32,
    /// Evictions accepted whose pods have not left yet.
    ///
    /// Its own number because "asked to go" and "gone" are not the same
    /// state, and this drain used to report the node empty at the first.
    pub leaving: u32,
    /// `DaemonSet` pods on the node at the last look, which is the whole of
    /// what `ignore_daemonsets` does.
    pub daemonset_pods_left: u32,
    /// Static pods left in place. Kept apart from the `DaemonSet` count
    /// because they stay for a different reason and no option moves them:
    /// they are the node's own, not the cluster's.
    pub static_pods_left: u32,
    /// Refusals, skips and unanswered evictions, distinguished per pod.
    pub refused: Vec<RefusedPod>,
}

/// How a drain ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DrainOutcome {
    /// Everything the options allowed is off the node.
    Drained,
    /// What is left will not leave by waiting — it needs an opt-in the
    /// operator did not give, or a failure only they can clear. Distinct
    /// from `Drained` because the node is not empty, and from `Cancelled`
    /// because nobody stopped it.
    Stopped,
    /// The operator stopped it or the connection closed. Accepted evictions stand.
    Cancelled,
    /// A cordon or eviction may have taken effect.
    Unanswered,
    /// The drain itself broke — the node could not be listed, say. Not a
    /// pod refusing, which is `refused`.
    Failed,
    /// The cluster said no to the drain's own cordon or reads: a 403, which
    /// broke nothing and is answered by access, not by trying again.
    Refused,
}

/// A drain that could not go on: refused where the cluster said no.
fn stopped_by(err: &Error) -> DrainOutcome {
    if err.is_refusal() {
        DrainOutcome::Refused
    } else {
        DrainOutcome::Failed
    }
}

// --- deciding ------------------------------------------------------------

/// What the drain has decided about one pod, before it calls anything.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum PodPlan {
    /// A `DaemonSet` pod under `ignore_daemonsets`. It stays, and that is
    /// not a refusal — nothing was ever asked of it.
    LeaveDaemonSet,
    /// A static pod: the kubelet reads it from a file on the node and the
    /// API server holds only a mirror of it. Evicting the mirror deletes a
    /// copy, and the kubelet recreates it at once — so a drain that asked
    /// would wait for a departure that never happens. `kubectl drain` skips
    /// these too, and there is no flag to make it stop.
    LeaveStatic,
    /// In the set.
    Evict,
    /// Out of the set, for a reason the report can name.
    Leave(DrainRefusal),
}

/// Decide about one pod from its spec alone.
///
/// Split out of the loop so the membership rules can be tested without a
/// cluster: which pods a drain touches is the half of this that decides
/// whether anything is lost by running it.
fn plan_for(pod: &Pod, options: DrainOptions) -> PodPlan {
    // Before anything else, and with no opt-in: a mirror is not a pod anyone
    // can move. Its owner reference points at the Node, so every other rule
    // here would happily call it managed and try.
    if pod
        .metadata
        .annotations
        .as_ref()
        .is_some_and(|a| a.contains_key(MIRROR_POD_ANNOTATION))
    {
        return PodPlan::LeaveStatic;
    }

    let owners = pod.metadata.owner_references.as_deref().unwrap_or_default();

    if options.ignore_daemonsets && owners.iter().any(|r| r.kind == "DaemonSet") {
        return PodPlan::LeaveDaemonSet;
    }

    if owners.is_empty() && !options.evict_unmanaged_pods {
        return PodPlan::Leave(DrainRefusal::NothingWouldReplaceIt);
    }

    let holds_local_data = pod
        .spec
        .as_ref()
        .and_then(|spec| spec.volumes.as_ref())
        .is_some_and(|volumes| volumes.iter().any(|v| v.empty_dir.is_some()));

    if holds_local_data && !options.evict_pods_with_emptydir {
        return PodPlan::Leave(DrainRefusal::HoldsLocalData);
    }

    PodPlan::Evict
}

/// How one eviction call turned out.
#[derive(Debug, Clone, PartialEq, Eq)]
enum Evicted {
    Yes,
    /// It had already left. Not this drain's doing, and not a refusal either.
    AlreadyGone,
    /// No confirmed eviction, with the API's message where there is one and
    /// the server's `retry_after_seconds` where a throttle gave one. There is
    /// deliberately no fourth arm that reaches for `DELETE` instead.
    No(DrainRefusal, Option<String>, Option<Duration>),
}

/// Read one failed eviction.
///
/// A lost answer is not a refusal. Falling back to a direct `DELETE`
/// would be reaching for the one call that does not consult a
/// `PodDisruptionBudget`.
fn outcome_of(err: kube::Error) -> Evicted {
    if let kube::Error::Api(response) = &err {
        match response.code {
            404 | 410 => return Evicted::AlreadyGone,
            429 => return Evicted::No(DrainRefusal::NotNow, None, retry_after(response)),
            _ => {}
        }
    }

    let error = Error::KubeApi(err);
    let message = crate::state::readable_cause(&error);
    let refusal = if error.is_unanswered() {
        DrainRefusal::Unanswered
    } else {
        DrainRefusal::Other
    };
    Evicted::No(refusal, Some(message), None)
}

/// The server's `Retry-After` for a 429, where it gave one.
///
/// An eviction throttled by the API's own rate limit comes back with
/// `retry_after_seconds` set; a `PodDisruptionBudget` block leaves it zero.
/// Honouring it stops a wide drain from hammering the throttle that is asking
/// it to slow down.
fn retry_after(status: &kube::core::Status) -> Option<Duration> {
    status
        .details
        .as_ref()
        .map(|details| details.retry_after_seconds)
        .filter(|seconds| *seconds > 0)
        .map(|seconds| Duration::from_secs(u64::from(seconds)))
}

// --- running -------------------------------------------------------------

/// Owns every drain in flight.
pub struct DrainManager {
    event_tx: broadcast::Sender<AppEvent>,
    streams: Streams,
}

impl DrainManager {
    #[must_use]
    pub fn new(event_tx: broadcast::Sender<AppEvent>) -> Self {
        Self {
            event_tx,
            streams: Streams::default(),
        }
    }

    #[must_use]
    pub fn active_drains(&self) -> usize {
        self.streams.len()
    }

    #[must_use]
    pub fn is_active(&self, id: &str) -> bool {
        self.streams.contains(id)
    }

    /// Release the gate once the frontend's listener is installed.
    ///
    /// # Errors
    ///
    /// Unknown ids error, which keeps a caller from poking at drains it does
    /// not own. Idempotent for one it does.
    pub fn mark_subscribed(&self, drain_id: &str) -> Result<()> {
        if self.streams.confirm_subscriber(drain_id) {
            Ok(())
        } else {
            Err(Error::not_found("Drain", drain_id, ""))
        }
    }

    /// Stop a drain. Idempotent, and safe to race with completion.
    ///
    /// Stops the asking, not the asked: pods already evicted are gone.
    pub fn cancel(&self, drain_id: &str) {
        let _ = self.streams.stop(drain_id);
    }

    /// Start draining, and return at once.
    ///
    /// Unlike a search, a new drain does **not** cancel the previous one:
    /// two nodes can legitimately be draining together, and stopping one
    /// because another started would be the tool making a cluster-wide
    /// decision on its own.
    ///
    /// For an explicitly supplied client, `renewed` may supply its replacement.
    /// The desktop command uses `start_bound` to follow its session instead.
    #[must_use]
    pub fn start(
        &self,
        client: Client,
        renewed: impl Fn() -> Option<Client> + Send + Sync + 'static,
        node: String,
        options: DrainOptions,
    ) -> DrainHandle {
        let last = parking_lot::Mutex::new(client);
        self.start_bound(
            move || {
                let renewed = renewed();
                let mut held = last.lock();
                if let Some(client) = renewed {
                    *held = client;
                }
                Some(held.clone())
            },
            CancellationToken::new(),
            node,
            options,
        )
    }

    pub(crate) fn start_bound(
        &self,
        current: impl Fn() -> Option<Client> + Send + Sync + 'static,
        cancel: CancellationToken,
        node: String,
        options: DrainOptions,
    ) -> DrainHandle {
        let drain_id = generate_id("drain");
        let mut opened = self.streams.open_with(drain_id.clone(), cancel);
        let event_tx = self.event_tx.clone();
        let id = drain_id.clone();

        tokio::spawn(async move {
            let (outcome, report, message) = if matches!(
                tokio::time::timeout(SUBSCRIBE_GATE_TIMEOUT, opened.confirmed()).await,
                Ok(true)
            ) {
                run(&event_tx, &id, &current, &node, options, &opened.cancel).await
            } else {
                (DrainOutcome::Cancelled, DrainReport::default(), None)
            };
            // A bridge that loses the final event may immediately ask whether the drain is active.
            drop(opened);
            finish(&event_tx, &id, &node, outcome, report, message);
        });

        DrainHandle { drain_id }
    }
}

/// One pod this drain took responsibility for, fixed at the first look.
#[derive(Debug, Clone)]
struct Target {
    namespace: String,
    name: String,
    /// The identity a name does not give.
    ///
    /// Needed to tell "this pod left" from "a pod with this name is here":
    /// a `StatefulSet` recreates `web-0` as `web-0`, so on a node something
    /// tolerates the cordon on, matching by name would report a pod as
    /// still terminating forever — or as gone when its replacement had
    /// simply not arrived yet.
    uid: String,
}

/// The node as it was when the drain started.
struct Survey {
    /// The pods this drain will act on, and — this is the point — the only
    /// ones it ever will.
    ///
    /// Decided once and never revisited. Evicting a Deployment's pod makes
    /// its controller create a new one, and on a node something tolerates the
    /// cordon on, that replacement lands right back here; a drain that
    /// re-listed for *work* each pass would chase its own replacements and
    /// never finish — seen against a live cluster, the moved count climbing
    /// one per attempt. `kubectl drain` fixes its set for the same reason.
    ///
    /// Later listings are for *departures* only, matched by uid, and can
    /// never add to this.
    targets: Vec<Target>,
    /// Refusals that no amount of waiting changes.
    terminal: Vec<RefusedPod>,
    daemonset_pods_left: u32,
    static_pods_left: u32,
    /// Uids on the node at the first look, so the first attempt does not
    /// list it twice.
    present: HashSet<String>,
}

/// The uids of every pod currently on the node.
async fn present_on(client: &Client, node: &str) -> Result<HashSet<String>> {
    Ok(pods_on(client, node)
        .await?
        .into_iter()
        .filter_map(|pod| pod.metadata.uid)
        .collect())
}

async fn pods_on(client: &Client, node: &str) -> Result<Vec<Pod>> {
    let api: Api<Pod> = Api::all(client.clone());
    let params = ListParams::default().fields(&format!("spec.nodeName={node}"));
    Ok(api.list(&params).await?.items)
}

/// Look once, and decide the whole job from that look.
async fn survey(client: &Client, node: &str, options: DrainOptions) -> Result<Survey> {
    let pods = pods_on(client, node).await?;

    let mut targets = Vec::new();
    let mut terminal = Vec::new();
    let mut daemonset_pods_left = 0;
    let mut static_pods_left = 0;
    let mut present = HashSet::new();

    for pod in pods {
        let name = pod.metadata.name.clone().unwrap_or_default();
        let namespace = pod
            .metadata
            .namespace
            .clone()
            .unwrap_or_else(|| "default".to_string());
        let uid = pod.metadata.uid.clone().unwrap_or_default();
        present.insert(uid.clone());

        match plan_for(&pod, options) {
            PodPlan::LeaveDaemonSet => daemonset_pods_left += 1,
            PodPlan::LeaveStatic => static_pods_left += 1,
            PodPlan::Leave(refusal) => terminal.push(RefusedPod::new(namespace, name, refusal)),
            PodPlan::Evict => targets.push(Target {
                namespace,
                name,
                uid,
            }),
        }
    }

    Ok(Survey {
        targets,
        terminal,
        daemonset_pods_left,
        static_pods_left,
        present,
    })
}

/// Everything the loop carries between attempts.
struct Progress {
    /// Refused for now, and asked again next time.
    waiting: Vec<Target>,
    /// Eviction accepted, still on the node.
    ///
    /// An eviction is a *graceful* delete: the API answers as soon as it is
    /// accepted and the pod stays put for its grace period — thirty seconds
    /// by default, minutes with a `preStop` hook. Reporting the node drained
    /// at acceptance would tell the operator it is safe to power off a node
    /// whose pods are all still running, so the drain waits for these to go,
    /// as `kubectl drain` does.
    leaving: Vec<Target>,
    evicted: u32,
    already_gone: u32,
}

type CurrentClient = dyn Fn() -> Option<Client> + Send + Sync;

async fn request<T>(
    current: &CurrentClient,
    cancel: &CancellationToken,
    send: impl AsyncFnOnce(&Client) -> T,
) -> Option<T> {
    let client = current()?;
    tokio::select! {
        biased;
        () = cancel.cancelled() => None,
        result = send(&client) => Some(result),
    }
}

/// Cordon, survey, then ask until the node is actually empty of the set.
async fn run(
    event_tx: &broadcast::Sender<AppEvent>,
    drain_id: &str,
    current: &CurrentClient,
    node: &str,
    options: DrainOptions,
    cancel: &CancellationToken,
) -> (DrainOutcome, DrainReport, Option<String>) {
    let mut empty = DrainReport::default();

    // Cordoning belongs to the drain, not to whoever starts one: a caller
    // that skipped it would leave the drain evicting pods onto a node still
    // accepting them, forever.
    let mut sent = false;
    let Some(cordoned) = request(current, cancel, async |client| {
        sent = true;
        cordon(client, node).await
    })
    .await
    else {
        empty.cordon_unanswered = sent;
        return (DrainOutcome::Cancelled, empty, None);
    };
    if let Err(err) = cordoned {
        let message = crate::state::readable_cause(&err);
        tracing::warn!("Drain {drain_id} could not cordon {node}: {message}");
        if err.is_unanswered() {
            empty.cordon_unanswered = true;
            return (DrainOutcome::Unanswered, empty, Some(message));
        }
        return (stopped_by(&err), empty, Some(message));
    }

    let Some(surveyed) = request(current, cancel, async |client| {
        survey(client, node, options).await
    })
    .await
    else {
        return (DrainOutcome::Cancelled, empty, None);
    };
    let Survey {
        targets,
        mut terminal,
        daemonset_pods_left,
        static_pods_left,
        mut present,
    } = match surveyed {
        Ok(survey) => survey,
        Err(err) => {
            let message = crate::state::readable_cause(&err);
            tracing::warn!("Drain {drain_id} could not read {node}: {message}");
            return (stopped_by(&err), empty, Some(message));
        }
    };

    let mut progress = Progress {
        waiting: targets,
        leaving: Vec::new(),
        evicted: 0,
        already_gone: 0,
    };

    let mut attempt = 0u32;
    loop {
        attempt = attempt.saturating_add(1);
        // The survey already listed for attempt 1. Later attempts look again
        // — for departures only, never for new work.
        if attempt > 1 {
            let Some(seen) = request(current, cancel, async |client| {
                present_on(client, node).await
            })
            .await
            else {
                let report = assemble(&progress, daemonset_pods_left, static_pods_left, &terminal);
                return (DrainOutcome::Cancelled, report, None);
            };
            match seen {
                Ok(seen) => {
                    present = seen;
                    progress.waiting.retain(|target| {
                        let here = present.contains(&target.uid);
                        if !here {
                            progress.already_gone += 1;
                        }
                        here
                    });
                }
                Err(err) => {
                    let message = crate::state::readable_cause(&err);
                    let report =
                        assemble(&progress, daemonset_pods_left, static_pods_left, &terminal);
                    return (stopped_by(&err), report, Some(message));
                }
            }
        }

        progress.leaving.retain(|t| present.contains(&t.uid));

        let mut retry_hint: Option<Duration> = None;
        let mut remaining = std::mem::take(&mut progress.waiting).into_iter();
        while let Some(target) = remaining.next() {
            let mut sent = false;
            let Some(outcome) = request(current, cancel, async |client| {
                sent = true;
                evict(client, &target).await
            })
            .await
            else {
                // A previous 429 still stands until we ask again. An in-flight
                // request could have succeeded even if we never saw its answer.
                if sent {
                    terminal.push(RefusedPod::new(
                        target.namespace,
                        target.name,
                        DrainRefusal::Unanswered,
                    ));
                } else if attempt > 1 {
                    progress.waiting.push(target);
                }
                if attempt > 1 {
                    progress.waiting.extend(remaining);
                }
                let report = assemble(&progress, daemonset_pods_left, static_pods_left, &terminal);
                return (DrainOutcome::Cancelled, report, None);
            };

            match outcome {
                Evicted::Yes => {
                    tracing::info!("Evicted pod {}/{}", target.namespace, target.name);
                    progress.evicted += 1;
                    progress.leaving.push(target);
                }
                Evicted::AlreadyGone => progress.already_gone += 1,
                // The only refusal worth another pass, so the only one that
                // stays in the set. Asked of the type rather than matched
                // here: the rule and its reasoning live on `DrainRefusal`,
                // and a variant added later that *is* worth retrying would
                // otherwise be right there and wrong here.
                Evicted::No(refusal, _, retry) if refusal.worth_asking_again() => {
                    if let Some(after) = retry {
                        retry_hint = Some(retry_hint.map_or(after, |held| held.max(after)));
                    }
                    progress.waiting.push(target);
                }
                Evicted::No(refusal, message, _) => terminal.push(RefusedPod {
                    namespace: target.namespace,
                    name: target.name,
                    refusal,
                    message,
                }),
            }
        }
        let report = assemble(&progress, daemonset_pods_left, static_pods_left, &terminal);
        let _ = event_tx.send(AppEvent::DrainProgress {
            drain_id: drain_id.to_string(),
            node: node.to_string(),
            attempt,
            report: report.clone(),
        });

        // Empty of the set means both: nobody still refusing, and nobody
        // still on their way out.
        if progress.waiting.is_empty() && progress.leaving.is_empty() {
            let outcome = if terminal.is_empty() {
                DrainOutcome::Drained
            } else {
                DrainOutcome::Stopped
            };
            return (outcome, report, None);
        }

        // Honour the server's `Retry-After` where a throttled eviction gave
        // one, but never wait less than the backoff this pass had earned.
        let wait = retry_hint.map_or_else(
            || backoff_for(attempt),
            |after| after.max(backoff_for(attempt)),
        );
        tokio::select! {
            () = tokio::time::sleep(wait) => {}
            () = cancel.cancelled() => return (DrainOutcome::Cancelled, report, None),
        }
    }
}

/// Close the node to scheduling, so that what leaves does not come back.
async fn cordon(client: &Client, node: &str) -> Result<()> {
    let api: Api<k8s_openapi::api::core::v1::Node> = Api::all(client.clone());
    let patch = serde_json::json!({ "spec": { "unschedulable": true } });
    api.patch(
        node,
        &kube::api::PatchParams::default(),
        &kube::api::Patch::Merge(&patch),
    )
    .await?;
    Ok(())
}

/// Ask one pod to leave.
async fn evict(client: &Client, target: &Target) -> Evicted {
    use k8s_openapi::api::policy::v1::Eviction;
    use k8s_openapi::apimachinery::pkg::apis::meta::v1::{
        DeleteOptions, ObjectMeta, Preconditions,
    };

    if target.uid.trim().is_empty() {
        return Evicted::No(DrainRefusal::Other, None, None);
    }
    // kube 4.2's evict serialises `delete_options`, which Kubernetes ignores.
    let eviction = Eviction {
        metadata: ObjectMeta {
            name: Some(target.name.clone()),
            namespace: Some(target.namespace.clone()),
            ..Default::default()
        },
        delete_options: Some(DeleteOptions {
            preconditions: Some(Preconditions {
                uid: Some(target.uid.clone()),
                resource_version: None,
            }),
            ..Default::default()
        }),
    };
    let api: Api<Pod> = Api::namespaced(client.clone(), &target.namespace);
    match api
        .create_subresource::<_, kube::core::Status>(
            "eviction",
            &target.name,
            &kube::api::PostParams::default(),
            &eviction,
        )
        .await
    {
        Ok(_) => Evicted::Yes,
        Err(err) => outcome_of(err),
    }
}

/// The report, from the running totals and the two lists.
///
/// `refused` puts the ones not going anywhere before the ones still being
/// waited on: the first list is what the reader has to act on, and it does
/// not move between attempts.
fn assemble(
    progress: &Progress,
    daemonset_pods_left: u32,
    static_pods_left: u32,
    terminal: &[RefusedPod],
) -> DrainReport {
    let mut refused: Vec<RefusedPod> = terminal.to_vec();
    refused.extend(progress.waiting.iter().map(|target| {
        RefusedPod::new(
            target.namespace.clone(),
            target.name.clone(),
            DrainRefusal::NotNow,
        )
    }));
    DrainReport {
        cordon_unanswered: false,
        evicted: progress.evicted,
        already_gone: progress.already_gone,
        leaving: u32::try_from(progress.leaving.len()).unwrap_or(u32::MAX),
        daemonset_pods_left,
        static_pods_left,
        refused,
    }
}

fn finish(
    event_tx: &broadcast::Sender<AppEvent>,
    drain_id: &str,
    node: &str,
    outcome: DrainOutcome,
    report: DrainReport,
    message: Option<String>,
) {
    let outcome = if outcome != DrainOutcome::Cancelled
        && report
            .refused
            .iter()
            .any(|pod| pod.refusal == DrainRefusal::Unanswered)
    {
        DrainOutcome::Unanswered
    } else {
        outcome
    };
    let _ = event_tx.send(AppEvent::DrainFinished {
        drain_id: drain_id.to_string(),
        node: node.to_string(),
        outcome,
        report,
        message,
    });
}

/// How long to wait after `attempt`, holding at the last step.
///
/// Its own function so the cap is testable: an off-by-one here is either a
/// panic on the fifth attempt or a drain that asks far too often, and
/// neither shows up until a budget actually refuses something.
fn backoff_for(attempt: u32) -> Duration {
    let index = usize::try_from(attempt)
        .unwrap_or(usize::MAX)
        .saturating_sub(1);
    BACKOFF[index.min(BACKOFF.len() - 1)]
}

#[cfg(test)]
mod tests {
    use super::*;
    use k8s_openapi::api::core::v1::{
        EmptyDirVolumeSource, PersistentVolumeClaimVolumeSource, PodSpec, Volume,
    };
    use k8s_openapi::apimachinery::pkg::apis::meta::v1::{ObjectMeta, OwnerReference};

    /// What the dialog sends when nothing is ticked, which is what it sends
    /// unless the operator says otherwise.
    fn safe() -> DrainOptions {
        DrainOptions {
            ignore_daemonsets: true,
            evict_unmanaged_pods: false,
            evict_pods_with_emptydir: false,
        }
    }

    fn owner(kind: &str) -> OwnerReference {
        OwnerReference {
            kind: kind.to_string(),
            name: "owner".to_string(),
            uid: "u".to_string(),
            api_version: "apps/v1".to_string(),
            ..Default::default()
        }
    }

    fn pod(owners: Vec<OwnerReference>, volumes: Vec<Volume>) -> Pod {
        Pod {
            metadata: ObjectMeta {
                name: Some("p".to_string()),
                namespace: Some("n".to_string()),
                owner_references: if owners.is_empty() {
                    None
                } else {
                    Some(owners)
                },
                ..Default::default()
            },
            spec: Some(PodSpec {
                volumes: if volumes.is_empty() {
                    None
                } else {
                    Some(volumes)
                },
                ..Default::default()
            }),
            ..Default::default()
        }
    }

    /// What the kubelet stamps on the API server's copy of a static pod. Its
    /// owner reference points at the Node, which is why every other rule here
    /// would call it managed.
    fn static_pod() -> Pod {
        let mut pod = pod(vec![owner("Node")], vec![]);
        pod.metadata.annotations = Some(std::collections::BTreeMap::from([(
            "kubernetes.io/config.mirror".to_string(),
            "abc123".to_string(),
        )]));
        pod
    }

    fn scratch() -> Volume {
        Volume {
            name: "scratch".to_string(),
            empty_dir: Some(EmptyDirVolumeSource::default()),
            ..Default::default()
        }
    }

    fn api_error(code: u16) -> kube::Error {
        kube::Error::Api(Box::new(kube::core::Status {
            status: Some(kube::core::response::StatusSummary::Failure),
            message: format!("the server responded with {code}"),
            reason: "Whatever".into(),
            code,
            metadata: None,
            details: None,
        }))
    }

    /// A 429 shaped like the API's eviction-rate throttle: the `Retry-After`
    /// rides in `details.retry_after_seconds`, zero meaning none.
    fn throttled_error(retry_after_seconds: u32) -> kube::Error {
        kube::Error::Api(Box::new(kube::core::Status {
            status: Some(kube::core::response::StatusSummary::Failure),
            message: "Too many eviction requests".into(),
            reason: "TooManyRequests".into(),
            code: 429,
            metadata: None,
            details: Some(kube::core::response::StatusDetails {
                name: String::new(),
                group: String::new(),
                kind: String::new(),
                uid: String::new(),
                causes: Vec::new(),
                retry_after_seconds,
            }),
        }))
    }

    /// Points nowhere on purpose. Enough to exercise the bookkeeping —
    /// starting, cancelling, subscribing — without a cluster to drain.
    ///
    /// Building a client puts a rustls stack together, and that needs the
    /// process-wide provider `main` installs at startup. Tests have no
    /// `main`, so the first one here asks `tls::provider` for it.
    fn nowhere() -> Client {
        crate::tls::provider();
        let config = kube::Config::new("http://127.0.0.1:1".parse().expect("a uri"));
        Client::try_from(config).expect("a client that never connects")
    }

    fn manager() -> (DrainManager, broadcast::Receiver<AppEvent>) {
        let (event_tx, rx) = broadcast::channel(64);
        (DrainManager::new(event_tx), rx)
    }

    #[derive(Clone, Copy, PartialEq, Eq)]
    enum Interruption {
        DuringCordon,
        FirstEviction,
        BeforeRetry,
        DuringRetry,
        DuringList,
        RefusedList,
    }

    async fn interrupted_report(stop: Interruption) -> DrainReport {
        use http::{Request, Response};
        use kube::client::Body;
        use std::sync::{
            atomic::{AtomicBool, Ordering},
            Arc,
        };

        let cancel = CancellationToken::new();
        let interrupt = cancel.clone();
        let held = Arc::new(AtomicBool::new(true));
        let session = held.clone();
        let mut pass = 0;
        let service = tower::service_fn(move |request: Request<Body>| {
            let path = request.uri().path();
            if path == "/api/v1/pods" {
                pass += 1;
            }
            let reply = match path {
                "/api/v1/nodes/node-a" if stop == Interruption::DuringCordon => None,
                "/api/v1/nodes/node-a" => {
                    Some((200, serde_json::json!({"metadata":{"name":"node-a"}})))
                }
                "/api/v1/pods" if pass == 2 && stop == Interruption::DuringList => None,
                "/api/v1/pods" if pass == 2 && stop == Interruption::RefusedList => Some((
                    403,
                    serde_json::json!({"kind":"Status","status":"Failure","reason":"Forbidden","code":403,"message":"refused"}),
                )),
                "/api/v1/pods" => {
                    let items = ["leaving", "a", "b", "c", "d", "gone"]
                        .into_iter()
                        .filter(|name| pass == 1 || *name != "gone")
                        .map(|name| {
                            let mut item = pod(vec![owner("ReplicaSet")], vec![]);
                            item.metadata.name = Some(name.into());
                            item.metadata.uid = Some(
                                if name == "d" && pass > 1 {
                                    "replacement"
                                } else {
                                    name
                                }
                                .into(),
                            );
                            item
                        })
                        .collect::<Vec<_>>();
                    Some((
                        200,
                        serde_json::json!({"kind":"PodList","apiVersion":"v1","metadata":{},"items":items}),
                    ))
                }
                "/api/v1/namespaces/n/pods/leaving/eviction"
                | "/api/v1/namespaces/n/pods/gone/eviction" => {
                    Some((201, serde_json::json!({"kind":"Status","status":"Success"})))
                }
                "/api/v1/namespaces/n/pods/b/eviction"
                    if matches!(
                        (pass, stop),
                        (1, Interruption::FirstEviction) | (2, Interruption::DuringRetry)
                    ) =>
                {
                    None
                }
                path if path.ends_with("/eviction") => {
                    if pass == 2
                        && stop == Interruption::BeforeRetry
                        && path.ends_with("/a/eviction")
                    {
                        session.store(false, Ordering::SeqCst);
                    }
                    Some((
                        429,
                        serde_json::json!({"kind":"Status","status":"Failure","reason":"TooManyRequests","code":429,"message":"retry later"}),
                    ))
                }
                _ => panic!("unexpected drain request: {path}"),
            };
            let interrupt = interrupt.clone();
            async move {
                let Some((code, body)) = reply else {
                    interrupt.cancel();
                    return std::future::pending().await;
                };
                Ok::<_, std::convert::Infallible>(
                    Response::builder()
                        .status(code)
                        .body(Body::from(body.to_string().into_bytes()))
                        .unwrap(),
                )
            }
        });
        let client = Client::new(service, "n");
        let current = move || held.load(Ordering::SeqCst).then(|| client.clone());
        let (manager, mut events) = manager();
        let handle = manager.start_bound(current, cancel, "node-a".into(), safe());
        manager.mark_subscribed(&handle.drain_id).unwrap();
        let report = tokio::time::timeout(Duration::from_secs(8), async {
            loop {
                if let AppEvent::DrainFinished {
                    outcome, report, ..
                } = events.recv().await.unwrap()
                {
                    assert_eq!(
                        outcome,
                        if stop == Interruption::RefusedList {
                            DrainOutcome::Refused
                        } else {
                            DrainOutcome::Cancelled
                        }
                    );
                    return report;
                }
            }
        })
        .await
        .unwrap();
        assert!(events.try_recv().is_err());
        let interrupted = matches!(
            stop,
            Interruption::FirstEviction | Interruption::DuringRetry
        );
        assert_eq!(
            report
                .refused
                .iter()
                .filter(|p| p.refusal == DrainRefusal::Unanswered)
                .map(|p| (&*p.namespace, &*p.name))
                .collect::<Vec<_>>(),
            if interrupted {
                vec![("n", "b")]
            } else {
                Vec::new()
            }
        );
        assert!(report
            .refused
            .iter()
            .all(|p| matches!(p.refusal, DrainRefusal::NotNow | DrainRefusal::Unanswered)));
        report
    }

    fn refused_names(report: &DrainReport) -> Vec<&str> {
        report.refused.iter().map(|p| p.name.as_str()).collect()
    }

    fn retry_names(report: &DrainReport) -> Vec<&str> {
        report
            .refused
            .iter()
            .filter(|p| p.refusal == DrainRefusal::NotNow)
            .map(|p| p.name.as_str())
            .collect()
    }

    /// Cancellation during a PATCH cannot retract it. A later list is only a read.
    #[tokio::test]
    async fn a_cancelled_drain_reports_only_the_cordon_that_still_had_no_reply() {
        for (stop, unknown) in [
            (Interruption::DuringCordon, true),
            (Interruption::DuringList, false),
        ] {
            let report = interrupted_report(stop).await;
            assert_eq!(
                serde_json::to_value(report).unwrap()["cordonUnanswered"],
                unknown
            );
        }
    }

    /// An expired receiver can leave a handle in the table until its task unwinds.
    #[tokio::test]
    async fn a_drain_only_acknowledges_an_open_or_previously_confirmed_gate() {
        let (manager, _rx) = manager();
        let mut missed = manager.streams.open("expired".into());
        assert!(
            tokio::time::timeout(Duration::from_millis(5), missed.confirmed())
                .await
                .is_err()
        );
        assert!(manager.mark_subscribed("expired").is_err());
        assert!(manager.mark_subscribed("expired").is_err());
        let mut present = manager.streams.open("active".into());
        manager.mark_subscribed("active").unwrap();
        assert!(present.confirmed().await);
        manager.mark_subscribed("active").unwrap();
        present.cancel.cancel();
        assert!(manager.mark_subscribed("active").is_err());
    }

    /// Inspect the table at the instant a waiting bridge is notified, even if it then loses the event.
    #[tokio::test]
    async fn a_drain_is_already_inactive_when_its_terminal_event_wakes_the_bridge() {
        use std::{
            sync::Arc,
            task::{Context, Wake, Waker},
        };
        struct Check {
            manager: Arc<DrainManager>,
            id: String,
            answered: tokio::sync::mpsc::UnboundedSender<bool>,
        }
        impl Wake for Check {
            fn wake(self: Arc<Self>) {
                let _ = self.answered.send(self.manager.is_active(&self.id));
            }
        }
        for subscribed in [false, true] {
            let (manager, mut events) = manager();
            let manager = Arc::new(manager);
            let cancel = CancellationToken::new();
            let handle = manager.start_bound(|| None, cancel.clone(), "node".into(), safe());
            let (answered, mut seen) = tokio::sync::mpsc::unbounded_channel();
            let waker = Waker::from(Arc::new(Check {
                manager: manager.clone(),
                id: handle.drain_id.clone(),
                answered,
            }));
            let mut first = Box::pin(events.recv());
            assert!(
                std::future::Future::poll(first.as_mut(), &mut Context::from_waker(&waker))
                    .is_pending()
            );
            if subscribed {
                manager.mark_subscribed(&handle.drain_id).unwrap();
            } else {
                cancel.cancel();
            }
            assert_eq!(
                tokio::time::timeout(Duration::from_secs(3), seen.recv())
                    .await
                    .unwrap(),
                Some(false)
            );
            assert!(matches!(
                first.await.unwrap(),
                AppEvent::DrainFinished {
                    outcome: DrainOutcome::Cancelled,
                    ..
                }
            ));
            assert!(events.try_recv().is_err());
        }
    }

    /// An explicit replacement outlives the notification that supplied it.
    #[tokio::test]
    async fn a_drain_keeps_the_last_supplied_client_between_renewals() {
        use crate::client::served::test_server::{answering, failure};
        let (client, calls) = answering(|path, _| match path {
            "/api/v1/nodes/node-a" => (200, r#"{"metadata":{"name":"node-a"}}"#.into()),
            "/api/v1/pods" => (
                200,
                r#"{"kind":"PodList","apiVersion":"v1","items":[]}"#.into(),
            ),
            _ => failure(404, "NotFound"),
        })
        .await;
        let supplied = parking_lot::Mutex::new(Some(client));
        let (manager, mut rx) = manager();
        let handle = manager.start(
            nowhere(),
            move || supplied.lock().take(),
            "node-a".into(),
            safe(),
        );
        manager.mark_subscribed(&handle.drain_id).unwrap();
        let answer = tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                if let AppEvent::DrainFinished { outcome, .. } = rx.recv().await.unwrap() {
                    return outcome;
                }
            }
        })
        .await
        .unwrap();
        assert_eq!(answer, DrainOutcome::Drained);
        assert_eq!(calls.lock().unwrap().get("/api/v1/pods"), Some(&1));
    }

    /// B's retry was sent, C's previous 429 still stands and D now names a different pod.
    #[tokio::test]
    async fn an_interrupted_drain_keeps_only_the_confirmed_retry_tail() {
        let report = interrupted_report(Interruption::DuringRetry).await;
        assert_eq!(retry_names(&report), ["a", "c"]);
        assert_eq!(
            (report.evicted, report.leaving, report.already_gone),
            (2, 1, 1)
        );
    }

    /// Loss of the session before sending B leaves B's prior refusal intact as well.
    #[tokio::test]
    async fn an_interrupted_drain_keeps_a_refusal_until_the_next_request_is_sent() {
        let report = interrupted_report(Interruption::BeforeRetry).await;
        assert_eq!(retry_names(&report), ["a", "b", "c"]);
        assert_eq!(
            (report.evicted, report.leaving, report.already_gone),
            (2, 1, 1)
        );
    }

    /// On the first attempt neither an unanswered request nor any unasked pod has a refusal.
    #[tokio::test]
    async fn an_interrupted_drain_never_invents_a_first_refusal() {
        let report = interrupted_report(Interruption::FirstEviction).await;
        assert_eq!(retry_names(&report), ["a"]);
        assert_eq!(
            (report.evicted, report.leaving, report.already_gone),
            (1, 1, 0)
        );
    }

    /// A cancelled or forbidden list does not prove that any of the original pods left.
    #[tokio::test]
    async fn an_interrupted_drain_keeps_the_last_confirmed_counts_on_a_missing_list() {
        for stop in [Interruption::DuringList, Interruption::RefusedList] {
            let report = interrupted_report(stop).await;
            assert_eq!(retry_names(&report), ["a", "b", "c", "d"]);
            assert_eq!(
                (report.evicted, report.leaving, report.already_gone),
                (2, 2, 0)
            );
        }
    }

    // --- which pods are in the set ------------------------------------------

    #[test]
    fn an_ordinary_replaceable_pod_is_evicted() {
        let plan = plan_for(&pod(vec![owner("ReplicaSet")], vec![]), safe());
        assert_eq!(plan, PodPlan::Evict);
    }

    /// Left alone, and counted apart from the refusals: a `DaemonSet` pod that
    /// stays is the option working, not something declining to move.
    #[test]
    fn a_daemonset_pod_is_left_without_being_called_refused() {
        let ds = pod(vec![owner("DaemonSet")], vec![]);
        assert_eq!(plan_for(&ds, safe()), PodPlan::LeaveDaemonSet);

        let including = DrainOptions {
            ignore_daemonsets: false,
            ..safe()
        };
        assert_eq!(plan_for(&ds, including), PodPlan::Evict);
    }

    /// `kubectl drain` refuses these without `--force` because nothing will
    /// bring them back. The old code shipped that opt-in switched permanently
    /// on, so a drain silently ended every standalone pod it met.
    #[test]
    fn a_pod_no_controller_owns_stays_until_it_is_asked_for() {
        let bare = pod(vec![], vec![]);
        assert_eq!(
            plan_for(&bare, safe()),
            PodPlan::Leave(DrainRefusal::NothingWouldReplaceIt)
        );

        let asked = DrainOptions {
            evict_unmanaged_pods: true,
            ..safe()
        };
        assert_eq!(plan_for(&bare, asked), PodPlan::Evict);
    }

    #[test]
    fn a_pod_holding_local_data_stays_until_it_is_asked_for() {
        let with_data = pod(vec![owner("ReplicaSet")], vec![scratch()]);
        assert_eq!(
            plan_for(&with_data, safe()),
            PodPlan::Leave(DrainRefusal::HoldsLocalData)
        );

        let asked = DrainOptions {
            evict_pods_with_emptydir: true,
            ..safe()
        };
        assert_eq!(plan_for(&with_data, asked), PodPlan::Evict);
    }

    /// A volume that is not an `emptyDir` survives the pod, so it is not a
    /// reason to hold one back.
    #[test]
    fn a_mounted_volume_that_outlives_the_pod_is_not_local_data() {
        let mounted = Volume {
            name: "data".to_string(),
            persistent_volume_claim: Some(PersistentVolumeClaimVolumeSource::default()),
            ..Default::default()
        };
        let plan = plan_for(&pod(vec![owner("StatefulSet")], vec![mounted]), safe());
        assert_eq!(plan, PodPlan::Evict);
    }

    /// Both opt-ins are off and both apply: answering only the first still
    /// leaves the second holding it.
    #[test]
    fn a_pod_that_trips_both_rules_still_stays() {
        let both = pod(vec![], vec![scratch()]);
        assert!(matches!(plan_for(&both, safe()), PodPlan::Leave(_)));

        let half = DrainOptions {
            evict_unmanaged_pods: true,
            ..safe()
        };
        assert_eq!(
            plan_for(&both, half),
            PodPlan::Leave(DrainRefusal::HoldsLocalData)
        );
    }

    /// A mirror is not a pod anyone can move: the kubelet reads it from a
    /// file and recreates it the instant the mirror is deleted. Asking would
    /// mean waiting for a departure that never comes — which the drain does
    /// now, so this stopped being cosmetic and became a hang.
    #[test]
    fn a_static_pod_is_never_asked_to_leave() {
        assert_eq!(plan_for(&static_pod(), safe()), PodPlan::LeaveStatic);

        // No option reaches it, because none of them could help.
        let everything = DrainOptions {
            ignore_daemonsets: false,
            evict_unmanaged_pods: true,
            evict_pods_with_emptydir: true,
        };
        assert_eq!(plan_for(&static_pod(), everything), PodPlan::LeaveStatic);
    }

    // --- what a failed eviction means ---------------------------------------

    /// The reported bug, as a test. A 429 is the eviction API saying "not
    /// now" — most often a spent `PodDisruptionBudget`. The old code answered
    /// it with a direct `DELETE`, which is the one call that does not consult
    /// the budget at all.
    #[test]
    fn a_refused_eviction_leaves_the_pod_where_it_is() {
        assert_eq!(
            outcome_of(api_error(429)),
            Evicted::No(DrainRefusal::NotNow, None, None)
        );
    }

    /// Deliberately not named after the budget. Kubernetes answers 429 for its
    /// eviction-rate throttle too; `details` tells the two apart, but the code
    /// does not need to — either way the pod waits. A plain 429 with no
    /// details carries no words (the dialog reads the budgets itself) and no
    /// wait hint.
    #[test]
    fn the_refusal_does_not_claim_to_know_which_429_it_was() {
        let Evicted::No(refusal, message, retry) = outcome_of(api_error(429)) else {
            panic!("a 429 leaves the pod");
        };
        assert_eq!(refusal, DrainRefusal::NotNow);
        assert!(
            message.is_none(),
            "no words here: the dialog reads the budgets itself"
        );
        assert_eq!(retry, None);
    }

    /// The API's own eviction throttle answers 429 with `retry_after_seconds`,
    /// checked against a live cluster. The wait honours it, so a wide drain
    /// stops hammering the limiter that is asking it to slow down; a budget
    /// block leaves the field zero and falls through to the pass backoff.
    #[test]
    fn a_throttled_eviction_is_told_how_long_to_wait() {
        let Evicted::No(refusal, _, retry) = outcome_of(throttled_error(12)) else {
            panic!("a 429 leaves the pod");
        };
        assert_eq!(refusal, DrainRefusal::NotNow);
        assert_eq!(retry, Some(Duration::from_secs(12)));

        let Evicted::No(_, _, none) = outcome_of(throttled_error(0)) else {
            panic!("still a 429");
        };
        assert_eq!(none, None);
    }

    /// It left on its own between the listing and its turn. Neither an
    /// eviction this drain performed nor a refusal — the third state.
    #[test]
    fn a_pod_that_already_left_is_neither_evicted_nor_refused() {
        assert_eq!(outcome_of(api_error(404)), Evicted::AlreadyGone);
        assert_eq!(outcome_of(api_error(410)), Evicted::AlreadyGone);
    }

    /// Anything this app has no name for still leaves the pod, and carries
    /// the API's own sentence so the reader has something to act on.
    #[test]
    fn an_unrecognised_failure_leaves_the_pod_and_quotes_the_server() {
        let Evicted::No(refusal, Some(message), _) = outcome_of(api_error(403)) else {
            panic!("an unrecognised failure leaves the pod and says why");
        };
        assert_eq!(refusal, DrainRefusal::Other);
        assert!(message.contains("403"), "got {message:?}");
    }

    /// Not every failure is an API rejection — a dropped connection has no
    /// HTTP code at all, and must not fall through to anything destructive.
    #[test]
    fn a_lost_eviction_reply_is_neither_a_refusal_nor_permission_to_retry() {
        assert!(matches!(
            outcome_of(kube::Error::LinesCodecMaxLineLengthExceeded),
            Evicted::No(DrainRefusal::Unanswered, Some(_), None)
        ));
    }

    // --- what the loop does with a refusal ----------------------------------

    /// The whole reason this waits. Only a 429 can answer differently later;
    /// the others need the operator, and asking the cluster again would
    /// be an endless loop over a question it cannot answer.
    #[test]
    fn only_the_refusal_that_can_change_is_worth_waiting_on() {
        assert!(DrainRefusal::NotNow.worth_asking_again());
        assert!(!DrainRefusal::NothingWouldReplaceIt.worth_asking_again());
        assert!(!DrainRefusal::HoldsLocalData.worth_asking_again());
        assert!(!DrainRefusal::Other.worth_asking_again());
    }

    #[test]
    fn the_wait_grows_and_then_holds() {
        assert_eq!(backoff_for(1), BACKOFF[0]);
        assert_eq!(backoff_for(2), BACKOFF[1]);
        assert_eq!(backoff_for(4), BACKOFF[3]);
        assert_eq!(
            backoff_for(9_999),
            *BACKOFF.last().unwrap(),
            "a long wait holds at the cap instead of running off the end"
        );
    }

    // --- bookkeeping ---------------------------------------------------------

    /// Unlike a search, which has one consumer and supersedes itself, two
    /// nodes can legitimately drain at once. Cancelling one because another
    /// started would be the tool deciding something cluster-wide on its own.
    #[tokio::test]
    async fn starting_a_second_drain_leaves_the_first_running() {
        let (manager, _rx) = manager();

        let first = manager.start(nowhere(), || None, "node-a".to_string(), safe());
        let second = manager.start(nowhere(), || None, "node-b".to_string(), safe());

        assert_eq!(manager.active_drains(), 2);
        assert_ne!(first.drain_id, second.drain_id);
        assert!(manager.mark_subscribed(&first.drain_id).is_ok());
        assert!(manager.mark_subscribed(&second.drain_id).is_ok());

        manager.cancel(&first.drain_id);
        manager.cancel(&second.drain_id);
    }

    #[tokio::test]
    async fn cancel_is_idempotent_and_unknown_ids_do_not_panic() {
        let (manager, _rx) = manager();
        let handle = manager.start(nowhere(), || None, "node-a".to_string(), safe());

        manager.cancel(&handle.drain_id);
        manager.cancel(&handle.drain_id);
        manager.cancel("no-such-drain");
        assert_eq!(manager.active_drains(), 0);
    }

    /// The one test that drives the whole task: the gate opens, a pass runs,
    /// the failure is classified, the finish event goes out and the session
    /// row is cleaned up. It reaches a port nothing listens on, so what it
    /// proves is the path, not the cluster.
    #[tokio::test]
    async fn a_drain_that_cannot_reach_the_cluster_says_so_and_stops() {
        let (manager, mut rx) = manager();
        let handle = manager.start(nowhere(), || None, "node-a".to_string(), safe());
        manager
            .mark_subscribed(&handle.drain_id)
            .expect("the drain is there to subscribe to");

        let finished = tokio::time::timeout(Duration::from_secs(20), async {
            loop {
                match rx.recv().await.expect("the channel stays open") {
                    AppEvent::DrainFinished {
                        drain_id,
                        outcome,
                        message,
                        ..
                    } if drain_id == handle.drain_id => return (outcome, message),
                    _ => {}
                }
            }
        })
        .await
        .expect("a drain that cannot connect has to finish, not hang");

        assert_eq!(finished.0, DrainOutcome::Unanswered);
        assert!(
            finished.1.is_some(),
            "a failure has to carry what broke, or the dialog has nothing to show"
        );
        assert_eq!(
            manager.active_drains(),
            0,
            "the session row goes with the task, on every exit path"
        );
    }

    /// A replacement can arrive after the last list but before the eviction.
    /// The UID must reach the wire where the apiserver reads it.
    #[tokio::test]
    async fn an_eviction_is_conditional_on_the_surveyed_uid() {
        use http::{Method, Request, Response};
        use kube::client::Body;
        let service = tower::service_fn(|request: Request<Body>| async move {
            assert_eq!(request.method(), Method::POST);
            assert_eq!(
                request.uri().path(),
                "/api/v1/namespaces/shop/pods/web-0/eviction"
            );
            let bytes = request.into_body().collect_bytes().await.unwrap();
            let body: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
            assert_eq!(
                body["deleteOptions"]["preconditions"]["uid"], "original",
                "{body}"
            );
            assert_eq!(body["metadata"]["name"], "web-0");
            Ok::<_, std::convert::Infallible>(Response::new(Body::from(
                br#"{"kind":"Status","apiVersion":"v1","status":"Success","code":201}"#.to_vec(),
            )))
        });
        let client = Client::new(service, "shop");
        let target = Target {
            namespace: "shop".into(),
            name: "web-0".into(),
            uid: "original".into(),
        };
        assert_eq!(evict(&client, &target).await, Evicted::Yes);
    }

    /// An empty precondition would put every namesake at risk.
    #[tokio::test]
    async fn a_drain_cannot_evict_a_pod_it_cannot_identify() {
        use http::{Request, Response};
        use kube::client::Body;
        let service = tower::service_fn(|_: Request<Body>| async move {
            Err::<Response<Body>, _>(std::io::Error::other("unexpected request"))
        });
        let target = Target {
            namespace: "shop".into(),
            name: "web-0".into(),
            uid: String::new(),
        };
        assert_eq!(
            evict(&Client::new(service, "shop"), &target).await,
            Evicted::No(DrainRefusal::Other, None, None)
        );
    }

    /// A refused cordon read "The drain broke", a fault, beside the other
    /// dialogs' "The cluster refused it". Fails if a 403 from the cluster is
    /// told as a drain that broke.
    #[tokio::test]
    async fn a_drain_the_cluster_refuses_ends_refused_not_failed() {
        use http::{Request, Response};
        use kube::client::Body;

        let service = tower::service_fn(|_: Request<Body>| async move {
            Ok::<_, std::convert::Infallible>(
                Response::builder()
                    .status(403)
                    .body(Body::from(
                        br#"{"kind":"Status","apiVersion":"v1","metadata":{},"status":"Failure","message":"nodes \"node-a\" is forbidden","reason":"Forbidden","code":403}"#
                            .to_vec(),
                    ))
                    .unwrap(),
            )
        });
        let (manager, mut rx) = manager();
        let handle = manager.start(
            Client::new(service, "default"),
            || None,
            "node-a".to_string(),
            safe(),
        );
        manager
            .mark_subscribed(&handle.drain_id)
            .expect("the drain is there to subscribe to");
        let outcome = tokio::time::timeout(Duration::from_secs(20), async {
            loop {
                if let AppEvent::DrainFinished {
                    drain_id, outcome, ..
                } = rx.recv().await.expect("the channel stays open")
                {
                    if drain_id == handle.drain_id {
                        return outcome;
                    }
                }
            }
        })
        .await
        .expect("a refused drain has to finish");
        assert_eq!(outcome, DrainOutcome::Refused);
    }

    /// A second request after a 429 may have succeeded even though the proxy answered 503.
    #[tokio::test]
    async fn a_retry_that_got_no_answer_is_distinct_from_a_refused_eviction() {
        use http::{Request, Response};
        use kube::client::Body;
        use std::sync::atomic::{AtomicUsize, Ordering};
        for (code, outcome, refusal) in
            [(503, "unanswered", "unanswered"), (403, "stopped", "other")]
        {
            let calls = std::sync::Arc::new(AtomicUsize::new(0));
            let requests = calls.clone();
            let service = tower::service_fn(move |request: Request<Body>| {
                let (status, body) = match request.uri().path() {
                    "/api/v1/nodes/node-a" => {
                        (200, serde_json::json!({"metadata":{"name":"node-a"}}))
                    }
                    "/api/v1/pods" => {
                        let mut item = pod(vec![owner("ReplicaSet")], vec![]);
                        item.metadata.name = Some("p".into());
                        item.metadata.uid = Some("p-1".into());
                        (
                            200,
                            serde_json::json!({"kind":"PodList","apiVersion":"v1","metadata":{},"items":[item]}),
                        )
                    }
                    "/api/v1/namespaces/n/pods/p/eviction" => {
                        let status = if requests.fetch_add(1, Ordering::SeqCst) == 0 {
                            429
                        } else {
                            code
                        };
                        (
                            status,
                            serde_json::json!({"kind":"Status","status":"Failure","reason":"Rejected","code":status,"message":"eviction reply"}),
                        )
                    }
                    other => panic!("unexpected drain request: {other}"),
                };
                async move {
                    Ok::<_, std::convert::Infallible>(
                        Response::builder()
                            .status(status)
                            .body(Body::from(body.to_string().into_bytes()))
                            .unwrap(),
                    )
                }
            });
            let client = Client::new(service, "n");
            let (manager, mut rx) = manager();
            let handle = manager.start(client, || None, "node-a".into(), safe());
            manager.mark_subscribed(&handle.drain_id).unwrap();
            let (end, report) = tokio::time::timeout(Duration::from_secs(8), async {
                loop {
                    if let AppEvent::DrainFinished {
                        outcome, report, ..
                    } = rx.recv().await.unwrap()
                    {
                        break (outcome, report);
                    }
                }
            })
            .await
            .unwrap();
            assert_eq!(calls.load(Ordering::SeqCst), 2);
            assert_eq!(report.evicted, 0);
            assert_eq!(refused_names(&report), ["p"]);
            assert!(report.refused[0].message.is_some());
            assert_eq!(serde_json::to_value(end).unwrap(), outcome);
            assert_eq!(
                serde_json::to_value(report.refused[0].refusal).unwrap(),
                refusal
            );
        }
    }

    /// A drain waiting on a pod to leave outlives the token it started with.
    /// The first server stands for that token: it takes the eviction, then
    /// answers 401 to everything, as the cluster does once the token is
    /// dead. The second is the client a renewal put in its place. Fails if a
    /// later pass still asks through the client the drain was started with,
    /// which ends a renewed session's drain in Unauthorized.
    #[tokio::test]
    async fn a_drain_asks_each_pass_through_the_client_a_renewal_left() {
        use crate::client::served::test_server::{answering, failure, Hits};
        crate::tls::provider();
        let node = r#"{"apiVersion":"v1","kind":"Node","metadata":{"name":"node-a"}}"#;
        let pods = |items: &str| {
            format!(r#"{{"apiVersion":"v1","kind":"PodList","metadata":{{}},"items":[{items}]}}"#)
        };
        let held = r#"{"metadata":{"name":"p","namespace":"n","uid":"u1","ownerReferences":[{"apiVersion":"apps/v1","kind":"ReplicaSet","name":"rs","uid":"o"}]},"spec":{"containers":[]}}"#;
        let accepted = r#"{"kind":"Status","apiVersion":"v1","status":"Success"}"#;
        let (expiring, asked_expiring) = answering(move |path, nth| match path {
            "/api/v1/nodes/node-a" => (200, node.to_string()),
            "/api/v1/pods" if nth == 1 => (200, pods(held)),
            "/api/v1/namespaces/n/pods/p/eviction" => (201, accepted.to_string()),
            _ => failure(401, "Unauthorized"),
        })
        .await;
        let (renewed, asked_renewed) = answering(move |path, _| match path {
            "/api/v1/pods" => (200, pods("")),
            _ => failure(404, "NotFound"),
        })
        .await;

        let (manager, mut rx) = manager();
        let current = std::sync::Arc::new(parking_lot::Mutex::new(None::<Client>));
        let source = current.clone();
        let handle = manager.start(
            expiring,
            move || source.lock().clone(),
            "node-a".to_string(),
            safe(),
        );
        manager.mark_subscribed(&handle.drain_id).expect("there");

        let finished = tokio::time::timeout(Duration::from_secs(20), async {
            loop {
                match rx.recv().await.expect("the channel stays open") {
                    AppEvent::DrainProgress {
                        attempt: 1, report, ..
                    } => {
                        assert_eq!(report.leaving, 1, "evicted and not gone yet");
                        *current.lock() = Some(renewed.clone());
                    }
                    AppEvent::DrainFinished {
                        outcome, message, ..
                    } => return (outcome, message),
                    _ => {}
                }
            }
        })
        .await
        .expect("the drain finishes");

        assert_eq!(finished, (DrainOutcome::Drained, None));
        let lists = |hits: &Hits| hits.lock().unwrap().get("/api/v1/pods").copied();
        assert_eq!(lists(&asked_expiring), Some(1), "the survey, and no more");
        assert_eq!(lists(&asked_renewed), Some(1), "the second pass");
    }

    /// Stop pressed while the gate still held the drain. Its dialog waits on
    /// one terminal event, and a bare return left it on "starting" for good.
    #[tokio::test]
    async fn a_drain_stopped_before_anyone_listened_still_says_it_was_cancelled() {
        let (manager, mut rx) = manager();
        let handle = manager.start(nowhere(), || None, "node-a".to_string(), safe());
        manager.cancel(&handle.drain_id);

        let outcome = tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                if let AppEvent::DrainFinished {
                    drain_id, outcome, ..
                } = rx.recv().await.expect("the channel stays open")
                {
                    if drain_id == handle.drain_id {
                        return outcome;
                    }
                }
            }
        })
        .await
        .expect("a stopped drain has to finish, not hang");
        assert_eq!(outcome, DrainOutcome::Cancelled);
    }

    #[tokio::test]
    async fn subscribing_to_a_drain_that_is_not_there_is_an_error() {
        let (manager, _rx) = manager();
        assert!(manager.mark_subscribed("nope").is_err());
    }
}
