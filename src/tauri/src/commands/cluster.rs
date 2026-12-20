//! Cluster management commands

use std::sync::Arc;

use tauri::State;
use tokio::time::{timeout, Duration};

use crate::auth::cloud_login::{account_for, Account, CloudSession};
use crate::auth::{prepare_for_login, AuthMode};
use crate::client::watch::OidcStamp;
use crate::client::{
    ClusterInfo, ConnectAttempt, ConnectFailure, ConnectionPath, ContextInfo, K8sClientManager,
    KubectlProxy, PathOutcome, ProxyOutcome,
};
use crate::error::{Error, Result};
use crate::state::AppState;

/// A failed read is not permission to switch to the default cluster.
pub(crate) fn read_kubeconfig_overrides() -> Result<Vec<std::path::PathBuf>> {
    let c = crate::config::AppConfig::load()?;
    Ok(pinned_files(
        &c.kubernetes.kubeconfig_paths,
        c.kubernetes.kubeconfig_path.as_ref(),
    ))
}

/// The two fields reconciled, as a rule rather than as a read of the disk.
///
/// The list wins where there is one. `kubeconfig_path` is what a build
/// without several files writes, and is still honoured so that pinning a
/// file in such a build and then upgrading does not silently unpin it.
pub(crate) fn pinned_files(
    paths: &[std::path::PathBuf],
    single: Option<&std::path::PathBuf>,
) -> Vec<std::path::PathBuf> {
    if paths.is_empty() {
        single.cloned().into_iter().collect()
    } else {
        paths.to_vec()
    }
}

/// List all available Kubernetes contexts
#[tauri::command]
pub async fn list_contexts(state: State<'_, AppState>) -> Result<Vec<ContextInfo>> {
    // Ensure kubeconfig is loaded
    state
        .client_manager
        .reload_current()
        .await
        .map_err(|e| crate::error::Error::Config(e.to_string()))?;

    state
        .client_manager
        .list_contexts()
        .await
        .map_err(|e| crate::error::Error::Config(e.to_string()))
}

/// Get the current active context
#[tauri::command]
pub async fn get_current_context(state: State<'_, AppState>) -> Result<Option<String>> {
    state
        .client_manager
        .reload_current()
        .await
        .map_err(|e| crate::error::Error::Config(e.to_string()))?;

    state
        .client_manager
        .get_current_context()
        .await
        .map_err(|e| crate::error::Error::Config(e.to_string()))
}

/// Connect to a cluster by context name
#[tauri::command]
pub async fn connect_cluster(
    context: String,
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<ClusterInfo> {
    let generation = begin(&state, &context);
    connect(&state, &app, &context, generation, None).await
}

pub(super) async fn connect(
    state: &AppState,
    app: &tauri::AppHandle,
    context: &str,
    generation: u64,
    profile: Option<CloudSession>,
) -> Result<ClusterInfo> {
    // Load kubeconfig if not already loaded
    state
        .client_manager
        .reload_current()
        .await
        .map_err(|e| crate::error::Error::Config(e.to_string()))?;

    let (info, client) = attempt(state, context, generation, profile).await?;
    crate::auth::renew::schedule(app, context, &client, generation, info.connected_through);
    Ok(info)
}

/// One way into a cluster, proved by a `/version` answer and held by the
/// attempt alone until it lands.
struct Reached {
    browser_oidc: bool,
    oidc: Option<OidcStamp>,
    info: ClusterInfo,
    client: Arc<kube::Client>,
    source: u64,
    native: Option<crate::auth::NativeSession>,
    deadline: Option<crate::client::CredentialDeadline>,
    proxy: Option<KubectlProxy>,
    profile: Option<CloudSession>,
}

fn failed_path(error: &Error, dialled: bool) -> PathOutcome {
    let failure = match error {
        Error::Timeout(_) if !dialled => ConnectFailure::SignInTimeout,
        Error::Config(_) => ConnectFailure::Unknown,
        _ => ConnectFailure::of(error),
    };
    PathOutcome::Failed {
        error: error.to_string(),
        failure,
    }
}

async fn attempt(
    state: &AppState,
    context: &str,
    generation: u64,
    profile: Option<CloudSession>,
) -> Result<(ClusterInfo, Arc<kube::Client>)> {
    let file = |direct: PathOutcome, proxy: ProxyOutcome| {
        state.client_manager.record_attempt(
            generation,
            ConnectAttempt {
                context: context.to_string(),
                at: chrono::Utc::now().to_rfc3339(),
                direct,
                proxy,
            },
        );
    };
    let (mut config, source) = starting(state, context, generation)
        .await
        .inspect_err(|error| {
            if state.is_latest_connect_generation(generation) {
                file(failed_path(error, false), ProxyOutcome::NotTried);
            }
        })?;
    let mut account = account_for(&config, context);
    let mode = if let Some(profile) = &profile {
        profile.apply(&mut config, context)?;
        if let Some(account) = &mut account {
            account.selected(&profile.target);
        }
        AuthMode::InteractiveCli(generation)
    } else {
        AuthMode::Interactive(generation)
    };
    let needs_oidc = crate::client::watch::oidc(&config, context).is_some();
    let direct = connect_direct(state, context, config, account.as_mut(), mode, source).await;
    let mut reached = match direct {
        Ok(reached) => {
            file(PathOutcome::Ok, ProxyOutcome::NotTried);
            reached
        }
        Err(failure) => {
            let DirectFailure {
                error: direct,
                dialled,
                oidc,
                native,
            } = *failure;
            let failed = failed_path(&direct, dialled);
            if !state.is_latest_connect_generation(generation)
                || (needs_oidc && oidc.is_none())
                || !proxy_could_help(&failed, dialled)
            {
                file(failed, ProxyOutcome::NotTried);
                return Err(direct);
            }
            let Ok(kubectl) = crate::auth::kubectl_command().await else {
                file(failed, ProxyOutcome::NoKubectl);
                return Err(direct);
            };
            if !state.is_latest_connect_generation(generation) {
                return Err(direct);
            }
            match connect_through_proxy(
                state,
                context,
                &kubectl,
                profile.as_ref(),
                source,
                oidc,
                native,
            )
            .await
            {
                Ok(reached) => {
                    let port = reached.proxy.as_ref().map_or(0, |proxy| proxy.port);
                    file(failed, ProxyOutcome::Ok { port, kubectl });
                    reached
                }
                Err(failure) => {
                    file(
                        failed,
                        ProxyOutcome::Failed {
                            error: failure.error,
                            stdout: failure.stdout,
                            stderr: failure.stderr,
                            kubectl,
                        },
                    );
                    return Err(direct);
                }
            }
        }
    };

    reached.profile = profile;
    let client = reached.client.clone();
    let info = land(state, generation, reached).await?.ok_or_else(|| {
        if state.is_latest_connect_generation(generation) {
            Error::Config(
                "The kubeconfig or sign-in changed while connecting. Connect again.".into(),
            )
        } else {
            Error::Connection("Connection superseded by a newer attempt.".into())
        }
    })?;
    if let Some(account) = account {
        account.remember(state.client_manager.clone(), client.clone());
    }
    Ok((info, client))
}

/// The start of a connect: this context's own session is let go for a fresh
/// one, every other context's is left alone, and the window points at this
/// one at once. A cluster kept alive for the way back must not answer a read
/// issued for the one being connected.
fn begin(state: &AppState, context: &str) -> u64 {
    let _lifecycle = state.cluster_lifecycle.lock();
    begin_locked(state, context)
}

pub(super) async fn starting(
    state: &AppState,
    context: &str,
    generation: u64,
) -> Result<(kube::config::Kubeconfig, u64)> {
    let mut loaded = state.client_manager.selection().await;
    let _lifecycle = state.cluster_lifecycle.lock();
    if !state.is_latest_connect_generation(generation) {
        return Err(Error::NotConnected(context.to_owned()));
    }
    loaded.for_attempt(context, generation)
}

pub(super) fn begin_cloud(state: &AppState, context: &str) -> Option<u64> {
    let _lifecycle = state.cluster_lifecycle.lock();
    (state.get_current_context().as_deref() == Some(context)).then(|| begin_locked(state, context))
}

fn begin_locked(state: &AppState, context: &str) -> u64 {
    for session_id in state.cancel_auth_sessions_for_context(context) {
        state.emit(crate::state::AppEvent::AuthFlowCancelled {
            session_id,
            context: context.to_string(),
            why: Some(crate::state::AuthOutcome::Superseded),
        });
    }
    let generation = state.next_connect_generation();
    state.client_manager.begin_attempt(context, generation);
    state.renew_manager.forget(context);
    state.client_manager.disconnect(context);
    state.client_replaced(context);
    state.remove_session(context);
    state.set_current_context(Some(context.to_string()));
    generation
}

/// The connect's answer, kept only if nothing newer was asked meanwhile.
/// The one place an attempt's client becomes the context's: one that does
/// not land is dropped here with its proxy, having replaced nothing.
async fn land(state: &AppState, generation: u64, reached: Reached) -> Result<Option<ClusterInfo>> {
    let mut loaded = state.client_manager.selection().await;
    if reached.profile.is_none() && reached.native.is_none() {
        return land_with_settings(state, generation, reached, &mut loaded, None);
    }
    crate::auth::with_sign_in_settings(|config| {
        land_with_settings(state, generation, reached, &mut loaded, Some(config))
    })
}

fn land_with_settings(
    state: &AppState,
    generation: u64,
    reached: Reached,
    loaded: &mut crate::client::LoadedKubeconfig,
    config: Option<&crate::config::AppConfig>,
) -> Result<Option<ClusterInfo>> {
    let _lifecycle = state.cluster_lifecycle.lock();
    if !state.is_latest_connect_generation(generation) {
        return Ok(None);
    }
    loaded.recheck()?;
    if !loaded.may_land(
        &reached.info.context,
        generation,
        reached.source,
        reached.oidc,
        reached.browser_oidc,
    )? {
        return Ok(None);
    }
    if let Some(native) = &reached.native {
        let settings = config.ok_or_else(crate::auth::NativeSession::changed)?;
        let file = loaded.checked()?;
        native.check(file, &reached.info.context, settings)?;
    }
    if let Some(profile) = &reached.profile {
        let Some(config) = config else {
            return Ok(None);
        };
        if !profile.matches_settings(loaded.checked()?, &reached.info.context, config)? {
            return Ok(None);
        }
    }
    let Reached {
        browser_oidc,
        oidc,
        mut info,
        client,
        source,
        native,
        deadline,
        proxy,
        profile,
    } = reached;
    let oidc = if browser_oidc {
        loaded.bind_browser_oidc(&info.context, oidc)
    } else {
        loaded.bind_oidc(&info.context, oidc)
    };
    // A settled plugin login renews through the same plugin. Only SDK
    // credentials require us to hold the provider across refreshes.
    let native = native.filter(|login| !login.by_plugin());
    crate::auth::renew::require_current(deadline.map(|d| d.at))?;
    state
        .client_manager
        .install_from(&info.context, client, proxy, Some(source), oidc, native);
    if let Some(profile) = profile {
        state
            .client_manager
            .use_cloud_session(&info.context, profile);
    }
    state
        .client_manager
        .set_credential_deadline(&info.context, deadline);
    // Whatever was built between the connect's start and now, on a client
    // taken before it, moves to this one.
    state.client_replaced(&info.context);
    state.set_current_context(Some(info.context.clone()));
    info.session_id = Some(state.create_session(&info).id);
    Ok(Some(info))
}

/// A context's session as it stands, if the window still holds one.
fn held(state: &AppState, context: &str) -> Option<ClusterInfo> {
    state.client_manager.get_client(context)?;
    let session = state.sessions.get(context)?;
    let mut info = session.info.clone();
    info.session_id = Some(session.id.clone());
    drop(session);
    info.credentials_expire_at = state
        .client_manager
        .credential_deadline(context)
        .map(|at| at.to_rfc3339());
    Some(info)
}

/// Every context the window holds a session for.
fn live(state: &AppState) -> Vec<String> {
    let mut names: Vec<String> = state
        .sessions
        .iter()
        .map(|session| session.key().clone())
        .collect();
    names.retain(|name| state.client_manager.get_client(name).is_some());
    names.sort();
    names
}

/// Everything a disconnect lets go of, for one context.
fn teardown(state: &AppState, context: &str) {
    // Its sign-in modal only closes on a cancelled or completed event.
    for session_id in state.cancel_auth_sessions_for_context(context) {
        state.emit(crate::state::AppEvent::AuthFlowCancelled {
            session_id,
            context: context.to_string(),
            why: Some(crate::state::AuthOutcome::SwitchedAway),
        });
    }
    // Before the disconnect, so the task stops because it was told to.
    state.renew_manager.forget(context);
    state.client_manager.disconnect(context);
    state.remove_session(context);
    state.client_replaced(context);
    if state.get_current_context().as_deref() == Some(context) {
        state.next_connect_generation();
        state.set_current_context(None);
    }
    tracing::info!("Disconnected from cluster: {}", context);
}

/// Every session let go at once: the kubeconfig files they were made from
/// are no longer the ones in force, and a name in them can now be another
/// cluster. A connect still in flight was made from the old files too, and
/// can no longer land. The window is told by whoever changed the files.
pub(crate) fn teardown_all(state: &AppState) {
    let _lifecycle = state.cluster_lifecycle.lock();
    state.next_connect_generation();
    let mut held = state.client_manager.connected_contexts();
    held.extend(state.sessions.iter().map(|session| session.key().clone()));
    held.extend(
        state
            .auth_sessions
            .iter()
            .map(|session| session.value().context.clone()),
    );
    held.sort();
    held.dedup();
    for context in &held {
        teardown(state, context);
    }
    // What is kept by name for contexts not connected right now.
    state.client_manager.disconnect_all();
    state.overview_cache.forget_all();
    state.ownership.forget_all();
    state.feeds.forget_all();
    state.audit.forget_all();
    state.metrics_unserved.forget_all();
    state.set_current_context(None);
}

/// Make `context` the window's cluster again without connecting, where its
/// session is still held. `None` makes no cluster current. Either way a
/// connect still in flight can no longer land.
#[tauri::command]
#[must_use]
pub fn focus_cluster(context: Option<String>, state: State<'_, AppState>) -> Option<ClusterInfo> {
    focus(&state, context.as_deref())
}

fn focus(state: &AppState, context: Option<&str>) -> Option<ClusterInfo> {
    let _lifecycle = state.cluster_lifecycle.lock();
    state.next_connect_generation();
    state.set_current_context(context.map(str::to_string));
    held(state, context?)
}

/// Disconnect every context nothing on screen still uses, and say which are
/// left. The current one is never let go of here: `focus_cluster(None)`
/// comes first when that is the intent.
#[tauri::command]
#[must_use]
pub fn release_clusters(keep: Vec<String>, state: State<'_, AppState>) -> Vec<String> {
    release(&state, &keep)
}

fn release(state: &AppState, keep: &[String]) -> Vec<String> {
    let _lifecycle = state.cluster_lifecycle.lock();
    let current = state.get_current_context();
    let unused: Vec<String> = state
        .sessions
        .iter()
        .map(|session| session.key().clone())
        .filter(|name| !keep.contains(name) && current.as_ref() != Some(name))
        .collect();
    for context in &unused {
        teardown(state, context);
    }
    live(state)
}

struct DirectFailure {
    error: Error,
    dialled: bool,
    oidc: Option<OidcStamp>,
    native: Option<crate::auth::NativeSession>,
}

/// The app's own way in: prepare credentials, build a client, ask `/version`.
async fn connect_direct(
    state: &AppState,
    context: &str,
    kubeconfig: kube::config::Kubeconfig,
    account: Option<&mut Account>,
    mode: AuthMode,
    source: u64,
) -> std::result::Result<Reached, Box<DirectFailure>> {
    let before = |error, native| {
        Box::new(DirectFailure {
            error,
            dialled: false,
            oidc: None,
            native,
        })
    };
    let requested = crate::auth::NativeSession::requested(
        &kubeconfig,
        context,
        mode,
        crate::config::AppConfig::load,
    )
    .map_err(|error| before(error, None))?;
    let entry = crate::client::watch::entry(&kubeconfig, context)
        .map_err(|error| before(error, requested.clone()))?;
    let prepared = prepare_for_login(state, kubeconfig, context, mode, requested.clone())
        .await
        .map_err(|e| before(prepared_failure(e), requested.clone()))?;
    let native = prepared.native.or(requested);
    let failed = |error, dialled| {
        Box::new(DirectFailure {
            error,
            dialled,
            oidc: prepared.oidc,
            native: native.clone(),
        })
    };
    if let Some(account) = account {
        account.read_tenant(&prepared.kubeconfig);
    }
    let client = K8sClientManager::prepared_client(context, prepared.kubeconfig)
        .await
        .map_err(|error| failed(error, false))?;
    let deadline = prepared.expires_at;
    let info = probe(context, &client, deadline, ConnectionPath::Direct)
        .await
        .map_err(|error| failed(error, true))?;
    Ok(Reached {
        browser_oidc: prepared.browser_oidc,
        oidc: prepared.oidc,
        info,
        client,
        source,
        native,
        deadline: deadline.map(|at| crate::client::CredentialDeadline { at, entry }),
        proxy: None,
        profile: None,
    })
}

async fn proxy_target(
    state: &AppState,
    context: &str,
    kubectl: &str,
    profile: Option<&CloudSession>,
    source: u64,
    oidc: Option<OidcStamp>,
) -> Result<crate::client::ProcessTarget> {
    let target = state
        .client_manager
        .process_target_for_login(context, profile, kubectl)
        .await?;
    if target.cli.source != source || target.oidc != oidc {
        return Err(Error::NotConnected(context.to_owned()));
    }
    Ok(target)
}

pub(crate) async fn renew_oidc_proxy(
    state: &AppState,
    context: &str,
    entry: u64,
    oidc: OidcStamp,
) -> Result<(Arc<kube::Client>, Option<KubectlProxy>)> {
    let kubectl = crate::auth::kubectl_command().await?;
    let reached = connect_through_proxy(state, context, &kubectl, None, entry, Some(oidc), None)
        .await
        .map_err(|why| Error::Connection(why.error))?;
    Ok((reached.client, reached.proxy))
}

/// Through `kubectl proxy`: kubectl runs the plugin and holds the token.
async fn connect_through_proxy(
    state: &AppState,
    context: &str,
    kubectl: &str,
    profile: Option<&CloudSession>,
    source: u64,
    oidc: Option<OidcStamp>,
    native: Option<crate::auth::NativeSession>,
) -> std::result::Result<Reached, crate::client::ProxyFailure> {
    let unstarted = |error: Error| crate::client::ProxyFailure {
        error: error.to_string(),
        stdout: String::new(),
        stderr: String::new(),
    };
    if profile.is_some() {
        state
            .client_manager
            .reload_current()
            .await
            .map_err(unstarted)?;
    }
    let target = proxy_target(state, context, kubectl, profile, source, oidc)
        .await
        .map_err(unstarted)?;
    if let Some(native) = &native {
        let file = state
            .client_manager
            .kubeconfig_clone()
            .await
            .map_err(unstarted)?;
        if crate::client::watch::find_entry(&file, context) != Some(source) {
            return Err(unstarted(Error::NotConnected(context.into())));
        }
        native.require_cli().map_err(unstarted)?;
        crate::auth::with_sign_in_settings(|settings| native.check(&file, context, settings))
            .map_err(unstarted)?;
    }
    let deadline = target.oidc_expires_at;
    let proxy = KubectlProxy::start_for_login(kubectl, target).await?;
    let stderr = proxy.stderr();
    let said = |e: Error, stderr: String| crate::client::ProxyFailure {
        error: e.to_string(),
        stdout: String::new(),
        stderr,
    };
    let client = K8sClientManager::proxy_client(&proxy).map_err(|e| said(e, stderr.clone()))?;
    // OIDC refresh stays with Rubick. The proxy renews its other plugins itself.
    let info = probe(context, &client, deadline, ConnectionPath::KubectlProxy)
        .await
        .map_err(|e| said(e, stderr))?;
    Ok(Reached {
        browser_oidc: false,
        oidc,
        info,
        client,
        source,
        native,
        deadline: proxy_deadline(deadline, source).map_err(unstarted)?,
        proxy: Some(proxy),
        profile: None,
    })
}

fn proxy_deadline(
    deadline: Option<chrono::DateTime<chrono::Utc>>,
    entry: u64,
) -> Result<Option<crate::client::CredentialDeadline>> {
    crate::auth::renew::require_current(deadline)?;
    Ok(deadline.map(|at| crate::client::CredentialDeadline { at, entry }))
}

/// `/version`, with a ceiling so an auth flow nobody finishes does not hang.
async fn probe(
    context: &str,
    client: &kube::Client,
    deadline: Option<chrono::DateTime<chrono::Utc>>,
    path: ConnectionPath,
) -> Result<ClusterInfo> {
    match timeout(
        Duration::from_mins(2),
        K8sClientManager::ask_version(context, client, deadline, path),
    )
    .await
    {
        Ok(result) => result,
        Err(_) => Err(Error::Timeout(
            "Connection timed out. Please retry the authentication flow.".to_string(),
        )),
    }
}

fn prepared_failure(error: Error) -> Error {
    match error {
        Error::Timeout(_) | Error::Auth(_) | Error::Config(_) => error,
        other => Error::Auth(crate::error::AuthError::Kubeconfig(other.to_string())),
    }
}

fn proxy_could_help(direct: &PathOutcome, dialled: bool) -> bool {
    let PathOutcome::Failed { error, failure } = direct else {
        return false;
    };
    match failure {
        ConnectFailure::SignIn
        | ConnectFailure::SignInTimeout
        | ConnectFailure::SignInCancelled
        | ConnectFailure::SignInWindowFailed
        | ConnectFailure::Timeout => false,
        ConnectFailure::Refused | ConnectFailure::Dns if dialled => false,
        ConnectFailure::Tls if dialled => error.contains("CaUsedAsEndEntity"),
        ConnectFailure::Refused
        | ConnectFailure::Dns
        | ConnectFailure::Tls
        | ConnectFailure::Credentials
        | ConnectFailure::Unknown => true,
    }
}

/// The last attempt at a context, both ways, for the front door's hint.
#[tauri::command]
#[must_use]
pub fn connection_attempt(context: String, state: State<'_, AppState>) -> Option<ConnectAttempt> {
    state.client_manager.attempt_for(&context)
}

/// Disconnect from a cluster
#[tauri::command]
pub fn disconnect_cluster(context: String, state: State<'_, AppState>) -> Result<()> {
    let _lifecycle = state.cluster_lifecycle.lock();
    teardown(&state, &context);
    Ok(())
}

/// What is renewing this context's credentials, if anything.
///
/// Its own command rather than a field on `ClusterInfo`, which cannot change
/// under a live connection and so is never refetched — while this moves at
/// the moment it matters, when a quiet renewal turns out to need a person.
#[tauri::command]
#[must_use]
pub fn credential_renewal(
    context: String,
    state: State<'_, AppState>,
) -> crate::auth::renew::Renewal {
    state.renew_manager.outcome(&context)
}

/// Get cluster information
#[tauri::command]
pub async fn get_cluster_info(context: String, state: State<'_, AppState>) -> Result<ClusterInfo> {
    crate::client::clock::timed(
        &state.perf,
        "getClusterInfo",
        state.client_manager.test_connection(&context),
    )
    .await
}

// ============================================================================
// Where the cluster list came from
// ============================================================================

/// One file the app would read a kubeconfig from, and whether it is there.
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct KubeconfigCandidate {
    pub path: String,
    /// Unknown when the filesystem could not resolve the path.
    pub exists: Option<bool>,
    pub error: Option<String>,
    /// Why this path is in the list: `override`, `env` or `default`.
    pub origin: String,
    /// The contexts this file is the source of, once several are merged.
    ///
    /// Empty where there is only one file — every context came from it and
    /// saying so on each row is noise — and empty for a name another file
    /// claimed first, which is the merge rule and worth being able to see.
    #[serde(default)]
    pub contexts: Vec<String>,
}

/// What the file that was read actually held. Absent when nothing parsed.
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct KubeconfigCounts {
    pub contexts: usize,
    pub clusters: usize,
    pub users: usize,
}

/// Where the cluster list came from, for the screen that has none.
///
/// "Why is my cluster not listed" is almost always the wrong file, so the
/// answer has to be the paths themselves rather than a sentence about
/// where the app usually looks.
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct KubeconfigSource {
    /// Every path that would be read, in the order it would be read.
    pub candidates: Vec<KubeconfigCandidate>,
    /// The original `$KUBECONFIG` when the lookup uses the environment.
    pub kubeconfig_env: Option<String>,
    pub counts: Option<KubeconfigCounts>,
    /// The reader's own message when the read failed.
    pub error: Option<String>,
}

fn candidates_of(
    lookup: &crate::client::Lookup,
    origins: &std::collections::HashMap<String, std::path::PathBuf>,
) -> Result<Vec<KubeconfigCandidate>> {
    let mut by_file = std::collections::HashMap::<_, Vec<_>>::new();
    for (name, path) in origins {
        by_file.entry(path).or_default().push(name.clone());
    }
    lookup
        .files
        .iter()
        .map(|input| {
            let (exists, error, mut contexts) = match input.target() {
                Ok(Some(path)) => (Some(true), None, by_file.remove(path).unwrap_or_default()),
                Ok(None) => (Some(false), None, Vec::new()),
                Err(why) => (None, Some(why.to_owned()), Vec::new()),
            };
            contexts.sort();
            Ok(KubeconfigCandidate {
                path: as_text(input.path.clone().into_os_string())?,
                origin: lookup.origin.to_string(),
                exists,
                error,
                contexts,
            })
        })
        .collect()
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CliKubeconfig {
    pub files: String,
    pub aws_profile: Option<String>,
    pub google_account: Option<String>,
    pub azure_tenant: Option<String>,
}

impl TryFrom<crate::client::CliTarget> for CliKubeconfig {
    type Error = Error;
    fn try_from(target: crate::client::CliTarget) -> Result<Self> {
        Ok(Self {
            files: as_text(target.kubeconfig)?,
            aws_profile: target.aws_profile,
            google_account: target.google_account,
            azure_tenant: target.azure_tenant,
        })
    }
}

/// The kubeconfig files the app reads `context` from, joined as `KUBECONFIG`
/// takes them: a command copied out of the app names them, or a terminal
/// whose file names another cluster alike acts on that one.
#[tauri::command]
pub async fn cli_kubeconfig(state: State<'_, AppState>, context: String) -> Result<CliKubeconfig> {
    state
        .client_manager
        .connected_cli_target(&context)
        .await?
        .try_into()
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct KubeconfigRecheck {
    pub stale: Vec<String>,
    pub revision: u64,
}

pub(crate) async fn stale_sessions(
    state: &AppState,
    changed: Vec<String>,
) -> Result<KubeconfigRecheck> {
    let mut loaded = state.client_manager.selection().await;
    Ok(KubeconfigRecheck {
        stale: release_changed(state, &mut loaded, changed)?,
        revision: loaded.revision,
    })
}

fn release_changed(
    state: &AppState,
    loaded: &mut crate::client::LoadedKubeconfig,
    mut changed: Vec<String>,
) -> Result<Vec<String>> {
    if changed.is_empty() {
        return Ok(changed);
    }
    let _lifecycle = state.cluster_lifecycle.lock();
    loaded.recheck()?;
    changed.retain(|name| {
        if state
            .client_manager
            .needs_reconnect(loaded, name, |generation| {
                state.is_latest_connect_generation(generation)
            })
        {
            teardown(state, name);
            return true;
        }
        // A second notice can overtake the answer to the one that let this client go.
        state.client_manager.get_client(name).is_none()
            && state.get_current_context().as_deref() != Some(name.as_str())
    });
    Ok(changed)
}

/// Recheck and release together. A delayed reply cannot disconnect a newer sign-in by name.
#[tauri::command]
pub async fn kubeconfig_reconnects(
    state: State<'_, AppState>,
    changed: Vec<String>,
) -> Result<KubeconfigRecheck> {
    stale_sessions(&state, changed).await
}

/// The files as the window can carry them: a path that is not UTF-8 would
/// reach a copied command with its bytes replaced, naming another file.
pub(super) fn as_text(kubeconfig: std::ffi::OsString) -> Result<String> {
    kubeconfig.into_string().map_err(|path| {
        Error::Config(format!(
            "The kubeconfig path {} is not text a command can carry; rename the file.",
            std::path::Path::new(&path).display()
        ))
    })
}

/// Report the kubeconfig lookup and what it found.
#[tauri::command]
pub async fn get_kubeconfig_source(state: State<'_, AppState>) -> Result<KubeconfigSource> {
    state
        .client_manager
        .with_current_files(|_, overrides| source_of(overrides))
        .await
}

// Looking up a path for the file picker must not retarget a live session.
fn source_of(overrides: Vec<std::path::PathBuf>) -> Result<KubeconfigSource> {
    let lookup = crate::client::Lookup::current(overrides);
    let mut inspected = crate::client::LoadedKubeconfig::default();
    let error = inspected
        .load_selected(&lookup)
        .err()
        .map(|e| e.to_string());
    let candidates = candidates_of(&lookup, &inspected.origins)?;
    let counts = inspected.kubeconfig.as_ref().map(|file| KubeconfigCounts {
        contexts: file.contexts.len(),
        clusters: file.clusters.len(),
        users: file.auth_infos.len(),
    });
    Ok(KubeconfigSource {
        candidates,
        kubeconfig_env: lookup.env.map(as_text).transpose()?,
        counts,
        error,
    })
}

#[cfg(test)]
mod proxy_tests {
    use super::{failed_path, prepared_failure};
    use crate::client::{ConnectFailure, PathOutcome};
    use crate::error::{AuthError, Error, PluginError};

    fn proxy_could_help(error: &Error, dialled: bool) -> bool {
        super::proxy_could_help(&failed_path(error, dialled), dialled)
    }

    /// A network hint cannot recover a login that expired before the first request.
    #[test]
    fn only_a_timeout_before_the_probe_is_a_sign_in_timeout() {
        let filed = prepared_failure(Error::Timeout("Authentication timed out".into()));
        assert!(matches!(filed, Error::Timeout(_)));
        for (dialled, expected) in [
            (false, ConnectFailure::SignInTimeout),
            (true, ConnectFailure::Timeout),
        ] {
            let path = failed_path(&filed, dialled);
            assert!(matches!(path, PathOutcome::Failed { failure, .. } if failure == expected));
            assert!(!super::proxy_could_help(&path, dialled));
        }
    }

    /// An expired browser flow must not start a second sign-in through kubectl.
    #[test]
    fn a_cancelled_login_files_as_auth_and_is_still_not_retried() {
        let filed = prepared_failure(Error::Auth(AuthError::Cancelled));
        assert_eq!(ConnectFailure::of(&filed), ConnectFailure::SignInCancelled);
        assert!(!proxy_could_help(&filed, false));
    }

    /// Retrying a failed plugin through kubectl repeats the same wait.
    #[test]
    fn a_broken_plugin_files_as_auth_without_a_second_attempt() {
        let filed = prepared_failure(Error::Connection("exec plugin not found".into()));
        assert!(matches!(filed, Error::Auth(_)));
        assert!(!proxy_could_help(&filed, false));
    }

    /// A rejected profile cannot become a proxy signed in as the local user.
    #[test]
    fn a_native_login_error_cannot_fall_back_to_another_account() {
        for error in [
            AuthError::GcpAuth("unavailable".into()),
            AuthError::AzureAuth("unavailable".into()),
            AuthError::NeedsPerson("check the configured credentials".into()),
        ] {
            let filed = prepared_failure(Error::Auth(error));
            assert!(!proxy_could_help(&filed, false));
        }
    }

    /// A cancelled login turning into a `kubectl proxy` login is the app
    /// answering "no" with "are you sure".
    #[test]
    fn a_cancelled_login_is_not_retried_through_kubectl() {
        let cancelled = Error::Auth(AuthError::Kubeconfig("Authentication cancelled".into()));
        assert!(!proxy_could_help(&cancelled, false));
    }

    /// Plugin output that mentions 401 is still a local sign-in failure.
    #[test]
    fn a_failed_sign_in_is_final_for_every_provider() {
        for error in [
            Error::Auth(AuthError::GcpAuth("Account expired".into())),
            Error::Auth(AuthError::AzureAuth("Sign in again".into())),
            Error::Auth(AuthError::Kubeconfig(
                "aws eks get-token exited with 1".into(),
            )),
            Error::Auth(AuthError::Oidc("Authentication cancelled".into())),
            Error::Auth(AuthError::Oidc("Invalid response".into())),
            Error::Plugin(PluginError::NotFound("kubectl-oidc_login".into())),
            Error::Connection("Credential plugin failed: Unauthorized (401)".into()),
        ] {
            let filed = prepared_failure(error);
            assert_eq!(ConnectFailure::of(&filed), ConnectFailure::SignIn);
            assert!(!proxy_could_help(&filed, false), "{filed}");
        }
    }

    fn dialled(said: &str) -> Error {
        Error::Connection(format!(
            "Failed to get server version: ServiceError: client error (Connect): {said}"
        ))
    }

    /// Dana's refused, unresolvable and unanswering contexts waited twenty
    /// seconds more for a kubectl proxy that dials the same address. Fails if
    /// a dial that was refused, did not resolve, timed out or met a
    /// certificate the kubeconfig does not vouch for is handed to kubectl
    /// again, or if a failure the proxy exists for stops being tried.
    #[test]
    fn kubectl_is_tried_only_for_a_dial_failure_it_could_get_past() {
        let cases = [
            (
                dialled("tcp connect error: Connection refused (os error 111)"),
                ConnectFailure::Refused,
                false,
            ),
            (
                dialled(
                    "dns error: failed to lookup address information: Name or service not known",
                ),
                ConnectFailure::Dns,
                false,
            ),
            (
                dialled("deadline has elapsed"),
                ConnectFailure::Timeout,
                false,
            ),
            (
                dialled("tcp connect error: Connection timed out (os error 110)"),
                ConnectFailure::Timeout,
                false,
            ),
            (
                dialled("invalid peer certificate: UnknownIssuer"),
                ConnectFailure::Tls,
                false,
            ),
            (
                dialled("invalid peer certificate: Other(OtherError(CaUsedAsEndEntity))"),
                ConnectFailure::Tls,
                true,
            ),
            (
                Error::Connection(
                    "Failed to get server version: ApiError: Unauthorized (code: 401)".into(),
                ),
                ConnectFailure::Credentials,
                true,
            ),
            (dialled(""), ConnectFailure::Unknown, true),
        ];
        for (error, kind, tried) in cases {
            assert_eq!(ConnectFailure::of(&error), kind, "{error}");
            assert_eq!(proxy_could_help(&error, true), tried, "{error}");
        }
    }

    /// Before the dial, a "certificate" is a client key or a CA file, which
    /// Go may read where rustls cannot, and a kubectl that cannot exits at
    /// once. Fails if the skip stops asking whether the cluster was dialled.
    #[test]
    fn a_certificate_the_app_could_not_load_is_still_left_to_kubectl() {
        let unloadable = Error::Connection(
            "Failed to create client: rustls tls error: invalid private key: unsupported curve"
                .into(),
        );
        assert_eq!(ConnectFailure::of(&unloadable), ConnectFailure::Tls);
        assert!(proxy_could_help(&unloadable, false));
    }

    /// Why a name that does not resolve can skip kubectl: a proxy kubectl
    /// would go through is one the app reads too and cannot speak, so its
    /// connect stops building the client, before any lookup, and keeps the
    /// fallback. Fails if a proxied context reaches the dial, where a lookup
    /// failure would skip the one path that goes through the proxy.
    #[tokio::test]
    async fn a_context_behind_a_proxy_fails_before_the_lookup_and_is_left_to_kubectl() {
        let kubeconfig = kube::config::Kubeconfig::from_yaml(
            "apiVersion: v1\nkind: Config\ncurrent-context: corp\n\
             clusters: [{name: corp, cluster: {server: 'https://api.corp.invalid:6443', \
             proxy-url: 'http://127.0.0.1:1'}}]\n\
             users: [{name: corp, user: {}}]\n\
             contexts: [{name: corp, context: {cluster: corp, user: corp}}]\n",
        )
        .expect("kubeconfig");
        let Err(error) = crate::client::K8sClientManager::new()
            .connect_with_kubeconfig("corp", kubeconfig)
            .await
        else {
            panic!("the app speaks no proxy");
        };
        assert_eq!(
            ConnectFailure::of(&error),
            ConnectFailure::Unknown,
            "{error}"
        );
        assert!(proxy_could_help(&error, false), "{error}");
    }
}

#[cfg(test)]
mod lifecycle_tests {
    use super::{begin, focus, land, live, release, Reached};
    use crate::auth::NativeSession;
    use crate::client::{ClusterInfo, ConnectionPath, K8sClientManager};
    use crate::config::{AppConfig, AzureProfile, ContextBinding, GcpProfile};
    use crate::error::Error;
    use crate::state::AppState;

    fn kubeconfig(context: &str) -> kube::config::Kubeconfig {
        kube::config::Kubeconfig::from_yaml(&format!(
            "apiVersion: v1\nkind: Config\ncurrent-context: {context}\n\
             clusters: [{{name: {context}, cluster: {{server: 'http://127.0.0.1:9'}}}}]\n\
             users: [{{name: {context}, user: {{}}}}]\n\
             contexts: [{{name: {context}, context: {{cluster: {context}, user: {context}}}}}]\n"
        ))
        .expect("kubeconfig")
    }

    async fn load_config(
        state: &AppState,
        config: &kube::config::Kubeconfig,
    ) -> tempfile::NamedTempFile {
        let file = tempfile::NamedTempFile::new().unwrap();
        std::fs::write(file.path(), serde_json::to_vec(config).unwrap()).unwrap();
        state
            .client_manager
            .load_kubeconfig_from_path(file.path().into())
            .await
            .unwrap();
        file
    }

    /// A context without a user can intentionally rely on anonymous access.
    #[tokio::test]
    async fn an_anonymous_context_can_still_use_kubectl() {
        let state = AppState::new().unwrap();
        let mut config = kubeconfig("prod");
        config.contexts[0].context.as_mut().unwrap().user = None;
        config.auth_infos.clear();
        let _file = load_config(&state, &config).await;
        let entry = crate::client::watch::entry(&config, "prod").unwrap();
        let Err(failure) = super::connect_direct(
            &state,
            "prod",
            config,
            None,
            crate::auth::AuthMode::Silent,
            entry,
        )
        .await
        else {
            panic!("anonymous context unexpectedly connected to the closed port");
        };
        assert!(matches!(failure.error, Error::Config(_)));
        let path = super::failed_path(&failure.error, failure.dialled);
        assert!(super::proxy_could_help(&path, failure.dialled));
        super::proxy_target(&state, "prod", "kubectl", None, entry, failure.oidc)
            .await
            .unwrap();
    }

    /// A failed plugin must reopen the recovery screen without a second proxy attempt.
    #[cfg(unix)]
    #[tokio::test]
    async fn a_failed_exec_session_records_sign_in_without_starting_a_proxy() {
        use crate::client::{ConnectFailure, PathOutcome, ProxyOutcome};
        use crate::state::AppEvent;

        let state = AppState::new().unwrap();
        let mut config = kubeconfig("prod");
        config.auth_infos[0].auth_info.as_mut().unwrap().exec = Some(kube::config::ExecConfig {
            command: Some("/bin/sh".into()),
            args: Some(vec!["-c".into(), "exit 1".into()]),
            ..Default::default()
        });
        let _file = load_config(&state, &config).await;
        let generation = begin(&state, "prod");
        let mut events = state.subscribe();
        let listen = async {
            loop {
                match events.recv().await.unwrap() {
                    AppEvent::AuthTerminalSessionCreated {
                        terminal_session_id,
                        ..
                    } => {
                        state
                            .terminal_manager
                            .mark_subscribed(&terminal_session_id)
                            .unwrap();
                    }
                    AppEvent::AuthFlowCompleted { success, .. } => break success,
                    _ => {}
                }
            }
        };
        let (result, success) = tokio::time::timeout(std::time::Duration::from_secs(5), async {
            tokio::join!(super::attempt(&state, "prod", generation, None), listen)
        })
        .await
        .expect("the failed sign-in should finish without waiting for kubectl");
        assert!(!success);
        let Err(error) = result else {
            panic!("a failed credential plugin unexpectedly connected");
        };
        let record = state.client_manager.attempt_for("prod").unwrap();
        assert!(matches!(record.direct, PathOutcome::Failed {
            error: said, failure: ConnectFailure::SignIn,
        } if said == error.to_string()));
        assert!(matches!(record.proxy, ProxyOutcome::NotTried));
    }

    async fn reached(state: &AppState, context: &str) -> (Reached, tempfile::NamedTempFile) {
        let config = kubeconfig(context);
        let file = load_config(state, &config).await;
        (
            Reached {
                browser_oidc: false,
                oidc: None,
                source: crate::client::watch::entry(&config, context).unwrap(),
                native: None,
                info: ClusterInfo {
                    context: context.to_string(),
                    session_id: None,
                    server_version: "1.31".to_string(),
                    platform: "linux/amd64".to_string(),
                    git_version: "v1.31.0".to_string(),
                    credentials_expire_at: None,
                    connected_through: ConnectionPath::Direct,
                },
                client: K8sClientManager::prepared_client(context, kubeconfig(context))
                    .await
                    .expect("client"),
                deadline: None,
                proxy: None,
                profile: None,
            },
            file,
        )
    }

    /// A successful probe can wait behind a login until the credential expires.
    #[tokio::test]
    async fn an_expired_answer_never_becomes_a_session_at_handover() {
        let state = AppState::new().unwrap();
        let generation = begin(&state, "prod");
        let (mut ready, _file) = reached(&state, "prod").await;
        ready.deadline = Some(crate::client::CredentialDeadline {
            at: chrono::Utc::now() - chrono::Duration::seconds(1),
            entry: ready.source,
        });
        assert!(land(&state, generation, ready).await.is_err());
        assert!(!state.sessions.contains_key("prod"));
        assert!(state.client_manager.get_client("prod").is_none());
    }

    fn cloud_settings(name: &str, key: &str, tenant: &str) -> AppConfig {
        let mut settings = AppConfig::default();
        settings.cloud.context_bindings.insert(
            "prod".into(),
            ContextBinding {
                gcp_profile: Some(name.into()),
                azure_profile: Some(name.into()),
            },
        );
        settings.cloud.gcp_profiles.insert(
            name.into(),
            GcpProfile {
                service_account_key_path: Some(key.into()),
                ..Default::default()
            },
        );
        settings.cloud.azure_profiles.insert(
            name.into(),
            AzureProfile {
                tenant_id: Some(tenant.into()),
                ..Default::default()
            },
        );
        settings
    }

    async fn native_ready(
        state: &AppState,
        native: NativeSession,
        command: &str,
        args: &[&str],
    ) -> (
        Reached,
        crate::client::LoadedKubeconfig,
        tempfile::NamedTempFile,
    ) {
        let (mut ready, path) = reached(state, "prod").await;
        let mut file = kubeconfig("prod");
        file.auth_infos[0].auth_info.as_mut().unwrap().exec = Some(kube::config::ExecConfig {
            command: Some(command.into()),
            args: Some(args.iter().map(|arg| (*arg).into()).collect()),
            ..Default::default()
        });
        std::fs::write(path.path(), serde_json::to_vec(&file).unwrap()).unwrap();
        state
            .client_manager
            .load_kubeconfig_from_path(path.path().into())
            .await
            .unwrap();
        ready.source = crate::client::watch::entry(&file, "prod").unwrap();
        ready.native = Some(native);
        (ready, state.client_manager.loaded().await, path)
    }

    /// The kubeconfig can stay byte-identical while settings switch the
    /// bound service account or tenant during the version probe.
    #[tokio::test]
    async fn a_native_login_cannot_land_after_the_profile_or_its_credentials_change() {
        crate::tls::provider();
        let state = AppState::new().unwrap();
        for (binding, command, args, settings) in [
            (
                NativeSession::gke(Some("chosen"), Some("one.json")),
                "gke-gcloud-auth-plugin",
                &[][..],
                cloud_settings("chosen", "two.json", "one"),
            ),
            (
                NativeSession::gke(Some("chosen"), Some("one.json")),
                "gke-gcloud-auth-plugin",
                &[][..],
                cloud_settings("other", "one.json", "one"),
            ),
            (
                NativeSession::aks(Some("chosen"), "one", false),
                "kubelogin",
                &["get-token", "-l", "azurecli"][..],
                cloud_settings("chosen", "one.json", "two"),
            ),
        ] {
            let generation = begin(&state, "prod");
            let (ready, mut file, _path) = native_ready(&state, binding, command, args).await;
            let answer =
                super::land_with_settings(&state, generation, ready, &mut file, Some(&settings));
            assert!(
                matches!(answer, Err(Error::Auth(_))),
                "an obsolete cloud profile landed"
            );
            assert!(state.client_manager.get_client("prod").is_none());
            assert!(live(&state).is_empty());
        }
    }

    /// A plugin reading the local account cannot repeat an SDK service
    /// identity, even if credentials came with no deadline.
    #[tokio::test]
    async fn a_native_login_does_not_offer_the_local_cli_for_a_service_identity() {
        crate::tls::provider();
        let state = AppState::new().unwrap();
        let settings = cloud_settings("chosen", "one.json", "one");
        for (binding, command, args) in [
            (
                NativeSession::gke(Some("chosen"), Some("one.json")),
                "gke-gcloud-auth-plugin",
                &[][..],
            ),
            (
                NativeSession::aks(Some("chosen"), "one", true),
                "kubelogin",
                &["get-token", "-l", "azurecli"][..],
            ),
        ] {
            let generation = begin(&state, "prod");
            let (ready, mut file, _path) = native_ready(&state, binding, command, args).await;
            super::land_with_settings(&state, generation, ready, &mut file, Some(&settings))
                .unwrap()
                .unwrap();
            assert!(state.client_manager.get_client("prod").is_some());
            assert!(state
                .client_manager
                .connected_cli_target("prod")
                .await
                .is_err());
            assert!(state.client_manager.cli_target("prod").await.is_err());
        }
    }

    /// An az user can switch to another account in the same tenant.
    /// The tenant from the file wins, yet cannot identify the original user.
    #[tokio::test]
    async fn a_native_login_cannot_authorize_another_azure_user_in_the_same_tenant() {
        crate::tls::provider();
        let state = AppState::new().unwrap();
        let settings = cloud_settings("chosen", "one.json", "other");
        let generation = begin(&state, "prod");
        let (ready, mut file, _path) = native_ready(
            &state,
            NativeSession::aks(Some("chosen"), "one", false),
            "kubelogin",
            &["get-token", "-l", "azurecli", "--tenant-id=one"],
        )
        .await;
        super::land_with_settings(&state, generation, ready, &mut file, Some(&settings))
            .unwrap()
            .unwrap();
        assert!(state
            .client_manager
            .connected_cli_target("prod")
            .await
            .is_err());
        assert!(state.client_manager.cli_target("prod").await.is_err());
    }
    /// kubelogin can let a subscription override the selected tenant.
    /// Neither spelling is safe to hand to an external command.
    #[tokio::test]
    async fn a_native_login_refuses_a_cli_subscription_that_could_override_the_tenant() {
        crate::tls::provider();
        let state = AppState::new().unwrap();
        let settings = cloud_settings("chosen", "one.json", "one");
        for flag in ["--subscription", "-s"] {
            let generation = begin(&state, "prod");
            let (ready, mut file, _path) = native_ready(
                &state,
                NativeSession::aks(Some("chosen"), "one", false),
                "kubelogin",
                &["get-token", "-l", "azurecli", flag, "other"],
            )
            .await;
            super::land_with_settings(&state, generation, ready, &mut file, Some(&settings))
                .unwrap()
                .unwrap();
            assert!(state
                .client_manager
                .connected_cli_target("prod")
                .await
                .is_err());
        }
    }

    /// Replacing the default ADC file does not replace the SDK provider.
    /// An ADC flag cannot prove the identity that the plugin will now use.
    #[tokio::test]
    async fn a_native_login_cannot_authorize_the_cli_by_the_adc_flag_alone() {
        crate::tls::provider();
        let state = AppState::new().unwrap();
        let adc = "--use_application_default_credentials";
        for args in [
            &[adc][..],
            &[][..],
            &[adc, "--use_application_default_credentials=false"][..],
            &[adc, "--impersonate_service_account=other"][..],
        ] {
            let generation = begin(&state, "prod");
            let (ready, mut file, _path) = native_ready(
                &state,
                NativeSession::gke(None, None),
                "gke-gcloud-auth-plugin",
                args,
            )
            .await;
            super::land_with_settings(
                &state,
                generation,
                ready,
                &mut file,
                Some(&AppConfig::default()),
            )
            .unwrap()
            .unwrap();
            assert!(state
                .client_manager
                .connected_cli_target("prod")
                .await
                .is_err());
            assert!(state.client_manager.cli_target("prod").await.is_err());
        }
    }

    /// The initial plugin and a first-login fallback both preceded the
    /// profile edit. Neither may install the old identity afterwards.
    #[tokio::test]
    async fn a_native_login_checks_the_original_plugin_choice_at_landing() {
        crate::tls::provider();
        let state = AppState::new().unwrap();
        for prefer_native in [false, true] {
            let generation = begin(&state, "prod");
            let (mut ready, mut file, _path) = native_ready(
                &state,
                NativeSession::gke(None, None),
                "gke-gcloud-auth-plugin",
                &[],
            )
            .await;
            let mut original = cloud_settings("chosen", "old.json", "one");
            let old = original.cloud.gcp_profiles.get_mut("chosen").unwrap();
            old.prefer_native_auth = prefer_native;
            old.service_account_key_path = None;
            let requested = NativeSession::requested(
                file.checked().unwrap(),
                "prod",
                super::AuthMode::Interactive(generation),
                || Ok(original.clone()),
            )
            .unwrap();
            ready.native = requested;
            let changed = cloud_settings("chosen", "new.json", "one");
            let result =
                super::land_with_settings(&state, generation, ready, &mut file, Some(&changed));
            assert!(matches!(result, Err(Error::Auth(_))));
            assert!(state.client_manager.get_client("prod").is_none());
            let generation = begin(&state, "prod");
            let (mut ready, mut file, _path) = native_ready(
                &state,
                NativeSession::gke(None, None),
                "gke-gcloud-auth-plugin",
                &[],
            )
            .await;
            ready.native = NativeSession::requested(
                file.checked().unwrap(),
                "prod",
                super::AuthMode::Interactive(generation),
                || Ok(original.clone()),
            )
            .unwrap();
            let source = ready.source;
            super::land_with_settings(&state, generation, ready, &mut file, Some(&original))
                .unwrap()
                .unwrap();
            assert!(state
                .client_manager
                .native_session("prod", source)
                .unwrap()
                .is_none());
            assert!(state
                .client_manager
                .connected_cli_target("prod")
                .await
                .is_ok());
        }
    }
    /// A renewal on the same endpoint and deadline still belongs to the
    /// account accepted on connect, even after the settings change back.
    #[tokio::test]
    async fn a_native_login_requires_the_same_profile_before_replacing_the_client() {
        crate::tls::provider();
        let state = AppState::new().unwrap();
        let current = cloud_settings("chosen", "one.json", "one");
        let changed = cloud_settings("chosen", "two.json", "one");
        let first = NativeSession::gke(Some("chosen"), Some("one.json"));
        let second = NativeSession::gke(Some("chosen"), Some("two.json"));
        let generation = begin(&state, "prod");
        let (mut ready, mut file, _path) =
            native_ready(&state, first.clone(), "gke-gcloud-auth-plugin", &[]).await;
        let deadline = crate::client::CredentialDeadline {
            at: chrono::Utc::now() + chrono::Duration::minutes(20),
            entry: ready.source,
        };
        ready.deadline = Some(deadline);
        super::land_with_settings(&state, generation, ready, &mut file, Some(&current))
            .unwrap()
            .unwrap();
        let manager = &state.client_manager;
        let held = manager.get_client("prod").unwrap();
        let loaded = manager.loaded().await;
        let valid = |native, settings| {
            manager.renewal_source(&loaded, "prod", deadline, native, Some(settings))
        };
        assert!(valid(Some(&first), &current).unwrap().is_some());
        let replacement = NativeSession::gke(Some("chosen"), Some("one.json"));
        assert!(matches!(
            valid(Some(&replacement), &current),
            Err(Error::Auth(_))
        ));
        assert!(matches!(valid(Some(&first), &changed), Err(Error::Auth(_))));
        assert!(matches!(
            valid(Some(&second), &current),
            Err(Error::Auth(_))
        ));
        assert!(matches!(valid(None, &current), Err(Error::Auth(_))));
        assert!(manager.still_holds("prod", &held));
    }

    /// A reconnect between the kubeconfig read and credential request
    /// must never lend the new provider to the old endpoint's probe.
    #[tokio::test]
    async fn a_native_login_cannot_supply_a_different_endpoint_with_credentials() {
        crate::tls::provider();
        let state = AppState::new().unwrap();
        let generation = begin(&state, "prod");
        let (ready, mut file, _path) = native_ready(
            &state,
            NativeSession::gke(None, None),
            "gke-gcloud-auth-plugin",
            &[],
        )
        .await;
        let source = ready.source;
        let retained = ready.native.as_ref().unwrap().retained();
        super::land_with_settings(
            &state,
            generation,
            ready,
            &mut file,
            Some(&AppConfig::default()),
        )
        .unwrap()
        .unwrap();
        let manager = &state.client_manager;
        assert!(retained());
        assert!(manager.native_session("prod", source).unwrap().is_some());
        assert!(matches!(
            manager.native_session("prod", source.wrapping_add(1)),
            Err(Error::NotConnected(_))
        ));
        manager.disconnect("prod");
        assert!(!retained());
        assert!(matches!(
            manager.native_session("prod", source),
            Err(Error::NotConnected(_))
        ));
    }

    /// A client in the manager with no session behind it.
    async fn dial(state: &AppState, context: &str) {
        state
            .client_manager
            .connect_with_kubeconfig(context, kubeconfig(context))
            .await
            .expect("client");
    }

    /// A connect to `context` that lands.
    async fn hold(state: &AppState, context: &str) {
        let generation = begin(state, context);
        assert!(land(state, generation, reached(state, context).await.0)
            .await
            .unwrap()
            .is_some());
    }

    fn current(state: &AppState) -> Option<String> {
        state.get_current_context()
    }

    /// Reload and profile errors can happen before either connection path runs.
    #[test]
    fn beginning_a_new_attempt_retires_the_previous_diagnosis_even_if_loading_fails() {
        let state = AppState::new().unwrap();
        let manager = &state.client_manager;
        let old = begin(&state, "prod");
        let diagnosis = |context: &str| super::ConnectAttempt {
            at: "before".into(),
            context: context.into(),
            direct: super::PathOutcome::Failed {
                error: "old host".into(),
                failure: super::ConnectFailure::Dns,
            },
            proxy: super::ProxyOutcome::NotTried,
        };
        manager.record_attempt(old, diagnosis("prod"));
        manager.record_attempt(old, diagnosis("other"));
        assert!(manager.attempt_for("prod").is_some());
        let next = begin(&state, "prod");
        assert!(manager.attempt_for("prod").is_none());
        manager.record_attempt(old, diagnosis("prod"));
        let all = manager.attempts();
        assert_eq!(all.len(), 1);
        assert_eq!(all[0].context, "other");
        manager.record_attempt(next, diagnosis("prod"));
        assert!(manager.attempt_for("prod").is_some());
    }

    /// The front door pairs this record with the latest error, even if dialing never starts.
    #[tokio::test]
    async fn a_missing_context_replaces_the_previous_diagnosis_before_dialling() {
        use super::{ConnectAttempt, ConnectFailure, PathOutcome, ProxyOutcome};
        let state = AppState::new().unwrap();
        let first = begin(&state, "prod");
        let (_, _file) = reached(&state, "another").await;
        let manager = &state.client_manager;
        let earlier = ConnectAttempt {
            at: "before".into(),
            context: "prod".into(),
            direct: PathOutcome::Failed {
                error: "old host".into(),
                failure: ConnectFailure::Dns,
            },
            proxy: ProxyOutcome::NotTried,
        };
        manager.record_attempt(first, earlier.clone());
        let next = begin(&state, "prod");
        let Err(error) = super::attempt(&state, "prod", next, None).await else {
            panic!("a missing context cannot be connected");
        };
        assert!(matches!(error, Error::NotConnected(_)));
        let record = manager.attempt_for("prod").unwrap();
        assert!(
            matches!(record.direct, PathOutcome::Failed { error: said, failure }
            if said == error.to_string() && failure == ConnectFailure::of(&error))
        );
        let newest = begin(&state, "prod");
        manager.record_attempt(newest, earlier);
        assert!(super::attempt(&state, "prod", next, None).await.is_err());
        assert_eq!(manager.attempt_for("prod").unwrap().at, "before");
    }

    /// A broken file can be fixed. Reporting a newer sign-in hides the real cause.
    #[tokio::test]
    async fn a_delayed_connect_surfaces_a_failed_reread_of_the_file() {
        let state = AppState::new().unwrap();
        let generation = begin(&state, "prod");
        let (ready, _config) = reached(&state, "prod").await;
        let file = tempfile::NamedTempFile::new().unwrap();
        std::fs::write(file.path(), "clusters: [").unwrap();
        let manager = &state.client_manager;
        manager
            .load_kubeconfig_from_path(file.path().into())
            .await
            .unwrap_err();
        let why = manager.kubeconfig_error().await.unwrap();
        assert!(
            matches!(land(&state, generation, ready).await, Err(Error::Config(reason)) if reason == why)
        );
        assert!(manager.get_client("prod").is_none());
    }

    fn oidc_entry(tag: &str, refresh: &str) -> kube::config::Kubeconfig {
        oidc_valid_for(tag, refresh, 3600)
    }

    fn oidc_valid_for(tag: &str, refresh: &str, seconds: i64) -> kube::config::Kubeconfig {
        use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
        let header = URL_SAFE_NO_PAD.encode(br#"{"alg":"RS256"}"#);
        let exp = chrono::Utc::now().timestamp() + seconds;
        let payload = URL_SAFE_NO_PAD.encode(format!(r#"{{"exp":{exp},"sub":"{tag}"}}"#));
        let mut config = kubeconfig("prod");
        config.auth_infos[0]
            .auth_info
            .as_mut()
            .unwrap()
            .auth_provider = Some(kube::config::AuthProviderConfig {
            name: "oidc".to_owned(),
            config: std::collections::HashMap::from([
                ("id-token".to_owned(), format!("{header}.{payload}.fixture")),
                ("refresh-token".to_owned(), refresh.to_owned()),
            ]),
            other: std::collections::BTreeMap::new(),
        });
        config
    }

    /// The original config must not become a copyable fallback while quitting waits for Helm.
    #[tokio::test]
    async fn a_closing_window_never_hands_out_a_command_without_the_connected_profile() {
        let state = AppState::new().unwrap();
        let manager = &state.client_manager;
        let generation = begin(&state, "prod");
        let (mut ready, path) = reached(&state, "prod").await;
        let mut file = kubeconfig("prod");
        file.auth_infos[0].auth_info.as_mut().unwrap().exec = Some(kube::config::ExecConfig {
            command: Some("gke-gcloud-auth-plugin".into()),
            ..Default::default()
        });
        std::fs::write(path.path(), serde_json::to_vec(&file).unwrap()).unwrap();
        ready.source = crate::client::watch::entry(&file, "prod").unwrap();
        land(&state, generation, ready).await.unwrap().unwrap();
        manager.use_cloud_session("prod", super::CloudSession::fixture(&file).await);
        let before = manager.connected_cli_target("prod").await.unwrap();
        assert_ne!(
            before.kubeconfig,
            path.path().canonicalize().unwrap().as_os_str()
        );
        let (_, lease) = manager
            .connected_process_target("prod")
            .await
            .unwrap()
            .launch()
            .unwrap();
        let mut closing = Box::pin(manager.shutdown_proxies());
        assert!(futures::poll!(&mut closing).is_pending());
        assert!(manager.connected_cli_target("prod").await.is_err());
        assert!(manager.cli_target("prod").await.is_err());
        drop(lease);
        closing.await;
        assert!(manager.connected_cli_target("prod").await.is_err());
    }

    #[tokio::test]
    async fn a_failed_oidc_preparation_leaves_no_pair_for_a_proxy_to_reuse() {
        let state = AppState::new().unwrap();
        let config = oidc_valid_for("reader", "first", 50);
        let _file = load_config(&state, &config).await;
        let entry = crate::client::watch::entry(&config, "prod").unwrap();
        assert!(crate::client::watch::oidc(&config, "prod").is_some());
        let Err(failure) = super::connect_direct(
            &state,
            "prod",
            config,
            None,
            crate::auth::AuthMode::Silent,
            entry,
        )
        .await
        else {
            panic!("no refresh provider")
        };
        assert!(matches!(
            super::proxy_target(&state, "prod", "kubectl", None, entry, failure.oidc).await,
            Err(Error::NotConnected(_))
        ));
        assert!(failure.oidc.is_none());
    }

    /// The credentials on disk may change while this attempt waits to publish its client.
    #[tokio::test]
    async fn a_login_checks_the_identity_only_after_it_can_install_the_client() {
        let state = AppState::new().unwrap();
        let generation = begin(&state, "prod");
        let (mut ready, file) = reached(&state, "prod").await;
        let original = oidc_entry("reader", "first");
        std::fs::write(file.path(), serde_json::to_vec(&original).unwrap()).unwrap();
        let mut loaded = state.client_manager.selection().await;
        loaded.recheck().unwrap();
        let (_, source) = loaded.for_attempt("prod", generation).unwrap();
        ready.source = source;
        ready.oidc = crate::client::watch::oidc(&original, "prod");
        let external = oidc_entry("writer", "other");
        std::fs::write(file.path(), serde_json::to_vec(&external).unwrap()).unwrap();
        assert!(
            super::land_with_settings(&state, generation, ready, &mut loaded, None)
                .unwrap()
                .is_none()
        );
        assert!(state.client_manager.get_client("prod").is_none());
    }

    /// The watcher ignores token changes, but a different login in the file
    /// must never become the identity of this client's next command.
    #[tokio::test]
    async fn an_external_oidc_login_blocks_commands_and_silent_renewal_until_reconnect() {
        let state = AppState::new().unwrap();
        let manager = &state.client_manager;
        let generation = begin(&state, "prod");
        let (mut ready, file) = reached(&state, "prod").await;
        let original = oidc_entry("reader", "first");
        let write = |config: &kube::config::Kubeconfig| {
            std::fs::write(file.path(), serde_json::to_vec(config).unwrap()).unwrap();
        };
        write(&original);
        manager
            .load_kubeconfig_from_path(file.path().into())
            .await
            .unwrap();
        let (config, source) = super::starting(&state, "prod", generation).await.unwrap();
        let prepared = crate::auth::prepare_kubeconfig_for_context(
            &state,
            config,
            "prod",
            crate::auth::AuthMode::Silent,
        )
        .await
        .unwrap();
        ready.source = source;
        ready.oidc = prepared.oidc;
        ready.client = K8sClientManager::prepared_client("prod", prepared.kubeconfig)
            .await
            .unwrap();
        ready.deadline = Some(crate::client::CredentialDeadline {
            at: prepared.expires_at.unwrap(),
            entry: source,
        });
        land(&state, generation, ready).await.unwrap().unwrap();
        manager.connected_cli_target("prod").await.unwrap();
        manager.connected_process_target("prod").await.unwrap();
        let mut refresh_only = original.clone();
        let provider = refresh_only.auth_infos[0]
            .auth_info
            .as_mut()
            .unwrap()
            .auth_provider
            .as_mut()
            .unwrap();
        provider
            .config
            .insert("refresh-token".to_owned(), "other".to_owned());
        for next in [oidc_entry("another", "second"), refresh_only] {
            write(&next);
            assert!(matches!(
                manager.connected_cli_target("prod").await,
                Err(Error::NotConnected(_))
            ));
            assert!(matches!(
                manager.connected_process_target("prod").await,
                Err(Error::NotConnected(_))
            ));
            assert!(matches!(
                manager.renewal_config("prod").await,
                Err(Error::NotConnected(_))
            ));
        }
        write(&original);
        manager.connected_cli_target("prod").await.unwrap();
        manager.renewal_config("prod").await.unwrap();
    }

    /// Reconnecting while a provider is answering must not transfer the old approval.
    #[tokio::test]
    async fn an_oidc_rotation_cannot_endorse_a_replacement_client() {
        let state = AppState::new().unwrap();
        let manager = &state.client_manager;
        let (ready, file) = reached(&state, "prod").await;
        let original = oidc_entry("reader", "first");
        std::fs::write(file.path(), serde_json::to_vec(&original).unwrap()).unwrap();
        let mut loaded = manager.selection().await;
        loaded.recheck().unwrap();
        let source = Some(crate::client::watch::entry(&original, "prod").unwrap());
        let identity = crate::client::watch::oidc(&original, "prod");
        let install = |client| {
            manager.install_from(
                "prod",
                client,
                None,
                source,
                loaded.bind_oidc("prod", identity),
                None,
            );
        };
        install(ready.client.clone());
        let sessions = manager.oidc_sessions(&loaded, "prod");
        assert_eq!(sessions.len(), 1);
        install(std::sync::Arc::new((*ready.client).clone()));
        let updated = oidc_entry("reader", "next");
        let rotated = crate::client::watch::oidc(&updated, "prod").unwrap();
        std::fs::write(file.path(), serde_json::to_vec(&updated).unwrap()).unwrap();
        manager.accept_oidc_rotation(&loaded, "prod", &sessions, rotated);
        drop(loaded);
        assert!(matches!(
            manager.connected_cli_target("prod").await,
            Err(Error::NotConnected(_))
        ));
    }

    /// A write while a previous connect holds the lifecycle lock may restore the live entry.
    #[tokio::test]
    async fn a_notice_rechecks_the_file_in_the_same_critical_section_as_teardown() {
        let state = AppState::new().unwrap();
        let generation = begin(&state, "prod");
        let (ready, file) = reached(&state, "prod").await;
        let old = ready.client.clone();
        land(&state, generation, ready).await.unwrap().unwrap();
        let original = std::fs::read(file.path()).unwrap();
        let mut other = kubeconfig("prod");
        other.clusters[0].cluster.as_mut().unwrap().server = Some("https://other.invalid".into());
        std::fs::write(file.path(), serde_json::to_vec(&other).unwrap()).unwrap();
        let mut loaded = state.client_manager.selection().await;
        loaded.recheck().unwrap();
        std::fs::write(file.path(), original).unwrap();
        let released = super::release_changed(&state, &mut loaded, vec!["prod".into()]).unwrap();
        assert!(released.is_empty());
        assert!(state.client_manager.still_holds("prod", &old));
    }

    /// Only browser credentials are intentionally different from what is on disk.
    #[tokio::test]
    async fn a_spent_token_restored_to_the_file_cannot_pass_as_a_browser_login() {
        for browser in [true, false] {
            let state = AppState::new().unwrap();
            let generation = begin(&state, "prod");
            let (mut ready, file) = reached(&state, "prod").await;
            let original = oidc_entry("reader", "first");
            std::fs::write(file.path(), serde_json::to_vec(&original).unwrap()).unwrap();
            state
                .client_manager
                .load_kubeconfig_from_path(file.path().into())
                .await
                .unwrap();
            let (_, entry) = super::starting(&state, "prod", generation).await.unwrap();
            ready.source = entry;
            ready.browser_oidc = browser;
            ready.oidc = crate::client::watch::oidc(&oidc_entry("reader", "second"), "prod");
            assert_eq!(
                land(&state, generation, ready).await.unwrap().is_some(),
                browser
            );
            assert_eq!(state.client_manager.get_client("prod").is_some(), browser);
        }
    }

    /// An external login after the probe cannot be reported as a second connection attempt.
    #[tokio::test]
    async fn a_new_login_after_the_probe_reports_a_changed_file_and_keeps_the_probe_result() {
        use crate::client::served::{test_server::reconnectable, ServedIndex};
        crate::tls::provider();
        let file = tempfile::NamedTempFile::new().unwrap();
        let output = file.path().to_owned();
        let (state, _hits, reachable) = reconnectable(ServedIndex::default(), move |path, _| {
            if path != "/version" {
                return (404, "{}".to_string());
            }
            let text = std::fs::read_to_string(&output).unwrap();
            std::fs::write(&output, text.replace("first-refresh", "external-refresh")).unwrap();
            (200, r#"{"major":"1","minor":"31","gitVersion":"v1.31.0","gitCommit":"","gitTreeState":"","buildDate":"","goVersion":"","compiler":"","platform":"linux/amd64"}"#.into())
        }).await;
        let mut config = oidc_entry("reader", "first-refresh");
        config.clusters[0]
            .cluster
            .clone_from(&reachable.clusters[0].cluster);
        std::fs::write(file.path(), serde_json::to_vec(&config).unwrap()).unwrap();
        let manager = &state.client_manager;
        manager
            .load_kubeconfig_from_path(file.path().into())
            .await
            .unwrap();
        let generation = begin(&state, "prod");
        let result = super::attempt(&state, "prod", generation, None).await;
        assert!(matches!(
            manager.attempt_for("prod").unwrap().direct,
            crate::client::PathOutcome::Ok
        ));
        assert!(manager.get_client("prod").is_none());
        assert!(matches!(result, Err(Error::Config(_))));
    }

    /// The file and the client must still disagree where the disconnect actually happens.
    #[tokio::test]
    async fn a_delayed_notice_releases_only_a_session_still_bound_to_another_cluster() {
        let state = AppState::new().unwrap();
        let generation = begin(&state, "prod");
        let (ready, file) = reached(&state, "prod").await;
        let old = ready.client.clone();
        land(&state, generation, ready).await.unwrap().unwrap();
        let manager = &state.client_manager;
        let original = kubeconfig("prod");
        let mut next = original.clone();
        next.clusters[0].cluster.as_mut().unwrap().server = Some("http://127.0.0.1:41006".into());
        let write = |config: &kube::config::Kubeconfig| {
            std::fs::write(file.path(), serde_json::to_vec(config).unwrap()).unwrap();
        };
        let notice = async || {
            super::stale_sessions(&state, vec!["prod".into()])
                .await
                .map(|reply| reply.stale)
        };
        write(&next);
        manager
            .load_kubeconfig_from_path(file.path().into())
            .await
            .unwrap();
        write(&original);
        assert!(
            notice().await.unwrap().is_empty(),
            "the file now names A again"
        );
        assert!(manager.still_holds("prod", &old));
        write(&next);
        assert_eq!(notice().await.unwrap(), ["prod"]);
        assert!(manager.get_client("prod").is_none());
        assert!(state.sessions.get("prod").is_none());
        assert!(state.get_current_context().is_none());
    }

    /// The browser login for B can start before the notice about A turning into B arrives.
    #[tokio::test]
    async fn a_file_notice_spares_only_an_attempt_or_session_already_using_the_current_entry() {
        let state = AppState::new().unwrap();
        let generation = begin(&state, "prod");
        let (ready, file) = reached(&state, "prod").await;
        let notice = async || {
            super::stale_sessions(&state, vec!["prod".into()])
                .await
                .map(|reply| reply.stale)
        };
        super::starting(&state, "prod", generation).await.unwrap();
        assert!(notice().await.unwrap().is_empty());
        let load = |endpoint: &str| {
            let mut next = kubeconfig("prod");
            next.clusters[0].cluster.as_mut().unwrap().server = Some(endpoint.to_owned());
            std::fs::write(file.path(), serde_json::to_vec(&next).unwrap()).unwrap();
            state
                .client_manager
                .load_kubeconfig_from_path(file.path().into())
        };
        load("http://127.0.0.1:41006").await.unwrap();
        assert_eq!(notice().await.unwrap(), ["prod"]);
        assert!(super::starting(&state, "prod", generation).await.is_err());
        let newer = begin(&state, "prod");
        super::starting(&state, "prod", newer).await.unwrap();
        assert!(notice().await.unwrap().is_empty());
        assert!(super::starting(&state, "prod", generation).await.is_err());
        assert!(notice().await.unwrap().is_empty());
        let (fresh, _file) = reached(&state, "prod").await;
        assert!(land(&state, generation, ready).await.unwrap().is_none());
        let latest = begin(&state, "prod");
        super::starting(&state, "prod", latest).await.unwrap();
        assert!(land(&state, latest, fresh).await.unwrap().is_some());
        assert!(notice().await.unwrap().is_empty());
        load("http://127.0.0.1:41007").await.unwrap();
        assert_eq!(notice().await.unwrap(), ["prod"]);
    }

    /// A freshly issued token can be shorter than the threshold for trying a refresh.
    #[tokio::test]
    async fn a_child_snapshot_accepts_a_short_lived_oidc_pair_only_while_current() {
        use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
        let state = AppState::new().unwrap();
        let mut config = oidc_entry("reader", "first");
        let path = tempfile::NamedTempFile::new().unwrap();
        let exp = chrono::Utc::now().timestamp() + 50;
        let token = |exp| {
            let header = URL_SAFE_NO_PAD.encode(br#"{"alg":"RS256"}"#);
            let claims = URL_SAFE_NO_PAD.encode(format!(r#"{{"exp":{exp}}}"#));
            format!("{header}.{claims}.fixture")
        };
        let update = |file: &mut kube::config::Kubeconfig, key: &str, value: String| {
            let auth = file.auth_infos[0].auth_info.as_mut().unwrap();
            auth.auth_provider
                .as_mut()
                .unwrap()
                .config
                .insert(key.into(), value);
            std::fs::write(path.path(), serde_json::to_vec(file).unwrap()).unwrap();
        };
        assert!(!crate::auth::oidc_token_usable(&token(exp)));
        update(&mut config, "id-token", token(exp));
        state
            .client_manager
            .load_kubeconfig_from_path(path.path().into())
            .await
            .unwrap();
        let entry = crate::client::watch::entry(&config, "prod").unwrap();
        let pair = crate::client::watch::oidc(&config, "prod");
        let target = super::proxy_target(&state, "prod", "kubectl", None, entry, pair)
            .await
            .unwrap();
        assert_eq!(target.oidc_expires_at.unwrap().timestamp(), exp);
        update(&mut config, "refresh-token", "replacement".into());
        assert!(
            super::proxy_target(&state, "prod", "kubectl", None, entry, pair)
                .await
                .is_err()
        );
        update(&mut config, "id-token", token(1));
        let expired = crate::client::watch::oidc(&config, "prod");
        assert!(
            super::proxy_target(&state, "prod", "kubectl", None, entry, expired)
                .await
                .is_err()
        );
    }

    /// A valid token can expire between launch and a successful version response.
    #[test]
    fn a_child_snapshot_rechecks_expiry_after_the_proxy_answers() {
        let now = chrono::Utc::now();
        assert!(super::proxy_deadline(Some(now), 1).is_err());
        let fresh = now + chrono::Duration::seconds(50);
        let deadline = super::proxy_deadline(Some(fresh), 2).unwrap().unwrap();
        assert_eq!((deadline.at, deadline.entry), (fresh, 2));
        assert!(super::proxy_deadline(None, 3).unwrap().is_none());
    }

    /// The source can change twice while kubectl starts, leaving the final check unchanged.
    #[tokio::test]
    async fn a_process_snapshot_keeps_the_proxy_on_the_verified_cluster() {
        let state = AppState::new().unwrap();
        let (ready, file) = reached(&state, "prod").await;
        let target = super::proxy_target(&state, "prod", "kubectl", None, ready.source, ready.oidc)
            .await
            .unwrap();
        let path = std::path::PathBuf::from(&target.cli.kubeconfig);
        let mut next = kubeconfig("prod");
        next.clusters[0].cluster.as_mut().unwrap().server = Some("http://127.0.0.1:41002".into());
        let before = std::fs::read(file.path()).unwrap();
        std::fs::write(file.path(), serde_json::to_vec(&next).unwrap()).unwrap();
        let snapshot = kube::config::Kubeconfig::read_from(&path).unwrap();
        std::fs::write(file.path(), before).unwrap();
        assert_eq!(
            snapshot.clusters[0]
                .cluster
                .as_ref()
                .unwrap()
                .server
                .as_deref(),
            Some("http://127.0.0.1:9")
        );
        drop(target);
        assert!(!path.exists());
        assert!(file.path().exists());
    }

    /// The file may change before the fallback or while the direct probe is in flight.
    #[tokio::test]
    async fn a_changed_file_cannot_redirect_a_proxy_or_accept_the_previous_connection() {
        let state = AppState::new().unwrap();
        let generation = begin(&state, "prod");
        let (ready, file) = reached(&state, "prod").await;
        let mut next = kubeconfig("prod");
        next.clusters[0].cluster.as_mut().unwrap().server = Some("http://127.0.0.1:41006".into());
        let next = serde_json::to_vec(&next).unwrap();
        std::fs::write(file.path(), &next).unwrap();
        assert!(matches!(
            super::proxy_target(&state, "prod", "kubectl", None, ready.source, ready.oidc).await,
            Err(Error::NotConnected(_))
        ));
        let (next_ready, file2) = reached(&state, "prod").await;
        std::fs::write(file2.path(), &next).unwrap();
        assert!(land(&state, generation, next_ready)
            .await
            .unwrap()
            .is_none());
        assert!(state.client_manager.get_client("prod").is_none());
    }

    #[tokio::test]
    async fn a_delayed_connect_cannot_land_over_a_different_kubeconfig_entry() {
        let state = AppState::new().unwrap();
        let generation = begin(&state, "prod");
        let (ready, _config) = reached(&state, "prod").await;
        let mut next = kubeconfig("prod");
        next.clusters[0].cluster.as_mut().unwrap().server = Some("http://127.0.0.1:41006".into());
        let _file = load_config(&state, &next).await;
        assert!(land(&state, generation, ready).await.unwrap().is_none());
        assert!(state.client_manager.get_client("prod").is_none());
    }

    /// Reading another cluster under the same name must not let a silent renewal inherit the old journal.
    #[tokio::test]
    async fn a_renewal_refuses_a_different_cluster_after_settings_already_reread_the_name() {
        crate::tls::provider();
        let state = AppState::new().unwrap();
        let file = tempfile::NamedTempFile::new().unwrap();
        let original = kubeconfig("prod");
        let load = async |config: &kube::config::Kubeconfig| {
            std::fs::write(file.path(), serde_json::to_vec(config).unwrap()).unwrap();
            state
                .client_manager
                .load_kubeconfig_from_path(file.path().into())
                .await
                .unwrap();
        };
        load(&original).await;
        let generation = begin(&state, "prod");
        let (mut ready, _config) = reached(&state, "prod").await;
        ready.deadline = Some(crate::client::CredentialDeadline {
            at: chrono::Utc::now() + chrono::Duration::minutes(2),
            entry: crate::client::watch::entry(&original, "prod").unwrap(),
        });
        land(&state, generation, ready).await.unwrap().unwrap();
        state.client_manager.renewal_config("prod").await.unwrap();
        let mut other = original.clone();
        other.clusters[0].cluster.as_mut().unwrap().server = Some("https://127.0.0.1:41003".into());
        load(&other).await;
        assert!(state.client_manager.renewal_config("prod").await.is_err());
        load(&original).await;
        state.client_manager.renewal_config("prod").await.unwrap();
        state.client_manager.disconnect("prod");
        assert!(state.client_manager.credential_deadline("prod").is_none());
    }

    /// Two attempts can point at exactly the same context and still open two browsers.
    #[test]
    fn a_cloud_login_from_an_older_attempt_cannot_start_after_returning_to_the_same_name() {
        let state = AppState::new().unwrap();
        let old = begin(&state, "prod");
        let new = begin(&state, "prod");
        for flow in ["exec", "oidc", "cloud"] {
            assert!(state.create_auth_session("prod", flow, Some(old)).is_none());
            assert!(state.create_auth_session("prod", flow, Some(new)).is_some());
        }
    }

    /// The browser can be done while the plugin or the cluster still holds up /version.
    #[tokio::test]
    async fn a_cloud_login_rechecks_the_chosen_profile_when_the_cluster_finally_answers() {
        let state = AppState::new().unwrap();
        let generation = begin(&state, "prod");
        let mut file = kubeconfig("prod");
        file.auth_infos[0].auth_info.as_mut().unwrap().exec = Some(kube::config::ExecConfig {
            command: Some("gke-gcloud-auth-plugin".into()),
            ..Default::default()
        });
        let session = super::CloudSession::fixture(&file).await;
        let (mut late, config) = reached(&state, "prod").await;
        let source = crate::client::watch::entry(&file, "prod").unwrap();
        late.source = source;
        std::fs::write(config.path(), serde_json::to_vec(&file).unwrap()).unwrap();
        late.profile = Some(session);
        let mut updated = crate::config::AppConfig::default();
        updated.cloud.context_bindings.insert(
            "prod".into(),
            crate::config::ContextBinding {
                gcp_profile: Some("other".into()),
                ..Default::default()
            },
        );
        let mut loaded = state.client_manager.loaded().await;
        assert!(
            super::land_with_settings(&state, generation, late, &mut loaded, Some(&updated))
                .unwrap()
                .is_none()
        );
        assert!(live(&state).is_empty());
        let (mut same, _config) = reached(&state, "prod").await;
        same.source = source;
        same.profile = Some(super::CloudSession::fixture(&file).await);
        assert!(super::land_with_settings(
            &state,
            generation,
            same,
            &mut loaded,
            Some(&crate::config::AppConfig::default())
        )
        .unwrap()
        .is_some());
    }

    /// A browser can finish before disconnect, while the API probe finishes after.
    #[tokio::test]
    async fn a_cloud_login_cannot_land_after_the_context_was_disconnected() {
        let state = AppState::new().expect("state");
        let generation = begin(&state, "prod");
        let (late, _config) = reached(&state, "prod").await;
        {
            let _guard = state.cluster_lifecycle.lock();
            super::teardown(&state, "prod");
        }
        assert!(land(&state, generation, late).await.unwrap().is_none());
        assert_eq!(current(&state), None);
        assert!(live(&state).is_empty());
    }

    /// The timeline read `kube-system` through a client, and the context was
    /// reconnected to another cluster under the name before the answer came:
    /// written down, the old cluster's uid wiped the new one's history.
    /// Fails if a client the context no longer holds still counts as its own.
    #[tokio::test]
    async fn a_client_replaced_by_a_reconnect_is_no_longer_the_contexts() {
        let state = AppState::new().expect("state");
        hold(&state, "prod").await;
        let taken = state.client_of("prod").expect("client");
        assert!(state.still_holds("prod", &taken));
        hold(&state, "prod").await;
        assert!(!state.still_holds("prod", &taken));
        assert!(!state.still_holds("staging", &taken));
        let now = state.client_of("prod").expect("client");
        assert!(state.still_holds("prod", &now));
    }

    /// The timeline read `kube-system` through a client; a reconnect put
    /// another cluster behind the name and its own follow recorded it; then
    /// the first answer was applied and wiped the new cluster's history.
    /// Fails if an answer read through a replaced client names the cluster.
    #[tokio::test]
    async fn an_identity_read_through_a_replaced_client_names_nothing() {
        let state = AppState::new().expect("state");
        let context = "rubick-test-identify-after-a-reconnect";
        hold(&state, context).await;
        let old = state.client_of(context).expect("client");
        let cluster = state.timeline.cluster(context);
        cluster.seen_cluster("uid-b".into());
        hold(&state, context).await;
        let read = Ok(k8s_openapi::api::core::v1::Namespace {
            metadata: kube::api::ObjectMeta {
                uid: Some("uid-a".into()),
                ..Default::default()
            },
            ..Default::default()
        });
        let applied = crate::commands::timeline::identify(&state, context, &old, &cluster, read);
        assert_eq!(applied, None);
        assert!(
            !cluster.seen_cluster("uid-b".into()),
            "the new cluster's history was wiped"
        );
    }

    /// A reader that subscribed with a client taken before a reconnect began
    /// builds the context's feeds in the gap; the landed client takes them
    /// over. Fails if those feeds keep the old client, or another cluster
    /// put behind the name, for the whole connection.
    #[tokio::test]
    async fn feeds_built_while_a_connect_is_out_move_to_the_client_it_lands() {
        let state = AppState::new().expect("state");
        hold(&state, "prod").await;
        let taken = (*state.client_of("prod").expect("client")).clone();
        let generation = begin(&state, "prod");
        let _late = state
            .feeds
            .joined("prod", taken, &crate::audit::feed_ask(None));
        let before = state.feeds.context("prod").expect("feeds").newest().id();

        assert!(land(&state, generation, reached(&state, "prod").await.0)
            .await
            .unwrap()
            .is_some());

        let after = state.feeds.context("prod").expect("feeds").newest().id();
        assert!(after > before, "the feeds kept the client taken before");
    }

    /// The thesis on a switch: the previous cluster stays alive for the way
    /// back, and every read goes through the current context. Fails if a
    /// connect leaves the window pointing at the cluster it is leaving,
    /// which would answer the new cluster's reads with the old one's objects.
    #[tokio::test]
    async fn a_cluster_kept_for_the_way_back_answers_nothing_for_the_one_being_connected() {
        let state = AppState::new().expect("state");
        hold(&state, "staging").await;

        begin(&state, "prod-eu");

        assert!(matches!(
            state.current_client(),
            Err(Error::NotConnected(context)) if context == "prod-eu"
        ));
        assert_eq!(live(&state), vec!["staging".to_string()]);
    }

    /// Focus returns the original drain target. A new login must never inherit it.
    #[tokio::test]
    async fn a_drain_can_follow_focus_but_not_a_replacement_with_the_same_name() {
        let state = AppState::new().unwrap();
        let mut last = None;
        for _ in 0..2 {
            let generation = begin(&state, "prod");
            let (ready, _path) = reached(&state, "prod").await;
            let connected = land(&state, generation, ready).await.unwrap().unwrap();
            let key = connected.session_id.expect("connected session");
            assert_ne!(last.as_ref(), Some(&key));
            let focused = focus(&state, Some("prod")).unwrap();
            assert_eq!(focused.session_id.as_ref(), Some(&key));
            assert_eq!(state.sessions.get("prod").unwrap().id, key);
            last = Some(key);
        }
    }

    /// Going back after a failed switch is the session already held, not a
    /// new connect. Fails if focus reconnects, or answers without making the
    /// held cluster the one every read goes to.
    #[tokio::test]
    async fn focusing_a_held_cluster_makes_it_current_without_connecting() {
        let state = AppState::new().expect("state");
        hold(&state, "staging").await;
        begin(&state, "prod-eu");

        let back = focus(&state, Some("staging")).expect("held");

        assert_eq!(back.context, "staging");
        assert_eq!(current(&state).as_deref(), Some("staging"));
        assert!(state.current_client().is_ok());
    }

    /// Last action wins: a connect still in flight when the reader went back
    /// must not land over them. Fails if focus leaves the generation alone.
    #[tokio::test]
    async fn a_focus_supersedes_the_connect_in_flight() {
        let state = AppState::new().expect("state");
        hold(&state, "staging").await;
        let generation = begin(&state, "prod-eu");

        focus(&state, Some("staging"));

        assert!(land(&state, generation, reached(&state, "prod-eu").await.0)
            .await
            .unwrap()
            .is_none());
        assert_eq!(current(&state).as_deref(), Some("staging"));
        assert!(!state.sessions.contains_key("prod-eu"));
        assert!(state.client_manager.get_client("prod-eu").is_none());
    }

    /// A disconnect issued mid-switch is the last word too. Fails if the
    /// abandoned connect can still land a session nothing on screen uses.
    #[tokio::test]
    async fn focusing_nothing_leaves_no_cluster_current_and_no_connect_to_land() {
        let state = AppState::new().expect("state");
        let generation = begin(&state, "prod-eu");

        assert!(focus(&state, None).is_none());

        assert!(land(&state, generation, reached(&state, "prod-eu").await.0)
            .await
            .unwrap()
            .is_none());
        assert_eq!(current(&state), None);
    }

    /// Cancel on a connect whose `/version` hangs, then the same cluster
    /// opened again: the second attempt lands, and half a minute later the
    /// first comes back. Fails if the returning attempt takes the newer
    /// session's client or session with it, or lays its own over them:
    /// every read then answers "not connected" under a bar saying connected.
    #[tokio::test]
    async fn an_abandoned_attempt_that_returns_late_leaves_the_newer_session_alone() {
        use crate::client::served::{test_server::reconnectable, ServedIndex};
        use std::sync::Arc;
        crate::tls::provider();
        let version = r#"{"major":"1","minor":"31","gitVersion":"v1.31.0","gitCommit":"","gitTreeState":"","buildDate":"","goVersion":"","compiler":"","platform":"linux/amd64"}"#;
        let (state, _hits, reachable) =
            reconnectable(ServedIndex::default(), move |path, _| match path {
                "/version" => (200, version.to_string()),
                _ => (404, "{}".to_string()),
            })
            .await;
        state.client_manager.disconnect("fake");
        let mut unreachable = reachable.clone();
        unreachable.clusters[0]
            .cluster
            .as_mut()
            .expect("cluster")
            .server = Some("http://127.0.0.1:1".to_string());
        let dir = tempfile::tempdir().expect("dir");
        let the_cluster_is = async |name: &str, kubeconfig: &kube::config::Kubeconfig| {
            let path = dir.path().join(name);
            std::fs::write(&path, serde_yaml::to_string(kubeconfig).expect("yaml"))
                .expect("written");
            state
                .client_manager
                .load_kubeconfig_from_path(path)
                .await
                .expect("loaded");
        };

        let abandoned = begin(&state, "fake");
        let newer = begin(&state, "fake");
        the_cluster_is("reachable", &reachable).await;
        super::attempt(&state, "fake", newer, None)
            .await
            .expect("lands");
        let held = state.client_manager.get_client("fake").expect("connected");

        // The abandoned attempt comes back refused, and again answered.
        for (returns, kubeconfig) in [("refused", &unreachable), ("answered", &reachable)] {
            the_cluster_is(returns, kubeconfig).await;
            assert!(
                super::attempt(&state, "fake", abandoned, None)
                    .await
                    .is_err(),
                "{returns}: it is not the latest attempt"
            );
            let now = state.client_manager.get_client("fake");
            assert!(
                now.is_some_and(|now| Arc::ptr_eq(&now, &held)),
                "{returns}: the newer session's client"
            );
            assert!(state.sessions.contains_key("fake"), "{returns}");
            assert!(state.current_client().is_ok(), "{returns}");
            let filed = state.client_manager.attempt_for("fake").expect("filed");
            assert!(
                matches!(filed.direct, crate::client::PathOutcome::Ok),
                "{returns}: the last attempt at the context is the one that landed"
            );
        }
    }

    /// A connect abandoned in the tick it began: its disconnect ran before
    /// the attempt had a sign-in to cancel, and the sign-in's terminal or
    /// browser tab opened later, over whichever cluster the window was on.
    /// Fails if a sign-in somebody would be shown starts for a cluster the
    /// window was taken off, or a background renewal is refused with it.
    #[tokio::test]
    async fn a_sign_in_does_not_start_for_a_cluster_the_window_was_taken_off() {
        let state = AppState::new().expect("state");
        begin(&state, "prod");
        {
            let _lifecycle = state.cluster_lifecycle.lock();
            super::teardown(&state, "prod");
        }
        assert!(state.create_auth_session("prod", "exec", Some(0)).is_none());
        assert!(state.auth_sessions.is_empty());

        begin(&state, "prod");
        let latest = begin(&state, "staging");
        assert!(
            state
                .create_auth_session("prod", "oidc", Some(latest))
                .is_none(),
            "another connect took the window"
        );
        assert!(state
            .create_auth_session("staging", "oidc", Some(latest))
            .is_some());
        assert!(
            state.create_auth_session("prod", "exec", None).is_some(),
            "a renewal is shown to nobody"
        );
    }

    /// A context the window holds no session for is not brought back: the
    /// caller connects. Fails if a bare client, or nothing, counts as held.
    #[tokio::test]
    async fn focusing_a_cluster_the_window_does_not_hold_answers_nothing() {
        let state = AppState::new().expect("state");
        dial(&state, "orphan").await;

        assert!(focus(&state, Some("orphan")).is_none());
        assert!(focus(&state, Some("never")).is_none());
        assert!(matches!(
            state.current_client(),
            Err(Error::NotConnected(context)) if context == "never"
        ));
    }

    /// "Sign in again" can come back as somebody the metrics API answers.
    /// Fails if a connect leaves the refusal the last credentials got
    /// answering for the new ones.
    #[tokio::test]
    async fn a_connect_forgets_what_the_last_credentials_were_refused() {
        use crate::metrics::{MetricsStatus, MetricsStatusKind};
        let state = AppState::new().expect("state");
        hold(&state, "staging").await;
        let at = std::time::Instant::now();
        let refused = MetricsStatus {
            status: MetricsStatusKind::Forbidden,
            message: None,
        };
        state
            .metrics_unserved
            .record("staging", "nodes", &refused, at);

        begin(&state, "staging");

        assert!(state
            .metrics_unserved
            .standing("staging", "nodes", at)
            .is_none());
    }

    /// Pinning another kubeconfig file while connected. Fails if anything
    /// made from the old files outlives them: a session whose client is
    /// gone, a renewal still scheduled, a connect that lands afterwards, or
    /// a metrics answer filed under a name that is now another cluster.
    #[tokio::test]
    async fn changing_the_kubeconfig_files_lets_go_of_every_session_whole() {
        use crate::metrics::{MetricsStatus, MetricsStatusKind};
        let state = AppState::new().expect("state");
        hold(&state, "staging").await;
        hold(&state, "prod-eu").await;
        let in_flight = begin(&state, "tab-two");
        let at = std::time::Instant::now();
        let absent = MetricsStatus {
            status: MetricsStatusKind::NotInstalled,
            message: None,
        };
        state
            .metrics_unserved
            .record("staging", "nodes", &absent, at);
        let (_session, mut cancelled) = state
            .create_auth_session("tab-two", "oidc", Some(in_flight))
            .expect("the window points at it");

        super::teardown_all(&state);

        assert!(live(&state).is_empty());
        assert!(state.sessions.is_empty(), "no session without a client");
        assert!(state.client_manager.connected_contexts().is_empty());
        assert_eq!(current(&state), None);
        assert!(cancelled.try_recv().is_ok(), "its sign-in is cancelled");
        assert!(land(&state, in_flight, reached(&state, "tab-two").await.0)
            .await
            .unwrap()
            .is_none());
        assert!(state
            .metrics_unserved
            .standing("staging", "nodes", at)
            .is_none());
    }

    /// The disconnect that follows a switch. Fails if a cluster another tab
    /// still shows is let go of, if the current one is, or if one nothing
    /// uses is kept.
    #[tokio::test]
    async fn releasing_disconnects_every_cluster_not_kept_and_never_the_current_one() {
        let state = AppState::new().expect("state");
        hold(&state, "staging").await;
        hold(&state, "tab-two").await;
        hold(&state, "prod-eu").await;

        let left = release(&state, &["tab-two".to_string()]);

        assert_eq!(left, vec!["prod-eu".to_string(), "tab-two".to_string()]);
        assert!(state.client_manager.get_client("staging").is_none());
        assert!(!state.sessions.contains_key("staging"));
        assert_eq!(current(&state).as_deref(), Some("prod-eu"));
    }
}

#[cfg(test)]
mod failure_tests {
    use super::probe;
    use crate::client::{ConnectFailure, ConnectionPath};
    use crate::error::{AuthError, Error};

    /// Dana's dead cluster read "Connection error: Connection error: ...":
    /// `probe` wrapped an `Error::Connection` in another. Fails if the
    /// prefix comes back twice, or if the refusal loses the cause that names it.
    #[tokio::test]
    async fn a_refused_connection_is_said_once_and_named() {
        crate::tls::provider();
        let kubeconfig = kube::config::Kubeconfig::from_yaml(
            "apiVersion: v1\nkind: Config\ncurrent-context: dead\n\
             clusters: [{name: dead, cluster: {server: 'http://127.0.0.1:1'}}]\n\
             users: [{name: dead, user: {}}]\n\
             contexts: [{name: dead, context: {cluster: dead, user: dead}}]\n",
        )
        .expect("kubeconfig");
        let client = crate::client::K8sClientManager::prepared_client("dead", kubeconfig)
            .await
            .expect("client");

        let error = probe("dead", &client, None, ConnectionPath::Direct)
            .await
            .expect_err("nothing listens");
        let said = error.to_string();

        assert_eq!(said.matches("Connection error:").count(), 1, "{said}");
        assert_eq!(
            ConnectFailure::of(&error),
            ConnectFailure::Refused,
            "{said}"
        );
    }

    /// Each kind the front door has a line for, from what the client says.
    /// Fails if a kind starts reading as another, or as unknown.
    #[test]
    fn a_failure_is_filed_under_the_kind_a_reader_can_act_on() {
        let connection = |said: &str| ConnectFailure::of(&Error::Connection(said.into()));
        assert_eq!(
            connection("Failed to get server version: ServiceError: client error (Connect): dns error: failed to lookup address information: Name or service not known"),
            ConnectFailure::Dns
        );
        assert_eq!(
            connection("Failed to get server version: ServiceError: client error (Connect): tcp connect error: Connection timed out (os error 110)"),
            ConnectFailure::Timeout
        );
        assert_eq!(
            connection("Failed to get server version: ServiceError: client error (Connect): invalid peer certificate: UnknownIssuer"),
            ConnectFailure::Tls
        );
        assert_eq!(
            connection("Failed to get server version: ApiError: Unauthorized (code: 401)"),
            ConnectFailure::Credentials
        );
        assert_eq!(
            ConnectFailure::of(&Error::Auth(AuthError::Kubeconfig(
                "exec plugin gke-gcloud-auth-plugin exited with 1".into()
            ))),
            ConnectFailure::SignIn
        );
        assert_eq!(
            ConnectFailure::of(&Error::Timeout("2 minutes".into())),
            ConnectFailure::Timeout
        );
        assert_eq!(
            connection("Failed to get server version: ServiceError: client error (Connect)"),
            ConnectFailure::Unknown
        );
    }
}

#[cfg(test)]
mod tests {
    use super::pinned_files;

    fn kubeconfig_candidates(
        overrides: Vec<std::path::PathBuf>,
        env: Option<&str>,
    ) -> crate::error::Result<Vec<super::KubeconfigCandidate>> {
        super::candidates_of(
            &crate::client::Lookup::new(overrides, env.map(Into::into)),
            &std::collections::HashMap::new(),
        )
    }

    /// Copying a command to a shell with a different default must keep the selection.
    #[test]
    fn a_cloud_login_keeps_the_selected_profile_in_copied_commands() {
        let target = crate::client::CliTarget {
            source: 0,
            context: "prod".into(),
            kubeconfig: "/work/prod".into(),
            aws_profile: Some("team".into()),
            google_account: None,
            azure_tenant: None,
        };
        let copied = super::CliKubeconfig::try_from(target).unwrap();
        assert_eq!(
            serde_json::to_value(copied).unwrap(),
            serde_json::json!({
                "files": "/work/prod", "awsProfile": "team", "googleAccount": null, "azureTenant": null
            })
        );
    }

    fn file(dir: &std::path::Path) -> std::path::PathBuf {
        let path = dir.join("work");
        std::fs::write(
            &path,
            "apiVersion: v1\nkind: Config\ncontexts:\n- name: team\n  context: {cluster: shop}\n",
        )
        .unwrap();
        path
    }

    /// An unused environment variable cannot prevent adding to an explicit selection.
    #[cfg(unix)]
    #[tokio::test]
    async fn a_pinned_file_is_read_even_if_the_env_cannot_be_displayed() {
        use std::os::unix::ffi::OsStringExt;

        let dir = tempfile::tempdir().unwrap();
        let _env =
            crate::client::tests::KubeconfigEnv::set(std::ffi::OsString::from_vec(vec![0xff]))
                .await;
        let source = super::source_of(vec![file(dir.path())]).unwrap();
        assert_eq!(source.candidates[0].origin, "override");
        assert_eq!(source.counts.unwrap().contexts, 1);
    }

    /// Tilde expansion must not turn a second path separator into an absolute root.
    #[test]
    fn only_a_complete_home_component_selects_the_home_directory() {
        let spelling = if cfg!(windows) { r"~\." } else { "~//." };
        let files = crate::client::Lookup::new(vec![spelling.into()], None);
        let home = dirs::home_dir().unwrap().canonicalize().unwrap();
        assert_eq!(files.files[0].target().unwrap(), Some(&home));
    }

    /// When the first env file disappears, the surviving file must still name its contexts.
    #[tokio::test]
    async fn one_remaining_env_file_owns_the_contexts_it_supplies() {
        let dir = tempfile::tempdir().unwrap();
        let paths = std::env::join_paths([dir.path().join("gone"), file(dir.path())]).unwrap();
        let _env = crate::client::tests::KubeconfigEnv::set(paths).await;
        let source = super::source_of(vec![]).unwrap();
        assert_eq!(source.counts.unwrap().contexts, 1);
        assert_eq!(source.candidates[0].exists, Some(false));
        assert!(source.candidates[0].contexts.is_empty());
        assert_eq!(source.candidates[1].contexts, ["team"]);
    }

    /// A later spelling of the same target must not take the first file's label.
    #[test]
    fn only_the_first_path_to_a_file_claims_its_contexts() {
        let dir = tempfile::tempdir().unwrap();
        let path = file(dir.path());
        let alias = dir.path().join(".").join("work");
        let source = super::source_of(vec![path, alias]).unwrap();
        assert_eq!(source.counts.unwrap().contexts, 1);
        assert_eq!(source.candidates[0].contexts, ["team"]);
        assert!(source.candidates[1].contexts.is_empty());
    }

    /// A loop in one pin must not hide the other paths or mark that pin missing.
    #[cfg(unix)]
    #[test]
    fn a_path_that_cannot_be_checked_keeps_its_place_and_its_own_error() {
        let dir = tempfile::tempdir().unwrap();
        let good = file(dir.path());
        let blocked = dir.path().join("broken \n pin ");
        std::os::unix::fs::symlink(&blocked, &blocked).unwrap();
        let gone = dir.path().join("gone");
        let paths = vec![good, blocked.clone(), gone];
        let source = super::source_of(paths.clone()).unwrap();

        assert!(source.counts.is_none());
        let path = blocked.to_str().unwrap();
        assert!(source.error.as_deref().unwrap().contains(path));
        assert_eq!(source.candidates.len(), paths.len());
        for (candidate, path) in source.candidates.iter().zip(&paths) {
            assert_eq!(candidate.path, path.to_str().unwrap());
            assert_eq!(candidate.origin, "override");
        }
        let files = serde_json::to_value(source.candidates).unwrap();
        assert_eq!(files[0]["exists"], true);
        assert_eq!(files[0].get("error"), Some(&serde_json::Value::Null));
        assert_eq!(files[1].get("exists"), Some(&serde_json::Value::Null));
        assert!(files[1]["error"].as_str().unwrap().contains(path));
        assert_eq!(files[2]["exists"], false);
        assert_eq!(files[2].get("error"), Some(&serde_json::Value::Null));
    }

    /// Add reuses the reported path, so a replacement character can repin the wrong file.
    #[cfg(unix)]
    #[test]
    fn settings_refuses_to_change_a_path_that_cannot_round_trip() {
        use std::os::unix::ffi::OsStringExt;

        let dir = tempfile::tempdir().unwrap();
        let path = dir
            .path()
            .join("gone")
            .join(std::ffi::OsString::from_vec(vec![0xff]));
        assert!(kubeconfig_candidates(vec![path], None).is_err());
    }

    /// A kubeconfig path whose bytes are not UTF-8 is refused, not handed to
    /// a copied command with its bytes replaced, which names another file.
    #[cfg(unix)]
    #[test]
    fn a_kubeconfig_path_that_is_not_text_is_refused_not_mangled() {
        use std::os::unix::ffi::OsStringExt;
        let mangled = std::ffi::OsString::from_vec(b"/tmp/k\xffube.yaml".to_vec());
        assert!(super::as_text(mangled).is_err());
        assert_eq!(
            super::as_text("/tmp/kube.yaml".into()).expect("text"),
            "/tmp/kube.yaml"
        );
    }

    /// Windows quotes a semicolon inside a single path rather than splitting it.
    #[test]
    fn settings_shows_the_file_list_joined_for_the_cli() {
        let first = "east;backup.yaml";
        let paths = std::env::join_paths([first, "west.yaml"]).unwrap();
        let candidates = kubeconfig_candidates(Vec::new(), paths.to_str()).unwrap();
        assert_eq!(candidates.len(), 2);
        assert_eq!(candidates[0].path, first);
        assert_eq!(candidates[1].path, "west.yaml");
    }

    #[test]
    fn env_kubeconfig_lists_every_file_it_would_merge() {
        let candidates = kubeconfig_candidates(
            Vec::new(),
            Some(if cfg!(windows) {
                "a.yaml;b.yaml"
            } else {
                "a.yaml:b.yaml"
            }),
        )
        .unwrap();
        assert_eq!(candidates.len(), 2);
        assert!(candidates.iter().all(|c| c.origin == "env"));
        assert_eq!(candidates[0].path, "a.yaml");
    }

    #[test]
    fn unset_kubeconfig_falls_back_to_the_one_default_path() {
        let candidates = kubeconfig_candidates(Vec::new(), None).unwrap();
        assert_eq!(candidates.len(), 1);
        assert_eq!(candidates[0].origin, "default");
        assert!(candidates[0].path.ends_with("config"));
    }

    #[test]
    fn empty_kubeconfig_is_treated_as_unset() {
        assert_eq!(
            kubeconfig_candidates(Vec::new(), Some("")).unwrap()[0].origin,
            "default"
        );
    }

    /// A pinned file is the only one that would be read, so listing what
    /// `$KUBECONFIG` names beside it would say the app looked somewhere it
    /// did not.
    #[test]
    fn an_override_is_the_only_candidate() {
        let candidates = kubeconfig_candidates(
            vec![std::path::PathBuf::from("/tmp/pinned")],
            Some("a.yaml"),
        )
        .unwrap();
        assert_eq!(candidates.len(), 1);
        assert_eq!(candidates[0].origin, "override");
    }

    /// Add starts from the same home file the loader uses when every env entry is empty.
    #[test]
    fn an_env_list_with_only_separators_still_names_the_default_file() {
        let empty = if cfg!(windows) { ";;" } else { "::" };
        let files = kubeconfig_candidates(Vec::new(), Some(empty)).unwrap();
        assert_eq!(files.len(), 1);
        assert_eq!(files[0].origin, "default");
        assert!(std::path::Path::new(&files[0].path).ends_with(".kube/config"));
    }

    /// Settings must describe the same tilde-expanded path the loader opened.
    #[test]
    fn a_tilde_path_keeps_its_spelling_and_the_contexts_of_its_target() {
        let home = dirs::home_dir().unwrap().canonicalize().unwrap();
        let lookup = crate::client::Lookup::new(vec!["~/.".into()], None);
        let files = super::candidates_of(&lookup, &[(String::from("shop"), home)].into()).unwrap();
        assert_eq!(files[0].path, "~/.");
        assert_eq!(files[0].exists, Some(true));
        assert_eq!(files[0].contexts, ["shop"]);
    }

    /// A file pinned by a build that had never heard of the list is still
    /// read after upgrading. Ignoring the old field would silently unpin
    /// somebody's cluster the first time they ran a newer build.
    #[test]
    fn a_single_pinned_file_survives_the_upgrade() {
        let one = std::path::PathBuf::from("/tmp/pinned");
        assert_eq!(pinned_files(&[], Some(&one)), vec![one]);
    }

    /// And the list wins once there is one, whatever the old field still
    /// holds — it holds the first of them, so honouring it would read that
    /// file twice and the others not at all.
    #[test]
    fn the_list_wins_over_the_field_it_replaced() {
        let first = std::path::PathBuf::from("/tmp/work");
        let second = std::path::PathBuf::from("/tmp/home");
        assert_eq!(
            pinned_files(&[first.clone(), second.clone()], Some(&first)),
            vec![first, second]
        );
    }

    /// Neither set is the default lookup, which is not a path at all.
    #[test]
    fn nothing_pinned_is_an_empty_list() {
        assert!(pinned_files(&[], None).is_empty());
    }

    /// Several pinned files are all read, in the order they were pinned —
    /// which is what decides the merge.
    #[test]
    fn every_pinned_file_is_a_candidate_in_order() {
        let candidates = kubeconfig_candidates(
            vec![
                std::path::PathBuf::from("/tmp/work"),
                std::path::PathBuf::from("/tmp/home"),
            ],
            Some("ignored.yaml"),
        )
        .unwrap();
        assert_eq!(candidates.len(), 2);
        assert_eq!(candidates[0].path, "/tmp/work");
        assert_eq!(candidates[1].path, "/tmp/home");
        assert!(candidates.iter().all(|c| c.origin == "override"));
    }
}
