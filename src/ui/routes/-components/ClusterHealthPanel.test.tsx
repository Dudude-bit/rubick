import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vite-plus/test";

import type { ContextInfo } from "@/generated/types";
import { renderWithRouter } from "@/test/render";

const health = vi.hoisted(() => ({
  data: [] as unknown[],
  refetch: vi.fn(),
  error: null as Error | null,
  isPending: false,
}));

vi.mock("@/hooks/useClusterHealth", () => ({
  useClusterHealth: () => ({
    data: health.data,
    isPending: health.isPending,
    isFetching: false,
    error: health.error,
    refetch: health.refetch,
  }),
}));

import { ClusterHealthPanel } from "./ClusterHealthPanel";

const context = (name: string) => ({ name }) as ContextInfo;

describe("cluster health panel", () => {
  it("shows reading before the first batch answer", async () => {
    health.data = [];
    health.error = null;
    health.isPending = true;

    await renderWithRouter(
      <ClusterHealthPanel contexts={[context("prod")]} onSelect={() => {}} />,
      { at: "/", route: "/" }
    );

    expect(screen.getByText("reading")).toBeVisible();
    health.isPending = false;
  });

  it("shows a batch error and keeps retry available", async () => {
    health.data = [];
    health.error = new Error("kubeconfig unavailable");
    health.isPending = false;
    health.refetch.mockClear();

    await renderWithRouter(
      <ClusterHealthPanel contexts={[context("prod")]} onSelect={() => {}} />,
      { at: "/", route: "/" }
    );

    expect(screen.getByText(/kubeconfig unavailable/)).toBeVisible();
    await userEvent.click(
      screen.getByRole("button", { name: "Read prod again" })
    );
    expect(health.refetch).toHaveBeenCalledTimes(1);
    health.error = null;
  });

  it("keeps healthy, attention, unread and failed contexts visibly distinct", async () => {
    health.data = [
      {
        context: "prod",
        status: "healthy",
        attention: [],
        unconfirmed: [],
        reason: null,
        lastRead: "2026-12-30T00:00:00Z",
        complete: true,
      },
      {
        context: "stage",
        status: "attention",
        attention: [
          {
            severity: "warning",
            kind: "Pod",
            name: "api-0",
            namespace: "shop",
            reason: "CrashLoopBackOff",
            detail: null,
            since: null,
            restarts: 3,
            foldedPods: null,
            replaced: false,
            workload: null,
            node: null,
          },
        ],
        unconfirmed: [],
        reason: null,
        lastRead: "2026-12-30T00:00:00Z",
        complete: false,
      },
      {
        context: "dev",
        status: "unread",
        attention: [],
        unconfirmed: [],
        reason: "forbidden",
        lastRead: null,
        complete: false,
      },
      {
        context: "offline",
        status: "failed",
        attention: [],
        unconfirmed: [],
        reason: "timed out",
        lastRead: null,
        complete: false,
      },
    ];

    await renderWithRouter(
      <ClusterHealthPanel
        contexts={[
          context("prod"),
          context("stage"),
          context("dev"),
          context("offline"),
        ]}
        onSelect={() => {}}
      />,
      { at: "/", route: "/" }
    );

    expect(screen.getByText("healthy")).toBeVisible();
    expect(screen.getByText(/needs attention/)).toBeVisible();
    expect(screen.getByText(/CrashLoopBackOff/)).toBeVisible();
    expect(screen.getByText(/could not be fully read/)).toBeVisible();
    expect(screen.getByText(/forbidden/)).toBeVisible();
    expect(screen.getByText(/could not be read/)).toBeVisible();
    expect(screen.getByText(/timed out/)).toBeVisible();
  });

  it("offers retry for unread and failed contexts", async () => {
    health.refetch.mockClear();
    health.data = [
      {
        context: "offline",
        status: "failed",
        attention: [],
        unconfirmed: [],
        reason: "timed out",
        lastRead: null,
        complete: false,
      },
    ];

    await renderWithRouter(
      <ClusterHealthPanel
        contexts={[context("offline")]}
        onSelect={() => {}}
      />,
      { at: "/", route: "/" }
    );
    const retry = await screen.findByRole("button", {
      name: "Read offline again",
    });
    expect(retry).toBeVisible();
    await userEvent.click(retry);
    expect(health.refetch).toHaveBeenCalledTimes(1);
  });

  it("opens the selected context through the existing switch callback", async () => {
    const user = userEvent.setup();
    health.data = [
      {
        context: "prod",
        status: "healthy",
        attention: [],
        unconfirmed: [],
        reason: null,
        lastRead: "2026-12-30T00:00:00Z",
        complete: true,
      },
    ];
    const onSelect = vi.fn();

    await renderWithRouter(
      <ClusterHealthPanel contexts={[context("prod")]} onSelect={onSelect} />,
      { at: "/", route: "/" }
    );

    await user.click(screen.getByRole("button", { name: /prod/ }));
    expect(onSelect).toHaveBeenCalledWith("prod");
  });
});
