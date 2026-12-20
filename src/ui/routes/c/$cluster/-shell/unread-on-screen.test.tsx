import type { ReactNode } from "react";
import { describe, expect, it } from "vite-plus/test";
import { act, renderHook, waitFor } from "@testing-library/react";
import {
  QueryClient,
  QueryClientProvider,
  QueryObserver,
  type QueryKey,
} from "@tanstack/react-query";

import { queryKeys } from "@/lib/query-keys";
import { translate } from "@/i18n";
import type { T } from "@/i18n/useT";
import { readName, readWords, useUnreadOnScreen } from "./unread-on-screen";

const t: T = (section, key, values) => translate("en", section, key, values);

const refusal = {
  code: "PERMISSION_DENIED",
  message: 'deployments.apps "api" is forbidden',
};
const timeout = {
  code: "KUBE_API_ERROR",
  message: "etcdserver: request timed out",
};

function setup() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const onScreen = (
    queryKey: QueryKey,
    queryFn: () => Promise<unknown>,
    enabled = true
  ) =>
    new QueryObserver(client, { queryKey, queryFn, enabled }).subscribe(
      () => {}
    );
  return { client, wrapper, onScreen };
}

describe("the reads on screen the problem count cannot vouch for", () => {
  /**
   * A Deployment page's own read refused, and the strip said "1
   * problem in api" as if everything had been read. Fails if a refused read
   * on screen is missed, called a failure, or outlives the answer after it.
   */
  it("names a read on screen whose latest answer was refused, until it answers", async () => {
    const { client, wrapper, onScreen } = setup();
    let answer: () => Promise<unknown> = () => Promise.reject(refusal);
    onScreen(["deployment", "api", "api"], () => answer());

    const { result } = renderHook(() => useUnreadOnScreen(), { wrapper });
    await waitFor(() =>
      expect(result.current).toEqual([
        {
          key: ["deployment", "api", "api"],
          refused: true,
          error: refusal,
          at: expect.any(Number),
        },
      ])
    );

    answer = () => Promise.resolve({ name: "api" });
    await act(() => client.refetchQueries());
    await waitFor(() => expect(result.current).toEqual([]));
  });

  /**
   * Argo CD's read timing out while the strip said "0 problems".
   * Fails if a failed read is left out, or if a NotFound, a read nothing on
   * screen holds, a hidden surface's read or a usage read is counted.
   */
  it("counts a failure, and not an answer, an unheld read, a hidden one or usage", async () => {
    const { client, wrapper, onScreen } = setup();
    onScreen(["prod", "argocd", "applications"], () => Promise.reject(timeout));
    onScreen(["pod", "shop", "gone"], () =>
      Promise.reject({ code: "NOT_FOUND", message: 'pods "gone" not found' })
    );
    onScreen(["metrics", "pods", "*"], () => Promise.reject(refusal));
    await client
      .fetchQuery({
        queryKey: ["secrets", "*"],
        queryFn: () => Promise.reject(refusal),
      })
      .catch(() => {});
    await client
      .fetchQuery({
        queryKey: ["configmaps", "*"],
        queryFn: () => Promise.reject(refusal),
      })
      .catch(() => {});
    onScreen(["configmaps", "*"], () => Promise.reject(refusal), false);

    const { result } = renderHook(() => useUnreadOnScreen(), { wrapper });
    await waitFor(() =>
      expect(result.current).toEqual([
        {
          key: ["prod", "argocd", "applications"],
          refused: false,
          error: timeout,
          at: expect.any(Number),
        },
      ])
    );
  });

  /**
   * A Deployments 500 lifted and the list re-read "live", yet the strip kept
   * "not all checked" for 80 s, until Overview mounted and asked again.
   * Fails if a read of the kind answering leaves an earlier failure of it
   * on screen until its own slower rate comes round.
   */
  it("lets go of a failed read when a read of its kind answers after it", async () => {
    const { client, wrapper, onScreen } = setup();
    let answer: () => Promise<unknown> = () => Promise.reject(timeout);
    onScreen(["deployment", "lab", "api"], () => answer());

    const { result } = renderHook(() => useUnreadOnScreen(), { wrapper });
    await waitFor(() => expect(result.current).toHaveLength(1));

    answer = () => Promise.resolve({ name: "api" });
    await act(() =>
      client.fetchQuery({
        queryKey: ["deployments", "lab"],
        queryFn: () => Promise.resolve({ rows: [], unread: [] }),
      })
    );
    await waitFor(() => expect(result.current).toEqual([]));
  });

  /**
   * After a pods 403 the Services' verdict inputs kept "pods unread" for a
   * minute beside a Pods list that had answered. Fails if an answer holding
   * a kind back is not asked again when that kind answers, or is asked again
   * on every answer while it still holds it back.
   */
  it("asks an answer holding a kind back again once that kind answers, and not on every answer", async () => {
    const { client, wrapper, onScreen } = setup();
    let asked = 0;
    const heldBack = {
      rows: [
        {
          namespace: "lab",
          unread: [{ kind: "Pod", namespace: "lab", ...refusal }],
        },
      ],
      unread: [],
    };
    onScreen(["service-health-inputs", "lab"], () => {
      asked++;
      return Promise.resolve(heldBack);
    });
    renderHook(() => useUnreadOnScreen(), { wrapper });
    await waitFor(() => expect(asked).toBe(1));

    const podsAnswer = () =>
      client.fetchQuery({
        queryKey: ["pod-rows", "lab"],
        queryFn: () => Promise.resolve({ rows: [], unread: [] }),
        staleTime: 0,
      });
    await act(podsAnswer);
    await waitFor(() => expect(asked).toBe(2));
    await act(podsAnswer);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(asked).toBe(2);
  });

  /**
   * After a pods 403 lifted, the Overview's tiles were back while the
   * Services' inputs still held the pods for half a minute. Fails if an
   * overview that read the pods again does not ask an answer holding them
   * back at once, or if one that still holds them back does.
   */
  it("asks an answer holding pods back again once the overview reads the pods", async () => {
    const { client, wrapper, onScreen } = setup();
    let asked = 0;
    onScreen(["service-health-inputs", "lab"], () => {
      asked++;
      return Promise.resolve({
        rows: [
          {
            namespace: "lab",
            unread: [{ kind: "Pod", namespace: "lab", ...refusal }],
          },
        ],
        unread: [],
      });
    });
    renderHook(() => useUnreadOnScreen(), { wrapper });
    await waitFor(() => expect(asked).toBe(1));

    const overview = (unread: unknown[]) =>
      client.fetchQuery({
        queryKey: ["cluster-overview", "prod", "lab"],
        queryFn: () => Promise.resolve({ unread }),
        staleTime: 0,
      });
    await act(() => overview([{ kind: "Pod", namespace: "lab", ...refusal }]));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(asked).toBe(1);
    await act(() => overview([]));
    await waitFor(() => expect(asked).toBe(2));
  });

  /**
   * The ingress controller's probe was asked again once during a pods 403,
   * and "not all checked" then stayed 80 s after the Pods list read again,
   * until the probe's own deadline. Fails if the first answer after a
   * recovery waits on the once-per-two-minutes rule.
   */
  it("asks a read waiting on a kind at once when a read that had lost that kind reads it again", async () => {
    const { client, wrapper, onScreen } = setup();
    const podsRefused = {
      code: "PERMISSION_DENIED",
      message: 'pods is forbidden: cannot list resource "pods"',
    };
    const answering = () => Promise.resolve({ rows: [], unread: [] });
    let cluster: () => Promise<unknown> = answering;
    let probed = 0;
    onScreen(["controller-pods", "traefik"], () => {
      probed++;
      return cluster();
    });
    onScreen(["pod-rows", "lab"], () => cluster());
    const { result } = renderHook(() => useUnreadOnScreen(), { wrapper });
    await waitFor(() => expect(probed).toBe(1));

    cluster = () => Promise.reject(podsRefused);
    await act(() => client.refetchQueries());
    await waitFor(() => expect(result.current).toHaveLength(2));

    await act(() =>
      client.fetchQuery({
        queryKey: ["pod-rows", "other"],
        queryFn: answering,
      })
    );
    await waitFor(() => expect(probed).toBe(3));
    await waitFor(() => expect(result.current).toHaveLength(2));

    cluster = answering;
    await act(() => client.refetchQueries({ queryKey: ["pod-rows", "lab"] }));
    await waitFor(() => expect(result.current).toEqual([]));
  });

  /** A context names the first segment of a vendor read, not an inherited key of a table of checks. */
  it.each(["constructor", "__proto__"])(
    "accepts %s as a context while another read is waiting",
    async (context) => {
      const { client, wrapper, onScreen } = setup();
      const off = onScreen(["deployment", "shop", "api"], () =>
        Promise.reject(timeout)
      );
      const { result } = renderHook(() => useUnreadOnScreen(), { wrapper });
      await waitFor(() => expect(result.current).toHaveLength(1));
      const key = [context, "argocd", "applications"];
      await expect(
        client.fetchQuery({ queryKey: key, queryFn: async () => [] })
      ).resolves.toEqual([]);
      expect(readWords(key, context, t)).toBe("argocd applications");
      expect(result.current[0]?.error).toBe(timeout);
      off();
    }
  );

  /** Fails if the strip cannot render where no query client is above it. */
  it("is empty with no query client above it", () => {
    const { result } = renderHook(() => useUnreadOnScreen());
    expect(result.current).toEqual([]);
  });
});

describe("what an unread read is called", () => {
  /** A supplier's cache identity is opaque. It must not be printed, even when the context hides the operation. */
  it.each([
    ["alerts-about", queryKeys.supplied("alerts-about", "private-source")],
    ["usage-nodes", queryKeys.supplied("usage-nodes", "private-source", "6h")],
    [
      "usage-history",
      queryKeys.supplied(
        "usage-history",
        "private-source",
        { name: "api" },
        "6h"
      ),
    ],
    [
      "volume-fullness",
      queryKeys.supplied("volume-fullness", "private-source", "shop", [
        "orders",
      ]),
    ],
    [
      "network-traffic",
      queryKeys.supplied("network-traffic", "private-source", {}, "6h"),
    ],
    [
      "cost-reading",
      queryKeys.costReading(null, true, "private-source", "row-id"),
    ],
    [
      "workload-usage",
      queryKeys.workloadUsage(null, "private-source", "row-id"),
    ],
    [
      "cost-trend",
      queryKeys.costTrend(null, "7d", "price-table", "private-source"),
    ],
    [
      "traffic",
      queryKeys.traffic("private-source", null, "15m", "shop/api", "one"),
    ],
    ["traffic-sources", queryKeys.trafficSources("private-source")],
  ] as const)(
    "names the failed %s read without showing the private query key",
    (what, key) => {
      expect(readWords(key, what, t)).toBe(what);
      expect(readWords(key, "prod", t)).toBe(what);
    }
  );

  /** A context can have the same name as the integration whose read failed. */
  it("keeps the integration name when it also names the context", () => {
    const key = queryKeys.integrationData("reporting", "reporting", "jobs");
    expect(readWords(key, "reporting", t)).toBe("reporting jobs");
  });

  /** Fails if a read is named by its cache key's raw spelling where the key names a kind. */
  it("names one object by its kind and name, a list by its kind, and anything else by its own words", () => {
    expect(readName(["deployment", "api", "api"], "prod")).toBe(
      "Deployment api"
    );
    expect(readName(["deployments", "*"], "prod")).toBe("Deployments");
    expect(readName(["pod-rows", "shop"], "prod")).toBe("Pods");
    expect(readName(["prod", "argocd", "applications"], "prod")).toBe(
      "argocd applications"
    );
  });
});

describe("what a read the count asks for itself is called", () => {
  /**
   * The hover named "ingress-clients
   * traefik.io/ingress-controller", a cache key nobody reading it knows.
   * Fails if such a read is named by its key, or if any other read loses
   * its name.
   */
  it("names it in words with the controller as the cluster wrote it, and every other read as before", () => {
    expect(
      readWords(["ingress-clients", "traefik.io/ingress-controller"], "prod", t)
    ).toBe("Pods of the ingress controller traefik.io/ingress-controller");
    expect(readWords(["deployment", "api", "api"], "prod", t)).toBe(
      "Deployment api"
    );
  });
});
