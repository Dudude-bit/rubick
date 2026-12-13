import { describe, expect, it, vi } from "vite-plus/test";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";

const child = vi.fn();
const siblings = vi.fn();
vi.mock("@/lib/commands", () => ({
  commands: {
    getReplicaset: (...args: unknown[]) => child(...args),
    getDeploymentReplicasets: (...args: unknown[]) => siblings(...args),
    listCrds: async () => [],
    forgetDiscovery: async () => undefined,
  },
}));

import { queryKeys } from "@/lib/query-keys";
import { renderWithRouter } from "@/test/render";
import { GoneNotice } from "./gone";

const notice = (owners: Parameters<typeof GoneNotice>[0]["owners"]) =>
  renderWithRouter(
    <GoneNotice
      kind="Service"
      namespace="storefront"
      owners={owners}
      error='services "frontend" not found'
    />,
    { at: "/c/prod", route: "/c/$cluster" }
  );

describe("what is said of an object that is gone", () => {
  /**
   * Three things a last read can say about owners, and a sentence for each.
   * The one a Service's read gives, that it never looked, was worded as the
   * one a bare pod's gives. Fails if "not read" is drawn as "nothing owned
   * it", or as "never existed".
   */
  it("says nothing of owners where the last read did not carry them", async () => {
    await notice(null);
    expect(
      screen.getByText("This Service no longer exists.")
    ).toBeInTheDocument();
    expect(screen.queryByText(/Nothing owned it/)).toBeNull();
  });

  /** A read that looked and found none says so: nothing will put it back. */
  it("says nothing owned it where the last read named no owner", async () => {
    await notice([]);
    expect(
      screen.getByText("This Service no longer exists.")
    ).toBeInTheDocument();
    expect(
      screen.getByText("Nothing owned it, so nothing replaces it.")
    ).toBeInTheDocument();
  });

  /** With no read at all nothing says it ever existed. */
  it("does not call an object nobody read gone", async () => {
    await notice(undefined);
    expect(
      screen.getByText("This Service does not exist.")
    ).toBeInTheDocument();
    expect(screen.queryByText(/Nothing owned it/)).toBeNull();
  });
});

const owner = {
  apiVersion: "apps/v1",
  kind: "ReplicaSet",
  name: "web-old",
  controller: true,
  uid: "rs-old",
};
const deployment = {
  api_version: "apps/v1",
  kind: "Deployment",
  name: "web",
  controller: true,
  uid: "deploy-old",
};
const old = {
  name: owner.name,
  uid: owner.uid,
  ownerReferences: [deployment],
  replicas: { desired: 0 },
};
const current = {
  name: "web-current",
  uid: "rs-current",
  revision: "2",
  currentRevision: "2",
  ownerReferences: [deployment],
};
const refused = Object.assign(new Error("revision list refused"), {
  code: "PERMISSION_DENIED",
});

/** The old owner reference is the only identity a deleted Pod can vouch for. */
it("stops at a replaced ReplicaSet before following its owner", async () => {
  siblings.mockClear().mockResolvedValue([current]);
  child.mockResolvedValue({ ...old, uid: "replacement" });
  await notice([owner]);
  expect(await screen.findByText(/ReplicaSet web-old .*gone/)).toBeVisible();
  expect(siblings).not.toHaveBeenCalled();
  expect(screen.queryByText(/What runs now comes from/)).toBeNull();
});

/** Neither a missing owner nor a rejected read can identify a successor. */
it.each([
  ["NOT_FOUND", "gone"],
  ["PERMISSION_DENIED", "not read"],
])(
  "keeps the Deployment %s distinct and drops claims about its successor",
  async (code, word) => {
    child.mockResolvedValue(old);
    siblings
      .mockReset()
      .mockRejectedValue(Object.assign(new Error("request stopped"), { code }));
    await notice([owner]);
    expect(
      await screen.findByText(new RegExp("Deployment web .*" + word))
    ).toBeVisible();
    expect(siblings).toHaveBeenCalledWith("web", "storefront", "deploy-old");
    expect(screen.queryByText(/open the Deployment to find/)).toBeNull();
  }
);

/** A refused refresh keeps the old rows in the query cache. They cannot remotely identify the current child. */
it("withdraws the previous successor on a failed refresh and retries the exact owner", async () => {
  child.mockResolvedValue(old);
  siblings.mockReset().mockResolvedValue([current]);
  const { client } = await notice([owner]);
  expect(await screen.findByText(/What runs now comes from/)).toHaveTextContent(
    "web-current"
  );
  siblings.mockRejectedValue(refused);
  await act(() =>
    client.refetchQueries({
      queryKey: queryKeys.deploymentReplicaSets(
        "storefront",
        "web",
        "deploy-old"
      ),
    })
  );
  expect(await screen.findByText(/revision list refused/)).toBeVisible();
  expect(screen.queryByText("web-current")).toBeNull();
  siblings.mockResolvedValue([{ ...current, name: "web-next" }]);
  fireEvent.click(screen.getByRole("button", { name: "Try the read again" }));
  await waitFor(() =>
    expect(screen.getByText(/What runs now comes from/)).toHaveTextContent(
      "web-next"
    )
  );
});

/** An inconsistent response must not join one owner's ReplicaSet to another owner. */
it("never links a current ReplicaSet owned by a replacement Deployment", async () => {
  child.mockResolvedValue(old);
  siblings.mockResolvedValue([
    { ...current, ownerReferences: [{ ...deployment, uid: "new" }] },
  ]);
  await notice([owner]);
  expect(await screen.findByText(/This object was replaced/)).toBeVisible();
  expect(screen.queryByText("web-current")).toBeNull();
});

/** A response without an identifier does not establish that the previous ReplicaSet is gone. */
it("keeps a missing ReplicaSet UID distinct from a replacement", async () => {
  siblings.mockClear().mockResolvedValue([current]);
  child.mockResolvedValue({ ...old, uid: "" });
  await notice([owner]);
  expect(
    await screen.findByText(/ReplicaSet web-old .*not read/)
  ).toBeVisible();
  expect(screen.queryByText(/ReplicaSet web-old .*gone/)).toBeNull();
  expect(siblings).not.toHaveBeenCalled();
  child.mockResolvedValue(old);
  fireEvent.click(screen.getByRole("button", { name: "Try the read again" }));
  expect(await screen.findByText(/What runs now comes from/)).toHaveTextContent(
    "web-current"
  );
});
