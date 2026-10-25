/**
 * Prototype: the picture dragon flying with the main scene's own motion.
 *
 * The flight is the real thing: src/world.ts's World flies one hero dragon exactly as in the
 * scene, and the spine sway, wing reach, banking and sweep are computed as src/renderer.ts
 * computes them. The look is the background-removed picture (dragon-cutout.png): every dot
 * of it is pinned to a spot on that moving dragon (how far along the body and how far out to
 * the side; for the wings, how far behind the wing root and how far out along the wing), so
 * it bends with the body and its wings shorten with each beat. Each frame the moved picture is
 * drawn with WebGL, then turned into characters by the converter's own method (convert.ts),
 * on a grid fixed to the screen.
 *
 * URL params: ?chars=400 (characters across the picture, as on the converter), ?ff=1 (speed).
 */
import { convert, DRAGON_SETTINGS, NORMAL_RAMP } from "./convert";
import { SHOULDER, dragonSway } from "../src/dragon";
import { clamp, smoothstep } from "../src/math";
import { SHARK_NODES, World, wingLift, wingReach, type Shark } from "../src/world";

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
/** Where the wings hinge on the body, as a fraction of its length from the snout. */
const WING_ROOT = (633 - 415) / (633 - 76);
const ROOT_X = SNOUT_X - WING_ROOT * AXIS_LEN;
/** Body half-width along the axis (ref px at ref x), for telling body dots from wing dots. */
const HALF: [number, number][] = [
  [633, 3], [590, 16], [540, 22], [480, 23], [450, 30], [420, 42], [385, 50], [345, 48],
  [305, 38], [270, 28], [230, 20], [185, 15], [140, 11], [105, 8], [76, 5],
];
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
const gl = glCanvas.getContext("webgl2", { premultipliedAlpha: PREMUL, preserveDrawingBuffer: true, antialias: false })!;
// The converter's step: filter + shrink to one pixel per character.
const small = document.createElement("canvas");
const sctx = small.getContext("2d", { willReadFrequently: true })!;

// ── mesh: a grid over the picture, each point knowing its place on the dragon ──

const STEP = 3; // cut-out pixels between mesh points
let gx = 0;
let gy = 0;
let rest: Float32Array; // rest position (cut-out px), per point
let wingW: Float32Array; // 0 body … 1 wing
let screenPos: Float32Array; // per frame
let indexCount = 0;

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
  rest = new Float32Array(gx * gy * 2);
  wingW = new Float32Array(gx * gy);
  screenPos = new Float32Array(gx * gy * 2);
  for (let j = 0; j < gy; j++)
    for (let i = 0; i < gx; i++) {
      const k = j * gx + i;
      const x = Math.min(iw, i * STEP);
      const y = Math.min(ih, j * STEP);
      rest[k * 2] = x;
      rest[k * 2 + 1] = y;
      // Wing dots: well outside the body's width, and level with or behind the wing roots.
      const out = Math.abs(y - AXIS_Y) - halfWidth(x);
      wingW[k] = smoothstep(3, 14, out) * smoothstep(250 * S, 300 * S, x);
    }
  // Only cells the dragon covers become triangles.
  const covered = (i: number, j: number) => {
    for (let y = j * STEP - 1; y <= (j + 1) * STEP + 1; y++)
      for (let x = i * STEP - 1; x <= (i + 1) * STEP + 1; x++)
        if (x >= 0 && y >= 0 && x < iw && y < ih && alpha[(y * iw + x) * 4 + 3] > 0) return true;
    return false;
  };
  const idx: number[] = [];
  for (let j = 0; j < gy - 1; j++)
    for (let i = 0; i < gx - 1; i++) {
      if (!covered(i, j)) continue;
      const a = j * gx + i;
      idx.push(a, a + 1, a + gx, a + 1, a + gx + 1, a + gx);
    }
  indexCount = idx.length;
  setupGL(new Uint32Array(idx));
}

// ── WebGL: draw the picture through the moved mesh ────────────────────

let posBuf: WebGLBuffer;
let uSize: WebGLUniformLocation;
function setupGL(indices: Uint32Array) {
  const vs = `#version 300 es
in vec2 aPos; in vec2 aUv; uniform vec2 uSize; out vec2 vUv;
void main() { vUv = aUv; vec2 p = aPos / uSize * 2.0 - 1.0; gl_Position = vec4(p.x, -p.y, 0.0, 1.0); }`;
  const fs = `#version 300 es
precision highp float; in vec2 vUv; uniform sampler2D uTex; out vec4 o;
void main() { o = texture(uTex, vUv); }`;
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
  const uvBuf = gl.createBuffer()!;
  gl.bindBuffer(gl.ARRAY_BUFFER, uvBuf);
  gl.bufferData(gl.ARRAY_BUFFER, uv, gl.STATIC_DRAW);
  const aUv = gl.getAttribLocation(prog, "aUv");
  gl.enableVertexAttribArray(aUv);
  gl.vertexAttribPointer(aUv, 2, gl.FLOAT, false, 0, 0);

  posBuf = gl.createBuffer()!;
  gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
  gl.bufferData(gl.ARRAY_BUFFER, screenPos.byteLength, gl.DYNAMIC_DRAW);
  const aPos = gl.getAttribLocation(prog, "aPos");
  gl.enableVertexAttribArray(aPos);
  gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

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
  if (PREMUL) {
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  }
}

/** Draw the mesh at screenPos (in picture pixels) into a w×h WebGL canvas. */
function drawMesh(w: number, h: number) {
  if (glCanvas.width !== w || glCanvas.height !== h) {
    glCanvas.width = w;
    glCanvas.height = h;
  }
  gl.viewport(0, 0, w, h);
  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT);
  gl.uniform2f(uSize, w, h);
  gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
  gl.bufferSubData(gl.ARRAY_BUFFER, 0, screenPos);
  gl.drawElements(gl.TRIANGLES, indexCount, gl.UNSIGNED_INT, 0);
}

// ── the main scene's dragon pose, computed as src/renderer.ts does ─────

const N = SHARK_NODES;
const spine = new Float32Array(N * 2);
const arc = new Float32Array(N);

/** Point and right-hand normal on the render spine at fraction s of its length. */
function onSpine(s: number, out: { x: number; y: number; nx: number; ny: number }) {
  const total = arc[N - 1] || 1;
  const d = s * total;
  let k = 0;
  while (k < N - 2 && arc[k + 1] < d) k++;
  const ax = spine[k * 2];
  const ay = spine[k * 2 + 1];
  const bx = spine[(k + 1) * 2];
  const by = spine[(k + 1) * 2 + 1];
  const seg = arc[k + 1] - arc[k] || 1;
  const u = (d - arc[k]) / seg; // may run past either end: straight on
  // Forward (toward the snout) is from b to a.
  let tx = ax - bx;
  let ty = ay - by;
  const tl = Math.hypot(tx, ty) || 1;
  tx /= tl;
  ty /= tl;
  out.x = ax + (bx - ax) * u;
  out.y = ay + (by - ay) * u;
  out.nx = -ty;
  out.ny = tx;
}

/** Move every picture dot to its place on the flying dragon; positions in picture pixels on screen (÷ k0). */
function pose(sh: Shark, t: number, k0: number) {
  const n = sh.nodes;
  const lift = wingLift(sh.wingPhase);
  // As in the renderer: rising toward the viewer on each downstroke grows it a touch.
  const L = sh.length * (1 - 0.03 * sh.flap * lift + 0.006 * (1 - sh.flap) * Math.sin(t * 1.3 + sh.id * 2));
  const grow = L / sh.length;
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
  arc[0] = 0;
  for (let k = 1; k < N; k++) arc[k] = arc[k - 1] + Math.hypot(spine[k * 2] - spine[(k - 1) * 2], spine[k * 2 + 1] - spine[(k - 1) * 2 + 1]);

  // The wing root: a rigid frame on the sim spine (no sway), as the renderer hangs its wings.
  const kr = WING_ROOT * (N - 1);
  const k0i = Math.max(1, Math.min(N - 2, Math.round(kr)));
  let hx = n[(k0i - 1) * 2] - n[(k0i + 1) * 2];
  let hy = n[(k0i - 1) * 2 + 1] - n[(k0i + 1) * 2 + 1];
  const hl = Math.hypot(hx, hy) || 1;
  hx /= hl;
  hy /= hl;
  const kf = Math.floor(kr);
  const fr = kr - kf;
  const rx = n[kf * 2] + (n[(kf + 1) * 2] - n[kf * 2]) * fr;
  const ry = n[kf * 2 + 1] + (n[(kf + 1) * 2 + 1] - n[kf * 2 + 1]) * fr;
  const reach = wingReach(sh);
  const bankW = clamp(sh.turn * 0.2, -0.15, 0.15);
  const reachRight = reach * (1 - bankW);
  const reachLeft = reach * (1 + bankW);
  const sweep = 0.04 + 0.3 * sh.tuck + 0.12 * sh.flap * (0.5 + 0.5 * lift);

  const scale = sh.length / AXIS_LEN; // screen px per picture px along the body
  // The follow camera centres the wing roots, snapped to whole characters so the grid holds still.
  const camX = FOLLOW ? Math.round((W / 2 - rx) / cwF) * cwF : 0;
  const camY = FOLLOW ? Math.round((H / 2 - ry) / chF) * chF : 0;
  const p = { x: 0, y: 0, nx: 0, ny: 0 };
  for (let k = 0; k < gx * gy; k++) {
    const x = rest[k * 2];
    const y = rest[k * 2 + 1];
    const v = y - AXIS_Y; // + is the dragon's right
    // Body: along the bending spine.
    onSpine((SNOUT_X - x) / AXIS_LEN, p);
    let px = p.x + p.nx * v * scale * grow;
    let py = p.y + p.ny * v * scale * grow;
    const w = wingW[k];
    if (w > 0) {
      // Wing: behind the root, and out along the wing, shortened by the beat and the bank.
      const back = (ROOT_X - x) + (sweep - 0.04) * Math.abs(v);
      const r = v > 0 ? reachRight : reachLeft;
      const wx = rx - hx * back * scale - hy * v * r * scale * grow;
      const wy = ry - hy * back * scale + hx * v * r * scale * grow;
      px += (wx - px) * w;
      py += (wy - py) * w;
    }
    screenPos[k * 2] = (px + camX) / k0;
    screenPos[k * 2 + 1] = (py + camY) / k0;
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
  screenPos.set(rest);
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
function resize() {
  dpr = Math.min(devicePixelRatio || 1, 2);
  W = innerWidth;
  H = innerHeight;
  canvas.width = Math.round(W * dpr);
  canvas.height = Math.round(H * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const cw = clamp(Math.round(W / 124), 8, 13);
  world.resize(W, H, cw, Math.round(cw * 1.45));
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
    return { t: +world.time.toFixed(2), turn: +sh.turn.toFixed(2), flap: +sh.flap.toFixed(2), tuck: +sh.tuck.toFixed(2), lift: +wingLift(sh.wingPhase).toFixed(2), reach: +wingReach(sh).toFixed(2), bend: +bend.toFixed(1), x: Math.round(n[0]), y: Math.round(n[1]) };
  },
};
(window as unknown as { sim: typeof sim }).sim = sim;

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
  // Screen px per picture px, held fixed so the character grid doesn't breathe.
  const k0 = sh.length / AXIS_LEN;
  if (!rowsPic) rowsPic = Math.floor(0.55 * Math.floor(CHARS / (cutout.width / cutout.height)));
  // The converter's cell, at this dragon's scale: CHARS across the picture's width.
  cwF = (k0 * cutout.width) / CHARS;
  chF = (k0 * cutout.height) / rowsPic;
  if (STILL) {
    // Centre the picture, snapped to whole characters.
    const ox = Math.round((W / 2 / k0 - cutout.width / 2) / (cwF / k0)) * (cwF / k0);
    const oy = Math.round((H / 2 / k0 - cutout.height / 2) / (chF / k0)) * (chF / k0);
    for (let k = 0; k < gx * gy; k++) {
      screenPos[k * 2] = rest[k * 2] + ox;
      screenPos[k * 2 + 1] = rest[k * 2 + 1] + oy;
    }
  } else pose(sh, world.time, k0);
  drawMesh(Math.ceil(W / k0), Math.ceil(H / k0));

  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, W, H);
  chars = drawCharacters(k0);
  const took = performance.now() - t0;
  ms = ms ? ms * 0.95 + took * 0.05 : took;

  label.textContent = `picture dragon on the scene's flight · ${CHARS} characters across the picture · ${chars.toLocaleString()} drawn · ${ms.toFixed(1)} ms per frame · ${restCheck}`;
  (window as unknown as { perf: { ms: number; chars: number } }).perf = { ms, chars };
  requestAnimationFrame(frame);
}

addEventListener("resize", resize);
cutout.decode().then(() => {
  buildMesh();
  checkRest();
  resize();
  requestAnimationFrame(frame);
});
