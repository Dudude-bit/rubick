import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { CircleX, ClipboardCopy, RefreshCw } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { useCopyToClipboard } from "@/hooks/useCopyToClipboard";
import { commands } from "@/lib/commands";
import { Unknown } from "@/components/ui/unknown";
import {
  EnvironmentBlocks,
  EnvironmentBlocksReading,
} from "./diagnostics/EnvironmentBlocks";
import { FindingsList } from "./diagnostics/FindingsList";
import { KeptPanel } from "./diagnostics/KeptPanel";
import { PerformancePanel } from "./diagnostics/PerformancePanel";
import { asMarkdown } from "./diagnostics/report";
import { useT } from "@/i18n/useT";
import { cn, formatWhen } from "@/lib/utils";
import { loadPathIdentity, usePrivacyStore } from "@/stores/privacyStore";

/**
 * The page while the machine is read, in the room the read page takes when
 * it finds nothing wrong: the all-clear sentence's lines under the reading
 * one, and the blocks' own rows. Start sat 10 px lower until the read landed.
 */
function Reading() {
  const t = useT();
  return (
    <div data-testid="diagnostics-reading">
      <div className="grid max-w-[72ch]">
        <p
          aria-hidden="true"
          className="invisible col-start-1 row-start-1 text-xs"
        >
          {t("settings", "diagnosticsAllClear")}
        </p>
        <p className="col-start-1 row-start-1 text-xs text-fg-mut">
          {t("settings", "diagnosticsReading")}
        </p>
      </div>
      <EnvironmentBlocksReading />
    </div>
  );
}

/**
 * What the app can see of this machine.
 *
 * Reads redacted by default. The button beside it copies exactly what was
 * read, and a report that carries an employer's internal hostnames into a
 * public issue tracker is the failure this default exists to prevent — the
 * person pasting is thinking about their bug, not about their employer.
 */
export function DiagnosticsSettings() {
  const t = useT();
  const redact = usePrivacyStore((state) => state.hidePaths);
  const unavailable = usePrivacyStore(
    (state) => state.identity === "unavailable"
  );
  const checking = usePrivacyStore((state) => state.checkingIdentity);
  const unsaved = usePrivacyStore((state) => state.preferenceUnsaved);
  const setRedact = usePrivacyStore((state) => state.setHidePaths);
  const copy = useCopyToClipboard("desktop");

  // The other read stays on screen while this one loads, so the sections
  // the reader opened stay open; it is never what Copy hands over. Read on
  // open and on request: on a timer it cost a quarter second every eight,
  // inside the numbers of any recording taken from this page.
  const { data, isPlaceholderData, error, isFetching, dataUpdatedAt, refetch } =
    useQuery({
      queryKey: ["diagnostics", redact],
      queryFn: () => commands.collectDiagnostics(redact),
      placeholderData: redact ? undefined : keepPreviousData,
      refetchOnWindowFocus: false,
    });
  const asked = isPlaceholderData ? undefined : data;

  return (
    <div className="max-w-[76ch] py-2">
      {data ? (
        <>
          <FindingsList findings={data.findings} shell={data.shell} />
          <EnvironmentBlocks diagnostics={data} />
        </>
      ) : error ? (
        <div data-testid="diagnostics-unread">
          <Unknown
            question={t("settings", "diagnosticsUnread")}
            error={error}
            onRetry={() => refetch()}
          />
        </div>
      ) : (
        <Reading />
      )}

      <div className="mt-6 flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-hair pt-4">
        <Button
          variant="outline"
          size="sm"
          className="h-auto min-h-7 max-w-full whitespace-normal py-1"
          disabled={!asked}
          onClick={() => {
            if (!asked) return;
            void copy(asMarkdown(asked), {
              title: t("settings", "diagnosticsCopied"),
            });
          }}
        >
          <ClipboardCopy className="mr-1.5 h-3.5 w-3.5" />
          {t("settings", "copyDiagnostics")}
        </Button>

        <Button
          variant="outline"
          size="sm"
          className="h-auto min-h-7 max-w-full whitespace-normal py-1"
          pending={isFetching}
          onClick={() => void refetch()}
        >
          <RefreshCw className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
          {t("settings", "readDiagnosticsAgain")}
        </Button>

        <label className="flex items-center gap-2 text-xs text-fg-mut">
          <Checkbox
            checked={redact}
            onCheckedChange={(next) => setRedact(next === true)}
            aria-label={t("settings", "redactNamesAndPaths")}
          />
          {t("settings", "redactNamesAndPaths")}
        </label>

        {asked && (
          <span
            className={cn(
              "ml-auto flex items-center gap-1 text-caption tabular-nums",
              error ? "text-err" : "text-fg-fnt"
            )}
          >
            {error && (
              <CircleX className="h-3 w-3 flex-none" aria-hidden="true" />
            )}
            {t(
              "settings",
              error ? "diagnosticsReadAgainFailed" : "diagnosticsReadAt",
              { at: formatWhen(dataUpdatedAt, "clock") }
            )}
          </span>
        )}
      </div>
      <p className="mt-1.5 text-caption text-fg-fnt">
        {t("settings", "redactEverywhere")}
      </p>

      {unsaved && (
        <div
          role="status"
          className="mt-2 flex flex-wrap items-center gap-2 text-xs text-warn"
        >
          <span>{t("settings", "pathProtectionUnsaved")}</span>
          <Button size="sm" variant="outline" onClick={() => setRedact(redact)}>
            {t("action", "retry")}
          </Button>
        </div>
      )}
      {redact && unavailable && (
        <div
          role="status"
          className="mt-2 flex flex-wrap items-center gap-2 text-xs text-warn"
        >
          <span>{t("settings", "pathProtectionUnavailable")}</span>
          <Button
            size="sm"
            variant="outline"
            className="h-auto min-h-7 max-w-full whitespace-normal py-1"
            pending={checking}
            onClick={() => void loadPathIdentity()}
          >
            {t("settings", "retryPathProtection")}
          </Button>
        </div>
      )}

      <PerformancePanel />
      <KeptPanel />
    </div>
  );
}
