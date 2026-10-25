import { defineConfig } from "vite";

// One self-contained script for T3 Code: the scene plus the dragon photo, inlined.
export default defineConfig({
  build: {
    outDir: "dist-t3",
    emptyOutDir: true,
    assetsInlineLimit: 10_000_000,
    lib: { entry: "t3/inject.ts", name: "SpaceDragons", formats: ["iife"], fileName: () => "space-dragons.js" },
  },
});
