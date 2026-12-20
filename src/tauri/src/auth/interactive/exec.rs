//! Exec-credential authentication flow + browser-script helpers.
//!
//! When kubeconfig declares an `exec` block, we either short-circuit
//! through `cloud::try_native_cloud_auth` or actually spawn the exec
//! command in a terminal session, capturing its stdout (the JSON
//! `ExecCredential`) and any auth URL it printed via the
//! `BROWSER` / `K8S_GUI_AUTH_URL_FILE` env hooks.

use crate::cli::{kubectl::KubectlTool, CliToolManager};
use crate::commands::binaries::{
    bare_kubectl, launcher_path, prepend_dir, same_name_on, user_path, ExecProgram, PluginSearch,
};
use crate::commands::kubectl::kubectl_manager;
use crate::error::{AuthError, Error, Result};
use crate::state::{AppEvent, AppState, AuthOutcome};
use kube::config::{AuthInfo, ExecAuthCluster, ExecConfig, ExecInteractiveMode};
use std::collections::HashMap;
use std::fmt::Write as _;
use std::path::PathBuf;
use tokio::time::{Duration, Instant};

use super::cloud::{resolve_cloud_cli_path, try_native_cloud_auth};
use super::cred::{
    ExecCredential, ExecCredentialRequest, ExecCredentialSpec, ExecCredentialStatus,
    ExecTerminalParams,
};
use super::AuthMode;

/// Timeout injected into kubelogin-family exec plugins via
/// `--authentication-timeout-sec` when the user hasn't set their own.
///
/// Paired with the [`AUTH_FLOW_TIMEOUT_SECS`] outer cap: an explicit value
/// lets the plugin print its own clean "context deadline exceeded" on a
/// predictable schedule (3 min) instead of hanging until the 30-min cap
/// kills it. 180 s matches kubelogin's own historical default — long
/// enough for a real browser-auth flow (SSO, MFA), short enough to surface
/// a stuck attempt while the user is still looking at the screen.
const KUBELOGIN_INJECTED_AUTH_TIMEOUT_SECS: u64 = 180;

/// Whether to add `--authentication-timeout-sec=<N>` to the args handed to
/// the exec plugin. True only when both:
///   * the command (by basename) is kubelogin or kubectl-oidc_login —
///     including `kubectl oidc-login …`, where kubectl invokes the plugin
///     as a subcommand
///   * the user hasn't already set `--authentication-timeout-sec`
///     themselves (either form: `--flag=N` or `--flag N`)
///
/// Any other plugin (gke-gcloud-auth-plugin, aws-iam-authenticator,
/// corporate exec plugins, …) would reject the flag as unknown, so its args
/// are left alone and it falls back to the 30-min outer cap.
fn should_inject_kubelogin_timeout(command: &str, args: &[String]) -> bool {
    let program = ExecProgram::from_command(command);

    // Both Azure and OIDC use this executable name. Do not mix their flags.
    if program == Some(ExecProgram::Kubelogin)
        && !super::oidc_args(args)
        && args.iter().any(|arg| arg.starts_with('-'))
    {
        return false;
    }
    let is_kubelogin_family = matches!(
        program,
        Some(ExecProgram::Kubelogin | ExecProgram::OidcLogin)
    ) || (program == Some(ExecProgram::Kubectl)
        && args.first().map(std::string::String::as_str) == Some("oidc-login"));

    if !is_kubelogin_family {
        return false;
    }

    let user_already_set = args.iter().any(|a| {
        a == "--authentication-timeout-sec" || a.starts_with("--authentication-timeout-sec=")
    });
    !user_already_set
}

/// Hard cap on how long the auth flow waits for the spawned exec
/// plugin before giving up and killing the terminal session.
///
/// **Sized to outlast any reasonable plugin's own timeout**, not to race
/// it. Never pin this against a plugin's current default: that number
/// lives in someone else's source tree, and the moment they bump it we
/// silently start killing the plugin first, swallowing its real error and
/// leaving the user a useless "no JSON" toast.
///
/// 30 minutes covers:
///   * kubelogin's 180 s default and any future bump (3-5x headroom)
///   * cloud-CLI plugins (gke-gcloud-auth-plugin / aws-iam-authenticator)
///     that occasionally take minutes on first-time MFA prompts
///   * a real human walking away to fetch a `YubiKey`
///
/// The user is never trapped: the auth modal has a Cancel button
/// (`cancel_auth_session` Tauri command → `cancel_rx` branch of the
/// select! below), so this only protects against a genuinely hung plugin
/// holding system resources forever.
const AUTH_FLOW_TIMEOUT_SECS: u64 = 30 * 60;

/// The same cap for a renewal nobody asked for. A plugin answering from its
/// own cache is back in under a second; one that is not wants a person, and
/// there is nobody here to ask.
pub(crate) const SILENT_FLOW_TIMEOUT_SECS: u64 = 30;

/// An event a silent renewal must not send: each draws something — a modal,
/// a toast, a browser tab — for a reader who asked for none of it.
fn announce(state: &AppState, mode: AuthMode, event: AppEvent) {
    if mode.is_seen() {
        state.announce_auth(event);
    }
}

fn terminal_label(params: &ExecTerminalParams) -> String {
    params
        .command
        .rsplit(['/', '\\'])
        .next()
        .filter(|name| {
            !name.is_empty()
                && name
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
        })
        .unwrap_or("exec")
        .to_owned()
}

async fn wait_native<T>(
    state: &AppState,
    session_id: &str,
    cancel_rx: &mut tokio::sync::oneshot::Receiver<AuthError>,
    expired: impl std::future::Future<Output = ()>,
    provider: impl std::future::Future<Output = Option<Result<T>>>,
) -> Option<Result<T>> {
    let result = tokio::select! {
        biased;
        reason = &mut *cancel_rx => return Some(Err(Error::Auth(reason.unwrap_or(AuthError::Cancelled)))),
        () = expired => Some(Err(Error::Timeout("Authentication timed out".into()))),
        result = provider => result,
    };
    if result.is_some() {
        if let Err(error) = state.finish_auth_session(session_id, cancel_rx) {
            return Some(Err(error));
        }
    }
    result
}

pub(super) async fn run_exec_auth(
    state: &AppState,
    context: &str,
    exec: &ExecConfig,
    exec_cluster: Option<ExecAuthCluster>,
    mode: AuthMode,
    previous: Option<super::NativeSession>,
    auth_info: &mut AuthInfo,
) -> Result<(
    Option<chrono::DateTime<chrono::Utc>>,
    Option<super::NativeSession>,
)> {
    // Create the auth session BEFORE attempting native auth so a
    // concurrent `disconnect_cluster` (or any caller of
    // `cancel_auth_sessions_for_context`) can interrupt this attempt.
    // Native GCP/Azure auth's ADC retries take 5+ seconds
    // (`gcp_auth::ConfigDefaultCredentials` looking for application default
    // credentials, then `MetadataServiceAccount`) — long enough for the
    // user to switch contexts first, and `AuthTerminalSessionCreated` then
    // lands as an orphan modal over whatever cluster they landed on.
    let Some((session_id, mut cancel_rx)) =
        state.create_auth_session(context, "exec", mode.generation())
    else {
        return Err(Error::Auth(AuthError::Cancelled));
    };

    let ceiling = if mode.is_seen() {
        AUTH_FLOW_TIMEOUT_SECS
    } else {
        SILENT_FLOW_TIMEOUT_SECS
    };
    let deadline = Instant::now() + Duration::from_secs(ceiling);

    // Race native cloud auth against the cancel signal. Dropping the
    // native_auth future at the select branch aborts gcp_auth's HTTP
    // retries at the next .await point — no orphan task left running.
    let native_result = if mode.selected_cli() {
        // A successful ADC or service principal may be a different user.
        None
    } else {
        wait_native(
            state,
            &session_id,
            &mut cancel_rx,
            tokio::time::sleep_until(deadline),
            try_native_cloud_auth(exec, context, mode, previous),
        )
        .await
    };

    if let Some(result) = native_result {
        // A final answer, including a refusal, opens no terminal.
        let (status, native) = result?;
        let expires_at = super::apply_exec_credentials(auth_info, status)
            .map_err(|_| native.invalid_credentials())?;
        return Ok((expires_at, Some(native)));
    }

    // Native skipped/failed → fall through to spawned exec terminal.
    let (browser_script, url_file, bin_dir) = match create_browser_script(&session_id) {
        Ok(paths) => paths,
        Err(err) => {
            state.remove_auth_session(&session_id);
            return Err(err);
        }
    };

    let setup = tokio::select! {
        biased;
        reason = &mut cancel_rx => Err(Error::Auth(reason.unwrap_or(AuthError::Cancelled))),
        () = tokio::time::sleep_until(deadline) => Err(Error::Timeout("Authentication timed out".into())),
        result = build_exec_terminal_params(exec, &browser_script, &url_file, &bin_dir, exec_cluster, terminal_search()) => result,
    };
    let params = match setup {
        Ok(params) => params,
        Err(err) => {
            cleanup_auth_artifacts(&browser_script, &url_file, &bin_dir);
            state.remove_auth_session(&session_id);
            return Err(err);
        }
    };

    if !state.auth_sessions.contains_key(&session_id) {
        cleanup_auth_artifacts(&browser_script, &url_file, &bin_dir);
        return Err(Error::Auth(AuthError::Cancelled));
    }

    // A missing kubectl plugin is caught here rather than left to
    // kubectl, whose own message names neither the file it wanted nor
    // where it looked.
    if let Err(err) = check_kubectl_plugin(exec, &params) {
        cleanup_auth_artifacts(&browser_script, &url_file, &bin_dir);
        state.remove_auth_session(&session_id);
        return Err(err);
    }

    // Subscribe to events BEFORE creating session to avoid race condition
    let mut event_rx = state.event_tx.subscribe();

    // Create terminal session for exec auth
    let command = terminal_label(&params);
    let adapter = crate::terminal::AuthExecAdapter::new(
        params.command.clone(),
        params.args.clone(),
        params.env,
    )
    .with_prompts(mode.is_seen());

    // Extract collected_stdout Arc before moving adapter
    let collected_stdout = adapter.collected_stdout();
    let last_exit_status = adapter.last_exit_status();

    let terminal_session_id = state
        .terminal_manager
        .create_session(Box::new(adapter))
        .map_err(|e| {
            cleanup_auth_artifacts(&browser_script, &url_file, &bin_dir);
            state.remove_auth_session(&session_id);
            Error::Auth(AuthError::Kubeconfig(format!(
                "Failed to create terminal session: {e}"
            )))
        })?;

    announce(
        state,
        mode,
        AppEvent::AuthTerminalSessionCreated {
            auth_session_id: session_id.clone(),
            terminal_session_id: terminal_session_id.clone(),
            context: context.to_string(),
            command,
        },
    );

    // The I/O loop waits for its reader to say so, and in a silent run no
    // event went out, so no pane will ever call `terminal_subscribed`.
    // Without this the plugin's output is read by nobody until the timeout.
    if !mode.is_seen() {
        if let Err(error) = state.terminal_manager.mark_subscribed(&terminal_session_id) {
            let _ = state.terminal_manager.close_session(&terminal_session_id);
            cleanup_auth_artifacts(&browser_script, &url_file, &bin_dir);
            state.remove_auth_session(&session_id);
            return Err(error);
        }
    }

    let mut url_emitted = false;
    let mut last_url = String::new();
    let mut interval = tokio::time::interval(Duration::from_millis(250));

    // Wait for terminal session to complete
    loop {
        tokio::select! {
            biased;
            reason = &mut cancel_rx => {
                let _ = state.terminal_manager.close_session(&terminal_session_id);
                cleanup_auth_artifacts(&browser_script, &url_file, &bin_dir);
                return Err(Error::Auth(reason.unwrap_or(AuthError::Cancelled)));
            }
            () = tokio::time::sleep_until(deadline) => {
                let _ = state.terminal_manager.close_session(&terminal_session_id);
                cleanup_auth_artifacts(&browser_script, &url_file, &bin_dir);
                return complete_terminal(
                    state, &mut cancel_rx, session_id, context, auth_info,
                    Err(Error::Timeout("Authentication timed out".into())),
                ).map(|at| (at, None));
            }
            Ok(event) = event_rx.recv() => {
                if let AppEvent::TerminalClosed { session_id: sid, .. } = event {
                    if sid == terminal_session_id {
                        break;
                    }
                }
            }
            _ = interval.tick() => {
                if !url_emitted {
                    if let Ok(url) = read_auth_url(&url_file).await {
                        if !url.is_empty() && url != last_url {
                            // A URL is the plugin asking for a person, and a
                            // browser opened at one who asked for nothing is
                            // the interruption this path exists to remove.
                            if !mode.is_seen() {
                                // The close is best-effort: this path is
                                // already failing, and letting its error out
                                // here would skip the cleanup below and leave
                                // the browser shim and the session behind.
                                let _ = state
                                    .terminal_manager
                                    .close_session(&terminal_session_id);
                                cleanup_auth_artifacts(&browser_script, &url_file, &bin_dir);
                                state.remove_auth_session(&session_id);
                                return Err(Error::Auth(AuthError::NeedsPerson(
                                    "the credential plugin asked for a browser".to_string(),
                                )));
                            }
                            last_url.clone_from(&url);
                            url_emitted = true;
                            announce(state, mode, AppEvent::AuthUrlRequested {
                                context: context.to_string(),
                                url,
                                flow: "exec".to_string(),
                                session_id: Some(session_id.clone()),
                                // The plugin runs its own flow; where it sends the browser back is
                                // its business and not visible from here.
                                redirect_uri: None,
                            });
                        }
                    }
                }
            }
        }
    }

    cleanup_auth_artifacts(&browser_script, &url_file, &bin_dir);
    let stdout = collected_stdout.lock();
    let exit_status = *last_exit_status.lock();
    finish_terminal(
        state,
        &mut cancel_rx,
        session_id,
        context,
        auth_info,
        &stdout,
        exit_status,
    )
    .map(|at| (at, None))
}

fn finish_terminal(
    state: &AppState,
    cancel_rx: &mut tokio::sync::oneshot::Receiver<AuthError>,
    session_id: String,
    context: &str,
    auth_info: &mut AuthInfo,
    stdout_data: &[u8],
    exit_status: Option<i32>,
) -> Result<Option<chrono::DateTime<chrono::Utc>>> {
    complete_terminal(
        state,
        cancel_rx,
        session_id,
        context,
        auth_info,
        read_terminal(stdout_data, exit_status),
    )
}

fn complete_terminal(
    state: &AppState,
    cancel_rx: &mut tokio::sync::oneshot::Receiver<AuthError>,
    session_id: String,
    context: &str,
    auth_info: &mut AuthInfo,
    result: Result<ExecCredentialStatus>,
) -> Result<Option<chrono::DateTime<chrono::Utc>>> {
    let session = state.finish_auth_session(&session_id, cancel_rx)?;
    let (result, why) = match result {
        Ok(status)
            if status.token.is_none()
                && (status
                    .client_certificate_data
                    .as_ref()
                    .is_none_or(|cert| cert.trim().is_empty())
                    || status
                        .client_key_data
                        .as_ref()
                        .is_none_or(|key| key.trim().is_empty())) =>
        {
            (
                Err(Error::Auth(AuthError::Kubeconfig(
                    "Exec credentials missing token".into(),
                ))),
                Some(AuthOutcome::NoTokenInCredential),
            )
        }
        Err(error @ Error::Timeout(_)) => (Err(error), Some(AuthOutcome::TimedOut)),
        other => (other, None),
    };
    let result = result.and_then(|status| super::apply_exec_credentials(auth_info, status));
    if session.seen {
        state.announce_auth(AppEvent::AuthFlowCompleted {
            session_id,
            context: context.to_string(),
            success: result.is_ok(),
            why,
        });
    }
    result
}

fn read_terminal(stdout_data: &[u8], exit_status: Option<i32>) -> Result<ExecCredentialStatus> {
    if stdout_data.is_empty() {
        // An interactive OIDC plugin (kubectl-oidc_login / kubelogin)
        // under a PTY stays completely silent while it waits for the
        // browser leg of the auth-code flow — it prints nothing until
        // it either receives the callback or hits its own timeout.
        // An empty buffer here therefore almost always means the user
        // never completed (or never saw) the browser login, not that
        // the plugin is broken.
        let msg = "The authentication plugin produced no output. If this is an \
             interactive OIDC plugin (kubectl-oidc_login / kubelogin), it was \
             waiting for you to finish signing in through the browser. Make \
             sure the authentication URL opened and you completed the login."
            .to_string();
        return Err(Error::Auth(AuthError::Kubeconfig(msg)));
    }

    // Real-world PTY output mixes prompts, blank lines and occasional ANSI
    // control sequences with the final JSON ExecCredential, so
    // `serde_json::from_slice` on the raw buffer fails with "expected value
    // at line 2 column 1" — the bytes don't start at the `{`.
    // `extract_exec_credential` locates the JSON object inside the buffer.
    // On failure the child's exit code and an escaped stdout preview are
    // tacked on: without them "no JSON object found in N bytes" cannot be
    // told apart from "exited 0 with whitespace", "exited 1 with an error
    // string", or "printed something the extractor chokes on".
    let creds: ExecCredential =
        crate::auth::interactive::cred::extract_exec_credential(stdout_data).map_err(|msg| {
            let exit_str = match exit_status {
                Some(code) => format!("exit code {code}"),
                None => "exit code unknown".to_string(),
            };
            let preview = preview_bytes(stdout_data, 200);
            Error::Auth(AuthError::Kubeconfig(format!(
                "Invalid exec credentials ({exit_str}): {msg}. Stdout preview: {preview}"
            )))
        })?;
    // The extractor only ever returns a status-less credential when nothing
    // in the whole buffer had one — so this is not "the plugin forgot a
    // field", it is "we could not find the credential and settled for a
    // fragment". Say what was actually there, or the next report is another
    // bare "missing status" with nothing to work from (#106).
    let status = creds.status.ok_or_else(|| {
        let exit_str = match exit_status {
            Some(code) => format!("exit code {code}"),
            None => "exit code unknown".to_string(),
        };
        let preview = preview_bytes(stdout_data, 200);
        Error::Auth(AuthError::Kubeconfig(format!(
            "Exec credentials missing status ({exit_str}, {} bytes of stdout). \
             Stdout preview: {preview}",
            stdout_data.len()
        )))
    })?;
    let code = exit_status.ok_or_else(|| {
        Error::Auth(AuthError::Kubeconfig(
            "The authentication plugin did not report its exit status.".into(),
        ))
    })?;
    if code != 0 {
        return Err(Error::Auth(AuthError::Kubeconfig(format!(
            "The authentication plugin exited with code {code}."
        ))));
    }
    Ok(status)
}

fn azure_environment_name(key: &str, windows: bool) -> bool {
    key.split_once('_').is_some_and(|(prefix, _)| {
        same_name_on(prefix, "AZURE", windows) || same_name_on(prefix, "ARM", windows)
    })
}

fn plugin_arguments(exec: &ExecConfig, resolved_command: &str) -> Vec<String> {
    let mut args = exec.args.clone().unwrap_or_default();
    let azure_env = crate::auth::cloud_login::executable(exec) == Some(ExecProgram::Kubelogin)
        && !super::oidc_args(&args)
        && exec.env.iter().flatten().any(|pair| {
            pair.get("name")
                .is_some_and(|key| azure_environment_name(key, cfg!(windows)))
        });
    if !azure_env && should_inject_kubelogin_timeout(resolved_command, &args) {
        args.push(format!(
            "--authentication-timeout-sec={KUBELOGIN_INJECTED_AUTH_TIMEOUT_SECS}"
        ));
    }
    args
}

fn plugin_env(exec: &ExecConfig, windows: bool) -> HashMap<String, String> {
    let mut env = HashMap::new();
    for (name, value) in crate::commands::binaries::exec_vars(exec, windows) {
        env.insert(name.into_owned(), value.to_owned());
    }
    env
}

async fn build_exec_terminal_params(
    exec: &ExecConfig,
    browser_script: &std::path::Path,
    url_file: &std::path::Path,
    bin_dir: &std::path::Path,
    exec_cluster: Option<ExecAuthCluster>,
    search: impl std::future::Future<Output = (Result<Option<PathBuf>>, String)>,
) -> Result<ExecTerminalParams> {
    let command = exec
        .command
        .as_ref()
        .ok_or_else(|| Error::Auth(AuthError::Kubeconfig("Exec command missing".to_string())))?;

    // Try to resolve the command path for cloud CLIs
    let mut resolved_command = resolve_cloud_cli_path(command)
        .await
        .map_or_else(|| command.clone(), |p| p.to_string_lossy().to_string());

    let args = plugin_arguments(exec, &resolved_command);

    let mut env = plugin_env(exec, cfg!(windows));

    let interactive = exec.interactive_mode != Some(ExecInteractiveMode::Never);
    let exec_info = ExecCredentialRequest {
        api_version: exec.api_version.clone(),
        kind: Some("ExecCredential".to_string()),
        spec: Some(ExecCredentialSpec {
            interactive: Some(interactive),
            cluster: exec_cluster,
        }),
        status: None,
    };
    let exec_info = serde_json::to_string(&exec_info).map_err(|e| {
        Error::Auth(AuthError::Kubeconfig(format!(
            "Exec info serialize failed: {e}"
        )))
    })?;

    env.insert("KUBERNETES_EXEC_INFO".to_string(), exec_info);
    env.insert(
        "K8S_GUI_AUTH_URL_FILE".to_string(),
        url_file.to_string_lossy().to_string(),
    );
    env.insert(
        "BROWSER".to_string(),
        browser_script.to_string_lossy().to_string(),
    );

    // Both kubeconfig and the selected SDK can pin the helper a plugin
    // launches by name. Even an empty PATH must not pick a different SDK.
    let path = match env.remove("PATH") {
        Some(path) if std::path::Path::new(&resolved_command).components().count() > 1 => path,
        explicit => {
            let (kubectl, user) = search.await;
            let uses_kubectl = bare_kubectl(&resolved_command);
            let kubectl = match kubectl {
                Ok(file) => file,
                Err(error) if uses_kubectl => return Err(error),
                Err(_) => None,
            };
            let launcher = if !uses_kubectl
                && ExecProgram::from_command(&resolved_command) == Some(ExecProgram::Kubectl)
            {
                Some(std::path::Path::new(&resolved_command))
            } else {
                kubectl.as_deref()
            };
            let parent = launcher_path(launcher, user);
            if explicit.is_some() || (uses_kubectl && kubectl.is_some()) {
                // The PTY looks up its own command using the child's PATH.
                // Pin the launcher before giving its helpers their environment.
                resolved_command = pin_launcher(&resolved_command, kubectl.as_deref(), &parent)?;
            }
            explicit.unwrap_or(parent)
        }
    };
    env.insert("PATH".to_string(), prepend_dir(bin_dir, &path));

    Ok(ExecTerminalParams {
        command: resolved_command,
        args,
        env,
    })
}

fn check_kubectl_plugin(exec: &ExecConfig, params: &ExecTerminalParams) -> Result<()> {
    crate::commands::binaries::ensure_kubectl_plugin_present(
        exec.command.as_deref().unwrap_or(&params.command),
        &params.args,
        PluginSearch::for_exec(exec, Some(&params.command)),
    )
}

fn pin_launcher(command: &str, kubectl: Option<&std::path::Path>, parent: &str) -> Result<String> {
    let name = match kubectl.filter(|_| bare_kubectl(command)) {
        Some(file) if file.components().count() > 1 => {
            return Ok(std::path::absolute(file)?.to_string_lossy().into_owned());
        }
        Some(file) => file.to_string_lossy(),
        None => command.into(),
    };
    PluginSearch::Explicit(parent)
        .locate(&name)
        .filter(|file| std::path::Path::new(file).is_absolute())
        .ok_or_else(|| {
            Error::Plugin(crate::error::PluginError::NotFound(
                "exec.command on the application's PATH".into(),
            ))
        })
}

fn exec_kubectl(
    manager: &CliToolManager<KubectlTool>,
    resolved: Result<PathBuf>,
) -> Result<Option<PathBuf>> {
    match resolved {
        Err(Error::Plugin(crate::error::PluginError::NotFound(_)))
            if manager.configured_path().is_none() =>
        {
            Ok(None)
        }
        result => result.map(Some),
    }
}

async fn terminal_search() -> (Result<Option<PathBuf>>, String) {
    let manager = kubectl_manager().await;
    let kubectl = exec_kubectl(&manager, manager.resolve_path().await);
    (kubectl, user_path())
}

pub(crate) async fn kubectl_command() -> Result<String> {
    let (selected, path) = terminal_search().await;
    pin_launcher("kubectl", selected?.as_deref(), &path)
}

async fn read_auth_url(path: &PathBuf) -> Result<String> {
    let contents = tokio::fs::read_to_string(path).await?;
    Ok(contents.trim().to_string())
}

/// Render up to `max_bytes` of `data` as a debuggable preview string:
/// printable bytes pass through, others become `\xNN` escapes (with the
/// common ones — newline, return, tab — using their conventional `\n`
/// `\r` `\t` forms). Truncates with a "+N more" tail.
///
/// Enriches `Invalid exec credentials` messages with the actual bytes the
/// plugin printed: without them "no JSON object found in 6 bytes" is
/// indistinguishable from PTY init noise, a one-line plugin error, a
/// truncated JSON header or an empty terminal response.
/// A look at what the plugin printed, with nothing in it a reader could use
/// as a credential — the same text reaches the pane and `rubick.log`.
fn preview_bytes(data: &[u8], max_bytes: usize) -> String {
    let truncated = data.len() > max_bytes;
    let slice = &data[..data.len().min(max_bytes)];
    let prompts = super::cred::PromptText::default().new_prompts(slice);
    let mut out = String::with_capacity(prompts.len() + 4);
    out.push('"');
    for &b in &prompts {
        match b {
            b'\\' => out.push_str("\\\\"),
            b'"' => out.push_str("\\\""),
            b'\n' => out.push_str("\\n"),
            b'\r' => out.push_str("\\r"),
            b'\t' => out.push_str("\\t"),
            0x20..=0x7e => out.push(b as char),
            other => {
                let _ = write!(out, "\\x{other:02x}");
            }
        }
    }
    out.push('"');
    if prompts.len() != slice.len() {
        out.push_str(" <ExecCredential withheld>");
        if let Some(token) = serde_json::from_slice::<ExecCredential>(slice)
            .ok()
            .and_then(|cred| cred.status?.token)
        {
            let _ = write!(out, " <{} characters>", token.chars().count());
        }
    }
    if truncated {
        let _ = write!(out, " (+{} more bytes)", data.len() - max_bytes);
    }
    super::cred::without_credentials(&out)
}

fn create_browser_script(session_id: &str) -> Result<(PathBuf, PathBuf, PathBuf)> {
    let mut dir = std::env::temp_dir();
    dir.push("k8s-gui-auth");
    dir.push(session_id);
    std::fs::create_dir_all(&dir)?;

    let mut url_file = dir.clone();
    url_file.push("auth-url.txt");

    let mut script_path = dir.clone();

    // Create bin directory for PATH override
    let mut bin_dir = dir.clone();
    bin_dir.push("bin");
    std::fs::create_dir_all(&bin_dir)?;

    #[cfg(target_os = "windows")]
    {
        script_path.push("open-url.cmd");
        let script = "@echo off\r\nif \"%1\"==\"\" exit /b 0\r\necho %1> \"%K8S_GUI_AUTH_URL_FILE%\"\r\nexit /b 0\r\n";
        std::fs::write(&script_path, script)?;
    }

    #[cfg(not(target_os = "windows"))]
    {
        script_path.push("open-url.sh");
        // Script that captures URL and writes to file
        let script = r#"#!/bin/sh
if [ -n "$1" ]; then
  printf "%s" "$1" > "$K8S_GUI_AUTH_URL_FILE"
fi
exit 0
"#;
        std::fs::write(&script_path, script)?;

        // Create fake 'open' command for macOS (gcloud uses 'open' directly)
        #[cfg(target_os = "macos")]
        {
            let mut open_script = bin_dir.clone();
            open_script.push("open");
            let open_script_content = r#"#!/bin/sh
# Intercept 'open' command to capture auth URLs
for arg in "$@"; do
  case "$arg" in
    http://*|https://*)
      if [ -n "$K8S_GUI_AUTH_URL_FILE" ]; then
        printf "%s" "$arg" > "$K8S_GUI_AUTH_URL_FILE"
        exit 0
      fi
      ;;
  esac
done
# Fall back to real open for non-URL arguments
exec /usr/bin/open "$@"
"#;
            std::fs::write(&open_script, open_script_content)?;
        }

        // Create fake 'xdg-open' for Linux
        #[cfg(target_os = "linux")]
        {
            let mut xdg_script = bin_dir.clone();
            xdg_script.push("xdg-open");
            let xdg_script_content = r#"#!/bin/sh
# Intercept 'xdg-open' command to capture auth URLs
for arg in "$@"; do
  case "$arg" in
    http://*|https://*)
      if [ -n "$K8S_GUI_AUTH_URL_FILE" ]; then
        printf "%s" "$arg" > "$K8S_GUI_AUTH_URL_FILE"
        exit 0
      fi
      ;;
  esac
done
# Fall back to real xdg-open for non-URL arguments
exec /usr/bin/xdg-open "$@"
"#;
            std::fs::write(&xdg_script, xdg_script_content)?;
        }

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mut perms = std::fs::metadata(&script_path)?.permissions();
            perms.set_mode(0o700);
            std::fs::set_permissions(&script_path, perms)?;

            // Make all scripts in bin directory executable
            if let Ok(entries) = std::fs::read_dir(&bin_dir) {
                for entry in entries.flatten() {
                    if let Ok(mut perms) = std::fs::metadata(entry.path()).map(|m| m.permissions())
                    {
                        perms.set_mode(0o700);
                        let _ = std::fs::set_permissions(entry.path(), perms);
                    }
                }
            }
        }
    }

    Ok((script_path, url_file, bin_dir))
}

fn cleanup_auth_artifacts(script_path: &PathBuf, url_file: &PathBuf, bin_dir: &PathBuf) {
    let _ = std::fs::remove_file(script_path);
    let _ = std::fs::remove_file(url_file);
    let _ = std::fs::remove_dir_all(bin_dir);
}

#[cfg(test)]
mod terminal_tests {
    use super::*;

    /// Direct OIDC plugins need the same 180-second ceiling as kubectl
    /// subcommands, including a binary selected by absolute path.
    #[test]
    fn a_direct_plugin_gets_the_oidc_timeout_for_the_recognised_program() {
        let args = ["get-token", "--oidc-issuer-url=https://example.org"];
        for (command, recognised) in [
            ("/tools/kubelogin.exe", true),
            ("kubectl-oidc_login.exe", true),
            ("kubelogin.cmd", true),
            ("/tools/KuBeLoGiN.EXE", cfg!(windows)),
            (r"C:\tools\Kubelogin.ExE", cfg!(windows)),
            ("kubectl-oidc_login.EXE", cfg!(windows)),
            ("kubelogin.backup", false),
            ("not-kubelogin.exe", false),
        ] {
            let exec = ExecConfig {
                command: Some(command.into()),
                args: Some(args.map(String::from).into()),
                ..Default::default()
            };
            let mut expected = exec.args.clone().unwrap();
            if recognised {
                expected.push("--authentication-timeout-sec=180".into());
            }
            assert_eq!(plugin_arguments(&exec, command), expected, "{command}");
        }
    }

    /// With only an environment hint, a case variant must still protect
    /// the Azure program from the OIDC-only timeout on Windows.
    #[test]
    fn a_direct_plugin_recognises_azure_environment_names_on_windows() {
        for name in ["Azure_Tenant_Id", "arm_client_id"] {
            assert!(azure_environment_name(name, true), "{name}");
            assert!(!azure_environment_name(name, false), "{name}");
        }
        assert!(!azure_environment_name("my_azure_id", true));
    }

    /// AKS hints and explicit timeout arguments belong to the original plugin.
    #[test]
    fn a_direct_plugin_preserves_azure_and_explicit_timeout_arguments() {
        for (command, args, variable) in [
            ("kubelogin.exe", &["get-token", "-l", "azurecli"][..], None),
            (
                "kubelogin.cmd",
                &["get-token", "--server-id=chosen"][..],
                None,
            ),
            ("kubelogin.exe", &["get-token"][..], Some("AZURE_TENANT_ID")),
            ("kubelogin.exe", &["get-token"][..], Some("ARM_CLIENT_ID")),
            (
                "kubelogin.exe",
                &[
                    "get-token",
                    "--oidc-issuer-url=test",
                    "--authentication-timeout-sec=42",
                ][..],
                None,
            ),
            (
                "kubectl-oidc_login.exe",
                &["get-token", "--authentication-timeout-sec", "42"][..],
                None,
            ),
        ] {
            let mut exec = plugin_with(
                &variable
                    .into_iter()
                    .map(|name| (name, "chosen"))
                    .collect::<Vec<_>>(),
            );
            exec.command = Some(command.into());
            let expected = args.iter().map(|s| (*s).to_string()).collect::<Vec<_>>();
            exec.args = Some(expected.clone());
            assert_eq!(plugin_arguments(&exec, command), expected, "{command}");
        }
    }

    /// kubelogin can identify AKS by tenant or environment alone. The
    /// unrelated OIDC timeout flag would make the original plugin reject it.
    #[test]
    fn a_native_login_keeps_azure_arguments_unchanged() {
        for (extra, env) in [
            (Some("--tenant-id=chosen"), None),
            (Some("--subscription=chosen"), None),
            (None, Some("AZURE_TENANT_ID")),
            (None, Some("ARM_CLIENT_ID")),
        ] {
            let mut args = vec![String::from("get-token")];
            args.extend(extra.map(str::to_owned));
            let exec = ExecConfig {
                command: Some("kubelogin".into()),
                args: Some(args.clone()),
                env: env.map(|name| {
                    vec![[
                        ("name".into(), name.into()),
                        ("value".into(), "example".into()),
                    ]
                    .into()]
                }),
                ..Default::default()
            };
            assert_eq!(plugin_arguments(&exec, "/tools/kubelogin"), args);
        }
        let oidc = ExecConfig {
            command: Some("kubelogin".into()),
            args: Some(vec![
                "get-token".into(),
                "--oidc-issuer-url=https://example.org".into(),
            ]),
            ..Default::default()
        };
        assert!(plugin_arguments(&oidc, "/tools/kubelogin")
            .iter()
            .any(|arg| arg.starts_with("--authentication-timeout-sec=")));
    }

    /// Sensitive plugin options belong to the child process only, including
    /// switches that take their value from the following argument.
    #[test]
    fn a_native_login_display_never_contains_plugin_arguments_or_the_directory() {
        for args in [
            vec!["--client-secret", "marker"],
            vec!["--client-secret=marker"],
        ] {
            let mut params = ExecTerminalParams {
                command: "/marker/tools/kubelogin".into(),
                args: args.iter().map(|arg| (*arg).into()).collect(),
                env: HashMap::new(),
            };
            assert_eq!(terminal_label(&params), "kubelogin");
            assert_eq!(params.args, args);
            params.command = r"C:\marker\kubelogin.exe".into();
            assert_eq!(terminal_label(&params), "kubelogin.exe");
            params.command = "kubelogin --client-secret=marker".into();
            assert_eq!(terminal_label(&params), "exec");
        }
    }

    /// A stalled SDK request must relinquish the cancellation handle at
    /// the same deadline as a silent plugin, without ever opening a terminal.
    #[tokio::test]
    async fn a_native_login_times_out_a_pending_provider_and_releases_the_session() {
        let state = AppState::new().unwrap();
        let (id, mut cancel) = state.create_auth_session("prod", "exec", None).unwrap();
        let result = tokio::select! {
            biased;
            result = wait_native::<()>(&state, &id, &mut cancel, std::future::ready(()), std::future::pending()) => result,
            () = tokio::task::yield_now() => panic!("a pending provider ignored its deadline"),
        };
        assert!(matches!(result, Some(Err(Error::Timeout(_)))));
        assert!(state.auth_sessions.is_empty());
        let (id, mut cancel) = state.create_auth_session("prod", "exec", None).unwrap();
        state.cancel_auth_sessions_for_context("prod");
        let result = wait_native::<()>(
            &state,
            &id,
            &mut cancel,
            std::future::ready(()),
            std::future::pending(),
        )
        .await;
        let Some(Err(error)) = result else {
            panic!("a cancelled login produced an answer");
        };
        assert_eq!(
            serde_json::to_value(crate::client::ConnectFailure::of(&error)).unwrap(),
            "signInCancelled"
        );
        assert!(state.auth_sessions.is_empty());
    }

    /// An async path lookup or browser URL read can finish after Superseded.
    #[tokio::test]
    async fn a_cloud_login_cannot_reopen_the_previous_terminal_or_url() {
        let state = AppState::new().unwrap();
        state.set_current_context(Some("prod".into()));
        let mut events = state.subscribe();
        let (id, _cancel) = state.create_auth_session("prod", "exec", Some(0)).unwrap();
        let show = || {
            announce(
                &state,
                AuthMode::Interactive(0),
                AppEvent::AuthTerminalSessionCreated {
                    auth_session_id: id.clone(),
                    terminal_session_id: "terminal".into(),
                    context: "prod".into(),
                    command: "aws".into(),
                },
            );
            announce(
                &state,
                AuthMode::Interactive(0),
                AppEvent::AuthUrlRequested {
                    context: "prod".into(),
                    url: "https://example.org/login".into(),
                    flow: "exec".into(),
                    session_id: Some(id.clone()),
                    redirect_uri: None,
                },
            );
        };
        show();
        assert!(matches!(
            events.try_recv(),
            Ok(AppEvent::AuthTerminalSessionCreated { .. })
        ));
        assert!(matches!(
            events.try_recv(),
            Ok(AppEvent::AuthUrlRequested { .. })
        ));
        state.cancel_auth_sessions_for_context("prod");
        let _next = state.create_auth_session("prod", "cloud", Some(0)).unwrap();
        show();
        assert!(events.try_recv().is_err(), "the previous flow came back");
    }

    fn plugin_with(entries: &[(&str, &str)]) -> ExecConfig {
        ExecConfig {
            command: Some(
                if cfg!(windows) {
                    r"C:\test\gke-gcloud-auth-plugin.exe"
                } else {
                    "/test/gke-gcloud-auth-plugin"
                }
                .into(),
            ),
            env: Some(
                entries
                    .iter()
                    .map(|&(name, value)| {
                        [("name".into(), name.into()), ("value".into(), value.into())].into()
                    })
                    .collect(),
            ),
            ..Default::default()
        }
    }

    async fn params(entries: &[(&str, &str)]) -> ExecTerminalParams {
        use std::path::Path;
        build_exec_terminal_params(
            &plugin_with(entries),
            Path::new("/shim/open"),
            Path::new("/shim/url"),
            Path::new("/shim/bin"),
            None,
            std::future::ready((Ok(Some("/kubectl/kubectl".into())), "/inherited".into())),
        )
        .await
        .unwrap()
    }

    /// The absolute plugin launches gcloud by name on both the first
    /// connection and renewal. The selected wrapper must stay in force.
    #[tokio::test]
    async fn an_exec_path_keeps_the_plugins_own_sdk_and_the_browser_hook() {
        let sep = crate::cli::PathResolver::separator();
        let path = format!("/chosen sdk{sep}/tools");
        let built = params(&[
            ("PATH", &path),
            ("BROWSER", "other"),
            ("K8S_GUI_AUTH_URL_FILE", "other"),
        ])
        .await;
        assert_eq!(built.env["PATH"], format!("/shim/bin{sep}{path}"));
        assert_eq!(built.env["BROWSER"], "/shim/open");
        assert_eq!(built.env["K8S_GUI_AUTH_URL_FILE"], "/shim/url");
    }

    /// An empty PATH is deliberate. Neither an inherited SDK nor an empty
    /// path component that searches the current directory belongs there.
    #[tokio::test]
    async fn an_exec_path_distinguishes_empty_from_absent() {
        assert_eq!(params(&[("PATH", "")]).await.env["PATH"], "/shim/bin");
        let sep = crate::cli::PathResolver::separator();
        assert_eq!(
            params(&[]).await.env["PATH"],
            format!("/shim/bin{sep}/kubectl{sep}/inherited")
        );
        assert_eq!(
            prepend_dir(std::path::Path::new("/shim/bin"), ""),
            "/shim/bin"
        );
    }

    /// Looking up kubectl may itself run a tool. An explicit search path
    /// must not depend on any installed tool answering a probe.
    #[tokio::test]
    async fn an_exec_path_does_not_probe_an_unrelated_installation() {
        use std::path::Path;
        let exec = plugin_with(&[("PATH", "/first"), ("PATH", "/chosen")]);
        let built = build_exec_terminal_params(
            &exec,
            Path::new("/shim/open"),
            Path::new("/shim/url"),
            Path::new("/shim/bin"),
            None,
            async { panic!("looked for kubectl despite an explicit PATH") },
        )
        .await
        .unwrap();
        assert_eq!(crate::commands::binaries::exec_path(&exec), Some("/chosen"));
        assert_eq!(
            built.env["PATH"],
            format!("/shim/bin{}/chosen", crate::cli::PathResolver::separator())
        );
    }

    /// Windows applies one environment key regardless of case, so
    /// duplicates must be resolved in file order before a map loses it.
    #[test]
    fn an_exec_path_obeys_windows_case_and_preserves_distinct_unix_names() {
        let plugin = plugin_with(&[
            ("PATH", "/first"),
            ("Path", "/second"),
            ("Browser", "earlier"),
        ]);
        let windows = plugin_env(&plugin, true);
        assert_eq!(windows["PATH"], "/second");
        assert!(!windows.contains_key("Path"));
        assert!(!windows.contains_key("Browser"));
        let unix = plugin_env(&plugin, false);
        assert_eq!(unix["PATH"], "/first");
        assert_eq!(unix["Path"], "/second");
        assert_eq!(unix["Browser"], "earlier");
    }

    /// Once the unordered PTY map is built, two spellings for one Windows
    /// variable would leave the tenant up to iteration order.
    #[test]
    fn an_exec_environment_keeps_only_the_last_windows_value_for_each_name() {
        let exec = plugin_with(&[
            ("AZURE_TENANT_ID", "first.example.org"),
            ("Azure_Tenant_Id", "last.example.org"),
            ("Example_Key", "first"),
            ("eXAMPLE_KEY", "last"),
        ]);
        let vars = plugin_env(&exec, true);
        assert_eq!(vars.len(), 2);
        assert_eq!(vars["AZURE_TENANT_ID"], "last.example.org");
        assert_eq!(vars["EXAMPLE_KEY"], "last");
    }

    /// Unix plugins can use both names independently. Repeated exact
    /// names still select the last entry in the file.
    #[test]
    fn an_exec_environment_preserves_distinct_unix_spellings() {
        let exec = plugin_with(&[
            ("AZURE_TENANT_ID", "old.example.org"),
            ("AZURE_TENANT_ID", "first.example.org"),
            ("Azure_Tenant_Id", "last.example.org"),
        ]);
        let vars = plugin_env(&exec, false);
        assert_eq!(vars.len(), 2);
        assert_eq!(vars["AZURE_TENANT_ID"], "first.example.org");
        assert_eq!(vars["Azure_Tenant_Id"], "last.example.org");
    }

    /// The PTY looks up its own command using the child's PATH. A
    /// directory meant only for kubectl's subcommands cannot supply kubectl.
    #[tokio::test]
    async fn an_exec_path_does_not_replace_the_program_that_hosts_the_plugin() {
        use std::path::Path;
        let host = tempfile::tempdir().unwrap();
        let child = tempfile::tempdir().unwrap();
        let name = if cfg!(windows) {
            "kubectl.exe"
        } else {
            "kubectl"
        };
        for dir in [host.path(), child.path()] {
            let file = dir.join(name);
            std::fs::write(&file, b"fixture").unwrap();
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt as _;
                std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o700)).unwrap();
            }
        }
        let path = child.path().to_str().unwrap();
        let mut exec = plugin_with(&[("PATH", path)]);
        exec.command = Some(name.into());
        exec.args = Some(vec!["oidc-login".into(), "get-token".into()]);
        let built = build_exec_terminal_params(
            &exec,
            Path::new("/shim/open"),
            Path::new("/shim/url"),
            Path::new("/shim/bin"),
            None,
            std::future::ready((Ok(Some(host.path().join(name))), String::new())),
        )
        .await
        .unwrap();
        assert_eq!(Path::new(&built.command), host.path().join(name));
        assert_eq!(
            built.env["PATH"],
            format!("/shim/bin{}{path}", crate::cli::PathResolver::separator())
        );
        let host_path = host.path().to_str().unwrap();
        assert_eq!(
            Path::new(&pin_launcher(name, None, host_path).unwrap()),
            host.path().join(name)
        );
        let custom = host.path().join("custom-kubectl");
        assert_eq!(
            Path::new(&pin_launcher(name, Some(&custom), host_path).unwrap()),
            custom
        );
    }

    /// A failed program lookup must not leave the PTY a bare command
    /// it could resolve against a different environment.
    #[tokio::test]
    async fn an_exec_path_never_delegates_a_missing_launcher_to_the_child() {
        use std::path::Path;
        let mut exec = plugin_with(&[("PATH", "/child")]);
        exec.command = Some("rubick-missing-launcher".into());
        let result = build_exec_terminal_params(
            &exec,
            Path::new("/shim/open"),
            Path::new("/shim/url"),
            Path::new("/shim/bin"),
            None,
            std::future::ready((Ok(None), String::new())),
        )
        .await;
        assert!(matches!(
            result,
            Err(Error::Plugin(crate::error::PluginError::NotFound(_)))
        ));
    }

    async fn with_kubectl(
        exec: &ExecConfig,
        configured: Option<&str>,
        resolved: Result<PathBuf>,
        user_path: &str,
    ) -> Result<ExecTerminalParams> {
        use std::path::Path;
        let mut settings = crate::config::AppConfig::default();
        settings.cli_paths.kubectl_path = configured.map(str::to_owned);
        let manager = CliToolManager::new(KubectlTool::new(settings.into()));
        build_exec_terminal_params(
            exec,
            Path::new("/shim/open"),
            Path::new("/shim/url"),
            Path::new("/shim/bin"),
            None,
            std::future::ready((exec_kubectl(&manager, resolved), user_path.into())),
        )
        .await
    }

    fn refused() -> Error {
        Error::Plugin(crate::error::PluginError::NotFound(
            "configured kubectl".into(),
        ))
    }

    /// kubectl searches beside the selected installation first, but a
    /// plugin-specific PATH (even empty) excludes that directory.
    #[tokio::test]
    async fn an_exec_path_checks_the_same_plugin_location_as_the_terminal() {
        let dir = tempfile::tempdir().unwrap();
        let other = tempfile::tempdir().unwrap();
        let selected = dir.path().join("custom-kubectl");
        let plugin = dir.path().join("kubectl-rubick_adjacent_fixture");
        std::fs::write(&plugin, b"fixture").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            std::fs::set_permissions(&plugin, std::fs::Permissions::from_mode(0o700)).unwrap();
        }
        let user = other.path().to_str().unwrap();
        for path in [None, Some(""), Some(user)] {
            let mut exec = plugin_with(&path.map(|p| ("PATH", p)).into_iter().collect::<Vec<_>>());
            exec.command = Some("kubectl".into());
            exec.args = Some(vec!["rubick-adjacent-fixture".into(), "get-token".into()]);
            let built = with_kubectl(&exec, selected.to_str(), Ok(selected.clone()), user)
                .await
                .unwrap();
            let lookup = std::env::split_paths(&built.env["PATH"])
                .skip(1)
                .collect::<Vec<_>>();
            assert_eq!(lookup.contains(&dir.path().to_path_buf()), path.is_none());
            let checked = check_kubectl_plugin(&exec, &built);
            if path.is_none() {
                checked.expect("the first directory in the actual search path contains the plugin");
            } else {
                assert!(matches!(
                    checked,
                    Err(Error::Plugin(crate::error::PluginError::NotFound(_)))
                ));
            }
        }
    }

    /// A literal kubectl path wins over the installation in Settings
    /// when choosing the directory for its subcommands too.
    #[tokio::test]
    async fn an_exec_path_starts_beside_the_literal_kubectl() {
        let dir = tempfile::tempdir().unwrap();
        let other = tempfile::tempdir().unwrap();
        let mut exec = plugin_with(&[]);
        exec.command = Some(dir.path().join("kubectl").to_string_lossy().into_owned());
        let configured = other.path().join("custom-kubectl");
        let built = with_kubectl(&exec, configured.to_str(), Ok(configured.clone()), "/tools")
            .await
            .unwrap();
        let lookup = std::env::split_paths(&built.env["PATH"])
            .skip(1)
            .collect::<Vec<_>>();
        assert_eq!(lookup, [dir.path(), std::path::Path::new("/tools")]);
    }

    /// A working second copy cannot take over when the selected one fails.
    #[tokio::test]
    async fn a_kubectl_choice_keeps_the_managers_refusal_even_with_a_second_copy() {
        let dir = tempfile::tempdir().unwrap();
        let name = if cfg!(windows) {
            "kubectl.exe"
        } else {
            "kubectl"
        };
        let backup = dir.path().join(name);
        std::fs::write(&backup, b"fixture").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            std::fs::set_permissions(&backup, std::fs::Permissions::from_mode(0o700)).unwrap();
        }
        let parent = dir.path().to_str().unwrap();
        let mut exec = plugin_with(&[("PATH", "/plugins")]);
        exec.command = Some(name.into());
        let automatic = with_kubectl(&exec, None, Err(refused()), parent)
            .await
            .unwrap();
        assert_eq!(std::path::Path::new(&automatic.command), backup);
        for has_path in [true, false] {
            if !has_path {
                exec.env = None;
            }
            let result = with_kubectl(&exec, Some("/vendor/chosen"), Err(refused()), parent).await;
            assert!(
                matches!(result, Err(Error::Plugin(crate::error::PluginError::NotFound(reason))) if reason == "configured kubectl")
            );
        }
    }

    /// The configured file does not have to be called kubectl even when
    /// the plugin inherits the application's helper search path.
    #[tokio::test]
    async fn a_kubectl_choice_uses_the_named_file_without_a_child_path() {
        let dir = tempfile::tempdir().unwrap();
        let selected = dir.path().join("custom-kubectl");
        let mut exec = plugin_with(&[]);
        exec.command = Some("kubectl".into());
        let built = with_kubectl(&exec, selected.to_str(), Ok(selected.clone()), "/tools")
            .await
            .unwrap();
        assert_eq!(std::path::Path::new(&built.command), selected);
    }

    /// An absolute kubeconfig command takes priority over an unrelated
    /// manager failure, including when it is itself named kubectl.
    #[tokio::test]
    async fn a_kubectl_choice_leaves_an_explicit_command_alone() {
        let dir = tempfile::tempdir().unwrap();
        let selected = dir.path().join("kubectl");
        let mut exec = plugin_with(&[]);
        exec.command = Some(selected.to_string_lossy().into_owned());
        let built = with_kubectl(&exec, Some("/unavailable"), Err(refused()), "/tools")
            .await
            .unwrap();
        assert_eq!(std::path::Path::new(&built.command), selected);
    }

    /// A second SDK alongside kubectl cannot take over a configured cloud login.
    #[tokio::test]
    async fn a_plugin_reply_uses_the_selected_sdk_before_the_one_beside_kubectl() {
        use std::{env, path::Path};
        let selected = env::join_paths(["/chosen", "/system"])
            .unwrap()
            .into_string()
            .unwrap();
        let shim = Path::new("/shim/bin");
        let from =
            |params: ExecTerminalParams| env::split_paths(&params.env["PATH"]).collect::<Vec<_>>();
        let chosen = params(&[("PATH", &selected)]).await;
        assert_eq!(
            from(chosen),
            [shim, Path::new("/chosen"), Path::new("/system")]
        );
        let ordinary = params(&[]).await;
        assert_eq!(
            from(ordinary),
            [shim, Path::new("/kubectl"), Path::new("/inherited")]
        );
    }

    fn replied(answer: &serde_json::Value, exit: Option<i32>) -> (bool, bool) {
        let state = AppState::new().unwrap();
        state.set_current_context(Some("prod".into()));
        let mut events = state.subscribe();
        let (id, mut cancel) = state.create_auth_session("prod", "exec", Some(0)).unwrap();
        let mut auth_info = AuthInfo::default();
        let result = finish_terminal(
            &state,
            &mut cancel,
            id.clone(),
            "prod",
            &mut auth_info,
            &serde_json::to_vec(answer).unwrap(),
            exit,
        );
        let AppEvent::AuthFlowCompleted {
            session_id,
            success,
            ..
        } = events.try_recv().expect("completion")
        else {
            panic!("a terminal reply must finish the sign-in");
        };
        assert_eq!(session_id, id);
        assert!(events.try_recv().is_err());
        assert!(state.auth_sessions.is_empty());
        assert_eq!(auth_info.token.is_some(), result.is_ok());
        (result.is_ok(), success)
    }

    /// The toast must carry the same verdict as the credentials used for the connection.
    #[tokio::test]
    async fn a_plugin_reply_is_validated_before_the_success_event() {
        use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
        let header = URL_SAFE_NO_PAD.encode(br#"{"alg":"RS256"}"#);
        let past = URL_SAFE_NO_PAD.encode(br#"{"exp":1}"#);
        for token in [
            "",
            "  ",
            "broken\u{7f}",
            &format!("{header}.!.x"),
            &format!("{header}.{past}.x"),
        ] {
            assert_eq!(
                replied(&serde_json::json!({"status":{"token":token}}), Some(0)),
                (false, false)
            );
        }
        assert_eq!(
            replied(
                &serde_json::json!({"status":{"token":"console padded"}}),
                Some(0)
            ),
            (true, true)
        );
    }

    /// A command that exits with failure cannot authenticate by printing a previous status first.
    #[tokio::test]
    async fn a_plugin_reply_from_a_failed_process_never_reports_success() {
        assert_eq!(
            replied(&serde_json::json!({"status":{"token":"opaque"}}), Some(1)),
            (false, false)
        );
    }

    /// A closed terminal can have buffered a reply without obtaining the process's exit status.
    #[tokio::test]
    async fn a_plugin_reply_requires_a_confirmed_successful_exit() {
        assert_eq!(
            replied(&serde_json::json!({"status":{"token":"fixture"}}), None),
            (false, false)
        );
    }

    /// An expired external deadline matters even if the token itself is opaque.
    #[tokio::test]
    async fn a_plugin_reply_with_a_past_expiration_cannot_start_a_session() {
        assert_eq!(
            replied(
                &serde_json::json!({"status":{"token":"opaque", "expirationTimestamp":"2001-01-01T00:00:00Z"}}),
                Some(0)
            ),
            (false, false)
        );
    }

    /// A failed reply must dismiss the plug-in pane before a fallback can open.
    #[tokio::test]
    async fn a_cloud_login_always_finishes_a_visible_plugin_even_with_a_broken_answer() {
        let state = AppState::new().unwrap();
        state.set_current_context(Some("prod".into()));
        let mut events = state.subscribe();
        for answer in [
            "provider unavailable",
            r#"{"kind":"ExecCredential"}"#,
            "",
            r#"{"status":{}}"#,
            r#"{"status":{"clientCertificateData":" ", "clientKeyData":" "}}"#,
        ] {
            let (id, mut cancel) = state.create_auth_session("prod", "exec", Some(0)).unwrap();
            let result = finish_terminal(
                &state,
                &mut cancel,
                id.clone(),
                "prod",
                &mut AuthInfo::default(),
                answer.as_bytes(),
                Some(0),
            );
            assert!(result.is_err());
            assert!(state.auth_sessions.is_empty());
            assert!(
                matches!(events.try_recv(), Ok(AppEvent::AuthFlowCompleted { session_id, context, success: false, .. })
                if session_id == id && context == "prod"),
                "missing completion for {answer:?}"
            );
            assert!(events.try_recv().is_err(), "more than one completion");
        }
    }

    /// Window cleanup can win after `TerminalClosed` but before its pending output is read.
    #[test]
    fn a_late_terminal_reply_keeps_the_reason_the_window_was_closed() {
        let state = AppState::new().unwrap();
        state.set_current_context(Some("prod".into()));
        let (id, mut cancel) = state.create_auth_session("prod", "exec", Some(0)).unwrap();
        state
            .stop_auth_session(&id, AuthError::WindowFailed)
            .unwrap();
        let error = finish_terminal(
            &state,
            &mut cancel,
            id,
            "prod",
            &mut AuthInfo::default(),
            b"",
            Some(1),
        )
        .unwrap_err();
        assert_eq!(
            serde_json::to_value(crate::client::ConnectFailure::of(&error)).unwrap(),
            "signInWindowFailed"
        );
    }

    /// The caller that cancelled an attempt has already told the window.
    #[tokio::test]
    async fn a_cloud_login_ignores_late_plugin_output_after_cancellation_and_during_renewal() {
        let state = AppState::new().unwrap();
        state.set_current_context(Some("prod".into()));
        let mut events = state.subscribe();
        for mode in [AuthMode::InteractiveCli(0), AuthMode::SilentCli] {
            let (id, mut cancel) = state
                .create_auth_session("prod", "exec", mode.generation())
                .unwrap();
            if mode.is_seen() {
                assert_eq!(
                    state.cancel_auth_sessions_for_context("prod"),
                    std::slice::from_ref(&id)
                );
            }
            let result = finish_terminal(
                &state,
                &mut cancel,
                id,
                "prod",
                &mut AuthInfo::default(),
                b"unreadable",
                Some(1),
            );
            let error = result.unwrap_err();
            let kind = serde_json::to_value(crate::client::ConnectFailure::of(&error)).unwrap();
            assert_eq!(
                kind,
                if mode.is_seen() {
                    "signInCancelled"
                } else {
                    "signIn"
                }
            );
            assert!(events.try_recv().is_err());
            assert!(state.auth_sessions.is_empty());
        }
    }
}

#[cfg(test)]
mod inject_tests {
    use super::should_inject_kubelogin_timeout;

    fn args(strs: &[&str]) -> Vec<String> {
        strs.iter().map(std::string::ToString::to_string).collect()
    }

    /// The Azure executable shares its name with the OIDC plug-in but rejects its flags.
    #[test]
    fn a_cloud_login_does_not_pass_oidc_timeout_to_azure_kubelogin() {
        for options in [
            args(&["get-token", "-l", "azurecli"]),
            args(&["get-token", "--login=azurecli"]),
            args(&["get-token", "--server-id", "aks"]),
        ] {
            assert!(!should_inject_kubelogin_timeout("kubelogin", &options));
        }
    }

    #[test]
    fn injects_for_standalone_kubelogin() {
        assert!(should_inject_kubelogin_timeout(
            "kubelogin",
            &args(&["get-token", "--oidc-issuer-url=https://x"]),
        ));
    }

    #[test]
    fn injects_for_kubectl_oidc_login_plugin_binary() {
        // When the kubeconfig lists the plugin binary directly
        // (`command: kubectl-oidc_login`).
        assert!(should_inject_kubelogin_timeout(
            "kubectl-oidc_login",
            &args(&["get-token", "--oidc-issuer-url=https://x"]),
        ));
    }

    #[test]
    fn injects_for_kubectl_oidc_login_subcommand_form() {
        // Most kubeconfigs in the wild use `command: kubectl` +
        // `args: ["oidc-login", "get-token", …]`. kubectl just
        // re-execs the plugin, but our flag injection has to land
        // on the args list before kubectl hands it off.
        assert!(should_inject_kubelogin_timeout(
            "kubectl",
            &args(&["oidc-login", "get-token", "--oidc-issuer-url=https://x",]),
        ));
    }

    /// kubectl.exe hands the timeout to oidc-login just like kubectl does.
    #[test]
    fn a_kubectl_exe_subcommand_gets_the_oidc_timeout_only_for_login() {
        let login = args(&["oidc-login", "get-token"]);
        for command in ["kubectl.exe", "/vendor/kubectl.exe"] {
            assert!(should_inject_kubelogin_timeout(command, &login));
            assert!(!should_inject_kubelogin_timeout(
                command,
                &args(&["get", "pods"])
            ));
        }
        assert_eq!(
            should_inject_kubelogin_timeout("KuBeCtL.EXE", &login),
            cfg!(windows)
        );
    }

    #[test]
    fn detects_by_basename_when_command_is_full_path() {
        assert!(should_inject_kubelogin_timeout(
            "/opt/homebrew/bin/kubelogin",
            &args(&["get-token"]),
        ));
        assert!(should_inject_kubelogin_timeout(
            "/usr/local/bin/kubectl-oidc_login",
            &args(&["get-token"]),
        ));
    }

    #[test]
    fn skips_when_user_set_explicit_timeout_with_equals() {
        assert!(!should_inject_kubelogin_timeout(
            "kubelogin",
            &args(&["get-token", "--authentication-timeout-sec=300"]),
        ));
    }

    #[test]
    fn skips_when_user_set_explicit_timeout_with_space() {
        // The `--flag VALUE` form is just as legal as `--flag=VALUE`
        // and shows up in real kubeconfigs.
        assert!(!should_inject_kubelogin_timeout(
            "kubelogin",
            &args(&["get-token", "--authentication-timeout-sec", "300"]),
        ));
    }

    #[test]
    fn skips_unrelated_exec_plugins() {
        // gke / aws / oci / any corporate plugin won't recognise
        // --authentication-timeout-sec and would crash on it. The
        // outer 30-min cap is the right fallback for these.
        assert!(!should_inject_kubelogin_timeout(
            "gke-gcloud-auth-plugin",
            &args(&[]),
        ));
        assert!(!should_inject_kubelogin_timeout(
            "aws-iam-authenticator",
            &args(&["token", "-i", "my-cluster"]),
        ));
        assert!(!should_inject_kubelogin_timeout(
            "oci",
            &args(&["ce", "cluster", "generate-token"]),
        ));
    }

    #[test]
    fn skips_kubectl_with_non_oidc_subcommand() {
        // `command: kubectl` + something other than `oidc-login` is
        // not a kubelogin invocation. Don't poison those args.
        assert!(!should_inject_kubelogin_timeout(
            "kubectl",
            &args(&["get", "pods"]),
        ));
    }

    #[test]
    fn skips_when_args_are_empty_for_bare_kubectl() {
        // Edge case — `command: kubectl` with no args at all isn't
        // a plugin call.
        assert!(!should_inject_kubelogin_timeout("kubectl", &args(&[])));
    }
}

#[cfg(test)]
mod preview_tests {
    use super::{preview_bytes, AUTH_FLOW_TIMEOUT_SECS};

    /// A truncated or ill-typed reply can expose a short value twice,
    /// once through serde's reason and once through the stdout preview.
    #[test]
    fn failed_exec_credentials_never_quote_the_payload() {
        for reply in [
            r#"{"status":{"token":"tiny-value"#,
            r#"{"status":"tiny-value"}"#,
            r#"{"clientKeyData":"tiny-value"}"#,
        ] {
            let Err(error) = super::read_terminal(reply.as_bytes(), Some(1)) else {
                panic!("malformed credentials were accepted");
            };
            let message = error.to_string();
            assert!(!message.contains("tiny-value"));
            assert!(message.contains("exit code 1"));
        }
    }

    #[test]
    // Constant on purpose: the point is to fail the moment somebody lowers
    // the timeout, and the message needs both values in it.
    #[allow(clippy::assertions_on_constants)]
    fn auth_flow_timeout_is_large_enough_to_outlast_any_reasonable_plugin() {
        // Deliberately NOT pinned against a specific plugin's current
        // default. The invariant asserted instead: the timeout is large
        // enough that a plugin with a *reasonable* internal one
        // (kubelogin's 180 s, AWS IAM's ~10 min) always gets to print its
        // own diagnostic and exit before our killer fires.
        //
        // 15 minutes is the conservative lower bound. A plugin with a
        // longer default is doing something exotic, and whoever hits that
        // should bump the constant intentionally rather than hide the
        // regression behind a passing test.
        const MIN_REASONABLE_TIMEOUT_SECS: u64 = 15 * 60;
        assert!(
            AUTH_FLOW_TIMEOUT_SECS >= MIN_REASONABLE_TIMEOUT_SECS,
            "auth flow timeout is {AUTH_FLOW_TIMEOUT_SECS}s, too short \
             to safely outlast common exec-plugin internal timeouts. \
             Bump AUTH_FLOW_TIMEOUT_SECS to at least \
             {MIN_REASONABLE_TIMEOUT_SECS}s (see its doc-comment for why)."
        );
    }

    #[test]
    fn prints_printable_ascii_as_is() {
        assert_eq!(preview_bytes(b"hello", 100), "\"hello\"");
    }

    #[test]
    fn escapes_common_control_chars() {
        assert_eq!(preview_bytes(b"a\nb\rc\td", 100), "\"a\\nb\\rc\\td\"");
    }

    #[test]
    fn escapes_non_printable_bytes_as_hex() {
        // PTY init sequences are often non-printable. Hex escape lets
        // a human eyeball "\\x1b[0m" and recognise it.
        assert_eq!(
            preview_bytes(&[0x1b, b'[', b'0', b'm'], 100),
            "\"\\x1b[0m\""
        );
    }

    #[test]
    fn escapes_backslash_and_double_quote() {
        assert_eq!(preview_bytes(b"a\"b\\c", 100), "\"a\\\"b\\\\c\"");
    }

    #[test]
    fn truncates_with_suffix_when_over_limit() {
        // Spaced, so the length is what is being measured and not the
        // credential masking — an unbroken run of 250 characters is a
        // credential as far as this can tell, and is reported as one.
        let data = b"x ".repeat(125);
        let preview = preview_bytes(&data, 200);
        assert!(
            preview.ends_with("(+50 more bytes)"),
            "expected truncation suffix; got {preview:?}"
        );
        assert!(preview.starts_with(&format!("\"{}", "x ".repeat(100))));
    }

    /// The plugin's stdout reaches `rubick.log`, which outlives the run and
    /// which Diagnostics invites the reader to send. A preview of an
    /// `ExecCredential` the extractor choked on must carry the shape and not
    /// the token. Fails if the preview stops going through the one door.
    #[test]
    fn a_preview_of_the_plugins_stdout_carries_no_token() {
        let token = "e".repeat(3794);
        let preview = preview_bytes(
            format!(r#"{{"kind":"ExecCredential","status":{{"token":"{token}"}}}}"#).as_bytes(),
            8192,
        );

        assert!(
            !preview.contains(&token),
            "the token reached the log: {preview}"
        );
        assert!(preview.contains("<3794 characters>"), "{preview}");
        assert!(preview.contains("ExecCredential"), "{preview}");
    }

    #[test]
    fn reproduces_a_realistic_6_byte_pty_payload() {
        // The actual production failure: 6 bytes of stdout, no JSON. This
        // payload is a guess at them — "\\x1b[0m\\n" (ANSI reset + newline)
        // is 5 — and the preview has to let a human see it at a glance.
        // Adjust it if the real bytes turn out different; at least we
        // will know.
        let bytes = b"\x1b[0m\n";
        let preview = preview_bytes(bytes, 200);
        assert_eq!(preview, "\"\\x1b[0m\\n\"");
    }
}
