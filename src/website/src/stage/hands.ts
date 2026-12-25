import type { CaseId } from "../live/cases";
import { SINK, type Cube } from "./cube";
import { add, by, clamp, dot, type Vec } from "./maths";
import { UP, type Place } from "./painter";
import { rayThrough } from "./rays";

type Held = {
  id: number;
  start: Place;
  last: Place;
  at: number;
  speed: number;
  side: Vec | null;
  way: Place | null;
  layer: Vec;
  moved: boolean;
};

const SLACK = 7;

export class Hands {
  onPick: (id: CaseId) => void = () => {};
  private held: Held | null = null;

  constructor(
    private readonly cube: Cube,
    private readonly element: HTMLElement,
    private readonly stir: () => void,
    signal: AbortSignal
  ) {
    const options = { passive: true, signal };
    element.addEventListener("pointerdown", (event) => this.press(event), {
      signal,
    });
    window.addEventListener(
      "pointermove",
      (event) => this.move(event),
      options
    );
    window.addEventListener("pointerup", (event) => this.leave(event), options);
    window.addEventListener(
      "pointercancel",
      (event) => this.leave(event),
      options
    );
  }

  private look({ clientX, clientY }: PointerEvent) {
    const { left, top, width, height } = this.element.getBoundingClientRect();
    const px = this.cube.unit([width, height]);
    const x = clientX - left - width / 2;
    const y = clientY - top - height / 2 - SINK * px;
    return { px, x, y, hit: this.cube.hit(rayThrough(x, y, px)) };
  }

  private press(event: PointerEvent) {
    if (event.button !== 0 || this.held) return;
    if (event.pointerType === "mouse") event.preventDefault();
    const { hit } = this.look(event);
    const twists = hit && hit.pod.trouble !== "pending";
    this.held = {
      id: event.pointerId,
      start: [event.clientX, event.clientY],
      last: [event.clientX, event.clientY],
      at: event.timeStamp,
      speed: 0,
      side: twists ? hit.side : null,
      layer: twists ? hit.pod.spot : [0, 0, 0],
      way: null,
      moved: false,
    };
  }

  private move(event: PointerEvent) {
    if (this.held?.id === event.pointerId) return this.drag(event, this.held);
    if (event.pointerType === "touch") return;
    const { cube, element } = this;
    const { x, y, hit } = this.look(event);
    cube.aim(
      clamp(x / window.innerWidth, -1, 1),
      clamp(y / window.innerHeight, -1, 1)
    );
    const over = element.contains(event.target as Node) ? hit : null;
    cube.hover(over?.pod ?? null, over?.side ?? [0, 0, 1]);
    element.style.cursor = over ? "pointer" : "";
  }

  private seize(held: Held, dx: number, dy: number) {
    const { cube } = this;
    held.moved = true;
    cube.hover(null, [0, 0, 1]);
    if (!held.side) return;
    const { axis, way } = cube.hold(held.side, add([dx, 0, 0], by(UP, -dy)));
    const flat: Place = [way[0], -dot(way, UP)];
    const size = Math.hypot(...flat) || 1;
    if (cube.grab(axis, Math.round(held.layer[axis])))
      held.way = [flat[0] / size, flat[1] / size];
  }

  private drag(event: PointerEvent, held: Held) {
    const { cube } = this;
    this.stir();
    const { px } = this.look(event);
    const dx = event.clientX - held.start[0];
    const dy = event.clientY - held.start[1];
    if (!held.moved && Math.hypot(dx, dy) < SLACK) return;
    if (!held.moved) this.seize(held, dx, dy);
    const spent = Math.max(1, event.timeStamp - held.at) / 1000;
    const step: Place = [
      event.clientX - held.last[0],
      event.clientY - held.last[1],
    ];
    held.last = [event.clientX, event.clientY];
    held.at = event.timeStamp;
    if (held.way) {
      const [x, y] = held.way;
      const reach = px * 1.5;
      held.speed = (step[0] * x + step[1] * y) / spent / reach;
      cube.haul((dx * x + dy * y) / reach);
    } else {
      const angle = step[0] / (px * 1.9);
      cube.whirlBy(angle, angle / spent);
    }
  }

  private leave(event: PointerEvent) {
    const { cube, held } = this;
    if (held?.id !== event.pointerId) return;
    this.held = null;
    this.stir();
    if (held.way) return cube.drop(held.speed * 0.12);
    if (held.moved || event.type === "pointercancel") return;
    const { hit } = this.look(event);
    if (hit?.pod.trouble) this.onPick(hit.pod.trouble);
    else if (hit) cube.kill(hit.pod);
  }
}
