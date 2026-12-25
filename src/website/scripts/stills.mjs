import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openChrome } from "./chrome.mjs";
import { cubeStill } from "./stills/shoot.mjs";

const IMAGES = resolve(import.meta.dirname, "../public/images");
const PX = 170;
const SIZE = { width: 6.6 * PX, height: 7.4 * PX, px: PX };

const chrome = await openChrome(SIZE.width, SIZE.height);
for (const night of [false, true]) {
  const { picture, tip } = await cubeStill(chrome, { ...SIZE, night });
  const png = join(chrome.scratch, "cube.png");
  const avif = join(IMAGES, `cube-${night ? "dark" : "light"}.avif`);
  writeFileSync(png, picture);
  execFileSync("magick", [png, "-quality", "62", avif]);
  console.log("wrote", avif, "tip", tip.map((side) => side.toFixed(3)).join());
}
process.exit();
