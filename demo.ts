import { OceanEngine, type SharkKind, type SharkSpec, type SolarOptions, type Stop } from "./src";

const params = new URLSearchParams(location.search);

// ?sharks=thresher,hammerhead,mako,nurse — first is biggest, the rest step down. No param: four classics.
const kinds = params.get("sharks")?.split(",").filter(Boolean) as SharkKind[] | undefined;
const sharks: SharkSpec[] | undefined = kinds?.map((kind, i) => ({ kind, size: 1 - i * 0.1 }));

// ?focus=saturn starts the camera there, ?speed=200 runs the clock faster, ?hold stays on that stop,
// ?dwell=10 moves on after 10 seconds instead of 5–10 minutes.
// ?ff=10 fast-forwards everything 10×, as a fresh session would play out, with a clock in the corner.
const ff = Math.max(1, Math.round(Number(params.get("ff")) || 1));

const engine = new OceanEngine(document.querySelector("canvas")!, sharks, {
  focus: (params.get("focus") as Stop | null) ?? undefined,
  speed: params.has("speed") ? Number(params.get("speed")) : undefined,
  hold: params.has("hold"),
  dwell: params.has("dwell") ? Number(params.get("dwell")) : undefined,
  // ?look=mercury holds the camera on any planet, stop or not.
  look: (params.get("look") as SolarOptions["look"] | null) ?? undefined,
}, ff);

if (ff > 1) {
  const clock = document.createElement("div");
  clock.style.cssText = "position:fixed;right:12px;bottom:10px;font:12px ui-monospace,monospace;color:#8a8f9c;z-index:5";
  document.body.appendChild(clock);
  setInterval(() => {
    const t = Math.floor(engine.time);
    clock.textContent = `${ff}× · ${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")} into the session`;
  }, 250);
}

// ?debug exposes the engine to the console, for stepping through and checking the scene.
if (params.has("debug")) {
  (window as unknown as { engine: typeof engine }).engine = engine;
  // Flight measurements for checking changes: devsim.measure(600) in the console.
  void import("./prototype/devsim").then((m) => m.installDevSim(engine));
}
