import { describe, expect, it } from "vite-plus/test";

import { pageDecision } from "./page-state";

const crdVendor = { id: "traefik", configured: false };
const connectVendor = { id: "prometheus", configured: true };

describe("what /integrations/<slug> answers", () => {
  it("does not exist for a slug no vendor claims", () => {
    expect(pageDecision(undefined, [], undefined)).toBe("unknown");
  });

  it("waits for detection before calling a CRD vendor absent", () => {
    expect(pageDecision(crdVendor, undefined, undefined)).toBe("detecting");
  });

  it("answers a CRD vendor from the detection scan", () => {
    expect(
      pageDecision(crdVendor, [{ id: "traefik", installed: true }], undefined)
    ).toBe("ready");
    expect(
      pageDecision(crdVendor, [{ id: "traefik", installed: false }], undefined)
    ).toBe("absent");
  });

  /**
   * The reported case: a connected Prometheus and a page saying "not
   * installed — its custom resource definitions are not in this API
   * server". The vendor installs no CRDs and the detector has no entry for
   * it, so the CRD scan can never answer; the connection is the answer.
   * Would break if the page gate went back to reading detection alone.
   */
  it("opens a configured vendor's page because its address answered", () => {
    expect(
      pageDecision(connectVendor, [{ id: "traefik", installed: true }], {
        state: "connected",
      })
    ).toBe("ready");
  });

  /**
   * Configured and not answering is still configured: the page is where
   * "unreachable" is said, and bouncing to "not installed" would tell the
   * reader their setup evaporated.
   */
  it("still opens the page when the configured address is not answering", () => {
    expect(pageDecision(connectVendor, [], { state: "unreachable" })).toBe(
      "ready"
    );
  });

  it("says a configured vendor with no address is not connected, not absent", () => {
    expect(pageDecision(connectVendor, [], { state: "notConfigured" })).toBe(
      "notConfigured"
    );
  });

  /**
   * The merged Prometheus: an address answers while the operator's kinds
   * are not in the cluster. Would break if the scan's "not found" were
   * allowed to close a page the connection can fill.
   */
  it("opens a configured vendor's page over a scan that found none of its kinds", () => {
    expect(
      pageDecision(connectVendor, [{ id: "prometheus", installed: false }], {
        state: "connected",
      })
    ).toBe("ready");
  });

  it("calls a scanned-but-absent configured vendor not connected rather than not installed", () => {
    expect(
      pageDecision(connectVendor, [{ id: "prometheus", installed: false }], {
        state: "notConfigured",
      })
    ).toBe("notConfigured");
    expect(
      pageDecision(connectVendor, [{ id: "prometheus", installed: null }], {
        state: "notConfigured",
      })
    ).toBe("cannotTell");
  });

  it("waits while the connection is still being read", () => {
    expect(pageDecision(connectVendor, [], { state: "reading" })).toBe(
      "detecting"
    );
    expect(pageDecision(connectVendor, [], undefined)).toBe("detecting");
  });

  /**
   * A vendor with both a marker CRD and an address: the install answers
   * first, so a cluster running it is never told to go configure a URL.
   */
  it("lets a detected install answer before the connection", () => {
    const hybrid = { id: "argocd", configured: true };
    expect(
      pageDecision(hybrid, [{ id: "argocd", installed: true }], {
        state: "notConfigured",
      })
    ).toBe("ready");
    // Neither way in: the address is the one the reader can still give.
    expect(
      pageDecision(hybrid, [{ id: "argocd", installed: false }], {
        state: "notConfigured",
      })
    ).toBe("notConfigured");
  });
});

/**
 * A refusal to look is not an answer about the cluster. Reporting "X is not
 * installed" off the back of one puts a fact about this account's rights
 * behind a fact about what the cluster runs — which is the claim the whole
 * `boolean | null` change exists to stop the app making.
 */
describe("an extension the cluster would not answer about", () => {
  it("is neither installed nor absent", () => {
    expect(
      pageDecision(
        { id: "cert-manager", configured: false },
        [{ id: "cert-manager", installed: null }],
        undefined
      )
    ).toBe("cannotTell");
  });

  it("still reads as absent when the cluster did answer", () => {
    expect(
      pageDecision(
        { id: "cert-manager", configured: false },
        [{ id: "cert-manager", installed: false }],
        undefined
      )
    ).toBe("absent");
  });

  /** An answer of yes is still an answer, whatever its neighbours said. */
  it("is ready when it answered yes", () => {
    expect(
      pageDecision(
        { id: "cert-manager", configured: false },
        [
          { id: "traefik", installed: null },
          { id: "cert-manager", installed: true },
        ],
        undefined
      )
    ).toBe("ready");
  });
});

/** A failure before the first list used to leave a permanent skeleton at a bookmarked integration. */
it("stops waiting after a rejected scan and leaves a known negative answer distinct", () => {
  expect(pageDecision(crdVendor, undefined, undefined, true)).toBe(
    "cannotTell"
  );
  expect(
    pageDecision(crdVendor, [{ id: "traefik", installed: false }], undefined)
  ).toBe("absent");
  expect(pageDecision(connectVendor, [], { state: "unread" })).toBe(
    "cannotTell"
  );
  expect(
    pageDecision(connectVendor, [{ id: "prometheus", installed: true }], {
      state: "unread",
    })
  ).toBe("ready");
});
