import {
  add,
  after,
  by,
  mix,
  spin,
  STILL,
  turned,
  unit,
  type Quat,
  type Vec,
} from "./maths";
import type { Block, Place, Stain } from "./painter";

type Bit = {
  at: Vec;
  speed: Vec;
  turn: Quat;
  axis: Vec;
  rate: number;
  size: number;
  left: number;
  colour: Vec;
  ball: boolean;
};

const GRAVITY = 16;
export const any = (from: number, to: number) => mix(from, to, Math.random());
const anywhere = (): Vec => [any(-1, 1), any(-1, 1), any(-1, 1)];

export const throwTo = (from: Vec, to: Vec, time: number): Vec => [
  (to[0] - from[0]) / time,
  (to[1] - from[1]) / time + (GRAVITY * time) / 2,
  (to[2] - from[2]) / time,
];

export class Bits {
  list: Bit[] = [];

  constructor(private readonly floor: number) {}

  burst(
    from: { at: Vec; turn: Quat; size: number; colour: Vec },
    push: Vec,
    power: number,
    count: number
  ) {
    for (let n = 0; n < count; n += 1) {
      const local = anywhere();
      const out = turned(from.turn, local);
      this.list.push({
        at: add(from.at, by(out, 0.33 * from.size)),
        speed: by(
          add(add(by(out, power), by(push, power * 0.9)), [0, 2.4, 0]),
          any(0.6, 1.25)
        ),
        turn: spin(unit(local), any(0, 6)),
        axis: unit(anywhere()),
        rate: any(4, 13),
        size: any(0.07, 0.17) * from.size,
        left: any(1.1, 2.1),
        colour: from.colour,
        ball: false,
      });
    }
  }

  spill(at: Vec, colour: Vec, count: number) {
    for (let n = 0; n < count; n += 1)
      this.list.push({
        at: add(at, [any(-0.25, 0.25), 0, any(-0.25, 0.25)]),
        speed: [any(-1.2, 1.8), any(0, 1.6), any(-0.4, 1.6)],
        turn: STILL,
        axis: unit(anywhere()),
        rate: any(3, 8),
        size: any(0.08, 0.13),
        left: any(1, 1.6),
        colour,
        ball: false,
      });
  }

  ball(at: Vec, speed: Vec, colour: Vec, left: number, size = 0.17) {
    this.list.push({
      at,
      speed,
      turn: STILL,
      axis: unit([speed[2], 0, -speed[0]]),
      rate: 9,
      size,
      left,
      colour,
      ball: true,
    });
  }

  step(dt: number) {
    const { floor } = this;
    for (const bit of this.list) {
      bit.left -= dt;
      bit.speed[1] -= GRAVITY * dt;
      bit.at = add(bit.at, by(bit.speed, dt));
      bit.turn = after(spin(bit.axis, bit.rate * dt), bit.turn);
      if (bit.at[1] < floor + bit.size && bit.speed[1] < 0) {
        bit.at[1] = floor + bit.size;
        const [x, y, z] = bit.speed;
        bit.speed = [x * 0.72, y * (bit.ball ? -0.55 : -0.42), z * 0.72];
        bit.rate *= 0.6;
      }
    }
    this.list = this.list.filter((bit) => bit.left > 0).slice(-190);
  }

  paint(px: number, origin: Place, blocks: Block[], stains: Stain[]) {
    for (const bit of this.list) {
      const size = bit.size * px * Math.min(1, bit.left * 3);
      blocks.push({
        at: by(bit.at, px),
        turn: bit.turn,
        half: [size, size, size],
        round: bit.ball ? size : size * 0.2,
        colour: bit.colour,
        look: bit.ball ? "ball" : "rail",
        chip: !bit.ball,
        origin,
      });
      const high = bit.at[1] - this.floor;
      if (high < 2.2)
        stains.push({
          at: by(
            [bit.at[0] + high * 0.3, this.floor, bit.at[2] - high * 0.4],
            px
          ),
          origin,
          half: [size * 0.8, size * 0.8],
          blur: (0.05 + high * 0.12) * px,
          turn: 0,
          dark: 0.8 / (1 + high * 1.6),
        });
    }
  }
}
