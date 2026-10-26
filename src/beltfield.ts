/**
 * Flying through the asteroid belt: rocks all around the dragons, not just a band painted
 * behind them. Each rock has a depth: the nearer it is, the bigger it looks and the faster it
 * slides past as the view travels (parallax), and the nearest pass in front of the dragons
 * (drawn over them), the rest behind. They appear as the view enters the belt, thin out as it
 * leaves, tumble slowly, and drift a little on their own.
 *
 * Its own random numbers, so it never changes anything else the scene does at random.
 */
export interface NearRock {
  x: number;
  y: number;
  /** Depth: 1 is the planets' distance, smaller is nearer (bigger and faster). */
  z: number;
  /** Radius at depth 1, px. */
  size: number;
  /** Own drift, px/s at depth 1. */
  vx: number;
  vy: number;
  kind: number;
  seed: number;
  spin: number;
  age: number;
  /** Seconds since it began fading away (leaving the belt), or -1. */
  out: number;
}

/** Nearer than this, a rock passes in front of the dragons. */
export const FRONT_DEPTH = 0.6;
/** Rocks in view at the belt's densest. */
const MAX_ROCKS = 200;
const NEAR = 0.22;
const FADE = 1.2;
const FAR = 1.4;

export class BeltField {
  rocks: NearRock[] = [];
  private seed = 0x1b873593;

  private rnd() {
    let x = this.seed;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.seed = x >>> 0;
    return this.seed / 4294967296;
  }

  /** How visible a rock is: fading in as it appears (unless it slid in from outside) and out as it leaves. */
  static alpha(r: NearRock) {
    return Math.min(1, r.age / FADE) * (r.out < 0 ? 1 : Math.max(0, 1 - r.out / FADE));
  }

  /** Screen radius of a rock, px. */
  static radius(r: NearRock) {
    return Math.min(46, r.size / r.z);
  }

  /**
   * Move the rocks with the view (scenery slides by drift px/s at depth 1, nearer rocks faster),
   * keep about density × MAX_ROCKS in view, adding new ones where the view is heading.
   */
  step(dt: number, driftX: number, driftY: number, density: number, W: number, H: number, dragons: { x: number; y: number }[] = []) {
    for (const r of this.rocks) {
      r.age += dt;
      if (r.out >= 0) r.out += dt;
      r.x += ((driftX + r.vx) / r.z) * dt;
      r.y += ((driftY + r.vy) / r.z) * dt;
    }
    const margin = 60;
    this.rocks = this.rocks.filter((r) => {
      const R = BeltField.radius(r);
      if (r.out > FADE) return false;
      return r.x > -R - margin && r.x < W + R + margin && r.y > -R - margin && r.y < H + R + margin;
    });
    const want = Math.round(density * MAX_ROCKS);
    const speed = Math.hypot(driftX, driftY);
    // A few new rocks a frame at most, so the field fills in rather than popping in at once.
    for (let k = 0; k < 4 && this.rocks.length < want; k++) {
      // Depths spread evenly, so about a third of the rocks are nearer than the dragons.
      const z = NEAR + (FAR - NEAR) * this.rnd();
      const size = 2 + 7 * this.rnd() ** 3;
      let x: number;
      let y: number;
      let edge = false;
      if (speed > 8 && this.rocks.length > want * 0.3) {
        // Enter from the side the scenery comes from, just out of view.
        const ux = driftX / speed;
        const uy = driftY / speed;
        edge = true;
        const R = Math.min(46, size / z) + 20;
        // Near rocks are often lined up to cross a dragon (either one), so each of them keeps
        // flying through rocks passing in front, not just the one that meets the field first.
        const aim = z < FRONT_DEPTH && dragons.length && this.rnd() < 0.6 ? dragons[Math.floor(this.rnd() * dragons.length)] : null;
        const jitter = (this.rnd() - 0.5) * 220;
        if (Math.abs(ux) * H > Math.abs(uy) * W * this.rnd()) {
          x = ux > 0 ? -R : W + R;
          y = aim ? aim.y + jitter - (uy / Math.abs(ux || 1)) * Math.abs(aim.x - x) : H * this.rnd();
        } else {
          x = aim ? aim.x + jitter - (ux / Math.abs(uy || 1)) * Math.abs(aim.y - (uy > 0 ? -R : H + R)) : W * this.rnd();
          y = uy > 0 ? -R : H + R;
        }
      } else {
        // Filling an empty view (just arrived in the belt): anywhere, faded in.
        x = W * this.rnd();
        y = H * this.rnd();
      }
      const a = this.rnd() * Math.PI * 2;
      const own = 4 + 10 * this.rnd();
      const kr = this.rnd();
      this.rocks.push({
        x,
        y,
        z,
        size,
        vx: Math.cos(a) * own,
        vy: Math.sin(a) * own,
        kind: kr < 0.12 ? 2 : kr < 0.5 ? 1 : 0,
        seed: this.rnd() * 1000,
        spin: (this.rnd() - 0.5) * 0.8,
        // (Sliding in from outside the view needs no fade-in.)
        age: edge ? FADE : 0,
        out: -1,
      });
    }
    // Leaving the belt: the extras fade away over a second or so, a few at a time, never popping out.
    let extra = this.rocks.filter((r) => r.out < 0).length - want;
    for (const r of this.rocks) {
      if (extra <= 0) break;
      if (r.out < 0 && this.rnd() < dt * 1.5) {
        r.out = 0;
        extra--;
      }
    }
  }
}
