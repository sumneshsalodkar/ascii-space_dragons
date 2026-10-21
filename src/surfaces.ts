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
  /** Earth's night side: a warm city light in this spot. */
  cityLight: boolean;
}

const out: Surface = { rgb: [0, 0, 0], cityLight: false };

const mix = (a: RGB, b: RGB, t: number): RGB => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

const OCEAN: RGB = [28, 62, 128];
const SHALLOW: RGB = [40, 92, 150];
const FOREST: RGB = [60, 96, 52];
const DESERT: RGB = [168, 142, 98];
const ICE: RGB = [226, 232, 240];
const CLOUD: RGB = [236, 238, 244];

/**
 * @param x, y, z unit vector on the sphere, body frame
 * @param t simulated days, for slowly drifting clouds
 */
export function surface(name: BodyName, x: number, y: number, z: number, t: number): Surface {
  const lat = Math.asin(clamp(z, -1, 1));
  const absLat = Math.abs(lat);
  out.cityLight = false;

  switch (name) {
    case "earth": {
      const h = fbm3(x * 2.1 + 3, y * 2.1, z * 2.1, 1);
      const land = h > 0.52;
      let rgb: RGB;
      if (land) {
        // Deserts in the subtropics, forest elsewhere.
        const dry = smoothstep(0.2, 0.32, absLat) * (1 - smoothstep(0.55, 0.7, absLat));
        rgb = mix(FOREST, DESERT, clamp(dry * 1.3 * fbm3(x * 4, y * 4, z * 4, 2) + 0.15, 0, 1));
        out.cityLight = hash3(Math.round(x * 60), Math.round(y * 60), Math.round(z * 60)) > 0.9 && absLat < 1.1;
      } else {
        rgb = mix(OCEAN, SHALLOW, smoothstep(0.46, 0.52, h));
      }
      if (absLat > 1.22 || (land && absLat > 1.05)) rgb = ICE;
      // Clouds drift a little faster than the ground turns.
      const c = fbm3(x * 3 + t * 0.002, y * 3, z * 3.4, 3);
      out.rgb = mix(rgb, CLOUD, smoothstep(0.55, 0.72, c) * 0.9);
      return out;
    }
    case "mars": {
      const n = fbm3(x * 2.4, y * 2.4, z * 2.4, 4);
      let rgb = mix([196, 102, 58], [118, 62, 42], smoothstep(0.48, 0.62, n));
      if (absLat > 1.3) rgb = [220, 214, 210];
      out.rgb = rgb;
      return out;
    }
    case "jupiter": {
      // Alternating pale zones and rust belts, warped by turbulence.
      const warp = fbm3(x * 3, y * 3, z * 9, 5) * 1.4;
      const band = Math.sin(lat * 15 + warp);
      let rgb = mix([226, 212, 182], [172, 120, 84], smoothstep(-0.2, 0.6, band));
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
      out.rgb = mix([150, 142, 134], [96, 90, 86], smoothstep(0.45, 0.7, n));
      return out;
    }
    case "moon": {
      // Dark maria at low frequency, craters at high.
      const maria = smoothstep(0.5, 0.6, fbm3(x * 1.6, y * 1.6, z * 1.6, 9));
      const crater = fbm3(x * 7, y * 7, z * 7, 10);
      out.rgb = mix(mix([176, 176, 180], [104, 104, 110], maria), [80, 80, 86], smoothstep(0.62, 0.75, crater) * 0.5);
      return out;
    }
    case "uranus": {
      const band = Math.sin(lat * 6) * 0.04;
      out.rgb = mix([164, 214, 224], [140, 196, 210], 0.5 + band);
      return out;
    }
    case "neptune": {
      const warp = fbm3(x * 2, y * 2, z * 6, 11) * 0.6;
      let rgb = mix([64, 104, 206], [48, 80, 176], 0.5 + 0.5 * Math.sin(lat * 8 + warp));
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
