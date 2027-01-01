use super::perf::IPC_TARGET_BYTES;
use super::{AppState, Here};
use crate::{Error, Result};
use parking_lot::Mutex;
use serde::Serialize;
use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;
use tokio::time::Instant;

#[derive(Debug, Serialize)]
pub struct ReplyPart {
    pub index: usize,
    pub count: usize,
    pub text: String,
}

#[derive(Debug, Serialize)]
#[serde(untagged)]
pub enum Reply<T> {
    Inline(T),
    Parts { delivery: Delivery },
}

/// Strings and arbitrary Kubernetes fields (including "delivery") stay inside the payload.
#[derive(Debug, Serialize)]
pub struct ReplyValue<T> {
    pub value: T,
}

#[derive(Debug, Serialize)]
pub struct Delivery {
    pub id: String,
    pub failure: Option<String>,
}

struct Waiting {
    context: String,
    journal: bool,
    pieces: std::vec::IntoIter<ReplyPart>,
    until: Instant,
}

const IDLE: Duration = Duration::from_secs(30);

#[derive(Clone, Default)]
pub struct Replies(Arc<Mutex<HashMap<String, Waiting>>>);

// Reserve before taking a local snapshot. Clear or reconnect can retire it during serialisation.
pub(crate) struct Sending {
    replies: Replies,
    id: String,
    published: bool,
}

impl Drop for Sending {
    fn drop(&mut self) {
        if !self.published {
            self.replies.0.lock().remove(&self.id);
        }
    }
}

impl Sending {
    pub(crate) fn deliver<T: Serialize>(mut self, result: Result<T>) -> Result<Reply<T>> {
        let json = match &result {
            Ok(value) => serde_json::to_string(value)?,
            Err(error) => serde_json::to_string(error)?,
        };
        if json.len() <= IPC_TARGET_BYTES {
            if !self.replies.0.lock().contains_key(&self.id) {
                return Err(Error::IncompleteReply);
            }
            return result.map(Reply::Inline);
        }
        let failure = result.err().map(|error| error.code().to_owned());
        let pieces = split(&json).collect::<Vec<_>>().into_iter();
        let until = Instant::now() + IDLE;
        {
            let mut queue = self.replies.0.lock();
            let slot = queue.get_mut(&self.id).ok_or(Error::IncompleteReply)?;
            slot.pieces = pieces;
            slot.until = until;
        }
        self.published = true;
        let id = std::mem::take(&mut self.id);
        self.replies.expire_when_idle(id.clone(), until);
        Ok(Reply::Parts {
            delivery: Delivery { id, failure },
        })
    }
}

pub(crate) async fn cluster_reply<T: Serialize>(
    state: &AppState,
    read: impl AsyncFnOnce(&Here<'_>) -> Result<T>,
) -> Result<Reply<T>> {
    let here = match state.here() {
        Ok(here) => here,
        Err(error) => return state.replies.deliver(String::new(), Err(error)),
    };
    let sending = state.replies.service(here.context.clone());
    let result = read(&here).await;
    if let Err(error) = here.check_client() {
        return state.replies.deliver(here.context, Err(error));
    }
    sending.deliver(result)
}

impl Replies {
    fn begin(&self, context: String, journal: bool) -> Sending {
        let id = uuid::Uuid::new_v4().to_string();
        self.0.lock().insert(
            id.clone(),
            Waiting {
                context,
                journal,
                pieces: Vec::new().into_iter(),
                until: Instant::now(),
            },
        );
        Sending {
            replies: self.clone(),
            id,
            published: false,
        }
    }

    pub(crate) fn journal(&self, context: String) -> Sending {
        self.begin(context, true)
    }
    pub(crate) fn service(&self, context: String) -> Sending {
        self.begin(context, false)
    }

    pub(crate) fn deliver<T: Serialize>(
        &self,
        context: String,
        result: Result<T>,
    ) -> Result<Reply<T>> {
        self.service(context).deliver(result)
    }

    pub(crate) fn clear_journal(&self) {
        self.0.lock().retain(|_, entry| !entry.journal);
    }

    pub(crate) fn next(&self, id: &str) -> Result<ReplyPart> {
        let mut pending = self.0.lock();
        let reply = pending.get_mut(id).ok_or(Error::IncompleteReply)?;
        let now = Instant::now();
        if reply.until <= now {
            pending.remove(id);
            return Err(Error::IncompleteReply);
        }
        let part = reply.pieces.next().ok_or(Error::IncompleteReply)?;
        reply.until = now + IDLE;
        Ok(part)
    }

    // Keep the ticket revocable through the worker's parse, even if the renewal event is delayed.
    pub(crate) fn finish(&self, id: &str) -> bool {
        self.0
            .lock()
            .remove(id)
            .is_some_and(|reply| reply.until > Instant::now())
    }

    pub(super) fn forget(&self, context: &str) {
        self.0.lock().retain(|_, entry| entry.context != context);
    }

    // A window can disappear without ever receiving the ticket.
    fn expire_when_idle(&self, id: String, mut until: Instant) {
        let replies = Arc::downgrade(&self.0);
        tauri::async_runtime::spawn(async move {
            loop {
                tokio::time::sleep_until(until).await;
                let Some(replies) = replies.upgrade() else {
                    return;
                };
                let mut pending = replies.lock();
                let Some(reply) = pending.get(&id) else {
                    return;
                };
                until = reply.until;
                if until <= Instant::now() {
                    pending.remove(&id);
                    return;
                }
            }
        });
    }
}

// The JSON is string data inside an envelope. Quotes and backslashes can double its size.
pub(crate) fn split(mut json: &str) -> impl Iterator<Item = ReplyPart> + '_ {
    let mut pieces = Vec::new();
    while !json.is_empty() {
        let n = json.floor_char_boundary(IPC_TARGET_BYTES / 2 - 512);
        let (piece, rest) = json.split_at(n);
        pieces.push(piece);
        json = rest;
    }
    let count = pieces.len();
    pieces
        .into_iter()
        .enumerate()
        .map(move |(index, text)| ReplyPart {
            index,
            count,
            text: text.to_owned(),
        })
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::state::perf::wire_len;

    /// The window can still be unpacking a reply after Rust sent its last piece.
    #[test]
    fn a_completed_reply_stays_revocable_until_the_reader_finishes() {
        let replies = Replies::default();
        let Reply::Parts { delivery } = replies
            .service("shop".into())
            .deliver(Ok(vec!["x".repeat(IPC_TARGET_BYTES)]))
            .unwrap()
        else {
            panic!("inline")
        };
        loop {
            let part = replies.next(&delivery.id).unwrap();
            if part.index + 1 == part.count {
                break;
            }
        }
        replies.forget("shop");
        assert!(!replies.finish(&delivery.id));
        assert!(replies.0.lock().is_empty());
        let fresh = || {
            let Reply::Parts { delivery } = replies
                .service("shop".into())
                .deliver(Ok(vec!["x".repeat(IPC_TARGET_BYTES)]))
                .unwrap()
            else {
                panic!("inline")
            };
            delivery.id
        };
        let interrupted = fresh();
        replies.next(&interrupted).unwrap();
        assert!(replies.finish(&interrupted));
        assert!(!replies.finish(&interrupted));
        let late = fresh();
        replies.0.lock().get_mut(&late).unwrap().until = Instant::now();
        assert!(!replies.finish(&late));
    }

    /// Renewing between taking and serialising a page must also revoke an answer that has no ticket yet.
    #[test]
    fn a_late_journal_reply_cannot_escape_a_replacement() {
        let replies = Replies::default();
        let prepared = replies.journal("shop".into());
        let small = replies.journal("shop".into());
        replies.forget("shop");
        let result = prepared.deliver(Ok(vec!["old".repeat(IPC_TARGET_BYTES)]));
        assert!(matches!(result, Err(Error::IncompleteReply)));
        assert!(matches!(
            small.deliver(Ok(vec![1])),
            Err(Error::IncompleteReply)
        ));
        assert!(replies.0.lock().is_empty());
    }

    /// A clear during a transfer withdraws the journal alone, even for an offline cluster.
    #[test]
    fn clearing_history_retires_only_journal_replies() {
        let replies = Replies::default();
        let held = |sender: Sending| {
            let Reply::Parts { delivery } = sender
                .deliver(Ok(vec!["a".repeat(IPC_TARGET_BYTES)]))
                .unwrap()
            else {
                panic!("inline")
            };
            delivery.id
        };
        let journal = held(replies.journal("shop".into()));
        let services = held(replies.service("shop".into()));
        let late = replies.journal("other".into());
        assert_eq!(replies.next(&journal).unwrap().index, 0);
        let (events, _) = tokio::sync::broadcast::channel(10);
        let timelines = crate::timeline::Timelines::new(None, false, events);
        crate::commands::timeline::clear_history(&timelines, &replies).unwrap();
        assert!(matches!(
            late.deliver(Ok(vec![1])),
            Err(Error::IncompleteReply)
        ));
        assert!(matches!(
            replies.next(&journal),
            Err(Error::IncompleteReply)
        ));
        assert_eq!(replies.next(&services).unwrap().index, 0);
    }

    pub(crate) fn collect(replies: &Replies, id: &str, expected: &str) -> (usize, usize) {
        let mut joined = String::new();
        let mut largest = 0;
        let mut count = 0;
        loop {
            let part = replies.next(id).unwrap();
            let bytes = wire_len(&part);
            assert!(bytes <= IPC_TARGET_BYTES, "{bytes} B");
            assert_eq!(part.index, count);
            largest = largest.max(bytes);
            joined.push_str(&part.text);
            count += 1;
            if count == part.count {
                break;
            }
        }
        assert_eq!(joined.len(), expected.len());
        assert_eq!(joined, expected);
        assert!(replies.finish(id));
        assert!(!replies.finish(id));
        assert!(matches!(replies.next(id), Err(Error::IncompleteReply)));
        (count, largest)
    }

    pub(crate) fn round_trip<T: Serialize>(value: T) -> (usize, usize) {
        let expected = serde_json::to_string(&value).unwrap();
        let replies = Replies::default();
        let result = replies.deliver("prod".into(), Ok(value)).unwrap();
        assert!(wire_len(&result) <= IPC_TARGET_BYTES);
        match result {
            Reply::Inline(answer) => {
                assert_eq!(serde_json::to_string(&answer).unwrap(), expected);
                assert!(replies.0.lock().is_empty());
                (1, expected.len())
            }
            Reply::Parts { delivery } => {
                assert_eq!(delivery.failure, None);
                collect(&replies, &delivery.id, &expected)
            }
        }
    }

    /// The budget includes escaping and metadata. No cut may break a multibyte character.
    #[test]
    fn escaped_unicode_round_trips_under_the_budget() {
        assert_eq!(round_trip(vec!["abc"]).0, 1);
        assert!(round_trip(vec!["\"\\\r\n東京🦀".repeat(IPC_TARGET_BYTES / 5)]).0 > 2);
        let mut text = "\\".repeat(IPC_TARGET_BYTES);
        text.push('📌');
        assert!(round_trip(vec![text]).0 > 2);
    }

    /// A vanished window or a replaced cluster must neither pin a response nor receive the other one's data.
    #[test]
    fn a_failed_part_is_an_error_for_the_whole_read() {
        let replies = Replies::default();
        let start = |context: &str| {
            let Reply::Parts { delivery } = replies
                .deliver(context.into(), Ok(vec!["a".repeat(IPC_TARGET_BYTES)]))
                .unwrap()
            else {
                panic!("inline")
            };
            delivery.id
        };
        let first = start("first");
        let second = start("second");
        assert_eq!(replies.next(&first).unwrap().index, 0);
        replies.forget("first");
        let error = replies.next(&first).unwrap_err();
        assert!(error.is_unanswered());
        let wire = serde_json::to_value(error).unwrap();
        assert_eq!(wire["code"], "NO_ANSWER");
        assert_eq!(wire["says"], "incompleteReply");
        assert_eq!(replies.next(&second).unwrap().index, 0);
        replies.0.lock().get_mut(&second).unwrap().until = Instant::now();
        assert!(matches!(replies.next(&second), Err(Error::IncompleteReply)));
        assert!(replies.0.lock().is_empty());
    }
}
