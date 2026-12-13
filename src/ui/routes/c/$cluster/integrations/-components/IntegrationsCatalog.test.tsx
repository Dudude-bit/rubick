import type { ReactElement } from "react";
import { describe, expect, it, vi, beforeEach } from "vite-plus/test";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";

import type { CustomResourceInfo, DetectedExtension } from "@/generated/types";
import { queryKeys } from "@/lib/query-keys";
import { renderWithRouter } from "@/test/render";

const detectInClusterExtensions = vi.fn<() => Promise<DetectedExtension[]>>();
const listCustomResources =
  vi.fn<(crdName: string) => Promise<CustomResourceInfo[]>>();
const resolveIngressClass = vi.fn();
const getPrometheusConnection = vi.fn();
const probePrometheus = vi.fn();
const savePrometheusConnection = vi.fn();
const forgetPrometheusConnection = vi.fn();

vi.mock("@/lib/commands", () => ({
  commands: {
    detectInClusterExtensions: () => detectInClusterExtensions(),
    listCustomResources: (crdName: string) => listCustomResources(crdName),
    resolveIngressClass: () => resolveIngressClass(),
    getCertificateIssuance: vi.fn(),
    getPrometheusConnection: () => getPrometheusConnection(),
    savePrometheusConnection: (...args: unknown[]) =>
      savePrometheusConnection(...args),
    forgetPrometheusConnection: () => forgetPrometheusConnection(),
    getLokiConnection: async () => null,
    probePrometheus: () => probePrometheus(),
    forgetDiscovery: async () => undefined,
  },
}));

const { IntegrationsCatalog } = await import("./IntegrationsCatalog");

function wrap(node: ReactElement) {
  return renderWithRouter(node, { at: "/c/test", route: "/c/$cluster" });
}

function certificate(
  name: string,
  status: Record<string, unknown>
): CustomResourceInfo {
  return {
    name,
    namespace: "shop",
    uid: name,
    apiVersion: "cert-manager.io/v1",
    kind: "Certificate",
    spec: {},
    status,
    labels: {},
    annotations: {},
    createdAt: null,
    ownerReferences: [],
    generation: null,
  };
}

/** A custom resource from one of the clouds' controllers. */
function cloudResource(
  kind: string,
  name: string,
  spec: unknown,
  status: unknown = null
): CustomResourceInfo {
  return {
    name,
    namespace: "shop",
    uid: `${kind}/${name}`,
    apiVersion: "cloud.google.com/v1",
    kind,
    spec,
    status,
    labels: {},
    annotations: {},
    createdAt: null,
    ownerReferences: [],
    generation: null,
  };
}

const READY = { conditions: [{ type: "Ready", status: "True" }] };
const NOT_READY = { conditions: [{ type: "Ready", status: "False" }] };

/** Half a day of slack, so a whole-day count does not round down under it. */
const inDays = (days: number) =>
  new Date(Date.now() + (days + 0.5) * 86_400_000).toISOString();

beforeEach(() => {
  vi.clearAllMocks();
  resolveIngressClass.mockResolvedValue({
    requested: null,
    resolved: null,
    controller: null,
    viaDefault: false,
    available: [],
  });
  listCustomResources.mockResolvedValue([]);
  getPrometheusConnection.mockResolvedValue(null);
  probePrometheus
    .mockReset()
    .mockResolvedValue({ ok: true, at: 5, version: null, latencyMs: 1 });
});

const { useClusterStore } = await import("@/stores/clusterStore");

// The detection scan is gated on a standing connection now — these tests
// exercise what detection hands out, so the gate is opened for them.
beforeEach(() => {
  useClusterStore.setState({ isConnected: true, currentContext: "test" });
});

describe("the vendors that get a row", () => {
  /**
   * Would break if a vendor that declares what it gives but has no facts
   * implementation stopped rendering. Facts are optional per vendor on
   * purpose — the tree is cheap to add to only for as long as a folder can
   * declare one facet and stop — and Istio is the vendor in exactly that
   * state, so a pane that needed facts to draw a row would silently drop
   * every half-written vendor from the list.
   */
  it("draws a detected vendor that implements no facts", async () => {
    detectInClusterExtensions.mockResolvedValue([
      { id: "istio", installed: true, version: "1.24.0" },
    ]);

    await wrap(<IntegrationsCatalog />);

    expect(await screen.findByText("detected")).toBeVisible();
    expect(screen.getByText("Istio")).toBeVisible();
    expect(screen.getByText("1.24.0")).toBeVisible();
    expect(
      screen.getByText(/VirtualServices and DestinationRules/)
    ).toBeVisible();
    // And nothing it does not know: no fact line, rather than zeroes.
    expect(screen.queryByRole("link")).toBeNull();
  });

  /**
   * The mixed case, and the one the honest wording used to miss entirely: one
   * extension answers, the rest were refused. The all-empty state carries the
   * "would not say" copy, so it never renders here — and every refused row
   * used to print the flat words "not installed" about a cluster nobody was
   * allowed to look at.
   */
  it("does not call an extension absent when it was refused a look", async () => {
    detectInClusterExtensions.mockResolvedValue([
      { id: "ingress-nginx", installed: true, version: null },
      { id: "cert-manager", installed: null, version: null },
      { id: "traefik", installed: null, version: null },
    ]);

    await wrap(<IntegrationsCatalog />);

    expect(await screen.findByText("detected")).toBeVisible();

    // Asked of the rows themselves: a vendor the scan never mentioned is
    // genuinely not detected, and those rows are right to say so.
    const wordIn = (name: string) => {
      const row = screen.getByText(name).closest("li, div[class*=grid]");
      return within(row as HTMLElement).getByText(
        /detected|not installed|could not tell/
      ).textContent;
    };
    expect(wordIn("cert-manager")).toBe("could not tell");
    expect(wordIn("Traefik")).toBe("could not tell");
    expect(wordIn("ingress-nginx")).toBe("detected");
  });

  /**
   * Would break if the cluster's own flavour started appearing as an absent
   * extension. GKE, EKS, AKS, k3s and minikube are vendors in the same tree
   * and are not installable things — "Google Cloud · not installed" is
   * nonsense, because you cannot have a cluster and not have whatever runs
   * it.
   */
  it("leaves the cluster's own flavour out of the list", async () => {
    detectInClusterExtensions.mockResolvedValue([]);

    await wrap(<IntegrationsCatalog />);

    await screen.findByText(/Nothing installed/);
    for (const vendor of ["Google Cloud", "AWS", "Azure", "k3s", "minikube"]) {
      expect(screen.queryByText(vendor)).toBeNull();
    }
  });
});

describe("the empty state", () => {
  /**
   * Would break if the empty state stopped naming what was looked for or
   * how. "No integrations" leaves the reader unable to tell whether the app
   * checked, checked for the right things, or is broken; the names and the
   * method answer all three, and they are read off the registry so a vendor
   * added tomorrow is named here without anybody remembering to.
   */
  it("names every extension it looked for, and the method", async () => {
    detectInClusterExtensions.mockResolvedValue([
      { id: "cert-manager", installed: false, version: null },
      { id: "traefik", installed: false, version: null },
    ]);

    await wrap(<IntegrationsCatalog />);

    const looked = await screen.findByText(/Looked for/);
    for (const name of ["cert-manager", "Traefik", "Flux", "Istio"]) {
      expect(looked.textContent).toContain(name);
    }
    expect(looked.textContent).toMatch(/asking the API server for their CRDs/);
  });

  /**
   * Would break if a cluster with nothing installed started costing a list
   * call per vendor. Nothing absent is asked about — the objects it would
   * count cannot exist.
   */
  it("asks the cluster nothing when it has none of them", async () => {
    detectInClusterExtensions.mockResolvedValue([]);

    await wrap(<IntegrationsCatalog />);

    await screen.findByText(/Nothing installed/);
    expect(listCustomResources).not.toHaveBeenCalled();
  });
});

describe("the clouds' own controllers", () => {
  /**
   * Would break if a cloud's row ever named the cloud. A cluster cannot fail
   * to be on GKE, so "Google Cloud · not installed" is nonsense — what can be
   * absent is the controllers, and that is what the row is allowed to say it
   * looked for.
   */
  it("names the controller rather than the cloud", async () => {
    detectInClusterExtensions.mockResolvedValue([]);

    await wrap(<IntegrationsCatalog />);

    await waitFor(() => {
      expect(screen.getByText("GKE Ingress")).toBeVisible();
      expect(screen.getByText("AWS Load Balancer Controller")).toBeVisible();
      expect(screen.getByText("AKS add-ons")).toBeVisible();
    });
    expect(screen.queryByText("Google Cloud")).toBeNull();
    expect(screen.queryByText("AWS")).toBeNull();
    expect(screen.queryByText("Azure")).toBeNull();
  });

  /**
   * Would break if the counts that carry no verdict started carrying one, or
   * if a certificate the controller has not written to were sorted into a
   * state. A BackendConfig reports nothing about itself — its upstream type
   * is declared with no status at all — so its count must stay quiet, and
   * only the certificate is allowed the colour.
   */
  it("counts what has no status and colours only what said something", async () => {
    detectInClusterExtensions.mockResolvedValue([
      { id: "gke-ingress", installed: true, version: null },
    ]);
    listCustomResources.mockImplementation(async (crdName: string) => {
      if (crdName === "backendconfigs.cloud.google.com") {
        return [cloudResource("BackendConfig", "shop-backend", {})];
      }
      if (crdName === "managedcertificates.networking.gke.io") {
        return [
          cloudResource(
            "ManagedCertificate",
            "shop",
            {},
            {
              certificateStatus: "FailedNotVisible",
              domainStatus: [
                { domain: "shop.example.com", status: "FailedNotVisible" },
              ],
            }
          ),
          // Never written to by the controller: not failed, not provisioning,
          // and not counted as either.
          cloudResource("ManagedCertificate", "quiet", {}, null),
        ];
      }
      return [];
    });

    await wrap(<IntegrationsCatalog />);

    expect(
      await screen.findByText(
        "1 BackendConfig · 0 FrontendConfigs · 2 ManagedCertificates"
      )
    ).toBeVisible();
    expect(
      screen.getByText("FailedNotVisible on shop.example.com")
    ).toBeVisible();
    expect(screen.queryByText(/not serving yet/)).toBeNull();
  });

  /**
   * Would break if the AWS row started reporting target health. Whether the
   * targets in a group are passing their checks lives in the ELB API and not
   * in this cluster, and a binding with no conditions is the normal, healthy
   * case — reading that silence as anything is the mistake this whole tier
   * is written to avoid.
   */
  it("says nothing about a binding the controller never complained about", async () => {
    detectInClusterExtensions.mockResolvedValue([
      { id: "aws-load-balancer-controller", installed: true, version: null },
    ]);
    listCustomResources.mockImplementation(async (crdName: string) => {
      if (crdName === "targetgroupbindings.elbv2.k8s.aws") {
        return [
          cloudResource("TargetGroupBinding", "shop-web", {
            serviceRef: { name: "shop-web", port: 80 },
            targetGroupARN:
              "arn:aws:elasticloadbalancing:eu-west-1:1:targetgroup/tg/1",
          }),
        ];
      }
      return [];
    });

    const view = await wrap(<IntegrationsCatalog />);

    expect(
      await screen.findByText("1 TargetGroupBinding · 0 IngressClassParams")
    ).toBeVisible();
    // The colour is the assertion: the row has exactly one signal to spend,
    // and a binding nothing complained about must not spend it.
    expect(view.container.querySelector(".text-err")).toBeNull();
    expect(view.container.querySelector(".text-warn")).toBeNull();
  });
});

describe("facts", () => {
  /**
   * Would break if a count stopped being quiet or a problem stopped being
   * coloured. "7 certificates" is inventory and "1 renewal failing" is why
   * the reader came, and the row has exactly one signal to spend.
   */
  it("states inventory quietly and colours the problem", async () => {
    detectInClusterExtensions.mockResolvedValue([
      { id: "cert-manager", installed: true, version: "v1.16.3" },
    ]);
    listCustomResources.mockResolvedValue([
      certificate("shop", { ...READY, notAfter: inDays(80) }),
      certificate("checkout", { ...READY, notAfter: inDays(9) }),
      certificate("billing", { ...NOT_READY, notAfter: inDays(40) }),
      certificate("promo", NOT_READY),
    ]);

    await wrap(<IntegrationsCatalog />);

    expect(await screen.findByText("4 certificates")).toBeVisible();
    expect(screen.getByText("1 expires in 9 days")).toBeVisible();
    expect(screen.getByText("1 renewal failing")).toBeVisible();
    expect(screen.getByText("1 certificate never issued")).toBeVisible();
  });

  /**
   * Would break if a fact ever stopped ending in a route to the objects it
   * counted. The row is a status list; the moment it answers "which ones"
   * itself it is a second, worse copy of the page that already does.
   */
  it("ends in a route to the objects it counted", async () => {
    detectInClusterExtensions.mockResolvedValue([
      { id: "cert-manager", installed: true, version: null },
    ]);
    listCustomResources.mockResolvedValue([
      certificate("shop", { ...READY, notAfter: inDays(80) }),
      certificate("checkout", { ...READY, notAfter: inDays(80) }),
    ]);

    await wrap(<IntegrationsCatalog />);

    const link = await screen.findByRole("link", { name: "Show them" });
    expect(link).toHaveAttribute(
      "href",
      "/c/test/customresourcedefinitions/certificates.cert-manager.io?tab=instances"
    );
  });

  /**
   * Would break if a detected extension whose objects could not be read
   * fell back to an empty fact list. That row would state, in the app's own
   * quiet voice, that a cluster with two hundred certificates has none —
   * which is a third thing from installed and from absent, and has to read
   * as one.
   */
  it("says a fact load failed rather than showing zero", async () => {
    detectInClusterExtensions.mockResolvedValue([
      { id: "cert-manager", installed: true, version: null },
    ]);
    listCustomResources.mockRejectedValue(new Error("connection refused"));

    await wrap(<IntegrationsCatalog />);

    expect(
      await screen.findByText(/its objects could not be read/)
    ).toBeVisible();
    expect(screen.queryByText("0 certificates")).toBeNull();
  });

  /**
   * Would break if the pane started reading the cluster while it was merely
   * mounted to be searched. A query mounts every section so its rows can be
   * counted, and mounting is not visiting.
   */
  it("reads nothing while the reader is standing in another section", async () => {
    detectInClusterExtensions.mockResolvedValue([
      { id: "cert-manager", installed: true, version: null },
    ]);

    await wrap(<IntegrationsCatalog active={false} />);

    expect(await screen.findByText("cert-manager")).toBeVisible();
    expect(listCustomResources).not.toHaveBeenCalled();
  });
});

describe("a detection scan that failed", () => {
  /**
   * A scan error drew a bare sentence with no way to try again, and the same
   * failure after a good scan replaced the whole list. Fails if the failure
   * is drawn without the retry, or as the empty list's "nothing installed".
   */
  it("says it could not look and offers the read again, never an empty list", async () => {
    detectInClusterExtensions.mockRejectedValue(new Error("connection reset"));

    await wrap(<IntegrationsCatalog />);

    expect(
      await screen.findByText("Could not read this cluster’s CRDs")
    ).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Try the read again" })
    ).toBeVisible();
    expect(screen.queryByText("detected")).toBeNull();
  });
});

describe("the saved connection in the catalog", () => {
  const saved = {
    url: "https://metrics.example.com",
    authType: "none",
    insecureTls: false,
    hasToken: false,
  };
  const row = () =>
    within(
      screen.getByText("Prometheus").closest<HTMLElement>("div[class*=grid]")!
    );

  /** A rejected read used to offer to configure an address over the one on disk. */
  it("offers a retry instead of Connect until a read establishes there is no address", async () => {
    detectInClusterExtensions.mockResolvedValue([]);
    getPrometheusConnection.mockRejectedValue(
      new Error("settings unavailable")
    );
    await wrap(<IntegrationsCatalog />);
    expect(await row().findByText(/settings unavailable/)).toBeVisible();
    expect(row().queryByText("not configured")).toBeNull();
    expect(row().queryByRole("button", { name: /Connect|Edit/ })).toBeNull();
    getPrometheusConnection.mockResolvedValue(null);
    fireEvent.click(row().getByRole("button", { name: "Try the read again" }));
    const connect = await row().findByRole("button", { name: "Connect" });
    expect(connect).toBeEnabled();
    fireEvent.click(connect);
    const form = within(await screen.findByRole("dialog"));
    fireEvent.change(form.getByLabelText("Address"), {
      target: { value: saved.url },
    });
    fireEvent.click(form.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(savePrometheusConnection).toHaveBeenCalledWith(
        "test",
        saved.url,
        "none",
        "",
        false
      )
    );
  });

  /** A cached address is history after a failed read, including in an already open form. */
  it("protects Save and Disconnect until a fresh address replaces the failed read", async () => {
    detectInClusterExtensions.mockResolvedValue([]);
    getPrometheusConnection.mockResolvedValue(saved);
    const { client } = await wrap(<IntegrationsCatalog />);
    await waitFor(() =>
      expect(row().getByRole("button", { name: "Edit" })).toBeEnabled()
    );
    fireEvent.click(row().getByRole("button", { name: "Edit" }));
    const form = within(await screen.findByRole("dialog"));
    expect(form.getByDisplayValue(saved.url)).toBeVisible();
    getPrometheusConnection.mockRejectedValue(new Error("read interrupted"));
    await act(() =>
      client.refetchQueries({
        queryKey: queryKeys.integrationConnection("prometheus", "test"),
      })
    );
    expect(await form.findByText(/read interrupted/)).toBeVisible();
    for (const name of ["Save", "Disconnect"]) {
      const button = form.getByRole("button", { name });
      expect(button).toBeDisabled();
      fireEvent.click(button);
    }
    expect(savePrometheusConnection).not.toHaveBeenCalled();
    expect(forgetPrometheusConnection).not.toHaveBeenCalled();
    getPrometheusConnection.mockResolvedValue({ ...saved, insecureTls: true });
    fireEvent.click(form.getByRole("button", { name: "Try the read again" }));
    await waitFor(() =>
      expect(form.getByRole("button", { name: "Save" })).toBeEnabled()
    );
    expect(form.getByRole("button", { name: "Disconnect" })).toBeEnabled();
    fireEvent.click(form.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(savePrometheusConnection).toHaveBeenCalledWith(
        "test",
        saved.url,
        "none",
        "",
        true
      )
    );
  });

  /** Esc closes the first form while its Test still has the old credential. */
  it("keeps a new token's refusal when Test from the previous dialog finally succeeds", async () => {
    detectInClusterExtensions.mockResolvedValue([]);
    getPrometheusConnection.mockResolvedValue({
      ...saved,
      authType: "bearer",
      hasToken: true,
    });
    const { rerender } = await wrap(<IntegrationsCatalog />);
    const edit = async () => {
      fireEvent.click(await row().findByRole("button", { name: "Edit" }));
      return within(await screen.findByRole("dialog"));
    };
    const first = await edit();
    let finish!: () => void;
    probePrometheus.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () =>
            resolve({ ok: true, at: 1, version: "old", latencyMs: 1 });
        })
    );
    fireEvent.click(first.getByRole("button", { name: "Test" }));
    await waitFor(() => expect(finish).toBeDefined());
    fireEvent.keyDown(screen.getByRole("dialog"), {
      key: "Escape",
      code: "Escape",
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const second = await edit();
    fireEvent.change(second.getByLabelText("Token"), {
      target: { value: "new-test-value" },
    });
    probePrometheus.mockResolvedValueOnce({
      ok: false,
      at: 2,
      reason: "new credential refused",
      noAddress: false,
    });
    fireEvent.click(second.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(await row().findByText("no answer")).toBeVisible();
    await act(async () => finish());
    await rerender(<IntegrationsCatalog key="checked" />);
    expect(row().getByText("no answer")).toBeVisible();
    expect(row().queryByText("old")).toBeNull();
  });
});
