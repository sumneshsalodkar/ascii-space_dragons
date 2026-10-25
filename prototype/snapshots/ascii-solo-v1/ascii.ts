/**
 * Prototype: the white dragon as converted on asciiart.eu/image-to-ascii (400 characters,
 * inverted, contrast 150%, Normal ramp, no sharpening), drawn as-is on our canvas in ivory,
 * next to the reference photo.
 *
 * URL params: ?view=compare|solo (default compare), ?cols=N (draw at the cell size of an
 * N-column screen; default fits the dragon to the screen height).
 */
import art from "./white-dragon.txt?raw";

const params = new URLSearchParams(location.search);
const VIEW = params.get("view") ?? "compare";
const COLS = params.has("cols") ? Number(params.get("cols")) : null;

// The converter's Normal ramp, darkest to brightest (after inverting, denser = brighter).
const RAMP = " .:-=+*#%@";

/** The art without its empty margins. */
function trim(text: string) {
  let lines = text.replace(/\r/g, "").split("\n");
  while (lines.length && !lines[0].trim()) lines.shift();
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  const lead = Math.min(...lines.filter((l) => l.trim()).map((l) => l.length - l.trimStart().length));
  lines = lines.map((l) => l.slice(lead).trimEnd());
  return { lines, cols: Math.max(...lines.map((l) => l.length)), rows: lines.length };
}
const ART = trim(art);
// The converter's grid before trimming, which spans the whole reference image.
const SRC_LINES = art.replace(/\r/g, "").split("\n").filter((_, i, a) => i < a.length - 1 || a[i]);
const SRC_COLS = 400;
const SRC_ROWS = SRC_LINES.length;

const canvas = document.querySelector("canvas")!;
const ctx = canvas.getContext("2d", { alpha: false })!;
const ref = new Image();
ref.src = "../../white-ref.png";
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

const IVORY: [number, number, number] = [1.0, 0.97, 0.9];
const ivory = (lv: number) => `rgb(${lv * IVORY[0]},${lv * IVORY[1]},${lv * IVORY[2]})`;

/** Draw the full converter grid (so it lines up with the reference) into a box at (x, y). */
function drawArt(x: number, y: number, cw: number, ch: number) {
  // A soft glow behind the dragon, as its light blooms in the reference.
  const gx = x + (SRC_COLS * cw) / 2;
  const gy = y + (SRC_ROWS * ch) / 2;
  const glow = ctx.createRadialGradient(gx, gy, 0, gx, gy, SRC_ROWS * ch * 0.45);
  glow.addColorStop(0, "rgba(240,236,224,0.07)");
  glow.addColorStop(1, "rgba(240,236,224,0)");
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, H);

  ctx.font = `600 ${ch * 0.95}px ${getComputedStyle(canvas).fontFamily}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (let r = 0; r < SRC_ROWS; r++) {
    const line = SRC_LINES[r];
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
  // The reference is 736×1308; the converter's grid spans it exactly, so a cell is
  // (width / 400) wide and (height / rows) tall.
  const ph = H * 0.96;
  const pw = (ph * 736) / 1308;
  const py = H * 0.02;
  let cw = pw / SRC_COLS;
  let ch = ph / SRC_ROWS;
  if (COLS) {
    // The cell size of a COLS-column screen, keeping the converter's cell shape.
    const k = W / COLS / cw;
    cw *= k;
    ch *= k;
  }
  const aw = SRC_COLS * cw;
  const ah = SRC_ROWS * ch;
  if (VIEW === "solo") {
    drawArt((W - aw) / 2, (H - ah) / 2, cw, ch);
  } else {
    const lx = W * 0.25 - pw / 2;
    if (ref.complete) ctx.drawImage(ref, lx, py, pw, ph);
    drawArt(W * 0.75 - aw / 2, py + (ph - ah) / 2, cw, ch);
    ctx.font = "12px ui-monospace, Menlo, monospace";
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    ctx.fillStyle = "#8a8f9c";
    ctx.fillText("reference", lx, py + 12);
    ctx.fillText(`converter output · ${SRC_COLS}×${SRC_ROWS} characters (${ART.cols}×${ART.rows} dragon)${COLS ? ` · ${COLS}-column cell` : ""}`, W * 0.75 - aw / 2, py + 12);
  }
}

ref.onload = draw;
addEventListener("resize", resize);
document.fonts.ready.then(draw);
resize();
