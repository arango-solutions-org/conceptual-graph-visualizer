/**
 * Node entry point: loads the WebAssembly module from disk at import, so every function of
 * the package can be called straight away. Browsers and bundlers get `index.ts`, where the
 * host awaits `init` itself.
 */

import { readFileSync } from "node:fs";
import { initSync } from "./wasm.js";

initSync(readFileSync(new URL("./cgv_core.wasm", import.meta.url)));

export * from "./index.js";
