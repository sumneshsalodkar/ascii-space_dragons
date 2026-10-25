/**
 * Prototype: the white dragon at the size it would have in the real scene, on a 280-column
 * screen grid, converted in code (convert.ts) at exactly the character count that size needs.
 *
 * URL params: ?size=0.33 (fraction of the screen width), ?measure=span|length (what that
 * fraction measures: wingtip to wingtip, the default, or snout to tail), ?cols=280.
 */
import { convert, DRAGON_SETTINGS, NORMAL_RAMP } from "./convert";

const params = new URLSearchParams(location.search);
const SIZE = Number(params.get("size") ?? 1 / 3);
const MEASURE = params.get("measure") ?? "span";
const COLS = Number(params.get("cols") ?? 280);
const RAMP = [...NORMAL_RAMP].reverse().join("");

const canvas = document.querySelector("canvas")!;
const ctx = canvas.getContext("2d", { alpha: false })!;
const cutout = new Image();
cutout.src = "./dragon-cutout.png";
let W = 0;
let H = 0;

/** The dragon's bounds in the cut-out, as fractions of its width and height. */
let box = { x0: 0, x1: 1, y0: 0, y1: 1 };
function measureBox() {
  const c = document.createElement("canvas");
  c.width = cutout.width;
  c.height = cutout.height;
  const g = c.getContext("2d", { willReadFrequently: true })!;
  g.drawImage(cutout, 0, 0);
  const d = g.getImageData(0, 0, c.width, c.height).data;
  let x0 = c.width, x1 = 0, y0 = c.height, y1 = 0;
  for (let y = 0; y < c.height; y++)
    for (let x = 0; x < c.width; x++)
      if (d[(y * c.width + x) * 4 + 3] >= 16) {
        x0 = Math.min(x0, x);
        x1 = Math.max(x1, x + 1);
        y0 = Math.min(y0, y);
        y1 = Math.max(y1, y + 1);
      }
  box = { x0: x0 / c.width, x1: x1 / c.width, y0: y0 / c.height, y1: y1 / c.height };
}

const IVORY: [number, number, number] = [1.0, 0.97, 0.9];
const ivory = (lv: number) => `rgb(${lv * IVORY[0]},${lv * IVORY[1]},${lv * IVORY[2]})`;

function draw() {
  const dpr = Math.min(devicePixelRatio || 1, 2);
  W = innerWidth;
  H = innerHeight;
  canvas.width = Math.round(W * dpr);
  canvas.height = Math.round(H * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, W, H);
  if (!cutout.complete || !cutout.width) return;

  // Screen cells: COLS across; tall like the converter's (it samples 0.55 rows per column
  // of image), so the picture keeps its proportions.
  const cw = W / COLS;
  const ch = cw / 0.55;
  // How wide the whole cut-out must be on screen for the dragon to have the asked size.
  const aspect = cutout.width / cutout.height;
  const target = W * SIZE;
  const imgW = MEASURE === "length" ? target / (box.x1 - box.x0) : (target / (box.y1 - box.y0)) * aspect;
  const chars = Math.max(10, Math.round(imgW / cw));
  const lines = convert(cutout, { width: chars, ...DRAGON_SETTINGS });
  const rows = lines.length;

  // Centre the dragon itself (not the cut-out's empty margins), snapped to the grid.
  const dc = ((box.x0 + box.x1) / 2) * chars;
  const dr = ((box.y0 + box.y1) / 2) * rows;
  const c0 = Math.round(COLS / 2 - dc);
  const r0 = Math.round(H / ch / 2 - dr);

  const gx = W / 2;
  const gy = H / 2;
  const glow = ctx.createRadialGradient(gx, gy, 0, gx, gy, target * 0.7);
  glow.addColorStop(0, "rgba(240,236,224,0.06)");
  glow.addColorStop(1, "rgba(240,236,224,0)");
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, H);

  ctx.font = `600 ${ch * 0.95}px ${getComputedStyle(canvas).fontFamily}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  let used = 0;
  let minC = Infinity, maxC = -Infinity, minR = Infinity, maxR = -Infinity;
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < chars; c++) {
      const g = lines[r][c];
      if (g === " ") continue;
      used++;
      minC = Math.min(minC, c);
      maxC = Math.max(maxC, c);
      minR = Math.min(minR, r);
      maxR = Math.max(maxR, r);
      ctx.fillStyle = ivory(95 + (160 * Math.max(0, RAMP.indexOf(g))) / (RAMP.length - 1));
      ctx.fillText(g, (c0 + c + 0.5) * cw, (r0 + r + 0.5) * ch);
    }

  ctx.font = "12px ui-monospace, Menlo, monospace";
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = "#8a8f9c";
  const what = MEASURE === "length" ? "snout to tail" : "wingtip to wingtip";
  ctx.fillText(
    `${Math.round(SIZE * 100)}% of screen width, ${what} · ${COLS}-column screen · dragon ${maxC - minC + 1} characters across × ${maxR - minR + 1} rows · ${used.toLocaleString()} characters`,
    16,
    22,
  );
}

cutout.decode().then(() => {
  measureBox();
  draw();
});
addEventListener("resize", draw);
document.fonts.ready.then(draw);
