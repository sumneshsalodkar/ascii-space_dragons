// T3: node prototype/perf.mjs --out=/tmp/dragons-before.json
// Fixed 60 Hz timing: add --fixed --frames=1200 --focus=mars --dwell=3.
// Identity hashing is a separate run: --fixed --identity --sample=60.
// OS CPU measurement, with no sampling profiler: --top --seconds=15.
import { readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

export async function connect(port = 9333, target = "") {
  const pages = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const page = pages.find((p) => p.type === "page" && !p.url.startsWith("devtools://") && p.url.includes(target));
  if (!page) throw new Error("No matching renderer on the debugging port");
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let id = 0;
  const pending = new Map();
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(data);
    if (!m.id) return;
    const p = pending.get(m.id);
    if (!p) return;
    pending.delete(m.id);
    clearTimeout(p.timer);
    if (m.error) p.reject(new Error(JSON.stringify(m.error)));
    else p.resolve(m.result);
  };
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const n = ++id;
    const timer = setTimeout(() => { pending.delete(n); reject(new Error(`${method} timed out`)); }, 180000);
    pending.set(n, { resolve, reject, timer });
    ws.send(JSON.stringify({ id: n, method, params }));
  });
  const evaluate = async (expression) => {
    const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  return { page, send, evaluate, close: () => ws.close() };
}

// The test owns only the scene. The app's page, navigation and chat are left in place.
async function prepare(options) {
  const slot = window.__spaceDragons;
  const old = slot?.engine ?? window.engine;
  if (!old) throw new Error("Inject the T3 bundle or open the demo with ?debug first");
  await document.fonts.ready;
  old.destroy();
  const canvas = slot?.canvas ?? document.querySelector("canvas");
  const random = Math.random;
  const date = Date.now;
  let seed = 0x12345678;
  const rnd = () => {
    seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5;
    return (seed >>> 0) / 4294967296;
  };
  let engine;
  try {
    Math.random = rnd;
    Date.now = () => 1792972800000;
    engine = new old.constructor(canvas, undefined, { focus: options.focus, dwell: options.dwell });
  } finally { Math.random = random; Date.now = date; }
  if (slot) slot.engine = engine;
  else window.engine = engine;
  // Stop before the first frame; all fixed tests use exactly one draw after each step.
  if (options.fixed) engine.destroy();
  cancelAnimationFrame(engine.raf);
  await new Promise((resolve, reject) => {
    const deadline = performance.now() + 10000;
    const check = () => engine.dragons.ready ? resolve() : performance.now() > deadline ? reject(new Error("Dragon image did not load")) : setTimeout(check, 10);
    check();
  });
  cancelAnimationFrame(engine.raf);
  engine.last = performance.now();
  engine.acc = 0;
  window.__dragonPerf = { engine, rnd, getSeed: () => seed >>> 0, originalStep: engine.simStep };
  if (options.identity) {
    const gl = engine.dragons.canvas.getContext("webgl2");
    const image = gl.texImage2D, subImage = gl.texSubImage2D;
    const remember = (args) => {
      if (args[6] === gl.RG && ArrayBuffer.isView(args.at(-1))) window.__dragonPerf.dragonCells = args.at(-1);
    };
    gl.texImage2D = function (...args) { remember(args); return image.apply(this, args); };
    gl.texSubImage2D = function (...args) { remember(args); return subImage.apply(this, args); };
    window.__dragonPerf.restore = () => { gl.texImage2D = image; gl.texSubImage2D = subImage; };
  }
  const wrap = (object, name) => {
    const original = object[name];
    object[name] = function (...args) {
      const previous = Math.random;
      Math.random = rnd;
      try { return original.apply(this, args); }
      finally { Math.random = previous; }
    };
  };
  wrap(engine, "simStep");
  const p = window.__dragonPerf;
  p.lostForeground = false;
  p.checkForeground = () => { if (document.hidden || !document.hasFocus()) p.lostForeground = true; };
  document.addEventListener("visibilitychange", p.checkForeground);
  window.addEventListener("blur", p.checkForeground);
  return { width: canvas.width, height: canvas.height, dpr: devicePixelRatio, visibility: document.visibilityState };
}

async function fixedRun(options) {
  const { engine: e, getSeed } = window.__dragonPerf;
  e.destroy();
  const hash = (bytes) => {
    let h = 2166136261;
    for (const b of bytes) h = Math.imul(h ^ b, 16777619);
    return (h >>> 0).toString(16).padStart(8, "0");
  };
  const jsonHash = (v) => hash(new TextEncoder().encode(JSON.stringify(v, (_, x) => x instanceof WeakMap ? undefined : ArrayBuffer.isView(x) ? Array.from(x) : x)));
  const samples = [];
  const times = [];
  for (let i = 1; i <= options.frames; i++) {
    if (!options.identity && (document.hidden || !document.hasFocus())) throw new Error("Timing invalid: T3 lost the foreground");
    e.simStep(1 / 60);
    const start = performance.now();
    e.draw(1 / 60);
    times.push(performance.now() - start);
    if (options.identity && (i === 1 || i % options.sample === 0 || i === options.frames)) {
      const r = e.renderer;
      samples.push({ frame: i, world: jsonHash(e.world), solar: jsonHash(r.solar), field: jsonHash(r.field),
        events: jsonHash(r.events), space: jsonHash(r.space), random: getSeed(),
        cells: hash(r.sky.cells), bodies: hash(r.sky.bodyCells), front: r.frontUsed ? hash(r.front.cells) : null,
        dragons: hash(window.__dragonPerf.dragonCells),
        geometry: [...e.dragons.states].map(([id, s]) => [id, hash(new Uint8Array(s.pos3.buffer)), hash(new Uint8Array(s.shade.buffer))]),
        dragonData: options.captureCells === i ? (() => {
          const bytes = window.__dragonPerf.dragonCells;
          let s = "";
          for (let k = 0; k < bytes.length; k += 8192) s += String.fromCharCode(...bytes.subarray(k, k + 8192));
          return btoa(s);
        })() : undefined,
        poses: [...e.dragons.states].map(([id, s]) => ({ id, behind: s.behind, lean: s.lean, lastPoseT: s.lastPoseT })),
        beltDensity: r.solar.beltDensity,
        pixels: hash(e.ctx.getImageData(0, 0, e.canvas.width, e.canvas.height).data),
        image: options.capture === i ? e.canvas.toDataURL() : undefined });
    }
    // Yield between chunks, so profiling doesn't create a single long task.
    if (i % 30 === 0) await new Promise((resolve) => setTimeout(resolve, 0));
  }
  return { samples, times, lostForeground: window.__dragonPerf.lostForeground };
}

async function liveRun(seconds) {
  const { engine: e } = window.__dragonPerf;
  const frames = [], draws = [];
  const original = e.draw;
  let last = 0;
  e.draw = function (...args) {
    const now = performance.now();
    if (last) frames.push(now - last);
    last = now;
    try { return original.apply(this, args); }
    finally { draws.push(performance.now() - now); }
  };
  e.schedule();
  await new Promise((resolve) => setTimeout(resolve, seconds * 1000));
  e.draw = original;
  return { frames, draws, time: e.time, visibility: document.visibilityState, lostForeground: window.__dragonPerf.lostForeground };
}

const summary = (values) => {
  const a = values.toSorted((x, y) => x - y);
  return { count: a.length, mean: a.reduce((x, y) => x + y, 0) / a.length,
    p50: a[Math.floor(a.length * .5)], p95: a[Math.floor(a.length * .95)], p99: a[Math.floor(a.length * .99)] };
};

export async function run(input = {}) {
  const o = { port: 9333, target: "", seconds: 15, focus: "mars", dwell: 3, fixed: false, frames: 1800, sample: 120, ...input };
  const profileEnabled = !o.top && !o.identity && o.profile !== false;
  const c = await connect(o.port, o.target);
  try {
    if (o.bundle) await c.evaluate(readFileSync(o.bundle, "utf8"));
    if (!o.target && o.port === 9333) execFileSync("/usr/bin/open", ["-a", "T3 Code (Nightly)"]);
    await c.send("Page.bringToFront");
    await c.evaluate(`new Promise((resolve, reject) => {
      const deadline = performance.now() + 5000;
      const check = () => !document.hidden && document.hasFocus() ? resolve() : performance.now() > deadline ? reject(new Error("T3 must be visible and in front for measurement")) : setTimeout(check, 50);
      check();
    })`);
    const viewport = await c.evaluate(`(${prepare})(${JSON.stringify(o)})`);
    await c.send("Performance.enable");
    if (profileEnabled) {
      await c.send("Profiler.enable");
      await c.send("Profiler.start");
    }
    const before = await c.send("Performance.getMetrics");
    // top's first sample is since launch; the next two are interval samples.
    const cpu = o.top ? new Promise((resolve, reject) => {
      import("node:child_process").then(({ execFile }) => execFile("/usr/bin/top", ["-l", "3", "-s", "5", "-stats", "pid,cpu,command", "-o", "cpu"],
        { maxBuffer: 8 * 1024 * 1024 }, (error, stdout) => error ? reject(error) : resolve(stdout.split("\n").filter((l) => /t3 code/i.test(l)))));
    }) : null;
    const data = await c.evaluate(o.fixed ? `(${fixedRun})(${JSON.stringify(o)})` : `(${liveRun})(${o.seconds})`);
    const after = await c.send("Performance.getMetrics");
    const profile = profileEnabled ? (await c.send("Profiler.stop")).profile : null;
    if (!o.identity && data.lostForeground) throw new Error("Timing invalid: T3 was hidden or lost focus during the run");
    const metrics = Object.fromEntries(after.metrics.map(({ name, value }) => [name, value - (before.metrics.find((m) => m.name === name)?.value ?? 0)]));
    const counts = new Map();
    const nodes = new Map(profile?.nodes.map((n) => [n.id, n.callFrame]) ?? []);
    profile?.samples?.forEach((id, i) => {
      const f = nodes.get(id);
      const key = `${f.functionName || "(anonymous)"} ${f.url}:${f.lineNumber + 1}`;
      counts.set(key, (counts.get(key) ?? 0) + profile.timeDeltas[i]);
    });
    const result = { options: o, viewport, metrics, cpu: cpu ? await cpu : null,
      frames: data.frames && summary(data.frames), draw: o.identity ? null : summary(data.times ?? data.draws),
      hotspots: [...counts].sort((a, b) => b[1] - a[1]).slice(0, 35), samples: data.samples,
      sceneTime: data.time, visibility: data.visibility };
    if (o.out) {
      writeFileSync(o.out, JSON.stringify(result, null, 2) + "\n");
      if (profile) writeFileSync(o.out + ".cpuprofile", JSON.stringify(profile));
    }
    console.log(JSON.stringify({ ...result, samples: result.samples?.length }, null, 2));
    return result;
  } finally {
    await c.evaluate(`(() => {
      const p = window.__dragonPerf;
      if (p) {
        p.engine.simStep = p.originalStep;
        p.restore?.();
        document.removeEventListener("visibilitychange", p.checkForeground);
        window.removeEventListener("blur", p.checkForeground);
      }
      delete window.__dragonPerf;
    })()`).catch(() => {});
    c.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = Object.fromEntries(process.argv.slice(2).map((arg) => {
    const [key, value] = arg.replace(/^--/, "").split("=");
    return [key, value === undefined ? true : /^\d+(\.\d+)?$/.test(value) ? Number(value) : value];
  }));
  await run(args);
}
