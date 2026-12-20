//! Where a named binary would be found, without running it.
//!
//! The Clusters screen says whether a context's credential plugin is
//! present. That answer has to come from the same PATH the app hands to
//! the plugin at connect time (`shell::get_user_path`), or the screen and
//! the connection would disagree about the same binary.
//!
//! Nothing here executes anything. A settings screen that shelled out to
//! every `command` named by a kubeconfig would be running arbitrary
//! binaries because somebody opened a pane.

use serde::{Deserialize, Serialize};
use std::borrow::Cow;

use crate::cli::PathResolver;
use crate::error::Result;

/// One binary that was asked about, and the file that would run.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BinaryLocation {
    /// Exactly what was asked for, so a caller can match answers to
    /// questions without relying on order.
    pub name: String,
    /// The file that would run, or `None` when nothing was found.
    pub path: Option<String>,
}

/// True when the path names an existing file the process could execute.
fn is_runnable(path: &std::path::Path) -> bool {
    let Ok(meta) = std::fs::metadata(path) else {
        return false;
    };
    if !meta.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        meta.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    true
}

fn expand_home(name: &str) -> std::path::PathBuf {
    match name.strip_prefix("~/") {
        Some(rest) => {
            dirs::home_dir().map_or_else(|| std::path::PathBuf::from(name), |home| home.join(rest))
        }
        None => std::path::PathBuf::from(name),
    }
}

/// Resolve one binary name the way a shell would.
///
/// A name containing a separator is a path and is taken literally — the
/// shell would not search PATH for it either.
fn locate(name: &str, search_dirs: &[std::path::PathBuf]) -> Option<String> {
    let literal = expand_home(name);
    if literal.components().count() > 1 {
        return is_runnable(&literal).then(|| literal.to_string_lossy().into_owned());
    }
    let file_names = PathResolver::binary_file_names(name);
    search_dirs.iter().find_map(|dir| {
        file_names.iter().find_map(|file| {
            let candidate = dir.join(file);
            is_runnable(&candidate).then(|| candidate.to_string_lossy().into_owned())
        })
    })
}

/// The directories a spawned plugin will actually be searched in.
///
/// The same list `locate_binaries` answers from, so a settings screen and
/// a connection cannot disagree about where a binary is.
pub(crate) fn search_directories() -> Vec<std::path::PathBuf> {
    let separator = PathResolver::separator();
    let user_path = crate::shell::get_user_path();
    let dirs: Vec<std::path::PathBuf> = user_path
        .split(separator)
        .filter(|entry| !entry.is_empty())
        .map(std::path::PathBuf::from)
        .collect();
    if dirs.is_empty() {
        PathResolver::fallback_directories()
    } else {
        dirs
    }
}

pub(crate) fn same_name_on(value: &str, name: &str, windows: bool) -> bool {
    if windows {
        value.eq_ignore_ascii_case(name)
    } else {
        value == name
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ExecProgram {
    Kubectl,
    Kubelogin,
    OidcLogin,
    AzureKubelogin,
    Az,
    Aws,
    GkePlugin,
    Gcloud,
}

impl ExecProgram {
    // Arguments depend on the filename. Only a bare name allows lookup
    // of a different installation through a tool manager.
    pub(crate) fn from_command(command: &str) -> Option<Self> {
        Self::named(std::path::Path::new(command).file_name()?.to_str()?)
    }

    pub(crate) fn named(name: &str) -> Option<Self> {
        Self::named_on(name, cfg!(windows))
    }

    fn named_on(name: &str, windows: bool) -> Option<Self> {
        let same = |value: &str, expected: &str| same_name_on(value, expected, windows);
        let stem = match name.rsplit_once('.') {
            Some((stem, ext))
                if same(ext, "exe") || (same(ext, "cmd") && (windows || stem != "kubectl")) =>
            {
                stem
            }
            _ => name,
        };
        [
            ("kubectl", Self::Kubectl),
            ("kubelogin", Self::Kubelogin),
            ("kubectl-oidc_login", Self::OidcLogin),
            ("azure-kubelogin", Self::AzureKubelogin),
            ("az", Self::Az),
            ("aws", Self::Aws),
            ("gke-gcloud-auth-plugin", Self::GkePlugin),
            ("gcloud", Self::Gcloud),
        ]
        .into_iter()
        .find_map(|(name, program)| same(stem, name).then_some(program))
    }
}

pub(crate) fn bare_kubectl(command: &str) -> bool {
    bare_kubectl_on(command, cfg!(windows))
}

fn bare_kubectl_on(command: &str, windows: bool) -> bool {
    ExecProgram::named_on(command, windows) == Some(ExecProgram::Kubectl)
}

/// The plugin binary `kubectl <subcommand>` would look for, if the exec
/// block names one.
///
/// kubectl turns a subcommand into a file name by prefixing `kubectl-`
/// and replacing dashes with underscores, so `oidc-login` is served by
/// `kubectl-oidc_login`. Only the first non-flag argument is considered:
/// kubectl also tries longer joins for nested subcommands, and no
/// credential plugin in the wild uses one.
///
/// Returns `None` when the command is not kubectl or names no
/// subcommand — there is nothing to check in that case, and guessing
/// would refuse to run binaries that are perfectly present.
pub(crate) fn kubectl_plugin_binary(command: &str, args: &[String]) -> Option<String> {
    if ExecProgram::from_command(command) != Some(ExecProgram::Kubectl) {
        return None;
    }
    let sub = args.iter().find(|a| !a.starts_with('-'))?;
    if sub.is_empty() {
        return None;
    }
    Some(format!("kubectl-{}", sub.replace('-', "_")))
}

/// Where a binary would be found, using the connect-time search path.
pub(crate) fn locate_on_user_path(name: &str) -> Option<String> {
    locate(name, &search_directories())
}

pub(crate) fn exec_vars(
    exec: &kube::config::ExecConfig,
    windows: bool,
) -> impl DoubleEndedIterator<Item = (Cow<'_, str>, &str)> {
    exec.env.iter().flatten().filter_map(move |entry| {
        let name = entry.get("name")?.as_str();
        // Fold every Windows alias before insertion, while file order is known.
        let name = if windows {
            Cow::Owned(name.to_ascii_uppercase())
        } else {
            Cow::Borrowed(name)
        };
        Some((name, entry.get("value")?.as_str()))
    })
}

pub(crate) fn exec_path(exec: &kube::config::ExecConfig) -> Option<&str> {
    exec_vars(exec, cfg!(windows))
        .rev()
        .find_map(|(name, value)| (name == "PATH").then_some(value))
}

pub(crate) fn user_path() -> String {
    let user = crate::shell::get_user_path();
    if user.is_empty() {
        std::env::var("PATH").unwrap_or_default()
    } else {
        user.to_owned()
    }
}

pub(crate) fn prepend_dir(dir: &std::path::Path, base: &str) -> String {
    let mut path = dir.to_string_lossy().into_owned();
    if !base.is_empty() {
        path.push(PathResolver::separator());
        path.push_str(base);
    }
    path
}

pub(crate) fn launcher_path(launcher: Option<&std::path::Path>, user: String) -> String {
    match launcher.and_then(std::path::Path::parent) {
        Some(dir) if !dir.as_os_str().is_empty() => prepend_dir(dir, &user),
        _ => user,
    }
}

#[derive(Clone, Copy)]
pub(crate) enum PluginSearch<'a> {
    Explicit(&'a str),
    Inherited(Option<&'a str>),
}

impl<'a> PluginSearch<'a> {
    pub(crate) fn for_exec(exec: &'a kube::config::ExecConfig, launcher: Option<&'a str>) -> Self {
        match exec_path(exec) {
            Some(path) => Self::Explicit(path),
            None => Self::Inherited(launcher),
        }
    }

    pub(crate) fn directories(self) -> Vec<std::path::PathBuf> {
        let path = match self {
            Self::Explicit(path) => Cow::Borrowed(path),
            Self::Inherited(launcher) => Cow::Owned(launcher_path(
                launcher.map(std::path::Path::new),
                user_path(),
            )),
        };
        std::env::split_paths(path.as_ref())
            .filter(|dir| !dir.as_os_str().is_empty())
            .collect()
    }

    pub(crate) fn locate(self, name: &str) -> Option<String> {
        locate(name, &self.directories())
    }
}

/// Refuse an exec command whose kubectl plugin is not installed.
///
/// kubectl answers a missing plugin with `unknown command "oidc-login"
/// for "kubectl"`, and a terminal shows that verbatim. The text names
/// neither the file kubectl wanted — the underscore spelling is not
/// guessable — nor where it looked, so the reader learns that something
/// is wrong and nothing about what.
///
/// Ok for everything else, including plugins that are present and
/// commands that are not kubectl at all.
pub(crate) fn ensure_kubectl_plugin_present(
    command: &str,
    args: &[String],
    path: PluginSearch<'_>,
) -> Result<()> {
    // The context name is not known at this depth — the auth flow already
    // names the cluster in its own surroundings, and what was missing from
    // kubectl's message is the file and the search path, both of which the
    // finding carries.
    match crate::diagnostics::findings::missing_plugin_at_path("this context", command, args, path)
    {
        None => Ok(()),
        Some(finding) => Err(crate::error::Error::Plugin(
            crate::error::PluginError::NotFound(format!("{}: {}", finding.title, finding.detail)),
        )),
    }
}

/// Look up several binaries in one call.
///
/// Batched because the caller is a list: thirty contexts naming six
/// distinct plugins should be one round trip, not six.
#[tauri::command]
pub async fn locate_binaries(names: Vec<String>) -> Result<Vec<BinaryLocation>> {
    let search_dirs = search_directories();

    Ok(names
        .into_iter()
        .map(|name| BinaryLocation {
            path: locate(&name, &search_dirs),
            name,
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(list: &[&str]) -> Vec<String> {
        list.iter().map(std::string::ToString::to_string).collect()
    }

    /// An executable suffix has to match as a whole; unrelated wrappers
    /// must not be sent to a different provider or receive its arguments.
    #[test]
    fn a_direct_plugin_has_one_platform_specific_identity() {
        for (name, program) in [
            ("KuBeLoGiN.ExE", ExecProgram::Kubelogin),
            ("kubectl-oidc_login.EXE", ExecProgram::OidcLogin),
            ("KUBELOGIN.CmD", ExecProgram::Kubelogin),
            ("GKE-GCLOUD-AUTH-PLUGIN.exe", ExecProgram::GkePlugin),
            ("GCloud.CMD", ExecProgram::Gcloud),
            ("AZURE-Kubelogin.exe", ExecProgram::AzureKubelogin),
            ("Az.CmD", ExecProgram::Az),
            ("AWS.EXE", ExecProgram::Aws),
        ] {
            assert_eq!(ExecProgram::named_on(name, true), Some(program), "{name}");
            assert_eq!(ExecProgram::named_on(name, false), None, "{name}");
        }
        for name in [
            "kubelogin.bak",
            "kubelogin.exe.cmd",
            "./kubelogin",
            r"C:\bin\Kubelogin.EXE",
        ] {
            assert_eq!(ExecProgram::named_on(name, true), None, "{name}");
            assert_eq!(ExecProgram::named_on(name, false), None, "{name}");
        }
        assert_eq!(ExecProgram::named_on("kubectl.cmd", false), None);
        assert_eq!(
            ExecProgram::named_on("kubectl.CMD", true),
            Some(ExecProgram::Kubectl)
        );
    }

    /// Windows resolves these names to the same launcher. Different case
    /// must not bypass the selected file or the check for its subcommand.
    #[test]
    fn a_kubectl_name_ignores_case_on_windows() {
        for name in ["Kubectl", "kubectl.EXE", "KuBeCtL.eXe"] {
            assert!(bare_kubectl_on(name, true), "{name}");
            assert_eq!(
                kubectl_plugin_binary(name, &args(&["oidc-login"])),
                cfg!(windows).then(|| "kubectl-oidc_login".into()),
            );
        }
    }

    /// A differently cased Unix executable can be a different program.
    #[test]
    fn a_kubectl_name_keeps_unix_case_distinct() {
        for name in ["kubectl", "kubectl.exe"] {
            assert!(bare_kubectl_on(name, false));
            assert!(bare_kubectl_on(name, true));
        }
        for name in ["Kubectl", "kubectl.EXE", "KuBeCtL.eXe"] {
            assert!(!bare_kubectl_on(name, false), "{name}");
        }
    }

    /// An explicit launcher belongs to the kubeconfig on every platform.
    #[test]
    fn a_kubectl_name_never_matches_a_path_or_a_different_tool() {
        for name in [
            "/bin/kubectl",
            "./kubectl",
            r"C:\bin\Kubectl.EXE",
            "kubectl-oidc_login",
            "kubectl.exe.bak",
        ] {
            assert!(!bare_kubectl_on(name, false), "{name}");
            assert!(!bare_kubectl_on(name, true), "{name}");
        }
    }

    #[test]
    fn a_kubectl_subcommand_names_the_plugin_file_kubectl_would_open() {
        // The dash-to-underscore swap is the whole rule, and the reason a
        // reader searching for "kubectl-oidc-login" finds nothing.
        assert_eq!(
            kubectl_plugin_binary("kubectl", &args(&["oidc-login", "get-token"])),
            Some("kubectl-oidc_login".to_string())
        );
    }

    #[test]
    fn an_absolute_kubectl_is_still_kubectl() {
        assert_eq!(
            kubectl_plugin_binary("/opt/homebrew/bin/kubectl", &args(&["oidc-login"])),
            Some("kubectl-oidc_login".to_string())
        );
    }

    #[test]
    fn flags_are_not_subcommands() {
        // `kubectl --help` asks kubectl itself, not a plugin. Treating the
        // first argument as a subcommand regardless would refuse to run a
        // command that is perfectly present.
        assert_eq!(kubectl_plugin_binary("kubectl", &args(&["--help"])), None);
        assert_eq!(
            kubectl_plugin_binary("kubectl", &args(&["--context=x", "oidc-login"])),
            Some("kubectl-oidc_login".to_string())
        );
    }

    #[test]
    fn anything_that_is_not_kubectl_has_no_plugin_to_miss() {
        // kubelogin and the cloud CLIs are whole binaries, not plugins;
        // checking for `kubelogin-get_token` would invent a missing file.
        assert_eq!(
            kubectl_plugin_binary("kubelogin", &args(&["get-token"])),
            None
        );
        assert_eq!(
            kubectl_plugin_binary("aws", &args(&["eks", "get-token"])),
            None
        );
        assert_eq!(kubectl_plugin_binary("kubectl", &[]), None);
    }

    #[test]
    fn a_command_with_no_plugin_to_miss_is_allowed_through() {
        // Nothing here may refuse a command that would have run. kubelogin
        // is a whole binary, and an absent one is the spawn's problem to
        // report, not this check's to guess at.
        assert!(ensure_kubectl_plugin_present(
            "kubelogin",
            &args(&["get-token"]),
            PluginSearch::Inherited(None)
        )
        .is_ok());
        assert!(ensure_kubectl_plugin_present(
            "kubectl",
            &args(&["--help"]),
            PluginSearch::Inherited(None)
        )
        .is_ok());
    }

    #[test]
    fn a_missing_plugin_is_named_along_with_where_it_was_sought() {
        let err = ensure_kubectl_plugin_present(
            "kubectl",
            &args(&["surely-no-such-credential-plugin", "get-token"]),
            PluginSearch::Inherited(None),
        )
        .expect_err("a plugin nobody has installed should be refused");

        let text = err.to_string();
        // The underscore spelling is the part a reader cannot guess, so it
        // has to appear verbatim; the searched directories are what turns
        // "not found" into something actionable.
        assert!(
            text.contains("kubectl-surely_no_such_credential_plugin"),
            "should name the file kubectl would open, got: {text}"
        );
        assert!(
            text.contains("Searched:"),
            "should say where it looked, got: {text}"
        );
    }

    #[cfg(unix)]
    #[test]
    fn a_name_is_found_only_where_it_is_executable() {
        use std::os::unix::fs::PermissionsExt;

        let dir = tempfile::tempdir().expect("tempdir");
        let runnable = dir.path().join("kubelogin");
        std::fs::write(&runnable, b"#!/bin/sh\n").unwrap();
        std::fs::set_permissions(&runnable, std::fs::Permissions::from_mode(0o755)).unwrap();

        let inert = dir.path().join("notes");
        std::fs::write(&inert, b"not a program").unwrap();

        let dirs = vec![dir.path().to_path_buf()];
        assert!(locate("kubelogin", &dirs).is_some());
        assert_eq!(locate("notes", &dirs), None, "a plain file is not a tool");
        assert_eq!(locate("absent", &dirs), None);
    }

    /// kubectl looks up the subcommand in its own environment. A plugin
    /// installed only in the selected directory must pass the same check.
    #[test]
    fn an_exec_path_can_be_the_only_place_a_kubectl_plugin_is_installed() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("kubectl-rubick_path_fixture");
        std::fs::write(&file, b"fixture").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o700)).unwrap();
        }
        let check = |path| {
            ensure_kubectl_plugin_present(
                "kubectl",
                &args(&["rubick-path-fixture"]),
                PluginSearch::Explicit(path),
            )
        };
        assert!(check(dir.path().to_str().unwrap()).is_ok());
        let missing = check("").unwrap_err().to_string();
        assert!(missing.contains("kubectl-rubick_path_fixture") && missing.contains("PATH"));
    }

    /// An exec block may name an absolute path, and PATH has nothing to
    /// say about it — searching for its basename instead would report a
    /// different binary as the one that will run.
    #[test]
    fn a_path_is_taken_literally_rather_than_searched() {
        let dir = tempfile::tempdir().expect("tempdir");
        let elsewhere = dir.path().join("kubelogin");
        std::fs::write(&elsewhere, b"x").unwrap();

        assert_eq!(
            locate("/nowhere/at/all/kubelogin", &[dir.path().to_path_buf()]),
            None
        );
    }
}
