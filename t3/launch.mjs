// Start T3 Code (Nightly) with Chromium's local debugging port on, and load the space-dragons
// scene into its window (dist-t3/space-dragons.js, from `npx vite build --config vite.t3.config.ts`).
// The scene is also registered to load again whenever the window reloads. Nothing in the app
// bundle is changed: quit T3 Code and open it normally to go back to plain.
//
// Usage: node t3/launch.mjs            (quit T3 Code first; the port only opens on a fresh start)
//        node t3/launch.mjs --inject   (T3 Code already started by this script: reload the scene)
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const APP = "/Applications/T3 Code (Nightly).app/Contents/MacOS/T3 Code (Nightly)";
const PORT = 9333;
const bundle = readFileSync(fileURLToPath(new URL("../dist-t3/space-dragons.js", import.meta.url)), "utf8");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function targets() {
  try {
    const res = await fetch(`http://127.0.0.1:${PORT}/json/list`);
    return await res.json();
  } catch {
    return null;
  }
}

if (!process.argv.includes("--inject")) {
  // Debugging port bound to this machine only.
  spawn(APP, [`--remote-debugging-port=${PORT}`, "--remote-debugging-address=127.0.0.1"], { detached: true, stdio: "ignore" }).unref();
}

let page = null;
for (let i = 0; i < 60 && !page; i++) {
  const list = await targets();
  page = list?.find((t) => t.type === "page" && !t.url.startsWith("devtools://")) ?? null;
  if (!page) await sleep(500);
}
if (!page) {
  console.error("T3 Code's window didn't appear on the debugging port. Is another copy of T3 Code already open? Quit it and try again.");
  process.exit(1);
}
// Give the app a moment to finish building its page.
await sleep(1500);

const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0;
const pending = new Map();
ws.onmessage = (e) => {
  const msg = JSON.parse(e.data);
  if (msg.id && pending.has(msg.id)) {
    pending.get(msg.id)(msg);
    pending.delete(msg.id);
  }
};
await new Promise((r) => (ws.onopen = r));
const send = (method, params = {}) =>
  new Promise((resolve) => {
    const n = ++id;
    pending.set(n, resolve);
    ws.send(JSON.stringify({ id: n, method, params }));
  });

await send("Page.enable");
await send("Page.addScriptToEvaluateOnNewDocument", { source: bundle });
const result = await send("Runtime.evaluate", { expression: bundle, awaitPromise: false });
if (result.result?.exceptionDetails) {
  console.error("The scene failed to load:", result.result.exceptionDetails.exception?.description ?? result.result.exceptionDetails.text);
  process.exit(1);
}
console.log(`Space dragons loaded into T3 Code (${page.url}).`);
ws.close();
