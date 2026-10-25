/**
 * Debug-only flight measurements (loaded by demo.ts with ?debug): runs the simulation fast, without
 * drawing, and reports how the dragons fly. The same tests run before and after a change.
 *
 *   await devsim.measure(600)  → U-turns on trips, off-screen time, overlap, turning smoothness
 */
/* eslint-disable @typescript-eslint/no-explicit-any */

type Engine = any;

export function installDevSim(engine: Engine) {
  const dt = 1 / 60;

  /** One fixed step of camera + world, in the order the engine itself uses. */
  const advance = () => {
    if (typeof engine.simStep === "function") {
      engine.simStep(dt);
      return;
    }
    // Older engines: the world stepped first, the camera later, inside drawing.
    const w = engine.world;
    const r = engine.renderer;
    const sol = r.solar;
    w.step(dt);
    sol.step(dt);
    w.drift.x = sol.driftX;
    w.drift.y = sol.driftY;
    w.travelling = sol.travelling;
    w.departIn = sol.departIn;
    if (w.departIn < 8) w.nextDir = sol.nextDirection();
    w.obstacles = sol.bodies
      .filter((b: any) => b.visible && b.r > r.ch * 2.5)
      .map((b: any) => ({ x: b.x, y: b.y, r: b.r * (b.name === "saturn" ? 2.1 : 1) }));
  };

  const measure = (seconds: number) => {
    engine.disposed = true;
    cancelAnimationFrame(engine.raf);
    const w = engine.world;
    const sol = engine.renderer.solar;
    const sh = w.sharks as any[];
    const len = (s: any) => s.drawLength ?? s.length;
    const big = len(sh[0]) >= len(sh[1]) ? 0 : 1;
    const H = sh.map(() => [] as number[]);
    const OFF = sh.map(() => [] as boolean[]);
    const TR: boolean[] = [];
    const DRIFT: { x: number; y: number }[] = [];
    let close = 0;
    for (let i = 0; i < seconds * 60; i++) {
      advance();
      TR.push(sol.travelling);
      DRIFT.push({ x: sol.driftX, y: sol.driftY });
      const [a, b] = sh;
      const ma = (a.nodes.length / 4) | 0;
      const mb = (b.nodes.length / 4) | 0;
      if (Math.hypot(a.nodes[ma * 2] - b.nodes[mb * 2], a.nodes[ma * 2 + 1] - b.nodes[mb * 2 + 1]) < (len(a) + len(b)) * 0.35) close++;
      sh.forEach((s, k) => {
        H[k].push(s.heading);
        let out = 0;
        const n = s.nodes.length / 2;
        for (let j = 0; j < n; j++) {
          const x = s.nodes[j * 2];
          const y = s.nodes[j * 2 + 1];
          if (x < 0 || x > w.width || y < 0 || y > w.height) out++;
        }
        OFF[k].push(out / n > 0.5);
      });
    }
    const N = TR.length;
    // Trips: windows of each trip's first 15 s.
    const starts: number[] = [];
    for (let i = 1; i < N; i++) if (TR[i] && !TR[i - 1]) starts.push(i);
    const reversals = sh.map((_, k) => {
      let n = 0;
      for (const s0 of starts) {
        let aligned = false;
        for (let i = s0; i < Math.min(N, s0 + 15 * 60) && TR[i]; i++) {
          const d = DRIFT[i];
          const m = Math.hypot(d.x, d.y);
          if (m < 20) continue;
          const c = (-Math.cos(H[k][i]) * d.x - Math.sin(H[k][i]) * d.y) / m;
          if (c > 0.6) aligned = true;
          else if (aligned && c < -0.2) {
            n++;
            break;
          }
        }
      }
      return n;
    });
    // Wobbles on trips: once flying the way of travel, swinging more than 60° off it.
    const wobbles = sh.map((_, k) => {
      let n = 0;
      let aligned = false;
      let off = false;
      for (let i = 0; i < N; i++) {
        if (!TR[i]) {
          aligned = false;
          continue;
        }
        const d = DRIFT[i];
        const m = Math.hypot(d.x, d.y);
        if (m < 20) continue;
        const c = (-Math.cos(H[k][i]) * d.x - Math.sin(H[k][i]) * d.y) / m;
        if (c > 0.8) {
          aligned = true;
          off = false;
        } else if (aligned && c < 0.5 && !off) {
          n++;
          off = true;
        }
      }
      return n;
    });
    // Turning: rate and how fast the rate changes, from the heading itself.
    let turnMax = 0;
    let accelP99: number[] = [];
    sh.forEach((_, k) => {
      const rate: number[] = [];
      for (let i = 1; i < N; i++) rate.push(Math.atan2(Math.sin(H[k][i] - H[k][i - 1]), Math.cos(H[k][i] - H[k][i - 1])) / dt);
      const sm = rate.map((_, i) => {
        let s = 0;
        let c = 0;
        for (let j = Math.max(0, i - 6); j <= Math.min(rate.length - 1, i + 6); j++) {
          s += rate[j];
          c++;
        }
        return s / c;
      });
      for (const r of sm) turnMax = Math.max(turnMax, Math.abs(r));
      for (let i = 1; i < sm.length; i++) accelP99.push(Math.abs(sm[i] - sm[i - 1]) / dt);
    });
    accelP99 = accelP99.sort((a, b) => a - b);
    const offStat = (k: number, trip: boolean) => {
      const lens: number[] = [];
      let run = 0;
      let n = 0;
      for (let i = 0; i < N; i++) {
        if (TR[i] !== trip) continue;
        n++;
        if (OFF[k][i]) run++;
        else if (run) {
          lens.push(run / 60);
          run = 0;
        }
      }
      if (run) lens.push(run / 60);
      const tot = lens.reduce((a, b) => a + b, 0);
      return `${((100 * tot) / Math.max(1, n / 60)).toFixed(1)}% (${lens.length}x, longest ${Math.max(0, ...lens).toFixed(1)}s)`;
    };
    return {
      screen: `${w.width}x${w.height}`,
      trips: starts.length,
      uTurnsOnTrips: `big ${reversals[big]}, small ${reversals[1 - big]}`,
      wobblesOnTrips: `big ${wobbles[big]}, small ${wobbles[1 - big]}`,
      bigOffScreen: { free: offStat(big, false), trip: offStat(big, true) },
      smallOffScreen: { free: offStat(1 - big, false), trip: offStat(1 - big, true) },
      overlapping: ((100 * close) / N).toFixed(1) + "%",
      turnMax: +turnMax.toFixed(2),
      turnAccelP99: +accelP99[Math.floor(accelP99.length * 0.99)].toFixed(2),
    };
  };

  (window as unknown as { devsim: unknown }).devsim = { measure, advance };
}
