/**
 * Surface colour for each body, from a unit vector in the body's own frame
 * (z along the spin axis, turning with the planet). Colours are albedo, before
 * lighting, toned down for a dark background.
 */
import { clamp, fbm3, hash3, smoothstep } from "./math";
import type { BodyName } from "./solar";

export type RGB = [number, number, number];

export interface Surface {
  rgb: RGB;
}

const out: Surface = { rgb: [0, 0, 0] };

const mix = (a: RGB, b: RGB, t: number): RGB => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

const OCEAN: RGB = [28, 62, 128];
const SHALLOW: RGB = [40, 92, 150];
const FOREST: RGB = [60, 96, 52];
const DESERT: RGB = [168, 142, 98];
const ICE: RGB = [226, 232, 240];
const CLOUD: RGB = [236, 238, 244];

/**
 * A crater, maria patch, or similar round feature, fixed to the surface:
 * a centre direction and its angular size, stored as 1 - cos(radius).
 */
interface Feature {
  x: number;
  y: number;
  z: number;
  size: number;
}

/** Scatter n features over the sphere from a seed, sizes between rMin and rMin + rSpan radians. */
function scatter(seed: number, n: number, rMin: number, rSpan: number): Feature[] {
  const out: Feature[] = [];
  for (let i = 0; i < n; i++) {
    const z = hash3(i, seed, 1) * 2 - 1;
    const a = hash3(i, seed, 2) * Math.PI * 2;
    const r = Math.sqrt(1 - z * z);
    // Many small craters, few big ones.
    const radius = rMin + rSpan * Math.pow(hash3(i, seed, 3), 2.2);
    out.push({ x: r * Math.cos(a), y: r * Math.sin(a), z, size: 1 - Math.cos(radius) });
  }
  return out;
}

const CRATERS: Partial<Record<BodyName, Feature[]>> = {
  moon: scatter(21, 46, 0.04, 0.16),
  mercury: scatter(22, 70, 0.03, 0.14),
  mars: scatter(23, 14, 0.03, 0.08),
  ganymede: scatter(25, 22, 0.05, 0.12),
  callisto: scatter(24, 60, 0.04, 0.12),
  phobos: scatter(26, 9, 0.12, 0.25),
  ceres: scatter(28, 36, 0.06, 0.12),
  vesta: scatter(29, 18, 0.08, 0.14),
  deimos: scatter(27, 7, 0.12, 0.2),
};
const MOON_MARIA = scatter(30, 7, 0.28, 0.32);
/** Direction of Stickney on Phobos, in its own frame. */
const STICKNEY: [number, number, number] = [0.8, 0.6, 0];

/**
 * Brightness multiplier from the craters under (x, y, z): a darker floor and a
 * bright raised rim. Overlapping craters keep the strongest effect.
 */
function craters(features: Feature[] | undefined, x: number, y: number, z: number, depth: number) {
  if (!features) return 1;
  let m = 1;
  for (const f of features) {
    const d = 1 - (x * f.x + y * f.y + z * f.z);
    if (d >= f.size) continue;
    const t = d / f.size;
    m = t > 0.7 ? Math.max(m, 1 + 0.26 * depth) : Math.min(m, 1 - 0.32 * depth * (1 - t * 0.5));
  }
  return m;
}

/** How deep into a soft round patch (0 outside, 1 at the centre) the point lies. */
function patches(features: Feature[], x: number, y: number, z: number) {
  let a = 0;
  for (const f of features) {
    const d = 1 - (x * f.x + y * f.y + z * f.z);
    if (d < f.size) a = Math.max(a, smoothstep(1, 0.55, d / f.size));
  }
  return a;
}

const scale = (c: RGB, k: number): RGB => [c[0] * k, c[1] * k, c[2] * k];

/**
 * @param x, y, z unit vector on the sphere, body frame
 * @param t seconds of animation, for slowly drifting clouds and bands
 */
export function surface(name: BodyName, x: number, y: number, z: number, t: number): Surface {
  const lat = Math.asin(clamp(z, -1, 1));
  const absLat = Math.abs(lat);

  switch (name) {
    case "earth": {
      const h = fbm3(x * 2.1 + 3, y * 2.1, z * 2.1, 1);
      const land = h > 0.52;
      let rgb: RGB;
      if (land) {
        // Deserts in the subtropics, forest elsewhere.
        const dry = smoothstep(0.2, 0.32, absLat) * (1 - smoothstep(0.55, 0.7, absLat));
        rgb = mix(FOREST, DESERT, clamp(dry * 1.3 * fbm3(x * 4, y * 4, z * 4, 2) + 0.15, 0, 1));
      } else {
        rgb = mix(OCEAN, SHALLOW, smoothstep(0.46, 0.52, h));
      }
      if (absLat > 1.22 || (land && absLat > 1.05)) rgb = ICE;
      // Clouds drift a little faster than the ground turns.
      const c = fbm3(x * 3 + t * 0.012, y * 3, z * 3.4 + t * 0.004, 3);
      out.rgb = mix(rgb, CLOUD, smoothstep(0.55, 0.72, c) * 0.9);
      return out;
    }
    case "mars": {
      const n = fbm3(x * 2.4, y * 2.4, z * 2.4, 4);
      // Bright butterscotch plains with darker basalt regions, as Mars looks in true colour.
      let rgb = mix([222, 132, 78], [150, 82, 54], smoothstep(0.5, 0.64, n) * 0.85);
      rgb = scale(rgb, craters(CRATERS.mars, x, y, z, 0.6));
      // Polar caps with a ragged, soft edge rather than a flat white band.
      const cap = smoothstep(1.2, 1.34, absLat + 0.08 * (fbm3(x * 6, y * 6, z * 6, 9) - 0.5));
      rgb = mix(rgb, [220, 214, 210], cap);
      out.rgb = rgb;
      return out;
    }
    case "jupiter": {
      // Belts and zones of uneven width, warped by turbulence, greying toward the poles.
      // The turbulence drifts slowly, so the belts seem to churn.
      const warp = fbm3(x * 3 + t * 0.006, y * 3, z * 9, 5) * 1.2;
      const v = 0.55 * Math.sin(lat * 11 + warp) + 0.35 * Math.sin(lat * 23 + 1.3 + warp * 0.5) + 0.2 * Math.sin(lat * 5);
      let rgb = mix([232, 218, 190], [176, 126, 92], smoothstep(-0.1, 0.75, v) * 0.85);
      rgb = mix(rgb, [150, 140, 128], smoothstep(0.95, 1.3, absLat));
      // Great Red Spot, 22° south.
      const lon = Math.atan2(y, x);
      const d = (lon / 0.32) ** 2 + ((lat + 0.384) / 0.12) ** 2;
      if (d < 1) rgb = mix(rgb, [204, 96, 62], 1 - d * d);
      out.rgb = rgb;
      return out;
    }
    case "saturn": {
      const warp = fbm3(x * 2, y * 2, z * 6, 6) * 0.8;
      const band = Math.sin(lat * 11 + warp);
      out.rgb = mix([228, 208, 156], [196, 168, 116], smoothstep(-0.3, 0.7, band));
      return out;
    }
    case "venus": {
      const n = fbm3(x * 2, y * 2, z * 5, 7);
      out.rgb = mix([226, 208, 164], [204, 178, 132], n);
      return out;
    }
    case "mercury": {
      const n = fbm3(x * 5, y * 5, z * 5, 8);
      out.rgb = scale(mix([186, 178, 168], [128, 120, 112], smoothstep(0.45, 0.7, n)), craters(CRATERS.mercury, x, y, z, 1));
      return out;
    }
    case "moon": {
      // Dark maria as broad soft patches with ragged edges, then craters on top.
      const maria = patches(MOON_MARIA, x, y, z) * (0.7 + 0.3 * fbm3(x * 4, y * 4, z * 4, 9));
      const base = mix([182, 182, 186], [98, 98, 106], smoothstep(0.3, 0.6, maria));
      out.rgb = scale(base, craters(CRATERS.moon, x, y, z, 1));
      return out;
    }
    case "io": {
      // Sulphur yellow with dark volcanic spots and orange plains.
      const n = fbm3(x * 3, y * 3, z * 3, 12);
      let rgb = mix([228, 206, 104], [206, 140, 70], smoothstep(0.45, 0.65, n));
      if (fbm3(x * 9, y * 9, z * 9, 13) > 0.7) rgb = [70, 52, 40];
      out.rgb = rgb;
      return out;
    }
    case "europa": {
      // Pale ice crossed by thin reddish cracks.
      const crack = Math.abs(fbm3(x * 4, y * 4, z * 4, 14) - 0.5) < 0.025;
      out.rgb = crack ? [158, 106, 84] : mix([222, 214, 198], [196, 184, 166], fbm3(x * 2, y * 2, z * 2, 15));
      return out;
    }
    case "ganymede": {
      const n = fbm3(x * 2.5, y * 2.5, z * 2.5, 16);
      out.rgb = scale(mix([112, 102, 92], [184, 176, 164], smoothstep(0.4, 0.6, n)), craters(CRATERS.ganymede, x, y, z, 0.7));
      return out;
    }
    case "callisto": {
      // Dark and old, peppered with bright craters.
      out.rgb = scale([96, 88, 80], craters(CRATERS.callisto, x, y, z, 1.6));
      return out;
    }
    case "titan": {
      // Thick orange haze, faintly banded.
      out.rgb = mix([214, 158, 78], [190, 128, 60], 0.5 + 0.5 * Math.sin(lat * 4));
      return out;
    }
    case "phobos": {
      // Stickney, the giant crater at one end, with a bright raised rim.
      const d = 1 - (x * STICKNEY[0] + y * STICKNEY[1] + z * STICKNEY[2]);
      const size = 1 - Math.cos(0.55);
      let k = craters(CRATERS.phobos, x, y, z, 1.4);
      if (d < size) k = d / size > 0.72 ? 1.3 : 0.58 + 0.2 * (d / size);
      // Parallel grooves raked across the far side.
      else if (x < 0.35 && Math.abs(Math.sin(y * 16 + z * 5)) < 0.22) k *= 0.74;
      const n = fbm3(x * 3, y * 3, z * 3, 17);
      out.rgb = scale(mix([158, 146, 132], [118, 108, 98], smoothstep(0.4, 0.65, n)), k);
      return out;
    }
    case "deimos": {
      // Smoother than Phobos: a blanket of dust over a few soft craters.
      const n = fbm3(x * 2.5, y * 2.5, z * 2.5, 18);
      out.rgb = scale(mix([176, 164, 148], [138, 128, 116], smoothstep(0.42, 0.66, n)), craters(CRATERS.deimos, x, y, z, 1.0));
      return out;
    }
    case "ceres": {
      // Dark and dusty, with the bright salt spots of Occator.
      const n = fbm3(x * 2.6, y * 2.6, z * 2.6, 19);
      let rgb = scale(mix([164, 158, 148], [126, 120, 112], smoothstep(0.42, 0.62, n)), craters(CRATERS.ceres, x, y, z, 1.0));
      const occ = 1 - (x * 0.6 + y * 0.75 + z * 0.3) / Math.hypot(0.6, 0.75, 0.3);
      if (occ < 0.004) rgb = [236, 236, 228];
      out.rgb = rgb;
      return out;
    }
    case "vesta": {
      // Brighter, tan-grey, with Rheasilvia's basin and central peak at the south pole.
      const n = fbm3(x * 3, y * 3, z * 3, 20);
      let rgb = scale(mix([176, 162, 140], [138, 126, 110], smoothstep(0.4, 0.64, n)), craters(CRATERS.vesta, x, y, z, 1.2));
      if (z < -0.94) rgb = scale(rgb, 1.25);
      out.rgb = rgb;
      return out;
    }
    case "uranus": {
      const band = Math.sin(lat * 6) * 0.04;
      out.rgb = mix([164, 214, 224], [140, 196, 210], 0.5 + band);
      return out;
    }
    case "neptune": {
      const warp = fbm3(x * 2, y * 2, z * 6, 11) * 0.6;
      let rgb = mix([84, 128, 232], [60, 98, 204], 0.5 + 0.5 * Math.sin(lat * 8 + warp));
      // The dark spot, and a bright companion cloud south of it.
      const lon = Math.atan2(y, x);
      if ((lon / 0.3) ** 2 + ((lat + 0.35) / 0.1) ** 2 < 1) rgb = [34, 52, 128];
      else if (((lon - 0.15) / 0.25) ** 2 + ((lat + 0.55) / 0.04) ** 2 < 1) rgb = [210, 222, 240];
      out.rgb = rgb;
      return out;
    }
  }
}

/** Saturn's rings, by distance from the centre in planet radii: brightness/opacity 0–1. */
export function ringDensity(rho: number) {
  if (rho < 1.24 || rho > 2.27) return 0;
  if (rho < 1.53) return 0.22; // C ring
  if (rho < 1.95) return 0.85 + 0.1 * Math.sin(rho * 90); // B ring
  if (rho < 2.03) return 0.04; // Cassini Division
  if (rho > 2.21 && rho < 2.215) return 0.05; // Encke Gap
  return 0.55 + 0.08 * Math.sin(rho * 70); // A ring
}

export const RING_RGB: RGB = [214, 194, 152];
