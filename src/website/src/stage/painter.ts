import { add, by, cross, dot, long, unit, type Quat, type Vec } from "./maths";
import {
  BODY_FRAGMENT,
  BODY_VERTEX,
  FLOOR_FRAGMENT,
  FLOOR_VERTEX,
  MOST_BALLS,
  SHADE_FRAGMENT,
  SHADE_VERTEX,
} from "./shaders";

export type Place = readonly [number, number];

export type Block = {
  at: Vec;
  turn: Quat;
  half: Vec;
  round: number;
  colour: Vec;
  origin: Place;
  glow?: number;
  glyph?: number;
  ink?: number;
  look?: "solid" | "ghost" | "ball" | "rail";
  chip?: boolean;
};

export type Stain = {
  at: Vec;
  origin: Place;
  half: Place;
  blur: number;
  turn: number;
  dark: number;
};

type Frame = {
  blocks: Block[];
  stains: Stain[];
  size: Place;
  corner: Place;
  night: boolean;
};

const PITCH = 0.43;
export const UP: Vec = [0, Math.cos(PITCH), -Math.sin(PITCH)];
export const AHEAD: Vec = [0, -Math.sin(PITCH), -Math.cos(PITCH)];
const SUN = unit([-0.42, 1, 0.62]);
const SUN_X = unit(cross([0, 1, 0], SUN));
const SUN_Y = cross(SUN, SUN_X);

const LOOKS = { solid: 0, ghost: 1, ball: 2, rail: 3 };
const FLOATS = 20;
const STAIN_FLOATS = 10;
const SHADE_SIZE = 2048;
const MOST = 700;

const DAY = {
  uKey: [1, 0.98, 0.94],
  uSky: [0.66, 0.69, 0.76],
  uFloor: [0.38, 0.4, 0.46],
  uTint: [0.1, 0.17, 0.42],
  dark: 0.36,
};
const NIGHT = {
  uKey: [0.92, 0.92, 0.95],
  uSky: [0.52, 0.56, 0.68],
  uFloor: [0.14, 0.15, 0.2],
  uTint: [0, 0, 0],
  dark: 0.6,
};

export const linear = (hex: string): Vec =>
  [1, 3, 5].map((from) => {
    const value = parseInt(hex.slice(from, from + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  }) as Vec;

function boxMesh(bend: number, flat: number) {
  const corner: number[] = [];
  const out: number[] = [];
  const face: number[] = [];
  const index: number[] = [];
  const line: Place[] = [];
  const lean = (step: number) => Math.tan((step / bend) * (Math.PI / 4));
  for (let step = bend; step >= 0; step -= 1) line.push([-1, -lean(step)]);
  for (let part = 1; part < flat; part += 1)
    line.push([(part / flat) * 2 - 1, 0]);
  for (let step = 0; step <= bend; step += 1) line.push([1, lean(step)]);
  const sides: [Vec, Vec, Vec][] = [
    [
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
    ],
    [
      [-1, 0, 0],
      [0, 1, 0],
      [0, 0, -1],
    ],
    [
      [0, 0, -1],
      [0, 1, 0],
      [1, 0, 0],
    ],
    [
      [0, 0, 1],
      [0, 1, 0],
      [-1, 0, 0],
    ],
    [
      [1, 0, 0],
      [0, 0, -1],
      [0, 1, 0],
    ],
    [
      [1, 0, 0],
      [0, 0, 1],
      [0, -1, 0],
    ],
  ];
  sides.forEach(([u, v, w], side) => {
    const first = face.length;
    for (const [down, tiltV] of line)
      for (const [along, tiltU] of line) {
        corner.push(...add(add(by(u, along), by(v, down)), w));
        out.push(...unit(add(add(by(u, tiltU), by(v, tiltV)), w)));
        face.push(side);
      }
    const wide = line.length;
    for (let row = 0; row < wide - 1; row += 1)
      for (let col = 0; col < wide - 1; col += 1) {
        const a = first + row * wide + col;
        index.push(a, a + 1, a + wide + 1, a, a + wide + 1, a + wide);
      }
  });
  return { corner, out, face, index };
}

export class Painter {
  private readonly gl: WebGL2RenderingContext;
  private readonly programs: WebGLProgram[] = [];
  private readonly body;
  private readonly shade;
  private readonly floor;
  private readonly meshes;
  private readonly things: WebGLBuffer;
  private readonly spots: WebGLBuffer;
  private readonly floorShape: WebGLVertexArrayObject;
  private readonly shadeFrame: WebGLFramebuffer;
  private readonly shadeMap: WebGLTexture;
  private readonly glyphs: WebGLTexture;
  private readonly data = new Float32Array(MOST * FLOATS);
  private readonly spotData = new Float32Array(160 * STAIN_FLOATS);

  constructor(gl: WebGL2RenderingContext, atlas: HTMLCanvasElement) {
    this.gl = gl;
    this.body = this.program(BODY_VERTEX, BODY_FRAGMENT);
    this.shade = this.program(SHADE_VERTEX, SHADE_FRAGMENT);
    this.floor = this.program(FLOOR_VERTEX, FLOOR_FRAGMENT);
    this.things = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.things);
    gl.bufferData(gl.ARRAY_BUFFER, this.data.byteLength, gl.DYNAMIC_DRAW);
    this.meshes = { fine: this.shape(4, 3), rough: this.shape(1, 1) };
    this.spots = gl.createBuffer();
    this.floorShape = this.floorQuads();

    this.shadeMap = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.shadeMap);
    gl.texStorage2D(
      gl.TEXTURE_2D,
      1,
      gl.DEPTH_COMPONENT24,
      SHADE_SIZE,
      SHADE_SIZE
    );
    const set = (key: number, value: number) =>
      gl.texParameteri(gl.TEXTURE_2D, key, value);
    set(gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
    set(gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL);
    set(gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    set(gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    set(gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    set(gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.shadeFrame = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.shadeFrame);
    gl.framebufferTexture2D(
      gl.FRAMEBUFFER,
      gl.DEPTH_ATTACHMENT,
      gl.TEXTURE_2D,
      this.shadeMap,
      0
    );
    gl.drawBuffers([gl.NONE]);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    this.glyphs = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.glyphs);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, gl.RED, gl.UNSIGNED_BYTE, atlas);
    gl.generateMipmap(gl.TEXTURE_2D);
    set(gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    const fine = gl.getExtension("EXT_texture_filter_anisotropic");
    if (fine) set(fine.TEXTURE_MAX_ANISOTROPY_EXT, 8);
  }

  async ready() {
    const { gl, programs } = this;
    const later = gl.getExtension("KHR_parallel_shader_compile");
    const waiting = () =>
      later &&
      !programs.every((item) =>
        gl.getProgramParameter(item, later.COMPLETION_STATUS_KHR)
      );
    while (waiting()) await new Promise((next) => setTimeout(next, 16));
    for (const item of programs) {
      if (gl.getProgramParameter(item, gl.LINK_STATUS)) continue;
      const said = gl.getAttachedShaders(item) ?? [];
      throw new Error(
        said.map((shader) => gl.getShaderInfoLog(shader)).join("\n")
      );
    }
    return this;
  }

  private program(vertex: string, fragment: string) {
    const { gl } = this;
    const made = gl.createProgram();
    for (const [kind, text] of [
      [gl.VERTEX_SHADER, vertex],
      [gl.FRAGMENT_SHADER, fragment],
    ] as const) {
      const shader = gl.createShader(kind)!;
      gl.shaderSource(shader, text);
      gl.compileShader(shader);
      gl.attachShader(made, shader);
    }
    gl.linkProgram(made);
    this.programs.push(made);
    const spots = new Map<string, WebGLUniformLocation | null>();
    const at = (name: string) => {
      if (!spots.has(name)) spots.set(name, gl.getUniformLocation(made, name));
      return spots.get(name)!;
    };
    return { made, at };
  }

  private shape(bend: number, flat: number) {
    const { gl } = this;
    const { corner, out, face, index } = boxMesh(bend, flat);
    const own = gl.createVertexArray();
    gl.bindVertexArray(own);
    [corner, out, face].forEach((values, at) => {
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(values), gl.STATIC_DRAW);
      gl.enableVertexAttribArray(at);
      gl.vertexAttribPointer(at, at === 2 ? 1 : 3, gl.FLOAT, false, 0, 0);
    });
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(
      gl.ELEMENT_ARRAY_BUFFER,
      new Uint16Array(index),
      gl.STATIC_DRAW
    );
    for (let at = 3; at < 9; at += 1) {
      gl.enableVertexAttribArray(at);
      gl.vertexAttribDivisor(at, 1);
    }
    gl.bindVertexArray(null);
    return { own, count: index.length };
  }

  private floorQuads() {
    const { gl } = this;
    const own = gl.createVertexArray();
    gl.bindVertexArray(own);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
      gl.STATIC_DRAW
    );
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.spots);
    gl.bufferData(gl.ARRAY_BUFFER, this.spotData.byteLength, gl.DYNAMIC_DRAW);
    [4, 4, 2].forEach((size, at) => {
      gl.enableVertexAttribArray(at + 1);
      gl.vertexAttribPointer(
        at + 1,
        size,
        gl.FLOAT,
        false,
        STAIN_FLOATS * 4,
        at * 16
      );
      gl.vertexAttribDivisor(at + 1, 1);
    });
    gl.bindVertexArray(null);
    return own;
  }

  private run(mesh: "fine" | "rough", from: number, count: number) {
    if (count === 0) return;
    const { gl } = this;
    const { own, count: corners } = this.meshes[mesh];
    gl.bindVertexArray(own);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.things);
    let skip = from * FLOATS * 4;
    [3, 4, 4, 4, 4, 1].forEach((size, at) => {
      gl.vertexAttribPointer(at + 3, size, gl.FLOAT, false, FLOATS * 4, skip);
      skip += size * 4;
    });
    gl.drawElementsInstanced(
      gl.TRIANGLES,
      corners,
      gl.UNSIGNED_SHORT,
      0,
      count
    );
  }

  draw({ blocks, stains, size, corner, night }: Frame) {
    const { gl, data, spotData } = this;
    const order = [
      blocks.filter((item) => item.look !== "ghost" && !item.chip),
      blocks.filter((item) => item.look !== "ghost" && item.chip),
      blocks.filter((item) => item.look === "ghost"),
    ];
    const all = order.flat().slice(0, MOST);
    all.forEach((item, at) => {
      data.set(item.at, at * FLOATS);
      data.set(item.turn, at * FLOATS + 3);
      data.set(item.half, at * FLOATS + 7);
      data[at * FLOATS + 10] = item.round;
      data.set(item.colour, at * FLOATS + 11);
      data[at * FLOATS + 14] = item.glow ?? 0;
      data.set(item.origin, at * FLOATS + 15);
      data[at * FLOATS + 17] = item.glyph ?? -1;
      data[at * FLOATS + 18] = LOOKS[item.look ?? "solid"];
      data[at * FLOATS + 19] = item.ink ?? 1;
    });
    gl.bindBuffer(gl.ARRAY_BUFFER, this.things);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, data, 0, all.length * FLOATS);

    const world = (item: { at: Vec; origin: Place }): Vec =>
      add(add(item.at, [item.origin[0], 0, 0]), by(UP, -item.origin[1]));
    const fine = order[0]!.length;
    const rough = order[1]!.length;
    let box = [1e9, 1e9, -1e9, -1e9, 1e9, -1e9];
    for (const item of all.slice(0, fine + rough)) {
      const at = world(item);
      const wide = long(item.half);
      const [x, y, z] = [dot(at, SUN_X), dot(at, SUN_Y), dot(at, SUN)];
      box = [
        Math.min(box[0]!, x - wide),
        Math.min(box[1]!, y - wide),
        Math.max(box[2]!, x + wide),
        Math.max(box[3]!, y + wide),
        Math.min(box[4]!, z - wide),
        Math.max(box[5]!, z + wide),
      ];
    }
    const [x0, y0, x1, y1, z0, z1] = box as [
      number,
      number,
      number,
      number,
      number,
      number,
    ];
    const half = Math.max(64, Math.ceil(Math.max(x1 - x0, y1 - y0) / 128) * 64);
    const texel = (half * 2) / SHADE_SIZE;
    const snap = (value: number) => Math.round(value / texel) * texel;
    const patch = [snap((x0 + x1) / 2), snap((y0 + y1) / 2), half, half];
    const deep = [(z0 + z1) / 2, Math.max(1, (z1 - z0) / 2 + 4)];
    const light = night ? NIGHT : DAY;

    const camera = (program: ReturnType<Painter["program"]>) => {
      gl.useProgram(program.made);
      gl.uniform2f(program.at("uSize"), size[0], size[1]);
      gl.uniform2f(program.at("uCorner"), corner[0], corner[1]);
      gl.uniform3fv(program.at("uUp"), UP);
      gl.uniform3fv(program.at("uAhead"), AHEAD);
    };
    const lit = (program: ReturnType<Painter["program"]>) => {
      gl.uniform3fv(program.at("uSunX"), SUN_X);
      gl.uniform3fv(program.at("uSunY"), SUN_Y);
      gl.uniform3fv(program.at("uSun"), SUN);
      gl.uniform4fv(program.at("uPatch"), patch);
      gl.uniform2fv(program.at("uDeep"), deep);
    };

    gl.enable(gl.CULL_FACE);
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.shadeFrame);
    gl.viewport(0, 0, SHADE_SIZE, SHADE_SIZE);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.POLYGON_OFFSET_FILL);
    gl.polygonOffset(1.6, 2);
    camera(this.shade);
    lit(this.shade);
    this.run("fine", 0, fine);
    this.run("rough", fine, rough);
    gl.disable(gl.POLYGON_OFFSET_FILL);

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    if (stains.length > 0) {
      stains.slice(0, 160).forEach((stain, at) => {
        spotData.set(stain.at, at * STAIN_FLOATS);
        spotData[at * STAIN_FLOATS + 3] = stain.dark * light.dark;
        spotData.set(stain.half, at * STAIN_FLOATS + 4);
        spotData[at * STAIN_FLOATS + 6] = stain.blur;
        spotData[at * STAIN_FLOATS + 7] = stain.turn;
        spotData.set(stain.origin, at * STAIN_FLOATS + 8);
      });
      gl.bindBuffer(gl.ARRAY_BUFFER, this.spots);
      gl.bufferSubData(
        gl.ARRAY_BUFFER,
        0,
        spotData,
        0,
        Math.min(160, stains.length) * STAIN_FLOATS
      );
      gl.enable(gl.BLEND);
      gl.disable(gl.CULL_FACE);
      gl.disable(gl.DEPTH_TEST);
      camera(this.floor);
      gl.uniform3fv(this.floor.at("uTint"), light.uTint);
      gl.bindVertexArray(this.floorShape);
      gl.drawArraysInstanced(
        gl.TRIANGLE_STRIP,
        0,
        4,
        Math.min(160, stains.length)
      );
      gl.enable(gl.CULL_FACE);
      gl.enable(gl.DEPTH_TEST);
      gl.disable(gl.BLEND);
    }

    camera(this.body);
    lit(this.body);
    const { body } = this;
    for (const key of ["uKey", "uSky", "uFloor"] as const)
      gl.uniform3fv(body.at(key), light[key]);
    gl.uniform1f(body.at("uGloss"), night ? 0.55 : 1);
    gl.uniform1f(body.at("uTexel"), 1 / texel / SHADE_SIZE);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.glyphs);
    gl.uniform1i(body.at("uGlyphs"), 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.shadeMap);
    gl.uniform1i(body.at("uShade"), 1);
    gl.activeTexture(gl.TEXTURE0);
    const balls = order[0]!
      .filter((item) => (item.look ?? "solid") === "solid")
      .slice(0, MOST_BALLS);
    gl.uniform1i(body.at("uCount"), balls.length);
    if (balls.length > 0)
      gl.uniform4fv(
        body.at("uBalls"),
        balls.flatMap((item) => [...world(item), Math.min(...item.half) * 1.12])
      );
    this.run("fine", 0, fine);
    this.run("rough", fine, rough);

    if (order[2]!.length > 0) {
      gl.enable(gl.BLEND);
      gl.disable(gl.CULL_FACE);
      gl.depthMask(false);
      this.run("fine", fine + rough, all.length - fine - rough);
      gl.depthMask(true);
      gl.enable(gl.CULL_FACE);
      gl.disable(gl.BLEND);
    }
    gl.bindVertexArray(null);
  }
}
