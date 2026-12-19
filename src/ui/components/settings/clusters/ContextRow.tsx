import {
  Circle,
  CircleCheck,
  CircleHelp,
  CircleX,
  type LucideIcon,
} from "lucide-react";

import { useState } from "react";

import type { ContextBindingInfo, ContextInfo } from "@/generated/types";
import { PricesDialog } from "@/components/cost/PricesDialog";
import { formatMoney } from "@/lib/cost";
import { useCostPrices } from "@/stores/costPricesStore";
import { Checkbox } from "@/components/ui/checkbox";
import { CloudProviderMark } from "@/components/ui/provider-mark";
import { clusterColor, clusterNameParts } from "@/lib/cluster-identity";
import { criticalityOf } from "@/lib/critical";
import { useShownPath } from "@/lib/hide-paths";
import { cn } from "@/lib/utils";
import {
  useClusterIdentityStore,
  useClusterMark,
} from "@/stores/clusterIdentityStore";
import { useSettingSearchMatch } from "../settings-search";
import {
  VENDOR_LABEL,
  binaryLabel,
  readContext,
  type ContextStatus,
} from "./context-reading";
import { useT, type T } from "@/i18n/useT";
import { failureLine } from "@/components/cluster/connect-failure";
import { verbatim } from "@/lib/error-utils";
import type { ConnectFailed } from "@/stores/clusterStore";

/**
 * One context, and the three questions every row answers: what is it, how
 * does it prove who you are, and is anything missing.
 *
 * The third is why the screen exists. Today you learn that `kubelogin` is
 * absent by pressing connect and reading an error; the file already knew,
 * and so did PATH.
 *
 * There is no connect button here. The front door and the sidebar own
 * connecting, and a second cluster switcher hidden in Settings is how two
 * of them drift apart.
 */
const CONTEXT_STATUS: Record<ContextStatus, (t: T) => string> = {
  connected: (t) => t("settings", "contextConnected"),
  "not connected": (t) => t("settings", "contextNotConnected"),
  // The picker and the status bar name a failed connect in the same words.
  "connect failed": (t) => t("cluster", "connectFailed"),
  "cannot connect": (t) => t("settings", "contextCannotConnect"),
  "cannot tell": (t) => t("settings", "contextCannotTell"),
};

/**
 * The status wears its own mark in a role colour. The dot and the name are
 * the colour the reader gave the cluster, and a red one beside "not
 * connected" read as a failure before anything had been tried.
 */
const STATUS_MARK: Record<ContextStatus, { icon: LucideIcon; tone: string }> = {
  connected: { icon: CircleCheck, tone: "text-ok" },
  "not connected": { icon: Circle, tone: "text-fg-fnt" },
  "connect failed": { icon: CircleX, tone: "text-err" },
  "cannot connect": { icon: CircleX, tone: "text-err" },
  "cannot tell": { icon: CircleHelp, tone: "text-fg-mut" },
};

export function ContextRow({
  context,
  binding,
  binaries,
  connected,
  failure = null,
  onBind,
  fromFile,
}: {
  context: ContextInfo;
  /** Undefined until read. Null means this context has no binding. */
  binding: ContextBindingInfo | null | undefined;
  binaries: Map<string, string | null>;
  connected: boolean;
  /** The last connect to this context failed, and has not landed since. */
  failure?: ConnectFailed | null;
  onBind: (context: string) => void;
  /**
   * Which file named this context, where more than one is being read.
   *
   * Absent with a single file — every context came from it, and repeating
   * the path on every row is noise. With a work file and a home file it is
   * the one thing the row cannot be worked out from.
   */
  fromFile?: string;
}) {
  const t = useT();
  const reading = readContext(
    context,
    {
      binaries,
      binding: binding ?? undefined,
      connected,
      failed: failure !== null,
    },
    t
  );
  const show = useShownPath();
  const file = fromFile && show(fromFile);
  const visible = useSettingSearchMatch(reading.searchText, file);
  const mark = useClusterMark(context.name);
  const setCritical = useClusterIdentityStore((s) => s.setCritical);
  const criticality = criticalityOf(context.name, mark);
  const colour = clusterColor(context.name, mark.hue);
  const { prefix, label } = clusterNameParts(context.name);

  const status = STATUS_MARK[reading.status];
  const missing = reading.missingBinary;
  const blocked = missing !== null || reading.status === "connect failed";
  // A plugin whose binary is missing has a louder problem than an unset
  // profile, and one problem per row is the budget.
  const unbound =
    !blocked &&
    binding !== undefined &&
    reading.bound === null &&
    reading.needs !== null
      ? reading.vendor
      : null;

  return (
    <div
      role="group"
      aria-label={file ? `${context.name} · ${file}` : context.name}
      className={cn(
        "grid grid-cols-[10px_minmax(0,1fr)] items-start gap-x-3 border-b border-hair py-2.5 sm:grid-cols-[10px_minmax(0,1fr)_auto]",
        !visible && "hidden"
      )}
      hidden={!visible}
    >
      <span
        className="mt-[5px] h-1.5 w-1.5 rounded-full"
        style={{ background: colour }}
        aria-hidden
      />

      <div className="min-w-0">
        <div className="truncate font-mono text-xs">
          {prefix && <span className="text-fg-fnt">{prefix}</span>}
          <span style={{ color: colour }}>{label}</span>
        </div>
        {file && (
          <div className="whitespace-pre-wrap wrap-anywhere font-mono text-caption text-fg-fnt">
            {file}
          </div>
        )}
        {context.server && (
          <div className="truncate font-mono text-caption text-fg-fnt">
            {context.server}
          </div>
        )}
        <div className="mt-1 text-caption text-fg-mut">
          {reading.vendor && (
            <CloudProviderMark
              vendor={reading.vendor}
              className="mr-1 inline size-3.5 align-text-bottom"
            />
          )}
          {reading.how}
          {reading.bound && (
            <button
              type="button"
              onClick={() => onBind(context.name)}
              className="ml-2 rounded-[3px] border border-hair px-1.5 py-px align-[1px] text-micro text-fg-mut transition-colors hover:border-fg-fnt hover:text-fg focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-info"
            >
              {t("settings", "vendorProfile", {
                vendor: VENDOR_LABEL[reading.bound.vendor],
              })}{" "}
              <span className="font-mono">{reading.bound.profile}</span>
            </button>
          )}
        </div>

        {missing && (
          <div className="mt-1 text-caption text-err">
            <span className="font-mono">{binaryLabel(missing)}</span>{" "}
            {t("settings", "binaryNotOnPath")}
          </div>
        )}

        {/* An unbound plugin is not broken, so this is a warning and not a
            failure — but it is the fact somebody debugging a wrong-account
            403 came for, so it is on the row rather than in a Bindings tab. */}
        {unbound && unbound !== "aws" && (
          <div className="mt-1 text-caption text-warn">
            {t("settings", "noProfileBoundPrefix", {
              vendor: VENDOR_LABEL[unbound],
            })}{" "}
            <span className="font-mono">
              {binaryLabel(reading.needs ?? "")}
            </span>
            {t("settings", "noProfileBoundSuffix")}{" "}
            <button
              type="button"
              onClick={() => onBind(context.name)}
              className="text-info hover:underline focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-info"
            >
              {t("settings", "bindOne")}
            </button>
          </div>
        )}
        <label className="mt-1.5 flex cursor-pointer items-start gap-2 text-caption">
          <Checkbox
            checked={criticality.critical}
            onCheckedChange={(checked) =>
              // Unticking clears the mark back to undecided rather than storing
              // an explicit `false` — that residue would suppress the guessed
              // hint on a prod-looking name the reader never meant to overrule.
              setCritical(context.name, checked === true ? true : null)
            }
            className="mt-px"
          />
          <span className="min-w-0">
            <span className={criticality.critical ? "text-err" : "text-fg-mut"}>
              {t("settings", "criticalLabel")}
            </span>
            {criticality.guessed && (
              <span className="ml-1.5 text-warn">
                {t("settings", "criticalGuessed")}
              </span>
            )}
          </span>
        </label>

        <CostPricesLine context={context.name} />

        {unbound === "aws" && (
          <div className="mt-1 text-caption text-fg-fnt">
            {t("settings", "awsNoProfilesPrefix")}{" "}
            <span className="font-mono">aws</span>
            {t("settings", "awsNoProfilesMid")}{" "}
            <span className="font-mono">$AWS_PROFILE</span>
            {t("settings", "awsNoProfilesSuffix")}
          </div>
        )}
      </div>

      <span
        data-testid="context-status"
        title={
          reading.status === "connect failed" && failure
            ? [
                failureLine(
                  t,
                  failure,
                  context.name,
                  context.server,
                  context.exec_command
                ),
                failure.error && verbatim(failure.error),
              ]
                .filter(Boolean)
                .join("\n\n")
            : undefined
        }
        className={cn(
          "col-start-2 flex items-center gap-1 text-caption sm:col-auto sm:whitespace-nowrap",
          status.tone
        )}
      >
        <status.icon className="h-3 w-3 flex-none" aria-hidden />
        {CONTEXT_STATUS[reading.status](t)}
      </span>
    </div>
  );
}

/** The prices the Cost page estimates from, for this cluster, and the way to change them. */
function CostPricesLine({ context }: { context: string }) {
  const t = useT();
  const prices = useCostPrices(context);
  const [open, setOpen] = useState(false);
  const say = (value: number) => formatMoney(value, prices?.currency ?? "");
  return (
    <div className="mt-1 text-caption text-fg-mut">
      {prices
        ? t("cost", "settingsPrices", {
            cpu: say(prices.cpu),
            memory: say(prices.memory),
          })
        : t("cost", "settingsNoPrices")}{" "}
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="text-info hover:underline focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-info"
      >
        {t("cost", prices ? "pricesEdit" : "pricesEnter")}
      </button>
      <PricesDialog context={context} open={open} onOpenChange={setOpen} />
    </div>
  );
}
