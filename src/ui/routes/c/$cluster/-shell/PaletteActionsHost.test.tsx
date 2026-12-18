import { createRef } from "react";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { useClusterStore } from "@/stores/clusterStore";
import { renderWithRouter } from "@/test/render";
import PaletteActionsHost, { type ActionsRunner } from "./PaletteActionsHost";
import type { ActionTarget } from "./palette-actions";

const getDeployment = vi.hoisted(() => vi.fn());
const restartDeployment = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("@/lib/commands", async (original) => ({
  commands: {
    ...(await original<typeof import("@/lib/commands")>()).commands,
    getDeployment,
    restartDeployment,
    detectInClusterExtensions: async () => [],
    detectGatewayApi: async () => ({ installed: false, kinds: [] }),
    cliKubeconfig: async () => ({ files: "config.yaml" }),
    getClusterInfo: async () => ({}),
  },
}));

const hit: ActionTarget = {
  context: "prod",
  kind: "Deployment",
  group: "apps",
  plural: "deployments",
  namespace: "shop",
  name: "web",
  uid: "chosen",
};
const draw = async (uid: string) => {
  const ref = createRef<ActionsRunner>();
  const onReport = vi.fn();
  getDeployment.mockResolvedValue({
    ...hit,
    uid,
    replicas: { desired: 1, ready: 1 },
  });
  await renderWithRouter(
    <PaletteActionsHost target={hit} ref={ref} onReport={onReport} />
  );
  await waitFor(() =>
    expect(onReport.mock.lastCall?.[0].reading).not.toEqual("pending")
  );
  return { ref, report: onReport.mock.lastCall?.[0] };
};

beforeEach(() => {
  useClusterStore.setState({ isConnected: true, currentContext: "prod" });
  restartDeployment.mockClear();
});
describe("acting on a palette hit", () => {
  /** The GET that fills in the menu may already be reading a new object. */
  it("refuses a replacement returned after a search hit was selected", async () => {
    const { ref, report } = await draw("new");
    expect(report.reading).toBe("failed");
    expect(report.error).toMatch(/replaced/);
    act(() => ref.current?.run("restart"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(restartDeployment).not.toHaveBeenCalled();
  });

  /** A fresh read of the chosen UID is actionable and the server must still check it. */
  it("sends the chosen UID with a confirmed palette restart", async () => {
    const { ref, report } = await draw("chosen");
    expect(report.reading).toBe("ready");
    act(() => ref.current?.run("restart"));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Restart" }));
    await waitFor(() =>
      expect(restartDeployment).toHaveBeenCalledWith("web", "shop", "chosen")
    );
  });
});
