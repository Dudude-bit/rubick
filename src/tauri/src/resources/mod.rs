//! Resource management module
//!
//! Provides abstractions for working with Kubernetes resources.

use crate::utils::Moment;
use k8s_openapi::apimachinery::pkg::apis::meta::v1::Time;

/// Extension trait for Option<Time> convenience
pub trait OptionTimeExt {
    /// Convert Option<Time> to Option<String> in RFC3339 format
    fn to_rfc3339_opt(&self) -> Option<String>;
}

impl OptionTimeExt for Option<Time> {
    fn to_rfc3339_opt(&self) -> Option<String> {
        self.as_ref().map(|t| t.moment().to_rfc3339())
    }
}

impl OptionTimeExt for Option<&Time> {
    fn to_rfc3339_opt(&self) -> Option<String> {
        self.map(|t| t.moment().to_rfc3339())
    }
}

mod connections;
pub mod disruption;
mod gateway;
mod helm;
mod keda;
mod kinds;
mod network;
pub mod node_budget;
pub mod published;
pub mod reservation;
mod selector;
mod serialization;
mod storage;
mod tls;
pub mod topology;
mod types;
mod workloads;

pub use connections::*;
pub use gateway::*;
pub use helm::*;
pub(crate) use keda::KedaInputs;
pub(crate) use kinds::every_kind;
pub use kinds::{facts_of, KindFacts, KindScope};
pub use network::*;
pub use published::{
    EndpointSource, ListUnread, OtherPolicies, PolicyDoor, PublishedEndpoint, PublishedPort,
    ServicePublished, UnpublishedPod,
};
pub use selector::Selector;
pub use serialization::*;
pub use storage::*;
pub use tls::*;
pub use types::*;
pub use workloads::*;
