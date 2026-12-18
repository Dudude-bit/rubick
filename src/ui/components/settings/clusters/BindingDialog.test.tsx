import {
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("@/lib/commands", () => ({
  commands: {
    listGcpProfiles: vi.fn(async () => [{ name: "deploy", profile: {} }]),
    listAzureProfiles: vi.fn(async () => []),
    getContextBinding: vi.fn(),
    cloudLoginTarget: vi.fn(async () => null),
    saveContextBinding: vi.fn(async () => undefined),
    deleteContextBinding: vi.fn(async () => undefined),
    forgetDiscovery: vi.fn(async () => undefined),
  },
}));

import { commands } from "@/lib/commands";
import { useCloudLogin } from "@/hooks/useCloudLogin";
import { renderWithProviders } from "@/test/render";
import { BindingDialog } from "./BindingDialog";

beforeAll(() => {
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.releasePointerCapture ??= () => {};
  Element.prototype.scrollIntoView ??= () => {};
});

beforeEach(() => vi.clearAllMocks());

describe("the profile a context uses", () => {
  /** A profile name may be the very word the control uses for an unbound context. */
  it.each([
    ["gcpProfile", 0],
    ["azureProfile", 1],
  ] as const)(
    "saves a real %s called __none__ instead of clearing it",
    async (field, index) => {
      const user = userEvent.setup();
      vi.mocked(commands.getContextBinding).mockResolvedValue({});
      vi.mocked(commands.listGcpProfiles).mockResolvedValueOnce([
        { name: "__none__", profile: { preferNativeAuth: true } },
      ]);
      vi.mocked(commands.listAzureProfiles).mockResolvedValueOnce([
        {
          name: "__none__",
          profile: { preferNativeAuth: true, useCliFallback: true },
        },
      ]);
      renderWithProviders(
        <BindingDialog context="shop" onOpenChange={() => {}} />
      );
      await user.click((await screen.findAllByRole("combobox"))[index]!);
      await user.click(await screen.findByRole("option", { name: "__none__" }));
      await user.click(screen.getByRole("button", { name: "Save" }));
      expect(commands.deleteContextBinding).not.toHaveBeenCalled();
      expect(commands.saveContextBinding).toHaveBeenCalledWith("shop", {
        [field]: "__none__",
      });
    }
  );

  /** The page under Settings stays mounted, including the account in its copyable command. */
  it("refreshes the open sign-in when its context binding is removed", async () => {
    const user = userEvent.setup();
    vi.mocked(commands.getContextBinding).mockResolvedValue({
      gcpProfile: "deploy",
    });
    const offer = (project: string) => ({
      target: {
        binding: project,
        provider: "google" as const,
        identity: null,
        configuration: null,
        project,
      },
      command: `gcloud auth login --force --project=${project}`,
      chooseAccountCommand: null,
      remembered: false,
      awsProfiles: [],
    });
    vi.mocked(commands.cloudLoginTarget)
      .mockResolvedValueOnce(offer("shop"))
      .mockResolvedValueOnce(offer("sandbox"));
    function Preview() {
      return <code>{useCloudLogin("gke-shop").data?.command}</code>;
    }
    renderWithProviders(
      <>
        <Preview />
        <BindingDialog context="gke-shop" onOpenChange={() => {}} />
      </>
    );
    await screen.findByText(offer("shop").command);
    await screen.findByText("deploy");
    await user.click(screen.getAllByRole("combobox")[0]!);
    await user.click(
      await screen.findByRole("option", {
        name: "Use Application Default Credentials",
      })
    );
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(commands.deleteContextBinding).toHaveBeenCalledWith("gke-shop");
    expect(
      await screen.findByText(offer("sandbox").command)
    ).toBeInTheDocument();
  });

  /** A cancelled removal must not take precedence over the binding read on the next opening. */
  it("discards a cancelled choice when the same context is reopened", async () => {
    vi.mocked(commands.getContextBinding).mockResolvedValue({
      gcpProfile: "deploy",
    });
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    const dialog = (context: string | null) => (
      <BindingDialog context={context} onOpenChange={onOpenChange} />
    );
    const { rerender } = renderWithProviders(dialog("gke-shop"));
    await screen.findByText("deploy");
    await user.click(screen.getAllByRole("combobox")[0]!);
    await user.click(
      await screen.findByRole("option", {
        name: "Use Application Default Credentials",
      })
    );
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    rerender(dialog(null));
    rerender(dialog("gke-shop"));
    await user.click(await screen.findByRole("button", { name: "Save" }));
    expect(commands.deleteContextBinding).not.toHaveBeenCalled();
    expect(commands.saveContextBinding).toHaveBeenCalledWith("gke-shop", {
      gcpProfile: "deploy",
    });
  });

  /**
   * While the stored binding was unread the dialog held an empty one, and
   * Save then deleted the real one. Fails if Save is pressable before the
   * binding has been read, or after the read failed.
   */
  it("keeps Save locked and says so when the stored binding could not be read", async () => {
    vi.mocked(commands.getContextBinding).mockRejectedValue(new Error("boom"));
    renderWithProviders(
      <BindingDialog context="gke-shop" onOpenChange={() => {}} />
    );

    expect(
      await screen.findByText("Could not read which profile this context uses.")
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
  });

  it("lets Save through once the binding has been read", async () => {
    vi.mocked(commands.getContextBinding).mockResolvedValue({
      gcpProfile: "deploy",
      azureProfile: undefined,
    });
    const user = userEvent.setup();
    renderWithProviders(
      <BindingDialog context="gke-shop" onOpenChange={() => {}} />
    );

    const save = await screen.findByRole("button", { name: "Save" });
    await vi.waitFor(() => expect(save).toBeEnabled());
    await user.click(save);
    expect(commands.saveContextBinding).toHaveBeenCalledWith("gke-shop", {
      gcpProfile: "deploy",
      azureProfile: undefined,
    });
  });
});
