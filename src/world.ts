/**
 * Artificial-life sim for the hero: tiny fish schools and the sharks that hunt them.
 *
 * Fish: Reynolds boids (separation / alignment / cohesion) in Couzin-style
 * zones, with a blind spot behind each fish. Alarm spreads from fish to fish
 * through the school (a "wave of agitation"), so a whole school bolts even
 * when only its edge can see the shark. Fleeing fish break sideways around the
 * shark's path, which gives the fountain effect seen in real bait balls.
 *
 * Sharks: Reynolds steering (wander + pursuit + separation) on a
 * follow-the-leader spine. Hunger builds over time and drops when they eat.
 * They prefer fish in sparse spots, since dense schools confuse predators,
 * so stragglers get picked off. Eaten fish come back later as new schools
 * swimming in from the edges, which keeps the population steady.
 */
import { angleDiff, clamp, current, rand, randInt, smoothstep, TAU } from "./math";
import { pickSpecies, SPECIES } from "./species";

/** Spine joints; enough that a long tail sways in a smooth curve rather than in steps. */
export const SHARK_NODES = 32;

export type DragonKind = "crimson" | "emerald" | "violet" | "gold";
export type SharkKind = "classic" | "hammerhead" | "zebra" | "tiger" | "greathammer" | "mako" | "thresher" | "nurse" | DragonKind;

/** Which sharks to put in the water; size is relative to the biggest. */
export type SharkSpec = { kind: SharkKind; size: number };

// One hero dragon and one smaller, farther one: two at most, so they never crowd the
// planets. The hero's wingspan is about half the screen's short side, so both fit in view
// with room between them; it stays a little bigger than the other.
/** The size the character grid is sized for: the hero's length before it was made smaller (0.88 × 1.2). */
export const GRID_REF = 0.88 * 1.2;

const DEFAULT_SHARKS: SharkSpec[] = [
  { kind: "crimson", size: 0.68 },
  { kind: "emerald", size: 0.6 },
];

export interface Fish {
  x: number;
  y: number;
  vx: number;
  vy: number;
  species: number;
  /** 0 calm → 1 panicking. Spreads to neighbours. */
  alarm: number;
  alive: boolean;
  respawnAt: number;
  /** Tail-beat phase. */
  phase: number;
  /** Smoothed angular velocity (rad/s); hard turns flash silver. */
  turn: number;
  /** 0.55 far → 1 near. */
  depth: number;
  /** Rotation sense shared by a school when it mills into a bait ball. */
  millDir: 1 | -1;
}

export interface Shark {
  id: number;
  kind: SharkKind;
  length: number;
  /** Spine positions, snout first: [x0, y0, x1, y1, ...]. */
  nodes: Float32Array;
  heading: number;
  speed: number;
  /** Tail-beat phase; drives the body wave in the renderer. */
  phase: number;
  /** Smoothed angular velocity (rad/s); the shark banks its fins into turns. */
  turn: number;
  /** Dragons: how fast it is turning right now (rad/s), which builds up and eases off gradually. */
  yawRate: number;
  /** Dragons: the way it means to go, smoothed (a vector, not normalised). */
  steerX: number;
  steerY: number;
  hunger: number;
  wander: number;
  orbitDir: 1 | -1;
  orbitRadius: number;
  target: Fish | null;
  retargetAt: number;
  /** 0 far / dim → 1 near / bright. */
  depth: number;
  /** Dragons: wingbeat phase. */
  wingPhase: number;
  /** Dragons: 0 gliding → 1 flapping hard. */
  flap: number;
  /** Dragons: 0 wings spread → 1 folded into a dive. */
  tuck: number;
  /** Dragons: the four-pole filters behind flap and tuck (so neither ever changes abruptly), and
   *  the beat frequency (Hz) last step, for integrating the phase. */
  effortF: number[];
  tuckF: number[];
  beatHz: number;
  /** Dragons: seconds left in a folded-wing dive (0 when not diving), and until the next. */
  diveLeft: number;
  nextDive: number;
  /** Dragons: where the current leg of the route leads (screen px), and when to give it up. */
  routeX: number;
  routeY: number;
  routeUntil: number;
  /** Airspeed and heading a trip between stops asks for (px/s, rad); speed 0 when not travelling. */
  travelSpeed: number;
  travelHeading: number;
}

/**
 * How much of a dragon's wing reach shows right now: a raised wing (seen from
 * above) shortens and folding shortens it further. After ascii-birds by
 * FP2003; dragons lose at most 20% to a beat, so the wing reads as lifting
 * at the tips rather than shrinking whole.
 */
export function wingReach(sh: Shark) {
  return (1 - 0.62 * sh.tuck) * (1 - 0.2 * sh.flap * (0.5 + 0.5 * wingLift(sh.wingPhase)));
}

/**
 * The beat's warped phase: the even clock bent smoothly (and endlessly smoothly, no kinks) so the
 * downstroke takes a touch over half the beat, the power stroke unhurried and the recovery brisker.
 * 0 is the top of the stroke, π the bottom.
 */
export function warpPhase(phase: number) {
  return phase - 0.06 * (1 - Math.cos(phase));
}

/**
 * Where a beat is: the downstroke (from the top, `s` 0→1 to the bottom) or the upstroke (from the
 * bottom, `s` 0→1 back to the top), on the warped phase. Only for thrust and other effects: the wing
 * itself is posed from smooth curves of the phase, never from this switch.
 */
export function stroke(phase: number) {
  const f = (((warpPhase(phase) / TAU) % 1) + 1) % 1;
  return f < 0.5 ? { down: true, s: f * 2 } : { down: false, s: (f - 0.5) * 2 };
}

/** Wing height through a beat, +1 raised to −1 down: a cosine of the warped phase. */
export function wingLift(phase: number) {
  return Math.cos(warpPhase(phase));
}

/**
 * One step of a four-pole low-pass (each pole following the one before at rate λ): a switched
 * target comes out with no jump in value, speed, acceleration or jerk. Exact for a held target.
 */
export function smooth4(x: number[], target: number, lambda: number, dt: number) {
  const h = lambda * dt;
  const e = Math.exp(-h);
  const d0 = x[0] - target;
  const d1 = x[1] - target;
  const d2 = x[2] - target;
  const d3 = x[3] - target;
  x[3] = target + e * (d3 + h * d2 + (h * h * d1) / 2 + (h * h * h * d0) / 6);
  x[2] = target + e * (d2 + h * d1 + (h * h * d0) / 2);
  x[1] = target + e * (d1 + h * d0);
  x[0] = target + e * d0;
  return x[3];
}

/** Whether the wing is in its downstroke, the part of the beat that drives it forward. */
export function inDownstroke(phase: number) {
  return stroke(phase).down;
}

/**
 * How each dragon flies (after ascii-birds' per-species flight table): the share of the time
 * spent flapping rather than soaring, turning and diving. The big hero is slow and heavy and
 * soars more; the small ones flap more and turn tighter.
 */
interface Flight {
  /** Share of the patrol spent flapping rather than soaring (ascii-birds' `flapping`). */
  flapping: number;
  agility: number;
  /** Seconds between dives, roughly. */
  diveEvery: number;
}
const FLIGHT: Record<DragonKind, Flight> = {
  crimson: { flapping: 0.35, agility: 0.7, diveEvery: 60 },
  emerald: { flapping: 0.45, agility: 1, diveEvery: 45 },
  violet: { flapping: 0.5, agility: 1.2, diveEvery: 40 },
  gold: { flapping: 0.3, agility: 1, diveEvery: 55 },
};

const DRAGON_KINDS = new Set<SharkKind>(["crimson", "emerald", "violet", "gold"]);

/** Whether a kind flies as a dragon (the rest swim as sharks). */
export function isDragon(kind: SharkKind) {
  return DRAGON_KINDS.has(kind);
}


export interface WorldEvent {
  kind: "eat" | "splash";
  x: number;
  y: number;
}

const FISH_SEPARATION_K = 420;
const FISH_ALIGN_K = 1.4;
const FISH_COHESION_K = 1;
const FISH_FLEE_K = 1100;
const BLIND_COS = -0.6; // ~127° either side of the heading is visible

export class World {
  width = 0;
  height = 0;
  time = 0;
  fish: Fish[] = [];
  sharks: Shark[] = [];
  events: WorldEvent[] = [];
  pointer = { x: 0, y: 0, active: false };
  /** Planets on screen (centre and radius, px); dragons arc around them rather than crowd them. */
  obstacles: { x: number; y: number; r: number }[] = [];
  /**
   * Screen px per flight unit (the dragons' own measure, so they fly alike on any screen), and
   * the fixed length the scene's character grid is sized from (the screen's, not any dragon's,
   * so resizing a dragon never changes the background).
   */
  unit = 1;
  refLength = 0;
  /**
   * How fast the scenery slides across the screen (px/s) as the camera moves, and whether the
   * camera is on a trip between stops. Dragons are carried with the scenery, so on a trip they
   * have to fly forward to keep up: they travel stop to stop with the view.
   */
  drift = { x: 0, y: 0 };
  travelling = false;
  /** Seconds until the camera leaves for the next stop, and the way it will head (unit vector, screen). */
  departIn = Infinity;
  nextDir = { x: 1, y: 0 };
  /**
   * How far the dragons are into trip flight, 0 free → 1 in formation: eased over a few seconds
   * each way, so a trip neither starts nor ends with a snap.
   */
  private tripBlend = 0;
  /** The way the last trip was heading (unit vector, screen). */
  private tripDir = { x: 1, y: 0 };
  private wasTravelling = false;
  /** Which side of the text each dragon takes on a trip (+1 / −1), settled as the trip begins. */
  private sides = new Map<number, number>();

  /** Fish neighbourhood radius; the spatial hash bucket size matches it. */
  private perception = 60;
  /** Per-species personal space in px (x, y). */
  private sepX: number[] = [];
  private sepY: number[] = [];
  private foreignSep = 40;
  private bucketCols = 0;
  private bucketRows = 0;
  private bucketHead = new Int32Array(0);
  private bucketCount = new Uint16Array(0);
  private bucketNext = new Int32Array(0);
  private lastSpawn = 0;
  private tmp = { x: 0, y: 0 };

  /** fishCount overrides the area-based population (the sidebar wants a single small school). */
  constructor(
    private sharkSpecs: SharkSpec[] = DEFAULT_SHARKS,
    private fishCount?: number,
  ) {}

  resize(width: number, height: number, cellW: number, cellH: number) {
    const first = this.width === 0;
    this.width = width;
    this.height = height;
    // Spacing is set in grid cells so every fish lands in its own cell.
    this.sepX = SPECIES.map((sp) => sp.spacing[0] * cellW);
    this.sepY = SPECIES.map((sp) => sp.spacing[1] * cellH);
    this.perception = Math.max(cellH * 3, cellW * 5.5);
    this.foreignSep = cellW * 3;

    if (first || this.fish.length === 0) {
      this.seed();
      return;
    }
    for (const f of this.fish) {
      f.x = clamp(f.x, 0, width);
      f.y = clamp(f.y, 0, height);
    }
  }

  seed() {
    const { width: W, height: H } = this;
    const minSide = Math.min(W, H);
    const baseLength = clamp(minSide * 0.44, 170, 430);
    const sharkCount = this.sharkSpecs.length;
    this.unit = baseLength / 400;
    this.refLength = baseLength * GRID_REF;

    this.sharks = [];
    for (let i = 0; i < sharkCount; i++) {
      const { kind, size } = this.sharkSpecs[i];
      // Dragons are drawn larger than sharks, so a face fits, but the hero still leaves
      // most of a small window clear.
      const length = baseLength * size * (DRAGON_KINDS.has(kind) ? 1.2 : 1);
      const orbitRadius = minSide * rand(0.28, 0.4);
      const a = (i / sharkCount) * TAU + rand(-0.4, 0.4);
      const orbitDir: 1 | -1 = i % 2 === 0 ? 1 : -1;
      const x = W / 2 + Math.cos(a) * orbitRadius * (W / minSide) * 0.9;
      const y = H / 2 + Math.sin(a) * orbitRadius;
      const heading = a + (orbitDir * Math.PI) / 2;
      const nodes = new Float32Array(SHARK_NODES * 2);
      const seg = length / (SHARK_NODES - 1);
      for (let n = 0; n < SHARK_NODES; n++) {
        nodes[n * 2] = x - Math.cos(heading) * seg * n;
        nodes[n * 2 + 1] = y - Math.sin(heading) * seg * n;
      }
      this.sharks.push({
        id: i + 1,
        kind,
        length,
        nodes,
        heading,
        speed: 30,
        phase: rand(0, TAU),
        turn: 0,
        yawRate: 0,
        steerX: Math.cos(heading),
        steerY: Math.sin(heading),
        hunger: rand(0.25, 0.75),
        wander: 0,
        orbitDir,
        orbitRadius,
        target: null,
        retargetAt: 0,
        depth: size,
        wingPhase: rand(0, TAU),
        flap: 0,
        tuck: 0,
        effortF: [0, 0, 0, 0],
        tuckF: [0, 0, 0, 0],
        beatHz: 0,
        diveLeft: 0,
        nextDive: rand(20, 60),
        routeX: x,
        routeY: y,
        routeUntil: 0,
        travelSpeed: 0,
        travelHeading: 0,
      });
    }
    // Smaller (farther) sharks draw first so the big one swims over them.
    this.sharks.sort((a, b) => a.length - b.length);

    const total = this.fishCount ?? clamp(Math.round((W * H) / 4400), 85, 340);
    this.fish = [];
    while (this.fish.length < total) {
      const species = pickSpecies();
      const sp = SPECIES[species];
      const size = Math.min(randInt(sp.schoolSize[0], sp.schoolSize[1]), total - this.fish.length);
      const millDir: 1 | -1 = Math.random() < 0.5 ? 1 : -1;
      const cx = rand(W * 0.06, W * 0.94);
      const cy = rand(H * 0.08, H * 0.92);
      // Mostly level headings: fish cruise sideways far more than up or down.
      const dir = (Math.random() < 0.5 ? 0 : Math.PI) + rand(-0.5, 0.5);
      for (let k = 0; k < size; k++) {
        this.fish.push({
          x: cx + rand(-1, 1) * this.sepX[species] * Math.sqrt(size),
          y: cy + rand(-1, 1) * this.sepY[species] * Math.sqrt(size) * 0.6,
          vx: Math.cos(dir) * sp.cruise,
          vy: Math.sin(dir) * sp.cruise,
          species,
          alarm: 0,
          alive: true,
          respawnAt: 0,
          phase: rand(0, TAU),
          turn: 0,
          depth: rand(0.55, 1),
          millDir,
        });
      }
    }
    this.bucketNext = new Int32Array(this.fish.length);
  }

  splash(x: number, y: number) {
    this.events.push({ kind: "splash", x, y });
    const r = 240;
    for (const f of this.fish) {
      if (!f.alive) continue;
      const dx = f.x - x;
      const dy = f.y - y;
      const d = Math.hypot(dx, dy);
      if (d > r || d < 1e-3) continue;
      // Flash expansion: everybody nearby bolts straight out.
      const k = (1 - d / r) * 260;
      f.vx += (dx / d) * k;
      f.vy += (dy / d) * k;
      f.alarm = 1;
    }
  }

  step(dt: number) {
    this.time += dt;
    this.rebuildHash();
    this.stepFish(dt);
    this.stepSharks(dt);
    this.respawn();
  }

  private rebuildHash() {
    const size = this.perception;
    const pad = 2;
    this.bucketCols = Math.ceil(this.width / size) + pad * 2;
    this.bucketRows = Math.ceil(this.height / size) + pad * 2;
    const n = this.bucketCols * this.bucketRows;
    if (this.bucketHead.length !== n) {
      this.bucketHead = new Int32Array(n);
      this.bucketCount = new Uint16Array(n);
    }
    this.bucketHead.fill(-1);
    this.bucketCount.fill(0);
    if (this.bucketNext.length !== this.fish.length) {
      this.bucketNext = new Int32Array(this.fish.length);
    }
    for (let i = 0; i < this.fish.length; i++) {
      const f = this.fish[i];
      if (!f.alive) continue;
      const b = this.bucketOf(f.x, f.y);
      this.bucketNext[i] = this.bucketHead[b];
      this.bucketHead[b] = i;
      this.bucketCount[b]++;
    }
  }

  private bucketOf(x: number, y: number) {
    const size = this.perception;
    const c = clamp(Math.floor(x / size) + 2, 0, this.bucketCols - 1);
    const r = clamp(Math.floor(y / size) + 2, 0, this.bucketRows - 1);
    return r * this.bucketCols + c;
  }

  private stepFish(dt: number) {
    const { fish, sharks, pointer, width: W, height: H, time } = this;
    const R = this.perception;
    const R2 = R * R;
    const foreignSep = this.foreignSep;
    const size = this.perception;
    const cols = this.bucketCols;
    const rows = this.bucketRows;
    const head = this.bucketHead;
    const next = this.bucketNext;
    const cur = this.tmp;
    const calmDecay = Math.exp(-dt * 0.7);
    const contagion = Math.min(1, dt * 6);

    for (let i = 0; i < fish.length; i++) {
      const f = fish[i];
      if (!f.alive) continue;
      const sp = SPECIES[f.species];
      // Alarmed fish want more room: the school flashes apart around a
      // shark and closes back up once the threat fades.
      const spread = 1 + 1.8 * f.alarm;
      const sepX = this.sepX[f.species] * spread;
      const sepY = this.sepY[f.species] * spread;

      const speed = Math.hypot(f.vx, f.vy) || 1;
      const hx = f.vx / speed;
      const hy = f.vy / speed;

      let ax = 0;
      let ay = 0;
      let sx = 0;
      let sy = 0;
      let avx = 0;
      let avy = 0;
      let cx = 0;
      let cy = 0;
      let n = 0;
      let neighbourAlarm = 0;

      const bc = clamp(Math.floor(f.x / size) + 2, 0, cols - 1);
      const br = clamp(Math.floor(f.y / size) + 2, 0, rows - 1);
      for (let r = Math.max(0, br - 1); r <= Math.min(rows - 1, br + 1); r++) {
        for (let c = Math.max(0, bc - 1); c <= Math.min(cols - 1, bc + 1); c++) {
          let j = head[r * cols + c];
          while (j !== -1) {
            if (j !== i) {
              const o = fish[j];
              const dx = o.x - f.x;
              const dy = o.y - f.y;
              const d2 = dx * dx + dy * dy;
              if (d2 < R2 && d2 > 1e-6) {
                const d = Math.sqrt(d2);
                // Blind zone directly behind the fish.
                if ((dx * hx + dy * hy) / d > BLIND_COS) {
                  // Elliptical personal space: wide along x, tight along y.
                  const qx = dx / sepX;
                  const qy = dy / sepY;
                  const q2 = qx * qx + qy * qy;
                  if (q2 < 1) {
                    const q = Math.sqrt(q2) || 1e-3;
                    const k = (1 - q) / q;
                    sx -= qx * k;
                    sy -= qy * k;
                  }
                  if (o.species === f.species) {
                    avx += o.vx;
                    avy += o.vy;
                    cx += dx;
                    cy += dy;
                    n++;
                  } else if (d < foreignSep) {
                    // Different species keep their own schools.
                    const k = ((1 - d / foreignSep) / d) * 0.6;
                    sx -= dx * k;
                    sy -= dy * k;
                  }
                  if (o.alarm > neighbourAlarm) neighbourAlarm = o.alarm;
                }
              }
            }
            j = next[j];
          }
        }
      }

      ax += sx * FISH_SEPARATION_K;
      ay += sy * FISH_SEPARATION_K;
      if (n > 0) {
        const alignK = FISH_ALIGN_K * sp.align;
        const cohesionK = FISH_COHESION_K * sp.cohesion * (1 - 0.8 * f.alarm);
        ax += (avx / n - f.vx) * alignK + (cx / n) * cohesionK;
        ay += (avy / n - f.vy) * alignK + (cy / n) * cohesionK;
        if (sp.mill > 0) {
          // Circle the local centre: the school spins into a bait ball.
          const cl = Math.hypot(cx, cy) || 1;
          ax += (-cy / cl) * f.millDir * sp.mill * (1 - f.alarm);
          ay += (cx / cl) * f.millDir * sp.mill * (1 - f.alarm);
        }
      }

      // Predators. Distance is measured to the nearest point along the front
      // half of the shark, so fish also give the flanks a wide berth.
      let fear = 0;
      for (const sh of sharks) {
        const fearR = sh.length * 0.6 + 60;
        let best = Infinity;
        let bx = 0;
        let by = 0;
        for (let k = 0; k <= 12; k += 3) {
          const nx = sh.nodes[k * 2];
          const ny = sh.nodes[k * 2 + 1];
          const d2 = (f.x - nx) ** 2 + (f.y - ny) ** 2;
          if (d2 < best) {
            best = d2;
            bx = nx;
            by = ny;
          }
        }
        const d = Math.sqrt(best);
        if (d >= fearR || d < 1e-3) continue;
        let w = 1 - d / fearR;
        w *= w;
        const awayX = (f.x - bx) / d;
        const awayY = (f.y - by) / d;
        // Fountain effect: break to whichever side of the shark's path you're on.
        const shx = Math.cos(sh.heading);
        const shy = Math.sin(sh.heading);
        const side = shx * (f.y - sh.nodes[1]) - shy * (f.x - sh.nodes[0]) >= 0 ? 1 : -1;
        ax += (awayX * 0.7 - shy * side * 0.9) * FISH_FLEE_K * w;
        ay += (awayY * 0.7 + shx * side * 0.9) * FISH_FLEE_K * w;
        fear = Math.max(fear, Math.sqrt(w));
      }

      if (pointer.active) {
        const pr = 130;
        const dx = f.x - pointer.x;
        const dy = f.y - pointer.y;
        const d = Math.hypot(dx, dy);
        if (d < pr && d > 1e-3) {
          const w = (1 - d / pr) ** 2;
          ax += (dx / d) * FISH_FLEE_K * w;
          ay += (dy / d) * FISH_FLEE_K * w;
          fear = Math.max(fear, Math.sqrt(w) * 0.8);
        }
      }

      // Alarm: direct threat sets it, neighbours pass it along (slightly
      // weaker each hop), and it fades on its own.
      let alarm = Math.max(f.alarm * calmDecay, fear);
      const relayed = neighbourAlarm * 0.86;
      if (relayed > alarm) alarm += (relayed - alarm) * contagion;
      f.alarm = alarm;

      // Soft walls.
      const m = 36;
      if (f.x < m) ax += (m - f.x) * 7;
      else if (f.x > W - m) ax -= (f.x - (W - m)) * 7;
      if (f.y < m) ay += (m - f.y) * 7;
      else if (f.y > H - m) ay -= (f.y - (H - m)) * 7;

      // Ambient current and a little individual restlessness.
      current(f.x, f.y, time, cur);
      ax += cur.x * 0.5 + (Math.random() - 0.5) * sp.jitter;
      ay += cur.y * 0.5 + (Math.random() - 0.5) * sp.jitter;
      // Swim level, except when bolting from danger.
      ay -= f.vy * sp.verticalDrag * (1 - 0.7 * f.alarm);

      // Relax toward a preferred speed that rises with panic.
      const preferred = sp.cruise * (1 + 1.3 * f.alarm);
      ax += (preferred - speed) * hx * 1.6;
      ay += (preferred - speed) * hy * 1.6;

      const before = Math.atan2(f.vy, f.vx);
      f.vx += ax * dt;
      f.vy += ay * dt;
      const maxSpeed = sp.maxSpeed * (1 + 1.8 * f.alarm);
      const s = Math.hypot(f.vx, f.vy);
      if (s > maxSpeed) {
        f.vx *= maxSpeed / s;
        f.vy *= maxSpeed / s;
      } else if (s < sp.minSpeed && s > 1e-3) {
        f.vx *= sp.minSpeed / s;
        f.vy *= sp.minSpeed / s;
      }
      f.turn += (angleDiff(before, Math.atan2(f.vy, f.vx)) / dt - f.turn) * Math.min(1, dt * 8);
      f.phase += dt * (7 + Math.hypot(f.vx, f.vy) * 0.12);
      f.x = clamp(f.x + f.vx * dt, -60, W + 60);
      f.y = clamp(f.y + f.vy * dt, -60, H + 60);
    }
  }

  private stepSharks(dt: number) {
    const { sharks, width: W, height: H, time } = this;
    const minSide = Math.min(W, H);
    const cxW = W / 2;
    const cyW = H / 2;

    const ahead = Math.hypot(this.drift.x, this.drift.y);
    if (this.travelling && ahead > 1) this.tripDir = { x: -this.drift.x / ahead, y: -this.drift.y / ahead };
    const want = this.travelling && ahead > 1 ? 1 : 0;
    this.tripBlend = clamp(this.tripBlend + clamp(want - this.tripBlend, -dt / 6, dt / 4), 0, 1);
    const tripBlend = this.tripBlend;
    // A trip just ended: carry on the way it was heading, into the new view toward the planet,
    // before settling back into free flight.
    const arrived = this.wasTravelling && !this.travelling;
    // A trip just began: its own route now leads the way of travel too, so while it eases into
    // formation the two pulls agree instead of fighting (which made it turn the long way round).
    const departed = !this.wasTravelling && this.travelling;
    this.wasTravelling = this.travelling;
    if (tripBlend === 0) {
      // Each dragon takes the side of the text it is already on, so none has to cross over
      // (or turn back) to reach its place; settled while free, kept for the whole trip.
      const dir = this.travelling ? this.tripDir : this.nextDir;
      const across = (sh: Shark) => (sh.nodes[0] - W / 2) * -dir.y + (sh.nodes[1] - H / 2) * dir.x;
      const order = sharks.filter((sh) => DRAGON_KINDS.has(sh.kind)).sort((a, b) => across(b) - across(a));
      order.forEach((sh, i) => this.sides.set(sh.id, i % 2 === 0 ? 1 : -1));
    }
    for (const sh of sharks) {
      const L = sh.length;
      const nodes = sh.nodes;
      if (DRAGON_KINDS.has(sh.kind)) {
        // Carried along with the scenery as the camera moves.
        for (let k = 0; k < SHARK_NODES; k++) {
          nodes[k * 2] += this.drift.x * dt;
          nodes[k * 2 + 1] += this.drift.y * dt;
        }
      }
      const hx = nodes[0];
      const hy = nodes[1];

      sh.hunger = Math.min(1, sh.hunger + dt * 0.03);

      // Momentum.
      let dx = Math.cos(sh.heading);
      let dy = Math.sin(sh.heading);

      const dragon = DRAGON_KINDS.has(sh.kind);
      if (!dragon) {
        // Wander: a slowly drifting offset on a circle ahead of the snout.
        sh.wander = clamp(sh.wander + (Math.random() - 0.5) * dt * 3.2, -1.1, 1.1);
        dx += Math.cos(sh.heading + sh.wander) * 0.45;
        dy += Math.sin(sh.heading + sh.wander) * 0.45;
      }

      // Hunt.
      if (time >= sh.retargetAt) {
        sh.target = this.findPrey(sh);
        sh.retargetAt = time + 0.45;
      }
      const t = sh.target;
      let hunting = false;
      let closing = 0;
      sh.travelSpeed = 0;
      if (dragon && departed) {
        const margin = minSide * 0.14;
        sh.routeX = clamp(hx + this.nextDir.x * minSide * 0.5, margin, W - margin);
        sh.routeY = clamp(hy + this.nextDir.y * minSide * 0.5, margin, H - margin);
        sh.routeUntil = time + 10;
      }
      if (dragon && arrived) {
        const margin = minSide * 0.14;
        sh.routeX = clamp(hx + this.tripDir.x * minSide * 0.5, margin, W - margin);
        sh.routeY = clamp(hy + this.tripDir.y * minSide * 0.5, margin, H - margin);
        sh.routeUntil = time + 8;
      }
      const side = this.sides.get(sh.id) ?? 1;
      if (dragon && tripBlend > 0) {
        // On a trip: fly forward to keep up with the view, each dragon holding a place either
        // side of the text, a little ahead of centre, so they lead the way to the next stop.
        const ux = this.tripDir.x;
        const uy = this.tripDir.y;
        // Places either side of the text and staggered, one a little ahead and one a little behind,
        // so the pair uses the screen's length as well as its width; each kept far enough in for
        // its own wings (a big dragon's span is most of the screen's height).
        const acrossRoom = Math.abs(uy) * W + Math.abs(ux) * H;
        const alongRoom = Math.abs(ux) * W + Math.abs(uy) * H;
        const lateral = side * Math.max(0, Math.min(acrossRoom * 0.3, acrossRoom / 2 - L * 0.75));
        const lead = minSide * 0.08 + side * alongRoom * 0.14;
        const slotX = clamp(cxW + ux * lead - uy * lateral, Math.min(W / 2, L * 0.8), Math.max(W / 2, W - L * 0.8));
        const slotY = clamp(cyW + uy * lead + ux * lateral, Math.min(H / 2, L * 0.75), Math.max(H / 2, H - L * 0.75));
        // Fly the way of travel, never turning round to reach a place: drift toward its side of the
        // text by angling at most ~25° off the way, and keep its place along the way by speed alone
        // (the view carries it back if it is ahead, it flies a little faster if it is behind).
        const ex = slotX - hx;
        const ey = slotY - hy;
        const along = ex * ux + ey * uy;
        const acrossD = -ex * uy + ey * ux;
        const off = clamp(acrossD / (L * 2), -0.45, 0.45);
        const vxDir = ux * Math.cos(off) - uy * Math.sin(off);
        const vyDir = uy * Math.cos(off) + ux * Math.sin(off);
        const v = Math.max(20 * this.unit, ahead / Math.max(0.5, Math.cos(off)) + clamp(along * 0.3, -60 * this.unit, 60 * this.unit + L * 0.05));
        dx += vxDir * 4 * tripBlend;
        dy += vyDir * 4 * tripBlend;
        sh.travelSpeed = v;
        sh.travelHeading = Math.atan2(vyDir, vxDir);
      }
      if (dragon && tripBlend < 1) {
        // A dragon flies with purpose: long legs across the system toward a chosen point, in
        // wide banked curves, rather than a swimmer's meander. A new leg starts on arrival.
        if (Math.hypot(sh.routeX - hx, sh.routeY - hy) < L * 0.6 || time > sh.routeUntil) this.chooseRoute(sh);
        if (!this.travelling && this.departIn < 6) {
          // About to leave: make for a point on its own lane, always ahead of where it is along the
          // way it will travel, so it eases into the lane already heading forward (it can only
          // ever be led onward, never back).
          const ux = this.nextDir.x;
          const uy = this.nextDir.y;
          const acrossRoom = Math.abs(uy) * W + Math.abs(ux) * H;
          const lateral = side * Math.max(0, Math.min(acrossRoom * 0.3, acrossRoom / 2 - L * 0.75));
          const along = (hx - cxW) * ux + (hy - cyW) * uy + minSide * 0.45;
          const mg = Math.max(L * 0.45, minSide * 0.1);
          sh.routeX = clamp(cxW + ux * along - uy * lateral, mg, W - mg);
          sh.routeY = clamp(cyW + uy * along + ux * lateral, mg, H - mg);
          sh.routeUntil = time + 1;
        }
        const rx = sh.routeX - hx;
        const ry = sh.routeY - hy;
        const d = Math.hypot(rx, ry) || 1;
        dx += (rx / d) * 1.3 * (1 - tripBlend);
        dy += (ry / d) * 1.3 * (1 - tripBlend);
      } else if (t && t.alive && sh.hunger > 0.3) {
        // Pursuit: aim at where the fish is about to be.
        const tx = t.x + t.vx * 0.35 - hx;
        const ty = t.y + t.vy * 0.35 - hy;
        const d = Math.hypot(tx, ty) || 1;
        const w = 1.4 + 2.6 * sh.hunger;
        dx += (tx / d) * w;
        dy += (ty / d) * w;
        hunting = true;
        closing = clamp(1 - d / (L * 0.9), 0, 1);
      } else {
        // Patrol: a lazy circuit around the headline.
        const rx = (hx - cxW) / (W / minSide);
        const ry = hy - cyW;
        const r = Math.hypot(rx, ry) || 1;
        const radius = sh.orbitRadius * (1 + 0.15 * Math.sin(time * 0.05 + sh.id));
        const radial = clamp((radius - r) / radius, -1, 1);
        dx += ((-ry / r) * sh.orbitDir + (rx / r) * radial * 0.9) * 0.55;
        dy += ((rx / r) * sh.orbitDir + (ry / r) * radial * 0.9) * 0.55;
      }

      if (dragon) {
        // Everything else a dragon heeds, each pull capped so none can swamp its course, and the
        // avoidance that only matters while it loiters faded out on a trip (Reynolds: summed
        // steering cancels and flips; prioritised, bounded pulls don't).
        const free = 1 - tripBlend;
        // 1. Staying in view, judged by where it will be in a few seconds (its own flight plus the
        // scenery's slide): steer toward the nearest point still in view, so it banks along the
        // edge instead of diving back toward the middle.
        const T = 2.5;
        const fx = hx + (Math.cos(sh.heading) * sh.speed + this.drift.x) * T;
        const fy = hy + (Math.sin(sh.heading) * sh.speed + this.drift.y) * T;
        const m = Math.max(L * 0.6, minSide * 0.12);
        const ix = clamp(fx, m, W - m);
        const iy = clamp(fy, m, H - m);
        const out = Math.hypot(ix - fx, iy - fy);
        if (out > 0) {
          // (Softer on a trip, where its lane already keeps it in view.)
          const w = clamp(out / (L * 0.5), 0, 1) * (4 - 2 * tripBlend);
          dx += ((ix - fx) / out) * w;
          dy += ((iy - fy) / out) * w;
        }
        // Already out: come straight back in.
        const over = Math.max(-hx, hx - W, -hy, hy - H);
        if (over > 0) {
          const toX = cxW - hx;
          const toY = cyW - hy;
          const d = Math.hypot(toX, toY) || 1;
          const w = clamp(over / (L * 0.35), 0, 1) * 3;
          dx += (toX / d) * w;
          dy += (toY / d) * w;
        }
        // 2. The other dragon: one nudge away from its nearest point, capped, and never outward.
        for (const other of sharks) {
          if (other === sh || !DRAGON_KINDS.has(other.kind)) continue;
          let best = Infinity;
          let ox = 0;
          let oy = 0;
          for (let k = 0; k < SHARK_NODES; k += 2) {
            const qx = hx - other.nodes[k * 2];
            const qy = hy - other.nodes[k * 2 + 1];
            const d = Math.hypot(qx, qy);
            if (d < best) {
              best = d;
              ox = qx;
              oy = qy;
            }
          }
          const range = (L + other.length) * 0.75 * (1 - 0.4 * tripBlend);
          if (best < range && best > 1e-3) {
            let sx = (ox / best) * (1 - best / range) * 1.5;
            let sy = (oy / best) * (1 - best / range) * 1.5;
            const mm = L * 0.6;
            if ((hx < mm && sx < 0) || (hx > W - mm && sx > 0)) sx = 0;
            if ((hy < mm && sy < 0) || (hy > H - mm && sy > 0)) sy = 0;
            dx += sx;
            dy += sy;
          }
        }
        // 3. Loitering only: keep the headline mostly clear, and arc around planets in view.
        if (free > 0) {
          let ax = 0;
          let ay = 0;
          const ex = (hx - cxW) / (W * 0.3);
          const ey = (hy - cyW) / (H * 0.16);
          const e2 = ex * ex + ey * ey;
          if (e2 < 1) {
            const e = Math.sqrt(e2) || 1e-3;
            ax += (ex / e) * (1 - e) * 2;
            ay += (ey / e) * (1 - e) * 2;
          }
          for (const o of this.obstacles) {
            const qx = hx - o.x;
            const qy = hy - o.y;
            const d = Math.hypot(qx, qy) || 1e-3;
            const range = o.r * 1.5 + L * 0.2;
            if (d < range) {
              const w = (1 - d / range) * 2;
              ax += (qx / d) * w - (qy / d) * sh.orbitDir * w * 0.7;
              ay += (qy / d) * w + (qx / d) * sh.orbitDir * w * 0.7;
            }
          }
          const a = Math.hypot(ax, ay);
          if (a > 1.5) {
            ax *= 1.5 / a;
            ay *= 1.5 / a;
          }
          dx += ax * free;
          dy += ay * free;
        }
      } else {
        // Give other sharks room.
        for (const other of sharks) {
          if (other === sh) continue;
          for (let k = 0; k < SHARK_NODES; k += 4) {
            const ox = hx - other.nodes[k * 2];
            const oy = hy - other.nodes[k * 2 + 1];
            const d = Math.hypot(ox, oy);
            const range = (L + other.length) * 0.45;
            if (d < range && d > 1e-3) {
              const w = (1 - d / range) * 3;
              dx += (ox / d) * w;
              dy += (oy / d) * w;
            }
          }
        }

        // Keep the headline mostly clear: a soft elliptical no-swim zone.
        const ex = (hx - cxW) / (W * 0.3);
        const ey = (hy - cyW) / (H * 0.16);
        const e2 = ex * ex + ey * ey;
        if (e2 < 1) {
          const e = Math.sqrt(e2) || 1e-3;
          const w = (1 - e) * (hunting ? 1 : 2.5);
          dx += (ex / e) * w;
          dy += (ey / e) * w;
        }

        // Arc around planets in view: pushed out and along, in the shark's own orbit direction.
        for (const o of this.obstacles) {
          const ox = hx - o.x;
          const oy = hy - o.y;
          const d = Math.hypot(ox, oy) || 1e-3;
          const range = o.r * 1.5 + L * 0.2;
          if (d < range) {
            const w = (1 - d / range) * 2.6;
            dx += (ox / d) * w - (oy / d) * sh.orbitDir * w * 0.7;
            dy += (oy / d) * w + (ox / d) * sh.orbitDir * w * 0.7;
          }
        }

        // Turn back once the snout leaves the frame, so bodies dip off-screen
        // now and then but the sharks never wander away for good.
        const over = Math.max(-hx, hx - W, -hy, hy - H);
        if (over > -L * 0.05) {
          const w = clamp((over + L * 0.05) / (L * 0.35), 0, 1) * 3.5;
          const toX = cxW - hx;
          const toY = cyW - hy;
          const d = Math.hypot(toX, toY) || 1;
          dx += (toX / d) * w;
          dy += (toY / d) * w;
        }
      }

      // A dragon's intent changes gradually: its steering is the sum of many pulls (route, edges,
      // the other dragon, planets, the trip) that switch on and off, and taken raw the way it
      // wants to go can flip by half a turn in a moment, so it would loop or wander. Smoothed over
      // about a second, brief pulls only bend its course.
      if (dragon) {
        const k = Math.min(1, dt * 1.2);
        sh.steerX += (dx - sh.steerX) * k;
        sh.steerY += (dy - sh.steerY) * k;
      }
      const desired = dragon ? Math.atan2(sh.steerY, sh.steerX) : Math.atan2(dy, dx);
      const fl = DRAGON_KINDS.has(sh.kind) ? FLIGHT[sh.kind as DragonKind] : null;
      // Can't pivot on the spot: the turning circle grows with speed. A dragon in a
      // folded-wing dive barely steers.
      // (On a trip the turning circle goes by the pace the trip asks for: slowed right down while
      // it comes round, a big dragon would otherwise barely turn and be carried off the screen.)
      const turnSpeed = Math.max(sh.speed, sh.travelSpeed * this.tripBlend);
      const agility = fl
        ? // (A dragon's tightest turning circle is about its own length across: no bat-like pivots.)
          Math.min(0.8 * fl.agility, turnSpeed / (L * 0.5)) * (1 - 0.5 * sh.tuck) * (1 + 0.2 * this.tripBlend)
        : Math.min(hunting ? 1.7 + closing : 0.8, sh.speed / (L * 0.22));
      let turned: number;
      if (fl) {
        // A big flyer banks into a turn and out of it: the turn rate grows with how far it has to
        // turn and builds up and eases off over about a second, instead of snapping to full rate
        // and stopping dead (which reads as sharp, mechanical cuts).
        const want = clamp(angleDiff(sh.heading, desired) * 0.9, -agility, agility);
        const ease = 0.7 * fl.agility * dt;
        sh.yawRate += clamp(want - sh.yawRate, -ease, ease);
        turned = sh.yawRate * dt;
      } else {
        const maxTurn = agility * dt;
        turned = clamp(angleDiff(sh.heading, desired), -maxTurn, maxTurn);
      }
      sh.heading += turned;
      sh.turn += (turned / dt - sh.turn) * Math.min(1, dt * 3);

      // Dragons cruise briskly enough to feel alive (about twice the swimmers' pace), still
      // slow enough to stay calm behind text.
      // On a trip the cruise rises to whatever keeping up with the view takes.
      // Bigger flyers cruise faster; set by its size in flight units, then scaled to the screen.
      const base = (30 + (L / this.unit) * 0.04) * (fl ? 1.7 : 1) * this.unit;
      const cruise = base + (Math.max(base, sh.travelSpeed / 0.95) - base) * tripBlend;
      if (fl) {
        this.flyDragon(sh, fl, cruise, dt);
      } else {
        const targetSpeed = hunting ? cruise * (1.45 + closing * 1.5) : cruise;
        sh.speed += (targetSpeed - sh.speed) * Math.min(1, dt * 1.1);
        sh.phase += dt * (2 + sh.speed / 24);
      }

      nodes[0] += Math.cos(sh.heading) * sh.speed * dt;
      nodes[1] += Math.sin(sh.heading) * sh.speed * dt;

      // Follow-the-leader spine, with a stiffness limit per joint so the
      // body bends into a C at most and never folds back on itself.
      const seg = L / (SHARK_NODES - 1);
      // Per-joint bend limit, scaled so the whole body bends as far as the original 20-joint shark.
      const maxBend = (0.16 * 19) / (SHARK_NODES - 1);
      let prevAngle = sh.heading + Math.PI;
      for (let k = 1; k < SHARK_NODES; k++) {
        const px = nodes[(k - 1) * 2];
        const py = nodes[(k - 1) * 2 + 1];
        let angle = Math.atan2(nodes[k * 2 + 1] - py, nodes[k * 2] - px);
        angle = prevAngle + clamp(angleDiff(prevAngle, angle), -maxBend, maxBend);
        nodes[k * 2] = px + Math.cos(angle) * seg;
        nodes[k * 2 + 1] = py + Math.sin(angle) * seg;
        prevAngle = angle;
      }

      // Feed.
      if (sh.hunger > 0.15) {
        const mouthR = L * 0.05 + 8;
        const mx = nodes[0];
        const my = nodes[1];
        for (const f of this.fish) {
          if (!f.alive) continue;
          if ((f.x - mx) ** 2 + (f.y - my) ** 2 < mouthR * mouthR) {
            f.alive = false;
            f.respawnAt = time + rand(3, 8);
            sh.hunger = Math.max(0, sh.hunger - 0.16);
            this.events.push({ kind: "eat", x: f.x, y: f.y });
          }
        }
      }
    }
  }

  /**
   * A dragon's wings and airspeed: long glides that slowly bleed speed, broken
   * by a few slow wingbeats whose downstrokes drive it forward, and now and
   * then a folded-wing dive that trades steering for speed (ascii-birds' stoop;
   * agent-petrel's glide-then-beat rhythm). Bigger dragons beat more slowly.
   */
  private flyDragon(sh: Shark, fl: Flight, cruise: number, dt: number) {
    if (sh.diveLeft > 0) {
      sh.diveLeft = Math.max(0, sh.diveLeft - dt);
    } else if (this.tripBlend === 0 && this.departIn > 20 && (sh.nextDive -= dt) <= 0) {
      // (No dives on a trip or as one nears: a dive's burst would overshoot its place in the formation.)
      sh.diveLeft = rand(1.4, 2.4);
      sh.nextDive = fl.diveEvery * rand(0.6, 1.4);
    }
    const diving = sh.diveLeft > 0;
    const L = sh.length;
    // Wings, from ascii-birds (FP2003): soar with the odd burst of beats, the flap eased in and out
    // rather than switched, and the beat never stopping, only slowing. (More beats on a trip.)
    const burst = Math.sin(this.time * 0.45 + sh.id * 2.1) > 1 - 2 * (fl.flapping + 0.25 * this.tripBlend);
    // Bigger birds beat slower (cube-root of length; L in flight units, not screen px, so the same
    // dragon beats alike on any screen): about half a beat a second for the hero.
    const f0 = clamp(0.52 * Math.cbrt(326.4 / (L / this.unit)), 0.42, 0.68);
    // Effort and tuck through four-pole filters, so a burst or a dive never starts or ends abruptly.
    const effort = smooth4(sh.effortF, diving ? 0 : burst ? 1 : 0, 10 * f0, dt);
    sh.flap = 0.9 * effort;
    sh.tuck = smooth4(sh.tuckF, diving ? 0.8 : 0, 20 * f0, dt);
    // The phase never resets or jumps; the beat slows a little when easing off.
    const hz = f0 * (0.9 + 0.1 * effort);
    sh.wingPhase += Math.PI * ((sh.beatHz || hz) + hz) * dt;
    sh.beatHz = hz;

    if (diving) {
      sh.speed += (cruise * 1.8 - sh.speed) * Math.min(1, dt * 1.2);
    } else {
      // (Gentler on a trip, where the cruise is the trip's pace: full surges would overshoot.)
      // Each downstroke drives it forward, in proportion to how hard it is flapping.
      const st = stroke(sh.wingPhase);
      sh.speed += cruise * 1.73 * sh.flap * (st.down ? Math.sin(Math.PI * st.s) : 0) * (1.1 - 0.7 * this.tripBlend) * dt;
      // Air drag: gliding slowly bleeds speed back toward a glide. On a trip it holds the pace
      // keeping up takes instead (wingbeats only add small surges), or it would overshoot its place.
      // Still turning to face the way ahead, it flies slowly: racing the wrong way would carry it off.
      if (sh.travelSpeed > 0) {
        // (Only really backwards: a dragon angled off course still flies at the trip's pace.)
        const facing = clamp((Math.cos(angleDiff(sh.heading, sh.travelHeading)) + 0.2) / 0.7, 0.3, 1);
        const target = cruise * 0.8 + (sh.travelSpeed * facing - cruise * 0.8) * this.tripBlend;
        sh.speed += (target - sh.speed) * Math.min(1, dt * (0.25 + 1.75 * this.tripBlend));
      }
      else sh.speed += (cruise * 0.8 - sh.speed) * Math.min(1, dt * 0.25);
    }
    sh.speed = clamp(sh.speed, cruise * (0.6 - 0.35 * this.tripBlend), cruise * 2);
    // The tail's slow S, unhurried whatever the airspeed.
    sh.phase += dt * 0.9;
  }

  /**
   * The next leg of a dragon's route: a point well inside the frame, far from where it is now
   * (so legs cross the system), and far from the other dragons and the points they are heading
   * for (so their paths rarely meet). It also stays out of the clear middle kept for text.
   */
  private chooseRoute(sh: Shark) {
    const { width: W, height: H } = this;
    const minSide = Math.min(W, H);
    // Bigger dragons keep further in, so their wings stay in view as they turn at the end of a leg.
    const margin = Math.max(minSide * 0.14, sh.length * 0.6);
    const hx = sh.nodes[0];
    const hy = sh.nodes[1];
    let best = -Infinity;
    for (let i = 0; i < 16; i++) {
      const x = rand(margin, W - margin);
      const y = rand(margin, H - margin);
      const far = Math.min(Math.hypot(x - hx, y - hy), Math.hypot(W, H) * 0.6);
      let apart = Infinity;
      for (const o of this.sharks) {
        if (o === sh || !DRAGON_KINDS.has(o.kind)) continue;
        apart = Math.min(apart, Math.hypot(x - o.nodes[0], y - o.nodes[1]), Math.hypot(x - o.routeX, y - o.routeY));
      }
      if (apart === Infinity) apart = minSide;
      const ex = (x - W / 2) / (W * 0.3);
      const ey = (y - H / 2) / (H * 0.16);
      const middle = ex * ex + ey * ey < 1 ? minSide : 0;
      // Prefer points roughly ahead, so a new leg starts with a wide bank rather than a U-turn.
      const ahead = Math.cos(angleDiff(sh.heading, Math.atan2(y - hy, x - hx)));
      // With a trip coming up, legs lean the way it will go, so the dragons are already headed
      // that way when it begins instead of turning round to catch up.
      const soon = this.departIn < 20 ? Math.cos(Math.atan2(y - hy, x - hx) - Math.atan2(this.nextDir.y, this.nextDir.x)) : 0;
      const score = far + 1.5 * Math.min(apart, minSide) - middle + 0.6 * minSide * ahead + 0.9 * minSide * soon;
      if (score > best) {
        best = score;
        sh.routeX = x;
        sh.routeY = y;
      }
    }
    sh.routeUntil = this.time + 14;
  }

  /**
   * Pick prey in the shark's forward cone, preferring close fish in sparse
   * buckets (stragglers) over fish buried in a dense school.
   */
  private findPrey(sh: Shark): Fish | null {
    const range = sh.length * 0.9 + 160;
    const hx = sh.nodes[0];
    const hy = sh.nodes[1];
    const fx = Math.cos(sh.heading);
    const fy = Math.sin(sh.heading);
    let best: Fish | null = null;
    let bestScore = Infinity;
    let currentScore = Infinity;

    for (const f of this.fish) {
      if (!f.alive) continue;
      const dx = f.x - hx;
      const dy = f.y - hy;
      const d = Math.hypot(dx, dy);
      if (d > range || d < 1e-3) continue;
      const cos = (dx * fx + dy * fy) / d;
      if (cos < 0.2) continue;
      const crowd = this.bucketCount[this.bucketOf(f.x, f.y)];
      const score = d * (1 + (1 - cos) * 0.8) * (1 + crowd * 0.07);
      if (score < bestScore) {
        bestScore = score;
        best = f;
      }
      if (f === sh.target) currentScore = score;
    }
    // Stick with the current target unless something is clearly better.
    if (sh.target && currentScore < bestScore * 1.3) return sh.target;
    return best;
  }

  private respawn() {
    const { time, width: W, height: H } = this;
    const due: Fish[] = [];
    for (const f of this.fish) if (!f.alive && f.respawnAt <= time) due.push(f);
    if (due.length === 0) return;
    if (due.length < 6 && time - this.lastSpawn < 9) return;
    this.lastSpawn = time;

    // A new school swims in from a random edge.
    const side = randInt(0, 3);
    const along = rand(0.15, 0.85);
    const x = side === 0 ? -20 : side === 1 ? W + 20 : along * W;
    const y = side === 2 ? -20 : side === 3 ? H + 20 : along * H;
    const inward = Math.atan2(H / 2 - y, W / 2 - x) + rand(-0.5, 0.5);
    const species = pickSpecies();
    const sp = SPECIES[species];
    const millDir: 1 | -1 = Math.random() < 0.5 ? 1 : -1;
    for (const f of due.slice(0, sp.schoolSize[1])) {
      f.alive = true;
      f.species = species;
      f.alarm = 0;
      f.turn = 0;
      f.millDir = millDir;
      f.x = x + rand(-1, 1) * this.perception;
      f.y = y + rand(-1, 1) * this.perception;
      f.vx = Math.cos(inward) * sp.cruise * 1.4;
      f.vy = Math.sin(inward) * sp.cruise * 1.4;
    }
  }
}
