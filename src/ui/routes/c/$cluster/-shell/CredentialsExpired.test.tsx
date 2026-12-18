import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vite-plus/test";
import { commands } from "@/lib/commands";
import { useClusterStore } from "@/stores/clusterStore";
import { renderWithProviders } from "@/test/render";
import { CredentialsExpired } from "./CredentialsExpired";

vi.mock("@/lib/commands", () => ({
  commands: {
    cloudLoginTarget: vi.fn(),
    getClusterInfo: async () => null,
    credentialRenewal: async () => "unknown",
  },
}));

/** A refused session needs a way back in even when reading the CLI profiles fails. */
it("keeps the normal sign-in available and retries the cloud offer after a read failure", async () => {
  const user = userEvent.setup();
  useClusterStore.setState({ currentContext: "shop", isConnected: true });
  vi.mocked(commands.cloudLoginTarget)
    .mockRejectedValueOnce(new Error("list failed"))
    .mockResolvedValueOnce({
      target: {
        binding: "shop",
        provider: "google",
        identity: "ops@example.org",
        configuration: null,
        project: null,
      },
      command: "gcloud auth login --force ops@example.org",
      chooseAccountCommand: null,
      remembered: false,
      awsProfiles: [],
    });
  renderWithProviders(
    <CredentialsExpired expired={{ reason: "Unauthorized", at: Date.now() }} />
  );
  expect(
    await screen.findByText("Could not read the cloud sign-in settings.")
  ).toBeVisible();
  expect(screen.getByRole("button", { name: "Sign in again" })).toBeEnabled();
  await user.click(
    screen.getByRole("button", { name: "Read sign-in settings again" })
  );
  expect(
    await screen.findByRole("button", { name: "Sign in with Google Cloud" })
  ).toBeVisible();
  expect(
    screen.queryByText("Could not read the cloud sign-in settings.")
  ).toBeNull();
});
