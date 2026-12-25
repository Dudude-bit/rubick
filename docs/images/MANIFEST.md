# README screenshots

Every image is a capture of Rubick 5.3.0, the released amd64 `.deb`, running against a
throwaway k3s 1.35 cluster named `shop`. Captured 2026-12-25. The website shows the same
captures, in English and in Russian, from `src/website/public/images/`.

The app ran on Linux and was told it was on macOS, so it drew the title bar it draws there. The
three window buttons were added over that title bar. Nothing else was changed.

The `broken` namespace comes from `src/website/public/broken.yaml`, which anyone can apply to a
cluster of their own. The `shop` namespace held a small online shop with its own faults. A
Prometheus with OpenCost's series answered for the usage and cost pages.

| File                | What it shows                                                                             | What produced it                                                          |
| ------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `pod-crash.webp`    | A pod in `CrashLoopBackOff`: the exit code, then the container's last log line            | `broken/checkout` starts without `PAYMENT_KEY`                            |
| `service-path.webp` | A Service with ready pods and no endpoint, the path to it, and the sentence that says why | `broken/api` asks for `targetPort: htp`, which no container declares      |
| `overview.webp`     | Every problem in the cluster, worst first                                                 | Both namespaces                                                           |
| `topology.webp`     | The map of one namespace, red where a path stops                                          | `broken`                                                                  |
| `changes.webp`      | Changes in one namespace, with the gaps nobody watched                                    | Two rollouts, a replica count, a Secret and a ConfigMap changed in `shop` |
| `scale.webp`        | The Scale dialog naming the autoscaler that will undo the change                          | `shop/search` has an autoscaler with bounds 2 and 4                       |
| `audit.webp`        | Audit findings by rule, and one rule that was not checked                                 | `shop`                                                                    |
| `cost.webp`         | Cost per hour, per month and idle                                                         | OpenCost's series in Prometheus                                           |
