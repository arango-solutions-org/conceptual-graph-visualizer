import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The dev harness: `npm run harness` serves it, `npm run harness:build` writes harness/dist.
export default defineConfig({
  root: import.meta.dirname,
  base: "./",
  plugins: [react()],
  build: { outDir: "dist", emptyOutDir: true, sourcemap: true },
});
