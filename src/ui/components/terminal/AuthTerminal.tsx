import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { SquareTerminal } from "lucide-react";
import { CloudLogin } from "@/components/cluster/CloudLogin";
import { useCloudLogin } from "@/hooks/useCloudLogin";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Terminal } from "./Terminal";
import { commands } from "@/lib/commands";
import { useT } from "@/i18n/useT";
import { useShownPath } from "@/lib/hide-paths";
import { useClusterStore } from "@/stores/clusterStore";

export interface AuthTerminalProps {
  open: boolean;
  onClose: () => void;
  authSessionId: string;
  terminalSessionId: string;
  context: string;
  command: string;
  /** What the plugin printed while this modal was still being held back. */
  replay?: () => string;
}

/**
 * AuthTerminal - Modal dialog with terminal for interactive authentication
 * Used when kubectl exec auth requires terminal input (e.g., password prompts)
 */
export function AuthTerminal({
  open,
  onClose,
  authSessionId,
  terminalSessionId,
  context,
  command,
  replay,
}: AuthTerminalProps) {
  const t = useT();
  const reconnecting = useClusterStore(
    (s) => s.pendingContext === context && s.pendingLogin !== null
  );
  const {
    data: login,
    isLoading,
    retry,
  } = useCloudLogin(open && !reconnecting ? context : null);
  const [terminal, setTerminal] = useState(false);
  const signIn = useRef<HTMLButtonElement>(null);
  const fallback = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if ((login || retry) && document.activeElement === fallback.current)
      signIn.current?.focus({ preventScroll: true });
  }, [login, retry]);
  const interactive = terminal || (!login && !isLoading && !retry);
  const show = useShownPath();
  const handleClose = useCallback(() => {
    // Cancel the auth session when user closes the dialog
    commands.cancelAuthSession(authSessionId, false).catch((e) => {
      console.error("Failed to cancel auth session:", e);
    });
    onClose();
  }, [authSessionId, onClose]);

  const handleTerminalClose = useCallback(() => {
    // Terminal session ended (process exited)
    // The backend will send AuthFlowCompleted or AuthFlowCancelled event
    onClose();
  }, [onClose]);

  return (
    <Dialog open={open} onOpenChange={(open) => !open && handleClose()}>
      <DialogContent
        className={
          interactive
            ? "max-w-4xl h-[600px] flex flex-col p-0"
            : "max-w-lg flex flex-col p-0"
        }
      >
        <DialogHeader className="p-6 pb-4">
          <DialogTitle>{t("action", "authenticationRequired")}</DialogTitle>
          <DialogDescription>
            {t("action", "contextLabel")}{" "}
            <span className="wrap-anywhere font-mono">{context}</span>
            {interactive && command && (
              <>
                <br />
                {t("action", "commandLabel")}{" "}
                <span className="font-mono text-xs">{show(command)}</span>
              </>
            )}
          </DialogDescription>
        </DialogHeader>
        {!interactive ? (
          <div className="flex flex-col items-start gap-3 px-6 pb-5">
            <CloudLogin
              context={context}
              login={login}
              retry={retry}
              onStart={onClose}
              buttonRef={signIn}
            />
            <Button
              ref={fallback}
              size="sm"
              variant="ghost"
              className="-ml-2 gap-1.5"
              onClick={() => setTerminal(true)}
            >
              <SquareTerminal className="size-3.5" aria-hidden />
              {t("cluster", "loginTerminal")}
            </Button>
          </div>
        ) : (
          <div className="flex-1 px-6 pb-6 overflow-hidden">
            <Terminal
              sessionId={terminalSessionId}
              replay={replay}
              metadata={{
                title: t("action", "authentication"),
                subtitle: context,
              }}
              onClose={handleTerminalClose}
            />
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
