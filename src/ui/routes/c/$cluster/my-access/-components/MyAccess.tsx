import { useState } from "react";
import { AlertTriangle, Info, Layers } from "lucide-react";

import { rulesTable, type Rule } from "../../-object/rbac";
import { WordTable } from "../../-object/WordTable";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { SectionHeader } from "@/components/ui/section";
import { TextSkeleton } from "@/components/ui/skeleton";
import { ConnectClusterEmptyState } from "@/components/ui/connect-cluster-empty-state";
import { SegmentedControl } from "@/components/ui/states";
import { Unknown } from "@/components/ui/unknown";
import { StaleRows } from "@/components/ui/stale-rows";
import type { OwnRules } from "@/generated/types";
import { useLiveQuery } from "@/hooks/useLiveQuery";
import { useNamespaceScope } from "@/hooks/useNamespaceScope";
import { parts } from "@/i18n/parts";
import { useT } from "@/i18n/useT";
import { commands } from "@/lib/commands";
import { queryKeys } from "@/lib/query-keys";
import { openNamespacePicker } from "@/lib/read-deadline";
import { useClusterStore } from "@/stores/clusterStore";
import { cannotCopyContext, cliLine, useCliCopy, word } from "@/lib/kubectl";

/**
 * "What can I do here", answered by the cluster for the signed-in user, one
 * namespace at a time: RBAC grants per namespace, so a window on every
 * namespace is asked to pick one rather than answered for an arbitrary one.
 */
export function MyAccess() {
  const t = useT();
  const { cli, shown, copyCommand } = useCliCopy();
  const { scope } = useNamespaceScope();
  const [picked, setPicked] = useState<string | null>(null);
  const namespace =
    picked && scope.includes(picked) ? picked : (scope[0] ?? null);
  const args = `auth can-i --list${namespace ? ` -n ${word(namespace)}` : ""}`;
  const unsupported = cannotCopyContext(cli);

  return (
    <div className="flex min-w-0 max-w-4xl flex-col gap-[18px]">
      <SectionHeader
        title={t("myAccess", "title")}
        actions={
          <Button
            variant="outline"
            size="sm"
            disabled={!namespace || !cli.files || unsupported}
            onClick={() => void copyCommand(cliLine("kubectl", cli, args))}
          >
            {t("action", "copyCommand")}
          </Button>
        }
        description={
          namespace
            ? parts(t("myAccess", "description"), {
                command: (
                  <span className="inline-block max-w-full align-bottom font-mono whitespace-pre-wrap wrap-anywhere">
                    {cliLine("kubectl", shown, args)}
                  </span>
                ),
              })
            : t("action", "copyNeedsNamespace")
        }
      />
      {namespace && shown.pathHidden && (
        <p className="text-caption text-fg-mut">
          {!unsupported
            ? t("action", "cliCopyExample")
            : t("action", "cliExample")}
        </p>
      )}
      {namespace && unsupported && (
        <p className="text-caption text-warn">
          {t("action", "cannotCopyContext")}
        </p>
      )}
      {namespace && cli.why && (
        <p className="text-caption whitespace-pre-wrap wrap-anywhere text-warn">
          {t("audit", "cliFilesUnread", { why: cli.why })}{" "}
          <Button variant="ghost" size="sm" onClick={cli.retry}>
            {t("action", "askAgain")}
          </Button>
        </p>
      )}
      {scope.length > 1 && (
        <SegmentedControl
          label={t("cluster", "namespaces")}
          value={namespace}
          onChange={setPicked}
          mono
          className="flex-wrap"
          segments={scope.map((name) => ({ value: name, label: name }))}
        />
      )}
      {namespace ? (
        <RulesIn namespace={namespace} />
      ) : (
        <Alert variant="info">
          <Layers aria-hidden />
          <div className="flex flex-col items-start gap-2">
            <p>{t("myAccess", "perNamespace")}</p>
            <Button size="sm" variant="outline" onClick={openNamespacePicker}>
              {t("action", "chooseNamespace")}
            </Button>
          </div>
        </Alert>
      )}
    </div>
  );
}

const asRule = (rule: OwnRules["rules"][number]): Rule => ({
  apiGroups: rule.apiGroups,
  resources: rule.resources,
  resourceNames: rule.resourceNames,
  nonResourceURLs: rule.nonResourceUrls,
  verbs: rule.verbs,
});

function RulesIn({ namespace }: { namespace: string }) {
  const t = useT();
  const isConnected = useClusterStore((state) => state.isConnected);
  const review = useLiveQuery({
    queryKey: queryKeys.ownRules(namespace),
    queryFn: () => commands.reviewOwnRules(namespace),
    enabled: isConnected,
    refresh: "steady",
  });

  if (review.error && !review.data)
    return (
      <Unknown
        question={t("myAccess", "couldNotAsk", { namespace })}
        error={review.error}
        onRetry={() => void review.refetch()}
      />
    );
  if (!review.data && review.fetchStatus === "idle") {
    return <ConnectClusterEmptyState resourceLabel={t("nav", "myAccess")} />;
  }
  if (!review.data) return <TextSkeleton lines={6} />;
  const { rules, incomplete, evaluationError } = review.data;
  return (
    <div className="flex flex-col gap-3">
      {review.error && (
        <StaleRows
          label={t("myAccess", "rulesIn", { namespace })}
          object
          since={review.dataUpdatedAt}
          error={review.error}
          onRetry={() => void review.refetch()}
          className=""
        />
      )}
      {(incomplete || evaluationError) && (
        <Alert variant="warn">
          <AlertTriangle aria-hidden />
          <div className="flex flex-col gap-1">
            <p>
              {incomplete
                ? t("myAccess", "incomplete")
                : t("myAccess", "evaluationError")}
            </p>
            {evaluationError && (
              <p className="select-text wrap-break-word font-mono text-caption text-fg-mut">
                {evaluationError}
              </p>
            )}
          </div>
        </Alert>
      )}
      <SectionHeader
        title={t("myAccess", "rulesIn", { namespace })}
        count={incomplete ? undefined : rules.length}
      />
      <WordTable
        table={rulesTable(rules.map(asRule), t)}
        emptyMessage={
          incomplete ? t("myAccess", "noneListed") : t("myAccess", "none")
        }
      />
      <p className="flex items-start gap-1.5 text-caption text-fg-fnt">
        <Info className="mt-px h-3 w-3 flex-none" aria-hidden />
        {t("myAccess", "caveat")}
      </p>
    </div>
  );
}
