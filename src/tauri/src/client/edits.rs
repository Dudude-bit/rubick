//! Each installed client owns its editor requests, including when a renewal
//! replaced the client without changing the context or the active tab.

use crate::config::YamlHistoryEntry;
use crate::error::{Error, Result};
use http::Request;
use kube::{client::Body, Client};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::sync::{Arc, OnceLock};
use tokio::sync::Mutex;

pub(crate) type Revisions = BTreeMap<String, Vec<YamlHistoryEntry>>;

#[derive(Default)]
struct Checked {
    authorization: OnceLock<Option<[u8; 32]>>,
    changed: OnceLock<()>,
}

pub(crate) struct EditRequests {
    pub client: Client,
    checked: Arc<Checked>,
}

impl EditRequests {
    pub fn new(client: &Arc<Client>) -> Self {
        let checked = Arc::<Checked>::default();
        let shared = checked.clone();
        let namespace = client.default_namespace().to_owned();
        let client = client.clone();
        let requests = tower::service_fn(move |mut request: Request<Body>| {
            request.extensions_mut().insert(shared.clone());
            let client = client.clone();
            async move { client.send(request).await }
        });
        Self {
            client: Client::new(requests, namespace),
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
#[error("editor connection changed")]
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

// After kube's refresh and before transport. Only the requests for one editor operation share this check.
pub(crate) fn same_reader(
    mut request: Request<Body>,
) -> std::result::Result<Request<Body>, tower::BoxError> {
    if let Some(checked) = request.extensions_mut().remove::<Arc<Checked>>() {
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
