import { useEffect, useRef } from "react";

const STRIDE = 8;
const FADE = 5;

export type Trip = { d: string; ahead: number };

function framesOf(d: string, width: number): Keyframe[] {
  const line = document.createElementNS("http://www.w3.org/2000/svg", "path");
  line.setAttribute("d", d);
  const whole = line.getTotalLength();
  const steps = Math.ceil(whole / STRIDE);
  return Array.from({ length: steps + 1 }, (_, step) => {
    const { x, y } = line.getPointAtLength((whole * step) / steps);
    return {
      translate: `${(x / width) * 100}cqi ${(y / width) * 100}cqi`,
      opacity: Math.min(1, step / FADE, (steps - step) / FADE),
    };
  });
}

export function Packets({
  trips,
  width,
  seconds,
  className,
}: {
  trips: readonly Trip[];
  width: number;
  seconds: number;
  className: string;
}) {
  const layer = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const sampled = new Map(trips.map(({ d }) => [d, framesOf(d, width)]));
    const running = trips.map(({ d, ahead }, order) =>
      layer.current?.children[order]?.animate(sampled.get(d)!, {
        duration: seconds * 1000,
        iterationStart: ahead,
        iterations: Infinity,
      })
    );
    return () => running.forEach((item) => item?.cancel());
  }, [trips, width, seconds]);

  return (
    <div ref={layer} className={`packets ${className}`}>
      {trips.map(({ d, ahead }) => (
        <i key={`${d}-${ahead}`} />
      ))}
    </div>
  );
}
