/**
 * What the app is allowed to say about an object's provenance, and when.
 *
 * On a cluster Argo or Flux runs, everything is managed — so a "managed"
 * badge would sit on ninety-five per cent of rows while the interesting
 * object is the *un*managed one. It does not go on the kind glyph either:
 * that glyph is readable because it means one thing.
 *
 * So the facts are split by loudness, here rather than in four components
 * that could drift apart:
 *
 * - **Where it comes from** is quiet and always — {@link deliveryMarks}.
 * - **What it means for you right now** is loud and only when true —
 *   {@link deliveryLine}, which returns `null` for the ordinary managed,
 *   in-sync object and must, or every page of a GitOps cluster grows a banner.
 * - **At the point of action** — {@link deliveryIntercept}. It tells rather
 *   than blocks: scaling a managed object by hand during an incident is
 *   legitimate, and the app's business is only that nobody does it believing
 *   it will stick.
 * - **In a list** — {@link deliveryCell}: the controller's name, faint, for
 *   the ordinary case, so a blank never has to mean "delivered and fine"
 *   beside a peek that names the controller.
 */

import { sayWords, type Saying } from "@/i18n/say";
import { listWords } from "@/i18n/say";
import type { T } from "@/i18n/useT";

import type { Delivery, DeliveryQuery, DeliverySource } from "@/integrations";
import type { AppLink } from "./links";
import { kindFacts } from "./resource-registry";
import { formatAge } from "./utils";

/**
 * The API group a kind lives in, `""` for the core group, from
 * `src/contracts/kinds.json`.
 *
 * Flux's inventory id is `namespace_name_group_kind`, so a group written
 * wrong would not fail — it would quietly report a delivered object as
 * *labelled and disowned*. `null` for a kind the registry does not know,
 * which every caller reads as "no delivery to speak of". Whether a *list*
 * draws the column is {@link MADE_BY_THE_CLUSTER}'s separate question.
 */
export function apiGroupOf(kind: string): string | null {
  return kindFacts(kind)?.group ?? null;
}

/**
 * One list item or detail object, as the delivery question needs it.
 *
 * The `group` cannot be guessed from the object — it is part of Flux's
 * inventory id and nothing on a `DeploymentInfo` says `apps`. Everything else
 * is on the object already, which is why this is a shape and not a fetch.
 */
export function deliveryOf(
  group: string,
  kind: string,
  object:
    | {
        name: string;
        namespace?: string | null;
        labels?: Record<string, string> | null;
        annotations?: Record<string, string> | null;
        ownerReferences?: readonly ControllerRef[] | null;
      }
    | null
    | undefined
): DeliveryQuery | null {
  if (!object) return null;
  const query = {
    group,
    kind,
    name: object.name,
    namespace: object.namespace ?? null,
    labels: object.labels ?? {},
    annotations: object.annotations ?? {},
  };
  // A ReplicaSet wears its Deployment's tracking label and is in no
  // inventory itself: asked as itself, it read "nothing will put it back".
  const maker = object.ownerReferences?.find((ref) => ref.controller);
  if (!maker) return query;
  const version = maker.apiVersion ?? maker.api_version ?? "";
  const slash = version.indexOf("/");
  return {
    ...query,
    group: slash === -1 ? "" : version.slice(0, slash),
    kind: maker.kind,
    name: maker.name,
    through: { kind: maker.kind, name: maker.name },
  };
}

/** An owner reference as either wire spelling carries it. */
interface ControllerRef {
  kind: string;
  name: string;
  controller?: boolean | null;
  apiVersion?: string;
  api_version?: string;
}

/**
 * The kinds whose *lists* get no Delivery column, because the cluster makes
 * them rather than a person.
 *
 * A Pod comes from its controller and a ReplicaSet from its Deployment;
 * neither carries a delivery label, so the column would read `not delivered`
 * on every row of every cluster — which is the section-one trap with the
 * colours swapped. An Event is written by a component and a Node by the
 * machine joining; nobody commits either to a repository. A Namespace is
 * deliberately not here — those are among the first things a GitOps
 * repository holds.
 *
 * Their *detail* pages still ask, and simply say nothing, because a Pod that
 * somehow is delivered is worth knowing about and costs nothing to check.
 */
const MADE_BY_THE_CLUSTER = new Set([
  "Endpoints",
  "Event",
  "Node",
  "Pod",
  "ReplicaSet",
]);

/** What a list page passes to get the column, or `null` for no column. */
export function deliveryScopeOf(
  kind: string
): { group: string; kind: string } | null {
  const group = apiGroupOf(kind);
  if (group === null || MADE_BY_THE_CLUSTER.has(kind)) return null;
  return { group, kind };
}

/** {@link deliveryOf} for a kind whose group {@link apiGroupOf} knows. */
export function deliveryOfKind(
  kind: string,
  object: Parameters<typeof deliveryOf>[2]
): DeliveryQuery | null {
  const group = apiGroupOf(kind);
  return group === null ? null : deliveryOf(group, kind, object);
}

/** The confirmed sources, in the order the vendors were asked. */
export function delivered(deliveries: Delivery[]): DeliverySource[] {
  return deliveries.flatMap((entry) =>
    entry.state === "delivered" ? [entry.source] : []
  );
}

/** The claims nothing confirmed. */
export function claimedOnly(
  deliveries: Delivery[]
): Array<Extract<Delivery, { state: "claimed" }>> {
  return deliveries.flatMap((entry) =>
    entry.state === "claimed" ? [entry] : []
  );
}

export interface DeliveryMark {
  /** The vendor's registry id, which is how the surface finds its glyph. */
  vendorId: string;
  /** "Argo CD · shop", and " · out of sync" where there is trouble. */
  text: string;
  /** Where the reader goes to change it, or `null` for a claim with no owner. */
  to: AppLink | null;
  tone: "faint" | "warn";
}

/**
 * The header mark: one per vendor that said anything, quiet and always.
 *
 * A claim nothing confirmed still gets a mark, and it is not dressed as
 * provenance — it reads `unconfirmed`, in the warn tone, because an object
 * wearing a delivery label that nothing honours is a fact worth seeing and is
 * not the same fact as being delivered.
 */
export function deliveryMarks(deliveries: Delivery[], t: T): DeliveryMark[] {
  return deliveries.map((entry) => {
    const via =
      entry.through && t("readings", "delThroughMark", { ...entry.through });
    if (entry.state === "claimed") {
      return {
        vendorId: entry.vendorId,
        text: [
          t("readings", "delUnconfirmedMark", {
            vendor: entry.vendor,
            claim: entry.claim,
          }),
          via,
        ]
          .filter((part): part is string => Boolean(part))
          .join(" · "),
        to: entry.owner?.to ?? null,
        tone: "warn" as const,
      };
    }
    const { source } = entry;
    return {
      vendorId: source.vendorId,
      text: [
        source.vendor,
        source.owner.name,
        via,
        source.warning && sayWords(source.warning, t),
      ]
        .filter((part): part is string => Boolean(part))
        .join(" · "),
      to: source.owner.to,
      tone: source.warning ? ("warn" as const) : ("faint" as const),
    };
  });
}

export interface DeliveryLine {
  tone: "info" | "warn";
  title: string;
  detail: string;
  /** Where the manifests are, as the vendor reported it. */
  where: {
    path: string | null;
    revision: string | null;
    repoUrl: string | null;
  } | null;
  /** The owner to open, for the line that has one obvious next step. */
  to: AppLink | null;
}

/**
 * The one earned line above the Overview, or `null`.
 *
 * `null` is the answer for a managed, in-sync object whose delivery is not
 * going to fight you, and that is the majority of a healthy GitOps cluster.
 * The line appears when, and only when, it changes what you would do:
 *
 * - an edit here will be put back (`drift: "reverted"`);
 * - live differs from what was applied (`sync: "drifted"`);
 * - nothing is applying this right now, and will start again when somebody
 *   fixes it (`drift: "unmanaged"`);
 * - the label says delivered and nothing confirms it;
 * - two controllers both deliver it, and are undoing each other.
 */
export function deliveryLine(
  deliveries: Delivery[],
  t: T
): DeliveryLine | null {
  const through = deliveries.find((entry) => entry.through)?.through;
  const line = lineOf(
    through ? wordedThrough(deliveries, through) : deliveries,
    t
  );
  if (!line || !through) return line;
  // A label a controller's object inherited says nothing of the object, and
  // what happens on a delete is that controller's to say.
  if (delivered(deliveries).length === 0) return null;
  return {
    ...line,
    detail: [line.detail, t("readings", "delThroughRemade", { ...through })]
      .filter(Boolean)
      .join(" "),
  };
}

/** A note about the owner's own object, said of the owner that delivers this one's maker. */
const NOTE_THROUGH: Partial<Record<Saying["key"], Saying["key"]>> = {
  argoSelfHeals: "argoSelfHealsThrough",
};

function wordedThrough(
  deliveries: Delivery[],
  through: NonNullable<Delivery["through"]>
): Delivery[] {
  return deliveries.map((entry) => {
    const key = entry.state === "delivered" && entry.source.note?.key;
    const worded = key && NOTE_THROUGH[key];
    return entry.state === "delivered" && worded
      ? {
          ...entry,
          source: {
            ...entry.source,
            note: { key: worded, values: { ...through } },
          },
        }
      : entry;
  });
}

function lineOf(deliveries: Delivery[], t: T): DeliveryLine | null {
  const sources = delivered(deliveries);
  const unconfirmed = claimedOnly(deliveries);

  if (sources.length === 0) {
    const claim = unconfirmed[0];
    if (!claim) return null;
    return {
      tone: "warn",
      title: claim.owner
        ? t("readings", "delLabelledNotListed", { claim: claim.claim })
        : t("readings", "delLabelledNoOwner", {
            claim: claim.claim,
            kind: claim.ownerKind,
          }),
      detail: claim.owner
        ? `The label is a claim anybody can write, and the ${claim.ownerKind} it names does not have this object in its inventory. Nothing is applying it, so an edit here stands, and nothing will put it back if it is deleted.`
        : `Nothing here is applying this object. A ${claim.ownerKind} that was deleted without pruning, or a manifest committed with the label already in it, both leave exactly this.`,
      where: null,
      to: claim.owner?.to ?? null,
    };
  }

  if (sources.length > 1) {
    const names = sources.map(
      (source) => `${source.vendor}'s ${source.owner.name}`
    );
    return {
      tone: "warn",
      title: t("readings", "delTwoDeliver", {
        // The joining word is a word: English puts "and" there, Russian puts
        // "и" with no comma before it.
        vendors: listWords(
          sources.map((source) => source.vendor),
          t
        ),
      }),
      detail: t("readings", "delTwoDeliverDetail", {
        names: listWords(names, t),
      }),
      where: null,
      to: sources[0].owner.to,
    };
  }

  const source = sources[0];
  const where = {
    path: source.path,
    revision: source.revision,
    repoUrl: source.repoUrl,
  };

  if (source.sync === "drifted") {
    const since = source.lastAppliedAt
      ? t("readings", "delSince", {
          name: source.owner.name,
          ago: formatAge(source.lastAppliedAt, t),
        })
      : "";
    return {
      tone: "warn",
      title: t("readings", "delDrifted", { since }),
      detail: t("readings", "delDriftedDetail", {
        vendor: source.vendor,
        note: source.note ? sayWords(source.note, t) : "",
      }).trim(),
      where,
      to: source.owner.to,
    };
  }

  if (source.drift === "unmanaged") {
    return {
      tone: "warn",
      title: t("readings", "delStopped"),
      detail: source.note
        ? sayWords(source.note, t)
        : t("readings", "delStoppedDetail", { name: source.owner.name }),
      where,
      to: source.owner.to,
    };
  }

  if (source.drift === "reverted") {
    return {
      tone: "info",
      title: t("readings", "delFromGit"),
      detail: source.note ? sayWords(source.note, t) : "",
      where,
      to: source.owner.to,
    };
  }

  // Delivered, in sync, and an edit here would be kept. Nothing to say: the
  // header mark already answers "where does this come from", and a banner
  // repeating it would be on every page of the cluster.
  return null;
}

export interface DeliveryCell {
  text: string;
  tone: "faint" | "warn";
}

/**
 * The `Delivery` column. A delivered row says who delivers it, as the peek's
 * mark does; the tone is faint, so a problem still outshouts it.
 *
 * `null` renders nothing at all. `not delivered` is faint rather than a
 * warning: on a cluster where most things are delivered it is worth knowing
 * and it is not a fault — it is how you find the thing somebody applied by
 * hand at three in the morning and never wrote down.
 */
export function deliveryCell(
  deliveries: Delivery[],
  t: T
): DeliveryCell | null {
  if (deliveries.length === 0)
    return { text: t("readings", "delNotDelivered"), tone: "faint" };

  const sources = delivered(deliveries);
  if (sources.length === 0)
    return { text: t("readings", "delLabelledNotListedShort"), tone: "warn" };
  if (sources.length > 1)
    return { text: t("readings", "delTwoControllers"), tone: "warn" };

  const source = sources[0];
  if (source.sync === "drifted") {
    return {
      text: source.lastAppliedAt
        ? t("readings", "delOutOfSyncAge", {
            ago: formatAge(source.lastAppliedAt, t),
          })
        : t("readings", "delOutOfSync"),
      tone: "warn",
    };
  }
  if (source.warning)
    return {
      text: sayWords(source.warning, t),
      tone: "warn",
    };
  return { text: source.vendor, tone: "faint" };
}

/** The list filter's three answers. `all` draws every row. */
export type DeliveryFilter = "all" | "notDelivered" | "trouble";

/** Each answer's word, as a key of the `action` section: the control's and the shared file's. */
export const DELIVERY_FILTER_LABEL = {
  all: "all",
  notDelivered: "notDelivered",
  trouble: "outOfSync",
} as const satisfies Record<DeliveryFilter, string>;

export function matchesDeliveryFilter(
  filter: DeliveryFilter,
  deliveries: Delivery[]
): boolean {
  if (filter === "all") return true;
  if (filter === "notDelivered") return deliveries.length === 0;
  // The filter reads the tone and never the words, so it asks in no
  // language rather than making every caller supply one.
  const noWords: T = () => "";
  const cell = deliveryCell(deliveries, noWords);
  return cell?.tone === "warn";
}

export interface DeliveryIntercept {
  check?: { error: Error | null; retry: () => Promise<unknown> };
  title: string;
  /**
   * Who is doing it, in two words — "Argo CD".
   *
   * Only read where a dialog carries more than one warning: with two, the
   * reader has to be told *what* is undoing the change before being told what
   * happens, or the two paragraphs run together into one long complaint.
   */
  subject: string;
  /**
   * The clause that has to be read, in six words. The dialog it lands in
   * already has a title of its own — "Scale Deployment" — and burying the
   * consequence in the middle of a paragraph is how a warning becomes
   * decoration.
   */
  lead: string;
  /** What will happen to what you are about to do. */
  description: string;
  /** "Scale anyway". */
  confirmLabel: string;
  /** Where the change would actually have to be made. */
  where: {
    path: string | null;
    revision: string | null;
    repoUrl: string | null;
    to: AppLink;
  } | null;
}

/**
 * What to say at the moment somebody presses Scale, Restart, Edit or Delete.
 *
 * `null` where there is nothing to warn about, and that includes every object
 * on a cluster with no delivery controller — the control is left untouched.
 * It never disables anything: the failure this prevents is not the edit, it
 * is the belief that the edit is permanent.
 */
export function deliveryIntercept(
  deliveries: Delivery[],
  verb: string,
  t: T
): DeliveryIntercept | null {
  const sources = delivered(deliveries).filter(
    (source) => source.drift === "reverted"
  );
  if (sources.length === 0) return null;
  const source = sources[0];

  return {
    title: t("readings", "delVendorWillUndo", { verb, vendor: source.vendor }),
    subject: source.vendor,
    lead: t("readings", "delVendorWillUndoDetail", { vendor: source.vendor }),
    description: `${source.note ? sayWords(source.note, t) : ""} ${
      source.path
        ? t("readings", "delEditManifests", { path: source.path })
        : t("readings", "delEditWhatApplies", { name: source.owner.name })
    }`.trim(),
    confirmLabel: t("action", "verbAnyway", { verb }),
    where: {
      path: source.path,
      revision: source.revision,
      repoUrl: source.repoUrl,
      to: source.owner.to,
    },
  };
}

/**
 * What to say at the moment somebody applies an edited manifest.
 *
 * {@link deliveryIntercept} with one case added: a delivery label nothing
 * honours. It changes nothing about what *happens* — the edit stands either
 * way, which is why Scale and Delete stay quiet about it — but the document
 * in front of the reader carries that label a line above the field being
 * edited, and a label is the app's own evidence for "the permanent change
 * belongs in git". So the sentence is a correction, not a warning about a
 * revert that will not come: this stands, and it is not in that repository.
 * Hence the plain "Apply" — "Apply anyway" is the word for overriding a
 * consequence, and there is none to override.
 */
export function deliveryApplyIntercept(
  deliveries: Delivery[],
  t: T
): DeliveryIntercept | null {
  const reverting = deliveryIntercept(deliveries, "Apply", t);
  if (reverting) return reverting;

  const claim = claimedOnly(deliveries)[0];
  if (!claim || claim.through || delivered(deliveries).length > 0) return null;

  const disowned = claim.owner !== null;
  return {
    title: t("readings", "delApplyLabelNotHonoured"),
    subject: claim.vendor,
    lead: t("readings", "delApplyLabelDetail"),
    // The vendor's name is data, so the sentence is built to need no article
    // in front of it — "a Argo CD label" is the shape that comes out otherwise.
    description: disowned
      ? `It carries a delivery label from ${claim.vendor} naming ${claim.claim}, and that ${claim.ownerKind}'s inventory does not list it. So this apply stands and nothing will put it back. But the permanent change does not belong in ${claim.claim}'s repository either, because ${claim.claim} is not applying this.`
      : `It carries a delivery label from ${claim.vendor} naming ${claim.claim}, and no ${claim.ownerKind} by that name exists. So this apply stands and nothing will put it back, and there is no repository behind the label to make the change in.`,
    confirmLabel: "Apply",
    // No link, deliberately. "Open what delivers it" would send the reader to
    // an owner that does not deliver this, which is the misunderstanding the
    // paragraph exists to correct; the header mark beside the title still
    // routes there for anyone who wants to see the disowning for themselves.
    where: null,
  };
}
