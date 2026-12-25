import type { ReactNode } from "react";

export function Option({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className="min-h-11 rounded-control px-4 font-mono text-code break-all shadow-[inset_0_0_0_1.5px_var(--color-line)] transition-[background-color,color,box-shadow] duration-150 hover:shadow-[inset_0_0_0_1.5px_var(--color-edge)] aria-pressed:bg-ink aria-pressed:text-on-ink"
    >
      {children}
    </button>
  );
}
