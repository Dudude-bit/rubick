import { displayWithheld } from "@/lib/withheld";
import { RotateCcw } from "lucide-react";

import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Table,
  TableActionCell,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { DetailAction } from "@/components/object/detail-blocks";
import type { HelmRelease, HelmRevision } from "@/generated/types";
import { statusRole } from "@/lib/status-role";
import { cn, formatDate } from "@/lib/utils";
import { useT } from "@/i18n/useT";
import { None } from "@/components/ui/none";
import { Unknown } from "@/components/ui/unknown";
import { NotRead } from "./NotRead";

interface HelmHistoryDialogProps {
  release: HelmRelease;
  history: HelmRevision[];
  isLoading: boolean;
  /** The history read's failure. An empty history beside it is not an answer. */
  error: unknown;
  onRetry: () => void;
  helmCliAvailable: boolean;
  onClose: () => void;
  onRollback: (revision: number) => void;
}

export function HelmHistoryDialog({
  release,
  history,
  isLoading,
  error,
  onRetry,
  helmCliAvailable,
  onClose,
  onRollback,
}: HelmHistoryDialogProps) {
  const t = useT();
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[80vh] max-w-3xl overflow-hidden">
        <DialogHeader>
          <DialogTitle>
            {t("action", "history")}
            <span className="ml-2 font-mono text-caption font-normal text-fg-fnt">
              {release.namespace}/{release.name}
            </span>
          </DialogTitle>
        </DialogHeader>
        <div className="max-h-[60vh] overflow-y-auto">
          {error ? (
            <Unknown
              question={t("empty", "helmHistoryUnread")}
              error={error}
              onRetry={onRetry}
            />
          ) : isLoading ? (
            <p className="py-6 text-center text-xs text-fg-fnt">
              {t("empty", "readingHistory")}
            </p>
          ) : history.length === 0 ? (
            <p className="py-6 text-center text-xs text-fg-fnt">
              {t("empty", "noHelmHistory")}
            </p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("columns", "rev")}</TableHead>
                  <TableHead>{t("columns", "status")}</TableHead>
                  <TableHead>Chart</TableHead>
                  <TableHead>{t("columns", "updated")}</TableHead>
                  <TableHead>{t("columns", "description")}</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {history.map((rev) => {
                  const current = rev.revision === release.revision;
                  return (
                    <TableRow
                      key={rev.revision}
                      className={cn(current && "bg-sel")}
                      data-quiet={current || undefined}
                    >
                      <TableCell className="font-mono text-fg">
                        {rev.revision}
                        {current && (
                          <span className="ml-1.5 text-caption text-fg-fnt">
                            {t("empty", "revisionCurrentWord")}
                          </span>
                        )}
                      </TableCell>
                      <TableCell
                        className={cn(
                          "text-caption",
                          statusRole(rev.status) === "err"
                            ? "text-err"
                            : "text-fg-mut"
                        )}
                      >
                        {rev.unreadable ? (
                          <NotRead why={rev.unreadable} />
                        ) : (
                          rev.status
                        )}
                      </TableCell>
                      <TableCell className="font-mono text-fg-mut">
                        {rev.chart}
                      </TableCell>
                      <TableCell className="text-fg-fnt">
                        {formatDate(rev.updated) ?? <None />}
                      </TableCell>
                      <TableCell className="max-w-[200px] truncate text-fg-fnt">
                        {rev.description ? (
                          displayWithheld(rev.description, t)
                        ) : (
                          <None />
                        )}
                      </TableCell>
                      <TableActionCell>
                        {!current && helmCliAvailable && (
                          <DetailAction
                            label={t("action", "rollBack")}
                            icon={RotateCcw}
                            onClick={() => onRollback(rev.revision)}
                          />
                        )}
                      </TableActionCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
