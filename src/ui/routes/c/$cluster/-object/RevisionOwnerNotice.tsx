import { Unknown } from "@/components/ui/unknown";
import type { OwnerIssue } from "@/lib/deployment-revisions";

export function RevisionOwnerNotice({ issue }: { issue: OwnerIssue }) {
  return issue.error === null ? (
    <p role="status" className="text-xs text-fg-mut">
      {issue.label}
    </p>
  ) : (
    <Unknown
      compact
      question={issue.label}
      error={issue.error}
      onRetry={issue.retry}
    />
  );
}
