//! OIDC interactive authentication: spin up a localhost listener,
//! emit the auth URL to the frontend, exchange the callback code for
//! a token via `OidcAuth`.

use super::AuthMode;
use crate::auth::kubeconfig_tokens::TokenFile;
use crate::auth::{AuthProvider as _, AuthResult, OidcAuth};
use crate::client::K8sClientManager;
use crate::error::{AuthError, Error, Result};
use crate::state::{AppEvent, AppState, AuthOutcome};
use base64::Engine as _;
use kube::config::AuthProviderConfig;
use std::collections::HashMap;
use std::sync::{Arc, Weak};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::sync::watch;
use tokio::time::Duration;
use url::Url;

const OIDC_CALLBACK_BUFFER_SIZE: usize = 4096;

/// The loopback ports an OIDC client is likely to have been registered with.
///
/// A redirect URI must be registered before the provider will redirect to it,
/// so a random port can never be right — Dex answers `Unregistered
/// redirect_uri` and the browser shows that instead of a login (#67). These
/// two are `kubectl oidc-login`'s `--listen-address` defaults, which is what
/// whoever set the provider up configured, and whose kubeconfig this reads.
const REDIRECT_PORTS: [u16; 2] = [8000, 18000];

/// A listener on a port the provider is likely to accept a redirect to.
///
/// Falls back to a port from the kernel only if both are busy. That still
/// works for a provider that honours RFC 8252 — any loopback port for a
/// native app, which is what Google does — and for one that does not, the
/// browser at least says which URI was refused.
/// Headroom before an `exp` is treated as spent, so a token that dies in
/// flight is not sent in the first place.
const TOKEN_SKEW_SECS: i64 = 60;

/// The `exp` claim of a JWT, read without verifying anything.
///
/// The signature is the API server's business. All this decides is whether a
/// token is worth sending, so anything unreadable simply reads as spent.
/// When the token says it stops working, or `None` for one that is not a JWT
/// or does not say.
///
/// Reads through `cred::read_jwt` rather than decoding again: a token damaged
/// by the console it was drawn on must not look merely undated here while the
/// exec path refuses it, or the same token is judged two ways.
pub(crate) fn expiry_of(token: &str) -> Option<chrono::DateTime<chrono::Utc>> {
    match super::cred::read_jwt(token) {
        super::cred::TokenReading::Jwt { expires_at } => expires_at,
        super::cred::TokenReading::Opaque | super::cred::TokenReading::Damaged { .. } => None,
    }
}

pub(crate) fn still_usable(token: &str) -> bool {
    expiry_of(token)
        .is_some_and(|exp| exp > chrono::Utc::now() + chrono::Duration::seconds(TOKEN_SKEW_SECS))
}

async fn exchange(
    limit: Duration,
    provider: impl std::future::Future<Output = Result<AuthResult>>,
) -> Result<AuthResult> {
    tokio::time::timeout(limit, provider)
        .await
        .map_err(|_| refresh_timeout())?
}

fn registration<'s>(
    lifecycle: &'s parking_lot::Mutex<()>,
    context: &str,
    mode: AuthMode,
    latest: impl FnOnce(u64) -> bool,
) -> Result<Option<parking_lot::MutexGuard<'s, ()>>> {
    let Some(generation) = mode.generation() else {
        return Ok(None);
    };
    let guard = lifecycle.lock();
    if !latest(generation) {
        return Err(Error::NotConnected(context.to_owned()));
    }
    Ok(Some(guard))
}

async fn refreshed<G>(
    manager: &K8sClientManager,
    user: &str,
    provider: &AuthProviderConfig,
    check: impl FnOnce(&crate::client::LoadedKubeconfig) -> Result<G>,
) -> Result<Option<AuthResult>> {
    let config = &provider.config;
    let (Some(refresh), Some(issuer), Some(client)) = (
        config.get("refresh-token").filter(|t| !t.is_empty()),
        config.get("idp-issuer-url"),
        config.get("client-id"),
    ) else {
        return Ok(None);
    };
    refresh_in_file(manager, user, provider, check, async {
        let auth = OidcAuth::new(
            issuer.clone(),
            client.clone(),
            config.get("client-secret").cloned(),
            parse_scopes(config),
        )
        .with_idp_ca(idp_ca(config));
        let spent = AuthResult {
            token: String::new(),
            expires_at: None,
            refresh_token: Some(refresh.clone()),
            token_type: "Bearer".to_string(),
        };
        auth.refresh(&spent).await
    })
    .await
}

#[derive(Clone)]
enum Reply {
    Issued(Arc<AuthResult>),
    Declined,
    TimedOut,
    Unconfirmed,
}

impl Reply {
    fn result(self) -> Result<Option<AuthResult>> {
        match self {
            Self::Issued(fresh) => Ok(Some(Arc::unwrap_or_clone(fresh))),
            Self::Declined => Ok(None),
            Self::TimedOut => Err(refresh_timeout()),
            Self::Unconfirmed => Err(Error::Auth(AuthError::Kubeconfig(
                "Saving the renewed OIDC credentials could not be confirmed. Check the kubeconfig and sign in again.".into(),
            ))),
        }
    }
}

fn refresh_timeout() -> Error {
    Error::Timeout("The OIDC provider did not finish renewing the session in time.".into())
}

struct Rotation {
    target: TokenFile,
    done: watch::Sender<Option<Reply>>,
}

enum Turn {
    Exchange(Arc<Rotation>),
    Wait(watch::Receiver<Option<Reply>>),
}

impl Rotation {
    fn register(target: TokenFile) -> Result<Turn> {
        // Only the active task owns a snapshot. A cancelled owner closes
        // every waiter and the registry cannot keep its credentials alive.
        static ACTIVE: parking_lot::Mutex<Vec<Weak<Rotation>>> =
            parking_lot::Mutex::new(Vec::new());
        let mut active = ACTIVE.lock();
        active.retain(|entry| entry.strong_count() > 0);
        for pending in active.iter().filter_map(Weak::upgrade) {
            if pending.target.shares_rotation(&target)? {
                return Ok(Turn::Wait(pending.done.subscribe()));
            }
        }
        let current = Arc::new(Self {
            target,
            done: watch::Sender::new(None),
        });
        active.push(Arc::downgrade(&current));
        Ok(Turn::Exchange(current))
    }
}

async fn refresh_in_file<G>(
    manager: &K8sClientManager,
    user: &str,
    provider: &AuthProviderConfig,
    check: impl FnOnce(&crate::client::LoadedKubeconfig) -> Result<G>,
    request: impl std::future::Future<Output = Result<AuthResult>>,
) -> Result<Option<AuthResult>> {
    let turn = {
        let mut loaded = manager.selection().await;
        let target = TokenFile::prepare(manager, &mut loaded, user, provider);
        let _registration = check(&loaded)?;
        let Some(target) = target else {
            return Ok(None);
        };
        Rotation::register(target)?
    };
    let current = match turn {
        Turn::Exchange(current) => current,
        Turn::Wait(mut reply) => {
            let received = reply
                .wait_for(Option::is_some)
                .await
                .ok()
                .and_then(|value| value.clone())
                .unwrap_or(Reply::Unconfirmed);
            return received.result();
        }
    };
    let answer = match exchange(
        Duration::from_secs(super::exec::SILENT_FLOW_TIMEOUT_SECS),
        request,
    )
    .await
    {
        Ok(fresh) => {
            if current.target.save(manager, &fresh).await.is_ok() {
                Reply::Issued(Arc::new(fresh))
            } else {
                Reply::Unconfirmed
            }
        }
        Err(Error::Timeout(_)) => Reply::TimedOut,
        Err(_) => Reply::Declined,
    };
    current.done.send_replace(Some(answer.clone()));
    drop(current);
    answer.result()
}

/// The provider's CA, as the kubeconfig gives it: inline base64 first, then a
/// path on disk. Both are keys `kubectl` reads, and a self-hosted provider
/// behind a private CA is unreachable without one.
fn idp_ca(config: &HashMap<String, String>) -> Option<Vec<u8>> {
    if let Some(encoded) = config.get("idp-certificate-authority-data") {
        return base64::engine::general_purpose::STANDARD
            .decode(encoded.trim())
            .ok();
    }
    std::fs::read(config.get("idp-certificate-authority")?).ok()
}

fn redirect_uri_for(port: u16) -> String {
    format!("http://localhost:{port}")
}

async fn bind_redirect() -> Result<TcpListener> {
    for port in REDIRECT_PORTS {
        if let Ok(listener) = TcpListener::bind(("127.0.0.1", port)).await {
            return Ok(listener);
        }
    }
    Ok(TcpListener::bind(("127.0.0.1", 0)).await?)
}

pub(super) async fn run_oidc_login(
    state: &AppState,
    context: &str,
    user: &str,
    provider: &AuthProviderConfig,
    mode: AuthMode,
) -> Result<(AuthResult, bool)> {
    let config = &provider.config;

    // `kubectl` never opens a browser for this kind of user: it sends the
    // `id-token` sitting in the file until that expires, and only then reaches
    // for the refresh token. Opening a browser first asks the provider to have
    // registered a redirect URI that this config never needed — which is how a
    // cluster somebody uses daily through kubectl answered
    // "Unregistered redirect_uri" here.
    if let Some(token) = config.get("id-token").filter(|token| still_usable(token)) {
        return Ok((
            AuthResult {
                token: token.clone(),
                expires_at: expiry_of(token),
                refresh_token: config.get("refresh-token").cloned(),
                token_type: "Bearer".to_string(),
            },
            false,
        ));
    }

    // The token is spent, and `kubectl` would now trade the refresh token for
    // a new one without a browser in sight. Do the same — but settle where the
    // result will be written *first*. Dex invalidates a refresh token the
    // moment it is spent, so refreshing without being able to write the
    // replacement back would leave the file holding a dead token and break the
    // `kubectl` beside us. No single file to write means no refresh.
    let manager = &state.client_manager;
    if let Some(result) = refreshed(manager, user, provider, |loaded| {
        let guard = registration(&state.cluster_lifecycle, context, mode, |generation| {
            state.is_latest_connect_generation(generation)
        })?;
        manager.check_oidc_login(loaded, context, user, provider, mode)?;
        Ok(guard)
    })
    .await?
    {
        return Ok((result, false));
    }

    // Past here the only way left is a browser. The two paths above — an
    // id-token still in date, and the refresh token spent for a new one — are
    // exactly the two that need no person.
    if !mode.is_seen() {
        return Err(Error::Auth(AuthError::NeedsPerson(
            "the stored tokens are spent".to_string(),
        )));
    }

    let issuer_url = config
        .get("idp-issuer-url")
        .ok_or_else(|| Error::Auth(AuthError::Oidc("Missing issuer URL".to_string())))?
        .clone();
    let client_id = config
        .get("client-id")
        .ok_or_else(|| Error::Auth(AuthError::Oidc("Missing client ID".to_string())))?
        .clone();
    let client_secret = config.get("client-secret").cloned();
    let scopes = parse_scopes(config);

    let auth =
        OidcAuth::new(issuer_url, client_id, client_secret, scopes).with_idp_ca(idp_ca(config));
    let listener = bind_redirect().await?;
    let redirect_port = listener.local_addr()?.port();
    // `http://localhost:<port>`, exactly — host and path included.
    //
    // A provider matches redirect URIs by string (RFC 6749 §3.1.2.3), so the
    // port alone is not enough: `kubectl oidc-login` sends
    // `redirect_uri=http://localhost:8000` — host `localhost`, no path — and
    // Keycloak, Okta and Entra reject anything else (Dex is lenient). The
    // listener stays on 127.0.0.1, as kubelogin's does, and the parser reads
    // the query off whatever path arrives.
    let redirect_uri = redirect_uri_for(redirect_port);

    let auth_url = auth.generate_auth_url(&redirect_uri).await?;
    let Some((session_id, mut cancel_rx)) =
        state.create_auth_session(context, "oidc", mode.generation())
    else {
        return Err(Error::Auth(AuthError::Cancelled));
    };

    state.announce_auth(AppEvent::AuthUrlRequested {
        context: context.to_string(),
        url: auth_url.url.clone(),
        flow: "oidc".to_string(),
        session_id: Some(session_id.clone()),
        redirect_uri: Some(redirect_uri.clone()),
    });

    let callback_fut = wait_for_oidc_callback(listener);
    tokio::pin!(callback_fut);

    let callback_result = tokio::select! {
        biased;
        reason = &mut cancel_rx => {
            return Err(Error::Auth(reason.unwrap_or(AuthError::Cancelled)));
        }
        result = &mut callback_fut => result,
        () = tokio::time::sleep(Duration::from_mins(3)) => {
            state.finish_auth_session(&session_id, &mut cancel_rx)?;
            // A provider that refuses the redirect never reaches this
            // listener, so the wait simply runs out — and the reader is
            // looking at the browser's "Unregistered redirect_uri" with no
            // idea what to do. Name the URI their client has to allow.
            let message = format!(
                "Authentication timed out. If the browser said the redirect \
                 was not registered, add {redirect_uri} to this client's \
                 allowed redirect URIs."
            );
            state.emit(AppEvent::AuthFlowCompleted {
                session_id,
                context: context.to_string(),
                success: false,
                why: Some(AuthOutcome::Said { text: message.clone() }),
            });
            return Err(Error::Timeout(message));
        }
    };

    let callback = match callback_result {
        Ok(callback) => callback,
        Err(err) => {
            state.finish_auth_session(&session_id, &mut cancel_rx)?;
            state.emit(AppEvent::AuthFlowCompleted {
                session_id,
                context: context.to_string(),
                success: false,
                why: Some(AuthOutcome::Said {
                    text: err.to_string(),
                }),
            });
            return Err(err);
        }
    };

    if callback.state != auth_url.state {
        state.finish_auth_session(&session_id, &mut cancel_rx)?;
        state.emit(AppEvent::AuthFlowCompleted {
            session_id,
            context: context.to_string(),
            success: false,
            why: Some(AuthOutcome::StateMismatch),
        });
        return Err(Error::Auth(AuthError::Oidc(
            "OIDC state mismatch".to_string(),
        )));
    }

    let exchanged = tokio::select! {
        biased;
        reason = &mut cancel_rx => return Err(Error::Auth(reason.unwrap_or(AuthError::Cancelled))),
        answer = auth.exchange_code(&callback.code, &redirect_uri, &auth_url.code_verifier) => answer,
    };

    state.finish_auth_session(&session_id, &mut cancel_rx)?;
    state.emit(AppEvent::AuthFlowCompleted {
        session_id,
        context: context.to_string(),
        success: exchanged.is_ok(),
        why: exchanged.as_ref().err().map(|err| AuthOutcome::Said {
            text: err.to_string(),
        }),
    });

    exchanged.map(|result| (result, true))
}

fn parse_scopes(config: &HashMap<String, String>) -> Vec<String> {
    config
        .get("extra-scopes")
        .map(|scopes| {
            scopes
                .split([',', ' '])
                .filter(|s| !s.trim().is_empty())
                .map(|s| s.trim().to_string())
                .collect::<Vec<String>>()
        })
        .unwrap_or_default()
}

struct OidcCallback {
    code: String,
    state: String,
}

async fn wait_for_oidc_callback(listener: TcpListener) -> Result<OidcCallback> {
    let (mut socket, _) = listener.accept().await?;
    let mut buf = [0u8; OIDC_CALLBACK_BUFFER_SIZE];
    let n = socket.read(&mut buf).await?;
    if n == 0 {
        return Err(Error::Auth(AuthError::Oidc(
            "OIDC callback empty".to_string(),
        )));
    }
    let request = String::from_utf8_lossy(&buf[..n]);
    let path = request
        .lines()
        .next()
        .and_then(|line| line.split_whitespace().nth(1))
        .unwrap_or("/");
    let url = Url::parse(&format!("http://localhost{path}"))
        .map_err(|e| Error::Auth(AuthError::Oidc(format!("OIDC callback parse failed: {e}"))))?;

    let mut code = None;
    let mut state = None;
    for (key, value) in url.query_pairs() {
        if key == "code" {
            code = Some(value.to_string());
        }
        if key == "state" {
            state = Some(value.to_string());
        }
    }

    let body = "<html><body>Authentication complete. You can close this window.</body></html>";
    let response = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: {}\r\n\r\n{}",
        body.len(),
        body
    );
    let _ = socket.write_all(response.as_bytes()).await;

    let code = code.ok_or_else(|| Error::Auth(AuthError::Oidc("Missing code".to_string())))?;
    let state = state.ok_or_else(|| Error::Auth(AuthError::Oidc("Missing state".to_string())))?;

    Ok(OidcCallback { code, state })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The provider can stop after its headers. The schedule must get a
    /// timeout instead of waiting forever for the rest of the response.
    #[tokio::test]
    async fn a_refresh_stops_waiting_for_a_provider_that_never_answers() {
        let result = tokio::time::timeout(
            Duration::from_secs(1),
            exchange(Duration::ZERO, std::future::pending()),
        )
        .await;
        assert!(matches!(result, Ok(Err(Error::Timeout(_)))));
    }

    /// A JWT shaped the way a provider issues one, expiring `secs` from now.
    /// Only the payload matters here — nothing verifies the other two parts.
    /// A token shaped like the ones a provider actually issues: three
    /// base64url segments, the first of them the JWT header naming `alg`.
    /// The header is what `cred::read_jwt` decides on, so a fixture that
    /// only spells the word would be judged not-a-JWT and would stop
    /// exercising the path it was written for.
    fn token_expiring_in(secs: i64) -> String {
        let exp = (chrono::Utc::now() + chrono::Duration::seconds(secs)).timestamp();
        let b64 = |raw: &[u8]| base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(raw);
        format!(
            "{}.{}.{}",
            b64(br#"{"alg":"RS256","typ":"JWT"}"#),
            b64(format!(r#"{{"sub":"a@b.c","exp":{exp}}}"#).as_bytes()),
            b64(&[7u8; 256])
        )
    }

    #[test]
    fn reads_the_expiry_a_provider_stamped() {
        let token = token_expiring_in(3600);
        let exp = expiry_of(&token).expect("exp");
        let left = (exp - chrono::Utc::now()).num_seconds();
        assert!((3500..=3600).contains(&left), "{left}s left");
    }

    /// The whole point: a config carrying a live token must not send anybody
    /// to a browser, because the redirect URI it would need was never
    /// registered — `kubectl` works on exactly this config without one.
    #[test]
    fn a_live_token_is_used_as_it_stands() {
        assert!(still_usable(&token_expiring_in(3600)));
    }

    /// The behavioural half: the issuer here is an address nothing listens on,
    /// so anything that reached for the network would fail. Returning the token
    /// is the proof that no browser and no round trip happen at all.
    #[tokio::test]
    async fn a_live_token_skips_the_browser_entirely() {
        let token = token_expiring_in(3600);
        let provider = AuthProviderConfig {
            name: "oidc".to_string(),
            config: HashMap::from([
                (
                    "idp-issuer-url".to_string(),
                    "http://127.0.0.1:1/dex".to_string(),
                ),
                ("client-id".to_string(), "kubernetes".to_string()),
                ("id-token".to_string(), token.clone()),
                ("refresh-token".to_string(), "refresh".to_string()),
            ]),
            other: std::collections::BTreeMap::default(),
        };
        let state = AppState::new().expect("state");
        let (result, browser) =
            run_oidc_login(&state, "ctx", "alice", &provider, AuthMode::Interactive(0))
                .await
                .expect("a live token needs no provider");
        assert!(!browser);
        assert_eq!(result.token, token);
        assert_eq!(result.refresh_token.as_deref(), Some("refresh"));
    }

    /// A background renewal has nobody to send to a browser, so it has to
    /// stop at the last step that needs one and say that is why — not reach
    /// for the provider and report whatever the network said instead.
    #[tokio::test]
    async fn a_silent_renewal_stops_where_a_person_would_be_needed() {
        let provider = AuthProviderConfig {
            name: "oidc".to_string(),
            config: HashMap::from([
                (
                    "idp-issuer-url".to_string(),
                    "http://127.0.0.1:1/dex".to_string(),
                ),
                ("client-id".to_string(), "kubernetes".to_string()),
                ("id-token".to_string(), token_expiring_in(-60)),
            ]),
            other: std::collections::BTreeMap::default(),
        };
        let state = AppState::new().expect("state");
        let err = run_oidc_login(&state, "ctx", "alice", &provider, AuthMode::Silent)
            .await
            .expect_err("a spent token cannot be renewed without a person");
        // The variant, not the wording: `auth::renew` decides whether to tell
        // the reader a sign-in is coming by matching on exactly this.
        assert!(
            matches!(err, Error::Auth(AuthError::NeedsPerson(_))),
            "the reason has to be the missing person, not the unreachable issuer: {err}"
        );
    }

    /// A provider that answers discovery and refuses every code.
    async fn refusing_provider() -> String {
        provider_answering(
            "400 Bad Request",
            r#"{"error":"invalid_grant"}"#.to_string(),
        )
        .await
    }

    /// A provider that answers discovery, and its token endpoint with `body`.
    async fn provider_answering(status: &'static str, body: String) -> String {
        local_provider(status, body, None).await
    }

    async fn local_provider(
        status: &'static str,
        body: String,
        mut hold: Option<tokio::sync::oneshot::Sender<()>>,
    ) -> String {
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.expect("bind");
        let issuer = format!("http://{}", listener.local_addr().expect("addr"));
        let base = issuer.clone();
        tokio::spawn(async move {
            while let Ok((mut socket, _)) = listener.accept().await {
                let mut buf = [0u8; 4096];
                let n = socket.read(&mut buf).await.unwrap_or(0);
                let (status, body) = if buf[..n].starts_with(b"GET") {
                    let endpoints = format!(
                        r#"{{"authorization_endpoint":"{base}/auth","token_endpoint":"{base}/token"}}"#
                    );
                    ("200 OK", endpoints)
                } else {
                    if let Some(started) = hold.take() {
                        let _ = started.send(());
                        while socket.read(&mut buf).await.unwrap_or(0) > 0 {}
                        break;
                    }
                    (status, body.clone())
                };
                let answer = format!(
                    "HTTP/1.1 {status}\r\ncontent-type: application/json\r\n\
                     content-length: {}\r\nconnection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = socket.write_all(answer.as_bytes()).await;
            }
        });
        issuer
    }

    /// An implicit cancellation must not follow Superseded with a second toast.
    #[tokio::test]
    async fn a_cloud_login_replacing_a_plugin_only_reports_superseded_once() {
        let provider = AuthProviderConfig {
            name: "oidc".to_string(),
            config: HashMap::from([
                ("idp-issuer-url".to_string(), refusing_provider().await),
                ("client-id".to_string(), "kubernetes".to_string()),
            ]),
            other: std::collections::BTreeMap::default(),
        };
        let state = AppState::new().expect("state");
        state.set_current_context(Some("ctx".into()));
        let mut events = state.subscribe();
        let replace = async {
            let AppEvent::AuthUrlRequested {
                session_id: Some(id),
                ..
            } = tokio::time::timeout(Duration::from_secs(5), events.recv())
                .await
                .expect("the request arrived")
                .expect("a request")
            else {
                panic!("no request")
            };
            assert_eq!(
                state.cancel_auth_sessions_for_context("ctx"),
                std::slice::from_ref(&id)
            );
            state.emit(AppEvent::AuthFlowCancelled {
                session_id: id,
                context: "ctx".into(),
                why: Some(AuthOutcome::Superseded),
            });
        };
        let (result, ()) = tokio::join!(
            run_oidc_login(&state, "ctx", "alice", &provider, AuthMode::Interactive(0)),
            replace
        );
        let Err(error) = result else {
            panic!("a cancelled login returned a session");
        };
        assert_eq!(
            serde_json::to_value(crate::client::ConnectFailure::of(&error)).unwrap(),
            "signInCancelled"
        );
        assert!(matches!(
            events.try_recv(),
            Ok(AppEvent::AuthFlowCancelled {
                why: Some(AuthOutcome::Superseded),
                ..
            })
        ));
        assert!(events.try_recv().is_err(), "duplicate cancellation");
    }

    /// The callback arrived and the token endpoint refused its code: a wrong
    /// client secret, a skewed clock. With no terminal event the "sign-in
    /// started" toast stayed up ten minutes over a connect that had already
    /// failed, and the session was left for the next connect to call cancelled.
    #[tokio::test]
    async fn a_code_the_provider_refuses_ends_the_sign_in_out_loud() {
        finish_in_browser(refusing_provider().await, None).await;
    }

    /// The browser can return while the provider still holds the connection open.
    #[tokio::test]
    async fn cancel_after_the_browser_returns_does_not_wait_for_the_provider() {
        let (start, started) = tokio::sync::oneshot::channel();
        let issuer = local_provider("200 OK", String::new(), Some(start)).await;
        tokio::time::timeout(
            Duration::from_secs(5),
            finish_in_browser(issuer, Some(started)),
        )
        .await
        .expect("cancellation was held up by the provider");
    }

    async fn finish_in_browser(issuer: String, cancel: Option<tokio::sync::oneshot::Receiver<()>>) {
        let provider = AuthProviderConfig {
            name: "oidc".to_string(),
            config: HashMap::from([
                ("idp-issuer-url".to_string(), issuer),
                ("client-id".to_string(), "kubernetes".to_string()),
                ("id-token".to_string(), token_expiring_in(-60)),
            ]),
            other: std::collections::BTreeMap::default(),
        };
        let state = AppState::new().expect("state");
        state.set_current_context(Some("ctx".to_string()));
        let mut events = state.subscribe();
        let cancelling = cancel.is_some();
        let browser = async {
            let AppEvent::AuthUrlRequested {
                url, redirect_uri, ..
            } = events.recv().await.expect("the sign-in begins")
            else {
                panic!("the first event is the sign-in's url");
            };
            let query = |url: &str, key: &str| {
                let url = Url::parse(url).expect("url");
                let found = url.query_pairs().find(|(name, _)| name == key);
                found.map(|(_, value)| value.to_string())
            };
            let sent = query(&url, "state").expect("state");
            let port = Url::parse(&redirect_uri.expect("redirect"))
                .expect("redirect url")
                .port()
                .expect("port");
            let mut socket = tokio::net::TcpStream::connect(("127.0.0.1", port))
                .await
                .expect("the redirect listens");
            let callback = format!("GET /?code=abc&state={sent} HTTP/1.1\r\n\r\n");
            socket.write_all(callback.as_bytes()).await.expect("sent");
            let _ = socket.read(&mut [0u8; 512]).await;
            if let Some(started) = cancel {
                started.await.expect("the provider received a request");
                assert_eq!(state.cancel_auth_sessions_for_context("ctx").len(), 1);
            }
        };

        let (result, ()) = tokio::join!(
            run_oidc_login(&state, "ctx", "alice", &provider, AuthMode::Interactive(0)),
            browser
        );

        if cancelling {
            assert!(matches!(result, Err(Error::Auth(AuthError::Cancelled))));
            assert!(
                events.try_recv().is_err(),
                "cancellation is already reported"
            );
            assert!(state.auth_sessions.is_empty());
            return;
        }
        assert!(result.is_err(), "the code was refused");
        let ended = events.try_recv();
        assert!(
            matches!(
                ended,
                Ok(AppEvent::AuthFlowCompleted {
                    success: false,
                    why: Some(AuthOutcome::Said { .. }),
                    ..
                })
            ),
            "{ended:?}"
        );
        assert!(state.auth_sessions.is_empty(), "no session is left behind");
    }

    /// Two pinned files, the user in the second: `KUBECONFIG=a:b kubectl`
    /// refreshes that user without a word. Looked for in the first file
    /// only, the refresh token was never spent and every token lifetime
    /// ended at the sign-in screen.
    #[tokio::test]
    async fn a_user_from_the_second_pinned_file_is_refreshed_in_that_file() {
        let fresh = token_expiring_in(3600);
        let issuer = provider_answering(
            "200 OK",
            format!(
                r#"{{"access_token":"a","token_type":"Bearer","id_token":"{fresh}","refresh_token":"next"}}"#
            ),
        )
        .await;
        let dir = tempfile::tempdir().expect("tempdir");
        let first = dir.path().join("a");
        let second = dir.path().join("b");
        let other = "apiVersion: v1\nkind: Config\nclusters: [{name: c, cluster: {server: 'https://test.invalid'}}]\ncontexts: [{name: ctx, context: {cluster: c, user: second-file-user}}]\nusers:\n- name: somebody-else\n  user: {}\n";
        std::fs::write(&first, other).expect("write");
        std::fs::write(
            &second,
            format!(
                "apiVersion: v1\nkind: Config\nusers:\n- name: second-file-user\n  user:\n    \
                 auth-provider:\n      name: oidc\n      config:\n        \
                 client-id: kubernetes\n        id-token: spent\n        \
                 idp-issuer-url: {issuer}\n        refresh-token: once\n"
            ),
        )
        .expect("write");
        let state = AppState::new().expect("state");
        state
            .client_manager
            .load_kubeconfig_resolved(vec![first.clone(), second.clone()])
            .await
            .expect("both files load");
        install_test_sessions(&state.client_manager, &["ctx"]).await;
        let provider = AuthProviderConfig {
            name: "oidc".to_string(),
            config: HashMap::from([
                ("idp-issuer-url".to_string(), issuer),
                ("client-id".to_string(), "kubernetes".to_string()),
                ("id-token".to_string(), "spent".to_string()),
                ("refresh-token".to_string(), "once".to_string()),
            ]),
            other: std::collections::BTreeMap::default(),
        };

        let (result, browser) = run_oidc_login(
            &state,
            "ctx",
            "second-file-user",
            &provider,
            AuthMode::Silent,
        )
        .await
        .expect("refreshed without a person");

        assert!(!browser);
        assert_eq!(result.token, fresh);
        let written = std::fs::read_to_string(&second).expect("read");
        assert!(written.contains(&format!("id-token: {fresh}")), "{written}");
        assert!(written.contains("refresh-token: next"), "{written}");
        assert_eq!(std::fs::read_to_string(&first).expect("read"), other);
    }

    /// A browser or another client can sign a different user in under the same name.
    #[tokio::test]
    async fn a_refresh_cannot_spend_or_replace_credentials_for_another_login() {
        let issuer = String::from("https://issuer.example");
        let old = HashMap::from([
            ("idp-issuer-url".into(), issuer.clone()),
            ("client-id".into(), "kubernetes".into()),
            ("id-token".into(), "before".into()),
            ("refresh-token".into(), "first".into()),
        ]);
        let original = format!("users:\n- name: test\n  user:\n    auth-provider:\n      name: oidc\n      config:\n        client-id: kubernetes\n        idp-issuer-url: {issuer}\n        id-token: different\n        refresh-token: second\n");
        let file = tempfile::NamedTempFile::new().unwrap();
        std::fs::write(file.path(), &original).unwrap();
        let manager = K8sClientManager::new();
        manager
            .load_kubeconfig_from_path(file.path().to_owned())
            .await
            .unwrap();
        let provider = AuthProviderConfig {
            name: "oidc".into(),
            config: old,
            other: std::collections::BTreeMap::new(),
        };
        let reply = refresh_in_file(&manager, "test", &provider, |_| Ok(()), async {
            panic!("a different provider's token must not be spent");
        })
        .await
        .unwrap();
        let after = std::fs::read_to_string(file.path()).unwrap();
        assert!(after == original, "a later login was overwritten");
        assert!(reply.is_none());
    }

    fn account(name: &str) -> String {
        format!("- name: {name}\n  user:\n    auth-provider:\n      name: oidc\n      config:\n        id-token: {name}-old\n        refresh-token: {name}-once\n")
    }

    fn provider_for(name: &str) -> AuthProviderConfig {
        AuthProviderConfig {
            name: "oidc".into(),
            config: HashMap::from([
                ("id-token".into(), format!("{name}-old")),
                ("refresh-token".into(), format!("{name}-once")),
            ]),
            other: std::collections::BTreeMap::new(),
        }
    }

    fn next_pair(name: &str) -> AuthResult {
        AuthResult {
            token: format!("{name}-new"),
            refresh_token: Some(format!("{name}-next")),
            token_type: "Bearer".into(),
            expires_at: None,
        }
    }

    /// Two providers reply from the same initial file. Neither exchange
    /// may hold the selection lock while waiting for the other to start.
    #[tokio::test]
    async fn a_refresh_shares_a_pinned_file_with_another_in_flight_rotation() {
        let dir = tempfile::tempdir().unwrap();
        let first = dir.path().join("first");
        let second = dir.path().join("second");
        let original = format!("users:\n{}{}", account("alice"), account("bob"));
        std::fs::write(&first, "users: []\n").unwrap();
        std::fs::write(&second, &original).unwrap();
        let manager = K8sClientManager::new();
        manager
            .load_kubeconfig_resolved(vec![first.clone(), second.clone()])
            .await
            .unwrap();
        let both = tokio::sync::Barrier::new(2);
        let rotate = async |name: &str| {
            refresh_in_file(&manager, name, &provider_for(name), |_| Ok(()), async {
                both.wait().await;
                Ok(next_pair(name))
            })
            .await
            .unwrap()
            .expect("a unique and writable user")
        };
        tokio::time::timeout(Duration::from_secs(2), async {
            tokio::join!(rotate("alice"), rotate("bob"));
        })
        .await
        .expect("neither exchange waits under the write lock");
        let expected = original.replace("-old", "-new").replace("-once", "-next");
        assert!(
            std::fs::read_to_string(second).unwrap() == expected,
            "both rotations must be saved"
        );
        assert_eq!(std::fs::read_to_string(first).unwrap(), "users: []\n");
    }

    async fn shared_sessions(path: &std::path::Path) -> K8sClientManager {
        shared_login(path, None).await
    }

    async fn shared_login(path: &std::path::Path, issuer: Option<&str>) -> K8sClientManager {
        let mut alice = account("alice");
        if let Some(issuer) = issuer {
            use std::fmt::Write as _;
            writeln!(
                alice,
                "        client-id: kubernetes\n        idp-issuer-url: {issuer}"
            )
            .unwrap();
        }
        let file = format!(
            "clusters: [{{name: c, cluster: {{server: 'https://test.invalid'}}}}]\n\
             contexts:\n\
             - {{name: one, context: {{cluster: c, user: alice}}}}\n\
             - {{name: two, context: {{cluster: c, user: alice}}}}\n\
             - {{name: separate, context: {{cluster: c, user: bob}}}}\n\
             users:\n{}{}",
            alice,
            alice.replacen("name: alice", "name: bob", 1)
        );
        std::fs::write(path, file).unwrap();
        let manager = K8sClientManager::new();
        manager
            .load_kubeconfig_from_path(path.into())
            .await
            .unwrap();
        install_test_sessions(&manager, &["one", "two", "separate"]).await;
        manager
    }

    async fn install_test_sessions(manager: &K8sClientManager, contexts: &[&str]) {
        let loaded = manager.loaded().await;
        let config = loaded.checked().unwrap();
        let mut anonymous = config.clone();
        anonymous.auth_infos.clear();
        let client = K8sClientManager::prepared_client(contexts[0], anonymous)
            .await
            .unwrap();
        for &context in contexts {
            let source = crate::client::watch::entry(config, context).unwrap();
            let identity = crate::client::watch::oidc(config, context);
            let bound = loaded.bind_oidc(context, identity);
            manager.install_from(context, client.clone(), None, Some(source), bound, None);
        }
    }

    /// Two can finish its probe after one has started rotating. A replacement
    /// of an already captured client must not inherit the same approval.
    #[tokio::test]
    async fn a_rotation_includes_new_sessions_and_excludes_replaced_clients() {
        let dir = tempfile::tempdir().unwrap();
        let manager = shared_sessions(&dir.path().join("config")).await;
        manager.disconnect("two");
        let mut fresh = next_pair("alice");
        fresh.token = token_expiring_in(3600);
        refresh_in_file(
            &manager,
            "alice",
            &provider_for("alice"),
            |_| Ok(()),
            async {
                install_test_sessions(&manager, &["one", "two"]).await;
                Ok(fresh)
            },
        )
        .await
        .unwrap()
        .expect("confirmed rotation");
        assert!(matches!(
            manager.renewal_config("one").await,
            Err(Error::NotConnected(_))
        ));
        assert!(matches!(
            manager.connected_cli_target("one").await,
            Err(Error::NotConnected(_))
        ));
        manager
            .renewal_config("two")
            .await
            .expect("a new session still owns this pair");
        manager.connected_cli_target("two").await.unwrap();
        manager.connected_process_target("two").await.unwrap();
    }

    /// Starting may still describe a cancelled attempt. The one-use pair
    /// must remain on disk without ever being sent to the provider.
    #[tokio::test]
    async fn a_rotation_checks_the_live_generation_before_spending_the_pair() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config");
        let manager = shared_sessions(&path).await;
        let original = std::fs::read(&path).unwrap();
        manager.selection().await.for_attempt("one", 4).unwrap();
        let lifecycle = parking_lot::Mutex::new(());
        let mode = AuthMode::Interactive(4);
        let provider = provider_for("alice");
        let requested = std::cell::Cell::new(false);
        let result = refresh_in_file(
            &manager,
            "alice",
            &provider,
            |loaded| {
                let guard = registration(&lifecycle, "one", mode, |generation| generation == 5)?;
                manager.check_oidc_login(loaded, "one", "alice", &provider, mode)?;
                Ok(guard)
            },
            async {
                requested.set(true);
                Ok(next_pair("alice"))
            },
        )
        .await;
        assert!(!requested.get(), "a superseded attempt spent the pair");
        assert!(matches!(result, Err(Error::NotConnected(_))));
        assert!(
            std::fs::read(path).unwrap() == original,
            "the cancelled login wrote to disk"
        );
        assert!(
            registration(&lifecycle, "one", AuthMode::Silent, |_| panic!(
                "a timer has no generation"
            ))
            .unwrap()
            .is_none()
        );
        let live = registration(&lifecycle, "one", AuthMode::Interactive(5), |g| g == 5).unwrap();
        assert!(live.is_some() && lifecycle.try_lock().is_none());
    }

    /// A browser can issue a working token without replacing the expired
    /// one on disk. A later external sign-in is a different case entirely.
    #[tokio::test]
    async fn a_browser_session_needs_a_person_only_while_its_original_login_remains() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config");
        let manager = shared_sessions(&path).await;
        let original = std::fs::read_to_string(&path)
            .unwrap()
            .replace("        refresh-token: alice-once\n", "");
        std::fs::write(&path, &original).unwrap();
        manager
            .load_kubeconfig_from_path(path.clone())
            .await
            .unwrap();
        let loaded = manager.loaded().await;
        let entry = crate::client::watch::entry(loaded.checked().unwrap(), "two").unwrap();
        let issued = Some(crate::client::watch::OidcStamp::new(
            Some("browser-only"),
            None,
        ));
        manager.install_from(
            "two",
            manager.get_client("two").unwrap(),
            None,
            Some(entry),
            loaded.bind_browser_oidc("two", issued),
            None,
        );
        assert!(matches!(
            manager.renewal_config("two").await,
            Err(Error::Auth(AuthError::NeedsPerson(_)))
        ));
        assert!(matches!(
            manager.connected_cli_target("two").await,
            Err(Error::NotConnected(_))
        ));
        for other in [
            original.replace("alice-old", "external"),
            original.replace("test.invalid", "new.invalid"),
        ] {
            std::fs::write(&path, other).unwrap();
            manager
                .load_kubeconfig_from_path(path.clone())
                .await
                .unwrap();
            assert!(matches!(
                manager.renewal_config("two").await,
                Err(Error::NotConnected(_))
            ));
        }
        let copy = dir.path().join("other");
        std::fs::write(&copy, &original).unwrap();
        manager.load_kubeconfig_from_path(copy).await.unwrap();
        assert!(matches!(
            manager.renewal_config("two").await,
            Err(Error::NotConnected(_))
        ));
    }

    /// Merge picks the first definition for reading, but even identical
    /// claimants cannot authorize a write to either file.
    #[tokio::test]
    async fn a_browser_session_tracks_the_first_definition_without_authorizing_a_write() {
        let dir = tempfile::tempdir().unwrap();
        let first = dir.path().join("first");
        let second = dir.path().join("second");
        let manager = shared_sessions(&first).await;
        let original = std::fs::read_to_string(&first).unwrap();
        std::fs::write(&second, &original).unwrap();
        let pair = vec![first.clone(), second.clone()];
        manager
            .load_kubeconfig_resolved(pair.clone())
            .await
            .unwrap();
        let issued = Some(crate::client::watch::OidcStamp::new(
            Some("browser-only"),
            None,
        ));
        let source = {
            let mut loaded = manager.selection().await;
            assert!(loaded.user_file("alice").is_none());
            assert!(
                TokenFile::prepare(&manager, &mut loaded, "alice", &provider_for("alice"))
                    .is_none()
            );
            let (_, entry) = loaded.for_attempt("two", 7).unwrap();
            assert!(loaded.may_land("two", 7, entry, issued, true).unwrap());
            manager.install_from(
                "two",
                manager.get_client("two").unwrap(),
                None,
                Some(entry),
                loaded.bind_browser_oidc("two", issued),
                None,
            );
            entry
        };
        let copy = dir.path().join("copy");
        std::fs::write(&copy, &original).unwrap();
        let mut changed = manager.loaded().await;
        changed.load(vec![copy.clone(), second.clone()]).unwrap();
        assert!(!changed.may_land("two", 7, source, issued, true).unwrap());
        changed.load(vec![first.clone(), copy]).unwrap();
        assert!(changed.may_land("two", 7, source, issued, true).unwrap());
        assert!(matches!(
            manager.renewal_config("two").await,
            Err(Error::Auth(AuthError::NeedsPerson(_)))
        ));
        std::fs::write(&first, original.replace("alice-old", "other-login")).unwrap();
        manager.load_kubeconfig_resolved(pair).await.unwrap();
        assert!(matches!(
            manager.renewal_config("two").await,
            Err(Error::NotConnected(_))
        ));
        std::fs::write(&first, &original).unwrap();
        manager
            .load_kubeconfig_resolved(vec![second, first])
            .await
            .unwrap();
        let loaded = manager.loaded().await;
        assert!(loaded.user_file("alice").is_none());
        assert!(!loaded.may_land("two", 7, source, issued, true).unwrap());
        assert!(matches!(
            manager.renewal_config("two").await,
            Err(Error::NotConnected(_))
        ));
    }

    async fn rotating_login(path: &std::path::Path) -> AppState {
        let fresh = token_expiring_in(3600);
        let issuer = provider_answering(
            "200 OK",
            format!(r#"{{"access_token":"a","token_type":"Bearer","id_token":"{fresh}","refresh_token":"next"}}"#),
        ).await;
        let mut state = AppState::new().unwrap();
        state.client_manager = Arc::new(shared_login(path, Some(&issuer)).await);
        state
    }

    /// The first exchange can finish after the second timer took its snapshot.
    #[tokio::test]
    async fn a_refresh_that_missed_the_exchange_can_retry_without_asking_for_a_person() {
        let dir = tempfile::tempdir().unwrap();
        let state = rotating_login(&dir.path().join("config")).await;
        let manager = &state.client_manager;
        let (old, mode) = manager.renewal_config("two").await.unwrap();
        let fresh = crate::auth::prepare_kubeconfig_for_context(&state, old.clone(), "one", mode)
            .await
            .unwrap();
        let retry = crate::auth::prepare_kubeconfig_for_context(&state, old, "two", mode).await;
        assert!(matches!(retry, Err(Error::NotConnected(_))));
        let (new, mode) = manager.renewal_config("two").await.unwrap();
        let next = crate::auth::prepare_kubeconfig_for_context(&state, new, "two", mode)
            .await
            .unwrap();
        assert!(next.oidc.is_some() && next.oidc == fresh.oidc);
    }

    /// A newly selected copy must not spend the original session's one-use token.
    #[tokio::test]
    async fn a_refresh_rechecks_the_user_file_before_contacting_the_provider() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("first");
        let other = dir.path().join("other");
        let state = rotating_login(&path).await;
        let manager = &state.client_manager;
        let (old, mode) = manager.renewal_config("two").await.unwrap();
        let original = std::fs::read(&path).unwrap();
        std::fs::write(&other, &original).unwrap();
        manager
            .load_kubeconfig_from_path(other.clone())
            .await
            .unwrap();
        let result = crate::auth::prepare_kubeconfig_for_context(&state, old, "two", mode).await;
        assert!(
            std::fs::read(&other).unwrap() == original,
            "the second file changed"
        );
        assert!(matches!(result, Err(Error::NotConnected(_))));
    }

    /// A successful /version is no reason to adopt another file's matching pair.
    #[tokio::test]
    async fn a_refresh_and_an_initial_login_cannot_land_on_a_copy_of_the_user_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("first");
        let other = dir.path().join("other");
        let manager = shared_sessions(&path).await;
        let (file, entry) = manager.selection().await.for_attempt("one", 7).unwrap();
        let issued = crate::client::watch::oidc(&file, "one");
        let deadline = crate::client::CredentialDeadline {
            at: chrono::Utc::now(),
            entry,
        };
        std::fs::copy(&path, &other).unwrap();
        manager.load_kubeconfig_from_path(other).await.unwrap();
        let moved = manager.loaded().await;
        assert!(manager
            .renewal_source(&moved, "one", deadline, None, None)
            .unwrap()
            .is_none());
        assert!(!moved.may_land("one", 7, entry, issued, false).unwrap());
        manager.load_kubeconfig_from_path(path).await.unwrap();
        let original = manager.loaded().await;
        assert_eq!(
            manager
                .renewal_source(&original, "one", deadline, None, None)
                .unwrap(),
            Some(entry)
        );
        assert!(original.may_land("one", 7, entry, issued, false).unwrap());
    }

    /// The second timer can wake after the first has spent the shared credential.
    #[tokio::test]
    async fn a_refresh_keeps_both_sessions_usable_after_the_exchange_has_finished() {
        for rotate in [true, false] {
            let dir = tempfile::tempdir().unwrap();
            let manager = shared_sessions(&dir.path().join("config")).await;
            let mut fresh = next_pair("alice");
            fresh.token = token_expiring_in(3600);
            if !rotate {
                fresh.refresh_token = None;
            }
            let expected = crate::client::watch::OidcStamp::new(
                Some(&fresh.token),
                Some(if rotate { "alice-next" } else { "alice-once" }),
            );
            refresh_in_file(
                &manager,
                "alice",
                &provider_for("alice"),
                |_| Ok(()),
                async { Ok(fresh) },
            )
            .await
            .unwrap()
            .expect("a confirmed rotation");
            let (current, _) = manager.renewal_config("two").await.unwrap();
            assert_eq!(crate::client::watch::oidc(&current, "two"), Some(expected));
            for context in ["two", "one"] {
                manager.connected_cli_target(context).await.unwrap();
                manager.connected_process_target(context).await.unwrap();
                manager.renewal_config(context).await.unwrap();
            }
            manager.renewal_config("separate").await.unwrap();
            manager.connected_cli_target("separate").await.unwrap();
        }
    }

    /// Equal tokens in another file or behind a replacement cluster are not proof.
    #[tokio::test]
    async fn a_refresh_cannot_confirm_a_different_file_or_a_rebound_context() {
        for moved in [true, false] {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("config");
            let manager = shared_sessions(&path).await;
            let original = std::fs::read_to_string(&path).unwrap();
            let selected = if moved {
                let other = dir.path().join("other");
                std::fs::write(&other, &original).unwrap();
                manager
                    .load_kubeconfig_from_path(other.clone())
                    .await
                    .unwrap();
                other
            } else {
                std::fs::write(&path, original.replace("test.invalid", "new.invalid")).unwrap();
                path.clone()
            };
            refresh_in_file(
                &manager,
                "alice",
                &provider_for("alice"),
                |_| Ok(()),
                async { Ok(next_pair("alice")) },
            )
            .await
            .unwrap()
            .expect("the new selection can rotate its own login");
            let updated = std::fs::read_to_string(selected).unwrap();
            std::fs::write(&path, updated.replace("new.invalid", "test.invalid")).unwrap();
            manager.load_kubeconfig_from_path(path).await.unwrap();
            assert!(matches!(
                manager.connected_cli_target("two").await,
                Err(Error::NotConnected(_))
            ));
            assert!(matches!(
                manager.renewal_config("two").await,
                Err(Error::NotConnected(_))
            ));
        }
    }

    /// Two contexts may name the same user. A rotating provider can revoke
    /// the first reply as soon as somebody spends the original token again.
    #[tokio::test]
    async fn a_refresh_spends_one_shared_pair_only_once_for_overlapping_contexts() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config");
        let original = format!("users:\n{}", account("alice"));
        std::fs::write(&path, &original).unwrap();
        let manager = K8sClientManager::new();
        manager
            .load_kubeconfig_from_path(path.clone())
            .await
            .unwrap();
        let requests = std::cell::Cell::new(0);
        let provider = provider_for("alice");
        let renew = || {
            refresh_in_file(&manager, "alice", &provider, |_| Ok(()), async {
                requests.set(requests.get() + 1);
                tokio::task::yield_now().await;
                Ok(next_pair("alice"))
            })
        };
        let (one, two) = tokio::join!(renew(), renew());
        assert_eq!(requests.get(), 1);
        let first = one.unwrap().unwrap();
        let other = two.unwrap().unwrap();
        assert!(first.token == other.token && first.refresh_token == other.refresh_token);
        let expected = original.replace("-old", "-new").replace("-once", "-next");
        assert!(
            std::fs::read_to_string(path).unwrap() == expected,
            "the only reply must be durable"
        );
        assert!(renew().await.unwrap().is_none());
        assert_eq!(requests.get(), 1, "the old pair cannot be spent later");
    }

    /// A cancelled exchange must release waiters. Another provider under
    /// the same name must not receive the original exchange's reply.
    #[tokio::test]
    async fn a_refresh_shares_neither_an_unconfirmed_reply_nor_a_different_identity() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config");
        let original = format!("users:\n{}", account("alice"));
        std::fs::write(&path, &original).unwrap();
        let manager = K8sClientManager::new();
        manager
            .load_kubeconfig_from_path(path.clone())
            .await
            .unwrap();
        let provider = provider_for("alice");
        let mut owner = Box::pin(refresh_in_file(
            &manager,
            "alice",
            &provider,
            |_| Ok(()),
            std::future::pending(),
        ));
        assert!(futures::poll!(&mut owner).is_pending());
        let mut waiter = Box::pin(refresh_in_file(
            &manager,
            "alice",
            &provider,
            |_| Ok(()),
            async {
                panic!("a second exchange started");
            },
        ));
        assert!(futures::poll!(&mut waiter).is_pending());

        let later = original.replace("alice-once", "other-login");
        std::fs::write(&path, &later).unwrap();
        let mut changed = provider_for("alice");
        changed
            .config
            .insert("refresh-token".into(), "other-login".into());
        let mut other = Box::pin(refresh_in_file(
            &manager,
            "alice",
            &changed,
            |_| Ok(()),
            async {
                panic!("a conflicting rotation started");
            },
        ));
        assert!(matches!(
            futures::poll!(&mut other),
            std::task::Poll::Ready(Err(Error::Auth(AuthError::Kubeconfig(_))))
        ));
        drop(owner);
        let released = tokio::time::timeout(Duration::from_secs(1), waiter)
            .await
            .unwrap();
        assert!(matches!(
            released,
            Err(Error::Auth(AuthError::Kubeconfig(_)))
        ));
        assert!(
            std::fs::read_to_string(path).unwrap() == later,
            "the newer login must remain untouched"
        );
    }

    /// A later login, or a new claimant in a different file, cannot be
    /// overwritten or reported as a successful refresh.
    #[tokio::test]
    async fn a_refresh_reports_a_change_during_exchange_before_publishing_the_pair() {
        let dir = tempfile::tempdir().unwrap();
        let first = dir.path().join("first");
        let second = dir.path().join("second");
        let original = format!("users:\n{}", account("alice"));
        for duplicate in [false, true] {
            std::fs::write(&first, "users: []\n").unwrap();
            std::fs::write(&second, &original).unwrap();
            let manager = K8sClientManager::new();
            manager
                .load_kubeconfig_resolved(vec![first.clone(), second.clone()])
                .await
                .unwrap();
            let later = original.replace("-old", "-signed-in");
            let result = refresh_in_file(
                &manager,
                "alice",
                &provider_for("alice"),
                |_| Ok(()),
                async {
                    std::fs::write(if duplicate { &first } else { &second }, &later).unwrap();
                    Ok(next_pair("alice"))
                },
            )
            .await;
            assert!(matches!(result, Err(Error::Auth(AuthError::Kubeconfig(_)))));
            let kept = std::fs::read_to_string(&second).unwrap();
            let expected = if duplicate { &original } else { &later };
            assert!(&kept == expected, "a different login must survive");
            if duplicate {
                assert!(
                    std::fs::read_to_string(&first).unwrap() == later,
                    "a second claimant must survive"
                );
            }
        }
    }

    /// The whole loop against a real provider, because the part that matters
    /// is somebody else's behaviour: Dex invalidates a refresh token the
    /// moment it is spent, so the replacement has to reach the file or the
    /// next `kubectl` is locked out.
    ///
    /// Needs a Dex on 127.0.0.1:5556 and a refresh token in
    /// `RUBICK_TEST_REFRESH_TOKEN`, so it is not part of the normal run:
    /// `cargo test -- --ignored refreshes_against_a_real_provider`
    #[tokio::test]
    #[ignore = "needs a live Dex; see the doc comment"]
    async fn refreshes_against_a_real_provider_and_writes_the_result_back() {
        let spent_refresh =
            std::env::var("RUBICK_TEST_REFRESH_TOKEN").expect("RUBICK_TEST_REFRESH_TOKEN");
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("config");
        std::fs::write(
            &path,
            format!(
                "apiVersion: v1\nkind: Config\nusers:\n- name: alice\n  user:\n    \
                 auth-provider:\n      name: oidc\n      config:\n        \
                 client-id: kubernetes\n        id-token: expired\n        \
                 idp-issuer-url: http://127.0.0.1:5556/dex\n        \
                 refresh-token: {spent_refresh}\n"
            ),
        )
        .expect("write");

        let config = HashMap::from([
            (
                "idp-issuer-url".to_string(),
                "http://127.0.0.1:5556/dex".to_string(),
            ),
            ("client-id".to_string(), "kubernetes".to_string()),
            ("refresh-token".to_string(), spent_refresh.clone()),
        ]);

        let manager = K8sClientManager::new();
        manager
            .load_kubeconfig_from_path(path.clone())
            .await
            .unwrap();
        let mut provider = AuthProviderConfig {
            name: "oidc".into(),
            config,
            other: std::collections::BTreeMap::new(),
        };
        provider.config.insert("id-token".into(), "expired".into());
        let fresh = refreshed(&manager, "alice", &provider, |_| Ok(()))
            .await
            .unwrap()
            .expect("a live refresh token buys a new one");

        assert!(still_usable(&fresh.token), "the new id-token must be live");

        // The file has to carry the replacement, not the token just spent.
        let after = std::fs::read_to_string(&path).expect("read");
        assert!(
            after.contains(&fresh.token),
            "new id-token not written back"
        );
        assert!(
            !after.contains(&spent_refresh),
            "the file still holds the refresh token Dex just invalidated"
        );

        // And the chain has to continue: whatever landed in the file must buy
        // the next token too, or the `kubectl` reading this file is locked out
        // one refresh from now.
        let stored: serde_yaml::Value = serde_yaml::from_str(&after).expect("yaml");
        let stored = stored["users"][0]["user"]["auth-provider"]["config"]["refresh-token"]
            .as_str()
            .expect("refresh-token")
            .to_string();
        provider.config.insert("id-token".into(), fresh.token);
        provider.config.insert("refresh-token".into(), stored);
        refreshed(&manager, "alice", &provider, |_| Ok(()))
            .await
            .unwrap()
            .expect("the refresh token written back must work in its turn");
    }

    /// A self-hosted provider behind a private CA is the ordinary case, and
    /// both spellings below are what `kubectl` reads to reach one. Missing
    /// this is not a degraded flow — every call fails at the handshake.
    #[test]
    fn reads_the_provider_ca_the_way_kubectl_does() {
        let pem = b"-----BEGIN CERTIFICATE-----\nnot really\n-----END CERTIFICATE-----\n";
        let encoded = base64::engine::general_purpose::STANDARD.encode(pem);

        let inline = HashMap::from([(
            "idp-certificate-authority-data".to_string(),
            encoded.clone(),
        )]);
        assert_eq!(idp_ca(&inline).as_deref(), Some(pem.as_slice()));

        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("ca.pem");
        std::fs::write(&path, pem).expect("write");
        let on_disk = HashMap::from([(
            "idp-certificate-authority".to_string(),
            path.to_string_lossy().into_owned(),
        )]);
        assert_eq!(idp_ca(&on_disk).as_deref(), Some(pem.as_slice()));

        // Inline wins, so a stale path cannot override what the file states.
        let mut both = on_disk.clone();
        both.insert("idp-certificate-authority-data".to_string(), encoded);
        assert_eq!(idp_ca(&both).as_deref(), Some(pem.as_slice()));

        assert_eq!(idp_ca(&HashMap::new()), None);
        assert_eq!(
            idp_ca(&HashMap::from([(
                "idp-certificate-authority".to_string(),
                "/nowhere/at/all".to_string()
            )])),
            None
        );
    }

    #[test]
    fn a_spent_token_is_not() {
        assert!(!still_usable(&token_expiring_in(-1)));
    }

    /// A token dying inside the skew window would expire mid-request.
    #[test]
    fn nor_is_one_that_dies_while_it_travels() {
        assert!(!still_usable(&token_expiring_in(30)));
    }

    #[test]
    fn anything_unreadable_counts_as_spent() {
        for token in ["", "not-a-jwt", "header..signature", "a.!!!.c"] {
            assert!(!still_usable(token), "{token:?}");
            assert!(expiry_of(token).is_none(), "{token:?}");
        }
    }

    /// A JWT without `exp` says nothing about when it dies, and guessing
    /// "still good" there is how a request fails at the API server instead.
    #[test]
    fn so_does_one_that_never_says_when_it_ends() {
        let payload = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(r#"{"sub":"a@b.c"}"#);
        assert!(!still_usable(&format!("header.{payload}.signature")));
    }

    /// The whole of #67, and both halves of the rule in one test on purpose.
    ///
    /// These were two tests and they raced: the fallback one binds 8000 and
    /// 18000 and holds them, so the other — asking for a registered port —
    /// got a kernel-assigned one and failed. It passed locally on timing and
    /// went red on CI. Ports are process-wide state; the phases have to be
    /// ordered, not merely written next to each other.
    #[tokio::test]
    async fn asks_for_a_registered_port_and_settles_for_any() {
        let listener = bind_redirect().await.expect("a listener");
        let port = listener.local_addr().expect("an address").port();
        assert!(
            REDIRECT_PORTS.contains(&port),
            "bound {port}, which no provider was told about"
        );
        drop(listener);

        // Both busy is not a reason to refuse: a provider honouring RFC 8252
        // takes any loopback port, and one that does not at least names the
        // URI it refused.
        let mut held = Vec::new();
        for port in REDIRECT_PORTS {
            match TcpListener::bind(("127.0.0.1", port)).await {
                Ok(listener) => held.push(listener),
                // Something else on this machine holds it; the second phase
                // cannot be set up, and the first has already said its piece.
                Err(_) => return,
            }
        }

        let fallback = bind_redirect().await.expect("a listener");
        let port = fallback.local_addr().expect("an address").port();
        assert!(!REDIRECT_PORTS.contains(&port));
        assert_ne!(port, 0);
    }

    /// `kubectl oidc-login`'s own defaults, and in its order — the provider was
    /// configured for those by whoever followed its instructions.
    #[test]
    fn uses_kubelogins_defaults_in_its_order() {
        assert_eq!(REDIRECT_PORTS, [8000, 18000]);
    }

    /// The port alone was not enough, and this is the shape that was missed:
    /// asking `kubectl oidc-login` what it sends answers
    /// `redirect_uri=http://localhost:8000` — host `localhost`, no path. A
    /// provider compares the whole string, so `http://127.0.0.1:8000/callback`
    /// matches nothing anybody registered.
    #[test]
    fn builds_the_uri_a_kubelogin_setup_registered() {
        assert_eq!(redirect_uri_for(8000), "http://localhost:8000");
        assert_eq!(redirect_uri_for(18000), "http://localhost:18000");
    }
}
