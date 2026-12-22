import react from "@vitejs/plugin-react";
import { resolve } from "node:path";
import { defineConfig } from "vite";

// The dev harness: `npm run harness` serves it, `npm run harness:build` writes harness/dist.
// index.html is the spec explorer; arena.html the live arena.
export default defineConfig({
  root: import.meta.dirname,
  base: "./",
  plugins: [react()],
  build: {
    outDir: "dist",
    emptyOutDir: true,
    sourcemap: true,
    // Two pages: the spec explorer and the live arena.
    rollupOptions: {
      input: {
        index: resolve(import.meta.dirname, "index.html"),
        arena: resolve(import.meta.dirname, "arena.html"),
      },
    },
  },
});
