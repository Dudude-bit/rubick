//! Each installed client owns its editor requests, including when a renewal
//! replaced the client without changing the context or the active tab.

use crate::config::YamlHistoryEntry;
use std::collections::BTreeMap;
use tokio::sync::Mutex;

pub(crate) type Revisions = BTreeMap<String, Vec<YamlHistoryEntry>>;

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
