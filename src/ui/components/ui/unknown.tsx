import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ClipboardCopy, Lock, TriangleAlert } from "lucide-react";

import { Button } from "@/components/ui/button";
import { useCopyToClipboard } from "@/hooks/useCopyToClipboard";
import { errorToShow, isRefusal } from "@/lib/error-utils";
import { useShownPath } from "@/lib/hide-paths";
import { parseRefusal, rbacRule, type ReportedRefusal } from "@/lib/refusal";
import { ReadAgain } from "@/components/ui/read-again";
import { cn } from "@/lib/utils";
import { useT } from "@/i18n/useT";

export interface UnknownProps {
  /** What could not be answered, as a question the reader asked. */
  question: ReactNode;
  /** The failure, as the read returned it. */
  error: unknown;
  /** Ask the same read again. Offered whenever the caller can. */
  onRetry?: () => unknown;
  /** One line above content still on screen, so the content does not move down. */
  compact?: boolean;
  className?: string;
}

export function CopyRule({ refusal }: { refusal: ReportedRefusal }) {
  const t = useT();
  const copy = useCopyToClipboard();
  if (refusal.namespace === undefined) return null;
  return (
    <Button
      variant="outline"
      size="sm"
      onClick={() =>
        void copy(rbacRule(refusal), t("empty", "unknownRuleCopied"))
      }
      className="h-auto min-h-6 items-start whitespace-normal py-0.5 text-left"
    >
      <ClipboardCopy
        className="mr-1.5 mt-0.5 h-3 w-3 flex-none"
        aria-hidden="true"
      />
      {t("empty", "unknownCopyRule")}
    </Button>
  );
}

function ClampedSaid({ said }: { said: string }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [cut, setCut] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const limit = open
        ? 2 * Number.parseFloat(getComputedStyle(el).lineHeight)
        : el.clientHeight;
      const clipped = el.scrollHeight > (limit || el.clientHeight) + 1;
      if (!clipped) {
        if (toggle.current && document.activeElement === toggle.current)
          el.focus({ preventScroll: true });
        setOpen(false);
      }
      setCut(clipped);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, [said, open]);
  return (
    <span className="flex min-h-6 min-w-0 flex-1 basis-40 flex-col items-start justify-center">
      <span
        ref={ref}
        tabIndex={-1}
        className={cn(
          "w-full min-w-0 break-words text-fg-mut focus:outline-2 focus:outline-offset-1 focus:outline-info",
          !open && "line-clamp-2"
        )}
        title={said}
      >
        {said}
      </span>
      {cut && (
        <button
          ref={toggle}
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((previous) => !previous)}
          className="max-w-full rounded-sm py-0.5 text-caption text-fg-mut underline underline-offset-2 hover:text-fg focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-info"
        >
          {open ? t("empty", "showLess") : t("empty", "showMore")}
        </button>
      )}
    </span>
  );
}

/**
 * A read that did not happen, with a way out.
 *
 * Every "could not look" in the app renders this, so that none of them ends
 * in a sentence: a refusal turns into the rule to ask an administrator for,
 * a fault into a retry. The verdict around it does not move because a
 * button was pressed; only a read that succeeds moves it.
 */
export function Unknown({
  question,
  error,
  onRetry,
  compact = false,
  className,
}: UnknownProps) {
  const t = useT();
  const refused = isRefusal(error);
  const show = useShownPath(refused);
  const raw = errorToShow(error);
  const message = show(raw);
  const refusal = refused ? parseRefusal(raw) : null;
  const Glyph = refused ? Lock : TriangleAlert;
  const said = refused
    ? t("empty", "unknownRefused", { message })
    : t("empty", "unknownFault", { message });

  if (compact)
    return (
      <div
        role="status"
        data-read={refused ? "refused" : "failed"}
        className={cn(
          "flex min-h-7 shrink-0 flex-wrap items-center gap-x-2 gap-y-0.5 rounded-md border border-dashed border-hair px-2.5 py-0.5 text-xs",
          className
        )}
      >
        <span className="flex min-w-0 items-start gap-2 text-fg">
          <Glyph
            className="mt-0.5 h-3.5 w-3.5 flex-none text-warn"
            aria-hidden="true"
          />
          <span className="min-w-0">{question}</span>
        </span>
        <div
          className={cn(
            "flex min-w-0 flex-1 items-start gap-2 self-start",
            onRetry ? "basis-80" : "basis-40"
          )}
        >
          <ClampedSaid said={said} />
          {onRetry && (
            <ReadAgain
              error={error}
              onRetry={onRetry}
              className="max-w-1/2 flex-none wrap-anywhere"
            />
          )}
        </div>
      </div>
    );

  return (
    <div
      role="status"
      className={cn(
        "flex flex-col gap-1.5 rounded-md border border-dashed border-hair px-3 py-2 text-xs",
        className
      )}
    >
      <p
        className="flex items-start gap-2 text-fg"
        data-read={refused ? "refused" : "failed"}
      >
        <Glyph
          className="mt-0.5 h-3.5 w-3.5 flex-none text-warn"
          aria-hidden="true"
        />
        <span className="min-w-0">{question}</span>
      </p>
      <p className="pl-[22px] text-fg-mut">{said}</p>
      <div className="flex flex-wrap gap-1.5 pl-[22px] pt-0.5">
        {onRetry && <ReadAgain error={error} onRetry={onRetry} />}
        {refusal && <CopyRule refusal={refusal} />}
      </div>
    </div>
  );
}
