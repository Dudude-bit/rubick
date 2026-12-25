import { writeFileSync } from "node:fs";
import { join } from "node:path";

let opened = null;

async function open({ send, scratch }) {
  const { outputs } = await Bun.build({
    entrypoints: [join(import.meta.dirname, "page.ts")],
    target: "browser",
  });
  const page = join(scratch, "still.html");
  const code = (await outputs[0].text()).replaceAll("</script", "<\\/script");
  writeFileSync(
    page,
    `<!doctype html><meta charset="utf-8"><script type="module">${code}</script>`
  );
  await send("Page.navigate", { url: `file://${page}` });
  await send("Runtime.evaluate", {
    expression:
      "new Promise((done) => { const look = () => window.still ? done() : setTimeout(look, 20); look(); })",
    awaitPromise: true,
  });
}

export async function cubeStill(
  chrome,
  { width, height, px, shift = 0, night }
) {
  opened ??= open(chrome);
  await opened;
  const { result, exceptionDetails } = await chrome.send("Runtime.evaluate", {
    expression: `window.still(${width}, ${height}, ${px}, ${shift}, ${night})`,
    awaitPromise: true,
    returnByValue: true,
  });
  if (exceptionDetails)
    throw new Error(exceptionDetails.exception?.description ?? "no still");
  const { picture, tip } = result.value;
  return { picture: Buffer.from(picture.split(",")[1], "base64"), tip };
}
