use std::borrow::Cow;
use std::collections::{HashMap, HashSet};
use std::io;
use std::path::Path;

use kube::config::Kubeconfig;

fn invalid(why: impl Into<Box<dyn std::error::Error + Send + Sync>>) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, why)
}

// read_from joins paths to the file it opens. The file and the base can
// differ, so use kube's multi-document parser after decoding the same BOMs.
fn text(bytes: &[u8]) -> io::Result<Cow<'_, str>> {
    let decode = match bytes {
        [0xff, 0xfe, ..] => u16::from_le_bytes,
        [0xfe, 0xff, ..] => u16::from_be_bytes,
        _ => {
            let bytes = bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(bytes);
            return std::str::from_utf8(bytes)
                .map(Cow::Borrowed)
                .map_err(invalid);
        }
    };
    let (pairs, tail) = bytes[2..].as_chunks::<2>();
    if !tail.is_empty() {
        return Err(invalid("Truncated UTF-16 kubeconfig"));
    }
    char::decode_utf16(pairs.iter().copied().map(decode))
        .collect::<Result<String, _>>()
        .map(Cow::Owned)
        .map_err(invalid)
}

fn resolve(value: &mut String, base: &Path) -> io::Result<bool> {
    let path = Path::new(value);
    if value.is_empty() || path.is_absolute() {
        return Ok(false);
    }
    let joined = base.join(path);
    if !joined.is_absolute() {
        return Err(invalid("Ambiguous drive-relative kubeconfig reference"));
    }
    *value = joined.into_os_string().into_string().map_err(|_| {
        invalid("A relative kubeconfig reference needs a directory representable in UTF-8")
    })?;
    Ok(true)
}

#[derive(Default)]
pub(super) struct References {
    clusters: HashMap<String, bool>,
    users: HashMap<String, bool>,
}

impl References {
    pub(super) fn read(&mut self, target: &Path, base: &Path) -> io::Result<Kubeconfig> {
        let bytes = std::fs::read(target)?;
        let mut file = Kubeconfig::from_yaml(&text(&bytes)?).map_err(|error| match error {
            kube::config::KubeconfigError::Parse(error) => {
                let at = error
                    .location()
                    .map(|pos| format!(" at line {}, column {}", pos.line(), pos.column()))
                    .unwrap_or_default();
                invalid(format!("Failed to parse kubeconfig YAML{at}"))
            }
            other => invalid(other),
        })?;
        let moved = target.parent() != Some(base);
        for named in &mut file.clusters {
            let mut changed = false;
            if let Some(ca) = named
                .cluster
                .as_mut()
                .and_then(|c| c.certificate_authority.as_mut())
            {
                changed = resolve(ca, base)? && moved;
            }
            self.clusters.entry(named.name.clone()).or_insert(changed);
        }
        for named in &mut file.auth_infos {
            let mut changed = false;
            if let Some(user) = &mut named.auth_info {
                for path in [
                    &mut user.client_certificate,
                    &mut user.client_key,
                    &mut user.token_file,
                ]
                .into_iter()
                .flatten()
                {
                    changed |= resolve(path, base)? && moved;
                }
                if let Some(command) = user
                    .exec
                    .as_mut()
                    .and_then(|e| e.command.as_mut())
                    .filter(|command| command.contains(std::path::is_separator))
                {
                    let cli_joins = command.contains(std::path::MAIN_SEPARATOR);
                    changed |= resolve(command, base)? && (moved || !cli_joins);
                }
            }
            self.users.entry(named.name.clone()).or_insert(changed);
        }
        Ok(file)
    }

    // The cluster and user may come from two other files. Like kube's
    // merge, the first definition of each name owns its references.
    pub(super) fn changed_contexts(&self, merged: &Kubeconfig) -> HashSet<String> {
        let mut seen = HashSet::new();
        merged
            .contexts
            .iter()
            .filter(|named| seen.insert(&named.name))
            .filter(|named| {
                named.context.as_ref().is_some_and(|entry| {
                    self.clusters.get(&entry.cluster) == Some(&true)
                        || entry
                            .user
                            .as_ref()
                            .is_some_and(|user| self.users.get(user) == Some(&true))
                })
            })
            .map(|named| named.name.clone())
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// An empty optional path must not become a directory or take CLI access away.
    #[test]
    fn empty_kubeconfig_references_do_not_turn_into_directories() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("config");
        std::fs::write(
            &path,
            r"
clusters: [{name: c, cluster: {certificate-authority: '', certificate-authority-data: YWJj}}]
users: [{name: u, user: {tokenFile: '', client-certificate: '', client-key: ''}}]
contexts: [{name: p, context: {cluster: c, user: u}}]
",
        )
        .unwrap();
        let mut refs = References::default();
        let file = refs.read(&path, &folder.path().join("links")).unwrap();
        assert!(refs.changed_contexts(&file).is_empty());
        assert_eq!(
            file.clusters[0]
                .cluster
                .as_ref()
                .unwrap()
                .certificate_authority
                .as_deref(),
            Some("")
        );
        let user = file.auth_infos[0].auth_info.as_ref().unwrap();
        for field in [&user.token_file, &user.client_certificate, &user.client_key] {
            assert_eq!(field.as_deref(), Some(""));
        }
    }
}
