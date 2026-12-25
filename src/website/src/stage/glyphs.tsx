import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import type { IconType } from "react-icons";
import { ACROSS, DOWN, PADDED } from "./shaders";

const CELL = 192;

export async function drawGlyphs(icons: readonly IconType[]) {
  const host = document.createElement("div");
  const root = createRoot(host);
  flushSync(() =>
    root.render(
      icons.map((Icon, at) => <Icon key={at} width={CELL} height={CELL} />)
    )
  );
  const pictures = [...host.children].map((mark) => {
    const picture = new Image(CELL, CELL);
    picture.src = `data:image/svg+xml,${encodeURIComponent(
      mark.outerHTML.replaceAll("currentColor", "#fff")
    )}`;
    return picture.decode().then(() => picture);
  });
  const canvas = document.createElement("canvas");
  canvas.width = CELL * ACROSS;
  canvas.height = CELL * DOWN;
  const pen = canvas.getContext("2d", { willReadFrequently: true })!;
  pen.fillRect(0, 0, canvas.width, canvas.height);
  const size = CELL * PADDED;
  const edge = (CELL - size) / 2;
  (await Promise.all(pictures)).forEach((picture, at) =>
    pen.drawImage(
      picture,
      (at % ACROSS) * CELL + edge,
      Math.floor(at / ACROSS) * CELL + edge,
      size,
      size
    )
  );
  root.unmount();
  return canvas;
}
