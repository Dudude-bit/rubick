//! Writing refreshed OIDC tokens back into the file they came from.
//!
//! `kubectl` does this, and skipping it is worse than not refreshing at all.
//! Dex hands out a new refresh token and invalidates the old one the moment it
//! is spent, so a refresh that is not written back leaves the file holding a
//! dead token — and breaks the `kubectl` the same person was using a minute
//! ago. That is why the caller settles the destination file *before* it asks
//! for a new token, and skips the refresh entirely when there is no single
//! answer.

use crate::error::{AuthError, Error, Result};
use std::fmt::Write as _;
use std::io::Write as _;
use std::path::{Path, PathBuf};

pub(super) struct TokenFile {
    path: PathBuf,
    user: String,
    original: String,
    sessions: crate::client::OidcSessions,
}

impl TokenFile {
    pub(super) fn prepare(
        manager: &crate::client::K8sClientManager,
        loaded: &mut crate::client::LoadedKubeconfig,
        user: &str,
        provider: &kube::config::AuthProviderConfig,
    ) -> Option<Self> {
        let path = loaded.user_file(user)?.to_owned();
        loaded.recheck().ok()?;
        if loaded.user_file(user)? != path || !can_replace(&path) {
            return None;
        }
        let original = editable_text(&path, user)?;
        if !matches_provider(&original, user, provider) {
            return None;
        }
        Some(Self {
            path,
            user: user.to_owned(),
            original,
            sessions: manager.oidc_sessions(loaded, user),
        })
    }

    pub(super) fn shares_rotation(&self, other: &Self) -> Result<bool> {
        if self.path != other.path || self.user != other.user {
            return Ok(false);
        }
        same_account(&self.original, &other.original, &self.user)?;
        Ok(true)
    }

    pub(super) async fn save(
        &self,
        manager: &crate::client::K8sClientManager,
        fresh: &super::AuthResult,
    ) -> Result<()> {
        // Serialize the read, merge and rename, never the network exchange.
        let mut loaded = manager.selection().await;
        loaded.recheck().map_err(|_| changed())?;
        if loaded.user_file(&self.user) != Some(self.path.as_path()) {
            return Err(changed());
        }
        let provider = loaded
            .checked()?
            .auth_infos
            .iter()
            .find(|user| user.name == self.user)
            .and_then(|entry| entry.auth_info.as_ref()?.auth_provider.as_ref())
            .filter(|provider| matches_provider(&self.original, &self.user, provider))
            .ok_or_else(changed)?;
        let issued = crate::client::watch::OidcStamp::issued(provider, fresh);
        write_tokens(
            &self.path,
            &self.user,
            &fresh.token,
            fresh.refresh_token.as_deref(),
            &self.original,
        )?;
        self.confirm(manager, &mut loaded, issued)
    }

    fn confirm(
        &self,
        manager: &crate::client::K8sClientManager,
        loaded: &mut crate::client::LoadedKubeconfig,
        issued: crate::client::watch::OidcStamp,
    ) -> Result<()> {
        let prior = loaded.clone();
        let fresh = loaded.recheck().map_err(|_| changed())?;
        let stored = fresh
            .auth_infos
            .iter()
            .find(|user| user.name == self.user)
            .and_then(|entry| entry.auth_info.as_ref()?.auth_provider.as_ref())
            .filter(|provider| provider.name == "oidc")
            .map(crate::client::watch::OidcStamp::from_provider);
        if stored != Some(issued) || loaded.user_file(&self.user) != Some(self.path.as_path()) {
            return Err(changed());
        }
        manager.accept_oidc_rotation(&prior, &self.user, &self.sessions, issued);
        Ok(())
    }
}

fn provider_in(text: &str, user: &str) -> Option<kube::config::AuthProviderConfig> {
    let file = kube::config::Kubeconfig::from_yaml(text).ok()?;
    let mut users = file
        .auth_infos
        .into_iter()
        .filter(|entry| entry.name == user);
    let provider = users.next()?.auth_info?.auth_provider?;
    (users.next().is_none() && provider.name == "oidc").then_some(provider)
}

fn matches_provider(text: &str, user: &str, expected: &kube::config::AuthProviderConfig) -> bool {
    provider_in(text, user).is_some_and(|provider| {
        provider.name == expected.name
            && provider.config == expected.config
            && provider.other == expected.other
    })
}

fn same_account(original: &str, latest: &str, user: &str) -> Result<()> {
    if latest == original {
        return Ok(());
    }
    let before: serde_yaml::Value = serde_yaml::from_str(original).map_err(|_| changed())?;
    let current: serde_yaml::Value = serde_yaml::from_str(latest).map_err(|_| changed())?;
    let prior = user_entry(&before, user).ok_or_else(changed)?;
    let provider = provider_in(original, user).ok_or_else(changed)?;
    if user_entry(&current, user) != Some(prior) || !matches_provider(latest, user, &provider) {
        return Err(changed());
    }
    Ok(())
}

fn changed() -> Error {
    Error::Auth(AuthError::Kubeconfig(
        "The kubeconfig changed while the session was being renewed.".into(),
    ))
}

fn user_index(doc: &serde_yaml::Value, user: &str) -> Option<usize> {
    let mut matches = doc
        .get("users")?
        .as_sequence()?
        .iter()
        .enumerate()
        .filter(|(_, entry)| entry.get("name").and_then(serde_yaml::Value::as_str) == Some(user));
    let (index, _) = matches.next()?;
    matches.next().is_none().then_some(index)
}

fn user_entry<'a>(doc: &'a serde_yaml::Value, user: &str) -> Option<&'a serde_yaml::Value> {
    doc.get("users")?.get(user_index(doc, user)?)
}

/// Whether this file could be replaced right now.
///
/// Asked *before* a refresh, never after: the token about to be spent is
/// single-use, so discovering at the end that there was nowhere to put the
/// replacement is discovering it one step too late. A file that cannot be
/// rewritten means no refresh at all, and the browser gets asked instead.
#[must_use]
pub fn can_replace(path: &Path) -> bool {
    let Ok(metadata) = std::fs::metadata(path) else {
        return false;
    };
    if metadata.permissions().readonly() {
        return false;
    }
    // The rename lands in the directory, so that is what has to accept a new
    // file — a writable file inside a read-only directory is still a dead end.
    path.parent()
        .is_some_and(|directory| tempfile::NamedTempFile::new_in(directory).is_ok())
}

/// Where a user's two token lines live in a kubeconfig's text.
///
/// Line numbers rather than a parsed tree, because the file has to come back
/// out byte-identical apart from those two lines. A round trip through any
/// YAML library cannot promise that: it drops the owner's comments, and it
/// re-emits a quoted `"no"` bare — which `kubectl`, reading YAML 1.1 where
/// `no` is a boolean, then refuses to parse at all, taking every unrelated
/// context in the file down with it.
struct TokenLines {
    id_token: Option<usize>,
    refresh_token: Option<usize>,
    /// Column the keys of the `config` mapping start at, for a line that has
    /// to be added rather than replaced.
    indent: usize,
}

fn indent_of(line: &str) -> usize {
    line.len() - line.trim_start().len()
}

/// The value of `key` on this line, if the line is exactly `key: value`.
fn value_of<'a>(line: &'a str, key: &str) -> Option<&'a str> {
    let rest = line.trim_start().strip_prefix(key)?.strip_prefix(':')?;
    Some(rest.trim().trim_matches(['"', '\'']))
}

/// The half-open line range of the entry for `user` in the `users` sequence.
fn user_block(lines: &[&str], user: &str) -> Option<(usize, usize)> {
    let users = lines
        .iter()
        .position(|line| line.trim_end() == "users:" && indent_of(line) == 0)?;

    let dash = lines[users + 1..]
        .iter()
        .position(|line| line.trim_start().starts_with("- "))
        .map(|offset| users + 1 + offset)?;
    let dash_indent = indent_of(lines[dash]);

    // Every entry of the sequence, by the lines that open one.
    let mut starts = Vec::new();
    for (index, line) in lines.iter().enumerate().skip(dash) {
        if line.trim().is_empty() {
            continue;
        }
        let indent = indent_of(line);
        if indent == dash_indent && line.trim_start().starts_with("- ") {
            starts.push(index);
        } else if indent <= dash_indent {
            break; // a sibling of `users:` — the sequence is over
        }
    }

    for (position, &start) in starts.iter().enumerate() {
        let end = starts
            .get(position + 1)
            .copied()
            .unwrap_or_else(|| block_end(lines, start, dash_indent));
        if entry_name(&lines[start..end]) == Some(user) {
            return Some((start, end));
        }
    }
    None
}

/// The `name` of one `users` entry: the key of the entry's own mapping. An
/// `auth-provider` deeper in it has a `name` too, and `oidc` is what the
/// guides call both the provider and the user.
fn entry_name<'a>(entry: &[&'a str]) -> Option<&'a str> {
    let (first, rest) = entry.split_first()?;
    let after_dash = first.trim_start().strip_prefix('-')?;
    let column = if after_dash.trim().is_empty() {
        indent_of(rest.iter().find(|line| !line.trim().is_empty())?)
    } else {
        first.len() - after_dash.trim_start().len()
    };
    value_of(after_dash, "name").or_else(|| {
        rest.iter()
            .filter(|line| indent_of(line) == column)
            .find_map(|line| value_of(line, "name"))
    })
}

/// Where the block opened at `start` stops: the first later line indented no
/// deeper than the block itself.
fn block_end(lines: &[&str], start: usize, indent: usize) -> usize {
    lines
        .iter()
        .enumerate()
        .skip(start + 1)
        .find(|(_, line)| !line.trim().is_empty() && indent_of(line) <= indent)
        .map_or(lines.len(), |(index, _)| index)
}

fn scalar_end(lines: &[&str], start: usize, key_indent: usize, header: &str) -> usize {
    let explicit = header
        .split_ascii_whitespace()
        .next()
        .and_then(|style| style.bytes().find(|&digit| matches!(digit, b'1'..=b'9')))
        .map(|digit| key_indent + usize::from(digit - b'0'));
    let content = explicit.or_else(|| {
        lines[start + 1..]
            .iter()
            .find(|line| !line.trim().is_empty())
            .map(|line| indent_of(line))
    });
    match content {
        Some(column) if column > key_indent => block_end(lines, start, column - 1),
        _ => start + 1,
    }
}

fn plain_comment(line: &str) -> &str {
    let line = line.trim_end_matches(['\r', '\n']);
    for (at, _) in line.match_indices('#') {
        let before = line[..at].trim_end_matches([' ', '\t']);
        if before.len() < at {
            return &line[before.len()..];
        }
    }
    ""
}

/// Return the first untouched line and the suffix outside the scalar.
/// A hash inside quotes, even on a later line, still belongs to the token.
fn scalar_span<'a>(
    lines: &[&'a str],
    start: usize,
    indent: usize,
    old: &'a str,
) -> Option<(usize, &'a str)> {
    if old.starts_with(['|', '>']) {
        let mut end = scalar_end(lines, start, indent, old);
        while end > start + 1 && lines[end - 1].trim().is_empty() {
            end -= 1;
        }
        return Some((end, plain_comment(old)));
    }
    if let Some(quote @ (b'\'' | b'"')) = old.bytes().next() {
        let parts = std::iter::once(&old[1..]).chain(lines[start + 1..].iter().copied());
        for (offset, line) in parts.enumerate() {
            let mut chars = line.bytes().enumerate().peekable();
            while let Some((at, byte)) = chars.next() {
                if quote == b'"' && byte == b'\\' {
                    chars.next();
                } else if byte == quote {
                    if quote == b'\'' && chars.next_if(|&(_, next)| next == quote).is_some() {
                        continue;
                    }
                    let suffix = line[at + 1..].trim_end_matches(['\r', '\n']);
                    return (suffix.trim().is_empty() || suffix.trim_start().starts_with('#'))
                        .then_some((start + offset + 1, suffix));
                }
            }
        }
        return None;
    }
    if old.starts_with(['!', '&', '*', '#']) {
        return None;
    }
    let mut end = start + 1;
    let mut last = old;
    for (index, &line) in lines.iter().enumerate().skip(end) {
        if line.trim().is_empty() {
            continue;
        }
        if indent_of(line) <= indent || line.trim_start().starts_with('#') {
            break;
        }
        end = index + 1;
        last = line;
    }
    Some((end, plain_comment(last)))
}

/// The two token lines inside this user's `auth-provider` config.
fn token_lines(lines: &[&str], user: &str) -> Option<TokenLines> {
    let (start, end) = user_block(lines, user)?;
    let entry = &lines[start..end];

    let provider = entry
        .iter()
        .position(|line| line.trim_end().ends_with("auth-provider:"))?;
    let config = entry
        .iter()
        .enumerate()
        .skip(provider + 1)
        .find(|(_, line)| line.trim_end().ends_with("config:"))
        .map(|(index, _)| index)?;
    let config_indent = indent_of(entry[config]);

    let body_end = block_end(entry, config, config_indent);
    let indent = entry
        .get(config + 1)
        .filter(|line| !line.trim().is_empty())
        .map_or(config_indent + 2, |line| indent_of(line));

    let find = |key: &str| {
        entry[config + 1..body_end]
            .iter()
            .position(|line| value_of(line, key).is_some() && indent_of(line) == indent)
            .map(|offset| start + config + 1 + offset)
    };
    Some(TokenLines {
        id_token: find("id-token"),
        refresh_token: find("refresh-token"),
        indent,
    })
}

fn editable_text(path: &Path, user: &str) -> Option<String> {
    let original = std::fs::read_to_string(path).ok()?;
    rendered(&original, user, "check-id", Some("check-refresh"))?;
    Some(original)
}

fn scalar(value: &str) -> String {
    // kubectl also reads the YAML 1.1 spellings of booleans.
    if value.starts_with(|c: char| c.is_ascii_alphabetic())
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
        && !matches!(
            value.to_ascii_lowercase().as_str(),
            "y" | "yes" | "n" | "no" | "true" | "false" | "on" | "off" | "null"
        )
    {
        return value.to_owned();
    }
    let quoted = serde_json::to_string(value).expect("a string");
    let mut text = String::with_capacity(quoted.len());
    // YAML treats Unicode line separators inside quotes as actual breaks.
    for ch in quoted.chars() {
        if matches!(
            ch,
            '\u{7f}'..='\u{9f}' | '\u{2028}' | '\u{2029}' | '\u{fffe}' | '\u{ffff}'
        ) {
            let _ = write!(text, "\\u{:04x}", u32::from(ch));
        } else {
            text.push(ch);
        }
    }
    text
}

// A suffix can be kept only if the YAML parser agrees that it wasn't part of the old value.
fn outside_scalar(
    lines: &[&str],
    at: usize,
    suffix: &str,
    original: &serde_yaml::Value,
) -> Option<()> {
    if suffix.trim().is_empty() {
        return Some(());
    }
    let prefix = lines[at]
        .trim_end_matches(['\r', '\n'])
        .strip_suffix(suffix)?;
    let shorter = format!("{prefix}\n");
    let mut probe = lines.to_vec();
    probe[at] = &shorter;
    let parsed: serde_yaml::Value = serde_yaml::from_str(&probe.concat()).ok()?;
    (parsed == *original).then_some(())
}

fn rendered(original: &str, user: &str, id: &str, refresh: Option<&str>) -> Option<String> {
    let mut expected: serde_yaml::Value = serde_yaml::from_str(original).ok()?;
    let index = user_index(&expected, user)?;
    let provider = &expected["users"][index]["user"]["auth-provider"];
    if provider["name"].as_str()? != "oidc" || provider["config"].get("id-token").is_none() {
        return None;
    }
    let lines: Vec<_> = original.split_inclusive('\n').collect();
    let site = token_lines(&lines, user)?;
    let id_line = site.id_token?;
    let pad = " ".repeat(site.indent);
    let mut text = String::with_capacity(original.len());
    let mut skip_to = 0;
    for (i, &line) in lines.iter().enumerate() {
        if i < skip_to {
            continue;
        }
        let (key, value) = if i == id_line {
            ("id-token", id)
        } else if let Some(value) = refresh.filter(|_| site.refresh_token == Some(i)) {
            ("refresh-token", value)
        } else {
            text.push_str(line);
            continue;
        };
        let old = line
            .trim_start()
            .strip_prefix(key)?
            .strip_prefix(':')?
            .trim_start();
        let (start, old) = if old.is_empty() {
            lines
                .iter()
                .enumerate()
                .skip(i + 1)
                .find(|(_, part)| !part.trim().is_empty())
                .filter(|(_, part)| {
                    indent_of(part) > site.indent && !part.trim_start().starts_with('#')
                })
                .map_or((i, old), |(at, part)| (at, part.trim_start()))
        } else {
            (i, old)
        };
        let (next_line, suffix) = scalar_span(&lines, start, site.indent, old)?;
        let comment = if old.starts_with(['|', '>']) {
            start
        } else {
            next_line - 1
        };
        outside_scalar(&lines, comment, suffix, &expected)?;
        skip_to = next_line;
        let last = lines[skip_to - 1];
        let end = &last[last.trim_end_matches(['\r', '\n']).len()..];
        write!(text, "{pad}{key}: {}", scalar(value)).ok()?;
        text.push_str(suffix);
        if i == id_line && site.refresh_token.is_none() {
            if let Some(next) = refresh {
                let newline = if line.ends_with("\r\n") { "\r\n" } else { "\n" };
                write!(text, "{newline}{pad}refresh-token: {}", scalar(next)).ok()?;
            }
        }
        text.push_str(end);
    }
    let config = &mut expected["users"][index]["user"]["auth-provider"]["config"];
    config["id-token"] = id.into();
    if let Some(value) = refresh {
        config["refresh-token"] = value.into();
    }
    let actual: serde_yaml::Value = serde_yaml::from_str(&text).ok()?;
    (actual == expected).then_some(text)
}

fn write_tokens(
    path: &Path,
    user: &str,
    id_token: &str,
    refresh_token: Option<&str>,
    original: &str,
) -> Result<()> {
    let path = crate::client::canonicalize_kubeconfig_path(path).map_err(|_| changed())?;
    let latest = std::fs::read_to_string(&path)?;
    same_account(original, &latest, user)?;
    let text = rendered(&latest, user, id_token, refresh_token).ok_or_else(changed)?;
    replace_file(&path, &text, &latest)
}

/// Write through a temporary file in the same directory and rename over the
/// original, so a crash mid-write cannot leave somebody without a kubeconfig.
fn replace_file(path: &Path, contents: &str, original: &str) -> Result<()> {
    let directory = path.parent().unwrap_or_else(|| Path::new("."));
    let mut temp = tempfile::NamedTempFile::new_in(directory).map_err(|e| {
        Error::Auth(AuthError::Kubeconfig(format!(
            "Cannot write next to {}: {e}",
            path.display()
        )))
    })?;
    temp.write_all(contents.as_bytes())
        .and_then(|()| temp.as_file().sync_all())
        .map_err(|e| Error::Auth(AuthError::Kubeconfig(format!("Cannot write: {e}"))))?;

    // A kubeconfig holds credentials; the replacement must not be the moment
    // it becomes world-readable, and a fresh temp file is 0600 on unix while
    // the original may be something else the owner chose.
    let permissions = std::fs::metadata(path)?.permissions();
    if permissions.readonly() {
        return Err(changed());
    }
    std::fs::set_permissions(temp.path(), permissions)?;

    // A login or a file edit can finish while the provider exchanges the token.
    if std::fs::read(path)?.as_slice() != original.as_bytes() {
        return Err(changed());
    }
    temp.persist(path).map_err(|e| {
        Error::Auth(AuthError::Kubeconfig(format!(
            "Cannot replace {}: {e}",
            path.display()
        )))
    })?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn file_defining_user(files: &[PathBuf], user: &str) -> Option<PathBuf> {
        let mut loaded = crate::client::LoadedKubeconfig::default();
        loaded.load(files.to_vec()).ok()?;
        Some(loaded.user_file(user)?.to_owned())
    }

    fn can_write_tokens(path: &Path, user: &str) -> bool {
        editable_text(path, user).is_some()
    }

    const CONFIG: &str = r"apiVersion: v1
kind: Config
clusters:
- name: demo
  cluster:
    server: https://demo.example
contexts:
- name: demo
  context:
    cluster: demo
    user: alice
users:
- name: alice
  user:
    auth-provider:
      name: oidc
      config:
        client-id: kubernetes
        id-token: old-id
        idp-issuer-url: https://dex.example/dex
        refresh-token: old-refresh
- name: bob
  user:
    token: bob-stays-put
";

    fn write(dir: &Path, name: &str, body: &str) -> PathBuf {
        let path = dir.join(name);
        std::fs::write(&path, body).expect("write");
        path
    }

    /// Another login can replace the file between the rename and its readback.
    #[tokio::test]
    async fn a_rotation_never_acknowledges_a_pair_replaced_before_confirmation() {
        use crate::client::{watch, K8sClientManager};
        use std::sync::Arc;
        let dir = tempfile::tempdir().unwrap();
        let path = write(dir.path(), "config", CONFIG);
        let manager = K8sClientManager::new();
        manager
            .load_kubeconfig_from_path(path.clone())
            .await
            .unwrap();
        let mut loaded = manager.selection().await;
        let before = loaded.clone();
        let file = before.checked().unwrap();
        let client = kube::Client::new(
            tower::service_fn(|_: http::Request<kube::client::Body>| async {
                Ok::<_, std::convert::Infallible>(http::Response::new(kube::client::Body::empty()))
            }),
            "default",
        );
        manager.install_from(
            "demo",
            Arc::new(client),
            None,
            Some(watch::entry(file, "demo").unwrap()),
            before.bind_oidc("demo", watch::oidc(file, "demo")),
            None,
        );
        let provider = provider_in(CONFIG, "alice").unwrap();
        let edit = TokenFile::prepare(&manager, &mut loaded, "alice", &provider).unwrap();
        let issued = watch::OidcStamp::new(Some("new-id"), Some("new-refresh"));
        let stored = rendered(CONFIG, "alice", "new-id", Some("new-refresh")).unwrap();
        for field in ["new-id", "new-refresh"] {
            std::fs::write(&path, stored.replace(field, "different")).unwrap();
            assert!(edit.confirm(&manager, &mut loaded, issued).is_err());
            assert!(manager.oidc_sessions(&before, "alice").contains_key("demo"));
            std::fs::write(&path, CONFIG).unwrap();
            loaded.recheck().unwrap();
        }
        std::fs::write(&path, stored).unwrap();
        edit.confirm(&manager, &mut loaded, issued).unwrap();
        assert!(manager.oidc_sessions(&loaded, "alice").contains_key("demo"));
    }

    /// The normal loader has already seen the first user. A second parser
    /// missing a BOM or another document must not give the second file its tokens.
    #[test]
    fn a_refresh_never_skips_an_earlier_claim_the_loader_understands() {
        let dir = tempfile::tempdir().unwrap();
        let second = write(dir.path(), "second", CONFIG);
        let first = dir.path().join("first");
        let utf16: Vec<u8> = std::iter::once(0xfeff)
            .chain(CONFIG.encode_utf16())
            .flat_map(u16::to_le_bytes)
            .collect();
        for bytes in [utf16, format!("users: []\n---\n{CONFIG}").into_bytes()] {
            std::fs::write(&first, bytes).unwrap();
            let files = vec![first.clone(), second.clone()];
            let mut loaded = crate::client::LoadedKubeconfig::default();
            loaded.load(files.clone()).expect("both files are valid");
            assert!(loaded
                .checked()
                .unwrap()
                .auth_infos
                .iter()
                .any(|u| u.name == "alice"));
            assert!(file_defining_user(&files, "alice").is_none());
        }
    }

    /// A block scalar owns its indented lines, not just its header.
    #[test]
    fn a_refresh_replaces_the_whole_block_without_reformatting_the_file() {
        let dir = tempfile::tempdir().unwrap();
        let original = CONFIG
            .replace("old-id", "|-\n          old-id")
            .replace("old-refresh", ">-\n          old-\n          refresh")
            .replace('\n', "\r\n");
        let path = write(dir.path(), "config", &original);
        assert!(can_write_tokens(&path, "alice"));
        write_tokens(&path, "alice", "next-id", Some("next-refresh"), &original).unwrap();
        let expected = CONFIG
            .replace("old-id", "next-id")
            .replace("old-refresh", "next-refresh")
            .replace('\n', "\r\n");
        assert!(
            std::fs::read_to_string(path).unwrap() == expected,
            "block content or unrelated bytes changed"
        );
    }

    /// A comment can be more indented than the key yet outside the scalar.
    #[test]
    fn a_rotation_keeps_comments_below_the_block_content_indent() {
        for header in ["|4-", ">-4", "|-", ">"] {
            let old = format!("{header}\n            old-id\n            # part of the token\n          # outside the token");
            let original = CONFIG.replace("old-id", &old).replace('\n', "\r\n");
            let expected = CONFIG
                .replace("old-id", "next\n          # outside the token")
                .replace('\n', "\r\n");
            let text = rendered(&original, "alice", "next", None).unwrap();
            assert!(text == expected, "the comment boundary moved for {header}");
        }
    }

    /// The scalar may start below the key. Its contents cannot become a trailing comment.
    #[test]
    fn a_rotation_never_keeps_text_from_a_token_that_starts_on_another_line() {
        let dir = tempfile::tempdir().unwrap();
        for (old, keep) in [
            ("\n          \"part # private\"", ""),
            ("\n          'part # old'   # note", "   # note"),
            ("\n\n          |-\n            part # private", ""),
            ("\n          >-  # note\n            text # old", "  # note"),
            ("\n          first\n          part  # note", "  # note"),
            ("", ""),
        ] {
            let original = CONFIG
                .replace("old-id", old)
                .replace("old-refresh", "\n          \"first # private\" # public")
                .replace('\n', "\r\n");
            let expected = CONFIG
                .replace("old-id", &format!("next{keep}"))
                .replace("old-refresh", "rotated # public")
                .replace('\n', "\r\n");
            let path = write(dir.path(), "config", &original);
            assert!(can_write_tokens(&path, "alice"));
            write_tokens(&path, "alice", "next", Some("rotated"), &original).unwrap();
            assert!(
                std::fs::read_to_string(path).unwrap() == expected,
                "the rotation left token data or lost a comment"
            );
        }
    }

    /// A token's own hash and text must disappear, while the actual
    /// comment and its spacing survive both preflight and persistence.
    #[test]
    fn a_rotation_preserves_only_comments_outside_the_old_scalar() {
        let dir = tempfile::tempdir().unwrap();
        let note = "  \t# keep this note # 2  ";
        for (old, keep) in [
            (
                "|4-  \t# keep this note # 2  \n            old # private",
                note,
            ),
            ("plain'word#inside  \t# keep this note # 2  ", note),
            (
                "first\n          plain'word#inside  \t# keep this note # 2  ",
                note,
            ),
            ("\"part # old\"", ""),
            ("\"a\\\" # private\"  \t# keep this note # 2  ", note),
            ("'don''t # copy'  \t# keep this note # 2  ", note),
            (
                "\"first # private\n          second # old\"  \t# keep this note # 2  ",
                note,
            ),
            (
                "'don''t # copy\n          the # text'  \t# keep this note # 2  ",
                note,
            ),
        ] {
            let original = CONFIG
                .replace("old-id", old)
                .replace("old-refresh", "old  # keep this note")
                .replace('\n', "\r\n");
            let expected = CONFIG
                .replace("old-id", &format!("next{keep}"))
                .replace("old-refresh", "rotated  # keep this note")
                .replace('\n', "\r\n");
            let path = write(dir.path(), "config", &original);
            assert!(can_write_tokens(&path, "alice"));
            write_tokens(&path, "alice", "next", Some("rotated"), &original).unwrap();
            assert!(
                std::fs::read_to_string(path).unwrap() == expected,
                "a token or its comment moved"
            );
        }
    }

    /// A provider's opaque string may look like a scalar, a comment or a new key.
    #[test]
    fn a_refresh_preserves_the_exact_values_returned_by_the_provider() {
        let dir = tempfile::tempdir().unwrap();
        for value in [
            "part # tail",
            "yes",
            "null",
            "*alias",
            "a: b\nother: value",
            "a\\b\"c",
            "a\u{85}b\u{2028}c\u{2029}d",
        ] {
            let path = write(dir.path(), "config", CONFIG);
            write_tokens(&path, "alice", value, Some(value), CONFIG).unwrap();
            let text = std::fs::read_to_string(&path).unwrap();
            let after: serde_yaml::Value = serde_yaml::from_str(&text).expect("still YAML");
            let config = &user_entry(&after, "alice").unwrap()["user"]["auth-provider"]["config"];
            assert!(
                config["id-token"].as_str() == Some(value),
                "id-token changed shape"
            );
            assert!(
                config["refresh-token"].as_str() == Some(value),
                "refresh-token changed shape"
            );
            if value == "yes" {
                assert!(!text.contains("id-token: yes"), "YAML 1.1 reads a boolean");
            }
        }
    }

    /// An alias pointing at this user's token would also rewrite another user.
    /// Both preflight and persistence must refuse the edit.
    #[test]
    fn a_refresh_declines_a_shape_it_cannot_safely_edit_before_spending() {
        let dir = tempfile::tempdir().unwrap();
        for original in [
            CONFIG
                .replace("old-id", "&shared old-id")
                .replace("bob-stays-put", "*shared"),
            CONFIG.replace("- name: bob", "- name: alice"),
            CONFIG.replace("old-id", "!!str \"part # private\""),
            CONFIG.replace("    auth-provider:", "    x-auth-provider:\n      config:\n        id-token: elsewhere\n        refresh-token: unrelated\n    auth-provider:"),
        ] {
            let path = write(dir.path(), "config", &original);
            assert!(!can_write_tokens(&path, "alice"));
            assert!(write_tokens(&path, "alice", "next", Some("after"), &original).is_err());
            assert!(std::fs::read_to_string(&path).unwrap() == original, "a rejected edit changed the file");
        }
    }

    /// Two exchanges can start from the same bytes. The first user's
    /// successful write must not strand the other user's single-use token.
    #[test]
    fn a_refresh_keeps_both_rotations_that_started_from_one_file() {
        let dir = tempfile::tempdir().unwrap();
        let original = CONFIG.replace(
            "    token: bob-stays-put",
            "    auth-provider:\n      name: oidc\n      config:\n        id-token: bob-id\n        refresh-token: bob-refresh",
        );
        let path = write(dir.path(), "config", &original);
        write_tokens(&path, "alice", "first-id", Some("first-refresh"), &original).unwrap();
        write_tokens(&path, "bob", "second-id", Some("second-refresh"), &original).unwrap();
        let expected = original
            .replace("old-id", "first-id")
            .replace("old-refresh", "first-refresh")
            .replace("bob-id", "second-id")
            .replace("bob-refresh", "second-refresh");
        assert!(
            std::fs::read_to_string(path).unwrap() == expected,
            "one of two users lost a rotation"
        );
    }

    /// An owner can make a file read-only while the provider is replying.
    /// The directory may still permit renaming over it.
    #[cfg(unix)]
    #[test]
    fn a_refresh_respects_permissions_changed_during_the_exchange() {
        use std::os::unix::fs::PermissionsExt as _;
        let dir = tempfile::tempdir().unwrap();
        let path = write(dir.path(), "config", CONFIG);
        assert!(can_replace(&path));
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o400)).unwrap();
        assert!(write_tokens(&path, "alice", "next", Some("after"), CONFIG).is_err());
        assert!(
            std::fs::read_to_string(path).unwrap() == CONFIG,
            "read-only input was replaced"
        );
    }

    /// A generic YAML number can hide two distinct opaque provider strings.
    #[test]
    fn a_refresh_does_not_replace_a_lexically_different_provider_value() {
        let dir = tempfile::tempdir().unwrap();
        let old = CONFIG.replace("old-refresh", "1.0");
        let next = CONFIG.replace("old-refresh", "1.00");
        let read = |text: &str| {
            let file = kube::config::Kubeconfig::from_yaml(text).unwrap();
            file.auth_infos[0]
                .auth_info
                .as_ref()
                .unwrap()
                .auth_provider
                .as_ref()
                .unwrap()
                .config["refresh-token"]
                .clone()
        };
        assert_ne!(read(&old), read(&next));
        let path = write(dir.path(), "config", &next);
        assert!(write_tokens(&path, "alice", "next", Some("after"), &old).is_err());
        assert!(
            std::fs::read_to_string(path).unwrap() == next,
            "a different provider value was overwritten"
        );
    }

    /// Rewriting the newly signed-in account would also lose its refresh token.
    #[test]
    fn a_login_that_finished_during_the_exchange_keeps_its_own_tokens() {
        let dir = tempfile::tempdir().unwrap();
        let other = CONFIG.replace("old-id", "signed-in");
        let path = write(dir.path(), "config", &other);
        let result = write_tokens(&path, "alice", "renewed", Some("updated"), CONFIG);
        assert!(matches!(result, Err(Error::Auth(AuthError::Kubeconfig(_)))));
        assert!(
            std::fs::read_to_string(path).unwrap() == other,
            "the later account must stay intact"
        );
    }

    #[test]
    fn replaces_both_tokens_for_the_named_user() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = write(dir.path(), "config", CONFIG);

        write_tokens(&path, "alice", "new-id", Some("new-refresh"), CONFIG).expect("write");

        let after = std::fs::read_to_string(&path).expect("read");
        assert!(after.contains("new-id"), "{after}");
        assert!(after.contains("new-refresh"), "{after}");
        assert!(!after.contains("old-id"), "{after}");
        assert!(!after.contains("old-refresh"), "{after}");
    }

    /// The file belongs to its owner, not to us: a second user, the clusters,
    /// and the contexts have to come out the other side unchanged.
    #[test]
    fn leaves_everybody_else_alone() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = write(dir.path(), "config", CONFIG);

        write_tokens(&path, "alice", "new-id", Some("new-refresh"), CONFIG).expect("write");

        let after: serde_yaml::Value =
            serde_yaml::from_str(&std::fs::read_to_string(&path).expect("read")).expect("yaml");
        let before: serde_yaml::Value = serde_yaml::from_str(CONFIG).expect("yaml");
        assert_eq!(after.get("clusters"), before.get("clusters"));
        assert_eq!(after.get("contexts"), before.get("contexts"));
        assert_eq!(user_entry(&after, "bob"), user_entry(&before, "bob"));
        // The one key that was not part of the refresh stays as it was.
        let config = user_entry(&after, "alice")
            .and_then(|entry| entry.get("user"))
            .and_then(|user| user.get("auth-provider"))
            .and_then(|provider| provider.get("config"))
            .expect("config");
        assert_eq!(
            config
                .get("idp-issuer-url")
                .and_then(serde_yaml::Value::as_str),
            Some("https://dex.example/dex")
        );
    }

    /// A provider that hands back no new refresh token leaves the old one in
    /// place — overwriting it with nothing would lose the only way back.
    #[test]
    fn keeps_the_old_refresh_token_when_none_came_back() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = write(dir.path(), "config", CONFIG);

        write_tokens(&path, "alice", "new-id", None, CONFIG).expect("write");

        let after = std::fs::read_to_string(&path).expect("read");
        assert!(after.contains("old-refresh"), "{after}");
        assert!(after.contains("new-id"), "{after}");
    }

    /// The file belongs to its owner and exactly two lines in it are ours.
    /// Anything else that moves is a change nobody asked for — and one of them
    /// is fatal: `kubectl` reads YAML 1.1, where an unquoted `no` is a boolean,
    /// so re-emitting somebody else's `value: "no"` without its quotes makes
    /// the whole kubeconfig unparseable for every context in it.
    #[test]
    fn changes_only_the_two_lines_it_owns() {
        const OWNED: &str = r#"# A kubeconfig somebody wrote by hand.
apiVersion: v1
kind: Config
users:
- name: alice
  user:
    auth-provider:
      name: oidc
      config:
        client-id: kubernetes   # registered with Dex
        id-token: old-id
        refresh-token: old-refresh
- name: bob
  user:
    exec:
      command: kubelogin
      env:
      - name: KUBELOGIN_FORCE
        value: "no"
"#;
        let dir = tempfile::tempdir().expect("tempdir");
        let path = write(dir.path(), "config", OWNED);

        write_tokens(&path, "alice", "new-id", Some("new-refresh"), OWNED).expect("write");

        let after = std::fs::read_to_string(&path).expect("read");
        let moved: Vec<(&str, &str)> = OWNED
            .lines()
            .zip(after.lines())
            .filter(|(before, now)| before != now)
            .collect();
        assert_eq!(
            moved,
            vec![
                ("        id-token: old-id", "        id-token: new-id"),
                (
                    "        refresh-token: old-refresh",
                    "        refresh-token: new-refresh"
                ),
            ],
            "\n--- after ---\n{after}"
        );
        assert_eq!(
            OWNED.lines().count(),
            after.lines().count(),
            "the file gained or lost lines"
        );
    }

    /// A config that has never been refreshed carries no `refresh-token` line
    /// at all; the first refresh has to add one rather than drop the token.
    #[test]
    fn adds_the_refresh_token_line_when_there_is_none() {
        const NEVER_REFRESHED: &str = r"apiVersion: v1
users:
- name: alice
  user:
    auth-provider:
      name: oidc
      config:
        client-id: kubernetes
        id-token: old-id
";
        let dir = tempfile::tempdir().expect("tempdir");
        let path = write(dir.path(), "config", NEVER_REFRESHED);

        write_tokens(
            &path,
            "alice",
            "new-id",
            Some("new-refresh"),
            NEVER_REFRESHED,
        )
        .expect("write");

        let after = std::fs::read_to_string(&path).expect("read");
        assert!(
            after.contains("        refresh-token: new-refresh"),
            "{after}"
        );
        assert!(after.contains("        id-token: new-id"), "{after}");
        assert!(after.contains("        client-id: kubernetes"), "{after}");
    }

    /// The gate the caller leans on: it has to answer before a single-use
    /// token is spent, so a file it could not edit must answer no.
    #[test]
    fn says_up_front_whether_it_could_write() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = write(dir.path(), "config", CONFIG);

        assert!(can_write_tokens(&path, "alice"));
        assert!(!can_write_tokens(&path, "bob"), "bob has no auth-provider");
        assert!(
            !can_write_tokens(&path, "carol"),
            "carol is not in the file"
        );
        assert!(!can_write_tokens(&dir.path().join("absent"), "alice"));
    }

    #[test]
    fn refuses_a_user_with_no_auth_provider() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = write(dir.path(), "config", CONFIG);

        let result = write_tokens(&path, "bob", "new-id", None, CONFIG);

        assert!(result.is_err());
        let after = std::fs::read_to_string(&path).expect("read");
        assert_eq!(after, CONFIG, "a refusal must not touch the file");
    }

    #[test]
    fn finds_the_file_that_defines_the_user() {
        let dir = tempfile::tempdir().expect("tempdir");
        let other = write(dir.path(), "other", "apiVersion: v1\nusers: []\n");
        let mine = write(dir.path(), "config", CONFIG);

        let found = file_defining_user(&[other, mine.clone()], "alice");

        assert_eq!(found, Some(mine.canonicalize().unwrap()));
    }

    /// Two files claiming one name is a real kubeconfig. Guessing which one
    /// somebody meant to edit is how the wrong file gets rewritten, so the
    /// answer is "no single answer" and the caller declines to refresh.
    #[test]
    fn declines_when_two_files_claim_the_same_user() {
        let dir = tempfile::tempdir().expect("tempdir");
        let first = write(dir.path(), "first", CONFIG);
        let second = write(dir.path(), "second", CONFIG);

        assert_eq!(file_defining_user(&[first, second], "alice"), None);
    }

    #[test]
    fn declines_when_nobody_claims_the_user() {
        let dir = tempfile::tempdir().expect("tempdir");
        let only = write(dir.path(), "config", CONFIG);

        assert_eq!(file_defining_user(&[only], "carol"), None);
    }

    /// If one file is unknown it could own this user. Once repaired, a
    /// valid earlier file naming someone else leaves the later one eligible.
    #[test]
    fn a_refresh_waits_for_the_loader_to_read_all_pinned_files() {
        let dir = tempfile::tempdir().expect("tempdir");
        let broken = write(dir.path(), "broken", "{{{not yaml");
        let missing = dir.path().join("absent");
        let mine = write(dir.path(), "config", CONFIG);

        let files = [broken.clone(), missing.clone(), mine.clone()];
        assert!(file_defining_user(&files, "alice").is_none());
        std::fs::write(broken, "users: []\n").unwrap();
        assert!(file_defining_user(&files, "alice").is_none());
        std::fs::write(missing, "users: []\n").unwrap();
        assert_eq!(
            file_defining_user(&files, "alice"),
            Some(mine.canonicalize().unwrap())
        );
    }

    #[test]
    fn a_writable_file_can_be_replaced() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = write(dir.path(), "config", CONFIG);

        assert!(can_replace(&path));
    }

    #[test]
    fn a_file_that_is_not_there_cannot() {
        let dir = tempfile::tempdir().expect("tempdir");

        assert!(!can_replace(&dir.path().join("absent")));
    }

    /// The caller asks this before spending a single-use token, so a read-only
    /// file has to answer no — otherwise the refresh happens and the
    /// replacement has nowhere to go.
    #[cfg(unix)]
    #[test]
    fn a_read_only_file_cannot() {
        use std::os::unix::fs::PermissionsExt as _;
        let dir = tempfile::tempdir().expect("tempdir");
        let path = write(dir.path(), "config", CONFIG);
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o444)).expect("chmod");

        assert!(!can_replace(&path));
    }

    /// A writable file inside a directory that will not accept a new entry is
    /// still a dead end, because the replacement arrives by rename.
    #[cfg(unix)]
    #[test]
    fn nor_can_one_in_a_directory_that_takes_no_new_files() {
        use std::os::unix::fs::PermissionsExt as _;
        let dir = tempfile::tempdir().expect("tempdir");
        let path = write(dir.path(), "config", CONFIG);
        std::fs::set_permissions(dir.path(), std::fs::Permissions::from_mode(0o500))
            .expect("chmod");

        let answer = can_replace(&path);

        // Put it back before the assert, or the tempdir cannot clean itself up.
        std::fs::set_permissions(dir.path(), std::fs::Permissions::from_mode(0o700))
            .expect("chmod");
        assert!(!answer);
    }

    /// And the write must survive being handed the link directly.
    #[cfg(unix)]
    #[test]
    fn writing_through_a_link_keeps_the_link() {
        let dir = tempfile::tempdir().expect("tempdir");
        let real = write(dir.path(), "real-config", CONFIG);
        let link = dir.path().join("config");
        std::os::unix::fs::symlink(&real, &link).expect("symlink");

        write_tokens(&link, "alice", "new-id", Some("new-refresh"), CONFIG).expect("write");

        assert!(
            std::fs::symlink_metadata(&link)
                .expect("stat")
                .file_type()
                .is_symlink(),
            "the link was replaced by a regular file"
        );
        assert!(
            std::fs::read_to_string(&real)
                .expect("read")
                .contains("new-id"),
            "the file the link points at did not get the new token"
        );
    }

    /// `kubectl config set-credentials oidc --auth-provider=oidc` is the name
    /// the guides use, and kubectl sorts users by name: read by any `name:`
    /// line in the entry, alice's provider answered for the user `oidc`, and
    /// her tokens were replaced with somebody else's.
    #[test]
    fn a_user_named_like_the_provider_gets_its_own_tokens_and_nobody_elses() {
        const TWO: &str = r"apiVersion: v1
users:
- name: alice
  user:
    auth-provider:
      config:
        client-id: kubernetes
        id-token: alice-id
        refresh-token: alice-refresh
      name: oidc
- user:
    auth-provider:
      config:
        client-id: kubernetes
        id-token: oidc-id
        refresh-token: oidc-refresh
      name: oidc
  name: oidc
";
        let dir = tempfile::tempdir().expect("tempdir");
        let path = write(dir.path(), "config", TWO);

        assert!(can_write_tokens(&path, "oidc"));
        write_tokens(&path, "oidc", "new-id", Some("new-refresh"), TWO).expect("write");

        let after: serde_yaml::Value =
            serde_yaml::from_str(&std::fs::read_to_string(&path).expect("read")).expect("yaml");
        let tokens = |user: &str| {
            let config =
                &user_entry(&after, user).expect("the user")["user"]["auth-provider"]["config"];
            (
                config["id-token"].as_str().map(str::to_string),
                config["refresh-token"].as_str().map(str::to_string),
            )
        };
        assert_eq!(
            tokens("alice"),
            (Some("alice-id".into()), Some("alice-refresh".into())),
            "another user's entry was rewritten"
        );
        assert_eq!(
            tokens("oidc"),
            (Some("new-id".into()), Some("new-refresh".into()))
        );
    }

    /// A `name` deeper in an entry names something else: an exec plugin's
    /// environment variable here, which is no user of this file.
    #[test]
    fn a_name_deeper_in_an_entry_is_not_the_users_name() {
        const NESTED: &str = r"apiVersion: v1
users:
- name: alice
  user:
    auth-provider:
      name: oidc
      config:
        id-token: alice-id
    exec:
      env:
      - name: carol
        value: x
";
        let dir = tempfile::tempdir().expect("tempdir");
        let path = write(dir.path(), "config", NESTED);

        assert!(can_write_tokens(&path, "alice"));
        assert!(!can_write_tokens(&path, "carol"));
        assert!(!can_write_tokens(&path, "oidc"));
    }

    /// `$KUBECONFIG` naming one file twice is one file, not two claimants.
    #[test]
    fn one_file_named_twice_is_still_one_claimant() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = write(dir.path(), "config", CONFIG);

        assert_eq!(
            file_defining_user(&[path.clone(), path.clone()], "alice"),
            Some(path.canonicalize().unwrap())
        );
    }
}
