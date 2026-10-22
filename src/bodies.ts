/**
 * Rasterises the planets, moons and Saturn's rings into ASCII cells, the same
 * way the sharks are drawn: fully covered cells become a shaded block with a
 * glyph, partly covered cells a single edge glyph.
 *
 * Each sample is an orthographic ray from the viewer. Sphere points take a
 * soft key light with limb darkening, so every disc reads in full. Rings are a
 * translucent sheet composited over whatever lies behind them, with density
 * clumps that wind up as they orbit (inner material faster, as in Kepler).
 * Shading and ring compositing follow cosmos.js by Matthew Saunders (MIT);
 * directional edge glyphs and the warm/cool rim follow ASCII Forge (MIT).
 */
import { clamp, hash3, noise3 } from "./math";
import { COS_E, SIN_E, type Asteroid, type Body, type BodyName, type SolarSystem } from "./solar";
import { RING_RGB, ringDensity, surface } from "./surfaces";

/** Candidate glyphs; sorted at runtime by how much ink each one actually puts down in the font. */
const RAMP_CANDIDATES = " .:-=+*#%@";
/**
 * Soft edge glyphs for partly covered rim cells, as ascii-sharks draws its
 * silhouettes: directional strokes around a circle step through only four
 * angles, so a disc reads faceted and the strokes flicker as it turns.
 */
const EDGE_HEAVY = ":;";
const EDGE_LIGHT = ".',`";
const SUBSAMPLES = [0.25, 0.3, 0.75, 0.3, 0.25, 0.72, 0.75, 0.72];
/**
 * Bodies smaller than this many rows in radius (moons, and every potato) get a
 * drawn outline: each rim cell takes the glyph whose shape best matches how the
 * body covers it, the way phoon and classic ASCII moons trace a disc with
 * ( ) _ / \, instead of soft dots, which leave a small body reading as a blob.
 */
const SMALL_ROWS = 4;
/** Six samples per cell (two across, three down: TL, TR, ML, MR, BL, BR), for outline matching. */
const SHAPE_SAMPLES = [0.25, 0.17, 0.75, 0.17, 0.25, 0.5, 0.75, 0.5, 0.25, 0.83, 0.75, 0.83];
/**
 * Outline glyphs, each with the coverage pattern it stands for at the six
 * samples: a cell whose right side is inside the body is on its left edge and
 * takes "(", one covered along the bottom is on its top edge and takes "_", and
 * so on round the rim. The nearest pattern wins (a small version of Alex
 * Harri's shape vectors).
 */
const OUTLINE: [string, number[]][] = [
  ["(", [0.3, 1, 0, 1, 0.3, 1]],
  [")", [1, 0.3, 1, 0, 1, 0.3]],
  ["_", [0, 0, 0, 0, 1, 1]],
  ["-", [0, 0, 1, 1, 1, 1]],
  ["-", [1, 1, 1, 1, 0, 0]],
  ["'", [1, 1, 0, 0, 0, 0]],
  ["/", [0, 0, 0, 1, 1, 1]],
  ["/", [1, 1, 1, 0, 0, 0]],
  ["\\", [0, 0, 1, 0, 1, 1]],
  ["\\", [1, 1, 0, 1, 0, 0]],
  [".", [0, 0, 0, 0, 1, 0]],
  [".", [0, 0, 0, 0, 0, 1]],
  ["'", [1, 0, 0, 0, 0, 0]],
  ["'", [0, 1, 0, 0, 0, 0]],
];
/**
 * Hand-placed craters on small bodies: a direction in the body's own frame and
 * an angular radius (rad). Procedural craters at a moon's size are smaller than
 * a cell and average away; a few authored ones, a cell or two across, read.
 */
const STAMPS: Partial<Record<BodyName, [number, number, number, number][]>> = {
  // Tycho, Copernicus, Plato and one on the far side.
  moon: [
    [0.716, -0.139, -0.682, 0.2],
    [0.925, -0.337, 0.174, 0.17],
    [0.622, -0.098, 0.777, 0.15],
    [-0.6, 0.6, 0.5, 0.22],
  ],
  // Stickney, a third of Phobos across.
  phobos: [[0.8, 0.6, 0, 0.45]],
  deimos: [[-0.6, 0.5, 0.62, 0.3]],
  callisto: [
    [0.5, -0.7, 0.5, 0.3],
    [-0.4, 0.3, -0.85, 0.2],
  ],
  ganymede: [[-0.7, 0.3, -0.65, 0.26]],
  // Occator, home of Ceres's bright salt spots, and Kerwan.
  ceres: [
    [0.6, 0.75, 0.3, 0.2],
    [-0.5, -0.6, -0.1, 0.26],
  ],
  // Rheasilvia, nearly as wide as Vesta, at the south pole.
  vesta: [[0, 0, -1, 0.55]],
};
/** Overall brightness, kept below full so planets sit behind text in dark mode. */
const GAIN = 0.92;
/** Light on the side turned away from the key light. */
const AMBIENT = 0.3;
/**
 * Small captured moons are lumpy triaxial ellipsoids (semi-axes as fractions of
 * the longest, roughly their measured shapes), tumbling in 3D, rather than
 * circles with a wobbly outline: the outline then stays a consistent potato as
 * it turns, and the light falls across the real shape.
 */
const POTATO: Partial<Record<BodyName, { axes: [number, number, number]; lumps: number; seed: number }>> = {
  phobos: { axes: [1, 0.81, 0.67], lumps: 0.09, seed: 3 },
  deimos: { axes: [1, 0.8, 0.73], lumps: 0.05, seed: 4 },
  // Vesta: squat, flattened at the south pole by the Rheasilvia impact.
  vesta: { axes: [1, 0.94, 0.78], lumps: 0.07, seed: 5 },
};

/** Atmosphere tint for the rim of bodies that have air. */
const ATMOSPHERE: Partial<Record<BodyName, [number, number, number]>> = {
  earth: [120, 172, 255],
  venus: [244, 224, 176],
  uranus: [176, 232, 242],
  neptune: [118, 156, 255],
  titan: [230, 170, 90],
};

/** Colour of each planet's faint halo. */
const HALO: Partial<Record<BodyName, [number, number, number]>> = {
  mercury: [150, 140, 130],
  venus: [240, 220, 170],
  earth: [110, 160, 255],
  mars: [210, 110, 70],
  jupiter: [220, 190, 150],
  saturn: [228, 206, 150],
  uranus: [170, 225, 235],
  neptune: [100, 140, 240],
};

const FLAG_BLOCK = 1;
const FLAG_GLYPH = 2;

type V3 = [number, number, number];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

// The viewer's frame in camera coordinates.
const RIGHT: V3 = [1, 0, 0];
const UP: V3 = [0, SIN_E, COS_E];
const TO_VIEWER: V3 = [0, -COS_E, SIN_E];

/** What one ray found. */
interface Sample {
  /** Hits the body's surface; its normal is in n. */
  sphere: boolean;
  /** Translucent ring coverage in front of anything else, 0–1. */
  ring: number;
  /** Ring brightness at that point (lit, shadowed), 0–1. */
  ringLight: number;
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
  /** Glyphs ordered from least to most ink. */
  private ramp = RAMP_CANDIDATES;
  private time = 0;

  // Scratch, to avoid allocating per sample.
  private n: V3 = [0, 0, 1];
  private s: Sample = { sphere: false, ring: 0, ringLight: 0 };
  private e1: V3 = [1, 0, 0];
  private e2: V3 = [0, 1, 0];
  private q: V3 = [0, 0, 0];
  /** Surface direction in the body's own frame at the last potato hit. */
  private bodyDir: V3 = [1, 0, 0];
  /** Surface direction in the body's own frame at the last shaded point, any body. */
  private dir: V3 = [1, 0, 0];
  /** The key light in the current body's own frame. */
  private lightBody: V3 = [1, 0, 0];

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

  /**
   * Order the ramp by measured ink coverage in the font that will draw it, so
   * shading steps are evenly dark rather than mottled (an "i" can read lighter
   * than a "=" in one face and darker in another).
   */
  measureRamp(font: string) {
    const size = 32;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const g = canvas.getContext("2d", { willReadFrequently: true });
    if (!g) return;
    g.font = `600 ${size * 0.8}px ${font}`;
    g.textAlign = "center";
    g.textBaseline = "middle";
    const ink = (ch: string) => {
      g.clearRect(0, 0, size, size);
      g.fillStyle = "#fff";
      g.fillText(ch, size / 2, size / 2);
      const data = g.getImageData(0, 0, size, size).data;
      let sum = 0;
      for (let i = 3; i < data.length; i += 4) sum += data[i];
      return sum;
    };
    this.ramp = [...RAMP_CANDIDATES]
      .map((ch) => ({ ch, ink: ink(ch) }))
      .sort((a, b) => a.ink - b.ink)
      .map((e) => e.ch)
      .join("");
  }

  rasterize(solar: SolarSystem, t: number) {
    this.time = t;
    this.flag.fill(0);
    const order = solar.bodies.filter((b) => b.visible).sort((a, b) => b.depth - a.depth);
    for (const b of order) this.rasterizeBody(b);
  }

  /** The silhouette radius in body radii toward a screen direction, for rim lookups: 1, or a little in for potatoes. */
  private silhouette(b: Body, _px: number, _py: number) {
    return POTATO[b.name] ? 0.8 : 1;
  }

  /** Camera-frame vector into the body's turning frame (z on the spin axis). */
  private toBody(b: Body, x: number, y: number, z: number, out: V3) {
    const { e1, e2 } = this;
    const p = b.pole;
    const bx = x * e1[0] + y * e1[1] + z * e1[2];
    const by = x * e2[0] + y * e2[1] + z * e2[2];
    const cs = Math.cos(b.spin);
    const sn = Math.sin(b.spin);
    out[0] = bx * cs + by * sn;
    out[1] = -bx * sn + by * cs;
    out[2] = x * p[0] + y * p[1] + z * p[2];
  }

  /** The body's turning frame back to the camera frame. */
  private fromBody(b: Body, x: number, y: number, z: number, out: V3) {
    const { e1, e2 } = this;
    const p = b.pole;
    const cs = Math.cos(b.spin);
    const sn = Math.sin(b.spin);
    const bx = x * cs - y * sn;
    const by = x * sn + y * cs;
    out[0] = bx * e1[0] + by * e2[0] + z * p[0];
    out[1] = bx * e1[1] + by * e2[1] + z * p[1];
    out[2] = bx * e1[2] + by * e2[2] + z * p[2];
  }

  /** Implicit potato: negative inside. q is in the body's turning frame, in body radii. */
  private potato(b: Body, q: V3) {
    const shape = POTATO[b.name]!;
    const [A, B, C] = shape.axes;
    const len = Math.hypot(q[0], q[1], q[2]) || 1;
    const lump = 1 + shape.lumps * (noise3((q[0] / len) * 1.6 + 5, (q[1] / len) * 1.6, (q[2] / len) * 1.6, shape.seed) * 2 - 1);
    return Math.hypot(q[0] / A, q[1] / B, q[2] / C) - lump;
  }

  /**
   * Ray-cast a potato from the viewer: march in from the front, then bisect to
   * the surface. Sets this.n (camera frame) and this.bodyDir (surface direction
   * in the body's frame, for its texture).
   */
  private samplePotato(b: Body, px: number, py: number) {
    const u = px / b.r;
    const w = -py / b.r;
    if (u * u + w * w > 1.2 * 1.2) return false;
    const q = this.q;
    const at = (t: number) => {
      this.toBody(b, u * RIGHT[0] + t * TO_VIEWER[0], w * UP[1] + t * TO_VIEWER[1], w * UP[2] + t * TO_VIEWER[2], q);
      return this.potato(b, q) < 0;
    };
    let outside = 1.25;
    let inside = NaN;
    for (let t = 1.25; t >= -1.25; t -= 0.18) {
      if (at(t)) {
        inside = t;
        break;
      }
      outside = t;
    }
    if (Number.isNaN(inside)) return false;
    for (let k = 0; k < 6; k++) {
      const mid = (outside + inside) / 2;
      if (at(mid)) inside = mid;
      else outside = mid;
    }
    at(inside);
    const [A, B, C] = POTATO[b.name]!.axes;
    const len = Math.hypot(q[0], q[1], q[2]) || 1;
    this.bodyDir[0] = q[0] / len;
    this.bodyDir[1] = q[1] / len;
    this.bodyDir[2] = q[2] / len;
    // The ellipsoid's gradient is the surface normal (the small lumps are left out of it).
    this.fromBody(b, q[0] / (A * A), q[1] / (B * B), q[2] / (C * C), this.n);
    const nl = Math.hypot(this.n[0], this.n[1], this.n[2]) || 1;
    this.n[0] /= nl;
    this.n[1] /= nl;
    this.n[2] /= nl;
    return true;
  }

  /** Cast one ray at screen offset (px, py) from the centre, y down. Fills this.s and this.n. */
  private sample(b: Body, px: number, py: number): Sample {
    const s = this.s;
    s.sphere = false;
    s.ring = 0;
    if (POTATO[b.name]) {
      s.sphere = this.samplePotato(b, px, py);
      return s;
    }
    const u = px / b.r;
    const w = -py / b.r;
    const d2 = u * u + w * w;
    let k = -1e9;
    if (d2 < 1) {
      k = Math.sqrt(1 - d2);
      s.sphere = true;
      const n = this.n;
      n[0] = u * RIGHT[0];
      n[1] = w * UP[1] + k * TO_VIEWER[1];
      n[2] = w * UP[2] + k * TO_VIEWER[2];
    }
    if (b.name === "saturn") this.sampleRing(b, px / b.r, -py / b.r, k);
    return s;
  }

  /** Ring sheet under the ray at screen offset (u, w) in planet radii; visible only in front of the surface at depth k. */
  private sampleRing(b: Body, u: number, w: number, k: number) {
    const p = b.pole;
    const denom = dot(TO_VIEWER, p);
    if (Math.abs(denom) < 0.04) return;
    const p0y = w * UP[1];
    const p0z = w * UP[2];
    const t = -(u * p[0] + p0y * p[1] + p0z * p[2]) / denom;
    if (t < k) return;
    const qx = u;
    const qy = p0y + t * TO_VIEWER[1];
    const qz = p0z + t * TO_VIEWER[2];
    const rho = Math.hypot(qx, qy, qz);
    const density = ringDensity(rho);
    if (density <= 0) return;
    // Density clumps around the ring, sheared by orbital speed (∝ rho^-1.5) so they wind up over time.
    const { e1, e2 } = this;
    const phi = Math.atan2(qx * e2[0] + qy * e2[1] + qz * e2[2], qx * e1[0] + qy * e1[1] + qz * e1[2]);
    const swirl = phi - this.time * 0.05 * Math.pow(rho, -1.5);
    const clumps = 0.72 + 0.28 * (0.62 * Math.sin(swirl * 2 + 0.4) + 0.38 * Math.sin(swirl * 5 - 1.1));
    // Seen closer to edge-on, light passes through more ring, so it looks denser.
    const s = this.s;
    s.ring = clamp(density * clumps * (0.6 + 0.4 * (1 - Math.abs(denom))), 0, 1);
    // The planet's own shadow falls across the rings behind it.
    const L = b.light;
    const along = qx * L[0] + qy * L[1] + qz * L[2];
    const off = Math.hypot(qx - along * L[0], qy - along * L[1], qz - along * L[2]);
    s.ringLight = along < 0 && off < 1 ? 0.38 : 0.88;
    // The far half of the ring, beyond the planet, sits a little dimmer than the near half.
    if (qy > 0) s.ringLight *= 0.82;
  }

  private rasterizeBody(b: Body) {
    const { cw, ch, cols, rows } = this;
    const reach = b.r * (b.name === "saturn" ? 2.3 : POTATO[b.name] ? 1.15 : 1.02);
    const c0 = Math.max(0, Math.floor((b.x - reach) / cw));
    const c1 = Math.min(cols - 1, Math.floor((b.x + reach) / cw));
    const r0 = Math.max(0, Math.floor((b.y - reach) / ch));
    const r1 = Math.min(rows - 1, Math.floor((b.y + reach) / ch));
    this.frame(b);
    const small = b.r < ch * SMALL_ROWS || !!POTATO[b.name];
    if (small) {
      this.toBody(b, b.light[0], b.light[1], b.light[2], this.lightBody);
      this.rasterizeSmall(b, c0, c1, r0, r1);
      return;
    }
    const samples = SUBSAMPLES;
    // A body-anchored seed for rim glyphs, so they stay put as the disc crosses cells.
    const seed = b.name.charCodeAt(0) + b.name.length * 31;
    const air = ATMOSPHERE[b.name];
    // The key light's direction on screen (y up), for the warm/cool rim.
    const lx = dot(b.light, RIGHT);
    const ly = dot(b.light, UP);
    const ll = Math.hypot(lx, ly) || 1;

    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const x = c * cw - b.x;
        const y = r * ch - b.y;
        let hits = 0;
        let ringOnly = 0;
        let ringOnlyLight = 0;
        for (let k = 0; k < samples.length; k += 2) {
          const s = this.sample(b, x + samples[k] * cw, y + samples[k + 1] * ch);
          if (s.sphere || s.ring > 0.03) hits++;
          if (!s.sphere && s.ring > ringOnly) {
            ringOnly = s.ring;
            ringOnlyLight = s.ringLight;
          }
        }
        const px = x + cw / 2;
        const py = y + ch / 2;
        const s = this.sample(b, px, py);
        const centreHit = s.sphere || s.ring > 0.03;
        if (centreHit) hits++;
        if (hits === 0) continue;
        const coverage = hits / (samples.length / 2 + 1);
        const i = r * cols + c;

        // What lies under the cell centre; when it misses, the strongest ring sample or the nearest rim point.
        let sphere = s.sphere;
        let ring = s.ring;
        let ringLight = s.ringLight;
        if (!centreHit) {
          if (ringOnly > 0.03) {
            sphere = false;
            ring = ringOnly;
            ringLight = ringOnlyLight;
          } else {
            const len = Math.hypot(px, py) || 1;
            const rim = this.silhouette(b, px, py) * b.r * 0.97;
            sphere = this.sample(b, (px / len) * rim, (py / len) * rim).sphere;
            ring = 0;
          }
        }
        let cr = 0;
        let cg = 0;
        let cb = 0;
        if (sphere) [cr, cg, cb] = this.shade(b, air);
        if (ring > 0) {
          // Translucent: the ring tints whatever is behind it in proportion to its density.
          const v = ringLight * GAIN;
          cr = RING_RGB[0] * v * ring + cr * (1 - ring);
          cg = RING_RGB[1] * v * ring + cg * (1 - ring);
          cb = RING_RGB[2] * v * ring + cb * (1 - ring);
        }
        const lum = (0.3 * cr + 0.59 * cg + 0.11 * cb) / 255;

        if (!sphere && ring > 0) {
          // Ring over empty space is translucent: sparse dust where thin, solid only where dense.
          const v = ring * ringLight;
          if (v < 0.05) continue;
          // Three levels, like the dragons' edges: solid block where dense and fully covered,
          // a bright glyph alone at middling density, dim dust where thin.
          if (coverage >= 0.8 && ring >= 0.5) {
            this.flag[i] = FLAG_BLOCK;
            this.fill[i] = pack(cr, cg, cb);
            this.glyph[i] = this.ramp.charCodeAt(clamp(Math.round((lum / 0.8) * (this.ramp.length - 1)), 0, this.ramp.length - 1));
            this.ink[i] = pack(cr * 0.55, cg * 0.55, cb * 0.55);
          } else {
            this.flag[i] = FLAG_GLYPH;
            this.glyph[i] = (ring < 0.15 ? "." : ring < 0.28 ? ":" : ring < 0.42 ? "-" : "=").charCodeAt(0);
            const k = (0.55 + ring) * ringLight * GAIN;
            this.ink[i] = pack(RING_RGB[0] * k, RING_RGB[1] * k, RING_RGB[2] * k);
          }
          continue;
        }

        if (centreHit && coverage >= 0.6 && lum > 0.035) {
          this.flag[i] = FLAG_BLOCK;
          this.fill[i] = pack(cr, cg, cb);
          // Dark glyphs on the block: little ink where it is bright, dense ink in shadow.
          // Dense glyphs on the lit side, sparse in shadow, so the shadow stays quiet (as Stark's planets).
          const idx = clamp(Math.round((lum / 0.8) * (this.ramp.length - 1)), 0, this.ramp.length - 1);
          // A rare glint on bright skin, as the sharks shimmer.
          const tick = Math.floor(this.time * 1.2 + hash3(c, r, 11) * 7);
          if (lum > 0.45 && hash3(c, r, tick) < 0.012) {
            this.glyph[i] = 42; // "*"
            this.ink[i] = pack(250, 248, 240);
          } else {
            this.glyph[i] = this.ramp.charCodeAt(idx);
            this.ink[i] = pack(cr * 0.55, cg * 0.55, cb * 0.55);
          }
        } else if (lum > 0.02 && sphere) {
          this.flag[i] = FLAG_GLYPH;
          // Rim: a soft glyph, heavier the more of the cell the disc covers, warm where it faces
          // the light and cool where it turns away.
          const len = Math.hypot(px, py) || 1;
          const set = coverage >= 0.5 ? EDGE_HEAVY : EDGE_LIGHT;
          const bin = Math.round(Math.atan2(py, px) / (Math.PI / 16));
          this.glyph[i] = set.charCodeAt(Math.floor(hash3(bin, seed, 3) * set.length));
          const k = 0.55 + 0.45 * coverage;
          if (air) {
            this.ink[i] = pack(air[0] * GAIN * 0.85 * k, air[1] * GAIN * 0.85 * k, air[2] * GAIN * 0.85 * k);
          } else {
            const facing = (px / len) * (lx / ll) - (py / len) * (ly / ll);
            const warm = Math.max(0, facing);
            const cool = Math.max(0, -facing);
            this.ink[i] = pack((cr + 40 * warm) * k, (cg + 18 * warm) * k, (cb + 36 * cool) * k);
          }
        }
      }
    }
  }

  /**
   * Small bodies: interior cells are shaded blocks with ramp glyphs, like the
   * planets, plus hand-placed craters; rim cells take a shape-matched outline
   * glyph, bright where the rim faces the light (the cue that it is solid) and
   * dim where it turns away.
   */
  private rasterizeSmall(b: Body, c0: number, c1: number, r0: number, r1: number) {
    const { cw, ch, cols } = this;
    const cover = [0, 0, 0, 0, 0, 0];
    const lx = dot(b.light, RIGHT);
    const ly = dot(b.light, UP);
    const ll = Math.hypot(lx, ly) || 1;
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const x = c * cw - b.x;
        const y = r * ch - b.y;
        let hits = 0;
        for (let k = 0; k < 6; k++) {
          cover[k] = this.sample(b, x + SHAPE_SAMPLES[k * 2] * cw, y + SHAPE_SAMPLES[k * 2 + 1] * ch).sphere ? 1 : 0;
          hits += cover[k];
        }
        if (hits === 0) continue;
        const i = r * cols + c;
        const px = x + cw / 2;
        const py = y + ch / 2;
        const centre = this.sample(b, px, py).sphere;

        if (hits === 6 && centre) {
          let [cr, cg, cb] = this.shade(b, ATMOSPHERE[b.name]);
          const crater = this.crater(b);
          if (crater.part === 2) [cr, cg, cb] = [cr * 1.2, cg * 1.2, cb * 1.2];
          else if (crater.part === 3) [cr, cg, cb] = [cr * 0.8, cg * 0.8, cb * 0.8];
          else if (crater.part === 1) [cr, cg, cb] = [cr * 0.7, cg * 0.7, cb * 0.7];
          const lum = (0.3 * cr + 0.59 * cg + 0.11 * cb) / 255;
          // Shaded blocks, like the planets they orbit: glyphs alone looked ghostly at real size.
          this.flag[i] = FLAG_BLOCK;
          this.fill[i] = pack(cr, cg, cb);
          if (crater.part === 1) {
            // Near the limb a crater foreshortens to a slit.
            const facing = dot(this.n, TO_VIEWER);
            this.glyph[i] = (facing < 0.35 ? "-" : crater.big ? "O" : "o").charCodeAt(0);
            this.ink[i] = pack(cr * 0.35, cg * 0.35, cb * 0.35);
          } else {
            const idx = clamp(Math.round((lum / 0.75) * (this.ramp.length - 1)), 1, this.ramp.length - 1);
            this.glyph[i] = this.ramp.charCodeAt(idx);
            this.ink[i] = pack(cr * 0.55, cg * 0.55, cb * 0.55);
          }
          continue;
        }

        // Rim: shade at the nearest surface point, then pick the outline glyph.
        if (!centre) {
          const len = Math.hypot(px, py) || 1;
          const rim = this.silhouette(b, px, py) * b.r * 0.97;
          if (!this.sample(b, (px / len) * rim, (py / len) * rim).sphere) continue;
        }
        const [cr, cg, cb] = this.shade(b, undefined);
        let best = 0;
        let bestD = Infinity;
        for (let g = 0; g < OUTLINE.length; g++) {
          const t = OUTLINE[g][1];
          let d = 0;
          for (let k = 0; k < 6; k++) d += (cover[k] - t[k]) ** 2;
          if (d < bestD) {
            bestD = d;
            best = g;
          }
        }
        const len = Math.hypot(px, py) || 1;
        const facing = (px / len) * (lx / ll) - (py / len) * (ly / ll);
        const k = (0.85 + 0.45 * Math.max(0, facing) - 0.25 * Math.max(0, -facing)) * (0.75 + 0.25 * (hits / 6));
        this.flag[i] = FLAG_GLYPH;
        this.glyph[i] = OUTLINE[best][0].charCodeAt(0);
        this.ink[i] = pack(Math.max(cr * k, 40), Math.max(cg * k, 40), Math.max(cb * k, 44));
      }
    }
  }

  /** Whether the last shaded point lies in a stamped crater: 1 floor, 2 lit rim, 3 shadowed rim. */
  private crater(b: Body) {
    const out = { part: 0, big: false };
    const stamps = STAMPS[b.name];
    if (!stamps) return out;
    const d = this.dir;
    const L = this.lightBody;
    for (const [x, y, z, rad] of stamps) {
      const len = Math.hypot(x, y, z);
      const cx = x / len;
      const cy = y / len;
      const cz = z / len;
      const angle = Math.acos(clamp(d[0] * cx + d[1] * cy + d[2] * cz, -1, 1));
      if (angle < rad) {
        out.part = 1;
        out.big = rad > 0.3 && angle < rad * 0.6;
        return out;
      }
      if (angle < rad * 1.6) {
        // The rim wall facing the light catches it; the one facing away is in shadow.
        const toward = (d[0] - cx) * L[0] + (d[1] - cy) * L[1] + (d[2] - cz) * L[2];
        out.part = toward > 0 ? 2 : 3;
        return out;
      }
    }
    return out;
  }

  /** The body's surface frame: z on the spin axis, x anchored to the equinox. Also the ring plane's axes. */
  private frame(b: Body) {
    const p = b.pole;
    const rd = dot(b.ref, p);
    const e1 = this.e1;
    e1[0] = b.ref[0] - rd * p[0];
    e1[1] = b.ref[1] - rd * p[1];
    e1[2] = b.ref[2] - rd * p[2];
    const el = Math.hypot(e1[0], e1[1], e1[2]) || 1;
    e1[0] /= el;
    e1[1] /= el;
    e1[2] /= el;
    const e2 = this.e2;
    e2[0] = p[1] * e1[2] - p[2] * e1[1];
    e2[1] = p[2] * e1[0] - p[0] * e1[2];
    e2[2] = p[0] * e1[1] - p[1] * e1[0];
  }

  /** Colour at the last sphere sample (this.n), under the key light. */
  private shade(b: Body, air: [number, number, number] | undefined): [number, number, number] {
    const n = this.n;
    const lum = Math.max(0, dot(n, b.light));
    const facing = Math.max(0, dot(n, TO_VIEWER));
    // Softened Lambert keeps mid-tones for the ramp to spend its steps on; limb darkening rounds the disc.
    let light = AMBIENT + (1 - AMBIENT) * lum * (0.45 + 0.55 * lum);
    light *= 0.58 + 0.42 * facing;

    let s;
    if (POTATO[b.name]) {
      // Texture by position on the potato, not by its normal.
      const d = this.bodyDir;
      this.dir[0] = d[0];
      this.dir[1] = d[1];
      this.dir[2] = d[2];
      s = surface(b.name, d[0], d[1], d[2], this.time);
    } else {
      const bx = dot(n, this.e1);
      const by = dot(n, this.e2);
      const bz = dot(n, b.pole);
      const cs = Math.cos(b.spin);
      const sn = Math.sin(b.spin);
      this.dir[0] = bx * cs + by * sn;
      this.dir[1] = -bx * sn + by * cs;
      this.dir[2] = bz;
      s = surface(b.name, this.dir[0], this.dir[1], this.dir[2], this.time);
    }
    const g = light * GAIN;
    let cr = s.rgb[0] * g;
    let cg = s.rgb[1] * g;
    let cb = s.rgb[2] * g;
    if (air && facing < 0.45) {
      // Air thickens toward the limb.
      const a = 0.45 * (1 - facing / 0.45);
      cr += (air[0] * GAIN - cr) * a;
      cg += (air[1] * GAIN - cg) * a;
      cb += (air[2] * GAIN - cb) * a;
    }
    return [cr, cg, cb];
  }

  /** A faint halo behind each planet, drawn before the cells so it only shows around the edge. */
  drawHalos(ctx: CanvasRenderingContext2D, solar: SolarSystem) {
    for (const b of solar.bodies) {
      const color = HALO[b.name];
      if (!b.visible || !color) continue;
      const reach = b.r * 1.45;
      const g = ctx.createRadialGradient(b.x, b.y, b.r * 0.9, b.x, b.y, reach);
      g.addColorStop(0, `rgba(${color[0]},${color[1]},${color[2]},0.09)`);
      g.addColorStop(1, `rgba(${color[0]},${color[1]},${color[2]},0)`);
      ctx.fillStyle = g;
      ctx.fillRect(b.x - reach, b.y - reach, reach * 2, reach * 2);
    }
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
      const x = c * cw;
      const y = r * ch;
      if (a.size > 0.93) {
        // The few big rocks get a shaded block, lit from the upper left like everything else.
        ctx.fillStyle = `rgb(${Math.round(v * 0.5)},${Math.round(v * 0.47)},${Math.round(v * 0.42)})`;
        ctx.fillRect(x + 1, y + 1, cw - 1, ch - 1);
      }
      ctx.fillStyle = `rgb(${Math.round(v)},${Math.round(v * 0.94)},${Math.round(v * 0.86)})`;
      ctx.fillText(asteroidGlyph(a), x + cw / 2, y + ch / 2 + 1);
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
      const glyph = this.glyph[i];
      if (glyph === 32) continue;
      ctx.fillStyle = unpack(this.ink[i]);
      ctx.fillText(String.fromCharCode(glyph), x + cw / 2, y + ch / 2 + 1);
    }
  }
}

function asteroidGlyph(a: Asteroid) {
  if (a.size > 0.93) return "@";
  if (a.size > 0.82) return "O";
  if (a.size > 0.7) return "o";
  if (a.size > 0.45) return "·";
  return a.size > 0.15 ? "." : ",";
}

function pack(r: number, g: number, b: number) {
  return (clamp(Math.round(r), 0, 255) << 16) | (clamp(Math.round(g), 0, 255) << 8) | clamp(Math.round(b), 0, 255);
}

function unpack(v: number) {
  return `rgb(${(v >> 16) & 255},${(v >> 8) & 255},${v & 255})`;
}
