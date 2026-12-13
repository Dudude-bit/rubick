//! A pod made for a check or a debugger, until its caller takes responsibility for it.

use k8s_openapi::api::core::v1::Pod;
use kube::api::{Api, DeleteParams, PostParams};
use kube::ResourceExt;

use super::params::{deletion_for, require_uid};
use crate::error::{Error, Result};

const CREATION: &str = "k8s-gui/creation";

pub(crate) struct TemporaryPod {
    api: Api<Pod>,
    name: String,
    marker: String,
    cleanup: Option<DeleteParams>,
}

impl TemporaryPod {
    pub(crate) async fn create(
        api: &Api<Pod>,
        mut pod: Pod,
        cleanup: DeleteParams,
    ) -> Result<(Self, String)> {
        // A lost POST response leaves us no UID. A name or debug label alone
        // cannot tell our pod from an earlier operation's.
        let marker = crate::utils::generate_id("pod");
        pod.annotations_mut()
            .insert(CREATION.into(), marker.clone());
        let mut guard = Self {
            api: api.clone(),
            name: pod.name_any(),
            marker,
            cleanup: Some(cleanup),
        };
        let created = match api.create(&PostParams::default(), &pod).await {
            Ok(created) => created,
            Err(error) => {
                let error = Error::from(error);
                if !error.is_unanswered() {
                    guard.keep();
                }
                return Err(error);
            }
        };
        let uid = require_uid(created.uid().unwrap_or_default())?;
        guard.cleanup = Some(deletion_for(uid.clone(), guard.cleanup.take())?);
        Ok((guard, uid))
    }

    pub(crate) fn keep(mut self) {
        self.cleanup = None;
    }

    pub(crate) async fn delete(&mut self) -> bool {
        let Some(params) = &self.cleanup else {
            return false;
        };
        match self.api.delete(&self.name, params).await {
            Ok(_) => {
                // A lost confirmation is not a reason for Drop to send DELETE twice.
                let uid = self
                    .cleanup
                    .take()
                    .and_then(|p| p.preconditions)
                    .and_then(|p| p.uid);
                let Some(uid) = uid else { return false };
                confirmed_gone(&self.api, &self.name, &uid).await
            }
            Err(kube::Error::Api(status)) if status.code == 404 => {
                self.cleanup = None;
                true
            }
            Err(_) => false,
        }
    }
}

/// Even a successful Status may be a 202 while the pod is still terminating.
pub(crate) async fn confirmed_gone(api: &Api<Pod>, name: &str, uid: &str) -> bool {
    match api.get_metadata(name).await {
        Ok(pod) => pod
            .metadata
            .uid
            .as_deref()
            .is_some_and(|found| !found.trim().is_empty() && found != uid),
        Err(kube::Error::Api(status)) => status.code == 404,
        Err(_) => false,
    }
}

impl Drop for TemporaryPod {
    fn drop(&mut self) {
        let Some(mut params) = self.cleanup.take() else {
            return;
        };
        let api = self.api.clone();
        let name = std::mem::take(&mut self.name);
        let marker = std::mem::take(&mut self.marker);
        tokio::spawn(async move {
            if params
                .preconditions
                .as_ref()
                .and_then(|p| p.uid.as_ref())
                .is_none()
            {
                let Ok(found) = api.get_metadata(&name).await else {
                    return;
                };
                if found.annotations().get(CREATION) != Some(&marker) {
                    return;
                }
                let Ok(pinned) = deletion_for(found.uid().unwrap_or_default(), Some(params)) else {
                    return;
                };
                params = pinned;
            }
            let _ = api.delete(&name, &params).await;
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    /// An unreadable confirmation must not trigger a second DELETE.
    #[tokio::test]
    async fn a_check_copy_reports_an_unread_delete_confirmation_without_retrying_the_write() {
        use http::{Method, Request, Response};
        use kube::client::Body;
        let (sent, mut requests) = tokio::sync::mpsc::unbounded_channel();
        let service = tower::service_fn(move |request: Request<Body>| {
            sent.send(request.method().clone()).unwrap();
            async move {
                let (code, reply) = match *request.method() {
                    Method::POST => (
                        201,
                        r#"{"metadata":{"name":"check","namespace":"shop","uid":"made-1"}}"#,
                    ),
                    Method::DELETE => (
                        202,
                        r#"{"kind":"Status","apiVersion":"v1","status":"Success","code":202}"#,
                    ),
                    Method::GET => (
                        403,
                        r#"{"kind":"Status","apiVersion":"v1","status":"Failure","code":403,"reason":"Forbidden","message":"Forbidden"}"#,
                    ),
                    _ => panic!("unexpected method"),
                };
                Ok::<_, std::convert::Infallible>(
                    Response::builder()
                        .status(code)
                        .body(Body::from(reply.as_bytes().to_vec()))
                        .unwrap(),
                )
            }
        });
        let api = Api::namespaced(kube::Client::new(service, "shop"), "shop");
        let mut pod = Pod::default();
        pod.metadata.name = Some("check".into());
        let (mut guard, _) = TemporaryPod::create(&api, pod, DeleteParams::default())
            .await
            .unwrap();
        assert!(!guard.delete().await);
        drop(guard);
        drop(api);
        for method in [Method::POST, Method::DELETE, Method::GET] {
            assert_eq!(requests.recv().await, Some(method));
        }
        assert_eq!(
            tokio::time::timeout(Duration::from_secs(2), requests.recv())
                .await
                .unwrap(),
            None
        );
    }

    /// A failed delete has to be retried without dropping either the UID or zero grace.
    #[tokio::test]
    async fn a_delete_that_failed_leaves_the_fallback_armed() {
        use http::{Method, Request, Response};
        use kube::client::Body;
        let (sent, mut requests) = tokio::sync::mpsc::unbounded_channel();
        let service = tower::service_fn(move |request: Request<Body>| {
            let sent = sent.clone();
            async move {
                let (code, reply) = if request.method() == Method::POST {
                    (
                        201,
                        r#"{"metadata":{"name":"check","namespace":"shop","uid":"made-1"}}"#,
                    )
                } else {
                    assert_eq!(request.method(), Method::DELETE);
                    let bytes = request.into_body().collect_bytes().await.unwrap();
                    let body: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
                    sent.send(body).unwrap();
                    (500, "{}")
                };
                Ok::<_, std::convert::Infallible>(
                    Response::builder()
                        .status(code)
                        .body(Body::from(reply.as_bytes().to_vec()))
                        .unwrap(),
                )
            }
        });
        let api = Api::namespaced(kube::Client::new(service, "shop"), "shop");
        let mut pod = Pod::default();
        pod.metadata.name = Some("check".into());
        let (mut guard, uid) =
            TemporaryPod::create(&api, pod, DeleteParams::default().grace_period(0))
                .await
                .unwrap();
        assert_eq!(uid, "made-1");
        assert!(!guard.delete().await);
        drop(guard);
        drop(api);
        for _ in 0..2 {
            let body = tokio::time::timeout(Duration::from_secs(2), requests.recv())
                .await
                .unwrap()
                .unwrap();
            assert_eq!(body["preconditions"]["uid"], "made-1");
            assert_eq!(body["gracePeriodSeconds"], 0);
        }
        assert_eq!(
            tokio::time::timeout(Duration::from_secs(2), requests.recv())
                .await
                .unwrap(),
            None
        );
    }
}
