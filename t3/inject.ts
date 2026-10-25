/**
 * The scene, mounted behind T3 Code's chat. Loaded into T3 Code's window by t3/launch.mjs.
 *
 * A fixed, full-window canvas sits under the app (pointer events pass through), dimmed so
 * text stays readable, and the app's own page backgrounds are made see-through so the scene
 * shows behind them. It pauses while the window is hidden. Running it again replaces it.
 */
import { cellOptions } from "../src/puppet";
import { OceanEngine } from "../src";

declare global {
  interface Window {
    __spaceDragons?: { engine: OceanEngine; canvas: HTMLCanvasElement; style: HTMLStyleElement; cellOptions: typeof cellOptions };
  }
}

/** How strongly the scene shows behind the chat (0–1). */
const STRENGTH = 0.55;

function mount() {
  const old = window.__spaceDragons;
  if (old) {
    old.engine.destroy();
    old.canvas.remove();
    old.style.remove();
  }
  const canvas = document.createElement("canvas");
  canvas.setAttribute("aria-hidden", "true");
  canvas.style.cssText = `position:fixed;inset:0;width:100vw;height:100vh;z-index:0;pointer-events:none;opacity:${STRENGTH};font-family:ui-monospace,Menlo,monospace`;
  document.body.prepend(canvas);
  const style = document.createElement("style");
  // The page and its main panels go see-through; the app's own content stays above the scene.
  style.textContent = `
    html, body { background: #000 !important; }
    body > *:not(canvas) { position: relative; z-index: 1; }
    #root, #root > div, main { background: transparent !important; }
    /* T3's page layers (main pane, header, sidebar) paint solid fills; clear only those. */
    #root :is(div, header, main).bg-background,
    #root div.bg-sidebar { background: transparent !important; }
  `;
  document.head.append(style);
  const engine = new OceanEngine(canvas);
  window.__spaceDragons = { engine, canvas, style, cellOptions };
}

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", mount, { once: true });
else mount();
