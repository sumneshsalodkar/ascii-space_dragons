/**
 * Dragon anatomy, seen from above, in the same body coordinates the shark
 * renderer uses: u along the spine from the snout (px), a across it (px, always
 * positive; the side is chosen by the caller). Everything is a fraction of the
 * dragon's length L.
 *
 * Wings are bat-like membranes stretched between an arm and four finger bones.
 * Their motion follows agent-petrel by zuomeizuoyang (MIT): long glides broken
 * by short bursts of wingbeats, and the wing on the inside of a turn shortening
 * as the body banks.
 */
import { TAU, clamp, smoothstep } from "./math";

/** Half-width of the body along the spine, s ∈ [0, 1] snout → tail tip. */
export function dragonHalfWidth(s: number) {
  if (s < 0.03) return 0.016 + (0.016 * s) / 0.03; // snout
  if (s < 0.09) return 0.032 + 0.006 * Math.sin(((s - 0.03) / 0.06) * Math.PI); // head and jaw
  if (s < 0.115) return 0.032 - (0.008 * (s - 0.09)) / 0.025; // throat
  if (s < 0.22) return 0.024 + (0.008 * (s - 0.115)) / 0.105; // neck
  if (s < 0.5) return 0.032 + 0.034 * Math.sin(((s - 0.22) / 0.28) * Math.PI); // chest and belly
  if (s < 0.57) return 0.032 - (0.004 * (s - 0.5)) / 0.07; // hips
  if (s < 0.92) return 0.028 - (0.02 * (s - 0.57)) / 0.35; // tail
  // Spade at the tail tip: a diamond.
  const k = (s - 0.92) / 0.08;
  return 0.008 + 0.03 * Math.sin(k * Math.PI) * (k < 0.6 ? k / 0.6 : 1);
}

/** Wing outline at full reach, as (u, a) fractions of L; a is scaled by the wing's reach. */
const WING: [number, number][] = [
  [0.24, 0.045], // root, leading edge
  [0.27, 0.17], // elbow
  [0.29, 0.21], // wrist
  [0.36, 0.4], // first finger tip (wing tip), swept back
  [0.39, 0.25], // scallop
  [0.45, 0.33], // second finger tip
  [0.455, 0.19], // scallop
  [0.52, 0.24], // third finger tip
  [0.505, 0.12], // scallop
  [0.555, 0.14], // fourth finger tip
  [0.48, 0.05], // root, trailing edge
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

/** Horns sweep back from the brow: (u, a) triangle corners. */
const HORN: [number, number][] = [
  [0.04, 0.026],
  [0.075, 0.02],
  [0.16, 0.075],
];
/** Small hind legs tucked against the hips. */
const LEG: [number, number][] = [
  [0.5, 0.028],
  [0.55, 0.028],
  [0.57, 0.07],
];

export const enum Part {
  None,
  Body,
  Spike,
  Eye,
  Horn,
  Wing,
  Bone,
  Leg,
}

export interface DragonHit {
  part: Part;
  /** 0 dark → 1 bright. */
  shade: number;
}

/**
 * Wing reach for one side at time t: long glides, then a burst of beats.
 * Banking shortens the inside wing (turn < 0 turns left, so the left wing tucks).
 */
export function wingReach(t: number, phase: number, turn: number, side: 1 | -1) {
  const cycle = (t * 1.25 + phase) % TAU;
  const flap = cycle < 2.6 ? Math.sin(cycle * 4.8) * 0.3 : Math.sin(t * 0.9 + phase) * 0.04;
  return clamp(1 + flap - turn * side * 0.16, 0.45, 1.4);
}

function inPolygon(u: number, a: number, poly: [number, number][], L: number, reach: number) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const ui = poly[i][0] * L;
    const ai = poly[i][1] * L * reach;
    const uj = poly[j][0] * L;
    const aj = poly[j][1] * L * reach;
    if (ai > a !== aj > a && u < ((uj - ui) * (a - ai)) / (aj - ai) + ui) inside = !inside;
  }
  return inside;
}

function nearSegment(u: number, a: number, p: [number, number], q: [number, number], L: number, reach: number, width: number) {
  const ux = p[0] * L;
  const ay = p[1] * L * reach;
  const dx = q[0] * L - ux;
  const dy = q[1] * L * reach - ay;
  const t = clamp(((u - ux) * dx + (a - ay) * dy) / (dx * dx + dy * dy || 1), 0, 1);
  return Math.hypot(u - ux - dx * t, a - ay - dy * t) < width;
}

/**
 * Classify a point in body coordinates. across is a / halfWidth (0 on the
 * spine, 1 at the flank) when the point is on the body; facing is how much the
 * surface there turns toward the light, from the caller's spine normal.
 */
export function sampleDragon(s: number, a: number, L: number, reach: number, facing: number, out: DragonHit): boolean {
  const u = s * L;
  const w = dragonHalfWidth(s) * L;
  if (a <= w) {
    const across = a / (w || 1);
    out.part = Part.Body;
    // Rounded back, lit from the top-left, flanks falling into shadow.
    out.shade = 0.6 - across * across * 0.4 + facing * across * 0.26;
    if (s > 0.04 && s < 0.068 && across > 0.45 && across < 0.9) {
      out.part = Part.Eye;
      out.shade = 1;
    } else if (s > 0.1 && s < 0.9 && across < 0.32 && ((s * 30) % 1) < 0.42) {
      // A ridge of spikes down the spine, shrinking toward the tail.
      out.part = Part.Spike;
      out.shade = 0.9 - 0.3 * smoothstep(0.5, 0.9, s);
    } else if (s < 0.025) {
      out.shade = Math.max(out.shade, 0.72); // pale snout
    }
    return true;
  }
  if (inPolygon(u, a, HORN, L, 1)) {
    out.part = Part.Horn;
    out.shade = 0.85;
    return true;
  }
  if (inPolygon(u, a, LEG, L, 1)) {
    out.part = Part.Leg;
    out.shade = 0.42;
    return true;
  }
  if (u > WING[0][0] * L * 0.95 && u < 0.56 * L && inPolygon(u, a, WING, L, reach)) {
    for (const [i, j] of BONES) {
      if (nearSegment(u, a, WING[i], WING[j], L, reach, BONE_WIDTH * L)) {
        out.part = Part.Bone;
        out.shade = 0.9;
        return true;
      }
    }
    out.part = Part.Wing;
    // Membrane: thin and dark near the body, catching more light toward the edge.
    out.shade = 0.16 + 0.2 * clamp(a / (0.4 * L * reach), 0, 1);
    return true;
  }
  out.part = Part.None;
  return false;
}

/** How far beyond the spine any part of the dragon reaches, as a fraction of L, at the widest wing reach. */
export const DRAGON_REACH = 0.4 * 1.4 + 0.02;
