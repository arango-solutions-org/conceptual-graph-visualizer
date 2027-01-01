/**
 * From the answer to a SPARQL SELECT to the graph behind its rows.
 * The rules live in the Rust core; this is the typed call.
 */

import { type OntologyModel } from "./ontology.js";
import { type GraphEdge, type GraphNode, type GraphView, type GraphViewMeta } from "./view.js";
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

/** How many links there are of a relationship from one class to another. */
export interface LinkCount {
  property: string;
  source: string;
  target: string;
  count: number;
}

/**
 * A `GraphView` with a node per class and an edge per relationship; a pair of inverses is one edge.
 * An edge has the count that `linkCounts` gives it as its `instanceCount`.
 */
export function classSummary(ontology: OntologyModel, classIris?: string[], linkCounts?: readonly LinkCount[]): ClassSummary {
  return call("classSummary", { ontology, classIris, ...(linkCounts ? { linkCounts } : {}) });
}

/**
 * An edge (`rdf:type`) from each instance among `nodes` to the node that `classSummary` has for its class, to each if
 * it is of several. Add them to a graph with both to show what is of which class.
 */
export function typeLinks(ontology: OntologyModel, nodes: ReadonlyArray<Pick<GraphNode, "id" | "class" | "classes">>): GraphEdge[] {
  return call<{ edges: GraphEdge[] }>("typeLinks", { ontology, nodes: nodes.map(({ id, class: one, classes }) => ({ id, class: one, classes })) }).edges;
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
  /** For the rows of several queries at once: the place of its own in the `citations` that you give the view. */
  answer?: number;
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
  /** Of several answers, why one is not drawn. */
  unreadable?: string;
  /** Why a complete answer has no rows. */
  emptyReason?: string;
}

/** Edges that only a comparison of values makes are `synthetic`. */
export interface FabricProjection {
  nodes: GraphNode[];
  edges: GraphEdge[];
  meta: GraphViewMeta;
  /**
   * One per source and query. The `provenance.cites` of a node or edge are the places here of its own:
   * what its source ran for the answers that it is in. `withCitations` puts them there.
   */
  citations: Array<Record<string, unknown>>;
  report: FabricReport;
}

/** Several answers are drawn as one graph: what they say of one entity is one node. */
export function projectCdfEnvelope(
  ontology: OntologyModel,
  envelope: FabricEnvelope | FabricEnvelope[],
  options: { catalog?: FabricCatalog | null; tenantId?: string } = {},
): FabricProjection {
  const given = Array.isArray(envelope) ? { envelopes: envelope } : { envelope };
  return call("projectCdfEnvelope", { ...options, ontology, ...given });
}

/**
 * The view with each element's citations in its `provenance.citations`, where `describeNode` and
 * `describeEdge` read them. They come as places in one list, since many elements share a query; here
 * they share the record, unless what it `gave` each is known.
 */
export function withCitations<V extends GraphView & { citations?: ReadonlyArray<Record<string, unknown>> }>(view: V): V {
  const all = view.citations;
  if (!all) return view;
  const cite = <E extends GraphNode | GraphEdge>(element: E): E => {
    if (!element.provenance?.cites) return element;
    const { cites, gave, citations = [], ...provenance } = element.provenance;
    const own = cites.flatMap((place, i) => {
      const [record, given] = [all[place], gave?.[i]];
      return !record ? [] : given && (given.properties || given.relationships) ? { ...record, gave: given } : record;
    });
    return { ...element, provenance: { ...provenance, citations: [...citations, ...own] } };
  };
  return { ...view, nodes: view.nodes.map(cite), edges: view.edges.map(cite) };
}

export interface WidenedQuery {
  sparql: string;
  /** The variables that are selected in addition. */
  added: string[];
  /** Why the answer could not be drawn. The query is then as it was. */
  refusal: { code: string; message: string } | null;
}

/**
 * Selects the keys that a question for a fabric lacks, so that its answer can be drawn. With `nodes`, the variables
 * of the nodes that a query starts from, its rows stay the same, also those of an entity without a key.
 */
export function widenFabricQuery(ontology: OntologyModel, sparql: string, catalog?: FabricCatalog | null, nodes?: string[] | null): WidenedQuery {
  return call("widenFabricQuery", { ontology, sparql, catalog, nodes });
}

/** A relationship between two classes that holds where two properties have the same value. */
export interface FabricRelation {
  property: string;
  from: string;
  fromProperty: string;
  to: string;
  toProperty: string;
}

/** The relationships that a catalog declares, by a link or by a join key. */
export function fabricRelations(ontology: OntologyModel, catalog?: FabricCatalog | null): FabricRelation[] {
  return call("fabricRelations", { ontology, catalog });
}

export function projectSparqlResult(ontology: OntologyModel, result: SparqlResult, options: ProjectOptions = {}): SparqlProjection {
  return call("projectSparqlResult", { ...options, ontology, result });
}
