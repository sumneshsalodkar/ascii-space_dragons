import { OceanEngine, type SharkKind, type SharkSpec, type SolarOptions, type Stop } from "./src";

const params = new URLSearchParams(location.search);

// ?sharks=thresher,hammerhead,mako,nurse — first is biggest, the rest step down. No param: four classics.
const kinds = params.get("sharks")?.split(",").filter(Boolean) as SharkKind[] | undefined;
const sharks: SharkSpec[] | undefined = kinds?.map((kind, i) => ({ kind, size: 1 - i * 0.1 }));

// ?focus=saturn starts the camera there, ?speed=200 runs the clock faster, ?hold stays on that stop,
// ?dwell=10 moves on after 10 seconds instead of 5–10 minutes.
new OceanEngine(document.querySelector("canvas")!, sharks, {
  focus: (params.get("focus") as Stop | null) ?? undefined,
  speed: params.has("speed") ? Number(params.get("speed")) : undefined,
  hold: params.has("hold"),
  dwell: params.has("dwell") ? Number(params.get("dwell")) : undefined,
  // ?look=mercury holds the camera on any planet, stop or not.
  look: (params.get("look") as SolarOptions["look"] | null) ?? undefined,
});
