import {
  Toast,
  ToastClose,
  ToastDescription,
  ToastProvider,
  ToastTitle,
  ToastViewport,
} from "@/components/ui/toast";
import { useToast } from "@/components/ui/use-toast";
import { useShownPath } from "@/lib/hide-paths";
import { useT } from "@/i18n/useT";

export function Toaster() {
  const t = useT();
  const { toasts } = useToast();
  const show = useShownPath();

  return (
    <ToastProvider>
      {toasts.map(function ({
        id,
        title,
        description,
        webAddress,
        action,
        ...props
      }) {
        return (
          <Toast key={id} {...props}>
            <div className="grid min-w-0 gap-1 wrap-anywhere">
              {title && (
                <ToastTitle>
                  {typeof title === "string" ? show(title) : title}
                </ToastTitle>
              )}
              {description && (
                <ToastDescription>
                  {typeof description === "string"
                    ? show(description, webAddress)
                    : description}
                </ToastDescription>
              )}
            </div>
            {action}
            <ToastClose aria-label={t("action", "close")} />
          </Toast>
        );
      })}
      <ToastViewport />
    </ToastProvider>
  );
}
