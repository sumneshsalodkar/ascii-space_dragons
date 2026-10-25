/**
 * Prototype: the same dragon drawn from the side (A) and from above (B),
 * through the scene's cell style (shaded tile + dense dark glyph, soft edge
 * glyphs, white eyes), to judge which reads as a dragon. Each view is painted
 * as greyscale shapes on an offscreen canvas, with a second canvas naming the
 * part under each pixel, then sampled into cells.
 */
import { clamp, hash3 } from "../src/math";

const PW = 640;
const PH = 400;
const SKIN_RAMP = ":;t%SX8#@";
const IVORY: [number, number, number] = [1.0, 0.96, 0.86];

type P = [number, number];
const PART = { body: "#ff0000", membrane: "#00ff00", spar: "#0000ff", horn: "#ffff00", eye: "#ff00ff" } as const;
type PartName = keyof typeof PART;

class Painter {
  shade: CanvasRenderingContext2D;
  part: CanvasRenderingContext2D;
  constructor() {
    const mk = () => {
      const c = document.createElement("canvas");
      c.width = PW;
      c.height = PH;
      return c.getContext("2d", { willReadFrequently: true })!;
    };
    this.shade = mk();
    this.part = mk();
  }
  clear() {
    this.shade.clearRect(0, 0, PW, PH);
    this.part.clearRect(0, 0, PW, PH);
  }
  private both(fn: (g: CanvasRenderingContext2D) => void, grey: number | CanvasGradient, part: PartName) {
    const v = typeof grey === "number" ? Math.round(clamp(grey, 0, 1) * 255) : 0;
    this.shade.fillStyle = typeof grey === "number" ? `rgb(${v},${v},${v})` : grey;
    this.part.fillStyle = PART[part];
    for (const g of [this.shade, this.part]) {
      g.beginPath();
      fn(g);
      g.fill();
    }
  }
  poly(points: P[], grey: number | CanvasGradient, part: PartName) {
    this.both((g) => points.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))), grey, part);
  }
  ellipse(x: number, y: number, rx: number, ry: number, rot: number, grey: number, part: PartName) {
    this.both((g) => g.ellipse(x, y, rx, ry, rot, 0, Math.PI * 2), grey, part);
  }
  circle(x: number, y: number, r: number, grey: number, part: PartName) {
    this.ellipse(x, y, r, r, 0, grey, part);
  }
  /** A tapered limb from a to b. */
  limb(a: P, b: P, r0: number, r1: number, grey: number, part: PartName) {
    const n = 10;
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      this.circle(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, r0 + (r1 - r0) * t, grey, part);
    }
  }
  /** Circles along a cubic curve, radius tapering r0 → r1. */
  tube(p0: P, p1: P, p2: P, p3: P, r0: number, r1: number, grey: number, part: PartName, spikes = 0): P[] {
    const pts: P[] = [];
    const n = 40;
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      const u = 1 - t;
      const x = u * u * u * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0];
      const y = u * u * u * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1];
      this.circle(x, y, r0 + (r1 - r0) * t, grey, part);
      pts.push([x, y]);
    }
    if (spikes) {
      // Small spines along one side of the tube (the top in profile).
      for (let i = 4; i < n - 4; i += spikes) {
        const [x, y] = pts[i];
        const [nx, ny] = pts[i + 1];
        const dx = nx - x;
        const dy = ny - y;
        const l = Math.hypot(dx, dy) || 1;
        const r = r0 + (r1 - r0) * (i / n);
        const ox = (dy / l) * r;
        const oy = (-dx / l) * r;
        const h = 6 + r * 0.45;
        this.poly(
          [
            [x + ox - (dx / l) * 5, y + oy - (dy / l) * 5],
            [x + ox + (dy / l) * h - (dx / l) * 6, y + oy - (dx / l) * h - (dy / l) * 6],
            [x + ox + (dx / l) * 5, y + oy + (dy / l) * 5],
          ],
          0.86,
          "horn",
        );
      }
    }
    return pts;
  }
  /** Light from the upper left: darken toward the bottom right over everything painted. */
  light() {
    const g = this.shade;
    g.save();
    g.globalCompositeOperation = "source-atop";
    const grad = g.createLinearGradient(0, 0, PW * 0.4, PH);
    grad.addColorStop(0, "rgba(255,255,255,0.12)");
    grad.addColorStop(0.5, "rgba(0,0,0,0)");
    grad.addColorStop(1, "rgba(0,0,0,0.38)");
    g.fillStyle = grad;
    g.fillRect(0, 0, PW, PH);
    g.restore();
  }
}

function rotate(p: P, c: P, a: number, sx = 1): P {
  const dx = (p[0] - c[0]) * sx;
  const dy = p[1] - c[1];
  return [c[0] + dx * Math.cos(a) - dy * Math.sin(a), c[1] + dx * Math.sin(a) + dy * Math.cos(a)];
}

/** A: side view, facing right. lift +1 wings raised, −1 wings down. */
function paintSide(p: Painter, lift: number) {
  p.clear();
  const S: P = [330, 172];
  // Wing in its raised pose, relative to the shoulder; flapping turns it about the shoulder.
  const wing = {
    elbow: [-25, -85] as P,
    wrist: [30, -150] as P,
    tips: [[-175, -140], [-160, -70], [-130, -18], [-95, 12]] as P[],
    scallops: [[-118, -98], [-110, -46], [-92, -10]] as P[],
    hip: [-115, 28] as P,
  };
  const angle = ((1 - lift) / 2) * 1.55;
  const drawWing = (offset: P, scale: number, membrane: number, spar: number) => {
    const at = (q: P): P => rotate([S[0] + offset[0] + q[0] * scale, S[1] + offset[1] + q[1] * scale], [S[0] + offset[0], S[1] + offset[1]], angle);
    const root = at([0, 0]);
    const outline: P[] = [root, at(wing.elbow), at(wing.wrist)];
    wing.tips.forEach((t, i) => {
      outline.push(at(t));
      if (i < wing.scallops.length) outline.push(at(wing.scallops[i]));
    });
    outline.push(at(wing.hip));
    p.poly(outline, membrane, "membrane");
    // Arm along the leading edge, then the finger spars fanning from the wrist, and the thumb claw.
    p.limb(root, at(wing.elbow), 10 * scale, 8 * scale, spar, "spar");
    p.limb(at(wing.elbow), at(wing.wrist), 8 * scale, 7 * scale, spar, "spar");
    for (const t of wing.tips) p.limb(at(wing.wrist), at(t), 6 * scale, 4 * scale, spar, "spar");
    const w = at(wing.wrist);
    p.limb(w, at([wing.wrist[0] + 26, wing.wrist[1] - 8]), 7, 3, 0.86, "horn");
  };
  drawWing([-20, -8], 0.85, 0.3, 0.2); // far wing, behind the body

  // Tail with a row of spines and a spade.
  const tail = p.tube([220, 205], [150, 245], [90, 255], [28, 205], 26, 6, 0.6, "body", 5);
  const [ex, ey] = tail[tail.length - 1];
  p.poly([[ex + 6, ey], [ex - 26, ey - 22], [ex - 14, ey + 2], [ex - 26, ey + 24]], 0.86, "horn");
  // Hind leg, tucked.
  p.ellipse(255, 222, 34, 26, 0.3, 0.55, "body");
  p.limb([262, 238], [292, 272], 12, 8, 0.55, "body");
  p.limb([292, 272], [318, 280], 8, 3, 0.86, "horn");
  p.limb([292, 272], [306, 294], 8, 3, 0.86, "horn");
  // Body: chest forward and deep, belly lighter.
  p.ellipse(300, 195, 92, 42, -0.06, 0.64, "body");
  p.ellipse(358, 186, 52, 42, -0.2, 0.66, "body");
  p.ellipse(305, 218, 74, 16, -0.04, 0.8, "body");
  // Spines along the back.
  for (let x = 250; x <= 380; x += 22) p.poly([[x - 7, 158 - (x - 250) * 0.06], [x, 140 - (x - 250) * 0.06], [x + 7, 158 - (x - 250) * 0.06]], 0.86, "horn");
  // Front leg, claws forward.
  p.limb([362, 215], [378, 252], 10, 7, 0.55, "body");
  p.limb([378, 252], [402, 258], 7, 3, 0.86, "horn");
  p.limb([378, 252], [396, 272], 7, 3, 0.86, "horn");
  // Thick neck rising to the head, with spines.
  p.tube([368, 175], [400, 160], [425, 140], [455, 118], 30, 21, 0.66, "body", 6);
  // Head: a heavy wedge skull, long snout, jaw line, brow, horns.
  p.poly(
    [
      [442, 108], [452, 92], [480, 86], [522, 98], [552, 110], [558, 121], [544, 130], [516, 134],
      [524, 140], [502, 151], [472, 147], [450, 134],
    ],
    0.72,
    "body",
  );
  p.poly([[466, 90], [510, 94], [506, 106], [468, 104]], 0.88, "horn");
  p.poly([[450, 100], [478, 84], [396, 46]], 0.9, "horn");
  p.poly([[444, 110], [466, 98], [388, 82]], 0.84, "horn");
  p.circle(546, 116, 5, 0.12, "body");
  p.circle(494, 112, 10, 1, "eye");
  drawWing([0, 0], 1, 0.5, 0.24); // near wing, over the body
  p.light();
}

/** B: from above, head up. lift shortens the span as the wings rise toward the viewer and back. */
function paintTop(p: Painter, lift: number) {
  p.clear();
  const span = 0.78 + 0.22 * ((1 + lift) / 2);
  for (const side of [-1, 1]) {
    const X = (x: number) => 320 + side * (320 - x) * -1;
    const W = (q: P): P => [320 + (X(q[0]) - 320) * (Math.abs(q[0] - 320) > 30 ? span : 1), q[1]];
    const shoulder: P = W([292, 170]);
    const elbow: P = W([222, 148]);
    const wrist: P = W([150, 118]);
    const tips = ([[18, 172], [50, 252], [118, 304], [208, 300]] as P[]).map(W);
    const scallops = ([[92, 196], [128, 246], [182, 268]] as P[]).map(W);
    const hip: P = W([296, 262]);
    const outline: P[] = [shoulder, elbow, wrist];
    tips.forEach((t, i) => {
      outline.push(t);
      if (i < scallops.length) outline.push(scallops[i]);
    });
    outline.push(hip);
    p.poly(outline, 0.5, "membrane");
    p.limb(shoulder, elbow, 10, 8, 0.24, "spar");
    p.limb(elbow, wrist, 8, 7, 0.24, "spar");
    for (const t of tips) p.limb(wrist, t, 6, 4, 0.24, "spar");
    p.limb(wrist, W([128, 92]), 7, 3, 0.86, "horn");
    // Legs out to the sides, claws spread.
    p.limb(W([296, 180]), W([258, 196]), 9, 6, 0.55, "body");
    p.limb(W([258, 196]), W([244, 186]), 4, 1.5, 0.86, "horn");
    p.limb(W([258, 196]), W([246, 204]), 4, 1.5, 0.86, "horn");
    p.limb(W([298, 262]), W([262, 286]), 10, 7, 0.55, "body");
    p.limb(W([262, 286]), W([248, 280]), 4, 1.5, 0.86, "horn");
    p.limb(W([262, 286]), W([252, 298]), 4, 1.5, 0.86, "horn");
  }
  // Tail, a slow S, spines on both edges, spade.
  const tail = p.tube([320, 285], [338, 320], [300, 352], [322, 392], 18, 5, 0.6, "body", 5);
  const [ex, ey] = tail[tail.length - 1];
  p.poly([[ex, ey + 18], [ex - 14, ey - 2], [ex, ey + 4], [ex + 14, ey - 2]], 0.86, "horn");
  // Body and a row of back spines.
  p.ellipse(320, 215, 46, 78, 0, 0.64, "body");
  for (let y = 150; y <= 280; y += 20) p.poly([[314, y], [320, y - 10], [326, y]], 0.86, "horn");
  // Short thick neck.
  p.poly([[302, 150], [304, 112], [336, 112], [338, 150]], 0.66, "body");
  // Head: broad wedge, blunt snout, brows, horns swept back and out.
  p.poly([[306, 40], [334, 40], [348, 68], [352, 98], [338, 114], [302, 114], [288, 98], [292, 68]], 0.72, "body");
  for (const side of [-1, 1]) {
    const x = (v: number) => 320 + side * v;
    p.poly([[x(6), 92], [x(24), 104], [x(64), 160]], 0.9, "horn");
    p.poly([[x(4), 70], [x(26), 66], [x(24), 78]], 0.88, "horn");
    p.circle(x(16), 84, 9, 1, "eye");
  }
  p.light();
}

/**
 * C: three-quarter view from slightly above, after the Sketchfab "Dragon flying"
 * static pose (prototype/reference-view.png): tail trailing up-left, body and
 * head angled down-right, the near wing sweeping down-left below the body and
 * the far wing up-right above it. lift turns both wings about their shoulders.
 */
function paintThreeQuarter(p: Painter, lift: number) {
  p.clear();
  const a = lift * 0.32;
  const S1: P = [362, 224]; // near shoulder
  const S2: P = [384, 204]; // far shoulder
  const wing = (shoulder: P, angle: number, pts: { wrist: P; tips: P[]; scallops: P[]; back: P }, membrane: number, spar: number) => {
    const at = (q: P) => rotate(q, shoulder, angle);
    const outline: P[] = [shoulder, at(pts.wrist)];
    pts.tips.forEach((t, i) => {
      outline.push(at(t));
      if (i < pts.scallops.length) outline.push(at(pts.scallops[i]));
    });
    outline.push(at(pts.back));
    p.poly(outline, membrane, "membrane");
    p.limb(shoulder, at(pts.wrist), 8, 6, spar, "spar");
    for (const t of pts.tips) p.limb(at(pts.wrist), at(t), 5, 3, spar, "spar");
    return at(pts.wrist);
  };
  // Far wing first, behind the body: up and to the right, foreshortened, a little darker.
  const farWrist = wing(
    S2,
    -a,
    { wrist: [441, 146], tips: [[492, 66], [578, 62], [520, 150]], scallops: [[500, 112], [524, 118]], back: [398, 196] },
    0.5,
    0.22,
  );
  p.limb(farWrist, [farWrist[0] + 6, farWrist[1] + 16], 6, 2, 0.86, "horn");
  // Tail: long, trailing up-left, spines along its top, a spade at the end.
  const tail = p.tube([340, 206], [292, 182], [214, 142], [128, 108], 15, 3, 0.6, "body", 4);
  const [ex, ey] = tail[tail.length - 1];
  p.poly([[ex - 18, ey - 8], [ex + 6, ey - 8], [ex + 10, ey + 6], [ex - 6, ey + 12]], 0.86, "horn");
  // Hind legs tucked under the hips.
  p.limb([344, 214], [352, 236], 8, 6, 0.55, "body");
  p.limb([352, 236], [366, 242], 4, 1.5, 0.86, "horn");
  p.limb([352, 236], [360, 248], 4, 1.5, 0.86, "horn");
  // Body angled down-right, deep chest, spines along the back.
  p.ellipse(366, 212, 42, 18, 0.42, 0.64, "body");
  p.ellipse(392, 224, 24, 18, 0.5, 0.66, "body");
  p.ellipse(372, 222, 30, 8, 0.42, 0.8, "body");
  for (let k = 0; k < 5; k++) {
    const x = 336 + k * 13;
    const y = 192 + k * 6;
    p.poly([[x - 5, y + 2], [x - 1, y - 11], [x + 5, y + 1]], 0.86, "horn");
  }
  // Front legs under the chest, claws forward.
  p.limb([396, 234], [404, 250], 6, 5, 0.55, "body");
  p.limb([404, 250], [416, 254], 4, 1.5, 0.86, "horn");
  p.limb([404, 250], [412, 262], 4, 1.5, 0.86, "horn");
  // Neck and head, pointing down-right: a heavy wedge skull, horns swept back and up.
  p.tube([396, 222], [408, 226], [416, 232], [424, 238], 13, 11, 0.66, "body", 3);
  // Head drawn about 1.45x life size: at this distance a true-scale skull is too few cells for horns.
  p.poly([[408, 228], [428, 217], [455, 228], [478, 251], [484, 266], [466, 269], [446, 260], [423, 254], [408, 243]], 0.74, "body");
  p.poly([[420, 222], [434, 217], [385, 185]], 0.9, "horn");
  p.poly([[431, 220], [443, 220], [414, 190]], 0.84, "horn");
  p.poly([[434, 231], [460, 237], [458, 244], [434, 240]], 0.88, "horn");
  p.circle(478, 260, 3.5, 0.12, "body");
  p.circle(447, 246, 8, 1, "eye");
  // Near wing over everything, down and to the left, full size.
  const nearWrist = wing(
    S1,
    a,
    { wrist: [350, 242], tips: [[256, 222], [242, 306], [284, 358]], scallops: [[302, 262], [298, 298]], back: [336, 286] },
    0.62,
    0.26,
  );
  p.limb(nearWrist, [nearWrist[0] + 14, nearWrist[1] + 8], 6, 2, 0.86, "horn");
  p.light();
}

// ── cell renderer ───────────────────────────────────────────────────

function partName(r: number, g: number, b: number): PartName {
  return r > 200 && b > 200 ? "eye" : r > 200 && g > 200 ? "horn" : g > 200 ? "membrane" : b > 200 ? "spar" : "body";
}

const canvas = document.querySelector("canvas")!;
const ctx = canvas.getContext("2d", { alpha: false })!;
const side = new Painter();
const top = new Painter();
const tq = new Painter();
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

const SAMPLES = [0.5, 0.5, 0.25, 0.3, 0.75, 0.3, 0.25, 0.72, 0.75, 0.72];

function renderView(p: Painter, x0: number, y0: number, w: number, h: number) {
  const shade = p.shade.getImageData(0, 0, PW, PH).data;
  const part = p.part.getImageData(0, 0, PW, PH).data;
  const s = Math.min((w * 0.92) / PW, (h * 0.8) / PH);
  const ox = x0 + (w - PW * s) / 2;
  const oy = y0 + (h - PH * s) / 2;
  const at = (px: number, py: number) => {
    const u = Math.floor((px - ox) / s);
    const v = Math.floor((py - oy) / s);
    if (u < 0 || v < 0 || u >= PW || v >= PH) return -1;
    return (v * PW + u) * 4;
  };
  const c0 = Math.floor(x0 / cw);
  const c1 = Math.floor((x0 + w) / cw);
  const r1 = Math.floor((y0 + h) / ch);
  for (let r = Math.floor(y0 / ch); r <= r1; r++) {
    for (let c = c0; c < c1; c++) {
      const x = c * cw;
      const y = r * ch;
      let hits = 0;
      for (let k = 0; k < SAMPLES.length; k += 2) {
        const i = at(x + SAMPLES[k] * cw, y + SAMPLES[k + 1] * ch);
        if (i >= 0 && shade[i + 3] > 128) hits++;
      }
      if (!hits) continue;
      const coverage = hits / 5;
      const i = at(x + cw / 2, y + ch / 2);
      const centre = i >= 0 && shade[i + 3] > 128;
      const key = (hash3(c, r, 9) * 4294967295) >>> 0;
      const cx = x + cw / 2;
      const cy = y + ch / 2 + 1;
      if (!centre || coverage < 0.6) {
        if (coverage < 0.4) continue;
        const g = 150;
        ctx.fillStyle = `rgb(${g * IVORY[0]},${g * IVORY[1]},${g * IVORY[2]})`;
        ctx.fillText(coverage >= 0.6 ? ":" : ".", cx, cy);
        continue;
      }
      const shadeV = shade[i] / 255;
      const pr = part[i];
      const pg = part[i + 1];
      const pb = part[i + 2];
      const name = partName(pr, pg, pb);
      // Structural lines (horns, claws, spars) take a stroke along their own direction.
      const stroke = () => {
        let best = 0;
        let bestN = -1;
        for (let d = 0; d < 4; d++) {
          const a = (d * Math.PI) / 4;
          let n = 0;
          for (const k of [-1.6, -0.8, 0.8, 1.6]) {
            const j = at(cx + Math.cos(a) * k * cw, y + ch / 2 + Math.sin(a) * k * cw);
            if (j >= 0 && part[j + 3] > 128 && partName(part[j], part[j + 1], part[j + 2]) === name) n++;
          }
          if (n > bestN) {
            bestN = n;
            best = d;
          }
        }
        return "-\\|/"[best];
      };
      let level = 46 + shadeV * 160;
      let pale = 0;
      let glyph: string;
      let ink: string | null = null;
      if (name === "eye") {
        ctx.fillStyle = "rgb(244,241,232)";
        ctx.fillRect(x + 1, y + 1, cw - 1, ch - 1);
        ctx.fillStyle = "#14130f";
        ctx.fillText("|", cx, cy);
        continue;
      } else if (name === "horn") {
        level = 110 + shadeV * 80;
        pale = 0.3;
        glyph = stroke();
      } else if (name === "membrane") {
        level = (34 + shadeV * 120) * 0.85;
        glyph = shadeV < 0.38 ? "." : shadeV < 0.55 ? ":" : ";";
      } else if (name === "spar") {
        level = 30 + shadeV * 60;
        glyph = stroke();
      } else {
        const jitter = ((key >>> 4) % 3) - 1;
        glyph = SKIN_RAMP[clamp(Math.floor((1 - shadeV) * (SKIN_RAMP.length - 0.01)) + jitter, 0, SKIN_RAMP.length - 1)];
      }
      const mix = (v: number) => v + (1 - v) * pale;
      const rgb = (l: number) => `rgb(${Math.min(255, l * mix(IVORY[0]))},${Math.min(255, l * mix(IVORY[1]))},${Math.min(255, l * mix(IVORY[2]) + 4)})`;
      ctx.fillStyle = rgb(level);
      ctx.fillRect(x + 1, y + 1, cw - 1, ch - 1);
      ink = level < 70 ? rgb(Math.max(level * 2.4, 120)) : shadeV > 0.55 ? "#0e0f13" : "#1b1d24";
      ctx.fillStyle = ink;
      ctx.fillText(glyph, cx, cy);
    }
  }
}

function frame(now: number) {
  const t = now / 1000;
  // A slow beat: quick downstroke, slower recovery, with a long hold at the top.
  const f = (t * 0.35) % 1;
  const lift = f < 0.38 ? Math.cos((Math.PI * f) / 0.38) : -Math.cos((Math.PI * (f - 0.38)) / 0.62);
  paintThreeQuarter(tq, lift);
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
  // The hero at its in-scene size, and a far dragon's size in the corner.
  renderView(tq, 0, 0, W * 0.72, H);
  renderView(tq, W * 0.62, H * 0.5, W * 0.38, H * 0.5);
  requestAnimationFrame(frame);
}

addEventListener("resize", resize);
resize();
requestAnimationFrame(frame);
