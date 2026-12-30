// @vitest-environment jsdom

import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("@/hooks", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks")>()),
  useResourceDetail: vi.fn(),
}));
vi.mock("@/hooks/useCertificateIssuance", () => ({
  useCertificateIssuance: () => ({
    available: false,
    stories: new Map(),
    error: null,
  }),
}));
vi.mock("@/hooks/useTlsCertificates", () => ({
  useTlsCertificates: () => undefined,
}));
vi.mock("@/hooks/useSecretProducers", () => ({
  useSecretProducers: () => ({
    available: true,
    error: null,
    producers: [
      {
        name: "payments-sync",
        namespace: "shop",
        targetName: "payments",
        storeName: "vault",
        storeKind: "SecretStore",
        ready: {
          status: "False",
          reason: "SecretSyncedError",
          message: "remote key missing",
          lastTransitionTime: null,
        },
        refreshTime: null,
        creationPolicy: "Owner",
        store: null,
      },
    ],
  }),
}));
vi.mock("@/hooks/useConnections", () => ({
  useConnections: () => ({ data: null, isPending: false, error: null }),
  useConnectionsKey: () => ["connections"],
  useObjectConnections: () => ({ data: null, isPending: false, error: null }),
}));
vi.mock("@/hooks/useObjectEvents", () => ({
  useObjectEvents: () => ({ data: [], error: null, isPending: false }),
  eventTotal: () => 0,
  eventsKindOf: () => "Secret",
}));
vi.mock("../../../-delivery/useDelivery", () => ({
  useDelivery: () => ({
    available: false,
    deliveries: [],
    isPending: false,
    error: null,
    retry: vi.fn(),
  }),
  useDeliveryIntercept: () => () => null,
}));
vi.mock("@/lib/commands", () => ({
  commands: new Proxy({}, { get: () => vi.fn(async () => null) }),
}));

import { screen } from "@testing-library/react";
import { useResourceDetail } from "@/hooks";
import { renderWithRouter } from "@/test/render";
import { SecretDetail } from "./SecretDetail";

describe("SecretDetail External Secrets section", () => {
  /** The Secret page consumes the vendor-agnostic capability beside its core data. */
  it("renders the producer diagnosis without reading Secret values", async () => {
    vi.mocked(useResourceDetail).mockReturnValue({
      name: "payments",
      namespace: "shop",
      resource: {
        name: "payments",
        namespace: "shop",
        type: "Opaque",
        dataKeys: ["token"],
        labels: {},
        annotations: {},
      },
      isLoading: false,
      error: null,
      yaml: "apiVersion: v1\nkind: Secret",
      copyYaml: vi.fn(),
      activeTab: "data",
      setActiveTab: vi.fn(),
      goBack: vi.fn(),
      refetch: vi.fn(),
      deleteMutation: { mutate: vi.fn(), isPending: false },
      freshness: null,
    } as never);

    await renderWithRouter(<SecretDetail />, {
      at: "/c/k/secrets/shop/payments",
      route: "/c/$cluster/secrets/$namespace/$name",
    });

    expect(await screen.findByText("payments-sync")).toBeInTheDocument();
    expect(screen.getByText("remote key missing")).toBeInTheDocument();
    expect(screen.queryByText("token-value")).not.toBeInTheDocument();
  });
});
