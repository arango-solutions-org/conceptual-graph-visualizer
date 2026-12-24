import react from "@vitejs/plugin-react";
import { resolve } from "node:path";
import { defineConfig } from "vite";

// The dev harness: `npm run harness` serves it, `npm run harness:build` writes harness/dist.
// index.html is the spec explorer; arena.html the live arena. With CGV_API_URL set to where
// services/backend listens, such as http://127.0.0.1:8001, the arena shows its sources.
const api = process.env.CGV_API_URL;

export default defineConfig({
  root: import.meta.dirname,
  base: "./",
  plugins: [react()],
  define: { __CGV_API__: JSON.stringify(Boolean(api)) },
  server: api ? { proxy: { "/api": api } } : {},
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
