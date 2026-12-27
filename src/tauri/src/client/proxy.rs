use std::net::TcpListener;
use std::process::ExitStatus;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::Serialize;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::sync::oneshot;

use super::ProcessLease;
use crate::shell::{confirmed_exit, ManagedChild, ShellCommand};

/// How long the proxy gets to answer `/version` before it is given up on.
const READY_WITHIN: Duration = Duration::from_secs(20);
/// The most of the proxy's own output kept for the report.
const OUTPUT_CAP: usize = 8 * 1024;

/// A running `kubectl proxy`, killed when dropped.
pub struct KubectlProxy {
    process: ProxyProcess,
    pub port: u16,
    pub kubectl: String,
    stdout: Arc<Mutex<String>>,
    stderr: Arc<Mutex<String>>,
}

struct ProxyProcess {
    stop: Option<oneshot::Sender<()>>,
    exit: tokio::task::JoinHandle<std::io::Result<ExitStatus>>,
}

impl ProxyProcess {
    fn watch(mut child: impl ManagedChild, lease: Option<ProcessLease>) -> Self {
        let (stop, dropped) = oneshot::channel();
        let exit = tokio::spawn(async move {
            // The child can finish before its owner, or outlive a stop request.
            let mut lease = lease;
            let shutdown = async {
                if let Some(lease) = &mut lease {
                    let _ = lease.closing.wait_for(|done| *done).await;
                } else {
                    std::future::pending::<()>().await;
                }
            };
            tokio::select! {
                status = confirmed_exit(&mut child) => return status,
                _ = dropped => {},
                () = shutdown => {},
            }
            child.stop();
            confirmed_exit(&mut child).await
        });
        Self {
            stop: Some(stop),
            exit,
        }
    }

    async fn stop(&mut self) {
        self.stop.take();
        if !self.exit.is_finished() {
            let _ = (&mut self.exit).await;
        }
    }
}

fn proxy_command(kubectl: &str, target: &super::CliTarget, port: u16) -> ShellCommand {
    let cmd = ShellCommand::new(kubectl)
        .arg("--context")
        .arg(&target.context)
        .args(["proxy", "--address", "127.0.0.1", "--port"])
        .arg(port.to_string())
        .env("KUBECONFIG", &target.kubeconfig);
    target
        .cloud_environment()
        .fold(cmd, |cmd, (key, value)| cmd.env(key, value))
}

/// Why a proxy did not come up, with everything kubectl said.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyFailure {
    pub error: String,
    pub stdout: String,
    pub stderr: String,
}

impl KubectlProxy {
    pub(crate) async fn start_for_login(
        kubectl: &str,
        target: super::ProcessTarget,
    ) -> std::result::Result<Self, ProxyFailure> {
        let (cli, lease) = target.launch().map_err(|error| ProxyFailure {
            error: error.to_string(),
            stdout: String::new(),
            stderr: String::new(),
        })?;
        Self::start_scoped(kubectl, &cli, Some(lease)).await
    }

    /// The address a client talks to.
    #[must_use]
    pub fn url(&self) -> String {
        format!("http://127.0.0.1:{}", self.port)
    }

    #[must_use]
    pub fn stderr(&self) -> String {
        self.stderr.lock().map(|s| s.clone()).unwrap_or_default()
    }

    /// Start `kubectl proxy` for one context and wait until it answers.
    ///
    /// The target carries what the app itself read, handed over as
    /// `KUBECONFIG` so kubectl resolves the same context from the same files.
    pub async fn start(
        kubectl: &str,
        target: &super::CliTarget,
    ) -> std::result::Result<Self, ProxyFailure> {
        Self::start_scoped(kubectl, target, None).await
    }

    async fn start_scoped(
        kubectl: &str,
        target: &super::CliTarget,
        lease: Option<ProcessLease>,
    ) -> std::result::Result<Self, ProxyFailure> {
        let port = free_port().map_err(|e| ProxyFailure {
            error: format!("no free loopback port: {e}"),
            stdout: String::new(),
            stderr: String::new(),
        })?;

        let mut child = proxy_command(kubectl, target, port)
            .command()
            .spawn()
            .map_err(|e| ProxyFailure {
                error: format!("could not start {kubectl}: {e}"),
                stdout: String::new(),
                stderr: String::new(),
            })?;

        let stdout = Arc::new(Mutex::new(String::new()));
        let stderr = Arc::new(Mutex::new(String::new()));
        if let Some(out) = child.stdout.take() {
            tokio::spawn(capture(out, stdout.clone()));
        }
        if let Some(err) = child.stderr.take() {
            tokio::spawn(capture(err, stderr.clone()));
        }

        let mut proxy = Self {
            process: ProxyProcess::watch(child, lease),
            port,
            kubectl: kubectl.to_string(),
            stdout,
            stderr,
        };
        match proxy.wait_ready().await {
            Ok(()) => Ok(proxy),
            Err(error) => {
                proxy.process.stop().await;
                // The reader on the pipe needs a moment to drain what the
                // exiting process said; the report is worth it.
                tokio::time::sleep(Duration::from_millis(100)).await;
                Err(ProxyFailure {
                    error,
                    stdout: proxy.stdout.lock().map(|s| s.clone()).unwrap_or_default(),
                    stderr: proxy.stderr(),
                })
            }
        }
    }

    /// `/version` through the proxy, which proves both that the proxy is up
    /// and that kubectl's credentials are accepted behind it.
    async fn wait_ready(&mut self) -> std::result::Result<(), String> {
        let http = probe(crate::tls::builder())?;
        let url = format!("{}/version", self.url());
        let started = tokio::time::Instant::now();
        let mut last = String::from("no answer yet");
        while started.elapsed() < READY_WITHIN {
            if self.process.exit.is_finished() {
                return Err(match (&mut self.process.exit).await {
                    Ok(Ok(status)) => format!("kubectl proxy exited: {status}"),
                    Ok(Err(error)) => format!("could not wait for kubectl proxy: {error}"),
                    Err(error) => format!("kubectl proxy watcher stopped: {error}"),
                });
            }
            match http.get(&url).send().await {
                Ok(response)
                    if response.status().is_success() && !self.process.exit.is_finished() =>
                {
                    return Ok(())
                }
                Ok(response) => {
                    let status = response.status();
                    let body = response.text().await.unwrap_or_default();
                    last = format!("{status}: {}", body.trim());
                }
                Err(e) => last = e.to_string(),
            }
            tokio::time::sleep(Duration::from_millis(250)).await;
        }
        Err(format!(
            "kubectl proxy did not answer /version within {}s (last: {last})",
            READY_WITHIN.as_secs()
        ))
    }
}

/// The client that asks the proxy whether it is up, with no HTTP proxy of
/// the machine's in between: the address is this machine's loopback, which
/// a corporate proxy cannot reach.
fn probe(builder: reqwest::ClientBuilder) -> std::result::Result<reqwest::Client, String> {
    builder
        .no_proxy()
        .timeout(Duration::from_secs(3))
        .build()
        .map_err(|e| e.to_string())
}

async fn capture(pipe: impl tokio::io::AsyncRead + Unpin, into: Arc<Mutex<String>>) {
    let mut lines = BufReader::new(pipe).lines();
    while let Ok(Some(line)) = lines.next_line().await {
        if let Ok(mut buf) = into.lock() {
            if buf.len() < OUTPUT_CAP {
                buf.push_str(&line);
                buf.push('\n');
            }
        }
    }
}

/// A port the kernel says is free right now. The proxy binds it a moment
/// later; the race is real and small, and a lost race reads as "exited".
fn free_port() -> std::io::Result<u16> {
    Ok(TcpListener::bind(("127.0.0.1", 0))?.local_addr()?.port())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// kubectl can change the upstream account without replacing our loopback client.
    #[tokio::test]
    async fn a_proxy_cannot_bind_an_editor_to_the_account_that_will_apply() {
        let manager = crate::client::K8sClientManager::new();
        let proxy = KubectlProxy {
            process: ProxyProcess {
                stop: None,
                exit: tokio::spawn(async { Ok(ExitStatus::default()) }),
            },
            port: 0,
            kubectl: String::new(),
            stdout: Arc::default(),
            stderr: Arc::default(),
        };
        let client = manager.connect_through_proxy("shop", proxy).unwrap();
        assert!(manager.still_holds("shop", &client));
        assert!(manager.editing("shop", &client).is_err());
    }

    struct StandIn {
        stop: Option<oneshot::Sender<()>>,
        ended: oneshot::Receiver<()>,
        wait_failed: Option<oneshot::Sender<()>>,
    }

    impl ManagedChild for StandIn {
        fn stop(&mut self) {
            self.stop.take().unwrap().send(()).unwrap();
        }

        fn try_status(&mut self) -> std::io::Result<Option<ExitStatus>> {
            Ok(self.ended.try_recv().ok().map(|()| ExitStatus::default()))
        }

        async fn exited(&mut self) -> std::io::Result<ExitStatus> {
            if let Some(sent) = self.wait_failed.take() {
                sent.send(()).unwrap();
                return Err(std::io::Error::other("could not register the process wait"));
            }
            (&mut self.ended).await.unwrap();
            Ok(ExitStatus::default())
        }
    }

    struct Control {
        path: std::path::PathBuf,
        closing: tokio::sync::watch::Sender<bool>,
        stopped: oneshot::Receiver<()>,
        end: oneshot::Sender<()>,
    }

    fn running() -> (ProxyProcess, Control) {
        start(None)
    }

    fn start(wait_failed: Option<oneshot::Sender<()>>) -> (ProxyProcess, Control) {
        let (stop, stopped) = oneshot::channel();
        let (end, ended) = oneshot::channel();
        let (closing, receiver) = tokio::sync::watch::channel(false);
        let file = tempfile::NamedTempFile::new().unwrap().into_temp_path();
        let path = file.to_path_buf();
        let process = ProxyProcess::watch(
            StandIn {
                stop: Some(stop),
                ended,
                wait_failed,
            },
            Some(ProcessLease {
                file,
                closing: receiver,
            }),
        );
        (
            process,
            Control {
                path,
                closing,
                stopped,
                end,
            },
        )
    }

    /// Windows can fail to register a wait while the proxy continues to read the file.
    #[tokio::test]
    async fn a_failed_process_wait_is_not_confirmation_that_the_proxy_exited() {
        let (notify, failed) = oneshot::channel();
        let (child, control) = start(Some(notify));
        failed.await.unwrap();
        assert!(control.path.exists());
        assert!(!child.exit.is_finished());
        drop(child);
        tokio::time::timeout(Duration::from_secs(2), control.stopped)
            .await
            .unwrap()
            .unwrap();
        assert!(control.path.exists());
        control.end.send(()).unwrap();
        tokio::time::timeout(Duration::from_secs(2), control.closing.closed())
            .await
            .unwrap();
        assert!(!control.path.exists());
    }

    /// A proxy can exit while its client is still installed in the manager.
    #[tokio::test]
    async fn a_child_snapshot_follows_the_proxy_exit_not_its_client_handle() {
        let (mut child, control) = running();
        control.end.send(()).unwrap();
        tokio::time::timeout(Duration::from_secs(2), &mut child.exit)
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        assert!(!control.path.exists());
        drop(child);
    }

    /// Stop is only a request. The file stays in place until the child has exited.
    #[tokio::test]
    async fn a_child_snapshot_survives_the_stop_request_until_the_proxy_exits() {
        let (child, control) = running();
        drop(child);
        tokio::time::timeout(Duration::from_secs(2), control.stopped)
            .await
            .unwrap()
            .unwrap();
        assert!(control.path.exists());
        control.end.send(()).unwrap();
        tokio::time::timeout(Duration::from_secs(2), control.closing.closed())
            .await
            .unwrap();
        assert!(!control.path.exists());
    }

    /// An in-flight proxy has no entry in the map when the application starts closing.
    #[tokio::test]
    async fn a_child_snapshot_reaps_the_pending_proxy_before_finishing_shutdown() {
        let (mut child, control) = running();
        control.closing.send_replace(true);
        tokio::time::timeout(Duration::from_secs(2), control.stopped)
            .await
            .unwrap()
            .unwrap();
        assert!(control.path.exists());
        control.end.send(()).unwrap();
        tokio::time::timeout(Duration::from_secs(2), &mut child.exit)
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        assert!(!control.path.exists());
    }

    /// The shared command builder still aims the proxy at the chosen port and account.
    #[test]
    fn a_child_snapshot_aims_the_proxy_through_the_shared_command_builder() {
        let target = crate::client::CliTarget {
            source: 0,
            context: "prod".into(),
            kubeconfig: "/selected/config".into(),
            aws_profile: Some("selected".into()),
            google_account: None,
            azure_tenant: None,
        };
        let builder = proxy_command("kubectl", &target, 8123);
        let command = builder.prepared(std::iter::empty);
        let cmd = command.as_std();
        assert!(cmd.get_args().eq([
            "--context",
            "prod",
            "proxy",
            "--address",
            "127.0.0.1",
            "--port",
            "8123"
        ]));
        for (key, value) in [
            ("KUBECONFIG", "/selected/config"),
            ("AWS_PROFILE", "selected"),
            ("AWS_DEFAULT_PROFILE", "selected"),
        ] {
            assert!(cmd
                .get_envs()
                .any(|(name, set)| name == key && set.is_some_and(|v| v == value)));
        }
    }

    #[test]
    fn a_free_port_is_on_the_loopback_ephemeral_range() {
        let port = free_port().expect("a port");
        assert!(port >= 1024);
    }

    /// A machine with `HTTP_PROXY` set is one the fallback exists for, and the
    /// readiness question went to that proxy, which cannot see 127.0.0.1:
    /// twenty seconds later the context could not be opened. The proxy
    /// here is given outright, standing in for the one the system names.
    #[tokio::test]
    async fn the_readiness_question_goes_straight_to_the_loopback() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
            .await
            .expect("bind");
        let url = format!("http://{}/version", listener.local_addr().expect("addr"));
        tokio::spawn(async move {
            while let Ok((mut socket, _)) = listener.accept().await {
                let _ = socket.read(&mut [0u8; 1024]).await;
                let answer = "HTTP/1.1 200 OK\r\ncontent-length: 2\r\nconnection: close\r\n\r\n{}";
                let _ = socket.write_all(answer.as_bytes()).await;
            }
        });
        let nowhere = format!("http://127.0.0.1:{}", free_port().expect("a port"));
        let through = crate::tls::builder().proxy(reqwest::Proxy::all(nowhere).expect("proxy"));

        let answered = probe(through).expect("client").get(&url).send().await;

        assert!(
            answered.is_ok_and(|response| response.status().is_success()),
            "asked through a proxy that is not there"
        );
    }

    /// A binary that is not there is the commonest failure, and the report
    /// must name it rather than time out twenty seconds later.
    #[tokio::test]
    async fn a_missing_kubectl_fails_at_once_with_the_reason() {
        let target = crate::client::CliTarget {
            source: 0,
            context: "ctx".to_string(),
            kubeconfig: "/nonexistent/config".into(),
            aws_profile: None,
            google_account: None,
            azure_tenant: None,
        };
        let failed = KubectlProxy::start("/nonexistent/kubectl", &target)
            .await
            .err()
            .expect("cannot start");
        assert!(failed.error.contains("could not start"), "{}", failed.error);
    }
}
