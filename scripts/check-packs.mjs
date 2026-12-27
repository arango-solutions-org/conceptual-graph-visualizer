#!/usr/bin/env node
// Packs the packages as from a fresh clone, and checks that each tarball holds every file that its
// package.json points to. From the repository root:  node scripts/check-packs.mjs
//
// Deletes and rebuilds their dist directories, and keeps no tarball.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const packages = readdirSync(join(root, "packages"))
  .map((name) => join(root, "packages", name))
  .filter((directory) => existsSync(join(directory, "package.json")));

/** Every path in a package's `exports`, whatever the conditions around it. */
const pathsIn = (entry) => (typeof entry === "string" ? [entry] : Object.values(entry).flatMap(pathsIn));

for (const directory of packages) rmSync(join(directory, "dist"), { recursive: true, force: true });
let missing = 0;
for (const directory of packages) {
  const manifest = JSON.parse(readFileSync(join(directory, "package.json"), "utf8"));
  const out = mkdtempSync(join(tmpdir(), "cgv-pack-"));
  try {
    execFileSync("npm", ["pack", "--silent", "--pack-destination", out], { cwd: directory, stdio: ["ignore", "ignore", "inherit"] });
    const [tarball] = readdirSync(out);
    const held = new Set(execFileSync("tar", ["-tzf", join(out, tarball)], { encoding: "utf8" }).split("\n"));
    const wanted = new Set([manifest.main, manifest.types, ...pathsIn(manifest.exports)]);
    for (const path of wanted) {
      if (held.has(path.replace(/^\./, "package"))) continue;
      console.error(`${manifest.name}: ${path} is not in the tarball`);
      missing += 1;
    }
    console.log(`${manifest.name}: ${held.size - 1} files, ${wanted.size} paths checked`);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}
process.exit(missing ? 1 : 0);
