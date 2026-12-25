import { ROUTES } from "../live/routes";
import { Bits, throwTo } from "./bits";
import { MARKS, PAINT, STEEL } from "./cast";
import {
  add,
  after,
  blend,
  by,
  clamp,
  near,
  pull,
  smooth,
  spin,
  turned,
  type Spring,
  type Vec,
} from "./maths";
import { linear, type Block, type Place } from "./painter";
import { strike, type Ray } from "./rays";
import { HALF, LEAN, LEANING, ROUND, type Scene, type Sheet } from "./scene";
import { play } from "./sound";

const SHAPES = {
  wide: { tower: -6.7, service: -2, pods: 2.9, copies: 3, across: 15.4 },
  slim: { tower: -3.05, service: 0.4, pods: 2.6, copies: 1, across: 7.4 },
};
const SLIM = 640;
const TALL = 7.5;

const TOP = 2.1;
const GAP = 1.52;
const SLOPE = 0.055;
const FLOOR = -3.95;
const RADIUS = 0.23;
const ROD = 0.045;
const SEAT = 0.22;
const NEXT_POD = 1.03;
const CRASH = 4.6;
const DOWNHILL = after(LEANING, spin([0, 0, 1], -Math.atan(SLOPE)));
const HOLE = linear("#122a66");

const bounced = (t: number) => {
  const x = clamp(t);
  if (x < 0.55) return (x / 0.55) ** 2;
  if (x < 0.82) return 1 - 0.14 * (1 - ((x - 0.685) / 0.135) ** 2);
  return 1 - 0.03 * (1 - ((x - 0.91) / 0.09) ** 2);
};

type Shelf = { lane: number; from: number; to: number; due: number };
type Box = {
  lane: number;
  x: number;
  due: number;
  colour: Vec;
  glyph: number;
  ghost?: boolean;
  crashes?: boolean;
  squash: Spring;
  glow: number;
  away: number;
  size: Spring;
};
type Rolling = {
  lane: number;
  x: number;
  speed: number;
  fall: number;
  hop: { to: Box; time: number; length: number; from: Vec; speed: Vec } | null;
};

const lie = (lane: number, x: number, tower: number) =>
  TOP - lane * GAP - (x - tower) * SLOPE;

export class Run implements Scene {
  readonly waits = true;
  picked = 1;
  private age = 0;
  onLane: (lane: number) => void = () => {};
  private slim = false;
  private boxes: Box[] = [];
  private shelves: Shelf[] = [];
  private rolling: Rolling[] = [];
  private readonly bits = new Bits(FLOOR);
  private next = 2.1;
  private turn = 0;
  private turns = [0, 0, 0, 0];
  private tones = [0, 1, 0, 0];

  constructor() {
    this.build();
  }

  private get shape() {
    return SHAPES[this.slim ? "slim" : "wide"];
  }

  get settled() {
    return this.age > 2.3;
  }

  unit([wide, tall]: Place) {
    if (wide < SLIM !== this.slim) {
      this.slim = wide < SLIM;
      this.build();
    }
    return Math.min(wide / this.shape.across, tall / TALL);
  }

  private build() {
    const { tower, service, pods, copies } = this.shape;
    const box = (part: Partial<Box> & Pick<Box, "lane" | "x">): Box => ({
      due: 0,
      colour: PAINT.green,
      glyph: MARKS.pod,
      squash: { now: 0, speed: 0 },
      size: { now: 1, speed: 0 },
      glow: 0,
      away: 0,
      ...part,
    });
    this.boxes = [];
    this.shelves = [];
    this.rolling = [];
    const end = pods + (copies - 1) * NEXT_POD + 0.62;
    ROUTES.forEach(({ stops }, lane) => {
      const late = lane * 0.09;
      this.shelves.push({
        lane,
        from: tower + 0.5,
        to: service + (stops === "ingress" ? -0.62 : 0.55),
        due: 0.45 + late,
      });
      this.boxes.push(
        box({
          lane,
          x: service,
          due: 0.7 + late,
          glyph: MARKS.service,
          colour: stops && stops !== "pods" ? PAINT.red : PAINT.green,
          ghost: stops === "ingress",
        })
      );
      if (stops === "ingress") return;
      this.shelves.push({
        lane,
        from: stops === "service" ? pods - 0.62 : service + 0.45,
        to: stops === "pods" ? pods + 0.62 : end,
        due: 0.95 + late,
      });
      for (let copy = 0; copy < (stops === "pods" ? 1 : copies); copy += 1)
        this.boxes.push(
          box({
            lane,
            x: pods + copy * NEXT_POD,
            due: 1.2 + late + copy * 0.1,
            colour: stops === "pods" ? PAINT.red : PAINT.green,
            crashes: stops === "pods",
            away: 0,
          })
        );
    });
  }

  private on(lane: number, x: number, high = 0, z = 0): Vec {
    return turned(LEANING, [x, lie(lane, x, this.shape.tower) + high, z]);
  }

  private podsOf(lane: number) {
    return this.boxes.filter(
      (box) => box.lane === lane && box.glyph === MARKS.pod
    );
  }

  pick(lane: number) {
    this.picked = lane;
    this.turn = 0;
    this.next = Math.min(this.next, 0.15);
  }

  private release() {
    const others = [0, 1, 2, 3].filter((lane) => lane !== this.picked);
    const lane =
      this.turn % 2 === 0
        ? this.picked
        : others[((this.turn - 1) / 2) % others.length]!;
    this.turn += 1;
    this.rolling.push({
      lane,
      x: this.shape.tower + 0.4,
      speed: 2,
      fall: 0.62,
      hop: null,
    });
  }

  private lose(ball: Rolling, speed: Vec) {
    this.bits.ball(
      this.on(ball.lane, ball.x, SEAT),
      turned(LEANING, speed),
      PAINT.red,
      2.3,
      RADIUS
    );
    ball.fall = -1;
    play("knock");
  }

  private roll(ball: Rolling, dt: number) {
    const { service, pods } = this.shape;
    if (ball.fall > 0) {
      ball.fall -= dt;
      return;
    }
    const { hop } = ball;
    if (hop) {
      hop.time += dt;
      if (hop.time < hop.length) return;
      hop.to.squash.speed += 5.5;
      hop.to.glow = 0.55;
      play("note", this.podsOf(ball.lane).indexOf(hop.to));
      ball.fall = -1;
      return;
    }
    const before = ball.x;
    ball.speed = Math.min(6.2, ball.speed + dt * 3.4);
    ball.x += ball.speed * dt;
    if (before < service && ball.x >= service) {
      const gate = this.boxes.find(
        (box) => box.lane === ball.lane && box.glyph === MARKS.service
      )!;
      gate.squash.speed += 3.2;
    }
    const { stops } = ROUTES[ball.lane]!;
    if (stops === "ingress" && ball.x > service - 0.62)
      return this.lose(ball, [ball.speed * 0.75, 0.4, 1.5]);
    if (stops === "service" && ball.x > service + 0.62)
      return this.lose(ball, [ball.speed * 0.8, 0.4, 1.6]);
    if (stops === "pods") {
      const pod = this.podsOf(ball.lane)[0]!;
      if (ball.x > pods - 0.68 && ball.x < pods && pod.away <= 0) {
        pod.squash.speed += 4;
        return this.lose(ball, [-1.6, 3, 2.2]);
      }
      if (ball.x > pods + 0.62)
        return this.lose(ball, [ball.speed * 0.7, 0.4, 1.2]);
      return;
    }
    if (stops === null && ball.x > pods - 0.95) {
      const ready = this.podsOf(ball.lane);
      const to = ready[this.turns[ball.lane]! % ready.length]!;
      this.turns[ball.lane]! += 1;
      const length = 0.42 + 0.07 * ready.indexOf(to);
      const from = this.on(ball.lane, ball.x, SEAT);
      ball.hop = {
        to,
        time: 0,
        length,
        from,
        speed: throwTo(from, this.on(to.lane, to.x, 0.95), length),
      };
    }
  }

  step(dt: number) {
    this.age += dt;
    this.next -= dt;
    if (this.next <= 0) {
      this.next = 0.46;
      this.release();
    }
    for (const ball of this.rolling) this.roll(ball, dt);
    this.rolling = this.rolling.filter((ball) => ball.fall > -1);
    this.tones = this.tones.map((tone, lane) =>
      near(tone, lane === this.picked ? 1 : 0, 9, dt)
    );
    for (const box of this.boxes) {
      pull(box.squash, 0, 320, 14, dt);
      box.glow = near(box.glow, 0, 5, dt);
      if (!box.crashes) continue;
      const cycle = (this.age - box.due) % CRASH;
      if (box.away > 0) box.away -= dt;
      else if (cycle > CRASH - dt * 1.5 && this.age > 3) {
        box.away = 1;
        play("pop");
        this.bits.burst(
          {
            at: this.on(box.lane, box.x, 0.55),
            turn: LEANING,
            size: 1,
            colour: box.colour,
          },
          [0.2, 0.6, 0.6],
          3,
          24
        );
        box.size = { now: 0, speed: 0 };
      }
      pull(box.size, box.away > 0 ? 0 : 1, 190, 13, dt);
    }
    this.bits.step(dt);
  }

  private stand(box: Box) {
    const squash = clamp(box.squash.now, -0.25, 0.25);
    const size = Math.max(0, box.size.now);
    const high = (HALF * (1 - squash) + ROD) * size;
    const landed = bounced((this.age - box.due) / 0.8);
    return {
      at: add(this.on(box.lane, box.x, high), [0, (1 - landed) * 8, 0]),
      half: [
        HALF * size * (1 + squash * 0.5),
        HALF * size * (1 - squash),
        HALF * size * (1 + squash * 0.5),
      ] as Vec,
      size,
      here: this.age > box.due,
    };
  }

  spots() {
    const { tower, service, pods, copies } = this.shape;
    const spots: Record<string, Vec> = {
      ingress: turned(LEANING, [tower, TOP - GAP * 1.95, 0.55]),
    };
    ROUTES.forEach(({ stops }, lane) => {
      spots[`path-${lane}`] = this.on(lane, tower + 0.95, 0.62);
      spots[`service-${lane}`] = this.on(lane, service + 0.72, 0.72);
      const last = pods + (stops === "pods" ? 0 : (copies - 1) * NEXT_POD);
      spots[`pods-${lane}`] = this.on(lane, last + 0.85, 0.56);
    });
    return spots;
  }

  tap(ray: Ray) {
    const struck = this.boxes
      .map((box) => {
        const { at, size } = this.stand(box);
        const hit =
          size > 0.4 && strike(ray, { at, turn: LEANING, half: HALF * 1.25 });
        return { lane: box.lane, far: hit ? hit.far : Infinity };
      })
      .sort((a, b) => a.far - b.far)[0];
    if (struck && struck.far < Infinity) this.onLane(struck.lane);
  }

  paint({ px, origin, night, blocks, stains }: Sheet) {
    const { tower } = this.shape;
    const down = (1 - bounced(this.age / 0.8)) * 9;
    const high = (GAP * 3) / 2 + 0.78;
    const middle = TOP - GAP * 1.5 + 0.38;
    const slab = (at: Vec, half: Vec, colour: Vec, more: Partial<Block> = {}) =>
      blocks.push({
        at: by(at, px),
        turn: LEANING,
        half: by(half, px),
        round: Math.min(ROUND, ...half) * px,
        colour,
        origin,
        ...more,
      });
    slab(
      add(turned(LEANING, [tower, middle, 0]), [0, down, 0]),
      [0.55, high, 0.55],
      PAINT.blue,
      { glyph: MARKS.globe }
    );
    slab(
      add(turned(LEANING, [tower, middle + high, 0]), [0, down, 0]),
      [0.31, 0.012, 0.31],
      HOLE,
      { look: "rail" }
    );
    ROUTES.forEach((_, lane) =>
      slab(
        add(this.on(lane, tower + 0.55, 0.3), [0, down, 0]),
        [0.012, 0.31, 0.31],
        HOLE,
        { look: "rail" }
      )
    );
    for (const { lane, from, to, due } of this.shelves) {
      const out = smooth((this.age - due) / 0.45);
      if (out <= 0) continue;
      const end = from + (to - from) * out;
      const tone = ROUTES[lane]!.stops ? PAINT.red : PAINT.green;
      for (const side of [-0.16, 0.16])
        slab(
          this.on(lane, (from + end) / 2, 0, side),
          [(end - from) / 2, ROD, ROD],
          blend(night ? STEEL.night : STEEL.day, tone, this.tones[lane]!),
          { look: "rail", turn: DOWNHILL }
        );
    }
    for (const box of this.boxes) {
      const { at, half, size, here } = this.stand(box);
      if (!here || size < 0.02) continue;
      const shaky = box.crashes ? Math.sin(this.age * 41) * 0.02 : 0;
      slab(at, half, box.colour, {
        glyph: box.glyph,
        glow: box.ghost ? 1 : box.glow,
        look: box.ghost ? "ghost" : "solid",
        turn: after(LEANING, spin([0, 0, 1], shaky)),
      });
    }
    for (const ball of this.rolling) {
      const { hop } = ball;
      let at: Vec;
      let size = RADIUS;
      if (ball.fall > 0.2) {
        const drop = (0.62 - ball.fall) / 0.42;
        at = turned(LEANING, [
          tower,
          middle + high + (1 - drop * drop) * 2.4,
          0,
        ]);
        size *= Math.min(1, drop * 5);
      } else if (ball.fall > 0) continue;
      else if (hop) {
        const t = hop.time;
        at = add(hop.from, add(by(hop.speed, t), [0, -8 * t * t, 0]));
        size *= clamp((hop.length - t) * 12, 0.2, 1);
      } else at = this.on(ball.lane, ball.x, SEAT);
      blocks.push({
        at: by(at, px),
        turn: after(LEANING, spin([0, 0, 1], -ball.x / RADIUS)),
        half: [size * px, size * px, size * px],
        round: size * px,
        colour: PAINT.blue,
        look: "ball",
        origin,
      });
    }
    this.bits.paint(px, origin, blocks, stains);
    const settled = smooth((this.age - 0.6) / 0.8);
    const long = this.shape.across * 0.44;
    stains.push({
      at: by([0.4, FLOOR, -0.4], px),
      origin,
      half: [long * px, 0.4 * px],
      blur: 0.5 * px,
      turn: LEAN,
      dark: 0.5 * settled,
    });
  }
}
