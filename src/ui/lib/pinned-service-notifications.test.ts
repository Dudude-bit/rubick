import { describe, expect, it } from "vite-plus/test";

import { observePinnedServiceStates } from "./pinned-service-notifications";
import { named } from "@/lib/named";

const KEY = "prod/Deployment/shop/payments";
const previous = (health: "healthy" | "broken") => named({ [KEY]: health });
const current = (health: "healthy" | "broken" | null) =>
  named({ [KEY]: health });

describe("pinned service notification transitions", () => {
  it("does not notify when the first readable state is already broken", () => {
    expect(observePinnedServiceStates(named(), current("broken"))).toEqual({
      states: previous("broken"),
      notify: [],
    });
  });

  it("notifies once when a healthy service becomes broken", () => {
    expect(
      observePinnedServiceStates(previous("healthy"), current("broken"))
    ).toEqual({
      states: previous("broken"),
      notify: ["prod/Deployment/shop/payments"],
    });
  });

  it("keeps the healthy baseline through an unread refresh", () => {
    const afterUnread = observePinnedServiceStates(
      previous("healthy"),
      current(null)
    );
    expect(afterUnread).toEqual({
      states: previous("healthy"),
      notify: [],
    });

    expect(
      observePinnedServiceStates(afterUnread.states, current("broken"))
    ).toEqual({
      states: previous("broken"),
      notify: ["prod/Deployment/shop/payments"],
    });
  });

  it("does not repeat a notification while the service remains broken", () => {
    expect(
      observePinnedServiceStates(previous("broken"), current("broken")).notify
    ).toEqual([]);
  });

  it("notifies again after a broken service recovers and breaks again", () => {
    const recovered = observePinnedServiceStates(
      previous("broken"),
      current("healthy")
    );
    expect(
      observePinnedServiceStates(recovered.states, current("broken")).notify
    ).toEqual(["prod/Deployment/shop/payments"]);
  });
});
