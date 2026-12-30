// @vitest-environment jsdom

import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vite-plus/test";

import type { SecretProducer } from "@/integrations";

import { SecretProducers } from "./SecretProducers";

vi.mock("./ResourceRef", () => ({
  ResourceRef: ({ name }: { name: string }) => <span>{name}</span>,
}));

const producer = (over: Partial<SecretProducer> = {}): SecretProducer => ({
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
  store: {
    name: "vault",
    kind: "SecretStore",
    namespace: "shop",
    provider: "vault",
    ready: null,
  },
  ...over,
});

describe("SecretProducers", () => {
  /** No operator means no extra block beside the Secret's core data. */
  it("draws nothing when the capability is absent", () => {
    const { container } = render(
      <SecretProducers
        state={{
          available: false,
          producers: [],
          error: null,
          pending: false,
          unread: false,
        }}
        namespace="shop"
        secretName="payments"
      />
    );
    expect(container).toBeEmptyDOMElement();
  });

  /** A producer's state and controller sentence are useful even when it failed. */
  it("shows every producer, its store, status and controller message", () => {
    render(
      <SecretProducers
        state={{
          available: true,
          producers: [producer(), producer({ name: "payments-sync-2" })],
          error: null,
          pending: false,
          unread: false,
        }}
        namespace="shop"
        secretName="payments"
      />
    );
    expect(screen.getByText("payments-sync")).toBeInTheDocument();
    expect(screen.getByText("payments-sync-2")).toBeInTheDocument();
    expect(screen.getAllByText(/SecretSyncedError/)).toHaveLength(2);
    expect(screen.getAllByText("remote key missing")).toHaveLength(2);
    expect(screen.queryByText("private")).not.toBeInTheDocument();
  });

  /** A refusal is visibly different from an installed operator finding nothing. */
  it("says the producer could not be read", () => {
    render(
      <SecretProducers
        state={{
          available: true,
          producers: [],
          error: new Error("forbidden"),
          pending: false,
          unread: false,
        }}
        namespace="shop"
        secretName="payments"
      />
    );
    expect(screen.getByText(/forbidden/)).toBeInTheDocument();
  });
});
