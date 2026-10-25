/**
 * Dragon anatomy, seen from above, designed for the character grid.
 *
 * Every part has a minimum size in cells as well as a size in body lengths:
 * the renderer draws a fully covered cell as a solid shaded block but a partly
 * covered one as a single loose glyph, so anything thinner than a cell breaks
 * into dots. ascii-sharks gets away without this because no part of a shark is
 * under two cells wide; a dragon's neck, tail, horns and wing bones are.
 *
 * The body (head, horns, ridge, legs, tail) is sampled in the shark renderer's
 * spine coordinates: s along the spine from the snout, a across it in px. The
 * wings hang on a rigid shoulder frame instead, so they stay crisp while the
 * neck and tail sway (after ascii-birds by FP2003). The head is oversized so
 * the face reads at a few cells across (kim-wing's ascii-animation notes).
 */
import { clamp, smoothstep } from "./math";

/** Where the wings hinge, as a fraction of length from the snout. */
export const SHOULDER = 0.27;

/** Half-width of the body along the spine as a fraction of length, s ∈ [0, 1] snout → tail tip. */
export function dragonHalfWidth(s: number) {
  if (s < 0.03) return 0.012 + (0.043 * s) / 0.03; // snout, tapering to a point
  if (s < 0.11) return 0.055 + 0.01 * Math.sin(((s - 0.03) / 0.08) * Math.PI); // skull and jaw
  if (s < 0.135) return 0.055 - (0.017 * (s - 0.11)) / 0.025; // throat
  if (s < 0.22) return 0.038 + (0.012 * (s - 0.135)) / 0.085; // neck: pinched to about 0.6 of the skull
  if (s < 0.5) return 0.05 + 0.036 * Math.sin(((s - 0.22) / 0.28) * Math.PI); // chest and belly
  if (s < 0.57) return 0.05 - (0.012 * (s - 0.5)) / 0.07; // hips
  // Tail: thins evenly from the hips to a floor of about 15% of the chest.
  const t = Math.min(1, (s - 0.57) / 0.41);
  return 0.011 + 0.027 * Math.pow(1 - t, 1.3);
}

/**
 * The least half-width, in cells, each part may shrink to on a small screen:
 * a skull at least 4 cells wide, a neck pinched to about half of it so the
 * head reads apart from the chest, and a tail that never drops under about
 * 1.5 cells across.
 */
function minHalfCells(s: number) {
  if (s < 0.03) return 0.6 + (1.4 * s) / 0.03;
  if (s < 0.11) return 2.0;
  if (s < 0.135) return 2.0 - (1.0 * (s - 0.11)) / 0.025;
  if (s < 0.22) return 1.0;
  if (s < 0.57) return 1.4;
  return 1.4 - (0.65 * Math.min(1, (s - 0.57) / 0.41));
}

/** Half-width in px of the body at s, for a dragon of length L on a grid of cell px. */
export function bodyHalfWidth(s: number, L: number, cell: number) {
  return Math.max(dragonHalfWidth(s) * L, minHalfCells(s) * cell);
}

/**
 * Sway of the spine along its length, as a multiple of the shark renderer's
 * body wave: a little in the neck, none through the chest the wings hang
 * on, growing down the tail.
 */
export function dragonSway(s: number) {
  // A flier's body is stiff: the head holds steady and the chest the wings hang on doesn't
  // bend; only the tail trails in a slow S (no swimming ripple, after ascii-birds' rigid raptors).
  if (s < 0.5) return 0;
  return 0.6 * Math.pow(s, 1.6) * smoothstep(0.5, 0.75, s);
}

/**
 * Wing outline at full reach in the shoulder frame: back = distance behind the
 * shoulder, out = distance from the body's centre line. out is scaled by reach.
 * Seen from above, a dragon is mostly its wings, so their outline carries its
 * identity: three long, well separated finger spikes with deep scallops between,
 * the classic bat-wing read. A fourth finger quantised into ragged steps.
 */
const WING: [number, number][] = [
  [-0.03, 0.045], // root, leading edge
  [0.0, 0.17], // elbow
  [0.02, 0.23], // wrist
  [0.07, 0.47], // first finger tip: the wingtip, far out
  [0.11, 0.27], // scallop, cut deep toward the wrist
  [0.21, 0.42], // second finger tip
  [0.18, 0.2], // scallop
  [0.32, 0.31], // third finger tip
  [0.24, 0.12], // scallop
  [0.22, 0.055], // root, trailing edge
];
/** Arm (root → elbow → wrist) and finger bones (wrist → each finger tip). */
const ARM: [number, number][] = [
  [0, 1],
  [1, 2],
];
const FINGERS: [number, number][] = [
  [2, 3],
  [2, 5],
  [2, 7],
];
/** The wingtip, for trails. */
export const WING_TIP = WING[3];
/**
 * Span multiplier on the outline's outward coordinates. A dragon seen from below
 * reads by its wings being far wider than its body is long (about 1.5×), as in
 * every flying-dragon silhouette; at 1× it read as a cross or a mitten.
 */
export const WING_SPAN = 1.5;
/** First outline point past the wrist: the fingers and scallops, which fan open on a downstroke. */
const FAN_FROM = 3;

export const enum Part {
  None,
  Body,
  Ridge,
  Eye,
  Horn,
  Wing,
  Bone,
  Leg,
  Nostril,
  Brow,
  /** Pale tooth line along the jaw. */
  Jaw,
  /** Bone-coloured spikes, barbs and claws. */
  Spike,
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

/** Whether (x, y) lies within a capsule from p to q whose half-thickness tapers from r0 to r1. */
function inCapsule(x: number, y: number, px: number, py: number, qx: number, qy: number, r0: number, r1: number) {
  const dx = qx - px;
  const dy = qy - py;
  const t = clamp(((x - px) * dx + (y - py) * dy) / (dx * dx + dy * dy || 1), 0, 1);
  return Math.hypot(x - px - dx * t, y - py - dy * t) <= r0 + (r1 - r0) * t;
}

/** Where the eyes sit along the head, as a fraction of length. */
const EYE_S = 0.072;
export { EYE_S };

/**
 * Body, head, horns and legs at spine coordinates (s, a = distance from the
 * spine, px). cell is the grid's cell size in px; facing is how much the
 * surface there turns toward the light.
 */
export function sampleDragonBody(s: number, a: number, L: number, cell: number, facing: number, blink: boolean, out: DragonHit): boolean {
  const u = s * L;
  const w = bodyHalfWidth(s, L, cell);
  if (s >= 0 && s <= 1 && a <= w) {
    const across = a / (w || 1);
    out.part = Part.Body;
    // Rounded back, lit from the top-left, flanks and belly falling into shadow.
    out.shade = 0.62 - across * across * 0.42 + facing * across * 0.26;
    const eyeU = EYE_S * L;
    if (u > eyeU + 0.55 * cell && u < eyeU + 1.5 * cell && across > 0.35) {
      // Brow ridge over the eyes (the eyes themselves are stamped by the renderer afterwards).
      out.part = Part.Brow;
      out.shade = 0.88;
    } else if (u < Math.max(0.025 * L, 0.9 * cell) && across > 0.25 && across < 0.75) {
      out.part = Part.Nostril;
      out.shade = 0.08;
    } else if (s < 0.035) {
      out.shade = Math.max(out.shade, 0.8); // bright snout tip
    } else if (s < 0.105 && across > 0.78) {
      out.part = Part.Jaw;
      out.shade = 0.5;
    } else if (s > 0.135 && s < 0.9 && across < Math.max(0.06, (0.3 * cell) / w)) {
      // One continuous ridge down the spine, a little lighter than the hide around it.
      out.part = Part.Ridge;
      out.shade = Math.min(1, out.shade + 0.12 * (1 - smoothstep(0.5, 0.9, s)));
    } else if (s > 0.6 && s < 0.95 && (u / (2.2 * cell)) % 1 < 0.35) {
      // Faint bands across the tail, so it reads as a limb rather than a stick.
      out.shade *= 0.88;
    }
    return true;
  }
  if (s > 0.62 && s < 0.86) {
    // A few spikes along the tail's edges, well spaced, shrinking toward the tip.
    const period = Math.max(0.11 * L, 5 * cell);
    const f = (u % period) / period;
    const len = Math.max(0.02 * L, 1.0 * cell) * (1 - 0.5 * (s - 0.62) / 0.24);
    if (f < 0.3 && a > w && a < w + len * (1 - Math.abs(f - 0.15) / 0.15)) {
      out.part = Part.Spike;
      out.shade = 0.8;
      return true;
    }
  }
  if (s > 0.86) {
    // A small spade at the tip: a leaf, widest a little behind its point.
    const tipU = 0.99 * L;
    const len = Math.max(0.09 * L, 4 * cell);
    const wide = Math.max(0.04 * L, 2 * cell);
    if (
      inPolygon(u, a, [[tipU / L, 0], [(tipU - 0.5 * len) / L, wide / L], [(tipU - 0.85 * len) / L, (0.55 * wide) / L], [(tipU - len) / L, 0]], L, L)
    ) {
      out.part = Part.Spike;
      out.shade = 0.85;
      return true;
    }
  }
  // Horns: thick at the brow, swept back and out to a point.
  const headW = bodyHalfWidth(0.07, L, cell);
  const hornU = EYE_S * L + 1.1 * cell;
  const hornA = headW * 0.6;
  const hornTipU = hornU + Math.max(0.12 * L, 4 * cell);
  const hornTipA = hornA + Math.max(0.05 * L, 1.6 * cell);
  if (inCapsule(u, a, hornU, hornA, hornTipU, hornTipA, Math.max(0.014 * L, 0.6 * cell), 0.3 * cell)) {
    out.part = Part.Horn;
    out.shade = 0.85;
    return true;
  }
  // Hind legs, tucked back along the hips.
  const hipW = bodyHalfWidth(0.52, L, cell);
  if (inCapsule(u, a, 0.52 * L, hipW * 0.8, 0.6 * L, hipW + Math.max(0.035 * L, 1.4 * cell), 0.5 * cell, 0.4 * cell)) {
    out.part = Part.Leg;
    out.shade = 0.45;
    return true;
  }
  out.part = Part.None;
  return false;
}

/**
 * A wing at shoulder-frame coordinates (back = px behind the shoulder, out = px
 * from the centre line). reach shortens the span; sweep pushes the hand back
 * (each upstroke, and folding); dim darkens a raised or inside wing.
 */
export function sampleWing(
  back: number,
  outward: number,
  L: number,
  cell: number,
  reach: number,
  sweep: number,
  dim: number,
  spread: number,
  out: DragonHit,
): boolean {
  const sy = L * reach * WING_SPAN;
  // On a downstroke the fingers fan apart: each later finger and scallop swings further back.
  const wing = spread > 0 ? fanned(spread) : WING;
  // Sweep moves the outer wing back, more toward the tip.
  const p = clamp(outward / (0.4 * sy || 1), 0, 1);
  const b = back - sweep * L * Math.pow(p, 1.6);
  if (b < -0.05 * L || b > 0.31 * L) return false;
  const inside = inPolygon(b, outward, wing, L, sy);
  // A raised or inside wing is drawn simpler: its arm and leading finger only, no veins,
  // so the far side doesn't turn into a tangle of strokes.
  const simple = dim > 0.2;
  // Bones are one cell wide: a single clean stroke along each, where thicker struts
  // doubled up into bands of slashes.
  const arm = Math.max(0.008 * L, 0.4 * cell);
  const finger = Math.max(0.006 * L, 0.32 * cell);
  for (const [bones, r0, r1] of [
    [ARM, arm, arm],
    [simple ? FINGERS.slice(0, 1) : FINGERS, finger, finger * 0.6],
  ] as const) {
    for (const [i, j] of bones) {
      const [pb, po] = wing[i];
      const [qb, qo] = wing[j];
      if (inCapsule(b, outward, pb * L, po * sy, qb * L, qo * sy, r0, r1)) {
        if (bones !== ARM) {
          // Fingers read as lighter lines through the membrane, not strokes: only the arm,
          // the wing's leading edge, carries stroke glyphs, so the wing has one clear line.
          out.part = Part.Wing;
          out.shade = clamp(0.62 - dim * 0.5, 0.2, 1);
          return true;
        }
        out.part = Part.Bone;
        out.shade = clamp(0.92 - dim, 0.25, 1);
        out.back = (qb - pb) * L;
        out.out = (qo - po) * sy;
        return true;
      }
    }
  }
  // A hooked claw on the wrist, pointing forward.
  const [wb, wo] = wing[2];
  const clawLen = Math.max(0.045 * L, 1.6 * cell);
  if (inCapsule(b, outward, wb * L, wo * sy, wb * L - clawLen, wo * sy + clawLen * 0.35, 0.5 * cell, 0.2 * cell)) {
    out.part = Part.Spike;
    out.shade = clamp(1 - dim, 0.3, 1);
    return true;
  }
  if (!inside) return false;
  // Membrane: darker near the body where it is thick, catching more light toward the edge,
  // and brightest along the leading edge (as ascii-birds lights its wings).
  let shade = 0.3 + 0.32 * p - dim * 0.5;
  for (let k = 0; k < 3; k++) {
    const [pb, po] = wing[k];
    const [qb, qo] = wing[k + 1];
    if (inCapsule(b, outward, pb * L, po * sy, qb * L, qo * sy, 1.6 * cell, 1.6 * cell)) {
      shade += 0.18;
      break;
    }
  }
  // Faint veins fanning out from the wrist between the finger bones (no reference draws these; our own).
  const ang = Math.atan2(outward - wo * sy, b - wb * L);
  const fingerAngles = FINGERS.map(([, j]) => Math.atan2((wing[j][1] - wo) * sy, (wing[j][0] - wb) * L));
  for (let k = 0; !simple && k < fingerAngles.length - 1; k++) {
    const mid = (fingerAngles[k] + fingerAngles[k + 1]) / 2;
    const dist = Math.hypot(outward - wo * sy, b - wb * L);
    if (dist > 2 * cell && Math.abs(ang - mid) * dist < 0.35 * cell) {
      shade -= 0.12;
      break;
    }
  }
  out.part = Part.Wing;
  out.shade = clamp(shade, 0.08, 1);
  return true;
}

/** The wing outline with its fingers fanned open by spread (0..1). */
function fanned(spread: number): [number, number][] {
  // Only the finger tips move; shifting the scallops too let the outline cross itself and hole the wing.
  return WING.map(([b, o], i) => (i >= FAN_FROM && i < WING.length - 1 && (i - FAN_FROM) % 2 === 0 ? [b + spread * 0.014 * (i - FAN_FROM + 2), o] : [b, o]));
}

/** How far any part of the dragon reaches from its spine, as a fraction of L. */
export const DRAGON_REACH = 0.76;
