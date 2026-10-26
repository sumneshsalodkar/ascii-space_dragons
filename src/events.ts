/**
 * A rare event, a few minutes apart and never during a trip: a meteor shower, streaks fanning out
 * from one point just off a corner of the view, as a real shower's do.
 *
 * It has its own random numbers, so it never changes anything else the scene does at random.
 * ?event=meteors shows one a few seconds in, and again every 45 s.
 */
import type { FineSky } from "./finesky";
import { smoothstep } from "./math";
import type { World } from "./world";

export type SkyEventKind = "meteors";

/** Minutes between showers, at random in this range. */
const GAP: [number, number] = [3, 6];
const DURATION = 20;

interface Meteor {
  x: number;
  y: number;
  vx: number;
  vy: number;
  age: number;
  life: number;
  len: number;
  bright: number;
}

export class SkyEvents {
  kind: SkyEventKind | null = null;
  private age = 0;
  private next: number;
  private readonly forced: boolean;
  private seed = (Date.now() ^ 0x5bd1e995) >>> 0 || 1;
  private meteors: Meteor[] = [];
  private radiantX = 0;
  private radiantY = 0;
  private spawn = 0;

  constructor() {
    this.forced = new URLSearchParams(location.search).get("event") === "meteors";
    this.next = this.forced ? 3 : this.gap();
  }

  private rnd() {
    let x = this.seed;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.seed = x >>> 0;
    return this.seed / 4294967296;
  }

  private gap() {
    return 60 * (GAP[0] + (GAP[1] - GAP[0]) * this.rnd());
  }

  /** Advance by dt; start a shower when one is due and the dragons are at a stop, not travelling. */
  step(dt: number, world: World) {
    const W = world.width;
    const H = world.height;
    if (this.kind) {
      this.age += dt;
      this.stepMeteors(dt, W, H);
      if (this.age > DURATION && !this.meteors.length) {
        this.kind = null;
        this.next = this.forced ? 45 : this.gap();
      }
      return;
    }
    this.next -= dt;
    // Only well inside a stop: not on a trip, and not just before one.
    if (this.next > 0 || world.travelling || world.departIn < DURATION + 6) return;
    this.kind = "meteors";
    this.age = 0;
    // The radiant: just off one upper corner; the streaks fan out from it over that part of the
    // sky only, so the shower reads as one shower rather than stray sparks all over.
    const left = this.rnd() < 0.5;
    this.radiantX = left ? -W * 0.04 : W * 1.04;
    this.radiantY = -H * (0.06 + 0.08 * this.rnd());
    this.spawn = 0;
  }

  private stepMeteors(dt: number, W: number, H: number) {
    // Rate rises over a couple of seconds, holds, and dies away at the end: a few a second.
    const peak = smoothstep(0, 2, this.age) * (1 - smoothstep(DURATION - 4, DURATION, this.age));
    this.spawn += dt * 2.2 * peak;
    while (this.spawn >= 1 && this.age < DURATION) {
      this.spawn -= 1;
      // A point in the shower's part of the sky (the third of the view nearest the radiant),
      // streaking directly away from the radiant.
      const near = this.radiantX < 0 ? 0 : W;
      const x = near + (this.radiantX < 0 ? 1 : -1) * W * (0.04 + 0.5 * this.rnd());
      const y = H * (0.02 + 0.45 * this.rnd());
      const dx = x - this.radiantX;
      const dy = y - this.radiantY;
      const d = Math.hypot(dx, dy) || 1;
      // Slow enough to follow with the eye, over about a second.
      const speed = 300 + 260 * this.rnd();
      this.meteors.push({
        x,
        y,
        vx: (dx / d) * speed,
        vy: (dy / d) * speed,
        age: 0,
        life: 0.9 + 0.6 * this.rnd(),
        len: 140 + 140 * this.rnd(),
        bright: 0.8 + 0.2 * this.rnd(),
      });
    }
    for (const m of this.meteors) {
      m.age += dt;
      m.x += m.vx * dt;
      m.y += m.vy * dt;
    }
    this.meteors = this.meteors.filter((m) => m.age < m.life);
  }

  /** Draw the shower on the fine grid, over the sky and under the dragons. */
  paint(sky: FineSky, cw: number, ch: number) {
    if (this.kind) this.paintMeteors(sky, cw, ch);
  }

  private paintMeteors(sky: FineSky, cw: number, ch: number) {
    for (const m of this.meteors) {
      // Flares up and burns out over its life; the tail fades from a white-hot head to a warm trail.
      const u = m.age / m.life;
      const a = m.bright * Math.sin(Math.PI * u) ** 0.6;
      const v = Math.hypot(m.vx, m.vy) || 1;
      const ux = m.vx / v;
      const uy = m.vy / v;
      // The trail grows out behind the head as it burns (it is never longer than its path).
      const len = Math.min(m.len, v * m.age);
      const steps = Math.ceil(len / Math.min(cw, ch));
      for (let i = 0; i < steps; i++) {
        const s = i / steps;
        const x = m.x - ux * len * s;
        const y = m.y - uy * len * s;
        const k = 1.4 * a * (1 - s) ** 1.3;
        // About 7 px wide by the head, tapering to a hairline along the trail (sized in px, so it
        // reads the same on any character grid).
        const half = 0.6 + 3 * (1 - s) ** 1.5;
        const nx = -uy;
        const ny = ux;
        const across = Math.ceil(half / Math.min(cw, ch));
        for (let j = -across; j <= across; j++) {
          const o = (j / Math.max(1, across)) * half;
          const f = 1 - (Math.abs(o) / (half + 0.5)) ** 2;
          if (f <= 0) continue;
          const kk = k * f;
          sky.add(Math.floor((x + nx * o) / cw), Math.floor((y + ny * o) / ch), 255 * kk, (238 - 60 * s) * kk, (220 - 120 * s) * kk);
        }
      }
      // The burning head: a bright core in a soft glow, about 18 px across.
      const R = 9;
      const rc = Math.ceil(R / cw);
      const rr = Math.ceil(R / ch);
      const hc = Math.floor(m.x / cw);
      const hr = Math.floor(m.y / ch);
      for (let dr = -rr; dr <= rr; dr++)
        for (let dc = -rc; dc <= rc; dc++) {
          const d = Math.hypot(dc * cw, dr * ch) / R;
          if (d > 1) continue;
          const k = a * 1.8 * (1 - d) ** 2.2;
          sky.add(hc + dc, hr + dr, 255 * k, 248 * k, 235 * k);
        }
    }
  }
}
