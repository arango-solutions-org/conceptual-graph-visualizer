import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const SRC_DIR = join(import.meta.dirname, "../../src");

const FORBIDDEN_PATTERNS: Array<{ name: string; regex: RegExp }> = [
  { name: "arango import", regex: /from\s+["'][^"']*arango/i },
  { name: "react import", regex: /from\s+["']react/i },
  { name: "sigma import", regex: /from\s+["']sigma/i },
  { name: "graphology import", regex: /from\s+["']graphology/i },
];

describe("packages/core source-neutrality boundary", () => {
  it("contains zero ArangoDB, React, Sigma, or Graphology imports in packages/core/src/", () => {
    const files = readdirSync(SRC_DIR).filter((f) => f.endsWith(".ts"));
    assert.ok(files.length > 0, "expected .ts source files in packages/core/src");

    for (const file of files) {
      const content = readFileSync(join(SRC_DIR, file), "utf8");
      for (const { name, regex } of FORBIDDEN_PATTERNS) {
        assert.equal(
          regex.test(content),
          false,
          `Boundary violation in packages/core/src/${file}: found forbidden ${name}`
        );
      }
    }
  });
});
