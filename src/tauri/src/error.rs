//! Error handling for Rubick application
//!
//! An `Error` reaches the frontend as `{ code, message }`: a code from
//! `src/contracts/error-codes.json` and its `Display` string — see the custom
//! `Serialize` impl below, and the wire-format note in `src/ui/lib/credentials.ts`.

use serde::{Deserialize, Serialize};
use thiserror::Error;

/// Error message constants
pub mod messages {
    /// No cluster connected
    pub const NO_CLUSTER: &str = "No cluster connected";
}

/// Application-wide result type
pub type Result<T> = std::result::Result<T, Error>;

/// Main error type for the Rubick application
#[derive(Error, Debug)]
pub enum Error {
    /// Kubernetes API errors
    #[error("Kubernetes API error: {}", .0.display_clean())]
    // `#[source]` is explicit because the `#[from]` that used to imply it is
    // gone: the conversion now branches on the status code, and the search
    // fan-out walks this chain to find the sentence a reader can act on.
    // `display_clean` rather than the plain `Display`: kube 4 appends the whole
    // `Status` struct's `Debug` to an API error, and that dump reaches the
    // reader — see `KubeErrorExt` below.
    KubeApi(#[source] kube::Error),

    /// The cluster no longer accepts the credentials this session holds.
    ///
    /// Its own variant rather than a `KubeApi` string, and deliberately not
    /// `PermissionDenied`: a 403 answers *one* request and the rest of the
    /// session still works, while a 401 means the token the client was built
    /// with is accepted for nothing. Not a rare state — a GKE token lasts
    /// about an hour, `prepare_kubeconfig_for_context` strips the `exec` block
    /// that could renew it. `auth::renew` runs the plugin again before the
    /// deadline where there is one; this is what a session it could not save
    /// ends as.
    ///
    /// This sentence *is* the wire format: the frontend matches on the
    /// `CREDENTIALS_EXPIRED` prefix, so changing it changes an API.
    #[error("CREDENTIALS_EXPIRED: the cluster rejected this session's credentials: {0}")]
    CredentialsExpired(String),

    /// Configuration errors
    #[error("Configuration error: {0}")]
    Config(String),

    /// Authentication errors
    #[error("Authentication error: {0}")]
    Auth(AuthError),

    /// Connection errors
    #[error("Connection error: {0}")]
    Connection(String),

    /// Resource not found
    #[error("Resource not found: {kind}/{name}{}", in_namespace(namespace))]
    NotFound {
        kind: String,
        name: String,
        namespace: String,
    },

    /// Permission denied
    #[error("Permission denied: {0}")]
    PermissionDenied(String),

    /// Invalid input
    #[error("Invalid input: {0}")]
    InvalidInput(String),

    /// Serialization/Deserialization errors
    #[error("Serialization error: {0}")]
    Serialization(String),

    /// IO errors
    #[error("IO error: {0}")]
    Io(#[from] std::io::Error),

    /// Plugin errors
    #[error("Plugin error: {0}")]
    Plugin(PluginError),

    /// Terminal/Exec errors
    #[error("Terminal error: {0}")]
    Terminal(String),

    /// Log streaming errors
    #[error("Log streaming error: {0}")]
    LogStream(String),

    /// A previous run was asked for and there is not one.
    ///
    /// Its own variant rather than a `LogStream` string because the caller
    /// acts on it differently: the container has never restarted, so there is
    /// no earlier log and nothing to retry. The apiserver phrases it as a 400
    /// ending in "not found", which every generic rule here reads as "the pod
    /// is gone".
    #[error("No previous run: {container} has not restarted, so there is no earlier log")]
    NoPreviousRun { container: String },

    /// The list an object would have been found in could not be read, so
    /// whether it exists is unknown.
    ///
    /// Deliberately not `NotFound`, which asserts the cluster does not have
    /// it. A token refused `services` used to be told the Service it was
    /// looking at did not exist, which sends a person to rebuild something
    /// that is running.
    #[error("Could not read the {kind} list, so whether {name} is there is unknown: {said}")]
    ListUnread {
        kind: String,
        name: String,
        said: String,
    },
    /// The run happened and the node dropped its log: not `NoPreviousRun`,
    /// and the kubelet says it with a 200, so only the body tells.
    #[error("The node no longer has the log of {container}: {said}")]
    LogNotKept { container: String, said: String },

    /// Timeout errors
    #[error("Operation timed out: {0}")]
    Timeout(String),

    /// The cluster did not answer a request within the read deadline.
    ///
    /// Its own variant, and not `Timeout`, because the frontend acts on it:
    /// a list that ran out of time on a large cluster is offered a narrower
    /// scope before it is offered a retry. The `READ_DEADLINE:` prefix is the
    /// wire format the frontend matches, the way `CREDENTIALS_EXPIRED:` is,
    /// beside the `READ_DEADLINE` code.
    #[error("READ_DEADLINE: the cluster did not answer within {after_secs} s")]
    ReadDeadline { after_secs: u64 },

    /// The current context has no live client: disconnected, or between two
    /// connections. It used to read "Client not found", and every matcher on
    /// "not found" drew the object on screen as deleted.
    #[error("Not connected to {0}")]
    NotConnected(String),

    /// The machine would not let this app listen on a local port below 1024.
    #[error("Local port {port} needs administrator rights: {said}")]
    LocalPortPrivileged { port: u16, said: String },

    /// Something on this machine already listens on the local port.
    #[error("Local port {port} is already in use: {said}")]
    LocalPortInUse { port: u16, said: String },

    /// A Service with no ready pod behind it has nothing to forward to.
    #[error("No ready pod is behind Service {service}")]
    NoReadyPod { service: String },

    /// A manifest, or values for helm, that still carry the placeholder
    /// shown in place of a private key. Raised before anything is sent: a
    /// `ConfigMap` takes the placeholder as the key's new value, and so does
    /// a chart.
    #[error(
        "Not sent: it still carries the placeholder shown in place of a private key ({}), and sending it would write the placeholder as the value",
        keys.join(", ")
    )]
    WithheldValue { keys: Vec<String> },

    #[error("Incomplete IPC response")]
    IncompleteReply,

    /// Internal errors
    #[error("Internal error: {0}")]
    Internal(String),
}

/// Authentication-specific errors
#[derive(Error, Debug, Clone, Serialize, Deserialize)]
pub enum AuthError {
    #[error("SelfSubjectReview.status.userInfo.username")]
    UnverifiedAccount,

    #[error("Authentication cancelled")]
    Cancelled,

    #[error("Could not open the sign-in window")]
    WindowFailed,

    #[error("Token refresh failed: {0}")]
    RefreshFailed(String),

    #[error("OIDC error: {0}")]
    Oidc(String),

    #[error("GCP authentication failed: {0}")]
    GcpAuth(String),

    #[error("Azure authentication failed: {0}")]
    AzureAuth(String),

    #[error("Kubeconfig error: {0}")]
    Kubeconfig(String),

    /// The credential plugin wants a person, and this attempt had none. Its
    /// own variant rather than a sentence to match on: `auth::renew` tells a
    /// coming sign-in from a failed read by it.
    #[error("Needs a sign-in: {0}")]
    NeedsPerson(String),
}

/// Plugin-specific errors
#[derive(Error, Debug, Clone, Serialize, Deserialize)]
pub enum PluginError {
    #[error("Plugin not found: {0}")]
    NotFound(String),

    #[error("Plugin execution failed: {0}")]
    ExecutionFailed(String),
}

/// `{ code, message, said }`: the variant as a code the frontend switches on;
/// the `Display` string unchanged, since the `CREDENTIALS_EXPIRED:` and
/// `READ_DEADLINE:` prefixes in it are still a wire format; and
/// [`Error::said`], what goes on screen.
impl Serialize for Error {
    fn serialize<S>(&self, serializer: S) -> std::result::Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        use serde::ser::SerializeStruct;
        let incomplete = matches!(self, Self::IncompleteReply);
        let mut wire = serializer.serialize_struct("Error", if incomplete { 4 } else { 3 })?;
        if incomplete {
            wire.serialize_field("says", "incompleteReply")?;
        }
        wire.serialize_field("code", self.code())?;
        let message = match self {
            Self::CredentialsExpired(reason) => {
                Self::CredentialsExpired(crate::resources::shown_text(reason)).to_string()
            }
            _ => crate::resources::shown_text(&self.to_string()),
        };
        wire.serialize_field("message", &message)?;
        wire.serialize_field("said", &self.said())?;
        wire.end()
    }
}

impl Error {
    /// What the frontend switches on instead of reading the sentence. One of
    /// `src/contracts/error-codes.json`.
    #[must_use]
    pub fn code(&self) -> &'static str {
        match self {
            Error::KubeApi(_) if self.is_refusal() => "PERMISSION_DENIED",
            Error::KubeApi(kube::Error::Api(response))
                if response.code == 404 || response.reason == "NotFound" =>
            {
                "NOT_FOUND"
            }
            Error::KubeApi(_) if self.is_unanswered() => "NO_ANSWER",
            Error::IncompleteReply => "NO_ANSWER",
            Error::KubeApi(_) => "KUBE_API_ERROR",
            Error::CredentialsExpired(_) => "CREDENTIALS_EXPIRED",
            Error::Config(_) => "CONFIG_ERROR",
            Error::Auth(_) => "AUTH_ERROR",
            Error::Connection(_) => "NETWORK_ERROR",
            Error::NotFound { .. } => "NOT_FOUND",
            Error::PermissionDenied(_) => "PERMISSION_DENIED",
            Error::InvalidInput(_) => "VALIDATION_ERROR",
            Error::Serialization(_) | Error::Io(_) | Error::Internal(_) => "INTERNAL_ERROR",
            Error::Plugin(_) => "PLUGIN_ERROR",
            Error::Terminal(_) => "TERMINAL_ERROR",
            Error::LogStream(_) => "LOG_STREAM_ERROR",
            Error::NoPreviousRun { .. } => "NO_PREVIOUS_RUN",
            Error::ListUnread { .. } => "LIST_UNREAD",
            Error::LogNotKept { .. } => "LOG_NOT_KEPT",
            Error::Timeout(_) => "TIMEOUT_ERROR",
            Error::ReadDeadline { .. } => "READ_DEADLINE",
            Error::NotConnected(_) => "NOT_CONNECTED",
            Error::LocalPortPrivileged { .. } => "LOCAL_PORT_PRIVILEGED",
            Error::LocalPortInUse { .. } => "LOCAL_PORT_IN_USE",
            Error::NoReadyPod { .. } => "NO_READY_POD",
            Error::WithheldValue { .. } => "WITHHELD_VALUE",
        }
    }

    /// The sentence a person reads: the API server's own message where it
    /// wrote one, with this app's variant labels and call-site context peeled
    /// off. `message` keeps them, for logs and for the prefixes matched on.
    #[must_use]
    pub fn said(&self) -> String {
        crate::state::readable_cause(self)
    }

    /// Create a not found error
    pub fn not_found(
        kind: impl Into<String>,
        name: impl Into<String>,
        namespace: impl Into<String>,
    ) -> Self {
        Error::NotFound {
            kind: kind.into(),
            name: name.into(),
            namespace: namespace.into(),
        }
    }
}

/// A 401 is the one API error that is about the session rather than the
/// request, so it is the one that does not become `KubeApi`.
///
/// Everything else keeps the shape it always had. `reason` is checked as well
/// as the code because a token the apiserver cannot verify at all comes back
/// as `Unauthorized` with the code unset on some distributions.
impl From<kube::Error> for Error {
    fn from(err: kube::Error) -> Self {
        if let Some(response) = session_over(&err) {
            return Error::CredentialsExpired(server_words(response));
        }
        if let kube::Error::Service(inner) = &err {
            if ran_out_of_time(inner.as_ref()) {
                return Error::ReadDeadline {
                    after_secs: crate::client::READ_DEADLINE.as_secs(),
                };
            }
        }
        Error::KubeApi(err)
    }
}

/// The API server's words where its answer is about the session, not the
/// request. Asked by a read that keeps a refusal as an answer of its own: a
/// 401 kept that way outlives the renewal that ends it.
pub(crate) fn session_over(err: &kube::Error) -> Option<&kube::core::Status> {
    match err {
        kube::Error::Api(response) if response.code == 401 || response.reason == "Unauthorized" => {
            Some(response)
        }
        _ => None,
    }
}

/// Whether the timeout layer fired, wherever in the stack its error sits.
///
/// The layer's `Elapsed` is boxed on the way out, and tower's buffer wraps
/// it once more before kube sees it, so it is looked for down the `source`
/// chain rather than at the top.
fn ran_out_of_time(err: &(dyn std::error::Error + 'static)) -> bool {
    let mut cursor = Some(err);
    while let Some(current) = cursor {
        if current.is::<tower::timeout::error::Elapsed>() {
            return true;
        }
        cursor = current.source();
    }
    false
}

/// The one sentence in a kube error a reader can act on.
///
/// kube 4 made `Error::Api` carry a boxed `Status`, and its `Display` now ends
/// with that struct's `Debug` — `pods is forbidden: … Forbidden (Status {
/// status: Some(Failure), metadata: Some(ListMeta { … }), details: … })`. The
/// tail is a wall of `None`s no reader wants, and it crosses the IPC boundary
/// onto the screen. The server's own message is what kubectl prints; kube's
/// `ApiError:` and the bare reason (`BadRequest`) are the client's words, and
/// the reason travels as the error's code. Every other kube error is left
/// exactly as it displays.
pub(crate) trait KubeErrorExt {
    fn refused(&self) -> bool;
    fn display_clean(&self) -> String;
}

impl KubeErrorExt for kube::Error {
    fn refused(&self) -> bool {
        match self {
            Self::Api(status) => status.code == 403 || status.reason == "Forbidden",
            Self::UpgradeConnection(kube::client::UpgradeConnectionError::ProtocolSwitch(code)) => {
                *code == http::StatusCode::FORBIDDEN
            }
            _ => false,
        }
    }

    fn display_clean(&self) -> String {
        match self {
            kube::Error::Api(status) if !status.message.is_empty() => server_words(status),
            kube::Error::Api(status) if !status.reason.is_empty() => status.reason.clone(),
            kube::Error::Api(status) => format!("HTTP {}", status.code),
            other => other.to_string(),
        }
    }
}

/// The server's message, or the status line of an HTML page a proxy in front
/// of it sent instead: nginx's whole 502 page was printed as the reason.
pub(crate) fn server_words(status: &kube::core::Status) -> String {
    page_status(status).unwrap_or_else(|| crate::resources::shown_text(&status.message))
}

/// `502 Bad Gateway` for an HTML error page; `None` for anything else.
pub(crate) fn page_status(status: &kube::core::Status) -> Option<String> {
    let body = status.message.trim_start();
    let lower = body.to_ascii_lowercase();
    if !body.starts_with('<')
        || !["<html", "<head", "<body", "<title"]
            .iter()
            .any(|tag| lower.contains(tag))
    {
        return None;
    }
    let code = status.code.to_string();
    let title = ["title", "h1"].iter().find_map(|tag| {
        let open = lower.find(&format!("<{tag}"))?;
        let start = open + lower[open..].find('>')? + 1;
        let end = start + lower[start..].find(&format!("</{tag}"))?;
        let text = body[start..end]
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ");
        (!text.is_empty()).then(|| text.chars().take(120).collect::<String>())
    });
    Some(match title {
        Some(title) if status.code == 0 || title.contains(&code) => title,
        Some(title) => format!("HTTP {code} {title}"),
        None => format!("HTTP {code}"),
    })
}

/// A watcher's failure in the same words, `Status` dump left off.
pub(crate) fn watch_failure(error: &kube::runtime::watcher::Error) -> String {
    use kube::runtime::watcher::Error as Watch;
    match error {
        Watch::InitialListFailed(e) => format!(
            "failed to perform initial object list: {}",
            e.display_clean()
        ),
        Watch::WatchStartFailed(e) => {
            format!("failed to start watching object: {}", e.display_clean())
        }
        Watch::WatchFailed(e) => format!("watch stream failed: {}", e.display_clean()),
        Watch::WatchError(status) => {
            format!(
                "error returned by apiserver during watch: {}",
                server_words(status)
            )
        }
        other @ Watch::NoResourceVersion => other.to_string(),
    }
}

/// Whether the cluster refused a watch, which no retry of it changes.
pub(crate) fn watch_refused(error: &kube::runtime::watcher::Error) -> bool {
    use kube::runtime::watcher::Error as Watch;
    match error {
        Watch::InitialListFailed(kube::Error::Api(status))
        | Watch::WatchStartFailed(kube::Error::Api(status))
        | Watch::WatchFailed(kube::Error::Api(status))
        | Watch::WatchError(status) => status.code == 403 || status.reason == "Forbidden",
        _ => false,
    }
}

impl From<serde_json::Error> for Error {
    fn from(err: serde_json::Error) -> Self {
        Error::Serialization(err.to_string())
    }
}

impl From<serde_yaml::Error> for Error {
    fn from(err: serde_yaml::Error) -> Self {
        Error::Serialization(err.to_string())
    }
}

impl From<AuthError> for Error {
    fn from(err: AuthError) -> Self {
        Error::Auth(err)
    }
}

impl From<PluginError> for Error {
    fn from(err: PluginError) -> Self {
        Error::Plugin(err)
    }
}

impl From<reqwest::Error> for Error {
    fn from(err: reqwest::Error) -> Self {
        if err.is_timeout() {
            Error::Timeout(err.to_string())
        } else if err.is_connect() {
            Error::Connection(err.to_string())
        } else {
            Error::Internal(err.to_string())
        }
    }
}

impl From<url::ParseError> for Error {
    fn from(err: url::ParseError) -> Self {
        Error::InvalidInput(format!("Invalid URL: {err}"))
    }
}

impl From<base64::DecodeError> for Error {
    fn from(err: base64::DecodeError) -> Self {
        Error::Serialization(format!("Base64 decode error: {err}"))
    }
}

/// Implement From<Error> for String to work with Tauri commands
impl From<Error> for String {
    fn from(err: Error) -> Self {
        err.to_string()
    }
}

impl Error {
    /// Whether the cluster refused this request, rather than failing at it.
    ///
    /// A 403 arrives as `KubeApi` and stays there on purpose — its own variant
    /// would say the session is over when only one request was answered. So
    /// the question is asked of the response, and of `reason` as well as
    /// `code` for the same reason the 401 path above does: some distributions
    /// send `Forbidden` with the code unset, and code alone would then read a
    /// refusal as a hard failure. A caller matching `PermissionDenied` would
    /// match nothing a cluster sends — that variant is for refusals the app
    /// itself raises.
    #[must_use]
    pub fn is_refusal(&self) -> bool {
        match self {
            Error::PermissionDenied(_) => true,
            Error::KubeApi(error) => error.refused(),
            _ => false,
        }
    }

    /// Whether nobody answered a request that left: the read deadline, a
    /// 5xx, a dropped connection. Only a 4xx with a `Status` is the server's
    /// own no. Asked of a write, because one nobody answered may have been
    /// stored all the same, and "failed" is a verdict on what nobody saw.
    #[must_use]
    pub fn is_unanswered(&self) -> bool {
        match self {
            Error::KubeApi(kube::Error::Api(response)) => {
                !(400..500).contains(&response.code) && !self.is_refusal()
            }
            Error::KubeApi(error) => !error.refused(),
            Error::ReadDeadline { .. } | Error::IncompleteReply => true,
            _ => false,
        }
    }
}

/// " in namespace x", or nothing for an object no namespace holds.
fn in_namespace(namespace: &str) -> String {
    if namespace.is_empty() {
        String::new()
    } else {
        format!(" in namespace {namespace}")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Would break the frontend twice over: a `message` that is no longer the
    /// Display string loses the wire-format prefixes, and a missing `code`
    /// sends it back to reading "not found" out of the sentence.
    #[test]
    fn an_error_crosses_as_its_code_and_its_sentence() {
        let err = Error::not_found("Pod", "nginx", "default");
        let wire = serde_json::to_value(&err).unwrap();
        assert_eq!(wire["code"], "NOT_FOUND");
        assert_eq!(wire["message"], err.to_string());
    }

    /// A webhook can quote a rejected manifest. Both the toast and its log receive the reply.
    #[test]
    fn a_quoted_private_key_never_leaves_in_a_command_error() {
        let quoted =
            "rejected: -----BEGIN PRIVATE KEY-----\nfixture-only\n-----END PRIVATE KEY-----";
        for direct in [
            Error::CredentialsExpired(quoted.into()),
            Error::InvalidInput(quoted.into()),
        ] {
            let wire = serde_json::to_value(&direct).unwrap();
            assert!(!wire.to_string().contains("fixture-only"));
            if matches!(direct, Error::CredentialsExpired(_)) {
                assert!(wire["message"]
                    .as_str()
                    .unwrap()
                    .starts_with("CREDENTIALS_EXPIRED:"));
            }
        }
        for code in [401, 403, 422] {
            let mut status = api_error(code, "Rejected");
            let kube::Error::Api(ref mut response) = status else {
                unreachable!()
            };
            response.message = quoted.to_string();
            let failure = Error::from(status);
            let wire = serde_json::to_value(&failure).unwrap();
            assert!(!wire.to_string().contains("fixture-only"));
            assert!(wire["said"]
                .as_str()
                .unwrap()
                .contains(crate::resources::WITHHELD_MARKER));
            assert_eq!(wire["code"], failure.code());
            if code == 401 {
                assert!(wire["message"]
                    .as_str()
                    .unwrap()
                    .starts_with("CREDENTIALS_EXPIRED:"));
            }
        }
    }

    /// Marco's Overview printed `refused in team-checkout: Kubernetes API
    /// error: ApiError: daemonsets.apps is forbidden: …`, and the payments
    /// card `ApiError: … BadRequest`. What a screen shows is `said`: the API
    /// server's own sentence, as kubectl prints it. Fails if the Rust chain
    /// or kube's words cross with it.
    #[test]
    fn a_refusal_crosses_with_the_servers_own_sentence_to_show() {
        const SAID: &str = "daemonsets.apps is forbidden: User \"system:serviceaccount:team-checkout:marco\" \
                            cannot list resource \"daemonsets\" in API group \"apps\" in the namespace \"team-checkout\"";
        let err = Error::from(kube::Error::Api(Box::new(kube::core::Status {
            status: Some(kube::core::response::StatusSummary::Failure),
            message: SAID.to_string(),
            reason: "Forbidden".to_string(),
            code: 403,
            metadata: Some(kube::core::ListMeta::default()),
            details: None,
        })));
        let wire = serde_json::to_value(&err).unwrap();
        assert_eq!(wire["code"], "PERMISSION_DENIED");
        assert_eq!(wire["said"], SAID);

        let log = Error::LogStream(format!(
            "Failed to get logs: {}",
            kube::Error::Api(Box::new(kube::core::Status {
                status: Some(kube::core::response::StatusSummary::Failure),
                message: "container \"app\" in pod \"payments-6d9d7d9db4-jflp4\" is waiting to start: trying and failing to pull image".to_string(),
                reason: "BadRequest".to_string(),
                code: 400,
                metadata: None,
                details: None,
            }))
            .display_clean()
        ));
        assert_eq!(
            log.said(),
            "container \"app\" in pod \"payments-6d9d7d9db4-jflp4\" is waiting to start: trying and failing to pull image"
        );
    }

    /// Dana's Deployment page during the outage read "The read failed: <html>
    /// <head><title>502 Bad Gateway</title>…" with nginx's whole page in it.
    /// Fails if any part of an HTML error page crosses as the sentence.
    #[test]
    fn an_html_error_page_crosses_as_its_status_line() {
        const NGINX: &str = "<html>\r\n<head><title>502 Bad Gateway</title></head>\r\n<body>\r\n<center><h1>502 Bad Gateway</h1></center>\r\n<hr><center>nginx</center>\r\n</body>\r\n</html>\r\n";
        let page = |code: u16, body: &str| {
            kube::Error::Api(Box::new(
                kube::core::Status::failure(body, "Failed to parse error data").with_code(code),
            ))
        };
        let err = Error::from(page(502, NGINX));
        let wire = serde_json::to_value(&err).unwrap();
        assert_eq!(wire["said"], "502 Bad Gateway");
        assert!(!err.to_string().contains('<'), "{err}");
        assert_eq!(err.code(), "NO_ANSWER");

        let untitled = Error::from(page(
            503,
            "<!DOCTYPE html><html><body><p>down</p></body></html>",
        ));
        assert_eq!(untitled.said(), "HTTP 503");
        let headed = Error::from(page(
            504,
            "<html><body><h1>Gateway Timeout</h1></body></html>",
        ));
        assert_eq!(headed.said(), "HTTP 504 Gateway Timeout");
        assert_eq!(
            Error::from(page(404, "404 page not found")).said(),
            "404 page not found"
        );
    }

    /// A refused list is not a missing object, and a previous run that never
    /// happened is not a deleted pod: both used to read as "not found" to
    /// every substring match on the frontend.
    #[test]
    fn codes_tell_apart_what_the_sentences_blur() {
        assert_eq!(
            Error::from(api_error(403, "Forbidden")).code(),
            "PERMISSION_DENIED"
        );
        assert_eq!(Error::from(api_error(404, "NotFound")).code(), "NOT_FOUND");
        assert_eq!(
            Error::from(api_error(409, "Conflict")).code(),
            "KUBE_API_ERROR"
        );
        assert_eq!(
            Error::NoPreviousRun {
                container: "app".into()
            }
            .code(),
            "NO_PREVIOUS_RUN"
        );
        assert_eq!(
            Error::ListUnread {
                kind: "Service".into(),
                name: "web".into(),
                said: "forbidden".into()
            }
            .code(),
            "LIST_UNREAD"
        );
    }

    /// Would let the two sides drift: a code Rust sends that the frontend's
    /// table does not know reads as an unknown error there.
    #[test]
    fn every_code_is_in_the_shared_list() {
        // No wildcard arm: a new variant does not compile here until it has a
        // sample, and without one its code was never checked against the list.
        fn variant(error: &Error) -> usize {
            match error {
                Error::KubeApi(_) => 0,
                Error::CredentialsExpired(_) => 1,
                Error::Config(_) => 2,
                Error::Auth(_) => 3,
                Error::Connection(_) => 4,
                Error::NotFound { .. } => 5,
                Error::PermissionDenied(_) => 6,
                Error::InvalidInput(_) => 7,
                Error::Serialization(_) => 8,
                Error::Io(_) => 9,
                Error::Plugin(_) => 10,
                Error::Terminal(_) => 11,
                Error::LogStream(_) => 12,
                Error::NoPreviousRun { .. } => 13,
                Error::ListUnread { .. } => 14,
                Error::LogNotKept { .. } => 15,
                Error::Timeout(_) => 16,
                Error::ReadDeadline { .. } => 17,
                Error::NotConnected(_) => 18,
                Error::Internal(_) => 19,
                Error::LocalPortPrivileged { .. } => 20,
                Error::LocalPortInUse { .. } => 21,
                Error::NoReadyPod { .. } => 22,
                Error::WithheldValue { .. } => 23,
                Error::IncompleteReply => 24,
            }
        }
        const LIST: &str = include_str!("../../contracts/error-codes.json");
        let list: serde_json::Value = serde_json::from_str(LIST).unwrap();
        let known: Vec<&str> = list["codes"]
            .as_array()
            .unwrap()
            .iter()
            .map(|code| code.as_str().unwrap())
            .collect();
        let samples = [
            Error::from(api_error(403, "Forbidden")),
            Error::from(api_error(404, "NotFound")),
            Error::from(api_error(409, "Conflict")),
            Error::from(api_error(500, "InternalError")),
            Error::from(api_error(401, "Unauthorized")),
            Error::Config(String::new()),
            Error::Auth(AuthError::Kubeconfig(String::new())),
            Error::Connection(String::new()),
            Error::not_found("Pod", "p", "n"),
            Error::PermissionDenied(String::new()),
            Error::InvalidInput(String::new()),
            Error::Serialization(String::new()),
            Error::Io(std::io::Error::other("x")),
            Error::Plugin(PluginError::NotFound(String::new())),
            Error::Terminal(String::new()),
            Error::LogStream(String::new()),
            Error::NoPreviousRun {
                container: String::new(),
            },
            Error::ListUnread {
                kind: String::new(),
                name: String::new(),
                said: String::new(),
            },
            Error::LogNotKept {
                container: String::new(),
                said: String::new(),
            },
            Error::Timeout(String::new()),
            Error::ReadDeadline { after_secs: 1 },
            Error::NotConnected(String::new()),
            Error::Internal(String::new()),
            Error::LocalPortPrivileged {
                port: 80,
                said: String::new(),
            },
            Error::LocalPortInUse {
                port: 8080,
                said: String::new(),
            },
            Error::NoReadyPod {
                service: String::new(),
            },
            Error::WithheldValue { keys: Vec::new() },
            Error::IncompleteReply,
        ];
        let covered: std::collections::BTreeSet<usize> = samples.iter().map(variant).collect();
        assert_eq!(
            covered,
            (0..=24).collect(),
            "a variant has no sample, so its code is never checked"
        );

        let mut used = std::collections::BTreeSet::new();
        for sample in &samples {
            assert!(
                known.contains(&sample.code()),
                "{} is not in the list",
                sample.code()
            );
            used.insert(sample.code());
        }
        assert_eq!(
            used.len(),
            known.len(),
            "the list names a code nothing sends"
        );
    }

    /// Scale, restart, delete, rollback and cordon called a deadline, a 502
    /// and a dropped connection "failed", though the write may have landed:
    /// the code is how the frontend tells nobody answering from the server
    /// saying no. Fails if a refusal, a conflict or anything never sent is
    /// filed as unanswered, or an unanswered write keeps a refusal's code.
    #[test]
    fn a_request_nobody_answered_is_told_apart_from_one_the_server_refused() {
        let dropped = kube::Error::Service("connection reset by peer".into());
        for unanswered in [
            Error::from(api_error(500, "InternalError")),
            Error::from(api_error(502, "")),
            Error::from(api_error(504, "Timeout")),
            Error::from(dropped),
        ] {
            assert!(unanswered.is_unanswered(), "{unanswered}");
            assert_eq!(unanswered.code(), "NO_ANSWER", "{unanswered}");
        }
        let deadline = Error::ReadDeadline { after_secs: 30 };
        assert!(deadline.is_unanswered());
        assert_eq!(deadline.code(), "READ_DEADLINE");

        for answered in [
            Error::from(api_error(403, "Forbidden")),
            Error::from(api_error(0, "Forbidden")),
            Error::from(api_error(404, "NotFound")),
            Error::from(api_error(409, "Conflict")),
            Error::from(api_error(422, "Invalid")),
            Error::from(api_error(401, "Unauthorized")),
            Error::InvalidInput("a name".into()),
            Error::NotConnected("no cluster".into()),
        ] {
            assert!(!answered.is_unanswered(), "{answered}");
            assert_ne!(answered.code(), "NO_ANSWER", "{answered}");
        }
    }

    fn api_error(code: u16, reason: &str) -> kube::Error {
        kube::Error::Api(Box::new(kube::core::Status {
            status: Some(kube::core::response::StatusSummary::Failure),
            message: "the server has asked for the client to provide credentials".to_string(),
            reason: reason.to_string(),
            code,
            metadata: None,
            details: None,
        }))
    }

    /// kube 4 ends an API error's `Display` with the whole `Status` struct's
    /// `Debug`, and that string is what crosses to the screen. The reader gets
    /// the server's sentence. The struct dump (`Status { … }`, `ListMeta
    /// { … }`) is gone, and so are kube's `ApiError:` and the bare reason,
    /// which the code carries.
    /// A CRD the cluster does not serve read "... in namespace" with
    /// nothing after it on the Traefik page.
    #[test]
    fn a_missing_object_no_namespace_holds_names_no_namespace() {
        let missing = |namespace: &str| Error::NotFound {
            kind: "CustomResourceDefinition".to_string(),
            name: "middlewares.traefik.io".to_string(),
            namespace: namespace.to_string(),
        };
        assert_eq!(
            missing("").to_string(),
            "Resource not found: CustomResourceDefinition/middlewares.traefik.io"
        );
        assert_eq!(
            missing("shop").to_string(),
            "Resource not found: CustomResourceDefinition/middlewares.traefik.io in namespace shop"
        );
    }

    #[test]
    fn a_kube_api_error_is_shown_without_the_status_struct_dump() {
        let err: Error = api_error(403, "Forbidden").into();
        let shown = err.to_string();
        assert!(
            shown.contains("the server has asked for the client to provide credentials"),
            "the message a reader acts on is lost: {shown}"
        );
        assert!(!shown.contains("ApiError"), "kube's label leaked: {shown}");
        assert!(
            !shown.contains(": Forbidden"),
            "the bare reason leaked: {shown}"
        );
        assert_eq!(err.code(), "PERMISSION_DENIED");
        assert!(
            !shown.contains("Status {"),
            "the Status struct dump leaked onto the screen: {shown}"
        );
        assert!(
            !shown.contains("ListMeta"),
            "the metadata dump leaked onto the screen: {shown}"
        );
    }

    /// A refused watch reaches the reader as the toast over the list it falls
    /// back from, and it carried the same `Status` dump there.
    #[test]
    fn a_refused_watch_is_shown_without_the_status_struct_dump() {
        let err = kube::runtime::watcher::Error::InitialListFailed(api_error(403, "Forbidden"));
        let shown = watch_failure(&err);
        assert!(shown.starts_with("failed to perform initial object list: "));
        assert!(
            shown.ends_with("the server has asked for the client to provide credentials"),
            "the server's sentence is lost: {shown}"
        );
        assert!(!shown.contains("Status {"), "the dump leaked: {shown}");
    }

    /// A refused watch ends instead of retrying; a 500 read as a refusal
    /// would end a watch the next attempt could have restored.
    #[test]
    fn a_watch_is_refused_by_a_403_and_not_by_a_server_error() {
        use kube::runtime::watcher::Error as Watch;
        assert!(watch_refused(&Watch::InitialListFailed(api_error(
            403,
            "Forbidden"
        ))));
        assert!(watch_refused(&Watch::WatchStartFailed(api_error(403, ""))));
        assert!(!watch_refused(&Watch::InitialListFailed(api_error(
            500,
            "InternalError"
        ))));
    }

    /// Would send the reader back to a screen that says the cluster is empty.
    /// A 401 is the session being over, not an answer about one request, and
    /// the frontend tells from the prefix of this sentence.
    #[test]
    fn a_401_is_expired_credentials_and_says_so_on_the_wire() {
        let err = Error::from(api_error(401, "Unauthorized"));
        assert!(matches!(err, Error::CredentialsExpired(_)));
        assert!(err.to_string().starts_with("CREDENTIALS_EXPIRED:"));
    }

    /// A read that ran out of time is its own answer, and the frontend can
    /// only tell from the prefix. It is boxed the way tower returns it and
    /// wrapped once more the way tower's buffer would, so the check walks the
    /// chain rather than trusting the top.
    #[test]
    fn a_read_past_its_deadline_says_so_on_the_wire() {
        // What tower's buffer does on the way out: its own error type, with
        // the layer's underneath as `source()`. `io::Error` would not do as a
        // stand-in — its `source()` skips the error it wraps.
        #[derive(Debug)]
        struct Wrapped(tower::BoxError);
        impl std::fmt::Display for Wrapped {
            fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                write!(f, "buffered service failed: {}", self.0)
            }
        }
        impl std::error::Error for Wrapped {
            fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
                Some(self.0.as_ref())
            }
        }
        let elapsed: tower::BoxError = Box::new(tower::timeout::error::Elapsed::new());
        let err = Error::from(kube::Error::Service(elapsed));
        assert!(matches!(err, Error::ReadDeadline { .. }));
        assert!(err.to_string().starts_with("READ_DEADLINE:"));
        // The number too: the frontend prints its own copy of it from the
        // shared file, so a drift between the two would read as the cluster
        // having been given longer than it was.
        assert!(
            err.to_string()
                .contains(&crate::client::READ_DEADLINE.as_secs().to_string()),
            "the sentence has to carry the deadline it applied: {err}"
        );

        let wrapped: tower::BoxError =
            Box::new(Wrapped(Box::new(tower::timeout::error::Elapsed::new())));
        assert!(matches!(
            Error::from(kube::Error::Service(wrapped)),
            Error::ReadDeadline { .. }
        ));
    }

    /// A 403 answers *this* request and leaves the session working. Folding it
    /// in here would throw the reader out of a cluster they are still using
    /// every time they opened one thing their token cannot read.
    #[test]
    fn a_403_is_not_expired_credentials() {
        assert!(matches!(
            Error::from(api_error(403, "Forbidden")),
            Error::KubeApi(_)
        ));
    }

    /// A 403 stays a `KubeApi`, so "was this refused" has to ask the code —
    /// matching `PermissionDenied` matches nothing a cluster sends, which is
    /// how a screen came to report a refusal as a hard failure.
    #[test]
    fn a_403_is_a_refusal_however_it_is_filed() {
        assert!(Error::from(api_error(403, "Forbidden")).is_refusal());
        assert!(Error::PermissionDenied("ours".into()).is_refusal());
        assert!(!Error::from(api_error(401, "Unauthorized")).is_refusal());
        assert!(!Error::from(api_error(500, "InternalError")).is_refusal());
        assert!(!Error::Config("nothing to do with rights".into()).is_refusal());
    }

    /// The same trap the 401 path was already guarded against: a distribution
    /// that sends `Forbidden` with the code unset. Asking `code` alone reads
    /// that refusal as a hard failure and throws the reader out over a screen
    /// their token merely cannot see.
    #[test]
    fn a_forbidden_with_no_code_is_still_a_refusal() {
        assert!(Error::from(api_error(0, "Forbidden")).is_refusal());
    }

    #[test]
    fn test_error_to_string_conversion() {
        let err = Error::Config("test error".into());
        let s: String = err.into();
        assert!(s.contains("Configuration error"));
        assert!(s.contains("test error"));
    }
}
