/**
 * Prototype: the white dragon from prototype/white-ref.png, rebuilt in 3D and drawn
 * in ASCII. The model is traced from the reference itself: every point below is a
 * pixel in that 736×1308 image, so seen from straight above (the reference's own
 * view, a drone shot) the render lands on the photo, which ?overlay checks and an
 * overlap score measures. The dragon has real depth (a lofted body, wings hinged at
 * the shoulder), so it can still flap and be seen from other angles.
 *
 * URL params: ?cols=190|240|280 (characters across the screen), ?view=compare|overlay|raw,
 * ?flap=0 (wings level; omit to animate), ?el=90 (camera elevation; 90 = the reference).
 */
import * as THREE from "three";
import { clamp, hash3 } from "../src/math";

const params = new URLSearchParams(location.search);
const COLS = Number(params.get("cols") ?? 240);
const VIEW = params.get("view") ?? "compare";
const FLAP = params.has("flap") ? Number(params.get("flap")) : null;
const EL = Number(params.get("el") ?? 90) * (Math.PI / 180);

// Reference image frame.
const REF_W = 736;
const REF_H = 1308;
const UNIT = 500; // reference pixels per model unit
const CX = 400;
const CY = 690;
/** A reference pixel (x right, y down) as a model point: x forward, y to the dragon's left, z up. */
const P = (x: number, y: number, z = 0) => new THREE.Vector3((x - CX) / UNIT, (CY - y) / UNIT, z / UNIT);

type Part = "hide" | "membrane" | "bone" | "horn" | "eye";
const PART_RGB: Record<Part, number> = { hide: 0xff0000, membrane: 0x00ff00, bone: 0x0000ff, horn: 0xffff00, eye: 0xff00ff };

// ── traced anatomy (reference pixels) ───────────────────────────────────

/** Spine from snout to tail tip, with the body's half-width there. */
const SPINE: [number, number, number][] = [
  [633, 656, 3], [615, 654, 10], [590, 654, 16], [565, 652, 20], [540, 655, 22], [510, 660, 22],
  [480, 665, 23], [450, 672, 30], [420, 684, 42], [385, 692, 50], [345, 698, 48], [305, 704, 38],
  [270, 710, 28], [230, 715, 20], [185, 717, 15], [140, 716, 11], [105, 708, 8], [85, 692, 5],
  [75, 672, 4], [76, 652, 2],
];

/** Wings: root on the body, wrist knuckle, finger tips (outermost first), and the scallop between each. */
const WINGS = [
  {
    // Upper (the dragon's left) wing, raised toward the top of the frame.
    hinge: 640,
    front: [372, 634] as const,
    wrist: [386, 420] as const,
    claw: [392, 392] as const,
    tips: [[138, 118], [132, 288], [155, 455], [236, 586]] as const,
    scallops: [[172, 222], [205, 392], [222, 515]] as const,
    back: [296, 642] as const,
    // The leading edge bows out between the wrist and the wingtip.
    lead: [[332, 330], [252, 232], [186, 160]] as const,
  },
  {
    // Lower (right) wing, sweeping down and back.
    hinge: 735,
    front: [382, 740] as const,
    wrist: [406, 884] as const,
    claw: [414, 908] as const,
    tips: [[96, 1185], [138, 1022], [186, 880], [258, 790]] as const,
    scallops: [[178, 1068], [198, 952], [228, 840]] as const,
    back: [268, 760] as const,
    lead: [[330, 1006], [242, 1095], [156, 1157]] as const,
  },
];

// ── geometry ───────────────────────────────────────────────────────────

function limb(a: THREE.Vector3, b: THREE.Vector3, r0: number, r1: number) {
  const len = Math.max(1e-4, a.distanceTo(b));
  const g = new THREE.CylinderGeometry(r1, r0, len, 10, 1, false);
  g.translate(0, len / 2, 0);
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize());
  g.applyMatrix4(new THREE.Matrix4().compose(a, q, new THREE.Vector3(1, 1, 1)));
  return g;
}

function sphere(c: THREE.Vector3, r: number) {
  const g = new THREE.SphereGeometry(r, 12, 10);
  g.translate(c.x, c.y, c.z);
  return g;
}

function merge(gs: THREE.BufferGeometry[]) {
  const pos: number[] = [];
  const nor: number[] = [];
  for (const g0 of gs) {
    const g = g0.index ? g0.toNonIndexed() : g0;
    if (!g.attributes.normal) g.computeVertexNormals();
    pos.push(...(g.attributes.position.array as Float32Array));
    nor.push(...(g.attributes.normal.array as Float32Array));
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
  return g;
}

/** The body: a tube along the traced spine, round in section (as deep as it is wide). */
function body(t: number) {
  const pts = SPINE.map(([x, y], i) => {
    // The tail sways a little; the rest holds still.
    const k = Math.max(0, (i - 11) / 8);
    return P(x, y + Math.sin(t * 0.9 - i * 0.5) * 6 * k * k * (FLAP === null ? 1 : 0));
  });
  const curve = new THREE.CatmullRomCurve3(pts, false, "catmullrom", 0.5);
  const seg = 220;
  const radial = 16;
  const pos: number[] = [];
  const idx: number[] = [];
  const up = new THREE.Vector3(0, 0, 1);
  for (let i = 0; i <= seg; i++) {
    const u = i / seg;
    const p = curve.getPointAt(u);
    const T = curve.getTangentAt(u);
    const N = new THREE.Vector3().crossVectors(up, T).normalize();
    const f = u * (SPINE.length - 1);
    const j = Math.min(SPINE.length - 2, Math.floor(f));
    const w = (SPINE[j][2] + (SPINE[j + 1][2] - SPINE[j][2]) * (f - j)) / UNIT;
    for (let r = 0; r < radial; r++) {
      const a = (r / radial) * Math.PI * 2;
      const q = p.clone().addScaledVector(N, Math.cos(a) * w).addScaledVector(up, Math.sin(a) * w * 0.85);
      pos.push(q.x, q.y, q.z);
    }
  }
  for (let i = 0; i < seg; i++)
    for (let r = 0; r < radial; r++) {
      const a = i * radial + r;
      const b = i * radial + ((r + 1) % radial);
      idx.push(a, a + radial, b, b, a + radial, b + radial);
    }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return { geometry: g, curve };
}

/** A wing as membrane + bones, turned about its hinge (along the body) by flap radians. */
function wing(w: (typeof WINGS)[number], flap: number, side: 1 | -1) {
  const hingeY = (CY - w.hinge) / UNIT;
  const turn = (v: THREE.Vector3) => {
    const dy = v.y - hingeY;
    const a = side * flap;
    return new THREE.Vector3(v.x, hingeY + dy * Math.cos(a), v.z + Math.abs(dy) * Math.sin(Math.abs(a)) * Math.sign(flap));
  };
  const T = (xy: readonly [number, number] | readonly number[]) => turn(P(xy[0], xy[1], 4));
  const wrist = T(w.wrist);
  // Leading edge: a smooth curve through the traced points. Trailing edge: each scallop a
  // curve between finger tips that passes through the traced scallop point.
  const lead = new THREE.CatmullRomCurve3([wrist, ...w.lead.map(T), T(w.tips[0])]).getPoints(24);
  const outline = [T(w.front), ...lead];
  const bend = (a: THREE.Vector3, mid: THREE.Vector3, c: THREE.Vector3) => {
    const ctrl = mid.clone().multiplyScalar(2).addScaledVector(a.clone().add(c), -0.5);
    return new THREE.QuadraticBezierCurve3(a, ctrl, c).getPoints(12).slice(1);
  };
  for (let i = 1; i < w.tips.length; i++) outline.push(...bend(T(w.tips[i - 1]), T(w.scallops[i - 1]), T(w.tips[i])));
  outline.push(T(w.back));
  // Fan the membrane from a point inside it, between the wrist and the root.
  const hub = wrist.clone().lerp(T(w.back), 0.45);
  const pos: number[] = [];
  for (let i = 0; i < outline.length; i++) {
    const a = outline[i];
    const b = outline[(i + 1) % outline.length];
    pos.push(hub.x, hub.y, hub.z, a.x, a.y, a.z, b.x, b.y, b.z);
  }
  const membrane = new THREE.BufferGeometry();
  membrane.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  membrane.computeVertexNormals();
  const r = 1 / UNIT;
  const bones = [
    limb(T(w.front), wrist, 9 * r, 7 * r),
    sphere(wrist, 8 * r),
    // The outermost finger runs along the leading edge to the wingtip.
    ...[wrist, ...w.lead.map(T)].map((p, i, arr) => limb(p, i + 1 < arr.length ? arr[i + 1] : T(w.tips[0]), (6 - i) * r, (5 - i) * r)),
    ...w.tips.slice(1).map((t) => limb(wrist, T(t), 4.5 * r, 2 * r)),
  ];
  const claw = limb(wrist, T(w.claw), 6 * r, 0.5 * r);
  return { membrane, bones: merge(bones), claw };
}

function legs() {
  const r = 1 / UNIT;
  const hind = [P(290, 712, -6), P(258, 742, -8), P(232, 758, -8)];
  const fore = [P(318, 690, -6), P(282, 668, -4), P(252, 657, -2)];
  const hide = merge([
    limb(hind[0], hind[1], 16 * r, 11 * r), sphere(hind[1], 11 * r), limb(hind[1], hind[2], 9 * r, 6 * r),
    limb(fore[0], fore[1], 10 * r, 7 * r), sphere(fore[1], 7 * r), limb(fore[1], fore[2], 6 * r, 5 * r),
  ]);
  const claws = merge([
    ...[[214, 760], [218, 770], [228, 772]].map(([x, y]) => limb(hind[2], P(x, y, -8), 3.5 * r, 0.4 * r)),
    ...[[236, 652], [238, 660], [244, 664]].map(([x, y]) => limb(fore[2], P(x, y, -2), 3 * r, 0.4 * r)),
  ]);
  return { hide, claws };
}

function horns(curve: THREE.CatmullRomCurve3) {
  const r = 1 / UNIT;
  const parts: THREE.BufferGeometry[] = [
    // The long swept-back horn, and the crest of spikes along the skull and jaw.
    limb(P(548, 630, 8), P(490, 602, 14), 6 * r, 0.6 * r),
    ...[[562, 628, 548, 610], [576, 631, 566, 614], [590, 635, 583, 621], [603, 641, 597, 630], [558, 676, 536, 692], [576, 671, 556, 686]].map(
      ([x0, y0, x1, y1]) => limb(P(x0, y0, 6), P(x1, y1, 8), 3.2 * r, 0.4 * r),
    ),
  ];
  // Spines down the neck, back and tail, along the upper edge, raked back.
  for (let u = 0.12; u < 0.97; u += 0.022) {
    const p = curve.getPointAt(u);
    const f = u * (SPINE.length - 1);
    const j = Math.min(SPINE.length - 2, Math.floor(f));
    const w = (SPINE[j][2] + (SPINE[j + 1][2] - SPINE[j][2]) * (f - j)) / UNIT;
    const T = curve.getTangentAt(u);
    const N = new THREE.Vector3(-T.y, T.x, 0).normalize(); // toward the upper edge
    const base = p.clone().addScaledVector(N, w * 0.75).setZ(w * 0.5);
    const len = (4 + w * UNIT * 0.32) * r;
    parts.push(limb(base, base.clone().addScaledVector(N, len).addScaledVector(T, -len * 0.9), (1.8 + w * UNIT * 0.08) * r, 0.3 * r));
  }
  return merge(parts);
}

// ── scene ─────────────────────────────────────────────────────────────

const RW = 552;
const RH = 981;
const renderer = new THREE.WebGLRenderer({ antialias: false, alpha: true, preserveDrawingBuffer: true });
renderer.setSize(RW, RH, false);
renderer.setClearColor(0x000000, 0);
const shadeTarget = new THREE.WebGLRenderTarget(RW, RH);
const partTarget = new THREE.WebGLRenderTarget(RW, RH);
// Shade in display (sRGB) values, as the reference is.
shadeTarget.texture.colorSpace = THREE.SRGBColorSpace;
const shadeBuf = new Uint8Array(RW * RH * 4);
const partBuf = new Uint8Array(RW * RH * 4);

const scene = new THREE.Scene();
const dragon = new THREE.Group();
scene.add(dragon);
const ambient = new THREE.AmbientLight(0xffffff, 1.15);
// Sunlight from the top right of the frame, as in the reference, and from above.
const key = new THREE.DirectionalLight(0xffffff, 1.3);
key.position.set(0.6, 0.8, 1.6);
scene.add(ambient, key);

// The camera frames exactly the reference image.
// The frustum is relative to the camera, which sits over the image's centre.
const camera = new THREE.OrthographicCamera(-REF_W / 2 / UNIT, REF_W / 2 / UNIT, REF_H / 2 / UNIT, -REF_H / 2 / UNIT, -10, 10);
function setCamera() {
  // Elevation 90° looks straight down, the reference's own view; lower tilts toward the dragon's right.
  const c = new THREE.Vector3((REF_W / 2 - CX) / UNIT, (CY - REF_H / 2) / UNIT, 0);
  camera.position.set(c.x, c.y - Math.cos(EL) * 3, Math.sin(EL) * 3);
  camera.up.set(0, 1, 0);
  camera.lookAt(c);
  camera.updateMatrixWorld();
}

const shadeMat: Record<Part, THREE.Material> = {
  hide: new THREE.MeshLambertMaterial({ color: 0xffffff }),
  membrane: new THREE.MeshLambertMaterial({ color: 0xa9a9a6, side: THREE.DoubleSide }),
  bone: new THREE.MeshLambertMaterial({ color: 0xf4f4f0 }),
  horn: new THREE.MeshLambertMaterial({ color: 0xffffff }),
  eye: new THREE.MeshBasicMaterial({ color: 0x404040 }),
};
const partMat = Object.fromEntries(
  (Object.keys(PART_RGB) as Part[]).map((p) => [p, new THREE.MeshBasicMaterial({ color: PART_RGB[p], side: THREE.DoubleSide })]),
) as unknown as Record<Part, THREE.Material>;

const meshes: { mesh: THREE.Mesh; part: Part }[] = [];
function add(g: THREE.BufferGeometry, part: Part) {
  const mesh = new THREE.Mesh(g, shadeMat[part]);
  dragon.add(mesh);
  meshes.push({ mesh, part });
}

function build(t: number, flap: number) {
  for (const { mesh } of meshes) {
    mesh.geometry.dispose();
    dragon.remove(mesh);
  }
  meshes.length = 0;
  const b = body(t);
  add(b.geometry, "hide");
  add(horns(b.curve), "horn");
  const l = legs();
  add(l.hide, "hide");
  add(l.claws, "horn");
  WINGS.forEach((w, i) => {
    const g = wing(w, flap, i === 0 ? 1 : -1);
    add(g.membrane, "membrane");
    add(g.bones, "bone");
    add(g.claw, "horn");
  });
  add(sphere(P(590, 656, 12), 4 / UNIT), "eye");
}

function renderPasses() {
  for (const { mesh, part } of meshes) mesh.material = shadeMat[part];
  renderer.setRenderTarget(shadeTarget);
  renderer.clear();
  renderer.render(scene, camera);
  renderer.readRenderTargetPixels(shadeTarget, 0, 0, RW, RH, shadeBuf);
  for (const { mesh, part } of meshes) mesh.material = partMat[part];
  renderer.setRenderTarget(partTarget);
  renderer.clear();
  renderer.render(scene, camera);
  renderer.readRenderTargetPixels(partTarget, 0, 0, RW, RH, partBuf);
  renderer.setRenderTarget(null);
}

// ── page ─────────────────────────────────────────────────────────────

const canvas = document.querySelector("canvas")!;
const ctx = canvas.getContext("2d", { alpha: false })!;
const ref = new Image();
ref.src = "./white-ref.png";
let W = 0;
let H = 0;
let cw = 6;
let ch = 9;

function resize() {
  const dpr = Math.min(devicePixelRatio || 1, 2);
  W = innerWidth;
  H = innerHeight;
  canvas.width = Math.round(W * dpr);
  canvas.height = Math.round(H * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  cw = W / COLS;
  ch = cw * 1.45;
  buildGlyphTable();
}

// Shape-matched edge glyphs (Alex Harri's method, as in dragon3d.ts): six sampling circles
// per cell; the glyph whose ink fills them most like the dragon covers the cell wins.
const CIRCLES = [[0.27, 0.22], [0.73, 0.16], [0.27, 0.52], [0.73, 0.46], [0.27, 0.82], [0.73, 0.76]];
const CIRCLE_R = 0.24;
const CHARSET = [..."._,'`-~^v()/\\|:"];
const CONTRAST = 1.7;
let glyphVecs = new Float32Array(0);
function buildGlyphTable() {
  const k = 4;
  const c = document.createElement("canvas");
  c.width = Math.ceil(cw * k);
  c.height = Math.ceil(ch * k);
  const g = c.getContext("2d", { willReadFrequently: true })!;
  g.font = `600 ${Math.max(5, ch * 0.74) * k}px ${getComputedStyle(canvas).fontFamily}`;
  g.textAlign = "center";
  g.textBaseline = "middle";
  const raw = new Float32Array(CHARSET.length * 6);
  const rr = CIRCLE_R * cw * k;
  CHARSET.forEach((chr, gi) => {
    g.clearRect(0, 0, c.width, c.height);
    g.fillStyle = "#fff";
    g.fillText(chr, (cw * k) / 2, (ch * k) / 2 + k * 0.5);
    const data = g.getImageData(0, 0, c.width, c.height).data;
    CIRCLES.forEach(([fx, fy], ci) => {
      const cx = fx * cw * k;
      const cy = fy * ch * k;
      let sum = 0;
      let n = 0;
      for (let y = Math.floor(cy - rr); y <= cy + rr; y++)
        for (let x = Math.floor(cx - rr); x <= cx + rr; x++) {
          if ((x - cx) ** 2 + (y - cy) ** 2 > rr * rr || x < 0 || y < 0 || x >= c.width || y >= c.height) continue;
          sum += data[(y * c.width + x) * 4 + 3] / 255;
          n++;
        }
      raw[gi * 6 + ci] = sum / (n || 1);
    });
  });
  for (let ci = 0; ci < 6; ci++) {
    let m = 0;
    for (let gi = 0; gi < CHARSET.length; gi++) m = Math.max(m, raw[gi * 6 + ci]);
    for (let gi = 0; gi < CHARSET.length; gi++) raw[gi * 6 + ci] /= m || 1;
  }
  glyphVecs = raw;
}
const matchVec = new Float32Array(6);
const RING = [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1], [0.7, 0.7], [-0.7, 0.7], [0.7, -0.7], [-0.7, -0.7]];
function shapeGlyph(x: number, y: number, sample: (px: number, py: number) => number) {
  const rr = CIRCLE_R * cw * 0.7;
  let vmax = 0;
  for (let ci = 0; ci < 6; ci++) {
    const cx = x + CIRCLES[ci][0] * cw;
    const cy = y + CIRCLES[ci][1] * ch;
    let sum = 0;
    for (const [dx, dy] of RING) sum += sample(cx + dx * rr, cy + dy * rr);
    matchVec[ci] = sum / RING.length;
    vmax = Math.max(vmax, matchVec[ci]);
  }
  if (vmax < 0.04) return null;
  for (let ci = 0; ci < 6; ci++) matchVec[ci] = vmax * Math.pow(matchVec[ci] / vmax, CONTRAST);
  let best = 0;
  let bestD = Infinity;
  for (let gi = 0; gi < CHARSET.length; gi++) {
    let d = 0;
    for (let ci = 0; ci < 6; ci++) d += (glyphVecs[gi * 6 + ci] - matchVec[ci]) ** 2;
    if (d < bestD) {
      bestD = d;
      best = gi;
    }
  }
  return CHARSET[best];
}

const IVORY: [number, number, number] = [1.0, 0.97, 0.9];
const ivory = (lv: number, pale = 0) => {
  const m = (v: number) => v + (1 - v) * pale;
  return `rgb(${Math.min(255, lv * m(IVORY[0]))},${Math.min(255, lv * m(IVORY[1]))},${Math.min(255, lv * m(IVORY[2]) + 4)})`;
};
const GRID: [number, number][] = [];
for (const gy of [0.18, 0.5, 0.82]) for (const gx of [0.2, 0.5, 0.8]) GRID.push([gx, gy]);

function partAt(i: number): Part | null {
  if (partBuf[i + 3] < 128) return null;
  const r = partBuf[i] > 128;
  const g = partBuf[i + 1] > 128;
  const b = partBuf[i + 2] > 128;
  return r && b ? "eye" : r && g ? "horn" : g ? "membrane" : b ? "bone" : "hide";
}

/**
 * The render as cells: each covered cell a tile toned by the light (the light does the
 * modelling, as in the reference), carrying a quiet glyph by tone; bones a touch darker so
 * the wings' structure shows; the silhouette's edge cells soft dots; the eye a dark cell.
 */
function drawCells(x0: number, y0: number, w: number) {
  const s = w / RW;
  const h = RH * s;
  const at = (px: number, py: number) => {
    const u = Math.floor((px - x0) / s);
    const v = Math.floor((py - y0) / s);
    if (u < 0 || v < 0 || u >= RW || v >= RH) return -1;
    return ((RH - 1 - v) * RW + u) * 4;
  };
  const c0 = Math.floor(x0 / cw);
  const c1 = Math.ceil((x0 + w) / cw);
  const r0 = Math.floor(y0 / ch);
  const r1 = Math.ceil((y0 + h) / ch);
  ctx.font = `600 ${Math.max(5, ch * 0.74)}px ${getComputedStyle(canvas).fontFamily}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (let r = r0; r <= r1; r++) {
    for (let c = c0; c <= c1; c++) {
      const x = c * cw;
      const y = r * ch;
      let filled = 0;
      for (const [gx, gy] of GRID) {
        const i = at(x + gx * cw, y + gy * ch);
        if (i >= 0 && partBuf[i + 3] > 128) filled++;
      }
      if (!filled) continue;
      const i = at(x + cw / 2, y + ch / 2);
      const part = i >= 0 ? partAt(i) : null;
      const l = i >= 0 ? shadeBuf[i] / 255 : 0.5;
      const px = x + cw / 2;
      const py = y + ch / 2 + 0.5;
      // Edge cells (and thin parts: tail, horns, claws, spikes) as a glyph shaped like
      // the part of the dragon that crosses the cell, bright, with no tile.
      if (filled < 9 || !part) {
        const covered = (sx: number, sy: number) => {
          const k = at(sx, sy);
          return k >= 0 && partBuf[k + 3] > 128 ? 1 : 0;
        };
        const g = shapeGlyph(x, y, covered);
        if (!g) continue;
        ctx.fillStyle = ivory(150 + 100 * Math.max(l, 0.4));
        ctx.fillText(g, px, py);
        continue;
      }
      if (part === "eye") {
        ctx.fillStyle = ivory(40);
        ctx.fillRect(x + 0.5, y + 0.5, cw - 0.5, ch - 0.5);
        continue;
      }
      let level = 40 + l * 215;
      // Bones catch the light as ridges across the membrane, as in the reference.
      if (part === "bone") level = Math.min(255, level * 1.12);
      if (part === "membrane") level *= 0.9;
      ctx.fillStyle = ivory(level, part === "horn" ? 0.2 : 0);
      // Seamless tiles: the surface reads as one skin, not a grid of squares.
      ctx.fillRect(x, y, cw + 0.5, ch + 0.5);
      const glyph = part === "bone" ? "-" : l > 0.82 ? "." : l > 0.62 ? ":" : l > 0.45 ? "=" : "+";
      ctx.fillStyle = ivory(level * 0.8);
      ctx.fillText(glyph, px, py);
    }
  }
}

/** Overlap of the dragon's silhouette with the reference's (intersection over union). */
let score = "";
function measureOverlap() {
  const c = document.createElement("canvas");
  c.width = RW;
  c.height = RH;
  const g = c.getContext("2d", { willReadFrequently: true })!;
  g.drawImage(ref, 0, 0, RW, RH);
  const d = g.getImageData(0, 0, RW, RH).data;
  let inter = 0;
  let union = 0;
  for (let v = 0; v < RH; v++)
    for (let u = 0; u < RW; u++) {
      const k = (v * RW + u) * 4;
      const [R, G, B] = [d[k], d[k + 1], d[k + 2]];
      const refIn = (R + G + B) / 3 > 150 && Math.abs(R - G) < 30 && Math.abs(G - B) < 35;
      const ours = partBuf[((RH - 1 - v) * RW + u) * 4 + 3] > 128;
      if (refIn && ours) inter++;
      if (refIn || ours) union++;
    }
  // Our silhouette as an image, for comparing offline against white-mask.png.
  const a = g.createImageData(RW, RH);
  for (let v = 0; v < RH; v++)
    for (let u = 0; u < RW; u++) {
      const k = (v * RW + u) * 4;
      a.data[k + 3] = 255;
      if (partBuf[((RH - 1 - v) * RW + u) * 4 + 3] > 128) a.data[k] = a.data[k + 1] = a.data[k + 2] = 255;
    }
  g.putImageData(a, 0, 0);
  (window as unknown as { silhouette: string }).silhouette = c.toDataURL("image/png");
  score = `silhouette overlap ${((100 * inter) / union).toFixed(1)}%`;
  (window as unknown as { overlap: string }).overlap = score;
}

let measured = false;
function frame(now: number) {
  const t = now / 1000;
  const f = (t * 0.3) % 1;
  const lift = f < 0.38 ? Math.cos((Math.PI * f) / 0.38) : -Math.cos((Math.PI * (f - 0.38)) / 0.62);
  build(t, FLAP ?? 0.25 * lift);
  setCamera();
  renderPasses();
  if (!measured && ref.complete && FLAP !== null) {
    measureOverlap();
    measured = true;
  }

  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, W, H);
  // Panels: the reference on the left, ours on the right, both at the same scale.
  const ph = H * 0.96;
  const pw = (ph * REF_W) / REF_H;
  const lx = W * 0.25 - pw / 2;
  const rx = W * 0.75 - pw / 2;
  const py = H * 0.02;
  if (ref.complete && VIEW !== "solo") ctx.drawImage(ref, lx, py, pw, ph);
  if (VIEW === "overlay" && ref.complete) {
    ctx.globalAlpha = 0.45;
    ctx.drawImage(ref, rx, py, pw, ph);
    ctx.globalAlpha = 1;
  }
  // A soft glow behind the dragon, as the reference's light blooms around it.
  const glow = ctx.createRadialGradient(rx + pw * 0.5, py + ph * 0.52, 0, rx + pw * 0.5, py + ph * 0.52, pw * 0.75);
  glow.addColorStop(0, "rgba(240,240,230,0.10)");
  glow.addColorStop(1, "rgba(240,240,230,0)");
  ctx.fillStyle = glow;
  ctx.fillRect(rx - pw * 0.3, py, pw * 1.6, ph);
  if (VIEW === "raw") {
    const img = new ImageData(RW, RH);
    for (let y = 0; y < RH; y++) img.data.set(shadeBuf.subarray((RH - 1 - y) * RW * 4, (RH - y) * RW * 4), y * RW * 4);
    const tmp = document.createElement("canvas");
    tmp.width = RW;
    tmp.height = RH;
    tmp.getContext("2d")!.putImageData(img, 0, 0);
    ctx.drawImage(tmp, rx, py, pw, ph);
  } else {
    drawCells(rx, py, pw);
  }
  ctx.font = "12px ui-monospace, Menlo, monospace";
  ctx.textAlign = "left";
  ctx.fillStyle = "#8a8f9c";
  ctx.fillText(`reference`, lx, py + 12);
  ctx.fillText(`ours · ${COLS} columns across · ${VIEW}${score ? " · " + score : ""}`, rx, py + 12);
  requestAnimationFrame(frame);
}

addEventListener("resize", resize);
resize();
requestAnimationFrame(frame);
