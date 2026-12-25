import { any, Bits } from "./bits";
import { MARKS, PAINT, STEEL } from "./cast";
import {
  add,
  after,
  by,
  clamp,
  mix,
  near,
  pull,
  smooth,
  spin,
  STILL,
  turned,
  unit,
  type Quat,
  type Spring,
  type Vec,
} from "./maths";
import { linear, type Block, type Place } from "./painter";
import { HALF, LEAN, LEANING, ROUND, type Scene, type Sheet } from "./scene";
import { play } from "./sound";

type Guard = "hpa" | "argo" | "flux";

const HEADS = {
  hpa: { colour: PAINT.yellow, glyph: MARKS.gauge, ink: 0.03 },
  argo: { colour: PAINT.argo, glyph: MARKS.argo, ink: 1 },
  flux: { colour: PAINT.flux, glyph: MARKS.flux, ink: 1 },
};

const SLOTS = 6;
const STEP = 1.16;
const ACROSS = 10.2;
const TALL = 5.4;
const RAIL = 2.75;
const REST = 1.95;
const GRAB = 1.42;
const PARK = 4.1;
const FLOOR = -1.35;
const SINK = 0.9;
const PLATE = { day: linear("#a9b8d8"), night: linear("#39424f") };
const PHASES = [0.42, 0.24, 0.1, 0.26, 0.4, 0.12];

type Slot = { here: boolean; high: number; speed: number; squash: Spring };
type Fallen = { at: Vec; speed: Vec; turn: Quat; axis: Vec; left: number };
type Job = { take: boolean; slot: number; time: number; from: number };

const xOf = (slot: number) => (slot - (SLOTS - 1) / 2) * STEP - 0.75;

export class Claw implements Scene {
  readonly waits = true;
  readonly settled = true;
  private guard: Guard = "hpa";
  private goal = 2;
  private readonly slots: Slot[] = Array.from({ length: SLOTS }, (_, at) => ({
    here: at < 2,
    high: 0,
    speed: 0,
    squash: { now: 0, speed: 0 },
  }));
  private readonly bits = new Bits(FLOOR);
  private fallen: Fallen[] = [];
  private job: Job | null = null;
  private at = PARK;
  private head = REST;
  private open = 1;
  private loaded = false;
  private flip = 0;
  private readonly sway: Spring = { now: 0, speed: 0 };
  private age = 0;

  unit(size: Place) {
    return Math.min(size[0] / ACROSS, size[1] / TALL);
  }

  spots() {
    return {};
  }

  watch(guard: Guard) {
    if (guard === this.guard) return;
    this.guard = guard;
    this.flip = 1;
  }

  want(count: number, mine: boolean) {
    this.goal = count;
    if (!mine) return;
    this.slots.forEach((slot, at) => {
      if (this.job?.slot === at) return;
      if (at < count && !slot.here) {
        slot.here = true;
        slot.high = 4 + at * 0.35;
        slot.speed = 0;
      }
      if (at >= count && slot.here) {
        slot.here = false;
        play("pop");
        this.bits.burst(
          {
            at: turned(LEANING, [xOf(at), HALF, 0]),
            turn: LEANING,
            size: 1,
            colour: PAINT.green,
          },
          [0, 0.7, 0.5],
          3,
          22
        );
      }
    });
  }

  private hire() {
    const here = this.slots.filter((slot) => slot.here).length;
    if (here === this.goal) return;
    const take = here > this.goal;
    const slot = take
      ? this.slots.findLastIndex((item) => item.here)
      : this.slots.findIndex((item) => !item.here);
    if (take && this.slots[slot]!.high > 0.05) return;
    this.job = { take, slot, time: 0, from: this.at };
    this.loaded = !take;
  }

  private work(job: Job, dt: number) {
    const spare = Math.abs(
      this.slots.filter((slot) => slot.here).length - this.goal
    );
    job.time += dt * (1 + 0.32 * Math.max(0, spare - 1));
    const slot = this.slots[job.slot]!;
    const target = xOf(job.slot);
    let phase = 0;
    let left = job.time;
    while (phase < PHASES.length && left > PHASES[phase]!) {
      left -= PHASES[phase]!;
      phase += 1;
    }
    const part = smooth(left / (PHASES[phase] ?? 1));
    const { take } = job;
    if (phase === 0) {
      this.at = mix(job.from, target, part);
      this.head = REST;
      this.open = take ? 1 : 0;
    }
    if (phase === 1) {
      this.at = target;
      this.head = mix(REST, GRAB, part);
    }
    if (phase === 2) this.open = take ? 1 - part : part;
    if (phase === 3) {
      if (take && slot.here) {
        slot.here = false;
        this.loaded = true;
        play("grab");
      }
      if (!take && !slot.here) {
        slot.here = true;
        slot.high = 0;
        slot.squash.speed += 4;
        this.loaded = false;
      }
      this.head = mix(GRAB, REST, part);
    }
    if (phase === 4) this.at = mix(target, PARK, part);
    if (phase === 5 && take) {
      this.open = part;
      if (this.loaded) {
        this.loaded = false;
        this.fallen.push({
          at: [PARK, this.head - 0.9, 0],
          speed: [any(0.4, 1.2), 0, any(0.2, 0.8)],
          turn: STILL,
          axis: unit([any(-1, 1), 0.3, any(-1, 1)]),
          left: 1.3,
        });
      }
    }
    if (phase >= PHASES.length) {
      this.job = null;
      this.open = 1;
      this.at = PARK;
      this.head = REST;
    }
  }

  step(dt: number) {
    this.age += dt;
    const before = this.at;
    if (this.job) this.work(this.job, dt);
    else this.hire();
    const speed = (this.at - before) / dt;
    pull(this.sway, clamp(-speed * 0.035, -0.4, 0.4), 90, 7, dt);
    this.flip = near(this.flip, 0, 6, dt);
    for (const slot of this.slots) {
      pull(slot.squash, 0, 320, 14, dt);
      if (!slot.here || (slot.high <= 0 && slot.speed === 0)) continue;
      slot.speed -= 24 * dt;
      slot.high += slot.speed * dt;
      if (slot.high > 0) continue;
      slot.high = 0;
      slot.squash.speed += Math.min(6, -slot.speed * 0.55);
      if (slot.speed < -3) play("land");
      slot.speed = slot.speed < -3 ? -slot.speed * 0.26 : 0;
    }
    for (const pod of this.fallen) {
      pod.left -= dt;
      pod.speed[1] -= 18 * dt;
      pod.at = add(pod.at, by(pod.speed, dt));
      pod.turn = after(spin(pod.axis, 5 * dt), pod.turn);
    }
    this.fallen = this.fallen.filter((pod) => pod.left > 0);
    this.bits.step(dt);
  }

  paint({ px, origin: [left, above], night, blocks, stains }: Sheet) {
    const origin: Place = [left, above + SINK * px];
    const put = (at: Vec, half: Vec, colour: Vec, more: Partial<Block> = {}) =>
      blocks.push({
        at: by(turned(LEANING, at), px),
        turn: LEANING,
        half: by(half, px),
        round: Math.min(ROUND, ...half) * px,
        colour,
        origin,
        look: "rail",
        ...more,
      });
    const theme = night ? "night" : "day";
    const pod = (at: Vec, more: Partial<Block> = {}, squash = 0) =>
      put(
        at,
        [
          HALF * (1 + squash * 0.5),
          HALF * (1 - squash),
          HALF * (1 + squash * 0.5),
        ],
        PAINT.green,
        { look: "solid", glyph: MARKS.pod, ...more }
      );
    this.slots.forEach((slot, at) => {
      const x = xOf(at);
      put([x, -0.05, 0], [0.5, 0.05, 0.5], PLATE[theme]);
      if (!slot.here) return;
      const squash = clamp(slot.squash.now, -0.25, 0.25);
      pod([x, slot.high + HALF * (1 - squash), 0], {}, squash);
    });
    const middle = (xOf(0) + PARK) / 2;
    put(
      [middle, RAIL, 0],
      [(PARK - xOf(0)) / 2 + 0.7, 0.045, 0.045],
      STEEL[theme]
    );
    const { at, open } = this;
    const idle = this.job ? 0 : Math.sin(this.age * 1.7) * 0.06;
    const top: Vec = [at, RAIL, 0];
    const swing = spin([0, 0, 1], this.sway.now);
    const hang = (down: number, side = 0): Vec =>
      add(top, turned(swing, [side, -down, 0]));
    const drop = RAIL - this.head - idle;
    const turn = after(LEANING, swing);
    const { colour, glyph, ink } = HEADS[this.guard];
    put(top, [0.26, 0.12, 0.2], STEEL[theme]);
    put(hang(drop / 2), [0.028, drop / 2, 0.028], STEEL[theme], { turn });
    put(hang(drop), [0.33, 0.33, 0.33], colour, {
      glyph,
      ink,
      look: "solid",
      turn: after(turn, spin([0, 1, 0], this.flip * Math.PI * 2)),
    });
    for (const side of [-1, 1]) {
      const lean = spin([0, 0, 1], side * (0.06 + open * 0.5));
      put(
        hang(drop + 0.62, side * (0.5 + open * 0.17)),
        [0.06, 0.42, 0.19],
        colour,
        { turn: after(turn, lean) }
      );
    }
    if (this.loaded) pod(hang(drop + 0.88), { turn });
    for (const item of this.fallen)
      put(
        item.at,
        by([HALF, HALF, HALF], Math.min(1, item.left * 2.5)),
        PAINT.green,
        {
          look: "solid",
          glyph: MARKS.pod,
          turn: after(LEANING, item.turn),
        }
      );
    this.bits.paint(px, origin, blocks, stains);
    stains.push({
      at: by([middle * 0.4, -0.35, -0.1], px),
      origin,
      half: [3.4 * px, 0.35 * px],
      blur: 0.3 * px,
      turn: LEAN,
      dark: 0.55,
    });
  }
}
