//! Files inside a running container, read and never written.
//!
//! Every level of the tree is one `exec`, without a TTY, with stdout and
//! stderr kept apart and the exit status read: `exit 127` is "the tool is
//! not in this image", which must never be drawn as an empty directory.
//! The listing goes down a ladder — GNU `find`, then a `sh` loop over
//! busybox `stat`, then nothing — and the reader is told which rung
//! answered, or that none did and a debug container would.

pub mod parse;

use std::path::Path;

use k8s_openapi::api::core::v1::Pod;
use k8s_openapi::apimachinery::pkg::apis::meta::v1::Status;
use kube::api::{Api, AttachParams};
use kube::Client;
use serde::{Deserialize, Serialize};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};

use crate::error::{Error, Result};
pub use parse::{FileEntry, FileKind};

/// A preview stops here; a text file longer than this is a download.
///
/// Half the IPC budget, not all of it: the whole preview comes back in one
/// command reply, and at exactly `maxMessageBytes` a reply carrying any
/// envelope at all is over it. See `src/contracts/ipc-budget.json`.
pub const PREVIEW_MAX_BYTES: usize = 512 * 1024;
/// The cap a download is cut off at — counted as the bytes arrive, into a
/// scratch file beside the destination, so nothing over it is ever renamed
/// onto the reader's own file. Wide, because the exec channel is the only
/// slow part and the frontend asks before starting anything that large.
pub const DOWNLOAD_MAX_BYTES: u64 = 2 * 1024 * 1024 * 1024;
/// Rows per event on the way to the frontend.
pub const BATCH_ROWS: usize = 500;
/// The most rows one listing hands over. Nothing capped this: `list_dir`
/// streamed every line the tool printed, and the frontend accumulated,
/// filtered and sorted all of it on the main thread. A directory past this
/// is answered as `partial`, never as though it were the whole of it.
pub const MAX_ENTRIES: usize = 20_000;

/// How long a download may go without a byte before it is given up on.
///
/// Not a bound on the whole read — 100 MiB over a slow link is a legitimate
/// several minutes — but on silence. `cat` on a FIFO, a character device or
/// a symlink into `/proc/self/fd` never reaches EOF, and with no bound the
/// loop never ended: the command's future never resolved, the exec session
/// stayed open on the apiserver, and the scratch file stayed in the folder
/// the reader had picked. Stock `nginx:alpine` ships such a file.
pub const DOWNLOAD_IDLE: std::time::Duration = std::time::Duration::from_secs(30);

/// Reading through an ephemeral debug container: its name, and where the
/// target container's root shows up in it.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Via {
    pub container: String,
    /// `/proc/1/root` with a shared process namespace.
    pub root: String,
}

/// Which rung of the ladder answered.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ListedWith {
    GnuFind,
    BusyboxStat,
}

/// Why a listing ended without an answer.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ListingFailure {
    /// Neither rung's tools are in the container.
    NoTools,
    /// Our own script's exit 2: the path is not a directory it can open.
    Unopenable,
    /// The cluster refused the exec.
    Refused,
    /// No running container to exec into: the API answered 400 or 404.
    NotRunning,
    Failed,
}

/// How an exec ended, read from the status channel and not guessed.
#[derive(Debug, Clone, Default)]
pub struct Exit {
    pub code: Option<i32>,
    /// The runtime could not start the command at all: not on `PATH`.
    pub missing_binary: bool,
    pub message: Option<String>,
}

impl Exit {
    /// True on `exit 127` from a shell and on the runtime's own refusal.
    #[must_use]
    pub fn tool_missing(&self) -> bool {
        self.missing_binary || self.code == Some(127)
    }

    #[must_use]
    pub fn ok(&self) -> bool {
        self.code == Some(0)
    }
}

/// The exit an API `Status` describes.
#[must_use]
pub fn exit_of(status: Option<Status>) -> Exit {
    let Some(status) = status else {
        return Exit {
            code: None,
            missing_binary: false,
            message: None,
        };
    };
    if status.status.as_deref() == Some("Success") {
        return Exit {
            code: Some(0),
            missing_binary: false,
            message: None,
        };
    }
    let code = status
        .details
        .as_ref()
        .and_then(|d| d.causes.as_ref())
        .and_then(|causes| {
            causes
                .iter()
                .find(|c| c.reason.as_deref() == Some("ExitCode"))
                .and_then(|c| c.message.as_deref())
                .and_then(|m| m.trim().parse::<i32>().ok())
        });
    let message = status.message.clone();
    let text = message.clone().unwrap_or_default().to_lowercase();
    let missing_binary = text.contains("executable file not found")
        || text.contains("no such file or directory")
        || text.contains("command not found");
    Exit {
        code,
        missing_binary,
        message,
    }
}

pub struct Captured {
    pub stdout: Vec<u8>,
    pub stderr: String,
    pub exit: Exit,
}

fn attach_params(container: &str) -> AttachParams {
    AttachParams::default()
        .stdin(false)
        .stdout(true)
        .stderr(true)
        .tty(false)
        .container(container)
}

/// Run one command to completion and keep everything it said.
pub async fn exec_capture(
    client: Client,
    namespace: &str,
    pod: &str,
    container: &str,
    command: &[String],
) -> Result<Captured> {
    let api: Api<Pod> = Api::namespaced(client, namespace);
    let mut attached = api.exec(pod, command, &attach_params(container)).await?;
    let mut stdout = attached
        .stdout()
        .ok_or_else(|| Error::Internal("exec opened without a stdout channel".to_string()))?;
    let mut stderr = attached
        .stderr()
        .ok_or_else(|| Error::Internal("exec opened without a stderr channel".to_string()))?;
    let status = attached.take_status();

    let mut out = Vec::new();
    let mut err = Vec::new();
    let (a, b) = tokio::join!(stdout.read_to_end(&mut out), stderr.read_to_end(&mut err));
    a.map_err(|e| Error::Internal(format!("exec stdout: {e}")))?;
    b.map_err(|e| Error::Internal(format!("exec stderr: {e}")))?;
    let exit = exit_of(match status {
        Some(future) => future.await,
        None => None,
    });
    Ok(Captured {
        stdout: out,
        stderr: String::from_utf8_lossy(&err).into_owned(),
        exit,
    })
}

/// Where a command handed to [`reading`] wants the path.
const AT: &str = "{}";

/// Walks the path `$2` inside the root `$1` a component at a time, then runs
/// the rest of its arguments with [`AT`] replaced by where the walk ended.
///
/// The kernel resolves a symlink's absolute target against the root of the
/// process asking, which through a debug container is the debug container's
/// own: read as written, `/var/run -> /run` listed the debug image's `/run`
/// under the target's name, and `/etc/localtime` previewed busybox's.
const WITHIN_ROOT: &str = r#"root="$1"; rest="$2"; shift 2; at=""; hops=0
while [ -n "$rest" ]; do
  rest="${rest#/}"; part="${rest%%/*}"
  case "$rest" in */*) rest="${rest#*/}";; *) rest="";; esac
  case "$part" in
    ''|.) continue;;
    ..) at="${at%/*}"; continue;;
  esac
  if [ -L "$root$at/$part" ]; then
    hops=$((hops + 1))
    [ "$hops" -le 40 ] || { echo "$at/$part: Too many levels of symbolic links" >&2; exit 1; }
    to="$(readlink "$root$at/$part")" || exit
    case "$to" in /*) at="";; esac
    rest="$to/$rest"
  else
    at="$at/$part"
  fi
done
for arg do
  shift
  [ "$arg" = "{}" ] && arg="$root${at:-/}"
  set -- "$@" "$arg"
done
exec "$@""#;

/// `command` with `path` where it says [`AT`]; through a debug container,
/// run behind [`WITHIN_ROOT`] in the target's root.
fn reading(path: &str, via: Option<&Via>, command: &[&str]) -> Vec<String> {
    let Some(via) = via else {
        let placed = |arg: &&str| if *arg == AT { path } else { arg }.to_string();
        return command.iter().map(placed).collect();
    };
    let root = via.root.trim_end_matches('/');
    let walk = ["sh", "-c", WITHIN_ROOT, "sh", root, path];
    walk.iter()
        .chain(command)
        .map(ToString::to_string)
        .collect()
}

/// The container the exec goes to.
#[must_use]
pub fn effective_container<'a>(container: &'a str, via: Option<&'a Via>) -> &'a str {
    via.map_or(container, |v| v.container.as_str())
}

/// GNU find, every entry one level down, tab-separated, one line each.
/// `-H`: started on a symlink, find prints nothing below it and exits 0.
#[must_use]
pub fn gnu_find_command(path: &str, via: Option<&Via>) -> Vec<String> {
    let level = ["-mindepth", "1", "-maxdepth", "1"];
    let [min, one, max, _] = level;
    let find = ["find", "-H", AT, min, one, max, one, "-printf"];
    reading(path, via, &[find.as_slice(), &[parse::GNU_FORMAT]].concat())
}

/// A shell loop over busybox `stat`, for images without GNU find.
fn busybox_stat_command(path: &str, via: Option<&Via>) -> Vec<String> {
    reading(path, via, &["sh", "-c", parse::BUSYBOX_SCRIPT, "sh", AT])
}

fn preview_command(path: &str, via: Option<&Via>) -> Vec<String> {
    let cap = (PREVIEW_MAX_BYTES + 1).to_string();
    reading(path, via, &["head", "-c", &cap, AT])
}

fn download_command(path: &str, via: Option<&Via>) -> Vec<String> {
    reading(path, via, &["cat", AT])
}

/// One directory in one container, reached directly or through a debug container.
#[derive(Debug, Clone)]
pub struct Target<'a> {
    pub namespace: &'a str,
    pub pod: &'a str,
    pub container: &'a str,
    pub via: Option<&'a Via>,
    pub path: &'a str,
}

/// What a listing attempt came to.
pub enum Listing {
    Listed {
        with: ListedWith,
        entries: usize,
        /// The listing did not run to the end — cut short by the reader or by
        /// `MAX_ENTRIES`. `entries` is then what was seen, never the total.
        partial: bool,
        /// Lines the parser could not read. Dropped silently, they made
        /// `entries` assert a completeness nothing had established.
        unreadable: usize,
    },
    /// Neither rung exists in this image.
    NoTools { tried: Vec<String> },
    /// The busybox rung's own `exit 2`, which it reaches only at its two
    /// guards: the path is not a directory, or this container may not open
    /// it. Its own outcome because the code is a contract we wrote, so the
    /// reader can be told what it means instead of "the listing did not
    /// finish: 2" over the apiserver's boilerplate.
    Unopenable,
    /// The tool ran and refused: no such directory, permission, …
    Failed { exit: Exit, stderr: String },
}

/// One line off the tool's stdout, or the fact that one could not be read.
///
/// The pump used to answer both with a `String` and drop the second case, so
/// a filename that is not valid UTF-8 — legal on any Linux filesystem, and
/// written verbatim by `find -printf %f` — left a listing that said it was
/// whole with a row missing from it.
enum Pumped {
    Line(String),
    Undecodable,
}

/// Whether a non-zero exit is the busybox rung's own guard rather than the
/// tool's. Only that rung writes `exit 2`, and only with nothing on stderr —
/// anything the tool said itself is a better answer than our sentence.
#[must_use]
fn unopenable(with: ListedWith, code: Option<i32>, stderr: &str) -> bool {
    with == ListedWith::BusyboxStat && code == Some(2) && stderr.trim().is_empty()
}

/// List one directory, handing entries out in batches as they arrive.
///
/// The ladder is walked here: a rung whose binary is missing is not a
/// failure of the directory, so the next rung is tried; anything else the
/// tool said is the answer.
pub async fn list_dir(
    client: Client,
    at: Target<'_>,
    mut emit: impl FnMut(Vec<FileEntry>),
    cancel: &tokio_util::sync::CancellationToken,
) -> Result<Listing> {
    let Target {
        namespace,
        pod,
        container,
        via,
        path,
    } = at;
    let exec_in = effective_container(container, via);
    let api: Api<Pod> = Api::namespaced(client, namespace);
    let mut tried = Vec::new();

    for (with, tool, command) in [
        (ListedWith::GnuFind, "find", gnu_find_command(path, via)),
        (
            ListedWith::BusyboxStat,
            "sh",
            busybox_stat_command(path, via),
        ),
    ] {
        tried.push(tool.to_string());
        let mut attached = api.exec(pod, &command, &attach_params(exec_in)).await?;
        let stdout = attached
            .stdout()
            .ok_or_else(|| Error::Internal("exec opened without a stdout channel".to_string()))?;
        let mut stderr = attached
            .stderr()
            .ok_or_else(|| Error::Internal("exec opened without a stderr channel".to_string()))?;
        let status = attached.take_status();

        // Both streams are read by one task, together, the way `exec_capture`
        // does: the multiplexer writes them through small buffers and stalls
        // on whichever nobody is draining. Lines come out through a channel.
        let (line_tx, mut line_rx) = tokio::sync::mpsc::channel::<Pumped>(BATCH_ROWS);
        let reader = tokio::spawn(async move {
            let mut lines = BufReader::new(stdout).lines();
            let pump = async {
                // A filename that is not valid UTF-8 makes `next_line`
                // return InvalidData. Stopping there ended the listing at
                // that entry and reported what had arrived as the whole
                // directory; skipping it keeps reading the rest — but
                // skipping it *silently* was the same lie one step later,
                // so the skip is sent on and counted like any other row
                // nobody could read.
                loop {
                    let pumped = match lines.next_line().await {
                        Ok(Some(line)) => Pumped::Line(line),
                        Err(error) if error.kind() == std::io::ErrorKind::InvalidData => {
                            Pumped::Undecodable
                        }
                        // End of stream, or the stream itself failing — and
                        // reading on past the latter would spin. Either way
                        // the exit status is what decides what happened.
                        Ok(None) | Err(_) => break,
                    };
                    if line_tx.send(pumped).await.is_err() {
                        break;
                    }
                }
            };
            let mut err = Vec::new();
            let drain = async {
                let _ = stderr.read_to_end(&mut err).await;
            };
            tokio::join!(pump, drain);
            err
        });

        let mut batch = Vec::new();
        let mut total = 0usize;
        let mut unreadable = 0usize;
        let mut capped = false;
        let mut ticker = tokio::time::interval(std::time::Duration::from_millis(100));
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        let mut cancelled = false;
        loop {
            tokio::select! {
                biased;
                () = cancel.cancelled() => {
                    cancelled = true;
                    attached.abort();
                    reader.abort();
                    break;
                }
                _ = ticker.tick() => {
                    if !batch.is_empty() {
                        emit(std::mem::take(&mut batch));
                    }
                }
                next = line_rx.recv() => {
                    match next {
                        // A name the stream could not decode. There is no
                        // row to draw and no name to draw it under; what is
                        // left is that one is missing, which is what the
                        // tab is told.
                        Some(Pumped::Undecodable) => {
                            unreadable += 1;
                        }
                        Some(Pumped::Line(line)) => {
                            let parsed = match with {
                                ListedWith::GnuFind => parse::gnu_find_line(&line),
                                ListedWith::BusyboxStat => parse::busybox_stat_line(&line),
                            };
                            if let Some(entry) = parsed {
                                total += 1;
                                batch.push(entry);
                                if batch.len() >= BATCH_ROWS {
                                    emit(std::mem::take(&mut batch));
                                }
                                if total >= MAX_ENTRIES {
                                    capped = true;
                                    attached.abort();
                                    reader.abort();
                                    break;
                                }
                            } else {
                                // Counted, not shrugged off: a line nobody
                                // could read is a row missing from the answer.
                                unreadable += 1;
                            }
                        }
                        None => break,
                    }
                }
            }
        }
        if cancelled {
            // The rows already parsed are the reader's answer to a listing
            // they cut short; dropping the tail batch threw away up to
            // BATCH_ROWS of them.
            if !batch.is_empty() {
                emit(batch);
            }
            return Ok(Listing::Listed {
                with,
                entries: total,
                partial: true,
                unreadable,
            });
        }
        if !batch.is_empty() {
            emit(batch);
        }
        let err = reader.await.unwrap_or_default();
        let stderr_text = String::from_utf8_lossy(&err).into_owned();
        let ended = exit_of(match status {
            Some(future) => future.await,
            None => None,
        });
        if ended.ok() || capped {
            return Ok(Listing::Listed {
                with,
                entries: total,
                partial: capped,
                unreadable,
            });
        }
        // GNU find in name only: busybox find rejects `-printf` and says so
        // on stderr with exit 1, which is the next rung's cue, not a failure.
        let rejected_flag = stderr_text.contains("unrecognized")
            || stderr_text.contains("bad arg")
            || stderr_text.contains("printf");
        if ended.tool_missing() || (with == ListedWith::GnuFind && rejected_flag && total == 0) {
            continue;
        }
        if unopenable(with, ended.code, &stderr_text) {
            return Ok(Listing::Unopenable);
        }
        return Ok(Listing::Failed {
            exit: ended,
            stderr: stderr_text,
        });
    }
    Ok(Listing::NoTools { tried })
}

/// What a preview holds.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FilePreview {
    /// Bytes actually read, capped at `PREVIEW_MAX_BYTES`.
    pub bytes_read: usize,
    /// The file goes on past what was read.
    pub truncated: bool,
    pub binary: bool,
    /// Share of the first 4 KiB that is not text, 0..1.
    pub non_text_share: f32,
    /// The bytes were not valid UTF-8 and the text below is a repair, with
    /// every bad byte replaced by U+FFFD. Without this the reader is shown
    /// a file that differs from the one on disk and told it is the file.
    pub lossy: bool,
    /// The text, when it is text.
    pub text: Option<String>,
}

/// The bytes as text, and whether that cost anything.
///
/// `from_utf8_lossy` alone cannot tell a file with bad bytes in it from a
/// clean file whose last character the cap cut in half — both come back with
/// a U+FFFD in them. The half character is an artefact of our own reading, so
/// it is dropped; anything else is a real difference between what is on disk
/// and what the reader is looking at, and is reported.
#[must_use]
pub fn decode_text(bytes: &[u8], truncated: bool) -> (String, bool) {
    match std::str::from_utf8(bytes) {
        Ok(text) => (text.to_string(), false),
        Err(error) => {
            let good = error.valid_up_to();
            // `error_len() == None` means the input simply stops mid-character.
            let only_the_cut = truncated && error.error_len().is_none();
            if only_the_cut {
                // Valid by construction: `valid_up_to` is a boundary.
                (String::from_utf8_lossy(&bytes[..good]).into_owned(), false)
            } else {
                (String::from_utf8_lossy(bytes).into_owned(), true)
            }
        }
    }
}

/// Non-text bytes in a sample: NUL, or control bytes that are not whitespace.
#[must_use]
pub fn non_text_share(sample: &[u8]) -> f32 {
    if sample.is_empty() {
        return 0.0;
    }
    let bad = sample
        .iter()
        .filter(|b| **b == 0 || (**b < 0x20 && !matches!(**b, b'\t' | b'\n' | b'\r' | 0x0c)))
        .count();
    bad as f32 / sample.len() as f32
}

#[must_use]
pub fn looks_binary(sample: &[u8]) -> bool {
    sample.contains(&0) || non_text_share(sample) > 0.3
}

/// The directory a process started in this container begins in: the spec's
/// `workingDir`, else the image's `WORKDIR`. `None` with no shell to ask.
pub async fn working_dir(
    client: Client,
    namespace: &str,
    pod: &str,
    container: &str,
) -> Result<Option<String>> {
    let command = ["sh", "-c", "pwd"].map(String::from);
    let captured = exec_capture(client, namespace, pod, container, &command).await?;
    Ok(working_dir_of(&captured))
}

fn working_dir_of(captured: &Captured) -> Option<String> {
    if !captured.exit.ok() {
        return None;
    }
    let said = std::str::from_utf8(&captured.stdout).ok()?;
    let path = said.strip_suffix('\n').unwrap_or(said);
    (path.starts_with('/') && !path.contains('\n')).then(|| path.to_string())
}

/// The first megabyte, and whether there is more.
pub async fn read_preview(
    client: Client,
    namespace: &str,
    pod: &str,
    container: &str,
    via: Option<&Via>,
    path: &str,
) -> Result<std::result::Result<FilePreview, Exit>> {
    let command = preview_command(path, via);
    let captured = exec_capture(
        client,
        namespace,
        pod,
        effective_container(container, via),
        &command,
    )
    .await?;
    if !captured.exit.ok() {
        let mut exit = captured.exit;
        // The tool's own words win. The apiserver sets `Status.message` on
        // every non-zero exit ("command terminated with exit code 1"), so
        // `is_none()` was never true and the container's actual reason —
        // "Permission denied", "No such file or directory" — was thrown
        // away, leaving a refusal indistinguishable from any other failure.
        let said = captured.stderr.trim();
        if !said.is_empty() {
            exit.message = Some(said.to_string());
        }
        return Ok(Err(exit));
    }
    let mut bytes = captured.stdout;
    let truncated = bytes.len() > PREVIEW_MAX_BYTES;
    bytes.truncate(PREVIEW_MAX_BYTES);
    let sample = &bytes[..bytes.len().min(4096)];
    let share = non_text_share(sample);
    let binary = looks_binary(sample);
    let (text, lossy) = if binary {
        (None, false)
    } else {
        let (decoded, lossy) = decode_text(&bytes, truncated);
        (Some(decoded), lossy)
    };
    Ok(Ok(FilePreview {
        bytes_read: bytes.len(),
        truncated,
        binary,
        non_text_share: share,
        lossy,
        text,
    }))
}

// The owner-only file and its cleanup guard live on the destination filesystem.
async fn open_download(destination: &Path) -> Result<(tempfile::TempPath, tokio::fs::File)> {
    let dir = destination
        .parent()
        .unwrap_or_else(|| Path::new("."))
        .to_owned();
    let temp = tokio::task::spawn_blocking(move || tempfile::NamedTempFile::new_in(dir))
        .await
        .map_err(std::io::Error::other)??;
    let (file, path) = temp.into_parts();
    Ok((path, tokio::fs::File::from_std(file)))
}

async fn save_download(scratch: tempfile::TempPath, destination: &Path) -> Result<()> {
    let destination = destination.to_owned();
    tokio::task::spawn_blocking(move || scratch.persist(destination).map_err(|e| e.error))
        .await
        .map_err(std::io::Error::other)??;
    Ok(())
}

/// Copy one file out, byte for byte, refusing past the cap.
pub async fn download(
    client: Client,
    namespace: &str,
    pod: &str,
    container: &str,
    via: Option<&Via>,
    path: &str,
    destination: &Path,
) -> Result<std::result::Result<u64, Exit>> {
    let api: Api<Pod> = Api::namespaced(client, namespace);
    let command = download_command(path, via);
    let mut attached = api
        .exec(
            pod,
            &command,
            &attach_params(effective_container(container, via)),
        )
        .await?;
    let mut stdout = attached
        .stdout()
        .ok_or_else(|| Error::Internal("exec opened without a stdout channel".to_string()))?;
    let mut stderr = attached
        .stderr()
        .ok_or_else(|| Error::Internal("exec opened without a stderr channel".to_string()))?;
    let status = attached.take_status();

    // Declared before the handle, so the handle is dropped first and the
    // unlink is of a closed file — which is the only kind Windows removes.
    let (scratch, mut file) = open_download(destination).await?;
    let mut written = 0u64;
    let mut buf = vec![0u8; 64 * 1024];
    loop {
        let Ok(read) = tokio::time::timeout(DOWNLOAD_IDLE, stdout.read(&mut buf)).await else {
            attached.abort();
            return Err(Error::Internal(format!(
                "nothing arrived for {}s; the file may be a pipe or a device rather than \
                 something with an end",
                DOWNLOAD_IDLE.as_secs()
            )));
        };
        let n = read.map_err(|e| Error::Internal(format!("exec stdout: {e}")))?;
        if n == 0 {
            break;
        }
        written += n as u64;
        if written > DOWNLOAD_MAX_BYTES {
            attached.abort();
            return Err(Error::InvalidInput(format!(
                "the file is over {} MiB; downloads that large are refused",
                DOWNLOAD_MAX_BYTES / (1024 * 1024)
            )));
        }
        file.write_all(&buf[..n]).await?;
    }
    file.flush().await?;
    let mut err = Vec::new();
    let _ = stderr.read_to_end(&mut err).await;
    let exit = exit_of(match status {
        Some(future) => future.await,
        None => None,
    });
    if !exit.ok() {
        let mut exit = exit;
        let said = String::from_utf8_lossy(&err);
        let said = said.trim();
        if !said.is_empty() {
            exit.message = Some(said.to_string());
        }
        return Ok(Err(exit));
    }
    // Only now, on a confirmed exit 0, does the reader's file change.
    drop(file);
    save_download(scratch, destination).await?;
    Ok(Ok(written))
}

#[cfg(test)]
mod tests {
    use super::*;
    use k8s_openapi::apimachinery::pkg::apis::meta::v1::{StatusCause, StatusDetails};

    /// If replacement fails the directory must not retain a second copy of the download.
    #[tokio::test]
    async fn a_failed_download_rename_removes_the_partial_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("already-a-directory");
        std::fs::create_dir(&path).unwrap();
        let (scratch, mut file) = open_download(&path).await.unwrap();
        file.write_all(b"only a fixture").await.unwrap();
        file.flush().await.unwrap();
        drop(file);
        assert!(save_download(scratch, &path).await.is_err());
        assert!(path.is_dir());
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    /// The path chosen for a private download may already be owner-only.
    #[cfg(unix)]
    #[tokio::test]
    async fn a_download_stays_private_before_and_after_replacing_the_destination() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("file");
        std::fs::write(&path, b"before").unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600)).unwrap();
        let (scratch, mut file) = open_download(&path).await.unwrap();
        let before = file.metadata().await.unwrap().permissions().mode() & 0o777;
        file.write_all(b"after").await.unwrap();
        file.flush().await.unwrap();
        drop(file);
        save_download(scratch, &path).await.unwrap();
        let after = std::fs::metadata(&path).unwrap().permissions().mode() & 0o777;
        assert_eq!(std::fs::read(&path).unwrap(), b"after");
        assert_eq!((before, after), (0o600, 0o600));
    }

    fn failure(reason: &str, message: &str, code: Option<&str>) -> Status {
        Status {
            status: Some("Failure".into()),
            reason: Some(reason.into()),
            message: Some(message.into()),
            details: code.map(|c| StatusDetails {
                causes: Some(vec![StatusCause {
                    reason: Some("ExitCode".into()),
                    message: Some(c.into()),
                    field: None,
                }]),
                ..Default::default()
            }),
            ..Default::default()
        }
    }

    fn said(stdout: &str, code: Option<i32>) -> Captured {
        Captured {
            stdout: stdout.as_bytes().to_vec(),
            stderr: String::new(),
            exit: Exit {
                code,
                missing_binary: false,
                message: None,
            },
        }
    }

    /// The Files tab opens where this answer points; a path made of a
    /// failed shell's output would open somewhere nobody chose.
    #[test]
    fn a_working_directory_is_one_absolute_line_from_a_shell_that_exited_0() {
        assert_eq!(
            working_dir_of(&said("/app\n", Some(0))).as_deref(),
            Some("/app")
        );
        assert_eq!(working_dir_of(&said("/app\n", Some(127))), None);
        assert_eq!(working_dir_of(&said("app\n", Some(0))), None);
        assert_eq!(working_dir_of(&said("/a\n/b\n", Some(0))), None);
        assert_eq!(working_dir_of(&said("", Some(0))), None);
    }

    /// A missing tool answered as "empty directory" is the one lie this
    /// feature exists to not tell.
    #[test]
    fn a_missing_binary_is_never_a_success() {
        let runtime = exit_of(Some(failure(
            "InternalError",
            "OCI runtime exec failed: exec: \"find\": executable file not found in $PATH",
            None,
        )));
        assert!(runtime.tool_missing());
        assert!(!runtime.ok());

        let shell = exit_of(Some(failure(
            "NonZeroExitCode",
            "command terminated with non-zero exit code",
            Some("127"),
        )));
        assert_eq!(shell.code, Some(127));
        assert!(shell.tool_missing());
    }

    #[test]
    fn success_and_ordinary_failure_read_as_themselves() {
        assert!(exit_of(Some(Status {
            status: Some("Success".into()),
            ..Default::default()
        }))
        .ok());
        let denied = exit_of(Some(failure(
            "NonZeroExitCode",
            "command terminated with non-zero exit code",
            Some("1"),
        )));
        assert_eq!(denied.code, Some(1));
        assert!(!denied.tool_missing());
        assert!(!denied.ok());
        // No status at all is unknown, not success.
        assert!(!exit_of(None).ok());
    }

    #[test]
    fn a_debug_container_is_the_one_asked_and_a_direct_read_is_sent_as_written() {
        let via = Via {
            container: "debugger-x7k2".into(),
            root: "/proc/1/root".into(),
        };
        assert_eq!(effective_container("app", Some(&via)), "debugger-x7k2");
        assert_eq!(download_command("/etc/app", None), ["cat", "/etc/app"]);
    }

    #[cfg(unix)]
    fn ran(command: &[String]) -> (String, String, Option<i32>) {
        let out = std::process::Command::new(&command[0])
            .args(&command[1..])
            .output()
            .expect("ran");
        let text = |bytes: &[u8]| String::from_utf8_lossy(bytes).into_owned();
        (text(&out.stdout), text(&out.stderr), out.status.code())
    }

    /// A directory standing in for the target's root, run against for real:
    /// `/var/run -> /run` is how Debian ships, and read as written the kernel
    /// took `/run` from the root of whoever asked. Under the target's name
    /// the reader got the debug image's file, or "No such file" for one that
    /// was there. Fails if any of the reads stops going behind the walk.
    #[cfg(unix)]
    #[test]
    fn a_read_through_a_debug_container_follows_an_absolute_link_inside_the_targets_root() {
        use std::os::unix::fs::symlink;
        let tree = tempfile::tempdir().expect("tempdir");
        let root = tree.path();
        std::fs::create_dir_all(root.join("run/secrets")).expect("run");
        std::fs::create_dir_all(root.join("var")).expect("var");
        std::fs::create_dir_all(root.join("etc")).expect("etc");
        std::fs::write(root.join("run/secrets/token"), "inside").expect("token");
        symlink("/run", root.join("var/run")).expect("absolute");
        symlink("../var/run/secrets/token", root.join("etc/zone")).expect("relative");
        symlink("/again", root.join("round")).expect("loop");
        symlink("/round", root.join("again")).expect("loop");
        let via = Via {
            container: "debugger".into(),
            root: format!("{}/", root.display()),
        };
        let via = Some(&via);

        let (saved, _, _) = ran(&download_command("/var/run/secrets/token", via));
        assert_eq!(saved, "inside");
        let (previewed, _, _) = ran(&preview_command("/etc/zone", via));
        assert_eq!(previewed, "inside", "a relative link onto an absolute one");
        let (listed, _, _) = ran(&reading("/var/run/", via, &["ls", AT]));
        assert_eq!(listed, "secrets\n", "a directory behind the link");
        let (_, said, code) = ran(&download_command("/round", via));
        assert_eq!(code, Some(1), "a loop ends: {said}");
        assert!(said.contains("Too many levels of symbolic links"), "{said}");

        for rung in [
            gnu_find_command("/var/run", via),
            busybox_stat_command("/var/run", via),
        ] {
            assert_eq!(rung[..6], reading("/var/run", via, &[])[..], "{rung:?}");
            assert!(rung.contains(&AT.to_string()), "{rung:?}");
        }
    }

    /// `/var/run` is a link to `/run` on Debian, and find does not follow a
    /// link it is started on: it printed nothing, exited 0, and the listing
    /// said "This directory is empty" over the mounted secrets. Run without
    /// `-printf`, which is GNU's alone; the start point is every find's.
    #[cfg(unix)]
    #[test]
    fn a_directory_reached_through_a_symlink_is_listed_and_not_found_empty() {
        let tree = tempfile::tempdir().expect("tempdir");
        std::fs::create_dir_all(tree.path().join("run/secrets")).expect("run");
        std::os::unix::fs::symlink("run", tree.path().join("link")).expect("link");
        let link = tree.path().join("link").display().to_string();

        let mut command = gnu_find_command(&link, None);
        command.truncate(command.len() - 2);
        let (listed, said, code) = ran(&command);

        assert_eq!(code, Some(0), "{said}");
        assert_eq!(listed, format!("{link}/secrets\n"));
    }

    #[test]
    fn binary_is_a_share_of_the_sample_not_one_odd_byte() {
        assert!(!looks_binary(b"listen = 0.0.0.0:8080\nworkers = 4\n"));
        assert!(looks_binary(b"\x7fELF\x02\x01\x01\x00\x00\x00"));
        let mostly_text = [b"plain text with one stray \x01 byte in it".as_slice()].concat();
        assert!(!looks_binary(&mostly_text));
        assert!(non_text_share(b"\x00\x00ab") > 0.4);
    }

    /// The other half of `src/contracts/file-limits.json`. A comment saying
    /// "mirrored" is not a check: these three numbers are applied on both
    /// sides of the IPC boundary, and the download cap used to be spelled
    /// three times with nothing holding them equal.
    #[test]
    fn the_caps_match_the_shared_file() {
        const LIMITS: &str = include_str!("../../../contracts/file-limits.json");
        let shared: serde_json::Value = serde_json::from_str(LIMITS).expect("valid json");
        assert_eq!(
            shared["downloadMaxBytes"].as_u64(),
            Some(DOWNLOAD_MAX_BYTES)
        );
        assert_eq!(
            shared["previewMaxBytes"].as_u64(),
            Some(PREVIEW_MAX_BYTES as u64)
        );
        assert_eq!(shared["maxEntries"].as_u64(), Some(MAX_ENTRIES as u64));
    }

    /// `from_utf8_lossy` repairs a file silently: a byte the tool never wrote
    /// becomes U+FFFD and the reader is told they are looking at the file. A
    /// preview stopped mid-character by our own cap is a different thing and
    /// must not be reported as a difference. Fails if either arm is dropped.
    #[test]
    fn a_repaired_preview_says_it_was_repaired_and_a_cut_character_does_not() {
        let (text, lossy) = decode_text(b"port: 8080\n", false);
        assert_eq!(text, "port: 8080\n");
        assert!(!lossy, "clean ASCII is not a repair");

        // 0xff never appears in UTF-8.
        let (text, lossy) = decode_text(b"key=\xffvalue", false);
        assert!(lossy, "a byte no UTF-8 file contains is a repair");
        assert!(text.contains('\u{fffd}'));

        // "\u{43f}" is 0xd0 0xbf; the cap kept only the first byte.
        let (text, lossy) = decode_text(b"\xd0\xbf\xd0", true);
        assert_eq!(
            text, "\u{43f}",
            "the half character our cap made is dropped"
        );
        assert!(!lossy, "our own cut is not the file being different");

        // The same half byte with no cap in play is the file really ending
        // mid-character, and that is a repair.
        let (_, lossy) = decode_text(b"\xd0\xbf\xd0", false);
        assert!(lossy);
    }

    /// The rung's own `exit 2` is a contract this module wrote: it fires only
    /// at the two guards, so it can be named rather than shown to the reader
    /// as a number over the apiserver's "command terminated with exit code 2".
    /// A code the rung did not choose, or one with the tool's own words on
    /// stderr, stays an ordinary failure — those words are worth more than
    /// our sentence. Fails if the arm stops checking any of the three.
    #[test]
    fn the_rungs_own_refusal_is_told_apart_from_a_tool_that_failed() {
        assert!(unopenable(ListedWith::BusyboxStat, Some(2), ""));
        assert!(
            !unopenable(ListedWith::GnuFind, Some(2), ""),
            "find did not write our guard and its 2 means something else"
        );
        assert!(
            !unopenable(ListedWith::BusyboxStat, Some(1), ""),
            "only 2 is the guard"
        );
        assert!(
            !unopenable(ListedWith::BusyboxStat, Some(2), "stat: Permission denied"),
            "the tool's own words beat ours"
        );
    }
}
