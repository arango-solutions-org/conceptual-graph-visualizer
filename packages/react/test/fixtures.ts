// The graphs the shared cases resolve (crates/cgv-core/tests/vectors), reused here so the
// canvas is tested on the same inputs as the core.

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { GraphSession, type DisplaySpec, type GraphView, type OntologyModel, type ThemeMode } from "@cgv/core";

import type { ResolvedGraph } from "../src/graph.js";

const CASES = join(import.meta.dirname, "../../../../crates/cgv-core/tests/vectors/cases.json");

export interface Fixture {
  spec: DisplaySpec;
  view: GraphView;
  ontology: OntologyModel;
}

const cases = JSON.parse(readFileSync(CASES, "utf8")) as Array<{ name: string; input: Fixture }>;
const named = (name: string): Fixture => {
  const found = cases.find((c) => c.name === name);
  if (!found) throw new Error(`no shared case named "${name}"`);
  return found.input;
};

/** Five nodes: a proposed subclass, two customers (one with a rule applied), a vendor, an unknown class; one edge, one dangling edge. */
export const conformance = named("resolve: conformance fixture, dark theme");
/** The conformance fixture's node ids, by the short name in each id. */
export const ID = Object.fromEntries(conformance.view.nodes.map((n) => [n.id.slice(n.id.lastIndexOf("=") + 1), n.id])) as Record<
  "A1" | "A2" | "A3" | "U1" | "H1",
  string
>;
/** Four nodes, one hidden by a rule, one with no class, one of an unknown class; three edges, one hidden. */
export const withHidden = named(
  "resolve: legend counts hidden nodes and edges, unclassed nodes, edges without a property, and only rules that applied",
);

/** Opens the fixture in the core and resolves it, as `useConceptualGraph` does. */
export function resolve(fixture: Fixture, spec: DisplaySpec = fixture.spec, theme?: ThemeMode): { resolved: ResolvedGraph; session: GraphSession } {
  const session = new GraphSession(fixture.view, fixture.ontology);
  return { session, resolved: { view: fixture.view, order: session, columns: session.resolveColumns(spec, { theme }) } };
}
