import { useEffect, useRef, useState } from "react";
import { LuCheck, LuCopy } from "react-icons/lu";
import { useText } from "../lib/lang";

export function CommandLine({ command }: { command: string }) {
  const { t } = useText();
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => () => clearTimeout(timer.current), []);

  function copy() {
    void navigator.clipboard.writeText(command).then(() => {
      setCopied(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 1500);
    });
  }

  return (
    <div className="flex items-start gap-3 rounded-control bg-ground py-1.5 pr-1.5 pl-4">
      <code className="min-w-0 flex-1 self-center py-1.5 font-mono text-code wrap-anywhere whitespace-pre-wrap">
        {command}
      </code>
      <button
        type="button"
        onClick={copy}
        aria-label={`${t.install.copy}: ${command}`}
        className="grid size-11 shrink-0 place-items-center rounded-chip text-mute transition-[color,scale] duration-150 hover:text-ink active:scale-[0.94]"
      >
        {copied ? (
          <LuCheck aria-hidden className="size-4.5 text-ok" />
        ) : (
          <LuCopy aria-hidden className="size-4.5" />
        )}
        <span className="sr-only" aria-live="polite">
          {copied ? t.install.copied : ""}
        </span>
      </button>
    </div>
  );
}
