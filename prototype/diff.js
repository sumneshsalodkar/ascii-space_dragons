// Overlap check: our silhouette (window.silhouette) against the reference's dragon, as
// IoU plus a picture (white both, red reference only, blue ours only). Run from the console.
export async function run() {
  const load = (src) => new Promise((r) => { const i = new Image(); i.onload = () => r(i); i.src = src; });
  const [ours, ref] = await Promise.all([load(window.silhouette), load("./white-ref.png")]);
  const W = 552, H = 981, N = W * H;
  const get = (img) => { const c = document.createElement("canvas"); c.width = W; c.height = H; const g = c.getContext("2d"); g.drawImage(img, 0, 0, W, H); return g.getImageData(0, 0, W, H).data; };
  const o = get(ours), rf = get(ref);
  let m = new Uint8Array(N);
  for (let i = 0; i < N; i++) { const r = rf[4 * i], g = rf[4 * i + 1], b = rf[4 * i + 2]; m[i] = (r + g + b) / 3 > 100 && Math.max(r, g, b) - Math.min(r, g, b) < 40 ? 1 : 0; }
  const step = (a, on) => { const b = new Uint8Array(N); for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { let any = false, all = true; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const X = x + dx, Y = y + dy; const q = X < 0 || Y < 0 || X >= W || Y >= H ? 0 : a[Y * W + X]; any ||= !!q; all &&= !!q; } b[y * W + x] = (on ? any : all) ? 1 : 0; } return b; };
  for (let i = 0; i < 3; i++) m = step(m, true);
  for (let i = 0; i < 3; i++) m = step(m, false);
  const lab = new Int32Array(N); let best = 0, bestL = 0, L = 0; const st = [];
  for (let i = 0; i < N; i++) if (m[i] && !lab[i]) { L++; let n = 0; st.push(i); lab[i] = L; while (st.length) { const p = st.pop(); n++; const x = p % W, y = (p / W) | 0; for (const q of [x > 0 ? p - 1 : -1, x < W - 1 ? p + 1 : -1, y > 0 ? p - W : -1, y < H - 1 ? p + W : -1]) if (q >= 0 && m[q] && !lab[q]) { lab[q] = L; st.push(q); } } if (n > best) { best = n; bestL = L; } }
  for (let i = 0; i < N; i++) m[i] = lab[i] === bestL ? 1 : 0;
  const out = new Uint8Array(N); for (let x = 0; x < W; x++) st.push(x, (H - 1) * W + x); for (let y = 0; y < H; y++) st.push(y * W, y * W + W - 1);
  while (st.length) { const p = st.pop(); if (out[p] || m[p]) continue; out[p] = 1; const x = p % W, y = (p / W) | 0; if (x > 0) st.push(p - 1); if (x < W - 1) st.push(p + 1); if (y > 0) st.push(p - W); if (y < H - 1) st.push(p + W); }
  for (let i = 0; i < N; i++) m[i] = out[i] ? 0 : 1;
  let I = 0, U = 0, ro = 0, oo = 0;
  const c = document.createElement("canvas"); c.width = W; c.height = H; const g = c.getContext("2d"); const im = g.createImageData(W, H);
  for (let i = 0; i < N; i++) { const a = o[4 * i] > 128, b = !!m[i]; if (a && b) I++; if (a || b) U++; if (b && !a) ro++; if (a && !b) oo++; const gr = ((rf[4 * i] + rf[4 * i + 1] + rf[4 * i + 2]) / 3) * 0.3;
    im.data[4 * i] = a && b ? 225 : b ? 255 : a ? 40 : gr; im.data[4 * i + 1] = a && b ? 225 : b ? 60 : a ? 140 : gr; im.data[4 * i + 2] = a && b ? 225 : b ? 60 : a ? 255 : gr; im.data[4 * i + 3] = 255; }
  g.putImageData(im, 0, 0);
  document.body.innerHTML = ""; c.style.cssText = "height:100vh;width:auto;display:block;margin:0 auto"; document.body.appendChild(c);
  return { iou: ((100 * I) / U).toFixed(1), refOnly: ro, oursOnly: oo };
}
