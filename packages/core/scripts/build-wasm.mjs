#!/usr/bin/env node
// Builds the Rust core (crates/cgv-wasm) to WebAssembly and copies the module into each
// directory named, as cgv_core.wasm, next to the compiled JavaScript that loads it.
//
//   node scripts/build-wasm.mjs <directory>...
//
// Needs cargo; the compiler version and the wasm32 target come from rust-toolchain.toml.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const repo = fileURLToPath(new URL("../../../", import.meta.url));
execFileSync("cargo", ["build", "--quiet", "--locked", "-p", "cgv-wasm", "--target", "wasm32-unknown-unknown", "--profile", "wasm"], {
  cwd: repo,
  stdio: "inherit",
});
const built = join(repo, "target/wasm32-unknown-unknown/wasm/cgv_wasm.wasm");
for (const directory of process.argv.slice(2)) {
  mkdirSync(directory, { recursive: true });
  copyFileSync(built, join(directory, "cgv_core.wasm"));
}
