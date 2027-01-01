//! The one door a `ConfigMap`'s or a Secret's values come through.
//!
//! Both kinds hold arbitrary bytes under string keys, and both are read by
//! the same component, so both are decoded by the same code. Withholding and
//! binary detection live here rather than in either command, because a rule
//! that has to be remembered twice is a rule that will be applied once.

use base64::Engine;
use std::collections::BTreeMap;

/// A value that is not text, described rather than rendered.
#[derive(Debug, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BinaryValue {
    pub bytes: usize,
    /// What `kubectl get -o jsonpath` would have handed over. Offered for
    /// copying because `base64 -d` is a real thing a reader does with it;
    /// never rendered as if it were the value.
    pub base64: String,
}

/// A `ConfigMap`'s or a Secret's values, split by what can honestly be said
/// about each one.
///
/// Three maps rather than one with holes in it. A key absent because the
/// reader lacks access, a key absent because it is a private key, and a key
/// whose bytes are not text are three different facts, and the page says
/// which. Nothing appears in more than one map.
#[derive(Debug, Default, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfigData {
    pub values: BTreeMap<String, String>,
    /// Key to the reason it is withheld.
    pub withheld: BTreeMap<String, crate::resources::Withheld>,
    /// Key to its size and base64, for bytes that are not UTF-8.
    pub binary: BTreeMap<String, BinaryValue>,
}

impl From<&k8s_openapi::api::core::v1::ConfigMap> for ConfigData {
    fn from(map: &k8s_openapi::api::core::v1::ConfigMap) -> Self {
        Self::from(crate::resources::ConfigValues::config_map(map))
    }
}

impl From<&k8s_openapi::api::core::v1::Secret> for ConfigData {
    fn from(secret: &k8s_openapi::api::core::v1::Secret) -> Self {
        Self::from(crate::resources::ConfigValues::secret(secret))
    }
}

impl From<crate::resources::ConfigValues<'_>> for ConfigData {
    fn from(source: crate::resources::ConfigValues<'_>) -> Self {
        let mut data = Self::default();
        for (key, value) in source.read() {
            match value {
                Err(reason) => {
                    data.withheld.insert(key, reason);
                }
                Ok(bytes) => {
                    if let Some(text) = text_of(bytes) {
                        data.values.insert(key, text);
                    } else {
                        data.binary.insert(
                            key,
                            BinaryValue {
                                bytes: bytes.len(),
                                base64: base64::engine::general_purpose::STANDARD.encode(bytes),
                            },
                        );
                    }
                }
            }
        }
        data
    }
}

/// The value as text, or `None` where calling it text would be a lie.
///
/// `from_utf8_lossy` was the old behaviour and it is the reason this exists:
/// a keystore came back as replacement characters that read exactly like a
/// value someone had typed, and copying it produced neither the bytes nor an
/// error. A NUL rules the bytes out too — it is valid UTF-8 and no one puts
/// one in a password.
fn text_of(value: &[u8]) -> Option<String> {
    if value.contains(&0) {
        return None;
    }
    String::from_utf8(value.to_vec()).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read(secret_type: &str, key: &str, value: &[u8]) -> ConfigData {
        ConfigData::from(crate::resources::ConfigValues::new(
            secret_type,
            [(key, value)],
        ))
    }

    /// Flux can read a values file and a second copy from different entries in the same source.
    #[test]
    fn keda_values_files_protect_text_binary_and_key_copies_in_either_order() {
        let file = b"keda:\n  triggers:\n    - type: redis\n      metadata: {password: test-provider-value}\n";
        for secret_type in ["", "Opaque"] {
            for name in ["a.yaml", "z.yaml"] {
                let entries: BTreeMap<_, &[u8]> = BTreeMap::from([
                    (name, &file[..]),
                    ("backend.conf", b"password=test-provider-value" as &[u8]),
                    ("binary", b"\0\xfftest-provider-value" as &[u8]),
                    ("test-provider-value", b"key-alias" as &[u8]),
                    ("other", b"untouched" as &[u8]),
                ]);
                let data =
                    ConfigData::from(crate::resources::ConfigValues::new(secret_type, entries));
                assert_eq!(data.values["other"], "untouched");
                assert_eq!(data.values.len(), 1);
                assert!(data.binary.is_empty());
                assert_eq!(data.withheld.len(), 4);
                let shown = serde_json::to_value(&data).unwrap();
                assert_eq!(shown["withheld"][name]["says"], "providerInput");
                assert!(!shown.to_string().contains("test-provider-value"));
            }
        }
    }

    /// A wrapped copy in another file must not survive on Data when YAML hides it.
    #[test]
    fn keda_wrapped_provider_files_are_withheld_beside_readable_text() {
        let password = "provider-connection-from-a-file";
        let file = format!(
            "keda:\n  triggers:\n  - type: redis\n    metadata: {{password: {password}}}\n"
        );
        let encoded = base64::engine::general_purpose::STANDARD.encode(format!("user:{password}"));
        let wrapped = format!(" {}\r\n\t{}\n", &encoded[..20], &encoded[20..]);
        let header = format!("Authorization: Basic {wrapped}");
        for secret_type in ["", "Opaque"] {
            let entries = [
                ("values.yaml", file.as_bytes()),
                ("other.txt", wrapped.as_bytes()),
                ("headers", header.as_bytes()),
                ("keep", "plain text".as_bytes()),
            ];
            let data = ConfigData::from(crate::resources::ConfigValues::new(secret_type, entries));
            assert_eq!(data.values["keep"], "plain text");
            assert_eq!(
                data.withheld.get("other.txt"),
                Some(&crate::resources::Withheld::ProviderInput)
            );
            assert_eq!(
                data.withheld.get("headers"),
                Some(&crate::resources::Withheld::ProviderInput)
            );
            assert_eq!(data.values.len(), 1);
            assert!(data.binary.is_empty());
        }
    }

    #[test]
    fn text_stays_text() {
        let data = read("Opaque", "password", b"hunter2");
        assert_eq!(data.values.get("password").unwrap(), "hunter2");
        assert!(data.binary.is_empty());
        assert!(data.withheld.is_empty());
    }

    #[test]
    fn utf8_beyond_ascii_is_still_text() {
        // Two-, three- and four-byte sequences in one value: a decoder that
        // gives up on any of them would fail this rather than only the
        // easiest case.
        let data = read("Opaque", "greeting", "café · 日本語 · 🎉".as_bytes());
        assert_eq!(data.values.get("greeting").unwrap(), "café · 日本語 · 🎉");
        assert!(data.binary.is_empty());
    }

    #[test]
    fn invalid_utf8_is_described_not_mangled() {
        let blob = [0x00, 0x01, 0x02, 0xff, 0xfe];
        let data = read("Opaque", "blob", &blob);

        assert!(
            !data.values.contains_key("blob"),
            "binary must never reach the values map, where it would render as text"
        );
        let described = data.binary.get("blob").expect("described as binary");
        assert_eq!(described.bytes, 5);
        assert_eq!(described.base64, "AAEC//4=");
        assert!(!described.base64.contains('\u{fffd}'));
    }

    #[test]
    fn embedded_nul_is_binary_even_though_it_is_valid_utf8() {
        let data = read("Opaque", "keystore", b"PK\x03\x04\x00\x00");
        assert!(data.binary.contains_key("keystore"));
        assert!(!data.values.contains_key("keystore"));
    }

    /// A DER key is non-UTF-8, so the order of the two checks decides whether
    /// the page says "a private key" or leaks its size.
    #[test]
    fn withholding_wins_over_binary() {
        let data = read(
            "kubernetes.io/tls",
            "tls.key",
            &[0x30, 0x82, 0x04, 0xa4, 0xff],
        );
        assert!(data.withheld.contains_key("tls.key"));
        assert!(!data.binary.contains_key("tls.key"));
        assert!(!data.values.contains_key("tls.key"));
    }

    /// The gap this closed: a `ConfigMap` has no `type`, so only the PEM label
    /// and the key-name nets can catch a key pasted into one.
    #[test]
    fn configmap_has_no_type_and_still_withholds_a_pem_key() {
        let data = read(
            "",
            "app.conf",
            b"-----BEGIN PRIVATE KEY-----\nMIIE\n-----END PRIVATE KEY-----\n",
        );
        assert!(data.withheld.contains_key("app.conf"));
        assert!(!data.values.contains_key("app.conf"));
    }
}
