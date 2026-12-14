import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { coreVersion, isReady } from "../src/node.js";

const SRC = join(import.meta.dirname, "../src");

/** Runs a script in a fresh Node process, so the module starts unloaded, and returns what it printed. */
function inFreshProcess(script: string): unknown {
  const out = execFileSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8" });
  return JSON.parse(out);
}

describe("loading the core", () => {
  it("the Node entry point is ready at import", () => {
    assert.equal(isReady(), true);
    assert.match(coreVersion(), /^\d+\.\d+\.\d+/);
  });

  it("the default entry point needs init first, then works, and a second init changes nothing", () => {
    const index = pathToFileURL(join(SRC, "index.js")).href;
    const wasm = join(SRC, "cgv_core.wasm");
    const report = inFreshProcess(`
      import { readFileSync } from "node:fs";
      const core = await import(${JSON.stringify(index)});
      const report = { readyBefore: core.isReady(), errorBefore: null };
      try { core.validateSpec({}); } catch (e) { report.errorBefore = e.message; }
      const bytes = readFileSync(${JSON.stringify(wasm)});
      await core.init(Promise.resolve(bytes));
      report.readyAfter = core.isReady();
      report.valid = core.validateSpec({}).valid;
      const view = { nodes: [{ id: "a", label: "a" }], edges: [] };
      const ontology = { ref: { system: "external", ontology_id: "o", version: "1" }, classes: [], subClassEdges: [], properties: [] };
      const session = new core.GraphSession(view, ontology);
      await core.init(bytes);
      core.initSync(bytes);
      report.sessionSurvivesSecondInit = session.nodeOrder.length === 1 && (session.setPositions(null), true);
      session.close();
      console.log(JSON.stringify(report));
    `);
    assert.deepEqual(report, {
      readyBefore: false,
      errorBefore: "@cgv/core: the core is not loaded; await init() first",
      readyAfter: true,
      valid: false,
      sessionSurvivesSecondInit: true,
    });
  });
});
