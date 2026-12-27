//! Application configuration.
//!
//! Configuration is loaded from a TOML file (`~/.config/k8s-gui/config.toml`
//! on Linux/macOS, `%APPDATA%/k8s-gui/config.toml` on Windows) with
//! sensible defaults for missing fields. Top-level [`AppConfig`]
//! aggregates the per-domain configs declared in the submodules:
//!
//! - `app`        — Theme / Kubernetes / Cache / Plugins / Logging
//! - `cloud`      — GCP / Azure profiles, kubeconfig context bindings, CLI paths
//! - `connection` — port-forward persisted state
//! - `editor`     — YAML editor history, Recent Items
//! - `integrations` — addresses and credentials for configured integrations
//!
//! Two singleton domains live here in `mod.rs` because they're each
//! a single struct used directly by `AppConfig`: `UpdaterConfig` and
//! `ClusterPreferences`.

mod app;
#[cfg(test)]
pub(crate) mod as_4_21_2;
mod cloud;
mod connection;
mod editor;
mod integrations;
pub mod private_file;
mod sharing;

use crate::error::{Error, Result};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

pub use app::{default_true, normalize_font_size, KubernetesConfig, ThemeConfig};
pub use cloud::{AzureProfile, CliPathsConfig, CloudConfig, ContextBinding, GcpProfile};
pub use connection::{PortForwardConfig, PortForwardConfigStore};
pub use editor::{RecentItem, RecentItemsConfig, YamlEditorConfig, YamlHistoryEntry};
pub use integrations::{ConnectionEntry, IntegrationsConfig, LokiEntry, PrometheusEntry};
pub use sharing::{ShareTarget, SharingConfig};

/// Application configuration
///
/// Every setting the app keeps in `config.toml`.
///
/// It used to name cache, plugins and logging too. Those three sections were
/// written to every user's file and parsed back out of it, and nothing read
/// them — `logging.level = "debug"` was a line somebody could set and watch
/// do nothing. A setting that is only stored is worse than a missing one:
/// the missing one does not promise anything.
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct AppConfig {
    /// UI theme
    pub theme: ThemeConfig,
    /// Kubernetes configuration
    pub kubernetes: KubernetesConfig,
    /// Cloud provider configuration
    #[serde(default)]
    pub cloud: CloudConfig,
    /// Google account, AWS profile or Azure tenant used for a successful connection.
    #[serde(
        default,
        alias = "last_gke_accounts",
        skip_serializing_if = "std::collections::BTreeMap::is_empty"
    )]
    pub(crate) last_cloud_logins: std::collections::BTreeMap<String, String>,
    /// Port-forward configuration
    #[serde(default)]
    pub port_forward: PortForwardConfigStore,
    /// CLI tools paths
    #[serde(default)]
    pub cli_paths: CliPathsConfig,
    /// Integrations the reader configures, per kubeconfig context
    #[serde(default)]
    pub integrations: IntegrationsConfig,
    /// YAML editor history
    #[serde(default)]
    pub yaml_editor: YamlEditorConfig,
    /// Recent items for command palette
    #[serde(default)]
    pub recent_items: RecentItemsConfig,
    /// Updater configuration
    #[serde(default)]
    pub updater: UpdaterConfig,
    /// Cluster preferences (last context, namespaces)
    #[serde(default)]
    pub cluster_preferences: ClusterPreferences,
    /// Where a report may be published, and the key that lets it
    #[serde(default)]
    pub sharing: SharingConfig,
    /// Whether what the timeline saw is kept between restarts
    #[serde(default)]
    pub timeline: TimelineConfig,
}

impl AppConfig {
    /// Load configuration from file
    ///
    /// Attempts to load configuration from the default config file location.
    /// If the file doesn't exist, returns the default configuration.
    ///
    /// # Returns
    ///
    /// Returns the loaded configuration or default configuration if file doesn't exist.
    ///
    /// # Errors
    ///
    /// Returns `Error::Config` if:
    /// - Config directory cannot be determined
    /// - Config file cannot be read
    /// - Config file contains invalid TOML
    pub fn load() -> Result<Self> {
        Self::load_from(&Self::config_path()?)
    }

    /// [`load`](Self::load), from `config_path`.
    ///
    /// # Errors
    ///
    /// As [`load`](Self::load), less the config directory.
    pub fn load_from(config_path: &Path) -> Result<Self> {
        if config_path
            .try_exists()
            .map_err(|e| Error::Config(format!("Failed to locate config: {e}")))?
        {
            // A config written by an older version is world-readable and holds
            // credentials. Reading it is the moment we know it exists.
            private_file::harden(config_path);

            let content = std::fs::read_to_string(config_path)
                .map_err(|e| Error::Config(format!("Failed to read config: {e}")))?;

            let config: Self = toml::from_str(&content).map_err(|error| {
                // Both the excerpt and the parser's message can include a credential.
                let at = error
                    .span()
                    .and_then(|span| content.get(..span.start))
                    .map(|before| {
                        format!(
                            " at line {}",
                            before.bytes().filter(|b| *b == b'\n').count() + 1
                        )
                    })
                    .unwrap_or_default();
                Error::Config(format!("Failed to parse config.toml{at}"))
            })?;

            Ok(config)
        } else {
            // Return default config
            Ok(Self::default())
        }
    }

    /// Get the configuration file path
    ///
    /// Returns the default path where the configuration file should be located.
    ///
    /// # Errors
    ///
    /// Returns `Error::Config` if the config directory cannot be determined.
    pub fn config_path() -> Result<PathBuf> {
        let config_dir = dirs::config_dir()
            .ok_or_else(|| Error::Config("Could not determine config directory".to_string()))?;

        Ok(config_dir.join("k8s-gui").join("config.toml"))
    }

    /// Load for startup, where a broken file must not stop the window.
    ///
    /// [`load`](Self::load) stays strict, because a save path must refuse to
    /// write over a file it could not read. This one always returns a config:
    /// a `config.toml` that will not parse is renamed aside (preserved, and
    /// out of the way of later reads and writes) and defaults take its place,
    /// with the incident left in [`recovery_report`] for Diagnostics. A parse
    /// error here used to fail `setup`, which Tauri answers with no window.
    #[must_use]
    pub fn load_or_recover() -> Self {
        match Self::load() {
            Ok(config) => config,
            Err(why) => match Self::config_path() {
                Ok(path) if path.exists() => {
                    let (config, recovery) = Self::move_aside(&path, why.to_string());
                    let why = crate::auth::for_the_log(&recovery.why);
                    if let Some(backup) = &recovery.backup {
                        tracing::error!(
                            "config.toml did not parse ({why}); started on defaults, kept it at {backup}"
                        );
                    } else {
                        tracing::error!(
                            "config.toml did not parse ({why}) and could not be moved aside; \
                             started on defaults, {} is still there",
                            recovery.path
                        );
                    }
                    let _ = RECOVERY.set(recovery);
                    config
                }
                _ => Self::default(),
            },
        }
    }

    /// Rename an unreadable config aside and describe what happened.
    ///
    /// Takes the path so a test can drive it without the real config
    /// directory. The backup name is timestamped so a second corruption never
    /// overwrites the first. A rename that fails still starts the app, but
    /// `backup` is then `None` — the broken file is still where it was, which
    /// the finding must say rather than claim a move that did not happen.
    fn move_aside(path: &Path, why: String) -> (Self, ConfigRecovery) {
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |d| d.as_secs());
        let backup_path = path.with_extension(format!("toml.corrupt.{stamp}"));
        let backup = std::fs::rename(path, &backup_path)
            .ok()
            .map(|()| backup_path.to_string_lossy().into_owned());
        (
            Self::default(),
            ConfigRecovery {
                path: path.to_string_lossy().into_owned(),
                backup,
                why,
            },
        )
    }
}

/// A `config.toml` that would not parse, moved aside so the app could start.
#[derive(Debug, Clone)]
pub struct ConfigRecovery {
    /// Where the broken file was.
    pub path: String,
    /// Where it is now, kept so the reader can recover settings by hand — or
    /// `None` when it could not be moved and is still at `path`.
    pub backup: Option<String>,
    /// Why it would not parse — the words `toml` gave.
    pub why: String,
}

static RECOVERY: OnceLock<ConfigRecovery> = OnceLock::new();

/// The startup recovery, if a broken config was moved aside this run.
#[must_use]
pub fn recovery_report() -> Option<&'static ConfigRecovery> {
    RECOVERY.get()
}

// ============================================================================
// Updater Configuration
// ============================================================================

/// Updater configuration
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdaterConfig {
    /// Enable automatic update checks
    #[serde(default = "default_true")]
    pub auto_check_enabled: bool,
}

impl Default for UpdaterConfig {
    fn default() -> Self {
        Self {
            auto_check_enabled: true,
        }
    }
}

/// The timeline's own setting: a table of its own, which 4.21.2 ignores.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TimelineConfig {
    /// Keep what the timeline saw on disk, between restarts.
    #[serde(default = "default_true")]
    pub keep: bool,
}

impl Default for TimelineConfig {
    fn default() -> Self {
        Self { keep: true }
    }
}

// ============================================================================
// Cluster Preferences
// ============================================================================

/// Cluster preferences configuration
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ClusterPreferences {
    /// Last selected context
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        alias = "last_context"
    )]
    pub last_context: Option<String>,
    /// Namespace per context.
    ///
    /// One namespace or none — the wire value. Kept because a build without
    /// multi-namespace scopes reads this field straight into its current
    /// namespace, and a joined list here would have such a build asking the
    /// API server for a namespace called `a,b`.
    #[serde(default)]
    pub namespaces: std::collections::BTreeMap<String, String>,
    /// The whole selection per context, where there is more than one.
    ///
    /// Its own field rather than a joined `namespaces` value, for the reason
    /// above: an older build ignores a field it does not know and keeps
    /// reading `namespaces`, so downgrading loses the extra namespaces
    /// instead of asking for a namespace that cannot exist.
    #[serde(default)]
    pub scopes: std::collections::BTreeMap<String, Vec<String>>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_default_config() {
        let config = AppConfig::default();
        assert_eq!(config.theme.theme, "dark");
        assert_eq!(config.kubernetes.default_namespace, "default");
    }

    /// A TOML diagnostic quotes the failing line, which can include a credential.
    #[test]
    fn a_config_parse_error_locates_the_problem_without_quoting_the_source() {
        let file = tempfile::NamedTempFile::new().unwrap();
        std::fs::write(file.path(), "# Preferences\nvalue = \"private-test-marker").unwrap();
        let error = AppConfig::load_from(file.path()).unwrap_err().to_string();
        assert!(!error.contains("private-test-marker"));
        assert!(error.contains("line 2"));
    }

    /// A failed lookup must not silently unpin every cluster.
    #[test]
    fn an_unsearchable_parent_is_not_a_missing_config() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings");
        std::fs::write(&path, "not a directory").unwrap();
        assert!(AppConfig::load_from(&path.join("config.toml")).is_err());
        assert!(AppConfig::load_from(&dir.path().join("missing.toml")).is_ok());
    }

    /// A config that will not parse must not be lost and must not stop the
    /// window: it is moved aside under a name that says what it is, and
    /// defaults take over so the app starts. The alternative shipped for a
    /// while — a parse error in `setup` and no window at all.
    #[test]
    fn an_unreadable_config_is_moved_aside_and_defaults_take_over() {
        let path = std::env::temp_dir().join(format!(
            "rubick-config-{}-{}.toml",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::write(&path, "this = is = broken = toml").unwrap();

        let (config, recovery) =
            AppConfig::move_aside(&path, "Failed to parse config: x".to_string());

        // Defaults, so the app has something to run on.
        assert_eq!(config.theme.theme, AppConfig::default().theme.theme);
        // The broken file is gone from its place...
        assert!(!path.exists(), "the broken file should have moved");
        // ...and its bytes are preserved under a backup that names the trouble.
        let backup = recovery
            .backup
            .expect("a rename should have produced a backup");
        assert_ne!(backup, recovery.path, "a rename should have run");
        assert!(backup.contains("corrupt"), "{backup}");
        assert_eq!(
            std::fs::read_to_string(&backup).unwrap(),
            "this = is = broken = toml"
        );

        std::fs::remove_file(&backup).ok();
    }

    /// Every config file written before those three sections were removed
    /// still has them, and a reader whose settings failed to load because of
    /// a section the app stopped caring about would lose their theme, their
    /// cluster bindings and their saved port-forwards over it.
    #[test]
    fn a_file_still_carrying_the_removed_sections_loads() {
        let old_file = r#"
[theme]
theme = "light"

[kubernetes]
default_namespace = "production"

[cache]
enabled = false
ttl_seconds = 120
max_entries = 4000

[plugins]
kubectl_plugins = false
plugin_dirs = ["/opt/kubectl-plugins"]
timeout_seconds = 30
disabled = ["kubectl-foo"]

[logging]
level = "debug"
max_size_mb = 50
"#;

        let parsed: AppConfig =
            toml::from_str(old_file).expect("an unknown section is not a broken config");
        assert_eq!(parsed.theme.theme, "light");
        assert_eq!(parsed.kubernetes.default_namespace, "production");
    }

    #[test]
    fn test_config_serialization() {
        let config = AppConfig::default();
        let toml_str = toml::to_string(&config).unwrap();
        let parsed: AppConfig = toml::from_str(&toml_str).unwrap();

        assert_eq!(config.theme.theme, parsed.theme.theme);
    }

    #[test]
    fn loading_a_historical_font_size_keeps_the_compatibility_value() {
        let file = tempfile::NamedTempFile::new().unwrap();
        let contents = toml::to_string(&AppConfig::default())
            .unwrap()
            .replace("font_size = 16", "font_size = 14");
        std::fs::write(file.path(), contents).unwrap();

        let config = AppConfig::load_from(file.path()).unwrap();

        assert_eq!(config.theme.font_size, 14);
    }
}
