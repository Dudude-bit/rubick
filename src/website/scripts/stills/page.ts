import { drawGlyphs } from "../../src/stage/glyphs";
import { GLYPHS } from "../../src/stage/cast";
import { Cube } from "../../src/stage/cube";
import { Painter, type Block, type Stain } from "../../src/stage/painter";

const SEED = 11;
const MOMENT = 3.4;

export type Still = { picture: string; tip: [number, number] };

declare global {
  interface Window {
    still: (
      width: number,
      height: number,
      px: number,
      shift: number,
      night: boolean
    ) => Promise<Still>;
  }
}

window.still = async (width, height, px, shift, night) => {
  let seed = SEED;
  Math.random = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const gl = canvas.getContext("webgl2", {
    antialias: true,
    preserveDrawingBuffer: true,
  })!;
  const painter = await new Painter(gl, await drawGlyphs(GLYPHS)).ready();
  const cube = new Cube();
  for (let time = 0; time < MOMENT; time += 1 / 120) cube.step(1 / 120);
  const blocks: Block[] = [];
  const stains: Stain[] = [];
  cube.paint({
    px,
    origin: [width / 2 + shift, height / 2],
    night,
    blocks,
    stains,
  });
  painter.draw({
    blocks,
    stains,
    size: [width, height],
    corner: [0, 0],
    night,
  });
  const { x, y } = cube.tip(px);
  return { picture: canvas.toDataURL("image/png"), tip: [x / px, y / px] };
};
