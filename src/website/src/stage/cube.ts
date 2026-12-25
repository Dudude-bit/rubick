import type { CaseId } from "../live/cases";
import { any, Bits, throwTo } from "./bits";
import { CAST, PAINT, type Member } from "./cast";
import {
  add,
  after,
  back,
  blend,
  by,
  clamp,
  cross,
  dot,
  less,
  long,
  mix,
  near,
  pull,
  smooth,
  spin,
  STILL,
  turned,
  unit,
  type Body,
  type Quat,
  type Spring,
  type Vec,
} from "./maths";
import { givesUp, hover, layersAt, MOODS } from "./moods";
import { UP, type Place } from "./painter";
import { pixelOf, strike, type Ray } from "./rays";
import { HALF, ROUND, type Scene, type Sheet } from "./scene";
import { play } from "./sound";

type Axis = 0 | 1 | 2;
type Turn = { axis: Axis; layer: number; quarters: number };
type Twist = Turn & {
  from: number;
  now: number;
  time: number;
  length: number;
  held: boolean;
};

export type News = "deleted" | "created" | "turned" | "healed";

type Pod = Member & {
  spot: Vec;
  wait: number;
  from: Vec;
  turn: Quat;
  size: Spring;
  lift: Spring;
  rise: Spring;
  shove: Vec;
  pace: Vec;
  away: number;
  age: number;
  beat: number;
  drawn: Body;
};

const AXES: Vec[] = [
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
];
const QUARTER = Math.PI / 2;
const FLOOR = -2.5;
export const SINK = 0.12;
const REST_YAW = -0.6;
const KNOCK = 2.7;
const FLIGHT = 0.75;
const LONE_TURNS: [Axis, number][] = [
  [1, 1],
  [2, -1],
  [0, 1],
  [1, -1],
  [0, -1],
  [2, 1],
];

const swing = (t: number) => {
  const x = clamp(t) - 1;
  return 1 + 2.2 * x * x * x + 1.2 * x * x;
};
const sweep = (t: number) => {
  const x = clamp(t);
  return x < 0.5 ? 8 * x ** 4 : 1 - 8 * (1 - x) ** 4;
};

export class Cube implements Scene {
  readonly settled = true;
  readonly pods: Pod[];
  picked: CaseId = "crash";
  scrolled = 0;
  onNews: (kind: News, about: string) => void = () => {};

  private readonly bits = new Bits(FLOOR);
  private whole: Quat = STILL;
  private twist: Twist | null = null;
  private readonly undo: Turn[] = [];
  private quiet = 0;
  private idle = 4.6;
  private yaw = REST_YAW;
  private lean = 0;
  private whirl = 0;
  private spinning = 0;
  private look: [number, number] = [0, 0];
  private hovered: Pod | null = null;
  private side: Vec = [0, 0, 1];
  private knock = 2.2;

  constructor(
    cast: Member[] = CAST,
    readonly waits = false
  ) {
    this.pods = cast.map((member) => ({
      ...member,
      spot: member.cell,
      turn: STILL,
      wait:
        member.trouble === "pending"
          ? 1.5
          : 0.18 * (member.cell[1] + 1) + any(0, 0.5),
      from: add(by(member.cell, any(3, 5.5)), [
        any(-1.5, 1.5),
        any(1, 4),
        any(0, 3),
      ]),
      size: { now: 1, speed: 0 },
      lift: { now: 0, speed: 0 },
      rise: { now: 0, speed: 0 },
      shove: [0, 0, 0],
      pace: [0, 0, 0],
      away: 0,
      age: 9,
      beat: member.trouble ? MOODS[member.trouble].first : 0,
      drawn: {
        at: member.cell,
        turn: STILL,
        size: 1,
        colour: member.colour,
      },
    }));
  }

  unit([wide, tall]: Place) {
    return Math.min(tall / 6.05, wide / 4.7);
  }

  spots() {
    return {};
  }

  tip(px: number) {
    const { drawn, wait } = this.of(this.picked);
    const [x, y] = pixelOf(
      add(drawn.at, by(UP, 0.62 * Math.max(0.8, drawn.size))),
      px
    );
    return { x, y: y + SINK * px, here: wait <= -0.7 };
  }

  private of(id: CaseId) {
    return this.pods.find((pod) => pod.trouble === id)!;
  }

  private get broken() {
    return this.pods.some((pod) => pod.trouble);
  }

  pick(id: CaseId) {
    this.picked = id;
    this.of(id).beat = MOODS[id].whenPicked;
    if (id === "port") this.knock = 0;
  }

  aim(x: number, y: number) {
    this.look = [x, y];
  }

  hover(pod: Pod | null, side: Vec) {
    this.hovered = pod;
    this.side = side;
  }

  private burst(pod: Pod, power: number, count: number) {
    play("pop");
    const { at } = pod.drawn;
    this.bits.burst(
      { ...pod.drawn, colour: pod.colour },
      unit(at),
      power,
      count
    );
    for (const other of this.pods) {
      if (other === pod) continue;
      const away = less(other.drawn.at, at);
      const far = long(away);
      other.pace = add(
        other.pace,
        by(
          turned(back(this.whole), away),
          (power * 1.5) / (far * (far * far + 0.4))
        )
      );
    }
    pod.size = { now: 0, speed: 0 };
  }

  kill(pod: Pod) {
    if (pod.away > 0) return;
    this.burst(pod, 3.1, 26);
    pod.away = 0.75;
    this.onNews("deleted", pod.name);
  }

  private start(turn: Turn, length: number, from = 0) {
    this.twist = { ...turn, from, now: from, time: 0, length, held: false };
  }

  grab(axis: Axis, layer: number) {
    if (this.twist) return false;
    this.twist = {
      axis,
      layer,
      quarters: 0,
      from: 0,
      now: 0,
      time: 0,
      length: 0,
      held: true,
    };
    return true;
  }

  haul(angle: number) {
    if (this.twist?.held) this.twist.now = angle;
  }

  drop(fling: number) {
    const { twist } = this;
    if (!twist?.held) return;
    const meant = (twist.now + clamp(fling, -0.6, 0.6)) / QUARTER;
    const quarters = Math.sign(meant) * Math.floor(Math.abs(meant) + 0.7);
    this.start({ ...twist, quarters }, 0.34, twist.now);
    if (quarters % 4 !== 0) {
      this.undo.push({ axis: twist.axis, layer: twist.layer, quarters });
      this.onNews("turned", String(this.undo.length));
    }
    this.quiet = 0;
  }

  whirlBy(angle: number, speed: number) {
    this.whirl += angle;
    this.spinning = speed;
    this.quiet = 0;
  }

  private finish(twist: Twist) {
    if (twist.quarters !== 0) play("click");
    const quarters = ((twist.quarters % 4) + 4) % 4;
    if (quarters > 0) {
      const by90 = spin(AXES[twist.axis]!, quarters * QUARTER);
      for (const pod of this.pods) {
        if (!this.inLayer(pod, twist)) continue;
        pod.spot = turned(by90, pod.spot).map(Math.round) as Vec;
        pod.turn = after(by90, pod.turn);
      }
    }
    this.twist = null;
    for (const pod of this.pods) {
      if (pod.trouble === "pending" || Math.random() > 0.7) continue;
      pod.pace = add(pod.pace, by(pod.spot, any(-0.35, 0.2)));
    }
  }

  private inLayer(pod: Pod, { axis, layer }: Turn) {
    return pod.trouble !== "pending" && pod.spot[axis] === layer;
  }

  private direct(dt: number) {
    const { twist } = this;
    if (twist) {
      if (twist.held) return;
      twist.time += dt;
      const goal = twist.quarters * QUARTER;
      const done = twist.time / twist.length;
      const eased = Math.abs(twist.quarters) > 2 ? sweep(done) : swing(done);
      twist.now = mix(twist.from, goal, eased);
      if (done >= 1) this.finish(twist);
      return;
    }
    this.quiet += dt;
    this.idle -= dt;
    const last = this.undo.at(-1);
    if (last && this.quiet > 1.9) {
      this.undo.pop();
      const quarters = (((-last.quarters % 4) + 6) % 4) - 2;
      this.start({ ...last, quarters }, 0.3);
      if (this.undo.length === 0) this.onNews("healed", "");
      return;
    }
    if (last || this.idle > 0 || this.hovered) return;
    this.idle = any(4.2, 6.4);
    const [axis, layer] =
      LONE_TURNS[Math.floor(Math.random() * LONE_TURNS.length)]!;
    this.start({ axis, layer, quarters: Math.random() < 0.5 ? 4 : -4 }, 1.7);
  }

  private act(pod: Pod, trouble: CaseId, dt: number) {
    const { lasts, bursts } = MOODS[trouble];
    pod.beat += dt;
    if (pod.beat > lasts) {
      pod.beat = 0;
      if (bursts) {
        this.burst(pod, bursts.power, bursts.shards);
        pod.away = bursts.away;
      }
    }
    if (trouble !== "image" || !givesUp(pod.beat, dt)) return;
    for (const high of [-0.26, 0, 0.26])
      this.bits.spill(add(pod.drawn.at, [0, high, 0]), pod.colour, 4);
  }

  private throwBall() {
    const { at } = this.of("port").drawn;
    const target = add(at, turned(this.whole, [0, 0, 0.66]));
    const from = add(target, [-3.6, 1.1, 3.2]);
    this.bits.ball(from, throwTo(from, target, 0.85), PAINT.blue, 2.6);
  }

  private bounce() {
    const port = this.of("port");
    const inward = turned(this.whole, [0, 0, 1]);
    for (const bit of this.bits.list) {
      const gap = less(bit.at, port.drawn.at);
      const into = dot(bit.speed, inward);
      if (!bit.ball || into >= 0 || dot(gap, inward) > 0.66 || long(gap) > 1.1)
        continue;
      bit.speed = add(bit.speed, by(inward, -1.55 * into));
      bit.speed[1] = Math.max(bit.speed[1], 1.6);
      port.pace = add(port.pace, [0, 0, -2.6]);
      play("knock");
    }
  }

  step(dt: number) {
    this.direct(dt);
    const { twist } = this;
    this.yaw = near(
      this.yaw,
      REST_YAW + this.look[0] * 0.3 - this.scrolled * 0.9,
      5,
      dt
    );
    this.lean = near(this.lean, this.look[1] * 0.16, 5, dt);
    this.whirl += this.spinning * dt;
    this.spinning = near(this.spinning, 0, 2.2, dt);
    if (this.quiet > 1.6 && Math.abs(this.spinning) < 0.3) {
      const home = Math.round(this.whirl / (Math.PI * 2)) * Math.PI * 2;
      this.whirl = near(this.whirl, home, 2.6, dt);
    }
    this.whole = after(
      spin([1, 0, 0], this.lean),
      spin([0, 1, 0], this.yaw + this.whirl)
    );
    this.knock -= dt;
    if (this.knock <= 0 && this.broken) {
      this.knock = KNOCK;
      this.throwBall();
    }
    for (const pod of this.pods) this.pose(pod, dt, twist);
    this.bits.step(dt);
    if (this.broken) this.bounce();
  }

  private pose(pod: Pod, dt: number, twist: Twist | null) {
    const { trouble } = pod;
    if (trouble) this.act(pod, trouble, dt);
    pod.age += dt;
    if (pod.away > 0) {
      pod.away -= dt;
      if (pod.away <= 0) {
        pod.age = 0;
        if (!trouble) this.onNews("created", pod.name);
      }
    }
    const here = pod.away <= 0;
    const chosen = trouble === this.picked;
    const raised = pod === this.hovered && !chosen && !twist;
    pull(pod.size, here ? 1 : 0, here ? 190 : 900, here ? 13 : 60, dt);
    pull(pod.lift, chosen && here ? 1 : 0, 120, 14, dt);
    pull(pod.rise, raised ? 0.14 : 0, 260, 20, dt);
    const settling = add(by(pod.shove, -210), by(pod.pace, -13));
    pod.pace = add(pod.pace, by(settling, dt));
    pod.shove = add(pod.shove, by(pod.pace, dt));

    const ready = trouble ? 1 : smooth((pod.age - 0.5) / 0.4);
    let body: Body = {
      at: add(
        add(pod.spot, pod.shove),
        add(
          by(turned(pod.turn, pod.out), pod.lift.now),
          by(this.side, pod.rise.now)
        )
      ),
      turn: pod.turn,
      size: Math.max(0, pod.size.now),
      colour: blend(PAINT.yellow, pod.colour, ready),
    };
    if (trouble && here) body = MOODS[trouble].wear(body, pod.beat);
    if (twist && this.inLayer(pod, twist))
      body = this.carried(body, spin(AXES[twist.axis]!, twist.now));
    body =
      trouble === "pending"
        ? this.search(pod, body, twist !== null, dt)
        : this.carried(body, this.whole);
    pod.drawn = pod.wait > -FLIGHT ? this.arrive(pod, body, dt) : body;
  }

  private carried(body: Body, by90: Quat): Body {
    return {
      ...body,
      at: turned(by90, body.at),
      turn: after(by90, body.turn),
    };
  }

  private search(pod: Pod, body: Body, crowded: boolean, dt: number): Body {
    const { x, y, lean, yaw, bumps } = hover(
      pod.beat,
      Math.floor(pod.age / MOODS.pending.lasts)
    );
    pod.rise.now = near(pod.rise.now, crowded ? 0.55 : 0, 7, dt);
    if (bumps)
      for (const other of this.pods)
        if (other.spot[1] === 1 && Math.abs(other.drawn.at[0] - x) < 0.8)
          other.pace = add(other.pace, [0, -0.9, 0]);
    return {
      ...body,
      at: [x + pod.lift.now * 0.15, y + pod.rise.now, 0.1 + pod.lift.now * 0.6],
      turn: after(
        spin([0, 0, 1], lean),
        spin([0, 1, 0], this.yaw + this.whirl + yaw)
      ),
    };
  }

  private arrive(pod: Pod, body: Body, dt: number): Body {
    pod.wait -= dt;
    if (pod.wait <= -FLIGHT) {
      play("click");
      for (const other of this.pods)
        if (long(less(other.spot, pod.spot)) < 1.1)
          other.pace = add(other.pace, by(pod.spot, -0.9));
    }
    const left = (1 - clamp(-pod.wait / FLIGHT)) ** 3;
    const axis = unit([pod.from[2], pod.from[0], 1]);
    return {
      ...body,
      at: add(body.at, by(pod.from, left)),
      turn: after(spin(axis, left * 5), body.turn),
      size: pod.wait > 0 ? 0 : body.size * (1 - left * 0.55),
    };
  }

  paint({ px, origin: [left, above], blocks, stains }: Sheet) {
    const origin: Place = [left, above + SINK * px];
    for (const { drawn, glyph, ink, trouble, beat } of this.pods) {
      const { at, turn, colour, size } = drawn;
      if (size < 0.02) continue;
      const half = HALF * size * px;
      const missing = trouble === "image";
      blocks.push({
        at: by(at, px),
        turn,
        colour,
        glyph,
        ink,
        half: [half, half, half],
        round: ROUND * Math.min(1, size) * px,
        look: missing ? "ghost" : "solid",
        glow: missing ? 0.75 + Math.sin(beat * 3) * 0.25 : 0,
        origin,
      });
      if (!missing) continue;
      layersAt(beat).forEach((inside, layer) => {
        const wide = 0.28 * px * Math.min(1, inside * 3);
        const slid = (1 - swing(inside)) * 1.6;
        if (inside > 0)
          blocks.push({
            at: by(add(at, turned(turn, [slid, layer * 0.27 - 0.27, 0])), px),
            turn,
            colour,
            half: [wide, 0.1 * px, wide],
            round: 0.04 * px,
            look: "rail",
            origin,
          });
      });
    }
    this.bits.paint(px, origin, blocks, stains);
    const [, y, , w] = this.whole;
    stains.push({
      at: by([0.25, FLOOR, -0.3], px),
      origin,
      half: [1.45 * px, 1.45 * px],
      blur: 0.44 * px,
      turn: Math.atan2(2 * y * w, 1 - 2 * y * y),
      dark:
        this.pods.filter((pod) => pod.wait <= -0.6).length / this.pods.length,
    });
  }

  hit(ray: Ray): { pod: Pod; side: Vec } | null {
    let best = Infinity;
    let found: { pod: Pod; side: Vec } | null = null;
    for (const pod of this.pods) {
      const { at, turn, size } = pod.drawn;
      const struck =
        size > 0.4 ? strike(ray, { at, turn, half: HALF * size }) : null;
      if (!struck || struck.far > best) continue;
      best = struck.far;
      const side = turned(back(this.whole), struck.side);
      const most = Math.max(...side.map(Math.abs));
      found = {
        pod,
        side: side.map((value) =>
          Math.abs(value) === most ? Math.sign(value) : 0
        ) as Vec,
      };
    }
    return found;
  }

  hold(side: Vec, dragged: Vec): { axis: Axis; way: Vec } {
    const local = turned(back(this.whole), dragged);
    const choices = ([0, 1, 2] as Axis[])
      .filter((axis) => side[axis] === 0)
      .map((axis) => {
        const way = cross(AXES[axis]!, side);
        return { axis, way, fit: Math.abs(dot(way, local)) };
      })
      .sort((a, b) => b.fit - a.fit);
    const { axis, way } = choices[0]!;
    return { axis, way: turned(this.whole, way) };
  }
}
