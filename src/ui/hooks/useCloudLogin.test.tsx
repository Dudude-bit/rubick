import { act, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vite-plus/test";
import { AzureProfilesSection } from "@/components/settings/cloud/AzureProfilesSection";
import { GcpProfilesSection } from "@/components/settings/cloud/GcpProfilesSection";
import { renderWithProviders } from "@/test/render";
import { commands } from "@/lib/commands";
import { queryKeys } from "@/lib/query-keys";
import { useCloudLogin } from "./useCloudLogin";

vi.mock("@/lib/commands", () => ({
  commands: {
    cloudLoginTarget: vi.fn(),
    listGcpProfiles: async () => [
      { name: "work", profile: { preferNativeAuth: false } },
    ],
    listAzureProfiles: async () => [
      {
        name: "work",
        profile: { preferNativeAuth: false, useCliFallback: true },
      },
    ],
    saveGcpProfile: async () => {},
    saveAzureProfile: async () => {},
    deleteGcpProfile: async () => {},
    deleteAzureProfile: async () => {},
  },
}));

function Preview() {
  const { data, isLoading } = useCloudLogin("shop");
  return (
    <code>{data?.command ?? (isLoading ? "checking" : "unavailable")}</code>
  );
}

/** An unchanged context name can now point at another cluster and another login. */
it("withholds the previous command during a kubeconfig re-read and after it fails", async () => {
  const command = "aws sso login --profile old";
  let fail!: () => void;
  vi.mocked(commands.cloudLoginTarget)
    .mockReset()
    .mockResolvedValueOnce({
      command,
      target: {
        binding: "old",
        provider: "awsSso",
        identity: "old",
        configuration: null,
        project: null,
      },
      chooseAccountCommand: null,
      remembered: false,
      awsProfiles: [],
    })
    .mockReturnValueOnce(
      new Promise((_, reject) => {
        fail = () => reject(new Error("Cannot read the new entry"));
      })
    );
  const { client } = renderWithProviders(<Preview />);
  await screen.findByText(command);
  const rereading = client.invalidateQueries({
    queryKey: queryKeys.kubeconfigSource(),
  });
  try {
    await screen.findByText("checking");
  } finally {
    await act(async () => {
      fail();
      await rereading;
    });
  }
  await screen.findByText("unavailable");
});

describe.each([
  ["google", GcpProfilesSection],
  ["azure", AzureProfilesSection],
] as const)("an open %s sign-in", (provider, Section) => {
  /** Settings overlays the old sign-in, so neither save nor deletion remounts it. */
  it.each(["Save", "Delete"])(
    "refreshes the command after %s",
    async (action) => {
      const user = userEvent.setup();
      const offer = (binding: string) => ({
        command:
          provider === "google"
            ? `gcloud auth login --force --project=${binding}`
            : `az login --output none --tenant ${binding}`,
        target: {
          binding,
          provider,
          configuration: null,
          identity: provider === "azure" ? binding : null,
          project: provider === "google" ? binding : null,
        },
        chooseAccountCommand: null,
        awsProfiles: [],
        remembered: false,
      });
      vi.mocked(commands.cloudLoginTarget)
        .mockReset()
        .mockResolvedValueOnce(offer("previous"))
        .mockResolvedValue(offer("current"));
      renderWithProviders(
        <>
          <Preview />
          <Section />
        </>
      );
      await screen.findByText(offer("previous").command);
      await user.click(
        await screen.findByRole("button", {
          name: action === "Save" ? "Edit" : "Delete work",
        })
      );
      await user.click(await screen.findByRole("button", { name: action }));
      expect(
        await screen.findByText(offer("current").command)
      ).toBeInTheDocument();
    }
  );
});
