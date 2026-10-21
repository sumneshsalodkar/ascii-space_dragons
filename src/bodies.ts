/**
 * Rasterises the planets, the Moon and Saturn's rings into ASCII cells, the
 * same way the sharks are drawn: fully covered cells become a shaded block
 * with a glyph, partly covered cells a light edge glyph.
 *
 * Each sample is an orthographic ray from the viewer. It hits the sphere, the
 * ring plane, or neither. Sphere points take a soft key light with limb
 * darkening, so every disc reads in full, and planets with air get a
 * glowing rim. Saturn's rings pass in front of and behind the planet.
 */
import { clamp, hash3 } from "./math";
import { COS_E, SIN_E, type Asteroid, type Body, type BodyName, type SolarSystem } from "./solar";
import { RING_RGB, ringDensity, surface } from "./surfaces";

const SKIN_RAMP = ":;t%SX8#@";
const EDGE_HEAVY = ":;";
const EDGE_LIGHT = ".',`";
const RING_GLYPHS = "=-~";
const SUBSAMPLES = [0.25, 0.3, 0.75, 0.3, 0.25, 0.72, 0.75, 0.72];
/** Overall brightness, kept below full so planets sit behind text in dark mode. */
const GAIN = 0.92;

/** Atmosphere tint for the rim of bodies that have air. */
const ATMOSPHERE: Partial<Record<BodyName, [number, number, number]>> = {
  earth: [120, 172, 255],
  venus: [244, 224, 176],
  uranus: [176, 232, 242],
  neptune: [118, 156, 255],
};

const FLAG_BLOCK = 1;
const FLAG_GLYPH = 2;

type V3 = [number, number, number];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

// The viewer's frame in camera coordinates.
const RIGHT: V3 = [1, 0, 0];
const UP: V3 = [0, SIN_E, COS_E];
const TO_VIEWER: V3 = [0, -COS_E, SIN_E];

const enum Hit {
  None,
  Sphere,
  Ring,
}

export class BodyLayer {
  flag = new Uint8Array(0);
  private fill = new Int32Array(0);
  private ink = new Int32Array(0);
  private glyph = new Uint16Array(0);
  private cols = 0;
  private rows = 0;
  private cw = 12;
  private ch = 18;

  // Scratch from sample(), to avoid allocating per sample.
  private n: V3 = [0, 0, 1];
  private q: V3 = [0, 0, 0];
  private ringQ: V3 = [0, 0, 0];

  resize(cols: number, rows: number, cw: number, ch: number) {
    this.cols = cols;
    this.rows = rows;
    this.cw = cw;
    this.ch = ch;
    const n = cols * rows;
    this.flag = new Uint8Array(n);
    this.fill = new Int32Array(n);
    this.ink = new Int32Array(n);
    this.glyph = new Uint16Array(n);
  }

  rasterize(solar: SolarSystem, days: number) {
    this.flag.fill(0);
    const order = solar.bodies.filter((b) => b.visible).sort((a, b) => b.depth - a.depth);
    for (const b of order) this.rasterizeBody(b, days);
  }

  /** Classify one screen point (px offset from the centre, y down) against body b. */
  private sample(b: Body, px: number, py: number): Hit {
    const u = px / b.r;
    const w = -py / b.r;
    const p0: V3 = [u * RIGHT[0], w * UP[1], w * UP[2]];
    const d2 = u * u + w * w;
    const onSphere = d2 < 1;
    const k = onSphere ? Math.sqrt(1 - d2) : 0;
    if (b.name === "saturn") {
      const denom = dot(TO_VIEWER, b.pole);
      if (Math.abs(denom) > 1e-4) {
        const t = -dot(p0, b.pole) / denom;
        const q = this.q;
        q[0] = p0[0] + t * TO_VIEWER[0];
        q[1] = p0[1] + t * TO_VIEWER[1];
        q[2] = p0[2] + t * TO_VIEWER[2];
        // A ring point hides the planet only when it is nearer than the planet's front surface.
        if (ringDensity(Math.hypot(q[0], q[1], q[2])) > 0 && (!onSphere || t > k)) return Hit.Ring;
      }
    }
    if (!onSphere) return Hit.None;
    const n = this.n;
    n[0] = p0[0] + k * TO_VIEWER[0];
    n[1] = p0[1] + k * TO_VIEWER[1];
    n[2] = p0[2] + k * TO_VIEWER[2];
    return Hit.Sphere;
  }

  /** Put the sphere point under (px, py) in this.n, ignoring the rings. */
  private sphereAt(b: Body, px: number, py: number) {
    const u = px / b.r;
    const w = -py / b.r;
    const d2 = u * u + w * w;
    if (d2 >= 1) return false;
    const k = Math.sqrt(1 - d2);
    this.n[0] = u;
    this.n[1] = w * UP[1] - k * COS_E;
    this.n[2] = w * UP[2] + k * SIN_E;
    return true;
  }

  private rasterizeBody(b: Body, days: number) {
    const { cw, ch, cols, rows } = this;
    const reach = b.r * (b.name === "saturn" ? 2.3 : 1.02);
    const c0 = Math.max(0, Math.floor((b.x - reach) / cw));
    const c1 = Math.min(cols - 1, Math.floor((b.x + reach) / cw));
    const r0 = Math.max(0, Math.floor((b.y - reach) / ch));
    const r1 = Math.min(rows - 1, Math.floor((b.y + reach) / ch));

    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const x = c * cw - b.x;
        const y = r * ch - b.y;
        let hits = 0;
        let ringHit = false;
        for (let k = 0; k < SUBSAMPLES.length; k += 2) {
          const h = this.sample(b, x + SUBSAMPLES[k] * cw, y + SUBSAMPLES[k + 1] * ch);
          if (h !== Hit.None) hits++;
          if (h === Hit.Ring && !ringHit) {
            ringHit = true;
            this.ringQ[0] = this.q[0];
            this.ringQ[1] = this.q[1];
            this.ringQ[2] = this.q[2];
          }
        }
        const center = this.sample(b, x + cw / 2, y + ch / 2);
        if (center !== Hit.None) hits++;
        if (hits === 0) continue;
        const coverage = hits / 5;
        const i = r * cols + c;

        if (center === Hit.Ring) {
          if (this.ringCell(b, i, c, r, coverage, this.q)) continue;
          // Too faint to show (a gap): draw whatever lies behind it.
          const px = x + cw / 2;
          const py = y + ch / 2;
          if (Math.hypot(px, py) >= b.r || !this.sphereAt(b, px, py)) continue;
        } else if (center === Hit.None && ringHit) {
          // Rings thinner than a cell still show as a faint line.
          this.ringCell(b, i, c, r, coverage, this.ringQ);
          continue;
        }
        if (center === Hit.None && !ringHit) {
          // Silhouette edge: light the rim point nearest the cell centre.
          const px = x + cw / 2;
          const py = y + ch / 2;
          const len = Math.hypot(px, py) || 1;
          if (this.sample(b, (px / len) * b.r * 0.98, (py / len) * b.r * 0.98) !== Hit.Sphere) continue;
        }
        let [cr, cg, cb] = this.shade(b, days);
        const air = ATMOSPHERE[b.name];
        if (center !== Hit.None && coverage >= 0.6) {
          // Air thickens toward the limb.
          const facing = dot(this.n, TO_VIEWER);
          if (air && facing < 0.45) {
            const a = 0.45 * (1 - facing / 0.45);
            cr += (air[0] * GAIN - cr) * a;
            cg += (air[1] * GAIN - cg) * a;
            cb += (air[2] * GAIN - cb) * a;
          }
          this.flag[i] = FLAG_BLOCK;
          this.fill[i] = pack(cr, cg, cb);
          const lum = (0.3 * cr + 0.59 * cg + 0.11 * cb) / 255;
          const jitter = Math.floor(hash3(c, r, 5) * 3) - 1;
          this.glyph[i] = SKIN_RAMP.charCodeAt(clamp(Math.floor((1 - lum * 1.25) * 8.99) + jitter, 0, SKIN_RAMP.length - 1));
          // Glyphs a shade darker than the block, so the texture shows without turning to noise.
          this.ink[i] = pack(cr * 0.62, cg * 0.62, cb * 0.62);
        } else {
          this.flag[i] = FLAG_GLYPH;
          const set = coverage >= 0.5 ? EDGE_HEAVY : EDGE_LIGHT;
          this.glyph[i] = set.charCodeAt(Math.floor(hash3(c, r, 3) * set.length));
          const k = 0.55 + 0.45 * coverage;
          // The rim of a planet with air glows in its atmosphere's colour.
          const [er, eg, eb] = air ? [air[0] * GAIN * 0.85, air[1] * GAIN * 0.85, air[2] * GAIN * 0.85] : [cr, cg, cb];
          this.ink[i] = pack(er * k, eg * k, eb * k);
        }
      }
    }
  }

  /** Colour at the last sphere sample (this.n), under the key light. */
  private shade(b: Body, days: number): [number, number, number] {
    const n = this.n;
    const L = b.light;
    const diffuse = Math.max(0, dot(n, L));
    // A soft fill keeps the far side of the disc readable; limb darkening rounds it.
    const facing = Math.max(0, dot(n, TO_VIEWER));
    const light = (0.4 + 0.6 * Math.pow(diffuse, 0.9)) * (0.68 + 0.32 * Math.sqrt(facing));

    // Into the body's own frame: z on the spin axis, x anchored to the equinox, turned by the spin.
    const p = b.pole;
    const rd = dot(b.ref, p);
    let e1: V3 = [b.ref[0] - rd * p[0], b.ref[1] - rd * p[1], b.ref[2] - rd * p[2]];
    const el = Math.hypot(e1[0], e1[1], e1[2]) || 1;
    e1 = [e1[0] / el, e1[1] / el, e1[2] / el];
    const e2: V3 = [p[1] * e1[2] - p[2] * e1[1], p[2] * e1[0] - p[0] * e1[2], p[0] * e1[1] - p[1] * e1[0]];
    const bx = dot(n, e1);
    const by = dot(n, e2);
    const bz = dot(n, p);
    const cs = Math.cos(b.spin);
    const sn = Math.sin(b.spin);
    const s = surface(b.name, bx * cs + by * sn, -bx * sn + by * cs, bz, days);
    const g = light * GAIN;
    return [s.rgb[0] * g, s.rgb[1] * g, s.rgb[2] * g];
  }

  /** Draw one ring cell; false when the ring there is too faint to show. */
  private ringCell(b: Body, i: number, c: number, r: number, coverage: number, q: V3) {
    const rho = Math.hypot(q[0], q[1], q[2]);
    // The rings catch the key light by its angle to the ring plane.
    const lit = 0.45 + 0.55 * clamp(Math.abs(dot(b.light, b.pole)) * 2, 0, 1);
    const bright = ringDensity(rho) * lit * GAIN;
    const key = hash3(Math.round(rho * 60), 1, 2);
    if (coverage >= 0.6 && bright > 0.3) {
      this.flag[i] = FLAG_BLOCK;
      this.fill[i] = pack(RING_RGB[0] * bright * 0.8, RING_RGB[1] * bright * 0.8, RING_RGB[2] * bright * 0.8);
      this.glyph[i] = RING_GLYPHS.charCodeAt(Math.floor(key * RING_GLYPHS.length));
      this.ink[i] = pack(RING_RGB[0] * bright * 0.45, RING_RGB[1] * bright * 0.45, RING_RGB[2] * bright * 0.45);
      return true;
    }
    if (bright > 0.02) {
      this.flag[i] = FLAG_GLYPH;
      this.glyph[i] = (bright > 0.2 ? "-:" : ".'").charCodeAt(Math.floor(hash3(c, r, 9) * 2));
      const k = Math.min(1, bright * 1.6);
      this.ink[i] = pack(RING_RGB[0] * k, RING_RGB[1] * k, RING_RGB[2] * k);
      return true;
    }
    return false;
  }

  /** Draw the asteroid belt as dim specks, behind the bodies and anything in skip(). */
  drawBelt(ctx: CanvasRenderingContext2D, solar: SolarSystem, skip: (i: number) => boolean) {
    const { cw, ch, cols, rows } = this;
    const shown = new Set<number>();
    for (const a of solar.belt) {
      const p = solar.asteroidScreen(a);
      const c = Math.floor(p.sx / cw);
      const r = Math.floor(p.sy / ch);
      if (c < 0 || r < 0 || c >= cols || r >= rows) continue;
      const i = r * cols + c;
      if (shown.has(i) || this.flag[i] || skip(i)) continue;
      shown.add(i);
      const v = 95 + a.size * 130;
      ctx.fillStyle = `rgb(${Math.round(v)},${Math.round(v * 0.94)},${Math.round(v * 0.86)})`;
      ctx.fillText(asteroidGlyph(a), c * cw + cw / 2, r * ch + ch / 2 + 1);
    }
  }

  draw(ctx: CanvasRenderingContext2D, skip: (i: number) => boolean) {
    const { cols, cw, ch, flag } = this;
    for (let i = 0; i < flag.length; i++) {
      const f = flag[i];
      if (!f || skip(i)) continue;
      const x = (i % cols) * cw;
      const y = ((i / cols) | 0) * ch;
      if (f === FLAG_BLOCK) {
        ctx.fillStyle = unpack(this.fill[i]);
        ctx.fillRect(x + 1, y + 1, cw - 1, ch - 1);
      }
      ctx.fillStyle = unpack(this.ink[i]);
      ctx.fillText(String.fromCharCode(this.glyph[i]), x + cw / 2, y + ch / 2 + 1);
    }
  }
}

function asteroidGlyph(a: Asteroid) {
  if (a.size > 0.9) return "o";
  if (a.size > 0.5) return "·";
  return a.size > 0.15 ? "." : ",";
}

function pack(r: number, g: number, b: number) {
  return (clamp(Math.round(r), 0, 255) << 16) | (clamp(Math.round(g), 0, 255) << 8) | clamp(Math.round(b), 0, 255);
}

function unpack(v: number) {
  return `rgb(${(v >> 16) & 255},${(v >> 8) & 255},${v & 255})`;
}
