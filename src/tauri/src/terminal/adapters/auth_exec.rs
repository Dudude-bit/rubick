//! Auth exec process adapter — spawns the kubeconfig `exec` plugin under
//! a portable PTY so that interactive prompts (kubelogin password input,
//! `getpass`-style readers that check `isatty(stdin)`) actually appear
//! and accept input. Stdout+stderr are merged through the PTY master
//! into one byte stream, mirroring how a real terminal sees the process.

use crate::auth::MAX_EXEC_OUTPUT;
use crate::error::Result;
use crate::terminal::TerminalAdapter;
use parking_lot::Mutex;
use portable_pty::{native_pty_system, CommandBuilder, MasterPty, PtySize};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::Arc;
use tokio::sync::mpsc;
use tokio::task;

/// Wider than any credential, because `ConPTY` wraps at the console width and
/// hands back what it drew: a 3893-character token came back 3919 characters
/// long. `resize` floors it — the pane would otherwise ask for its own width
/// before the plugin has printed. Tested in `auth::interactive::cred`.
const CREDENTIAL_COLS: u16 = 8192;

/// The console's cursor-position query, and the answer this adapter gives.
///
/// `ConPTY` holds the child until something replies, and in the window that
/// something is xterm — inside the pane. So a flow with no pane mounted (a
/// background renewal, or the beat before one is shown) printed nothing until
/// it timed out. The adapter owns the pty and can answer unwatched.
const CURSOR_QUERY: &[u8] = b"\x1b[6n";
const CURSOR_ANSWER: &[u8] = b"\x1b[1;1R";
const INITIAL_ROWS: u16 = 24;

struct PluginOutput {
    collected: Arc<Mutex<Vec<u8>>>,
    prompts: Option<crate::auth::PromptText>,
    cursor_prefix: usize,
}

impl PluginOutput {
    fn cursor_queries(&mut self, data: &[u8]) -> usize {
        let mut queries = 0;
        for &byte in data {
            if byte == CURSOR_QUERY[self.cursor_prefix] {
                self.cursor_prefix += 1;
                if self.cursor_prefix == CURSOR_QUERY.len() {
                    self.cursor_prefix = 0;
                    queries += 1;
                }
            } else {
                self.cursor_prefix = usize::from(byte == CURSOR_QUERY[0]);
            }
        }
        queries
    }

    fn record(&mut self, data: &[u8]) -> Vec<u8> {
        let mut collected = self.collected.lock();
        let count = data
            .len()
            .min(MAX_EXEC_OUTPUT.saturating_sub(collected.len()));
        collected.extend_from_slice(&data[..count]);
        drop(collected);
        self.prompts
            .as_mut()
            .map_or_else(Vec::new, |prompts| prompts.new_prompts(data))
    }
}

/// Adapter for interactive auth-exec processes.
pub struct AuthExecAdapter {
    command: String,
    args: Vec<String>,
    env: HashMap<String, String>,

    /// PTY master, kept around so we can `resize`. Wrapped because both
    /// the async caller (resize) and Drop need access.
    master: Option<Arc<Mutex<Box<dyn MasterPty + Send>>>>,
    /// Sync writer to the PTY master, used from `spawn_blocking`.
    writer: Option<Arc<Mutex<Box<dyn Write + Send>>>>,
    /// Output bytes from the PTY, pushed by the reader thread.
    output_rx: Option<mpsc::UnboundedReceiver<Vec<u8>>>,
    /// Tells the wait-thread to stop polling and tear down. Becomes
    /// disconnected when the adapter is closed/dropped.
    _shutdown_tx: Option<mpsc::Sender<()>>,
    /// Liveness flag flipped by the wait-thread when the child exits.
    is_alive: Arc<std::sync::atomic::AtomicBool>,

    /// Last exit code returned by the child, populated by the wait
    /// thread on process termination. `None` while the child is
    /// alive or if waiting failed before the status was readable.
    /// Surfacing this to the auth flow is the only way to tell apart
    /// "plugin produced no JSON because it crashed with status 1" from
    /// "plugin produced no JSON because it exited 0 with empty output."
    last_exit_status: Arc<Mutex<Option<i32>>>,

    /// Collected output for `ExecCredential` JSON parsing. The PTY stream
    /// contains both prompts and the final JSON; downstream `serde_json`
    /// extracts the credential payload from the buffer's tail.
    collected_stdout: Arc<Mutex<Vec<u8>>>,
    show_prompts: bool,
}

impl AuthExecAdapter {
    /// Create new auth exec adapter
    #[must_use]
    pub fn new(command: String, args: Vec<String>, env: HashMap<String, String>) -> Self {
        Self {
            command,
            args,
            env,
            master: None,
            writer: None,
            output_rx: None,
            _shutdown_tx: None,
            is_alive: Arc::new(std::sync::atomic::AtomicBool::new(false)),
            last_exit_status: Arc::new(Mutex::new(None)),
            collected_stdout: Arc::new(Mutex::new(Vec::new())),
            show_prompts: true,
        }
    }

    pub(crate) fn with_prompts(mut self, visible: bool) -> Self {
        self.show_prompts = visible;
        self
    }

    fn capture(&self) -> PluginOutput {
        PluginOutput {
            collected: self.collected_stdout(),
            prompts: self.show_prompts.then(crate::auth::PromptText::default),
            cursor_prefix: 0,
        }
    }

    /// Get collected stdout (for JSON parsing after process completes).
    /// Synchronous lock — the auth flow grabs this once after the
    /// process exits, so contention is nil.
    #[must_use]
    pub fn collected_stdout(&self) -> Arc<Mutex<Vec<u8>>> {
        self.collected_stdout.clone()
    }

    /// Get a handle to the child's last exit status. `None` until the
    /// child has terminated. Used by the auth flow to enrich error
    /// messages when JSON extraction fails ("plugin exited 1 with 6
    /// bytes: \"foo\\n\\r\"" is debuggable; "no JSON" alone is not).
    #[must_use]
    pub fn last_exit_status(&self) -> Arc<Mutex<Option<i32>>> {
        self.last_exit_status.clone()
    }
}

#[async_trait::async_trait]
impl TerminalAdapter for AuthExecAdapter {
    async fn connect(&mut self) -> Result<()> {
        let pty_system = native_pty_system();
        let pair = pty_system
            .openpty(PtySize {
                rows: INITIAL_ROWS,
                cols: CREDENTIAL_COLS,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| crate::error::Error::Terminal(format!("openpty failed: {e}")))?;

        let mut cmd = CommandBuilder::new(&self.command);
        for arg in &self.args {
            cmd.arg(arg);
        }
        for (k, v) in &self.env {
            cmd.env(k, v);
        }

        let mut child = pair
            .slave
            .spawn_command(cmd)
            .map_err(|e| crate::error::Error::Terminal(format!("spawn failed: {e}")))?;

        // Drop the slave handle so EOF propagates on the master once
        // the child closes its side. Without this, reads block forever
        // even after the child exits.
        drop(pair.slave);

        let reader = pair
            .master
            .try_clone_reader()
            .map_err(|e| crate::error::Error::Terminal(format!("clone reader failed: {e}")))?;
        let writer = pair
            .master
            .take_writer()
            .map_err(|e| crate::error::Error::Terminal(format!("take writer failed: {e}")))?;

        let (output_tx, output_rx) = mpsc::unbounded_channel::<Vec<u8>>();
        let mut output = self.capture();
        let writer = Arc::new(Mutex::new(writer));
        let answering = writer.clone();

        // Reader thread: blocking reads off the PTY master, tees into
        // the JSON collector, forwards to the async side via mpsc.
        // Lives until EOF (child exited and slave dropped).
        std::thread::spawn(move || {
            let mut reader = reader;
            let mut buf = vec![0u8; crate::terminal::session::TERMINAL_BUFFER_SIZE];
            loop {
                match reader.read(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        let data = &buf[..n];
                        // First: the child is blocked until this is
                        // answered, so nothing after it ever arrives.
                        for _ in 0..output.cursor_queries(data) {
                            let mut w = answering.lock();
                            let _ = w.write_all(CURSOR_ANSWER);
                            let _ = w.flush();
                        }
                        if output_tx.send(output.record(data)).is_err() {
                            break;
                        }
                    }
                }
            }
        });

        // Wait thread: blocks on child.wait() so we can flip is_alive
        // when the process exits, without polling try_wait every tick.
        // We also capture the exit status so the auth flow can include
        // it in error messages when no JSON ExecCredential turned up.
        let (shutdown_tx, _shutdown_rx) = mpsc::channel::<()>(1);
        self.is_alive
            .store(true, std::sync::atomic::Ordering::SeqCst);
        let alive = self.is_alive.clone();
        let exit_handle = self.last_exit_status.clone();
        std::thread::spawn(move || {
            let status = child.wait();
            if let Ok(s) = status {
                let mut slot = exit_handle.lock();
                *slot = Some(s.exit_code() as i32);
            }
            alive.store(false, std::sync::atomic::Ordering::SeqCst);
        });

        self.master = Some(Arc::new(Mutex::new(pair.master)));
        self.writer = Some(writer);
        self.output_rx = Some(output_rx);
        self._shutdown_tx = Some(shutdown_tx);

        Ok(())
    }

    async fn read_output(&mut self) -> Result<Option<Vec<u8>>> {
        let Some(rx) = self.output_rx.as_mut() else {
            return Ok(None);
        };

        // Short timeout matches the manager's 50ms read tick — it lets
        // the I/O loop interleave with input and cancel checks.
        // Two different endings that call for the same answer; keeping them
        // apart is what lets each say which one it is.
        #[allow(clippy::match_same_arms)]
        match tokio::time::timeout(std::time::Duration::from_millis(10), rx.recv()).await {
            Ok(Some(data)) => Ok(Some(data)),
            Ok(None) => Ok(None), // sender dropped: child exited
            Err(_) => Ok(None),   // timeout: no bytes this tick
        }
    }

    async fn write_input(&mut self, data: &[u8]) -> Result<()> {
        let writer = self
            .writer
            .as_ref()
            .ok_or_else(|| crate::error::Error::Terminal("PTY not connected".to_string()))?
            .clone();
        let data = data.to_vec();

        task::spawn_blocking(move || -> std::io::Result<()> {
            let mut w = writer.lock();
            w.write_all(&data)?;
            w.flush()
        })
        .await
        .map_err(|e| crate::error::Error::Terminal(format!("write join failed: {e}")))?
        .map_err(|e| crate::error::Error::Terminal(format!("PTY write failed: {e}")))?;

        Ok(())
    }

    async fn resize(&mut self, cols: u16, rows: u16) -> Result<()> {
        let master = match self.master.as_ref() {
            Some(m) => m.clone(),
            None => return Ok(()),
        };
        // The pane's width would wrap the credential; see `CREDENTIAL_COLS`.
        // Rows follow the reader, columns do not.
        let cols = cols.max(CREDENTIAL_COLS);

        task::spawn_blocking(move || {
            let m = master.lock();
            m.resize(PtySize {
                rows,
                cols,
                pixel_width: 0,
                pixel_height: 0,
            })
        })
        .await
        .map_err(|e| crate::error::Error::Terminal(format!("resize join failed: {e}")))?
        .map_err(|e| crate::error::Error::Terminal(format!("PTY resize failed: {e}")))?;

        Ok(())
    }

    async fn close(&mut self) -> Result<()> {
        // Drop the writer first so the child sees stdin EOF.
        self.writer = None;
        // Drop the master to close the PTY — this triggers EOF on the
        // reader and the reader thread exits naturally.
        self.master = None;
        self._shutdown_tx = None;

        // Drain any buffered output so callers that read after close
        // don't block on a closed-empty channel.
        if let Some(mut rx) = self.output_rx.take() {
            rx.close();
            while rx.recv().await.is_some() {}
        }

        Ok(())
    }

    fn is_running(&self) -> bool {
        self.is_alive.load(std::sync::atomic::Ordering::SeqCst)
    }

    fn may_still_deliver(&self) -> bool {
        self.output_rx
            .as_ref()
            .is_some_and(|rx| !rx.is_closed() || !rx.is_empty())
    }
}

/// Reading a whole session out of the console, for tests on both sides of
/// the auth flow.
#[cfg(test)]
impl AuthExecAdapter {
    /// Read until the child has exited *and* has stopped handing anything
    /// over.
    ///
    /// Stopping at `is_running()` is what this used to do, and on Windows it
    /// loses the payload: the child is gone long before the reader thread has
    /// handed over what the console still had, so a credential printed at the
    /// last moment never arrives. The exit status is the signal; the reads
    /// after it are what collect the rest.
    pub(crate) async fn drain_to_exit(&mut self, total_timeout: std::time::Duration) -> Vec<u8> {
        let exited = self.last_exit_status();
        let mut out = Vec::new();
        let deadline = tokio::time::Instant::now() + total_timeout;
        let mut after_exit = 0;
        while tokio::time::Instant::now() < deadline {
            match self.read_output().await {
                Ok(Some(chunk)) => {
                    out.extend_from_slice(&chunk);
                    after_exit = 0;
                }
                Ok(None) => {
                    if exited.lock().is_some() {
                        after_exit += 1;
                        if after_exit > 50 {
                            break;
                        }
                    }
                    tokio::time::sleep(std::time::Duration::from_millis(20)).await;
                }
                Err(_) => break,
            }
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    /// Console output can outlive the process, but a drained channel cannot produce more.
    #[tokio::test]
    async fn a_finished_plugin_waits_only_for_output_that_can_still_arrive() {
        let mut adapter =
            AuthExecAdapter::new("gke-gcloud-auth-plugin".into(), vec![], HashMap::new());
        let (writer, reader) = mpsc::unbounded_channel();
        adapter.output_rx = Some(reader);
        assert!(!adapter.is_running());
        assert!(adapter.may_still_deliver());

        writer.send(b"last line".to_vec()).unwrap();
        drop(writer);
        assert!(adapter.may_still_deliver());
        assert_eq!(adapter.read_output().await.unwrap().unwrap(), b"last line");
        assert!(!adapter.may_still_deliver());
    }

    fn capture(visible: bool) -> PluginOutput {
        AuthExecAdapter::new("example".into(), vec![], HashMap::new())
            .with_prompts(visible)
            .capture()
    }

    /// An entire response can land before exit, or one byte per read.
    /// The parser must see it all, and the renderer must see none of it.
    #[test]
    fn a_login_prompt_keeps_the_reply_private_at_every_chunk_boundary() {
        let first = "\x1b[2KUser {name}: Код 🔐 ".as_bytes();
        let second = b"\r\nOne-time code: ";
        let progress = br#"{  }{"progress":"waiting"}"#;
        let reply = br#"{"kind":"ExecCredential","status":{"token":"a}\"{b","clientKeyData":"short","clientCertificateData":"cert"}}"#;
        let raw = [first, progress, second, reply].concat();
        let shown = [first, second].concat();
        for split in 0..=raw.len() {
            let mut output = capture(true);
            let mut public = output.record(&raw[..split]);
            public.extend(output.record(&raw[split..]));
            assert!(
                public == shown,
                "unexpected terminal bytes at offset {split}"
            );
            assert_eq!(output.collected.lock().as_slice(), raw);
        }
        let mut output = capture(true);
        assert!(
            output.record(first) == first,
            "a prompt cannot wait for a line break or exit"
        );
        for byte in reply {
            assert!(output.record(&[*byte]).is_empty());
        }
    }

    /// Early close and a full private buffer cannot open the public path
    /// for the continuation of an incomplete credential.
    #[test]
    fn a_login_prompt_withholds_unfinished_and_oversized_objects() {
        let mut output = capture(true);
        assert_eq!(output.record(b"Sign in: {").as_slice(), b"Sign in: ");
        assert!(output
            .record(b"\r\n \"status\": {\"token\": \"tiny")
            .is_empty());
        assert!(output.record(&vec![b'a'; MAX_EXEC_OUTPUT]).is_empty());
        assert!(output.record(b"more\x1b[0m\r\nsecret").is_empty());
        assert_eq!(output.collected.lock().len(), MAX_EXEC_OUTPUT);
    }

    /// The parser's byte limit is not a limit on the live conversation.
    /// The first private object beyond it still cannot be broadcast.
    #[test]
    fn a_login_prompt_keeps_plain_text_live_after_the_private_limit() {
        let mut output = capture(true);
        output.record(&vec![b'x'; MAX_EXEC_OUTPUT]);
        assert_eq!(output.record(b"Enter {one-"), b"Enter ");
        assert_eq!(output.record(b"time code}: "), b"{one-time code}: ");
        assert!(output.record(br#"{"status":{"token":"late"}}"#).is_empty());
    }

    /// A damaged progress message may leave the scanner inside a quote.
    /// A closing brace in the next token is not safe proof of a boundary.
    #[test]
    fn a_login_prompt_never_reopens_inside_a_second_reply_after_a_broken_prefix() {
        let mut output = capture(true);
        assert_eq!(
            output.record(b"Waiting\n{\"unfinished\n").as_slice(),
            b"Waiting\n"
        );
        let reply = br#"{"status":{"token":"}private-tail"}}"#;
        for &byte in reply {
            assert!(
                output.record(&[byte]).is_empty(),
                "a private reply reached the terminal"
            );
        }
    }

    /// A silent renewal has no terminal to address, even for the part of
    /// the stream that is safe to show in an interactive session.
    #[test]
    fn a_login_prompt_is_not_broadcast_by_a_silent_renewal() {
        let mut output = capture(false);
        let raw = b"Visit the login page\n{\"status\":{\"token\":\"tiny\"}}";
        assert!(output.record(raw).is_empty());
        assert_eq!(output.collected.lock().as_slice(), raw);
    }

    /// The reader has to answer a fragmented cursor query even when
    /// there is no xterm mounted to answer it.
    #[test]
    fn a_login_prompt_answers_cursor_queries_split_across_reads() {
        let mut output = capture(false);
        let replies: usize = b"abc\x1b[6n\x1b[6n"
            .iter()
            .map(|b| output.cursor_queries(&[*b]))
            .sum();
        assert_eq!(replies, 2);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn read_output_returns_stdout_to_terminal() {
        // Many OIDC drivers (kubelogin --grant-type=authcode-keyboard,
        // some `kubectl-oidc_login` builds) write the "open this URL"
        // prompt to stdout. PTY merges stdout+stderr into one stream,
        // so this should arrive whole.
        let mut adapter = AuthExecAdapter::new(
            "/bin/sh".into(),
            vec!["-c".into(), "printf STDOUT_PROMPT".into()],
            HashMap::new(),
        );

        adapter.connect().await.expect("spawn");
        let drained = adapter.drain_to_exit(Duration::from_secs(2)).await;
        adapter.close().await.expect("close");

        let text = String::from_utf8_lossy(&drained);
        assert!(
            text.contains("STDOUT_PROMPT"),
            "stdout was not delivered to terminal; got {text:?}"
        );
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn read_output_still_returns_stderr() {
        let mut adapter = AuthExecAdapter::new(
            "/bin/sh".into(),
            vec!["-c".into(), "printf STDERR_LINE 1>&2".into()],
            HashMap::new(),
        );

        adapter.connect().await.expect("spawn");
        let drained = adapter.drain_to_exit(Duration::from_secs(2)).await;
        adapter.close().await.expect("close");

        let text = String::from_utf8_lossy(&drained);
        assert!(
            text.contains("STDERR_LINE"),
            "stderr regressed; got {text:?}"
        );
    }

    #[cfg(unix)]
    #[cfg(unix)]
    #[tokio::test]
    async fn child_runs_under_a_real_tty() {
        // The whole reason we adopted portable-pty: tools like kubelogin
        // call term.ReadPassword / getpass which check isatty(stdin) and
        // refuse to prompt without a real terminal. `tty` exits 0 and
        // prints the device name when stdin is a terminal, exits non-zero
        // and prints "not a tty" otherwise. If we ever regress to pipes,
        // this test goes red.
        let mut adapter = AuthExecAdapter::new(
            "/bin/sh".into(),
            vec!["-c".into(), "tty".into()],
            HashMap::new(),
        );

        adapter.connect().await.expect("spawn");
        let drained = adapter.drain_to_exit(Duration::from_secs(2)).await;
        adapter.close().await.expect("close");

        let text = String::from_utf8_lossy(&drained);
        assert!(
            !text.contains("not a tty"),
            "child saw a pipe, not a tty; got {text:?}"
        );
        assert!(
            text.contains("/dev/"),
            "expected tty device path in output; got {text:?}"
        );
    }

    #[cfg(unix)]
    #[cfg(unix)]
    #[tokio::test]
    async fn child_inherits_parent_process_env() {
        // `portable_pty::CommandBuilder::new` ships an *empty* environment,
        // so without inheriting the parent's, exec-credential plugins lose
        // HOME/USER/XDG_CACHE_HOME and bail before printing their JSON — the
        // user sees serde_json's "expected value at line 2 column 1". A marker
        // on the test process env, asserted visible in the child, catches a
        // refactor that clears env again.
        let marker_value = format!("auth-exec-env-marker-{}", std::process::id());
        // SAFETY: tests run single-threaded enough for this; the
        // marker is unique per test process.
        unsafe {
            std::env::set_var("AUTH_EXEC_ENV_PROBE", &marker_value);
        }

        let mut adapter = AuthExecAdapter::new(
            "/bin/sh".into(),
            vec![
                "-c".into(),
                "printf 'PROBE=%s' \"$AUTH_EXEC_ENV_PROBE\"".into(),
            ],
            HashMap::new(),
        );

        adapter.connect().await.expect("spawn");
        let drained = adapter.drain_to_exit(Duration::from_secs(2)).await;
        adapter.close().await.expect("close");

        let text = String::from_utf8_lossy(&drained);
        let expected = format!("PROBE={marker_value}");
        assert!(
            text.contains(&expected),
            "child did not inherit AUTH_EXEC_ENV_PROBE; got {text:?}, expected substring {expected:?}"
        );
    }

    #[cfg(unix)]
    #[cfg(unix)]
    #[tokio::test]
    async fn explicit_env_overrides_inherited_env() {
        // If the caller passes an explicit value for an env var that
        // also exists in the parent process, the explicit value wins.
        // This matches how `auth/interactive/exec.rs` overrides PATH
        // to prepend our kubectl shim directory.
        unsafe {
            std::env::set_var("AUTH_EXEC_OVERRIDE_PROBE", "from-parent");
        }

        let mut env = HashMap::new();
        env.insert(
            "AUTH_EXEC_OVERRIDE_PROBE".to_string(),
            "from-explicit".to_string(),
        );

        let mut adapter = AuthExecAdapter::new(
            "/bin/sh".into(),
            vec![
                "-c".into(),
                "printf 'OVERRIDE=%s' \"$AUTH_EXEC_OVERRIDE_PROBE\"".into(),
            ],
            env,
        );

        adapter.connect().await.expect("spawn");
        let drained = adapter.drain_to_exit(Duration::from_secs(2)).await;
        adapter.close().await.expect("close");

        let text = String::from_utf8_lossy(&drained);
        assert!(
            text.contains("OVERRIDE=from-explicit"),
            "explicit env did not override inherited value; got {text:?}"
        );
    }

    #[cfg(unix)]
    #[cfg(unix)]
    #[tokio::test]
    async fn last_exit_status_captures_zero_for_clean_exit() {
        // After the child exits successfully, `last_exit_status` must
        // return Some(0). Before this lands, the wait thread did
        // `let _ = child.wait()` and threw the status on the floor —
        // making it impossible for the auth flow to tell apart
        // "plugin exited 0 with empty stdout" from "plugin crashed
        // with a non-zero status and a tiny error message".
        let mut adapter = AuthExecAdapter::new(
            "/bin/sh".into(),
            vec!["-c".into(), "exit 0".into()],
            HashMap::new(),
        );
        let status_handle = adapter.last_exit_status();

        adapter.connect().await.expect("spawn");
        let _ = adapter.drain_to_exit(Duration::from_secs(2)).await;
        // Give the wait thread a tick to record the exit before close.
        tokio::time::sleep(Duration::from_millis(100)).await;
        adapter.close().await.expect("close");

        let status = *status_handle.lock();
        assert_eq!(
            status,
            Some(0),
            "expected Some(0) after clean exit, got {status:?}"
        );
    }

    #[cfg(unix)]
    #[cfg(unix)]
    #[tokio::test]
    async fn last_exit_status_captures_nonzero_exit_code() {
        // Plugins like kubectl-oidc_login fail with non-zero exit
        // codes when env preconditions aren't met. We need to surface
        // that to the user. `exit 42` produces status 42.
        let mut adapter = AuthExecAdapter::new(
            "/bin/sh".into(),
            vec!["-c".into(), "exit 42".into()],
            HashMap::new(),
        );
        let status_handle = adapter.last_exit_status();

        adapter.connect().await.expect("spawn");
        let _ = adapter.drain_to_exit(Duration::from_secs(2)).await;
        tokio::time::sleep(Duration::from_millis(100)).await;
        adapter.close().await.expect("close");

        let status = *status_handle.lock();
        assert_eq!(
            status,
            Some(42),
            "expected Some(42) after exit 42, got {status:?}"
        );
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn collected_stdout_still_captures_json_payload() {
        // The auth flow downstream parses JSON ExecCredential from
        // `collected_stdout()`. PTY-tee'ing must NOT break that path.
        let mut adapter = AuthExecAdapter::new(
            "/bin/sh".into(),
            vec!["-c".into(), "printf '{\"kind\":\"ExecCredential\"}'".into()],
            HashMap::new(),
        );
        let collected_handle = adapter.collected_stdout();

        adapter.connect().await.expect("spawn");
        let _ = adapter.drain_to_exit(Duration::from_secs(2)).await;
        adapter.close().await.expect("close");

        let collected = collected_handle.lock();
        let text = String::from_utf8_lossy(&collected);
        assert!(
            text.contains("\"kind\":\"ExecCredential\""),
            "collected_stdout lost the JSON payload; got {text:?}"
        );
    }

    #[cfg(unix)]
    /// A plugin that asks where the cursor is gets an answer.
    ///
    /// `ConPTY` holds the child until something replies to `ESC[6n`, and the
    /// replier is xterm, inside the pane — which a background renewal never
    /// opens, so every silent sign-in timed out (#148, again on 4.13.0).
    /// Asserted here: the reply reaches the pty, visible as the line
    /// discipline's echo. That the child then proceeds cannot be shown on a
    /// real pty, which never blocked it — that is the `windows-console` job.
    #[tokio::test]
    async fn a_plugin_that_asks_where_the_cursor_is_gets_an_answer() {
        let mut adapter = AuthExecAdapter::new(
            "/bin/sh".into(),
            vec!["-c".into(), "printf '\\033[6n'; sleep 1".into()],
            HashMap::new(),
        );

        adapter.connect().await.expect("spawn");
        let drained = adapter.drain_to_exit(Duration::from_secs(5)).await;
        adapter.close().await.expect("close");

        let text = String::from_utf8_lossy(&drained);
        assert!(
            text.contains("[1;1R"),
            "nobody answered the cursor query; got {text:?}"
        );
    }

    #[cfg(windows)]
    /// The same claim where the question is actually asked, and the only
    /// place the answer decides anything: `ConPTY` holds the child until
    /// `ESC[6n` is answered. Every other test in this module spawns
    /// `/bin/sh` and is `#[cfg(unix)]`, so before this one the Windows job
    /// named this module and ran nothing in it.
    #[tokio::test]
    async fn a_child_that_asks_where_the_cursor_is_is_not_left_waiting() {
        let path = std::env::temp_dir().join(format!("rubick-ask-{}.txt", uuid::Uuid::new_v4()));
        std::fs::write(&path, b"\x1b[6nfinished").expect("the test writes its own input");

        let mut adapter = AuthExecAdapter::new(
            "cmd.exe".into(),
            vec![
                "/C".into(),
                "type".into(),
                path.to_string_lossy().to_string(),
            ],
            HashMap::new(),
        );
        adapter.connect().await.expect("spawn");
        let started = std::time::Instant::now();
        let drained = adapter.drain_to_exit(Duration::from_secs(20)).await;
        let took = started.elapsed();
        adapter.close().await.expect("close");
        let _ = std::fs::remove_file(&path);

        let text = String::from_utf8_lossy(&drained);
        assert!(
            text.contains("finished"),
            "the child never got past the cursor query in {took:?}; got {text:?}"
        );
    }
}
