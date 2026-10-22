/**
 * Dragon anatomy, seen from above. Everything is a fraction of the dragon's
 * length L.
 *
 * The body (head, horns, spikes, scales, legs, tail) is sampled in the shark
 * renderer's spine coordinates: s along the spine from the snout, a across it.
 * The wings are not: they hang on a rigid shoulder frame, so they stay crisp
 * while the neck and tail sway (after ascii-birds by FP2003, whose raptors are
 * one rigid frame). Bigger heads and horns than life, so they read at a few
 * cells across (kim-wing's ascii-animation modelling notes).
 */
import { clamp, smoothstep } from "./math";

/** Where the wings hinge, as a fraction of length from the snout. */
export const SHOULDER = 0.27;

/** Half-width of the body along the spine, s ∈ [0, 1] snout → tail tip. */
export function dragonHalfWidth(s: number) {
  if (s < 0.035) return 0.022 + (0.023 * s) / 0.035; // snout
  if (s < 0.105) return 0.045 + 0.008 * Math.sin(((s - 0.035) / 0.07) * Math.PI); // head and jaw
  if (s < 0.13) return 0.045 - (0.019 * (s - 0.105)) / 0.025; // throat
  if (s < 0.22) return 0.026 + (0.008 * (s - 0.13)) / 0.09; // neck
  if (s < 0.5) return 0.034 + 0.032 * Math.sin(((s - 0.22) / 0.28) * Math.PI); // chest and belly
  if (s < 0.57) return 0.034 - (0.005 * (s - 0.5)) / 0.07; // hips
  if (s < 0.92) return 0.029 - (0.021 * (s - 0.57)) / 0.35; // tail
  // Spade at the tail tip: a diamond.
  const k = (s - 0.92) / 0.08;
  return 0.008 + 0.032 * Math.sin(k * Math.PI) * (k < 0.6 ? k / 0.6 : 1);
}

/**
 * Sway of the spine along its length, as a multiple of the shark renderer's
 * body wave: a little in the neck, none through the chest the wings hang
 * on, growing down the tail.
 */
export function dragonSway(s: number) {
  if (s < 0.2) return 0.12 * (1 - s / 0.2);
  if (s < 0.5) return 0;
  return (0.1 + 0.9 * Math.pow(s, 1.8)) * smoothstep(0.5, 0.72, s);
}

/**
 * Wing outline at full reach in the shoulder frame: back = distance behind the
 * shoulder, out = distance from the body's centre line. out is scaled by reach.
 */
const WING: [number, number][] = [
  [-0.03, 0.045], // root, leading edge
  [0.0, 0.17], // elbow
  [0.02, 0.21], // wrist
  [0.09, 0.4], // first finger tip (wing tip), swept back
  [0.12, 0.25], // scallop
  [0.18, 0.33], // second finger tip
  [0.185, 0.19], // scallop
  [0.25, 0.24], // third finger tip
  [0.235, 0.12], // scallop
  [0.285, 0.14], // fourth finger tip
  [0.21, 0.05], // root, trailing edge
];
/** Arm (root → elbow → wrist) and finger bones (wrist → each finger tip). */
const BONES: [number, number][] = [
  [0, 1],
  [1, 2],
  [2, 3],
  [2, 5],
  [2, 7],
  [2, 9],
];
const BONE_WIDTH = 0.009;
/** The wingtip, for trails. */
export const WING_TIP = WING[3];

/** Horns sweep back from the brow: (s, a) triangle corners. */
const HORN: [number, number][] = [
  [0.045, 0.036],
  [0.085, 0.028],
  [0.19, 0.1],
];
/** Small hind legs tucked against the hips. */
const LEG: [number, number][] = [
  [0.5, 0.03],
  [0.55, 0.03],
  [0.575, 0.075],
];
/** Scale rows along the body, and scales across it (in units of the half-width). */
const SCALE_ROW = 0.045;
const SCALE_COL = 0.34;

export const enum Part {
  None,
  Body,
  Spike,
  Eye,
  Horn,
  Wing,
  Bone,
  Leg,
  Scale,
}

export interface DragonHit {
  part: Part;
  /** 0 dark → 1 bright. */
  shade: number;
  /** For bones: their direction in the shoulder frame (back, out), for the stroke glyph. */
  back: number;
  out: number;
}

function inPolygon(x: number, y: number, poly: [number, number][], sx: number, sy: number) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0] * sx;
    const yi = poly[i][1] * sy;
    const xj = poly[j][0] * sx;
    const yj = poly[j][1] * sy;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/**
 * Body, head, horns and legs at spine coordinates (s, a = distance from the
 * spine, px). facing is how much the surface there turns toward the light.
 */
export function sampleDragonBody(s: number, a: number, side: number, L: number, facing: number, blink: boolean, out: DragonHit): boolean {
  const w = dragonHalfWidth(s) * L;
  if (a <= w) {
    const across = a / (w || 1);
    out.part = Part.Body;
    // Rounded back, lit from the top-left, flanks and belly falling into shadow.
    out.shade = 0.62 - across * across * 0.42 + facing * across * 0.26;
    if (s > 0.045 && s < 0.08 && across > 0.42 && across < 0.88) {
      // Eyes; a closed eye is just a dark slit.
      out.part = blink ? Part.Body : Part.Eye;
      out.shade = blink ? 0.12 : 1;
    } else if (s > 0.13 && s < 0.9 && across < 0.3 && (s * 30) % 1 < 0.42) {
      // A ridge of spikes down the spine, shrinking toward the tail.
      out.part = Part.Spike;
      out.shade = 0.9 - 0.3 * smoothstep(0.5, 0.9, s);
    } else if (s < 0.03) {
      out.shade = Math.max(out.shade, 0.74); // pale snout
    } else if (s > 0.13 && s < 0.92) {
      // Overlapping scales in offset rows: a dark crescent along each scale's trailing edge.
      const row = s / SCALE_ROW;
      const offset = Math.floor(row) % 2 === 0 ? 0 : 0.5;
      const lx = (((across * side) / SCALE_COL + offset) % 1 + 1) % 1;
      const ly = row % 1;
      if (ly > 0.7 && Math.abs(lx - 0.5) < 0.42) out.part = Part.Scale;
    }
    return true;
  }
  if (inPolygon(s * L, a, HORN, L, L)) {
    out.part = Part.Horn;
    out.shade = 0.85;
    return true;
  }
  if (inPolygon(s * L, a, LEG, L, L)) {
    out.part = Part.Leg;
    out.shade = 0.42;
    return true;
  }
  out.part = Part.None;
  return false;
}

function nearSegment(x: number, y: number, p: [number, number], q: [number, number], sx: number, sy: number, width: number) {
  const px = p[0] * sx;
  const py = p[1] * sy;
  const dx = q[0] * sx - px;
  const dy = q[1] * sy - py;
  const t = clamp(((x - px) * dx + (y - py) * dy) / (dx * dx + dy * dy || 1), 0, 1);
  return Math.hypot(x - px - dx * t, y - py - dy * t) < width;
}

/**
 * A wing at shoulder-frame coordinates (back = px behind the shoulder, out = px
 * from the centre line). reach shortens the span; sweep pushes the hand back
 * (each upstroke, and folding); dim darkens a raised or inside wing.
 */
export function sampleWing(back: number, outward: number, L: number, reach: number, sweep: number, dim: number, out: DragonHit): boolean {
  const sy = L * reach;
  // Sweep moves the outer wing back, more toward the tip.
  const p = clamp(outward / (0.4 * sy || 1), 0, 1);
  const b = back - sweep * L * Math.pow(p, 1.6);
  if (b < -0.04 * L || b > 0.3 * L || !inPolygon(b, outward, WING, L, sy)) return false;
  for (const [i, j] of BONES) {
    if (nearSegment(b, outward, WING[i], WING[j], L, sy, BONE_WIDTH * L)) {
      out.part = Part.Bone;
      out.shade = clamp(0.9 - dim, 0.2, 1);
      out.back = (WING[j][0] - WING[i][0]) * L;
      out.out = (WING[j][1] - WING[i][1]) * sy;
      return true;
    }
  }
  out.part = Part.Wing;
  // Membrane: thin and dark near the body, catching more light toward the edge.
  out.shade = clamp(0.16 + 0.2 * p - dim * 0.5, 0.04, 1);
  return true;
}

/** How far any part of the dragon reaches from its spine, as a fraction of L. */
export const DRAGON_REACH = 0.55;
