//! The timeline as the window asks for it: a page at a time, and what is
//! kept of it on this machine.

use tauri::State;

use crate::commands::settings::{off_main, with_config};
use crate::error::{Error, Result};
use crate::state::parts::{Replies, Reply};
use crate::state::AppState;
use crate::timeline::follow::{ask, Control};
use crate::timeline::{Kept, TimelinePage, TimelineQuery};

/// One page of a cluster's timeline, from memory: the first ask for a
/// cluster reads what was kept of it from disk.
#[tauri::command]
pub async fn timeline_read(
    query: TimelineQuery,
    state: State<'_, AppState>,
) -> Result<Reply<TimelinePage>> {
    let timelines = state.timeline.clone();
    let sending = state.replies.journal(query.context.clone());
    timelines.start_writer();
    crate::client::clock::timed(
        &state.perf,
        "timelineRead",
        off_main(move || {
            let page = timelines.cluster(&query.context).page(&query);
            sending.deliver(Ok(page))
        }),
    )
    .await
}

/// Whether `follow` found another cluster under the name than the one its
/// timeline was kept for, which then starts over.
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Following {
    pub another_cluster: bool,
}

/// Records the cluster on screen: the followed kinds and its events, on the
/// shared watches, read across the cluster, and in the window's namespaces
/// `scope` where the cluster refuses a kind across it. Asked again with the
/// same context, it moves those namespaces only.
#[tauri::command]
pub async fn timeline_follow(
    scope: Option<Vec<String>>,
    retry: bool,
    state: State<'_, AppState>,
) -> Result<Following> {
    follow(&state, scope, retry).await
}

async fn follow(state: &AppState, scope: Option<Vec<String>>, retry: bool) -> Result<Following> {
    let scope = crate::commands::helpers::scope_of(scope)?;
    let timelines = state.timeline.clone();
    timelines.start_writer();
    let unchanged = Following {
        another_cluster: false,
    };
    let (context, request) = {
        let _lifecycle = state.cluster_lifecycle.lock();
        let context = state.here()?.context;
        if retry && timelines.tell(&context, Control::Retry) {
            return Ok(unchanged);
        }
        (context, timelines.begin_follow())
    };
    let current = || {
        timelines.latest_follow(request)
            && state.get_current_context().as_deref() == Some(context.as_str())
    };
    let cluster = cluster_of(&timelines, &context).await?;
    // A replaced client may point at another cluster under the same
    // name. After three changes prefer an unchecked identity to a guess.
    for attempt in 0..=3 {
        let here = {
            let _lifecycle = state.cluster_lifecycle.lock();
            if !current() {
                return Ok(unchanged);
            }
            state.here()?
        };
        let read = if attempt < 3 {
            Some(
                kube::Api::<k8s_openapi::api::core::v1::Namespace>::all((*here.client).clone())
                    .get("kube-system")
                    .await,
            )
        } else {
            None
        };
        if !current() {
            return Ok(unchanged);
        }
        let prepared = if timelines.follows(&context) {
            None
        } else {
            Some(state.feeds.prepare(&here, ask(scope.clone())).await)
        };
        let _lifecycle = state.cluster_lifecycle.lock();
        if !current() {
            return Ok(unchanged);
        }
        let another_cluster = if let Some(read) = read {
            let Some(another) = identify(state, &context, &here.client, &cluster, read) else {
                continue;
            };
            another
        } else {
            if !state.still_holds(&context, &here.client) {
                continue;
            }
            cluster.unsettled();
            false
        };
        if let Some(prepared) = prepared {
            timelines.follow(context, prepared?());
        } else if !timelines.tell(&context, Control::Rescope(scope.clone())) {
            continue;
        }
        return Ok(Following { another_cluster });
    }
    let _lifecycle = state.cluster_lifecycle.lock();
    if current() {
        cluster.unsettled();
    }
    Ok(unchanged)
}

async fn cluster_of(
    timelines: &std::sync::Arc<crate::timeline::Timelines>,
    context: &str,
) -> Result<std::sync::Arc<crate::timeline::ClusterTimeline>> {
    let timelines = timelines.clone();
    let context = context.to_string();
    off_main(move || Ok(timelines.cluster(&context))).await
}

/// What `read` says of which cluster `cluster` is, applied only while
/// `client` is still the one held for `context`. The caller holds
/// `cluster_lifecycle` through publication. `None` where it was
/// replaced: the read says nothing of the cluster held now. A reader who may
/// not read kube-system cannot tell, and nothing is dropped.
pub(crate) fn identify(
    state: &AppState,
    context: &str,
    client: &std::sync::Arc<kube::Client>,
    cluster: &crate::timeline::ClusterTimeline,
    read: kube::Result<k8s_openapi::api::core::v1::Namespace>,
) -> Option<bool> {
    if !state.still_holds(context, client) {
        return None;
    }
    Some(match read {
        Ok(namespace) => namespace
            .metadata
            .uid
            .is_some_and(|identity| cluster.seen_cluster(identity)),
        Err(error) => {
            cluster.not_identified(Error::from(error).said());
            false
        }
    })
}

/// A timeline is on screen: the ownership index is kept reading, and what it
/// reads by name of the kinds the followed watches do not read is told to
/// the recorder. Said again every 30 s while one is; the index idles out on
/// its own once nothing asks.
#[tauri::command]
pub async fn timeline_hold(scope: Option<Vec<String>>, state: State<'_, AppState>) -> Result<bool> {
    let scope = crate::commands::helpers::scope_of(scope)?;
    let here = state.here()?;
    let index = state.ownership.ensure_on(&here, scope).await?;
    if !index.listened() {
        let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
        if state.timeline.tell(&here.context, Control::Meta(rx)) {
            index.listen(tx);
        }
    }
    Ok(true)
}

/// How much is kept on disk, and whether keeping is on.
#[tauri::command]
pub async fn timeline_kept(state: State<'_, AppState>) -> Result<Kept> {
    let timelines = state.timeline.clone();
    off_main(move || Ok(timelines.kept())).await
}

/// Keeping between restarts on or off. Off stops writing; what is kept
/// stays until it is cleared.
#[tauri::command]
pub async fn timeline_set_keep(keep: bool, state: State<'_, AppState>) -> Result<()> {
    state
        .timeline
        .keep_saved(keep, with_config(move |config| config.timeline.keep = keep))
        .await
}

/// Forgets every cluster's timeline, here and on disk.
#[tauri::command]
pub async fn timeline_clear(state: State<'_, AppState>) -> Result<()> {
    let timelines = state.timeline.clone();
    let replies = state.replies.clone();
    off_main(move || clear_history(&timelines, &replies)).await
}

pub(crate) fn clear_history(
    timelines: &crate::timeline::Timelines,
    replies: &Replies,
) -> Result<()> {
    replies.clear_journal();
    let result = timelines.clear();
    replies.clear_journal();
    result.map_err(|error| Error::Internal(format!("Could not clear the timeline: {error}")))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ownership::{slots::SlotHost, KindKey, SlotKey};
    use http::{Request, Response};
    use kube::client::Body;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Arc;
    use std::time::Duration;
    use tokio::sync::{Notify, Semaphore};

    const IDENTITY: &str = "/api/v1/namespaces/kube-system";

    #[derive(Default)]
    struct Gate {
        entered: Notify,
        resume: Notify,
        used: AtomicBool,
    }

    fn client(delay: &'static str, gate: Arc<Gate>) -> kube::Client {
        let service = tower::service_fn(move |request: Request<Body>| {
            let gate = gate.clone();
            async move {
                let path = request.uri().path();
                if path == delay && !gate.used.swap(true, Ordering::SeqCst) {
                    gate.entered.notify_one();
                    gate.resume.notified().await;
                }
                let body = match path {
                    IDENTITY => {
                        r#"{"kind":"Namespace","apiVersion":"v1","metadata":{"name":"kube-system","uid":"the-cluster"}}"#
                    }
                    "/apis" => r#"{"kind":"APIGroupList","apiVersion":"v1","groups":[]}"#,
                    _ => panic!("unexpected read {path}"),
                };
                Ok::<_, std::convert::Infallible>(Response::new(Body::from(
                    body.as_bytes().to_vec(),
                )))
            }
        });
        kube::Client::new(service, "default")
    }

    fn two_tabs(delay: &'static str) -> (AppState, Arc<Gate>) {
        let mut state = AppState::new().unwrap();
        state.feeds = Arc::new(crate::feeds::Feeds::new((
            Arc::new(Semaphore::new(0)),
            Arc::new(Semaphore::new(0)),
        )));
        let gate = Arc::new(Gate::default());
        state
            .client_manager
            .install("first", Arc::new(client(delay, gate.clone())), None);
        state
            .client_manager
            .install("second", Arc::new(client("", Arc::default())), None);
        state.set_current_context(Some("first".into()));
        (state, gate)
    }

    async fn switch_during(delay: &'static str, start_second: bool) {
        let (state, gate) = two_tabs(delay);
        let first = follow(&state, None, false);
        let switch = async {
            gate.entered.notified().await;
            state.set_current_context(Some("second".into()));
            if start_second {
                follow(&state, None, false).await.expect("the active tab");
            }
            gate.resume.notify_one();
        };
        let (result, ()) = tokio::time::timeout(Duration::from_secs(4), async {
            tokio::join!(first, switch)
        })
        .await
        .expect("delayed request completes");
        assert!(!result.unwrap().another_cluster);
        assert!(
            state.feeds.context("first").is_none(),
            "the hidden tab started watches"
        );
        assert!(
            !state.timeline.tell("first", Control::Retry),
            "the hidden tab took over"
        );
        assert_eq!(state.timeline.tell("second", Control::Retry), start_second);
    }

    /// The preceding connection stays open when the user selects another tab.
    #[tokio::test]
    async fn a_late_identity_read_cannot_replace_the_active_timeline() {
        switch_during(IDENTITY, true).await;
    }

    /// Discovery is another await after both the identity check and the first rescope.
    #[tokio::test]
    async fn a_late_discovery_cannot_replace_the_active_timeline() {
        switch_during("/apis", true).await;
    }

    /// The active context can change before its follow command has even been sent.
    #[tokio::test]
    async fn a_hidden_tab_cannot_publish_while_the_new_tab_has_no_follower() {
        switch_during(IDENTITY, false).await;
    }

    /// Two scopes on the same client can finish in the opposite order.
    #[tokio::test]
    async fn a_late_namespace_choice_cannot_rescope_the_current_follower() {
        let (state, gate) = two_tabs(IDENTITY);
        let first = follow(&state, Some(vec!["old".into()]), false);
        let latest = async {
            gate.entered.notified().await;
            follow(&state, Some(vec!["shop".into()]), false)
                .await
                .expect("current scope");
            gate.resume.notify_one();
        };
        let (result, ()) = tokio::time::timeout(Duration::from_secs(4), async {
            tokio::join!(first, latest)
        })
        .await
        .expect("both scopes settle");
        assert!(!result.unwrap().another_cluster);
        assert_shop_only(&state).await;
    }

    /// A retry while a new scope waits for identity must wake the same
    /// subscription without superseding the namespace change.
    #[tokio::test]
    async fn watch_again_does_not_displace_a_scope_that_is_still_being_read() {
        let (state, gate) = two_tabs(IDENTITY);
        gate.used.store(true, Ordering::SeqCst);
        follow(&state, Some(vec!["old".into()]), false)
            .await
            .unwrap();
        let original = state.feeds.context("first").unwrap().serving();
        gate.used.store(false, Ordering::SeqCst);
        let next = follow(&state, Some(vec!["shop".into()]), false);
        let retry = async {
            gate.entered.notified().await;
            let woken = original.retry();
            follow(&state, Some(vec!["old".into()]), true)
                .await
                .unwrap();
            woken.await;
            gate.resume.notify_one();
        };
        let (result, ()) =
            tokio::time::timeout(Duration::from_secs(4), async { tokio::join!(next, retry) })
                .await
                .expect("the running recorder handled Retry");
        result.unwrap();
        assert!(Arc::ptr_eq(
            &original,
            &state.feeds.context("first").unwrap().serving()
        ));
        assert_shop_only(&state).await;
    }

    async fn assert_shop_only(state: &AppState) {
        let generation = state.feeds.context("first").unwrap().serving();
        let after_rescope = generation.retry();
        follow(state, Some(vec!["shop".into()]), true)
            .await
            .unwrap();
        tokio::time::timeout(Duration::from_secs(2), after_rescope)
            .await
            .expect("earlier controls delivered");
        let slot = |namespace: Option<&str>| SlotKey {
            kind: KindKey {
                group: "apps".into(),
                plural: "deployments".into(),
            },
            namespace: namespace.map(str::to_string),
        };
        generation.refused(&slot(None), "forbidden".into(), None);
        assert!(
            generation.holds(&slot(Some("shop"))),
            "the new scope was lost"
        );
        assert!(!generation.holds(&slot(Some("old"))));
    }
}
