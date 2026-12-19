import type { ReactNode } from "react";

import type { ContextBindingInfo, ContextInfo } from "@/generated/types";
import type { en } from "@/i18n/catalogue";
import { T } from "@/i18n/T";
import type { T as Translate } from "@/i18n/useT";
import { useT } from "@/i18n/useT";
import { useShownPath } from "@/lib/hide-paths";
import { entryOf } from "@/lib/named";

/**
 * What a context row is allowed to claim, read from the file and from PATH.
 *
 * Nothing here touches a network: every sentence is a restatement of bytes
 * already on this machine, which is why "cannot connect" is a statement about
 * a missing binary and never about an API server.
 *
 * The rule the module exists for: when the user entry is a shape with no name
 * here, the row says so rather than guessing.
 */

/** A cloud whose credentials this app can pin to a profile. */
export type ProfileVendor = "gcp" | "azure";

/**
 * Which vendor a credential plugin belongs to, by the name it is
 * installed under. `aws` is listed because the row still has something
 * true to say about it, not because a profile can be bound to it.
 */
const VENDOR_BY_BINARY: Record<string, ProfileVendor | "aws"> = {
  "gke-gcloud-auth-plugin": "gcp",
  gcloud: "gcp",
  kubelogin: "azure",
  az: "azure",
  aws: "aws",
  "aws-iam-authenticator": "aws",
  "aws-vault": "aws",
};

export const VENDOR_LABEL: Record<ProfileVendor | "aws", string> = {
  gcp: "GCP",
  azure: "Azure",
  aws: "AWS",
};

/**
 * The binary an exec block will actually run, verbatim.
 *
 * Kept whole rather than reduced to a basename because an absolute path
 * is what PATH lookup has to skip — `/opt/tools/kubelogin` and whatever
 * `kubelogin` resolves to are not the same file.
 */
export function execBinary(execCommand: string | null): string | null {
  return execCommand?.trim().split(/\s+/)[0] || null;
}

/** The name a reader knows the tool by, which is never its directory. */
export function binaryLabel(binary: string): string {
  return binary.slice(
    Math.max(binary.lastIndexOf("/"), binary.lastIndexOf("\\")) + 1
  );
}

export function vendorOf(binary: string | null): ProfileVendor | "aws" | null {
  return binary
    ? (entryOf(VENDOR_BY_BINARY, binaryLabel(binary)) ?? null)
    : null;
}

const MONO = "font-mono text-fg-mid";

/**
 * One catalogue sentence, cut where it is rendered rather than stored in
 * halves.
 *
 * `describeAuth` is a plain function and cannot call the hook, but what it
 * returns is rendered inside the row, and a component put there can. The
 * sentence stays one catalogue string with a placeholder, which is what lets a
 * translator move the monospace word wherever their word order wants it.
 */
// oxlint-disable-next-line react-refresh/only-export-components
function Sentence({
  k,
  token,
  children,
}: {
  k: keyof typeof en.settings;
  token: string;
  children: ReactNode;
}) {
  const t = useT();
  const text = t("settings", k);
  const at = text.indexOf(token);
  if (at < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, at)}
      {children}
      {text.slice(at + token.length)}
    </>
  );
}

// oxlint-disable-next-line react-refresh/only-export-components
function LocalPath({ path }: { path: string }) {
  return <span className={MONO}>{useShownPath()(path)}</span>;
}

// oxlint-disable-next-line react-refresh/only-export-components
function Titled({
  command,
  children,
}: {
  command: string | null;
  children: ReactNode;
}) {
  const show = useShownPath();
  return (
    <span className={MONO} title={command ? show(command) : undefined}>
      {children}
    </span>
  );
}

/**
 * How this context proves who it is, in one sentence.
 *
 * The exec row names the binary rather than the whole command line: an
 * AKS entry carries five flags and a client id, and none of that changes
 * what the reader does next. The full command stays reachable as the
 * element's title, and is indexed for search.
 */
export function describeAuth(context: ContextInfo): ReactNode {
  const auth = context.auth;
  switch (auth.kind) {
    case "exec": {
      const binary = execBinary(context.exec_command);
      return (
        <Sentence k="authRunsPlugin" token="{plugin}">
          <Titled command={context.exec_command}>
            {binary ? (
              binaryLabel(binary)
            ) : (
              <T section="settings" k="aCredentialPlugin" />
            )}
          </Titled>
        </Sentence>
      );
    }
    case "clientCertificate":
      return auth.source ? (
        <Sentence k="authClientCertFrom" token="{source}">
          <LocalPath path={auth.source} />
        </Sentence>
      ) : (
        <T section="settings" k="authClientCertEmbedded" />
      );
    case "token":
      return auth.source ? (
        <Sentence k="authTokenFrom" token="{source}">
          <LocalPath path={auth.source} />
        </Sentence>
      ) : (
        <T section="settings" k="authTokenInFile" />
      );
    case "basic":
      return auth.username ? (
        <Sentence k="authBasicAs" token="{username}">
          <span className={MONO}>{auth.username}</span>
        </Sentence>
      ) : (
        <T section="settings" k="authBasicInFile" />
      );
    case "authProvider":
      return (
        <Sentence k="authProviderNamed" token="{name}">
          <span className={MONO}>{auth.name}</span>
        </Sentence>
      );
    case "unrecognised":
      return <T section="settings" k="authUnrecognised" />;
  }
}

export type ContextStatus =
  | "connected"
  | "not connected"
  | "connect failed"
  | "cannot connect"
  | "cannot tell";

export interface ContextReading {
  how: ReactNode;
  /** The binary that has to exist before this context can be used. */
  needs: string | null;
  /** Set only when PATH says the binary is missing. */
  missingBinary: string | null;
  /** The cloud this context's plugin belongs to, when it belongs to one. */
  vendor: ProfileVendor | "aws" | null;
  /** The profile in force, when one is bound. */
  bound: { vendor: ProfileVendor; profile: string } | null;
  status: ContextStatus;
  /** Everything the row prints, plus what it does not, for settings search. */
  searchText: string;
}

export function readContext(
  context: ContextInfo,
  {
    binaries,
    binding,
    connected,
    failed = false,
  }: {
    /** Binary name to resolved path; `null` means "looked, not found". */
    binaries: Map<string, string | null>;
    binding: ContextBindingInfo | undefined;
    connected: boolean;
    /** The last connect to this context failed and its error still stands. */
    failed?: boolean;
  },
  // Aliased: `T` in this file is the JSX component that renders one line.
  t: Translate
): ContextReading {
  const needs =
    context.auth.kind === "exec" ? execBinary(context.exec_command) : null;
  // Absent from the map means "not looked up yet", which is not the same
  // claim as "not found" — an unfinished lookup must not turn a working
  // row red for the second it takes to answer.
  const missingBinary =
    needs != null && binaries.has(needs) && binaries.get(needs) == null
      ? needs
      : null;
  const vendor = vendorOf(needs);

  const bound =
    binding?.gcpProfile != null
      ? ({ vendor: "gcp", profile: binding.gcpProfile } as const)
      : binding?.azureProfile != null
        ? ({ vendor: "azure", profile: binding.azureProfile } as const)
        : null;

  const status: ContextStatus = connected
    ? "connected"
    : missingBinary
      ? "cannot connect"
      : failed
        ? "connect failed"
        : context.auth.kind === "unrecognised"
          ? "cannot tell"
          : "not connected";

  return {
    how: describeAuth(context),
    needs,
    missingBinary,
    vendor,
    bound,
    status,
    searchText: [
      context.name,
      context.cluster,
      context.server ?? "",
      context.exec_command ?? "",
      context.auth.kind,
      bound ? `${VENDOR_LABEL[bound.vendor]} profile ${bound.profile}` : "",
      missingBinary ? t("settings", "searchMissingWords") : "",
      t("settings", "searchContextWords"),
    ].join(" "),
  };
}
