import { Fragment, type Ref, useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeftRight,
  ChevronRight,
  Copy,
  ExternalLink,
  RefreshCw,
  TriangleAlert,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { OutLink } from "@/components/ui/out-link";
import { CloudProviderMark } from "@/components/ui/provider-mark";
import { Spinner } from "@/components/ui/spinner";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { CloudLoginOffer, CloudLoginTarget } from "@/generated/types";
import {
  LOGIN_CHECK_SECONDS,
  useCloudLoginCheck,
} from "@/hooks/useCloudLoginCheck";
import { useCopyToClipboard } from "@/hooks/useCopyToClipboard";
import { useT } from "@/i18n/useT";
import { queryKeys } from "@/lib/query-keys";
import { cn } from "@/lib/utils";
import { useClusterStore } from "@/stores/clusterStore";

const google = {
  vendor: "gcp",
  name: "Google Cloud",
  tint: "border-brand-google/50 bg-brand-google/15 hover:bg-brand-google/25",
  action: "loginGoogle",
  field: "loginAccount",
  site: "Google Cloud",
  docs: "https://docs.cloud.google.com/sdk/gcloud/reference/auth/login",
} as const;

const providers = {
  google,
  googleAdc: {
    ...google,
    name: "Google Cloud ADC",
    action: "loginGoogleAdc",
    docs: "https://docs.cloud.google.com/sdk/gcloud/reference/auth/application-default/login",
  },
  awsSso: {
    vendor: "aws",
    name: "AWS SSO",
    tint: "border-brand-aws/50 bg-brand-aws/15 hover:bg-brand-aws/25",
    action: "loginAws",
    field: "loginProfile",
    site: "AWS",
    docs: "https://docs.aws.amazon.com/cli/latest/reference/sso/login.html",
  },
  azure: {
    vendor: "azure",
    name: "Microsoft Azure",
    tint: "border-brand-azure/50 bg-brand-azure/15 hover:bg-brand-azure/25",
    action: "loginAzure",
    field: "loginTenant",
    site: "Azure",
    docs: "https://learn.microsoft.com/en-us/cli/azure/authenticate-azure-cli-interactively",
  },
} as const;

export function LoginProvider({ login }: { login: CloudLoginTarget }) {
  const provider = providers[login.provider];
  return (
    <span className="inline-flex items-center gap-1.5 font-medium text-fg">
      <CloudProviderMark vendor={provider.vendor} className="size-4" />
      {provider.name}
    </span>
  );
}

function longestProfile(profiles: CloudLoginOffer["awsProfiles"]) {
  return profiles.reduce((longest, profile) =>
    profile.name.length > longest.name.length ? profile : longest
  );
}

export function LoginFields({
  login,
  switchAccount,
  profiles,
  selectProfile,
  profileRef,
  remembered,
}: {
  login: CloudLoginTarget;
  switchAccount?: () => void;
  profiles?: CloudLoginOffer["awsProfiles"];
  selectProfile?: (name: string) => void;
  profileRef?: Ref<HTMLButtonElement>;
  remembered?: boolean;
}) {
  const t = useT();
  const provider = providers[login.provider];
  const azure = login.provider === "azure";
  const browser = (login.provider === "google" || azure) && !login.identity;
  if (login.provider === "awsSso") {
    const label = t("cluster", remembered ? "loginLastAws" : "loginAwsProfile");
    const selectable = profiles && profiles.length > 0 && selectProfile;
    return (
      <dl className="@container flex w-full min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs">
        <dt className={cn("text-fg-mut", selectable && "w-full @[24rem]:w-40")}>
          {label}
        </dt>
        <dd className="min-w-0 flex-1 wrap-anywhere font-mono text-fg select-text">
          {selectable ? (
            <Select value={login.identity ?? ""} onValueChange={selectProfile}>
              <SelectTrigger
                ref={profileRef}
                data-autofocus={profileRef ? "" : undefined}
                aria-label={label}
                title={login.identity ?? undefined}
                className="h-auto min-h-7 py-1 text-left text-fg [&>span]:line-clamp-none [&>span]:min-w-0 [&>span]:wrap-anywhere"
              >
                <span
                  data-widest={longestProfile(profiles).name}
                  className="grid! flex-1 items-center after:invisible after:col-start-1 after:row-start-1 after:content-[attr(data-widest)] [&>span]:col-start-1 [&>span]:row-start-1"
                >
                  <SelectValue placeholder={t("cluster", "loginPickAws")} />
                </span>
              </SelectTrigger>
              <SelectContent className="max-w-[calc(100vw-2rem)]">
                {profiles.map(({ name }) => (
                  <SelectItem
                    key={name}
                    value={name}
                    className="wrap-anywhere font-mono"
                  >
                    {name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : (
            login.identity
          )}
        </dd>
      </dl>
    );
  }
  const fields = [
    [provider.field, browser || switchAccount ? null : login.identity],
    ["loginProfile", login.configuration],
    ["loginProject", login.project],
  ] as const;
  if (!browser && !switchAccount && !fields.some(([, value]) => value))
    return null;
  return (
    <dl className="flex w-full flex-wrap gap-x-4 gap-y-1 text-xs">
      {(browser || switchAccount) && (
        <div
          className={cn(
            "w-full gap-x-1.5",
            azure && switchAccount
              ? "grid grid-cols-[minmax(0,1fr)_auto] items-center"
              : "flex flex-wrap items-baseline"
          )}
        >
          <dt className="text-fg-mut">
            {t(
              "cluster",
              browser ? provider.field : azure ? "loginLastTenant" : "loginLast"
            )}
          </dt>
          <dd
            className={
              azure && switchAccount
                ? "contents"
                : "flex min-w-0 flex-auto flex-wrap items-baseline justify-between gap-x-2"
            }
          >
            <span
              aria-live="polite"
              className={cn(
                "min-w-0 text-fg",
                !browser && "wrap-anywhere font-mono select-text",
                azure && switchAccount && "col-span-2 row-start-2"
              )}
            >
              {browser
                ? t("cluster", azure ? "loginAnyTenant" : "loginChoose")
                : login.identity}
            </span>
            {switchAccount && (
              <Button
                size="sm"
                variant="link"
                className="-mx-2 ml-auto gap-1.5"
                onClick={switchAccount}
              >
                <ArrowLeftRight aria-hidden className="size-3.5" />
                {t(
                  "cluster",
                  azure
                    ? browser
                      ? "loginUseLastTenant"
                      : "loginUseAnotherTenant"
                    : browser
                      ? "loginUseLast"
                      : "loginUseAnother"
                )}
              </Button>
            )}
          </dd>
        </div>
      )}
      {fields.map(
        ([name, value]) =>
          value && (
            <div
              key={name}
              className="flex min-w-0 flex-wrap items-baseline gap-x-1.5"
            >
              <dt className="text-fg-mut">{t("cluster", name)}</dt>
              <dd className="min-w-0 wrap-anywhere font-mono text-fg select-text">
                {value}
              </dd>
            </div>
          )
      )}
    </dl>
  );
}

export function LoginCheck({
  check,
  hint,
}: {
  check: ReturnType<typeof useCloudLoginCheck>;
  hint?: string;
}) {
  const t = useT();
  const messages = {
    watching: "loginWatching",
    waiting: "loginWaiting",
    ready: "loginVerified",
    existing: "loginExisting",
    stopped: "loginStopped",
    unavailable: "loginUnavailable",
    timedOut: "loginCheckTimeout",
    unknown: "loginCheckUnknown",
    changed: "loginChanged",
  } as const;
  return (
    <div className="flex min-h-[2lh] w-full flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs max-[28rem]:min-h-[4lh]">
      <p
        className="min-w-0 flex-[1_1_12rem] wrap-anywhere text-fg-mut"
        role="status"
      >
        {check.status === "idle"
          ? hint
          : t("cluster", messages[check.status], {
              seconds: LOGIN_CHECK_SECONDS,
            })}
      </p>
      <Button
        size="sm"
        variant="outline"
        className="shrink-0 gap-1.5"
        aria-busy={check.checking}
        disabled={check.checking || check.status === "ready"}
        onClick={check.checkNow}
      >
        <RefreshCw
          aria-hidden
          className={cn(
            "size-3.5",
            check.checking && "motion-safe:animate-spin"
          )}
        />
        {t("cluster", "loginCheck")}
      </Button>
    </div>
  );
}

export function CloudLogin({
  context,
  login,
  retry,
  onStart,
  buttonRef,
}: {
  context: string;
  login: CloudLoginOffer | null | undefined;
  retry?: () => unknown;
  onStart?: () => void;
  buttonRef?: Ref<HTMLButtonElement>;
}) {
  const t = useT();
  const copy = useCopyToClipboard();
  const client = useQueryClient();
  const connect = useClusterStore((s) => s.connect);
  const [choosingFor, setChoosingFor] = useState<string | null>(null);
  const [aws, setAws] = useState<{ binding: string; name: string } | null>(
    null
  );
  const profile =
    aws && aws.binding === login?.target.binding
      ? login.awsProfiles.find(({ name }) => name === aws.name)
      : undefined;
  const otherCommand =
    choosingFor === login?.target.binding ? login.chooseAccountCommand : null;
  const target = useMemo(
    () =>
      login && (profile || otherCommand)
        ? { ...login.target, identity: profile?.name ?? null }
        : login?.target,
    [login, profile, otherCommand]
  );
  const check = useCloudLoginCheck(context, target, false, onStart);
  useEffect(() => {
    if (check.status === "changed")
      void client.resetQueries({
        queryKey: queryKeys.cloudLoginTarget(context),
      });
  }, [check.status, client, context]);
  // Keep the controls below the form in place while the CLI lists its
  // profiles. The sign-in and copy actions stack in narrow windows.
  const panel =
    "flex min-h-62 w-full min-w-0 flex-col items-start gap-3 text-xs min-[28rem]:min-h-50 min-[30rem]:min-h-40";
  if (retry) {
    return (
      <div className="flex w-full min-w-0 flex-wrap items-center gap-2 text-xs">
        <p
          role="status"
          className="flex min-w-0 items-start gap-1.5 wrap-anywhere text-fg"
        >
          <TriangleAlert
            className="mt-0.5 size-3.5 flex-none text-warn"
            aria-hidden
          />
          {t("cluster", "loginReadFailed")}
        </p>
        <Button
          ref={buttonRef}
          data-autofocus={buttonRef ? "" : undefined}
          size="sm"
          variant="outline"
          className="h-auto min-h-6 gap-1.5 whitespace-normal text-left"
          onClick={() => void retry()}
        >
          <RefreshCw className="size-3.5 flex-none" aria-hidden />
          {t("cluster", "loginReadAgain")}
        </Button>
      </div>
    );
  }
  if (!login || !target) {
    return (
      <div className={panel}>
        <p className="m-auto flex items-center gap-2 text-fg-mut" role="status">
          <Spinner size="sm" />
          {t("cluster", "loginChecking")}
        </p>
      </div>
    );
  }
  const command = profile?.command ?? otherCommand ?? login.command;
  const provider = providers[target.provider];
  const needsProfile = target.provider === "awsSso" && !target.identity;
  const fields = (
    <LoginFields
      login={target}
      profiles={login.awsProfiles}
      profileRef={needsProfile ? buttonRef : undefined}
      remembered={login.remembered && target.identity === login.target.identity}
      selectProfile={(name) => setAws({ binding: target.binding, name })}
      switchAccount={
        login.chooseAccountCommand
          ? () => setChoosingFor(otherCommand ? null : target.binding)
          : undefined
      }
    />
  );
  if (needsProfile) {
    return (
      <div className={panel}>
        {login.awsProfiles.length ? (
          fields
        ) : (
          <p role="status">{t("cluster", "loginNoAws")}</p>
        )}
        <OutLink
          site={provider.site}
          href={provider.docs}
          className="text-info underline"
        >
          {t("cluster", "loginSetup")}
        </OutLink>
        <Button
          ref={login.awsProfiles.length ? undefined : buttonRef}
          size="sm"
          variant="outline"
          onClick={() =>
            void client.resetQueries({
              queryKey: queryKeys.cloudLoginTarget(context),
            })
          }
        >
          {t("cluster", "loginReadAgain")}
        </Button>
      </div>
    );
  }
  return (
    <div className={panel}>
      {fields}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          ref={buttonRef}
          data-autofocus={buttonRef ? "" : undefined}
          variant="outline"
          className={cn("gap-1.5 text-fg", provider.tint)}
          onClick={() => {
            void connect(context, { login: target });
            onStart?.();
          }}
        >
          <CloudProviderMark vendor={provider.vendor} className="size-4" />
          {t("cluster", provider.action)}
          <ExternalLink aria-hidden className="size-3" />
        </Button>
        <Button
          variant="outline"
          className="gap-1.5"
          onClick={() =>
            void copy(command, t("cluster", "loginCopied"), check.watch)
          }
        >
          <Copy className="size-3.5" aria-hidden />
          {t("cluster", "loginCopy")}
        </Button>
      </div>
      <LoginCheck
        check={check}
        hint={t(
          "cluster",
          target.provider === "google" && !target.identity
            ? "loginRemember"
            : target.provider === "azure" && !target.identity
              ? "loginRememberTenant"
              : target.provider === "awsSso" && login.awsProfiles.length > 1
                ? "loginRememberAws"
                : "loginWillOpen"
        )}
      />
      <div className="@container relative w-full min-w-0 text-caption">
        <details className="group min-w-0">
          <summary className="flex w-fit cursor-pointer list-none items-center gap-1 text-fg-mid hover:text-fg">
            <ChevronRight className="size-3 group-open:rotate-90" aria-hidden />
            {t("cluster", "loginCommand")}
          </summary>
          <code
            className={cn(
              "mt-1.5 grid whitespace-pre-wrap wrap-anywhere rounded border border-hair bg-canvas px-2 py-1.5 leading-relaxed text-fg select-all",
              login.chooseAccountCommand && "box-content min-h-[2lh]",
              login.chooseAccountCommand &&
                target.provider === "google" &&
                "max-[28rem]:min-h-[3lh]"
            )}
          >
            <span className="col-start-1 row-start-1 min-w-0">
              <LoginCommand command={command} identity={target.identity} />
            </span>
            {login.awsProfiles.length > 1 && (
              <span
                aria-hidden
                className="invisible col-start-1 row-start-1 min-w-0 select-none"
              >
                <LoginCommand
                  command={longestProfile(login.awsProfiles).command}
                  identity={null}
                />
              </span>
            )}
          </code>
        </details>
        <OutLink
          site={provider.site}
          href={provider.docs}
          className="mt-1 text-fg-mid underline decoration-dotted underline-offset-2 hover:text-fg @[20rem]:absolute @[20rem]:right-0 @[20rem]:top-0 @[20rem]:mt-0"
        >
          {t("cluster", "loginSetup")}
        </OutLink>
      </div>
    </div>
  );
}

function LoginCommand({
  command,
  identity,
}: Pick<CloudLoginOffer, "command"> & Pick<CloudLoginTarget, "identity">) {
  return command.split(" ").map((word, i) => {
    const equals = word.startsWith("--") ? word.indexOf("=") : -1;
    const flag = equals < 0 ? word : word.slice(0, equals);
    const value = equals < 0 ? undefined : word.slice(equals + 1);
    return (
      <Fragment key={i}>
        {i > 0 && " "}
        <span className="inline-block max-w-full">
          {flag.startsWith("--") ? (
            <span className="text-info">{flag}</span>
          ) : (
            <span className={word === identity ? "text-syn-scalar" : undefined}>
              {word}
            </span>
          )}
          {value !== undefined && (
            <>
              =<span className="text-syn-scalar">{value}</span>
            </>
          )}
        </span>
      </Fragment>
    );
  });
}
