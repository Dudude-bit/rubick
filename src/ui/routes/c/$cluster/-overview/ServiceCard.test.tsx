import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import {
  ScreenShareProvider,
  useScreenSections,
} from "@/components/share/screen-share";
import type { ChainPath } from "@/lib/connections";
import { renderWithRouter } from "@/test/render";

const chain = vi.hoisted(() => ({ paths: [] as ChainPath[] }));
const read = vi.hoisted(() => ({
  error: null as unknown,
  workload: { replicas: 1, readyReplicas: 1, rollout: null as unknown },
}));

vi.mock("@/hooks/useConnections", () => ({
  useConnections: () => ({
    data: read.error
      ? undefined
      : {
          subject: {
            kind: "Deployment",
            name: "payments",
            namespace: "shop",
            existence: "present",
            facts: {
              kind: "workload",
              ...read.workload,
              revision: null,
              current: null,
            },
          },
          edges: [],
          published: [],
          stops: [],
          notLookedAt: [],
        },
    error: read.error,
    isPending: false,
  }),
}));

vi.mock("@/lib/connections", async (original) => ({
  ...(await original<typeof import("@/lib/connections")>()),
  trafficChains: () => chain.paths,
}));

import { ServiceCard } from "./ServiceCard";
import { lastChangeOf, pinShare } from "./service-card-share";
import { translate } from "@/i18n";
import { useLocaleStore } from "@/stores/localeStore";
import { usePinnedServiceNotificationsStore } from "@/stores/pinnedServiceNotificationsStore";
import type { T } from "@/i18n/useT";

/** Every row placed by a read, for tests that are not about placing. */
const PLACED = [{ first: 0, last: null }];

const t: T = (section, key, values) => translate("en", section, key, values);

const pin = {
  context: "prod",
  kind: "Deployment",
  namespace: "shop",
  name: "payments",
  pinnedAt: 1,
};

const mount = (servicePin = pin) =>
  renderWithRouter(<ServiceCard pin={servicePin} onUnpin={() => {}} />, {
    at: "/c/prod",
    route: "/c/$cluster",
  });

beforeEach(() => {
  read.error = null;
  read.workload = { replicas: 1, readyReplicas: 1, rollout: null };
  usePinnedServiceNotificationsStore.setState({
    all: false,
    overrides: {},
    states: {},
  });
});

describe("what a card says about its state", () => {
  it("offers a per-service desktop notification toggle", async () => {
    await mount();

    const toggle = screen.getByRole("button", {
      name: "Notify when this service breaks",
    });
    await userEvent.click(toggle);
    expect(usePinnedServiceNotificationsStore.getState().enabledFor(pin)).toBe(
      true
    );
  });

  /**
   * The card handed the state only the message, and the code the backend
   * sent with it was lost on the way: a deleted Deployment read as "could
   * not read" rather than as gone.
   */
  it("says a pinned workload the cluster no longer has is gone", async () => {
    const said = "Resource not found: Deployment/payments in namespace shop";
    read.error = new Error(
      `Tauri command 'getResourceConnections' failed: ${said}`,
      { cause: { code: "NOT_FOUND", message: said } }
    );

    await mount();

    expect(screen.getByText(/does not exist|не существует/i)).toBeVisible();
  });
});

describe("what a card says about a rollout", () => {
  /**
   * A stalled Deployment's card drew the badge "Stalled" among Russian
   * words. Fails if the badge goes back to the code.
   */
  it("words the rollout verdict in the reader's language", async () => {
    read.workload = {
      replicas: 2,
      readyReplicas: 0,
      rollout: { state: "stalled", message: null, serving: 0 },
    };
    useLocaleStore.setState({ choice: "ru" });
    try {
      await mount();
      expect(screen.getByText("Застрял")).toBeVisible();
      expect(screen.queryByText("Stalled")).toBeNull();
    } finally {
      useLocaleStore.setState({ choice: null });
    }
  });
});

describe("what a card says about a way in", () => {
  /**
   * The thesis of this app, on the card that summarises it. An address
   * whose backing nobody read drew exactly like one confirmed to be
   * serving — and an address is the entry a reader would actually click,
   * which is the one that is never known until a published hop matches it.
   */
  it("says the backing was not read rather than drawing it as working", async () => {
    chain.paths = [
      {
        key: "c",
        broken: false,
        hops: [
          {
            at: "object",
            object: {
              kind: "Ingress",
              name: "shop",
              namespace: "shop",
              existence: "present",
              facts: null,
            },
            self: false,
            detail: null,
            via: null,
            urls: ["https://shop.example.com"],
            address: null,
          },
        ],
      },
    ] as unknown as ChainPath[];

    await mount();

    expect(screen.getByText("https://shop.example.com")).toBeVisible();
    const way = screen.getByText("https://shop.example.com").closest("li")!;
    expect(within(way).getByText(/not read yet|не читали/i)).toBeVisible();
  });

  /** And a Service read to have nothing behind it still says so, in warning. */
  it("keeps saying when a service really has nothing behind it", async () => {
    chain.paths = [
      {
        key: "c",
        broken: false,
        hops: [
          {
            at: "published",
            published: {
              service: {
                kind: "Service",
                name: "payments",
                namespace: "shop",
                existence: "present",
                facts: null,
              },
              source: "slices",
              slices: 1,
              ready: 0,
              draining: 0,
              notReady: 2,
              unrouted: 0,
              unroutedReady: 0,
              ports: [],
              endpoints: [],
              whole: true,
              unpublished: [],
              stop: null,
            },
            first: null,
            address: null,
            summary: "",
            tone: "warn",
          },
        ],
      },
    ] as unknown as ChainPath[];

    await mount();

    expect(screen.getByText(/nothing behind|ничего нет/i)).toBeVisible();
  });

  const shutChain = (): ChainPath[] => {
    const service = {
      kind: "Service",
      name: "payments",
      namespace: "shop",
      existence: "present",
      facts: null,
    };
    return [
      {
        key: "c",
        broken: true,
        hops: [
          {
            at: "published",
            published: {
              service,
              source: "slices",
              slices: 1,
              ready: 2,
              draining: 0,
              notReady: 0,
              unrouted: 0,
              unroutedReady: 0,
              ports: [],
              endpoints: [],
              whole: true,
              unpublished: [],
              stop: {
                reason: "policyRefuses",
                service,
                policies: ["deny-all"],
                ports: [8080],
                noRules: true,
                client: null,
              },
            },
            first: null,
            address: null,
            summary: "",
            tone: "ok",
          },
        ],
      },
    ] as unknown as ChainPath[];
  };

  /** Ready pods behind a policy that admits nobody drew the way in as live. */
  it("says a way in a policy shuts is shut, in red", async () => {
    chain.paths = shutChain();

    await mount();

    const word = screen.getByText(
      /^(shut by NetworkPolicy|закрыто NetworkPolicy)$/
    );
    expect(word).toHaveClass("text-err");
    expect(screen.queryByText(/nothing behind|ничего нет/i)).toBeNull();
  });

  /** The header read "1/1 ready" in green over the only way in, shut. */
  it("says in the header that every way in is shut, and stops calling the count green", async () => {
    chain.paths = shutChain();
    await mount();
    expect(
      screen.getByText(
        /^(every way in shut by NetworkPolicy|все входы закрыты NetworkPolicy)$/
      )
    ).toHaveClass("text-err");
    expect(screen.getByText("1/1 ready")).not.toHaveClass("text-ok");
  });

  /**
   * door-shut's header read "1/1 ready" in green and nothing else over three
   * dead ways in, because a fourth one served. Fails if some ways read as
   * down leave the header silent, or paint it as though none served.
   */
  it("says in the header how many ways in do not serve where another does", async () => {
    const serving = structuredClone(shutChain()[0]);
    const hop = serving.hops[0];
    if (hop.at !== "published") throw new Error("published hop expected");
    hop.published.service.name = "payments-internal";
    hop.published.stop = null;
    chain.paths = [...shutChain(), { ...serving, key: "d", broken: false }];

    await mount();

    expect(
      screen.getByText(
        /^(1 of 2 ways in does not serve|1 из 2 входов не обслуживается)$/
      )
    ).toHaveClass("text-warn");
    expect(screen.getByText("1/1 ready")).toHaveClass("text-ok");
    expect(screen.queryByText(/every way in|все входы/)).toBeNull();
  });

  /**
   * log-demo's card ended its list on "12 more" that nothing could open, so
   * the header counted ways in the card would not show. Fails if the line
   * goes back to text, or opening it leaves any way in out.
   */
  it("opens the ways in past the first three, and closes them again", async () => {
    chain.paths = ["a", "b", "c", "d", "e"].map((name) => {
      const path = structuredClone(shutChain()[0]);
      const hop = path.hops[0];
      if (hop.at !== "published") throw new Error("published hop expected");
      hop.published.service.name = `svc-${name}`;
      hop.published.stop = null;
      return { ...path, key: name, broken: false };
    });

    await mount();

    expect(screen.queryByText("svc-d")).toBeNull();
    await userEvent.click(
      screen.getByRole("button", { name: /^(2 more|ещё 2)$/ })
    );
    for (const name of ["svc-a", "svc-b", "svc-c", "svc-d", "svc-e"])
      expect(screen.getByText(name)).toBeVisible();
    await userEvent.click(
      screen.getByRole("button", { name: /^(Show fewer|Показать меньше)$/ })
    );
    expect(screen.queryByText("svc-e")).toBeNull();
    expect(
      screen.getByRole("button", { name: /^(2 more|ещё 2)$/ })
    ).toHaveAttribute("aria-expanded", "false");
  });
});

describe("what a card offers Share", () => {
  /** Deleting the `ref` on the name row breaks this: a pinned service's
   *  card would offer a section with no way back to the object it is about. */
  it("carries a ref back to the pinned object on the name row", () => {
    const section = pinShare(
      pin,
      { state: "ready", ready: 2, total: 2 },
      { entries: [], known: true },
      [],
      null,
      [],
      t
    );
    expect(section.body.type).toBe("facts");
    const rows = section.body.type === "facts" ? section.body.rows : [];
    expect(rows[0]).toMatchObject({
      values: [
        { text: "payments", ref: { kind: "Deployment", stem: "payments" } },
      ],
    });
    expect(rows[1]).toMatchObject({ values: [{ role: "ok" }] });
  });

  /** The Share listed every way in bare, beside a card that said one was
   *  shut and another had nothing behind it. */
  it("says beside each way in what the card says beside it", () => {
    const way = {
      url: null,
      detail: null,
      servingKnown: true,
      unsure: false,
      address: null,
    };
    const section = pinShare(
      pin,
      { state: "ready", ready: 2, total: 2 },
      {
        entries: [
          { ...way, key: "a", label: "web", serving: false, shut: true },
          { ...way, key: "b", label: "api", serving: false, shut: false },
          { ...way, key: "c", label: "shop", serving: true, shut: false },
          {
            ...way,
            key: "d",
            label: "edge",
            serving: false,
            servingKnown: false,
            shut: false,
            unsure: true,
          },
          {
            ...way,
            key: "e",
            label: "cold",
            serving: true,
            shut: false,
            address: "noController",
          },
        ],
        known: true,
      },
      [],
      null,
      [],
      t
    );
    const rows = section.body.type === "facts" ? section.body.rows : [];
    expect(rows[2]).toMatchObject({
      values: [
        {
          text: "web (shut by NetworkPolicy), api (nothing behind it), shop, edge (not checked), cold (nothing serves its class)",
        },
      ],
    });
  });

  /** The Share filed a service with one way in shut beside one serving as ready, in green. */
  it("says in the status how many ways in do not serve, in warning", () => {
    const way = {
      url: null,
      detail: null,
      servingKnown: true,
      unsure: false,
      address: null,
    };
    const section = pinShare(
      pin,
      { state: "ready", ready: 2, total: 2 },
      {
        entries: [
          { ...way, key: "a", label: "web", serving: false, shut: true },
          { ...way, key: "b", label: "api", serving: true, shut: false },
        ],
        known: true,
      },
      [],
      null,
      [],
      t
    );
    const rows = section.body.type === "facts" ? section.body.rows : [];
    expect(rows[1]).toMatchObject({
      values: [
        { text: "2/2 ready · 1 of 2 ways in does not serve", role: "warn" },
      ],
    });
  });

  /** The Share filed a service whose every way in was shut as ready, in green. */
  it("says in the status that every way in is shut, as the header does", () => {
    const way = {
      url: null,
      detail: null,
      serving: false,
      servingKnown: true,
      shut: true,
      unsure: false,
      address: null,
    };
    const section = pinShare(
      pin,
      { state: "ready", ready: 2, total: 2 },
      {
        entries: [
          { ...way, key: "a", label: "web" },
          { ...way, key: "b", label: "api" },
        ],
        known: true,
      },
      [],
      null,
      [],
      t
    );
    const rows = section.body.type === "facts" ? section.body.rows : [];
    expect(rows[1]).toMatchObject({
      values: [
        { text: "2/2 ready · every way in shut by NetworkPolicy", role: "err" },
      ],
    });
  });

  /** A service this app could not read at all must not offer the rest of
   *  the card's fields as though they were answers. */
  it("marks the whole section unread when the neighbourhood could not be read", () => {
    const section = pinShare(
      pin,
      { state: "unread", why: "Forbidden" },
      { entries: [], known: false },
      [],
      null,
      [],
      t
    );
    expect(section.unread).toBe("Forbidden");
  });

  it("registers into the screen's Share while the card is mounted", async () => {
    let collect = null as ReturnType<typeof useScreenSections>;
    function Probe() {
      collect = useScreenSections();
      return null;
    }
    await renderWithRouter(
      <ScreenShareProvider>
        <ServiceCard pin={pin} onUnpin={() => {}} />
        <Probe />
      </ScreenShareProvider>,
      { at: "/c/prod", route: "/c/$cluster" }
    );
    const sections = collect?.() ?? [];
    expect(
      sections.some(
        (section) =>
          section.id === `pin:${pin.kind}/${pin.namespace}/${pin.name}`
      )
    ).toBe(true);
  });

  it("disables the notification toggle for CronJobs whose state is unread", async () => {
    await mount({ ...pin, kind: "CronJob" });

    expect(
      screen.getByRole("button", {
        name: "Notifications are not available for CronJobs.",
      })
    ).toBeDisabled();
  });
});

describe("the last change a card names", () => {
  /**
   * A timeline the card could not read is not one that saw nothing. Fails
   * if a read that failed says "nothing seen", on the card or in Share, or
   * one that answered does not name the newest change.
   */
  it("says the timeline was not read rather than that nothing changed", async () => {
    const { invoke } = await import("@tauri-apps/api/core");
    const { useClusterStore } = await import("@/stores/clusterStore");
    useClusterStore.setState({ currentContext: "prod", isConnected: true });
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === "timeline_read") throw new Error("disk refused");
      return undefined;
    });
    await mount();
    expect(await screen.findByText("not read yet")).toBeInTheDocument();
    expect(screen.queryByText(/nothing seen/)).toBeNull();
    const words = (latest: Parameters<typeof pinShare>[4]) => {
      const section = pinShare(
        pin,
        { state: "ready", ready: 1, total: 1 },
        { entries: [], known: true },
        [],
        latest,
        [],
        t
      );
      const rows = section.body.type === "facts" ? section.body.rows : [];
      return rows.find((row) => row.label === "Last change")?.values[0].text;
    };
    expect(words(undefined)).toBe("not read yet");
    expect(words(null)).toBe("nothing seen while this app was watching");
    expect(
      words({
        id: "1",
        seq: 1,
        at: 1,
        kind: "Deployment",
        group: "apps",
        namespace: "shop",
        name: "payments",
        what: {
          says: "changed",
          fields: [
            { says: "moved", path: "spec.replicas", from: "1", to: "2" },
          ],
          more: 0,
          before: null,
        },
        atRelist: false,
      })
    ).toBe("spec.replicas 1 → 2");
  });

  /**
   * Rows kept under the name, a cluster that may not read kube-system: the
   * Changes page warned they may be another cluster's, while the card named
   * one as this service's last change. Fails if the card or its Share
   * claims a row it cannot place.
   */
  it("does not name a row it cannot place as this service's last change", () => {
    const latest = lastChangeOf({
      vouched: [
        { first: 1, last: 1 },
        { first: 2, last: null },
      ],
      read: true,
      rows: [
        {
          id: "1",
          seq: 1,
          at: 1,
          kind: "Deployment",
          group: "apps",
          namespace: "shop",
          name: "payments",
          what: { says: "created" },
          atRelist: false,
        },
      ],
      letGo: undefined,
      unreadable: 0,
      identity: { says: "unknown", message: "namespaces is forbidden" },
      error: null,
    });
    const section = pinShare(
      pin,
      { state: "ready", ready: 1, total: 1 },
      { entries: [], known: true },
      [],
      latest,
      [],
      t
    );
    const rows = section.body.type === "facts" ? section.body.rows : [];
    expect(
      rows.find((row) => row.label === "Last change")?.values[0].text
    ).toBe(
      "not known: the rows kept under this name may be another cluster's (namespaces is forbidden)"
    );
  });

  /**
   * A restricted reader, restarted: the name could not be checked, and the
   * card said "not known" of a change the connection held now had just
   * recorded, which the Changes page drew as it is; and an older change no
   * read placed lost its row for the same words. Fails if the card says of
   * either row other than what the page says of it.
   */
  it("says of the newest change what the Changes page says of it, where the name could not be checked", () => {
    const words = (seq: number) => {
      const section = pinShare(
        pin,
        { state: "ready", ready: 1, total: 1 },
        { entries: [], known: true },
        [],
        lastChangeOf({
          read: true,
          rows: [
            {
              id: "1",
              seq,
              at: 1,
              kind: "Deployment",
              group: "apps",
              namespace: "shop",
              name: "payments",
              what: { says: "created" },
              atRelist: false,
            },
          ],
          letGo: undefined,
          unreadable: 0,
          identity: { says: "unknown", message: "namespaces is forbidden" },
          error: null,
          vouched: [{ first: 5, last: null }],
        }),
        [],
        t
      );
      const rows = section.body.type === "facts" ? section.body.rows : [];
      return rows.find((row) => row.label === "Last change")?.values[0].text;
    };
    expect(words(5)).toBe("Deployment appeared");
    expect(words(4)).toMatch(
      /^Deployment appeared; recorded while which cluster this is could not be checked/
    );
  });

  /** Where which cluster this is could not be settled: fails if the card names a row it cannot place. */
  it("does not name a row where which cluster this is could not be settled", () => {
    const latest = lastChangeOf({
      vouched: PLACED,
      read: true,
      rows: [],
      letGo: undefined,
      unreadable: 0,
      identity: { says: "unsettled" },
      error: null,
    });
    const section = pinShare(
      pin,
      { state: "ready", ready: 1, total: 1 },
      { entries: [], known: true },
      [],
      latest,
      [],
      t
    );
    const rows = section.body.type === "facts" ? section.body.rows : [];
    expect(
      rows.find((row) => row.label === "Last change")?.values[0].text
    ).toBe("not known: the rows kept under this name may be another cluster's");
  });

  /**
   * A refresh failed after the card had read the timeline: with no change
   * held, it said "nothing seen while this app was watching" of a stretch it
   * could not read. Fails if a failed read leaves the last change said to
   * be none.
   */
  it("says the timeline could not be read rather than that nothing was seen", () => {
    const latest = lastChangeOf({
      vouched: PLACED,
      read: true,
      rows: [],
      letGo: undefined,
      unreadable: 0,
      identity: undefined,
      error: new Error("disk refused"),
    });
    const section = pinShare(
      pin,
      { state: "ready", ready: 1, total: 1 },
      { entries: [], known: true },
      [],
      latest,
      [],
      t
    );
    const rows = section.body.type === "facts" ? section.body.rows : [];
    expect(
      rows.find((row) => row.label === "Last change")?.values[0].text
    ).toMatch(/^The timeline could not be read: .*disk refused/);
  });

  /**
   * The first read was refused, and the card and its Share said "not read
   * yet" of a read that had answered. Fails if a first read that failed is
   * said not to have answered, or one still out is said to have failed.
   */
  it("says the first read failed rather than that it has not answered", () => {
    const words = (error: Error | null) => {
      const section = pinShare(
        pin,
        { state: "ready", ready: 1, total: 1 },
        { entries: [], known: true },
        [],
        lastChangeOf({
          vouched: PLACED,
          read: false,
          rows: [],
          letGo: undefined,
          unreadable: 0,
          identity: undefined,
          error,
        }),
        [],
        t
      );
      const rows = section.body.type === "facts" ? section.body.rows : [];
      return rows.find((row) => row.label === "Last change")?.values[0].text;
    };
    expect(words(new Error("disk refused"))).toMatch(
      /^The timeline could not be read: .*disk refused/
    );
    expect(words(null)).toBe("not read yet");
  });

  /**
   * The newest change was recorded by a connection no read placed, and the
   * card named it as this service's last change. Fails if the card and its
   * Share name such a row without saying it may be another cluster's.
   */
  it("names a last change no read placed with what it may be", () => {
    const words = (vouched: { first: number; last: number | null }[]) => {
      const section = pinShare(
        pin,
        { state: "ready", ready: 1, total: 1 },
        { entries: [], known: true },
        [],
        lastChangeOf({
          read: true,
          rows: [
            {
              id: "1",
              seq: 1,
              at: 1,
              kind: "Deployment",
              group: "apps",
              namespace: "shop",
              name: "payments",
              what: { says: "created" },
              atRelist: false,
            },
          ],
          letGo: undefined,
          unreadable: 0,
          identity: { says: "known" },
          error: null,
          vouched,
        }),
        [],
        t
      );
      const rows = section.body.type === "facts" ? section.body.rows : [];
      return rows.find((row) => row.label === "Last change")?.values[0].text;
    };
    const unplaced =
      /; recorded while which cluster this is could not be checked, so it may be another cluster's$/;
    expect(words([{ first: 2, last: null }])).toMatch(unplaced);
    expect(words([{ first: 1, last: null }])).not.toMatch(unplaced);
  });

  /**
   * Every kept row failed to parse, and the card said "nothing seen while
   * this app was watching". Fails if rows that could not be read leave the
   * last change said to be none.
   */
  it("says kept rows could not be read rather than that nothing was seen", () => {
    const latest = lastChangeOf({
      vouched: PLACED,
      read: true,
      rows: [],
      letGo: undefined,
      unreadable: 3,
      identity: undefined,
      error: null,
    });
    const section = pinShare(
      pin,
      { state: "ready", ready: 1, total: 1 },
      { entries: [], known: true },
      [],
      latest,
      [],
      t
    );
    const rows = section.body.type === "facts" ? section.body.rows : [];
    expect(
      rows.find((row) => row.label === "Last change")?.values[0].text
    ).toBe("3 kept rows could not be read and were skipped.");
  });

  /**
   * A long change no read placed: the card cut the line at its width, and
   * the doubt at its end went with it, so the row read as this service's
   * own. Fails if the doubt is drawn inside the line the card cuts.
   */
  it("draws the doubt of a change no read placed apart from the line it cuts", async () => {
    const { invoke } = await import("@tauri-apps/api/core");
    const { useClusterStore } = await import("@/stores/clusterStore");
    useClusterStore.setState({ currentContext: "prod", isConnected: true });
    vi.mocked(invoke).mockImplementation(async (command) =>
      command === "timeline_read"
        ? {
            rows: [
              {
                id: "1",
                seq: 1,
                at: Date.now() - 60_000,
                kind: "Deployment",
                group: "apps",
                namespace: "shop",
                name: "payments",
                what: { says: "created" },
                atRelist: false,
              },
            ],
            more: false,
            newest: 1,
            spans: { followed: [], meta: [] },
            letGo: { changes: null, warnings: null, normal: null },
            keeping: { says: "kept" },
            unreadable: 0,
            epoch: 0,
            identity: { says: "known" },
            vouched: [{ first: 2, last: null }],
          }
        : undefined
    );
    await mount();
    const doubt = await screen.findByText(
      /^Recorded under this name while which cluster this is could not be checked/
    );
    expect(doubt.closest(".truncate")).toBeNull();
  });

  /**
   * After Settings › Clear, a Deployment edited three times this week read
   * "nothing seen while this app was watching". Fails if a card whose
   * changes were cleared or let go says none was seen, there or in Share.
   */
  it("says changes were let go or cleared rather than that none was seen", async () => {
    const { invoke } = await import("@tauri-apps/api/core");
    const { useClusterStore } = await import("@/stores/clusterStore");
    useClusterStore.setState({ currentContext: "prod", isConnected: true });
    const before = Date.UTC(2026, 10, 14, 9, 30);
    vi.mocked(invoke).mockImplementation(async (command) =>
      command === "timeline_read"
        ? {
            rows: [],
            more: false,
            newest: 0,
            spans: { followed: [], meta: [] },
            letGo: {
              changes: { before, cleared: true },
              warnings: null,
              normal: null,
            },
            keeping: { says: "kept" },
            unreadable: 0,
          }
        : undefined
    );
    await mount();
    expect(
      await screen.findByText(
        /^nothing seen since .+, when the timeline was cleared$/
      )
    ).toBeInTheDocument();
    expect(screen.queryByText(/while this app was watching/)).toBeNull();
    const read = {
      read: true,
      rows: [],
      unreadable: 0,
      identity: undefined,
      error: null,
    };
    const words = (letGo: { before: number; cleared: boolean }) => {
      const section = pinShare(
        pin,
        { state: "ready", ready: 1, total: 1 },
        { entries: [], known: true },
        [],
        lastChangeOf({
          vouched: PLACED,
          ...read,
          letGo: { changes: letGo, warnings: null, normal: null },
        }),
        [],
        t
      );
      const rows = section.body.type === "facts" ? section.body.rows : [];
      return rows.find((row) => row.label === "Last change")?.values[0].text;
    };
    expect(words({ before, cleared: false })).toBe(
      "nothing seen since 2026-11-14 09:30 UTC: older changes were let go"
    );
  });
});
