import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type {
  CrdDetailInfo,
  CustomResourceDetailInfo,
} from "@/generated/types";
import { useWindowActivity } from "@/lib/window-activity";
import { WITHHELD_MARKER } from "@/lib/withheld";
import { useClusterStore } from "@/stores/clusterStore";
import { useScopeTabStore } from "@/stores/scopeTabStore";
import { renderWithRouter } from "@/test/render";

const answers = vi.hoisted(() => ({
  crd: {} as unknown,
  crds: [] as unknown[],
  resource: {} as unknown,
  /** The object's read where a test answers it otherwise than with `resource`. */
  read: null as null | (() => Promise<unknown>),
  yaml: null as null | (() => Promise<unknown>),
  crdRead: null as null | (() => Promise<unknown>),
  events: vi.fn((_filter: { involved_object_kind: string | null }) =>
    Promise.resolve([])
  ),
  replicaSets: vi.fn(() => Promise.resolve([])),
  connections: vi.fn(() => new Promise(() => {})),
}));

const shell = vi.hoisted(() => ({ items: [] as unknown[] }));
vi.mock("@/hooks/useAttention", () => ({
  useAttention: () => (shell.items.length > 0 ? { items: shell.items } : null),
}));

vi.mock("@/lib/commands", () => ({
  commands: {
    getCrd: () => answers.crdRead?.() ?? Promise.resolve(answers.crd),
    getCustomResource: () =>
      answers.read?.() ?? Promise.resolve(answers.resource),
    getCustomResourceYaml: () =>
      answers.yaml?.() ?? Promise.resolve("kind: Widget\n"),
    listEvents: answers.events,
    getDeploymentReplicasets: answers.replicaSets,
    getResourceConnections: answers.connections,
    getAppInfo: () => Promise.resolve({ version: "5.0.0" }),
    listCrds: () => Promise.resolve(answers.crds),
    listApiCatalog: () => new Promise(() => {}),
    detectInClusterExtensions: () => Promise.resolve([]),
    detectGatewayApi: () => Promise.resolve({ installed: false, kinds: [] }),
    listGatewayClasses: () => Promise.resolve([]),
    objectLineage: () => Promise.reject({ code: "NOT_FOUND", message: "" }),
  },
}));

const { CustomResourceDetail } = await import("./CustomResourceDetail");

const crd = (group: string, kind: string, plural: string) =>
  ({ name: `${plural}.${group}`, group, kind, plural }) as CrdDetailInfo;

const object = (
  apiVersion: string,
  kind: string
): CustomResourceDetailInfo => ({
  name: "frontend",
  namespace: "storefront",
  uid: "own-uid",
  apiVersion,
  kind,
  spec: {},
  status: null,
  labels: {},
  annotations: {},
  createdAt: null,
  ownerReferences: [],
  finalizers: [],
  resourceVersion: null,
  generation: null,
  fields: {},
});

const open = (crdName: string, tab = "overview") =>
  renderWithRouter(
    <CustomResourceDetail
      crdName={crdName}
      namespace="storefront"
      name="frontend"
    />,
    { at: `/c/test/${crdName}/storefront/frontend?tab=${tab}` }
  );

beforeEach(() => {
  shell.items = [];
  useClusterStore.setState({ currentContext: "test", isConnected: true });
  answers.read = null;
  answers.yaml = null;
  answers.crdRead = null;
  answers.events.mockClear();
  answers.replicaSets.mockClear();
  answers.connections.mockClear();
});

/** The JSON reader must not describe a hidden threshold as a private key. */
it("translates the marker in the Spec view without editing the resource", async () => {
  answers.crd = crd("keda.sh", "ScaledObject", "scaledobjects");
  answers.resource = {
    ...object("keda.sh/v1alpha1", "ScaledObject"),
    spec: { opaque: WITHHELD_MARKER, [WITHHELD_MARKER]: "visible" },
  };
  const { container } = await open("scaledobjects.keda.sh", "spec");
  expect(await screen.findByText("visible")).toBeTruthy();
  expect(screen.getAllByText("text hidden")).toHaveLength(2);
  expect(container.textContent).not.toContain(WITHHELD_MARKER);
});

describe("a custom resource its page found gone", () => {
  /**
   * No watch follows a custom resource by name, and the page stopped asking
   * at the first NotFound: an Application deleted and applied again stayed
   * "no longer exists" until the page was opened anew. Fails if an object
   * the page found gone is not asked for again when the reader comes back.
   */
  it("is found once it is made again under its name", async () => {
    answers.crd = crd("example.dev", "Widget", "widgets");
    answers.read = () =>
      Promise.reject({ code: "NOT_FOUND", message: "widgets not found" });
    await open("widgets.example.dev");
    await screen.findByRole("button", { name: "Go back" });

    answers.read = null;
    answers.resource = object("example.dev/v1", "Widget");
    act(() => useWindowActivity.setState({ focused: false }));
    act(() => useWindowActivity.setState({ focused: true }));

    expect(await screen.findByRole("heading", { level: 1 })).toHaveTextContent(
      "frontend"
    );
  });
});

describe("the page of a custom resource named like a built-in", () => {
  /**
   * A CRD may call its kind Deployment. Fails if the page reads its events
   * as the built-in's, which asks for that Deployment's ReplicaSets and
   * their warnings.
   */
  it("reads its events as its own, not as the built-in's of that name", async () => {
    answers.crd = crd("apps.example.dev", "Deployment", "deployments");
    answers.resource = object("apps.example.dev/v1", "Deployment");
    await open("deployments.apps.example.dev");
    await waitFor(() =>
      expect(answers.events).toHaveBeenCalledWith(
        expect.objectContaining({
          involved_object_kind: "Deployment",
          involved_object_name: "frontend",
        })
      )
    );
    expect(answers.replicaSets).not.toHaveBeenCalled();
    expect(
      answers.events.mock.calls.map(([filter]) => filter.involved_object_kind)
    ).not.toContain("ReplicaSet");
  });

  /**
   * Knative makes a core Service named like its own. Fails if Share on the
   * Knative one reads the graph of that core Service into its report.
   */
  it("shares it without the graph of the built-in of that name", async () => {
    answers.crd = crd("serving.knative.dev", "Service", "services");
    answers.resource = object("serving.knative.dev/v1", "Service");
    await open("services.serving.knative.dev");
    await userEvent.click(await screen.findByRole("button", { name: "Share" }));
    // The report's own events read says the capture is under way.
    await waitFor(() =>
      expect(answers.events.mock.calls.length).toBeGreaterThan(1)
    );
    expect(answers.connections).not.toHaveBeenCalled();
  });

  /**
   * Knative makes a core Service named like its own, and another namespace
   * may hold a third. Fails if the page asks to delete "Service" "frontend"
   * with nothing to say which of them.
   */
  it("asks to delete it by its group and its namespace", async () => {
    answers.crd = crd("serving.knative.dev", "Service", "services");
    answers.resource = object("serving.knative.dev/v1", "Service");
    await open("services.serving.knative.dev");
    await userEvent.click(
      await screen.findByRole("button", { name: "Delete" })
    );
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent(
      "Delete Service.serving.knative.dev storefront/frontend?"
    );
    expect(dialog).not.toHaveTextContent("removes its address");
  });

  /**
   * A Knative Configuration is owned by a Knative Service, and Knative makes
   * a core Service of that name. Fails if the owner opens the core one.
   */
  it("opens an owner named like a built-in by its group", async () => {
    answers.crds = [
      {
        group: "serving.knative.dev",
        crds: [
          {
            name: "services.serving.knative.dev",
            group: "serving.knative.dev",
            kind: "Service",
          },
        ],
      },
    ];
    answers.crd = crd("serving.knative.dev", "Configuration", "configurations");
    answers.resource = {
      ...object("serving.knative.dev/v1", "Configuration"),
      ownerReferences: [
        {
          apiVersion: "serving.knative.dev/v1",
          kind: "Service",
          name: "frontend",
          uid: "owner",
          controller: true,
        },
      ],
    };
    await open("configurations.serving.knative.dev", "metadata");
    expect(
      await screen.findByRole("link", { name: /Service frontend/ })
    ).toHaveAttribute(
      "href",
      "/c/test/services.serving.knative.dev/storefront/frontend"
    );
  });
});

describe("Back on a custom resource's page", () => {
  /**
   * The arrow went back through the window's history, which has nothing
   * behind it in a tab restored onto the object: it did nothing, and neither
   * did the Back a delete makes. Fails if the arrow does not ask the tab
   * itself, which leads to the kind's list.
   */
  it("leaves for the kind's list in a tab with nothing behind it", async () => {
    const at = "/c/test/services.serving.knative.dev/storefront/frontend";
    useScopeTabStore.setState({
      tabs: [
        { id: "a", context: "test", namespace: "", href: at, missing: false },
      ],
      activeId: "a",
      pendingHref: null,
    });
    answers.crd = crd("serving.knative.dev", "Service", "services");
    answers.resource = object("serving.knative.dev/v1", "Service");
    await open("services.serving.knative.dev");
    await screen.findByRole("button", { name: "Delete" });

    await userEvent.click(screen.getByRole("button", { name: "Back" }));

    expect(useScopeTabStore.getState().pendingHref).toBe(
      "/c/test/services.serving.knative.dev"
    );
  });
});

describe("the page of a custom resource still reconciling", () => {
  /**
   * The header read `Ready=Unknown` as NotReady while the Flux list row of
   * the same object said Progressing, and the peek "Not ready". Fails if
   * the header words Ready with anything but the reader the peek uses.
   */
  it("says an Unknown Ready in the controller's own word, as its peek does", async () => {
    answers.crd = crd(
      "kustomize.toolkit.fluxcd.io",
      "Kustomization",
      "kustomizations"
    );
    answers.resource = {
      ...object("kustomize.toolkit.fluxcd.io/v1", "Kustomization"),
      status: {
        conditions: [
          { type: "Ready", status: "Unknown", reason: "Progressing" },
        ],
      },
    };
    await open("kustomizations.kustomize.toolkit.fluxcd.io");

    expect(await screen.findByText("Progressing")).toBeVisible();
    expect(screen.queryByText("NotReady")).toBeNull();
  });
});

describe("what a custom resource's page could not read", () => {
  /**
   * A manifest that failed to load drew as an empty editor and Copy copied
   * nothing. Fails if the YAML tab says nothing about the failed read or
   * offers no way to ask again.
   */
  it("says the manifest could not be read, and offers to read it again", async () => {
    answers.crd = crd("example.dev", "Widget", "widgets");
    answers.resource = object("example.dev/v1", "Widget");
    answers.yaml = () => Promise.reject(new Error("etcd timeout"));
    await open("widgets.example.dev", "yaml");

    expect(
      await screen.findByText("Could not read the manifest")
    ).toBeInTheDocument();
    expect(screen.getByText(/etcd timeout/)).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Try the read again" })
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Copy" })).toBeDisabled();
  });

  /**
   * Events are asked for by the CRD's kind: with the CRD unread the tab
   * waited on a disabled query for ever. Fails if the Events tab does not
   * say which read it is waiting on.
   */
  it("says why its events were not asked for when the definition was not read", async () => {
    answers.crd = crd("example.dev", "Widget", "widgets");
    answers.resource = object("example.dev/v1", "Widget");
    answers.crdRead = () => Promise.reject(new Error("crd forbidden"));
    await open("widgets.example.dev", "events");

    expect(
      await screen.findByText(/the definition that names it could not be read/)
    ).toBeInTheDocument();
    expect(screen.getByText(/crd forbidden/)).toBeInTheDocument();
    expect(answers.events).not.toHaveBeenCalled();
  });

  /**
   * One dropped poll threw away a page the reader was working in. Fails if
   * a failed re-read of an object already on screen replaces the page with
   * the error card.
   */
  it("keeps the object on screen when a re-read of it fails", async () => {
    answers.crd = crd("example.dev", "Widget", "widgets");
    answers.resource = object("example.dev/v1", "Widget");
    await open("widgets.example.dev");
    await screen.findByRole("heading", { level: 1 });

    answers.read = () => Promise.reject(new Error("token expired"));
    act(() => useWindowActivity.setState({ focused: false }));
    act(() => useWindowActivity.setState({ focused: true }));

    await waitFor(() =>
      expect(screen.getByText(/token expired/)).toBeInTheDocument()
    );
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
      "frontend"
    );
    expect(screen.queryByText(/Could not read this Widget/)).toBeNull();
  });
});

describe("the page of a custom resource that runs pods", () => {
  /**
   * An Argo Rollout's page and peek said Healthy while its pod
   * failed its readiness probe on every other screen. Fails if the page's
   * chip does not count its pods' rows, or its Overview does not name them.
   */
  it("counts and names its pods' problems as a Deployment's page does", async () => {
    answers.crd = crd("argoproj.io", "Rollout", "rollouts");
    answers.resource = {
      ...object("argoproj.io/v1alpha1", "Rollout"),
      status: { phase: "Healthy" },
    };
    shell.items = [
      {
        key: "Pod/storefront/frontend-5c8f7b9d4b-q7w2r/readiness",
        tone: "warn",
        kind: "Pod",
        name: "frontend-5c8f7b9d4b-q7w2r",
        namespace: "storefront",
        reason: "readiness",
        detail: null,
        since: null,
        restarts: null,
        foldedPods: null,
        replaced: false,
        workload: { kind: "Rollout", name: "frontend" },
        opens: {
          kind: "Pod",
          name: "frontend-5c8f7b9d4b-q7w2r",
          namespace: "storefront",
        },
      },
    ];
    await open("rollouts.argoproj.io");

    expect(await screen.findByTestId("pods-trouble")).toHaveTextContent(
      "frontend-5c8f7b9d4b-q7w2r"
    );
    await waitFor(() =>
      expect(document.querySelector('[data-problem="warn"]')).toHaveTextContent(
        /1 problem.*Healthy/
      )
    );
  });
});
