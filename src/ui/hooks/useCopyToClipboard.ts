import { useCallback, type ReactElement } from "react";
import { toast } from "@/components/ui/use-toast";
import { useT } from "@/i18n/useT";
import { writeClipboard } from "@/lib/clipboard";
import { toastError } from "@/lib/toast-error";

export function useCopyToClipboard(via: "browser" | "desktop" = "browser") {
  const t = useT();

  return useCallback(
    async (
      text: string | (() => Promise<string>),
      success:
        | string
        | { title: string; description?: string | ReactElement } = t(
        "action",
        "copiedToClipboard"
      ),
      onCopied?: () => void
    ) => {
      try {
        if (!(await writeClipboard(text, via))) return;
        toast(
          typeof success === "string"
            ? { title: t("action", "copied"), description: success }
            : success
        );
      } catch (error) {
        toastError(t("action", "copyFailed"), error);
        return;
      }
      onCopied?.();
    },
    [via, t]
  );
}
