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
import { useActivityPanelStore } from "@/stores/activityPanelStore";

export function Toaster() {
  const t = useT();
  const { toasts } = useToast();
  const activityOpen = useActivityPanelStore((s) => s.open);
  const show = useShownPath();
  const showRefusal = useShownPath(true);

  return (
    <ToastProvider>
      {toasts.map(function ({
        id,
        title,
        description,
        refused,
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
                    ? refused
                      ? showRefusal(description)
                      : show(description, webAddress)
                    : description}
                </ToastDescription>
              )}
            </div>
            {action}
            <ToastClose aria-label={t("action", "close")} />
          </Toast>
        );
      })}
      <ToastViewport
        className={
          activityOpen ? "top-auto bottom-6 lg:right-auto lg:left-0" : undefined
        }
      />
    </ToastProvider>
  );
}
