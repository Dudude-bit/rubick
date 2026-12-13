/**
 * A workload list reads its own rows and hands them to `ResourceList`, so
 * whatever `ResourceList` does for the lists it reads itself has to be done
 * here too: nothing of it reaches rows that come from outside.
 */

import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { act, screen, within } from "@testing-library/react";
import type { ComponentType } from "react";
import { QueryClient } from "@tanstack/react-query";

import type { Scoped, UnreadNamespace } from "@/generated/types";

const store = vi.hoisted(() => ({
  state: {
    currentNamespace: "default",
    namespaceScope: [] as string[],
    isConnected: true,
    contexts: [],
  },
}));

vi.mock("@/stores/clusterStore", () => ({
  useClusterStore: vi.fn(<T,>(selector?: (s: typeof store.state) => T) =>
    typeof selector === "function" ? selector(store.state) : store.state
  ),
}));

const podRead = vi.hoisted(() => ({
  data: [] as unknown[],
  statuses: null as unknown[] | null,
  read: false,
  error: null as Error | null,
  unread: [] as unknown[],
}));
vi.mock("@/hooks/usePodsWithMetrics", () => ({
  usePodsWithMetrics: () => ({
    ...podRead,
    pods: podRead.statuses ?? podRead.data,
    podStatus: null,
    podUnread: [],
    refetchPodMetrics: vi.fn(),
  }),
}));

const attention = vi.hoisted(() => ({ items: [] as unknown[] }));
vi.mock("@/hooks/useAttention", () => ({
  useAttention: () => ({ items: attention.items }),
}));

const watch = vi.hoisted(() => ({ live: true, resyncing: false }));
vi.mock("@/hooks/useWatchedList", () => ({
  useWatchedList: () => ({
    live: watch.live,
    refresh: false,
    resyncing: watch.resyncing,
  }),
}));

vi.mock("@/lib/commands", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/commands")>();
  return { commands: { ...real.commands, listEvents: vi.fn() } };
});

import { createCpuColumn, createMemoryColumn } from "../../-list/columns";
import {
  ScreenShareProvider,
  useScreenSections,
} from "@/components/share/screen-share";
import { renderWithRouter } from "@/test/render";
import { commands } from "@/lib/commands";
import { matchDeploymentPods } from "@/lib/metrics";
import { queryKeys } from "@/lib/query-keys";
import { ResourceType } from "@/lib/resource-registry";
import { createWorkloadListPage } from "./createWorkloadListPage";
import { RowCauseText } from "./RowCauseText";

interface Item {
  name: string;
  namespace: string;
}

const deadline: UnreadNamespace = {
  namespace: "staging",
  code: "READ_DEADLINE",
  message: "the read ran out of time",
};

function page(fetchList: () => Promise<Scoped<Item>>) {
  return createWorkloadListPage<Item>({
    resourceType: ResourceType.Deployment,
    title: "Deployments",
    fetchList,
    matchPods: matchDeploymentPods,
    deleter: async () => undefined,
    columns: () => [{ accessorKey: "name", header: "Name" }],
    watch: async () => "watch-1",
  });
}

async function mount(client: QueryClient, List: ComponentType) {
  const { rerender } = await renderWithRouter(<List />, {
    client,
    at: "/c/prod/deployments",
    route: "/c/$cluster/deployments",
  });
  return () => rerender(<List />);
}

beforeEach(() => {
  watch.live = true;
  watch.resyncing = false;
  podRead.data = [];
  podRead.statuses = null;
  podRead.read = false;
  podRead.error = null;
  podRead.unread = [];
  attention.items = [];
  store.state.namespaceScope = ["prod", "staging"];
});

describe("a workload list under a live watch", () => {
  /** A timer or a refreshed attention wrapper carries no new pods and must not regroup them. */
  it("does not rescan pods for a refresh of the same workload inputs", async () => {
    const owner = vi.fn(matchDeploymentPods);
    podRead.read = true;
    podRead.data = [
      {
        name: "api-0",
        namespace: "prod",
        workload: { kind: "Deployment", name: "api" },
        status: { phase: "Running", display: "Running" },
        containers: [],
        initContainers: [],
        cpuMillicores: 10,
        memoryBytes: 4,
      },
    ];
    const List = createWorkloadListPage<Item>({
      resourceType: ResourceType.Deployment,
      title: "Deployments",
      fetchList: async () => ({
        rows: [{ name: "api", namespace: "prod" }],
        unread: [],
      }),
      matchPods: owner,
      deleter: async () => undefined,
      columns: () => [{ accessorKey: "name", header: "Name" }],
    });
    const refresh = await mount(new QueryClient(), List);
    await screen.findByText("api");
    expect(owner).toHaveBeenCalled();
    owner.mockClear();
    await refresh();
    expect(owner).not.toHaveBeenCalled();
  });

  /** The delivery and table caches key off final row identity, not an intermediate aggregate. */
  it("keeps an unaffected workload row while another pod updates and recovers from a refusal", async () => {
    podRead.read = true;
    const rows = [
      { name: "api", namespace: "prod" },
      { name: "worker", namespace: "staging" },
    ];
    const [api, worker] = rows.map(({ name, namespace }) => ({
      name: name + "-0",
      namespace,
      workload: { kind: "Deployment", name },
      status: { phase: "Running", display: "Running" },
      containers: [],
      initContainers: [],
      cpuMillicores: 10,
      memoryBytes: 4,
    }));
    podRead.data = [api, worker];
    const seen = new Map<string, Item>();
    const List = createWorkloadListPage<Item>({
      resourceType: ResourceType.Deployment,
      title: "Deployments",
      fetchList: async () => ({ rows, unread: [] }),
      matchPods: matchDeploymentPods,
      deleter: async () => undefined,
      columns: () => [
        { accessorKey: "name", header: "Name" },
        {
          id: "usage",
          header: "Usage",
          cell: ({ row }) => {
            const item = row.original;
            seen.set(item.name, item);
            return item.name + " " + (item.cpuMillicores ?? "unknown");
          },
        },
      ],
    });
    const refresh = await mount(new QueryClient(), List);
    await screen.findByText("worker 10");
    const first = seen.get("api");
    expect(first).toBeDefined();
    podRead.data = [api, { ...worker, cpuMillicores: 21 }];
    await refresh();
    expect(screen.getByText("worker 21")).toBeVisible();
    expect(seen.get("api")).toBe(first);
    podRead.unread = [deadline];
    await refresh();
    expect(screen.getByText("worker unknown")).toBeVisible();
    expect(seen.get("api")).toBe(first);
    podRead.unread = [];
    await refresh();
    expect(screen.getByText("worker 21")).toBeVisible();
    expect(seen.get("api")).toBe(first);
  });

  /** Signalling a CPU-only tick must not rerun the cause and rollout pass over every pod. */
  it("updates a usage cell without rereading pod status for a metrics tick", async () => {
    podRead.read = true;
    const cause = vi.fn(() => null);
    const api = {
      name: "api-0",
      namespace: "prod",
      workload: { kind: "Deployment", name: "api" },
      status: {
        phase: "Running",
        display: "Running",
        get cause() {
          return cause();
        },
      },
      start: { state: "settled" },
      containers: [],
      initContainers: [],
      cpuMillicores: 20,
      memoryBytes: 10,
    };
    podRead.statuses = [api];
    podRead.data = [api];
    const List = createWorkloadListPage<Item>({
      resourceType: ResourceType.Deployment,
      title: "Deployments",
      fetchList: async () => ({
        rows: [{ name: "api", namespace: "prod" }],
        unread: [],
      }),
      matchPods: matchDeploymentPods,
      deleter: async () => undefined,
      columns: () => [
        { accessorKey: "name", header: "Name" },
        { accessorKey: "cpuMillicores", header: "CPU" },
      ],
    });
    const refresh = await mount(new QueryClient(), List);
    await screen.findByText("20");
    expect(cause).toHaveBeenCalled();
    cause.mockClear();
    podRead.data = [{ ...api, cpuMillicores: 42 }];
    await refresh();
    expect(screen.getByText("42")).toBeVisible();
    expect(cause).not.toHaveBeenCalled();
  });

  /** A resync holds the last rows, but the stream cannot vouch for them until it finishes. */
  it("keeps the old rows without calling them live during a resync", async () => {
    const client = new QueryClient();
    const List = page(async () => ({
      rows: [{ name: "api", namespace: "prod" }],
      unread: [],
    }));
    const rerender = await mount(client, List);
    expect(await screen.findByText("live")).toBeVisible();
    watch.resyncing = true;
    await rerender();
    expect(screen.getByText("api")).toBeVisible();
    expect(screen.queryByText("live")).toBeNull();
    watch.resyncing = false;
    await rerender();
    expect(screen.getByText("live")).toBeVisible();
  });

  /**
   * The re-read timed out in staging, which the watch still streams. The
   * list dropped staging's rows and called it unread, and the watch went on
   * sending changes to rows the page no longer had.
   */
  it("keeps a watched namespace's rows when a re-read misses it", async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const key = queryKeys.resources(ResourceType.Deployment, "prod,staging");
    client.setQueryData<Scoped<Item>>(key, {
      rows: [
        { name: "api", namespace: "prod" },
        { name: "worker", namespace: "staging" },
      ],
      unread: [],
    });
    const List = page(async () => ({
      rows: [
        { name: "api", namespace: "prod" },
        { name: "api-2", namespace: "prod" },
      ],
      unread: [deadline],
    }));
    await mount(client, List);
    expect(await screen.findByText("worker")).toBeVisible();

    await act(() => client.invalidateQueries({ queryKey: key }));
    expect(await screen.findByText("api-2")).toBeVisible();
    expect(screen.getByText("worker")).toBeVisible();
  });
});

describe("a workload list while a new scope is read", () => {
  /**
   * The last scope's answer stands in for the new one. Its rows were counted
   * as the new scope's total, and its unread namespace was named under a
   * selection that did not contain it.
   */
  it("neither totals the last scope's rows nor names its unread namespaces", async () => {
    watch.live = false;
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    let answer = async (): Promise<Scoped<Item>> => ({
      rows: [{ name: "api", namespace: "prod" }],
      unread: [{ ...deadline, code: "FORBIDDEN" }],
    });
    const List = page(() => answer());
    const rerender = await mount(client, List);
    expect(await screen.findByText(/in staging/)).toBeVisible();

    store.state.namespaceScope = ["prod", "dev"];
    answer = () => new Promise(() => {});
    await rerender();

    expect(screen.getByText("api")).toBeVisible();
    expect(screen.queryByText(/in staging/)).toBeNull();
    expect(screen.queryByText("1 Deployment")).toBeNull();
    expect(
      screen.getByText(
        "1 Deployment, from the previous scope while this one is read"
      )
    ).toBeVisible();
  });
});

describe("the cause a workload list's row tells", () => {
  /**
   * The Deployments list said "Stalled" while the Overview and the page
   * said why. Fails if a row does not tell the cause its own pods share, or
   * a row whose namespace's pods were refused says nothing, which reads
   * exactly like pods with nothing wrong.
   */
  it("tells each row the cause its own pods share, and where they were not read", async () => {
    watch.live = false;
    podRead.read = true;
    podRead.unread = [{ ...deadline, code: "FORBIDDEN" }];
    podRead.data = [
      {
        name: "api-5d4c-x9",
        namespace: "prod",
        labels: {},
        workload: { kind: "Deployment", name: "api" },
        status: {
          phase: "Running",
          display: "CrashLoopBackOff",
          cause: {
            says: "exits",
            container: "app",
            restarts: 7,
            run: null,
            until: null,
          },
        },
        containers: [
          {
            name: "app",
            ready: false,
            started: false,
            phase: "app",
            state: {
              type: "waiting",
              reason: "CrashLoopBackOff",
              message: null,
            },
          },
        ],
        initContainers: [],
      },
    ];
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const List = createWorkloadListPage<Item>({
      resourceType: ResourceType.Deployment,
      title: "Deployments",
      fetchList: async () => ({
        rows: [
          { name: "api", namespace: "prod" },
          { name: "worker", namespace: "staging" },
        ],
        unread: [],
      }),
      matchPods: matchDeploymentPods,
      deleter: async () => undefined,
      columns: () => [
        { accessorKey: "name", header: "Name" },
        {
          id: "cause",
          header: "Cause",
          cell: ({ row }) => (
            <RowCauseText cause={row.original.podsCause} verdict="trouble" />
          ),
        },
      ],
    });
    await mount(client, List);
    expect(await screen.findByTestId("row-cause")).toHaveTextContent(
      /^1 of 1 pod: app/
    );
    expect(
      screen.getByText("pods not read, so why is not known")
    ).toBeVisible();
  });
});

describe("a workload list whose pod read failed", () => {
  /** One namespace answered with no pods, the other refused: only the first may claim nothing runs, even in Share. */
  it("keeps unread workloads distinct from idle neighbours on the screen and in Share", async () => {
    podRead.read = true;
    podRead.unread = [{ ...deadline, code: "FORBIDDEN" }];
    const List = createWorkloadListPage<Item>({
      resourceType: ResourceType.Deployment,
      title: "Deployments",
      fetchList: async () => ({
        rows: [
          { name: "api", namespace: "prod" },
          { name: "worker", namespace: "staging" },
        ],
        unread: [],
      }),
      matchPods: matchDeploymentPods,
      deleter: async () => undefined,
      columns: () => [
        { accessorKey: "name", header: "Name" },
        createCpuColumn(),
        createMemoryColumn(),
      ],
    });
    let collect: ReturnType<typeof useScreenSections> = null;
    function Probe() {
      collect = useScreenSections();
      return null;
    }
    await renderWithRouter(
      <ScreenShareProvider>
        <List />
        <Probe />
      </ScreenShareProvider>,
      { at: "/c/prod/deployments", route: "/c/$cluster/deployments" }
    );
    const allowed = (await screen.findByText("api")).closest("tr")!;
    const refused = screen.getByText("worker").closest("tr")!;
    expect(within(allowed).getAllByTitle("nothing running")).toHaveLength(2);
    expect(within(refused).queryByTitle("nothing running")).toBeNull();
    expect(within(refused).getAllByRole("img")).toHaveLength(2);
    const body = collect!().find(
      (section) => section.body.type === "table"
    )!.body;
    if (body.type !== "table") throw new Error("missing workload table");
    const words = body.rows.map((row) => row.cells.map((cell) => cell.text));
    expect(words).toContainEqual(["api", "nothing running", "nothing running"]);
    expect(words).toContainEqual(["worker", "n/a", "n/a"]);
  });

  /**
   * A token that may list Deployments and not pods: the read of one
   * namespace fails whole, and every troubled row said "reading its pods"
   * for as long as the page stayed open. Fails if a pod read that failed
   * reads as one still on its way, or one still on its way as failed.
   */
  it("says the pods were not read, and reading only while they are", async () => {
    watch.live = false;
    const List = createWorkloadListPage<Item>({
      resourceType: ResourceType.Deployment,
      title: "Deployments",
      fetchList: async () => ({
        rows: [{ name: "api", namespace: "prod" }],
        unread: [],
      }),
      matchPods: matchDeploymentPods,
      deleter: async () => undefined,
      columns: () => [
        { accessorKey: "name", header: "Name" },
        {
          id: "cause",
          header: "Cause",
          cell: ({ row }) => (
            <RowCauseText cause={row.original.podsCause} verdict="trouble" />
          ),
        },
      ],
    });
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const rerender = await mount(client, List);
    expect(await screen.findByText("reading its pods")).toBeVisible();

    podRead.error = new Error("pods is forbidden");
    await rerender();
    expect(
      await screen.findByText("pods not read, so why is not known")
    ).toBeVisible();
    expect(screen.queryByText("reading its pods")).toBeNull();
  });
});

describe("the refusals a workload list reads", () => {
  /**
   * A reader bound to two namespaces is refused the cluster-wide events
   * read, and the list asked for exactly that whenever more than one was
   * selected: a Job whose pods the API server refuses read "Pending" where
   * its page and peek, asking the namespace, said FailedCreate. Fails if the
   * list asks the whole cluster for a selection of several.
   */
  it("asks each selected namespace for its own, never the whole cluster", async () => {
    watch.live = false;
    podRead.read = true;
    vi.mocked(commands.listEvents).mockImplementation(async (filters) => {
      const namespace = filters?.namespace ?? null;
      if (namespace === null)
        throw { code: "FORBIDDEN", message: "events is forbidden" };
      if (namespace !== "prod") return [];
      return [
        {
          name: "migrate.1",
          namespace: "prod",
          uid: "e1",
          type: "Warning",
          reason: "FailedCreate",
          message:
            'Error creating: pods "migrate-x" is forbidden: exceeded quota: compute, requested: pods=1, used: pods=10, limited: pods=10',
          source: "job-controller",
          involvedObject: {
            kind: "Job",
            name: "migrate",
            namespace: "prod",
            uid: "job-1",
          },
          count: 3,
          firstTimestamp: null,
          lastTimestamp: "2026-11-12T10:00:00Z",
        },
      ];
    });
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const List = createWorkloadListPage<Item & { uid: string }>({
      resourceType: ResourceType.Job,
      title: "Jobs",
      fetchList: async () => ({
        rows: [
          { name: "migrate", namespace: "prod", uid: "job-1" },
          { name: "report", namespace: "staging", uid: "job-2" },
        ],
        unread: [],
      }),
      matchPods: matchDeploymentPods,
      deleter: async () => undefined,
      columns: () => [
        { accessorKey: "name", header: "Name" },
        {
          id: "cause",
          header: "Cause",
          cell: ({ row }) => <span>{row.original.podsCause.says}</span>,
        },
      ],
    });
    await mount(client, List);
    expect(await screen.findByText("refused")).toBeVisible();
    expect(screen.getAllByText("read")).toHaveLength(1);
    const asked = vi
      .mocked(commands.listEvents)
      .mock.calls.map(([filters]) => filters?.namespace);
    expect(new Set(asked)).toEqual(new Set(["prod", "staging"]));
  });
});

describe("the problem a workload list's row carries", () => {
  /**
   * The sidebar showed a problem dot for a Deployment whose row said plain
   * Ready. Fails if a row does not get what another object raises against
   * it, or a row nothing opens gets one.
   */
  it("hands each row what the shell's problem count holds against it", async () => {
    watch.live = false;
    attention.items = [
      {
        key: "hpa",
        tone: "warn",
        kind: "HorizontalPodAutoscaler",
        name: "api",
        namespace: "prod",
        reason: "TooManyReplicas",
        detail: null,
        opens: { kind: "Deployment", name: "api", namespace: "prod" },
      },
    ];
    const List = createWorkloadListPage<Item>({
      resourceType: ResourceType.Deployment,
      title: "Deployments",
      fetchList: async () => ({
        rows: [
          { name: "api", namespace: "prod" },
          { name: "worker", namespace: "prod" },
        ],
        unread: [],
      }),
      matchPods: matchDeploymentPods,
      deleter: async () => undefined,
      columns: () => [
        { accessorKey: "name", header: "Name" },
        {
          id: "problem",
          header: "Problem",
          cell: ({ row }) => row.original.problem?.title ?? "none",
        },
      ],
    });
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    await mount(client, List);
    expect(await screen.findByText("TooManyReplicas")).toBeVisible();
    expect(screen.getAllByText("none")).toHaveLength(1);
  });

  /**
   * argocd-repo-server read a green "Ready 2/2" beside two pods failing their
   * liveness probe. Fails if a workload's row stops carrying its pods' rows.
   */
  it("hands a workload's row its pods' rows, counted once each", async () => {
    watch.live = false;
    attention.items = ["api-7d4-a", "api-7d4-b"].map((name) => ({
      key: name,
      tone: "warn",
      kind: "Pod",
      name,
      namespace: "prod",
      reason: "Unhealthy",
      detail: null,
      workload: { kind: "Deployment", name: "api" },
      opens: { kind: "Pod", name, namespace: "prod" },
    }));
    const List = createWorkloadListPage<Item>({
      resourceType: ResourceType.Deployment,
      title: "Deployments",
      fetchList: async () => ({
        rows: [
          { name: "api", namespace: "prod" },
          { name: "worker", namespace: "prod" },
        ],
        unread: [],
      }),
      matchPods: matchDeploymentPods,
      deleter: async () => undefined,
      columns: () => [
        { accessorKey: "name", header: "Name" },
        {
          id: "problem",
          header: "Problem",
          cell: ({ row }) =>
            row.original.problem
              ? `${row.original.problem.n} ${row.original.problem.title}`
              : "none",
        },
      ],
    });
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    await mount(client, List);
    expect(await screen.findByText("2 Unhealthy")).toBeVisible();
    expect(screen.getAllByText("none")).toHaveLength(1);
  });
});
