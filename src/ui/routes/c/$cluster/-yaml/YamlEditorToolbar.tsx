import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { formatWhen } from "@/lib/utils";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { History, Copy, RotateCcw, AlignLeft, GitCompare } from "lucide-react";
import type { HistoryEntry } from "@/stores/yamlEditorStore";
import { useT } from "@/i18n/useT";

export interface YamlEditorToolbarProps {
  // Which buttons to show
  showFormat?: boolean;
  showCopy?: boolean;
  showReset?: boolean;
  showDiff?: boolean;
  showHistory?: boolean;

  // State
  disabled?: boolean;
  hasChanges?: boolean;
  isDiffMode?: boolean;
  history?: HistoryEntry[];

  // Callbacks
  onFormat?: () => void;
  onCopy?: () => void;
  onReset?: () => void;
  onToggleDiff?: () => void;
  onRestoreHistory?: (timestamp: number, temporary: boolean) => void;
}

export function YamlEditorToolbar({
  showFormat = true,
  showCopy = true,
  showReset = true,
  showDiff = true,
  showHistory = true,
  disabled = false,
  hasChanges = false,
  isDiffMode = false,
  history = [],
  onFormat,
  onCopy,
  onReset,
  onToggleDiff,
  onRestoreHistory,
}: YamlEditorToolbarProps) {
  const t = useT();
  return (
    <div className="flex items-center gap-2">
      {showFormat && (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="outline"
              size="sm"
              onClick={onFormat}
              aria-label={t("action", "formatYaml")}
              disabled={disabled}
            >
              <AlignLeft className="h-4 w-4" />
            </Button>
          </TooltipTrigger>
          <TooltipContent>{t("action", "formatYaml")}</TooltipContent>
        </Tooltip>
      )}

      {showCopy && (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="outline"
              size="sm"
              onClick={onCopy}
              aria-label={t("action", "copyToClipboard")}
              disabled={disabled}
            >
              <Copy className="h-4 w-4" />
            </Button>
          </TooltipTrigger>
          <TooltipContent>{t("action", "copyToClipboard")}</TooltipContent>
        </Tooltip>
      )}

      {showReset && (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="outline"
              size="sm"
              onClick={onReset}
              aria-label={t("action", "resetToOriginal")}
              disabled={disabled || !hasChanges}
            >
              <RotateCcw className="h-4 w-4" />
            </Button>
          </TooltipTrigger>
          <TooltipContent>{t("action", "resetToOriginal")}</TooltipContent>
        </Tooltip>
      )}

      {showDiff && (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant={isDiffMode ? "secondary" : "outline"}
              size="sm"
              onClick={onToggleDiff}
              aria-label={t("action", "toggleDiffView")}
              disabled={disabled}
            >
              <GitCompare className="h-4 w-4" />
            </Button>
          </TooltipTrigger>
          <TooltipContent>{t("action", "toggleDiffView")}</TooltipContent>
        </Tooltip>
      )}

      {showHistory && history.length > 0 && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="sm">
              <History className="mr-2 h-4 w-4" />
              {t("action", "history")}
              <Badge variant="secondary" className="ml-2">
                {history.length}
              </Badge>
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-64">
            <DropdownMenuLabel>
              {t("action", "recentChanges")}
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
            {history.map((entry) => (
              <DropdownMenuItem
                key={`${entry.timestamp}:${entry.temporary}`}
                onClick={() =>
                  onRestoreHistory?.(entry.timestamp, entry.temporary)
                }
              >
                <div className="flex flex-col">
                  <span className="text-xs text-fg-mut">
                    {formatWhen(entry.timestamp)}
                  </span>
                  {entry.label && (
                    <span className="text-xs">
                      {entry.label === "Applied"
                        ? t("action", "historyApplied")
                        : entry.label}
                    </span>
                  )}
                  {entry.temporary && (
                    <span className="text-xs text-warn">
                      {t("action", "historyTemporaryRevision")}
                    </span>
                  )}
                </div>
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
}
