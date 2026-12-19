import { useCallback } from "react";
import { useToast } from "@/components/ui/use-toast";
import { useT } from "@/i18n/useT";
import { copyText } from "@/lib/host";
import { toastError } from "@/lib/toast-error";

// A later choice can come from another menu after the first one unmounted.
let latestCopy = 0;

export function useCopyToClipboard() {
  const { toast } = useToast();
  const t = useT();

  return useCallback(
    async (
      text: string | (() => Promise<string>),
      successMessage = t("action", "copiedToClipboard"),
      onCopied?: () => void
    ) => {
      const choice = ++latestCopy;
      const deferred = typeof text !== "string";
      try {
        if (!deferred) {
          await navigator.clipboard.writeText(text);
        } else {
          const checked = await text();
          if (choice !== latestCopy) return;
          // WebKit can lose user activation while the command is checked.
          await copyText(checked);
        }
        if (deferred && choice !== latestCopy) return;
        toast({
          title: t("action", "copied"),
          description: successMessage,
        });
      } catch (error) {
        if (!deferred || choice === latestCopy)
          toastError(t("action", "copyFailed"), error);
        return;
      }
      onCopied?.();
    },
    [toast, t]
  );
}
