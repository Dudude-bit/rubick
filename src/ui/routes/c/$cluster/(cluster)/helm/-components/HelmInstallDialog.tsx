import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { HelmChartSearchResult } from "@/generated/types";
import { useCriticalGate } from "@/hooks/useCriticalGate";
import { useT } from "@/i18n/useT";
import { useWithheldDocumentWarning } from "../../../-object/useWithheldReader";

export interface HelmInstallDialogProps {
  /** Chart to install */
  chart: HelmChartSearchResult | null;
  /** Close the dialog */
  onClose: () => void;
  /** Available namespaces */
  namespaces: string[];
  /** Release name */
  releaseName: string;
  onReleaseNameChange: (name: string) => void;
  /** Namespace */
  namespace: string;
  onNamespaceChange: (ns: string) => void;
  /** Version */
  version: string;
  onVersionChange: (version: string) => void;
  /** Values YAML */
  values: string;
  onValuesChange: (values: string) => void;
  /** Create namespace flag */
  createNamespace: boolean;
  onCreateNamespaceChange: (create: boolean) => void;
  /** Wait for ready flag */
  wait: boolean;
  onWaitChange: (wait: boolean) => void;
  /** Install handler */
  onInstall: () => void;
  /** Whether install is in progress */
  isInstalling: boolean;
}

export function HelmInstallDialog({
  chart,
  onClose,
  namespaces,
  releaseName,
  onReleaseNameChange,
  namespace,
  onNamespaceChange,
  version,
  onVersionChange,
  values,
  onValuesChange,
  createNamespace,
  onCreateNamespaceChange,
  wait,
  onWaitChange,
  onInstall,
  isInstalling,
}: HelmInstallDialogProps) {
  const t = useT();
  // Installing a chart creates a whole release on the cluster, so on a critical
  // one it takes the typed-name gate — as uninstall and rollback already do.
  const gate = useCriticalGate(chart !== null);
  // Values copied off another release's Values tab: helm would store the
  // placeholder as the key. The backend refuses the same text.
  const withheldWarning = useWithheldDocumentWarning(
    values,
    t("action", "helmInstallCarriesWithheld")
  );
  return (
    <Dialog open={chart !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("action", "installChart")}</DialogTitle>
          <DialogDescription>
            {t("action", "installChartHint", { name: chart?.name ?? "" })}
          </DialogDescription>
          {gate.notice}
        </DialogHeader>
        <div className="space-y-4 py-4">
          <div className="space-y-2">
            <Label htmlFor="install-release-name">
              {t("action", "releaseName")}
            </Label>
            <Input
              id="install-release-name"
              value={releaseName}
              onChange={(e) => onReleaseNameChange(e.target.value)}
              placeholder="my-release"
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="install-namespace">
              {t("columns", "namespace")}
            </Label>
            <Select value={namespace} onValueChange={onNamespaceChange}>
              <SelectTrigger>
                <SelectValue placeholder={t("action", "selectNamespace")} />
              </SelectTrigger>
              <SelectContent>
                {namespaces.map((ns) => (
                  <SelectItem key={ns} value={ns}>
                    {ns}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-2">
            <Label htmlFor="install-version">
              {t("action", "versionOptional")}
            </Label>
            <Input
              id="install-version"
              value={version}
              onChange={(e) => onVersionChange(e.target.value)}
              placeholder={chart?.version || "latest"}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="install-values">
              {t("action", "valuesYamlOptional")}
            </Label>
            <Textarea
              id="install-values"
              value={values}
              onChange={(e) => onValuesChange(e.target.value)}
              placeholder="# Custom values&#10;replicaCount: 2"
              className="font-mono text-xs h-32"
            />
            {withheldWarning && (
              <p role="status" className="text-xs text-warn">
                {withheldWarning}
              </p>
            )}
          </div>
          <div className="flex items-center gap-4">
            <div className="flex items-center gap-2">
              <Checkbox
                id="install-create-ns"
                checked={createNamespace}
                onCheckedChange={(checked) =>
                  onCreateNamespaceChange(checked === true)
                }
              />
              <Label htmlFor="install-create-ns" className="text-xs">
                {t("action", "createNamespace")}
              </Label>
            </div>
            <div className="flex items-center gap-2">
              <Checkbox
                id="install-wait"
                checked={wait}
                onCheckedChange={(checked) => onWaitChange(checked === true)}
              />
              <Label htmlFor="install-wait" className="text-xs">
                {t("action", "waitForReady")}
              </Label>
            </div>
          </div>
          {gate.input}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {t("action", "cancel")}
          </Button>
          <Button
            onClick={onInstall}
            disabled={
              !releaseName ||
              !namespace ||
              isInstalling ||
              gate.blocked ||
              !!withheldWarning
            }
          >
            {isInstalling ? t("action", "installing") : t("action", "install")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
