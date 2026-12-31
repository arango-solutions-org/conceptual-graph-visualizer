import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  buildContextMenu,
  canonicalizeGraphView,
  classSummary,
  computeDeterministicLayout,
  computeTreeColorsPalette,
  iconNames,
  fabricRelations,
  findRootClass,
  getLegalPropertiesForClass,
  identityKeys,
  isSubclassOf,
  layerSpecs,
  mintConceptualEdgeId,
  mintConceptualId,
  projectCdfEnvelope,
  ontologyLook,
  openTheme,
  projectSparqlResult,
  resolveColumns,
  resolveEffectiveClass,
  resolveVisualState,
  ruleTerms,
  styleSettings,
  validateSpec,
  widenFabricQuery,
  type GraphView,
} from "../src/node.js";
import { callRaw } from "../src/wasm.js";

// The cases every build of the Rust core is held to, and the answers recorded from the native build.
const VECTORS = join(import.meta.dirname, "../../../../crates/cgv-core/tests/vectors");

interface Case {
  name: string;
  op: string;
  /** Shaped differently for every operation, so left untyped. */
  input: any;
}
const cases: Case[] = JSON.parse(readFileSync(join(VECTORS, "cases.json"), "utf8"));
const expected: Array<{ name: string; answer: string }> = JSON.parse(readFileSync(join(VECTORS, "expected.json"), "utf8"));

const positions = (frozen: Record<string, { x: number; y: number }> | undefined) =>
  frozen ? new Map(Object.entries(frozen)) : undefined;

const viewOfIds = (input: { nodes: string[]; edges: [string, string, string][] }): GraphView => ({
  nodes: input.nodes.map((id) => ({ id, label: id })),
  edges: input.edges.map(([id, source, target]) => ({ id, source, target })),
});

/** What the typed function for an operation returns, in the shape the core's own answer has. */
const typed: Record<string, (input: Case["input"]) => unknown> = {
  validateSpec: (i) => validateSpec(i.spec, i.ontology),
  canonicalOrder: (i) => {
    const { view, droppedEdges } = canonicalizeGraphView(viewOfIds(i));
    return { nodes: view.nodes.map((n) => n.id), edges: view.edges.map((e) => [e.id, e.source, e.target]), droppedEdges };
  },
  layout: (i) => {
    const placed = computeDeterministicLayout(viewOfIds(i), { algorithm: i.algorithm, seed: i.seed });
    return { ids: [...placed.keys()], xy: [...placed.values()].flatMap((p) => [p.x, p.y]) };
  },
  findRootClass: (i) => findRootClass(i, i.classIri),
  mintConceptualId: (i) =>
    mintConceptualId(i.rootClass, i.identityKeys, i.attributes, { tenantId: i.tenantId, ephemeralSeed: i.ephemeralSeed }),
  mintConceptualEdgeId: (i) => mintConceptualEdgeId(i.propertyIri, i.sourceId, i.targetId, i.discriminator),
  resolveVisualState: (i) =>
    resolveVisualState(i.spec, i.view, i.ontology, { theme: i.theme, frozenPositions: positions(i.frozenPositions) }),
  resolveColumns: (i) =>
    resolveColumns(i.spec, i.view, i.ontology, { theme: i.theme, frozenPositions: positions(i.frozenPositions) }),
  resolveEffectiveClass: (i) => resolveEffectiveClass(i.ontology, i.assertedClasses),
  isSubclassOf: (i) => isSubclassOf(i.ontology, i.candidateClass, i.ancestorClass),
  identityKeys: (i) => identityKeys(i.ontology, i.classIri),
  classSummary: (i) => classSummary(i.ontology, i.classIris, i.linkCounts),
  projectCdfEnvelope: ({ ontology, envelope, envelopes, ...options }) => projectCdfEnvelope(ontology, envelopes ?? envelope, options),
  widenFabricQuery: (i) => widenFabricQuery(i.ontology, i.sparql, i.catalog, i.nodes),
  fabricRelations: (i) => fabricRelations(i.ontology, i.catalog),
  projectSparqlResult: ({ ontology, result, ...options }) => projectSparqlResult(ontology, result, options),
  iconNames: () => iconNames(),
  legalProperties: (i) => getLegalPropertiesForClass(i.ontology, i.classIri),
  contextMenu: (i) => buildContextMenu(i.ontology, i.actions, i.context),
  layerSpecs: (i) => layerSpecs(i.layers, i.ontology),
  ontologyLook: (i) => ontologyLook(i.ontology),
  openTheme: (i) => openTheme(i.theme, i.ontology),
  ruleTerms: ({ ontology, classIri }) => ruleTerms(ontology, classIri),
  styleSettings: ({ spec, ontology, ...asked }) => styleSettings(spec, ontology, asked),
  treeColorsPalette: (i) => Object.fromEntries(computeTreeColorsPalette(i.ontology, i.theme)),
};

/** The recorded answer, reshaped where the typed function returns something other than the raw answer. */
const recorded: Record<string, (ok: any, input: Case["input"]) => unknown> = {
  canonicalOrder: (ok, i) => ({
    nodes: ok.nodeOrder.map((n: number) => i.nodes[n]),
    edges: ok.edgeOrder.map((n: number) => i.edges[n]),
    droppedEdges: ok.droppedEdges,
  }),
  legalProperties: (ok, i) => ok.map((place: number) => i.ontology.properties[place]),
};

describe("shared cases (crates/cgv-core/tests/vectors)", () => {
  it("has a recorded answer for every case", () => {
    assert.deepEqual(
      expected.map((e) => e.name),
      cases.map((c) => c.name)
    );
  });

  it("the WebAssembly build gives the recorded answer, byte for byte, on every case", () => {
    for (const [index, c] of cases.entries()) {
      assert.equal(callRaw(c.op, JSON.stringify(c.input)), expected[index]!.answer, c.name);
    }
  });

  it("the typed functions return the recorded answers", () => {
    const reached = new Set<string>();
    for (const [index, c] of cases.entries()) {
      const answer = JSON.parse(expected[index]!.answer);
      const fn = typed[c.op];
      if (!fn) continue;
      reached.add(c.op);
      if ("error" in answer) {
        assert.throws(() => fn(c.input), new RegExp(answer.error.slice(0, 20).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")), c.name);
      } else {
        const want = recorded[c.op]?.(answer.ok, c.input) ?? answer.ok;
        assert.deepEqual(fn(c.input), want, c.name);
      }
    }
    assert.deepEqual([...reached].sort(), Object.keys(typed).sort(), "every typed function is exercised by at least one case");
  });
});
