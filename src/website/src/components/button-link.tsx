import type { ReactNode } from "react";

const STYLES = {
  primary: "bg-ink text-on-ink hover:bg-ink/85",
  quiet:
    "bg-panel text-ink shadow-[inset_0_0_0_1px_var(--color-edge)] hover:bg-raise",
};

export const buttonClass = (style: keyof typeof STYLES = "primary") =>
  `inline-flex min-h-12 items-center justify-center gap-2.5 rounded-control px-5 text-body font-medium transition-[background-color,box-shadow,scale] duration-150 active:scale-[0.97] ${STYLES[style]}`;

export function ButtonLink({
  href,
  style,
  children,
}: {
  href: string;
  style?: keyof typeof STYLES;
  children: ReactNode;
}) {
  return (
    <a href={href} className={buttonClass(style)}>
      {children}
    </a>
  );
}
