//! A session may outlive a credential renewal. An editor stays with the client that opened it.

use crate::config::YamlHistoryEntry;
use crate::error::{Error, Result};
use http::Request;
use kube::{client::Body, Client};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::future::Future;
use std::sync::{Arc, OnceLock};
use std::time::Duration;
use tokio::sync::Mutex;
use tokio_util::sync::CancellationToken;

pub(crate) type Revisions = BTreeMap<String, Vec<YamlHistoryEntry>>;

#[derive(Default)]
struct Checked {
    authorization: OnceLock<Option<[u8; 32]>>,
    changed: OnceLock<()>,
}

#[derive(Clone)]
enum Guard {
    Editor(Arc<Checked>),
    Session(Arc<Dispatch>),
}

impl Guard {
    fn client(self, client: &Client) -> Client {
        let namespace = client.default_namespace().to_owned();
        let client = client.clone();
        let requests = tower::service_fn(move |mut request: Request<Body>| {
            request.extensions_mut().insert(self.clone());
            let client = client.clone();
            async move { client.send(request).await }
        });
        Client::new(requests, namespace)
    }
}

struct Dispatch {
    released: CancellationToken,
    sent: OnceLock<bool>,
}

impl Dispatch {
    // Either the transport takes this PATCH, or its caller closes the gate while it is queued.
    fn admit(&self) -> bool {
        !self.released.is_cancelled() && self.sent.set(true).is_ok()
    }

    fn close(&self) -> bool {
        *self.sent.get_or_init(|| false)
    }
}

pub(crate) struct SessionPatch {
    pub client: Client,
    dispatch: Arc<Dispatch>,
}

impl SessionPatch {
    pub fn new(client: &Client, released: CancellationToken) -> Self {
        let dispatch = Arc::new(Dispatch {
            released,
            sent: OnceLock::new(),
        });
        Self {
            client: Guard::Session(dispatch.clone()).client(client),
            dispatch,
        }
    }

    /// The outer error means transport never took the request. Only the inner one may be a lost reply.
    pub async fn answer<T>(
        &self,
        context: &str,
        send: impl Future<Output = kube::Result<T>>,
    ) -> Result<kube::Result<T>> {
        let retired = || Error::NotConnected(context.to_owned());
        if self.dispatch.released.is_cancelled() {
            return Err(retired());
        }
        tokio::pin!(send);
        let answer = tokio::select! {
            biased;
            result = &mut send => result,
            () = self.dispatch.released.cancelled() => {
                if !self.dispatch.close() {
                    return Err(retired());
                }
                // Give an in-flight response a chance to settle, even if the old server has stalled.
                tokio::time::timeout(Duration::from_secs(1), send)
                    .await
                    .unwrap_or_else(|e| Err(kube::Error::Service(e.into())))
            }
        };
        match answer {
            Err(e) if !self.dispatch.close() => {
                if blocked(&e) || self.dispatch.released.is_cancelled() {
                    return Err(retired());
                }
                // A deadline in the queue is local. ReadDeadline would blame the API for not answering.
                let error = match e {
                    kube::Error::Service(_) => Error::KubeApi(e),
                    _ => Error::from(e),
                };
                Err(if error.is_unanswered() {
                    Error::Connection(error.said())
                } else {
                    error
                })
            }
            other => Ok(other),
        }
    }
}

pub(crate) struct EditRequests {
    pub client: Client,
    checked: Arc<Checked>,
}

impl EditRequests {
    pub fn new(client: &Client) -> Self {
        let checked = Arc::<Checked>::default();
        Self {
            client: Guard::Editor(checked.clone()).client(client),
            checked,
        }
    }

    pub fn check(&self, context: &str) -> Result<()> {
        if self.checked.changed.get().is_some() {
            return Err(Error::NotConnected(context.to_owned()));
        }
        Ok(())
    }
}

#[derive(Debug, thiserror::Error)]
#[error("connection changed")]
struct ReaderChanged;

// Only this request's own rejection proves it was never sent.
pub(crate) fn blocked(error: &kube::Error) -> bool {
    let kube::Error::Service(inner) = error else {
        return false;
    };
    let cause: &(dyn std::error::Error + 'static) = inner.as_ref();
    std::iter::successors(Some(cause), |e| e.source())
        .any(<dyn std::error::Error>::is::<ReaderChanged>)
}

// The editor compares credentials only within one operation.
pub(crate) fn same_reader(
    mut request: Request<Body>,
) -> std::result::Result<Request<Body>, tower::BoxError> {
    match request.extensions_mut().remove::<Guard>() {
        Some(Guard::Session(dispatch)) if !dispatch.admit() => return Err(ReaderChanged.into()),
        Some(Guard::Editor(checked)) => {
            let current = request
                .headers()
                .get(http::header::AUTHORIZATION)
                .map(|value| Sha256::digest(value.as_bytes()).into());
            if checked.changed.get().is_some()
                || checked.authorization.get_or_init(|| current) != &current
            {
                let _ = checked.changed.set(());
                return Err(ReaderChanged.into());
            }
        }
        _ => {}
    }
    Ok(request)
}

pub(crate) struct Editing {
    pub id: String,
    pub temporary: Mutex<Revisions>,
    pub reading: Mutex<Option<Reading>>,
}

pub(crate) struct Reading {
    pub key: String,
    pub timestamp: i64,
    pub text: String,
}

impl Editing {
    pub fn new() -> Self {
        Self {
            id: uuid::Uuid::new_v4().to_string(),
            temporary: Mutex::default(),
            reading: Mutex::default(),
        }
    }
}
