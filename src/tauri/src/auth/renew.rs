//! Renewing a context's credentials before the cluster stops accepting them.
//!
//! Runs the same plugin the same way, a little before the deadline it named,
//! while the old credentials still work. One that can answer alone answers
//! and nobody sees anything; one that needs a person fails here and the
//! reader meets the Sign in screen exactly as before, so this only ever
//! removes an interruption.
//!
//! Two deliberate omissions. It does not disconnect first — the new client
//! replaces the old only once it exists, or the window goes blind for as long
//! as the plugin takes. And it schedules nothing for a context whose deadline
//! is unknown: a plugin that names no expiry is not one whose token lasts
//! forever, and `credential_renewal` reports that rather than leaving a
//! reader to assume they are covered.

use std::sync::Arc;

use chrono::{DateTime, Duration, Utc};
use dashmap::DashMap;
use tauri::{AppHandle, Manager};
use tokio::sync::oneshot;

use crate::client::{ConnectionPath, K8sClientManager};
use crate::state::AppState;

/// How early to try: long enough for a slow plugin on a slow network to
/// finish while the old token is still good, short enough that a token with a
/// five-minute life is renewed once rather than never.
const MARGIN: Duration = Duration::minutes(2);

/// Never sooner than this. A plugin handing back an already-expired token —
/// or one whose clock disagrees with ours — would otherwise run in a loop.
const FLOOR: std::time::Duration = std::time::Duration::from_secs(30);

const VERSION_WAIT: std::time::Duration = std::time::Duration::from_secs(10);

/// A plugin that needs a human fails every time, and the `401` is coming to
/// say so anyway.
const GIVE_UP_AFTER: u32 = 2;

/// The last moment worth asking at, once the plugin has answered the margin
/// with the token it already had. Some only mint a new one inside their own
/// skew window: the way to one is to ask later, not more often.
///
/// Longer than the silent flow's own 30-second ceiling, deliberately: at
/// twenty seconds an exchange that takes twenty-five finishes *after* the
/// credentials it was renewing have died. kubelogin re-uses its `id-token`
/// until a minute before expiry, so forty-five is still inside the window.
const CREEP: Duration = Duration::seconds(45);

/// One attempt past the deadline, for a plugin that refuses to mint a new
/// credential until the old one is actually dead.
///
/// Every earlier attempt is answered with the token in use, and the schedule
/// used to give up a few seconds short of the `401`. This is a few seconds of
/// refusal that lifts itself instead of a Sign in screen awaiting a click.
const PAST: Duration = Duration::seconds(5);

/// What became of the attempt to renew a context's credentials on its own.
///
/// Reported rather than inferred: "the screen has not asked you to sign in"
/// is not evidence that anything renewed.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Renewal {
    /// A deadline is known and a renewal is scheduled before it.
    Scheduled,
    /// The plugin named no deadline, so there is nothing to schedule from.
    NoDeadline,
    /// The deadline it named has already gone by. Not `NoDeadline`, which
    /// says the plugin never named a moment — a screen saying that under
    /// "your credentials expired four minutes ago" contradicts itself.
    Passed,
    /// It was tried and cannot finish without a person.
    NeedsYou,
    /// It was tried and failed for a reason that was not about a person.
    /// Kept apart from `NeedsYou`: only one of them predicts a sign-in.
    Failed,
    /// It was tried until there was no room left before the deadline, and the
    /// plugin kept answering with the credentials already in use.
    RanOut,
    /// One attempt is left and it lands *after* the deadline — for a plugin
    /// that mints nothing while the old credential is alive. Kept apart from
    /// `Scheduled`, which promises a renewal before the deadline: this one
    /// means a few seconds of refusal are coming whatever happens.
    LastChance,
    /// `kubectl proxy` holds the credentials and renews them itself.
    Delegated,
    /// Nothing has said yet. The default, because every other answer is a
    /// claim nobody established.
    Unknown,
}

struct Schedule {
    generation: u64,
    outcome: Renewal,
    stop: Option<oneshot::Sender<()>>,
}

#[derive(Default)]
pub struct RenewManager {
    schedules: DashMap<String, Schedule>,
}

impl RenewManager {
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    #[must_use]
    pub fn outcome(&self, context: &str) -> Renewal {
        self.schedules
            .get(context)
            .map_or(Renewal::Unknown, |slot| slot.outcome)
    }

    pub fn forget(&self, context: &str) {
        // Dropping the sender also wakes a sleeping task. An in-progress
        // plugin still owns its cleanup and has its own cancellation gate.
        self.schedules.remove(context);
    }

    fn begin(
        &self,
        context: &str,
        generation: u64,
        path: ConnectionPath,
        deadline: Option<DateTime<Utc>>,
    ) -> Option<(std::time::Duration, oneshot::Receiver<()>)> {
        let mut task = None;
        let mut stop = None;
        let outcome = match (path, deadline) {
            (ConnectionPath::KubectlProxy, None) => Renewal::Delegated,
            (ConnectionPath::Direct, None) => Renewal::NoDeadline,
            (_, Some(at)) => {
                if let Some(wait) = wait_for(at, Utc::now()) {
                    let (tx, rx) = oneshot::channel();
                    task = Some((wait, rx));
                    stop = Some(tx);
                    Renewal::Scheduled
                } else {
                    Renewal::Passed
                }
            }
        };
        self.schedules.insert(
            context.to_owned(),
            Schedule {
                generation,
                outcome,
                stop,
            },
        );
        task
    }

    fn record(&self, context: &str, generation: u64, outcome: Renewal) -> bool {
        let Some(mut slot) = self.schedules.get_mut(context) else {
            return false;
        };
        if slot.generation != generation || slot.stop.is_none() {
            return false;
        }
        slot.outcome = outcome;
        if !matches!(outcome, Renewal::Scheduled | Renewal::LastChance) {
            slot.stop.take();
        }
        true
    }
}

/// When to wake for a deadline, or `None` if it has already gone. Separated
/// so the arithmetic is testable without a cluster or a moving clock.
#[must_use]
pub fn wait_for(deadline: DateTime<Utc>, now: DateTime<Utc>) -> Option<std::time::Duration> {
    // The token a past deadline describes is gone; the `401` has landed.
    if deadline <= now {
        return None;
    }
    // `to_std` refuses a negative span — here, a deadline already inside the
    // margin. Close, but still worth one try.
    let wait = (deadline - MARGIN - now).to_std().unwrap_or(FLOOR);
    Some(wait.max(FLOOR))
}

pub(crate) fn schedule(
    app: &AppHandle,
    context: &str,
    client: &Arc<kube::Client>,
    generation: u64,
    path: ConnectionPath,
) {
    let Some((wait, stop_rx)) = start(&app.state::<AppState>(), context, client, generation, path)
    else {
        return;
    };
    let owned = context.to_string();
    let app = app.clone();
    tokio::spawn(async move {
        run(app, owned, generation, wait, stop_rx).await;
    });
}

fn start(
    state: &AppState,
    context: &str,
    client: &Arc<kube::Client>,
    generation: u64,
    path: ConnectionPath,
) -> Option<(std::time::Duration, oneshot::Receiver<()>)> {
    let _lifecycle = state.cluster_lifecycle.lock();
    if !state.client_manager.still_holds(context, client) {
        return None;
    }
    state.renew_manager.begin(
        context,
        generation,
        path,
        state.client_manager.credential_deadline(context),
    )
}

/// One task per context, until the plugin needs a person, the context goes
/// away, or there is no next deadline. A loop rather than a task that spawns
/// its successor, whose recursive shape makes `Send`ness self-referential.
async fn run(
    app: AppHandle,
    context: String,
    generation: u64,
    first: std::time::Duration,
    stop_rx: oneshot::Receiver<()>,
) {
    let mut wait = first;
    let mut failures = 0u32;
    let mut timing = Timing::Margin;
    let mut stop_rx = stop_rx;
    tracing::info!(
        %context,
        in_seconds = wait.as_secs(),
        "credential renewal scheduled"
    );

    loop {
        tokio::select! {
            () = tokio::time::sleep(wait) => {}
            _ = &mut stop_rx => return,
        }

        // Disconnected or reconnected by hand while this slept: either way
        // this attempt is about a token no longer in use.
        let state = app.state::<AppState>();
        let before = {
            let _lifecycle = state.cluster_lifecycle.lock();
            if stopped(&mut stop_rx) {
                return;
            }
            if state.client_manager.get_client(&context).is_none() {
                stop(&state, &context, generation, Renewal::Unknown);
                return;
            }
            let Some(before) = state.client_manager.credential_deadline(&context) else {
                stop(&state, &context, generation, Renewal::NoDeadline);
                return;
            };
            before
        };
        tracing::info!(
            %context,
            ?timing,
            deadline = %before,
            "running the credential plugin to renew"
        );

        let attempt = renew_once(&app, &context, before, &mut stop_rx).await;
        if stopped(&mut stop_rx) {
            return;
        }
        let renewed = match attempt {
            Ok(renewed) => renewed,
            Err(error) => {
                failures += 1;
                if failures < GIVE_UP_AFTER && !needs_person(&error) {
                    wait = FLOOR;
                    continue;
                }
                // Left alone on purpose: the credentials in use are still
                // the ones the cluster accepted, and the `401` path says so
                // when it stops. Which failure it was decides what the
                // reader is told — only one of them predicts a sign-in.
                let outcome = if needs_person(&error) {
                    Renewal::NeedsYou
                } else {
                    Renewal::Failed
                };
                // The words, not just the verdict: which of the two it was
                // decides what the reader is told, and only the message says
                // what the plugin actually ran into.
                tracing::warn!(
                    %context,
                    ?outcome,
                    why = %crate::auth::for_the_log(&error.to_string()),
                    "credential renewal gave up"
                );
                stop(&state, &context, generation, outcome);
                return;
            }
        };
        failures = 0;

        let next = match renewed {
            // No deadline on the new credentials: nothing to schedule from,
            // and `Scheduled` would claim a wake-up that is not set.
            Renewed::Replaced(None) => {
                tracing::info!(
                    %context,
                    "credentials renewed, but the new ones name no deadline"
                );
                stop(&state, &context, generation, Renewal::NoDeadline);
                return;
            }
            Renewed::Replaced(Some(at)) => {
                tracing::info!(%context, deadline = %at, "credentials renewed");
                at
            }
            Renewed::Superseded => {
                // A displaced task cannot touch its successor. If there is
                // no successor, do not report a timer that has just stopped.
                stop(&state, &context, generation, Renewal::Failed);
                return;
            }
            // Nothing was replaced and nobody was told; the same schedule
            // would run the plugin every half minute for the same token.
            Renewed::Unchanged => before,
        };

        let unchanged = matches!(renewed, Renewed::Unchanged);
        if unchanged {
            tracing::info!(
                %context,
                ?timing,
                "the plugin answered with the credentials already in use"
            );
        }
        let (rung, again) = match after_attempt(unchanged, timing, next, Utc::now()) {
            Ok(rung) => rung,
            // Nothing here will stop the `401` now. Not `NeedsYou`: no
            // plugin asked for anybody.
            Err(outcome) => {
                tracing::warn!(
                    %context,
                    ?timing,
                    ?outcome,
                    "nothing left to renew at; the sign-in screen is next"
                );
                stop(&state, &context, generation, outcome);
                return;
            }
        };
        timing = rung;
        tracing::info!(
            %context,
            ?timing,
            in_seconds = again.as_secs(),
            "next credential renewal scheduled"
        );
        wait = again;
        // Past is after the deadline by construction: the credentials are
        // gone by then, and calling that "scheduled" would put a reassuring
        // chip over a window that is about to be refused.
        if !state.renew_manager.record(
            &context,
            generation,
            if timing == Timing::Past {
                Renewal::LastChance
            } else {
                Renewal::Scheduled
            },
        ) {
            return;
        }
    }
}

/// Whether this failure is one only a person can get past — asked of the
/// error's variant, never of its words. Everything else, a kubeconfig that
/// would not read included, says nothing about a sign-in.
fn needs_person(error: &crate::error::Error) -> bool {
    matches!(
        error,
        crate::error::Error::Auth(crate::error::AuthError::NeedsPerson(_))
    )
}

/// How far into the schedule for one deadline this has got. A plugin that
/// keeps answering with the credentials in use is asked later each time, and
/// finally once past the deadline, which is the only moment some of them
/// will mint a new one.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Timing {
    /// The ordinary attempt, a margin before the deadline.
    Margin,
    /// It answered with the same token: ask again nearer the deadline.
    Creep,
    /// And nearer did not help either: ask once after it.
    Past,
}

impl Timing {
    /// The next timing to try, or `None` when there is nothing later left.
    fn next(self) -> Option<Self> {
        match self {
            Self::Margin => Some(Self::Creep),
            Self::Creep => Some(Self::Past),
            Self::Past => None,
        }
    }
}

/// The first rung from `timing` onward that still has a moment ahead of it,
/// and when that moment is.
///
/// Walking rather than giving up is the whole reason `Past` exists. A
/// credential with less than `CREEP` of life left when the margin attempt
/// answers "same token" has no room on the creep rung — and if that ended
/// the ladder, the one attempt that reaches a plugin which mints nothing
/// early would never be made, for exactly the short-lived credentials it was
/// added for.
fn rung_with_room(
    deadline: DateTime<Utc>,
    now: DateTime<Utc>,
    timing: Timing,
) -> Option<(Timing, std::time::Duration)> {
    let mut rung = timing;
    loop {
        if let Some(wait) = next_wait(deadline, now, rung) {
            return Some((rung, wait));
        }
        rung = rung.next()?;
    }
}

/// Where the ladder goes after an attempt, and how long until then; or the
/// last word, when nothing later is left to ask at. An attempt answered with
/// the credentials in use moves to the next rung with room. New credentials
/// are scheduled as a connect's are, and not at all once this clock has
/// their deadline behind it: walked down the rungs they reach the one past
/// it at once, and a plugin that mints every time is run in a loop.
fn after_attempt(
    unchanged: bool,
    timing: Timing,
    deadline: DateTime<Utc>,
    now: DateTime<Utc>,
) -> std::result::Result<(Timing, std::time::Duration), Renewal> {
    if !unchanged {
        let wait = wait_for(deadline, now).ok_or(Renewal::Passed)?;
        return Ok((Timing::Margin, wait));
    }
    let later = timing.next().ok_or(Renewal::RanOut)?;
    rung_with_room(deadline, now, later).ok_or(Renewal::RanOut)
}

/// When to wake next for a given timing, or `None` when it has no moment
/// left ahead of it.
fn next_wait(
    deadline: DateTime<Utc>,
    now: DateTime<Utc>,
    timing: Timing,
) -> Option<std::time::Duration> {
    match timing {
        Timing::Margin => wait_for(deadline, now),
        Timing::Creep => (deadline - CREEP - now).to_std().ok(),
        // Always ahead of us by construction, so this is the one timing that
        // cannot run out of room.
        Timing::Past => Some(
            (deadline + PAST - now)
                .to_std()
                .unwrap_or(std::time::Duration::ZERO),
        ),
    }
}

/// The last word on a context: what became of it, and no next wake-up.
fn stop(state: &AppState, context: &str, generation: u64, outcome: Renewal) {
    state.renew_manager.record(context, generation, outcome);
}

/// What one silent attempt came back with.
enum Renewed {
    /// New credentials are in place; the deadline is the new one, if any.
    Replaced(Option<DateTime<Utc>>),
    /// The plugin handed back the credentials already in use.
    Unchanged,
    /// Somebody moved the context while the plugin was running, so the
    /// result was dropped rather than installed.
    Superseded,
}

/// Whether this renewal was asked to stop, or its record replaced. `Empty` is
/// the only answer that means carry on — a closed channel is `schedule`
/// dropping the sender for a newer renewal.
fn stopped(stop_rx: &mut oneshot::Receiver<()>) -> bool {
    !matches!(stop_rx.try_recv(), Err(oneshot::error::TryRecvError::Empty))
}

/// One silent attempt: run the plugin, and swap the client only if what came
/// back is new. Swapping in an identical one still tells every watch and log
/// stream to start again, and the screen rebuilds itself for nothing.
async fn renew_once(
    app: &AppHandle,
    context: &str,
    before: DateTime<Utc>,
    stop_rx: &mut oneshot::Receiver<()>,
) -> crate::error::Result<Renewed> {
    let state = app.state::<AppState>();
    // From disk, not the copy taken at connect: an OIDC refresh spends the
    // stored token and writes its replacement to the file, so the second
    // renewal would offer one the provider already rotated.
    state
        .client_manager
        .reload_current()
        .await
        .map_err(|e| crate::error::Error::Config(e.to_string()))?;
    if state.client_manager.get_client(context).is_none() {
        return Ok(Renewed::Superseded);
    }
    let (kubeconfig, mode) = state.client_manager.renewal_config(context).await?;
    if stopped(stop_rx) {
        return Ok(Renewed::Superseded);
    }
    let prepared =
        crate::auth::prepare_kubeconfig_for_context(&state, kubeconfig, context, mode).await?;
    replace(&state, context, before, prepared, stop_rx).await
}

// Startup and the version probe have their own limits. Only the credential
// can shorten those waits.
fn proxy_window(expires: Option<DateTime<Utc>>, now: DateTime<Utc>) -> Option<std::time::Duration> {
    expires.map(|at| (at - now).to_std().unwrap_or_default())
}

pub(crate) fn require_current(expires: Option<DateTime<Utc>>) -> crate::error::Result<()> {
    if expires.is_some_and(|at| at <= Utc::now()) {
        return Err(crate::error::Error::Timeout(
            "The credential expired while connecting. Reconnect.".into(),
        ));
    }
    Ok(())
}

async fn version_confirmed<T>(
    stop: &mut oneshot::Receiver<()>,
    expired: impl std::future::Future<Output = ()>,
    probe: impl std::future::Future<Output = crate::error::Result<T>>,
) -> crate::error::Result<bool> {
    tokio::select! {
        biased;
        _ = stop => Ok(false),
        () = expired => Err(crate::error::Error::ReadDeadline { after_secs: VERSION_WAIT.as_secs() }),
        result = probe => result.map(|_| true),
    }
}

/// Put what the plugin minted in place of the credentials in use, once the
/// cluster has accepted it.
///
/// The new client answers `/version` before it replaces anything. Swapped in
/// first, a check that then failed left the window on credentials nobody had
/// been told of, under the new deadline: a plugin that caches then answered
/// the retry with that same deadline, it was filed as "the credentials in
/// use", and no watch or log stream ever moved off the old token.
async fn replace(
    state: &AppState,
    context: &str,
    before: DateTime<Utc>,
    prepared: crate::auth::PreparedContext,
    stop_rx: &mut oneshot::Receiver<()>,
) -> crate::error::Result<Renewed> {
    if prepared.expires_at == Some(before) {
        return Ok(Renewed::Unchanged);
    }
    let via_proxy = state.client_manager.path_of(context) == Some(ConnectionPath::KubectlProxy);
    let (client, proxy) = if via_proxy {
        let Some(bound) = state.client_manager.credential_source(context) else {
            return Ok(Renewed::Superseded);
        };
        if bound.at != before || stopped(stop_rx) {
            return Ok(Renewed::Superseded);
        }
        let oidc = prepared
            .oidc
            .ok_or_else(|| crate::error::Error::NotConnected(context.to_owned()))?;
        let start = crate::commands::cluster::renew_oidc_proxy(state, context, bound.entry, oidc);
        if let Some(window) = proxy_window(prepared.expires_at, Utc::now()) {
            tokio::time::timeout(window, start).await.map_err(|_| {
                crate::error::Error::Timeout("The replacement proxy did not answer in time.".into())
            })??
        } else {
            start.await?
        }
    } else {
        let client = K8sClientManager::prepared_client(context, prepared.kubeconfig).await?;
        if !version_confirmed(
            stop_rx,
            tokio::time::sleep(VERSION_WAIT),
            K8sClientManager::ask_version(
                context,
                &client,
                prepared.expires_at,
                ConnectionPath::Direct,
            ),
        )
        .await?
        {
            return Ok(Renewed::Superseded);
        }
        (client, None)
    };
    {
        // Under the lock a connect and a disconnect take: a context that
        // moved while the plugin ran, or while the cluster was asked, keeps
        // what the reader now has.
        let mut loaded = state.client_manager.selection().await;
        if stopped(stop_rx) || state.client_manager.credential_deadline(context) != Some(before) {
            return Ok(Renewed::Superseded);
        }
        let native = prepared.native.is_some();
        let install = |settings: Option<&crate::config::AppConfig>| -> crate::error::Result<bool> {
            let _lifecycle = state.cluster_lifecycle.lock();
            let Some(bound) = state.client_manager.credential_source(context) else {
                return Ok(false);
            };
            if stopped(stop_rx) || bound.at != before {
                return Ok(false);
            }
            if crate::client::watch::oidc(loaded.recheck()?, context) != prepared.oidc {
                return Err(crate::error::Error::NotConnected(context.to_owned()));
            }
            let Some(source) = state.client_manager.renewal_source(
                &loaded,
                context,
                bound,
                prepared.native.as_ref(),
                settings,
            )?
            else {
                // The client still owns the timer. Its entry may have
                // changed only until the next successful kubeconfig read.
                return Err(crate::error::Error::NotConnected(context.to_owned()));
            };
            require_current(prepared.expires_at)?;
            state.client_manager.install_from(
                context,
                client,
                proxy,
                Some(source),
                loaded.bind_oidc(context, prepared.oidc),
                prepared.native,
            );
            state.client_manager.set_credential_deadline(
                context,
                prepared
                    .expires_at
                    .map(|at| crate::client::CredentialDeadline { at, ..bound }),
            );
            state.client_renewed(context);
            Ok(true)
        };
        let installed = if native {
            crate::auth::with_sign_in_settings(|settings| install(Some(settings)))?
        } else {
            install(None)?
        };
        if !installed {
            return Ok(Renewed::Superseded);
        }
    }
    // Only now: telling the holders of the old client any earlier would have
    // them rebuild onto it.
    state.emit(crate::state::AppEvent::CredentialsRenewed {
        context: context.to_string(),
    });
    Ok(Renewed::Replaced(prepared.expires_at))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A headers-only response must let the schedule retry even when
    /// the body never arrives and the old credential is near expiry.
    #[tokio::test]
    async fn a_renewal_bounds_the_body_of_its_version_probe() {
        let (_tx, mut stop) = oneshot::channel();
        let result = tokio::select! {
            biased;
            result = version_confirmed::<()>(&mut stop, std::future::ready(()), std::future::pending()) => result,
            () = tokio::task::yield_now() => panic!("the body outlived its deadline"),
        };
        assert!(matches!(result, Err(error) if error.is_unanswered() && !needs_person(&error)));
    }

    /// An old owner cannot finish a probe after the replacement schedule
    /// has closed the original timer, even on a simultaneous response.
    #[tokio::test]
    async fn a_renewal_drops_its_probe_when_the_owner_leaves() {
        let (tx, mut stop) = oneshot::channel();
        drop(tx);
        assert!(!version_confirmed(
            &mut stop,
            std::future::pending(),
            std::future::ready(Ok(()))
        )
        .await
        .unwrap());
    }

    async fn client() -> Arc<kube::Client> {
        let file = kube::config::Kubeconfig::from_yaml(
            "apiVersion: v1\nkind: Config\nclusters: [{name: store, cluster: {server: 'http://127.0.0.1:9'}}]\nusers: [{name: member, user: {}}]\ncontexts: [{name: prod, context: {cluster: store, user: member}}]",
        ).unwrap();
        K8sClientManager::prepared_client("prod", file)
            .await
            .unwrap()
    }

    /// A scoped proxy cannot rotate the original file's single-use OIDC credentials.
    #[test]
    fn a_proxy_with_a_credential_deadline_renews_through_rubick() {
        let manager = RenewManager::default();
        let token = Some(Utc::now() + Duration::hours(1));
        assert!(manager
            .begin("prod", 1, ConnectionPath::KubectlProxy, token)
            .is_some());
        assert_eq!(manager.outcome("prod"), Renewal::Scheduled);
    }

    /// A delayed proxy or a finishing task must not clear the new direct
    /// client's timer, even if both schedules used the same context name.
    #[tokio::test]
    async fn a_late_proxy_or_completion_cannot_steal_a_new_direct_schedule() {
        crate::tls::provider();
        let state = AppState::new().unwrap();
        let old = client().await;
        let current = client().await;
        state.client_manager.install("prod", current.clone(), None);
        state.client_manager.set_credential_deadline(
            "prod",
            Some(crate::client::CredentialDeadline {
                entry: 1,
                at: Utc::now() + Duration::hours(1),
            }),
        );
        let (_, mut rx) = start(&state, "prod", &current, 2, ConnectionPath::Direct).unwrap();
        assert!(start(&state, "prod", &old, 1, ConnectionPath::KubectlProxy).is_none());
        assert!(!state.renew_manager.record("prod", 1, Renewal::LastChance));
        assert!(!stopped(&mut rx));
        stop(&state, "prod", 1, Renewal::Failed);
        assert!(!stopped(&mut rx));
        assert_eq!(state.renew_manager.outcome("prod"), Renewal::Scheduled);
        stop(&state, "prod", 2, Renewal::NeedsYou);
        assert!(stopped(&mut rx));
        assert_eq!(state.renew_manager.outcome("prod"), Renewal::NeedsYou);
    }

    /// A late direct sign-in must not replace a proxy's status with
    /// `NoDeadline` by consulting that proxy's absent SDK deadline.
    #[tokio::test]
    async fn a_late_direct_schedule_cannot_hide_a_delegated_renewal() {
        crate::tls::provider();
        let state = AppState::new().unwrap();
        let old = client().await;
        let current = client().await;
        state.client_manager.install("prod", current.clone(), None);
        assert!(start(&state, "prod", &current, 2, ConnectionPath::KubectlProxy).is_none());
        assert!(start(&state, "prod", &old, 1, ConnectionPath::Direct).is_none());
        assert_eq!(state.renew_manager.outcome("prod"), Renewal::Delegated);
        stop(&state, "prod", 1, Renewal::Failed);
        assert_eq!(state.renew_manager.outcome("prod"), Renewal::Delegated);
    }

    /// The whole point is to run while the old token still works, so the
    /// wait has to land before the deadline — and never so soon that a
    /// plugin whose clock disagrees with ours turns this into a loop.
    #[test]
    fn the_wait_lands_before_the_deadline_and_never_immediately() {
        let now = Utc::now();

        let hour = wait_for(now + Duration::hours(1), now).expect("an hour off is worth waiting");
        assert!(
            hour < (Duration::hours(1)).to_std().unwrap(),
            "a renewal after the deadline renews nothing"
        );
        assert!(
            hour >= (Duration::minutes(57)).to_std().unwrap(),
            "the margin is two minutes, not an hour"
        );

        // Inside the margin: still worth doing, but not instantly.
        let soon = wait_for(now + Duration::seconds(30), now).expect("still ahead of us");
        assert!(soon >= FLOOR, "a floor under every wait");

        // Already gone: the `401` has landed or is about to, and running the
        // plugin against a dead token buys nothing.
        assert_eq!(wait_for(now - Duration::seconds(1), now), None);
        assert_eq!(wait_for(now, now), None);
    }

    /// A plugin that hands back the token it already had cannot be asked
    /// again on the same schedule: kubelogin re-uses an `id-token` until a
    /// minute before it expires, so the ordinary margin gets the same answer
    /// every thirty seconds until the deadline passes — and each answer used
    /// to restart every watch in the window.
    #[test]
    fn a_plugin_that_answered_with_the_same_token_is_asked_later_not_sooner() {
        let now = Utc::now();
        let deadline = now + Duration::minutes(2);

        let ordinary = next_wait(deadline, now, Timing::Margin).expect("still ahead");
        let crept = next_wait(deadline, now, Timing::Creep).expect("still ahead");
        assert!(
            crept > ordinary,
            "creeping has to land later than the margin it already tried"
        );
        assert!(
            crept < (Duration::minutes(2)).to_std().unwrap(),
            "and still before the deadline"
        );

        // Already inside the creep: there is no later left to ask at.
        assert_eq!(
            next_wait(now + Duration::seconds(5), now, Timing::Creep),
            None
        );
    }

    /// The silent flow is given thirty seconds of its own. A last attempt
    /// twenty seconds before the deadline can therefore finish *after* the
    /// credentials it was renewing have died — the reader gets the refusal
    /// this exists to prevent, from the attempt meant to prevent it.
    #[test]
    fn the_last_attempt_before_the_deadline_has_room_to_finish() {
        assert!(
            CREEP.num_seconds() as u64
                > crate::auth::interactive::SILENT_FLOW_TIMEOUT_SECS + VERSION_WAIT.as_secs(),
            "a renewal that can outlive the token it renews is not a renewal"
        );
        assert!(
            CREEP < Duration::minutes(1),
            "kubelogin hands back the token it has until a minute before expiry"
        );
    }

    /// The rung that has no room hands the ladder on; it does not end it.
    ///
    /// A credential answered "same token" with less than `CREEP` of life
    /// left has no moment on the creep rung — and giving up there would skip
    /// the one attempt past the deadline, for exactly the short-lived
    /// credentials it was added for. This is the walk `run` does between
    /// rungs, which no test reached while it was written inline.
    #[test]
    fn a_rung_with_no_room_hands_on_rather_than_ending_the_ladder() {
        let now = Utc::now();

        // Forty seconds left: the creep rung wanted forty-five.
        let deadline = now + Duration::seconds(40);
        assert_eq!(next_wait(deadline, now, Timing::Creep), None, "no room");
        let (rung, wait) = rung_with_room(deadline, now, Timing::Creep).expect("one left");
        assert_eq!(rung, Timing::Past, "the creep rung handed on");
        assert!(
            wait > (Duration::seconds(40)).to_std().unwrap(),
            "and it lands after the deadline, which is the whole point"
        );

        // Past is the last one: once it has been used there is nothing left.
        assert_eq!(
            rung_with_room(deadline, now, Timing::Past).map(|(r, _)| r),
            Some(Timing::Past)
        );
        assert!(rung_with_room(deadline, now, Timing::Past)
            .and_then(|_| Timing::Past.next())
            .is_none());
    }

    /// Some plugins mint nothing until the old credential is actually dead,
    /// so every attempt before the deadline is answered with the token in
    /// use and the schedule used to give up a few seconds short of the
    /// `401`. One attempt past the deadline is a few seconds of refusal that
    /// lifts itself, instead of a Sign in screen that waits for a click.
    #[test]
    fn a_plugin_that_mints_nothing_early_is_asked_once_after_the_deadline() {
        let now = Utc::now();
        let deadline = now + Duration::seconds(10);

        assert_eq!(Timing::Margin.next(), Some(Timing::Creep));
        assert_eq!(Timing::Creep.next(), Some(Timing::Past));
        assert_eq!(Timing::Past.next(), None, "and then there is nothing left");

        // The creep has already gone by, and the attempt past the deadline
        // is still ahead: that is the one that reaches such a plugin.
        assert_eq!(next_wait(deadline, now, Timing::Creep), None);
        let past = next_wait(deadline, now, Timing::Past).expect("always ahead");
        assert!(
            past > (Duration::seconds(10)).to_std().unwrap(),
            "past the deadline, not before it"
        );
    }

    /// Only one kind of failure predicts a sign-in *because somebody was
    /// asked*. A kubeconfig that would not read says nothing about whether a
    /// person is needed, and running out of room before the deadline is a
    /// third thing again — `RanOut`, not `NeedsYou`.
    #[test]
    fn only_a_plugin_asking_for_a_person_is_reported_as_needing_one() {
        use crate::error::{AuthError, Error};
        assert!(needs_person(&Error::Auth(AuthError::NeedsPerson(
            "the stored tokens are spent".to_string()
        ))));
        assert!(!needs_person(&Error::Config("no such file".to_string())));
        assert!(!needs_person(&Error::Connection("timed out".to_string())));
        assert!(!needs_person(&Error::Auth(AuthError::Kubeconfig(
            "exec command missing".to_string()
        ))));
    }

    /// A context with no deadline is not a context that never expires, and
    /// a context nobody has looked at is neither — both would read as
    /// "covered" if the missing answer were anything but its own word.
    #[test]
    fn a_context_with_no_deadline_is_reported_rather_than_assumed_safe() {
        let manager = RenewManager::new();
        assert_eq!(manager.outcome("nothing-yet"), Renewal::Unknown);
        assert!(manager
            .begin("no-plugin", 1, ConnectionPath::Direct, None)
            .is_none());
        assert_eq!(manager.outcome("no-plugin"), Renewal::NoDeadline);
        let (_, mut clock) = manager
            .begin(
                "no-plugin",
                2,
                ConnectionPath::Direct,
                Some(Utc::now() + Duration::hours(1)),
            )
            .unwrap();
        assert_eq!(manager.outcome("no-plugin"), Renewal::Scheduled);
        manager.forget("no-plugin");
        assert!(stopped(&mut clock));
        assert!(!manager.record("no-plugin", 2, Renewal::Scheduled));
        assert_eq!(manager.outcome("no-plugin"), Renewal::Unknown);
    }

    /// An eleven-second startup is valid, but no probe can make an expired token valid.
    #[test]
    fn a_replacement_proxy_keeps_its_normal_startup_time_only_inside_the_new_deadline() {
        let now = Utc::now();
        for seconds in [75, 4, 0, -1] {
            let until = now + Duration::seconds(seconds);
            assert_eq!(
                proxy_window(Some(until), now),
                Some(Duration::seconds(seconds).to_std().unwrap_or_default())
            );
        }
        assert!(proxy_window(None, now).is_none());
    }

    /// The plugin mints a token, and the one request that confirms it fails:
    /// a network blip, a 5xx. Thirty seconds on, a plugin that caches hands
    /// back the same token. Fails if the unconfirmed client or its deadline
    /// took the place of the ones in use, or if the retry, seeing a deadline
    /// it already knows, tells nobody: every watch then stays on the old
    /// token until it dies.
    #[tokio::test]
    async fn a_renewal_the_cluster_did_not_confirm_replaces_nothing_and_the_retry_announces() {
        use crate::auth::PreparedContext;
        use crate::client::served::{test_server::reconnectable, ServedIndex};
        use crate::metrics::{MetricsStatus, MetricsStatusKind};
        use crate::state::AppEvent;
        crate::tls::provider();
        let version = r#"{"major":"1","minor":"31","gitVersion":"v1.31.0","gitCommit":"","gitTreeState":"","buildDate":"","goVersion":"","compiler":"","platform":"linux/amd64"}"#;
        let (state, _hits, kubeconfig) =
            reconnectable(ServedIndex::default(), move |path, nth| match path {
                "/version" if nth == 1 => (500, "{}".to_string()),
                "/version" => (200, version.to_string()),
                _ => (404, "{}".to_string()),
            })
            .await;
        let before = Utc::now() + Duration::minutes(2);
        let minted = before + Duration::minutes(15);
        let clients = &state.client_manager;
        let file = tempfile::NamedTempFile::new().unwrap();
        std::fs::write(file.path(), serde_json::to_vec(&kubeconfig).unwrap()).unwrap();
        clients
            .load_kubeconfig_from_path(file.path().into())
            .await
            .unwrap();
        clients.set_credential_deadline(
            "fake",
            Some(crate::client::CredentialDeadline {
                at: before,
                entry: crate::client::watch::entry(&kubeconfig, "fake").unwrap(),
            }),
        );
        let held = clients.get_client("fake").expect("connected");
        let refused = MetricsStatus {
            status: MetricsStatusKind::Forbidden,
            message: None,
        };
        let at = std::time::Instant::now();
        state.metrics_unserved.record("fake", "nodes", &refused, at);
        let mut told = state.subscribe();
        let (_stop, mut stop_rx) = oneshot::channel();
        let prepared = || PreparedContext {
            browser_oidc: false,
            oidc: None,
            kubeconfig: kubeconfig.clone(),
            expires_at: Some(minted),
            native: None,
        };

        let unconfirmed = replace(&state, "fake", before, prepared(), &mut stop_rx).await;
        assert!(unconfirmed.is_err());
        let now = clients.get_client("fake").expect("still connected");
        assert!(Arc::ptr_eq(&now, &held), "the client the cluster accepted");
        assert_eq!(clients.credential_deadline("fake"), Some(before));
        assert!(told.try_recv().is_err(), "nothing was renewed");

        let mut expired = prepared();
        expired.expires_at = Some(Utc::now() - Duration::seconds(1));
        let too_late = replace(&state, "fake", before, expired, &mut stop_rx).await;
        assert!(
            too_late.is_err(),
            "the credential expired while the probe was out"
        );
        assert!(clients.still_holds("fake", &held));
        assert_eq!(clients.credential_deadline("fake"), Some(before));
        assert!(told.try_recv().is_err());

        // What `run` reads on its way round again.
        let before = clients.credential_deadline("fake").expect("a deadline");
        let again = replace(&state, "fake", before, prepared(), &mut stop_rx).await;
        assert!(matches!(again, Ok(Renewed::Replaced(Some(at))) if at == minted));
        let now = clients.get_client("fake").expect("connected");
        assert!(!Arc::ptr_eq(&now, &held), "the renewed client");
        assert_eq!(clients.credential_deadline("fake"), Some(minted));
        assert!(matches!(
            told.try_recv(),
            Ok(AppEvent::CredentialsRenewed { context }) if context == "fake"
        ));
        assert!(
            state
                .metrics_unserved
                .standing("fake", "nodes", at)
                .is_none(),
            "a refusal answered the credentials that were replaced"
        );
    }

    /// The file may change while the already prepared client waits for its probe.
    #[tokio::test]
    async fn a_renewal_cannot_land_over_a_reloaded_endpoint_with_the_same_expiry() {
        use crate::auth::PreparedContext;
        use crate::client::served::{test_server::reconnectable, ServedIndex};
        crate::tls::provider();
        let version = r#"{"major":"1","minor":"31","gitVersion":"v1.31.0","gitCommit":"","gitTreeState":"","buildDate":"","goVersion":"","compiler":"","platform":"linux/amd64"}"#;
        let (state, _, kubeconfig) =
            reconnectable(ServedIndex::default(), move |path, _| match path {
                "/version" => (200, version.to_string()),
                _ => (404, "{}".to_string()),
            })
            .await;
        let before = Utc::now() + Duration::minutes(2);
        let clients = &state.client_manager;
        clients.set_credential_deadline(
            "fake",
            Some(crate::client::CredentialDeadline {
                at: before,
                entry: crate::client::watch::entry(&kubeconfig, "fake").unwrap(),
            }),
        );
        let held = clients.get_client("fake").unwrap();
        let mut told = state.subscribe();
        let (_stop, mut stop_rx) = oneshot::channel();
        let prepared = || PreparedContext {
            browser_oidc: false,
            oidc: None,
            kubeconfig: kubeconfig.clone(),
            expires_at: Some(before + Duration::hours(1)),
            native: None,
        };
        let file = tempfile::NamedTempFile::new().unwrap();
        std::fs::write(file.path(), "clusters: [").unwrap();
        clients
            .load_kubeconfig_from_path(file.path().into())
            .await
            .unwrap_err();
        let retry = replace(&state, "fake", before, prepared(), &mut stop_rx).await;
        assert!(
            matches!(retry, Err(crate::error::Error::Config(_))),
            "a transient failure must be retried"
        );
        assert!(clients.still_holds("fake", &held));
        let mut other = kubeconfig.clone();
        other.clusters[0].cluster.as_mut().unwrap().server = Some("http://127.0.0.1:41007".into());
        std::fs::write(file.path(), serde_json::to_vec(&other).unwrap()).unwrap();
        clients
            .load_kubeconfig_from_path(file.path().into())
            .await
            .unwrap();
        let answer = replace(&state, "fake", before, prepared(), &mut stop_rx).await;
        assert!(
            matches!(answer, Err(crate::error::Error::NotConnected(_))),
            "the current owner needs a retry"
        );
        assert!(clients.still_holds("fake", &held));
        assert_eq!(clients.credential_deadline("fake"), Some(before));
        assert!(told.try_recv().is_err());
        std::fs::write(file.path(), serde_json::to_vec(&kubeconfig).unwrap()).unwrap();
        clients
            .load_kubeconfig_from_path(file.path().into())
            .await
            .unwrap();
        std::fs::write(file.path(), serde_json::to_vec(&other).unwrap()).unwrap();
        let unseen = replace(&state, "fake", before, prepared(), &mut stop_rx).await;
        assert!(matches!(unseen, Err(crate::error::Error::NotConnected(_))));
        assert!(clients.still_holds("fake", &held));
        assert!(told.try_recv().is_err());
        std::fs::write(file.path(), serde_json::to_vec(&kubeconfig).unwrap()).unwrap();
        let again = replace(&state, "fake", before, prepared(), &mut stop_rx).await;
        assert!(matches!(again, Ok(Renewed::Replaced(Some(_)))));
        assert!(!clients.still_holds("fake", &held));
    }

    /// A reader signed in again while the plugin ran, or while the cluster
    /// was asked. Fails if the renewal lays its token over the session they
    /// now have, or announces a renewal of it.
    #[tokio::test]
    async fn a_renewal_overtaken_by_a_sign_in_is_dropped() {
        use crate::auth::PreparedContext;
        use crate::client::served::{test_server::reconnectable, ServedIndex};
        crate::tls::provider();
        let version = r#"{"major":"1","minor":"31","gitVersion":"v1.31.0","gitCommit":"","gitTreeState":"","buildDate":"","goVersion":"","compiler":"","platform":"linux/amd64"}"#;
        let (state, _hits, kubeconfig) =
            reconnectable(ServedIndex::default(), move |path, _| match path {
                "/version" => (200, version.to_string()),
                _ => (404, "{}".to_string()),
            })
            .await;
        let before = Utc::now() + Duration::minutes(2);
        let signed_in = before + Duration::hours(1);
        let clients = &state.client_manager;
        clients.set_credential_deadline(
            "fake",
            Some(crate::client::CredentialDeadline {
                at: signed_in,
                entry: crate::client::watch::entry(&kubeconfig, "fake").unwrap(),
            }),
        );
        let held = clients.get_client("fake").expect("connected");
        let mut told = state.subscribe();
        let (_stop, mut stop_rx) = oneshot::channel();
        let prepared = PreparedContext {
            browser_oidc: false,
            oidc: None,
            kubeconfig,
            expires_at: Some(before + Duration::minutes(15)),
            native: None,
        };

        let overtaken = replace(&state, "fake", before, prepared, &mut stop_rx).await;

        assert!(matches!(overtaken, Ok(Renewed::Superseded)));
        let now = clients.get_client("fake").expect("connected");
        assert!(Arc::ptr_eq(&now, &held));
        assert_eq!(clients.credential_deadline("fake"), Some(signed_in));
        assert!(told.try_recv().is_err());
    }

    /// `run` walked for a plugin that never mints, by the step `run` takes.
    /// Fails if some credential life or plugin speed ends the ladder short of
    /// the one attempt past the deadline, asks twice on a rung, or lands an
    /// earlier attempt after the credentials died.
    #[test]
    fn a_plugin_that_never_mints_is_asked_on_each_rung_once_and_last_past_the_deadline() {
        for life in [45i64, 60, 70, 76, 100, 105, 110, 150, 300, 3600] {
            for plugin in [0i64, 1, 5, 25] {
                let start = Utc::now();
                let deadline = start + Duration::seconds(life);
                let mut now = start;
                let mut asked = Vec::new();
                let mut next = wait_for(deadline, now).map(|wait| (Timing::Margin, wait));
                while let Some((timing, wait)) = next {
                    now += Duration::from_std(wait).unwrap();
                    asked.push((timing, now));
                    assert!(asked.len() <= 3, "life {life} plugin {plugin}: {asked:?}");
                    now += Duration::seconds(plugin);
                    next = after_attempt(true, timing, deadline, now).ok();
                }
                let case = format!("life {life} plugin {plugin}: {asked:?}");
                let (last, early) = asked.split_last().expect(&case);
                assert_eq!(last.0, Timing::Past, "{case}");
                assert!(last.1 > deadline, "{case}");
                assert_eq!(
                    early.first().map(|(rung, _)| *rung),
                    Some(Timing::Margin),
                    "{case}"
                );
                assert!(early.iter().all(|(_, at)| *at <= deadline), "{case}");
                assert!(
                    asked.windows(2).all(|pair| pair[0].0 != pair[1].0),
                    "{case}"
                );
            }
        }
    }

    /// A clock ahead of the issuer's reads new credentials as already gone,
    /// and the only rung with room was the one past the deadline, zero
    /// seconds away: the plugin ran, minted, and ran again, every watch
    /// restarting each round. Fails if such credentials are scheduled at all,
    /// or if the outcome says the plugin minted nothing.
    #[test]
    fn credentials_minted_with_a_deadline_already_gone_are_not_renewed_again_at_once() {
        let now = Utc::now();
        assert_eq!(
            after_attempt(false, Timing::Past, now - Duration::seconds(10), now),
            Err(Renewal::Passed)
        );
        assert_eq!(
            after_attempt(true, Timing::Past, now + Duration::hours(1), now),
            Err(Renewal::RanOut)
        );
        let (rung, wait) =
            after_attempt(false, Timing::Past, now + Duration::hours(1), now).expect("ahead");
        assert_eq!(
            rung,
            Timing::Margin,
            "new credentials start the ladder again"
        );
        assert!(wait >= FLOOR);
    }
}
