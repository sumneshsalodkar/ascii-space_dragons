// Start T3 Code (Nightly) with Chromium's local debugging port on, and load the space-dragons
// scene into its window (dist-t3/space-dragons.js, built by `npm run t3`).
// The scene is also registered to load again whenever the window reloads. Nothing in the app
// bundle is changed: quit T3 Code and open it normally to go back to plain.
//
// Usage: npm run t3                   (start T3 Code, or load into it again)
//        node t3/launch.mjs --inject   (alias; uses the same startup checks)
import { execFileSync, spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const APP = "/Applications/T3 Code (Nightly).app/Contents/MacOS/T3 Code (Nightly)";
const PORT = 9333;
let bundle;
try {
  bundle = readFileSync(fileURLToPath(new URL("../dist-t3/space-dragons.js", import.meta.url)), "utf8");
} catch (error) {
  console.error(error.code === "ENOENT"
    ? "The scene bundle is missing. Please run npm run t3."
    : `Couldn't read the scene bundle: ${error.message}`);
  process.exit(1);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function targets() {
  try {
    const res = await fetch(`http://127.0.0.1:${PORT}/json/list`, { signal: AbortSignal.timeout(1000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } catch {
    return null;
  }
}

function fail(error) {
  console.error(error.message);
  process.exit(1);
}

function t3Running() {
  try {
    execFileSync("pgrep", ["-f", "T3 Code \\(Nightly\\).app/Contents/MacOS/T3 Code \\(Nightly\\)"], { stdio: "ignore", timeout: 10000 });
    return true;
  } catch (error) {
    if (error.status === 1) return false;
    throw new Error(`Couldn't check whether T3 Code is running: ${error.message}`);
  }
}

async function main() {
  let list = await targets();
  if (!list) {
    if (t3Running()) {
      console.log("T3 Code is open without the scene; restarting it…");
      const quit = spawn("osascript", ["-e", 'quit app "T3 Code (Nightly)"'], { stdio: "ignore" });
      quit.on("error", (error) => fail(new Error(`Couldn't ask T3 Code to quit: ${error.message}`)));
      quit.on("exit", (code) => {
        if (code !== 0) fail(new Error("T3 Code didn't quit; quit it and run npm run t3 again"));
      });
      quit.unref();
      const deadline = Date.now() + 20000;
      while (t3Running()) {
        if (Date.now() >= deadline) {
          throw new Error("T3 Code didn't quit; quit it and run npm run t3 again");
        }
        await sleep(500);
      }
    }
    // Debugging port bound to this machine only.
    const child = spawn(APP, [`--remote-debugging-port=${PORT}`, "--remote-debugging-address=127.0.0.1"], { detached: true, stdio: "ignore" });
    child.on("error", (error) => fail(new Error(`Couldn't start T3 Code: ${error.message}`)));
    child.unref();
  }

  let page = null;
  for (let i = 0; i < 60 && !page; i++) {
    page = list?.find((t) => t.type === "page" && !t.url.startsWith("devtools://")) ?? null;
    if (!page) {
      await sleep(500);
      list = await targets();
    }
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
  ws.onclose = () => {
    console.log("T3 Code closed.");
    process.exit(0);
  };
  ws.onerror = () => fail(new Error("The connection to T3 Code failed. Please check T3 Code and run npm run t3 again."));
  ws.onmessage = (e) => {
    const msg = JSON.parse(e.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject, timer, method } = pending.get(msg.id);
      clearTimeout(timer);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(`${method} failed: ${msg.error.message}`));
      else resolve(msg);
    } else if (msg.method === "Page.loadEventFired") {
      restoreScene().catch(fail);
    }
  };
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Timed out connecting to T3 Code after 10 seconds.")), 10000);
    ws.onopen = () => {
      clearTimeout(timer);
      resolve();
    };
  });
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const n = ++id;
      const timer = setTimeout(() => {
        pending.delete(n);
        reject(new Error(`${method} timed out after 10 seconds. Check whether T3 Code is responding.`));
      }, 10000);
      pending.set(n, { resolve, reject, timer, method });
      try {
        ws.send(JSON.stringify({ id: n, method, params }));
      } catch (error) {
        clearTimeout(timer);
        pending.delete(n);
        reject(new Error(`Couldn't send ${method} to T3 Code: ${error.message}`));
      }
    });

  async function evaluate(expression) {
    const result = await send("Runtime.evaluate", { expression, awaitPromise: false });
    if (result.result?.exceptionDetails) {
      const details = result.result.exceptionDetails;
      throw new Error(`The scene failed to load: ${details.exception?.description ?? details.text}`);
    }
    return result.result?.result?.value;
  }

  async function restoreScene() {
    if (!await evaluate("Boolean(window.__spaceDragons)")) await evaluate(bundle);
  }

  await send("Page.enable");
  // Each run registers it, so on a reload only the first copy loads the scene.
  await send("Page.addScriptToEvaluateOnNewDocument", { source: `if (!window.__spaceDragonsLoading) { window.__spaceDragonsLoading = true; ${bundle}\n}` });
  await evaluate(bundle);
  console.log("Space dragons loaded into T3 Code. Keep this running; Ctrl+C stops it (the scene stays until the window reloads).");
}

main().catch(fail);
