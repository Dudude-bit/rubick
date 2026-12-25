import type { ReactNode } from "react";
import { Sticker, type Look } from "./sticker";

export function Fact({
  look,
  name,
  note,
  says,
}: {
  look: Look;
  name: string;
  note?: ReactNode;
  says: string;
}) {
  return (
    <div className="panel lively relative p-5 pl-20.5 sm:p-7 sm:pl-23.5">
      <dt>
        <Sticker
          {...look}
          size="2.75rem"
          className="absolute top-5 left-5 sm:top-7 sm:left-7"
        />
        <span className="block font-medium">{name}</span>
        {note}
      </dt>
      <dd className="mt-1.5 text-mute">{says}</dd>
    </div>
  );
}
