/**
 * Draws the World as a grid of ASCII cells:
 *   1. a black cell grid with drifting interplanetary dust
 *   2. a wake field that diffuses where things fly, lighting the dust blue
 *   3. parallax star layers, one glyph per cell, tinted by star colour
 *   4. the Sun's glow, the asteroid belt, and sunlit planets (see bodies.ts)
 *   5. fish as minimal ASCII dashes, one per cell, glinting on hard turns
 *   6. sharks rasterised cell-by-cell with supersampled edges: grey blocks
 *      shaded by the light, dense glyphs, and shimmering accent colours
 */
import { BodyLayer } from "./bodies";
import { BeltField, FRONT_DEPTH, type NearRock } from "./beltfield";
import { SkyEvents } from "./events";
import { FineSky } from "./finesky";
import { DRAGON_REACH, EYE_S, Part, SHOULDER, WING_SPAN, WING_TIP, bodyHalfWidth, dragonHalfWidth, dragonSway, sampleDragonBody, sampleWing, type DragonHit } from "./dragon";
import { clamp, hash3, smoothstep } from "./math";
import { SolarSystem, type Asteroid, type SolarOptions } from "./solar";
import { DUST_RGB, STAR_RGB, Space } from "./space";
import { SHARK_NODES, wingLift, wingReach, type Shark, type SharkKind, type World } from "./world";

const ALPHA_LEVELS = 6;
const FISH_ALPHAS = [0.28, 0.42, 0.58, 0.74, 0.9];

// Dot colour classes: blue, green, red, pale; the last entry is the wake,
// a cool blue glow in the dust where something has just flown through.
const DOT_RGB: [number, number, number][] = [
  [48, 52, 235],
  [52, 205, 60],
  [228, 50, 44],
  [190, 212, 255],
  [130, 170, 255],
];

/** Alpha steps for stars and dust, so each (colour, step) is one cached fillStyle. */
const SPACE_LEVELS = 10;
const DOT_BASE_ALPHA = [1, 1, 1, 1, 1];
const WAKE = DOT_RGB.length - 1;

const ACCENTS = ["#e0892c", "#e03a32", "#b44ae0", "#33c8cc", "#3cb54a", "#3150e8", "#d9c14a"];

// Sparse glyphs on bright skin, dense glyphs in shadow, so the texture
// reinforces the shading instead of fighting it.
const SKIN_RAMP = ":;t%SX8#@";
const FIN_GLYPHS = "%;tS:";
const RIDGE_GLYPHS = "@8%";
const EDGE_HEAVY = ":;";
const EDGE_LIGHT = ".',`";


const FLAG_BODY = 1;
const FLAG_EDGE = 2;
const FLAG_FIN = 3;
const FLAG_RIDGE = 4;
const FLAG_EYE = 5;
/** Dark skin markings: tiger bars, zebra-shark spots. */
const FLAG_MARK = 6;
const MARK_GLYPHS = "#%@";
/** Dragon parts. */
const FLAG_HORN = 7;
const FLAG_WING = 8;
const FLAG_BONE = 9;
/** A dragon's jaw line, with pale teeth. */
const FLAG_JAW = 10;
const WING_GLYPHS = ".:'";
/**
 * Dragon hide, sparse to dense ink: scale-shaped glyphs instead of the sharks'
 * skin ramp, so the texture reads as scales without drawing scales smaller than a cell.
 */
const SCALE_RAMP = ":^nmwM#";
/** Debug: ?silhouette draws every dragon in one flat colour, to check the shape reads. */
const SILHOUETTE = typeof location !== "undefined" && new URLSearchParams(location.search).has("silhouette");
const HORN_GLYPHS = "^'";
/** Bone strokes by direction on screen: horizontal, falling, vertical, rising (y down). After ascii-birds. */
const STROKE_GLYPHS = ["-", "\\", "|", "/"];
const NO_STROKE = 255;
const BONE_GLYPHS = "=%";
/** Dragons glint in ember colours rather than the sharks' rainbow. */
const EMBERS = ["#ffb347", "#ff6a3d", "#ffd27a", "#ff8c42"];
/** Interior dragon cells that catch a glint at any moment; the sharks use about 13%. */
const DRAGON_SPARKLE = 0.015;
/** Glints on the hide are pale starlight, so they read like the stars around the dragon, not sparks. */
const STARLIGHT = ["#f4f1e8", "#e8eef8", "#fbfaf5"];
/** The dragons' hide tint: warm ivory in the light, falling to charcoal in shadow. */
const IVORY: [number, number, number] = [1.0, 0.96, 0.86];
/** Dragons farther than this (depth) are drawn as simplified silhouettes: no hide texture or glints. */
const DISTANT = 0.75;

// Sub-cell sample offsets for anti-aliased silhouettes.
const SUBSAMPLES = [0.25, 0.3, 0.75, 0.3, 0.25, 0.72, 0.75, 0.72];

/** Classic top-down half-width at s ∈ [0, 1] (snout → tail), as a fraction of length. */
function classicHalfWidth(s: number) {
  if (s < 0.13) return 0.09 * Math.pow(Math.sin(((s / 0.13) * Math.PI) / 2), 0.95);
  if (s < 0.3) return 0.09 + 0.016 * smoothstep(0.13, 0.3, s);
  if (s < 0.84) return 0.019 + 0.087 * Math.pow(1 - (s - 0.3) / 0.54, 1.25);
  const k = (s - 0.84) / 0.16;
  return 0.019 * (1 - k) + 0.012 * Math.sin(k * Math.PI);
}

/** Body outline and fin layout per species. All values are fractions of length. */
interface SharkShape {
  halfWidth: (s: number) => number;
  /** Pectoral fin: leading root, trailing root, tip position along the body, and reach. */
  pectoral: [number, number, number, number];
  /** Notched (falcate) trailing edge on the pectorals. */
  falcate: boolean;
  /** Pelvic fins: leading root, trailing root, tip, reach. */
  pelvic: [number, number, number, number];
  /** Forked caudal fin reach, or 0 when the tail is a ribbon (zebra shark). */
  caudal: number;
  dorsal: [number, number];
  secondDorsal: [number, number];
  /**
   * Hammerheads' cephalofoil: half-span, how far its tips sweep back, its depth, and the
   * notch in the middle of the front edge. All fractions of length; absent for other sharks.
   */
  head?: { span: number; sweep: number; depth: number; notch: number };
  /** null when the eyes sit somewhere else (hammerhead: on the cephalofoil tips). */
  eye: [number, number] | null;
  gills: [number, number];
  /** Skin colour multipliers (r, g, b). */
  tint: [number, number, number];
  /** Drawn by dragon.ts instead of the fin layout above. */
  dragon?: true;
}

/** A dragon in the SHAPES table: only its outline and colour matter; fins come from dragon.ts. */
function dragonShape(tint: [number, number, number]): SharkShape {
  return {
    halfWidth: dragonHalfWidth,
    pectoral: [0, 0, 0, 0],
    falcate: false,
    pelvic: [0, 0, 0, 0],
    caudal: 0,
    dorsal: [0, 0],
    secondDorsal: [0, 0],
    eye: null,
    gills: [0, 0],
    tint,
    dragon: true,
  };
}

const SHAPES: Record<SharkKind, SharkShape> = {
  classic: {
    halfWidth: classicHalfWidth,
    pectoral: [0.15, 0.43, 0.55, 0.26],
    falcate: true,
    pelvic: [0.57, 0.65, 0.69, 0.085],
    caudal: 0.085,
    dorsal: [0.33, 0.47],
    secondDorsal: [0.71, 0.76],
    eye: [0.1, 0.14],
    gills: [0.19, 0.29],
    tint: [0.92, 0.97, 1.05],
  },
  // Slim neck under a wide, swept-back cephalofoil (drawn in sampleShark),
  // tall first dorsal, long upper tail lobe. Bronze-olive grey.
  hammerhead: {
    halfWidth: (s) => {
      if (s < 0.06) return 0.045;
      if (s < 0.3) return 0.045 + 0.061 * smoothstep(0.06, 0.3, s);
      return classicHalfWidth(s) * 0.92;
    },
    head: { span: 0.17, sweep: 0.035, depth: 0.09, notch: 0 },
    pectoral: [0.17, 0.4, 0.5, 0.22],
    falcate: true,
    pelvic: [0.56, 0.63, 0.67, 0.075],
    caudal: 0.11,
    dorsal: [0.28, 0.44],
    secondDorsal: [0.7, 0.74],
    eye: null,
    gills: [0.16, 0.26],
    tint: [0.96, 0.98, 0.9],
  },
  // Blunt, square snout on a heavy body; barred back. Warm grey-brown.
  tiger: {
    halfWidth: (s) => {
      if (s < 0.13) return 0.1 * Math.pow(Math.sin(((s / 0.13) * Math.PI) / 2), 0.45);
      if (s < 0.3) return 0.1 + 0.014 * smoothstep(0.13, 0.3, s);
      if (s < 0.84) return 0.019 + 0.095 * Math.pow(1 - (s - 0.3) / 0.54, 1.2);
      const k = (s - 0.84) / 0.16;
      return 0.019 * (1 - k) + 0.012 * Math.sin(k * Math.PI);
    },
    pectoral: [0.15, 0.42, 0.53, 0.25],
    falcate: true,
    pelvic: [0.57, 0.65, 0.69, 0.085],
    caudal: 0.095,
    dorsal: [0.33, 0.46],
    secondDorsal: [0.71, 0.75],
    eye: [0.08, 0.12],
    gills: [0.19, 0.28],
    tint: [1.02, 0.95, 0.84],
  },
  // Short rounded head, body done by half-length, then a long ribbon of a
  // tail fin. Broad rounded pectorals, spotted sandy skin.
  zebra: {
    halfWidth: (s) => {
      if (s < 0.1) return 0.075 * Math.pow(Math.sin(((s / 0.1) * Math.PI) / 2), 0.7);
      if (s < 0.28) return 0.075 + 0.025 * smoothstep(0.1, 0.28, s);
      if (s < 0.55) return 0.022 + 0.078 * Math.pow(1 - (s - 0.28) / 0.27, 1.1);
      const k = (s - 0.55) / 0.45;
      return 0.022 * (1 - k * k) + 0.012 * Math.sin(k * Math.PI);
    },
    pectoral: [0.12, 0.3, 0.36, 0.19],
    falcate: false,
    pelvic: [0.42, 0.48, 0.51, 0.065],
    caudal: 0,
    dorsal: [0.36, 0.44],
    secondDorsal: [0.49, 0.53],
    eye: [0.06, 0.09],
    gills: [0.13, 0.2],
    tint: [1.08, 0.97, 0.74],
  },
  // Great hammerhead: a broader, nearly straight-edged cephalofoil with a notch at the centre,
  // a towering sickle first dorsal (drawn long and bright from above), and a cooler slate skin.
  greathammer: {
    halfWidth: (s) => {
      if (s < 0.05) return 0.04;
      if (s < 0.3) return 0.04 + 0.07 * smoothstep(0.05, 0.3, s);
      return classicHalfWidth(s) * 0.95;
    },
    head: { span: 0.21, sweep: 0.006, depth: 0.085, notch: 0.014 },
    pectoral: [0.16, 0.38, 0.49, 0.24],
    falcate: true,
    pelvic: [0.55, 0.62, 0.67, 0.085],
    caudal: 0.13,
    dorsal: [0.24, 0.45],
    secondDorsal: [0.68, 0.74],
    eye: null,
    gills: [0.15, 0.25],
    tint: [0.86, 0.93, 1.02],
  },
  // Shortfin mako: a long conical snout, a torpedo body that narrows hard to the tail stalk,
  // and a tall crescent tail. Metallic indigo back.
  mako: {
    halfWidth: (s) => {
      if (s < 0.17) return 0.088 * Math.pow(Math.sin(((s / 0.17) * Math.PI) / 2), 1.5);
      if (s < 0.32) return 0.088 + 0.012 * smoothstep(0.17, 0.32, s);
      if (s < 0.86) return 0.014 + 0.086 * Math.pow(1 - (s - 0.32) / 0.54, 1.45);
      const k = (s - 0.86) / 0.14;
      return 0.014 * (1 - k) + 0.01 * Math.sin(k * Math.PI);
    },
    pectoral: [0.18, 0.4, 0.5, 0.21],
    falcate: true,
    pelvic: [0.58, 0.64, 0.68, 0.06],
    caudal: 0.13,
    dorsal: [0.34, 0.45],
    secondDorsal: [0.76, 0.79],
    eye: [0.11, 0.15],
    gills: [0.2, 0.3],
    tint: [0.78, 0.9, 1.2],
  },
  // Thresher: a compact body over the front half, then the upper tail lobe as a long whip
  // that's as long as the shark itself. Big eyes, long sickle pectorals, bronze-violet skin.
  thresher: {
    halfWidth: (s) => {
      if (s < 0.08) return 0.07 * Math.pow(Math.sin(((s / 0.08) * Math.PI) / 2), 0.75);
      if (s < 0.2) return 0.07 + 0.02 * smoothstep(0.08, 0.2, s);
      if (s < 0.48) return 0.012 + 0.078 * Math.pow(1 - (s - 0.2) / 0.28, 1.3);
      // The whip: thin, with a slight sickle swell before it tapers out.
      const k = (s - 0.48) / 0.52;
      return 0.012 * (1 - k) + 0.006 * Math.sin(k * Math.PI * 0.9) + 0.002;
    },
    pectoral: [0.12, 0.27, 0.36, 0.2],
    falcate: true,
    pelvic: [0.37, 0.41, 0.44, 0.045],
    caudal: 0,
    dorsal: [0.24, 0.32],
    secondDorsal: [0.45, 0.47],
    eye: [0.05, 0.1],
    gills: [0.11, 0.18],
    tint: [1.0, 0.9, 1.08],
  },
  // Nurse shark: a blunt, broad head, a heavy flattened body with both dorsals set far back,
  // rounded paddle pectorals, and a long low tail with no lower lobe. Tawny brown.
  nurse: {
    halfWidth: (s) => {
      if (s < 0.08) return 0.085 * Math.pow(Math.sin(((s / 0.08) * Math.PI) / 2), 0.4);
      if (s < 0.3) return 0.085 + 0.02 * smoothstep(0.08, 0.3, s);
      if (s < 0.72) return 0.022 + 0.083 * Math.pow(1 - (s - 0.3) / 0.42, 1.1);
      const k = (s - 0.72) / 0.28;
      return 0.022 * (1 - k * k) + 0.014 * Math.sin(k * Math.PI);
    },
    pectoral: [0.16, 0.34, 0.4, 0.17],
    falcate: false,
    pelvic: [0.45, 0.52, 0.55, 0.075],
    caudal: 0,
    dorsal: [0.5, 0.58],
    secondDorsal: [0.63, 0.69],
    eye: [0.05, 0.075],
    gills: [0.14, 0.22],
    tint: [1.1, 0.96, 0.76],
  },
  // One warm ivory-to-charcoal hide for every dragon, like bone or moonlit stone: the planets
  // carry the scene's colour, the dragons are drawn creatures, told apart by size and brightness.
  crimson: dragonShape(IVORY),
  emerald: dragonShape(IVORY),
  violet: dragonShape(IVORY),
  gold: dragonShape(IVORY),
};

const KINDS = Object.keys(SHAPES) as SharkKind[];

/** Cell flag for each dragon part. */
const DRAGON_FLAGS: Record<Part, number> = {
  [Part.None]: 0,
  [Part.Body]: FLAG_BODY,
  [Part.Ridge]: FLAG_RIDGE,
  [Part.Brow]: FLAG_RIDGE,
  [Part.Nostril]: FLAG_MARK,
  [Part.Jaw]: FLAG_JAW,
  [Part.Spike]: FLAG_HORN,
  [Part.Eye]: FLAG_EYE,
  [Part.Horn]: FLAG_HORN,
  [Part.Wing]: FLAG_WING,
  [Part.Bone]: FLAG_BONE,
  [Part.Leg]: FLAG_FIN,
};

/** A dragon's shoulders on the sim spine (no body wave), and its heading there. */
function shoulderFrame(sh: Shark) {
  const n = sh.nodes;
  const k = Math.round(SHOULDER * (SHARK_NODES - 1));
  let hx = n[(k - 1) * 2] - n[(k + 1) * 2];
  let hy = n[(k - 1) * 2 + 1] - n[(k + 1) * 2 + 1];
  const len = Math.hypot(hx, hy) || 1;
  hx /= len;
  hy /= len;
  return { x: n[k * 2], y: n[k * 2 + 1], hx, hy };
}

function inTriangle(
  px: number, py: number,
  ax: number, ay: number, bx: number, by: number, cx: number, cy: number,
) {
  const d1 = (px - bx) * (ay - by) - (ax - bx) * (py - by);
  const d2 = (px - cx) * (by - cy) - (bx - cx) * (py - cy);
  const d3 = (px - ax) * (cy - ay) - (cx - ax) * (py - ay);
  const neg = d1 < 0 || d2 < 0 || d3 < 0;
  const pos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(neg && pos);
}

/** Visible dark-grey cell grid, snapped to device pixels. Shared with the sidebar backdrop. */
export function paintGrid(g: CanvasRenderingContext2D, W: number, H: number, cw: number, ch: number, dpr: number) {
  g.setTransform(1, 0, 0, 1, 0, 0);
  // Fainter than the ocean's grid: in space it should read as texture, not graph paper.
  g.strokeStyle = "rgba(255,255,255,0.032)";
  g.lineWidth = 1;
  g.beginPath();
  for (let c = 0; c <= Math.ceil(W / cw); c++) {
    const x = Math.round(c * cw * dpr) + 0.5;
    g.moveTo(x, 0);
    g.lineTo(x, H * dpr);
  }
  for (let r = 0; r <= Math.ceil(H / ch); r++) {
    const y = Math.round(r * ch * dpr) + 0.5;
    g.moveTo(0, y);
    g.lineTo(W * dpr, y);
  }
  g.stroke();
}

/**
 * Belt rock colours by spectral class: carbon-dark C (warm charcoal), stony S (pale tan, a
 * little reddened), metallic M (cool grey). Brighter than true albedos, or C rock would vanish.
 */
const ROCK_RGB: [number, number, number][] = [
  [150, 136, 120],
  [205, 178, 142],
  [190, 192, 198],
];

export class AsciiRenderer {
  private ctx: CanvasRenderingContext2D;
  private bg: HTMLCanvasElement;
  private dpr = 1;
  private width = 0;
  private height = 0;
  private cw = 12;
  private ch = 18;
  private cols = 0;
  private rows = 0;
  private fontFamily = "ui-monospace, Menlo, monospace";

  private dotKind = new Uint8Array(0); // 0 none, 1 blue, 2 green, 3 red, 4 pale
  private dotPhase = new Float32Array(0);
  private dotFreq = new Float32Array(0);
  private energy = new Float32Array(0);
  private energyTmp = new Float32Array(0);
  private heat = new Float32Array(0);
  private bucketOf = new Uint8Array(0);
  private bucketOrder = new Int32Array(0);
  private bucketCounts = new Int32Array(DOT_RGB.length * ALPHA_LEVELS + 1);
  private dotStyles: string[] = [];

  private sharkFlag = new Uint8Array(0);
  private sharkShade = new Float32Array(0);
  private sharkKey = new Uint32Array(0);
  private sharkDepth = new Float32Array(0);
  private sharkKind = new Uint8Array(0);
  /** Which creature drew each cell, by draw order (1 = farthest); 0 for none. */
  private sharkOwner = new Uint8Array(0);
  /** Cells darkened by a shark's shadow on the seabed. */
  private sharkShadow = new Uint8Array(0);
  private spine = new Float32Array(SHARK_NODES * 2);
  private arc = new Float32Array(SHARK_NODES);
  private arcTotal = 1;
  private shape = SHAPES.classic;
  /** When the dragons are drawn by DragonLayer (the photo puppet), skip drawing them here. */
  pictureDragons = false;
  /**
   * The fine grid (the dragons' cell, CSS px): when set, the planets, moons, rings, stars, dust
   * and belt are drawn on it with the dragons' characters, in their own colours, instead of on
   * the coarse grid of tiles.
   */
  fineCell: { cw: number; ch: number } | null = null;
  private sky = new FineSky();
  /** Rare events: meteor showers. */
  readonly events = new SkyEvents();
  /** The rocks around the dragons in the asteroid belt, and the layer for those in front of them. */
  private field = new BeltField();
  private front = new FineSky();
  private frontUsed = false;
  /**
   * The belt rocks that could reach the screen soon (indices, in drawing order), refreshed every
   * half second: placing all 30,000 every frame cost as much as the rest of the sky, even at
   * stops where none of them is in view.
   */
  private beltNear: number[] = [];
  private beltNearUntil = -1;
  private fineFrame = 0;
  private bodiesRedraws = 0;
  private sharkId = 0;
  private finTipLeft = 0;
  private finTipRight = 0;
  // The current dragon's shoulder frame and wing pose.
  private shX = 0;
  private shY = 0;
  private hx = 1;
  private hy = 0;
  private wingLeft = 1;
  private wingRight = 1;
  private sweep = 0;
  private spread = 0;
  private dimLeft = 0;
  private dimRight = 0;
  private blink = false;
  private dragonHit: DragonHit = { part: Part.None, shade: 0, back: 0, out: 0 };
  private hitStroke = NO_STROKE;
  /** Per cell: position along the body (dragons fade head → tail) and bone stroke. */
  private sharkS = new Float32Array(0);
  private sharkStroke = new Uint8Array(0);
  /** Dragon eyes this frame, for their glow. */
  private eyes: { x: number; y: number; r: number }[] = [];
  // Scratch outputs of sampleShark(), to avoid allocating per sample.
  private hitFlag = 0;
  private hitShade = 0;
  private hitS = 0;
  private hitV = 0;
  private hitDist = 0;

  /** Cells holding a fish this frame (frame stamp); dots skip them. */
  private fishStamp = new Uint32Array(0);
  private frameId = 0;
  /** Fish cells bucketed by brightness, so each bucket is one fillStyle. */
  private fishBuckets: number[][] = FISH_ALPHAS.map(() => []);
  private fishStyles = FISH_ALPHAS.map((a) => `rgba(230,238,255,${a})`);

  private space = new Space();
  private solar: SolarSystem;
  private bodies = new BodyLayer();
  private starStyles = STAR_RGB.map(([r, g, b]) =>
    Array.from({ length: SPACE_LEVELS }, (_, l) => `rgba(${r},${g},${b},${((l + 1) / SPACE_LEVELS).toFixed(2)})`),
  );
  private dustStyles = Array.from(
    { length: SPACE_LEVELS },
    (_, l) => `rgba(${DUST_RGB[0]},${DUST_RGB[1]},${DUST_RGB[2]},${((l + 1) / SPACE_LEVELS).toFixed(2)})`,
  );

  constructor(private canvas: HTMLCanvasElement, solarOptions?: SolarOptions) {
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) throw new Error("2D canvas unavailable");
    this.ctx = ctx;
    this.solar = new SolarSystem(solarOptions);
    this.bg = document.createElement("canvas");

    for (let c = 0; c < DOT_RGB.length; c++) {
      const [r, g, b] = DOT_RGB[c];
      for (let l = 0; l < ALPHA_LEVELS; l++) {
        const a = (DOT_BASE_ALPHA[c] * (l + 1)) / ALPHA_LEVELS;
        this.dotStyles.push(`rgba(${r},${g},${b},${a.toFixed(3)})`);
      }
    }
  }

  /** The celestial bodies on screen now, as discs (CSS px), for whatever must pass behind them. */
  occluders() {
    // Saturn reaches as far as its rings.
    return this.solar.bodies.filter((b) => b.visible).map((b) => ({ x: b.x, y: b.y, r: b.r * (b.name === "saturn" ? 2.3 : 1) }));
  }

  /**
   * Exactly what the bodies cover on the fine grid (planets, moons and rings, as drawn), for a
   * dragon flying behind them to be hidden by: the cell layer (alpha 255 = empty), its grid, and
   * a key that changes whenever it is redrawn. Null on the coarse grid.
   */
  bodyMask() {
    if (!this.fineCell) return null;
    const { sky } = this;
    return { cells: sky.bodyCells, cols: sky.cols, rows: sky.rows, cw: sky.cw, ch: sky.ch, key: sky.bodiesKey + ":" + this.bodiesRedraws };
  }

  get cellWidth() {
    return this.cw;
  }

  get cellHeight() {
    return this.ch;
  }

  setFontFamily(family: string) {
    if (family) this.fontFamily = family;
    this.sky.setFontFamily(this.fontFamily);
    this.bodies.measureRamp(this.fontFamily);
  }

  resize(width: number, height: number, dpr: number) {
    this.width = width;
    this.height = height;
    this.dpr = dpr;
    this.beltNearUntil = -1;
    this.cw = clamp(Math.round(width / 124), 8, 13);
    this.ch = Math.round(this.cw * 1.45);
    this.cols = Math.ceil(width / this.cw);
    this.rows = Math.ceil(height / this.ch);

    this.canvas.width = Math.round(width * dpr);
    this.canvas.height = Math.round(height * dpr);
    this.bg.width = this.canvas.width;
    this.bg.height = this.canvas.height;

    const n = this.cols * this.rows;
    this.dotKind = new Uint8Array(n);
    this.dotPhase = new Float32Array(n);
    this.dotFreq = new Float32Array(n);
    this.energy = new Float32Array(n);
    this.energyTmp = new Float32Array(n);
    this.heat = new Float32Array(n);
    this.bucketOf = new Uint8Array(n);
    this.bucketOrder = new Int32Array(n);
    this.sharkFlag = new Uint8Array(n);
    this.sharkShade = new Float32Array(n);
    this.sharkKey = new Uint32Array(n);
    this.sharkDepth = new Float32Array(n);
    this.sharkKind = new Uint8Array(n);
    this.sharkOwner = new Uint8Array(n);
    this.sharkS = new Float32Array(n);
    this.sharkStroke = new Uint8Array(n);
    this.sharkShadow = new Uint8Array(n);
    this.fishStamp = new Uint32Array(n);

    for (let i = 0; i < n; i++) {
      const col = i % this.cols;
      const row = (i / this.cols) | 0;
      // No ambient dots: the grid stays black. Only the cyan wake lights cells.
      this.dotKind[i] = 0;
      this.dotPhase[i] = hash3(col, row, 23) * Math.PI * 2;
      this.dotFreq[i] = 0.3 + hash3(col, row, 37) * 1.1;
    }
    this.space.resize(width, height, this.cw, this.ch);
    this.solar.resize(width, height, this.ch);
    this.bodies.resize(this.cols, this.rows, this.cw, this.ch);
    this.paintBackground();
  }

  private paintBackground() {
    const g = this.bg.getContext("2d");
    if (!g) return;
    const { width: W, height: H, dpr, cw, ch } = this;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = "#000";
    g.fillRect(0, 0, W, H);
    paintGrid(g, W, H, cw, ch, dpr);
  }

  /** Set when the engine moves the camera in its own fixed steps, before each world step. */
  cameraStepped = false;

  /**
   * Move the camera, the starfield and the planets on by dt, and tell the world what the dragons
   * need of it (how the scenery slides, the trip and the way it heads, the planets in view). Run
   * before each world step, so the dragons always steer by this moment's view, not the last one.
   */
  stepCamera(world: World, dt: number) {
    this.space.step(dt, this.solar.driftX, this.solar.driftY);
    this.solar.step(dt);
    world.drift.x = this.solar.driftX;
    world.drift.y = this.solar.driftY;
    world.travelling = this.solar.travelling;
    world.departIn = this.solar.departIn;
    // Refreshed all through the stop, so the dragons never line up for an out-of-date direction.
    if (!world.travelling) world.nextDir = this.solar.nextDirection();
    this.events.step(dt, world);
    // (Where the dragons are, through their middles, so near rocks can be lined up to cross them.)
    const mids = world.sharks.map((sh) => {
      const m = (sh.nodes.length / 4) | 0;
      return { x: sh.nodes[m * 2], y: sh.nodes[m * 2 + 1] };
    });
    this.field.step(dt, this.solar.driftX, this.solar.driftY, this.solar.beltDensity, this.width, this.height, mids);
    world.obstacles = this.solar.bodies
      .filter((b) => b.visible && b.r > this.ch * 2.5)
      .map((b) => ({ x: b.x, y: b.y, r: b.r * (b.name === "saturn" ? 2.1 : 1) }));
  }

  render(world: World, dt: number) {
    const { ctx, dpr, cols, ch } = this;
    if (cols === 0) return;
    const t = world.time;

    this.consumeEvents(world);
    this.rasterizeSharks(world.sharks, t);
    this.depositWake(world);
    this.diffuse(dt);
    if (!this.cameraStepped) this.stepCamera(world, dt);
    if (this.fineCell) {
      this.renderFine(t);
      return;
    }
    this.bodies.rasterize(this.solar, t);

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(this.bg, 0, 0);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    this.drawSunGlow();
    this.bodies.drawHalos(ctx, this.solar);
    this.markFish(world);
    this.drawDust(t);
    this.drawDots(t);

    ctx.font = `600 ${Math.round(ch * 0.74)}px ${this.fontFamily}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";

    this.drawStars(t);
    const behindSharks = (i: number) => this.sharkFlag[i] !== 0;
    this.bodies.drawBelt(ctx, this.solar, (i) => behindSharks(i) || this.fishStamp[i] === this.frameId);
    this.bodies.draw(ctx, behindSharks);
    this.drawHeat();
    this.drawFish();
    this.drawSharks(t);
    this.drawEyeGlow();
  }

  /**
   * One belt rock on the fine grid: a lumpy ellipse turning slowly in place, shaded as a
   * round-ish body lit from the Sun's direction, with a little light left on the night side so
   * dark rock still reads against the sky.
   */
  private paintRock(sky: FineSky, x: number, y: number, R: number, a: Asteroid | NearRock, t: number, sunX: number, sunY: number, kr: number, kg: number, kb: number, alpha: number) {
    const { cw, ch } = this.fineCell!;
    kr *= alpha;
    kg *= alpha;
    kb *= alpha;
    const turn = a.seed + a.spin * t;
    const ct = Math.cos(turn);
    const st = Math.sin(turn);
    // Light: from the Sun across the screen, and partly from in front.
    let lx = sunX - x;
    let ly = sunY - y;
    const ll = Math.hypot(lx, ly) || 1;
    lx = (lx / ll) * 0.8;
    ly = (ly / ll) * 0.8;
    const lz = 0.6;
    // Small stones: a few cells, lit side brighter; no outline detail to draw at that size.
    if (R < 3) {
      const cc = Math.floor(x / cw);
      const rc = Math.floor(y / ch);
      const rr = Math.max(0, Math.round(R / cw) - 1);
      const rv = Math.max(0, Math.round(R / ch) - 1);
      for (let r = -rv; r <= rv; r++)
        for (let c = -rr; c <= rr; c++) {
          const k = 0.55 + 0.6 * ((c * cw * lx + r * ch * ly) / R);
          if (!sky.onBody(cc + c, rc + r)) sky.plot(cc + c, rc + r, kr * k, kg * k, kb * k);
        }
      return;
    }
    const elong = 0.62 + 0.3 * ((a.seed * 7.3) % 1);
    const cs1 = Math.cos(a.seed);
    const sn1 = Math.sin(a.seed);
    const cs2 = Math.cos(a.seed * 2.1);
    const sn2 = Math.sin(a.seed * 2.1);
    const c0 = Math.floor((x - R * 1.3) / cw);
    const c1 = Math.ceil((x + R * 1.3) / cw);
    const r0 = Math.floor((y - R * 1.3) / ch);
    const r1 = Math.ceil((y + R * 1.3) / ch);
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const dx = (c + 0.5) * cw - x;
        const dy = (r + 0.5) * ch - y;
        // Into the rock's own turning frame, stretched along its long axis.
        const u = (dx * ct + dy * st) / R;
        const v = (-dx * st + dy * ct) / (R * elong);
        // Lumpy outline from the angle's 2nd and 3rd harmonics (multiple-angle formulas, no trig).
        const rho = Math.hypot(u, v) || 1;
        const ca = u / rho;
        const sa = v / rho;
        const c3 = ca * (4 * ca * ca - 3);
        const s3 = sa * (3 - 4 * sa * sa);
        const lump = 1 + 0.13 * (s3 * cs1 + c3 * sn1) + 0.07 * ((ca * ca - sa * sa) * sn2 + 2 * ca * sa * cs2);
        const d2 = (u * u + v * v) / (lump * lump);
        if (d2 > 1) continue;
        const nz = Math.sqrt(1 - d2);
        // Normal back in screen space (the stretch undone only roughly; enough for shading).
        const nu = u / lump;
        const nv = v / lump;
        const nx = nu * ct - nv * st;
        const ny = nu * st + nv * ct;
        const lit = Math.max(0, nx * lx + ny * ly + nz * lz);
        // Pitted surface: a little cell-scale mottling.
        const mott = 0.85 + 0.3 * hash3(c, r, Math.floor(a.seed));
        const k = (0.12 + 1.15 * lit) * mott;
        if (!sky.onBody(c, r)) sky.plot(c, r, kr * k, kg * k, kb * k);
      }
    }
  }

  /** One rock of the near field: brighter the nearer it is (less of the sunlight lost to dust between). */
  private paintNear(sky: FineSky, r: NearRock, t: number, sunX: number, sunY: number) {
    const [kr, kg, kb] = ROCK_RGB[r.kind];
    const near = Math.min(1.35, 0.75 + 0.25 / r.z);
    this.paintRock(sky, r.x, r.y, BeltField.radius(r), r, t, sunX, sunY, kr * near, kg * near, kb * near, BeltField.alpha(r));
  }

  /**
   * The nearest belt rocks, drawn over the dragons (the engine lays this canvas on top of them),
   * or null when there are none in view.
   */
  frontLayer(t: number): HTMLCanvasElement | null {
    if (!this.frontUsed || !this.fineCell) return null;
    const { cw, ch } = this.fineCell;
    const front = this.front;
    front.resize(this.width, this.height, this.dpr, cw, ch);
    front.clear();
    const sunX = this.solar.sunX;
    const sunY = this.solar.sunY;
    for (const r of this.field.rocks) if (r.z < FRONT_DEPTH) this.paintNear(front, r, t, sunX, sunY);
    front.paint();
    return front.canvas;
  }

  /**
   * The scene on the fine grid: the same sky, glows and bodies, sampled per small cell and
   * drawn with the dragons' characters in their own colours. Black ground, no grid lines (at
   * this cell size a drawn grid would be a grey haze).
   */
  private renderFine(t: number) {
    const { ctx, dpr, width: W, height: H, sky } = this;
    const { cw, ch } = this.fineCell!;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.drawSunGlow();
    this.bodies.drawHalos(ctx, this.solar);

    sky.resize(W, H, dpr, cw, ch);
    // Planets, moons and rings: redrawn when any moves by a fraction of a cell, and otherwise
    // every fourth frame (for their slow spin and the rings' drift).
    this.fineFrame = (this.fineFrame + 1) % 4;
    let key = `${cw.toFixed(3)}:${ch.toFixed(3)}`;
    for (const b of this.solar.bodies) if (b.visible) key += `|${Math.round(b.x / (cw * 0.5))},${Math.round(b.y / (ch * 0.5))},${Math.round(b.r)}`;
    if (key !== sky.bodiesKey || this.fineFrame === 0) {
      sky.bodiesKey = key;
      this.bodiesRedraws++;
      sky.beginBodies();
      this.bodies.paintFine(this.solar, t, sky.cols, sky.rows, cw, ch, (c, r, cr, cg, cb) => sky.plot(c, r, cr, cg, cb));
      sky.endBodies();
    }
    // Dust: the faintest specks.
    for (const m of this.space.dust) {
      const y = m.y + Math.sin(t * 0.3 + m.phase) * 3;
      const a = m.alpha * 2.2;
      sky.plotGlyph(Math.floor(m.x / cw), Math.floor(y / ch), DUST_RGB[0] * a, DUST_RGB[1] * a, DUST_RGB[2] * a, 8);
    }
    // Stars: a small cross of characters, about the size the old star glyphs were, brighter
    // ones larger, each in its own colour and shimmer. (Cells are about twice as tall as wide,
    // so arms reach twice as many cells sideways.) Sized for a ~1 px cell: bigger cells get
    // shorter arms, so a star stays about the same size on screen.
    for (const st of this.space.stars) {
      const c = Math.floor(st.x / cw);
      const r = Math.floor(st.y / ch);
      const a = st.mag * (0.88 + 0.12 * Math.sin(t * st.freq + st.phase));
      const [sr, sg, sb] = STAR_RGB[st.color];
      const k = 0.5 + 0.5 * a;
      const arm = Math.round((a > 0.85 ? 3 : a > 0.55 ? 2 : 1) / Math.max(1, cw));
      sky.plotGlyph(c, r, sr * k, sg * k, sb * k, a > 0.6 ? 0 : 2);
      for (let d = 1; d <= arm; d++) {
        const g = Math.min(8, 2 + 2 * d);
        const kk = k * (1 - 0.2 * d);
        for (const dc of [-2 * d, -2 * d + 1, 2 * d - 1, 2 * d]) sky.plotGlyph(c + dc, r, sr * kk, sg * kk, sb * kk, g);
        sky.plotGlyph(c, r - d, sr * kk, sg * kk, sb * kk, g);
        sky.plotGlyph(c, r + d, sr * kk, sg * kk, sb * kk, g);
      }
    }
    // The asteroid belt: a haze of faint specks, small stones, and now and then a big rock,
    // lumpy and tumbling slowly, lit from the Sun.
    const { width: W2, height: H2 } = this;
    const sunX = this.solar.sunX;
    const sunY = this.solar.sunY;
    const belt = this.solar.belt;
    if (t >= this.beltNearUntil || t < this.beltNearUntil - 1) {
      // Half a second ahead, with room for how fast the view is sliding (and then some), so a rock
      // already counts as near well before it can come into view.
      const reach = 260 + 1.5 * Math.hypot(this.solar.driftX, this.solar.driftY);
      this.beltNear.length = 0;
      for (let i = 0; i < belt.length; i++) {
        const p = this.solar.asteroidScreen(belt[i]);
        if (p.sx > -40 - reach && p.sy > -40 - reach && p.sx < W2 + 40 + reach && p.sy < H2 + 40 + reach) this.beltNear.push(i);
      }
      this.beltNearUntil = t + 0.5;
    }
    for (const i of this.beltNear) {
      const a = belt[i];
      const p = this.solar.asteroidScreen(a);
      if (p.sx < -40 || p.sy < -40 || p.sx > W2 + 40 || p.sy > H2 + 40) continue;
      const [kr, kg, kb] = ROCK_RGB[a.kind];
      if (a.size < 0.55) {
        // Specks: dust-faint to plainly visible, a cell each.
        const v = 0.45 + a.size * 1.2;
        sky.plotGlyph(Math.floor(p.sx / cw), Math.floor(p.sy / ch), kr * v, kg * v, kb * v, a.size < 0.1 ? 8 : a.size < 0.3 ? 7 : 6);
        continue;
      }
      // Stones and rocks: radius in screen px, a few for stones, up to about eleven for big rocks,
      // and the rare giant, a Vesta among them, about twice that.
      const R = a.size < 0.85 ? 1.5 + 3 * (a.size - 0.55) : a.size < 0.995 ? 4 + 80 * (a.size - 0.85) ** 1.3 : 18 + 900 * (a.size - 0.995);
      this.paintRock(sky, p.sx, p.sy, R, a, t, sunX, sunY, kr, kg, kb, 1);
    }
    // The rocks around the dragons: those behind them here, the nearest in front (frontLayer).
    this.frontUsed = false;
    for (const r of this.field.rocks) {
      if (r.z < FRONT_DEPTH) {
        this.frontUsed = true;
        continue;
      }
      this.paintNear(sky, r, t, sunX, sunY);
    }
    this.events.paint(sky, cw, ch);
    sky.paint();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(sky.canvas, 0, 0);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  // ── simulation → field ──────────────────────────────────────────────
  // ── simulation → field ──────────────────────────────────────────────

  private cellIndex(x: number, y: number) {
    const c = Math.floor(x / this.cw);
    const r = Math.floor(y / this.ch);
    if (c < 0 || r < 0 || c >= this.cols || r >= this.rows) return -1;
    return r * this.cols + c;
  }

  private stamp(field: Float32Array, x: number, y: number, radius: number, amount: number) {
    const c0 = Math.floor(x / this.cw);
    const r0 = Math.floor(y / this.ch);
    for (let r = r0 - radius; r <= r0 + radius; r++) {
      for (let c = c0 - radius; c <= c0 + radius; c++) {
        if (c < 0 || r < 0 || c >= this.cols || r >= this.rows) continue;
        const d = Math.hypot(c - c0, (r - r0) * 1.4);
        if (d > radius + 0.5) continue;
        const i = r * this.cols + c;
        field[i] = Math.min(1.6, field[i] + amount * (1 - d / (radius + 1)));
      }
    }
  }

  private consumeEvents(world: World) {
    for (const e of world.events) {
      if (e.kind === "eat") {
        this.stamp(this.heat, e.x, e.y, 2, 1);
        this.stamp(this.energy, e.x, e.y, 3, 0.9);
      } else {
        this.stamp(this.energy, e.x, e.y, 6, 1.4);
      }
    }
    world.events.length = 0;
  }

  private depositWake(world: World) {
    const { energy } = this;
    for (const f of world.fish) {
      if (!f.alive) continue;
      const i = this.cellIndex(f.x, f.y);
      if (i >= 0) energy[i] = Math.min(1.6, energy[i] + 0.012 + f.alarm * 0.03);
    }
    for (const sh of world.sharks) {
      // Picture dragons leave no glittering wake.
      if (this.pictureDragons && SHAPES[sh.kind].dragon) continue;
      // The tail sweeps the most water.
      for (let k = SHARK_NODES - 6; k < SHARK_NODES; k++) {
        const i = this.cellIndex(sh.nodes[k * 2], sh.nodes[k * 2 + 1]);
        if (i >= 0) energy[i] = Math.min(1.6, energy[i] + 0.05 + sh.speed * 0.0012);
      }
      if (!SHAPES[sh.kind].dragon) continue;
      // Wingtip trails: each tip stirs the dust, more so while flapping (after ascii-birds).
      const f = shoulderFrame(sh);
      const reach = wingReach(sh);
      const back = WING_TIP[0] * sh.length;
      const out = WING_TIP[1] * sh.length * reach * WING_SPAN;
      const amount = 0.07 + sh.speed * 0.0012 + sh.flap * 0.05;
      for (const side of [-1, 1]) {
        const i = this.cellIndex(f.x - f.hx * back - f.hy * out * side, f.y - f.hy * back + f.hx * out * side);
        if (i >= 0) energy[i] = Math.min(1.6, energy[i] + amount);
      }
    }
    if (world.pointer.active) {
      this.stamp(energy, world.pointer.x, world.pointer.y, 1, 0.08);
    }
  }

  /** Blur + decay so wakes spread out like ripples and fade. */
  private diffuse(dt: number) {
    const { cols, rows, energy, energyTmp: tmp, heat } = this;
    const decay = Math.exp(-dt * 1.5);
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const i = r * cols + c;
        const l = c > 0 ? energy[i - 1] : energy[i];
        const rt = c < cols - 1 ? energy[i + 1] : energy[i];
        const u = r > 0 ? energy[i - cols] : energy[i];
        const d = r < rows - 1 ? energy[i + cols] : energy[i];
        tmp[i] = (energy[i] * 4 + l + rt + u + d) * 0.125 * decay;
      }
    }
    this.energy = tmp;
    this.energyTmp = energy;
    const heatDecay = Math.exp(-dt * 2.2);
    for (let i = 0; i < heat.length; i++) heat[i] *= heatDecay;
  }

  // ── sharks ──────────────────────────────────────────────────────────

  /**
   * Classify one point against the current shark (spine/arc already built).
   * Body coordinates: s along the spine (0 snout → 1 tail), v across it.
   * Writes hit* fields and returns whether the point is on the shark.
   */
  private sampleShark(px: number, py: number, L: number) {
    const { spine, arc } = this;
    const N = SHARK_NODES;
    let best = Infinity;
    let bestS = 0;
    let bestSign = 1;
    let bestNx = 0;
    let bestNy = 0;
    for (let k = 0; k < N - 1; k++) {
      const ax = spine[k * 2];
      const ay = spine[k * 2 + 1];
      const sx = spine[(k + 1) * 2] - ax;
      const sy = spine[(k + 1) * 2 + 1] - ay;
      const len2 = sx * sx + sy * sy || 1;
      const u = clamp(((px - ax) * sx + (py - ay) * sy) / len2, 0, 1);
      const qx = ax + sx * u;
      const qy = ay + sy * u;
      const d2 = (px - qx) ** 2 + (py - qy) ** 2;
      if (d2 < best) {
        best = d2;
        const len = Math.sqrt(len2);
        bestS = (arc[k] + u * len) / this.arcTotal;
        bestSign = sx * (py - ay) - sy * (px - ax) >= 0 ? 1 : -1;
        bestNx = (-sy / len) * bestSign;
        bestNy = (sx / len) * bestSign;
      }
    }

    const a = Math.sqrt(best);
    const s = bestS;
    const u = s * L;
    const shape = this.shape;
    const w = shape.halfWidth(s) * L;
    this.hitDist = a;
    this.hitS = s;
    this.hitV = a * bestSign;

    if (shape.dragon) {
      const hit = this.dragonHit;
      this.hitStroke = NO_STROKE;
      const facing = bestNx * -0.6 + bestNy * -0.8;
      const cell = (this.cw + this.ch) / 2;
      if (!sampleDragonBody(s, a, L, cell, facing, this.blink, hit)) {
        // Wings hang on the rigid shoulder frame, not the swaying spine.
        const dx = px - this.shX;
        const dy = py - this.shY;
        const back = -(dx * this.hx + dy * this.hy);
        const lat = -dx * this.hy + dy * this.hx;
        const right = lat > 0;
        const reach = right ? this.wingRight : this.wingLeft;
        if (!sampleWing(back, Math.abs(lat), L, cell, reach, this.sweep, right ? this.dimRight : this.dimLeft, this.spread, hit)) return false;
        this.hitS = SHOULDER + back / L;
        this.hitV = lat;
        if (hit.part === Part.Bone) {
          const side = right ? 1 : -1;
          const vx = -hit.back * this.hx - hit.out * side * this.hy;
          const vy = -hit.back * this.hy + hit.out * side * this.hx;
          const angle = ((Math.atan2(vy, vx) % Math.PI) + Math.PI) % Math.PI;
          this.hitStroke = Math.round(angle / (Math.PI / 4)) % 4;
        }
      }
      this.hitFlag = DRAGON_FLAGS[hit.part];
      this.hitShade = hit.shade;
      return true;
    }

    const head = this.shape.head;
    if (head && u < L * (head.sweep + head.depth + head.notch)) {
      // Cephalofoil: a wide wing across the snout, its tips swept back toward the eyes,
      // and on a great hammerhead a shallow notch in the middle of the front edge.
      const span = L * head.span;
      const r = a / span;
      const front = L * head.sweep * r * r + L * head.notch * Math.max(0, 1 - r / 0.14);
      // Full depth almost to the tips, so the wing reads as a solid bar rather than a thin line.
      const depth = L * head.depth * (1 - 0.2 * r * r * r * r);
      if (r <= 1 && u >= front && u <= front + depth) {
        this.hitFlag = r > 0.84 ? FLAG_EYE : FLAG_BODY;
        this.hitShade = r > 0.84 ? 0 : 0.62 - 0.2 * r + (u < front + L * 0.012 ? 0.1 : 0);
        return true;
      }
    }

    if (a <= w) {
      const across = a / (w || 1);
      // Rounded back lit from the top-left; flanks fall off into shadow.
      const facing = (bestNx * -0.6 + bestNy * -0.8) * across;
      let shade = 0.58 - across * across * 0.42 + facing * 0.26;
      let flag = FLAG_BODY;
      if (s > shape.dorsal[0] && s < shape.dorsal[1] && across < 0.3) {
        // First dorsal fin, catching the light.
        flag = FLAG_RIDGE;
        shade = 1;
      } else if (s > shape.secondDorsal[0] && s < shape.secondDorsal[1] && across < 0.4) {
        shade = Math.max(shade, 0.82);
      } else if (shape.eye && s > shape.eye[0] && s < shape.eye[1] && across > 0.6) {
        flag = FLAG_EYE;
        shade = 0;
      } else if (s > shape.gills[0] && s < shape.gills[1] && across > 0.58) {
        // Five gill slits.
        if (Math.floor(((s - shape.gills[0]) / (shape.gills[1] - shape.gills[0])) * 5) % 2 === 0) shade *= 0.45;
      } else if (s < 0.05) {
        // Pale snout tip.
        shade = Math.max(shade, 0.7);
      } else if (shape === SHAPES.zebra && s > 0.08 && s < 0.55 && (across < 0.1 || Math.abs(across - 0.6) < 0.08)) {
        // Zebra sharks carry pale ridges down the back.
        shade = Math.max(shade, 0.8);
      } else if (this.marked(s, a * bestSign, L, across)) {
        flag = FLAG_MARK;
      }
      this.hitFlag = flag;
      this.hitShade = shade;
      return true;
    }

    const tip = bestSign > 0 ? this.finTipRight : this.finTipLeft;
    const [p0, p1, p2] = shape.pectoral;
    if (
      inTriangle(u, a, L * p0, 0, L * p1, 0, L * p2, tip) &&
      // Falcate (sickle) fins get a concave trailing edge.
      !(shape.falcate && inTriangle(u, a, L * p1, 0, L * (p1 + (p2 - p1) * 0.33), tip * 0.55, L * p2, tip))
    ) {
      this.hitFlag = this.marked(s, a * bestSign, L, 0) ? FLAG_MARK : FLAG_FIN;
      this.hitShade = 0.38 + 0.22 * (1 - clamp(a / tip, 0, 1));
      return true;
    }
    const [v0, v1, v2, vr] = shape.pelvic;
    if (
      inTriangle(u, a, L * v0, 0, L * v1, 0, L * v2, L * vr) ||
      // Forked caudal fin.
      (shape.caudal > 0 && inTriangle(u, a, L * 0.86, 0, L * 0.95, 0, L, L * shape.caudal))
    ) {
      this.hitFlag = FLAG_FIN;
      this.hitShade = 0.36;
      return true;
    }
    return false;
  }

  /** Whether a body point (s along, v across) falls on a dark marking. */
  private marked(s: number, v: number, L: number, across: number) {
    if (this.shape === SHAPES.tiger) {
      // Wavy vertical bars over the back half, fading out toward the head.
      if (s < 0.2 || s > 0.9 || across > 0.85) return false;
      const wobble = 0.35 * Math.sin((v / L) * 25 + s * 5);
      const bar = Math.sin(s * Math.PI * 2 * 9 + wobble);
      return bar > 0.65 - 0.5 * smoothstep(0.2, 0.42, s) + 0.4 * smoothstep(0.8, 0.9, s);
    }
    if (this.shape === SHAPES.zebra) {
      // Leopard spots on a jittered grid, so they ride along with the skin.
      if (s < 0.07) return false;
      const gu = (s * L) / (L * 0.06);
      const gv = v / (L * 0.045);
      const cu = Math.floor(gu);
      const cv = Math.floor(gv);
      const jx = hash3(cu, cv, this.sharkId) * 0.5 + 0.25;
      const jy = hash3(cu, cv, this.sharkId + 11) * 0.5 + 0.25;
      return (gu - cu - jx) ** 2 + (gv - cv - jy) ** 2 < 0.08;
    }
    return false;
  }

  /**
   * Build a smooth, undulating render spine from the sim spine, then
   * supersample every cell in the shark's bounding box against the shape.
   * Fully covered cells become solid skin; partial cells become edge glyphs.
   */
  private rasterizeSharks(sharks: Shark[], t: number) {
    const { sharkFlag, sharkShade, sharkKey, sharkDepth, sharkKind, sharkShadow, sharkOwner, spine, arc, cw, ch, cols, rows } = this;
    sharkFlag.fill(0);
    sharkShadow.fill(0);
    sharkOwner.fill(0);
    this.eyes.length = 0;

    for (let order = 0; order < sharks.length; order++) {
      const sh = sharks[order];
      if (this.pictureDragons && SHAPES[sh.kind].dragon) continue;
      const owner = order + 1;
      // Seen from above, a dragon rising toward the viewer grows slightly. Each downstroke lifts
      // the body and each upstroke lets it sink (the eagle study's counter-motion), and while
      // gliding it breathes, a faint slow swell, so it is never perfectly still.
      const lift = wingLift(sh.wingPhase);
      const L = SHAPES[sh.kind].dragon
        ? sh.length * (1 - 0.03 * sh.flap * lift + 0.006 * (1 - sh.flap) * Math.sin(t * 1.3 + sh.id * 2))
        : sh.length;
      const N = SHARK_NODES;
      const n = sh.nodes;
      const swim = clamp(sh.speed / 60, 0.4, 1.4);
      this.shape = SHAPES[sh.kind];
      this.sharkId = sh.id;
      const kindIndex = KINDS.indexOf(sh.kind);

      // Travelling body wave, growing toward the tail.
      for (let k = 0; k < N; k++) {
        const s = k / (N - 1);
        const a = Math.max(0, k - 1);
        const b = Math.min(N - 1, k + 1);
        let tx = n[a * 2] - n[b * 2];
        let ty = n[a * 2 + 1] - n[b * 2 + 1];
        const tl = Math.hypot(tx, ty) || 1;
        tx /= tl;
        ty /= tl;
        // Dragons: no swimming ripple, just the tail trailing in a long, slow S.
        const amp = this.shape.dragon ? L * 0.05 * dragonSway(s) : L * 0.05 * (0.1 + 0.9 * Math.pow(s, 1.8)) * swim;
        const off = amp * Math.sin(sh.phase - s * (this.shape.dragon ? 3.4 : 5.2));
        spine[k * 2] = n[k * 2] - ty * off;
        spine[k * 2 + 1] = n[k * 2 + 1] + tx * off;
      }
      arc[0] = 0;
      for (let k = 1; k < N; k++) {
        arc[k] =
          arc[k - 1] +
          Math.hypot(spine[k * 2] - spine[(k - 1) * 2], spine[k * 2 + 1] - spine[(k - 1) * 2 + 1]);
      }
      this.arcTotal = arc[N - 1] || 1;

      // Bank into turns: the inside fin foreshortens, the outside one spreads.
      const bank = clamp(sh.turn * 0.45, -0.35, 0.35);
      const flex = 1 + 0.06 * Math.sin(sh.phase * 0.5);
      const reachFin = this.shape.pectoral[3];
      this.finTipRight = L * reachFin * flex * (1 - bank);
      this.finTipLeft = L * reachFin * flex * (1 + bank);
      if (this.shape.dragon) {
        const f = shoulderFrame(sh);
        this.shX = f.x;
        this.shY = f.y;
        this.hx = f.hx;
        this.hy = f.hy;
        // Bank into turns: the inside wing shortens and darkens (after ascii-birds and ascii-animation).
        const reach = wingReach(sh);
        // Banking shortens the inside wing a little; more distorted the outline past reading.
        const bankW = clamp(sh.turn * 0.2, -0.15, 0.15);
        this.wingRight = reach * (1 - bankW);
        this.wingLeft = reach * (1 + bankW);
        // Each upstroke sweeps the hands back and lifts the wings out of the light.
        const upstroke = sh.flap * (0.5 + 0.5 * lift);
        this.sweep = 0.04 + 0.3 * sh.tuck + 0.12 * upstroke;
        // On the downstroke the wingtips spread apart; folded wings close them.
        this.spread = sh.flap * (0.5 - 0.5 * lift) * (1 - sh.tuck);
        const raised = 0.3 * sh.flap * lift;
        this.dimRight = raised + Math.max(0, bankW) * 0.4;
        this.dimLeft = raised + Math.max(0, -bankW) * 0.4;
        this.blink = (t + sh.id * 1.3) % 5.2 > 5.0;
        if (!this.blink) {
          // Both eyes, on the swaying spine, for their glow.
          const k = EYE_S * (N - 1);
          const k0 = Math.floor(k);
          const fr = k - k0;
          const ex = spine[k0 * 2] + (spine[(k0 + 1) * 2] - spine[k0 * 2]) * fr;
          const ey = spine[k0 * 2 + 1] + (spine[(k0 + 1) * 2 + 1] - spine[k0 * 2 + 1]) * fr;
          let tx = spine[k0 * 2] - spine[(k0 + 1) * 2];
          let ty = spine[k0 * 2 + 1] - spine[(k0 + 1) * 2 + 1];
          const tl = Math.hypot(tx, ty) || 1;
          tx /= tl;
          ty /= tl;
          const off = bodyHalfWidth(EYE_S, L, (cw + ch) / 2) * 0.68;
          const r = Math.max(cw, ch) * 1.4 * sh.depth;
          this.eyes.push({ x: ex - ty * off, y: ey + tx * off, r }, { x: ex + ty * off, y: ey - tx * off, r });
        }
      }

      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (let k = 0; k < N; k++) {
        minX = Math.min(minX, spine[k * 2]);
        maxX = Math.max(maxX, spine[k * 2]);
        minY = Math.min(minY, spine[k * 2 + 1]);
        maxY = Math.max(maxY, spine[k * 2 + 1]);
      }
      const reach = L * (this.shape.dragon ? DRAGON_REACH : 0.36);
      const c0 = Math.max(0, Math.floor((minX - reach) / cw));
      const c1 = Math.min(cols - 1, Math.floor((maxX + reach) / cw));
      const r0 = Math.max(0, Math.floor((minY - reach) / ch));
      const r1 = Math.min(rows - 1, Math.floor((maxY + reach) / ch));
      if (c0 > c1 || r0 > r1) continue;

      const skipBeyond = reach + Math.hypot(cw, ch);
      const shadowDc = Math.round((L * 0.035) / cw) + 1;
      const shadowDr = Math.round((L * 0.02) / ch) + 1;

      for (let r = r0; r <= r1; r++) {
        for (let c = c0; c <= c1; c++) {
          const x = c * cw;
          const y = r * ch;
          const centerHit = this.sampleShark(x + cw / 2, y + ch / 2, L);
          if (!centerHit && this.hitDist > skipBeyond) continue;
          const flag = this.hitFlag;
          const shade = this.hitShade;
          const s = this.hitS;
          const v = this.hitV;

          let hits = centerHit ? 1 : 0;
          for (let k = 0; k < SUBSAMPLES.length; k += 2) {
            if (this.sampleShark(x + SUBSAMPLES[k] * cw, y + SUBSAMPLES[k + 1] * ch, L)) hits++;
          }
          if (hits === 0) continue;
          const coverage = hits / 5;

          const i = r * cols + c;
          const centreSolid = centerHit && coverage >= (this.shape.dragon && (s > 0.55 || flag === FLAG_HORN) ? 0.4 : 0.6);
          // A nearer creature's soft edge never punches a hole in the body of one behind it.
          if (!centreSolid && sharkOwner[i] && sharkFlag[i] !== FLAG_EDGE) continue;
          sharkOwner[i] = owner;
          // Body-anchored key so each glyph rides along with the skin.
          const key = (hash3(Math.round(s * 52), Math.round(v / (cw * 0.9)), sh.id) * 4294967295) >>> 0;
          sharkKey[i] = key;
          sharkDepth[i] = sh.depth;
          sharkKind[i] = kindIndex;
          this.sharkS[i] = s;
          this.sharkStroke[i] = this.hitStroke;

          // A dragon's tail and spikes go solid at 40% coverage, not 60%: anything about a cell wide
          // would otherwise fall through to loose edge glyphs and read as a dotted stick.
          if (centreSolid) {
            sharkFlag[i] = flag;
            const flicker = (hash3(c, r, Math.floor(t * 6)) - 0.5) * 0.06;
            sharkShade[i] = clamp(shade + flicker, 0, 1);
            const sc = c + shadowDc;
            const sr = r + shadowDr;
            if (sc < cols && sr < rows) sharkShadow[sr * cols + sc] = 1;
          } else {
            sharkFlag[i] = FLAG_EDGE;
            sharkShade[i] = coverage;
          }
        }
      }

      if (this.shape.dragon && !this.blink) {
        // Eyes are stamped after the body, one cell each and inside the outline, so edge
        // smoothing can never eat them (after ascii-kanji-sharks); the cells around sink
        // into a dark socket.
        for (const e of this.eyes.slice(-2)) {
          const i = this.cellIndex(e.x, e.y);
          if (i < 0 || !sharkFlag[i] || sharkFlag[i] === FLAG_EDGE || sharkOwner[i] !== owner) continue;
          sharkFlag[i] = FLAG_EYE;
          sharkShade[i] = 1;
          // A dark socket round the eye, brow included, so the white eye reads as set into the skull.
          for (const j of [i - 1, i + 1, i - cols, i + cols]) {
            if (j >= 0 && j < sharkFlag.length && sharkOwner[j] === owner && (sharkFlag[j] === FLAG_BODY || sharkFlag[j] === FLAG_RIDGE)) {
              sharkShade[j] *= 0.4;
            }
          }
        }
      }
    }

    // Where a nearer creature overlaps a farther one, the farther one's cells along the seam
    // sink into shadow, so two dragons read as two shapes rather than one merged mass.
    for (let i = 0; i < sharkFlag.length; i++) {
      const o = sharkOwner[i];
      if (!o || sharkFlag[i] === FLAG_EDGE || sharkFlag[i] === FLAG_EYE) continue;
      const c = i % cols;
      if (
        (c > 0 && sharkOwner[i - 1] > o) ||
        (c < cols - 1 && sharkOwner[i + 1] > o) ||
        (i >= cols && sharkOwner[i - cols] > o) ||
        (i + cols < sharkOwner.length && sharkOwner[i + cols] > o)
      ) {
        sharkShade[i] *= 0.3;
      }
    }
  }

  /** A soft cool glow around each open dragon eye (after pretext-playground). */
  private drawEyeGlow() {
    const { ctx } = this;
    for (const e of this.eyes) {
      const g = ctx.createRadialGradient(e.x, e.y, 0, e.x, e.y, e.r);
      g.addColorStop(0, "rgba(244,241,232,0.18)");
      g.addColorStop(1, "rgba(244,241,232,0)");
      ctx.fillStyle = g;
      ctx.fillRect(e.x - e.r, e.y - e.r, e.r * 2, e.r * 2);
    }
  }

  private drawSharks(t: number) {
    const { ctx, cols, rows, cw, ch, sharkFlag, sharkShade, sharkKey, sharkDepth, sharkKind } = this;
    const n = cols * rows;
    for (let i = 0; i < n; i++) {
      const flag = sharkFlag[i];
      if (!flag) continue;
      const col = i % cols;
      const row = (i / cols) | 0;
      const x = col * cw;
      const y = row * ch;
      const key = sharkKey[i];
      const shade = sharkShade[i];
      const shape = SHAPES[KINDS[sharkKind[i]]];
      // Dragons separate by brightness, so their depth dims them harder than the sharks'.
      const dim = shape.dragon ? 0.4 + 0.6 * sharkDepth[i] : 0.7 + 0.3 * sharkDepth[i];
      const [tr, tg, tb] = shape.tint;
      const accents = shape.dragon ? EMBERS : ACCENTS;

      // Colours re-roll on a staggered clock so the hide shimmers.
      const tick = Math.floor(t * 2.4 + (key % 997) / 97);
      const roll = hash3(key, tick, 7);

      if (flag === FLAG_EDGE && shape.dragon) {
        // The silhouette's outer ring: no block, a soft glyph bright enough to round off the steps.
        // Cells the body barely touches stay empty: a lone tick there frays the outline.
        if (shade < 0.4) continue;
        const set = shade >= 0.6 ? EDGE_HEAVY : ".";
        const g = (95 + shade * 105) * dim;
        ctx.fillStyle = `rgb(${Math.round(g * tr)},${Math.round(g * tg)},${Math.min(255, Math.round(g * tb + 6))})`;
        ctx.fillText(set[(key >>> 8) % set.length], x + cw / 2, y + ch / 2 + 1);
        continue;
      }
      if (flag === FLAG_EDGE) {
        // Soft, anti-aliased silhouette: no block, just a light glyph.
        const set = shade >= 0.5 ? EDGE_HEAVY : EDGE_LIGHT;
        const g = (70 + shade * 80) * dim;
        ctx.fillStyle =
          roll < (shape.dragon ? 0.02 : 0.07)
            ? accents[key % accents.length]
            : `rgb(${Math.round(g * tr)},${Math.round(g * tg)},${Math.min(255, Math.round(g * tb + 6))})`;
        ctx.fillText(set[(key >>> 8) % set.length], x + cw / 2, y + ch / 2 + 1);
        continue;
      }

      if (SILHOUETTE && shape.dragon) {
        ctx.fillStyle = "#d8d8d8";
        ctx.fillRect(x + 1, y + 1, cw - 1, ch - 1);
        continue;
      }

      if (shape.dragon) {
        this.drawDragonCell(ctx, flag, i, x, y, cw, ch, shade, dim, shape.tint, key, t, sharkDepth[i] < DISTANT);
        continue;
      }

      let level: number;
      let glyph: string;
      if (flag === FLAG_RIDGE) {
        level = shape.dragon ? 120 + shade * 110 : 226;
        glyph = RIDGE_GLYPHS[(key >>> 8) % RIDGE_GLYPHS.length];
      } else if (flag === FLAG_HORN) {
        level = 210;
        glyph = HORN_GLYPHS[(key >>> 8) % HORN_GLYPHS.length];
      } else if (flag === FLAG_WING) {
        // Membrane: a solid, darker sheet like a shark's fin, lightening toward its edge.
        level = 40 + shade * 120;
        glyph = WING_GLYPHS[(key >>> 8) % WING_GLYPHS.length];
      } else if (flag === FLAG_JAW) {
        level = 46 + shade * 120;
        glyph = "v";
      } else if (flag === FLAG_BONE) {
        level = 70 + shade * 110;
        const stroke = this.sharkStroke[i];
        glyph = stroke === NO_STROKE ? BONE_GLYPHS[(key >>> 8) % BONE_GLYPHS.length] : STROKE_GLYPHS[stroke];
      } else if (flag === FLAG_EYE) {
        // A dragon's eye is a bright ember cell with a dark slit pupil; a shark's is a dark bead.
        level = 12;
        glyph = shape.dragon ? "|" : "o";
      } else if (flag === FLAG_MARK) {
        level = 24 + shade * 22;
        glyph = MARK_GLYPHS[(key >>> 8) % MARK_GLYPHS.length];
      } else if (flag === FLAG_FIN) {
        level = 40 + shade * 120;
        glyph = FIN_GLYPHS[(key >>> 8) % FIN_GLYPHS.length];
      } else {
        level = 46 + shade * 160;
        const jitter = ((key >>> 4) % 3) - 1;
        const ramp = shape.dragon ? SCALE_RAMP : SKIN_RAMP;
        glyph = ramp[clamp(Math.floor((1 - shade) * (ramp.length - 0.01)) + jitter, 0, ramp.length - 1)];
      }
      level *= dim;
      // Dragons are brightest at the head and fade toward the tail.
      // The fade stops at 80%, so the tail never sinks into mud.
      if (shape.dragon) level *= Math.max(0.8, 1.12 - 0.38 * clamp(this.sharkS[i], 0, 1));
      // Tinted per species; the classic tint is a cool blue-grey, like a back seen through deep water.
      // Horns are bone-coloured whatever the hide; wing membranes a darker, warmer shade of it.
      const [kr, kg, kb] = flag === FLAG_HORN ? [1.05, 1.0, 0.86] : flag === FLAG_WING ? [tr * 0.9, tg * 0.82, tb * 0.82] : [tr, tg, tb];
      ctx.fillStyle =
        flag === FLAG_EYE && shape.dragon
          ? `rgb(${Math.round(255 * dim)},${Math.round(168 * dim)},${Math.round(64 * dim)})`
          : `rgb(${Math.min(255, Math.round(level * kr))},${Math.min(255, Math.round(level * kg))},${Math.min(255, Math.round(level * kb + 4))})`;
      ctx.fillRect(x + 1, y + 1, cw - 1, ch - 1);

      let color: string;
      // Dragons glint far less than sharks, so the hide reads as one surface rather than speckle.
      const accentOdds = shape.dragon ? 0.02 : 0.09;
      const whiteOdds = shape.dragon ? 0.03 : 0.13;
      if (flag === FLAG_EYE) color = shape.dragon ? "#2a1205" : "#9aa0ad";
      else if (flag === FLAG_JAW) color = "#efe3cc";
      else if (flag === FLAG_WING) color = roll < 0.01 ? accents[key % accents.length] : "#120e10";
      else if (flag === FLAG_MARK) color = `rgb(${Math.round(70 * tr)},${Math.round(70 * tg)},${Math.round(70 * tb)})`;
      else if (roll < accentOdds) color = accents[key % accents.length];
      else if (roll < whiteOdds) color = "#ffffff";
      else color = shade > 0.55 ? "#0e0f13" : "#1b1d24";
      ctx.fillStyle = color;
      ctx.fillText(glyph, x + cw / 2, y + ch / 2 + 1);
    }
  }

  /**
   * One dragon cell, drawn the way ascii-sharks draws its sharks: a shaded block
   * with a dense glyph in near-black ink, so the hide reads as text, and a few
   * cells glinting pale starlight at any moment, re-rolled on a body-anchored key so the
   * glints ride with the skin and the glyph shapes never flip. Horns, spikes and
   * claws are a lighter shade of the hide; the wing membrane a darker one, with
   * pale hatching; the white eyes stay the brightest cell.
   */
  private drawDragonCell(
    ctx: CanvasRenderingContext2D,
    flag: number,
    i: number,
    x: number,
    y: number,
    cw: number,
    ch: number,
    shade: number,
    dim: number,
    [tr, tg, tb]: [number, number, number],
    key: number,
    t: number,
    distant: boolean,
  ) {
    const cx = x + cw / 2;
    const cy = y + ch / 2 + 1;
    if (flag === FLAG_EYE) {
      // Moonlight white: the brightest cell on the dragon, a focal point by brightness alone.
      ctx.fillStyle = `rgb(${Math.round(244 * dim)},${Math.round(241 * dim)},${Math.round(232 * dim)})`;
      ctx.fillRect(x + 1, y + 1, cw - 1, ch - 1);
      ctx.fillStyle = "#14130f";
      ctx.fillText("|", cx, cy);
      return;
    }
    // Brightest at the head, fading toward the tail but never into mud. Kept to the sharks'
    // mid-grey: a bright hide made the same dense texture read as harsh noise.
    const fade = dim * Math.max(0.72, 0.95 - 0.3 * clamp(this.sharkS[i], 0, 1));
    let level = (46 + shade * 160) * fade;
    // Bone parts lean pale, the membrane leans dark; both stay in the dragon's own hue.
    let pale = 0;
    let glyph: string;
    let sparkles = !distant;
    if (distant) {
      // A far dragon is a silhouette with an eye: no ridge, bones, hatching or teeth, which at
      // its size only add noise. Its hide keeps the ramp at low contrast; horns stay pale.
      const membrane = flag === FLAG_WING || flag === FLAG_BONE;
      if (membrane) level = (34 + shade * 110) * fade * 0.85;
      // The head is the brightest part of a far dragon, so which way it flies reads at a glance.
      else if (this.sharkS[i] < 0.12) level *= 1.3;
      else if (flag === FLAG_HORN) {
        level = (140 + shade * 90) * fade;
        pale = 0.45;
      }
      glyph = membrane ? "." : SKIN_RAMP[clamp(Math.floor((1 - shade) * (SKIN_RAMP.length - 0.01)), 0, SKIN_RAMP.length - 1)];
      const mixD = (v: number) => v + (1 - v) * pale;
      const rgbD = (l: number) =>
        `rgb(${Math.min(255, Math.round(l * mixD(tr)))},${Math.min(255, Math.round(l * mixD(tg)))},${Math.min(255, Math.round(l * mixD(tb) + 4))})`;
      ctx.fillStyle = rgbD(level);
      ctx.fillRect(x + 1, y + 1, cw - 1, ch - 1);
      ctx.fillStyle = rgbD(level * (membrane ? 1.8 : 0.6));
      ctx.fillText(glyph, cx, cy);
      return;
    }
    if (flag === FLAG_HORN) {
      // Horns, spikes and the spade: a paler shade of the hide with a quiet glyph, so they
      // shape the outline without scattering ticks along it.
      level = (110 + shade * 80) * fade;
      pale = 0.3;
      glyph = ":";
      sparkles = false;
    } else if (flag === FLAG_WING) {
      // The membrane is shaded from its lit leading edge back to a dusky trailing edge, with
      // the fingers as lighter lines through it; a sparse ramp keeps it lighter than the hide.
      level = (34 + shade * 120) * fade * 0.85;
      glyph = shade < 0.38 ? "." : shade < 0.55 ? ":" : ";";
      sparkles = false;
    } else if (flag === FLAG_BONE) {
      level = (70 + shade * 100) * fade;
      pale = 0.2;
      const stroke = this.sharkStroke[i];
      glyph = stroke === NO_STROKE ? "=" : STROKE_GLYPHS[stroke];
      sparkles = false;
    } else if (flag === FLAG_JAW) {
      level *= 0.8;
      glyph = "v";
      sparkles = false;
    } else if (flag === FLAG_MARK) {
      level *= 0.45;
      glyph = ".";
      sparkles = false;
    } else {
      // The sharks' skin ramp, dense in shadow, with a little body-anchored jitter. The spine
      // ridge is just a touch lighter: a glyph of its own read as a seam down the back.
      if (flag === FLAG_RIDGE) level *= 1.08;
      const jitter = ((key >>> 4) % 3) - 1;
      glyph = SKIN_RAMP[clamp(Math.floor((1 - shade) * (SKIN_RAMP.length - 0.01)) + jitter, 0, SKIN_RAMP.length - 1)];
    }
    const mix = (v: number) => v + (1 - v) * pale;
    const rgb = (l: number) =>
      `rgb(${Math.min(255, Math.round(l * mix(tr)))},${Math.min(255, Math.round(l * mix(tg)))},${Math.min(255, Math.round(l * mix(tb) + 4))})`;
    ctx.fillStyle = rgb(level);
    ctx.fillRect(x + 1, y + 1, cw - 1, ch - 1);

    let ink: string;
    const tick = Math.floor(t * 1.2 + (key % 997) / 97);
    const roll = sparkles ? hash3(key, tick, 7) : 1;
    if (roll < DRAGON_SPARKLE) ink = STARLIGHT[key % STARLIGHT.length];
    else if (flag === FLAG_JAW || level < 70) ink = rgb(Math.max(level * 2.4, 120)); // pale ink on dark cells
    else ink = shade > 0.55 ? "#0e0f13" : "#1b1d24";
    ctx.fillStyle = ink;
    ctx.fillText(glyph, cx, cy);
  }

  // ── fish, dots, heat ────────────────────────────────────────────────

  /**
   * Snap each fish to a cell and bucket it by brightness: far fish are dim,
   * near fish brighter, and turning or panicking fish glint. Nearer fish
   * claim a cell first when two land in the same one.
   */
  private markFish(world: World) {
    const { fishStamp, fishBuckets, sharkFlag } = this;
    const frame = ++this.frameId;
    for (const bucket of fishBuckets) bucket.length = 0;
    for (let pass = 0; pass < 2; pass++) {
      for (const f of world.fish) {
        if (!f.alive || (f.depth > 0.78 ? 0 : 1) !== pass) continue;
        const i = this.cellIndex(f.x, f.y);
        // Planets are near the camera's focus plane; fish pass behind them.
        if (i < 0 || fishStamp[i] === frame || sharkFlag[i] || this.bodies.flag[i]) continue;
        fishStamp[i] = frame;
        const glint = clamp(Math.abs(f.turn) / 3.5, 0, 1);
        const v = 0.3 + (0.4 * (f.depth - 0.55)) / 0.45 + 0.3 * Math.max(glint, f.alarm);
        fishBuckets[clamp(Math.floor(v * FISH_ALPHAS.length), 0, FISH_ALPHAS.length - 1)].push(i);
      }
    }
  }

  private drawFish() {
    const { ctx, cw, ch, cols, fishBuckets } = this;
    for (let b = 0; b < fishBuckets.length; b++) {
      const bucket = fishBuckets[b];
      if (!bucket.length) continue;
      ctx.fillStyle = this.fishStyles[b];
      for (const i of bucket) {
        ctx.fillText("-", (i % cols) * cw + cw / 2, ((i / cols) | 0) * ch + ch / 2 + 1);
      }
    }
  }

  /** Whether a cell is free for background glyphs (no planet, shark or fish in it). */
  private isOpen(i: number) {
    return i >= 0 && !this.bodies.flag[i] && !this.sharkFlag[i] && this.fishStamp[i] !== this.frameId;
  }

  /** The Sun sits off-screen; only its warm glow reaches in from that side. */
  private drawSunGlow() {
    const { ctx, width: W, height: H } = this;
    const { sunX, sunY } = this.solar;
    const reach = Math.max(W, H) * 0.75;
    const strength = this.solar.sunGlow();
    const g = ctx.createRadialGradient(sunX, sunY, 0, sunX, sunY, Math.max(1, -sunX) + reach);
    g.addColorStop(0, `rgba(255,196,128,${(0.12 * strength).toFixed(3)})`);
    g.addColorStop(0.55, `rgba(255,170,100,${(0.035 * strength).toFixed(3)})`);
    g.addColorStop(1, "rgba(255,150,90,0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
  }

  /** Dim motes of interplanetary dust, drawn as small squares like the ocean dots. */
  private drawDust(t: number) {
    const { ctx, cw } = this;
    const size = Math.max(1, Math.round(cw * 0.14));
    for (const m of this.space.dust) {
      const y = m.y + Math.sin(t * 0.3 + m.phase) * 3;
      if (!this.isOpen(this.cellIndex(m.x, y))) continue;
      ctx.fillStyle = this.dustStyles[clamp(Math.floor(m.alpha * SPACE_LEVELS), 0, SPACE_LEVELS - 1)];
      ctx.fillRect(Math.round(m.x), Math.round(y), size, size);
    }
  }

  /**
   * Stars snap to cell centres, one glyph per cell, and shimmer slightly.
   * The brightest carry a dim cross of dots in the neighbouring cells.
   */
  private drawStars(t: number) {
    const { ctx, cw, ch, cols, rows } = this;
    for (const s of this.space.stars) {
      const col = Math.floor(s.x / cw);
      const row = Math.floor(s.y / ch);
      if (col < 0 || row < 0 || col >= cols || row >= rows) continue;
      const i = row * cols + col;
      if (!this.isOpen(i)) continue;
      const shimmer = 0.88 + 0.12 * Math.sin(t * s.freq + s.phase);
      const a = s.mag * shimmer;
      const styles = this.starStyles[s.color];
      ctx.fillStyle = styles[clamp(Math.floor(a * SPACE_LEVELS), 0, SPACE_LEVELS - 1)];
      const x = col * cw + cw / 2;
      const y = row * ch + ch / 2 + 1;
      ctx.fillText(Space.glyph(s.mag), x, y);
      if (s.mag > 0.9) {
        ctx.fillStyle = styles[clamp(Math.floor(a * 0.3 * SPACE_LEVELS), 0, SPACE_LEVELS - 1)];
        for (const [dc, dr] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
          const c = col + dc;
          const r = row + dr;
          if (c < 0 || r < 0 || c >= cols || r >= rows || !this.isOpen(r * cols + c)) continue;
          ctx.fillText("·", x + dc * cw, y + dr * ch);
        }
      }
    }
  }

  private drawHeat() {
    const { ctx, heat, cols, cw, ch } = this;
    for (let i = 0; i < heat.length; i++) {
      const h = heat[i];
      if (h < 0.08) continue;
      const col = i % cols;
      const row = (i / cols) | 0;
      ctx.fillStyle = h > 0.5 ? `rgba(255,120,60,${h.toFixed(2)})` : `rgba(220,40,40,${(h * 1.6).toFixed(2)})`;
      ctx.fillText(h > 0.6 ? "*" : "·", col * cw + cw / 2, row * ch + ch / 2 + 1);
    }
  }

  /**
   * Every cell's dot twinkles on its own clock, is modulated by slow
   * caustic light bands, and flares cyan where the wake field is strong.
   * Dots are bucketed by colour/alpha so each bucket is one fillStyle.
   */
  private drawDots(t: number) {
    const { ctx, cols, rows, cw, ch, dotKind, dotPhase, dotFreq, energy, sharkFlag, sharkShadow, fishStamp, frameId } = this;
    const { bucketOf, bucketOrder, bucketCounts } = this;
    const n = cols * rows;
    const SKIP = bucketCounts.length - 1;
    bucketCounts.fill(0);

    for (let i = 0; i < n; i++) {
      const e = energy[i];
      const kind = dotKind[i];
      if (sharkFlag[i] || this.bodies.flag[i] || fishStamp[i] === frameId || (kind === 0 && e < 0.45)) {
        bucketOf[i] = SKIP;
        continue;
      }
      let bucket: number;
      if (e > 0.45) {
        const level = clamp(Math.floor((e - 0.45) * 5), 0, ALPHA_LEVELS - 1);
        bucket = WAKE * ALPHA_LEVELS + level;
      } else {
        const col = i % cols;
        const row = (i / cols) | 0;
        // Dots stay bright and crisp; the twinkle is a gentle breathe, not a fade.
        const twinkle = 0.5 + 0.5 * Math.sin(t * dotFreq[i] + dotPhase[i]);
        const caustic = 0.85 + 0.15 * Math.sin(col * 0.11 + t * 0.35) * Math.sin(row * 0.17 - t * 0.27);
        let v = clamp((0.55 + 0.45 * twinkle) * caustic + e * 2, 0, 1);
        if (sharkShadow[i]) v *= 0.2;
        bucket = (kind - 1) * ALPHA_LEVELS + clamp(Math.floor(v * ALPHA_LEVELS), 0, ALPHA_LEVELS - 1);
      }
      bucketOf[i] = bucket;
      bucketCounts[bucket]++;
    }

    // Counting sort cells by bucket.
    const starts = new Int32Array(bucketCounts.length);
    for (let b = 1; b < bucketCounts.length; b++) starts[b] = starts[b - 1] + bucketCounts[b - 1];
    const cursor = starts.slice();
    for (let i = 0; i < n; i++) {
      const b = bucketOf[i];
      if (b !== SKIP) bucketOrder[cursor[b]++] = i;
    }

    const small = Math.max(2, Math.round(cw * 0.19));
    const large = small + 1;
    for (let b = 0; b < SKIP; b++) {
      const count = bucketCounts[b];
      if (!count) continue;
      ctx.fillStyle = this.dotStyles[b];
      const size = b >= WAKE * ALPHA_LEVELS ? large : small;
      const start = starts[b];
      for (let k = start; k < start + count; k++) {
        const i = bucketOrder[k];
        const col = i % cols;
        const row = (i / cols) | 0;
        // Sit the dot low-right in its cell, as in the reference.
        ctx.fillRect(Math.round(col * cw + cw * 0.66 - size / 2), Math.round(row * ch + ch * 0.64 - size / 2), size, size);
      }
    }
  }
}
