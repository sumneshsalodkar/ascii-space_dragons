/**
 * The space backdrop: parallax star layers and drifting interplanetary dust.
 * The camera drifts slowly to the right, so everything slides left, the
 * nearest layers fastest. Positions wrap around the canvas.
 */
import { clamp } from "./math";

/**
 * Far → near. Density is stars per cell; speed is px/s of leftward drift; parallax is the share of
 * the planets' slide a layer moves when the camera travels, so far stars creep and near ones pass.
 */
const LAYERS = [
  { density: 1 / 34, speed: 0.9, bright: 0.55, parallax: 0.12 },
  { density: 1 / 110, speed: 2.2, bright: 0.8, parallax: 0.25 },
  { density: 1 / 420, speed: 4.5, bright: 1, parallax: 0.45 },
];

// Rough share of naked-eye stars by colour: blue-white, white, yellow-white, orange, red.
export const STAR_RGB: [number, number, number][] = [
  [170, 192, 255],
  [228, 233, 255],
  [255, 244, 226],
  [255, 214, 168],
  [255, 182, 150],
];
const STAR_SHARE = [0.1, 0.22, 0.36, 0.22, 0.1];

/** Faint to bright. The brightest few also get a dim diffraction cross. */
const STAR_GLYPHS = ".·+*";

export const DUST_RGB: [number, number, number] = [150, 165, 200];
const DUST_DENSITY = 1 / 26;
const DUST_SPEED = 7;
/** Dust is nearest of all: it streams past on a trip. */
const DUST_PARALLAX = 0.7;

export interface Star {
  x: number;
  y: number;
  layer: number;
  /** 0 faint → 1 bright. */
  mag: number;
  color: number;
  phase: number;
  freq: number;
}

export interface Mote {
  x: number;
  y: number;
  alpha: number;
  /** Small vertical wander, so the dust doesn't move like a conveyor belt. */
  phase: number;
}

export class Space {
  stars: Star[] = [];
  dust: Mote[] = [];
  private width = 0;
  private height = 0;

  resize(width: number, height: number, cw: number, ch: number) {
    this.width = width;
    this.height = height;
    const cells = (width / cw) * (height / ch);
    this.stars = [];
    LAYERS.forEach((layer, l) => {
      const count = Math.round(cells * layer.density);
      for (let i = 0; i < count; i++) {
        // Power law: most stars are faint, a handful are bright.
        const mag = clamp(Math.pow(Math.random(), 3.2) * layer.bright + 0.12, 0, 1);
        this.stars.push({
          x: Math.random() * width,
          y: Math.random() * height,
          layer: l,
          mag,
          color: pickColor(),
          phase: Math.random() * Math.PI * 2,
          freq: 0.4 + Math.random() * 1.2,
        });
      }
    });
    this.dust = [];
    const motes = Math.round(cells * DUST_DENSITY);
    for (let i = 0; i < motes; i++) {
      this.dust.push({
        x: Math.random() * width,
        y: Math.random() * height,
        alpha: 0.05 + Math.pow(Math.random(), 2) * 0.16,
        phase: Math.random() * Math.PI * 2,
      });
    }
  }

  /** driftX/Y: how fast the planets slide across the screen as the camera moves (px/s). */
  step(dt: number, driftX = 0, driftY = 0) {
    const { width: W, height: H } = this;
    if (W === 0) return;
    for (const s of this.stars) {
      const layer = LAYERS[s.layer];
      s.x += (driftX * layer.parallax - layer.speed) * dt;
      s.y += driftY * layer.parallax * dt;
      s.x = ((s.x % W) + W) % W;
      s.y = ((s.y % H) + H) % H;
    }
    for (const m of this.dust) {
      m.x += (driftX * DUST_PARALLAX - DUST_SPEED) * dt;
      m.y += driftY * DUST_PARALLAX * dt;
      if (m.x < 0 || m.x >= W || m.y < 0 || m.y >= H) {
        // Re-enter on the side the view is moving toward.
        m.x = ((m.x % W) + W) % W;
        m.y = ((m.y % H) + H) % H;
      }
    }
  }

  /** Glyph for a star of this brightness. */
  static glyph(mag: number) {
    return STAR_GLYPHS[clamp(Math.floor(mag * STAR_GLYPHS.length), 0, STAR_GLYPHS.length - 1)];
  }
}

function pickColor() {
  let r = Math.random();
  for (let i = 0; i < STAR_SHARE.length; i++) {
    r -= STAR_SHARE[i];
    if (r <= 0) return i;
  }
  return 2;
}
