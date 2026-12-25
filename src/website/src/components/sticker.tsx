import type { CSSProperties } from "react";
import type { IconType } from "react-icons";

export type Colour =
  | "blue"
  | "green"
  | "yellow"
  | "orange"
  | "red"
  | "white"
  | "ghost";

export type Look = { Icon: IconType; colour?: Colour; fill?: string };

export function Sticker({
  Icon,
  colour = "blue",
  fill,
  size = "2.5rem",
  className = "",
}: Look & {
  size?: string | null;
  className?: string;
}) {
  const style: Record<string, string> = {};
  if (size) style["--size"] = size;
  if (fill) style["--fill"] = fill;
  return (
    <span
      aria-hidden
      data-colour={colour}
      style={style as CSSProperties}
      className={`sticker ${className}`}
    >
      <Icon />
    </span>
  );
}
