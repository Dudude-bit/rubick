import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { fireEvent, screen } from "@testing-library/react";
import { renderWithRouter } from "@/test/render";
import { useClusterStore } from "@/stores/clusterStore";

const detect = vi.fn();
const read = vi.fn();
vi.mock("@/lib/commands", () => ({
  commands: {
    detectInClusterExtensions: () => detect(),
    getLokiConnection: async () => null,
    getPrometheusConnection: () => read(),
    forgetDiscovery: async () => undefined,
  },
}));

const { IntegrationPage } = await import("./IntegrationPage");

const open = (vendor: string) =>
  renderWithRouter(<IntegrationPage />, {
    at: `/c/test/integrations/${vendor}`,
    route: "/c/$cluster/integrations/$vendor",
  });

describe("opening an integration from a bookmark", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useClusterStore.setState({ currentContext: "test", isConnected: true });
    read.mockResolvedValue(null);
    detect.mockResolvedValue([]);
  });

  /** A rejected scan without a previous response left the page on its loading screen forever. */
  it("offers a retry after transport failure and distinguishes refusal from absence", async () => {
    detect
      .mockRejectedValueOnce(new Error("scan interrupted"))
      .mockResolvedValueOnce([{ id: "traefik", installed: null }])
      .mockResolvedValueOnce([{ id: "traefik", installed: false }]);
    await open("traefik");
    expect(await screen.findByText(/scan interrupted/)).toBeVisible();
    expect(screen.queryByText(/this account may not list/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try the read again" }));
    expect(await screen.findByText(/this account may not list/)).toBeVisible();
    expect(screen.queryByText(/Traefik is not installed/)).toBeNull();
    expect(screen.queryByText(/The read failed: null/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try the read again" }));
    expect(
      await screen.findByText("Traefik is not installed in this cluster")
    ).toBeVisible();
    expect(detect).toHaveBeenCalledTimes(3);
  });

  /** A settings failure needs a settings retry, not a second scan or a link to overwrite the address. */
  it("asks for the unread address again before offering to connect", async () => {
    read.mockRejectedValueOnce(new Error("address unreadable"));
    await open("prometheus");
    expect(await screen.findByText(/address unreadable/)).toBeVisible();
    expect(screen.queryByText("Connect Prometheus")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try the read again" }));
    expect(
      await screen.findByText("Prometheus is not connected")
    ).toBeVisible();
    expect(detect).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledTimes(2);
  });
});
