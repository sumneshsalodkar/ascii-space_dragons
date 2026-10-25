/**
 * Prototype: the white dragon converted to ASCII in our own code (prototype/convert.ts, the
 * same method as asciiart.eu/image-to-ascii) from the background-removed cut-out, drawn in
 * ivory next to the reference. At 400 characters it is checked against the site's export
 * (white-dragon.txt) and the result shown in the label.
 *
 * URL params: ?view=compare|solo (default compare), ?chars=N (characters across the image,
 * default 400), ?cols=N (draw at the cell size of an N-column screen; default fits the
 * screen height).
 */
import exported from "./white-dragon.txt?raw";
import { convert, DRAGON_SETTINGS, NORMAL_RAMP } from "./convert";

const params = new URLSearchParams(location.search);
const VIEW = params.get("view") ?? "compare";
const CHARS = Number(params.get("chars") ?? 400);
const COLS = params.has("cols") ? Number(params.get("cols")) : null;

// Brightest last, so a character's place in this ramp is its brightness on screen.
const RAMP = [...NORMAL_RAMP].reverse().join("");

let lines: string[] = [];
let rows = 0;
let check = "";

const canvas = document.querySelector("canvas")!;
const ctx = canvas.getContext("2d", { alpha: false })!;
const ref = new Image();
ref.src = "./white-ref.png";
const cutout = new Image();
cutout.src = "./dragon-cutout.png";
let W = 0;
let H = 0;

function resize() {
  const dpr = Math.min(devicePixelRatio || 1, 2);
  W = innerWidth;
  H = innerHeight;
  canvas.width = Math.round(W * dpr);
  canvas.height = Math.round(H * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  draw();
}

/** Convert the cut-out, and at 400 characters compare with the site's export. */
function build() {
  lines = convert(cutout, { width: CHARS, ...DRAGON_SETTINGS });
  rows = lines.length;
  if (CHARS === 400) {
    const site = exported.replace(/\r/g, "").split("\n");
    let diff = 0;
    for (let r = 0; r < rows; r++) {
      const a = lines[r];
      const b = (site[r] ?? "").padEnd(CHARS);
      for (let c = 0; c < CHARS; c++) if (a[c] !== b[c]) diff++;
    }
    check = diff === 0 ? " · identical to the site's export" : ` · ${diff} characters differ from the site's export`;
  }
  draw();
}

const IVORY: [number, number, number] = [1.0, 0.97, 0.9];
const ivory = (lv: number) => `rgb(${lv * IVORY[0]},${lv * IVORY[1]},${lv * IVORY[2]})`;

/** Draw the full converted grid (so it lines up with the reference) with its top left at (x, y). */
function drawArt(x: number, y: number, cw: number, ch: number) {
  // A soft glow behind the dragon, as its light blooms in the reference.
  const gx = x + (CHARS * cw) / 2;
  const gy = y + (rows * ch) / 2;
  const glow = ctx.createRadialGradient(gx, gy, 0, gx, gy, rows * ch * 0.45);
  glow.addColorStop(0, "rgba(240,236,224,0.07)");
  glow.addColorStop(1, "rgba(240,236,224,0)");
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, H);

  ctx.font = `600 ${ch * 0.95}px ${getComputedStyle(canvas).fontFamily}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (let r = 0; r < rows; r++) {
    const line = lines[r];
    for (let c = 0; c < line.length; c++) {
      const g = line[c];
      if (g === " ") continue;
      const k = Math.max(0, RAMP.indexOf(g));
      ctx.fillStyle = ivory(95 + (160 * k) / (RAMP.length - 1));
      ctx.fillText(g, x + (c + 0.5) * cw, y + (r + 0.5) * ch);
    }
  }
}

function draw() {
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, W, H);
  if (!rows) return;
  // The converted grid spans the whole image, so a cell is (image width / CHARS) wide
  // and (image height / rows) tall at the reference's on-screen size.
  const ph = H * 0.96;
  const pw = (ph * 736) / 1308;
  const py = H * 0.02;
  let cw = pw / CHARS;
  let ch = ph / rows;
  if (COLS) {
    // The cell size of a COLS-column screen, keeping the converter's cell shape.
    const k = W / COLS / cw;
    cw *= k;
    ch *= k;
  }
  const aw = CHARS * cw;
  const ah = rows * ch;
  if (VIEW === "solo") {
    drawArt((W - aw) / 2, (H - ah) / 2, cw, ch);
    return;
  }
  const lx = W * 0.25 - pw / 2;
  if (ref.complete) ctx.drawImage(ref, lx, py, pw, ph);
  drawArt(W * 0.75 - aw / 2, py + (ph - ah) / 2, cw, ch);
  ctx.font = "12px ui-monospace, Menlo, monospace";
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = "#8a8f9c";
  ctx.fillText("reference", lx, py + 12);
  ctx.fillText(`converted in code · ${CHARS}×${rows} characters${check}${COLS ? ` · ${COLS}-column cell` : ""}`, W * 0.75 - aw / 2, py + 12);
}

ref.onload = draw;
cutout.decode().then(build);
addEventListener("resize", resize);
document.fonts.ready.then(draw);
resize();
