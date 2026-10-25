/**
 * Prototype: the scene's own dragon (src/dragon.ts as of b412eee: body, head,
 * horns, wings, tail, all unchanged), seen through a tilted camera instead of
 * from straight above. The body lies in its own flat plane; each wing is a flat
 * plane hinged on the body's long axis at the shoulder, raised and lowered by
 * the wingbeat. Every screen sample casts a ray from the camera, finds the
 * nearest of those three planes it hits, turns the hit back into the dragon's
 * own coordinates and asks the existing samplers what is there.
 *
 * URL params to tune the angle: ?yaw=deg&pitch=deg (camera azimuth and height).
 */
import { EYE_S, Part, SHOULDER, bodyHalfWidth, sampleDragonBody, sampleWing, type DragonHit } from "../src/dragon";
import { clamp, hash3 } from "../src/math";

type V = [number, number, number];
const dot = (a: V, b: V) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V, b: V): V => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: V): V => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};

const params = new URLSearchParams(location.search);
const DEG = Math.PI / 180;
/** Camera azimuth: 0 looks along the dragon's heading from behind; 90 from its left side. */
const YAW = Number(params.get("yaw") ?? 147.25) * DEG;
/** Camera height above the dragon's plane. */
const PITCH = Number(params.get("pitch") ?? 14.75) * DEG;
/** The dragon's heading on screen is set by turning it in its own plane. */
const TURN = Number(params.get("turn") ?? 0) * DEG;
/** Bank: the dragon rolled about its long axis, its left (near) wing dipping. */
const ROLL = Number(params.get("roll") ?? 33.5) * DEG;

const SKIN_RAMP = ":;t%SX8#@";
const IVORY: [number, number, number] = [1.0, 0.96, 0.86];
const EDGE_HEAVY = ":;";
const STROKES = ["-", "\\", "|", "/"];

const canvas = document.querySelector("canvas")!;
const ctx = canvas.getContext("2d", { alpha: false })!;
let W = 0;
let H = 0;
let cw = 13;
let ch = 19;
let stars: [number, number, number][] = [];

function resize() {
  const dpr = Math.min(devicePixelRatio || 1, 2);
  W = innerWidth;
  H = innerHeight;
  canvas.width = Math.round(W * dpr);
  canvas.height = Math.round(H * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  cw = clamp(Math.round(W / 124), 8, 13);
  ch = Math.round(cw * 1.45);
  stars = Array.from({ length: 140 }, (_, i) => [hash3(i, 1, 2) * W, hash3(i, 3, 4) * H, hash3(i, 5, 6)]);
}

interface Hit {
  part: Part;
  shade: number;
  /** For bones, their direction projected to the screen, for a stroke glyph. */
  stroke: number;
  s: number;
}

const hit: DragonHit = { part: Part.None, shade: 0, back: 0, out: 0 };

/**
 * Legs, which the flat top-down dragon never had: a pair of forelegs at the chest and
 * a heavier pair of hind legs at the hips, each a chain of tapered capsules hanging
 * below the body with spread claws. Points are [x forward, y right, z up] in body
 * lengths, mirrored for the left side; radii in body lengths.
 */
const LIMBS: { joints: V[]; radii: number[]; claws: V[] }[] = [
  {
    // Foreleg: upper arm down and back, forearm forward, claws hanging forward.
    joints: [[-0.03, 0.045, -0.015], [-0.1, 0.09, -0.11], [-0.04, 0.1, -0.2]],
    radii: [0.03, 0.022, 0.016],
    claws: [[0.05, -0.018, -0.04], [0.055, 0.01, -0.035], [0.035, 0.035, -0.045]],
  },
  {
    // Hind leg: thigh forward and down, shin back, foot and claws trailing.
    joints: [[-0.25, 0.05, -0.015], [-0.19, 0.11, -0.14], [-0.33, 0.115, -0.22]],
    radii: [0.042, 0.028, 0.018],
    claws: [[-0.05, -0.02, -0.04], [-0.06, 0.008, -0.03], [-0.045, 0.036, -0.04]],
  },
];

/** Where the ray o + t·D passes within r of segment a→b (r tapering r0→r1); t of the hit, or Infinity. */
function rayCapsule(o: V, D: V, a: V, b: V, r0: number, r1: number) {
  const u: V = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const w: V = [o[0] - a[0], o[1] - a[1], o[2] - a[2]];
  const uu = dot(u, u);
  const ud = dot(u, D);
  const uw = dot(u, w);
  const dw = dot(D, w);
  const den = uu - ud * ud;
  let sSeg = den > 1e-9 ? clamp((uw - ud * dw) / den, 0, 1) : 0;
  const t = sSeg * ud - dw;
  sSeg = clamp((t * ud + uw) / uu, 0, 1);
  const p: V = [o[0] + D[0] * t - a[0] - u[0] * sSeg, o[1] + D[1] * t - a[1] - u[1] * sSeg, o[2] + D[2] * t - a[2] - u[2] * sSeg];
  return Math.hypot(p[0], p[1], p[2]) <= r0 + (r1 - r0) * sSeg ? t : Infinity;
}

/**
 * What lies under screen point (sx, sy) relative to the dragon's centre: the
 * nearest of the body plane and the two wing planes that the view ray meets.
 */
function sampleAt(sx: number, sy: number, cam: { R: V; U: V; D: V }, L: number, phi: number, pose: { sweep: number; spread: number; dim: number }, out: Hit) {
  const { R, U, D } = cam;
  const cell = (cw + ch) / 2;
  // Ray origin on the image plane, pointing along D.
  const o: V = [sx * R[0] - sy * U[0], sx * R[1] - sy * U[1], sx * R[2] - sy * U[2]];
  let best = Infinity;
  let found = false;
  const tryPlane = (n: V, toLocal: (p: V) => boolean) => {
    const dn = dot(D, n);
    if (Math.abs(dn) < 1e-4) return;
    const t = -dot(o, n) / dn;
    if (t >= best) return;
    const p: V = [o[0] + D[0] * t, o[1] + D[1] * t, o[2] + D[2] * t];
    if (toLocal(p)) {
      best = t;
      found = true;
    }
  };
  // Body: the plane z = 0. Dragon frame: x forward (snout at +SHOULDER·L), y to its right.
  tryPlane([0, 0, 1], (p) => {
    const u = SHOULDER * L - p[0];
    const s = u / L;
    if (!sampleDragonBody(s, Math.abs(p[1]), L, cell, 0.3, false, hit)) return false;
    // The body's own flat leg stubs give way to the 3D legs below.
    if (hit.part === Part.Leg) return false;
    out.part = hit.part;
    out.shade = hit.shade;
    out.stroke = -1;
    out.s = s;
    return true;
  });
  // Wings: planes through the body's long axis, tilted up by phi on each side.
  for (const side of [1, -1]) {
    const dir: V = [0, side * Math.cos(phi), Math.sin(phi)];
    const n = norm(cross([1, 0, 0], dir));
    tryPlane(n, (p) => {
      const outward = dot(p, dir);
      if (outward < 0) return false;
      const back = -p[0];
      if (!sampleWing(back, outward, L, cell, 1, pose.sweep, pose.dim * (side < 0 ? 1 : 0.4), pose.spread, hit)) return false;
      out.part = hit.part;
      out.shade = hit.shade;
      out.s = SHOULDER + back / L;
      out.stroke = -1;
      if (hit.part === Part.Bone) {
        // The bone's direction in 3D, projected to screen.
        const b3: V = [-hit.back, side * hit.out * Math.cos(phi), hit.out * Math.sin(phi)];
        const vx = dot(b3, R);
        const vy = -dot(b3, U);
        const ang = ((Math.atan2(vy, vx) % Math.PI) + Math.PI) % Math.PI;
        out.stroke = Math.round(ang / (Math.PI / 4)) % 4;
      }
      return true;
    });
  }
  // Legs: the side nearer the camera drawn lighter, the far pair in shadow.
  const minR = 0.42 * cell;
  for (const limb of LIMBS) {
    for (const side of [1, -1]) {
      const at = (q: V): V => [q[0] * L, side * q[1] * L, q[2] * L];
      const pts = limb.joints.map(at);
      const near = side * dot([0, 1, 0], R) < 0;
      const shade = near ? 0.6 : 0.36;
      for (let k = 0; k < pts.length - 1; k++) {
        const t = rayCapsule(o, D, pts[k], pts[k + 1], Math.max(limb.radii[k] * L, minR), Math.max(limb.radii[k + 1] * L, minR));
        if (t < best) {
          best = t;
          found = true;
          out.part = Part.Leg;
          out.shade = shade + 0.1 * (1 - k / (pts.length - 1));
          out.stroke = -1;
          out.s = 0.4;
        }
      }
      const foot = pts[pts.length - 1];
      for (const c of limb.claws) {
        const tip: V = [foot[0] + c[0] * L, foot[1] + side * c[1] * L, foot[2] + c[2] * L];
        const t = rayCapsule(o, D, foot, tip, Math.max(0.006 * L, 0.32 * cell), 0.18 * cell);
        if (t < best) {
          best = t;
          found = true;
          out.part = Part.Spike;
          out.shade = near ? 0.85 : 0.6;
          out.stroke = -1;
          out.s = 0.4;
        }
      }
    }
  }
  return found;
}

const SUB = [0.5, 0.5, 0.25, 0.3, 0.75, 0.3, 0.25, 0.72, 0.75, 0.72];

function frame(now: number) {
  const t = now / 1000;
  // The same beat as the scene: quick downstroke, slower recovery.
  const f = (t * 0.32) % 1;
  // ?lift=0.3 freezes the wings at one height, to compare against the reference still.
  const lift = params.has("lift") ? Number(params.get("lift")) : f < 0.38 ? Math.cos((Math.PI * f) / 0.38) : -Math.cos((Math.PI * (f - 0.38)) / 0.62);
  // Wings held a little above level (a shallow V), sweeping through about 60° each beat.
  const phi = 0.12 + lift * 0.5;
  const upstroke = 0.5 + 0.5 * lift;
  const pose = { sweep: 0.04 + 0.12 * upstroke, spread: 0.5 - 0.5 * lift, dim: Math.max(0, 0.3 * lift) };

  // Camera: looking down at PITCH, from azimuth YAW around the dragon (turned by TURN).
  const az = YAW + TURN;
  const D0 = norm([Math.cos(PITCH) * Math.cos(az), Math.cos(PITCH) * Math.sin(az), -Math.sin(PITCH)]);
  const R0 = norm(cross(D0, [0, 0, 1]));
  const U0 = cross(R0, D0);
  // The dragon banks (rolls about its long axis) by ROLL; the same as rolling the camera the other way.
  const roll = (v: V): V => [v[0], v[1] * Math.cos(-ROLL) - v[2] * Math.sin(-ROLL), v[1] * Math.sin(-ROLL) + v[2] * Math.cos(-ROLL)];
  const cam = { R: roll(R0), U: roll(U0), D: roll(D0) };

  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = "rgba(255,255,255,0.032)";
  ctx.beginPath();
  for (let x = 0; x <= W; x += cw) {
    ctx.moveTo(x + 0.5, 0);
    ctx.lineTo(x + 0.5, H);
  }
  for (let y = 0; y <= H; y += ch) {
    ctx.moveTo(0, y + 0.5);
    ctx.lineTo(W, y + 0.5);
  }
  ctx.stroke();
  ctx.font = `600 ${Math.round(ch * 0.74)}px ${getComputedStyle(canvas).fontFamily}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (const [sx, sy, b] of stars) {
    ctx.fillStyle = `rgba(220,226,240,${0.25 + b * 0.5})`;
    ctx.fillText(b > 0.85 ? "+" : ".", sx, sy);
  }

  drawDragon(W * 0.42, H * 0.5, Math.min(W, H) * 0.62, cam, phi, pose, 1);
  // ?markers: the hero's landmarks projected exactly (eye, tail tip, wingtips), for overlay checks.
  {
    const L = Math.min(W, H) * 0.62;
    const sx = (p: V) => [W * 0.42 + dot(p, cam.R), H * 0.5 - dot(p, cam.U)];
    const out = 0.47 * 1.5 * L;
    const back = (0.09 + 0.014 * 2 * pose.spread + pose.sweep) * L;
    const lm = {
      eye: sx([(SHOULDER - EYE_S) * L, -bodyHalfWidth(EYE_S, L, (cw + ch) / 2) * 0.68, 0]),
      tail: sx([(SHOULDER - 0.99) * L, 0, 0]),
      near: sx([-back, -out * Math.cos(phi), out * Math.sin(phi)]),
      far: sx([-back, out * Math.cos(phi), out * Math.sin(phi)]),
    };
    (window as unknown as { landmarks: unknown }).landmarks = lm;
    if (params.has("markers")) {
      for (const [x, y] of Object.values(lm)) {
        ctx.strokeStyle = "#ff3b3b";
        ctx.strokeRect(x - 6, y - 6, 12, 12);
      }
    }
  }
  drawDragon(W * 0.82, H * 0.72, Math.min(W, H) * 0.36, cam, phi, pose, 0.7);
  requestAnimationFrame(frame);
}

function drawDragon(cx0: number, cy0: number, L: number, cam: { R: V; U: V; D: V }, phi: number, pose: { sweep: number; spread: number; dim: number }, dim: number) {
  const h: Hit = { part: Part.None, shade: 0, stroke: -1, s: 0 };
  const reach = L * 1.0;
  const c0 = Math.max(0, Math.floor((cx0 - reach) / cw));
  const c1 = Math.min(Math.ceil(W / cw), Math.ceil((cx0 + reach) / cw));
  const r0 = Math.max(0, Math.floor((cy0 - reach) / ch));
  const r1 = Math.min(Math.ceil(H / ch), Math.ceil((cy0 + reach) / ch));
  // Eyes: their 3D spots on the head, projected.
  const eyeX = SHOULDER * L - EYE_S * L;
  const eyeY = bodyHalfWidth(EYE_S, L, (cw + ch) / 2) * 0.68;
  const eyeCells = new Set<number>();
  for (const side of [1, -1]) {
    const p: V = [eyeX, side * eyeY, 0];
    // Only the eye on the side facing the camera shows.
    if (side * dot([0, 1, 0], cam.R) < -0.2 && Math.abs(dot([0, 0, 1], cam.D)) < 0.9) continue;
    const sx = cx0 + dot(p, cam.R);
    const sy = cy0 - dot(p, cam.U);
    eyeCells.add(Math.floor(sy / ch) * 10000 + Math.floor(sx / cw));
  }
  for (let r = r0; r <= r1; r++) {
    for (let c = c0; c <= c1; c++) {
      const x = c * cw;
      const y = r * ch;
      let hits = 0;
      let centre = false;
      for (let k = 0; k < SUB.length; k += 2) {
        const ok = sampleAt(x + SUB[k] * cw - cx0, y + SUB[k + 1] * ch - cy0, cam, L, phi, pose, h);
        if (ok) hits++;
        if (k === 0) centre = ok;
      }
      if (!hits) continue;
      if (centre) sampleAt(x + cw / 2 - cx0, y + ch / 2 - cy0, cam, L, phi, pose, h);
      const coverage = hits / 5;
      const px = x + cw / 2;
      const py = y + ch / 2 + 1;
      const key = (hash3(c, r, 9) * 4294967295) >>> 0;
      if (eyeCells.has(r * 10000 + c) && centre) {
        ctx.fillStyle = `rgb(${244 * dim},${241 * dim},${232 * dim})`;
        ctx.fillRect(x + 1, y + 1, cw - 1, ch - 1);
        ctx.fillStyle = "#14130f";
        ctx.fillText("|", px, py);
        continue;
      }
      const solidAt = h.s > 0.55 || h.part === Part.Horn || h.part === Part.Spike ? 0.4 : 0.6;
      if (!centre || coverage < solidAt) {
        if (coverage < 0.4) continue;
        const g = (95 + coverage * 105) * dim * 0.85;
        ctx.fillStyle = `rgb(${g * IVORY[0]},${g * IVORY[1]},${g * IVORY[2]})`;
        ctx.fillText(coverage >= 0.6 ? EDGE_HEAVY[key % 2] : ".", px, py);
        continue;
      }
      // Same colours and glyphs as the scene's hero dragon (drawDragonCell).
      const fade = dim * Math.max(0.72, 0.95 - 0.3 * clamp(h.s, 0, 1));
      const shade = h.shade;
      let level = (46 + shade * 160) * fade;
      let pale = 0;
      let glyph: string;
      if (h.part === Part.Horn || h.part === Part.Spike) {
        level = (110 + shade * 80) * fade;
        pale = 0.3;
        glyph = ":";
      } else if (h.part === Part.Wing) {
        level = (34 + shade * 120) * fade * 0.85;
        glyph = shade < 0.38 ? "." : shade < 0.55 ? ":" : ";";
      } else if (h.part === Part.Bone) {
        level = (70 + shade * 100) * fade;
        pale = 0.2;
        glyph = h.stroke >= 0 ? STROKES[h.stroke] : "=";
      } else if (h.part === Part.Jaw) {
        level *= 0.8;
        glyph = "v";
      } else if (h.part === Part.Nostril) {
        level *= 0.45;
        glyph = ".";
      } else {
        if (h.part === Part.Ridge) level *= 1.08;
        const jitter = ((key >>> 4) % 3) - 1;
        glyph = SKIN_RAMP[clamp(Math.floor((1 - shade) * (SKIN_RAMP.length - 0.01)) + jitter, 0, SKIN_RAMP.length - 1)];
      }
      const mix = (v: number) => v + (1 - v) * pale;
      const rgb = (l: number) => `rgb(${Math.min(255, l * mix(IVORY[0]))},${Math.min(255, l * mix(IVORY[1]))},${Math.min(255, l * mix(IVORY[2]) + 4)})`;
      ctx.fillStyle = rgb(level);
      ctx.fillRect(x + 1, y + 1, cw - 1, ch - 1);
      ctx.fillStyle = h.part === Part.Jaw || level < 70 ? rgb(Math.max(level * 2.4, 120)) : shade > 0.55 ? "#0e0f13" : "#1b1d24";
      ctx.fillText(glyph, px, py);
    }
  }
}

addEventListener("resize", resize);
resize();
requestAnimationFrame(frame);
