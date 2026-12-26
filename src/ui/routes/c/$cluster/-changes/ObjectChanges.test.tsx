import { act, screen, waitFor } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { queryKeys } from "@/lib/query-keys";
import { forgetRefusals } from "@/lib/refusals";
import { formatWhen } from "@/lib/utils";
import type {
  ObservedSpan,
  TimelinePage,
  TimelineRow,
} from "@/generated/types";
import { useClusterStore } from "@/stores/clusterStore";
import { renderWithRouter, testQueryClient } from "@/test/render";
import { layOutVirtualLists } from "@/test/virtual-layout";
import { ObjectChanges } from "./ObjectChanges";

const LEDGER = {
  uid: "ledger-uid",
  kind: "Deployment" as const,
  name: "ledger",
  namespace: "team-blind",
  labels: {},
  annotations: {},
  createdAt: null,
};

/** A page of the timeline as the backend answers it. */
function page(over: Partial<TimelinePage> = {}): TimelinePage {
  return {
    rows: [],
    more: false,
    newest: 0,
    spans: { followed: [], meta: [] },
    down: null,
    letGo: { changes: null, warnings: null, normal: null },
    keeping: { says: "kept" },
    unreadable: 0,
    epoch: 0,
    identity: { says: "known" },
    vouched: [{ first: 0, last: null }],
    attribution: 0,
    ...over,
  };
}

const span = (over: Partial<ObservedSpan>): ObservedSpan => ({
  from: 0,
  seenAt: 0,
  to: null,
  unwatched: [],
  unwatchedIn: [],
  scope: [],
  kinds: ["Deployment", "Service"],
  ...over,
});

/** Every list and get answers empty, and the timeline with `timeline`. */
function answering(
  timeline: TimelinePage,
  also?: (command: string) => unknown
) {
  vi.mocked(invoke).mockImplementation(async (command: string) => {
    const said = also?.(command);
    if (said !== undefined) return said;
    if (command === "detect_in_cluster_extensions") return [];
    if (command === "timeline_read") return timeline;
    return command.startsWith("list_") || command.startsWith("get_")
      ? []
      : undefined;
  });
}

let unlaid = () => {};
beforeEach(() => {
  forgetRefusals();
  useClusterStore.setState({ isConnected: true, currentContext: "prod" });
  unlaid = layOutVirtualLists();
});
afterEach(() => unlaid());

/**
 * Sam opened big-pull's page before applying it, and its Revisions kept the
 * NotFound from then beside the Deployment Ready. Fails if the timeline says
 * the revisions could not be read once the page has read the Deployment, or
 * does not ask for them again.
 */
it("reads a NotFound from before the Deployment was made as still reading, and asks again", async () => {
  let asked = 0;
  answering(page(), (command) => {
    if (command !== "get_deployment_replicasets") return undefined;
    asked += 1;
    return asked === 1
      ? Promise.reject({
          code: "NOT_FOUND",
          message: 'deployments.apps "ledger" not found',
        })
      : new Promise(() => {});
  });
  const client = testQueryClient();
  await renderWithRouter(<ObjectChanges subject={LEDGER} />, {
    at: "/c/prod",
    client,
  });
  expect(
    await screen.findByText(/The revisions could not be read/)
  ).toBeInTheDocument();

  client.setQueryData(queryKeys.detail("Deployment", "team-blind", "ledger"), {
    uid: "uid",
  });

  await waitFor(() =>
    expect(screen.queryByText(/The revisions could not be read/)).toBeNull()
  );
  await waitFor(() => expect(asked).toBe(2));
});

/**
 * The same stretch on a Deployment's own tab read "since" for up to 30 s
 * after the next watch began, while the page's clock waited for its next
 * half minute. Fails if the stretch's end waits for that clock.
 */
it("ends a stretch the moment the next watch begins, not at the next tick of the page's clock", async () => {
  const at = Date.parse("2026-10-12T11:44:20Z");
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(at);
  try {
    const blind = ["team-blind"];
    answering(
      page({
        spans: {
          followed: [
            span({
              from: at - 10 * 60_000,
              seenAt: at - 2 * 60_000,
              to: at - 2 * 60_000,
              scope: blind,
            }),
            span({
              from: at - 2 * 60_000,
              seenAt: at - 10_000,
              to: at - 10_000,
              scope: ["team-checkout"],
            }),
            span({ from: at - 10_000, seenAt: at - 10_000, scope: blind }),
          ],
          meta: [],
        },
      })
    );
    await renderWithRouter(<ObjectChanges subject={LEDGER} />, {
      at: "/c/prod",
    });
    const ended = `Watching other namespaces, not this one, ${formatWhen(at - 2 * 60_000, "moment")} to ${formatWhen(at - 10_000, "moment")}`;
    expect(await screen.findByText(ended)).toBeInTheDocument();
    expect(screen.queryByText(/not this one, since/)).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

/**
 * A rollout made revision 8 while the tab was open: the header said 8 and
 * this tab went on marking 7 current for up to 30 s, so 7 had no Roll back
 * and a rollback to 6 was previewed against 7. Fails if the tab reads the
 * revisions slower than the page around it reads the same fact.
 */
it("reads the revisions again within seconds, as the page's header does", async () => {
  let asked = 0;
  answering(page(), (command) => {
    if (command === "get_deployment_replicasets") asked += 1;
    return undefined;
  });
  await renderWithRouter(<ObjectChanges subject={LEDGER} />, {
    at: "/c/prod",
  });
  await waitFor(() => expect(asked).toBe(1));
  await waitFor(() => expect(asked).toBeGreaterThan(1), { timeout: 6000 });
}, 10_000);

const change = (over: Partial<TimelineRow>): TimelineRow => ({
  id: "1",
  seq: 1,
  at: Date.now() - 60_000,
  kind: "Service",
  group: "",
  namespace: "shop",
  name: "web",
  what: {
    says: "changed",
    fields: [
      {
        says: "moved",
        path: "spec.selector.app",
        from: "web-v1",
        to: "web-v2",
      },
      { says: "notKept", path: "metadata.annotations[x]", was: true, is: true },
    ],
    more: 0,
    before: null,
  },
  atRelist: false,
  ...over,
});

/**
 * Every object page has the tab, not only a workload's. Fails if a Service's
 * recorded change is not drawn in its own field paths, or a value the
 * timeline never kept reads as one that did not change.
 */
it("draws a Service's recorded change in its own field paths", async () => {
  answering(
    page({
      rows: [change({})],
      spans: { followed: [span({ from: Date.now() - 3_600_000 })], meta: [] },
    })
  );
  await renderWithRouter(
    <ObjectChanges
      subject={{
        kind: "Service",
        name: "web",
        namespace: "shop",
        createdAt: null,
      }}
    />,
    { at: "/c/prod" }
  );
  expect(await screen.findByText("spec.selector.app")).toBeInTheDocument();
  expect(screen.getByText("web-v2")).toBeInTheDocument();
  expect(
    screen.getByText("metadata.annotations[x] changed (values are not kept)")
  ).toBeInTheDocument();
});

/**
 * The object's own tab drew a row a refused connection recorded as its
 * history. Fails if the tab does not say of a row outside every vouched
 * stretch that it may be another cluster's, or says it of one inside.
 */
it("says of a row no read placed that it may be another cluster's", async () => {
  answering(
    page({
      rows: [
        change({ id: "2", seq: 2 }),
        change({ id: "1", seq: 1, at: Date.now() - 120_000 }),
      ],
      spans: { followed: [span({ from: Date.now() - 3_600_000 })], meta: [] },
      vouched: [{ first: 2, last: null }],
    })
  );
  await renderWithRouter(
    <ObjectChanges
      subject={{
        kind: "Service",
        name: "web",
        namespace: "shop",
        createdAt: null,
      }}
    />,
    { at: "/c/prod" }
  );
  expect(
    await screen.findAllByText(
      /^Recorded under this name while which cluster this is could not be checked/
    )
  ).toHaveLength(1);
});

const history = (kind: string, uid: string) => [
  {
    name: `ledger-${uid}`,
    uid: `record-${uid}`,
    ...(kind === "Deployment"
      ? {
          ownerReferences: [{ uid, controller: true, kind, name: LEDGER.name }],
        }
      : { ownerUid: uid }),
    revision: kind === "Deployment" ? "1" : 1,
    currentRevision: "2",
    current: false,
    createdAt: new Date(Date.now() - 60_000).toISOString(),
    annotations: {},
    containers: [],
    initContainers: [],
    templateAnnotations: {},
    templateRead: true,
    template: { spec: { containers: [{ name: "app", image: `app:${uid}` }] } },
  },
];

/** A delayed reply for A cannot replace B's revision 1, which records a different image. */
it.each(["Deployment", "StatefulSet", "DaemonSet"])(
  "ignores the late history of an earlier %s after replacement",
  async (kind) => {
    let release!: (rows: unknown[]) => void;
    let requests = 0;
    answering(page(), (command) => {
      if (
        command !==
        (kind === "Deployment"
          ? "get_deployment_replicasets"
          : "get_controller_revisions")
      )
        return;
      requests++;
      return requests === 1
        ? new Promise((resolve) => {
            release = resolve;
          })
        : history(kind, "second");
    });
    const show = (uid: string) => (
      <ObjectChanges subject={{ ...LEDGER, kind, uid }} />
    );
    const view = await renderWithRouter(show("first"), { at: "/c/prod" });
    await waitFor(() => expect(requests).toBe(1));
    await view.rerender(show("second"));
    await act(async () => release(history(kind, "first")));
    expect(await screen.findByText("ledger-second")).toBeVisible();
    expect(screen.queryByText("ledger-first")).toBeNull();
    expect(
      screen.getByRole("button", { name: /Roll back to this/ })
    ).toBeVisible();
  }
);

/** A new request can race a second replacement at the API server as well as the cache. */
it.each(["Deployment", "StatefulSet", "DaemonSet"])(
  "never offers a rollback for another %s owner's history",
  async (kind) => {
    answering(page(), (command) => {
      if (
        command ===
        (kind === "Deployment"
          ? "get_deployment_replicasets"
          : "get_controller_revisions")
      )
        return history(kind, "other");
    });
    await renderWithRouter(<ObjectChanges subject={{ ...LEDGER, kind }} />, {
      at: "/c/prod",
    });
    expect(
      await screen.findByText(/The revisions could not be read/)
    ).toHaveTextContent(/This object was replaced/);
    expect(screen.queryByText("ledger-other")).toBeNull();
    expect(
      screen.queryByRole("button", { name: /Roll back to this/ })
    ).toBeNull();
  }
);

/**
 * A change to a Deployment's template names the revision it replaced.
 * Fails if "Roll back to before this" is not offered on it, or is offered
 * on a change the object named no revision for.
 */
it("offers to roll back to the revision before a template change", async () => {
  const replicaSet = (revision: string, current: boolean) => ({
    uid: `rs-${revision}`,
    ownerReferences: [{ controller: true, uid: LEDGER.uid }],
    name: `ledger-${revision}`,
    revision,
    currentRevision: current ? revision : "4",
    createdAt: new Date(Date.now() - 3_600_000).toISOString(),
    annotations: {},
    containers: [],
    initContainers: [],
    templateAnnotations: {},
    template: {},
  });
  answering(
    page({
      rows: [
        change({
          id: "2",
          seq: 2,
          kind: "Deployment",
          group: "apps",
          namespace: "team-blind",
          name: "ledger",
          what: {
            says: "changed",
            fields: [
              {
                says: "moved",
                path: "spec.template.spec.containers[app].image",
                from: "a",
                to: "b",
              },
            ],
            more: 0,
            before: "3",
          },
        }),
        change({
          id: "1",
          seq: 1,
          at: Date.now() - 120_000,
          kind: "Deployment",
          group: "apps",
          namespace: "team-blind",
          name: "ledger",
          what: {
            says: "changed",
            fields: [
              { says: "moved", path: "spec.replicas", from: "1", to: "2" },
            ],
            more: 0,
            before: null,
          },
        }),
      ],
    }),
    (command) =>
      command === "get_deployment_replicasets"
        ? [replicaSet("3", false), replicaSet("4", true)]
        : command === "check_access"
          ? { allowed: true, reason: null }
          : undefined
  );
  await renderWithRouter(<ObjectChanges subject={LEDGER} />, {
    at: "/c/prod",
  });
  expect(await screen.findAllByText("Roll back to before this")).toHaveLength(
    1
  );
});

/**
 * A timeline that could not be read holds no spans, and the tab drew the
 * whole week as "Not observed" beside the failure. Fails if a failed read
 * claims anything about when this app was watching.
 */
it("draws no stretch as watched or unwatched from a timeline it could not read", async () => {
  answering(page(), (command) =>
    command === "timeline_read"
      ? Promise.reject(new Error("disk refused"))
      : undefined
  );
  await renderWithRouter(<ObjectChanges subject={LEDGER} />, { at: "/c/prod" });
  expect(
    await screen.findByText(/^The timeline could not be read: /)
  ).toBeInTheDocument();
  expect(screen.queryByText(/^Not observed /)).toBeNull();
  expect(screen.queryByText("Nothing on this clock in the window.")).toBeNull();
  answering(page());
  act(() => screen.getByRole("button", { name: "Try the read again" }).click());
  await waitFor(() =>
    expect(screen.queryByText(/^The timeline could not be read: /)).toBeNull()
  );
  expect(
    screen.queryByRole("button", { name: "Try the read again" })
  ).toBeNull();
});

/**
 * A custom resource of kind Deployment in another group opened its Changes
 * tab, and the tab read the built-in Deployment of the same name: its
 * ReplicaSets as this object's revisions, or a NotFound as its history.
 * Fails if a namesake in another group reads the built-in kind's revisions.
 */
it("reads a controller's revisions only for the built-in kind of that name", async () => {
  const asked: string[] = [];
  answering(page(), (command) => {
    asked.push(command);
    return undefined;
  });
  await renderWithRouter(
    <ObjectChanges
      subject={{ ...LEDGER, group: "apps.example.io", kind: "Deployment" }}
    />,
    { at: "/c/prod" }
  );
  await waitFor(() => expect(asked).toContain("timeline_read"));
  expect(asked).not.toContain("get_deployment_replicasets");
  asked.length = 0;
  await renderWithRouter(<ObjectChanges subject={LEDGER} />, { at: "/c/prod" });
  await waitFor(() => expect(asked).toContain("get_deployment_replicasets"));
});

/**
 * Opened from a moment on, a tab whose timeline could not be read said
 * nothing changed since then. Fails if a failed read is drawn as a quiet
 * stretch from that moment.
 */
it("says nothing of the moment it was opened from when the timeline could not be read", async () => {
  answering(page(), (command) =>
    command === "timeline_read"
      ? Promise.reject(new Error("disk refused"))
      : undefined
  );
  await renderWithRouter(<ObjectChanges subject={LEDGER} />, {
    at: "/c/prod?since=2026-11-17T10%3A00%3A00.000Z",
  });
  expect(
    await screen.findByText(/^The timeline could not be read: /)
  ).toBeInTheDocument();
  expect(screen.queryByText(/^Nothing on this clock since/)).toBeNull();
});

/**
 * Opened from a moment on, the tab read its timeline, and the catch-up after
 * it failed: it said "Nothing on this clock since" beside the failure.
 * Fails if a stretch a failed read could not cover is drawn as quiet from
 * that moment.
 */
it("says nothing of the moment it was opened from when a read after the first failed", async () => {
  // Watched all along, so a read that answered would draw no gap after the moment.
  const watched = page({
    spans: {
      followed: [
        span({
          from: Date.parse("2026-11-17T09:00:00Z"),
          seenAt: Date.now(),
          to: null,
        }),
      ],
      meta: [],
    },
  });
  let reads = 0;
  answering(watched, (command) => {
    if (command !== "timeline_read") return undefined;
    reads += 1;
    return reads === 1 ? watched : Promise.reject(new Error("disk refused"));
  });
  await renderWithRouter(<ObjectChanges subject={LEDGER} />, {
    at: "/c/prod?since=2026-11-17T10%3A00%3A00.000Z",
  });
  expect(
    await screen.findByText(/^The timeline could not be read: /)
  ).toBeInTheDocument();
  expect(screen.queryByText(/^Nothing on this clock since/)).toBeNull();
});

/** A successful empty response cannot identify its owner unless the server checked the requested UID. */
it("asks the controller for the selected Deployment's UID before showing empty history", async () => {
  vi.mocked(invoke).mockClear();
  answering(page());
  await renderWithRouter(<ObjectChanges subject={LEDGER} />, { at: "/c/prod" });
  await waitFor(() =>
    expect(invoke).toHaveBeenCalledWith(
      "get_deployment_replicasets",
      expect.objectContaining({
        name: LEDGER.name,
        namespace: LEDGER.namespace,
        expectedUid: LEDGER.uid,
      })
    )
  );
});
