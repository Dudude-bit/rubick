import { useRef, useState, type CSSProperties, type PointerEvent } from "react";
import { Shot } from "../components/window";
import type { ShotName } from "../lib/shots";

const SIDES = 6;
const PULL = 0.16;

const turnTo = (at: number, side: number) => {
  const away = (((side - at) % SIDES) + SIDES) % SIDES;
  return at + (away > SIDES / 2 ? away - SIDES : away);
};

export function Drum({
  group,
  items,
  active,
  near,
  onPick,
}: {
  group: string;
  items: { id: string; shot: ShotName; alt: string }[];
  active: string;
  near: boolean;
  onPick: (id: string) => void;
}) {
  const side = items.findIndex((item) => item.id === active);
  const [at, setAt] = useState(side);
  const host = useRef<HTMLDivElement>(null);
  const held = useRef<{ id: number; from: number; size: number } | null>(null);
  const turned = turnTo(at, side);
  if (turned !== at) setAt(turned);

  const upright = () => window.matchMedia("(min-width: 80rem)").matches;
  const pulled = (event: PointerEvent) => {
    const { from, size } = held.current!;
    const now = upright() ? event.clientY : event.clientX;
    return (from - now) / size;
  };

  function press(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    const { width, height } = event.currentTarget.getBoundingClientRect();
    held.current = upright()
      ? { id: event.pointerId, from: event.clientY, size: height }
      : { id: event.pointerId, from: event.clientX, size: width };
  }

  function move(event: PointerEvent<HTMLDivElement>) {
    if (held.current?.id !== event.pointerId) return;
    const by = pulled(event);
    if (Math.abs(by) < 0.02) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    event.currentTarget.dataset.held = "";
    host.current!.style.setProperty("--at", String(at + by));
  }

  function leave(event: PointerEvent<HTMLDivElement>) {
    if (held.current?.id !== event.pointerId) return;
    const by = event.type === "pointercancel" ? 0 : pulled(event);
    held.current = null;
    delete event.currentTarget.dataset.held;
    host.current!.style.setProperty("--at", String(at));
    if (Math.abs(by) < PULL) return;
    const next = (side + Math.sign(by) + SIDES) % SIDES;
    onPick(items[next]!.id);
  }

  return (
    <div
      className="drum"
      onPointerDown={press}
      onPointerMove={move}
      onPointerUp={leave}
      onPointerCancel={leave}
    >
      <div ref={host} style={{ "--at": at } as CSSProperties}>
        {items.map(({ id, shot, alt }, n) => (
          <div
            key={id}
            id={`${group}-${id}-panel`}
            role="tabpanel"
            aria-labelledby={`${group}-${id}`}
            inert={active !== id}
            className="drum-face"
            style={{ "--n": n } as CSSProperties}
          >
            {near || active === id ? (
              <Shot
                shot={shot}
                alt={alt}
                sizes="(min-width: 80rem) 57rem, calc(100vw - 4rem)"
                eager={false}
              />
            ) : null}
          </div>
        ))}
      </div>
    </div>
  );
}
