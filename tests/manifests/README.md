# Rubick Test Manifests

Fixtures that put one of everything Rubick can display into a cluster, so a
feature can be checked against a real object rather than a screenshot.

## Quick start

```bash
# Create everything
kubectl apply -f comprehensive-test.yaml

# Check it came up
kubectl get all -n k8s-gui-test

# Remove everything
kubectl delete -f comprehensive-test.yaml
kubectl delete pv k8s-gui-test-pv
```

## What it creates

### Namespace

- `k8s-gui-test` — everything below lives here, so cleanup is one delete

### Configuration

| Resource  | Name                    | What it exercises                          |
| --------- | ----------------------- | ------------------------------------------ |
| ConfigMap | `app-config`            | Plain key-value data                       |
| ConfigMap | `nginx-config`          | Multi-line values (nginx.conf, index.html) |
| Secret    | `app-secrets`           | An Opaque secret holding credentials       |
| Secret    | `docker-registry-creds` | kubernetes.io/dockerconfigjson             |
| Secret    | `tls-secret`            | kubernetes.io/tls                          |

### Storage

| Resource              | Name              | What it exercises |
| --------------------- | ----------------- | ----------------- |
| PersistentVolume      | `k8s-gui-test-pv` | hostPath PV (1Gi) |
| PersistentVolumeClaim | `data-pvc`        | A claim (500Mi)   |

### Workloads

| Resource    | Name            | Replicas | What it exercises                              |
| ----------- | --------------- | -------- | ---------------------------------------------- |
| Deployment  | `frontend`      | 2        | nginx with a ConfigMap volume                  |
| Deployment  | `backend`       | 3        | http-echo, env drawn from ConfigMap and Secret |
| Deployment  | `worker`        | 2        | busybox writing a steady log                   |
| StatefulSet | `redis`         | 3        | Ordered pods with volumeClaimTemplates         |
| DaemonSet   | `log-collector` | \*       | One pod per node                               |
| Job         | `db-migration`  | -        | Runs once and finishes                         |
| CronJob     | `backup-job`    | -        | Every five minutes                             |

### Standalone pods

| Name          | Containers                      | What it exercises                     |
| ------------- | ------------------------------- | ------------------------------------- |
| `debug-pod`   | main (nginx), sidecar (busybox) | Logs, exec and port-forward           |
| `failing-pod` | failing                         | Crashes every ten seconds, on purpose |
| `init-pod`    | init-wait, main                 | An init container                     |

### Network

| Resource  | Name                | Type                 | What it exercises                                |
| --------- | ------------------- | -------------------- | ------------------------------------------------ |
| Service   | `frontend`          | ClusterIP            | The ordinary case                                |
| Service   | `backend`           | ClusterIP            | The ordinary case                                |
| Service   | `frontend-nodeport` | NodePort             | Port 30080                                       |
| Service   | `backend-lb`        | LoadBalancer         | External access                                  |
| Service   | `redis-headless`    | ClusterIP (headless) | Backs the StatefulSet                            |
| Service   | `external-api`      | ExternalName         | api.example.com                                  |
| Service   | `external-db`       | ClusterIP            | Fronts hand-written endpoints                    |
| Ingress   | `main-ingress`      | -                    | With TLS, paths / and /api                       |
| Ingress   | `api-ingress`       | -                    | No TLS, with a path rewrite                      |
| Endpoints | `external-db`       | -                    | Written by hand rather than by the control plane |

#### NetworkPolicies

Six of them, because the shape of one and its effect come apart. Each row is a
reading the list page has to get right on its own.

| Name                  | What it exercises                                                    |
| --------------------- | -------------------------------------------------------------------- |
| `deny-all-ingress`    | `podSelector: {}` — every pod here, the widest a policy gets         |
| `allow-from-anywhere` | `ingress: [{}]` — one character from the row above and its opposite  |
| `selects-nothing`     | a typo'd label: accepted, listed, and in front of nothing            |
| `intersection-peer`   | two selectors in ONE peer, which is an AND                           |
| `union-peers`         | the same two as two peers, which is an OR and much wider             |
| `egress-to-cidr`      | egress only, a CIDR with an `except` hole, and silence about ingress |

## Draining a node

`drain-scene.yaml` and `drain-kind.yaml` are separate, because draining wants a
node it is allowed to empty and a second one to be the control plane.

```bash
kind create cluster --config tests/manifests/drain-kind.yaml
kubectl apply -f tests/manifests/drain-scene.yaml
K8S_GUI_DRAIN_CONTEXT=kind-rubick-drain \
  cargo test --test live live_drain:: -- --ignored --nocapture
```

Every specimen is there for a rule that is otherwise unobservable:

|                        | why it is in the scene                                                                                                                       |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `held` ×2 + `held-pdb` | a budget with nothing spare — eviction is refused 429 forever                                                                                |
| `movable`              | no budget, so it has to actually leave                                                                                                       |
| `scratchy`             | an `emptyDir`, out of the set unless asked for                                                                                               |
| `lonely`               | no controller, out of the set unless asked for                                                                                               |
| `stubborn`             | tolerates the cordon, so its replacement lands back on the node — without it, "the drain does not chase its own replacements" cannot be seen |
| `slowpoke`             | ignores SIGTERM, so "accepted" and "gone" are 25s apart and a premature "drained" is measurable                                              |

`drained_means_the_pods_are_gone` drains the node completely, which `held-pdb`
would forbid forever — delete the budget first:

```bash
kubectl delete pdb held-pdb -n draintest
```

## What there is to check

## KEDA scaling diagnosis

The end of `k8s-gui-all.yaml` contains a self-contained KEDA-shaped block. It
serves the four CRDs without an operator and includes healthy, paused and
failing scalers, a named HPA and both namespaced and cluster authentication
objects. The live harness applies only this block and removes it on exit.

`make apply-test-manifests` applies the External Secrets and KEDA CRDs first,
waits for each to become `Established`, and then applies the objects. It
refuses an existing CRD unless it carries the matching fixture label
`rubick.dudude-bit.dev/fixture=keda` or
`rubick.dudude-bit.dev/fixture=external-secrets`. The live KEDA harness is
stricter and refuses any pre-existing KEDA CRD because it removes the fixture
on exit.

For an older Rubick checkout that created the three External Secrets fixture
CRDs before labels were added, the Make target verifies their exact fixture
shape and adds the `external-secrets` label before continuing. Any other
unlabelled or differently labelled CRD is refused and left untouched.

Run this test only against a fresh, dedicated kind context. The harness refuses
to run when any KEDA CRD already exists because it deletes the fixture on exit.
From a clean checkout, install dependencies and build the frontend first so
Tauri has `dist/` available. The `make test` target performs this build before
Cargo tests, while the direct command below does not:

```bash
bun install
bun run build
```

Create a separate context first, or choose another new cluster name if this one
already exists:

```bash
kind create cluster --name rubick-keda
kubectl --context kind-rubick-keda create namespace k8s-gui-test \
  --dry-run=client -o yaml | kubectl --context kind-rubick-keda apply -f -
K8S_GUI_INIT_CONTEXT=kind-rubick-keda K8S_GUI_INIT_NAMESPACE=k8s-gui-test \
  cargo test -p k8s-gui --test live keda:: -- --ignored --nocapture --test-threads=1
```

Trigger metadata and authentication fields contain credential-shaped sentinels
on purpose. They must be absent from every converted object handed to the UI.

### Lists

- [ ] Pods — several states at once (Running, CrashLoopBackOff, Init)
- [ ] Deployments — different replica counts
- [ ] StatefulSets — ordered pods (redis-0, redis-1, redis-2)
- [ ] DaemonSets — one pod per node
- [ ] Jobs — completed and running
- [ ] CronJobs — scheduled
- [ ] Services — every type (ClusterIP, NodePort, LoadBalancer, ExternalName, headless)
- [ ] Ingresses — with TLS and without
- [ ] ConfigMaps — plain and multi-line
- [ ] Secrets — every type (Opaque, dockerconfigjson, tls)
- [ ] PersistentVolumes — cluster-scoped
- [ ] PersistentVolumeClaims — bound and pending
- [ ] Endpoints — control-plane written and hand-written

### Detail pages

- [ ] Pod — containers, volumes, environment
- [ ] Deployment — replicas, strategy, conditions
- [ ] Service — endpoints, selector
- [ ] Ingress — rules, TLS, backends

### Actions

- [ ] **Logs** — `debug-pod` has two containers writing
- [ ] **Shell** — `debug-pod` (nginx and busybox)
- [ ] **Port forward** — `debug-pod:80`, `backend:8080`
- [ ] **Scale** — the `frontend` and `backend` deployments
- [ ] **Restart** — any deployment
- [ ] **Delete** — any object
- [ ] **View YAML** — every kind
- [ ] **Edit YAML** — ConfigMaps, Secrets, Deployments
- [ ] **Reveal values** — `app-secrets`
- [ ] **Copy keys** — Secrets

### Events

- [ ] Ordinary events — creation and scheduling
- [ ] Warning events — `failing-pod` crashing

### Filters

- [ ] Namespace — `k8s-gui-test`
- [ ] Label selector — `app=k8s-gui-test`
- [ ] Status — Running, Pending, Failed
- [ ] Service type — ClusterIP, NodePort, LoadBalancer
- [ ] Secret type — Opaque, tls, dockerconfigjson

---

## Helm

### Install some releases

```bash
# The script does all of the below
./helm-test.sh

# Or by hand:
helm repo add bitnami https://charts.bitnami.com/bitnami
helm repo update

helm install redis-test bitnami/redis -n helm-test --create-namespace \
    --set architecture=standalone --set auth.enabled=false \
    --set master.persistence.enabled=false

helm install nginx-test bitnami/nginx -n helm-test \
    --set replicaCount=2 --set service.type=ClusterIP
```

### In Rubick

Open **Helm** in the sidebar and check:

- [ ] The release list, filtered by namespace
- [ ] Statuses (deployed, pending-install, failed)
- [ ] A release's own page
- [ ] Revision history
- [ ] Rollback, once there is more than one revision
- [ ] Uninstall, with its confirmation

### Clean up

```bash
helm uninstall redis-test nginx-test -n helm-test
kubectl delete namespace helm-test
```

---

## Custom resources (Traefik, Istio, cert-manager, External Secrets)

### Install the definitions

```bash
# The CRDs alone — no controllers, so nothing acts on these objects
kubectl apply -f crds-traefik-istio.yaml
kubectl apply -f external-secrets-crds.yaml
# KEDA's four CRDs are kept separate because the live harness owns their cleanup.
kubectl apply -f keda-crds.yaml
```

### Create some objects

```bash
kubectl apply -f crd-resources-test.yaml
```

When installed manually, remove the disposable definitions with
`kubectl delete --ignore-not-found -f external-secrets-crds.yaml` and
`kubectl delete --ignore-not-found -f keda-crds.yaml`. The live harness deletes
only CRDs it installed itself.

### What that creates

| CRD group               | Resources                                              |
| ----------------------- | ------------------------------------------------------ |
| **traefik.io**          | IngressRoute, Middleware, TraefikService               |
| **networking.istio.io** | VirtualService, DestinationRule, Gateway, ServiceEntry |
| **cert-manager.io**     | Certificate, ClusterIssuer                             |
| **external-secrets.io** | ExternalSecret, SecretStore, ClusterSecretStore        |

Nothing reconciles them, so every `status` is whatever the manifest says —
enough to check how the app renders them, not enough to judge behaviour.

The External Secrets fixtures follow the same rule. `payments-sync` is ready,
`payments-failing` carries a failing `Ready` condition, and
`external-secret-waiting` references the missing `missing-payments` Secret so
the kubelet writes the real missing-Secret event. Provider URLs and all Secret
values are fixture sentinels and must never appear in the app.

### In Rubick

Open **CRDs** and check:

- [ ] Every CRD in the cluster is listed
- [ ] Filtering by group (traefik.io, networking.istio.io)
- [ ] The objects inside a CRD
- [ ] An object's own page (YAML, metadata)

### Clean up

```bash
kubectl delete -f crd-resources-test.yaml
kubectl delete -f crds-traefik-istio.yaml
```

---

## Loki (the `logs.history` capability)

`loki-stack.yaml` brings up Loki (single binary, filesystem, 72h retention) and
Promtail beside the demo Prometheus in the `monitoring` namespace. This is what
the log viewer reads once a pod is gone: `--previous` gives exactly one earlier
run, and only while the pod object still exists.

```bash
# Before installing: Promtail opens an inotify instance per directory
sudo sysctl -w fs.inotify.max_user_instances=1024

kubectl apply -f loki-stack.yaml
kubectl -n monitoring rollout status deploy/loki

# The address for Settings -> Integrations -> Loki -> Connect
echo "http://$(kubectl get node -o jsonpath='{.items[0].status.addresses[0].address}'):30310"

kubectl delete -f loki-stack.yaml   # remove it
```

The app queries on the `namespace` and `pod` labels (see
`src/ui/integrations/loki/queries.ts`). If your Promtail or Alloy renames them,
the viewer says which labels it tried rather than showing an empty panel.

---

## Audit (`audit.yaml`)

One object for each rule Audit judges, in `audit-test`, and a namespace
that breaks none, `audit-clean`. Some pods never start: Audit judges
templates, and those are what the file is for.

```bash
kubectl apply -f audit.yaml
kubectl delete ns audit-test audit-clean && kubectl delete clusterrolebinding audit-test-admin
```

`audit-reader` is a ServiceAccount with rights in both namespaces and no
PodDisruptionBudgets in `audit-test`; `kubectl create token audit-reader -n audit-test`
makes a token for a kubeconfig user that sees Audit say "not checked".

`audit-upgrade.yaml` adds two Helm releases to `audit-test`, stored the way
Helm 3 stores them: `legacy-web` names versions Kubernetes removed (High) and
`moved-on` dropped its old one in the deployed revision (nothing).
`audit-upgrade-1.31.yaml`, on a 1.31 cluster or older, writes a FlowSchema
through `flowcontrol.apiserver.k8s.io/v1beta3`, which 1.32 removes (Medium).
`audit-reader` may not list Secrets, so for it the releases are not checked.
`audit-upgrade-crd.yaml` adds a CRD whose `v1alpha1` is served and marked
deprecated (Low; Medium once `storedVersions` names it, the patch is in the
file) and a CronTab written at that version.

```bash
kubectl apply -f audit-upgrade.yaml
kubectl -n audit-test delete secret -l owner=helm
```

## Troubleshooting

### The StatefulSet stays pending

Usually there is no default StorageClass:

```bash
kubectl get sc
# If that is empty, make a local one:
kubectl apply -f - <<EOF
apiVersion: storage.k8s.io/v1
kind: StorageClass
metadata:
  name: standard
provisioner: kubernetes.io/no-provisioner
volumeBindingMode: WaitForFirstConsumer
EOF
```

### The LoadBalancer stays pending

Expected on a local cluster (minikube, kind, k3d) — nothing is there to assign
an address. For minikube, `minikube tunnel` provides one.

### The Ingress does nothing

Check that a controller is installed:

```bash
# minikube
minikube addons enable ingress

# kind
kubectl apply -f https://raw.githubusercontent.com/kubernetes/ingress-nginx/main/deploy/static/provider/kind/deploy.yaml
```

k3d ships Traefik as its controller, so nothing extra is needed there.

### Helm releases do not appear

1. Check the Helm CLI is on PATH: `helm version`
2. Check the release secrets exist: `kubectl get secrets -l owner=helm --all-namespaces`
3. If the secrets are there and the releases are not, the app's log will say why

### CRDs do not appear

1. Check they were created: `kubectl get crds`
2. Check your context is allowed to list them
