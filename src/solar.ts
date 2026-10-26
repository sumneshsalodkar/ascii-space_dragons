/**
 * The solar system: planets on real Keplerian orbits (J2000 elements, so the
 * scene opens on today's actual configuration), the Moon, the asteroid belt,
 * and a camera that drifts from one region to the next.
 *
 * Positions keep their true angles, but orbits are spaced evenly by order from
 * the Sun and sizes are on a compressed power scale; at true scale every planet
 * would be smaller than one cell. The camera looks down at the ecliptic from
 * VIEW_ELEVATION above it, so orbits read as flattened ellipses.
 *
 * Lighting is a deliberate fantasy: every body is lit by one soft key light
 * from the viewer's upper left, so each shows a full disc instead of the
 * half-lit phases the Sun's true direction would give.
 */
import { TAU, angleDiff, clamp, rand, smoothstep } from "./math";

export type PlanetName = "mercury" | "venus" | "earth" | "mars" | "jupiter" | "saturn" | "uranus" | "neptune";
export type SatelliteName = "io" | "europa" | "ganymede" | "callisto" | "titan" | "phobos" | "deimos";
export type BodyName = PlanetName | "moon" | SatelliteName;
export type Stop = PlanetName;

/** Semi-major axis (AU), eccentricity, longitude of perihelion and mean longitude at J2000 (deg), period (days). */
interface Orbit {
  a: number;
  e: number;
  peri: number;
  L0: number;
  period: number;
}

const ORBITS: Record<PlanetName, Orbit> = {
  mercury: { a: 0.387098, e: 0.20563, peri: 77.456, L0: 252.251, period: 87.969 },
  venus: { a: 0.723332, e: 0.006772, peri: 131.533, L0: 181.98, period: 224.701 },
  earth: { a: 1, e: 0.016709, peri: 102.947, L0: 100.464, period: 365.256 },
  mars: { a: 1.523679, e: 0.093405, peri: 336.041, L0: 355.453, period: 686.98 },
  jupiter: { a: 5.2026, e: 0.048498, peri: 14.753, L0: 34.404, period: 4332.59 },
  saturn: { a: 9.5549, e: 0.055546, peri: 92.432, L0: 49.944, period: 10759.22 },
  uranus: { a: 19.2184, e: 0.046381, peri: 170.964, L0: 313.232, period: 30688.5 },
  neptune: { a: 30.1104, e: 0.009456, peri: 44.971, L0: 304.88, period: 60182 },
};

/**
 * Mean radius (km), axial tilt from the orbit (deg), the ecliptic longitude the
 * north pole leans toward (deg, approximate), sidereal day (days; negative is retrograde).
 */
const PHYSICAL: Record<BodyName, { radius: number; obliquity: number; poleLon: number; day: number }> = {
  mercury: { radius: 2440, obliquity: 0.03, poleLon: 0, day: 58.65 },
  venus: { radius: 6052, obliquity: 177.4, poleLon: 32, day: -243.0 },
  earth: { radius: 6371, obliquity: 23.44, poleLon: 90, day: 0.9973 },
  moon: { radius: 1737, obliquity: 6.7, poleLon: 90, day: 27.32 },
  mars: { radius: 3390, obliquity: 25.19, poleLon: 353, day: 1.026 },
  jupiter: { radius: 69911, obliquity: 3.13, poleLon: 248, day: 0.4135 },
  saturn: { radius: 58232, obliquity: 26.73, poleLon: 79.5, day: 0.444 },
  uranus: { radius: 25362, obliquity: 97.77, poleLon: 257, day: -0.718 },
  neptune: { radius: 24622, obliquity: 28.32, poleLon: 319, day: 0.671 },
  // Moons below are tidally locked: their day is their orbit.
  io: { radius: 1822, obliquity: 0, poleLon: 0, day: 1.769 },
  europa: { radius: 1561, obliquity: 0, poleLon: 0, day: 3.551 },
  ganymede: { radius: 2634, obliquity: 0, poleLon: 0, day: 7.155 },
  callisto: { radius: 2410, obliquity: 0, poleLon: 0, day: 16.689 },
  titan: { radius: 2575, obliquity: 0, poleLon: 0, day: 15.945 },
  phobos: { radius: 11, obliquity: 0, poleLon: 0, day: 0.3189 },
  deimos: { radius: 6, obliquity: 0, poleLon: 0, day: 1.263 },
};

/**
 * Moons other than our own, orbiting in their planet's equatorial plane.
 * Distance is drawn in planet radii (compressed, like everything else);
 * periods are real but slowed by MOON_SLOWDOWN, or Phobos would lap Mars in a second.
 */
const SATELLITES: Record<SatelliteName, { parent: PlanetName; distance: number; lumpy: boolean; minRows?: number }> = {
  io: { parent: "jupiter", distance: 1.75, lumpy: false },
  europa: { parent: "jupiter", distance: 2.2, lumpy: false },
  ganymede: { parent: "jupiter", distance: 2.7, lumpy: false },
  callisto: { parent: "jupiter", distance: 3.3, lumpy: false },
  titan: { parent: "saturn", distance: 3.0, lumpy: false },
  // Mars's captured rocks are drawn big enough for their shapes and craters to read.
  phobos: { parent: "mars", distance: 2.4, lumpy: true, minRows: 2.8 },
  deimos: { parent: "mars", distance: 3.5, lumpy: true, minRows: 2.3 },
};
const MOON_SLOWDOWN = 20;
/**
 * Moon radius in cell rows: a floor plus a term in the moon's true size (relative
 * to our Moon), so the large moons read as shapes (phoon's smallest legible moon
 * is about 6 rows tall) and still differ visibly: Ganymede over Europa, say.
 */
const MOON_ROWS_FLOOR = 1.5;
const MOON_ROWS_PER_MOON = 1.6;
/** Our own Moon's radius in rows, large enough for its maria and craters to read. */
const LUNA_ROWS = 3.1;

const BELT_INNER = 2.15;
const BELT_OUTER = 3.3;
/**
 * Rocks in the belt. Far more than the real belt shows a passer-by (its rocks are typically a
 * million km apart), as with the moons' sizes: enough to read as a band when crossing it.
 */
const BELT_COUNT = 30000;
/** A belt rock's composition, by the main spectral classes: carbon-dark, stony, metallic. */
export const ASTEROID_TYPES = ["C", "S", "M"] as const;

/** Simulated days per real second. A year takes about 24 minutes. */
const DAYS_PER_SECOND = 0.25;
/**
 * Spin is slowed this many times past the orbital clock: at the true rate
 * Jupiter would turn every two seconds and read as flicker.
 */
const SPIN_SLOWDOWN = 30;

const VIEW_ELEVATION = (28 * Math.PI) / 180;
export const SIN_E = Math.sin(VIEW_ELEVATION);
export const COS_E = Math.cos(VIEW_ELEVATION);

/**
 * Saturn's spin axis, fixed relative to the viewer so the rings always show
 * open by RING_OPENING and rolled by RING_ROLL. Its real axis would leave them
 * close to edge-on for years at a time, as they are now (they crossed edge-on in 2025).
 */
const RING_OPENING = (22 * Math.PI) / 180;
const RING_ROLL = (-14 * Math.PI) / 180;
const SATURN_POLE: [number, number, number] = (() => {
  const v = Math.sin(RING_OPENING);
  const u = Math.cos(RING_OPENING) * Math.cos(RING_ROLL);
  const r = Math.cos(RING_OPENING) * Math.sin(RING_ROLL);
  return [r, u * SIN_E - v * COS_E, u * COS_E + v * SIN_E];
})();

/** The key light, in the camera frame: mostly from the viewer, raised and to the left. */
const KEY_LIGHT: [number, number, number] = (() => {
  // Screen basis: right (1,0,0), up (0,sinE,cosE), toward viewer (0,-cosE,sinE).
  const r = -0.38;
  const u = 0.42;
  const v = 0.82;
  const x = r;
  const y = u * SIN_E - v * COS_E;
  const z = u * COS_E + v * SIN_E;
  const len = Math.hypot(x, y, z);
  return [x / len, y / len, z / len];
})();

/**
 * Orbit spacing is by order, not distance: each planet (and the belt's middle)
 * gets the next evenly spaced ring, so neighbours never crowd. Distances in
 * between are interpolated in log AU, which keeps eccentric orbits and the belt smooth.
 */
const SLOTS_AU = [0.387, 0.723, 1, 1.524, 2.7, 5.2, 9.54, 19.19, 30.07];
/**
 * Each ring's distance from the Sun in gaps. The giants sit further apart than
 * the inner planets: their moon systems are wider than one gap, and at even
 * spacing Jupiter's moons crowded into the next ring in.
 */
const SLOT_POS = [1, 2, 3, 4, 5, 6.8, 8.4, 9.7, 10.9];
/** Gap between neighbouring rings, as a fraction of the viewport's long side. */
const SLOT_GAP = 0.55;
/** Planet radius in cell rows for an Earth-sized body, and how hard sizes are compressed. */
const EARTH_ROWS = 4.6;
const MIN_PLANET_ROWS = 4.2;
const SIZE_EXPONENT = 0.4;
/** The Moon's drawn distance, in Earth radii (the true figure is about 60). */
const MOON_DISTANCE = 3.8;

/**
 * Itinerary, Sun outward; the camera walks it there and back. Every planet is a stop, Mercury
 * and Venus included; a session still opens at Earth. The belt isn't a stop: the camera
 * crosses it between Mars and Jupiter.
 */
const STOPS: Stop[] = ["mercury", "venus", "earth", "mars", "jupiter", "saturn", "uranus", "neptune"];
const DWELL: [number, number] = [300, 600];
/**
 * Travel between stops takes time in proportion to the distance flown (px of
 * camera path per second), within these bounds, so a short hop doesn't crawl
 * through empty space and a long one doesn't whip past everything.
 */
const TRAVEL_SPEED = 240;
const TRAVEL_MIN = 15;
const TRAVEL_MAX = 45;

const J2000 = Date.UTC(2000, 0, 1, 12);
const DEG = Math.PI / 180;

export interface Body {
  name: BodyName;
  /** Screen centre and radius in px. */
  x: number;
  y: number;
  r: number;
  /** Larger is farther from the viewer; bodies draw far to near. */
  depth: number;
  /** Unit vector toward the key light, in the camera frame (x right, y away, z up). */
  light: [number, number, number];
  /** Unit spin axis in the camera frame. */
  pole: [number, number, number];
  /** A fixed inertial direction (the vernal equinox) in the camera frame, to anchor longitude. */
  ref: [number, number, number];
  spin: number;
  visible: boolean;
  /** Irregular silhouette (small captured moons), tumbling with the spin. */
  lumpy: boolean;
  /** Centre in the camera frame, px: x right, y away, z up. */
  pos: [number, number, number];
}

export interface Asteroid {
  a: number;
  angle: number;
  /** Rad/day. */
  rate: number;
  lift: number;
  size: number;
  /** Spectral class (index into ASTEROID_TYPES), tumble rate (rad/s) and outline seed. */
  kind: number;
  spin: number;
  seed: number;
}

export interface SolarOptions {
  /** Start the camera here. */
  focus?: Stop;
  /** Debug: hold the camera on any planet, including ones that aren't stops (Mercury, Venus). */
  look?: PlanetName;
  /** Multiplies the clock. */
  speed?: number;
  /** Stay on the first stop. */
  hold?: boolean;
  /** Seconds at each stop, instead of 5–10 minutes. */
  dwell?: number;
}

/** A fixed starting angle per moon, so they don't all line up at J2000. */
function hashAngle(name: string) {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) | 0;
  return ((h >>> 0) % 6283) / 1000;
}

/** Solve Kepler's equation and return heliocentric (x, y) in AU. */
function heliocentric(o: Orbit, days: number) {
  const M = (o.L0 - o.peri) * DEG + (TAU * days) / o.period;
  let E = M;
  for (let k = 0; k < 6; k++) E -= (E - o.e * Math.sin(E) - M) / (1 - o.e * Math.cos(E));
  const nu = 2 * Math.atan2(Math.sqrt(1 + o.e) * Math.sin(E / 2), Math.sqrt(1 - o.e) * Math.cos(E / 2));
  const r = o.a * (1 - o.e * Math.cos(E));
  const theta = nu + o.peri * DEG;
  return { r, theta };
}

export class SolarSystem {
  bodies: Body[];
  belt: Asteroid[] = [];
  /** Sun position on screen (usually off the left edge). */
  sunX = 0;
  sunY = 0;
  /** Gap between neighbouring orbit rings in px, from the viewport. */
  scale = 1;
  /** How fast the scenery slides across the screen as the camera moves (px/s). */
  driftX = 0;
  driftY = 0;

  private days: number;
  private speed: number;
  private hold: boolean;
  private dwell?: number;
  private look?: PlanetName;
  private width = 0;
  private height = 0;
  private rowHeight = 18;

  // Camera: the point at screen centre is at radius camR (px, orbit scale), angle camAngle.
  private camR = 0;
  private camAngle = 0;
  private stop: number;
  private direction = 1;
  private dwellLeft: number;
  private travel = 0;
  private travelTime = 1;
  private fromR = 0;
  private fromAngle = 0;
  /** The target's angle, unwrapped to stay continuous with fromAngle while it moves. */
  private toAngle = 0;

  constructor(options: SolarOptions = {}) {
    this.days = (Date.now() - J2000) / 86400000;
    this.speed = options.speed ?? 1;
    this.hold = options.hold ?? false;
    this.dwell = options.dwell;
    this.stop = Math.max(0, STOPS.indexOf(options.focus ?? "earth"));
    this.look = options.look;
    if (this.look) this.hold = true;
    this.dwellLeft = this.nextDwell();
    this.bodies = (Object.keys(PHYSICAL) as BodyName[]).map((name) => ({
      name,
      x: 0,
      y: 0,
      r: 0,
      depth: 0,
      light: [1, 0, 0],
      pole: [0, 0, 1],
      ref: [1, 0, 0],
      spin: 0,
      visible: false,
      lumpy: name in SATELLITES && SATELLITES[name as SatelliteName].lumpy,
      pos: [0, 0, 0],
    }));
    // The belt has its own seeded random numbers, so it is the same belt every time and adding
    // rocks never changes anything else the scene draws at random (the dragons' starts included).
    let x = 0x2545f491;
    const rnd = () => {
      x ^= x << 13;
      x ^= x >>> 17;
      x ^= x << 5;
      return (x >>> 0) / 4294967296;
    };
    for (let i = 0; i < BELT_COUNT; i++) {
      // Denser toward the middle of the belt.
      const a = BELT_INNER + (BELT_OUTER - BELT_INNER) * (0.5 + 0.5 * (rnd() + rnd() - 1));
      const k = rnd();
      this.belt.push({
        a,
        angle: rnd() * TAU,
        rate: TAU / (365.256 * Math.pow(a, 1.5)),
        // Height above the orbital plane as a share of the orbit's radius: the belt's orbits are
        // tilted about 10° on average (some past 20°), so it is a thick ring, not a line.
        lift: (rnd() + rnd() + rnd() - 1.5) * 0.5,
        size: Math.pow(rnd(), 4),
        // Roughly the belt's mix: mostly dark carbon rock, stony ones common, metallic rare
        // (stony ones crowd the inner belt, dark ones the outer).
        kind: k < 0.12 ? 2 : k < 0.12 + 0.55 * clamp((3.0 - a) / 0.9, 0.15, 0.85) ? 1 : 0,
        spin: (rnd() - 0.5) * 0.6,
        seed: rnd() * 1000,
      });
    }
  }

  resize(width: number, height: number, rowHeight: number) {
    this.width = width;
    this.height = height;
    this.rowHeight = rowHeight;
    this.scale = SLOT_GAP * Math.max(width, height);
    const target = this.stopPose(this.stop);
    if (this.camR === 0) {
      this.camR = target.r;
      this.camAngle = target.angle;
    }
    this.place();
  }

  /** Radius on screen for a heliocentric distance in AU: ring k sits at k gaps, Mercury at 1. */
  orbitRadius(au: number) {
    if (au <= SLOTS_AU[0]) return (this.scale * SLOT_POS[0] * au) / SLOTS_AU[0];
    let i = 1;
    while (i < SLOTS_AU.length - 1 && au > SLOTS_AU[i]) i++;
    const a = Math.log(SLOTS_AU[i - 1]);
    const b = Math.log(SLOTS_AU[i]);
    return this.scale * (SLOT_POS[i - 1] + (SLOT_POS[i] - SLOT_POS[i - 1]) * ((Math.log(au) - a) / (b - a)));
  }

  step(dt: number) {
    if (this.width === 0) return;
    this.days += dt * DAYS_PER_SECOND * this.speed;
    for (const a of this.belt) a.angle += a.rate * dt * DAYS_PER_SECOND * this.speed;
    const r0 = this.camR;
    const a0 = this.camAngle;
    this.moveCamera(dt);
    // Where the point that was at screen centre has moved to.
    if (dt > 0 && r0 > 0) {
      const ang = a0 - this.camAngle;
      this.driftX = (r0 * Math.cos(ang) - this.camR) / dt;
      this.driftY = (-r0 * Math.sin(ang) * SIN_E) / dt;
    }
    this.place();
  }

  /** Whether the camera is on a trip between stops. */
  get travelling() {
    return this.travel > 0;
  }

  /** Seconds until the camera leaves for the next stop (Infinity when it holds). */
  get departIn() {
    return this.travel > 0 || this.hold ? Infinity : this.dwellLeft;
  }

  /** The way the camera will head on screen when it leaves for the next stop (unit vector). */
  nextDirection() {
    const dir = this.stop + this.direction < 0 || this.stop + this.direction >= STOPS.length ? -this.direction : this.direction;
    // The camera sets off along its path (radius and angle eased together), which curves round
    // the Sun: its first motion, not the straight line to the planet, is the way the view heads.
    const to = this.stopPose(this.stop + dir);
    const dR = to.r - this.camR;
    const dA = angleDiff(this.camAngle, to.angle);
    const x = dR;
    const y = -this.camR * dA * SIN_E;
    const d = Math.hypot(x, y) || 1;
    return { x: x / d, y: y / d };
  }

  private nextDwell() {
    return this.dwell ?? rand(DWELL[0], DWELL[1]);
  }

  private stopPose(i: number) {
    const s = this.look ?? STOPS[i];
    const h = heliocentric(ORBITS[s], this.days);
    return { r: this.orbitRadius(h.r), angle: h.theta };
  }

  private moveCamera(dt: number) {
    if (this.travel > 0) {
      this.travel = Math.max(0, this.travel - dt);
      const k = smoothstep(0, 1, 1 - this.travel / this.travelTime);
      const to = this.stopPose(this.stop);
      // Follow the target in small steps: measuring the whole way each frame would flip
      // to the other way round the Sun whenever the gap crossed 180°, and the view would jump.
      this.toAngle += angleDiff(this.toAngle, to.angle);
      this.camR = this.fromR + (to.r - this.fromR) * k;
      this.camAngle = this.fromAngle + (this.toAngle - this.fromAngle) * k;
      return;
    }
    const pose = this.stopPose(this.stop);
    this.camR = pose.r;
    this.camAngle = Math.atan2(Math.sin(pose.angle), Math.cos(pose.angle));
    if (this.hold) return;
    this.dwellLeft -= dt;
    if (this.dwellLeft > 0) return;
    // Walk outward to Neptune, then back in to Mercury, one stop at a time.
    if (this.stop + this.direction < 0 || this.stop + this.direction >= STOPS.length) this.direction *= -1;
    this.fromR = this.camR;
    this.fromAngle = this.camAngle;
    this.stop += this.direction;
    const to = this.stopPose(this.stop);
    this.toAngle = this.fromAngle + angleDiff(this.fromAngle, to.angle);
    const path = Math.hypot(to.r - this.fromR, ((to.r + this.fromR) / 2) * (this.toAngle - this.fromAngle));
    this.travelTime = clamp(path / TRAVEL_SPEED, TRAVEL_MIN, TRAVEL_MAX);
    this.travel = this.travelTime;
    this.dwellLeft = this.nextDwell();
  }

  /** Camera-frame point (px) to screen: x right, y away from the viewer, z up. */
  private project(x: number, y: number, z: number) {
    return {
      sx: this.width / 2 + x - this.camR,
      sy: this.height / 2 - y * SIN_E - z * COS_E,
      depth: y * COS_E - z * SIN_E,
    };
  }

  /**
   * How deep in the asteroid belt the view is: 0 outside, rising to 1 through its middle (its
   * rocks crowd toward the middle), for the field of rocks the dragons fly through.
   */
  get beltDensity() {
    const r = this.camR;
    const a = this.orbitRadius(BELT_INNER);
    const b = this.orbitRadius(BELT_OUTER);
    const w = (b - a) * 0.25;
    return smoothstep(a - w, a + w, r) * (1 - smoothstep(b - w, b + w, r)) * (0.55 + 0.45 * Math.sin(Math.PI * clamp((r - a) / (b - a), 0, 1)));
  }

  /** Screen position of a belt asteroid. */
  asteroidScreen(a: Asteroid) {
    const r = this.orbitRadius(a.a);
    const ang = a.angle - this.camAngle;
    return this.project(r * Math.cos(ang), r * Math.sin(ang), a.lift * r * 0.33);
  }

  private place() {
    const { width: W, height: H } = this;
    const sun = this.project(0, 0, 0);
    this.sunX = sun.sx;
    this.sunY = sun.sy;

    for (const b of this.bodies) {
      if (!(b.name in ORBITS)) continue;
      const h = heliocentric(ORBITS[b.name as PlanetName], this.days);
      const r = this.orbitRadius(h.r);
      const ang = h.theta - this.camAngle;
      this.setBody(b, r * Math.cos(ang), r * Math.sin(ang), 0);
    }
    const byName = (name: BodyName) => this.bodies.find((b) => b.name === name)!;

    const earth = byName("earth");
    const moon = byName("moon");
    {
      // Placed by the synodic month from a known new moon, so it sits where it really is relative to the Sun.
      const sunAngle = Math.atan2(-earth.pos[1], -earth.pos[0]);
      const synodic = 29.5306;
      // Days since the new moon of 6 Jan 2000, 18:14 UTC.
      const sinceNew = ((((this.days - 5.26) % synodic) + synodic) % synodic) / synodic;
      const ang = sunAngle + sinceNew * TAU;
      const d = MOON_DISTANCE * earth.r;
      this.setBody(moon, earth.pos[0] + d * Math.cos(ang), earth.pos[1] + d * Math.sin(ang), 0);
      // Tidally locked: it turns once per orbit, keeping one face toward Earth.
      moon.spin = ang + this.camAngle;
    }

    for (const name of Object.keys(SATELLITES) as SatelliteName[]) {
      const sat = SATELLITES[name];
      const m = byName(name);
      const parent = byName(sat.parent);
      // Orbit in the parent's equatorial plane, measured from the equinox direction.
      const p = parent.pole;
      const rd = parent.ref[0] * p[0] + parent.ref[1] * p[1] + parent.ref[2] * p[2];
      let e1 = [parent.ref[0] - rd * p[0], parent.ref[1] - rd * p[1], parent.ref[2] - rd * p[2]];
      const el = Math.hypot(e1[0], e1[1], e1[2]) || 1;
      e1 = [e1[0] / el, e1[1] / el, e1[2] / el];
      const e2 = [p[1] * e1[2] - p[2] * e1[1], p[2] * e1[0] - p[0] * e1[2], p[0] * e1[1] - p[1] * e1[0]];
      const ang = (TAU * this.days) / (PHYSICAL[name].day * MOON_SLOWDOWN) + hashAngle(name);
      const d = sat.distance * parent.r;
      const c = Math.cos(ang) * d;
      const s = Math.sin(ang) * d;
      this.setBody(m, parent.pos[0] + c * e1[0] + s * e2[0], parent.pos[1] + c * e1[1] + s * e2[1], parent.pos[2] + c * e1[2] + s * e2[2]);
      const rows = sat.minRows ?? MOON_ROWS_FLOOR + MOON_ROWS_PER_MOON * (PHYSICAL[name].radius / PHYSICAL.moon.radius);
      m.r = this.rowHeight * rows;
      m.spin = ang;
    }

    for (const b of this.bodies) {
      const margin = b.r * (b.name === "saturn" ? 2.4 : 1.1);
      b.visible = b.x > -margin && b.x < W + margin && b.y > -margin && b.y < H + margin;
    }
  }

  private setBody(b: Body, x: number, y: number, z: number) {
    const p = this.project(x, y, z);
    const phys = PHYSICAL[b.name];
    b.pos = [x, y, z];
    b.x = p.sx;
    b.y = p.sy;
    b.depth = p.depth;
    // Small planets (Mercury, Mars) are floored so their surfaces have room for detail.
    const floor =
      b.name in ORBITS ? MIN_PLANET_ROWS : b.name === "moon" ? LUNA_ROWS : 0;
    b.r = this.rowHeight * Math.max(floor, EARTH_ROWS * Math.pow(phys.radius / PHYSICAL.earth.radius, SIZE_EXPONENT));
    b.light = KEY_LIGHT;
    // Spin axes stay fixed in space while the camera turns, tilted by the obliquity.
    if (b.name === "saturn") {
      b.pole = SATURN_POLE;
    } else {
      const ob = phys.obliquity * DEG;
      const az = phys.poleLon * DEG - this.camAngle;
      b.pole = [Math.sin(ob) * Math.cos(az), Math.sin(ob) * Math.sin(az), Math.cos(ob)];
    }
    b.ref = [Math.cos(-this.camAngle), Math.sin(-this.camAngle), 0];
    b.spin = ((this.days / phys.day) * TAU) / SPIN_SLOWDOWN;
  }

  /** Brightness of the Sun's glow at the current stop: strongest near Earth, faint by Neptune. */
  sunGlow() {
    return clamp(1.25 * (this.orbitRadius(1) / Math.max(this.camR, 1)), 0.15, 1);
  }
}
