/**
 * Prototype: the picture dragon as a 3D puppet, flying with the main scene's own motion.
 *
 * Instead of bending the flat photo, the photo is painted straight down onto a simple 3D
 * dragon carved to its exact outline (a rounded body, thin wings), so seen from above at rest
 * it is the photo. Today's flight code (src/world.ts, unchanged) pulls the strings: the spine
 * bends as it does now, each wing swings on a hinge at the shoulder (lifting toward the viewer
 * on the upstroke, the outer wing trailing a little behind), the head is one rigid piece, and
 * the body rolls into turns. Light falls on the puppet from above, so a tilting wing or a
 * rolling body changes brightness the way a solid thing does. Each frame the puppet is drawn
 * with WebGL and converted to characters by the converter's own method (convert.ts).
 *
 * URL params: ?chars=400, ?ff=1 (speed), ?follow=0 (true screen position), ?still=1 (rest
 * pose), ?paused=1 (with window.sim.step(n) / state() in the console).
 */
import { convert, DRAGON_SETTINGS, NORMAL_RAMP } from "./convert";
import { dragonSway } from "../src/dragon";
import { TAU, clamp, smoothstep } from "../src/math";
import { SHARK_NODES, World, type Shark } from "../src/world";

const params = new URLSearchParams(location.search);
const CHARS = Number(params.get("chars") ?? 400);
const FF = Number(params.get("ff") ?? 1);
/** Experiments: how the picture's soft edges pass through WebGL, and how characters are drawn. */
const PREMUL = params.get("premul") !== "0";
const DRAW = params.get("draw") ?? "gpu";
/** Keep the dragon centred for review (its flight is unchanged); ?follow=0 shows where it really is. */
const FOLLOW = params.get("follow") !== "0";
/** ?still=1: the picture held at rest (facing right, centred) through the same drawing path. */
const STILL = params.get("still") === "1";

// ── the picture's rest layout (cut-out pixels; traced on the 736×1308 reference, ×375/736) ──

const S = 375 / 736;
/** Snout and tail tip along the picture's straight body axis (x), and the axis height (y). */
const SNOUT_X = 633 * S;
const TAIL_X = 76 * S;
const AXIS_Y = 690 * S;
const AXIS_LEN = SNOUT_X - TAIL_X;
/** Where the wings hinge on the body, and where the head (one rigid piece) meets the neck. */
const ROOT_X = 415 * S;
const NECK_X = 548 * S;
/** The photo's wingspan, tip to tip across the body (ref px 118 → 1195). */
const PIC_SPAN = (1195 - 118) * S;
/** Today's dragon's wingspan as a multiple of its length (2 × WING_TIP out × WING_SPAN). */
const SPAN_PER_LENGTH = 2 * 0.47 * 1.5;
/** Body half-width along the axis (ref px at ref x), for telling body dots from wing dots. */
const HALF: [number, number][] = [
  [633, 3], [590, 16], [540, 22], [480, 23], [450, 30], [420, 42], [385, 50], [345, 48],
  [305, 38], [270, 28], [230, 20], [185, 15], [140, 11], [105, 8], [76, 5],
];
/** The photo's own body centre line (ref px): the head and neck sit higher than the straight axis. */
const CENTRE: [number, number][] = [
  [633, 656], [615, 654], [590, 654], [565, 652], [540, 655], [510, 660], [480, 665], [450, 672],
  [420, 684], [385, 692], [345, 698], [305, 704], [270, 710], [230, 715], [185, 717], [140, 716],
];
/** Height of the centre line at picture x (cut-out px). */
function centreY(x: number) {
  const rx = x / S;
  if (rx >= CENTRE[0][0]) return CENTRE[0][1] * S;
  for (let i = 1; i < CENTRE.length; i++)
    if (rx >= CENTRE[i][0]) {
      const [x0, y0] = CENTRE[i - 1];
      const [x1, y1] = CENTRE[i];
      return (y1 + ((y0 - y1) * (rx - x1)) / (x0 - x1)) * S;
    }
  return CENTRE[CENTRE.length - 1][1] * S;
}
/** The head (ahead of the neck) is drawn this much larger, so the face carries more characters. */
const HEAD_SCALE = 1.3;

function halfWidth(x: number) {
  const rx = x / S;
  if (rx >= HALF[0][0]) return HALF[0][1] * S;
  for (let i = 1; i < HALF.length; i++)
    if (rx >= HALF[i][0]) {
      const [x0, w0] = HALF[i - 1];
      const [x1, w1] = HALF[i];
      return (w1 + ((w0 - w1) * (rx - x1)) / (x0 - x1)) * S;
    }
  return HALF[HALF.length - 1][1] * S;
}

// ── page ──────────────────────────────────────────────────────────────

const canvas = document.querySelector("canvas")!;
const ctx = canvas.getContext("2d", { alpha: false })!;
const label = document.querySelector(".label") as HTMLElement;
const cutout = new Image();
cutout.src = "./dragon-cutout.png";
let W = 0;
let H = 0;
let dpr = 1;

const world = new World([{ kind: "crimson", size: 1 }], 0);

// The moved picture is drawn here, one pixel per cut-out pixel at the dragon's scale.
const glCanvas = document.createElement("canvas");
const gl = glCanvas.getContext("webgl2", { premultipliedAlpha: PREMUL, preserveDrawingBuffer: true, antialias: false, depth: true })!;
// The converter's step: filter + shrink to one pixel per character.
const small = document.createElement("canvas");
const sctx = small.getContext("2d", { willReadFrequently: true })!;

// ── the puppet: a grid over the photo, each point with a height and a body/wing weight ──

const STEP = 3; // cut-out pixels between mesh points
let gx = 0;
let gy = 0;
let rest: Float32Array; // rest position (cut-out px, x/y), per point
let restZ: Float32Array; // height above the picture plane, per point
let wingW: Float32Array; // 0 body … 1 wing
let bodyAlong: Float32Array; // body points: distance from the snout along the body (picture px)
let bodyLat: Float32Array; // body points: offset to the dragon's right of the centre line (picture px)
let restShade: Float32Array; // how the rest surface faces the light (for relighting)
let pos3: Float32Array; // per frame: x, y (picture px on screen), z
let shade: Float32Array; // per frame: light now ÷ light at rest
let indexCount = 0;
let coveredCell = new Uint8Array(0); // grid cells the dragon covers (become triangles)

/** Light from above and to the top right, as in the photo (x right, y down, z toward the viewer). */
const LIGHT = (() => {
  const l = [0.35, -0.45, 1];
  const n = Math.hypot(l[0], l[1], l[2]);
  return [l[0] / n, l[1] / n, l[2] / n];
})();

/** The tail tip's centre line in the photo (ref px), from where it starts to curl to its tip. */
const TAIL_LINE: [number, number][] = [[185, 717], [140, 716], [105, 708], [85, 692], [75, 672], [76, 652]].map(
  ([x, y]) => [x * S, y * S] as [number, number],
);
/** A tail-tip point's place on the unrolled tail: distance from the snout and offset to the right. */
function unroll(x: number, y: number) {
  let best = Infinity;
  let along = 0;
  let lat = 0;
  let acc = 0;
  for (let i = 0; i < TAIL_LINE.length - 1; i++) {
    const [ax, ay] = TAIL_LINE[i];
    const [bx, by] = TAIL_LINE[i + 1];
    const dx = bx - ax;
    const dy = by - ay;
    const len = Math.hypot(dx, dy) || 1;
    const u = clamp(((x - ax) * dx + (y - ay) * dy) / (len * len), 0, 1);
    const qx = ax + dx * u;
    const qy = ay + dy * u;
    const d = Math.hypot(x - qx, y - qy);
    if (d < best) {
      best = d;
      along = acc + u * len;
      // The dragon's right, for a line running toward the tail tip (dx, dy), is (dy, −dx).
      lat = ((x - qx) * dy - (y - qy) * dx) / len;
    }
    acc += len;
  }
  if (best > 30 * S) return null;
  // Keep the line's own offset from the axis where it starts, so the tail joins up seamlessly.
  return { along: SNOUT_X - TAIL_LINE[0][0] + along, lat: lat + (TAIL_LINE[0][1] - centreY(TAIL_LINE[0][0])) };
}

function buildMesh() {
  const iw = cutout.width;
  const ih = cutout.height;
  const c = document.createElement("canvas");
  c.width = iw;
  c.height = ih;
  const g = c.getContext("2d", { willReadFrequently: true })!;
  g.drawImage(cutout, 0, 0);
  const alpha = g.getImageData(0, 0, iw, ih).data;
  gx = Math.ceil(iw / STEP) + 1;
  gy = Math.ceil(ih / STEP) + 1;
  const n = gx * gy;
  rest = new Float32Array(n * 2);
  restZ = new Float32Array(n);
  wingW = new Float32Array(n);
  bodyAlong = new Float32Array(n);
  bodyLat = new Float32Array(n);
  restShade = new Float32Array(n);
  pos3 = new Float32Array(n * 3);
  shade = new Float32Array(n).fill(1);
  for (let j = 0; j < gy; j++)
    for (let i = 0; i < gx; i++) {
      const k = j * gx + i;
      const x = Math.min(iw, i * STEP);
      const y = Math.min(ih, j * STEP);
      rest[k * 2] = x;
      rest[k * 2 + 1] = y;
      const v = Math.abs(y - AXIS_Y);
      const hw = halfWidth(x);
      const xr = x / S;
      const vr = v / S;
      // Wing: anything well out from the body's centre line, however far back (this dragon's
      // wings sweep back past its hips to the fingertips). The head and horns (ahead of the
      // wings), the legs (low beside the hips) and the tail (narrow, near the centre line even
      // where it curls) stay body.
      let w = smoothstep(2, 12, v - hw) * (1 - smoothstep(425, 450, xr));
      const leg = (1 - smoothstep(300, 330, xr)) * (1 - smoothstep(78, 96, vr));
      const tail = 1 - smoothstep(240, 265, xr);
      w *= (1 - leg) * (1 - tail * (1 - smoothstep(100, 125, vr)));
      wingW[k] = w;
      // Body coordinates: along the straight axis, except the tail tip, whose curl is unrolled
      // onto the line of the tail so it trails straight instead of reading as a hook.
      bodyAlong[k] = SNOUT_X - x;
      bodyLat[k] = y - centreY(x);
      if (xr < 185) {
        const u = unroll(x, y);
        if (u) {
          const f = 1 - smoothstep(160, 185, xr);
          bodyAlong[k] += (u.along - bodyAlong[k]) * f;
          bodyLat[k] += (u.lat - bodyLat[k]) * f;
        }
      }
      // A rounded body (about as deep as it is wide), thin wings.
      // Round across the body's real centre line (the head and neck sit above the axis).
      const vc = y - centreY(x);
      const dome = Math.sqrt(Math.max(0, hw * hw - vc * vc)) * 0.9;
      restZ[k] = dome * (1 - w) + 0.6 * w;
    }
  // How the rest surface faces the light: the photo already carries that shading, so light is
  // later applied only as the change from it.
  normalsOf(
    (k) => rest[k * 2],
    (k) => rest[k * 2 + 1],
    (k) => restZ[k],
    (k, nx, ny, nz) => (restShade[k] = Math.max(0.25, nx * LIGHT[0] + ny * LIGHT[1] + nz * LIGHT[2])),
  );
  // Only cells the dragon covers become triangles.
  const covered = (i: number, j: number) => {
    for (let y = j * STEP - 1; y <= (j + 1) * STEP + 1; y++)
      for (let x = i * STEP - 1; x <= (i + 1) * STEP + 1; x++)
        if (x >= 0 && y >= 0 && x < iw && y < ih && alpha[(y * iw + x) * 4 + 3] > 0) return true;
    return false;
  };
  const idx: number[] = [];
  coveredCell = new Uint8Array(gx * gy);
  for (let j = 0; j < gy - 1; j++)
    for (let i = 0; i < gx - 1; i++) {
      if (!covered(i, j)) continue;
      coveredCell[j * gx + i] = 1;
      const a = j * gx + i;
      idx.push(a, a + 1, a + gx, a + 1, a + gx + 1, a + gx);
    }
  indexCount = idx.length;
  setupGL(new Uint32Array(idx));
}

/** Surface normals over the grid, from neighbouring points (central differences). */
function normalsOf(
  X: (k: number) => number,
  Y: (k: number) => number,
  Z: (k: number) => number,
  out: (k: number, nx: number, ny: number, nz: number) => void,
) {
  for (let j = 0; j < gy; j++)
    for (let i = 0; i < gx; i++) {
      const k = j * gx + i;
      const l = j * gx + Math.max(0, i - 1);
      const r = j * gx + Math.min(gx - 1, i + 1);
      const u = Math.max(0, j - 1) * gx + i;
      const d = Math.min(gy - 1, j + 1) * gx + i;
      const ax = X(r) - X(l), ay = Y(r) - Y(l), az = Z(r) - Z(l);
      const bx = X(d) - X(u), by = Y(d) - Y(u), bz = Z(d) - Z(u);
      // a × b points away from the viewer for a grid laid out x right, y down; flip it.
      let nx = -(ay * bz - az * by);
      let ny = -(az * bx - ax * bz);
      let nz = -(ax * by - ay * bx);
      const len = Math.hypot(nx, ny, nz) || 1;
      nx /= len;
      ny /= len;
      nz /= len;
      if (nz < 0) {
        nx = -nx;
        ny = -ny;
        nz = -nz;
      }
      out(k, nx, ny, nz);
    }
}

// ── WebGL: draw the photo on the posed puppet, nearest surface in front ──

let posBuf: WebGLBuffer;
let shadeBuf: WebGLBuffer;
let uSize: WebGLUniformLocation;
function setupGL(indices: Uint32Array) {
  const vs = `#version 300 es
in vec3 aPos; in vec2 aUv; in float aShade; uniform vec2 uSize; out vec2 vUv; out float vShade;
void main() {
  vUv = aUv; vShade = aShade;
  vec2 p = aPos.xy / uSize * 2.0 - 1.0;
  gl_Position = vec4(p.x, -p.y, clamp(-aPos.z / 4000.0, -1.0, 1.0), 1.0);
}`;
  const fs = `#version 300 es
precision highp float; in vec2 vUv; in float vShade; uniform sampler2D uTex; out vec4 o;
void main() {
  vec4 c = texture(uTex, vUv);
  if (c.a < 0.01) discard; // see-through parts of the photo must not hide what is behind them
  o = vec4(min(c.rgb * vShade, vec3(c.a)), c.a);
}`;
  const sh = (type: number, src: string) => {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? "shader");
    return s;
  };
  const prog = gl.createProgram()!;
  gl.attachShader(prog, sh(gl.VERTEX_SHADER, vs));
  gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(prog);
  gl.useProgram(prog);
  uSize = gl.getUniformLocation(prog, "uSize")!;

  const uv = new Float32Array(gx * gy * 2);
  for (let k = 0; k < gx * gy; k++) {
    uv[k * 2] = rest[k * 2] / cutout.width;
    uv[k * 2 + 1] = rest[k * 2 + 1] / cutout.height;
  }
  const attr = (name: string, size: number, data: Float32Array | number, usage: number) => {
    const b = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, b);
    if (typeof data === "number") gl.bufferData(gl.ARRAY_BUFFER, data, usage);
    else gl.bufferData(gl.ARRAY_BUFFER, data, usage);
    const a = gl.getAttribLocation(prog, name);
    gl.enableVertexAttribArray(a);
    gl.vertexAttribPointer(a, size, gl.FLOAT, false, 0, 0);
    return b;
  };
  attr("aUv", 2, uv, gl.STATIC_DRAW);
  posBuf = attr("aPos", 3, pos3.byteLength, gl.DYNAMIC_DRAW);
  shadeBuf = attr("aShade", 1, shade.byteLength, gl.DYNAMIC_DRAW);

  const ib = gl.createBuffer()!;
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);

  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, PREMUL);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, cutout);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  gl.enable(gl.DEPTH_TEST);
  gl.depthFunc(gl.LEQUAL);
}

/** Draw the puppet at pos3 (picture pixels on screen) into a w×h WebGL canvas. */
function drawMesh(w: number, h: number) {
  if (glCanvas.width !== w || glCanvas.height !== h) {
    glCanvas.width = w;
    glCanvas.height = h;
  }
  gl.viewport(0, 0, w, h);
  gl.clearColor(0, 0, 0, 0);
  gl.clearDepth(1);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  gl.uniform2f(uSize, w, h);
  gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
  gl.bufferSubData(gl.ARRAY_BUFFER, 0, pos3);
  gl.bindBuffer(gl.ARRAY_BUFFER, shadeBuf);
  gl.bufferSubData(gl.ARRAY_BUFFER, 0, shade);
  gl.drawElements(gl.TRIANGLES, indexCount, gl.UNSIGNED_INT, 0);
}

// ── pulling the strings: today's flight → spine, wing hinges, head and roll ──

const N = SHARK_NODES;
const spine = new Float32Array(N * 2);
const tang = new Float32Array(N * 2); // smoothed forward direction at each joint
const arc = new Float32Array(N);

/** Point and forward direction at distance d (px) from the snout along the render spine, smoothly. */
function along(d: number, out: { x: number; y: number; tx: number; ty: number }) {
  let k = 0;
  while (k < N - 2 && arc[k + 1] < d) k++;
  const seg = arc[k + 1] - arc[k] || 1;
  const u = (d - arc[k]) / seg; // may run past either end: straight on
  const uc = clamp(u, 0, 1);
  out.x = spine[k * 2] + (spine[(k + 1) * 2] - spine[k * 2]) * u;
  out.y = spine[k * 2 + 1] + (spine[(k + 1) * 2 + 1] - spine[k * 2 + 1]) * u;
  let tx = tang[k * 2] + (tang[(k + 1) * 2] - tang[k * 2]) * uc;
  let ty = tang[k * 2 + 1] + (tang[(k + 1) * 2 + 1] - tang[k * 2 + 1]) * uc;
  const l = Math.hypot(tx, ty) || 1;
  out.tx = tx / l;
  out.ty = ty / l;
}

/** shade = light on the posed surface ÷ light on the photo's surface, over the grid. */
function relight(lx: number, ly: number, lz: number) {
  const P = pos3;
  for (let j = 0; j < gy; j++) {
    const ju = Math.max(0, j - 1) * gx;
    const jd = Math.min(gy - 1, j + 1) * gx;
    const jr = j * gx;
    for (let i = 0; i < gx; i++) {
      const k = jr + i;
      if (restZ[k] < 0.01 && wingW[k] === 0) {
        shade[k] = 1;
        continue;
      }
      const l = (jr + Math.max(0, i - 1)) * 3;
      const r = (jr + Math.min(gx - 1, i + 1)) * 3;
      const u = (ju + i) * 3;
      const d = (jd + i) * 3;
      const ax = P[r] - P[l], ay = P[r + 1] - P[l + 1], az = P[r + 2] - P[l + 2];
      const bx = P[d] - P[u], by = P[d + 1] - P[u + 1], bz = P[d + 2] - P[u + 2];
      let nx = -(ay * bz - az * by);
      let ny = -(az * bx - ax * bz);
      let nz = -(ax * by - ay * bx);
      const len = Math.hypot(nx, ny, nz) || 1;
      if (nz < 0) {
        nx = -nx;
        ny = -ny;
        nz = -nz;
      }
      shade[k] = clamp((nx * lx + ny * ly + nz * lz) / len / restShade[k], 0.35, 1.5);
    }
  }
}

/**
 * Wing height through a beat, +1 raised to −1 down, with the downstroke taking 55% of the beat
 * (as in real flyers, where the power stroke is the longer, not the quicker, half). It is
 * shifted so the flight's glide pose still holds the wings level.
 */
const DOWNSTROKE = 0.55;
const GLIDE_AT = 0.19; // where src/world.ts parks the wings for a glide, as a fraction of a beat
function beatAt(phase: number) {
  const f = ((((phase / TAU) % 1) + 1) % 1) - GLIDE_AT + DOWNSTROKE / 2;
  return ((f % 1) + 1) % 1;
}
function lift(phase: number) {
  const f = beatAt(phase);
  return f < DOWNSTROKE ? Math.cos((Math.PI * f) / DOWNSTROKE) : -Math.cos((Math.PI * (f - DOWNSTROKE)) / (1 - DOWNSTROKE));
}
/** How far into the upstroke the wing is: 0 outside it, 1 at its middle. */
function upstroke(phase: number) {
  const f = beatAt(phase);
  return f < DOWNSTROKE ? 0 : Math.sin((Math.PI * (f - DOWNSTROKE)) / (1 - DOWNSTROKE));
}

/** Wing raise (radians, + toward the viewer) through a beat; the glide holds a slight V. */
function raise(sh: Shark, phase: number) {
  const l = lift(phase);
  return 0.06 + sh.flap * (l > 0 ? 0.6 * l : 0.35 * l) + 0.45 * sh.tuck;
}

let camX = 0;
let camY = 0;
/** The lean into turns, eased so it never snaps (radians). */
let lean = 0;
let lastPoseT = -1;
const newSpine = new Float32Array(N * 2);
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
/** The neck may bend this far from the chest (radians); the tail keeps all its bend. */
const NECK_MAX = 0.45;
/** Front and back of the rigid chest: from just ahead of the wings to the hips (picture x). */
const CHEST_FRONT_X = 450 * S;
const HIPS_X = 265 * S;

/** Pose every puppet point for this frame; positions in picture pixels on screen (÷ k0). */
function pose(sh: Shark, t: number, k0: number) {
  const n = sh.nodes;
  // The same render spine the main scene draws: the sim spine plus the tail's slow sway.
  const L = sh.length;
  for (let k = 0; k < N; k++) {
    const s = k / (N - 1);
    const a = Math.max(0, k - 1);
    const b = Math.min(N - 1, k + 1);
    let tx = n[a * 2] - n[b * 2];
    let ty = n[a * 2 + 1] - n[b * 2 + 1];
    const tl = Math.hypot(tx, ty) || 1;
    tx /= tl;
    ty /= tl;
    const off = L * 0.05 * dragonSway(s) * Math.sin(sh.phase - s * 3.4);
    spine[k * 2] = n[k * 2] - ty * off;
    spine[k * 2 + 1] = n[k * 2 + 1] + tx * off;
  }
  rebuildArc();

  // A rigid chest: the stretch under the wings is one straight piece, pointing the way the
  // flight's spine points across it. The neck and tail keep the flight's bending, measured from
  // the chest (the neck capped, so the head never swings off at a broken angle).
  const p = { x: 0, y: 0, tx: 0, ty: 0 };
  const dA = (SNOUT_X - CHEST_FRONT_X) * k0;
  const dR = (SNOUT_X - ROOT_X) * k0;
  const dB = (SNOUT_X - HIPS_X) * k0;
  along(dA, p);
  const ax = p.x, ay = p.y, aAng = Math.atan2(p.ty, p.tx);
  along(dB, p);
  const bAng = Math.atan2(p.ty, p.tx);
  let Tx = ax - p.x;
  let Ty = ay - p.y;
  const Tl = Math.hypot(Tx, Ty) || 1;
  Tx /= Tl;
  Ty /= Tl;
  const tAng = Math.atan2(Ty, Tx);
  along(dR, p);
  const Rx = p.x, Ry = p.y;
  // Front: from the chest's front end toward the snout.
  let qx = Rx + Tx * (dR - dA);
  let qy = Ry + Ty * (dR - dA);
  let prev = dA;
  for (let k = N - 1; k >= 0; k--) {
    const a = arc[k];
    if (a >= dA && a <= dB) {
      newSpine[k * 2] = Rx + Tx * (dR - a);
      newSpine[k * 2 + 1] = Ry + Ty * (dR - a);
    }
  }
  for (let k = N - 1; k >= 0; k--) {
    const a = arc[k];
    if (a >= dA) continue;
    along((prev + a) / 2, p);
    const ang = tAng + clamp(wrap(Math.atan2(p.ty, p.tx) - aAng), -NECK_MAX, NECK_MAX);
    qx += Math.cos(ang) * (prev - a);
    qy += Math.sin(ang) * (prev - a);
    newSpine[k * 2] = qx;
    newSpine[k * 2 + 1] = qy;
    prev = a;
  }
  // Back: from the hips toward the tail tip.
  qx = Rx - Tx * (dB - dR);
  qy = Ry - Ty * (dB - dR);
  prev = dB;
  for (let k = 0; k < N; k++) {
    const a = arc[k];
    if (a <= dB) continue;
    along((prev + a) / 2, p);
    const ang = tAng + wrap(Math.atan2(p.ty, p.tx) - bAng);
    qx -= Math.cos(ang) * (a - prev);
    qy -= Math.sin(ang) * (a - prev);
    newSpine[k * 2] = qx;
    newSpine[k * 2 + 1] = qy;
    prev = a;
  }
  spine.set(newSpine);
  rebuildArc();

  // Lean into turns, eased in and out over about half a second and capped, so the body never
  // flips its tilt from one moment to the next (+ dips the dragon's left wing away).
  const dtp = lastPoseT < 0 ? 1 : clamp(t - lastPoseT, 0, 0.5);
  lastPoseT = t;
  lean += (clamp(sh.turn * 0.5, -0.22, 0.22) - lean) * (1 - Math.exp(-dtp / 0.4));
  const roll = lean;
  const cr = Math.cos(roll);
  const sr = Math.sin(roll);

  // Wing frame: the wing roots, on the rigid chest.
  along(dR, p);
  const rx = p.x;
  const ry = p.y;
  const rtx = p.tx;
  const rty = p.ty;
  const hinge = halfWidth(ROOT_X) * 0.8; // picture px out from the centre line
  const inner = raise(sh, sh.wingPhase);
  // The outer wing trails the beat a little, so the wing curls gently instead of moving as a board.
  const outer = inner + clamp(raise(sh, sh.wingPhase - 0.5) - inner, -0.2, 0.2);
  // Folding for a dive, and a slight backward sweep on each upstroke, around the hinge.
  const sweep = 0.6 * sh.tuck + 0.1 * sh.flap * Math.max(0, lift(sh.wingPhase));
  // On the upstroke a real wing folds at the elbow and wrist: the outer wing tucks in and back,
  // then opens again for the next downstroke.
  const fold = sh.flap * upstroke(sh.wingPhase) * (1 - sh.tuck);
  const cs = Math.cos(sweep);
  const ss = Math.sin(sweep);
  const span = PIC_SPAN / 2 - hinge;
  // The most a wing may face away from straight down, beat and lean together, before a flat
  // painted wing starts to read as an edge-on sheet.
  const TILT_MAX = 0.8;

  // Head: one rigid piece hung on the neck's frame.
  along((SNOUT_X - NECK_X) * k0, p);
  const nx0 = p.x;
  const ny0 = p.y;
  const ntx = p.tx;
  const nty = p.ty;

  camX = FOLLOW ? Math.round((W / 2 - rx) / cwF) * cwF : 0;
  camY = FOLLOW ? Math.round((H / 2 - ry) / chF) * chF : 0;

  for (let k = 0; k < gx * gy; k++) {
    const x = rest[k * 2];
    const v = bodyLat[k]; // + is the dragon's right
    const z = restZ[k];
    // Body: along the posed spine (or on the rigid head), then leaned about the spine.
    let bx: number, by: number, btx: number, bty: number;
    // Larger head, growing in smoothly from the neck.
    const hs = 1 + (HEAD_SCALE - 1) * smoothstep(NECK_X - 25 * S, NECK_X + 10 * S, x);
    if (x > NECK_X) {
      const f = (x - NECK_X) * k0 * hs;
      bx = nx0 + ntx * f;
      by = ny0 + nty * f;
      btx = ntx;
      bty = nty;
    } else {
      along(bodyAlong[k] * k0, p);
      bx = p.x;
      by = p.y;
      btx = p.tx;
      bty = p.ty;
    }
    const lat = (v * cr - z * sr) * hs;
    let px = bx - bty * lat * k0;
    let py = by + btx * lat * k0;
    let pz = (v * sr + z * cr) * hs;
    const w = wingW[k];
    if (w > 0) {
      // Wing: swing about the hinge line (along the chest at the root), outer part trailing.
      const vy = rest[k * 2 + 1] - AXIS_Y;
      const side = vy >= 0 ? 1 : -1;
      const o0 = Math.abs(vy) - hinge; // out from the hinge, picture px
      const back0 = ROOT_X - x;
      const reach = clamp(o0 / span, 0, 1);
      let th = inner + (outer - inner) * smoothstep(0.35, 0.95, reach);
      th = clamp(th, -TILT_MAX - side * roll, TILT_MAX - side * roll);
      const o1 = o0 * Math.cos(th) - z * Math.sin(th);
      const z1 = o0 * Math.sin(th) + z * Math.cos(th);
      // Sweep back around the hinge point, in the wing's plane as seen from above. The sweep
      // fades out toward the body, and nothing may swing in past the hinge, so the wing's back
      // edge stays joined to the hips while the outer wing folds back for a dive.
      const sw = smoothstep(0, 0.4, reach);
      const cl = 1 + (cs - 1) * sw;
      const sl = ss * sw;
      const b2 = back0 * cl + Math.max(0, o1) * sl;
      const o2 = Math.max(Math.min(o1, 0), -back0 * sl + o1 * cl);
      // Elbow and wrist fold: beyond the elbow the wing draws in and sweeps back, more so past the wrist.
      const oE = span * 0.3;
      const oW = span * 0.6;
      const o3 = o2 - Math.max(0, o2 - oE) * 0.18 * fold - Math.max(0, o2 - oW) * 0.12 * fold;
      const b3 = b2 + Math.max(0, o2 - oE) * 0.25 * fold;
      const l1 = side * (hinge + o3);
      // Lean the whole wing with the body.
      const lr = l1 * cr - z1 * sr;
      const zr = l1 * sr + z1 * cr;
      const wx = rx - rtx * b3 * k0 - rty * lr * k0;
      const wy = ry - rty * b3 * k0 + rtx * lr * k0;
      px += (wx - px) * w;
      py += (wy - py) * w;
      pz += (zr - pz) * w;
    }
    pos3[k * 3] = (px + camX) / k0;
    pos3[k * 3 + 1] = (py + camY) / k0;
    pos3[k * 3 + 2] = pz;
  }
  // Light: the photo's own light, turned with the dragon (so the way it faces never fights the
  // painted shading); only real tilts, of wings and lean, change how bright a part is.
  const ca = Math.cos(tAng);
  const sa = Math.sin(tAng);
  relight(LIGHT[0] * ca - LIGHT[1] * sa, LIGHT[0] * sa + LIGHT[1] * ca, LIGHT[2]);
}

function rebuildArc() {
  arc[0] = 0;
  for (let k = 1; k < N; k++) arc[k] = arc[k - 1] + Math.hypot(spine[k * 2] - spine[(k - 1) * 2], spine[k * 2 + 1] - spine[(k - 1) * 2 + 1]);
  for (let k = 0; k < N; k++) {
    const a = Math.max(0, k - 1);
    const b = Math.min(N - 1, k + 1);
    tang[k * 2] = spine[a * 2] - spine[b * 2];
    tang[k * 2 + 1] = spine[a * 2 + 1] - spine[b * 2 + 1];
  }
}

// ── characters ────────────────────────────────────────────────────────

const RAMP = [...NORMAL_RAMP].reverse().join("");
const COLORS = [...RAMP].map((_, k) => {
  const lv = 95 + (160 * k) / (RAMP.length - 1);
  return `rgb(${lv},${lv * 0.97},${lv * 0.9})`;
});
const FILTER =
  `brightness(${DRAGON_SETTINGS.brightness}%) contrast(${DRAGON_SETTINGS.contrast}%) saturate(100%) ` +
  `sepia(0%) hue-rotate(0deg) grayscale(0%) invert(${DRAGON_SETTINGS.invert}%)`;
let cwF = 1;
let chF = 2;
let rowsPic = 0;

// Each ramp character drawn once, in its colour, at the cell size, to stamp per cell.
const atlas = document.createElement("canvas");
const PAD = 2;
let atlasW = 0;
let atlasH = 0;
let atlasKey = "";
function buildAtlas() {
  const key = `${cwF.toFixed(3)}:${chF.toFixed(3)}:${dpr}`;
  if (key === atlasKey) return;
  atlasKey = key;
  atlasW = Math.ceil(cwF * dpr) + PAD * 2;
  atlasH = Math.ceil(chF * dpr) + PAD * 2;
  atlas.width = atlasW * NORMAL_RAMP.length;
  atlas.height = atlasH;
  const a = atlas.getContext("2d")!;
  a.font = `600 ${chF * 0.95 * dpr}px ${getComputedStyle(canvas).fontFamily}`;
  a.textAlign = "center";
  a.textBaseline = "middle";
  const last = NORMAL_RAMP.length - 1;
  for (let g = 0; g < last; g++) {
    a.fillStyle = COLORS[last - g];
    a.fillText(NORMAL_RAMP[g], g * atlasW + PAD + (cwF * dpr) / 2, PAD + (chF * dpr) / 2);
  }
}

// ── characters on the graphics card: one pass paints every cell's glyph from the atlas ──

let cells = new Uint8Array(0);
const screenGL = document.createElement("canvas");
screenGL.style.cssText = "position:fixed;inset:0;width:100vw;height:100vh;pointer-events:none";
const sgl = screenGL.getContext("webgl2", { premultipliedAlpha: true, antialias: false })!;
let sProg: WebGLProgram | null = null;
let cellTex: WebGLTexture;
let atlasTex: WebGLTexture;
let atlasUploaded = "";
const su: Record<string, WebGLUniformLocation> = {};
function setupScreenGL() {
  const vs = `#version 300 es
in vec2 aPos; void main() { gl_Position = vec4(aPos, 0.0, 1.0); }`;
  const fs = `#version 300 es
precision highp float; precision highp usampler2D;
uniform sampler2D uCells; uniform sampler2D uAtlas;
uniform vec2 uCell; uniform vec2 uSlot; uniform float uPad; uniform float uH; uniform vec2 uGrid;
out vec4 o;
void main() {
  vec2 p = vec2(gl_FragCoord.x, uH - gl_FragCoord.y);
  vec2 cr = floor(p / uCell);
  if (cr.x >= uGrid.x || cr.y >= uGrid.y) { o = vec4(0.0); return; }
  float g = floor(texelFetch(uCells, ivec2(cr), 0).r * 255.0 + 0.5);
  if (g > 254.0) { o = vec4(0.0); return; }
  vec2 local = floor(p - cr * uCell);
  o = texelFetch(uAtlas, ivec2(g * uSlot.x + uPad + local.x, uPad + local.y), 0);
}`;
  const sh = (type: number, src: string) => {
    const x = sgl.createShader(type)!;
    sgl.shaderSource(x, src);
    sgl.compileShader(x);
    if (!sgl.getShaderParameter(x, sgl.COMPILE_STATUS)) throw new Error(sgl.getShaderInfoLog(x) ?? "shader");
    return x;
  };
  sProg = sgl.createProgram()!;
  sgl.attachShader(sProg, sh(sgl.VERTEX_SHADER, vs));
  sgl.attachShader(sProg, sh(sgl.FRAGMENT_SHADER, fs));
  sgl.linkProgram(sProg);
  sgl.useProgram(sProg);
  for (const n of ["uCells", "uAtlas", "uCell", "uSlot", "uPad", "uH", "uGrid"]) su[n] = sgl.getUniformLocation(sProg, n)!;
  const quad = sgl.createBuffer();
  sgl.bindBuffer(sgl.ARRAY_BUFFER, quad);
  sgl.bufferData(sgl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), sgl.STATIC_DRAW);
  const a = sgl.getAttribLocation(sProg, "aPos");
  sgl.enableVertexAttribArray(a);
  sgl.vertexAttribPointer(a, 2, sgl.FLOAT, false, 0, 0);
  const tex = () => {
    const t = sgl.createTexture()!;
    sgl.bindTexture(sgl.TEXTURE_2D, t);
    sgl.texParameteri(sgl.TEXTURE_2D, sgl.TEXTURE_MIN_FILTER, sgl.NEAREST);
    sgl.texParameteri(sgl.TEXTURE_2D, sgl.TEXTURE_MAG_FILTER, sgl.NEAREST);
    sgl.texParameteri(sgl.TEXTURE_2D, sgl.TEXTURE_WRAP_S, sgl.CLAMP_TO_EDGE);
    sgl.texParameteri(sgl.TEXTURE_2D, sgl.TEXTURE_WRAP_T, sgl.CLAMP_TO_EDGE);
    return t;
  };
  cellTex = tex();
  atlasTex = tex();
  sgl.uniform1i(su.uCells, 0);
  sgl.uniform1i(su.uAtlas, 1);
  document.body.insertBefore(screenGL, document.querySelector(".label"));
}

function drawCellsGPU(cols: number, rows: number) {
  if (!sProg) setupScreenGL();
  const w = Math.round(W * dpr);
  const h = Math.round(H * dpr);
  if (screenGL.width !== w || screenGL.height !== h) {
    screenGL.width = w;
    screenGL.height = h;
  }
  sgl.viewport(0, 0, w, h);
  sgl.activeTexture(sgl.TEXTURE0);
  sgl.bindTexture(sgl.TEXTURE_2D, cellTex);
  sgl.pixelStorei(sgl.UNPACK_ALIGNMENT, 1);
  sgl.texImage2D(sgl.TEXTURE_2D, 0, sgl.R8, cols, rows, 0, sgl.RED, sgl.UNSIGNED_BYTE, cells);
  sgl.activeTexture(sgl.TEXTURE1);
  sgl.bindTexture(sgl.TEXTURE_2D, atlasTex);
  if (atlasUploaded !== atlasKey) {
    sgl.pixelStorei(sgl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    sgl.texImage2D(sgl.TEXTURE_2D, 0, sgl.RGBA, sgl.RGBA, sgl.UNSIGNED_BYTE, atlas);
    atlasUploaded = atlasKey;
  }
  sgl.uniform2f(su.uCell, cwF * dpr, chF * dpr);
  sgl.uniform2f(su.uSlot, atlasW, atlasH);
  sgl.uniform1f(su.uPad, PAD);
  sgl.uniform1f(su.uH, h);
  sgl.uniform2f(su.uGrid, cols, rows);
  sgl.drawArrays(sgl.TRIANGLE_STRIP, 0, 4);
}

/** The converter's step on the moved picture: shrink through the filter to one pixel per cell, then a character per pixel. */
function drawCharacters(k0: number) {
  const cols = Math.ceil(W / cwF);
  const rows = Math.ceil(H / chF);
  if (small.width !== cols || small.height !== rows) {
    small.width = cols;
    small.height = rows;
  }
  sctx.clearRect(0, 0, cols, rows);
  sctx.filter = FILTER;
  // Source size in picture pixels covering exactly cols × rows cells.
  sctx.drawImage(glCanvas, 0, 0, (cols * cwF) / k0, (rows * chF) / k0, 0, 0, cols, rows);
  sctx.filter = "none";
  const px = sctx.getImageData(0, 0, cols, rows).data;
  const last = NORMAL_RAMP.length - 1;
  let count = 0;
  if (DRAW === "gpu") {
    if (cells.length !== cols * rows) cells = new Uint8Array(cols * rows);
    for (let k = 0, i = 0; k < cols * rows; k++, i += 4) {
      if (px[i + 3] < 16) {
        cells[k] = 255;
        continue;
      }
      const g = Math.floor(((0.3 * px[i] + 0.59 * px[i + 1] + 0.11 * px[i + 2]) * last) / 255);
      cells[k] = g === last ? 255 : g;
      if (g !== last) count++;
    }
    buildAtlas();
    drawCellsGPU(cols, rows);
    return count;
  }
  if (DRAW === "text") {
    ctx.font = `600 ${chF * 0.95}px ${getComputedStyle(canvas).fontFamily}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
  } else {
    buildAtlas();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  }
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++) {
      const i = (r * cols + c) * 4;
      if (px[i + 3] < 16) continue;
      const g = Math.floor(((0.3 * px[i] + 0.59 * px[i + 1] + 0.11 * px[i + 2]) * last) / 255);
      if (g === last) continue; // the space
      count++;
      if (DRAW === "text") {
        ctx.fillStyle = COLORS[last - g];
        ctx.fillText(NORMAL_RAMP[g], (c + 0.5) * cwF, (r + 0.5) * chF);
      } else {
        // One ready-drawn glyph per ramp step, placed on whole device pixels.
        ctx.drawImage(atlas, g * atlasW, 0, atlasW, atlasH, Math.round(c * cwF * dpr) - PAD, Math.round(r * chF * dpr) - PAD, atlasW, atlasH);
      }
    }
  if (DRAW !== "text") ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return count;
}

// ── rest-pose check: the pipeline with the dragon still must equal convert() ──

let restCheck = "";
function checkRest() {
  // Rest: every dot where it sits in the picture, drawn at one pixel per picture pixel.
  for (let k = 0; k < gx * gy; k++) {
    pos3[k * 3] = rest[k * 2];
    pos3[k * 3 + 1] = rest[k * 2 + 1];
    pos3[k * 3 + 2] = 0;
  }
  shade.fill(1);
  drawMesh(cutout.width, cutout.height);
  const rowsC = Math.floor(0.55 * Math.floor(CHARS / (cutout.width / cutout.height)));
  small.width = CHARS;
  small.height = rowsC;
  sctx.clearRect(0, 0, CHARS, rowsC);
  sctx.filter = FILTER;
  sctx.drawImage(glCanvas, 0, 0, CHARS, rowsC);
  sctx.filter = "none";
  const px = sctx.getImageData(0, 0, CHARS, rowsC).data;
  const want = convert(cutout, { width: CHARS, ...DRAGON_SETTINGS });
  let diff = 0;
  const samples: { r: number; c: number; got: string; want: string; rgba: number[] }[] = [];
  for (let r = 0; r < rowsC; r++)
    for (let c = 0; c < CHARS; c++) {
      const i = (r * CHARS + c) * 4;
      const got = px[i + 3] < 16 ? " " : NORMAL_RAMP[Math.floor(((0.3 * px[i] + 0.59 * px[i + 1] + 0.11 * px[i + 2]) * (NORMAL_RAMP.length - 1)) / 255)];
      if (got !== want[r][c]) {
        diff++;
        if (samples.length < 12) samples.push({ r, c, got, want: want[r][c], rgba: [px[i], px[i + 1], px[i + 2], px[i + 3]] });
      }
    }
  restCheck = diff === 0 ? "still pose identical to the converter" : `still pose: ${diff} of ${CHARS * rowsC} characters differ from the converter`;
  (window as unknown as { restCheck: string; restDiffs: unknown }).restCheck = restCheck;
  (window as unknown as { restDiffs: unknown }).restDiffs = samples;
}

// ── loop ─────────────────────────────────────────────────────────────

let last = 0;
let acc = 0;
let ms = 0;
let chars = 0;
let worldSized = false;
function resize() {
  dpr = Math.min(devicePixelRatio || 1, 2);
  W = innerWidth;
  H = innerHeight;
  canvas.width = Math.round(W * dpr);
  canvas.height = Math.round(H * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  // The world re-seeds its dragons on every resize (it has no fish), which would cut a dive
  // short, so after the first size it only learns the new bounds.
  const cw = clamp(Math.round(W / 124), 8, 13);
  if (!worldSized) world.resize(W, H, cw, Math.round(cw * 1.45));
  else {
    world.width = W;
    world.height = H;
  }
  worldSized = true;
}

/** Review controls (console): pause, step the flight frame by frame, and read the dragon's state. */
const sim = {
  paused: params.get("paused") === "1",
  pause() { sim.paused = true; },
  play() { sim.paused = false; },
  step(n = 1) { for (let i = 0; i < n; i++) world.step(1 / 60); },
  state() {
    const sh = world.sharks[0];
    const n = sh.nodes;
    // Sharpest bend between neighbouring spine segments, in degrees.
    let bend = 0;
    for (let k = 1; k < SHARK_NODES - 1; k++) {
      const a = Math.atan2(n[k * 2 + 1] - n[(k - 1) * 2 + 1], n[k * 2] - n[(k - 1) * 2]);
      const b = Math.atan2(n[(k + 1) * 2 + 1] - n[k * 2 + 1], n[(k + 1) * 2] - n[k * 2]);
      bend = Math.max(bend, Math.abs(Math.atan2(Math.sin(b - a), Math.cos(b - a))) * 57.3);
    }
    // How much the body turns between the wing roots and the hips (where the wings' back edges
    // meet it): a rigid frame hangs the wings, so any bend here pulls wing and body apart.
    const k0 = (SPAN_PER_LENGTH * sh.length) / PIC_SPAN;
    const segAng = (d: number) => {
      const k = Math.min(SHARK_NODES - 2, Math.max(0, Math.floor((d / sh.length) * (SHARK_NODES - 1))));
      return Math.atan2(n[k * 2 + 1] - n[(k + 1) * 2 + 1], n[k * 2] - n[(k + 1) * 2]);
    };
    const a1 = segAng((SNOUT_X - ROOT_X) * k0);
    const a2 = segAng((SNOUT_X - 265 * S) * k0);
    const a0 = segAng((SNOUT_X - NECK_X) * k0);
    const torsoBend = Math.round((Math.abs(Math.atan2(Math.sin(a2 - a1), Math.cos(a2 - a1))) * 180) / Math.PI);
    const neckBend = Math.round((Math.abs(Math.atan2(Math.sin(a1 - a0), Math.cos(a1 - a0))) * 180) / Math.PI);
    const head = Math.round((Math.atan2(n[1] - n[3], n[0] - n[2]) * 180) / Math.PI);
    return { t: +world.time.toFixed(2), turn: +sh.turn.toFixed(2), flap: +sh.flap.toFixed(2), tuck: +sh.tuck.toFixed(2), lift: +lift(sh.wingPhase).toFixed(2), fold: +(sh.flap * upstroke(sh.wingPhase)).toFixed(2), inner: +raise(sh, sh.wingPhase).toFixed(2), outer: +raise(sh, sh.wingPhase - 0.7).toFixed(2), roll: +lean.toFixed(2), heading: head, torsoBend, neckBend, bend: +bend.toFixed(1), x: Math.round(n[0]), y: Math.round(n[1]) };
  },
};
(window as unknown as { sim: typeof sim }).sim = sim;
/**
 * Review measures for the last posed frame: how far the most stretched mesh edge is pulled
 * (posed length ÷ rest length, so 1 = untouched), and the share of the dragon's triangles that
 * have flipped over (folded onto themselves as seen from above).
 */
function quality() {
  let maxStretch = 0;
  let where: number[] = [];
  let flipped = 0;
  let total = 0;
  const sh = world.sharks[0];
  pose(sh, world.time, (SPAN_PER_LENGTH * sh.length) / PIC_SPAN);
  for (let j = 0; j < gy - 1; j++)
    for (let i = 0; i < gx - 1; i++) {
      const a = j * gx + i;
      const b = a + 1;
      const c = a + gx;
      if (!coveredCell[a]) continue;
      total++;
      for (const [p, q] of [[a, b], [a, c]]) {
        // As seen from above (what the viewer sees), against the rest spacing.
        const d = Math.hypot(pos3[p * 3] - pos3[q * 3], pos3[p * 3 + 1] - pos3[q * 3 + 1]);
        if (d / STEP > maxStretch) {
          maxStretch = d / STEP;
          where = [Math.round(rest[p * 2] / S), Math.round(rest[p * 2 + 1] / S)];
        }
      }
      const cross = (pos3[b * 3] - pos3[a * 3]) * (pos3[c * 3 + 1] - pos3[a * 3 + 1]) - (pos3[b * 3 + 1] - pos3[a * 3 + 1]) * (pos3[c * 3] - pos3[a * 3]);
      if (cross < 0) flipped++;
    }
  return { maxStretch: +maxStretch.toFixed(2), where, flippedPct: +((100 * flipped) / total).toFixed(2) };
}
(sim as unknown as { quality: typeof quality }).quality = quality;
/** Where a photo point (reference-image px) is on screen right now (CSS px), for annotating. */
(sim as unknown as { screenOf: (x: number, y: number) => number[] }).screenOf = (xr: number, yr: number) => {
  const i = Math.round((xr * S) / STEP);
  const j = Math.round((yr * S) / STEP);
  const k = j * gx + i;
  const k0 = (SPAN_PER_LENGTH * world.sharks[0].length) / PIC_SPAN;
  return [Math.round(pos3[k * 3] * k0), Math.round(pos3[k * 3 + 1] * k0)];
};


function frame(now: number) {
  const dt = Math.min(0.1, (now - (last || now)) / 1000);
  last = now;
  if (!sim.paused) {
    acc += dt * FF;
    while (acc >= 1 / 60) {
      world.step(1 / 60);
      acc -= 1 / 60;
    }
  }
  const t0 = performance.now();
  const sh = world.sharks[0];
  // Screen px per picture px, held fixed so the character grid doesn't breathe: the photo's
  // wingspan matches today's dragon's.
  const k0 = (SPAN_PER_LENGTH * sh.length) / PIC_SPAN;
  if (!rowsPic) rowsPic = Math.floor(0.55 * Math.floor(CHARS / (cutout.width / cutout.height)));
  // The converter's cell, at this dragon's scale: CHARS across the picture's width.
  cwF = (k0 * cutout.width) / CHARS;
  chF = (k0 * cutout.height) / rowsPic;
  if (STILL) {
    // Centre the picture, snapped to whole characters.
    const ox = Math.round((W / 2 / k0 - cutout.width / 2) / (cwF / k0)) * (cwF / k0);
    const oy = Math.round((H / 2 / k0 - cutout.height / 2) / (chF / k0)) * (chF / k0);
    for (let k = 0; k < gx * gy; k++) {
      pos3[k * 3] = rest[k * 2] + ox;
      pos3[k * 3 + 1] = rest[k * 2 + 1] + oy;
      pos3[k * 3 + 2] = 0;
    }
    shade.fill(1);
  } else pose(sh, world.time, k0);
  drawMesh(Math.ceil(W / k0), Math.ceil(H / k0));

  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, W, H);
  chars = drawCharacters(k0);
  const took = performance.now() - t0;
  ms = ms ? ms * 0.95 + took * 0.05 : took;

  label.textContent = `${sim.paused ? "paused · Space to play · D for the next dive · " : ""}3D puppet on the scene's flight · ${CHARS} characters across the picture · ${chars.toLocaleString()} drawn · ${ms.toFixed(1)} ms per frame · ${restCheck}`;
  (window as unknown as { perf: { ms: number; chars: number } }).perf = { ms, chars };
  requestAnimationFrame(frame);
}

/** Jump ahead to the start of the next dive (the moment its wings begin to fold). */
function seekDive() {
  if (!world.sharks.length) return;
  // Leave any dive in progress first, then stop as the next one begins.
  for (let i = 0; i < 60 * 60 && world.sharks[0].tuck > 0.01; i++) world.step(1 / 60);
  for (let i = 0; i < 60 * 900; i++) {
    world.step(1 / 60);
    if (world.sharks[0].tuck > 0.01) return;
  }
}
// ?seek=dive starts at the first dive; the D key jumps to the next one.
// Space plays and pauses; D jumps to the next dive and waits there.
addEventListener("keydown", (e) => {
  if (e.key === "d" || e.key === "D") {
    seekDive();
    sim.paused = true;
  } else if (e.key === " ") {
    e.preventDefault();
    sim.paused = !sim.paused;
  }
});
addEventListener("resize", resize);
cutout.decode().then(() => {
  buildMesh();
  checkRest();
  resize();
  // After resize: the flight (and its dragon) only exists once the world knows its size.
  if (params.get("seek") === "dive") {
    seekDive();
    sim.paused = true;
  }
  requestAnimationFrame(frame);
});
