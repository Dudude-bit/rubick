//! Authentication commands

use crate::auth::cloud_login::{
    plan, selected, still_configured, CloudLoginCheck, CloudLoginOffer, CloudLoginResult,
    CloudLoginTarget,
};
use crate::error::{AuthError, Result};
use crate::state::AppState;
use tauri::State;

/// Only displayable account hints cross the webview boundary.
#[tauri::command]
pub async fn cloud_login_target(
    context: String,
    state: State<'_, AppState>,
) -> Result<Option<CloudLoginOffer>> {
    Ok(plan(&state, &context).await?.map(|p| p.offer()))
}

/// Checking never launches a sign-in or tears down a cluster. When Rubick
/// opened the browser, only the original command can finish the connection.
#[tauri::command]
pub async fn check_cloud_login(
    context: String,
    target: CloudLoginTarget,
    resume_browser: bool,
    state: State<'_, AppState>,
) -> Result<CloudLoginCheck> {
    use CloudLoginCheck::{Changed, Ready};
    if state.get_current_context().as_deref() != Some(&context) {
        return Ok(Changed);
    }
    let generation = state
        .connect_generation
        .load(std::sync::atomic::Ordering::SeqCst);
    let status = match selected(&state, &context, &target).await {
        Ok(login) => login.check().await,
        Err(status) => status,
    };
    if !state.is_latest_connect_generation(generation)
        || state.get_current_context().as_deref() != Some(&context)
    {
        return Ok(Changed);
    }
    if status == Ready && resume_browser {
        complete_wait(&state, &context, generation, &target);
    }
    Ok(status)
}

fn complete_wait(state: &AppState, context: &str, generation: u64, target: &CloudLoginTarget) {
    let _lifecycle = state.cluster_lifecycle.lock();
    if !state.is_latest_connect_generation(generation) {
        return;
    }
    for mut session in state.auth_sessions.iter_mut() {
        if session.context == context
            && session
                .cloud_wait
                .as_ref()
                .is_some_and(|(desired, _)| desired == target)
        {
            if let Some((_, ready)) = session.cloud_wait.take() {
                let _ = ready.send(());
            }
            return;
        }
    }
}

async fn ready_to_sign_in(
    state: &AppState,
    context: &str,
    generation: u64,
    read: Result<()>,
) -> Result<bool> {
    let start = match read {
        Ok(()) => super::cluster::starting(state, context, generation)
            .await
            .map(|_| ()),
        Err(error) => Err(error),
    };
    if let Err(error) = start {
        if !state.is_latest_connect_generation(generation) {
            return Ok(false);
        }
        return Err(error);
    }
    Ok(true)
}

/// The plugin may still be waiting for input. Its late answer must not win
/// over this sign-in, nor should a late browser answer undo a disconnect.
#[tauri::command]
pub async fn cloud_login(
    context: String,
    target: CloudLoginTarget,
    already_signed_in: bool,
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<CloudLoginResult> {
    use CloudLoginResult::{Cancelled, Changed};
    let Some(generation) = super::cluster::begin_cloud(&state, &context) else {
        return Ok(Cancelled);
    };
    let read = state.client_manager.reload_current().await;
    if !ready_to_sign_in(&state, &context, generation, read).await? {
        return Ok(Cancelled);
    }
    let Some((id, cancelled)) = state.create_auth_session(&context, "cloud", Some(generation))
    else {
        return Ok(Cancelled);
    };
    let (ready, checked) = tokio::sync::oneshot::channel();
    if let Some(mut session) = state.auth_sessions.get_mut(&id) {
        session.cloud_wait = Some((target.clone(), ready));
    }
    let result: Result<_> = tokio::select! {
        biased;
        _ = cancelled => Ok(Err(Cancelled)),
        result = async {
            let login = match selected(&state, &context, &target).await {
                Ok(login) => login,
                Err(CloudLoginCheck::Changed) => return Ok(Err(Changed)),
                Err(CloudLoginCheck::Unavailable) => return Ok(Err(CloudLoginResult::Unavailable)),
                Err(_) => return Ok(Err(CloudLoginResult::Failed)),
            };
            if !already_signed_in {
                let outcome = tokio::select! {
                    result = login.run() => result,
                    result = checked => result.map_err(|_| Cancelled),
                };
                if let Err(outcome) = outcome {
                    return Ok(Err(outcome));
                }
            }
            let profile = match login.connection_profile().await {
                Ok(profile) => profile,
                Err(status) => return Ok(Err(status)),
            };
            if !still_configured(&state, &context, &target).await? {
                return Ok(Err(Changed));
            }
            Ok(Ok(profile))
        } => result,
    };
    state.remove_auth_session(&id);
    if !state.is_latest_connect_generation(generation) {
        return Ok(Cancelled);
    }
    let profile = match result? {
        Ok(profile) => profile,
        Err(outcome) => return Ok(outcome),
    };
    let info =
        match super::cluster::connect(&state, &app, &context, generation, Some(profile)).await {
            Ok(info) => info,
            Err(_) if !state.is_latest_connect_generation(generation) => return Ok(Cancelled),
            Err(error) => {
                if !still_configured(&state, &context, &target).await? {
                    return Ok(Changed);
                }
                return Err(error);
            }
        };
    Ok(CloudLoginResult::Complete {
        info: Box::new(info),
    })
}

/// Cancel an active auth session
#[tauri::command]
pub fn cancel_auth_session(
    session_id: String,
    window_failed: Option<bool>,
    state: State<'_, AppState>,
) -> Result<()> {
    stop_session(&state, session_id, window_failed.unwrap_or(false));
    Ok(())
}

fn stop_session(state: &AppState, session_id: String, window_failed: bool) {
    let reason = if window_failed {
        AuthError::WindowFailed
    } else {
        AuthError::Cancelled
    };
    if let Some(session) = state.stop_auth_session(&session_id, reason) {
        state.emit(crate::state::AppEvent::AuthFlowCancelled {
            session_id,
            context: session.context,
            why: None,
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::auth::cloud_login::CloudLoginProvider;

    /// Cleanup of a broken window must not look like the reader clicked Cancel.
    #[tokio::test]
    async fn a_window_failure_is_reported_only_to_the_sign_in_that_owned_it() {
        let state = AppState::new().unwrap();
        state.set_current_context(Some("prod".into()));
        let (first, failed) = state.create_auth_session("prod", "oidc", Some(0)).unwrap();
        let (next, mut cancelled) = state.create_auth_session("prod", "exec", Some(0)).unwrap();
        stop_session(&state, first.clone(), true);
        stop_session(&state, first, false);
        assert!(matches!(failed.await, Ok(AuthError::WindowFailed)));
        assert!(matches!(
            cancelled.try_recv(),
            Err(tokio::sync::oneshot::error::TryRecvError::Empty)
        ));
        stop_session(&state, next, false);
        assert!(matches!(cancelled.await, Ok(AuthError::Cancelled)));
    }

    /// A late file error belongs to the login that has already been abandoned.
    #[tokio::test]
    async fn a_cloud_read_failure_is_cancelled_only_for_a_superseded_login() {
        let state = AppState::new().unwrap();
        let old = state.next_connect_generation();
        let current = state.next_connect_generation();
        let unread = || Err(crate::error::Error::Config("file unavailable".into()));
        assert!(matches!(
            ready_to_sign_in(&state, "prod", current, unread()).await,
            Err(crate::error::Error::Config(reason)) if reason == "file unavailable"
        ));
        assert!(matches!(
            ready_to_sign_in(&state, "prod", old, unread()).await,
            Ok(false)
        ));
    }

    #[test]
    fn a_late_check_cannot_finish_a_different_sign_in() {
        let state = AppState::new().unwrap();
        state.set_current_context(Some("prod".into()));
        let generation = state.next_connect_generation();
        let (id, _cancel) = state
            .create_auth_session("prod", "cloud", Some(generation))
            .unwrap();
        let target = CloudLoginTarget {
            binding: "store".into(),
            provider: CloudLoginProvider::AwsSso,
            identity: Some("ops".into()),
            configuration: None,
            project: None,
        };
        let (ready, mut checked) = tokio::sync::oneshot::channel();
        state.auth_sessions.get_mut(&id).unwrap().cloud_wait = Some((target.clone(), ready));
        complete_wait(&state, "dev", generation, &target);
        complete_wait(&state, "prod", generation - 1, &target);
        let other = CloudLoginTarget {
            identity: Some("other".into()),
            ..target.clone()
        };
        complete_wait(&state, "prod", generation, &other);
        assert_eq!(
            checked.try_recv(),
            Err(tokio::sync::oneshot::error::TryRecvError::Empty)
        );
        complete_wait(&state, "prod", generation, &target);
        assert_eq!(checked.try_recv(), Ok(()));
    }
}
