import { describe, expect, it, vi } from "vite-plus/test";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithRouter } from "@/test/render";
import { DeliveryInterceptBody } from "./delivery-intercept";

const warning = {
  title: "Delivery",
  subject: "Controller",
  lead: "This controller reapplies the object.",
  description: "The source of the change is tracked in git.",
  where: null,
  confirmLabel: "Run anyway",
};

describe("a delivery warning inside the action's own confirmation", () => {
  /** Removing a second confirmation must not lose the known reversal. */
  it("shows the consequence in the confirmation the reader already opened", async () => {
    await renderWithRouter(<DeliveryInterceptBody intercept={warning} />);
    expect(screen.getByText(warning.lead)).toBeVisible();
    expect(screen.getByText(warning.description)).toBeVisible();
  });

  /** A missed provider can be read again without committing the action. */
  it("keeps the warning and its retry when another controller was unread", async () => {
    const retry = vi.fn(async () => undefined);
    await renderWithRouter(
      <DeliveryInterceptBody
        intercept={{
          ...warning,
          check: { error: new Error("Could not read providers"), retry },
        }}
      />
    );
    expect(screen.getByText(warning.lead)).toBeVisible();
    await userEvent.click(
      screen.getByRole("button", { name: /try the read again/i })
    );
    expect(retry).toHaveBeenCalledOnce();
  });
});
