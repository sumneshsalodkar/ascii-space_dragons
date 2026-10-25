/**
 * The dragons, drawn as the white dragon from the photo (src/assets/dragon-cutout.png): a simple
 * 3D puppet carved to the photo's outline with the photo painted straight down onto it, moved
 * by the flight in world.ts. The chest is one rigid piece under the wings; the neck and tail
 * bend with the flight's spine (the neck capped); each wing swings on a hinge at the shoulder,
 * its outer part trailing and folding at the elbow and wrist on the upstroke; the body eases
 * into a lean on turns. Light comes from the photo's own direction, turned with each dragon,
 * so only real tilts change brightness. Each frame all dragons are drawn with WebGL into one
 * picture, converted to characters by asciiart.eu's method (filter → shrink → one character per
 * pixel by brightness, prototype/convert.ts) on a fine grid of their own, and painted from a
 * glyph atlas on the graphics card. The result is a transparent canvas to lay over the scene.
 */
import { dragonSway } from "./dragon";
import { TAU, clamp, smoothstep } from "./math";
import { SHARK_NODES, isDragon, wingLift, type Shark, type World } from "./world";

/** The converter's settings for the white dragon: inverted, contrast 150%, Normal ramp, no sharpening. */
const NORMAL_RAMP = "@%#*+=-:. ";
const FILTER = "brightness(100%) contrast(150%) saturate(100%) sepia(0%) hue-rotate(0deg) grayscale(0%) invert(100%)";
/** Characters across the photo's width for the biggest dragon, as on the converter. */
const CHARS = 400;

// ── the photo's rest layout (cut-out pixels; traced on the 736×1308 reference, ×375/736) ──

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

let cutout: HTMLImageElement;
let fontFamily = "ui-monospace, Menlo, monospace";
let W = 0;
let H = 0;
let dpr = 1;
// Every dragon is drawn here, at one pixel per cut-out pixel of the biggest dragon.
const glCanvas = document.createElement("canvas");
const gl = glCanvas.getContext("webgl2", { premultipliedAlpha: true, preserveDrawingBuffer: true, antialias: false, depth: true })!;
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
let meshProg: WebGLProgram;
let meshVao: WebGLVertexArrayObject | null = null;
let shadeBuf: WebGLBuffer;
let uSize: WebGLUniformLocation;
function setupGL(indices: Uint32Array) {
  const vs = `#version 300 es
in vec3 aPos; in vec2 aUv; in float aShade; uniform vec2 uSize; out vec2 vUv; out float vShade;
void main() {
  vUv = aUv; vShade = aShade;
  vec2 p = aPos.xy / uSize * 2.0 - 1.0;
  gl_Position = vec4(p.x, -p.y, clamp(-aPos.z / 40000.0, -1.0, 1.0), 1.0);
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
  meshProg = prog;
  meshVao = gl.createVertexArray();
  gl.bindVertexArray(meshVao);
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
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, cutout);
  // Smaller dragons shrink the photo, so it needs its pre-shrunk copies to stay clean.
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  gl.enable(gl.DEPTH_TEST);
  gl.depthFunc(gl.LEQUAL);
}

// What the planets, moons and rings cover, as a depth-only layer: a dragon drawn behind them is
// hidden exactly where they are drawn (rings included), and nowhere else.
export interface BodyMask {
  cells: Uint8Array;
  cols: number;
  rows: number;
  cw: number;
  ch: number;
  key: string;
}
let occProg: WebGLProgram | null = null;
let occVao: WebGLVertexArrayObject | null = null;
let occTex: WebGLTexture | null = null;
let occKey = "";
const occU: Record<string, WebGLUniformLocation> = {};
function drawOccluders(mask: BodyMask | null, kOut: number, w: number, h: number) {
  if (!mask) return;
  if (!occProg) {
    const vs = `#version 300 es
in vec2 aPos; void main() { gl_Position = vec4(aPos, 0.0, 1.0); }`;
    const fs = `#version 300 es
precision highp float;
uniform sampler2D uMask; uniform vec2 uCell; uniform float uK; uniform float uH; uniform vec2 uGrid;
out vec4 o;
void main() {
  // This pixel of the shared picture, in CSS px, then its fine-grid cell.
  vec2 p = vec2(gl_FragCoord.x, uH - gl_FragCoord.y) * uK;
  vec2 cr = floor(p / uCell);
  if (cr.x < 0.0 || cr.y < 0.0 || cr.x >= uGrid.x || cr.y >= uGrid.y) discard;
  if (texelFetch(uMask, ivec2(cr), 0).a > 0.999) discard; // an empty cell hides nothing
  o = vec4(0.0);
}`;
    const sh = (type: number, src: string) => {
      const x = gl.createShader(type)!;
      gl.shaderSource(x, src);
      gl.compileShader(x);
      if (!gl.getShaderParameter(x, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(x) ?? "shader");
      return x;
    };
    occProg = gl.createProgram()!;
    gl.attachShader(occProg, sh(gl.VERTEX_SHADER, vs));
    gl.attachShader(occProg, sh(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(occProg);
    for (const n of ["uMask", "uCell", "uK", "uH", "uGrid"]) occU[n] = gl.getUniformLocation(occProg, n)!;
    occVao = gl.createVertexArray();
    gl.bindVertexArray(occVao);
    const quad = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const a = gl.getAttribLocation(occProg, "aPos");
    gl.enableVertexAttribArray(a);
    gl.vertexAttribPointer(a, 2, gl.FLOAT, false, 0, 0);
    occTex = gl.createTexture();
    // Unit 1: unit 0 holds the dragon photo, which must stay bound there.
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, occTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }
  gl.useProgram(occProg);
  gl.bindVertexArray(occVao);
  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(gl.TEXTURE_2D, occTex);
  if (mask.key !== occKey) {
    occKey = mask.key;
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, mask.cols, mask.rows, 0, gl.RGBA, gl.UNSIGNED_BYTE, mask.cells);
  }
  gl.uniform1i(occU.uMask, 1);
  gl.uniform2f(occU.uCell, mask.cw, mask.ch);
  gl.uniform1f(occU.uK, kOut);
  gl.uniform1f(occU.uH, h);
  gl.uniform2f(occU.uGrid, mask.cols, mask.rows);
  gl.colorMask(false, false, false, false);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  gl.colorMask(true, true, true, true);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindVertexArray(meshVao);
  gl.useProgram(meshProg);
}

/** Clear the shared w×h picture before the dragons are drawn into it. */
function clearMesh(w: number, h: number) {
  if (glCanvas.width !== w || glCanvas.height !== h) {
    glCanvas.width = w;
    glCanvas.height = h;
  }
  gl.viewport(0, 0, w, h);
  gl.clearColor(0, 0, 0, 0);
  gl.clearDepth(1);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  gl.uniform2f(uSize, w, h);
}

/** Draw one posed dragon (pos3, shade) into the shared picture. */
function drawMesh() {
  gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
  gl.bufferSubData(gl.ARRAY_BUFFER, 0, pos3);
  gl.bindBuffer(gl.ARRAY_BUFFER, shadeBuf);
  gl.bufferSubData(gl.ARRAY_BUFFER, 0, shade);
  gl.drawElements(gl.TRIANGLES, indexCount, gl.UNSIGNED_INT, 0);
}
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
      // Tilting away from the light darkens a part, but never so far that it sinks into the
      // starfield: a wing turned away still reads as a wing.
      shade[k] = clamp((nx * lx + ny * ly + nz * lz) / len / restShade[k], 0.65, 1.4);
    }
  }
}

/** How far into the upstroke the wing is: 0 outside it, 1 at its middle. */
function upstroke(phase: number) {
  // The wing height is sin(phase), so it is on its way up while cos(phase) > 0. A full sine (as
  // multiflap's elbow and wrist), not a half one: no kink where the fold starts and stops.
  return 0.5 + 0.5 * Math.cos(phase);
}

/**
 * Like clamp, but easing into the limits instead of stopping dead at them, so a part of the
 * wing that reaches a limit slows into it with the rest of the wing rather than freezing.
 */
function softClamp(x: number, lo: number, hi: number) {
  // Untouched up to 70% of the way to a limit, then eased into it (same slope at the knee).
  const mid = (lo + hi) / 2;
  const half = (hi - lo) / 2;
  const d = Math.abs(x - mid);
  const knee = half * 0.7;
  if (d <= knee) return x;
  const rest = half - knee;
  return mid + Math.sign(x - mid) * (knee + rest * Math.tanh((d - knee) / rest));
}
const lift = wingLift;

/**
 * How a wing bends through a beat, after multiflap's bird wing (vortexlab-uclouvain): the whole
 * wing flaps from the shoulder as one piece (its elbow and wrist only fold and unfold it, they
 * don't flap on their own or late), folding along a smooth sine that is deepest at mid-upstroke,
 * pulling the tip in by about a third, and fully open at mid-downstroke. (Exposed for checks.)
 */
export const WING = {
  /** How far the wing beyond the elbow and beyond the wrist draws in at the top of the upstroke. */
  elbowFold: 0.32,
  wristFold: 0.28,
  /** How far beyond the elbow it sweeps back as it folds. */
  sweepBack: 0.4,
  /** How far the wingtip trails the root through the beat (radians of the beat), and the most
   *  the tip may lag behind (radians of wing angle). */
  tipLag: 0,
  lagRange: 0.45,
  /** Where along the wing (0 root → 1 tip) the lag starts and reaches its full amount. */
  waveFrom: 0.2,
  waveTo: 1,
};

/** Wing raise (radians, + toward the viewer) through a beat; the glide holds a slight V. */
function raise(sh: Shark, phase: number) {
  const l = lift(phase);
  return 0.06 + sh.flap * (l > 0 ? 0.6 * l : 0.35 * l) + 0.45 * sh.tuck;
}

/** The lean into turns, eased so it never snaps (radians); per dragon, swapped in by pose's caller. */
let lean = 0;
let lastPoseT = -1;
const newSpine = new Float32Array(N * 2);
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
/** The neck may bend this far from the chest (radians); the tail keeps all its bend. */
const NECK_MAX = 0.45;
/** Front and back of the rigid chest: from just ahead of the wings to the hips (picture x). */
const CHEST_FRONT_X = 450 * S;
const HIPS_X = 265 * S;

/**
 * Pose every puppet point of one dragon for this frame, into pos3 and shade: positions in the
 * shared picture's pixels (screen px ÷ kOut), depth lifted by zLift so nearer dragons cover
 * farther ones, brightness scaled by dim.
 */
function pose(sh: Shark, t: number, k0: number, kOut: number, zLift: number, dim: number) {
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
  // Gliding, the wings ride the air: a slow, slight rise and settle instead of holding rigid.
  const soar = (1 - sh.flap) * (1 - sh.tuck) * 0.06 * Math.sin(t * 0.9 + sh.id * 1.7);
  const inner = raise(sh, sh.wingPhase) + soar;
  // The outer wing trails the beat a little, so the wing curls gently instead of moving as a board.
  const outer = inner + softClamp(raise(sh, sh.wingPhase - WING.tipLag) + soar * 1.4 - inner, -WING.lagRange, WING.lagRange);
  // Folding for a dive, and a slight backward sweep on each upstroke, around the hinge.
  const sweep = 0.6 * sh.tuck + 0.1 * sh.flap * (0.5 + 0.5 * lift(sh.wingPhase));
  // On the upstroke a real wing folds at the elbow and wrist: the outer wing tucks in and back,
  // then opens again for the next downstroke.
  const fold = sh.flap * upstroke(sh.wingPhase) * (1 - sh.tuck);
  const cs = Math.cos(sweep);
  const ss = Math.sin(sweep);
  const span = PIC_SPAN / 2 - hinge;
  // The most a wing may face away from straight down, beat and lean together, before a flat
  // painted wing starts to read as an edge-on sheet.
  const TILT_MAX = 1;

  // Head: one rigid piece hung on the neck's frame.
  along((SNOUT_X - NECK_X) * k0, p);
  const nx0 = p.x;
  const ny0 = p.y;
  const ntx = p.tx;
  const nty = p.ty;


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
      let th = inner + (outer - inner) * smoothstep(WING.waveFrom, WING.waveTo, reach);
      th = softClamp(th, -TILT_MAX - side * roll, TILT_MAX - side * roll);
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
      const o3 = o2 - Math.max(0, o2 - oE) * WING.elbowFold * fold - Math.max(0, o2 - oW) * WING.wristFold * fold;
      const b3 = b2 + Math.max(0, o2 - oE) * WING.sweepBack * fold;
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
    pos3[k * 3] = px / kOut;
    pos3[k * 3 + 1] = py / kOut;
    pos3[k * 3 + 2] = pz + zLift;
  }
  // Light: the photo's own light, turned with the dragon (so the way it faces never fights the
  // painted shading); only real tilts, of wings and lean, change how bright a part is.
  const ca = Math.cos(tAng);
  const sa = Math.sin(tAng);
  relight(LIGHT[0] * ca - LIGHT[1] * sa, LIGHT[0] * sa + LIGHT[1] * ca, LIGHT[2]);
  if (dim !== 1) for (let k = 0; k < shade.length; k++) shade[k] *= dim;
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
  // The faintest characters start well above the stars' brightness, so the dragon's darkest
  // parts still stand out against a busy sky.
  const lv = 150 + (105 * k) / (RAMP.length - 1);
  return `rgb(${lv},${lv * 0.97},${lv * 0.9})`;
});
let cwF = 1;
let chF = 2;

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
  a.font = `600 ${chF * 0.95 * dpr}px ${fontFamily}`;
  a.textAlign = "center";
  a.textBaseline = "middle";
  const last = NORMAL_RAMP.length - 1;
  for (let g = 0; g < last; g++) {
    a.fillStyle = COLORS[last - g];
    a.fillText(NORMAL_RAMP[g], g * atlasW + PAD + (cwF * dpr) / 2, PAD + (chF * dpr) / 2);
  }
}

// ── characters on the graphics card: one pass paints every cell's glyph from the atlas ──

/** Per cell: glyph index (255 = none) and how much dragon covers it (0–255), for an opaque body. */
let cells = new Uint8Array(0);
const screenGL = document.createElement("canvas");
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
  vec2 cell = texelFetch(uCells, ivec2(cr), 0).rg;
  float g = floor(cell.r * 255.0 + 0.5);
  float cover = cell.g;
  if (g > 254.0) { o = vec4(0.0, 0.0, 0.0, cover); return; }
  vec2 local = floor(p - cr * uCell);
  vec4 ink = texelFetch(uAtlas, ivec2(g * uSlot.x + uPad + local.x, uPad + local.y), 0);
  // The character over the dragon's own dark body (premultiplied).
  o = vec4(ink.rgb, ink.a + (1.0 - ink.a) * cover);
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
  sgl.texImage2D(sgl.TEXTURE_2D, 0, sgl.RG8, cols, rows, 0, sgl.RG, sgl.UNSIGNED_BYTE, cells);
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
  if (cells.length !== cols * rows * 2) cells = new Uint8Array(cols * rows * 2);
  for (let k = 0, i = 0; k < cols * rows; k++, i += 4) {
    // The body is solid wherever the dragon covers the cell, even where its character is a
    // space, so planets behind never show through it.
    // (The photo's wing membranes are a little see-through from the background removal; the
    // body behind the characters is solid all the same, fading only at the very edge.)
    cells[k * 2 + 1] = Math.min(255, px[i + 3] * 4);
    if (px[i + 3] < 16) {
      cells[k * 2] = 255;
      continue;
    }
    const g = Math.floor(((0.3 * px[i] + 0.59 * px[i + 1] + 0.11 * px[i + 2]) * last) / 255);
    // The dragon's darkest parts keep a faint dot rather than a hole, so its body reads whole.
    cells[k * 2] = g === last ? last - 1 : g;
    if (g !== last) count++;
  }
  buildAtlas();
  drawCellsGPU(cols, rows);
  return count;
}


// ── the layer ─────────────────────────────────────────────────────────

interface DragonState {
  behind: boolean;
  pos3: Float32Array;
  shade: Float32Array;
  lean: number;
  lastPoseT: number;
}

/**
 * The fine grid's cell (CSS px) for this world: the converter's cell at the biggest dragon's
 * scale (CHARS across the photo's width), which the rest of the scene is drawn on too.
 */
export function fineCell(world: World, pixelRatio: number) {
  let longest = 0;
  for (const sh of world.sharks) if (isDragon(sh.kind)) longest = Math.max(longest, sh.length);
  if (!longest) return null;
  const k = (SPAN_PER_LENGTH * longest) / PIC_SPAN;
  const rows = Math.floor(0.55 * Math.floor(CHARS / (CUTOUT_W / CUTOUT_H)));
  return snapCell((k * CUTOUT_W) / CHARS, (k * CUTOUT_H) / rows, pixelRatio);
}

/** Debug: turn the whole-pixel rounding off, to compare against the scene as it was before it. */
export const cellOptions = { snap: true };

/**
 * A cell rounded to whole screen pixels. A cell of, say, 1.09 px lands on the pixel grid a
 * little differently each time, and every ~11 cells a character's empty edge lines up with a
 * whole pixel column: the screen shows that as a grid of dark lines.
 */
export function snapCell(cw: number, ch: number, pixelRatio: number) {
  if (!cellOptions.snap) return { cw, ch };
  return {
    cw: Math.max(1, Math.round(cw * pixelRatio)) / pixelRatio,
    ch: Math.max(1, Math.round(ch * pixelRatio)) / pixelRatio,
  };
}
/** The cut-out's size (px). */
const CUTOUT_W = 375;
const CUTOUT_H = 666;

/** Whether a dragon (anywhere within its wingspan) is over any of the discs. */
function overlapsAny(sh: Shark, discs: { x: number; y: number; r: number }[]) {
  const n = sh.nodes;
  const k = Math.round(0.4 * (SHARK_NODES - 1));
  const reach = sh.length * SPAN_PER_LENGTH * 0.55;
  return discs.some((d) => Math.hypot(n[k * 2] - d.x, n[k * 2 + 1] - d.y) < d.r + reach);
}

/**
 * All the scene's dragons as one transparent canvas of characters, to lay over the scene.
 * render() returns false (and draws nothing) until the photo has loaded.
 */
export class DragonLayer {
  /** The wing-bend settings, for side-by-side checks from the console. */
  readonly wing = WING;
  readonly canvas = screenGL;
  private ready = false;
  private states = new Map<number, DragonState>();

  constructor() {
    cutout = new Image();
    cutout.src = new URL("./assets/dragon-cutout.png", import.meta.url).href;
    cutout.decode().then(() => {
      buildMesh();
      this.ready = true;
    });
  }

  setFontFamily(family: string) {
    if (family) fontFamily = family;
    atlasKey = "";
  }

  /** Draw every dragon in the world at its pose for this moment; width/height in CSS px. */
  render(world: World, width: number, height: number, pixelRatio: number, discs: { x: number; y: number; r: number }[] = [], mask: BodyMask | null = null) {
    if (!this.ready) return false;
    W = width;
    H = height;
    dpr = pixelRatio;
    // Small, far dragons first, so the nearer and bigger ones cover them.
    const dragons = world.sharks.filter((sh) => isDragon(sh.kind)).sort((a, b) => a.length - b.length);
    if (!dragons.length) return false;
    // One fine character grid for all: the converter's cell at the biggest dragon's scale.
    const kOut = (SPAN_PER_LENGTH * dragons[dragons.length - 1].length) / PIC_SPAN;
    const cell = fineCell(world, dpr)!;
    cwF = cell.cw;
    chF = cell.ch;
    const gw = Math.ceil(W / kOut);
    const gh = Math.ceil(H / kOut);
    clearMesh(gw, gh);
    // Planets sit at depth 0: dragons flying behind them are drawn below it, in front above it.
    drawOccluders(mask, kOut, gw, gh);
    dragons.forEach((sh, order) => {
      let st = this.states.get(sh.id);
      if (!st) {
        st = { behind: false, pos3: new Float32Array(gx * gy * 3), shade: new Float32Array(gx * gy).fill(1), lean: 0, lastPoseT: -1 };
        this.states.set(sh.id, st);
      }
      pos3 = st.pos3;
      shade = st.shade;
      lean = st.lean;
      lastPoseT = st.lastPoseT;
      // Farther dragons are dimmer, as the scene has always drawn them.
      // Each leg of its route, a dragon flies either in front of the planets or behind them,
      // switching only while it is clear of every planet, so it never pops through one.
      const wantBehind = (Math.floor(sh.routeUntil) + sh.id) % 2 === 0;
      if (st.behind !== wantBehind && !overlapsAny(sh, discs)) st.behind = wantBehind;
      const zLift = (st.behind ? -12000 : 12000) + order * 3000;
      pose(sh, world.time, (SPAN_PER_LENGTH * sh.length) / PIC_SPAN, kOut, zLift, 0.85 + 0.15 * sh.depth);
      st.lean = lean;
      st.lastPoseT = lastPoseT;
      drawMesh();
    });
    drawCharacters(kOut);
    return true;
  }
}
