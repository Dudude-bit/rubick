import { back, by, dot, less, turned, add, type Quat, type Vec } from "./maths";
import { AHEAD, UP, type Place } from "./painter";
import { FOCUS } from "./shaders";

export const pixelOf = (at: Vec, px: number): Place => {
  const point = by(at, px);
  const size = FOCUS / (FOCUS + dot(point, AHEAD));
  return [point[0] * size, -dot(point, UP) * size];
};

export type Ray = { from: Vec; way: Vec };

export const rayThrough = (x: number, y: number, px: number): Ray => {
  const from = by(AHEAD, -FOCUS / px);
  return { from, way: less(add([x / px, 0, 0], by(UP, -y / px)), from) };
};

export function strike(
  { from, way }: Ray,
  { at, turn, half }: { at: Vec; turn: Quat; half: number }
) {
  const own = back(turn);
  const start = turned(own, less(from, at));
  const ray = turned(own, way);
  let enter = -Infinity;
  let leave = Infinity;
  let face = 0;
  for (const axis of [0, 1, 2]) {
    const one = (-half - start[axis]!) / ray[axis]!;
    const two = (half - start[axis]!) / ray[axis]!;
    if (Math.min(one, two) > enter) {
      enter = Math.min(one, two);
      face = axis;
    }
    leave = Math.min(leave, Math.max(one, two));
  }
  if (enter > leave || enter < 0) return null;
  const side: Vec = [0, 0, 0];
  side[face] = -Math.sign(ray[face]!);
  return { far: enter, side: turned(turn, side) };
}
