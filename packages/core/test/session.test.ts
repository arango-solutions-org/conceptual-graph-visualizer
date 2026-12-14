import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  GraphSession,
  expandColumns,
  resolveColumns,
  resolveVisualState,
  type DisplaySpec,
  type GraphView,
  type OntologyModel,
  type Point2D,
} from "../src/node.js";

const VECTORS = join(import.meta.dirname, "../../../../crates/cgv-core/tests/vectors");

interface Fixture {
  name: string;
  spec: DisplaySpec;
  view: GraphView;
  ontology: OntologyModel;
}
// Every graph the shared cases resolve: the conformance fixture and its variants.
const fixtures: Fixture[] = (JSON.parse(readFileSync(join(VECTORS, "cases.json"), "utf8")) as Array<{ name: string; op: string; input: Fixture }>)
  .filter((c) => c.op === "resolveVisualState" || c.op === "resolveColumns")
  .map((c) => ({ name: c.name, spec: c.input.spec, view: c.input.view, ontology: c.input.ontology }));

describe("GraphSession and the column answer", () => {
  it("has fixtures to run on", () => {
    assert.ok(fixtures.length >= 5);
  });

  it("columns, expanded, are the same resolved state as resolveVisualState", () => {
    for (const f of fixtures) {
      for (const theme of [undefined, "light", "dark"] as const) {
        const columns = resolveColumns(f.spec, f.view, f.ontology, { theme });
        assert.deepEqual(expandColumns(columns, f.view, columns), resolveVisualState(f.spec, f.view, f.ontology, { theme }), f.name);
      }
    }
  });

  it("a session repaint is the same as a one-off call, in both shapes, however often it runs", () => {
    for (const f of fixtures) {
      const session = new GraphSession(f.view, f.ontology);
      try {
        for (const theme of [undefined, "light", undefined] as const) {
          const want = resolveVisualState(f.spec, f.view, f.ontology, { theme });
          assert.deepEqual(session.resolve(f.spec, { theme }), want, f.name);
          assert.deepEqual(expandColumns(session.resolveColumns(f.spec, { theme }), f.view, session), want, f.name);
        }
      } finally {
        session.close();
      }
    }
  });

  it("pinned positions are kept across repaints, and null returns to the spec's layout", () => {
    const f = fixtures[0]!;
    const pinned = new Map<string, Point2D>(f.view.nodes.map((n, i) => [n.id, { x: 1000 + i, y: -7.5 * (i + 1) }]));
    const session = new GraphSession(f.view, f.ontology);
    try {
      session.setPositions(pinned);
      for (let repaint = 0; repaint < 2; repaint++) {
        const state = session.resolve(f.spec);
        for (const [id, at] of pinned) assert.deepEqual({ x: state.nodes[id]!.x, y: state.nodes[id]!.y }, at);
        assert.deepEqual(state, resolveVisualState(f.spec, f.view, f.ontology, { frozenPositions: pinned }));
      }
      session.setPositions(null);
      assert.deepEqual(session.resolve(f.spec), resolveVisualState(f.spec, f.view, f.ontology));
    } finally {
      session.close();
    }
  });

  it("reports the canonical order and the edges it dropped", () => {
    const f = fixtures[0]!;
    const view: GraphView = {
      ...f.view,
      nodes: [...f.view.nodes].reverse(),
      edges: [...f.view.edges, { id: "dangling", source: f.view.nodes[0]!.id, target: "no-such-node" }],
    };
    const before = new GraphSession(f.view, f.ontology);
    const session = new GraphSession(view, f.ontology);
    try {
      const ids = session.nodeOrder.map((i) => view.nodes[i]!.id);
      assert.deepEqual(ids, [...ids].sort());
      assert.equal(session.droppedEdges, before.droppedEdges + 1);
      assert.equal(session.edgeOrder.length, before.edgeOrder.length);
      assert.equal(session.edgeOrder.length + session.droppedEdges, view.edges.length);
    } finally {
      before.close();
      session.close();
    }
  });

  it("two open sessions do not share state, and a closed one refuses to repaint", () => {
    const [a, b] = [fixtures[0]!, fixtures[1]!];
    const first = new GraphSession(a.view, a.ontology);
    const second = new GraphSession(b.view, b.ontology);
    first.setPositions(new Map(a.view.nodes.map((n) => [n.id, { x: 5, y: 5 }])));
    assert.deepEqual(second.resolve(b.spec), resolveVisualState(b.spec, b.view, b.ontology));
    first.close();
    first.close();
    assert.throws(() => first.resolve(a.spec), /no open graph/);
    assert.deepEqual(second.resolve(b.spec), resolveVisualState(b.spec, b.view, b.ontology));
    second.close();
  });
});
