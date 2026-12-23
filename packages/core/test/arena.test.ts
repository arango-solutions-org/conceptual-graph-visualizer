import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { GraphWorkerClient, readArenaColumns, type DisplaySpec, type OntologyModel } from "../src/node.js";

const ontology: OntologyModel = {
  ref: { system: "aoe", ontology_id: "arena", version: "v1" },
  classes: [],
  subClassEdges: [],
  properties: [],
};

const spec = (algorithm: "grid" | "circular"): DisplaySpec => ({
  specVersion: "1.0",
  id: "arena-spec",
  ontologyRef: ontology.ref,
  palette: { theme: "dark" },
  styles: { defaults: { nodeColor: "#112233", nodeSize: 9 } },
  layout: { algorithm, seed: 7 },
});

describe("GraphWorkerClient", () => {
  it("falls back to the loaded module and keeps a pinned node through a repaint", async () => {
    const wasm = readFileSync(new URL("../src/cgv_core.wasm", import.meta.url));
    const client = await GraphWorkerClient.create(wasm);
    assert.equal(client.usingWorker, false);
    const handle = await client.open(ontology);
    await client.applyDelta(handle, {
      upsertNodes: [
        {
          id: "a",
          label: "A",
          classes: ["A"],
          attributes: { riskScore: null },
          attributeState: { riskScore: "partial" },
          x: 4,
          y: 5,
        },
        { id: "b", label: "B" },
      ],
      upsertEdges: [{ id: "e", source: "a", target: "b" }],
      anchorSeedIds: ["a"],
    });
    const merged = await client.applyDelta(handle, {
      upsertNodes: [
        {
          id: "a",
          classes: ["B"],
          attributes: { riskScore: 0.25 },
          provenance: { citations: [{ query: "q" }] },
          x: 80,
          y: 80,
        },
      ],
    });
    const upserted = merged.upserted?.[0];
    assert.equal(upserted?.["x"], 4);
    assert.equal(upserted?.["attributeState"] && (upserted["attributeState"] as { riskScore: string }).riskScore, "present");
    assert.deepEqual(upserted?.["classes"], ["A", "B"]);

    await client.pinPositions(handle, { a: { x: 4, y: 5 } });
    const dark = await client.resolve(handle, spec("grid"), "dark");
    const light = await client.resolve(handle, spec("circular"), "light");
    assert.ok(dark.x instanceof Float32Array);
    assert.ok(dark.color instanceof Uint32Array);
    assert.ok(dark.shape instanceof Uint8Array);
    assert.equal(dark.ids[0], "a");
    assert.equal(dark.x[0], light.x[0]);
    assert.equal(dark.y[0], light.y[0]);
    assert.notEqual(dark.color[0], light.color[0]);
    assert.equal(dark.flags[0]! & 1, 1);
    assert.ok(Math.hypot((light.x[1] ?? 0) - (light.x[0] ?? 0), (light.y[1] ?? 0) - (light.y[0] ?? 0)) > 1);

    const full = await client.resolve(handle, spec("grid"), "dark", { resolved: true });
    assert.equal(dark.resolved, undefined);
    assert.equal(full.resolved?.nodes.x.length, full.ids.length);
    assert.equal(full.resolved?.edges.width.length, full.edgeIds.length);
    assert.equal(full.resolved?.nodes.x[0], full.x[0]);
    const step = await client.stepLayout(handle, { ticks: 1 });
    assert.deepEqual(step.edgeIds, ["e"]);

    const collapsed = await client.collapseNeighborhood(handle, "a");
    assert.deepEqual(collapsed.removedNodeIds, ["b"]);

    const undone = await client.undo(handle);
    assert.deepEqual(
      undone.delta?.upsertNodes.map((node) => node["id"]),
      ["b"],
    );
    assert.deepEqual(undone.delta?.upsertEdges.map((edge) => edge["id"]), ["e"]);
    assert.equal(undone.nodeCount, 2);
    assert.equal(undone.canRedo, true);
    const redone = await client.redo(handle);
    assert.deepEqual(redone.delta?.removeNodeIds, ["b"]);
    assert.equal(redone.canRedo, false);
    assert.equal(await client.close(handle), true);
    client.dispose();
  });

  it("keeps where an edge came from, and says with the drawing what the result leaves out", async () => {
    const client = await GraphWorkerClient.create(readFileSync(new URL("../src/cgv_core.wasm", import.meta.url)));
    const handle = await client.open(ontology);
    const citations = [{ source_id: "ledger", native_query: "FOR t IN transfers RETURN t" }];
    await client.applyDelta(handle, {
      upsertNodes: [{ id: "a" }, { id: "b" }],
      upsertEdges: [{ id: "e", source: "a", target: "b", provenance: { source: "ledger", citations } }],
    });
    const metaNow = async () => (await client.resolve(handle, spec("grid"), "dark", { resolved: true })).meta;
    assert.equal(await metaNow(), null);
    await client.applyDelta(handle, { meta: { partial: true, failedSources: ["crm"] } });
    assert.deepEqual(await metaNow(), { partial: true, failedSources: ["crm"] });
    await client.undo(handle);
    assert.equal(await metaNow(), null);
    // As a plain dump of the Python models gives it.
    const nulls = { source: null, citations: null } as unknown as { source?: string };
    const taken = await client.applyDelta(handle, { upsertNodes: [{ id: "a", provenance: nulls }], upsertEdges: [{ id: "f", source: "a", target: "b", provenance: nulls }] });
    assert.equal(taken.edgeCount, 2);
    await client.undo(handle);
    // The edge's citations go and come back with it.
    await client.undo(handle);
    const [edge] = (await client.redo(handle)).delta!.upsertEdges;
    assert.deepEqual([edge!["citations"], edge!["provenanceSource"]], [citations, "ledger"]);
    assert.equal("meta" in (await client.resolve(handle, spec("grid"), "dark")), false);
    await client.close(handle);
    client.dispose();
  });

  it("throws when columns cannot be read, and returns an empty column only when it is empty", async () => {
    const wasm = readFileSync(new URL("../src/cgv_core.wasm", import.meta.url));
    const client = await GraphWorkerClient.create(wasm);
    const handle = await client.open(ontology);
    // These used to come back as seven zero-length arrays, the same as an empty graph.
    assert.throws(() => readArenaColumns(handle), /readArenaColumns: arena \d+ has no columns yet/);
    assert.throws(() => readArenaColumns(987654), /readArenaColumns: no open arena with handle 987654/);

    await client.applyDelta(handle, { upsertNodes: [{ id: "solo", label: "solo" }] });
    await client.resolve(handle, spec("grid"));
    const columns = readArenaColumns(handle);
    assert.equal(columns.x.length, 1);
    assert.equal(columns.index.length, 0, "no edges is an empty index, not an error");

    // A delta that changes the node set drops the columns until the next resolve.
    await client.applyDelta(handle, { upsertNodes: [{ id: "second", label: "second" }] });
    assert.throws(() => readArenaColumns(handle), /has no columns yet/);

    // A step repaints with the last resolved spec, so the new node is styled, not blank.
    await client.rememberView(handle, { before: { layout: "force" }, after: { layout: "circular" }, layout: true });
    assert.deepEqual((await client.undo(handle)).view, { layout: "force" });
    assert.deepEqual((await client.redo(handle)).view, { layout: "circular" });
    const arranged = await client.arrange(handle, "circular");
    assert.equal(arranged.settled, true);
    assert.equal(arranged.x.length, arranged.ids.length);
    await assert.rejects(client.arrange(handle, "spiral" as "grid"), /spiral/);
    const stepped = await client.stepLayout(handle, { ticks: 3 });
    assert.deepEqual(stepped.ids, ["second", "solo"]);
    assert.deepEqual([...stepped.size], [9, 9]);
    assert.equal(stepped.color[0], stepped.color[1]);
    assert.notEqual(stepped.color[0], 0);
    assert.equal(await client.close(handle), true);
    client.dispose();
  });
});
