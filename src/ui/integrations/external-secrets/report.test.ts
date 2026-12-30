import { describe, expect, it } from "vite-plus/test";

import { translate } from "@/i18n";
import type { T } from "@/i18n/useT";

import { reportOf } from "./report";

const t: T = (section, key, values) => translate("en", section, key, values);

describe("External Secrets object report", () => {
  /** A missing target.name still means the ExternalSecret's own name. */
  it("reports the default target and controller reason", () => {
    const sections = reportOf(
      {
        group: "external-secrets.io",
        kind: "ExternalSecret",
        namespace: "shop",
        name: "payments-sync",
        spec: { secretStoreRef: { name: "vault", kind: "SecretStore" } },
        status: {
          conditions: [
            {
              type: "Ready",
              status: "False",
              reason: "SecretSyncedError",
              message: "remote key missing",
            },
          ],
        },
      },
      t
    );
    const rows =
      sections?.[0]?.body.type === "facts" ? sections[0].body.rows : [];
    expect(
      rows.find((row) => row.label === "Target Secret")?.values[0]?.text
    ).toBe("payments-sync");
    expect(
      rows.find((row) => row.label === "Controller reason")?.values[0]?.text
    ).toBe("SecretSyncedError");
    expect(
      rows.find((row) => row.label === "Controller message")?.values[0]?.text
    ).toBe("remote key missing");
  });
});
