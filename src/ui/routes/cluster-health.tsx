import { Link } from "@tanstack/react-router";
import { createFileRoute } from "@tanstack/react-router";

import { ClusterHealthPanel } from "./-components/ClusterHealthPanel";
import { useOpenCluster } from "@/hooks/useOpenCluster";
import { useClusterStore } from "@/stores/clusterStore";
import { clusterLink } from "@/lib/links";
import { useT } from "@/i18n/useT";

export const Route = createFileRoute("/cluster-health")({
  component: ClusterHealthPage,
});

function ClusterHealthPage() {
  const t = useT();
  const contexts = useClusterStore((state) => state.contexts);
  const current = useClusterStore((state) => state.currentContext);
  const openCluster = useOpenCluster();

  return (
    <div className="h-window overflow-auto bg-canvas text-fg-mid">
      <div className="mx-auto w-full max-w-[640px] px-4 pb-10 pt-[clamp(2rem,12vh,8rem)]">
        {current && (
          <Link
            {...clusterLink(current)}
            className="mb-5 inline-flex rounded-sm text-caption text-fg-mut underline decoration-dotted underline-offset-2 hover:text-fg focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-info"
          >
            {t("action", "back")}
          </Link>
        )}
        <ClusterHealthPanel contexts={contexts} onSelect={openCluster} />
      </div>
    </div>
  );
}
