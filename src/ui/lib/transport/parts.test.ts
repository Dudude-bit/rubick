import { invoke } from "@tauri-apps/api/core";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { commands } from "@/lib/commands";
import {
  credentialsRenewed,
  credentialsRestored,
  readExpiredCredentials,
  subscribeToCredentials,
} from "@/lib/credentials";
import { errorCode, errorToShow } from "@/lib/error-utils";
import { IPC_TARGET_BYTES, perf, sizeOf } from "@/lib/perf";
import { followConnections, forgetRefusals } from "@/lib/refusals";
import { forgetCommandOrigins } from "@/lib/command-origin";
import { useLocaleStore } from "@/stores/localeStore";
import { fakeTransport } from "./fake";
import { setTransport, transport } from "./index";
import { DELIVERY_MS } from "./parts";
import type { ReplyPart } from "@/generated/types";

const original = transport();
afterEach(() => {
  setTransport(original);
  if (perf.recording) perf.stop();
  credentialsRestored();
  forgetRefusals();
  followConnections(() => 0);
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const pieces = (value: unknown): ReplyPart[] => {
  const slices = JSON.stringify(value).match(/[\s\S]{1,32768}/gu)!;
  return slices.map((text, index) => ({ text, index, count: slices.length }));
};

function deliver(parts: ReplyPart[], failure: string | null = null, drop = -1) {
  const read = vi.fn();
  const next = vi.fn();
  let index = 0;
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === "reply_finish") {
      expect(args).toEqual({ id: "held" });
      return true;
    }
    if (command !== "reply_part") {
      read(command, args);
      return { delivery: { id: "held", failure } };
    }
    next(args);
    if (index === drop) return new Promise<never>(() => {});
    return parts[index++];
  });
  return { read, next };
}

describe("a list that travels in parts", () => {
  /** The backend may already have renewed when its notification is delayed or lost. */
  it.each([
    "interrupted 401",
    "interrupted 403",
    "complete 401",
    "complete 403",
    "success",
    "dropped acknowledgement",
    "lost acknowledgement",
    "changed at finish",
  ])(
    "lets the server retire a ticket before the window hears of renewal (%s)",
    async (mode) => {
      vi.useFakeTimers();
      const code = mode.endsWith("401")
        ? "CREDENTIALS_EXPIRED"
        : mode.endsWith("403")
          ? "PERMISSION_DENIED"
          : null;
      const value = code
        ? {
            code,
            message: mode.endsWith("401")
              ? "CREDENTIALS_EXPIRED: expired"
              : "denied",
          }
        : [{ name: "prior" }];
      const text = JSON.stringify(value);
      let seen = 0;
      vi.mocked(invoke).mockImplementation(async (command, args) => {
        if (command === "reply_finish") {
          expect(args).toEqual({ id: "before-renewal" });
          if (mode === "dropped acknowledgement")
            throw Error("ack interrupted");
          if (mode === "lost acknowledgement")
            return new Promise<never>(() => {});
          if (mode === "changed at finish") {
            credentialsRenewed();
            return true;
          }
          return false;
        }
        if (command !== "reply_part")
          return { delivery: { id: "before-renewal", failure: code } };
        if (!seen++) return { index: 0, count: 2, text: text.slice(0, 1) };
        if (mode.startsWith("interrupted"))
          throw {
            code: "NO_ANSWER",
            says: "incompleteReply",
            message: "Incomplete IPC response",
          };
        return { index: 1, count: 2, text: text.slice(1) };
      });
      const answer = commands
        .listServiceEndpoints("shop")
        .then(() => "old", errorCode);
      await vi.advanceTimersByTimeAsync(DELIVERY_MS + 1);
      expect.soft(await answer).toBe("NO_ANSWER");
      expect.soft(readExpiredCredentials()).toBeNull();
      vi.mocked(invoke).mockResolvedValueOnce([{ name: "current" }]);
      await expect(commands.listServiceEndpoints("shop")).resolves.toEqual([
        { name: "current" },
      ]);
    }
  );
  /** After renewal neither a 401, a 403 nor the old rows can answer for the new session. */
  it.each([
    "lost 401",
    "late 401",
    "lost 403",
    "late 403",
    "replaced",
    "renewed",
    "reconnected",
    "inline",
    "worker",
  ])("withdraws an answer that outlives its reader (%s)", async (mode) => {
    let connection = 1;
    followConnections(() => connection);
    const code = mode.endsWith("401")
      ? "CREDENTIALS_EXPIRED"
      : mode.endsWith("403")
        ? "PERMISSION_DENIED"
        : null;
    const old = code
      ? {
          code,
          message:
            code === "CREDENTIALS_EXPIRED"
              ? "CREDENTIALS_EXPIRED: expired"
              : "denied",
        }
      : [{ name: "old" }];
    const raw = JSON.stringify(old);
    const revoke = () => {
      if (mode === "replaced") forgetCommandOrigins();
      else if (mode === "reconnected") connection++;
      else credentialsRenewed();
      credentialsRestored();
    };
    if (mode === "worker")
      vi.stubGlobal(
        "Worker",
        class {
          onmessage?: (event: { data: unknown }) => void;
          postMessage() {
            revoke();
            this.onmessage?.({ data: old });
          }
          terminate() {}
        }
      );
    let next = 0;
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === "reply_finish") return true;
      if (command !== "reply_part") {
        if (mode === "inline") {
          revoke();
          return old;
        }
        return { delivery: { id: "old", failure: code } };
      }
      if (next++ === 0) return { index: 0, count: 2, text: raw.slice(0, 1) };
      if (mode !== "worker") revoke();
      if (mode.startsWith("lost"))
        throw {
          code: "NO_ANSWER",
          says: "incompleteReply",
          message: "Incomplete IPC response",
        };
      return { index: 1, count: 2, text: raw.slice(1) };
    });
    const answer = await commands
      .listServiceEndpoints("shop")
      .then(() => "old", errorCode);
    expect.soft(readExpiredCredentials()).toBeNull();
    vi.mocked(invoke).mockResolvedValueOnce([{ name: "current" }]);
    await expect
      .soft(commands.listServiceEndpoints("shop"))
      .resolves.toEqual([{ name: "current" }]);
    expect(answer).toBe("NO_ANSWER");
  });

  /** Settings can clear Changes while the worker is still unpacking the previous page. */
  it.each(["sent", "worker", "service"])(
    "invalidates only journal replies after Clear (%s)",
    async (mode) => {
      const value =
        mode === "service" ? [] : { rows: [{ name: "old" }], newest: 5 };
      const [part] = pieces(value);
      let finish!: () => void;
      const pending = new Promise<void>((resolve) => {
        finish = resolve;
      });
      let notify!: () => void;
      const ready = new Promise<void>((resolve) => {
        notify = resolve;
      });
      if (mode === "worker")
        vi.stubGlobal(
          "Worker",
          class {
            onmessage?: (event: { data: unknown }) => void;
            postMessage() {
              notify();
              void pending.then(() => this.onmessage?.({ data: value }));
            }
            terminate() {}
          }
        );
      vi.mocked(invoke).mockImplementation(async (command) => {
        if (command === "timeline_clear") return;
        if (command === "reply_finish") return true;
        if (command !== "reply_part")
          return { delivery: { id: "pending", failure: null } };
        if (mode !== "worker") {
          notify();
          await pending;
        }
        return part;
      });
      const answer =
        mode === "service"
          ? commands.listServiceEndpoints("shop")
          : commands.timelineRead({
              context: "prod",
              scope: null,
              subject: null,
              show: "all",
              from: 0,
              before: null,
              after: null,
            });
      await ready;
      await commands.timelineClear();
      finish();
      expect(await answer.then(() => "complete", errorCode)).toBe(
        mode === "service" ? "complete" : "NO_ANSWER"
      );
    }
  );

  /** Even losing the initial answer must leave a retry available after the local or cluster read budget. */
  it.each(["history", "service"])(
    "bounds an initial answer that never arrives (%s)",
    async (mode) => {
      vi.useFakeTimers();
      vi.mocked(invoke).mockImplementationOnce(
        () => new Promise<never>(() => {})
      );
      const failed = vi.fn();
      const reading =
        mode === "service"
          ? commands.listServiceEndpoints(null)
          : commands.timelineRead({
              context: "prod",
              scope: null,
              subject: null,
              show: "all",
              from: 0,
              before: null,
              after: null,
            });
      void reading.catch((e) => failed(errorCode(e)));
      if (mode === "service") {
        await vi.advanceTimersByTimeAsync(60_000);
        expect(failed).not.toHaveBeenCalled();
      }
      await vi.advanceTimersByTimeAsync(mode === "history" ? 60_000 : 900_000);
      expect(failed).toHaveBeenCalledExactlyOnceWith("NO_ANSWER");
    }
  );
  /** Count a Service once, even when it also has a published endpoint. */
  it("measures every Service in backing and the refusal on the next read", async () => {
    const services = Array.from({ length: 2000 }, (_, i) => ({
      name: "service" + i,
    }));
    const value = { services, published: services.slice(0, 20), readAt: "now" };
    const error = { code: "PERMISSION_DENIED", message: "blocked" };
    vi.mocked(invoke).mockResolvedValueOnce(value).mockRejectedValueOnce(error);
    perf.start();
    await commands.listServiceBacking("enough");
    const first = perf.report()?.ipc.listServiceBacking;
    await expect(commands.listServiceBacking("refused")).rejects.toMatchObject({
      cause: error,
    });
    expect.soft(first?.maxRows).toBe(2000);
    expect(perf.report()?.ipc.listServiceBacking?.count).toBe(2);
  });

  /** The same retained error has to follow a language change without translating a cluster's text. */
  it.each(["backend", "parse", "server"])(
    "reads an interrupted delivery in the current language (%s)",
    async (where) => {
      const { choice, setChoice } = useLocaleStore.getState();
      const detail = {
        code: "NO_ANSWER",
        message: "Incomplete IPC response",
        said: "Incomplete IPC response",
      };
      if (where === "parse") deliver([{ index: 0, count: 1, text: "broken" }]);
      else
        vi.mocked(invoke).mockRejectedValueOnce(
          where === "backend" ? { ...detail, says: "incompleteReply" } : detail
        );
      const failure = await commands
        .listServiceEndpoints("shop")
        .catch((error: unknown) => error);
      try {
        expect(errorCode(failure)).toBe("NO_ANSWER");
        await setChoice("ru");
        expect(errorToShow(failure)).toBe(
          where === "server"
            ? detail.message
            : "Ответ приложения получен не полностью."
        );
        await setChoice("en");
        expect(errorToShow(failure)).toBe(
          where === "server"
            ? detail.message
            : "The app received only part of the response."
        );
        vi.mocked(invoke).mockResolvedValueOnce([]);
        await expect(commands.listServiceEndpoints("shop")).resolves.toEqual(
          []
        );
      } finally {
        await setChoice(choice);
      }
    }
  );

  /** The status survives loss of its explanation. An expired session must be noticed exactly once. */
  it.each(["PERMISSION_DENIED", "CREDENTIALS_EXPIRED"])(
    "retains a large %s even when its last part goes missing",
    async (code) => {
      vi.useFakeTimers();
      const expired = code === "CREDENTIALS_EXPIRED";
      const said = "д".repeat(275 * 1024);
      const message =
        (expired ? "CREDENTIALS_EXPIRED: " : "Kubernetes API error: ") + said;
      const failure = { code, said, message };
      const sent = pieces(failure);
      expect(sizeOf(failure).bytes).toBeGreaterThan(1048576);
      const notices = vi.fn();
      const stop = subscribeToCredentials(notices);
      try {
        for (const lost of [false, true]) {
          credentialsRestored();
          notices.mockClear();
          const { next } = deliver(sent, code, lost ? sent.length - 1 : -1);
          perf.start();
          const check = commands
            .listServiceBacking(lost ? "shop" : "booking")
            .catch((e: unknown) => e);
          await vi.advanceTimersByTimeAsync(DELIVERY_MS + 1);
          const error = await check;
          expect(errorCode(error)).toBe(code);
          expect(errorToShow(error)).toBe(
            lost ? "The app received only part of the response." : said
          );
          expect(next).toHaveBeenCalledTimes(sent.length);
          expect(next.mock.calls.every(([arg]) => arg.id === "held")).toBe(
            true
          );
          expect(notices).toHaveBeenCalledTimes(expired ? 1 : 0);
          if (expired)
            expect(readExpiredCredentials()?.reason).toBe(lost ? "" : said);
          else expect(readExpiredCredentials()).toBeNull();
          expect(perf.report()?.ipc.listServiceBacking?.maxBytes).toBe(
            Math.max(...sent.map((p) => sizeOf(p).bytes!))
          );
          perf.stop();
        }
      } finally {
        stop();
      }
    }
  );

  /** A long revision or a page of coverage alone can need several messages. */
  it.each(["revision", "coverage", "lost"])(
    "delivers the full journal page with %s",
    async (mode) => {
      vi.useFakeTimers();
      const coverage = Array.from({ length: 3600 }, (_, i) => ({
        from: i * 120000,
        to: i * 120000 + 60000,
        seenAt: i * 120000 + 60000,
        scope: [],
        unwatched: [],
        unwatchedIn: [],
        kinds: ["Deployment", "StatefulSet", "DaemonSet", "Job", "CronJob"],
      }));
      const cursor = { at: 100, seq: 3 };
      const request = {
        context: "prod",
        scope: null,
        subject: null,
        show: "all" as const,
        from: 0,
        before: cursor,
        after: null,
      };
      const data = {
        rows:
          mode === "revision"
            ? [
                {
                  seq: 2,
                  id: "c2",
                  at: 90,
                  what: {
                    says: "changed",
                    before: "7".repeat(200 * 1024),
                    more: 0,
                    fields: [],
                  },
                },
              ]
            : [],
        more: mode === "revision",
        spans: { followed: coverage, meta: [] },
        newest: 3,
      };
      const sent = pieces(data);
      const { read } = deliver(
        sent,
        null,
        mode === "lost" ? sent.length - 1 : -1
      );
      const check = commands.timelineRead(request).catch(errorCode);
      await vi.advanceTimersByTimeAsync(DELIVERY_MS + 1);
      const answer = await check;
      expect(read).toHaveBeenCalledWith("timeline_read", { query: request });
      if (mode === "lost") expect(answer).toBe("NO_ANSWER");
      else expect(answer).toEqual(data);
    }
  );

  /** A large CRD can arrive in parts in the vendor list, a scoped list and the detail page. */
  it.each(["list", "scoped", "detail"])(
    "reassembles a large custom resource %s without losing its final fields",
    async (mode) => {
      const row = {
        name: "orders",
        kind: "ScaledObject",
        namespace: "shop",
        annotations: { description: "測定".repeat(50000) },
        status: { hpaName: "orders-hpa" },
      };
      const value =
        mode === "list"
          ? [row]
          : mode === "scoped"
            ? {
                rows: [row],
                unread: [
                  { namespace: "ops", code: "NO_ANSWER", message: "timeout" },
                ],
              }
            : row;
      const sent = pieces(value);
      const { next } = deliver(sent);
      const crd = "scaledobjects.keda.sh";
      const answer =
        mode === "list"
          ? await commands.listCustomResources(crd, "shop", null, null)
          : mode === "scoped"
            ? await commands.listCustomResourcesIn(crd, ["shop", "ops"])
            : await commands.getCustomResource(crd, "orders", "shop");
      expect(next).toHaveBeenCalledTimes(sent.length);
      expect(answer).toEqual(value);
    }
  );

  /** A redacted manifest may be larger than its source. Both editor paths must return the entire text. */
  it.each(["custom", "served"])(
    "assembles the %s resource YAML before opening the editor",
    async (path) => {
      const value = "kind: ScaledJob\n" + "  note: hidden\n".repeat(22000);
      const sent = pieces({ value });
      const { next } = deliver(sent);
      const yaml =
        path === "custom"
          ? await commands.getCustomResourceYaml(
              "scaledjobs.keda.sh",
              "jobs",
              "shop"
            )
          : await commands.getServedObjectYaml(
              "keda.sh",
              "scaledjobs",
              "jobs",
              "shop"
            );
      expect(next).toHaveBeenCalledTimes(sent.length);
      expect(yaml === value).toBe(true);
    }
  );

  /** An ordinary object's delivery field cannot impersonate the transport's envelope. */
  it("keeps a served resource's own delivery separate from its IPC ticket", async () => {
    const value = {
      delivery: { id: "user-field" },
      spec: { config: "x".repeat(300000) },
    };
    const sent = pieces({ value });
    const { next } = deliver(sent);
    const row = await commands.getServedObject(
      "example.org",
      "jobs",
      "queue",
      "shop"
    );
    expect(next).toHaveBeenCalledTimes(sent.length);
    expect(row).toEqual(value);
  });

  /** A catalogue view must not treat a ticket as its last page. */
  it.each(["table", "siblings"])(
    "assembles a large %s answer without dropping the continuation",
    async (path) => {
      const row = { name: "orders", message: "x".repeat(300000) };
      const value =
        path === "table"
          ? { columns: [], rows: [row], cursor: "next", unread: [] }
          : { items: [row], truncated: true };
      const sent = pieces(value);
      const { next } = deliver(sent);
      const got =
        path === "table"
          ? await commands.listResourceTable(
              "events.k8s.io",
              "events",
              ["shop"],
              null
            )
          : await commands.listServedObjects(
              "keda.sh",
              "scaledobjects",
              "shop"
            );
      expect(next).toHaveBeenCalledTimes(sent.length);
      expect(got).toEqual(value);
    }
  );

  /** A successful scope and an unanswered one must arrive together, including the last part. */
  it("reassembles a large answer across messages", async () => {
    const value = {
      rows: [{ namespace: "web", groups: [], networks: [], unread: [] }],
      unread: [
        {
          namespace: "ops",
          code: "NO_ANSWER",
          message: '東京"\\\n'.repeat(150000),
        },
      ],
    };
    const sent = pieces(value);
    const largest = Math.max(...sent.map((p) => sizeOf(p).bytes!));
    expect(largest).toBeLessThan(IPC_TARGET_BYTES);
    expect(sent.length).toBeGreaterThan(10);
    const { read, next } = deliver(sent);
    perf.start();
    const got = await commands.listServiceHealthInputs(["web", "ops"]);
    expect(read).toHaveBeenCalledWith("list_service_health_inputs", {
      scope: ["web", "ops"],
    });
    expect(next).toHaveBeenCalledTimes(sent.length);
    expect(got).toEqual(value);
    expect(perf.report()?.ipc.listServiceHealthInputs).toMatchObject({
      maxRows: 1,
      maxBytes: largest,
    });
  });

  /** A small read or refusal takes a single trip. */
  it("passes small inline answers and API refusals through unchanged", async () => {
    const small = {
      services: [],
      published: [],
      readAt: "2026-12-22T00:00:00Z",
    };
    vi.mocked(invoke)
      .mockResolvedValueOnce(small)
      .mockRejectedValueOnce({ code: "PERMISSION_DENIED", message: "blocked" });
    await expect(commands.listServiceBacking("shop")).resolves.toEqual(small);
    const error = await commands.listServiceEndpoints("other").catch((e) => e);
    expect(errorCode(error)).toBe("PERMISSION_DENIED");
  });

  /** One defect in an otherwise valid [1] must invalidate the read, never shorten it. */
  it.each([
    "valid",
    "lost",
    "duplicate",
    "truncated",
    "wrong total",
    "inline",
    "invalid json",
    "empty",
  ])("checks a %s read", async (problem) => {
    vi.useFakeTimers();
    const sent = ["[", "1", "]"].map((text, index) => ({
      text,
      index,
      count: 3,
    }));
    switch (problem) {
      case "duplicate":
        sent[1].index = 0;
        break;
      case "lost":
        sent.splice(1, 1);
        break;
      case "wrong total":
        sent[2].count = 4;
        break;
      case "invalid json":
        sent[1].text = "no";
        break;
      case "empty":
        sent[1].text = "";
        break;
    }
    deliver(sent, null, problem === "truncated" ? 2 : -1);
    if (problem === "inline")
      vi.mocked(invoke).mockResolvedValueOnce({
        delivery: { id: "held", failure: null },
        rows: [],
      });
    const result = vi.fn();
    const check = commands
      .listServiceEndpoints(null)
      .then(result, (e: unknown) => result(errorCode(e)));
    await vi.advanceTimersByTimeAsync(DELIVERY_MS - 1);
    if (problem === "truncated") expect(result).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await check;
    expect(result).toHaveBeenCalledExactlyOnceWith(
      problem === "valid" ? [1] : "NO_ANSWER"
    );
  });

  /** Two namespaces can ask for backing at once. Neither is the other's continuation. */
  it("keeps overlapping reads apart when the second one completes first", async () => {
    const deliveries = new Map<string, (part: ReplyPart) => void>();
    const replies = ["alpha", "beta"].map((name) => ({
      published: [],
      services: [{ name }],
      readAt: "now",
    }));
    setTransport(
      fakeTransport({
        list_service_backing: (args) => ({
          delivery: { id: args!.namespace, failure: null },
        }),
        reply_finish: (args) => deliveries.delete(args!.id as string),
        reply_part: (args) =>
          new Promise<ReplyPart>((resolve) =>
            deliveries.set(args!.id as string, resolve)
          ),
      }).transport
    );
    const a = commands.listServiceBacking("alpha"),
      b = commands.listServiceBacking("beta");
    await vi.waitFor(() => expect(deliveries.size).toBe(2));
    for (const i of [1, 0])
      deliveries.get(replies[i].services[0].name)!(pieces(replies[i])[0]);
    expect(await Promise.all([a, b])).toEqual(replies);
  });
});
