import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vite-plus/test";
import { load } from "js-yaml";

import type { CustomResourceInfo } from "@/generated/types";
import { renderWithRouter, testQueryClient } from "@/test/render";
import { useClusterStore } from "@/stores/clusterStore";
import { useClusterIdentityStore } from "@/stores/clusterIdentityStore";
import { forgetRefusals } from "@/lib/refusals";
import { recordWriteFailure, useWriteLog } from "@/stores/writeLogStore";
import { namesRebound } from "@/lib/kept-by-name";
import { credentialsRenewed } from "@/lib/credentials";
import { queryKeys } from "@/lib/query-keys";
import { BACKUPS_CRD, CLUSTERS_CRD, CLUSTERS_KEY } from "./data";
import { FENCED } from "./model";
import CloudNativePgPage from "./page";

const toast = vi.fn();
vi.mock("@/components/ui/use-toast", () => ({
  toast: (...args: unknown[]) => toast(...args),
  useToast: () => ({ toast }),
}));
const list = vi.fn();
const patch = vi.fn();
const backup = vi.fn();
const companions = vi.fn();
const backups = vi.fn();
const access = vi.fn();
const operator = vi.fn();
vi.mock("@/lib/commands", async (original) => {
  const { wrapCommand } = await original<typeof import("@/lib/commands")>();
  return {
    commands: {
      listCustomResources: wrapCommand(
        async (...args: unknown[]) =>
          args[0] === BACKUPS_CRD ? backups(...args) : list(...args),
        "listCustomResources"
      ),
      checkAccess: (...args: unknown[]) => access(...args),
      applyManifest: (...args: unknown[]) => backup(...args),
      patchCustomResource: (...args: unknown[]) => patch(...args),
      forgetDiscovery: async () => undefined,
    },
  };
});
vi.mock("./data", async (original) => ({
  ...(await original<typeof import("./data")>()),
  useOperator: () => operator(),
  useCompanions: () => companions(),
}));
vi.mock("@/components/share/ShareAction", async (original) =>
  (await import("@/test/shared-scope")).withSharedScope(original as never)
);

const cluster = (
  uid = "uid-1",
  resourceVersion = "v1",
  fenced = ["a"]
): CustomResourceInfo => ({
  name: "orders",
  namespace: "shop",
  uid,
  resourceVersion,
  apiVersion: "postgresql.cnpg.io/v1",
  kind: "Cluster",
  spec: { instances: 3 },
  status: {
    phase: "Cluster in healthy state",
    instanceNames: ["a", "b", "c"],
    readyInstances: 3,
    instancesStatus: { healthy: ["a", "b", "c"] },
  },
  labels: {},
  annotations: { [FENCED]: JSON.stringify(fenced) },
  createdAt: null,
  generation: 1,
  ownerReferences: [],
});

const queryKey = queryKeys.integrationData("test", ...CLUSTERS_KEY);
const fence = () => screen.getByRole("button", { name: "Fence c" });
const confirm = () =>
  within(screen.getByRole("alertdialog")).getByRole("button", {
    name: "Fence",
  });

/** A fresh Deployment with this name would be treated as the operator's array for thirty seconds. */
it("reads its own cloudnativepg list when the context is named deployment", async () => {
  const client = testQueryClient();
  const detail = queryKeys.detail("Deployment", "cloudnativepg", "clusters");
  const workload = { name: "clusters", namespace: "cloudnativepg" };
  client.setQueryData(detail, workload);
  useClusterStore.setState({ currentContext: "deployment" });
  await renderWithRouter(<CloudNativePgPage />, {
    at: "/c/deployment/integrations/cloudnativepg",
    route: "/c/$cluster/integrations/$vendor",
    client,
  });
  expect(await screen.findByRole("button", { name: "Fence c" })).toBeVisible();
  expect(list).toHaveBeenCalledOnce();
  expect(client.getQueryData(detail)).toBe(workload);
});

/** A successful fence may finish after another tab starts reading its own Deployments. */
it.each(["away", "replaced"])(
  "refreshes only the submitted cloudnativepg context after a late fence, %s",
  async (where) => {
    let finish!: () => void;
    patch.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finish = resolve;
      })
    );
    useClusterStore.setState({ currentContext: "deployments" });
    const client = await open();
    fireEvent.click(confirm());
    await waitFor(() => expect(patch).toHaveBeenCalledOnce());
    act(() => useClusterStore.setState({ currentContext: "dev" }));
    const own = queryKeys.integrationData("deployments", ...CLUSTERS_KEY);
    const other = queryKeys.integrationData("dev", ...CLUSTERS_KEY);
    const deployments = queryKeys.resources("Deployment", "cloudnativepg");
    client.setQueryData(deployments, []);
    await waitFor(() => expect(client.getQueryData(other)).toBeDefined());
    if (where === "replaced")
      act(() => namesRebound({ names: ["deployments"], checking: false }));
    await act(async () => finish());
    await waitFor(() => expect(toast).toHaveBeenCalledOnce());
    expect
      .soft(toast.mock.calls[0][0].title)
      .toContain(where === "away" ? "deployments · " : "Previous cluster · ");
    expect
      .soft(client.getQueryState(own)?.isInvalidated)
      .toBe(where === "away");
    expect.soft(client.getQueryState(deployments)?.isInvalidated).toBe(false);
    expect(list).toHaveBeenCalledTimes(2);
  }
);

async function open() {
  const { client } = await renderWithRouter(<CloudNativePgPage />, {
    at: "/c/test/integrations/cloudnativepg",
    route: "/c/$cluster/integrations/$vendor",
  });
  fireEvent.click(await screen.findByRole("button", { name: "Fence c" }));
  expect(confirm()).toBeEnabled();
  return client;
}

beforeEach(() => {
  forgetRefusals();
  useClusterStore.setState({
    currentContext: "test",
    isConnected: true,
    sessionId: "original",
    checkingEntries: [],
  });
  backup.mockReset();
  backups.mockReset().mockResolvedValue([]);
  access.mockReset().mockResolvedValue([{ allowed: true }]);
  operator.mockReset().mockReturnValue({});
  companions.mockReset().mockReturnValue({});
  useWriteLog.setState({ records: [], pending: [], previous: [] });
  toast.mockClear();
  list.mockReset().mockResolvedValue([cluster()]);
  patch.mockReset().mockResolvedValue(undefined);
});

const openBackup = async () => {
  const trigger = () => screen.getByRole("button", { name: "Backup now" });
  await waitFor(() => expect(trigger()).toBeEnabled());
  fireEvent.click(trigger());
  return within(screen.getByRole("alertdialog"));
};

const backupConfirmation = () =>
  within(screen.getByRole("alertdialog")).getByRole("button", {
    name: "Backup now",
  });

/** A late first request and a retry must converge on the same Backup. */
it.each([
  "same",
  "replaced",
  "transport",
  "evicted",
  "alias",
  "later alias",
] as const)(
  "keeps the unanswered Backup address and requires a check before another, %s",
  async (where) => {
    const dismiss = vi.fn();
    toast.mockReturnValueOnce({ dismiss });
    const resource = {
      ...cluster("backup-" + where.replace(" ", "-")),
      spec: { instances: 3, backup: { barmanObjectStore: {} } },
    };
    list.mockResolvedValue([resource]);
    let finish!: () => void;
    backup.mockReturnValueOnce(
      new Promise((resolve, reject) => {
        finish = () => {
          if (where === "transport") {
            reject(
              Object.assign(new Error("lost reply"), { code: "NO_ANSWER" })
            );
            return;
          }
          resolve({
            documents: [
              { outcome: { says: "unanswered", said: "session ended" } },
            ],
          });
        };
      })
    );
    await renderWithRouter(<CloudNativePgPage />, {
      at: "/c/test/integrations/cloudnativepg",
      route: "/c/$cluster/integrations/$vendor",
    });
    await openBackup();
    fireEvent.click(backupConfirmation());
    await waitFor(() => expect(backup).toHaveBeenCalledOnce());
    const manifest = backup.mock.calls[0][0] as string;
    const { name } = (load(manifest) as { metadata: { name: string } })
      .metadata;
    expect(name).toMatch(/^orders-[a-z0-9-]+$/);
    const alias = () => {
      act(() =>
        useClusterStore.setState({
          currentContext: "other",
          sessionId: "admin",
        })
      );
    };
    if (where === "alias") {
      alias();
      await waitFor(() => expect(fence()).toBeEnabled());
      expect
        .soft(screen.getByRole("button", { name: "Backup now" }))
        .toBeDisabled();
    }
    if (where === "replaced") {
      act(() => {
        namesRebound({ names: ["test"], checking: false });
        useClusterStore.setState({ sessionId: "next" });
      });
      await waitFor(() => expect(fence()).toBeEnabled());
      expect
        .soft(screen.getByRole("button", { name: "Backup now" }))
        .toBeDisabled();
    }
    await act(async () => finish());
    await waitFor(() => expect(toast).toHaveBeenCalledOnce());
    const notice = toast.mock.calls[0][0];
    const text = [notice.title, notice.description].join(" ");
    expect.soft(text).toContain(name);
    expect.soft(text).toContain("shop");
    expect.soft(text).toContain("The cluster did not answer");
    if (where === "replaced") expect.soft(text).toContain("Previous cluster");
    const log = useWriteLog.getState();
    expect
      .soft(where === "replaced" ? log.previous : log.records)
      .toMatchObject([
        {
          outcome: "unanswered",
          context: "test",
          document: `backup/shop ${name}`,
        },
      ]);
    expect(dismiss).not.toHaveBeenCalled();
    if (where === "later alias") alias();
    const review = await openBackup();
    expect.soft(dismiss).toHaveBeenCalledOnce();
    if (where === "evicted") {
      act(() => {
        for (let i = 0; i < 50; i++)
          recordWriteFailure("Apply", new Error("refused"));
      });
      expect(useWriteLog.getState().records.some((row) => row.document)).toBe(
        false
      );
    }
    expect.soft(backupConfirmation()).toBeDisabled();
    expect(screen.getByRole("alertdialog")).toHaveTextContent(name);
    expect(screen.getByRole("alertdialog")).toHaveTextContent("shop");
    expect(screen.getByRole("alertdialog")).toHaveTextContent(
      "connection test"
    );
    fireEvent.click(review.getByRole("checkbox"));
    expect(backupConfirmation()).toBeEnabled();
    fireEvent.click(review.getByRole("button", { name: "Cancel" }));
    const retry = await openBackup();
    expect(backupConfirmation()).toBeDisabled();
    fireEvent.click(retry.getByRole("checkbox"));
    expect(backup).toHaveBeenCalledOnce();
    backup.mockResolvedValueOnce({
      documents: [{ outcome: { says: "applied" } }],
    });
    fireEvent.click(backupConfirmation());
    await waitFor(() => expect(backup).toHaveBeenCalledTimes(2));
    if (where === "alias" || where === "later alias") {
      expect(backup.mock.calls[1][2]).toEqual({
        via: "create",
        context: "other",
        id: "admin",
        uid: resource.uid,
      });
      act(() =>
        useClusterStore.setState({
          currentContext: "test",
          sessionId: "original",
        })
      );
    }
    const another = load(backup.mock.calls[1][0]) as {
      metadata: { name: string };
    };
    expect.soft(another.metadata.name).toBe(name);
    expect(backup.mock.calls[1][0]).toBe(manifest);
    await openBackup();
    expect(backupConfirmation()).toBeEnabled();
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
  }
);

const missingBackup = async (
  id: string,
  multiple = false,
  client = testQueryClient()
) => {
  list.mockResolvedValue([
    {
      ...cluster(id),
      spec: {
        instances: 3,
        backup: {
          barmanObjectStore: {},
          ...(multiple && { volumeSnapshot: {} }),
        },
      },
    },
  ]);
  backup.mockRejectedValueOnce(
    Object.assign(new Error("lost reply"), { code: "NO_ANSWER" })
  );
  await renderWithRouter(<CloudNativePgPage />, {
    at: "/c/test/integrations/cloudnativepg",
    route: "/c/$cluster/integrations/$vendor",
    client,
  });
  fireEvent.click(
    await screen.findByRole("button", {
      name: multiple ? "Backup now (volumeSnapshot)" : "Backup now",
    })
  );
  fireEvent.click(backupConfirmation());
  await waitFor(() => expect(toast).toHaveBeenCalledOnce());
  const manifest = backup.mock.calls[0][0] as string;
  return (load(manifest) as { metadata: { name: string } }).metadata.name;
};

const checkPrevious = () =>
  screen.getByRole("button", { name: "Check previous Backup" });
const finishCheck = () =>
  screen.getByRole("button", { name: "Finish checking without retrying" });

async function retryBackup() {
  const review = await openBackup();
  fireEvent.click(review.getByRole("checkbox"));
  fireEvent.click(backupConfirmation());
}

/** The last cached list predates a delayed Backup. A repeated POST would get a conflict. */
it("reads the namespace again before retrying and shows a newly arrived Backup", async () => {
  const client = testQueryClient();
  const key = queryKeys.integrationData("test", "cloudnativepg", "companions");
  client.setQueryData(key, { backups: { ok: true, items: [] } });
  const name = await missingBackup("newly-listed", false, client);
  backups.mockResolvedValue([{ ...cluster(), kind: "Backup", name }]);
  await retryBackup();
  expect(backups).toHaveBeenCalledExactlyOnceWith(
    BACKUPS_CRD,
    "shop",
    null,
    null
  );
  expect(
    await screen.findByText(/A previous check found Backup/)
  ).toHaveTextContent(name);
  expect(client.getQueryState(key)?.isInvalidated).toBe(true);
  expect(backupConfirmation()).toBeDisabled();
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(backup).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  fireEvent.click(checkPrevious());
  expect(screen.getByRole("alertdialog")).toHaveTextContent(name);
  expect(screen.getByRole("alertdialog")).not.toHaveTextContent(
    "already contains"
  );
  expect(backupConfirmation()).toBeDisabled();
});

/** A refused list cannot confirm absence. Only another explicit check can lead to a write. */
it("keeps the previous Backup after an unreadable check and retries only after a new answer", async () => {
  const name = await missingBackup("unreadable-check");
  backups.mockRejectedValueOnce(
    Object.assign(new Error("refused"), { code: "PERMISSION_DENIED" })
  );
  await retryBackup();
  expect(await screen.findByText(/No request was sent/)).toBeVisible();
  expect(screen.getByRole("alertdialog")).toHaveTextContent(name);
  expect(finishCheck()).toBeEnabled();
  expect(backupConfirmation()).toBeDisabled();
  expect(backup).toHaveBeenCalledOnce();
  backups.mockResolvedValue([
    { ...cluster(), kind: "Backup", name, namespace: "elsewhere" },
    { ...cluster(), kind: "Backup", name: name + "-other" },
  ]);
  backup.mockResolvedValueOnce({
    documents: [{ outcome: { says: "applied" } }],
  });
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(backupConfirmation());
  await waitFor(() => expect(backup).toHaveBeenCalledTimes(2));
  expect(backups).toHaveBeenCalledTimes(2);
  expect(backup.mock.calls[1]).toEqual(backup.mock.calls[0]);
});

/** Changing the typed critical name cancels a delayed retry without trapping the user in a busy dialog. */
it("releases the check when the typed critical name changes while reading", async () => {
  await missingBackup("critical-name");
  const critical = (value: boolean | null) =>
    act(() => useClusterIdentityStore.getState().setCritical("test", value));
  critical(true);
  try {
    let done!: () => void;
    backups.mockReturnValueOnce(
      new Promise((resolve) => {
        done = () => resolve([]);
      })
    );
    const review = await openBackup();
    const type = (value: string) =>
      fireEvent.change(review.getByRole("textbox"), { target: { value } });
    fireEvent.click(review.getByRole("checkbox"));
    expect(backupConfirmation()).toBeDisabled();
    type("test");
    fireEvent.click(backupConfirmation());
    expect(backups).toHaveBeenCalledOnce();
    type("");
    await act(async () => done());
    expect(backup).toHaveBeenCalledOnce();
    expect(backupConfirmation()).not.toHaveAttribute("aria-busy", "true");
    expect(review.getByRole("checkbox")).not.toBeChecked();
    type("test");
    expect(backupConfirmation()).toBeDisabled();
  } finally {
    critical(null);
  }
});

/** A read remains valid even when the permission or typed name needed only to write changes. */
it.each(["critical", "permission", "method"] as const)(
  "keeps a pending standalone Backup read when write eligibility changes, %s",
  async (change) => {
    const client = testQueryClient();
    const id = "independent-" + change;
    const name = await missingBackup(id, false, client);
    const critical = (value: boolean | null) =>
      act(() => useClusterIdentityStore.getState().setCritical("test", value));
    if (change === "critical") critical(true);
    try {
      let done!: () => void;
      backups.mockReturnValueOnce(
        new Promise((resolve) => {
          done = () => resolve([{ ...cluster("match"), kind: "Backup", name }]);
        })
      );
      const dialog = await openBackup();
      fireEvent.click(dialog.getByRole("button", { name: "Check for Backup" }));
      expect(backups).toHaveBeenCalledOnce();
      if (change === "critical")
        fireEvent.change(dialog.getByRole("textbox"), {
          target: { value: "test" },
        });
      else {
        if (change === "permission")
          operator.mockReturnValue({
            data: {
              patchOn: new Map(),
              createIn: new Map([["shop", false]]),
              checkedAt: Date.now(),
              controller: null,
              controllerKnown: true,
            },
          });
        act(() =>
          client.setQueryData(queryKey, [
            {
              ...cluster(id, "v2"),
              ...(change === "permission"
                ? { spec: { backup: { barmanObjectStore: {} } } }
                : {}),
            },
          ])
        );
        await waitFor(() => expect(screen.queryByRole("checkbox")).toBeNull());
      }
      await act(async () => done());
      expect(
        await screen.findByText(/A previous check found Backup/)
      ).toHaveTextContent(name);
      expect(backupConfirmation()).toBeDisabled();
      expect(backup).toHaveBeenCalledOnce();
    } finally {
      critical(null);
    }
  }
);

/** When the source cannot be confirmed the reminder stays open and can still be resolved locally. */
it("keeps an unreadable Cluster check visible alongside a create refusal", async () => {
  const client = testQueryClient();
  const name = await missingBackup("denied-and-unreadable", false, client);
  operator.mockReturnValue({
    data: {
      patchOn: new Map(),
      createIn: new Map([["shop", false]]),
      checkedAt: Date.now(),
      controller: null,
      controllerKnown: true,
    },
  });
  list.mockRejectedValueOnce(new Error("Cluster read refused"));
  await act(() => client.refetchQueries({ queryKey }));
  expect(await screen.findByText(/Cluster read refused/)).toBeVisible();
  fireEvent.click(checkPrevious());
  expect(
    screen.getByRole("button", { name: "Check for Backup" })
  ).toBeDisabled();
  expect(screen.getByRole("alertdialog")).toHaveTextContent(name);
  expect(screen.getByRole("alertdialog")).toHaveTextContent("could not verify");
  fireEvent.click(finishCheck());
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(backups).not.toHaveBeenCalled();
  expect(backup).toHaveBeenCalledOnce();
});

/** The last parent read in Rust may see a replacement after the confirmation in the UI. */
it("reports an unconfirmed Backup target as unsent and keeps the earlier receipt", async () => {
  const name = await missingBackup("parent-at-send");
  backup.mockRejectedValueOnce(
    Object.assign(new Error("CloudNativePG Backup"), {
      code: "VALIDATION_ERROR",
    })
  );
  await retryBackup();
  await waitFor(() => expect(toast).toHaveBeenCalledTimes(2));
  const notice = toast.mock.calls[1][0];
  expect(notice.description).toContain("No request was sent");
  expect(notice.description).not.toContain("did not answer");
  await openBackup();
  expect(screen.getByRole("alertdialog")).toHaveTextContent(name);
  expect(backupConfirmation()).toBeDisabled();
});

/** Checking a receipt never requires an action the operator is no longer allowed to take. */
it.each(["last method", "permission", "open dialog", "hibernation"] as const)(
  "can finish checking the original Backup without a create action, %s",
  async (change) => {
    const client = testQueryClient();
    const id = "unavailable-" + change;
    const name = await missingBackup(id, false, client);
    if (change === "open dialog") {
      fireEvent.click((await openBackup()).getByRole("checkbox"));
      expect(backupConfirmation()).toBeEnabled();
    }
    if (change === "permission")
      operator.mockReturnValue({
        data: {
          patchOn: new Map(),
          createIn: new Map([["shop", false]]),
          checkedAt: Date.now(),
          controller: null,
          controllerKnown: true,
        },
      });
    const updated = {
      ...cluster(id, "v2"),
      ...(change === "permission" || change === "hibernation"
        ? { spec: { instances: 3, backup: { barmanObjectStore: {} } } }
        : {}),
      ...(change === "hibernation"
        ? { status: { phase: "Cluster is hibernated" } }
        : {}),
    };
    act(() => client.setQueryData(queryKey, [updated]));
    if (change === "open dialog") {
      await waitFor(() => expect(backupConfirmation()).toBeDisabled());
    } else {
      if (change === "hibernation")
        await waitFor(() =>
          expect(
            screen.queryByRole("button", { name: /^Backup now/ })
          ).toBeNull()
        );
      else
        await waitFor(() =>
          expect(
            screen.getByRole("button", { name: /^Backup now/ })
          ).toBeDisabled()
        );
      fireEvent.click(checkPrevious());
    }
    expect(screen.getByRole("alertdialog")).toHaveTextContent(name);
    expect(screen.getByRole("alertdialog")).toHaveTextContent("shop");
    expect(screen.getByRole("alertdialog")).toHaveTextContent(
      "connection test"
    );
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(backupConfirmation()).toBeDisabled();
    fireEvent.click(finishCheck());
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Check previous Backup" })
    ).toBeNull();
    expect(backup).toHaveBeenCalledOnce();
    expect(backups).not.toHaveBeenCalled();
  }
);

/** A stale answer may not commit a new request after the operator or the target has changed. */
it.each([
  "cancel",
  "finish",
  "reconnect",
  "replacement",
  "appeared",
  "renewal",
] as const)("ignores the delayed Backup check after %s", async (change) => {
  const client = testQueryClient();
  const name = await missingBackup("delayed-" + change, false, client);
  let release!: () => void;
  backups.mockReturnValueOnce(
    new Promise((resolve) => {
      release = () => resolve([]);
    })
  );
  await retryBackup();
  expect(backups).toHaveBeenCalledOnce();
  expect(backupConfirmation()).toBeDisabled();
  if (change === "cancel") {
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await openBackup();
    expect(screen.getByRole("checkbox")).not.toBeChecked();
  }
  if (change === "finish")
    fireEvent.click(
      screen.getByRole("button", { name: "I found this Backup" })
    );
  await act(async () => {
    if (change === "reconnect") useClusterStore.setState({ sessionId: "next" });
    if (change === "replacement")
      client.setQueryData(queryKey, [cluster("different")]);
    if (change === "renewal") credentialsRenewed();
    if (change === "appeared")
      client.setQueryData(
        queryKeys.integrationData("test", "cloudnativepg", "companions"),
        {
          backups: {
            ok: true,
            items: [{ ...cluster(), kind: "Backup", name }],
          },
        }
      );
    release();
  });
  expect(backup).toHaveBeenCalledOnce();
  if (change === "appeared")
    expect(
      await screen.findByText(/A previous check found Backup/)
    ).toHaveTextContent(name);
  if (change === "finish") {
    await openBackup();
    expect(backupConfirmation()).toBeEnabled();
  }
});

/** The operator's permissions and the Cluster can both change before the next poll. */
it.each(["denied", "method", "uid", "unknown", "unreadable"] as const)(
  "refuses to repeat a Backup when the cluster changes before the retry, %s",
  async (change) => {
    const id = "remote-" + change;
    const name = await missingBackup(id);
    if (change === "denied") access.mockResolvedValueOnce([{ allowed: false }]);
    if (change === "unknown") access.mockResolvedValueOnce([]);
    if (change === "method") list.mockResolvedValueOnce([cluster(id)]);
    if (change === "uid")
      list.mockResolvedValueOnce([
        { ...cluster("other"), spec: { backup: { barmanObjectStore: {} } } },
      ]);
    if (change === "unreadable")
      list.mockRejectedValueOnce(new Error("offline"));
    await retryBackup();
    expect(await screen.findByText(/No request was sent/)).toBeVisible();
    if (change === "unknown")
      expect(screen.getByRole("alertdialog")).toHaveTextContent(
        "Could not verify permission"
      );
    if (change === "denied")
      expect(screen.getByRole("alertdialog")).toHaveTextContent(
        "does not allow"
      );
    if (change === "unreadable")
      expect(screen.getByRole("alertdialog")).toHaveTextContent(
        "Could not read the Cluster"
      );
    expect(screen.getByRole("alertdialog")).toHaveTextContent(name);
    expect(backupConfirmation()).toBeDisabled();
    expect(backup).toHaveBeenCalledOnce();
    fireEvent.click(finishCheck());
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(backup).toHaveBeenCalledOnce();
  }
);

/** Dismissing a receipt cannot revive the old Cluster or a withdrawn grant before the next poll. */
it.each(["replaced", "denied", "method"] as const)(
  "rechecks the target even for a new Backup after finishing a check, %s",
  async (change) => {
    const id = "after-finish-" + change;
    await missingBackup(id);
    if (change === "denied") access.mockResolvedValue([{ allowed: false }]);
    else
      list.mockResolvedValue([
        change === "method"
          ? cluster(id)
          : {
              ...cluster("new-object"),
              spec: { backup: { barmanObjectStore: {} } },
            },
      ]);
    await retryBackup();
    expect(await screen.findByText(/No request was sent/)).toBeVisible();
    fireEvent.click(finishCheck());
    await openBackup();
    fireEvent.click(backupConfirmation());
    expect(await screen.findByText(/No request was sent/)).toBeVisible();
    expect(backup).toHaveBeenCalledOnce();
    expect(backups).toHaveBeenCalledOnce();
  }
);

/** Reading the wrong or an incomplete Cluster is not a reason to submit a first Backup. */
it.each(["cancel", "changed", "unknown", "denied"] as const)(
  "keeps the first Backup with the target the user confirmed, %s",
  async (change) => {
    const item = {
      ...cluster("original-" + change),
      spec: { backup: { barmanObjectStore: {} } },
    };
    list.mockResolvedValue([item]);
    await renderWithRouter(<CloudNativePgPage />, {
      at: "/c/test/integrations/cloudnativepg",
      route: "/c/$cluster/integrations/$vendor",
    });
    const dialog = await openBackup();
    let release!: () => void;
    list.mockReturnValueOnce(
      new Promise((resolve) => {
        release = () =>
          resolve([change === "changed" ? { ...item, uid: "another" } : item]);
      })
    );
    if (change === "denied") access.mockResolvedValueOnce([{ allowed: false }]);
    if (change === "unknown") access.mockResolvedValueOnce([{ allowed: null }]);
    fireEvent.click(backupConfirmation());
    expect(list).toHaveBeenLastCalledWith(CLUSTERS_CRD, "shop", null, null);
    expect(access).toHaveBeenCalledExactlyOnceWith([
      expect.objectContaining({
        group: "postgresql.cnpg.io",
        resource: "backups",
        verb: "create",
        namespace: "shop",
      }),
    ]);
    expect(backupConfirmation()).toBeDisabled();
    if (change === "cancel")
      fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
    await act(async () => release());
    expect(backup).not.toHaveBeenCalled();
    expect(backups).not.toHaveBeenCalled();
    if (change !== "cancel")
      expect(await screen.findByText(/No request was sent/)).toBeVisible();
  }
);

/** A poll of another database does not take the result away from the unchanged Cluster. */
it.each(["found", "absent"] as const)(
  "keeps the Backup check across a poll of a different database, %s",
  async (outcome) => {
    const client = testQueryClient();
    const id = "during-poll-" + outcome;
    const name = await missingBackup(id, false, client);
    let finish!: () => void;
    backups.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = () =>
          resolve(
            outcome === "found" ? [{ ...cluster(), kind: "Backup", name }] : []
          );
      })
    );
    backup.mockResolvedValueOnce({
      documents: [{ outcome: { says: "applied" } }],
    });
    await retryBackup();
    expect(backups).toHaveBeenCalledOnce();
    await act(async () => {
      client.setQueryData(queryKey, [
        {
          ...cluster(id, "v2"),
          spec: { instances: 3, backup: { barmanObjectStore: {} } },
        },
        { ...cluster("another"), name: "another" },
      ]);
      finish();
    });
    if (outcome === "found") {
      expect(
        await screen.findByText(/A previous check found Backup/)
      ).toHaveTextContent(name);
      expect(backup).toHaveBeenCalledOnce();
    } else {
      await waitFor(() => expect(backup).toHaveBeenCalledTimes(2));
      expect(backup.mock.calls[0]).toEqual(backup.mock.calls[1]);
    }
  }
);

/** Finishing a different action must not close a receipt dialog the user just opened. */
it("keeps the previous Backup unavailable only while a Reload is still active", async () => {
  await missingBackup("during-reload");
  let release!: () => void;
  patch.mockReturnValueOnce(
    new Promise<void>((resolve) => {
      release = resolve;
    })
  );
  fireEvent.click(screen.getByRole("button", { name: "Reload configuration" }));
  fireEvent.click(
    within(screen.getByRole("alertdialog")).getByRole("button", {
      name: "Reload configuration",
    })
  );
  await waitFor(() => expect(patch).toHaveBeenCalledOnce());
  expect(checkPrevious()).toBeDisabled();
  await act(async () => release());
  await waitFor(() => expect(checkPrevious()).toBeEnabled());
  fireEvent.click(checkPrevious());
  expect(backupConfirmation()).toBeDisabled();
  expect(backup).toHaveBeenCalledOnce();
});

/** A read-only operator can check the original address even after losing the last backup method. */
it.each(["denied", "gone", "empty", "refused", "cancel", "reconnect"] as const)(
  "checks for the previous Backup independently of any creation right, %s",
  async (change) => {
    const client = testQueryClient();
    const id = "read-only-" + change;
    const name = await missingBackup(id, false, client);
    const calls = access.mock.calls.length;
    if (change === "denied")
      operator.mockReturnValue({
        data: {
          patchOn: new Map(),
          createIn: new Map([["shop", false]]),
          checkedAt: Date.now(),
          controller: null,
          controllerKnown: true,
        },
      });
    const item = {
      ...cluster(id, "v2"),
      ...(change === "denied"
        ? { spec: { instances: 3, backup: { barmanObjectStore: {} } } }
        : {}),
    };
    act(() => client.setQueryData(queryKey, [item]));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /^Backup now/ })).toBeDisabled()
    );
    fireEvent.click(checkPrevious());
    const lookup = () =>
      screen.getByRole("button", { name: "Check for Backup" });
    let done!: () => void;
    backups.mockReturnValueOnce(
      new Promise((resolve, reject) => {
        done = () => {
          if (change === "refused")
            reject(
              Object.assign(new Error("not allowed"), {
                code: "PERMISSION_DENIED",
              })
            );
          else
            resolve([
              {
                ...cluster("match"),
                name,
                kind: "Backup",
                namespace: change === "empty" ? "another" : "shop",
              },
            ]);
        };
      })
    );
    fireEvent.click(lookup());
    expect(backups).toHaveBeenCalledExactlyOnceWith(
      BACKUPS_CRD,
      "shop",
      null,
      null
    );
    expect(lookup()).toBeDisabled();
    expect(backupConfirmation()).toBeDisabled();
    if (change === "cancel")
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    if (change === "reconnect")
      act(() => useClusterStore.setState({ sessionId: "another" }));
    await act(async () => done());
    if (change === "cancel" || change === "reconnect") {
      expect(screen.queryByRole("alertdialog")).toBeNull();
      fireEvent.click(checkPrevious());
    }
    const dialog = screen.getByRole("alertdialog");
    expect(dialog).toHaveTextContent(name);
    if (change === "denied" || change === "gone") {
      expect(dialog).toHaveTextContent("A previous check found Backup");
      expect(dialog).not.toHaveTextContent("may still appear");
    } else {
      expect(dialog).toHaveTextContent("may still appear");
      expect(dialog).not.toHaveTextContent("A previous check found Backup");
      if (change === "empty")
        expect(dialog).toHaveTextContent("was not in the latest list");
      if (change === "refused") {
        expect(dialog).toHaveTextContent("Could not read the Backups");
        expect(dialog).not.toHaveTextContent("was not in the latest list");
      }
      expect(lookup()).toBeEnabled();
    }
    expect(backupConfirmation()).toBeDisabled();
    expect(backup).toHaveBeenCalledOnce();
    expect(access).toHaveBeenCalledTimes(calls);
  }
);

/** Reading the list separately never approves a later write. */
it("clears consent when checking the original Backup without a retry", async () => {
  await missingBackup("standalone-read");
  const prompt = await openBackup();
  fireEvent.click(prompt.getByRole("checkbox"));
  expect(backupConfirmation()).toBeEnabled();
  fireEvent.click(prompt.getByRole("button", { name: "Check for Backup" }));
  expect(await screen.findByText(/was not in the latest list/)).toBeVisible();
  expect(backupConfirmation()).toBeDisabled();
  expect(prompt.getByRole("checkbox")).not.toBeChecked();
  expect(backup).toHaveBeenCalledOnce();
  expect(backups).toHaveBeenCalledOnce();
});

/** Once a user finds the requested object, closing the check must not submit another one. */
it("acknowledges an existing Backup without writing and starts the next one under a new name", async () => {
  const name = await missingBackup("found");
  const review = await openBackup();
  fireEvent.click(review.getByRole("button", { name: "I found this Backup" }));
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(backup).toHaveBeenCalledOnce();
  const fresh = await openBackup();
  expect(fresh.queryByRole("checkbox")).toBeNull();
  backup.mockResolvedValueOnce({
    documents: [{ outcome: { says: "applied" } }],
  });
  fireEvent.click(backupConfirmation());
  await waitFor(() => expect(backup).toHaveBeenCalledTimes(2));
  expect(
    (load(backup.mock.calls[1][0]) as { metadata: { name: string } }).metadata
      .name
  ).not.toBe(name);
});

/** A delayed list may already show the Backup that the caller did not hear about. */
it("offers no retry for a Backup found while checking", async () => {
  const name = await missingBackup("listed");
  const empty = { ok: true, items: [] };
  companions.mockReturnValue({
    data: {
      backups: {
        ok: true,
        items: [
          {
            ...cluster("done"),
            kind: "Backup",
            name,
            spec: { cluster: { name: "orders" } },
          },
        ],
      },
      scheduled: empty,
      poolers: empty,
    },
  });
  act(() => useClusterStore.setState({ sessionId: "new" }));
  const review = await openBackup();
  const prompt = screen.getByRole("alertdialog");
  expect(prompt).toHaveTextContent(name);
  expect(prompt).toHaveTextContent("shop");
  expect(prompt).toHaveTextContent("original connection test");
  expect(prompt).toHaveTextContent("already contains");
  expect(prompt).not.toHaveTextContent("may still appear");
  expect(review.queryByRole("checkbox")).toBeNull();
  expect(backupConfirmation()).toBeDisabled();
  fireEvent.click(review.getByRole("button", { name: "I found this Backup" }));
  expect(backup).toHaveBeenCalledOnce();
});

/** The ordinary list is proof too, even if a later read is refused or the object has been deleted. */
it.each(["closed", "open", "removed", "sending"] as const)(
  "remembers seeing the original Backup on a poll after the list changes, %s",
  async (when) => {
    const id = "seen-" + when;
    const client = testQueryClient();
    let release!: () => void;
    if (when === "sending")
      backup.mockReturnValueOnce(
        new Promise((resolve) => {
          release = () =>
            resolve({
              documents: [
                { outcome: { says: "unanswered", said: "no reply" } },
              ],
            });
        })
      );
    const pending = missingBackup(id, false, client);
    await waitFor(() => expect(backup).toHaveBeenCalledOnce());
    const name = (
      load(backup.mock.calls[0][0]) as { metadata: { name: string } }
    ).metadata.name;
    if (when !== "sending") await pending;
    if (when === "open") await openBackup();
    const poll = async (version: string, items: unknown[] | null) => {
      const empty = { ok: true, items: [] };
      companions.mockReturnValue({
        data: {
          backups: items
            ? { ok: true, items }
            : { ok: false, reason: "forbidden" },
          scheduled: empty,
          poolers: empty,
        },
      });
      await act(async () => {
        client.setQueryData(queryKey, [
          {
            ...cluster(id, version),
            spec: { instances: 3, backup: { barmanObjectStore: {} } },
          },
        ]);
      });
    };
    await poll("v2", [
      {
        ...cluster("done"),
        kind: "Backup",
        name,
        spec: { cluster: { name: "orders" } },
      },
    ]);
    if (when !== "open")
      await waitFor(() =>
        expect(screen.getByRole("tab", { name: /^Backups/ })).toHaveTextContent(
          "1"
        )
      );
    if (when === "closed") {
      await openBackup();
    }
    if (when === "closed" || when === "open") {
      expect(await screen.findByText(/already contains/)).toHaveTextContent(
        name
      );
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    }
    await poll("v3", when === "removed" ? [] : null);
    await waitFor(() =>
      expect(
        screen.getByRole("tab", { name: /^Backups/ })
      ).not.toHaveTextContent("1")
    );
    if (when === "sending") {
      await act(async () => release());
      await pending;
    }
    await openBackup();
    expect(
      await screen.findByText(/A previous check found Backup/)
    ).toHaveTextContent(name);
    expect(backupConfirmation()).toBeDisabled();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(backup).toHaveBeenCalledOnce();
    expect(backups).not.toHaveBeenCalled();
  }
);

/** When the permission changes, only the submitting context's operator must ask again. */
it("refreshes the operator permissions after a fresh create refusal", async () => {
  const client = testQueryClient();
  operator.mockReturnValue({
    data: {
      patchOn: new Map(),
      createIn: new Map([["shop", true]]),
      checkedAt: Date.now(),
      controller: null,
      controllerKnown: true,
    },
  });
  const operatorKey = (context: string) =>
    queryKeys.integrationData(
      context,
      "cloudnativepg",
      "operator",
      "shop/orders"
    );
  client.setQueryData(operatorKey("test"), {});
  client.setQueryData(operatorKey("another"), {});
  const other = queryKeys.integrationData(
    "test",
    "cloudnativepg",
    "companions"
  );
  client.setQueryData(other, { backups: { ok: true, items: [] } });
  await missingBackup("new-denial", false, client);
  expect(client.getQueryState(operatorKey("test"))?.isInvalidated).toBe(false);
  access.mockResolvedValueOnce([{ allowed: false }]);
  await retryBackup();
  expect(await screen.findByText(/does not allow/)).toBeVisible();
  expect(client.getQueryState(operatorKey("test"))?.isInvalidated).toBe(true);
  expect(client.getQueryState(operatorKey("another"))?.isInvalidated).toBe(
    false
  );
  expect(client.getQueryState(other)?.isInvalidated).toBe(false);
  expect(finishCheck()).toBeEnabled();
  expect(backup).toHaveBeenCalledOnce();
});

/** The list can finish before React has disabled a retry that would repeat an accepted request. */
it("checks for the exact Backup in the newest list at the instant of the retry", async () => {
  const client = testQueryClient();
  const name = await missingBackup("newest", false, client);
  const review = await openBackup();
  fireEvent.click(review.getByRole("checkbox"));
  const retry = backupConfirmation();
  expect(retry).toBeEnabled();
  await act(async () => {
    client.setQueryData(
      queryKeys.integrationData("test", "cloudnativepg", "companions"),
      {
        backups: {
          ok: true,
          items: [{ ...cluster("done"), kind: "Backup", name }],
        },
      }
    );
    fireEvent.click(retry);
  });
  expect(backup).toHaveBeenCalledOnce();
});

/** When the old method is no longer available, the operator can finish checking without inventing a Backup. */
it("ends a check without sending when the original Backup method disappears", async () => {
  const client = testQueryClient();
  const name = await missingBackup("removed-method", true, client);
  const remaining = {
    ...cluster("removed-method", "v2"),
    spec: { instances: 3, backup: { barmanObjectStore: {} } },
  };
  list.mockResolvedValue([remaining]);
  act(() => client.setQueryData(queryKey, [remaining]));
  await waitFor(() =>
    expect(
      screen.queryByRole("button", { name: "Backup now (volumeSnapshot)" })
    ).toBeNull()
  );
  const review = await openBackup();
  expect(screen.getByRole("alertdialog")).toHaveTextContent(name);
  expect(screen.getByRole("alertdialog")).toHaveTextContent("may still appear");
  expect(backupConfirmation()).toBeDisabled();
  fireEvent.click(
    review.getByRole("button", { name: "Finish checking without retrying" })
  );
  expect(backup).toHaveBeenCalledOnce();
  expect(screen.queryByRole("alertdialog")).toBeNull();
  await openBackup();
  expect(backupConfirmation()).toBeEnabled();
});

/** A failed second write says nothing about whether the original request completed. */
it("keeps the original address after a declined retry", async () => {
  const name = await missingBackup("denied-retry");
  const review = await openBackup();
  backup.mockRejectedValueOnce(
    Object.assign(new Error("denied"), { code: "PERMISSION_DENIED" })
  );
  fireEvent.click(review.getByRole("checkbox"));
  fireEvent.click(backupConfirmation());
  await waitFor(() => expect(backup).toHaveBeenCalledTimes(2));
  await openBackup();
  expect(backupConfirmation()).toBeDisabled();
  expect(screen.getByRole("alertdialog")).toHaveTextContent(name);
});

/** Reapplying a different method to an existing Backup could rewrite its spec. */
it("cannot switch methods to bypass an unanswered snapshot", async () => {
  const name = await missingBackup("multiple", true);
  const alternative = screen.getByRole("button", {
    name: "Backup now (barmanObjectStore)",
  });
  await waitFor(() => expect(alternative).toBeEnabled());
  fireEvent.click(alternative);
  const review = within(screen.getByRole("alertdialog"));
  expect(screen.getByRole("alertdialog")).toHaveTextContent(name);
  expect(screen.getByRole("alertdialog")).toHaveTextContent("volumeSnapshot");
  expect(review.queryByRole("checkbox")).toBeNull();
  expect(backupConfirmation()).toBeDisabled();
  fireEvent.click(review.getByRole("button", { name: "Cancel" }));
  fireEvent.click(
    screen.getByRole("button", { name: "Backup now (volumeSnapshot)" })
  );
  fireEvent.click(screen.getByRole("checkbox"));
  backup.mockResolvedValueOnce({
    documents: [{ outcome: { says: "applied" } }],
  });
  fireEvent.click(backupConfirmation());
  await waitFor(() => expect(backup).toHaveBeenCalledTimes(2));
  expect(backup.mock.calls[1][0]).toBe(backup.mock.calls[0][0]);
});

/** A pending snapshot blocks other methods without claiming those jobs started too. */
it("shows only the submitted Backup method as running after reconnecting", async () => {
  list.mockResolvedValue([
    {
      ...cluster(),
      spec: {
        instances: 3,
        backup: { barmanObjectStore: {}, volumeSnapshot: {} },
      },
    },
  ]);
  let finish!: () => void;
  backup.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = () => resolve({ documents: [{ outcome: { says: "applied" } }] });
    })
  );
  await renderWithRouter(<CloudNativePgPage />, {
    at: "/c/test/integrations/cloudnativepg",
    route: "/c/$cluster/integrations/$vendor",
  });
  const snapshot = "Backup now (volumeSnapshot)";
  const store = "Backup now (barmanObjectStore)";
  fireEvent.click(await screen.findByRole("button", { name: snapshot }));
  fireEvent.click(backupConfirmation());
  await waitFor(() => expect(backup).toHaveBeenCalledOnce());
  act(() => useClusterStore.setState({ sessionId: "other" }));
  await waitFor(() => expect(fence()).toBeEnabled());
  const selected = screen.getByRole("button", { name: snapshot });
  const other = screen.getByRole("button", { name: store });
  expect(selected).toBeDisabled();
  expect(selected).toHaveAttribute("aria-busy", "true");
  expect(other).toBeDisabled();
  expect.soft(other).not.toHaveAttribute("aria-busy", "true");
  await act(async () => finish());
  await waitFor(() =>
    expect(screen.getByRole("button", { name: store })).toBeEnabled()
  );
  expect(backup).toHaveBeenCalledOnce();
});

/** A different Cluster can take the same name. The old receipt stays in Writes. */
it("keeps an unanswered Backup out of a different object's confirmation", async () => {
  const withBackups = (uid: string) => ({
    ...cluster(uid),
    spec: { instances: 3, backup: { barmanObjectStore: {} } },
  });
  list.mockResolvedValue([withBackups("old")]);
  backup.mockResolvedValueOnce({
    documents: [{ outcome: { says: "unanswered", said: "timeout" } }],
  });
  const { client } = await renderWithRouter(<CloudNativePgPage />, {
    at: "/c/test/integrations/cloudnativepg",
    route: "/c/$cluster/integrations/$vendor",
  });
  await openBackup();
  fireEvent.click(backupConfirmation());
  await waitFor(() => expect(toast).toHaveBeenCalledOnce());
  const old = screen.getByRole("button", { name: "Backup now" });
  list.mockResolvedValue([withBackups("new")]);
  await act(async () => client.refetchQueries({ queryKey }));
  await waitFor(() => expect(old).not.toBeInTheDocument());
  await openBackup();
  expect(backupConfirmation()).toBeEnabled();
  expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
  expect(backup).toHaveBeenCalledOnce();
});

/** A completed Backup belongs to its sending context, even when both Clusters have the same object name. */
it.each(["away", "replaced"] as const)(
  "identifies a late Backup result and refreshes only the original session, %s",
  async (where) => {
    let finish!: () => void;
    list.mockResolvedValue([
      {
        ...cluster(),
        spec: { instances: 3, backup: { barmanObjectStore: {} } },
      },
    ]);
    backup.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = () =>
          resolve({ documents: [{ outcome: { says: "applied" } }] });
      })
    );
    const { client } = await renderWithRouter(<CloudNativePgPage />, {
      at: "/c/test/integrations/cloudnativepg",
      route: "/c/$cluster/integrations/$vendor",
    });
    fireEvent.click(await screen.findByRole("button", { name: "Backup now" }));
    fireEvent.click(
      within(screen.getByRole("alertdialog")).getByRole("button", {
        name: "Backup now",
      })
    );
    await waitFor(() => expect(backup).toHaveBeenCalledOnce());
    act(() => {
      if (where === "replaced")
        namesRebound({ names: ["test"], checking: false });
      useClusterStore.setState({
        currentContext: where === "away" ? "dev" : "test",
        sessionId: "next",
      });
    });
    const own = queryKeys.integrationData(
      "test",
      CLUSTERS_KEY[0],
      "companions"
    );
    const other = queryKeys.integrationData(
      "dev",
      CLUSTERS_KEY[0],
      "companions"
    );
    client.setQueryData(own, []);
    client.setQueryData(other, []);
    await act(async () => finish());
    await waitFor(() => expect(toast).toHaveBeenCalledOnce());
    const title = toast.mock.calls[0][0].title;
    expect
      .soft(title)
      .toContain(where === "away" ? "test · " : "Previous cluster · ");
    expect(title).toContain("orders");
    expect
      .soft(client.getQueryState(own)?.isInvalidated)
      .toBe(where === "away");
    expect(client.getQueryState(other)?.isInvalidated).toBe(false);
  }
);

/** A refused refresh must not let a fence undo another operator's change. */
it("keeps the last list for reading, discards confirmation and retries before writing the fresh set", async () => {
  const client = await open();
  const held = confirm();
  list.mockRejectedValue(new Error("cluster list refused"));
  await act(() => client.refetchQueries({ queryKey }));
  expect(await screen.findByText(/cluster list refused/)).toBeVisible();
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(fence()).toBeDisabled();
  expect(screen.getByRole("button", { name: "Restart" })).toBeDisabled();
  fireEvent.click(held);
  expect(patch).not.toHaveBeenCalled();
  list.mockResolvedValue([cluster("uid-1", "v2", ["a", "b"])]);
  fireEvent.click(screen.getByRole("button", { name: "Try the read again" }));
  await waitFor(() => expect(fence()).toBeEnabled());
  expect(screen.queryByRole("alertdialog")).toBeNull();
  fireEvent.click(fence());
  fireEvent.click(confirm());
  await waitFor(() =>
    expect(patch).toHaveBeenCalledWith(CLUSTERS_CRD, "orders", "shop", {
      metadata: {
        uid: "uid-1",
        resourceVersion: "v2",
        annotations: { [FENCED]: '["a","b","c"]' },
      },
    })
  );
});

/** The cache can have a replacement before React removes an old confirmation. */
it("cannot confirm a fence on a same-name replacement, even before the next render", async () => {
  const client = await open();
  const held = confirm();
  act(() => {
    client.setQueryData(queryKey, [cluster("uid-2", "v2")]);
    fireEvent.click(held);
  });
  expect(patch).not.toHaveBeenCalled();
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(fence()).toBeEnabled();
});

/** A reload may reveal that a requested Fence is now an Unfence. */
it("discards an action that became invalid during confirmation", async () => {
  const client = await open();
  act(() =>
    client.setQueryData(queryKey, [cluster("uid-1", "v2", ["a", "c"])])
  );
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(screen.getByRole("button", { name: "Unfence c" })).toBeEnabled();
  expect(patch).not.toHaveBeenCalled();
});

/** A server-side precondition may reject a write after a newer revision arrived. */
it("keeps the server's reason and asks the reader to check fresh data before retrying", async () => {
  patch.mockRejectedValue(
    Object.assign(new Error("object changed"), { code: "KUBE_API_ERROR" })
  );
  await open();
  fireEvent.click(confirm());
  await waitFor(() => expect(toast).toHaveBeenCalled());
  const shown = toast.mock.calls[0][0];
  expect(shown.description).toContain("object changed");
  expect([shown.title, shown.description].join(" ")).toMatch(/refresh/i);
});

/** A credential renewal can replace the client while its session ID and cached object stay the same. */
it("keeps a pending fence with the credentials that showed it", async () => {
  await open();
  const held = confirm();
  act(() => {
    credentialsRenewed();
    fireEvent.click(held);
  });
  expect(patch).not.toHaveBeenCalled();
});

/** The next cluster can serve a copy with the same UID under a different context. */
it("does not submit a confirmation from the previous context", async () => {
  await open();
  const held = confirm();
  act(() => {
    useClusterStore.setState({ currentContext: "another" });
    fireEvent.click(held);
  });
  expect(patch).not.toHaveBeenCalled();
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
});

/** A Backup is created by name. A confirmation from the old session must never reach its namesake. */
it.each(["same", "changed", "checking", "missing"] as const)(
  "binds a Backup to the session that showed the confirmation, %s",
  async (state) => {
    list.mockResolvedValue([
      {
        ...cluster(),
        spec: { instances: 3, backup: { barmanObjectStore: {} } },
      },
    ]);
    backup.mockResolvedValue({ documents: [{ outcome: { says: "applied" } }] });
    await renderWithRouter(<CloudNativePgPage />, {
      at: "/c/test/integrations/cloudnativepg",
      route: "/c/$cluster/integrations/$vendor",
    });
    fireEvent.click(await screen.findByRole("button", { name: "Backup now" }));
    const held = within(screen.getByRole("alertdialog")).getByRole("button", {
      name: "Backup now",
    });
    await act(async () => {
      if (state === "changed")
        useClusterStore.setState({ sessionId: "replacement" });
      if (state === "missing") useClusterStore.setState({ sessionId: null });
      if (state === "checking")
        useClusterStore.setState({ checkingEntries: ["test"] });
      fireEvent.click(held);
    });
    if (state === "same")
      expect(backup).toHaveBeenCalledExactlyOnceWith(
        expect.stringContaining("kind: Backup"),
        "shop",
        { via: "create", context: "test", id: "original", uid: "uid-1" }
      );
    else {
      expect(backup).not.toHaveBeenCalled();
      expect(screen.queryByRole("alertdialog")).toBeNull();
    }
  }
);

/** The first failed attempt is in the cache before React can close a Backup dialog. */
it("blocks Backup from the first timeout, including the instant before a retry renders", async () => {
  const client = testQueryClient();
  client.setQueryDefaults(queryKey, { retry: 2, retryDelay: 0 });
  const resource = {
    ...cluster(),
    spec: { instances: 3, backup: { barmanObjectStore: {} } },
  };
  list.mockResolvedValue([resource]);
  backup.mockRejectedValue(new Error("unexpected write"));
  await renderWithRouter(<CloudNativePgPage />, {
    client,
    at: "/c/test/integrations/cloudnativepg",
    route: "/c/$cluster/integrations/$vendor",
  });
  const button = await screen.findByRole("button", { name: "Backup now" });
  expect(button).toBeEnabled();
  fireEvent.click(button);
  const held = within(screen.getByRole("alertdialog")).getByRole("button", {
    name: "Backup now",
  });
  let pressed = false;
  const stop = client.getQueryCache().subscribe((event) => {
    if (
      event.type === "updated" &&
      event.action.type === "failed" &&
      !pressed
    ) {
      pressed = true;
      fireEvent.click(held);
    }
  });
  let answer!: () => void;
  list
    .mockRejectedValueOnce(new Error("connection timed out"))
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answer = () => resolve([resource]);
        })
    );
  const refresh = client.refetchQueries({ queryKey });
  try {
    await waitFor(() => expect(answer).toBeDefined());
    expect(pressed).toBe(true);
    expect(backup).not.toHaveBeenCalled();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(button).toBeDisabled();
    expect(await screen.findByText(/connection timed out/)).toBeVisible();
  } finally {
    stop();
    await act(async () => {
      answer();
      await refresh;
    });
  }
  await waitFor(() => expect(button).toBeEnabled());
  expect(screen.queryByRole("alertdialog")).toBeNull();
});
