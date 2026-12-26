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

/// The name whose cluster changed, even if the window has since moved on.
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Following {
    pub another_cluster: Option<String>,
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
    follow_then(state, scope, retry, || {}).await
}

async fn follow_then(
    state: &AppState,
    scope: Option<Vec<String>>,
    retry: bool,
    mut before_publish: impl FnMut(),
) -> Result<Following> {
    let scope = crate::commands::helpers::scope_of(scope)?;
    let timelines = state.timeline.clone();
    timelines.start_writer();
    let unchanged = Following {
        another_cluster: None,
    };
    let (context, request, woken) = {
        let _lifecycle = state.cluster_lifecycle.lock();
        let context = state.here()?.context;
        let Some((request, woken)) = timelines.begin_follow(&context, retry) else {
            return Ok(unchanged);
        };
        (context, request, woken)
    };
    let current = || {
        timelines.latest_scope(request)
            && state.get_current_context().as_deref() == Some(context.as_str())
    };
    let cluster = cluster_of(&timelines, &context).await?;
    // A replaced client may point at another cluster under the same
    // name. After three changes prefer an unchecked identity to a guess.
    for attempt in 0..=3 {
        let (here, reading) = {
            let _lifecycle = state.cluster_lifecycle.lock();
            if !current() {
                return Ok(unchanged);
            }
            (state.here()?, cluster.connection())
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
        let observed = {
            let _lifecycle = state.cluster_lifecycle.lock();
            if timelines.latest_identity(request) && cluster.connection() != reading {
                continue;
            }
            let uid = read
                .as_ref()
                .and_then(|result| result.as_ref().ok())
                .and_then(|namespace| namespace.metadata.uid.as_deref())
                .filter(|uid| !uid.trim().is_empty());
            if let Some(uid) = uid {
                // A tab switch can supersede this view, but a parked session
                // must still learn that its own server has changed.
                let _ = state.observe_cluster(&context, &here.client, uid);
            }
            if !current() {
                return Ok(unchanged);
            }
            if !state.still_holds(&context, &here.client) {
                continue;
            }
            // A held client can outlive its cluster. Invalidate the old watches
            // now, but keep the previous UID until discovery succeeds.
            if timelines.latest_identity(request)
                && uid.is_some_and(|uid| cluster.contradicts_checked_uid(uid))
            {
                state.client_manager.served().forget(&context);
                state.client_replaced(&context);
            }
            cluster.connection()
        };
        let prepared = if timelines.follows(&context) {
            None
        } else {
            Some(state.feeds.prepare(&here, ask(scope.clone())).await)
        };
        before_publish();
        let _lifecycle = state.cluster_lifecycle.lock();
        if !current() {
            return Ok(unchanged);
        }
        if !state.still_holds(&context, &here.client)
            || (timelines.latest_identity(request) && cluster.connection() != observed)
        {
            continue;
        }
        // Retry woke the old follower. A reconnect may have removed it
        // or a pending rescope may already have opened its replacement.
        let start = match prepared {
            _ if woken && timelines.follows(&context) => None,
            _ if !woken && timelines.tell(&context, Control::Rescope(scope.clone())) => None,
            Some(start) => Some(start?),
            None => continue,
        };
        // Once the UID changes, this call must return the name to the window.
        let changed = if !timelines.latest_identity(request) {
            false
        } else if let Some(read) = read {
            let Some(another) = identify(state, &context, &here.client, &cluster, read) else {
                continue;
            };
            another
        } else {
            cluster.unsettled();
            false
        };
        let another_cluster = changed.then(|| context.clone());
        if let Some(start) = start {
            timelines.follow(context, start());
        }
        return Ok(Following { another_cluster });
    }
    let _lifecycle = state.cluster_lifecycle.lock();
    if current() && timelines.latest_identity(request) {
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
            .filter(|uid| !uid.trim().is_empty())
            .is_some_and(|uid| {
                let _ = state.observe_cluster(context, client, &uid);
                cluster.seen_cluster(uid)
            }),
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
        let listening = {
            let _lifecycle = here.hold_client()?;
            state.timeline.tell(&here.context, Control::Meta(rx))
        };
        if listening {
            index.listen(tx);
        }
    }
    Ok(true)
}

/// How much is kept on disk, and whether keeping is on.
#[tauri::command]
pub async fn timeline_kept(state: State<'_, AppState>) -> Result<Kept> {
    let timelines = state.timeline.clone();
    off_main(move || timelines.kept().map_err(Error::from)).await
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
        deny_discovery: AtomicBool,
        previous: AtomicBool,
    }

    fn client(delay: &'static str, gate: Arc<Gate>) -> kube::Client {
        let service = tower::service_fn(move |request: Request<Body>| {
            let gate = gate.clone();
            async move {
                let path = request.uri().path();
                let previous = gate.previous.load(Ordering::SeqCst);
                if path == delay && !gate.used.swap(true, Ordering::SeqCst) {
                    gate.entered.notify_one();
                    gate.resume.notified().await;
                }
                if path == "/apis" && gate.deny_discovery.swap(false, Ordering::SeqCst) {
                    let (status, error) =
                        crate::client::served::test_server::failure(403, "Forbidden");
                    return Ok(Response::builder()
                        .status(status)
                        .body(Body::from(error.into_bytes()))
                        .unwrap());
                }
                let body = match path {
                    IDENTITY if previous => {
                        r#"{"kind":"Namespace","apiVersion":"v1","metadata":{"name":"kube-system","uid":"previous"}}"#
                    }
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

    /// The window can switch tabs before receiving either command's reply.
    /// Forget the original context exactly once, never the active tab.
    #[tokio::test]
    async fn a_replacement_names_the_context_for_an_initial_follow_and_retry() {
        for retry in [false, true] {
            let (state, _) = two_tabs("");
            state
                .timeline
                .cluster("first")
                .seen_cluster("previous".into());
            state.client_replaced("first");
            let changed = follow(&state, None, retry).await.unwrap();
            state.set_current_context(Some("second".into()));
            assert_eq!(
                serde_json::json!(changed),
                serde_json::json!({"anotherCluster":"first"})
            );
            state.set_current_context(Some("first".into()));
            let same = follow(&state, None, retry).await.unwrap();
            assert_eq!(
                serde_json::json!(same),
                serde_json::json!({"anotherCluster":null})
            );
        }
    }

    /// The second identity is conclusive before a failed discovery can hide it.
    #[tokio::test]
    async fn a_cluster_uid_change_is_binding_before_discovery_can_fail() {
        let (state, gate) = two_tabs("");
        let here = state.here().unwrap();
        let manager = &state.client_manager;
        gate.previous.store(true, Ordering::SeqCst);
        gate.deny_discovery.store(true, Ordering::SeqCst);
        assert!(follow(&state, None, false).await.unwrap_err().is_refusal());
        assert!(manager.editing("first", &here.client).is_ok());
        gate.previous.store(false, Ordering::SeqCst);
        gate.deny_discovery.store(true, Ordering::SeqCst);
        assert!(follow(&state, None, false).await.unwrap_err().is_refusal());
        assert!(matches!(
            manager.editing("first", &here.client),
            Err(Error::NotConnected(_))
        ));
    }

    /// An editor can see the replacement between discovery and the journal's publication.
    #[tokio::test]
    async fn a_cluster_uid_change_detected_after_discovery_rejects_the_earlier_journal_answer() {
        let (state, gate) = two_tabs("");
        gate.previous.store(true, Ordering::SeqCst);
        let here = state.here().unwrap();
        let mut switched = false;
        follow_then(&state, None, false, || {
            if !switched {
                switched = true;
                gate.previous.store(false, Ordering::SeqCst);
                assert!(matches!(
                    here.observe_cluster("the-cluster"),
                    Err(Error::NotConnected(_))
                ));
            }
        })
        .await
        .unwrap();
        let journal = state.timeline.cluster("first");
        assert!(
            journal.contradicts_checked_uid("previous"),
            "the journal vouched for a superseded identity"
        );
        assert!(!journal.contradicts_checked_uid("the-cluster"));
    }

    /// An answer already on its way from A cannot vouch for a connection rejected by the editor.
    #[tokio::test]
    async fn a_cluster_uid_change_during_the_read_rechecks_the_journal_identity() {
        let (state, gate) = two_tabs(IDENTITY);
        let here = state.here().unwrap();
        here.observe_cluster("previous").unwrap();
        gate.previous.store(true, Ordering::SeqCst);
        let change = async {
            gate.entered.notified().await;
            gate.previous.store(false, Ordering::SeqCst);
            assert!(matches!(
                here.observe_cluster("the-cluster"),
                Err(Error::NotConnected(_))
            ));
            gate.resume.notify_one();
        };
        let (result, ()) = tokio::time::timeout(Duration::from_secs(3), async {
            tokio::join!(follow(&state, None, false), change)
        })
        .await
        .unwrap();
        result.unwrap();
        let journal = state.timeline.cluster("first");
        assert!(journal.contradicts_checked_uid("previous"));
        assert!(!journal.contradicts_checked_uid("the-cluster"));
    }

    /// A rejected discovery must not consume the UID change, even if the
    /// application restarts before the user tries Watch again.
    #[tokio::test]
    async fn a_replacement_waits_for_discovery_before_confirming_the_new_uid() {
        rejected_discovery(true).await;
    }

    /// Returning to a held tab reuses the client. A changed UID must
    /// invalidate even a previously trusted live range on a failed open.
    #[tokio::test]
    async fn a_replacement_behind_a_held_client_cannot_leave_its_earlier_rows_confirmed() {
        rejected_discovery(false).await;
    }

    async fn rejected_discovery(cold: bool) {
        use crate::timeline::{Identity, RowSays, Show, TimelineRow, Timelines};
        let (mut state, gate) = two_tabs("");
        let root = tempfile::tempdir().unwrap();
        let events = state.event_tx.clone();
        let open = || {
            Arc::new(Timelines::new(
                Some(root.path().to_owned()),
                true,
                events.clone(),
            ))
        };
        let prior = open();
        let cluster = prior.cluster("first");
        cluster.seen_cluster("previous".into());
        cluster.change(TimelineRow {
            id: "before".into(),
            seq: 0,
            at: chrono::Utc::now().timestamp_millis(),
            kind: "Deployment".into(),
            group: "apps".into(),
            namespace: Some("shop".into()),
            name: "old".into(),
            what: RowSays::Created,
            at_relist: false,
        });
        prior.flush();
        state.timeline = if cold { open() } else { prior };
        gate.deny_discovery.store(true, Ordering::SeqCst);
        let denied = follow(&state, None, false).await.unwrap_err();
        assert!(denied.is_refusal());
        assert!(!state.timeline.follows("first"));
        let query = TimelineQuery {
            context: "first".into(),
            subject: None,
            scope: None,
            from: 0,
            show: Show::All,
            after: None,
            before: None,
        };
        let page = state.timeline.cluster("first").page(&query);
        assert_eq!(page.identity, Identity::NotChecked);
        assert_eq!(page.rows.len(), 1);
        assert_eq!(page.rows[0].name, "old");
        assert!(page
            .vouched
            .iter()
            .all(|range| range.first > page.rows[0].seq));
        state.timeline.flush();
        state.timeline = open();
        let changed = follow(&state, None, true).await.unwrap();
        assert_eq!(
            serde_json::json!(changed),
            serde_json::json!({"anotherCluster":"first"})
        );
        let current = state.timeline.cluster("first").page(&query);
        assert!(current.rows.is_empty());
        assert_eq!(current.identity, Identity::Known);
        state.timeline.finish(&state.cluster_lifecycle);
    }

    /// A page still watching Events may hold the old cluster's snapshot
    /// when revisiting a tab whose client was reused across a UID change.
    #[tokio::test]
    async fn a_replacement_behind_a_held_client_does_not_inherit_the_other_pages_events() {
        let (state, _) = two_tabs("");
        let cluster = state.timeline.cluster("first");
        cluster.seen_cluster("previous".into());
        let mut request = ask(None);
        request.kinds.retain(|kind| kind.plural == "events");
        let here = state.here().unwrap();
        let _other = state.feeds.subscribe(&here, request).await.unwrap();
        let shared = state.feeds.context("first").unwrap();
        list_event(&shared.serving(), "old");
        let answer = follow(&state, None, false).await.unwrap();
        assert_eq!(answer.another_cluster.as_deref(), Some("first"));
        let current = shared.newest();
        list_event(&current, "new");
        let drained = current.retry();
        assert!(state.timeline.tell("first", Control::Retry));
        tokio::time::timeout(Duration::from_secs(2), drained)
            .await
            .unwrap();
        let page = cluster.page(&TimelineQuery {
            context: "first".into(),
            subject: None,
            scope: None,
            from: 0,
            show: crate::timeline::Show::Warnings,
            after: None,
            before: None,
        });
        let ids: Vec<_> = page.rows.iter().map(|row| row.id.as_str()).collect();
        assert_eq!(ids, ["new"]);
    }

    fn list_event(generation: &crate::feeds::Generation, uid: &str) {
        use kube::runtime::watcher::Event;
        let resource =
            kube::discovery::ApiResource::erase::<k8s_openapi::api::core::v1::Event>(&());
        let slot = SlotKey {
            kind: crate::feeds::key_of(&resource),
            namespace: None,
        };
        let stop = tokio_util::sync::CancellationToken::new();
        let event = serde_json::from_value(serde_json::json!({
            "apiVersion":"v1", "kind":"Event", "metadata":{"name":uid,"uid":uid,"namespace":"shop"},
            "type":"Warning", "reason":"BackOff", "lastTimestamp":chrono::Utc::now().to_rfc3339(),
            "involvedObject":{"kind":"Pod","name":"web","namespace":"shop"}
        }))
        .unwrap();
        for update in [Event::Init, Event::InitApply(event), Event::InitDone] {
            generation.saw(&slot, &resource, update, &stop);
        }
    }

    async fn reconnected() -> AppState {
        let (state, gate) = two_tabs("");
        gate.previous.store(true, Ordering::SeqCst);
        follow(&state, Some(vec!["shop".into()]), false)
            .await
            .unwrap();
        state
            .client_manager
            .install("first", Arc::new(client("", Arc::default())), None);
        state.client_replaced("first");
        state
    }

    /// A cluster can change behind the same endpoint while an existing
    /// follower is waiting for its watch to recover.
    #[tokio::test]
    async fn a_replacement_behind_the_same_client_is_reported_by_watch_again() {
        let (state, gate) = two_tabs("");
        gate.previous.store(true, Ordering::SeqCst);
        let first = follow(&state, Some(vec!["shop".into()]), false)
            .await
            .unwrap();
        assert_eq!(first.another_cluster, None);
        let feeds = state.feeds.context("first").unwrap();
        let original = feeds.newest();
        gate.previous.store(false, Ordering::SeqCst);
        let answer = follow(&state, Some(vec!["old".into()]), true)
            .await
            .unwrap();
        assert_eq!(answer.another_cluster.as_deref(), Some("first"));
        assert_ne!(original.id(), feeds.newest().id());
        assert_eq!(
            follow(&state, None, true).await.unwrap().another_cluster,
            None
        );
        assert_shop_only(&state).await;
    }

    /// Retrying an existing watch must check a replacement's identity
    /// without overwriting the active reader's namespace selection.
    #[tokio::test]
    async fn a_replacement_is_reported_by_retry_on_a_running_follower() {
        let state = reconnected().await;
        let answer = follow(&state, Some(vec!["old".into()]), true)
            .await
            .unwrap();
        assert_eq!(
            serde_json::json!(answer),
            serde_json::json!({"anotherCluster":"first"})
        );
        assert_shop_only(&state).await;
    }

    /// A retry woken on A cannot acknowledge B unless discovery on
    /// the reconnected client succeeds and there is a new follower.
    #[tokio::test]
    async fn a_lost_reader_during_retry_requires_fresh_discovery_before_confirming_a_uid() {
        let (state, gate) = two_tabs(IDENTITY);
        gate.previous.store(true, Ordering::SeqCst);
        gate.used.store(true, Ordering::SeqCst);
        follow(&state, Some(vec!["shop".into()]), false)
            .await
            .unwrap();
        let original = state.feeds.context("first").unwrap().serving();
        list_event(&original, "before");
        let drained = original.retry();
        assert!(state.timeline.tell("first", Control::Retry));
        tokio::time::timeout(Duration::from_secs(2), drained)
            .await
            .unwrap();
        gate.used.store(false, Ordering::SeqCst);
        let retry = follow(&state, Some(vec!["shop".into()]), true);
        let change = async {
            gate.entered.notified().await;
            state.client_manager.disconnect("first");
            state.client_replaced("first");
            let fresh = Arc::new(Gate::default());
            fresh.deny_discovery.store(true, Ordering::SeqCst);
            state
                .client_manager
                .install("first", Arc::new(client("", fresh)), None);
            state.client_replaced("first");
            assert!(!state.timeline.follows("first"));
            gate.resume.notify_one();
        };
        let (answer, ()) = tokio::time::timeout(Duration::from_secs(4), async {
            tokio::join!(retry, change)
        })
        .await
        .unwrap();
        let page = state.timeline.cluster("first").page(&TimelineQuery {
            context: "first".into(),
            subject: None,
            scope: None,
            from: 0,
            show: crate::timeline::Show::Warnings,
            after: None,
            before: None,
        });
        let rows: Vec<_> = page.rows.iter().map(|row| row.id.as_str()).collect();
        assert_eq!(
            (answer.as_ref().is_err_and(Error::is_refusal), rows),
            (true, vec!["before"]),
            "retry returned {answer:?}"
        );
        assert_eq!(page.identity, crate::timeline::Identity::NotChecked);
        assert!(!state.timeline.follows("first"));
        let retry = follow(&state, Some(vec!["shop".into()]), true)
            .await
            .unwrap();
        assert_eq!(retry.another_cluster.as_deref(), Some("first"));
        assert!(state.timeline.follows("first"));
        assert_shop_only(&state).await;
    }

    /// A retry must also find its follower alive at the point where it
    /// publishes, after the first check decided no preparation was needed.
    #[tokio::test]
    async fn a_lost_reader_before_retry_publication_is_restarted() {
        let state = reconnected().await;
        let mut interrupted = false;
        let answer = follow_then(&state, Some(vec!["shop".into()]), true, || {
            if !interrupted {
                assert!(state.timeline.follows("first"));
                state.timeline.disconnect("first");
                interrupted = true;
            }
        })
        .await
        .unwrap();
        assert!(
            interrupted && state.timeline.follows("first"),
            "retry confirmed a UID without a follower"
        );
        assert_eq!(answer.another_cluster.as_deref(), Some("first"));
        assert_shop_only(&state).await;
    }

    /// A follower can stop just after being found. Restarting it must
    /// return the UID change that the failed rescope could not deliver.
    #[tokio::test]
    async fn a_replacement_is_reported_when_the_follower_ends_before_rescope() {
        let state = reconnected().await;
        let mut interrupted = false;
        let answer = follow_then(&state, Some(vec!["shop".into()]), false, || {
            if !interrupted {
                assert!(state.timeline.follows("first"));
                state.timeline.disconnect("first");
                interrupted = true;
            }
        })
        .await
        .unwrap();
        assert!(interrupted && state.timeline.follows("first"));
        assert_eq!(
            serde_json::json!(answer),
            serde_json::json!({"anotherCluster":"first"})
        );
    }

    /// Reconnecting immediately can otherwise rescope a task that has
    /// already lost its feeds and is about to exit.
    #[tokio::test]
    async fn disconnect_releases_the_follower_before_its_queue_drains() {
        let (state, _) = two_tabs("");
        follow(&state, None, false).await.unwrap();
        assert!(state.timeline.follows("first"));
        state.client_manager.disconnect("first");
        state.client_replaced("first");
        assert!(!state.timeline.follows("first"));
        assert!(!state.timeline.tell("first", Control::Retry));
    }

    /// The map and audit also create the context's first shared feeds.
    /// A delayed subscriber must not seed them with a replaced client.
    #[tokio::test]
    async fn an_old_page_cannot_install_the_timelines_first_watch() {
        let (state, _) = two_tabs("");
        let before = state.here().unwrap();
        state
            .client_manager
            .install("first", Arc::new(client("", Arc::default())), None);
        state.client_replaced("first");
        let mut request = ask(None);
        request.kinds.retain(|kind| kind.plural == "events");
        let result = state.feeds.subscribe(&before, request).await;
        assert!(matches!(result, Err(Error::NotConnected(_))));
        assert!(state.feeds.context("first").is_none());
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
        assert!(result.unwrap().another_cluster.is_none());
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

    /// The exit tick is final even when a pending discovery resumes.
    #[tokio::test]
    async fn a_follow_waiting_for_discovery_cannot_restart_recording_after_exit() {
        let (state, gate) = two_tabs("/apis");
        let reading = follow(&state, None, false);
        let exit = async {
            gate.entered.notified().await;
            crate::quit::WayOut::of(&state).take().await;
            gate.resume.notify_one();
        };
        let (answer, ()) = tokio::time::timeout(Duration::from_secs(3), async {
            tokio::join!(reading, exit)
        })
        .await
        .unwrap();
        answer.unwrap();
        assert!(!state.timeline.follows("first"));
        assert!(state.feeds.context("first").is_none());
        follow(&state, None, false).await.unwrap();
        assert!(!state.timeline.follows("first"));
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
        assert!(result.unwrap().another_cluster.is_none());
        assert_shop_only(&state).await;
    }

    /// A delayed read of A must not undo B's confirmation when the
    /// new namespace selection still needs publishing on the same client.
    #[tokio::test]
    async fn a_delayed_scope_cannot_reverse_a_retry_that_confirmed_another_uid() {
        let (state, gate) = two_tabs(IDENTITY);
        gate.previous.store(true, Ordering::SeqCst);
        gate.used.store(true, Ordering::SeqCst);
        follow(&state, Some(vec!["old".into()]), false)
            .await
            .unwrap();
        gate.used.store(false, Ordering::SeqCst);
        let scope = follow(&state, Some(vec!["shop".into()]), false);
        let replace = async {
            gate.entered.notified().await;
            gate.previous.store(false, Ordering::SeqCst);
            let fresh = follow(&state, Some(vec!["old".into()]), true)
                .await
                .unwrap();
            assert_eq!(fresh.another_cluster.as_deref(), Some("first"));
            let current = state.feeds.context("first").unwrap().newest();
            list_event(&current, "fresh");
            let drained = current.retry();
            assert!(state.timeline.tell("first", Control::Retry));
            drained.await;
            gate.resume.notify_one();
            current.id()
        };
        let (delayed, winner) = tokio::time::timeout(Duration::from_secs(4), async {
            tokio::join!(scope, replace)
        })
        .await
        .unwrap();
        let held = state.timeline.cluster("first").page(&TimelineQuery {
            context: "first".into(),
            subject: None,
            scope: None,
            from: 0,
            show: crate::timeline::Show::Warnings,
            after: None,
            before: None,
        });
        let rows: Vec<_> = held.rows.iter().map(|row| row.id.as_str()).collect();
        assert_eq!(
            (delayed.unwrap().another_cluster, rows),
            (None, vec!["fresh"])
        );
        assert_eq!(state.feeds.context("first").unwrap().newest().id(), winner);
        let seq = held.rows[0].seq;
        assert!(held
            .vouched
            .iter()
            .any(|range| range.first <= seq && range.last.is_none_or(|last| seq <= last)));
        assert_shop_only(&state).await;
    }

    /// The retry can also win after the first UID check and before the
    /// scope command publishes. The old answer must be rejected here too.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_delayed_scope_rechecks_the_identity_before_publication() {
        let (state, gate) = two_tabs("");
        gate.previous.store(true, Ordering::SeqCst);
        follow(&state, Some(vec!["old".into()]), false)
            .await
            .unwrap();
        let delayed = follow_then(&state, Some(vec!["shop".into()]), false, || {
            gate.previous.store(false, Ordering::SeqCst);
            let retry = tokio::task::block_in_place(|| {
                tokio::runtime::Handle::current().block_on(follow(&state, None, true))
            })
            .unwrap();
            assert_eq!(retry.another_cluster.as_deref(), Some("first"));
        })
        .await
        .unwrap();
        assert_eq!(delayed.another_cluster, None);
        assert_shop_only(&state).await;
    }

    /// A retry while a new scope waits for identity must wake the same
    /// subscription without superseding the namespace change.
    #[tokio::test]
    async fn watch_again_does_not_displace_a_scope_that_is_still_being_read() {
        for reconnected in [false, true] {
            Box::pin(retry_during_rescope(reconnected)).await;
        }
    }

    async fn retry_during_rescope(reconnected: bool) {
        let (state, gate) = two_tabs(IDENTITY);
        gate.used.store(true, Ordering::SeqCst);
        follow(&state, Some(vec!["old".into()]), false)
            .await
            .unwrap();
        let original = state.feeds.context("first").unwrap().serving();
        if reconnected {
            state.client_replaced("first");
        }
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
        generation.refused(
            &slot(None),
            "forbidden".into(),
            &tokio_util::sync::CancellationToken::new(),
        );
        assert!(
            generation.holds(&slot(Some("shop"))),
            "the new scope was lost"
        );
        assert!(!generation.holds(&slot(Some("old"))));
    }
}
