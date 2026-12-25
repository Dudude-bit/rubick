import type { ReactNode } from "react";
import type { IconType } from "react-icons";
import { Pops } from "./pops";
import { Sticker, type Colour } from "./sticker";

export function Section({
  id,
  title,
  lead,
  Icon,
  colour,
  children,
}: {
  id: string;
  title: string;
  lead?: string;
  Icon: IconType;
  colour: Colour;
  children: ReactNode;
}) {
  return (
    <section
      id={id}
      aria-labelledby={`${id}-title`}
      className="mx-auto w-full max-w-[80rem] px-5 pt-24 sm:px-8 md:pt-36"
    >
      <Pops className="flex items-start gap-4 sm:gap-6">
        <Sticker
          Icon={Icon}
          colour={colour}
          size="clamp(3rem, 2.4rem + 1.8vw, 4rem)"
        />
        <div className="min-w-0 self-center">
          <h2 id={`${id}-title`} className="max-w-3xl text-title">
            {title}
          </h2>
          {lead ? (
            <p className="mt-2 max-w-[38rem] text-lead text-mute">{lead}</p>
          ) : null}
        </div>
      </Pops>
      <div className="mt-8 md:mt-10">{children}</div>
    </section>
  );
}
