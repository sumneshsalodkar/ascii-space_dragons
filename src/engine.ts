import { DragonLayer, fineCell, snapCell } from "./puppet";
import { AsciiRenderer } from "./renderer";
import type { SolarOptions } from "./solar";
import { World, type SharkSpec } from "./world";

const STEP = 1 / 60;
const MAX_STEPS = 4;

/**
 * How hard the scene may work, for running all day behind an app. The simulation always runs
 * at its fixed 60 steps a second, so every movement is the same; only how often a frame is
 * drawn, and how finely, changes.
 */
export interface PowerPolicy {
  /** Frames a second while its window has focus, and while it doesn't (e.g. working in another app). */
  focusedFps: number;
  unfocusedFps: number;
  /** Frames a second on battery (the lower of this and the above applies). */
  batteryFps: number;
  /** Stop drawing after this many seconds without focus or input (a locked screen, a walk away). */
  idlePause: number;
  /** Most device pixels per CSS pixel to draw at (2 = full Retina, 1 = half). */
  maxDpr: number;
}

/** Full quality, never throttled: the standalone page. */
export const FULL_POWER: PowerPolicy = { focusedFps: 60, unfocusedFps: 60, batteryFps: 60, idlePause: Infinity, maxDpr: 2 };

/**
 * Wires World + AsciiRenderer to a canvas: fixed-timestep loop, resize,
 * pointer input, pausing off-screen, and prefers-reduced-motion.
 */
export class OceanEngine {
  private world: World;
  private renderer: AsciiRenderer;
  /** The dragons, drawn from the photo as a puppet on their own fine grid, over the scene. */
  private dragons: DragonLayer;
  private ctx: CanvasRenderingContext2D;
  /**
   * Width in screen pixels of the background's characters (sky, stars, planets), or 0 for the
   * dragons' own fine grid. About 5 is where characters start to read as characters.
   */
  skyCell = Number(new URLSearchParams(location.search).get("bigsky")) || 0;
  private lastDpr = 0;
  private raf = 0;
  private last = 0;
  private acc = 0;
  private visible = true;
  private reducedMotion: MediaQueryList;
  private resizeObserver: ResizeObserver;
  private intersectionObserver: IntersectionObserver;
  private disposed = false;
  private power: PowerPolicy = FULL_POWER;
  private onBattery = false;
  private lastInput = performance.now();
  private lastDraw = 0;

  /**
   * fastForward runs the whole scene that many times faster (dragons, camera tour, travel
   * and orbits alike), to review a long session in a few minutes.
   */
  constructor(
    private canvas: HTMLCanvasElement,
    sharks?: SharkSpec[],
    solar?: SolarOptions,
    private fastForward = 1,
  ) {
    // No fish in space; the dragons fly alone until comets arrive.
    this.world = new World(sharks, 0);
    this.renderer = new AsciiRenderer(canvas, solar);
    this.renderer.setFontFamily(getComputedStyle(canvas).fontFamily);
    this.renderer.pictureDragons = true;
    this.dragons = new DragonLayer();
    this.dragons.setFontFamily(getComputedStyle(canvas).fontFamily);
    this.ctx = canvas.getContext("2d")!;
    this.reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(canvas);
    this.intersectionObserver = new IntersectionObserver(([entry]) => {
      this.visible = entry.isIntersecting;
      this.schedule();
    });
    this.intersectionObserver.observe(canvas);
    document.addEventListener("visibilitychange", this.onVisibility);

    this.reducedMotion.addEventListener("change", this.onMotionPreference);
    window.addEventListener("pointermove", this.onPointerMove, { passive: true });
    window.addEventListener("pointerdown", this.onPointerDown, { passive: true });
    document.documentElement.addEventListener("pointerleave", this.onPointerLeave);
    window.addEventListener("blur", this.onPointerLeave);
    window.addEventListener("focus", this.onActivity);
    window.addEventListener("keydown", this.onActivity, { passive: true });
    // On battery or not (Chromium's Battery Status API; absent elsewhere, then treated as plugged in).
    (navigator as Navigator & { getBattery?: () => Promise<{ charging: boolean; addEventListener(t: string, f: () => void): void }> })
      .getBattery?.()
      .then((b) => {
        const update = () => {
          this.onBattery = !b.charging;
        };
        update();
        b.addEventListener("chargingchange", update);
      })
      .catch(() => {});

    this.resize();
    // Canvas text can't trigger a webfont load; once the mono face is in, redraw.
    document.fonts?.load(`600 16px ${getComputedStyle(canvas).fontFamily}`).then(() => {
      if (this.disposed) return;
      // Re-measure glyph ink now that the real face is in.
      this.renderer.setFontFamily(getComputedStyle(canvas).fontFamily);
      this.dragons.setFontFamily(getComputedStyle(canvas).fontFamily);
      if (this.reducedMotion.matches) this.drawStill();
    });
    this.schedule();
  }

  /** Seconds of scene time elapsed (faster than wall time when fast-forwarding). */
  get time() {
    return this.world.time;
  }

  destroy() {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    this.resizeObserver.disconnect();
    this.intersectionObserver.disconnect();
    document.removeEventListener("visibilitychange", this.onVisibility);
    this.reducedMotion.removeEventListener("change", this.onMotionPreference);
    window.removeEventListener("pointermove", this.onPointerMove);
    window.removeEventListener("pointerdown", this.onPointerDown);
    document.documentElement.removeEventListener("pointerleave", this.onPointerLeave);
    window.removeEventListener("blur", this.onPointerLeave);
    window.removeEventListener("focus", this.onActivity);
    window.removeEventListener("keydown", this.onActivity);
  }

  /** Set how hard the scene may work (see PowerPolicy). */
  setPowerPolicy(policy: PowerPolicy) {
    this.power = policy;
    this.resize();
    this.schedule();
  }

  /** Device pixels per CSS pixel to draw at. */
  private pixelRatio() {
    return Math.min(window.devicePixelRatio || 1, 2, this.power.maxDpr);
  }

  /** Frames a second allowed right now, or 0 to stop drawing until the user is back. */
  private allowedFps(now: number) {
    const focused = document.hasFocus();
    if (!focused && (now - this.lastInput) / 1000 > this.power.idlePause) return 0;
    let fps = focused ? this.power.focusedFps : this.power.unfocusedFps;
    if (this.onBattery) fps = Math.min(fps, this.power.batteryFps);
    return fps;
  }

  private resize() {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return;
    const dpr = this.pixelRatio();
    this.lastDpr = dpr;
    this.renderer.resize(rect.width, rect.height, dpr);
    this.world.resize(rect.width, rect.height, this.renderer.cellWidth, this.renderer.cellHeight);
    if (this.reducedMotion.matches) this.drawStill();
  }

  private schedule() {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    // Paused while off-screen or while its window or tab is hidden (minimised, another tab).
    if (this.disposed || !this.visible || document.hidden || this.reducedMotion.matches) return;
    this.last = performance.now();
    this.raf = requestAnimationFrame(this.frame);
  }

  private frame = (now: number) => {
    if (this.disposed || !this.visible || document.hidden || this.reducedMotion.matches) {
      this.raf = 0;
      return;
    }
    const fps = this.allowedFps(now);
    if (fps === 0) {
      // Idle: stop until focus or input comes back (onActivity restarts it).
      this.raf = 0;
      return;
    }
    // Throttled: wait out the rest of this frame's slot (a little early, so a 30 fps cap lands on
    // every other display frame rather than drifting). The time passed still reaches the
    // simulation on the next drawn frame, so nothing moves differently, only less often drawn.
    if (fps < 60 && now - this.lastDraw < 1000 / fps - 4) {
      this.raf = requestAnimationFrame(this.frame);
      return;
    }
    this.lastDraw = now;
    const dt = Math.min(0.1, (now - this.last) / 1000) * this.fastForward;
    this.last = now;
    this.acc += dt;
    let steps = 0;
    const maxSteps = MAX_STEPS * this.fastForward;
    while (this.acc >= STEP && steps < maxSteps) {
      this.simStep(STEP);
      this.acc -= STEP;
      steps++;
    }
    if (steps === maxSteps) this.acc = 0;
    this.draw(dt);
    this.raf = requestAnimationFrame(this.frame);
  };

  /** One fixed step: the camera first, then the world, so the dragons steer by the current view. */
  simStep(dt: number) {
    this.renderer.cameraStepped = true;
    this.renderer.stepCamera(this.world, dt);
    this.world.step(dt);
  }

  /** Reduced motion: let the ecosystem settle, then show a single frame. */
  private drawStill() {
    if (this.world.time < 4) {
      for (let i = 0; i < 240; i++) this.simStep(STEP);
    }
    this.draw(STEP);
  }

  /** The scene, then the dragons laid over it. */
  private draw(dt: number) {
    // Moving the window to a screen with a different pixel density doesn't resize the canvas.
    const dpr = this.pixelRatio();
    if (dpr !== this.lastDpr) this.resize();
    // The whole scene shares the dragons' fine grid, unless the background asks for bigger characters.
    const cell = fineCell(this.world, dpr);
    const k = cell && this.skyCell ? this.skyCell / (cell.cw * dpr) : 1;
    this.renderer.fineCell = cell && snapCell(cell.cw * k, cell.ch * k, dpr);
    this.renderer.render(this.world, dt);
    const rect = this.canvas.getBoundingClientRect();
    if (this.dragons.render(this.world, rect.width, rect.height, dpr, this.renderer.occluders(), this.renderer.bodyMask())) {
      this.ctx.setTransform(1, 0, 0, 1, 0, 0);
      this.ctx.drawImage(this.dragons.canvas, 0, 0, this.canvas.width, this.canvas.height);
    }
    // Belt rocks nearer than the dragons pass in front of them.
    const front = this.renderer.frontLayer(this.world.time);
    if (front) {
      this.ctx.setTransform(1, 0, 0, 1, 0, 0);
      this.ctx.drawImage(front, 0, 0, this.canvas.width, this.canvas.height);
    }
  }

  private onVisibility = () => {
    this.schedule();
  };

  private onMotionPreference = () => {
    if (this.reducedMotion.matches) {
      cancelAnimationFrame(this.raf);
      this.drawStill();
    } else {
      this.schedule();
    }
  };

  private toLocal(e: PointerEvent) {
    const rect = this.canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const inside = x >= 0 && y >= 0 && x <= rect.width && y <= rect.height;
    return { x, y, inside };
  }

  /** The user is here (focus, a key, the pointer): note it, and wake from an idle pause. */
  private onActivity = () => {
    this.lastInput = performance.now();
    if (!this.raf) this.schedule();
  };

  private onPointerMove = (e: PointerEvent) => {
    this.onActivity();
    const { x, y, inside } = this.toLocal(e);
    const p = this.world.pointer;
    p.x = x;
    p.y = y;
    p.active = inside && e.pointerType !== "touch";
  };

  private onPointerDown = (e: PointerEvent) => {
    const { x, y, inside } = this.toLocal(e);
    if (inside && !this.reducedMotion.matches) this.world.splash(x, y);
  };

  private onPointerLeave = () => {
    this.world.pointer.active = false;
  };
}
