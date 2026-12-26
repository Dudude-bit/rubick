import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { load } from "js-yaml";

const applyManifest = vi.fn();
const patch = vi.fn();
vi.mock("@/lib/commands", () => ({
  commands: {
    applyManifest: (...args: unknown[]) => applyManifest(...args),
    patchCustomResource: (...args: unknown[]) => patch(...args),
  },
}));

import {
  BACKUP_REFUSED,
  actionsFor,
  explain,
  labelOf,
  perform,
  type PgAction,
} from "./actions";
import type { BackupMethod, PgCluster } from "./model";
import { isRefusal, isUnanswered } from "@/lib/error-utils";
import {
  failureOrigin,
  followCommandContext,
  forgetCommandOrigins,
} from "@/lib/command-origin";
import { translate } from "@/i18n";
import type { T } from "@/i18n/useT";

const t: T = (section, key, values) => translate("en", section, key, values);
const OBJECT_STORE: BackupMethod = { method: "barmanObjectStore" };
const SNAPSHOT: BackupMethod = { method: "volumeSnapshot" };
const PLUGIN: BackupMethod = {
  method: "plugin",
  plugin: "barman-cloud.cloudnative-pg.io",
};
const backup = { id: "backup", method: OBJECT_STORE } as PgAction;
const session = { via: "session", context: "dev", id: "original" } as const;
const cluster = { name: "pg", namespace: "shop", uid: "pg-uid" } as PgCluster;
const clusterWith = (...backupMethods: BackupMethod[]) =>
  ({
    name: "pg",
    namespace: "shop",
    instances: [],
    fencedKnown: true,
    backupMethods,
  }) as unknown as PgCluster;
const ALLOWED = { patchClusters: true, createBackups: true };
const backupsOffered = (cluster: PgCluster, allowed = ALLOWED) =>
  actionsFor(cluster, allowed).filter((action) => action.id === "backup");
const answered = (outcome: unknown) => ({
  documents: [{ id: "backup/shop pg", outcome }],
});

describe("taking a backup", () => {
  beforeEach(() => applyManifest.mockReset());

  /** There is no safe fallback to whichever cluster has focus when the request arrives. */
  it("does not submit a Backup without a confirmed session", async () => {
    await expect(perform(backup, cluster, null)).rejects.toThrow(
      BACKUP_REFUSED
    );
    expect(applyManifest).not.toHaveBeenCalled();
  });

  /**
   * The Backup object is created through the manifest apply, which answers
   * per document and resolves even when the cluster said no. Fails if a
   * Backup that was refused, or that nobody answered for, reads as taken.
   */
  it("is done only when the cluster stored the Backup", async () => {
    applyManifest.mockResolvedValue(answered({ says: "applied" }));
    await expect(perform(backup, cluster, session)).resolves.toBeUndefined();

    applyManifest.mockResolvedValue(
      answered({ says: "refused", code: "PERMISSION_DENIED", said: "no" })
    );
    await expect(perform(backup, cluster, session)).rejects.toThrow("no");

    applyManifest.mockResolvedValue(
      answered({ says: "unanswered", said: "did not answer within 60 s" })
    );
    await expect(perform(backup, cluster, session)).rejects.toThrow(
      "did not answer within 60 s"
    );
  });

  /**
   * The page calls a thrown action failed unless the error says nobody
   * answered. Fails if a Backup the cluster may have created reads as a
   * failed one, or a refused one as unanswered.
   */
  it("tells a Backup nobody answered for from one the cluster refused", async () => {
    const thrownFor = (outcome: unknown) => {
      applyManifest.mockResolvedValue(answered(outcome));
      return perform(backup, cluster, session).catch((error: unknown) => error);
    };
    expect(
      isUnanswered(await thrownFor({ says: "unanswered", said: "502" }))
    ).toBe(true);
    expect(
      isUnanswered(
        await thrownFor({ says: "refused", code: "NOT_FOUND", said: "no" })
      )
    ).toBe(false);
  });

  /** A document-level reply resolves the IPC promise and still belongs to the sending tab. */
  it.each(["refused", "unanswered"] as const)(
    "keeps a %s Backup tied to the original cluster, with its code",
    async (says) => {
      let current = "dev";
      followCommandContext(() => current);
      try {
        applyManifest.mockResolvedValue(
          answered({
            says,
            code: "PERMISSION_DENIED",
            said: "admission response",
          })
        );
        const sent = perform(backup, cluster, session).catch(
          (error: unknown) => error
        );
        current = "prod";
        const result = await sent;
        expect(failureOrigin(result)?.context).toBe("dev");
        expect(isUnanswered(result)).toBe(says === "unanswered");
        expect(isRefusal(result)).toBe(says === "refused");
        forgetCommandOrigins();
        expect(failureOrigin(result)).toBeNull();
      } finally {
        followCommandContext(() => null);
      }
    }
  );

  /** With no words from the cluster the caller says it in the reader's language. */
  it("leaves the sentence to the caller when the cluster gave none", async () => {
    applyManifest.mockResolvedValue({ documents: [] });
    await expect(perform(backup, cluster, session)).rejects.toThrow(
      BACKUP_REFUSED
    );
  });
});

describe("the method a Backup is created with", () => {
  beforeEach(() =>
    applyManifest.mockReset().mockResolvedValue(answered({ says: "applied" }))
  );
  const sent = () => applyManifest.mock.calls[0][0] as string;

  /** A Backend that hears the first call late must not have its Backup patched by the second one. */
  it("requests only creation of the named Backup on the approved session", async () => {
    await perform(backup, cluster, session);
    expect(applyManifest.mock.calls[0][2]).toEqual({
      ...session,
      via: "create",
      uid: "pg-uid",
    });
  });

  /** A Backup refers to its parent by name in Kubernetes, so Rubick must also send the UID it saw. */
  it("does not submit a Backup for an unidentified Cluster", async () => {
    await expect(
      perform(backup, { ...cluster, uid: "  " }, session)
    ).rejects.toThrow();
    expect(applyManifest).not.toHaveBeenCalled();
  });

  /** Adding the timestamp to a long Cluster name must not make the Backup impossible to create. */
  it("keeps a long Cluster name intact in the spec and the Backup within one DNS label", async () => {
    const parent = "new-" + "a".repeat(59);
    await perform(
      backup,
      { ...cluster, name: parent },
      session,
      new Date("2026-12-21T12:34:56.789Z")
    );
    expect(load(sent())).toMatchObject({
      metadata: { name: "new-" + "a".repeat(40) + "-20261221t123456789" },
      spec: { cluster: { name: parent } },
    });
  });

  /** A legal DNS label can also be a YAML boolean, null or number. */
  it.each(["true", "null", "123"])(
    "writes string names even for a cluster and namespace named %s",
    async (name) => {
      await perform(backup, { ...cluster, name, namespace: name }, session);
      expect(load(sent())).toMatchObject({
        metadata: { namespace: name },
        spec: { cluster: { name } },
      });
    }
  );

  /**
   * A Backup with no `spec.method` runs as barmanObjectStore, and fails on a
   * cluster that backs up through a plugin or volume snapshots only. Fails
   * if the manifest leaves the method out or sends another than was picked.
   */
  it("is written into the manifest, with the plugin's name where it is one", async () => {
    await perform({ ...backup, method: SNAPSHOT }, cluster, session);
    expect(sent()).toContain("\n  method: volumeSnapshot");
    expect(sent()).not.toContain("pluginConfiguration");

    applyManifest.mockClear();
    await perform({ ...backup, method: PLUGIN }, cluster, session);
    expect(sent()).toContain(
      '\n  method: plugin\n  pluginConfiguration:\n    name: "barman-cloud.cloudnative-pg.io"'
    );
  });

  /** Fails if a Backup is created with no method, leaving CNPG's default to pick one. */
  it("is never left for the operator to default", async () => {
    await expect(
      perform({ id: "backup" } as PgAction, cluster)
    ).rejects.toThrow(/no backup method/);
    expect(applyManifest).not.toHaveBeenCalled();
  });

  /**
   * The spec may configure an object store and snapshots at once, and only
   * the reader knows which they mean. Fails if one is picked for them, or
   * the two buttons cannot be told apart.
   */
  it("is one button per method the cluster's spec configures", () => {
    const offered = backupsOffered(clusterWith(OBJECT_STORE, SNAPSHOT));

    expect(offered.map((action) => action.method)).toEqual([
      OBJECT_STORE,
      SNAPSHOT,
    ]);
    expect(offered.map((action) => labelOf(action, true, t))).toEqual([
      "Backup now (barmanObjectStore)",
      "Backup now (volumeSnapshot)",
    ]);
    expect(labelOf(offered[0], false, t)).toBe("Backup now");
  });

  /**
   * With nothing configured a Backup can only fail. Fails if the button
   * creates one anyway, or hides the refusal that outranks it.
   */
  it("is not offered where the spec configures no backup, and says why", () => {
    const [none] = backupsOffered(clusterWith());
    expect(none.reason).toBe("noBackupMethod");
    expect(none.method).toBeUndefined();

    const [refused] = backupsOffered(clusterWith(), {
      ...ALLOWED,
      createBackups: false,
    });
    expect(refused.reason).toBe("refusedCreateBackup");
    expect(backupsOffered(clusterWith(SNAPSHOT))[0].reason).toBeNull();
  });

  /** Fails if the confirmation does not name the method the click will send. */
  it("is named in the confirmation before the click", () => {
    expect(explain({ ...backup, method: PLUGIN }, t)).toContain(
      "with method plugin barman-cloud.cloudnative-pg.io,"
    );
    expect(explain({ ...backup, method: SNAPSHOT }, t)).not.toContain("{");
    expect(
      explain(
        { id: "reload", explains: "actionReloadExplained" } as PgAction,
        t
      )
    ).toBe(translate("en", "operators", "actionReloadExplained"));
  });
});

describe("writing Cluster annotations", () => {
  beforeEach(() => patch.mockClear());

  /** The object can be recreated under the same name between a click and the PATCH. */
  it.each(["restart", "reload", "hibernate", "wake"] as const)(
    "carries the chosen UID for %s",
    async (id) => {
      await perform({ id } as PgAction, { ...cluster, uid: "uid-1" });
      expect(patch).toHaveBeenCalledWith(
        "clusters.postgresql.cnpg.io",
        "pg",
        "shop",
        expect.objectContaining({
          metadata: { uid: "uid-1", annotations: expect.any(Object) },
        })
      );
      await expect(
        perform({ id } as PgAction, { ...cluster, uid: " " })
      ).rejects.toThrow();
      expect(patch).toHaveBeenCalledTimes(1);
    }
  );

  /** Fencing replaces an entire annotation, including when the reader saw no previous value. */
  it.each(["fence", "unfence"] as const)(
    "guards the UID and resource version for %s",
    async (id) => {
      const target = {
        ...cluster,
        uid: "uid-1",
        resourceVersion: "r17",
        fencedKnown: true,
        fenced: id === "fence" ? [] : ["pg-2"],
      };
      const action = { id, instance: "pg-2" } as PgAction;
      await perform(action, target);
      expect(patch).toHaveBeenCalledWith(
        "clusters.postgresql.cnpg.io",
        "pg",
        "shop",
        {
          metadata: {
            uid: "uid-1",
            resourceVersion: "r17",
            annotations: {
              "cnpg.io/fencedInstances": id === "fence" ? '["pg-2"]' : null,
            },
          },
        }
      );
      await expect(
        perform(action, { ...target, resourceVersion: " " })
      ).rejects.toThrow();
      expect(patch).toHaveBeenCalledTimes(1);
    }
  );
});
