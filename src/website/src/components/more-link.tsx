import type { ReactNode } from "react";
import { LuArrowRight } from "react-icons/lu";

export function MoreLink({
  href,
  children,
}: {
  href: string;
  children: ReactNode;
}) {
  return (
    <a href={href} className="group inline-block py-2.5 font-medium">
      <span className="underline decoration-edge decoration-1 underline-offset-[0.28em] transition-colors duration-150 group-hover:decoration-current">
        {children}
      </span>
      <span className="whitespace-nowrap">
        {"\u00a0"}
        <LuArrowRight
          aria-hidden
          className="ml-1 inline-block size-4.5 align-[-0.2em] transition-transform duration-150 group-hover:translate-x-1 motion-reduce:transition-none"
        />
      </span>
    </a>
  );
}
