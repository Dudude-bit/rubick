// @vitest-environment jsdom

import { fireEvent, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { translate } from "@/i18n";
import { pauseText } from "@/lib/scaler-pause";
import type { T } from "@/i18n/useT";
import { renderWithRouter } from "@/test/render";
import { useClusterStore } from "@/stores/clusterStore";
import { commands } from "@/lib/commands";
import { ERROR_CODES } from "@/lib/error-utils";
import KedaPage, { Unread } from "./page";
import { hpaReading, targetLabel } from "./page-state";

vi.mock("@/lib/commands", () => ({
  commands: {
    listCustomResources: vi.fn(),
    getCustomResource: vi.fn(),
  },
}));

const t: T = (section, key, values) => translate("en", section, key, values);

describe("KEDA page", () => {
  beforeEach(() => {
    useClusterStore.setState({ currentContext: "test" });
    vi.clearAllMocks();
    vi.mocked(commands.listCustomResources).mockResolvedValue([] as never);
  });

  /** A ScaledJob has no single target name and should say only Job. */
  it("does not invent a missing ScaledJob target name", () => {
    expect(targetLabel("Job", null, "Not written yet")).toBe("Job");
    expect(targetLabel("Deployment", null, "Not written yet")).toBe(
      "Deployment/Not written yet"
    );
  });

  /** The page exposes all tabs and updates the router search when a tab changes. */
  it("renders and switches its KEDA tabs", async () => {
    const { router } = await renderWithRouter(<KedaPage />, {
      at: "/c/test/integrations/keda",
      route: "/c/$cluster/$",
    });

    expect(
      await screen.findByRole("tab", { name: /ScaledObject/ })
    ).toBeTruthy();
    expect(screen.getByRole("tab", { name: /ScaledJob/ })).toBeTruthy();
    expect(
      screen.getByRole("tab", { name: /TriggerAuthentication/ })
    ).toBeTruthy();
    const scaledJobTab = screen.getByRole("tab", { name: /ScaledJob/ });
    scaledJobTab.focus();
    fireEvent.keyDown(scaledJobTab, { key: "Enter", code: "Enter" });
    await waitFor(() =>
      expect(router.state.location.search).toMatchObject({ tab: "scaledjobs" })
    );
  });

  /** A missing paused field stays visible so the page does not claim a known answer. */
  it("renders an unknown pause value", () => {
    expect(pauseText(null, null, t)).toBe(" · not written yet");
  });

  /** A refused HPA read is visible instead of becoming a missing metric. */
  it("marks an HPA read refusal as unread", () => {
    expect(
      hpaReading(
        {
          error: Object.assign(new Error("forbidden"), {
            code: ERROR_CODES.PERMISSION,
          }),
        },
        t
      )
    ).toContain("Not looked at");
    expect(
      hpaReading(
        {
          error: Object.assign(new Error("gone"), {
            code: ERROR_CODES.NOT_FOUND,
          }),
        },
        t,
        "keda-hpa-payments"
      )
    ).toContain(translate("en", "share", "notWrittenYet"));
    expect(hpaReading({ data: null }, t, "keda-hpa-payments")).toContain(
      "HPA keda-hpa-payments"
    );
  });

  /** Every tab keeps its own refused CRD visible. */
  it("draws unread CRD state for any KEDA tab", async () => {
    const { container } = await renderWithRouter(
      <Unread
        picture={{
          scaledObjects: [],
          scaledJobs: [],
          triggerAuthentications: [],
          clusterTriggerAuthentications: [],
          unread: [
            {
              kind: "ScaledJob",
              crd: "scaledjobs.keda.sh",
              reason: "forbidden",
            },
          ],
        }}
      />,
      { at: "/c/test/integrations/keda", route: "/c/$cluster/$" }
    );
    expect(container.textContent).toContain("scaledjobs.keda.sh");
  });

  /** Every KEDA tab keeps a refusal visible instead of drawing an empty list. */
  it("keeps each KEDA tab unknown after its list is refused", async () => {
    vi.mocked(commands.listCustomResources).mockRejectedValue(
      Object.assign(new Error("forbidden"), { code: "PERMISSION_DENIED" })
    );
    await renderWithRouter(<KedaPage />, {
      at: "/c/test/integrations/keda",
      route: "/c/$cluster/$",
    });
    expect(await screen.findAllByText("Not looked at")).not.toHaveLength(0);
    expect(screen.queryByText(/No resources/)).toBeNull();

    const activate = (name: RegExp) => {
      const tab = screen.getByRole("tab", { name });
      tab.focus();
      fireEvent.keyDown(tab, { key: "Enter", code: "Enter" });
    };
    activate(/ScaledJob/);
    await waitFor(() =>
      expect(screen.getByRole("tab", { name: /ScaledJob/ })).toHaveAttribute(
        "aria-selected",
        "true"
      )
    );
    expect(screen.queryByText(/No resources/)).toBeNull();
    activate(/TriggerAuthentication/);
    await waitFor(() =>
      expect(
        screen.getByRole("tab", { name: /TriggerAuthentication/ })
      ).toHaveAttribute("aria-selected", "true")
    );
    expect(screen.queryByText(/No resources/)).toBeNull();
  });
});
