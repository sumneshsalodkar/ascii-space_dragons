/**
 * Prototype: a full 3D dragon in the Game of Thrones mould (a wyvern: the wings
 * are its forelimbs, with a claw at each wrist, and a pair of heavy hind legs),
 * modelled from simple shapes with real volume, rendered offscreen with three.js
 * and then drawn into the scene's ASCII cells: a greyscale lighting pass gives
 * each cell its tone, and a flat-colour pass says which part of the dragon it is
 * (hide, membrane, bone, horn and claw, eye), which picks its glyph.
 *
 * Dragon frame: x forward, y to its left, z up; one unit ≈ snout to hips.
 * URL params: ?az=deg&el=deg (camera around and above), ?bank=deg, ?lift=-1..1
 * (freeze the wingbeat), ?ref (overlay the Sketchfab reference to compare).
 */
import * as THREE from "three";
import { clamp, hash3 } from "../src/math";

const params = new URLSearchParams(location.search);
const DEG = Math.PI / 180;
const AZ = Number(params.get("az") ?? -35) * DEG;
const EL = Number(params.get("el") ?? 12) * DEG;
const BANK = Number(params.get("bank") ?? 45) * DEG;
const FROZEN = params.has("lift") ? Number(params.get("lift")) : null;
/** ?outline=0 turns off the line glyphs along edges, to compare. */
const OUTLINE = params.get("outline") !== "0";
/** ?style=line draws the dragon as line art (outlines on black, sparse texture), not tiles. */
const LINE = params.get("style") === "line";
/** ?style=tiles keeps the tile renderer; the default matches each cell to a glyph's shape. */
const STYLE = params.get("style") ?? "hybrid";

type Part = "hide" | "membrane" | "bone" | "horn" | "eye";
const PART_RGB: Record<Part, number> = { hide: 0xff0000, membrane: 0x00ff00, bone: 0x0000ff, horn: 0xffff00, eye: 0xff00ff };
const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
const EYE = V(0.515, 0, 0.08);
const EYE_Y = 0.058;

// ── shapes ─────────────────────────────────────────────────────────────

/** Piecewise-linear table lookup: [[x, a, b], ...] sorted by x descending. */
function profile(table: number[][], x: number): [number, number] {
  if (x >= table[0][0]) return [table[0][1], table[0][2]];
  for (let i = 1; i < table.length; i++) {
    if (x >= table[i][0]) {
      const [x0, a0, b0] = table[i - 1];
      const [x1, a1, b1] = table[i];
      const k = (x - x1) / (x0 - x1);
      const e = k * k * (3 - 2 * k);
      return [a1 + (a0 - a1) * e, b1 + (b0 - b1) * e];
    }
  }
  const last = table[table.length - 1];
  return [last[1], last[2]];
}

/**
 * Head, neck, body and tail as one lofted tube along the spine: half-width and
 * half-height by distance along the body. A heavy wedge skull with a pinch behind
 * it, a short thick neck (a little shorter than the films' dragons), a deep chest,
 * and a tail thinning to a whip.
 */
const BODY_PROFILE = [
  [0.64, 0.014, 0.016], // snout tip
  [0.58, 0.04, 0.045],
  [0.5, 0.062, 0.075], // skull: drawn heavy, so it reads at a few cells
  [0.45, 0.062, 0.078],
  [0.41, 0.048, 0.056], // pinch behind the skull
  [0.33, 0.062, 0.07], // neck
  [0.24, 0.095, 0.102], // chest
  [0.12, 0.098, 0.096],
  [0.02, 0.08, 0.078], // hips
  [-0.15, 0.056, 0.054],
  [-0.45, 0.032, 0.03],
  [-0.78, 0.012, 0.012], // tail tip
]

function spinePoints(t: number): THREE.Vector3[] {
  // A slow S in the tail; the head and chest hold steady.
  const sway = (x: number, k: number) => Math.sin(t * 0.9 - x * 4) * k;
  return [
    V(0.63, 0, 0.036),
    V(0.57, 0, 0.042),
    V(0.5, 0, 0.052),
    V(0.44, 0, 0.056),
    V(0.38, 0, 0.044),
    V(0.3, 0, 0.022),
    V(0.2, 0, 0.0),
    V(0.08, 0, -0.012),
    V(-0.02, 0, -0.004),
    V(-0.2, sway(-0.2, 0.02), 0.012),
    V(-0.42, sway(-0.42, 0.05), 0.02),
    V(-0.62, sway(-0.62, 0.08), 0.006),
    V(-0.8, sway(-0.8, 0.11), -0.012),
  ];
}

/** A tube along a curve with an elliptical cross-section sized by fn(x). */
function loft(points: THREE.Vector3[], fn: (x: number) => [number, number], segments = 140, radial = 14) {
  const curve = new THREE.CatmullRomCurve3(points, false, "catmullrom", 0.5);
  const pos: number[] = [];
  const idx: number[] = [];
  const up = V(0, 0, 1);
  for (let i = 0; i <= segments; i++) {
    const u = i / segments;
    const p = curve.getPointAt(u);
    const T = curve.getTangentAt(u);
    const N = new THREE.Vector3().crossVectors(up, T).normalize(); // sideways
    const B = new THREE.Vector3().crossVectors(T, N).normalize(); // upward
    const [w, h] = fn(p.x);
    for (let j = 0; j < radial; j++) {
      const a = (j / radial) * Math.PI * 2;
      const q = p.clone().addScaledVector(N, Math.cos(a) * w).addScaledVector(B, Math.sin(a) * h);
      pos.push(q.x, q.y, q.z);
    }
  }
  for (let i = 0; i < segments; i++) {
    for (let j = 0; j < radial; j++) {
      const a = i * radial + j;
      const b = i * radial + ((j + 1) % radial);
      const c = (i + 1) * radial + j;
      const d = (i + 1) * radial + ((j + 1) % radial);
      idx.push(a, c, b, b, c, d);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return { geometry: g, curve };
}

/** A capsule (or cone, when r1 ≈ 0) from a to b. */
function limb(a: THREE.Vector3, b: THREE.Vector3, r0: number, r1: number) {
  const len = a.distanceTo(b);
  const g = new THREE.CylinderGeometry(r1, r0, len, 10, 1, false);
  g.translate(0, len / 2, 0);
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion().setFromUnitVectors(V(0, 1, 0), b.clone().sub(a).normalize());
  m.compose(a, q, V(1, 1, 1));
  g.applyMatrix4(m);
  return g;
}

function sphere(c: THREE.Vector3, r: number) {
  const g = new THREE.SphereGeometry(r, 10, 8);
  g.translate(c.x, c.y, c.z);
  return g;
}

function merge(gs: THREE.BufferGeometry[]) {
  // Minimal merge: non-indexed concatenation.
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

/**
 * One wing at a wingbeat angle (flap, radians up) and fold (fingers swept back):
 * an arm of shoulder, elbow and wrist, a hooked claw at the wrist, four long finger
 * spars fanning back from it, and a membrane stretched between them, scalloped
 * between the finger tips and joined to the flank back to the hips.
 */
function wing(side: 1 | -1, flap: number, fold: number) {
  const S = V(0.26, side * 0.05, 0.05);
  const E0 = V(0.19, 0.24, 0.09);
  const W0 = V(0.28, 0.46, 0.08);
  const tips0 = [V(0.12, 0.86, 0.03), V(-0.07, 0.72, 0.0), V(-0.2, 0.52, -0.01), V(-0.19, 0.3, 0.0)];
  const hip0 = V(-0.03, 0.06, 0.02);
  // Mirror to this side.
  const mirror = (p: THREE.Vector3) => V(p.x, side * p.y, p.z);
  const W = mirror(W0);
  // Fold: fingers swing back about the wrist.
  const foldAbout = (p: THREE.Vector3) => {
    const d = p.clone().sub(W);
    const a = side * fold;
    return W.clone().add(V(d.x * Math.cos(a) - d.y * Math.sin(a), d.x * Math.sin(a) + d.y * Math.cos(a), d.z));
  };
  // Flap: the whole wing turns about the body's long axis at the shoulder.
  const flapAbout = (p: THREE.Vector3) => {
    const d = p.clone().sub(S);
    const a = side * flap;
    return S.clone().add(V(d.x, d.y * Math.cos(a) - d.z * Math.sin(a), d.y * Math.sin(a) + d.z * Math.cos(a)));
  };
  const E = flapAbout(mirror(E0));
  const Wr = flapAbout(W);
  const tips = tips0.map((p) => flapAbout(foldAbout(mirror(p))));
  const hip = mirror(hip0);
  // Each scallop is a smooth arc between two finger tips, sagging toward the wrist.
  const scallop = (a: THREE.Vector3, b: THREE.Vector3, k: number) =>
    [0.25, 0.5, 0.75].map((u) => a.clone().lerp(b, u).lerp(Wr, k * Math.sin(Math.PI * u)));
  const outline = [
    tips[0], ...scallop(tips[0], tips[1], 0.32),
    tips[1], ...scallop(tips[1], tips[2], 0.32),
    tips[2], ...scallop(tips[2], tips[3], 0.3),
    tips[3], ...scallop(tips[3], hip, 0.18),
    hip, S, E,
  ];
  const pos: number[] = [];
  for (let i = 0; i < outline.length; i++) {
    const a = outline[i];
    const b = outline[(i + 1) % outline.length];
    pos.push(Wr.x, Wr.y, Wr.z, a.x, a.y, a.z, b.x, b.y, b.z);
  }
  const membrane = new THREE.BufferGeometry();
  membrane.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  membrane.computeVertexNormals();
  const bones = [limb(S, E, 0.02, 0.016), limb(E, Wr, 0.016, 0.013), ...tips.map((t) => limb(Wr, t, 0.011, 0.004)), sphere(Wr, 0.018)];
  // The wing's hand: a big hooked thumb claw at the wrist, the wyvern's "front leg".
  const claw = merge([
    limb(Wr, Wr.clone().add(V(0.09, side * 0.01, 0.02)), 0.017, 0.002),
    limb(Wr, Wr.clone().add(V(0.06, side * 0.03, -0.03)), 0.012, 0.001),
  ]);
  return { membrane, bones: merge(bones), claw };
}

/** Hind leg: thick thigh, shin, foot, three claws reaching forward. */
function hindLeg(side: 1 | -1) {
  const m = (x: number, y: number, z: number) => V(x, side * y, z);
  // Hanging well below the belly and behind the wings' roots, so they show from the side.
  const hip = m(-0.02, 0.055, -0.03);
  const knee = m(0.05, 0.1, -0.14);
  const ankle = m(-0.05, 0.11, -0.23);
  const foot = m(-0.01, 0.11, -0.29);
  const leg = merge([sphere(hip, 0.07), limb(hip, knee, 0.065, 0.048), sphere(knee, 0.048), limb(knee, ankle, 0.042, 0.03), sphere(ankle, 0.03), limb(ankle, foot, 0.03, 0.022)]);
  const claws = merge([-1, 0, 1].map((k) => limb(foot, foot.clone().add(V(0.08, side * k * 0.035, -0.045)), 0.016, 0.001)));
  return { leg, claws };
}

// ── scene ─────────────────────────────────────────────────────────────

const RW = 900;
const RH = 560;
const renderer = new THREE.WebGLRenderer({ antialias: false, alpha: true, preserveDrawingBuffer: true });
renderer.setSize(RW, RH, false);
renderer.setClearColor(0x000000, 0);
const shadeTarget = new THREE.WebGLRenderTarget(RW, RH);
const partTarget = new THREE.WebGLRenderTarget(RW, RH);
const shadeBuf = new Uint8Array(RW * RH * 4);
const partBuf = new Uint8Array(RW * RH * 4);

const scene = new THREE.Scene();
const dragon = new THREE.Group();
scene.add(dragon);
const ambient = new THREE.AmbientLight(0xffffff, 0.4);
const key = new THREE.DirectionalLight(0xffffff, 1.6);
scene.add(ambient, key, key.target);

const frustum = Number(params.get("zoom") ?? 0.6);
const camera = new THREE.OrthographicCamera((-frustum * RW) / RH, (frustum * RW) / RH, frustum, -frustum, -10, 10);
camera.up.set(0, 0, 1);

const shadeMat: Record<Part, THREE.Material> = {
  hide: new THREE.MeshLambertMaterial({ color: 0xffffff }),
  membrane: new THREE.MeshLambertMaterial({ color: 0xa8a8a8, side: THREE.DoubleSide }),
  bone: new THREE.MeshLambertMaterial({ color: 0x7a7a7a }),
  horn: new THREE.MeshLambertMaterial({ color: 0xffffff }),
  eye: new THREE.MeshBasicMaterial({ color: 0xffffff }),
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

function build(t: number, lift: number) {
  for (const { mesh } of meshes) {
    mesh.geometry.dispose();
    dragon.remove(mesh);
  }
  meshes.length = 0;
  const body = loft(spinePoints(t), (x) => profile(BODY_PROFILE, x));
  add(body.geometry, "hide");
  const c = body.curve;
  // Spines down the neck, back and tail, sized to the body beneath them.
  const spikes: THREE.BufferGeometry[] = [];
  for (let u = 0.22; u < 0.92; u += 0.09) {
    const p = c.getPointAt(u);
    const [, h] = profile(BODY_PROFILE, p.x);
    const base = p.clone().add(V(0, 0, h * 0.8));
    const tall = 0.02 + h * 0.7;
    spikes.push(limb(base, base.clone().add(V(-tall * 0.6, 0, tall)), 0.012 + h * 0.15, 0.001));
  }
  add(merge(spikes), "horn");
  // Spade at the tail tip.
  const tip = c.getPointAt(1);
  const before = c.getPointAt(0.97);
  const dir = tip.clone().sub(before).normalize();
  const sideV = new THREE.Vector3().crossVectors(V(0, 0, 1), dir).normalize();
  const spade = new THREE.BufferGeometry();
  const a = tip.clone().addScaledVector(dir, 0.05);
  const l = tip.clone().addScaledVector(sideV, 0.028).addScaledVector(dir, -0.005);
  const r = tip.clone().addScaledVector(sideV, -0.028).addScaledVector(dir, -0.005);
  const back = tip.clone().addScaledVector(dir, -0.03);
  spade.setAttribute("position", new THREE.Float32BufferAttribute([a, l, back, a, back, r].flatMap((v) => [v.x, v.y, v.z]), 3));
  spade.computeVertexNormals();
  add(spade, "horn");
  // Head: swept-back horns, a smaller lower pair, brow ridges, eyes.
  const horns: THREE.BufferGeometry[] = [];
  for (const s of [1, -1] as const) {
    horns.push(limb(V(0.46, s * 0.03, 0.11), V(0.27, s * 0.08, 0.22), 0.028, 0.003));
    horns.push(limb(V(0.47, s * 0.05, 0.05), V(0.35, s * 0.13, 0.06), 0.018, 0.002));
    horns.push(limb(V(0.53, s * 0.022, 0.07), V(0.47, s * 0.03, 0.078), 0.008, 0.006));
  }
  add(merge(horns), "horn");
  add(merge([sphere(EYE.clone().setY(EYE_Y), 0.015), sphere(EYE.clone().setY(-EYE_Y), 0.015)]), "eye");
  // Wings and legs.
  const flap = -0.15 + 0.6 * lift;
  const fold = 0.28 * Math.max(0, lift);
  for (const s of [1, -1] as const) {
    const w = wing(s, flap, fold);
    add(w.membrane, "membrane");
    add(w.bones, "bone");
    add(w.claw, "horn");
    const h = hindLeg(s);
    add(h.leg, "hide");
    add(h.claws, "horn");
  }
  dragon.position.z = -0.025 * lift;
}

/** The visible eye centres, projected into render pixels (y down). */
function eyeSpots() {
  const out: THREE.Vector2[] = [];
  dragon.updateMatrixWorld();
  for (const y of [EYE_Y, -EYE_Y]) {
    const p = EYE.clone().setY(y).applyMatrix4(dragon.matrixWorld);
    // Only the eye on the camera's side of the head shows.
    const normal = V(0, Math.sign(y), 0).transformDirection(dragon.matrixWorld);
    if (normal.dot(camera.position.clone().normalize()) < -0.1) continue;
    const ndc = p.project(camera);
    out.push(new THREE.Vector2(((ndc.x + 1) / 2) * RW, ((1 - ndc.y) / 2) * RH));
  }
  return out;
}

function setCamera() {
  const d = V(Math.cos(EL) * Math.cos(AZ), Math.cos(EL) * Math.sin(AZ), Math.sin(EL));
  camera.position.copy(d.multiplyScalar(3));
  camera.lookAt(0.05, 0, 0);
  camera.updateMatrixWorld();
  // Key light from the viewer's upper left, as for the planets.
  const right = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0);
  const up = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 1);
  const toCam = camera.position.clone().normalize();
  key.position.copy(toCam.multiplyScalar(1.2).addScaledVector(up, 1.4).addScaledVector(right, -1.2));
  dragon.rotation.set(BANK, 0, 0);
}

function renderPasses() {
  for (const { mesh, part } of meshes) mesh.material = shadeMat[part];
  renderer.setRenderTarget(shadeTarget);
  renderer.clear();
  renderer.render(scene, camera);
  renderer.readRenderTargetPixels(shadeTarget, 0, 0, RW, RH, shadeBuf);
  for (const { mesh, part } of meshes) mesh.material = partMat[part];
  ambient.visible = false;
  renderer.setRenderTarget(partTarget);
  renderer.clear();
  renderer.render(scene, camera);
  renderer.readRenderTargetPixels(partTarget, 0, 0, RW, RH, partBuf);
  ambient.visible = true;
  renderer.setRenderTarget(null);
}

// ── ASCII ─────────────────────────────────────────────────────────────

const canvas = document.querySelector("canvas")!;
const ctx = canvas.getContext("2d", { alpha: false })!;
let W = 0;
let H = 0;
let cw = 13;
let ch = 19;
let stars: [number, number, number][] = [];
const refImg = new Image();
refImg.src = "./reference-view.png";

function resize() {
  const dpr = Math.min(devicePixelRatio || 1, 2);
  W = innerWidth;
  H = innerHeight;
  canvas.width = Math.round(W * dpr);
  canvas.height = Math.round(H * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  // ?cols=180 tries a finer grid (the scene uses about 124 columns across).
  cw = params.has("cols") ? Math.max(4, Math.round(W / Number(params.get("cols")))) : clamp(Math.round(W / 124), 8, 13);
  ch = Math.round(cw * 1.45);
  stars = Array.from({ length: 140 }, (_, i) => [hash3(i, 1, 2) * W, hash3(i, 3, 4) * H, hash3(i, 5, 6)]);
  buildGlyphTable();
}

const SKIN_RAMP = ":;t%SX8#@";

// ── shape-matched glyphs (after Alex Harri, "ASCII characters are not pixels") ──

/** Six sampling circles per cell, two columns staggered vertically, as fractions of the cell. */
const CIRCLES: [number, number][] = [
  [0.27, 0.22],
  [0.73, 0.16],
  [0.27, 0.52],
  [0.73, 0.46],
  [0.27, 0.82],
  [0.73, 0.76],
];
const CIRCLE_R = 0.24; // radius, as a fraction of the cell width
/** Contour glyphs only: the shapes classic ASCII artists outline with. Letters read as text. */
const CHARSET = [..."._,'-=~^v()/\\|<>[]:;!\""];
let glyphVecs = new Float32Array(0);

/** Measure how much ink each glyph puts in each sampling circle, in the font that draws it. */
function buildGlyphTable() {
  const k = 4;
  const c = document.createElement("canvas");
  c.width = cw * k;
  c.height = ch * k;
  const g = c.getContext("2d", { willReadFrequently: true })!;
  g.font = `600 ${Math.round(ch * 0.74) * k}px ${getComputedStyle(canvas).fontFamily}`;
  g.textAlign = "center";
  g.textBaseline = "middle";
  const raw = new Float32Array(CHARSET.length * 6);
  const rr = CIRCLE_R * cw * k;
  CHARSET.forEach((chr, gi) => {
    g.clearRect(0, 0, c.width, c.height);
    g.fillStyle = "#fff";
    g.fillText(chr, (cw * k) / 2, (ch * k) / 2 + k);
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
  // Normalise each component by its largest value across glyphs, so all six span 0..1.
  for (let ci = 0; ci < 6; ci++) {
    let m = 0;
    for (let gi = 0; gi < CHARSET.length; gi++) m = Math.max(m, raw[gi * 6 + ci]);
    for (let gi = 0; gi < CHARSET.length; gi++) raw[gi * 6 + ci] /= m || 1;
  }
  glyphVecs = raw;
}

/**
 * Draw the rendered dragon as shape-matched glyphs: for each cell, sample the render's
 * light inside the six circles, sharpen the contrast between them, and pick the glyph
 * whose ink fills those circles most alike, so outlines follow the true curves with
 * ( ) / \ _ ' , and shading becomes glyph density. Ivory on black, no tiles.
 */
function drawShaped(x0: number, y0: number, w: number, dim: number, eyes: THREE.Vector2[] = []) {
  const s = w / RW;
  const h = RH * s;
  const lum = (px: number, py: number) => {
    const u = Math.floor((px - x0) / s);
    const v = Math.floor((py - y0) / s);
    if (u < 0 || v < 0 || u >= RW || v >= RH) return 0;
    const i = ((RH - 1 - v) * RW + u) * 4;
    return shadeBuf[i + 3] > 128 ? shadeBuf[i] / 255 : 0;
  };
  const vec = new Float32Array(6);
  const ring = [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1], [0.7, 0.7], [-0.7, 0.7], [0.7, -0.7], [-0.7, -0.7]];
  const c0 = Math.max(0, Math.floor(x0 / cw));
  const c1 = Math.min(Math.ceil(W / cw), Math.ceil((x0 + w) / cw));
  const r0 = Math.max(0, Math.floor(y0 / ch));
  const r1 = Math.min(Math.ceil(H / ch), Math.ceil((y0 + h) / ch));
  const rr = CIRCLE_R * cw * 0.7;
  for (let r = r0; r <= r1; r++) {
    for (let c = c0; c <= c1; c++) {
      const x = c * cw;
      const y = r * ch;
      let any = false;
      for (const e of eyes) {
        const ex = x0 + e.x * s;
        const ey = y0 + e.y * s;
        if (ex >= x && ex < x + cw && ey >= y && ey < y + ch) any = true;
      }
      if (any) {
        ctx.fillStyle = `rgb(${250 * dim},${246 * dim},${236 * dim})`;
        ctx.fillText("o", x + cw / 2, y + ch / 2 + 1);
        continue;
      }
      let vmax = 0;
      let mean = 0;
      for (let ci = 0; ci < 6; ci++) {
        const cx = x + CIRCLES[ci][0] * cw;
        const cy = y + CIRCLES[ci][1] * ch;
        let sum = 0;
        for (const [dx, dy] of ring) sum += lum(cx + dx * rr, cy + dy * rr);
        vec[ci] = sum / ring.length;
        vmax = Math.max(vmax, vec[ci]);
        mean += vec[ci] / 6;
      }
      if (vmax < 0.04) continue;
      // Contrast: push the circles apart relative to the brightest, so edges snap.
      for (let ci = 0; ci < 6; ci++) vec[ci] = vmax * Math.pow(vec[ci] / vmax, CONTRAST);
      let best = 0;
      let bestD = Infinity;
      for (let gi = 0; gi < CHARSET.length; gi++) {
        let d = 0;
        for (let ci = 0; ci < 6; ci++) {
          const q = glyphVecs[gi * 6 + ci] - vec[ci];
          d += q * q;
        }
        if (d < bestD) {
          bestD = d;
          best = gi;
        }
      }
      const lv = (120 + 135 * Math.sqrt(Math.min(1, mean * 1.4))) * dim;
      ctx.fillStyle = `rgb(${lv * IVORY[0]},${lv * IVORY[1]},${lv * IVORY[2]})`;
      ctx.fillText(CHARSET[best], x + cw / 2, y + ch / 2 + 1);
    }
  }
}
const CONTRAST = Number(params.get("contrast") ?? 1.7);

const matchVec = new Float32Array(6);
const RING = [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1], [0.7, 0.7], [-0.7, 0.7], [0.7, -0.7], [-0.7, -0.7]];
/** The glyph whose ink best fills the cell at (x, y) the way sample() lights it, or null if dark. */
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
    for (let ci = 0; ci < 6; ci++) {
      const q = glyphVecs[gi * 6 + ci] - matchVec[ci];
      d += q * q;
    }
    if (d < bestD) {
      bestD = d;
      best = gi;
    }
  }
  return CHARSET[best];
}
const IVORY: [number, number, number] = [1.0, 0.96, 0.86];
const STROKES = "-\\|/";
const SUB = [0.5, 0.5, 0.25, 0.3, 0.75, 0.3, 0.25, 0.72, 0.75, 0.72];

function partAt(i: number): Part | null {
  if (partBuf[i + 3] < 128) return null;
  const r = partBuf[i] > 128;
  const g = partBuf[i + 1] > 128;
  const b = partBuf[i + 2] > 128;
  return r && b ? "eye" : r && g ? "horn" : g ? "membrane" : b ? "bone" : "hide";
}

const PART_ID: Record<Part, number> = { hide: 1, membrane: 2, bone: 3, horn: 4, eye: 5 };
const PARTS: (Part | null)[] = [null, "hide", "membrane", "bone", "horn", "eye"];
/** A 3×3 grid of samples inside each cell, as fractions of the cell. */
const GRID: [number, number][] = [];
for (const gy of [0.18, 0.5, 0.82]) for (const gx of [0.2, 0.5, 0.8]) GRID.push([gx, gy]);

/**
 * Draw the rendered dragon into cells, its render scaled into the screen rect (x0, y0, w).
 * Each cell samples a 3×3 grid of the part pass. A cell the dragon fills becomes a tile
 * toned by the light, with a glyph by part. A cell an outline crosses (the silhouette,
 * or one part meeting another: a wing over the body, a leg over a wing) instead takes a
 * line glyph along that edge, _ - | / \, so the anatomy reads as a drawing, the way
 * classic ASCII artists outline a creature, rather than as a mass of tiles.
 */
function drawCells(x0: number, y0: number, w: number, dim: number, eyes: THREE.Vector2[] = []) {
  const s = w / RW;
  const h = RH * s;
  const at = (px: number, py: number) => {
    const u = Math.floor((px - x0) / s);
    const v = Math.floor((py - y0) / s);
    if (u < 0 || v < 0 || u >= RW || v >= RH) return -1;
    return ((RH - 1 - v) * RW + u) * 4; // render targets are bottom-up
  };
  const idAt = (px: number, py: number) => {
    const i = at(px, py);
    if (i < 0) return 0;
    const p = partAt(i);
    return p ? PART_ID[p] : 0;
  };
  const ids = new Array<number>(9);
  const c0 = Math.max(0, Math.floor(x0 / cw));
  const c1 = Math.min(Math.ceil(W / cw), Math.ceil((x0 + w) / cw));
  const r0 = Math.max(0, Math.floor(y0 / ch));
  const r1 = Math.min(Math.ceil(H / ch), Math.ceil((y0 + h) / ch));
  const ivory = (lv: number, pale = 0) => {
    const m = (v: number) => v + (1 - v) * pale;
    return `rgb(${Math.min(255, lv * m(IVORY[0]))},${Math.min(255, lv * m(IVORY[1]))},${Math.min(255, lv * m(IVORY[2]) + 4)})`;
  };
  for (let r = r0; r <= r1; r++) {
    for (let c = c0; c <= c1; c++) {
      const x = c * cw;
      const y = r * ch;
      let filled = 0;
      for (let k = 0; k < 9; k++) {
        ids[k] = idAt(x + GRID[k][0] * cw, y + GRID[k][1] * ch);
        if (ids[k]) filled++;
      }
      if (!filled) continue;
      const px = x + cw / 2;
      const py = y + ch / 2 + 1;
      const centre = ids[4];
      let part = PARTS[centre];
      // Eyes are stamped where their 3D centres project, so they always land on a cell.
      for (const e of eyes) {
        const ex = x0 + e.x * s;
        const ey = y0 + e.y * s;
        if (ex >= x && ex < x + cw && ey >= y && ey < y + ch) part = "eye";
      }
      const i = at(px, y + ch / 2);
      const l = i >= 0 ? shadeBuf[i] / 255 : 0.5;

      if (part === "eye" && LINE) {
        ctx.fillStyle = ivory(250 * dim);
        ctx.fillText("o", px, py);
        continue;
      }
      if (part === "eye") {
        ctx.fillStyle = ivory(244 * dim);
        ctx.fillRect(x + 1, y + 1, cw - 1, ch - 1);
        ctx.fillStyle = "#14130f";
        ctx.fillText("|", px, py);
        continue;
      }

      // The dominant part in the cell, and whether an edge runs through it.
      const counts = [0, 0, 0, 0, 0, 0];
      for (const id of ids) counts[id]++;
      let fg = 1;
      for (let k = 2; k < 6; k++) if (counts[k] > counts[fg]) fg = k;
      const lineLike = fg === PART_ID.bone || fg === PART_ID.horn;
      const mixed = counts[fg] < 9;
      // Normal of the edge, pointing into the dominant part.
      let nx = 0;
      let ny = 0;
      for (let k = 0; k < 9; k++) {
        const m = ids[k] === fg ? 1 : -1;
        nx += (GRID[k][0] - 0.5) * m;
        ny += (GRID[k][1] - 0.5) * m;
      }
      // Outlines only where they carry anatomy: the silhouette against space, and the hide
      // meeting a wing. Bones and horns draw their own strokes; outlining them too doubled up.
      let other = 0;
      for (let k = 0; k < 6; k++) if (k !== fg && counts[k] > counts[other]) other = k;
      const pair = (a: number, b: number) => (fg === a && other === b) || (fg === b && other === a);
      const meaningful = counts[0] > 0 || pair(PART_ID.hide, PART_ID.membrane);
      const edge = OUTLINE && STYLE !== "hybrid" && STYLE !== "calm" && mixed && meaningful && !lineLike && Math.hypot(nx, ny) > 0.25;
      const lineGlyph = () => {
        const a = Math.atan2(ny, nx); // direction into the shape, y down
        const ax = Math.abs(Math.cos(a));
        const ay = Math.abs(Math.sin(a));
        if (ay > 0.92) return ny > 0 ? "_" : "-";
        if (ax > 0.92) return "|";
        return nx * ny > 0 ? "/" : "\\";
      };
      const stroke = () => {
        let best = 0;
        let bestN = -1;
        for (let d = 0; d < 4; d++) {
          const a = (d * Math.PI) / 4;
          let n = 0;
          for (const k of [-1.4, -0.7, 0.7, 1.4]) if (idAt(px + Math.cos(a) * k * cw, y + ch / 2 + Math.sin(a) * k * cw) === fg) n++;
          if (n > bestN) {
            bestN = n;
            best = d;
          }
        }
        return STROKES[best];
      };

      // Silhouette, hybrid style: the glyph whose shape matches how the dragon covers the
      // cell, so the outline follows its true curves; no tile.
      if (counts[0] > 0 && STYLE === "hybrid") {
        const g = shapeGlyph(x, y, (sx, sy) => (idAt(sx, sy) ? 1 : 0));
        if (!g) continue;
        const lv = (lineLike ? 200 : 140 + 80 * l) * dim;
        ctx.fillStyle = ivory(lv, lineLike ? 0.3 : 0);
        ctx.fillText(g, px, py);
        continue;
      }
      // Calm style: a soft silhouette like the sharks' and planets' rims, no strokes.
      if (counts[0] > 0 && STYLE === "calm") {
        if (filled < 4) continue;
        const g = (90 + 90 * (filled / 9)) * dim;
        ctx.fillStyle = ivory(g, lineLike ? 0.3 : 0);
        ctx.fillText(filled >= 6 ? ":" : ".", px, py);
        continue;
      }
      // Silhouette: the cell is part dragon, part space. Outline glyph, no tile.
      if (counts[0] > 0) {
        if (filled < 3 && !lineLike) continue;
        const g = (lineLike ? 175 : 150 + 60 * l) * dim;
        ctx.fillStyle = ivory(g, lineLike ? 0.3 : 0);
        ctx.fillText(lineLike ? stroke() : edge ? lineGlyph() : ".", px, py);
        continue;
      }

      if (LINE) {
        // Line art: bright strokes on the outlines and the structural lines, the inside
        // left mostly dark with a sparse texture that thickens into the shadows.
        const tp = PARTS[fg]!;
        let g: string | null = null;
        let lv = 0;
        if (tp === "bone" || tp === "horn") {
          g = stroke();
          lv = tp === "horn" ? 225 : 185;
        } else if (edge) {
          g = lineGlyph();
          lv = 205;
        } else if (tp === "membrane") {
          g = hash3(c, r, 4) < 0.35 ? "." : null;
          lv = 70 + l * 60;
        } else {
          g = l > 0.72 ? null : l > 0.5 ? "." : l > 0.3 ? ":" : ";";
          if (g === null && hash3(c, r, 5) < 0.18) g = "'";
          lv = 85 + l * 90;
        }
        if (g) {
          ctx.fillStyle = ivory(lv * dim, tp === "horn" ? 0.3 : 0);
          ctx.fillText(g, px, py);
        }
        continue;
      }

      // Inside the dragon: a tile toned by the light.
      const tilePart = PARTS[fg]!;
      let level: number;
      let pale = 0;
      let glyph: string;
      let lightInk = false;
      let hideInk = false;
      if (tilePart === "membrane") {
        level = (22 + l * 120) * 0.9;
        glyph = l < 0.4 ? "." : ":";
        lightInk = true;
      } else if (tilePart === "bone") {
        level = 40 + l * 100;
        glyph = STYLE === "calm" ? "-" : stroke();
        lightInk = STYLE !== "calm";
        hideInk = STYLE === "calm";
      } else if (tilePart === "horn") {
        level = 105 + l * 110;
        pale = 0.35;
        glyph = STYLE === "calm" ? ":" : stroke();
        hideInk = STYLE === "calm";
      } else {
        // The hide: the light does the modelling, tile by tile, as in the raw render; the
        // glyph is a quiet texture in a darker shade of the tile, never a high-contrast letter.
        level = 30 + l * 185;
        glyph = l > 0.62 ? "=" : l > 0.4 ? ":" : ".";
        hideInk = true;
      }
      // An inner edge (one part over another) draws as a line on the nearer part's tile.
      if (edge && !lineLike) {
        glyph = lineGlyph();
        lightInk = tilePart === "membrane";
      }
      level *= dim;
      ctx.fillStyle = ivory(level, pale);
      ctx.fillRect(x + 1, y + 1, cw - 1, ch - 1);
      ctx.fillStyle = hideInk && !edge ? ivory(level * 0.62) : lightInk || level < 70 ? ivory(Math.max(level * 2.3, 125)) : l > 0.55 ? "#0e0f13" : "#1b1d24";
      ctx.fillText(glyph, px, py);
    }
  }
}

function frame(now: number) {
  const t = now / 1000;
  const f = (t * 0.3) % 1;
  const lift = FROZEN ?? (f < 0.38 ? Math.cos((Math.PI * f) / 0.38) : -Math.cos((Math.PI * (f - 0.38)) / 0.62));
  build(t, lift);
  setCamera();
  renderPasses();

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
  const heroW = W * 0.78;
  const heroX = W * 0.03;
  const heroY = (H - (RH * heroW) / RW) / 2;
  if (params.has("ref") && refImg.complete) {
    ctx.globalAlpha = 0.35;
    const rs = Number(params.get("ref") || 1);
    ctx.drawImage(refImg, heroX + heroW * 0.05, heroY, heroW * 0.9 * rs, heroW * 0.5 * rs);
    ctx.globalAlpha = 1;
  }
  if (params.has("raw")) {
    // Debug: the raw 3D lighting pass, before it becomes cells.
    const img = new ImageData(RW, RH);
    for (let y = 0; y < RH; y++) img.data.set(shadeBuf.subarray((RH - 1 - y) * RW * 4, (RH - y) * RW * 4), y * RW * 4);
    const tmp = document.createElement("canvas");
    tmp.width = RW;
    tmp.height = RH;
    tmp.getContext("2d")!.putImageData(img, 0, 0);
    ctx.drawImage(tmp, heroX, heroY, heroW, (RH * heroW) / RW);
  } else if (STYLE === "shape") drawShaped(heroX, heroY, heroW, 1, eyeSpots());
  else drawCells(heroX, heroY, heroW, 1, eyeSpots());
  if (STYLE === "shape") drawShaped(W * 0.74, H * 0.62, W * 0.26, 0.72, eyeSpots());
  else drawCells(W * 0.74, H * 0.62, W * 0.26, 0.72, eyeSpots());
  requestAnimationFrame(frame);
}

addEventListener("resize", resize);
resize();
requestAnimationFrame(frame);
