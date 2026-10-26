/**
 * The scene's fine grid: the same small cells and the same characters as the dragons
 * (puppet.ts), for everything else on screen. Each cell holds a colour; its character is
 * chosen from that colour exactly as the dragons' converter chooses it (contrast 150%,
 * inverted, "@%#*+=-:. " by brightness), and is drawn in the cell's own colour, so the
 * planets, moons, rings, stars and dust keep their colours and places and only the grid and
 * the characters change. One pass on the graphics card paints every cell from a glyph atlas.
 */
import { clamp } from "./math";

const RAMP = "@%#*+=-:. ";
const NONE = 255;
const PAD = 2;

/**
 * The character for a colour, by brightness as the dragons' converter picks it: brighter →
 * denser. The scene's colours are darker than the white dragon, so the scale tops out at a
 * dimmer level; only near-black is left empty.
 */
function glyphFor(r: number, g: number, b: number) {
  const lum = (0.3 * r + 0.59 * g + 0.11 * b) / 255;
  if (lum < 0.02) return NONE;
  return clamp(Math.floor((1 - Math.min(1, lum * 1.6)) * (RAMP.length - 1)), 0, RAMP.length - 2);
}

export class FineSky {
  readonly canvas = document.createElement("canvas");
  private gl = this.canvas.getContext("webgl2", { premultipliedAlpha: true, antialias: false })!;
  /** Per cell: r, g, b and the character (NONE for an empty cell). */
  private cells = new Uint8Array(0);
  /** The bodies alone, kept between frames (shading them is the costly part). */
  bodyCells = new Uint8Array(0);
  /** Plots go here: the frame's cells, or the kept body layer while it is being redrawn. */
  private target = new Uint8Array(0);
  cols = 0;
  rows = 0;
  cw = 1;
  ch = 2;
  private dpr = 1;
  private width = 0;
  private height = 0;
  private fontFamily = "ui-monospace, Menlo, monospace";
  private prog: WebGLProgram | null = null;
  private cellTex: WebGLTexture | null = null;
  private atlasTex: WebGLTexture | null = null;
  private atlas = document.createElement("canvas");
  private atlasKey = "";
  private atlasUploaded = "";
  private slotW = 0;
  private slotH = 0;
  private u: Record<string, WebGLUniformLocation> = {};
  /** Per character: how much brighter to draw it so its small ink carries its cell's full colour. */
  private boost = new Float32Array(RAMP.length);

  setFontFamily(family: string) {
    if (family) this.fontFamily = family;
    this.atlasKey = "";
  }

  /** Size the grid: the screen in CSS px and the cell in CSS px (the dragons' cell). */
  resize(width: number, height: number, dpr: number, cw: number, ch: number) {
    this.width = width;
    this.height = height;
    this.dpr = dpr;
    this.cw = cw;
    this.ch = ch;
    const cols = Math.ceil(width / cw);
    const rows = Math.ceil(height / ch);
    if (cols !== this.cols || rows !== this.rows) {
      this.cols = cols;
      this.rows = rows;
      this.cells = new Uint8Array(cols * rows * 4);
      this.bodyCells = new Uint8Array(cols * rows * 4);
      for (let i = 3; i < this.bodyCells.length; i += 4) this.bodyCells[i] = NONE;
      this.bodiesKey = "";
    }
    // Each frame starts from the kept bodies; background specks only fill what they leave empty.
    this.cells.set(this.bodyCells);
    this.target = this.cells;
  }

  /** Empty every cell (for a layer that keeps no bodies, drawn over the dragons). */
  clear() {
    for (let i = 3; i < this.cells.length; i += 4) this.cells[i] = NONE;
    for (let i = 3; i < this.bodyCells.length; i += 4) this.bodyCells[i] = NONE;
    this.target = this.cells;
  }

  /** Key of the last bodies drawn (positions, sizes, time step), to know when to redraw them. */
  bodiesKey = "";

  /** Redraw the bodies layer: plots until endBodies() go to it. */
  beginBodies() {
    const c = this.bodyCells;
    for (let i = 3; i < c.length; i += 4) c[i] = NONE;
    this.target = c;
  }

  /** Done redrawing the bodies: lay them into this frame. */
  endBodies() {
    this.cells.set(this.bodyCells);
    this.target = this.cells;
  }

  /** Colour a cell; its character follows from the colour. Later plots cover earlier ones. */
  plot(col: number, row: number, r: number, g: number, b: number) {
    if (col < 0 || row < 0 || col >= this.cols || row >= this.rows) return;
    const i = (row * this.cols + col) * 4;
    const c = this.target;
    c[i] = clamp(Math.round(r), 0, 255);
    c[i + 1] = clamp(Math.round(g), 0, 255);
    c[i + 2] = clamp(Math.round(b), 0, 255);
    c[i + 3] = glyphFor(r, g, b);
  }

  /** Put a given character (a ramp step, 0 densest) in a cell, in a colour. */
  plotGlyph(col: number, row: number, r: number, g: number, b: number, glyph: number) {
    if (col < 0 || row < 0 || col >= this.cols || row >= this.rows) return;
    const i = (row * this.cols + col) * 4;
    const c = this.target;
    // Background specks never cover a body.
    if (c === this.cells && this.bodyCells[i + 3] !== NONE) return;
    c[i] = clamp(Math.round(r), 0, 255);
    c[i + 1] = clamp(Math.round(g), 0, 255);
    c[i + 2] = clamp(Math.round(b), 0, 255);
    c[i + 3] = clamp(glyph, 0, RAMP.length - 2);
  }

  /** Whether a planet, moon or ring covers a cell. */
  onBody(col: number, row: number) {
    if (col < 0 || row < 0 || col >= this.cols || row >= this.rows) return true;
    return this.target === this.cells && this.bodyCells[(row * this.cols + col) * 4 + 3] !== NONE;
  }

  /**
   * Add light to a cell (a glow, a flame, a comet's tail), over whatever the sky already shows
   * there but never over a planet; its character follows from the new colour.
   */
  add(col: number, row: number, r: number, g: number, b: number) {
    if (this.onBody(col, row)) return;
    const i = (row * this.cols + col) * 4;
    const c = this.target;
    const had = c[i + 3] !== NONE;
    const nr = (had ? c[i] : 0) + r;
    const ng = (had ? c[i + 1] : 0) + g;
    const nb = (had ? c[i + 2] : 0) + b;
    c[i] = clamp(Math.round(nr), 0, 255);
    c[i + 1] = clamp(Math.round(ng), 0, 255);
    c[i + 2] = clamp(Math.round(nb), 0, 255);
    c[i + 3] = glyphFor(nr, ng, nb);
  }

  /** Whether a cell already holds something (a planet, say), so background specks stay off it. */
  taken(col: number, row: number) {
    if (col < 0 || row < 0 || col >= this.cols || row >= this.rows) return true;
    return this.cells[(row * this.cols + col) * 4 + 3] !== NONE;
  }

  /** Paint every cell into this.canvas (transparent where empty). */
  paint() {
    const { gl } = this;
    if (!this.prog) this.setup();
    this.buildAtlas();
    const w = Math.round(this.width * this.dpr);
    const h = Math.round(this.height * this.dpr);
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    gl.viewport(0, 0, w, h);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(this.prog);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.cellTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, this.cols, this.rows, 0, gl.RGBA, gl.UNSIGNED_BYTE, this.cells);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.atlasTex);
    if (this.atlasUploaded !== this.atlasKey) {
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this.atlas);
      this.atlasUploaded = this.atlasKey;
    }
    gl.uniform2f(this.u.uCell, this.cw * this.dpr, this.ch * this.dpr);
    gl.uniform2f(this.u.uSlot, this.slotW, this.slotH);
    gl.uniform1f(this.u.uPad, PAD);
    gl.uniform1f(this.u.uH, h);
    gl.uniform2f(this.u.uGrid, this.cols, this.rows);
    gl.uniform1fv(this.u.uBoost, this.boost);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  /** Each ramp character once, in white, at the cell size; the shader tints it with the cell's colour. */
  private buildAtlas() {
    const { cw, ch, dpr } = this;
    const key = `${cw.toFixed(3)}:${ch.toFixed(3)}:${dpr}:${this.fontFamily}`;
    if (key === this.atlasKey) return;
    this.atlasKey = key;
    this.slotW = Math.ceil(cw * dpr) + PAD * 2;
    this.slotH = Math.ceil(ch * dpr) + PAD * 2;
    this.atlas.width = this.slotW * RAMP.length;
    this.atlas.height = this.slotH;
    const a = this.atlas.getContext("2d")!;
    a.clearRect(0, 0, this.atlas.width, this.atlas.height);
    a.font = `600 ${ch * 0.95 * dpr}px ${this.fontFamily}`;
    a.textAlign = "center";
    a.textBaseline = "middle";
    a.fillStyle = "#fff";
    for (let g = 0; g < RAMP.length - 1; g++) a.fillText(RAMP[g], g * this.slotW + PAD + (cw * dpr) / 2, PAD + (ch * dpr) / 2);
    // A character only inks part of its cell; to keep the cell's colour as bright as the old
    // filled tile, draw it brighter by the share it leaves empty (capped, so specks stay specks).
    const data = a.getImageData(0, 0, this.atlas.width, this.atlas.height).data;
    const area = (cw * dpr) * (ch * dpr);
    for (let g = 0; g < RAMP.length - 1; g++) {
      let ink = 0;
      for (let y = 0; y < this.slotH; y++)
        for (let x = 0; x < this.slotW; x++) ink += data[(y * this.atlas.width + g * this.slotW + x) * 4 + 3] / 255;
      this.boost[g] = clamp(area / Math.max(ink, 1e-3), 1, 4);
    }
  }

  private setup() {
    const { gl } = this;
    const vs = `#version 300 es
in vec2 aPos; void main() { gl_Position = vec4(aPos, 0.0, 1.0); }`;
    const fs = `#version 300 es
precision highp float;
uniform sampler2D uCells; uniform sampler2D uAtlas;
uniform vec2 uCell; uniform vec2 uSlot; uniform float uPad; uniform float uH; uniform vec2 uGrid;
uniform float uBoost[10];
out vec4 o;
vec3 tint(vec3 rgb, int g) {
  // Brighter by the character's empty share; past white, scale back to keep the hue.
  vec3 c = rgb * uBoost[g];
  float m = max(c.r, max(c.g, c.b));
  return m > 1.0 ? c / m : c;
}
void main() {
  vec2 p = vec2(gl_FragCoord.x, uH - gl_FragCoord.y);
  vec2 cr = floor(p / uCell);
  if (cr.x >= uGrid.x || cr.y >= uGrid.y) { o = vec4(0.0); return; }
  vec4 cell = texelFetch(uCells, ivec2(cr), 0);
  float g = floor(cell.a * 255.0 + 0.5);
  if (g > 254.0) { o = vec4(0.0); return; }
  vec2 local = floor(p - cr * uCell);
  float ink = texelFetch(uAtlas, ivec2(g * uSlot.x + uPad + local.x, uPad + local.y), 0).a;
  o = vec4(tint(cell.rgb, int(g)) * ink, ink);
}`;
    const sh = (type: number, src: string) => {
      const x = gl.createShader(type)!;
      gl.shaderSource(x, src);
      gl.compileShader(x);
      if (!gl.getShaderParameter(x, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(x) ?? "shader");
      return x;
    };
    const prog = gl.createProgram()!;
    gl.attachShader(prog, sh(gl.VERTEX_SHADER, vs));
    gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(prog);
    gl.useProgram(prog);
    this.prog = prog;
    for (const n of ["uCells", "uAtlas", "uCell", "uSlot", "uPad", "uH", "uGrid", "uBoost"]) this.u[n] = gl.getUniformLocation(prog, n)!;
    const quad = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const a = gl.getAttribLocation(prog, "aPos");
    gl.enableVertexAttribArray(a);
    gl.vertexAttribPointer(a, 2, gl.FLOAT, false, 0, 0);
    const tex = () => {
      const t = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      return t;
    };
    this.cellTex = tex();
    this.atlasTex = tex();
    gl.uniform1i(this.u.uCells, 0);
    gl.uniform1i(this.u.uAtlas, 1);
  }
}
