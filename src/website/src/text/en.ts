export const en = {
  meta: {
    "/": {
      title: "Desktop Kubernetes client that opens on the cause | Rubick",
      description:
        "A free Kubernetes GUI for macOS, Windows and Linux. A broken pod opens on its cause: what exited, with which code, and its last log line. No account.",
      headline: "Every crash leaves a last line.",
    },
    "/compare": {
      title: "Kubernetes clients compared on one broken cluster | Rubick",
      description:
        "Freelens, Headlamp, Radar and Rubick on the same broken objects, 25 December 2026. What each one says, quoted, with versions and the manifest.",
      headline: "One broken cluster, four clients.",
    },
    "/vs/radar": {
      title: "Radar alternative for Kubernetes: Rubick vs Radar",
      description:
        "Rubick vs Radar: two free Kubernetes clients that name what is broken. Where Radar is ahead, where Rubick is, and how both read the same cluster.",
      headline: "Rubick vs Radar",
    },
    "/vs/headlamp": {
      title: "Desktop alternative to Headlamp: Rubick vs Headlamp",
      description:
        "Rubick vs Headlamp: a web UI your team shares and a desktop client on your machine. What each says about the same broken cluster.",
      headline: "Rubick vs Headlamp",
    },
    "/vs/k9s": {
      title: "k9s alternative with a desktop UI: Rubick vs k9s",
      description:
        "Rubick vs k9s: a desktop app and a terminal UI. What each is best at, and why most people should have k9s installed either way.",
      headline: "Rubick vs k9s",
    },
    "/vs/lens": {
      title: "Free Lens alternative for Kubernetes: Rubick vs Lens",
      description:
        "Rubick vs Lens: licence, price, account and what each shows. Lens is a commercial IDE with support behind it, Rubick is a free client with no account.",
      headline: "Rubick vs Lens",
    },
    "/delivery": {
      title: "Will Argo CD, Flux or an HPA revert your edit? | Rubick",
      description:
        "Who puts a change back, and how soon. The sentences Rubick shows before you edit an object that an autoscaler, Argo CD or Flux also writes to.",
      headline: "Will your edit survive?",
    },
    "/certificates": {
      title: "cert-manager: a valid certificate for the wrong host | Rubick",
      description:
        "A certificate can be valid and still not cover your host. How Rubick reads cert-manager: hosts, renewal dates, and the challenge where issuing stopped.",
      headline: "Valid, for somebody else.",
    },
  },

  what: "Kubernetes client",
  lost: "404, no such page",

  nav: {
    label: "Site",
    home: "Rubick, home",
    paths: "How it works",
    compare: "Compare",
    download: "Download",
    language: "Русский",
    languageShort: "RU",
  },

  hero: {
    title: "Every crash leaves a last line. Rubick puts it first.",
    lead: "A free desktop client for Kubernetes. This cube is a cluster with five things broken in it. Click one and see what Rubick shows.",
    download: "Download for {os}",
    others: "Other systems",
    pick: "Broken objects in the demo cluster",
    news: {
      hint: "Drag a layer. Click a healthy pod to delete it.",
      deleted: "pod/{about} deleted by you",
      created: "ReplicaSet created a new pod/{about}",
      turned: "layers you turned: {about}",
      healed: "The controller put everything back.",
    },
    cases: {
      crash: {
        status: "CrashLoopBackOff",
        line: "FATAL: PAYMENT_KEY is not set",
        shot: "The pod page in Rubick: app exited (exit 1, Error), after running 1s. Its last line: FATAL: PAYMENT_KEY is not set.",
      },
      memory: {
        status: "OOMKilled",
        line: "killed: over its 48Mi of memory",
        shot: "The pod page in Rubick: image-resizer exited (exit 137, OOMKilled): killed for using more memory than its 48Mi limit, after running 4s.",
      },
      image: {
        status: "ImagePullBackOff",
        line: "cannot reach the image registry",
        shot: "The pod page in Rubick: newsletter cannot start: the node cannot reach the registry for registry.shop.example/newsletter:1.9.0-rc.",
      },
      pending: {
        status: "Pending",
        line: "no node has enough free cpu",
        shot: "The pod page in Rubick: its 1 node does not take this pod: 1 node lacks the free cpu it requests.",
      },
      port: {
        status: "no endpoints",
        line: "nobody here has a port named htp",
        shot: "The Service page in Rubick: no container declares the port the Service asks for (targetPort: htp), so nothing is published.",
      },
    },
  },

  stage: {
    sound: "Sound",
    pause: "Pause the animation",
  },

  paths: {
    title: "See where a request stops.",
    lead: "One Ingress, four paths, three of them broken. Pick a path and watch where the request falls off.",
    pick: "Paths of the Ingress",
    nodes: {
      ready: "3 of 3 ready",
      none: "0 of 1 ready",
      missing: "does not exist",
    },
    verdicts: [
      "Reaches three pods.",
      "No container declares the port the Service asks for (targetPort: htp), so nothing is published.",
      "1 pod carries app=checkout, and it is not ready: app exited (exit 1, Error), after running 1s.",
      "No Service named api-v2 in this namespace.",
    ],
  },

  guard: {
    title: "You are not the only one editing.",
    lead: "Change the replicas and see who puts them back. Rubick names them while the dialog is still open.",
    pick: "Who else writes to the Deployment",
    names: { hpa: "Autoscaler", argo: "Argo CD", flux: "Flux" },
    says: {
      hpa: "The autoscaler search will put this number back. It keeps this between 2 and 4 and re-reads its metrics about every fifteen seconds.",
      argo: "Argo self-heals this Application: an edit made here is put back on its next comparison, within about five minutes.",
      flux: "apps re-applies its manifests every 10m, so an edit here is undone on the next pass.",
    },
    you: "you",
    less: "One replica fewer",
    more: "One more replica",
    idle: "Time here runs faster than in a cluster.",
    link: "All the cases",
  },

  matrix: {
    title: "One broken cluster, four clients.",
    lead: "The same objects in the current release of each, on 25 December 2026. Press a cell to read what it said.",
    problem: "Problem",
    rows: [
      {
        id: "crash",
        name: "A pod crashes on start",
        cells: ["Running", "Error", "exit code", "last log line"],
      },
      {
        id: "port",
        name: "A Service asks for a wrong port",
        cells: ["no comment", "no comment", "names it", "names it"],
      },
      {
        id: "backend",
        name: "An Ingress points nowhere",
        cells: ["no comment", "no comment", "names it", "names it"],
      },
      {
        id: "scale",
        name: "An autoscaler owns the replicas",
        cells: ["silent", "silent", "blocks it", "warns"],
      },
    ],
    link: "All the answers, and the manifest to check them",
  },

  views: {
    title: "The whole cluster in one window.",
    pick: "Pages of the app",
    items: {
      overview: {
        name: "Overview",
        line: "What is broken in the cluster, each with its cause. What broke today comes above what has stood for days.",
        shot: "The Overview page in Rubick: a list of problems, each with its cause in red.",
      },
      changes: {
        name: "Changes",
        line: "What moved while Rubick was open, with a way back. Dashed lines are the minutes nobody watched.",
        shot: "The Changes page in Rubick: the checkout image going from 2.14.1 back to 2.14.0 with a link to undo it, a Secret key marked as changed with its value not kept, and a dashed line that says Not observed.",
      },
      topology: {
        name: "Topology",
        line: "Routes, Services, workloads and what they lean on. Red is where a path stops.",
        shot: "The Topology page in Rubick: one Ingress leading to four Services, three of them outlined in red, and on to the pods, ConfigMaps, Secret and volume behind them.",
      },
      audit: {
        name: "Audit",
        line: "Over forty rules. A rule that could not be checked does not pass.",
        shot: "The Audit page in Rubick: findings by rule with severity, category and the number of objects each one touches.",
      },
      cost: {
        name: "Cost",
        line: "Per hour, per month and idle. When a part has no price, the total says “at least”.",
        shot: "The Cost page in Rubick: cost per hour, per month and idle for the demo cluster, then a table by namespace.",
      },
      scale: {
        name: "Scaling",
        line: "Who will undo the change, before you make it. The bounds can be changed right there.",
        shot: "The Scale dialog in Rubick for Deployment shop/search. In amber: The autoscaler search will put this number back. Below it, fields to change the autoscaler’s own bounds.",
      },
    },
  },

  more: {
    title: "And the rest.",
    search: "Search the features",
    hint: "logs, drain, helm, argo",
    nothing: "Nothing here by that name.",
    items: [
      {
        id: "logs",
        name: "Logs",
        says: "Several containers at once, repeats collapsed.",
        also: "loki tail previous",
        href: "",
      },
      {
        id: "shell",
        name: "Shell and files",
        says: "A tab per pod, and a file browser where there is no shell.",
        also: "exec terminal copy download",
        href: "",
      },
      {
        id: "search",
        name: "Search",
        says: "Ctrl+K finds every kind, across clusters.",
        also: "palette contexts",
        href: "",
      },
      {
        id: "gateway",
        name: "Gateway API",
        says: "All five route kinds, with the broken link named.",
        also: "httproute grpcroute listener",
        href: "",
      },
      {
        id: "kinds",
        name: "Any kind",
        says: "Your CRDs included, with YAML editing and validation.",
        also: "crd custom resources manifest",
        href: "",
      },
      {
        id: "drain",
        name: "Delete and drain",
        says: "The cascade is listed first. A drain respects the budget.",
        also: "node pdb cordon",
        href: "",
      },
      {
        id: "access",
        name: "Access",
        says: "A button the cluster would refuse says why.",
        also: "rbac roles permissions secrets private key",
        href: "",
      },
      {
        id: "helm",
        name: "Helm",
        says: "Releases, revisions, rollback and uninstall.",
        also: "chart",
        href: "",
      },
      {
        id: "traefik",
        name: "Traefik",
        says: "Hosts, rules and middleware read as routing.",
        also: "ingress",
        href: "",
      },
      {
        id: "nginx",
        name: "ingress-nginx",
        says: "Annotations become sentences, with the raw key beside them.",
        also: "ingress",
        href: "",
      },
      {
        id: "istio",
        name: "Istio",
        says: "Hosts, gateways and the services behind them.",
        also: "mesh virtualservice ingress",
        href: "",
      },
      {
        id: "argo",
        name: "Argo CD",
        says: "Who delivered an object, and whether your edit survives.",
        also: "gitops application",
        href: "/delivery",
      },
      {
        id: "flux",
        name: "Flux",
        says: "What is reconciling, what is suspended, and since when.",
        also: "gitops kustomization",
        href: "/delivery",
      },
      {
        id: "certificates",
        name: "cert-manager",
        says: "Expiry wherever TLS is named, and where issuing stopped.",
        also: "tls certificate acme",
        href: "/certificates",
      },
      {
        id: "cilium",
        name: "Cilium",
        says: "Which policies select an endpoint, and which were rejected.",
        also: "hubble networkpolicy ebpf",
        href: "",
      },
      {
        id: "databases",
        name: "CloudNativePG, ScyllaDB",
        says: "Database clusters shown as what they are.",
        also: "postgres operator",
        href: "",
      },
      {
        id: "clouds",
        name: "GKE, EKS, AKS, Karpenter",
        says: "Node pools and spot status, with no cloud account.",
        also: "google aws azure nodes",
        href: "",
      },
      {
        id: "metrics",
        name: "Prometheus, Loki, OpenCost",
        says: "History, old logs and prices, once you give the address.",
        also: "metrics grafana victoriametrics",
        href: "",
      },
    ],
  },

  mistakes: {
    title: "What we got wrong.",
    lead: "Rubick asks you to believe what it says about your cluster, so its own mistakes stay on the page.",
    rows: [
      {
        date: "25 December 2026",
        said: "“Most dashboards call a crashing pod Running.”",
        true: "This page said so for months. Then we installed them and looked: one of three does. The pages built on that line are gone, and the comparison above took their place.",
        href: "",
        link: "",
      },
      {
        date: "18 November 2026",
        said: "Cost and a whole-cluster map were on our list of features we were proud not to have.",
        true: "Then a user showed us Radar and asked for the same. 5.1 shipped both.",
        href: "/issues/331",
        link: "Issue #331",
      },
      {
        date: "4 September 2026",
        said: "Rubick itself treated a crash-looping pod as Running in three places.",
        true: "The port forwarder, the builder and the side panel had each kept their own idea of the status. Now there is one.",
        href: "/pull/110",
        link: "Pull request #110",
      },
      {
        date: "20 August 2026",
        said: "Seven-day certificates were shown as almost expired from the day they were issued.",
        true: "The warning started at fourteen days for everybody. It now follows the certificate’s own lifetime.",
        href: "/issues/68",
        link: "Issue #68",
      },
    ],
    report: "Show us the next one",
  },

  install: {
    title: "The Kubernetes client that stays on your machine.",
    size: "{n}\u00a0MB",
    lead: "It talks to your clusters, and to GitHub to check for updates. There is nothing else to talk to.",
    releases: "Every version, with signatures",
    systems: "Operating system",
    latest: "latest",
    macos: {
      arm: "Apple silicon",
      intel: "Intel",
      note: "Signed with a Developer ID certificate and notarised by Apple.",
    },
    windows: {
      installer: "Installer",
      note: "The installer is not signed, so SmartScreen will warn you on first launch. Choose More info, then Run anyway. Better you hear it here than from the dialog.",
    },
    linux: {
      appimage: "Needs nothing installed",
      deb: "Debian, Ubuntu",
      rpm: "Fedora, openSUSE",
      flatpak: "RHEL 8 and other old systems",
      arch: "On Arch it is {package} in the AUR, kept by {who}. Thank you.",
      old: "RHEL 8, AlmaLinux 8 and Rocky 8 need the Flatpak: their WebKitGTK and glibc are too old for the rest.",
    },
    copy: "Copy",
    copied: "Copied",
  },

  footer: {
    compare: "Compare",
    all: "Four clients, one cluster",
    vs: "Rubick vs {name}",
    integrations: "Integrations",
    delivery: "Argo CD and Flux",
    certificates: "Certificates",
    add: "Add one",
    project: "Project",
    releases: "Releases",
    security: "Security",
    receipt: {
      text: "This site ships {js} KB of JavaScript, {css} KB of CSS and {fonts} KB of fonts. It sets no cookies and loads nothing from third parties; the one outside request asks GitHub for the current version.",
      pending: "Sizes are measured when the site is built.",
    },
  },

  notFound: {
    title: "This page does not exist.",
    lead: "We checked. Nothing on this site answers to {path}.",
    path: "this address",
    back: "Go back",
    home: "Start over",
    exist: "Pages that do exist",
  },

  compare: {
    title: "One broken cluster, four clients.",
    lead: "On 25 December 2026 we applied one manifest to a throwaway k3s 1.35 cluster and opened it in the current release of four free clients. Below is what each one says about the same four problems, quoted.",
    tested: "Freelens 2.2.0, Headlamp 0.47.0, Radar 1.24.2, Rubick 5.3.0.",
    cases: [
      {
        id: "crash",
        title: "A pod that crashes every time it starts",
        fact: "The container says why, exits with code 1, and by now has done it nine times.",
        answers: [
          {
            who: "Freelens",
            quote: "Running",
            note: "In green, in the list and on the pod’s own page. A warning triangle stands beside the name, and the exit code is further down the page.",
          },
          {
            who: "Headlamp",
            quote:
              "Pod status: Error. Review the container logs and the warning events below to find the cause.",
            note: "",
          },
          {
            who: "Radar",
            quote:
              'CrashLoopBackOff: container "app" is in a restart loop: 9 restarts, last exit code 1 (Error)',
            note: "",
          },
          {
            who: "Rubick",
            quote: "app exited (exit 1, Error), after running 1s.",
            line: "Its last line: FATAL: PAYMENT_KEY is not set",
            note: "",
          },
        ],
        verdict:
          "All four know something is wrong. Rubick is the one that prints what the container said before it died. In the other three that is a trip to the logs, and to the previous run’s logs at that.",
      },
      {
        id: "port",
        title: "A Service that asks for a port nobody declares",
        fact: "The Service says targetPort: htp. The containers call the port http.",
        answers: [
          {
            who: "Freelens",
            quote: "80:htp/TCP",
            note: "Status Active. The port is listed without comment.",
          },
          {
            who: "Headlamp",
            quote: "",
            note: "Lists the pods as Running and the endpoint slice with an empty port. No comment.",
          },
          {
            who: "Radar",
            quote:
              "Unresolved named targetPort: htp. No selected pod declares a container port with this name",
            note: "",
          },
          {
            who: "Rubick",
            quote:
              "No container declares the port the Service asks for (targetPort: htp), so nothing is published",
            note: "",
          },
        ],
        verdict: "A draw between Radar and Rubick.",
      },
      {
        id: "backend",
        title: "An Ingress that points at a Service that was never created",
        fact: "The API server accepts the rule and marks nothing.",
        answers: [
          {
            who: "Freelens",
            quote: "api-v2:80",
            note: "Listed like the other three backends.",
          },
          {
            who: "Headlamp",
            quote: "api-v2:80",
            note: "Listed like the other three backends.",
          },
          {
            who: "Radar",
            quote:
              'Missing backend Service: rule[host="shop.example.test"].path["/api"] references Service "api-v2" which does not exist',
            note: "",
          },
          {
            who: "Rubick",
            quote: "No Service named api-v2 in this namespace",
            note: "",
          },
        ],
        verdict: "Another draw. Radar also prints the host and the path.",
      },
      {
        id: "scale",
        title: "Scaling a Deployment that an autoscaler owns",
        fact: "The autoscaler holds it between 2 and 4. We press Scale.",
        answers: [
          {
            who: "Freelens",
            quote: "Current replica scale: 2. Desired number of replicas: 2",
            note: "No word about the autoscaler.",
          },
          {
            who: "Headlamp",
            quote: "Current number of replicas: 2. Desired number of replicas:",
            note: "No word about the autoscaler.",
          },
          {
            who: "Radar",
            quote:
              "Manual scaling is disabled because replicas are controlled by HorizontalPodAutoscaler shop/search. Manage scaling there instead.",
            note: "The button is switched off.",
          },
          {
            who: "Rubick",
            quote:
              "The autoscaler search will put this number back. It keeps this between 2 and 4 and re-reads its metrics about every fifteen seconds.",
            note: "The dialog also lets you change the bounds, or scale anyway.",
          },
        ],
        verdict:
          "Radar is stricter. Rubick warns and leaves the decision to you.",
      },
    ],
    absent: {
      title: "Who is missing, and why",
      items: [
        "Lens is not here because it does not start without an account.",
        "k9s is not here because it lives in the terminal, next to kubectl. Install it anyway.",
      ],
    },
    better: {
      title: "Where the others are ahead",
      items: [
        "Radar has an MCP server and runs investigations with the AI agent you already use. Rubick has a button that copies the problem as text.",
        "Radar and Headlamp can run inside the cluster and give the whole team one address. Rubick is a local app and cannot.",
        "Headlamp and Freelens take plugins. An integration in Rubick is a pull request.",
      ],
    },
    check: {
      title: "Check it yourself",
      body: "Any throwaway cluster works; kind or k3d is enough. The autoscaler case needs a Deployment with a HorizontalPodAutoscaler, so take one of yours.",
      wrong:
        "If a client says something else on your screen, or has improved since, tell us and we will fix this page.",
      report: "Report a mistake",
    },
    pages: "One against one",
  },

  rivals: {
    title: "Rubick vs {name}",
    pickThem: "Pick {name} if",
    pickUs: "Pick Rubick if",
    question: "Question",
    verified: "Checked on 25 December 2026. When in doubt, trust their site.",
    lens: {
      lead: "Lens is a mature commercial IDE with a company behind it. Rubick is a young, free alternative that starts without an account and opens on the cause.",
      them: [
        "You want commercial support and an SLA.",
        "Your team already lives in Lens and its extensions.",
        "You need the long list of features that years of work add up to.",
      ],
      us: [
        "You do not want an account for a tool that reads your own kubeconfig.",
        "Your company makes more than $10M a year and a seat for every engineer is hard to justify.",
        "You want the source, under a licence that keeps it open.",
      ],
      rows: [
        ["Licence", "GPL-3.0-or-later", "proprietary"],
        [
          "Price",
          "free",
          "free below $10M a year in revenue or funding; Plus is $25 a month per user, billed yearly",
        ],
        ["Account", "none", "a Lens ID, required at first launch"],
        ["Built on", "Tauri and Rust", "Electron"],
        ["Support", "GitHub issues", "commercial plans"],
      ],
      note: "We have not opened Lens on the broken cluster, because it wants an account first. So this page says nothing about how it reads a crash.",
    },
    k9s: {
      lead: "k9s is superb, and you should probably have it installed either way. The question is whether today’s problem needs a terminal or a screen with history on it.",
      them: [
        "You are on a jump host and a terminal is all there is.",
        "You want speed and muscle memory above everything else.",
        "You do not want a GUI anywhere in your day.",
      ],
      us: [
        "You want CPU and memory over time next to the current number.",
        "You are walking a broken Ingress and want the path drawn, with the break named.",
        "You want certificate expiry, Argo CD ownership and node pools read for you.",
      ],
      rows: [
        ["Licence", "GPL-3.0-or-later", "Apache-2.0"],
        ["Price", "free", "free"],
        ["Account", "none", "none"],
        [
          "Runs as",
          "a desktop app on macOS, Windows and Linux",
          "a terminal UI, wherever a terminal runs",
        ],
        [
          "Metrics",
          "history from Prometheus, current values from metrics-server",
          "current values from metrics-server",
        ],
        ["Over SSH", "no", "yes, that is the point"],
      ],
      note: "Most people who like one of them end up using both.",
    },
    headlamp: {
      lead: "Headlamp is what you deploy for a team. Rubick is what you keep on your own machine for the moment something breaks.",
      them: [
        "You want one address the whole team opens, with cluster RBAC deciding who sees what.",
        "You want to extend the UI with your own plugins and branding.",
        "You want a project under Kubernetes SIG UI.",
      ],
      us: [
        "You want the crash explained on the pod’s page, with its last line.",
        "You want a mistyped port or a missing Service pointed out. Headlamp lists them without comment.",
        "You want to hear about the autoscaler before you scale.",
      ],
      rows: [
        ["Licence", "GPL-3.0-or-later", "Apache-2.0"],
        ["Price", "free", "free"],
        ["Account", "none", "none, it uses your cluster’s auth"],
        [
          "Runs as",
          "a desktop app",
          "a web UI in the cluster, or a desktop app",
        ],
        ["Behind it", "one small project", "Kubernetes SIG UI"],
        ["Extending it", "a folder and a line, by pull request", "plugins"],
        ["Team access", "no", "yes, that is the point"],
      ],
      note: "If you need a shared address today, take Headlamp. This page will not talk you out of it.",
    },
    radar: {
      lead: "Radar is the closest thing to Rubick there is: free, local, no account, and it names what is broken. We opened both on the same cluster, and on two problems out of four they say the same.",
      them: [
        "You want an AI agent in the loop. Radar has an MCP server and runs investigations with the agent you already use.",
        "You want to install it in the cluster once and give the team one address with SSO.",
        "You want upgrade impact, a view of the files inside images, and a tool its authors test on tens of thousands of pods.",
      ],
      us: [
        "You want a crash’s last line on the pod’s page, before you open the logs.",
        "You want to change an autoscaler’s bounds from the Scale dialog. Radar switches the button off and sends you to the autoscaler.",
        "You want an app with no local web server behind it, or an interface in Russian.",
      ],
      rows: [
        ["Licence", "GPL-3.0-or-later", "Apache-2.0"],
        [
          "Price",
          "free",
          "free; there are paid Cloud and Enterprise plans beside it",
        ],
        ["Account", "none", "none for the open-source build"],
        [
          "Runs as",
          "a desktop app",
          "a kubectl plugin with a browser UI, a desktop app, or a service in the cluster",
        ],
        ["Team access", "no", "yes, with SSO"],
        [
          "AI",
          "a button that copies the problem for your agent",
          "an MCP server and investigations, built in",
        ],
        [
          "A crashing pod",
          "exit code, and the last line it logged",
          "exit code and restart count",
        ],
        [
          "Scaling under an autoscaler",
          "warns, and lets you change the bounds",
          "disabled, with the autoscaler named",
        ],
        ["Usage reporting", "none", "off unless you opt in"],
      ],
      note: "Radar moves fast and this page will age. If it has fallen behind, tell us.",
    },
  },

  delivery: {
    title: "Will your edit survive?",
    lead: "Much of what you change in a cluster is also written by something else. Before you edit an object, Rubick says who else writes to it and what will happen to your change. These are its own sentences.",
    undone: "put back",
    stands: "stands for now",
    who: "Who else writes",
    says: "What Rubick says",
    rows: [
      {
        who: "A HorizontalPodAutoscaler",
        fate: "undone",
        says: "The autoscaler search will put this number back. It keeps this between 2 and 4 and re-reads its metrics about every fifteen seconds.",
      },
      {
        who: "Two autoscalers on one Deployment",
        fate: "undone",
        says: "search and search-old each set spec.replicas from their own reading, and each undoes the other on its next pass. Nothing you set here survives.",
      },
      {
        who: "Argo CD with self-heal",
        fate: "undone",
        says: "Argo self-heals this Application: an edit made here is put back on its next comparison, within about five minutes.",
      },
      {
        who: "Argo CD, auto-sync without self-heal",
        fate: "stands",
        says: "Auto-sync is on but self-heal is off, so an edit here stands until the next commit touches this object.",
      },
      {
        who: "Argo CD, auto-sync off",
        fate: "stands",
        says: "Auto-sync is off, so an edit here stands until somebody syncs the Application.",
      },
      {
        who: "Argo CD that cannot reach the repository",
        fate: "stands",
        says: "shop cannot compare against its repository, so nothing is being applied and an edit here stands until somebody fixes it. Then it is undone.",
      },
      {
        who: "A Flux Kustomization",
        fate: "undone",
        says: "apps re-applies its manifests every 10m, so an edit here is undone on the next pass.",
      },
      {
        who: "A suspended Flux Kustomization",
        fate: "stands",
        says: "tenant-b is suspended, so nothing is being applied and an edit here stands until somebody resumes it. Then it is undone.",
      },
    ],
    trap: {
      title: "The quiet one",
      body: "A suspended Kustomization keeps the Ready condition from the last time it ran, so any list that reads only that condition calls it healthy. Rubick reads spec.suspend next to it and says “Suspended: it is not reconciling and it is not failing”.",
    },
    more: "Every delivered object also shows which Application or Kustomization brought it, from which revision, and whether it has drifted since.",
  },

  certificates: {
    title: "Valid, for somebody else.",
    lead: "A certificate can be signed, in date and mounted, and the browser still refuses it, because it was issued for another name. Rubick checks every host an Ingress serves against the names on the certificate.",
    try: "Pick a certificate and a host",
    certificate: "Certificate",
    host: "Host on the Ingress",
    covers: "Covers",
    refuses: "Does not cover",
    exact: "{host} is written on the certificate.",
    under: "{host} is one label under {wild}.",
    deep: "{host} is two labels under {wild}, and a wildcard covers one.",
    neither: "The certificate names {names}. {host} is not among them.",
    says: "The Secret is mounted and the dates are fine. Rubick’s row for it says: mounted but not covering.",
    also: "What else it reads from cert-manager",
    rows: [
      {
        name: "When it renews",
        says: "The date cert-manager has planned, next to the date it expires. A renewal that is overdue or failing says so.",
      },
      {
        name: "Where issuing stopped",
        says: "Certificate, request, order, challenge: Rubick walks down to the object that holds the error and shows the controller’s own sentence.",
      },
      {
        name: "What counts as soon",
        says: "The warning follows the certificate’s own lifetime, so a seven-day certificate is not born expiring.",
      },
      {
        name: "The private key",
        says: "Never shown, on any page. Where a manifest holds one, a placeholder stands in for it.",
      },
    ],
    error: {
      title: "An error worth reading",
      body: "This one sits on a Challenge, three objects below the Certificate that only says “not Ready”.",
      quote:
        "Waiting for HTTP-01 challenge propagation: failed to perform self check GET request 'http://promo.k8s-gui.test/.well-known/acme-challenge/MTsr…': dial tcp: lookup promo.k8s-gui.test on 10.43.0.10:53: no such host",
    },
  },
};
