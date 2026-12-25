import { useState } from "react";
import { useText } from "../lib/lang";
import { PHONE, SHOTS, type ShotName } from "../lib/shots";

export function Shot({
  shot,
  alt,
  sizes,
  eager,
}: {
  shot: ShotName;
  alt: string;
  sizes: string;
  eager: boolean;
}) {
  const { lang } = useText();
  const [width, height] = SHOTS[shot];
  const name = `/images/${shot}-${lang}`;
  return (
    <picture className="window">
      <source
        media="(max-width: 47.99rem)"
        srcSet={`${name}-phone.avif`}
        width={PHONE[0]}
        height={PHONE[1]}
      />
      <img
        src={`${name}.avif`}
        srcSet={`${name}.avif ${width}w, ${name}-2x.avif ${width * 2}w`}
        sizes={sizes}
        width={width}
        height={height}
        alt={alt}
        fetchPriority={eager ? "high" : "low"}
        decoding="async"
        draggable={false}
        className="block h-auto w-full"
      />
    </picture>
  );
}

export function WindowStack({
  group,
  items,
  active,
  warm,
  sizes = "(min-width: 80rem) 76rem, calc(100vw - 4rem)",
  eager = true,
}: {
  group: string;
  items: { id: string; shot: ShotName; alt: string }[];
  active: string;
  warm: boolean;
  sizes?: string;
  eager?: boolean;
}) {
  const [seen, setSeen] = useState(() => new Set([active]));
  if (!seen.has(active)) setSeen(new Set([...seen, active]));
  return (
    <div className="panels grid">
      {items.map(({ id, shot, alt }) => (
        <div
          key={id}
          id={`${group}-${id}-panel`}
          role="tabpanel"
          aria-labelledby={`${group}-${id}`}
          inert={active !== id}
          className="min-w-0"
        >
          {warm || seen.has(id) ? (
            <Shot
              shot={shot}
              alt={alt}
              sizes={sizes}
              eager={eager && active === id}
            />
          ) : null}
        </div>
      ))}
    </div>
  );
}
