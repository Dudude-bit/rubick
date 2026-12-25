import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  LuBell,
  LuCamera,
  LuChartColumn,
  LuCreditCard,
  LuDatabase,
  LuGift,
  LuGlobe,
  LuHeart,
  LuImage,
  LuLock,
  LuMail,
  LuMap,
  LuMessageCircle,
  LuMusic,
  LuPackage,
  LuPlug,
  LuReceipt,
  LuSearch,
  LuShoppingCart,
  LuStar,
  LuStore,
  LuTag,
  LuTruck,
  LuUserRound,
  LuUsers,
} from "react-icons/lu";
import { SiArgo } from "react-icons/si";
import { LANGS, TEXT } from "../src/lib/lang.ts";
import { cardOf, PAGES, RIVALS } from "../src/lib/site.ts";

const CHROMIUM = process.env.CHROMIUM ?? "/usr/bin/chromium";
const ROOT = resolve(import.meta.dirname, "..");
const FONTS = `${ROOT}/node_modules/@fontsource-variable`;

const face = (family, file, range) =>
  `@font-face{font-family:${family};font-weight:300 900;src:url("file://${FONTS}/${file}-wght-normal.woff2");unicode-range:${range}}`;
const LATIN = "U+0000-00FF,U+2000-206F";
const CYRILLIC = "U+0400-045F,U+2116";

const GREEN = "#18b26b";
const RED = "#f8484e";
const BLUE = "#3b7cff";
const ORANGE = "#ef7b4d";
const NIGHT = "#14171d";

const RIVAL_LOOKS = {
  radar: `background:${BLUE}`,
  headlamp: "background:#ffc82c;color:#3d2b00",
  k9s: "background:#ff7a1f",
  lens: "background:#1f9ab8",
};

const icon = (Icon) => renderToStaticMarkup(createElement(Icon));

const tile = (Icon, fill, size, style = "") =>
  `<span class="tile" style="width:${size}px;height:${size}px;font-size:${size / 2}px;background:${fill};${style}">${icon(Icon)}</span>`;

const mark = (size, wrong = RED, right = GREEN) =>
  `<svg width="${size}" height="${size}" viewBox="0 0 17 17">${[0, 1, 2]
    .flatMap((row) =>
      [0, 1, 2].map(
        (col) =>
          `<rect x="${col * 6}" y="${row * 6}" width="5" height="5" rx="1.1" fill="${row === 1 && col === 1 ? wrong : right}"/>`
      )
    )
    .join("")}</svg>`;

const SERVICES = [
  LuStore,
  LuSearch,
  LuTruck,
  LuMail,
  LuDatabase,
  LuTag,
  LuGlobe,
  LuBell,
  LuUsers,
  LuCreditCard,
  LuImage,
  LuStar,
  LuPackage,
  LuChartColumn,
  LuMessageCircle,
  LuHeart,
  LuPlug,
  LuReceipt,
  LuGift,
  LuMap,
  LuCamera,
  LuMusic,
];
const GREENS = [GREEN, "#15a462", "#1cbd73", "#149a5c"];
const ACROSS = 9;
const DOWN = 7;
const HOLE = { row: 3, column: 3 };

const broken = (style) =>
  `<div class="broken" style="${style}">${tile(LuShoppingCart, RED, 132)}<b>!</b></div>`;

const wall = `<div class="wall faded">${Array.from(
  { length: ACROSS * DOWN },
  (_, at) =>
    at === HOLE.row * ACROSS + HOLE.column
      ? "<i></i>"
      : tile(SERVICES[(at * 7) % SERVICES.length], GREENS[(at * 5) % 4], 132)
).join(
  ""
)}</div><div class="wall">${broken(`grid-area:${HOLE.row + 1}/${HOLE.column + 1}`)}</div>`;

const title = (words, size, width) =>
  `<h1 style="font-size:${size}px;width:${width}px">${words}</h1>`;

const LOW = 508;
const HIGH = 342;
const RISE = 196;
const FALL = 716;

const run = (path, colour, floor = "") =>
  `${floor && `<path d="${path}${floor}Z" fill="${colour}" opacity=".17"/>`}<path d="${path}" fill="none" stroke="${colour}" stroke-width="18" stroke-linejoin="round" stroke-linecap="round"/>`;

const chart = `<svg class="chart" width="1200" height="630">${run(`M-20 ${LOW}H${RISE}V${HIGH}H${FALL}`, BLUE, "V640H-20")}${run(`M${FALL} ${LOW}H1220`, ORANGE, `V640H${FALL}`)}${run(`M${FALL} ${HIGH}V${LOW}`, ORANGE)}</svg>`;

const pin = (Icon, fill, x, y, says) =>
  `${tile(Icon, fill, 144, `position:absolute;left:${x - 72}px;top:${y - 72}px;box-shadow:0 0 0 12px ${NIGHT}`)}<p class="tag" style="left:${x + 104}px;top:${y + 26}px">${says}</p>`;

const CARDS = {
  "/": (headline, _, ru) =>
    `${wall}${title(headline, ru ? 78 : 98, 620)}<p class="says"><em>FATAL:</em> PAYMENT_KEY is not set</p>`,
  "/compare": (headline, { matrix, compare }, ru) =>
    `${title(headline, ru ? 66 : 70, 900)}${broken("position:absolute;right:96px;top:84px;rotate:-14deg")}<div class="talk">${compare.cases[0].answers
      .map(
        ({ who }, at) =>
          `<p><b>${who}</b>${at === 3 ? "FATAL: PAYMENT_KEY is not set" : matrix.rows[0].cells[at]}</p>`
      )
      .join("")}</div>`,
  "/delivery": (headline, { guard }, ru) =>
    `${chart}${title(headline, ru ? 84 : 98, 1072)}${pin(LuUserRound, BLUE, RISE, HIGH, `${guard.you}: 4`)}${pin(SiArgo, ORANGE, FALL, LOW, "argocd: 2")}`,
  "/certificates": (headline, _, ru) =>
    `${title(headline, ru ? 78 : 88, 1090)}<div class="hosts"><p>${tile(LuLock, GREEN, 116)}<span>shop.example.test</span></p><p>${tile(LuGlobe, RED, 116)}<span><em>api.</em>shop.example.test</span></p></div>`,
  ...Object.fromEntries(
    RIVALS.map(({ slug, name }) => [
      `/vs/${slug}`,
      (_, { rivals }) =>
        `<div class="versus"><p>${mark(236)}Rubick</p><p style="${RIVAL_LOOKS[slug]}">${name}</p><b>${rivals.title.split(" ")[1]}</b></div>`,
    ])
  ),
};

const html = (
  lang,
  path
) => `<!doctype html><html lang="${lang}"><meta charset="utf-8"><style>
${face("R", "rubik/files/rubik-latin", LATIN)}
${face("R", "rubik/files/rubik-cyrillic", CYRILLIC)}
${face("M", "jetbrains-mono/files/jetbrains-mono-latin", LATIN)}
${face("M", "jetbrains-mono/files/jetbrains-mono-cyrillic", CYRILLIC)}
*{box-sizing:border-box;margin:0}
body{position:relative;width:1200px;height:630px;overflow:hidden;background:${NIGHT};color:#fff;font-family:R}
em{font-style:normal;color:${RED}}
header{position:absolute;left:64px;top:46px;display:flex;align-items:center;gap:16px;font-size:40px;font-weight:600;letter-spacing:-.02em}
header small{margin-left:4px;color:#aab1bc;font-size:25px;font-weight:400;letter-spacing:0}
h1{position:absolute;left:62px;top:120px;line-height:1.02;font-weight:600;letter-spacing:-.035em;text-wrap:balance}
.tile{display:grid;flex:none;place-items:center;border-radius:29%;color:#fff}
.tile svg{width:1em;height:1em}
.wall{position:absolute;left:330px;top:-190px;width:1380px;height:1068px;display:grid;grid-template:repeat(${DOWN},132px)/repeat(${ACROSS},132px);gap:24px;rotate:-14deg}
.faded{mask:linear-gradient(104deg,transparent 20%,#000 46%)}
.broken{position:relative}
.broken .tile{box-shadow:0 0 0 9px ${NIGHT},0 0 0 17px ${RED}}
.broken b{position:absolute;right:-24px;top:-24px;display:grid;width:58px;height:58px;place-items:center;border-radius:50%;background:#fff;color:${NIGHT};font-size:36px;rotate:14deg}
.says{position:absolute;right:44px;bottom:44px;padding:30px 40px 32px;border-radius:40px;background:#fff;color:${NIGHT};font:600 40px/1 M}
.says::before{content:"";position:absolute;left:467px;top:-16px;width:44px;height:44px;border-radius:10px;background:inherit;rotate:45deg}
.talk{position:absolute;inset:auto 64px 50px;display:grid;grid-template-columns:repeat(3,1fr);gap:20px}
.talk p{padding:18px 30px 24px;border-radius:34px;border-bottom-left-radius:10px;background:#272d39;font:600 36px/1.1 M;letter-spacing:-.02em}
.talk b{display:block;margin-bottom:6px;color:#aab1bc;font:500 26px/1.2 R;letter-spacing:0}
.talk p:last-child{grid-column:1/-1;padding:22px 34px 32px;background:${GREEN};font-size:54px}
.talk p:last-child b{color:#d6f5e5;font-size:30px}
.chart{position:absolute;inset:0}
.tag{position:absolute;font-size:62px;line-height:1;font-weight:600;letter-spacing:-.03em}
.hosts{position:absolute;left:64px;right:64px;bottom:56px;display:grid;gap:26px}
.hosts p{display:flex;align-items:center;justify-content:space-between}
.hosts span:last-child{font:600 74px/1 M;letter-spacing:-.03em}
.versus{position:absolute;inset:0;display:grid;grid-template-columns:1fr 1fr}
.versus p{padding:0 72px 0 0;display:grid;place-content:center;justify-items:center;gap:44px;font-size:92px;font-weight:600;letter-spacing:-.035em}
.versus p+p{padding:0 0 0 72px}
.versus b{position:absolute;left:50%;top:50%;display:grid;width:128px;height:128px;place-items:center;border-radius:50%;background:#fff;color:${NIGHT};font-size:56px;font-weight:600;translate:-50% -50%}
</style><body>${CARDS[path](TEXT[lang].meta[path].headline, TEXT[lang], lang === "ru")}${path.startsWith("/vs") ? "" : `<header>${mark(44)}Rubick<small>${TEXT[lang].what}</small></header>`}</body></html>`;

const chrome = spawn(CHROMIUM, [
  "--headless=new",
  "--no-sandbox",
  "--disable-gpu",
  "--hide-scrollbars",
  "--allow-file-access-from-files",
  "--remote-debugging-port=0",
  "about:blank",
]);
const scratch = mkdtempSync(join(tmpdir(), "rubick-og-"));
process.on("exit", () => {
  chrome.kill();
  rmSync(scratch, { recursive: true, force: true });
});
const address = await new Promise((done, fail) => {
  let said = "";
  chrome.stderr.on("data", (chunk) => {
    said += chunk;
    const found = said.match(/ws:\/\/\S+/);
    if (found) done(new URL(found[0]));
  });
  chrome.on("exit", () => fail(new Error("chromium exited")));
});
const targets = await (
  await fetch(`http://127.0.0.1:${address.port}/json/list`)
).json();
const socket = new WebSocket(
  targets.find((target) => target.type === "page").webSocketDebuggerUrl
);
await new Promise((done) => (socket.onopen = done));
const waiting = new Map();
let calls = 0;
socket.onmessage = ({ data }) => {
  const { id, result, error } = JSON.parse(data);
  const call = waiting.get(id);
  waiting.delete(id);
  if (error) call?.fail(new Error(error.message));
  else call?.done(result);
};
const send = (method, params = {}) =>
  new Promise((done, fail) => {
    const id = ++calls;
    waiting.set(id, { done, fail });
    socket.send(JSON.stringify({ id, method, params }));
  });

await send("Emulation.setDeviceMetricsOverride", {
  width: 1200,
  height: 630,
  deviceScaleFactor: 1,
  mobile: false,
});
mkdirSync(`${ROOT}/public/og`, { recursive: true });
const only = process.argv.slice(2);
for (const lang of LANGS) {
  for (const path of only.length ? only : PAGES) {
    const page = join(scratch, `${lang}.html`);
    writeFileSync(page, html(lang, path));
    await send("Page.navigate", { url: `file://${page}` });
    await new Promise((done) => setTimeout(done, 350));
    await send("Runtime.evaluate", {
      expression: "document.fonts.ready.then(() => 1)",
      awaitPromise: true,
    });
    const { data } = await send("Page.captureScreenshot", { format: "png" });
    const file = `public${cardOf(lang, path)}`;
    writeFileSync(join(ROOT, file), Buffer.from(data, "base64"));
    console.log("wrote", file);
  }
}
process.exit();
