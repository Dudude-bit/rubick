import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CHROMIUM = process.env.CHROMIUM ?? "/usr/bin/chromium";

export async function openChrome(width, height) {
  const chrome = spawn(CHROMIUM, [
    "--headless=new",
    "--no-sandbox",
    "--disable-gpu",
    "--enable-unsafe-swiftshader",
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
    width,
    height,
    deviceScaleFactor: 1,
    mobile: false,
  });
  return { send, scratch };
}
