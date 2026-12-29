import { beforeEach, describe, expect, it } from "vite-plus/test";

import {
  notificationKeyOf,
  usePinnedServiceNotificationsStore,
} from "./pinnedServiceNotificationsStore";

const pin = {
  context: "prod",
  kind: "Deployment",
  namespace: "shop",
  name: "payments",
  pinnedAt: 1,
};

beforeEach(() => {
  usePinnedServiceNotificationsStore.setState({
    all: false,
    overrides: {},
  });
});

describe("pinned service notification settings", () => {
  it("starts disabled and can enable all pinned services", () => {
    const store = usePinnedServiceNotificationsStore.getState();
    expect(store.enabledFor(pin)).toBe(false);
    store.setAll(true);
    expect(usePinnedServiceNotificationsStore.getState().enabledFor(pin)).toBe(
      true
    );
  });

  it("lets one service override the all-pinned setting", () => {
    const store = usePinnedServiceNotificationsStore.getState();
    store.setAll(true);
    store.setOverride(pin, false);
    expect(store.enabledFor(pin)).toBe(false);
    expect(
      usePinnedServiceNotificationsStore.getState().enabledFor({
        ...pin,
        name: "orders",
      })
    ).toBe(true);
  });

  it("returns to the global setting when the service override is cleared", () => {
    const store = usePinnedServiceNotificationsStore.getState();
    store.setOverride(pin, true);
    store.setOverride(pin, null);
    expect(store.enabledFor(pin)).toBe(false);
    expect(notificationKeyOf(pin)).toBe("prod/Deployment/shop/payments");
  });
});
