// @vitest-environment jsdom

import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

vi.mock("@/lib/commands", () => ({
  commands: {
    listCustomResources: vi.fn(),
  },
}));

vi.mock("@/hooks/useSearchParam", () => ({
  useSearchParam: () => ["externalsecrets", vi.fn()],
  useAppSearchValue: () => undefined,
  useSetSearch: () => vi.fn(),
}));

vi.mock("@/components/object/ResourceRef", () => ({
  ResourceRef: ({ name }: { name: string }) => <span>{name}</span>,
}));

import { commands } from "@/lib/commands";
import { useClusterStore } from "@/stores/clusterStore";
import { EXTERNAL_SECRETS_CRD } from "./data";
import ExternalSecretsPage from "./page";

function wrapper({ children }: { children: ReactNode }) {
  return (
    <QueryClientProvider
      client={
        new QueryClient({
          defaultOptions: { queries: { retry: false } },
        })
      }
    >
      {children}
    </QueryClientProvider>
  );
}

beforeEach(() => {
  useClusterStore.setState({ currentContext: "test" });
  vi.clearAllMocks();
  vi.mocked(commands.listCustomResources).mockImplementation(async (crd) => {
    if (crd === EXTERNAL_SECRETS_CRD)
      return [
        {
          name: "payments-sync",
          namespace: "shop",
          spec: {
            target: { name: "payments" },
            secretStoreRef: { name: "vault", kind: "SecretStore" },
          },
          status: { conditions: [{ type: "Ready", status: "False" }] },
        },
      ] as never;
    return [] as never;
  });
});

describe("External Secrets page", () => {
  /** The page keeps the target and Ready state beside the real object link. */
  it("shows an ExternalSecret target and its failing Ready state", async () => {
    render(<ExternalSecretsPage />, { wrapper });

    expect(await screen.findByText("payments-sync")).toBeTruthy();
    expect(screen.getByText(/payments · vault · False/)).toBeTruthy();
    expect(
      screen.getByRole("tab", {
        name: /ExternalSecret: ExternalSecret is not Ready/,
      })
    ).toBeTruthy();
  });
});
