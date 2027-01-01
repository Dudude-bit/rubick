import { TextSkeleton } from "@/components/ui/skeleton";
import { Unknown } from "@/components/ui/unknown";
import { YamlEditor, YamlEditorAction } from "../-yaml";
import { WithheldCopies } from "../-yaml/WithheldCopies";
import { fetchResourceYaml, useResourceYaml } from "@/hooks/useResourceYaml";
import { Copy } from "lucide-react";
import { useCallback } from "react";

import { DetailAction } from "@/components/object/detail-blocks";
import { useT } from "@/i18n/useT";

export interface YamlTabContentProps {
  /**
   * The pane's accessible name. Deliberately not drawn: the breadcrumb, the
   * page header and the tab strip have each already named this object, and
   * line 2 of the document says its kind. Kept as the label a screen reader
   * gets for the region, which is the one place the name is not a repeat.
   */
  title?: string;
  yaml: string | undefined;
  /**
   * Why the text is not here. A page that reads the manifest by another
   * command says so; one that reads it through `useResourceYaml` need not,
   * the tab asks that read itself while it has nothing to draw.
   */
  error?: unknown;
  onRetry?: () => unknown;
  onCopy: () => void;
  /** What the document is. One line, in the reader's terms, not the API's. */
  note?: string;
  /**
   * What the backend withheld from this text, already worded, where it said:
   * a Helm release's manifest and values. Given, it stands in for the reading
   * of blanked annotations, which is for an object's own YAML.
   */
  withheld?: string[];
  /**
   * The live object behind the text. Without one there is nothing to edit —
   * a rendered Helm manifest is not something the API server will take back —
   * and the edit action is left off rather than shown dead.
   */
  resourceKind?: string;
  resourceName?: string;
  namespace?: string;
}

export function YamlTabContent({
  title,
  yaml,
  error,
  onRetry,
  resourceKind,
  resourceName,
  namespace,
  note,
  withheld,
  onCopy,
}: YamlTabContentProps) {
  const t = useT();
  const own = useResourceYaml(
    resourceKind ?? "",
    yaml == null && error === undefined ? resourceName : undefined,
    namespace,
    "yaml"
  );
  const failure = error ?? (yaml === undefined ? own.error : null);
  const text = failure ? undefined : (yaml ?? own.data);
  const isYamlLoading = text == null;
  const retry = onRetry ?? (() => own.refetch());

  const handleFetchYaml = useCallback(
    (editorId: string | null) => {
      return fetchResourceYaml(
        resourceKind ?? "",
        resourceName ?? "",
        namespace,
        editorId
      );
    },
    [resourceKind, resourceName, namespace]
  );

  return (
    <section aria-label={title} className="flex h-full flex-col">
      {/* A section header without the heading: the actions keep the row and
          the rhythm, and the line the title used to occupy says something
          the reader did not already know. */}
      <div className="flex flex-none items-center gap-2 pb-2">
        <p className="min-w-0 text-caption text-fg-fnt">
          {note ?? t("empty", "yamlNoteDefault")}
        </p>
        <div className="ml-auto flex flex-none items-center gap-1">
          {!failure && resourceKind && resourceName && (
            <YamlEditorAction
              title={t("action", "editResourceTitle", {
                kind: resourceKind,
                name: resourceName,
              })}
              resourceKey={{
                kind: resourceKind,
                name: resourceName,
                namespace: namespace,
              }}
              fetchYaml={handleFetchYaml}
            />
          )}
          <DetailAction
            label={t("action", "copy")}
            icon={Copy}
            onClick={onCopy}
            disabled={isYamlLoading}
          />
        </div>
      </div>
      {withheld ? (
        withheld.map((line, at) => (
          <p
            key={`${at}:${line}`}
            role="note"
            className="flex-none pb-2 text-caption text-fg-mut"
          >
            {line}
          </p>
        ))
      ) : (
        <WithheldCopies yaml={text} />
      )}
      {failure ? (
        <div className="min-h-0 flex-1 overflow-auto border-t border-hair p-4">
          <Unknown
            question={t("empty", "couldNotReadManifest")}
            error={failure}
            onRetry={retry}
          />
        </div>
      ) : isYamlLoading ? (
        <div className="min-h-0 flex-1 overflow-hidden border-t border-hair p-4">
          <TextSkeleton lines={18} />
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-hidden border-t border-hair">
          {/* The editor scrolls itself, so it is handed the box rather than a
              number: a manifest is read against the window it is read in. */}
          <YamlEditor value={text} readOnly height="100%" />
        </div>
      )}
    </section>
  );
}
