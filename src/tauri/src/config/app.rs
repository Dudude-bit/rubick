//! Application-level configuration types: Theme, Kubernetes
//! connection, Cache, Plugins, Logging.

use serde::{de::Visitor, Deserialize, Serialize};
use std::fmt;
use std::path::PathBuf;

// ============================================================================
// Shared default fns (used by serde defaults across this module)
// ============================================================================

#[must_use]
pub fn default_true() -> bool {
    true
}

// ============================================================================
// Theme
// ============================================================================

/// Theme configuration
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ThemeConfig {
    /// Theme mode (light, dark, system)
    #[serde(default = "default_theme")]
    pub theme: String,
    /// Accent color
    #[serde(default = "default_accent_color")]
    pub accent_color: String,
    /// Root font size in CSS pixels.
    #[serde(
        default = "default_font_size",
        deserialize_with = "deserialize_font_size"
    )]
    pub font_size: u8,
    /// Compact mode
    #[serde(default)]
    pub compact: bool,
}

fn default_theme() -> String {
    "dark".to_string()
}
fn default_accent_color() -> String {
    "#3b82f6".to_string()
}
pub const FONT_SIZE_MIN: u8 = 16;
pub const FONT_SIZE_MAX: u8 = 22;
pub const FONT_SIZE_DEFAULT: u8 = 16;

fn deserialize_font_size<'de, D>(deserializer: D) -> Result<u8, D::Error>
where
    D: serde::Deserializer<'de>,
{
    struct FontSizeVisitor;

    #[allow(clippy::elidable_lifetime_names)]
    impl<'de> Visitor<'de> for FontSizeVisitor {
        type Value = u8;

        fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
            formatter.write_str("a numeric font size")
        }

        fn visit_i64<E>(self, value: i64) -> Result<Self::Value, E>
        where
            E: serde::de::Error,
        {
            Ok(u8::try_from(value).unwrap_or(FONT_SIZE_DEFAULT))
        }

        fn visit_u64<E>(self, value: u64) -> Result<Self::Value, E>
        where
            E: serde::de::Error,
        {
            Ok(u8::try_from(value).unwrap_or(FONT_SIZE_DEFAULT))
        }

        fn visit_i128<E>(self, value: i128) -> Result<Self::Value, E>
        where
            E: serde::de::Error,
        {
            Ok(u8::try_from(value).unwrap_or(FONT_SIZE_DEFAULT))
        }

        fn visit_u128<E>(self, value: u128) -> Result<Self::Value, E>
        where
            E: serde::de::Error,
        {
            Ok(u8::try_from(value).unwrap_or(FONT_SIZE_DEFAULT))
        }

        fn visit_f64<E>(self, _value: f64) -> Result<Self::Value, E>
        where
            E: serde::de::Error,
        {
            Ok(FONT_SIZE_DEFAULT)
        }

        fn visit_bool<E>(self, _value: bool) -> Result<Self::Value, E>
        where
            E: serde::de::Error,
        {
            Ok(FONT_SIZE_DEFAULT)
        }

        fn visit_unit<E>(self) -> Result<Self::Value, E>
        where
            E: serde::de::Error,
        {
            Ok(FONT_SIZE_DEFAULT)
        }

        fn visit_seq<A>(self, _value: A) -> Result<Self::Value, A::Error>
        where
            A: serde::de::SeqAccess<'de>,
        {
            Ok(FONT_SIZE_DEFAULT)
        }

        fn visit_map<A>(self, _value: A) -> Result<Self::Value, A::Error>
        where
            A: serde::de::MapAccess<'de>,
        {
            Ok(FONT_SIZE_DEFAULT)
        }

        fn visit_str<E>(self, _value: &str) -> Result<Self::Value, E>
        where
            E: serde::de::Error,
        {
            Ok(FONT_SIZE_DEFAULT)
        }
    }

    deserializer.deserialize_any(FontSizeVisitor)
}

/// The first Rubick builds wrote 14 here but never applied it to the webview.
/// Treat that historical default as the current baseline rather than shrinking
/// every existing install when the setting becomes real.
#[must_use]
pub fn normalize_font_size(value: u8) -> u8 {
    match value {
        14 => FONT_SIZE_DEFAULT,
        FONT_SIZE_MIN..=FONT_SIZE_MAX if value.is_multiple_of(2) => value,
        _ => FONT_SIZE_DEFAULT,
    }
}

fn default_font_size() -> u8 {
    FONT_SIZE_DEFAULT
}

impl Default for ThemeConfig {
    fn default() -> Self {
        Self {
            theme: default_theme(),
            accent_color: default_accent_color(),
            font_size: default_font_size(),
            compact: false,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{
        normalize_font_size, ThemeConfig, FONT_SIZE_DEFAULT, FONT_SIZE_MAX, FONT_SIZE_MIN,
    };

    #[test]
    fn a_new_config_uses_the_current_webview_baseline() {
        assert_eq!(super::ThemeConfig::default().font_size, FONT_SIZE_DEFAULT);
    }

    #[test]
    fn the_unused_historical_default_migrates_without_shrinking_the_window() {
        assert_eq!(normalize_font_size(14), FONT_SIZE_DEFAULT);
    }

    #[test]
    fn supported_sizes_survive_and_unknown_sizes_return_to_the_baseline() {
        assert_eq!(normalize_font_size(FONT_SIZE_MIN), FONT_SIZE_MIN);
        assert_eq!(normalize_font_size(18), 18);
        assert_eq!(normalize_font_size(FONT_SIZE_MAX), FONT_SIZE_MAX);
        assert_eq!(normalize_font_size(15), FONT_SIZE_DEFAULT);
        assert_eq!(normalize_font_size(24), FONT_SIZE_DEFAULT);
    }

    #[test]
    fn the_backend_constants_match_the_shared_font_size_contract() {
        let contract: serde_json::Value =
            serde_json::from_str(include_str!("../../../contracts/font-size.json")).unwrap();
        assert_eq!(contract["default"], FONT_SIZE_DEFAULT);
        assert_eq!(contract["min"], FONT_SIZE_MIN);
        assert_eq!(contract["max"], FONT_SIZE_MAX);
        assert_eq!(contract["options"], serde_json::json!([16, 18, 20, 22]));
    }

    #[test]
    fn malformed_numeric_sizes_fall_back_without_rejecting_the_config() {
        let negative: ThemeConfig = toml::from_str(
            "theme = \"dark\"\naccent_color = \"#3b82f6\"\nfont_size = -1\ncompact = false",
        )
        .unwrap();
        let oversized: ThemeConfig = toml::from_str(
            "theme = \"dark\"\naccent_color = \"#3b82f6\"\nfont_size = 256\ncompact = false",
        )
        .unwrap();
        let fractional: ThemeConfig = toml::from_str(
            "theme = \"dark\"\naccent_color = \"#3b82f6\"\nfont_size = 18.5\ncompact = false",
        )
        .unwrap();
        let textual: ThemeConfig = toml::from_str(
            "theme = \"dark\"\naccent_color = \"#3b82f6\"\nfont_size = \"20\"\ncompact = false",
        )
        .unwrap();
        let boolean: ThemeConfig = toml::from_str(
            "theme = \"dark\"\naccent_color = \"#3b82f6\"\nfont_size = true\ncompact = false",
        )
        .unwrap();
        let huge: ThemeConfig = toml::from_str(
            "theme = \"dark\"\naccent_color = \"#3b82f6\"\nfont_size = 18446744073709551616\ncompact = false",
        )
        .unwrap();
        assert_eq!(negative.font_size, FONT_SIZE_DEFAULT);
        assert_eq!(oversized.font_size, FONT_SIZE_DEFAULT);
        assert_eq!(fractional.font_size, FONT_SIZE_DEFAULT);
        assert_eq!(textual.font_size, FONT_SIZE_DEFAULT);
        assert_eq!(boolean.font_size, FONT_SIZE_DEFAULT);
        assert_eq!(huge.font_size, FONT_SIZE_DEFAULT);
    }
}

// ============================================================================
// Kubernetes
// ============================================================================

/// Kubernetes configuration
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KubernetesConfig {
    /// The first pinned kubeconfig, or none.
    ///
    /// Kept beside [`Self::kubeconfig_paths`] rather than replaced by it: a
    /// build without multiple files reads this one and would otherwise find
    /// nothing pinned at all. It holds the first of the list, so downgrading
    /// loses the extra files instead of the lot.
    pub kubeconfig_path: Option<PathBuf>,
    /// Every pinned kubeconfig, in the order they are merged.
    ///
    /// Empty means nothing is pinned and the default lookup applies —
    /// `$KUBECONFIG` if it is set, `~/.kube/config` otherwise.
    #[serde(default)]
    pub kubeconfig_paths: Vec<PathBuf>,
    /// Default namespace
    #[serde(default = "default_namespace")]
    pub default_namespace: String,
    /// Request timeout in seconds
    #[serde(default = "default_timeout")]
    pub timeout_seconds: u64,
    /// Enable watch functionality
    #[serde(default = "default_true")]
    pub enable_watch: bool,
    /// Refresh interval in seconds
    #[serde(default = "default_refresh_interval")]
    pub refresh_interval: u64,
}

fn default_namespace() -> String {
    "default".to_string()
}
fn default_timeout() -> u64 {
    30
}
fn default_refresh_interval() -> u64 {
    30
}

impl Default for KubernetesConfig {
    fn default() -> Self {
        Self {
            kubeconfig_path: None,
            kubeconfig_paths: Vec::new(),
            default_namespace: default_namespace(),
            timeout_seconds: default_timeout(),
            enable_watch: true,
            refresh_interval: default_refresh_interval(),
        }
    }
}

// ============================================================================
// Cache
// ============================================================================

// ============================================================================
// Plugins
// ============================================================================

// ============================================================================
// Logging
// ============================================================================
