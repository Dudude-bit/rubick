export type Vec = [number, number, number];
export type Quat = [number, number, number, number];

export const add = (a: Vec, b: Vec): Vec => [
  a[0] + b[0],
  a[1] + b[1],
  a[2] + b[2],
];
export const less = (a: Vec, b: Vec): Vec => [
  a[0] - b[0],
  a[1] - b[1],
  a[2] - b[2],
];
export const by = (a: Vec, k: number): Vec => [a[0] * k, a[1] * k, a[2] * k];
export const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec, b: Vec): Vec => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
export const long = (a: Vec) => Math.hypot(a[0], a[1], a[2]);
export const unit = (a: Vec) => by(a, 1 / (long(a) || 1));
export const mix = (a: number, b: number, t: number) => a + (b - a) * t;
export const blend = (a: Vec, b: Vec, t: number): Vec => [
  mix(a[0], b[0], t),
  mix(a[1], b[1], t),
  mix(a[2], b[2], t),
];
export const clamp = (value: number, low = 0, high = 1) =>
  Math.min(high, Math.max(low, value));
export const smooth = (t: number) => {
  const x = clamp(t);
  return x * x * (3 - 2 * x);
};
export const near = (now: number, goal: number, rate: number, dt: number) =>
  goal + (now - goal) * Math.exp(-rate * dt);

export const STILL: Quat = [0, 0, 0, 1];
export const spin = (axis: Vec, angle: number): Quat => {
  const s = Math.sin(angle / 2);
  return [axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(angle / 2)];
};
export const after = (a: Quat, b: Quat): Quat => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];
export const back = (q: Quat): Quat => [-q[0], -q[1], -q[2], q[3]];
export const turned = (q: Quat, v: Vec): Vec => {
  const u: Vec = [q[0], q[1], q[2]];
  const t = by(cross(u, v), 2);
  return add(v, add(by(t, q[3]), cross(u, t)));
};
export type Body = { at: Vec; turn: Quat; size: number; colour: Vec };

export type Spring = { now: number; speed: number };
export const pull = (
  spring: Spring,
  goal: number,
  stiff: number,
  damp: number,
  dt: number
) => {
  spring.speed += ((goal - spring.now) * stiff - spring.speed * damp) * dt;
  spring.now += spring.speed * dt;
};
