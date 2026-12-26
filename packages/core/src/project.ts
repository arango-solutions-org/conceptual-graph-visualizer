/**
 * From the answer to a SPARQL SELECT to the graph behind its rows.
 * The rules live in the Rust core; this is the typed call.
 */

import { type OntologyModel } from "./ontology.js";
import { type GraphEdge, type GraphNode, type GraphViewMeta } from "./view.js";
import { call } from "./wasm.js";

/** How instances of a class are identified. Ask for these properties to get canonical ids. */
export interface IdentityKeys {
  /** The class that ids are minted under. */
  rootClass: string;
  /** In the declared order. Empty if there is no usable key. */
  keys: string[];
  /** The declared key is one of the store's own fields, and is not used. */
  physical: boolean;
}

export function identityKeys(ontology: OntologyModel, classIri: string): IdentityKeys {
  return call("identityKeys", { ontology, classIri });
}

export interface ClassSummary {
  nodes: GraphNode[];
  edges: GraphEdge[];
  meta: GraphViewMeta;
  /** `unplaced`: relationships that do not say which classes they connect, and so have no edge. */
  report: { unplaced: string[] };
}

/** A `GraphView` with a node per class and an edge per relationship; a pair of inverses is one edge. */
export function classSummary(ontology: OntologyModel, classIris?: string[]): ClassSummary {
  return call("classSummary", { ontology, classIris });
}

export type SparqlTerm = { var: string } | { iri: string } | { literal: string };

export interface SparqlPattern {
  subject: SparqlTerm;
  predicate: SparqlTerm;
  object: SparqlTerm;
  /** What the service says the predicate is. It says `property` of what its schema lacks, too. */
  kind?: "type" | "relationship" | "property" | null;
  /** The pattern holds for a row that binds one variable of each group. Always, without it. */
  when?: string[][];
}

/** The answer of `arango-sparql-py`'s `/execute` to a run with `graph: true`. Other fields are ignored. */
export interface SparqlResult {
  bindings: Array<Record<string, unknown>>;
  truncated?: boolean;
  /** Columns whose values are all literals. */
  terms?: Record<string, unknown>;
  /** `widened` is false when the rows bind only what the query selects, as with a GROUP BY. */
  graph?: { patterns: SparqlPattern[]; widened?: boolean } | null;
}

export interface ProjectionReport {
  /** How many rows the graph was made from. */
  rows: number;
  /** Entities with an ephemeral id, by class, and the declared keys that the rows lack. */
  unidentified: Array<{ class: string | null; keys: string[]; count: number }>;
  /** Properties that the ontology does not explain, with values left out because they may be store ids. */
  ambiguous: Array<{ property: string; count: number }>;
  /** Entities bound to something that is not an id. */
  unreadEntities: number;
  /** Values bound as a class that are neither in the ontology nor an IRI, such as a stored field's. */
  unreadClasses: number;
  /** Classes whose declared key is one of the store's own fields. It is not used. */
  physicalKeys: string[];
}

/** A `GraphView` in canonical order. For an arena: `{ upsertNodes: nodes, upsertEdges: edges, meta }`. */
export interface SparqlProjection {
  nodes: GraphNode[];
  edges: GraphEdge[];
  /** Holds a `refusal` if the rows are not a graph, and an `admissionRefusal` if it is too large. */
  meta: GraphViewMeta;
  report: ProjectionReport;
}

export interface ProjectOptions {
  /** The rows of the table beside the graph, to draw only what is behind them. */
  rows?: Array<Record<string, unknown>>;
  tenantId?: string;
  /** Which source answered: goes into locators and provenance. */
  sourceId?: string;
}

/** One relationship that holds where two properties have the same value. */
export interface FabricLink {
  iri: string;
  from: string;
  fromProperty: string;
  to: string;
  toProperty: string;
}

/** A data fabric's catalog, as its `/catalog/manifest` gives it. Other fields are ignored. */
export interface FabricCatalog {
  conceptBase: string;
  sources?: Array<{ sourceId: string; concepts?: Array<{ iri: string }>; joinKeys?: string[] }>;
  links?: FabricLink[];
}

/** A data fabric's answer, as it came. Other fields are ignored. */
export interface FabricEnvelope {
  status: "grounded" | "partial" | "refused";
  bindings?: Array<Record<string, unknown>> | null;
  conceptual_sparql?: string | null;
  [field: string]: unknown;
}

export interface FabricReport extends ProjectionReport {
  /**
   * Entities that rows are about and do not identify: the declared keys to select, and how many such
   * rows there are. Without keys, none is declared, or the question selects them and they are empty.
   */
  unbound: Array<{ variable: string; class: string | null; keys: string[]; rows: number }>;
  /** Properties with the same value on entities that the catalog does not relate. */
  undeclaredJoins: string[][];
  /** Properties whose values a policy hides. */
  masked: string[];
  /** Properties in the query that are not a plain relationship or value, such as those of a path. */
  skipped: string[];
  /** Why a complete answer has no rows. */
  emptyReason?: string;
}

/** Edges that only a comparison of values makes are `synthetic`. */
export interface FabricProjection {
  nodes: GraphNode[];
  edges: GraphEdge[];
  meta: GraphViewMeta;
  /** One per source and query. A node's `provenance.source` names those that are its own. */
  citations: Array<Record<string, unknown>>;
  report: FabricReport;
}

export function projectCdfEnvelope(
  ontology: OntologyModel,
  envelope: FabricEnvelope,
  options: { catalog?: FabricCatalog | null; tenantId?: string } = {},
): FabricProjection {
  return call("projectCdfEnvelope", { ...options, ontology, envelope });
}

export function projectSparqlResult(ontology: OntologyModel, result: SparqlResult, options: ProjectOptions = {}): SparqlProjection {
  return call("projectSparqlResult", { ...options, ontology, result });
}
