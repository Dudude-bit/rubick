import { translate } from "@/i18n";
import type { T } from "@/i18n/useT";
import { describe, expect, it } from "vite-plus/test";

/** The English catalogue — what these expectations are written in. */
const t: T = (section, key, values) => translate("en", section, key, values);

import type { Delivery, DeliverySource } from "@/integrations";
import { RESOURCE_REGISTRY } from "./resource-registry";
import {
  apiGroupOf,
  deliveryApplyIntercept,
  deliveryCell,
  deliveryIntercept,
  deliveryLine,
  deliveryMarks,
  deliveryOf,
  deliveryScopeOf,
  matchesDeliveryFilter,
} from "./delivery";

function source(over: Partial<DeliverySource> = {}): DeliverySource {
  return {
    vendor: "Argo CD",
    vendorId: "argocd",
    owner: {
      kind: "Application",
      name: "shop",
      namespace: "argocd",
      to: {
        to: "/c/$cluster/$resource/$namespace/$name",
        params: {
          cluster: "prod",
          resource: "applications.argoproj.io",
          namespace: "argocd",
          name: "shop",
        },
      },
    },
    revision: "a3f21c9d4e5b6a7c8d9e0f1a2b3c4d5e6f7a8b9c",
    repoUrl: "https://github.com/acme/infra",
    path: "manifests/shop",
    drift: "kept",
    sync: "synced",
    lastAppliedAt: null,
    warning: null,
    note: { key: "argoNoAutoSync" },
    ...over,
  };
}

const delivered = (over: Partial<DeliverySource> = {}): Delivery => ({
  state: "delivered",
  source: source(over),
});

const claimed = (over: Partial<Extract<Delivery, { state: "claimed" }>> = {}) =>
  ({
    state: "claimed",
    vendor: "Argo CD",
    vendorId: "argocd",
    claim: "shop",
    ownerKind: "Application",
    owner: {
      kind: "Application",
      name: "shop",
      namespace: "argocd",
      to: {
        to: "/c/$cluster/$resource/$namespace/$name",
        params: {
          cluster: "prod",
          resource: "applications.argoproj.io",
          namespace: "argocd",
          name: "shop",
        },
      },
    },
    ...over,
  }) as Delivery;

describe("the Overview line is earned, never granted", () => {
  /**
   * The load-bearing test of the whole feature, and the one that fails if the
   * line ever becomes "this object is managed".
   *
   * On a cluster Argo runs, *everything* is delivered. A line that appeared
   * for a healthy, in-sync object whose delivery will not fight you would
   * therefore be on every detail page in the app — the same mistake as a
   * "managed" badge on every row, one storey up and costing more pixels. The
   * header mark already answers "where does this come from"; there is nothing
   * left for a banner to add.
   */
  it("says nothing about a delivered, in-sync object whose edits would stick", () => {
    expect(
      deliveryLine([delivered({ drift: "kept", sync: "synced" })], t)
    ).toBe(null);
  });

  it("says nothing at all when nothing claims the object", () => {
    expect(deliveryLine([], t)).toBe(null);
  });

  it("warns, in the vendor's own words, when an edit will be put back", () => {
    const line = deliveryLine(
      [delivered({ drift: "reverted", note: { key: "argoSelfHeals" } })],
      t
    );
    expect(line?.tone).toBe("info");
    expect(line?.detail).toContain("Argo self-heals this Application");
  });

  it("says how long ago it was last applied when live has drifted", () => {
    const line = deliveryLine(
      [
        delivered({
          sync: "drifted",
          lastAppliedAt: new Date(Date.now() - 2 * 86_400_000).toISOString(),
        }),
      ],
      t
    );
    expect(line?.tone).toBe("warn");
    expect(line?.title).toContain("Live differs from git");
    expect(line?.title).toContain("2d");
  });

  it("separates a stopped reconciler from an edit that simply stands", () => {
    const line = deliveryLine(
      [
        delivered({
          drift: "unmanaged",
          note: { key: "fluxKustSuspended", values: { name: "apps" } },
        }),
      ],
      t
    );
    expect(line?.tone).toBe("warn");
    expect(line?.title).toContain("Nothing is applying this");
  });

  /**
   * Two controllers that both really apply an object are undoing each other,
   * and no edit made here settles it. This is the only case a first-provider
   * capability lookup could never have found.
   */
  it("names both when two controllers deliver the same object", () => {
    const line = deliveryLine(
      [
        delivered(),
        delivered({ vendor: "Flux", vendorId: "flux", sync: null }),
      ],
      t
    );
    expect(line?.tone).toBe("warn");
    expect(line?.title).toContain("Argo CD and Flux");
    expect(line?.detail).toContain("undoes");
  });
});

describe("a label is a claim, and an unconfirmed claim is never delivery", () => {
  /**
   * The second load-bearing test. An object wearing a delivery label whose
   * owner does not list it is stale bookkeeping — a pruned Kustomization, a
   * deleted Application, a label committed into the manifest by hand. The app
   * must say what the object claims and that nothing honours it. It must
   * never state a revision, a repository or a revert behaviour for it,
   * because nothing is enforcing any of them.
   */
  it("says the owner does not list it, rather than asserting delivery", () => {
    const line = deliveryLine([claimed()], t);
    expect(line?.tone).toBe("warn");
    expect(line?.title).toBe(
      "Labelled as delivered by shop, which does not list it"
    );
    expect(line?.detail).not.toContain("reverted");
  });

  it("says so differently when no such owner exists at all", () => {
    const line = deliveryLine([claimed({ owner: null })], t);
    expect(line?.title).toBe(
      "Labelled as delivered by shop, and no Application by that name exists"
    );
  });

  it("marks an unconfirmed claim as unconfirmed, not as provenance", () => {
    const [mark] = deliveryMarks([claimed()], t);
    expect(mark.text).toBe("Argo CD · shop · unconfirmed");
    expect(mark.tone).toBe("warn");
  });

  it("never offers to warn about an edit an unconfirmed claim cannot undo", () => {
    expect(deliveryIntercept([claimed()], "Scale", t)).toBe(null);
  });

  it("keeps it out of the column's quiet case", () => {
    expect(deliveryCell([claimed()], t)).toEqual({
      text: "labelled, not listed",
      tone: "warn",
    });
  });
});

describe("an object a controller makes", () => {
  const replicaSet = {
    name: "api-794978b95b",
    namespace: "lab",
    labels: { app: "api" },
    annotations: {
      "argocd.argoproj.io/tracking-id": "shop:apps/Deployment:lab/api",
    },
    ownerReferences: [
      {
        api_version: "apps/v1",
        kind: "Deployment",
        name: "api",
        uid: "u",
        controller: true,
      },
    ],
  };
  const through = { kind: "Deployment", name: "api" };

  /** A ReplicaSet asked as itself is in no inventory. Fails if it is not asked about as the Deployment that makes it. */
  it("is asked about as the controller that makes it", () => {
    expect(deliveryOf("apps", "ReplicaSet", replicaSet)).toEqual({
      group: "apps",
      kind: "Deployment",
      name: "api",
      namespace: "lab",
      labels: replicaSet.labels,
      annotations: replicaSet.annotations,
      through,
    });
  });

  /**
   * RS api-794978b95b said "nothing will put it back if it is deleted" while
   * its Deployment would. Fails if an inherited label nothing confirms earns
   * a line, or a line about a delivered one does not name what remakes it.
   */
  it("never says nothing puts it back, and names the controller that does", () => {
    expect(deliveryLine([{ ...claimed(), through }], t)).toBe(null);
    expect(deliveryApplyIntercept([{ ...claimed(), through }], t)).toBe(null);
    const line = deliveryLine(
      [{ ...delivered({ drift: "reverted" }), through }],
      t
    );
    expect(line?.detail).toContain(
      "Deployment api makes this object, and makes it again if it is deleted."
    );
    expect(deliveryMarks([{ ...delivered(), through }], t)[0]?.text).toBe(
      "Argo CD · shop · via Deployment api"
    );
  });

  /**
   * The ReplicaSet's notice opened "Argo self-heals this Application", which
   * describes the Deployment. Fails if a notice judged through the owner
   * stops naming the owner in its first sentence, or an object delivered
   * directly loses its own wording.
   */
  it("opens by naming the owner when delivery is judged through it", () => {
    const self = delivered({
      drift: "reverted",
      note: { key: "argoSelfHeals" },
    });
    expect(deliveryLine([{ ...self, through }], t)?.detail).toMatch(
      /^Argo self-heals the Application that delivers Deployment api: /
    );
    expect(deliveryLine([self], t)?.detail).toMatch(
      /^Argo self-heals this Application: /
    );
  });
});

describe("the list column names the controller for the rule and marks the exception", () => {
  /** A blank cell beside a peek that names Argo CD; fails if the cell goes empty again. */
  it("names the controller, faintly, for a delivered, in-sync row", () => {
    expect(deliveryCell([delivered()], t)).toEqual({
      text: "Argo CD",
      tone: "faint",
    });
  });

  it("draws `not delivered` quietly, because it is not a fault", () => {
    expect(deliveryCell([], t)).toEqual({
      text: "not delivered",
      tone: "faint",
    });
  });

  it("marks drift, which is a problem and earns one", () => {
    expect(deliveryCell([delivered({ sync: "drifted" })], t)?.tone).toBe(
      "warn"
    );
  });

  /**
   * Flux corrects silently and records nothing, so `sync: null` can never
   * become a drift mark. A column that guessed here would state a comparison
   * nobody made.
   */
  it("never turns an unreported comparison into a verdict", () => {
    expect(
      deliveryCell(
        [delivered({ vendor: "Flux", vendorId: "flux", sync: null })],
        t
      )
    ).toEqual({ text: "Flux", tone: "faint" });
  });

  it("filters to what nothing delivers, and to what needs attention", () => {
    expect(matchesDeliveryFilter("notDelivered", [])).toBe(true);
    expect(matchesDeliveryFilter("notDelivered", [delivered()])).toBe(false);
    expect(matchesDeliveryFilter("trouble", [delivered()])).toBe(false);
    expect(
      matchesDeliveryFilter("trouble", [delivered({ sync: "drifted" })])
    ).toBe(true);
  });
});

describe("the interception tells rather than blocks", () => {
  it("speaks only where something really re-applies the object", () => {
    expect(deliveryIntercept([delivered({ drift: "kept" })], "Scale", t)).toBe(
      null
    );
    expect(
      deliveryIntercept([delivered({ drift: "unmanaged" })], "Scale", t)
    ).toBe(null);
    expect(deliveryIntercept([], "Scale", t)).toBe(null);
  });

  it("keeps the verb, so the button still does what it says", () => {
    const intercept = deliveryIntercept(
      [delivered({ drift: "reverted" })],
      "Scale",
      t
    );
    expect(intercept?.confirmLabel).toBe("Scale anyway");
    expect(intercept?.title).toContain("Argo CD will undo this");
    expect(intercept?.description).toContain("manifests/shop");
  });
});

describe("applying an edited manifest", () => {
  /**
   * The rule the whole interception is paid for by. An object nothing
   * delivers must reach the API server through exactly the confirmation it
   * always had — a warning that appeared on ordinary saves would be dismissed
   * unread within a day, and the one save it was written for would go with it.
   */
  it("says nothing about an object nothing delivers", () => {
    expect(deliveryApplyIntercept([], t)).toBe(null);
    expect(deliveryApplyIntercept([delivered({ drift: "kept" })], t)).toBe(
      null
    );
    expect(deliveryApplyIntercept([delivered({ drift: "unmanaged" })], t)).toBe(
      null
    );
  });

  it("names who will undo it and where the change belongs", () => {
    const intercept = deliveryApplyIntercept(
      [delivered({ drift: "reverted" })],
      t
    );
    expect(intercept?.confirmLabel).toBe("Apply anyway");
    expect(intercept?.title).toContain("Argo CD will undo this");
    expect(intercept?.description).toContain("manifests/shop");
    expect(intercept?.where?.to?.params).toMatchObject({ name: "shop" });
  });

  /**
   * A stale claim is not a revert, and must never be worded as one: the edit
   * genuinely stands. What it corrects is the label the reader can see in the
   * buffer, which is the app's own evidence for "change it in git" and is
   * wrong here.
   */
  it("corrects an unconfirmed label instead of promising a revert", () => {
    const intercept = deliveryApplyIntercept([claimed()], t);
    expect(intercept?.confirmLabel).toBe("Apply");
    expect(intercept?.description).toContain("does not list it");
    expect(intercept?.description).toContain("stands");
    expect(intercept?.description).not.toContain("will undo");
    // No route: "open what delivers it" would point at an owner that does not.
    expect(intercept?.where).toBe(null);
  });

  it("says so differently when nothing answers to the name at all", () => {
    const intercept = deliveryApplyIntercept([claimed({ owner: null })], t);
    expect(intercept?.description).toContain("no Application by that name");
  });

  /** Neither the action nor either explanation may fall back to English in the Russian editor. */
  it("speaks Russian on Apply for an unlisted object, a missing owner and a confirmed revert", () => {
    const ru: T = (section, key, values) =>
      translate("ru", section, key, values);
    const unlisted = deliveryApplyIntercept([claimed()], ru);
    const missing = deliveryApplyIntercept([claimed({ owner: null })], ru);
    expect(unlisted?.description).toContain("не перечисляет");
    expect(missing?.description).toContain("не найден");
    for (const read of [unlisted, missing]) {
      expect(read?.description).toContain("Argo CD");
      expect(read?.description).toContain("Application");
      expect(read?.description).toContain("shop");
      expect(read?.confirmLabel).toBe("Применить");
    }
    const confirmed = deliveryApplyIntercept(
      [delivered({ drift: "reverted" })],
      ru
    );
    expect(confirmed?.confirmLabel).toContain("Применить");
    expect(confirmed?.title).not.toContain("Apply");
  });

  /** A confirmed delivery outranks a second vendor's stale claim. */
  it("prefers the controller that really applies it over a bare claim", () => {
    const intercept = deliveryApplyIntercept(
      [claimed(), delivered({ drift: "reverted" })],
      t
    );
    expect(intercept?.confirmLabel).toBe("Apply anyway");
  });
});

describe("which lists carry the column", () => {
  /**
   * A Pod comes from its controller and a ReplicaSet from its Deployment.
   * Neither carries a delivery label, so a column would read `not delivered`
   * on every row of every cluster — the section-one trap with the colours
   * swapped.
   */
  it("leaves out the kinds the cluster makes from something else", () => {
    expect(deliveryScopeOf("Pod")).toBe(null);
    expect(deliveryScopeOf("ReplicaSet")).toBe(null);
  });

  it("carries the group, which Flux's inventory id is spelled with", () => {
    expect(deliveryScopeOf("Deployment")).toEqual({
      group: "apps",
      kind: "Deployment",
    });
    expect(deliveryScopeOf("ConfigMap")).toEqual({
      group: "",
      kind: "ConfigMap",
    });
  });
});

/**
 * A kind whose group is missing makes `apiGroupOf` answer `null`, which every
 * caller reads as "no delivery to speak of". The column, the detail block and
 * the peek go quiet together, with nothing failing: seven Gateway kinds sat
 * like that when the groups were a table of their own. They are read from
 * `src/contracts/kinds.json` now, and this holds that reading to the registry's.
 *
 * A group written *wrong* is worse than one missing: Flux's inventory id is
 * `namespace_name_group_kind`, so `"app"` for `"apps"` reports a delivered
 * object as labelled and disowned.
 *
 * No exception list, on purpose. Every kind has a group, so any kind this
 * would have to excuse is one the table should simply name; whether a list
 * *draws* the column is `MADE_BY_THE_CLUSTER`'s separate question, asserted
 * below.
 */
describe("the delivery group against the resource registry", () => {
  it("names every kind in the registry, in the registry's own group", () => {
    const missing: string[] = [];
    const wrong: string[] = [];
    for (const entry of RESOURCE_REGISTRY) {
      const group = apiGroupOf(entry.kind);
      if (group === null) {
        missing.push(entry.kind);
        continue;
      }
      // "apps/v1" -> "apps"; a core kind's "v1" has no slash and no group.
      const fromRegistry = entry.apiVersion.includes("/")
        ? entry.apiVersion.split("/")[0]
        : "";
      if (group !== fromRegistry)
        wrong.push(`${entry.kind}: ${group} ≠ ${fromRegistry}`);
    }
    expect({ missing, wrong }).toEqual({ missing: [], wrong: [] });
  });

  /**
   * The editorial half, stated as a list rather than left to the table's
   * shape: a kind is refused a scope because somebody decided the column
   * would say nothing useful on its list, never because its group was
   * forgotten. Fails if the two questions get confused again.
   *
   * A scope is permission to draw the column, not proof that a page does:
   * `NamespaceList` asks for none today, and a Namespace still carries its
   * delivery marks in the peek, which reads the group directly.
   */
  it("refuses a scope only for the kinds the cluster fills", () => {
    for (const kind of ["Pod", "ReplicaSet", "Endpoints", "Event", "Node"])
      expect(deliveryScopeOf(kind)).toBeNull();

    for (const kind of [
      "Deployment",
      "Gateway",
      "HTTPRoute",
      "Namespace",
      "NetworkPolicy",
    ])
      expect(deliveryScopeOf(kind)).not.toBeNull();
  });
});
