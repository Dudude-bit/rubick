<div align="center">

# Rubick

**A desktop Kubernetes client that tries not to lie to you.**

Like Lens, k9s or Headlamp, it reads your kubeconfig and shows your clusters.<br>
Unlike them, it treats "I don't know" as an answer worth giving.

[![Download](https://img.shields.io/badge/Download-macOS%20%C2%B7%20Windows%20%C2%B7%20Linux-2563eb?style=for-the-badge)](https://github.com/Dudude-bit/rubick/releases/latest)

**[rubick.tech](https://rubick.tech)** is the website, also [in Russian](https://rubick.tech/ru). It puts [four clients in front of one broken cluster](https://rubick.tech/compare) and says when to pick [Radar](https://rubick.tech/vs/radar), [Headlamp](https://rubick.tech/vs/headlamp), [k9s](https://rubick.tech/vs/k9s) or [Lens](https://rubick.tech/vs/lens) instead.

[![CI](https://img.shields.io/github/actions/workflow/status/Dudude-bit/rubick/ci.yml?branch=main&label=CI)](https://github.com/Dudude-bit/rubick/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/Dudude-bit/rubick)](https://github.com/Dudude-bit/rubick/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/Dudude-bit/rubick/total)](https://github.com/Dudude-bit/rubick/releases)
[![License](https://img.shields.io/github/license/Dudude-bit/rubick)](LICENSE)

Free and GPLv3. No account, no telemetry.

</div>

![A crash-looping pod in Rubick, with the container's last log line under its name](docs/images/pod-crash.webp)

## Why another one

**It shows the failure, not the field.** A pod whose container is crash-looping reports `Running`, because that is what `.status.phase` holds. A Service with healthy pods and a mistyped port name publishes nothing and still draws green. Rubick derives status the way `kubectl` does and reads the endpoints the cluster actually publishes, so those two stop being invisible.

**It says where the path stops.** Ingress → Service → pods is drawn on the workload's own page, and when nothing is behind an address it names the reason: a backend that does not exist, a selector matching nothing, or pods running but not ready.

**It warns before it obeys.** Scale, Restart, Delete and Edit YAML tell you who will undo the change and how fast — an autoscaler in seconds, Argo CD or Flux in minutes. Then it does what you asked, because a hand edit during an incident is legitimate.

**It says what it cannot see.** A desktop app does not inherit your shell's environment, so at startup Rubick asks your login shell for it, `.zshrc` and `.bashrc` included, and adopts what comes back: `PATH`, `AWS_PROFILE`, `KUBECONFIG` and the rest. Settings → Diagnostics says whether that worked, names the directories it actually searches, which plugins resolve in them, and what each context needs, and copies the lot, redacted, for when the machine with the problem is not yours.

![A Service that publishes no endpoint, with the path to it and the reason it stops](docs/images/service-path.webp)

## What you get

| Area                 | What Rubick shows                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Whole cluster**    | Overview lists what is broken, each with its cause: a node that is down, then the last 24 hours, then the rest, worst first in each group. It shows up to 50 rows and counts what did not fit. Topology draws routes, Services, workloads and what they lean on. Traffic shows who calls whom, from Istio, Hubble, Beyla or Caretta. Audit applies over forty rules. Cost reads OpenCost, or prices you enter. Changes keeps what moved while Rubick was connected, for up to seven days. Audit lists what it could not check, and Changes marks the times it was not watching |
| **Workloads**        | Pods, Deployments, StatefulSets, DaemonSets, ReplicaSets, Jobs, CronJobs — with init containers as an ordered sequence, sidecars told apart from them, and CPU/memory over time                                                                                                                                                                                                                                                                                                                                                                                                |
| **Logs**             | Virtualised, multi-container, server-side filtering, repeat collapsing — and they open **where the answer is**: on a pod stuck in init, that means the failing container's previous run                                                                                                                                                                                                                                                                                                                                                                                        |
| **Shell**            | A real tab per pod whose session survives you looking elsewhere                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| **Network**          | Services, Ingresses, Endpoints and EndpointSlices, with the traffic chain above                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| **Gateway API**      | Gateways, all five route kinds, ListenerSets, classes and policies. A route says whether it is serving, and where it is not, which of the eight links between a listener and a pod broke — with the controller's own words. A route that attaches to a ListenerSet belongs to that set's Gateway and is judged there. A map draws the whole road; a probe from your machine answers what the cluster cannot                                                                                                                                                                    |
| **Storage & config** | PVs, PVCs, StorageClasses, ConfigMaps, Secrets — binary values shown as binary, private keys never revealed                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| **Custom resources** | Every CRD, with YAML editing and validation                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| **Helm**             | Releases, revisions, rollback, uninstall                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |

### Integrations

Detected ones need nothing from you — their CRDs are in the cluster or they are not. Configured ones need an address, and Rubick never goes looking for one.

| Integration       | What it gives you                                                                                                                                                                                                                            |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Routing**       | Traefik, ingress-nginx, Istio — hosts, rules and middleware read as routing. nginx annotations become sentences with the raw key beside each; a `configuration-snippet` is shown verbatim and never paraphrased                              |
| **Certificates**  | cert-manager — expiry wherever TLS is named, and the issuance chain when renewal fails                                                                                                                                                       |
| **Delivery**      | Argo CD and Flux — every object says whether it is delivered, from which revision, and whether your edit will survive                                                                                                                        |
| **Metrics**       | Prometheus — real history, disk fullness and network traffic, none of which `metrics.k8s.io` can answer. VictoriaMetrics speaks the same API and is asked for the subpath it serves it under, `/prometheus` or `/select/<tenant>/prometheus` |
| **Logs**          | Loki — so a crashed pod's logs outlive the pod                                                                                                                                                                                               |
| **Clouds**        | GKE, EKS, AKS node pools, machine types, zones and spot status, read from labels with no cloud account                                                                                                                                       |
| **Cloud ingress** | GKE Ingress, the AWS Load Balancer Controller and AGIC — the certificate none of them keeps in `spec.tls`, and one row per ALB rather than per Ingress, because `group.name` puts several namespaces on one                                  |
| **Local & nodes** | k3s, k3d and minikube — a local cluster reads as local rather than as the cloud its name imitates. Karpenter — nodes reported under the pool that made them, and no pool called spot on the strength of one node                             |

Adding one costs a folder and a line — see [CONTRIBUTING](CONTRIBUTING.md).

**Prometheus and Loki live in your cluster, and Rubick asks from your
machine.** So `http://prometheus.monitoring:9090` — the address every chart's
README gives you — resolves to nothing here: it is a name only the cluster
answers. Press **Find it in this cluster** in the connect dialog and Rubick
forwards a local port to the Service and fills the address in for you. It
picks the component that can answer a query, not the write path, and moves
the forward to a new pod when the old one is rolled. An Ingress hostname or a
LoadBalancer address works too, if you have one.

> **AWS and Azure are the least exercised paths here, and issues are very
> welcome.** Rubick is developed against a GKE cluster running Traefik and
> cert-manager, so those are the ones that get looked at every day. The EKS
> and AKS halves — ALB groups, `IngressClassParams`, ACM certificates, AGIC
> annotations, Workload ID — were built from the controllers' documented
> behaviour and covered with unit tests, not against a live cluster of either
> kind. If something reads wrong on yours, that is worth an issue even without
> a diagnosis: paste the objects and say what you expected. Being wrong about
> your cluster is the one thing this app is not allowed to be.

### Getting around

Every name you can go to is a link, with the gestures you expect: click to peek, middle-click for a background tab, shift for a foreground one. Tabs carry a route **and** a scope, so several clusters stay open side by side. Search reaches across clusters — `!cluster-name` aims it. Light and dark, and identity colouring that still works in greyscale or with colour blindness.

**English and Russian**, switched in Settings. What gets translated is the app's own words; what the cluster wrote does not. A kind is called `Pods` in both, a status stays `CrashLoopBackOff` because its colour is looked up by that string, and a controller's message is quoted rather than paraphrased — a translated error is the app putting words in your cluster's mouth.

<details>
<summary><b>More screenshots</b></summary>
<br>

<table>
<tr>
<td width="50%"><img src="docs/images/overview.webp" alt="The Overview page with 13 problems, each with its cause"><br><b>Overview</b>: what broke today above what has stood for days, each with its cause</td>
<td width="50%"><img src="docs/images/topology.webp" alt="A map of one namespace, red where a path stops"><br><b>Topology</b>: routes, Services, workloads and what they lean on</td>
</tr>
<tr>
<td><img src="docs/images/changes.webp" alt="What changed in a namespace, with a way back"><br><b>Changes</b>: what moved while Rubick was connected, with a way back</td>
<td><img src="docs/images/scale.webp" alt="The Scale dialog naming the autoscaler that will undo the change"><br><b>Before you act</b>: who will undo this, and how fast</td>
</tr>
<tr>
<td><img src="docs/images/audit.webp" alt="Audit findings by rule"><br><b>Audit</b>: a rule that could not be checked does not pass</td>
<td><img src="docs/images/cost.webp" alt="Cost per hour, per month and idle"><br><b>Cost</b>: a part without a price makes the total “at least”</td>
</tr>
</table>

</details>

## What it deliberately does not do

- **No invented price.** Cost comes from OpenCost or from prices you enter. A part without one is called not priced, and the total says “at least”.
- **No editing routes or renewing certificates.** Reading them well is a feature; writing them is a different one with a different blast radius — an ACME rate limit is five failures an hour.
- **No guessing.** If a name in a log line might be an object, it stays text. If an integration was never asked, the app says _not looked at_ rather than leaving a gap that reads as _nothing there_.

## Local MCP reader

Rubick can expose the same read-only cluster questions to a local MCP client
over stdio. It is off by default and requires an explicit kubeconfig context.
It never opens a network listener or offers apply, delete, exec, login or
credential-management tools.

```sh
Rubick mcp serve
```

The server provides `rubick_cluster_attention`, `rubick_object_story` and
`rubick_search`. Refused reads stay marked as unread, responses are bounded,
and private keys are withheld. Configure the MCP client to launch the command
as a local stdio process.

## Install

```sh
brew install --cask Dudude-bit/tap/rubick   # macOS
```

Or grab the build for your platform from [Releases](https://github.com/Dudude-bit/rubick/releases/latest). On Arch, [`rubick-kubernetes-bin`](https://aur.archlinux.org/packages/rubick-kubernetes-bin) is in the AUR, maintained by [@Prototik](https://github.com/Prototik) from the same `.deb` published here — thanks to him for it. There is no winget package: the Windows installers are unsigned, and winget installs are meant to run without a dialog in the way.

- **macOS** — signed with a Developer ID certificate and notarised by Apple, so it opens on a double-click.
- **Windows** — not signed, so SmartScreen will warn on the first launch. **More info → Run anyway**.
- **Linux** — `.deb`, `.rpm` and an `.AppImage` that needs nothing installed.

**What it talks to.** Your clusters, and GitHub for update checks. Nothing else: there is no analytics, no account and no crash reporting, and any integration you connect is an address you typed yourself.

**Requirements.** Kubernetes 1.21+ (EndpointSlices). Cloud login (EKS, GKE, AKS, OIDC, exec plugins) uses the same credentials `kubectl` does; **Settings → Clusters** shows each context, how it authenticates, and what is missing if it cannot.

### Editing YAML across sign-ins

For credentials that can change while a connection stays open, Rubick checks the Kubernetes account before opening an editor and again before writing. The API server must support `authentication.k8s.io/v1` SelfSubjectReview and allow that account to `create` `selfsubjectreviews.authentication.k8s.io`. Check with `kubectl auth whoami` using the same context and credentials. Permission to patch the object alone does not establish who is writing.

If the server does not support this API, denies access or cannot confirm the user, you can edit and copy a local draft as long as the original YAML can be read on the same connection. Connections through `kubectl proxy` also work in draft mode. If verification times out or the connection changes while opening the editor, reopen it once the connection is stable.

A direct connection with fixed credentials in an unchanged kubeconfig entry can still apply edits without account verification. Rubick saves revisions to disk only when it can verify both the account and the UID of the `kube-system` namespace.

Versions saved by Rubick 5.3.0 and earlier remain under `yaml_editor.history` in the local `k8s-gui/config.toml`. Those records lack verified ownership. Reusing a context name never adds them to the signed-in account’s History. Keep the configuration file private. It can contain credentials.

### Keeping Changes during a downgrade

Changes keeps the time reported by each Kubernetes Event. For the seven-day window, Rubick allows a cluster clock to run up to ten minutes ahead of the local write time. It records that local time in new event rows. If an older file is dated far in the future, Rubick checks each event and saves its retention date once, after a complete read. If the file cannot be updated yet, Rubick leaves it intact and keeps the first date separately for the same file contents. If neither write is possible, Rubick reports the gap. With saving off, Rubick only reads dates already saved. Reopening the journal does not restart the window.

New journal rows carry a recording ID and the cluster UID when known. This preserves ownership if the app stops before updating the index. Before appending a new owner’s rows, Rubick saves the change of owner and any confirmations or withdrawals for earlier sets.

If saving fails before the first append, Rubick retries for up to seven days while the app stays open. It keeps up to 20,000 changes, 10,000 warnings and 10,000 normal events in the retry queue and reports a gap if older rows are displaced. Turning saving off discards queued rows. A failure during or after an append can mean some rows were written, so Rubick records a gap and does not replay the batch. If the last line is unfinished, the next row starts a new segment.

If Rubick cannot read one segment, it shows the rows it could read and reports the gap. It still applies the time and size limits to segments it can verify. When the journal folder is writable, new rows go into a separate private set of segments. Rubick reads the sets together when you reopen the cluster. Keep every subfolder with the journal. If the size cannot be measured, Settings reports the error and still offers **Clear**, which removes all sets.

Rubick 5.3.0 and older cannot read these separate sets. They discard whole segments by file modification time and can silently delete recent events when the cluster clock runs ahead. The current version tries to preserve a small clock difference in the file time. If the disk cannot store it, Rubick logs a warning and continues saving. A later write by an older build can still reset that time.

If you keep Changes between launches, quit Rubick completely before switching versions. Run the older build in a separate OS user profile with its own local data. To use the same profile temporarily, isolate the journal first.

1. Find `k8s-gui/timeline` under `~/Library/Application Support` on macOS, `%LOCALAPPDATA%` on Windows or `$XDG_DATA_HOME` on Linux (normally `~/.local/share`, inside the sandbox for Flatpak). If there is no journal, there is nothing to move.
2. Make a private backup outside that directory. Preserve file times and permissions. Verify that the relative paths, file sizes, modification times and SHA-256 checksums match. Rename the original directory to an unused sibling name before starting the older build. It will start a separate journal.
3. Before returning, quit the older build and set its journal aside separately. Restore the original directory under its original name only if the cluster identities still match and you have not cleared the history or disabled retention. Never merge the files. Each journal has its own sequence numbers.

The original retention window still applies. Protect backup copies like the journal itself and remove them when they expire or when you clear history.

## Development

```bash
mise install   # Bun, Node, Rust
bun install    # the Tauri CLI comes with it
make dev       # run it
make build     # package it
```

Needs [Bun](https://bun.sh) 1.3+, Rust 1.91+, and the [Tauri prerequisites](https://tauri.app/start/prerequisites/) for your platform.

```bash
bunx tsc --noEmit                                     # types
bun run lint                                          # oxlint, zero warnings
bun run test                                          # frontend tests
cargo test --workspace                                # Rust tests
```

A block of lint rules keeps the codebase from drifting back, and each fails the commit: colours must be role tokens and no component may branch on the theme; nothing outside `src/ui/integrations/` may name a vendor; polling rates go through `useLiveQuery` rather than a hand-written interval; a `StatusBadge` keeps the untranslated status, because its colour is a table lookup; and `<select>` comes from `components/ui`, because the native one is painted by the OS and ignores the theme. [CONTRIBUTING](CONTRIBUTING.md) says why each exists.

Idle polling was measured and cut 77% — from ~895 to ~205 API requests a minute — so leaving the window open does not tax the cluster. A query that has slowed down says so rather than showing a stale number under a live badge.

**Built with** Tauri 2, Rust and [kube-rs](https://kube.rs); React 19, TypeScript, TanStack Query, CodeMirror, xterm.js and Recharts.

## Asking something

[Discussions](https://github.com/Dudude-bit/rubick/discussions) is the place
for a question, for carrying on after an issue is closed, and for an idea that
has not taken shape yet. Answers there stay searchable for whoever hits the
same thing next. A bug or a feature with a clear shape is still an
[issue](https://github.com/Dudude-bit/rubick/issues).

## License

GPL-3.0-or-later — see [LICENSE](LICENSE).

Fork it, change it; ship the source with it. Running the
app is not distribution, so using it — at home or across a company — carries
no obligation at all. Releases up to 3.1.0 were MIT and stay MIT:
[LICENSE-HISTORY.md](LICENSE-HISTORY.md) has the details.
