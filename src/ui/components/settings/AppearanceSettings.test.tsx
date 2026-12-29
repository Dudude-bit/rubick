import { describe, expect, it, vi } from "vite-plus/test";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

const { toast } = vi.hoisted(() => ({ toast: vi.fn() }));
vi.mock("@/components/ui/use-toast", () => ({
  toast,
  useToast: () => ({ toast }),
}));

import { AppearanceSettings } from "./AppearanceSettings";
import { useLocaleStore } from "@/stores/localeStore";
import { usePinnedServiceNotificationsStore } from "@/stores/pinnedServiceNotificationsStore";

describe("the language picker", () => {
  /**
   * A catalogue that fails to load left the picker on the old language with
   * nothing said, and an unhandled rejection in the console.
   */
  it("says why the language did not change", async () => {
    useLocaleStore.setState({
      setChoice: () => Promise.reject(new Error("chunk ru failed")),
    });
    render(<AppearanceSettings />);

    const picker = screen.getByRole("combobox", { name: /language/i });
    fireEvent.keyDown(picker, { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("option", { name: /Русский/ }));

    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith(
        expect.objectContaining({ description: "chunk ru failed" })
      )
    );
  });
});

describe("the global text size picker", () => {
  it("offers bounded sizes and applies the selected value", async () => {
    render(<AppearanceSettings />);

    const picker = screen.getByRole("combobox", { name: /text size/i });
    fireEvent.keyDown(picker, { key: "ArrowDown" });

    const option = await screen.findByRole("option", { name: "22 px" });
    expect(option).toBeVisible();
    fireEvent.click(option);
    expect(document.documentElement.style.fontSize).toBe("22px");
  });
});

describe("pinned service notifications", () => {
  it("keeps desktop alerts off until the global switch is enabled", async () => {
    usePinnedServiceNotificationsStore.setState({
      all: false,
      overrides: {},
      states: {},
    });
    render(<AppearanceSettings />);

    const toggle = screen.getByRole("switch", {
      name: "Pinned service notifications",
    });
    expect(toggle).not.toBeChecked();
    fireEvent.click(toggle);
    expect(usePinnedServiceNotificationsStore.getState().all).toBe(true);
  });
});
