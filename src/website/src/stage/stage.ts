import { GLYPHS, LOGO } from "./cast";
import { Claw } from "./claw";
import { Cube } from "./cube";
import { drawGlyphs } from "./glyphs";
import { Hands } from "./hands";
import { Painter, type Block, type Place, type Stain } from "./painter";
import { pixelOf, rayThrough } from "./rays";
import { Run } from "./run";
import type { Scene } from "./scene";

type Anchor = {
  scene: Scene;
  element: HTMLElement;
  middle: Place;
  size: Place;
  px: number;
  begun: boolean;
};

const MARGIN = 0.12;
const PIXELS = 5.6e6;
const SLOW = 1 / 38;
const SAMPLE = 45;
const CUT = 0.75;
const STEP = 1 / 100;
const LEAP = 0.05;
const STIR = 2.4;

export class Stage {
  readonly cube = new Cube();
  readonly run = new Run();
  readonly claw = new Claw();
  readonly logo = new Cube(LOGO, true);
  hands: Hands | null = null;
  bubble: HTMLElement | null = null;

  private readonly anchors = new Map<Scene, Anchor>();
  private readonly night = window.matchMedia("(prefers-color-scheme: dark)");
  private readonly gone = new AbortController();
  private readonly shape = new ResizeObserver(() => this.measure());
  private size: Place = [0, 0];
  private frame = 0;
  private last = 0;
  private rough = 1;
  private times: number[] = [];
  private before = 0;
  private fixed = false;
  private paused = false;
  private stirred = 0;

  static async open(canvas: HTMLCanvasElement) {
    const gl = canvas.getContext("webgl2", {
      antialias: true,
      failIfMajorPerformanceCaveat: true,
    });
    if (!gl) return null;
    const painter = new Painter(gl, await drawGlyphs(GLYPHS));
    return new Stage(canvas, await painter.ready());
  }

  private constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly painter: Painter
  ) {
    const options = { passive: true, signal: this.gone.signal };
    window.addEventListener("scroll", () => this.wake(), options);
    window.addEventListener("resize", () => this.measure(), options);
    this.night.addEventListener("change", () => this.wake(), options);
    this.shape.observe(document.body);
  }

  close() {
    this.gone.abort();
    this.shape.disconnect();
    cancelAnimationFrame(this.frame);
  }

  pause(paused: boolean) {
    this.paused = paused;
    this.stirred = 0;
    this.wake();
  }

  stir() {
    this.stirred = performance.now() + STIR * 1000;
    this.wake();
  }

  place(scene: Scene, element: HTMLElement) {
    const leaving = new AbortController();
    const { signal } = leaving;
    this.gone.signal.addEventListener("abort", () => leaving.abort());
    this.anchors.set(scene, {
      scene,
      element,
      middle: [0, 0],
      size: [1, 1],
      px: 1,
      begun: !scene.waits,
    });
    if (scene instanceof Cube) {
      const hands = new Hands(scene, element, () => this.stir(), signal);
      if (scene === this.cube) this.hands = hands;
    }
    if (scene === this.run)
      element.addEventListener("click", (event) => this.tap(event), {
        signal,
      });
    this.shape.observe(element);
    this.measure();
    return () => {
      leaving.abort();
      this.shape.unobserve(element);
      this.anchors.delete(scene);
    };
  }

  private tap(event: MouseEvent) {
    const { middle, px } = this.anchors.get(this.run)!;
    const x = event.clientX - middle[0];
    const y = event.clientY + window.scrollY - middle[1];
    this.run.tap(rayThrough(x, y, px));
  }

  private measure() {
    const { canvas } = this;
    const wide = document.documentElement.clientWidth;
    const high = Math.max(
      wide === this.size[0] ? this.size[1] : 0,
      Math.round(window.innerHeight * (1 + MARGIN * 2))
    );
    const sharp =
      this.rough *
      Math.min(window.devicePixelRatio, 2, Math.sqrt(PIXELS / (wide * high)));
    const [width, height] = [wide, high].map((side) =>
      Math.round(side * sharp)
    );
    this.size = [wide, high];
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width!;
      canvas.height = height!;
      canvas.style.height = `${high}px`;
    }
    for (const anchor of this.anchors.values()) {
      const box = anchor.element.getBoundingClientRect();
      anchor.size = [box.width, box.height];
      anchor.middle = [
        box.left + box.width / 2,
        box.top + window.scrollY + box.height / 2,
      ];
      anchor.px = anchor.scene.unit(anchor.size);
      this.label(anchor);
    }
    this.wake();
  }

  private label({ scene, element, size, px }: Anchor) {
    const spots = scene.spots();
    for (const label of element.querySelectorAll<HTMLElement>("[data-spot]")) {
      const [x, y] = pixelOf(spots[label.dataset.spot!]!, px);
      label.style.left = `${(x + size[0] / 2).toFixed(1)}px`;
      label.style.top = `${(y + size[1] / 2).toFixed(1)}px`;
    }
  }

  private wake() {
    if (this.frame) return;
    this.last = performance.now();
    this.next();
  }

  private next() {
    this.frame = requestAnimationFrame((now) => this.tick(now));
  }

  private inSight({ middle, size }: Anchor) {
    const half = size[1] * 0.75;
    const top = window.scrollY;
    return (
      middle[1] + half > top && middle[1] - half < top + window.innerHeight
    );
  }

  private tick(now: number) {
    this.frame = 0;
    const passed = Math.max(0, now - this.last) / 1000;
    this.last = now;
    const seen = [...this.anchors.values()].filter((item) =>
      this.inSight(item)
    );
    this.canvas.style.visibility = seen.length > 0 ? "visible" : "hidden";
    if (seen.length === 0) return;
    const blocks: Block[] = [];
    const stains: Stain[] = [];
    const night = this.night.matches;
    const still = this.paused && now > this.stirred;
    const moved = still ? 0 : Math.min(passed, LEAP);
    const steps = Math.ceil(moved / STEP);
    const line = window.scrollY + window.innerHeight * 0.72;
    this.cube.scrolled = window.scrollY / window.innerHeight;
    for (const anchor of seen) {
      const { scene, middle, size, px } = anchor;
      anchor.begun ||= middle[1] - size[1] / 2 < line;
      if (!anchor.begun) continue;
      for (let step = 0; step < steps; step += 1) scene.step(moved / steps);
      scene.paint({ px, origin: middle, night, blocks, stains });
      if (scene.settled) anchor.element.dataset.ready = "";
      if (scene === this.cube) this.point(anchor);
    }
    const top = window.scrollY - this.size[1] * MARGIN;
    this.canvas.style.transform = `translate3d(0, ${top}px, 0)`;
    this.painter.draw({
      blocks,
      stains,
      size: this.size,
      corner: [0, top],
      night,
    });
    this.pace(passed);
    if (!still) this.next();
  }

  private point({ size, px }: Anchor) {
    const { bubble } = this;
    if (!bubble) return;
    const { x, y, here } = this.cube.tip(px);
    bubble.style.setProperty("--x", `${(x + size[0] / 2).toFixed(1)}px`);
    bubble.style.setProperty("--y", `${(y + size[1] / 2).toFixed(1)}px`);
    bubble.dataset.here = String(here);
  }

  private pace(passed: number) {
    if (this.fixed || passed > 0.25) return;
    this.times.push(passed);
    if (this.times.length < SAMPLE) return;
    const mean = this.times.reduce((sum, time) => sum + time, 0) / SAMPLE;
    this.times = [];
    const helped = mean < this.before * 0.85;
    if (this.before > 0 && !helped) {
      this.rough /= CUT;
      this.fixed = true;
    } else {
      this.before = mean > SLOW && this.rough > 0.5 ? mean : 0;
      if (this.before === 0) return;
      this.rough *= CUT;
    }
    this.measure();
  }
}
