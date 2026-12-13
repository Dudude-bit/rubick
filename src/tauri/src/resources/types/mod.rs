//! Resource type definitions for frontend communication.
//!
//! Re-exports each submodule's public surface so callers continue
//! to use `crate::resources::*` (or `crate::resources::types::*`)
//! exactly as before.

pub mod common;
pub mod deployment;
pub mod metadata;
pub mod node;
pub mod pod;
pub mod pod_cause;
pub mod pod_display;
pub mod pod_row;
pub mod probe;
pub mod probe_failure;
pub mod service;

pub use common::{
    extract_owner_references, ConditionInfo, ContainerInfo, ContainerPhase, ContainerPortInfo,
    ContainerState, EnvFromInfo, EnvVarInfo, EnvVarSourceInfo, EnvVarSourceType, TerminationInfo,
};
pub use deployment::{
    template_container_images, ContainerImage, DeploymentContainerInfo,
    DeploymentContainerResources, DeploymentInfo, ReplicaInfo, ReplicaReservation,
    TemplateContainers,
};
pub use metadata::{ConfigMapInfo, EventInfo, InvolvedObjectInfo, NamespaceInfo, SecretInfo};
pub use node::{NodeAddressInfo, NodeInfo, NodeStatusInfo, ResourceQuantities, TaintInfo};
pub use pod::{
    events_uid, mounts_of, volume_source, ContainerRestarts, PodInfo, PodStatusInfo, PodVolumeInfo,
    VolumeMountInfo, VolumeObjectRef, MIRROR_POD_ANNOTATION,
};
pub use pod_cause::{
    pod_cause, setup_warnings, shared_cause, shared_cause_by, EndedRun, Evidence, PodCause,
    ProbeCheck, PullFailure, SetupFault, SetupWarning, SharedCause, Unfit, Warned, NOT_READY_GRACE,
};
pub use pod_display::{
    backing_off, condition_is_true, counts_ready, crash_looping, display_status, exit_unreported,
    failed_at, gone, looping_until, pending_grace, pending_since, probed_restarts,
    rejected_at_admission, replaced, restarting_until, restarts, restarts_by, stuck_reason,
    stuck_since, within_pending_grace, PodGone, CRASH_LOOP_WINDOW_SECONDS, PENDING_GRACE_SECONDS,
    START_GRACE_SECONDS,
};
pub use pod_row::{PodRow, PodRowStatus, PodWorkload, RowContainer};
pub use probe::{ContainerProbes, ProbeHandler, ProbeInfo};
pub use probe_failure::{probe_failure, ProbeFailure, ProbeKind, PROBE_WINDOW_MINUTES};
pub use service::{ServiceInfo, ServicePortInfo};
